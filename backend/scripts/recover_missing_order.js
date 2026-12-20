/**
 * Safe Razorpay Captured-Payment Order Recovery Script
 *
 * Default mode is --dry-run (strictly read-only; zero DB writes, zero WhatsApp messages).
 * Pass --execute explicitly after verifying dry-run output and configuring live Razorpay keys.
 *
 * Usage:
 *   node scripts/recover_missing_order.js --order-id order_UDxBhTm7btYt2E --dry-run
 *   node scripts/recover_missing_order.js --order-id order_UDxBhTm7btYt2E --execute
 */

import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import Razorpay from 'razorpay';
import { supabase } from '../config/supabase.js';
import { finalizeOrderFromPayment } from '../controllers/paymentController.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const parseArgs = (argv) => {
  const args = { orderId: 'order_UDxBhTm7btYt2E', execute: false, dryRun: true, suppressNotifications: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--execute') {
      args.execute = true;
      args.dryRun = false;
    } else if (a === '--dry-run') {
      args.execute = false;
      args.dryRun = true;
    } else if (a === '--notify') {
      args.suppressNotifications = false;
    } else if (a === '--silent') {
      args.suppressNotifications = true;
    } else if (a === '--order-id' && argv[i + 1]) {
      args.orderId = argv[++i].trim();
    }
  }
  return args;
};

/**
 * Queries Razorpay directly for order and payment entities and enforces captured,
 * non-refunded, INR currency, order linkage, and exact expected paise checks.
 */
async function fetchAndVerifyRazorpayPayment(razorpayOrderId, expectedAmountPaise) {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keyId || !keySecret) {
    throw new Error('RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET must be set.');
  }

  const keyMode = keyId.startsWith('rzp_live_') ? 'LIVE' : keyId.startsWith('rzp_test_') ? 'TEST' : 'UNKNOWN';
  const rzp = new Razorpay({ key_id: keyId, key_secret: keySecret });

  let rzpOrder;
  let paymentsResp;
  try {
    rzpOrder = await rzp.orders.fetch(razorpayOrderId);
    paymentsResp = await rzp.orders.fetchPayments(razorpayOrderId);
  } catch (err) {
    const desc = err?.error?.description || err?.message || JSON.stringify(err);
    const code = err?.statusCode || 'UNKNOWN';
    const e = new Error(`Razorpay API error (${code}, keyMode=${keyMode}): ${desc}`);
    e.code = code;
    e.keyMode = keyMode;
    throw e;
  }

  const payments = Array.isArray(paymentsResp?.items) ? paymentsResp.items : [];
  const capturedMatches = payments.filter(
    (p) =>
      p.order_id === razorpayOrderId &&
      p.status === 'captured' &&
      String(p.currency || '').toUpperCase() === 'INR'
  );

  if (capturedMatches.length === 0) {
    throw new Error(
      `No captured INR payment found in Razorpay for ${razorpayOrderId}. Payments seen: ${JSON.stringify(
        payments.map((p) => ({ id: p.id, status: p.status, amount: p.amount, currency: p.currency }))
      )}`
    );
  }
  if (capturedMatches.length > 1) {
    throw new Error(
      `Multiple captured payments found for ${razorpayOrderId}: ${capturedMatches.map((p) => p.id).join(', ')}. Resolve manually.`
    );
  }

  const payment = capturedMatches[0];

  if (Number(payment.amount) !== Number(expectedAmountPaise)) {
    throw new Error(
      `Captured amount mismatch: expected ${expectedAmountPaise} paise, Razorpay returned ${payment.amount} paise`
    );
  }
  if (Number(payment.amount_refunded || 0) > 0 || (payment.refund_status && payment.refund_status !== 'null')) {
    throw new Error(
      `Payment ${payment.id} has refund activity (amount_refunded=${payment.amount_refunded}, refund_status=${payment.refund_status}). Refusing recovery.`
    );
  }

  return {
    keyMode,
    rzpOrder: {
      id: rzpOrder.id,
      status: rzpOrder.status,
      amount: rzpOrder.amount,
      amount_paid: rzpOrder.amount_paid,
      currency: rzpOrder.currency,
    },
    payment: {
      id: payment.id,
      order_id: payment.order_id,
      status: payment.status,
      captured: payment.captured,
      amount: payment.amount,
      currency: payment.currency,
      method: payment.method,
      amount_refunded: payment.amount_refunded || 0,
      refund_status: payment.refund_status || null,
      created_at: payment.created_at ? new Date(payment.created_at * 1000).toISOString() : null,
    },
  };
}

/**
 * Checks orders table across all payment identifiers (and same-user total/window) to prevent duplicates.
 */
async function findExistingOrders({ razorpayOrderId, razorpayPaymentId = null, userId = null, grandTotal = null }) {
  const orConds = [
    `razorpay_order_id.eq.${razorpayOrderId}`,
    `payment_id.eq.${razorpayOrderId}`,
  ];
  if (razorpayPaymentId) {
    orConds.push(`razorpay_payment_id.eq.${razorpayPaymentId}`);
    orConds.push(`payment_id.eq.${razorpayPaymentId}`);
  }

  const { data: exactMatches, error: exactErr } = await supabase
    .from('orders')
    .select('id, order_number, order_status, payment_status, payment_id, razorpay_order_id, razorpay_payment_id, grand_total, created_at')
    .or(orConds.join(','));

  if (exactErr) {
    throw new Error(`Order duplicate check failed: ${exactErr.message}`);
  }

  let heuristicMatches = [];
  if (userId && grandTotal !== null) {
    const { data: byUser } = await supabase
      .from('orders')
      .select('id, order_number, order_status, payment_status, payment_id, razorpay_order_id, grand_total, created_at')
      .eq('user_id', userId)
      .eq('grand_total', grandTotal);
    heuristicMatches = byUser || [];
  }

  return {
    exactMatches: exactMatches || [],
    heuristicMatches,
  };
}

/**
 * Validates foreign-key references stored inside payment_sessions before attempting recovery.
 */
async function validateSessionReferences(session) {
  const items = Array.isArray(session.items) ? session.items : [];
  if (items.length === 0) {
    throw new Error('payment_sessions.data.items is empty — cannot create order without items.');
  }

  let userExists = false;
  if (session.user_id) {
    const { data: userRow } = await supabase.from('users').select('id').eq('id', session.user_id).maybeSingle();
    userExists = Boolean(userRow?.id);
  }

  const productIds = [...new Set(items.map((i) => i.product_id).filter(Boolean))];
  const { data: products } = await supabase.from('products').select('id, title').in('id', productIds);
  const foundProductIds = new Set((products || []).map((p) => p.id));

  const missingProducts = productIds.filter((id) => !foundProductIds.has(id));
  if (missingProducts.length > 0) {
    throw new Error(`Referenced product(s) missing from DB: ${missingProducts.join(', ')}`);
  }

  return { userExists, productCount: foundProductIds.size, itemCount: items.length };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const modeLabel = args.dryRun ? 'DRY-RUN (READ-ONLY)' : 'EXECUTE (LIVE WRITE)';

  console.log(`\n=============================================================`);
  console.log(`MILASTY CAPTURED PAYMENT RECOVERY — ${modeLabel}`);
  console.log(`Target Razorpay Order ID: ${args.orderId}`);
  console.log(`=============================================================\n`);

  // 1. Fetch payment_sessions record
  const { data: sessionRow, error: sessionErr } = await supabase
    .from('payment_sessions')
    .select('razorpay_order_id, status, created_at, updated_at, data')
    .eq('razorpay_order_id', args.orderId)
    .maybeSingle();

  if (sessionErr) throw new Error(`Failed reading payment_sessions: ${sessionErr.message}`);
  if (!sessionRow || !sessionRow.data) {
    throw new Error(`No payment_sessions record found for ${args.orderId}`);
  }

  const session = { ...sessionRow.data, status: sessionRow.status || sessionRow.data.status };
  const expectedAmountPaise = Number(session.amountInPaise || Math.round(Number(session.grandTotal || 0) * 100));

  console.log('[1/5] Payment Session Found:', {
    razorpay_order_id: sessionRow.razorpay_order_id,
    status: sessionRow.status,
    created_at: sessionRow.created_at,
    updated_at: sessionRow.updated_at,
    user_id: session.user_id,
    subtotal: session.subtotal,
    deliveryFee: session.deliveryFee,
    discountAmount: session.discountAmount,
    grandTotal: session.grandTotal,
    amountInPaise: expectedAmountPaise,
    pincode: session.pincode,
    selectedService: session.selectedRate?.service_name || null,
    items: (session.items || []).map((i) => ({
      product_id: i.product_id,
      product_title: i.product_title,
      variant_name: i.variant_name,
      unit_price: i.unit_price,
      quantity: i.quantity,
      total_price: i.total_price,
    })),
  });

  // 2. Verify live payment details from Razorpay
  let rzpVerification = null;
  let rzpError = null;
  try {
    rzpVerification = await fetchAndVerifyRazorpayPayment(args.orderId, expectedAmountPaise);
    console.log('\n[2/5] Razorpay Live Payment Verified:', rzpVerification);
  } catch (err) {
    rzpError = err;
    if (!args.dryRun) {
      throw err; // Fail-closed before any DB mutation in --execute mode
    }
    console.warn('\n[2/5] Razorpay Live Verification Skipped/Deferred in Dry-Run:', err.message);
  }

  // 3. Check duplicate orders across all identifier columns
  const dupReport = await findExistingOrders({
    razorpayOrderId: args.orderId,
    razorpayPaymentId: rzpVerification?.payment?.id || null,
    userId: session.user_id || null,
    grandTotal: session.grandTotal ?? null,
  });
  console.log('\n[3/5] Duplicate Order Check:', {
    exactMatchCount: dupReport.exactMatches.length,
    sameUserSameAmountCount: dupReport.heuristicMatches.length,
    exactMatches: dupReport.exactMatches,
  });

  if (dupReport.exactMatches.length > 0) {
    console.log('\n⚠️ Existing order already exists in DB — aborting creation cleanly (idempotent no-op).');
    return;
  }

  // 4. Validate DB foreign keys & notifications state
  const refCheck = await validateSessionReferences(session);
  const { data: existingNotifs } = await supabase
    .from('whatsapp_notifications')
    .select('id, event_type, status, order_id, reference_id, created_at')
    .or(`reference_id.eq.${args.orderId},message_body.ilike.%${args.orderId}%`);

  console.log('\n[4/5] Foreign Keys & Notification Pre-Check:', {
    ...refCheck,
    priorMatchingNotifications: (existingNotifs || []).length,
  });

  // 5. Execute or preview finalization
  const paidAtIso = rzpVerification?.payment?.created_at || sessionRow.created_at || null;
  if (args.dryRun) {
    console.log('\n[5/5] DRY-RUN PLAN (no database changes made):');
    console.log('  - Would call finalizeOrderFromPayment() with:');
    console.log('    * razorpay_order_id:', args.orderId);
    console.log('    * razorpay_payment_id:', rzpVerification?.payment?.id || '<fetched from live Razorpay on --execute>');
    console.log('    * capturedAmount:', rzpVerification?.payment?.amount || expectedAmountPaise);
    console.log('    * capturedCurrency:', rzpVerification?.payment?.currency || 'INR');
    console.log('    * paidAtOverride:', paidAtIso);
    console.log('    * suppressNotifications:', args.suppressNotifications);
    console.log('    * sessionOverride: payment_sessions.data (subtotal ₹' + session.subtotal + ', delivery ₹' + session.deliveryFee + ', grandTotal ₹' + session.grandTotal + ')');
    console.log('  - Would insert 1 row into orders (payment_status="paid", order_status="confirmed", shipment_status="not_created")');
    console.log(`  - Would insert ${refCheck.itemCount} row(s) into order_items`);
    console.log('  - Would update payment_sessions.status -> "paid"');
    console.log('  - WhatsApp customer notifications:', args.suppressNotifications ? 'SUPPRESSED (silent recovery)' : 'ENABLED');
    if (rzpError) {
      console.log('\n  NOTE: Re-run with live RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET + --execute after approval.');
    }
    console.log('\nDRY-RUN COMPLETED SAFELY WITH ZERO WRITES.');
    return;
  }

  // Double-check Razorpay verification is present before executing writes
  if (!rzpVerification?.payment?.id) {
    throw new Error('Cannot execute recovery without verified live Razorpay payment details.');
  }

  const recoveredOrder = await finalizeOrderFromPayment({
    razorpay_order_id: args.orderId,
    razorpay_payment_id: rzpVerification.payment.id,
    paymentOrderId: rzpVerification.payment.order_id,
    capturedAmount: rzpVerification.payment.amount,
    capturedCurrency: rzpVerification.payment.currency,
    paidAtOverride: paidAtIso,
    suppressNotifications: args.suppressNotifications,
    source: 'recovery',
    sessionOverride: session,
  });

  console.log('\n[5/5] ✅ RECOVERY SUCCEEDED:', {
    orderId: recoveredOrder.id,
    orderNumber: recoveredOrder.order_number,
    paymentStatus: recoveredOrder.payment_status,
    orderStatus: recoveredOrder.order_status,
    grandTotal: recoveredOrder.grand_total,
    itemCount: (recoveredOrder.order_items || []).length,
  });
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('\n❌ RECOVERY SCRIPT FAILED:', err.message);
    process.exit(1);
  });
