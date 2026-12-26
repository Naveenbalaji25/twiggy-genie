"use client";

import { useEffect, useRef, useState } from "react";

export interface LiveOrderEventItem {
  from_status: string | null;
  to_status: string;
  note: string | null;
  actor: string;
  created_at: string;
}

export interface LiveOrderSnapshot {
  order_id: string;
  restaurant_id: string;
  restaurant_name: string | null;
  status: string;
  delivery_address: string;
  total_inr: number;
  eta_minutes: number;
  can_cancel: boolean;
  cancellation_reason: string | null;
  next_transition_in_seconds: number | null;
  events: LiveOrderEventItem[];
  created_at: string;
  updated_at: string;
}

const FORWARD_STEPS = [
  { key: "PLACED", label: "Placed" },
  { key: "ACCEPTED", label: "Accepted" },
  { key: "PREPARING", label: "Preparing" },
  { key: "OUT_FOR_DELIVERY", label: "On the way" },
  { key: "DELIVERED", label: "Delivered" },
] as const;

export function LiveOrderTracker({
  orderId,
  initial,
  compact = false,
  onStatusChange,
}: {
  orderId: string;
  initial?: LiveOrderSnapshot | null;
  compact?: boolean;
  onStatusChange?: (snapshot: LiveOrderSnapshot) => void;
}) {
  const [order, setOrder] = useState<LiveOrderSnapshot | null>(initial ?? null);
  const [mode, setMode] = useState<"connecting" | "sse" | "polling" | "closed">("connecting");
  const seenEventIdsRef = useRef<Set<string>>(new Set());
  const onStatusChangeRef = useRef(onStatusChange);

  useEffect(() => {
    onStatusChangeRef.current = onStatusChange;
  }, [onStatusChange]);

  useEffect(() => {
    let active = true;
    let source: EventSource | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const applySnapshot = (data: LiveOrderSnapshot, eventId?: string) => {
      if (!active) return;
      if (eventId && seenEventIdsRef.current.has(eventId)) return;
      if (eventId) seenEventIdsRef.current.add(eventId);
      setOrder(data);
      onStatusChangeRef.current?.(data);
    };

    const startPollingFallback = () => {
      if (!active || pollTimer) return;
      setMode("polling");
      const pollOnce = async () => {
        try {
          const res = await fetch(`/api/v1/orders/${orderId}`, { cache: "no-store" });
          if (!res.ok) return;
          const json = (await res.json()) as LiveOrderSnapshot;
          const dedupId = `${json.order_id}:${json.status}:${json.events?.length ?? 0}`;
          applySnapshot(json, dedupId);
          if (json.status === "DELIVERED" || json.status === "CANCELLED") {
            if (pollTimer) {
              clearInterval(pollTimer);
              pollTimer = null;
            }
            setMode("closed");
          }
        } catch {
          // ignore transient poll failure
        }
      };
      void pollOnce();
      pollTimer = setInterval(() => void pollOnce(), 5000);
    };

    const connectSse = () => {
      if (!active) return;
      if (typeof window === "undefined" || typeof EventSource === "undefined") {
        startPollingFallback();
        return;
      }

      setMode("connecting");
      const es = new EventSource(`/api/v1/orders/${encodeURIComponent(orderId)}/stream`);
      source = es;

      es.addEventListener("open", () => {
        if (active) setMode("sse");
      });

      es.addEventListener("status", (evt) => {
        const msg = evt as MessageEvent<string>;
        try {
          const payload = JSON.parse(msg.data) as LiveOrderSnapshot & { event_id?: string };
          applySnapshot(payload, msg.lastEventId || payload.event_id);
        } catch {
          // ignore malformed frame
        }
      });

      es.addEventListener("reconnect", () => {
        es.close();
        if (active) {
          reconnectTimer = setTimeout(connectSse, 1500);
        }
      });

      es.addEventListener("done", () => {
        es.close();
        if (active) setMode("closed");
      });

      es.addEventListener("error", () => {
        es.close();
        if (!active) return;
        // Graceful polling fallback only if SSE is interrupted/unavailable
        startPollingFallback();
      });
    };

    connectSse();

    return () => {
      active = false;
      if (source) source.close();
      if (pollTimer) clearInterval(pollTimer);
      if (reconnectTimer) clearTimeout(reconnectTimer);
    };
  }, [orderId]);

  if (!order) {
    return (
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 text-xs text-[var(--muted)]">
        Connecting to live tracking stream for <span className="font-mono">{orderId}</span>…
      </div>
    );
  }

  const isCancelled = order.status === "CANCELLED";
  const currentIdx = FORWARD_STEPS.findIndex((s) => s.key === order.status);

  return (
    <div className="space-y-3" data-testid="live-order-tracker" data-order-status={order.status}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span
            className={`h-2 w-2 rounded-full ${
              isCancelled
                ? "bg-red-600"
                : order.status === "DELIVERED"
                  ? "bg-emerald-600"
                  : mode === "sse"
                    ? "animate-pulse bg-emerald-600"
                    : "bg-amber-500"
            }`}
            aria-hidden="true"
          />
          <span className="text-xs font-semibold text-[var(--fg)]">
            {mode === "sse"
              ? "Live SSE Connected"
              : mode === "polling"
                ? "Fallback Polling"
                : mode === "closed"
                  ? isCancelled
                    ? "Order Cancelled"
                    : "Completed"
                  : "Connecting…"}
          </span>
        </div>
        <span className="rounded-full bg-[var(--surface)] px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-[var(--muted)] ring-1 ring-[var(--border)]">
          Simulated lifecycle
        </span>
      </div>

      {/* Progress Timeline */}
      {isCancelled ? (
        <div className="rounded-xl border border-red-200 bg-[var(--danger-soft)] p-3 text-xs text-red-900">
          <p className="font-semibold">This order was cancelled.</p>
          {order.cancellation_reason && <p className="mt-0.5">{order.cancellation_reason}</p>}
        </div>
      ) : (
        <ol
          className={`grid gap-1.5 ${compact ? "grid-cols-5" : "grid-cols-1 sm:grid-cols-5"}`}
          aria-label="Order progress"
        >
          {FORWARD_STEPS.map((step, idx) => {
            const reached = currentIdx >= idx;
            const current = currentIdx === idx;
            return (
              <li
                key={step.key}
                className={`rounded-lg border px-2 py-1.5 text-center transition ${
                  current
                    ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                    : reached
                      ? "border-emerald-200 bg-[var(--emerald-soft)] text-[var(--emerald)]"
                      : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted)]"
                }`}
              >
                <p className={compact ? "text-[10px] font-semibold leading-tight" : "text-xs font-semibold"}>
                  {step.label}
                </p>
              </li>
            );
          })}
        </ol>
      )}

      {!compact && order.events && order.events.length > 0 && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--muted)]">
            Timeline
          </p>
          <ul className="mt-2 space-y-1.5 text-xs">
            {[...order.events].reverse().map((ev, i) => (
              <li key={`${ev.to_status}-${ev.created_at}-${i}`} className="flex items-start justify-between gap-2">
                <div>
                  <span className="font-semibold text-[var(--fg)]">{ev.to_status}</span>
                  {ev.note && <span className="text-[var(--muted)]"> — {ev.note}</span>}
                </div>
                <span className="shrink-0 text-[11px] text-[var(--muted)]">
                  {new Date(ev.created_at).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                    second: "2-digit",
                  })}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {order.next_transition_in_seconds !== null && order.next_transition_in_seconds > 0 && (
        <p className="text-[11px] text-[var(--muted)]">
          Next simulated milestone in ~{order.next_transition_in_seconds}s (updates automatically —
          no refresh needed).
        </p>
      )}
    </div>
  );
}
