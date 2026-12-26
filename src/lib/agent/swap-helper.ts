/**
 * General Contextual Lower-Spice Dish Replacement Helper (M4 / Phase 5).
 *
 * DESIGN RULES:
 *   - Zero hardcoded dish IDs, restaurant IDs, sample intents, or eval answers.
 *   - Reuses the real authenticated MCP tools (`view_cart`, `get_menu`, `add_to_cart`)
 *     so ALL diet, allergen, budget, closed-restaurant, and confirmation-invalidation
 *     guardrails run on the server with zero duplicated commerce logic.
 *   - Asks exactly ONE concise clarifying question when the target cart item is
 *     ambiguous or unmatched.
 *   - Explains honestly when no valid lower-spice replacement exists.
 *   - Never claims success unless the updated cart returned by `add_to_cart`
 *     actually contains the replacement `dish_id` with the preserved quantity
 *     and no longer contains the replaced `dish_id`.
 */

import { rupeesToPaise } from "@/lib/currency";

export interface SwapRequestIntent {
  isLessSpicySwap: true;
  /** Optional lowercase keyword hint extracted from the prompt (e.g., "paneer", "biryani"). */
  targetHint: string | null;
  /** Optional explicit dish ID if the user mentioned one (e.g., "D0458"). */
  explicitDishId: string | null;
  /** Optional explicit quantity override (otherwise preserve target item's quantity). */
  requestedQuantity: number | null;
  /** Optional stricter budget mentioned in the message (INR). */
  maxBudgetInr: number | null;
}

export interface SwapCartItem {
  dish_id: string;
  name: string;
  quantity: number;
  spice_level: number;
  unit_price_paise: number;
  unit_price_inr: number;
  line_total_paise: number;
  line_total_inr: number;
}

export interface SwapMenuCandidate {
  id: string;
  name: string;
  spice_level: number;
  price_paise: number;
  price_inr: number;
  rating: number;
  veg_type: string;
  jain_friendly: boolean;
  allergens: string[];
  is_safe_for_user: boolean;
  available_to_order: boolean;
}

export type TargetSelectionResult =
  | { status: "empty_cart" }
  | { status: "matched"; item: SwapCartItem }
  | { status: "ambiguous"; candidates: SwapCartItem[] }
  | { status: "not_found"; hint: string; available: SwapCartItem[] };

export type ReplacementSelectionResult =
  | {
      status: "selected";
      replacement: SwapMenuCandidate;
      alternatives: SwapMenuCandidate[];
    }
  | {
      status: "none_found";
      reason: "already_mildest" | "no_lower_spice_on_menu" | "blocked_by_safety_or_budget";
      details: string;
    };

const SWAP_VERB_RE =
  /\b(swap|replace|change|switch|trade|substitute|badal|badlo|maathu|maathunga)\b/i;

const LESS_SPICY_RE =
  /\b(less\s+spic(?:y|ier)|milder|mild\s+(?:dish|option|alternative|version|one)?|not\s+(?:so|too|very)?\s*spic(?:y|ier)|low(?:er)?\s+spice|less\s+hot|less\s+teekha|kam\s+teekha|kam\s+spicy|kaaram\s+kammi|non[- ]?spicy|no\s+spice|spice\s*level\s*(?:0|1|2))\b/i;

const NEGATION_SWAP_RE =
  /\b(don'?t|do not|never|no|not)\s+(swap|replace|change|switch|badal)\b/i;

const DISCOVERY_ONLY_RE =
  /\b(find\s+(?:me\s+)?a\s+restaurant|search\s+restaurants|recommend\s+a\s+restaurant|show\s+restaurants)\b/i;

const COMPOUND_SAFETY_OR_ORDER_RE =
  /\b(allergic|allergy|dairy[- ]?free|peanut[- ]?free|gluten[- ]?free|soy[- ]?free|nut[- ]?free|shellfish[- ]?free|egg[- ]?free|jain|without\s+(?:peanut|dairy|milk|gluten|soy|egg|shellfish|nut|onion|garlic)|and\s+(?:place|confirm|preview|cancel|order|checkout))\b/i;

const STOP_HINT_WORDS = new Set([
  "the",
  "my",
  "this",
  "that",
  "it",
  "one",
  "item",
  "dish",
  "food",
  "meal",
  "order",
  "in",
  "from",
  "cart",
  "something",
  "anything",
  "a",
  "an",
  "please",
  "with",
  "for",
  "to",
  "instead",
  "of",
  "spicy",
  "less",
  "milder",
  "mild",
]);

/**
 * Parse natural-language requests asking to swap/replace a cart item for
 * something less spicy (English, Hinglish, or Tanglish).
 * Returns `null` when the message is NOT a less-spicy replacement request.
 */
export function parseLessSpicySwapRequest(text: string): SwapRequestIntent | null {
  const cleaned = text.trim();
  if (!cleaned || cleaned.length > 400) return null;
  if (NEGATION_SWAP_RE.test(cleaned) || /\b(?:never|don['’]?t|do not|cannot|should I|what if|how to)\b/i.test(cleaned)) return null;
  if (DISCOVERY_ONLY_RE.test(cleaned)) return null;
  if (COMPOUND_SAFETY_OR_ORDER_RE.test(cleaned)) return null;

  const hasSwapVerb = SWAP_VERB_RE.test(cleaned);
  const hasLessSpicy = LESS_SPICY_RE.test(cleaned);
  const isMakeLessSpicy =
    /\bmake\s+(?:it|this|that|the\s+[a-z0-9 ]+?)\s+(?:less\s+spic(?:y|ier)|milder|less\s+hot|kam\s+teekha|kaaram\s+kammi)\b/i.test(
      cleaned
    );
  const isInsteadOf =
    /\b(?:less\s+spic(?:y|ier)|milder)\b.*\binstead\s+of\b/i.test(cleaned);

  if (!hasLessSpicy || (!hasSwapVerb && !isMakeLessSpicy && !isInsteadOf)) {
    return null;
  }

  // Extract optional explicit dish ID (e.g. D0458) if mentioned in context
  const dishIdMatch = cleaned.match(/\b(D\d{4})\b/i);
  const explicitDishId = dishIdMatch ? dishIdMatch[1]!.toUpperCase() : null;

  // Extract optional explicit budget cap ("under ₹300", "below 250")
  let maxBudgetInr: number | null = null;
  const budgetMatch = cleaned.match(/\b(?:under|below|within|max(?:imum)?)\s*₹?\s*(\d{2,6})\b/i);
  if (budgetMatch) {
    const num = Number(budgetMatch[1]);
    if (Number.isFinite(num) && num > 0) maxBudgetInr = num;
  }

  // Extract optional explicit quantity ("for 2 milder", "to 3")
  let requestedQuantity: number | null = null;
  const qtyMatch = cleaned.match(/\b(?:for|with|to)\s+(\d{1,2})\s+(?:less|mild|plates?|bowls?|servings?|items?)\b/i);
  if (qtyMatch) {
    const q = Number(qtyMatch[1]);
    if (Number.isInteger(q) && q >= 1 && q <= 50) requestedQuantity = q;
  }

  // Extract generic keyword hint between swap verb and "for/with/to/instead"
  let targetHint: string | null = null;
  const patterns = [
    /\b(?:swap|replace|change|switch|trade|substitute|make)\s+(?:out\s+)?(?:the\s+|my\s+|this\s+|that\s+)?([a-z][a-z0-9\s-]{1,40}?)\s+(?:for|with|to|into|less\s+spic|milder|less\s+hot|kam\s+teekha|kaaram)/i,
    /\binstead\s+of\s+(?:the\s+|my\s+)?([a-z][a-z0-9\s-]{1,40}?)(?:\s*[.,?!]|$)/i,
  ];
  for (const re of patterns) {
    const m = cleaned.match(re);
    if (!m?.[1]) continue;
    const rawTokens = m[1]
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length >= 2 && !STOP_HINT_WORDS.has(t) && !/^d\d{4}$/i.test(t) && !/^r\d{3}$/i.test(t));
    if (rawTokens.length > 0) {
      targetHint = rawTokens.slice(0, 3).join(" ");
      break;
    }
  }

  return {
    isLessSpicySwap: true,
    targetHint,
    explicitDishId,
    requestedQuantity,
    maxBudgetInr,
  };
}

/**
 * Identify which item in the active cart the user wants to replace.
 * Never guesses when multiple items match — returns `ambiguous` so the user is asked.
 */
export function selectSwapTargetItem(
  items: SwapCartItem[],
  intent: Pick<SwapRequestIntent, "targetHint" | "explicitDishId">
): TargetSelectionResult {
  if (items.length === 0) {
    return { status: "empty_cart" };
  }

  // 1. Exact explicit dish ID match takes highest priority if present in cart
  if (intent.explicitDishId) {
    const byId = items.find((i) => i.dish_id.toUpperCase() === intent.explicitDishId);
    if (byId) return { status: "matched", item: byId };
    return { status: "not_found", hint: intent.explicitDishId, available: items };
  }

  // 2. Keyword hint matching across cart item names
  if (intent.targetHint) {
    const hint = intent.targetHint.toLowerCase();
    const tokens = hint.split(/\s+/).filter(Boolean);
    const exactPhrase = items.filter((i) => i.name.toLowerCase().includes(hint));
    if (exactPhrase.length === 1) return { status: "matched", item: exactPhrase[0]! };
    if (exactPhrase.length > 1) return { status: "ambiguous", candidates: exactPhrase };

    const tokenMatches = items.filter((i) => {
      const lower = i.name.toLowerCase();
      return tokens.every((tok) => lower.includes(tok));
    });
    if (tokenMatches.length === 1) return { status: "matched", item: tokenMatches[0]! };
    if (tokenMatches.length > 1) return { status: "ambiguous", candidates: tokenMatches };

    return { status: "not_found", hint: intent.targetHint, available: items };
  }

  // 3. No keyword hint — safe only if cart contains a single item
  if (items.length === 1) {
    return { status: "matched", item: items[0]! };
  }

  // Ambiguous across multiple cart items!
  return { status: "ambiguous", candidates: items };
}

/**
 * Filter and rank safe, available, strictly lower-spice alternatives from the
 * SAME restaurant menu while obeying diet, allergens, and effective budget.
 */
export function selectLowerSpiceReplacement(params: {
  target: SwapCartItem;
  menuDishes: SwapMenuCandidate[];
  cartItems: SwapCartItem[];
  nextQuantity: number;
  effectiveBudgetPaise: number | null;
}): ReplacementSelectionResult {
  const { target, menuDishes, cartItems, nextQuantity, effectiveBudgetPaise } = params;

  if (target.spice_level <= 0) {
    return {
      status: "none_found",
      reason: "already_mildest",
      details: `${target.name} (${target.dish_id}) is already at spice level 0/5, the mildest level available.`,
    };
  }

  const otherItemsTotalPaise = cartItems
    .filter((i) => i.dish_id !== target.dish_id)
    .reduce((sum, i) => sum + i.line_total_paise, 0);
  const otherDishIds = new Set(
    cartItems.filter((i) => i.dish_id !== target.dish_id).map((i) => i.dish_id)
  );

  const strictlyLowerOnMenu = menuDishes.filter(
    (d) => d.id !== target.dish_id && d.spice_level < target.spice_level
  );

  if (strictlyLowerOnMenu.length === 0) {
    return {
      status: "none_found",
      reason: "no_lower_spice_on_menu",
      details: `There are no dishes on this restaurant's menu with a spice level lower than ${target.spice_level}/5.`,
    };
  }

  const eligible = strictlyLowerOnMenu.filter((d) => {
    if (!d.is_safe_for_user) return false;
    if (!d.available_to_order) return false;
    if (otherDishIds.has(d.id)) return false;
    if (effectiveBudgetPaise !== null) {
      const projectedTotal = otherItemsTotalPaise + d.price_paise * nextQuantity;
      if (projectedTotal > effectiveBudgetPaise) return false;
    }
    return true;
  });

  if (eligible.length === 0) {
    const safeCount = strictlyLowerOnMenu.filter((d) => d.is_safe_for_user && d.available_to_order).length;
    const detail =
      safeCount === 0
        ? `Found ${strictlyLowerOnMenu.length} lower-spice dish(es) on the menu, but none satisfy your saved diet, allergen, or availability rules.`
        : effectiveBudgetPaise !== null
          ? `Found lower-spice safe dish(es), but none fit within your ₹${Math.round(effectiveBudgetPaise / 100)} budget for quantity ${nextQuantity}.`
          : `No distinct lower-spice dish is available to replace ${target.name} without duplicating another item already in your cart.`;
    return {
      status: "none_found",
      reason: "blocked_by_safety_or_budget",
      details: detail,
    };
  }

  // Deterministic ranking: highest rating first, then closest price to target,
  // then mildest spice level, then lower price, then original dish ID.
  const ranked = [...eligible].sort((a, b) => {
    if (b.rating !== a.rating) return b.rating - a.rating;
    const aDiff = Math.abs(a.price_paise - target.unit_price_paise);
    const bDiff = Math.abs(b.price_paise - target.unit_price_paise);
    if (aDiff !== bDiff) return aDiff - bDiff;
    if (a.spice_level !== b.spice_level) return a.spice_level - b.spice_level;
    if (a.price_paise !== b.price_paise) return a.price_paise - b.price_paise;
    return a.id.localeCompare(b.id);
  });

  return {
    status: "selected",
    replacement: ranked[0]!,
    alternatives: ranked.slice(1, 4),
  };
}

export function resolveEffectiveSwapBudgetPaise(
  profileDefaultBudgetPaise: number | null,
  requestMaxBudgetInr: number | null
): number | null {
  const reqPaise = requestMaxBudgetInr !== null ? rupeesToPaise(requestMaxBudgetInr) : null;
  if (profileDefaultBudgetPaise !== null && reqPaise !== null) {
    return Math.min(profileDefaultBudgetPaise, reqPaise);
  }
  return reqPaise ?? profileDefaultBudgetPaise;
}
