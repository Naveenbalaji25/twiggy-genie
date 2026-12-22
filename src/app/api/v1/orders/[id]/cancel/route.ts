import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuthenticatedUser, withNoStore } from "@/lib/auth/session";
import { AppError, toErrorResponse } from "@/lib/domain/errors";
import { cancelOrder } from "@/lib/services/orders";

export const dynamic = "force-dynamic";

const cancelSchema = z
  .object({
    reason: z.string().trim().min(1).max(300).optional(),
  })
  .optional();

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await resolveAuthenticatedUser(request);
    const { id } = await context.params;

    const rawText = await request.text();
    let reason = "Cancelled by user.";
    if (rawText.trim().length > 0) {
      let body: unknown;
      try {
        body = JSON.parse(rawText);
      } catch {
        throw new AppError(400, "INVALID_JSON", "Request body must be valid JSON.");
      }
      const parsed = cancelSchema.safeParse(body);
      if (!parsed.success) {
        throw new AppError(400, "VALIDATION_ERROR", "Invalid cancellation reason.");
      }
      if (parsed.data?.reason) {
        reason = parsed.data.reason;
      }
    }

    const order = await cancelOrder(auth.userId, id, reason);
    return withNoStore(NextResponse.json(order));
  } catch (err) {
    return toErrorResponse(err);
  }
}
