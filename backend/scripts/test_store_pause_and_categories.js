/**
 * MILASTY Store Pause Mode & Category Reorder Verification Suite
 * Uses isolated/mocked DB adapters — ZERO production writes, ZERO charges, ZERO WhatsApp sends.
 * Run: node scripts/test_store_pause_and_categories.js
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.MILASTY_SKIP_AUDIT_DB = 'true';

import {
  DEFAULT_PAUSE_MESSAGE,
  MAX_PAUSE_MESSAGE_LENGTH,
  sanitizePauseMessage,
  validateAvailabilityUpdate,
  getStoreAvailability,
  checkOrderAcceptance,
  updateStoreAvailability,
} from '../services/storeAvailabilityService.js';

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

function makeMockAvailabilityDb(initialRow = null, forceError = null) {
  let row = initialRow ? { ...initialRow } : null;
  return {
    getRow: () => row,
    from(table) {
      assert.equal(table, 'store_availability_settings');
      return {
        select() {
          return {
            eq() {
              return {
                async maybeSingle() {
                  if (forceError) return { data: null, error: forceError };
                  return { data: row ? { ...row } : null, error: null };
                },
              };
            },
          };
        },
        upsert(payload) {
          row = { ...payload };
          return {
            select() {
              return {
                async single() {
                  if (forceError) return { data: null, error: forceError };
                  return { data: { ...row }, error: null };
                },
              };
            },
          };
        },
      };
    },
  };
}

// 1. Store accepts orders by default
await test('Store accepts orders by default when row is empty or migration pending', async () => {
  const dbEmpty = makeMockAvailabilityDb(null);
  const state = await getStoreAvailability(dbEmpty);
  assert.equal(state.ordersPaused, false);
  assert.equal(state.pauseMessage, DEFAULT_PAUSE_MESSAGE);

  const check = await checkOrderAcceptance(dbEmpty);
  assert.equal(check.allowed, true);
  assert.equal(check.ordersPaused, false);

  const dbMissingTable = makeMockAvailabilityDb(null, { code: 'PGRST205', message: "Could not find the table 'public.store_availability_settings'" });
  const fallback = await getStoreAvailability(dbMissingTable);
  assert.equal(fallback.ordersPaused, false);
  assert.equal(fallback.migrationPending, true);
});

// 2-4. Admin can enable pause mode, update custom message, and disable pause mode
await test('Admin can enable pause mode, customize message, persist, and resume orders', async () => {
  const db = makeMockAvailabilityDb({
    id: 1,
    orders_paused: false,
    pause_message: DEFAULT_PAUSE_MESSAGE,
    updated_at: '2026-12-20T10:00:00.000Z',
    updated_by: null,
  });

  const savedPaused = await updateStoreAvailability({
    ordersPaused: true,
    pauseMessage: 'Kitchen break until Monday! Thank you for waiting.',
    updatedBy: 'admin@milasty.in',
  }, db);
  assert.equal(savedPaused.ordersPaused, true);
  assert.equal(savedPaused.pauseMessage, 'Kitchen break until Monday! Thank you for waiting.');
  assert.equal(savedPaused.updatedBy, 'admin@milasty.in');

  // Verify persistence across a fresh read (simulates backend restart / multi-instance)
  const freshRead = await getStoreAvailability(db);
  assert.equal(freshRead.ordersPaused, true);
  assert.equal(freshRead.pauseMessage, 'Kitchen break until Monday! Thank you for waiting.');

  const blocked = await checkOrderAcceptance(db);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.status, 409);
  assert.equal(blocked.code, 'STORE_ORDERS_PAUSED');
  assert.equal(blocked.message, 'Kitchen break until Monday! Thank you for waiting.');

  // Resume orders
  await updateStoreAvailability({
    ordersPaused: false,
    pauseMessage: savedPaused.pauseMessage,
    updatedBy: 'admin@milasty.in',
  }, db);
  const resumedCheck = await checkOrderAcceptance(db);
  assert.equal(resumedCheck.allowed, true);
  assert.equal(resumedCheck.ordersPaused, false);
});

// 5. Validation & XSS sanitization
await test('Validation rejects non-boolean status, empty paused message, over-length text, and strips HTML/script tags', async () => {
  assert.equal(validateAvailabilityUpdate({ ordersPaused: 'yes', pauseMessage: 'hi' }).valid, false);
  assert.equal(validateAvailabilityUpdate({ ordersPaused: true, pauseMessage: '   ' }).valid, false);
  assert.equal(validateAvailabilityUpdate({ ordersPaused: true, pauseMessage: 'x'.repeat(MAX_PAUSE_MESSAGE_LENGTH + 1) }).valid, false);

  const xss = sanitizePauseMessage('<script>alert(1)</script><b>Back soon</b> <img src=x onerror=alert(2)>!');
  assert.ok(!xss.includes('<script>') && !xss.includes('<img') && !xss.includes('<b>'));
  assert.equal(xss, 'Back soon !');

  const validated = validateAvailabilityUpdate({ ordersPaused: true, pauseMessage: '<script>evil()</script>Taking a quick break' });
  assert.equal(validated.valid, true);
  assert.equal(validated.pauseMessage, 'Taking a quick break');
});

// 6. API error fails closed (503) instead of blindly allowing new orders
await test('Unexpected DB error during checkOrderAcceptance fails closed with HTTP 503', async () => {
  const dbDown = makeMockAvailabilityDb(null, { code: '08006', message: 'connection failure' });
  const check = await checkOrderAcceptance(dbDown);
  assert.equal(check.allowed, false);
  assert.equal(check.status, 503);
  assert.equal(check.code, 'STORE_AVAILABILITY_UNAVAILABLE');
});

// 7. Security, route wiring, payment safety & category reorder static verification
await test('Routes protect admin endpoints, enforce pause ONLY on new order/payment initiation, and never block webhooks/verify/reconciler', async () => {
  const serverSrc = fs.readFileSync(path.join(backendRoot, 'server.js'), 'utf8');
  const storeRoutesSrc = fs.readFileSync(path.join(backendRoot, 'routes/storeAvailabilityRoutes.js'), 'utf8');
  const orderCtrlSrc = fs.readFileSync(path.join(backendRoot, 'controllers/orderController.js'), 'utf8');
  const paymentCtrlSrc = fs.readFileSync(path.join(backendRoot, 'controllers/paymentController.js'), 'utf8');
  const storeCtrlSrc = fs.readFileSync(path.join(backendRoot, 'controllers/storeAvailabilityController.js'), 'utf8');
  const mig39 = fs.readFileSync(path.join(backendRoot, 'scripts/39_store_availability_settings.sql'), 'utf8');

  // Public & admin routes mounted cleanly
  assert.ok(serverSrc.includes("app.use('/api/admin/store', adminStoreRouter)") && serverSrc.indexOf("app.use('/api/admin/store'") < serverSrc.indexOf("app.use('/api/admin', userRoutes)"));
  assert.ok(serverSrc.includes("app.use('/api/store', publicStoreRouter)"));
  assert.ok(storeRoutesSrc.includes("protect, adminOnly, getAdminStoreAvailability") && storeRoutesSrc.includes("protect, adminOnly, updateAdminStoreAvailability"));

  // Public endpoint returns only ordersPaused & pauseMessage (never updatedBy)
  const pubBlock = storeCtrlSrc.slice(0, storeCtrlSrc.indexOf('export const getAdminStoreAvailability'));
  assert.ok(!pubBlock.includes('updatedBy'));

  // Enforcement on createOrder (COD/direct) and createPaymentSession (prepaid)
  const createOrderBlock = orderCtrlSrc.slice(orderCtrlSrc.indexOf('export const createOrder'), orderCtrlSrc.indexOf('export const createOrder') + 600);
  assert.ok(createOrderBlock.includes('checkOrderAcceptance()') && createOrderBlock.includes('STORE_ORDERS_PAUSED'));
  const createSessionBlock = paymentCtrlSrc.slice(paymentCtrlSrc.indexOf('export const createPaymentSession'), paymentCtrlSrc.indexOf('export const createPaymentSession') + 600);
  assert.ok(createSessionBlock.includes('checkOrderAcceptance()') && createSessionBlock.includes('STORE_ORDERS_PAUSED'));

  // verify, webhook, status poll, and finalizeOrderFromPayment MUST NOT call checkOrderAcceptance
  const finalizeBlock = paymentCtrlSrc.slice(paymentCtrlSrc.indexOf('export const finalizeOrderFromPayment'));
  assert.ok(!finalizeBlock.includes('checkOrderAcceptance'), 'Pause mode must NEVER block verify, webhooks, status poll, or finalization');

  // Migration 39 RLS & service_role-only access
  assert.ok(mig39.includes('ENABLE ROW LEVEL SECURITY') && mig39.includes('REVOKE ALL PRIVILEGES') && mig39.includes('TO service_role') && mig39.includes('BEGIN;') && mig39.includes('COMMIT;'));
});

// 8. Frontend UX integration: Navbar strip, CartDrawer, CartPage, CheckoutPage, AdminStoreAvailability, AdminCategories
await test('Frontend integrates announcement strip, cart/checkout pause guards, admin settings UI, and category drag-and-drop', async () => {
  const navSrc = fs.readFileSync(path.join(frontendRoot, 'src/components/Navbar.jsx'), 'utf8');
  const drawerSrc = fs.readFileSync(path.join(frontendRoot, 'src/components/CartDrawer.jsx'), 'utf8');
  const cartPageSrc = fs.readFileSync(path.join(frontendRoot, 'src/pages/CartPage.jsx'), 'utf8');
  const checkoutSrc = fs.readFileSync(path.join(frontendRoot, 'src/pages/CheckoutPage.jsx'), 'utf8');
  const adminStoreSrc = fs.readFileSync(path.join(frontendRoot, 'src/pages/admin/AdminStoreAvailability.jsx'), 'utf8');
  const adminLayoutSrc = fs.readFileSync(path.join(frontendRoot, 'src/layouts/AdminLayout.jsx'), 'utf8');
  const adminCatSrc = fs.readFileSync(path.join(frontendRoot, 'src/pages/admin/AdminCategories.jsx'), 'utf8');
  const catCtrlSrc = fs.readFileSync(path.join(backendRoot, 'controllers/categoryController.js'), 'utf8');
  const catRoutesSrc = fs.readFileSync(path.join(backendRoot, 'routes/categoryRoutes.js'), 'utf8');

  // Offer strip renders plain text pauseMessage without deleting promos or using dangerouslySetInnerHTML
  assert.ok(navSrc.includes('ordersPaused ?') && navSrc.includes('{pauseMessage}') && !navSrc.includes('dangerouslySetInnerHTML'));
  // Cart drawer & page disable checkout & show exact label
  assert.ok(drawerSrc.includes('Orders Temporarily Paused') && drawerSrc.includes('disabled={ordersPaused || hasUnavailableItems}'));
  assert.ok(cartPageSrc.includes('Orders Temporarily Paused') && cartPageSrc.includes('disabled={ordersPaused || hasUnavailableItems}'));
  // Checkout blocks direct URL access & API unavailability & 409 STORE_ORDERS_PAUSED
  assert.ok(checkoutSrc.includes('if (ordersPaused)') && checkoutSrc.includes('Continue Shopping') && checkoutSrc.includes('STORE_ORDERS_PAUSED') && checkoutSrc.includes('!liveAvailability.confirmed'));
  // Admin Store Availability UI
  assert.ok(adminStoreSrc.includes('Store is accepting orders.') && adminStoreSrc.includes('Store is temporarily not accepting new orders.') && adminStoreSrc.includes('ConfirmationModal'));
  assert.ok(adminLayoutSrc.includes('/admin/store-availability') && adminLayoutSrc.includes('Store Availability'));
  // Category drag-and-drop backend & frontend
  assert.ok(catRoutesSrc.includes("router.put('/admin/reorder', protect, adminOnly, reorderCategories)"));
  assert.ok(catCtrlSrc.includes(".order('display_order', { ascending: true") && catCtrlSrc.includes('export const reorderCategories'));
  assert.ok(adminCatSrc.includes('/categories/admin/reorder') && adminCatSrc.includes('GripVertical') && adminCatSrc.includes('draggable={canReorder && !savingOrder}'));
});

// 9. Concurrent pause + checkout check reads live DB state (zero stale cache)
await test('Concurrent pause update takes effect immediately on next checkOrderAcceptance call', async () => {
  const db = makeMockAvailabilityDb({ id: 1, orders_paused: false, pause_message: DEFAULT_PAUSE_MESSAGE, updated_at: new Date().toISOString() });
  const before = await checkOrderAcceptance(db);
  assert.equal(before.allowed, true);
  await updateStoreAvailability({ ordersPaused: true, pauseMessage: 'Paused mid-traffic', updatedBy: 'admin' }, db);
  const after = await checkOrderAcceptance(db);
  assert.equal(after.allowed, false);
  assert.equal(after.code, 'STORE_ORDERS_PAUSED');
  assert.equal(after.message, 'Paused mid-traffic');
});

console.log(`\nStore Pause Mode & Category Reorder test summary: ${passed}/${total} passed`);
