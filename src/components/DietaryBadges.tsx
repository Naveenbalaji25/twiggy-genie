export function DietBadge({
  vegType,
  jainFriendly,
}: {
  vegType: string;
  jainFriendly?: boolean;
}) {
  const norm = vegType.toLowerCase();
  const isVeg = norm === "veg";
  const isEgg = norm === "egg" || norm === "eggetarian";
  const borderClass = isVeg
    ? "border-emerald-700"
    : isEgg
      ? "border-amber-600"
      : "border-red-700";
  const dotClass = isVeg
    ? "bg-emerald-700"
    : isEgg
      ? "bg-amber-600"
      : "bg-red-700";
  const label = isVeg ? "Veg" : isEgg ? "Egg" : "Non-veg";

  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <span
        className={`inline-flex items-center gap-1 rounded-md border bg-white px-1.5 py-0.5 text-[11px] font-medium text-[var(--fg)] ${borderClass}`}
        aria-label={`Dietary type: ${label}`}
      >
        <span className={`h-2 w-2 rounded-full ${dotClass}`} aria-hidden="true" />
        {label}
      </span>
      {jainFriendly && (
        <span className="rounded-md bg-emerald-50 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-800 ring-1 ring-emerald-200">
          Jain
        </span>
      )}
    </span>
  );
}

export function SpiceIndicator({ level }: { level: number }) {
  const safe = Math.max(0, Math.min(5, Math.round(level)));
  const label =
    safe === 0
      ? "No spice"
      : safe === 1
        ? "Mild"
        : safe === 2
          ? "Medium-mild"
          : safe === 3
            ? "Medium"
            : safe === 4
              ? "Spicy"
              : "Extra spicy";

  return (
    <span
      className="inline-flex items-center gap-1 text-[11px] text-[var(--muted)]"
      aria-label={`Spice level ${safe} out of 5 (${label})`}
      title={`Spice ${safe}/5 — ${label}`}
    >
      <span className="inline-flex gap-0.5" aria-hidden="true">
        {[1, 2, 3, 4, 5].map((i) => (
          <span
            key={i}
            className={`h-1.5 w-1.5 rounded-full ${
              i <= safe
                ? safe >= 4
                  ? "bg-red-600"
                  : safe >= 2
                    ? "bg-orange-500"
                    : "bg-amber-400"
                : "bg-stone-200"
            }`}
          />
        ))}
      </span>
      <span>
        {safe}/5 · {label}
      </span>
    </span>
  );
}
