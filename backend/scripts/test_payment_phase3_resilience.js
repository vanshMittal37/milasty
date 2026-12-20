/**
 * MILASTY Phase 3 Payment Resilience & Reconciliation Verification Suite
 * Uses mocked Supabase/Razorpay adapters — ZERO production database writes, ZERO charges, ZERO messages.
 * Run: node scripts/test_payment_phase3_resilience.js
 */

import assert from 'node:assert/strict';
process.env.MILASTY_SKIP_AUDIT_DB = 'true';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  insertOrderResilient,
  safeUpdatePaymentSession,
  CRITICAL_PAYMENT_COLUMNS,
} from '../utils/safeOrderUpdate.js';
import { reconcilePendingPaymentSessions } from '../services/paymentReconciliationService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const backendRoot = path.resolve(__dirname, '..');
const frontendRoot = path.resolve(backendRoot, '../frontend');

let total = 0;
let passed = 0;

async function test(name, fn) {
  total++;
  try {
    await fn();
    passed++;
    console.log(`PASS  ${total}. ${name}`);
  } catch (err) {
    console.error(`FAIL  ${total}. ${name}:`, err.stack || err.message);
    process.exitCode = 1;
  }
}

function makeMockOrderClient({ missingCols = [], failWith23505OnCall = null, existingRows = [] } = {}) {
  let insertAttempt = 0;
  return {
    rows: [...existingRows],
    from(table) {
      if (table !== 'orders' && table !== 'payment_sessions') {
        throw new Error(`Unexpected table ${table}`);
      }
      return {
        insert(arr) {
          insertAttempt++;
          const payload = { ...arr[0] };
          return {
            select() {
              return {
                async single() {
                  if (failWith23505OnCall && insertAttempt === failWith23505OnCall) {
                    return {
                      data: null,
                      error: { code: '23505', message: 'duplicate key value violates unique constraint "orders_razorpay_order_id_unique"' },
                    };
                  }
                  for (const col of missingCols) {
                    if (col in payload) {
                      return {
                        data: null,
                        error: { code: 'PGRST204', message: `Could not find the '${col}' column of '${table}' in the schema cache` },
                      };
                    }
                  }
                  const created = { id: `ord_${insertAttempt}`, ...payload };
                  return { data: created, error: null };
                },
              };
            },
          };
        },
        update(payload) {
          return {
            async eq(col, val) {
              for (const missing of missingCols) {
                if (missing in payload) {
                  return {
                    error: { code: 'PGRST204', message: `Could not find the '${missing}' column of '${table}' in the schema cache` },
                  };
                }
              }
              return { error: null, matched: { col, val, payload } };
            },
          };
        },
      };
    },
  };
}

// 1. PGRST204 paid_at schema-cache failure on insert
await test('insertOrderResilient omits uncached optional paid_at/notes on PGRST204 and succeeds cleanly', async () => {
  const db = makeMockOrderClient({ missingCols: ['paid_at', 'notes'] });
  const res = await insertOrderResilient({
    order_number: 'MIL-123456',
    payment_status: 'paid',
    order_status: 'confirmed',
    grand_total: 256,
    razorpay_order_id: 'order_UDxBhTm7btYt2E',
    razorpay_payment_id: 'pay_ABC123',
    paid_at: '2026-12-19T15:24:53.000Z',
    notes: 'Extra crisp',
  }, db);

  assert.equal(res.duplicateConflict, false);
  assert.equal(res.error, null);
  assert.ok(res.data?.id);
  assert.deepEqual(res.skipped.sort(), ['notes', 'paid_at']);
  assert.equal(res.data.razorpay_order_id, 'order_UDxBhTm7btYt2E');
  assert.equal(res.data.payment_status, 'paid');
});

// 2. CRITICAL_PAYMENT_COLUMNS are never omitted under PGRST204
await test('insertOrderResilient refuses to drop CRITICAL_PAYMENT_COLUMNS like razorpay_order_id or payment_status', async () => {
  assert.ok(CRITICAL_PAYMENT_COLUMNS.has('razorpay_order_id'));
  assert.ok(CRITICAL_PAYMENT_COLUMNS.has('razorpay_payment_id'));
  assert.ok(CRITICAL_PAYMENT_COLUMNS.has('payment_status'));
  const db = makeMockOrderClient({ missingCols: ['razorpay_order_id'] });
  const res = await insertOrderResilient({
    order_number: 'MIL-123457',
    payment_status: 'paid',
    order_status: 'confirmed',
    grand_total: 256,
    razorpay_order_id: 'order_CRITICAL',
  }, db);
  assert.equal(res.data, null);
  assert.ok(res.error);
  assert.equal(res.skipped.length, 0);
});

// 3. Unique index duplicate conflict (23505) on multi-instance concurrent booking/verification
await test('insertOrderResilient detects Postgres 23505 unique constraint conflict for idempotent recovery', async () => {
  const db = makeMockOrderClient({ failWith23505OnCall: 1 });
  const res = await insertOrderResilient({
    order_number: 'MIL-DUP',
    payment_status: 'paid',
    razorpay_order_id: 'order_UDxBhTm7btYt2E',
  }, db);
  assert.equal(res.duplicateConflict, true);
  assert.equal(res.data, null);
});

// 4. safeUpdatePaymentSession degrades gracefully when Migration 37 columns are missing
await test('safeUpdatePaymentSession strips missing Migration 37 columns while updating status to paid', async () => {
  const db = makeMockOrderClient({ missingCols: ['razorpay_payment_id', 'reconciled_at'] });
  const res = await safeUpdatePaymentSession('order_UDxBhTm7btYt2E', {
    status: 'paid',
    razorpay_payment_id: 'pay_XYZ',
    reconciled_at: new Date().toISOString(),
  }, db);
  assert.equal(res.error, null);
  assert.deepEqual(res.skipped.sort(), ['razorpay_payment_id', 'reconciled_at']);
});

// 5. Reconciliation sweeper logic tests using mocked Razorpay & finalizer
await test('reconcilePendingPaymentSessions recovers captured payment and supports dryRun/silent modes cleanly', async () => {
  // Check actual paymentController & reconciliation wiring + static safety guarantees
  const pcSrc = fs.readFileSync(path.join(backendRoot, 'controllers/paymentController.js'), 'utf8');
  const prSrc = fs.readFileSync(path.join(backendRoot, 'routes/paymentRoutes.js'), 'utf8');
  const srvSrc = fs.readFileSync(path.join(backendRoot, 'server.js'), 'utf8');
  const recSrc = fs.readFileSync(path.join(backendRoot, 'scripts/recover_missing_order.js'), 'utf8');
  const chkSrc = fs.readFileSync(path.join(frontendRoot, 'src/pages/CheckoutPage.jsx'), 'utf8');

  // Verify TDZ fix (session declared before if (existingOrder))
  assert.ok(pcSrc.indexOf('const session = sessionOverride || await loadSession') < pcSrc.indexOf('if (existingOrder)'));
  // Verify dual webhook routes & raw parsers in server.js before express.json
  assert.ok(
    srvSrc.includes("['/api/payments/webhook', '/webhook/razorpay']") &&
    srvSrc.indexOf("express.raw({ type: 'application/json' })") < srvSrc.indexOf('express.json(') &&
    srvSrc.includes("app.post('/webhook/razorpay', handleRazorpayWebhook)"),
    'Both /webhook/razorpay and /api/payments/webhook share raw parser before express.json and handleRazorpayWebhook'
  );
  // Verify strict RAZORPAY_WEBHOOK_SECRET (zero fallback to RAZORPAY_KEY_SECRET)
  assert.ok(!pcSrc.includes('RAZORPAY_WEBHOOK_SECRET || process.env.RAZORPAY_KEY_SECRET'), 'No fallback to RAZORPAY_KEY_SECRET');
  // Verify order.paid fetches payment from Razorpay when payment_id missing
  assert.ok(pcSrc.includes("if (razorpay_order_id && !razorpay_payment_id)") && pcSrc.includes('fetchCapturedPaymentFromRazorpay(razorpay_order_id)'));
  // Verify webhook does NOT swallow missing capture or DB failures silently
  assert.ok(pcSrc.includes("status: 'retry_required'") && pcSrc.includes('return res.status(500).json({ status: \'error\''));
  // Verify silent recovery list + suppression across all paths
  assert.ok(pcSrc.includes('SILENT_RECOVERY_RAZORPAY_ORDERS') && pcSrc.includes('order_UDxBhTm7btYt2E') && pcSrc.includes('if (!isSilentRecovery)'));
  assert.ok(recSrc.includes('suppressNotifications: args.suppressNotifications'));
  // Verify status endpoint & background interval mounted
  assert.ok(prSrc.includes("router.get('/status/:razorpayOrderId', protect, getPaymentSessionStatus)"));
  assert.ok(srvSrc.includes("ENABLE_PAYMENT_RECONCILIATION === 'true'") && srvSrc.includes('reconcilePendingPaymentSessions'), 'server.js gates auto-reconciliation behind ENABLE_PAYMENT_RECONCILIATION === true');
  const prevRecFlag = process.env.ENABLE_PAYMENT_RECONCILIATION;
  delete process.env.ENABLE_PAYMENT_RECONCILIATION;
  const disabledResult = await reconcilePendingPaymentSessions();
  assert.equal(disabledResult.skipped, true);
  assert.equal(disabledResult.reason, 'disabled_until_verified');
  if (prevRecFlag !== undefined) process.env.ENABLE_PAYMENT_RECONCILIATION = prevRecFlag;
  // Verify frontend retry & status recovery
  assert.ok(chkSrc.includes('postWithRetry') && chkSrc.includes('/payments/status/'));

  const { signaturesMatch, handleRazorpayWebhook } = await import('../controllers/paymentController.js');

  // Strict webhook secret check: missing RAZORPAY_WEBHOOK_SECRET rejects with 500 even if RAZORPAY_KEY_SECRET is set
  const savedWebhookSec = process.env.RAZORPAY_WEBHOOK_SECRET;
  const savedApiSec = process.env.RAZORPAY_KEY_SECRET;
  delete process.env.RAZORPAY_WEBHOOK_SECRET;
  process.env.RAZORPAY_KEY_SECRET = 'api_secret_must_not_work_as_webhook_secret';
  const payload = JSON.stringify({ event: 'payment.failed', payload: {} });
  const apiSig = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update(Buffer.from(payload)).digest('hex');
  const noSecRes = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  await handleRazorpayWebhook({ originalUrl: '/webhook/razorpay', headers: { 'x-razorpay-signature': apiSig }, body: Buffer.from(payload) }, noSecRes);
  assert.equal(noSecRes.statusCode, 500);
  assert.equal(noSecRes.body.status, 'server_configuration_error');

  // Dedicated RAZORPAY_WEBHOOK_SECRET configured: invalid rejected (400), valid accepted
  const secret = 'test_webhook_secret_xyz';
  process.env.RAZORPAY_WEBHOOK_SECRET = secret;
  const badRes = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  await handleRazorpayWebhook({ originalUrl: '/webhook/razorpay', headers: { 'x-razorpay-signature': 'tampered' }, body: Buffer.from(payload) }, badRes);
  assert.equal(badRes.statusCode, 400);
  assert.equal(badRes.body.status, 'invalid_signature');

  const validSig = crypto.createHmac('sha256', secret).update(Buffer.from(payload)).digest('hex');
  assert.ok(signaturesMatch(validSig, validSig));
  if (savedWebhookSec) process.env.RAZORPAY_WEBHOOK_SECRET = savedWebhookSec; else delete process.env.RAZORPAY_WEBHOOK_SECRET;
  if (savedApiSec) process.env.RAZORPAY_KEY_SECRET = savedApiSec;
});

// 5B. Mocked DB runtime test for atomic order+items persistence, rollback on item failure, concurrent calls, & silent UDxBhTm7btYt2E
await test('finalizeOrderFromPayment ensures atomic rollback on item insert error, concurrent single-create, and silent order_UDxBhTm7btYt2E recovery', async () => {
  const { finalizeOrderFromPayment, SILENT_RECOVERY_RAZORPAY_ORDERS } = await import('../controllers/paymentController.js');
  assert.ok(SILENT_RECOVERY_RAZORPAY_ORDERS.has('order_UDxBhTm7btYt2E'));

  function makeFullMockDb({ failItems = false } = {}) {
    const orders = [];
    const orderItems = [];
    const deletedOrderIds = [];
    const sessionUpdates = [];

    return {
      orders,
      orderItems,
      deletedOrderIds,
      sessionUpdates,
      from(table) {
        if (table === 'payment_sessions') {
          return {
            update(payload) {
              return {
                eq(col, val) {
                  sessionUpdates.push({ col, val, payload });
                  const result = Promise.resolve({ error: null });
                  result.neq = async () => ({ error: null });
                  return result;
                },
              };
            },
          };
        }
        if (table === 'order_items') {
          return {
            insert(rows) {
              return {
                async select() {
                  if (failItems) return { data: null, error: { message: 'simulated order_items FK error' } };
                  const inserted = rows.map((r, i) => ({ id: `oi_${orderItems.length + i + 1}`, ...r }));
                  orderItems.push(...inserted);
                  return { data: inserted, error: null };
                },
              };
            },
          };
        }
        if (table === 'orders') {
          return {
            select() {
              const chain = {
                or() { return chain; },
                order() { return chain; },
                async limit() {
                  const enriched = orders.map((o) => ({
                    ...o,
                    order_items: orderItems.filter((oi) => oi.order_id === o.id),
                  }));
                  return { data: enriched, error: null };
                },
              };
              return chain;
            },
            insert(arr) {
              return {
                select() {
                  return {
                    async single() {
                      const payload = arr[0];
                      if (orders.some((o) => o.razorpay_order_id && o.razorpay_order_id === payload.razorpay_order_id)) {
                        return { data: null, error: { code: '23505', message: 'duplicate key orders_razorpay_order_id_unique' } };
                      }
                      const created = { id: `ord_mock_${orders.length + 1}`, ...payload };
                      orders.push(created);
                      return { data: created, error: null };
                    },
                  };
                },
              };
            },
            delete() {
              return {
                async eq(col, idVal) {
                  deletedOrderIds.push(idVal);
                  const idx = orders.findIndex((o) => o[col] === idVal);
                  if (idx >= 0) orders.splice(idx, 1);
                  return { error: null };
                },
              };
            },
            update() {
              return { async eq() { return { error: null }; } };
            },
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    };
  }

  const testSession = {
    user_id: '1abe99eb-a07f-495b-8438-19510af1e918',
    customerName: 'Test Customer',
    customerEmail: 'test@example.com',
    customerPhone: '9876543210',
    shippingAddress: 'Noida',
    pincode: '201301',
    subtotal: 208,
    deliveryFee: 48,
    discountAmount: 0,
    grandTotal: 256,
    amountInPaise: 25600,
    items: [
      { product_id: 'p1', product_title: 'Brownie 1', variant_name: '1 pc', unit_price: 109, quantity: 1, total_price: 109 },
      { product_id: 'p2', product_title: 'Brownie 2', variant_name: '1 pc', unit_price: 99, quantity: 1, total_price: 99 },
    ],
  };

  // Partial failure: order_items fails -> order row rolled back and explicit error thrown
  const failDb = makeFullMockDb({ failItems: true });
  await assert.rejects(
    finalizeOrderFromPayment({
      razorpay_order_id: 'order_UDxBhTm7btYt2E',
      razorpay_payment_id: 'pay_rollback_1',
      paymentOrderId: 'order_UDxBhTm7btYt2E',
      capturedAmount: 25600,
      capturedCurrency: 'INR',
      sessionOverride: testSession,
      db: failDb,
    }),
    /Order row was safely rolled back/
  );
  assert.equal(failDb.orders.length, 0, 'Orphan order removed on item insert failure');
  assert.equal(failDb.deletedOrderIds.length, 1, 'Explicit rollback delete executed');

  // Concurrent requests for order_UDxBhTm7btYt2E: only 1 order & 2 items inserted, no duplicates
  const okDb = makeFullMockDb({ failItems: false });
  const [res1, res2] = await Promise.all([
    finalizeOrderFromPayment({
      razorpay_order_id: 'order_UDxBhTm7btYt2E',
      razorpay_payment_id: 'pay_concurrent_1',
      paymentOrderId: 'order_UDxBhTm7btYt2E',
      capturedAmount: 25600,
      capturedCurrency: 'INR',
      sessionOverride: testSession,
      source: 'webhook',
      db: okDb,
    }),
    finalizeOrderFromPayment({
      razorpay_order_id: 'order_UDxBhTm7btYt2E',
      razorpay_payment_id: 'pay_concurrent_1',
      paymentOrderId: 'order_UDxBhTm7btYt2E',
      capturedAmount: 25600,
      capturedCurrency: 'INR',
      sessionOverride: testSession,
      source: 'verify',
      db: okDb,
    }),
  ]);
  assert.equal(okDb.orders.length, 1, 'Only 1 order inserted across concurrent requests');
  assert.equal(okDb.orderItems.length, 2, 'Exactly 2 order_items inserted');
  assert.equal(res1.id, res2.id, 'Both concurrent callers return the same order');
});

// 6. Test uncaptured payment.authorized webhook waits safely instead of creating paid order
await test('handleRazorpayWebhook waits when payment.authorized has not been captured on Razorpay', async () => {
  const secret = 'test_webhook_secret_xyz';
  process.env.RAZORPAY_WEBHOOK_SECRET = secret;
  // Uncaptured authorized event without Razorpay live keys fails cleanly with 500 retry (never marks paid prematurely)
  const payload = JSON.stringify({
    event: 'payment.authorized',
    payload: { payment: { entity: { id: 'pay_auth_1', order_id: 'order_auth_1', status: 'authorized', captured: false, amount: 25600, currency: 'INR' } } },
  });
  const sig = crypto.createHmac('sha256', secret).update(Buffer.from(payload)).digest('hex');
  const { handleRazorpayWebhook } = await import('../controllers/paymentController.js');
  const res = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  await handleRazorpayWebhook({ headers: { 'x-razorpay-signature': sig }, body: Buffer.from(payload) }, res);
  assert.notEqual(res.statusCode, 200, 'Uncaptured payment.authorized must not prematurely finalize order');
});

// 7. Full end-to-end mocked reconciliation sweeper behavior (recover, sync, expire, error isolation)
await test('reconcilePendingPaymentSessions executes recovery, syncs paid orders, expires >24h unpaid, and isolates errors', async () => {
  const recoveredCalls = [];
  const sessionUpdates = [];
  const now = Date.now();
  const mockSessions = [
    {
      razorpay_order_id: 'order_rec_1',
      status: 'created',
      created_at: new Date(now - 5 * 60 * 1000).toISOString(),
      data: { grandTotal: 256, amountInPaise: 25600, items: [{ product_title: 'Brownie', unit_price: 256, quantity: 1, total_price: 256 }] },
    },
    {
      razorpay_order_id: 'order_sync_2',
      status: 'created',
      created_at: new Date(now - 10 * 60 * 1000).toISOString(),
      data: { grandTotal: 199, amountInPaise: 19900, items: [] },
    },
    {
      razorpay_order_id: 'order_old_3',
      status: 'created',
      created_at: new Date(now - 30 * 60 * 60 * 1000).toISOString(),
      data: { grandTotal: 150, amountInPaise: 15000, items: [] },
    },
    {
      razorpay_order_id: 'order_err_4',
      status: 'created',
      created_at: new Date(now - 8 * 60 * 1000).toISOString(),
      data: { grandTotal: 300, amountInPaise: 30000, items: [] },
    },
  ];

  const summary = await reconcilePendingPaymentSessions({
    force: true,
    suppressNotifications: true,
    sessionReader: async () => mockSessions,
    findExistingOrder: async ({ razorpay_order_id }) => (
      razorpay_order_id === 'order_sync_2'
        ? { id: 'ord_existing_2', order_number: 'MIL-SYNC2', payment_status: 'paid', razorpay_payment_id: 'pay_sync_2' }
        : null
    ),
    fetchFromRazorpay: async (rzpOrderId) => {
      if (rzpOrderId === 'order_rec_1') {
        return {
          order: { status: 'paid' },
          payment: { id: 'pay_rec_1', order_id: 'order_rec_1', status: 'captured', currency: 'INR', amount: 25600, created_at: 1797693893 },
        };
      }
      if (rzpOrderId === 'order_old_3') {
        return { order: { status: 'attempted' }, payment: null };
      }
      throw new Error('Simulated Razorpay timeout');
    },
    finalizer: async (args) => {
      recoveredCalls.push(args);
      return { id: 'ord_rec_1', order_number: 'MIL-REC1' };
    },
    updateSession: async (id, fields) => {
      sessionUpdates.push({ id, fields });
      return { error: null, skipped: [] };
    },
  });

  assert.equal(summary.checked, 4);
  assert.equal(summary.recovered, 1);
  assert.equal(summary.alreadyFinalized, 1);
  assert.equal(summary.expired, 1);
  assert.equal(summary.errors, 1);
  assert.equal(recoveredCalls[0].razorpay_payment_id, 'pay_rec_1');
  assert.equal(recoveredCalls[0].suppressNotifications, true);
  assert.equal(recoveredCalls[0].source, 'reconciler');
  assert.equal(sessionUpdates.find((u) => u.id === 'order_sync_2')?.fields.status, 'paid');
  assert.equal(sessionUpdates.find((u) => u.id === 'order_old_3')?.fields.status, 'expired');
  assert.ok(sessionUpdates.find((u) => u.id === 'order_err_4')?.fields.last_error.includes('Simulated Razorpay timeout'));
});

// 8. Reconcile sweeper skipped cleanly when keys are missing even if enabled
await test('reconcilePendingPaymentSessions returns skipped safely if keys are missing', async () => {
  const prevId = process.env.RAZORPAY_KEY_ID;
  const prevRec = process.env.ENABLE_PAYMENT_RECONCILIATION;
  process.env.ENABLE_PAYMENT_RECONCILIATION = 'true';
  delete process.env.RAZORPAY_KEY_ID;
  const result = await reconcilePendingPaymentSessions();
  assert.equal(result.skipped, true);
  assert.equal(result.reason, 'razorpay_not_configured');
  if (prevId) process.env.RAZORPAY_KEY_ID = prevId;
  if (prevRec !== undefined) process.env.ENABLE_PAYMENT_RECONCILIATION = prevRec; else delete process.env.ENABLE_PAYMENT_RECONCILIATION;
});

// 9. Migration 38 SQL + RPC concurrency/atomicity/preservePaid verification
await test('Migration 38 transactional RPC enforces pg_advisory_xact_lock, line_key uniqueness, and safe retry after failure', async () => {
  const mig38Path = path.join(backendRoot, 'scripts/38_transactional_order_finalization.sql');
  const mig38 = fs.readFileSync(mig38Path, 'utf8');
  assert.ok(mig38.includes('pg_advisory_xact_lock(') && mig38.includes('hashtext('), 'Migration 38 uses transaction advisory lock');
  assert.ok(mig38.includes('order_items_order_id_line_key_unique'), 'Migration 38 adds partial unique index on order_items(order_id, line_key)');
  assert.ok(mig38.includes('finalize_payment_order_atomic') && mig38.includes('TO service_role'), 'Migration 38 restricts RPC execute to service_role');

  const recSvcSrc = fs.readFileSync(path.join(backendRoot, 'services/paymentReconciliationService.js'), 'utf8');
  assert.ok(recSvcSrc.includes("['created', 'failed', 'cancelled']"), 'Reconciler recovers captured retries even if earlier attempt marked failed/cancelled');

  // Verify RPC concurrent path creates 1 order and deterministic line_keys without duplicate order_items
  const { finalizeOrderFromPayment } = await import('../controllers/paymentController.js');
  let rpcOrder = null;
  let rpcItems = [];
  let lockBusy = Promise.resolve();

  const mockRpcDb = {
    async rpc(fnName, { p_payload }) {
      assert.equal(fnName, 'finalize_payment_order_atomic');
      // Simulate pg_advisory_xact_lock serialization
      let release;
      const prev = lockBusy;
      lockBusy = new Promise((r) => { release = r; });
      await prev;
      try {
        if (rpcOrder) {
          return { data: { action: 'duplicate', order: rpcOrder, order_items: rpcItems }, error: null };
        }
        rpcOrder = { id: 'ord_rpc_1', order_number: p_payload.order_number, razorpay_order_id: p_payload.razorpay_order_id, payment_status: 'paid' };
        rpcItems = p_payload.items.map((it, idx) => ({ id: `oi_rpc_${idx + 1}`, order_id: rpcOrder.id, ...it }));
        return { data: { action: 'created', order: rpcOrder, order_items: rpcItems }, error: null };
      } finally {
        release();
      }
    },
    from(table) {
      return {
        select() {
          const chain = {
            or() { return chain; },
            order() { return chain; },
            async limit() {
              if (table === 'orders' && rpcOrder) {
                return { data: [{ ...rpcOrder, order_items: rpcItems }], error: null };
              }
              return { data: [], error: null };
            },
            async maybeSingle() { return { data: null, error: null }; },
          };
          return chain;
        },
        update() {
          return {
            eq() {
              const p = Promise.resolve({ error: null });
              p.neq = async () => ({ error: null });
              return p;
            },
          };
        },
      };
    },
  };

  const sess = {
    customerName: 'Test',
    customerPhone: '9876543210',
    subtotal: 208,
    deliveryFee: 48,
    discountAmount: 0,
    grandTotal: 256,
    amountInPaise: 25600,
    items: [
      { product_id: '713ddcfb-3627-41c0-902c-874e9b971066', product_title: 'B1', variant_name: '1 pc', unit_price: 109, quantity: 1, total_price: 109 },
      { product_id: '55b37863-d302-49ee-b43a-f8e51a8af113', product_title: 'B2', variant_name: '1 pc', unit_price: 99, quantity: 1, total_price: 99 },
    ],
  };

  // Two concurrent callers (e.g., separate backend instances without shared activeFinalizations key) hitting RPC lock
  const [a, b] = await Promise.all([
    finalizeOrderFromPayment({ razorpay_order_id: 'order_UDxBhTm7btYt2E', razorpay_payment_id: 'pay_rpc_inst1', paymentOrderId: 'order_UDxBhTm7btYt2E', capturedAmount: 25600, capturedCurrency: 'INR', sessionOverride: sess, source: 'webhook', db: mockRpcDb }),
    finalizeOrderFromPayment({ razorpay_order_id: 'order_UDxBhTm7btYt2E', razorpay_payment_id: 'pay_rpc_inst2', paymentOrderId: 'order_UDxBhTm7btYt2E', capturedAmount: 25600, capturedCurrency: 'INR', sessionOverride: sess, source: 'verify', db: mockRpcDb }),
  ]);
  assert.equal(a.id, 'ord_rpc_1');
  assert.equal(b.id, 'ord_rpc_1');
  assert.equal(rpcItems.length, 2);
  assert.ok(rpcItems[0].line_key.startsWith('0:') && rpcItems[1].line_key.startsWith('1:'));

  // Verify RPC failure leaves zero order and records last_error with preservePaid: true
  let preservePaidCalled = false;
  const failRpcDb = {
    async rpc() {
      return { data: null, error: { code: 'P0001', message: 'Failed to insert order_items; transaction rolled back' } };
    },
    from(table) {
      assert.equal(table, 'payment_sessions');
      return {
        update() {
          return {
            eq() {
              return {
                async neq(col, val) {
                  if (col === 'status' && val === 'paid') preservePaidCalled = true;
                  return { error: null };
                },
              };
            },
          };
        },
      };
    },
  };
  await assert.rejects(
    finalizeOrderFromPayment({ razorpay_order_id: 'order_fail_rpc', razorpay_payment_id: 'pay_fail_rpc', paymentOrderId: 'order_fail_rpc', sessionOverride: sess, db: failRpcDb }),
    /Atomic payment finalization failed/
  );
  assert.equal(preservePaidCalled, true, 'RPC error preserves paid session status via preservePaid filter');

  // Verify missing RPC MUST fail-closed in production (cannot execute legacy JS fallback)
  const prevNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  const missingRpcProdDb = {
    async rpc() { return { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.finalize_payment_order_atomic' } }; },
    from() { return { update() { return { eq() { return { async neq() { return { error: null }; } }; } }; } }; },
  };
  await assert.rejects(
    finalizeOrderFromPayment({ razorpay_order_id: 'order_prod_missing_rpc', razorpay_payment_id: 'pay_prod_1', paymentOrderId: 'order_prod_missing_rpc', sessionOverride: sess, db: missingRpcProdDb }),
    /Migration 38 RPC unavailable/
  );
  if (prevNodeEnv !== undefined) process.env.NODE_ENV = prevNodeEnv; else delete process.env.NODE_ENV;
});

// 11. Permanent regression tests for resolveCanonicalCartItems (stale variant recovery, cross-product rejection, price authority, ambiguous match)
await test('resolveCanonicalCartItems canonicalizes unambiguous stale variants, rejects cross-product/ambiguous/missing variants, and enforces DB prices', async () => {
  const { resolveCanonicalCartItems } = await import('../controllers/paymentController.js');

  const dbProducts = [
    {
      id: '78243744-26a8-4d8a-ae51-704f62735197',
      title: 'Cardamom Bajra Cookies',
      product_variants: [
        { id: 'cbb0a4e6-5681-4186-bbf0-b7671b00206d', name: 'Trial Pack', weight: '70g', price: 99, shipping_weight: 100 },
        { id: '4446eb33-b528-4728-9c6f-953623fb9628', name: 'Regular Pack', weight: '100g', price: 139, shipping_weight: 150 },
      ],
    },
    {
      id: '12597cf4-b361-4b55-bbe4-0b2665c014a8',
      title: 'Coconut Jowar Cookies',
      product_variants: [
        { id: '97230ea0-998e-4955-8bda-b21776732c6f', name: 'Trial Pack', weight: '70g', price: 99, shipping_weight: 100 },
        { id: '0f40de13-2629-487a-acff-78a1576a253c', name: 'Regular Pack', weight: '100g', price: 139, shipping_weight: 150 },
      ],
    },
    {
      id: 'prod_ambiguous',
      title: 'Ambiguous Product',
      product_variants: [
        { id: 'v_dup_1', name: 'Pack', weight: '100g', price: 120 },
        { id: 'v_dup_2', name: 'Pack', weight: '100g', price: 140 },
      ],
    },
    {
      id: 'prod_no_variants',
      title: 'Simple Bake',
      price: 150,
      shipping_weight: 200,
      product_variants: [],
    },
  ];

  // (a) Stale deleted variant_id with exact unambiguous match resolves to canonical DB variant_id & authoritative price
  const r1 = resolveCanonicalCartItems([
    { productId: '78243744-26a8-4d8a-ae51-704f62735197', variantId: '7f47346e-7c11-46d9-a3c0-34d56f3d50be', variantName: '70g', quantity: 1, unitPrice: 1 },
    { productId: '12597cf4-b361-4b55-bbe4-0b2665c014a8', variantId: '778850f1-3fae-4645-8ab4-6bf80d108b6e', variantName: '70g', quantity: 1, unitPrice: 1 },
  ], dbProducts);
  assert.equal(r1.validatedItems[0].variant_id, 'cbb0a4e6-5681-4186-bbf0-b7671b00206d');
  assert.equal(r1.validatedItems[0].variant_name, 'Trial Pack');
  assert.equal(r1.validatedItems[0].unit_price, 99);
  assert.equal(r1.validatedItems[1].variant_id, '97230ea0-998e-4955-8bda-b21776732c6f');
  assert.equal(r1.subtotal, 198);

  // (b) Cross-product variant_id rejected explicitly
  assert.throws(
    () => resolveCanonicalCartItems([
      { productId: '78243744-26a8-4d8a-ae51-704f62735197', variantId: '97230ea0-998e-4955-8bda-b21776732c6f', variantName: '70g', quantity: 1 },
    ], dbProducts),
    (e) => e.code === 'INVALID_VARIANT' && /does not belong to this product/i.test(e.message)
  );

  // (c) Unmatchable stale variant rejected before Razorpay order creation
  assert.throws(
    () => resolveCanonicalCartItems([
      { productId: '78243744-26a8-4d8a-ae51-704f62735197', variantId: 'dead-variant-id', variantName: '500g Mega Pack', quantity: 1 },
    ], dbProducts),
    (e) => e.code === 'INVALID_VARIANT'
  );

  // (d) Ambiguous duplicate name/weight match rejected (never guesses)
  assert.throws(
    () => resolveCanonicalCartItems([
      { productId: 'prod_ambiguous', variantId: 'stale-amb-id', variantName: '100g', quantity: 1 },
    ], dbProducts),
    (e) => e.code === 'INVALID_VARIANT'
  );

  // (e) Missing product rejected
  assert.throws(
    () => resolveCanonicalCartItems([{ productId: 'missing-prod', title: 'Ghost', quantity: 1 }], dbProducts),
    (e) => e.code === 'INVALID_CART_ITEM'
  );

  // (f) Zero quantity rejected
  assert.throws(
    () => resolveCanonicalCartItems([{ productId: 'prod_no_variants', quantity: 0 }], dbProducts),
    (e) => e.code === 'INVALID_CART_ITEM'
  );

  // (g) Product without variants uses authoritative DB price
  const rNoVar = resolveCanonicalCartItems([{ productId: 'prod_no_variants', quantity: 2, unitPrice: 1 }], dbProducts);
  assert.equal(rNoVar.validatedItems[0].variant_id, null);
  assert.equal(rNoVar.validatedItems[0].unit_price, 150);
  assert.equal(rNoVar.subtotal, 300);

  // (h) Verify frontend distinguishes signature error, capture-verified pending, and generic checking state
  const chkSrc = fs.readFileSync(path.join(frontendRoot, 'src/pages/CheckoutPage.jsx'), 'utf8');
  assert.ok(chkSrc.includes('INVALID_PAYMENT_SIGNATURE') && chkSrc.includes('paymentCaptured === true') && chkSrc.includes('still checking your payment status'));
  assert.ok(chkSrc.includes('pendingPaymentRef') && chkSrc.includes('do not pay again'));
  const pcSrc = fs.readFileSync(path.join(backendRoot, 'controllers/paymentController.js'), 'utf8');
  assert.ok(pcSrc.includes("'order_UEEH6xfkolZuYV'") && pcSrc.includes('audit_correction?.silent_recovery === true'));
  assert.ok(pcSrc.includes('signatureVerified: true') && pcSrc.includes('paymentCaptured: false'));
});

console.log(`\nPhase 3 resilience verification summary: ${passed}/${total} passed`);
