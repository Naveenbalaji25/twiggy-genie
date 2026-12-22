import { createBrowserClient } from "@supabase/ssr";
import { getPublicEnv } from "@/lib/env";

/**
 * Browser-safe Supabase client using the modern publishable key (`sb_publishable_...`).
 * `@supabase/supabase-js` v2.121+ sends modern keys in the `apikey` header only
 * and never treats them as JWTs. All queries are restricted by PostgreSQL RLS.
 */
export function createSupabaseBrowserClient() {
  const env = getPublicEnv();
  return createBrowserClient(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
  );
}
