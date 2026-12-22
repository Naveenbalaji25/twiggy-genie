"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ALLERGEN_VALUES, CITIES, DIET_VALUES, type SupportedCity } from "@/types/database";
import { CITY_DEFAULTS } from "@/lib/domain/cities";

export interface ProfileFormData {
  email: string;
  full_name: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: string;
  allergens: string[];
  default_budget_inr: number | null;
}

export function ProfileForm({ initial }: { initial: ProfileFormData }) {
  const router = useRouter();
  const [fullName, setFullName] = useState(initial.full_name);
  const [city, setCity] = useState(initial.city);
  const [address, setAddress] = useState(initial.address);
  const [lat, setLat] = useState(String(initial.lat));
  const [lng, setLng] = useState(String(initial.lng));
  const [diet, setDiet] = useState(initial.diet);
  const [allergens, setAllergens] = useState<string[]>(initial.allergens);
  const [budget, setBudget] = useState(
    initial.default_budget_inr !== null ? String(initial.default_budget_inr) : ""
  );
  const [saving, setSaving] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [status, setStatus] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  function handleCityChange(nextCity: string) {
    setCity(nextCity);
    if (nextCity in CITY_DEFAULTS) {
      const defaults = CITY_DEFAULTS[nextCity as SupportedCity];
      setLat(String(defaults.lat));
      setLng(String(defaults.lng));
      if (!address.trim()) {
        setAddress(defaults.defaultAddress);
      }
    }
  }

  function toggleAllergen(tag: string) {
    setAllergens((prev) =>
      prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag]
    );
  }

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setStatus(null);

    try {
      const parsedBudget = budget.trim() === "" ? null : Number(budget);
      const res = await fetch("/api/v1/profile", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          full_name: fullName,
          city,
          address,
          lat: Number(lat),
          lng: Number(lng),
          diet,
          allergens,
          default_budget_inr: parsedBudget,
        }),
      });

      const data = (await res.json()) as { error?: { message?: string } };
      if (!res.ok) {
        setStatus({ kind: "err", text: data.error?.message ?? "Failed to save profile." });
        return;
      }

      setStatus({ kind: "ok", text: "Profile and safety preferences saved." });
      router.refresh();
    } catch {
      setStatus({ kind: "err", text: "Network error while saving profile." });
    } finally {
      setSaving(false);
    }
  }

  async function handleLogout() {
    setLoggingOut(true);
    try {
      await fetch("/api/v1/auth/logout", { method: "POST" });
      router.push("/login");
      router.refresh();
    } finally {
      setLoggingOut(false);
    }
  }

  return (
    <main className="mx-auto max-w-2xl px-4 py-10">
      <div className="mb-6 flex items-center justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-[var(--accent)]">
            Twiggy Genie · Profile
          </p>
          <h1 className="text-2xl font-bold tracking-tight">Delivery & Safety Preferences</h1>
        </div>
        <div className="flex items-center gap-3">
          <Link href="/" className="text-sm text-[var(--muted)] hover:underline">
            Home
          </Link>
          <button
            type="button"
            onClick={handleLogout}
            disabled={loggingOut}
            className="rounded-lg border border-[var(--border)] bg-white px-3 py-1.5 text-sm font-medium hover:bg-stone-50"
          >
            {loggingOut ? "Signing out..." : "Log out"}
          </button>
        </div>
      </div>

      <form
        onSubmit={handleSave}
        className="space-y-5 rounded-2xl border border-[var(--border)] bg-[var(--card)] p-6 shadow-sm"
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="profile-name" className="block text-sm font-medium">
              Full name
            </label>
            <input
              id="profile-name"
              type="text"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[var(--border)] px-3 py-2 text-sm focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="profile-email" className="block text-sm font-medium">
              Email (read-only)
            </label>
            <input
              id="profile-email"
              type="email"
              disabled
              value={initial.email}
              className="mt-1 w-full rounded-lg border border-[var(--border)] bg-stone-50 px-3 py-2 text-sm text-[var(--muted)]"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div>
            <label htmlFor="profile-city" className="block text-sm font-medium">
              City
            </label>
            <select
              id="profile-city"
              value={city}
              onChange={(e) => handleCityChange(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[var(--border)] bg-white px-3 py-2 text-sm focus:border-[var(--accent)] focus:outline-none"
            >
              {CITIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="profile-lat" className="block text-sm font-medium">
              Latitude
            </label>
            <input
              id="profile-lat"
              type="number"
              step="any"
              required
              value={lat}
              onChange={(e) => setLat(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[var(--border)] px-3 py-2 text-sm focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="profile-lng" className="block text-sm font-medium">
              Longitude
            </label>
            <input
              id="profile-lng"
              type="number"
              step="any"
              required
              value={lng}
              onChange={(e) => setLng(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[var(--border)] px-3 py-2 text-sm focus:border-[var(--accent)] focus:outline-none"
            />
          </div>
        </div>

        <div>
          <label htmlFor="profile-address" className="block text-sm font-medium">
            Delivery address
          </label>
          <textarea
            id="profile-address"
            rows={2}
            required
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            className="mt-1 w-full rounded-lg border border-[var(--border)] px-3 py-2 text-sm focus:border-[var(--accent)] focus:outline-none"
          />
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="profile-diet" className="block text-sm font-medium">
              Dietary preference
            </label>
            <select
              id="profile-diet"
              value={diet}
              onChange={(e) => setDiet(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[var(--border)] bg-white px-3 py-2 text-sm focus:border-[var(--accent)] focus:outline-none"
            >
              {DIET_VALUES.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="profile-budget" className="block text-sm font-medium">
              Default budget (INR, optional)
            </label>
            <input
              id="profile-budget"
              type="number"
              min="1"
              step="1"
              placeholder="e.g. 500"
              value={budget}
              onChange={(e) => setBudget(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[var(--border)] px-3 py-2 text-sm focus:border-[var(--accent)] focus:outline-none"
            />
          </div>
        </div>

        <fieldset>
          <legend className="text-sm font-medium">Tracked allergens to strictly block</legend>
          <p className="mt-0.5 text-xs text-[var(--muted)]">
            These restrictions are enforced server-side during search, cart updates, preview, and
            order placement.
          </p>
          <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {ALLERGEN_VALUES.map((tag) => {
              const checked = allergens.includes(tag);
              return (
                <label
                  key={tag}
                  className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm ${
                    checked
                      ? "border-[var(--accent)] bg-orange-50 font-medium"
                      : "border-[var(--border)] bg-white"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleAllergen(tag)}
                    className="accent-[var(--accent)]"
                  />
                  <span>{tag.replace("_", " ")}</span>
                </label>
              );
            })}
          </div>
        </fieldset>

        {status && (
          <p
            role="status"
            className={`rounded-lg px-3 py-2 text-sm ${
              status.kind === "ok"
                ? "bg-emerald-50 text-emerald-800"
                : "bg-red-50 text-red-700"
            }`}
          >
            {status.text}
          </p>
        )}

        <button
          type="submit"
          disabled={saving}
          className="rounded-lg bg-[var(--accent)] px-5 py-2.5 text-sm font-semibold text-white transition hover:opacity-90 disabled:opacity-60"
        >
          {saving ? "Saving..." : "Save profile"}
        </button>
      </form>
    </main>
  );
}
