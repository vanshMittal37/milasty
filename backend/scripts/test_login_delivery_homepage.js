/**
 * Verification suite for:
 * 1. Mobile-only login input validation & sanitization (preserving admin email login)
 * 2. Dynamic Product Delivery Availability options (Migration 40 + API + Admin + PDP)
 * 3. Homepage capitalization fix ("No Maida & No Palm Oil")
 *
 * Uses mocked DB — ZERO production writes.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_DELIVERY_OPTION_NAME,
  MAX_DELIVERY_OPTION_LENGTH,
  sanitizeDeliveryOptionName,
  validateDeliveryOptionName,
  listDeliveryOptions,
  createDeliveryOption,
  resolveDeliveryOptionById,
} from '../services/deliveryOptionService.js';
import { sanitizeMobileInput, parseMobileNumber, parseLoginIdentifier } from '../../frontend/src/utils/loginIdentifier.js';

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

function makeMockDeliveryDb(initial = []) {
  const rows = [...initial];
  let seq = 1;
  return {
    rows,
    from(table) {
      assert.equal(table, 'delivery_options');
      return {
        select() {
          const chain = {
            order: async () => ({ data: [...rows], error: null }),
            eq(col, val) {
              return {
                maybeSingle: async () => ({ data: rows.find((r) => r[col] === val) || null, error: null }),
              };
            },
            then(resolve) {
              return resolve({ data: [...rows], error: null });
            },
          };
          return chain;
        },
        insert(arr) {
          const item = {
            id: `11111111-1111-4111-8111-${String(seq++).padStart(12, '0')}`,
            ...arr[0],
          };
          rows.push(item);
          return {
            select() {
              return {
                single: async () => ({ data: { ...item }, error: null }),
              };
            },
          };
        },
      };
    },
  };
}

// 1. Mobile-only login sanitization & validation
await test('sanitizeMobileInput strips letters/spaces/special chars and caps at 10 digits; admin email preserved', () => {
  assert.equal(sanitizeMobileInput('abc987-654 3210!@#'), '9876543210');
  assert.equal(sanitizeMobileInput('987654321099999'), '9876543210');
  assert.equal(sanitizeMobileInput(''), '');

  assert.equal(parseMobileNumber('9876543210').value, '9876543210');
  assert.ok(parseMobileNumber('98765').error);
  assert.ok(parseMobileNumber('1234567890').error);
  assert.ok(parseMobileNumber('abcde12345').error);

  // Admin email login preserved
  assert.deepEqual(parseLoginIdentifier('admin@milasty.com'), { type: 'email', value: 'admin@milasty.com' });
  assert.deepEqual(parseLoginIdentifier('8927142056'), { type: 'phone', value: '8927142056' });

  const loginSrc = fs.readFileSync(path.join(frontendRoot, 'src/pages/LoginPage.jsx'), 'utf8');
  assert.ok(loginSrc.includes('type="tel"') && loginSrc.includes('inputMode="numeric"') && loginSrc.includes('maxLength={10}') && loginSrc.includes('onPaste='));
});

// 2. Delivery options validation, XSS sanitization & case-insensitive duplicate blocking
await test('deliveryOptionService creates custom options, blocks case-insensitive duplicates, and sanitizes HTML', async () => {
  const db = makeMockDeliveryDb([
    { id: 'aaaa1111-1111-4111-8111-111111111111', name: 'All India Delivery Available' },
    { id: 'bbbb2222-2222-4222-8222-222222222222', name: 'Delhi NCR Delivery Available' },
  ]);

  const listRes = await listDeliveryOptions(db);
  assert.equal(listRes.options.length, 2);

  // Empty & overlength rejected
  assert.equal(validateDeliveryOptionName('   ').valid, false);
  assert.equal(validateDeliveryOptionName('x'.repeat(MAX_DELIVERY_OPTION_LENGTH + 1)).valid, false);
  assert.equal(sanitizeDeliveryOptionName('<script>alert(1)</script>Mumbai Delivery'), 'Mumbai Delivery');

  // Create custom option
  const created = await createDeliveryOption('Mumbai Delivery Available', db);
  assert.equal(created.name, 'Mumbai Delivery Available');

  // Case-insensitive duplicate blocked
  await assert.rejects(
    createDeliveryOption('  mumbai delivery available  ', db),
    (err) => err.code === 'DUPLICATE_DELIVERY_OPTION' && err.status === 409
  );

  // Resolve by ID works
  const found = await resolveDeliveryOptionById(created.id, db);
  assert.equal(found?.name, 'Mumbai Delivery Available');
  assert.equal(DEFAULT_DELIVERY_OPTION_NAME, 'All India Delivery Available');
});

// 3. Migration 40, routes, admin form, PDP & homepage checks
await test('Migration 40 SQL, admin protection, PDP dynamic badge, and homepage capitalization verified', () => {
  const mig40 = fs.readFileSync(path.join(backendRoot, 'scripts/40_product_delivery_options.sql'), 'utf8');
  assert.ok(mig40.includes('CREATE TABLE IF NOT EXISTS public.delivery_options'));
  assert.ok(mig40.includes('delivery_options_name_lower_unique'));
  assert.ok(mig40.includes('All India Delivery Available') && mig40.includes('Delhi NCR Delivery Available'));
  assert.ok(mig40.includes('ADD COLUMN IF NOT EXISTS delivery_option_id UUID REFERENCES public.delivery_options(id)'));
  assert.ok(mig40.includes('ENABLE ROW LEVEL SECURITY') && mig40.includes('TO service_role'));

  const routesSrc = fs.readFileSync(path.join(backendRoot, 'routes/deliveryOptionRoutes.js'), 'utf8');
  assert.ok(routesSrc.includes("router.post('/', protect, adminOnly, createDeliveryOptionHandler)"));

  const serverSrc = fs.readFileSync(path.join(backendRoot, 'server.js'), 'utf8');
  assert.ok(serverSrc.includes("app.use('/api/delivery-options', deliveryOptionRoutes)"));

  const badgeSrc = fs.readFileSync(path.join(frontendRoot, 'src/components/common/AllIndiaDeliveryBadge.jsx'), 'utf8');
  assert.ok(badgeSrc.includes('.toUpperCase()') && badgeSrc.includes('Calculated dynamically according to your order value'));

  const pdpSrc = fs.readFileSync(path.join(frontendRoot, 'src/pages/ProductDetail.jsx'), 'utf8');
  assert.ok(pdpSrc.includes('product?.deliveryOptionName'));

  const adminFormSrc = fs.readFileSync(path.join(frontendRoot, 'src/pages/admin/AdminProductForm.jsx'), 'utf8');
  assert.ok(adminFormSrc.includes('Delivery Availability') && adminFormSrc.includes('Add New Delivery Option') && adminFormSrc.includes('/delivery-options'));

  const homeSrc = fs.readFileSync(path.join(frontendRoot, 'src/pages/Home.jsx'), 'utf8');
  assert.ok(homeSrc.includes('No Maida & No Palm Oil'));
  assert.ok(!homeSrc.includes('No Maida & no Palm Oil'));
});

console.log(`\nLogin, Delivery Options & Homepage suite: ${passed}/${total} passed`);
