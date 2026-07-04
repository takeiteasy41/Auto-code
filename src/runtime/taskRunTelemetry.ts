import type { AgentRunStepTelemetry } from "../core/agentTypes.js";
import type {
  RunVerdict,
  TaskRunFailureTelemetry,
  TaskRunStepCounts,
} from "./taskRunOutput.js";
import type { SessionEvent } from "./sessionStore.js";
import {
  collectShellCommandEvidence,
  hasWorkspaceWriteEvidence,
} from "./taskRunEvidence.js";

export function toTaskRunStepCounts(
  telemetry: AgentRunStepTelemetry | null | undefined,
): TaskRunStepCounts | null {
  if (!telemetry) {
    return null;
  }

  return {
    productive_step_count: telemetry.productiveStepCount,
    recovery_step_count: telemetry.recoveryStepCount,
    max_productive_steps: telemetry.maxProductiveSteps,
    max_recovery_steps: telemetry.maxRecoverySteps,
  };
}

export function createEmptyTaskRunFailureTelemetry(): TaskRunFailureTelemetry {
  return {
    protocol_error: false,
    tool_backend_error: false,
    model_transport_error: false,
    verification_missing: false,
    verification_failed: false,
    write_evidence_missing: false,
    step_limit_reached: false,
  };
}

export function deriveTaskRunFailureTelemetry(params: {
  events: readonly SessionEvent[];
  stepTelemetry?: AgentRunStepTelemetry | null;
  finalVerdict?: RunVerdict | null;
  finalStatus?: "completed" | "blocked" | "failed";
  error?: unknown;
}): TaskRunFailureTelemetry {
  const telemetry = createEmptyTaskRunFailureTelemetry();
  const combinedSummary = [
    params.finalVerdict?.summary ?? "",
    params.finalVerdict?.verification ?? "",
  ]
    .filter((value) => value.trim().length > 0)
    .join("\n");
  const shellEvidence = collectShellCommandEvidence(params.events);

  telemetry.protocol_error =
    (params.stepTelemetry?.protocolErrorCount ?? 0) > 0 ||
    params.events.some((event) =>
      event.role === "tool" && event.content.includes("Tool protocol")
    );
  telemetry.model_transport_error = isModelTransportError(params.error);
  telemetry.tool_backend_error =
    !telemetry.model_transport_error &&
    (
      (params.stepTelemetry?.toolBackendErrorCount ?? 0) > 0 ||
      params.events.some((event) =>
        event.role === "tool" &&
        /spawn\s+(?:eperm|eacces|enoent)|access is denied|failed to run|tool execution failed/i
          .test(event.content)
      )
    );
  telemetry.verification_missing =
    isVerificationMissingSummary(combinedSummary) ||
    (
      params.finalStatus === "blocked" &&
      hasWorkspaceWriteEvidence(params.events) &&
      shellEvidence.length === 0
    );
  telemetry.verification_failed =
    isVerificationFailedSummary(combinedSummary) ||
    shellEvidence.some((entry) => !entry.ok);
  telemetry.write_evidence_missing =
    isWriteEvidenceMissingSummary(combinedSummary);
  telemetry.step_limit_reached = isStepLimitReached(params.error);

  return telemetry;
}

function isVerificationMissingSummary(summary: string): boolean {
  return /required verification command was not executed|missing required verification command|without shell verification|required verification could not be planned/i
    .test(summary);
}

function isVerificationFailedSummary(summary: string): boolean {
  return /verification command failed/i.test(summary);
}

function isWriteEvidenceMissingSummary(summary: string): boolean {
  return /no write-tool evidence was produced|missing write-tool evidence/i.test(
    summary,
  );
}

function isStepLimitReached(error: unknown): boolean {
  if (!error) {
    return false;
  }

  if (
    typeof error === "object" &&
    error !== null &&
    "failureKind" in error &&
    (error as { failureKind?: unknown }).failureKind === "step-limit-reached"
  ) {
    return true;
  }

  const message = error instanceof Error ? error.message : String(error);
  return /\bstep limit\b/i.test(message);
}

function isModelTransportError(error: unknown): boolean {
  if (!error) {
    return false;
  }

  if (
    typeof error === "object" &&
    error !== null &&
    "failureKind" in error &&
    (error as { failureKind?: unknown }).failureKind === "model-transport-error"
  ) {
    return true;
  }

  const message = error instanceof Error ? error.message : String(error);
  return /model network request failed|model request failed|model returned empty content/i
    .test(message);
}
