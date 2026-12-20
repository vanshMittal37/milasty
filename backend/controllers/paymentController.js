import Razorpay from 'razorpay';
import crypto from 'crypto';
import { supabase } from '../config/supabase.js';
import {
  fetchLiveShiprathRate,
  calculatePackage,
  getShippingQuote,
  saveShippingQuote,
} from './shipratController.js';
import { safeUpdateOrder, insertOrderResilient, safeUpdatePaymentSession } from '../utils/safeOrderUpdate.js';
import { logPaymentEvent } from '../utils/paymentAuditLog.js';
import { getFreeDeliveryThreshold, qualifiesForFreeDelivery, FREE_DELIVERY_TYPE } from './couponController.js';
import { triggerOrderNotificationAsync } from '../services/orderNotificationService.js';
import { triggerEventAsync } from '../services/whatsappEventService.js';
import { normalizeIndianMobile } from '../utils/phone.js';
import { validateOrderItemsAvailability } from '../utils/productAvailability.js';
import { roundMoney } from '../utils/money.js';
import { checkOrderAcceptance } from '../services/storeAvailabilityService.js';

// Payment sessions (keyed by razorpay_order_id): cart, address, totals and the selected shipping
// rate captured before payment. Kept in memory for speed AND persisted in the Supabase
// `payment_sessions` table so a Railway restart between checkout and payment loses nothing.
const paymentSessions = new Map();
let sessionTableWarned = false;

const warnSessionTable = (err) => {
  if (!sessionTableWarned) {
    sessionTableWarned = true;
    console.error('[PAYMENT SESSION] Could not persist to payment_sessions table (run scripts/16_package_and_payment_sessions.sql):', err.message);
  }
};

async function saveSession(id, data) {
  paymentSessions.set(id, data);
  const { error } = await supabase.from('payment_sessions').upsert({
    razorpay_order_id: id,
    status: data.status || 'created',
    data,
    updated_at: new Date().toISOString(),
  });
  if (error) warnSessionTable(error);
}

async function loadSession(id) {
  if (!id) return null;
  if (paymentSessions.has(id)) return paymentSessions.get(id);
  const { data: row, error } = await supabase.from('payment_sessions').select('data, status').eq('razorpay_order_id', id).maybeSingle();
  if (error) { warnSessionTable(error); return null; }
  if (!row?.data) return null;
  const session = { ...row.data, status: row.status || row.data.status };
  paymentSessions.set(id, session);
  console.log(`[PAYMENT SESSION] Restored session ${id} from database`);
  return session;
}

async function setSessionStatus(id, status, extraFields = {}, { preservePaid = false } = {}) {
  const s = paymentSessions.get(id);
  if (s && (!preservePaid || s.status !== 'paid')) {
    s.status = status;
  }
  const { error } = await safeUpdatePaymentSession(id, { status, ...extraFields }, supabase, { preservePaid });
  if (error) warnSessionTable(error);
}

/**
 * Queries Razorpay directly for a captured, non-refunded INR payment matching razorpayOrderId.
 */
export async function fetchCapturedPaymentFromRazorpay(razorpayOrderId, expectedAmountPaise = null) {
  if (!razorpayOrderId) return null;
  const rzp = getRazorpayInstance();
  const [rzpOrder, paymentsResp] = await Promise.all([
    rzp.orders.fetch(razorpayOrderId),
    rzp.orders.fetchPayments(razorpayOrderId),
  ]);
  const payments = Array.isArray(paymentsResp?.items) ? paymentsResp.items : [];
  const captured = payments.filter(
    (p) =>
      p.order_id === razorpayOrderId &&
      p.status === 'captured' &&
      String(p.currency || '').toUpperCase() === 'INR'
  );
  if (captured.length === 0) {
    return { payment: null, order: rzpOrder, payments };
  }
  const payment = captured[0];
  if (Number(payment.amount_refunded || 0) > 0 || (payment.refund_status && payment.refund_status !== 'null')) {
    return { payment: null, refundedPayment: payment, order: rzpOrder, payments };
  }
  if (expectedAmountPaise !== null && expectedAmountPaise !== undefined && Number(payment.amount) !== Number(expectedAmountPaise)) {
    throw new Error(`Payment amount mismatch: Expected ${expectedAmountPaise} paise, Razorpay returned ${payment.amount} paise`);
  }
  return { payment, order: rzpOrder, payments };
}

/**
 * Shared idempotency lookup across all Razorpay/payment columns.
 * Uses limit(1) so legacy duplicate rows never cause maybeSingle() to return null.
 */
export async function findExistingOrderByRazorpay({ razorpay_order_id = null, razorpay_payment_id = null }, db = supabase) {
  if (!razorpay_payment_id && !razorpay_order_id) return null;
  const orConds = [
    razorpay_payment_id ? `payment_id.eq.${razorpay_payment_id}` : null,
    razorpay_order_id ? `payment_id.eq.${razorpay_order_id}` : null,
    razorpay_order_id ? `razorpay_order_id.eq.${razorpay_order_id}` : null,
    razorpay_payment_id ? `razorpay_payment_id.eq.${razorpay_payment_id}` : null,
  ].filter(Boolean).join(',');

  const { data: rows, error } = await db
    .from('orders')
    .select('*, order_items(*)')
    .or(orConds)
    .order('created_at', { ascending: true })
    .limit(1);

  if (error) {
    throw new Error(`Idempotency check failed: ${error.message}`);
  }
  return rows?.[0] || null;
}

// Constant-time comparison of hex HMAC signatures (avoids timing leaks; false for missing/malformed input)
export const signaturesMatch = (expectedHex, receivedHex) => {
  if (typeof expectedHex !== 'string' || typeof receivedHex !== 'string') return false;
  const a = Buffer.from(expectedHex, 'utf8');
  const b = Buffer.from(receivedHex, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

const getRazorpayInstance = () => {
  const key_id = process.env.RAZORPAY_KEY_ID;
  const key_secret = process.env.RAZORPAY_KEY_SECRET;
  if (!key_id || !key_secret) {
    throw new Error('Razorpay credentials not configured. Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in environment variables.');
  }
  return new Razorpay({ key_id, key_secret });
};

/**
 * Helper: Calculate dynamic delivery charge using Shiprath Rate API
 */
export const getDeliveryChargeForPincode = async (pincode, subtotal, items = []) => {
  try {
    const rateResult = await fetchLiveShiprathRate({ pincode, items, declaredValue: subtotal });
    // Log all rates so Railway shows what Shiprath returned
    console.log(`[RATES] dest=${pincode} weight=${rateResult.weight}kg → ${rateResult.rateList.length} options: ${rateResult.rateList.map(r => `${r.service_name} ₹${r.total_charges}`).join(', ')}`);
    return {
      deliveryFee: rateResult.shippingCharge,
      isFreeDelivery: false,
      selectedRate: rateResult.selectedRate,
      rateList: rateResult.rateList,
      city: '',
      state: ''
    };
  } catch (err) {
    console.warn('[SHIPRATH RATE WARNING] Dynamic rate calculation fallback:', err.message);
    return {
      deliveryFee: 0,
      isFreeDelivery: false,
      selectedRate: null,
      rateList: [],
      city: '',
      state: ''
    };
  }
};

/**
 * Authoritatively validates and canonicalizes cart items against database products/variants
 * BEFORE creating a Razorpay payment order.
 *
 * - Rejects missing products, invalid quantities, and stale/unmatchable variants.
 * - Rejects variant_id that belongs to a different product (never substitutes unrelated variants).
 * - Always writes canonical dbVariant.id & DB unit_price (never preserves stale client variant_id).
 */
export function resolveCanonicalCartItems(items = [], dbProducts = []) {
  const validatedItems = [];
  let subtotal = 0;

  // Build map of every known variant -> owning product_id so cross-product mismatches fail explicitly
  const allVariantOwner = new Map();
  for (const p of dbProducts || []) {
    for (const v of p.product_variants || []) {
      allVariantOwner.set(v.id, p.id);
    }
  }

  for (const item of items || []) {
    const targetId = item.productId || item.product_id;
    const dbProduct = (dbProducts || []).find((p) => p.id === targetId || p.slug === targetId);
    if (!dbProduct) {
      const err = new Error(`Product "${item.title || targetId || 'unknown'}" is no longer available. Please remove it from your cart and try again.`);
      err.code = 'INVALID_CART_ITEM';
      err.status = 400;
      throw err;
    }

    const qty = Number(item.quantity);
    if (!Number.isInteger(qty) || qty <= 0) {
      const err = new Error(`Invalid quantity (${item.quantity}) for "${dbProduct.title}".`);
      err.code = 'INVALID_CART_ITEM';
      err.status = 400;
      throw err;
    }

    const variants = Array.isArray(dbProduct.product_variants) ? dbProduct.product_variants : [];
    const vId = item.variantId || item.variant_id || null;
    const vName = String(item.variantName || item.variant_name || '').trim();
    const vWeight = String(item.variantWeight || item.variant_weight || item.weight || '').trim();

    let dbVariant = null;
    if (variants.length > 0) {
      // 1. Exact ID match strictly within this product
      if (vId) {
        dbVariant = variants.find((v) => v.id === vId) || null;
        if (!dbVariant && allVariantOwner.has(vId) && allVariantOwner.get(vId) !== dbProduct.id) {
          const err = new Error(`Selected pack option for "${dbProduct.title}" does not belong to this product. Please re-select it in your cart.`);
          err.code = 'INVALID_VARIANT';
          err.status = 400;
          throw err;
        }
      }

      // 2. If ID was stale/missing (e.g. product variant was recreated), require exact UNAMBIGUOUS name/weight match
      if (!dbVariant && (vWeight || vName)) {
        const lowerW = vWeight.toLowerCase();
        const lowerN = vName.toLowerCase();
        const exactMatches = variants.filter((v) => {
          const vw = String(v.weight || '').trim().toLowerCase();
          const vn = String(v.name || '').trim().toLowerCase();
          return (lowerW && (vw === lowerW || vn === lowerW)) || (lowerN && (vn === lowerN || vw === lowerN));
        });
        if (exactMatches.length === 1) {
          dbVariant = exactMatches[0];
        }
      }

      if (!dbVariant) {
        const err = new Error(`The selected pack "${vName || vWeight || 'variant'}" for "${dbProduct.title}" has been updated or is unavailable. Please refresh your cart and select a valid pack before paying.`);
        err.code = 'INVALID_VARIANT';
        err.status = 400;
        throw err;
      }
    }

    const rawPrice = dbVariant ? Number(dbVariant.price) : Number(dbProduct.price);
    if (!Number.isFinite(rawPrice) || rawPrice < 0) {
      const err = new Error(`Authoritative price is missing for "${dbProduct.title}". Please contact support.`);
      err.code = 'INVALID_CART_ITEM';
      err.status = 400;
      throw err;
    }

    const cleanUnitPrice = roundMoney(rawPrice);
    const itemTotal = roundMoney(cleanUnitPrice * qty);
    subtotal = roundMoney(subtotal + itemTotal);

    const itemShippingWeight = dbVariant?.shipping_weight != null
      ? Number(dbVariant.shipping_weight)
      : (dbProduct.shipping_weight != null ? Number(dbProduct.shipping_weight) : null);

    const rawNote = item.customization_note || item.customizationNote || item.instruction || null;
    const cleanNote = rawNote ? String(rawNote).trim().slice(0, 300) : null;

    validatedItems.push({
      product_id: dbProduct.id,
      product_title: dbProduct.title,
      product_image: item.image || item.product_image || dbProduct.image_url || dbProduct.primary_image || null,
      // Always use canonical database variant ID (never stale client variantId)
      variant_id: dbVariant ? dbVariant.id : null,
      variant_name: dbVariant
        ? (dbVariant.name || dbVariant.weight || 'Standard Pack')
        : (vName || vWeight || 'Standard Pack'),
      unit_price: cleanUnitPrice,
      quantity: qty,
      total_price: itemTotal,
      shipping_weight: itemShippingWeight,
      customization_note: cleanNote || null,
    });
  }

  return { validatedItems, subtotal };
}

/**
 * 1. CREATE PAYMENT SESSION & RAZORPAY ORDER (SERVER-SIDE SINGLE SOURCE OF TRUTH)
 * POST /api/payments/create-session
 */
export const createPaymentSession = async (req, res) => {
  try {
    // Enforce Store Pause Mode strictly on NEW payment initiation (never on verify/webhooks/recovery)
    const availability = await checkOrderAcceptance();
    if (!availability.allowed) {
      return res.status(availability.status || 409).json({
        success: false,
        code: availability.code || 'STORE_ORDERS_PAUSED',
        ordersPaused: Boolean(availability.ordersPaused),
        pauseMessage: availability.pauseMessage,
        message: availability.message,
      });
    }

    const {
      customerName,
      customerEmail,
      email,
      customerPhone,
      phone,
      shippingAddress,
      pincode,
      items: clientItems = [],
      couponCode = null,
      userId = null,
      quoteId = null,              // shipping quote the checkout displayed (opaque id, no courier data)
      expectedDeliveryFee = null,  // delivery charge the customer saw — must match what we charge
      expectedGrandTotal = null,   // total the customer saw
      recipient = null,            // "Deliver to someone else": { name, phone } — address is shippingAddress
    } = req.body;

    let recipientName = null;
    let recipientPhone = null;
    if (recipient && (recipient.name || recipient.phone)) {
      recipientName = String(recipient.name || '').trim().slice(0, 100);
      recipientPhone = String(recipient.phone || '').replace(/\D/g, '').slice(-10);
      if (!recipientName || recipientPhone.length !== 10) {
        return res.status(400).json({ success: false, message: "Please enter the recipient's name and a valid 10-digit mobile number." });
      }
    }

    const finalEmail = customerEmail || email || '';
    const rawPhone = customerPhone || phone || req.user?.phone || '';
    const finalPhone = normalizeIndianMobile(rawPhone);
    if (!finalPhone) {
      return res.status(400).json({ success: false, message: 'Please enter a valid 10-digit mobile number for order delivery and updates.' });
    }

    // Authenticated checkout: the server-side cart is the source of truth (same cart on every device).
    // Fall back to the submitted items only if the server cart is empty (e.g. a failed cart sync).
    let items = Array.isArray(clientItems) ? clientItems : [];
    const authUserId = req.user ? (req.user.id || req.user._id) : null;
    let userRow = null;
    if (authUserId) {
      const { data } = await supabase.from('users').select('id, role, cart').eq('id', authUserId).maybeSingle();
      userRow = data;
      if (Array.isArray(data?.cart) && data.cart.length > 0) {
        items = data.cart;
      }
    } else if (finalEmail) {
      const { data } = await supabase.from('users').select('id, role').ilike('email', finalEmail.trim()).maybeSingle();
      userRow = data;
    }

    if (userRow && (userRow.role === 'disabled' || userRow.role === 'blocked')) {
      return res.status(403).json({
        success: false,
        code: 'CUSTOMER_BLOCKED',
        message: 'You are blocked by admin. Contact to the admin using enquiry form.',
      });
    }

    if (!items || !items.length) {
      return res.status(400).json({ success: false, message: 'Cart must contain at least one item' });
    }

    let formattedAddress = '';
    let finalPincode = pincode || '';

    if (typeof shippingAddress === 'object' && shippingAddress !== null) {
      formattedAddress = [
        shippingAddress.building,
        shippingAddress.addressLine,
        shippingAddress.city,
        shippingAddress.state,
        shippingAddress.country || 'India',
      ].filter(Boolean).join(', ');
      if (!finalPincode && shippingAddress.pincode) {
        finalPincode = shippingAddress.pincode;
      }
    } else {
      formattedAddress = String(shippingAddress || '');
    }

    // Server-side product price & availability validation
    const productIds = items.map((i) => i.productId || i.product_id).filter(Boolean);
    const { data: dbProducts } = await supabase
      .from('products')
      .select('*, product_variants(*)')
      .in('id', productIds);

    const availCheck = validateOrderItemsAvailability(items, dbProducts || []);
    if (!availCheck.valid) {
      return res.status(400).json({
        success: false,
        code: 'ITEM_UNAVAILABLE',
        unavailableItems: availCheck.unavailableItems,
        message: availCheck.message,
      });
    }

    let subtotal = 0;
    let validatedItems = [];
    try {
      const resolved = resolveCanonicalCartItems(items, dbProducts || []);
      validatedItems = resolved.validatedItems;
      subtotal = resolved.subtotal;
    } catch (cartErr) {
      return res.status(cartErr.status || 400).json({
        success: false,
        code: cartErr.code || 'INVALID_VARIANT',
        message: cartErr.message,
      });
    }

    // ── Shipping: automatic cheapest-valid-rate selection (server only) ──────
    if (!/^\d{6}$/.test(String(finalPincode).trim())) {
      return res.status(400).json({ success: false, message: 'A valid 6-digit delivery pincode is required.' });
    }
    finalPincode = String(finalPincode).trim();
    const deliveryCity = typeof shippingAddress === 'object' && shippingAddress ? String(shippingAddress.city || '').trim() : '';
    const deliveryState = typeof shippingAddress === 'object' && shippingAddress ? String(shippingAddress.state || '').trim() : '';

    let shipPackage;
    try {
      shipPackage = await calculatePackage(validatedItems);
    } catch (pkgErr) {
      console.error('[PAYMENT SESSION] Package calculation failed:', pkgErr.message);
      return res.status(422).json({
        success: false,
        code: 'PACKAGE_UNAVAILABLE',
        message: 'We could not calculate delivery for an item in your cart. Please contact MILASTY support.',
      });
    }
    const packageWeightKg = shipPackage.totalWeightKg;

    // Reuse the exact quote the checkout displayed when it still matches this package; else re-quote.
    let shippingQuote = getShippingQuote(quoteId);
    if (shippingQuote && (shippingQuote.pincode !== finalPincode || Number(shippingQuote.weightKg) !== Number(packageWeightKg))) {
      console.log(`[PAYMENT SESSION] Quote ${quoteId} no longer matches (pincode/weight changed) — re-quoting`);
      shippingQuote = null;
    }
    if (!shippingQuote) {
      try {
        const live = await fetchLiveShiprathRate({ pincode: finalPincode, pkg: shipPackage, declaredValue: subtotal });
        shippingQuote = {
          pincode: live.pincode,
          weightKg: live.weight,
          dimensions: live.dimensions,
          selectedRate: live.selectedRate,
          rateList: live.rateList,
        };
      } catch (rateErr) {
        console.error('[PAYMENT SESSION] Shipping rate unavailable:', rateErr.message);
        return res.status(422).json({
          success: false,
          code: 'SHIPPING_UNAVAILABLE',
          message: 'Delivery is not available for this pincode right now. Please check the pincode or try again shortly.',
        });
      }
    }

    const chosenRate = shippingQuote.selectedRate; // cheapest valid rate — never chosen by the client
    const allRates = shippingQuote.rateList;
    const courierFee = roundMoney(chosenRate.total_charges);
    console.log(`[PAYMENT SESSION] Auto-selected "${chosenRate.service_name}" ₹${courierFee} (carrier_id="${chosenRate.carrier_id}" courier_id="${chosenRate.courier_id}" product_id="${chosenRate.product_id}") for ${finalPincode} @ ${packageWeightKg}kg`);

    // The customer must pay exactly what they were shown. If the rate moved, show the new amount first.
    // expectedDeliveryFee is the courier quote the checkout displayed (before any free delivery offer).
    if (expectedDeliveryFee !== null && expectedDeliveryFee !== undefined && Number(expectedDeliveryFee) !== courierFee) {
      const newQuoteId = saveShippingQuote(shippingQuote);
      return res.status(409).json({
        success: false,
        code: 'SHIPPING_CHANGED',
        message: `The delivery charge for your pincode has been updated to ₹${courierFee}. Please review your total and pay again.`,
        deliveryFee: courierFee,
        quoteId: newQuoteId,
      });
    }

    // Free delivery offer (Coupons tab): the customer pays ₹0 delivery, MILASTY absorbs the courier cost
    const freeDeliveryThreshold = await getFreeDeliveryThreshold();
    const isFreeDelivery = qualifiesForFreeDelivery(subtotal, freeDeliveryThreshold);
    const deliveryFee = isFreeDelivery ? 0 : courierFee;
    if (isFreeDelivery) {
      console.log(`[PAYMENT SESSION] Free delivery applied (subtotal ₹${subtotal} ≥ ₹${freeDeliveryThreshold}); courier cost ₹${courierFee} absorbed`);
    }

    // Server-side Coupon discount calculation (Single Source of Truth)
    let discountAmount = 0;
    let validatedCouponId = null;
    let validatedCouponCode = null;

    if (couponCode) {
      try {
        const cleanCode = String(couponCode).toUpperCase().trim();
        const { data: coupon } = await supabase
          .from('coupons')
          .select('*')
          .eq('code', cleanCode)
          .eq('is_active', true)
          .maybeSingle();

        if (coupon && coupon.discount_type !== FREE_DELIVERY_TYPE) {
          const now = new Date();
          const startsValid = !coupon.starts_at || new Date(coupon.starts_at) <= now;
          const expiresValid = !coupon.expires_at || new Date(coupon.expires_at) > now;
          const minOrder = Number(coupon.min_order_amount || 0);

          if (startsValid && expiresValid && subtotal >= minOrder) {
            validatedCouponId = coupon.id;
            validatedCouponCode = coupon.code;
            const valNum = Number(coupon.discount_value || 0);
            const maxCap = Number(coupon.max_discount || 0);

            if (coupon.discount_type === 'percentage') {
              let calc = Math.round((subtotal * valNum) / 100);
              if (maxCap > 0 && calc > maxCap) {
                calc = maxCap;
              }
              discountAmount = roundMoney(Math.min(subtotal, calc));
            } else {
              discountAmount = roundMoney(Math.min(subtotal, valNum));
            }
          }
        }
      } catch (e) {
        console.warn('Coupon calculation notice:', e.message);
      }
    }

    const grandTotal = Math.max(0, roundMoney(subtotal - discountAmount + deliveryFee));
    const amountInPaise = Math.round(grandTotal * 100);

    // Server prices are authoritative. If they differ from what the checkout displayed (price change,
    // cart edited on another device), show the customer the real total before opening Razorpay.
    if (expectedGrandTotal !== null && expectedGrandTotal !== undefined && Math.round(Number(expectedGrandTotal) * 100) !== amountInPaise) {
      return res.status(409).json({
        success: false,
        code: 'TOTAL_CHANGED',
        message: `Your order total has been updated to ₹${grandTotal}. Please review and pay again.`,
        subtotal,
        discountAmount,
        deliveryFee: courierFee,
        isFreeDelivery,
        freeDeliveryThreshold,
        grandTotal,
        quoteId: saveShippingQuote(shippingQuote),
      });
    }

    // Create Razorpay Order with EXACT grand total
    const options = {
      amount: amountInPaise,
      currency: 'INR',
      receipt: `rcpt_${Date.now()}`,
    };

    let razorpayOrder;
    const razorpay = getRazorpayInstance();
    razorpayOrder = await razorpay.orders.create(options);

    // Log calculation details
    console.log('--- RAZORPAY PAYMENT SESSION CREATED ---', {
      razorpay_order_id: razorpayOrder.id,
      subtotal_paise: Math.round(subtotal * 100),
      discount_paise: Math.round(discountAmount * 100),
      delivery_charge_paise: Math.round(deliveryFee * 100),
      final_total_paise: amountInPaise,
      grandTotalRupees: grandTotal,
      couponCode: validatedCouponCode,
      customerName,
      pincode: finalPincode,
    });

    let resolvedUserId = req.user ? (req.user.id || req.user._id) : userId;
    if (!resolvedUserId && (finalEmail || finalPhone)) {
      try {
        let query = supabase.from('users').select('id');
        if (finalEmail) {
          query = query.eq('email', finalEmail.toLowerCase().trim());
        } else if (finalPhone) {
          query = query.eq('phone', finalPhone.trim());
        }
        const { data: matchedUser } = await query.maybeSingle();
        if (matchedUser?.id) {
          resolvedUserId = matchedUser.id;
        }
      } catch (e) {
        // ignore
      }
    }

    const customizationSummary = validatedItems
      .filter((i) => i.customization_note)
      .map((i) => `${i.product_title} (${i.variant_name}): "${i.customization_note}"`)
      .join(' | ');

    // Save session in memory store — includes the selected rate quote so booking uses the exact same carrier
    const sessionData = {
      id: razorpayOrder.id,
      razorpay_order_id: razorpayOrder.id,
      user_id: resolvedUserId || null,
      customerName: customerName || req.user?.name || 'Customer',
      customerEmail: finalEmail || req.user?.email || '',
      customerPhone: finalPhone || req.user?.phone || '',
      shippingAddress: formattedAddress,
      pincode: finalPincode,
      recipientName,
      recipientPhone,
      deliveryCity,
      deliveryState,
      items: validatedItems,
      subtotal,
      deliveryFee,
      courierFee,
      discountAmount,
      coupon_id: validatedCouponId,
      coupon_code: validatedCouponCode,
      grandTotal,
      amountInPaise,
      notes: customizationSummary || null,
      status: 'created',
      createdAt: new Date().toISOString(),
      // ── Shiprath quote: the exact selected rate (IDs unchanged) + the other valid options from the
      //    SAME rate response, used as the automatic booking fallback order ──
      selectedRate: chosenRate,
      rateList: allRates,
      packageWeightKg,
      packageDimensions: shippingQuote.dimensions || null,
    };

    // Drop sessions older than 24h so the in-memory store can't grow forever
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    for (const [key, s] of paymentSessions) {
      if (new Date(s.createdAt).getTime() < cutoff) paymentSessions.delete(key);
    }
    await saveSession(razorpayOrder.id, sessionData);

    // Customer-safe response: amounts only — no courier names, IDs or rate list
    return res.json({
      success: true,
      keyId: process.env.RAZORPAY_KEY_ID,
      razorpayOrderId: razorpayOrder.id,
      amount: razorpayOrder.amount,
      currency: razorpayOrder.currency || 'INR',
      grandTotal,
      deliveryFee,
      isFreeDelivery,
      subtotal,
      discountAmount,
      couponCode: validatedCouponCode,
    });
  } catch (error) {
    console.error('Error in createPaymentSession:', error);
    res.status(500).json({
      success: false,
      message: 'Error initiating payment checkout session',
      error: error.message,
    });
  }
};

/**
 * Legacy support endpoint for /create
 */
export const createRazorpayOrder = createPaymentSession;

// In-memory set to prevent race conditions during concurrent webhook & frontend verification
const activeFinalizations = new Set();

// Historical orders whose recovery must remain strictly silent across every finalization path
export const SILENT_RECOVERY_RAZORPAY_ORDERS = new Set([
  'order_UDxBhTm7btYt2E',
  'order_UEEH6xfkolZuYV',
]);

/**
 * Deterministic line_key per cart item so database unique indexes block duplicate order_items lines
 * across concurrent requests or partial retries while allowing multiple customized lines of the same variant.
 */
function buildSessionItemsWithLineKeys(items = []) {
  return (Array.isArray(items) ? items : []).map((item, idx) => {
    const explicitKey = item?.line_key != null ? String(item.line_key).trim() : '';
    return {
      ...item,
      line_key: explicitKey || `${idx}:${item?.product_id || ''}:${item?.variant_id || item?.variant_name || ''}`,
    };
  });
}

// Legacy mock fallback only (never called when Migration 38 RPC runs or in production)
async function recordCouponUsageForOrder(session, order, db = supabase) {
  if (!session?.coupon_id && !session?.coupon_code) return;
  try {
    const cCode = session.coupon_code;
    const cId = session.coupon_id;
    const { data: cData } = await db
      .from('coupons')
      .select('id, usage_count')
      .or(`id.eq.${cId || '00000000-0000-0000-0000-000000000000'},code.eq.${cCode}`)
      .maybeSingle();

    if (cData) {
      if (order?.id && typeof db.from('coupon_usages')?.select === 'function') {
        const { data: existingUsage } = await db
          .from('coupon_usages')
          .select('id')
          .eq('order_id', order.id)
          .eq('coupon_id', cData.id)
          .maybeSingle();
        if (existingUsage?.id) return;
      }

      await db
        .from('coupons')
        .update({
          usage_count: Number(cData.usage_count || 0) + 1,
          updated_at: new Date().toISOString(),
        })
        .eq('id', cData.id);

      if (session.user_id) {
        await db
          .from('coupon_usages')
          .insert([{
            coupon_id: cData.id,
            user_id: session.user_id,
            order_id: order.id,
            discount_amount: session.discountAmount || 0,
          }]);
      }
    }
  } catch (couponUsageErr) {
    console.warn('Coupon usage record notice:', couponUsageErr.message);
  }
}

/**
 * 2. IDEMPOTENT & TRANSACTIONAL FINALIZATION OF MILASTY ORDER UPON VERIFIED PAYMENT
 */
export const finalizeOrderFromPayment = async ({
  razorpay_order_id,
  razorpay_payment_id,
  paymentOrderId = null,
  razorpay_signature = null,
  capturedAmount = null,
  capturedCurrency = null,
  sessionOverride = null,
  suppressNotifications = false,
  paidAtOverride = null,
  source = 'verify',
  db = supabase,
}) => {
  const cleanRzpOrderId = razorpay_order_id ? String(razorpay_order_id).trim() : '';
  const cleanRzpPaymentId = razorpay_payment_id ? String(razorpay_payment_id).trim() : '';
  const cleanPaymentOrderId = paymentOrderId ? String(paymentOrderId).trim() : '';
  const lockKey = cleanRzpPaymentId || cleanRzpOrderId;

  // In-process concurrency guard (cross-instance atomicity is enforced by PostgreSQL finalize_payment_order_atomic)
  if (lockKey && activeFinalizations.has(lockKey)) {
    console.log('[ORDER FINALIZATION] Concurrent finalization already in progress for key:', lockKey);
    let attempts = 0;
    while (attempts < 10) {
      await new Promise((r) => setTimeout(r, 400));
      const existing = await findExistingOrderByRazorpay({ razorpay_order_id: cleanRzpOrderId, razorpay_payment_id: cleanRzpPaymentId }, db);
      if (existing && String(existing.payment_status || '').toLowerCase() === 'paid') {
        console.log('[ORDER FINALIZATION] Returned existing paid order from concurrent wait:', existing.order_number);
        return existing;
      }
      attempts++;
    }
  }

  if (lockKey) activeFinalizations.add(lockKey);

  try {
    if (!cleanRzpOrderId || !cleanRzpPaymentId) {
      throw new Error('Both razorpay_order_id and razorpay_payment_id are required for Razorpay finalization');
    }
    if (cleanRzpOrderId === cleanRzpPaymentId) {
      throw new Error('razorpay_order_id and razorpay_payment_id must be distinct identifiers');
    }
    if (cleanPaymentOrderId && cleanPaymentOrderId !== cleanRzpOrderId) {
      throw new Error(`Payment/order mismatch: payment belongs to order ${cleanPaymentOrderId}, expected ${cleanRzpOrderId}`);
    }

    // Load session BEFORE idempotency branches (prevents TDZ errors when attaching missing items)
    const session = sessionOverride || await loadSession(cleanRzpOrderId);
    const isSilentRecovery = Boolean(
      suppressNotifications ||
      session?.suppressNotifications ||
      session?.silentRecovery ||
      session?.audit_correction?.silent_recovery === true ||
      (cleanRzpOrderId && SILENT_RECOVERY_RAZORPAY_ORDERS.has(cleanRzpOrderId))
    );

    // Validate captured amount and currency against session before any DB write
    const expectedPaise = session
      ? (session.amountInPaise != null ? Number(session.amountInPaise) : Math.round(Number(session.grandTotal) * 100))
      : null;

    if (capturedAmount !== null && capturedAmount !== undefined && session) {
      if (!Number.isFinite(expectedPaise) || expectedPaise < 0 || !Number.isFinite(Number(capturedAmount)) || Number(capturedAmount) !== Number(expectedPaise)) {
        console.error(`[PAYMENT SECURITY] Exact amount mismatch for ${cleanRzpOrderId}: Expected ${expectedPaise} paise, received ${capturedAmount} paise.`);
        throw new Error(`Payment amount mismatch: Expected ₹${(Number(expectedPaise || 0) / 100).toFixed(2)} (${expectedPaise} paise), received ₹${(Number(capturedAmount) / 100).toFixed(2)} (${capturedAmount} paise)`);
      }
    }

    if (capturedCurrency && String(capturedCurrency).trim().toUpperCase() !== 'INR') {
      console.error(`[PAYMENT SECURITY] Currency mismatch for ${cleanRzpOrderId}: Expected INR, received ${capturedCurrency}.`);
      throw new Error(`Payment currency mismatch: Expected INR, received ${capturedCurrency}`);
    }

    if (!cleanPaymentOrderId) {
      throw new Error(`Payment/order mismatch: payment_order_id is required and must equal ${cleanRzpOrderId}`);
    }

    if (!session) {
      throw new Error(`Payment session not found for ${cleanRzpOrderId}; cannot finalize paid order without verified session data`);
    }
    if (!Array.isArray(session.items) || session.items.length === 0) {
      throw new Error(`Cannot finalize paid order for ${cleanRzpOrderId}: session items array is empty or invalid`);
    }

    const subtotalNum = Number(session.subtotal);
    const deliveryFeeNum = Number(session.deliveryFee);
    const discountNum = Number(session.discountAmount ?? 0);
    const grandTotalNum = Number(session.grandTotal);
    const selectedDeliveryFeeNum = session.courierFee != null ? Number(session.courierFee) : deliveryFeeNum;

    if (
      !Number.isFinite(subtotalNum) || subtotalNum < 0 ||
      !Number.isFinite(deliveryFeeNum) || deliveryFeeNum < 0 ||
      !Number.isFinite(discountNum) || discountNum < 0 ||
      !Number.isFinite(grandTotalNum) || grandTotalNum < 0 ||
      !Number.isFinite(selectedDeliveryFeeNum) || selectedDeliveryFeeNum < 0
    ) {
      throw new Error(`Invalid or missing financial totals in payment session for ${cleanRzpOrderId}`);
    }
    if (discountNum > subtotalNum + deliveryFeeNum) {
      throw new Error(`Invalid discountAmount (${discountNum}): exceeds subtotal + deliveryFee for ${cleanRzpOrderId}`);
    }
    const expectedGrand = roundMoney(subtotalNum - discountNum + deliveryFeeNum);
    if (Math.abs(roundMoney(grandTotalNum) - expectedGrand) > 0.01) {
      throw new Error(`Financial total mismatch for ${cleanRzpOrderId}: expected ₹${expectedGrand}, got ₹${grandTotalNum}`);
    }

    const effectiveCapturedPaise = capturedAmount !== null && capturedAmount !== undefined
      ? Number(capturedAmount)
      : expectedPaise;
    const effectiveCurrency = capturedCurrency ? String(capturedCurrency).trim().toUpperCase() : 'INR';
    if (!Number.isInteger(effectiveCapturedPaise) || effectiveCapturedPaise !== Math.round(roundMoney(grandTotalNum) * 100)) {
      throw new Error(`Payment amount mismatch: Verified ${effectiveCapturedPaise} paise does not match grandTotal ₹${grandTotalNum} for ${cleanRzpOrderId}`);
    }

    const keyedItems = buildSessionItemsWithLineKeys(session.items);
    const seenLineKeys = new Set();
    let computedItemsSubtotal = 0;

    for (const item of keyedItems) {
      const lk = item.line_key ? String(item.line_key).trim() : '';
      if (!lk) {
        throw new Error(`Order item missing deterministic line_key for ${cleanRzpOrderId}`);
      }
      if (seenLineKeys.has(lk)) {
        throw new Error(`Duplicate line_key "${lk}" detected in session items for ${cleanRzpOrderId}`);
      }
      seenLineKeys.add(lk);

      if (!item.product_id) {
        throw new Error(`Order item "${lk}" missing required product_id for ${cleanRzpOrderId}`);
      }
      if (!item.product_title || !String(item.product_title).trim()) {
        throw new Error(`Order item "${lk}" missing required product_title for ${cleanRzpOrderId}`);
      }
      const qty = Number(item.quantity);
      const unitPrice = Number(item.unit_price);
      const totalPrice = Number(item.total_price);
      if (!Number.isInteger(qty) || qty <= 0) {
        throw new Error(`Order item "${lk}" must have a positive integer quantity (got ${item.quantity})`);
      }
      if (!Number.isFinite(unitPrice) || unitPrice < 0 || !Number.isFinite(totalPrice) || totalPrice < 0) {
        throw new Error(`Order item "${lk}" has invalid non-negative prices`);
      }
      if (Math.abs(roundMoney(totalPrice) - roundMoney(unitPrice * qty)) > 0.01) {
        throw new Error(`Order item "${lk}" total_price (${totalPrice}) mismatches unit_price * quantity (${unitPrice} * ${qty})`);
      }
      computedItemsSubtotal = roundMoney(computedItemsSubtotal + roundMoney(totalPrice));
    }

    if (Math.abs(roundMoney(subtotalNum) - computedItemsSubtotal) > 0.02) {
      throw new Error(`Subtotal mismatch for ${cleanRzpOrderId}: session subtotal ₹${subtotalNum} vs items sum ₹${computedItemsSubtotal}`);
    }

    const paidAtIso = paidAtOverride || new Date().toISOString();
    const recipientNote = session?.recipientName
      ? `Deliver to: ${session.recipientName} (${session.recipientPhone})`
      : null;
    const orderNotes = [recipientNote, session?.notes].filter(Boolean).join(' | ') || null;
    const generatedOrderNumber = `MIL-${Date.now().toString().slice(-6)}`;

    // ── PRIMARY PATH: Single ACID PostgreSQL Transaction RPC (Migration 38) ────────────────────────
    // Holds pg_advisory_xact_lock across all backend instances and commits/rolls back
    // orders + order_items + coupons/coupon_usages + payment_sessions atomically in one transaction.
    if (typeof db?.rpc === 'function') {
      const rpcPayload = {
        order_number: generatedOrderNumber,
        user_id: session.user_id || null,
        customer_name: session.customerName || 'Customer',
        customer_email: session.customerEmail || '',
        customer_phone: session.customerPhone || '',
        shipping_address: session.shippingAddress || '',
        pincode: session.pincode || '',
        subtotal: roundMoney(subtotalNum),
        delivery_fee: roundMoney(deliveryFeeNum),
        discount_amount: roundMoney(discountNum),
        coupon_id: session.coupon_id || null,
        coupon_code: session.coupon_code || null,
        grand_total: roundMoney(grandTotalNum),
        selected_delivery_fee: roundMoney(selectedDeliveryFeeNum),
        captured_amount_paise: effectiveCapturedPaise,
        captured_currency: effectiveCurrency,
        payment_method: 'razorpay',
        razorpay_order_id: cleanRzpOrderId,
        razorpay_payment_id: cleanRzpPaymentId,
        payment_order_id: cleanPaymentOrderId,
        paid_at: paidAtIso,
        selected_carrier_id: session.selectedRate ? String(session.selectedRate.carrier_id ?? '') : null,
        selected_courier_id: session.selectedRate ? String(session.selectedRate.courier_id ?? '') : null,
        selected_product_id: session.selectedRate ? String(session.selectedRate.product_id ?? '') : null,
        selected_service_name: session.selectedRate?.service_name || null,
        notes: orderNotes,
        delivery_city: session.deliveryCity || null,
        delivery_state: session.deliveryState || null,
        recipient_name: session.recipientName || null,
        recipient_phone: session.recipientPhone || null,
        selected_rate_snapshot: session.selectedRate || null,
        shipping_rate_options: Array.isArray(session.rateList) ? session.rateList.map(({ raw, ...r }) => r) : null,
        quoted_weight_kg: session.packageWeightKg ?? null,
        package_weight_kg: session.packageWeightKg ?? null,
        package_length_cm: session.packageDimensions?.length ?? null,
        package_width_cm: session.packageDimensions?.width ?? null,
        package_height_cm: session.packageDimensions?.height ?? null,
        items: keyedItems.map((item) => ({
          product_id: item.product_id,
          product_title: String(item.product_title).trim(),
          product_image: item.product_image || null,
          variant_id: item.variant_id || null,
          variant_name: item.variant_name || 'Standard Pack',
          unit_price: roundMoney(item.unit_price),
          quantity: Number(item.quantity),
          total_price: roundMoney(item.total_price),
          shipping_weight: item.shipping_weight ?? null,
          customization_note: item.customization_note || item.customizationNote || item.instruction || item.notes || null,
          line_key: item.line_key,
        })),
      };

      const { data: rpcData, error: rpcErr } = await db.rpc('finalize_payment_order_atomic', { p_payload: rpcPayload });
      const isMissingRpc = rpcErr && (
        rpcErr.code === 'PGRST202' ||
        rpcErr.code === '42883' ||
        /finalize_payment_order_atomic/i.test(String(rpcErr.message || ''))
      );
      const requireAtomicRpc = db === supabase || process.env.NODE_ENV === 'production';

      if (rpcErr && (!isMissingRpc || requireAtomicRpc)) {
        if (cleanRzpOrderId) {
          await safeUpdatePaymentSession(cleanRzpOrderId, { last_error: rpcErr.message }, db, { preservePaid: true });
        }
        await logPaymentEvent({
          eventType: 'order_finalized',
          source,
          razorpayOrderId: cleanRzpOrderId,
          razorpayPaymentId: cleanRzpPaymentId,
          status: 'failed',
          errorMessage: rpcErr.message,
        });
        throw new Error(`Atomic payment finalization failed${isMissingRpc ? ' (Migration 38 RPC unavailable)' : ''}: ${rpcErr.message}`);
      }

      if (!rpcErr && rpcData?.order) {
        const atomicOrder = {
          ...rpcData.order,
          order_items: Array.isArray(rpcData.order_items) ? rpcData.order_items : [],
        };
        if (session && cleanRzpOrderId) {
          session.status = 'paid';
          paymentSessions.set(cleanRzpOrderId, session);
        }

        const action = rpcData.action || 'created';
        if (action === 'duplicate') {
          console.log('[ORDER FINALIZATION] Order already exists and is paid (atomic DB duplicate prevented):', atomicOrder.order_number);
          await logPaymentEvent({
            eventType: 'order_finalized',
            source,
            razorpayOrderId: cleanRzpOrderId,
            razorpayPaymentId: cleanRzpPaymentId,
            orderId: atomicOrder.id,
            status: 'duplicate',
            details: { silentRecovery: isSilentRecovery, atomicRpc: true },
          });
          return atomicOrder;
        }

        // Coupon usage is recorded transactionally inside finalize_payment_order_atomic for created & transitioned orders.
        await logPaymentEvent({
          eventType: 'order_finalized',
          source,
          razorpayOrderId: cleanRzpOrderId,
          razorpayPaymentId: cleanRzpPaymentId,
          orderId: atomicOrder.id,
          status: isSilentRecovery ? 'recovered' : 'processed',
          details: { silentRecovery: isSilentRecovery, atomicRpc: true, action },
        });

        if (!isSilentRecovery) {
          triggerEventAsync('ORDER_CONFIRMED', {
            order: atomicOrder,
            orderId: atomicOrder.id,
            orderNumber: atomicOrder.order_number,
          });
        }
        return atomicOrder;
      }

      if (isMissingRpc) {
        console.warn('[ORDER FINALIZATION] finalize_payment_order_atomic RPC not found in non-production test; using mock fallback.');
      }
    }

    // Legacy non-transactional JS fallback is strictly forbidden in production or against live Supabase
    if (db === supabase || process.env.NODE_ENV === 'production') {
      throw new Error('Legacy non-transactional order finalization fallback is disabled in production. Ensure Migration 38 is applied.');
    }

    // ── FALLBACK PATH (for pre-Migration-38 environments or isolated test DB mocks) ────────────────
    const attachMissingOrderItems = async (targetOrder) => {
      if ((!targetOrder.order_items || targetOrder.order_items.length === 0) && keyedItems.length > 0) {
        const missingItemRows = keyedItems.map((item) => ({
          order_id: targetOrder.id,
          product_id: item.product_id,
          product_title: item.product_title,
          product_image: item.product_image || null,
          variant_id: item.variant_id || null,
          variant_name: item.variant_name || 'Standard Pack',
          unit_price: roundMoney(item.unit_price),
          quantity: item.quantity,
          total_price: roundMoney(item.total_price),
          shipping_weight: item.shipping_weight || null,
          customization_note: item.customization_note || null,
          ...(item.line_key ? { line_key: item.line_key } : {}),
        }));
        const { data: attachedItems, error: attachErr } = await db.from('order_items').insert(missingItemRows).select();
        if (attachErr || !attachedItems?.length) {
          throw new Error(`Failed attaching items to existing order ${targetOrder.order_number}: ${attachErr?.message || 'no rows returned'}`);
        }
        return attachedItems;
      }
      return null;
    };

    // Idempotency check: check if order already created in Supabase
    const existingOrder = await findExistingOrderByRazorpay({ razorpay_order_id, razorpay_payment_id }, db);

    if (existingOrder) {
      const attachedItems = await attachMissingOrderItems(existingOrder);
      if (attachedItems) existingOrder.order_items = attachedItems;
      const isAlreadyPaid = String(existingOrder.payment_status || '').toLowerCase() === 'paid';

      if (isAlreadyPaid) {
        if (razorpay_order_id) {
          await safeUpdatePaymentSession(razorpay_order_id, {
            status: 'paid',
            razorpay_payment_id: razorpay_payment_id || existingOrder.razorpay_payment_id || null,
            reconciled_at: new Date().toISOString(),
            last_error: null,
          }, db);
        }
        console.log('[ORDER FINALIZATION] Order already exists and is paid (idempotent duplicate prevented):', existingOrder.order_number);
        await logPaymentEvent({
          eventType: 'order_finalized',
          source,
          razorpayOrderId: razorpay_order_id,
          razorpayPaymentId: razorpay_payment_id,
          orderId: existingOrder.id,
          status: 'duplicate',
          details: { silentRecovery: isSilentRecovery },
        });
        return existingOrder;
      }

      // Existing pending order found: update it to paid rather than returning pending status
      console.log(`[ORDER FINALIZATION] Existing pending order found: ${existingOrder.order_number}. Updating to paid...`);
      const nowIso = paidAtOverride || new Date().toISOString();
      const finalPaymentId = razorpay_payment_id || existingOrder.payment_id || razorpay_order_id;

      const updatePayload = {
        payment_status: 'paid',
        order_status: 'confirmed',
        payment_id: finalPaymentId,
        razorpay_payment_id: razorpay_payment_id || null,
        razorpay_order_id: razorpay_order_id || existingOrder.razorpay_order_id || null,
        paid_at: nowIso,
      };

      const { error: updateErr } = await safeUpdateOrder(existingOrder.id, updatePayload);
      if (updateErr) {
        console.error(`[ORDER FINALIZATION] Failed to update pending order ${existingOrder.order_number} to paid:`, updateErr.message);
        throw new Error(`Failed to update pending order to paid: ${updateErr.message}`);
      }

      existingOrder.payment_status = 'paid';
      existingOrder.order_status = 'confirmed';
      existingOrder.payment_id = finalPaymentId;
      existingOrder.razorpay_payment_id = razorpay_payment_id || existingOrder.razorpay_payment_id;
      existingOrder.razorpay_order_id = razorpay_order_id || existingOrder.razorpay_order_id;
      existingOrder.paid_at = nowIso;

      if (razorpay_order_id) {
        await safeUpdatePaymentSession(razorpay_order_id, {
          status: 'paid',
          razorpay_payment_id: razorpay_payment_id || null,
          reconciled_at: new Date().toISOString(),
          last_error: null,
        }, db);
      }

      await logPaymentEvent({
        eventType: 'order_finalized',
        source,
        razorpayOrderId: razorpay_order_id,
        razorpayPaymentId: razorpay_payment_id,
        orderId: existingOrder.id,
        status: isSilentRecovery ? 'recovered' : 'processed',
        details: { silentRecovery: isSilentRecovery },
      });

      if (!isSilentRecovery) {
        triggerEventAsync('ORDER_CONFIRMED', {
          order: existingOrder,
          orderId: existingOrder.id,
          orderNumber: existingOrder.order_number,
        });
      }

      return existingOrder;
    }

  const orderNumber = generatedOrderNumber;

  // Base order payload — includes Razorpay identifiers directly so DB unique index enforces single-order atomicity
  const baseOrderPayload = {
    order_number: orderNumber,
    user_id: session?.user_id || null,
    customer_name: session?.customerName || 'Customer',
    customer_email: session?.customerEmail || '',
    customer_phone: session?.customerPhone || '',
    shipping_address: session?.shippingAddress || '',
    pincode: session?.pincode || '',
    subtotal: roundMoney(session?.subtotal || 0),
    delivery_fee: roundMoney(session?.deliveryFee || 0),
    discount_amount: roundMoney(session?.discountAmount || 0),
    coupon_id: session?.coupon_id || null,
    coupon_code: session?.coupon_code || null,
    grand_total: roundMoney(session?.grandTotal || 0),
    payment_method: 'razorpay',
    payment_id: razorpay_payment_id || razorpay_order_id || null,
    razorpay_order_id: razorpay_order_id || null,
    razorpay_payment_id: razorpay_payment_id || null,
    paid_at: paidAtIso,
    payment_status: 'paid',
    order_status: 'confirmed',
    shipment_status: 'not_created',
    selected_carrier_id: session?.selectedRate ? String(session.selectedRate.carrier_id ?? '') : null,
    selected_courier_id: session?.selectedRate ? String(session.selectedRate.courier_id ?? '') : null,
    selected_product_id: session?.selectedRate ? String(session.selectedRate.product_id ?? '') : null,
    selected_service_name: session?.selectedRate?.service_name || null,
    selected_delivery_fee: roundMoney(session?.courierFee ?? session?.deliveryFee ?? 0),
  };

  if (!session) {
    console.error(`[ORDER FINALIZATION] ⚠️ No payment session in memory or DB for ${razorpay_order_id}.`);
  }

  let newOrder = null;

  try {
    // Resilient insert: automatically drops missing optional columns (e.g. paid_at / notes under PGRST204)
    // and catches DB unique constraint conflict (23505) on multi-instance races.
    const { data: orderRow, error: insertErr, duplicateConflict, skipped: insertSkipped } = await insertOrderResilient({
      ...baseOrderPayload,
      notes: orderNotes,
    }, db);

    if (duplicateConflict) {
      const winnerOrder = await findExistingOrderByRazorpay({ razorpay_order_id, razorpay_payment_id }, db);
      if (winnerOrder) {
        console.log('[ORDER FINALIZATION] Resolved multi-instance insert conflict idempotently:', winnerOrder.order_number);
        await safeUpdatePaymentSession(razorpay_order_id, {
          status: 'paid',
          razorpay_payment_id: razorpay_payment_id || null,
          reconciled_at: new Date().toISOString(),
          last_error: null,
        }, db);
        await logPaymentEvent({
          eventType: 'order_finalized',
          source,
          razorpayOrderId: razorpay_order_id,
          razorpayPaymentId: razorpay_payment_id,
          orderId: winnerOrder.id,
          status: 'duplicate',
          details: { resolvedVia: 'unique_constraint_23505', silentRecovery: isSilentRecovery },
        });
        return winnerOrder;
      }
    }

    if (insertErr || !orderRow) {
      console.error('[PAYMENT] Failed inserting order into Supabase:', insertErr?.message || 'no data returned');
      throw new Error(`Order database insert failed: ${insertErr?.message || 'no data returned'}`);
    }

    if (insertSkipped.length) {
      console.warn(`[ORDER FINALIZATION] Optional columns omitted on insert (run migration 37): ${insertSkipped.join(', ')}`);
    }

    newOrder = orderRow;

    // Optional columns (added by migration 15 & 23 & 25) — written separately so a missing column never
    // blocks order creation after a successful payment.
    const { skipped: skippedCols } = await safeUpdateOrder(newOrder.id, {
      paid_at: paidAtIso,
      razorpay_order_id: razorpay_order_id || null,
      razorpay_payment_id: razorpay_payment_id || null,
      delivery_city: session?.deliveryCity || null,
      delivery_state: session?.deliveryState || null,
      recipient_name: session?.recipientName || null,
      recipient_phone: session?.recipientPhone || null,
      selected_rate_snapshot: session?.selectedRate || null,
      shipping_rate_options: Array.isArray(session?.rateList) ? session.rateList.map(({ raw, ...r }) => r) : null,
      quoted_weight_kg: session?.packageWeightKg ?? null,
      package_weight_kg: session?.packageWeightKg ?? null,
      package_length_cm: session?.packageDimensions?.length ?? null,
      package_width_cm: session?.packageDimensions?.width ?? null,
      package_height_cm: session?.packageDimensions?.height ?? null,
    });
    newOrder.paid_at = newOrder.paid_at || paidAtIso;
    if (skippedCols.length) {
      console.warn(`[ORDER FINALIZATION] Columns missing in orders table (run migration scripts): ${skippedCols.join(', ')}`);
    }
    Object.assign(newOrder, {
      delivery_city: session?.deliveryCity || null,
      delivery_state: session?.deliveryState || null,
    });

    if (session?.items && session.items.length > 0) {
      // Full row including optional columns (may not exist in older DB schemas)
      const orderItemsRows = session.items.map((item) => ({
        order_id: newOrder.id,
        product_id: item.product_id,
        product_title: item.product_title,
        product_image: item.product_image || null,
        variant_id: item.variant_id || null,
        variant_name: item.variant_name,
        unit_price: item.unit_price,
        quantity: item.quantity,
        total_price: item.total_price,
        shipping_weight: item.shipping_weight || null,
        customization_note: item.customization_note || item.customizationNote || item.instruction || item.notes || null,
      }));

      // Guaranteed-only columns that always exist in the schema
      const guaranteedItemRows = session.items.map((item) => ({
        order_id: newOrder.id,
        product_id: item.product_id,
        product_title: item.product_title,
        variant_name: item.variant_name || 'Standard Pack',
        unit_price: item.unit_price,
        quantity: item.quantity,
        total_price: item.total_price,
      }));

      let { data: insertedItems, error: itemsErr } = await db
        .from('order_items')
        .insert(orderItemsRows)
        .select();

      if (itemsErr) {
        console.warn('[PAYMENT] order_items full insert failed, retrying with guaranteed columns:', itemsErr.message);
        const { data: fbItems, error: fbErr } = await db
          .from('order_items')
          .insert(guaranteedItemRows)
          .select();
        if (fbErr) {
          console.warn('[PAYMENT] order_items guaranteed insert also failed:', fbErr.message);
        }
        // Merge back optional data client-side
        insertedItems = fbItems ? fbItems.map((item, idx) => ({
          ...item,
          product_image: session.items[idx]?.product_image || null,
          variant_id: session.items[idx]?.variant_id || null,
          customization_note: session.items[idx]?.customization_note || null,
        })) : null;
      }

      // ATOMICITY ROLLBACK: If all order items inserts failed, roll back the created order row
      if (!insertedItems || insertedItems.length === 0) {
        console.error(`[PAYMENT ATOMICITY] Failed to insert order items for order ${newOrder.id}. Rolling back order row to prevent orphaned record...`);
        const { error: rollbackErr } = await (db === supabase
          ? supabase.from('orders').delete().eq('id', newOrder.id)
          : db.from('orders').delete().eq('id', newOrder.id));
        if (rollbackErr) {
          console.error(`[PAYMENT ATOMICITY] CRITICAL: Rollback delete failed for orphan order ${newOrder.id}:`, rollbackErr.message);
        }
        throw new Error(`Failed to persist order items for order ${newOrder.order_number}. Order row was safely rolled back.`);
      }

      newOrder.order_items = insertedItems;
    }

    // Record Coupon Usage safely upon successful order completion
    await recordCouponUsageForOrder(session, newOrder, db);
  } catch (e) {
    console.error('[PAYMENT] Exception creating finalized order:', e.message);
    if (razorpay_order_id) {
      await safeUpdatePaymentSession(razorpay_order_id, { last_error: e.message }, db, { preservePaid: true });
    }
    await logPaymentEvent({
      eventType: 'order_finalized',
      source,
      razorpayOrderId: razorpay_order_id,
      razorpayPaymentId: razorpay_payment_id,
      status: 'failed',
      errorMessage: e.message,
    });
    throw e; // Re-throw so verify/webhook returns 500 and can retry safely
  }

  // Made-to-order model: no numerical stock deduction on verified payment.

  // Update session status to paid
  if (session && razorpay_order_id) {
    session.status = 'paid';
    await safeUpdatePaymentSession(razorpay_order_id, {
      status: 'paid',
      razorpay_payment_id: razorpay_payment_id || null,
      reconciled_at: new Date().toISOString(),
      last_error: null,
    }, db);
  }

  if (!newOrder) {
    throw new Error('Order could not be persisted to the database after payment verification');
  }

  await logPaymentEvent({
    eventType: 'order_finalized',
    source,
    razorpayOrderId: razorpay_order_id,
    razorpayPaymentId: razorpay_payment_id,
    orderId: newOrder.id,
    status: isSilentRecovery ? 'recovered' : 'processed',
    details: { silentRecovery: isSilentRecovery },
  });

  // Asynchronously dispatch WhatsApp customer order confirmation unless suppressed (e.g. historical silent recovery)
  if (!isSilentRecovery) {
    triggerEventAsync('ORDER_CONFIRMED', {
      order: newOrder,
      orderId: newOrder.id,
      orderNumber: newOrder.order_number,
    });
  }

  return newOrder;

  } finally {
    if (lockKey) activeFinalizations.delete(lockKey);
  }
};

/**
 * 3. VERIFY RAZORPAY PAYMENT SIGNATURE & AMOUNT
 * POST /api/payments/verify
 */
export const verifyRazorpayPayment = async (req, res) => {
  try {
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature, orderId } = req.body;

    const rzpOrderId = razorpay_order_id || orderId;

    if (!rzpOrderId || !razorpay_payment_id) {
      return res.status(400).json({ success: false, message: 'Missing Razorpay order or payment details' });
    }

    const key_secret = process.env.RAZORPAY_KEY_SECRET;
    if (!key_secret) {
      console.error('[VERIFY] RAZORPAY_KEY_SECRET not configured');
      return res.status(500).json({ success: false, message: 'Payment verification not configured on server.' });
    }

    const generated_signature = crypto
      .createHmac('sha256', key_secret)
      .update(`${rzpOrderId}|${razorpay_payment_id}`)
      .digest('hex');

    if (!signaturesMatch(generated_signature, razorpay_signature)) {
      // Never log the expected signature — it is a valid credential for this order/payment pair
      console.warn('[VERIFY] Invalid Razorpay signature for order', rzpOrderId, 'payment', razorpay_payment_id);
      return res.status(400).json({
        success: false,
        code: 'INVALID_PAYMENT_SIGNATURE',
        paymentVerified: false,
        message: 'Invalid payment signature. Payment not verified.',
      });
    }

    // Finalize order into database (signature HMAC verifies payment_id belongs to rzpOrderId)
    let order;
    try {
      order = await finalizeOrderFromPayment({
        razorpay_order_id: rzpOrderId,
        razorpay_payment_id,
        paymentOrderId: rzpOrderId,
        razorpay_signature,
        source: 'verify',
      });
    } catch (finalizeErr) {
      console.error('[VERIFY] Signature verified, but order finalization is pending recovery:', rzpOrderId, finalizeErr.message);
      return res.status(500).json({
        success: false,
        code: 'ORDER_FINALIZATION_PENDING',
        signatureVerified: true,
        paymentCaptured: false,
        paymentVerified: false,
        razorpayOrderId: rzpOrderId,
        razorpayPaymentId: razorpay_payment_id,
        message: `We are still checking your payment status and confirming your order. Please do not pay again yet. If amount was debited, contact our helpline with reference ${rzpOrderId}.`,
        error: finalizeErr.message,
      });
    }

    return res.json({
      success: true,
      message: 'Payment verified and order confirmed successfully',
      orderId: order.id || order.order_number,
      orderNumber: order.order_number || null,
      order,
    });
  } catch (error) {
    console.error('Error verifying payment:', error);
    res.status(500).json({ success: false, message: 'Error verifying payment', error: error.message });
  }
};

/**
 * 3B. PAYMENT SESSION STATUS & ON-DEMAND RECOVERY CHECK
 * GET /api/payments/status/:razorpayOrderId
 */
export const getPaymentSessionStatus = async (req, res) => {
  try {
    const { razorpayOrderId } = req.params;
    if (!razorpayOrderId) {
      return res.status(400).json({ success: false, message: 'razorpayOrderId is required' });
    }

    const reqUserId = req.user ? (req.user.id || req.user._id) : null;
    const isAdmin = req.user?.role === 'admin';

    // 1. Check if order already exists in orders table
    let existingOrder = await findExistingOrderByRazorpay({ razorpay_order_id: razorpayOrderId });
    if (existingOrder) {
      if (!isAdmin && existingOrder.user_id && String(existingOrder.user_id) !== String(reqUserId)) {
        return res.status(403).json({ success: false, message: 'Access denied' });
      }
      if (String(existingOrder.payment_status || '').toLowerCase() === 'paid') {
        return res.json({
          success: true,
          finalized: true,
          status: 'paid',
          orderId: existingOrder.id,
          orderNumber: existingOrder.order_number,
        });
      }
    }

    // 2. Load session & enforce ownership
    const session = await loadSession(razorpayOrderId);
    if (!session) {
      return res.status(404).json({ success: false, finalized: false, message: 'Payment session not found' });
    }
    if (!isAdmin && session.user_id && String(session.user_id) !== String(reqUserId)) {
      return res.status(403).json({ success: false, message: 'Access denied' });
    }

    // 3. If still created, perform safe on-demand Razorpay API check to recover missed callbacks immediately
    if (session.status === 'created' && process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET) {
      try {
        const expectedPaise = Number(session.amountInPaise || Math.round(Number(session.grandTotal || 0) * 100));
        const rzpCheck = await fetchCapturedPaymentFromRazorpay(razorpayOrderId, expectedPaise);
        if (rzpCheck?.payment) {
          const recovered = await finalizeOrderFromPayment({
            razorpay_order_id: razorpayOrderId,
            razorpay_payment_id: rzpCheck.payment.id,
            paymentOrderId: rzpCheck.payment.order_id,
            capturedAmount: rzpCheck.payment.amount,
            capturedCurrency: rzpCheck.payment.currency,
            paidAtOverride: rzpCheck.payment.created_at
              ? new Date(rzpCheck.payment.created_at * 1000).toISOString()
              : null,
            sessionOverride: session,
            source: 'status_poll',
          });
          return res.json({
            success: true,
            finalized: true,
            status: 'paid',
            orderId: recovered.id,
            orderNumber: recovered.order_number,
          });
        }
      } catch (pollErr) {
        console.warn(`[PAYMENT STATUS] On-demand Razorpay check notice for ${razorpayOrderId}:`, pollErr.message);
      }
    }

    return res.json({
      success: true,
      finalized: false,
      status: session.status || 'created',
      orderId: null,
      orderNumber: null,
    });
  } catch (error) {
    console.error('Error in getPaymentSessionStatus:', error);
    return res.status(500).json({ success: false, message: 'Error checking payment status' });
  }
};

/**
 * 4. CANCEL PAYMENT SESSION (USER CLOSED / CANCELLED RAZORPAY)
 * POST /api/payments/cancel
 */
export const cancelPaymentSession = async (req, res) => {
  try {
    const { razorpay_order_id } = req.body;
    if (razorpay_order_id) {
      await setSessionStatus(razorpay_order_id, 'cancelled', {}, { preservePaid: true });
    }
    console.log('[PAYMENT SESSION CANCELLED] No order created in database for:', razorpay_order_id);
    return res.json({ success: true, message: 'Payment session marked as cancelled. No order created.' });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Error cancelling payment session' });
  }
};

/**
 * 5. FAIL PAYMENT SESSION
 * POST /api/payments/fail
 */
export const failPaymentSession = async (req, res) => {
  try {
    const { razorpay_order_id } = req.body;
    if (razorpay_order_id) {
      await setSessionStatus(razorpay_order_id, 'failed', {}, { preservePaid: true });
    }
    console.log('[PAYMENT SESSION FAILED] No order created in database for:', razorpay_order_id);
    return res.json({ success: true, message: 'Payment session marked as failed. No order created.' });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Error failing payment session' });
  }
};

/**
 * 6. RAZORPAY WEBHOOK ENDPOINT
 * POST /api/payments/webhook
 */
export const handleRazorpayWebhook = async (req, res) => {
  let parsedRzpOrderId = null;
  let parsedRzpPaymentId = null;
  let parsedEvent = 'unknown';
  const endpointPath = req.originalUrl || req.url || '/api/payments/webhook';

  try {
    const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
    const receivedSignature = req.headers['x-razorpay-signature'];

    // req.body will be a raw Buffer (due to express.raw middleware in server.js)
    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body));

    if (!webhookSecret) {
      console.error('[WEBHOOK] RAZORPAY_WEBHOOK_SECRET is not configured on server. Rejecting webhook (API key secret fallback disabled).');
      await logPaymentEvent({
        eventType: 'webhook',
        source: 'webhook',
        status: 'rejected',
        details: { endpoint: endpointPath },
        errorMessage: 'RAZORPAY_WEBHOOK_SECRET not configured',
      });
      return res.status(500).json({ status: 'server_configuration_error' });
    }
    if (!receivedSignature) {
      console.warn('[WEBHOOK] No x-razorpay-signature header received — rejecting');
      await logPaymentEvent({
        eventType: 'webhook',
        source: 'webhook',
        status: 'rejected',
        details: { endpoint: endpointPath },
        errorMessage: 'Missing x-razorpay-signature header',
      });
      return res.status(400).json({ status: 'missing_signature' });
    }

    const hmac = crypto.createHmac('sha256', webhookSecret);
    hmac.update(rawBody);
    const expectedSignature = hmac.digest('hex');

    if (!signaturesMatch(expectedSignature, receivedSignature)) {
      console.warn('[WEBHOOK] Invalid Razorpay webhook signature');
      await logPaymentEvent({
        eventType: 'webhook',
        source: 'webhook',
        status: 'rejected',
        details: { endpoint: endpointPath },
        errorMessage: 'Invalid webhook signature',
      });
      return res.status(400).json({ status: 'invalid_signature' });
    }

    // Parse the raw body as JSON for event processing
    const bodyData = Buffer.isBuffer(rawBody) ? JSON.parse(rawBody.toString('utf8')) : req.body;
    parsedEvent = bodyData.event || 'unknown';
    const payload = bodyData.payload;

    const paymentEntity = payload?.payment?.entity;
    const orderEntity = payload?.order?.entity;
    parsedRzpOrderId = paymentEntity?.order_id || orderEntity?.id || null;
    parsedRzpPaymentId = paymentEntity?.id || null;

    console.log(`[WEBHOOK RECEIVED] Endpoint: ${endpointPath} | Event: ${parsedEvent} | Order: ${parsedRzpOrderId} | Payment: ${parsedRzpPaymentId}`);

    if (parsedEvent === 'payment.captured' || parsedEvent === 'order.paid' || parsedEvent === 'payment.authorized') {
      if (orderEntity?.id && paymentEntity?.order_id && String(orderEntity.id).trim() !== String(paymentEntity.order_id).trim()) {
        const mismatchMsg = `Webhook payment/order mismatch: payment.order_id=${paymentEntity.order_id}, order.id=${orderEntity.id}`;
        console.error('[WEBHOOK]', mismatchMsg);
        await logPaymentEvent({
          eventType: parsedEvent,
          source: 'webhook',
          razorpayOrderId: parsedRzpOrderId,
          razorpayPaymentId: parsedRzpPaymentId,
          status: 'rejected',
          errorMessage: mismatchMsg,
        });
        return res.status(400).json({ status: 'payment_order_mismatch', error: mismatchMsg });
      }

      let razorpay_order_id = parsedRzpOrderId;
      let razorpay_payment_id = parsedRzpPaymentId;
      let paymentOrderId = paymentEntity?.order_id || null;
      let capturedAmount = paymentEntity?.amount || orderEntity?.amount_paid || orderEntity?.amount;
      let capturedCurrency = paymentEntity?.currency || orderEntity?.currency || 'INR';
      let paidAtOverride = paymentEntity?.created_at
        ? new Date(paymentEntity.created_at * 1000).toISOString()
        : null;

      // Never finalize an uncaptured authorized-only event without verifying capture on Razorpay
      if (parsedEvent === 'payment.authorized' && paymentEntity?.captured !== true && paymentEntity?.status !== 'captured') {
        const verified = razorpay_order_id ? await fetchCapturedPaymentFromRazorpay(razorpay_order_id) : null;
        if (!verified?.payment) {
          await logPaymentEvent({
            eventType: parsedEvent,
            source: 'webhook',
            razorpayOrderId: razorpay_order_id,
            razorpayPaymentId: razorpay_payment_id,
            status: 'received',
            details: { note: 'Awaiting capture before order finalization' },
          });
          return res.json({ status: 'awaiting_capture' });
        }
        razorpay_payment_id = verified.payment.id;
        paymentOrderId = verified.payment.order_id;
        capturedAmount = verified.payment.amount;
        capturedCurrency = verified.payment.currency;
        paidAtOverride = verified.payment.created_at ? new Date(verified.payment.created_at * 1000).toISOString() : paidAtOverride;
      }

      // If order.paid arrived without paymentEntity.id, fetch captured payment from Razorpay immediately
      if (razorpay_order_id && !razorpay_payment_id) {
        const fetched = await fetchCapturedPaymentFromRazorpay(razorpay_order_id);
        if (fetched?.payment) {
          razorpay_payment_id = fetched.payment.id;
          paymentOrderId = fetched.payment.order_id;
          capturedAmount = fetched.payment.amount;
          capturedCurrency = fetched.payment.currency;
          paidAtOverride = fetched.payment.created_at ? new Date(fetched.payment.created_at * 1000).toISOString() : paidAtOverride;
        }
      }

      if (!razorpay_order_id || !razorpay_payment_id) {
        const msg = `Webhook ${parsedEvent} could not resolve captured payment for order ${razorpay_order_id || 'unknown'}`;
        console.error('[WEBHOOK]', msg);
        await logPaymentEvent({
          eventType: parsedEvent,
          source: 'webhook',
          razorpayOrderId: razorpay_order_id,
          razorpayPaymentId: razorpay_payment_id,
          status: 'failed',
          errorMessage: msg,
        });
        // Return 500 so Razorpay retries instead of silently dropping the paid event
        return res.status(500).json({ status: 'retry_required', error: msg });
      }

      await finalizeOrderFromPayment({
        razorpay_order_id,
        razorpay_payment_id,
        paymentOrderId,
        capturedAmount,
        capturedCurrency,
        paidAtOverride,
        source: 'webhook',
      });
    } else if (parsedEvent === 'payment.failed') {
      const razorpay_order_id = paymentEntity?.order_id;
      if (razorpay_order_id) {
        // Never overwrite an already-paid session with 'failed' from an older retry attempt
        const existingPaid = await findExistingOrderByRazorpay({ razorpay_order_id });
        if (!existingPaid) {
          await setSessionStatus(razorpay_order_id, 'failed', {
            last_error: paymentEntity?.error_description || 'Payment failed',
          }, { preservePaid: true });
        }
        await logPaymentEvent({
          eventType: parsedEvent,
          source: 'webhook',
          razorpayOrderId: razorpay_order_id,
          razorpayPaymentId: paymentEntity?.id || null,
          status: 'processed',
          details: { error_code: paymentEntity?.error_code || null },
        });
      }
    }

    return res.json({ status: 'ok' });
  } catch (error) {
    console.error('Error handling Razorpay webhook:', error);
    await logPaymentEvent({
      eventType: parsedEvent,
      source: 'webhook',
      razorpayOrderId: parsedRzpOrderId,
      razorpayPaymentId: parsedRzpPaymentId,
      status: 'failed',
      errorMessage: error.message,
    });
    // Non-2xx causes Razorpay to automatically retry delivery
    return res.status(500).json({ status: 'error', error: error.message });
  }
};
