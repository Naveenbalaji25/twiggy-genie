import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUserProfile, tryResolveAuthenticatedUser } from "@/lib/auth/session";
import { getCityDefaults, normalizeCity } from "@/lib/domain/cities";
import { AppError, toErrorResponse } from "@/lib/domain/errors";
import { normalizeDiet } from "@/lib/domain/safety";
import { searchRestaurants } from "@/lib/services/catalog";
import type { ProfileRow } from "@/types/database";

export const dynamic = "force-dynamic";

const querySchema = z.object({
  city: z.string().trim().optional(),
  query: z.string().trim().optional(),
  cuisine: z.string().trim().optional(),
  diet: z.string().trim().optional(),
  allergens: z.string().trim().optional(), // comma-separated
  max_price: z.coerce.number().finite().positive().optional(),
  min_rating: z.coerce.number().finite().min(0).max(5).optional(),
  max_spice: z.coerce.number().int().min(0).max(5).optional(),
  min_spice: z.coerce.number().int().min(0).max(5).optional(),
  max_eta: z.coerce.number().int().positive().optional(),
  open_only: z.enum(["true", "false"]).optional(),
  enforce_hours: z.enum(["true", "false"]).optional(),
  at_time: z
    .string()
    .regex(/^[0-2]\d:[0-5]\d$/)
    .optional(),
  sort: z.enum(["rating", "eta", "price", "name"]).optional(),
  page: z.coerce.number().int().min(1).optional(),
  page_size: z.coerce.number().int().min(1).max(50).optional(),
});

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const rawParams = Object.fromEntries(url.searchParams.entries());
    const parsed = querySchema.safeParse(rawParams);
    if (!parsed.success) {
      throw new AppError(400, "VALIDATION_ERROR", "Invalid search query parameters.", {
        issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      });
    }

    const q = parsed.data;
    const requestedDiet = q.diet ? normalizeDiet(q.diet) : undefined;
    if (q.diet && !requestedDiet) {
      throw new AppError(400, "INVALID_DIET", `Unsupported diet "${q.diet}".`);
    }

    const requestedCity = q.city ? normalizeCity(q.city) : undefined;
    if (q.city && !requestedCity) {
      throw new AppError(400, "INVALID_CITY", `Unsupported city "${q.city}".`);
    }

    const auth = await tryResolveAuthenticatedUser(request);
    let profile: ProfileRow;
    if (auth) {
      profile = await requireUserProfile(auth.userId);
    } else {
      // Safe anonymous browsing profile using public city defaults (no saved data leaked)
      const fallbackCity = requestedCity ?? "Bengaluru";
      const defaults = getCityDefaults(fallbackCity);
      profile = {
        id: "anonymous",
        email: null,
        full_name: "Guest",
        city: fallbackCity,
        address: defaults.defaultAddress,
        address_lat: defaults.lat,
        address_lng: defaults.lng,
        diet: requestedDiet ?? "nonveg",
        allergens: [],
        default_budget_paise: null,
        is_eval_user: false,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
    }

    const extraAllergens = q.allergens
      ? q.allergens
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

    const result = await searchRestaurants(profile, {
      city: requestedCity ?? profile.city,
      query: q.query,
      cuisine: q.cuisine,
      diet: requestedDiet ?? undefined,
      extraAllergens,
      maxPriceInr: q.max_price,
      minRating: q.min_rating,
      maxSpiceLevel: q.max_spice,
      minSpiceLevel: q.min_spice,
      maxEtaMinutes: q.max_eta,
      openOnly: q.open_only === "false" ? false : true,
      enforceOperatingHours: q.enforce_hours === "true",
      atTime: q.at_time,
      sortBy: q.sort,
      page: q.page,
      pageSize: q.page_size,
    });

    return NextResponse.json(result);
  } catch (err) {
    return toErrorResponse(err);
  }
}
