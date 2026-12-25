import { NextResponse } from "next/server";
import {
  convertToModelMessages,
  createUIMessageStreamResponse,
  toUIMessageStream,
  type UIMessage,
} from "ai";
import { z } from "zod";
import {
  requireUserProfile,
  resolveAuthenticatedUser,
  withNoStore,
} from "@/lib/auth/session";
import { AppError, toErrorResponse } from "@/lib/domain/errors";
import { checkRateLimit } from "@/lib/rate-limit";
import { logAuditEvent } from "@/lib/services/audit";
import {
  getConversationMessages,
  getOrCreateConversation,
  getSoftUserPreferences,
  saveConversationTurn,
} from "@/lib/services/conversations";
import {
  evaluateCancelOrderConsent,
  evaluateClearCartConsent,
  evaluatePlaceOrderConsent,
  type PersistedToolTrace,
  type TurnConsentState,
  type UiApprovalPayload,
} from "@/lib/agent/consent-gate";
import { openMcpBridgeSession } from "@/lib/agent/mcp-bridge";
import {
  createGenieGeminiModel,
  runGenieStream,
  sanitizeAgentError,
} from "@/lib/agent/runner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const uiApprovalSchema = z.object({
  type: z.enum(["confirm_order", "cancel_order", "clear_cart"]),
  confirmationId: z.string().trim().min(1).max(200).optional(),
  orderId: z.string().trim().min(1).max(60).optional(),
  step: z.union([z.literal(1), z.literal(2)]).optional(),
  acknowledgeHighValue: z.boolean().optional(),
});

const chatRequestSchema = z.object({
  conversationId: z.string().trim().optional().nullable(),
  messages: z.array(z.record(z.string(), z.unknown())).max(60).optional(),
  uiApproval: uiApprovalSchema.optional(),
});

function extractTextFromUiMessage(msg: UIMessage | undefined): string {
  if (!msg || !Array.isArray(msg.parts)) return "";
  return msg.parts
    .filter((p): p is { type: "text"; text: string } => p.type === "text" && typeof p.text === "string")
    .map((p) => p.text)
    .join(" ")
    .trim();
}

function getLatestUserTextFromUiMessages(messages: UIMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === "user") {
      return extractTextFromUiMessage(messages[i]);
    }
  }
  return "";
}

function normalizeUiMessagesForPersistence(rawMessages: UIMessage[]): UIMessage[] {
  return rawMessages.map((m) => ({
    ...m,
    parts: Array.isArray(m.parts) ? m.parts : [],
  }));
}

function sanitizeUiApproval(raw: z.infer<typeof uiApprovalSchema> | undefined): UiApprovalPayload | undefined {
  if (!raw) return undefined;
  return {
    type: raw.type,
    confirmationId: raw.confirmationId,
    orderId: raw.orderId,
    step: raw.step,
    acknowledgeHighValue: raw.acknowledgeHighValue,
  };
}

/**
 * Authenticated Genie AI Agent endpoint (`POST /api/chat`).
 *
 * - Supports Cookie auth (browser `/chat`) and Bearer auth (automated tests / M6).
 * - Persists conversations & messages strictly per authenticated `user_id`.
 * - Communicates with `/mcp` over real Streamable HTTP using `@modelcontextprotocol/client`
 *   and a short-lived scoped Bearer token revoked cleanly on completion.
 * - Authoritative consent checks read prior persisted tool traces from Supabase
 *   (NEVER trusting client-supplied tool results as proof of preview or Step 1 approval).
 */
export async function POST(request: Request) {
  let bridgeToClose: { close: () => Promise<void> } | null = null;
  try {
    const auth = await resolveAuthenticatedUser(request);

    const limit = checkRateLimit(`chat:${auth.userId}`, 40, 60_000);
    if (!limit.allowed) {
      throw new AppError(429, "RATE_LIMITED", "Too many chat requests. Please wait a moment.", {
        retry_after_seconds: limit.retryAfterSeconds,
      });
    }

    const body: unknown = await request.json().catch(() => {
      throw new AppError(400, "INVALID_JSON", "Request body must be valid JSON.");
    });

    const parsed = chatRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(400, "VALIDATION_ERROR", "Invalid chat request payload.");
    }

    const profile = await requireUserProfile(auth.userId);
    const uiApproval = sanitizeUiApproval(parsed.data.uiApproval);
    const rawMessages = (parsed.data.messages ?? []) as unknown as UIMessage[];
    const latestUserText = getLatestUserTextFromUiMessages(rawMessages);
    const seedTitle = uiApproval
      ? `Order action: ${uiApproval.type}`
      : latestUserText || "New Order Chat";

    // Always verify conversation ownership server-side
    const conversation = await getOrCreateConversation(
      auth.userId,
      parsed.data.conversationId,
      seedTitle
    );

    // Load authoritative prior traces from DB (never trust client history for consent!)
    const [persistedMessages, preferences] = await Promise.all([
      getConversationMessages(auth.userId, conversation.id),
      getSoftUserPreferences(auth.userId),
    ]);

    const priorTracesByTurn: PersistedToolTrace[][] = persistedMessages
      .filter((m) => m.role === "assistant")
      .map((m) => m.tool_traces);

    const mcpUrl = new URL("/mcp", request.url).toString();
    const consentState: TurnConsentState = {
      confirmationStepsExecutedThisTurn: 0,
      previewCalledThisTurn: false,
      latestUserText,
      uiApproval,
      priorTracesByTurn,
    };

    // -------------------------------------------------------------------------
    // Path A: Explicit UI Approval Action (bypasses LLM completely — deterministic!)
    // Still routes through real authenticated `/mcp` Streamable HTTP + Postgres RPC!
    // -------------------------------------------------------------------------
    if (uiApproval) {
      const bridge = await openMcpBridgeSession({
        userId: auth.userId,
        mcpUrl,
        consentState,
      });
      bridgeToClose = bridge;

      try {
        if (uiApproval.type === "confirm_order") {
          const cid = uiApproval.confirmationId?.trim() ?? "";
          if (!cid) {
            throw new AppError(400, "CONFIRMATION_REQUIRED", "Missing confirmation ID.");
          }
          const decision = evaluatePlaceOrderConsent(
            {
              confirmation_id: cid,
              acknowledge_high_value: uiApproval.acknowledgeHighValue,
            },
            consentState
          );
          if (!decision.allowed) {
            throw new AppError(409, decision.code, decision.message);
          }
          consentState.confirmationStepsExecutedThisTurn += 1;

          const res = await bridge.callRawTool("place_order", {
            confirmation_id: cid,
            ...(decision.forceAcknowledgeHighValue ? { acknowledge_high_value: true } : {}),
          });

          const trace: PersistedToolTrace = {
            toolName: "place_order",
            status: res.isError ? "error" : "ok",
            errorCode: res.errorCode,
            args: {
              confirmation_id: cid,
              acknowledge_high_value: decision.forceAcknowledgeHighValue,
            },
            outputSummary: res.structuredContent,
          };

          const userActionLabel =
            uiApproval.step === 2
              ? `Final confirmation (2/2) for order preview ${cid.slice(0, 14)}…`
              : `Confirmed order preview ${cid.slice(0, 14)}…`;

          await saveConversationTurn({
            userId: auth.userId,
            conversationId: conversation.id,
            userText: userActionLabel,
            assistantText: res.text,
            assistantParts: [{ type: "text", text: res.text }],
            toolTraces: [trace],
          });

          return withNoStore(
            NextResponse.json(
              {
                conversation_id: conversation.id,
                is_error: res.isError,
                error_code: res.errorCode,
                text: res.text,
                result: res.structuredContent,
              },
              { status: res.isError ? 409 : 200 }
            )
          );
        }

        if (uiApproval.type === "cancel_order") {
          const orderId = uiApproval.orderId?.trim() ?? "";
          if (!orderId) {
            throw new AppError(400, "ORDER_ID_REQUIRED", "Missing order ID.");
          }
          const decision = evaluateCancelOrderConsent(orderId, consentState);
          if (!decision.allowed) {
            throw new AppError(409, decision.code, decision.message);
          }
          const res = await bridge.callRawTool("cancel_order", {
            order_id: orderId,
            reason: "Cancelled by user via chat interface.",
          });
          await saveConversationTurn({
            userId: auth.userId,
            conversationId: conversation.id,
            userText: `Cancel order ${orderId}`,
            assistantText: res.text,
            assistantParts: [{ type: "text", text: res.text }],
            toolTraces: [
              {
                toolName: "cancel_order",
                status: res.isError ? "error" : "ok",
                errorCode: res.errorCode,
                args: { order_id: orderId },
                outputSummary: res.structuredContent,
              },
            ],
          });
          return withNoStore(
            NextResponse.json(
              {
                conversation_id: conversation.id,
                is_error: res.isError,
                error_code: res.errorCode,
                text: res.text,
                result: res.structuredContent,
              },
              { status: res.isError ? 409 : 200 }
            )
          );
        }

        // clear_cart
        const clearDecision = evaluateClearCartConsent(consentState);
        if (!clearDecision.allowed) {
          throw new AppError(409, clearDecision.code, clearDecision.message);
        }
        const res = await bridge.callRawTool("add_to_cart", {
          action: "clear",
          confirm_clear: true,
        });
        await saveConversationTurn({
          userId: auth.userId,
          conversationId: conversation.id,
          userText: "Clear my cart",
          assistantText: res.text,
          assistantParts: [{ type: "text", text: res.text }],
          toolTraces: [
            {
              toolName: "add_to_cart",
              status: res.isError ? "error" : "ok",
              errorCode: res.errorCode,
              args: { action: "clear", confirm_clear: true },
              outputSummary: res.structuredContent,
            },
          ],
        });
        return withNoStore(
          NextResponse.json(
            {
              conversation_id: conversation.id,
              is_error: res.isError,
              error_code: res.errorCode,
              text: res.text,
              result: res.structuredContent,
            },
            { status: res.isError ? 409 : 200 }
          )
        );
      } finally {
        await bridge.close();
        bridgeToClose = null;
      }
    }

    // -------------------------------------------------------------------------
    // Path B: Streaming Conversational Turn (Vercel AI SDK v7 + Gemini + /mcp)
    // -------------------------------------------------------------------------
    if (!latestUserText) {
      throw new AppError(400, "EMPTY_MESSAGE", "Please enter a message.");
    }

    // Build model messages cleanly from validated UI messages (last 20 messages max to bound tokens)
    const boundedMessages = normalizeUiMessagesForPersistence(rawMessages.slice(-20));
    const modelMessages = await convertToModelMessages(boundedMessages);
    const { model, modelName } = createGenieGeminiModel();

    const bridge = await openMcpBridgeSession({
      userId: auth.userId,
      mcpUrl,
      consentState,
    });
    bridgeToClose = bridge;

    let streamErrorInfo: { code: string; message: string } | null = null;
    const result = runGenieStream({
      model,
      profile,
      preferences,
      messages: modelMessages,
      tools: bridge.tools,
      abortSignal: request.signal,
      onError: (err) => {
        const sanitized = sanitizeAgentError(err);
        streamErrorInfo = { code: sanitized.code, message: sanitized.message };
        console.error("[Agent Stream Error]", sanitized.code);
      },
    });

    const stream = toUIMessageStream({
      stream: result.stream,
      originalMessages: boundedMessages,
      onError: (err) => sanitizeAgentError(err).message,
      onEnd: async ({ messages: finalMessages }) => {
        try {
          const lastAssistant = [...finalMessages].reverse().find((m) => m.role === "assistant");
          const assistantText =
            extractTextFromUiMessage(lastAssistant) ||
            streamErrorInfo?.message ||
            "";
          const assistantParts = lastAssistant?.parts ?? [];

          await Promise.all([
            saveConversationTurn({
              userId: auth.userId,
              conversationId: conversation.id,
              userText: latestUserText,
              assistantText,
              assistantParts,
              toolTraces: bridge.traces,
            }),
            logAuditEvent({
              userId: auth.userId,
              actor: "agent",
              eventType: "agent_chat_turn",
              resourceType: "conversation",
              resourceId: conversation.id,
              details: {
                model: modelName,
                tool_calls: bridge.traces.length,
                blocked_calls: bridge.traces.filter((t) => t.status === "blocked").length,
                had_error: Boolean(streamErrorInfo),
              },
            }),
          ]);
        } finally {
          await bridge.close();
        }
      },
    });

    const response = createUIMessageStreamResponse({ stream });
    response.headers.set("Cache-Control", "no-store, private");
    response.headers.set("X-Conversation-Id", conversation.id);
    response.headers.set("X-Genie-Model", modelName);
    // Ownership of bridge cleanup moved into `onEnd`
    bridgeToClose = null;
    return response;
  } catch (err) {
    if (bridgeToClose) {
      await bridgeToClose.close().catch(() => {});
    }
    if (err instanceof AppError) {
      return toErrorResponse(err);
    }
    const sanitized = sanitizeAgentError(err);
    return withNoStore(
      NextResponse.json(
        { error: { code: sanitized.code, message: sanitized.message } },
        { status: sanitized.statusCode }
      )
    );
  }
}
