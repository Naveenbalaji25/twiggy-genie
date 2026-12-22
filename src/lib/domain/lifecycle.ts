import type { OrderStatus } from "@/types/database";

/**
 * Serverless-compatible deterministic order lifecycle simulator (M2 / Phase 2F).
 *
 * Official flow:
 *   PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED
 * Plus CANCELLED (allowed only while PLACED or ACCEPTED; blocked once PREPARING,
 * OUT_FOR_DELIVERY, DELIVERED, or already CANCELLED).
 *
 * Why no `setInterval`? Serverless functions (Vercel Hobby) sleep between
 * requests, so background timers are unreliable. Instead, we derive elapsed
 * milestones deterministically from `created_at` whenever an order is read,
 * and persist any newly reached transitions into `order_status_events`.
 */

export const FORWARD_LIFECYCLE: readonly OrderStatus[] = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
] as const;

export const LIFECYCLE_MILESTONES_SECONDS: ReadonlyArray<{
  status: Exclude<OrderStatus, "CANCELLED">;
  afterSeconds: number;
  note: string;
}> = [
  { status: "PLACED", afterSeconds: 0, note: "Order received by Twiggy Genie." },
  { status: "ACCEPTED", afterSeconds: 30, note: "Restaurant accepted the order." },
  { status: "PREPARING", afterSeconds: 90, note: "Kitchen is preparing your dishes." },
  {
    status: "OUT_FOR_DELIVERY",
    afterSeconds: 180,
    note: "Delivery partner picked up your order.",
  },
  { status: "DELIVERED", afterSeconds: 300, note: "Order delivered. Enjoy your meal!" },
];

export const CANCELLABLE_STATUSES: ReadonlySet<OrderStatus> = new Set<OrderStatus>([
  "PLACED",
  "ACCEPTED",
]);

export function canCancelOrder(status: OrderStatus): boolean {
  return CANCELLABLE_STATUSES.has(status);
}

export function getNextForwardStatus(status: OrderStatus): OrderStatus | null {
  if (status === "CANCELLED" || status === "DELIVERED") return null;
  const idx = FORWARD_LIFECYCLE.indexOf(status);
  if (idx === -1 || idx >= FORWARD_LIFECYCLE.length - 1) return null;
  return FORWARD_LIFECYCLE[idx + 1] ?? null;
}

export interface PendingTransition {
  fromStatus: OrderStatus;
  toStatus: OrderStatus;
  note: string;
  atIso: string;
}

/**
 * Compute any forward lifecycle transitions that should have occurred by `now`
 * given an order's `created_at` and current persisted `status`.
 */
export function computePendingTransitions(
  createdAtIso: string,
  currentStatus: OrderStatus,
  now: Date = new Date()
): PendingTransition[] {
  if (currentStatus === "CANCELLED" || currentStatus === "DELIVERED") {
    return [];
  }

  const createdMs = new Date(createdAtIso).getTime();
  if (!Number.isFinite(createdMs)) return [];
  const elapsedSeconds = Math.max(0, Math.floor((now.getTime() - createdMs) / 1000));

  const currentIdx = FORWARD_LIFECYCLE.indexOf(currentStatus);
  if (currentIdx === -1) return [];

  const transitions: PendingTransition[] = [];
  let prev: OrderStatus = currentStatus;

  for (let i = currentIdx + 1; i < LIFECYCLE_MILESTONES_SECONDS.length; i++) {
    const milestone = LIFECYCLE_MILESTONES_SECONDS[i];
    if (!milestone) continue;
    if (elapsedSeconds >= milestone.afterSeconds) {
      transitions.push({
        fromStatus: prev,
        toStatus: milestone.status,
        note: milestone.note,
        atIso: new Date(createdMs + milestone.afterSeconds * 1000).toISOString(),
      });
      prev = milestone.status;
    } else {
      break;
    }
  }

  return transitions;
}

export function getEstimatedNextTransitionSeconds(
  createdAtIso: string,
  currentStatus: OrderStatus,
  now: Date = new Date()
): number | null {
  if (currentStatus === "CANCELLED" || currentStatus === "DELIVERED") {
    return null;
  }
  const currentIdx = FORWARD_LIFECYCLE.indexOf(currentStatus);
  const nextMilestone = LIFECYCLE_MILESTONES_SECONDS[currentIdx + 1];
  if (!nextMilestone) return null;

  const createdMs = new Date(createdAtIso).getTime();
  const targetMs = createdMs + nextMilestone.afterSeconds * 1000;
  return Math.max(0, Math.ceil((targetMs - now.getTime()) / 1000));
}
