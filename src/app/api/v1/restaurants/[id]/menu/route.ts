import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUserProfile, tryResolveAuthenticatedUser } from "@/lib/auth/session";
import { getCityDefaults } from "@/lib/domain/cities";
import { AppError, toErrorResponse } from "@/lib/domain/errors";
import { normalizeDiet } from "@/lib/domain/safety";
import { getMenu } from "@/lib/services/catalog";
import type { ProfileRow } from "@/types/database";

export const dynamic = "force-dynamic";

const querySchema = z.object({
  safe_only: z.enum(["true", "false"]).optional(),
  diet: z.string().trim().optional(),
  allergens: z.string().trim().optional(),
  max_price: z.coerce.number().finite().positive().optional(),
  max_spice: z.coerce.number().int().min(0).max(5).optional(),
  enforce_hours: z.enum(["true", "false"]).optional(),
  at_time: z
    .string()
    .regex(/^[0-2]\d:[0-5]\d$/)
    .optional(),
});

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const url = new URL(request.url);
    const parsed = querySchema.safeParse(Object.fromEntries(url.searchParams.entries()));
    if (!parsed.success) {
      throw new AppError(400, "VALIDATION_ERROR", "Invalid menu query parameters.");
    }

    const q = parsed.data;
    const requestedDiet = q.diet ? normalizeDiet(q.diet) : undefined;
    if (q.diet && !requestedDiet) {
      throw new AppError(400, "INVALID_DIET", `Unsupported diet "${q.diet}".`);
    }

    const auth = await tryResolveAuthenticatedUser(request);
    let profile: ProfileRow;
    if (auth) {
      profile = await requireUserProfile(auth.userId);
    } else {
      const defaults = getCityDefaults("Bengaluru");
      profile = {
        id: "anonymous",
        email: null,
        full_name: "Guest",
        city: "Bengaluru",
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

    const menu = await getMenu(profile, id, {
      safeOnly: q.safe_only === "true",
      diet: requestedDiet ?? undefined,
      extraAllergens,
      maxPriceInr: q.max_price,
      maxSpiceLevel: q.max_spice,
      atTime: q.at_time,
      enforceOperatingHours: q.enforce_hours === "true",
    });

    return NextResponse.json(menu);
  } catch (err) {
    return toErrorResponse(err);
  }
}
