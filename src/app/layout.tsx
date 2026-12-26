import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "Twiggy Genie — Your cravings. Your rules. One Genie.",
    template: "%s · Twiggy Genie",
  },
  description:
    "Safety-first AI food ordering assistant for India AI Open 2026 with verified diet, allergen, budget, and confirmation guardrails.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen overflow-x-hidden bg-[var(--bg)] text-[var(--fg)] antialiased">
        {children}
      </body>
    </html>
  );
}
