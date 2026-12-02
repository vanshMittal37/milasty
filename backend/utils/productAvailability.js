/**
 * Shared availability & nutrition ordering helpers used across products,
 * discovery, cart, checkout, and order controllers.
 */

export const INTERNAL_NUTRITION_KEYS = new Set([
  'pieces',
  'variant_stocks',
  'variant_order',
  'nutrition_order',
  'availability',
  'shipping_weight',
  'shippingWeight',
  'net_weight',
  'base_price',
  'discount_type',
  'discount_value',
  '_seo',
  'seo_metadata',
]);

/**
 * Resolve product-level boolean availability.
 * Checks DB `is_available`, fallback `nutrition_facts.availability.product`, defaulting to true.
 */
export function resolveProductAvailability(product) {
  if (!product) return false;
  if (typeof product.is_available === 'boolean') return product.is_available;
  if (typeof product.isAvailable === 'boolean') return product.isAvailable;
  const fallback = product.nutrition_facts?.availability?.product ?? product.nutritionFacts?.availability?.product;
  if (typeof fallback === 'boolean') return fallback;
  return true;
}

/**
 * Resolve variant's own saved boolean availability (independent of parent product).
 */
export function resolveVariantOwnAvailability(variant, product = null) {
  if (!variant) return true;
  if (typeof variant.is_available === 'boolean') return variant.is_available;
  if (typeof variant.isAvailable === 'boolean') return variant.isAvailable;

  const variantsMap = product?.nutrition_facts?.availability?.variants
    || product?.nutritionFacts?.availability?.variants
    || {};
  const keys = [variant.id, variant.weight, variant.name].filter(Boolean);
  for (const k of keys) {
    if (typeof variantsMap[k] === 'boolean') return variantsMap[k];
  }

  if (typeof variant.in_stock === 'boolean') return variant.in_stock;
  if (typeof variant.inStock === 'boolean') return variant.inStock;
  return true;
}

/**
 * Resolve effective purchasability of a variant:
 * If the parent product is unavailable, every variant becomes unpurchasable
 * without altering its own saved availability flag.
 */
export function isVariantEffectivelyAvailable(variant, product) {
  return resolveProductAvailability(product) && resolveVariantOwnAvailability(variant, product);
}

/**
 * Build a nutrition facts object with keys ordered strictly by `nutrition_order`.
 * Preserves legacy nutrition keys and filters out shipping weight / internal SEO keys.
 */
export function normalizeAndOrderNutritionFacts(rawFacts, explicitOrder = null) {
  if (!rawFacts || typeof rawFacts !== 'object' || Array.isArray(rawFacts)) {
    return rawFacts || {};
  }

  const orderList = Array.isArray(explicitOrder) && explicitOrder.length > 0
    ? explicitOrder
    : (Array.isArray(rawFacts.nutrition_order) ? rawFacts.nutrition_order : []);

  const cleanedEntries = {};
  for (const [key, val] of Object.entries(rawFacts)) {
    if (key === '_seo' || key === 'seo_metadata' || key === 'availability' || key === 'variant_order' || key === 'nutrition_order') {
      continue;
    }
    const label = val && typeof val === 'object' ? val.label : '';
    if (/^shipping[\s_-]*weight$/i.test(key) || /^shipping[\s_-]*weight$/i.test(String(label || '').trim())) {
      continue;
    }
    cleanedEntries[key] = val;
  }

  if (orderList.length === 0) {
    return cleanedEntries;
  }

  const ordered = {};
  for (const k of orderList) {
    if (Object.prototype.hasOwnProperty.call(cleanedEntries, k)) {
      ordered[k] = cleanedEntries[k];
    }
  }
  for (const [k, val] of Object.entries(cleanedEntries)) {
    if (!Object.prototype.hasOwnProperty.call(ordered, k)) {
      ordered[k] = val;
    }
  }
  return ordered;
}

/**
 * Validate cart/order items against live product & variant availability in Supabase.
 * Used by both COD order creation and Razorpay payment session creation.
 */
export function validateOrderItemsAvailability(items = [], dbProducts = []) {
  const unavailableItems = [];

  for (const item of items) {
    const targetId = item.productId || item.product_id;
    const itemTitle = item.title || item.product_title || 'MILASTY Product';
    const vName = item.variantName || item.variant_name;
    const vId = item.variantId || item.variant_id;
    const vWeight = item.variantWeight || item.variant_weight;

    if (!targetId) continue;

    const dbProduct = (dbProducts || []).find((p) => p.id === targetId || p.slug === targetId);
    if (!dbProduct || dbProduct.is_active === false) {
      unavailableItems.push({
        productId: targetId,
        title: itemTitle,
        variantName: vName || vWeight || null,
        reason: 'Product is no longer available.',
      });
      continue;
    }

    const productAvailable = resolveProductAvailability(dbProduct);
    if (!productAvailable) {
      unavailableItems.push({
        productId: dbProduct.id,
        title: dbProduct.title || itemTitle,
        variantName: vName || vWeight || null,
        reason: `${dbProduct.title || itemTitle} is temporarily unavailable.`,
      });
      continue;
    }

    const variants = Array.isArray(dbProduct.product_variants) ? dbProduct.product_variants : [];
    if (variants.length > 0) {
      const dbVariant = variants.find((v) =>
        (vId && v.id === vId) ||
        (vWeight && (v.weight === vWeight || v.name === vWeight)) ||
        (vName && (v.name === vName || v.weight === vName))
      );

      if (dbVariant && !resolveVariantOwnAvailability(dbVariant, dbProduct)) {
        const label = dbVariant.name || dbVariant.weight || vName || 'Selected Pack';
        unavailableItems.push({
          productId: dbProduct.id,
          variantId: dbVariant.id,
          title: dbProduct.title || itemTitle,
          variantName: label,
          reason: `${dbProduct.title || itemTitle} (${label}) is currently unavailable.`,
        });
      }
    }
  }

  if (unavailableItems.length > 0) {
    const names = unavailableItems.map((u) => (u.variantName ? `${u.title} (${u.variantName})` : u.title));
    return {
      valid: false,
      unavailableItems,
      message: `The following item(s) in your cart are currently unavailable: ${names.join(', ')}. Please remove them to continue.`,
    };
  }

  return { valid: true, unavailableItems: [], message: '' };
}
