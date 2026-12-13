/**
 * GA4 ecommerce events, client side.
 *
 * Deliberately NOT marked "server-only": these are called from client
 * components (cart context, product page, checkout). The `purchase` event is
 * the exception and is sent server-side from the Stripe webhook / COD route
 * via lib/analytics-server.ts, so a closed tab or an ad blocker can't lose a
 * sale and a page refresh can't double-count one.
 *
 * Every function here is a no-op when gtag hasn't loaded (ad blocker, bot,
 * SSR), so no caller ever needs to guard the call.
 */

export const GA_MEASUREMENT_ID =
  process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID || "G-ZHZKCGJT4F";

type GtagFn = (...args: unknown[]) => void;

function gtag(): GtagFn | null {
  if (typeof window === "undefined") return null;
  const fn = (window as unknown as { gtag?: GtagFn }).gtag;
  return typeof fn === "function" ? fn : null;
}

/** A single line in a GA4 ecommerce event. */
export interface AnalyticsItem {
  item_id: string;
  item_name: string;
  item_brand?: string;
  price: number;
  quantity?: number;
  item_variant?: string;
}

function send(event: string, params: Record<string, unknown>) {
  const g = gtag();
  if (!g) return;
  g("event", event, { currency: "GBP", ...params });
}

export function trackViewItem(item: AnalyticsItem) {
  send("view_item", { value: item.price, items: [item] });
}

export function trackAddToCart(item: AnalyticsItem) {
  const quantity = item.quantity ?? 1;
  send("add_to_cart", { value: item.price * quantity, items: [{ ...item, quantity }] });
}

export function trackRemoveFromCart(item: AnalyticsItem) {
  const quantity = item.quantity ?? 1;
  send("remove_from_cart", { value: item.price * quantity, items: [{ ...item, quantity }] });
}

export function trackViewCart(items: AnalyticsItem[], value: number) {
  send("view_cart", { value, items });
}

export function trackBeginCheckout(items: AnalyticsItem[], value: number, coupon?: string) {
  send("begin_checkout", { value, items, ...(coupon && { coupon }) });
}

/**
 * The GA4 client id, read out of the `_ga` cookie, which looks like
 * `GA1.1.1234567890.1700000000`; the client id is the last two parts joined.
 * Passed through checkout into Stripe session metadata so the server-side
 * `purchase` event can be attributed to the same user and session as the rest
 * of their journey. Returns null when GA hasn't set a cookie yet (blocked,
 * or consent not given), in which case the purchase is still recorded, just
 * without session attribution.
 */
export function getGaClientId(): string | null {
  if (typeof document === "undefined") return null;
  const match = document.cookie.match(/_ga=GA\d+\.\d+\.(\d+\.\d+)/);
  return match ? match[1] : null;
}

/** GA4's session id for the property, from the `_ga_<container>` cookie, so the purchase joins the right session rather than starting a new one. */
export function getGaSessionId(): string | null {
  if (typeof document === "undefined") return null;
  const container = GA_MEASUREMENT_ID.replace(/^G-/, "");
  const match = document.cookie.match(new RegExp(`_ga_${container}=GS\\d+\\.\\d+\\.(\\d+)`));
  return match ? match[1] : null;
}
