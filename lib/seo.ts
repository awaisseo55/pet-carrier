import { personSlug } from "./people";

// Trailing slash stripped defensively: NEXT_PUBLIC_SITE_URL has been set with
// one on Vercel before, which double-slashes every concatenated URL below
// (sitemap entries, JSON-LD, etc.) and got flagged by Ahrefs as both a
// "double slash in URL" and "3XX redirect in sitemap" issue.
const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || "https://pet-carrier.co.uk").replace(/\/+$/, "");

export function organizationJsonLd() {
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: "Pet Carrier",
    url: siteUrl,
    logo: `${siteUrl}/logo.png`,
    description: "Everything for your pet on the move and at rest.",
    address: {
      "@type": "PostalAddress",
      streetAddress: "10 Stafford Road",
      addressLocality: "Preston",
      postalCode: "PR1 6LB",
      addressCountry: "GB",
    },
    sameAs: [
      "https://www.instagram.com/petcarrieruk",
      "https://www.facebook.com/petcarrieruk",
      "https://www.tiktok.com/@petcarrieruk",
    ],
    contactPoint: {
      "@type": "ContactPoint",
      contactType: "customer service",
      email: "orders@pet-carrier.co.uk",
      areaServed: "GB",
    },
  };
}

export function websiteJsonLd() {
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: "Pet Carrier",
    url: siteUrl,
    potentialAction: {
      "@type": "SearchAction",
      target: {
        "@type": "EntryPoint",
        urlTemplate: `${siteUrl}/carriers?q={search_term_string}`,
      },
      "query-input": "required name=search_term_string",
    },
  };
}

export function breadcrumbJsonLd(items: { name: string; url: string }[]) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: item.name,
      item: `${siteUrl}${item.url}`,
    })),
  };
}

export function faqJsonLd(faqs: { question: string; answer: string }[]) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faqs.map((faq) => ({
      "@type": "Question",
      name: faq.question,
      acceptedAnswer: {
        "@type": "Answer",
        text: faq.answer,
      },
    })),
  };
}

export function collectionPageJsonLd({
  name,
  description,
  url,
  items = [],
}: {
  name: string;
  description: string;
  url: string;
  /** Each item's own page, so the ItemList points somewhere rather than just naming products. */
  items?: { name: string; url: string }[];
}) {
  return {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    name,
    description,
    url: `${siteUrl}${url}`,
    ...(items.length > 0
      ? {
          mainEntity: {
            "@type": "ItemList",
            itemListElement: items.map((item, index) => ({
              "@type": "ListItem",
              position: index + 1,
              name: item.name,
              url: `${siteUrl}${item.url}`,
            })),
          },
        }
      : {}),
  };
}

export function articleJsonLd(post: {
  title: string;
  excerpt: string;
  cover_image: string;
  slug: string;
  author: string;
  reviewed_by?: string;
  reviewed_by_role?: string;
  published_at: string;
  updated_at?: string;
}) {
  return {
    "@context": "https://schema.org",
    "@type": "Article",
    headline: post.title,
    description: post.excerpt,
    image: post.cover_image.startsWith("http") ? post.cover_image : `${siteUrl}${post.cover_image}`,
    datePublished: post.published_at,
    dateModified: post.updated_at || post.published_at,
    author: {
      "@type": "Person",
      name: post.author,
      url: `${siteUrl}/author/${personSlug(post.author)}`,
    },
    ...(post.reviewed_by
      ? {
          reviewedBy: {
            "@type": "Person",
            name: post.reviewed_by,
            jobTitle: post.reviewed_by_role,
            url: `${siteUrl}/reviewer/${personSlug(post.reviewed_by)}`,
          },
        }
      : {}),
    publisher: {
      "@type": "Organization",
      name: "Pet Carrier",
      logo: {
        "@type": "ImageObject",
        url: `${siteUrl}/placeholders/logo.png`,
      },
    },
    mainEntityOfPage: {
      "@type": "WebPage",
      "@id": `${siteUrl}/blog/${post.slug}`,
    },
  };
}

export function productJsonLd(
  product: {
    title: string;
    short_description: string;
    images: string[];
    slug: string;
    price: number;
    compare_at_price?: number | null;
    sku: string;
    brand: string;
    stock_status: string;
    variants?: { price: number; sku: string; inStock: boolean }[];
  },
  ratings?: {
    averageRating: number;
    reviewCount: number;
    reviews: { rating: number; authorName: string; createdAt: string; body: string }[];
  },
  // Live shipping values, passed in from the product page so this stays in
  // step with data/settings.json rather than hardcoding a second copy.
  commerce?: { shippingCost: number; freeShippingThreshold: number }
) {
  // Google's merchant listing docs treat shippingDetails and
  // hasMerchantReturnPolicy as the fields that earn the delivery and returns
  // annotations on a free Shopping listing. Without them the offer still
  // validates but loses those annotations, and Merchant Center warns.
  // Figures mirror /shipping (1 to 3 working days to dispatch, 2 to 5 in
  // transit) and /returns (14 days, buyer pays change-of-mind postage).
  const shippingDetails = commerce && {
    "@type": "OfferShippingDetails",
    shippingRate: {
      "@type": "MonetaryAmount",
      value: (product.price >= commerce.freeShippingThreshold ? 0 : commerce.shippingCost).toFixed(2),
      currency: "GBP",
    },
    shippingDestination: {
      "@type": "DefinedRegion",
      addressCountry: "GB",
    },
    deliveryTime: {
      "@type": "ShippingDeliveryTime",
      handlingTime: { "@type": "QuantitativeValue", minValue: 1, maxValue: 3, unitCode: "DAY" },
      transitTime: { "@type": "QuantitativeValue", minValue: 2, maxValue: 5, unitCode: "DAY" },
    },
  };

  const hasMerchantReturnPolicy = {
    "@type": "MerchantReturnPolicy",
    applicableCountry: "GB",
    returnPolicyCategory: "https://schema.org/MerchantReturnFiniteReturnWindow",
    merchantReturnDays: 14,
    returnMethod: "https://schema.org/ReturnByMail",
    // Change-of-mind returns are at the buyer's cost, see /returns.
    returnFees: "https://schema.org/ReturnShippingFees",
  };

  // Google treats an offer whose priceValidUntil has passed as stale, so this
  // is always a year out from render rather than a fixed date that rots.
  const priceValidUntil = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);

  const sharedOffer = {
    url: `${siteUrl}/product/${product.slug}`,
    priceCurrency: "GBP",
    itemCondition: "https://schema.org/NewCondition",
    priceValidUntil,
    ...(shippingDetails && { shippingDetails }),
    hasMerchantReturnPolicy,
  };

  const offers =
    product.variants && product.variants.length > 0
      ? {
          "@type": "AggregateOffer",
          ...sharedOffer,
          lowPrice: Math.min(...product.variants.map((v) => v.price)).toFixed(2),
          highPrice: Math.max(...product.variants.map((v) => v.price)).toFixed(2),
          offerCount: product.variants.length,
          availability: product.variants.some((v) => v.inStock)
            ? "https://schema.org/InStock"
            : "https://schema.org/OutOfStock",
        }
      : {
          "@type": "Offer",
          ...sharedOffer,
          price: product.price.toFixed(2),
          availability:
            product.stock_status === "out_of_stock"
              ? "https://schema.org/OutOfStock"
              : "https://schema.org/InStock",
        };

  const hasRatings = !!ratings && ratings.reviewCount > 0;

  return {
    "@context": "https://schema.org",
    "@type": "Product",
    name: product.title,
    description: product.short_description,
    image: product.images.map((img) => (img.startsWith("http") ? img : `${siteUrl}${img}`)),
    sku: product.sku,
    brand: {
      "@type": "Brand",
      name: product.brand || "Pet Carrier",
    },
    offers,
    ...(hasRatings && {
      aggregateRating: {
        "@type": "AggregateRating",
        ratingValue: ratings!.averageRating.toFixed(1),
        reviewCount: ratings!.reviewCount,
        bestRating: "5",
        worstRating: "1",
      },
      review: ratings!.reviews.slice(0, 5).map((r) => ({
        "@type": "Review",
        reviewRating: {
          "@type": "Rating",
          ratingValue: r.rating,
        },
        author: {
          "@type": "Person",
          name: r.authorName,
        },
        datePublished: r.createdAt,
        reviewBody: r.body,
      })),
    }),
  };
}

export { siteUrl };
