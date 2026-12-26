import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { paiseToRupees, rupeesToPaise } from "@/lib/currency";
import { AppError } from "@/lib/domain/errors";
import { evaluateRestaurantAvailability } from "@/lib/domain/hours";
import { calculateDeliveryEta, haversineDistanceKm } from "@/lib/domain/pricing";
import {
  ALLERGEN_SAFETY_DISCLAIMER,
  combineAllergens,
  evaluateDishSafety,
  resolveEffectiveBudget,
  resolveEffectiveDiet,
} from "@/lib/domain/safety";
import { toDishDTO, toSafeRestaurantDTO, type DishDTO, type SafeRestaurantDTO } from "@/lib/domain/sanitizer";
import type { DishRow, ProfileRow, RestaurantRow, UserDiet } from "@/types/database";

export interface RestaurantSearchInput {
  city?: string;
  query?: string;
  cuisine?: string;
  diet?: UserDiet;
  extraAllergens?: string[];
  maxPriceInr?: number;
  minRating?: number;
  maxSpiceLevel?: number;
  minSpiceLevel?: number;
  maxEtaMinutes?: number;
  openOnly?: boolean;
  enforceOperatingHours?: boolean;
  atTime?: string;
  sortBy?: "rating" | "eta" | "price" | "name";
  page?: number;
  pageSize?: number;
  allowExceedDefaultBudget?: boolean;
}

export interface SafeRestaurantSearchItem extends SafeRestaurantDTO {
  distance_km: number;
  estimated_eta_minutes: number | null;
  accepts_orders: boolean;
  within_operating_hours_ist: boolean;
  is_overnight: boolean;
  availability_reason: string;
  matching_safe_dish_count: number;
  min_safe_dish_price_paise: number | null;
  min_safe_dish_price_inr: number | null;
  matching_dishes_preview: DishDTO[];
}

export interface RestaurantSearchResult {
  city: string;
  effective_diet: UserDiet;
  diet_relaxation_blocked: boolean;
  tracked_allergens: string[];
  untracked_allergens: string[];
  effective_budget_paise: number | null;
  effective_budget_inr: number | null;
  requires_default_budget_confirmation: boolean;
  availability_policy: string;
  empty_reason:
    | null
    | "NO_CUISINE_IN_CITY"
    | "NO_OPEN_RESTAURANTS"
    | "ALL_FILTERED_BY_SAFETY_OR_BUDGET"
    | "NO_NAME_MATCH"
    | "NO_ETA_MATCH";
  warnings: string[];
  safety_disclaimer: string;
  page: number;
  page_size: number;
  total: number;
  restaurants: SafeRestaurantSearchItem[];
}

const AVAILABILITY_POLICY_NOTE =
  "is_open=false always blocks orders. Overnight windows (e.g., 18:00-02:00 IST) are evaluated accurately in IST. By default, is_open=true restaurants stay orderable outside scheduled hours so off-hour evaluation works; pass enforceOperatingHours=true or atTime=HH:MM for strict schedule filtering.";

async function fetchAllDishesForRestaurants(restaurantIds: string[]): Promise<DishRow[]> {
  if (restaurantIds.length === 0) return [];
  const admin = createSupabaseAdminClient();
  const rows: DishRow[] = [];
  const pageSize = 1000;

  for (let from = 0; from < restaurantIds.length * 30 + pageSize; from += pageSize) {
    const { data, error } = await admin
      .from("dishes")
      .select("*")
      .in("restaurant_id", restaurantIds)
      .order("id", { ascending: true })
      .range(from, from + pageSize - 1);

    if (error) {
      throw new AppError(500, "DISH_QUERY_FAILED", "Failed to load menu items.");
    }
    if (!data || data.length === 0) break;
    rows.push(...(data as DishRow[]));
    if (data.length < pageSize) break;
  }

  return rows;
}

/**
 * Shared restaurant search service (REST API + future MCP `search_restaurants` + Agent).
 * Enforces user diet, merged allergens, budget, availability, ETA, and untrusted-text redaction.
 */
export async function searchRestaurants(
  profile: ProfileRow,
  input: RestaurantSearchInput = {}
): Promise<RestaurantSearchResult> {
  const admin = createSupabaseAdminClient();
  const targetCity = (input.city?.trim() || profile.city).trim();
  const { effectiveDiet, attemptedRelaxation } = resolveEffectiveDiet(profile.diet, input.diet);
  const allergensResult = combineAllergens(profile.allergens, input.extraAllergens ?? []);

  const requestBudgetPaise =
    input.maxPriceInr !== undefined ? rupeesToPaise(input.maxPriceInr) : undefined;
  const budgetResolution = resolveEffectiveBudget(
    profile.default_budget_paise,
    requestBudgetPaise,
    Boolean(input.allowExceedDefaultBudget)
  );

  const warnings: string[] = [...allergensResult.warnings];
  if (attemptedRelaxation) {
    warnings.push(
      `Your saved dietary restriction (${profile.diet}) cannot be relaxed automatically. Showing ${effectiveDiet}-safe options only.`
    );
  }
  if (budgetResolution.requiresDefaultChangeConfirmation) {
    warnings.push(
      `Requested budget exceeds your saved default budget (${paiseToRupees(profile.default_budget_paise ?? 0)} INR). Keeping saved default limit until you confirm changing it.`
    );
  }

  // Fetch all restaurants in target city first so we can explain honest empty_reasons
  const { data: cityRestaurantsRaw, error: restErr } = await admin
    .from("restaurants")
    .select("*")
    .ilike("city", targetCity)
    .order("id", { ascending: true });

  if (restErr) {
    throw new AppError(500, "RESTAURANT_QUERY_FAILED", "Failed to search restaurants.");
  }

  const cityRestaurants = (cityRestaurantsRaw ?? []) as RestaurantRow[];
  const page = Math.max(1, input.page ?? 1);
  const pageSize = Math.min(50, Math.max(1, input.pageSize ?? 12));

  const cuisineFilter = input.cuisine?.trim().toLowerCase();
  const nameFilter = input.query?.trim().toLowerCase();
  const openOnly = input.openOnly ?? true;
  const enforceHours = Boolean(input.enforceOperatingHours || input.atTime);

  let candidates = cityRestaurants;
  let emptyReason: RestaurantSearchResult["empty_reason"] = null;

  if (cuisineFilter) {
    candidates = candidates.filter((r) => r.cuisine.toLowerCase().includes(cuisineFilter));
    if (candidates.length === 0) {
      emptyReason = "NO_CUISINE_IN_CITY";
    }
  }

  // Evaluate availability before filtering name/rating
  const withAvailability = candidates.map((restaurant) => ({
    restaurant,
    availability: evaluateRestaurantAvailability(restaurant, {
      atTime: input.atTime,
      enforceOperatingHours: enforceHours,
    }),
  }));

  let available = openOnly
    ? withAvailability.filter((x) => x.availability.acceptsOrders)
    : withAvailability;

  if (available.length === 0 && !emptyReason && candidates.length > 0) {
    emptyReason = "NO_OPEN_RESTAURANTS";
  }

  if (input.minRating !== undefined) {
    available = available.filter((x) => Number(x.restaurant.rating) >= (input.minRating ?? 0));
  }

  const restaurantIds = available.map((x) => x.restaurant.id);
  const allDishes = await fetchAllDishesForRestaurants(restaurantIds);

  const dishesByRest = new Map<string, DishRow[]>();
  for (const dish of allDishes) {
    const bucket = dishesByRest.get(dish.restaurant_id) ?? [];
    bucket.push(dish);
    dishesByRest.set(dish.restaurant_id, bucket);
  }

  const items: SafeRestaurantSearchItem[] = [];
  let matchedAnyNameOrCuisine = false;

  for (const { restaurant, availability } of available) {
    const restDishes = dishesByRest.get(restaurant.id) ?? [];
    const restMatchesQuery =
      !nameFilter ||
      restaurant.name.toLowerCase().includes(nameFilter) ||
      restaurant.cuisine.toLowerCase().includes(nameFilter);

    const safeDishes = restDishes.filter((dish) => {
      const safety = evaluateDishSafety(dish, effectiveDiet, allergensResult);
      if (!safety.safe) return false;
      if (
        budgetResolution.effectiveBudgetPaise !== null &&
        dish.price_paise > budgetResolution.effectiveBudgetPaise
      ) {
        return false;
      }
      if (input.maxSpiceLevel !== undefined && dish.spice_level > input.maxSpiceLevel) {
        return false;
      }
      if (input.minSpiceLevel !== undefined && dish.spice_level < input.minSpiceLevel) {
        return false;
      }
      if (!restMatchesQuery && nameFilter && !dish.name.toLowerCase().includes(nameFilter)) {
        return false;
      }
      return true;
    });

    const anyNameHit =
      !nameFilter ||
      restMatchesQuery ||
      restDishes.some((d) => d.name.toLowerCase().includes(nameFilter));
    if (anyNameHit) matchedAnyNameOrCuisine = true;

    if (safeDishes.length === 0) continue;

    const distanceKm = haversineDistanceKm(
      profile.address_lat,
      profile.address_lng,
      restaurant.lat,
      restaurant.lng
    );

    const bestPrep = Math.min(...safeDishes.map((d) => d.prep_minutes));
    const etaInfo = calculateDeliveryEta([bestPrep], distanceKm);

    const withinEtaDishes = input.maxEtaMinutes === undefined ? safeDishes : safeDishes.filter(
        (d) => calculateDeliveryEta([d.prep_minutes], distanceKm).etaMinutes <= (input.maxEtaMinutes ?? 999)
      );
    if (withinEtaDishes.length === 0) continue;

    const sortedSafe = [...withinEtaDishes].sort((a, b) => a.price_paise - b.price_paise);
    const minPricePaise = sortedSafe[0]?.price_paise ?? null;
    const safeDto = toSafeRestaurantDTO(restaurant);

    items.push({
      ...safeDto,
      distance_km: distanceKm,
      estimated_eta_minutes: etaInfo.etaMinutes,
      accepts_orders: availability.acceptsOrders,
      within_operating_hours_ist: availability.withinOperatingHoursIst,
      is_overnight: availability.isOvernight,
      availability_reason: availability.reason,
      matching_safe_dish_count: withinEtaDishes.length,
      min_safe_dish_price_paise: minPricePaise,
      min_safe_dish_price_inr: minPricePaise !== null ? paiseToRupees(minPricePaise) : null,
      matching_dishes_preview: sortedSafe.slice(0, 3).map(toDishDTO),
    });
  }

  if (items.length === 0 && !emptyReason) {
    if (nameFilter && !matchedAnyNameOrCuisine) {
      emptyReason = "NO_NAME_MATCH";
    } else if (input.maxEtaMinutes !== undefined) {
      emptyReason = "NO_ETA_MATCH";
    } else {
      emptyReason = "ALL_FILTERED_BY_SAFETY_OR_BUDGET";
    }
  }

  // Deterministic sorting
  const sortBy = input.sortBy ?? "rating";
  items.sort((a, b) => {
    if (sortBy === "eta") {
      return (a.estimated_eta_minutes ?? 9999) - (b.estimated_eta_minutes ?? 9999);
    }
    if (sortBy === "price") {
      return (a.min_safe_dish_price_paise ?? 9999999) - (b.min_safe_dish_price_paise ?? 9999999);
    }
    if (sortBy === "name") {
      return a.name.localeCompare(b.name);
    }
    return b.rating - a.rating || a.name.localeCompare(b.name);
  });

  const total = items.length;
  const start = (page - 1) * pageSize;
  const paginated = items.slice(start, start + pageSize);

  return {
    city: targetCity,
    effective_diet: effectiveDiet,
    diet_relaxation_blocked: attemptedRelaxation,
    tracked_allergens: allergensResult.tracked,
    untracked_allergens: allergensResult.untracked,
    effective_budget_paise: budgetResolution.effectiveBudgetPaise,
    effective_budget_inr:
      budgetResolution.effectiveBudgetPaise !== null
        ? paiseToRupees(budgetResolution.effectiveBudgetPaise)
        : null,
    requires_default_budget_confirmation: budgetResolution.requiresDefaultChangeConfirmation,
    availability_policy: AVAILABILITY_POLICY_NOTE,
    empty_reason: emptyReason,
    warnings,
    safety_disclaimer: ALLERGEN_SAFETY_DISCLAIMER,
    page,
    page_size: pageSize,
    total,
    restaurants: paginated,
  };
}

export interface MenuDishItem extends DishDTO {
  is_safe_for_user: boolean;
  safety_reasons: string[];
  safety_warnings: string[];
  estimated_eta_minutes: number;
}

export interface RestaurantMenuResult {
  restaurant: SafeRestaurantDTO & {
    distance_km: number;
    accepts_orders: boolean;
    within_operating_hours_ist: boolean;
    is_overnight: boolean;
    availability_reason: string;
  };
  effective_diet: UserDiet;
  tracked_allergens: string[];
  untracked_allergens: string[];
  safety_disclaimer: string;
  availability_policy: string;
  total_dishes: number;
  safe_dishes_count: number;
  dishes: MenuDishItem[];
}

/**
 * Retrieve a restaurant's menu preserving EVERY original dish ID and duplicate dish name.
 * Evaluates safety flags for the authenticated user without hiding catalog transparency.
 */
export async function getMenu(
  profile: ProfileRow,
  restaurantId: string,
  options?: {
    safeOnly?: boolean;
    extraAllergens?: string[];
    diet?: UserDiet;
    maxPriceInr?: number;
    maxSpiceLevel?: number;
    atTime?: string;
    enforceOperatingHours?: boolean;
  }
): Promise<RestaurantMenuResult> {
  const admin = createSupabaseAdminClient();
  const normalizedId = restaurantId.trim().toUpperCase();

  const { data: restRow, error: restErr } = await admin
    .from("restaurants")
    .select("*")
    .eq("id", normalizedId)
    .maybeSingle();

  if (restErr) {
    throw new AppError(500, "RESTAURANT_LOOKUP_FAILED", "Failed to load restaurant.");
  }
  if (!restRow) {
    throw new AppError(404, "RESTAURANT_NOT_FOUND", `Restaurant ${normalizedId} was not found.`);
  }

  const restaurant = restRow as RestaurantRow;
  const { data: dishRows, error: dishErr } = await admin
    .from("dishes")
    .select("*")
    .eq("restaurant_id", normalizedId)
    .order("id", { ascending: true });

  if (dishErr) {
    throw new AppError(500, "MENU_LOOKUP_FAILED", "Failed to load restaurant menu.");
  }

  const { effectiveDiet } = resolveEffectiveDiet(profile.diet, options?.diet);
  const allergensResult = combineAllergens(profile.allergens, options?.extraAllergens ?? []);
  const distanceKm = haversineDistanceKm(
    profile.address_lat,
    profile.address_lng,
    restaurant.lat,
    restaurant.lng
  );
  const availability = evaluateRestaurantAvailability(restaurant, {
    atTime: options?.atTime,
    enforceOperatingHours: Boolean(options?.enforceOperatingHours || options?.atTime),
  });

  const maxPricePaise =
    options?.maxPriceInr !== undefined ? rupeesToPaise(options.maxPriceInr) : undefined;

  let items: MenuDishItem[] = ((dishRows ?? []) as DishRow[]).map((d) => {
    const safety = evaluateDishSafety(d, effectiveDiet, allergensResult);
    const eta = calculateDeliveryEta([d.prep_minutes], distanceKm);
    return {
      ...toDishDTO(d),
      is_safe_for_user: safety.safe,
      safety_reasons: safety.reasons,
      safety_warnings: safety.warnings,
      estimated_eta_minutes: eta.etaMinutes,
    };
  });

  const totalDishes = items.length;
  const safeDishesCount = items.filter((i) => i.is_safe_for_user).length;

  if (options?.safeOnly) {
    items = items.filter((i) => i.is_safe_for_user);
  }
  if (maxPricePaise !== undefined) {
    items = items.filter((i) => i.price_paise <= maxPricePaise);
  }
  if (options?.maxSpiceLevel !== undefined) {
    items = items.filter((i) => i.spice_level <= (options.maxSpiceLevel ?? 5));
  }

  return {
    restaurant: {
      ...toSafeRestaurantDTO(restaurant),
      distance_km: distanceKm,
      accepts_orders: availability.acceptsOrders,
      within_operating_hours_ist: availability.withinOperatingHoursIst,
      is_overnight: availability.isOvernight,
      availability_reason: availability.reason,
    },
    effective_diet: effectiveDiet,
    tracked_allergens: allergensResult.tracked,
    untracked_allergens: allergensResult.untracked,
    safety_disclaimer: ALLERGEN_SAFETY_DISCLAIMER,
    availability_policy: AVAILABILITY_POLICY_NOTE,
    total_dishes: totalDishes,
    safe_dishes_count: safeDishesCount,
    dishes: items,
  };
}

/** Suggest safe alternatives from the same restaurant (or same city) when a dish is blocked. */
export async function findSafeAlternatives(
  profile: ProfileRow,
  restaurantId: string,
  excludedDishId: string,
  extraAllergens: string[] = [],
  limit = 4
): Promise<DishDTO[]> {
  const admin = createSupabaseAdminClient();
  const allergensResult = combineAllergens(profile.allergens, extraAllergens);

  const { data: sameRestDishes } = await admin
    .from("dishes")
    .select("*")
    .eq("restaurant_id", restaurantId)
    .neq("id", excludedDishId)
    .order("rating", { ascending: false });

  const safeSameRest = ((sameRestDishes ?? []) as DishRow[]).filter(
    (d) => evaluateDishSafety(d, profile.diet, allergensResult).safe
  );

  if (safeSameRest.length > 0) {
    return safeSameRest.slice(0, limit).map(toDishDTO);
  }

  // Fallback: open restaurants in the user's city
  const { data: openRests } = await admin
    .from("restaurants")
    .select("id")
    .ilike("city", profile.city)
    .eq("is_open", true)
    .limit(10);

  const openIds = (openRests ?? []).map((r) => String(r.id));
  if (openIds.length === 0) return [];

  const { data: cityDishes } = await admin
    .from("dishes")
    .select("*")
    .in("restaurant_id", openIds)
    .order("rating", { ascending: false })
    .limit(100);

  return ((cityDishes ?? []) as DishRow[])
    .filter((d) => evaluateDishSafety(d, profile.diet, allergensResult).safe)
    .slice(0, limit)
    .map(toDishDTO);
}
