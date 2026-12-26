"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { GenieText, suggestionRows } from "@/lib/ui/chat-display";
import Link from "next/link";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type UIMessage } from "ai";
import { LiveOrderTracker } from "@/components/LiveOrderTracker";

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
  restaurant_id: string | null;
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
  matching_dishes: Array<{ id: string; name: string; price_inr: number; spice_level: number }>;
}

const TOOL_LABELS: Record<string, string> = {
  search_restaurants: "Searched restaurants",
  get_menu: "Loaded menu",
  add_to_cart: "Updated cart",
  view_cart: "Checked cart",
  preview_order: "Created order preview",
  place_order: "Order placement step",
  track_order: "Checked order status",
  cancel_order: "Cancelled order",
};

const STARTER_PROMPTS = [
  "Find vegetarian dinner under ₹300.",
  "Recommend Jain food near me.",
  "Show restaurants delivering within 30 minutes.",
  "Suggest something without peanuts.",
  "Find a less spicy alternative.",
];

function sanitizeTraceDisplay(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (["token", "authorization", "password", "api_key", "secret", "token_hash"].includes(k.toLowerCase())) {
      continue;
    }
    if (k === "confirmation_id" && typeof v === "string") {
      out[k] = `${v.slice(0, 10)}••••`;
      continue;
    }
    out[k] = v;
  }
  return out;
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
  const [liveCartOverride, setLiveCartOverride] = useState<CartSummaryState | null>(null);

  // Responsive drawer / sidebar controls
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [mobileHistoryOpen, setMobileHistoryOpen] = useState(false);
  const [mobileContextOpen, setMobileContextOpen] = useState(false);

  const [transport] = useState(
    () =>
      new DefaultChatTransport({
        api: "/api/chat",
        prepareSendMessagesRequest: ({ messages, body }) => ({
          body: {
            ...body,
            conversationId: conversationIdRef.current,
            messages: messages.slice(-60),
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
  // The active cart belongs to the account, even when a new thread has no traces.
  useEffect(() => {
    if (isStreaming || actionBusy) return;
    const controller = new AbortController();
    async function syncCart() {
      const res = await fetch("/api/v1/cart", { cache: "no-store", signal: controller.signal });
      if (!res.ok) throw new Error("Cart unavailable");
      const data = await res.json();
      if (!controller.signal.aborted) setLiveCartOverride({
        item_count: data.item_count, total_inr: data.total_inr,
        restaurant_name: data.restaurant?.name ?? null,
        restaurant_id: data.restaurant?.id ?? null,
        eta_minutes: data.eta_minutes ?? null, items: data.items ?? [],
      });
    }
    void syncCart().catch(() => {
      if (!controller.signal.aborted) setActionNotice({ kind: "error", text: "Cart refresh failed. Open Cart to check the latest items." });
    });
    return () => controller.abort();
  }, [conversationId, isStreaming, actionBusy]);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, isStreaming]);

  async function refreshConversations() {
    const res = await fetch("/api/v1/conversations", { cache: "no-store" });
    if (res.ok) {
      const json = (await res.json()) as { conversations?: ConversationSummary[] };
      if (Array.isArray(json.conversations)) setConversations(json.conversations);
    }
  }

  async function loadConversation(id: string) {
    setActionNotice(null);
    setMobileHistoryOpen(false);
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
    setLatestOrderOverride(null);
    setConfirmCancelOrderId(null);
    setConfirmClearCart(false);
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
    setMobileHistoryOpen(false);
    clearError();
  }

  // Derive live side-panel state strictly from real MCP tool outputs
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
            matching_dishes: Array.isArray(r.matching_dishes)
              ? suggestionRows(r.matching_dishes as Array<Record<string, unknown>>).map((d) => ({
                  id: String(d.id ?? ""),
                  name: String(d.name ?? ""),
                  price_inr: Number(d.price_inr ?? 0),
                  spice_level: Number(d.spice_level ?? 0),
                }))
              : [],
          }));
        }

        if ((info.toolName === "add_to_cart" || info.toolName === "view_cart") && !isErr) {
          const rest = out.restaurant as Record<string, unknown> | null | undefined;
          cart = {
            item_count: Number(out.item_count ?? 0),
            total_inr: Number(out.total_inr ?? 0),
            restaurant_name: rest ? String(rest.name ?? "") : null,
            restaurant_id: rest ? String(rest.id ?? "") : null,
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

        if (
          (info.toolName === "track_order" || info.toolName === "cancel_order") &&
          !isErr &&
          typeof out.order_id === "string"
        ) {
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
      cart: liveCartOverride ?? cart,
      order: latestOrderOverride ?? order,
      restaurants,
    };
  }, [messages, step1CompletedFor, latestOrderOverride, liveCartOverride]);

  async function quickAddDish(dishId: string, dishName: string) {
    setActionBusy(true);
    setActionNotice(null);
    try {
      const res = await fetch("/api/v1/cart/items", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dish_id: dishId, quantity: 1 }),
      });
      const json = (await res.json()) as {
        item_count?: number;
        total_inr?: number;
        eta_minutes?: number | null;
        restaurant?: { id?: string; name?: string } | null;
        items?: Array<{ dish_id: string; name: string; quantity: number; line_total_inr: number }>;
        error?: { message?: string };
      };
      if (!res.ok) {
        setActionNotice({
          kind: "error",
          text: json.error?.message ?? "Blocked by backend safety rule.",
        });
        return;
      }
      setLiveCartOverride({
        item_count: Number(json.item_count ?? 0),
        total_inr: Number(json.total_inr ?? 0),
        restaurant_name: json.restaurant?.name ?? null,
        restaurant_id: json.restaurant?.id ?? null,
        eta_minutes: json.eta_minutes ?? null,
        items: json.items ?? [],
      });
      setActionNotice({
        kind: "ok",
        text: `Added ${dishName} (${dishId}) to cart. Total: ₹${json.total_inr}.`,
      });
    } finally {
      setActionBusy(false);
    }
  }

  async function quickUpdateQty(dishId: string, nextQty: number) {
    setActionBusy(true);
    setActionNotice(null);
    try {
      const res = await fetch(`/api/v1/cart/items/${encodeURIComponent(dishId)}`, {
        method: nextQty <= 0 ? "DELETE" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: nextQty <= 0 ? undefined : JSON.stringify({ quantity: nextQty }),
      });
      const json = (await res.json()) as {
        item_count?: number;
        total_inr?: number;
        eta_minutes?: number | null;
        restaurant?: { id?: string; name?: string } | null;
        items?: Array<{ dish_id: string; name: string; quantity: number; line_total_inr: number }>;
        error?: { message?: string };
      };
      if (!res.ok) {
        setActionNotice({ kind: "error", text: json.error?.message ?? "Unable to update cart." });
        return;
      }
      setLiveCartOverride({
        item_count: Number(json.item_count ?? 0),
        total_inr: Number(json.total_inr ?? 0),
        restaurant_name: json.restaurant?.name ?? null,
        restaurant_id: json.restaurant?.id ?? null,
        eta_minutes: json.eta_minutes ?? null,
        items: json.items ?? [],
      });
    } finally {
      setActionBusy(false);
    }
  }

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

      const normalizedErrCode = json.error?.code ?? json.error_code ?? null;
      if (normalizedErrCode === "SECOND_CONFIRMATION_REQUIRED" && payload.confirmationId) {
        setStep1CompletedFor((prev) => ({ ...prev, [payload.confirmationId!]: true }));
        setActionNotice({
          kind: "ok",
          text:
            json.text ??
            json.error?.message ??
            "Step 1 recorded. Review the high-value total and click Final Confirm (2/2).",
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
        setLiveCartOverride({
          item_count: 0,
          total_inr: 0,
          restaurant_name: null,
          restaurant_id: null,
          eta_minutes: null,
          items: [],
        });
        setActionNotice({ kind: "ok", text: json.text ?? "Cart cleared." });
      }

      if (json.conversation_id) {
        await loadConversation(json.conversation_id);
      }
    } catch {
      setActionNotice({ kind: "error", text: "Network error performing action." });
    } finally {
      setActionBusy(false);
    }
  }

  const historyContent = (
    <div className="flex h-full flex-col gap-3">
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 text-xs leading-5">
        <p className="font-bold text-[var(--fg)]">{profile.full_name}</p>
        <p className="text-[var(--muted)]">
          {profile.city} · <span className="font-semibold uppercase text-[var(--emerald)]">{profile.diet}</span>
        </p>
        <p className="text-[var(--muted)]">
          Allergens: {profile.allergens.length > 0 ? profile.allergens.join(", ") : "None"}
        </p>
        <p className="text-[var(--muted)]">
          Budget: {profile.default_budget_inr !== null ? `₹${profile.default_budget_inr}` : "No cap"}
        </p>
        <Link href="/profile" className="mt-1 inline-block font-semibold text-[var(--accent)] hover:underline">
          Edit safety rules →
        </Link>
      </div>

      <button
        type="button"
        onClick={startNewChat}
        className="tg-btn-primary rounded-xl px-3 py-2 text-xs font-semibold"
      >
        + New conversation
      </button>

      <div className="flex-1 space-y-1 overflow-y-auto pr-1">
        <p className="px-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--muted)]">
          History
        </p>
        {conversations.length === 0 ? (
          <p className="px-1 text-xs text-[var(--muted)]">No saved chats yet.</p>
        ) : (
          conversations.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => void loadConversation(c.id)}
              className={`block w-full truncate rounded-lg px-2.5 py-2 text-left text-xs transition ${
                conversationId === c.id
                  ? "bg-[var(--accent-soft)] font-semibold text-[var(--accent)]"
                  : "text-[var(--fg)] hover:bg-[var(--surface)]"
              }`}
            >
              {c.title}
            </button>
          ))
        )}
      </div>
    </div>
  );

  const contextContent = (
    <div className="flex flex-col gap-3">
      {/* Order Preview & Approval Gate */}
      {derived.preview && (
        <section className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-xs shadow-sm">
          <h2 className="text-sm font-bold text-amber-950">Order Preview</h2>
          <p className="mt-0.5 font-medium text-amber-900">{derived.preview.restaurant_name}</p>
          <ul className="mt-2 space-y-1 text-amber-950">
            {derived.preview.items.map((item) => (
              <li key={item.dish_id} className="flex justify-between gap-2">
                <span>
                  {item.quantity}× {item.name}
                </span>
                <span className="font-semibold">₹{item.line_total_inr}</span>
              </li>
            ))}
          </ul>
          <div className="mt-2.5 border-t border-amber-300 pt-2 text-amber-950">
            <p className="flex justify-between font-bold">
              <span>Total (fees ₹0)</span>
              <span>₹{derived.preview.total_inr}</span>
            </p>
            <p className="mt-1">ETA: ~{derived.preview.eta_minutes} min</p>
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
              className="mt-3 w-full rounded-xl bg-[var(--emerald)] px-3 py-2.5 font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
            >
              Confirm &amp; Place Order (₹{derived.preview.total_inr})
            </button>
          ) : !derived.preview.step1_done ? (
            <div className="mt-3 space-y-2">
              <p className="rounded-lg bg-amber-200 p-2 font-semibold text-amber-950">
                High-value order (&gt; ₹2,000): 2 separate explicit approvals required.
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
                className="w-full rounded-xl bg-amber-700 px-3 py-2.5 font-semibold text-white hover:bg-amber-800 disabled:opacity-50"
              >
                Approve High-Value Total (1/2)
              </button>
            </div>
          ) : (
            <div className="mt-3 space-y-2">
              <p className="rounded-lg bg-red-100 p-2 font-semibold text-red-900">
                Final check: place ₹{derived.preview.total_inr} order?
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
                className="w-full rounded-xl bg-red-700 px-3 py-2.5 font-semibold text-white hover:bg-red-800 disabled:opacity-50"
              >
                Final Confirm Order (2/2)
              </button>
            </div>
          )}
        </section>
      )}

      {/* Cart Summary with Live Quantity Controls */}
      <section className="tg-card p-4 text-xs">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold text-[var(--fg)]">Cart</h2>
          {derived.cart && derived.cart.item_count > 0 && (
            <Link href="/cart" className="font-semibold text-[var(--accent)] hover:underline">
              Open cart
            </Link>
          )}
        </div>
        {!derived.cart || derived.cart.item_count === 0 ? (
          <p className="mt-1.5 text-[var(--muted)]">Your cart is empty.</p>
        ) : (
          <div className="mt-2 space-y-2.5">
            <p className="font-semibold text-[var(--fg)]">{derived.cart.restaurant_name}</p>
            <ul className="space-y-2">
              {derived.cart.items.map((item) => (
                <li key={item.dish_id} className="rounded-lg bg-[var(--surface)] p-2">
                  <div className="flex justify-between gap-2 font-medium">
                    <span className="truncate">{item.name}</span>
                    <span className="shrink-0 font-bold">₹{item.line_total_inr}</span>
                  </div>
                  <div className="mt-1.5 flex items-center justify-between">
                    <div className="inline-flex items-center rounded-lg border border-[var(--border-strong)] bg-white">
                      <button
                        type="button"
                        disabled={actionBusy}
                        aria-label={`Decrease quantity for ${item.name}`}
                        onClick={() => void quickUpdateQty(item.dish_id, item.quantity - 1)}
                        className="px-2 py-0.5 font-bold hover:bg-[var(--surface)]"
                      >
                        −
                      </button>
                      <span className="px-2 text-[11px] font-bold">{item.quantity}</span>
                      <button
                        type="button"
                        disabled={actionBusy}
                        aria-label={`Increase quantity for ${item.name}`}
                        onClick={() => void quickUpdateQty(item.dish_id, item.quantity + 1)}
                        className="px-2 py-0.5 font-bold hover:bg-[var(--surface)]"
                      >
                        +
                      </button>
                    </div>
                    <span className="font-mono text-[10px] text-[var(--muted)]">{item.dish_id}</span>
                  </div>
                </li>
              ))}
            </ul>
            <p className="flex justify-between border-t border-[var(--border)] pt-2 font-bold text-[var(--fg)]">
              <span>Total</span>
              <span>₹{derived.cart.total_inr}</span>
            </p>
            <div className="flex gap-1.5">
              <button
                type="button"
                disabled={isStreaming}
                onClick={() => void sendMessage({ text: "Preview my order" })}
                className="tg-btn-primary flex-1 rounded-lg py-1.5 font-semibold"
              >
                Preview order
              </button>
              {!confirmClearCart ? (
                <button
                  type="button"
                  onClick={() => setConfirmClearCart(true)}
                  className="rounded-lg border border-[var(--border-strong)] px-2.5 py-1.5 hover:bg-[var(--surface)]"
                >
                  Clear
                </button>
              ) : (
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => void sendUiApproval({ type: "clear_cart" })}
                  className="rounded-lg bg-red-700 px-2.5 py-1.5 font-semibold text-white"
                >
                  Confirm?
                </button>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Inline G3 Live SSE Order Tracking Card */}
      {derived.order && (
        <section className="tg-card p-4 text-xs">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-[var(--fg)]">Live Order</h2>
            <Link
              href={`/orders/${derived.order.order_id}`}
              className="font-semibold text-[var(--accent)] hover:underline"
            >
              Full view →
            </Link>
          </div>
          <p className="mt-1 font-mono text-[11px] font-semibold text-[var(--muted)]">
            {derived.order.order_id}
          </p>
          <p className="mb-2 text-[var(--fg)]">
            Total: <span className="font-bold">₹{derived.order.total_inr}</span> · ETA{" "}
            {derived.order.eta_minutes} min
          </p>

          <LiveOrderTracker
            orderId={derived.order.order_id}
            compact
            onStatusChange={(snap) =>
              setLatestOrderOverride({
                order_id: snap.order_id,
                status: snap.status,
                total_inr: snap.total_inr,
                eta_minutes: snap.eta_minutes,
                can_cancel: snap.can_cancel,
              })
            }
          />

          {derived.order.can_cancel && (
            <div className="mt-3">
              {confirmCancelOrderId === derived.order.order_id ? (
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() =>
                      void sendUiApproval({
                        type: "cancel_order",
                        orderId: derived.order!.order_id,
                      })
                    }
                    className="flex-1 rounded-lg bg-red-700 py-1.5 font-semibold text-white"
                  >
                    Confirm cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmCancelOrderId(null)}
                    className="rounded-lg border border-[var(--border-strong)] px-2.5 py-1.5"
                  >
                    Keep
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmCancelOrderId(derived.order!.order_id)}
                  className="w-full rounded-lg border border-red-300 py-1.5 font-medium text-red-700 hover:bg-[var(--danger-soft)]"
                >
                  Cancel order
                </button>
              )}
            </div>
          )}
        </section>
      )}

      {/* Contextual Restaurant & Dish Cards */}
      {derived.restaurants.length > 0 && (
        <section className="tg-card p-4 text-xs">
          <h2 className="text-sm font-bold text-[var(--fg)]">Recent Suggestions</h2>
          <ul className="mt-2.5 space-y-2">
            {derived.restaurants.map((r) => (
              <li key={r.id} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-bold text-[var(--fg)]">{r.name}</p>
                    <p className="text-[11px] text-[var(--muted)]">
                      {r.cuisine} · {r.rating}★ · {r.estimated_eta_minutes ?? "—"}m
                    </p>
                  </div>
                  <Link
                    href={`/restaurants/${r.id}`}
                    className="shrink-0 font-semibold text-[var(--accent)] hover:underline"
                  >
                    Menu
                  </Link>
                </div>
                {r.matching_dishes.length > 0 && (
                  <div className="mt-2 space-y-1">
                    {r.matching_dishes.map((d) => (
                      <div key={d.id} className="flex items-center justify-between gap-2 rounded-lg bg-white px-2 py-1">
                        <span className="truncate text-[11px]">
                          {d.name} · ₹{d.price_inr}
                        </span>
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => void quickAddDish(d.id, d.name)}
                          className="shrink-0 rounded bg-[var(--accent-soft)] px-2 py-0.5 text-[10px] font-bold text-[var(--accent)] hover:bg-[var(--accent)] hover:text-white"
                        >
                          + Add
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );

  return (
    <div className="mx-auto flex w-full max-w-[1440px] flex-1 flex-col gap-3 px-3 py-3 sm:px-5 lg:flex-row lg:py-4">
      {/* Mobile Bar for Drawers */}
      <div className="flex items-center justify-between gap-2 lg:hidden">
        <button
          type="button"
          onClick={() => {
            setMobileHistoryOpen((v) => !v);
            setMobileContextOpen(false);
          }}
          className="tg-btn-secondary rounded-xl px-3 py-2 text-xs font-semibold"
        >
          {mobileHistoryOpen ? "Hide Chats" : "Chats & Rules"}
        </button>
        <button
          type="button"
          onClick={() => {
            setMobileContextOpen((v) => !v);
            setMobileHistoryOpen(false);
          }}
          className="tg-btn-secondary rounded-xl px-3 py-2 text-xs font-semibold"
        >
          {mobileContextOpen
            ? "Hide Panel"
            : `Cart & Order${derived.cart && derived.cart.item_count > 0 ? ` (${derived.cart.item_count})` : ""}`}
        </button>
      </div>

      {/* Mobile Drawers */}
      {mobileHistoryOpen && (
        <aside className="tg-card max-h-80 overflow-y-auto p-4 lg:hidden">{historyContent}</aside>
      )}
      {mobileContextOpen && (
        <aside className="max-h-96 overflow-y-auto lg:hidden">{contextContent}</aside>
      )}

      {/* Desktop Collapsible Sidebar */}
      <aside
        className={`hidden shrink-0 transition-all lg:flex lg:flex-col ${
          sidebarOpen ? "w-64" : "w-12"
        }`}
      >
        {sidebarOpen ? (
          <div className="tg-card flex h-[calc(100vh-6rem)] flex-col p-3.5">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-[var(--accent)]">
                Genie Studio
              </span>
              <button
                type="button"
                onClick={() => setSidebarOpen(false)}
                aria-label="Collapse conversation sidebar"
                className="rounded-lg border border-[var(--border)] px-2 py-0.5 text-[11px] text-[var(--muted)] hover:bg-[var(--surface)]"
              >
                Hide
              </button>
            </div>
            <div className="flex-1 overflow-hidden">{historyContent}</div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setSidebarOpen(true)}
            aria-label="Expand conversation sidebar"
            className="tg-card flex h-12 w-12 items-center justify-center text-sm font-bold text-[var(--accent)]"
            title="Show chat history"
          >
            »
          </button>
        )}
      </aside>

      {/* Main Conversational Workspace */}
      <main className="tg-card flex min-h-[70vh] flex-1 flex-col overflow-hidden lg:h-[calc(100vh-6rem)]">
        <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--surface)] px-4 py-3">
          <div>
            <h1 className="text-sm font-bold text-[var(--fg)]">Twiggy Genie AI Assistant</h1>
            <p className="text-[11px] text-[var(--muted)]">
              Backed by authenticated MCP tools · English, Hinglish &amp; Tanglish
            </p>
          </div>
          <span className="rounded-full bg-[var(--emerald-soft)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--emerald)]">
            {profile.diet.toUpperCase()} Guard On
          </span>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
          {messages.length === 0 ? (
            <div className="mx-auto flex max-w-xl flex-col items-center py-8 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-xl font-bold text-[var(--accent)]">
                ✦
              </div>
              <h2 className="mt-4 text-xl font-bold tracking-tight text-[var(--fg)]">
                What are you craving in {profile.city}?
              </h2>
              <p className="mt-1.5 text-sm text-[var(--muted)]">
                Ask for safe meals, swap spicy dishes, adjust quantities, or review an order before
                confirming.
              </p>
              <div className="mt-6 flex flex-wrap justify-center gap-2">
                {STARTER_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    disabled={isStreaming}
                    onClick={() => void sendMessage({ text: prompt })}
                    className="rounded-full border border-[var(--border-strong)] bg-white px-3.5 py-2 text-xs font-medium text-[var(--fg)] transition hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]"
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
                className={`rounded-2xl px-4 py-3 text-sm leading-relaxed ${
                  msg.role === "user"
                    ? "ml-auto max-w-[85%] bg-[var(--accent)] text-white shadow-sm"
                    : "mr-auto max-w-[92%] border border-[var(--border)] bg-[var(--surface)] text-[var(--fg)]"
                }`}
              >
                <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider opacity-75">
                  {msg.role === "user" ? "You" : "Genie"}
                </p>
                <div className="space-y-2 whitespace-pre-wrap break-words">
                  {(msg.parts ?? []).map((rawPart, idx) => {
                    const part = rawPart as unknown as Record<string, unknown>;
                    if (part.type === "text" && typeof part.text === "string") {
                      return msg.role === "assistant" ? <GenieText key={idx} text={part.text} /> : <p key={idx}>{part.text}</p>;
                    }
                    const toolInfo = getPartToolInfo(part);
                    if (toolInfo) {
                      const isErr = Boolean(toolInfo.output?.isError);
                      const friendly = TOOL_LABELS[toolInfo.toolName] ?? toolInfo.toolName;
                      return (
                        <details
                          key={idx}
                          className={`rounded-xl border px-3 py-1.5 text-xs ${
                            isErr
                              ? "border-red-200 bg-[var(--danger-soft)] text-red-900"
                              : "border-[var(--border)] bg-white text-[var(--muted)]"
                          }`}
                        >
                          <summary className="cursor-pointer font-medium">
                            {friendly} ·{" "}
                            <span className="font-mono text-[10px]">{toolInfo.toolName}</span>{" "}
                            ({isErr ? "blocked / error" : "verified"})
                          </summary>
                          {toolInfo.output && (
                            <pre className="mt-2 max-h-40 overflow-auto rounded-lg bg-[var(--surface)] p-2 text-[10px] text-[var(--fg)]">
                              {JSON.stringify(sanitizeTraceDisplay(toolInfo.output), null, 2)}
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
            <div className="inline-flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-xs text-[var(--muted)]">
              <span className="h-2 w-2 animate-pulse rounded-full bg-[var(--accent)]" aria-hidden="true" />
              Genie is checking live MCP tools…
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-200 bg-[var(--danger-soft)] p-3 text-xs text-red-900"
            >
              <span>{error.message || "Chat error occurred."}</span>
              <button
                type="button"
                onClick={() => {
                  clearError();
                  void regenerate();
                }}
                className="rounded-lg border border-red-300 bg-white px-3 py-1 font-semibold hover:bg-red-50"
              >
                Retry
              </button>
            </div>
          )}

          {actionNotice && (
            <div
              role={actionNotice.kind === "error" ? "alert" : "status"}
              className={`rounded-xl border p-3 text-xs ${
                actionNotice.kind === "error"
                  ? "border-red-200 bg-[var(--danger-soft)] text-red-900"
                  : "border-emerald-200 bg-[var(--emerald-soft)] text-emerald-900"
              }`}
            >
              {actionNotice.text}
            </div>
          )}
          <div ref={messagesEndRef} />
        </div>

        {/* Persistent Composer */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const trimmed = input.trim();
            if (!trimmed || isStreaming) return;
            setActionNotice(null);
            void sendMessage({ text: trimmed });
            setInput("");
          }}
          className="flex items-center gap-2 border-t border-[var(--border)] bg-white p-3"
        >
          <input
            aria-label="Message Genie"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask for veg/Jain food, swap a spicy dish, say 'make it two', or preview order…"
            className="min-w-0 flex-1 rounded-xl border border-[var(--border-strong)] bg-[var(--bg)] px-3.5 py-2.5 text-sm focus:border-[var(--accent)] focus:outline-none"
            disabled={isStreaming || actionBusy}
          />
          {isStreaming ? (
            <button
              type="button"
              onClick={() => void stop()}
              className="tg-btn-secondary shrink-0 rounded-xl px-4 py-2.5 text-sm font-semibold"
            >
              Stop
            </button>
          ) : (
            <button
              type="submit"
              disabled={!input.trim() || actionBusy}
              className="tg-btn-primary shrink-0 rounded-xl px-5 py-2.5 text-sm font-semibold disabled:opacity-50"
            >
              Send
            </button>
          )}
        </form>
      </main>

      {/* Desktop Contextual Panel */}
      <aside className="hidden w-80 shrink-0 overflow-y-auto lg:block lg:h-[calc(100vh-6rem)]">
        {contextContent}
      </aside>
    </div>
  );
}
