/**
 * Populated-Row RLS & Database Guardrail Verification Script (Phase 2H).
 *
 * Completes the previously pending populated-row isolation tests for:
 *   - order_confirmations (incl. cart mutation auto-invalidation trigger & >₹2,000 CHECK)
 *   - orders
 *   - order_items
 *   - order_status_events
 *   - conversation_messages
 *   - group_order_members
 *   - group_order_items
 *
 * Creates two isolated temporary Auth users and strictly cleans up ONLY rows
 * created by this script in `finally`. Never prints credentials or tokens.
 *
 * Run: npm run verify:rls:populated
 */
import crypto from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { getPublicEnv, getSupabaseAdminEnv } from "@/lib/env";
import { loadLocalEnvFiles } from "./load-env";

interface CheckResult {
  name: string;
  passed: boolean;
  detail: string;
}

async function main(): Promise<void> {
  loadLocalEnvFiles();
  const pubEnv = getPublicEnv();
  const adminEnv = getSupabaseAdminEnv();

  const admin = createClient(adminEnv.NEXT_PUBLIC_SUPABASE_URL, adminEnv.SUPABASE_SECRET_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const checks: CheckResult[] = [];
  const record = (name: string, passed: boolean, detail: string) => {
    checks.push({ name, passed, detail });
    console.log(`${passed ? "[PASS]" : "[FAIL]"} ${name}: ${detail}`);
  };

  const nonce = crypto.randomBytes(6).toString("hex");
  const emailA = `pop-a-${nonce}@twiggy-test.invalid`;
  const emailB = `pop-b-${nonce}@twiggy-test.invalid`;
  const passA = `Pop!${crypto.randomBytes(18).toString("base64url")}`;
  const passB = `Pop!${crypto.randomBytes(18).toString("base64url")}`;

  let userAId: string | null = null;
  let userBId: string | null = null;
  let orderAId: string | null = null;
  let groupOrderId: string | null = null;
  let convAId: string | null = null;

  try {
    const [uA, uB] = await Promise.all([
      admin.auth.admin.createUser({ email: emailA, password: passA, email_confirm: true }),
      admin.auth.admin.createUser({ email: emailB, password: passB, email_confirm: true }),
    ]);
    if (uA.error || !uA.data.user || uB.error || !uB.data.user) {
      throw new Error("Failed creating temp Auth users");
    }
    userAId = uA.data.user.id;
    userBId = uB.data.user.id;

    await admin.from("profiles").insert([
      {
        id: userAId,
        email: emailA,
        full_name: "Pop Test A",
        city: "Bengaluru",
        address: "Addr A",
        address_lat: 12.97,
        address_lng: 77.59,
        diet: "veg",
        allergens: ["peanut"],
        is_eval_user: true,
      },
      {
        id: userBId,
        email: emailB,
        full_name: "Pop Test B",
        city: "Mumbai",
        address: "Addr B",
        address_lat: 19.07,
        address_lng: 72.87,
        diet: "nonveg",
        allergens: [],
        is_eval_user: true,
      },
    ]);

    // Cart A with D0001 (34300 paise)
    const { data: cartA } = await admin
      .from("carts")
      .insert({ user_id: userAId, status: "active" })
      .select("id")
      .single();
    if (!cartA) throw new Error("cartA insert failed");

    await admin.from("cart_items").insert({
      cart_id: cartA.id,
      dish_id: "D0001",
      quantity: 1,
      unit_price_paise: 34300,
    });

    const { data: cartAAfterAdd } = await admin
      .from("carts")
      .select("version")
      .eq("id", cartA.id)
      .single();

    // 1. Confirmation CHECK constraint: > ₹2,000 must have requires_second_confirmation=true
    const badHighVal = await admin.from("order_confirmations").insert({
      confirmation_code_hash: crypto.createHash("sha256").update(`bad-${nonce}`).digest("hex"),
      user_id: userAId,
      cart_id: cartA.id,
      cart_version: cartAAfterAdd?.version ?? 2,
      cart_snapshot: {},
      subtotal_paise: 200001,
      delivery_fee_paise: 0,
      packaging_fee_paise: 0,
      gst_paise: 0,
      total_paise: 200001,
      eta_minutes: 25,
      delivery_address_snapshot: "Addr A",
      requires_second_confirmation: false, // illegal!
      expires_at: new Date(Date.now() + 600_000).toISOString(),
    });
    record(
      "DB CHECK: total > ₹2,000 requires second confirmation flag",
      Boolean(badHighVal.error),
      badHighVal.error ? "rejected illegal flag=false for 200001 paise" : "UNEXPECTED SUCCESS"
    );

    // Valid confirmation at exactly ₹2,000 (200000 paise) with requires_second_confirmation=false
    const { data: confA, error: confErr } = await admin
      .from("order_confirmations")
      .insert({
        confirmation_code_hash: crypto.createHash("sha256").update(`ok-${nonce}`).digest("hex"),
        user_id: userAId,
        cart_id: cartA.id,
        cart_version: cartAAfterAdd?.version ?? 2,
        cart_snapshot: { note: "test" },
        subtotal_paise: 200000,
        delivery_fee_paise: 0,
        packaging_fee_paise: 0,
        gst_paise: 0,
        total_paise: 200000,
        eta_minutes: 25,
        delivery_address_snapshot: "Addr A",
        requires_second_confirmation: false,
        expires_at: new Date(Date.now() + 600_000).toISOString(),
      })
      .select("id")
      .single();
    if (confErr || !confA) throw new Error(`confA insert failed: ${confErr?.message}`);
    record("DB CHECK: exactly ₹2,000 allowed with flag=false", true, "200000 paise accepted");

    // 2. Cart mutation trigger automatically invalidates unused confirmations!
    await admin
      .from("cart_items")
      .update({ quantity: 2 })
      .eq("cart_id", cartA.id)
      .eq("dish_id", "D0001");
    const { data: confAfterEdit } = await admin
      .from("order_confirmations")
      .select("invalidated_at")
      .eq("id", confA.id)
      .single();
    record(
      "Trigger: cart edit auto-invalidates unused confirmation",
      confAfterEdit?.invalidated_at !== null,
      confAfterEdit?.invalidated_at ? "invalidated_at stamped" : "NOT invalidated"
    );

    // 3. Populate order, order_items, order_status_events for User A
    orderAId = `ORD-RLS${nonce.toUpperCase()}`;
    const { error: ordErr } = await admin.from("orders").insert({
      id: orderAId,
      user_id: userAId,
      restaurant_id: "R001",
      confirmation_id: confA.id,
      status: "PLACED",
      delivery_address: "Addr A",
      delivery_lat: 12.97,
      delivery_lng: 77.59,
      subtotal_paise: 34300,
      delivery_fee_paise: 0,
      packaging_fee_paise: 0,
      gst_paise: 0,
      total_paise: 34300,
      eta_minutes: 25,
    });
    if (ordErr) throw new Error(`order insert failed: ${ordErr.message}`);

    await admin.from("order_items").insert({
      order_id: orderAId,
      dish_id: "D0001",
      dish_name_snapshot: "Mysore Masala Dosa",
      veg_type_snapshot: "veg",
      jain_friendly_snapshot: false,
      allergens_snapshot: [],
      quantity: 1,
      unit_price_paise: 34300,
      line_total_paise: 34300,
    });
    await admin.from("order_status_events").insert({
      order_id: orderAId,
      from_status: null,
      to_status: "PLACED",
      note: "Test event",
      actor: "system",
    });

    // Populate conversation_messages for User A
    const { data: convA } = await admin
      .from("conversations")
      .insert({ user_id: userAId, title: "Msg Test" })
      .select("id")
      .single();
    if (!convA) throw new Error("convA failed");
    convAId = convA.id;
    await admin.from("conversation_messages").insert({
      conversation_id: convAId,
      user_id: userAId,
      role: "user",
      content_text: "Secret User A message",
    });

    // Populate group_order_members + group_order_items (User A host only — User B non-member!)
    const { data: goA } = await admin
      .from("group_orders")
      .insert({
        host_user_id: userAId,
        restaurant_id: "R001",
        share_token_hash: crypto.createHash("sha256").update(`go-${nonce}`).digest("hex"),
        title: "A Private Group",
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
      })
      .select("id")
      .single();
    if (!goA) throw new Error("group_orders insert failed");
    groupOrderId = goA.id;

    const { data: memberA } = await admin
      .from("group_order_members")
      .insert({
        group_order_id: groupOrderId,
        user_id: userAId,
        display_name: "Host A",
        diet: "veg",
        allergens: ["peanut"],
      })
      .select("id")
      .single();
    if (!memberA) throw new Error("group_order_members insert failed");

    await admin.from("group_order_items").insert({
      group_order_id: groupOrderId,
      member_id: memberA.id,
      dish_id: "D0001",
      quantity: 1,
      unit_price_paise: 34300,
    });

    // Sign in as User A and User B
    const clientA = createClient(
      pubEnv.NEXT_PUBLIC_SUPABASE_URL,
      pubEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
      { auth: { autoRefreshToken: false, persistSession: false } }
    );
    const clientB = createClient(
      pubEnv.NEXT_PUBLIC_SUPABASE_URL,
      pubEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
      { auth: { autoRefreshToken: false, persistSession: false } }
    );
    await clientA.auth.signInWithPassword({ email: emailA, password: passA });
    await clientB.auth.signInWithPassword({ email: emailB, password: passB });

    // Cross-user isolation checks on ALL 7 previously pending tables
    const tablesToCheck: Array<{ table: string; filterCol?: string; filterVal?: string }> = [
      { table: "order_confirmations", filterCol: "id", filterVal: confA.id },
      { table: "orders", filterCol: "id", filterVal: orderAId },
      { table: "order_items", filterCol: "order_id", filterVal: orderAId },
      { table: "order_status_events", filterCol: "order_id", filterVal: orderAId },
      { table: "conversation_messages", filterCol: "conversation_id", filterVal: convAId ?? "" },
      { table: "group_order_members", filterCol: "group_order_id", filterVal: groupOrderId ?? "" },
      { table: "group_order_items", filterCol: "group_order_id", filterVal: groupOrderId ?? "" },
    ];

    for (const { table, filterCol, filterVal } of tablesToCheck) {
      const aRes = await clientA.from(table).select("*").eq(filterCol!, filterVal!);
      const bRes = await clientB.from(table).select("*").eq(filterCol!, filterVal!);
      record(
        `RLS populated-row isolation: ${table}`,
        !aRes.error &&
          (aRes.data?.length ?? 0) === 1 &&
          !bRes.error &&
          (bRes.data?.length ?? 0) === 0,
        aRes.error || bRes.error
          ? `${aRes.error?.message ?? bRes.error?.message}`
          : `A_rows=${aRes.data?.length}, B_rows=${bRes.data?.length}`
      );
    }

    await clientA.auth.signOut();
    await clientB.auth.signOut();
  } finally {
    if (orderAId) await admin.from("orders").delete().eq("id", orderAId);
    if (groupOrderId) await admin.from("group_orders").delete().eq("id", groupOrderId);
    if (convAId) await admin.from("conversations").delete().eq("id", convAId);
    if (userAId) {
      await admin.from("order_confirmations").delete().eq("user_id", userAId);
      await admin.from("carts").delete().eq("user_id", userAId);
      await admin.from("profiles").delete().eq("id", userAId);
      await admin.auth.admin.deleteUser(userAId);
    }
    if (userBId) {
      await admin.from("carts").delete().eq("user_id", userBId);
      await admin.from("profiles").delete().eq("id", userBId);
      await admin.auth.admin.deleteUser(userBId);
    }
  }

  const failed = checks.filter((c) => !c.passed);
  if (failed.length > 0) {
    console.error(`\nFAILED ${failed.length} / ${checks.length} populated-row RLS checks.`);
    process.exit(1);
  }
  console.log(`\nALL ${checks.length} / ${checks.length} populated-row RLS checks PASSED.`);
}

main().catch((err: unknown) => {
  console.error("POP_RLS_ERROR:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
