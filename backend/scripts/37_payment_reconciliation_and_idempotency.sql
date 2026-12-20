BEGIN;

-- 37_payment_reconciliation_and_idempotency.sql

-- 1. Ensure required payment columns exist

ALTER TABLE public.orders
ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;

ALTER TABLE public.orders
ADD COLUMN IF NOT EXISTS razorpay_order_id TEXT;

ALTER TABLE public.orders
ADD COLUMN IF NOT EXISTS razorpay_payment_id TEXT;

ALTER TABLE public.orders
ADD COLUMN IF NOT EXISTS razorpay_signature TEXT;

ALTER TABLE public.orders
ADD COLUMN IF NOT EXISTS recipient_name TEXT;

ALTER TABLE public.orders
ADD COLUMN IF NOT EXISTS recipient_phone TEXT;


-- 2. Prevent duplicate Razorpay orders

CREATE UNIQUE INDEX IF NOT EXISTS
orders_razorpay_order_id_unique
ON public.orders (razorpay_order_id)
WHERE razorpay_order_id IS NOT NULL;


-- 3. Prevent duplicate Razorpay payments

CREATE UNIQUE INDEX IF NOT EXISTS
orders_razorpay_payment_id_unique
ON public.orders (razorpay_payment_id)
WHERE razorpay_payment_id IS NOT NULL;


-- 4. Payment reconciliation tracking columns

ALTER TABLE public.payment_sessions
ADD COLUMN IF NOT EXISTS razorpay_payment_id TEXT;

ALTER TABLE public.payment_sessions
ADD COLUMN IF NOT EXISTS reconciled_at TIMESTAMPTZ;

ALTER TABLE public.payment_sessions
ADD COLUMN IF NOT EXISTS recovery_attempts
INTEGER NOT NULL DEFAULT 0;

ALTER TABLE public.payment_sessions
ADD COLUMN IF NOT EXISTS last_error TEXT;

CREATE INDEX IF NOT EXISTS
idx_payment_sessions_status_created_at
ON public.payment_sessions (status, created_at);


-- 5. Create payment audit log table

CREATE TABLE IF NOT EXISTS public.payment_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_type TEXT NOT NULL,
    source TEXT NOT NULL,
    razorpay_order_id TEXT,
    razorpay_payment_id TEXT,
    order_id UUID,
    status TEXT NOT NULL,
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    error_message TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);


-- 6. Payment audit indexes

CREATE INDEX IF NOT EXISTS
idx_payment_events_rzp_order_id
ON public.payment_events (razorpay_order_id);

CREATE INDEX IF NOT EXISTS
idx_payment_events_created_at
ON public.payment_events (created_at DESC);


-- 7. Enable Row Level Security

ALTER TABLE public.payment_events
ENABLE ROW LEVEL SECURITY;


-- 8. Restrict public access to payment audit logs

REVOKE ALL PRIVILEGES
ON TABLE public.payment_events
FROM PUBLIC, anon, authenticated;


-- 9. Allow backend service-role access

GRANT SELECT, INSERT
ON TABLE public.payment_events
TO service_role;


-- 10. Refresh Supabase PostgREST schema cache

NOTIFY pgrst, 'reload schema';

COMMIT;