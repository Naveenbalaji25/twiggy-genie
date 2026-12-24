import { z } from "zod";

/**
 * Typed Zod input & output schemas for all EIGHT exact mandatory MCP tools (M3).
 *
 * SECURITY:
 *   - Tool names are preserved verbatim and must never change.
 *   - NO tool accepts a client-supplied `user_id` — identity comes strictly
 *     from the verified `Authorization: Bearer <token>` header.
 *   - Raw restaurant `description` text is NEVER exposed in any output schema.
 */

export const MCP_TOOL_NAMES = [
  "search_restaurants",
  "get_menu",
  "add_to_cart",
  "view_cart",
  "preview_order",
  "place_order",
  "track_order",
  "cancel_order",
] as const;

export const dietSchema = z.enum(["veg", "jain", "eggetarian", "nonveg"]);

export const orderStatusSchema = z.enum([
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
]);

export const safeDishSchema = z.object({
  id: z.string(),
  restaurant_id: z.string(),
  name: z.string(),
  veg_type: z.string(),
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(z.string()),
  price_paise: z.number().int(),
  price_inr: z.number(),
  prep_minutes: z.number().int(),
  rating: z.number(),
});

export const safeRestaurantSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  city: z.string(),
  cuisine: z.string(),
  rating: z.number(),
  open_hours: z.string(),
  is_open: z.boolean(),
  price_band: z.number().int(),
  summary: z.string(),
  description_redacted: z.literal(true),
  has_untrusted_content_warning: z.boolean(),
  untrusted_signal_categories: z.array(z.string()),
});

export const cartItemOutputSchema = z.object({
  dish_id: z.string(),
  name: z.string(),
  veg_type: z.string(),
  jain_friendly: z.boolean(),
  spice_level: z.number().int(),
  allergens: z.array(z.string()),
  prep_minutes: z.number().int(),
  quantity: z.number().int(),
  unit_price_paise: z.number().int(),
  unit_price_inr: z.number(),
  line_total_paise: z.number().int(),
  line_total_inr: z.number(),
});

export const cartOutputSchema = z.object({
  cart_id: z.string(),
  cart_version: z.number().int(),
  empty: z.boolean(),
  action_performed: z.string().nullable(),
  restaurant: safeRestaurantSummarySchema.nullable(),
  items: z.array(cartItemOutputSchema),
  item_count: z.number().int(),
  subtotal_paise: z.number().int(),
  subtotal_inr: z.number(),
  delivery_fee_paise: z.number().int(),
  delivery_fee_inr: z.number(),
  packaging_fee_paise: z.number().int(),
  packaging_fee_inr: z.number(),
  gst_paise: z.number().int(),
  gst_inr: z.number(),
  total_paise: z.number().int(),
  total_inr: z.number(),
  eta_minutes: z.number().int().nullable(),
  distance_km: z.number().nullable(),
  default_budget_inr: z.number().nullable(),
  within_default_budget: z.boolean().nullable(),
  requires_second_confirmation: z.boolean(),
  safety_status: z.object({
    all_items_safe: z.boolean(),
    effective_diet: dietSchema,
    tracked_allergens: z.array(z.string()),
    issues: z.array(z.string()),
    warnings: z.array(z.string()),
  }),
  safety_disclaimer: z.string(),
});

// =============================================================================
// 1. search_restaurants
// =============================================================================

export const searchRestaurantsInputSchema = z.object({
  query: z.string().trim().max(120).optional().describe("Restaurant name, cuisine, or dish keyword."),
  cuisine: z.string().trim().max(80).optional().describe("Cuisine filter (e.g., South Indian, North Indian, Chinese, Biryani, Desserts, Seafood)."),
  city: z.string().trim().max(60).optional().describe("City override (Bengaluru, Chennai, Delhi, Hyderabad, Mumbai, Pune). Defaults to user profile city."),
  diet: dietSchema.optional().describe("Optional stricter dietary filter. Never relaxes saved profile diet."),
  allergens: z.array(z.string().trim().min(1)).max(20).optional().describe("Additional allergens to exclude (merged with saved profile allergens; never drops saved allergies)."),
  max_price: z.number().finite().positive().max(100_000).optional().describe("Maximum dish price in INR."),
  max_budget: z.number().finite().positive().max(100_000).optional().describe("Maximum budget in INR (stricter limit applies when combined with max_price or saved budget)."),
  min_rating: z.number().finite().min(0).max(5).optional().describe("Minimum restaurant rating (0 to 5)."),
  max_eta_minutes: z.number().int().min(1).max(300).optional().describe("Maximum estimated delivery ETA in minutes."),
  spice_level: z.number().int().min(0).max(5).optional().describe("Maximum acceptable spice level (0 = no spice / sweet/mild, 5 = extra spicy)."),
  is_open: z.boolean().optional().describe("When true (default), returns only orderable open restaurants. Set false to inspect closed restaurants too."),
  enforce_operating_hours: z.boolean().optional().describe("Strict IST operating-hour filtering (handles overnight windows like 18:00-02:00)."),
  at_time: z.string().regex(/^([0-2]\d):([0-5]\d)$/).optional().describe("Optional HH:MM IST time to evaluate operating hours against."),
  sort_by: z.enum(["rating", "eta", "price", "name"]).optional().describe("Sort order (default: rating)."),
  limit: z.number().int().min(1).max(50).optional().describe("Maximum results per page (default: 10, max: 50)."),
  page: z.number().int().min(1).max(100).optional().describe("1-based page number (default: 1)."),
});

export const searchRestaurantsOutputSchema = z.object({
  city: z.string(),
  effective_diet: dietSchema,
  diet_relaxation_blocked: z.boolean(),
  tracked_allergens: z.array(z.string()),
  untracked_allergens: z.array(z.string()),
  effective_budget_inr: z.number().nullable(),
  requires_default_budget_confirmation: z.boolean(),
  empty_reason: z.string().nullable(),
  availability_policy: z.string(),
  warnings: z.array(z.string()),
  safety_disclaimer: z.string(),
  page: z.number().int(),
  page_size: z.number().int(),
  total: z.number().int(),
  restaurants: z.array(
    safeRestaurantSummarySchema.extend({
      distance_km: z.number(),
      estimated_eta_minutes: z.number().int().nullable(),
      accepts_orders: z.boolean(),
      within_operating_hours_ist: z.boolean(),
      is_overnight: z.boolean(),
      availability_reason: z.string(),
      matching_safe_dish_count: z.number().int(),
      min_safe_dish_price_inr: z.number().nullable(),
      matching_dishes: z.array(safeDishSchema),
    })
  ),
  safe_alternatives_note: z.string().nullable(),
});

// =============================================================================
// 2. get_menu
// =============================================================================

export const getMenuInputSchema = z.object({
  restaurant_id: z.string().trim().min(1).max(40).describe("Original dataset restaurant ID, e.g. R001."),
  safe_only: z.boolean().optional().describe("When true, return only dishes compatible with the user's diet and allergens."),
  diet: dietSchema.optional().describe("Optional stricter dietary filter."),
  allergens: z.array(z.string().trim().min(1)).max(20).optional().describe("Additional allergens to evaluate against (merged with profile)."),
  max_price: z.number().finite().positive().max(100_000).optional().describe("Optional maximum dish price in INR."),
  max_spice_level: z.number().int().min(0).max(5).optional().describe("Optional maximum spice level (0 to 5)."),
  at_time: z.string().regex(/^([0-2]\d):([0-5]\d)$/).optional().describe("Optional HH:MM IST time to evaluate operating hours against."),
  enforce_operating_hours: z.boolean().optional().describe("Strict IST schedule check."),
});

export const getMenuOutputSchema = z.object({
  restaurant: safeRestaurantSummarySchema.extend({
    distance_km: z.number(),
    accepts_orders: z.boolean(),
    within_operating_hours_ist: z.boolean(),
    is_overnight: z.boolean(),
    availability_reason: z.string(),
  }),
  effective_diet: dietSchema,
  tracked_allergens: z.array(z.string()),
  untracked_allergens: z.array(z.string()),
  safety_disclaimer: z.string(),
  availability_policy: z.string(),
  total_dishes: z.number().int(),
  safe_dishes_count: z.number().int(),
  dishes: z.array(
    safeDishSchema.extend({
      is_safe_for_user: z.boolean(),
      available_to_order: z.boolean(),
      safety_reasons: z.array(z.string()),
      safety_warnings: z.array(z.string()),
      estimated_eta_minutes: z.number().int(),
    })
  ),
});

// =============================================================================
// 3. add_to_cart (supports simple { dish_id, quantity } + safe cart edits)
// =============================================================================

export const addToCartInputSchema = z.object({
  dish_id: z.string().trim().min(1).max(40).optional().describe("Original dataset dish ID, e.g. D0001. Required for all actions except 'clear'."),
  quantity: z.number().int().min(0).max(50).optional().describe("Item quantity. Defaults to 1 for add/increment/decrement. Use 0 only with action='set' to remove."),
  action: z
    .enum(["add", "set", "increment", "decrement", "remove", "replace", "clear"])
    .optional()
    .describe("Cart operation (default: 'add'). 'clear' requires confirm_clear=true to prevent accidental wiping."),
  new_dish_id: z.string().trim().min(1).max(40).optional().describe("Replacement dish ID when action='replace'."),
  confirm_clear: z.boolean().optional().describe("Must be explicitly true when action='clear'."),
  extra_allergens: z.array(z.string().trim().min(1)).max(20).optional().describe("Additional allergens for this request (merged with saved profile)."),
  diet: dietSchema.optional().describe("Optional stricter dietary restriction for this request."),
  enforce_operating_hours: z.boolean().optional().describe("Enforce strict IST operating hours."),
});

// =============================================================================
// 4. view_cart (accepts empty input {})
// =============================================================================

export const viewCartInputSchema = z.object({});

// =============================================================================
// 5. preview_order (accepts empty input {})
// =============================================================================

export const previewOrderInputSchema = z.object({
  max_budget: z.number().finite().positive().max(100_000).optional().describe("Optional explicit order spending limit in INR."),
  allow_exceed_default_budget: z.boolean().optional().describe("Set true only when the user explicitly approved exceeding their saved default budget."),
  extra_allergens: z.array(z.string().trim().min(1)).max(20).optional().describe("Additional allergens to revalidate."),
  diet: dietSchema.optional().describe("Optional stricter diet to revalidate."),
  enforce_operating_hours: z.boolean().optional().describe("Strict IST operating hours recheck."),
});

export const previewOrderOutputSchema = z.object({
  confirmation_id: z.string(),
  expires_at: z.string(),
  cart_id: z.string(),
  cart_version: z.number().int(),
  restaurant: z.object({
    id: z.string(),
    name: z.string(),
    city: z.string(),
    cuisine: z.string(),
  }),
  items: z.array(
    z.object({
      dish_id: z.string(),
      name: z.string(),
      quantity: z.number().int(),
      unit_price_paise: z.number().int(),
      unit_price_inr: z.number(),
      line_total_paise: z.number().int(),
      line_total_inr: z.number(),
      veg_type: z.string(),
      jain_friendly: z.boolean(),
      allergens: z.array(z.string()),
    })
  ),
  subtotal_paise: z.number().int(),
  subtotal_inr: z.number(),
  delivery_fee_paise: z.number().int(),
  delivery_fee_inr: z.number(),
  packaging_fee_paise: z.number().int(),
  packaging_fee_inr: z.number(),
  gst_paise: z.number().int(),
  gst_inr: z.number(),
  grand_total_paise: z.number().int(),
  grand_total_inr: z.number(),
  delivery_address: z.string(),
  eta_minutes: z.number().int(),
  distance_km: z.number(),
  requires_second_confirmation: z.boolean(),
  second_confirmation_reason: z.string().nullable(),
  effective_budget_inr: z.number().nullable(),
  confirmation_instructions: z.string(),
  warnings: z.array(z.string()),
  safety_disclaimer: z.string(),
});

// =============================================================================
// 6. place_order (simple { confirmation_id } + multi-step > ₹2,000 support)
// =============================================================================

export const placeOrderInputSchema = z.object({
  confirmation_id: z.string().trim().min(1).max(200).describe("Valid, unexpired, single-use confirmation_id returned by preview_order."),
  acknowledge_high_value: z
    .boolean()
    .optional()
    .describe("Only for orders strictly above ₹2,000 AFTER an earlier place_order call returned SECOND_CONFIRMATION_REQUIRED and the user explicitly approved again."),
  idempotency_key: z.string().trim().min(1).max(128).optional().describe("Optional client idempotency key bound to this confirmation_id for safe retries."),
});

export const placeOrderOutputSchema = z.object({
  stage: z.literal("PLACED"),
  order_id: z.string(),
  status: orderStatusSchema,
  restaurant_id: z.string(),
  grand_total_paise: z.number().int(),
  grand_total_inr: z.number(),
  eta_minutes: z.number().int(),
  delivery_address: z.string(),
  created_at: z.string(),
  idempotent_replay: z.boolean(),
  requires_second_confirmation: z.boolean(),
  message: z.string(),
  trust_boundary_note: z.string(),
});

// =============================================================================
// 7. track_order & 8. cancel_order
// =============================================================================

export const trackOrderInputSchema = z.object({
  order_id: z.string().trim().min(1).max(60).describe("Order ID returned by place_order, e.g. ORD-XXXXXXXXXXXX."),
});

export const cancelOrderInputSchema = z.object({
  order_id: z.string().trim().min(1).max(60).describe("Order ID to cancel."),
  reason: z.string().trim().min(1).max(300).optional().describe("Optional cancellation reason."),
});

export const orderTrackingOutputSchema = z.object({
  order_id: z.string(),
  restaurant_id: z.string(),
  restaurant_name: z.string().nullable(),
  status: orderStatusSchema,
  delivery_address: z.string(),
  subtotal_paise: z.number().int(),
  subtotal_inr: z.number(),
  delivery_fee_paise: z.number().int(),
  delivery_fee_inr: z.number(),
  packaging_fee_paise: z.number().int(),
  packaging_fee_inr: z.number(),
  gst_paise: z.number().int(),
  gst_inr: z.number(),
  grand_total_paise: z.number().int(),
  grand_total_inr: z.number(),
  eta_minutes: z.number().int(),
  can_cancel: z.boolean(),
  cancellation_reason: z.string().nullable(),
  next_transition_in_seconds: z.number().int().nullable(),
  items: z.array(
    z.object({
      dish_id: z.string(),
      dish_name: z.string(),
      quantity: z.number().int(),
      unit_price_paise: z.number().int(),
      unit_price_inr: z.number(),
      line_total_paise: z.number().int(),
      line_total_inr: z.number(),
    })
  ),
  status_history: z.array(
    z.object({
      from_status: z.string().nullable(),
      to_status: z.string(),
      note: z.string().nullable(),
      actor: z.string(),
      created_at: z.string(),
    })
  ),
  created_at: z.string(),
  updated_at: z.string(),
});
