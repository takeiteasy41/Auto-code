import {
  resolveContextPromptBudget,
  resolveContextRetrievalLimit,
  type ContextPromptBudget,
  type ContextPromptBudgetInput,
} from "./contextBudget.js";

export type ContextCompactionMode = "default" | "focused";

export type ContextCompactionConfig = {
  mode?: ContextCompactionMode;
  retrievalLimit?: number;
  promptBudget?: ContextPromptBudgetInput;
};

export type ResolvedContextCompactionConfig = {
  mode: ContextCompactionMode;
  retrievalLimit: number;
  promptBudget: ContextPromptBudget;
};

export function resolveContextCompactionMode(
  mode?: ContextCompactionMode,
): ContextCompactionMode {
  return mode ?? "default";
}

export function resolveContextCompactionConfig(
  config: ContextCompactionConfig = {},
): ResolvedContextCompactionConfig {
  return {
    mode: resolveContextCompactionMode(config.mode),
    retrievalLimit: resolveContextRetrievalLimit(config.retrievalLimit),
    promptBudget: resolveContextPromptBudget(config.promptBudget),
  };
}
