"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

interface PreviewPayload {
  confirmation_id: string;
  expires_at: string;
  restaurant: { id: string; name: string; city: string; cuisine: string };
  items: Array<{
    dish_id: string;
    name: string;
    quantity: number;
    unit_price_inr: number;
    line_total_inr: number;
  }>;
  subtotal_inr: number;
  delivery_fee_paise: number;
  packaging_fee_paise: number;
  gst_paise: number;
  total_inr: number;
  delivery_address: string;
  eta_minutes: number;
  requires_second_confirmation: boolean;
  second_confirmation_reason: string | null;
  warnings: string[];
  safety_disclaimer: string;
}

export function CheckoutClient() {
  const router = useRouter();
  const [preview, setPreview] = useState<PreviewPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [step1Done, setStep1Done] = useState(false);
  const [expired, setExpired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [placedOrderId, setPlacedOrderId] = useState<string | null>(null);

  const generatePreview = useCallback(async () => {
    setLoading(true);
    setError(null);
    setExpired(false);
    setPreview(null);
    setStep1Done(false);
    try {
      const res = await fetch("/api/v1/orders/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const json = (await res.json()) as PreviewPayload & {
        error?: { code?: string; message?: string };
      };
      if (!res.ok) {
        setError(json.error?.message ?? "Unable to generate order preview.");
        setPreview(null);
        return;
      }
      setPreview(json);
    } catch {
      setError("Network error while validating your cart.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    fetch("/api/v1/orders/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    })
      .then(async (res) => {
        const json = (await res.json()) as PreviewPayload & {
          error?: { code?: string; message?: string };
        };
        if (!active) return;
        if (!res.ok) {
          setError(json.error?.message ?? "Unable to generate order preview.");
          setPreview(null);
          return;
        }
        setPreview(json);
      })
      .catch(() => {
        if (active) setError("Network error while validating your cart.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!preview) return;
    const msLeft = Math.max(0, new Date(preview.expires_at).getTime() - Date.now());
    const timer = setTimeout(() => setExpired(true), msLeft);
    return () => clearTimeout(timer);
  }, [preview]);

  async function placeFinalOrder() {
    if (!preview) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/v1/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmation_id: preview.confirmation_id }),
      });
      const json = (await res.json()) as {
        order_id?: string;
        error?: { code?: string; message?: string };
      };
      if (!res.ok) {
        if (json.error?.code === "CONFIRMATION_EXPIRED") setExpired(true);
        setError(json.error?.message ?? "Order placement was blocked by a safety check.");
        return;
      }
      if (json.order_id) {
        setPlacedOrderId(json.order_id);
        setTimeout(() => router.push(`/orders/${json.order_id}`), 900);
      }
    } catch {
      setError("Connection interrupted. Check your order history before retrying.");
    } finally {
      setBusy(false);
    }
  }

  async function handleStep1HighValue() {
    if (!preview) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/v1/orders/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmation_id: preview.confirmation_id, step: 1 }),
      });
      const json = (await res.json()) as { error?: { code?: string; message?: string } };
      if (!res.ok) {
        if (json.error?.code === "CONFIRMATION_EXPIRED") setExpired(true);
        setError(json.error?.message ?? "First approval failed.");
        return;
      }
      setStep1Done(true);
    } catch {
      setError("Connection interrupted. Check your order history before retrying.");
    } finally {
      setBusy(false);
    }
  }

  async function handleStep2HighValue() {
    if (!preview) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/v1/orders/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          confirmation_id: preview.confirmation_id,
          step: 2,
          acknowledge_high_value: true,
        }),
      });
      const json = (await res.json()) as { error?: { code?: string; message?: string } };
      if (!res.ok) {
        if (json.error?.code === "CONFIRMATION_EXPIRED") setExpired(true);
        setError(json.error?.message ?? "Second approval failed.");
        return;
      }
      await placeFinalOrder();
    } catch {
      setError("Connection interrupted. Check your order history before retrying.");
    } finally {
      setBusy(false);
    }
  }

  if (placedOrderId) {
    return (
      <main className="mx-auto max-w-2xl px-4 py-14 text-center">
        <div className="tg-card space-y-3 p-10">
          <span className="inline-flex rounded-full bg-[var(--emerald-soft)] px-3 py-1 text-xs font-semibold text-[var(--emerald)]">
            Order Placed
          </span>
          <h1 className="text-2xl font-bold text-[var(--fg)]">Order confirmed!</h1>
          <p className="font-mono text-sm text-[var(--muted)]">{placedOrderId}</p>
          <p className="text-sm text-[var(--muted)]">
            Redirecting you to live order tracking…
          </p>
          <Link
            href={`/orders/${placedOrderId}`}
            className="tg-btn-primary mt-4 inline-flex rounded-xl px-5 py-2.5 text-sm font-semibold"
          >
            Track Live →
          </Link>
        </div>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
      <Link href="/cart" className="text-xs font-medium text-[var(--muted)] hover:text-[var(--accent)]">
        ← Back to Cart
      </Link>
      <h1 className="mt-2 text-2xl font-bold tracking-tight text-[var(--fg)]">
        Review &amp; Confirm Order
      </h1>
      <p className="mt-1 text-sm text-[var(--muted)]">
        A single-use confirmation ID binds this exact cart, address, and safety snapshot.
      </p>

      {loading && (
        <div className="mt-6 h-64 animate-pulse rounded-2xl bg-[var(--surface)]" />
      )}

      {!loading && error && (
        <div
          role="alert"
          className="mt-6 space-y-3 rounded-2xl border border-red-200 bg-[var(--danger-soft)] p-5 text-sm text-red-900"
        >
          <p className="font-semibold">{error}</p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void generatePreview()}
              className="rounded-xl bg-red-700 px-4 py-2 text-xs font-semibold text-white"
            >
              Generate fresh preview
            </button>
            <Link
              href="/cart"
              className="rounded-xl border border-red-300 bg-white px-4 py-2 text-xs font-medium"
            >
              Edit cart
            </Link>
          </div>
        </div>
      )}

      {!loading && preview && (
        <div className="tg-card mt-6 space-y-5 p-6">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border)] pb-4">
            <div>
              <h2 className="text-lg font-bold text-[var(--fg)]">{preview.restaurant.name}</h2>
              <p className="text-xs text-[var(--muted)]">
                {preview.restaurant.cuisine} · {preview.restaurant.city}
              </p>
            </div>
            <span className="rounded-full bg-[var(--surface)] px-3 py-1 text-xs font-semibold text-[var(--fg)] ring-1 ring-[var(--border)]">
              ETA ~{preview.eta_minutes} min
            </span>
          </div>

          <div className="rounded-xl bg-[var(--surface)] p-4 text-sm">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-[var(--muted)]">
                  Deliver to
                </p>
                <p className="mt-1 font-medium text-[var(--fg)]">{preview.delivery_address}</p>
              </div>
              <Link href="/profile" className="text-xs font-semibold text-[var(--accent)] hover:underline">
                Change
              </Link>
            </div>
          </div>

          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-[var(--muted)]">
              Items
            </p>
            <ul className="mt-2 divide-y divide-[var(--border)] text-sm">
              {preview.items.map((item) => (
                <li key={item.dish_id} className="flex items-center justify-between py-2.5">
                  <span>
                    <span className="font-semibold">{item.quantity} ×</span> {item.name}{" "}
                    <span className="font-mono text-xs text-[var(--muted)]">({item.dish_id})</span>
                  </span>
                  <span className="font-semibold">₹{item.line_total_inr}</span>
                </li>
              ))}
            </ul>
          </div>

          <dl className="space-y-1.5 border-t border-[var(--border)] pt-4 text-sm">
            <div className="flex justify-between">
              <dt className="text-[var(--muted)]">Subtotal</dt>
              <dd>₹{preview.subtotal_inr}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-[var(--muted)]">Fees &amp; GST</dt>
              <dd>
                ₹{(preview.delivery_fee_paise + preview.packaging_fee_paise + preview.gst_paise) / 100}
              </dd>
            </div>
            <div className="flex justify-between pt-2 text-lg font-bold">
              <dt>Grand Total</dt>
              <dd>₹{preview.total_inr}</dd>
            </div>
          </dl>

          {expired && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950">
              <p className="font-semibold">This confirmation preview has expired.</p>
              <button
                type="button"
                onClick={() => void generatePreview()}
                className="mt-2 rounded-lg bg-amber-800 px-3 py-1.5 font-semibold text-white"
              >
                Refresh Preview
              </button>
            </div>
          )}

          {!expired && !preview.requires_second_confirmation && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void placeFinalOrder()}
              className="w-full rounded-xl bg-[var(--emerald)] py-3.5 text-sm font-semibold text-white transition hover:bg-emerald-800 disabled:opacity-60"
            >
              {busy ? "Placing order…" : `Confirm & Place Order · ₹${preview.total_inr}`}
            </button>
          )}

          {!expired && preview.requires_second_confirmation && (
            <div className="space-y-3 rounded-xl border border-amber-300 bg-amber-50 p-4">
              <p className="text-xs font-semibold text-amber-950">
                High-value safeguard (&gt; ₹2,000): complete two independent explicit approvals.
              </p>
              {!step1Done ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleStep1HighValue()}
                  className="w-full rounded-xl bg-amber-700 py-3 text-sm font-semibold text-white hover:bg-amber-800 disabled:opacity-60"
                >
                  {busy ? "Recording approval…" : `Approve High-Value Total (Step 1 of 2)`}
                </button>
              ) : (
                <div className="space-y-2">
                  <p className="text-xs font-medium text-emerald-900">
                    Step 1 recorded. Please double-check the total of ₹{preview.total_inr} before
                    final placement.
                  </p>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleStep2HighValue()}
                    className="w-full rounded-xl bg-red-700 py-3 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-60"
                  >
                    {busy ? "Placing order…" : `Final Confirm & Place Order (Step 2 of 2)`}
                  </button>
                </div>
              )}
            </div>
          )}

          <p className="text-[11px] text-[var(--muted)]">
            Confirmation ID expires at{" "}
            {new Date(preview.expires_at).toLocaleTimeString([], {
              hour: "2-digit",
              minute: "2-digit",
            })}
            . {preview.safety_disclaimer}
          </p>
        </div>
      )}
    </main>
  );
}
