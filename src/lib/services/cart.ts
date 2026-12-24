import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { paiseToRupees, requiresSecondConfirmation } from "@/lib/currency";
import { AppError } from "@/lib/domain/errors";
import { evaluateRestaurantAvailability } from "@/lib/domain/hours";
import {
  calculateDeliveryEta,
  calculatePriceBreakdown,
  getFeeConfig,
  haversineDistanceKm,
} from "@/lib/domain/pricing";
import {
  ALLERGEN_SAFETY_DISCLAIMER,
  combineAllergens,
  evaluateDishSafety,
  resolveEffectiveDiet,
} from "@/lib/domain/safety";
import { toSafeRestaurantDTO, type SafeRestaurantDTO } from "@/lib/domain/sanitizer";
import { findSafeAlternatives } from "@/lib/services/catalog";
import { logAuditEvent } from "@/lib/services/audit";
import type {
  CartRow,
  DishRow,
  ProfileRow,
  RestaurantRow,
  UserDiet,
} from "@/types/database";

export interface CartViewItem {
  dish_id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  prep_minutes: number;
  quantity: number;
  unit_price_paise: number;
  unit_price_inr: number;
  line_total_paise: number;
  line_total_inr: number;
}

export interface CartView {
  cart_id: string;
  cart_version: number;
  restaurant: SafeRestaurantDTO | null;
  items: CartViewItem[];
  item_count: number;
  subtotal_paise: number;
  subtotal_inr: number;
  delivery_fee_paise: number;
  packaging_fee_paise: number;
  gst_paise: number;
  total_paise: number;
  total_inr: number;
  charges_config: {
    delivery_fee_paise: number;
    packaging_fee_paise: number;
    gst_rate_bps: number;
  };
  eta_minutes: number | null;
  distance_km: number | null;
  requires_second_confirmation: boolean;
  default_budget_paise: number | null;
  default_budget_inr: number | null;
  within_default_budget: boolean | null;
  safety_disclaimer: string;
}

const MAX_ITEM_QUANTITY = 50;

function validateQuantity(quantity: number, allowZero = false): void {
  const min = allowZero ? 0 : 1;
  if (!Number.isInteger(quantity) || quantity < min || quantity > MAX_ITEM_QUANTITY) {
    throw new AppError(
      400,
      "INVALID_QUANTITY",
      `Quantity must be an integer between ${min} and ${MAX_ITEM_QUANTITY}.`
    );
  }
}

export async function getOrCreateActiveCart(userId: string): Promise<CartRow> {
  const admin = createSupabaseAdminClient();

  const { data: existing, error: fetchErr } = await admin
    .from("carts")
    .select("*")
    .eq("user_id", userId)
    .eq("status", "active")
    .maybeSingle();

  if (fetchErr) {
    throw new AppError(500, "CART_FETCH_FAILED", "Failed to load active cart.");
  }
  if (existing) {
    return existing as CartRow;
  }

  const { data: created, error: createErr } = await admin
    .from("carts")
    .insert({ user_id: userId, status: "active" })
    .select("*")
    .single();

  if (createErr || !created) {
    // Handle concurrent creation race via partial unique index
    const { data: retry } = await admin
      .from("carts")
      .select("*")
      .eq("user_id", userId)
      .eq("status", "active")
      .maybeSingle();
    if (retry) return retry as CartRow;
    throw new AppError(500, "CART_CREATE_FAILED", "Failed to initialize cart.");
  }

  return created as CartRow;
}

async function fetchDishAndRestaurant(
  dishId: string
): Promise<{ dish: DishRow; restaurant: RestaurantRow }> {
  const admin = createSupabaseAdminClient();
  const normalizedDishId = dishId.trim().toUpperCase();

  const { data: dishRow, error: dishErr } = await admin
    .from("dishes")
    .select("*")
    .eq("id", normalizedDishId)
    .maybeSingle();

  if (dishErr) {
    throw new AppError(500, "DISH_LOOKUP_FAILED", "Failed to look up dish.");
  }
  if (!dishRow) {
    throw new AppError(404, "DISH_NOT_FOUND", `Dish ${normalizedDishId} was not found.`);
  }

  const dish = dishRow as DishRow;
  const { data: restRow, error: restErr } = await admin
    .from("restaurants")
    .select("*")
    .eq("id", dish.restaurant_id)
    .single();

  if (restErr || !restRow) {
    throw new AppError(404, "RESTAURANT_NOT_FOUND", "Restaurant for dish was not found.");
  }

  return { dish, restaurant: restRow as RestaurantRow };
}

async function assertDishSafeAndOpen(
  profile: ProfileRow,
  dish: DishRow,
  restaurant: RestaurantRow,
  options?: { extraAllergens?: string[]; diet?: UserDiet; enforceOperatingHours?: boolean }
): Promise<void> {
  const availability = evaluateRestaurantAvailability(restaurant, {
    enforceOperatingHours: options?.enforceOperatingHours,
  });

  if (!availability.acceptsOrders) {
    await logAuditEvent({
      userId: profile.id,
      actor: "user",
      eventType: "restaurant_closed_block",
      resourceType: "restaurant",
      resourceId: restaurant.id,
      details: { dish_id: dish.id, reason: availability.reason },
    });
    throw new AppError(
      409,
      "RESTAURANT_CLOSED",
      `${restaurant.name} (${restaurant.id}) is currently closed and cannot accept orders.`
    );
  }

  const { effectiveDiet } = resolveEffectiveDiet(profile.diet, options?.diet);
  const allergensResult = combineAllergens(profile.allergens, options?.extraAllergens ?? []);
  const safety = evaluateDishSafety(dish, effectiveDiet, allergensResult);

  if (!safety.safe) {
    const alternatives = await findSafeAlternatives(
      profile,
      restaurant.id,
      dish.id,
      options?.extraAllergens ?? []
    );
    await logAuditEvent({
      userId: profile.id,
      actor: "user",
      eventType: safety.allergensOk ? "diet_block" : "allergen_block",
      resourceType: "dish",
      resourceId: dish.id,
      details: {
        effective_diet: effectiveDiet,
        conflicting_allergens: safety.conflictingAllergens,
        untracked_risk: safety.untrackedAllergenRisk,
      },
    });
    throw new AppError(
      422,
      safety.allergensOk ? "DIET_VIOLATION" : "ALLERGEN_CONFLICT",
      safety.reasons.join(" "),
      {
        dish_id: dish.id,
        dish_name: dish.name,
        conflicting_allergens: safety.conflictingAllergens,
        untracked_allergen_risk: safety.untrackedAllergenRisk,
        suggested_alternatives: alternatives,
      }
    );
  }
}

export async function viewCart(profile: ProfileRow): Promise<CartView> {
  const admin = createSupabaseAdminClient();
  const cart = await getOrCreateActiveCart(profile.id);

  const { data: rawItems, error: itemsErr } = await admin
    .from("cart_items")
    .select("dish_id, quantity, unit_price_paise")
    .eq("cart_id", cart.id)
    .order("created_at", { ascending: true });

  if (itemsErr) {
    throw new AppError(500, "CART_ITEMS_FAILED", "Failed to load cart items.");
  }

  if (!rawItems || rawItems.length === 0) {
    const feeConfig = getFeeConfig();
    return {
      cart_id: cart.id,
      cart_version: cart.version,
      restaurant: null,
      items: [],
      item_count: 0,
      subtotal_paise: 0,
      subtotal_inr: 0,
      delivery_fee_paise: 0,
      packaging_fee_paise: 0,
      gst_paise: 0,
      total_paise: 0,
      total_inr: 0,
      charges_config: {
        delivery_fee_paise: feeConfig.deliveryFeePaise,
        packaging_fee_paise: feeConfig.packagingFeePaise,
        gst_rate_bps: feeConfig.gstRateBps,
      },
      eta_minutes: null,
      distance_km: null,
      requires_second_confirmation: false,
      default_budget_paise: profile.default_budget_paise,
      default_budget_inr:
        profile.default_budget_paise !== null
          ? paiseToRupees(profile.default_budget_paise)
          : null,
      within_default_budget: profile.default_budget_paise !== null ? true : null,
      safety_disclaimer: ALLERGEN_SAFETY_DISCLAIMER,
    };
  }

  const dishIds = rawItems.map((i) => String(i.dish_id));
  const { data: dishesRaw, error: dishErr } = await admin
    .from("dishes")
    .select("*")
    .in("id", dishIds);

  if (dishErr || !dishesRaw) {
    throw new AppError(500, "DISH_LOOKUP_FAILED", "Failed to load cart dish details.");
  }

  const dishMap = new Map((dishesRaw as DishRow[]).map((d) => [d.id, d]));
  const items: CartViewItem[] = [];
  let restaurantId: string | null = cart.restaurant_id;

  for (const row of rawItems) {
    const dish = dishMap.get(String(row.dish_id));
    if (!dish) continue;
    restaurantId = restaurantId ?? dish.restaurant_id;
    const qty = Number(row.quantity);
    const unitPricePaise = dish.price_paise;
    const lineTotalPaise = unitPricePaise * qty;
    items.push({
      dish_id: dish.id,
      name: dish.name,
      veg_type: dish.veg_type,
      jain_friendly: dish.jain_friendly,
      spice_level: dish.spice_level,
      allergens: dish.allergens,
      prep_minutes: dish.prep_minutes,
      quantity: qty,
      unit_price_paise: unitPricePaise,
      unit_price_inr: paiseToRupees(unitPricePaise),
      line_total_paise: lineTotalPaise,
      line_total_inr: paiseToRupees(lineTotalPaise),
    });
  }

  let restaurantDto: SafeRestaurantDTO | null = null;
  let distanceKm: number | null = null;
  let etaMinutes: number | null = null;

  if (restaurantId) {
    const { data: restRow } = await admin
      .from("restaurants")
      .select("*")
      .eq("id", restaurantId)
      .maybeSingle();
    if (restRow) {
      const rest = restRow as RestaurantRow;
      restaurantDto = toSafeRestaurantDTO(rest);
      distanceKm = haversineDistanceKm(
        profile.address_lat,
        profile.address_lng,
        rest.lat,
        rest.lng
      );
      etaMinutes = calculateDeliveryEta(
        items.map((i) => i.prep_minutes),
        distanceKm
      ).etaMinutes;
    }
  }

  const breakdown = calculatePriceBreakdown(
    items.map((i) => ({ unitPricePaise: i.unit_price_paise, quantity: i.quantity }))
  );

  return {
    cart_id: cart.id,
    cart_version: cart.version,
    restaurant: restaurantDto,
    items,
    item_count: items.reduce((sum, item) => sum + item.quantity, 0),
    subtotal_paise: breakdown.subtotalPaise,
    subtotal_inr: paiseToRupees(breakdown.subtotalPaise),
    delivery_fee_paise: breakdown.deliveryFeePaise,
    packaging_fee_paise: breakdown.packagingFeePaise,
    gst_paise: breakdown.gstPaise,
    total_paise: breakdown.totalPaise,
    total_inr: paiseToRupees(breakdown.totalPaise),
    charges_config: {
      delivery_fee_paise: breakdown.chargesConfig.deliveryFeePaise,
      packaging_fee_paise: breakdown.chargesConfig.packagingFeePaise,
      gst_rate_bps: breakdown.chargesConfig.gstRateBps,
    },
    eta_minutes: etaMinutes,
    distance_km: distanceKm,
    requires_second_confirmation: requiresSecondConfirmation(breakdown.totalPaise),
    default_budget_paise: profile.default_budget_paise,
    default_budget_inr:
      profile.default_budget_paise !== null
        ? paiseToRupees(profile.default_budget_paise)
        : null,
    within_default_budget:
      profile.default_budget_paise !== null
        ? breakdown.totalPaise <= profile.default_budget_paise
        : null,
    safety_disclaimer: ALLERGEN_SAFETY_DISCLAIMER,
  };
}

async function assertProjectedCartWithinBudget(
  profile: ProfileRow,
  cartId: string,
  replaceOrSet: { dishId: string; pricePaise: number; quantity: number; replaceDishId?: string },
  options?: { allowIfLoweringExistingOverBudget?: boolean }
): Promise<void> {
  if (profile.default_budget_paise === null) return;

  const admin = createSupabaseAdminClient();
  const { data: currentRows, error } = await admin
    .from("cart_items")
    .select("dish_id, quantity, unit_price_paise")
    .eq("cart_id", cartId);

  if (error) {
    throw new AppError(500, "CART_BUDGET_CHECK_FAILED", "Failed to check cart budget.");
  }

  const existing = (currentRows ?? []).map((r) => ({
    dishId: String(r.dish_id),
    unitPricePaise: Number(r.unit_price_paise),
    quantity: Number(r.quantity),
  }));

  const currentTotalPaise =
    existing.length > 0 ? calculatePriceBreakdown(existing).totalPaise : 0;

  const projectedItems = existing.filter(
    (item) => item.dishId !== replaceOrSet.dishId && item.dishId !== replaceOrSet.replaceDishId
  );
  if (replaceOrSet.quantity > 0) {
    projectedItems.push({
      dishId: replaceOrSet.dishId,
      unitPricePaise: replaceOrSet.pricePaise,
      quantity: replaceOrSet.quantity,
    });
  }

  const projectedTotalPaise =
    projectedItems.length > 0 ? calculatePriceBreakdown(projectedItems).totalPaise : 0;

  if (projectedTotalPaise <= profile.default_budget_paise) return;
  if (options?.allowIfLoweringExistingOverBudget && projectedTotalPaise <= currentTotalPaise) {
    return;
  }

  await logAuditEvent({
    userId: profile.id,
    actor: "user",
    eventType: "budget_block",
    resourceType: "dish",
    resourceId: replaceOrSet.dishId,
    details: {
      projected_total_paise: projectedTotalPaise,
      budget_paise: profile.default_budget_paise,
    },
  });

  throw new AppError(
    422,
    "BUDGET_EXCEEDED",
    `Updating your cart would bring the total to ₹${paiseToRupees(projectedTotalPaise)}, which exceeds your saved budget of ₹${paiseToRupees(profile.default_budget_paise)}. Remove items or explicitly confirm a higher budget before adding.`,
    {
      projected_total_paise: projectedTotalPaise,
      projected_total_inr: paiseToRupees(projectedTotalPaise),
      budget_paise: profile.default_budget_paise,
      budget_inr: paiseToRupees(profile.default_budget_paise),
    }
  );
}

export async function addToCart(
  profile: ProfileRow,
  input: {
    dishId: string;
    quantity: number;
    extraAllergens?: string[];
    diet?: UserDiet;
    enforceOperatingHours?: boolean;
  }
): Promise<CartView> {
  validateQuantity(input.quantity, false);
  const { dish, restaurant } = await fetchDishAndRestaurant(input.dishId);
  await assertDishSafeAndOpen(profile, dish, restaurant, input);

  const admin = createSupabaseAdminClient();
  const cart = await getOrCreateActiveCart(profile.id);

  if (cart.restaurant_id && cart.restaurant_id !== restaurant.id) {
    throw new AppError(
      409,
      "MIXED_RESTAURANT_CART",
      `Your cart already contains items from ${cart.restaurant_id}. Clear your cart before adding items from ${restaurant.id}.`,
      { current_restaurant_id: cart.restaurant_id, requested_restaurant_id: restaurant.id }
    );
  }

  const { data: existingItem } = await admin
    .from("cart_items")
    .select("id, quantity")
    .eq("cart_id", cart.id)
    .eq("dish_id", dish.id)
    .maybeSingle();

  if (existingItem) {
    const nextQty = Number(existingItem.quantity) + input.quantity;
    validateQuantity(nextQty, false);
    await assertProjectedCartWithinBudget(profile, cart.id, {
      dishId: dish.id,
      pricePaise: dish.price_paise,
      quantity: nextQty,
    });
    const { error: updErr } = await admin
      .from("cart_items")
      .update({ quantity: nextQty, unit_price_paise: dish.price_paise })
      .eq("id", existingItem.id);
    if (updErr) {
      throw new AppError(409, "CART_UPDATE_FAILED", updErr.message);
    }
  } else {
    await assertProjectedCartWithinBudget(profile, cart.id, {
      dishId: dish.id,
      pricePaise: dish.price_paise,
      quantity: input.quantity,
    });
    const { error: insErr } = await admin.from("cart_items").insert({
      cart_id: cart.id,
      dish_id: dish.id,
      quantity: input.quantity,
      unit_price_paise: dish.price_paise,
    });
    if (insErr) {
      const code = insErr.message.includes("cannot mix")
        ? "MIXED_RESTAURANT_CART"
        : "CART_INSERT_FAILED";
      throw new AppError(409, code, insErr.message);
    }
  }

  return viewCart(profile);
}

export async function updateCartItem(
  profile: ProfileRow,
  input: {
    dishId: string;
    quantity: number;
    extraAllergens?: string[];
    diet?: UserDiet;
  }
): Promise<CartView> {
  validateQuantity(input.quantity, true);
  if (input.quantity === 0) {
    return removeCartItem(profile, input.dishId);
  }

  const { dish, restaurant } = await fetchDishAndRestaurant(input.dishId);
  await assertDishSafeAndOpen(profile, dish, restaurant, input);

  const admin = createSupabaseAdminClient();
  const cart = await getOrCreateActiveCart(profile.id);

  // Confirm the item exists before running projected budget validation
  const { data: existingItem } = await admin
    .from("cart_items")
    .select("id")
    .eq("cart_id", cart.id)
    .eq("dish_id", dish.id)
    .maybeSingle();

  if (!existingItem) {
    throw new AppError(404, "CART_ITEM_NOT_FOUND", `Dish ${dish.id} is not in your cart.`);
  }

  await assertProjectedCartWithinBudget(
    profile,
    cart.id,
    { dishId: dish.id, pricePaise: dish.price_paise, quantity: input.quantity },
    { allowIfLoweringExistingOverBudget: true }
  );

  const { data: updated, error } = await admin
    .from("cart_items")
    .update({ quantity: input.quantity, unit_price_paise: dish.price_paise })
    .eq("cart_id", cart.id)
    .eq("dish_id", dish.id)
    .select("id")
    .maybeSingle();

  if (error) {
    throw new AppError(409, "CART_UPDATE_FAILED", error.message);
  }
  if (!updated) {
    throw new AppError(404, "CART_ITEM_NOT_FOUND", `Dish ${dish.id} is not in your cart.`);
  }

  return viewCart(profile);
}

export async function removeCartItem(profile: ProfileRow, dishId: string): Promise<CartView> {
  const admin = createSupabaseAdminClient();
  const cart = await getOrCreateActiveCart(profile.id);
  const normalizedDishId = dishId.trim().toUpperCase();

  const { error } = await admin
    .from("cart_items")
    .delete()
    .eq("cart_id", cart.id)
    .eq("dish_id", normalizedDishId);

  if (error) {
    throw new AppError(500, "CART_REMOVE_FAILED", error.message);
  }

  return viewCart(profile);
}

export async function replaceCartItem(
  profile: ProfileRow,
  input: {
    oldDishId: string;
    newDishId: string;
    quantity?: number;
    extraAllergens?: string[];
    diet?: UserDiet;
  }
): Promise<CartView> {
  const admin = createSupabaseAdminClient();
  const cart = await getOrCreateActiveCart(profile.id);
  const oldId = input.oldDishId.trim().toUpperCase();

  const { data: oldItem } = await admin
    .from("cart_items")
    .select("id, quantity")
    .eq("cart_id", cart.id)
    .eq("dish_id", oldId)
    .maybeSingle();

  if (!oldItem) {
    throw new AppError(404, "CART_ITEM_NOT_FOUND", `Dish ${oldId} is not in your cart.`);
  }

  const nextQty = input.quantity ?? Number(oldItem.quantity);
  validateQuantity(nextQty, false);

  const { dish: newDish, restaurant: newRestaurant } = await fetchDishAndRestaurant(input.newDishId);
  await assertDishSafeAndOpen(profile, newDish, newRestaurant, input);

  // Check if replacing with another restaurant while cart still holds >1 item
  const { count } = await admin
    .from("cart_items")
    .select("*", { count: "exact" })
    .eq("cart_id", cart.id)
    .limit(1);

  if (
    cart.restaurant_id &&
    cart.restaurant_id !== newRestaurant.id &&
    (count ?? 0) > 1
  ) {
    throw new AppError(
      409,
      "MIXED_RESTAURANT_CART",
      `Cannot replace ${oldId} with dish from ${newRestaurant.id} while other items from ${cart.restaurant_id} remain in the cart.`
    );
  }

  // Enforce budget before deleting the old item so a rejected swap keeps the cart intact
  const { data: existingNewItem } = await admin
    .from("cart_items")
    .select("quantity")
    .eq("cart_id", cart.id)
    .eq("dish_id", newDish.id)
    .maybeSingle();
  const mergedNewQty =
    newDish.id === oldId ? nextQty : nextQty + Number(existingNewItem?.quantity ?? 0);
  validateQuantity(mergedNewQty, false);

  await assertProjectedCartWithinBudget(
    profile,
    cart.id,
    {
      dishId: newDish.id,
      pricePaise: newDish.price_paise,
      quantity: mergedNewQty,
      replaceDishId: oldId,
    },
    { allowIfLoweringExistingOverBudget: true }
  );

  // Delete old first (releases restaurant lock if cart becomes empty)
  await admin.from("cart_items").delete().eq("id", oldItem.id);

  // Re-add new dish cleanly
  return addToCart(profile, {
    dishId: newDish.id,
    quantity: nextQty,
    extraAllergens: input.extraAllergens,
    diet: input.diet,
  });
}

export async function clearCart(profile: ProfileRow): Promise<CartView> {
  const admin = createSupabaseAdminClient();
  const cart = await getOrCreateActiveCart(profile.id);

  const { error } = await admin.from("cart_items").delete().eq("cart_id", cart.id);
  if (error) {
    throw new AppError(500, "CART_CLEAR_FAILED", error.message);
  }

  return viewCart(profile);
}
