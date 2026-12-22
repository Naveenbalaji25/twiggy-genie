import { NextResponse } from "next/server";
import { z } from "zod";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { resolveAuthenticatedUser, withNoStore } from "@/lib/auth/session";
import { paiseToRupees, rupeesToPaise } from "@/lib/currency";
import { getCityDefaults, normalizeCity } from "@/lib/domain/cities";
import { AppError, toErrorResponse } from "@/lib/domain/errors";
import { normalizeAllergens, normalizeDiet } from "@/lib/domain/safety";
import type { ProfileRow } from "@/types/database";

export const dynamic = "force-dynamic";

function serializeProfile(row: ProfileRow) {
  return {
    id: row.id,
    email: row.email,
    full_name: row.full_name,
    city: row.city,
    address: row.address,
    lat: row.address_lat,
    lng: row.address_lng,
    diet: row.diet,
    allergens: row.allergens,
    default_budget_paise: row.default_budget_paise,
    default_budget_inr:
      row.default_budget_paise !== null ? paiseToRupees(row.default_budget_paise) : null,
    updated_at: row.updated_at,
  };
}

const profileUpdateSchema = z.object({
  full_name: z.string().trim().min(1).max(120),
  city: z.string().trim().min(1),
  address: z.string().trim().min(3).max(300),
  lat: z.number().finite().min(-90).max(90).optional(),
  lng: z.number().finite().min(-180).max(180).optional(),
  diet: z.string().trim().min(1),
  allergens: z.array(z.string().trim()).max(20).default([]),
  default_budget_inr: z.number().finite().positive().max(100_000).nullable().optional(),
});

export async function GET(request: Request) {
  try {
    const auth = await resolveAuthenticatedUser(request);
    const admin = createSupabaseAdminClient();
    const { data, error } = await admin
      .from("profiles")
      .select("*")
      .eq("id", auth.userId)
      .maybeSingle();

    if (error) {
      throw new AppError(500, "PROFILE_LOOKUP_FAILED", "Failed to load profile.");
    }
    if (!data) {
      return withNoStore(
        NextResponse.json({ profile: null, onboarding_required: true, user_id: auth.userId })
      );
    }

    return withNoStore(
      NextResponse.json({
        profile: serializeProfile(data as ProfileRow),
        onboarding_required: false,
      })
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PUT(request: Request) {
  try {
    // Strictly derives userId from verified session/token — ignores any client user_id!
    const auth = await resolveAuthenticatedUser(request);
    const body: unknown = await request.json().catch(() => {
      throw new AppError(400, "INVALID_JSON", "Request body must be valid JSON.");
    });

    const parsed = profileUpdateSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(400, "VALIDATION_ERROR", "Invalid profile fields.", {
        issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      });
    }

    const city = normalizeCity(parsed.data.city);
    if (!city) {
      throw new AppError(
        400,
        "INVALID_CITY",
        "Supported cities: Bengaluru, Chennai, Delhi, Hyderabad, Mumbai, Pune."
      );
    }
    const diet = normalizeDiet(parsed.data.diet);
    if (!diet) {
      throw new AppError(
        400,
        "INVALID_DIET",
        "Supported diets: veg, jain, eggetarian, nonveg."
      );
    }

    const defaults = getCityDefaults(city);
    const allergenResult = normalizeAllergens(parsed.data.allergens);
    const admin = createSupabaseAdminClient();

    const { data: existing } = await admin
      .from("profiles")
      .select("email, is_eval_user")
      .eq("id", auth.userId)
      .maybeSingle();

    const { data, error } = await admin
      .from("profiles")
      .upsert(
        {
          id: auth.userId,
          email: existing?.email ?? auth.email,
          full_name: parsed.data.full_name,
          city,
          address: parsed.data.address,
          address_lat: parsed.data.lat ?? defaults.lat,
          address_lng: parsed.data.lng ?? defaults.lng,
          diet,
          allergens: allergenResult.tracked,
          default_budget_paise:
            parsed.data.default_budget_inr !== undefined &&
            parsed.data.default_budget_inr !== null
              ? rupeesToPaise(parsed.data.default_budget_inr)
              : null,
          is_eval_user: Boolean(existing?.is_eval_user ?? false),
        },
        { onConflict: "id" }
      )
      .select("*")
      .single();

    if (error || !data) {
      throw new AppError(500, "PROFILE_SAVE_FAILED", error?.message ?? "Failed to save profile.");
    }

    return withNoStore(
      NextResponse.json({
        profile: serializeProfile(data as ProfileRow),
        warnings: allergenResult.warnings,
      })
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
