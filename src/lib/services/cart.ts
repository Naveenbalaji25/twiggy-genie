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

function buildEmptyCartView(profile: ProfileRow, cart: CartRow): CartView {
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

function assembleCartView(
  profile: ProfileRow,
  cart: { id: string; version: number; restaurant_id: string | null },
  restaurant: RestaurantRow | null,
  itemsWithDishes: Array<{ dish: DishRow; quantity: number }>
): CartView {
  if (itemsWithDishes.length === 0) {
    return buildEmptyCartView(profile, cart as CartRow);
  }

  const items: CartViewItem[] = itemsWithDishes.map(({ dish, quantity }) => {
    const unitPricePaise = dish.price_paise;
    const lineTotalPaise = unitPricePaise * quantity;
    return {
      dish_id: dish.id,
      name: dish.name,
      veg_type: dish.veg_type,
      jain_friendly: dish.jain_friendly,
      spice_level: dish.spice_level,
      allergens: dish.allergens,
      prep_minutes: dish.prep_minutes,
      quantity,
      unit_price_paise: unitPricePaise,
      unit_price_inr: paiseToRupees(unitPricePaise),
      line_total_paise: lineTotalPaise,
      line_total_inr: paiseToRupees(lineTotalPaise),
    };
  });

  let restaurantDto: SafeRestaurantDTO | null = null;
  let distanceKm: number | null = null;
  let etaMinutes: number | null = null;

  if (restaurant) {
    restaurantDto = toSafeRestaurantDTO(restaurant);
    distanceKm = haversineDistanceKm(
      profile.address_lat,
      profile.address_lng,
      restaurant.lat,
      restaurant.lng
    );
    etaMinutes = calculateDeliveryEta(
      items.map((i) => i.prep_minutes),
      distanceKm
    ).etaMinutes;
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

async function findActiveCart(userId: string): Promise<CartRow | null> {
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
  return existing ? (existing as CartRow) : null;
}

async function createActiveCart(userId: string): Promise<CartRow> {
  const admin = createSupabaseAdminClient();
  const { data: created, error: createErr } = await admin
    .from("carts")
    .insert({ user_id: userId, status: "active" })
    .select("*")
    .single();

  if (createErr || !created) {
    const retry = await findActiveCart(userId);
    if (retry) return retry;
    throw new AppError(500, "CART_CREATE_FAILED", "Failed to initialize cart.");
  }
  return created as CartRow;
}

export async function getOrCreateActiveCart(userId: string): Promise<CartRow> {
  const existing = await findActiveCart(userId);
  return existing ?? createActiveCart(userId);
}

/** Single round-trip dish + restaurant lookup via PostgREST FK join. */
async function fetchDishAndRestaurant(
  dishId: string
): Promise<{ dish: DishRow; restaurant: RestaurantRow }> {
  const admin = createSupabaseAdminClient();
  const normalizedDishId = dishId.trim().toUpperCase();

  const { data, error } = await admin
    .from("dishes")
    .select("*, restaurants!inner(*)")
    .eq("id", normalizedDishId)
    .maybeSingle();

  if (error) {
    throw new AppError(500, "DISH_LOOKUP_FAILED", "Failed to look up dish.");
  }
  if (!data) {
    throw new AppError(404, "DISH_NOT_FOUND", `Dish ${normalizedDishId} was not found.`);
  }

  const joined = data as DishRow & { restaurants: RestaurantRow | RestaurantRow[] };
  const restaurant = Array.isArray(joined.restaurants)
    ? joined.restaurants[0]
    : joined.restaurants;
  if (!restaurant) {
    throw new AppError(404, "RESTAURANT_NOT_FOUND", "Restaurant for dish was not found.");
  }

  const dish: DishRow = {
    id: joined.id,
    restaurant_id: joined.restaurant_id,
    name: joined.name,
    veg_type: joined.veg_type,
    jain_friendly: joined.jain_friendly,
    spice_level: joined.spice_level,
    allergens: joined.allergens,
    price_paise: joined.price_paise,
    prep_minutes: joined.prep_minutes,
    rating: joined.rating,
    created_at: joined.created_at,
  };

  return { dish, restaurant };
}

interface JoinedCartItemRow {
  id: string;
  dish_id: string;
  quantity: number;
  unit_price_paise: number;
  dishes: DishRow | DishRow[] | null;
}

/** Load all current cart items joined with live dish rows in ONE round trip. */
async function loadCartItemsWithDishes(cartId: string): Promise<
  Array<{ id: string; dish_id: string; quantity: number; unit_price_paise: number; dish: DishRow }>
> {
  const admin = createSupabaseAdminClient();
  const { data, error } = await admin
    .from("cart_items")
    .select("id, dish_id, quantity, unit_price_paise, dishes!inner(*)")
    .eq("cart_id", cartId)
    .order("created_at", { ascending: true });

  if (error) {
    throw new AppError(500, "CART_ITEMS_FAILED", "Failed to load cart items.");
  }

  const out: Array<{ id: string; dish_id: string; quantity: number; unit_price_paise: number; dish: DishRow }> = [];
  for (const row of (data ?? []) as JoinedCartItemRow[]) {
    const dish = Array.isArray(row.dishes) ? row.dishes[0] : row.dishes;
    if (!dish) continue;
    out.push({
      id: String(row.id),
      dish_id: String(row.dish_id),
      quantity: Number(row.quantity),
      unit_price_paise: Number(row.unit_price_paise),
      dish,
    });
  }
  return out;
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
    const [alternatives] = await Promise.all([
      findSafeAlternatives(profile, restaurant.id, dish.id, options?.extraAllergens ?? []),
      logAuditEvent({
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
      }),
    ]);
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

async function assertProjectedWithinBudgetFromRows(
  profile: ProfileRow,
  existingItems: ReadonlyArray<{ dish_id: string; quantity: number; dish: DishRow }>,
  nextItem: { dishId: string; pricePaise: number; quantity: number; replaceDishId?: string },
  options?: { allowIfLoweringExistingOverBudget?: boolean }
): Promise<void> {
  if (profile.default_budget_paise === null) return;

  const currentTotalPaise =
    existingItems.length > 0
      ? calculatePriceBreakdown(
          existingItems.map((i) => ({ unitPricePaise: i.dish.price_paise, quantity: i.quantity }))
        ).totalPaise
      : 0;

  const projected = existingItems
    .filter((item) => item.dish_id !== nextItem.dishId && item.dish_id !== nextItem.replaceDishId)
    .map((item) => ({ unitPricePaise: item.dish.price_paise, quantity: item.quantity }));

  if (nextItem.quantity > 0) {
    projected.push({ unitPricePaise: nextItem.pricePaise, quantity: nextItem.quantity });
  }

  const projectedTotalPaise =
    projected.length > 0 ? calculatePriceBreakdown(projected).totalPaise : 0;

  if (projectedTotalPaise <= profile.default_budget_paise) return;
  if (options?.allowIfLoweringExistingOverBudget && projectedTotalPaise <= currentTotalPaise) {
    return;
  }

  await logAuditEvent({
    userId: profile.id,
    actor: "user",
    eventType: "budget_block",
    resourceType: "dish",
    resourceId: nextItem.dishId,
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

export async function viewCart(profile: ProfileRow): Promise<CartView> {
  const admin = createSupabaseAdminClient();
  const cart = await getOrCreateActiveCart(profile.id);
  const itemsWithDishes = await loadCartItemsWithDishes(cart.id);

  if (itemsWithDishes.length === 0) {
    return buildEmptyCartView(profile, cart);
  }

  const restaurantId = cart.restaurant_id ?? itemsWithDishes[0]?.dish.restaurant_id ?? null;
  let restaurant: RestaurantRow | null = null;
  if (restaurantId) {
    const { data: restRow } = await admin
      .from("restaurants")
      .select("*")
      .eq("id", restaurantId)
      .maybeSingle();
    restaurant = (restRow as RestaurantRow) ?? null;
  }

  return assembleCartView(
    profile,
    cart,
    restaurant,
    itemsWithDishes.map((i) => ({ dish: i.dish, quantity: i.quantity }))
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

  // Parallelize dish+restaurant lookup and read-only cart lookup so rejected
  // dishes (closed/allergen/diet) never create an empty cart row as a side effect.
  const [{ dish, restaurant }, existingCart] = await Promise.all([
    fetchDishAndRestaurant(input.dishId),
    findActiveCart(profile.id),
  ]);

  await assertDishSafeAndOpen(profile, dish, restaurant, input);
  const cart = existingCart ?? (await createActiveCart(profile.id));

  if (cart.restaurant_id && cart.restaurant_id !== restaurant.id) {
    throw new AppError(
      409,
      "MIXED_RESTAURANT_CART",
      `Your cart already contains items from ${cart.restaurant_id}. Clear your cart before adding items from ${restaurant.id}.`,
      { current_restaurant_id: cart.restaurant_id, requested_restaurant_id: restaurant.id }
    );
  }

  const admin = createSupabaseAdminClient();
  const currentItems = await loadCartItemsWithDishes(cart.id);
  const existingItem = currentItems.find((i) => i.dish_id === dish.id);

  if (existingItem) {
    const nextQty = existingItem.quantity + input.quantity;
    validateQuantity(nextQty, false);
    await assertProjectedWithinBudgetFromRows(profile, currentItems, {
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

    const updatedItems = currentItems.map((i) =>
      i.dish_id === dish.id ? { dish, quantity: nextQty } : { dish: i.dish, quantity: i.quantity }
    );
    // Fetch bumped cart.version in one lightweight read (set by DB trigger)
    const { data: freshCart } = await admin
      .from("carts")
      .select("id, version, restaurant_id")
      .eq("id", cart.id)
      .single();
    return assembleCartView(
      profile,
      freshCart ? { id: String(freshCart.id), version: Number(freshCart.version), restaurant_id: freshCart.restaurant_id ? String(freshCart.restaurant_id) : restaurant.id } : { ...cart, restaurant_id: restaurant.id },
      restaurant,
      updatedItems
    );
  }

  await assertProjectedWithinBudgetFromRows(profile, currentItems, {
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

  const { data: freshCart } = await admin
    .from("carts")
    .select("id, version, restaurant_id")
    .eq("id", cart.id)
    .single();
  const updatedItems = [
    ...currentItems.map((i) => ({ dish: i.dish, quantity: i.quantity })),
    { dish, quantity: input.quantity },
  ];
  return assembleCartView(
    profile,
    freshCart ? { id: String(freshCart.id), version: Number(freshCart.version), restaurant_id: freshCart.restaurant_id ? String(freshCart.restaurant_id) : restaurant.id } : { ...cart, restaurant_id: restaurant.id },
    restaurant,
    updatedItems
  );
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

  const [{ dish, restaurant }, cart] = await Promise.all([
    fetchDishAndRestaurant(input.dishId),
    getOrCreateActiveCart(profile.id),
  ]);
  await assertDishSafeAndOpen(profile, dish, restaurant, input);

  const currentItems = await loadCartItemsWithDishes(cart.id);
  const existingItem = currentItems.find((i) => i.dish_id === dish.id);
  if (!existingItem) {
    throw new AppError(404, "CART_ITEM_NOT_FOUND", `Dish ${dish.id} is not in your cart.`);
  }

  await assertProjectedWithinBudgetFromRows(
    profile,
    currentItems,
    { dishId: dish.id, pricePaise: dish.price_paise, quantity: input.quantity },
    { allowIfLoweringExistingOverBudget: true }
  );

  const admin = createSupabaseAdminClient();
  const { error } = await admin
    .from("cart_items")
    .update({ quantity: input.quantity, unit_price_paise: dish.price_paise })
    .eq("id", existingItem.id);

  if (error) {
    throw new AppError(409, "CART_UPDATE_FAILED", error.message);
  }

  const { data: freshCart } = await admin
    .from("carts")
    .select("id, version, restaurant_id")
    .eq("id", cart.id)
    .single();
  const updatedItems = currentItems.map((i) =>
    i.dish_id === dish.id ? { dish, quantity: input.quantity } : { dish: i.dish, quantity: i.quantity }
  );
  return assembleCartView(
    profile,
    freshCart ? { id: String(freshCart.id), version: Number(freshCart.version), restaurant_id: freshCart.restaurant_id ? String(freshCart.restaurant_id) : restaurant.id } : { ...cart, restaurant_id: restaurant.id },
    restaurant,
    updatedItems
  );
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
  const oldId = input.oldDishId.trim().toUpperCase();

  const [cart, { dish: newDish, restaurant: newRestaurant }] = await Promise.all([
    getOrCreateActiveCart(profile.id),
    fetchDishAndRestaurant(input.newDishId),
  ]);

  const currentItems = await loadCartItemsWithDishes(cart.id);
  const oldItem = currentItems.find((i) => i.dish_id === oldId);
  if (!oldItem) {
    throw new AppError(404, "CART_ITEM_NOT_FOUND", `Dish ${oldId} is not in your cart.`);
  }

  const nextQty = input.quantity ?? oldItem.quantity;
  validateQuantity(nextQty, false);
  await assertDishSafeAndOpen(profile, newDish, newRestaurant, input);

  if (cart.restaurant_id && cart.restaurant_id !== newRestaurant.id && currentItems.length > 1) {
    throw new AppError(
      409,
      "MIXED_RESTAURANT_CART",
      `Cannot replace ${oldId} with dish from ${newRestaurant.id} while other items from ${cart.restaurant_id} remain in the cart.`
    );
  }

  const existingNewItem = currentItems.find((i) => i.dish_id === newDish.id);
  const mergedNewQty =
    newDish.id === oldId ? nextQty : nextQty + (existingNewItem?.quantity ?? 0);
  validateQuantity(mergedNewQty, false);

  await assertProjectedWithinBudgetFromRows(
    profile,
    currentItems,
    {
      dishId: newDish.id,
      pricePaise: newDish.price_paise,
      quantity: mergedNewQty,
      replaceDishId: oldId,
    },
    { allowIfLoweringExistingOverBudget: true }
  );

  const admin = createSupabaseAdminClient();
  // The common same-restaurant swap is one conditional UPDATE. A failed
  // write leaves the original row intact and the DB trigger bumps the version.
  if (oldItem.dish.restaurant_id === newRestaurant.id && (!existingNewItem || newDish.id === oldId)) {
    const { data: changed, error } = await admin.from("cart_items")
      .update({ dish_id: newDish.id, quantity: nextQty, unit_price_paise: newDish.price_paise })
      .eq("id", oldItem.id).eq("cart_id", cart.id)
      .eq("dish_id", oldId).eq("quantity", oldItem.quantity)
      .select("id").maybeSingle();
    if (error || !changed) {
      throw new AppError(409, "CART_UPDATE_FAILED", "Refresh the cart before replacing this item.");
    }
    return viewCart(profile);
  }

  // Merging existing lines or switching restaurants uses the existing two-write path.
  const { data: removed, error: removeError } = await admin.from("cart_items").delete()
    .eq("id", oldItem.id).eq("cart_id", cart.id).eq("dish_id", oldId)
    .eq("quantity", oldItem.quantity).select("id").maybeSingle();
  if (removeError || !removed) {
    throw new AppError(409, "CART_UPDATE_FAILED", "Refresh the cart before replacing this item.");
  }

  // Re-add new dish cleanly via upsert/update/insert
  if (existingNewItem && newDish.id !== oldId) {
    const { error: updErr } = await admin
      .from("cart_items")
      .update({ quantity: mergedNewQty, unit_price_paise: newDish.price_paise })
      .eq("id", existingNewItem.id);
    if (updErr) throw new AppError(409, "CART_UPDATE_FAILED", updErr.message);
  } else {
    const { error: insErr } = await admin.from("cart_items").insert({
      cart_id: cart.id,
      dish_id: newDish.id,
      quantity: mergedNewQty,
      unit_price_paise: newDish.price_paise,
    });
    if (insErr) throw new AppError(409, "CART_INSERT_FAILED", insErr.message);
  }

  const { data: freshCart } = await admin
    .from("carts")
    .select("id, version, restaurant_id")
    .eq("id", cart.id)
    .single();
  const updatedItems = currentItems
    .filter((i) => i.dish_id !== oldId && i.dish_id !== newDish.id)
    .map((i) => ({ dish: i.dish, quantity: i.quantity }));
  updatedItems.push({ dish: newDish, quantity: mergedNewQty });

  return assembleCartView(
    profile,
    freshCart ? { id: String(freshCart.id), version: Number(freshCart.version), restaurant_id: freshCart.restaurant_id ? String(freshCart.restaurant_id) : newRestaurant.id } : { ...cart, restaurant_id: newRestaurant.id },
    newRestaurant,
    updatedItems
  );
}

export async function clearCart(profile: ProfileRow): Promise<CartView> {
  const admin = createSupabaseAdminClient();
  const cart = await getOrCreateActiveCart(profile.id);

  const { error } = await admin.from("cart_items").delete().eq("cart_id", cart.id);
  if (error) {
    throw new AppError(500, "CART_CLEAR_FAILED", error.message);
  }

  return buildEmptyCartView(profile, { ...cart, restaurant_id: null });
}
