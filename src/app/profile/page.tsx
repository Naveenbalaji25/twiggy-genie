import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { paiseToRupees } from "@/lib/currency";
import { getCityDefaults } from "@/lib/domain/cities";
import { ProfileForm } from "@/components/ProfileForm";
import type { ProfileRow } from "@/types/database";

export const dynamic = "force-dynamic";

export default async function ProfilePage() {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login?next=/profile");
  }

  const admin = createSupabaseAdminClient();
  const { data } = await admin
    .from("profiles")
    .select("*")
    .eq("id", user.id)
    .maybeSingle();

  const row = data as ProfileRow | null;
  const fallback = getCityDefaults("Bengaluru");

  return (
    <ProfileForm
      initial={{
        email: user.email ?? row?.email ?? "",
        full_name: row?.full_name ?? "",
        city: row?.city ?? fallback.city,
        address: row?.address ?? fallback.defaultAddress,
        lat: row?.address_lat ?? fallback.lat,
        lng: row?.address_lng ?? fallback.lng,
        diet: row?.diet ?? "veg",
        allergens: row?.allergens ?? [],
        default_budget_inr:
          row?.default_budget_paise !== null && row?.default_budget_paise !== undefined
            ? paiseToRupees(row.default_budget_paise)
            : null,
      }}
    />
  );
}
