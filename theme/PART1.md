# Part 1: Multipurpose listing section

## Files

| File | Purpose |
|---|---|
| `sections/listing-slider.liquid` | Source selection, layout, controls and schema |
| `snippets/listing-card-{product,collection,article,page}.liquid` | One card layout per content type |
| `snippets/listing-card-image.liquid` | Responsive image or placeholder |
| `assets/listing-slider.css` | Styles, prefixed `.listing-slider` / `.listing-card` |
| `assets/listing-slider.js` | `<listing-slider>` custom element (vanilla JS) |
| `locales/en.default.json` | `listing.*` storefront strings |
| `templates/index.json` | Four instances, one per content type |
| `templates/collection.json` | One instance using dynamic sources |
| `../scripts/seed.mjs` | Sample content and metafields for a development store |

The base is Shopify's Skeleton theme.

## Setup

```
node scripts/seed.mjs <store>.myshopify.com      # from the project root, after `shopify store auth`
cd theme
shopify theme dev --store <store>.myshopify.com
```

`seed.mjs` lists the scopes it needs at the top. It relies on the sample products Shopify adds to a development store.

## Architecture

- **One section, four card snippets.** The section picks the source and builds the list; each snippet owns its markup.
- **Sources.** Products: hand-picked list, else a collection, else all products. Collections: picked list, else all. Articles: a chosen blog. Pages: one block per page, because there is no page-list setting type.
- **Page images.** Pages have no built-in featured image. The card uses the block's image, then the `custom.featured_image` metafield, then a placeholder. That metafield is optional and not created by the seed script.
- **Slider.** Native horizontal scrolling with CSS scroll snap, so swiping and arrow keys work without JavaScript. JavaScript only adds the previous/next buttons and their disabled states.
- **Multiple instances.** A custom element queries only its own children. Listeners are removed in `disconnectedCallback`, which covers Theme Editor re-renders.
- **No overflow.** The section has `min-width: 0` and only the track scrolls.

## Metafields

| Definition | Type | Test value |
|---|---|---|
| Product `custom.material` | Single line text | "Poplar wood core" on The Complete Snowboard |
| Collection `custom.tagline` | Single line text | "One board for every slope" on All Mountain |

Both have storefront read access. They were created with `metafieldDefinitionCreate` and `metafieldsSet`.

**Dynamic sources.** In `templates/collection.json`, the section subheading is bound to `{{ collection.metafields.custom.tagline.value }}`. In the Theme Editor this is the "connect dynamic source" icon beside the setting.

## Templates

The section has a preset, so a merchant can add it to any JSON template through **Add section**. It is disabled in header and footer groups. A JSON template stores `sections` (an ID mapped to `type`, which is the section filename, plus its settings and blocks) and `order` (the IDs in display order).

## Unavailable content

- Unpublished products, collections, articles and pages are not returned to the storefront. A `blank` page block is skipped.
- If nothing is renderable, shoppers see nothing. The Theme Editor shows a message explaining why.
- Missing images get a placeholder. Empty descriptions, excerpts and metafields are omitted.
- All sources are Liquid objects; no content is hardcoded in the section.

## Images and performance

- `image_url` and `image_tag` produce a `srcset`, with `sizes` calculated from the items-per-view settings.
- Images are lazy-loaded and have width and height attributes; the card's fixed aspect ratio limits layout shift.
- The script is deferred and has no dependencies. Scroll updates are batched with `requestAnimationFrame`.
- Maintainability: scoped class names, one snippet per card type, translatable storefront strings.

## Testing

Checked in a desktop browser against the `shopify theme dev` preview on 28 Nov 2026:

- [x] Home page shows products, collections, articles and pages
- [x] Widths 1280, 768 and 375: 4 / 3 / 1.25 product cards, no sideways page scroll
- [x] Previous is disabled at the start, next at the end
- [x] Scrolling one slider leaves the others in place
- [x] Arrow keys scroll a focused list
- [x] Placeholders for missing images; compare-at price; product material metafield
- [x] Collection page shows the tagline through the dynamic source
- [x] Grid layout gives 4 columns with no overflow (checked by applying the grid class)

Still to check by hand:

- [ ] Theme Editor: change content type and toggles; remove and re-add the section
- [ ] Swipe on a real phone
- [ ] Tab order and a screen reader
- [ ] Arrows hidden when all cards fit

`shopify theme check` passed with no offenses on 28 Nov 2026.

## Screenshots to capture

All four content types at desktop width, the same at mobile width, the Theme Editor settings panel, and both metafield definitions in the admin.

## Known limitations

- Maximum 24 items per instance; there is no pagination (View all covers the rest).
- Editor setting labels are English only.
- The pickers for all four sources are always visible, because `visible_if` is rejected on resource settings.
- Right-to-left layouts have not been handled.
- `listing-slider.css` is requested by each instance's `<link>` tag; the browser caches the file.
- The section's heading is used for View all's screen-reader context; with no heading, the link reads "View all" alone.
