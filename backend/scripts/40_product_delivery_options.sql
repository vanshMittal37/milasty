-- Migration 40: Dynamic Product Delivery Availability Options
-- Safe to execute multiple times (idempotent DDL). Preserves all existing products and variants.

BEGIN;

CREATE TABLE IF NOT EXISTS public.delivery_options (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT delivery_options_name_length CHECK (char_length(BTRIM(name)) BETWEEN 1 AND 120)
);

-- Enforce case-insensitive uniqueness on trimmed delivery option names
CREATE UNIQUE INDEX IF NOT EXISTS delivery_options_name_lower_unique
  ON public.delivery_options (LOWER(BTRIM(name)));

-- Seed the two default delivery options
INSERT INTO public.delivery_options (name)
SELECT v.name
  FROM (VALUES ('All India Delivery Available'), ('Delhi NCR Delivery Available')) AS v(name)
 WHERE NOT EXISTS (
   SELECT 1 FROM public.delivery_options d WHERE LOWER(BTRIM(d.name)) = LOWER(BTRIM(v.name))
 );

-- Add nullable foreign key on existing products table (never deletes or recreates products)
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS delivery_option_id UUID REFERENCES public.delivery_options(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_products_delivery_option_id
  ON public.products (delivery_option_id);

-- Backfill existing products to "All India Delivery Available" to preserve current displayed info
UPDATE public.products
   SET delivery_option_id = (
     SELECT id FROM public.delivery_options
      WHERE LOWER(BTRIM(name)) = LOWER('All India Delivery Available')
      LIMIT 1
   )
 WHERE delivery_option_id IS NULL;

-- Row Level Security: restrict direct client access; backend uses service_role only
ALTER TABLE public.delivery_options ENABLE ROW LEVEL SECURITY;

REVOKE ALL PRIVILEGES
  ON TABLE public.delivery_options
  FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE
  ON TABLE public.delivery_options
  TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
