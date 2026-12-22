import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUserProfile, resolveAuthenticatedUser, withNoStore } from "@/lib/auth/session";
import { AppError, toErrorResponse } from "@/lib/domain/errors";
import { acknowledgeHighValueOrder, recordFirstConfirmation } from "@/lib/services/orders";

export const dynamic = "force-dynamic";

const confirmSchema = z.union([
  z.object({
    confirmation_id: z.string().trim().min(10).max(200),
    step: z.literal(1),
  }),
  z.object({
    confirmation_id: z.string().trim().min(10).max(200),
    step: z.literal(2).optional(),
    acknowledge_high_value: z.literal(true),
  }),
]);

/**
 * Explicit user-confirmation endpoint supporting two genuinely separate
 * approvals for high-value orders strictly above ₹2,000:
 *   - Step 1: `{ confirmation_id, step: 1 }` -> records `first_confirmed_at`.
 *   - Step 2: `{ confirmation_id, step: 2, acknowledge_high_value: true }`
 *             -> requires prior `first_confirmed_at`, records strictly later `second_confirmed_at`.
 *
 * Never auto-generates consent or combines both approvals into one call.
 */
export async function POST(request: Request) {
  try {
    const auth = await resolveAuthenticatedUser(request);
    const profile = await requireUserProfile(auth.userId);

    const body: unknown = await request.json().catch(() => {
      throw new AppError(400, "INVALID_JSON", "Request body must be valid JSON.");
    });

    const parsed = confirmSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        "Expected { confirmation_id, step: 1 } or { confirmation_id, step: 2, acknowledge_high_value: true }."
      );
    }

    if ("step" in parsed.data && parsed.data.step === 1) {
      const ack = await recordFirstConfirmation(profile, parsed.data.confirmation_id);
      return withNoStore(NextResponse.json(ack));
    }

    const ack = await acknowledgeHighValueOrder(profile, parsed.data.confirmation_id);
    return withNoStore(NextResponse.json(ack));
  } catch (err) {
    return toErrorResponse(err);
  }
}
