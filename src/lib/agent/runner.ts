import { verifiedReply, renderText } from "./verified-reply";
import {
  streamText,
  stepCountIs,
  type LanguageModel,
  type ModelMessage,
  type ToolSet,
} from "ai";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { getAiEnv, getGeminiModelName } from "@/lib/env";
import { buildGenieSystemPrompt, type SoftUserPreferences } from "@/lib/agent/prompt";
import type { ProfileRow } from "@/types/database";

export const MAX_AGENT_STEPS = 6;
export const MAX_AGENT_OUTPUT_TOKENS = 900;
export const AGENT_TIMEOUT_MS = 45_000;

/**
 * Create the configured free-tier-eligible Gemini model.
 * Default: `gemini-3.5-flash-lite` (verified live HTTP 200 with this project's key).
 * Never switches automatically to paid models or enables billing.
 */
export function createGenieGeminiModel(): { model: LanguageModel; modelName: string } {
  const aiEnv = getAiEnv();
  const modelName = getGeminiModelName();
  const google = createGoogleGenerativeAI({ apiKey: aiEnv.GEMINI_API_KEY });
  return { model: google(modelName), modelName };
}

/**
 * Map provider/stream errors to safe user-facing messages.
 * NEVER leaks API keys, bearer tokens, URLs with query strings, or stack traces.
 */
export function sanitizeAgentError(err: unknown): {
  code: string;
  statusCode: number;
  message: string;
} {
  // Inspect SDK wrappers without returning URLs, raw response bodies or error text.
  const details: string[] = [];
  let current = err;
  let status = 0;
  for (let level = 0; level < 4 && current; level++) {
    if (typeof current === "string") { details.push(current); break; }
    if (typeof current !== "object") break;
    const e = current as Record<string, unknown>;
    if (typeof e.message === "string") details.push(e.message);
    if (typeof e.statusCode === "number" && Number.isInteger(e.statusCode) &&
        e.statusCode >= 400 && e.statusCode <= 599) {
      status = e.statusCode;
      details.push(String(status));
    }
    current = e.cause ?? e.lastError;
  }
  const raw = details.join(" ");
  const lower = raw.toLowerCase();

  if (lower.includes("429") || lower.includes("quota") || lower.includes("rate limit") || lower.includes("resource_exhausted")) {
    return {
      code: "GEMINI_RATE_LIMITED",
      statusCode: 429,
      message: "Gemini free-tier quota is temporarily rate-limited. Please wait a few seconds and retry.",
    };
  }
  if (lower.includes("abort") || lower.includes("timeout") || lower.includes("timed out")) {
    return {
      code: "AGENT_TIMEOUT",
      statusCode: 504,
      message: "The assistant timed out waiting for a response. Please try a shorter request or retry.",
    };
  }
  if (lower.includes("401") || lower.includes("403") || lower.includes("api key") || lower.includes("permission")) {
    return {
      code: "GEMINI_AUTH_ERROR",
      statusCode: 502,
      message: "Gemini API authentication failed on the server. Check GEMINI_API_KEY configuration.",
    };
  }
  if (lower.includes("404") || lower.includes("not found")) {
    return {
      code: "GEMINI_MODEL_UNAVAILABLE",
      statusCode: 502,
      message: "Configured Gemini model is currently unavailable.",
    };
  }
  if (status) {
    return { code: "PROVIDER_HTTP_" + status, statusCode: 502,
      message: "The AI provider returned HTTP " + status + ". No automatic retry was made." };
  }
  return {
    code: "AGENT_ERROR",
    statusCode: 502,
    message: "Genie ran into a temporary AI error. Please retry in a moment.",
  };
}

export function runGenieStream(params: {
  latestUserText?: string;
  model: LanguageModel;
  profile: ProfileRow;
  preferences?: SoftUserPreferences | null;
  messages: ModelMessage[];
  tools: ToolSet;
  abortSignal?: AbortSignal;
  onError?: (err: unknown) => void;
}) {
  const timeoutSignal = AbortSignal.timeout(AGENT_TIMEOUT_MS);
  const combinedSignal = params.abortSignal
    ? AbortSignal.any([params.abortSignal, timeoutSignal])
    : timeoutSignal;

  const instructions = buildGenieSystemPrompt(params.profile, params.preferences);
  return streamText({
    model: params.model,
    instructions,
    // A final tool-only step can exhaust the loop without a visible answer.
    prepareStep: ({ stepNumber, steps }) => {
      const reply = verifiedReply(params.latestUserText ?? "", steps);
      if (reply) return { model: renderText(reply), toolChoice: "none" };
      return stepNumber < MAX_AGENT_STEPS - 1 ? {} : {
      // Gemini needs the declarations to serialize the explicit NONE mode.
      toolChoice: "none",
      instructions: instructions + "\nFinal step. Reply in text using verified results only. If a task is unfinished, explain what remains. Do not claim an unverified action succeeded.",
    };
    },
    messages: params.messages,
    tools: params.tools,
    stopWhen: stepCountIs(MAX_AGENT_STEPS),
    maxOutputTokens: MAX_AGENT_OUTPUT_TOKENS,
    maxRetries: 0,
    temperature: 0.2,
    abortSignal: combinedSignal,
    onError: ({ error }) => {
      params.onError?.(error);
    },
  });
}
