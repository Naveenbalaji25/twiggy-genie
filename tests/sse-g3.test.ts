import { describe, expect, it } from "vitest";
import {
  buildOrderEventId,
  formatSseEvent,
  isTerminalOrderStatus,
} from "@/lib/domain/sse";

describe("G3 Server-Sent Events formatting & lifecycle helpers", () => {
  it("formats SSE frames with event, id, retry, and JSON payload terminated by double newline", () => {
    const frame = formatSseEvent({
      event: "status",
      id: buildOrderEventId("ORD-ABC", "PREPARING", 3),
      retryMs: 3000,
      data: { status: "PREPARING", simulated: true },
    });
    expect(frame).toBe(
      'retry: 3000\nid: ORD-ABC:PREPARING:3\nevent: status\ndata: {"status":"PREPARING","simulated":true}\n\n'
    );
  });

  it("generates unique event IDs across transitions for Last-Event-ID deduplication", () => {
    const id1 = buildOrderEventId("ORD-1", "PLACED", 1);
    const id2 = buildOrderEventId("ORD-1", "ACCEPTED", 2);
    expect(id1).not.toBe(id2);
  });

  it("identifies terminal order states accurately", () => {
    expect(isTerminalOrderStatus("DELIVERED")).toBe(true);
    expect(isTerminalOrderStatus("CANCELLED")).toBe(true);
    expect(isTerminalOrderStatus("PLACED")).toBe(false);
    expect(isTerminalOrderStatus("ACCEPTED")).toBe(false);
    expect(isTerminalOrderStatus("PREPARING")).toBe(false);
    expect(isTerminalOrderStatus("OUT_FOR_DELIVERY")).toBe(false);
  });
});
