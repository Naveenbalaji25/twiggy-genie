"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { DietBadge, SpiceIndicator } from "@/components/DietaryBadges";
import { getCuisineImage } from "@/lib/ui/food-images";

interface MenuDish {
  id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price_inr: number;
  prep_minutes: number;
  rating: number;
  is_safe_for_user: boolean;
  safety_reasons: string[];
  estimated_eta_minutes: number;
}

interface MenuResponse {
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    rating: number;
    open_hours: string;
    is_open: boolean;
    accepts_orders: boolean;
    is_overnight: boolean;
    distance_km: number;
    availability_reason: string;
    has_untrusted_content_warning: boolean;
  };
  effective_diet: string;
  tracked_allergens: string[];
  total_dishes: number;
  safe_dishes_count: number;
  dishes: MenuDish[];
  safety_disclaimer: string;
}

export function RestaurantMenuView({
  restaurantId,
  isAuthenticated,
}: {
  restaurantId: string;
  isAuthenticated: boolean;
}) {
  const router = useRouter();
  const [menu, setMenu] = useState<MenuResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [safeOnly, setSafeOnly] = useState(false);
  const [search, setSearch] = useState("");
  const [maxSpice, setMaxSpice] = useState<string>("");
  const [qtys, setQtys] = useState<Record<string, number>>({});
  const [addingId, setAddingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [cartCount, setCartCount] = useState<number>(0);
  const [cartTotalInr, setCartTotalInr] = useState<number>(0);

  useEffect(() => {
    let active = true;
    fetch(`/api/v1/restaurants/${encodeURIComponent(restaurantId)}/menu`, {
      cache: "no-store",
    })
      .then(async (res) => {
        const json = (await res.json()) as MenuResponse & { error?: { message?: string } };
        if (!active) return;
        if (!res.ok) {
          setError(json.error?.message ?? "Failed to load menu.");
          return;
        }
        setMenu(json);
      })
      .catch(() => {
        if (active) setError("Network error loading menu.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    if (isAuthenticated) {
      fetch("/api/v1/cart", { cache: "no-store" })
        .then((res) => (res.ok ? res.json() : null))
        .then((json: { item_count?: number; total_inr?: number } | null) => {
          if (!active || !json) return;
          setCartCount(Number(json.item_count ?? 0));
          setCartTotalInr(Number(json.total_inr ?? 0));
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [restaurantId, isAuthenticated]);

  async function addDish(dish: MenuDish) {
    if (!isAuthenticated) {
      router.push(`/login?next=${encodeURIComponent(`/restaurants/${restaurantId}`)}`);
      return;
    }
    const quantity = qtys[dish.id] ?? 1;
    setAddingId(dish.id);
    setNotice(null);
    try {
      const res = await fetch("/api/v1/cart/items", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dish_id: dish.id, quantity }),
      });
      const json = (await res.json()) as {
        item_count?: number;
        total_inr?: number;
        error?: { message?: string };
      };
      if (!res.ok) {
        setNotice({
          kind: "err",
          text: json.error?.message ?? "Unable to add this dish due to a safety rule.",
        });
        return;
      }
      setCartCount(Number(json.item_count ?? 0));
      setCartTotalInr(Number(json.total_inr ?? 0));
      setNotice({
        kind: "ok",
        text: `Added ${quantity} × ${dish.name} (${dish.id}). Cart total: ₹${json.total_inr}.`,
      });
    } catch {
      setNotice({ kind: "err", text: "Network error adding dish to cart." });
    } finally {
      setAddingId(null);
    }
  }

  if (loading) {
    return (
      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
        <div className="h-56 animate-pulse rounded-3xl bg-[var(--surface)]" />
        <div className="mt-6 grid gap-4 md:grid-cols-2">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-32 animate-pulse rounded-2xl bg-[var(--surface)]" />
          ))}
        </div>
      </main>
    );
  }

  if (error || !menu) {
    return (
      <main className="mx-auto max-w-3xl px-4 py-12 text-center">
        <h1 className="text-xl font-bold text-[var(--fg)]">Restaurant unavailable</h1>
        <p className="mt-2 text-sm text-[var(--muted)]">{error ?? "Not found."}</p>
        <Link
          href="/restaurants"
          className="tg-btn-primary mt-5 inline-flex rounded-xl px-5 py-2.5 text-sm font-semibold"
        >
          Back to restaurants
        </Link>
      </main>
    );
  }

  const r = menu.restaurant;
  const filteredDishes = menu.dishes.filter((d) => {
    if (safeOnly && !d.is_safe_for_user) return false;
    if (search.trim() && !d.name.toLowerCase().includes(search.trim().toLowerCase())) return false;
    if (maxSpice !== "" && d.spice_level > Number(maxSpice)) return false;
    return true;
  });

  return (
    <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
      <Link
        href="/restaurants"
        className="text-xs font-medium text-[var(--muted)] hover:text-[var(--accent)]"
      >
        ← Back to Explore Restaurants
      </Link>

      {/* Hero Header */}
      <section className="tg-card mt-4 overflow-hidden">
        <div className="grid md:grid-cols-12">
          <div className="bg-[var(--surface)] md:col-span-5">
            <Image
              src={getCuisineImage(r.cuisine)}
              alt={`${r.name} cuisine preview`}
              width={800}
              height={500}
              priority
              sizes="(max-width: 768px) 100vw, 40vw"
              className="h-56 w-full object-cover md:h-full"
            />
          </div>
          <div className="flex flex-col justify-between p-5 sm:p-6 md:col-span-7">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs font-semibold text-[var(--muted)]">{r.id}</span>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                    r.accepts_orders
                      ? "bg-[var(--emerald-soft)] text-[var(--emerald)]"
                      : "bg-stone-900 text-white"
                  }`}
                >
                  {r.accepts_orders ? "Open now" : "Closed"}
                </span>
                <span className="rounded-full bg-[var(--surface)] px-2.5 py-0.5 text-xs font-semibold text-[var(--fg)] ring-1 ring-[var(--border)]">
                  {r.rating.toFixed(1)} ★
                </span>
              </div>

              <h1 className="mt-2 text-2xl font-bold tracking-tight text-[var(--fg)] sm:text-3xl">
                {r.name}
              </h1>
              <p className="mt-1 text-sm text-[var(--muted)]">
                {r.cuisine} · {r.city} · Hours: {r.open_hours}
                {r.is_overnight ? " (overnight)" : ""} · {r.distance_km.toFixed(1)} km away
              </p>

              {r.has_untrusted_content_warning && (
                <p className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950">
                  Merchant description withheld by Twiggy Genie prompt-injection defense.
                </p>
              )}

              {!r.accepts_orders && (
                <p className="mt-3 rounded-xl border border-red-200 bg-[var(--danger-soft)] px-3 py-2 text-xs font-medium text-red-900">
                  This restaurant is currently closed and cannot accept orders.
                </p>
              )}
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] pt-3 text-xs">
              <span className="text-[var(--emerald)] font-medium">
                {menu.safe_dishes_count} of {menu.total_dishes} dishes match your diet ({menu.effective_diet})
                {menu.tracked_allergens.length > 0
                  ? ` & exclude ${menu.tracked_allergens.join(", ")}`
                  : ""}
              </span>
              <Link href="/chat" className="font-semibold text-[var(--accent)] hover:underline">
                Ask Genie about this menu →
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* Filters */}
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <input
          type="search"
          aria-label="Filter menu dishes"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search dishes…"
          className="min-w-[200px] flex-1 rounded-xl border border-[var(--border-strong)] bg-white px-3 py-2 text-sm focus:border-[var(--accent)] focus:outline-none"
        />
        <select
          aria-label="Maximum spice level"
          value={maxSpice}
          onChange={(e) => setMaxSpice(e.target.value)}
          className="rounded-xl border border-[var(--border-strong)] bg-white px-3 py-2 text-sm focus:border-[var(--accent)] focus:outline-none"
        >
          <option value="">Any spice</option>
          <option value="0">0/5 · No spice</option>
          <option value="1">≤ 1/5 · Mild</option>
          <option value="2">≤ 2/5 · Medium-mild</option>
          <option value="3">≤ 3/5 · Medium</option>
        </select>
        <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-[var(--border)] bg-white px-3 py-2 text-xs font-medium">
          <input
            type="checkbox"
            checked={safeOnly}
            onChange={(e) => setSafeOnly(e.target.checked)}
            className="accent-[var(--accent)]"
          />
          Compatible only
        </label>
      </div>

      {notice && (
        <div
          role={notice.kind === "err" ? "alert" : "status"}
          className={`mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-3 text-sm ${
            notice.kind === "ok"
              ? "border-emerald-200 bg-[var(--emerald-soft)] text-emerald-900"
              : "border-red-200 bg-[var(--danger-soft)] text-red-900"
          }`}
        >
          <span>{notice.text}</span>
          {notice.kind === "ok" && (
            <Link href="/cart" className="font-semibold underline">
              View cart →
            </Link>
          )}
        </div>
      )}

      {/* Dish List */}
      <section className="mt-6 grid gap-4 md:grid-cols-2" aria-label="Menu dishes">
        {filteredDishes.map((dish) => {
          const qty = qtys[dish.id] ?? 1;
          const canAdd = r.accepts_orders && dish.is_safe_for_user;
          return (
            <article
              key={dish.id}
              className={`flex flex-col justify-between rounded-2xl border p-4 transition ${
                dish.is_safe_for_user
                  ? "border-[var(--border)] bg-[var(--card)]"
                  : "border-stone-200 bg-[var(--surface)] opacity-85"
              }`}
            >
              <div>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <DietBadge vegType={dish.veg_type} jainFriendly={dish.jain_friendly} />
                      <span className="font-mono text-[11px] text-[var(--muted)]">{dish.id}</span>
                    </div>
                    <h2 className="mt-1.5 text-base font-bold text-[var(--fg)]">{dish.name}</h2>
                  </div>
                  <p className="shrink-0 text-base font-bold text-[var(--fg)]">₹{dish.price_inr}</p>
                </div>

                <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
                  <SpiceIndicator level={dish.spice_level} />
                  <span className="text-[11px] text-[var(--muted)]">
                    ~{dish.estimated_eta_minutes} min ETA
                  </span>
                  <span className="text-[11px] text-[var(--muted)]">
                    {dish.rating.toFixed(1)} ★
                  </span>
                </div>

                <div className="mt-2 flex flex-wrap gap-1.5">
                  {dish.allergens.length > 0 ? (
                    dish.allergens.map((a) => (
                      <span
                        key={a}
                        className="rounded-md bg-amber-50 px-2 py-0.5 text-[11px] font-medium capitalize text-amber-900 ring-1 ring-amber-200"
                      >
                        Contains {a.replace("_", " ")}
                      </span>
                    ))
                  ) : (
                    <span className="text-[11px] text-[var(--muted)]">
                      No tracked allergens listed
                    </span>
                  )}
                </div>

                {!dish.is_safe_for_user && dish.safety_reasons.length > 0 && (
                  <p className="mt-2 rounded-lg bg-[var(--danger-soft)] px-2.5 py-1.5 text-xs text-red-900">
                    Blocked: {dish.safety_reasons.join(" ")}
                  </p>
                )}
              </div>

              <div className="mt-4 flex items-center justify-between gap-3 border-t border-[var(--border)] pt-3">
                <div className="inline-flex items-center rounded-xl border border-[var(--border-strong)] bg-white">
                  <button
                    type="button"
                    aria-label={`Decrease quantity for ${dish.name}`}
                    disabled={!canAdd || qty <= 1}
                    onClick={() =>
                      setQtys((prev) => ({ ...prev, [dish.id]: Math.max(1, (prev[dish.id] ?? 1) - 1) }))
                    }
                    className="px-2.5 py-1 text-sm font-semibold disabled:opacity-40"
                  >
                    −
                  </button>
                  <span className="min-w-[24px] text-center text-xs font-bold">{qty}</span>
                  <button
                    type="button"
                    aria-label={`Increase quantity for ${dish.name}`}
                    disabled={!canAdd || qty >= 20}
                    onClick={() =>
                      setQtys((prev) => ({ ...prev, [dish.id]: Math.min(20, (prev[dish.id] ?? 1) + 1) }))
                    }
                    className="px-2.5 py-1 text-sm font-semibold disabled:opacity-40"
                  >
                    +
                  </button>
                </div>

                <button
                  type="button"
                  disabled={!canAdd || addingId === dish.id}
                  onClick={() => void addDish(dish)}
                  className={`rounded-xl px-4 py-2 text-xs font-semibold transition ${
                    canAdd
                      ? "tg-btn-primary"
                      : "cursor-not-allowed bg-stone-200 text-stone-500"
                  }`}
                >
                  {addingId === dish.id
                    ? "Adding…"
                    : !r.accepts_orders
                      ? "Closed"
                      : !dish.is_safe_for_user
                        ? "Restricted"
                        : isAuthenticated
                          ? "Add to cart"
                          : "Sign in to order"}
                </button>
              </div>
            </article>
          );
        })}
      </section>

      <p className="mt-6 text-xs text-[var(--muted)]">{menu.safety_disclaimer}</p>

      {/* Sticky Cart Bar */}
      {isAuthenticated && cartCount > 0 && (
        <div className="sticky bottom-4 mt-6 flex items-center justify-between gap-4 rounded-2xl bg-[var(--fg)] px-5 py-3.5 text-white shadow-lg">
          <div className="text-sm">
            <span className="font-bold">{cartCount} item(s)</span>
            <span className="mx-2 opacity-60">·</span>
            <span className="font-semibold">₹{cartTotalInr}</span>
          </div>
          <Link
            href="/cart"
            className="rounded-xl bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-white hover:bg-[var(--accent-hover)]"
          >
            View Cart →
          </Link>
        </div>
      )}
    </main>
  );
}
