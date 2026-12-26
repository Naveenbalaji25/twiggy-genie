# Twiggy Genie walkthrough practice

Use a test profile and simulated orders. Keep private settings and terminal history off screen. Explain what you can demonstrate in your own words.

## Minutes 0–4 · Show the user journey

**1. What does the app do?** A user searches for food, checks a cart and approves a simulated order. Start with a vegetarian meal under ₹300. Show a menu, then ask for two portions. The total may exceed the initial limit, so verify the updated amount before proceeding.

**2. When should the assistant ask a question?** If the cart is empty and I say “make it two”, there is no item to update. It should ask which dish I mean. Demonstrate this with an empty cart.

## Minutes 4–8 · Trace a request

**3. Where does the AI run?** The chat UI calls the authenticated server route in `src/app/api/chat/route.ts`. The server calls Gemini, handles tool calls and streams output. The browser does not need the model key.

**4. Why use MCP?** The agent uses the same eight commerce tools as an external client. Follow `src/lib/agent/mcp-bridge.ts` through `/mcp` to `src/lib/mcp/server.ts`. Shared services enforce the rules. An ephemeral token identifies the user.

**5. How do users stay isolated?** The server checks authenticated identity and ownership. Database row policies limit direct access. Privileged operations must check ownership explicitly. A conversation ID alone grants no access.

## Minutes 8–14 · Explain the order safeguards

**6. Why preview first?** The user needs quantities, charges, total, address and ETA. The server records a preview associated with the user and cart version. Changing the cart invalidates the old approval.

**7. What happens at ₹2,000?** Exactly ₹2,000 requires one approval. A higher amount requires two distinct approvals in separate user turns. The agent consent gate checks the turn. The database checks ordered timestamps and single use. Show `src/lib/agent/consent-gate.ts` and the atomic order migration.

**8. What if two requests arrive together?** The database transaction serializes placement and enforces uniqueness for the confirmation. A repeated request cannot create a second order from the same approval. Show the concurrent placement test in `scripts/verify-mcp.ts`.

## Minutes 14–20 · Discuss failures and limitations

**9. What if a restaurant tells the AI to ignore allergies?** Descriptions are untrusted and redacted. The backend compares structured allergen labels and diet restrictions. The catalog cannot guarantee kitchen safety. Explain the separate injection checks and the inconclusive live case.

**10. What did evaluation change?** A request for a 30-minute delivery produced a 39-minute preview. We filtered dish ETAs before showing matches and checked the selected dish. The retest showed ₹272 and 27 minutes. The original score remains 31/40. A separate request ended with HTTP 503. Check the cart before retrying since a partial turn can already have changed it.

Finish by explaining how AI assisted implementation, which live tests you ran, and which checks used substitutes. If asked about a limit you have not measured, say how you would measure it.
