// Shown whenever a product has no images at all, e.g. a brand new draft
// that hasn't had photos added yet. See lib/placeholders.ts for the
// server-side category/hero equivalents.
export const PRODUCT_PLACEHOLDER = "/placeholders/product-placeholder.jpg";

// Only one delivery tier is currently offered (see checkout-calculation.ts
// for the free-over-threshold logic). DeliveryOption in lib/types.ts still
// allows "express"/"next_day" so past orders placed under the old
// multi-tier system keep displaying correctly, this constant just no
// longer offers them as a choice on checkout.
export const DELIVERY_OPTIONS = [
  { value: "standard", label: "Standard Delivery", eta: "2 to 3 working days" },
] as const;

/**
 * Why an order was cancelled. Lives here rather than in a server-only module
 * because both the admin order detail page (a client component) and the
 * cancellation email (server) need the same list, see CLAUDE.md's
 * "Order management" section.
 *
 * Each option carries two separate strings on purpose: `label` is admin
 * shorthand for the dropdown, `customerMessage` is the sentence actually sent
 * to the customer. Keep the customer wording warm, plain and non-committal
 * about anything we can't promise, and never name the sourcing channel, the
 * neutral word is "supplier".
 */
export interface OrderCancellationReason {
  value: string;
  /** Admin-facing shorthand, shown in the dropdown and on the order. */
  label: string;
  /** Sentence included in the customer's cancellation email. Null for "other", where the admin's own note is the whole explanation. */
  customerMessage: string | null;
  /** When true, the admin must write a note: the preset sentence alone wouldn't explain anything. */
  requiresNote: boolean;
}

export const ORDER_CANCELLATION_REASONS: OrderCancellationReason[] = [
  {
    value: "out_of_stock",
    label: "Item out of stock",
    customerMessage:
      "The item you ordered has gone out of stock, and we weren't able to get more in time to send it to you.",
    requiresNote: false,
  },
  {
    value: "supplier_unavailable",
    label: "No longer available from our supplier",
    customerMessage:
      "This item is no longer available from our supplier, so we're sorry to say we can't fulfil your order.",
    requiresNote: false,
  },
  {
    value: "customer_request",
    label: "Cancelled at the customer's request",
    customerMessage: "We've cancelled this order as you asked us to.",
    requiresNote: false,
  },
  {
    value: "delivery_delay",
    label: "Delivery would be delayed",
    customerMessage:
      "We weren't able to get this item to you within the delivery window we gave you, so we've cancelled the order rather than leave you waiting with no date.",
    requiresNote: false,
  },
  {
    value: "address_problem",
    label: "Problem with the delivery address",
    customerMessage:
      "We weren't able to deliver to the address on this order. If the address needs correcting, please order again with the updated details and we'll get it straight out to you.",
    requiresNote: false,
  },
  {
    value: "payment_problem",
    label: "Payment could not be taken or verified",
    customerMessage:
      "We weren't able to confirm the payment for this order, so it hasn't been processed.",
    requiresNote: false,
  },
  {
    value: "pricing_error",
    label: "Pricing or listing error",
    customerMessage:
      "There was a mistake in the price or the details shown on the listing. We'd rather cancel than send you something that doesn't match what you ordered.",
    requiresNote: false,
  },
  {
    value: "other",
    label: "Other (write your own)",
    customerMessage: null,
    requiresNote: true,
  },
];

export function getOrderCancellationReason(value: string | undefined): OrderCancellationReason | undefined {
  if (!value) return undefined;
  return ORDER_CANCELLATION_REASONS.find((reason) => reason.value === value);
}
