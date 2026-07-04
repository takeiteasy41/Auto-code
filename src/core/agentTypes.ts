import type { RepositoryContextReader } from "../repo/repositoryContextReader.js";
import type { SessionEvent } from "../runtime/sessionStore.js";
import type {
  ApprovalMode,
  PermissionActorRole,
} from "../runtime/permissions.js";

export type AgentConversationHistoryItem = {
  role: "user" | "assistant" | "tool";
  content: string;
};

export type BuildUserPromptRequest = {
  cwd: string;
  task: string;
  history: readonly AgentConversationHistoryItem[];
  repositoryContext: string;
  promptMode?: "full" | "first-turn-inspection";
};

export type AgentRunRequest = {
  task: string;
  workspaceRoot: string;
  runId: string;
  role: PermissionActorRole;
  approvalMode: ApprovalMode;
  maxSteps?: number;
  maxRecoverySteps?: number;
  repositoryContext: string;
  repositoryContextReader: RepositoryContextReader;
  initialEvents?: readonly SessionEvent[];
  onEvent?: (event: SessionEvent) => void;
};

export type AgentRunStepTelemetry = {
  productiveStepCount: number;
  recoveryStepCount: number;
  maxProductiveSteps: number;
  maxRecoverySteps: number;
  protocolErrorCount: number;
  toolBackendErrorCount: number;
  approvalDeniedCount: number;
};

export type AgentRunResult = {
  finalSummary: string;
  events: SessionEvent[];
  finalArtifact?: unknown;
  stepTelemetry?: AgentRunStepTelemetry;
};
