import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { Order } from "@/lib/types";

// lib/analytics-server.ts reads GA4_API_SECRET per call (not at import time),
// so each test can set or clear it freely.
const { sendPurchaseEvent } = await import("@/lib/analytics-server");

function makeOrder(overrides: Partial<Order> = {}): Order {
  return {
    id: "ord_123",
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
        quantity: 2,
        price: 20,
        amazon_url: "https://www.amazon.co.uk/dp/X",
      },
    ],
    delivery_option: "standard",
    discount: 0,
    subtotal: 40,
    shipping_cost: 3.99,
    vat: 8,
    total: 51.99,
    status: "paid",
    payment_status: "paid",
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides,
  };
}

describe("sendPurchaseEvent", () => {
  const originalFetch = global.fetch;
  let warn: ReturnType<typeof vi.spyOn>;
  let error: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    error = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    global.fetch = originalFetch;
    delete process.env.GA4_API_SECRET;
    warn.mockRestore();
    error.mockRestore();
  });

  it("skips the send, without throwing, when GA4_API_SECRET is unset", async () => {
    delete process.env.GA4_API_SECRET;
    const spy = vi.fn();
    global.fetch = spy as unknown as typeof fetch;

    await expect(sendPurchaseEvent(makeOrder())).resolves.toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });

  it("never puts the API secret in the request body", async () => {
    process.env.GA4_API_SECRET = "secret_do_not_leak_123";
    let capturedBody = "";
    global.fetch = vi.fn(async (_url: unknown, init: unknown) => {
      capturedBody = (init as { body: string }).body;
      return { ok: true, status: 204 } as Response;
    }) as unknown as typeof fetch;

    await sendPurchaseEvent(makeOrder());
    expect(capturedBody).not.toContain("secret_do_not_leak_123");
  });

  it("sends the order total, tax, shipping and line items GA4 expects", async () => {
    process.env.GA4_API_SECRET = "s";
    let body: Record<string, never> = {} as never;
    global.fetch = vi.fn(async (_url: unknown, init: unknown) => {
      body = JSON.parse((init as { body: string }).body);
      return { ok: true, status: 204 } as Response;
    }) as unknown as typeof fetch;

    await expect(sendPurchaseEvent(makeOrder({ coupon_code: "WELCOME5" }))).resolves.toBe(true);

    const event = (body as unknown as { events: { name: string; params: Record<string, unknown> }[] })
      .events[0];
    expect(event.name).toBe("purchase");
    expect(event.params.transaction_id).toBe("ord_123");
    expect(event.params.value).toBe(51.99);
    expect(event.params.currency).toBe("GBP");
    expect(event.params.tax).toBe(8);
    expect(event.params.shipping).toBe(3.99);
    expect(event.params.coupon).toBe("WELCOME5");
    expect(event.params.items).toEqual([
      { item_id: "p1", item_name: "Test Carrier", price: 20, quantity: 2 },
    ]);
  });

  it("uses the order's GA client id so the sale joins the customer's session", async () => {
    process.env.GA4_API_SECRET = "s";
    let body: { client_id?: string } = {};
    global.fetch = vi.fn(async (_url: unknown, init: unknown) => {
      body = JSON.parse((init as { body: string }).body);
      return { ok: true, status: 204 } as Response;
    }) as unknown as typeof fetch;

    await sendPurchaseEvent(makeOrder({ ga_client_id: "1234567890.1700000000" }));
    expect(body.client_id).toBe("1234567890.1700000000");
  });

  it("still sends, with a fallback client id, when GA was blocked in the browser", async () => {
    process.env.GA4_API_SECRET = "s";
    let body: { client_id?: string } = {};
    global.fetch = vi.fn(async (_url: unknown, init: unknown) => {
      body = JSON.parse((init as { body: string }).body);
      return { ok: true, status: 204 } as Response;
    }) as unknown as typeof fetch;

    await expect(sendPurchaseEvent(makeOrder({ ga_client_id: undefined }))).resolves.toBe(true);
    expect(body.client_id).toMatch(/^\d+\.\d+$/);
  });

  it("returns false rather than throwing when GA4 rejects the event", async () => {
    process.env.GA4_API_SECRET = "s";
    global.fetch = vi.fn(async () => ({ ok: false, status: 400 }) as Response) as unknown as typeof fetch;

    await expect(sendPurchaseEvent(makeOrder())).resolves.toBe(false);
  });

  it("returns false rather than throwing when the network call rejects", async () => {
    process.env.GA4_API_SECRET = "s";
    global.fetch = vi.fn(async () => {
      throw new Error("ECONNRESET");
    }) as unknown as typeof fetch;

    // An analytics failure must never roll back an order that was recorded.
    await expect(sendPurchaseEvent(makeOrder())).resolves.toBe(false);
  });
});
