import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export type AuditActor = "user" | "agent" | "mcp" | "eval" | "system";

/**
 * Best-effort audit logger writing to server-only `public.audit_logs`.
 * NEVER pass API keys, bearer tokens, passwords, or raw confirmation codes here.
 */
export async function logAuditEvent(params: {
  userId?: string | null;
  actor: AuditActor;
  eventType: string;
  resourceType?: string;
  resourceId?: string;
  details?: Record<string, unknown>;
}): Promise<void> {
  try {
    const admin = createSupabaseAdminClient();
    await admin.from("audit_logs").insert({
      user_id: params.userId ?? null,
      actor: params.actor,
      event_type: params.eventType,
      resource_type: params.resourceType ?? null,
      resource_id: params.resourceId ?? null,
      details: params.details ?? {},
    });
  } catch {
    // Audit logging must not take down core commerce paths if transient DB error occurs.
  }
}
