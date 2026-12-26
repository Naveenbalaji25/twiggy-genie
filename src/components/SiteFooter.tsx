import Link from "next/link";
import { BrandLogo } from "@/components/BrandLogo";

export function SiteFooter() {
  return (
    <footer className="mt-16 border-t border-[var(--border)] bg-[var(--surface)]">
      <div className="mx-auto grid max-w-7xl gap-8 px-4 py-10 sm:px-6 md:grid-cols-4">
        <div className="md:col-span-2">
          <BrandLogo compact />
          <p className="mt-3 max-w-md text-sm leading-relaxed text-[var(--muted)]">
            A safety-first conversational food ordering assistant built for India AI Open 2026
            (Round 2). Diet, allergen, budget, and confirmation rules are enforced in backend code
            — never left to guesswork.
          </p>
          <p className="mt-3 text-xs text-[var(--muted)]">
            Note: Order statuses use a simulated delivery lifecycle. Real-world allergy safety
            cannot be guaranteed from incomplete catalog metadata alone.
          </p>
        </div>

        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--fg)]">
            Explore
          </h3>
          <ul className="mt-3 space-y-2 text-sm text-[var(--muted)]">
            <li>
              <Link href="/chat" className="hover:text-[var(--accent)]">
                Ask Genie AI
              </Link>
            </li>
            <li>
              <Link href="/restaurants" className="hover:text-[var(--accent)]">
                Browse Restaurants
              </Link>
            </li>
            <li>
              <Link href="/orders" className="hover:text-[var(--accent)]">
                Live Order Tracking
              </Link>
            </li>
          </ul>
        </div>

        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--fg)]">
            Account &amp; Safety
          </h3>
          <ul className="mt-3 space-y-2 text-sm text-[var(--muted)]">
            <li>
              <Link href="/profile" className="hover:text-[var(--accent)]">
                Diet &amp; Allergens
              </Link>
            </li>
            <li>
              <Link href="/settings" className="hover:text-[var(--accent)]">
                Memory &amp; Settings
              </Link>
            </li>
            <li>
              <Link href="/api/health" className="hover:text-[var(--accent)]">
                System Status
              </Link>
            </li>
          </ul>
        </div>
      </div>
      <div className="border-t border-[var(--border)] px-4 py-4 text-center text-xs text-[var(--muted)]">
        Twiggy Genie · India AI Open 2026 Round 2 · Built with Next.js, Supabase, MCP &amp; Gemini
      </div>
    </footer>
  );
}
