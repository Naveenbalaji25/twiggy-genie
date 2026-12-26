import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import type { ProfileRow } from "@/types/database";

export async function getOptionalPageProfile(): Promise<ProfileRow | null> {
  try {
    const supabase = await createSupabaseServerClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return null;

    const admin = createSupabaseAdminClient();
    const { data } = await admin
      .from("profiles")
      .select("*")
      .eq("id", user.id)
      .maybeSingle();

    return (data as ProfileRow | null) ?? null;
  } catch {
    return null;
  }
}

export function toHeaderUser(profile: ProfileRow | null) {
  if (!profile) return null;
  return {
    fullName: profile.full_name,
    city: profile.city,
    diet: profile.diet,
  };
}
