// Display-only formatting. React escapes every untrusted text fragment.
export function GenieText({ text }: { text: string }) {
  return <div>{text.split("\n").map((raw, n) => {
    const line = raw.replace(/^#{1,6}\s+/, "").replace(/^[-*]\s+/, "• ");
    return <div key={n} className={/^#{1,6}\s/.test(raw) ? "font-semibold" : undefined}>
      {line ? line.split(/(\*\*[^*]+\*\*)/g).map((s, i) =>
        i % 2 ? <strong key={i}>{s.slice(2, -2)}</strong> : s
      ) : <br />}
    </div>;
  })}</div>;
}

// The menu keeps every ID. Only the small suggestion panel groups identical labels.
export function suggestionRows(rows: Record<string, unknown>[]) {
  const seen = new Set<string>();
  return rows.filter(row => {
    const name = String(row.name ?? "").trim().toLowerCase().replace(/\s+/g, " ");
    const key = JSON.stringify([name, Number(row.price_inr)]);
    if (!row.id || !name || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 2);
}
