import { NextResponse } from "next/server";
import { z } from "zod";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { withNoStore } from "@/lib/auth/session";
import { AppError, toErrorResponse } from "@/lib/domain/errors";

export const dynamic = "force-dynamic";

const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1).max(128),
});

export async function POST(request: Request) {
  try {
    const body: unknown = await request.json().catch(() => {
      throw new AppError(400, "INVALID_JSON", "Request body must be valid JSON.");
    });

    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(400, "VALIDATION_ERROR", "Valid email and password are required.");
    }

    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase.auth.signInWithPassword({
      email: parsed.data.email,
      password: parsed.data.password,
    });

    if (error || !data.user) {
      throw new AppError(401, "INVALID_CREDENTIALS", error?.message ?? "Invalid email or password.");
    }

    return withNoStore(
      NextResponse.json({
        user: { id: data.user.id, email: data.user.email },
        session_active: true,
      })
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
