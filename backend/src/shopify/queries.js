// Every GraphQL operation the application uses. Written for Admin API 2026-10.

const PRODUCT_FIELDS = `#graphql
  fragment ProductFields on Product {
    id
    title
    handle
    descriptionHtml
    status
    vendor
    productType
    tags
    updatedAt
    variants(first: 10) {
      pageInfo { hasNextPage }
      nodes {
        id
        title
        sku
        price
        compareAtPrice
        inventoryQuantity
        inventoryItem { id tracked }
      }
    }
  }
`;

export const LIST_PRODUCTS = `
  query ListProducts($first: Int!, $after: String, $query: String) {
    products(first: $first, after: $after, query: $query) {
      nodes { ...ProductFields }
      pageInfo { hasNextPage endCursor }
    }
  }
  ${PRODUCT_FIELDS}
`;

export const GET_PRODUCT = `
  query GetProduct($id: ID!) {
    product(id: $id) { ...ProductFields }
  }
  ${PRODUCT_FIELDS}
`;

export const PRODUCT_EXISTS = `
  query ProductExists($id: ID!) {
    product(id: $id) { id }
  }
`;

export const GET_VARIANTS = `
  query GetVariants($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on ProductVariant {
        id
        product { id }
        inventoryItem { id tracked }
      }
    }
  }
`;

export const LIST_LOCATIONS = `
  query ListLocations {
    locations(first: 50) {
      nodes { id name isActive }
    }
  }
`;

export const INVENTORY_LEVEL = `
  query InventoryLevel($itemId: ID!, $locationId: ID!) {
    inventoryItem(id: $itemId) {
      inventoryLevel(locationId: $locationId) { id }
    }
  }
`;

// productSet creates the product, options, variants and stock in one operation.
export const CREATE_PRODUCT = `
  mutation CreateProduct($input: ProductSetInput!) {
    productSet(input: $input, synchronous: true) {
      product { ...ProductFields }
      userErrors { field message code }
    }
  }
  ${PRODUCT_FIELDS}
`;

export const UPDATE_PRODUCT = `
  mutation UpdateProduct($product: ProductUpdateInput!) {
    productUpdate(product: $product) {
      product { id }
      userErrors { field message }
    }
  }
`;

export const UPDATE_VARIANTS = `
  mutation UpdateVariants($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
    productVariantsBulkUpdate(productId: $productId, variants: $variants) {
      productVariants { id }
      userErrors { field message code }
    }
  }
`;

export const SET_INVENTORY = `
  mutation SetInventory($input: InventorySetQuantitiesInput!, $key: String!) {
    inventorySetQuantities(input: $input) @idempotent(key: $key) {
      inventoryAdjustmentGroup { createdAt reason }
      userErrors { field message code }
    }
  }
`;

// Needed when an item is not yet stocked at the target location.
export const ACTIVATE_INVENTORY = `
  mutation ActivateInventory($itemId: ID!, $locationId: ID!, $available: Int, $key: String!) {
    inventoryActivate(inventoryItemId: $itemId, locationId: $locationId, available: $available) @idempotent(key: $key) {
      inventoryLevel { id }
      userErrors { field message }
    }
  }
`;

export const CREATE_WEBHOOK = `
  mutation CreateWebhook($topic: WebhookSubscriptionTopic!, $webhookSubscription: WebhookSubscriptionInput!) {
    webhookSubscriptionCreate(topic: $topic, webhookSubscription: $webhookSubscription) {
      webhookSubscription { id topic uri }
      userErrors { field message }
    }
  }
`;
