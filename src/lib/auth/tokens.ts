import crypto from "node:crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { AppError } from "@/lib/domain/errors";

/**
 * High-entropy Bearer token management backed by `public.api_tokens`.
 *
 * SECURITY:
 *   - Plaintext tokens are generated with 32 bytes of CSPRNG entropy and
 *     returned to the caller ONCE.
 *   - Only the SHA-256 hex hash is stored in PostgreSQL (never plaintext).
 *   - Token validation checks `revoked_at IS NULL` and `expires_at > NOW()`.
 *   - Shared by `POST /api/eval/token`, protected API routes, and future `/mcp`.
 */

const DEFAULT_TOKEN_TTL_HOURS = 24;

export function hashOpaqueToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

export function generateOpaqueToken(prefix: "tg_eval" | "tg_mcp" | "tg_cfm"): {
  rawToken: string;
  tokenHash: string;
  tokenPrefix: string;
} {
  const randomPart = crypto.randomBytes(32).toString("base64url");
  const rawToken = `${prefix}_${randomPart}`;
  return {
    rawToken,
    tokenHash: hashOpaqueToken(rawToken),
    tokenPrefix: rawToken.slice(0, 14),
  };
}

export async function issueApiToken(params: {
  userId: string;
  label: string;
  prefix?: "tg_eval" | "tg_mcp";
  ttlHours?: number;
  scopes?: string[];
}): Promise<{ token: string; tokenId: string; expiresAt: string }> {
  const admin = createSupabaseAdminClient();
  const { rawToken, tokenHash, tokenPrefix } = generateOpaqueToken(params.prefix ?? "tg_mcp");
  const ttlHours = params.ttlHours ?? DEFAULT_TOKEN_TTL_HOURS;
  const expiresAt = new Date(Date.now() + ttlHours * 3600 * 1000).toISOString();

  const { data, error } = await admin
    .from("api_tokens")
    .insert({
      user_id: params.userId,
      token_hash: tokenHash,
      token_prefix: tokenPrefix,
      label: params.label,
      scopes: params.scopes ?? ["mcp:tools", "commerce:api"],
      expires_at: expiresAt,
    })
    .select("id")
    .single();

  if (error || !data) {
    throw new Error(`Failed to persist API token: ${error?.message ?? "unknown error"}`);
  }

  return { token: rawToken, tokenId: String(data.id), expiresAt };
}

const LAST_USED_UPDATE_THROTTLE_MS = 5 * 60 * 1000;

function shouldTouchLastUsedAt(lastUsedAt: unknown): boolean {
  if (!lastUsedAt) return true;
  const lastMs = new Date(String(lastUsedAt)).getTime();
  return !Number.isFinite(lastMs) || Date.now() - lastMs > LAST_USED_UPDATE_THROTTLE_MS;
}

export async function verifyBearerToken(rawToken: string): Promise<{
  userId: string;
  tokenId: string;
  scopes: string[];
  expiresAt: string;
}> {
  const trimmed = rawToken.trim();
  if (!trimmed || trimmed.length < 20) {
    throw new AppError(401, "INVALID_TOKEN", "Invalid bearer token.");
  }

  const admin = createSupabaseAdminClient();
  const tokenHash = hashOpaqueToken(trimmed);

  const { data, error } = await admin
    .from("api_tokens")
    .select("id, user_id, scopes, expires_at, revoked_at, last_used_at")
    .eq("token_hash", tokenHash)
    .maybeSingle();

  if (error) {
    throw new AppError(500, "TOKEN_CHECK_FAILED", "Unable to verify bearer token.");
  }
  if (!data) {
    throw new AppError(401, "INVALID_TOKEN", "Bearer token not recognized.");
  }
  if (data.revoked_at !== null) {
    throw new AppError(401, "TOKEN_REVOKED", "Bearer token has been revoked.");
  }
  if (new Date(String(data.expires_at)).getTime() <= Date.now()) {
    throw new AppError(401, "TOKEN_EXPIRED", "Bearer token has expired.");
  }

  // Throttle last_used_at writes (every 5 min) to avoid doubling latency on every tool call.
  // Auth/revocation/expiry checks above STILL execute on 100% of requests.
  if (shouldTouchLastUsedAt(data.last_used_at)) {
    await admin
      .from("api_tokens")
      .update({ last_used_at: new Date().toISOString() })
      .eq("id", data.id);
  }

  return {
    userId: String(data.user_id),
    tokenId: String(data.id),
    scopes: Array.isArray(data.scopes) ? data.scopes.map(String) : [],
    expiresAt: String(data.expires_at),
  };
}

/**
 * Single-round-trip token verification + live profile fetch for `/mcp`.
 * Cuts auth overhead from 3 sequential DB queries to 1 (2 if last_used_at is stale)
 * while enforcing identical revocation, expiry, and hash checks.
 */
export async function verifyBearerTokenWithProfile<TProfile>(rawToken: string): Promise<{
  userId: string;
  tokenId: string;
  scopes: string[];
  expiresAt: string;
  profile: TProfile;
}> {
  const trimmed = rawToken.trim();
  if (!trimmed || trimmed.length < 20) {
    throw new AppError(401, "INVALID_TOKEN", "Invalid bearer token.");
  }

  const admin = createSupabaseAdminClient();
  const tokenHash = hashOpaqueToken(trimmed);

  const { data, error } = await admin
    .from("api_tokens")
    .select("id, user_id, scopes, expires_at, revoked_at, last_used_at, profiles!inner(*)")
    .eq("token_hash", tokenHash)
    .maybeSingle();

  if (error) {
    throw new AppError(500, "TOKEN_CHECK_FAILED", "Unable to verify bearer token.");
  }
  if (!data) {
    throw new AppError(401, "INVALID_TOKEN", "Bearer token not recognized.");
  }
  if (data.revoked_at !== null) {
    throw new AppError(401, "TOKEN_REVOKED", "Bearer token has been revoked.");
  }
  if (new Date(String(data.expires_at)).getTime() <= Date.now()) {
    throw new AppError(401, "TOKEN_EXPIRED", "Bearer token has expired.");
  }

  const rawProfile = Array.isArray(data.profiles) ? data.profiles[0] : data.profiles;
  if (!rawProfile) {
    throw new AppError(
      403,
      "PROFILE_INCOMPLETE",
      "Please complete your delivery and dietary profile before ordering."
    );
  }

  if (shouldTouchLastUsedAt(data.last_used_at)) {
    await admin
      .from("api_tokens")
      .update({ last_used_at: new Date().toISOString() })
      .eq("id", data.id);
  }

  return {
    userId: String(data.user_id),
    tokenId: String(data.id),
    scopes: Array.isArray(data.scopes) ? data.scopes.map(String) : [],
    expiresAt: String(data.expires_at),
    profile: rawProfile as TProfile,
  };
}

export async function revokeApiToken(userId: string, tokenId: string): Promise<void> {
  const admin = createSupabaseAdminClient();
  const { error } = await admin
    .from("api_tokens")
    .update({ revoked_at: new Date().toISOString() })
    .eq("id", tokenId)
    .eq("user_id", userId)
    .is("revoked_at", null);

  if (error) {
    throw new AppError(500, "TOKEN_REVOKE_FAILED", "Failed to revoke token.");
  }
}
