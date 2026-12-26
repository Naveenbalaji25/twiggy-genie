"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { DietBadge, SpiceIndicator } from "@/components/DietaryBadges";

interface CartItem {
  dish_id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  quantity: number;
  unit_price_inr: number;
  line_total_inr: number;
}

interface CartPayload {
  cart_id: string;
  restaurant: { id: string; name: string; cuisine: string; city: string } | null;
  items: CartItem[];
  item_count: number;
  subtotal_inr: number;
  delivery_fee_paise: number;
  packaging_fee_paise: number;
  gst_paise: number;
  total_inr: number;
  eta_minutes: number | null;
  distance_km: number | null;
  requires_second_confirmation: boolean;
  default_budget_inr: number | null;
  within_default_budget: boolean | null;
  safety_disclaimer: string;
}

interface SafeMenuOption {
  id: string;
  name: string;
  spice_level: number;
  price_inr: number;
  is_safe_for_user: boolean;
}

export function CartViewClient() {
  const [cart, setCart] = useState<CartPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [replacingDish, setReplacingDish] = useState<CartItem | null>(null);
  const [replaceOptions, setReplaceOptions] = useState<SafeMenuOption[]>([]);

  useEffect(() => {
    let active = true;
    fetch("/api/v1/cart", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: CartPayload | null) => {
        if (!active) return;
        if (data) setCart(data);
        setLoading(false);
      })
      .catch(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  async function updateQty(dishId: string, quantity: number) {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/v1/cart/items/${encodeURIComponent(dishId)}`, {
        method: quantity === 0 ? "DELETE" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: quantity === 0 ? undefined : JSON.stringify({ quantity }),
      });
      const json = (await res.json()) as CartPayload & { error?: { message?: string } };
      if (!res.ok) {
        setNotice({ kind: "err", text: json.error?.message ?? "Unable to update item." });
        return;
      }
      setCart(json);
    } finally {
      setBusy(false);
    }
  }

  async function clearCart() {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch("/api/v1/cart", { method: "DELETE" });
      if (res.ok) {
        setCart((await res.json()) as CartPayload);
        setConfirmClear(false);
        setNotice({ kind: "ok", text: "Cart cleared." });
      }
    } finally {
      setBusy(false);
    }
  }

  async function openReplace(item: CartItem) {
    if (!cart?.restaurant) return;
    setReplacingDish(item);
    setReplaceOptions([]);
    const res = await fetch(
      `/api/v1/restaurants/${encodeURIComponent(cart.restaurant.id)}/menu?safe_only=true`,
      { cache: "no-store" }
    );
    if (res.ok) {
      const json = (await res.json()) as { dishes?: SafeMenuOption[] };
      const filtered = (json.dishes ?? []).filter(
        (d) => d.id !== item.dish_id && d.is_safe_for_user
      );
      setReplaceOptions(filtered);
    }
  }

  async function confirmReplace(newDishId: string) {
    if (!replacingDish) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch("/api/v1/cart/replace", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          old_dish_id: replacingDish.dish_id,
          new_dish_id: newDishId,
          quantity: replacingDish.quantity,
        }),
      });
      const json = (await res.json()) as CartPayload & { error?: { message?: string } };
      if (!res.ok) {
        setNotice({ kind: "err", text: json.error?.message ?? "Replacement rejected." });
        return;
      }
      setCart(json);
      setReplacingDish(null);
      setNotice({ kind: "ok", text: `Dish replaced cleanly (quantity preserved).` });
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return (
      <main className="mx-auto max-w-5xl px-4 py-10">
        <div className="h-64 animate-pulse rounded-2xl bg-[var(--surface)]" />
      </main>
    );
  }

  if (!cart || cart.items.length === 0) {
    return (
      <main className="mx-auto max-w-3xl px-4 py-14 text-center">
        <div className="tg-card p-10">
          <h1 className="text-2xl font-bold text-[var(--fg)]">Your cart is empty</h1>
          <p className="mt-2 text-sm text-[var(--muted)]">
            Browse safe menus or ask Genie to put together a meal within your rules.
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            <Link href="/chat" className="tg-btn-primary rounded-xl px-5 py-2.5 text-sm font-semibold">
              Ask Genie
            </Link>
            <Link
              href="/restaurants"
              className="tg-btn-secondary rounded-xl px-5 py-2.5 text-sm font-semibold"
            >
              Explore Restaurants
            </Link>
          </div>
        </div>
      </main>
    );
  }

  const budgetPct =
    cart.default_budget_inr && cart.default_budget_inr > 0
      ? Math.min(100, Math.round((cart.total_inr / cart.default_budget_inr) * 100))
      : null;

  return (
    <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-[var(--accent)]">
            Shopping Cart
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-[var(--fg)]">
            {cart.restaurant?.name ?? "Your Order"}
          </h1>
          <p className="text-xs text-[var(--muted)]">
            {cart.restaurant?.cuisine} · {cart.restaurant?.city}
            {cart.eta_minutes !== null ? ` · ~${cart.eta_minutes} min ETA` : ""}
          </p>
        </div>
        {cart.restaurant && (
          <Link
            href={`/restaurants/${cart.restaurant.id}`}
            className="text-sm font-semibold text-[var(--accent)] hover:underline"
          >
            + Add more dishes
          </Link>
        )}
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

      <div className="mt-6 grid gap-6 lg:grid-cols-12">
        {/* Items */}
        <section className="space-y-3 lg:col-span-7" aria-label="Cart items">
          {cart.items.map((item) => (
            <div key={item.dish_id} className="tg-card p-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <DietBadge vegType={item.veg_type} jainFriendly={item.jain_friendly} />
                    <span className="font-mono text-[11px] text-[var(--muted)]">
                      {item.dish_id}
                    </span>
                  </div>
                  <h2 className="mt-1 text-base font-bold text-[var(--fg)]">{item.name}</h2>
                  <SpiceIndicator level={item.spice_level} />
                </div>
                <p className="text-base font-bold text-[var(--fg)]">₹{item.line_total_inr}</p>
              </div>

              <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] pt-3">
                <div className="inline-flex items-center rounded-xl border border-[var(--border-strong)] bg-white">
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={`Decrease quantity for ${item.name}`}
                    onClick={() => void updateQty(item.dish_id, Math.max(0, item.quantity - 1))}
                    className="px-3 py-1 text-sm font-semibold disabled:opacity-40"
                  >
                    −
                  </button>
                  <span className="min-w-[26px] text-center text-xs font-bold">{item.quantity}</span>
                  <button
                    type="button"
                    disabled={busy || item.quantity >= 50}
                    aria-label={`Increase quantity for ${item.name}`}
                    onClick={() => void updateQty(item.dish_id, item.quantity + 1)}
                    className="px-3 py-1 text-sm font-semibold disabled:opacity-40"
                  >
                    +
                  </button>
                </div>

                <div className="flex items-center gap-3 text-xs">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void openReplace(item)}
                    className="font-semibold text-[var(--accent)] hover:underline"
                  >
                    Replace
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void updateQty(item.dish_id, 0)}
                    className="font-medium text-red-700 hover:underline"
                  >
                    Remove
                  </button>
                </div>
              </div>
            </div>
          ))}

          {/* Clear Cart Confirmation */}
          <div className="pt-1">
            {!confirmClear ? (
              <button
                type="button"
                onClick={() => setConfirmClear(true)}
                className="text-xs font-medium text-[var(--muted)] underline hover:text-red-700"
              >
                Clear entire cart
              </button>
            ) : (
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-red-200 bg-[var(--danger-soft)] p-3 text-xs text-red-900">
                <span className="font-medium">Remove all items from your cart?</span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void clearCart()}
                  className="rounded-lg bg-red-700 px-3 py-1.5 font-semibold text-white"
                >
                  Confirm clear
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClear(false)}
                  className="rounded-lg border border-red-300 bg-white px-3 py-1.5 font-medium"
                >
                  Keep items
                </button>
              </div>
            )}
          </div>
        </section>

        {/* Summary */}
        <aside className="lg:col-span-5">
          <div className="tg-card sticky top-20 space-y-4 p-5">
            <h2 className="text-base font-bold text-[var(--fg)]">Bill Summary</h2>

            <dl className="space-y-2 text-sm">
              <div className="flex justify-between">
                <dt className="text-[var(--muted)]">Subtotal ({cart.item_count} items)</dt>
                <dd className="font-medium">₹{cart.subtotal_inr}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-[var(--muted)]">Delivery fee</dt>
                <dd className="font-medium">₹{cart.delivery_fee_paise / 100}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-[var(--muted)]">Packaging &amp; GST</dt>
                <dd className="font-medium">
                  ₹{(cart.packaging_fee_paise + cart.gst_paise) / 100}
                </dd>
              </div>
              <div className="flex justify-between border-t border-[var(--border)] pt-2.5 text-base font-bold">
                <dt>Grand Total</dt>
                <dd>₹{cart.total_inr}</dd>
              </div>
            </dl>

            {/* Budget Indicator */}
            {cart.default_budget_inr !== null && budgetPct !== null && (
              <div className="rounded-xl bg-[var(--surface)] p-3 text-xs">
                <div className="flex justify-between font-medium">
                  <span>Saved budget: ₹{cart.default_budget_inr}</span>
                  <span
                    className={
                      cart.within_default_budget ? "text-[var(--emerald)]" : "text-red-700"
                    }
                  >
                    {cart.within_default_budget ? "Within budget" : "Over budget"}
                  </span>
                </div>
                <div className="mt-2 h-2 overflow-hidden rounded-full bg-stone-200">
                  <div
                    className={`h-full rounded-full ${
                      cart.within_default_budget ? "bg-[var(--emerald)]" : "bg-red-600"
                    }`}
                    style={{ width: `${budgetPct}%` }}
                  />
                </div>
              </div>
            )}

            {cart.requires_second_confirmation && (
              <p className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs font-medium text-amber-950">
                High-value order (strictly above ₹2,000): checkout requires two separate explicit
                confirmations.
              </p>
            )}

            <Link
              href="/checkout"
              className="tg-btn-primary block w-full rounded-xl py-3 text-center text-sm font-semibold"
            >
              Proceed to Order Preview →
            </Link>

            <p className="text-[11px] leading-relaxed text-[var(--muted)]">
              {cart.safety_disclaimer}
            </p>
          </div>
        </aside>
      </div>

      {/* Replace Picker Panel */}
      {replacingDish && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Replace ${replacingDish.name}`}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
        >
          <div className="max-h-[80vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-[var(--card)] p-5 shadow-xl">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-base font-bold">Replace {replacingDish.name}</h2>
                <p className="text-xs text-[var(--muted)]">
                  Safe options from {cart.restaurant?.name} · quantity {replacingDish.quantity}{" "}
                  preserved
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReplacingDish(null)}
                className="rounded-lg border border-[var(--border)] px-2.5 py-1 text-xs"
              >
                Close
              </button>
            </div>
            <div className="mt-4 space-y-2">
              {replaceOptions.length === 0 ? (
                <p className="text-xs text-[var(--muted)]">Loading safe options…</p>
              ) : (
                replaceOptions.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={busy}
                    onClick={() => void confirmReplace(opt.id)}
                    className="flex w-full items-center justify-between rounded-xl border border-[var(--border)] px-3.5 py-2.5 text-left text-xs hover:border-[var(--accent)] hover:bg-[var(--accent-soft)]"
                  >
                    <div>
                      <p className="font-semibold text-[var(--fg)]">
                        {opt.name} <span className="font-mono text-[var(--muted)]">({opt.id})</span>
                      </p>
                      <p className="text-[var(--muted)]">Spice {opt.spice_level}/5</p>
                    </div>
                    <span className="font-bold text-[var(--fg)]">₹{opt.price_inr}</span>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
