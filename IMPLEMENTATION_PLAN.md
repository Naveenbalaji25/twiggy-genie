# Twiggy Genie — Implementation Plan & Requirement Traceability Matrix

> **Event:** India AI Open 2026 — Round 2, AI Engineer (Build) · Solo
> **Deadline:** 27 December 2026, 11:59 PM IST (live URL kept up until **31 January 2027**)
> **Evaluation:** 50% working project · 50% 20-minute AI code walkthrough (understand every line!)
> **Scoring:** Core **100 pts** + Bonus up to **30 pts** = **130 pts max** (individual bonus weights are **not specified** by the portal and are intentionally left unspecified here).
> **Current Status:** Phases 0, 1, and 2 implemented locally & live-verified (`0003_atomic_order_placement.sql` awaiting manual SQL Editor execution).

---

## 1. Authoritative Requirement Traceability Matrix

| ID | Category | Official Requirement | Official Pts | Planned Implementation | Verification / Proof | Phase |
| --- | --- | --- | :---: | --- | --- | :---: |
| **M1** | Mandatory | **Authentication & Profile** — Signup/login; profile with address (incl. coords), diet (`veg`, `jain`, `eggetarian`, `nonveg`), allergens, default budget; every cart & order belongs to exactly one user. | **10** *(Auth & data model)* | Supabase Auth + `profiles` table + RLS (`SELECT` own row, server-only writes) + `cart`/`order` single-user FK ownership. | Unit/RLS tests + incognito signup/login flow + `verify-db.ts`. | **P0–P1** (schema), **P2/P5** (API/UI) |
| **M2** | Mandatory | **Commerce API** — Restaurant search (`cuisine`, `vegetarian`, `price`, `rating`, `ETA`), menu retrieval, cart management, ETA = prep + distance travel, block closed restaurants, lifecycle `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`. | **15** | `/api/v1/*` routes + deterministic `hours.ts`, `pricing.ts`, `safety.ts`, `lifecycle.ts` + `order_status_events`. | Vitest tests + `R001`/`D0001` checks + closed restaurant `R013` returns `409`. | **P1** (schema), **P2** (API) |
| **M3** | Mandatory | **MCP Server** — Official MCP TypeScript SDK, Streamable HTTP at **`/mcp`**, `Authorization: Bearer <token>`, exact 8 tools (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`), typed input/output schemas, `preview_order` returns confirmation ID, `place_order` requires valid unexpired confirmation ID belonging to auth user & current cart, plus **`POST /api/eval/token`**. Works with MCP Inspector / Cursor / Claude Desktop. | **20** | `src/app/mcp/route.ts` + `src/lib/mcp/server.ts` + `api_tokens` table (SHA-256) + `src/app/api/eval/token/route.ts` creating fresh isolated eval user + Bearer token. | MCP Inspector test + automated `/mcp` client test + `POST /api/eval/token` smoke test + 15 hidden-test simulation. | **P1** (schema), **P3** (server) |
| **M4** | Mandatory | **Genie AI Agent** — Natural-language ordering using same MCP tools; multi-turn; `"make it two"`; `"swap the paneer for something less spicy"`; ask **one** clarifying question when ambiguous; always show cart preview; wait for explicit confirmation before ordering. | **20** | `POST /api/chat` with Vercel AI SDK + `@ai-sdk/google` calling shared MCP tools + `conversations` / `conversation_messages` persistence. | Manual & automated multi-turn tests (`#1`–`#13` + `"make it two"` + `"swap the paneer..."`). | **P4** (agent), **P5** (UI) |
| **M5** | Mandatory | **Guardrails** — Backend-enforced: never add allergen, never violate diet, ask again when total `> ₹2,000`, respect user budgets, ignore malicious instructions in restaurant data, reject invalid/expired/reused/cross-user/outdated confirmations, revalidate on cart mutation, preview, and placement. | **15** | `safety.ts` + `confirmation.ts` + DB trigger incrementing `carts.version` + `UNIQUE(confirmation_id)` on `orders` + `sanitizer.ts` + `audit_logs`. | Adversarial tests covering all 8 injected restaurants (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`), closed restaurants, and confirmation replay/expiry/cross-user/outdated attacks. | **P1** (constraints), **P2–P4** |
| **M6** | Mandatory | **Evaluations** — Run ≥25 provided intents end-to-end (target **all 40**). Report actual task success rate, constraint violations, avg tool calls, latency, cost honestly in `README.md`. | **10** | `scripts/eval.ts` running all 40 intents through real `/api/eval/token` + agent + `/mcp` (zero hardcoded answers). | Committed `eval-results.json` + honest metrics table in `README.md` + 1 genuine failure & fix for walkthrough! | **P6** |
| **ENG** | Core | **Engineering** — Clean TypeScript strict architecture, Zod schemas, RLS, no secrets, genuine Git commits, tests, deployed incognito-accessible app, complete `README.md`, `ARCHITECTURE.md`, 3-line description ≤600 chars, AI usage log. | **10** | Clean modular layout, Vitest suite, ESLint, `.env.example`, `AI_USAGE_LOG.md`, `DEVELOPMENT_STATUS.md`, Vercel deploy. | `npm run typecheck`, `npm run lint`, `npm run test`, `npm run build`, secret scan. | **P0–P7** |
| **G1** | Good-to-Have | Streaming replies with readable tool-call traces. | *(Part of quality)* | Vercel AI SDK `toUIMessageStreamResponse()` + UI tool-trace accordion rendering `message.parts`. | Live UI demo. | **P4–P5** |
| **G2** | Good-to-Have | Preference memory from past orders. | *(Part of quality)* | `user_preferences` table updated on completed orders; surfaces soft ranking boosts (never overrides hard allergies/diet!). | Repeat-order test. | **P4–P5** |
| **G3** | Good-to-Have | Live order tracking pushed into chat using SSE or WebSockets. | *(Part of quality)* | `order_status_events` table + SSE route pushing simulated lifecycle transitions into chat UI. | Live status update demo. | **P5** |
| **B-1** | Bonus | Voice ordering with speech input and output. | *Unspecified (pool: up to 30)* | Web Speech API (`SpeechRecognition` + `speechSynthesis`) with graceful browser fallback. | Browser test. | **P7 (opt)** |
| **B-2** | Bonus | Hinglish support. | *Unspecified (pool: up to 30)* | Prompt instructions + eval cases in Romanized Hindi-English (*"spicy veg khana under 300 bina peanuts"*). | Hinglish eval test. | **P4/P6** |
| **B-3** | Bonus | Group ordering through shared links. | *Unspecified (pool: up to 30)* | `group_orders` / `group_order_members` / `group_order_items` tables + shareable token route combining per-member allergen checks. | Shared-link incognito test. | **P7 (opt)** |
| **B-4** | Bonus | Time-of-day or weather-based recommendations. | *Unspecified (pool: up to 30)* | Open-hours aware meal-period ranking (`10:00-23:00` vs `18:00-02:00` breakfast/lunch/dinner/late-night) + optional Open-Meteo free weather hook. | Unit + UI test. | **P5/P7 (opt)** |
| **TOTAL** | — | **Core: 100 · Bonus: up to 30 · Maximum: 130** | **130** | — | — | — |

---

## 2. Official Submission Checklist

- [ ] Public GitHub repository **created after 21 December 2026, 12:00 AM IST**
- [ ] Genuine incremental commits throughout development (never fabricated or backdated)
- [ ] Zero secrets in repository or Git history
- [ ] Live deployed URL working in **incognito** (keep running until **31 January 2027**)
- [ ] `README.md`: setup, env vars, test login instructions, feature status, honest M6 evaluation results, AI usage log link/summary
- [ ] `ARCHITECTURE.md`: diagram, data model, trade-offs
- [ ] Three-line project description **within 600 characters**
- [ ] Walkthrough prep covering:
  1. Why confirmation IDs are enforced in code (and how `cart_version` + `UNIQUE(confirmation_id)` + `> ₹2,000` work)
  2. How the agent decides whether to ask one clarifying question or act
  3. One genuine evaluation failure encountered during M6 and how it was fixed

---

## 3. Phased Execution Roadmap

### Phase 0 — Project Initialization *(Current)*
- Preserve `DATASET_ANALYSIS.md`, update `ARCHITECTURE.md` & `IMPLEMENTATION_PLAN.md` with official specs.
- Scaffold Next.js App Router + TypeScript strict + Tailwind CSS + ESLint + path aliases + Vitest + Zod env validation.
- Copy untouched dataset snapshot into `data/twiggy_genie_v1/` (original `Downloads` folder never modified; `DATASET_DIR` configurable).
- Create `.gitignore`, `.env.example`, `README.md`, `AI_USAGE_LOG.md`, `DEVELOPMENT_STATUS.md`, minimal health/status landing page, and initialize local Git (no remote push).
- **Exit gate:** `typecheck`, `lint`, `test`, `build`, and local startup all pass.

### Phase 1 — Database Foundation *(Current)*
- `supabase/migrations/0001_core_schema.sql`: `profiles`, `restaurants`, `dishes`, `carts`, `cart_items`, `order_confirmations`, `orders`, `order_items`, `order_status_events` + `carts.version` trigger + RLS policies + client-write revocations.
- `supabase/migrations/0002_extended_schema.sql`: `api_tokens`, `conversations`, `conversation_messages`, `user_preferences`, `group_orders*`, `audit_logs` + RLS.
- `scripts/verify-dataset.ts`: checks 120 restaurants, 3,000 dishes, 25/restaurant, 6 cities, exact IDs, FKs, 0 orphans, types, allergen arrays, `spice_level` `0..5`, duplicate IDs, and JSON/CSV parity.
- `scripts/seed.ts`: idempotent upsert seeding using integer paise (`price * 100`), preserving exact IDs, duplicates, and raw untrusted `description` (plus injection-signal flag).
- `scripts/verify-db.ts`: checks live seeded Supabase DB (counts, `R001`, `D0001`, closed count, overnight count, flagged descriptions, zero orphans). Clearly skips/reports pending if credentials aren't configured yet.
- **Exit gate:** Dataset verifier & unit tests pass 100%; SQL migrations ready for Supabase push; cloud seed clearly marked pending until credentials are supplied.

### Phase 2 — Auth, Domain Engine & Commerce REST API (`M1`, `M2`, `M5`)
- Supabase Auth SSR signup/login + protected `/api/v1/profile` (validates city, coords, diet, allergens, budget).
- `src/lib/domain/`: `hours.ts`, `pricing.ts`, `safety.ts`, `sanitizer.ts`, `confirmation.ts`, `lifecycle.ts`.
- `/api/v1/*` REST endpoints: search restaurants, get menu, manage cart, preview order, place order, track order, advance simulated status, cancel order.
- Comprehensive Vitest suite covering all dataset edge cases.

### Phase 3 — Official MCP Server (`/mcp`) & `/api/eval/token` (`M3`, `M5`)
- Implement exact 8 tools using `@modelcontextprotocol/sdk` Streamable HTTP at `/mcp`.
- Implement `Authorization: Bearer <token>` middleware backed by SHA-256 hashed `api_tokens`.
- Implement `POST /api/eval/token` creating isolated eval user + Bearer token.
- Test with real MCP client (MCP Inspector) and write automated hidden-test simulation (15 adversarial cases).

### Phase 4 — Genie AI Agent (`M4`, `G1`, `G2`, Hinglish)
- Build `POST /api/chat` with Vercel AI SDK (`ToolLoopAgent`/`streamText` — verify exact installed docs in `node_modules/ai/docs/`!) + `@ai-sdk/google` using the exact same 8 MCP tool handlers.
- Handle multi-turn references (`"make it two"`, `"swap the paneer for something less spicy"`), single clarifying question rule, cart preview rule, Hinglish support, and `user_preferences` soft ranking.

### Phase 5 — Frontend UI, Streaming Traces & Live Tracking (`M1`, `M4`, `G1`, `G3`, Bonus)
- Install/wire shadcn/ui components.
- Auth screens, Profile editor (diet/allergens/address/budget), Chat workspace with streaming tool-call traces, rich dish/cart cards, two-step confirmation modal (`> ₹2,000` second warning banner), SSE order tracking inside chat.

### Phase 6 — Full 40-Intent Evaluation Harness (`M6`)
- `scripts/eval.ts` calling `POST /api/eval/token` + Genie agent end-to-end across all 40 intents in `intents.json` (with Gemini free-tier pacing & retry).
- Measure real task success rate, constraint violations, avg tool calls, latency, and estimated token cost.
- Document genuine failure(s) encountered, fix root cause, re-run, and publish honest results in `README.md`.

### Phase 7 — Optional Bonus, Deployment & Walkthrough Prep
- Add voice ordering & shared group-order links & time/weather recs (prioritizing core perfection first!).
- Deploy to Vercel + verify Supabase stays active through **31 January 2027**.
- Test live incognito URL + external MCP client against production `/mcp`.
- Finalize `README.md`, `AI_USAGE_LOG.md`, 3-line description (≤600 chars), and 20-min walkthrough rehearsal notes.
