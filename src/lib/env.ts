import { z } from "zod";

/**
 * Environment variable validation using Zod.
 *
 * Uses modern Supabase API keys (not JWTs):
 *   - Public (browser-safe): NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (sb_publishable_...)
 *   - Server-only (admin):   SUPABASE_SECRET_KEY (sb_secret_...)
 *
 * Validation runs lazily inside helpers (instead of at import time) so
 * `next build`, unit tests, and dataset verification work even before
 * cloud or future-phase credentials (e.g., GEMINI_API_KEY) are filled in.
 */

const publishableKeySchema = z
  .string()
  .trim()
  .min(1, "is required")
  .refine((value) => !value.startsWith("sb_secret_"), {
    message: "must not be a secret key (sb_secret_)",
  });

const secretKeySchema = z
  .string()
  .trim()
  .min(1, "is required")
  .refine((value) => !value.startsWith("sb_publishable_"), {
    message: "must not be a publishable key (sb_publishable_)",
  });

const publicEnvSchema = z.object({
  NEXT_PUBLIC_APP_URL: z.string().url().default("http://localhost:3000"),
  NEXT_PUBLIC_SUPABASE_URL: z.string().url(),
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: publishableKeySchema,
});

const supabaseAdminEnvSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.string().url(),
  SUPABASE_SECRET_KEY: secretKeySchema,
});

export const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";

const aiEnvSchema = z.object({
  GEMINI_API_KEY: z.string().trim().min(1),
  GEMINI_MODEL: z.string().trim().min(1).default(DEFAULT_GEMINI_MODEL),
});

export type PublicEnv = z.infer<typeof publicEnvSchema>;
export type SupabaseAdminEnv = z.infer<typeof supabaseAdminEnvSchema>;
export type AiEnv = z.infer<typeof aiEnvSchema>;
export type EnvSource = Record<string, string | undefined>;

function formatZodIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "env"}: ${issue.message}`)
    .join("; ");
}

/** Validate browser-safe public env vars. Never include server secrets here. */
export function getPublicEnv(source: EnvSource = process.env): PublicEnv {
  const parsed = publicEnvSchema.safeParse({
    NEXT_PUBLIC_APP_URL: source.NEXT_PUBLIC_APP_URL || "http://localhost:3000",
    NEXT_PUBLIC_SUPABASE_URL: source.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: source.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  });

  if (!parsed.success) {
    throw new Error(`Invalid public environment variables: ${formatZodIssues(parsed.error)}`);
  }
  return parsed.data;
}

/** Validate server-only Supabase secret credentials (never call in client code). */
export function getSupabaseAdminEnv(source: EnvSource = process.env): SupabaseAdminEnv {
  if (typeof window !== "undefined") {
    throw new Error("getSupabaseAdminEnv must only run on the server.");
  }

  const parsed = supabaseAdminEnvSchema.safeParse({
    NEXT_PUBLIC_SUPABASE_URL: source.NEXT_PUBLIC_SUPABASE_URL,
    SUPABASE_SECRET_KEY: source.SUPABASE_SECRET_KEY,
  });

  if (!parsed.success) {
    throw new Error(
      `Invalid Supabase admin environment variables: ${formatZodIssues(parsed.error)}`
    );
  }
  return parsed.data;
}

/** Validate server-only Gemini API key (required in Phase 4+ only). */
export function getAiEnv(source: EnvSource = process.env): AiEnv {
  if (typeof window !== "undefined") {
    throw new Error("getAiEnv must only run on the server.");
  }

  const parsed = aiEnvSchema.safeParse({
    GEMINI_API_KEY: source.GEMINI_API_KEY,
    GEMINI_MODEL: source.GEMINI_MODEL || DEFAULT_GEMINI_MODEL,
  });

  if (!parsed.success) {
    throw new Error(`Invalid AI environment variables: ${formatZodIssues(parsed.error)}`);
  }
  return parsed.data;
}

export function getGeminiModelName(source: EnvSource = process.env): string {
  const raw = source.GEMINI_MODEL?.trim();
  return raw && raw.length > 0 ? raw : DEFAULT_GEMINI_MODEL;
}

/** Check configuration readiness without throwing or leaking secret values. */
export function getEnvReadiness(source: EnvSource = process.env): {
  supabasePublicConfigured: boolean;
  supabaseAdminConfigured: boolean;
  geminiConfigured: boolean;
  tokenSecretConfigured: boolean;
} {
  return {
    supabasePublicConfigured: publicEnvSchema.safeParse({
      NEXT_PUBLIC_APP_URL: source.NEXT_PUBLIC_APP_URL || "http://localhost:3000",
      NEXT_PUBLIC_SUPABASE_URL: source.NEXT_PUBLIC_SUPABASE_URL,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: source.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    }).success,
    supabaseAdminConfigured: supabaseAdminEnvSchema.safeParse({
      NEXT_PUBLIC_SUPABASE_URL: source.NEXT_PUBLIC_SUPABASE_URL,
      SUPABASE_SECRET_KEY: source.SUPABASE_SECRET_KEY,
    }).success,
    geminiConfigured: aiEnvSchema.safeParse({
      GEMINI_API_KEY: source.GEMINI_API_KEY,
    }).success,
    tokenSecretConfigured:
      typeof source.APP_TOKEN_SECRET === "string" && source.APP_TOKEN_SECRET.trim().length >= 32,
  };
}
