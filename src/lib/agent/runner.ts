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
  const raw = err instanceof Error ? err.message : String(err ?? "Unknown error");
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
  return {
    code: "AGENT_ERROR",
    statusCode: 502,
    message: "Genie ran into a temporary AI error. Please retry in a moment.",
  };
}

export function runGenieStream(params: {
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

  return streamText({
    model: params.model,
    instructions: buildGenieSystemPrompt(params.profile, params.preferences),
    messages: params.messages,
    tools: params.tools,
    stopWhen: stepCountIs(MAX_AGENT_STEPS),
    maxOutputTokens: MAX_AGENT_OUTPUT_TOKENS,
    temperature: 0.2,
    abortSignal: combinedSignal,
    onError: ({ error }) => {
      params.onError?.(error);
    },
  });
}
