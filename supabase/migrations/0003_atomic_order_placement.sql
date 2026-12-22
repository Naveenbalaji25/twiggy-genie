-- ============================================================================
-- Twiggy Genie — Migration 0003: Atomic Order Placement Function
-- Target: Supabase PostgreSQL (apply AFTER 0001 and 0002; non-destructive)
--
-- Why this exists:
--   Simultaneous requests with the same confirmation_id (race condition) must
--   NEVER create duplicate orders. This PostgreSQL function executes inside a
--   single atomic transaction using row-level `FOR UPDATE` locks, revalidates
--   every safety/business guardrail, marks the confirmation single-use, creates
--   the order + items + initial PLACED event, and marks the cart checked_out.
--
-- Security:
--   Execute privilege is revoked from PUBLIC, anon, and authenticated.
--   ONLY the trusted backend (service_role via SUPABASE_SECRET_KEY) may call it.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.place_order_atomic(
  p_order_id               TEXT,
  p_user_id                UUID,
  p_confirmation_code_hash TEXT,
  p_idempotency_key        TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_existing_order    public.orders%ROWTYPE;
  v_conf              public.order_confirmations%ROWTYPE;
  v_cart              public.carts%ROWTYPE;
  v_profile           public.profiles%ROWTYPE;
  v_restaurant        public.restaurants%ROWTYPE;
  v_item              RECORD;
  v_subtotal_paise    INTEGER := 0;
  v_item_count        INTEGER := 0;
  v_effective_budget  INTEGER;
  v_extra_allergens   TEXT[];
  v_all_allergens     TEXT[];
  v_effective_diet    TEXT;
  v_snapshot_diet     TEXT;
  v_snapshot_allergen TEXT[];
  v_conflict          TEXT[];
BEGIN
  IF p_user_id IS NULL OR NULLIF(btrim(p_confirmation_code_hash), '') IS NULL THEN
    RAISE EXCEPTION 'CONFIRMATION_NOT_FOUND';
  END IF;
  p_idempotency_key := NULLIF(btrim(p_idempotency_key), '');

  -- 1. Idempotency check (safe retry for same user & key)
  IF p_idempotency_key IS NOT NULL AND char_length(trim(p_idempotency_key)) > 0 THEN
    SELECT * INTO v_existing_order
    FROM public.orders
    WHERE idempotency_key = p_idempotency_key;

    IF FOUND THEN
      IF v_existing_order.user_id IS DISTINCT FROM p_user_id OR NOT EXISTS (
        SELECT 1 FROM public.order_confirmations oc
        WHERE oc.id = v_existing_order.confirmation_id
          AND oc.user_id = p_user_id
          AND oc.confirmation_code_hash = p_confirmation_code_hash
      ) THEN
        RAISE EXCEPTION 'IDEMPOTENCY_KEY_CONFLICT' USING ERRCODE = 'P0001';
      END IF;
      RETURN jsonb_build_object(
        'idempotent_replay', TRUE,
        'order_id', v_existing_order.id,
        'status', v_existing_order.status,
        'restaurant_id', v_existing_order.restaurant_id,
        'total_paise', v_existing_order.total_paise,
        'eta_minutes', v_existing_order.eta_minutes,
        'delivery_address', v_existing_order.delivery_address,
        'created_at', v_existing_order.created_at
      );
    END IF;
  END IF;

  -- Lock the cart before the confirmation, in the same order as cart edits.
  SELECT c.* INTO v_cart
  FROM public.carts c
  JOIN public.order_confirmations oc ON oc.cart_id = c.id
  WHERE oc.confirmation_code_hash = p_confirmation_code_hash
    AND oc.user_id = p_user_id AND c.user_id = p_user_id
  FOR UPDATE OF c;

  -- 2. Re-read and lock the confirmation after any wait.
  SELECT * INTO v_conf
  FROM public.order_confirmations
  WHERE confirmation_code_hash = p_confirmation_code_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'CONFIRMATION_NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;

  IF v_conf.user_id <> p_user_id THEN
    RAISE EXCEPTION 'CONFIRMATION_WRONG_USER' USING ERRCODE = 'P0001';
  END IF;

  IF v_conf.used_at IS NOT NULL THEN
    RAISE EXCEPTION 'CONFIRMATION_ALREADY_USED' USING ERRCODE = 'P0001';
  END IF;

  IF v_conf.invalidated_at IS NOT NULL THEN
    RAISE EXCEPTION 'CONFIRMATION_INVALIDATED' USING ERRCODE = 'P0001';
  END IF;

  IF v_conf.expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'CONFIRMATION_EXPIRED' USING ERRCODE = 'P0001';
  END IF;

  -- High-value rule: strictly above ₹2,000 (200,000 paise) requires second confirmation
  IF v_conf.requires_second_confirmation AND (
    v_conf.first_confirmed_at IS NULL OR v_conf.second_confirmed_at IS NULL
    OR v_conf.first_confirmed_at < v_conf.created_at
    OR v_conf.second_confirmed_at <= v_conf.first_confirmed_at
    OR v_conf.second_confirmed_at > clock_timestamp()
  ) THEN
    RAISE EXCEPTION 'SECOND_CONFIRMATION_REQUIRED' USING ERRCODE = 'P0001';
  END IF;

  -- 3. Check locked cart row and verify version & ownership
  IF v_cart.id IS DISTINCT FROM v_conf.cart_id OR v_cart.user_id IS DISTINCT FROM p_user_id
     OR v_cart.status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'CART_NOT_ACTIVE';
  END IF;

  IF v_cart.version <> v_conf.cart_version THEN
    RAISE EXCEPTION 'CART_MODIFIED' USING ERRCODE = 'P0001';
  END IF;

  IF v_cart.restaurant_id IS NULL THEN
    RAISE EXCEPTION 'CART_EMPTY' USING ERRCODE = 'P0001';
  END IF;

  -- 4. Lock/read profile and verify delivery address + safety preferences did not drift
  SELECT * INTO v_profile
  FROM public.profiles
  WHERE id = p_user_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PROFILE_NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;

  IF v_profile.address <> v_conf.delivery_address_snapshot THEN
    RAISE EXCEPTION 'PROFILE_ADDRESS_CHANGED' USING ERRCODE = 'P0001';
  END IF;

  v_snapshot_diet := v_conf.cart_snapshot ->> 'profile_diet';
  IF v_snapshot_diet IS NOT NULL AND v_snapshot_diet <> v_profile.diet THEN
    RAISE EXCEPTION 'PROFILE_PREFERENCES_CHANGED' USING ERRCODE = 'P0001';
  END IF;

  IF v_conf.cart_snapshot ? 'profile_allergens' THEN
    SELECT COALESCE(array_agg(elem ORDER BY elem), '{}'::TEXT[])
    INTO v_snapshot_allergen
    FROM jsonb_array_elements_text(v_conf.cart_snapshot -> 'profile_allergens') AS elem;

    IF (
      SELECT COALESCE(array_agg(a ORDER BY a), '{}'::TEXT[])
      FROM unnest(v_profile.allergens) AS a
    ) <> v_snapshot_allergen THEN
      RAISE EXCEPTION 'PROFILE_PREFERENCES_CHANGED' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- 5. Lock/read restaurant and verify it is open
  SELECT * INTO v_restaurant
  FROM public.restaurants
  WHERE id = v_cart.restaurant_id
  FOR SHARE;

  IF NOT FOUND OR NOT v_restaurant.is_open THEN
    RAISE EXCEPTION 'RESTAURANT_CLOSED' USING ERRCODE = 'P0001';
  END IF;

  -- Combine permanent profile restrictions with snapshot request restrictions
  SELECT COALESCE(array_agg(elem), '{}'::TEXT[])
  INTO v_extra_allergens
  FROM jsonb_array_elements_text(
    COALESCE(v_conf.cart_snapshot -> 'extra_allergens', '[]'::JSONB)
  ) AS elem;

  SELECT COALESCE(array_agg(DISTINCT a), '{}'::TEXT[])
  INTO v_all_allergens
  FROM unnest(v_profile.allergens || v_extra_allergens) AS a;

  v_effective_diet := COALESCE(v_conf.cart_snapshot ->> 'effective_diet', v_profile.diet);

  IF (v_conf.cart_snapshot ->> 'effective_budget_paise') IS NOT NULL THEN
    v_effective_budget := (v_conf.cart_snapshot ->> 'effective_budget_paise')::INTEGER;
  ELSE
    v_effective_budget := v_profile.default_budget_paise;
  END IF;

  -- Apply both limits. A saved budget increase requires an explicit profile change.
  v_effective_budget := LEAST(v_effective_budget, v_profile.default_budget_paise);
  IF v_effective_diet NOT IN ('veg','nonveg','jain','eggetarian') THEN
    RAISE EXCEPTION 'PROFILE_PREFERENCES_CHANGED';
  END IF;
  IF v_profile.city IS DISTINCT FROM v_restaurant.city THEN
    RAISE EXCEPTION 'RESTAURANT_CITY_MISMATCH';
  END IF;

  -- 6. Revalidate every cart item against live dish & restaurant records
  FOR v_item IN
    SELECT
      ci.dish_id,
      ci.quantity,
      ci.unit_price_paise,
      d.name,
      d.restaurant_id,
      d.veg_type,
      d.jain_friendly,
      d.allergens,
      d.price_paise
    FROM public.cart_items ci
    JOIN public.dishes d ON d.id = ci.dish_id
    WHERE ci.cart_id = v_cart.id
    ORDER BY ci.dish_id
    FOR SHARE OF d
  LOOP
    v_item_count := v_item_count + 1;

    IF v_item.restaurant_id <> v_cart.restaurant_id THEN
      RAISE EXCEPTION 'MIXED_RESTAURANT_CART' USING ERRCODE = 'P0001';
    END IF;

    IF v_item.price_paise <> v_item.unit_price_paise THEN
      RAISE EXCEPTION 'PRICE_CHANGED' USING ERRCODE = 'P0001';
    END IF;

    -- Allergen hard block
    SELECT COALESCE(array_agg(a), '{}'::TEXT[])
    INTO v_conflict
    FROM unnest(v_item.allergens) AS a
    WHERE a = ANY(v_all_allergens);

    IF cardinality(v_conflict) > 0 THEN
      RAISE EXCEPTION 'ALLERGEN_CONFLICT:%', array_to_string(v_conflict, ',') USING ERRCODE = 'P0001';
    END IF;

    -- The request can narrow the saved diet but cannot relax it.
    IF ('veg' IN (v_profile.diet, v_effective_diet) AND v_item.veg_type <> 'veg')
       OR ('jain' IN (v_profile.diet, v_effective_diet)
           AND (NOT v_item.jain_friendly OR v_item.veg_type <> 'veg'))
       OR ('eggetarian' IN (v_profile.diet, v_effective_diet)
           AND v_item.veg_type NOT IN ('veg', 'egg')) THEN
      RAISE EXCEPTION 'DIET_VIOLATION:%', v_item.dish_id USING ERRCODE = 'P0001';
    END IF;

    v_subtotal_paise := v_subtotal_paise + (v_item.price_paise * v_item.quantity);
  END LOOP;

  IF v_item_count = 0 THEN
    RAISE EXCEPTION 'CART_EMPTY' USING ERRCODE = 'P0001';
  END IF;

  IF v_subtotal_paise <> v_conf.subtotal_paise THEN
    RAISE EXCEPTION 'TOTAL_MISMATCH' USING ERRCODE = 'P0001';
  END IF;

  IF v_effective_budget IS NOT NULL AND v_conf.total_paise > v_effective_budget THEN
    RAISE EXCEPTION 'BUDGET_EXCEEDED' USING ERRCODE = 'P0001';
  END IF;

  IF v_conf.expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'CONFIRMATION_EXPIRED';
  END IF;

  -- 7. Consume confirmation atomically (single-use)
  UPDATE public.order_confirmations
  SET first_confirmed_at = COALESCE(first_confirmed_at, clock_timestamp()),
      used_at = clock_timestamp()
  WHERE id = v_conf.id;

  -- 8. Create immutable order
  INSERT INTO public.orders (
    id,
    user_id,
    restaurant_id,
    confirmation_id,
    status,
    delivery_address,
    delivery_lat,
    delivery_lng,
    subtotal_paise,
    delivery_fee_paise,
    packaging_fee_paise,
    gst_paise,
    total_paise,
    eta_minutes,
    idempotency_key
  ) VALUES (
    p_order_id,
    p_user_id,
    v_cart.restaurant_id,
    v_conf.id,
    'PLACED',
    v_profile.address,
    v_profile.address_lat,
    v_profile.address_lng,
    v_conf.subtotal_paise,
    v_conf.delivery_fee_paise,
    v_conf.packaging_fee_paise,
    v_conf.gst_paise,
    v_conf.total_paise,
    v_conf.eta_minutes,
    NULLIF(trim(COALESCE(p_idempotency_key, '')), '')
  );

  -- 9. Copy immutable order item snapshots
  INSERT INTO public.order_items (
    order_id,
    dish_id,
    dish_name_snapshot,
    veg_type_snapshot,
    jain_friendly_snapshot,
    allergens_snapshot,
    quantity,
    unit_price_paise,
    line_total_paise
  )
  SELECT
    p_order_id,
    ci.dish_id,
    d.name,
    d.veg_type,
    d.jain_friendly,
    d.allergens,
    ci.quantity,
    d.price_paise,
    d.price_paise * ci.quantity
  FROM public.cart_items ci
  JOIN public.dishes d ON d.id = ci.dish_id
  WHERE ci.cart_id = v_cart.id;

  -- 10. Append initial lifecycle status event
  INSERT INTO public.order_status_events (order_id, from_status, to_status, note, actor)
  VALUES (p_order_id, NULL, 'PLACED', 'Order placed after confirmation verification.', 'system');

  -- 11. Close out the cart so it cannot be ordered again
  UPDATE public.carts
  SET status = 'checked_out',
      updated_at = NOW()
  WHERE id = v_cart.id;

  RETURN jsonb_build_object(
    'idempotent_replay', FALSE,
    'order_id', p_order_id,
    'status', 'PLACED',
    'restaurant_id', v_cart.restaurant_id,
    'total_paise', v_conf.total_paise,
    'eta_minutes', v_conf.eta_minutes,
    'delivery_address', v_profile.address,
    'created_at', NOW()
  );
END;
$$;

-- Restrict execution strictly to the trusted server backend role
REVOKE ALL ON FUNCTION public.place_order_atomic(TEXT, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.place_order_atomic(TEXT, UUID, TEXT, TEXT)
  TO service_role;
