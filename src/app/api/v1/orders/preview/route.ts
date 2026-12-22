import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUserProfile, resolveAuthenticatedUser, withNoStore } from "@/lib/auth/session";
import { AppError, toErrorResponse } from "@/lib/domain/errors";
import { normalizeDiet } from "@/lib/domain/safety";
import { previewOrder } from "@/lib/services/orders";

export const dynamic = "force-dynamic";

const previewSchema = z
  .object({
    max_budget_inr: z.number().finite().positive().max(100_000).optional(),
    allow_exceed_default_budget: z.boolean().optional(),
    extra_allergens: z.array(z.string().trim()).max(20).optional(),
    diet: z.string().trim().optional(),
    enforce_hours: z.boolean().optional(),
  })
  .optional();

export async function POST(request: Request) {
  try {
    const auth = await resolveAuthenticatedUser(request);
    const profile = await requireUserProfile(auth.userId);

    const rawText = await request.text();
    let parsedData: z.infer<typeof previewSchema> = undefined;
    if (rawText.trim().length > 0) {
      let jsonBody: unknown;
      try {
        jsonBody = JSON.parse(rawText);
      } catch {
        throw new AppError(400, "INVALID_JSON", "Request body must be valid JSON.");
      }
      const parsed = previewSchema.safeParse(jsonBody);
      if (!parsed.success) {
        throw new AppError(400, "VALIDATION_ERROR", "Invalid preview request.");
      }
      parsedData = parsed.data;
    }

    const reqDiet = parsedData?.diet ? normalizeDiet(parsedData.diet) : undefined;
    if (parsedData?.diet && !reqDiet) {
      throw new AppError(400, "INVALID_DIET", `Unsupported diet "${parsedData.diet}".`);
    }

    const preview = await previewOrder(profile, {
      maxBudgetInr: parsedData?.max_budget_inr,
      allowExceedDefaultBudget: parsedData?.allow_exceed_default_budget,
      extraAllergens: parsedData?.extra_allergens,
      diet: reqDiet ?? undefined,
      enforceOperatingHours: parsedData?.enforce_hours,
    });

    return withNoStore(NextResponse.json(preview));
  } catch (err) {
    return toErrorResponse(err);
  }
}
