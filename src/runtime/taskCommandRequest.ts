import type { SessionEvent } from "./sessionStore.js";
import type { TaskRunRequest } from "./taskRunTypes.js";
import type { VerifyMode } from "./taskRunOutput.js";

export type CreateTaskCommandRequest = {
  task: string;
  workspaceRoot: string;
  runId?: TaskRunRequest["runId"];
  provider?: TaskRunRequest["provider"];
  modelName?: TaskRunRequest["modelName"];
  approvalMode: TaskRunRequest["approvalMode"];
  verifyMode?: VerifyMode;
  agentMode?: TaskRunRequest["agentMode"];
  maxSteps?: number;
  maxRecoverySteps?: number;
  focusPath?: string;
  disableFocusProjectBias?: boolean;
  disableDependencySymbolContext?: boolean;
  refreshContext?: boolean;
  priorEvents?: readonly SessionEvent[];
  onEvent?: TaskRunRequest["onEvent"];
  onStatusChange?: TaskRunRequest["onStatusChange"];
};

export function createTaskCommandRequest(
  request: CreateTaskCommandRequest,
): TaskRunRequest {
  return {
    task: request.task,
    workspaceRoot: request.workspaceRoot,
    runId: request.runId,
    provider: request.provider,
    modelName: request.modelName,
    approvalMode: request.approvalMode,
    verifyMode: request.verifyMode,
    agentMode: request.agentMode,
    maxSteps: request.maxSteps,
    maxRecoverySteps: request.maxRecoverySteps,
    focusPath: request.focusPath,
    disableFocusProjectBias: request.disableFocusProjectBias,
    disableDependencySymbolContext:
      request.disableDependencySymbolContext,
    forceRefreshContext: request.refreshContext,
    priorEvents: request.priorEvents,
    onEvent: request.onEvent,
    onStatusChange: request.onStatusChange,
  };
}
