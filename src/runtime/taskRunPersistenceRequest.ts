import type {
  PersistFailedTaskRunRequest,
  PersistSuccessfulTaskRunRequest,
  TaskRunFailureContext,
} from "./taskRunTypes.js";
import type { TaskRunStatusRecord } from "./taskRunStateMachine.js";
import type { AgentRunResult } from "../core/agentTypes.js";
import type { TaskContextSurfaceSummary } from "../context/taskContextSnapshot.js";
import { isTaskRunStructuredOutput } from "./taskRunOutput.js";
import type { TaskRunRuntimeConfig } from "./taskRunOutput.js";
import type { PersistedChangeLedger } from "./changeLedger.js";

export type CreatePersistSuccessfulTaskRunRequest = {
  workspaceRoot: string;
  statusHistory: readonly TaskRunStatusRecord[];
  result: AgentRunResult;
  runtimeConfig?: TaskRunRuntimeConfig | null;
  taskContextSummary?: TaskContextSurfaceSummary | null;
  taskContextPrompt?: string | null;
  changeLedger?: PersistedChangeLedger | null;
};

export type CreatePersistFailedTaskRunRequest = TaskRunFailureContext & {
  statusHistory: readonly TaskRunStatusRecord[];
  taskContextSummary?: TaskContextSurfaceSummary | null;
  taskContextPrompt?: string | null;
};

export function createPersistSuccessfulTaskRunRequest(
  request: CreatePersistSuccessfulTaskRunRequest,
): PersistSuccessfulTaskRunRequest {
  return {
    task: request.result.events.find((event) => event.role === "user")?.content ?? "",
    workspaceRoot: request.workspaceRoot,
    runtimeConfig: request.runtimeConfig ?? null,
    status: "completed",
    statusHistory: request.statusHistory,
    finalSummary: request.result.finalSummary,
    events: request.result.events,
    structuredOutput: isTaskRunStructuredOutput(request.result.finalArtifact)
      ? request.result.finalArtifact
      : null,
    taskContextSummary: request.taskContextSummary,
    taskContextPrompt: request.taskContextPrompt,
    changeLedger: request.changeLedger,
  };
}

export function createPersistFailedTaskRunRequest(
  request: CreatePersistFailedTaskRunRequest,
): PersistFailedTaskRunRequest {
  return {
    request: request.request,
    statusHistory: request.statusHistory,
    error: request.error,
    taskContextSummary: request.taskContextSummary,
    taskContextPrompt: request.taskContextPrompt,
  };
}
