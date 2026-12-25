import Link from "next/link";
import { getEnvReadiness } from "@/lib/env";

export const dynamic = "force-dynamic";

export default function HomePage() {
  const env = getEnvReadiness();

  const statusItems = [
    { label: "Phase 0–1: Foundation, schema, RLS & 3,000 seeded dishes", ready: true },
    { label: "Phase 2: Auth, profile, guardrails, Commerce REST API & eval token", ready: true },
    { label: "Phase 3: Official MCP Server (/mcp, Streamable HTTP, 8 tools)", ready: true },
    { label: "Phase 4: Genie AI Agent (/chat, Vercel AI SDK + Gemini)", ready: env.geminiConfigured },
    { label: "Supabase Public Env Configured", ready: env.supabasePublicConfigured },
    { label: "Supabase Secret Env Configured", ready: env.supabaseAdminConfigured },
    { label: "App Token Secret Configured", ready: env.tokenSecretConfigured },
    { label: "Gemini API Key Configured", ready: env.geminiConfigured },
  ];

  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center px-6 py-16">
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-8 shadow-sm">
        <p className="text-xs font-semibold uppercase tracking-widest text-[var(--accent)]">
          India AI Open 2026 · Round 2
        </p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight">Twiggy Genie</h1>
        <p className="mt-3 text-sm leading-6 text-[var(--muted)]">
          Phases 0–4 (Supabase DB, Auth/Profile, Guardrails, Commerce API, Official MCP
          Server at <code>/mcp</code>, and the functional Genie AI Agent at{" "}
          <code>/chat</code>) are implemented. Full UI polish, M6 40-intent evals, and
          deployment follow in Phases 5–7.
        </p>

        <div className="mt-5 flex flex-wrap gap-3">
          <Link
            href="/chat"
            className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-white hover:opacity-90"
          >
            Open Genie Chat
          </Link>
          <Link
            href="/profile"
            className="rounded-lg border border-[var(--border)] bg-white px-4 py-2 text-sm font-medium hover:bg-stone-50"
          >
            Profile & safeguards
          </Link>
          <Link
            href="/login"
            className="rounded-lg border border-[var(--border)] bg-white px-4 py-2 text-sm font-medium hover:bg-stone-50"
          >
            Sign in
          </Link>
          <Link
            href="/signup"
            className="rounded-lg border border-[var(--border)] bg-white px-4 py-2 text-sm font-medium hover:bg-stone-50"
          >
            Create account
          </Link>
        </div>

        <section className="mt-6 space-y-2" aria-label="Environment Readiness">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--muted)]">
            Foundation Status
          </h2>
          <ul className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)]">
            {statusItems.map((item) => (
              <li
                key={item.label}
                className="flex items-center justify-between gap-4 px-4 py-3 text-sm"
              >
                <span>{item.label}</span>
                <span
                  className={
                    item.ready
                      ? "shrink-0 rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-medium text-emerald-800"
                      : "shrink-0 rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-800"
                  }
                >
                  {item.ready ? "Ready" : "Pending"}
                </span>
              </li>
            ))}
          </ul>
        </section>

        <p className="mt-6 text-xs text-[var(--muted)]">
          Health: <code>GET /api/health</code> · Commerce API: <code>/api/v1/*</code> · Eval
          Token: <code>POST /api/eval/token</code>
        </p>
      </div>
    </main>
  );
}
