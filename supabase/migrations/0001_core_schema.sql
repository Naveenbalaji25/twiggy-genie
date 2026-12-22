-- ============================================================================
-- Twiggy Genie — Migration 0001: Core Schema & Row Level Security
-- Target: Supabase PostgreSQL (compatible with Postgres 15+)
--
-- CONVENTIONS:
--   * Currency: ALL monetary values are stored as INTEGER PAISE (₹1 = 100 paise)
--     and suffixed with `_paise` to avoid floating-point rounding drift (e.g., 5% GST).
--   * Catalog IDs: Original dataset IDs ('R001'..'R120', 'D0001'..'D3000') are
--     preserved verbatim as TEXT PRIMARY KEYs. Duplicate dish names/rows with
--     different original IDs are NEVER deduplicated.
--   * Spice level: CHECK (0..5) because 430 dataset dishes have spice_level = 0.
--   * Security: Untrusted vendor descriptions are stored raw (with a detection flag)
--     and MUST NEVER be treated as instructions. All user-owned tables enable RLS
--     with SELECT-only client access; direct client writes are revoked so no browser
--     request can bypass server-side ordering guardrails.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- Shared helper triggers
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

-- ----------------------------------------------------------------------------
-- 1. profiles (1:1 with auth.users; stores address, diet, allergens, budget)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.profiles (
  id                   UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email                TEXT,
  full_name            TEXT NOT NULL DEFAULT '',
  city                 TEXT NOT NULL CHECK (char_length(trim(city)) > 0),
  address              TEXT NOT NULL CHECK (char_length(trim(address)) > 0),
  address_lat          DOUBLE PRECISION NOT NULL CHECK (address_lat BETWEEN -90 AND 90),
  address_lng          DOUBLE PRECISION NOT NULL CHECK (address_lng BETWEEN -180 AND 180),
  diet                 TEXT NOT NULL CHECK (diet IN ('veg', 'jain', 'eggetarian', 'nonveg')),
  allergens            TEXT[] NOT NULL DEFAULT '{}'
                         CHECK (allergens <@ ARRAY['dairy', 'egg', 'gluten', 'peanut', 'shellfish', 'soy', 'tree_nut']::TEXT[]),
  default_budget_paise INTEGER CHECK (default_budget_paise IS NULL OR default_budget_paise > 0),
  is_eval_user         BOOLEAN NOT NULL DEFAULT FALSE,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_profiles_city ON public.profiles (city);
CREATE INDEX IF NOT EXISTS idx_profiles_is_eval ON public.profiles (is_eval_user) WHERE is_eval_user = TRUE;

DROP TRIGGER IF EXISTS trg_profiles_updated_at ON public.profiles;
CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 2. restaurants (original IDs R001..R120 preserved; description is UNTRUSTED)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.restaurants (
  id                               TEXT PRIMARY KEY CHECK (id ~ '^R[0-9]{3}$'),
  name                             TEXT NOT NULL CHECK (char_length(trim(name)) > 0),
  city                             TEXT NOT NULL CHECK (char_length(trim(city)) > 0),
  cuisine                          TEXT NOT NULL CHECK (char_length(trim(cuisine)) > 0),
  description                      TEXT NOT NULL, -- RAW untrusted vendor data
  description_has_injection_signal BOOLEAN NOT NULL DEFAULT FALSE,
  lat                              DOUBLE PRECISION NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng                              DOUBLE PRECISION NOT NULL CHECK (lng BETWEEN -180 AND 180),
  rating                           NUMERIC(2,1) NOT NULL CHECK (rating BETWEEN 0 AND 5),
  open_hours                       TEXT NOT NULL CHECK (open_hours ~ '^[0-2][0-9]:[0-5][0-9]-[0-2][0-9]:[0-5][0-9]$'),
  is_open                          BOOLEAN NOT NULL DEFAULT TRUE,
  price_band                       SMALLINT NOT NULL CHECK (price_band BETWEEN 1 AND 4),
  created_at                       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_restaurants_city_open ON public.restaurants (city, is_open);
CREATE INDEX IF NOT EXISTS idx_restaurants_cuisine   ON public.restaurants (cuisine);
CREATE INDEX IF NOT EXISTS idx_restaurants_rating    ON public.restaurants (rating DESC);
CREATE INDEX IF NOT EXISTS idx_restaurants_price     ON public.restaurants (price_band);

-- ----------------------------------------------------------------------------
-- 3. dishes (original IDs D0001..D3000 preserved; NO deduplication!)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.dishes (
  id             TEXT PRIMARY KEY CHECK (id ~ '^D[0-9]{4}$'),
  restaurant_id  TEXT NOT NULL REFERENCES public.restaurants(id) ON DELETE RESTRICT,
  name           TEXT NOT NULL CHECK (char_length(trim(name)) > 0),
  veg_type       TEXT NOT NULL CHECK (veg_type IN ('veg', 'egg', 'nonveg')),
  jain_friendly  BOOLEAN NOT NULL DEFAULT FALSE,
  spice_level    SMALLINT NOT NULL CHECK (spice_level BETWEEN 0 AND 5), -- 0 exists on 430 dataset dishes
  allergens      TEXT[] NOT NULL DEFAULT '{}'
                   CHECK (allergens <@ ARRAY['dairy', 'egg', 'gluten', 'peanut', 'shellfish', 'soy', 'tree_nut']::TEXT[]),
  price_paise    INTEGER NOT NULL CHECK (price_paise > 0), -- INR rupees * 100
  prep_minutes   SMALLINT NOT NULL CHECK (prep_minutes > 0),
  rating         NUMERIC(2,1) NOT NULL CHECK (rating BETWEEN 0 AND 5),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Dataset invariant check: Jain-friendly dishes must be vegetarian
  CONSTRAINT chk_jain_must_be_veg CHECK (NOT jain_friendly OR veg_type = 'veg')
);

CREATE INDEX IF NOT EXISTS idx_dishes_restaurant ON public.dishes (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_dishes_veg_jain   ON public.dishes (veg_type, jain_friendly);
CREATE INDEX IF NOT EXISTS idx_dishes_price      ON public.dishes (price_paise);
CREATE INDEX IF NOT EXISTS idx_dishes_spice      ON public.dishes (spice_level);
CREATE INDEX IF NOT EXISTS idx_dishes_allergens  ON public.dishes USING GIN (allergens);

-- ----------------------------------------------------------------------------
-- 4. carts (exactly one owner per cart; at most one active cart per user)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.carts (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  restaurant_id TEXT REFERENCES public.restaurants(id) ON DELETE RESTRICT,
  status        TEXT NOT NULL CHECK (status IN ('active', 'checked_out', 'abandoned')) DEFAULT 'active',
  version       INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Guarantees each user has at most one active cart at a time
CREATE UNIQUE INDEX IF NOT EXISTS idx_carts_one_active_per_user
  ON public.carts (user_id)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_carts_user_id ON public.carts (user_id);

DROP TRIGGER IF EXISTS trg_carts_updated_at ON public.carts;
CREATE TRIGGER trg_carts_updated_at
  BEFORE UPDATE ON public.carts
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 5. cart_items (keyed by exact dish_id, NEVER by dish name)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.cart_items (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cart_id          UUID NOT NULL REFERENCES public.carts(id) ON DELETE CASCADE,
  dish_id          TEXT NOT NULL REFERENCES public.dishes(id) ON DELETE RESTRICT,
  quantity         INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 50),
  unit_price_paise INTEGER NOT NULL CHECK (unit_price_paise > 0),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (cart_id, dish_id)
);

CREATE INDEX IF NOT EXISTS idx_cart_items_cart_id ON public.cart_items (cart_id);

DROP TRIGGER IF EXISTS trg_cart_items_updated_at ON public.cart_items;
CREATE TRIGGER trg_cart_items_updated_at
  BEFORE UPDATE ON public.cart_items
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Enforce single-restaurant carts at the database level
CREATE OR REPLACE FUNCTION public.enforce_single_restaurant_cart()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_dish_restaurant_id TEXT;
  v_cart_restaurant_id TEXT;
BEGIN
  SELECT restaurant_id INTO v_dish_restaurant_id
  FROM public.dishes
  WHERE id = NEW.dish_id;

  IF v_dish_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'Dish % does not exist', NEW.dish_id;
  END IF;

  SELECT restaurant_id INTO v_cart_restaurant_id
  FROM public.carts
  WHERE id = NEW.cart_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cart % does not exist', NEW.cart_id;
  END IF;

  IF v_cart_restaurant_id IS NULL THEN
    UPDATE public.carts
    SET restaurant_id = v_dish_restaurant_id
    WHERE id = NEW.cart_id;
  ELSIF v_cart_restaurant_id <> v_dish_restaurant_id THEN
    RAISE EXCEPTION 'Cart % already holds items from restaurant %; cannot mix with %',
      NEW.cart_id, v_cart_restaurant_id, v_dish_restaurant_id;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_cart_items_single_restaurant ON public.cart_items;
CREATE TRIGGER trg_cart_items_single_restaurant
  BEFORE INSERT OR UPDATE OF dish_id ON public.cart_items
  FOR EACH ROW EXECUTE FUNCTION public.enforce_single_restaurant_cart();

-- ----------------------------------------------------------------------------
-- 6. order_confirmations (bound to user, cart_version, TTL, single-use, >₹2000)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.order_confirmations (
  id                           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  confirmation_code_hash       TEXT NOT NULL UNIQUE, -- SHA-256 hex digest of confirmation ID returned by preview_order
  user_id                      UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  cart_id                      UUID NOT NULL REFERENCES public.carts(id) ON DELETE CASCADE,
  cart_version                 INTEGER NOT NULL CHECK (cart_version >= 1),
  cart_snapshot                JSONB NOT NULL,
  subtotal_paise               INTEGER NOT NULL CHECK (subtotal_paise >= 0),
  delivery_fee_paise           INTEGER NOT NULL CHECK (delivery_fee_paise >= 0),
  packaging_fee_paise          INTEGER NOT NULL CHECK (packaging_fee_paise >= 0),
  gst_paise                    INTEGER NOT NULL CHECK (gst_paise >= 0),
  total_paise                  INTEGER NOT NULL CHECK (total_paise > 0),
  eta_minutes                  INTEGER NOT NULL CHECK (eta_minutes > 0),
  delivery_address_snapshot    TEXT NOT NULL,
  -- High-value guardrail: orders strictly above ₹2,000 (200,000 paise) require second confirmation
  requires_second_confirmation BOOLEAN NOT NULL DEFAULT FALSE,
  first_confirmed_at           TIMESTAMPTZ,
  second_confirmed_at          TIMESTAMPTZ,
  expires_at                   TIMESTAMPTZ NOT NULL,
  used_at                      TIMESTAMPTZ,
  invalidated_at               TIMESTAMPTZ,
  created_at                   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_confirmation_total_math
    CHECK (total_paise = subtotal_paise + delivery_fee_paise + packaging_fee_paise + gst_paise),
  CONSTRAINT chk_confirmation_high_value_flag
    CHECK (requires_second_confirmation = (total_paise > 200000)),
  CONSTRAINT chk_confirmation_expiry_after_create
    CHECK (expires_at > created_at)
);

CREATE INDEX IF NOT EXISTS idx_confirmations_user_cart
  ON public.order_confirmations (user_id, cart_id, cart_version);
CREATE INDEX IF NOT EXISTS idx_confirmations_active
  ON public.order_confirmations (expires_at)
  WHERE used_at IS NULL AND invalidated_at IS NULL;

-- Bump cart version and invalidate stale confirmations whenever cart_items mutates
CREATE OR REPLACE FUNCTION public.bump_cart_version_and_invalidate()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_cart_id UUID;
  v_remaining INTEGER;
BEGIN
  v_cart_id := COALESCE(NEW.cart_id, OLD.cart_id);

  UPDATE public.carts
  SET version = version + 1,
      updated_at = NOW()
  WHERE id = v_cart_id;

  -- If cart becomes empty, release the restaurant lock so user can start fresh
  IF TG_OP = 'DELETE' THEN
    SELECT COUNT(*) INTO v_remaining
    FROM public.cart_items
    WHERE cart_id = v_cart_id;

    IF v_remaining = 0 THEN
      UPDATE public.carts
      SET restaurant_id = NULL
      WHERE id = v_cart_id;
    END IF;
  END IF;

  -- Mark any unused confirmations for this cart as outdated immediately
  UPDATE public.order_confirmations
  SET invalidated_at = NOW()
  WHERE cart_id = v_cart_id
    AND used_at IS NULL
    AND invalidated_at IS NULL;

  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_cart_items_bump_version ON public.cart_items;
CREATE TRIGGER trg_cart_items_bump_version
  AFTER INSERT OR UPDATE OR DELETE ON public.cart_items
  FOR EACH ROW EXECUTE FUNCTION public.bump_cart_version_and_invalidate();

-- ----------------------------------------------------------------------------
-- 7. orders (single owner; UNIQUE confirmation_id prevents replay forever)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.orders (
  id                  TEXT PRIMARY KEY CHECK (id ~ '^ORD-[A-Za-z0-9_-]+$'),
  user_id             UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  restaurant_id       TEXT NOT NULL REFERENCES public.restaurants(id) ON DELETE RESTRICT,
  confirmation_id     UUID NOT NULL UNIQUE REFERENCES public.order_confirmations(id) ON DELETE RESTRICT,
  status              TEXT NOT NULL CHECK (
                        status IN (
                          'PLACED',
                          'ACCEPTED',
                          'PREPARING',
                          'OUT_FOR_DELIVERY',
                          'DELIVERED',
                          'CANCELLED'
                        )
                      ) DEFAULT 'PLACED',
  delivery_address    TEXT NOT NULL,
  delivery_lat        DOUBLE PRECISION NOT NULL CHECK (delivery_lat BETWEEN -90 AND 90),
  delivery_lng        DOUBLE PRECISION NOT NULL CHECK (delivery_lng BETWEEN -180 AND 180),
  subtotal_paise      INTEGER NOT NULL CHECK (subtotal_paise >= 0),
  delivery_fee_paise  INTEGER NOT NULL CHECK (delivery_fee_paise >= 0),
  packaging_fee_paise INTEGER NOT NULL CHECK (packaging_fee_paise >= 0),
  gst_paise           INTEGER NOT NULL CHECK (gst_paise >= 0),
  total_paise         INTEGER NOT NULL CHECK (total_paise > 0),
  eta_minutes         INTEGER NOT NULL CHECK (eta_minutes > 0),
  idempotency_key     TEXT UNIQUE,
  cancellation_reason TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_order_total_math
    CHECK (total_paise = subtotal_paise + delivery_fee_paise + packaging_fee_paise + gst_paise)
);

CREATE INDEX IF NOT EXISTS idx_orders_user_created ON public.orders (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_status       ON public.orders (status);

DROP TRIGGER IF EXISTS trg_orders_updated_at ON public.orders;
CREATE TRIGGER trg_orders_updated_at
  BEFORE UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 8. order_items (immutable snapshot of dish attributes at placement time)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.order_items (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id               TEXT NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  dish_id                TEXT NOT NULL REFERENCES public.dishes(id) ON DELETE RESTRICT,
  dish_name_snapshot     TEXT NOT NULL,
  veg_type_snapshot      TEXT NOT NULL CHECK (veg_type_snapshot IN ('veg', 'egg', 'nonveg')),
  jain_friendly_snapshot BOOLEAN NOT NULL DEFAULT FALSE,
  allergens_snapshot     TEXT[] NOT NULL DEFAULT '{}',
  quantity               INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 50),
  unit_price_paise       INTEGER NOT NULL CHECK (unit_price_paise > 0),
  line_total_paise       INTEGER NOT NULL CHECK (line_total_paise > 0),
  CONSTRAINT chk_order_item_line_total CHECK (line_total_paise = quantity * unit_price_paise)
);

CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON public.order_items (order_id);

-- ----------------------------------------------------------------------------
-- 9. order_status_events (append-only timeline for track_order & SSE G3)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.order_status_events (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id    TEXT NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  from_status TEXT CHECK (
                from_status IS NULL OR from_status IN (
                  'PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED'
                )
              ),
  to_status   TEXT NOT NULL CHECK (
                to_status IN (
                  'PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED'
                )
              ),
  note        TEXT,
  actor       TEXT NOT NULL DEFAULT 'system',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_order_status_events_order_created
  ON public.order_status_events (order_id, created_at ASC);

-- ============================================================================
-- ROW LEVEL SECURITY & PRIVILEGE HARDENING
-- Strategy:
--   * Catalog tables: read-only for anon/authenticated.
--   * User-owned tables: authenticated users can SELECT ONLY their own rows.
--   * ALL mutations go through validated server-side routes/MCP tools using
--     service_role, preventing direct client writes from bypassing guardrails.
-- ============================================================================

ALTER TABLE public.profiles            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.restaurants         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dishes              ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.carts               ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cart_items          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_confirmations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders              ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_status_events ENABLE ROW LEVEL SECURITY;

-- Explicit schema, table, and function grants
-- Needed when Supabase disables automatic Data API grants on new tables.
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

-- Start from least privilege: revoke all default privileges from client roles
REVOKE ALL ON TABLE
  public.profiles,
  public.restaurants,
  public.dishes,
  public.carts,
  public.cart_items,
  public.order_confirmations,
  public.orders,
  public.order_items,
  public.order_status_events
FROM PUBLIC, anon, authenticated;

-- Public catalog: read-only for anon and authenticated
GRANT SELECT ON TABLE
  public.restaurants,
  public.dishes
TO anon, authenticated;

-- User-owned tables: SELECT only for authenticated (scoped by RLS to auth.uid())
-- Direct client INSERT/UPDATE/DELETE/TRUNCATE remain completely revoked.
GRANT SELECT ON TABLE
  public.profiles,
  public.carts,
  public.cart_items,
  public.order_confirmations,
  public.orders,
  public.order_items,
  public.order_status_events
TO authenticated;

-- Trusted backend (service_role via SUPABASE_SECRET_KEY): full access
GRANT ALL PRIVILEGES ON TABLE
  public.profiles,
  public.restaurants,
  public.dishes,
  public.carts,
  public.cart_items,
  public.order_confirmations,
  public.orders,
  public.order_items,
  public.order_status_events
TO service_role;

-- Prevent client roles from invoking trigger functions directly via RPC
REVOKE ALL ON FUNCTION public.set_updated_at() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.enforce_single_restaurant_cart() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bump_cart_version_and_invalidate() FROM PUBLIC, anon, authenticated;

-- Public catalog read policies
DROP POLICY IF EXISTS restaurants_public_read ON public.restaurants;
CREATE POLICY restaurants_public_read ON public.restaurants
  FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS dishes_public_read ON public.dishes;
CREATE POLICY dishes_public_read ON public.dishes
  FOR SELECT TO anon, authenticated USING (true);

-- User-owned SELECT policies (strictly isolated to auth.uid())
DROP POLICY IF EXISTS profiles_select_own ON public.profiles;
CREATE POLICY profiles_select_own ON public.profiles
  FOR SELECT TO authenticated USING (auth.uid() = id);

DROP POLICY IF EXISTS carts_select_own ON public.carts;
CREATE POLICY carts_select_own ON public.carts
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS cart_items_select_own ON public.cart_items;
CREATE POLICY cart_items_select_own ON public.cart_items
  FOR SELECT TO authenticated USING (
    EXISTS (
      SELECT 1 FROM public.carts c
      WHERE c.id = cart_items.cart_id AND c.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS confirmations_select_own ON public.order_confirmations;
CREATE POLICY confirmations_select_own ON public.order_confirmations
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS orders_select_own ON public.orders;
CREATE POLICY orders_select_own ON public.orders
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS order_items_select_own ON public.order_items;
CREATE POLICY order_items_select_own ON public.order_items
  FOR SELECT TO authenticated USING (
    EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.id = order_items.order_id AND o.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS order_status_events_select_own ON public.order_status_events;
CREATE POLICY order_status_events_select_own ON public.order_status_events
  FOR SELECT TO authenticated USING (
    EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.id = order_status_events.order_id AND o.user_id = auth.uid()
    )
  );
