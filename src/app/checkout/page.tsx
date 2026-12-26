import { redirect } from "next/navigation";
import { AppHeader } from "@/components/AppHeader";
import { SiteFooter } from "@/components/SiteFooter";
import { CheckoutClient } from "@/components/CheckoutClient";
import { getOptionalPageProfile, toHeaderUser } from "@/lib/auth/page-user";

export const dynamic = "force-dynamic";

export default async function CheckoutPage() {
  const profile = await getOptionalPageProfile();
  if (!profile) {
    redirect("/login?next=/checkout");
  }

  return (
    <div className="min-h-screen bg-[var(--bg)]">
      <AppHeader user={toHeaderUser(profile)} />
      <CheckoutClient />
      <SiteFooter />
    </div>
  );
}
