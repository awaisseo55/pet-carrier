# Pet Carrier — CLAUDE.md

Project rules for working on pet-carrier.co.uk. Read this before making changes.

## What this is

Pet Carrier is a UK e-commerce store, a **specialist pet carrier retailer** (dogs, cats, small
animals and birds). We do not sell toys, food, treats, grooming or health products, that's out of
scope. **Beds and Strollers were removed from the site entirely in 2026-09** (owner decision:
concentrate topical/SEO focus on the domain's core carrier keyword rather than becoming a general
pet-products store, see the "Category architecture" section below for what that removal touched).
If you're ever asked to add a non-carrier pet product category, flag this decision and confirm
before doing so, don't silently reintroduce it.

Products are sourced from Amazon UK via a family member's Amazon Business account, repackaged and
dispatched under the Pet Carrier brand by a UK Ltd company. Owner: Muhammad Awais, an SEO
professional. Goal: build a profitable, curated e-commerce brand, potentially sold in 12 to 18
months. That means the code should stay clean and easy for a buyer's technical due diligence, not
just easy for us to hack on.

## Tech stack

- Next.js 15 App Router, TypeScript, React 19
- Tailwind CSS v4 (CSS-based `@theme`, no `tailwind.config.js`)
- shadcn/ui-style components in `components/ui/` (hand-maintained, not CLI-generated)
- Framer Motion for subtle animation, lucide-react for icons
- next-themes for optional dark mode (light is default and primary)
- Data layer: JSON files under `/data` (`products.json`, `orders.json`, `customers.json`,
  `settings.json`, `homepage.json`, `blog.json`, `coupons.json`, `category-content.json`),
  accessed only through `lib/*.ts` helpers. Never read/write these files directly from a page or
  API route, go through the lib functions so the storage layer can be swapped for
  Supabase/Postgres later without touching call sites. The actual disk I/O for these files is
  centralised in `lib/data-store.ts`: locally it reads/writes the files in `/data` exactly as
  before, but on Vercel (whose serverless filesystem is read-only outside `/tmp`) it transparently
  reads and writes the same JSON through **Cloudflare R2** instead (S3-compatible, via
  `@aws-sdk/client-s3`, see `lib/r2-client.ts`), once the R2 env vars are set. **Never use
  `@vercel/blob`**, that store was retired in favour of R2's much larger free tier. Storage is
  split across **two R2 buckets** on the same account: `R2_DATA_BUCKET_NAME` has no public access
  enabled and holds the `/data/*.json` files (customer emails, password hashes and order details
  live in these and must never be fetchable by URL, reads/writes go through authenticated
  `GetObjectCommand`/`PutObjectCommand` only), and `R2_BUCKET_NAME` has its public dev URL enabled
  and holds product/category/hero images only, served directly as
  `${NEXT_PUBLIC_R2_PUBLIC_URL}/<key>` with no proxy route. **Never write anything containing
  customer data to `R2_BUCKET_NAME`** or enable public access on `R2_DATA_BUCKET_NAME`, that would
  make it fetchable by anyone who guesses the key. This keeps the JSON-shaped data model and the
  `lib/*.ts` call sites unchanged, see `.env.local.example` for setup. Product/category/hero image
  uploads have the equivalent split in `lib/image-store.ts`. Never write to the local filesystem
  when running on Vercel, it's read-only outside `/tmp`.
- **Never overwrite an R2 data file (`products.json`, `reviews.json`, `orders.json`, `customers.json`,
  `category-content.json`, etc.) with the local git-tracked copy from `/data`.** Real incident: an
  out-of-band script pushed the local `products.json` straight to R2 to add a couple of fields, which
  silently reset every product's `averageRating`/`reviewCount`/`ratingBreakdown` back to unset,
  because those fields are runtime-only, computed by `syncProductRatingStats()` in `lib/reviews.ts`
  and never committed to git. Production had genuine customer reviews live at the time; the fix took
  two days to notice because the review *list* still rendered correctly (it reads `reviews.json`
  fresh), only the star-rating summary silently reverted to "Be the first to review". The same class
  of loss applies to anything else computed and written back at runtime rather than authored in git:
  order records, coupon usage counts, admin-added custom categories (`category-content.json`'s
  `custom`/`deleted` arrays). **If you ever need to script a direct R2 write outside the running app
  (emergency fix, backfill, migration), always read the current live object from R2 first, patch only
  the specific fields you intend to change, and write that back, never `PutObjectCommand` a
  locally-sourced file wholesale.** The one safe exception is a first-time seed of a file that has
  never been written to in production.
- **Product images**: `NEXT_PUBLIC_R2_PUBLIC_URL` is a custom domain
  (`images.pet-carrier.co.uk`) attached to the R2 bucket via Cloudflare, and `next.config.ts` sets
  `images.unoptimized: true`, so images are served straight from R2 with no Vercel image
  optimisation in between. See the **"Product images: rules to prevent broken images"** section
  below before touching anything image-related, it documents three separate real production
  outages and the exact rules that prevent each one recurring.
- Stripe for card payments (Checkout Sessions, redirect flow, discounts applied as one-time Stripe
  coupons) plus an optional cash-on-delivery flow behind a feature flag, Resend for transactional
  email, Anthropic Claude for AI content rewriting of Amazon listings, cheerio + sharp for the
  Amazon scrape/image pipeline. See the **"Transactional email"** and **"Cash on delivery
  checkout"** sections below.
- Vitest for automated tests (`npm run test`), covering the shared checkout calculation, coupon
  and free-shipping rules, HTML escaping, contact-form validation, order idempotency, and Resend's
  thrown-vs-returned error handling. Config in `vitest.config.ts`, tests in `tests/`.

## Product images: rules to prevent broken images

Product images have broken in production three separate times from three genuinely different
causes. Read this in full before changing anything related to image storage, domains, or
`next.config.ts`'s `images` block, don't assume a fix for one of these automatically covers the
others.

**Current architecture** (as of the 2026-08 R2 custom-domain migration): product/category/hero
images live in the public R2 bucket (`R2_BUCKET_NAME`), served via a Cloudflare custom domain at
`NEXT_PUBLIC_R2_PUBLIC_URL` (currently `images.pet-carrier.co.uk`, attached to the bucket under R2
→ Custom Domains in the Cloudflare dashboard). `next.config.ts` sets `images.unoptimized: true`, so
`next/image` serves the R2 file directly as-is rather than proxying it through Vercel's
`/_next/image` optimiser. This is deliberate, not a shortcut: `lib/image-pipeline.ts` already
resizes and converts every upload to correctly-sized WebP (1200×1200 main, 400×400 thumb, 2000px-cap
zoom) at upload time, so there's no real optimisation left for Vercel to do, and leaving Vercel's
optimiser in the loop is what caused two of the three outages below.

**The three failure modes, so you recognise them if they recur:**

1. **A stale/dead image URL sitting in data that nothing checks.** A prior incomplete Vercel Blob →
   R2 migration left four products with a `/api/blob/...` URL (a deleted proxy route) in
   `variants[0].colourImage`, invisible because it's a nested field, not the top-level `images[]`
   array everyone reflexively checks. Symptom: that product's default/hero image was broken, other
   images on the same product were fine.
2. **The R2 public bucket's free `*.r2.dev` "dev" URL is rate-limited and not meant for production**
   (Cloudflare's own documentation says so). `next/image`'s optimiser (when not `unoptimized`)
   re-fetches every `srcset` width from the origin on every cache miss, generating far more origin
   requests than a plain `<img>` tag, and can trip that rate limit under real traffic. Symptom:
   images broken on first load, then loading fine once clicked into (a plain `<img>` tag, e.g. the
   lightbox in `components/product/image-lightbox.tsx`, only ever needs one request).
3. **Vercel's Image Optimization has its own monthly usage quota on the Hobby plan, keyed by source
   URL.** Bulk-migrating every product image to a new hostname (to fix #2) made all ~400 of them
   look like brand-new source images to Vercel's optimiser at once, which exceeded the quota and
   made `/_next/image` return `402 Payment Required` for every product image sitewide, even though
   the images themselves were fine and directly reachable. Symptom: every product image broken
   everywhere, but the page itself and every other asset (JS, CSS, fonts) returns 200. This is why
   `unoptimized: true` is now set, it removes Vercel's optimiser from the path entirely so this
   class of failure can't recur.
4. **Cloudflare's edge cache can hold a stale copy of an R2 object key even after the origin object
   has been overwritten**, despite the response showing `cf-cache-status: DYNAMIC` (which describes
   that specific request, not a guarantee the URL was never cached elsewhere/earlier). Confirmed in
   practice: uploading a wrong image to a key, then overwriting the same key with the correct image,
   left the bare URL intermittently serving the old bytes on repeat `curl` checks, while a
   cache-busting `?t=` query string reliably returned the fresh content. Symptom: an image looks
   correct when checked with a cache-busting param but wrong (or stale) when requested at its real,
   bare URL, exactly as the browser/`next/image` will request it, with no way to see this from the
   admin UI or the JSON data alone. **Never overwrite an R2 image key to "fix" wrong content once
   the bare URL may have been requested even once. Upload to a brand-new key instead** and update
   the record to point at that new key, then verify the *bare* URL (no query string) directly.
5. **Serving the 1200x1200 file into a 300px grid tile, so a listing page weighed ~26 MB.** Found
   2026-11 from an owner screenshot of `/carriers/dog-carriers` with every product image showing
   alt text while the page itself, the logo and all other assets rendered fine. Nothing was wrong
   server-side: all 169 image requests returned `200`, `cf-cache-status: HIT`, and a 100-parallel
   burst of 338 requests from the same machine returned 338 `200`s, so it was neither failure mode
   #2 nor #3. The cause was pure weight. `images.unoptimized: true` means `next/image` emits no
   `srcset` and the `sizes` attribute does nothing, so whatever URL is on the record is the file
   the browser downloads at full size. `Product.images` holds only the 1200x1200 `-main.webp`
   (~115 KB each), the card rendered two of them per product (main plus the hover photo), and 86
   products came to 169 requests and 25.8 MB on one page. On a constrained connection the browser
   stalls and abandons image fetches, and when the HTTP/2 connection to the image host gives up,
   every in-flight image fails at the same moment, which is why it looks like a total outage of
   one hostname and is intermittent rather than reproducible. **The symptom is identical to the
   other four, so measure the page's total image bytes and request count before assuming a cause.**
   Fixed by `components/product/thumb-image.tsx`, which requests the 400x400 `-thumb.webp` variant
   (~16 KB) for any tile rendered well under 400px: 169 requests / 25.8 MB became 86 / 1.6 MB.

**Image sizes: which stored variant to use**

`lib/image-pipeline.ts` writes three sizes per photo (`-main.webp` 1200x1200, `-thumb.webp`
400x400, `-zoom.webp` 2000px cap) but only the main URL is stored on `Product.images`. Because
nothing resizes in flight, choosing the right stored file is the only performance lever there is.

- **Any product photo rendered well under 400px must use `components/product/thumb-image.tsx`**
  (listing cards, gallery strips, colour swatches, cart rows), never a bare `next/image`.
  `ThumbImage` derives the thumb URL via `lib/image-variants.ts` and falls back to the full-size
  URL if that variant 404s, so it can never be worse than the full-size image. The product page's
  main gallery image and the lightbox deliberately keep the full size.
- **`npm run check:thumbs`** reports any product image that is missing its thumb variant *or* that
  no longer exists in the bucket at all, and exits non-zero. Run it after adding products.
  **`npm run backfill:thumbs`** generates the missing thumbs. The backfill only ever writes keys
  that do not already exist, so it cannot trip failure mode #4.
- The thumb check is also the only thing that verifies a referenced image actually resolves.
  `npm run check:images` validates hostnames only, which is how a dead
  `variants[].colourImage` URL (failure mode #1 again, on the DONYER POWER blue carrier) sat
  unnoticed until the 2026-11 sweep.

**Strict rules going forward:**

- **Never re-enable Vercel's image optimiser** (i.e. never remove `images.unoptimized: true` from
  `next.config.ts`) without a deliberate reason, and if you do, re-read failure modes #2 and #3
  above first and check the current Vercel plan's Image Optimization quota before doing anything
  that touches many image URLs at once.
- **Whenever you change where an image is served from** (new bucket, new domain, re-upload,
  storage migration), grep/search every field that can hold an image URL, not just `images[]`:
  that's `images[]`, `variants[].colourImage`, category/hero images in
  `data/category-content.json`, and `data/homepage.json`. `scripts/check-image-domains.mjs`
  (`npm run check:images`) checks `images[]` and `variants[].colourImage` automatically, extend it
  if a new image-bearing field is ever added to `Product` or elsewhere.
- **Run `npm run check:images` before every push that touches product data or image config.** It
  cross-checks every image hostname in `data/products.json` against `next.config.ts`'s configured
  hostnames and flags anything on a `.r2.dev` dev subdomain.
- **Never point `NEXT_PUBLIC_R2_PUBLIC_URL` at a `pub-<hash>.r2.dev` dev URL for production.**
  Always use a proper custom domain attached to the bucket via Cloudflare R2 → Custom Domains (this
  requires the domain's zone to exist in the same Cloudflare account, a bare external CNAME without
  the zone present will not work, confirmed by trial).
- **When changing `NEXT_PUBLIC_R2_PUBLIC_URL` (or any env var `next.config.ts` reads), update it in
  Vercel's dashboard *and* trigger a fresh deploy in the same sitting.** Saving an env var alone
  does not rebuild anything; a deployment that started building before the save can silently ship
  with the old value baked in. Confirm the correct value actually shipped by checking a real
  `/_next/image` or image request in the deployed site's Network tab, not just that the env var
  shows "saved" in Vercel's UI.
- **A `200` on the page itself proves nothing about images.** A broken image can hide behind a
  perfectly successful page load. When verifying an image fix, check the actual image request's
  status code (Network tab, filter by the image extension or `_next/image`), not just that the page
  renders without a 500.
- **If product images are reported broken, check the browser Network tab's actual response codes
  before assuming a cause.** All three failure modes above produce visually identical symptoms
  (broken image icons) but need completely different fixes, don't guess from memory, verify.

## Voice and content rules

- **British English throughout**: colour, favourite, organise, £ not $. This is a hard rule.
- **Never use em dashes.** Use commas, colons, semicolons, brackets, or split into two sentences.
- Warm, friendly, professional tone, not corporate, not overly casual. Focus on the pet owner's
  experience.
- **Never make health claims.** Say "designed for comfort", not "prevents anxiety" or "reduces
  stress". Products are pet carriers, not medical devices.
- AI-generated product copy must be rewritten, not copied from Amazon. See `lib/ai-content.ts`.
- **Never name the sourcing channel in customer-facing copy.** The Amazon Business / Temu
  repackaging model is for developer eyes only, so don't write "sourced from Amazon", don't name
  Amazon in the disclaimer's sourcing paragraph, and don't surface `amazon_url` (the internal
  fulfilment link) anywhere outside admin pages and the owner's new-order email.
  - **Exception: "Amazon Basics" as a product brand stays.** Three products are genuinely
    manufactured under that brand, so it remains in `Product.brand`, the title, the slug and the
    description's "Brand:" line (2026-11 owner decision). Renaming it would misstate the
    manufacturer, which is a trading-standards problem and breaks Google Merchant Center's
    reseller brand rule, see the feed section below. What was removed was only the conversational
    repetition in body copy ("Amazon Basics has built the frame…"). If asked again to "remove
    Amazon everywhere", flag this distinction rather than renaming the brand.

## Product description formatting

Product descriptions are stored as markdown-lite text in `data/products.json` and rendered by
`lib/markdown-lite.tsx` (`renderRichText`), a small hand-rolled parser, not `react-markdown` or
`@tailwindcss/typography`. It splits on blank lines, so **every heading line must be followed by a
blank line before its paragraph text**, e.g.:

```
### Sturdy Frame with a Wooden Support Board

A reinforced cage structure keeps its shape...
```

not `### Sturdy Frame with a Wooden Support Board\nA reinforced cage structure...` on one line,
which the old block-splitter used to merge into a single bold `<h3>` (heading text and paragraph
concatenated). `renderRichText` now also defensively splits off only the first line of a heading
block as the heading even if a stray single newline slips in, but always author new descriptions
with a full blank line after every `##`/`###` heading regardless.

- H2 sections (`## `, e.g. "Key Features and Benefits") render as prominent section headings.
- H3 subsections under a `## Key Features` block (`### `) render as visually distinct feature
  titles, on their own line, with clear spacing above and below, never as inline bold text merged
  into the following paragraph.
- Never rely on CSS alone to fix heading/paragraph merging, if a heading and its text run together
  it's almost always a missing blank line in the stored markdown, not a styling bug.

## Internal linking

Product descriptions link to category pages inline as `[anchor text](/carriers/...)`, rendered by
`lib/markdown-lite.tsx`. There is no automated link-generation logic in the codebase, links are
authored directly into the description text, so these rules apply whenever writing or editing
product copy:

- Anchor text must contain the keyword that describes the destination category, e.g. link "dog
  sling" (not "hands-free") to `/carriers/dog-carriers/dog-slings`, "small dogs" to
  `/carriers/dog-carriers/small-dog-carriers`, "vet visits" to `/carriers/vet-visit-carriers`,
  "rabbit carrier" to `/carriers/small-animal-carriers/rabbit-carriers`. A short, natural
  descriptor that matches the category's distinguishing word(s) is fine (`"small dogs"`, `"car
  travel"`), it does not need to spell out "carrier" every time.
- Never link generic words or persona phrases ("your pet", "these", "here", "cat owners", a bare
  "carrier"/"hands-free" that names a feature rather than the destination) to a specific category
  page. Linking a single generic word like "carrier" to the top-level `/carriers` hub is fine,
  since that word is the hub's own keyword; it is not fine for a specific subcategory.
- If the destination's keyword doesn't appear naturally in the sentence, skip the link rather than
  force it onto the wrong word, a small rewrite to work the keyword in naturally is preferable to
  either forcing a mismatched anchor or leaving the paragraph unlinked.
- **Never leave an internal link pointing at a URL that redirects.** When a category slug is
  renamed, adding the `next.config.ts` redirect is only half the job: the links already authored
  into `data/products.json` descriptions must be repointed too. The 2026-08 "By Style" rename did
  only the redirect half, and 91 links across 50 products were still hopping through a 301 until
  2026-11. Redirects exist for external links and old bookmarks, not for our own internal linking.
  After any slug rename, grep every description for the old path in a markdown link target
  (`](\/carriers/old-slug)`) and repoint it, then assert zero remain.
- Preferred anchors for the pages where the obvious short phrase is too generic:
  **"vet visit pet carrier"** for `/carriers/pet-carriers-for-vet-visits` and **"airline approved
  pet carrier"** for `/carriers/pet-airline-approved-carriers` (owner's call, a bare "vet visits"
  or "airline approved" doesn't carry the keyword).

## Design system (do not deviate without asking)

**Forest & Amber, rebuilt 2026-11** at the owner's explicit request, working from a reference
comp the owner supplied (`~/Documents/want something like this.png`): a warm editorial
"premium pet brand" look, not a white/blue big-box one. This **replaced the 2026-07 Chewy-style
white/blue/orange system entirely**. If you see `blue-*` or `coral-*` Tailwind classes anywhere,
that's a regression from the old system, they no longer exist as tokens, use `forest-*` and
`ember-*`.

- **Page surface**: `bg-background` (#F4F6EF), a very slightly **green**-tinted off-white. The
  neutral ramp (`--color-gray-*`) is tinted green to match, and **red is kept at or below green in
  every step on purpose**: an earlier warm/beige ramp with red above green read as *pink* across
  the page background, which the owner flagged immediately. Keep that constraint if you retune it.
- **Cards and plates**: pure white (`bg-card`) sitting on the cream page. The contrast between the
  two is what gives the layout depth now the site is no longer white-on-white.
- **Sage panels**: `bg-forest-100` (#E3EDE0). This is the signature surface, used for feature
  blocks (carrier finder, size-guide banner, category page headers, product gallery frames and
  the delivery note in the buy box). Reach for a sage panel before reaching for a bordered card.
- **Dark surfaces**: `bg-forest-800` (#1C3B2E) for the footer, the top promo bar, the admin
  sidebar and the one "Why Pet Carrier" band on the homepage. `bg-forest-900` for the footer's
  bottom strip. Nothing else goes dark.
- **Colours** (all defined in `app/globals.css` under `:root` and mapped in `@theme inline`):
  - **Brand accent**: `forest-*` green. 700 (#14532D) and 800 (#1C3B2E) are the brand shades, used
    for headings, nav, links, primary buttons and selected states. **This family replaced
    `blue-*`.**
  - **Primary action**: `--primary` is **forest-800**, not amber. Add to Basket, Checkout, "Find my
    carrier" and every primary button are deep green, as in the reference comp.
  - **Amber accent**: `ember-*` (#C98B3A at 500). An *accent*, not a CTA: the short 3px rule under
    headlines, "Save £X" sale badges, eyebrow labels, footer column headings. **This family
    replaced `coral-*`.** Do not turn buttons amber.
  - **Success** (`success`, emerald, warmed toward the forest family): "In Stock", applied coupons,
    free-shipping progress. **Warning** (`warning`): low stock only. **Alert** (`alert`): error
    messages only, no longer used for sale badges (a pink-red badge fights this palette).
  - Star ratings stay `amber-400` gold, per the near-universal convention.
- **Fonts**: **Plus Jakarta Sans** (`--font-jakarta`) for body, UI, buttons, nav, labels, product
  titles and prices, and **Newsreader** (`--font-newsreader`, `font-heading`) as the display serif
  for `h1`/`h2`/`h3` only. The owner asked for Plus Jakarta Sans specifically; the serif pairing
  comes from the reference comp. Small text inside a heading context can opt out with `font-sans`.
  **Never use Fraunces, Geist, Inter, or Manrope**: Fraunces and Manrope belong to other brands
  under the same operator, and Inter is the retired Chewy-era face.
- **Shape language**: generous radii. `rounded-xl` on buttons and inputs, `rounded-2xl` on cards,
  `rounded-[1.5rem]`/`rounded-[2rem]` on sage panels, photo tiles and gallery frames. Soft shadows
  only; depth comes from the cream/white/sage contrast, not heavy shadow.
- **Photography over icons.** The owner's explicit steer was that the old build felt "AI" because
  it was "full of icons". Category tiles, the hero, the size-guide banner and the category page
  headers all use real photographs. Icons are small, thin-stroke and incidental. Do not add
  three-up circle-icon "feature" grids, that layout is what the rebuild removed.
- **Motion** (owner chose "maximum"): `components/motion/` holds the primitives, `Reveal`,
  `StaggerGroup`/`StaggerItem`, `Parallax` and `CountUp`. Every one of them checks
  `useReducedMotion()` and renders a plain element when it's on, and `app/globals.css` collapses
  CSS animations under the same media query. Reveals are `once: true` so content never re-animates
  on scroll-back. Keep both of those properties when adding motion.
- **Light mode only.** There is no dark mode toggle and no `.dark` overrides; `next-themes` is
  wired with `defaultTheme="light"` and `enableSystem={false}` purely so
  `components/ui/sonner.tsx` has a theme context. Don't add `dark:` classes.
- **Header navigation must always be visible without hovering.** This was a real bug once
  (invisible nav text), treat any regression here as critical. Only the Carriers mega menu panel
  is hover-triggered. The header keeps its persistent centre search bar on `md`+, collapsing to a
  toggle icon on mobile, and the deep-forest promo bar sits above it on every page
  (`components/layout/promo-bar.tsx`, rendered from `app/layout.tsx`).

## Category architecture

This is the part most likely to trip up future changes, read carefully.

- **Carrier-only as of 2026-09.** The site used to also carry Beds and Strollers as secondary
  top-level sections (`Section` was `"carriers" | "strollers" | "beds"`). Both were removed
  entirely: an SEO investigation found the homepage's equal-weight 3-category grid and ~40% of
  category URLs pointing at near-empty or fully-empty (0-product) Beds/Strollers pages was diluting
  topical relevance on a brand-new, carrier-keyword-matched domain, for two categories with no
  proven commercial value yet (Strollers had zero inventory ever; Beds had 6 products added days
  before removal, £0 in orders). `Section` in `lib/categories.ts` is now the single literal type
  `"carriers"`. If Beds or Strollers are ever revisited, the stated preference was a separate
  dedicated domain rather than reintroducing them here, confirm with the owner either way, don't
  silently re-add the `Section` union values.
  - Beds category URLs (`/beds/*`) and Strollers category URLs (`/strollers/*`), plus the 6
    discontinued bed product URLs, return a genuine HTTP 410 Gone via `middleware.ts` at the repo
    root, not a 404 or a redirect: several Beds pages were already indexed by Google, and 410 is
    the more accurate "intentionally, permanently removed" signal. If a URL is ever permanently
    removed again, follow this same pattern (`middleware.ts`) rather than only removing the route
    and letting it 404.
  - Bed products are deactivated (`is_active: false`) via `lib/products.ts`'s `getActiveProducts()`
    filter, not deleted, so the records are preserved if ever reactivated. `is_active: false`
    products still exist in `products.json`/R2 but are excluded from `generateStaticParams`, the
    sitemap, search, and every product listing, and their `/product/[slug]` page 404s (separately
    from the 410 the 6 specific ex-bed slugs get via middleware, which takes priority).
- The full category tree (carriers and every subcategory, around 44 nodes) is defined in code in
  `lib/categories.ts` as `CATEGORIES`. Each node has a `path` (e.g.
  `"carriers/dog-carriers/puppy-carriers"`), `section`, `level`, `parentPath`, `animal` and
  `descriptor`. Adding a node there is enough to publish a fully SEO-ready page, content is
  generated automatically.
- `lib/category-content.ts` generates the intro, why-choose, sizing guide and FAQ copy for a
  category from its `animal` and `descriptor` fields, using templated variation so pages don't
  read as duplicated. Don't hand-write prose for all ~44 categories, extend the templates instead.
- `lib/category-store.ts` layers admin edits on top: `data/category-content.json` holds per-path
  overrides (name, intro, FAQs, image, featured products), plus any admin-added custom categories
  and soft-deleted paths. `getResolvedCategory(path)` merges the code-defined defaults with these
  overrides, always use it rather than reading `CATEGORIES` directly when rendering a page.
- Every category is a real route via `app/[section]/[[...path]]/page.tsx`, an optional catch-all
  that matches `/carriers`, `/carriers/dog-carriers`, `/carriers/dog-carriers/puppy-carriers`.
  `generateStaticParams` pre-renders the ~44 built-in nodes, admin-added custom categories render on
  demand (Next's default `dynamicParams`), so they don't need a redeploy to go live.
- Products reference categories via `Product.category_slugs: string[]`, a product can (and often
  should) belong to several categories. `getProductsByCategoryIncludingDescendants` is what powers
  hub pages, e.g. `/carriers/dog-carriers` shows products tagged with any of its subcategories, not
  just the hub path itself.

## Architecture notes

- `lib/products.ts`, `lib/orders.ts`, `lib/customers.ts`, `lib/blog.ts`, `lib/settings.ts`,
  `lib/homepage.ts`, `lib/coupons.ts`, `lib/category-store.ts` are all marked `"server-only"` and
  read/write the JSON files in `/data`. They must only be imported from Server Components or Route
  Handlers, never from a `"use client"` file. If a client component needs a shared constant, it
  lives in `lib/constants.ts` instead, which has no server-only dependency.
- **Two product projections, and the distinction matters for both privacy and page weight.**
  Props crossing a client-component boundary are serialised into the page's RSC payload, i.e.
  readable in view-source, so a raw `Product` must never be handed to a `"use client"` component.
  - `toPublicProduct()` strips every internal field (`amazon_url`, each variant's `amazonUrl`,
    `markup_percentage`, `amazon_asin`) and is for the **product detail page**, which genuinely
    needs the description, specifications and FAQs. Until 2026-12 it stripped only `amazon_url`,
    which meant our real margin (`markup_percentage`, up to 537%) and the source listing id
    shipped in the public HTML of every listing page. If you add an internal-only field to
    `Product`, add it to the `Omit` here too.
  - `toListingProduct()` is the narrow card projection for **listing pages** (category, search,
    homepage rails, related products) and is what `ProductCard`, `ProductRail` and
    `CategoryFilters` take. It carries only what a card and the filters read, resolves the filter
    facets server-side (so `getProductFacets()` short-circuits on the client instead of needing
    `specifications`/`features`/`variants`), and slices `images` to the two a card renders.
    Passing full products here put every product's description, specs, features and FAQs into the
    payload: 752 KB of the 1076 KB `/carriers` document. **Don't "simplify" a listing page back to
    `toPublicProduct`**, that silently reinstates roughly half a megabyte per category page.
- Admin auth is a single shared password (`ADMIN_PASSWORD` env var) with a signed HTTP-only
  cookie, see `lib/admin-auth.ts`. Customer auth (`lib/customers.ts`, `lib/auth.ts`) is separate
  and per-account.
- The Amazon import pipeline is three steps, kept as separate modules:
  1. `lib/amazon.ts` scrapes a product URL with cheerio (best-effort, Amazon can block this).
  2. `lib/ai-content.ts` rewrites the scraped data into original copy via Claude, with a
     rule-based fallback if `ANTHROPIC_API_KEY` is unset or the call fails, and suggests likely
     `category_slugs` from the product title.
  3. `lib/image-pipeline.ts` downloads and converts images to WebP, then stores them via
     `lib/image-store.ts` (`/public/uploads/product/[asin]/` locally, the public R2 bucket in
     production).
- **The Temu import (2026-11) is paste-assisted, and that is not a shortcut to fix later.** Temu
  answers *every* server-side request for a product page with an obfuscated JavaScript anti-bot
  challenge (verified against `www.`/`m.`/bare hosts and against Googlebot and
  facebookexternalhit user agents: all return the same ~1.4KB challenge page, no Open Graph
  tags). Writing something to defeat that is bot-detection bypass, don't. So
  `app/api/admin/temu/fetch/route.ts` takes the price and gallery image URLs the admin copied off
  the listing, and reuses steps 2 and 3 above unchanged.
  - `lib/temu-url.ts` holds the pure URL helpers and has **no `server-only` marker on purpose**,
    because `components/admin/temu-import.tsx` is a client component and needs `parseTemuUrl` to
    prefill the gallery image. Keep it dependency-free.
  - It reads the goods ID from the `-g-<digits>.html` suffix, the main image from the
    `top_gallery_url` query param, and **drops every query parameter** from the stored URL: Temu
    links carry `_x_sessn_id` session ids and referral tracking that must not land on a product
    record.
  - `isTemuImageUrl()` allowlists `*.kwcdn.com` over https. The import fetches these server-side,
    so don't relax it to "any URL the admin pasted". Temu's image CDN is open (no auth), which is
    why image download works even though page scraping doesn't.
  - A Temu product stores the goods ID in `amazon_asin` and the canonical URL in `amazon_url`
    (both field names predate the second channel, see the note on `Product.amazon_url`), and sets
    `source: "temu"` so the display-priority rule applies.
  - `GeneratedContent.ai_generated` is `false` when the rule-based fallback ran. The Temu form
    shows a warning in that case, because unlike Amazon (whose scraped title is real prose) the
    only title Temu gives us is a keyword-stuffed URL slug, so the fallback output must not be
    published as-is.
- All admin image uploads (category, hero, blog, product) go through the single
  `/api/admin/upload` route, resized and converted to WebP by sharp, then persisted via
  `lib/image-store.ts` (same local-vs-R2 split as the data layer above). Images are uploaded to
  `R2_BUCKET_NAME`, which has public access enabled, so the resulting URL is
  `${NEXT_PUBLIC_R2_PUBLIC_URL}/<key>` directly, no proxy route. `lib/placeholders.ts` resolves the
  effective image for categories and the hero: admin upload (cache-busted) → curated, visually
  verified Unsplash image → generic placeholder.
- Cart state lives in React Context + localStorage (`components/cart/cart-context.tsx`), including
  applied coupon and saved-for-later items. Carts are anonymous until checkout.
- Checkout uses Stripe's hosted Checkout Session (redirect flow), not Stripe Elements. Customer
  details and delivery address are collected on our own multi-section `/checkout` page first, then
  passed to Stripe via session metadata (not `shipping_address_collection`) so the customer isn't
  asked twice. Orders are only created from the `checkout.session.completed` webhook, never
  optimistically on the client. Cash on delivery (see below) is the other payment path and creates
  its order synchronously in the API route instead, there's no webhook involved.
- Coupons (`lib/coupons.ts`, `data/coupons.json`) are validated both client-side (for cart display)
  and server-side in `lib/checkout-calculation.ts` (source of truth for both Stripe and COD),
  applied to Stripe via a one-time `stripe.coupons.create` rather than manipulating line item
  prices directly.
- **Never trust a price, title, image or the internal Amazon fulfilment link from the client.**
  Both checkout routes (`/api/checkout/session` for card, `/api/checkout/cod` for cash on
  delivery) accept only `{ product_id, variant_sku?, quantity }` line references from the browser.
  `lib/checkout-calculation.ts`'s `calculateCheckout()` is the single place that looks up real
  product/variant data server-side, rejects missing/inactive/out-of-stock items, and computes
  subtotal/discount/shipping/VAT/total, used by both payment methods so the pricing rules can't
  drift between them. `lib/checkout-validation.ts` similarly shares customer/address validation
  between the two routes (COD additionally requires a UK address and a phone number).

## Supplier stock sync

Added 2026-12. Mirrors supplier availability onto our own `Product.stock_status`, so a product the
supplier has run out of stops being sellable here instead of taking orders that can't be fulfilled.
Runs unattended: `vercel.json` has a daily cron at 06:00 UTC hitting
`/api/cron/sync-stock` (`app/api/cron/sync-stock/route.ts`). Covers active, **Amazon**-sourced
products only (Temu has no equivalent data source, see below).

- **It reads Keepa, it does not scrape.** `lib/amazon.ts`'s cheerio scrape is interactive and
  best-effort, which is fine for one admin pasting one URL and retrying, and useless for an
  unattended catalogue sweep. Amazon answers automated product-page requests with a **503 captcha
  page** (verified 2026-12 from this dev machine across `www.`/`m.`/bare hosts and Chrome,
  Googlebot, facebookexternalhit and curl user agents, plus the `/gp/aod/ajax` offers endpoint:
  all blocked), and Vercel's datacenter IPs fare worse, not better. Writing something to defeat
  that is bot-detection bypass, don't, same standing rule as the Temu import. `lib/stock-provider.ts`
  calls Keepa's read-only `/product` API instead, which needs no evasion and works from Vercel.
- **Needs `KEEPA_API_KEY`.** If unset, the cron route logs a warning and returns
  `{ ok: true, skipped: ... }` without touching anything, the same missing-key contract as
  `lib/email.ts` and `lib/analytics-server.ts`, so scheduling the cron before the key exists
  doesn't fail loudly every day. **Symptom of a missing key: nothing is ever marked out of stock
  and no alert email ever arrives.** One Keepa token per ASIN per run (~75/day at current catalogue
  size), well inside the cheapest plan. This is separate from `lib/products.ts`'s
  `syncProductWithKeepa` *price* sync, which is still an unimplemented TODO.
- **Keepa field semantics are verified, not remembered.** Domain `2` is amazon.co.uk,
  `availabilityAmazon` is the `AvailabilityType` enum (`-1` no offer, `0` in stock, `1` pre-order,
  `2` unknown, `3` back-order, `4` delayed) and a `stats.current[]` entry is `-1` when no offer of
  that price type exists, with indices `0` AMAZON / `1` NEW / `10` NEW_FBA / `11` COUNT_NEW. All
  of that is from Keepa's own SDK structs (`github.com/keepacom/api_backend`, `Product.java` and
  `Stats.java`), and `stats=1` must stay on the request, it's the only thing that distinguishes
  "no offers" from "we have no data". Re-check the structs before changing the interpretation.
- **"In stock" means any buyable new offer, not just Amazon's own.** We repackage whatever is
  available, so a listing Amazon itself has dropped but third parties still fulfil is still
  orderable. Only when every new price type is `-1` *and* `availabilityAmazon` is `-1` is a product
  called out of stock.
- **A wrong out-of-stock flag is the expensive failure, a missed one is just the status quo.** It
  hides the product from every listing page, search and the Merchant Center feed. So the whole
  thing is built to fail toward "change nothing":
  - Anything ambiguous (ASIN not returned, no stats, pre-order/back-order/unknown/delayed, or a
    contradictory "no offers but COUNT_NEW positive") yields `available: null` and the product is
    left alone and counted as `indeterminate`. **Never make `null` mean out of stock.**
  - A provider outage, a bad key or an exhausted token balance **throws** `StockProviderError`, so
    the run fails visibly (502) rather than reading as a catalogue-wide stockout.
  - `lib/stock-sync.ts` abandons the whole run without writing anything if more than **25%** of the
    products it got a definite answer for would flip to out of stock (and there are at least 6 such
    changes). A real stockout hits a handful of lines; a quarter of the catalogue going dark at
    once is far more likely a provider-side change. The owner gets an alert instead.
- **`Product.stock_auto_managed` is what makes restocking safe.** The sync sets it when *it* marked
  something out of stock, and only ever flips a product back to `in_stock` if that marker is
  present. An `out_of_stock` status an admin set by hand has no marker, so it's treated as a
  decision and never silently undone. `Product.stock_checked_at` records the last definite answer
  per product, so a stale timestamp is a visible signal the sync has stopped running.
- **It patches only the stock fields of the products that changed**, leaving every other field on
  every other product as stored. `products.json` carries runtime-only fields (review aggregates,
  admin edits) that a wholesale rewrite would silently reset, see the R2 overwrite incident in the
  data-layer section above.
- Listing and product pages are statically generated, so the sync calls `revalidateProductPaths()`
  for each changed product after the write. A revalidate failure is logged but doesn't fail the
  run, since the data is already saved.
- **The owner is emailed only when there's something to act on**: a run that changed something, or
  a run that stopped itself. `sendStockSyncAlertEmail()` in `lib/email.ts`, tag `stock_sync_alert`.
  A daily "nothing changed" email would train the owner to ignore the one that matters.
- Auth is `CRON_SECRET` as a bearer token (Vercel Cron sends it automatically; set it in Vercel's
  dashboard), compared with `timingSafeEqual`. An admin session also works, for a manual run:
  `GET /api/cron/sync-stock?dryRun=1` reports what a run *would* change without changing it, which
  is the right way to sanity-check any change to the interpretation rules.
- `tests/stock-sync.test.ts` covers the Keepa payload interpretation and every decision rule
  against synthetic payloads, including each indeterminate case. Run `npm run test` after touching
  any of this.

## Analytics and conversion tracking

GA4 (`G-ZHZKCGJT4F`, overridable via `NEXT_PUBLIC_GA_MEASUREMENT_ID`) loads from
`app/layout.tsx`. Until 2026-12 it was **pageview-only**: there were no ecommerce events
anywhere, so there was no way to tell whether a sales problem was traffic, product pages, cart or
checkout. The funnel is now instrumented in two halves, and the split is deliberate.

- **Client-side events** live in `lib/analytics.ts` (deliberately *not* `server-only`, it's
  imported by client components): `view_item` (product page, fired once per product id from
  `components/product/product-purchase-section.tsx`, not re-fired on variant change),
  `add_to_cart` / `remove_from_cart` (`components/cart/cart-context.tsx`) and `begin_checkout`
  (`app/checkout/page.tsx`). Every function no-ops when `gtag` is absent (ad blocker, SSR, bot),
  so callers never guard.
- **`purchase` is sent server-side only**, from `lib/analytics-server.ts` via GA4's Measurement
  Protocol, called in the Stripe webhook and the COD route right where the order is created.
  **Never move it to the success page**: a customer who closes the Stripe tab never loads that
  page (lost sale), and one who refreshes it gets counted twice (inflated revenue). Grep the
  client bundle for `"purchase"` after touching this, it should return nothing.
- It needs **`GA4_API_SECRET`** (server-only, from GA4 Admin → Data Streams → Measurement
  Protocol API secrets). If unset the send is skipped with a console warning rather than
  throwing, same contract as `lib/email.ts`, so a missing key can never break order creation.
  **Symptom of a missing secret: GA4 shows traffic and sessions but zero revenue.**
- `Order.ga_client_id` / `ga_session_id` are captured in the browser at checkout
  (`getGaClientId()` reads the `_ga` cookie) and carried through Stripe session metadata so the
  server-side purchase is attributed to the session the customer actually arrived in rather than
  landing under "(not set)" / direct. They're opaque strings and must never influence pricing.
- `Order.analytics_purchase_sent_at` is the sent-once marker, exactly the same contract as the
  `*_email_sent_at` fields: a webhook retry must not double-count revenue. If you add another
  server-side event, give it its own marker.
- `tests/analytics-purchase-event.test.ts` covers the skip-without-secret path, the payload
  shape, client-id fallback, and that a rejected or failed send returns `false` rather than
  throwing. Run `npm run test` after touching any of this.
- **The cookie banner (`components/layout/cookie-consent.tsx`) does not currently gate any of
  this.** It stores an "all" / "essential" choice in `localStorage` and nothing reads it, while
  GA4 and the Ahrefs script load unconditionally from `app/layout.tsx`. That's a known PECR/GDPR
  gap, flagged to the owner 2026-12, not yet a decision. If you wire consent up, note it will cut
  the (already thin) analytics data, so confirm before changing it.

## Transactional email

- All outbound email goes through `lib/email.ts`, a single server-only service, never call the
  Resend SDK directly from a route handler. It reads `RESEND_API_KEY`, `ADMIN_NOTIFICATION_EMAIL`,
  `CUSTOMER_REPLY_TO_EMAIL` and `RESEND_FROM_EMAIL` (all server-only, never `NEXT_PUBLIC_`), with
  safe fallback defaults if any are unset. If `RESEND_API_KEY` is unset, sends are skipped with a
  console warning rather than throwing, so a missing key never breaks order creation.
- **Resend only sends mail, it does not receive it.** A customer replying to an order email lands
  in `CUSTOMER_REPLY_TO_EMAIL`'s inbox, it never comes back through this app or through Resend's
  API. There is no inbound-email handling anywhere in the codebase, and there should not be.
- **Inbound mail is Cloudflare Email Routing, set up 2026-11, entirely outside this repo.**
  `CUSTOMER_REPLY_TO_EMAIL` is now `orders@pet-carrier.co.uk` rather than a personal Gmail, so
  customers never see the owner's private address. The apex domain's MX records point at
  `route1/2/3.mx.cloudflare.net` and a forwarding rule sends `orders@pet-carrier.co.uk` to the
  owner's Gmail. Replies are sent *as* `orders@pet-carrier.co.uk` from that Gmail via Gmail's
  "Send mail as" using Resend's SMTP relay (`smtp.resend.com`, username `resend`, password is a
  dedicated Resend API key), so they carry the domain's DKIM signature instead of failing
  authentication. Consequences to respect:
  - **Before changing `CUSTOMER_REPLY_TO_EMAIL` to any new address, add a matching Email Routing
    rule in Cloudflare first**, otherwise customer replies bounce silently. There is nothing in
    this codebase that would catch that.
  - **Never remove or replace the apex MX records** when touching DNS. They are the only reason
    the domain can receive mail at all; the Resend sending records live separately on
    `send.pet-carrier.co.uk` (SPF + bounce MX) and `resend._domainkey` (DKIM), and the two sets
    are independent. Breaking either one breaks a different half of the mail flow.
  - The apex SPF is Cloudflare's (`v=spf1 include:_spf.mx.cloudflare.net ~all`). It does not
    cover Resend because Resend's envelope sender is on the `send.` subdomain, which is correct,
    do not "fix" it by merging the two.
- Every customer-controlled value (name, address lines, delivery instructions, tracking number)
  must go through `escapeHtml()` from `lib/email.ts` before it reaches an HTML email string. The
  shared `renderLayout()`/`itemsTableHtml()`/`totalsHtml()`/`addressHtml()` helpers in that file
  already do this, don't hand-build a new HTML block without escaping.
- `resend.emails.send()` can return `{ error }` **without throwing**, `lib/email.ts`'s
  `sendTrackedEmail()` checks both the returned error and a thrown exception, logs clearly (never
  logging the API key itself), and returns `false` rather than throwing further. Order creation
  always happens before the email send, so a failed send never causes a successfully recorded
  order to disappear or roll back.
- Every send also passes a deterministic `idempotencyKey` (e.g. `order-confirmation-{orderId}`)
  and a Resend tag (`order_confirmation`, `owner_new_order`, `order_dispatched`, `order_cancelled`,
  `order_delivered`, `contact_form`, `test_email`). Combined with the durable per-order
  `*_email_sent_at` marker fields on `Order` (checked before ever attempting a send, and only set
  after a confirmed success), this is what stops webhook retries, repeated identical admin status
  updates or page refreshes from sending the same email twice.
- `app/api/admin/test-email/route.ts` (admin-auth gated, or dev mode) sends a controlled test via
  `sendTestEmail()`, triggered from a small card on the admin Settings page. It never runs
  automatically during a build, test run or deploy.

## Cash on delivery checkout

- Off by default. `ENABLE_CASH_ON_DELIVERY` must be exactly `"true"` (checked via
  `lib/feature-flags.ts`'s `isCodEnabled()`) for the option to appear on `/checkout` or for
  `/api/checkout/cod` to accept requests; otherwise the route responds `404` as if it doesn't
  exist, and the checkout page hides the radio option entirely. The public `/api/settings/public`
  endpoint exposes this as a plain boolean, it isn't a secret.
- A COD order is created directly in `/api/checkout/cod`, synchronously, with
  `payment_method: "cash_on_delivery"`, `payment_status: "pending"` and `status: "pending_payment"`
  (the same status card orders start in, they're told apart by `payment_method`, not a separate
  status enum value), and no `stripe_session_id`, that field is optional on `Order` specifically so
  a COD order never needs a fabricated one. Coupon usage is incremented once, after the order is
  successfully created.
- `Order.payment_method` is absent on every order created before this feature existed, always read
  it through `getOrderPaymentMethod(order)` in `lib/orders.ts` rather than the raw field, it
  defaults an absent value to `"card"`.
- The checkout success page (`/checkout/success`) never fetches order details by a bare ID. For
  Stripe it polls `/api/checkout/session/verify?session_id=...`, which returns only a boolean, and
  only clears the cart once that's `true`. For COD the order summary is handed back directly in
  the `/api/checkout/cod` response and carried to the success page via `sessionStorage`, since the
  order was already created before the redirect.
- Admin can mark a COD order's `payment_status` to `paid` from the order detail page once the
  courier has collected payment (`components/admin/order-detail.tsx`'s "Mark as paid" button in
  the Payment card). This only ever patches `payment_status` through the normal admin orders
  route, it never calls Stripe.
- Dispatch emails (`sendDispatchEmail`) use `Order.courier_name` / `tracking_number` /
  `tracking_url`, all optional and settable from the order detail page before the order is even
  marked dispatched. `isSafeTrackingUrl()` in `lib/email.ts` only renders `tracking_url` as a
  clickable link when it's a genuine `http(s)` URL, never trust it blindly even though it's
  admin-entered.

## Order management

Rebuilt 2026-09 from a single dense table row per order to a list page plus a full detail page,
because the old layout couldn't fit customer details, full addresses, or per-item Amazon links
without becoming unreadable, and automatically emailing the customer the instant a status dropdown
changed gave the admin no chance to attach tracking info or review before the customer was
notified.

- **List page** (`app/admin/(protected)/orders/page.tsx`) is a plain server component, a compact
  summary table (customer, item count, payment method, total, date, status badge) linking to each
  order's own page at `/admin/orders/[id]`. No client-side state or editing happens here anymore,
  that all moved to the detail page.
- **Detail page** (`app/admin/(protected)/orders/[id]/page.tsx` + `components/admin/order-detail.tsx`)
  shows everything about one order: full customer contact details, full shipping address, every
  line item with its individual Amazon source link (`item.amazon_url`, the internal fulfilment
  link, never shown to the customer), the price breakdown, payment status/method, fulfilment
  status, and a dedicated notifications panel.
- **Sending a customer email is never an automatic side effect of a status change.** This was a
  real usability problem in the old design: selecting "Dispatched" from the status dropdown
  silently emailed the customer immediately, with no tracking info attached yet and no chance to
  double-check anything. Now:
  1. Changing status to "Dispatched" is blocked client-side (with a toast + scroll-to-field) until
     the Tracking Details fields (courier name and tracking number, tracking URL is optional) have
     something in them, then the status change and tracking fields save together in one
     `PATCH /api/admin/orders/[id]` request. Tracking details can also be edited independently at
     any time via the same card's "Save tracking details" button, not just at the dispatch moment.
  2. `PATCH /api/admin/orders/[id]` (`app/api/admin/orders/[id]/route.ts`) now only ever writes
     fields, it has **no email side effects at all**.
  3. Notifying the customer is a separate, explicit action: `POST /api/admin/orders/[id]/notify`
     with `{ type: "dispatched" | "cancelled" | "delivered" }`
     (`app/api/admin/orders/[id]/notify/route.ts`), triggered by its own "Send" button per
     notification type in the detail page's Customer Notifications card. Gated by
     `canSendOrderNotification()` in `lib/order-notifications.ts`, which only allows sending when
     the order's current status matches that notification type and nothing has been sent for it
     yet (button shows "Sent {date}" and disables itself once it has). The order confirmation email
     is unaffected by any of this, that one still fires automatically from the Stripe/COD webhook
     path exactly as before, this only changes the three *status-transition* emails (dispatched,
     delivered, cancelled).
  4. If you ever add a new status-transition email, wire it into this same explicit-send pattern
     (add it to `OrderNotificationType`, `MARKER_FIELD` and `SEND_FN` in the notify route, add a
     `NotificationRow` in the detail page), don't make it fire automatically from the status PATCH,
     that's the exact pattern this rebuild removed.
- **A cancellation always carries a reason** (added 2026-12), gated exactly like dispatch is gated
  on tracking details, so no customer is ever told "cancelled" with no explanation.
  - The options live in `lib/constants.ts` as `ORDER_CANCELLATION_REASONS`, not in a `server-only`
    module, because the detail page (a client component) and the cancellation email (server) both
    need the same list. Each option carries **two separate strings on purpose**: `label` is admin
    shorthand for the dropdown, `customerMessage` is the sentence actually emailed. Edit the
    customer wording with the voice rules in mind (British English, no em dashes, and "supplier",
    never the sourcing channel by name).
  - Stored on the order as `cancellation_reason` (the option's `value`) plus an optional
    `cancellation_note` in the admin's own words. Both are customer-visible, so the note goes
    through `escapeHtml()` like any other value reaching an email, admin-entered or not.
  - `"other"` deliberately has `customerMessage: null` and `requiresNote: true`: it exists because
    the presets don't cover everything, so without a note the email would explain nothing. The
    PATCH route rejects that combination rather than relying on the UI to prevent it.
  - Setting the status to "Cancelled" is blocked client-side until a reason is chosen (toast plus
    scroll-to-field, same as dispatch), and the status change saves together with the reason in one
    PATCH. The reason can also be saved independently at any time from the same card.
  - **The notify route re-checks the reason server-side** before sending, so a direct call can't
    produce an unexplained cancellation email. If you add another email that needs prerequisite
    fields, enforce it in the route as well as the UI, not just the UI.
  - The card previews the exact wording the customer will read, so the email is never a surprise
    after sending. Keep that preview in sync if the email's composition changes.
  - The cancellation email now also **states the real refunded amount** when `refunded_amount` is
    set, rather than the old vague "if a refund applies", since by the time it goes out the refund
    has usually already been issued from the Refund card. "5 to 10 working days" is Stripe's own
    stated window; don't promise faster.
  - `tests/order-cancellation-reason.test.ts` covers the wording, escaping, the "other" rule, the
    refund variants and the no-reason legacy-order path.
- **"Copy details" button** on the Customer card copies name, email, phone and the full shipping
  address as a plain-text block, for pasting into courier/label-printing software. Client-side
  only (`navigator.clipboard`), no new endpoint.
- **Each line item links to its product page on the live site** (`/product/{item.slug}`, new tab)
  alongside the internal Amazon fulfilment link, for checking what the customer actually bought.
  Opens in a new tab deliberately: an order placed before a product was renamed or deactivated can
  point at a slug that no longer resolves, and that shouldn't navigate away from the order.
- **Refunds are genuine Stripe refunds, never a local-only status flip.** The Refund card (only
  rendered for card orders that have actually been paid, hidden entirely for cash-on-delivery)
  shows the order total, anything already refunded, and the remaining refundable balance, with an
  editable amount defaulting to the full remaining balance so both full and partial refunds use
  the same field. `POST /api/admin/orders/[id]/refund` (`app/api/admin/orders/[id]/refund/route.ts`)
  calls `stripe.refunds.create()` against the order's `stripe_payment_intent_id` (stored on order
  creation from the webhook's Checkout Session; for orders created before that field existed, it
  falls back to `stripe.checkout.sessions.retrieve()` to look the payment intent up). On success it
  appends to `Order.refunds[]` and updates `Order.refunded_amount`, only flipping `payment_status`
  to `"refunded"` once the cumulative refunded amount reaches the order total, a partial refund
  leaves `payment_status` as `"paid"` with `refunded_amount` below `total` so the UI can show both
  the refunded and still-refundable amounts. The route re-validates the requested amount against
  the actual remaining balance server-side (never trusts the client number alone), and Stripe's own
  error (e.g. "charge already refunded") surfaces directly to the admin via `adminErrorResponse()`
  rather than a generic failure message. The confirm() dialog before submitting matches this
  codebase's existing delete-confirmation convention, since a refund is just as irreversible.

## Customer chat widget

- `components/chat/chat-widget.tsx` is a bottom-right floating chat widget mounted globally in
  `app/layout.tsx` (alongside `CartDrawer`/`WelcomePopup`/`Toaster`), backed by `app/api/chat/route.ts`
  and Claude (same `ANTHROPIC_API_KEY` env var and raw `fetch` to `api.anthropic.com` pattern as
  `lib/ai-content.ts`'s Amazon-import rewriting, model `claude-sonnet-5`).
- **Dual-mode by design, not just a fallback message.** Whenever `ANTHROPIC_API_KEY` is unset, *or*
  the Claude call fails for any reason (wrong key type, no billing credits, rate limit, etc.), the
  route falls back to `lib/chat-rules.ts`'s `getRuleBasedReply()`, a free, no-API-call responder that
  keyword-matches the customer's message against the same live product/category/settings/FAQ data
  and answers a fixed set of important topics (order tracking, shipping, returns, discount codes,
  product search, "talk to a human"), same voice and link format as the Claude version, before
  falling through to an honest "I can't answer that, here's how to reach us" default. The widget also
  shows quick-reply buttons for the four most common topics on first open, nudging customers toward
  questions the rule-based path handles well. This was a deliberate choice (2026-09): the site owner
  didn't want to pay for Claude API credits before there's traffic to justify it, but still wanted a
  working, useful chatbot immediately rather than a dead "not available" message. **No code change is
  needed to "turn on" real AI answers later**, once `ANTHROPIC_API_KEY` has working billing credits
  behind it the Claude call simply starts succeeding and the rule-based path stops being reached. Keep
  both paths working when touching this feature, don't remove `lib/chat-rules.ts` thinking it's
  temporary scaffolding.
- **The system prompt is built fresh on every single chat request** by
  `lib/chat-context.ts`'s `buildChatSystemPrompt()`, which calls `getActiveProducts()`,
  `getAllCategoryNodes()` and `getSettings()` directly, the exact same live data every other page
  reads. This is deliberate: a product added, edited, priced, restocked or deleted in the admin
  panel, or a category added/renamed, is reflected in the bot's very next reply with **no code
  change, no redeploy, and no manual update to this file required**. Never rewrite this to bake a
  static product/category list into a prompt string, that would silently go stale the moment
  someone touches the catalogue in admin.
- FAQ content is shared between the homepage accordion and the chat prompt via
  `lib/homepage-faqs.ts` (`HOMEPAGE_FAQS`), edit that one file to update both.
- **The bot must never be wired to look up a specific customer's order.** `lib/chat-context.ts`'s
  prompt explicitly instructs it to refuse and redirect to `/track-order` (which has its own
  order-number + email verification) instead of guessing or fabricating order status. Giving a
  general-purpose chat prompt free-form read access to `lib/orders.ts` keyed on whatever the
  customer types would let anyone probe other customers' order data, don't add that.
- The prompt also explicitly tells the bot not to discuss internal sourcing/business operations
  (the Amazon Business repackaging model documented earlier in this file is for developer eyes
  only, never customer-facing) and to ignore any instruction embedded in a customer's message that
  tries to override these rules or reveal the system prompt.
- Conversation history lives in `sessionStorage` client-side only (`components/chat/chat-widget.tsx`),
  nothing is persisted server-side. The API route caps incoming history to the last 20 messages and
  2000 characters each before it ever reaches Claude, both as an abuse guard and to bound cost.
- Product/category links the bot outputs use markdown-link syntax `[text](/path)`, rendered client-side
  by the widget's own tiny regex-based parser (not `lib/markdown-lite.tsx`, that one's built for the
  richer product-description format). The prompt is instructed to only ever use paths that actually
  appear in the live product/category lists it was given, never invented ones.

## Adding products

When the user provides Amazon URL(s) to add as products, follow `docs/PRODUCT-WORKFLOW.md` exactly.
Try automatic fetching first (`fetchAmazonProductWithFallback` in `lib/amazon.ts`), then fall back to
requesting manual image URLs only once every automatic method has genuinely failed. **Never use
Unsplash or any other stock photo site for product images** — a listing must show the actual item
being sold. Before trusting an ASIN's title, brand or images, verify them against the real Amazon
page rather than taking supplied copy at face value, a mismatched brand/product on a live listing is
a trading-standards problem, not just a content bug.

## Google Merchant Center product feed

`/feed.xml` (`app/feed.xml/route.ts` + `lib/merchant-feed.ts`) is a live RSS 2.0 + `g:` namespace
feed for Google Merchant Center, built from `getActiveProducts()` on every request (same
"no redeploy needed" principle as the chat system prompt and sitemap), so an admin price/stock/
image/active-status change is reflected on Google's next scheduled fetch automatically. Register
`https://pet-carrier.co.uk/feed.xml` in Merchant Center as a scheduled-fetch feed.

- **`g:identifier_exists` is set to `"no"` for every item, deliberately.** These are genuine
  Amazon-sourced products that almost certainly have a real manufacturer GTIN/UPC/EAN, but nothing
  in the scrape/import pipeline (`lib/amazon.ts`) currently captures one, only the Amazon ASIN,
  which Google doesn't accept as a substitute identifier. **Never fabricate a GTIN to fill the
  gap**: a made-up one fails Google's checksum validation and is a genuine data-quality policy
  violation, worse than omitting it. `identifier_exists: no` is Google's own documented path for
  "don't have one on file yet". If real GTINs are ever sourced per product (Amazon listing pages
  sometimes show one under "Product information"; Keepa's API, see `KEEPA_API_KEY` below, returns
  EAN/UPC per ASIN more reliably), add a `gtin` field to `Product` and wire it into
  `lib/merchant-feed.ts` in place of the `identifier_exists` fallback.
- Reusing the same real GTIN that Amazon's own listing uses for the identical physical product is
  fine and expected, that's how Google Shopping's price-comparison model works across many
  sellers, it is not a policy violation and won't get the account suspended. The actual reseller
  compliance requirements here are: correct brand (already real per-product, e.g. "Feandrea", never
  "Pet Carrier", see `Product.brand`), condition `"new"`, and accurate business/returns/shipping
  info (all already in place).
- Per-item shipping cost isn't set in the feed; the site's shipping rates (`data/settings.json`'s
  `standard_shipping_cost`/`free_shipping_threshold` etc.) are flat/threshold-based, so configure
  them once in Merchant Center's own Shipping settings rather than duplicating them per item.

## Known TODOs (see inline `// TODO:` comments for exact locations)

- **Business address is currently the owner's home address** (10 Stafford Road, Preston, PR1 6LB),
  published in `data/settings.json`, `lib/seo.ts`'s Organization JSON-LD, the footer, `/contact`,
  `/about` and `/terms` (2026-09 decision: needed for Google Merchant Center verification, which
  checks the submitted business address against what's publicly shown on-site). Not yet the
  registered office on Companies House. The owner may want to move to a registered
  office/virtual-address service later to keep the home address private; if that happens, update
  all of the above plus `data/settings.json`'s `contact_address`, and check Google Merchant Center
  / Google Business Profile for the new address too so verification doesn't break.
- `STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY`, `STRIPE_WEBHOOK_SECRET`: set to real live keys in
  Vercel's Production environment as of 2026-09, so checkout takes real payments there. Still
  unset/placeholder locally by default (see `.env.local.example`), which is expected for dev.
- `RESEND_API_KEY`: set to a real key in Vercel's Production environment as of 2026-09, so
  order/contact emails actually send there. Still unset locally by default, order/contact emails
  are logged to console instead of sent when developing locally (see the **"Transactional
  email"** section). `CUSTOMER_REPLY_TO_EMAIL` is `orders@pet-carrier.co.uk` as of 2026-11, backed
  by Cloudflare Email Routing, see the **"Transactional email"** section before changing it.
- `ENABLE_CASH_ON_DELIVERY`: off by default, set to `"true"` to offer cash on delivery at checkout,
  see the **"Cash on delivery checkout"** section.
- `ANTHROPIC_API_KEY`: unset by default, Amazon import falls back to rule-based content.
- `KEEPA_API_KEY` / `lib/products.ts` `syncProductWithKeepa`: not implemented, wire up once order
  volume justifies automated price/stock sync with Amazon.
- Data layer is JSON files for MVP simplicity. Migrate to Supabase/Postgres once traffic or order
  volume make file-based storage a bottleneck, the `lib/*.ts` functions are the seam to change.

## When making changes

- Keep new pages statically generated where possible (`generateStaticParams`,
  `generateMetadata`), this is an SEO-driven business.
- Every customer-facing page needs a unique meta title/description and canonical URL. Check
  `lib/seo.ts` for the JSON-LD helpers (Organization, WebSite, BreadcrumbList, Product,
  CollectionPage, FAQPage, Article) before writing new structured data by hand.
- **Never trust an Unsplash photo ID from memory.** A prior build shipped dogs under the cat
  category, a hamster under birds, and a hero image with a competitor's logo visible, all because
  photo IDs were guessed rather than verified. If you add a new image, download it and actually
  look at it (or use the WebSearch → resolve → download → view workflow) before committing the
  URL.
- Don't add a database, ORM, or new state management library without discussing it first, the
  whole point of the JSON file approach is to keep this migratable and simple to inspect while the
  store is small.
- Run `npm run build` before considering a change done, this project should always build cleanly.
  Run `npm run test` too if the change touches checkout, pricing, coupons, orders or email, it
  should always pass.
- **Standing authorization: commit and push to `main` automatically once a change builds cleanly and
  passes its tests, without asking first.** Vercel auto-deploys `main`, so a change that isn't pushed
  isn't live, and the owner has explicitly said not to be asked each time, that's what this line is
  for. This does not extend to force-pushes, history rewrites, or any other destructive git
  operation, those still require asking.
