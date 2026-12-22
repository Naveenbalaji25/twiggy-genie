-- ============================================================================
-- Twiggy Genie — Migration 0002: Extended Entities (MCP Tokens, Chat, Memory,
-- Group Orders & Audit Logs)
-- Target: Supabase PostgreSQL (apply after 0001_core_schema.sql)
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 10. api_tokens (hashed MCP Bearer tokens for /mcp and POST /api/eval/token)
-- Server-only table: zero anon/authenticated policies.
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.api_tokens (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  token_hash   TEXT NOT NULL UNIQUE, -- SHA-256 hex digest; plaintext is NEVER stored
  token_prefix TEXT NOT NULL,        -- e.g. 'tg_eval_ab12' for safe log display
  label        TEXT NOT NULL DEFAULT 'mcp',
  scopes       TEXT[] NOT NULL DEFAULT ARRAY['mcp:tools']::TEXT[],
  expires_at   TIMESTAMPTZ NOT NULL,
  revoked_at   TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_api_token_expiry CHECK (expires_at > created_at)
);

CREATE INDEX IF NOT EXISTS idx_api_tokens_user_id ON public.api_tokens (user_id);
CREATE INDEX IF NOT EXISTS idx_api_tokens_active  ON public.api_tokens (expires_at) WHERE revoked_at IS NULL;

-- ----------------------------------------------------------------------------
-- 11. conversations & conversation_messages (M4 multi-turn + G1 tool traces)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.conversations (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  title      TEXT NOT NULL DEFAULT 'New Order Chat',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_conversations_user_updated
  ON public.conversations (user_id, updated_at DESC);

DROP TRIGGER IF EXISTS trg_conversations_updated_at ON public.conversations;
CREATE TRIGGER trg_conversations_updated_at
  BEFORE UPDATE ON public.conversations
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.conversation_messages (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  user_id         UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  role            TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system', 'tool')),
  content_text    TEXT NOT NULL DEFAULT '',
  parts           JSONB NOT NULL DEFAULT '[]'::JSONB,
  tool_traces     JSONB NOT NULL DEFAULT '[]'::JSONB,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_conversation_messages_conv_created
  ON public.conversation_messages (conversation_id, created_at ASC);

-- ----------------------------------------------------------------------------
-- 12. user_preferences (G2 soft preference memory learned from past orders)
-- Soft signal only — NEVER overrides hard allergens or dietary restrictions!
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.user_preferences (
  user_id                    UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  preferred_cuisines         TEXT[] NOT NULL DEFAULT '{}',
  favorite_dish_ids          TEXT[] NOT NULL DEFAULT '{}',
  preferred_spice_level      SMALLINT CHECK (preferred_spice_level IS NULL OR preferred_spice_level BETWEEN 0 AND 5),
  avg_order_paise            INTEGER CHECK (avg_order_paise IS NULL OR avg_order_paise >= 0),
  last_ordered_restaurant_id TEXT REFERENCES public.restaurants(id) ON DELETE SET NULL,
  order_count                INTEGER NOT NULL DEFAULT 0 CHECK (order_count >= 0),
  updated_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_user_preferences_updated_at ON public.user_preferences;
CREATE TRIGGER trg_user_preferences_updated_at
  BEFORE UPDATE ON public.user_preferences
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 13. Group Orders (Bonus: shared links with per-member safety checks)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.group_orders (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  host_user_id     UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  restaurant_id    TEXT REFERENCES public.restaurants(id) ON DELETE RESTRICT,
  share_token_hash TEXT NOT NULL UNIQUE, -- SHA-256 of shareable link token
  title            TEXT NOT NULL DEFAULT 'Group Order',
  status           TEXT NOT NULL CHECK (status IN ('OPEN', 'LOCKED', 'ORDERED', 'CANCELLED')) DEFAULT 'OPEN',
  expires_at       TIMESTAMPTZ NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_group_order_expiry CHECK (expires_at > created_at)
);

CREATE INDEX IF NOT EXISTS idx_group_orders_host ON public.group_orders (host_user_id);

DROP TRIGGER IF EXISTS trg_group_orders_updated_at ON public.group_orders;
CREATE TRIGGER trg_group_orders_updated_at
  BEFORE UPDATE ON public.group_orders
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.group_order_members (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_order_id UUID NOT NULL REFERENCES public.group_orders(id) ON DELETE CASCADE,
  user_id        UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  display_name   TEXT NOT NULL CHECK (char_length(trim(display_name)) > 0),
  diet           TEXT NOT NULL CHECK (diet IN ('veg', 'jain', 'eggetarian', 'nonveg')),
  allergens      TEXT[] NOT NULL DEFAULT '{}'
                   CHECK (allergens <@ ARRAY['dairy', 'egg', 'gluten', 'peanut', 'shellfish', 'soy', 'tree_nut']::TEXT[]),
  joined_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_group_order_members_group ON public.group_order_members (group_order_id);

CREATE TABLE IF NOT EXISTS public.group_order_items (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_order_id   UUID NOT NULL REFERENCES public.group_orders(id) ON DELETE CASCADE,
  member_id        UUID NOT NULL REFERENCES public.group_order_members(id) ON DELETE CASCADE,
  dish_id          TEXT NOT NULL REFERENCES public.dishes(id) ON DELETE RESTRICT,
  quantity         INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 50),
  unit_price_paise INTEGER NOT NULL CHECK (unit_price_paise > 0),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (group_order_id, member_id, dish_id)
);

CREATE INDEX IF NOT EXISTS idx_group_order_items_group ON public.group_order_items (group_order_id);

-- ----------------------------------------------------------------------------
-- 14. audit_logs (server-only security/guardrail/eval audit trail)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id            BIGSERIAL PRIMARY KEY,
  user_id       UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor         TEXT NOT NULL CHECK (actor IN ('user', 'agent', 'mcp', 'eval', 'system')),
  event_type    TEXT NOT NULL,
  resource_type TEXT,
  resource_id   TEXT,
  details       JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created    ON public.audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_event_type ON public.audit_logs (event_type);
CREATE INDEX IF NOT EXISTS idx_audit_logs_user_id    ON public.audit_logs (user_id);

-- ============================================================================
-- ROW LEVEL SECURITY & PRIVILEGE HARDENING
-- ============================================================================

ALTER TABLE public.api_tokens            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversations         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversation_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_preferences      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_orders          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_order_members   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_order_items     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs            ENABLE ROW LEVEL SECURITY;

-- Zero direct client access to server-only secrets/audit tables;
-- least-privilege grants for all extended tables (handles disabled auto-expose).
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

REVOKE ALL ON TABLE
  public.api_tokens,
  public.conversations,
  public.conversation_messages,
  public.user_preferences,
  public.group_orders,
  public.group_order_members,
  public.group_order_items,
  public.audit_logs
FROM PUBLIC, anon, authenticated;

-- User-owned extended tables: SELECT only for authenticated (scoped by RLS)
GRANT SELECT ON TABLE
  public.conversations,
  public.conversation_messages,
  public.user_preferences,
  public.group_orders,
  public.group_order_members,
  public.group_order_items
TO authenticated;

-- Trusted backend (service_role via SUPABASE_SECRET_KEY): full access
GRANT ALL PRIVILEGES ON TABLE
  public.api_tokens,
  public.conversations,
  public.conversation_messages,
  public.user_preferences,
  public.group_orders,
  public.group_order_members,
  public.group_order_items,
  public.audit_logs
TO service_role;

-- Explicit sequence grant required for BIGSERIAL inserts on audit_logs
GRANT USAGE, SELECT ON SEQUENCE public.audit_logs_id_seq TO service_role;

-- Non-recursive RLS helper functions for group_orders <-> group_order_members
-- (Prevents PostgreSQL 42P17 infinite recursion between cross-referencing policies.)
CREATE OR REPLACE FUNCTION public.is_group_order_host(p_group_order_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.group_orders
    WHERE id = p_group_order_id AND host_user_id = auth.uid()
  );
$$;

CREATE OR REPLACE FUNCTION public.is_group_order_member(p_group_order_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.group_order_members
    WHERE group_order_id = p_group_order_id AND user_id = auth.uid()
  );
$$;

REVOKE ALL ON FUNCTION public.is_group_order_host(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_group_order_member(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_group_order_host(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_group_order_member(UUID) TO authenticated, service_role;

-- SELECT-only own-row policies
DROP POLICY IF EXISTS conversations_select_own ON public.conversations;
CREATE POLICY conversations_select_own ON public.conversations
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS conversation_messages_select_own ON public.conversation_messages;
CREATE POLICY conversation_messages_select_own ON public.conversation_messages
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS user_preferences_select_own ON public.user_preferences;
CREATE POLICY user_preferences_select_own ON public.user_preferences
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS group_orders_select_host_or_member ON public.group_orders;
CREATE POLICY group_orders_select_host_or_member ON public.group_orders
  FOR SELECT TO authenticated USING (
    auth.uid() = host_user_id OR public.is_group_order_member(id)
  );

DROP POLICY IF EXISTS group_order_members_select_visible ON public.group_order_members;
CREATE POLICY group_order_members_select_visible ON public.group_order_members
  FOR SELECT TO authenticated USING (
    user_id = auth.uid() OR public.is_group_order_host(group_order_id)
  );

DROP POLICY IF EXISTS group_order_items_select_visible ON public.group_order_items;
CREATE POLICY group_order_items_select_visible ON public.group_order_items
  FOR SELECT TO authenticated USING (
    public.is_group_order_host(group_order_id)
    OR public.is_group_order_member(group_order_id)
  );
