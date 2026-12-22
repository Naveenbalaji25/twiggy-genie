import { NextResponse } from "next/server";
import { z } from "zod";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { withNoStore } from "@/lib/auth/session";
import { rupeesToPaise } from "@/lib/currency";
import { getCityDefaults, normalizeCity } from "@/lib/domain/cities";
import { AppError, toErrorResponse } from "@/lib/domain/errors";
import { normalizeAllergens, normalizeDiet } from "@/lib/domain/safety";

export const dynamic = "force-dynamic";

const signupSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(8, "Password must be at least 8 characters.").max(128),
  full_name: z.string().trim().min(1).max(120),
  city: z.string().trim().min(1).optional(),
  address: z.string().trim().min(3).max(300).optional(),
  lat: z.number().finite().min(-90).max(90).optional(),
  lng: z.number().finite().min(-180).max(180).optional(),
  diet: z.string().trim().min(1).optional(),
  allergens: z.array(z.string().trim()).max(20).optional(),
  default_budget_inr: z.number().finite().positive().max(100_000).nullable().optional(),
});

export async function POST(request: Request) {
  try {
    const body: unknown = await request.json().catch(() => {
      throw new AppError(400, "INVALID_JSON", "Request body must be valid JSON.");
    });

    const parsed = signupSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(400, "VALIDATION_ERROR", "Invalid signup fields.", {
        issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      });
    }

    const city = parsed.data.city ? normalizeCity(parsed.data.city) : "Bengaluru";
    if (!city) {
      throw new AppError(400, "INVALID_CITY", "Unsupported city.");
    }
    const diet = parsed.data.diet ? normalizeDiet(parsed.data.diet) : "veg";
    if (!diet) {
      throw new AppError(400, "INVALID_DIET", "Unsupported diet.");
    }

    const defaults = getCityDefaults(city);
    const allergens = normalizeAllergens(parsed.data.allergens ?? []);
    const supabase = await createSupabaseServerClient();

    const { data, error } = await supabase.auth.signUp({
      email: parsed.data.email,
      password: parsed.data.password,
      options: { data: { full_name: parsed.data.full_name } },
    });

    if (error) {
      const status = error.message.toLowerCase().includes("already") ? 409 : 400;
      throw new AppError(status, "SIGNUP_FAILED", error.message);
    }
    if (!data.user) {
      throw new AppError(500, "SIGNUP_FAILED", "Account creation returned no user.");
    }

    // Create profile strictly bound to Supabase-verified user ID (never client-supplied)
    const admin = createSupabaseAdminClient();
    const { error: profileErr } = await admin.from("profiles").upsert(
      {
        id: data.user.id,
        email: data.user.email ?? parsed.data.email,
        full_name: parsed.data.full_name,
        city,
        address: parsed.data.address ?? defaults.defaultAddress,
        address_lat: parsed.data.lat ?? defaults.lat,
        address_lng: parsed.data.lng ?? defaults.lng,
        diet,
        allergens: allergens.tracked,
        default_budget_paise:
          parsed.data.default_budget_inr !== undefined && parsed.data.default_budget_inr !== null
            ? rupeesToPaise(parsed.data.default_budget_inr)
            : null,
        is_eval_user: false,
      },
      { onConflict: "id" }
    );

    if (profileErr) {
      throw new AppError(500, "PROFILE_CREATE_FAILED", "Failed to save initial user profile.");
    }

    return withNoStore(
      NextResponse.json(
        {
          user: { id: data.user.id, email: data.user.email },
          session_active: Boolean(data.session),
          email_confirmation_required: !data.session,
          warnings: allergens.warnings,
        },
        { status: 201 }
      )
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
