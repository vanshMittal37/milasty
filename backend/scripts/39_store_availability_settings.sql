-- Migration 39: Store Availability Settings (Store Pause Mode)
-- Safe to execute multiple times (idempotent DDL). Does not affect existing orders, payments, or products.

BEGIN;

CREATE TABLE IF NOT EXISTS public.store_availability_settings (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  orders_paused BOOLEAN NOT NULL DEFAULT false,
  pause_message TEXT NOT NULL DEFAULT 'We''re taking a short break to prepare your favourite treats. Orders will resume soon. Thank you for your patience!',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by TEXT,
  CONSTRAINT store_availability_pause_message_length CHECK (char_length(pause_message) <= 300)
);

-- Seed singleton row in "accepting orders" state so production behavior is unchanged by default.
INSERT INTO public.store_availability_settings (id, orders_paused, pause_message)
VALUES (
  1,
  false,
  'We''re taking a short break to prepare your favourite treats. Orders will resume soon. Thank you for your patience!'
)
ON CONFLICT (id) DO NOTHING;

-- Enable Row Level Security and restrict direct client access; backend uses service_role only.
ALTER TABLE public.store_availability_settings ENABLE ROW LEVEL SECURITY;

REVOKE ALL PRIVILEGES
  ON TABLE public.store_availability_settings
  FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE
  ON TABLE public.store_availability_settings
  TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
