import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { AppError } from "@/lib/domain/errors";
import type { PersistedToolTrace } from "@/lib/agent/consent-gate";
import type { SoftUserPreferences } from "@/lib/agent/prompt";

export interface ConversationRow {
  id: string;
  user_id: string;
  title: string;
  created_at: string;
  updated_at: string;
}

export interface ConversationMessageRow {
  id: string;
  conversation_id: string;
  user_id: string;
  role: "user" | "assistant" | "system" | "tool";
  content_text: string;
  parts: unknown[];
  tool_traces: PersistedToolTrace[];
  created_at: string;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function listConversations(userId: string): Promise<ConversationRow[]> {
  const admin = createSupabaseAdminClient();
  const { data, error } = await admin
    .from("conversations")
    .select("id, user_id, title, created_at, updated_at")
    .eq("user_id", userId)
    .order("updated_at", { ascending: false })
    .limit(30);

  if (error) {
    throw new AppError(500, "CONVERSATION_LIST_FAILED", "Failed to load conversations.");
  }
  return (data ?? []) as ConversationRow[];
}

export async function getOrCreateConversation(
  userId: string,
  conversationId?: string | null,
  seedTitle?: string
): Promise<ConversationRow> {
  const admin = createSupabaseAdminClient();

  if (conversationId && conversationId.trim().length > 0) {
    const cleanId = conversationId.trim();
    if (!UUID_RE.test(cleanId)) {
      throw new AppError(400, "INVALID_CONVERSATION_ID", "Conversation ID must be a valid UUID.");
    }
    const { data: existing, error } = await admin
      .from("conversations")
      .select("id, user_id, title, created_at, updated_at")
      .eq("id", cleanId)
      .maybeSingle();

    if (error) {
      throw new AppError(500, "CONVERSATION_LOOKUP_FAILED", "Failed to load conversation.");
    }
    if (!existing) {
      throw new AppError(404, "CONVERSATION_NOT_FOUND", "Conversation not found.");
    }
    if (String(existing.user_id) !== userId) {
      throw new AppError(403, "CONVERSATION_FORBIDDEN", "You can only access your own conversations.");
    }
    return existing as ConversationRow;
  }

  const title = (seedTitle?.trim().replace(/\s+/g, " ") || "New Order Chat").slice(0, 80);
  const { data: created, error } = await admin
    .from("conversations")
    .insert({ user_id: userId, title })
    .select("id, user_id, title, created_at, updated_at")
    .single();

  if (error || !created) {
    throw new AppError(500, "CONVERSATION_CREATE_FAILED", "Failed to create conversation.");
  }
  return created as ConversationRow;
}

export async function getConversationMessages(
  userId: string,
  conversationId: string
): Promise<ConversationMessageRow[]> {
  // Always verify ownership first
  await getOrCreateConversation(userId, conversationId);

  const admin = createSupabaseAdminClient();
  const { data, error } = await admin
    .from("conversation_messages")
    .select("id, conversation_id, user_id, role, content_text, parts, tool_traces, created_at")
    .eq("conversation_id", conversationId)
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(100);

  if (error) {
    throw new AppError(500, "CONVERSATION_MESSAGES_FAILED", "Failed to load messages.");
  }

  return ((data ?? []) as Array<Record<string, unknown>>).reverse().map((row) => ({
    id: String(row.id),
    conversation_id: String(row.conversation_id),
    user_id: String(row.user_id),
    role: String(row.role) as ConversationMessageRow["role"],
    content_text: String(row.content_text ?? ""),
    parts: Array.isArray(row.parts) ? row.parts : [],
    tool_traces: Array.isArray(row.tool_traces)
      ? (row.tool_traces as PersistedToolTrace[])
      : [],
    created_at: String(row.created_at),
  }));
}

export async function saveConversationTurn(params: {
  userId: string;
  conversationId: string;
  userText: string;
  assistantText: string;
  assistantParts: unknown[];
  toolTraces: PersistedToolTrace[];
}): Promise<void> {
  const admin = createSupabaseAdminClient();
  const now = Date.now();
  const userIso = new Date(now).toISOString();
  const assistantIso = new Date(now + 1).toISOString();

  const { error: msgErr } = await admin.from("conversation_messages").insert([
    {
      conversation_id: params.conversationId,
      user_id: params.userId,
      role: "user",
      content_text: params.userText.slice(0, 4000),
      parts: [{ type: "text", text: params.userText.slice(0, 4000) }],
      tool_traces: [],
      created_at: userIso,
    },
    {
      conversation_id: params.conversationId,
      user_id: params.userId,
      role: "assistant",
      content_text: params.assistantText.slice(0, 12000),
      parts: params.assistantParts,
      tool_traces: params.toolTraces,
      created_at: assistantIso,
    },
  ]);

  if (msgErr) {
    console.error("[Conversations Save Error]", msgErr.message);
  }

  await admin
    .from("conversations")
    .update({ updated_at: assistantIso })
    .eq("id", params.conversationId)
    .eq("user_id", params.userId);
}

export async function getSoftUserPreferences(
  userId: string
): Promise<SoftUserPreferences | null> {
  const admin = createSupabaseAdminClient();
  const { data } = await admin
    .from("user_preferences")
    .select(
      "preferred_cuisines, favorite_dish_ids, preferred_spice_level, avg_order_paise, last_ordered_restaurant_id, order_count"
    )
    .eq("user_id", userId)
    .maybeSingle();

  if (!data) return null;
  return {
    preferred_cuisines: Array.isArray(data.preferred_cuisines)
      ? data.preferred_cuisines.map(String)
      : [],
    favorite_dish_ids: Array.isArray(data.favorite_dish_ids)
      ? data.favorite_dish_ids.map(String)
      : [],
    preferred_spice_level:
      typeof data.preferred_spice_level === "number" ? data.preferred_spice_level : null,
    avg_order_paise:
      typeof data.avg_order_paise === "number" ? data.avg_order_paise : null,
    last_ordered_restaurant_id: data.last_ordered_restaurant_id
      ? String(data.last_ordered_restaurant_id)
      : null,
    order_count: Number(data.order_count ?? 0),
  };
}
