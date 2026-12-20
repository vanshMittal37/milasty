import { supabase } from '../config/supabase.js';
import {
  fetchCapturedPaymentFromRazorpay,
  findExistingOrderByRazorpay,
  finalizeOrderFromPayment,
} from '../controllers/paymentController.js';
import { safeUpdatePaymentSession } from '../utils/safeOrderUpdate.js';
import { logPaymentEvent } from '../utils/paymentAuditLog.js';

let reconciliationRunning = false;

/**
 * Periodically checks `payment_sessions` stuck in `status = 'created'` against Razorpay.
 * Automatically finalizes any captured, non-refunded INR payment whose order is missing
 * and expires abandoned unpaid sessions older than 24 hours.
 */
export async function reconcilePendingPaymentSessions({
  minAgeMinutes = 2,
  lookbackDays = 14,
  limit = 25,
  dryRun = false,
  force = false,
  suppressNotifications = false,
  sessionReader = null,
  fetchFromRazorpay = fetchCapturedPaymentFromRazorpay,
  finalizer = finalizeOrderFromPayment,
  findExistingOrder = findExistingOrderByRazorpay,
  updateSession = safeUpdatePaymentSession,
} = {}) {
  if (!force && process.env.ENABLE_PAYMENT_RECONCILIATION !== 'true') {
    return { skipped: true, reason: 'disabled_until_verified' };
  }
  if (reconciliationRunning) {
    return { skipped: true, reason: 'already_running' };
  }
  if (!sessionReader && (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET)) {
    return { skipped: true, reason: 'razorpay_not_configured' };
  }

  reconciliationRunning = true;
  const summary = {
    checked: 0,
    recovered: 0,
    alreadyFinalized: 0,
    expired: 0,
    errors: 0,
    details: [],
  };

  try {
    const now = Date.now();
    const minAgeIso = new Date(now - minAgeMinutes * 60 * 1000).toISOString();
    const lookbackIso = new Date(now - lookbackDays * 24 * 60 * 60 * 1000).toISOString();

    let sessions = [];
    let error = null;
    if (sessionReader) {
      sessions = await sessionReader({ minAgeIso, lookbackIso, limit });
    } else {
      // Include failed/cancelled sessions within lookback so earlier failed attempts
      // never prevent recovering a subsequent captured retry on the same Razorpay order.
      const resp = await supabase
        .from('payment_sessions')
        .select('razorpay_order_id, status, created_at, data')
        .in('status', ['created', 'failed', 'cancelled'])
        .lte('created_at', minAgeIso)
        .gte('created_at', lookbackIso)
        .order('created_at', { ascending: true })
        .limit(limit);
      sessions = resp.data || [];
      error = resp.error;
    }

    if (error) {
      console.warn('[PAYMENT RECONCILIATION] Query notice:', error.message);
      return summary;
    }

    for (const row of sessions || []) {
      const rzpOrderId = row.razorpay_order_id;
      const session = row.data ? { ...row.data, status: row.status } : null;
      if (!rzpOrderId || !session) continue;

      summary.checked += 1;

      try {
        // 1. Sync stale session if the order was already written to Supabase
        const existing = await findExistingOrder({ razorpay_order_id: rzpOrderId });
        if (existing && String(existing.payment_status || '').toLowerCase() === 'paid') {
          if (!dryRun) {
            await updateSession(rzpOrderId, {
              status: 'paid',
              razorpay_payment_id: existing.razorpay_payment_id || existing.payment_id || null,
              reconciled_at: new Date().toISOString(),
              last_error: null,
            });
          }
          summary.alreadyFinalized += 1;
          summary.details.push({ razorpayOrderId: rzpOrderId, action: 'synced_existing_order', orderNumber: existing.order_number });
          continue;
        }

        // 2. Ask Razorpay directly whether a payment was captured
        const expectedPaise = Number(session.amountInPaise || Math.round(Number(session.grandTotal || 0) * 100));
        const rzpCheck = await fetchFromRazorpay(rzpOrderId, expectedPaise);

        if (rzpCheck?.payment) {
          const payment = rzpCheck.payment;
          const paidAtIso = payment.created_at
            ? new Date(payment.created_at * 1000).toISOString()
            : null;
          // Suppress customer alerts automatically for stale (>6h) sessions as well as silent historical orders
          const ageMs = now - new Date(row.created_at).getTime();
          const silentRecover = suppressNotifications || ageMs > 6 * 60 * 60 * 1000;

          if (!dryRun) {
            const recoveredOrder = await finalizer({
              razorpay_order_id: rzpOrderId,
              razorpay_payment_id: payment.id,
              paymentOrderId: payment.order_id,
              capturedAmount: payment.amount,
              capturedCurrency: payment.currency,
              paidAtOverride: paidAtIso,
              sessionOverride: session,
              suppressNotifications: silentRecover,
              source: 'reconciler',
            });
            await logPaymentEvent({
              eventType: 'session_reconciled',
              source: 'reconciler',
              razorpayOrderId: rzpOrderId,
              razorpayPaymentId: payment.id,
              orderId: recoveredOrder?.id || null,
              status: 'recovered',
              details: { silentRecovery: silentRecover },
            });
          }

          summary.recovered += 1;
          summary.details.push({ razorpayOrderId: rzpOrderId, razorpayPaymentId: payment.id, action: 'recovered' });
          continue;
        }

        // 3. Expire genuinely abandoned unpaid sessions older than 24 hours
        const ageMs = now - new Date(row.created_at).getTime();
        if (ageMs > 24 * 60 * 60 * 1000 && rzpCheck?.order?.status !== 'paid' && !rzpCheck?.refundedPayment) {
          if (!dryRun) {
            await updateSession(rzpOrderId, {
              status: 'expired',
              reconciled_at: new Date().toISOString(),
            });
          }
          summary.expired += 1;
          summary.details.push({ razorpayOrderId: rzpOrderId, action: 'expired_unpaid' });
        }
      } catch (itemErr) {
        summary.errors += 1;
        summary.details.push({ razorpayOrderId: rzpOrderId, action: 'error', error: itemErr.message });
        console.error(`[PAYMENT RECONCILIATION] Error reconciling ${rzpOrderId}:`, itemErr.message);
        if (!dryRun) {
          await updateSession(rzpOrderId, { last_error: itemErr.message });
          await logPaymentEvent({
            eventType: 'session_reconciled',
            source: 'reconciler',
            razorpayOrderId: rzpOrderId,
            status: 'failed',
            errorMessage: itemErr.message,
          });
        }
      }
    }

    if (summary.recovered > 0 || summary.errors > 0) {
      console.log(`[PAYMENT RECONCILIATION] Summary: checked=${summary.checked}, recovered=${summary.recovered}, synced=${summary.alreadyFinalized}, expired=${summary.expired}, errors=${summary.errors}`);
    }
    return summary;
  } finally {
    reconciliationRunning = false;
  }
}
