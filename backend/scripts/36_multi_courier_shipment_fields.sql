-- ============================================================================
-- 36_multi_courier_shipment_fields.sql
-- MILASTY Admin Multi-Courier Selection: Additional Booked Courier Metadata
--
-- Adds optional columns to public.orders to store the selected courier provider,
-- service type (Surface/Air), zone, quoted shipping rate, and actual Shiprath
-- booking cost separately from customer-paid delivery_fee.
-- Compatible with 13_add_shipment_columns_to_orders.sql,
-- 15_shipping_automation_columns.sql, and 32_shipment_pickup_and_shipping_slip.sql.
-- Safe to run multiple times (idempotent IF NOT EXISTS).
-- Note: Backend also stores these fields inside shipment_booking_response._milasty_meta
-- via safeUpdateOrder so older schemas continue functioning seamlessly.
-- ============================================================================

ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS booked_service_provider TEXT;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS booked_zone_name TEXT;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS booked_product_type_name TEXT;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS quoted_shipping_charge NUMERIC;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS actual_booking_charge NUMERIC;

-- Speeds up duplicate AWB verification across orders (safe even if legacy data has duplicates)
CREATE INDEX IF NOT EXISTS orders_awb_number_lookup_idx
  ON public.orders (awb_number)
  WHERE awb_number IS NOT NULL AND btrim(awb_number) <> '';

-- Optional strict database-level AWB uniqueness guarantee (run only after verifying zero legacy duplicate AWBs):
-- CREATE UNIQUE INDEX IF NOT EXISTS orders_awb_number_unique
--   ON public.orders (awb_number)
--   WHERE awb_number IS NOT NULL AND btrim(awb_number) <> '';

NOTIFY pgrst, 'reload schema';
