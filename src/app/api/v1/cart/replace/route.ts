import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUserProfile, resolveAuthenticatedUser, withNoStore } from "@/lib/auth/session";
import { AppError, toErrorResponse } from "@/lib/domain/errors";
import { replaceCartItem } from "@/lib/services/cart";

export const dynamic = "force-dynamic";

const replaceSchema = z.object({
  old_dish_id: z.string().trim().regex(/^D\d{4}$/i),
  new_dish_id: z.string().trim().regex(/^D\d{4}$/i),
  quantity: z.number().int().min(1).max(50).optional(),
  extra_allergens: z.array(z.string().trim()).max(20).optional(),
});

export async function POST(request: Request) {
  try {
    const auth = await resolveAuthenticatedUser(request);
    const profile = await requireUserProfile(auth.userId);

    const body: unknown = await request.json().catch(() => {
      throw new AppError(400, "INVALID_JSON", "Request body must be valid JSON.");
    });

    const parsed = replaceSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(400, "VALIDATION_ERROR", "Invalid replace payload.");
    }

    const cart = await replaceCartItem(profile, {
      oldDishId: parsed.data.old_dish_id,
      newDishId: parsed.data.new_dish_id,
      quantity: parsed.data.quantity,
      extraAllergens: parsed.data.extra_allergens,
    });

    return withNoStore(NextResponse.json(cart));
  } catch (err) {
    return toErrorResponse(err);
  }
}
