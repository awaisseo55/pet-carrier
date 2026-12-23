import { NextResponse } from "next/server";
import { timingSafeEqual } from "crypto";
import { isAdminAuthenticated } from "@/lib/admin-auth";
import { sendStockSyncAlertEmail } from "@/lib/email";
import { syncAmazonStock } from "@/lib/stock-sync";
import { StockProviderError, isStockProviderConfigured } from "@/lib/stock-provider";

/**
 * Scheduled supplier stock sync, see vercel.json's crons entry and CLAUDE.md's
 * "Supplier stock sync" section. Marks products out of stock here when the
 * supplier has run out, and puts them back when it restocks.
 *
 * Also callable by hand with an admin session (or in local dev) for a one-off
 * run, with ?dryRun=1 to see what a run would change without changing it.
 */

export const dynamic = "force-dynamic";
// Checking the whole catalogue is a handful of provider round-trips plus one
// R2 write; well inside this, but the default 10s is not generous enough.
export const maxDuration = 60;

function hasValidCronSecret(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const header = request.headers.get("authorization") ?? "";
  const expected = `Bearer ${secret}`;
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export async function GET(request: Request) {
  const isDev = process.env.NODE_ENV === "development";
  const authorised = hasValidCronSecret(request) || isDev || (await isAdminAuthenticated());
  if (!authorised) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const dryRun = new URL(request.url).searchParams.get("dryRun") === "1";

  // Same contract as lib/email.ts and lib/analytics-server.ts: a missing key
  // is skipped with a warning, not an error, so a cron that's scheduled
  // before the key exists doesn't fail loudly every single day.
  if (!isStockProviderConfigured()) {
    console.warn("[cron/sync-stock] KEEPA_API_KEY not set, skipping the stock sync.");
    return NextResponse.json({ ok: true, skipped: "KEEPA_API_KEY not set" });
  }

  let report;
  try {
    report = await syncAmazonStock({ dryRun });
  } catch (error) {
    // A provider outage, an exhausted token balance or a missing key must
    // surface as a failed run. It must never be mistaken for "everything is
    // out of stock", which is why syncAmazonStock throws rather than
    // returning an empty-but-successful report.
    const message = error instanceof Error ? error.message : "Stock sync failed.";
    console.error("[cron/sync-stock] run failed:", message);
    return NextResponse.json(
      { error: message, provider: error instanceof StockProviderError },
      { status: 502 }
    );
  }

  const changed = report.markedOutOfStock.length + report.restockedToInStock.length;

  // Only email when there is something to act on: a change that was applied,
  // or a run that stopped itself. A daily "nothing changed" email would train
  // the owner to ignore the alert that matters.
  if (!dryRun && (report.abortedReason || changed > 0)) {
    await sendStockSyncAlertEmail({
      markedOutOfStock: report.markedOutOfStock,
      restockedToInStock: report.restockedToInStock,
      checked: report.checked,
      indeterminate: report.indeterminate,
      abortedReason: report.abortedReason,
      runId: report.startedAt,
    });
  }

  return NextResponse.json({ ok: !report.abortedReason, dryRun, ...report });
}
