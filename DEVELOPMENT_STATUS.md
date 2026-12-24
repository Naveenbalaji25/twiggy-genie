# Development Status — Twiggy Genie

> Last updated: 2026-12-24 (IST)
> Submission deadline: **27 December 2026, 11:59 PM IST** (live deployment required until **31 January 2027**)

## Phase Progress

| Phase | Scope | Status | Verification Summary |
| --- | --- | --- | --- |
| **Pre-Phase** | Dataset Audit (`twiggy_genie_v1`) | **Completed** | All 6 files validated; 0 JSON/CSV mismatches; 8 prompt injections & 40 intents mapped. |
| **Phase 0** | Project Initialization & Config | **Completed** | Next.js `16.5.3`, TS `5.9.3`, Tailwind `4.3.5`, ESLint `9.39.5`, Vitest `5.1.2`, Zod `4.6.7`, modern Supabase API keys, Git-ignored `.env.local` (with generated `APP_TOKEN_SECRET`). |
| **Phase 1** | Database Foundation & Live Integration | **Completed** | Migrations `0001` & `0002` applied; seeded idempotently ×2 (`120` restaurants, `3,000` dishes); `verify:db` **14/14**, `verify:rls` **15/15**, `verify:rls:populated` **10/10**. |
| **Phase 2** | Auth, Profile, Guardrails, Commerce REST API, Atomic Orders & `/api/eval/token` | **Completed & Live-Verified** | Migration `0003_atomic_order_placement.sql` (reviewed & hardened) applied; genuine two-step approval (`first_confirmed_at < second_confirmed_at`) and `RESTAURANT_CITY_MISMATCH` aligned. **`verify:phase2`: 24/24 PASS, `verify:orders`: 23/23 PASS.** |
| **Phase 3** | Official MCP Server (`/mcp`, 8 tools, SDK v2, Inspector & 44-scenario suite) | **Completed & Live-Verified** | `@modelcontextprotocol/server@2.6.0` + `client@2.6.0`, stateless Streamable HTTP, strict Bearer auth & Origin check. **`verify:mcp`: 44/44 PASS**, MCP Inspector CLI **PASS**, hermetic clean build **PASS** (no `data/`). |
| **Phase 4** | Genie AI Agent (Gemini + Vercel AI SDK) | Not started | Awaits Phase 3 + `GEMINI_API_KEY`. |
| **Phase 5** | Full Frontend UI & Live Tracking | Not started | Awaits Phase 4. |
| **Phase 6** | M6 Evaluation Harness (40 intents) | Not started | Awaits Phase 4. |
| **Phase 7** | Optional Bonus, Vercel Deploy & Walkthrough | Not started | Awaits Phases 5–6. |

## Final Phase 2 Verification Results (2026-12-22)
- `npm run verify:dataset`: **PASS (`15 / 15`)**
- `npm run verify:db`: **PASS (`14 / 14`)** — `17 / 17` tables OK, `0` mismatches vs JSON across `120` restaurants & `3,000` dishes, `0` leftover test rows in all 15 non-catalog tables
- `npm run verify:rls`: **PASS (`15 / 15`)**
- `npm run verify:rls:populated`: **PASS (`10 / 10`)**
- `npm run verify:phase2`: **PASS (`24 / 24`, `0` pending, `0` failed)** — live order `ORD-093A599F9222` placed, cross-user blocked (`403`), replay rejected (`409`), cancelled (`CANCELLED`)
- `npm run verify:orders`: **PASS (`23 / 23`, `0` failed)** — covers valid placement (`ORD-2FB1D2DB0FA2`), missing/invalid/expired/reused/cross-user confirmations, cart/address/budget/diet/allergen drift, closed `R013`, rollback, exact `₹2,000` (`200000` paise, `req2nd=false`), above `₹2,000` (`205800` paise, separate step 1 & step 2 with `strictlyLater=true`), 5 concurrent placements (`[409,201,409,409,409]`, `db_orders=1`), idempotent retry (`200 replay=true`), mismatched idempotency key (`409`), tracking, cancel before/after delivery, cross-user order track/cancel (`403`), and city mismatch (`422`)
- `npm run typecheck`: **PASS** (exit `0`)
- `npm run lint`: **PASS** (exit `0`, `0` warnings)
- `npm run test`: **PASS (`4 / 4` files, `25 / 25` tests)**
- `npm run build`: **PASS** (Next.js `16.5.3` Turbopack, `21` routes + `ƒ Proxy`, `0` warnings)

## Final Phase 3 Verification Results (2026-12-24)
- `npm run verify:dataset`: **PASS (`15 / 15`)**
- `npm run verify:db`: **PASS (`14 / 14`)** — `17 / 17` tables OK, `0` mismatches vs JSON across `120` restaurants & `3,000` dishes, `0` leftover rows across all 15 non-catalog tables (after approved exact 14-ID scoped cleanup)
- `npm run verify:rls`: **PASS (`15 / 15`)**
- `npm run verify:rls:populated`: **PASS (`10 / 10`)**
- `npm run verify:phase2`: **PASS (`24 / 24`)** — live order `ORD-D6E502429887` placed & cancelled
- `npm run verify:orders`: **PASS (`23 / 23`)** — live order `ORD-E3F5B510451A`, exact `₹2,000`, `> ₹2,000` two-step, 5× concurrency (`[201,409,409,409,409]`, `db_orders=1`), city mismatch (`422`)
- `npm run verify:mcp`: **PASS (`44 / 44`, `0` FAIL)** — real HTTP `@modelcontextprotocol/client` suite covering auth (missing/invalid/expired/revoked), Origin (`403` evil/`null`), stateless `GET`/`DELETE` (`405`), exact 8 tool schemas, all 4 diets, all 7 allergens + multi-allergy aliases, closed `R013`, budget enforcement at cart+preview, ETA filtering, mixed cart, qty updates + `confirm_clear` guard, replace, empty preview, cross-user cart/confirm/order isolation, expired/invalidated/replayed confirmations, exact `₹2,000`, `> ₹2,000` two-step state machine, 5× concurrent MCP placements (`1` order), 8 known + unseen synthetic prompt injections, malformed input Zod validation, and full E2E ordering lifecycle (`ORD-3721971DEC19`, `CANCELLED`). *(Note: separate from official M6 natural-language intent evaluations.)*
- **MCP Inspector CLI (`@modelcontextprotocol/inspector@2.20.0 --cli`):** **PASS** — `tools/list` exit `0` (exact 8 tools with JSON Schema Draft 2020-12 input/output schemas), `tools/call search_restaurants --tool-arg limit=2` exit `0` (returned safe redacted `R031`, `R001`).
- `npm run typecheck`: **PASS** (exit `0`)
- `npm run lint`: **PASS** (exit `0`)
- `npm run test`: **PASS (`5 / 5` files, `32 / 32` tests)**
- `npm run build`: **PASS** (`22` routes incl. `ƒ /mcp`, Turbopack)
- **Hermetic clean `next build`** (root `data/` and `.env.local` absent): **PASS** (exit `0`)

## Remaining Items (Before Submission)
- Add `GEMINI_API_KEY` to `.env.local` before Phase 4.
- Implement Phases 4–7 (Genie AI agent, full chat UI & SSE live tracking, M6 40-intent evaluations, optional bonus features, public GitHub repo push once restriction clears, Vercel deployment & live incognito verification before **27 Dec 2026, 11:59 PM IST**).
