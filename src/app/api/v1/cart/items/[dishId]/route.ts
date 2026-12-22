import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUserProfile, resolveAuthenticatedUser, withNoStore } from "@/lib/auth/session";
import { AppError, toErrorResponse } from "@/lib/domain/errors";
import { removeCartItem, updateCartItem } from "@/lib/services/cart";

export const dynamic = "force-dynamic";

const updateSchema = z.object({
  quantity: z.number().int().min(0).max(50),
  extra_allergens: z.array(z.string().trim()).max(20).optional(),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ dishId: string }> }
) {
  try {
    const auth = await resolveAuthenticatedUser(request);
    const profile = await requireUserProfile(auth.userId);
    const { dishId } = await context.params;

    const body: unknown = await request.json().catch(() => {
      throw new AppError(400, "INVALID_JSON", "Request body must be valid JSON.");
    });

    const parsed = updateSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(400, "VALIDATION_ERROR", "Quantity must be an integer between 0 and 50.");
    }

    const cart = await updateCartItem(profile, {
      dishId,
      quantity: parsed.data.quantity,
      extraAllergens: parsed.data.extra_allergens,
    });

    return withNoStore(NextResponse.json(cart));
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ dishId: string }> }
) {
  try {
    const auth = await resolveAuthenticatedUser(request);
    const profile = await requireUserProfile(auth.userId);
    const { dishId } = await context.params;
    const cart = await removeCartItem(profile, dishId);
    return withNoStore(NextResponse.json(cart));
  } catch (err) {
    return toErrorResponse(err);
  }
}
