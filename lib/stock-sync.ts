import "server-only";
import type { Product, StockStatus } from "./types";
import { getAllProducts, getProductSource, saveAllProducts } from "./products";
import { fetchAmazonAvailability, type AvailabilityResult } from "./stock-provider";
import { revalidateProductPaths } from "./revalidate";

/**
 * Mirrors supplier availability onto our own stock_status, so a product the
 * supplier has run out of stops being sellable here instead of taking orders
 * we can't fulfil. Driven on a schedule by app/api/cron/sync-stock/route.ts.
 *
 * The whole design assumption is that a *wrong* out-of-stock flag is
 * expensive (it hides a sellable product from every listing page, search and
 * the Merchant Center feed) and a missed one is merely the status quo. So
 * every ambiguous signal leaves the product untouched, and a run that looks
 * implausible is abandoned without writing anything at all.
 */

/**
 * Abort a run rather than write it if more than this share of the products we
 * successfully checked would flip to out of stock. A genuine supplier stockout
 * hits a handful of lines; a quarter of the catalogue going dark at once is
 * far more likely to be a provider-side problem or a semantics change in the
 * availability data than 20-odd real stockouts on the same morning.
 */
const MAX_OUT_OF_STOCK_SHARE = 0.25;

/** ...but only apply that share guard once there are enough changes for the share to mean anything. Three products out of eight is not a red flag. */
const MIN_CHANGES_BEFORE_SHARE_GUARD = 6;

export interface StockChange {
  productId: string;
  title: string;
  asin: string;
  from: StockStatus;
  to: StockStatus;
  reason: string;
}

export interface StockSyncReport {
  /** True when the decided changes were actually persisted. False for a dry run or an aborted run. */
  applied: boolean;
  checked: number;
  /** Products whose availability the provider could not determine. Deliberately left untouched. */
  indeterminate: number;
  markedOutOfStock: StockChange[];
  restockedToInStock: StockChange[];
  /** Set when the run was abandoned without writing. The report is still returned so the cause is visible in logs and the alert email. */
  abortedReason?: string;
  startedAt: string;
  finishedAt: string;
}

/** The products this sync is responsible for: active, Amazon-sourced, and carrying an ASIN to look up. */
export function getSyncableProducts(products: Product[]): Product[] {
  return products.filter(
    (product) =>
      product.is_active !== false &&
      getProductSource(product) === "amazon" &&
      typeof product.amazon_asin === "string" &&
      product.amazon_asin.trim().length > 0
  );
}

/**
 * Decides what should change, without touching storage. Pure, so the rules
 * below are unit-testable against synthetic provider payloads (see
 * tests/stock-sync.test.ts) rather than only observable in production.
 *
 * Rules:
 *  - available === false  -> mark out of stock (from in_stock or low_stock).
 *  - available === true   -> put back to in_stock, but *only* if this sync was
 *    what marked it out of stock (stock_auto_managed). An out-of-stock status
 *    an admin set by hand is a decision, not a stale reading, so it stands.
 *  - available === null   -> change nothing.
 */
export function decideStockChanges(
  products: Product[],
  availability: AvailabilityResult[]
): { markedOutOfStock: StockChange[]; restockedToInStock: StockChange[]; indeterminate: number } {
  const byAsin = new Map(availability.map((result) => [result.asin, result]));
  const markedOutOfStock: StockChange[] = [];
  const restockedToInStock: StockChange[] = [];
  let indeterminate = 0;

  for (const product of products) {
    const result = byAsin.get(product.amazon_asin.trim());
    if (!result || result.available === null) {
      indeterminate += 1;
      continue;
    }

    const change = (to: StockStatus): StockChange => ({
      productId: product.id,
      title: product.title,
      asin: product.amazon_asin,
      from: product.stock_status,
      to,
      reason: result.reason,
    });

    if (result.available === false && product.stock_status !== "out_of_stock") {
      markedOutOfStock.push(change("out_of_stock"));
    } else if (
      result.available === true &&
      product.stock_status === "out_of_stock" &&
      product.stock_auto_managed === true
    ) {
      restockedToInStock.push(change("in_stock"));
    }
  }

  return { markedOutOfStock, restockedToInStock, indeterminate };
}

export interface SyncOptions {
  /** Decide and report, but write nothing. */
  dryRun?: boolean;
}

/**
 * Reads the live products, checks every Amazon-sourced one against the
 * supplier, and patches *only* the stock fields of the products that changed,
 * leaving every other field on every other product exactly as stored. This
 * matters: products.json carries runtime-only fields (review aggregates,
 * admin edits) that must never be clobbered by a sync, see CLAUDE.md's
 * R2 overwrite incident.
 *
 * Throws StockProviderError if the provider is unreachable or unconfigured,
 * so a failed lookup is a loud failure rather than a silent catalogue-wide
 * stockout.
 */
export async function syncAmazonStock(options: SyncOptions = {}): Promise<StockSyncReport> {
  const startedAt = new Date().toISOString();
  const products = await getAllProducts();
  const syncable = getSyncableProducts(products);

  const availability = await fetchAmazonAvailability(syncable.map((p) => p.amazon_asin.trim()));
  const { markedOutOfStock, restockedToInStock, indeterminate } = decideStockChanges(
    syncable,
    availability
  );

  const determinate = syncable.length - indeterminate;
  const report: StockSyncReport = {
    applied: false,
    checked: syncable.length,
    indeterminate,
    markedOutOfStock,
    restockedToInStock,
    startedAt,
    finishedAt: startedAt,
  };

  if (
    markedOutOfStock.length >= MIN_CHANGES_BEFORE_SHARE_GUARD &&
    determinate > 0 &&
    markedOutOfStock.length / determinate > MAX_OUT_OF_STOCK_SHARE
  ) {
    report.abortedReason =
      `Refusing to apply: ${markedOutOfStock.length} of ${determinate} checked products would go out of stock ` +
      `(over the ${Math.round(MAX_OUT_OF_STOCK_SHARE * 100)}% safety limit). This is more likely a provider problem ` +
      `than a real stockout, so nothing was changed. Review the list and, if it is genuine, set the statuses in admin.`;
    report.finishedAt = new Date().toISOString();
    console.error(`[stock-sync] ${report.abortedReason}`);
    return report;
  }

  if (options.dryRun) {
    report.finishedAt = new Date().toISOString();
    return report;
  }

  const checkedAt = new Date().toISOString();
  const changeById = new Map<string, StockStatus>([
    ...markedOutOfStock.map((c) => [c.productId, c.to] as const),
    ...restockedToInStock.map((c) => [c.productId, c.to] as const),
  ]);
  const checkedAsins = new Set(
    availability.filter((r) => r.available !== null).map((r) => r.asin)
  );

  for (const product of products) {
    const newStatus = changeById.get(product.id);
    if (newStatus) {
      product.stock_status = newStatus;
      // Marks this status as the sync's to revise later; cleared on restock so
      // a hand-set out_of_stock afterwards stays the admin's call.
      if (newStatus === "out_of_stock") {
        product.stock_auto_managed = true;
      } else {
        delete product.stock_auto_managed;
      }
      product.updated_at = checkedAt;
    }
    // Timestamp every product we got a definite answer for, so a stale
    // stock_checked_at is a visible signal that the sync stopped running.
    if (checkedAsins.has(product.amazon_asin?.trim())) {
      product.stock_checked_at = checkedAt;
    }
  }

  if (changeById.size > 0 || checkedAsins.size > 0) {
    await saveAllProducts(products);
  }

  // Listing and product pages are statically generated, so without this the
  // new status sits in storage and the live site keeps offering the product.
  // A revalidate failure must not fail an otherwise-good run: the data is
  // already written, and the next deploy or admin save will pick it up.
  if (changeById.size > 0) {
    try {
      await Promise.all(
        products
          .filter((product) => changeById.has(product.id))
          .map((product) => revalidateProductPaths(product))
      );
    } catch (error) {
      console.error("[stock-sync] stock saved but revalidation failed", error);
    }
  }

  report.applied = true;
  report.finishedAt = new Date().toISOString();
  console.log(
    `[stock-sync] checked=${report.checked} outOfStock=${markedOutOfStock.length} ` +
      `restocked=${restockedToInStock.length} indeterminate=${indeterminate}`
  );
  return report;
}
