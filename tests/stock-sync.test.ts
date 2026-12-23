import { describe, expect, it } from "vitest";
import { interpretKeepaProduct } from "@/lib/stock-provider";
import { decideStockChanges, getSyncableProducts } from "@/lib/stock-sync";
import type { Product, StockStatus } from "@/lib/types";

/**
 * The expensive failure mode here is a false out-of-stock: it hides a
 * sellable product from every listing page, search and the Merchant Center
 * feed. So most of these assert that an ambiguous or missing signal changes
 * nothing, rather than that a stockout is detected.
 */

function product(overrides: Partial<Product> = {}): Product {
  return {
    id: "p1",
    slug: "test-carrier",
    title: "Test Carrier",
    description: "",
    features: [],
    specifications: {},
    price: 49.99,
    compare_at_price: null,
    sku: "SKU1",
    stock_status: "in_stock",
    images: [],
    category_slugs: ["carriers/dog-carriers"],
    size_range: "",
    weight_capacity: "",
    brand: "Test",
    amazon_asin: "B000000001",
    amazon_url: "https://www.amazon.co.uk/dp/B000000001/",
    is_active: true,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    markup_percentage: 50,
    ...overrides,
  } as Product;
}

/** Builds a Keepa stats.current[] array with only the indices we care about set. */
function current(values: Partial<Record<number, number>>): number[] {
  const array = new Array(36).fill(-1);
  for (const [index, value] of Object.entries(values)) array[Number(index)] = value;
  return array;
}

describe("interpretKeepaProduct", () => {
  it("reports available when Amazon's own offer is in stock", () => {
    const result = interpretKeepaProduct({
      asin: "B000000001",
      availabilityAmazon: 0,
      stats: { current: current({ 0: 4999, 1: 4999 }) },
    });
    expect(result).toMatchObject({ asin: "B000000001", available: true });
  });

  it("reports available when only a third-party new offer exists", () => {
    // Amazon itself has dropped the listing (-1) but it is still orderable,
    // which is what matters for a repackaging business.
    const result = interpretKeepaProduct({
      asin: "B000000001",
      availabilityAmazon: -1,
      stats: { current: current({ 0: -1, 1: 5299 }) },
    });
    expect(result).toMatchObject({ available: true, reason: "new-offer-available" });
  });

  it("reports available when only an FBA new offer exists", () => {
    const result = interpretKeepaProduct({
      asin: "B000000001",
      availabilityAmazon: -1,
      stats: { current: current({ 10: 5599 }) },
    });
    expect(result).toMatchObject({ available: true, reason: "fba-offer-available" });
  });

  it("reports out of stock only when every new price type is -1 and Amazon has no offer", () => {
    const result = interpretKeepaProduct({
      asin: "B000000001",
      availabilityAmazon: -1,
      stats: { current: current({ 0: -1, 1: -1, 10: -1, 11: 0 }) },
    });
    expect(result).toMatchObject({ available: false, reason: "no-offers" });
  });

  it.each([
    ["pre-order", 1],
    ["unknown", 2],
    ["back-order", 3],
    ["delayed", 4],
  ])("treats %s availability as indeterminate rather than out of stock", (_label, code) => {
    const result = interpretKeepaProduct({
      asin: "B000000001",
      availabilityAmazon: code,
      stats: { current: current({ 0: -1, 1: -1, 10: -1 }) },
    });
    expect(result?.available).toBeNull();
  });

  it("treats a missing stats block as indeterminate", () => {
    const result = interpretKeepaProduct({ asin: "B000000001", availabilityAmazon: -1 });
    expect(result).toMatchObject({ available: null, reason: "no-stats-returned" });
  });

  it("does not call a product out of stock while new offers are still counted", () => {
    // COUNT_NEW positive with no price is contradictory, so it must not be
    // read as a stockout.
    const result = interpretKeepaProduct({
      asin: "B000000001",
      availabilityAmazon: -1,
      stats: { current: current({ 0: -1, 1: -1, 10: -1, 11: 3 }) },
    });
    expect(result?.available).toBeNull();
  });

  it("ignores a payload with no ASIN", () => {
    expect(interpretKeepaProduct({ availabilityAmazon: 0 })).toBeNull();
    expect(interpretKeepaProduct(null)).toBeNull();
  });
});

describe("getSyncableProducts", () => {
  it("covers only active, Amazon-sourced products that have an ASIN", () => {
    const products = [
      product({ id: "amazon-default" }), // no `source` field means amazon
      product({ id: "amazon-explicit", source: "amazon" }),
      product({ id: "temu", source: "temu" }),
      product({ id: "inactive", is_active: false }),
      product({ id: "no-asin", amazon_asin: "" }),
    ];
    expect(getSyncableProducts(products).map((p) => p.id)).toEqual([
      "amazon-default",
      "amazon-explicit",
    ]);
  });
});

describe("decideStockChanges", () => {
  const unavailable = (asin: string) => ({ asin, available: false as const, reason: "no-offers" });
  const availableNow = (asin: string) => ({ asin, available: true as const, reason: "amazon-in-stock" });
  const unknown = (asin: string) => ({ asin, available: null, reason: "not-returned-by-provider" });

  it.each<[StockStatus]>([["in_stock"], ["low_stock"]])(
    "marks a %s product out of stock when the supplier has none",
    (status) => {
      const result = decideStockChanges(
        [product({ stock_status: status })],
        [unavailable("B000000001")]
      );
      expect(result.markedOutOfStock).toHaveLength(1);
      expect(result.markedOutOfStock[0]).toMatchObject({ from: status, to: "out_of_stock" });
    }
  );

  it("leaves an already out-of-stock product alone", () => {
    const result = decideStockChanges(
      [product({ stock_status: "out_of_stock" })],
      [unavailable("B000000001")]
    );
    expect(result.markedOutOfStock).toHaveLength(0);
    expect(result.restockedToInStock).toHaveLength(0);
  });

  it("changes nothing when availability is indeterminate, and counts it", () => {
    const result = decideStockChanges([product()], [unknown("B000000001")]);
    expect(result.markedOutOfStock).toHaveLength(0);
    expect(result.restockedToInStock).toHaveLength(0);
    expect(result.indeterminate).toBe(1);
  });

  it("changes nothing when the provider returned no row for the ASIN at all", () => {
    const result = decideStockChanges([product()], []);
    expect(result.markedOutOfStock).toHaveLength(0);
    expect(result.indeterminate).toBe(1);
  });

  it("restocks a product the sync itself marked out of stock", () => {
    const result = decideStockChanges(
      [product({ stock_status: "out_of_stock", stock_auto_managed: true })],
      [availableNow("B000000001")]
    );
    expect(result.restockedToInStock).toHaveLength(1);
    expect(result.restockedToInStock[0]).toMatchObject({ to: "in_stock" });
  });

  it("never overrides an out-of-stock status the admin set by hand", () => {
    // No stock_auto_managed marker: a deliberate admin decision, which the
    // sync must not silently undo just because the supplier has stock.
    const result = decideStockChanges(
      [product({ stock_status: "out_of_stock" })],
      [availableNow("B000000001")]
    );
    expect(result.restockedToInStock).toHaveLength(0);
  });

  it("matches products to results on a trimmed ASIN", () => {
    const result = decideStockChanges(
      [product({ amazon_asin: " B000000001 " })],
      [unavailable("B000000001")]
    );
    expect(result.markedOutOfStock).toHaveLength(1);
  });
});
