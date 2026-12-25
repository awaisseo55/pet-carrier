export type StockStatus = "in_stock" | "low_stock" | "out_of_stock";

/** "amazon" is the default when absent, see getProductSource() in lib/products.ts. Sourcing channel, not a customer-facing label. */
export type ProductSource = "amazon" | "temu";

export type VariantType = "size" | "colour" | "size-colour";

export interface ProductVariant {
  id: string;
  type: VariantType;
  size?: string;
  /** Display label including dimensions, e.g. "M (43x32x30cm)". */
  sizeLabel?: string;
  colour?: string;
  /** Hex colour for a plain swatch, e.g. "#8B8578". Omit to fall back to colourImage or an initial letter. */
  colourHex?: string;
  /** Product image for this colour, also swapped in as the gallery's primary image when selected. */
  colourImage?: string;
  price: number;
  compareAtPrice?: number;
  sku: string;
  /** Internal fulfilment link for this specific variant, same "never reaches the client" rule as Product.amazon_url. */
  amazonUrl?: string;
  inStock: boolean;
}

/** Variant shape once amazonUrl (an internal fulfilment link) has been stripped for the client, see PublicProduct. */
export type PublicProductVariant = Omit<ProductVariant, "amazonUrl">;

export interface Product {
  id: string;
  slug: string;
  title: string;
  description: string;
  short_description: string;
  features: string[];
  specifications: Record<string, string>;
  /** For a variant product, this is the lowest variant price ("From £X"). */
  price: number;
  compare_at_price: number | null;
  sku: string;
  stock_status: StockStatus;
  stock_count?: number;
  /**
   * Set by the supplier stock sync (lib/stock-sync.ts) when it was the thing
   * that marked this product out of stock, so a later run may put it back to
   * in_stock once the supplier has it again. Absent on a status the admin set
   * by hand, which the sync therefore never overrides. See CLAUDE.md,
   * "Supplier stock sync".
   */
  stock_auto_managed?: boolean;
  /** ISO timestamp of the last successful supplier availability check for this product, whether or not stock_status changed. */
  stock_checked_at?: string;
  images: string[];
  /** Paths into lib/categories.ts CATEGORIES, e.g. "carriers/dog-carriers/small-dog-carriers". A product can belong to several. */
  category_slugs: string[];
  size_range: string;
  weight_capacity: string;
  brand: string;
  amazon_asin: string;
  /** Internal fulfilment link used by staff to order the item for repackaging, see CLAUDE.md. Despite the field name, this also holds non-Amazon supplier URLs (e.g. Temu) when source is set accordingly. */
  amazon_url: string;
  /** Sourcing channel, absent means "amazon" (the only channel that existed before this field was added), see getProductSource() in lib/products.ts. */
  source?: ProductSource;
  is_active: boolean;
  is_featured?: boolean;
  created_at: string;
  updated_at: string;
  markup_percentage: number;
  meta_title?: string;
  meta_description?: string;
  faqs?: { question: string; answer: string }[];
  hasVariants?: boolean;
  variantType?: VariantType;
  variants?: ProductVariant[];
  /** Cached aggregate review stats, kept in sync by lib/reviews.ts's syncProductRatingStats whenever a review is created, its status changes, or it's deleted. Undefined until the first review event (or the one-time scripts/backfill-review-ratings.mjs run). */
  averageRating?: number;
  reviewCount?: number;
  ratingBreakdown?: RatingBreakdown;
  /**
   * Category filter facets. Optional: when unset, lib/product-facets.ts
   * infers them on read from category_slugs, title, specifications and
   * variants, so older products filter correctly without a data migration.
   * Set explicitly here only when inference would get it wrong.
   */
  petTypes?: string[];
  petSizes?: string[];
  styles?: string[];
  colours?: string[];
}

/**
 * The shape of a product as it may ever reach a public "use client" component
 * (the add-to-basket section). Anything server-rendered as plain text is
 * already safe, but props passed across a client-component boundary get
 * serialised into the page's RSC payload, so every internal-only field must be
 * stripped first: `amazon_url` (and each variant's own amazonUrl) is our
 * fulfilment link, `markup_percentage` is our profit margin, and
 * `amazon_asin` identifies the source listing. See CLAUDE.md, "Never name the
 * sourcing channel in customer-facing copy". The latter two were previously
 * serialised into every listing page, i.e. readable in view-source.
 */
export type PublicProduct = Omit<
  Product,
  "amazon_url" | "variants" | "markup_percentage" | "amazon_asin"
> & {
  variants?: PublicProductVariant[];
};

/**
 * The narrow projection a product *card* needs. Listing pages (category,
 * search, homepage rails, related products) render many products at once, and
 * shipping the full PublicProduct put each one's description, specifications,
 * features and FAQs into the client payload: ~750 KB of the 1 MB /carriers
 * document. Filter facets are resolved server-side here so getProductFacets()
 * short-circuits on the client and never needs the heavy source fields.
 */
export type ListingProduct = Pick<
  Product,
  | "id"
  | "slug"
  | "title"
  | "brand"
  | "price"
  | "compare_at_price"
  | "images"
  | "stock_status"
  // Needed by the "newest" sort in lib/product-filters.ts.
  | "created_at"
> & {
  averageRating?: number;
  reviewCount?: number;
  petTypes: string[];
  petSizes: string[];
  styles: string[];
  colours: string[];
};

export type OrderStatus =
  | "pending_payment"
  | "paid"
  | "ordered_from_amazon"
  | "dispatched"
  | "delivered"
  | "cancelled";

export type DeliveryOption = "standard" | "express" | "next_day";

export interface OrderItem {
  product_id: string;
  slug: string;
  title: string;
  image: string;
  quantity: number;
  price: number;
  amazon_url: string;
  /** Set when this line is a specific variant, e.g. "PC-B0GX1PNS8V-XL-GREEN". */
  variant_sku?: string;
  /** Human-readable selection, e.g. "Size: L, Colour: Grey", for admin fulfilment. */
  variant_label?: string;
}

/** "card" is the default when reading an existing order that predates this field, see getOrderPaymentMethod() in lib/orders.ts. */
export type PaymentMethod = "card" | "cash_on_delivery";

export interface Order {
  id: string;
  /** Optional because cash-on-delivery orders never go through Stripe. Never fabricate a fake Stripe id for a COD order, leave this unset instead. */
  stripe_session_id?: string;
  /** Absent on orders created before this field existed; treat as "card", see getOrderPaymentMethod(). */
  payment_method?: PaymentMethod;
  customer_name: string;
  customer_email: string;
  customer_phone?: string;
  shipping_address: {
    line1: string;
    line2?: string;
    city: string;
    county?: string;
    postcode: string;
    country: string;
    delivery_instructions?: string;
  };
  items: OrderItem[];
  delivery_option: DeliveryOption;
  coupon_code?: string;
  discount: number;
  subtotal: number;
  shipping_cost: number;
  vat: number;
  total: number;
  status: OrderStatus;
  payment_status: "pending" | "paid" | "failed" | "refunded";
  /** Set by admin before or when marking an order dispatched. */
  courier_name?: string;
  tracking_number?: string;
  /** Only ever rendered as a link when it's a genuine http(s) URL, see isSafeTrackingUrl() in lib/email.ts. */
  tracking_url?: string;
  /**
   * Why this order was cancelled: one of ORDER_CANCELLATION_REASONS' `value`s
   * in lib/constants.ts. Required before the cancellation email can be sent,
   * the same way tracking details are required before the dispatch email, so
   * a customer is never told "cancelled" with no explanation. Absent on
   * orders cancelled before this field existed.
   */
  cancellation_reason?: string;
  /** The admin's own wording, added to the cancellation email underneath the preset sentence. Mandatory when the reason is "other". Customer-visible, so it must be escaped like any other value reaching an email. */
  cancellation_note?: string;
  /** Set on order creation from the completed Checkout Session, so a refund never needs to re-fetch the session. Absent on orders created before this field existed or paid by cash on delivery, see the refund route's fallback lookup. */
  stripe_payment_intent_id?: string;
  /** Cumulative amount refunded so far, in pounds. Absent/0 means nothing refunded yet. payment_status only flips to "refunded" once this reaches order.total, a partial refund leaves payment_status as "paid" with this set below total. */
  refunded_amount?: number;
  /** One entry per successful Stripe refund, oldest first, for a visible audit trail on the order detail page. */
  refunds?: { id: string; amount: number; created_at: string }[];
  /**
   * Durable per-order sent-once markers so webhook retries, repeated identical
   * admin status updates, or page refreshes can never trigger a duplicate
   * transactional email. Absent means "not sent yet", never inferred from
   * order.status alone.
   */
  confirmation_email_sent_at?: string;
  owner_notification_sent_at?: string;
  dispatch_email_sent_at?: string;
  cancellation_email_sent_at?: string;
  delivered_email_sent_at?: string;
  /**
   * GA4 client and session ids, captured in the browser at checkout and
   * carried through so the server-side `purchase` event (lib/analytics-server.ts)
   * attributes the sale to the session the customer actually arrived in.
   * Absent on orders placed before this existed, or when GA was blocked.
   */
  ga_client_id?: string;
  ga_session_id?: string;
  /** Sent-once marker for the GA4 purchase event, same contract as the email markers above: a webhook retry must not double-count revenue. */
  analytics_purchase_sent_at?: string;
  created_at: string;
  updated_at: string;
}

export interface SiteSettings {
  store_name: string;
  tagline: string;
  contact_email: string;
  contact_phone: string;
  contact_address: string;
  social_instagram: string;
  social_facebook: string;
  social_tiktok: string;
  default_markup_percentage: number;
  free_shipping_threshold: number;
  standard_shipping_cost: number;
  express_shipping_cost: number;
  next_day_shipping_cost: number;
  vat_rate: number;
  currency: string;
  admin_notification_email: string;
}

export interface HomepageSettings {
  hero_heading: string;
  hero_subheading: string;
  trust_badges: string[];
  featured_product_id: string | null;
  shop_by_pet_categories: string[];
}

export interface BlogFaq {
  question: string;
  answer: string;
}

export interface BlogComparisonTable {
  heading: string;
  headers: string[];
  rows: string[][];
}

export interface BlogPost {
  id: string;
  slug: string;
  title: string;
  excerpt: string;
  content: string;
  cover_image: string;
  category: string;
  author: string;
  reviewed_by?: string;
  reviewed_by_role?: string;
  published_at: string;
  updated_at?: string;
  is_draft?: boolean;
  // Structured content blocks, rendered as dedicated components rather than
  // parsed out of `content`, see components/blog/. All optional so a post
  // can be as simple or as fully built-out as the topic warrants.
  quick_answer?: string[];
  checklist_heading?: string;
  checklist_items?: string[];
  common_mistakes?: string[];
  comparison_table?: BlogComparisonTable;
  editorial_note?: string;
  faqs?: BlogFaq[];
  related_slugs?: string[];
  // Live "shop this section" product blocks: rendered directly after the H2
  // whose heading text matches `after_heading`, pulling real, currently
  // in-stock products for `category_path` at request time (see
  // components/blog/category-product-showcase.tsx) rather than storing
  // static product IDs here, so it never goes stale as the catalogue changes.
  section_products?: { after_heading: string; category_path: string; limit?: number }[];
}

export interface CartItem {
  product_id: string;
  slug: string;
  title: string;
  image: string;
  price: number;
  quantity: number;
  stock_status: StockStatus;
  saved_for_later?: boolean;
  /** Set when the selected line is a specific variant, e.g. "PC-B0GX1PNS8V-XL-GREEN". Combined with product_id, this is a cart line's real identity, so two variants of the same product are separate lines. */
  variant_sku?: string;
  /** Human-readable selection shown in the cart, e.g. "Size: L, Colour: Grey". */
  variant_label?: string;
}

export type CouponType = "percentage" | "fixed";

export interface Coupon {
  id: string;
  code: string;
  type: CouponType;
  value: number;
  min_order_value: number;
  valid_from: string;
  valid_until: string;
  usage_limit: number;
  usage_count: number;
  is_active: boolean;
  created_at: string;
}

export type ReviewStatus = "approved" | "pending" | "rejected";

export interface Review {
  id: string;
  productId: string;
  productSlug: string;
  rating: number; // 1-5
  title?: string;
  body: string;
  authorName: string; // "Anonymous" if the reviewer chose that option
  authorEmail: string; // stored but never displayed publicly
  images: string[]; // R2 public URLs
  isVerified: boolean;
  isAnonymous: boolean;
  helpfulCount: number;
  createdAt: string; // ISO date
  status: ReviewStatus;
  /** SHA-256 of the submitting IP, internal only, used for the 1-review-per-IP-per-product-per-hour rate limit. Never sent to the client. */
  ipHash?: string;
}

/** Review shape once authorEmail and ipHash (internal-only fields) have been stripped for public display, same pattern as PublicProduct. */
export type PublicReview = Omit<Review, "authorEmail" | "ipHash">;

export interface RatingBreakdown {
  5: number;
  4: number;
  3: number;
  2: number;
  1: number;
}

export interface ProductRatingStats {
  averageRating: number;
  reviewCount: number;
  ratingBreakdown: RatingBreakdown;
}

export type SubscriberSource = "welcome_popup" | "footer";

export interface Subscriber {
  id: string;
  email: string;
  source: SubscriberSource;
  created_at: string;
}

export interface CategoryOverride {
  path: string;
  name?: string;
  intro?: string;
  why_choose?: string;
  sizing_guide?: string;
  meta_title?: string;
  meta_description?: string;
  image?: string;
  faqs?: { question: string; answer: string }[];
  featured_product_ids?: string[];
}
