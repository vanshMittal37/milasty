-- Migration 38: True Database-Level Transactional Order Finalization & Line-Item Idempotency
-- Safe to execute multiple times (idempotent DDL). Preserves historical orders and order_items (line_key = NULL).

BEGIN;

-- 1. Deterministic line_key on order_items so concurrent/retried writers can never insert duplicate lines.
--    Historical rows keep line_key = NULL and remain unaffected.
ALTER TABLE public.order_items ADD COLUMN IF NOT EXISTS line_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS order_items_order_id_line_key_unique
  ON public.order_items (order_id, line_key)
  WHERE line_key IS NOT NULL;

-- 2. Single ACID PL/pgSQL transaction for orders + order_items + coupons/coupon_usages + payment_sessions
CREATE OR REPLACE FUNCTION public.finalize_payment_order_atomic(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uuid_regex CONSTANT TEXT := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_num_regex CONSTANT TEXT := '^[0-9]+(\.[0-9]+)?$';
  v_int_pos_regex CONSTANT TEXT := '^[1-9][0-9]*$';

  v_rzp_order_id TEXT;
  v_rzp_payment_id TEXT;
  v_payment_order_id TEXT;
  v_lock_first TEXT;
  v_lock_second TEXT;

  v_user_id_text TEXT;
  v_user_id UUID := NULL;
  v_coupon_id_text TEXT;
  v_coupon_id UUID := NULL;
  v_coupon_code TEXT;
  v_paid_at TIMESTAMPTZ;

  v_subtotal NUMERIC;
  v_delivery_fee NUMERIC;
  v_discount_amount NUMERIC;
  v_grand_total NUMERIC;
  v_expected_grand_total NUMERIC;
  v_selected_delivery_fee NUMERIC;
  v_captured_currency TEXT;
  v_captured_amount_paise BIGINT;

  v_items JSONB;
  v_items_count INTEGER := 0;
  v_idx INTEGER := 0;
  v_item JSONB;
  v_line_key TEXT;
  v_seen_line_keys TEXT[] := ARRAY[]::TEXT[];
  v_item_product_id_text TEXT;
  v_item_product_id UUID;
  v_item_variant_id_text TEXT;
  v_item_variant_id UUID;
  v_item_title TEXT;
  v_item_qty INTEGER;
  v_item_unit_price NUMERIC;
  v_item_total_price NUMERIC;
  v_computed_items_subtotal NUMERIC := 0;

  v_matching_order_count INTEGER := 0;
  v_session_row public.payment_sessions%ROWTYPE;
  v_has_session BOOLEAN := FALSE;
  v_session_data JSONB;
  v_session_user_id_text TEXT;
  v_session_user_id UUID := NULL;
  v_session_grand_total NUMERIC;
  v_session_amount_paise BIGINT;
  v_session_items JSONB;
  v_session_item JSONB;
  v_session_item_product_id_text TEXT;
  v_session_item_qty INTEGER;
  v_session_item_total NUMERIC;
  v_order public.orders%ROWTYPE;
  v_action TEXT := 'created';
  v_existing_item_count INTEGER := 0;
  v_existing_items_sum NUMERIC := 0;
  v_inserted_item_count INTEGER := 0;
  v_matched_coupon_id UUID := NULL;
  v_updated_sessions INTEGER := 0;
  v_order_items_json JSONB := '[]'::jsonb;
BEGIN
  IF p_payload IS NULL OR jsonb_typeof(p_payload) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Payload must be a JSON object';
  END IF;

  -- 1. Validate Razorpay order ID & captured payment ID coupling
  v_rzp_order_id := NULLIF(BTRIM(p_payload->>'razorpay_order_id'), '');
  v_rzp_payment_id := NULLIF(BTRIM(p_payload->>'razorpay_payment_id'), '');
  v_payment_order_id := NULLIF(BTRIM(p_payload->>'payment_order_id'), '');

  IF v_rzp_order_id IS NULL OR v_rzp_payment_id IS NULL THEN
    RAISE EXCEPTION 'Both razorpay_order_id and razorpay_payment_id are required for Razorpay finalization';
  END IF;

  IF v_rzp_order_id = v_rzp_payment_id THEN
    RAISE EXCEPTION 'razorpay_order_id and razorpay_payment_id must be distinct identifiers';
  END IF;

  IF v_payment_order_id IS NULL OR v_payment_order_id <> v_rzp_order_id THEN
    RAISE EXCEPTION 'Payment/order mismatch: payment_order_id is required and must equal %, got %',
      v_rzp_order_id, COALESCE(v_payment_order_id, 'NULL');
  END IF;

  -- Validate optional UUID & timestamp inputs strictly without silently masking malformed values
  v_user_id_text := NULLIF(BTRIM(p_payload->>'user_id'), '');
  IF v_user_id_text IS NOT NULL THEN
    IF NOT (v_user_id_text ~* v_uuid_regex) THEN
      RAISE EXCEPTION 'Invalid user_id UUID format: %', v_user_id_text;
    END IF;
    v_user_id := v_user_id_text::uuid;
  END IF;

  v_coupon_id_text := NULLIF(BTRIM(p_payload->>'coupon_id'), '');
  IF v_coupon_id_text IS NOT NULL THEN
    IF NOT (v_coupon_id_text ~* v_uuid_regex) THEN
      RAISE EXCEPTION 'Invalid coupon_id UUID format: %', v_coupon_id_text;
    END IF;
    v_coupon_id := v_coupon_id_text::uuid;
  END IF;

  v_coupon_code := NULLIF(BTRIM(p_payload->>'coupon_code'), '');
  v_paid_at := COALESCE(NULLIF(BTRIM(p_payload->>'paid_at'), '')::timestamptz, now());

  -- 2. NULL-safe strict non-negative financial & currency validation (rejects missing, empty, and JSON null)
  IF COALESCE(jsonb_typeof(p_payload->'subtotal'), '') NOT IN ('number', 'string')
     OR COALESCE(NULLIF(BTRIM(p_payload->>'subtotal'), ''), '') !~ v_num_regex THEN
    RAISE EXCEPTION 'Invalid or missing subtotal';
  END IF;
  v_subtotal := (BTRIM(p_payload->>'subtotal'))::numeric;

  IF COALESCE(jsonb_typeof(p_payload->'delivery_fee'), '') NOT IN ('number', 'string')
     OR COALESCE(NULLIF(BTRIM(p_payload->>'delivery_fee'), ''), '') !~ v_num_regex THEN
    RAISE EXCEPTION 'Invalid or missing delivery_fee';
  END IF;
  v_delivery_fee := (BTRIM(p_payload->>'delivery_fee'))::numeric;

  IF COALESCE(jsonb_typeof(p_payload->'discount_amount'), '') NOT IN ('number', 'string')
     OR COALESCE(NULLIF(BTRIM(p_payload->>'discount_amount'), ''), '') !~ v_num_regex THEN
    RAISE EXCEPTION 'Invalid or missing discount_amount';
  END IF;
  v_discount_amount := (BTRIM(p_payload->>'discount_amount'))::numeric;

  IF COALESCE(jsonb_typeof(p_payload->'grand_total'), '') NOT IN ('number', 'string')
     OR COALESCE(NULLIF(BTRIM(p_payload->>'grand_total'), ''), '') !~ v_num_regex THEN
    RAISE EXCEPTION 'Invalid or missing grand_total';
  END IF;
  v_grand_total := (BTRIM(p_payload->>'grand_total'))::numeric;

  IF (p_payload ? 'selected_delivery_fee') AND jsonb_typeof(p_payload->'selected_delivery_fee') IS DISTINCT FROM 'null' THEN
    IF COALESCE(jsonb_typeof(p_payload->'selected_delivery_fee'), '') NOT IN ('number', 'string')
       OR COALESCE(NULLIF(BTRIM(p_payload->>'selected_delivery_fee'), ''), '') !~ v_num_regex THEN
      RAISE EXCEPTION 'Invalid selected_delivery_fee';
    END IF;
    v_selected_delivery_fee := (BTRIM(p_payload->>'selected_delivery_fee'))::numeric;
  ELSE
    v_selected_delivery_fee := v_delivery_fee;
  END IF;

  v_captured_currency := UPPER(NULLIF(BTRIM(p_payload->>'captured_currency'), ''));
  IF v_captured_currency IS DISTINCT FROM 'INR' THEN
    RAISE EXCEPTION 'Invalid or unsupported payment currency: expected INR, received %', COALESCE(v_captured_currency, 'NULL');
  END IF;

  IF COALESCE(jsonb_typeof(p_payload->'captured_amount_paise'), '') NOT IN ('number', 'string')
     OR COALESCE(NULLIF(BTRIM(p_payload->>'captured_amount_paise'), ''), '') !~ '^[0-9]+$' THEN
    RAISE EXCEPTION 'Invalid or missing captured_amount_paise';
  END IF;
  v_captured_amount_paise := (BTRIM(p_payload->>'captured_amount_paise'))::bigint;

  IF v_discount_amount > (v_subtotal + v_delivery_fee) THEN
    RAISE EXCEPTION 'Invalid discount_amount (%): exceeds subtotal (%) + delivery_fee (%)', v_discount_amount, v_subtotal, v_delivery_fee;
  END IF;

  v_expected_grand_total := ROUND(v_subtotal - v_discount_amount + v_delivery_fee, 2);
  IF ABS(ROUND(v_grand_total, 2) - v_expected_grand_total) > 0.01 THEN
    RAISE EXCEPTION 'Financial total mismatch: subtotal (%) - discount (%) + delivery (%) = %, got grand_total (%)',
      v_subtotal, v_discount_amount, v_delivery_fee, v_expected_grand_total, v_grand_total;
  END IF;

  IF ROUND(v_grand_total * 100)::bigint <> v_captured_amount_paise THEN
    RAISE EXCEPTION 'Verified payment amount mismatch: expected % paise for grand_total %, got % paise',
      ROUND(v_grand_total * 100)::bigint, v_grand_total, v_captured_amount_paise;
  END IF;

  -- 3. NULL-safe validation of items array & every line item (line_key, FK, positive integer qty, price math)
  IF jsonb_typeof(p_payload->'items') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'items must be a non-null JSON array';
  END IF;
  v_items := p_payload->'items';
  v_items_count := jsonb_array_length(v_items);

  IF v_items_count > 0 THEN
    FOR v_idx IN 0 .. (v_items_count - 1) LOOP
      v_item := v_items -> v_idx;
      IF v_item IS NULL OR jsonb_typeof(v_item) IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION 'Order item at index % must be a JSON object', v_idx;
      END IF;

      v_line_key := NULLIF(BTRIM(v_item->>'line_key'), '');
      IF v_line_key IS NULL THEN
        RAISE EXCEPTION 'Order item at index % is missing required non-empty line_key', v_idx;
      END IF;
      IF v_line_key = ANY(v_seen_line_keys) THEN
        RAISE EXCEPTION 'Duplicate line_key % detected in order items payload', v_line_key;
      END IF;
      v_seen_line_keys := array_append(v_seen_line_keys, v_line_key);

      v_item_product_id_text := NULLIF(BTRIM(v_item->>'product_id'), '');
      IF v_item_product_id_text IS NULL OR NOT (v_item_product_id_text ~* v_uuid_regex) THEN
        RAISE EXCEPTION 'Order item % has invalid or missing product_id', v_line_key;
      END IF;
      v_item_product_id := v_item_product_id_text::uuid;
      IF NOT EXISTS (SELECT 1 FROM public.products p WHERE p.id = v_item_product_id) THEN
        RAISE EXCEPTION 'Referenced product_id % for item % does not exist', v_item_product_id, v_line_key;
      END IF;

      v_item_variant_id_text := NULLIF(BTRIM(v_item->>'variant_id'), '');
      IF v_item_variant_id_text IS NOT NULL THEN
        IF NOT (v_item_variant_id_text ~* v_uuid_regex) THEN
          RAISE EXCEPTION 'Order item % has invalid variant_id %', v_line_key, v_item_variant_id_text;
        END IF;
        v_item_variant_id := v_item_variant_id_text::uuid;
        IF NOT EXISTS (
          SELECT 1
            FROM public.product_variants pv
           WHERE pv.id = v_item_variant_id
             AND pv.product_id = v_item_product_id
        ) THEN
          RAISE EXCEPTION 'Referenced variant_id % does not belong to product_id %', v_item_variant_id, v_item_product_id;
        END IF;
      END IF;

      v_item_title := NULLIF(BTRIM(v_item->>'product_title'), '');
      IF v_item_title IS NULL THEN
        RAISE EXCEPTION 'Order item % is missing required product_title', v_line_key;
      END IF;

      IF COALESCE(jsonb_typeof(v_item->'quantity'), '') NOT IN ('number', 'string')
         OR COALESCE(NULLIF(BTRIM(v_item->>'quantity'), ''), '') !~ v_int_pos_regex THEN
        RAISE EXCEPTION 'Order item % must have a positive integer quantity', v_line_key;
      END IF;
      v_item_qty := (BTRIM(v_item->>'quantity'))::integer;

      IF COALESCE(jsonb_typeof(v_item->'unit_price'), '') NOT IN ('number', 'string')
         OR COALESCE(NULLIF(BTRIM(v_item->>'unit_price'), ''), '') !~ v_num_regex THEN
        RAISE EXCEPTION 'Order item % has invalid or missing unit_price', v_line_key;
      END IF;
      v_item_unit_price := (BTRIM(v_item->>'unit_price'))::numeric;

      IF COALESCE(jsonb_typeof(v_item->'total_price'), '') NOT IN ('number', 'string')
         OR COALESCE(NULLIF(BTRIM(v_item->>'total_price'), ''), '') !~ v_num_regex THEN
        RAISE EXCEPTION 'Order item % has invalid or missing total_price', v_line_key;
      END IF;
      v_item_total_price := (BTRIM(v_item->>'total_price'))::numeric;

      IF ABS(ROUND(v_item_total_price, 2) - ROUND(v_item_unit_price * v_item_qty, 2)) > 0.01 THEN
        RAISE EXCEPTION 'Order item % total_price mismatch: % * % != %',
          v_line_key, v_item_unit_price, v_item_qty, v_item_total_price;
      END IF;

      IF (v_item ? 'shipping_weight') AND jsonb_typeof(v_item->'shipping_weight') IS DISTINCT FROM 'null'
         AND NULLIF(BTRIM(v_item->>'shipping_weight'), '') IS NOT NULL
         AND BTRIM(v_item->>'shipping_weight') !~ v_num_regex THEN
        RAISE EXCEPTION 'Order item % has invalid shipping_weight', v_line_key;
      END IF;

      v_computed_items_subtotal := v_computed_items_subtotal + ROUND(v_item_total_price, 2);
    END LOOP;

    IF ABS(ROUND(v_subtotal, 2) - ROUND(v_computed_items_subtotal, 2)) > 0.02 THEN
      RAISE EXCEPTION 'Order subtotal mismatch: payload subtotal=% vs sum(items)=%',
        v_subtotal, v_computed_items_subtotal;
    END IF;
  END IF;

  -- 4. Deadlock-free ordered transaction advisory locks serializing both order and payment IDs across backend instances
  IF v_rzp_order_id <= v_rzp_payment_id THEN
    v_lock_first := v_rzp_order_id;
    v_lock_second := v_rzp_payment_id;
  ELSE
    v_lock_first := v_rzp_payment_id;
    v_lock_second := v_rzp_order_id;
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(v_lock_first));
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(v_lock_second));

  -- 4B. Lock trusted payment_sessions row and verify snapshot matches finalization payload
  SELECT *
    INTO v_session_row
    FROM public.payment_sessions
   WHERE razorpay_order_id = v_rzp_order_id
   FOR UPDATE;
  v_has_session := FOUND;

  IF v_has_session THEN
    IF v_session_row.status = 'paid'
       AND NULLIF(BTRIM(v_session_row.razorpay_payment_id), '') IS NOT NULL
       AND v_session_row.razorpay_payment_id <> v_rzp_payment_id THEN
      RAISE EXCEPTION 'Conflicting razorpay_payment_id already finalized on payment_sessions for %', v_rzp_order_id;
    END IF;

    v_session_data := v_session_row.data;
    IF v_session_data IS NULL OR jsonb_typeof(v_session_data) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'Trusted payment_sessions.data snapshot is missing or invalid for %', v_rzp_order_id;
    END IF;

    -- Verify user_id matches trusted session snapshot
    v_session_user_id_text := NULLIF(BTRIM(v_session_data->>'user_id'), '');
    IF v_session_user_id_text IS NOT NULL THEN
      IF v_session_user_id_text !~* v_uuid_regex THEN
        RAISE EXCEPTION 'Trusted payment session user_id is malformed for %', v_rzp_order_id;
      END IF;
      v_session_user_id := v_session_user_id_text::uuid;
    END IF;
    IF v_session_user_id IS DISTINCT FROM v_user_id THEN
      RAISE EXCEPTION 'Payment session user_id mismatch for %: session=%, payload=%',
        v_rzp_order_id, v_session_user_id, v_user_id;
    END IF;

    -- Verify amount matches trusted session snapshot (grandTotal and/or amountInPaise)
    IF COALESCE(jsonb_typeof(v_session_data->'grandTotal'), '') NOT IN ('number', 'string')
       OR COALESCE(NULLIF(BTRIM(v_session_data->>'grandTotal'), ''), '') !~ v_num_regex THEN
      RAISE EXCEPTION 'Trusted payment session grandTotal is missing or invalid for %', v_rzp_order_id;
    END IF;
    v_session_grand_total := (BTRIM(v_session_data->>'grandTotal'))::numeric;
    IF ABS(ROUND(v_session_grand_total, 2) - ROUND(v_grand_total, 2)) > 0.01 THEN
      RAISE EXCEPTION 'Payment session grandTotal mismatch for %: session=%, payload=%',
        v_rzp_order_id, v_session_grand_total, v_grand_total;
    END IF;

    IF (v_session_data ? 'amountInPaise') AND jsonb_typeof(v_session_data->'amountInPaise') IS DISTINCT FROM 'null' THEN
      IF COALESCE(jsonb_typeof(v_session_data->'amountInPaise'), '') NOT IN ('number', 'string')
         OR COALESCE(NULLIF(BTRIM(v_session_data->>'amountInPaise'), ''), '') !~ '^[0-9]+$' THEN
        RAISE EXCEPTION 'Trusted payment session amountInPaise is invalid for %', v_rzp_order_id;
      END IF;
      v_session_amount_paise := (BTRIM(v_session_data->>'amountInPaise'))::bigint;
      IF v_session_amount_paise <> v_captured_amount_paise THEN
        RAISE EXCEPTION 'Payment session amountInPaise mismatch for %: session=%, captured=%',
          v_rzp_order_id, v_session_amount_paise, v_captured_amount_paise;
      END IF;
    END IF;

    -- Verify items snapshot matches payload (count, product_id, quantity, total_price)
    IF jsonb_typeof(v_session_data->'items') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'Trusted payment session items snapshot is missing or invalid for %', v_rzp_order_id;
    END IF;
    v_session_items := v_session_data->'items';
    IF v_items_count > 0 THEN
      IF jsonb_array_length(v_session_items) <> v_items_count THEN
        RAISE EXCEPTION 'Payment session items count mismatch for %: session=%, payload=%',
          v_rzp_order_id, jsonb_array_length(v_session_items), v_items_count;
      END IF;
      FOR v_idx IN 0 .. (v_items_count - 1) LOOP
        v_session_item := v_session_items -> v_idx;
        v_item := v_items -> v_idx;
        v_session_item_product_id_text := NULLIF(BTRIM(v_session_item->>'product_id'), '');
        IF v_session_item_product_id_text IS DISTINCT FROM NULLIF(BTRIM(v_item->>'product_id'), '') THEN
          RAISE EXCEPTION 'Payment session item % product_id mismatch for %: session=%, payload=%',
            v_idx, v_rzp_order_id, v_session_item_product_id_text, v_item->>'product_id';
        END IF;
        IF COALESCE(jsonb_typeof(v_session_item->'quantity'), '') NOT IN ('number', 'string')
           OR COALESCE(NULLIF(BTRIM(v_session_item->>'quantity'), ''), '') !~ v_int_pos_regex THEN
          RAISE EXCEPTION 'Trusted payment session item % quantity is invalid for %', v_idx, v_rzp_order_id;
        END IF;
        v_session_item_qty := (BTRIM(v_session_item->>'quantity'))::integer;
        IF v_session_item_qty <> (BTRIM(v_item->>'quantity'))::integer THEN
          RAISE EXCEPTION 'Payment session item % quantity mismatch for %: session=%, payload=%',
            v_idx, v_rzp_order_id, v_session_item_qty, v_item->>'quantity';
        END IF;
        IF COALESCE(jsonb_typeof(v_session_item->'total_price'), '') NOT IN ('number', 'string')
           OR COALESCE(NULLIF(BTRIM(v_session_item->>'total_price'), ''), '') !~ v_num_regex THEN
          RAISE EXCEPTION 'Trusted payment session item % total_price is invalid for %', v_idx, v_rzp_order_id;
        END IF;
        v_session_item_total := (BTRIM(v_session_item->>'total_price'))::numeric;
        IF ABS(ROUND(v_session_item_total, 2) - ROUND((BTRIM(v_item->>'total_price'))::numeric, 2)) > 0.01 THEN
          RAISE EXCEPTION 'Payment session item % total_price mismatch for %: session=%, payload=%',
            v_idx, v_rzp_order_id, v_session_item_total, v_item->>'total_price';
        END IF;
      END LOOP;
    END IF;
  END IF;

  -- Reject split/conflicting payment vs order references across separate rows
  SELECT COUNT(DISTINCT id)
    INTO v_matching_order_count
    FROM public.orders
   WHERE razorpay_order_id = v_rzp_order_id
      OR razorpay_payment_id = v_rzp_payment_id
      OR payment_id IN (v_rzp_order_id, v_rzp_payment_id);

  IF v_matching_order_count > 1 THEN
    RAISE EXCEPTION 'Conflicting order rows match razorpay_order_id % and razorpay_payment_id %',
      v_rzp_order_id, v_rzp_payment_id;
  END IF;

  -- 5. Check for existing order across all payment reference columns
  SELECT *
    INTO v_order
    FROM public.orders
   WHERE razorpay_payment_id = v_rzp_payment_id
      OR razorpay_order_id = v_rzp_order_id
      OR payment_id IN (v_rzp_payment_id, v_rzp_order_id)
   ORDER BY created_at ASC
   LIMIT 1;

  IF v_order.id IS NOT NULL THEN
    -- Verify state, payment references, ownership, amount consistency & item completeness before touching anything
    IF LOWER(COALESCE(v_order.order_status, '')) IN ('cancelled', 'canceled', 'refunded')
       OR LOWER(COALESCE(v_order.payment_status, '')) IN ('refunded', 'cancelled', 'canceled') THEN
      RAISE EXCEPTION 'Cannot finalize existing order % (%): invalid terminal state order_status=%, payment_status=%',
        v_order.id, v_order.order_number, v_order.order_status, v_order.payment_status;
    END IF;

    IF NULLIF(BTRIM(v_order.razorpay_order_id), '') IS NOT NULL AND v_order.razorpay_order_id <> v_rzp_order_id THEN
      RAISE EXCEPTION 'Conflicting razorpay_order_id on existing order %: existing=%, incoming=%',
        v_order.id, v_order.razorpay_order_id, v_rzp_order_id;
    END IF;

    IF NULLIF(BTRIM(v_order.razorpay_payment_id), '') IS NOT NULL AND v_order.razorpay_payment_id <> v_rzp_payment_id THEN
      RAISE EXCEPTION 'Conflicting razorpay_payment_id on existing order %: existing=%, incoming=%',
        v_order.id, v_order.razorpay_payment_id, v_rzp_payment_id;
    END IF;

    IF NULLIF(BTRIM(v_order.payment_id), '') IS NOT NULL AND v_order.payment_id NOT IN (v_rzp_payment_id, v_rzp_order_id) THEN
      RAISE EXCEPTION 'Conflicting payment_id on existing order %: existing=%, incoming=%',
        v_order.id, v_order.payment_id, v_rzp_payment_id;
    END IF;

    IF v_order.user_id IS DISTINCT FROM v_user_id THEN
      RAISE EXCEPTION 'Order ownership mismatch on existing order %: existing user_id=%, payload user_id=%',
        v_order.id, v_order.user_id, v_user_id;
    END IF;

    IF v_order.grand_total IS NULL
       OR ABS(ROUND(v_order.grand_total, 2) - ROUND(v_grand_total, 2)) > 0.01
       OR ROUND(v_order.grand_total * 100)::bigint <> v_captured_amount_paise THEN
      RAISE EXCEPTION 'Existing order % total mismatch: order grand_total=%, payload grand_total=%, captured_paise=%',
        v_order.id, v_order.grand_total, v_grand_total, v_captured_amount_paise;
    END IF;

    SELECT COUNT(*), COALESCE(SUM(total_price), 0)
      INTO v_existing_item_count, v_existing_items_sum
      FROM public.order_items
     WHERE order_id = v_order.id;

    IF v_existing_item_count = 0 THEN
      IF v_items_count = 0 THEN
        RAISE EXCEPTION 'Existing order % has zero order_items and payload items array is empty', v_order.id;
      END IF;

      FOR v_idx IN 0 .. (v_items_count - 1) LOOP
        v_item := v_items -> v_idx;
        INSERT INTO public.order_items (
          order_id,
          product_id,
          product_title,
          product_image,
          variant_id,
          variant_name,
          unit_price,
          quantity,
          total_price,
          shipping_weight,
          customization_note,
          line_key
        )
        VALUES (
          v_order.id,
          (NULLIF(BTRIM(v_item->>'product_id'), ''))::uuid,
          BTRIM(v_item->>'product_title'),
          NULLIF(BTRIM(v_item->>'product_image'), ''),
          CASE WHEN NULLIF(BTRIM(v_item->>'variant_id'), '') IS NOT NULL THEN (NULLIF(BTRIM(v_item->>'variant_id'), ''))::uuid ELSE NULL END,
          COALESCE(NULLIF(BTRIM(v_item->>'variant_name'), ''), 'Standard Pack'),
          (v_item->>'unit_price')::numeric,
          (v_item->>'quantity')::integer,
          (v_item->>'total_price')::numeric,
          NULLIF(BTRIM(v_item->>'shipping_weight'), '')::numeric,
          NULLIF(BTRIM(v_item->>'customization_note'), ''),
          BTRIM(v_item->>'line_key')
        );
        v_inserted_item_count := v_inserted_item_count + 1;
      END LOOP;

      IF v_inserted_item_count <> v_items_count THEN
        RAISE EXCEPTION 'Expected to attach % items to order %, inserted %', v_items_count, v_order.id, v_inserted_item_count;
      END IF;
    ELSE
      IF v_order.subtotal IS NOT NULL AND ABS(ROUND(v_order.subtotal, 2) - ROUND(v_existing_items_sum, 2)) > 0.02 THEN
        RAISE EXCEPTION 'Existing order % items incomplete: order subtotal=%, existing items sum=%',
          v_order.id, v_order.subtotal, v_existing_items_sum;
      END IF;
      IF v_items_count > 0 AND v_existing_item_count <> v_items_count THEN
        RAISE EXCEPTION 'Existing order % item count mismatch: existing %, payload %',
          v_order.id, v_existing_item_count, v_items_count;
      END IF;
    END IF;

    IF LOWER(COALESCE(v_order.payment_status, '')) = 'paid' THEN
      v_action := 'duplicate';
    ELSE
      UPDATE public.orders
         SET payment_status = 'paid',
             order_status = 'confirmed',
             payment_id = v_rzp_payment_id,
             razorpay_payment_id = v_rzp_payment_id,
             razorpay_order_id = v_rzp_order_id,
             paid_at = COALESCE(paid_at, v_paid_at, now())
       WHERE id = v_order.id
       RETURNING * INTO v_order;
      v_action := 'transitioned';
    END IF;

  ELSE
  -- 6. Fresh atomic creation: require matching trusted payment_sessions row & non-empty validated items array
    IF NOT v_has_session THEN
      RAISE EXCEPTION 'Expected exactly 1 matching payment_sessions row for %, updated 0 rows; rolling back order creation',
        v_rzp_order_id;
    END IF;
    IF v_items_count = 0 THEN
      RAISE EXCEPTION 'Cannot create paid order: items array must contain at least one item';
    END IF;

    INSERT INTO public.orders (
      order_number,
      user_id,
      customer_name,
      customer_email,
      customer_phone,
      shipping_address,
      pincode,
      subtotal,
      delivery_fee,
      discount_amount,
      coupon_id,
      coupon_code,
      grand_total,
      payment_method,
      payment_id,
      razorpay_order_id,
      razorpay_payment_id,
      paid_at,
      payment_status,
      order_status,
      shipment_status,
      selected_carrier_id,
      selected_courier_id,
      selected_product_id,
      selected_service_name,
      selected_delivery_fee,
      notes,
      delivery_city,
      delivery_state,
      recipient_name,
      recipient_phone,
      selected_rate_snapshot,
      shipping_rate_options,
      quoted_weight_kg,
      package_weight_kg,
      package_length_cm,
      package_width_cm,
      package_height_cm
    )
    VALUES (
      COALESCE(NULLIF(BTRIM(p_payload->>'order_number'), ''), 'MIL-' || RIGHT((EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::bigint::text, 6)),
      v_user_id,
      COALESCE(NULLIF(BTRIM(p_payload->>'customer_name'), ''), 'Customer'),
      COALESCE(p_payload->>'customer_email', ''),
      COALESCE(p_payload->>'customer_phone', ''),
      COALESCE(p_payload->>'shipping_address', ''),
      COALESCE(p_payload->>'pincode', ''),
      v_subtotal,
      v_delivery_fee,
      v_discount_amount,
      v_coupon_id,
      v_coupon_code,
      v_grand_total,
      COALESCE(NULLIF(BTRIM(p_payload->>'payment_method'), ''), 'razorpay'),
      v_rzp_payment_id,
      v_rzp_order_id,
      v_rzp_payment_id,
      v_paid_at,
      'paid',
      'confirmed',
      'not_created',
      NULLIF(p_payload->>'selected_carrier_id', ''),
      NULLIF(p_payload->>'selected_courier_id', ''),
      NULLIF(p_payload->>'selected_product_id', ''),
      NULLIF(p_payload->>'selected_service_name', ''),
      v_selected_delivery_fee,
      NULLIF(p_payload->>'notes', ''),
      NULLIF(p_payload->>'delivery_city', ''),
      NULLIF(p_payload->>'delivery_state', ''),
      NULLIF(p_payload->>'recipient_name', ''),
      NULLIF(p_payload->>'recipient_phone', ''),
      p_payload->'selected_rate_snapshot',
      p_payload->'shipping_rate_options',
      NULLIF(p_payload->>'quoted_weight_kg', '')::numeric,
      NULLIF(p_payload->>'package_weight_kg', '')::numeric,
      NULLIF(p_payload->>'package_length_cm', '')::numeric,
      NULLIF(p_payload->>'package_width_cm', '')::numeric,
      NULLIF(p_payload->>'package_height_cm', '')::numeric
    )
    RETURNING * INTO v_order;

    FOR v_idx IN 0 .. (v_items_count - 1) LOOP
      v_item := v_items -> v_idx;
      INSERT INTO public.order_items (
        order_id,
        product_id,
        product_title,
        product_image,
        variant_id,
        variant_name,
        unit_price,
        quantity,
        total_price,
        shipping_weight,
        customization_note,
        line_key
      )
      VALUES (
        v_order.id,
        (NULLIF(BTRIM(v_item->>'product_id'), ''))::uuid,
        BTRIM(v_item->>'product_title'),
        NULLIF(BTRIM(v_item->>'product_image'), ''),
        CASE WHEN NULLIF(BTRIM(v_item->>'variant_id'), '') IS NOT NULL THEN (NULLIF(BTRIM(v_item->>'variant_id'), ''))::uuid ELSE NULL END,
        COALESCE(NULLIF(BTRIM(v_item->>'variant_name'), ''), 'Standard Pack'),
        (v_item->>'unit_price')::numeric,
        (v_item->>'quantity')::integer,
        (v_item->>'total_price')::numeric,
        NULLIF(BTRIM(v_item->>'shipping_weight'), '')::numeric,
        NULLIF(BTRIM(v_item->>'customization_note'), ''),
        BTRIM(v_item->>'line_key')
      );
      v_inserted_item_count := v_inserted_item_count + 1;
    END LOOP;

    IF v_inserted_item_count <> v_items_count THEN
      RAISE EXCEPTION 'Expected to insert % order_items for order %, inserted %; rolling back transaction',
        v_items_count, v_order.id, v_inserted_item_count;
    END IF;

    v_action := 'created';
  END IF;

  -- 7. Record coupon usage ONCE for created or transitioned pending orders (never for duplicates)
  IF v_action IN ('created', 'transitioned') THEN
    v_coupon_id := COALESCE(v_coupon_id, v_order.coupon_id);
    v_coupon_code := COALESCE(v_coupon_code, NULLIF(BTRIM(v_order.coupon_code), ''));

    IF v_coupon_id IS NOT NULL OR v_coupon_code IS NOT NULL THEN
      SELECT id
        INTO v_matched_coupon_id
        FROM public.coupons
       WHERE (v_coupon_id IS NOT NULL AND id = v_coupon_id)
          OR (v_coupon_code IS NOT NULL AND code = v_coupon_code)
       LIMIT 1;

      IF v_matched_coupon_id IS NOT NULL THEN
        IF NOT EXISTS (
          SELECT 1
            FROM public.coupon_usages cu
           WHERE cu.order_id = v_order.id
             AND cu.coupon_id = v_matched_coupon_id
        ) THEN
          UPDATE public.coupons
             SET usage_count = COALESCE(usage_count, 0) + 1,
                 updated_at = now()
           WHERE id = v_matched_coupon_id;

          IF v_order.user_id IS NOT NULL THEN
            INSERT INTO public.coupon_usages (coupon_id, user_id, order_id, discount_amount)
            VALUES (v_matched_coupon_id, v_order.user_id, v_order.id, v_order.discount_amount);
          END IF;
        END IF;
      END IF;
    END IF;
  END IF;

  -- 8. Synchronize payment_sessions inside the same transaction (exactly 1 row required for fresh payment)
  UPDATE public.payment_sessions
     SET status = 'paid',
         razorpay_payment_id = v_rzp_payment_id,
         reconciled_at = now(),
         last_error = NULL,
         updated_at = now()
   WHERE razorpay_order_id = v_rzp_order_id;

  GET DIAGNOSTICS v_updated_sessions = ROW_COUNT;

  IF v_action = 'created' AND v_updated_sessions <> 1 THEN
    RAISE EXCEPTION 'Expected exactly 1 matching payment_sessions row for %, updated % rows; rolling back order creation',
      v_rzp_order_id, v_updated_sessions;
  END IF;

  IF v_updated_sessions > 1 THEN
    RAISE EXCEPTION 'Unexpected multiple payment_sessions rows updated (%) for %',
      v_updated_sessions, v_rzp_order_id;
  END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(oi)), '[]'::jsonb)
    INTO v_order_items_json
    FROM public.order_items oi
   WHERE oi.order_id = v_order.id;

  RETURN jsonb_build_object(
    'action', v_action,
    'order', to_jsonb(v_order),
    'order_items', v_order_items_json
  );
END;
$$;

REVOKE ALL ON FUNCTION public.finalize_payment_order_atomic(JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_payment_order_atomic(JSONB) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
