import { NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { verifyBearerToken } from "@/lib/auth/tokens";
import { AppError } from "@/lib/domain/errors";
import type { ProfileRow } from "@/types/database";

export interface AuthenticatedContext {
  userId: string;
  authMethod: "bearer" | "cookie";
  email: string | null;
  tokenId?: string;
}

/**
 * Derive user identity strictly from verified server-side authentication.
 * NEVER trust a client-supplied `user_id` from request bodies, headers, or queries.
 *
 * Order of precedence:
 *   1. `Authorization: Bearer <token>` (opaque API token hashed in `api_tokens` —
 *      also reused by `/mcp` and `POST /api/eval/token`).
 *   2. Supabase SSR session cookie verified with `supabase.auth.getUser()`.
 */
export async function resolveAuthenticatedUser(
  request: Request
): Promise<AuthenticatedContext> {
  const authHeader = request.headers.get("authorization");
  if (authHeader !== null && authHeader.trim().length > 0) {
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    if (!match || !match[1]) {
      throw new AppError(401, "INVALID_AUTH_HEADER", "Expected Authorization: Bearer <token>.");
    }
    const verified = await verifyBearerToken(match[1]);
    return {
      userId: verified.userId,
      authMethod: "bearer",
      email: null,
      tokenId: verified.tokenId,
    };
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) {
    throw new AppError(401, "UNAUTHORIZED", "Authentication required.");
  }

  return {
    userId: data.user.id,
    authMethod: "cookie",
    email: data.user.email ?? null,
  };
}

/**
 * Fetch the authenticated user's profile from DB (server-side source of truth
 * for address, coordinates, diet, allergens, and default budget).
 */
export async function requireUserProfile(userId: string): Promise<ProfileRow> {
  const admin = createSupabaseAdminClient();
  const { data, error } = await admin
    .from("profiles")
    .select("*")
    .eq("id", userId)
    .maybeSingle();

  if (error) {
    throw new AppError(500, "PROFILE_LOOKUP_FAILED", "Failed to load user profile.");
  }
  if (!data) {
    throw new AppError(
      403,
      "PROFILE_INCOMPLETE",
      "Please complete your delivery and dietary profile before ordering."
    );
  }

  return data as ProfileRow;
}

/** Optional helper for public routes that enhance output if signed in. */
export async function tryResolveAuthenticatedUser(
  request: Request
): Promise<AuthenticatedContext | null> {
  try {
    return await resolveAuthenticatedUser(request);
  } catch {
    return null;
  }
}

export function extractClientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    return forwarded.split(",")[0]?.trim() || "unknown";
  }
  return request.headers.get("x-real-ip")?.trim() || "local";
}

export function withNoStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "no-store");
  return response;
}
