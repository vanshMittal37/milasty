import crypto from 'node:crypto';
import { supabase } from '../config/supabase.js';
import { safeUpdateOrder } from '../utils/safeOrderUpdate.js';
import { resolveRecipient } from '../utils/orderRecipient.js';
import { triggerOrderNotificationAsync } from '../services/orderNotificationService.js';

// ─── Shiprath B2C Constants ──────────────────────────────────────────────────
const SHIPRATH_BASE_URL = 'https://backend.shiprath.com/vendor/v1';
const WAREHOUSE_ADDRESS_ID = '1777118843112';
const WAREHOUSE_PINCODE = '201016';

// ─── Package configuration (single source of truth) ─────────────────────────
// Internally ALL weights are kilograms and ALL dimensions are centimetres.

// Extra weight of the box/wrapping. MILASTY has no packaging-weight business rule yet, so this
// defaults to 0 — set SHIPRATH_PACKAGING_WEIGHT_KG on Railway once the real box weight is known.
const PACKAGING_WEIGHT_KG = Number(process.env.SHIPRATH_PACKAGING_WEIGHT_KG || 0);

// Create Shipment weights are kilograms: the captured Shiprath dashboard request (order 750252,
// 0.20 kg) sent weight/total_weight/volumetric_weight = 0.2. The old grams option was removed so a
// leftover SHIPRATH_BOOKING_WEIGHT_UNIT=g on Railway can no longer turn 0.2 kg into 200.
const SHIPRATH_BOOKING_WEIGHT_UNIT = 'kg';

// carrier_type sent when the Rate API row does not include one. The captured dashboard request for
// Amazon Surface used carrier_type = 1.
const DEFAULT_CARRIER_TYPE = Number(process.env.SHIPRATH_DEFAULT_CARRIER_TYPE || 1);

// Log the outbound Create Shipment payload (contact details masked, no credentials).
// Temporary diagnostics — set SHIPRATH_LOG_PAYLOAD=false to turn off.
const SHIPRATH_LOG_PAYLOAD = String(process.env.SHIPRATH_LOG_PAYLOAD || 'true').toLowerCase() !== 'false';

// Upper sanity limit — anything above this is a calculation bug, not a real MILASTY parcel.
const MAX_PACKAGE_WEIGHT_KG = 30;

/**
 * MILASTY standard box sizes — MILASTY's own packaging defaults (not Shiprath-prescribed).
 * Each tier: the box used when total weight ≤ maxKg. The last tier (maxKg: null) covers anything heavier.
 *
 * Sized so volumetric weight (L×W×H ÷ 5000) stays at or below the actual weight of a typical order:
 * the old 20×15×10 box turned a 0.2 kg parcel into 0.6 kg applicable weight, exceeding the
 * 0.25 kg courier slabs ("TOTAL WEIGHT IS MAXIMUM THAN THE CARRIER WEIGHT LIMIT").
 *
 * The physical boxes MUST actually fit the products. Override without a code change by setting
 * SHIPRATH_BOX_SIZES on Railway to a JSON array in this same shape.
 */
const DEFAULT_BOX_SIZES = [
  { maxKg: 0.5, length: 20, width: 10, height: 5 },
  { maxKg: 1, length: 25, width: 15, height: 8 },
  { maxKg: 2, length: 30, width: 20, height: 10 },
  { maxKg: 3, length: 35, width: 25, height: 12 },
  // No size was specified above 3 kg — previous default kept until MILASTY confirms one
  { maxKg: null, length: 40, width: 30, height: 20 },
];

function loadBoxSizes() {
  const raw = process.env.SHIPRATH_BOX_SIZES;
  if (!raw) return DEFAULT_BOX_SIZES;
  try {
    const tiers = JSON.parse(raw);
    const valid = Array.isArray(tiers) && tiers.length > 0 && tiers.every((t) =>
      [t.length, t.width, t.height].every((v) => Number.isFinite(v) && v > 0) &&
      (t.maxKg === null || (Number.isFinite(t.maxKg) && t.maxKg > 0)));
    if (!valid) throw new Error('each tier needs positive length/width/height and maxKg (number or null)');
    return [...tiers].sort((a, b) => (a.maxKg ?? Infinity) - (b.maxKg ?? Infinity));
  } catch (e) {
    console.error(`[SHIPRATH CONFIG] Ignoring invalid SHIPRATH_BOX_SIZES (${e.message}) — using defaults`);
    return DEFAULT_BOX_SIZES;
  }
}
const BOX_SIZES = loadBoxSizes();

// Volumetric divisor confirmed with the Shiprath Rate Calculator:
// 20×15×10 cm → 0.60 kg volumetric  ⇒  L×W×H ÷ 5000.
const VOLUMETRIC_DIVISOR = Number(process.env.SHIPRATH_VOLUMETRIC_DIVISOR || 5000);

/**
 * The ONLY place box selection happens — rate quotes and bookings both call this.
 * @param {number} totalWeightKg  total shipment weight in kg
 * @returns {{ length: number, width: number, height: number }} centimetres
 */
export function getPackageDimensions(totalWeightKg) {
  const tier = BOX_SIZES.find((t) => t.maxKg === null || totalWeightKg <= t.maxKg) || BOX_SIZES[BOX_SIZES.length - 1];
  return { length: tier.length, width: tier.width, height: tier.height };
}

/** Volumetric and applicable (chargeable) weight, as Shiprath calculates them. */
export function getChargeableWeight(actualWeightKg, { length, width, height }) {
  const volumetricWeightKg = Math.round(((length * width * height) / VOLUMETRIC_DIVISOR) * 1000) / 1000;
  return { volumetricWeightKg, applicableWeightKg: Math.max(actualWeightKg, volumetricWeightKg) };
}

/** One log line with everything that determines the courier's weight check. */
export function logPackageWeights(label, actualWeightKg, dimensions) {
  const { volumetricWeightKg, applicableWeightKg } = getChargeableWeight(actualWeightKg, dimensions);
  console.log(`[SHIPRATH WEIGHT] ${label} | Actual: ${actualWeightKg} kg | Box: ${dimensions.length}×${dimensions.width}×${dimensions.height} cm | Volumetric (÷${VOLUMETRIC_DIVISOR}): ${volumetricWeightKg} kg | Applicable: ${applicableWeightKg} kg${volumetricWeightKg > actualWeightKg ? ' ⚠️ box is driving the charged weight' : ''}`);
  return { volumetricWeightKg, applicableWeightKg };
}

/** Convert the internal kg weight to the unit the Create Shipment API expects. */
export function toShiprathBookingWeight(weightKg) {
  return Math.round(weightKg * 1000) / 1000;
}

/** Copy of a Create Shipment payload that is safe to log: phone/email/street masked. */
export function sanitizeBookingPayload(payload) {
  const maskPhone = (v) => (v ? String(v).replace(/\d(?=\d{2})/g, '•') : v);
  const maskEmail = (v) => (v ? String(v).replace(/^(.).*(@.*)$/, '$1•••$2') : v);
  const out = { ...payload };
  for (const k of ['consignee_mobile', 'receiver_mobile', 'receiver_phone', 'mobile', 'phone']) out[k] = maskPhone(out[k]);
  for (const k of ['consignee_email', 'receiver_email', 'email']) out[k] = maskEmail(out[k]);
  for (const k of ['consignee_address', 'receiver_address', 'address']) out[k] = out[k] ? '[street masked]' : out[k];
  return out;
}

/** Throw before any Shiprath call if the package is not physically sensible. */
export function assertValidPackage(pkg) {
  const w = pkg?.totalWeightKg;
  if (!Number.isFinite(w) || w <= 0) throw new Error(`Invalid shipment weight: ${w}`);
  if (w > MAX_PACKAGE_WEIGHT_KG) throw new Error(`Shipment weight ${w} kg exceeds the ${MAX_PACKAGE_WEIGHT_KG} kg sanity limit — check product weights`);
  for (const k of ['length', 'width', 'height']) {
    const v = pkg?.dimensions?.[k];
    if (!Number.isFinite(v) || v <= 0 || v > 200) throw new Error(`Invalid package ${k}: ${v}`);
  }
}

/**
 * Build Shiprath request headers from env
 * NOTE: .trim() is critical — Railway sometimes injects trailing whitespace or \n
 */
function getShiprathHeaders() {
  const secretKey = (process.env.SHIPRATH_SECRET_KEY || '').trim();
  const customerId = (process.env.SHIPRATH_CUSTOMER_ID || '').trim();

  if (!secretKey || !customerId) {
    throw new Error(
      'Shiprath credentials not configured. Set SHIPRATH_SECRET_KEY and SHIPRATH_CUSTOMER_ID in environment variables.'
    );
  }

  return {
    'Content-Type': 'application/json',
    secretkey: secretKey,
    customerid: customerId,
  };
}


/**
 * Parse a weight string to grams. Product/variant weights are stored as text in grams
 * (e.g. "45g", "130g"); "0.5kg", "12.5 g", "3 x 100g", "(300g Total)" are also understood.
 * Returns null when no weight can be read — callers must NOT guess a default.
 */
export function parseGramsFromWeightString(weightStr) {
  if (weightStr === null || weightStr === undefined) return null;
  // Bare numbers are ambiguous (grams or kg?) — refuse rather than guess
  if (typeof weightStr === 'number') return null;

  const s = String(weightStr).trim().toLowerCase();
  const num = '(\\d+(?:\\.\\d+)?)';

  const totalMatch = s.match(new RegExp(`${num}\\s*g(?:m|ms|rams?)?\\s*total`)) || s.match(new RegExp(`\\(${num}\\s*g`));
  if (totalMatch) return Number(totalMatch[1]);

  const kgMatch = s.match(new RegExp(`${num}\\s*kg`));
  if (kgMatch) return Number(kgMatch[1]) * 1000;

  const multMatch = s.match(new RegExp(`(\\d+)\\s*[x×]\\s*${num}\\s*g`));
  if (multMatch) return Number(multMatch[1]) * Number(multMatch[2]);

  const gMatch = s.match(new RegExp(`${num}\\s*g(?:m|ms|rams?)?\\b`));
  if (gMatch) return Number(gMatch[1]);

  return null;
}

/**
 * Calculate the shipment package for a set of order/cart items.
 *  1. weight of each item (variant weight from the item, else from product_variants in Supabase)
 *  2. × quantity, summed over ALL items
 *  3. + PACKAGING_WEIGHT_KG
 *  4. box chosen from the TOTAL weight via getPackageDimensions()
 *
 * Throws if any item's weight cannot be determined — never ships with a guessed weight.
 * @returns {{ productWeightKg, packagingWeightKg, totalWeightKg, dimensions, items }}
 */
export async function calculatePackage(items = []) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('Cannot calculate shipment weight: order has no items');
  }

  // Accept both DB/order rows (snake_case) and raw cart items (camelCase)
  const norm = items.map((i) => ({
    title: i.product_title || i.title || i.name || 'Item',
    product_id: i.product_id || i.productId || null,
    variant_id: i.variant_id || i.variantId || null,
    variant_name: i.variant_name || i.variantName || i.variantWeight || i.variant_weight || null,
    weight: typeof i.weight === 'string' ? i.weight : null,
    shipping_weight: i.shipping_weight != null ? Number(i.shipping_weight) : (i.shippingWeight != null ? Number(i.shippingWeight) : null),
    quantity: Number(i.quantity ?? i.qty ?? 1),
  }));

  // Fetch authoritative DB variants and products
  const variantUuids = [...new Set(norm.map((i) => i.variant_id).filter((id) => id && /^[0-9a-fA-F-]{36}$/.test(String(id))))];
  const productUuids = [...new Set(norm.map((i) => i.product_id).filter((id) => id && /^[0-9a-fA-F-]{36}$/.test(String(id))))];

  const dbVariantsMap = new Map();
  const dbProductsMap = new Map();

  if (variantUuids.length > 0) {
    try {
      const { data: vRows, error: vErr } = await supabase
        .from('product_variants')
        .select('id, shipping_weight, weight, product_id')
        .in('id', variantUuids);
      if (!vErr && vRows) {
        vRows.forEach((r) => dbVariantsMap.set(String(r.id), r));
      }
    } catch (e) {
      console.warn('[SHIPRATH] Variant weight DB lookup notice:', e?.message);
    }
  }

  if (productUuids.length > 0) {
    try {
      const { data: pRows, error: pErr } = await supabase
        .from('products')
        .select('id, shipping_weight, weight')
        .in('id', productUuids);
      if (!pErr && pRows) {
        pRows.forEach((r) => dbProductsMap.set(String(r.id), r));
      }
    } catch (e) {
      console.warn('[SHIPRATH] Product weight DB lookup notice:', e?.message);
    }
  }

  let productGrams = 0;
  const breakdown = [];
  const unknown = [];

  for (const i of norm) {
    if (!Number.isInteger(i.quantity) || i.quantity < 1) {
      throw new Error(`Invalid quantity ${i.quantity} for "${i.title}"`);
    }

    let grams = null;
    let source = null;

    // 1. Authoritative DB variant shipping weight
    if (i.variant_id && dbVariantsMap.has(String(i.variant_id))) {
      const dbV = dbVariantsMap.get(String(i.variant_id));
      if (dbV.shipping_weight != null && Number(dbV.shipping_weight) > 0) {
        grams = Number(dbV.shipping_weight);
        source = 'variant_shipping_weight';
      } else if (dbV.weight) {
        const parsed = parseGramsFromWeightString(dbV.weight);
        if (parsed != null && parsed > 0) {
          grams = parsed;
          source = 'variant_weight_fallback';
        }
      }
    }

    // 2. Authoritative DB product shipping weight (for non-variant products or unconfigured variants)
    if (grams === null && i.product_id && dbProductsMap.has(String(i.product_id))) {
      const dbP = dbProductsMap.get(String(i.product_id));
      if (dbP.shipping_weight != null && Number(dbP.shipping_weight) > 0) {
        grams = Number(dbP.shipping_weight);
        source = 'product_shipping_weight';
      } else if (dbP.weight) {
        const parsed = parseGramsFromWeightString(dbP.weight);
        if (parsed != null && parsed > 0) {
          grams = parsed;
          source = 'product_weight_fallback';
        }
      }
    }

    // 3. Fallback to parsing weight string on the item itself
    if (grams === null) {
      const sources = [i.weight, i.variant_name];
      for (const src of sources) {
        const parsed = parseGramsFromWeightString(src);
        if (parsed != null && parsed > 0) {
          grams = parsed;
          source = 'item_weight_fallback';
          break;
        }
      }
    }

    // 4. Fallback if item itself has a valid positive numeric shipping_weight passed directly
    if (grams === null && i.shipping_weight != null && Number(i.shipping_weight) > 0) {
      grams = Number(i.shipping_weight);
      source = 'item_shipping_weight';
    }

    if (grams === null || grams <= 0) {
      unknown.push(`"${i.title}" (${i.variant_name || 'no variant'})`);
      continue;
    }

    productGrams += grams * i.quantity;
    breakdown.push({
      title: i.title,
      variant: i.variant_name,
      unit_grams: grams,
      quantity: i.quantity,
      source,
    });
  }

  if (unknown.length > 0) {
    throw new Error(`Shipping weight unknown for ${unknown.join(', ')} — please set Shipping Weight (g) in admin.`);
  }

  const productWeightKg = Math.round(productGrams) / 1000;
  const totalWeightKg = Math.round((productWeightKg + PACKAGING_WEIGHT_KG) * 1000) / 1000;
  const pkg = {
    productWeightKg,
    packagingWeightKg: PACKAGING_WEIGHT_KG,
    totalWeightKg,
    dimensions: getPackageDimensions(totalWeightKg),
    items: breakdown,
  };
  assertValidPackage(pkg);

  console.log(`[SHIPRATH PACKAGE] ${breakdown.map((b) => `${b.title} ${b.unit_grams}g×${b.quantity}`).join(' + ')} = ${productWeightKg}kg + packaging ${PACKAGING_WEIGHT_KG}kg = ${totalWeightKg}kg → box ${pkg.dimensions.length}×${pkg.dimensions.width}×${pkg.dimensions.height} cm`);
  return pkg;
}

/** Backward-compatible helper: total shipment weight in kg. */
export async function calculateItemsWeightKgAsync(items = []) {
  return (await calculatePackage(items)).totalWeightKg;
}

/**
 * Helper function for server-side dynamic shipping rate calculation
 */
export async function fetchLiveShiprathRate({
  pincode,
  items = [],
  weight = null,        // kg — used only when no items are given (e.g. pincode check, admin test)
  pkg = null,           // a package from calculatePackage(), when the caller already has one
  dimensions = null,    // admin test override { length, width, height } in cm
  declaredValue = 200,
  filterPreferred = true,
  allowEmpty = false,
}) {
  const cleanPincode = String(pincode || '').trim();
  if (!cleanPincode || !/^\d{6}$/.test(cleanPincode)) {
    throw new Error('Valid 6-digit destination pincode is required for shipping rate calculation.');
  }

  let shipPkg = pkg;
  if (!shipPkg) {
    if (Array.isArray(items) && items.length > 0) {
      shipPkg = await calculatePackage(items);
    } else {
      const w = Number(weight);
      shipPkg = { totalWeightKg: w, dimensions: getPackageDimensions(w) };
    }
  }
  if (dimensions) {
    shipPkg = {
      ...shipPkg,
      dimensions: { length: Number(dimensions.length), width: Number(dimensions.width), height: Number(dimensions.height) },
    };
  }
  assertValidPackage(shipPkg);
  const calculatedWeight = shipPkg.totalWeightKg;
  logPackageWeights(`Rate quote → ${cleanPincode}`, calculatedWeight, shipPkg.dimensions);

  // Rate API: weight in kg, dimensions in cm (matches Shiprath's public rate calculator)
  const payload = {
    from_postal_code: WAREHOUSE_PINCODE,
    from_country_code: 'IN',
    to_postal_code: cleanPincode,
    to_country_code: 'IN',
    weight: calculatedWeight,
    length: shipPkg.dimensions.length,
    height: shipPkg.dimensions.height,
    width: shipPkg.dimensions.width,
    parcel_type: 'Parcel',
    mode: 'Domestic',
    payment_mode: 'prepaid',
    cod_amount: 0,
  };

  const response = await fetch(`${SHIPRATH_BASE_URL}/shipment/shipment_rate_time`, {
    method: 'POST',
    headers: getShiprathHeaders(),
    body: JSON.stringify(payload),
  });

  const data = await response.json();

  if (!response.ok || !data.status) {
    console.error('[SHIPRATH API ERROR]', data);
    throw new Error(data.message || 'Failed to fetch shipping rates from Shiprath.');
  }

  const rawRates = data.rate_list || data.data || [];

  // DIAGNOSTIC: Log exactly what Shiprath returned before any filtering
  console.log(`[SHIPRATH RATE DIAGNOSTIC] pincode=${cleanPincode} weight=${calculatedWeight}kg → Shiprath returned ${rawRates.length} carrier(s):`);
  rawRates.forEach((r, i) => {
    console.log(`  [${i + 1}] service_name="${r.service_name || r.courier_name || r.carrier_name}" carrier_id="${r.carrier_id}" courier_id="${r.courier_id}" product_id="${r.product_id}" product_type_name="${r.product_type_name}" total_charges="${r.total_charges || r.total_charge || r.rate}" zone="${r.zone_name || r.zone}"`);
  });

  if (!rawRates || rawRates.length === 0) {
    if (allowEmpty) {
      return {
        rateList: [],
        allRates: [],
        selectedRate: null,
        shippingCharge: 0,
        weight: calculatedWeight,
        dimensions: { ...shipPkg.dimensions },
        pincode: cleanPincode,
        emptyReason: `No courier services available for pincode ${cleanPincode} from Shiprath.`,
      };
    }
    throw new Error(`No courier services available for pincode ${cleanPincode} from Shiprath.`);
  }

  const quotedAt = new Date().toISOString();
  const normalized = rawRates.map((r) => normalizeShiprathRate(r, quotedAt));

  const formattedRates = normalized
    .filter((r) => {
      const reason = rateInvalidReason(r);
      if (reason) console.warn(`[SHIPRATH RATE DIAGNOSTIC] Skipping rate "${r.service_name}" — ${reason}`);
      return !reason;
    })
    .sort((a, b) => a.total_charges - b.total_charges);

  if (!formattedRates.length) {
    if (allowEmpty) {
      return {
        rateList: [],
        allRates: [],
        selectedRate: null,
        shippingCharge: 0,
        weight: calculatedWeight,
        dimensions: { ...shipPkg.dimensions },
        pincode: cleanPincode,
        emptyReason: `Shiprath returned ${rawRates.length} rate(s) for pincode ${cleanPincode}, but none had valid booking IDs and pricing.`,
      };
    }
    throw new Error(`Shiprath returned ${rawRates.length} rate(s) for pincode ${cleanPincode}, but none had the data needed to book a shipment.`);
  }

  let courierRates;
  if (filterPreferred) {
    // MILASTY checkout ships with ONE preferred courier (Delhivery by default) unless SHIPRATH_COURIER=all.
    courierRates = filterToPreferredCourier(formattedRates);
    if (!courierRates.length) {
      console.warn(`[SHIPRATH RATE DIAGNOSTIC] No ${PREFERRED_COURIER} service for pincode ${cleanPincode} (available: ${formattedRates.map((r) => r.service_name).join(', ')})`);
      if (allowEmpty) {
        return {
          rateList: [],
          allRates: formattedRates,
          selectedRate: null,
          shippingCharge: 0,
          weight: calculatedWeight,
          dimensions: { ...shipPkg.dimensions },
          pincode: cleanPincode,
          emptyReason: `No ${PREFERRED_COURIER} service available for pincode ${cleanPincode}.`,
        };
      }
      throw new Error(`No ${PREFERRED_COURIER} service available for pincode ${cleanPincode}.`);
    }
  } else {
    // Admin multi-courier mode: keep ALL valid couriers sorted by price ascending
    courierRates = [...formattedRates];
  }

  // Cheapest rate first
  courierRates.sort((a, b) => a.total_charges - b.total_charges);
  const selectedRate = courierRates[0];

  console.log(`[SHIPRATH RATE DIAGNOSTIC] After validation: ${formattedRates.length} valid carrier(s)${filterPreferred ? `, ${courierRates.length} ${PREFERRED_COURIER}` : ' (all couriers)'}. Cheapest: "${selectedRate.service_name}" at ₹${selectedRate.total_charges}`);

  return {
    rateList: courierRates,
    allRates: formattedRates, // every valid option Shiprath returned (all couriers), sorted by price
    selectedRate,
    shippingCharge: selectedRate.total_charges,
    weight: calculatedWeight,
    dimensions: { ...shipPkg.dimensions },
    pincode: cleanPincode,
  };
}

// The only courier MILASTY books with. Matched (case-insensitive) against the courier / carrier /
// service names Shiprath returns, e.g. "Delhivery 0.250 KG", "Delhivery Surface".
const PREFERRED_COURIER = String(process.env.SHIPRATH_COURIER || 'delhivery').trim().toLowerCase();

export function filterToPreferredCourier(rates) {
  if (!PREFERRED_COURIER || PREFERRED_COURIER === 'all') return rates;
  return rates.filter((r) => [
    r.service_name, r.service_provider, r.product_type_name,
    r.raw?.courier_name, r.raw?.carrier_name, r.raw?.service_name, r.raw?.service_provider,
  ].some((v) => String(v || '').toLowerCase().includes(PREFERRED_COURIER)));
}

/**
 * Normalize one Shiprath rate row. Booking identifiers are copied through EXACTLY as Shiprath
 * returned them (as strings) — an empty courier_id stays "" and is never guessed or replaced.
 */
export function normalizeShiprathRate(r, quotedAt = new Date().toISOString()) {
  const totalCharges = Number(r.total_charges ?? r.total_charge ?? r.rate ?? r.freight_charge ?? NaN);
  const asId = (v) => (v === null || v === undefined ? '' : String(v).trim());
  const serviceName = r.service_name || r.courier_name || r.carrier_name || 'Standard Courier';
  const productTypeName = r.product_type_name || r.product_name || r.service_type || null;
  const serviceType = /\bair\b/i.test(`${productTypeName || ''} ${serviceName}`)
    ? 'Air'
    : (/\bsurface\b/i.test(`${productTypeName || ''} ${serviceName}`)
      ? 'Surface'
      : (productTypeName ? String(productTypeName).trim() : null));
  const zoneName = r.zone_name || r.zone || r.courier_zone || null;

  return {
    carrier_id: asId(r.carrier_id),
    courier_id: asId(r.courier_id),
    product_id: asId(r.product_id),
    service_name: serviceName,
    service_provider: r.service_provider || r.carrier_name || r.courier_name || null,
    product_type_name: productTypeName,
    service_type: serviceType,
    total_charges: totalCharges,
    total_charge: totalCharges,
    zone_name: zoneName,
    zone: zoneName,
    cod_commission: 0,
    estimated_delivery: r.estimated_delivery || r.etd || null,
    payment_mode_raw: r.payment_mode || null,
    // Booking fields seen in the dashboard Create Shipment request. Kept outside `raw` so they
    // survive in orders.shipping_rate_options; null when the Rate API row does not have them.
    carrier_type: r.carrier_type ?? null,
    rate_price: r.rate_price ?? null,
    quoted_at: quotedAt,
    raw: r, // full original Shiprath rate object, preserved for booking/audit
  };
}

/**
 * A rate is bookable when it has a real positive price and the identifiers the Create Shipment
 * API needs. courier_id is deliberately NOT required: some carriers (e.g. Amazon) return "".
 */
export function rateInvalidReason(rate) {
  if (!rate) return 'missing rate';
  if (!Number.isFinite(rate.total_charges) || rate.total_charges <= 0) return `invalid total_charges (${rate.total_charges})`;
  if (!rate.carrier_id) return 'missing carrier_id';
  if (!rate.product_id) return 'missing product_id';
  return null;
}

/** Same carrier + courier + product = same shipping option. */
export function isSameRate(a, b) {
  return Boolean(a && b) &&
    String(a.carrier_id ?? '') === String(b.carrier_id ?? '') &&
    String(a.courier_id ?? '') === String(b.courier_id ?? '') &&
    String(a.product_id ?? '') === String(b.product_id ?? '');
}

// ─── Customer shipping quotes ────────────────────────────────────────────────
// The checkout shows a delivery charge before payment. The full rate list behind it never leaves
// the server: it is kept here under a quoteId, and create-session reuses that exact quote so the
// amount the customer saw is the amount Razorpay charges and the rate the shipment is booked with.
const QUOTE_TTL_MS = 30 * 60 * 1000;
const shippingQuotes = new Map();

export function saveShippingQuote(quote) {
  const now = Date.now();
  for (const [id, q] of shippingQuotes) {
    if (now - q.createdAt > QUOTE_TTL_MS) shippingQuotes.delete(id);
  }
  const quoteId = `q_${now.toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  shippingQuotes.set(quoteId, { ...quote, createdAt: now });
  return quoteId;
}

export function getShippingQuote(quoteId) {
  const q = quoteId ? shippingQuotes.get(quoteId) : null;
  if (!q) return null;
  if (Date.now() - q.createdAt > QUOTE_TTL_MS) {
    shippingQuotes.delete(quoteId);
    return null;
  }
  return q;
}

// ─── Admin Courier Rate Quotes & Booking Helpers ─────────────────────────────
const adminRateQuotes = new Map();
const activeBookings = new Set();

function getAdminQuoteSecret() {
  return String(
    process.env.SHIPRATH_SECRET_KEY ||
    process.env.JWT_SECRET ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    'milasty-admin-rate-quote-fallback-secret'
  ).trim();
}

export function buildPackageFingerprint(pkg) {
  const w = Number(pkg?.weightKg ?? pkg?.totalWeightKg ?? 0);
  const d = pkg?.dimensions || pkg || {};
  return `${w.toFixed(3)}|${Number(d.length || 0).toFixed(2)}|${Number(d.width || 0).toFixed(2)}|${Number(d.height || 0).toFixed(2)}`;
}

function signAdminQuotePayload(baseToken, orderId, pincode, packageKey) {
  return crypto
    .createHmac('sha256', getAdminQuoteSecret())
    .update(`${baseToken}|${String(orderId)}|${String(pincode)}|${String(packageKey)}`)
    .digest('hex')
    .slice(0, 16);
}

export function saveAdminRateQuote(quote) {
  const now = Date.now();
  for (const [id, q] of adminRateQuotes) {
    if (now - q.createdAt > QUOTE_TTL_MS) adminRateQuotes.delete(id);
  }
  const baseToken = `ar_${now.toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  const sig = signAdminQuotePayload(baseToken, quote.orderId, quote.pincode, quote.packageKey);
  const quoteId = `${baseToken}_${sig}`;
  adminRateQuotes.set(quoteId, { ...quote, createdAt: now });
  return quoteId;
}

export function getAdminRateQuote(quoteId) {
  const q = quoteId ? adminRateQuotes.get(quoteId) : null;
  if (!q) return null;
  if (Date.now() - q.createdAt > QUOTE_TTL_MS) {
    adminRateQuotes.delete(quoteId);
    return null;
  }
  return q;
}

export function verifyAdminQuoteToken(quoteId, { orderId, pincode, packageKey }) {
  const raw = String(quoteId || '').trim();
  const parts = raw.split('_');
  if (parts.length !== 4 || parts[0] !== 'ar') {
    return { valid: false, reason: 'invalid_format' };
  }
  const [, tsBase36, nonce, providedSig] = parts;
  const createdAt = parseInt(tsBase36, 36);
  if (!Number.isFinite(createdAt) || !nonce || !providedSig) {
    return { valid: false, reason: 'invalid_format' };
  }
  const baseToken = `ar_${tsBase36}_${nonce}`;
  const expectedSig = signAdminQuotePayload(baseToken, orderId, pincode, packageKey);
  if (providedSig.length !== expectedSig.length) {
    return { valid: false, reason: 'invalid_signature' };
  }
  const sigMatch = crypto.timingSafeEqual(Buffer.from(providedSig), Buffer.from(expectedSig));
  if (!sigMatch) {
    return { valid: false, reason: 'invalid_signature' };
  }
  if (Date.now() - createdAt > QUOTE_TTL_MS) {
    return { valid: false, reason: 'expired' };
  }
  return { valid: true, createdAt };
}

export function isEndpointNotFoundFallbackSafe(httpStatus, resData) {
  if (resData && (
    resData.shipment_id ||
    resData.data?.shipment_id ||
    resData.awb ||
    resData.awb_number ||
    resData.data?.awb ||
    resData.data?.awb_number ||
    resData.status === true ||
    /^(true|success|1)$/i.test(String(resData.status || ''))
  )) {
    return false;
  }
  const msg = String(resData?.message || '').toLowerCase();
  if (/partial|already\s*exist|duplicate|created/.test(msg)) {
    return false;
  }
  if (/(pric|rate|pincode|hub|address|warehouse|courier|carrier|order|item|product|wallet|weight)/.test(msg)) {
    return false;
  }
  if (httpStatus === 404) {
    return true;
  }
  return /(?:route|endpoint|url|api|method|path)\s+not\s+found|cannot\s+post/i.test(msg);
}

export function classifyShiprathError(message, resData = null) {
  const msg = String(message || '').trim();
  const partialShipmentId = resData?.shipment_id || resData?.data?.shipment_id || null;
  const partialAwb = resData?.awb_number || resData?.awb || resData?.data?.awb_number || resData?.data?.awb || null;
  const isPartialOrRemoteExists = Boolean(
    partialShipmentId ||
    partialAwb ||
    /partial|already\s*exist|duplicate|order\s*(?:id|number)?\s*already|shipment\s*already|already\s*created|created\s*without/i.test(msg)
  );

  if (isPartialOrRemoteExists) {
    return {
      category: 'PARTIAL_OR_EXISTING',
      uncertain: true,
      partialShipment: Boolean(partialShipmentId || partialAwb || /partial/i.test(msg)),
      partialShipmentId,
      partialAwb,
    };
  }
  if (/wallet|insufficient\s*balance|low\s*balance|recharge/i.test(msg)) {
    return { category: 'INSUFFICIENT_WALLET', uncertain: false, partialShipment: false };
  }
  if (/non.?service|not\s*service|pincode.*not|serviceab/i.test(msg)) {
    return { category: 'NON_SERVICEABLE', uncertain: false, partialShipment: false };
  }
  if (/no\s*pric|pricing\s*(?:not\s*)?found|rate\s*not\s*found/i.test(msg)) {
    return { category: 'NO_PRICING', uncertain: false, partialShipment: false };
  }
  if (/weight/i.test(msg)) {
    return { category: 'WEIGHT_LIMIT', uncertain: false, partialShipment: false };
  }
  return { category: 'BOOKING_REJECTED', uncertain: false, partialShipment: false };
}

/**
 * POST /api/shipping/rates (and /api/shiprat/rates)
 * Dynamic Shiprath rate endpoint for Checkout & Admin Test
 */
export const getShiprathRates = async (req, res) => {
  try {
    const {
      pincode,
      destinationPincode,
      destination_pincode,
      weight,
      declaredValue = 200,
      items = [],
    } = req.body;

    const targetPincode = pincode || destinationPincode || destination_pincode;

    if (!targetPincode || !/^\d{6}$/.test(String(targetPincode).trim())) {
      return res.status(400).json({
        success: false,
        message: 'Valid 6-digit destination pincode is required.',
      });
    }

    const hasItems = Array.isArray(items) && items.length > 0;

    // Weight comes from the items and the box from getPackageDimensions(), exactly as at booking
    // time, so the quote matches the shipment. Client-sent dimensions are ignored.
    const result = await fetchLiveShiprathRate({
      pincode: targetPincode,
      items,
      weight: hasItems ? null : weight,
      declaredValue,
    });

    // Only a cart-based quote can be reused at payment time
    const quoteId = hasItems
      ? saveShippingQuote({
          pincode: result.pincode,
          weightKg: result.weight,
          dimensions: result.dimensions,
          selectedRate: result.selectedRate,
          rateList: result.rateList,
        })
      : null;

    // CUSTOMER-SAFE RESPONSE: only the delivery charge. Courier names, IDs and the rate list
    // stay on the server.
    return res.json({
      success: true,
      shippingCharge: result.shippingCharge,
      deliveryFee: result.shippingCharge,
      quoteId,
      pincode: result.pincode,
    });
  } catch (error) {
    console.error('[SHIPRATH RATES] Exception:', error.message);
    const isPackageProblem = /weight unknown|invalid shipment weight|sanity limit|invalid quantity/i.test(error.message);
    return res.status(isPackageProblem ? 422 : 500).json({
      success: false,
      message: isPackageProblem
        ? 'We could not calculate delivery for an item in your cart. Please contact MILASTY support.'
        : 'Delivery is not available for this pincode right now. Please check the pincode or try again shortly.',
    });
  }
};

/**
 * GET /api/shipping/connection-status
 * Check Shiprath connection & credentials status for Admin Dashboard
 */
export const checkShiprathConnection = async (req, res) => {
  try {
    const secretKey = (process.env.SHIPRATH_SECRET_KEY || '').trim();
    const customerId = (process.env.SHIPRATH_CUSTOMER_ID || '').trim();

    const isPlaceholder = !secretKey || !customerId || 
      secretKey.includes('REPLACE_WITH') || 
      customerId.includes('REPLACE_WITH');

    if (isPlaceholder) {
      return res.json({
        success: true,
        connected: false,
        warehouse: 'MILASTY',
        warehouseId: WAREHOUSE_ADDRESS_ID,
        pickupPincode: WAREHOUSE_PINCODE,
        paymentMode: 'prepaid',
        codStatus: 'disabled',
        message: 'Shiprath API credentials not configured (SHIPRATH_SECRET_KEY, SHIPRATH_CUSTOMER_ID are set to placeholder values). Set real keys in Railway / .env file.',
      });
    }


    // Quick connectivity ping to Shiprath rate API
    try {
      const pingPayload = {
        from_postal_code: WAREHOUSE_PINCODE,
        from_country_code: 'IN',
        to_postal_code: '110001',
        to_country_code: 'IN',
        weight: 1,
        length: 10,
        height: 10,
        width: 10,
        parcel_type: 'Parcel',
        mode: 'Domestic',
        payment_mode: 'prepaid',
        cod_amount: 0,
      };

      const pingRes = await fetch(`${SHIPRATH_BASE_URL}/shipment/shipment_rate_time`, {
        method: 'POST',
        headers: getShiprathHeaders(),
        body: JSON.stringify(pingPayload),
      });


      const pingData = await pingRes.json();
      console.log('[SHIPRATH PING RESPONSE]', pingRes.status, pingData);

      const isConnected = pingRes.ok && (pingData.status === true || (pingData.rate_list && pingData.rate_list.length > 0));


      let responseMsg = 'Connected to Shiprath B2C Shipping Network';
      if (!isConnected) {
        responseMsg = pingData.message ? `Shiprath API Error: ${pingData.message.trim()}` : 'Shiprath API returned authentication error';
      }

      return res.json({
        success: true,
        connected: !!isConnected,
        warehouse: 'MILASTY',
        warehouseId: WAREHOUSE_ADDRESS_ID,
        pickupPincode: WAREHOUSE_PINCODE,
        paymentMode: 'prepaid',
        codStatus: 'disabled',
        message: responseMsg,
        raw: pingData,
      });
    } catch (pingErr) {
      return res.json({
        success: true,
        connected: false,
        warehouse: 'MILASTY',
        warehouseId: WAREHOUSE_ADDRESS_ID,
        pickupPincode: WAREHOUSE_PINCODE,
        paymentMode: 'prepaid',
        codStatus: 'disabled',
        message: `Shiprath connection test failed: ${pingErr.message}`,
      });
    }
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Error checking Shiprath connection.', error: error.message });
  }
};

/**
 * POST /api/shipping/test-rate
 * Admin-only test endpoint (calculates rates without creating a shipment)
 */
export const adminTestRate = async (req, res) => {
  try {
    const { pincode, weight = 1, length, width, height } = req.body;

    if (!pincode || !/^\d{6}$/.test(String(pincode).trim())) {
      return res.status(400).json({ success: false, message: 'Please enter a valid 6-digit Indian PIN code.' });
    }

    // Admin may test a custom box; otherwise the standard box for this weight is used
    const hasCustomBox = [length, width, height].every((v) => Number(v) > 0);
    const result = await fetchLiveShiprathRate({
      pincode,
      weight: Number(weight),
      dimensions: hasCustomBox ? { length, width, height } : null,
      declaredValue: 300,
    });

    return res.json({
      success: true,
      serviceName: result.selectedRate.service_name,
      serviceProvider: result.selectedRate.service_provider,
      totalCharges: result.selectedRate.total_charges,
      carrierId: result.selectedRate.carrier_id,
      courierId: result.selectedRate.courier_id,
      productId: result.selectedRate.product_id,
      zone: result.selectedRate.zone,
      codCommission: 0,
      rateList: result.rateList,
      // Every option Shiprath returned (all couriers), with its raw price fields, for comparing with the dashboard
      allRates: (result.allRates || []).map((r) => ({
        serviceName: r.service_name,
        serviceProvider: r.service_provider,
        totalCharges: r.total_charges,
        usedForCheckout: r === result.selectedRate,
        priceFields: Object.fromEntries(
          Object.entries(r.raw || {}).filter(([k, v]) => /price|charge|amount|rate|gst|tax|fuel|total|cost|fee|freight/i.test(k) && v !== null && v !== '' && typeof v !== 'object')
        ),
      })),
      weightKg: result.weight,
      dimensions: result.dimensions,
    });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * Core Function: Book a Shiprath B2C shipment for a confirmed & payment-verified MILASTY order
 * Called ONLY AFTER Razorpay payment signature is verified.
 *
 * @param {Object} order  - Supabase order row (includes order_items)
 * @param {Object} [options]
 * @param {Object} [options.packageOverride] - admin manual box { weightKg, length, width, height }
 * @returns {Object}      - { awb, shipment_id, courier_name, tracking_url, raw }
 */
export const bookShiprathShipment = async (order, { packageOverride = null, selectedRate = null, disableAutoFallback = false } = {}) => {
  try {
    if (!order) return null;

    // Idempotency Check: Don't re-book if AWB or active booked shipment already exists for this order
    const currShipStatus = String(order.shipment_status || '').toLowerCase();
    if (order.awb_number || order.awb || (order.shipment_id && currShipStatus !== 'failed') || currShipStatus === 'booked') {
      console.log('[SHIPRATH BOOK] Shipment already booked for order:', order.order_number || order.id, 'AWB:', order.awb_number || order.awb || order.shipment_id);
      if (order.id) await safeUpdateOrder(order.id, { shipment_status: 'booked' });
      return {
        success: true,
        alreadyBooked: true,
        awb: order.awb_number || order.awb || null,
        shipment_id: order.shipment_id || null,
        courier_name: order.courier_name || 'Shiprath',
      };
    }

    const secretKey = (process.env.SHIPRATH_SECRET_KEY || '').trim();
    const customerId = (process.env.SHIPRATH_CUSTOMER_ID || '').trim();

    if (!secretKey || !customerId) {
      console.warn('[SHIPRATH BOOK] Credentials not set — skipping Shiprath booking.');
      const errMsg = 'Shiprath API credentials are missing or invalid in server environment variables.';
      if (order.id) await safeUpdateOrder(order.id, { shipment_status: 'failed', shipment_error: errMsg });
      return { error: errMsg };
    }

    const destinationPincode = String(order.pincode || '').trim();
    if (!destinationPincode || !/^\d{6}$/.test(destinationPincode)) {
      console.warn('[SHIPRATH BOOK] Invalid/missing pincode on order:', order.order_number);
      const errMsg = `Invalid or missing 6-digit delivery pincode: "${destinationPincode || 'none'}".`;
      if (order.id) await safeUpdateOrder(order.id, { shipment_status: 'failed', shipment_error: errMsg });
      return { error: errMsg };
    }

    // MILASTY ships prepaid only. A COD order must never be booked as prepaid (the courier would
    // not collect payment), and Shiprath's COD booking fields are not verified for this project.
    if (String(order.payment_method || '').toLowerCase() === 'cod') {
      const errMsg = 'COD orders cannot be auto-booked: MILASTY is configured prepaid-only and the Shiprath COD booking fields are not verified. Book this order manually in the Shiprath panel.';
      if (order.id) await safeUpdateOrder(order.id, { shipment_status: 'failed', shipment_error: errMsg });
      return { error: errMsg };
    }

    const items = order.order_items || order.items || [];
    const declaredValue = Number(order.grand_total || order.subtotal || 200);

    // ── Package: real total weight of ALL items (kg) + standard box for that weight (cm) ──
    let pkg;
    try {
      if (packageOverride) {
        const w = Number(packageOverride.weightKg);
        pkg = {
          totalWeightKg: w,
          dimensions: {
            length: Number(packageOverride.length),
            width: Number(packageOverride.width),
            height: Number(packageOverride.height),
          },
          manual: true,
        };
        assertValidPackage(pkg);
        console.log(`[SHIPRATH PACKAGE] ${order.order_number} → MANUAL override ${w}kg, ${pkg.dimensions.length}×${pkg.dimensions.width}×${pkg.dimensions.height} cm`);
      } else {
        pkg = await calculatePackage(items);
      }
    } catch (pkgErr) {
      const errMsg = `Package calculation failed: ${pkgErr.message}`;
      console.error(`[SHIPRATH BOOK] ${order.order_number} → ${errMsg}`);
      if (order.id) await safeUpdateOrder(order.id, { shipment_status: 'failed', shipment_error: errMsg });
      return { error: errMsg };
    }
    const calculatedWeightKg = pkg.totalWeightKg;
    const box = pkg.dimensions;

    if (order.quoted_weight_kg != null && Number(order.quoted_weight_kg) !== calculatedWeightKg) {
      console.warn(`[SHIPRATH BOOK] ${order.order_number} → booking weight ${calculatedWeightKg}kg differs from checkout quote ${order.quoted_weight_kg}kg`);
    }

    // ── Build payload fields ───────────────────────────────────────────────
    const fullAddr = String(order.shipping_address || '');
    // Stored format: "<building>, <street...>, <city>, <state>, India" (building optional, street may contain commas)
    const addrParts = fullAddr.split(',').map((s) => s.trim()).filter(Boolean);
    if (addrParts.length && /^india$/i.test(addrParts[addrParts.length - 1])) addrParts.pop();
    const parsedState = addrParts.length >= 3 ? addrParts[addrParts.length - 1] : '';
    const parsedCity = addrParts.length >= 3 ? addrParts[addrParts.length - 2] : '';
    const streetParts = addrParts.length >= 3 ? addrParts.slice(0, -2) : addrParts;
    const consigneeAddress = streetParts.join(', ') || fullAddr;
    const consigneeCity = order.delivery_city || parsedCity || 'City';
    const consigneeState = order.delivery_state || parsedState || 'State';

    const bookItems = items.length > 0
      ? items.map((item) => {
          const nameVal = String(item.product_title || item.title || item.product_name || item.name || 'MILASTY Artisan Bake').slice(0, 100);
          const qtyVal = Math.max(1, Number(item.quantity || item.qty || item.item_quantity || 1));
          const priceVal = Number(item.unit_price || item.price || item.totalPrice || item.item_value || 0) || Math.max(1, Math.round(declaredValue / (items.length || 1)));
          const skuVal = String(item.product_id || item.productId || item.sku || 'MILASTY-SKU').slice(0, 50);
          return {
            item_name: nameVal,
            name: nameVal,
            item_quantity: qtyVal,
            qty: qtyVal,
            quantity: qtyVal,
            item_value: priceVal,
            price: priceVal,
            unit_price: priceVal,
            sku: skuVal,
          };
        })
      : [{
          item_name: 'MILASTY Artisan Bake',
          name: 'MILASTY Artisan Bake',
          item_quantity: 1,
          qty: 1,
          quantity: 1,
          item_value: declaredValue,
          price: declaredValue,
          unit_price: declaredValue,
          sku: 'MILASTY-001',
        }];

    // MILASTY IS PREPAID ONLY — STRICT ENFORCEMENT
    const typeVal = 'PrePaid';
    const paymentModeVal = 'prepaid';
    const codAmountVal = 0;

    // "Deliver to someone else": the recipient is the consignee; the buyer stays the customer
    // (orders saved before the recipient columns existed keep the recipient in their notes)
    const recipient = resolveRecipient(order);
    const custName = String(recipient.name || order.customer_name || order.customerName || order.user?.name || 'Customer').slice(0, 100);
    const custMobile = String(recipient.phone || order.customer_phone || order.customerPhone || order.phone || '').replace(/\D/g, '').slice(-10) || '9876543210';
    const custEmail = String(order.customer_email || order.customerEmail || order.user?.email || 'orders@milasty.com').slice(0, 100);

    // Package details stored on the order for admin visibility
    const packageFields = {
      package_weight_kg: calculatedWeightKg,
      package_length_cm: box.length,
      package_width_cm: box.width,
      package_height_cm: box.height,
      package_is_manual: Boolean(pkg.manual),
    };

    // Persist a booking failure. The order stays PAID and is NOT marked shipped.
    const markFailed = async (errMsg, extra = {}) => {
      if (!order.id) return;
      const { error: upErr } = await safeUpdateOrder(order.id, {
        shipment_status: 'failed',
        shipment_error: String(errMsg).slice(0, 1000),
        shipment_last_attempt_at: new Date().toISOString(),
        ...packageFields,
        ...extra,
      });
      if (upErr) console.error(`[SHIPRATH BOOK] ${order.order_number} → could not save failure state:`, upErr.message);
    };

    // ── Candidate rates, in the exact order they will be tried ──────────────
    // 1. The rate selected at checkout (the one the customer's delivery charge came from).
    // 2. Automatic fallback: the other valid rates from the SAME rate response, cheapest first.
    // IDs are used exactly as Shiprath returned them; an empty courier_id stays "".
    const snapshot = order.selected_rate_snapshot || null;
    const storedRate = order.selected_carrier_id
      ? {
          carrier_id: String(order.selected_carrier_id),
          courier_id: order.selected_courier_id == null ? '' : String(order.selected_courier_id),
          product_id: order.selected_product_id == null ? '' : String(order.selected_product_id),
          service_name: order.selected_service_name || 'Selected courier',
          total_charges: Number(order.selected_delivery_fee || order.delivery_fee || 0),
        }
      : null;
    if (storedRate && snapshot && isSameRate(snapshot, storedRate)) {
      storedRate.carrier_type = snapshot.carrier_type ?? snapshot.raw?.carrier_type ?? null;
      storedRate.rate_price = snapshot.rate_price ?? snapshot.raw?.rate_price ?? null;
      storedRate.service_provider = snapshot.service_provider || null;
    }

    const storedOptions = (Array.isArray(order.shipping_rate_options) ? order.shipping_rate_options : [])
      .map((r) => ({
        ...r,
        carrier_id: r.carrier_id == null ? '' : String(r.carrier_id),
        courier_id: r.courier_id == null ? '' : String(r.courier_id),
        product_id: r.product_id == null ? '' : String(r.product_id),
        total_charges: Number(r.total_charges),
      }))
      .filter((r) => !rateInvalidReason(r))
      .sort((a, b) => a.total_charges - b.total_charges);

    let candidateRates = [];
    let rateSource;
    const explicitRate = selectedRate ? normalizeShiprathRate(selectedRate) : null;

    if (explicitRate) {
      const invalidReason = rateInvalidReason(explicitRate);
      if (invalidReason) {
        const errMsg = `Selected courier rate is invalid: ${invalidReason}. Refresh courier rates and select a valid service.`;
        await markFailed(errMsg);
        return { error: errMsg, rawError: errMsg, errorCategory: 'INVALID_RATE' };
      }
      // Admin explicitly chose a courier service — send exact IDs from this single entry; never mix or override.
      candidateRates = [explicitRate];
      rateSource = `admin-selected courier ("${explicitRate.service_name}")`;
    } else {
      if (storedRate) {
        const selected = storedOptions.find((r) => isSameRate(r, storedRate)) || storedRate;
        candidateRates = disableAutoFallback
          ? [selected]
          : [selected, ...storedOptions.filter((r) => !isSameRate(r, storedRate))];
        rateSource = storedOptions.length > 0 && !disableAutoFallback
          ? 'stored checkout quote (selected rate + same-response fallbacks)'
          : 'stored selected rate (no fallback)';
      } else {
        // Legacy order placed before quotes were stored — fetch live rates once
        rateSource = 'live rates (legacy order without a stored quote)';
        try {
          const rateResult = await fetchLiveShiprathRate({
            pincode: destinationPincode,
            pkg,
            declaredValue,
          });
          candidateRates = rateResult.rateList || [];
        } catch (rateErr) {
          console.error(`[SHIPRATH BOOK] ${order.order_number} → Rate fetch failed:`, rateErr.message);
          const errMsg = `Rate fetch failed: ${rateErr.message}`;
          await markFailed(errMsg);
          return { error: errMsg, rawError: rateErr.message, errorCategory: 'RATE_FETCH_FAILED' };
        }
      }

      // Only restrict to checkout preferred courier when no explicit admin selection was made
      const preferredCandidates = filterToPreferredCourier(candidateRates);
      if (preferredCandidates.length) {
        candidateRates = preferredCandidates;
      } else if (candidateRates.length) {
        rateSource = `live ${PREFERRED_COURIER} rates (saved checkout quote had no ${PREFERRED_COURIER} option)`;
        try {
          const rateResult = await fetchLiveShiprathRate({ pincode: destinationPincode, pkg, declaredValue });
          candidateRates = rateResult.rateList || [];
        } catch (rateErr) {
          const errMsg = `No ${PREFERRED_COURIER} service for this order: ${rateErr.message}`;
          console.error(`[SHIPRATH BOOK] ${order.order_number} → ${errMsg}`);
          await markFailed(errMsg);
          return { error: errMsg, rawError: rateErr.message, errorCategory: 'NO_PREFERRED_COURIER' };
        }
      }
    }

    if (!candidateRates.length) {
      const errMsg = 'No courier services available for this package destination from Shiprath.';
      await markFailed(errMsg);
      return { error: errMsg, errorCategory: 'NO_COURIERS' };
    }

    console.log(`\n[SHIPRATH BOOK] ${order.order_number} → ${candidateRates.length} candidate(s) from ${rateSource}`);
    console.log(`  Destination: ${destinationPincode} | Weight sent: ${toShiprathBookingWeight(calculatedWeightKg)} ${SHIPRATH_BOOKING_WEIGHT_UNIT}`);
    const { volumetricWeightKg, applicableWeightKg } = logPackageWeights(`Create Shipment ${order.order_number}`, calculatedWeightKg, box);
    candidateRates.forEach((c, idx) => {
      console.log(`  [${idx + 1}] "${c.service_name}" carrier_id="${c.carrier_id}" courier_id="${c.courier_id}" product_id="${c.product_id}" ₹${c.total_charges}`);
    });

    // Field values follow the captured Shiprath dashboard Create Shipment request (order 750252).
    const buildBookingPayload = (rate) => ({
      // Carrier IDs — exactly as returned by the Rate API; an empty courier_id stays ""
      carrier_id: rate.carrier_id,
      courier_id: rate.courier_id ?? '',
      product_id: rate.product_id,
      carrier_type: rate.carrier_type != null && rate.carrier_type !== '' ? Number(rate.carrier_type) : DEFAULT_CARRIER_TYPE,
      service_name: rate.service_name,
      ...(rate.service_provider ? { company_name: rate.service_provider } : {}),

      // Parcel type and shipment type (dashboard: type = shipment_type = "Parcel")
      type: 'Parcel',
      parcel_type: 'Parcel',
      order_type: typeVal,
      shipment_type: 'Parcel',

      // Warehouse/Sender
      address_id: WAREHOUSE_ADDRESS_ID,
      from_postal_code: WAREHOUSE_PINCODE,
      from_country_code: 'IN',
      shipper_name: 'MILASTY',
      sender_name: 'MILASTY',
      shipper_mobile: '8927142056',
      sender_mobile: '8927142056',
      shipper_email: 'orders@milasty.com',
      sender_email: 'orders@milasty.com',
      shipper_address: 'MILASTY Bakery, Uttarakhand',
      sender_address: 'MILASTY Bakery, Uttarakhand',
      shipper_pincode: WAREHOUSE_PINCODE,
      sender_pincode: WAREHOUSE_PINCODE,

      // Customer/Consignee
      consignee_name: custName,
      receiver_name: custName,
      name: custName,
      consignee_mobile: custMobile,
      receiver_mobile: custMobile,
      receiver_phone: custMobile,
      mobile: custMobile,
      phone: custMobile,
      consignee_email: custEmail,
      receiver_email: custEmail,
      email: custEmail,
      consignee_address: consigneeAddress.slice(0, 200),
      receiver_address: consigneeAddress.slice(0, 200),
      address: consigneeAddress.slice(0, 200),
      consignee_city: consigneeCity.slice(0, 100),
      receiver_city: consigneeCity.slice(0, 100),
      destination_city: consigneeCity.slice(0, 100),
      city: consigneeCity.slice(0, 100),
      consignee_state: consigneeState.slice(0, 100),
      receiver_state: consigneeState.slice(0, 100),
      destination_state: consigneeState.slice(0, 100),
      state: consigneeState.slice(0, 100),
      consignee_pincode: destinationPincode,
      receiver_pincode: destinationPincode,
      destination_pincode: destinationPincode,
      pincode: destinationPincode,
      consignee_country: 'India',
      receiver_country: 'India',
      destination_country: 'India',
      country: 'India',
      to_postal_code: destinationPincode,
      to_country_code: 'IN',

      // Package — same weight calculation and same box selection as the rate quote.
      // Weights in kg, dimensions in cm: length / width / height only (the dashboard sends no breadth).
      order_number: String(order.order_number || order.orderNumber || order.id).slice(0, 50),
      weight: toShiprathBookingWeight(calculatedWeightKg),
      total_weight: toShiprathBookingWeight(calculatedWeightKg),
      volumetric_weight: toShiprathBookingWeight(volumetricWeightKg),
      length: box.length,
      width: box.width,
      height: box.height,
      mode: 'Domestic',

      // Shipping charge — the dashboard sends rate_price (base rate, e.g. "33.00") and
      // total_amount (the rate's total charge, e.g. 39.6). Order value goes in the fields below.
      ...(rate.rate_price != null && rate.rate_price !== '' ? { rate_price: String(rate.rate_price) } : {}),
      total_amount: rate.total_charges,

      // Financial (PREPAID ONLY)
      grand_total: declaredValue,
      order_amount: declaredValue,
      total: declaredValue,
      amount: declaredValue,
      declared_value: declaredValue,
      invoice_value: declaredValue,
      subtotal: Number(order.subtotal || order.sub_total || declaredValue),
      tax_amount: 0,
      tax: 0,
      discount: Number(order.discount_amount || order.discountAmount || 0),
      discount_amount: Number(order.discount_amount || order.discountAmount || 0),
      payment_mode: paymentModeVal,
      cod_amount: codAmountVal,
      collectable_amount: codAmountVal,

      items: bookItems,
    });

    const postBooking = async (endpoint, payload) => {
      const res = await fetch(`${SHIPRATH_BASE_URL}${endpoint}`, {
        method: 'POST',
        headers: getShiprathHeaders(),
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(45000),
      });
      const text = await res.text();
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        const err = new Error(`Non-JSON response from Shiprath (HTTP ${res.status}): ${text.slice(0, 200)}`);
        err.uncertain = true;
        throw err;
      }
      if (res.status >= 500 || res.status === 408 || res.status === 429) {
        const err = new Error(`Ambiguous Shiprath HTTP ${res.status} response: ${parsed?.message || text.slice(0, 200)}`);
        err.uncertain = true;
        throw err;
      }
      return { data: parsed, httpStatus: res.status };
    };

    let bookData = null;
    let bookedRate = null;
    let lastRawError = null;
    let uncertain = false;
    let partialShipment = false;
    let partialShipmentId = null;
    let partialAwb = null;
    let errorCategory = 'BOOKING_REJECTED';
    const courierFailuresLog = [];
    const attempts = Array.isArray(order.shipment_attempts) ? [...order.shipment_attempts] : [];

    for (const candidateRate of candidateRates) {
      const courierLabel = candidateRate.service_name || candidateRate.service_provider || 'Unknown';
      const attempt = {
        at: new Date().toISOString(),
        service_name: courierLabel,
        service_provider: candidateRate.service_provider || null,
        product_type_name: candidateRate.product_type_name || candidateRate.service_type || null,
        zone_name: candidateRate.zone_name || candidateRate.zone || null,
        carrier_id: candidateRate.carrier_id,
        courier_id: candidateRate.courier_id ?? '',
        product_id: candidateRate.product_id,
        quoted_charges: candidateRate.total_charges,
        weight_kg: calculatedWeightKg,
        weight_sent: toShiprathBookingWeight(calculatedWeightKg),
        weight_unit_sent: SHIPRATH_BOOKING_WEIGHT_UNIT,
        dimensions_cm: box,
        volumetric_weight_kg: volumetricWeightKg,
        applicable_weight_kg: applicableWeightKg,
        manual_package: Boolean(pkg.manual),
        admin_selected: Boolean(explicitRate),
      };
      console.log(`[SHIPRATH BOOK] ${order.order_number} → Attempting "${courierLabel}"`);

      try {
        const bookingPayload = buildBookingPayload(candidateRate);
        console.log([
          '[SHIPRATH BOOK]',
          `Order ID: ${order.order_number}`,
          `Selected Service: ${courierLabel}`,
          `Carrier ID: ${bookingPayload.carrier_id}`,
          `Carrier Type: ${bookingPayload.carrier_type}`,
          `Courier ID: "${bookingPayload.courier_id}"`,
          `Product ID: ${bookingPayload.product_id}`,
          `Weight: ${bookingPayload.weight} kg (total ${bookingPayload.total_weight}, volumetric ${bookingPayload.volumetric_weight})`,
          `Length: ${bookingPayload.length}`,
          `Width: ${bookingPayload.width}`,
          `Height: ${bookingPayload.height}`,
          `Payment Mode: ${bookingPayload.payment_mode}`,
        ].join('\n  '));
        if (SHIPRATH_LOG_PAYLOAD) {
          // Credentials travel only in headers, never in the payload. Contact details are masked.
          console.log(`[SHIPRATH PAYLOAD] ${order.order_number} → POST /shipment/new_shipment_create`, JSON.stringify(sanitizeBookingPayload(bookingPayload)));
        }
        let { data: resData, httpStatus } = await postBooking('/shipment/new_shipment_create', bookingPayload);

        // Fallback URL ONLY when /shipment/new_shipment_create explicitly returns HTTP 404 or missing-route error
        // Never attempt fallback after timeout, 5xx, partial creation, or domain/pricing errors.
        if (isEndpointNotFoundFallbackSafe(httpStatus, resData)) {
          console.warn(`[SHIPRATH BOOK] ${order.order_number} → Primary endpoint returned HTTP ${httpStatus} (route missing); retrying legacy alias /shipment/create_shipment`);
          ({ data: resData, httpStatus } = await postBooking('/shipment/create_shipment', bookingPayload));
        }

        // Shiprath answers status: "unsuccess" (a truthy string), so truthiness alone is not success
        attempt.ok = resData.status === true || /^(true|success|1)$/i.test(String(resData.status));
        attempt.message = resData.message || null;
        attempts.push(attempt);
        console.log([
          '[SHIPRATH BOOK RESPONSE]',
          `Order ID: ${order.order_number}`,
          `Status: ${resData.status}`,
          `Message: ${resData.message || ''}`,
          `Shipment ID: ${resData.shipment_id || resData.data?.shipment_id || ''}`,
        ].join('\n  '));

        if (attempt.ok) {
          bookData = resData;
          bookedRate = candidateRate;
          break; // Stop immediately on first successful booking — never create a second shipment
        }

        lastRawError = resData.message || 'Carrier booking error';
        const classified = classifyShiprathError(lastRawError, resData);
        errorCategory = classified.category;
        attempt.error_category = classified.category;

        if (classified.uncertain) {
          uncertain = true;
          partialShipment = classified.partialShipment;
          partialShipmentId = classified.partialShipmentId;
          partialAwb = classified.partialAwb;
          attempt.uncertain = true;
          courierFailuresLog.push(`${courierLabel}: ${lastRawError} (possible partial/existing shipment — stopped)`);
          console.warn(`[SHIPRATH BOOK] ${order.order_number} → Possible partial or remote-existing shipment detected; stopping booking attempts.`);
          break;
        }

        courierFailuresLog.push(`${courierLabel}: ${lastRawError}`);

        // Do not auto-book another courier if admin explicitly selected a service OR if wallet balance is short
        if (explicitRate || disableAutoFallback || /wallet/i.test(lastRawError)) {
          if (/wallet/i.test(lastRawError)) {
            console.warn(`[SHIPRATH BOOK] ${order.order_number} → Shiprath wallet balance too low; stopped.`);
          }
          break;
        }
      } catch (cErr) {
        // Network error / timeout / unreadable response: Shiprath MAY have created the shipment.
        // Trying another courier now could create a duplicate, so stop and flag for manual check.
        uncertain = true;
        errorCategory = 'UNCERTAIN_NETWORK';
        lastRawError = `Booking response uncertain for "${courierLabel}": ${cErr.message}`;
        attempt.ok = false;
        attempt.uncertain = true;
        attempt.error_category = errorCategory;
        attempt.message = cErr.message;
        attempts.push(attempt);
        courierFailuresLog.push(`${courierLabel}: ${cErr.message} (uncertain — fallback stopped)`);
        console.error(`[SHIPRATH BOOK] ${order.order_number} → ${lastRawError}`);
        break;
      }
    }

    if (!bookData) {
      const refDetails = [
        partialShipmentId ? `Ref Shipment ID: ${partialShipmentId}` : null,
        partialAwb ? `Ref AWB: ${partialAwb}` : null,
      ].filter(Boolean).join(', ');
      const realError = uncertain
        ? `UNCERTAIN — check the Shiprath panel for order ${order.order_number} before retrying. ${lastRawError}${refDetails ? ` (${refDetails})` : ''}`
        : (lastRawError || 'All couriers rejected this shipment');
      console.error(`[SHIPRATH BOOK] ${order.order_number} → ❌ Booking failed after ${attempts.length} total attempt(s):`, courierFailuresLog);

      await markFailed([realError, ...courierFailuresLog].join(' | ').slice(0, 1000), {
        shipment_attempts: attempts,
        ...(uncertain ? {
          shipment_booking_response: {
            ...(typeof order.shipment_booking_response === 'object' && order.shipment_booking_response !== null ? order.shipment_booking_response : {}),
            last_uncertain_attempt: {
              at: new Date().toISOString(),
              error: realError,
              category: errorCategory,
              partial_shipment: partialShipment,
              partial_shipment_id: partialShipmentId,
              partial_awb: partialAwb,
            },
          },
        } : {}),
      });

      return {
        error: realError,
        rawError: realError,
        courierFailures: courierFailuresLog,
        uncertain,
        partialShipment,
        partialShipmentId,
        partialAwb,
        errorCategory,
      };
    }

    const awb = bookData.awb_number || bookData.awb || bookData.data?.awb_number || bookData.data?.awb || null;
    const shipmentId = bookData.shipment_id || bookData.data?.shipment_id || null;
    const courierName = bookedRate?.service_name || 'Shiprath Partner';
    const courierProvider = bookedRate?.service_provider || bookedRate?.raw?.service_provider || null;
    const labelUrl = bookData.label || bookData.label_url || bookData.data?.label || bookData.data?.label_url || null;
    const rawActualCharge =
      bookData.total_charge ??
      bookData.total_charges ??
      bookData.data?.total_charge ??
      bookData.data?.total_charges ??
      bookData.shipping_charge ??
      bookData.amount_deducted ??
      null;
    const actualBookingCharge = (
      rawActualCharge !== null &&
      rawActualCharge !== '' &&
      Number.isFinite(Number(rawActualCharge)) &&
      Number(rawActualCharge) > 0
    )
      ? Number(rawActualCharge)
      : null;

    const trackingUrl = awb ? `https://backend.shiprath.com/tracking/${awb}` : null;
    const isCheckoutDiff = storedRate ? !isSameRate(bookedRate, storedRate) : false;
    const isFallback = isCheckoutDiff && !explicitRate;
    const selectionMode = explicitRate ? 'admin_selected' : (isFallback ? 'auto_fallback' : 'checkout_quoted');

    if (isCheckoutDiff) {
      console.warn(`[SHIPRATH BOOK] ${order.order_number} → Booked with "${courierName}" (${selectionMode}) ₹${actualBookingCharge ?? bookedRate.total_charges} (customer paid ₹${order.delivery_fee}; customer order total untouched)`);
    }
    if (!awb) {
      console.warn(`[SHIPRATH BOOK] ${order.order_number} → Shiprath reported success but returned no AWB. Shipment ID: ${shipmentId}`);
    }

    // ── Persist shipment details — only after a successful booking ───────────
    if (order.id) {
      const bookedAtIso = new Date().toISOString();
      const { error: dbErr, skipped } = await safeUpdateOrder(order.id, {
        awb_number: awb,
        awb,
        shipment_id: shipmentId,
        courier_name: courierName,
        tracking_url: trackingUrl,
        // When admin creates shipment, product/order status transitions to 'shipped' for both admin and customer dashboards
        order_status: 'shipped',
        status: 'Shipped',
        shipment_status: 'booked',
        ...packageFields,
        shipment_error: null,
        shipment_booked_at: bookedAtIso,
        shipment_last_attempt_at: bookedAtIso,
        booked_carrier_id: bookedRate.carrier_id,
        booked_courier_id: bookedRate.courier_id ?? '',
        booked_product_id: bookedRate.product_id,
        booked_service_name: courierName,
        booked_service_provider: courierProvider,
        booked_zone_name: bookedRate.zone_name || bookedRate.zone || null,
        booked_product_type_name: bookedRate.product_type_name || bookedRate.service_type || null,
        quoted_shipping_charge: bookedRate.total_charges,
        actual_booking_charge: actualBookingCharge,
        booked_shipping_charge: actualBookingCharge ?? bookedRate.total_charges,
        ...(labelUrl ? {
          shipping_label_url: labelUrl,
          shipping_label_status: 'generated',
          shipping_label_generated_at: bookedAtIso,
        } : {}),
        shipment_booking_response: {
          ...(typeof bookData === 'object' && bookData !== null ? bookData : { raw: bookData }),
          _milasty_meta: {
            selection_mode: selectionMode,
            selected_provider: courierProvider,
            service_name: courierName,
            product_type_name: bookedRate.product_type_name || bookedRate.service_type || null,
            zone_name: bookedRate.zone_name || bookedRate.zone || null,
            quoted_shipping_charge: bookedRate.total_charges,
            actual_booking_charge: actualBookingCharge,
          },
        },
        shipment_attempts: attempts,
      });
      if (dbErr) {
        // The shipment EXISTS at Shiprath — make this impossible to miss so it is not re-booked
        console.error(`[SHIPRATH BOOK] ⚠️ ${order.order_number} BOOKED (AWB ${awb}, shipment ${shipmentId}) but saving to DB failed:`, dbErr.message);
      } else {
        console.log(`[SHIPRATH BOOK] ✅ ${order.order_number} saved AWB ${awb}${skipped.length ? ` (columns not in schema: ${skipped.join(', ')})` : ''}`);
      }
    }

    return {
      success: true,
      awb,
      shipment_id: shipmentId,
      courier_name: courierName,
      service_provider: courierProvider,
      product_type_name: bookedRate.product_type_name || bookedRate.service_type || null,
      zone_name: bookedRate.zone_name || bookedRate.zone || null,
      shipping_label_url: labelUrl,
      shipping_label_status: labelUrl ? 'generated' : 'not_generated',
      tracking_url: trackingUrl,
      order_status: 'shipped',
      orderStatus: 'Shipped',
      status: 'Shipped',
      carrier_id: bookedRate.carrier_id,
      courier_id: bookedRate.courier_id ?? '',
      product_id: bookedRate.product_id,
      quoted_shipping_charge: bookedRate.total_charges,
      actual_booking_charge: actualBookingCharge,
      booked_shipping_charge: actualBookingCharge ?? bookedRate.total_charges,
      selection_mode: selectionMode,
      fallbackUsed: isFallback,
      raw: bookData,
    };
  } catch (error) {
    console.error('[SHIPRATH BOOK] Critical Exception:', error.message);
    if (order?.id) {
      await safeUpdateOrder(order.id, { shipment_status: 'failed', shipment_error: `Booking exception: ${error.message}` });
    }
    return { error: error.message };
  }
};

/**
 * Atomically move an order into shipment_status = 'creating'.
 * Only one caller can win the claim, so concurrent triggers (payment verify, every Razorpay
 * webhook event, admin retry) can never book the same order twice.
 *
 * @param {string} orderId
 * @param {Array<string|null>} fromStatuses  statuses the claim is allowed from (null = no status)
 */
export async function claimOrderForBooking(orderId, fromStatuses, { expectedLastAttemptAt = null } = {}) {
  const filter = fromStatuses
    .map((s) => (s === null ? 'shipment_status.is.null' : `shipment_status.eq.${s}`))
    .join(',');

  const nowIso = new Date().toISOString();
  const runClaim = (updateObj) => {
    let q = supabase
      .from('orders')
      .update(updateObj)
      .eq('id', orderId)
      .neq('order_status', 'cancelled')
      .neq('order_status', 'delivered')
      .neq('order_status', 'completed')
      .is('awb_number', null)
      .is('awb', null)
      .is('shipment_id', null)
      .or(filter);
    if (expectedLastAttemptAt) {
      q = q.eq('shipment_last_attempt_at', expectedLastAttemptAt);
    }
    return q.select('id');
  };

  let { data, error } = await runClaim({
    shipment_status: 'creating',
    shipment_last_attempt_at: nowIso,
  });

  // Fallback gracefully if shipment_last_attempt_at column hasn't been migrated yet (migration 15)
  if (error && /shipment_last_attempt_at/i.test(String(error.message || error.details || ''))) {
    ({ data, error } = await supabase
      .from('orders')
      .update({ shipment_status: 'creating' })
      .eq('id', orderId)
      .neq('order_status', 'cancelled')
      .neq('order_status', 'delivered')
      .neq('order_status', 'completed')
      .is('awb_number', null)
      .is('awb', null)
      .is('shipment_id', null)
      .or(filter)
      .select('id'));
  }

  if (error) return { claimed: false, error };
  return { claimed: Boolean(data && data.length > 0), error: null };
}

const SHIPMENT_CREATABLE = ['not_created', 'pending', 'failed', null, ''];

/** Why this order can't have a shipment created right now, or null if it can. */
export function shipmentBlockReason(order) {
  if (String(order.order_status || '').toLowerCase() === 'cancelled') return 'This order is cancelled — no shipment can be created.';
  if (String(order.order_status || '').toLowerCase() === 'delivered') return 'This order is already delivered.';
  if (String(order.payment_method || '').toLowerCase() === 'cod') {
    return 'COD orders cannot be booked through the API (MILASTY ships prepaid-only and the Shiprath COD fields are not verified). Book it manually in the Shiprath panel.';
  }
  if (String(order.payment_status || '').toLowerCase() !== 'paid') return 'Shipments can only be created for paid orders.';
  return null;
}

/**
 * GET /api/orders/admin/:id/shipment-preview
 * Everything the admin confirms before creating a shipment: address, items, the delivery charge the
 * customer paid, the courier quoted at checkout and the calculated package. Read-only — calls nothing at Shiprath.
 */
export const getShipmentPreview = async (req, res) => {
  try {
    const orderId = req.params.id;
    const isUuid = /^[0-9a-fA-F-]{36}$/.test(orderId);
    let query = supabase.from('orders').select('*, order_items(*)');
    query = isUuid ? query.eq('id', orderId) : query.eq('order_number', orderId);
    const { data: order, error } = await query.maybeSingle();
    if (error || !order) return res.status(404).json({ success: false, message: 'Order not found.' });

    const items = order.order_items || [];
    let pkg = null;
    let packageError = null;
    try {
      pkg = await calculatePackage(items);
    } catch (e) {
      packageError = e.message;
    }

    const shipStatus = String(order.shipment_status || '').toLowerCase();
    return res.json({
      success: true,
      order: {
        id: order.id,
        order_number: order.order_number,
        customer_name: order.customer_name,
        customer_phone: order.customer_phone,
        recipient_name: resolveRecipient(order).name,
        recipient_phone: resolveRecipient(order).phone,
        shipping_address: order.shipping_address,
        pincode: order.pincode,
        delivery_fee: Number(order.delivery_fee || 0),
        grand_total: Number(order.grand_total || 0),
        payment_method: order.payment_method,
        payment_status: order.payment_status,
        selected_service_name: order.selected_service_name || null,
        selected_carrier_id: order.selected_carrier_id ?? null,
        selected_courier_id: order.selected_courier_id ?? null,
        selected_product_id: order.selected_product_id ?? null,
        selected_delivery_fee: order.selected_delivery_fee ?? null,
        shipment_status: order.shipment_status || 'not_created',
        shipment_error: order.shipment_error || null,
        awb_number: order.awb_number || order.awb || null,
        shipment_id: order.shipment_id || null,
        items: items.map((i) => ({ title: i.product_title || i.title, variant: i.variant_name, quantity: i.quantity })),
      },
      package: pkg ? { weightKg: pkg.totalWeightKg, ...pkg.dimensions } : null,
      packageError,
      blockedReason: shipmentBlockReason(order)
        || (order.awb_number || order.awb || (order.shipment_id && shipStatus !== 'failed') || shipStatus === 'booked'
          ? 'A shipment already exists for this order.'
          : null),
      inProgress: shipStatus === 'creating',
      uncertainPreviousAttempt: shipStatus === 'failed' && /^UNCERTAIN/i.test(order.shipment_error || ''),
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Could not load shipment preview.' });
  }
};

/**
 * POST /api/orders/admin/:id/courier-rates (and /api/shiprat/order/:id/courier-rates)
 * Admin-only rate calculator for the Create Shiprath Shipment modal.
 * Fetches ALL valid courier services dynamically using actual order pincode and parcel details,
 * sorted by price ascending without filtering down to checkout courier.
 */
export const getAdminOrderCourierRates = async (req, res) => {
  try {
    const orderId = req.params.id || req.body?.orderId;
    if (!orderId) {
      return res.status(400).json({ success: false, message: 'Order ID is required.' });
    }

    const isUuid = /^[0-9a-fA-F-]{36}$/.test(orderId);
    let query = supabase.from('orders').select('*, order_items(*)');
    query = isUuid ? query.eq('id', orderId) : query.eq('order_number', orderId);
    const { data: order, error } = await query.maybeSingle();

    if (error || !order) {
      return res.status(404).json({ success: false, message: 'Order not found.' });
    }

    const blocked = shipmentBlockReason(order);
    if (blocked) {
      return res.status(400).json({ success: false, message: blocked });
    }

    const rawPkg = req.body?.package || (
      req.body?.weightKg !== undefined
        ? { weightKg: req.body.weightKg, length: req.body.length, width: req.body.width, height: req.body.height }
        : null
    );

    let pkg;
    if (rawPkg) {
      pkg = {
        totalWeightKg: Number(rawPkg.weightKg),
        dimensions: {
          length: Number(rawPkg.length),
          width: Number(rawPkg.width),
          height: Number(rawPkg.height),
        },
        manual: true,
      };
      try {
        assertValidPackage(pkg);
      } catch (pkgErr) {
        return res.status(400).json({ success: false, message: pkgErr.message });
      }
    } else {
      try {
        pkg = await calculatePackage(order.order_items || []);
      } catch (pkgErr) {
        return res.status(400).json({ success: false, message: `Package calculation failed: ${pkgErr.message}` });
      }
    }

    const declaredValue = Number(order.grand_total || order.subtotal || 200);
    const result = await fetchLiveShiprathRate({
      pincode: order.pincode,
      pkg,
      declaredValue,
      filterPreferred: false,
      allowEmpty: true,
    });

    const checkoutQuoteRef = order.selected_carrier_id
      ? {
          carrier_id: String(order.selected_carrier_id),
          courier_id: order.selected_courier_id == null ? '' : String(order.selected_courier_id),
          product_id: order.selected_product_id == null ? '' : String(order.selected_product_id),
        }
      : null;

    const cleanRates = (result.allRates || result.rateList || []).map((r, index) => ({
      carrier_id: r.carrier_id,
      courier_id: r.courier_id ?? '',
      product_id: r.product_id,
      service_name: r.service_name,
      service_provider: r.service_provider,
      product_type_name: r.product_type_name,
      service_type: r.service_type,
      total_charges: r.total_charges,
      zone_name: r.zone_name || r.zone || null,
      zone: r.zone_name || r.zone || null,
      estimated_delivery: r.estimated_delivery || null,
      carrier_type: r.carrier_type ?? null,
      rate_price: r.rate_price ?? null,
      quoted_at: r.quoted_at,
      isLowestCost: index === 0,
      isCheckoutQuote: checkoutQuoteRef ? isSameRate(r, checkoutQuoteRef) : false,
    }));

    const pkgSummary = {
      weightKg: result.weight,
      length: result.dimensions.length,
      width: result.dimensions.width,
      height: result.dimensions.height,
    };

    const rateQuoteId = saveAdminRateQuote({
      orderId: order.id,
      pincode: result.pincode,
      packageKey: buildPackageFingerprint(pkgSummary),
      package: pkgSummary,
      rates: cleanRates,
    });

    return res.json({
      success: true,
      rateQuoteId,
      orderId: order.id,
      pincode: result.pincode,
      package: pkgSummary,
      checkoutQuotedCourier: {
        service_name: order.selected_service_name || null,
        carrier_id: order.selected_carrier_id ?? null,
        courier_id: order.selected_courier_id ?? null,
        product_id: order.selected_product_id ?? null,
        delivery_fee: order.selected_delivery_fee ?? order.delivery_fee ?? null,
      },
      rates: cleanRates,
      emptyReason: cleanRates.length === 0
        ? (result.emptyReason || `No courier services available for pincode ${result.pincode}.`)
        : null,
    });
  } catch (error) {
    console.error('[ADMIN COURIER RATES] Error:', error.message);
    return res.status(500).json({
      success: false,
      message: error.message || 'Failed to fetch courier rates from Shiprath.',
    });
  }
};

/**
 * POST /api/orders/admin/:id/link-manual-shipment (and /api/shiprat/order/:id/link-manual-shipment)
 * Records a shipment that was manually booked through the Shiprath dashboard so duplicate
 * API shipments cannot be created for the order. Preserves all payment totals.
 */
export const linkManualShipmentForOrder = async (req, res) => {
  let lockedOrderId = null;
  try {
    const orderId = req.params.id || req.body?.orderId;
    const awb = String(req.body?.awb_number || req.body?.awb || '').trim();
    const courierName = String(req.body?.courier_name || req.body?.service_name || '').trim();
    const shipmentId = String(req.body?.shipment_id || '').trim() || null;
    const confirmManualLink = Boolean(req.body?.confirmManualLink);

    if (!orderId) {
      return res.status(400).json({ success: false, message: 'Order ID is required.' });
    }
    if (!awb) {
      return res.status(400).json({ success: false, message: 'AWB number is required to link a manual shipment.' });
    }
    if (!/^[A-Za-z0-9_-]{4,64}$/.test(awb)) {
      return res.status(400).json({ success: false, message: 'AWB number must be 4-64 alphanumeric characters (hyphens/underscores allowed).' });
    }
    if (!confirmManualLink) {
      return res.status(400).json({
        success: false,
        code: 'CONFIRMATION_REQUIRED',
        message: 'Confirm that this AWB was manually created in the Shiprath dashboard before linking.',
      });
    }

    const isUuid = /^[0-9a-fA-F-]{36}$/.test(orderId);
    let query = supabase.from('orders').select('*');
    query = isUuid ? query.eq('id', orderId) : query.eq('order_number', orderId);
    const { data: order, error } = await query.maybeSingle();

    if (error || !order) {
      return res.status(404).json({ success: false, message: 'Order not found.' });
    }

    if (activeBookings.has(order.id)) {
      return res.status(409).json({
        success: false,
        code: 'IN_PROGRESS',
        message: 'A shipment operation is already running for this order.',
      });
    }
    activeBookings.add(order.id);
    lockedOrderId = order.id;

    const blocked = shipmentBlockReason(order);
    if (blocked && !String(order.payment_method || '').toLowerCase().includes('cod')) {
      return res.status(400).json({ success: false, message: blocked });
    }

    const shipStatus = String(order.shipment_status || '').toLowerCase();
    if (order.awb_number || order.awb || (order.shipment_id && shipStatus !== 'failed') || shipStatus === 'booked') {
      return res.status(409).json({
        success: false,
        code: 'ALREADY_BOOKED',
        message: `Shipment already exists (${order.awb_number || order.awb || order.shipment_id}).`,
      });
    }

    // Prevent the same AWB from being linked across different orders
    const { data: dupOrder, error: dupErr } = await supabase
      .from('orders')
      .select('id, order_number')
      .neq('id', order.id)
      .or(`awb_number.eq."${awb}",awb.eq."${awb}"`)
      .maybeSingle();

    if (dupErr) {
      return res.status(500).json({ success: false, message: `Failed to verify AWB uniqueness: ${dupErr.message}` });
    }
    if (dupOrder) {
      return res.status(409).json({
        success: false,
        code: 'DUPLICATE_AWB',
        message: `AWB "${awb}" is already assigned to order ${dupOrder.order_number || dupOrder.id}. Duplicate AWB linking is blocked.`,
      });
    }

    const linkedCourierName = courierName || order.selected_service_name || 'Manual Shiprath Dashboard';
    const nowIso = new Date().toISOString();
    const attempts = Array.isArray(order.shipment_attempts) ? [...order.shipment_attempts] : [];
    attempts.push({
      at: nowIso,
      service_name: linkedCourierName,
      manual_dashboard_link: true,
      awb_number: awb,
      shipment_id: shipmentId,
      ok: true,
      message: 'Linked manual shipment booked in Shiprath dashboard',
    });

    const { error: upErr } = await safeUpdateOrder(order.id, {
      awb_number: awb,
      awb,
      shipment_id: shipmentId,
      courier_name: linkedCourierName,
      booked_service_name: linkedCourierName,
      shipment_status: 'booked',
      order_status: 'shipped',
      status: 'Shipped',
      shipment_error: null,
      shipment_booked_at: nowIso,
      shipment_last_attempt_at: nowIso,
      shipment_booking_response: {
        ...(typeof order.shipment_booking_response === 'object' && order.shipment_booking_response !== null ? order.shipment_booking_response : {}),
        manual_dashboard_booking: true,
        awb_number: awb,
        shipment_id: shipmentId,
        courier_name: linkedCourierName,
        linked_at: nowIso,
        linked_by: req.user?.email || req.user?.id || 'admin',
      },
      shipment_attempts: attempts,
    });

    if (upErr) {
      return res.status(500).json({ success: false, message: `Failed to save manual shipment link: ${upErr.message}` });
    }

    return res.json({
      success: true,
      manualLinked: true,
      awb,
      shipment_id: shipmentId,
      courier_name: linkedCourierName,
      order_status: 'shipped',
      orderStatus: 'Shipped',
      status: 'Shipped',
      shipment_status: 'booked',
    });
  } catch (err) {
    console.error('[ADMIN LINK MANUAL SHIPMENT] Error:', err);
    return res.status(500).json({ success: false, message: err.message || 'Error linking manual shipment.' });
  } finally {
    if (lockedOrderId) activeBookings.delete(lockedOrderId);
  }
};

/**
 * POST /api/orders/admin/:id/book-shipment (also /retry-shipment and /api/shipping/book)
 * Admin "Create Shipment" — the ONLY way a Shiprath shipment is created (nothing books at checkout).
 * Body: {
 *   package?: { weightKg, length, width, height },
 *   selectedCourier?: { carrier_id, courier_id, product_id, service_name, service_provider, product_type_name, total_charges, zone_name, carrier_type, rate_price },
 *   rateQuoteId?: string,
 *   ratePackage?: { weightKg, length, width, height },
 *   force?: boolean,
 *   confirmNoExistingShipment?: boolean
 * }
 */
export const bookShipmentForOrder = async (req, res) => {
  let lockedOrderId = null;
  try {
    const orderId = req.params.id || req.body.orderId;
    const force = Boolean(req.body?.force);
    if (!orderId) {
      return res.status(400).json({ success: false, message: 'orderId is required.' });
    }

    // Optional manual package (admin used a different physical box): { weightKg, length, width, height }
    let packageOverride = null;
    if (req.body?.package) {
      const p = req.body.package;
      packageOverride = { weightKg: Number(p.weightKg), length: Number(p.length), width: Number(p.width), height: Number(p.height) };
      try {
        assertValidPackage({ totalWeightKg: packageOverride.weightKg, dimensions: packageOverride });
      } catch (e) {
        return res.status(400).json({ success: false, message: `Invalid manual package: ${e.message}` });
      }
    }

    const isUuid = /^[0-9a-fA-F-]{36}$/.test(orderId);
    let query = supabase.from('orders').select('*, order_items(*)');
    query = isUuid ? query.eq('id', orderId) : query.eq('order_number', orderId);

    const { data: order, error } = await query.maybeSingle();
    if (error || !order) {
      return res.status(404).json({ success: false, message: 'Order not found.' });
    }

    // Concurrency protection in the same Node process (DB claim provides atomic cross-instance locking)
    if (activeBookings.has(order.id)) {
      return res.status(409).json({
        success: false,
        code: 'IN_PROGRESS',
        message: 'A shipment creation request is already running for this order. Wait for it to complete before retrying.',
      });
    }
    activeBookings.add(order.id);
    lockedOrderId = order.id;

    const blocked = shipmentBlockReason(order);
    if (blocked) {
      return res.status(400).json({ success: false, code: 'NOT_ELIGIBLE', message: blocked });
    }

    const shipStatus = String(order.shipment_status || '').toLowerCase();

    // A previous attempt lost Shiprath's response or reported partial/remote-existing booking. Never re-book blindly.
    if (shipStatus === 'failed' && /^UNCERTAIN/i.test(order.shipment_error || '') && !req.body?.confirmNoExistingShipment) {
      return res.status(409).json({
        success: false,
        code: 'UNCERTAIN_PREVIOUS_ATTEMPT',
        uncertain: true,
        message: `The last attempt for ${order.order_number} had an uncertain or partial Shiprath result. Reconcile in the Shiprath dashboard first and confirm no shipment exists before retrying.`,
      });
    }

    if (order.awb_number || order.awb || (order.shipment_id && shipStatus !== 'failed') || shipStatus === 'booked') {
      if (['confirmed', 'processing', 'packed'].includes(String(order.order_status || '').toLowerCase())) {
        await safeUpdateOrder(order.id, { order_status: 'shipped', status: 'Shipped' });
      }
      return res.status(409).json({
        success: false,
        code: 'ALREADY_BOOKED',
        order_status: 'shipped',
        orderStatus: 'Shipped',
        status: 'Shipped',
        message: `Shipment already booked${order.awb_number ? ` (AWB ${order.awb_number})` : order.shipment_id ? ` (Shipment ID ${order.shipment_id})` : ''}. Not creating another one.`,
      });
    }

    if (shipStatus === 'creating' && !force) {
      return res.status(409).json({
        success: false,
        code: 'IN_PROGRESS',
        message: 'A booking for this order is in progress (or got stuck). Check the Shiprath panel first; retry with force only if no shipment exists there.',
      });
    }

    // Validate selected courier strictly against server-side quote & parcel fingerprint (never trust client IDs/charges alone)
    let selectedRateToBook = null;
    const rawCourierInput = req.body?.selectedCourier || req.body?.selectedRate || null;
    if (rawCourierInput) {
      const normalizedInput = normalizeShiprathRate(rawCourierInput);
      const invalidReason = rateInvalidReason(normalizedInput);
      if (invalidReason) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_COURIER_SELECTION',
          message: `Invalid courier selection (${invalidReason}). Refresh courier rates and select a valid courier.`,
        });
      }

      const rateQuoteId = String(req.body?.rateQuoteId || '').trim();
      if (!rateQuoteId) {
        return res.status(400).json({
          success: false,
          code: 'RATE_QUOTE_REQUIRED',
          message: 'A server-issued rate quote is required. Refresh courier rates before creating shipment.',
        });
      }

      // Determine the actual package dimensions being booked so stale rates cannot be used
      let bookingPkgSummary = packageOverride;
      if (!bookingPkgSummary) {
        try {
          const calcPkg = await calculatePackage(order.order_items || []);
          bookingPkgSummary = { weightKg: calcPkg.totalWeightKg, ...calcPkg.dimensions };
        } catch (pkgErr) {
          return res.status(400).json({ success: false, message: `Package calculation failed: ${pkgErr.message}` });
        }
      }
      const bookingPkgKey = buildPackageFingerprint(bookingPkgSummary);

      const cachedQuote = getAdminRateQuote(rateQuoteId);
      if (cachedQuote) {
        if (String(cachedQuote.orderId) !== String(order.id)) {
          return res.status(400).json({ success: false, code: 'RATE_QUOTE_MISMATCH', message: 'Rate quote belongs to a different order. Refresh courier rates.' });
        }
        if (cachedQuote.packageKey !== bookingPkgKey) {
          return res.status(409).json({
            success: false,
            code: 'RATES_STALE',
            message: 'Parcel weight or dimensions changed after courier rates were fetched. Refresh courier rates before creating shipment.',
          });
        }
        const matched = cachedQuote.rates.find((r) => isSameRate(r, normalizedInput));
        if (!matched) {
          return res.status(400).json({
            success: false,
            code: 'INVALID_COURIER_SELECTION',
            message: 'Selected courier does not match any option returned in the current rate quote. Refresh courier rates and choose again.',
          });
        }
        if (Math.abs(Number(matched.total_charges) - Number(normalizedInput.total_charges)) > 0.01) {
          return res.status(400).json({
            success: false,
            code: 'RATE_TAMPERED',
            message: 'Selected courier shipping charge does not match server quote. Refresh courier rates before creating shipment.',
          });
        }
        selectedRateToBook = normalizeShiprathRate(matched);
      } else {
        // Not in local RAM (expired, restart, or peer backend instance): verify HMAC token + re-fetch fresh server rates from Shiprath.
        if (req.body?.ratePackage && buildPackageFingerprint(req.body.ratePackage) !== bookingPkgKey) {
          return res.status(409).json({
            success: false,
            code: 'RATES_STALE',
            message: 'Parcel weight or dimensions changed after courier rates were fetched. Refresh courier rates before creating shipment.',
          });
        }

        const tokenCheck = verifyAdminQuoteToken(rateQuoteId, {
          orderId: order.id,
          pincode: order.pincode,
          packageKey: bookingPkgKey,
        });
        if (!tokenCheck.valid) {
          const isExpired = tokenCheck.reason === 'expired';
          return res.status(isExpired ? 409 : 400).json({
            success: false,
            code: isExpired ? 'RATE_QUOTE_EXPIRED' : 'INVALID_RATE_QUOTE',
            message: isExpired
              ? 'Courier rate quote has expired. Refresh courier rates before creating shipment.'
              : 'Invalid or mismatched courier rate quote. Refresh courier rates before creating shipment.',
          });
        }

        let liveResult;
        try {
          liveResult = await fetchLiveShiprathRate({
            pincode: order.pincode,
            pkg: { totalWeightKg: bookingPkgSummary.weightKg, dimensions: bookingPkgSummary },
            declaredValue: Number(order.grand_total || order.subtotal || 200),
            filterPreferred: false,
            allowEmpty: true,
          });
        } catch (rateErr) {
          return res.status(502).json({
            success: false,
            code: 'RATE_REVERIFY_FAILED',
            message: `Could not re-verify courier rate with Shiprath: ${rateErr.message}`,
          });
        }

        const liveMatched = (liveResult.allRates || liveResult.rateList || []).find((r) => isSameRate(r, normalizedInput));
        if (!liveMatched || Math.abs(Number(liveMatched.total_charges) - Number(normalizedInput.total_charges)) > 0.01) {
          return res.status(409).json({
            success: false,
            code: 'RATE_QUOTE_EXPIRED',
            message: 'Selected courier rate is no longer available or its pricing changed on Shiprath. Refresh courier rates.',
          });
        }
        selectedRateToBook = normalizeShiprathRate(liveMatched);
      }
    }

    const fromStatuses = force
      ? ['creating', ...SHIPMENT_CREATABLE.filter((s) => s !== '')]
      : SHIPMENT_CREATABLE.filter((s) => s !== '');
    const { claimed, error: claimErr } = await claimOrderForBooking(order.id, fromStatuses, {
      expectedLastAttemptAt: force ? (order.shipment_last_attempt_at || null) : null,
    });
    if (claimErr) {
      return res.status(500).json({ success: false, message: `Could not lock order for booking: ${claimErr.message}` });
    }
    if (!claimed) {
      return res.status(409).json({ success: false, code: 'STATE_CHANGED', message: 'Shipment state changed while retrying. Refresh and check again.' });
    }

    // Re-read after taking the lock: verify order was neither cancelled nor unpaid concurrently
    const [{ data: lockedOrder }, { data: cancellationRow }] = await Promise.all([
      supabase.from('orders').select('order_status, payment_status, awb_number, awb, shipment_id').eq('id', order.id).maybeSingle(),
      supabase.from('order_cancellations').select('id').eq('order_id', order.id).maybeSingle(),
    ]);
    if (cancellationRow || String(lockedOrder?.order_status || '').toLowerCase() === 'cancelled') {
      await safeUpdateOrder(order.id, { order_status: 'cancelled' });
      await safeUpdateOrder(order.id, { shipment_status: 'cancelled' });
      return res.status(400).json({ success: false, code: 'NOT_ELIGIBLE', message: 'This order was cancelled — no shipment was created.' });
    }
    if (String(lockedOrder?.payment_status || '').toLowerCase() !== 'paid') {
      await safeUpdateOrder(order.id, { shipment_status: shipStatus || 'pending' });
      return res.status(400).json({ success: false, code: 'NOT_ELIGIBLE', message: 'Order payment status is no longer paid — shipment cancelled.' });
    }

    console.log(`[ADMIN CREATE SHIPMENT] ${order.order_number} by ${req.user?.email || req.user?.id || 'admin'} (previous status: ${shipStatus || 'none'}${force ? ', forced' : ''}${packageOverride ? ', manual package' : ''}${selectedRateToBook ? `, courier: ${selectedRateToBook.service_name}` : ''})`);
    const result = await bookShiprathShipment(order, {
      packageOverride,
      selectedRate: selectedRateToBook,
      disableAutoFallback: Boolean(selectedRateToBook),
    });

    if (!result || result.error) {
      const realError = result?.rawError || result?.error || 'Shiprath booking failed.';
      console.error(`[ADMIN CREATE SHIPMENT] ${order.order_number} -> FAILED: ${realError}`);
      return res.status(400).json({
        success: false,
        message: realError,
        rawError: realError,
        courierFailures: result?.courierFailures || [],
        uncertain: Boolean(result?.uncertain),
        partialShipment: Boolean(result?.partialShipment),
        partialShipmentId: result?.partialShipmentId || null,
        partialAwb: result?.partialAwb || null,
        errorCategory: result?.errorCategory || 'BOOKING_REJECTED',
      });
    }

    // Trigger WhatsApp order_shipped notification (non-blocking)
    triggerOrderNotificationAsync({
      order: { ...order, awb_number: result.awb, awb: result.awb },
      eventType: 'order_shipped',
      extraData: {
        courierName: result.courier_name,
        awb: result.awb,
        trackingUrl: result.tracking_url,
      },
    });

    return res.json({
      success: true,
      ...result,
      order_status: 'shipped',
      orderStatus: 'Shipped',
      status: 'Shipped',
      raw: undefined,
    });
  } catch (error) {
    console.error('[SHIPRATH RETRY ROUTE] Exception:', error.message);
    return res.status(500).json({ success: false, message: 'Error booking shipment.', error: error.message });
  } finally {
    if (lockedOrderId) activeBookings.delete(lockedOrderId);
  }
};


/**
 * GET /api/shipping/track/:awb (and /api/shiprat/track/:awb)
 * Live shipment tracking by AWB
 */
export const trackShipment = async (req, res) => {
  try {
    const { awb } = req.params;
    if (!awb) {
      return res.status(400).json({ success: false, message: 'AWB number is required.' });
    }

    const response = await fetch(`${SHIPRATH_BASE_URL}/shipment/shipment_tracking`, {
      method: 'POST',
      headers: getShiprathHeaders(),
      body: JSON.stringify({ awb_number: awb, awb }),
    });

    const data = await response.json();
    if (!response.ok || !data?.status) {
      return res.status(502).json({ success: false, message: data?.message || 'Shiprath returned no tracking data.', tracking: data });
    }

    // Auto-advance matching order in DB if courier has moved forward
    try {
      const highestMapped = findHighestTrackingStatus(data);
      if (highestMapped) {
        const { data: order } = await supabase
          .from('orders')
          .select('id, order_number, order_status, shipment_status')
          .or(`awb_number.eq.${awb},awb.eq.${awb}`)
          .maybeSingle();

        if (order && String(order.order_status || '').toLowerCase() !== 'cancelled') {
          const currentProgressIdx = SHIPMENT_PROGRESS.indexOf(String(order.shipment_status || 'booked').toLowerCase());
          const newProgressIdx = SHIPMENT_PROGRESS.indexOf(highestMapped);
          if (newProgressIdx > currentProgressIdx) {
            const newOrderStatus = highestMapped === 'delivered' ? 'delivered'
              : highestMapped === 'out_for_delivery' ? 'out_for_delivery'
              : 'shipped';
            await safeUpdateOrder(order.id, {
              shipment_status: highestMapped,
              order_status: newOrderStatus,
              shipment_tracking_updated_at: new Date().toISOString(),
            });
            console.log(`[ADMIN TRACK AUTO-SYNC] Order ${order.order_number} (${awb}) updated to ${newOrderStatus} (${highestMapped})`);
          }
        }
      }
    } catch (e) {
      console.warn('[ADMIN TRACK AUTO-SYNC] Notice:', e.message);
    }

    return res.json({ success: true, tracking: data });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Error tracking shipment.', error: error.message });
  }
};

/** Can this request's user see this order? (owner by id/email/phone, or admin) */
export function canAccessOrder(user, order) {
  if (!user || !order) return false;
  if (user.role === 'admin') return true;

  const uid = user.id || user._id;
  const orderUid = order.user_id || order.userId || order.user?.id || order.user?._id;
  if (uid && orderUid && String(orderUid) === String(uid)) return true;

  const userEmail = String(user.email || '').toLowerCase().trim();
  const orderEmail = String(order.customer_email || order.customerEmail || order.email || order.user?.email || '').toLowerCase().trim();
  if (userEmail && orderEmail && userEmail === orderEmail) return true;

  const digits = (v) => String(v || '').replace(/\D/g, '').slice(-10);
  const userPhone = digits(user.phone || user.mobile);
  const orderPhone = digits(order.customer_phone || order.customerPhone || order.phone || order.user?.phone);
  if (userPhone && orderPhone && userPhone.length === 10 && userPhone === orderPhone) return true;

  return false;
}

// Shipment progress, in order. Tracking may only move an order forward along this list.
export const SHIPMENT_PROGRESS = ['pending', 'creating', 'failed', 'booked', 'picked_up', 'in_transit', 'out_for_delivery', 'delivered'];

export function extractTrackingEvents(trackData) {
  const d = trackData?.data && typeof trackData.data === 'object' && !Array.isArray(trackData.data) ? trackData.data : trackData;
  const list = d?.shipment_track || d?.scans || d?.tracking_data || trackData?.shipment_track || [];
  return Array.isArray(list) ? list : [];
}

/** Map carrier status text to MILASTY shipment_status. Returns null when unrecognised. */
export function mapTrackingStatus(text) {
  if (!text) return null;
  const s = String(text).toLowerCase().trim();
  if (!s) return null;

  // RTO (Return to Origin) is handled manually by admin
  if (/\brto\b|return(ed)?[\s_-]*to[\s_-]*origin/i.test(s)) return null;

  // Delivered: must be delivered, but NOT failed/undelivered/rescheduled
  if (/(?:^|[_\s-])(?:delivered|dlvd|successful(?:ly)?[\s_-]*delivered|delivery[\s_-]*done|completed[\s_-]*delivery)(?:$|[_\s-])/i.test(s) ||
      (/\bdelivered\b/i.test(s) && !/undelivered|not[\s_-]*delivered|failed[\s_-]*delivery|attempted/i.test(s))) {
    return 'delivered';
  }

  // Out for Delivery
  if (/out[\s_-]*for[\s_-]*delivery|\bofd\b|out[\s_-]*to[\s_-]*delivery|delivery[\s_-]*out|outfordelivery/i.test(s)) {
    return 'out_for_delivery';
  }

  // In Transit
  if (/in[\s_-]*transit|intransit|dispatched|shipped|reached|arrived|connected|bagged|\bhub\b|departed|in[\s_-]*network|forwarded|transhipment/i.test(s)) {
    return 'in_transit';
  }

  // Picked Up
  if (/picked[\s_-]*up|pickup[\s_-]*(?:done|complete|successful|scheduled)|collected/i.test(s)) {
    return 'picked_up';
  }

  // Booked / Created
  if (/booked|manifested|created|soft[\s_-]*data|shipment[\s_-]*created/i.test(s)) {
    return 'booked';
  }

  return null;
}

/**
 * Scan all top-level status strings AND all nested scan events to find the highest milestone reached.
 */
export function findHighestTrackingStatus(trackData) {
  if (!trackData) return null;
  const d = trackData?.data && typeof trackData.data === 'object' && !Array.isArray(trackData.data) ? trackData.data : trackData;
  const events = extractTrackingEvents(trackData);

  const candidateTexts = [
    d?.current_status,
    d?.current_status_name,
    d?.shipment_status,
    d?.status_name,
    d?.status_text,
    typeof d?.status === 'string' ? d.status : null,
    d?.latest_status,
    d?.tracking_status,
    d?.delivery_status,
  ];

  for (const e of events) {
    if (e && typeof e === 'object') {
      candidateTexts.push(e.status, e.activity, e.remark, e.scan_type, e.status_name, e.status_text);
    } else if (typeof e === 'string') {
      candidateTexts.push(e);
    }
  }

  let highestStatus = null;
  let highestIndex = -1;

  for (const text of candidateTexts) {
    if (typeof text !== 'string' || !text.trim()) continue;
    const mapped = mapTrackingStatus(text);
    if (!mapped) continue;
    const idx = SHIPMENT_PROGRESS.indexOf(mapped);
    if (idx > highestIndex) {
      highestIndex = idx;
      highestStatus = mapped;
    }
  }

  return highestStatus;
}

/**
 * Live sync tracking status for a single order from Shiprath.
 * Transitions order_status to 'out_for_delivery' or 'delivered' if courier tracking advanced.
 */
export async function syncSingleOrderTracking(orderOrId) {
  try {
    let order = null;
    if (typeof orderOrId === 'object' && orderOrId !== null) {
      order = orderOrId;
    } else if (typeof orderOrId === 'string') {
      const isUuid = /^[0-9a-fA-F-]{36}$/.test(orderOrId);
      let q = supabase.from('orders').select('*');
      q = isUuid ? q.eq('id', orderOrId) : q.eq('order_number', orderOrId);
      const { data, error } = await q.maybeSingle();
      if (error || !data) return { success: false, message: 'Order not found' };
      order = data;
    }

    if (!order) return { success: false, message: 'Invalid order' };

    const currentOrderStatus = String(order.order_status || '').toLowerCase();
    if (currentOrderStatus === 'cancelled') {
      return { success: false, message: 'Order is cancelled' };
    }

    const awb = order.awb_number || order.awb || null;
    if (!awb) {
      return { success: false, message: 'Order has no AWB' };
    }

    let headers;
    try {
      headers = getShiprathHeaders();
    } catch (e) {
      return { success: false, message: 'Shiprath credentials not configured' };
    }

    const trackRes = await fetch(`${SHIPRATH_BASE_URL}/shipment/shipment_tracking`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ awb_number: awb, awb }),
      signal: AbortSignal.timeout(15000),
    });

    const trackData = await trackRes.json();
    if (!trackData?.status && !trackData?.success && !Array.isArray(trackData?.data?.shipment_track) && !trackData?.data) {
      return { success: false, message: trackData?.message || 'No tracking info from carrier' };
    }

    const currentShipmentStatus = String(order.shipment_status || 'booked').toLowerCase();
    const highestMapped = findHighestTrackingStatus(trackData);

    if (!highestMapped) {
      return { success: true, updated: false, orderStatus: currentOrderStatus, shipmentStatus: currentShipmentStatus };
    }

    const currentProgressIdx = SHIPMENT_PROGRESS.indexOf(currentShipmentStatus);
    const newProgressIdx = SHIPMENT_PROGRESS.indexOf(highestMapped);
    const isForward = newProgressIdx > currentProgressIdx;

    if (isForward && currentOrderStatus !== 'cancelled') {
      let newOrderStatus = currentOrderStatus;
      if (highestMapped === 'delivered') {
        newOrderStatus = 'delivered';
      } else if (highestMapped === 'out_for_delivery') {
        newOrderStatus = 'out_for_delivery';
      } else if (['in_transit', 'picked_up'].includes(highestMapped)) {
        if (!['shipped', 'out_for_delivery', 'delivered'].includes(currentOrderStatus)) {
          newOrderStatus = 'shipped';
        }
      }

      const updates = {
        shipment_status: highestMapped,
        order_status: newOrderStatus,
        shipment_tracking_updated_at: new Date().toISOString(),
      };

      const { error: upErr } = await safeUpdateOrder(order.id, updates);
      if (!upErr) {
        console.log(`[AUTO-TRACK SYNC] ✅ Order ${order.order_number} (${awb}) automatically updated: ` +
          `order_status: ${currentOrderStatus} -> ${newOrderStatus}, shipment_status: ${currentShipmentStatus} -> ${highestMapped}`);
        order.shipment_status = highestMapped;
        order.order_status = newOrderStatus;
        order.shipment_tracking_updated_at = updates.shipment_tracking_updated_at;

        // Trigger WhatsApp notifications for out_for_delivery and delivered (non-blocking, idempotent)
        if (highestMapped === 'out_for_delivery') {
          triggerOrderNotificationAsync({
            order,
            eventType: 'order_out_for_delivery',
            extraData: { awb },
          });
        } else if (highestMapped === 'delivered') {
          triggerOrderNotificationAsync({
            order,
            eventType: 'order_delivered',
            extraData: { awb },
          });
        }

        return {
          success: true,
          updated: true,
          orderStatus: newOrderStatus,
          shipmentStatus: highestMapped,
        };
      } else {
        console.warn(`[AUTO-TRACK SYNC] Failed to update DB for order ${order.order_number}:`, upErr.message);
      }
    }

    return {
      success: true,
      updated: false,
      orderStatus: currentOrderStatus,
      shipmentStatus: currentShipmentStatus,
    };
  } catch (err) {
    console.warn(`[AUTO-TRACK SYNC] Error syncing tracking for order:`, err?.message);
    return { success: false, message: err?.message };
  }
}

/**
 * Periodic background sweeper:
 * Finds all active shipped orders (shipped, out_for_delivery, packed with an AWB)
 * and automatically updates their status to 'out_for_delivery' or 'delivered'
 * as the courier progresses.
 */
export async function sweepShippedOrders() {
  try {
    const { data: activeOrders, error } = await supabase
      .from('orders')
      .select('id, order_number, order_status, shipment_status, awb_number, created_at, shipment_tracking_updated_at')
      .in('order_status', ['shipped', 'Shipped', 'out_for_delivery', 'Out for Delivery', 'packed', 'Packed'])
      .not('awb_number', 'is', null)
      .neq('order_status', 'cancelled')
      .neq('order_status', 'delivered')
      .limit(30);

    if (error || !activeOrders || activeOrders.length === 0) {
      return;
    }

    const fiveMinutesAgo = Date.now() - 5 * 60 * 1000;
    const ordersToSync = activeOrders.filter((o) => {
      if (!o.awb_number) return false;
      const lastChecked = o.shipment_tracking_updated_at ? new Date(o.shipment_tracking_updated_at).getTime() : 0;
      return !lastChecked || lastChecked < fiveMinutesAgo;
    });

    if (ordersToSync.length === 0) return;

    console.log(`[SHIPMENT SWEEPER] Checking tracking for ${ordersToSync.length} active shipped order(s)...`);

    for (const order of ordersToSync) {
      await syncSingleOrderTracking(order);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  } catch (err) {
    console.warn('[SHIPMENT SWEEPER] Error in background shipment sweep:', err?.message);
  }
}

/**
 * POST /api/shipping/webhook (and /api/shiprat/webhook)
 * Public webhook receiver for real-time tracking updates pushed by Shiprath or courier partners.
 * Immediately transitions order_status to 'out_for_delivery' or 'delivered'.
 */
export async function handleShipmentWebhook(req, res) {
  try {
    const payload = req.body || {};
    console.log('[SHIPMENT WEBHOOK RECEIVED]', JSON.stringify(payload).slice(0, 500));

    const awb = payload.awb || payload.awb_number || payload.data?.awb || payload.data?.awb_number || payload.waybill;
    const orderNumber = payload.order_id || payload.order_number || payload.data?.order_id || payload.data?.order_number;

    if (!awb && !orderNumber) {
      return res.status(200).json({ success: true, message: 'Webhook received (no AWB/order identified).' });
    }

    let query = supabase.from('orders').select('*');
    if (awb) {
      query = query.eq('awb_number', String(awb).trim());
    } else {
      query = query.eq('order_number', String(orderNumber).trim());
    }

    const { data: order, error } = await query.maybeSingle();
    if (error || !order) {
      return res.status(200).json({ success: true, message: 'Order not matched in MILASTY system.' });
    }

    const mapped = findHighestTrackingStatus(payload);

    if (mapped) {
      const currentShipmentStatus = String(order.shipment_status || 'booked').toLowerCase();
      const currentOrderStatus = String(order.order_status || '').toLowerCase();
      const currentIdx = SHIPMENT_PROGRESS.indexOf(currentShipmentStatus);
      const newIdx = SHIPMENT_PROGRESS.indexOf(mapped);

      if (newIdx > currentIdx && currentOrderStatus !== 'cancelled') {
        const newOrderStatus = mapped === 'delivered' ? 'delivered'
          : mapped === 'out_for_delivery' ? 'out_for_delivery'
          : 'shipped';

        const updates = {
          shipment_status: mapped,
          order_status: newOrderStatus,
          shipment_tracking_updated_at: new Date().toISOString(),
        };

        await safeUpdateOrder(order.id, updates);
        console.log(`[SHIPMENT WEBHOOK] ✅ Order ${order.order_number} automatically updated to ${newOrderStatus} (${mapped})`);
        return res.json({ success: true, updated: true, newStatus: newOrderStatus });
      }
    }

    await syncSingleOrderTracking(order);

    return res.status(200).json({ success: true, message: 'Webhook processed successfully' });
  } catch (err) {
    console.error('[SHIPMENT WEBHOOK ERROR]', err);
    return res.status(200).json({ success: true, message: 'Webhook acknowledged with error' });
  }
}

/**
 * GET /api/shipping/order/:orderId/tracking (and /api/shiprat/order/:orderId/tracking)
 * Customer order tracking. Updates shipment_status from live Shiprath tracking.
 * The response is customer-safe: no courier names, carrier IDs or Shiprath links.
 */
export const trackOrderShipment = async (req, res) => {
  try {
    const { orderId } = req.params;

    const isUuid = /^[0-9a-fA-F-]{36}$/.test(orderId);
    let query = supabase.from('orders').select('*');
    query = isUuid ? query.eq('id', orderId) : query.eq('order_number', orderId);

    const { data: order, error } = await query.maybeSingle();
    if (error || !order || !canAccessOrder(req.user, order)) {
      return res.status(404).json({ success: false, message: 'Order not found.' });
    }

    const awb = order.awb_number || order.awb || null;
    let shipmentStatus = String(order.shipment_status || (awb ? 'booked' : 'pending')).toLowerCase();
    let orderStatus = order.order_status;

    let events = [];
    let estimatedDelivery = null;
    let trackingLive = false; // true only when Shiprath actually answered with tracking data

    if (awb) {
      try {
        const trackRes = await fetch(`${SHIPRATH_BASE_URL}/shipment/shipment_tracking`, {
          method: 'POST',
          headers: getShiprathHeaders(),
          body: JSON.stringify({ awb_number: awb, awb }),
          signal: AbortSignal.timeout(20000),
        });
        const trackData = await trackRes.json();
        if (!trackData?.status) {
          console.warn(`[SHIPRATH TRACK] ${order.order_number} → HTTP ${trackRes.status}: ${trackData?.message || 'no tracking data'}`);
        }

        if (trackData?.status) {
          trackingLive = true;
          const d = trackData.data && typeof trackData.data === 'object' && !Array.isArray(trackData.data) ? trackData.data : trackData;
          estimatedDelivery = d.estimated_delivery || d.edd || null;
          events = extractTrackingEvents(trackData).slice(0, 20).map((e) => ({
            activity: e.activity || e.status || e.remark || e.scan_type || null,
            location: e.location || e.city || null,
            date: e.date || e.datetime || e.scan_date || e.updated_at || null,
          }));

          const mapped = findHighestTrackingStatus(trackData);
          const isForward = mapped && SHIPMENT_PROGRESS.indexOf(mapped) > SHIPMENT_PROGRESS.indexOf(shipmentStatus);

          if (isForward && String(order.order_status || '').toLowerCase() !== 'cancelled') {
            const newOrderStatus = mapped === 'delivered' ? 'delivered'
              : mapped === 'out_for_delivery' ? 'out_for_delivery'
              : 'shipped';
            const { error: upErr } = await safeUpdateOrder(order.id, {
              shipment_status: mapped,
              order_status: newOrderStatus,
              shipment_tracking_updated_at: new Date().toISOString(),
            });
            if (!upErr) {
              console.log(`[SHIPRATH TRACK] ${order.order_number} → ${shipmentStatus} → ${mapped}`);
              shipmentStatus = mapped;
              orderStatus = newOrderStatus;
            }
          }
        }
      } catch (trackErr) {
        console.warn(`[SHIPRATH TRACK] ${order.order_number} → tracking fetch failed:`, trackErr.message);
      }
    }

    const done = (step) => SHIPMENT_PROGRESS.indexOf(shipmentStatus) >= SHIPMENT_PROGRESS.indexOf(step);
    const timeline = [
      { step: 'Order Confirmed', completed: true, timestamp: order.created_at },
      { step: 'Shipment Created', completed: Boolean(awb) || done('booked') },
      { step: 'Picked Up', completed: done('picked_up') },
      { step: 'In Transit', completed: done('in_transit') },
      { step: 'Out for Delivery', completed: done('out_for_delivery') },
      { step: 'Delivered', completed: done('delivered') },
    ];

    return res.json({
      success: true,
      awb,
      courier_name: order.courier_name || 'Shiprath Delivery Partner',
      shipment_status: customerShipmentStatus(shipmentStatus),
      order_status: orderStatus,
      message: awb ? null : 'Order confirmed. Your shipment is being prepared.',
      tracking_live: trackingLive,
      timeline,
      tracking: awb ? { estimated_delivery: estimatedDelivery, shipment_track: events } : null,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Error fetching order tracking.' });
  }
};

/** What a customer sees for shipment_status — internal failures read as "processing". */
export function customerShipmentStatus(status) {
  const s = String(status || '').toLowerCase();
  if (['pending', 'not_created', 'creating', 'failed', ''].includes(s)) return 'processing';
  return s;
}

// Order cancellation (policy, refund tracking, Shiprath shipment_cancel) lives in cancellationController.js

/**
 * GET /api/shipping/diagnose-credentials  (PUBLIC — NO AUTH)
 * Safe Shiprath credential diagnostic endpoint.
 * Does NOT expose secret values. Does NOT create any shipment.
 * Reports env var presence, character length, whitespace detection, and live API response.
 */
export const diagnoseCredentials = async (req, res) => {
  const rawSecret = process.env.SHIPRATH_SECRET_KEY;
  const rawCustomer = process.env.SHIPRATH_CUSTOMER_ID;

  const secretPresent = Boolean(rawSecret);
  const customerPresent = Boolean(rawCustomer);

  // Trim whitespace/newlines
  const trimmedSecret = (rawSecret || '').trim();
  const trimmedCustomer = (rawCustomer || '').trim();

  const secretHasWhitespace = secretPresent && (rawSecret !== trimmedSecret);
  const customerHasWhitespace = customerPresent && (rawCustomer !== trimmedCustomer);

  const report = {
    environment: process.env.NODE_ENV || 'unknown',
    envVars: {
      SHIPRATH_SECRET_KEY: {
        present: secretPresent,
        length: trimmedSecret.length,
        hasWhitespace: secretHasWhitespace,
        firstChar: trimmedSecret.length > 0 ? trimmedSecret[0] : null,
        lastChar: trimmedSecret.length > 0 ? trimmedSecret[trimmedSecret.length - 1] : null,
      },
      SHIPRATH_CUSTOMER_ID: {
        present: customerPresent,
        length: trimmedCustomer.length,
        hasWhitespace: customerHasWhitespace,
        value: trimmedCustomer, // customer ID is not a secret — safe to expose for verification
      },
    },
    headers: {
      willSend: {
        'Content-Type': 'application/json',
        secretkey: secretPresent ? `[REDACTED — length ${trimmedSecret.length}]` : '[MISSING]',
        customerid: customerPresent ? trimmedCustomer : '[MISSING]',
      },
    },
  };

  if (!secretPresent || !customerPresent) {
    return res.json({
      ...report,
      apiTest: null,
      conclusion: 'FAIL — One or both env vars missing. Set SHIPRATH_SECRET_KEY and SHIPRATH_CUSTOMER_ID in Railway Variables.',
    });
  }

  // Make the live Shiprath rate API call using TRIMMED values and full parameter set
  let apiTest = null;
  try {
    const pingRes = await fetch(`${SHIPRATH_BASE_URL}/shipment/shipment_rate_time`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        secretkey: trimmedSecret,
        customerid: trimmedCustomer,
      },
      body: JSON.stringify({
        from_postal_code: WAREHOUSE_PINCODE,
        from_country_code: 'IN',
        to_postal_code: '110001',
        to_country_code: 'IN',
        weight: 1,
        length: 10,
        height: 10,
        width: 10,
        parcel_type: 'Parcel',
        mode: 'Domestic',
        payment_mode: 'prepaid',
        cod_amount: 0,
      }),

    });

    const pingData = await pingRes.json();
    const isConnected = pingRes.ok && (pingData.status === true || (pingData.rate_list && pingData.rate_list.length > 0));

    apiTest = {
      httpStatus: pingRes.status,
      shiprathStatus: pingData.status,
      shiprathMessage: pingData.message || null,
      rateCount: Array.isArray(pingData.rate_list) ? pingData.rate_list.length : (Array.isArray(pingData.data) ? pingData.data.length : 0),
      rawResponse: pingData,
      connected: isConnected,
    };

    const conclusion = isConnected
      ? 'SUCCESS — Shiprath API connected. Credentials are valid and working correctly.'
      : `FAIL — Shiprath returned: "${pingData.message || 'unknown error'}". HTTP ${pingRes.status}.`;

    return res.json({ ...report, apiTest, conclusion });

  } catch (err) {
    apiTest = { error: err.message };
    return res.json({
      ...report,
      apiTest,
      conclusion: `FAIL — Network error calling Shiprath API: ${err.message}`,
    });
  }

};

// ─── Post-Shipment Fulfillment: Pickup & Shipping Slip Management ─────────────

const activePickups = new Set();
const activeLabelGenerations = new Set();
const activeResets = new Set();

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

/**
 * Format pickup date strictly to Shiprath's official B2C Postman format: "D Month YYYY" (e.g. "5 January 2026").
 * @param {Date|string} [dateInput]
 * @returns {string}
 */
export function formatShiprathPickupDate(dateInput) {
  if (typeof dateInput === 'string' && dateInput.trim()) {
    const trimmed = dateInput.trim();
    // Already in "D Month YYYY" or "DD Month YYYY" (e.g. "5 January 2026")
    if (/^\d{1,2}\s+[A-Za-z]+\s+\d{4}$/.test(trimmed)) {
      return trimmed;
    }
    // "YYYY-MM-DD"
    const ymMatch = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (ymMatch) {
      const year = ymMatch[1];
      const monthIdx = parseInt(ymMatch[2], 10) - 1;
      const day = parseInt(ymMatch[3], 10);
      if (monthIdx >= 0 && monthIdx < 12) {
        return `${day} ${MONTH_NAMES[monthIdx]} ${year}`;
      }
    }
    // "DD-MM-YYYY"
    const dmMatch = trimmed.match(/^(\d{1,2})-(\d{1,2})-(\d{4})/);
    if (dmMatch) {
      const day = parseInt(dmMatch[1], 10);
      const monthIdx = parseInt(dmMatch[2], 10) - 1;
      const year = dmMatch[3];
      if (monthIdx >= 0 && monthIdx < 12) {
        return `${day} ${MONTH_NAMES[monthIdx]} ${year}`;
      }
    }
  }

  // Fallback to today
  const now = dateInput ? new Date(dateInput) : new Date();
  const validDate = isNaN(now.getTime()) ? new Date() : now;
  const day = validDate.getDate(); // 1-31 without leading zero
  const month = MONTH_NAMES[validDate.getMonth()];
  const year = validDate.getFullYear();
  return `${day} ${month} ${year}`;
}

/**
 * Format pickup time strictly to Shiprath's official B2C Postman format: "H:mm" (e.g. "9:00" or "14:00").
 * @param {string} [timeInput]
 * @returns {string}
 */
export function formatShiprathPickupTime(timeInput) {
  const defaultTime = (process.env.SHIPRATH_DEFAULT_PICKUP_TIME || '14:00').trim();
  const raw = (typeof timeInput === 'string' && timeInput.trim()) ? timeInput.trim() : defaultTime;
  
  // Strip leading zero from hour if present (e.g. "09:00" -> "9:00", "14:00" -> "14:00")
  const match = raw.match(/^0?(\d{1,2}):(\d{2})/);
  if (match) {
    const hour = parseInt(match[1], 10);
    const minute = match[2];
    return `${hour}:${minute}`;
  }
  return raw;
}

/**
 * Call Shiprath API to request courier pickup for an existing booked shipment.
 * Uses strictly the verified endpoint (SHIPRATH_PICKUP_ENDPOINT || '/shipment/create_pickup_request_api').
 * Exact 3-field body: { address_id: "1777118843112", date: "<D Month YYYY>", time: "<H:mm>" }.
 * Zero fallback endpoints: if 404 or any rejection occurs, records the exact response and stops.
 */
export async function requestShiprathPickup({ order, awb, shipmentId, scheduledDate, scheduledTime }) {
  const secretKey = (process.env.SHIPRATH_SECRET_KEY || '').trim();
  const customerId = (process.env.SHIPRATH_CUSTOMER_ID || '').trim();

  if (!secretKey || !customerId) {
    throw new Error('Shiprath credentials missing from server environment variables.');
  }

  const formattedDate = formatShiprathPickupDate(scheduledDate);
  const formattedTime = formatShiprathPickupTime(scheduledTime);
  const payload = {
    address_id: WAREHOUSE_ADDRESS_ID,
    date: formattedDate,
    time: formattedTime,
  };

  const endpoint = (process.env.SHIPRATH_PICKUP_ENDPOINT || '').trim() || '/shipment/create_pickup_request_api';
  console.log(`[SHIPRATH PICKUP] ${order.order_number} (AWB: ${awb}) → POST ${endpoint} payload:`, JSON.stringify(payload));

  try {
    const res = await fetch(`${SHIPRATH_BASE_URL}${endpoint}`, {
      method: 'POST',
      headers: getShiprathHeaders(),
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(20000),
    });

    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { data = { raw: text }; }

    console.log(`[SHIPRATH PICKUP RESPONSE] ${order.order_number} ${endpoint} → HTTP ${res.status}:`, JSON.stringify(data));

    // Handle 404 directly without any fallback request
    if (res.status === 404) {
      const notFoundMsg = data?.message || data?.error || `Shiprath pickup endpoint not found (${endpoint} returned HTTP 404)`;
      return {
        success: false,
        error: notFoundMsg,
        data,
        httpStatus: 404,
      };
    }

    const isSuccess = data?.status === true ||
      /^(true|success|1)$/i.test(String(data?.status)) ||
      (res.ok && Boolean(data?.pickup_id || data?.pickup_request_id || data?.token));

    if (isSuccess) {
      return {
        success: true,
        data,
        pickup_request_id: data.pickup_request_id || data.pickup_id || data.request_id || data.data?.pickup_id || data.data?.request_id || data.id || `PKP-${order.order_number}`,
        pickup_scheduled_date: data.pickup_date || data.scheduled_date || data.date || formattedDate,
        pickup_confirmation_ref: data.confirmation_number || data.confirmation_ref || data.reference || data.token || awb,
        label_url: data.label || data.label_url || data.print_label || data.shipping_label || data.data?.label || null,
      };
    }

    const rawError = data?.message || data?.error || `Shiprath pickup request rejected (HTTP ${res.status})`;

    // Handle case where courier/Shiprath indicates pickup is already requested/scheduled
    if (/already\s+(scheduled|booked|created|requested)/i.test(rawError)) {
      return {
        success: true,
        alreadyScheduled: true,
        data,
        pickup_request_id: data?.pickup_request_id || data?.pickup_id || `PKP-${order.order_number}`,
        pickup_scheduled_date: data?.date || data?.pickup_date || formattedDate,
        pickup_confirmation_ref: awb,
        label_url: data?.label || data?.label_url || null,
      };
    }

    return {
      success: false,
      error: rawError,
      data,
      httpStatus: res.status,
    };
  } catch (err) {
    const connError = `Shiprath pickup connection error: ${err.message}`;
    console.error(`[SHIPRATH PICKUP] Connection exception on ${endpoint}:`, err.message);
    return {
      success: false,
      error: connError,
      data: null,
    };
  }
}

/**
 * Automatically resolve or fetch the official Shiprath shipping label / slip.
 * Priority:
 * 1. Label returned directly in pickup response.
 * 2. Label already stored on the order (shipping_label_url).
 * 3. Original label returned during shipment creation (order.shipment_booking_response.label).
 * 4. Shiprath label generation API fallback.
 */
export async function resolveShiprathLabel({ order, awb, shipmentId, pickupResult }) {
  // 1. Direct from pickup response
  if (pickupResult?.label_url && typeof pickupResult.label_url === 'string' && pickupResult.label_url.startsWith('http')) {
    return { success: true, label_url: pickupResult.label_url, source: 'pickup_response' };
  }

  // 2. Existing shipping_label_url on the order
  if (order.shipping_label_url && typeof order.shipping_label_url === 'string' && order.shipping_label_url.startsWith('http')) {
    return { success: true, label_url: order.shipping_label_url, source: 'shipping_label_url' };
  }

  // 3. Retrieved from initial shipment booking response (Shiprath stores "label": "https://app.shiprath.com/print_label/<id>")
  const bookingResp = order.shipment_booking_response;
  const existingSlip = bookingResp?.label || bookingResp?.data?.label || bookingResp?.label_url || bookingResp?.data?.label_url;
  if (existingSlip && typeof existingSlip === 'string' && existingSlip.startsWith('http')) {
    return { success: true, label_url: existingSlip, source: 'shipment_booking_response' };
  }

  // 4. Call official Shiprath shipping label API
  const secretKey = (process.env.SHIPRATH_SECRET_KEY || '').trim();
  const customerId = (process.env.SHIPRATH_CUSTOMER_ID || '').trim();
  if (secretKey && customerId && (awb || shipmentId)) {
    const labelCandidates = [
      '/shipment/generate_label',
      '/shipment/shipment_label',
      '/shipment/print_label',
      '/shipment/label',
    ];
    for (const endpoint of labelCandidates) {
      try {
        const res = await fetch(`${SHIPRATH_BASE_URL}${endpoint}`, {
          method: 'POST',
          headers: getShiprathHeaders(),
          body: JSON.stringify({ awb_number: awb, awb: awb, shipment_id: shipmentId || undefined }),
          signal: AbortSignal.timeout(15000),
        });
        if (res.status === 404) continue;
        const data = await res.json().catch(() => null);
        const url = data?.label || data?.label_url || data?.url || data?.data?.label;
        if (url && typeof url === 'string' && url.startsWith('http')) {
          return { success: true, label_url: url, source: `api:${endpoint}` };
        }
      } catch (e) {
        console.warn(`[SHIPRATH LABEL] Notice on ${endpoint}:`, e.message);
      }
    }
  }

  return { success: false, error: 'Original shipping slip could not be fetched from Shiprath.' };
}

/**
 * Strict verification that a stored pickup record belongs to the currently active shipment and AWB.
 * Rules:
 * 1. Both active AWB and stored pickup AWB must exist and match exactly (case-insensitive, trimmed).
 * 2. Missing stored AWB or missing active AWB must never count as a match.
 * 3. If both stored and active shipment IDs are present, they must also match.
 * 4. Missing shipment ID cannot override an AWB mismatch.
 * 5. A pickup associated with an old AWB cannot block pickup creation for a newly booked shipment.
 */
export function isPickupForActiveShipment(order) {
  if (!order) return false;

  const activeAwb = String(order.awb_number || order.awb || '').trim();
  if (!activeAwb) return false;

  const storedPickup = order.shipment_booking_response?.pickup;
  const storedPickupAwb = String(
    storedPickup?.awb ||
    storedPickup?.awb_number ||
    order.pickup_response?.awb ||
    order.pickup_response?.awb_number ||
    order.pickup_confirmation_ref ||
    ''
  ).trim();

  // Missing stored AWB must not automatically count as a match
  if (!storedPickupAwb) return false;

  // AWB must match
  if (storedPickupAwb.toLowerCase() !== activeAwb.toLowerCase()) {
    return false;
  }

  // If both stored and active shipment IDs are available, they must also match
  const activeShipmentId = String(order.shipment_id || order.shipment_booking_response?.shipment_id || '').trim();
  const storedPickupShipmentId = String(
    storedPickup?.shipment_id ||
    order.pickup_response?.shipment_id ||
    ''
  ).trim();

  if (activeShipmentId && storedPickupShipmentId) {
    if (activeShipmentId.toLowerCase() !== storedPickupShipmentId.toLowerCase()) {
      return false;
    }
  }

  return true;
}

/**
 * POST /api/shiprat/order/:id/pickup (and /api/orders/admin/:id/create-pickup)
 * Manual admin trigger to schedule courier pickup for an existing shipment.
 */
export const createPickupForOrder = async (req, res) => {
  const orderId = req.params.id || req.body?.orderId;
  if (!orderId) {
    return res.status(400).json({ success: false, message: 'Order ID is required.' });
  }

  // Concurrency guard: prevent duplicate parallel clicks
  if (activePickups.has(orderId)) {
    return res.status(409).json({
      success: false,
      code: 'PICKUP_IN_PROGRESS',
      message: 'A pickup request for this order is already in progress. Please wait.',
    });
  }
  activePickups.add(orderId);

  try {
    const isUuid = /^[0-9a-fA-F-]{36}$/.test(orderId);
    let query = supabase.from('orders').select('*');
    query = isUuid ? query.eq('id', orderId) : query.eq('order_number', orderId);
    const { data: order, error: orderErr } = await query.maybeSingle();

    if (orderErr || !order) {
      return res.status(404).json({ success: false, message: 'Order not found.' });
    }

    if (String(order.order_status || '').toLowerCase() === 'cancelled') {
      return res.status(400).json({ success: false, message: 'Cannot create pickup for a cancelled order.' });
    }

    const awb = order.awb_number || order.awb;
    const shipmentId = order.shipment_id || order.shipment_booking_response?.shipment_id;
    const shipmentStatus = String(order.shipment_status || '').toLowerCase();
    if (!awb && shipmentStatus !== 'booked') {
      return res.status(400).json({
        success: false,
        code: 'NO_SHIPMENT',
        message: 'A shipment has not been created for this order yet. Create shipment before scheduling pickup.',
      });
    }

    // Check if pickup is already confirmed for this active shipment / AWB
    const rawPickupStatus = order.pickup_status || order.shipment_booking_response?.pickup?.status;
    const isConfirmed = String(rawPickupStatus || '').toLowerCase() === 'confirmed';
    const belongsToActiveShipment = isPickupForActiveShipment(order);

    if (isConfirmed && belongsToActiveShipment) {
      const existingLabel = order.shipping_label_url || order.shipment_booking_response?.label;
      return res.status(409).json({
        success: false,
        code: 'ALREADY_CONFIRMED',
        message: 'Pickup has already been confirmed for this order.',
        pickup: {
          status: 'confirmed',
          awb: awb,
          shipment_id: shipmentId,
          request_id: order.pickup_request_id || order.shipment_booking_response?.pickup?.request_id,
          scheduled_date: order.pickup_scheduled_date || order.shipment_booking_response?.pickup?.scheduled_date,
          confirmation_ref: order.pickup_confirmation_ref || order.shipment_booking_response?.pickup?.confirmation_ref,
        },
        shipping_label_url: existingLabel,
      });
    }

    // Call Shiprath pickup API
    const pickupResult = await requestShiprathPickup({
      order,
      awb,
      shipmentId: order.shipment_id,
      scheduledDate: req.body?.scheduledDate,
      scheduledTime: req.body?.scheduledTime,
    });

    if (!pickupResult.success) {
      const failPatch = {
        pickup_status: 'failed',
        pickup_error: String(pickupResult.error).slice(0, 500),
      };
      const updatedBooking = {
        ...(order.shipment_booking_response || {}),
        pickup: {
          status: 'failed',
          awb: awb,
          shipment_id: shipmentId || null,
          error: failPatch.pickup_error,
          attempted_at: new Date().toISOString(),
        },
      };
      await safeUpdateOrder(order.id, { ...failPatch, shipment_booking_response: updatedBooking });
      return res.status(400).json({
        success: false,
        message: pickupResult.error || 'Failed to create pickup request with Shiprath.',
        pickup_status: 'failed',
        error: pickupResult.error,
      });
    }

    // Pickup succeeded! Now resolve/fetch the official shipping slip
    const labelResult = await resolveShiprathLabel({
      order,
      awb,
      shipmentId: order.shipment_id,
      pickupResult,
    });

    const nowIso = new Date().toISOString();
    const successPatch = {
      pickup_status: 'confirmed',
      pickup_request_id: pickupResult.pickup_request_id,
      pickup_scheduled_date: pickupResult.pickup_scheduled_date,
      pickup_confirmation_ref: pickupResult.pickup_confirmation_ref || awb,
      pickup_created_at: nowIso,
      pickup_error: null,
      pickup_response: {
        ...(pickupResult.data || {}),
        awb: awb,
        awb_number: awb,
        shipment_id: shipmentId || null,
      },
      shipping_label_url: labelResult.success ? labelResult.label_url : null,
      shipping_label_status: labelResult.success ? 'generated' : 'failed',
      shipping_label_error: labelResult.success ? null : labelResult.error,
      shipping_label_generated_at: labelResult.success ? nowIso : null,
    };

    const updatedBooking = {
      ...(order.shipment_booking_response || {}),
      pickup: {
        status: 'confirmed',
        awb: awb,
        awb_number: awb,
        shipment_id: shipmentId || null,
        request_id: pickupResult.pickup_request_id,
        scheduled_date: pickupResult.pickup_scheduled_date,
        confirmation_ref: pickupResult.pickup_confirmation_ref || awb,
        created_at: nowIso,
        response: pickupResult.data || null,
      },
      label: labelResult.success ? labelResult.label_url : (order.shipment_booking_response?.label || null),
      label_status: labelResult.success ? 'generated' : 'failed',
      shipping_label_url: labelResult.success ? labelResult.label_url : (order.shipment_booking_response?.label || null),
    };

    await safeUpdateOrder(order.id, {
      ...successPatch,
      shipment_booking_response: updatedBooking,
    });

    console.log(`[SHIPRATH PICKUP] ✅ Order ${order.order_number} pickup confirmed (${pickupResult.pickup_request_id}). Label: ${labelResult.success ? 'generated' : 'failed'}`);

    return res.json({
      success: true,
      message: 'Pickup successfully confirmed with Shiprath!',
      pickup: {
        status: 'confirmed',
        request_id: pickupResult.pickup_request_id,
        scheduled_date: pickupResult.pickup_scheduled_date,
        confirmation_ref: pickupResult.pickup_confirmation_ref,
      },
      shipping_label: {
        url: labelResult.success ? labelResult.label_url : null,
        status: labelResult.success ? 'generated' : 'failed',
        error: labelResult.success ? null : labelResult.error,
      },
      order: {
        ...order,
        ...successPatch,
        shipment_booking_response: updatedBooking,
      },
    });
  } catch (err) {
    console.error('[SHIPRATH PICKUP ROUTE ERROR]', err);
    return res.status(500).json({ success: false, message: `Error processing pickup: ${err.message}` });
  } finally {
    activePickups.delete(orderId);
  }
};

/**
 * POST /api/shiprat/order/:id/retry-label (and /api/orders/admin/:id/retry-label)
 * Admin trigger to independently retry shipping slip generation without re-requesting pickup.
 */
export const retryLabelGeneration = async (req, res) => {
  const orderId = req.params.id || req.body?.orderId;
  if (!orderId) {
    return res.status(400).json({ success: false, message: 'Order ID is required.' });
  }

  if (activeLabelGenerations.has(orderId)) {
    return res.status(409).json({ success: false, message: 'Label generation is already in progress.' });
  }
  activeLabelGenerations.add(orderId);

  try {
    const isUuid = /^[0-9a-fA-F-]{36}$/.test(orderId);
    let query = supabase.from('orders').select('*');
    query = isUuid ? query.eq('id', orderId) : query.eq('order_number', orderId);
    const { data: order, error } = await query.maybeSingle();

    if (error || !order) {
      return res.status(404).json({ success: false, message: 'Order not found.' });
    }

    const awb = order.awb_number || order.awb;
    if (!awb && order.shipment_status !== 'booked') {
      return res.status(400).json({ success: false, message: 'No booked shipment found for this order.' });
    }

    const labelResult = await resolveShiprathLabel({
      order,
      awb,
      shipmentId: order.shipment_id,
    });

    if (!labelResult.success) {
      const failPatch = {
        shipping_label_status: 'failed',
        shipping_label_error: String(labelResult.error).slice(0, 500),
      };
      await safeUpdateOrder(order.id, failPatch);
      return res.status(400).json({
        success: false,
        message: labelResult.error || 'Failed to generate shipping slip from Shiprath.',
      });
    }

    const nowIso = new Date().toISOString();
    const successPatch = {
      shipping_label_url: labelResult.label_url,
      shipping_label_status: 'generated',
      shipping_label_error: null,
      shipping_label_generated_at: nowIso,
    };
    const updatedBooking = {
      ...(order.shipment_booking_response || {}),
      label: labelResult.label_url,
      label_status: 'generated',
      shipping_label_url: labelResult.label_url,
    };

    await safeUpdateOrder(order.id, {
      ...successPatch,
      shipment_booking_response: updatedBooking,
    });

    return res.json({
      success: true,
      message: 'Shipping slip successfully retrieved!',
      shipping_label_url: labelResult.label_url,
      shipping_label_status: 'generated',
      status: 'generated',
    });
  } catch (err) {
    console.error('[RETRY LABEL ROUTE ERROR]', err);
    return res.status(500).json({ success: false, message: err.message });
  } finally {
    activeLabelGenerations.delete(orderId);
  }
};

/**
 * GET /api/shiprat/order/:id/shipping-label (and /api/orders/admin/:id/shipping-label)
 * Direct access to download or view the official shipping slip.
 */
export const getShippingSlip = async (req, res) => {
  const orderId = req.params.id;
  if (!orderId) {
    return res.status(400).json({ success: false, message: 'Order ID is required.' });
  }

  const isUuid = /^[0-9a-fA-F-]{36}$/.test(orderId);
  let query = supabase.from('orders').select('*');
  query = isUuid ? query.eq('id', orderId) : query.eq('order_number', orderId);
  const { data: order, error } = await query.maybeSingle();

  if (error || !order) {
    return res.status(404).json({ success: false, message: 'Order not found.' });
  }

  const labelUrl = order.shipping_label_url ||
    order.shipment_booking_response?.label ||
    order.shipment_booking_response?.shipping_label_url ||
    order.shipment_booking_response?.data?.label;

  if (!labelUrl) {
    return res.status(404).json({
      success: false,
      message: 'Shipping slip is not available for this order. Try clicking "Retry Label Generation".',
    });
  }

  return res.redirect(labelUrl);
};

/**
 * POST /api/shiprat/order/:id/reset-shipment
 * POST /api/orders/admin/:id/reset-shipment
 * Admin-only: Reset order fulfillment to 'processing' when courier returns without collecting package.
 *
 * Strict Guarantees:
 * 1. Admin authorization check (validated by middleware & req.user).
 * 2. Payment status MUST be 'paid' and is NEVER modified.
 * 3. Rejects cancelled, refunded, delivered, or completed orders.
 * 4. Preserves full historical shipment snapshot (AWB, courier, pickup, label, admin, reason, timestamp)
 *    inside shipment_history and shipment_booking_response.history.
 * 5. Clears active shipment reference and resets active order fulfillment status to 'processing'.
 * 6. Suppresses all customer notifications (zero WhatsApp, zero SMS, zero email).
 * 7. Concurrency lock prevents parallel reset attempts.
 */
export const resetShipmentToProcessing = async (req, res) => {
  const orderId = req.params.id || req.body?.orderId;
  const reason = (req.body?.reason || '').trim();

  if (!orderId) {
    return res.status(400).json({ success: false, message: 'Order ID is required.' });
  }

  if (!reason) {
    return res.status(400).json({
      success: false,
      message: 'A reason for resetting the shipment is required (e.g. Package not ready – courier returned without collection).',
    });
  }

  // Concurrency guard: prevent simultaneous reset requests
  if (activeResets.has(orderId)) {
    return res.status(409).json({
      success: false,
      code: 'RESET_IN_PROGRESS',
      message: 'A reset operation for this order is already in progress. Please wait.',
    });
  }
  activeResets.add(orderId);

  try {
    const isUuid = /^[0-9a-fA-F-]{36}$/.test(orderId);
    let query = supabase.from('orders').select('*');
    query = isUuid ? query.eq('id', orderId) : query.eq('order_number', orderId);
    const { data: order, error: orderErr } = await query.maybeSingle();

    if (orderErr || !order) {
      return res.status(404).json({ success: false, message: 'Order not found.' });
    }

    // 1. Payment status verification: must be paid
    const paymentStatus = String(order.payment_status || '').toLowerCase();
    if (paymentStatus !== 'paid') {
      return res.status(400).json({
        success: false,
        code: 'PAYMENT_NOT_PAID',
        message: 'Only paid orders can have their shipment reset. This order is not paid.',
      });
    }

    // 2. Reject refunded orders
    if (paymentStatus === 'refunded') {
      return res.status(400).json({
        success: false,
        code: 'ORDER_REFUNDED',
        message: 'Cannot reset shipment for a refunded order.',
      });
    }

    // 3. Reject cancelled orders
    const orderStatus = String(order.order_status || '').toLowerCase();
    if (orderStatus === 'cancelled') {
      return res.status(400).json({
        success: false,
        code: 'ORDER_CANCELLED',
        message: 'Cannot reset shipment for a cancelled order.',
      });
    }

    // Check cancellation table
    const { data: cancellation } = await supabase
      .from('order_cancellations')
      .select('id')
      .eq('order_id', order.id)
      .maybeSingle();
    if (cancellation) {
      return res.status(400).json({
        success: false,
        code: 'ORDER_CANCELLED',
        message: 'This order has a cancellation record and cannot be reset.',
      });
    }

    // 4. Reject delivered or completed orders
    if (orderStatus === 'delivered' || orderStatus === 'completed') {
      return res.status(400).json({
        success: false,
        code: 'ORDER_FINALIZED',
        message: `Cannot reset shipment for an order that is already ${orderStatus}.`,
      });
    }

    // 5. Must have an existing shipment
    const hasShipment = Boolean(
      order.awb_number ||
      order.awb ||
      String(order.shipment_status || '').toLowerCase() === 'booked' ||
      order.shipment_id ||
      order.shipment_booking_response?.shipment_id
    );

    if (!hasShipment) {
      return res.status(400).json({
        success: false,
        code: 'NO_SHIPMENT_TO_RESET',
        message: 'This order does not have an active shipment to reset.',
      });
    }

    // 6. Capture full snapshot of the previous shipment to preserve history
    const previousShipment = {
      awb: order.awb_number || order.awb || null,
      awb_number: order.awb_number || order.awb || null,
      shipment_id: order.shipment_id || order.shipment_booking_response?.shipment_id || null,
      courier_name: order.courier_name || order.booked_service_name || 'Shiprath Partner',
      courier_id: order.booked_courier_id || null,
      carrier_id: order.booked_carrier_id || null,
      product_id: order.booked_product_id || null,
      shipping_label_url: order.shipping_label_url || order.shipment_booking_response?.label || null,
      shipping_label_status: order.shipping_label_status || null,
      pickup_status: order.pickup_status || order.shipment_booking_response?.pickup?.status || 'not_created',
      pickup_request_id: order.pickup_request_id || order.shipment_booking_response?.pickup?.request_id || null,
      pickup_token_number: order.pickup_token_number || order.shipment_booking_response?.pickup?.token_number || null,
      pickup_scheduled_date: order.pickup_scheduled_date || order.shipment_booking_response?.pickup?.scheduled_date || null,
      pickup_scheduled_time: order.pickup_scheduled_time || order.shipment_booking_response?.pickup?.scheduled_time || null,
      pickup_response: order.pickup_response || order.shipment_booking_response?.pickup || null,
      pickup_confirmation_ref: order.pickup_confirmation_ref || null,
      shipment_status: order.shipment_status || 'booked',
      order_status_before_reset: order.order_status,
      reset_reason: reason,
      reset_at: new Date().toISOString(),
      reset_by_admin_id: req.user?.id || 'admin',
      reset_by_admin_email: req.user?.email || 'admin@milasty.com',
    };

    const existingHistory = Array.isArray(order.shipment_history)
      ? order.shipment_history
      : (Array.isArray(order.shipment_booking_response?.history) ? order.shipment_booking_response.history : []);
    const updatedHistory = [...existingHistory, previousShipment];

    // 7. Update order state back to processing while maintaining payment integrity
    const updatePayload = {
      order_status: 'processing',
      status: 'Processing',
      shipment_status: 'pending',
      awb_number: null,
      awb: null,
      shipment_id: null,
      courier_name: null,
      booked_courier_id: null,
      booked_carrier_id: null,
      booked_product_id: null,
      booked_service_name: null,
      booked_shipping_charge: null,
      shipping_label_url: null,
      shipping_label_status: 'not_generated',
      pickup_status: 'not_created',
      pickup_request_id: null,
      pickup_token_number: null,
      pickup_scheduled_date: null,
      pickup_scheduled_time: null,
      pickup_confirmation_ref: null,
      pickup_response: null,
      pickup_error: null,
      shipment_error: null,
      suppress_customer_notifications: true,
      silent_refulfillment: true,
      shipment_history: updatedHistory,
      shipment_booking_response: {
        ...(typeof order.shipment_booking_response === 'object' && order.shipment_booking_response !== null
          ? order.shipment_booking_response
          : {}),
        history: updatedHistory,
        previous_shipment: previousShipment,
        last_reset_at: previousShipment.reset_at,
        last_reset_reason: reason,
        suppress_customer_notifications: true,
        silent_refulfillment: true,
      },
    };

    const { error: updateErr } = await safeUpdateOrder(order.id, updatePayload);
    if (updateErr) {
      console.error('[ADMIN RESET SHIPMENT ERROR] Failed to update order:', updateErr.message);
      return res.status(500).json({
        success: false,
        message: `Failed to reset shipment in database: ${updateErr.message}`,
      });
    }

    // Refetch the updated order to return clean data to caller
    let refetchQuery = supabase.from('orders').select('*, order_items(*)');
    refetchQuery = isUuid ? refetchQuery.eq('id', orderId) : refetchQuery.eq('order_number', orderId);
    const { data: updatedOrder } = await refetchQuery.maybeSingle();

    console.log('[ADMIN RESET SHIPMENT SUCCESS]', {
      orderId: order.id,
      orderNumber: order.order_number,
      oldAwb: previousShipment.awb,
      resetBy: req.user?.email || req.user?.id,
      reason,
      historyCount: updatedHistory.length,
    });

    return res.json({
      success: true,
      message: 'Shipment has been reset to Processing. You may now create a new shipment.',
      order: updatedOrder || { ...order, ...updatePayload },
      previous_shipment: previousShipment,
    });
  } catch (err) {
    console.error('[ADMIN RESET SHIPMENT EXCEPTION]', err);
    return res.status(500).json({
      success: false,
      message: `Internal error resetting shipment: ${err.message}`,
    });
  } finally {
    activeResets.delete(orderId);
  }
};



