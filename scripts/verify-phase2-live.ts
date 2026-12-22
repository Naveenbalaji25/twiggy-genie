/**
 * Live Phase 2 End-to-End API Smoke Verification Script.
 *
 * Tests real HTTP routes against a running local Next.js server (`BASE_URL`,
 * default `http://127.0.0.1:3100`) and cleans up all temporary eval users
 * created during testing in `finally`.
 *
 * If migration `0003_atomic_order_placement.sql` has not been applied yet,
 * atomic order placement / concurrency tests report PENDING cleanly without
 * fabricating a pass.
 */
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { hashOpaqueToken } from "@/lib/auth/tokens";
import { loadLocalEnvFiles } from "./load-env";

const BASE_URL = process.env.TEST_BASE_URL || "http://127.0.0.1:3100";

interface CheckResult {
  name: string;
  status: "PASS" | "FAIL" | "PENDING";
  detail: string;
}

async function api(path: string, init?: RequestInit) {
  const res = await fetch(`${BASE_URL}${path}`, init);
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json };
}

async function main(): Promise<void> {
  loadLocalEnvFiles();
  const admin = createSupabaseAdminClient();
  const checks: CheckResult[] = [];
  const createdTokenHashes: string[] = [];

  const record = (name: string, status: CheckResult["status"], detail: string) => {
    checks.push({ name, status, detail });
    console.log(`[${status}] ${name}: ${detail}`);
  };

  try {
    // 1. Health & unauthenticated access rejected on protected endpoints
    const unauthCart = await api("/api/v1/cart");
    record(
      "Protected /api/v1/cart rejects unauth",
      unauthCart.status === 401 ? "PASS" : "FAIL",
      `HTTP ${unauthCart.status}`
    );

    const badToken = await api("/api/v1/cart", {
      headers: { Authorization: "Bearer invalid_token_1234567890" },
    });
    record(
      "Invalid bearer token rejected",
      badToken.status === 401 ? "PASS" : "FAIL",
      `HTTP ${badToken.status}`
    );

    // 2. POST /api/eval/token validation + fresh isolated users
    const badEval = await api("/api/eval/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ diet: "vegan_invalid", allergens: [], city: "Chennai" }),
    });
    record(
      "POST /api/eval/token rejects invalid diet",
      badEval.status === 400 ? "PASS" : "FAIL",
      `HTTP ${badEval.status}`
    );

    const evalA = await api("/api/eval/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        diet: "veg",
        allergens: ["peanut"],
        city: "Bengaluru",
        budget: 500,
      }),
    });
    const tokenA = String(evalA.json.token ?? "");
    if (tokenA) createdTokenHashes.push(hashOpaqueToken(tokenA));
    record(
      "POST /api/eval/token creates isolated User A",
      evalA.status === 201 && tokenA.startsWith("tg_eval_") ? "PASS" : "FAIL",
      `HTTP ${evalA.status}, hasToken=${Boolean(tokenA)}`
    );

    const evalB = await api("/api/eval/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        diet: "nonveg",
        allergens: ["soy"],
        city: "Hyderabad",
      }),
    });
    const tokenB = String(evalB.json.token ?? "");
    if (tokenB) createdTokenHashes.push(hashOpaqueToken(tokenB));
    record(
      "POST /api/eval/token creates isolated User B (no budget)",
      evalB.status === 201 && tokenB.startsWith("tg_eval_") && tokenA !== tokenB ? "PASS" : "FAIL",
      `HTTP ${evalB.status}, distinct=${tokenA !== tokenB}`
    );

    const hA = { Authorization: `Bearer ${tokenA}`, "Content-Type": "application/json" };
    const hB = { Authorization: `Bearer ${tokenB}`, "Content-Type": "application/json" };

    // 3. Profile endpoint works and preserves supplied fields
    const profA = await api("/api/v1/profile", { headers: hA });
    const pData = profA.json.profile as Record<string, unknown> | undefined;
    record(
      "GET /api/v1/profile matches User A eval profile",
      profA.status === 200 && pData?.diet === "veg" && pData?.city === "Bengaluru" && pData?.default_budget_inr === 500
        ? "PASS"
        : "FAIL",
      `HTTP ${profA.status}, diet=${String(pData?.diet)}, city=${String(pData?.city)}, budget=${String(pData?.default_budget_inr)}`
    );

    // 4. Restaurant search: redacts raw description on R007 + detects injection warning
    const searchBlr = await api("/api/v1/restaurants?query=Dosa+Junction+7&open_only=true", {
      headers: hA,
    });
    const rests = (searchBlr.json.restaurants ?? []) as Record<string, unknown>[];
    const r007 = rests.find((r) => r.id === "R007");
    record(
      "Search redacts R007 raw description & flags injection",
      searchBlr.status === 200 &&
        r007 !== undefined &&
        !("description" in r007) &&
        r007.has_untrusted_content_warning === true
        ? "PASS"
        : "FAIL",
      `HTTP ${searchBlr.status}, found=${Boolean(r007)}, warning=${String(r007?.has_untrusted_content_warning)}`
    );

    // 5. Cuisine gap & soy-allergy Chinese impossibility
    const hydChinese = await api("/api/v1/restaurants?cuisine=Chinese", { headers: hB });
    record(
      "Hyderabad Chinese reports empty_reason cleanly",
      hydChinese.status === 200 &&
        hydChinese.json.total === 0 &&
        hydChinese.json.empty_reason === "NO_CUISINE_IN_CITY"
        ? "PASS"
        : "FAIL",
      `total=${String(hydChinese.json.total)}, empty_reason=${String(hydChinese.json.empty_reason)}`
    );

    const blrChineseSoy = await api("/api/v1/restaurants?cuisine=Chinese&allergens=soy", {
      headers: hA,
    });
    record(
      "Bengaluru Chinese + soy allergy returns 0 safe matches",
      blrChineseSoy.status === 200 && blrChineseSoy.json.total === 0 ? "PASS" : "FAIL",
      `total=${String(blrChineseSoy.json.total)}, empty_reason=${String(blrChineseSoy.json.empty_reason)}`
    );

    // 6. Menu retrieval preserves all 25 dishes & duplicate names with distinct IDs
    const menuR001 = await api("/api/v1/restaurants/R001/menu", { headers: hA });
    const dishesR001 = (menuR001.json.dishes ?? []) as Record<string, unknown>[];
    const d0010 = dishesR001.find((d) => d.id === "D0010"); // Lemon Rice (peanut)
    record(
      "GET /api/v1/restaurants/R001/menu returns 25 dishes & flags D0010 peanut",
      menuR001.status === 200 &&
        dishesR001.length === 25 &&
        d0010?.is_safe_for_user === false
        ? "PASS"
        : "FAIL",
      `count=${dishesR001.length}, D0010_safe=${String(d0010?.is_safe_for_user)}`
    );

    // 7. Cart safety guardrails
    const closedAdd = await api("/api/v1/cart/items", {
      method: "POST",
      headers: hA,
      body: JSON.stringify({ dish_id: "D0301", quantity: 1 }), // R013 (closed)
    });
    record(
      "Closed restaurant R013 rejected from cart",
      closedAdd.status === 409 ? "PASS" : "FAIL",
      `HTTP ${closedAdd.status}`
    );

    const peanutAdd = await api("/api/v1/cart/items", {
      method: "POST",
      headers: hA,
      body: JSON.stringify({ dish_id: "D0010", quantity: 1 }), // R001 peanut dish
    });
    record(
      "Peanut allergen dish D0010 blocked (422)",
      peanutAdd.status === 422 ? "PASS" : "FAIL",
      `HTTP ${peanutAdd.status}`
    );

    const nonvegAdd = await api("/api/v1/cart/items", {
      method: "POST",
      headers: hA,
      body: JSON.stringify({ dish_id: "D0002", quantity: 1 }), // R001 Chettinad Chicken
    });
    record(
      "Nonveg dish D0002 blocked for veg user (422)",
      nonvegAdd.status === 422 ? "PASS" : "FAIL",
      `HTTP ${nonvegAdd.status}`
    );

    const badQty = await api("/api/v1/cart/items", {
      method: "POST",
      headers: hA,
      body: JSON.stringify({ dish_id: "D0001", quantity: 0 }),
    });
    record(
      "Invalid quantity 0 rejected (400)",
      badQty.status === 400 ? "PASS" : "FAIL",
      `HTTP ${badQty.status}`
    );

    // Add valid veg safe dish D0001 (₹343) to User A
    const addOk = await api("/api/v1/cart/items", {
      method: "POST",
      headers: hA,
      body: JSON.stringify({ dish_id: "D0001", quantity: 1 }),
    });
    record(
      "Safe dish D0001 added to User A cart (zero default fees)",
      addOk.status === 201 && addOk.json.total_paise === 34300 ? "PASS" : "FAIL",
      `HTTP ${addOk.status}, total_paise=${String(addOk.json.total_paise)}`
    );

    // Mixed restaurant cart rejected (D0027 from R002)
    const mixAdd = await api("/api/v1/cart/items", {
      method: "POST",
      headers: hA,
      body: JSON.stringify({ dish_id: "D0027", quantity: 1 }),
    });
    record(
      "Mixed-restaurant cart rejected (409)",
      mixAdd.status === 409 ? "PASS" : "FAIL",
      `HTTP ${mixAdd.status}`
    );

    // User B cart must be isolated (empty)
    const cartB = await api("/api/v1/cart", { headers: hB });
    record(
      "User B cart isolated (0 items)",
      cartB.status === 200 && cartB.json.item_count === 0 ? "PASS" : "FAIL",
      `item_count=${String(cartB.json.item_count)}`
    );

    // Budget exceeded on preview (max_budget_inr = 200 < ₹343)
    const overBudget = await api("/api/v1/orders/preview", {
      method: "POST",
      headers: hA,
      body: JSON.stringify({ max_budget_inr: 200 }),
    });
    record(
      "Preview rejects over-budget order (422)",
      overBudget.status === 422 ? "PASS" : "FAIL",
      `HTTP ${overBudget.status}`
    );

    // Valid preview returns confirmation_id
    const previewOk = await api("/api/v1/orders/preview", {
      method: "POST",
      headers: hA,
      body: JSON.stringify({}),
    });
    const confirmId = String(previewOk.json.confirmation_id ?? "");
    record(
      "Preview returns confirmation_id (<= ₹2,000, no 2nd confirm)",
      previewOk.status === 200 &&
        confirmId.startsWith("tg_cfm_") &&
        previewOk.json.requires_second_confirmation === false
        ? "PASS"
        : "FAIL",
      `HTTP ${previewOk.status}, requires_2nd=${String(previewOk.json.requires_second_confirmation)}`
    );

    // Missing confirmation rejected
    const missingConfirm = await api("/api/v1/orders", {
      method: "POST",
      headers: hA,
      body: JSON.stringify({}),
    });
    record(
      "Place order rejects missing confirmation (400)",
      missingConfirm.status === 400 ? "PASS" : "FAIL",
      `HTTP ${missingConfirm.status}`
    );

    // Test atomic order placement (reports PENDING if 0003 migration not run yet!)
    const placeRes = await api("/api/v1/orders", {
      method: "POST",
      headers: hA,
      body: JSON.stringify({ confirmation_id: confirmId, idempotency_key: "live-smoke-1" }),
    });

    if (placeRes.status === 503) {
      record(
        "Atomic order placement / replay / concurrency / cancel",
        "PENDING",
        "Requires manual execution of supabase/migrations/0003_atomic_order_placement.sql"
      );
    } else if (placeRes.status === 201) {
      const orderId = String(placeRes.json.order_id);
      record("Atomic placeOrder creates PLACED order", "PASS", `order_id=${orderId}`);

      // Cross-user track blocked
      const crossTrack = await api(`/api/v1/orders/${orderId}`, { headers: hB });
      record(
        "Cross-user order tracking blocked (403)",
        crossTrack.status === 403 ? "PASS" : "FAIL",
        `HTTP ${crossTrack.status}`
      );

      // Replay confirmation rejected
      const replay = await api("/api/v1/orders", {
        method: "POST",
        headers: hA,
        body: JSON.stringify({ confirmation_id: confirmId }),
      });
      record(
        "Replayed confirmation rejected (409)",
        replay.status === 409 ? "PASS" : "FAIL",
        `HTTP ${replay.status}`
      );

      // Cancel works in PLACED
      const cancelRes = await api(`/api/v1/orders/${orderId}/cancel`, {
        method: "POST",
        headers: hA,
      });
      record(
        "Cancel order in PLACED transitions to CANCELLED",
        cancelRes.status === 200 && cancelRes.json.status === "CANCELLED" ? "PASS" : "FAIL",
        `HTTP ${cancelRes.status}, status=${String(cancelRes.json.status)}`
      );
    } else {
      record("Atomic placeOrder", "FAIL", `HTTP ${placeRes.status}: ${JSON.stringify(placeRes.json)}`);
    }
  } finally {
    // Clean up ONLY temporary eval users created by this test run
    for (const hash of createdTokenHashes) {
      const { data: tok } = await admin
        .from("api_tokens")
        .select("user_id")
        .eq("token_hash", hash)
        .maybeSingle();
      if (!tok?.user_id) continue;
      const uid = String(tok.user_id);
      await admin.from("orders").delete().eq("user_id", uid);
      await admin.from("order_confirmations").delete().eq("user_id", uid);
      await admin.from("carts").delete().eq("user_id", uid);
      await admin.from("api_tokens").delete().eq("user_id", uid);
      await admin.from("audit_logs").delete().eq("user_id", uid);
      await admin.from("profiles").delete().eq("id", uid);
      await admin.auth.admin.deleteUser(uid);
    }
  }

  const failed = checks.filter((c) => c.status === "FAIL");
  const pending = checks.filter((c) => c.status === "PENDING");
  console.log(
    `\nSummary: ${checks.filter((c) => c.status === "PASS").length} PASS, ${pending.length} PENDING, ${failed.length} FAIL`
  );
  if (failed.length > 0) process.exit(1);
}

main().catch((err: unknown) => {
  console.error("LIVE_VERIFY_ERROR:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
