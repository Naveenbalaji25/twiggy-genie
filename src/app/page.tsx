import Image from "next/image";
import Link from "next/link";
import { AppHeader } from "@/components/AppHeader";
import { SiteFooter } from "@/components/SiteFooter";
import { getOptionalPageProfile, toHeaderUser } from "@/lib/auth/page-user";

export const dynamic = "force-dynamic";

const CUISINE_SHOWCASE = [
  {
    name: "South Indian",
    tagline: "Crisp dosas, idlis & mild coastal classics",
    image: "/images/south-indian.jpg",
  },
  {
    name: "North Indian",
    tagline: "Paneer gravies, dals & warm tandoori breads",
    image: "/images/north-indian.jpg",
  },
  {
    name: "Biryani",
    tagline: "Fragrant saffron rice bowls & aromatic curries",
    image: "/images/biryani.jpg",
  },
  {
    name: "Chinese",
    tagline: "Wok-tossed noodles & savory stir-fries",
    image: "/images/chinese.jpg",
  },
  {
    name: "Desserts",
    tagline: "Sweet zero-spice finishes & classic mithai",
    image: "/images/desserts.jpg",
  },
];

const SAFETY_HIGHLIGHTS = [
  {
    title: "Allergen & Diet Enforcement",
    desc: "Every veg, Jain, eggetarian, and non-veg rule—plus all seven tracked allergens—is verified in backend code during search, cart edits, preview, and checkout.",
    badge: "Zero Guesswork",
  },
  {
    title: "Explicit Preview & Consent",
    desc: "Genie never places an order without a verified preview and your explicit approval. Orders strictly above ₹2,000 require two separate human confirmations.",
    badge: "Safe Checkout",
  },
  {
    title: "Live Simulated Tracking",
    desc: "Watch your order progress from PLACED through DELIVERED in real time via Server-Sent Events—right inside the tracking page and Genie chat.",
    badge: "Live SSE",
  },
];

const STEPS = [
  {
    step: "01",
    title: "Set your rules once",
    body: "Choose your city, delivery address, diet (veg, Jain, eggetarian, or non-veg), allergies, and default budget.",
  },
  {
    step: "02",
    title: "Ask Genie naturally",
    body: "Order in English, Hinglish, or Tanglish. Say “make it two” or “swap the paneer for something less spicy”.",
  },
  {
    step: "03",
    title: "Preview, approve & track",
    body: "Review itemized pricing, ETA, and address before confirming. Track live updates without refreshing.",
  },
];

export default async function HomePage() {
  const profile = await getOptionalPageProfile();

  return (
    <div className="min-h-screen bg-[var(--bg)]">
      <AppHeader user={toHeaderUser(profile)} />

      <main>
        {/* Hero Section */}
        <section className="mx-auto max-w-7xl px-4 pb-12 pt-8 sm:px-6 md:pt-12">
          <div className="grid items-center gap-8 lg:grid-cols-12">
            <div className="lg:col-span-6">
              <span className="inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-[var(--emerald-soft)] px-3 py-1 text-xs font-semibold text-[var(--emerald)]">
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--emerald)]" aria-hidden="true" />
                120 restaurants across 6 cities
              </span>

              <h1 className="mt-5 text-4xl font-bold leading-[1.08] tracking-tight text-[var(--fg)] sm:text-5xl">
                Your cravings.{" "}
                <span className="text-[var(--accent)]">Your rules.</span> One Genie.
              </h1>

              <p className="mt-4 max-w-xl text-base leading-relaxed text-[var(--muted)] sm:text-lg">
                Tell Genie what you’re craving, what to avoid and how much to spend.
                Explore 3,000 dishes and review your total before you confirm.
              </p>

              <div className="mt-7 flex flex-wrap gap-3">
                <Link
                  href="/chat"
                  className="tg-btn-primary inline-flex items-center justify-center rounded-xl px-6 py-3 text-sm font-semibold shadow-sm"
                >
                  Ask Genie
                </Link>
                <Link
                  href="/restaurants"
                  className="tg-btn-secondary inline-flex items-center justify-center rounded-xl px-6 py-3 text-sm font-semibold"
                >
                  Explore Restaurants
                </Link>
              </div>

              <div className="mt-6 flex flex-wrap gap-x-5 gap-y-2 text-xs font-medium text-[var(--muted)]">
                <span>• Veg, Jain, Egg &amp; Non-veg</span>
                <span>• 7 Tracked Allergens</span>
                <span>• Simulated orders and delivery</span>
              </div>
            </div>

            <div className="lg:col-span-6">
              <div className="relative overflow-hidden rounded-3xl border border-[var(--border)] bg-[var(--surface)] shadow-md">
                <Image
                  src="/images/hero-feast.jpg"
                  alt="Warm editorial spread of Indian vegetarian dishes including golden masala dosa, paneer curry, saffron pulao, flatbreads, and fresh mint chutney"
                  width={1200}
                  height={675}
                  priority
                  sizes="(max-width: 1024px) 100vw, 50vw"
                  className="aspect-[16/10] w-full object-cover"
                />
              </div>
            </div>
          </div>
        </section>

        {/* Explore by Cuisine */}
        <section className="mx-auto max-w-7xl px-4 py-10 sm:px-6">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-xs font-semibold uppercase tracking-widest text-[var(--accent)]">
                Browse categories
              </p>
              <h2 className="mt-1 text-2xl font-bold tracking-tight text-[var(--fg)]">
                What are you in the mood for?
              </h2>
            </div>
            <Link
              href="/restaurants"
              className="text-sm font-semibold text-[var(--accent)] hover:underline"
            >
              View all restaurants →
            </Link>
          </div>

          <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
            {CUISINE_SHOWCASE.map((cat) => (
              <Link
                key={cat.name}
                href={`/restaurants?cuisine=${encodeURIComponent(cat.name)}`}
                className="group overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--card)] shadow-sm transition hover:-translate-y-0.5 hover:border-[var(--accent)]"
              >
                <div className="overflow-hidden bg-[var(--surface)]">
                  <Image
                    src={cat.image}
                    alt={`${cat.name} dish photography`}
                    width={640}
                    height={480}
                    sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 20vw"
                    className="aspect-[4/3] w-full object-cover transition duration-300 group-hover:scale-[1.03]"
                  />
                </div>
                <div className="p-3.5">
                  <h3 className="text-sm font-semibold text-[var(--fg)] group-hover:text-[var(--accent)]">
                    {cat.name}
                  </h3>
                  <p className="mt-0.5 text-xs leading-snug text-[var(--muted)]">{cat.tagline}</p>
                </div>
              </Link>
            ))}
          </div>
        </section>

        {/* Safety Highlights */}
        <section className="mx-auto max-w-7xl px-4 py-10 sm:px-6">
          <div className="grid gap-5 md:grid-cols-3">
            {SAFETY_HIGHLIGHTS.map((item) => (
              <article key={item.title} className="tg-card p-6">
                <span className="inline-flex rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--accent)]">
                  {item.badge}
                </span>
                <h2 className="mt-3 text-lg font-bold tracking-tight text-[var(--fg)]">
                  {item.title}
                </h2>
                <p className="mt-2 text-sm leading-relaxed text-[var(--muted)]">{item.desc}</p>
              </article>
            ))}
          </div>
        </section>

        {/* How It Works */}
        <section className="mx-auto max-w-7xl px-4 py-10 sm:px-6">
          <div className="rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-6 sm:p-10">
            <div className="max-w-2xl">
              <p className="text-xs font-semibold uppercase tracking-widest text-[var(--accent)]">
                Built for trust
              </p>
              <h2 className="mt-1 text-2xl font-bold tracking-tight text-[var(--fg)]">
                How Twiggy Genie works
              </h2>
            </div>

            <div className="mt-8 grid gap-6 md:grid-cols-3">
              {STEPS.map((s) => (
                <div key={s.step} className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-5">
                  <span className="font-mono text-xs font-bold text-[var(--accent)]">{s.step}</span>
                  <h3 className="mt-2 text-base font-bold text-[var(--fg)]">{s.title}</h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-[var(--muted)]">{s.body}</p>
                </div>
              ))}
            </div>

            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Link
                href={profile ? "/chat" : "/signup"}
                className="tg-btn-primary rounded-xl px-5 py-2.5 text-sm font-semibold"
              >
                {profile ? "Open Genie Chat" : "Create free account"}
              </Link>
              <Link
                href="/restaurants"
                className="text-sm font-semibold text-[var(--fg)] underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--accent)]"
              >
                Browse menus as guest
              </Link>
            </div>
          </div>
        </section>
      </main>

      <SiteFooter />
    </div>
  );
}
