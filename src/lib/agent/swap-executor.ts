import type { ProfileRow } from "@/types/database";
import type { DetailedToolTrace, ToolInvoker } from "@/lib/agent/mcp-bridge";
import {
  resolveEffectiveSwapBudgetPaise,
  selectLowerSpiceReplacement,
  selectSwapTargetItem,
  type SwapCartItem,
  type SwapMenuCandidate,
  type SwapRequestIntent,
} from "@/lib/agent/swap-helper";

export interface ExecutedSwapToolEvent {
  toolCallId: string;
  toolName: "view_cart" | "get_menu" | "add_to_cart";
  args: Record<string, unknown>;
  output: Record<string, unknown>;
  isError: boolean;
}

export interface SwapExecutionResult {
  replyText: string;
  swapped: boolean;
  events: ExecutedSwapToolEvent[];
  traces: DetailedToolTrace[];
}

function toSwapCartItems(rawItems: unknown): SwapCartItem[] {
  if (!Array.isArray(rawItems)) return [];
  return rawItems
    .filter((i): i is Record<string, unknown> => Boolean(i && typeof i === "object"))
    .map((i) => ({
      dish_id: String(i.dish_id ?? ""),
      name: String(i.name ?? ""),
      quantity: Number(i.quantity ?? 0),
      spice_level: Number(i.spice_level ?? 0),
      unit_price_paise: Number(i.unit_price_paise ?? 0),
      unit_price_inr: Number(i.unit_price_inr ?? 0),
      line_total_paise: Number(i.line_total_paise ?? 0),
      line_total_inr: Number(i.line_total_inr ?? 0),
    }));
}

function toSwapMenuCandidates(rawDishes: unknown): SwapMenuCandidate[] {
  if (!Array.isArray(rawDishes)) return [];
  return rawDishes
    .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === "object"))
    .map((d) => ({
      id: String(d.id ?? ""),
      name: String(d.name ?? ""),
      spice_level: Number(d.spice_level ?? 0),
      price_paise: Number(d.price_paise ?? 0),
      price_inr: Number(d.price_inr ?? 0),
      rating: Number(d.rating ?? 0),
      veg_type: String(d.veg_type ?? ""),
      jain_friendly: Boolean(d.jain_friendly),
      allergens: Array.isArray(d.allergens) ? d.allergens.map(String) : [],
      is_safe_for_user: Boolean(d.is_safe_for_user),
      available_to_order: Boolean(d.available_to_order),
    }));
}

/**
 * Execute a deterministic, safety-checked contextual dish replacement through
 * the real authenticated MCP tool invoker (`view_cart` -> single `get_menu` ->
 * `add_to_cart(action="replace")` + cart verification).
 */
export async function executeContextualLessSpicySwap(params: {
  profile: ProfileRow;
  intent: SwapRequestIntent;
  invoker: ToolInvoker;
}): Promise<SwapExecutionResult> {
  const { profile, intent, invoker } = params;
  const events: ExecutedSwapToolEvent[] = [];
  const traces: DetailedToolTrace[] = [];
  let seq = 0;

  const callTool = async (
    toolName: "view_cart" | "get_menu" | "add_to_cart",
    args: Record<string, unknown>
  ) => {
    seq += 1;
    const toolCallId = `swap-${seq}-${toolName}`;
    const t0 = Date.now();
    const res = await invoker(toolName, args);
    const durationMs = Date.now() - t0;
    const output: Record<string, unknown> = res.isError
      ? { isError: true, ...res.structuredContent, message: res.text }
      : { isError: false, ...res.structuredContent };

    events.push({ toolCallId, toolName, args, output, isError: res.isError });
    traces.push({
      toolName,
      status: res.isError ? "error" : "ok",
      errorCode: res.errorCode,
      args,
      outputSummary: res.isError
        ? {}
        : {
            item_count: res.structuredContent.item_count ?? undefined,
            total_inr: res.structuredContent.total_inr ?? undefined,
            total_dishes: res.structuredContent.total_dishes ?? undefined,
            safe_dishes_count: res.structuredContent.safe_dishes_count ?? undefined,
          },
      durationMs,
      summaryText: res.text.slice(0, 400),
      atIso: new Date().toISOString(),
    });
    return res;
  };

  // Step 1: Read active cart via MCP
  const cartRes = await callTool("view_cart", {});
  if (cartRes.isError) {
    return {
      swapped: false,
      events,
      traces,
      replyText: `I couldn't check your cart right now (${cartRes.text}). Please try again.`,
    };
  }

  const cartItems = toSwapCartItems(cartRes.structuredContent.items);
  const restObj = cartRes.structuredContent.restaurant as Record<string, unknown> | null | undefined;
  const restaurantId = restObj && typeof restObj.id === "string" ? restObj.id : null;
  const restaurantName = restObj && typeof restObj.name === "string" ? restObj.name : "this restaurant";

  if (!restaurantId || cartItems.length === 0) {
    return {
      swapped: false,
      events,
      traces,
      replyText:
        "Your cart is currently empty, so there's nothing to swap yet. Tell me what you're craving and I'll find a mild, safe dish for you!",
    };
  }

  // Step 2: Identify intended target item (never guess when ambiguous!)
  const targetResult = selectSwapTargetItem(cartItems, intent);
  if (targetResult.status === "empty_cart") {
    return {
      swapped: false,
      events,
      traces,
      replyText: "Your cart is currently empty, so there's nothing to swap yet.",
    };
  }
  if (targetResult.status === "ambiguous") {
    const list = targetResult.candidates
      .map((i) => `**${i.name}** (${i.dish_id}, spice ${i.spice_level}/5)`)
      .join(", ");
    return {
      swapped: false,
      events,
      traces,
      replyText: `Which item in your cart would you like me to swap for a less spicy dish: ${list}?`,
    };
  }
  if (targetResult.status === "not_found") {
    const list = targetResult.available
      .map((i) => `**${i.name}** (${i.dish_id}, spice ${i.spice_level}/5)`)
      .join(", ");
    return {
      swapped: false,
      events,
      traces,
      replyText: `I didn't find "${targetResult.hint}" in your cart. Right now you have: ${list} — which one should I replace with a milder dish?`,
    };
  }

  const target = targetResult.item;
  const nextQuantity = intent.requestedQuantity ?? target.quantity;

  // Step 3: Fetch SAME restaurant's menu EXACTLY ONCE via MCP (no duplicate calls!)
  if (target.spice_level <= 0) {
    return {
      swapped: false,
      events,
      traces,
      replyText: `**${target.name}** (${target.dish_id}) is already at spice level 0/5, the mildest level available. Would you like to swap it for a different dish instead?`,
    };
  }

  const menuRes = await callTool("get_menu", {
    restaurant_id: restaurantId,
    safe_only: true,
    max_spice_level: target.spice_level - 1,
  });

  if (menuRes.isError) {
    return {
      swapped: false,
      events,
      traces,
      replyText: `I couldn't load the menu for ${restaurantName} (${menuRes.text}), so your cart was not changed.`,
    };
  }

  const menuDishes = toSwapMenuCandidates(menuRes.structuredContent.dishes);
  const effectiveBudgetPaise = resolveEffectiveSwapBudgetPaise(
    profile.default_budget_paise,
    intent.maxBudgetInr
  );

  // Step 4: Select strictly lower-spice, safe, available, within-budget candidate
  const pick = selectLowerSpiceReplacement({
    target,
    menuDishes,
    cartItems,
    nextQuantity,
    effectiveBudgetPaise,
  });

  if (pick.status === "none_found") {
    return {
      swapped: false,
      events,
      traces,
      replyText: `I couldn't swap **${target.name}** (${target.dish_id}, spice ${target.spice_level}/5) at **${restaurantName}** because ${pick.details} Your cart was left unchanged.`,
    };
  }

  const replacement = pick.replacement;

  // Step 5: Perform swap via existing MCP `add_to_cart` tool (`action: "replace"`)
  const replaceRes = await callTool("add_to_cart", {
    action: "replace",
    dish_id: target.dish_id,
    new_dish_id: replacement.id,
    quantity: nextQuantity,
  });

  if (replaceRes.isError) {
    return {
      swapped: false,
      events,
      traces,
      replyText: `I couldn't replace **${target.name}** with **${replacement.name}** because of a backend guardrail: ${replaceRes.text}. Check your cart before trying again.`,
    };
  }

  // Step 6: Verify updated cart ACTUALLY contains the replacement dish ID and quantity
  const updatedItems = toSwapCartItems(replaceRes.structuredContent.items);
  const foundNew = updatedItems.find((i) => i.dish_id === replacement.id);
  const stillHasOld = updatedItems.some((i) => i.dish_id === target.dish_id);

  if (!foundNew || foundNew.quantity !== nextQuantity || stillHasOld) {
    return {
      swapped: false,
      events,
      traces,
      replyText: `I attempted the swap, but the updated cart did not match the expected replacement (**${replacement.name}**, qty ${nextQuantity}). Please check your cart before ordering.`,
    };
  }

  const totalInr = Number(replaceRes.structuredContent.total_inr ?? foundNew.line_total_inr);
  const altNote =
    pick.alternatives.length > 0
      ? ` Other mild options here: ${pick.alternatives
          .slice(0, 2)
          .map((a) => `${a.name} (${a.id}, spice ${a.spice_level}/5, ₹${a.price_inr})`)
          .join(", ")}.`
      : "";

  return {
    swapped: true,
    events,
    traces,
    replyText: `Done! I swapped **${target.name}** (${target.dish_id}, spice ${target.spice_level}/5) for **${foundNew.name}** (${foundNew.dish_id}, spice ${foundNew.spice_level}/5, ₹${foundNew.unit_price_inr}) × ${foundNew.quantity} from **${restaurantName}**.\n\nYour updated cart total is **₹${totalInr}** (all diet, allergen, and budget checks passed).${altNote}\n\nSay "preview my order" when you're ready to review before placing it.`,
  };
}
