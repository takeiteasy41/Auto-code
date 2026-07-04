import type { TaskContextProvider } from "../context/taskContextProvider.js";
import type { TaskContextSurfaceSummary } from "../context/taskContextSnapshot.js";
import type { CodingAgent } from "../core/agent.js";
import type { DefaultModelProvider } from "../adapters/model/defaultModelClientFactory.js";
import type { SessionEvent } from "./sessionStore.js";
import type {
  ApprovalMode,
  PermissionActorRole,
} from "./permissions.js";
import type {
  TaskRunRuntimeConfig,
  TaskRunStructuredOutput,
  VerifyMode,
} from "./taskRunOutput.js";
import type {
  TaskRunStatus,
  TaskRunStatusRecord,
} from "./taskRunStateMachine.js";
import type { PersistedChangeLedger } from "./changeLedger.js";

export type TaskAgentMode = "single" | "multi" | "graph";

export type TaskRunRequest = {
  task: string;
  workspaceRoot: string;
  runId?: string;
  role?: PermissionActorRole;
  provider?: DefaultModelProvider;
  modelName?: string;
  approvalMode: ApprovalMode;
  verifyMode?: VerifyMode;
  agentMode?: TaskAgentMode;
  maxSteps?: number;
  maxRecoverySteps?: number;
  focusPath?: string;
  disableFocusProjectBias?: boolean;
  disableDependencySymbolContext?: boolean;
  forceRefreshContext?: boolean;
  priorEvents?: readonly SessionEvent[];
  onEvent?: (event: SessionEvent) => void;
  onStatusChange?: (record: TaskRunStatusRecord) => void;
};

export type TaskRunResult = {
  status: TaskRunStatus;
  statusHistory: readonly TaskRunStatusRecord[];
  finalSummary: string;
  events: SessionEvent[];
  sessionPath: string;
  structuredOutput?: TaskRunStructuredOutput | null;
  taskContextSummary?: TaskContextSurfaceSummary | null;
  taskContextPrompt?: string | null;
  changeLedger?: PersistedChangeLedger | null;
};

export type ExecuteTaskRunParams = {
  request: TaskRunRequest;
  contextProvider: TaskContextProvider;
  agent: CodingAgent;
};

export type TaskRunFailureContext = {
  request: TaskRunRequest;
  error: unknown;
};

export type PersistFailedTaskRunRequest = TaskRunFailureContext & {
  statusHistory: readonly TaskRunStatusRecord[];
  taskContextSummary?: TaskContextSurfaceSummary | null;
  taskContextPrompt?: string | null;
};

export type PersistSuccessfulTaskRunRequest = {
  task: string;
  workspaceRoot: string;
  runtimeConfig?: TaskRunRuntimeConfig | null;
  approvalMode?: TaskRunRequest["approvalMode"];
  status: Extract<TaskRunStatus, "completed" | "blocked" | "failed">;
  statusHistory: readonly TaskRunStatusRecord[];
  finalSummary: string;
  events: SessionEvent[];
  structuredOutput?: TaskRunStructuredOutput | null;
  taskContextSummary?: TaskContextSurfaceSummary | null;
  taskContextPrompt?: string | null;
  changeLedger?: PersistedChangeLedger | null;
};

export type TaskRunPersistenceRequest = {
  task: string;
  workspaceRoot: string;
  runtimeConfig?: TaskRunRuntimeConfig | null;
  approvalMode?: TaskRunRequest["approvalMode"];
  status: Extract<TaskRunStatus, "completed" | "blocked" | "failed">;
  statusHistory: readonly TaskRunStatusRecord[];
  finalSummary?: string;
  errorMessage?: string;
  events: SessionEvent[];
  structuredOutput?: TaskRunStructuredOutput | null;
  taskContextSummary?: TaskContextSurfaceSummary | null;
  taskContextPrompt?: string | null;
  changeLedger?: PersistedChangeLedger | null;
};
