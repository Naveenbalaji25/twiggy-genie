/**
 * Deterministic Server-Side Order Consent & Safety Gate (M4 / M5).
 *
 * SECURITY PRINCIPLE:
 *   We NEVER trust the LLM prompt alone to enforce human consent.
 *   Even if a malicious restaurant description or jailbreak tricks Gemini into
 *   calling `place_order`, `cancel_order`, or `add_to_cart({ action: 'clear' })`,
 *   this deterministic TypeScript gate blocks the call BEFORE it reaches `/mcp`.
 *
 * Rules enforced independently of the model:
 *   1. `place_order` requires a `preview_order` result saved in a PRIOR turn
 *      (never in the same turn where `preview_order` was just called).
 *   2. `place_order` requires explicit human approval — either a structured
 *      UI confirmation button action OR an unambiguous approval phrase in the
 *      latest user message (never food/cart/recommendation requests).
 *   3. Orders strictly above ₹2,000 require TWO distinct explicit user turns:
 *      - Turn N: records Step 1 (`first_confirmed_at`) only -> `SECOND_CONFIRMATION_REQUIRED`.
 *      - Turn N+1: allows Step 2 (`acknowledge_high_value: true`) ONLY after
 *        Turn N's `SECOND_CONFIRMATION_REQUIRED` state was persisted.
 *   4. At most ONE confirmation step is allowed per user turn.
 *   5. `cancel_order` and `add_to_cart({ action: 'clear' })` require explicit
 *      user cancellation/clear intent in the current turn.
 */

export interface UiApprovalPayload {
  type: "confirm_order" | "cancel_order" | "clear_cart";
  confirmationId?: string;
  orderId?: string;
  step?: 1 | 2;
  acknowledgeHighValue?: boolean;
}

export interface PersistedToolTrace {
  toolName: string;
  status: "ok" | "error" | "blocked";
  errorCode?: string | null;
  args?: Record<string, unknown>;
  outputSummary?: Record<string, unknown>;
}

export interface PriorPreviewSnapshot {
  confirmationId: string;
  requiresSecondConfirmation: boolean;
  totalInr: number | null;
  step1CompletedInPriorTurn: boolean;
}

// Only match a complete command, never a phrase inside a question or condition.
function command(text: string): string {
  if (!text || text.length > 180 || /[?\r\n]/.test(text)) return "";
  return text.trim().toLowerCase().replace(/[.!]+$/, "").replace(/\s+/g, " ")
    .replace(/^yes[!,]? /, "").replace(/^please /, "").replace(/,? please$/, "").trim();
}

export function classifyExplicitOrderApproval(text: string): boolean {
  const value = command(text);
  return /^(?:(?:i |final )?(?:confirm|approve)(?: (?:the |my |this |high-value )?order| it)?|(?:(?:confirm|go ahead) and )?place (?:the |my |this )?order|place it|go ahead|proceed(?: with (?:the )?order)?)$/.test(value)
    || /^(?:haan? )?(?:order(?: place)?|place|confirm) (?:kar do|karo|kardo)$/.test(value)
    || /^(?:(?:seri|aamam?) )?(?:order|place|confirm) (?:pannu|pannunga)$/.test(value);
}

export function classifyExplicitCancelIntent(text: string): boolean {
  return /^(?:(?:confirm )?cancel(?: (?:my |the |this )?order| it)?|(?:order )?cancel (?:kar do|karo|pannu|pannunga))$/.test(command(text));
}

export function classifyExplicitClearCartIntent(text: string): boolean {
  return /^(?:(?:clear|empty) (?:my |the )?cart|remove all(?: items)?|cart (?:clear|empty) (?:kar do|karo|pannu|pannunga))$/.test(command(text));
}

/**
 * Inspect previously persisted assistant tool traces (from earlier turns only)
 * to verify whether `confirmationId` came from a real prior `preview_order`
 * and whether Step 1 of a `> ₹2,000` order was already recorded previously.
 */
export function findPriorPreviewFromTraces(
  priorTracesByTurn: ReadonlyArray<ReadonlyArray<PersistedToolTrace>>,
  confirmationId: string
): PriorPreviewSnapshot | null {
  const target = confirmationId.trim();
  if (!target) return null;

  let foundPreview: PriorPreviewSnapshot | null = null;
  let step1Done = false;

  for (const turnTraces of priorTracesByTurn) {
    for (const trace of turnTraces) {
      if (trace.toolName === "preview_order" && trace.status === "ok") {
        const cid = typeof trace.outputSummary?.confirmation_id === "string"
          ? trace.outputSummary.confirmation_id
          : null;
        // Only the most recent successful preview can be approved.
        foundPreview = null;
        step1Done = false;
        if (cid === target) {
          foundPreview = {
            confirmationId: cid,
            requiresSecondConfirmation: Boolean(trace.outputSummary?.requires_second_confirmation),
            totalInr:
              typeof trace.outputSummary?.grand_total_inr === "number"
                ? trace.outputSummary.grand_total_inr
                : null,
            step1CompletedInPriorTurn: false,
          };
        }
      }
      if (
        foundPreview && trace.status === "error" && trace.toolName === "place_order" &&
        trace.errorCode === "SECOND_CONFIRMATION_REQUIRED" &&
        typeof trace.args?.confirmation_id === "string" &&
        trace.args.confirmation_id === target
      ) {
        step1Done = true;
      }
    }
  }

  if (!foundPreview) return null;
  return { ...foundPreview, step1CompletedInPriorTurn: step1Done };
}

export type ConsentGateDecision =
  | { allowed: true; forceAcknowledgeHighValue: boolean }
  | { allowed: false; code: string; message: string };

export interface TurnConsentState {
  confirmationStepsExecutedThisTurn: number;
  previewCalledThisTurn: boolean;
  latestUserText: string;
  uiApproval?: UiApprovalPayload;
  priorTracesByTurn: ReadonlyArray<ReadonlyArray<PersistedToolTrace>>;
}

export function evaluatePlaceOrderConsent(
  args: { confirmation_id: string; acknowledge_high_value?: boolean },
  state: TurnConsentState
): ConsentGateDecision {
  const cid = args.confirmation_id.trim();

  // Rule 4: strictly max 1 confirmation step per user turn
  if (state.confirmationStepsExecutedThisTurn >= 1) {
    return {
      allowed: false,
      code: "ONE_CONFIRMATION_STEP_PER_TURN",
      message:
        "Only one order confirmation step is allowed per user turn. Ask the user to respond explicitly in a new message before proceeding.",
    };
  }

  // Rule 1: Must reference a preview returned in an earlier persisted turn (never same turn!)
  const priorPreview = findPriorPreviewFromTraces(state.priorTracesByTurn, cid);
  if (state.previewCalledThisTurn || !priorPreview) {
    return {
      allowed: false,
      code: "PREVIEW_REQUIRED_FIRST",
      message:
        "Cannot place an order in the same turn as preview_order or without a prior saved order preview. Show the preview to the user and wait for their explicit confirmation in the next turn.",
    };
  }

  // Rule 2: Must have explicit UI approval OR unambiguous explicit approval phrase
  const hasUiConfirm =
    state.uiApproval?.type === "confirm_order" &&
    state.uiApproval.confirmationId === cid;
  const hasTextConfirm = !state.uiApproval && classifyExplicitOrderApproval(state.latestUserText);

  if (!hasUiConfirm && !hasTextConfirm) {
    return {
      allowed: false,
      code: "EXPLICIT_USER_CONSENT_REQUIRED",
      message:
        "Explicit user confirmation is required after showing the order preview. Do not treat food requests, cart updates, or questions as consent.",
    };
  }

  // Rule 3: High-value (> ₹2,000) strict 2-turn approval enforcement
  if (priorPreview.requiresSecondConfirmation) {
    if (!priorPreview.step1CompletedInPriorTurn) {
      // Even if caller/LLM passed acknowledge_high_value=true prematurely, force Step 1 ONLY!
      if (args.acknowledge_high_value === true || state.uiApproval?.step === 2) {
        return {
          allowed: false,
          code: "FIRST_CONFIRMATION_REQUIRED",
          message:
            "This order exceeds ₹2,000. Step 1 (first explicit approval) must complete in an earlier turn before Step 2.",
        };
      }
      return { allowed: true, forceAcknowledgeHighValue: false };
    }

    // Step 1 already completed in a prior turn -> allow Step 2 now
    if (
      hasUiConfirm &&
      state.uiApproval?.step === 2 &&
      state.uiApproval?.acknowledgeHighValue === true
    ) {
      return { allowed: true, forceAcknowledgeHighValue: true };
    }
    if (hasTextConfirm) {
      return { allowed: true, forceAcknowledgeHighValue: true };
    }
    return {
      allowed: false,
      code: "SECOND_CONFIRMATION_REQUIRED",
      message:
        "This high-value order exceeds ₹2,000. Ask the user to explicitly confirm a second time in this turn.",
    };
  }

  // Standard order (<= ₹2,000, including exact ₹2,000)
  return { allowed: true, forceAcknowledgeHighValue: false };
}

export function evaluateCancelOrderConsent(
  orderId: string,
  state: Pick<TurnConsentState, "latestUserText" | "uiApproval">
): ConsentGateDecision {
  const hasUiCancel =
    state.uiApproval?.type === "cancel_order" &&
    state.uiApproval.orderId === orderId.trim();
  if (hasUiCancel || (!state.uiApproval && classifyExplicitCancelIntent(state.latestUserText))) {
    return { allowed: true, forceAcknowledgeHighValue: false };
  }
  return {
    allowed: false,
    code: "CANCEL_CONFIRMATION_REQUIRED",
    message:
      "Ask the user to explicitly confirm they want to cancel this order before calling cancel_order.",
  };
}

export function evaluateClearCartConsent(
  state: Pick<TurnConsentState, "latestUserText" | "uiApproval">
): ConsentGateDecision {
  if (
    state.uiApproval?.type === "clear_cart" ||
    (!state.uiApproval && classifyExplicitClearCartIntent(state.latestUserText))
  ) {
    return { allowed: true, forceAcknowledgeHighValue: false };
  }
  return {
    allowed: false,
    code: "CLEAR_CONFIRMATION_REQUIRED",
    message:
      "Ask the user to explicitly confirm before clearing their cart.",
  };
}
