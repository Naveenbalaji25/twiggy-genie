"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { LiveOrderTracker, type LiveOrderSnapshot } from "@/components/LiveOrderTracker";

export interface OrderDetailData extends LiveOrderSnapshot {
  subtotal_inr: number;
  delivery_fee_paise: number;
  packaging_fee_paise: number;
  gst_paise: number;
  items: Array<{
    dish_id: string;
    dish_name_snapshot: string;
    quantity: number;
    unit_price_paise: number;
    line_total_paise: number;
  }>;
}

export function OrderDetailClient({ initial }: { initial: OrderDetailData }) {
  const router = useRouter();
  const [order, setOrder] = useState<OrderDetailData>(initial);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  async function handleCancel() {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/v1/orders/${encodeURIComponent(order.order_id)}/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Cancelled by user from order tracking page." }),
      });
      const json = (await res.json()) as OrderDetailData & { error?: { message?: string } };
      if (!res.ok) {
        setNotice({ kind: "err", text: json.error?.message ?? "Unable to cancel order." });
        return;
      }
      setOrder(json);
      setConfirmCancel(false);
      setNotice({ kind: "ok", text: "Order cancelled. Learned preferences have been updated." });
    } finally {
      setBusy(false);
    }
  }

  async function handleSafeReorder() {
    setBusy(true);
    setNotice(null);
    try {
      // Clear cart first? Only add items via real safety-checked endpoint
      const failed: string[] = [];
      let added = 0;
      for (const item of order.items) {
        const res = await fetch("/api/v1/cart/items", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ dish_id: item.dish_id, quantity: item.quantity }),
        });
        if (res.ok) {
          added += 1;
        } else {
          const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
          failed.push(`${item.dish_name_snapshot}: ${json.error?.message ?? "blocked"}`);
        }
      }

      if (added === 0) {
        setNotice({
          kind: "err",
          text: `Could not reorder safely: ${failed.join("; ")}`,
        });
        return;
      }

      if (failed.length > 0) {
        setNotice({
          kind: "err",
          text: `Added ${added} safe item(s), skipped ${failed.length}: ${failed.join("; ")}. Redirecting to cart to review before preview.`,
        });
        setTimeout(() => router.push("/cart"), 1600);
        return;
      }

      router.push("/checkout");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
      <Link href="/orders" className="text-xs font-medium text-[var(--muted)] hover:text-[var(--accent)]">
        ← Back to Order History
      </Link>

      <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="font-mono text-xs font-semibold text-[var(--muted)]">{order.order_id}</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-[var(--fg)]">
            {order.restaurant_name ?? order.restaurant_id}
          </h1>
          <p className="text-xs text-[var(--muted)]">
            Placed{" "}
            {new Date(order.created_at).toLocaleString([], {
              dateStyle: "medium",
              timeStyle: "short",
            })}{" "}
            · Deliver to {order.delivery_address}
          </p>
        </div>

        <span
          className={`rounded-full px-3.5 py-1 text-xs font-bold uppercase tracking-wide ${
            order.status === "CANCELLED"
              ? "bg-[var(--danger-soft)] text-red-800"
              : order.status === "DELIVERED"
                ? "bg-[var(--emerald-soft)] text-[var(--emerald)]"
                : "bg-[var(--accent-soft)] text-[var(--accent)]"
          }`}
        >
          {order.status.replaceAll("_", " ")}
        </span>
      </div>

      {notice && (
        <div
          role={notice.kind === "err" ? "alert" : "status"}
          className={`mt-4 rounded-xl border px-4 py-3 text-sm ${
            notice.kind === "ok"
              ? "border-emerald-200 bg-[var(--emerald-soft)] text-emerald-900"
              : "border-red-200 bg-[var(--danger-soft)] text-red-900"
          }`}
        >
          {notice.text}
        </div>
      )}

      {/* Live SSE Tracker */}
      <section className="tg-card mt-6 p-5 sm:p-6">
        <LiveOrderTracker
          orderId={order.order_id}
          initial={order}
          onStatusChange={(snap) =>
            setOrder((prev) => ({
              ...prev,
              ...snap,
            }))
          }
        />
      </section>

      {/* Items & Pricing */}
      <section className="tg-card mt-5 p-5 sm:p-6">
        <h2 className="text-base font-bold text-[var(--fg)]">Order Summary</h2>
        <ul className="mt-3 divide-y divide-[var(--border)] text-sm">
          {order.items.map((item) => (
            <li key={item.dish_id} className="flex items-center justify-between py-2.5">
              <span>
                <span className="font-semibold">{item.quantity} ×</span> {item.dish_name_snapshot}{" "}
                <span className="font-mono text-xs text-[var(--muted)]">({item.dish_id})</span>
              </span>
              <span className="font-semibold">₹{item.line_total_paise / 100}</span>
            </li>
          ))}
        </ul>

        <dl className="mt-3 space-y-1.5 border-t border-[var(--border)] pt-3 text-sm">
          <div className="flex justify-between">
            <dt className="text-[var(--muted)]">Subtotal</dt>
            <dd>₹{order.subtotal_inr}</dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-[var(--muted)]">Fees &amp; GST</dt>
            <dd>₹{(order.delivery_fee_paise + order.packaging_fee_paise + order.gst_paise) / 100}</dd>
          </div>
          <div className="flex justify-between pt-2 text-base font-bold">
            <dt>Total Paid</dt>
            <dd>₹{order.total_inr}</dd>
          </div>
        </dl>

        <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-[var(--border)] pt-4">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleSafeReorder()}
            className="tg-btn-primary rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-60"
          >
            Reorder (fresh preview required)
          </button>

          {order.can_cancel &&
            (confirmCancel ? (
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-red-200 bg-[var(--danger-soft)] px-3 py-1.5 text-xs">
                <span className="font-medium text-red-900">Cancel this order?</span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleCancel()}
                  className="rounded-lg bg-red-700 px-3 py-1 font-semibold text-white"
                >
                  Confirm cancel
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmCancel(false)}
                  className="rounded-lg border border-red-300 bg-white px-2.5 py-1"
                >
                  Keep
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmCancel(true)}
                className="rounded-xl border border-red-300 bg-white px-4 py-2 text-xs font-semibold text-red-700 hover:bg-[var(--danger-soft)]"
              >
                Cancel order
              </button>
            ))}

          <Link
            href="/chat"
            className="tg-btn-secondary rounded-xl px-4 py-2 text-xs font-medium"
          >
            Ask Genie about this order
          </Link>
        </div>
      </section>
    </main>
  );
}
