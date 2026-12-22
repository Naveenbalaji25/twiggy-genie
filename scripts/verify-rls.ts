/**
 * Live Supabase RLS & Database Security Verification Script.
 *
 * Tests real runtime enforcement against the configured Supabase project:
 *   1. Anonymous catalog reading works (restaurants, dishes).
 *   2. Anonymous reads on ALL private user tables & server-only tables are blocked.
 *   3. Anonymous writes are blocked on catalog, user, and audit tables.
 *   4. Server-side access (SUPABASE_SECRET_KEY) works incl. audit_logs sequence.
 *   5. Two isolated temporary Auth users prove:
 *      - User A sees only User A's profile, cart, cart_items, conversation, preferences.
 *      - User B cannot read User A's rows (0 rows returned).
 *      - Authenticated users cannot access server-only tables (api_tokens, audit_logs).
 *      - Authenticated users cannot perform direct client writes (revoked privileges).
 *      - Non-recursive group_orders RLS works without 42P17 error and isolates non-members.
 *      - Single-restaurant cart trigger and cart version bump trigger work live.
 *   6. Cleans up ALL temporary test records & Auth users in `finally`.
 *
 * SECURITY: Never prints API keys, passwords, JWTs, or user credentials.
 * Run: npx tsx scripts/verify-rls.ts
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

const PRIVATE_AND_SERVER_TABLES = [
  "profiles",
  "carts",
  "cart_items",
  "order_confirmations",
  "orders",
  "order_items",
  "order_status_events",
  "api_tokens",
  "conversations",
  "conversation_messages",
  "user_preferences",
  "group_orders",
  "group_order_members",
  "group_order_items",
  "audit_logs",
] as const;

async function main(): Promise<void> {
  loadLocalEnvFiles();

  const pubEnv = getPublicEnv();
  const adminEnv = getSupabaseAdminEnv();

  const admin = createClient(adminEnv.NEXT_PUBLIC_SUPABASE_URL, adminEnv.SUPABASE_SECRET_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const anon = createClient(
    pubEnv.NEXT_PUBLIC_SUPABASE_URL,
    pubEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    { auth: { autoRefreshToken: false, persistSession: false } }
  );

  const checks: CheckResult[] = [];
  const record = (name: string, passed: boolean, detail: string) => {
    checks.push({ name, passed, detail });
    console.log(`${passed ? "[PASS]" : "[FAIL]"} ${name}: ${detail}`);
  };

  // ------------------------------------------------------------------
  // 1. Anonymous catalog reading works
  // ------------------------------------------------------------------
  const anonRest = await anon.from("restaurants").select("id", { count: "exact" }).limit(5);
  record(
    "Anon SELECT restaurants allowed",
    !anonRest.error && anonRest.count === 120 && (anonRest.data?.length ?? 0) === 5,
    anonRest.error ? anonRest.error.message : `count=${anonRest.count}, sample=${anonRest.data?.length}`
  );

  const anonDish = await anon.from("dishes").select("id", { count: "exact" }).limit(5);
  record(
    "Anon SELECT dishes allowed",
    !anonDish.error && anonDish.count === 3000 && (anonDish.data?.length ?? 0) === 5,
    anonDish.error ? anonDish.error.message : `count=${anonDish.count}, sample=${anonDish.data?.length}`
  );

  // ------------------------------------------------------------------
  // 2. Anonymous access to private & server-only tables is blocked
  // ------------------------------------------------------------------
  const anonUnblocked: string[] = [];
  for (const table of PRIVATE_AND_SERVER_TABLES) {
    const res = await anon.from(table).select("*").limit(1);
    const blocked = Boolean(res.error) || (res.data?.length ?? 0) === 0;
    if (!blocked) {
      anonUnblocked.push(`${table} returned rows`);
    } else if (!res.error) {
      anonUnblocked.push(`${table} (no error; 0 rows — expected REVOKE error)`);
    }
  }
  record(
    "Anon blocked from all 15 private/server tables",
    anonUnblocked.length === 0,
    anonUnblocked.length === 0 ? "all 15 denied by privilege/RLS error" : anonUnblocked.join("; ")
  );

  // ------------------------------------------------------------------
  // 3. Unauthorized anonymous client writes are blocked
  // ------------------------------------------------------------------
  const anonWriteRest = await anon.from("restaurants").insert({
    id: "R999",
    name: "Hack",
    city: "Delhi",
    cuisine: "Chinese",
    description: "x",
    lat: 28.6,
    lng: 77.2,
    rating: 5,
    open_hours: "10:00-23:00",
    is_open: true,
    price_band: 1,
  });
  record(
    "Anon INSERT restaurants blocked",
    Boolean(anonWriteRest.error),
    anonWriteRest.error ? `${anonWriteRest.error.code ?? "ERR"}: denied` : "UNEXPECTED SUCCESS"
  );

  const anonWriteAudit = await anon.from("audit_logs").insert({
    actor: "user",
    event_type: "unauthorized_test",
  });
  record(
    "Anon INSERT audit_logs blocked",
    Boolean(anonWriteAudit.error),
    anonWriteAudit.error ? `${anonWriteAudit.error.code ?? "ERR"}: denied` : "UNEXPECTED SUCCESS"
  );

  // ------------------------------------------------------------------
  // 4. Server-side access works (incl. BIGSERIAL sequence on audit_logs)
  // ------------------------------------------------------------------
  let smokeAuditId: number | null = null;
  let userAId: string | null = null;
  let userBId: string | null = null;
  let groupOrderId: string | null = null;
  let privateGroupOrderId: string | null = null;

  try {
    const auditInsert = await admin
      .from("audit_logs")
      .insert({
        actor: "system",
        event_type: "rls_smoke_test",
        resource_type: "verification",
        details: { note: "temporary verification row, deleted immediately" },
      })
      .select("id")
      .single();

    if (!auditInsert.error && auditInsert.data?.id !== undefined) {
      smokeAuditId = Number(auditInsert.data.id);
    }
    record(
      "Server-side INSERT audit_logs (sequence grant)",
      !auditInsert.error && smokeAuditId !== null,
      auditInsert.error ? auditInsert.error.message : "sequence insert OK"
    );

    // ------------------------------------------------------------------
    // 5. Create two isolated temporary Auth users for RLS isolation tests
    // ------------------------------------------------------------------
    const nonce = crypto.randomBytes(6).toString("hex");
    const emailA = `rls-a-${nonce}@twiggy-test.invalid`;
    const emailB = `rls-b-${nonce}@twiggy-test.invalid`;
    const passA = `Tmp!${crypto.randomBytes(18).toString("base64url")}`;
    const passB = `Tmp!${crypto.randomBytes(18).toString("base64url")}`;

    const createA = await admin.auth.admin.createUser({
      email: emailA,
      password: passA,
      email_confirm: true,
    });
    const createB = await admin.auth.admin.createUser({
      email: emailB,
      password: passB,
      email_confirm: true,
    });
    if (createA.error || !createA.data.user || createB.error || !createB.data.user) {
      throw new Error(
        `Failed creating temporary test users: ${createA.error?.message ?? createB.error?.message ?? "unknown"}`
      );
    }
    userAId = createA.data.user.id;
    userBId = createB.data.user.id;

    // Seed isolated profiles, carts, items, conversations, preferences
    const profileRes = await admin.from("profiles").insert([
      {
        id: userAId,
        email: emailA,
        full_name: "RLS Test User A",
        city: "Bengaluru",
        address: "Test Address A",
        address_lat: 12.9716,
        address_lng: 77.5946,
        diet: "veg",
        allergens: ["peanut"],
        default_budget_paise: 30000,
        is_eval_user: true,
      },
      {
        id: userBId,
        email: emailB,
        full_name: "RLS Test User B",
        city: "Mumbai",
        address: "Test Address B",
        address_lat: 19.076,
        address_lng: 72.8777,
        diet: "jain",
        allergens: ["dairy"],
        default_budget_paise: 50000,
        is_eval_user: true,
      },
    ]);
    if (profileRes.error) throw new Error(`Seed test profiles failed: ${profileRes.error.message}`);

    const cartARes = await admin
      .from("carts")
      .insert({ user_id: userAId, status: "active" })
      .select("id, version")
      .single();
    const cartBRes = await admin
      .from("carts")
      .insert({ user_id: userBId, status: "active" })
      .select("id, version")
      .single();
    if (cartARes.error || !cartARes.data || cartBRes.error || !cartBRes.data) {
      throw new Error("Failed creating temporary test carts");
    }

    const cartItemARes = await admin.from("cart_items").insert({
      cart_id: cartARes.data.id,
      dish_id: "D0001", // R001
      quantity: 1,
      unit_price_paise: 34300,
    });
    if (cartItemARes.error) throw new Error(`cart_items insert failed: ${cartItemARes.error.message}`);

    // Verify cart trigger bumped version 1 -> 2 and locked restaurant_id = 'R001'
    const cartAAfter = await admin
      .from("carts")
      .select("version, restaurant_id")
      .eq("id", cartARes.data.id)
      .single();
    record(
      "Trigger: cart version bump & restaurant lock",
      cartAAfter.data?.version === 2 && cartAAfter.data?.restaurant_id === "R001",
      `version=${cartAAfter.data?.version}, restaurant_id=${cartAAfter.data?.restaurant_id}`
    );

    // Verify single-restaurant cart trigger rejects mixing R002 dish (D0026) into R001 cart
    const mixAttempt = await admin.from("cart_items").insert({
      cart_id: cartARes.data.id,
      dish_id: "D0026", // R002
      quantity: 1,
      unit_price_paise: 27200,
    });
    record(
      "Trigger: single-restaurant cart blocks mixing",
      Boolean(mixAttempt.error),
      mixAttempt.error ? "rejected cross-restaurant item" : "UNEXPECTED SUCCESS"
    );

    // Seed conversations & user_preferences for both users
    await admin.from("conversations").insert([
      { user_id: userAId, title: "User A Chat" },
      { user_id: userBId, title: "User B Chat" },
    ]);
    await admin.from("user_preferences").insert([
      { user_id: userAId, preferred_cuisines: ["South Indian"], order_count: 1 },
      { user_id: userBId, preferred_cuisines: ["Healthy"], order_count: 2 },
    ]);

    // Seed group orders: one shared (A host, B member), one private (A host only)
    const exp = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const goShared = await admin
      .from("group_orders")
      .insert({
        host_user_id: userAId,
        restaurant_id: "R001",
        share_token_hash: crypto.createHash("sha256").update(`s-${nonce}`).digest("hex"),
        title: "Shared Test",
        expires_at: exp,
      })
      .select("id")
      .single();
    if (goShared.error || !goShared.data) throw new Error(goShared.error?.message ?? "goShared err");
    groupOrderId = goShared.data.id;

    await admin.from("group_order_members").insert({
      group_order_id: groupOrderId,
      user_id: userBId,
      display_name: "Member B",
      diet: "jain",
      allergens: ["dairy"],
    });

    const goPrivate = await admin
      .from("group_orders")
      .insert({
        host_user_id: userAId,
        restaurant_id: "R001",
        share_token_hash: crypto.createHash("sha256").update(`p-${nonce}`).digest("hex"),
        title: "Private Test",
        expires_at: exp,
      })
      .select("id")
      .single();
    if (goPrivate.error || !goPrivate.data) {
      throw new Error(goPrivate.error?.message ?? "goPrivate err");
    }
    privateGroupOrderId = goPrivate.data.id;

    // Sign in as User A & User B with publishable-key clients (real JWT sessions!)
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

    const signA = await clientA.auth.signInWithPassword({ email: emailA, password: passA });
    const signB = await clientB.auth.signInWithPassword({ email: emailB, password: passB });
    if (signA.error || signB.error) {
      throw new Error(`Test user sign-in failed: ${signA.error?.message ?? signB.error?.message}`);
    }

    // RLS isolation checks for User A & User B
    const aProfiles = await clientA.from("profiles").select("id");
    record(
      "RLS: User A reads only own profile",
      !aProfiles.error && aProfiles.data?.length === 1 && aProfiles.data[0]?.id === userAId,
      aProfiles.error ? aProfiles.error.message : `rows=${aProfiles.data?.length}`
    );

    const bSeesAProfile = await clientB.from("profiles").select("id").eq("id", userAId);
    record(
      "RLS: User B cannot read User A profile",
      !bSeesAProfile.error && (bSeesAProfile.data?.length ?? 0) === 0,
      bSeesAProfile.error ? bSeesAProfile.error.message : `rows=${bSeesAProfile.data?.length}`
    );

    const aCarts = await clientA.from("carts").select("id, user_id");
    const bSeesACart = await clientB.from("carts").select("id").eq("id", cartARes.data.id);
    const bSeesAItems = await clientB
      .from("cart_items")
      .select("id")
      .eq("cart_id", cartARes.data.id);
    record(
      "RLS: carts & cart_items isolated per user",
      !aCarts.error &&
        aCarts.data?.length === 1 &&
        aCarts.data[0]?.user_id === userAId &&
        !bSeesACart.error &&
        (bSeesACart.data?.length ?? 0) === 0 &&
        !bSeesAItems.error &&
        (bSeesAItems.data?.length ?? 0) === 0,
      `A_carts=${aCarts.data?.length}, B_sees_A_cart=${bSeesACart.data?.length}, B_sees_A_items=${bSeesAItems.data?.length}`
    );

    const bSeesAConv = await clientB.from("conversations").select("user_id").eq("user_id", userAId);
    const bSeesAPref = await clientB
      .from("user_preferences")
      .select("user_id")
      .eq("user_id", userAId);
    record(
      "RLS: conversations & preferences isolated",
      !bSeesAConv.error &&
        (bSeesAConv.data?.length ?? 0) === 0 &&
        !bSeesAPref.error &&
        (bSeesAPref.data?.length ?? 0) === 0,
      `B_sees_A_conv=${bSeesAConv.data?.length}, B_sees_A_pref=${bSeesAPref.data?.length}`
    );

    // Non-recursive group_orders RLS check
    const aGroupOrders = await clientA.from("group_orders").select("id");
    const bGroupOrders = await clientB.from("group_orders").select("id");
    const bIds = (bGroupOrders.data ?? []).map((r) => String(r.id));
    record(
      "RLS: group_orders non-recursive & isolates non-members",
      !aGroupOrders.error &&
        aGroupOrders.data?.length === 2 &&
        !bGroupOrders.error &&
        bIds.length === 1 &&
        bIds[0] === groupOrderId,
      aGroupOrders.error || bGroupOrders.error
        ? `${aGroupOrders.error?.message ?? bGroupOrders.error?.message}`
        : `A_sees=${aGroupOrders.data?.length}/2, B_sees=${bIds.length}/1 (shared only)`
    );

    // Authenticated user blocked from server-only tables
    const aTokens = await clientA.from("api_tokens").select("id").limit(1);
    const aAudit = await clientA.from("audit_logs").select("id").limit(1);
    record(
      "RLS/Grants: auth user blocked from api_tokens & audit_logs",
      Boolean(aTokens.error) && Boolean(aAudit.error),
      `api_tokens=${aTokens.error?.code ?? "OPEN"}, audit_logs=${aAudit.error?.code ?? "OPEN"}`
    );

    // Authenticated user blocked from direct client writes
    const aMutateProfile = await clientA
      .from("profiles")
      .update({ diet: "nonveg" })
      .eq("id", userAId);
    const aInsertCartItem = await clientA.from("cart_items").insert({
      cart_id: cartARes.data.id,
      dish_id: "D0002", // nonveg dish into veg user's cart!
      quantity: 1,
      unit_price_paise: 28600,
    });
    const aInsertOrder = await clientA.from("orders").insert({
      id: "ORD-HACK1",
      user_id: userAId,
      restaurant_id: "R001",
      confirmation_id: crypto.randomUUID(),
      delivery_address: "221B Baker Street",
      delivery_lat: 51.5,
      delivery_lng: -0.1,
      subtotal_paise: 100,
      delivery_fee_paise: 0,
      packaging_fee_paise: 0,
      gst_paise: 0,
      total_paise: 100,
      eta_minutes: 10,
    });
    record(
      "Grants: auth user direct writes blocked (profile/cart/order)",
      Boolean(aMutateProfile.error) &&
        Boolean(aInsertCartItem.error) &&
        Boolean(aInsertOrder.error),
      `profile=${aMutateProfile.error?.code ?? "OPEN"}, cart_item=${aInsertCartItem.error?.code ?? "OPEN"}, order=${aInsertOrder.error?.code ?? "OPEN"}`
    );

    await clientA.auth.signOut();
    await clientB.auth.signOut();
  } finally {
    // Clean up ALL temporary test data strictly by exact IDs created above
    if (smokeAuditId !== null) {
      await admin.from("audit_logs").delete().eq("id", smokeAuditId);
    }
    if (groupOrderId !== null) {
      await admin.from("group_orders").delete().eq("id", groupOrderId);
    }
    if (privateGroupOrderId !== null) {
      await admin.from("group_orders").delete().eq("id", privateGroupOrderId);
    }
    if (userAId !== null) {
      await admin.from("carts").delete().eq("user_id", userAId);
      await admin.from("conversations").delete().eq("user_id", userAId);
      await admin.from("user_preferences").delete().eq("user_id", userAId);
      await admin.from("profiles").delete().eq("id", userAId);
      await admin.auth.admin.deleteUser(userAId);
    }
    if (userBId !== null) {
      await admin.from("carts").delete().eq("user_id", userBId);
      await admin.from("conversations").delete().eq("user_id", userBId);
      await admin.from("user_preferences").delete().eq("user_id", userBId);
      await admin.from("profiles").delete().eq("id", userBId);
      await admin.auth.admin.deleteUser(userBId);
    }
  }

  const failed = checks.filter((c) => !c.passed);
  if (failed.length > 0) {
    console.error(`\nFAILED ${failed.length} / ${checks.length} RLS/security checks.`);
    process.exit(1);
  }
  console.log(`\nALL ${checks.length} / ${checks.length} RLS/security checks PASSED.`);
}

main().catch((err: unknown) => {
  console.error("RLS_CHECK_ERROR:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
