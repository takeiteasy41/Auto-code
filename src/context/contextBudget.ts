export type ContextPromptBudget = {
  directoryLimit: number;
  extensionLimit: number;
  dependencyLimit: number;
  retrievalMatchLimit: number;
  reasonLimit: number;
  neighborLimit: number;
  projectRulesLineLimit: number;
  userPreferencesLineLimit: number;
  sessionMemoryLineLimit: number;
  repositoryKnowledgeLineLimit: number;
  memorySectionCharLimit: number;
};

export type ContextPromptBudgetInput = Partial<ContextPromptBudget>;

export const DEFAULT_CONTEXT_PROMPT_BUDGET: ContextPromptBudget = {
  directoryLimit: 8,
  extensionLimit: 8,
  dependencyLimit: 6,
  retrievalMatchLimit: 6,
  reasonLimit: 4,
  neighborLimit: 3,
  projectRulesLineLimit: 8,
  userPreferencesLineLimit: 6,
  sessionMemoryLineLimit: 6,
  repositoryKnowledgeLineLimit: 6,
  memorySectionCharLimit: 1200,
};

export const DEFAULT_CONTEXT_RETRIEVAL_LIMIT =
  DEFAULT_CONTEXT_PROMPT_BUDGET.retrievalMatchLimit;

export function resolveContextPromptBudget(
  input: ContextPromptBudgetInput = {},
): ContextPromptBudget {
  return {
    ...DEFAULT_CONTEXT_PROMPT_BUDGET,
    ...input,
  };
}

export function resolveContextRetrievalLimit(limit?: number): number {
  return limit ?? DEFAULT_CONTEXT_RETRIEVAL_LIMIT;
}
