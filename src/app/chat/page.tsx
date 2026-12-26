import { redirect } from "next/navigation";
import { AppHeader } from "@/components/AppHeader";
import { ChatWorkspace } from "@/components/ChatWorkspace";
import { paiseToRupees } from "@/lib/currency";
import { getOptionalPageProfile, toHeaderUser } from "@/lib/auth/page-user";
import { listConversations } from "@/lib/services/conversations";

export const dynamic = "force-dynamic";

export default async function ChatPage() {
  const profile = await getOptionalPageProfile();
  if (!profile) {
    redirect("/login?next=/chat");
  }

  const conversations = await listConversations(profile.id);

  return (
    <div className="flex min-h-screen flex-col bg-[var(--bg)]">
      <AppHeader user={toHeaderUser(profile)} />
      <ChatWorkspace
        profile={{
          full_name: profile.full_name,
          city: profile.city,
          diet: profile.diet,
          allergens: profile.allergens,
          address: profile.address,
          default_budget_inr:
            profile.default_budget_paise !== null
              ? paiseToRupees(profile.default_budget_paise)
              : null,
        }}
        initialConversations={conversations.map((c) => ({
          id: c.id,
          title: c.title,
          updated_at: c.updated_at,
        }))}
      />
    </div>
  );
}
