import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { paiseToRupees } from "@/lib/currency";
import { AppError } from "@/lib/domain/errors";

/**
 * G2 — Persistent Soft Preference Memory (backed by existing `public.user_preferences`).
 *
 * SAFETY & INTEGRITY GUARANTEES:
 *   1. Soft ranking/personalization hints ONLY — NEVER modifies `profiles.diet`,
 *      `profiles.allergens`, or `profiles.default_budget_paise`.
 *   2. Idempotent by construction: `recomputeUserPreferences(userId)` derives
 *      totals strictly from persisted non-CANCELLED `orders` + `order_items`
 *      so replayed placements or duplicate calls NEVER double-count.
 *   3. Cancelled orders are automatically excluded/reconciled on cancel.
 *   4. Users can inspect and reset their learned preferences at any time.
 */

export interface LearnedUserPreferences {
  user_id: string;
  preferred_cuisines: string[];
  favorite_dish_ids: string[];
  favorite_dishes: Array<{ id: string; name: string; count: number }>;
  preferred_spice_level: number | null;
  avg_order_paise: number | null;
  avg_order_inr: number | null;
  last_ordered_restaurant_id: string | null;
  last_ordered_restaurant_name: string | null;
  order_count: number;
  updated_at: string | null;
  policy_note: string;
}

const PREFERENCE_POLICY_NOTE =
  "Learned preferences are soft personalization hints from your non-cancelled orders. Your explicit diet, allergen exclusions, and budget always take priority.";

function emptyPreferences(userId: string): LearnedUserPreferences {
  return {
    user_id: userId,
    preferred_cuisines: [],
    favorite_dish_ids: [],
    favorite_dishes: [],
    preferred_spice_level: null,
    avg_order_paise: null,
    avg_order_inr: null,
    last_ordered_restaurant_id: null,
    last_ordered_restaurant_name: null,
    order_count: 0,
    updated_at: null,
    policy_note: PREFERENCE_POLICY_NOTE,
  };
}

/**
 * Pure aggregation helper (exported for deterministic unit tests).
 */
export function aggregatePreferencesFromOrders(params: {
  orders: Array<{ id: string; restaurant_id: string; total_paise: number; status: string; created_at: string }>;
  orderItems: Array<{ order_id: string; dish_id: string; quantity: number }>;
  restaurantsById: Map<string, { cuisine: string; name: string }>;
  dishesById: Map<string, { spice_level: number; name: string }>;
}): {
  preferred_cuisines: string[];
  favorite_dish_ids: string[];
  preferred_spice_level: number | null;
  avg_order_paise: number | null;
  last_ordered_restaurant_id: string | null;
  order_count: number;
} {
  const activeOrders = params.orders
    .filter((o) => o.status !== "CANCELLED")
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

  if (activeOrders.length === 0) {
    return {
      preferred_cuisines: [],
      favorite_dish_ids: [],
      preferred_spice_level: null,
      avg_order_paise: null,
      last_ordered_restaurant_id: null,
      order_count: 0,
    };
  }

  const activeIds = new Set(activeOrders.map((o) => o.id));
  const cuisineCounts = new Map<string, number>();
  let totalPaiseSum = 0;

  for (const order of activeOrders) {
    totalPaiseSum += Number(order.total_paise);
    const rest = params.restaurantsById.get(order.restaurant_id);
    if (rest?.cuisine) {
      cuisineCounts.set(rest.cuisine, (cuisineCounts.get(rest.cuisine) ?? 0) + 1);
    }
  }

  const dishQtyCounts = new Map<string, number>();
  let spiceWeightedSum = 0;
  let spiceWeightTotal = 0;

  for (const item of params.orderItems) {
    if (!activeIds.has(item.order_id)) continue;
    const qty = Math.max(0, Number(item.quantity));
    if (qty === 0) continue;
    dishQtyCounts.set(item.dish_id, (dishQtyCounts.get(item.dish_id) ?? 0) + qty);
    const dish = params.dishesById.get(item.dish_id);
    if (dish && Number.isFinite(dish.spice_level)) {
      spiceWeightedSum += dish.spice_level * qty;
      spiceWeightTotal += qty;
    }
  }

  const preferredCuisines = Array.from(cuisineCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([cuisine]) => cuisine);

  const favoriteDishIds = Array.from(dishQtyCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 8)
    .map(([dishId]) => dishId);

  const preferredSpice =
    spiceWeightTotal > 0
      ? Math.max(0, Math.min(5, Math.round(spiceWeightedSum / spiceWeightTotal)))
      : null;

  return {
    preferred_cuisines: preferredCuisines,
    favorite_dish_ids: favoriteDishIds,
    preferred_spice_level: preferredSpice,
    avg_order_paise: Math.round(totalPaiseSum / activeOrders.length),
    last_ordered_restaurant_id: activeOrders[0]?.restaurant_id ?? null,
    order_count: activeOrders.length,
  };
}

/**
 * Recompute & upsert `public.user_preferences` idempotently from persisted
 * non-cancelled orders for `userId`. Safe to run repeatedly or after cancels.
 */
export async function recomputeUserPreferences(userId: string): Promise<LearnedUserPreferences> {
  const admin = createSupabaseAdminClient();
  // The reset watermark lives in the existing server-only audit table.
  // Otherwise the next order would relearn all previously forgotten orders.
  const { data: marker, error: markerError } = await admin.from("audit_logs")
    .select("created_at").eq("user_id", userId).eq("event_type", "preferences_reset")
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (markerError) throw new AppError(500, "PREFERENCES_READ_FAILED", "Cannot verify the last reset.");
  const orderQuery = admin
    .from("orders")
    .select("id, restaurant_id, total_paise, status, created_at")
    .eq("user_id", userId)
    .neq("status", "CANCELLED")
    .order("created_at", { ascending: false })
    .limit(200);
  if (marker) orderQuery.gt("created_at", marker.created_at);
  const { data: orderRows, error: ordErr } = await orderQuery;

  if (ordErr) {
    throw new AppError(500, "PREFERENCES_RECOMPUTE_FAILED", "Failed to read order history.");
  }

  const orders = (orderRows ?? []).map((r) => ({
    id: String(r.id),
    restaurant_id: String(r.restaurant_id),
    total_paise: Number(r.total_paise),
    status: String(r.status),
    created_at: String(r.created_at),
  }));

  if (orders.length === 0) {
    const { error: upErr } = await admin.from("user_preferences").upsert(
      {
        user_id: userId,
        preferred_cuisines: [],
        favorite_dish_ids: [],
        preferred_spice_level: null,
        avg_order_paise: null,
        last_ordered_restaurant_id: null,
        order_count: 0,
      },
      { onConflict: "user_id" }
    );
    if (upErr) {
      throw new AppError(500, "PREFERENCES_SAVE_FAILED", upErr.message);
    }
    return emptyPreferences(userId);
  }

  const orderIds = orders.map((o) => o.id);
  const restIds = Array.from(new Set(orders.map((o) => o.restaurant_id)));

  const [{ data: itemRows, error: itemError }, { data: restRows, error: restError }] = await Promise.all([
    admin.from("order_items").select("order_id, dish_id, quantity").in("order_id", orderIds),
    admin.from("restaurants").select("id, cuisine, name").in("id", restIds),
  ]);

  if (itemError || restError) throw new AppError(500, "PREFERENCES_READ_FAILED", "Unable to load order details.");
  const orderItems = (itemRows ?? []).map((i) => ({
    order_id: String(i.order_id),
    dish_id: String(i.dish_id),
    quantity: Number(i.quantity),
  }));
  const dishIds = Array.from(new Set(orderItems.map((i) => i.dish_id)));
  const { data: dishRows, error: dishError } = dishIds.length
    ? await admin.from("dishes").select("id, spice_level, name").in("id", dishIds)
    : { data: [] as Array<Record<string, unknown>>, error: null };
  if (dishError) throw new AppError(500, "PREFERENCES_READ_FAILED", "Unable to load dishes.");

  const restaurantsById = new Map<string, { cuisine: string; name: string }>();
  for (const r of restRows ?? []) {
    restaurantsById.set(String(r.id), { cuisine: String(r.cuisine), name: String(r.name) });
  }

  const dishesById = new Map<string, { spice_level: number; name: string }>();
  for (const d of dishRows ?? []) {
    dishesById.set(String(d.id), { spice_level: Number(d.spice_level), name: String(d.name) });
  }

  const agg = aggregatePreferencesFromOrders({
    orders,
    orderItems,
    restaurantsById,
    dishesById,
  });

  const { data: saved, error: saveErr } = await admin
    .from("user_preferences")
    .upsert(
      {
        user_id: userId,
        preferred_cuisines: agg.preferred_cuisines,
        favorite_dish_ids: agg.favorite_dish_ids,
        preferred_spice_level: agg.preferred_spice_level,
        avg_order_paise: agg.avg_order_paise,
        last_ordered_restaurant_id: agg.last_ordered_restaurant_id,
        order_count: agg.order_count,
      },
      { onConflict: "user_id" }
    )
    .select("*")
    .single();

  if (saveErr) {
    throw new AppError(500, "PREFERENCES_SAVE_FAILED", saveErr.message);
  }

  const countsByDish = new Map<string, number>();
  for (const item of orderItems) {
    countsByDish.set(item.dish_id, (countsByDish.get(item.dish_id) ?? 0) + item.quantity);
  }

  return {
    user_id: userId,
    preferred_cuisines: agg.preferred_cuisines,
    favorite_dish_ids: agg.favorite_dish_ids,
    favorite_dishes: agg.favorite_dish_ids.map((id) => ({
      id,
      name: dishesById.get(id)?.name ?? id,
      count: countsByDish.get(id) ?? 0,
    })),
    preferred_spice_level: agg.preferred_spice_level,
    avg_order_paise: agg.avg_order_paise,
    avg_order_inr: agg.avg_order_paise !== null ? paiseToRupees(agg.avg_order_paise) : null,
    last_ordered_restaurant_id: agg.last_ordered_restaurant_id,
    last_ordered_restaurant_name: agg.last_ordered_restaurant_id
      ? restaurantsById.get(agg.last_ordered_restaurant_id)?.name ?? null
      : null,
    order_count: agg.order_count,
    updated_at: saved?.updated_at ? String(saved.updated_at) : new Date().toISOString(),
    policy_note: PREFERENCE_POLICY_NOTE,
  };
}

export async function getUserPreferences(userId: string): Promise<LearnedUserPreferences> {
  const admin = createSupabaseAdminClient();
  const { data, error } = await admin
    .from("user_preferences")
    .select("*")
    .eq("user_id", userId)
    .maybeSingle();

  if (error) {
    throw new AppError(500, "PREFERENCES_READ_FAILED", "Failed to load preferences.");
  }
  if (!data) return emptyPreferences(userId);

  const favIds: string[] = Array.isArray(data.favorite_dish_ids)
    ? data.favorite_dish_ids.map(String)
    : [];
  const lastRestId = data.last_ordered_restaurant_id
    ? String(data.last_ordered_restaurant_id)
    : null;

  const [{ data: dishRows }, { data: restRow }] = await Promise.all([
    favIds.length
      ? admin.from("dishes").select("id, name").in("id", favIds)
      : Promise.resolve({ data: [] as Array<Record<string, unknown>> }),
    lastRestId
      ? admin.from("restaurants").select("name").eq("id", lastRestId).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);

  const dishNames = new Map<string, string>();
  for (const d of dishRows ?? []) {
    dishNames.set(String(d.id), String(d.name));
  }

  const avgPaise =
    typeof data.avg_order_paise === "number" ? Number(data.avg_order_paise) : null;

  return {
    user_id: userId,
    preferred_cuisines: Array.isArray(data.preferred_cuisines)
      ? data.preferred_cuisines.map(String)
      : [],
    favorite_dish_ids: favIds,
    favorite_dishes: favIds.map((id) => ({
      id,
      name: dishNames.get(id) ?? id,
      count: 0,
    })),
    preferred_spice_level:
      typeof data.preferred_spice_level === "number"
        ? Number(data.preferred_spice_level)
        : null,
    avg_order_paise: avgPaise,
    avg_order_inr: avgPaise !== null ? paiseToRupees(avgPaise) : null,
    last_ordered_restaurant_id: lastRestId,
    last_ordered_restaurant_name: restRow?.name ? String(restRow.name) : null,
    order_count: Number(data.order_count ?? 0),
    updated_at: data.updated_at ? String(data.updated_at) : null,
    policy_note: PREFERENCE_POLICY_NOTE,
  };
}

export async function resetUserPreferences(userId: string): Promise<LearnedUserPreferences> {
  const admin = createSupabaseAdminClient();
  const { error: markerError } = await admin.from("audit_logs").insert({
    actor: "user", user_id: userId, event_type: "preferences_reset", resource_type: "user_preferences",
  });
  if (markerError) throw new AppError(500, "PREFERENCES_RESET_FAILED", "Unable to record reset.");
  const { error } = await admin.from("user_preferences").delete().eq("user_id", userId);
  if (error) {
    throw new AppError(500, "PREFERENCES_RESET_FAILED", "Failed to reset learned preferences.");
  }
  return emptyPreferences(userId);
}
