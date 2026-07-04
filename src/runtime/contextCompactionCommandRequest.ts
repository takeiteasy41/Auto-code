import type {
  ContextCompactionConfig,
  ContextCompactionMode,
} from "../context/contextCompactionConfig.js";
import type { ContextPromptBudgetInput } from "../context/contextBudget.js";

export type ContextCompactionCommandOptions = {
  contextCompactionMode?: ContextCompactionMode;
  contextMaxFiles?: number;
  contextMaxDirectories?: number;
  contextMaxExtensions?: number;
  contextMaxDependencies?: number;
  contextMaxReasons?: number;
  contextMaxNeighbors?: number;
  contextMaxProjectRulesLines?: number;
  contextMaxUserPreferencesLines?: number;
  contextMaxSessionMemoryLines?: number;
  contextMaxRepositoryKnowledgeLines?: number;
  contextMaxMemoryChars?: number;
};

export function createContextCompactionConfig(
  options: ContextCompactionCommandOptions,
): ContextCompactionConfig {
  const promptBudget: ContextCompactionConfig["promptBudget"] = {};

  if (options.contextMaxFiles !== undefined) {
    promptBudget.retrievalMatchLimit = options.contextMaxFiles;
  }

  if (options.contextMaxDirectories !== undefined) {
    promptBudget.directoryLimit = options.contextMaxDirectories;
  }

  if (options.contextMaxExtensions !== undefined) {
    promptBudget.extensionLimit = options.contextMaxExtensions;
  }

  if (options.contextMaxDependencies !== undefined) {
    promptBudget.dependencyLimit = options.contextMaxDependencies;
  }

  if (options.contextMaxReasons !== undefined) {
    promptBudget.reasonLimit = options.contextMaxReasons;
  }

  if (options.contextMaxNeighbors !== undefined) {
    promptBudget.neighborLimit = options.contextMaxNeighbors;
  }

  if (options.contextMaxProjectRulesLines !== undefined) {
    promptBudget.projectRulesLineLimit = options.contextMaxProjectRulesLines;
  }

  if (options.contextMaxUserPreferencesLines !== undefined) {
    promptBudget.userPreferencesLineLimit =
      options.contextMaxUserPreferencesLines;
  }

  if (options.contextMaxSessionMemoryLines !== undefined) {
    promptBudget.sessionMemoryLineLimit = options.contextMaxSessionMemoryLines;
  }

  if (options.contextMaxRepositoryKnowledgeLines !== undefined) {
    promptBudget.repositoryKnowledgeLineLimit =
      options.contextMaxRepositoryKnowledgeLines;
  }

  if (options.contextMaxMemoryChars !== undefined) {
    promptBudget.memorySectionCharLimit = options.contextMaxMemoryChars;
  }

  return {
    mode: options.contextCompactionMode,
    retrievalLimit: options.contextMaxFiles,
    promptBudget:
      Object.keys(promptBudget).length > 0 ? promptBudget : undefined,
  };
}

export function extractUserPreferenceContextCompactionConfig(
  preferences: Record<string, unknown>,
): ContextCompactionConfig | undefined {
  return extractContextCompactionConfigValue(preferences.contextCompaction);
}

export function extractContextCompactionConfigValue(
  value: unknown,
): ContextCompactionConfig | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }

  const candidate = value as Record<string, unknown>;
  const mode = isContextCompactionMode(candidate.mode)
    ? candidate.mode
    : undefined;
  const retrievalLimit = coercePositiveInteger(candidate.retrievalLimit);
  const promptBudget = extractContextPromptBudgetInput(candidate.promptBudget);

  if (!mode && retrievalLimit === undefined && !promptBudget) {
    return undefined;
  }

  return {
    ...(mode ? { mode } : {}),
    ...(retrievalLimit !== undefined ? { retrievalLimit } : {}),
    ...(promptBudget ? { promptBudget } : {}),
  };
}

export function mergeContextCompactionConfigs(
  base: ContextCompactionConfig | undefined,
  override: ContextCompactionConfig | undefined,
): ContextCompactionConfig {
  return {
    mode: override?.mode ?? base?.mode,
    retrievalLimit: override?.retrievalLimit ?? base?.retrievalLimit,
    promptBudget: {
      ...(base?.promptBudget ?? {}),
      ...(override?.promptBudget ?? {}),
    },
  };
}

function extractContextPromptBudgetInput(
  value: unknown,
): ContextPromptBudgetInput | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }

  const candidate = value as Record<string, unknown>;
  const promptBudget: ContextPromptBudgetInput = {};

  assignPositiveIntegerBudgetValue(
    promptBudget,
    "directoryLimit",
    candidate.directoryLimit,
  );
  assignPositiveIntegerBudgetValue(
    promptBudget,
    "extensionLimit",
    candidate.extensionLimit,
  );
  assignPositiveIntegerBudgetValue(
    promptBudget,
    "dependencyLimit",
    candidate.dependencyLimit,
  );
  assignPositiveIntegerBudgetValue(
    promptBudget,
    "retrievalMatchLimit",
    candidate.retrievalMatchLimit,
  );
  assignPositiveIntegerBudgetValue(
    promptBudget,
    "reasonLimit",
    candidate.reasonLimit,
  );
  assignPositiveIntegerBudgetValue(
    promptBudget,
    "neighborLimit",
    candidate.neighborLimit,
  );
  assignPositiveIntegerBudgetValue(
    promptBudget,
    "projectRulesLineLimit",
    candidate.projectRulesLineLimit,
  );
  assignPositiveIntegerBudgetValue(
    promptBudget,
    "userPreferencesLineLimit",
    candidate.userPreferencesLineLimit,
  );
  assignPositiveIntegerBudgetValue(
    promptBudget,
    "sessionMemoryLineLimit",
    candidate.sessionMemoryLineLimit,
  );
  assignPositiveIntegerBudgetValue(
    promptBudget,
    "repositoryKnowledgeLineLimit",
    candidate.repositoryKnowledgeLineLimit,
  );
  assignPositiveIntegerBudgetValue(
    promptBudget,
    "memorySectionCharLimit",
    candidate.memorySectionCharLimit,
  );

  return Object.keys(promptBudget).length > 0 ? promptBudget : undefined;
}

function assignPositiveIntegerBudgetValue(
  target: ContextPromptBudgetInput,
  key: keyof ContextPromptBudgetInput,
  value: unknown,
): void {
  const parsed = coercePositiveInteger(value);
  if (parsed !== undefined) {
    target[key] = parsed;
  }
}

function coercePositiveInteger(value: unknown): number | undefined {
  return typeof value === "number" &&
      Number.isSafeInteger(value) &&
      value > 0
    ? value
    : undefined;
}

function isContextCompactionMode(
  value: unknown,
): value is ContextCompactionMode {
  return value === "default" || value === "focused";
}
