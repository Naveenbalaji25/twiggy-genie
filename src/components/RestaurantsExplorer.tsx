"use client";

import { useCallback, useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { CITIES, DIET_VALUES } from "@/types/database";
import { CUISINE_CATEGORIES, getCuisineImage } from "@/lib/ui/food-images";

interface RestaurantCard {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  rating: number;
  is_open: boolean;
  accepts_orders: boolean;
  estimated_eta_minutes: number | null;
  distance_km: number;
  min_safe_dish_price_inr: number | null;
  matching_safe_dish_count: number;
  open_hours: string;
  is_overnight: boolean;
  has_untrusted_content_warning: boolean;
}

export function RestaurantsExplorer({
  defaultCity,
  defaultDiet,
  isAuthenticated,
}: {
  defaultCity: string;
  defaultDiet: string;
  isAuthenticated: boolean;
}) {
  const searchParams = useSearchParams();
  const initialCuisine = searchParams.get("cuisine") ?? "";
  const initialQuery = searchParams.get("query") ?? "";

  const [city, setCity] = useState(defaultCity);
  const [query, setQuery] = useState(initialQuery);
  const [cuisine, setCuisine] = useState(initialCuisine);
  const [diet, setDiet] = useState(isAuthenticated ? defaultDiet : "");
  const [maxPrice, setMaxPrice] = useState("");
  const [openOnly, setOpenOnly] = useState(true);
  const [sort, setSort] = useState<"rating" | "eta" | "price" | "name">("rating");

  const [restaurants, setRestaurants] = useState<RestaurantCard[]>([]);
  const [total, setTotal] = useState(0);
  const [emptyReason, setEmptyReason] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadRestaurants = useCallback(async (signal: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set("city", city);
      params.set("open_only", openOnly ? "true" : "false");
      params.set("sort", sort);
      params.set("page_size", "30");
      if (query.trim()) params.set("query", query.trim());
      if (cuisine) params.set("cuisine", cuisine);
      if (diet) params.set("diet", diet);
      if (maxPrice.trim() && Number(maxPrice) > 0) params.set("max_price", maxPrice.trim());

      const res = await fetch(`/api/v1/restaurants?${params.toString()}`, {
        cache: "no-store", signal,
      });
      const json = (await res.json()) as {
        restaurants?: RestaurantCard[];
        total?: number;
        empty_reason?: string | null;
        warnings?: string[];
        error?: { message?: string };
      };
      if (signal.aborted) return;
      if (!res.ok) {
        setError(json.error?.message ?? "Failed to load restaurants.");
        setRestaurants([]);
        return;
      }
      setRestaurants(json.restaurants ?? []);
      setTotal(Number(json.total ?? 0));
      setEmptyReason(json.empty_reason ?? null);
      setWarnings(json.warnings ?? []);
    } catch {
      if (!signal.aborted) setError("Network error loading restaurants.");
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, [city, query, cuisine, diet, maxPrice, openOnly, sort]);

  useEffect(() => {
    const controller = new AbortController();
    const t = setTimeout(() => {
      void loadRestaurants(controller.signal);
    }, 180);
    return () => { clearTimeout(t); controller.abort(); };
  }, [loadRestaurants]);

  return (
    <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-[var(--accent)]">
            Discovery
          </p>
          <h1 className="mt-1 text-3xl font-bold tracking-tight text-[var(--fg)]">
            Explore Restaurants
          </h1>
          <p className="mt-1 text-sm text-[var(--muted)]">
            {isAuthenticated
              ? "Filtered safely against your saved diet and allergen profile."
              : "Browsing as guest. Sign in to apply your saved allergies and default budget."}
          </p>
        </div>
        <Link
          href="/chat"
          className="tg-btn-primary rounded-xl px-4 py-2.5 text-sm font-semibold"
        >
          Ask Genie instead
        </Link>
      </div>

      {/* Filters Panel */}
      <section className="tg-card mt-6 space-y-4 p-4 sm:p-5" aria-label="Search filters">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6">
          <div className="lg:col-span-2">
            <label htmlFor="rest-query" className="block text-xs font-medium text-[var(--muted)]">
              Search restaurant or dish
            </label>
            <input
              id="rest-query"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Dosa, paneer, biryani…"
              className="mt-1 w-full rounded-xl border border-[var(--border-strong)] bg-white px-3 py-2 text-sm focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="rest-city" className="block text-xs font-medium text-[var(--muted)]">
              City
            </label>
            <select
              id="rest-city"
              value={city}
              onChange={(e) => setCity(e.target.value)}
              className="mt-1 w-full rounded-xl border border-[var(--border-strong)] bg-white px-3 py-2 text-sm focus:border-[var(--accent)] focus:outline-none"
            >
              {CITIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="rest-diet" className="block text-xs font-medium text-[var(--muted)]">
              Diet
            </label>
            <select
              id="rest-diet"
              value={diet}
              onChange={(e) => setDiet(e.target.value)}
              className="mt-1 w-full rounded-xl border border-[var(--border-strong)] bg-white px-3 py-2 text-sm capitalize focus:border-[var(--accent)] focus:outline-none"
            >
              <option value="">Default</option>
              {DIET_VALUES.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="rest-budget" className="block text-xs font-medium text-[var(--muted)]">
              Max dish price (₹)
            </label>
            <input
              id="rest-budget"
              type="number"
              min="1"
              placeholder="Any"
              value={maxPrice}
              onChange={(e) => setMaxPrice(e.target.value)}
              className="mt-1 w-full rounded-xl border border-[var(--border-strong)] bg-white px-3 py-2 text-sm focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="rest-sort" className="block text-xs font-medium text-[var(--muted)]">
              Sort by
            </label>
            <select
              id="rest-sort"
              value={sort}
              onChange={(e) => setSort(e.target.value as "rating" | "eta" | "price" | "name")}
              className="mt-1 w-full rounded-xl border border-[var(--border-strong)] bg-white px-3 py-2 text-sm focus:border-[var(--accent)] focus:outline-none"
            >
              <option value="rating">Top rated</option>
              <option value="eta">Fastest ETA</option>
              <option value="price">Lowest price</option>
              <option value="name">Name (A–Z)</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Cuisine categories">
            {CUISINE_CATEGORIES.map((cat) => {
              const active = cuisine === cat.value;
              return (
                <button
                  key={cat.label}
                  type="button"
                  onClick={() => setCuisine(cat.value)}
                  className={`rounded-full px-3 py-1.5 text-xs font-medium transition ${
                    active
                      ? "bg-[var(--accent)] text-white"
                      : "bg-[var(--surface)] text-[var(--fg)] ring-1 ring-[var(--border)] hover:ring-[var(--accent)]"
                  }`}
                >
                  {cat.label}
                </button>
              );
            })}
          </div>

          <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-[var(--fg)]">
            <input
              type="checkbox"
              checked={openOnly}
              onChange={(e) => setOpenOnly(e.target.checked)}
              className="h-4 w-4 accent-[var(--accent)]"
            />
            Open now only
          </label>
        </div>
      </section>

      {warnings.length > 0 && (
        <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-950">
          {warnings.map((w, idx) => (
            <p key={idx}>{w}</p>
          ))}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="mt-6 rounded-xl border border-red-200 bg-[var(--danger-soft)] p-4 text-sm text-red-800"
        >
          {error}
        </div>
      )}

      <div className="mt-6 flex items-center justify-between text-xs text-[var(--muted)]">
        <span>{loading ? "Searching menus…" : `${total} restaurant(s) in ${city}`}</span>
      </div>

      {/* Results Grid */}
      {loading ? (
        <div className="mt-4 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {[1, 2, 3, 4, 5, 6].map((i) => (
            <div
              key={i}
              className="h-72 animate-pulse rounded-2xl border border-[var(--border)] bg-[var(--surface)]"
            />
          ))}
        </div>
      ) : restaurants.length === 0 ? (
        <div className="tg-card mt-6 p-10 text-center">
          <h2 className="text-lg font-bold text-[var(--fg)]">No matching restaurants found</h2>
          <p className="mt-1 text-sm text-[var(--muted)]">
            {emptyReason === "ALL_FILTERED_BY_SAFETY_OR_BUDGET"
              ? "Restaurants exist here, but none have dishes passing your current safety and budget filters."
              : "Try clearing a filter, raising your max price, or asking Genie for alternatives."}
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-3">
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setCuisine("");
                setMaxPrice("");
                setOpenOnly(true);
              }}
              className="tg-btn-secondary rounded-xl px-4 py-2 text-sm font-medium"
            >
              Reset filters
            </button>
            <Link
              href="/chat"
              className="tg-btn-primary rounded-xl px-4 py-2 text-sm font-semibold"
            >
              Ask Genie
            </Link>
          </div>
        </div>
      ) : (
        <div className="mt-4 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {restaurants.map((r) => (
            <Link
              key={r.id}
              href={`/restaurants/${r.id}`}
              className="group flex flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--card)] shadow-sm transition hover:-translate-y-0.5 hover:border-[var(--accent)]"
            >
              <div className="relative overflow-hidden bg-[var(--surface)]">
                <Image
                  src={getCuisineImage(r.cuisine)}
                  alt={`${r.name} — ${r.cuisine}`}
                  width={640}
                  height={400}
                  sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw"
                  className="aspect-[16/10] w-full object-cover transition duration-300 group-hover:scale-[1.03]"
                />
                <div className="absolute left-3 top-3 flex gap-1.5">
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold shadow-sm ${
                      r.accepts_orders
                        ? "bg-white/95 text-emerald-800"
                        : "bg-stone-900/85 text-white"
                    }`}
                  >
                    {r.accepts_orders ? "Open" : "Closed"}
                  </span>
                  {r.is_overnight && (
                    <span className="rounded-full bg-white/95 px-2.5 py-0.5 text-[11px] font-medium text-[var(--fg)] shadow-sm">
                      Late night
                    </span>
                  )}
                </div>
                <span className="absolute bottom-3 right-3 rounded-lg bg-white/95 px-2 py-0.5 text-xs font-bold text-[var(--fg)] shadow-sm">
                  {r.rating.toFixed(1)} ★
                </span>
              </div>

              <div className="flex flex-1 flex-col p-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h2 className="text-base font-bold text-[var(--fg)] group-hover:text-[var(--accent)]">
                      {r.name}
                    </h2>
                    <p className="text-xs text-[var(--muted)]">
                      {r.cuisine} · {r.city} · <span className="font-mono">{r.id}</span>
                    </p>
                  </div>
                </div>

                <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-3 text-xs text-[var(--muted)]">
                  <span>
                    {r.estimated_eta_minutes !== null ? `${r.estimated_eta_minutes} min` : "—"} ·{" "}
                    {r.distance_km.toFixed(1)} km
                  </span>
                  <span className="font-semibold text-[var(--fg)]">
                    {r.min_safe_dish_price_inr !== null
                      ? `From ₹${r.min_safe_dish_price_inr}`
                      : "—"}
                  </span>
                </div>

                <div className="mt-2 flex items-center justify-between text-[11px]">
                  <span className="font-medium text-[var(--emerald)]">
                    {r.matching_safe_dish_count} compatible dish(es)
                  </span>
                  <span className="text-[var(--muted)]">{r.open_hours}</span>
                </div>
              </div>
            </Link>
          ))}
        </div>
      )}
    </main>
  );
}
