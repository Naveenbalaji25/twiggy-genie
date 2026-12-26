import { redirect } from "next/navigation";
import { AppHeader } from "@/components/AppHeader";
import { SiteFooter } from "@/components/SiteFooter";
import { ProfileForm } from "@/components/ProfileForm";
import { paiseToRupees } from "@/lib/currency";
import { getOptionalPageProfile, toHeaderUser } from "@/lib/auth/page-user";

export const dynamic = "force-dynamic";

export default async function ProfilePage() {
  const profile = await getOptionalPageProfile();
  if (!profile) {
    redirect("/login?next=/profile");
  }

  return (
    <div className="min-h-screen bg-[var(--bg)]">
      <AppHeader user={toHeaderUser(profile)} />
      <ProfileForm
        initial={{
          email: profile.email ?? "",
          full_name: profile.full_name,
          city: profile.city,
          address: profile.address,
          lat: profile.address_lat,
          lng: profile.address_lng,
          diet: profile.diet,
          allergens: profile.allergens,
          default_budget_inr:
            profile.default_budget_paise !== null
              ? paiseToRupees(profile.default_budget_paise)
              : null,
        }}
      />
      <SiteFooter />
    </div>
  );
}
