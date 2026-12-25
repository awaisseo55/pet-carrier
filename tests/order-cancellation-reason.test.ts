import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Order } from "@/lib/types";
import { ORDER_CANCELLATION_REASONS, getOrderCancellationReason } from "@/lib/constants";

const mockSend = vi.fn();

vi.mock("resend", () => ({
  Resend: class {
    emails = { send: mockSend };
  },
}));

// lib/email.ts builds its client at import time, see the note in
// tests/email-resend-error-handling.test.ts.
process.env.RESEND_API_KEY = "test_key_do_not_log_me_123";

const { sendCancellationEmail, escapeHtml } = await import("@/lib/email");

function makeOrder(overrides: Partial<Order> = {}): Order {
  return {
    id: "abc123",
    payment_method: "card",
    stripe_session_id: "cs_test_1",
    customer_name: "Jane Doe",
    customer_email: "jane@example.com",
    shipping_address: { line1: "1 Test St", city: "London", postcode: "SW1A 1AA", country: "GB" },
    items: [
      {
        product_id: "p1",
        slug: "test-carrier",
        title: "Test Carrier",
        image: "https://images.pet-carrier.co.uk/x.webp",
        quantity: 1,
        price: 20,
        amazon_url: "https://www.amazon.co.uk/dp/X",
      },
    ],
    delivery_option: "standard",
    discount: 0,
    subtotal: 20,
    shipping_cost: 4.99,
    vat: 4.16,
    total: 24.99,
    status: "cancelled",
    payment_status: "paid",
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides,
  };
}

/** The arguments the email would have been sent with. */
function sentEmail() {
  return mockSend.mock.calls[0][0] as { html: string; text: string; subject: string };
}

beforeEach(() => {
  mockSend.mockReset();
  mockSend.mockResolvedValue({ data: { id: "email_1" }, error: null });
});

describe("cancellation reason options", () => {
  it("has unique values", () => {
    const values = ORDER_CANCELLATION_REASONS.map((r) => r.value);
    expect(new Set(values).size).toBe(values.length);
  });

  it("gives every reason customer-facing wording except 'other', which demands a note instead", () => {
    for (const reason of ORDER_CANCELLATION_REASONS) {
      if (reason.requiresNote) {
        expect(reason.customerMessage).toBeNull();
      } else {
        expect(reason.customerMessage).toBeTruthy();
      }
    }
    expect(getOrderCancellationReason("other")?.requiresNote).toBe(true);
  });

  it("never uses an em dash in customer wording, per the house style rule", () => {
    for (const reason of ORDER_CANCELLATION_REASONS) {
      expect(reason.customerMessage ?? "").not.toContain("—");
    }
  });

  it("returns undefined for an unknown or missing value", () => {
    expect(getOrderCancellationReason("made_up")).toBeUndefined();
    expect(getOrderCancellationReason(undefined)).toBeUndefined();
  });
});

describe("sendCancellationEmail", () => {
  it("includes the preset reason wording in both HTML and plain text", async () => {
    await sendCancellationEmail(makeOrder({ cancellation_reason: "out_of_stock" }));

    const expected = getOrderCancellationReason("out_of_stock")!.customerMessage!;
    // The HTML copy is escaped (apostrophes become &#39;), the plain-text one isn't.
    expect(sentEmail().html).toContain(escapeHtml(expected));
    expect(sentEmail().text).toContain(expected);
    expect(sentEmail().html).toContain("Why we cancelled");
  });

  it("includes the admin's own note alongside the preset wording", async () => {
    await sendCancellationEmail(
      makeOrder({
        cancellation_reason: "out_of_stock",
        cancellation_note: "We expect this one back in stock next month.",
      })
    );

    expect(sentEmail().html).toContain("We expect this one back in stock next month.");
    expect(sentEmail().text).toContain("We expect this one back in stock next month.");
  });

  it("carries a note on its own when the reason is 'other'", async () => {
    await sendCancellationEmail(
      makeOrder({ cancellation_reason: "other", cancellation_note: "Courier lost the parcel in transit." })
    );

    expect(sentEmail().html).toContain("Courier lost the parcel in transit.");
    expect(sentEmail().html).toContain("Why we cancelled");
  });

  it("escapes HTML in the admin note", async () => {
    await sendCancellationEmail(
      makeOrder({ cancellation_reason: "other", cancellation_note: '<img src=x onerror="alert(1)">' })
    );

    expect(sentEmail().html).not.toContain("<img src=x");
    expect(sentEmail().html).toContain("&lt;img");
  });

  it("omits the reason block entirely when no reason is on the order", async () => {
    // Orders cancelled before this field existed must still produce a sane
    // email rather than an empty "Why we cancelled" heading.
    await sendCancellationEmail(makeOrder());

    expect(sentEmail().html).not.toContain("Why we cancelled");
    expect(sentEmail().html).toContain("has been cancelled");
  });

  it("states the actual refunded amount once a refund has been issued", async () => {
    await sendCancellationEmail(
      makeOrder({ cancellation_reason: "out_of_stock", refunded_amount: 24.99 })
    );

    expect(sentEmail().text).toContain("£24.99");
    expect(sentEmail().text).toContain("5 to 10 working days");
    expect(sentEmail().text).not.toContain("If a refund applies");
  });

  it("falls back to the non-committal refund note when nothing has been refunded yet", async () => {
    await sendCancellationEmail(makeOrder({ cancellation_reason: "out_of_stock" }));

    expect(sentEmail().text).toContain("If a refund applies");
  });

  it("tells a cash-on-delivery customer there is nothing to refund", async () => {
    await sendCancellationEmail(
      makeOrder({
        payment_method: "cash_on_delivery",
        payment_status: "pending",
        stripe_session_id: undefined,
        cancellation_reason: "out_of_stock",
      })
    );

    expect(sentEmail().text).toContain("nothing to refund");
  });
});
