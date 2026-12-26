import crypto from "node:crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { paiseToRupees, requiresSecondConfirmation, rupeesToPaise } from "@/lib/currency";
import { generateOpaqueToken, hashOpaqueToken } from "@/lib/auth/tokens";
import { AppError } from "@/lib/domain/errors";
import { evaluateRestaurantAvailability } from "@/lib/domain/hours";
import {
  canCancelOrder,
  computePendingTransitions,
  getEstimatedNextTransitionSeconds,
} from "@/lib/domain/lifecycle";
import {
  ALLERGEN_SAFETY_DISCLAIMER,
  combineAllergens,
  evaluateDishSafety,
  resolveEffectiveBudget,
  resolveEffectiveDiet,
} from "@/lib/domain/safety";
import { viewCart } from "@/lib/services/cart";
import { logAuditEvent } from "@/lib/services/audit";
import { recomputeUserPreferences } from "@/lib/services/preferences";
import type {
  DishRow,
  OrderItemRow,
  OrderRow,
  OrderStatus,
  OrderStatusEventRow,
  ProfileRow,
  RestaurantRow,
  UserDiet,
} from "@/types/database";

const CONFIRMATION_TTL_MINUTES = 10;

export interface PreviewOrderInput {
  maxBudgetInr?: number;
  allowExceedDefaultBudget?: boolean;
  extraAllergens?: string[];
  diet?: UserDiet;
  enforceOperatingHours?: boolean;
}

export interface OrderPreviewResult {
  confirmation_id: string;
  expires_at: string;
  cart_id: string;
  cart_version: number;
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
  };
  items: Array<{
    dish_id: string;
    name: string;
    quantity: number;
    unit_price_paise: number;
    unit_price_inr: number;
    line_total_paise: number;
    line_total_inr: number;
    veg_type: string;
    jain_friendly: boolean;
    allergens: string[];
  }>;
  subtotal_paise: number;
  subtotal_inr: number;
  delivery_fee_paise: number;
  packaging_fee_paise: number;
  gst_paise: number;
  total_paise: number;
  total_inr: number;
  delivery_address: string;
  eta_minutes: number;
  distance_km: number;
  requires_second_confirmation: boolean;
  second_confirmation_reason: string | null;
  effective_budget_paise: number | null;
  effective_budget_inr: number | null;
  warnings: string[];
  safety_disclaimer: string;
}

/**
 * Validate every constraint across the active cart, persist a SHA-256-hashed
 * single-use confirmation record bound to user + cart_version + address + safety
 * snapshot, and return the confirmation ID once.
 */
export async function previewOrder(
  profile: ProfileRow,
  input: PreviewOrderInput = {}
): Promise<OrderPreviewResult> {
  const admin = createSupabaseAdminClient();
  const cart = await viewCart(profile);

  if (cart.items.length === 0 || !cart.restaurant) {
    throw new AppError(400, "CART_EMPTY", "Your cart is empty. Add at least one dish first.");
  }

  // Re-fetch live restaurant and dish rows for strict revalidation
  const { data: restRow, error: restErr } = await admin
    .from("restaurants")
    .select("*")
    .eq("id", cart.restaurant.id)
    .single();
  if (restErr || !restRow) {
    throw new AppError(404, "RESTAURANT_NOT_FOUND", "Restaurant no longer exists.");
  }
  const restaurant = restRow as RestaurantRow;

  const availability = evaluateRestaurantAvailability(restaurant, {
    enforceOperatingHours: input.enforceOperatingHours,
  });
  if (!availability.acceptsOrders) {
    throw new AppError(
      409,
      "RESTAURANT_CLOSED",
      `${restaurant.name} (${restaurant.id}) is currently closed and cannot accept orders.`
    );
  }

  const { effectiveDiet, attemptedRelaxation } = resolveEffectiveDiet(profile.diet, input.diet);
  const allergensResult = combineAllergens(profile.allergens, input.extraAllergens ?? []);
  const warnings: string[] = [...allergensResult.warnings];
  if (attemptedRelaxation) {
    warnings.push(
      `Saved dietary restriction (${profile.diet}) was kept active; request cannot relax it.`
    );
  }

  const dishIds = cart.items.map((i) => i.dish_id);
  const { data: liveDishesRaw, error: dishesErr } = await admin
    .from("dishes")
    .select("*")
    .in("id", dishIds);
  if (dishesErr || !liveDishesRaw) {
    throw new AppError(500, "DISH_LOOKUP_FAILED", "Failed to revalidate cart dishes.");
  }
  const liveDishMap = new Map((liveDishesRaw as DishRow[]).map((d) => [d.id, d]));

  for (const item of cart.items) {
    const liveDish = liveDishMap.get(item.dish_id);
    if (!liveDish) {
      throw new AppError(409, "DISH_UNAVAILABLE", `Dish ${item.dish_id} is no longer available.`);
    }
    const safety = evaluateDishSafety(liveDish, effectiveDiet, allergensResult);
    warnings.push(...safety.warnings);
    if (!safety.safe) {
      throw new AppError(
        422,
        safety.allergensOk ? "DIET_VIOLATION" : "ALLERGEN_CONFLICT",
        `${liveDish.name} (${liveDish.id}) violates your restrictions: ${safety.reasons.join(" ")}`,
        { dish_id: liveDish.id, reasons: safety.reasons }
      );
    }
  }

  // Budget revalidation (never silently exceed saved default or explicit limit)
  const requestBudgetPaise =
    input.maxBudgetInr !== undefined ? rupeesToPaise(input.maxBudgetInr) : undefined;
  const budgetResolution = resolveEffectiveBudget(
    profile.default_budget_paise,
    requestBudgetPaise,
    Boolean(input.allowExceedDefaultBudget)
  );

  if (budgetResolution.requiresDefaultChangeConfirmation) {
    throw new AppError(
      409,
      "DEFAULT_BUDGET_CONFIRMATION_REQUIRED",
      `Requested budget (${paiseToRupees(requestBudgetPaise ?? 0)} INR) exceeds your saved default budget (${paiseToRupees(profile.default_budget_paise ?? 0)} INR). Please confirm changing your budget before proceeding.`
    );
  }

  if (
    budgetResolution.effectiveBudgetPaise !== null &&
    cart.total_paise > budgetResolution.effectiveBudgetPaise
  ) {
    throw new AppError(
      422,
      "BUDGET_EXCEEDED",
      `Order total ₹${cart.total_inr} exceeds your budget of ₹${paiseToRupees(budgetResolution.effectiveBudgetPaise)}.`,
      {
        total_paise: cart.total_paise,
        total_inr: cart.total_inr,
        budget_paise: budgetResolution.effectiveBudgetPaise,
        budget_inr: paiseToRupees(budgetResolution.effectiveBudgetPaise),
      }
    );
  }

  if (profile.city.trim().toLowerCase() !== restaurant.city.trim().toLowerCase()) {
    throw new AppError(
      422,
      "RESTAURANT_CITY_MISMATCH",
      `${restaurant.name} (${restaurant.id}) is in ${restaurant.city}, which does not match your delivery city (${profile.city}).`
    );
  }

  const requiresSecond = requiresSecondConfirmation(cart.total_paise);
  const { rawToken, tokenHash } = generateOpaqueToken("tg_cfm");
  const expiresAt = new Date(Date.now() + CONFIRMATION_TTL_MINUTES * 60 * 1000).toISOString();

  const snapshot = {
    restaurant_id: restaurant.id,
    items: cart.items.map((i) => ({
      dish_id: i.dish_id,
      name: i.name,
      quantity: i.quantity,
      unit_price_paise: i.unit_price_paise,
    })),
    profile_diet: profile.diet,
    profile_allergens: [...profile.allergens].sort(),
    profile_default_budget_paise: profile.default_budget_paise,
    effective_diet: effectiveDiet,
    extra_allergens: input.extraAllergens ?? [],
    effective_budget_paise: budgetResolution.effectiveBudgetPaise,
  };

  // Invalidate any prior unused confirmations for this active cart
  await admin
    .from("order_confirmations")
    .update({ invalidated_at: new Date().toISOString() })
    .eq("cart_id", cart.cart_id)
    .is("used_at", null)
    .is("invalidated_at", null);

  const { error: insertErr } = await admin.from("order_confirmations").insert({
    confirmation_code_hash: tokenHash,
    user_id: profile.id,
    cart_id: cart.cart_id,
    cart_version: cart.cart_version,
    cart_snapshot: snapshot,
    subtotal_paise: cart.subtotal_paise,
    delivery_fee_paise: cart.delivery_fee_paise,
    packaging_fee_paise: cart.packaging_fee_paise,
    gst_paise: cart.gst_paise,
    total_paise: cart.total_paise,
    eta_minutes: cart.eta_minutes ?? 25,
    delivery_address_snapshot: profile.address,
    requires_second_confirmation: requiresSecond,
    first_confirmed_at: null,
    second_confirmed_at: null,
    expires_at: expiresAt,
  });

  if (insertErr) {
    throw new AppError(500, "CONFIRMATION_CREATE_FAILED", insertErr.message);
  }

  await logAuditEvent({
    userId: profile.id,
    actor: "user",
    eventType: "order_preview_created",
    resourceType: "cart",
    resourceId: cart.cart_id,
    details: {
      cart_version: cart.cart_version,
      total_paise: cart.total_paise,
      requires_second_confirmation: requiresSecond,
    },
  });

  return {
    confirmation_id: rawToken,
    expires_at: expiresAt,
    cart_id: cart.cart_id,
    cart_version: cart.cart_version,
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      city: restaurant.city,
      cuisine: restaurant.cuisine,
    },
    items: cart.items.map((i) => ({
      dish_id: i.dish_id,
      name: i.name,
      quantity: i.quantity,
      unit_price_paise: i.unit_price_paise,
      unit_price_inr: i.unit_price_inr,
      line_total_paise: i.line_total_paise,
      line_total_inr: i.line_total_inr,
      veg_type: i.veg_type,
      jain_friendly: i.jain_friendly,
      allergens: i.allergens,
    })),
    subtotal_paise: cart.subtotal_paise,
    subtotal_inr: cart.subtotal_inr,
    delivery_fee_paise: cart.delivery_fee_paise,
    packaging_fee_paise: cart.packaging_fee_paise,
    gst_paise: cart.gst_paise,
    total_paise: cart.total_paise,
    total_inr: cart.total_inr,
    delivery_address: profile.address,
    eta_minutes: cart.eta_minutes ?? 25,
    distance_km: cart.distance_km ?? 0,
    requires_second_confirmation: requiresSecond,
    second_confirmation_reason: requiresSecond
      ? `Order total ₹${cart.total_inr} exceeds ₹2,000. A separate explicit second confirmation is required before placing this order.`
      : null,
    effective_budget_paise: budgetResolution.effectiveBudgetPaise,
    effective_budget_inr:
      budgetResolution.effectiveBudgetPaise !== null
        ? paiseToRupees(budgetResolution.effectiveBudgetPaise)
        : null,
    warnings: Array.from(new Set(warnings)),
    safety_disclaimer: ALLERGEN_SAFETY_DISCLAIMER,
  };
}

async function loadActiveConfirmationForUser(profile: ProfileRow, confirmationId: string) {
  const admin = createSupabaseAdminClient();
  const hash = hashOpaqueToken(confirmationId.trim());

  const { data: conf, error } = await admin
    .from("order_confirmations")
    .select("*")
    .eq("confirmation_code_hash", hash)
    .maybeSingle();

  if (error) {
    throw new AppError(500, "CONFIRMATION_LOOKUP_FAILED", "Failed to verify confirmation ID.");
  }
  if (!conf) {
    throw new AppError(404, "CONFIRMATION_NOT_FOUND", "Confirmation ID not found.");
  }
  if (String(conf.user_id) !== profile.id) {
    throw new AppError(403, "CONFIRMATION_WRONG_USER", "Confirmation ID belongs to another user.");
  }
  if (conf.used_at !== null) {
    throw new AppError(409, "CONFIRMATION_ALREADY_USED", "Confirmation ID has already been used.");
  }
  if (conf.invalidated_at !== null) {
    throw new AppError(
      409,
      "CONFIRMATION_INVALIDATED",
      "Confirmation ID is outdated because your cart changed. Run preview_order again."
    );
  }
  if (new Date(String(conf.expires_at)).getTime() <= Date.now()) {
    throw new AppError(410, "CONFIRMATION_EXPIRED", "Confirmation ID has expired.");
  }

  return { admin, conf };
}

export interface ConfirmationStateView {
  confirmation_id: string;
  user_id: string;
  total_paise: number;
  total_inr: number;
  requires_second_confirmation: boolean;
  first_confirmed_at: string | null;
  second_confirmed_at: string | null;
  used_at: string | null;
  invalidated_at: string | null;
  expires_at: string;
  is_expired: boolean;
}

/**
 * Inspect confirmation ownership and approval stage for the MCP `place_order`
 * state machine. Never returns plaintext hashes or another user's metadata.
 */
export async function getConfirmationStateForUser(
  profile: ProfileRow,
  confirmationId: string
): Promise<ConfirmationStateView> {
  const admin = createSupabaseAdminClient();
  const hash = hashOpaqueToken(confirmationId.trim());

  const { data: conf, error } = await admin
    .from("order_confirmations")
    .select(
      "user_id, total_paise, requires_second_confirmation, first_confirmed_at, second_confirmed_at, used_at, invalidated_at, expires_at"
    )
    .eq("confirmation_code_hash", hash)
    .maybeSingle();

  if (error) {
    throw new AppError(500, "CONFIRMATION_LOOKUP_FAILED", "Failed to verify confirmation ID.");
  }
  if (!conf) {
    throw new AppError(404, "CONFIRMATION_NOT_FOUND", "Confirmation ID not found.");
  }
  if (String(conf.user_id) !== profile.id) {
    throw new AppError(403, "CONFIRMATION_WRONG_USER", "Confirmation ID belongs to another user.");
  }

  const expiresAt = String(conf.expires_at);
  return {
    confirmation_id: confirmationId.trim(),
    user_id: String(conf.user_id),
    total_paise: Number(conf.total_paise),
    total_inr: paiseToRupees(Number(conf.total_paise)),
    requires_second_confirmation: Boolean(conf.requires_second_confirmation),
    first_confirmed_at: conf.first_confirmed_at ? String(conf.first_confirmed_at) : null,
    second_confirmed_at: conf.second_confirmed_at ? String(conf.second_confirmed_at) : null,
    used_at: conf.used_at ? String(conf.used_at) : null,
    invalidated_at: conf.invalidated_at ? String(conf.invalidated_at) : null,
    expires_at: expiresAt,
    is_expired: new Date(expiresAt).getTime() <= Date.now(),
  };
}

/**
 * Record the FIRST explicit user approval for an order confirmation.
 * For orders strictly above ₹2,000, this must happen in a separate call BEFORE
 * `acknowledgeHighValueOrder()` so `first_confirmed_at < second_confirmed_at`.
 * Never stamps `second_confirmed_at` automatically.
 */
export async function recordFirstConfirmation(
  profile: ProfileRow,
  confirmationId: string
): Promise<{
  confirmation_id: string;
  step: 1;
  first_confirmed_at: string;
  requires_second_confirmation: boolean;
  total_inr: number;
}> {
  const { admin, conf } = await loadActiveConfirmationForUser(profile, confirmationId);
  const existingFirst = conf.first_confirmed_at ? String(conf.first_confirmed_at) : null;
  const nowIso = existingFirst ?? new Date().toISOString();

  if (!existingFirst) {
    const { error: updErr } = await admin
      .from("order_confirmations")
      .update({ first_confirmed_at: nowIso })
      .eq("id", conf.id)
      .is("first_confirmed_at", null)
      .is("used_at", null)
      .is("invalidated_at", null);

    if (updErr) {
      throw new AppError(500, "CONFIRMATION_UPDATE_FAILED", updErr.message);
    }
  }

  return {
    confirmation_id: confirmationId,
    step: 1,
    first_confirmed_at: nowIso,
    requires_second_confirmation: Boolean(conf.requires_second_confirmation),
    total_inr: paiseToRupees(Number(conf.total_paise)),
  };
}

/**
 * Record the SEPARATE explicit second confirmation required for orders strictly
 * above ₹2,000 (200,000 paise). Rejects if `first_confirmed_at` has not already
 * been recorded in a prior approval step — never auto-generates first consent!
 */
export async function acknowledgeHighValueOrder(
  profile: ProfileRow,
  confirmationId: string
): Promise<{
  confirmation_id: string;
  step: 2;
  first_confirmed_at: string;
  second_confirmed_at: string;
  total_inr: number;
}> {
  const { admin, conf } = await loadActiveConfirmationForUser(profile, confirmationId);
  if (!conf.requires_second_confirmation) {
    throw new AppError(
      400,
      "SECOND_CONFIRMATION_NOT_NEEDED",
      "This order is ₹2,000 or less and does not require a second confirmation."
    );
  }
  if (!conf.first_confirmed_at) {
    throw new AppError(
      409,
      "FIRST_CONFIRMATION_REQUIRED",
      "Orders above ₹2,000 require a separate first confirmation (step 1) before recording the second confirmation (step 2)."
    );
  }

  const firstIso = String(conf.first_confirmed_at);
  const firstMs = new Date(firstIso).getTime();
  const nowMs = Date.now();
  if (nowMs <= firstMs) {
    throw new AppError(
      409,
      "SEPARATE_CONFIRMATION_REQUIRED",
      "Second confirmation must occur strictly after the first confirmation timestamp."
    );
  }

  const secondIso = new Date(nowMs).toISOString();
  const { error: updErr } = await admin
    .from("order_confirmations")
    .update({ second_confirmed_at: secondIso })
    .eq("id", conf.id)
    .not("first_confirmed_at", "is", null)
    .is("used_at", null)
    .is("invalidated_at", null);

  if (updErr) {
    throw new AppError(500, "CONFIRMATION_UPDATE_FAILED", updErr.message);
  }

  return {
    confirmation_id: confirmationId,
    step: 2,
    first_confirmed_at: firstIso,
    second_confirmed_at: secondIso,
    total_inr: paiseToRupees(Number(conf.total_paise)),
  };
}

function mapRpcError(message: string): AppError {
  if (message.includes("CONFIRMATION_NOT_FOUND")) {
    return new AppError(404, "CONFIRMATION_NOT_FOUND", "Confirmation ID is invalid.");
  }
  if (message.includes("CONFIRMATION_WRONG_USER")) {
    return new AppError(403, "CONFIRMATION_WRONG_USER", "Confirmation ID belongs to another user.");
  }
  if (message.includes("CONFIRMATION_ALREADY_USED")) {
    return new AppError(409, "CONFIRMATION_ALREADY_USED", "Confirmation ID was already used.");
  }
  if (message.includes("CONFIRMATION_INVALIDATED")) {
    return new AppError(
      409,
      "CONFIRMATION_INVALIDATED",
      "Confirmation ID is outdated because the cart changed."
    );
  }
  if (message.includes("CONFIRMATION_EXPIRED")) {
    return new AppError(410, "CONFIRMATION_EXPIRED", "Confirmation ID has expired.");
  }
  if (message.includes("SECOND_CONFIRMATION_REQUIRED")) {
    return new AppError(
      409,
      "SECOND_CONFIRMATION_REQUIRED",
      "Orders strictly above ₹2,000 require a separate second confirmation before placement."
    );
  }
  if (message.includes("CART_MODIFIED")) {
    return new AppError(
      409,
      "CART_MODIFIED",
      "Your cart was modified after preview. Please run preview_order again."
    );
  }
  if (message.includes("CART_NOT_ACTIVE") || message.includes("CART_EMPTY")) {
    return new AppError(409, "CART_NOT_ACTIVE", "Cart is empty or already checked out.");
  }
  if (message.includes("PROFILE_ADDRESS_CHANGED")) {
    return new AppError(
      409,
      "PROFILE_ADDRESS_CHANGED",
      "Your delivery address changed after preview. Please preview your order again."
    );
  }
  if (message.includes("PROFILE_PREFERENCES_CHANGED")) {
    return new AppError(
      409,
      "PROFILE_PREFERENCES_CHANGED",
      "Your diet or allergen preferences changed after preview. Please preview again."
    );
  }
  if (message.includes("RESTAURANT_CLOSED")) {
    return new AppError(409, "RESTAURANT_CLOSED", "Restaurant is closed and cannot accept orders.");
  }
  if (message.includes("RESTAURANT_CITY_MISMATCH")) {
    return new AppError(
      422,
      "RESTAURANT_CITY_MISMATCH",
      "Restaurant city does not match your delivery profile city."
    );
  }
  if (message.includes("ALLERGEN_CONFLICT")) {
    return new AppError(422, "ALLERGEN_CONFLICT", "Order contains a restricted allergen.");
  }
  if (message.includes("DIET_VIOLATION")) {
    return new AppError(422, "DIET_VIOLATION", "Order violates your dietary restriction.");
  }
  if (message.includes("BUDGET_EXCEEDED")) {
    return new AppError(422, "BUDGET_EXCEEDED", "Order total exceeds your budget.");
  }
  if (message.includes("PRICE_CHANGED") || message.includes("TOTAL_MISMATCH")) {
    return new AppError(409, "PRICE_CHANGED", "Dish prices changed. Please preview again.");
  }
  if (message.includes("IDEMPOTENCY_KEY_CONFLICT")) {
    return new AppError(409, "IDEMPOTENCY_KEY_CONFLICT", "Idempotency key already used.");
  }
  if (message.includes("Could not find the function") || message.includes("place_order_atomic")) {
    return new AppError(
      503,
      "ATOMIC_PLACEMENT_MIGRATION_REQUIRED",
      "Database migration 0003_atomic_order_placement.sql must be applied in Supabase SQL Editor before placing orders."
    );
  }
  return new AppError(500, "ORDER_PLACEMENT_FAILED", message);
}

/**
 * Atomically place an order via PostgreSQL `public.place_order_atomic`.
 * Enforces row locking, single-use confirmations, >₹2,000 double confirmation,
 * address/preference drift checks, live restaurant/diet/allergen/budget checks,
 * and idempotency.
 */
export async function placeOrder(
  profile: ProfileRow,
  input: {
    confirmationId?: string | null;
    idempotencyKey?: string | null;
  }
): Promise<{
  idempotent_replay: boolean;
  order_id: string;
  status: OrderStatus;
  restaurant_id: string;
  total_paise: number;
  total_inr: number;
  eta_minutes: number;
  delivery_address: string;
  created_at: string;
}> {
  if (!input.confirmationId || input.confirmationId.trim().length === 0) {
    throw new AppError(
      400,
      "CONFIRMATION_REQUIRED",
      "A valid confirmation_id from preview_order is required to place an order."
    );
  }

  const admin = createSupabaseAdminClient();
  const orderId = `ORD-${crypto.randomBytes(6).toString("hex").toUpperCase()}`;
  const confirmationHash = hashOpaqueToken(input.confirmationId.trim());

  const { data, error } = await admin.rpc("place_order_atomic", {
    p_order_id: orderId,
    p_user_id: profile.id,
    p_confirmation_code_hash: confirmationHash,
    p_idempotency_key: input.idempotencyKey?.trim() || null,
  });

  if (error) {
    await logAuditEvent({
      userId: profile.id,
      actor: "user",
      eventType: "order_placement_rejected",
      details: { reason: error.message.slice(0, 120) },
    });
    throw mapRpcError(error.message);
  }

  const payload = data as Record<string, unknown>;
  const totalPaise = Number(payload.total_paise);
  const isReplay = Boolean(payload.idempotent_replay);

  await logAuditEvent({
    userId: profile.id,
    actor: "user",
    eventType: "order_placed",
    resourceType: "order",
    resourceId: String(payload.order_id),
    details: { total_paise: totalPaise, idempotent_replay: isReplay },
  });

  // G2: Recompute soft preferences strictly on fresh non-replayed orders (idempotent by construction)
  if (!isReplay) {
    await recomputeUserPreferences(profile.id).catch((err) => {
      console.warn("[G2 Preferences Update Skipped]", err instanceof Error ? err.message : err);
    });
  }

  return {
    idempotent_replay: isReplay,
    order_id: String(payload.order_id),
    status: String(payload.status) as OrderStatus,
    restaurant_id: String(payload.restaurant_id),
    total_paise: totalPaise,
    total_inr: paiseToRupees(totalPaise),
    eta_minutes: Number(payload.eta_minutes),
    delivery_address: String(payload.delivery_address),
    created_at: String(payload.created_at),
  };
}

/**
 * Reconcile deterministic elapsed lifecycle transitions into Postgres before
 * returning order tracking details (serverless-safe; no setInterval needed).
 */
async function syncOrderLifecycle(order: OrderRow): Promise<OrderRow> {
  const pending = computePendingTransitions(order.created_at, order.status);
  if (pending.length === 0) return order;

  const admin = createSupabaseAdminClient();
  const finalStatus = pending[pending.length - 1]?.toStatus;
  if (!finalStatus) return order;

  const { data: updated, error: updErr } = await admin
    .from("orders")
    .update({ status: finalStatus })
    .eq("id", order.id)
    .eq("status", order.status) // optimistic concurrency check
    .select("*")
    .maybeSingle();

  if (updErr || !updated) {
    // Another concurrent read already reconciled it
    const { data: fresh } = await admin.from("orders").select("*").eq("id", order.id).single();
    return (fresh as OrderRow) ?? order;
  }

  await admin.from("order_status_events").insert(
    pending.map((t) => ({
      order_id: order.id,
      from_status: t.fromStatus,
      to_status: t.toStatus,
      note: t.note,
      actor: "simulator",
      created_at: t.atIso,
    }))
  );

  return updated as OrderRow;
}

export interface OrderTrackingView {
  order_id: string;
  restaurant_id: string;
  restaurant_name: string | null;
  status: OrderStatus;
  delivery_address: string;
  subtotal_paise: number;
  subtotal_inr: number;
  delivery_fee_paise: number;
  packaging_fee_paise: number;
  gst_paise: number;
  total_paise: number;
  total_inr: number;
  eta_minutes: number;
  can_cancel: boolean;
  cancellation_reason: string | null;
  next_transition_in_seconds: number | null;
  items: OrderItemRow[];
  events: OrderStatusEventRow[];
  created_at: string;
  updated_at: string;
}

export async function trackOrder(userId: string, orderId: string): Promise<OrderTrackingView> {
  const admin = createSupabaseAdminClient();
  const { data: row, error } = await admin
    .from("orders")
    .select("*")
    .eq("id", orderId.trim())
    .maybeSingle();

  if (error) {
    throw new AppError(500, "ORDER_LOOKUP_FAILED", "Failed to fetch order.");
  }
  if (!row) {
    throw new AppError(404, "ORDER_NOT_FOUND", `Order ${orderId} was not found.`);
  }
  if (String(row.user_id) !== userId) {
    throw new AppError(403, "ORDER_FORBIDDEN", "You can only access your own orders.");
  }

  const synced = await syncOrderLifecycle(row as OrderRow);

  const [{ data: items }, { data: events }, { data: rest }] = await Promise.all([
    admin.from("order_items").select("*").eq("order_id", synced.id),
    admin
      .from("order_status_events")
      .select("*")
      .eq("order_id", synced.id)
      .order("created_at", { ascending: true }),
    admin.from("restaurants").select("name").eq("id", synced.restaurant_id).maybeSingle(),
  ]);

  return {
    order_id: synced.id,
    restaurant_id: synced.restaurant_id,
    restaurant_name: rest ? String(rest.name) : null,
    status: synced.status,
    delivery_address: synced.delivery_address,
    subtotal_paise: synced.subtotal_paise,
    subtotal_inr: paiseToRupees(synced.subtotal_paise),
    delivery_fee_paise: synced.delivery_fee_paise,
    packaging_fee_paise: synced.packaging_fee_paise,
    gst_paise: synced.gst_paise,
    total_paise: synced.total_paise,
    total_inr: paiseToRupees(synced.total_paise),
    eta_minutes: synced.eta_minutes,
    can_cancel: canCancelOrder(synced.status),
    cancellation_reason: synced.cancellation_reason,
    next_transition_in_seconds: getEstimatedNextTransitionSeconds(synced.created_at, synced.status),
    items: (items ?? []) as OrderItemRow[],
    events: (events ?? []) as OrderStatusEventRow[],
    created_at: synced.created_at,
    updated_at: synced.updated_at,
  };
}

export async function cancelOrder(
  userId: string,
  orderId: string,
  reason = "Cancelled by user."
): Promise<OrderTrackingView> {
  const admin = createSupabaseAdminClient();
  const { data: row, error } = await admin
    .from("orders")
    .select("*")
    .eq("id", orderId.trim())
    .maybeSingle();

  if (error) {
    throw new AppError(500, "ORDER_LOOKUP_FAILED", "Failed to load order.");
  }
  if (!row) {
    throw new AppError(404, "ORDER_NOT_FOUND", `Order ${orderId} was not found.`);
  }
  if (String(row.user_id) !== userId) {
    throw new AppError(403, "ORDER_FORBIDDEN", "You can only cancel your own orders.");
  }

  const synced = await syncOrderLifecycle(row as OrderRow);
  if (synced.status === "CANCELLED") {
    throw new AppError(409, "ORDER_ALREADY_CANCELLED", "Order is already cancelled.");
  }
  if (!canCancelOrder(synced.status)) {
    throw new AppError(
      409,
      "ORDER_NOT_CANCELLABLE",
      `Order cannot be cancelled while in status ${synced.status}. Cancellation is allowed only during PLACED or ACCEPTED.`
    );
  }

  const { error: updErr } = await admin
    .from("orders")
    .update({ status: "CANCELLED", cancellation_reason: reason.slice(0, 300) })
    .eq("id", synced.id)
    .eq("user_id", userId)
    .in("status", ["PLACED", "ACCEPTED"]);

  if (updErr) {
    throw new AppError(500, "ORDER_CANCEL_FAILED", updErr.message);
  }

  await admin.from("order_status_events").insert({
    order_id: synced.id,
    from_status: synced.status,
    to_status: "CANCELLED",
    note: reason.slice(0, 300),
    actor: "user",
  });

  // G2: Reconcile learned preferences so cancelled orders are excluded
  await recomputeUserPreferences(userId).catch((err) => {
    console.warn("[G2 Preferences Reconcile Skipped]", err instanceof Error ? err.message : err);
  });

  return trackOrder(userId, synced.id);
}

export async function listOrders(userId: string): Promise<OrderTrackingView[]> {
  const admin = createSupabaseAdminClient();
  const { data: rows, error } = await admin
    .from("orders")
    .select("id")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(50);

  if (error) {
    throw new AppError(500, "ORDER_LIST_FAILED", "Failed to load order history.");
  }

  const results: OrderTrackingView[] = [];
  for (const r of rows ?? []) {
    results.push(await trackOrder(userId, String(r.id)));
  }
  return results;
}
