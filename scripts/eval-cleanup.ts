import type { SupabaseClient } from "@supabase/supabase-js";

export async function cleanupRunUsers(admin: SupabaseClient, createdUserIds: string[]) {
  console.log(`Cleaning up exactly ${createdUserIds.length} temporary verification user(s)...`);
  let failures = 0;
  for (const uid of createdUserIds.splice(0)) {
    const { data: profile, error: lookupError } = await admin.from("profiles")
      .select("is_eval_user,email").eq("id", uid).single();
    if (lookupError || !profile?.is_eval_user || !String(profile.email).endsWith("@twiggy-eval.invalid")) {
      failures++;
      console.warn("Cleanup skipped: unable to verify test account", uid);
      continue;
    }
    try {
      const orderIds = ((await admin.from("orders").select("id").eq("user_id", uid).throwOnError()).data ?? []).map((r) => String(r.id));
      if (orderIds.length) {
        await admin.from("order_status_events").delete().in("order_id", orderIds).throwOnError();
        await admin.from("order_items").delete().in("order_id", orderIds).throwOnError();
      }
      await admin.from("orders").delete().eq("user_id", uid).throwOnError();
      await admin.from("order_confirmations").delete().eq("user_id", uid).throwOnError();
      const cartIds = ((await admin.from("carts").select("id").eq("user_id", uid).throwOnError()).data ?? []).map((r) => String(r.id));
      if (cartIds.length) await admin.from("cart_items").delete().in("cart_id", cartIds).throwOnError();
      await admin.from("carts").delete().eq("user_id", uid).throwOnError();
      await admin.from("user_preferences").delete().eq("user_id", uid).throwOnError();
      await admin.from("conversation_messages").delete().eq("user_id", uid).throwOnError();
      await admin.from("conversations").delete().eq("user_id", uid).throwOnError();
      await admin.from("audit_logs").delete().eq("user_id", uid).throwOnError();
      await admin.from("api_tokens").delete().eq("user_id", uid).throwOnError();
      await admin.from("profiles").delete().eq("id", uid).throwOnError();
      const { error: authError } = await admin.auth.admin.deleteUser(uid);
      if (authError) throw authError;
    } catch {
      failures++;
      console.warn(`Cleanup failed for ${uid}`);
    }
  }
  if (failures) throw new Error("Test cleanup incomplete. Inspect the affected temporary IDs.");
}
