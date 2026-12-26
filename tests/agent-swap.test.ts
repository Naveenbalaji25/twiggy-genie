import { describe, expect, it, vi } from "vitest";
import {
  parseLessSpicySwapRequest,
  resolveEffectiveSwapBudgetPaise,
  selectLowerSpiceReplacement,
  selectSwapTargetItem,
  type SwapCartItem,
  type SwapMenuCandidate,
} from "@/lib/agent/swap-helper";
import { executeContextualLessSpicySwap } from "@/lib/agent/swap-executor";
import {
  buildGuardedAiToolSet,
  type DetailedToolTrace,
  type ToolInvoker,
} from "@/lib/agent/mcp-bridge";
import type { ProfileRow } from "@/types/database";

const PROFILE: ProfileRow = {
  id: "00000000-0000-0000-0000-000000000099",
  email: "swap-test@twiggy-eval.invalid",
  full_name: "Swap Tester",
  city: "Bengaluru",
  address: "Indiranagar, Bengaluru",
  address_lat: 12.9716,
  address_lng: 77.5946,
  diet: "veg",
  allergens: ["peanut"],
  default_budget_paise: 50000,
  is_eval_user: true,
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
};

const SPICY_ITEM: SwapCartItem = {
  dish_id: "D9001",
  name: "Spicy Paneer Curry",
  quantity: 2,
  spice_level: 3,
  unit_price_paise: 22000,
  unit_price_inr: 220,
  line_total_paise: 44000,
  line_total_inr: 440,
};

const SECOND_PANEER: SwapCartItem = {
  dish_id: "D9002",
  name: "Paneer Tikka Masala",
  quantity: 1,
  spice_level: 4,
  unit_price_paise: 24000,
  unit_price_inr: 240,
  line_total_paise: 24000,
  line_total_inr: 240,
};

const MENU_POOL: SwapMenuCandidate[] = [
  {
    id: "D9001",
    name: "Spicy Paneer Curry",
    spice_level: 3,
    price_paise: 22000,
    price_inr: 220,
    rating: 4.5,
    veg_type: "veg",
    jain_friendly: false,
    allergens: ["dairy"],
    is_safe_for_user: true,
    available_to_order: true,
  },
  {
    id: "D9010",
    name: "Peanut Mild Noodles",
    spice_level: 1,
    price_paise: 18000,
    price_inr: 180,
    rating: 4.9,
    veg_type: "veg",
    jain_friendly: false,
    allergens: ["peanut"],
    is_safe_for_user: false, // blocked by allergen
    available_to_order: true,
  },
  {
    id: "D9011",
    name: "Veg Malai Kofta",
    spice_level: 1,
    price_paise: 23000,
    price_inr: 230,
    rating: 4.6,
    veg_type: "veg",
    jain_friendly: true,
    allergens: ["dairy"],
    is_safe_for_user: true,
    available_to_order: true,
  },
  {
    id: "D9012",
    name: "Pricey Mild Saffron Platter",
    spice_level: 0,
    price_paise: 45000,
    price_inr: 450,
    rating: 4.9,
    veg_type: "veg",
    jain_friendly: true,
    allergens: [],
    is_safe_for_user: true,
    available_to_order: true,
  },
  {
    id: "D9013",
    name: "Unavailable Mild Dal",
    spice_level: 1,
    price_paise: 15000,
    price_inr: 150,
    rating: 4.8,
    veg_type: "veg",
    jain_friendly: true,
    allergens: [],
    is_safe_for_user: true,
    available_to_order: false,
  },
];

describe("Phase 5 contextual less-spicy dish swap (deterministic, zero hardcoded IDs)", () => {
  it("recognizes English, Hinglish, and Tanglish paraphrases and ignores non-swap/compound requests", () => {
    expect(parseLessSpicySwapRequest("Swap the paneer for something less spicy")?.targetHint).toBe("paneer");
    expect(parseLessSpicySwapRequest("Replace my curry with something milder")?.targetHint).toBe("curry");
    expect(parseLessSpicySwapRequest("Change it to a low spice option")?.isLessSpicySwap).toBe(true);
    expect(parseLessSpicySwapRequest("Make it less spicy")?.isLessSpicySwap).toBe(true);
    expect(parseLessSpicySwapRequest("Swap paneer for kam teekha dish")?.targetHint).toBe("paneer");
    expect(parseLessSpicySwapRequest("Replace biryani with kaaram kammi option")?.targetHint).toBe("biryani");
    expect(parseLessSpicySwapRequest("Swap the paneer for something less spicy under ₹250")?.maxBudgetInr).toBe(250);

    // Must NOT hijack negations, discovery, edits, or compound safety/order requests
    expect(parseLessSpicySwapRequest("Don't swap my paneer")).toBeNull();
    expect(parseLessSpicySwapRequest("Find a restaurant with less spicy food")).toBeNull();
    expect(parseLessSpicySwapRequest("Make it two")).toBeNull();
    expect(parseLessSpicySwapRequest("Swap the paneer for something less spicy and place the order")).toBeNull();
    expect(parseLessSpicySwapRequest("I am allergic to dairy, swap the paneer for something less spicy")).toBeNull();
  });

  it("handles single item, explicit ID, ambiguous multi-match, unmatched hint, and empty cart", () => {
    expect(selectSwapTargetItem([], { targetHint: "paneer", explicitDishId: null }).status).toBe("empty_cart");

    const single = selectSwapTargetItem([SPICY_ITEM], { targetHint: "paneer", explicitDishId: null });
    expect(single.status).toBe("matched");

    const multiSameKeyword = selectSwapTargetItem([SPICY_ITEM, SECOND_PANEER], {
      targetHint: "paneer",
      explicitDishId: null,
    });
    expect(multiSameKeyword.status).toBe("ambiguous");

    const explicit = selectSwapTargetItem([SPICY_ITEM, SECOND_PANEER], {
      targetHint: "paneer",
      explicitDishId: "D9002",
    });
    expect(explicit.status).toBe("matched");
    if (explicit.status === "matched") expect(explicit.item.dish_id).toBe("D9002");

    const noMatch = selectSwapTargetItem([SPICY_ITEM], { targetHint: "pizza", explicitDishId: null });
    expect(noMatch.status).toBe("not_found");

    const multiNoHint = selectSwapTargetItem([SPICY_ITEM, SECOND_PANEER], {
      targetHint: null,
      explicitDishId: null,
    });
    expect(multiNoHint.status).toBe("ambiguous");
  });

  it("filters by lower spice, user safety, availability, and budget (accounting for quantity)", () => {
    // Qty = 2, budget = ₹500 -> max unit price = ₹250 -> D9011 (₹230) passes, D9012 (₹450) fails, D9010 unsafe, D9013 unavailable
    const picked = selectLowerSpiceReplacement({
      target: SPICY_ITEM,
      menuDishes: MENU_POOL,
      cartItems: [SPICY_ITEM],
      nextQuantity: 2,
      effectiveBudgetPaise: 50000,
    });
    expect(picked.status).toBe("selected");
    if (picked.status === "selected") {
      expect(picked.replacement.id).toBe("D9011");
      expect(picked.replacement.spice_level).toBeLessThan(SPICY_ITEM.spice_level);
    }

    // Tight budget blocks every safe candidate
    const tight = selectLowerSpiceReplacement({
      target: SPICY_ITEM,
      menuDishes: MENU_POOL,
      cartItems: [SPICY_ITEM],
      nextQuantity: 2,
      effectiveBudgetPaise: 30000,
    });
    expect(tight.status).toBe("none_found");
    if (tight.status === "none_found") expect(tight.reason).toBe("blocked_by_safety_or_budget");

    // Already spice 0
    const mild = selectLowerSpiceReplacement({
      target: { ...SPICY_ITEM, spice_level: 0 },
      menuDishes: MENU_POOL,
      cartItems: [{ ...SPICY_ITEM, spice_level: 0 }],
      nextQuantity: 1,
      effectiveBudgetPaise: null,
    });
    expect(mild.status).toBe("none_found");
    if (mild.status === "none_found") expect(mild.reason).toBe("already_mildest");

    // Stricter request budget overrides higher saved default budget
    expect(resolveEffectiveSwapBudgetPaise(50000, 250)).toBe(25000);
    expect(resolveEffectiveSwapBudgetPaise(20000, 500)).toBe(20000);
  });

  it("executes view_cart -> single get_menu -> add_to_cart(replace) preserving quantity and verifying updated cart", async () => {
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const invoker: ToolInvoker = async (name, args) => {
      calls.push({ name, args });
      if (name === "view_cart") {
        return {
          isError: false,
          text: "cart",
          errorCode: null,
          structuredContent: {
            restaurant: { id: "R900", name: "Spice Craft" },
            items: [SPICY_ITEM],
            total_inr: 440,
          },
        };
      }
      if (name === "get_menu") {
        return {
          isError: false,
          text: "menu",
          errorCode: null,
          structuredContent: {
            total_dishes: MENU_POOL.length,
            safe_dishes_count: 3,
            dishes: MENU_POOL,
          },
        };
      }
      if (name === "add_to_cart") {
        return {
          isError: false,
          text: "replaced",
          errorCode: null,
          structuredContent: {
            item_count: 2,
            total_inr: 460,
            items: [
              {
                dish_id: "D9011",
                name: "Veg Malai Kofta",
                quantity: 2,
                spice_level: 1,
                unit_price_paise: 23000,
                unit_price_inr: 230,
                line_total_paise: 46000,
                line_total_inr: 460,
              },
            ],
          },
        };
      }
      return { isError: true, text: "unexpected", errorCode: "UNEXPECTED", structuredContent: {} };
    };

    const intent = parseLessSpicySwapRequest("Swap the paneer for something less spicy")!;
    const out = await executeContextualLessSpicySwap({ profile: PROFILE, intent, invoker });

    expect(out.swapped).toBe(true);
    expect(calls.map((c) => c.name)).toEqual(["view_cart", "get_menu", "add_to_cart"]);
    expect(calls[1]?.args).toEqual({ restaurant_id: "R900", safe_only: true, max_spice_level: 2 });
    expect(calls[2]?.args).toEqual({
      action: "replace",
      dish_id: "D9001",
      new_dish_id: "D9011",
      quantity: 2,
    });
    expect(out.replyText).toContain("Veg Malai Kofta");
    expect(out.replyText).toContain("× 2");
  });

  it("refuses to claim success if add_to_cart returns mismatched updated cart", async () => {
    const invoker: ToolInvoker = async (name) => {
      if (name === "view_cart") {
        return {
          isError: false,
          text: "cart",
          errorCode: null,
          structuredContent: { restaurant: { id: "R900", name: "Spice Craft" }, items: [SPICY_ITEM] },
        };
      }
      if (name === "get_menu") {
        return { isError: false, text: "menu", errorCode: null, structuredContent: { dishes: MENU_POOL } };
      }
      // Broken response where old dish is still in cart
      return { isError: false, text: "ok", errorCode: null, structuredContent: { items: [SPICY_ITEM] } };
    };

    const out = await executeContextualLessSpicySwap({
      profile: PROFILE,
      intent: parseLessSpicySwapRequest("Swap the paneer for something less spicy")!,
      invoker,
    });
    expect(out.swapped).toBe(false);
    expect(out.replyText).toContain("did not match the expected replacement");
  });

  it("deduplicates repeated identical get_menu calls per turn inside MCP bridge and invalidates view_cart on mutation", async () => {
    const traces: DetailedToolTrace[] = [];
    const invoker = vi.fn<ToolInvoker>(async (name) => ({
      isError: false,
      text: `${name} ok`,
      errorCode: null,
      structuredContent: name === "get_menu" ? { total_dishes: 25, dishes: [] } : { item_count: 1 },
    }));

    const tools = buildGuardedAiToolSet(
      invoker,
      {
        confirmationStepsExecutedThisTurn: 0,
        previewCalledThisTurn: false,
        latestUserText: "swap dish",
        priorTracesByTurn: [],
      },
      traces
    );

    const execMenu = tools.get_menu!.execute!;
    await execMenu({ restaurant_id: "R001" }, { toolCallId: "m1", messages: [], context: {} });
    const dup = (await execMenu(
      { restaurant_id: "R001" },
      { toolCallId: "m2", messages: [], context: {} }
    )) as Record<string, unknown>;
    expect(invoker).toHaveBeenCalledTimes(1);
    expect(dup.already_fetched_this_turn).toBe(true);

    const execCart = tools.view_cart!.execute!;
    await execCart({}, { toolCallId: "c1", messages: [], context: {} });
    await execCart({}, { toolCallId: "c2", messages: [], context: {} });
    expect(invoker).toHaveBeenCalledTimes(2); // view_cart hit cache

    const execAdd = tools.add_to_cart!.execute!;
    await execAdd({ dish_id: "D0001", quantity: 1 }, { toolCallId: "a1", messages: [], context: {} });
    await execCart({}, { toolCallId: "c3", messages: [], context: {} });
    expect(invoker).toHaveBeenCalledTimes(4); // mutation invalidated view_cart cache
  });
});

it("never substitutes the sole item for an unknown explicit dish ID", () => {
  expect(selectSwapTargetItem([SPICY_ITEM], { explicitDishId: "D9999", targetHint: null }).status).toBe("not_found");
});
