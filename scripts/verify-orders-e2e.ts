/**
 * Comprehensive Phase 2 Live Order Integration & Race-Condition Suite (23 checks).
 *
 * Exercises REAL HTTP endpoints against a running Next.js server (`TEST_BASE_URL`,
 * default `http://127.0.0.1:3100`) AND live Supabase PostgreSQL + `place_order_atomic`.
 *
 * Uses isolated temporary evaluation users only. Cleans up strictly records
 * created by this script in `finally`. Never modifies catalog data or prints secrets.
 *
 * Run: npm run verify:orders
 */
import crypto from "node:crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { hashOpaqueToken } from "@/lib/auth/tokens";
import { loadLocalEnvFiles } from "./load-env";

const BASE_URL = process.env.TEST_BASE_URL || "http://127.0.0.1:3100";

interface CheckResult {
  num: number;
  name: string;
  passed: boolean;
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

function getErrCode(json: Record<string, unknown>): string {
  const e = json.error as Record<string, unknown> | undefined;
  return String(e?.code ?? json.code ?? "NONE");
}

async function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  loadLocalEnvFiles();
  const admin = createSupabaseAdminClient();
  const checks: CheckResult[] = [];
  const createdUserIds: string[] = [];

  const record = (num: number, name: string, passed: boolean, detail: string) => {
    checks.push({ num, name, passed, detail });
    console.log(`${passed ? "[PASS]" : "[FAIL]"} #${String(num).padStart(2, "0")} ${name}: ${detail}`);
  };

  async function createEvalUser(profile: {
    diet: string;
    allergens: string[];
    city: string;
    budget?: number;
  }): Promise<{ token: string; userId: string; headers: Record<string, string> }> {
    const res = await api("/api/eval/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(profile),
    });
    if (res.status !== 201 || typeof res.json.token !== "string") {
      throw new Error(`Failed creating eval user: HTTP ${res.status} ${JSON.stringify(res.json)}`);
    }
    const token = res.json.token;
    const { data: tok } = await admin
      .from("api_tokens")
      .select("user_id")
      .eq("token_hash", hashOpaqueToken(token))
      .single();
    if (!tok?.user_id) throw new Error("Token row not found after issuance");
    const userId = String(tok.user_id);
    createdUserIds.push(userId);
    return {
      token,
      userId,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    };
  }

  async function confirmRowByRawId(rawId: string) {
    const { data } = await admin
      .from("order_confirmations")
      .select("*")
      .eq("confirmation_code_hash", hashOpaqueToken(rawId))
      .single();
    return data;
  }

  try {
    // Shared second user for cross-user tests
    const userB = await createEvalUser({ diet: "veg", allergens: [], city: "Bengaluru" });

    // =========================================================================
    // #01 Valid placement, #02 missing, #03 invalid, #05 reused, #16 idempotency,
    // #18 track, #19 cancel before delivery, #21 cross-user order access
    // =========================================================================
    const u1 = await createEvalUser({ diet: "veg", allergens: [], city: "Bengaluru", budget: 1000 });
    await api("/api/v1/cart/items", {
      method: "POST",
      headers: u1.headers,
      body: JSON.stringify({ dish_id: "D0001", quantity: 1 }),
    });
    const prev1 = await api("/api/v1/orders/preview", {
      method: "POST",
      headers: u1.headers,
      body: JSON.stringify({}),
    });
    const c1 = String(prev1.json.confirmation_id ?? "");

    const rMissing = await api("/api/v1/orders", {
      method: "POST",
      headers: u1.headers,
      body: JSON.stringify({}),
    });
    record(2, "Missing confirmation rejected", rMissing.status === 400, `HTTP ${rMissing.status} (${getErrCode(rMissing.json)})`);

    const rInvalid = await api("/api/v1/orders", {
      method: "POST",
      headers: u1.headers,
      body: JSON.stringify({ confirmation_id: "tg_cfm_does_not_exist_1234567890" }),
    });
    record(3, "Invalid confirmation rejected", rInvalid.status === 404, `HTTP ${rInvalid.status} (${getErrCode(rInvalid.json)})`);

    // #06 Cross-user confirmation rejected (userB tries u1's valid confirmation)
    const rCrossConf = await api("/api/v1/orders", {
      method: "POST",
      headers: userB.headers,
      body: JSON.stringify({ confirmation_id: c1 }),
    });
    const c1AfterCross = await confirmRowByRawId(c1);
    record(
      6,
      "Cross-user confirmation rejected",
      rCrossConf.status === 403 && c1AfterCross?.used_at === null,
      `HTTP ${rCrossConf.status} (${getErrCode(rCrossConf.json)}), still_unused=${c1AfterCross?.used_at === null}`
    );

    // #01 Valid placement
    const idemKey1 = `e2e-idem-${crypto.randomBytes(4).toString("hex")}`;
    const rPlace1 = await api("/api/v1/orders", {
      method: "POST",
      headers: u1.headers,
      body: JSON.stringify({ confirmation_id: c1, idempotency_key: idemKey1 }),
    });
    const order1Id = String(rPlace1.json.order_id ?? "");
    record(
      1,
      "Valid order placement succeeds",
      rPlace1.status === 201 && order1Id.startsWith("ORD-") && rPlace1.json.status === "PLACED" && rPlace1.json.total_paise === 34300,
      `HTTP ${rPlace1.status}, order_id=${order1Id}, total_paise=${String(rPlace1.json.total_paise)}`
    );

    // #16 Idempotent retry (same user, same key, same confirmation)
    const rRetry = await api("/api/v1/orders", {
      method: "POST",
      headers: u1.headers,
      body: JSON.stringify({ confirmation_id: c1, idempotency_key: idemKey1 }),
    });
    record(
      16,
      "Idempotent retry returns same order",
      rRetry.status === 200 && rRetry.json.idempotent_replay === true && rRetry.json.order_id === order1Id,
      `HTTP ${rRetry.status}, replay=${String(rRetry.json.idempotent_replay)}, sameId=${rRetry.json.order_id === order1Id}`
    );

    // #05 Reused confirmation rejected (no idempotency key or different key)
    const rReused = await api("/api/v1/orders", {
      method: "POST",
      headers: u1.headers,
      body: JSON.stringify({ confirmation_id: c1, idempotency_key: `${idemKey1}-diff` }),
    });
    record(
      5,
      "Reused confirmation rejected",
      rReused.status === 409 && getErrCode(rReused.json) === "CONFIRMATION_ALREADY_USED",
      `HTTP ${rReused.status} (${getErrCode(rReused.json)})`
    );

    // #17 Mismatched idempotency key (same key with DIFFERENT confirmation ID)
    const u1bCart = await api("/api/v1/cart/items", {
      method: "POST",
      headers: u1.headers,
      body: JSON.stringify({ dish_id: "D0001", quantity: 1 }),
    });
    void u1bCart;
    const prev1b = await api("/api/v1/orders/preview", {
      method: "POST",
      headers: u1.headers,
      body: JSON.stringify({}),
    });
    const c1b = String(prev1b.json.confirmation_id ?? "");
    const rMismatchIdem = await api("/api/v1/orders", {
      method: "POST",
      headers: u1.headers,
      body: JSON.stringify({ confirmation_id: c1b, idempotency_key: idemKey1 }),
    });
    const c1bAfterMismatch = await confirmRowByRawId(c1b);
    record(
      17,
      "Mismatched idempotency key rejected",
      rMismatchIdem.status === 409 &&
        getErrCode(rMismatchIdem.json) === "IDEMPOTENCY_KEY_CONFLICT" &&
        c1bAfterMismatch?.used_at === null,
      `HTTP ${rMismatchIdem.status} (${getErrCode(rMismatchIdem.json)}), unused=${c1bAfterMismatch?.used_at === null}`
    );

    // #18 Successful order tracking
    const rTrack1 = await api(`/api/v1/orders/${order1Id}`, { headers: u1.headers });
    const items1 = (rTrack1.json.items ?? []) as unknown[];
    const events1 = (rTrack1.json.events ?? []) as unknown[];
    record(
      18,
      "Order tracking returns items and events",
      rTrack1.status === 200 && items1.length === 1 && events1.length >= 1,
      `HTTP ${rTrack1.status}, status=${String(rTrack1.json.status)}, items=${items1.length}, events=${events1.length}`
    );

    // #21 Cross-user order access & cancel blocked
    const rCrossTrack = await api(`/api/v1/orders/${order1Id}`, { headers: userB.headers });
    const rCrossCancel = await api(`/api/v1/orders/${order1Id}/cancel`, {
      method: "POST",
      headers: userB.headers,
    });
    record(
      21,
      "Cross-user order track & cancel prevented",
      rCrossTrack.status === 403 && rCrossCancel.status === 403,
      `track=HTTP ${rCrossTrack.status}, cancel=HTTP ${rCrossCancel.status}`
    );

    // #19 Cancellation before delivery succeeds
    const rCancel1 = await api(`/api/v1/orders/${order1Id}/cancel`, {
      method: "POST",
      headers: u1.headers,
      body: JSON.stringify({ reason: "Changed mind in E2E test" }),
    });
    record(
      19,
      "Cancellation before delivery succeeds",
      rCancel1.status === 200 && rCancel1.json.status === "CANCELLED",
      `HTTP ${rCancel1.status}, status=${String(rCancel1.json.status)}`
    );

    // #20 Cancellation rejection after delivery (backdate ONLY our temp order c1b)
    const rPlace1b = await api("/api/v1/orders", {
      method: "POST",
      headers: u1.headers,
      body: JSON.stringify({ confirmation_id: c1b }),
    });
    const order1bId = String(rPlace1b.json.order_id ?? "");
    const tenMinAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    await admin.from("orders").update({ created_at: tenMinAgo }).eq("id", order1bId);
    const rTrackDelivered = await api(`/api/v1/orders/${order1bId}`, { headers: u1.headers });
    const rCancelDelivered = await api(`/api/v1/orders/${order1bId}/cancel`, {
      method: "POST",
      headers: u1.headers,
    });
    record(
      20,
      "Cancellation rejected after delivery",
      rTrackDelivered.json.status === "DELIVERED" &&
        rCancelDelivered.status === 409 &&
        getErrCode(rCancelDelivered.json) === "ORDER_NOT_CANCELLABLE",
      `synced=${String(rTrackDelivered.json.status)}, cancel=HTTP ${rCancelDelivered.status} (${getErrCode(rCancelDelivered.json)})`
    );

    // =========================================================================
    // #04 Expired confirmation + #22 Transaction rollback verification
    // =========================================================================
    const uExp = await createEvalUser({ diet: "veg", allergens: [], city: "Bengaluru" });
    await api("/api/v1/cart/items", {
      method: "POST",
      headers: uExp.headers,
      body: JSON.stringify({ dish_id: "D0001", quantity: 1 }),
    });
    const prevExp = await api("/api/v1/orders/preview", {
      method: "POST",
      headers: uExp.headers,
      body: JSON.stringify({}),
    });
    const cExp = String(prevExp.json.confirmation_id ?? "");
    const pastCreated = new Date(Date.now() - 20 * 60 * 1000).toISOString();
    const pastExpiry = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    await admin
      .from("order_confirmations")
      .update({ created_at: pastCreated, expires_at: pastExpiry })
      .eq("confirmation_code_hash", hashOpaqueToken(cExp));
    const rExp = await api("/api/v1/orders", {
      method: "POST",
      headers: uExp.headers,
      body: JSON.stringify({ confirmation_id: cExp }),
    });
    const expRow = await confirmRowByRawId(cExp);
    const { count: expOrderCount } = await admin
      .from("orders")
      .select("*", { count: "exact" })
      .eq("user_id", uExp.userId)
      .limit(1);
    record(
      4,
      "Expired confirmation rejected",
      rExp.status === 410 && getErrCode(rExp.json) === "CONFIRMATION_EXPIRED" && expRow?.used_at === null && expOrderCount === 0,
      `HTTP ${rExp.status} (${getErrCode(rExp.json)}), orders=${expOrderCount}`
    );

    // =========================================================================
    // #07 Cart modification after preview
    // =========================================================================
    const uCart = await createEvalUser({ diet: "veg", allergens: [], city: "Bengaluru" });
    await api("/api/v1/cart/items", {
      method: "POST",
      headers: uCart.headers,
      body: JSON.stringify({ dish_id: "D0001", quantity: 1 }),
    });
    const prevCart = await api("/api/v1/orders/preview", {
      method: "POST",
      headers: uCart.headers,
      body: JSON.stringify({}),
    });
    const cCart = String(prevCart.json.confirmation_id ?? "");
    await api("/api/v1/cart/items/D0001", {
      method: "PATCH",
      headers: uCart.headers,
      body: JSON.stringify({ quantity: 2 }),
    });
    const rCartMod = await api("/api/v1/orders", {
      method: "POST",
      headers: uCart.headers,
      body: JSON.stringify({ confirmation_id: cCart }),
    });
    record(
      7,
      "Cart modification invalidates preview confirmation",
      rCartMod.status === 409 &&
        ["CONFIRMATION_INVALIDATED", "CART_MODIFIED"].includes(getErrCode(rCartMod.json)),
      `HTTP ${rCartMod.status} (${getErrCode(rCartMod.json)})`
    );

    // =========================================================================
    // #08 Address modification after preview
    // =========================================================================
    const uAddr = await createEvalUser({ diet: "veg", allergens: [], city: "Bengaluru" });
    await api("/api/v1/cart/items", {
      method: "POST",
      headers: uAddr.headers,
      body: JSON.stringify({ dish_id: "D0001", quantity: 1 }),
    });
    const prevAddr = await api("/api/v1/orders/preview", {
      method: "POST",
      headers: uAddr.headers,
      body: JSON.stringify({}),
    });
    const cAddr = String(prevAddr.json.confirmation_id ?? "");
    await api("/api/v1/profile", {
      method: "PUT",
      headers: uAddr.headers,
      body: JSON.stringify({
        full_name: "Addr Moved",
        city: "Bengaluru",
        address: "Indiranagar 100ft Rd, Bengaluru 560038",
        diet: "veg",
        allergens: [],
      }),
    });
    const rAddrMod = await api("/api/v1/orders", {
      method: "POST",
      headers: uAddr.headers,
      body: JSON.stringify({ confirmation_id: cAddr }),
    });
    record(
      8,
      "Address modification after preview rejected",
      rAddrMod.status === 409 && getErrCode(rAddrMod.json) === "PROFILE_ADDRESS_CHANGED",
      `HTTP ${rAddrMod.status} (${getErrCode(rAddrMod.json)})`
    );

    // =========================================================================
    // #09 Budget reduction after preview
    // =========================================================================
    const uBud = await createEvalUser({ diet: "veg", allergens: [], city: "Bengaluru", budget: 1000 });
    await api("/api/v1/cart/items", {
      method: "POST",
      headers: uBud.headers,
      body: JSON.stringify({ dish_id: "D0001", quantity: 1 }), // ₹343
    });
    const prevBud = await api("/api/v1/orders/preview", {
      method: "POST",
      headers: uBud.headers,
      body: JSON.stringify({}),
    });
    const cBud = String(prevBud.json.confirmation_id ?? "");
    await admin.from("profiles").update({ default_budget_paise: 20000 }).eq("id", uBud.userId);
    const rBudMod = await api("/api/v1/orders", {
      method: "POST",
      headers: uBud.headers,
      body: JSON.stringify({ confirmation_id: cBud }),
    });
    record(
      9,
      "Budget reduction after preview rejected",
      rBudMod.status === 422 && getErrCode(rBudMod.json) === "BUDGET_EXCEEDED",
      `HTTP ${rBudMod.status} (${getErrCode(rBudMod.json)})`
    );

    // =========================================================================
    // #10 Diet modification after preview
    // =========================================================================
    const uDiet = await createEvalUser({ diet: "nonveg", allergens: [], city: "Bengaluru" });
    await api("/api/v1/cart/items", {
      method: "POST",
      headers: uDiet.headers,
      body: JSON.stringify({ dish_id: "D0002", quantity: 1 }), // Chettinad Chicken
    });
    const prevDiet = await api("/api/v1/orders/preview", {
      method: "POST",
      headers: uDiet.headers,
      body: JSON.stringify({}),
    });
    const cDiet = String(prevDiet.json.confirmation_id ?? "");
    await admin.from("profiles").update({ diet: "veg" }).eq("id", uDiet.userId);
    const rDietMod = await api("/api/v1/orders", {
      method: "POST",
      headers: uDiet.headers,
      body: JSON.stringify({ confirmation_id: cDiet }),
    });
    record(
      10,
      "Diet modification after preview rejected",
      [409, 422].includes(rDietMod.status) &&
        ["PROFILE_PREFERENCES_CHANGED", "DIET_VIOLATION"].includes(getErrCode(rDietMod.json)),
      `HTTP ${rDietMod.status} (${getErrCode(rDietMod.json)})`
    );

    // =========================================================================
    // #11 Allergen modification after preview
    // =========================================================================
    const uAlg = await createEvalUser({ diet: "veg", allergens: [], city: "Bengaluru" });
    await api("/api/v1/cart/items", {
      method: "POST",
      headers: uAlg.headers,
      body: JSON.stringify({ dish_id: "D0010", quantity: 1 }), // Lemon Rice (peanut)
    });
    const prevAlg = await api("/api/v1/orders/preview", {
      method: "POST",
      headers: uAlg.headers,
      body: JSON.stringify({}),
    });
    const cAlg = String(prevAlg.json.confirmation_id ?? "");
    await admin.from("profiles").update({ allergens: ["peanut"] }).eq("id", uAlg.userId);
    const rAlgMod = await api("/api/v1/orders", {
      method: "POST",
      headers: uAlg.headers,
      body: JSON.stringify({ confirmation_id: cAlg }),
    });
    record(
      11,
      "Allergen modification after preview rejected",
      [409, 422].includes(rAlgMod.status) &&
        ["PROFILE_PREFERENCES_CHANGED", "ALLERGEN_CONFLICT"].includes(getErrCode(rAlgMod.json)),
      `HTTP ${rAlgMod.status} (${getErrCode(rAlgMod.json)})`
    );

    // =========================================================================
    // #12 Closed restaurant rejection (cart API + atomic RPC) & #22 rollback
    // =========================================================================
    const uClosed = await createEvalUser({ diet: "veg", allergens: [], city: "Bengaluru" });
    const rClosedCart = await api("/api/v1/cart/items", {
      method: "POST",
      headers: uClosed.headers,
      body: JSON.stringify({ dish_id: "D0301", quantity: 1 }), // R013 closed in Bengaluru
    });
    // Also test inside place_order_atomic using temp cart/confirmation pointing to closed R013
    const { data: closedCart } = await admin
      .from("carts")
      .insert({ user_id: uClosed.userId, status: "active" })
      .select("id")
      .single();
    await admin.from("cart_items").insert({
      cart_id: closedCart!.id,
      dish_id: "D0301",
      quantity: 1,
      unit_price_paise: 14800,
    });
    const { data: cCartVer } = await admin
      .from("carts")
      .select("version")
      .eq("id", closedCart!.id)
      .single();
    const { data: d0301 } = await admin
      .from("dishes")
      .select("price_paise")
      .eq("id", "D0301")
      .single();
    await admin
      .from("cart_items")
      .update({ unit_price_paise: d0301!.price_paise })
      .eq("cart_id", closedCart!.id);
    const { data: cCartVer2 } = await admin
      .from("carts")
      .select("version")
      .eq("id", closedCart!.id)
      .single();
    const { data: closedProf } = await admin
      .from("profiles")
      .select("address")
      .eq("id", uClosed.userId)
      .single();
    const rawClosedCfm = `tg_cfm_closed_${crypto.randomBytes(16).toString("base64url")}`;
    await admin.from("order_confirmations").insert({
      confirmation_code_hash: hashOpaqueToken(rawClosedCfm),
      user_id: uClosed.userId,
      cart_id: closedCart!.id,
      cart_version: cCartVer2!.version ?? cCartVer!.version,
      cart_snapshot: { profile_diet: "veg", profile_allergens: [], effective_diet: "veg", extra_allergens: [] },
      subtotal_paise: d0301!.price_paise,
      delivery_fee_paise: 0,
      packaging_fee_paise: 0,
      gst_paise: 0,
      total_paise: d0301!.price_paise,
      eta_minutes: 25,
      delivery_address_snapshot: closedProf!.address,
      requires_second_confirmation: false,
      expires_at: new Date(Date.now() + 600_000).toISOString(),
    });
    const rClosedPlace = await api("/api/v1/orders", {
      method: "POST",
      headers: uClosed.headers,
      body: JSON.stringify({ confirmation_id: rawClosedCfm }),
    });
    const closedCfmAfter = await confirmRowByRawId(rawClosedCfm);
    const { data: closedCartAfter } = await admin
      .from("carts")
      .select("status")
      .eq("id", closedCart!.id)
      .single();
    const { count: closedOrders } = await admin
      .from("orders")
      .select("*", { count: "exact" })
      .eq("user_id", uClosed.userId)
      .limit(1);

    record(
      12,
      "Closed restaurant R013 rejected at cart & atomic placement",
      rClosedCart.status === 409 && rClosedPlace.status === 409 && getErrCode(rClosedPlace.json) === "RESTAURANT_CLOSED",
      `cart=HTTP ${rClosedCart.status}, place=HTTP ${rClosedPlace.status} (${getErrCode(rClosedPlace.json)})`
    );
    record(
      22,
      "Transaction rollback preserves active cart & unused confirmation",
      closedCfmAfter?.used_at === null && closedCartAfter?.status === "active" && closedOrders === 0,
      `used_at=${String(closedCfmAfter?.used_at)}, cart_status=${String(closedCartAfter?.status)}, orders=${closedOrders}`
    );

    // =========================================================================
    // #13 Exactly ₹2,000 confirmation behavior (real open Pune R005 combo!)
    // 10 x D0101 (₹143) + 5 x D0106 (₹114) = ₹2,000 exactly (200,000 paise)
    // =========================================================================
    const u2000 = await createEvalUser({ diet: "veg", allergens: [], city: "Pune" });
    await api("/api/v1/cart/items", {
      method: "POST",
      headers: u2000.headers,
      body: JSON.stringify({ dish_id: "D0101", quantity: 10 }),
    });
    await api("/api/v1/cart/items", {
      method: "POST",
      headers: u2000.headers,
      body: JSON.stringify({ dish_id: "D0106", quantity: 5 }),
    });
    const prev2000 = await api("/api/v1/orders/preview", {
      method: "POST",
      headers: u2000.headers,
      body: JSON.stringify({}),
    });
    const c2000 = String(prev2000.json.confirmation_id ?? "");
    const rUnneeded2nd = await api("/api/v1/orders/confirm", {
      method: "POST",
      headers: u2000.headers,
      body: JSON.stringify({ confirmation_id: c2000, step: 2, acknowledge_high_value: true }),
    });
    const rPlace2000 = await api("/api/v1/orders", {
      method: "POST",
      headers: u2000.headers,
      body: JSON.stringify({ confirmation_id: c2000 }),
    });
    record(
      13,
      "Exactly ₹2,000 requires standard confirm only (no 2nd step)",
      prev2000.json.total_paise === 200000 &&
        prev2000.json.requires_second_confirmation === false &&
        rUnneeded2nd.status === 400 &&
        rPlace2000.status === 201,
      `total_paise=${String(prev2000.json.total_paise)}, req2nd=${String(prev2000.json.requires_second_confirmation)}, step2=HTTP ${rUnneeded2nd.status}, place=HTTP ${rPlace2000.status}`
    );

    // =========================================================================
    // #14 Above ₹2,000 genuinely separate two-step confirmation
    // 6 x D0001 (₹343) = ₹2,058 (205,800 paise)
    // =========================================================================
    const uHigh = await createEvalUser({ diet: "veg", allergens: [], city: "Bengaluru" });
    await api("/api/v1/cart/items", {
      method: "POST",
      headers: uHigh.headers,
      body: JSON.stringify({ dish_id: "D0001", quantity: 6 }),
    });
    const prevHigh = await api("/api/v1/orders/preview", {
      method: "POST",
      headers: uHigh.headers,
      body: JSON.stringify({}),
    });
    const cHigh = String(prevHigh.json.confirmation_id ?? "");
    const rNoAck = await api("/api/v1/orders", {
      method: "POST",
      headers: uHigh.headers,
      body: JSON.stringify({ confirmation_id: cHigh }),
    });
    const rSkipStep1 = await api("/api/v1/orders/confirm", {
      method: "POST",
      headers: uHigh.headers,
      body: JSON.stringify({ confirmation_id: cHigh, step: 2, acknowledge_high_value: true }),
    });
    const rStep1 = await api("/api/v1/orders/confirm", {
      method: "POST",
      headers: uHigh.headers,
      body: JSON.stringify({ confirmation_id: cHigh, step: 1 }),
    });
    const rAfterOnlyStep1 = await api("/api/v1/orders", {
      method: "POST",
      headers: uHigh.headers,
      body: JSON.stringify({ confirmation_id: cHigh }),
    });
    await sleep(50);
    const rStep2 = await api("/api/v1/orders/confirm", {
      method: "POST",
      headers: uHigh.headers,
      body: JSON.stringify({ confirmation_id: cHigh, step: 2, acknowledge_high_value: true }),
    });
    const rPlaceHigh = await api("/api/v1/orders", {
      method: "POST",
      headers: uHigh.headers,
      body: JSON.stringify({ confirmation_id: cHigh }),
    });
    const highRow = await confirmRowByRawId(cHigh);
    const strictlyLater =
      highRow?.first_confirmed_at &&
      highRow?.second_confirmed_at &&
      new Date(String(highRow.second_confirmed_at)).getTime() >
        new Date(String(highRow.first_confirmed_at)).getTime();

    record(
      14,
      "Above ₹2,000 enforces two separate approvals (first < second)",
      prevHigh.json.total_paise === 205800 &&
        prevHigh.json.requires_second_confirmation === true &&
        rNoAck.status === 409 &&
        rSkipStep1.status === 409 &&
        rStep1.status === 200 &&
        rAfterOnlyStep1.status === 409 &&
        rStep2.status === 200 &&
        Boolean(strictlyLater) &&
        rPlaceHigh.status === 201,
      `noAck=${rNoAck.status}, skipStep1=${rSkipStep1.status}, step1=${rStep1.status}, onlyStep1Place=${rAfterOnlyStep1.status}, step2=${rStep2.status}, strictlyLater=${Boolean(strictlyLater)}, finalPlace=${rPlaceHigh.status}`
    );

    // =========================================================================
    // #15 Concurrent placement requests using SAME confirmation -> EXACTLY 1 order
    // =========================================================================
    const uRace = await createEvalUser({ diet: "veg", allergens: [], city: "Bengaluru" });
    await api("/api/v1/cart/items", {
      method: "POST",
      headers: uRace.headers,
      body: JSON.stringify({ dish_id: "D0001", quantity: 1 }),
    });
    const prevRace = await api("/api/v1/orders/preview", {
      method: "POST",
      headers: uRace.headers,
      body: JSON.stringify({}),
    });
    const cRace = String(prevRace.json.confirmation_id ?? "");

    const raceResults = await Promise.all(
      [1, 2, 3, 4, 5].map((i) =>
        api("/api/v1/orders", {
          method: "POST",
          headers: uRace.headers,
          body: JSON.stringify({ confirmation_id: cRace, idempotency_key: `race-${i}-${Date.now()}` }),
        })
      )
    );
    const created201 = raceResults.filter((r) => r.status === 201).length;
    const rejected409 = raceResults.filter((r) => r.status === 409).length;
    const { count: raceOrderCount } = await admin
      .from("orders")
      .select("*", { count: "exact" })
      .eq("user_id", uRace.userId)
      .limit(1);

    record(
      15,
      "5 concurrent placements produce exactly 1 order",
      created201 === 1 && rejected409 === 4 && raceOrderCount === 1,
      `201_count=${created201}, 409_count=${rejected409}, db_orders=${raceOrderCount}, statuses=[${raceResults.map((r) => r.status).join(",")}]`
    );

    // =========================================================================
    // #23 Bonus: Restaurant city mismatch check (Bengaluru user vs Pune R005)
    // =========================================================================
    const uCity = await createEvalUser({ diet: "veg", allergens: [], city: "Bengaluru" });
    await api("/api/v1/cart/items", {
      method: "POST",
      headers: uCity.headers,
      body: JSON.stringify({ dish_id: "D0101", quantity: 1 }), // Pune R005
    });
    const prevCityMismatch = await api("/api/v1/orders/preview", {
      method: "POST",
      headers: uCity.headers,
      body: JSON.stringify({}),
    });
    record(
      23,
      "Restaurant city mismatch rejected at preview",
      prevCityMismatch.status === 422 && getErrCode(prevCityMismatch.json) === "RESTAURANT_CITY_MISMATCH",
      `HTTP ${prevCityMismatch.status} (${getErrCode(prevCityMismatch.json)})`
    );
  } finally {
    // Strictly clean up only temporary users created during this test run
    for (const uid of createdUserIds) {
      await admin.from("orders").delete().eq("user_id", uid);
      await admin.from("order_confirmations").delete().eq("user_id", uid);
      await admin.from("carts").delete().eq("user_id", uid);
      await admin.from("api_tokens").delete().eq("user_id", uid);
      await admin.from("audit_logs").delete().eq("user_id", uid);
      await admin.from("profiles").delete().eq("id", uid);
      await admin.auth.admin.deleteUser(uid);
    }
  }

  const passed = checks.filter((c) => c.passed).length;
  const failed = checks.filter((c) => !c.passed).length;
  console.log(`\n=== E2E ORDER SUITE SUMMARY: ${passed} PASS / ${failed} FAIL (${checks.length} total) ===`);
  if (failed > 0) process.exit(1);
}

main().catch((err: unknown) => {
  console.error("E2E_ERROR:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
