"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { LearnedUserPreferences } from "@/lib/services/preferences";

export function LearnedPreferencesPanel({ initial }: { initial: LearnedUserPreferences }) {
  const router = useRouter();
  const [prefs, setPrefs] = useState<LearnedUserPreferences>(initial);
  const [confirmReset, setConfirmReset] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  async function handleReset() {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch("/api/v1/preferences", { method: "DELETE" });
      if (res.ok) {
        const json = (await res.json()) as { preferences: LearnedUserPreferences };
        setPrefs(json.preferences);
        setConfirmReset(false);
        setNotice("Learned preferences cleared. Your explicit safety profile was not changed.");
        router.refresh();
      }
    } finally {
      setBusy(false);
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
    <div className="space-y-6">
      <section className="tg-card space-y-4 p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <span className="inline-flex rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--accent)]">
              G2 Preference Memory
            </span>
            <h2 className="mt-2 text-lg font-bold text-[var(--fg)]">
              Learned from your past orders
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-[var(--muted)]">
              {prefs.policy_note}
            </p>
          </div>
          <span className="rounded-lg bg-[var(--surface)] px-3 py-1.5 text-xs font-semibold text-[var(--fg)] ring-1 ring-[var(--border)]">
            {prefs.order_count} active order(s)
          </span>
        </div>

        {prefs.order_count === 0 ? (
          <p className="rounded-xl bg-[var(--surface)] p-4 text-sm text-[var(--muted)]">
            No learned preferences yet. Once you place a non-cancelled order, Genie remembers your
            favorite cuisines, dishes, typical spend, and preferred spice level.
          </p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-xl bg-[var(--surface)] p-4 text-sm">
              <p className="text-xs font-semibold uppercase tracking-wider text-[var(--muted)]">
                Preferred cuisines
              </p>
              <p className="mt-1 font-medium text-[var(--fg)]">
                {prefs.preferred_cuisines.length > 0
                  ? prefs.preferred_cuisines.join(", ")
                  : "None yet"}
              </p>
            </div>
            <div className="rounded-xl bg-[var(--surface)] p-4 text-sm">
              <p className="text-xs font-semibold uppercase tracking-wider text-[var(--muted)]">
                Typical spend &amp; spice
              </p>
              <p className="mt-1 font-medium text-[var(--fg)]">
                {prefs.avg_order_inr !== null ? `~₹${prefs.avg_order_inr}` : "—"} · Spice{" "}
                {prefs.preferred_spice_level !== null ? `${prefs.preferred_spice_level}/5` : "—"}
              </p>
            </div>
            <div className="rounded-xl bg-[var(--surface)] p-4 text-sm sm:col-span-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-[var(--muted)]">
                Favorite dishes
              </p>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {prefs.favorite_dishes.map((d) => (
                  <span
                    key={d.id}
                    className="rounded-lg bg-white px-2.5 py-1 text-xs font-medium ring-1 ring-[var(--border)]"
                  >
                    {d.name} <span className="font-mono text-[var(--muted)]">({d.id})</span>
                  </span>
                ))}
              </div>
              {prefs.last_ordered_restaurant_name && (
                <p className="mt-2 text-xs text-[var(--muted)]">
                  Last ordered from:{" "}
                  <span className="font-semibold text-[var(--fg)]">
                    {prefs.last_ordered_restaurant_name} ({prefs.last_ordered_restaurant_id})
                  </span>
                </p>
              )}
            </div>
          </div>
        )}

        {notice && (
          <p className="rounded-xl border border-emerald-200 bg-[var(--emerald-soft)] px-3 py-2 text-xs text-emerald-900">
            {notice}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-3 pt-1">
          {!confirmReset ? (
            <button
              type="button"
              disabled={prefs.order_count === 0}
              onClick={() => setConfirmReset(true)}
              className="rounded-xl border border-red-300 bg-white px-4 py-2 text-xs font-semibold text-red-700 hover:bg-[var(--danger-soft)] disabled:opacity-40"
            >
              Reset learned preferences
            </button>
          ) : (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-red-200 bg-[var(--danger-soft)] px-3 py-2 text-xs">
              <span className="text-red-900">Forget all learned order hints?</span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleReset()}
                className="rounded-lg bg-red-700 px-3 py-1 font-semibold text-white"
              >
                {busy ? "Resetting…" : "Confirm reset"}
              </button>
              <button
                type="button"
                onClick={() => setConfirmReset(false)}
                className="rounded-lg border border-red-300 bg-white px-2.5 py-1"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      </section>

      <section className="tg-card flex flex-wrap items-center justify-between gap-3 p-6">
        <div>
          <h2 className="text-base font-bold text-[var(--fg)]">Session</h2>
          <p className="text-xs text-[var(--muted)]">
            Sign out of your account on this browser.
          </p>
        </div>
        <button
          type="button"
          disabled={loggingOut}
          onClick={() => void handleLogout()}
          className="tg-btn-secondary rounded-xl px-4 py-2 text-sm font-medium"
        >
          {loggingOut ? "Signing out…" : "Log out"}
        </button>
      </section>
    </div>
  );
}
