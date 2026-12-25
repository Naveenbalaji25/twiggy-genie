import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { paiseToRupees } from "@/lib/currency";
import { listConversations } from "@/lib/services/conversations";
import { ChatWorkspace } from "@/components/ChatWorkspace";
import type { ProfileRow } from "@/types/database";

export const dynamic = "force-dynamic";

export default async function ChatPage() {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login?next=/chat");
  }

  const admin = createSupabaseAdminClient();
  const [{ data: profileData }, conversations] = await Promise.all([
    admin.from("profiles").select("*").eq("id", user.id).maybeSingle(),
    listConversations(user.id).catch(() => []),
  ]);

  const profile = profileData as ProfileRow | null;
  if (!profile) {
    redirect("/profile");
  }

  return (
    <ChatWorkspace
      profile={{
        full_name: profile.full_name || user.email || "Foodie",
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
  );
}
