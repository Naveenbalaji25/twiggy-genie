import { describe, expect, it } from "vitest";
import { getAiEnv, getEnvReadiness, getPublicEnv, getSupabaseAdminEnv } from "@/lib/env";

describe("environment validation (modern Supabase API keys)", () => {
  it("reports missing credentials safely without throwing", () => {
    const readiness = getEnvReadiness({});
    expect(readiness).toEqual({
      supabasePublicConfigured: false,
      supabaseAdminConfigured: false,
      geminiConfigured: false,
      tokenSecretConfigured: false,
    });
  });

  it("validates modern sb_publishable_ and sb_secret_ keys without treating them as JWTs", () => {
    const mockEnv = {
      NEXT_PUBLIC_APP_URL: "http://localhost:3000",
      NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test_placeholder",
      SUPABASE_SECRET_KEY: "sb_secret_test_placeholder",
      GEMINI_API_KEY: "gemini-placeholder",
      APP_TOKEN_SECRET: "a".repeat(32),
    };

    expect(getPublicEnv(mockEnv).NEXT_PUBLIC_SUPABASE_URL).toBe("https://example.supabase.co");
    expect(getPublicEnv(mockEnv).NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY).toBe(
      "sb_publishable_test_placeholder"
    );
    expect(getSupabaseAdminEnv(mockEnv).SUPABASE_SECRET_KEY).toBe("sb_secret_test_placeholder");
    expect(getAiEnv(mockEnv).GEMINI_API_KEY).toBe("gemini-placeholder");
    expect(getEnvReadiness(mockEnv)).toEqual({
      supabasePublicConfigured: true,
      supabaseAdminConfigured: true,
      geminiConfigured: true,
      tokenSecretConfigured: true,
    });
  });

  it("does not require future-phase Gemini or token secret for Supabase readiness", () => {
    const supabaseOnlyEnv = {
      NEXT_PUBLIC_APP_URL: "http://localhost:3000",
      NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test_placeholder",
      SUPABASE_SECRET_KEY: "sb_secret_test_placeholder",
      GEMINI_API_KEY: "",
      APP_TOKEN_SECRET: "",
    };

    expect(getEnvReadiness(supabaseOnlyEnv)).toEqual({
      supabasePublicConfigured: true,
      supabaseAdminConfigured: true,
      geminiConfigured: false,
      tokenSecretConfigured: false,
    });
  });

  it("prevents accidentally swapping publishable and secret keys", () => {
    expect(() =>
      getPublicEnv({
        NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_secret_wrong_slot",
      })
    ).toThrow(/must not be a secret key/);

    expect(() =>
      getSupabaseAdminEnv({
        NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
        SUPABASE_SECRET_KEY: "sb_publishable_wrong_slot",
      })
    ).toThrow(/must not be a publishable key/);
  });

  it("throws descriptive errors when required vars are missing or blank", () => {
    expect(() => getPublicEnv({ NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "   " })).toThrow(
      /Invalid public environment variables/
    );
    expect(() => getSupabaseAdminEnv({ SUPABASE_SECRET_KEY: "" })).toThrow(
      /Invalid Supabase admin environment variables/
    );
    expect(() => getAiEnv({})).toThrow(/Invalid AI environment variables/);
  });
});
