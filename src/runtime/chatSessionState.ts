import type { DefaultModelProvider } from "../adapters/model/defaultModelClientFactory.js";
import type { ApprovalMode } from "./permissions.js";
import type { TaskAgentMode } from "./taskRunTypes.js";
import type { VerifyMode } from "./taskRunOutput.js";

export type ChatSessionState = {
  workspaceRoot: string;
  provider: DefaultModelProvider;
  modelName?: string;
  resolvedModelName?: string;
  approvalMode: ApprovalMode;
  verifyMode: VerifyMode;
  agentMode: TaskAgentMode;
  maxSteps: number;
  focusPath?: string;
  disableFocusProjectBias?: boolean;
  disableDependencySymbolContext?: boolean;
  refreshContext?: boolean;
};

export function createChatSessionState(
  state: ChatSessionState,
): ChatSessionState {
  return { ...state };
}

export function updateChatSessionState(
  state: ChatSessionState,
  patch: Partial<ChatSessionState>,
): ChatSessionState {
  return {
    ...state,
    ...patch,
  };
}
