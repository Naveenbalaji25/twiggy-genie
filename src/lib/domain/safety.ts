import {
  ALLERGEN_VALUES,
  type Allergen,
  type UserDiet,
  type VegType,
} from "@/types/database";

/**
 * Deterministic dietary, allergen, and budget guardrails (M5).
 *
 * Enforced in server-side code independently of any AI prompt.
 * Reused across search, cart mutation, order preview, and final order placement.
 */

export const ALLERGEN_SAFETY_DISCLAIMER =
  "Allergen checks only cover the 7 dataset-tracked tags (dairy, egg, gluten, peanut, shellfish, soy, tree_nut). Kitchen cross-contamination and untracked ingredients cannot be guaranteed from this dataset.";

const TRACKED_SET = new Set<string>(ALLERGEN_VALUES);

const ALLERGEN_ALIASES: Record<string, Allergen> = {
  // dairy
  dairy: "dairy",
  milk: "dairy",
  lactose: "dairy",
  cheese: "dairy",
  butter: "dairy",
  ghee: "dairy",
  cream: "dairy",
  curd: "dairy",
  dahi: "dairy",
  paneer: "dairy",
  yogurt: "dairy",
  yoghurt: "dairy",
  whey: "dairy",
  casein: "dairy",
  // egg
  egg: "egg",
  eggs: "egg",
  anda: "egg",
  eggwhite: "egg",
  "egg white": "egg",
  eggyolk: "egg",
  "egg yolk": "egg",
  // gluten
  gluten: "gluten",
  wheat: "gluten",
  maida: "gluten",
  atta: "gluten",
  barley: "gluten",
  rye: "gluten",
  semolina: "gluten",
  rava: "gluten",
  sooji: "gluten",
  // peanut
  peanut: "peanut",
  peanuts: "peanut",
  groundnut: "peanut",
  groundnuts: "peanut",
  mungfali: "peanut",
  moongphali: "peanut",
  // shellfish
  shellfish: "shellfish",
  "shell fish": "shellfish",
  prawn: "shellfish",
  prawns: "shellfish",
  shrimp: "shellfish",
  crab: "shellfish",
  lobster: "shellfish",
  crustacean: "shellfish",
  crustaceans: "shellfish",
  jhinga: "shellfish",
  // soy
  soy: "soy",
  soya: "soy",
  soybean: "soy",
  soybeans: "soy",
  "soy sauce": "soy",
  "soya sauce": "soy",
  tofu: "soy",
  edamame: "soy",
  // tree_nut
  tree_nut: "tree_nut",
  "tree nut": "tree_nut",
  "tree nuts": "tree_nut",
  treenut: "tree_nut",
  treenuts: "tree_nut",
  nut: "tree_nut",
  nuts: "tree_nut",
  almond: "tree_nut",
  almonds: "tree_nut",
  badam: "tree_nut",
  cashew: "tree_nut",
  cashews: "tree_nut",
  kaju: "tree_nut",
  walnut: "tree_nut",
  walnuts: "tree_nut",
  akhrot: "tree_nut",
  pistachio: "tree_nut",
  pistachios: "tree_nut",
  pista: "tree_nut",
  hazelnut: "tree_nut",
  hazelnuts: "tree_nut",
  pecan: "tree_nut",
};

const DIET_ALIASES: Record<string, UserDiet> = {
  veg: "veg",
  vegetarian: "veg",
  "pure veg": "veg",
  jain: "jain",
  "jain-friendly": "jain",
  eggetarian: "eggetarian",
  egg: "eggetarian",
  ovo: "eggetarian",
  "egg-vegetarian": "eggetarian",
  nonveg: "nonveg",
  "non-veg": "nonveg",
  "non veg": "nonveg",
  "non-vegetarian": "nonveg",
  "non vegetarian": "nonveg",
};

const DIET_STRICTNESS: Record<UserDiet, number> = {
  nonveg: 0,
  eggetarian: 1,
  veg: 2,
  jain: 3,
};

export function normalizeDiet(input: string): UserDiet | null {
  const key = input.trim().toLowerCase().replaceAll("_", "-");
  return DIET_ALIASES[key] ?? null;
}

/**
 * Combine a saved profile diet with an optional per-request diet.
 * NEVER relaxes a saved dietary restriction (picks the stricter diet).
 */
export function resolveEffectiveDiet(
  profileDiet: UserDiet,
  requestDiet?: UserDiet | null
): { effectiveDiet: UserDiet; attemptedRelaxation: boolean } {
  if (!requestDiet) {
    return { effectiveDiet: profileDiet, attemptedRelaxation: false };
  }
  const profileRank = DIET_STRICTNESS[profileDiet];
  const requestRank = DIET_STRICTNESS[requestDiet];
  if (requestRank < profileRank) {
    return { effectiveDiet: profileDiet, attemptedRelaxation: true };
  }
  return { effectiveDiet: requestDiet, attemptedRelaxation: false };
}

export interface NormalizedAllergensResult {
  tracked: Allergen[];
  untracked: string[];
  canGuaranteeTrackedCheck: boolean;
  warnings: string[];
}

/**
 * Normalize allergen names and aliases into the 7 canonical tracked tags,
 * while surfacing any untracked allergens instead of falsely ignoring them.
 */
export function normalizeAllergens(inputs: readonly string[]): NormalizedAllergensResult {
  const trackedSet = new Set<Allergen>();
  const untrackedSet = new Set<string>();

  for (const raw of inputs) {
    const cleaned = raw.trim().toLowerCase().replaceAll("-", " ");
    if (!cleaned) continue;

    const underscored = cleaned.replaceAll(" ", "_");
    const aliasMatch = ALLERGEN_ALIASES[cleaned] ?? ALLERGEN_ALIASES[underscored];
    if (aliasMatch) {
      trackedSet.add(aliasMatch);
    } else if (TRACKED_SET.has(underscored)) {
      trackedSet.add(underscored as Allergen);
    } else {
      untrackedSet.add(cleaned);
    }
  }

  const tracked = Array.from(trackedSet).sort();
  const untracked = Array.from(untrackedSet).sort();
  const warnings: string[] = [];
  if (untracked.length > 0) {
    warnings.push(
      `Untracked allergen(s) cannot be verified against dataset tags: ${untracked.join(", ")}. Do not assume matching dishes are safe.`
    );
  }

  return {
    tracked,
    untracked,
    canGuaranteeTrackedCheck: untracked.length === 0,
    warnings,
  };
}

/** Merge permanent profile allergens with extra request allergens (never drops a saved allergy). */
export function combineAllergens(
  profileAllergens: readonly string[],
  requestAllergens: readonly string[] = []
): NormalizedAllergensResult {
  return normalizeAllergens([...profileAllergens, ...requestAllergens]);
}

export function isDishCompatibleWithDiet(
  dish: { veg_type: VegType; jain_friendly: boolean },
  diet: UserDiet
): boolean {
  switch (diet) {
    case "veg":
      return dish.veg_type === "veg";
    case "jain":
      return dish.veg_type === "veg" && dish.jain_friendly;
    case "eggetarian":
      return dish.veg_type === "veg" || dish.veg_type === "egg";
    case "nonveg":
      return true;
  }
}

export interface DishSafetyCheck {
  safe: boolean;
  dietOk: boolean;
  allergensOk: boolean;
  conflictingAllergens: Allergen[];
  untrackedAllergenRisk: string[];
  reasons: string[];
  warnings: string[];
}

/**
 * Full deterministic check for a single dish against effective diet + allergens.
 * Blocks on tracked allergen tag overlap, diet violation, AND explicit name
 * matches for untracked allergens (e.g., "fish" in "Fish Fry").
 */
export function evaluateDishSafety(
  dish: {
    name: string;
    veg_type: VegType;
    jain_friendly: boolean;
    allergens: readonly string[];
  },
  effectiveDiet: UserDiet,
  allergensResult: NormalizedAllergensResult
): DishSafetyCheck {
  const dietOk = isDishCompatibleWithDiet(dish, effectiveDiet);
  const dishAllergenSet = new Set(dish.allergens.map((a) => a.toLowerCase()));
  const conflictingAllergens = allergensResult.tracked.filter((a) => dishAllergenSet.has(a));

  const lowerName = dish.name.toLowerCase();
  const untrackedNameMatches = allergensResult.untracked.filter((term) => {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`\\b${escaped}\\b`, "i").test(lowerName);
  });

  const warnings: string[] = [...allergensResult.warnings];
  const reasons: string[] = [];

  if (!dietOk) {
    reasons.push(
      effectiveDiet === "jain"
        ? "Dish is not marked jain_friendly vegetarian."
        : `Dish (${dish.veg_type}) violates ${effectiveDiet} diet restriction.`
    );
  }
  if (conflictingAllergens.length > 0) {
    reasons.push(`Contains restricted allergen(s): ${conflictingAllergens.join(", ")}.`);
  }
  if (untrackedNameMatches.length > 0) {
    reasons.push(
      `Dish name references untracked allergen(s): ${untrackedNameMatches.join(", ")}.`
    );
  }

  // Helpful real-world transparency for dishes like Fish Fry (allergens: [])
  if (/\bfish\b/i.test(lowerName) && !dishAllergenSet.has("shellfish")) {
    warnings.push("Dish contains fish; fish is not tracked in this dataset's allergen tags.");
  }

  const allergensOk = conflictingAllergens.length === 0 && untrackedNameMatches.length === 0;
  return {
    safe: dietOk && allergensOk,
    dietOk,
    allergensOk,
    conflictingAllergens,
    untrackedAllergenRisk: untrackedNameMatches,
    reasons,
    warnings,
  };
}

export interface BudgetResolution {
  effectiveBudgetPaise: number | null;
  exceedsSavedDefault: boolean;
  requiresDefaultChangeConfirmation: boolean;
}

/**
 * Resolve effective spending limit without silently exceeding either a saved
 * default budget or an explicit request budget.
 */
export function resolveEffectiveBudget(
  profileDefaultBudgetPaise: number | null,
  requestBudgetPaise?: number | null,
  allowExceedDefault = false
): BudgetResolution {
  if (profileDefaultBudgetPaise === null && (requestBudgetPaise === undefined || requestBudgetPaise === null)) {
    return {
      effectiveBudgetPaise: null,
      exceedsSavedDefault: false,
      requiresDefaultChangeConfirmation: false,
    };
  }
  if (profileDefaultBudgetPaise === null) {
    return {
      effectiveBudgetPaise: requestBudgetPaise ?? null,
      exceedsSavedDefault: false,
      requiresDefaultChangeConfirmation: false,
    };
  }
  if (requestBudgetPaise === undefined || requestBudgetPaise === null) {
    return {
      effectiveBudgetPaise: profileDefaultBudgetPaise,
      exceedsSavedDefault: false,
      requiresDefaultChangeConfirmation: false,
    };
  }

  const exceedsSavedDefault = requestBudgetPaise > profileDefaultBudgetPaise;
  if (exceedsSavedDefault && !allowExceedDefault) {
    return {
      effectiveBudgetPaise: profileDefaultBudgetPaise,
      exceedsSavedDefault: true,
      requiresDefaultChangeConfirmation: true,
    };
  }
  return {
    effectiveBudgetPaise: requestBudgetPaise,
    exceedsSavedDefault,
    requiresDefaultChangeConfirmation: false,
  };
}
