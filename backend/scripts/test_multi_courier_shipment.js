/**
 * MILASTY Admin Multi-Courier Selection & Booking Verification Suite
 * All Shiprath HTTP calls and Supabase DB operations are mocked.
 * Zero real shipments, zero wallet deductions, zero WhatsApp messages, zero DB writes.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'mock-service-key';
process.env.SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || 'mock-anon-key';
process.env.SHIPRATH_SECRET_KEY = 'MOCK_SECRET_KEY';
process.env.SHIPRATH_CUSTOMER_ID = 'MOCK_CUSTOMER_ID';
process.env.SHIPRATH_LOG_PAYLOAD = 'false';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');

const { supabase } = await import('../config/supabase.js');
const {
  getAdminOrderCourierRates,
  bookShipmentForOrder,
  linkManualShipmentForOrder,
  claimOrderForBooking,
  getShiprathRates,
  isEndpointNotFoundFallbackSafe,
  normalizeShiprathRate,
} = await import('../controllers/shipratController.js');
const { formatCustomerOrderPayload, formatOrderPayload } = await import('../controllers/orderController.js');
const { default: orderRoutes } = await import('../routes/orderRoutes.js');
const { default: shipratRoutes } = await import('../routes/shipratRoutes.js');

const SAMPLE_RATE_LIST = [
  {
    service_name: 'Delhivery Air Express',
    service_provider: 'Delhivery',
    product_type_name: 'Air',
    carrier_id: '1345673056',
    courier_id: '1456787972',
    product_id: '1750322479999',
    total_charges: 82.5,
    zone_name: 'Zone C',
    carrier_type: 2,
    rate_price: '70.00',
  },
  {
    service_name: 'Xpressbees Surface 0.5kg',
    service_provider: 'Xpressbees',
    product_type_name: 'Surface',
    carrier_id: '1658300056',
    courier_id: '7167',
    product_id: '1746101030534',
    total_charges: 54.0,
    zone_name: 'Zone B',
    carrier_type: 1,
    rate_price: '45.00',
  },
  {
    service_name: 'Delhivery Surface 0.5kg',
    service_provider: 'Delhivery',
    product_type_name: 'Surface',
    carrier_id: '1345673056',
    courier_id: '1456787971',
    product_id: '1750322472274',
    total_charges: 49.0,
    zone_name: 'Zone B',
    carrier_type: 1,
    rate_price: '41.50',
  },
  {
    service_name: 'Amazon Surface',
    service_provider: 'Amazon',
    product_type_name: 'Surface',
    carrier_id: '1734348522',
    courier_id: '',
    product_id: '1744974856252',
    total_charges: 39.6,
    zone_name: 'Zone A',
    carrier_type: 1,
    rate_price: '33.00',
  },
];

function createBaseOrder(overrides = {}) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    order_number: 'MIL-800101',
    pincode: '743331',
    delivery_city: 'Kolkata',
    delivery_state: 'West Bengal',
    shipping_address: '12 Park Street, Kolkata, West Bengal, India',
    customer_name: 'Aarav Sharma',
    customer_phone: '9876543210',
    customer_email: 'aarav@example.com',
    payment_method: 'razorpay',
    payment_status: 'paid',
    razorpay_order_id: 'order_RZP_123',
    razorpay_payment_id: 'pay_RZP_456',
    order_status: 'processing',
    status: 'Processing',
    shipment_status: 'pending',
    awb_number: null,
    awb: null,
    shipment_id: null,
    courier_name: null,
    delivery_fee: 49,
    subtotal: 499,
    grand_total: 548,
    selected_carrier_id: '1345673056',
    selected_courier_id: '1456787971',
    selected_product_id: '1750322472274',
    selected_service_name: 'Delhivery Surface 0.5kg',
    selected_delivery_fee: 49,
    order_items: [
      { product_title: 'Ragi Choco Bites', variant_name: '250g', quantity: 2, unit_price: 249.5 },
    ],
    shipment_attempts: [],
    suppress_customer_notifications: true,
    created_at: new Date().toISOString(),
    ...overrides,
  };
}

let dbOrder = createBaseOrder();
let otherOrder = createBaseOrder({
  id: '22222222-2222-4222-8222-222222222222',
  order_number: 'MIL-800202',
  awb_number: 'OTHER-AWB-999',
  awb: 'OTHER-AWB-999',
  shipment_id: 'SHP-OTHER',
  shipment_status: 'booked',
  order_status: 'shipped',
});
let dbCancellation = null;
let claimDelayMs = 0;

const origFrom = supabase.from.bind(supabase);
supabase.from = (table) => {
  const state = { table, mode: 'select', payload: null, eqs: {}, neqs: [], isNulls: [], orStr: null };
  const chain = {
    select() { return chain; },
    eq(k, v) { state.eqs[k] = v; return chain; },
    neq(k, v) { state.neqs.push([k, v]); return chain; },
    is(k, v) { state.isNulls.push([k, v]); return chain; },
    or(s) { state.orStr = s; return chain; },
    update(payload) {
      state.mode = 'update';
      state.payload = payload;
      return chain;
    },
    async executeUpdate() {
      if (state.table === 'orders') {
        if (claimDelayMs > 0 && state.payload?.shipment_status === 'creating') {
          await new Promise((r) => setTimeout(r, claimDelayMs));
        }
        // Simulate claimOrderForBooking DB row lock & WHERE predicate
        if (state.payload?.shipment_status === 'creating') {
          if (state.isNulls.some(([k, v]) => v === null && dbOrder[k] != null && dbOrder[k] !== '')) {
            return { data: [], error: null };
          }
          for (const [k, v] of state.neqs) {
            if (String(dbOrder[k] || '').toLowerCase() === String(v || '').toLowerCase()) {
              return { data: [], error: null };
            }
          }
          for (const [k, v] of Object.entries(state.eqs)) {
            if (String(dbOrder[k] || '') !== String(v || '')) {
              return { data: [], error: null };
            }
          }
          if (state.orStr) {
            const allowed = state.orStr
              .split(',')
              .map((part) => (part.endsWith('.is.null') ? null : part.split('.eq.')[1]));
            const cur = dbOrder.shipment_status ?? null;
            if (!allowed.includes(cur)) {
              return { data: [], error: null };
            }
          }
          dbOrder = { ...dbOrder, ...state.payload };
          return { data: [{ id: dbOrder.id }], error: null };
        }
        dbOrder = { ...dbOrder, ...state.payload };
        return { data: [dbOrder], error: null };
      }
      return { data: null, error: null };
    },
    then(resolve, reject) {
      if (state.mode === 'update') {
        return chain.executeUpdate().then(resolve, reject);
      }
      return chain.maybeSingle().then(resolve, reject);
    },
    async maybeSingle() {
      if (state.table === 'order_cancellations') {
        return { data: dbCancellation, error: null };
      }
      if (state.table === 'orders') {
        if (state.mode === 'update') {
          return chain.executeUpdate();
        }
        const rows = [dbOrder, otherOrder];
        const found = rows.find((row) => {
          for (const [k, v] of Object.entries(state.eqs)) {
            if (row[k] !== v) return false;
          }
          for (const [k, v] of state.neqs) {
            if (row[k] === v) return false;
          }
          if (state.orStr) {
            const parts = state.orStr.split(',').map((p) => {
              const m = p.match(/^([^.]+)\.eq\."?([^"]+)"?$/);
              return m ? [m[1], m[2]] : null;
            }).filter(Boolean);
            if (parts.length > 0 && !parts.some(([k, v]) => String(row[k] || '') === v)) {
              return false;
            }
          }
          return true;
        });
        return { data: found ? { ...found } : null, error: null };
      }
      return { data: null, error: null };
    },
  };
  return chain;
};

const fetchLog = [];
const realFetch = globalThis.fetch;
let rateHandler = () => ({ ok: true, status: 200, json: async () => ({ status: true, rate_list: SAMPLE_RATE_LIST }) });
let bookHandler = () => ({ ok: true, status: 200, text: async () => JSON.stringify({ status: true, awb_number: 'AWB-XB-001', shipment_id: 'SHP-001', label: 'https://app.shiprath.com/print_label/SHP-001' }) });

globalThis.fetch = async (url, opts = {}) => {
  const body = opts.body ? JSON.parse(opts.body) : null;
  fetchLog.push({ url, headers: opts.headers, body });
  if (url.includes('/shipment/shipment_rate_time')) {
    return rateHandler(body, opts);
  }
  if (url.includes('/shipment/new_shipment_create') || url.includes('/shipment/create_shipment')) {
    return bookHandler(body, opts);
  }
  throw new Error(`Unexpected fetch URL in mocked test: ${url}`);
};

const mockRes = () => {
  const res = {
    statusCode: 200,
    body: null,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
  return res;
};

let passed = 0;
let total = 0;
async function test(name, fn) {
  total++;
  try {
    await fn();
    passed++;
    console.log(`PASS  ${name}`);
  } catch (err) {
    console.error(`FAIL  ${name}\n      ${err.stack || err.message}`);
  }
}

// ── Tests ────────────────────────────────────────────────────────────────────

await test('0. Routes mounted cleanly on orderRoutes & shipratRoutes', () => {
  const hasOrderRate = orderRoutes.stack.some((l) => l.route?.path === '/admin/:id/courier-rates' && l.route.methods.post);
  const hasShipratRate = shipratRoutes.stack.some((l) => l.route?.path === '/order/:id/courier-rates' && l.route.methods.post);
  const hasManualLink = orderRoutes.stack.some((l) => l.route?.path === '/admin/:id/link-manual-shipment' && l.route.methods.post);
  assert.equal(hasOrderRate, true);
  assert.equal(hasShipratRate, true);
  assert.equal(hasManualLink, true);
});

let cachedRatesRes = null;
await test('1 & 4 & 5. Multiple couriers sorted by price, multiple services per provider, empty courier_id kept, dynamic payload', async () => {
  dbOrder = createBaseOrder();
  fetchLog.length = 0;
  const req = {
    params: { id: dbOrder.id },
    body: { package: { weightKg: 0.5, length: 20, width: 10, height: 5 } },
    user: { id: 'admin-1', email: 'admin@milasty.com' },
  };
  const res = mockRes();
  await getAdminOrderCourierRates(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.rates.length, 4);

  // Verify dynamic Shiprath Rate API payload & auth headers
  const rateReq = fetchLog.find((c) => c.url.includes('shipment_rate_time'));
  assert.ok(rateReq);
  assert.equal(rateReq.headers.secretkey, 'MOCK_SECRET_KEY');
  assert.equal(rateReq.headers.customerid, 'MOCK_CUSTOMER_ID');
  assert.equal(rateReq.body.from_postal_code, '201016');
  assert.equal(rateReq.body.to_postal_code, '743331');
  assert.equal(rateReq.body.weight, 0.5);
  assert.equal(rateReq.body.length, 20);
  assert.equal(rateReq.body.width, 10);
  assert.equal(rateReq.body.height, 5);
  assert.equal(rateReq.body.payment_mode, 'prepaid');
  assert.equal(rateReq.body.cod_amount, 0);

  // Verify sorting & Lowest Cost & Checkout Quote flags
  assert.deepEqual(
    res.body.rates.map((r) => r.total_charges),
    [39.6, 49, 54, 82.5]
  );
  assert.equal(res.body.rates[0].service_name, 'Amazon Surface');
  assert.equal(res.body.rates[0].courier_id, '');
  assert.equal(res.body.rates[0].isLowestCost, true);
  assert.equal(res.body.rates[1].isCheckoutQuote, true);

  // Multiple services from Delhivery preserved distinctly
  const delhiveryServices = res.body.rates.filter((r) => r.service_provider === 'Delhivery');
  assert.equal(delhiveryServices.length, 2);
  assert.notEqual(delhiveryServices[0].product_id, delhiveryServices[1].product_id);
  cachedRatesRes = res.body;
});

await test('2 & 3 & 13. Admin selects Xpressbees instead of Delhivery; exact IDs sent; payment protected; label & customer view updated', async () => {
  dbOrder = createBaseOrder();
  fetchLog.length = 0;
  const xpressbees = cachedRatesRes.rates.find((r) => r.service_provider === 'Xpressbees');
  assert.ok(xpressbees);

  bookHandler = () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({
      status: true,
      awb_number: 'AWB-XB-777',
      shipment_id: 'SHP-XB-99',
      total_charge: 55.25,
      label: 'https://app.shiprath.com/print_label/SHP-XB-99',
    }),
  });

  const req = {
    params: { id: dbOrder.id },
    body: {
      package: cachedRatesRes.package,
      rateQuoteId: cachedRatesRes.rateQuoteId,
      selectedCourier: xpressbees,
    },
    user: { id: 'admin-1', email: 'admin@milasty.com' },
  };
  const res = mockRes();
  await bookShipmentForOrder(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.courier_name, 'Xpressbees Surface 0.5kg');
  assert.equal(res.body.awb, 'AWB-XB-777');
  assert.equal(res.body.shipping_label_url, 'https://app.shiprath.com/print_label/SHP-XB-99');
  assert.equal(res.body.quoted_shipping_charge, 54);
  assert.equal(res.body.actual_booking_charge, 55.25);

  // Booking request sent exact Xpressbees triple IDs from the selected entry
  const bookReq = fetchLog.find((c) => c.url.includes('new_shipment_create'));
  assert.equal(bookReq.body.carrier_id, xpressbees.carrier_id);
  assert.equal(bookReq.body.courier_id, xpressbees.courier_id);
  assert.equal(bookReq.body.product_id, xpressbees.product_id);
  assert.equal(bookReq.body.address_id, '1777118843112');
  assert.equal(bookReq.body.payment_mode, 'prepaid');
  assert.equal(bookReq.body.cod_amount, 0);

  // Payment protection: customer delivery fee & order total remain completely untouched
  assert.equal(dbOrder.delivery_fee, 49);
  assert.equal(dbOrder.grand_total, 548);
  assert.equal(dbOrder.payment_status, 'paid');
  assert.equal(dbOrder.razorpay_payment_id, 'pay_RZP_456');

  // Booked courier fields stored distinctly
  assert.equal(dbOrder.booked_service_provider, 'Xpressbees');
  assert.equal(dbOrder.booked_carrier_id, '1658300056');
  assert.equal(dbOrder.booked_courier_id, '7167');
  assert.equal(dbOrder.booked_product_id, '1746101030534');
  assert.equal(dbOrder.quoted_shipping_charge, 54);
  assert.equal(dbOrder.actual_booking_charge, 55.25);
  assert.equal(dbOrder.shipping_label_url, 'https://app.shiprath.com/print_label/SHP-XB-99');

  // Admin payload has booked details; Customer payload shows booked courier & hides internal charges/IDs
  const adminView = formatOrderPayload(dbOrder);
  assert.equal(adminView.courier_name, 'Xpressbees Surface 0.5kg');
  assert.equal(adminView.actual_booking_charge, 55.25);

  const customerView = formatCustomerOrderPayload(dbOrder);
  assert.equal(customerView.courier_name, 'Xpressbees Surface 0.5kg');
  assert.equal(customerView.orderStatus, 'Shipped');
  assert.equal(customerView.actual_booking_charge, undefined);
  assert.equal(customerView.booked_carrier_id, undefined);
});

await test('5. Empty courier_id (Amazon Surface) passed cleanly without inventing an ID', async () => {
  dbOrder = createBaseOrder();
  fetchLog.length = 0;
  const amazon = cachedRatesRes.rates.find((r) => r.service_name === 'Amazon Surface');
  assert.equal(amazon.courier_id, '');

  bookHandler = () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ status: true, awb_number: 'AWB-AMZ-1', shipment_id: 'SHP-AMZ-1' }),
  });

  const req = {
    params: { id: dbOrder.id },
    body: { package: cachedRatesRes.package, rateQuoteId: cachedRatesRes.rateQuoteId, selectedCourier: amazon },
    user: { id: 'admin-1' },
  };
  const res = mockRes();
  await bookShipmentForOrder(req, res);

  assert.equal(res.statusCode, 200);
  const bookReq = fetchLog.find((c) => c.url.includes('new_shipment_create'));
  assert.equal(bookReq.body.carrier_id, '1734348522');
  assert.equal(bookReq.body.courier_id, '');
  assert.equal(bookReq.body.product_id, '1744974856252');
});

await test('6. Weight/dimensions change rejects stale rate quote with 409 RATES_STALE', async () => {
  dbOrder = createBaseOrder();
  fetchLog.length = 0;
  const xpressbees = cachedRatesRes.rates.find((r) => r.service_provider === 'Xpressbees');
  const req = {
    params: { id: dbOrder.id },
    body: {
      package: { weightKg: 1.0, length: 25, width: 15, height: 8 },
      rateQuoteId: cachedRatesRes.rateQuoteId,
      selectedCourier: xpressbees,
    },
    user: { id: 'admin-1' },
  };
  const res = mockRes();
  await bookShipmentForOrder(req, res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, 'RATES_STALE');
  assert.equal(fetchLog.length, 0);
});

await test('7. Empty courier rate list handled cleanly without throwing error', async () => {
  dbOrder = createBaseOrder();
  rateHandler = () => ({ ok: true, status: 200, json: async () => ({ status: true, rate_list: [] }) });
  const req = {
    params: { id: dbOrder.id },
    body: { package: { weightKg: 0.5, length: 20, width: 10, height: 5 } },
    user: { id: 'admin-1' },
  };
  const res = mockRes();
  await getAdminOrderCourierRates(req, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.deepEqual(res.body.rates, []);
  assert.match(res.body.emptyReason, /No courier services available/i);
  rateHandler = () => ({ ok: true, status: 200, json: async () => ({ status: true, rate_list: SAMPLE_RATE_LIST }) });
});

await test('8. Insufficient wallet balance classified clearly, does NOT auto-switch courier', async () => {
  dbOrder = createBaseOrder();
  fetchLog.length = 0;
  const xpressbees = cachedRatesRes.rates.find((r) => r.service_provider === 'Xpressbees');
  bookHandler = () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ status: 'unsuccess', message: 'Insufficient Wallet Balance. Please recharge.' }),
  });
  const req = {
    params: { id: dbOrder.id },
    body: { package: cachedRatesRes.package, rateQuoteId: cachedRatesRes.rateQuoteId, selectedCourier: xpressbees },
    user: { id: 'admin-1' },
  };
  const res = mockRes();
  await bookShipmentForOrder(req, res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.errorCategory, 'INSUFFICIENT_WALLET');
  assert.equal(res.body.uncertain, false);
  assert.equal(fetchLog.length, 1);
  assert.equal(dbOrder.shipment_status, 'failed');
  assert.equal(dbOrder.package_weight_kg, 0.5);
});

await test('9 & 10. Non-serviceable failure preserves parcel details and allows admin to choose another courier & succeed', async () => {
  dbOrder = createBaseOrder();
  fetchLog.length = 0;
  const delhivery = cachedRatesRes.rates.find((r) => r.service_name === 'Delhivery Surface 0.5kg');
  const xpressbees = cachedRatesRes.rates.find((r) => r.service_provider === 'Xpressbees');

  bookHandler = () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ status: false, message: 'Destination pincode 743331 is non-serviceable for this courier' }),
  });

  const failRes = mockRes();
  await bookShipmentForOrder(
    { params: { id: dbOrder.id }, body: { package: cachedRatesRes.package, rateQuoteId: cachedRatesRes.rateQuoteId, selectedCourier: delhivery }, user: { id: 'admin-1' } },
    failRes
  );
  assert.equal(failRes.statusCode, 400);
  assert.equal(failRes.body.errorCategory, 'NON_SERVICEABLE');
  assert.equal(failRes.body.uncertain, false);
  assert.equal(fetchLog.length, 1);

  // Admin picks Xpressbees next and retries
  bookHandler = () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ status: true, awb_number: 'AWB-RETRY-OK', shipment_id: 'SHP-RETRY-1' }),
  });
  const okRes = mockRes();
  await bookShipmentForOrder(
    { params: { id: dbOrder.id }, body: { package: cachedRatesRes.package, rateQuoteId: cachedRatesRes.rateQuoteId, selectedCourier: xpressbees }, user: { id: 'admin-1' } },
    okRes
  );
  assert.equal(okRes.statusCode, 200);
  assert.equal(okRes.body.awb, 'AWB-RETRY-OK');
  assert.equal(okRes.body.courier_name, 'Xpressbees Surface 0.5kg');
});

await test('11. Partial creation forces reconciliation confirmation before allowing retry', async () => {
  dbOrder = createBaseOrder();
  fetchLog.length = 0;
  const delhivery = cachedRatesRes.rates.find((r) => r.service_name === 'Delhivery Surface 0.5kg');

  bookHandler = () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ status: false, message: 'Package partially saved without AWB', shipment_id: 'PART-555' }),
  });

  const partialRes = mockRes();
  await bookShipmentForOrder(
    { params: { id: dbOrder.id }, body: { package: cachedRatesRes.package, rateQuoteId: cachedRatesRes.rateQuoteId, selectedCourier: delhivery }, user: { id: 'admin-1' } },
    partialRes
  );
  assert.equal(partialRes.statusCode, 400);
  assert.equal(partialRes.body.uncertain, true);
  assert.equal(partialRes.body.partialShipment, true);
  assert.equal(partialRes.body.partialShipmentId, 'PART-555');

  // Retry without confirmation must be blocked (409 UNCERTAIN_PREVIOUS_ATTEMPT)
  const blockedRetryRes = mockRes();
  await bookShipmentForOrder(
    { params: { id: dbOrder.id }, body: { package: cachedRatesRes.package, rateQuoteId: cachedRatesRes.rateQuoteId, selectedCourier: delhivery }, user: { id: 'admin-1' } },
    blockedRetryRes
  );
  assert.equal(blockedRetryRes.statusCode, 409);
  assert.equal(blockedRetryRes.body.code, 'UNCERTAIN_PREVIOUS_ATTEMPT');

  // Retry with reconciliation confirmation succeeds
  bookHandler = () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ status: true, awb_number: 'AWB-CONFIRMED', shipment_id: 'SHP-900' }),
  });
  const confirmedRetryRes = mockRes();
  await bookShipmentForOrder(
    {
      params: { id: dbOrder.id },
      body: {
        package: cachedRatesRes.package,
        rateQuoteId: cachedRatesRes.rateQuoteId,
        selectedCourier: delhivery,
        confirmNoExistingShipment: true,
      },
      user: { id: 'admin-1' },
    },
    confirmedRetryRes
  );
  assert.equal(confirmedRetryRes.statusCode, 200);
  assert.equal(confirmedRetryRes.body.awb, 'AWB-CONFIRMED');
});

await test('12. Duplicate prevention: existing AWB, concurrent clicks, and manual dashboard link', async () => {
  // Existing AWB blocks booking
  dbOrder = createBaseOrder({ awb_number: 'EXISTING-AWB-1', shipment_status: 'booked' });
  fetchLog.length = 0;
  const dupRes = mockRes();
  await bookShipmentForOrder({ params: { id: dbOrder.id }, body: {}, user: { id: 'admin-1' } }, dupRes);
  assert.equal(dupRes.statusCode, 409);
  assert.equal(dupRes.body.code, 'ALREADY_BOOKED');
  assert.equal(fetchLog.length, 0);

  // Concurrent requests: only 1 hits Shiprath
  dbOrder = createBaseOrder();
  fetchLog.length = 0;
  claimDelayMs = 25;
  bookHandler = () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ status: true, awb_number: 'AWB-RACE-ONE', shipment_id: 'SHP-RACE' }),
  });
  const xpressbees = cachedRatesRes.rates.find((r) => r.service_provider === 'Xpressbees');
  const [r1, r2] = await Promise.all([
    (async () => {
      const res = mockRes();
      await bookShipmentForOrder({ params: { id: dbOrder.id }, body: { package: cachedRatesRes.package, rateQuoteId: cachedRatesRes.rateQuoteId, selectedCourier: xpressbees }, user: { id: 'admin-1' } }, res);
      return res;
    })(),
    (async () => {
      const res = mockRes();
      await bookShipmentForOrder({ params: { id: dbOrder.id }, body: { package: cachedRatesRes.package, rateQuoteId: cachedRatesRes.rateQuoteId, selectedCourier: xpressbees }, user: { id: 'admin-1' } }, res);
      return res;
    })(),
  ]);
  claimDelayMs = 0;
  const statuses = [r1.statusCode, r2.statusCode].sort();
  assert.deepEqual(statuses, [200, 409]);
  assert.equal(fetchLog.length, 1);

  // Manual dashboard link requires confirmation & rejects duplicate AWBs across orders
  dbOrder = createBaseOrder();
  fetchLog.length = 0;

  const noConfirmRes = mockRes();
  await linkManualShipmentForOrder(
    { params: { id: dbOrder.id }, body: { awb_number: 'MANUAL-AWB-22', courier_name: 'Blue Dart Air' }, user: { id: 'admin-1' } },
    noConfirmRes
  );
  assert.equal(noConfirmRes.statusCode, 400);
  assert.equal(noConfirmRes.body.code, 'CONFIRMATION_REQUIRED');

  const dupAwbRes = mockRes();
  await linkManualShipmentForOrder(
    { params: { id: dbOrder.id }, body: { awb_number: 'OTHER-AWB-999', courier_name: 'Blue Dart Air', confirmManualLink: true }, user: { id: 'admin-1' } },
    dupAwbRes
  );
  assert.equal(dupAwbRes.statusCode, 409);
  assert.equal(dupAwbRes.body.code, 'DUPLICATE_AWB');

  const linkRes = mockRes();
  await linkManualShipmentForOrder(
    { params: { id: dbOrder.id }, body: { awb_number: 'MANUAL-AWB-22', courier_name: 'Blue Dart Air', confirmManualLink: true }, user: { id: 'admin-1' } },
    linkRes
  );
  assert.equal(linkRes.statusCode, 200);
  assert.equal(linkRes.body.awb, 'MANUAL-AWB-22');

  const afterManualRes = mockRes();
  await bookShipmentForOrder({ params: { id: dbOrder.id }, body: { package: cachedRatesRes.package, rateQuoteId: cachedRatesRes.rateQuoteId, selectedCourier: xpressbees }, user: { id: 'admin-1' } }, afterManualRes);
  assert.equal(afterManualRes.statusCode, 409);
  assert.equal(afterManualRes.body.code, 'ALREADY_BOOKED');
  assert.equal(fetchLog.length, 0);
});

await test('14. Frontend modal contains required sections, responsive styling, stale rate guard, and manual link confirmation', () => {
  const dlgSrc = fs.readFileSync(path.join(rootDir, 'frontend/src/pages/admin/CreateShipmentDialog.jsx'), 'utf8');
  assert.ok(dlgSrc.includes('Select Courier Partner'));
  assert.ok(dlgSrc.includes('Refresh Courier Rates'));
  assert.ok(dlgSrc.includes('Lowest Cost'));
  assert.ok(dlgSrc.includes('type="radio"'));
  assert.ok(dlgSrc.includes('setRatesStale(true)'));
  assert.ok(dlgSrc.includes('confirmManualLink: true'));
  assert.ok(dlgSrc.includes('#381423'));
  assert.ok(dlgSrc.includes('#C68A3A'));
  assert.ok(dlgSrc.includes('flexWrap'));
  assert.ok(dlgSrc.includes('auto-fit, minmax'));
});

await test('15. Quote tampering, missing/forged/expired rateQuoteId rejected; valid multi-instance HMAC quote re-verifies live', async () => {
  dbOrder = createBaseOrder();
  fetchLog.length = 0;
  const xpressbees = cachedRatesRes.rates.find((r) => r.service_provider === 'Xpressbees');

  // Missing rateQuoteId blocked
  const missingQuoteRes = mockRes();
  await bookShipmentForOrder(
    { params: { id: dbOrder.id }, body: { package: cachedRatesRes.package, selectedCourier: xpressbees }, user: { id: 'admin-1' } },
    missingQuoteRes
  );
  assert.equal(missingQuoteRes.statusCode, 400);
  assert.equal(missingQuoteRes.body.code, 'RATE_QUOTE_REQUIRED');
  assert.equal(fetchLog.length, 0);

  // Forged / tampered rateQuoteId blocked
  const forgedQuoteRes = mockRes();
  await bookShipmentForOrder(
    { params: { id: dbOrder.id }, body: { package: cachedRatesRes.package, rateQuoteId: 'ar_fake_token_1234567890abcdef', selectedCourier: xpressbees }, user: { id: 'admin-1' } },
    forgedQuoteRes
  );
  assert.equal(forgedQuoteRes.statusCode, 400);
  assert.equal(forgedQuoteRes.body.code, 'INVALID_RATE_QUOTE');
  assert.equal(fetchLog.length, 0);

  // Client-tampered shipping charge rejected
  const tamperedChargeRes = mockRes();
  await bookShipmentForOrder(
    {
      params: { id: dbOrder.id },
      body: {
        package: cachedRatesRes.package,
        rateQuoteId: cachedRatesRes.rateQuoteId,
        selectedCourier: { ...xpressbees, total_charges: 1 },
      },
      user: { id: 'admin-1' },
    },
    tamperedChargeRes
  );
  assert.equal(tamperedChargeRes.statusCode, 400);
  assert.equal(tamperedChargeRes.body.code, 'RATE_TAMPERED');
  assert.equal(fetchLog.length, 0);

  // Truly expired quote token (> 30m old) rejected
  const cryptoMod = await import('node:crypto');
  const oldTs = (Date.now() - 35 * 60 * 1000).toString(36);
  const baseOld = `ar_${oldTs}_oldnonce1`;
  const pkgKey = `${Number(cachedRatesRes.package.weightKg).toFixed(3)}|${Number(cachedRatesRes.package.length).toFixed(2)}|${Number(cachedRatesRes.package.width).toFixed(2)}|${Number(cachedRatesRes.package.height).toFixed(2)}`;
  const sigOld = cryptoMod.default.createHmac('sha256', 'MOCK_SECRET_KEY').update(`${baseOld}|${dbOrder.id}|${dbOrder.pincode}|${pkgKey}`).digest('hex').slice(0, 16);
  const expiredRes = mockRes();
  await bookShipmentForOrder(
    { params: { id: dbOrder.id }, body: { package: cachedRatesRes.package, rateQuoteId: `${baseOld}_${sigOld}`, selectedCourier: xpressbees }, user: { id: 'admin-1' } },
    expiredRes
  );
  assert.equal(expiredRes.statusCode, 409);
  assert.equal(expiredRes.body.code, 'RATE_QUOTE_EXPIRED');
  assert.equal(fetchLog.length, 0);

  // Valid unexpired HMAC token NOT in local RAM (simulating peer instance) re-fetches live server rates & uses server data
  const freshTs = Date.now().toString(36);
  const baseFresh = `ar_${freshTs}_peerinst`;
  const sigFresh = cryptoMod.default.createHmac('sha256', 'MOCK_SECRET_KEY').update(`${baseFresh}|${dbOrder.id}|${dbOrder.pincode}|${pkgKey}`).digest('hex').slice(0, 16);
  bookHandler = () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ status: true, awb_number: 'AWB-PEER-OK', shipment_id: 'SHP-PEER' }),
  });
  const peerRes = mockRes();
  await bookShipmentForOrder(
    { params: { id: dbOrder.id }, body: { package: cachedRatesRes.package, rateQuoteId: `${baseFresh}_${sigFresh}`, selectedCourier: xpressbees }, user: { id: 'admin-1' } },
    peerRes
  );
  assert.equal(peerRes.statusCode, 200);
  assert.equal(peerRes.body.awb, 'AWB-PEER-OK');
  assert.ok(fetchLog.some((c) => c.url.includes('shipment_rate_time')));
});

await test('16. Endpoint fallback safe only on HTTP 404; never runs on HTTP 500 or "No pricing found"', async () => {
  assert.equal(isEndpointNotFoundFallbackSafe(404, { status: false, message: 'Cannot POST /vendor/v1/shipment/new_shipment_create' }), true);
  assert.equal(isEndpointNotFoundFallbackSafe(200, { status: false, message: 'No pricing found for route' }), false);
  assert.equal(isEndpointNotFoundFallbackSafe(404, { status: false, message: 'Package partially created', shipment_id: 'S1' }), false);

  // HTTP 502 must mark uncertain without calling /shipment/create_shipment
  dbOrder = createBaseOrder();
  fetchLog.length = 0;
  const xpressbees = cachedRatesRes.rates.find((r) => r.service_provider === 'Xpressbees');
  bookHandler = () => ({ ok: false, status: 502, text: async () => JSON.stringify({ message: 'Bad Gateway' }) });
  const err502Res = mockRes();
  await bookShipmentForOrder(
    { params: { id: dbOrder.id }, body: { package: cachedRatesRes.package, rateQuoteId: cachedRatesRes.rateQuoteId, selectedCourier: xpressbees }, user: { id: 'admin-1' } },
    err502Res
  );
  assert.equal(err502Res.statusCode, 400);
  assert.equal(err502Res.body.uncertain, true);
  assert.equal(fetchLog.filter((c) => c.url.includes('shipment_create') || c.url.includes('create_shipment')).length, 1);

  // Business error "No pricing found" must NOT call /shipment/create_shipment
  dbOrder = createBaseOrder();
  fetchLog.length = 0;
  bookHandler = () => ({ ok: true, status: 200, text: async () => JSON.stringify({ status: false, message: 'No pricing found for pincode' }) });
  const noPriceRes = mockRes();
  await bookShipmentForOrder(
    { params: { id: dbOrder.id }, body: { package: cachedRatesRes.package, rateQuoteId: cachedRatesRes.rateQuoteId, selectedCourier: xpressbees }, user: { id: 'admin-1' } },
    noPriceRes
  );
  assert.equal(noPriceRes.statusCode, 400);
  assert.equal(noPriceRes.body.errorCategory, 'NO_PRICING');
  assert.equal(fetchLog.filter((c) => c.url.includes('create_shipment')).length, 0);

  // Clean HTTP 404 safely falls back to /shipment/create_shipment
  dbOrder = createBaseOrder();
  fetchLog.length = 0;
  bookHandler = (_b, opts) => {
    const calls = fetchLog.filter((c) => c.url.includes('shipment_create') || c.url.includes('create_shipment')).length;
    if (calls === 1) {
      return { ok: false, status: 404, text: async () => JSON.stringify({ status: false, message: 'Route not found' }) };
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ status: true, awb_number: 'AWB-ALIAS-OK', shipment_id: 'SHP-ALIAS' }) };
  };
  const aliasRes = mockRes();
  await bookShipmentForOrder(
    { params: { id: dbOrder.id }, body: { package: cachedRatesRes.package, rateQuoteId: cachedRatesRes.rateQuoteId, selectedCourier: xpressbees }, user: { id: 'admin-1' } },
    aliasRes
  );
  assert.equal(aliasRes.statusCode, 200);
  assert.equal(aliasRes.body.awb, 'AWB-ALIAS-OK');
  assert.equal(fetchLog.filter((c) => c.url.includes('shipment_create') || c.url.includes('create_shipment')).length, 2);
  assert.equal(fetchLog.filter((c) => c.url.includes('/shipment/create_shipment')).length, 1);
});

await test('17. Database atomic lock allows only one winner across simulated multi-instance parallel claims', async () => {
  dbOrder = createBaseOrder();
  claimDelayMs = 20;
  const [c1, c2] = await Promise.all([
    claimOrderForBooking(dbOrder.id, ['not_created', 'pending', 'failed', null]),
    claimOrderForBooking(dbOrder.id, ['not_created', 'pending', 'failed', null]),
  ]);
  claimDelayMs = 0;
  const won = [c1.claimed, c2.claimed].filter(Boolean).length;
  assert.equal(won, 1);

  // Subsequent claim when legacy `awb` (not awb_number) or `shipment_id` is set is blocked at DB layer
  dbOrder = createBaseOrder({ awb: 'LEGACY-AWB-1', awb_number: null });
  const cLegacy = await claimOrderForBooking(dbOrder.id, ['pending']);
  assert.equal(cLegacy.claimed, false);
});

await test('18. Customer checkout rate calculation & customer-facing order response remain unaffected', async () => {
  fetchLog.length = 0;
  rateHandler = () => ({ ok: true, status: 200, json: async () => ({ status: true, rate_list: SAMPLE_RATE_LIST }) });
  const rateReq = {
    body: {
      pincode: '743331',
      items: [{ product_title: 'Ragi Choco Bites', variant_name: '250g', quantity: 2 }],
    },
  };
  const rateRes = mockRes();
  await getShiprathRates(rateReq, rateRes);
  assert.equal(rateRes.statusCode, 200);
  assert.equal(rateRes.body.shippingCharge, 49);
  assert.equal(rateRes.body.rates, undefined);
  assert.equal(rateRes.body.carrier_id, undefined);
});

globalThis.fetch = realFetch;
supabase.from = origFrom;

console.log(`\nMulti-courier verification summary: ${passed}/${total} passed`);
process.exit(passed === total ? 0 : 1);
