// Request validation. Unknown fields are rejected so typos do not pass silently.
import { badRequest } from './errors.js';

export const STATUSES = ['ACTIVE', 'DRAFT', 'ARCHIVED'];

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isText = (max) => (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const isMoney = (v) => /^\d{1,10}(\.\d{1,2})?$/.test(String(v));
const isQuantity = (v) => Number.isInteger(v) && v >= 0 && v <= 1_000_000;
const gidOf = (type) => (v) => typeof v === 'string' && new RegExp(`^gid://shopify/${type}/\\d+$`).test(v);

const productRules = {
  title: [isText(255), 'must be a non-empty string up to 255 characters'],
  description: [(v) => typeof v === 'string' && v.length <= 60_000, 'must be a string'],
  vendor: [isText(255), 'must be a non-empty string'],
  productType: [isText(255), 'must be a non-empty string'],
  tags: [(v) => Array.isArray(v) && v.length <= 250 && v.every(isText(255)), 'must be an array of non-empty strings'],
  status: [(v) => STATUSES.includes(v), `must be one of ${STATUSES.join(', ')}`],
};

function check(object, rules, path, errors, required = []) {
  if (!isObject(object)) {
    errors.push({ field: path || 'body', message: 'must be a JSON object' });
    return false;
  }
  const at = (key) => (path ? `${path}.${key}` : key);
  for (const key of Object.keys(object)) {
    if (!Object.hasOwn(rules, key)) errors.push({ field: at(key), message: 'is not a supported field' });
    else if (rules[key] && !rules[key][0](object[key])) errors.push({ field: at(key), message: rules[key][1] });
  }
  for (const key of required) {
    if (object[key] === undefined) errors.push({ field: at(key), message: 'is required' });
  }
  return true;
}

function checkList(list, rules, path, errors, required) {
  if (list === undefined) return [];
  if (!Array.isArray(list) || list.length === 0 || list.length > 100) {
    errors.push({ field: path, message: 'must be an array of 1 to 100 items' });
    return [];
  }
  return list.filter((item, i) => check(item, rules, `${path}[${i}]`, errors, required));
}

const done = (errors) => {
  if (errors.length) throw badRequest(errors);
};

export function validateCreate(body) {
  const errors = [];
  if (!check(body, { ...productRules, optionName: [isText(255), 'must be a non-empty string'], variants: null, locationId: [gidOf('Location'), 'must be a Location GID'] }, '', errors, ['title'])) done(errors);

  const variants = checkList(body.variants, {
    optionValue: [isText(255), 'must be a non-empty string'],
    price: [isMoney, 'must be a non-negative amount with up to 2 decimals'],
    compareAtPrice: [isMoney, 'must be a non-negative amount'],
    sku: [isText(255), 'must be a non-empty string'],
    quantity: [isQuantity, 'must be a whole number of 0 or more'],
  }, 'variants', errors, ['price']);

  if (variants.length > 1) {
    const values = variants.map((v) => v.optionValue);
    if (values.some((v) => !v) || new Set(values).size !== values.length) {
      errors.push({ field: 'variants', message: 'each variant needs a unique optionValue when there is more than one' });
    }
  }
  done(errors);
  return body;
}

export function validateUpdate(body) {
  const errors = [];
  if (!check(body, { ...productRules, variants: null, inventory: null }, '', errors)) done(errors);

  const variants = checkList(body.variants, {
    id: [gidOf('ProductVariant'), 'must be a ProductVariant GID'],
    price: [isMoney, 'must be a non-negative amount with up to 2 decimals'],
    compareAtPrice: [(v) => v === null || isMoney(v), 'must be a non-negative amount, or null to clear'],
    sku: [isText(255), 'must be a non-empty string'],
  }, 'variants', errors, ['id']);

  const inventory = checkList(body.inventory, {
    variantId: [gidOf('ProductVariant'), 'must be a ProductVariant GID'],
    locationId: [gidOf('Location'), 'must be a Location GID'],
    quantity: [isQuantity, 'must be a whole number of 0 or more'],
    changeFromQuantity: [Number.isInteger, 'must be a whole number'],
  }, 'inventory', errors, ['variantId', 'quantity']);

  if (Object.keys(body).length === 0) errors.push({ field: 'body', message: 'nothing to update' });
  variants.forEach((v, i) => {
    if (Object.keys(v).length < 2) errors.push({ field: `variants[${i}]`, message: 'needs at least one field besides id' });
  });
  const seen = inventory.map((e) => `${e.variantId}|${e.locationId}`);
  if (new Set(seen).size !== seen.length) errors.push({ field: 'inventory', message: 'has duplicate variant and location pairs' });
  done(errors);
  return body;
}

export function validateListQuery(query) {
  const errors = [];
  const { limit = '20', cursor, status, ...rest } = query;
  for (const key of Object.keys(rest)) errors.push({ field: key, message: 'is not a supported parameter' });
  const first = Number(limit);
  if (!Number.isInteger(first) || first < 1 || first > 50) errors.push({ field: 'limit', message: 'must be 1 to 50' });
  if (cursor !== undefined && !isText(2000)(cursor)) errors.push({ field: 'cursor', message: 'is invalid' });
  const upper = typeof status === 'string' ? status.toUpperCase() : status;
  if (status !== undefined && !STATUSES.includes(upper)) {
    errors.push({ field: 'status', message: `must be one of ${STATUSES.join(', ')}` });
  }
  done(errors);
  return { first, after: cursor ?? null, query: upper ? `status:${upper.toLowerCase()}` : null };
}

export function toProductGid(id) {
  if (/^\d+$/.test(id)) return `gid://shopify/Product/${id}`;
  if (gidOf('Product')(id)) return id;
  throw badRequest([{ field: 'id', message: 'must be a numeric product ID or a URL-encoded Product GID' }]);
}
