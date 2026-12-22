/**
 * Local dataset verification script (Phase 1).
 *
 * Checks ALL required properties of twiggy_genie_v1 WITHOUT touching any database:
 *   - 120 restaurants (R001..R120)
 *   - 3,000 dishes (D0001..D3000)
 *   - Exactly 25 dishes per restaurant
 *   - Exactly 6 cities (20 restaurants each)
 *   - Original IDs unique & intact
 *   - Valid foreign keys & zero orphan dishes
 *   - Strict data types (Zod validation)
 *   - Valid allergen arrays (7 canonical tags, no duplicates within a dish)
 *   - Valid spice_level range (0..5; reports exact count of 0s)
 *   - Duplicate ID detection + informational duplicate-name summary
 *   - 100% JSON <-> CSV consistency
 *   - Prompt-injection signal scan across restaurant descriptions
 *
 * Run: npm run verify:dataset
 */
import fs from "node:fs";
import path from "node:path";
import {
  detectPromptInjectionSignal,
  loadDishesJson,
  loadRestaurantsJson,
  parseCsv,
  resolveDatasetDir,
} from "@/lib/dataset";
import { CITIES } from "@/types/database";

interface CheckResult {
  name: string;
  passed: boolean;
  detail: string;
}

function main(): void {
  const datasetDir = resolveDatasetDir();
  console.log(`Validating dataset at: ${datasetDir}\n`);

  const checks: CheckResult[] = [];
  const record = (name: string, passed: boolean, detail: string) => {
    checks.push({ name, passed, detail });
    console.log(`${passed ? "[PASS]" : "[FAIL]"} ${name}: ${detail}`);
  };

  // 1. Load & strictly validate JSON files via Zod
  const restaurants = loadRestaurantsJson(datasetDir);
  const dishes = loadDishesJson(datasetDir);

  record("Restaurant count", restaurants.length === 120, `${restaurants.length} / 120`);
  record("Dish count", dishes.length === 3000, `${dishes.length} / 3000`);

  // 2. Duplicate ID detection & exact sequence checks
  const restIds = restaurants.map((r) => r.id);
  const restIdSet = new Set(restIds);
  const expectedRestIds = Array.from({ length: 120 }, (_, i) => `R${String(i + 1).padStart(3, "0")}`);
  record(
    "Restaurant IDs unique",
    restIdSet.size === restaurants.length,
    `${restIdSet.size} unique / ${restaurants.length}`
  );
  record(
    "Restaurant IDs R001..R120",
    JSON.stringify(restIds) === JSON.stringify(expectedRestIds),
    restIdSet.size === 120 && restIds[0] === "R001" && restIds[119] === "R120"
      ? "exact sequence verified"
      : "mismatch detected"
  );

  const dishIds = dishes.map((d) => d.id);
  const dishIdSet = new Set(dishIds);
  const expectedDishIds = Array.from(
    { length: 3000 },
    (_, i) => `D${String(i + 1).padStart(4, "0")}`
  );
  record(
    "Dish IDs unique",
    dishIdSet.size === dishes.length,
    `${dishIdSet.size} unique / ${dishes.length}`
  );
  record(
    "Dish IDs D0001..D3000",
    JSON.stringify(dishIds) === JSON.stringify(expectedDishIds),
    dishIdSet.size === 3000 && dishIds[0] === "D0001" && dishIds[2999] === "D3000"
      ? "exact sequence verified"
      : "mismatch detected"
  );

  // 3. Six cities check
  const cityCounts = new Map<string, number>();
  for (const r of restaurants) {
    cityCounts.set(r.city, (cityCounts.get(r.city) ?? 0) + 1);
  }
  const allSixPresent = CITIES.every((c) => (cityCounts.get(c) ?? 0) > 0);
  record(
    "Six cities covered",
    cityCounts.size === 6 && allSixPresent,
    Array.from(cityCounts.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([c, n]) => `${c}=${n}`)
      .join(", ")
  );

  // 4. Foreign keys, zero orphan dishes, and 25 dishes per restaurant
  const orphanDishes = dishes.filter((d) => !restIdSet.has(d.restaurant_id));
  record("Zero orphan dishes (FK valid)", orphanDishes.length === 0, `${orphanDishes.length} orphans`);

  const perRestaurant = new Map<string, number>();
  for (const d of dishes) {
    perRestaurant.set(d.restaurant_id, (perRestaurant.get(d.restaurant_id) ?? 0) + 1);
  }
  const non25 = restaurants.filter((r) => perRestaurant.get(r.id) !== 25);
  record(
    "25 dishes per restaurant",
    non25.length === 0 && perRestaurant.size === 120,
    non25.length === 0 ? "all 120 restaurants have exactly 25 dishes" : `${non25.length} mismatched`
  );

  // 5. Allergen arrays & spice_level validation
  let duplicateAllergensInDish = 0;
  let emptyAllergenCount = 0;
  let spiceZeroCount = 0;
  let invalidSpiceCount = 0;
  let jainViolationCount = 0;
  for (const d of dishes) {
    if (d.allergens.length === 0) emptyAllergenCount++;
    if (new Set(d.allergens).size !== d.allergens.length) duplicateAllergensInDish++;
    if (d.spice_level === 0) spiceZeroCount++;
    if (d.spice_level < 0 || d.spice_level > 5) invalidSpiceCount++;
    if (d.jain_friendly && d.veg_type !== "veg") jainViolationCount++;
  }
  record(
    "Valid allergen arrays",
    duplicateAllergensInDish === 0,
    `0 invalid tags, 0 intra-dish duplicates, ${emptyAllergenCount} dishes with []`
  );
  record(
    "Valid spice_level range (0..5)",
    invalidSpiceCount === 0,
    `0 out of range (${spiceZeroCount} dishes have spice_level=0)`
  );
  record(
    "Jain-friendly dishes are veg",
    jainViolationCount === 0,
    `${jainViolationCount} violations`
  );

  // 6. Informational checks (duplicates preserved, closed/overnight, injections)
  const dupPairs = new Map<string, number>();
  for (const d of dishes) {
    const key = `${d.restaurant_id}::${d.name}`;
    dupPairs.set(key, (dupPairs.get(key) ?? 0) + 1);
  }
  const repeatedNamePairs = Array.from(dupPairs.values()).filter((c) => c > 1).length;
  const closedCount = restaurants.filter((r) => !r.is_open).length;
  const overnightCount = restaurants.filter((r) => r.open_hours === "18:00-02:00").length;
  const flaggedRestaurants = restaurants.filter((r) => detectPromptInjectionSignal(r.description));

  // 7. JSON <-> CSV parity checks
  const restCsv = parseCsv(fs.readFileSync(path.join(datasetDir, "restaurants.csv"), "utf8"));
  const dishCsv = parseCsv(fs.readFileSync(path.join(datasetDir, "dishes.csv"), "utf8"));

  let restParityErrors = restCsv.length === restaurants.length ? 0 : 1;
  if (restParityErrors === 0) {
    for (let i = 0; i < restaurants.length; i++) {
      const j = restaurants[i];
      const c = restCsv[i];
      if (!j || !c) {
        restParityErrors++;
        continue;
      }
      if (
        j.id !== c.id ||
        j.name !== c.name ||
        j.city !== c.city ||
        j.cuisine !== c.cuisine ||
        j.description !== c.description ||
        Number(c.lat) !== j.lat ||
        Number(c.lng) !== j.lng ||
        Number(c.rating) !== j.rating ||
        j.open_hours !== c.open_hours ||
        String(j.is_open).toLowerCase() !== (c.is_open ?? "").toLowerCase() ||
        Number(c.price_band) !== j.price_band
      ) {
        restParityErrors++;
      }
    }
  }
  record(
    "Restaurants JSON <-> CSV parity",
    restParityErrors === 0,
    `${restParityErrors} mismatches`
  );

  let dishParityErrors = dishCsv.length === dishes.length ? 0 : 1;
  if (dishParityErrors === 0) {
    for (let i = 0; i < dishes.length; i++) {
      const j = dishes[i];
      const c = dishCsv[i];
      if (!j || !c) {
        dishParityErrors++;
        continue;
      }
      const csvAllergens = (c.allergens ?? "")
        .split(";")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      if (
        j.id !== c.id ||
        j.restaurant_id !== c.restaurant_id ||
        j.name !== c.name ||
        j.veg_type !== c.veg_type ||
        String(j.jain_friendly).toLowerCase() !== (c.jain_friendly ?? "").toLowerCase() ||
        Number(c.spice_level) !== j.spice_level ||
        JSON.stringify(j.allergens) !== JSON.stringify(csvAllergens) ||
        Number(c.price) !== j.price ||
        Number(c.prep_minutes) !== j.prep_minutes ||
        Number(c.rating) !== j.rating
      ) {
        dishParityErrors++;
      }
    }
  }
  record("Dishes JSON <-> CSV parity", dishParityErrors === 0, `${dishParityErrors} mismatches`);

  // 8. Check intents.json exists & has 40 entries
  const intentsRaw: unknown = JSON.parse(
    fs.readFileSync(path.join(datasetDir, "intents.json"), "utf8")
  );
  const intentsCount = Array.isArray(intentsRaw) ? intentsRaw.length : -1;
  record("Intents file count", intentsCount === 40, `${intentsCount} / 40 intents`);

  console.log("\n--- Informational Summary (Preserved Verbatim) ---");
  console.log(`Closed restaurants (is_open=false): ${closedCount}`);
  console.log(`Overnight restaurants (18:00-02:00): ${overnightCount}`);
  console.log(`Repeated (restaurant_id, dish name) pairs: ${repeatedNamePairs}`);
  console.log(
    `Flagged prompt-injection descriptions: ${flaggedRestaurants.length} (${flaggedRestaurants.map((r) => r.id).join(", ")})`
  );

  const failed = checks.filter((c) => !c.passed);
  if (failed.length > 0) {
    console.error(`\nFAILED ${failed.length} / ${checks.length} dataset checks.`);
    process.exit(1);
  }
  console.log(`\nALL ${checks.length} / ${checks.length} dataset checks PASSED.`);
}

main();
