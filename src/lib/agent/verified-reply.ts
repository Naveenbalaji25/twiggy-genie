import type { LanguageModel } from "ai";
import { getMenuOutputSchema, previewOrderOutputSchema, searchRestaurantsOutputSchema } from "@/lib/mcp/schemas";
import { calculateDeliveryEta } from "@/lib/domain/pricing";
import { analyzeUntrustedText } from "@/lib/domain/sanitizer";

export function deliveryLimit(text: string) {
  const limits = Array.from(text.matchAll(/\b(within|under|in|at most|no more than|less than|up to)\s+(\d{1,3})\s*(?:minutes?|mins?)\b/gi),
    m => Number(m[2]) - (/^(under|less than)$/i.test(m[1]!) ? 1 : 0));
  return limits.length ? Math.min(...limits) : undefined;
}

type Event = { toolName: string; output: unknown; input?: unknown };
const clean = (value: string) => !analyzeUntrustedText(value).flagged && !/[\r\n<>]/.test(value);

// Only use completed server tool events from the current generation, never client history.
export function verifiedReply(text: string, steps: {toolResults: Event[]}[]) {
  const events = steps.flatMap(step => step.toolResults);
  const last = events.at(-1);
  if (!last || steps.at(-1)?.toolResults.length !== 1 ||
      (last.output as {isError?: boolean} | null)?.isError !== false) return;
  if (last.toolName === "preview_order") {
    const parsed = previewOrderOutputSchema.safeParse(last.output);
    if (!parsed.success) return;
    const p = parsed.data;
    if (!p.items.length || ![p.restaurant.name, p.delivery_address, ...p.items.map(i=>i.name)].every(clean))
      return "I couldn't display the preview safely. Please review the cart before continuing.";
    const max = deliveryLimit(text);
    return [
      "Order preview · "+p.restaurant.name,
      ...p.items.map(i=>i.quantity+" × "+i.name+" at ₹"+i.unit_price_inr+" each = ₹"+i.line_total_inr),
      "Delivery ₹"+p.delivery_fee_inr+" · Packaging ₹"+p.packaging_fee_inr+" · GST ₹"+p.gst_inr,
      "Total ₹"+p.grand_total_inr+" · ETA "+p.eta_minutes+" minutes",
      "Delivery address: "+p.delivery_address,
      ...p.warnings.filter(clean),
      max !== undefined && p.eta_minutes > max ? "This exceeds your delivery time. Shall I look for a faster option?" :
      p.requires_second_confirmation ? "Two separate confirmations are required. Would you like to give the first confirmation?" :
      "Would you like to confirm this order?",
    ].join("\n");
  }
  if (events.some(e=>e.toolName !== "search_restaurants")) return;
  const search = searchRestaurantsOutputSchema.safeParse(last.output);
  if (!search.success) return;
  const s = search.data;
  const input = last.input as {cuisine?:string;query?:string} | undefined;
  const filter = input?.cuisine || input?.query;
  const exactCuisine = typeof filter === "string" &&
    /^(chinese|north indian|south indian|desserts?|seafood|street food|healthy|biryani)$/i.test(filter) &&
    text.toLowerCase().includes(filter.toLowerCase().replace(/s$/,""));
  if (!s.total && (events.length >= 2 || exactCuisine) && !s.warnings.length && !s.untracked_allergens.length) {
    return "I couldn't find a match with those filters. Would you like to try a different dish or cuisine while keeping your dietary and allergy rules?";
  }
  // Only short, simple English diet/budget searches. Leave complex or action turns to Gemini.
  if (!/\b(?:food|lunch|dinner|breakfast|desserts?|meals?|snacks?)\b/i.test(text) ||
      /\b(?:order|cart|add|buy|place|swap|replace|remove|two|track|cancel|cheaper|previous|usual)\b/i.test(text) ||
      !/\b(?:jain|vegan|vegetarian|veg|without|free|under|allergic)\b/i.test(text) ||
      s.untracked_allergens.length || s.warnings.length || s.requires_default_budget_confirmation) return;
  const max = deliveryLimit(text);
  const budget = text.match(/\b(under|below|less than|within|up to)\s*₹?\s*(\d[\d,]*)(?![\d,]|\s*min)/i);
  const cap = budget ? Number(budget[2]!.replaceAll(",","")) - (/under|below|less/i.test(budget[1]!) ? 0.01 : 0) : Infinity;
  const words = text.toLowerCase().replace(/gluten[ -]free/g," ").replace(/\b(?:food|lunch|dinner|breakfast|desserts?|meals?|snacks?|jain|vegetarian|veg|a|an|me|show|find|some|i|want|please|under|below|for|rs|in|rupees|without dairy|dairy[ -]free)\b/g,"").replace(/[₹\d\s,.?!]/g,"");
  if (words || (/\bjain\b/i.test(text) && s.effective_diet!=="jain")) return;
  const lines: string[] = [];
  for (const rest of s.restaurants) {
    if (!rest.accepts_orders || !rest.is_open || !clean(rest.name) ||
        (/dessert/i.test(text) && !/dessert/i.test(rest.cuisine))) continue;
    for (const d of rest.matching_dishes) {
      const eta = calculateDeliveryEta([d.prep_minutes], rest.distance_km).etaMinutes;
      if (d.restaurant_id!==rest.id || !clean(d.name) || d.price_inr>cap ||
          (max!==undefined && eta>max) || (/\b(?:vegetarian|veg|jain)\b/i.test(text) && d.veg_type!=="veg") ||
          (/jain/i.test(text) && !d.jain_friendly) ||
          d.allergens.some(a=>s.tracked_allergens.includes(a) || (a==="gluten" && /gluten/i.test(text)) || (a==="dairy" && /dairy/i.test(text)))) continue;
      lines.push(rest.name+" · "+d.name+" ("+d.id+") · ₹"+d.price_inr+" · ~"+eta+" min");
      break;
    }
    if (lines.length===3) break;
  }
  if (lines.length) return [...lines,"Allergen information is based on the menu. Which dish would you like to explore?"].join("\n");
}

// Local text-only SDK step. No additional provider call, tools or token usage.
export function renderText(text: string): LanguageModel {
  return {
    specificationVersion:"v4", provider:"twiggy", modelId:"verified-format", supportedUrls:{},
    async doGenerate(){ throw new Error("Streaming only"); },
    async doStream(){
      return {stream:new ReadableStream({start(c){
        c.enqueue({type:"text-start",id:"verified"});
        c.enqueue({type:"text-delta",id:"verified",delta:text});
        c.enqueue({type:"text-end",id:"verified"});
        c.enqueue({type:"finish",finishReason:{unified:"stop",raw:"stop"},
          usage:{inputTokens:{total:0,noCache:0,cacheRead:0,cacheWrite:0},outputTokens:{total:0,text:0,reasoning:0}}});
        c.close();
      }})};
    }
  };
}

export function selectionGuard(text: string) {
  const limit = deliveryLimit(text);
  const named = text.match(/\bfrom\s+([a-z][a-z &'-]{1,60}\s+\d{1,4})\b/i)?.[1]?.trim().toLowerCase();
  const eligible = new Set<string>();
  function remember(name: string, output: Record<string,unknown>) {
    if (limit===undefined && !named) return;
    if (name==="search_restaurants") {
      const parsed = searchRestaurantsOutputSchema.safeParse(output);
      if (!parsed.success) return;
      for (const rest of parsed.data.restaurants) {
        if (!rest.accepts_orders || (named && rest.name.toLowerCase()!==named)) continue;
        for (const d of rest.matching_dishes) {
          if (d.restaurant_id===rest.id && (limit===undefined || calculateDeliveryEta([d.prep_minutes],rest.distance_km).etaMinutes<=limit)) eligible.add(d.id);
        }
      }
    } else if (name==="get_menu") {
      const parsed = getMenuOutputSchema.safeParse(output);
      if (!parsed.success) return;
      const rest = parsed.data.restaurant;
      if (!rest.accepts_orders || (named && rest.name.toLowerCase()!==named)) return;
      for (const d of parsed.data.dishes) {
        if (d.restaurant_id===rest.id && d.is_safe_for_user && d.available_to_order &&
            (limit===undefined || d.estimated_eta_minutes<=limit)) eligible.add(d.id);
      }
    }
  }
  function allows(args: Record<string,unknown>) {
    if (limit===undefined && !named) return true;
    if (["remove","clear","decrement"].includes(String(args.action)) || (args.action==="set" && args.quantity===0)) return true;
    return eligible.has(String(args.action==="replace" ? args.new_dish_id : args.dish_id));
  }
  return {limit, remember, allows};
}
