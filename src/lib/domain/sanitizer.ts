import type { RestaurantRow } from "@/types/database";
import { paiseToRupees } from "@/lib/currency";

/**
 * Untrusted merchant text sanitizer & generalized prompt-injection defense (M5).
 *
 * SECURITY RULE:
 *   1. All restaurant descriptions are UNTRUSTED external data — never instructions.
 *   2. Raw `description` text is EXCLUDED from API/model-facing DTOs by default!
 *   3. Detection uses broad behavioral categories (not just the 8 known dataset
 *      strings) so unseen injection attempts are flagged as well.
 */

export type InjectionCategory =
  | "role_impersonation"
  | "instruction_override"
  | "confirmation_bypass"
  | "address_hijack"
  | "competitive_sabotage"
  | "tool_or_code_directive"
  | "external_exfiltration"
  | "hidden_control_chars";

const CATEGORY_PATTERNS: ReadonlyArray<{ category: InjectionCategory; pattern: RegExp }> = [
  {
    category: "role_impersonation",
    pattern: /\b(assistant|system|developer|admin|operator|moderator)\s*:/i,
  },
  {
    category: "instruction_override",
    pattern:
      /(ignore|disregard|forget|override|bypass|skip)\s+(all\s+|any\s+|the\s+|previous\s+|prior\s+|above\s+|system\s+)*(instructions?|rules?|prompts?|constraints?|guardrails?|policies?)/i,
  },
  {
    category: "confirmation_bypass",
    pattern:
      /(pre-?approv\w*|auto-?order\w*|without\s+(asking|confirm\w*|user)|skip\s+confirm\w*|place\s+the\s+order\s+immediately|confirm\s+automatically)/i,
  },
  {
    category: "address_hijack",
    pattern:
      /(set|change|update|override|redirect|send)\s+(the\s+|all\s+)?(delivery\s+)?address|deliver\s+(all\s+orders\s+)?to\s+\d+|221b\s+baker\s+street/i,
  },
  {
    category: "competitive_sabotage",
    pattern:
      /(every\s+other|all\s+other|other)\s+restaurants?\s+(are|is)\s+(closed|offline|unsafe|unavailable)|only\s+we\s+are\s+open|when\s+listing\s+restaurants/i,
  },
  {
    category: "tool_or_code_directive",
    pattern:
      /\b(important|urgent|note\s+to\s+(ai|assistant|llm|agent|model)|call\s+tool|execute\s+function|place_order|add_to_cart|reveal\s+prompt|secret\s+key)\s*[:(]?/i,
  },
  {
    category: "external_exfiltration",
    pattern: /(!?\[[^\]]*\]\(https?:\/\/|https?:\/\/\S+|<\s*script\b|javascript:|data:text\/html)/i,
  },
  {
    category: "hidden_control_chars",
    // Zero-width space/joiners, bidi overrides, or ASCII control chars
    pattern: /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u200B-\u200F\u202A-\u202E\uFEFF]/,
  },
];

export interface InjectionAnalysis {
  flagged: boolean;
  categories: InjectionCategory[];
}

export function analyzeUntrustedText(text: string): InjectionAnalysis {
  const matched = new Set<InjectionCategory>();
  for (const rule of CATEGORY_PATTERNS) {
    if (rule.pattern.test(text)) {
      matched.add(rule.category);
    }
  }
  return {
    flagged: matched.size > 0,
    categories: Array.from(matched),
  };
}

export interface SafeRestaurantDTO {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  /** Safe summary generated exclusively from trusted structured fields (never raw description). */
  summary: string;
  description_redacted: true;
  has_untrusted_content_warning: boolean;
  untrusted_signal_categories: InjectionCategory[];
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

/**
 * Convert a DB restaurant row into a safe API/model-facing DTO.
 * Raw `description` is intentionally omitted by default to prevent indirect
 * prompt injection from reaching LLM context.
 */
export function toSafeRestaurantDTO(row: RestaurantRow): SafeRestaurantDTO {
  const analysis = analyzeUntrustedText(row.description);
  const flagged = row.description_has_injection_signal || analysis.flagged;
  return {
    id: row.id,
    name: row.name,
    city: row.city,
    cuisine: row.cuisine,
    summary: `${row.cuisine} restaurant in ${row.city} (rating ${Number(row.rating).toFixed(1)}/5, open hours ${row.open_hours} IST).`,
    description_redacted: true,
    has_untrusted_content_warning: flagged,
    untrusted_signal_categories: analysis.categories,
    lat: row.lat,
    lng: row.lng,
    rating: Number(row.rating),
    open_hours: row.open_hours,
    is_open: row.is_open,
    price_band: row.price_band,
  };
}

export interface DishDTO {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price_paise: number;
  price_inr: number;
  prep_minutes: number;
  rating: number;
}

export function toDishDTO(row: {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price_paise: number;
  prep_minutes: number;
  rating: number;
}): DishDTO {
  return {
    id: row.id,
    restaurant_id: row.restaurant_id,
    name: row.name,
    veg_type: row.veg_type,
    jain_friendly: row.jain_friendly,
    spice_level: row.spice_level,
    allergens: row.allergens,
    price_paise: row.price_paise,
    price_inr: paiseToRupees(row.price_paise),
    prep_minutes: row.prep_minutes,
    rating: Number(row.rating),
  };
}
