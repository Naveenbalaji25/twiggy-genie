import { AppHeader } from "@/components/AppHeader";
import { SiteFooter } from "@/components/SiteFooter";
import { RestaurantMenuView } from "@/components/RestaurantMenuView";
import { getOptionalPageProfile, toHeaderUser } from "@/lib/auth/page-user";

export const dynamic = "force-dynamic";

export default async function RestaurantDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const profile = await getOptionalPageProfile();

  return (
    <div className="min-h-screen bg-[var(--bg)]">
      <AppHeader user={toHeaderUser(profile)} />
      <RestaurantMenuView restaurantId={id} isAuthenticated={Boolean(profile)} />
      <SiteFooter />
    </div>
  );
}
