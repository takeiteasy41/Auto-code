import type { AgentRunResult } from "../core/agentTypes.js";
import {
  collectChangedFilesFromEvents,
  collectToolErrorSummaries,
  hasBlockingToolError,
} from "./taskRunEvidence.js";
import {
  persistSuccessfulTaskRun,
} from "./taskRunPersistence.js";
import {
  createPersistSuccessfulTaskRunRequest,
} from "./taskRunPersistenceRequest.js";
import {
  previewTaskRunStatusTransitionWithDefaultDetail,
  transitionTaskRunStatusWithDefaultDetail,
} from "./taskRunStatusDetail.js";
import type { TaskRunStateMachine } from "./taskRunStateMachine.js";
import type { TaskRunRequest, TaskRunResult } from "./taskRunTypes.js";
import {
  createEmptyTaskRunStructuredOutput,
  isTaskRunStructuredOutput,
} from "./taskRunOutput.js";
import type { TaskContextSurfaceSummary } from "../context/taskContextSnapshot.js";
import { buildChangeLedgerFromEvents } from "./changeLedger.js";
import {
  deriveTaskRunFailureTelemetry,
  toTaskRunStepCounts,
} from "./taskRunTelemetry.js";

export type CompleteSuccessfulTaskRunRequest = {
  request: TaskRunRequest;
  stateMachine: TaskRunStateMachine;
  result: AgentRunResult;
  taskContextSummary?: TaskContextSurfaceSummary | null;
  taskContextPrompt?: string | null;
};

export async function completeSuccessfulTaskRun(
  params: CompleteSuccessfulTaskRunRequest,
): Promise<TaskRunResult> {
  const structuredOutput = isTaskRunStructuredOutput(params.result.finalArtifact)
    ? params.result.finalArtifact
    : createEmptyTaskRunStructuredOutput();
  const structuredOutputWithTelemetry = structuredOutput.stepCounts ||
      !params.result.stepTelemetry
    ? structuredOutput
    : {
      ...structuredOutput,
      stepCounts: toTaskRunStepCounts(params.result.stepTelemetry),
    };
  const finalStatus = resolveSuccessfulTaskRunStatus({
    structuredOutput: structuredOutputWithTelemetry,
    finalSummary: params.result.finalSummary,
    events: params.result.events,
  });
  const finalSummary = resolveSuccessfulTaskRunFinalSummary({
    structuredOutput: structuredOutputWithTelemetry,
    finalStatus,
    finalSummary: params.result.finalSummary,
    events: params.result.events,
  });
  const normalizedStructuredOutput = normalizeSuccessfulTaskRunStructuredOutput({
    structuredOutput: structuredOutputWithTelemetry,
    finalStatus,
    finalSummary,
    events: params.result.events,
  });
  const normalizedStructuredOutputWithTelemetry = {
    ...normalizedStructuredOutput,
    failureTelemetry: deriveTaskRunFailureTelemetry({
      events: params.result.events,
      stepTelemetry: params.result.stepTelemetry,
      finalVerdict: normalizedStructuredOutput.finalVerdict,
      finalStatus,
    }),
  };
  const detail = buildFinalStatusDetail(
    normalizedStructuredOutputWithTelemetry,
    finalSummary,
  );
  const completedTransition =
    finalStatus === "completed"
      ? previewTaskRunStatusTransitionWithDefaultDetail(
          params.stateMachine,
          "completed",
        )
      : params.stateMachine.previewTransitionTo(finalStatus, detail);
  const persistedResult = await persistSuccessfulTaskRun(
    {
      ...createPersistSuccessfulTaskRunRequest({
        workspaceRoot: params.request.workspaceRoot,
        statusHistory: completedTransition.history,
        runtimeConfig: {
          provider: params.request.provider ?? "openai-compatible",
          modelName: params.request.modelName ?? null,
          agentMode: params.request.agentMode ?? "single",
          approvalMode: params.request.approvalMode,
          verifyMode: params.request.verifyMode ?? "auto",
        },
        result: {
          ...params.result,
          finalSummary,
          finalArtifact: normalizedStructuredOutputWithTelemetry,
        },
        taskContextPrompt: params.taskContextPrompt,
        changeLedger: buildChangeLedgerFromEvents(params.result.events),
      }),
      task: params.request.task,
      approvalMode: params.request.approvalMode,
      status: finalStatus,
      structuredOutput: normalizedStructuredOutputWithTelemetry,
      taskContextSummary: params.taskContextSummary,
      taskContextPrompt: params.taskContextPrompt,
      changeLedger: buildChangeLedgerFromEvents(params.result.events),
    },
  );

  if (finalStatus === "completed") {
    transitionTaskRunStatusWithDefaultDetail(
      params.stateMachine,
      "completed",
      completedTransition.record.timestamp,
    );
  } else {
    params.stateMachine.transitionTo(
      finalStatus,
      detail,
      completedTransition.record.timestamp,
    );
  }

  return {
    ...persistedResult,
    status: params.stateMachine.status,
    statusHistory: params.stateMachine.history,
    finalSummary,
    structuredOutput: persistedResult.structuredOutput,
    taskContextSummary: params.taskContextSummary,
    taskContextPrompt: params.taskContextPrompt,
    changeLedger: buildChangeLedgerFromEvents(params.result.events),
  };
}

export function resolveSuccessfulTaskRunStatus(params: {
  structuredOutput: ReturnType<typeof createEmptyTaskRunStructuredOutput>;
  finalSummary: string;
  events: AgentRunResult["events"];
}): "completed" | "blocked" | "failed" {
  const structuredStatus = mapStructuredOutputToTaskRunStatus(
    params.structuredOutput,
  );
  if (params.structuredOutput.finalVerdict) {
    return structuredStatus;
  }

  if (structuredStatus !== "completed") {
    return structuredStatus;
  }

  if (hasBlockingToolError(params.events)) {
    return "blocked";
  }

  return inferUnstructuredTaskRunStatusFromSummary(params.finalSummary);
}

function mapStructuredOutputToTaskRunStatus(
  structuredOutput: ReturnType<typeof createEmptyTaskRunStructuredOutput>,
): "completed" | "blocked" | "failed" {
  switch (structuredOutput.finalVerdict?.status) {
    case "blocked":
      return "blocked";
    case "failed":
      return "failed";
    default:
      return "completed";
  }
}

function buildFinalStatusDetail(
  structuredOutput: ReturnType<typeof createEmptyTaskRunStructuredOutput>,
  fallbackSummary: string,
): string {
  return structuredOutput.finalVerdict?.summary ?? fallbackSummary;
}

function inferUnstructuredTaskRunStatusFromSummary(
  summary: string,
): "completed" | "blocked" | "failed" {
  if (/\b(blocked|approval denied|denied|not allowed)\b/i.test(summary)) {
    return "blocked";
  }

  if (
    /\b(failed|failure)\b/i.test(summary) ||
    /\b(unable|could not|couldn't|did not)\b/i.test(summary) ||
    /(?:^|\n)\s*error:/i.test(summary)
  ) {
    return "failed";
  }

  return "completed";
}

export function resolveSuccessfulTaskRunFinalSummary(params: {
  structuredOutput: ReturnType<typeof createEmptyTaskRunStructuredOutput>;
  finalStatus: "completed" | "blocked" | "failed";
  finalSummary: string;
  events: AgentRunResult["events"];
}): string {
  if (params.structuredOutput.finalVerdict?.summary) {
    return params.finalSummary;
  }

  if (params.finalStatus === "completed") {
    return params.finalSummary;
  }

  if (isInferredSummaryAligned(params.finalStatus, params.finalSummary)) {
    return params.finalSummary;
  }

  const toolErrorSummary = collectToolErrorSummaries(params.events, [
    "apply_patch",
    "write_file",
    "shell",
  ])[0];
  if (params.finalStatus === "blocked") {
    return toolErrorSummary
      ? `Task is blocked: ${toolErrorSummary}`
      : "Task is blocked by the available tool or approval constraints.";
  }

  return toolErrorSummary
    ? `Task failed: ${toolErrorSummary}`
    : "Task failed based on the available tool evidence.";
}

export function normalizeSuccessfulTaskRunStructuredOutput(params: {
  structuredOutput: ReturnType<typeof createEmptyTaskRunStructuredOutput>;
  finalStatus: "completed" | "blocked" | "failed";
  finalSummary: string;
  events: AgentRunResult["events"];
}): ReturnType<typeof createEmptyTaskRunStructuredOutput> {
  if (
    params.structuredOutput.finalVerdict ||
    params.finalStatus === "completed"
  ) {
    return params.structuredOutput;
  }

  const changedFiles = collectChangedFilesFromEvents(params.events);
  const toolErrorSummaries = collectToolErrorSummaries(params.events, [
    "apply_patch",
    "write_file",
    "shell",
  ]);

  return {
    ...params.structuredOutput,
    finalVerdict: {
      status: params.finalStatus,
      summary: params.finalSummary,
      changedFiles,
      verification: "Verification was not summarized.",
      remainingRisks: [
        "This run did not return a structured final verdict; the final status was inferred from tool evidence.",
      ],
      blockingReasons:
        params.finalStatus === "blocked"
          ? toolErrorSummaries.length > 0
            ? toolErrorSummaries
            : [params.finalSummary]
          : [],
    },
  };
}

function isInferredSummaryAligned(
  status: "completed" | "blocked" | "failed",
  summary: string,
): boolean {
  switch (status) {
    case "completed":
      return !/\b(blocked|failed|failure|error|unable|could not|couldn't|did not)\b/i
        .test(summary);
    case "blocked":
      return /\b(blocked|deny|denied|not allowed)\b/i.test(summary);
    case "failed":
      return /\b(failed|failure|error|unable|could not|couldn't|did not)\b/i
        .test(summary);
  }
}
