import { supabase } from '../config/supabase.js';

export const DEFAULT_DELIVERY_OPTION_NAME = 'All India Delivery Available';
export const FALLBACK_DELIVERY_OPTIONS = [
  { id: 'default-all-india', name: 'All India Delivery Available', isDefaultFallback: true },
  { id: 'default-delhi-ncr', name: 'Delhi NCR Delivery Available', isDefaultFallback: true },
];
export const MAX_DELIVERY_OPTION_LENGTH = 120;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(v) {
  return UUID_RE.test(String(v || '').trim());
}

function isMissingTableError(err) {
  if (!err) return false;
  const code = String(err.code || '');
  const msg = String(err.message || '');
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    /delivery_options.*does not exist/i.test(msg) ||
    /Could not find the table '.*delivery_options'/i.test(msg)
  );
}

export function sanitizeDeliveryOptionName(raw) {
  if (raw === null || raw === undefined) return '';
  return String(raw)
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]*>/g, '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function validateDeliveryOptionName(raw) {
  const clean = sanitizeDeliveryOptionName(raw);
  if (!clean) {
    return { valid: false, message: 'Please enter a delivery option name.' };
  }
  if (clean.length > MAX_DELIVERY_OPTION_LENGTH) {
    return { valid: false, message: `Delivery option name must be ${MAX_DELIVERY_OPTION_LENGTH} characters or fewer.` };
  }
  return { valid: true, name: clean };
}

export async function listDeliveryOptions(db = supabase) {
  const { data, error } = await db
    .from('delivery_options')
    .select('id, name, created_at, updated_at')
    .order('created_at', { ascending: true });

  if (error) {
    if (isMissingTableError(error)) {
      return { options: FALLBACK_DELIVERY_OPTIONS, migrationPending: true };
    }
    throw new Error(`Failed to load delivery options: ${error.message}`);
  }

  return { options: Array.isArray(data) ? data : [], migrationPending: false };
}

export async function fetchDeliveryOptionsMap(db = supabase) {
  try {
    const { options } = await listDeliveryOptions(db);
    const map = new Map();
    for (const opt of options || []) {
      if (opt?.id) map.set(String(opt.id), { id: opt.id, name: opt.name });
    }
    return map;
  } catch {
    return new Map();
  }
}

export async function resolveDeliveryOptionById(id, db = supabase) {
  if (!id || !isUuid(id)) return null;
  const { data, error } = await db
    .from('delivery_options')
    .select('id, name')
    .eq('id', id)
    .maybeSingle();

  if (error) {
    if (isMissingTableError(error)) return null;
    throw new Error(`Failed to validate delivery option: ${error.message}`);
  }
  return data || null;
}

export async function createDeliveryOption(rawName, db = supabase) {
  const validation = validateDeliveryOptionName(rawName);
  if (!validation.valid) {
    const err = new Error(validation.message);
    err.status = 400;
    err.code = 'INVALID_DELIVERY_OPTION';
    throw err;
  }

  const cleanName = validation.name;

  // Check case-insensitive duplicate cleanly before insert
  const { data: existingRows, error: listErr } = await db
    .from('delivery_options')
    .select('id, name');

  if (listErr) {
    if (isMissingTableError(listErr)) {
      const err = new Error('Delivery options table is not yet created. Run Migration 40 (scripts/40_product_delivery_options.sql) in Supabase first.');
      err.status = 503;
      err.code = 'MIGRATION_REQUIRED';
      throw err;
    }
    throw new Error(`Failed to check existing delivery options: ${listErr.message}`);
  }

  const duplicate = (existingRows || []).find(
    (row) => String(row.name || '').trim().toLowerCase() === cleanName.toLowerCase()
  );
  if (duplicate) {
    const err = new Error(`"${duplicate.name}" already exists.`);
    err.status = 409;
    err.code = 'DUPLICATE_DELIVERY_OPTION';
    throw err;
  }

  const nowIso = new Date().toISOString();
  const { data: created, error: insertErr } = await db
    .from('delivery_options')
    .insert([{ name: cleanName, created_at: nowIso, updated_at: nowIso }])
    .select('id, name, created_at, updated_at')
    .single();

  if (insertErr) {
    if (insertErr.code === '23505') {
      const err = new Error(`"${cleanName}" already exists.`);
      err.status = 409;
      err.code = 'DUPLICATE_DELIVERY_OPTION';
      throw err;
    }
    throw new Error(`Failed to create delivery option: ${insertErr.message}`);
  }

  return created;
}
