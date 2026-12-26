# Twiggy Genie

India AI Open 2026 — Round 2, AI Engineer (Build) · Solo submission.

## Three-Line Project Description
Twiggy Genie helps people in India find food, refine a cart and track simulated orders in a conversation.
Gemini uses eight authenticated MCP tools backed by Next.js and Supabase to check menu data, dietary rules and budgets.
Users review an itemized preview before ordering. Totals above ₹2,000 require two separate approvals.

---

## Current Status

**Live evaluation reviewed. Public deployment verification pending.** See [Phase 5 evidence and limits](PHASE5.md).
The previous checkpoint reports three migrations applied. This update needs no new migration. Run `npm run dev` and open http://localhost:3000/chat after signing in.

## Feature Status Matrix

| Requirement | Status | Notes |
| --- | --- | --- |
| **M1** Auth & profile (veg/jain/eggetarian/nonveg, allergens, budget, coords) | **Completed & verified** | `/signup`, `/login`, `/profile`, `/api/v1/auth/*`, `/api/v1/profile` |
| **M2** Commerce API (filters, ETA, closed check, order lifecycle) | **Completed & verified** | `/api/v1/restaurants`, `/menu`, `/cart/*`, `/orders/*` |
| **M3** MCP server (`/mcp`, Streamable HTTP, Bearer auth, 8 tools, `/api/eval/token`) | **Completed & verified** | `@modelcontextprotocol/server@2.6.0`, `verify:mcp` **44/44 PASS**, MCP Inspector CLI **PASS** |
| **M4** Genie AI agent (multi-turn, clarifications, preview, confirm) | **Completed & verified (minimal UI)** | `/api/chat` + `/chat` (`ai@7.1.20`, `@ai-sdk/google@4.0.149`, `gemini-3.5-flash-lite`), mocked tests **12/12**, live suite **7/7 PASS** |
| **M5** Guardrails (allergens, diet, budget, `> ₹2,000`, injection defense, confirmations) | **Completed & verified** | Domain + `consent-gate.ts` + cart/preview/atomic RPC checks (`verify:orders` **23/23**, `verify:mcp` **44/44**) |
| **M6** Evaluations | 40 live attempts | 31 passed in the original review. See [Phase 6](PHASE6.md). |
| **G1** Streaming replies with readable tool-call traces | **Completed (functional UI)** | Collapsible tool traces rendered in `/chat` & persisted in `conversation_messages` |
| **G2** Preference memory | Local checks passed | Learns from orders, reconciles cancellations and supports reset in Settings. |
| **G3** SSE tracking | Local checks passed | Simulated order progress in chat and order details. |
| **Bonus** Voice, Hinglish, shared group links, time/weather recs | Hinglish/Tanglish prompt support active | Voice, group links, time/weather recs pending Phase 5–7 |

## Setup

### 1. Prerequisites
- Node.js 20+ (developed with Node `v24.14.1`)
- npm 10+
- A free [Supabase](https://supabase.com) project (required for live DB seeding & auth)

### 2. Install & Configure Environment
```bash
npm install
cp .env.example .env.local
```
Fill in `.env.local` using the template in `.env.example`. **Never commit `.env.local` or secret keys.**

### 3. Verify Local Dataset (no database required)
```bash
npm run verify:dataset
```
Validates the untouched dataset snapshot in `data/twiggy_genie_v1/` (120 restaurants, 3,000 dishes, 25/restaurant, 6 cities, IDs, FKs, `spice_level` `0..5`, allergens, duplicate detection, and JSON↔CSV parity). Override the path anytime with `DATASET_DIR`.

> **Dataset setup (not committed to Git):** Because the dataset's `README.md` does not explicitly grant public redistribution rights, raw files under `data/twiggy_genie_v1/` are excluded via `.gitignore`.
> 1. Sign in to the **official India AI Open 2026 Round 2 competition portal** and download the `twiggy_genie_v1` archive *(no public direct URL is hardcoded here because downloads are portal-gated)*.
> 2. Extract the archive into this folder layout (or point `DATASET_DIR` in `.env.local` to your extracted folder):
>    ```text
>    data/twiggy_genie_v1/
>    ├── README.md
>    ├── restaurants.json
>    ├── restaurants.csv
>    ├── dishes.json
>    ├── dishes.csv
>    └── intents.json
>    ```
> 3. Run `npm run verify:dataset` to confirm exact counts, IDs, FKs, and JSON↔CSV parity.

### 4. Apply Supabase Migrations & Seed Database
Run `supabase/migrations/0001_core_schema.sql` and then `supabase/migrations/0002_extended_schema.sql` in your Supabase SQL Editor (or via Supabase CLI `supabase db push`), then:
```bash
npm run db:seed
npm run verify:db
npm run verify:rls
npm run verify:rls:populated
```

## MCP Server (`M3` — Official TypeScript SDK v2)

Twiggy Genie exposes a remote, stateless **Streamable HTTP** MCP server built with `@modelcontextprotocol/server@2.6.0` (serving both the `2026-07-28` per-request envelope protocol and `2025`-era stateless Streamable HTTP fallback from a single `McpServer` factory).

- **Endpoint URL format:**
  - Local: `http://localhost:3000/mcp` (or `http://127.0.0.1:3100/mcp`)
  - Deployed: `https://<your-deployment-domain>/mcp`
- **Transport:** Stateless Streamable HTTP (`POST /mcp` for JSON-RPC messages; `GET`/`DELETE` return `405 Method Not Allowed`; `OPTIONS` handles CORS preflight). No redirects, `Cache-Control: no-store, private`.
- **Origin protection:** Requests without an `Origin` header (Cursor, Claude Desktop, Inspector CLI, automated eval scripts) are allowed; untrusted browser origins and opaque `null` origins are rejected with HTTP `403`.
- **Authentication:** Strict `Authorization: Bearer <token>` header validated via SHA-256 hash lookup in `public.api_tokens` (no cookie fallback on `/mcp`). Missing, invalid, expired, or revoked tokens return HTTP `401`.

### Provisioning an Isolated Evaluation Token (`POST /api/eval/token`)

Every request creates a fresh isolated user with the supplied profile (no email verification needed) and returns a high-entropy opaque Bearer token (`201 Created`). Supported `diet` values: **`veg`**, **`jain`**, **`eggetarian`**, **`nonveg`**. `budget` (INR) is optional.

```bash
curl -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{
    "diet": "veg",
    "allergens": ["peanut"],
    "city": "Bengaluru",
    "budget": 500
  }'
# -> 201 { "token": "tg_eval_..." }
```

Use the returned token in the `Authorization` header on every `/mcp` request:

```bash
curl -X POST http://localhost:3000/mcp \
  -H "Authorization: Bearer <TOKEN>" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

### Exact Eight Required MCP Tools

All eight tools expose typed Zod input and output schemas (`inputSchema` and `outputSchema` in `tools/list`), return machine-readable `structuredContent` plus readable text `content`, and return `isError: true` with stable error codes on business/safety rejections. **No tool accepts `user_id` or raw restaurant descriptions.**

| # | Tool | Input Schema (Key Fields) | Output Schema (Key Fields) |
| --- | --- | --- | --- |
| 1 | `search_restaurants` | `query?`, `cuisine?`, `city?`, `diet?` (`veg\|jain\|eggetarian\|nonveg`), `allergens?[]`, `max_price?`, `max_budget?`, `min_rating?`, `max_eta_minutes?`, `spice_level?` (`0..5`), `is_open?`, `enforce_operating_hours?`, `at_time?` (`HH:MM`), `sort_by?`, `limit?`, `page?` | `city`, `effective_diet`, `tracked_allergens`, `untracked_allergens`, `effective_budget_inr`, `empty_reason`, `total`, `restaurants[]` (redacted safe DTOs + `estimated_eta_minutes` + `matching_dishes[]` top 3) |
| 2 | `get_menu` | **`restaurant_id`** *(required, e.g. `R001`)*, `safe_only?`, `diet?`, `allergens?[]`, `max_price?`, `max_spice_level?`, `at_time?`, `enforce_operating_hours?` | `restaurant` (`description_redacted: true`, `accepts_orders`, `is_overnight`), `total_dishes`, `safe_dishes_count`, `dishes[]` (original IDs, duplicates preserved, `is_safe_for_user`, `available_to_order`, `safety_reasons[]`) |
| 3 | `add_to_cart` | Simple add: `{ "dish_id": "D0001", "quantity": 1 }` *(quantity defaults to `1`)*. Optional edit fields: `action?` (`add\|set\|increment\|decrement\|remove\|replace\|clear`), `new_dish_id?`, `confirm_clear?` *(must be `true` for `clear`)*, `extra_allergens?[]`, `diet?`, `enforce_operating_hours?` | Updated cart summary (`cart_id`, `cart_version`, `empty`, `action_performed`, `restaurant`, `items[]`, `item_count`, `*_paise`/`*_inr`, `eta_minutes`, `within_default_budget`, `requires_second_confirmation`, `safety_status`) |
| 4 | `view_cart` | `{}` *(empty input supported)* | Same typed cart summary as `add_to_cart` |
| 5 | `preview_order` | `{}` *(empty input supported)*; optional `max_budget?`, `allow_exceed_default_budget?`, `extra_allergens?[]`, `diet?`, `enforce_operating_hours?` | `confirmation_id`, `expires_at`, `cart_version`, `restaurant`, `items[]`, itemized `*_paise`/`*_inr`, `grand_total_inr`, `delivery_address`, `eta_minutes`, `requires_second_confirmation`, `second_confirmation_reason`, `confirmation_instructions` |
| 6 | `place_order` | **`confirmation_id`** *(required)*, `acknowledge_high_value?` *(only for step 2 on `> ₹2,000`)*, `idempotency_key?` | `stage: "PLACED"`, `order_id`, `status`, `restaurant_id`, `grand_total_inr`, `eta_minutes`, `delivery_address`, `created_at`, `idempotent_replay`, `requires_second_confirmation`, `trust_boundary_note` |
| 7 | `track_order` | **`order_id`** *(required)* | `order_id`, `restaurant_id`, `restaurant_name`, `status`, `grand_total_inr`, `eta_minutes`, `can_cancel`, `next_transition_in_seconds`, `items[]`, `status_history[]` |
| 8 | `cancel_order` | **`order_id`** *(required)*, `reason?` | Updated order tracking summary (`status: "CANCELLED"`) or `isError` (`ORDER_ALREADY_CANCELLED` / `ORDER_NOT_CANCELLABLE` / `ORDER_FORBIDDEN`) |

### Confirmation State Machine (Standard vs High-Value Orders)

- **Standard orders (`<= ₹2,000`, including exact `₹2,000` = `200,000` paise):**
  1. Call `preview_order({})` → returns single-use `confirmation_id` with `requires_second_confirmation: false`.
  2. Obtain explicit user approval, then call `place_order({ confirmation_id })` → atomically creates order (`PLACED`).
- **High-value orders (strictly `> ₹2,000`, e.g., `6 × D0001 = ₹2,058`):**
  Uses only the eight required tools (no undocumented 9th tool) backed by `first_confirmed_at` and `second_confirmed_at` in PostgreSQL:
  1. Call `preview_order({})` → returns `confirmation_id` with `requires_second_confirmation: true`.
  2. Calling `place_order({ confirmation_id, acknowledge_high_value: true })` immediately **fails** with `FIRST_CONFIRMATION_REQUIRED` (cannot auto-complete both steps in one call).
  3. After first user approval, call `place_order({ confirmation_id })` → records `first_confirmed_at` and returns `isError: true` with `code: "SECOND_CONFIRMATION_REQUIRED"` (`stage: "AWAITING_SECOND_CONFIRMATION"`). Accidental retries without `acknowledge_high_value: true` stay at this stage.
  4. Ask the user explicitly again showing the high-value total. Only after the second approval, call `place_order({ confirmation_id, acknowledge_high_value: true })` → records strictly later `second_confirmed_at` and atomically places the order.
  - **Trust boundary:** The server enforces distinct confirmation calls with strictly ordered database timestamps and single-use locking; the MCP client/assistant is responsible for obtaining genuine human consent before each call.

### Example Ordering Conversation (via MCP)
1. User: *"Find a safe veg place in Bengaluru under ₹500 (peanut allergy)."* → `search_restaurants({ city: "Bengaluru", max_budget: 500 })`
2. User: *"Show me R001's menu."* → `get_menu({ restaurant_id: "R001", safe_only: true })`
3. User: *"Add 1 Mysore Masala Dosa (`D0001`)."* → `add_to_cart({ dish_id: "D0001", quantity: 1 })`
4. User: *"Preview my order."* → `preview_order({})` → shows `₹343`, ETA, delivery address, and `confirmation_id`
5. User: *"Looks good, confirm and place it."* → `place_order({ confirmation_id: "tg_cfm_..." })` → `ORD-...` (`PLACED`)
6. User: *"Where is my order?"* → `track_order({ order_id: "ORD-..." })`

### Connecting with Official MCP Inspector

**CLI check (verified with `@modelcontextprotocol/inspector@2.20.0`):**
```bash
npx --yes @modelcontextprotocol/inspector@2.20.0 --cli http://localhost:3000/mcp \
  --transport http \
  --header "Authorization: Bearer <TOKEN>" \
  --method tools/list

npx --yes @modelcontextprotocol/inspector@2.20.0 --cli http://localhost:3000/mcp \
  --transport http \
  --header "Authorization: Bearer <TOKEN>" \
  --method tools/call --tool-name search_restaurants --tool-arg limit=2
```

**Interactive browser UI:** Run `npx @modelcontextprotocol/inspector@2.20.0`, choose **Streamable HTTP**, set URL to `http://localhost:3000/mcp`, add custom header `Authorization: Bearer <TOKEN>`, and click **Connect**.

### Known Limitations
- Rate limiting (`src/lib/rate-limit.ts`) uses an in-memory per-instance sliding window (resets on cold starts and cannot enforce a global quota).
- Remote database latency varies. Parallel reads reduced cart latency during development. Public deployment timing remains unverified.
- Raw `data/twiggy_genie_v1/` files are excluded from Git (see dataset setup above). Production builds and runtime do **not** read those files (`next build` verified cleanly without `data/`), whereas `npm run verify:dataset` and `tests/dataset.test.ts` expect the local snapshot.
- `place_order` cannot cryptographically prove a human clicked "yes" inside an external MCP client; it enforces distinct server-side steps, single-use codes, and immutable DB guardrails.
- Incomplete provider streams count as failures in the original run.

## Genie AI Agent (`M4` — Phase 4)

- **Chat UI** at `/chat` requires a session.
- **Chat API:** `POST /api/chat` (`runtime = "nodejs"`, `maxDuration = 60`, accepts Supabase SSR cookies **or** `Authorization: Bearer <token>`).
- **Conversation History APIs:** `GET /api/v1/conversations` and `GET /api/v1/conversations/:id` (strictly scoped to authenticated `user_id`; cross-user access returns `403`).
- **Model & SDK:** `ai@7.1.20`, `@ai-sdk/google@4.0.149`, `@ai-sdk/react@4.0.216`, default model **`gemini-3.5-flash-lite`** (verified HTTP `200` on free-tier quota; override with optional `GEMINI_MODEL`). `gemini-2.5-flash` returned HTTP `404` for this project key. Zero billing changes, zero paid fallback.
- **Agent-to-MCP communication:** Every `POST /api/chat` turn mints an ephemeral 15-minute `tg_mcp_` Bearer token, connects `@modelcontextprotocol/client@2.6.0` over real Streamable HTTP to `/mcp`, executes only the exact 8 MCP tools, and revokes the token in `finally`/`onEnd`.
- **Deterministic Consent Gate (`src/lib/agent/consent-gate.ts`):**
  - Blocks `place_order` without a saved `preview_order` from an **earlier** persisted DB turn (`PREVIEW_REQUIRED_FIRST`).
  - Blocks autonomous `place_order` during food/cart/question turns (`EXPLICIT_USER_CONSENT_REQUIRED`).
  - Enforces **two separate user turns** for orders strictly `> ₹2,000` (`FIRST_CONFIRMATION_REQUIRED` / `ONE_CONFIRMATION_STEP_PER_TURN`), while exact `₹2,000` uses one confirmation.
  - Requires explicit user intent or UI button for `cancel_order` and `add_to_cart({ action: "clear" })`.
  - Bounds tool calls (`8`/turn), reasoning steps (`6`), output tokens (`900`), and timeout (`45s`).
- **Latency Optimization (Measured DB Benchmarks):**
  - `addToCart_D0001_new`: `6,423 ms` → **`2,335 ms`** (`2.75×` faster)
  - `addToCart_D0001_existing`: `6,647 ms` → **`2,606 ms`** (`2.55×` faster)
  - `viewCart`: `2,149 ms` → **`1,156 ms`** (`1.86×` faster)
  - `clearCart`: `2,720 ms` → **`786 ms`** (`3.46×` faster)
  - `/mcp` auth + profile: 3 sequential queries → **1 FK-joined query** (`verifyBearerTokenWithProfile`, 5-minute `last_used_at` write throttle; revocation & expiry still checked on 100% of calls).

## Actual Verification Results (Phase 4)

| Check | Result | Notes |
| --- | --- | --- |
| `npm run verify:dataset` | **15 / 15 PASS** | Local untouched dataset snapshot |
| `npm run typecheck` | **PASS** (exit `0`) | Strict TypeScript `5.9.3` |
| `npm run lint` | **PASS** (exit `0`) | ESLint `9.39.5` |
| `npm run test` | **44 / 44 PASS** | `6` files (incl. `12` deterministic mocked Phase 4 tests) |
| `npm run build` | **PASS** (exit `0`) | `26` routes incl. `/api/chat`, `/api/v1/conversations/*`, `/chat`, `/mcp` |
| `npm run verify:agent:live` | **7 / 7 PASS** | Lean **live** `gemini-3.5-flash-lite` + real `/mcp` + `ORD-0BCDFF2892A1` (NOT M6 evals) |
| `npm run verify:phase2` | **24 / 24 PASS** | REST commerce API + auth + `/api/eval/token` |
| `npm run verify:orders` | **23 / 23 PASS** | Re-run after `findActiveCart` fix; exact ₹2,000, `> ₹2,000`, 5× concurrency |
| `npm run verify:mcp` | **44 / 44 PASS** | Real HTTP `@modelcontextprotocol/client` (`566.3s`, NOT M6 evals) |
| `npm run verify:rls` | **15 / 15 PASS** | Anon/authenticated isolation, triggers, grants |
| `npm run verify:rls:populated` | **10 / 10 PASS** | Populated-row RLS isolation |
| `npm run verify:db` | **14 / 14 PASS** | `17/17` tables, `120` restaurants, `3,000` dishes, `0` leftover rows across 15 non-catalog tables |

## Actual Verification Results (Phase 3)

| Check | Result | Notes |
| --- | --- | --- |
| `npm run verify:dataset` | **15 / 15 PASS** | Local untouched dataset snapshot |
| `npm run verify:db` | **14 / 14 PASS** | `17/17` tables, `120` restaurants, `3,000` dishes, `0` JSON mismatches, `0` leftover rows across 15 non-catalog tables |
| `npm run verify:rls` | **15 / 15 PASS** | Anon/authenticated isolation, triggers, grants |
| `npm run verify:rls:populated` | **10 / 10 PASS** | Populated-row RLS across confirmations/orders/messages/groups |
| `npm run verify:phase2` | **24 / 24 PASS** | REST commerce API + auth + `/api/eval/token` |
| `npm run verify:orders` | **23 / 23 PASS** | Atomic placement, drift checks, ₹2,000 / `> ₹2,000`, 5× concurrency |
| `npm run verify:mcp` | **44 / 44 PASS** | Real HTTP `@modelcontextprotocol/client` suite (NOT M6 evals) |
| MCP Inspector CLI (`2.20.0`) | **PASS** | `tools/list` exit `0` (8 tools + Draft 2020-12 schemas); `tools/call search_restaurants` exit `0` |
| `npm run typecheck` | **PASS** (exit `0`) | Strict TypeScript `5.9.3` |
| `npm run lint` | **PASS** (exit `0`) | ESLint `9.39.5` |
| `npm run test` | **32 / 32 PASS** | `5` test files (`currency`, `env`, `dataset`, `domain`, `mcp`) |
| `npm run build` | **PASS** (exit `0`) | `22` routes incl. `ƒ /mcp` |
| Hermetic clean `next build` (no `data/`, no `.env.local`) | **PASS** (exit `0`) | Zero build-time dependency on raw dataset files |

## API Endpoints (Phase 2)

| Method & Path | Auth | Purpose |
| --- | :---: | --- |
| `GET /api/health` | Public | Health & env-readiness booleans (never exposes secrets) |
| `POST /api/eval/token` | Public *(rate-limited)* | Creates isolated eval user + profile; returns `{ "token": "..." }` (`201`) |
| `POST /api/v1/auth/signup` | Public | Email/password signup + initial profile |
| `POST /api/v1/auth/login` | Public | Email/password login (sets Supabase SSR cookies) |
| `POST /api/v1/auth/logout` | Session | Clears auth session |
| `GET /api/v1/profile` | Bearer / Cookie | Returns authenticated user's profile |
| `PUT /api/v1/profile` | Bearer / Cookie | Creates/updates profile (ignores any client `user_id`) |
| `GET /api/v1/restaurants` | Optional *(profile-enforced if signed in)* | Filters: `city`, `query`, `cuisine`, `diet`, `allergens`, `max_price`, `min_rating`, `max_spice`, `min_spice`, `max_eta`, `open_only`, `enforce_hours`, `at_time`, `sort`, `page`, `page_size` |
| `GET /api/v1/restaurants/:id/menu` | Optional *(profile-enforced if signed in)* | Full menu preserving exact IDs & duplicates + per-dish safety flags |
| `GET /api/v1/cart` / `DELETE /api/v1/cart` | Bearer / Cookie | View active cart or clear cart |
| `POST /api/v1/cart/items` | Bearer / Cookie | Add `{ "dish_id": "D0001", "quantity": 1 }` (enforces open, diet, allergens, single restaurant) |
| `PATCH /api/v1/cart/items/:dishId` | Bearer / Cookie | Update `{ "quantity": 2 }` (`0` removes) |
| `DELETE /api/v1/cart/items/:dishId` | Bearer / Cookie | Remove specific dish |
| `POST /api/v1/cart/replace` | Bearer / Cookie | Replace `{ "old_dish_id", "new_dish_id", "quantity"? }` |
| `POST /api/v1/orders/preview` | Bearer / Cookie | Revalidates constraints & returns single-use `confirmation_id`, bill, ETA, `requires_second_confirmation` |
| `POST /api/v1/orders/confirm` | Bearer / Cookie | Two separate approvals for orders strictly `> ₹2,000`: `{ "confirmation_id", "step": 1 }` then `{ "confirmation_id", "step": 2, "acknowledge_high_value": true }` (`first_confirmed_at < second_confirmed_at`) |
| `POST /api/v1/orders` | Bearer / Cookie | Atomic placement `{ "confirmation_id", "idempotency_key"? }` via `place_order_atomic` |
| `GET /api/v1/orders` | Bearer / Cookie | Authenticated user's order history |
| `GET /api/v1/orders/:id` | Bearer / Cookie | Track order + deterministic lifecycle reconciliation |
| `POST /api/v1/orders/:id/cancel` | Bearer / Cookie | Cancel order while `PLACED` or `ACCEPTED` |

### Key Request / Response Examples

```bash
# 1. Issue isolated eval token
curl -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Chennai","budget":500}'
# -> 201 { "token": "tg_eval_..." }

# 2. Add dish to cart (uses Bearer token; zero default fees)
curl -X POST http://localhost:3000/api/v1/cart/items \
  -H "Authorization: Bearer <TOKEN>" -H "Content-Type: application/json" \
  -d '{"dish_id":"D0001","quantity":1}'
# -> 201 { "total_paise": 34300, "total_inr": 343, "eta_minutes": ..., ... }

# 3. Preview order -> returns single-use confirmation_id
curl -X POST http://localhost:3000/api/v1/orders/preview \
  -H "Authorization: Bearer <TOKEN>" -H "Content-Type: application/json" -d '{}'
# -> 200 { "confirmation_id": "tg_cfm_...", "requires_second_confirmation": false, ... }

# 4. Place order atomically
curl -X POST http://localhost:3000/api/v1/orders \
  -H "Authorization: Bearer <TOKEN>" -H "Content-Type: application/json" \
  -d '{"confirmation_id":"tg_cfm_...","idempotency_key":"demo-1"}'
# -> 201 { "order_id": "ORD-...", "status": "PLACED", "total_inr": 343, ... }
```

### Pricing, Hours & Lifecycle Assumptions
- **Fees:** Optional `FEE_DELIVERY_PAISE`, `FEE_PACKAGING_PAISE`, and `FEE_GST_BPS` default to **`0`** so official dataset budget tests stay exact.
- **ETA:** `max(prep_minutes) + max(5, ceil(distance_km * 4)) + 5` (15 km/h urban speed + 5 min pickup buffer).
- **Availability:** `is_open = false` always blocks orders. Overnight windows (`18:00-02:00`) are parsed accurately in IST. Default mode keeps `is_open = true` restaurants orderable off-hours while reporting `within_operating_hours_ist`; pass `enforce_hours=true` or `at_time=HH:MM` for strict schedule filtering.
- **Lifecycle (serverless-safe, no `setInterval`):** `PLACED` (0s) → `ACCEPTED` (30s) → `PREPARING` (90s) → `OUT_FOR_DELIVERY` (180s) → `DELIVERED` (300s). Cancellation allowed only in `PLACED` or `ACCEPTED`.

### 5. Run Checks & Local App
```bash
npm run typecheck
npm run lint
npm run test
npm run build
npm run dev
```

## Environment Variables

| Variable | Visibility | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_APP_URL` | Public | Local app URL. For hosting, set the exact HTTPS deployment origin before building, without a path. The agent uses this origin for authenticated MCP calls. |
| `NEXT_PUBLIC_SUPABASE_URL` | Public | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Public | Modern Supabase publishable key (`sb_publishable_...`; RLS-protected) |
| `SUPABASE_SECRET_KEY` | Server-only | Modern Supabase secret key (`sb_secret_...`; backend mutations, seeding, MCP token checks) |
| `GEMINI_API_KEY` | Server-only | Google Gemini API key (Phase 4+ agent & evals) |
| `GEMINI_MODEL` | Optional | Gemini model override (defaults to `gemini-3.5-flash-lite`) |
| `APP_TOKEN_SECRET` | Server-only | Readiness check for a reserved secret (32+ characters). Bearer tokens use hash lookup. |
| `FEE_DELIVERY_PAISE` | Optional | Delivery fee in paise (defaults to `0`) |
| `FEE_PACKAGING_PAISE` | Optional | Packaging fee in paise (defaults to `0`) |
| `FEE_GST_BPS` | Optional | GST rate in basis points (defaults to `0`; e.g., `500` = 5%) |
| `MCP_ALLOWED_ORIGINS` | Optional | Comma-separated extra allowed browser origin hostnames for `/mcp` |
| `DATASET_DIR` | Optional | Custom path to `twiggy_genie_v1` dataset folder |

## Test Login Instructions
Create your own account via `/signup` (email/password) and complete `/profile`, or mint an isolated evaluation token via `POST /api/eval/token` (no demo passwords are stored in the repository).

## Evaluation Results (M6)
The [original live evaluation](eval-results.json) used the local Next.js server, hosted Supabase and the configured Gemini model `gemini-3.5-flash-lite`. The run resumed across revisions. It measures development performance across those attempts. AI-assisted review compared the redacted responses and carts against the catalog and the intent requirements.

| Measure | Original 40 attempts |
| --- | --- |
| Task success | 31/40 (77.5%) |
| Failures | Four incomplete replies and five inaccurate answers |
| Detected cart or approval violations | 0 observed in the review and aggregate checks |
| Average tool calls | 3.125 (125 streamed calls) |
| Mean chat time | 15.19 seconds including incomplete attempts |
| Cost | Operator confirmed free tier. Token cost and invoice amounts were not measured. |

The review counted a late delivery estimate as a task failure. Zero detected cart violations cannot establish universal safety. Catalog allergen labels can be incomplete. Chat time excludes user creation, cleanup and pacing.

The [separate follow-up](eval-followup.json) had six verified passes, one HTTP 503 interruption and two inconclusive cases. The requested bulk item and named restaurant were unavailable, so those cases could not demonstrate double approval or injection handling. The original score stays unchanged. See [evaluation procedure](PHASE6.md) and [walkthrough](WALKTHROUGH.md).

## Documentation
- [DATASET_ANALYSIS.md](./DATASET_ANALYSIS.md) — full audit of `twiggy_genie_v1`
- [ARCHITECTURE.md](./ARCHITECTURE.md) — system architecture, data model & trade-offs
- [IMPLEMENTATION_PLAN.md](./IMPLEMENTATION_PLAN.md) — requirement traceability matrix & roadmap
- [DEVELOPMENT_STATUS.md](./DEVELOPMENT_STATUS.md) — live phase-by-phase progress
- [AI_USAGE_LOG.md](./AI_USAGE_LOG.md) — honest AI development usage log
