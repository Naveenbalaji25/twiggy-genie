import { createClient } from "@supabase/supabase-js";
import { getSupabaseAdminEnv } from "@/lib/env";

/**
 * Server-only Supabase admin client using the modern secret key (`sb_secret_...`).
 *
 * SECURITY:
 *   - NEVER import this file in Client Components.
 *   - NEVER expose SUPABASE_SECRET_KEY to the browser.
 *   - `@supabase/supabase-js` v2.121+ sends `sb_secret_` keys solely via the
 *     `apikey` header and omits them from `Authorization: Bearer` (not a JWT).
 *   - Because RLS blocks direct client writes, backend API routes, MCP tools,
 *     and seed scripts use this client AFTER enforcing domain guardrails.
 */
export function createSupabaseAdminClient() {
  if (typeof window !== "undefined") {
    throw new Error("createSupabaseAdminClient must only run on the server.");
  }

  const env = getSupabaseAdminEnv();
  return createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}
