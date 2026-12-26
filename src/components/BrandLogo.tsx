import Link from "next/link";

export function BrandLogo({
  href = "/",
  compact = false,
}: {
  href?: string;
  compact?: boolean;
}) {
  const inner = (
    <span className="inline-flex items-center gap-2.5 select-none">
      <svg
        width={compact ? 30 : 34}
        height={compact ? 30 : 34}
        viewBox="0 0 64 64"
        fill="none"
        aria-hidden="true"
        className="shrink-0 rounded-xl shadow-sm"
      >
        <rect width="64" height="64" rx="16" fill="#EA580C" />
        <path d="M16 39c0-8.837 7.163-16 16-16s16 7.163 16 16H16Z" fill="#FFFDF9" />
        <rect x="13" y="42" width="38" height="5" rx="2.5" fill="#FFFDF9" />
        <circle cx="32" cy="19" r="3.5" fill="#FFFDF9" />
        <path
          d="M46 14l1.5 3.5L51 19l-3.5 1.5L46 24l-1.5-3.5L41 19l3.5-1.5L46 14Z"
          fill="#FDE68A"
        />
      </svg>
      <span className="flex flex-col leading-none">
        <span className="text-[17px] font-bold tracking-tight text-[var(--fg)]">
          Twiggy <span className="text-[var(--accent)]">Genie</span>
        </span>
        {!compact && (
          <span className="mt-0.5 text-[10px] font-medium uppercase tracking-widest text-[var(--muted)]">
            Safe AI Ordering
          </span>
        )}
      </span>
    </span>
  );

  if (!href) return inner;
  return (
    <Link href={href} className="inline-flex items-center focus-visible:rounded-lg">
      {inner}
    </Link>
  );
}
