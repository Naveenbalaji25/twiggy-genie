/**
 * Idempotent Supabase database seed script (Phase 1).
 *
 * SAFETY & INTEGRITY GUARANTEES:
 *   - Uses `upsert(..., { onConflict: "id" })` so re-running never duplicates rows.
 *   - Preserves EVERY original restaurant ID (R001..R120) and dish ID (D0001..D3000),
 *     including duplicate dish names/rows with distinct IDs.
 *   - Converts INR rupee dish prices to integer paise (`price * 100`).
 *   - Preserves raw untrusted restaurant descriptions verbatim and sets
 *     `description_has_injection_signal` for auditability.
 *   - Reads JSON source files strictly read-only; never modifies the dataset.
 *
 * Run: npm run db:seed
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

const DISH_BATCH_SIZE = 250;

async function main(): Promise<void> {
  loadLocalEnvFiles();

  const readiness = getEnvReadiness();
  if (!readiness.supabaseAdminConfigured) {
    console.error(
      "Supabase admin credentials are not configured yet.\n" +
        "Copy .env.example to .env.local and fill NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY, then rerun `npm run db:seed`."
    );
    process.exit(1);
  }

  const datasetDir = resolveDatasetDir();
  console.log(`Loading dataset (read-only) from: ${datasetDir}`);

  const restaurants = loadRestaurantsJson(datasetDir);
  const dishes = loadDishesJson(datasetDir);
  const supabase = createSupabaseAdminClient();

  const restaurantRows = restaurants.map((r) => ({
    id: r.id,
    name: r.name,
    city: r.city,
    cuisine: r.cuisine,
    description: r.description, // Raw untrusted data preserved verbatim
    description_has_injection_signal: detectPromptInjectionSignal(r.description),
    lat: r.lat,
    lng: r.lng,
    rating: r.rating,
    open_hours: r.open_hours,
    is_open: r.is_open,
    price_band: r.price_band,
  }));

  console.log(`Upserting ${restaurantRows.length} restaurants...`);
  const { error: restError } = await supabase
    .from("restaurants")
    .upsert(restaurantRows, { onConflict: "id" });
  if (restError) {
    throw new Error(`Failed to upsert restaurants: ${restError.message}`);
  }

  const dishRows = dishes.map((d) => ({
    id: d.id,
    restaurant_id: d.restaurant_id,
    name: d.name,
    veg_type: d.veg_type,
    jain_friendly: d.jain_friendly,
    spice_level: d.spice_level,
    allergens: d.allergens,
    price_paise: rupeesToPaise(d.price),
    prep_minutes: d.prep_minutes,
    rating: d.rating,
  }));

  console.log(`Upserting ${dishRows.length} dishes in batches of ${DISH_BATCH_SIZE}...`);
  for (let i = 0; i < dishRows.length; i += DISH_BATCH_SIZE) {
    const batch = dishRows.slice(i, i + DISH_BATCH_SIZE);
    const { error: dishError } = await supabase
      .from("dishes")
      .upsert(batch, { onConflict: "id" });
    if (dishError) {
      throw new Error(`Failed to upsert dishes batch ${i}-${i + batch.length}: ${dishError.message}`);
    }
  }

  const flaggedCount = restaurantRows.filter((r) => r.description_has_injection_signal).length;
  console.log(
    `Seed complete: ${restaurantRows.length} restaurants (${flaggedCount} flagged untrusted descriptions), ${dishRows.length} dishes.`
  );
  console.log("Run `npm run verify:db` to verify the live database contents.");
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
