import { NextResponse } from "next/server";
import { resolveAuthenticatedUser, withNoStore } from "@/lib/auth/session";
import { toErrorResponse } from "@/lib/domain/errors";
import { trackOrder } from "@/lib/services/orders";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await resolveAuthenticatedUser(request);
    const { id } = await context.params;
    const order = await trackOrder(auth.userId, id);
    return withNoStore(NextResponse.json(order));
  } catch (err) {
    return toErrorResponse(err);
  }
}
