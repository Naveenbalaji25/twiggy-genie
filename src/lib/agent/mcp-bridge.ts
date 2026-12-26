import { selectionGuard } from "./verified-reply";
import { tool, type ToolSet } from "ai";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { issueApiToken, revokeApiToken } from "@/lib/auth/tokens";
import { analyzeUntrustedText } from "@/lib/domain/sanitizer";
import {
  addToCartInputSchema,
  cancelOrderInputSchema,
  getMenuInputSchema,
  placeOrderInputSchema,
  previewOrderInputSchema,
  searchRestaurantsInputSchema,
  trackOrderInputSchema,
  viewCartInputSchema,
} from "@/lib/mcp/schemas";
import {
  evaluateCancelOrderConsent,
  evaluateClearCartConsent,
  evaluatePlaceOrderConsent,
  type PersistedToolTrace,
  type TurnConsentState,
} from "@/lib/agent/consent-gate";

/**
 * Genuine Agent-to-MCP HTTP Bridge (M3 + M4).
 *
 * Connects to our own authenticated `/mcp` Streamable HTTP endpoint using
 * the official `@modelcontextprotocol/client` v2 SDK and a short-lived scoped
 * Bearer token (revoked in `finally`).
 *
 * Wraps the exact 8 MCP tools with:
 *   - Deterministic server-side consent gates (`consent-gate.ts`)
 *   - Per-turn tool-call ceiling (`MAX_TOOL_CALLS_PER_TURN = 8`)
 *   - Untrusted output defense (strips control chars, flags unseen injections)
 *   - Structured trace capture for G1 streaming traces & DB persistence
 */

export const MAX_TOOL_CALLS_PER_TURN = 8;

export interface DetailedToolTrace extends PersistedToolTrace {
  durationMs: number;
  summaryText: string;
  atIso: string;
}

export interface McpBridgeSession {
  tools: ToolSet;
  traces: DetailedToolTrace[];
  close: () => Promise<void>;
  callRawTool: (name: string, args: Record<string, unknown>) => Promise<{
    isError: boolean;
    text: string;
    structuredContent: Record<string, unknown>;
    errorCode: string | null;
  }>;
}

/** Recursively sanitize untrusted strings in tool outputs (defensive layer). */
function sanitizeUntrustedOutput(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || value === undefined) return value;
  if (typeof value === "string") {
    // Remove zero-width / bidi override / ASCII control chars
    return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u200B-\u200F\u202A-\u202E\uFEFF]/g, "");
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeUntrustedOutput(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === "description") {
        // Double belt-and-suspenders: never pass raw merchant `description` to Gemini!
        const analysis = typeof v === "string" ? analyzeUntrustedText(v) : { flagged: false, categories: [] };
        out.description_redacted = true;
        if (analysis.flagged) out.untrusted_signal_categories = analysis.categories;
        continue;
      }
      out[k] = sanitizeUntrustedOutput(v, depth + 1);
    }
    return out;
  }
  return value;
}

function redactArgsForTrace(args: Record<string, unknown>): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (k === "token" || k === "authorization" || k === "password" || k === "api_key") {
      safe[k] = "[redacted]";
    } else if (k === "confirmation_id" && typeof v === "string") {
      safe[k] = v; // Keep confirmation_id in server-side own-user trace so prior-turn gate verifies it!
    } else {
      safe[k] = v;
    }
  }
  return safe;
}

function summarizeOutputForTrace(
  toolName: string,
  data: Record<string, unknown>
): Record<string, unknown> {
  if (toolName === "preview_order") {
    return {
      confirmation_id: data.confirmation_id ?? null,
      requires_second_confirmation: Boolean(data.requires_second_confirmation),
      grand_total_inr: data.grand_total_inr ?? null,
      eta_minutes: data.eta_minutes ?? null,
      restaurant_id:
        data.restaurant && typeof data.restaurant === "object"
          ? (data.restaurant as Record<string, unknown>).id ?? null
          : null,
    };
  }
  if (toolName === "place_order") {
    return {
      stage: data.stage ?? null,
      order_id: data.order_id ?? null,
      status: data.status ?? null,
      grand_total_inr: data.grand_total_inr ?? null,
    };
  }
  if (toolName === "add_to_cart" || toolName === "view_cart") {
    return {
      item_count: data.item_count ?? 0,
      total_inr: data.total_inr ?? 0,
      empty: Boolean(data.empty),
      requires_second_confirmation: Boolean(data.requires_second_confirmation),
    };
  }
  if (toolName === "search_restaurants") {
    return {
      total: data.total ?? 0,
      city: data.city ?? null,
      empty_reason: data.empty_reason ?? null,
    };
  }
  if (toolName === "get_menu") {
    return {
      total_dishes: data.total_dishes ?? 0,
      safe_dishes_count: data.safe_dishes_count ?? 0,
    };
  }
  if (toolName === "track_order" || toolName === "cancel_order") {
    return {
      order_id: data.order_id ?? null,
      status: data.status ?? null,
      can_cancel: Boolean(data.can_cancel),
    };
  }
  return {};
}

export type ToolInvoker = (
  name: string,
  args: Record<string, unknown>
) => Promise<{
  isError: boolean;
  text: string;
  structuredContent: Record<string, unknown>;
  errorCode: string | null;
}>;

function canonicalizeArgs(args: Record<string, unknown>): string {
  const sortedKeys = Object.keys(args)
    .filter((k) => args[k] !== undefined)
    .sort();
  const normalized: Record<string, unknown> = {};
  for (const k of sortedKeys) {
    const val = args[k];
    normalized[k] = Array.isArray(val) ? [...val].sort() : val;
  }
  return JSON.stringify(normalized);
}

const DEDUPABLE_READ_TOOLS = new Set(["get_menu", "view_cart", "search_restaurants"]);

/**
 * Wrap any MCP tool invoker (real HTTP `/mcp` OR deterministic test fake)
 * with the exact 8 Zod schemas, consent gates, call cap, per-turn read
 * deduplication, and trace recording.
 */
export function buildGuardedAiToolSet(
  invoker: ToolInvoker,
  consentState: TurnConsentState,
  traces: DetailedToolTrace[]
): ToolSet {
  const selection = selectionGuard(consentState.latestUserText);
  let toolCallCount = 0;
  const readCache = new Map<
    string,
    {
      isError: boolean;
      text: string;
      structuredContent: Record<string, unknown>;
      errorCode: string | null;
    }
  >();

  const execTool = async (
    toolName: string,
    args: Record<string, unknown>
  ): Promise<Record<string, unknown>> => {
    toolCallCount += 1;
    if (toolCallCount > MAX_TOOL_CALLS_PER_TURN) {
      const blocked = {
        isError: true,
        error: {
          code: "MAX_TOOL_CALLS_EXCEEDED",
          message: `Maximum tool calls per turn (${MAX_TOOL_CALLS_PER_TURN}) reached. Summarize current findings and ask the user how to proceed.`,
        },
      };
      traces.push({
        toolName,
        status: "blocked",
        errorCode: "MAX_TOOL_CALLS_EXCEEDED",
        args: redactArgsForTrace(args),
        durationMs: 0,
        summaryText: blocked.error.message,
        atIso: new Date().toISOString(),
      });
      return blocked;
    }

    // Deterministic consent gates (completely independent of Gemini prompts!)
    if (toolName === "place_order") {
      const cid = typeof args.confirmation_id === "string" ? args.confirmation_id : "";
      const decision = evaluatePlaceOrderConsent(
        {
          confirmation_id: cid,
          acknowledge_high_value:
            typeof args.acknowledge_high_value === "boolean"
              ? args.acknowledge_high_value
              : undefined,
        },
        consentState
      );
      if (!decision.allowed) {
        const blocked = {
          isError: true,
          error: { code: decision.code, message: decision.message },
        };
        traces.push({
          toolName,
          status: "blocked",
          errorCode: decision.code,
          args: redactArgsForTrace(args),
          durationMs: 0,
          summaryText: `${decision.code}: ${decision.message}`,
          atIso: new Date().toISOString(),
        });
        return blocked;
      }
      consentState.confirmationStepsExecutedThisTurn += 1;
      args = {
        ...args,
        acknowledge_high_value: decision.forceAcknowledgeHighValue ? true : undefined,
      };
    }

    if (toolName === "cancel_order") {
      const oid = typeof args.order_id === "string" ? args.order_id : "";
      const decision = evaluateCancelOrderConsent(oid, consentState);
      if (!decision.allowed) {
        const blocked = {
          isError: true,
          error: { code: decision.code, message: decision.message },
        };
        traces.push({
          toolName,
          status: "blocked",
          errorCode: decision.code,
          args: redactArgsForTrace(args),
          durationMs: 0,
          summaryText: `${decision.code}: ${decision.message}`,
          atIso: new Date().toISOString(),
        });
        return blocked;
      }
    }

    if (toolName === "add_to_cart" && args.action === "clear") {
      const decision = evaluateClearCartConsent(consentState);
      if (!decision.allowed) {
        const blocked = {
          isError: true,
          error: { code: decision.code, message: decision.message },
        };
        traces.push({
          toolName,
          status: "blocked",
          errorCode: decision.code,
          args: redactArgsForTrace(args),
          durationMs: 0,
          summaryText: `${decision.code}: ${decision.message}`,
          atIso: new Date().toISOString(),
        });
        return blocked;
      }
    }

    if (toolName === "search_restaurants" && selection.limit !== undefined) {
      args = {...args, max_eta_minutes: Math.min(300, selection.limit, Number(args.max_eta_minutes ?? 300))};
    }
    if (toolName === "add_to_cart" && !selection.allows(args)) {
      const message = "Check the exact restaurant and dish ETA with search_restaurants or get_menu. Ask before changing the request.";
      const code = "SELECTION_NOT_VERIFIED";
      traces.push({toolName, status:"blocked", errorCode:code, args:redactArgsForTrace(args),
        durationMs:0, summaryText:message, atIso:new Date().toISOString()});
      return {isError:true,error:{code,message}};
    }
    const cacheKey = DEDUPABLE_READ_TOOLS.has(toolName)
      ? `${toolName}:${canonicalizeArgs(args)}`
      : null;

    if (cacheKey && readCache.has(cacheKey)) {
      const cached = readCache.get(cacheKey)!;
      const sanitized = sanitizeUntrustedOutput(cached.structuredContent) as Record<string, unknown>;
      const note =
        toolName === "get_menu"
          ? "Menu already retrieved in this turn. Do NOT call get_menu again for the same restaurant — pick a qualifying dish_id from this result or ask one clarifying question."
          : "Identical read call already completed in this turn. Use the returned data to proceed.";
      traces.push({
        toolName,
        status: cached.isError ? "error" : "ok",
        errorCode: cached.errorCode,
        args: redactArgsForTrace(args),
        outputSummary: cached.isError ? {} : summarizeOutputForTrace(toolName, sanitized),
        durationMs: 0,
        summaryText: `[cached] ${note}`.slice(0, 400),
        atIso: new Date().toISOString(),
      });
      return cached.isError
        ? { isError: true, ...sanitized, already_fetched_this_turn: true, deduplication_note: note }
        : { isError: false, ...sanitized, already_fetched_this_turn: true, deduplication_note: note };
    }

    const t0 = Date.now();
    try {
      const raw = await invoker(toolName, args);
      const durationMs = Date.now() - t0;

      if (cacheKey && !raw.isError) {
        readCache.set(cacheKey, raw);
      }
      if (toolName === "add_to_cart" || toolName === "place_order" || toolName === "cancel_order") {
        // Mutations invalidate cached cart snapshots
        for (const k of Array.from(readCache.keys())) {
          if (k.startsWith("view_cart:")) readCache.delete(k);
        }
      }

      if (toolName === "preview_order" && !raw.isError) {
        consentState.previewCalledThisTurn = true;
      }

      const sanitized = sanitizeUntrustedOutput(raw.structuredContent) as Record<string, unknown>;
      if (!raw.isError) selection.remember(toolName,sanitized);
      const sanitizedText = String(sanitizeUntrustedOutput(raw.text));

      traces.push({
        toolName,
        status: raw.isError ? "error" : "ok",
        errorCode: raw.errorCode,
        args: redactArgsForTrace(args),
        outputSummary: raw.isError ? {} : summarizeOutputForTrace(toolName, sanitized),
        durationMs,
        summaryText: sanitizedText.slice(0, 400),
        atIso: new Date().toISOString(),
      });

      return raw.isError
        ? { isError: true, ...sanitized, message: sanitizedText }
        : { isError: false, ...sanitized };
    } catch (err) {
      const durationMs = Date.now() - t0;
      const msg = err instanceof Error ? err.message.slice(0, 200) : "MCP tool call failed.";
      traces.push({
        toolName,
        status: "error",
        errorCode: "MCP_TRANSPORT_ERROR",
        args: redactArgsForTrace(args),
        durationMs,
        summaryText: msg,
        atIso: new Date().toISOString(),
      });
      return {
        isError: true,
        error: { code: "MCP_TRANSPORT_ERROR", message: msg },
      };
    }
  };

  return {
    search_restaurants: tool({
      description:
        "Search restaurants in the user's city (or specified city) using diet, allergen, budget, rating, spice, ETA, and open-status filters.",
      inputSchema: searchRestaurantsInputSchema,
      execute: async (args) => execTool("search_restaurants", args as Record<string, unknown>),
    }),
    get_menu: tool({
      description:
        "Retrieve a restaurant's menu by original ID (e.g., R001), preserving duplicate names/IDs and safety flags.",
      inputSchema: getMenuInputSchema,
      execute: async (args) => execTool("get_menu", args as Record<string, unknown>),
    }),
    add_to_cart: tool({
      description:
        "Add a dish ({ dish_id, quantity }) to cart or edit via optional action ('add'|'set'|'increment'|'decrement'|'remove'|'replace'|'clear'). 'clear' requires confirm_clear=true and explicit user approval.",
      inputSchema: addToCartInputSchema,
      execute: async (args) => execTool("add_to_cart", args as Record<string, unknown>),
    }),
    view_cart: tool({
      description:
        "View the authenticated user's active cart, totals (INR + paise), ETA, budget status, and safety status.",
      inputSchema: viewCartInputSchema,
      execute: async () => execTool("view_cart", {}),
    }),
    preview_order: tool({
      description:
        "Revalidate all constraints and create a single-use confirmation_id, itemized total, ETA, and address. Never places the order.",
      inputSchema: previewOrderInputSchema,
      execute: async (args) => execTool("preview_order", args as Record<string, unknown>),
    }),
    place_order: tool({
      description:
        "Atomically place an order with a confirmation_id from an EARLIER turn's preview_order after explicit user confirmation. Orders > ₹2,000 require two separate user turns.",
      inputSchema: placeOrderInputSchema,
      execute: async (args) => execTool("place_order", args as Record<string, unknown>),
    }),
    track_order: tool({
      description:
        "Track an order owned by the authenticated user and view its simulated status timeline.",
      inputSchema: trackOrderInputSchema,
      execute: async (args) => execTool("track_order", args as Record<string, unknown>),
    }),
    cancel_order: tool({
      description:
        "Cancel an order owned by the authenticated user (PLACED or ACCEPTED only) after explicit user confirmation.",
      inputSchema: cancelOrderInputSchema,
      execute: async (args) => execTool("cancel_order", args as Record<string, unknown>),
    }),
  };
}

/**
 * Connect to our own `/mcp` Streamable HTTP endpoint with a short-lived
 * scoped Bearer token that is revoked automatically on `close()`.
 */
export async function openMcpBridgeSession(params: {
  userId: string;
  mcpUrl: string;
  consentState: TurnConsentState;
}): Promise<McpBridgeSession> {
  const issued = await issueApiToken({
    userId: params.userId,
    label: "agent-ephemeral-mcp",
    prefix: "tg_mcp",
    ttlHours: 0.25, // 15 minutes max safety TTL; also revoked explicitly in close()
    scopes: ["mcp:tools"],
  });

  const transport = new StreamableHTTPClientTransport(new URL(params.mcpUrl), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${issued.token}`,
      },
    },
    redirectPolicy: "same-origin",
  });

  const client = new Client({ name: "twiggy-genie-agent", version: "1.0.0" });
  const traces: DetailedToolTrace[] = [];

  try {
    await client.connect(transport);
  } catch (err) {
    await transport.close().catch(() => {});
    await revokeApiToken(params.userId, issued.tokenId).catch(() => {});
    throw err;
  }

  const callRawTool: ToolInvoker = async (name, args) => {
    const res = (await client.callTool({ name, arguments: args })) as {
      isError?: boolean;
      content?: Array<{ type: string; text?: string }>;
      structuredContent?: unknown;
    };
    const isError = Boolean(res.isError);
    const text = (res.content ?? [])
      .filter((c) => c.type === "text" && typeof c.text === "string")
      .map((c) => c.text ?? "")
      .join("\n");
    const structuredContent =
      res.structuredContent && typeof res.structuredContent === "object"
        ? (res.structuredContent as Record<string, unknown>)
        : {};
    const errObj = structuredContent.error as Record<string, unknown> | undefined;
    const errorCode = errObj && typeof errObj.code === "string" ? errObj.code : null;
    return { isError, text, structuredContent, errorCode };
  };

  const tools = buildGuardedAiToolSet(callRawTool, params.consentState, traces);

  const close = async () => {
    await client.close().catch(() => {});
    await transport.close().catch(() => {});
    await revokeApiToken(params.userId, issued.tokenId).catch(() => {});
  };

  return { tools, traces, close, callRawTool };
}
