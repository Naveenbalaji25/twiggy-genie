import { Suspense } from "react";
import { AppHeader } from "@/components/AppHeader";
import { SiteFooter } from "@/components/SiteFooter";
import { RestaurantsExplorer } from "@/components/RestaurantsExplorer";
import { getOptionalPageProfile, toHeaderUser } from "@/lib/auth/page-user";

export const dynamic = "force-dynamic";

export default async function RestaurantsPage() {
  const profile = await getOptionalPageProfile();

  return (
    <div className="min-h-screen bg-[var(--bg)]">
      <AppHeader user={toHeaderUser(profile)} />
      <Suspense
        fallback={
          <div className="mx-auto max-w-7xl px-4 py-12 text-sm text-[var(--muted)]">
            Loading restaurants…
          </div>
        }
      >
        <RestaurantsExplorer
          defaultCity={profile?.city ?? "Bengaluru"}
          defaultDiet={profile?.diet ?? ""}
          isAuthenticated={Boolean(profile)}
        />
      </Suspense>
      <SiteFooter />
    </div>
  );
}
