-- ==============================================================================
-- 35_product_availability_and_nutrition_order.sql
-- MILASTY: Replace numerical stock management with boolean product/variant
-- availability, and support deterministic nutrition facts display order.
-- Note: Existing stock and in_stock columns are intentionally preserved.
-- ==============================================================================

-- 1. Add boolean availability column to products
ALTER TABLE public.products
ADD COLUMN IF NOT EXISTS is_available BOOLEAN NOT NULL DEFAULT true;

-- 2. Add boolean availability column to product_variants
ALTER TABLE public.product_variants
ADD COLUMN IF NOT EXISTS is_available BOOLEAN NOT NULL DEFAULT true;

-- 3. Backfill any NULL values cleanly (default available = true)
UPDATE public.products
SET is_available = true
WHERE is_available IS NULL;

UPDATE public.product_variants
SET is_available = true
WHERE is_available IS NULL;

-- 4. Indexes for availability filtering/analytics
CREATE INDEX IF NOT EXISTS idx_products_is_available ON public.products(is_available);
CREATE INDEX IF NOT EXISTS idx_product_variants_is_available ON public.product_variants(is_available);
