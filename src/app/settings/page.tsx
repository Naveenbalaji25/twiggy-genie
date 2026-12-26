import { redirect } from "next/navigation";
import { AppHeader } from "@/components/AppHeader";
import { SiteFooter } from "@/components/SiteFooter";
import { ProfileForm } from "@/components/ProfileForm";
import { LearnedPreferencesPanel } from "@/components/LearnedPreferencesPanel";
import { paiseToRupees } from "@/lib/currency";
import { getOptionalPageProfile, toHeaderUser } from "@/lib/auth/page-user";
import { getUserPreferences } from "@/lib/services/preferences";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const profile = await getOptionalPageProfile();
  if (!profile) {
    redirect("/login?next=/settings");
  }

  const prefs = await getUserPreferences(profile.id);

  return (
    <div className="min-h-screen bg-[var(--bg)]">
      <AppHeader user={toHeaderUser(profile)} />
      <main className="mx-auto max-w-4xl space-y-6 px-4 py-8 sm:px-6">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-[var(--accent)]">
            Account &amp; Personalization
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-[var(--fg)]">Settings</h1>
          <p className="mt-1 text-sm text-[var(--muted)]">
            Manage your strict safety rules, inspect what Genie learned from orders, or sign out.
          </p>
        </div>

        <section className="tg-card p-6">
          <h2 className="mb-4 text-lg font-bold text-[var(--fg)]">Profile &amp; Safety Rules</h2>
          <ProfileForm
            embedded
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
        </section>

        <LearnedPreferencesPanel initial={prefs} />
      </main>
      <SiteFooter />
    </div>
  );
}
