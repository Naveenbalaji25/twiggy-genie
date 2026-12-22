import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUserProfile, resolveAuthenticatedUser, withNoStore } from "@/lib/auth/session";
import { AppError, toErrorResponse } from "@/lib/domain/errors";
import { normalizeDiet } from "@/lib/domain/safety";
import { addToCart } from "@/lib/services/cart";

export const dynamic = "force-dynamic";

const addItemSchema = z.object({
  dish_id: z.string().trim().regex(/^D\d{4}$/i, "Expected dish ID like D0001."),
  quantity: z.number().int().min(1).max(50).default(1),
  extra_allergens: z.array(z.string().trim()).max(20).optional(),
  diet: z.string().trim().optional(),
  enforce_hours: z.boolean().optional(),
});

export async function POST(request: Request) {
  try {
    const auth = await resolveAuthenticatedUser(request);
    const profile = await requireUserProfile(auth.userId);

    const body: unknown = await request.json().catch(() => {
      throw new AppError(400, "INVALID_JSON", "Request body must be valid JSON.");
    });

    const parsed = addItemSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(400, "VALIDATION_ERROR", "Invalid cart item payload.", {
        issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      });
    }

    const reqDiet = parsed.data.diet ? normalizeDiet(parsed.data.diet) : undefined;
    if (parsed.data.diet && !reqDiet) {
      throw new AppError(400, "INVALID_DIET", `Unsupported diet "${parsed.data.diet}".`);
    }

    const cart = await addToCart(profile, {
      dishId: parsed.data.dish_id,
      quantity: parsed.data.quantity,
      extraAllergens: parsed.data.extra_allergens,
      diet: reqDiet ?? undefined,
      enforceOperatingHours: parsed.data.enforce_hours,
    });

    return withNoStore(NextResponse.json(cart, { status: 201 }));
  } catch (err) {
    return toErrorResponse(err);
  }
}
