import { resolveAuthenticatedUser } from "@/lib/auth/session";
import { toErrorResponse } from "@/lib/domain/errors";
import {
  buildOrderEventId,
  formatSseEvent,
  isTerminalOrderStatus,
} from "@/lib/domain/sse";
import { trackOrder } from "@/lib/services/orders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const POLL_INTERVAL_MS = 3_000;
const HEARTBEAT_EVERY_TICKS = 3; // ~9s keep-alive comments
const MAX_STREAM_DURATION_MS = 50_000; // safely below 60s serverless timeout

function sleepWithAbort(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * G3 — Genuine Server-Sent Events (SSE) stream for live simulated order tracking.
 *
 * Security:
 *   - Cookie OR `Authorization: Bearer <token>` auth required.
 *   - Ownership verified via `trackOrder()` BEFORE opening the SSE response
 *     so unauthenticated/cross-user requests cleanly fail with 401/403/404.
 *   - Emits `id:` for deduplication (`Last-Event-ID`), heartbeat comments,
 *     terminal close on DELIVERED/CANCELLED, and clean `reconnect` close at 50s
 *     for Vercel serverless compatibility.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await resolveAuthenticatedUser(request);
    const { id } = await context.params;
    const url = new URL(request.url);
    const lastEventIdParam =
      request.headers.get("last-event-id")?.trim() ||
      url.searchParams.get("lastEventId")?.trim() ||
      null;

    // Authorize + fetch initial authoritative snapshot before starting stream
    const initialSnapshot = await trackOrder(auth.userId, id);
    const encoder = new TextEncoder();
    const startedAt = Date.now();

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (chunk: string) => {
          try {
            controller.enqueue(encoder.encode(chunk));
          } catch {
            // Client already disconnected
          }
        };

        let lastEmittedId: string | null = lastEventIdParam;
        let current = initialSnapshot;
        let ticks = 0;

        // Tell EventSource how quickly to reconnect after window close
        send("retry: 3000\n\n");

        const initialEventId = buildOrderEventId(
          current.order_id,
          current.status,
          current.events.length
        );
        if (initialEventId !== lastEmittedId) {
          send(
            formatSseEvent({
              event: "status",
              id: initialEventId,
              data: {
                ...current,
                event_id: initialEventId,
                simulated: true,
              },
            })
          );
          lastEmittedId = initialEventId;
        }

        if (isTerminalOrderStatus(current.status)) {
          send(
            formatSseEvent({
              event: "done",
              data: {
                order_id: current.order_id,
                status: current.status,
                terminal: true,
                simulated: true,
              },
            })
          );
          controller.close();
          return;
        }

        while (!request.signal.aborted) {
          if (Date.now() - startedAt >= MAX_STREAM_DURATION_MS) {
            send(
              formatSseEvent({
                event: "reconnect",
                data: {
                  order_id: current.order_id,
                  reason: "stream_window_elapsed",
                },
              })
            );
            break;
          }

          const keepGoing = await sleepWithAbort(POLL_INTERVAL_MS, request.signal);
          if (!keepGoing || request.signal.aborted) break;

          ticks += 1;
          try {
            current = await trackOrder(auth.userId, id);
          } catch {
            send(
              formatSseEvent({
                event: "error",
                data: { message: "Unable to refresh order status. Retrying shortly." },
              })
            );
            break;
          }

          const eventId = buildOrderEventId(
            current.order_id,
            current.status,
            current.events.length
          );

          if (eventId !== lastEmittedId) {
            send(
              formatSseEvent({
                event: "status",
                id: eventId,
                data: {
                  ...current,
                  event_id: eventId,
                  simulated: true,
                },
              })
            );
            lastEmittedId = eventId;
          } else if (ticks % HEARTBEAT_EVERY_TICKS === 0) {
            send(`: heartbeat ${new Date().toISOString()}\n\n`);
          }

          if (isTerminalOrderStatus(current.status)) {
            send(
              formatSseEvent({
                event: "done",
                data: {
                  order_id: current.order_id,
                  status: current.status,
                  terminal: true,
                  simulated: true,
                },
              })
            );
            break;
          }
        }

        try {
          controller.close();
        } catch {
          // already closed
        }
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-store, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
