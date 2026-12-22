import { NextResponse } from "next/server";
import { requireUserProfile, resolveAuthenticatedUser, withNoStore } from "@/lib/auth/session";
import { toErrorResponse } from "@/lib/domain/errors";
import { clearCart, viewCart } from "@/lib/services/cart";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const auth = await resolveAuthenticatedUser(request);
    const profile = await requireUserProfile(auth.userId);
    const cart = await viewCart(profile);
    return withNoStore(NextResponse.json(cart));
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(request: Request) {
  try {
    const auth = await resolveAuthenticatedUser(request);
    const profile = await requireUserProfile(auth.userId);
    const cart = await clearCart(profile);
    return withNoStore(NextResponse.json(cart));
  } catch (err) {
    return toErrorResponse(err);
  }
}
