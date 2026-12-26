import Link from "next/link";
import { redirect } from "next/navigation";
import { AppHeader } from "@/components/AppHeader";
import { SiteFooter } from "@/components/SiteFooter";
import { getOptionalPageProfile, toHeaderUser } from "@/lib/auth/page-user";
import { listOrders } from "@/lib/services/orders";

export const dynamic = "force-dynamic";

export default async function OrdersPage() {
  const profile = await getOptionalPageProfile();
  if (!profile) {
    redirect("/login?next=/orders");
  }

  const orders = await listOrders(profile.id);

  return (
    <div className="min-h-screen bg-[var(--bg)]">
      <AppHeader user={toHeaderUser(profile)} />
      <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-widest text-[var(--accent)]">
              Order History
            </p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight text-[var(--fg)]">
              Your Orders
            </h1>
            <p className="mt-1 text-sm text-[var(--muted)]">
              Click any order for real-time SSE tracking, cancellation, or safe reordering.
            </p>
          </div>
          <Link href="/chat" className="tg-btn-primary rounded-xl px-4 py-2 text-sm font-semibold">
            New order with Genie
          </Link>
        </div>

        {orders.length === 0 ? (
          <div className="tg-card mt-8 p-10 text-center">
            <h2 className="text-lg font-bold text-[var(--fg)]">No orders yet</h2>
            <p className="mt-1 text-sm text-[var(--muted)]">
              Your placed orders will appear here with live simulated delivery tracking.
            </p>
            <Link
              href="/restaurants"
              className="tg-btn-secondary mt-5 inline-flex rounded-xl px-5 py-2.5 text-sm font-semibold"
            >
              Explore Restaurants
            </Link>
          </div>
        ) : (
          <div className="mt-6 space-y-3">
            {orders.map((order) => (
              <Link
                key={order.order_id}
                href={`/orders/${order.order_id}`}
                className="tg-card flex flex-wrap items-center justify-between gap-4 p-5 transition hover:border-[var(--accent)]"
              >
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-semibold text-[var(--muted)]">
                      {order.order_id}
                    </span>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                        order.status === "CANCELLED"
                          ? "bg-[var(--danger-soft)] text-red-800"
                          : order.status === "DELIVERED"
                            ? "bg-[var(--emerald-soft)] text-[var(--emerald)]"
                            : "bg-[var(--accent-soft)] text-[var(--accent)]"
                      }`}
                    >
                      {order.status.replaceAll("_", " ")}
                    </span>
                  </div>
                  <h2 className="mt-1 text-base font-bold text-[var(--fg)]">
                    {order.restaurant_name ?? order.restaurant_id}
                  </h2>
                  <p className="mt-0.5 text-xs text-[var(--muted)]">
                    {order.items.map((i) => `${i.quantity}× ${i.dish_name_snapshot}`).join(", ")}
                  </p>
                </div>

                <div className="text-right">
                  <p className="text-base font-bold text-[var(--fg)]">₹{order.total_inr}</p>
                  <p className="text-xs text-[var(--muted)]">
                    {new Date(order.created_at).toLocaleDateString([], {
                      day: "numeric",
                      month: "short",
                    })}
                  </p>
                  <span className="mt-1 inline-block text-xs font-semibold text-[var(--accent)]">
                    Track live →
                  </span>
                </div>
              </Link>
            ))}
          </div>
        )}
      </main>
      <SiteFooter />
    </div>
  );
}
