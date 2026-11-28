import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { ApiError, badRequest } from '../lib/errors.js';
import { toProductGid, validateCreate, validateListQuery, validateUpdate } from '../lib/validate.js';
import { unwrap } from '../shopify/client.js';
import * as q from '../shopify/queries.js';

const present = ({ descriptionHtml, variants, ...product }) => ({
  ...product,
  description: descriptionHtml,
  variants: variants.nodes,
  hasMoreVariants: variants.pageInfo.hasNextPage,
});

// API field names to Shopify field names, skipping anything not supplied.
function productFields({ title, description, vendor, productType, tags, status }) {
  const fields = { title, descriptionHtml: description, vendor, productType, tags, status };
  return Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
}

export function productRoutes({ config, shopify }) {
  const router = Router();

  // Stock always belongs to a location. Only guess when there is exactly one.
  async function defaultLocation() {
    if (config.locationId) return config.locationId;
    const { locations } = await shopify(q.LIST_LOCATIONS);
    const active = locations.nodes.filter((l) => l.isActive);
    if (active.length === 1) return active[0].id;
    throw badRequest([{ field: 'locationId', message: 'is required: the store has several locations (see GET /api/locations)' }]);
  }

  router.get('/locations', async (req, res) => {
    const { locations } = await shopify(q.LIST_LOCATIONS);
    res.json({ data: locations.nodes });
  });

  router.get('/products', async (req, res) => {
    const { products } = await shopify(q.LIST_PRODUCTS, validateListQuery(req.query));
    res.json({ data: products.nodes.map(present), pageInfo: products.pageInfo });
  });

  router.post('/products', async (req, res) => {
    const body = validateCreate(req.body);
    const input = { ...productFields(body), status: body.status ?? 'DRAFT' };

    if (body.variants) {
      const optionName = body.optionName ?? 'Title';
      const valueOf = (v) => v.optionValue ?? 'Default Title';
      const locationId = body.variants.some((v) => v.quantity !== undefined)
        ? body.locationId ?? (await defaultLocation())
        : null;

      input.productOptions = [{ name: optionName, values: body.variants.map((v) => ({ name: valueOf(v) })) }];
      input.variants = body.variants.map((v) => ({
        optionValues: [{ optionName, name: valueOf(v) }],
        price: String(v.price),
        ...(v.compareAtPrice !== undefined && { compareAtPrice: String(v.compareAtPrice) }),
        ...(v.sku && { sku: v.sku }),
        ...(v.quantity !== undefined && {
          inventoryItem: { tracked: true },
          inventoryQuantities: [{ locationId, name: 'available', quantity: v.quantity }],
        }),
      }));
    }

    // Not retried after a network failure: that could create the product twice.
    const { product } = unwrap((await shopify(q.CREATE_PRODUCT, { input })).productSet);
    res.status(201).location(`/api/products/${product.id.split('/').pop()}`).json({ data: present(product) });
  });

  router.put('/products/:id', async (req, res) => {
    const id = toProductGid(req.params.id);
    const body = validateUpdate(req.body);
    const priceChanges = body.variants ?? [];
    const stockChanges = body.inventory ?? [];

    // Check everything before changing anything.
    const { product } = await shopify(q.PRODUCT_EXISTS, { id });
    if (!product) throw new ApiError(404, 'NOT_FOUND', 'Product not found');

    const variantIds = [...new Set([...priceChanges.map((v) => v.id), ...stockChanges.map((s) => s.variantId)])];
    const variants = new Map();
    if (variantIds.length) {
      const { nodes } = await shopify(q.GET_VARIANTS, { ids: variantIds });
      for (const node of nodes) if (node?.product?.id === id) variants.set(node.id, node);
      const foreign = variantIds.filter((v) => !variants.has(v));
      if (foreign.length) throw badRequest(foreign.map((v) => ({ field: 'variantId', message: `${v} is not a variant of this product` })));
    }

    const stock = [];
    for (const change of stockChanges) {
      stock.push({ ...change, locationId: change.locationId ?? (await defaultLocation()) });
    }

    // These are separate Shopify operations, so there is no transaction across them.
    // If a later step fails, the error says which steps already succeeded.
    const applied = [];
    try {
      const fields = productFields(body);
      if (Object.keys(fields).length) {
        unwrap((await shopify(q.UPDATE_PRODUCT, { product: { id, ...fields } }, { safeToRetry: true })).productUpdate);
        applied.push('product');
      }

      // Items must be tracked before they can hold a quantity.
      const bulk = new Map(priceChanges.map(({ id: variantId, sku, price, compareAtPrice }) => [variantId, {
        id: variantId,
        ...(price !== undefined && { price: String(price) }),
        ...(compareAtPrice !== undefined && { compareAtPrice: compareAtPrice === null ? null : String(compareAtPrice) }),
        ...(sku !== undefined && { inventoryItem: { sku } }),
      }]));
      for (const { variantId } of stock) {
        if (variants.get(variantId).inventoryItem.tracked) continue;
        const entry = bulk.get(variantId) ?? { id: variantId };
        entry.inventoryItem = { ...entry.inventoryItem, tracked: true };
        bulk.set(variantId, entry);
      }
      if (bulk.size) {
        unwrap((await shopify(q.UPDATE_VARIANTS, { productId: id, variants: [...bulk.values()] }, { safeToRetry: true })).productVariantsBulkUpdate);
        applied.push('variants');
      }

      const quantities = [];
      for (const change of stock) {
        const itemId = variants.get(change.variantId).inventoryItem.id;
        const { inventoryItem } = await shopify(q.INVENTORY_LEVEL, { itemId, locationId: change.locationId });
        if (inventoryItem.inventoryLevel) {
          quantities.push({
            inventoryItemId: itemId,
            locationId: change.locationId,
            quantity: change.quantity,
            // null skips the comparison; a number makes this a compare-and-set.
            changeFromQuantity: change.changeFromQuantity ?? null,
          });
        } else {
          unwrap((await shopify(q.ACTIVATE_INVENTORY,
            { itemId, locationId: change.locationId, available: change.quantity, key: randomUUID() },
            { safeToRetry: true })).inventoryActivate);
          applied.push(`inventoryActivated:${change.variantId}`);
        }
      }
      if (quantities.length) {
        // The same key is reused by the client's retries, so stock is set once.
        unwrap((await shopify(q.SET_INVENTORY,
          { input: { name: 'available', reason: 'correction', quantities }, key: randomUUID() },
          { safeToRetry: true })).inventorySetQuantities);
        applied.push('inventory');
      }
    } catch (err) {
      if (err instanceof ApiError) err.applied = applied;
      throw err;
    }

    const updated = await shopify(q.GET_PRODUCT, { id });
    res.json({ data: present(updated.product), applied });
  });

  return router;
}
