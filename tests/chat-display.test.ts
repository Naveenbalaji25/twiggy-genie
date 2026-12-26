import { expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { GenieText, suggestionRows } from "@/lib/ui/chat-display";

it("renders bold and headings without executing HTML", () => {
  const html = renderToStaticMarkup(createElement(GenieText, { text: "### Preview\n**Meal** <script>" }));
  expect(html).toContain("<strong>Meal</strong>");
  expect(html).toContain("&lt;script&gt;");
  expect(html).not.toMatch(/###|\*\*/);
});
it("picks distinct display labels while preserving the first ID and the full input", () => {
  const rows = ["Dosa", " DOSA ", "Idli"].map((name,i) => ({name,id:String(i),price_inr:99}));
  expect(suggestionRows(rows).map(r => r.id)).toEqual(["0","2"]);
  expect(rows).toHaveLength(3);
  expect(suggestionRows([rows[0]!,{...rows[1],price_inr:120}])).toHaveLength(2);
});
