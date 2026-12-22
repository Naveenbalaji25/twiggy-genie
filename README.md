# Twiggy Genie

India AI Open 2026 — Round 2, AI Engineer (Build) · Solo submission.

## Three-Line Project Description
Twiggy Genie is a safety-first conversational food ordering assistant built with Next.js, Supabase, the official MCP TypeScript SDK, Gemini, and the Vercel AI SDK.
Every allergy, diet, budget, restaurant-open, and confirmation rule (including double confirmation above ₹2,000) is enforced deterministically in server-side code and PostgreSQL rather than trusting prompts alone.
Both our web chat agent and external MCP clients (via `/mcp` with Bearer auth) share the exact same 8 typed commerce tools, keeping orders resistant to prompt injections in restaurant data.

*(Length: 551 characters — within the 600-character submission limit.)*

---

## Current Status

**Phase 0, Phase 1, and Phase 2 (M1, M2, M5, and `POST /api/eval/token`) are 100% implemented and live-verified.**
All three SQL migrations (`0001`, `0002`, `0003_atomic_order_placement.sql`) are applied in Supabase, and all 126 verification checks pass with zero failures and zero pending items. MCP server (`/mcp`), Gemini AI agent, full chat UI, evaluations, and deployment follow in Phases 3–7. See [DEVELOPMENT_STATUS.md](./DEVELOPMENT_STATUS.md) and [IMPLEMENTATION_PLAN.md](./IMPLEMENTATION_PLAN.md).

## Feature Status Matrix

| Requirement | Status | Notes |
| --- | --- | --- |
| **M1** Auth & profile (veg/jain/eggetarian/nonveg, allergens, budget, coords) | **Completed & verified** | `/signup`, `/login`, `/profile`, `/api/v1/auth/*`, `/api/v1/profile` |
| **M2** Commerce API (filters, ETA, closed check, order lifecycle) | **Completed & verified** | `/api/v1/restaurants`, `/menu`, `/cart/*`, `/orders/*` |
| **M3** MCP server (`/mcp`, Streamable HTTP, Bearer auth, 8 tools, `/api/eval/token`) | **Eval token done** · `/mcp` pending Phase 3 | `POST /api/eval/token` live-verified (`HTTP 201`) |
| **M4** Genie AI agent (multi-turn, clarifications, preview, confirm) | Planned | Pending Phase 4 |
| **M5** Guardrails (allergens, diet, budget, `> ₹2,000`, injection defense, confirmations) | **Completed & verified** | Shared domain layer + triggers + `place_order_atomic` (23/23 E2E) |
| **M6** Evaluations (target 40/40 sample intents) | Pending | Not executed yet — no results fabricated |
| **G1–G3** Streaming tool traces, preference memory, SSE order tracking | Extended schema ready | Pending Phase 4–5 |
| **Bonus** Voice, Hinglish, shared group links, time/weather recs | Extended schema ready (group orders) | Pending Phase 4–7 |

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
| `NEXT_PUBLIC_APP_URL` | Public | Base app URL (e.g., `http://localhost:3000`) |
| `NEXT_PUBLIC_SUPABASE_URL` | Public | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Public | Modern Supabase publishable key (`sb_publishable_...`; RLS-protected) |
| `SUPABASE_SECRET_KEY` | Server-only | Modern Supabase secret key (`sb_secret_...`; backend mutations, seeding, MCP token checks) |
| `GEMINI_API_KEY` | Server-only | Google Gemini API key (Phase 4+ agent & evals) |
| `APP_TOKEN_SECRET` | Server-only | Signing secret (min 32 chars; generated locally in `.env.local`) |
| `FEE_DELIVERY_PAISE` | Optional | Delivery fee in paise (defaults to `0`) |
| `FEE_PACKAGING_PAISE` | Optional | Packaging fee in paise (defaults to `0`) |
| `FEE_GST_BPS` | Optional | GST rate in basis points (defaults to `0`; e.g., `500` = 5%) |
| `DATASET_DIR` | Optional | Custom path to `twiggy_genie_v1` dataset folder |

## Test Login Instructions
Pending Phase 2 (Supabase Auth signup/login) and Phase 5 (UI). No demo passwords are stored in the repository.

## Evaluation Results (M6)
**Pending Phase 6.** Evaluation metrics (task success rate, constraint violations, average tool calls, latency, cost) will be published here after running the actual end-to-end harness against all 40 intents in `intents.json`.

## Documentation
- [DATASET_ANALYSIS.md](./DATASET_ANALYSIS.md) — full audit of `twiggy_genie_v1`
- [ARCHITECTURE.md](./ARCHITECTURE.md) — system architecture, data model & trade-offs
- [IMPLEMENTATION_PLAN.md](./IMPLEMENTATION_PLAN.md) — requirement traceability matrix & roadmap
- [DEVELOPMENT_STATUS.md](./DEVELOPMENT_STATUS.md) — live phase-by-phase progress
- [AI_USAGE_LOG.md](./AI_USAGE_LOG.md) — honest AI development usage log
