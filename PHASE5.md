# Twiggy Genie • Phase 5 handoff

The Windows export based on 62890c7 was tested in a separate workspace. The original Git history and local credentials stayed on the laptop. No billing, hosted writes, schema changes, deployment or Phase 6 runs were performed.

## Try it

Run `npm run dev` in the configured project and open http://localhost:3000. Public routes include /, /login, /signup, /restaurants and /restaurants/R001. Signed-in routes include /chat, /cart, /checkout, /orders, /orders/[orderId], /profile and /settings. Use a real order ID for the tracking page. Deliveries are simulated.

## Evidence from this continuation

The production build ran at 127.0.0.1:3101 with the competition catalog, PostgreSQL via PGlite, the project migrations and local substitutes for Supabase Auth and PostgREST. This exercised the real Next.js routes, MCP transport and SQL functions. It cannot establish hosted RLS behavior. The fixtures are external test infrastructure, excluded from the app.

| Check | Result |
| --- | --- |
| Dataset | 15/15, 120 restaurants, 3,000 dishes |
| TypeScript, ESLint, production build | Passed |
| Vitest including mock AI cases | 64/64 in 10 files |
| Phase 2, orders, MCP | 24/24, 23/23, 44/44 |
| Phase 5, database comparison | 18/18, 14/14 |
| Live Gemini and hosted RLS | Not run here |

The sequential local suites ended with zero auth users and zero rows in all 15 non-catalog tables. Browser and chat audits used separate disposable in-memory databases. Hosted cleanup remains unverified. The Phase 5 verification script checks each recorded temporary ID and its test profile before cleanup, and reports failures. Only run live verification with permission to create and remove test accounts.

**Swap reliability.** The earlier agent reported one failure in two runs when repeated menu calls consumed the step limit. It reported five subsequent successes after routing lower-spice requests through one menu lookup. Our independent local chat request “Swap the paneer for something less spicy” changed two D0458 to two D0472 at spice 1. This path uses MCP without a model call. The helper checks identity and quantity. A wrong explicit ID now fails safely. Cross-restaurant swaps and merging existing lines still involve separate writes.

**Approval audit.** With real order previews and seeded prior chat traces, ₹2,000 placed once. At ₹2,058 skipping Step 1 failed, repeating Step 1 left zero orders, Step 2 created one order and replay was blocked. These targeted checks cover part of the earlier Phase 4 audit. The original scratch script and live model were unavailable. The natural-language follow-up after a swap, injection and ambiguous live responses still need independent live confirmation.

**Memory and tracking.** A ₹343 order learned D0001 once despite replay. The other account saw zero orders in its preferences. Cancellation removed the preference and reset cleared the hints. Prior orders are filtered by the reset time on recomputation. The HTTP stream rejected missing credentials and wrong owners, showed PLACED → ACCEPTED once and closed on cancellation.

**Browser.** Chromium visited 11 pages at widths 360, 390, 768, 1366 and 1440. No horizontal page overflow or console errors were recorded in the initial sweep. The cart discrepancy found in chat was fixed and that screen was retested at all five sizes. Mobile navigation, normal checkout, live SSE acceptance without a refresh, cancellation and two-button high-value checkout worked in the local fixture. Screenshots show test accounts. The initial home navigation took 1.41 s and the corrected chat took 0.93 s through network idle. These are single local observations, not laptop or deployment benchmarks.

**Remaining checks.** Recheck real signup/login, logout, profile edits, AI responses, recovery after network loss, hosted isolation and cleanup. No exhaustive link, image licensing or accessibility audit was performed. Competition scope includes commerce, eight MCP tools, chat, consent, traces, G2 and G3. M6 remains pending. No official score is claimed.

## Ten walkthrough questions

1. **What does Genie do?** It helps find meals, manage a cart and track simulated orders.
2. **Where do prices come from?** The backend reads catalog data and calculates totals in paise.
3. **What is MCP?** It is the protocol connecting chat to eight controlled commerce tools.
4. **What happens during a swap?** Genie finds the item, checks a milder safe option and verifies the updated cart.
5. **Can a restaurant tell the AI to order?** The server requires a saved preview and explicit user consent.
6. **Why two approvals?** Above ₹2,000 the user must confirm a second time. Exactly ₹2,000 uses one approval.
7. **How are duplicates prevented?** The database processes placement atomically and checks confirmation use.
8. **What is memory?** Past orders suggest preferences. The profile still controls allergies, diet and budget.
9. **What is SSE?** The server sends live status changes over an open HTTP connection.
10. **What still needs testing?** Live account isolation, Gemini behavior and the separate competition evaluation.
