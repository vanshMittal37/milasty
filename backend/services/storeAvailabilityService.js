import { supabase } from '../config/supabase.js';

export const DEFAULT_PAUSE_MESSAGE =
  "We're taking a short break to prepare your favourite treats. Orders will resume soon. Thank you for your patience!";
export const MAX_PAUSE_MESSAGE_LENGTH = 300;
const SINGLETON_ID = 1;

/**
 * Checks whether a Supabase/PostgREST error means Migration 39 has not yet been applied.
 * When the table does not exist yet, production stays in default "accepting orders" mode.
 */
function isMissingTableError(err) {
  if (!err) return false;
  const code = String(err.code || '');
  const msg = String(err.message || '');
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    /store_availability_settings.*does not exist/i.test(msg) ||
    /Could not find the table '.*store_availability_settings'/i.test(msg)
  );
}

/**
 * Strips HTML tags and control characters so messages are strictly plain text.
 * Frontend also renders messages strictly as React text nodes (never dangerouslySetInnerHTML).
 */
export function sanitizePauseMessage(raw) {
  if (raw === null || raw === undefined) return '';
  return String(raw)
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?>[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]*>/g, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Validates admin PATCH payload for store availability settings.
 */
export function validateAvailabilityUpdate(body = {}) {
  const rawPaused = body.ordersPaused !== undefined ? body.ordersPaused : body.orders_paused;
  if (typeof rawPaused !== 'boolean') {
    return { valid: false, message: 'ordersPaused must be a boolean (true or false).' };
  }

  const rawMessage = body.pauseMessage !== undefined ? body.pauseMessage : body.pause_message;
  if (rawMessage !== undefined && rawMessage !== null && typeof rawMessage !== 'string') {
    return { valid: false, message: 'pauseMessage must be a text string.' };
  }

  const sanitized = rawMessage === undefined || rawMessage === null
    ? DEFAULT_PAUSE_MESSAGE
    : sanitizePauseMessage(rawMessage);

  if (rawPaused && !sanitized) {
    return { valid: false, message: 'A customer announcement message is required when pausing new orders.' };
  }
  if (sanitized.length > MAX_PAUSE_MESSAGE_LENGTH) {
    return { valid: false, message: `Announcement message must be ${MAX_PAUSE_MESSAGE_LENGTH} characters or fewer.` };
  }

  return {
    valid: true,
    ordersPaused: rawPaused,
    pauseMessage: sanitized || DEFAULT_PAUSE_MESSAGE,
  };
}

/**
 * Reads the authoritative singleton store_availability_settings row directly from Supabase.
 * Never relies on stale in-memory cache for order/payment enforcement.
 */
export async function getStoreAvailability(db = supabase) {
  const { data, error } = await db
    .from('store_availability_settings')
    .select('id, orders_paused, pause_message, updated_at, updated_by')
    .eq('id', SINGLETON_ID)
    .maybeSingle();

  if (error) {
    if (isMissingTableError(error)) {
      return {
        ordersPaused: false,
        pauseMessage: DEFAULT_PAUSE_MESSAGE,
        updatedAt: null,
        updatedBy: null,
        migrationPending: true,
      };
    }
    throw new Error(`Unable to verify store availability: ${error.message}`);
  }

  if (!data) {
    return {
      ordersPaused: false,
      pauseMessage: DEFAULT_PAUSE_MESSAGE,
      updatedAt: null,
      updatedBy: null,
      migrationPending: false,
    };
  }

  return {
    ordersPaused: Boolean(data.orders_paused),
    pauseMessage: sanitizePauseMessage(data.pause_message) || DEFAULT_PAUSE_MESSAGE,
    updatedAt: data.updated_at || null,
    updatedBy: data.updated_by || null,
    migrationPending: false,
  };
}

/**
 * Checks whether new orders and payment initiations are currently allowed.
 * Fails closed (503) on unexpected database errors so paused stores cannot accept orders blindly.
 */
export async function checkOrderAcceptance(db = supabase) {
  try {
    const state = await getStoreAvailability(db);
    if (state.ordersPaused) {
      return {
        allowed: false,
        status: 409,
        code: 'STORE_ORDERS_PAUSED',
        ordersPaused: true,
        pauseMessage: state.pauseMessage,
        message: state.pauseMessage,
      };
    }
    return {
      allowed: true,
      ordersPaused: false,
      pauseMessage: state.pauseMessage,
    };
  } catch (err) {
    return {
      allowed: false,
      status: 503,
      code: 'STORE_AVAILABILITY_UNAVAILABLE',
      ordersPaused: true,
      pauseMessage: DEFAULT_PAUSE_MESSAGE,
      message: 'Unable to confirm store availability right now. Please try again in a moment.',
      error: err.message,
    };
  }
}

/**
 * Updates the singleton store_availability_settings row atomically in Supabase.
 */
export async function updateStoreAvailability({ ordersPaused, pauseMessage, updatedBy = null }, db = supabase) {
  const nowIso = new Date().toISOString();
  const payload = {
    id: SINGLETON_ID,
    orders_paused: Boolean(ordersPaused),
    pause_message: sanitizePauseMessage(pauseMessage) || DEFAULT_PAUSE_MESSAGE,
    updated_at: nowIso,
    updated_by: updatedBy ? String(updatedBy).slice(0, 160) : null,
  };

  const { data, error } = await db
    .from('store_availability_settings')
    .upsert(payload, { onConflict: 'id' })
    .select('id, orders_paused, pause_message, updated_at, updated_by')
    .single();

  if (error) {
    if (isMissingTableError(error)) {
      const err = new Error('Store availability table is not yet created. Run Migration 39 (scripts/39_store_availability_settings.sql) in Supabase first.');
      err.status = 503;
      err.code = 'MIGRATION_REQUIRED';
      throw err;
    }
    throw new Error(`Failed to save store availability settings: ${error.message}`);
  }

  return {
    ordersPaused: Boolean(data.orders_paused),
    pauseMessage: sanitizePauseMessage(data.pause_message) || DEFAULT_PAUSE_MESSAGE,
    updatedAt: data.updated_at || nowIso,
    updatedBy: data.updated_by || null,
  };
}
