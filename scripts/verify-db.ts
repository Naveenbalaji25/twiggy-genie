/**
 * Live Supabase database verification script (Phase 1 / Integration).
 *
 * Verifies the ACTUAL seeded database state — completely separate from
 * local file validation (`scripts/verify-dataset.ts`).
 *
 * IMPORTANT: Uses non-HEAD GET queries (`limit(1)` + `count !== null`) because
 * `@supabase/supabase-js` `head: true` can mask PostgREST HTTP 404 (PGRST205)
 * as `{ error: null, count: null }`.
 *
 * Run: npm run verify:db
 */
import { rupeesToPaise } from "@/lib/currency";
import {
  detectPromptInjectionSignal,
  loadDishesJson,
  loadRestaurantsJson,
  resolveDatasetDir,
} from "@/lib/dataset";
import { getEnvReadiness } from "@/lib/env";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { loadLocalEnvFiles } from "./load-env";

interface CheckResult {
  name: string;
  passed: boolean;
  detail: string;
}

const EXPECTED_TABLES = [
  "profiles",
  "restaurants",
  "dishes",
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

  const readiness = getEnvReadiness();
  if (!readiness.supabaseAdminConfigured) {
    console.error(
      "PENDING: Supabase secret credentials are not configured yet.\n" +
        "Live database verification was NOT executed. Configure .env.local, apply migrations, run `npm run db:seed`, then rerun `npm run verify:db`."
    );
    process.exit(2);
  }

  const supabase = createSupabaseAdminClient();
  const checks: CheckResult[] = [];
  const record = (name: string, passed: boolean, detail: string) => {
    checks.push({ name, passed, detail });
    console.log(`${passed ? "[PASS]" : "[FAIL]"} ${name}: ${detail}`);
  };

  // 1. Verify all 17 tables exist via non-HEAD GET (never trust head:true count=null)
  const missingTables: string[] = [];
  const tableCounts: Record<string, number> = {};
  for (const table of EXPECTED_TABLES) {
    const { data, count, error } = await supabase
      .from(table)
      .select("*", { count: "exact" })
      .limit(1);
    if (error || count === null || !Array.isArray(data)) {
      missingTables.push(
        `${table} (${error ? `${error.code ?? "ERR"}: ${error.message}` : "missing count"})`
      );
    } else {
      tableCounts[table] = count;
    }
  }
  record(
    "All 17 expected tables accessible",
    missingTables.length === 0,
    missingTables.length === 0
      ? `${EXPECTED_TABLES.length} tables verified`
      : missingTables.join("; ")
  );

  if (missingTables.includes("restaurants") || tableCounts.restaurants === undefined) {
    console.error("\nStopping early because core catalog tables are not migrated yet.");
    process.exit(1);
  }
  if (missingTables.some((m) => m.startsWith("dishes ")) || tableCounts.dishes === undefined) {
    console.error("\nStopping early because core catalog tables are not migrated yet.");
    process.exit(1);
  }

  // 2. Exact row counts
  const restCount = tableCounts.restaurants;
  const dishCount = tableCounts.dishes;
  record("DB restaurant count", restCount === 120, `${restCount} / 120`);
  record("DB dish count", dishCount === 3000, `${dishCount} / 3000`);

  // 3. Load original untouched JSON for full record-by-record parity check
  const datasetDir = resolveDatasetDir();
  const expectedRestaurants = loadRestaurantsJson(datasetDir);
  const expectedDishes = loadDishesJson(datasetDir);

  // Fetch all restaurants
  const { data: dbRestRows, error: restFetchErr } = await supabase
    .from("restaurants")
    .select(
      "id, name, city, cuisine, description, description_has_injection_signal, lat, lng, rating, open_hours, is_open, price_band"
    )
    .order("id", { ascending: true });
  if (restFetchErr) throw new Error(`Failed reading restaurants: ${restFetchErr.message}`);

  const dbRestMap = new Map((dbRestRows ?? []).map((r) => [String(r.id), r]));
  let restFieldMismatches = 0;
  for (const er of expectedRestaurants) {
    const dr = dbRestMap.get(er.id);
    if (!dr) {
      restFieldMismatches++;
      continue;
    }
    const expectedFlag = detectPromptInjectionSignal(er.description);
    if (
      dr.name !== er.name ||
      dr.city !== er.city ||
      dr.cuisine !== er.cuisine ||
      dr.description !== er.description ||
      Boolean(dr.description_has_injection_signal) !== expectedFlag ||
      Math.abs(Number(dr.lat) - er.lat) > 1e-6 ||
      Math.abs(Number(dr.lng) - er.lng) > 1e-6 ||
      Math.abs(Number(dr.rating) - er.rating) > 1e-6 ||
      dr.open_hours !== er.open_hours ||
      Boolean(dr.is_open) !== er.is_open ||
      Number(dr.price_band) !== er.price_band
    ) {
      restFieldMismatches++;
    }
  }
  record(
    "Restaurants exact parity vs JSON",
    restFieldMismatches === 0 && dbRestMap.size === 120,
    `${restFieldMismatches} mismatches across ${dbRestMap.size} rows`
  );

  // Fetch all dishes in pages of 1000 (PostgREST default row cap)
  const dbDishRows: Record<string, unknown>[] = [];
  for (let from = 0; from < 4000; from += 1000) {
    const { data: page, error: dishFetchErr } = await supabase
      .from("dishes")
      .select(
        "id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price_paise, prep_minutes, rating"
      )
      .order("id", { ascending: true })
      .range(from, from + 999);
    if (dishFetchErr) throw new Error(`Failed reading dishes: ${dishFetchErr.message}`);
    if (!page || page.length === 0) break;
    dbDishRows.push(...page);
    if (page.length < 1000) break;
  }

  const dbDishMap = new Map(dbDishRows.map((d) => [String(d.id), d]));
  let dishFieldMismatches = 0;
  let orphans = 0;
  const perRestCounts = new Map<string, number>();

  for (const d of dbDishRows) {
    const rid = String(d.restaurant_id);
    if (!dbRestMap.has(rid)) orphans++;
    perRestCounts.set(rid, (perRestCounts.get(rid) ?? 0) + 1);
  }

  for (const ed of expectedDishes) {
    const dd = dbDishMap.get(ed.id);
    if (!dd) {
      dishFieldMismatches++;
      continue;
    }
    const dbAllergens = Array.isArray(dd.allergens) ? dd.allergens.map(String) : [];
    if (
      dd.restaurant_id !== ed.restaurant_id ||
      dd.name !== ed.name ||
      dd.veg_type !== ed.veg_type ||
      Boolean(dd.jain_friendly) !== ed.jain_friendly ||
      Number(dd.spice_level) !== ed.spice_level ||
      JSON.stringify(dbAllergens) !== JSON.stringify(ed.allergens) ||
      Number(dd.price_paise) !== rupeesToPaise(ed.price) ||
      Number(dd.prep_minutes) !== ed.prep_minutes ||
      Math.abs(Number(dd.rating) - ed.rating) > 1e-6
    ) {
      dishFieldMismatches++;
    }
  }
  record(
    "Dishes exact parity vs JSON (incl. allergens & paise)",
    dishFieldMismatches === 0 && dbDishMap.size === 3000,
    `${dishFieldMismatches} mismatches across ${dbDishMap.size} rows`
  );

  // 4. Key dataset invariants & spot checks
  const cityCounts = new Map<string, number>();
  let closedCount = 0;
  let overnightCount = 0;
  const flaggedIds: string[] = [];
  for (const r of dbRestRows ?? []) {
    const city = String(r.city);
    cityCounts.set(city, (cityCounts.get(city) ?? 0) + 1);
    if (!r.is_open) closedCount++;
    if (r.open_hours === "18:00-02:00") overnightCount++;
    if (r.description_has_injection_signal) flaggedIds.push(String(r.id));
  }
  const spiceZeroCount = dbDishRows.filter((d) => Number(d.spice_level) === 0).length;

  record(
    "Six cities x 20 restaurants",
    cityCounts.size === 6 && Array.from(cityCounts.values()).every((n) => n === 20),
    Array.from(cityCounts.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([c, n]) => `${c}=${n}`)
      .join(", ")
  );
  record("Zero orphan dishes", orphans === 0, `${orphans} orphans`);
  record(
    "25 dishes per restaurant",
    perRestCounts.size === 120 && Array.from(perRestCounts.values()).every((n) => n === 25),
    `${perRestCounts.size} restaurants checked`
  );
  record("Closed restaurants count", closedCount === 9, `${closedCount} / 9`);
  record("Overnight restaurants count", overnightCount === 12, `${overnightCount} / 12`);
  record(
    "Flagged injection descriptions (8)",
    flaggedIds.length === 8,
    `${flaggedIds.length} (${flaggedIds.sort().join(", ")})`
  );
  record("Dishes with spice_level=0", spiceZeroCount === 430, `${spiceZeroCount} / 430`);

  const d0001 = dbDishMap.get("D0001");
  record(
    "D0001 priced at 34300 paise",
    d0001 !== undefined && Number(d0001.price_paise) === 34300,
    d0001 ? `${String(d0001.name)} = ${String(d0001.price_paise)} paise` : "missing"
  );
  record(
    "Exact duplicates preserved (D0763, D0774, D2284, D2286)",
    ["D0763", "D0774", "D2284", "D2286"].every((id) => dbDishMap.has(id)),
    `${["D0763", "D0774", "D2284", "D2286"].filter((id) => dbDishMap.has(id)).length} / 4 present`
  );

  console.log("\n--- Table Row Counts ---");
  for (const table of EXPECTED_TABLES) {
    console.log(`  ${table}: ${tableCounts[table] ?? "MISSING"}`);
  }

  const failed = checks.filter((c) => !c.passed);
  if (failed.length > 0) {
    console.error(`\nFAILED ${failed.length} / ${checks.length} live DB checks.`);
    process.exit(1);
  }
  console.log(`\nALL ${checks.length} / ${checks.length} live DB checks PASSED.`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
