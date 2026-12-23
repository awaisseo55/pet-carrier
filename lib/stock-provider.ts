import "server-only";

/**
 * Supplier availability lookups for Amazon-sourced products, used by
 * lib/stock-sync.ts.
 *
 * Why an API and not a scrape: lib/amazon.ts's cheerio scrape is best-effort
 * and interactive (an admin pasting one URL, retrying if Amazon blocks it).
 * An unattended sweep of the whole catalogue can't work that way. Amazon
 * answers automated product-page requests with a 503 captcha page, and a
 * scraper that can't tell "captcha" from "no offers" would mark the entire
 * catalogue out of stock. Keepa is a paid read-only data API over the same
 * listings, so it needs no bot evasion and works from Vercel's IPs.
 *
 * Field semantics below are taken from Keepa's own SDK structs
 * (github.com/keepacom/api_backend, Product.java / Stats.java), not from
 * guesswork: domain 2 is amazon.co.uk, `availabilityAmazon` is the
 * AvailabilityType enum, and a `stats.current[]` entry is -1 when no offer of
 * that price type exists.
 */

/** Keepa CsvType indices, see Product.java's CsvType enum. Only the ones this module reads. */
const CSV_AMAZON = 0;
const CSV_NEW = 1;
const CSV_NEW_FBA = 10;
const CSV_COUNT_NEW = 11;

/** Keepa AvailabilityType codes, see Product.java's AvailabilityType enum. */
const AVAILABILITY_NO_OFFER = -1;
const AVAILABILITY_NOW = 0;

/** amazon.co.uk. Keepa domain ids: 1 com, 2 co.uk, 3 de, ... */
const KEEPA_DOMAIN_UK = 2;

/** Keepa accepts up to 100 ASINs per /product request. */
const KEEPA_BATCH_SIZE = 100;

export interface AvailabilityResult {
  asin: string;
  /**
   * true  = at least one buyable new offer exists.
   * false = confirmed no buyable new offer.
   * null  = could not be determined (ASIN unknown to the provider, stats
   *         missing, pre-order/back-order/delayed state). Callers must treat
   *         null as "leave the product alone", never as out of stock.
   */
  available: boolean | null;
  /** Short machine-ish reason, surfaced in the sync report so a run is auditable. */
  reason: string;
}

export class StockProviderError extends Error {}

export function isStockProviderConfigured(): boolean {
  return Boolean(process.env.KEEPA_API_KEY);
}

function readCurrent(current: unknown, index: number): number | null {
  if (!Array.isArray(current)) return null;
  const value = current[index];
  return typeof value === "number" ? value : null;
}

/**
 * Turns one Keepa product object into an availability verdict.
 *
 * "Buyable" deliberately means *any* new offer (Amazon's own, a marketplace
 * new offer, or FBA), not just Amazon's own: we repackage whatever is in
 * stock, so a listing Amazon itself has dropped but third parties still
 * fulfil is still orderable. Only when every new-offer price type is -1 and
 * Amazon reports no offer do we call it out of stock.
 *
 * Exported for tests, which cover the real payload shapes without a key.
 */
export function interpretKeepaProduct(product: unknown): AvailabilityResult | null {
  if (!product || typeof product !== "object") return null;
  const record = product as Record<string, unknown>;
  const asin = typeof record.asin === "string" ? record.asin : null;
  if (!asin) return null;

  const stats = (record.stats ?? null) as Record<string, unknown> | null;
  const current = stats?.current;

  const amazonPrice = readCurrent(current, CSV_AMAZON);
  const newPrice = readCurrent(current, CSV_NEW);
  const fbaPrice = readCurrent(current, CSV_NEW_FBA);
  const newOfferCount = readCurrent(current, CSV_COUNT_NEW);
  const availabilityAmazon =
    typeof record.availabilityAmazon === "number" ? record.availabilityAmazon : null;

  // No stats block at all means the request was made without stats=1, or
  // Keepa has no pricing history for this ASIN. Either way we know nothing.
  if (amazonPrice === null && newPrice === null && fbaPrice === null) {
    return { asin, available: null, reason: "no-stats-returned" };
  }

  if (availabilityAmazon === AVAILABILITY_NOW) {
    return { asin, available: true, reason: "amazon-in-stock" };
  }
  if (newPrice !== null && newPrice > 0) {
    return { asin, available: true, reason: "new-offer-available" };
  }
  if (fbaPrice !== null && fbaPrice > 0) {
    return { asin, available: true, reason: "fba-offer-available" };
  }
  if (amazonPrice !== null && amazonPrice > 0) {
    return { asin, available: true, reason: "amazon-price-current" };
  }

  const noNewOffers =
    (newPrice === null || newPrice === -1) &&
    (fbaPrice === null || fbaPrice === -1) &&
    (amazonPrice === null || amazonPrice === -1) &&
    (newOfferCount === null || newOfferCount <= 0);

  if (noNewOffers && availabilityAmazon === AVAILABILITY_NO_OFFER) {
    return { asin, available: false, reason: "no-offers" };
  }

  // Pre-order (1), unknown (2), back-order (3), delayed (4), or a mixed
  // signal such as "no Amazon offer but COUNT_NEW still positive". Not
  // confidently buyable, and not confidently gone either.
  return {
    asin,
    available: null,
    reason: `indeterminate-availability-${availabilityAmazon ?? "unset"}`,
  };
}

async function fetchKeepaBatch(asins: string[], apiKey: string): Promise<AvailabilityResult[]> {
  const url = new URL("https://api.keepa.com/product");
  url.searchParams.set("key", apiKey);
  url.searchParams.set("domain", String(KEEPA_DOMAIN_UK));
  url.searchParams.set("asin", asins.join(","));
  // stats=1 is what populates stats.current[], the only field that
  // distinguishes "no offers" from "we have no data".
  url.searchParams.set("stats", "1");

  let response: Response;
  try {
    response = await fetch(url, { cache: "no-store" });
  } catch (error) {
    throw new StockProviderError(
      `Could not reach the Keepa API: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;

  if (!response.ok) {
    const detail =
      payload && typeof payload.error === "object" && payload.error
        ? String((payload.error as Record<string, unknown>).message ?? "")
        : "";
    // 429 is Keepa's "out of tokens", worth distinguishing because it means
    // retry later rather than a broken key.
    throw new StockProviderError(
      `Keepa returned ${response.status}${detail ? `: ${detail}` : ""}`
    );
  }

  const products = Array.isArray(payload?.products) ? payload.products : [];
  const byAsin = new Map<string, AvailabilityResult>();
  for (const product of products) {
    const result = interpretKeepaProduct(product);
    if (result) byAsin.set(result.asin, result);
  }

  // An ASIN Keepa didn't return at all is unknown, never out of stock.
  return asins.map(
    (asin) => byAsin.get(asin) ?? { asin, available: null, reason: "not-returned-by-provider" }
  );
}

/**
 * Looks up availability for the given ASINs. Returns one result per requested
 * ASIN, in request order. Throws StockProviderError if the provider is
 * unreachable or rejects the request, so the caller can abort the whole run
 * rather than treat a provider outage as a catalogue-wide stockout.
 */
export async function fetchAmazonAvailability(asins: string[]): Promise<AvailabilityResult[]> {
  const apiKey = process.env.KEEPA_API_KEY;
  if (!apiKey) {
    throw new StockProviderError(
      "KEEPA_API_KEY is not set, so supplier stock cannot be checked. See CLAUDE.md, \"Supplier stock sync\"."
    );
  }

  const unique = Array.from(new Set(asins.filter(Boolean)));
  const results: AvailabilityResult[] = [];
  for (let i = 0; i < unique.length; i += KEEPA_BATCH_SIZE) {
    const batch = unique.slice(i, i + KEEPA_BATCH_SIZE);
    results.push(...(await fetchKeepaBatch(batch, apiKey)));
  }
  return results;
}
