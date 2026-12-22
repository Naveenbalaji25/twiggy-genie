/**
 * Database row types matching:
 *   - supabase/migrations/0001_core_schema.sql
 *   - supabase/migrations/0002_extended_schema.sql
 *
 * Keep monetary fields suffixed with `_paise` (integer paise; ₹1 = 100 paise).
 */

export const DIET_VALUES = ["veg", "jain", "eggetarian", "nonveg"] as const;
export type UserDiet = (typeof DIET_VALUES)[number];

export const VEG_TYPES = ["veg", "egg", "nonveg"] as const;
export type VegType = (typeof VEG_TYPES)[number];

export const ALLERGEN_VALUES = [
  "dairy",
  "egg",
  "gluten",
  "peanut",
  "shellfish",
  "soy",
  "tree_nut",
] as const;
export type Allergen = (typeof ALLERGEN_VALUES)[number];

export const ORDER_STATUSES = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const CITIES = [
  "Bengaluru",
  "Chennai",
  "Delhi",
  "Hyderabad",
  "Mumbai",
  "Pune",
] as const;
export type SupportedCity = (typeof CITIES)[number];

export interface ProfileRow {
  id: string;
  email: string | null;
  full_name: string;
  city: string;
  address: string;
  address_lat: number;
  address_lng: number;
  diet: UserDiet;
  allergens: Allergen[];
  default_budget_paise: number | null;
  is_eval_user: boolean;
  created_at: string;
  updated_at: string;
}

export interface RestaurantRow {
  id: string; // e.g., 'R001'
  name: string;
  city: string;
  cuisine: string;
  description: string; // RAW untrusted vendor text
  description_has_injection_signal: boolean;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string; // e.g., '10:00-23:00' or '18:00-02:00'
  is_open: boolean;
  price_band: number; // 1..4
  created_at?: string;
}

export interface DishRow {
  id: string; // e.g., 'D0001'
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number; // 0..5 (430 dataset dishes have 0)
  allergens: Allergen[];
  price_paise: number;
  prep_minutes: number;
  rating: number;
  created_at?: string;
}

export interface CartRow {
  id: string;
  user_id: string;
  restaurant_id: string | null;
  status: "active" | "checked_out" | "abandoned";
  version: number;
  created_at: string;
  updated_at: string;
}

export interface CartItemRow {
  id: string;
  cart_id: string;
  dish_id: string;
  quantity: number;
  unit_price_paise: number;
  created_at: string;
  updated_at: string;
}

export interface OrderConfirmationRow {
  id: string;
  confirmation_code_hash: string;
  user_id: string;
  cart_id: string;
  cart_version: number;
  cart_snapshot: Record<string, unknown>;
  subtotal_paise: number;
  delivery_fee_paise: number;
  packaging_fee_paise: number;
  gst_paise: number;
  total_paise: number;
  eta_minutes: number;
  delivery_address_snapshot: string;
  requires_second_confirmation: boolean;
  first_confirmed_at: string | null;
  second_confirmed_at: string | null;
  expires_at: string;
  used_at: string | null;
  invalidated_at: string | null;
  created_at: string;
}

export interface OrderRow {
  id: string; // 'ORD-...'
  user_id: string;
  restaurant_id: string;
  confirmation_id: string;
  status: OrderStatus;
  delivery_address: string;
  delivery_lat: number;
  delivery_lng: number;
  subtotal_paise: number;
  delivery_fee_paise: number;
  packaging_fee_paise: number;
  gst_paise: number;
  total_paise: number;
  eta_minutes: number;
  idempotency_key: string | null;
  cancellation_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface OrderItemRow {
  id: string;
  order_id: string;
  dish_id: string;
  dish_name_snapshot: string;
  veg_type_snapshot: VegType;
  jain_friendly_snapshot: boolean;
  allergens_snapshot: Allergen[];
  quantity: number;
  unit_price_paise: number;
  line_total_paise: number;
}

export interface OrderStatusEventRow {
  id: string;
  order_id: string;
  from_status: OrderStatus | null;
  to_status: OrderStatus;
  note: string | null;
  actor: string;
  created_at: string;
}
