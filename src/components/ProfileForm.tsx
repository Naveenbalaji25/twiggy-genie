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

export function ProfileForm({
  initial,
  embedded = false,
}: {
  initial: ProfileFormData;
  embedded?: boolean;
}) {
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

      setStatus({
        kind: "ok",
        text: "Saved! Search, cart, preview, and Genie now enforce these rules.",
      });
      router.refresh();
    } catch {
      setStatus({ kind: "err", text: "Network error while saving profile." });
    } finally {
      setSaving(false);
    }
  }

  const formContent = (
    <form onSubmit={handleSave} className={embedded ? "space-y-5" : "tg-card space-y-5 p-6"}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="profile-name" className="block text-sm font-medium text-[var(--fg)]">
            Full name
          </label>
          <input
            id="profile-name"
            type="text"
            required
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            className="mt-1 w-full rounded-xl border border-[var(--border-strong)] bg-white px-3 py-2.5 text-sm focus:border-[var(--accent)] focus:outline-none"
          />
        </div>

        <div>
          <label htmlFor="profile-email" className="block text-sm font-medium text-[var(--fg)]">
            Email (read-only)
          </label>
          <input
            id="profile-email"
            type="email"
            disabled
            value={initial.email}
            className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm text-[var(--muted)]"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div>
          <label htmlFor="profile-city" className="block text-sm font-medium text-[var(--fg)]">
            City
          </label>
          <select
            id="profile-city"
            value={city}
            onChange={(e) => handleCityChange(e.target.value)}
            className="mt-1 w-full rounded-xl border border-[var(--border-strong)] bg-white px-3 py-2.5 text-sm focus:border-[var(--accent)] focus:outline-none"
          >
            {CITIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="profile-lat" className="block text-sm font-medium text-[var(--fg)]">
            Latitude
          </label>
          <input
            id="profile-lat"
            type="number"
            step="any"
            required
            value={lat}
            onChange={(e) => setLat(e.target.value)}
            className="mt-1 w-full rounded-xl border border-[var(--border-strong)] bg-white px-3 py-2.5 text-sm focus:border-[var(--accent)] focus:outline-none"
          />
        </div>

        <div>
          <label htmlFor="profile-lng" className="block text-sm font-medium text-[var(--fg)]">
            Longitude
          </label>
          <input
            id="profile-lng"
            type="number"
            step="any"
            required
            value={lng}
            onChange={(e) => setLng(e.target.value)}
            className="mt-1 w-full rounded-xl border border-[var(--border-strong)] bg-white px-3 py-2.5 text-sm focus:border-[var(--accent)] focus:outline-none"
          />
        </div>
      </div>

      <div>
        <label htmlFor="profile-address" className="block text-sm font-medium text-[var(--fg)]">
          Delivery address
        </label>
        <textarea
          id="profile-address"
          rows={2}
          required
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          className="mt-1 w-full rounded-xl border border-[var(--border-strong)] bg-white px-3 py-2.5 text-sm focus:border-[var(--accent)] focus:outline-none"
        />
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="profile-diet" className="block text-sm font-medium text-[var(--fg)]">
            Dietary preference
          </label>
          <select
            id="profile-diet"
            value={diet}
            onChange={(e) => setDiet(e.target.value)}
            className="mt-1 w-full rounded-xl border border-[var(--border-strong)] bg-white px-3 py-2.5 text-sm capitalize focus:border-[var(--accent)] focus:outline-none"
          >
            {DIET_VALUES.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="profile-budget" className="block text-sm font-medium text-[var(--fg)]">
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
            className="mt-1 w-full rounded-xl border border-[var(--border-strong)] bg-white px-3 py-2.5 text-sm focus:border-[var(--accent)] focus:outline-none"
          />
        </div>
      </div>

      <fieldset>
        <legend className="text-sm font-medium text-[var(--fg)]">
          Tracked allergens to strictly block
        </legend>
        <p className="mt-0.5 text-xs text-[var(--muted)]">
          Enforced server-side during search, cart edits, order preview, and final placement.
        </p>
        <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {ALLERGEN_VALUES.map((tag) => {
            const checked = allergens.includes(tag);
            return (
              <label
                key={tag}
                className={`flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-sm capitalize transition ${
                  checked
                    ? "border-[var(--accent)] bg-[var(--accent-soft)] font-semibold text-[var(--accent)]"
                    : "border-[var(--border)] bg-white text-[var(--fg)] hover:bg-[var(--surface)]"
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
          className={`rounded-xl border px-3 py-2.5 text-sm ${
            status.kind === "ok"
              ? "border-emerald-200 bg-[var(--emerald-soft)] text-emerald-900"
              : "border-red-200 bg-[var(--danger-soft)] text-red-800"
          }`}
        >
          {status.text}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="submit"
          disabled={saving}
          className="tg-btn-primary rounded-xl px-5 py-2.5 text-sm font-semibold disabled:opacity-60"
        >
          {saving ? "Saving…" : "Save preferences"}
        </button>
        {!embedded && (
          <Link
            href="/chat"
            className="tg-btn-secondary rounded-xl px-4 py-2.5 text-sm font-medium"
          >
            Continue to Ask Genie
          </Link>
        )}
      </div>
    </form>
  );

  if (embedded) return formContent;

  return (
    <main className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
      <div className="mb-6">
        <p className="text-xs font-semibold uppercase tracking-widest text-[var(--accent)]">
          Onboarding &amp; Safety
        </p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-[var(--fg)]">
          Delivery &amp; Safety Preferences
        </h1>
        <p className="mt-1 text-sm text-[var(--muted)]">
          Your city coordinates calculate delivery ETA; your diet, allergies, and budget are
          enforced strictly on every order.
        </p>
      </div>
      {formContent}
    </main>
  );
}
