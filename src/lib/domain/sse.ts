import type { OrderStatus } from "@/types/database";

export const TERMINAL_ORDER_STATUSES: ReadonlySet<OrderStatus> = new Set<OrderStatus>([
  "DELIVERED",
  "CANCELLED",
]);

export function buildOrderEventId(orderId: string, status: OrderStatus, eventCount: number): string {
  return `${orderId}:${status}:${eventCount}`;
}

export function formatSseEvent(params: {
  event?: string;
  id?: string;
  retryMs?: number;
  data: unknown;
}): string {
  const lines: string[] = [];
  if (params.retryMs !== undefined) lines.push(`retry: ${params.retryMs}`);
  if (params.id) lines.push(`id: ${params.id}`);
  if (params.event) lines.push(`event: ${params.event}`);
  lines.push(`data: ${JSON.stringify(params.data)}`);
  return `${lines.join("\n")}\n\n`;
}

export function isTerminalOrderStatus(status: OrderStatus): boolean {
  return TERMINAL_ORDER_STATUSES.has(status);
}
