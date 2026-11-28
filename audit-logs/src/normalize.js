// Turns source-specific payloads into one common shape and works out field changes.

const RESOURCES = {
  products: { category: 'products', type: 'Product' },
  collections: { category: 'collections', type: 'Collection' },
  discounts: { category: 'discounts', type: 'Discount' },
  themes: { category: 'themes', type: 'Theme' },
  app: { category: 'apps', type: 'App' },
};
const ACTIONS = { create: 'created', update: 'updated', delete: 'deleted', publish: 'published', uninstalled: 'uninstalled' };

export const SHOPIFY_TOPICS = [
  'products/create', 'products/update', 'products/delete',
  'collections/create', 'collections/update', 'collections/delete',
  'discounts/create', 'discounts/update', 'discounts/delete',
  'themes/create', 'themes/update', 'themes/publish', 'themes/delete',
  'app/uninstalled',
];

// Only these fields are stored and compared. Anything else in a payload is discarded.
const FIELDS = {
  Product: ['title', 'handle', 'status', 'vendor', 'product_type', 'tags', 'body_html'],
  Collection: ['title', 'handle', 'body_html', 'sort_order', 'published_at', 'disjunctive', 'rules'],
  Discount: ['title', 'status'],
  Theme: ['name', 'role'],
};
const VARIANT_FIELDS = ['title', 'price', 'compare_at_price', 'sku', 'inventory_quantity'];

const short = (value) => (typeof value === 'string' && value.length > 500 ? `${value.slice(0, 500)}…` : value);

// A flat map such as { title: 'Tee', 'variant S / price': '499.00' }.
export function toSnapshot(resourceType, payload) {
  const flat = {};
  for (const field of FIELDS[resourceType] ?? []) {
    if (payload[field] !== undefined) flat[field] = short(payload[field]);
  }
  if (resourceType === 'Product') {
    for (const variant of payload.variants ?? []) {
      for (const field of VARIANT_FIELDS) {
        if (variant[field] !== undefined) flat[`variant ${variant.title} (${variant.id}) / ${field}`] = variant[field];
      }
    }
  }
  return flat;
}

export function diff(before, after) {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  const changed = keys.filter((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null));
  return {
    changedFields: changed,
    previousValues: Object.fromEntries(changed.map((k) => [k, before[k] ?? null])),
    updatedValues: Object.fromEntries(changed.map((k) => [k, after[k] ?? null])),
  };
}

export function parseShopifyEvent(topic, payload) {
  const [group, verb] = topic.split('/');
  const resource = RESOURCES[group];
  const action = ACTIONS[verb];
  if (!resource || !action) throw new Error(`Unsupported topic: ${topic}`);

  const resourceId = payload.admin_graphql_api_id
    ?? (payload.id ? `gid://shopify/${resource.type === 'Theme' ? 'OnlineStoreTheme' : resource.type}/${payload.id}` : null);
  if (!resourceId && resource.type !== 'App') throw new Error('Payload has no resource ID');

  return {
    category: resource.category,
    resourceType: resource.type,
    resourceId,
    resourceName: payload.title ?? payload.name ?? null,
    action,
    updatedAt: payload.updated_at ?? null,
    snapshot: action === 'deleted' || resource.type === 'App' ? null : toSnapshot(resource.type, payload),
  };
}
