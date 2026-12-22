import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { issueApiToken } from "@/lib/auth/tokens";
import { extractClientIp, withNoStore } from "@/lib/auth/session";
import { rupeesToPaise } from "@/lib/currency";
import { getCityDefaults, normalizeCity } from "@/lib/domain/cities";
import { AppError, toErrorResponse } from "@/lib/domain/errors";
import { normalizeAllergens, normalizeDiet } from "@/lib/domain/safety";
import { checkRateLimit } from "@/lib/rate-limit";
import { logAuditEvent } from "@/lib/services/audit";

export const dynamic = "force-dynamic";

const evalTokenSchema = z.object({
  diet: z.string().trim().min(1),
  allergens: z.array(z.string().trim()).max(20).default([]),
  city: z.string().trim().min(1),
  budget: z.number().finite().positive().max(100_000).optional(),
  address: z.string().trim().min(3).max(300).optional(),
  lat: z.number().finite().min(-90).max(90).optional(),
  lng: z.number().finite().min(-180).max(180).optional(),
});

/**
 * REQUIRED OFFICIAL ENDPOINT: POST /api/eval/token
 *
 * Creates a fresh isolated evaluation user with the supplied dietary profile
 * (no login or email verification required) and returns a high-entropy opaque
 * Bearer token usable against `/api/v1/*` and future `/mcp`.
 *
 * Only the SHA-256 hash of the token is stored in `public.api_tokens`.
 */
export async function POST(request: Request) {
  try {
    // Generous rate limit: allows automated suites (15–40+ tests/min) while capping abuse
    const ip = extractClientIp(request);
    const limit = checkRateLimit(`eval-token:${ip}`, 60, 60_000);
    if (!limit.allowed) {
      throw new AppError(429, "RATE_LIMITED", "Too many token requests. Please retry shortly.", {
        retry_after_seconds: limit.retryAfterSeconds,
      });
    }

    const body: unknown = await request.json().catch(() => {
      throw new AppError(400, "INVALID_JSON", "Request body must be valid JSON.");
    });

    const parsed = evalTokenSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(400, "VALIDATION_ERROR", "Invalid evaluation profile payload.", {
        issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      });
    }

    const normalizedDiet = normalizeDiet(parsed.data.diet);
    if (!normalizedDiet) {
      throw new AppError(
        400,
        "INVALID_DIET",
        `Unsupported diet "${parsed.data.diet}". Expected veg, jain, eggetarian, or nonveg.`
      );
    }

    const normalizedCity = normalizeCity(parsed.data.city);
    if (!normalizedCity) {
      throw new AppError(
        400,
        "INVALID_CITY",
        `Unsupported city "${parsed.data.city}". Supported: Bengaluru, Chennai, Delhi, Hyderabad, Mumbai, Pune.`
      );
    }

    const allergenResult = normalizeAllergens(parsed.data.allergens);
    const defaults = getCityDefaults(normalizedCity);
    const addressLat = parsed.data.lat ?? defaults.lat;
    const addressLng = parsed.data.lng ?? defaults.lng;
    const address = parsed.data.address ?? defaults.defaultAddress;
    const defaultBudgetPaise =
      parsed.data.budget !== undefined ? rupeesToPaise(parsed.data.budget) : null;

    const admin = createSupabaseAdminClient();
    const nonce = crypto.randomBytes(8).toString("hex");
    const email = `eval-${nonce}@twiggy-eval.invalid`;
    const randomPassword = `Eval!${crypto.randomBytes(24).toString("base64url")}`;

    // Create fresh isolated Auth user without requiring email verification
    const { data: userCreated, error: authErr } = await admin.auth.admin.createUser({
      email,
      password: randomPassword,
      email_confirm: true,
      user_metadata: { is_eval_user: true, city: normalizedCity },
    });

    if (authErr || !userCreated.user) {
      throw new AppError(500, "EVAL_USER_CREATE_FAILED", "Failed to create isolated eval user.");
    }

    const userId = userCreated.user.id;
    const { error: profileErr } = await admin.from("profiles").insert({
      id: userId,
      email,
      full_name: `Eval User (${normalizedCity})`,
      city: normalizedCity,
      address,
      address_lat: addressLat,
      address_lng: addressLng,
      diet: normalizedDiet,
      allergens: allergenResult.tracked,
      default_budget_paise: defaultBudgetPaise,
      is_eval_user: true,
    });

    if (profileErr) {
      // Roll back Auth user so we never leave orphaned auth rows
      await admin.auth.admin.deleteUser(userId);
      throw new AppError(500, "EVAL_PROFILE_CREATE_FAILED", "Failed to save eval user profile.");
    }

    const issued = await issueApiToken({
      userId,
      label: "eval-token",
      prefix: "tg_eval",
      ttlHours: 24,
      scopes: ["mcp:tools", "commerce:api"],
    });

    await logAuditEvent({
      userId,
      actor: "eval",
      eventType: "eval_token_issued",
      resourceType: "api_token",
      resourceId: issued.tokenId,
      details: {
        city: normalizedCity,
        diet: normalizedDiet,
        tracked_allergens: allergenResult.tracked,
        untracked_allergens: allergenResult.untracked,
        has_budget: defaultBudgetPaise !== null,
      },
    });

    return withNoStore(NextResponse.json({ token: issued.token }, { status: 201 }));
  } catch (err) {
    return toErrorResponse(err);
  }
}
