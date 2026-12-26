import { redirect } from "next/navigation";
import { AppHeader } from "@/components/AppHeader";
import { SiteFooter } from "@/components/SiteFooter";
import { CartViewClient } from "@/components/CartViewClient";
import { getOptionalPageProfile, toHeaderUser } from "@/lib/auth/page-user";

export const dynamic = "force-dynamic";

export default async function CartPage() {
  const profile = await getOptionalPageProfile();
  if (!profile) {
    redirect("/login?next=/cart");
  }

  return (
    <div className="min-h-screen bg-[var(--bg)]">
      <AppHeader user={toHeaderUser(profile)} />
      <CartViewClient />
      <SiteFooter />
    </div>
  );
}
