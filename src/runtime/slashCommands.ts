import {
  loadAutoCodeEnvironment,
} from "../adapters/model/environment.js";
import {
  resolveConfiguredModelName,
  type DefaultModelProvider,
} from "../adapters/model/defaultModelClientFactory.js";
import type { ApprovalMode } from "./permissions.js";
import type { ChatSessionState } from "./chatSessionState.js";
import { updateChatSessionState } from "./chatSessionState.js";
import type { TaskAgentMode } from "./taskRunTypes.js";
import type { VerifyMode } from "./taskRunOutput.js";

export type SlashCommandResult =
  | {
      kind: "message";
      output: string;
      nextState: ChatSessionState;
      rebuildExecutor: boolean;
    }
  | {
      kind: "not-a-command";
    };

export function executeSlashCommand(
  input: string,
  session: ChatSessionState,
): SlashCommandResult {
  const trimmed = input.trim();
  if (!trimmed.startsWith("/")) {
    return {
      kind: "not-a-command",
    };
  }

  const [commandToken, ...argTokens] = trimmed.slice(1).split(/\s+/);
  const command = (commandToken ?? "").trim().toLowerCase();
  const argument = argTokens.join(" ").trim();

  switch (command) {
    case "mode":
      return updateEnumCommand({
        label: "Agent mode",
        value: argument,
        allowed: ["single", "multi", "graph"] as const,
        current: session.agentMode,
        update: (value) => updateChatSessionState(session, { agentMode: value }),
      });
    case "provider":
      return updateEnumCommand({
        label: "Provider",
        value: argument,
        allowed: ["openai-compatible", "mock"] as const,
        current: session.provider,
        rebuildExecutor: true,
        update: (value) => updateChatSessionState(session, { provider: value }),
      });
    case "approval":
      return updateEnumCommand({
        label: "Approval mode",
        value: argument,
        allowed: ["always", "never", "on-request"] as const,
        current: session.approvalMode,
        update: (value) =>
          updateChatSessionState(session, { approvalMode: value }),
      });
    case "verify":
      return updateEnumCommand({
        label: "Verify mode",
        value: argument,
        allowed: ["auto", "required", "off"] as const,
        current: session.verifyMode,
        update: (value) => updateChatSessionState(session, { verifyMode: value }),
      });
    case "model":
      return executeModelCommand(argument, session);
    case "status":
      return {
        kind: "message",
        output: renderSessionStatus(session),
        nextState: session,
        rebuildExecutor: false,
      };
    case "help":
      return {
        kind: "message",
        output: renderSlashHelp(),
        nextState: session,
        rebuildExecutor: false,
      };
    default:
      return {
        kind: "message",
        output: `Unknown slash command: /${command}\nUse /help to list available commands.`,
        nextState: session,
        rebuildExecutor: false,
      };
  }
}

function executeModelCommand(
  argument: string,
  session: ChatSessionState,
): SlashCommandResult {
  const profiles = loadAutoCodeEnvironment(session.workspaceRoot).modelProfiles;

  if (session.provider === "mock") {
    return {
      kind: "message",
      output: [
        "Mock provider ignores model selection.",
        renderModelProfileList(session, profiles),
      ].join("\n"),
      nextState: session,
      rebuildExecutor: false,
    };
  }

  if (!argument) {
    return {
      kind: "message",
      output: renderModelProfileList(session, profiles),
      nextState: session,
      rebuildExecutor: false,
    };
  }

  const selected = profiles.find((profile) => profile.alias === argument);
  if (!selected) {
    return {
      kind: "message",
      output: `Unknown model alias: ${argument}\n${renderModelProfileList(session, profiles)}`,
      nextState: session,
      rebuildExecutor: false,
    };
  }

  const nextState = updateChatSessionState(session, {
    modelName: selected.alias,
    resolvedModelName: selected.alias,
  });
  return {
    kind: "message",
    output: `Model alias set to ${selected.alias}.`,
    nextState,
    rebuildExecutor: true,
  };
}

function renderModelProfileList(
  session: ChatSessionState,
  profiles: ReturnType<typeof loadAutoCodeEnvironment>["modelProfiles"],
): string {
  const lines = [
    `Current model alias: ${session.resolvedModelName ?? "(none)"}`,
  ];
  if (profiles.length === 0) {
    lines.push("Available model aliases: (none)");
    return lines.join("\n");
  }

  lines.push("Available model aliases:");
  for (const profile of profiles) {
    lines.push(
      `- ${profile.alias}${profile.alias === session.resolvedModelName ? " (current)" : ""}${profile.provider ? ` | provider=${profile.provider}` : ""}${profile.model ? ` | model=${profile.model}` : ""}`,
    );
  }
  return lines.join("\n");
}

function renderSessionStatus(session: ChatSessionState): string {
  return [
    "Current chat session configuration:",
    `- Workspace: ${session.workspaceRoot}`,
    `- Provider: ${session.provider}`,
    `- Model alias: ${session.resolvedModelName ?? "(none)"}`,
    `- Agent mode: ${session.agentMode}`,
    `- Approval mode: ${session.approvalMode}`,
    `- Verify mode: ${session.verifyMode}`,
    `- Max steps: ${session.maxSteps}`,
    session.focusPath ? `- Focus path: ${session.focusPath}` : "- Focus path: (none)",
    `- Focus/project bias: ${session.disableFocusProjectBias ? "off" : "on"}`,
    `- Deps/symbol context: ${session.disableDependencySymbolContext ? "off" : "on"}`,
    `- Refresh context: ${session.refreshContext ? "on" : "off"}`,
  ].join("\n");
}

function renderSlashHelp(): string {
  return [
    "Available slash commands:",
    "/mode <single|multi|graph>",
    "/provider <openai-compatible|mock>",
    "/model <alias>",
    "/approval <always|never|on-request>",
    "/verify <auto|required|off>",
    "/search <query>",
    "/detail <status|up|down|pageup|pagedown|top|bottom> [count]",
    "/changes",
    "/review [accept] [latest|index|id]",
    "/undo",
    "/redo",
    "/sessions",
    "/replay <latest|sessionId|index>",
    "/status",
    "/help",
  ].join("\n");
}

function updateEnumCommand<T extends string>(params: {
  label: string;
  value: string;
  allowed: readonly T[];
  current: T;
  rebuildExecutor?: boolean;
  update: (value: T) => ChatSessionState;
}): SlashCommandResult {
  if (!params.value) {
    return {
      kind: "message",
      output: `${params.label}: ${params.current}\nAllowed values: ${params.allowed.join(", ")}`,
      nextState: params.update(params.current),
      rebuildExecutor: false,
    };
  }

  if (!params.allowed.includes(params.value as T)) {
    return {
      kind: "message",
      output: `Invalid ${params.label.toLowerCase()}: ${params.value}\nAllowed values: ${params.allowed.join(", ")}`,
      nextState: params.update(params.current),
      rebuildExecutor: false,
    };
  }

  const nextValue = params.value as T;
  return {
    kind: "message",
    output: `${params.label} set to ${nextValue}.`,
    nextState: params.update(nextValue),
    rebuildExecutor: params.rebuildExecutor ?? false,
  };
}

export function isSlashCommand(input: string): boolean {
  return input.trim().startsWith("/");
}

export function createSessionStateFromCliOptions(params: {
  workspaceRoot: string;
  provider: DefaultModelProvider;
  modelName?: string;
  approvalMode: ApprovalMode;
  verifyMode: VerifyMode;
  agentMode: TaskAgentMode;
  maxSteps: number;
  focusPath?: string;
  disableFocusProjectBias?: boolean;
  disableDependencySymbolContext?: boolean;
  refreshContext?: boolean;
}): ChatSessionState {
  const resolvedModelName = resolveConfiguredModelName({
    modelName: params.modelName,
    searchFrom: params.workspaceRoot,
  });
  return {
    workspaceRoot: params.workspaceRoot,
    provider: params.provider,
    modelName: params.modelName,
    resolvedModelName: resolvedModelName ?? undefined,
    approvalMode: params.approvalMode,
    verifyMode: params.verifyMode,
    agentMode: params.agentMode,
    maxSteps: params.maxSteps,
    focusPath: params.focusPath,
    disableFocusProjectBias: params.disableFocusProjectBias,
    disableDependencySymbolContext:
      params.disableDependencySymbolContext,
    refreshContext: params.refreshContext,
  };
}
