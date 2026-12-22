import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUserProfile, resolveAuthenticatedUser, withNoStore } from "@/lib/auth/session";
import { AppError, toErrorResponse } from "@/lib/domain/errors";
import { listOrders, placeOrder } from "@/lib/services/orders";

export const dynamic = "force-dynamic";

const placeOrderSchema = z.object({
  confirmation_id: z.string().trim().min(1).max(200),
  idempotency_key: z.string().trim().min(1).max(120).optional(),
});

export async function GET(request: Request) {
  try {
    const auth = await resolveAuthenticatedUser(request);
    const orders = await listOrders(auth.userId);
    return withNoStore(NextResponse.json({ orders }));
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await resolveAuthenticatedUser(request);
    const profile = await requireUserProfile(auth.userId);

    const body: unknown = await request.json().catch(() => {
      throw new AppError(400, "INVALID_JSON", "Request body must be valid JSON.");
    });

    const parsed = placeOrderSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(
        400,
        "CONFIRMATION_REQUIRED",
        "A valid confirmation_id from preview_order is required."
      );
    }

    const idempotencyHeader = request.headers.get("idempotency-key")?.trim();
    const order = await placeOrder(profile, {
      confirmationId: parsed.data.confirmation_id,
      idempotencyKey: parsed.data.idempotency_key ?? idempotencyHeader ?? null,
    });

    return withNoStore(
      NextResponse.json(order, { status: order.idempotent_replay ? 200 : 201 })
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
