import { notFound, redirect } from "next/navigation";
import { AppHeader } from "@/components/AppHeader";
import { SiteFooter } from "@/components/SiteFooter";
import { OrderDetailClient } from "@/components/OrderDetailClient";
import { getOptionalPageProfile, toHeaderUser } from "@/lib/auth/page-user";
import { trackOrder } from "@/lib/services/orders";

export const dynamic = "force-dynamic";

export default async function OrderDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const profile = await getOptionalPageProfile();
  if (!profile) {
    redirect(`/login?next=/orders/${encodeURIComponent(id)}`);
  }

  let order;
  try {
    order = await trackOrder(profile.id, id);
  } catch {
    notFound();
  }

  return (
    <div className="min-h-screen bg-[var(--bg)]">
      <AppHeader user={toHeaderUser(profile)} />
      <OrderDetailClient initial={order} />
      <SiteFooter />
    </div>
  );
}
