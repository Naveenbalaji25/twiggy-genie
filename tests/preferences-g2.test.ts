import { describe, expect, it } from "vitest";
import { aggregatePreferencesFromOrders } from "@/lib/services/preferences";
import { buildGenieSystemPrompt } from "@/lib/agent/prompt";
import type { ProfileRow } from "@/types/database";

const USER_PROFILE: ProfileRow = {
  id: "00000000-0000-0000-0000-000000000777",
  email: "g2@twiggy-eval.invalid",
  full_name: "G2 Tester",
  city: "Chennai",
  address: "Adyar, Chennai",
  address_lat: 13.0067,
  address_lng: 80.257,
  diet: "jain",
  allergens: ["peanut", "dairy"],
  default_budget_paise: 40000,
  is_eval_user: true,
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
};

describe("G2 Persistent Preference Memory aggregation", () => {
  it("computes preferred cuisines, favorite dishes, weighted spice level, and average spend deterministically", () => {
    const restaurants = new Map([
      ["R001", { cuisine: "South Indian", name: "Dosa House" }],
      ["R002", { cuisine: "North Indian", name: "Paneer Studio" }],
    ]);
    const dishes = new Map([
      ["D0001", { spice_level: 1, name: "Mild Idli" }],
      ["D0002", { spice_level: 3, name: "Spicy Pongal" }],
      ["D0003", { spice_level: 2, name: "Dal Tadka" }],
    ]);

    const orders = [
      { id: "ORD-1", restaurant_id: "R001", total_paise: 30000, status: "DELIVERED", created_at: "2026-12-20T10:00:00Z" },
      { id: "ORD-2", restaurant_id: "R001", total_paise: 40000, status: "PLACED", created_at: "2026-12-22T10:00:00Z" },
      { id: "ORD-3", restaurant_id: "R002", total_paise: 20000, status: "OUT_FOR_DELIVERY", created_at: "2026-12-21T10:00:00Z" },
      // Cancelled order MUST be completely excluded!
      { id: "ORD-X", restaurant_id: "R002", total_paise: 999900, status: "CANCELLED", created_at: "2026-12-24T10:00:00Z" },
    ];

    const items = [
      { order_id: "ORD-1", dish_id: "D0001", quantity: 3 },
      { order_id: "ORD-2", dish_id: "D0002", quantity: 1 },
      { order_id: "ORD-3", dish_id: "D0003", quantity: 2 },
      { order_id: "ORD-X", dish_id: "D0002", quantity: 99 }, // excluded
    ];

    const res = aggregatePreferencesFromOrders({
      orders,
      orderItems: items,
      restaurantsById: restaurants,
      dishesById: dishes,
    });

    expect(res.order_count).toBe(3);
    expect(res.preferred_cuisines).toEqual(["South Indian", "North Indian"]);
    expect(res.favorite_dish_ids).toEqual(["D0001", "D0003", "D0002"]);
    expect(res.avg_order_paise).toBe(30000);
    // Weighted spice: (1*3 + 3*1 + 2*2) / 6 = 10 / 6 = 1.66 -> 2
    expect(res.preferred_spice_level).toBe(2);
    expect(res.last_ordered_restaurant_id).toBe("R001"); // newest non-cancelled order

    // Running twice yields identical output (idempotent by construction!)
    const replay = aggregatePreferencesFromOrders({
      orders,
      orderItems: items,
      restaurantsById: restaurants,
      dishesById: dishes,
    });
    expect(replay).toEqual(res);
  });

  it("resets cleanly to empty defaults when all orders are cancelled", () => {
    const res = aggregatePreferencesFromOrders({
      orders: [
        { id: "ORD-X", restaurant_id: "R001", total_paise: 50000, status: "CANCELLED", created_at: "2026-12-24T10:00:00Z" },
      ],
      orderItems: [{ order_id: "ORD-X", dish_id: "D0001", quantity: 2 }],
      restaurantsById: new Map(),
      dishesById: new Map(),
    });
    expect(res.order_count).toBe(0);
    expect(res.preferred_cuisines).toEqual([]);
    expect(res.avg_order_paise).toBeNull();
    expect(res.last_ordered_restaurant_id).toBeNull();
  });

  it("keeps explicit profile restrictions dominant over soft preference hints in system prompt", () => {
    const prompt = buildGenieSystemPrompt(USER_PROFILE, {
      preferred_cuisines: ["South Indian"],
      favorite_dish_ids: ["D0001"],
      preferred_spice_level: 1,
      avg_order_paise: 32000,
      last_ordered_restaurant_id: "R001",
      order_count: 4,
    });
    expect(prompt).toContain("diet=jain");
    expect(prompt).toContain("peanut, dairy");
    expect(prompt).toContain("₹400");
    expect(prompt).toContain("South Indian");
    expect(prompt).toContain("never override allergies/diet/budget");
  });
});
