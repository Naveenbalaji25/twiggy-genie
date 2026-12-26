import { cleanupRunUsers } from "./eval-cleanup";
import fs from "node:fs";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { hashOpaqueToken } from "../src/lib/auth/tokens";

// Load .env.local safely without ever printing secret values
const envPath = path.resolve(process.cwd(), ".env.local");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq === -1) continue;
    const k = t.slice(0, eq).trim();
    let v = t.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (!process.env[k]) process.env[k] = v;
  }
}

const BASE_URL = (process.env.VERIFY_BASE_URL ?? "http://127.0.0.1:3100").replace(/\/$/, "");
const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const createdUserIds: string[] = [];
const results: Array<{ group: string; name: string; pass: boolean; detail: string }> = [];

function record(group: string, name: string, pass: boolean, detail: string) {
  results.push({ group, name, pass, detail });
  console.log(`[${pass ? "PASS" : "FAIL"}] [${group}] ${name} — ${detail}`);
}

async function createEvalUser(profile: {
  diet: string;
  allergens: string[];
  city: string;
  budget?: number;
}) {
  const res = await fetch(`${BASE_URL}/api/eval/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(profile),
  });
  const json = (await res.json()) as { token?: string };
  if (res.status !== 201 || !json.token) {
    throw new Error(`POST /api/eval/token failed (${res.status})`);
  }
  const { data } = await admin
    .from("api_tokens")
    .select("user_id")
    .eq("token_hash", hashOpaqueToken(json.token))
    .single();
  const userId = String(data?.user_id ?? "");
  if (!userId) throw new Error("Failed to resolve eval user ID");
  createdUserIds.push(userId);
  return { token: json.token, userId };
}

async function api(urlPath: string, token: string | null, method = "GET", body?: unknown) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE_URL}${urlPath}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, json };
}

async function main() {
  console.log(`Running Phase 5 verification (G2 preferences + G3 SSE + UI routes) against ${BASE_URL}`);
  try {
    // 1. Check all Phase 5 page routes render cleanly without 500s
    const publicRoutes = ["/", "/login", "/signup", "/restaurants", "/restaurants/R001"];
    for (const route of publicRoutes) {
      const res = await fetch(`${BASE_URL}${route}`, { redirect: "manual" });
      record("UI", `GET ${route} returns HTTP 200`, res.status === 200, `status=${res.status}`);
    }

    const protectedRoutes = ["/chat", "/profile", "/cart", "/checkout", "/orders", "/settings"];
    for (const route of protectedRoutes) {
      const res = await fetch(`${BASE_URL}${route}`, { redirect: "manual" });
      record(
        "UI-AUTH",
        `GET ${route} redirects unauthenticated visitor to /login`,
        res.status === 307 || res.status === 302,
        `status=${res.status}, location=${res.headers.get("location")}`
      );
    }

    // 2. G2 Persistent Preference Memory (live Supabase)
    const userA = await createEvalUser({ diet: "veg", allergens: ["peanut"], city: "Bengaluru" });
    const userB = await createEvalUser({ diet: "veg", allergens: [], city: "Bengaluru" });

    // Place order #1 for User A (with idempotency key so we test replay idempotency!)
    await api("/api/v1/cart/items", userA.token, "POST", { dish_id: "D0001", quantity: 1 });
    const prev1 = await api("/api/v1/orders/preview", userA.token, "POST", {});
    const cid1 = String(prev1.json.confirmation_id ?? "");
    const ord1 = await api("/api/v1/orders", userA.token, "POST", {
      confirmation_id: cid1,
      idempotency_key: "p5-idem-1",
    });
    const orderId1 = String(ord1.json.order_id ?? "");

    // Replayed placement MUST NOT double-count preferences
    const ord1Replay = await api("/api/v1/orders", userA.token, "POST", {
      confirmation_id: cid1,
      idempotency_key: "p5-idem-1",
    });
    const prefsAfterOrder1 = await api("/api/v1/preferences", userA.token, "GET");
    const profileAfterOrder1 = await api("/api/v1/profile", userA.token, "GET");
    const profObj = (profileAfterOrder1.json.profile ?? {}) as Record<string, unknown>;
    record(
      "G2",
      "Order placement learns preferences without double-counting replays or altering safety profile",
      ord1.status === 201 &&
        ord1Replay.status === 200 &&
        ord1Replay.json.idempotent_replay === true &&
        prefsAfterOrder1.json.order_count === 1 &&
        Array.isArray(prefsAfterOrder1.json.favorite_dish_ids) &&
        (prefsAfterOrder1.json.favorite_dish_ids as string[]).includes("D0001") &&
        profObj.diet === "veg" &&
        JSON.stringify(profObj.allergens) === JSON.stringify(["peanut"]),
      `order_count=${String(prefsAfterOrder1.json.order_count)}, favs=${JSON.stringify(prefsAfterOrder1.json.favorite_dish_ids)}, avg_inr=${String(prefsAfterOrder1.json.avg_order_inr)}, diet=${String(profObj.diet)}, allergens=${JSON.stringify(profObj.allergens)}`
    );

    // Cross-user isolation: User B MUST see 0 preferences
    const userBPrefs = await api("/api/v1/preferences", userB.token, "GET");
    record(
      "G2",
      "Cross-user preference isolation (User B cannot see User A learned memory)",
      userBPrefs.status === 200 && userBPrefs.json.order_count === 0,
      `userB.order_count=${String(userBPrefs.json.order_count)}`
    );

    // 3. G3 Server-Sent Events auth + live streaming transition!
    const sseNoAuth = await fetch(`${BASE_URL}/api/v1/orders/${orderId1}/stream`);
    const sseWrongUser = await fetch(`${BASE_URL}/api/v1/orders/${orderId1}/stream`, {
      headers: { Authorization: `Bearer ${userB.token}` },
    });
    record(
      "G3",
      "SSE stream blocks missing auth (401) and cross-user access (403)",
      sseNoAuth.status === 401 && sseWrongUser.status === 403,
      `noAuth=${sseNoAuth.status}, wrongUser=${sseWrongUser.status}`
    );

    // Backdate order created_at by 28s so the LIVE SSE stream pushes PLACED -> ACCEPTED naturally in ~3-5s!
    const backdatedIso = new Date(Date.now() - 28_000).toISOString();
    await admin.from("orders").update({ created_at: backdatedIso }).eq("id", orderId1);

    const abort = new AbortController();
    const sseRes = await fetch(`${BASE_URL}/api/v1/orders/${orderId1}/stream`, {
      headers: { Authorization: `Bearer ${userA.token}`, Accept: "text/event-stream" },
      signal: abort.signal,
    });
    const contentType = sseRes.headers.get("content-type") ?? "";
    const seenStatuses: string[] = [];
    const seenIds = new Set<string>();
    let duplicateIds = 0;

    if (sseRes.ok && sseRes.body) {
      const reader = sseRes.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      const deadline = Date.now() + 12_000;
      while (Date.now() < deadline && seenStatuses.length < 2) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const frames = buf.split("\n\n");
        buf = frames.pop() ?? "";
        for (const frame of frames) {
          let evId = "";
          let evName = "";
          let evData = "";
          for (const line of frame.split("\n")) {
            if (line.startsWith("id:")) evId = line.slice(3).trim();
            if (line.startsWith("event:")) evName = line.slice(6).trim();
            if (line.startsWith("data:")) evData += line.slice(5).trim();
          }
          if (evName === "status" && evData) {
            if (evId) {
              if (seenIds.has(evId)) duplicateIds += 1;
              seenIds.add(evId);
            }
            const parsed = JSON.parse(evData) as { status?: string };
            if (parsed.status) seenStatuses.push(parsed.status);
          }
        }
      }
      abort.abort();
      await reader.cancel().catch(() => {});
    }

    record(
      "G3",
      "SSE stream emits initial status and live PLACED -> ACCEPTED transition without duplicates",
      sseRes.status === 200 &&
        contentType.includes("text/event-stream") &&
        seenStatuses.includes("PLACED") &&
        seenStatuses.includes("ACCEPTED") &&
        duplicateIds === 0,
      `status=${sseRes.status}, ct="${contentType}", transitions=[${seenStatuses.join(" -> ")}], duplicates=${duplicateIds}`
    );

    // 4. Cancel order #1 -> G2 reconciles back to 0 active orders!
    const cancelRes = await api(`/api/v1/orders/${orderId1}/cancel`, userA.token, "POST", {
      reason: "Phase 5 reconciliation test",
    });
    const prefsAfterCancel = await api("/api/v1/preferences", userA.token, "GET");
    record(
      "G2",
      "Cancelling an order automatically reconciles learned preferences (excludes cancelled orders)",
      cancelRes.status === 200 &&
        cancelRes.json.status === "CANCELLED" &&
        prefsAfterCancel.json.order_count === 0,
      `cancel=${String(cancelRes.json.status)}, order_count=${String(prefsAfterCancel.json.order_count)}`
    );

    // 5. Place another order & test explicit G2 reset (DELETE /api/v1/preferences)
    await api("/api/v1/cart/items", userA.token, "POST", { dish_id: "D0001", quantity: 1 });
    const prev2 = await api("/api/v1/orders/preview", userA.token, "POST", {});
    await api("/api/v1/orders", userA.token, "POST", {
      confirmation_id: String(prev2.json.confirmation_id ?? ""),
    });
    const beforeReset = await api("/api/v1/preferences", userA.token, "GET");
    const resetRes = await api("/api/v1/preferences", userA.token, "DELETE");
    const afterReset = await api("/api/v1/preferences", userA.token, "GET");
    record(
      "G2",
      "Explicit DELETE /api/v1/preferences resets learned hints cleanly",
      beforeReset.json.order_count === 1 &&
        resetRes.status === 200 &&
        afterReset.json.order_count === 0,
      `before=${String(beforeReset.json.order_count)}, after=${String(afterReset.json.order_count)}`
    );

    // 6. Check terminal CANCELLED SSE closes cleanly with `done` event
    const sseTermRes = await fetch(`${BASE_URL}/api/v1/orders/${orderId1}/stream`, {
      headers: { Authorization: `Bearer ${userA.token}` },
    });
    const sseTermBody = await sseTermRes.text();
    record(
      "G3",
      "SSE stream emits terminal `done` event and closes on CANCELLED order",
      sseTermRes.status === 200 &&
        sseTermBody.includes("event: done") &&
        sseTermBody.includes('"terminal":true'),
      `status=${sseTermRes.status}, hasDone=${sseTermBody.includes("event: done")}`
    );
  } finally {
    await cleanupRunUsers(admin, createdUserIds);
  }

  const passed = results.filter((r) => r.pass).length;
  const failed = results.filter((r) => !r.pass).length;
  console.log(`\nPHASE 5 VERIFICATION SUMMARY: ${passed}/${results.length} PASS, ${failed} FAIL`);
  if (failed > 0) process.exit(1);
}

main().catch(async (err) => {
  console.error("Fatal Phase 5 verify error:", err);
  await cleanupRunUsers(admin, createdUserIds);
  process.exit(1);
});
