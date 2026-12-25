"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type UIMessage } from "ai";

interface ConversationSummary {
  id: string;
  title: string;
  updated_at: string;
}

interface ProfileSummary {
  full_name: string;
  city: string;
  diet: string;
  allergens: string[];
  address: string;
  default_budget_inr: number | null;
}

interface PreviewCardState {
  confirmation_id: string;
  restaurant_name: string;
  total_inr: number;
  eta_minutes: number;
  delivery_address: string;
  requires_second_confirmation: boolean;
  step1_done: boolean;
  items: Array<{ dish_id: string; name: string; quantity: number; line_total_inr: number }>;
}

interface OrderCardState {
  order_id: string;
  status: string;
  total_inr: number;
  eta_minutes: number;
  can_cancel: boolean;
}

interface CartSummaryState {
  item_count: number;
  total_inr: number;
  restaurant_name: string | null;
  eta_minutes: number | null;
  items: Array<{ dish_id: string; name: string; quantity: number; line_total_inr: number }>;
}

interface RestaurantCardItem {
  id: string;
  name: string;
  cuisine: string;
  rating: number;
  estimated_eta_minutes: number | null;
  min_safe_dish_price_inr: number | null;
}

function getPartToolInfo(part: Record<string, unknown>): {
  toolName: string;
  state: string;
  output: Record<string, unknown> | null;
} | null {
  const type = typeof part.type === "string" ? part.type : "";
  if (type.startsWith("tool-") && type !== "tool-invocation") {
    return {
      toolName: type.slice(5),
      state: typeof part.state === "string" ? part.state : "done",
      output:
        part.output && typeof part.output === "object"
          ? (part.output as Record<string, unknown>)
          : null,
    };
  }
  if (type === "dynamic-tool") {
    return {
      toolName: typeof part.toolName === "string" ? part.toolName : "tool",
      state: typeof part.state === "string" ? part.state : "done",
      output:
        part.output && typeof part.output === "object"
          ? (part.output as Record<string, unknown>)
          : null,
    };
  }
  return null;
}

const STARTER_PROMPTS = [
  "Find vegetarian food under ₹300 in Chennai.",
  "I am allergic to peanuts. Recommend something safe.",
  "Find a restaurant delivering within 30 minutes.",
  "Mujhe veg dinner chahiye under 400 bina onion-garlic",
];

export function ChatWorkspace({
  profile,
  initialConversations,
}: {
  profile: ProfileSummary;
  initialConversations: ConversationSummary[];
}) {
  const [conversations, setConversations] = useState<ConversationSummary[]>(initialConversations);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const conversationIdRef = useRef<string | null>(null);

  useEffect(() => {
    conversationIdRef.current = conversationId;
  }, [conversationId]);

  const [input, setInput] = useState("");
  const [actionBusy, setActionBusy] = useState(false);
  const [actionNotice, setActionNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [step1CompletedFor, setStep1CompletedFor] = useState<Record<string, boolean>>({});
  const [confirmCancelOrderId, setConfirmCancelOrderId] = useState<string | null>(null);
  const [confirmClearCart, setConfirmClearCart] = useState(false);
  const [latestOrderOverride, setLatestOrderOverride] = useState<OrderCardState | null>(null);

  const [transport] = useState(
    () =>
      new DefaultChatTransport({
        api: "/api/chat",
        prepareSendMessagesRequest: ({ messages, body }) => ({
          body: {
            ...body,
            conversationId: conversationIdRef.current,
            messages,
          },
        }),
        fetch: async (url, init) => {
          const res = await fetch(url, init);
          const cid = res.headers.get("X-Conversation-Id");
          if (cid && cid !== conversationIdRef.current) {
            conversationIdRef.current = cid;
            setConversationId(cid);
            void refreshConversations();
          }
          return res;
        },
      })
  );

  const { messages, setMessages, sendMessage, status, error, stop, clearError, regenerate } =
    useChat({ transport });

  const isStreaming = status === "submitted" || status === "streaming";

  async function refreshConversations() {
    const res = await fetch("/api/v1/conversations", { cache: "no-store" });
    if (res.ok) {
      const json = (await res.json()) as { conversations?: ConversationSummary[] };
      if (Array.isArray(json.conversations)) setConversations(json.conversations);
    }
  }

  async function loadConversation(id: string) {
    setActionNotice(null);
    clearError();
    const res = await fetch(`/api/v1/conversations/${id}`, { cache: "no-store" });
    if (!res.ok) {
      setActionNotice({ kind: "error", text: "Unable to load that conversation." });
      return;
    }
    const json = (await res.json()) as {
      messages: Array<{ id: string; role: "user" | "assistant"; content_text: string; parts: unknown[] }>;
    };
    const loaded: UIMessage[] = json.messages
      .filter((m) => m.role === "user" || m.role === "assistant")
      .map((m) => ({
        id: m.id,
        role: m.role,
        parts:
          Array.isArray(m.parts) && m.parts.length > 0
            ? (m.parts as UIMessage["parts"])
            : [{ type: "text", text: m.content_text }],
      }));
    conversationIdRef.current = id;
    setConversationId(id);
    setMessages(loaded);
  }

  function startNewChat() {
    conversationIdRef.current = null;
    setConversationId(null);
    setMessages([]);
    setActionNotice(null);
    setLatestOrderOverride(null);
    setConfirmCancelOrderId(null);
    setConfirmClearCart(false);
    clearError();
  }

  // Derive live side-panel state strictly from real tool outputs (zero fabricated data!)
  const derived = useMemo(() => {
    let preview: PreviewCardState | null = null;
    let cart: CartSummaryState | null = null;
    let order: OrderCardState | null = null;
    let restaurants: RestaurantCardItem[] = [];

    for (const msg of messages) {
      if (msg.role !== "assistant" || !Array.isArray(msg.parts)) continue;
      for (const rawPart of msg.parts) {
        const info = getPartToolInfo(rawPart as unknown as Record<string, unknown>);
        if (!info?.output) continue;
        const out = info.output;
        const isErr = Boolean(out.isError);

        if (info.toolName === "search_restaurants" && !isErr && Array.isArray(out.restaurants)) {
          restaurants = (out.restaurants as Array<Record<string, unknown>>).slice(0, 5).map((r) => ({
            id: String(r.id ?? ""),
            name: String(r.name ?? ""),
            cuisine: String(r.cuisine ?? ""),
            rating: Number(r.rating ?? 0),
            estimated_eta_minutes:
              typeof r.estimated_eta_minutes === "number" ? r.estimated_eta_minutes : null,
            min_safe_dish_price_inr:
              typeof r.min_safe_dish_price_inr === "number" ? r.min_safe_dish_price_inr : null,
          }));
        }

        if ((info.toolName === "add_to_cart" || info.toolName === "view_cart") && !isErr) {
          const rest = out.restaurant as Record<string, unknown> | null | undefined;
          cart = {
            item_count: Number(out.item_count ?? 0),
            total_inr: Number(out.total_inr ?? 0),
            restaurant_name: rest ? String(rest.name ?? "") : null,
            eta_minutes: typeof out.eta_minutes === "number" ? out.eta_minutes : null,
            items: Array.isArray(out.items)
              ? (out.items as Array<Record<string, unknown>>).map((i) => ({
                  dish_id: String(i.dish_id ?? ""),
                  name: String(i.name ?? ""),
                  quantity: Number(i.quantity ?? 0),
                  line_total_inr: Number(i.line_total_inr ?? 0),
                }))
              : [],
          };
        }

        if (info.toolName === "preview_order" && !isErr && typeof out.confirmation_id === "string") {
          const cid = out.confirmation_id;
          const rest = (out.restaurant ?? {}) as Record<string, unknown>;
          preview = {
            confirmation_id: cid,
            restaurant_name: String(rest.name ?? ""),
            total_inr: Number(out.grand_total_inr ?? 0),
            eta_minutes: Number(out.eta_minutes ?? 0),
            delivery_address: String(out.delivery_address ?? ""),
            requires_second_confirmation: Boolean(out.requires_second_confirmation),
            step1_done: Boolean(step1CompletedFor[cid]),
            items: Array.isArray(out.items)
              ? (out.items as Array<Record<string, unknown>>).map((i) => ({
                  dish_id: String(i.dish_id ?? ""),
                  name: String(i.name ?? ""),
                  quantity: Number(i.quantity ?? 0),
                  line_total_inr: Number(i.line_total_inr ?? 0),
                }))
              : [],
          };
        }

        if (info.toolName === "place_order") {
          const errObj = out.error as Record<string, unknown> | undefined;
          if (isErr && errObj?.code === "SECOND_CONFIRMATION_REQUIRED") {
            const details = (errObj.details ?? {}) as Record<string, unknown>;
            const cid = String(details.confirmation_id ?? preview?.confirmation_id ?? "");
            if (cid && preview && preview.confirmation_id === cid) {
              preview = { ...preview, step1_done: true };
            }
          } else if (!isErr && typeof out.order_id === "string") {
            order = {
              order_id: out.order_id,
              status: String(out.status ?? "PLACED"),
              total_inr: Number(out.grand_total_inr ?? 0),
              eta_minutes: Number(out.eta_minutes ?? 0),
              can_cancel: out.status === "PLACED" || out.status === "ACCEPTED",
            };
            preview = null;
          }
        }

        if ((info.toolName === "track_order" || info.toolName === "cancel_order") && !isErr && typeof out.order_id === "string") {
          order = {
            order_id: out.order_id,
            status: String(out.status ?? ""),
            total_inr: Number(out.grand_total_inr ?? 0),
            eta_minutes: Number(out.eta_minutes ?? 0),
            can_cancel: Boolean(out.can_cancel),
          };
        }
      }
    }

    return {
      preview,
      cart,
      order: latestOrderOverride ?? order,
      restaurants,
    };
  }, [messages, step1CompletedFor, latestOrderOverride]);

  async function sendUiApproval(payload: {
    type: "confirm_order" | "cancel_order" | "clear_cart";
    confirmationId?: string;
    orderId?: string;
    step?: 1 | 2;
    acknowledgeHighValue?: boolean;
  }) {
    setActionBusy(true);
    setActionNotice(null);
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversationId: conversationIdRef.current,
          uiApproval: payload,
        }),
      });
      const json = (await res.json()) as {
        conversation_id?: string;
        is_error?: boolean;
        error_code?: string | null;
        text?: string;
        error?: { code?: string; message?: string };
        result?: Record<string, unknown>;
      };

      if (json.conversation_id) {
        conversationIdRef.current = json.conversation_id;
        setConversationId(json.conversation_id);
        void refreshConversations();
      }

      if (json.error_code === "SECOND_CONFIRMATION_REQUIRED" && payload.confirmationId) {
        setStep1CompletedFor((prev) => ({ ...prev, [payload.confirmationId!]: true }));
        setActionNotice({
          kind: "ok",
          text: json.text ?? "Step 1 recorded. Please review the high-value total and click Final Confirm (2/2).",
        });
        return;
      }

      if (!res.ok || json.is_error) {
        setActionNotice({
          kind: "error",
          text: json.text ?? json.error?.message ?? "Action rejected by safety guardrail.",
        });
        return;
      }

      if (payload.type === "confirm_order" && json.result?.order_id) {
        setLatestOrderOverride({
          order_id: String(json.result.order_id),
          status: String(json.result.status ?? "PLACED"),
          total_inr: Number(json.result.grand_total_inr ?? 0),
          eta_minutes: Number(json.result.eta_minutes ?? 0),
          can_cancel: true,
        });
        setActionNotice({ kind: "ok", text: json.text ?? "Order placed successfully." });
      } else if (payload.type === "cancel_order" && json.result?.order_id) {
        setLatestOrderOverride({
          order_id: String(json.result.order_id),
          status: String(json.result.status ?? "CANCELLED"),
          total_inr: Number(json.result.grand_total_inr ?? 0),
          eta_minutes: Number(json.result.eta_minutes ?? 0),
          can_cancel: false,
        });
        setConfirmCancelOrderId(null);
        setActionNotice({ kind: "ok", text: json.text ?? "Order cancelled." });
      } else {
        setConfirmClearCart(false);
        setActionNotice({ kind: "ok", text: json.text ?? "Cart cleared." });
      }

      // Reload authoritative messages from Supabase so conversation stays synced
      if (json.conversation_id) {
        await loadConversation(json.conversation_id);
      }
    } catch {
      setActionNotice({ kind: "error", text: "Network error performing action." });
    } finally {
      setActionBusy(false);
    }
  }

  return (
    <div className="mx-auto flex min-h-screen max-w-7xl flex-col gap-4 p-4 md:flex-row">
      {/* Sidebar: Profile + Conversation History */}
      <aside className="flex w-full shrink-0 flex-col gap-3 rounded-xl border border-[var(--border)] bg-[var(--card)] p-4 md:w-64">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-[var(--accent)]">
              Twiggy Genie
            </p>
            <h1 className="text-base font-bold">Phase 4 Chat</h1>
          </div>
          <Link
            href="/profile"
            className="rounded-md border border-[var(--border)] px-2 py-1 text-xs hover:bg-stone-50"
          >
            Profile
          </Link>
        </div>

        <div className="rounded-lg bg-stone-50 p-2.5 text-xs leading-5">
          <p className="font-semibold">{profile.full_name}</p>
          <p>
            {profile.city} · <span className="uppercase">{profile.diet}</span>
          </p>
          <p>Allergens: {profile.allergens.length > 0 ? profile.allergens.join(", ") : "None"}</p>
          <p>
            Budget: {profile.default_budget_inr !== null ? `₹${profile.default_budget_inr}` : "No cap"}
          </p>
        </div>

        <button
          type="button"
          onClick={startNewChat}
          className="rounded-lg bg-[var(--accent)] px-3 py-2 text-xs font-semibold text-white hover:opacity-90"
        >
          + New chat
        </button>

        <div className="flex-1 space-y-1 overflow-y-auto">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--muted)]">
            History
          </p>
          {conversations.length === 0 ? (
            <p className="text-xs text-[var(--muted)]">No saved conversations yet.</p>
          ) : (
            conversations.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => void loadConversation(c.id)}
                className={`block w-full truncate rounded-md px-2 py-1.5 text-left text-xs ${
                  conversationId === c.id
                    ? "bg-amber-100 font-semibold text-stone-900"
                    : "hover:bg-stone-100"
                }`}
              >
                {c.title}
              </button>
            ))
          )}
        </div>
      </aside>

      {/* Main Chat Pane */}
      <main className="flex min-h-[70vh] flex-1 flex-col rounded-xl border border-[var(--border)] bg-[var(--card)]">
        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          {messages.length === 0 ? (
            <div className="space-y-3 py-6">
              <p className="text-sm font-medium">
                Ask Genie to find safe food in {profile.city} (English, Hinglish, or Tanglish).
              </p>
              <div className="flex flex-wrap gap-2">
                {STARTER_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    disabled={isStreaming}
                    onClick={() => void sendMessage({ text: prompt })}
                    className="rounded-full border border-[var(--border)] bg-stone-50 px-3 py-1.5 text-xs hover:bg-stone-100"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((msg) => (
              <div
                key={msg.id}
                className={`rounded-lg p-3 text-sm ${
                  msg.role === "user"
                    ? "ml-auto max-w-[85%] bg-[var(--accent)] text-white"
                    : "mr-auto max-w-[92%] border border-[var(--border)] bg-stone-50"
                }`}
              >
                <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide opacity-70">
                  {msg.role === "user" ? "You" : "Genie"}
                </p>
                <div className="space-y-2 whitespace-pre-wrap">
                  {(msg.parts ?? []).map((rawPart, idx) => {
                    const part = rawPart as unknown as Record<string, unknown>;
                    if (part.type === "text" && typeof part.text === "string") {
                      return <p key={idx}>{part.text}</p>;
                    }
                    const toolInfo = getPartToolInfo(part);
                    if (toolInfo) {
                      const isErr = Boolean(toolInfo.output?.isError);
                      return (
                        <details
                          key={idx}
                          className={`rounded border px-2 py-1 text-xs ${
                            isErr
                              ? "border-red-300 bg-red-50 text-red-900"
                              : "border-stone-200 bg-white text-stone-700"
                          }`}
                        >
                          <summary className="cursor-pointer font-mono font-medium">
                            tool: {toolInfo.toolName} ({isErr ? "blocked/error" : toolInfo.state})
                          </summary>
                          {toolInfo.output && (
                            <pre className="mt-1 max-h-40 overflow-auto text-[11px]">
                              {JSON.stringify(toolInfo.output, null, 2)}
                            </pre>
                          )}
                        </details>
                      );
                    }
                    return null;
                  })}
                </div>
              </div>
            ))
          )}

          {isStreaming && (
            <p className="text-xs italic text-[var(--muted)]">Genie is thinking / checking MCP tools…</p>
          )}
          {error && (
            <div className="flex items-center justify-between rounded-lg border border-red-300 bg-red-50 p-3 text-xs text-red-900">
              <span>{error.message || "Chat error occurred."}</span>
              <button
                type="button"
                onClick={() => {
                  clearError();
                  void regenerate();
                }}
                className="rounded border border-red-400 px-2 py-1 font-semibold hover:bg-red-100"
              >
                Retry
              </button>
            </div>
          )}
          {actionNotice && (
            <div
              className={`rounded-lg border p-3 text-xs ${
                actionNotice.kind === "error"
                  ? "border-red-300 bg-red-50 text-red-900"
                  : "border-emerald-300 bg-emerald-50 text-emerald-900"
              }`}
            >
              {actionNotice.text}
            </div>
          )}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            const trimmed = input.trim();
            if (!trimmed || isStreaming) return;
            setActionNotice(null);
            void sendMessage({ text: trimmed });
            setInput("");
          }}
          className="flex gap-2 border-t border-[var(--border)] p-3"
        >
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask for veg/Jain food, swap dishes, say 'make it two', or preview order…"
            className="flex-1 rounded-lg border border-[var(--border)] px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
            disabled={isStreaming || actionBusy}
          />
          {isStreaming ? (
            <button
              type="button"
              onClick={() => void stop()}
              className="rounded-lg border border-stone-300 px-4 py-2 text-sm font-medium hover:bg-stone-50"
            >
              Stop
            </button>
          ) : (
            <button
              type="submit"
              disabled={!input.trim() || actionBusy}
              className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50"
            >
              Send
            </button>
          )}
        </form>
      </main>

      {/* Side Panel: Live Recommendations, Cart, Order Preview & Confirmations, Order Tracking */}
      <aside className="flex w-full shrink-0 flex-col gap-3 md:w-72">
        {derived.preview && (
          <section className="rounded-xl border border-amber-400 bg-amber-50 p-4 text-xs">
            <h2 className="font-bold text-amber-950">Order Preview</h2>
            <p className="mt-1 font-medium">{derived.preview.restaurant_name}</p>
            <ul className="mt-2 space-y-1">
              {derived.preview.items.map((item) => (
                <li key={item.dish_id} className="flex justify-between">
                  <span>
                    {item.quantity}x {item.name}
                  </span>
                  <span>₹{item.line_total_inr}</span>
                </li>
              ))}
            </ul>
            <div className="mt-2 border-t border-amber-300 pt-2">
              <p className="flex justify-between font-bold">
                <span>Total (fees ₹0)</span>
                <span>₹{derived.preview.total_inr}</span>
              </p>
              <p className="mt-1">ETA: {derived.preview.eta_minutes} min</p>
              <p className="truncate">Deliver to: {derived.preview.delivery_address}</p>
            </div>

            {!derived.preview.requires_second_confirmation ? (
              <button
                type="button"
                disabled={actionBusy}
                onClick={() =>
                  void sendUiApproval({
                    type: "confirm_order",
                    confirmationId: derived.preview!.confirmation_id,
                    step: 1,
                  })
                }
                className="mt-3 w-full rounded-lg bg-emerald-700 px-3 py-2 font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
              >
                Confirm & Place Order (₹{derived.preview.total_inr})
              </button>
            ) : !derived.preview.step1_done ? (
              <div className="mt-3 space-y-2">
                <p className="rounded bg-amber-200 p-2 font-semibold text-amber-950">
                  High-value order (&gt; ₹2,000): requires 2 separate explicit approvals.
                </p>
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() =>
                    void sendUiApproval({
                      type: "confirm_order",
                      confirmationId: derived.preview!.confirmation_id,
                      step: 1,
                    })
                  }
                  className="w-full rounded-lg bg-amber-700 px-3 py-2 font-semibold text-white hover:bg-amber-800 disabled:opacity-50"
                >
                  Approve High-Value Total (1/2)
                </button>
              </div>
            ) : (
              <div className="mt-3 space-y-2">
                <p className="rounded bg-red-100 p-2 font-semibold text-red-900">
                  Final check: confirm placing ₹{derived.preview.total_inr} order?
                </p>
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() =>
                    void sendUiApproval({
                      type: "confirm_order",
                      confirmationId: derived.preview!.confirmation_id,
                      step: 2,
                      acknowledgeHighValue: true,
                    })
                  }
                  className="w-full rounded-lg bg-red-700 px-3 py-2 font-semibold text-white hover:bg-red-800 disabled:opacity-50"
                >
                  Final Confirm Order (2/2)
                </button>
              </div>
            )}
          </section>
        )}

        <section className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-4 text-xs">
          <h2 className="font-bold">Cart</h2>
          {!derived.cart || derived.cart.item_count === 0 ? (
            <p className="mt-1 text-[var(--muted)]">No items in cart yet.</p>
          ) : (
            <div className="mt-1 space-y-2">
              <p className="font-medium">{derived.cart.restaurant_name}</p>
              <ul className="space-y-1">
                {derived.cart.items.map((item) => (
                  <li key={item.dish_id} className="flex justify-between">
                    <span>
                      {item.quantity}x {item.name}
                    </span>
                    <span>₹{item.line_total_inr}</span>
                  </li>
                ))}
              </ul>
              <p className="flex justify-between border-t border-[var(--border)] pt-1 font-bold">
                <span>Total</span>
                <span>₹{derived.cart.total_inr}</span>
              </p>
              {!confirmClearCart ? (
                <button
                  type="button"
                  onClick={() => setConfirmClearCart(true)}
                  className="w-full rounded border border-stone-300 py-1 hover:bg-stone-50"
                >
                  Clear cart
                </button>
              ) : (
                <div className="flex gap-1">
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => void sendUiApproval({ type: "clear_cart" })}
                    className="flex-1 rounded bg-red-700 py-1 font-semibold text-white"
                  >
                    Confirm clear
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearCart(false)}
                    className="rounded border border-stone-300 px-2 py-1"
                  >
                    No
                  </button>
                </div>
              )}
            </div>
          )}
        </section>

        {derived.order && (
          <section className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-4 text-xs">
            <h2 className="font-bold">Latest Order</h2>
            <p className="mt-1 font-mono font-semibold">{derived.order.order_id}</p>
            <p>
              Status: <span className="font-semibold">{derived.order.status}</span>
            </p>
            <p>
              Total: ₹{derived.order.total_inr} · ETA: {derived.order.eta_minutes} min
            </p>
            <div className="mt-2 flex flex-col gap-1">
              <button
                type="button"
                disabled={isStreaming}
                onClick={() =>
                  void sendMessage({ text: `Track my order ${derived.order!.order_id}` })
                }
                className="rounded border border-stone-300 py-1 hover:bg-stone-50"
              >
                Track order
              </button>
              {derived.order.can_cancel &&
                (confirmCancelOrderId === derived.order.order_id ? (
                  <div className="flex gap-1">
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() =>
                        void sendUiApproval({
                          type: "cancel_order",
                          orderId: derived.order!.order_id,
                        })
                      }
                      className="flex-1 rounded bg-red-700 py-1 font-semibold text-white"
                    >
                      Confirm cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmCancelOrderId(null)}
                      className="rounded border border-stone-300 px-2 py-1"
                    >
                      Keep
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmCancelOrderId(derived.order!.order_id)}
                    className="rounded border border-red-300 py-1 text-red-700 hover:bg-red-50"
                  >
                    Cancel order
                  </button>
                ))}
            </div>
          </section>
        )}

        {derived.restaurants.length > 0 && (
          <section className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-4 text-xs">
            <h2 className="font-bold">Recent Suggestions</h2>
            <ul className="mt-2 space-y-1.5">
              {derived.restaurants.map((r) => (
                <li key={r.id} className="rounded bg-stone-50 p-2">
                  <p className="font-semibold">
                    {r.name} ({r.id})
                  </p>
                  <p className="text-[var(--muted)]">
                    {r.cuisine} · {r.rating}★ · {r.estimated_eta_minutes ?? "N/A"}m · from ₹
                    {r.min_safe_dish_price_inr ?? "N/A"}
                  </p>
                </li>
              ))}
            </ul>
          </section>
        )}
      </aside>
    </div>
  );
}
