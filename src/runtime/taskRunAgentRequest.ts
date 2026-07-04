import type { AgentRunRequest } from "../core/agentTypes.js";
import type { RepositoryContextReader } from "../repo/repositoryContextReader.js";
import type { SessionEvent } from "./sessionStore.js";
import type { TaskRunRequest } from "./taskRunTypes.js";
import type { PermissionActorRole } from "./permissions.js";

export type CreateTaskRunAgentRequest = {
  request: TaskRunRequest;
  repositoryContext: string;
  repositoryContextReader: RepositoryContextReader;
  role?: PermissionActorRole;
  task?: string;
  initialEvents?: readonly SessionEvent[];
  maxSteps?: number;
  onEvent?: (event: SessionEvent) => void;
};

export function createTaskRunAgentRequest(
  params: CreateTaskRunAgentRequest,
): AgentRunRequest {
  return {
    task: params.task ?? params.request.task,
    workspaceRoot: params.request.workspaceRoot,
    runId: params.request.runId ?? "unknown-run",
    role: params.role ?? params.request.role ?? "single-agent",
    approvalMode: params.request.approvalMode,
    maxSteps: params.maxSteps ?? params.request.maxSteps,
    maxRecoverySteps: params.request.maxRecoverySteps,
    repositoryContext: params.repositoryContext,
    repositoryContextReader: params.repositoryContextReader,
    initialEvents: params.initialEvents ?? params.request.priorEvents,
    onEvent: params.onEvent ?? params.request.onEvent,
  };
}
