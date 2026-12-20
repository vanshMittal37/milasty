import { supabase } from '../config/supabase.js';

/**
 * Persists a structured payment/webhook/reconciliation audit event into `payment_events`
 * without ever throwing or exposing secrets so payment processing is unaffected if
 * Migration 37 has not been applied yet.
 */
export async function logPaymentEvent({
  eventType,
  source,
  razorpayOrderId = null,
  razorpayPaymentId = null,
  orderId = null,
  status,
  details = {},
  errorMessage = null,
}) {
  const safeSummary = {
    eventType,
    source,
    razorpayOrderId,
    razorpayPaymentId,
    orderId,
    status,
    ...(errorMessage ? { errorMessage } : {}),
  };
  console.log(`[PAYMENT EVENT] ${JSON.stringify(safeSummary)}`);
  if (process.env.MILASTY_SKIP_AUDIT_DB === 'true') return;

  try {
    const { error } = await supabase.from('payment_events').insert([{
      event_type: String(eventType || 'unknown'),
      source: String(source || 'system'),
      razorpay_order_id: razorpayOrderId || null,
      razorpay_payment_id: razorpayPaymentId || null,
      order_id: orderId || null,
      status: String(status || 'unknown'),
      details: details && typeof details === 'object' ? details : {},
      error_message: errorMessage ? String(errorMessage).slice(0, 1000) : null,
    }]);

    if (error) {
      const msg = String(error.message || '');
      if (!msg.includes('payment_events') && error.code !== '42P01' && error.code !== 'PGRST205') {
        console.warn('[PAYMENT EVENT] Audit insert warning:', msg);
      }
    }
  } catch {
    // Non-fatal: console audit line above already preserved trace
  }
}
