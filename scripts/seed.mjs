// Seeds a Shopify DEVELOPMENT store with sample content for the listing section.
// Prerequisite: shopify store auth --store <store> --scopes read_products,write_products,read_content,write_content,read_publications,write_publications
// Usage: node scripts/seed.mjs <store>.myshopify.com
// Safe to re-run: records that already exist (matched by handle) are skipped.
import { execSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const store = process.argv[2];
if (!/^[a-z0-9-]+\.myshopify\.com$/.test(store ?? '')) {
  console.error('Usage: node scripts/seed.mjs <store>.myshopify.com');
  process.exit(1);
}
const dir = mkdtempSync(join(tmpdir(), 'seed-'));

function gql(query, variables = {}) {
  const q = join(dir, 'q.graphql');
  const v = join(dir, 'v.json');
  const out = join(dir, 'out.json');
  writeFileSync(q, query);
  writeFileSync(v, JSON.stringify(variables));
  writeFileSync(out, '');
  const mutation = query.trim().startsWith('mutation') ? '--allow-mutations' : '';
  execSync(
    `shopify store execute --store ${store} --query-file "${q}" --variable-file "${v}" --output-file "${out}" --json ${mutation}`,
    { stdio: ['ignore', 'ignore', 'inherit'] },
  );
  const result = JSON.parse(readFileSync(out, 'utf8'));
  return result.data ?? result;
}

function check(payload, label) {
  if (payload.userErrors?.length) {
    throw new Error(`${label}: ${JSON.stringify(payload.userErrors)}`);
  }
  console.log(`ok  ${label}`);
  return payload;
}

const shop = gql(`query {
  shop { plan { partnerDevelopment } }
  publications(first: 10) { nodes { id name } }
  products(first: 50) { nodes { id handle featuredMedia { preview { image { url } } } } }
  collections(first: 50) { nodes { id handle } }
  blogs(first: 10) { nodes { id handle } }
  articles(first: 50) { nodes { handle } }
  pages(first: 50) { nodes { handle } }
}`);

if (!shop.shop.plan.partnerDevelopment) throw new Error('Refusing to seed: not a development store.');

const onlineStore = shop.publications.nodes.find((p) => p.name === 'Online Store').id;
const product = Object.fromEntries(shop.products.nodes.map((p) => [p.handle, p]));
const imageOf = (handle) => product[handle].featuredMedia.preview.image.url;
const idsOf = (...handles) => handles.map((h) => product[h].id);

function publish(id, label) {
  check(
    gql(
      `mutation ($id: ID!, $input: [PublicationInput!]!) {
        publishablePublish(id: $id, input: $input) { userErrors { field message } }
      }`,
      { id, input: [{ publicationId: onlineStore }] },
    ).publishablePublish,
    `published ${label}`,
  );
}

// The imageless product must be visible so the section's fallback can be tested.
publish(product['the-minimal-snowboard'].id, 'the-minimal-snowboard (no image)');

const collections = [
  {
    handle: 'all-mountain',
    title: 'All Mountain',
    descriptionHtml: '<p>Versatile boards for groomers, powder and park.</p>',
    image: 'the-complete-snowboard',
    products: ['the-complete-snowboard', 'the-videographer-snowboard', 'the-multi-managed-snowboard', 'the-minimal-snowboard'],
  },
  {
    handle: 'on-sale',
    title: 'On Sale',
    descriptionHtml: '<p>Boards and gear at a reduced price.</p>',
    image: 'the-compare-at-price-snowboard',
    products: ['the-compare-at-price-snowboard', 'the-out-of-stock-snowboard'],
  },
  {
    handle: 'accessories',
    title: 'Accessories',
    descriptionHtml: '<p>Wax, gift cards and other extras.</p>',
    image: 'selling-plans-ski-wax',
    products: ['selling-plans-ski-wax', 'gift-card'],
  },
];

const collectionIds = Object.fromEntries(shop.collections.nodes.map((c) => [c.handle, c.id]));
for (const c of collections) {
  if (collectionIds[c.handle]) continue;
  const res = check(
    gql(
      `mutation ($input: CollectionInput!) {
        collectionCreate(input: $input) { collection { id } userErrors { field message } }
      }`,
      {
        input: {
          handle: c.handle,
          title: c.title,
          descriptionHtml: c.descriptionHtml,
          image: { src: imageOf(c.image), altText: `${c.title} collection` },
          products: idsOf(...c.products),
        },
      },
    ).collectionCreate,
    `collection ${c.handle}`,
  );
  collectionIds[c.handle] = res.collection.id;
  publish(res.collection.id, c.handle);
}

const blogId = shop.blogs.nodes.find((b) => b.handle === 'news').id;
const articles = [
  ['choosing-your-first-snowboard', 'Choosing your first snowboard', 'Length, flex and shape explained for new riders.', 'the-complete-snowboard'],
  ['how-to-wax-at-home', 'How to wax your board at home', 'A short routine that keeps your base fast.', 'selling-plans-ski-wax'],
  ['powder-day-checklist', 'The powder day checklist', 'What to pack before the first lift.', 'the-videographer-snowboard'],
  ['summer-storage-tips', 'Storing your gear over summer', 'Protect edges and bases until next season.', null],
];
const haveArticles = new Set(shop.articles.nodes.map((a) => a.handle));
for (const [handle, title, summary, imageFrom] of articles) {
  if (haveArticles.has(handle)) continue;
  check(
    gql(
      `mutation ($article: ArticleCreateInput!) {
        articleCreate(article: $article) { article { id } userErrors { field message } }
      }`,
      {
        article: {
          blogId,
          handle,
          title,
          author: { name: 'Store team' },
          summary: `<p>${summary}</p>`,
          body: `<p>${summary}</p><p>Sample article for the development store.</p>`,
          isPublished: true,
          ...(imageFrom && { image: { url: imageOf(imageFrom), altText: title } }),
        },
      },
    ).articleCreate,
    `article ${handle}`,
  );
}

const pages = [
  ['about-us', 'About us', 'We are a small test shop for snow sports gear.'],
  ['size-guide', 'Size guide', 'Pick a board length based on your height, weight and style.'],
  ['shipping-and-returns', 'Shipping and returns', 'Orders ship in two working days. Returns are accepted within 30 days.'],
];
const havePages = new Set(shop.pages.nodes.map((p) => p.handle));
for (const [handle, title, text] of pages) {
  if (havePages.has(handle)) continue;
  check(
    gql(
      `mutation ($page: PageCreateInput!) {
        pageCreate(page: $page) { page { id } userErrors { field message } }
      }`,
      { page: { handle, title, body: `<p>${text}</p>`, isPublished: true } },
    ).pageCreate,
    `page ${handle}`,
  );
}

// Metafield definitions (assignment 1.2) and one populated value each.
const definitions = [
  { ownerType: 'PRODUCT', key: 'material', name: 'Material', type: 'single_line_text_field' },
  { ownerType: 'COLLECTION', key: 'tagline', name: 'Tagline', type: 'single_line_text_field' },
];
for (const d of definitions) {
  const existing = gql(
    `query ($ownerType: MetafieldOwnerType!, $key: String!) {
      metafieldDefinitions(first: 1, ownerType: $ownerType, namespace: "custom", key: $key) { nodes { id } }
    }`,
    { ownerType: d.ownerType, key: d.key },
  ).metafieldDefinitions.nodes;
  if (existing.length) continue;
  check(
    gql(
      `mutation ($definition: MetafieldDefinitionInput!) {
        metafieldDefinitionCreate(definition: $definition) { userErrors { field message } }
      }`,
      { definition: { ...d, namespace: 'custom', access: { storefront: 'PUBLIC_READ' } } },
    ).metafieldDefinitionCreate,
    `metafield definition custom.${d.key}`,
  );
}

check(
  gql(
    `mutation ($metafields: [MetafieldsSetInput!]!) {
      metafieldsSet(metafields: $metafields) { userErrors { field message } }
    }`,
    {
      metafields: [
        { ownerId: product['the-complete-snowboard'].id, namespace: 'custom', key: 'material', type: 'single_line_text_field', value: 'Poplar wood core' },
        { ownerId: collectionIds['all-mountain'], namespace: 'custom', key: 'tagline', type: 'single_line_text_field', value: 'One board for every slope' },
      ],
    },
  ).metafieldsSet,
  'metafield values',
);

console.log('Done.');
