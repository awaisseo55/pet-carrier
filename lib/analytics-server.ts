import "server-only";
import type { Order } from "./types";
import { GA_MEASUREMENT_ID } from "./analytics";

/**
 * The GA4 `purchase` event, sent server-side via the Measurement Protocol.
 *
 * Why not client side: a purchase fired from the browser is lost whenever the
 * customer closes the tab on Stripe's redirect, and double-counted whenever
 * they refresh the success page. Sending it from the webhook (card) and the
 * COD route means it fires exactly when an order is actually recorded.
 *
 * Needs GA4_API_SECRET (server-only, created under GA4 Admin → Data Streams →
 * Measurement Protocol API secrets). If it's unset the send is skipped with a
 * warning rather than throwing, the same contract as lib/email.ts, so a
 * missing key can never break order creation.
 *
 * `ga_client_id` is captured in the browser at checkout and carried through
 * Stripe session metadata; without it GA4 still accepts the event but can't
 * tie it to the customer's earlier session.
 */
export async function sendPurchaseEvent(order: Order): Promise<boolean> {
  const apiSecret = process.env.GA4_API_SECRET;
  if (!apiSecret) {
    console.warn("[analytics] GA4_API_SECRET unset, skipping purchase event", { orderId: order.id });
    return false;
  }

  const clientId = order.ga_client_id;
  if (!clientId) {
    console.warn("[analytics] no ga_client_id on order, sending unattributed purchase", {
      orderId: order.id,
    });
  }

  const payload = {
    // A random fallback keeps the event valid when GA never set a cookie.
    client_id: clientId || `${Math.floor(Math.random() * 1e10)}.${Math.floor(Date.now() / 1000)}`,
    // GA4 rejects events timestamped more than 72 hours in the past, which a
    // delayed webhook retry could be, so this is left to "now" deliberately.
    events: [
      {
        name: "purchase",
        params: {
          transaction_id: order.id,
          value: order.total,
          currency: "GBP",
          tax: order.vat,
          shipping: order.shipping_cost,
          ...(order.coupon_code && { coupon: order.coupon_code }),
          ...(order.ga_session_id && { session_id: order.ga_session_id }),
          // Without this GA4 attributes the event to "(not set)" rather than
          // the channel the customer actually arrived through.
          engagement_time_msec: 1,
          items: order.items.map((item) => ({
            item_id: item.product_id,
            item_name: item.title,
            price: item.price,
            quantity: item.quantity,
            ...(item.variant_label && { item_variant: item.variant_label }),
          })),
        },
      },
    ],
  };

  const url =
    `https://www.google-analytics.com/mp/collect` +
    `?measurement_id=${encodeURIComponent(GA_MEASUREMENT_ID)}` +
    `&api_secret=${encodeURIComponent(apiSecret)}`;

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    // The Measurement Protocol answers 2xx with an empty body even for a
    // malformed event, so a non-2xx is the only signal available here.
    if (!res.ok) {
      console.error("[analytics] purchase event rejected", {
        orderId: order.id,
        status: res.status,
      });
      return false;
    }
    return true;
  } catch (error) {
    // Never let an analytics failure surface to the customer or roll back an
    // order that was already recorded.
    console.error("[analytics] purchase event failed to send", { orderId: order.id, error });
    return false;
  }
}
