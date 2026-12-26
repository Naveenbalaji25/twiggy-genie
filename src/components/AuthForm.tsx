"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CITIES, DIET_VALUES } from "@/types/database";
import { BrandLogo } from "@/components/BrandLogo";

interface AuthFormProps {
  mode: "login" | "signup";
  nextPath?: string;
}

export function AuthForm({ mode, nextPath = "/chat" }: AuthFormProps) {
  const router = useRouter();
  const isSignup = mode === "signup";

  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [city, setCity] = useState<string>("Bengaluru");
  const [diet, setDiet] = useState<string>("veg");
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setMessage(null);
    setSubmitting(true);

    try {
      const endpoint = isSignup ? "/api/v1/auth/signup" : "/api/v1/auth/login";
      const payload = isSignup
        ? { email, password, full_name: fullName, city, diet }
        : { email, password };

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data = (await res.json()) as {
        error?: { message?: string };
        session_active?: boolean;
        email_confirmation_required?: boolean;
      };

      if (!res.ok) {
        setError(data.error?.message ?? "Authentication failed.");
        return;
      }

      if (isSignup && data.email_confirmation_required) {
        setMessage(
          "Account created! Check your email to confirm your address, then sign in."
        );
        return;
      }

      const safeNext =
        nextPath.startsWith("/") && !nextPath.startsWith("//")
          ? nextPath
          : isSignup
            ? "/profile"
            : "/chat";
      router.push(safeNext);
      router.refresh();
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-4 py-10">
      <div className="mb-6 flex justify-center">
        <BrandLogo />
      </div>

      <div className="tg-card p-7">
        <h1 className="text-2xl font-bold tracking-tight text-[var(--fg)]">
          {isSignup ? "Create your account" : "Welcome back"}
        </h1>
        <p className="mt-1 text-sm text-[var(--muted)]">
          {isSignup
            ? "Save your city, diet, and allergy safeguards for every order."
            : "Sign in to access Genie, your saved rules, cart, and live tracking."}
        </p>

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          {isSignup && (
            <div>
              <label htmlFor="full-name" className="block text-sm font-medium text-[var(--fg)]">
                Full name
              </label>
              <input
                id="full-name"
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Asha Verma"
                className="mt-1 w-full rounded-xl border border-[var(--border-strong)] bg-white px-3 py-2.5 text-sm focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
          )}

          <div>
            <label htmlFor="email" className="block text-sm font-medium text-[var(--fg)]">
              Email address
            </label>
            <input
              id="email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="mt-1 w-full rounded-xl border border-[var(--border-strong)] bg-white px-3 py-2.5 text-sm focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="password" className="block text-sm font-medium text-[var(--fg)]">
              Password
            </label>
            <input
              id="password"
              type="password"
              required
              minLength={isSignup ? 8 : 1}
              autoComplete={isSignup ? "new-password" : "current-password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={isSignup ? "Minimum 8 characters" : "Enter your password"}
              className="mt-1 w-full rounded-xl border border-[var(--border-strong)] bg-white px-3 py-2.5 text-sm focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          {isSignup && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="city" className="block text-sm font-medium text-[var(--fg)]">
                  City
                </label>
                <select
                  id="city"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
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
                <label htmlFor="diet" className="block text-sm font-medium text-[var(--fg)]">
                  Diet
                </label>
                <select
                  id="diet"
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
            </div>
          )}

          {error && (
            <p
              role="alert"
              className="rounded-xl border border-red-200 bg-[var(--danger-soft)] px-3 py-2.5 text-sm text-red-800"
            >
              {error}
            </p>
          )}
          {message && (
            <p className="rounded-xl border border-emerald-200 bg-[var(--emerald-soft)] px-3 py-2.5 text-sm text-emerald-900">
              {message}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="tg-btn-primary w-full rounded-xl px-4 py-2.5 text-sm font-semibold disabled:opacity-60"
          >
            {submitting ? "Please wait…" : isSignup ? "Create account" : "Sign in"}
          </button>
        </form>

        <p className="mt-5 text-center text-sm text-[var(--muted)]">
          {isSignup ? "Already have an account? " : "New to Twiggy Genie? "}
          <Link
            href={isSignup ? "/login" : "/signup"}
            className="font-semibold text-[var(--accent)] hover:underline"
          >
            {isSignup ? "Sign in" : "Create one"}
          </Link>
        </p>
      </div>

      <p className="mt-5 text-center text-xs text-[var(--muted)]">
        <Link href="/restaurants" className="hover:text-[var(--accent)] hover:underline">
          Browse restaurants without signing in →
        </Link>
      </p>
    </main>
  );
}
