import type { RetrievalResult } from "../retrieval/types.js";
import type { RepoSummary } from "../repo/types.js";
import type {
  RepositoryDependencyNeighborhood,
  RepositoryDependencyPath,
  RepositoryImpactReport,
} from "../repo/repositoryContextTypes.js";
import type {
  TaskContextSemanticInspectionNeighborhoodItem,
} from "./taskContextSnapshot.js";
import {
  resolveContextPromptBudget,
  type ContextPromptBudgetInput,
} from "./contextBudget.js";
import { limitSemanticInspectionNeighborhoodItems } from "./semanticInspectionNeighborhoodBudget.js";

export type BudgetableRepositoryPromptSnapshot<
  TRetrieval extends RetrievalResult | null,
> = {
  summary: RepoSummary;
  retrieval: TRetrieval;
  projectInstructions?: string | null;
  projectRulesMemory?: string | null;
  userPreferencesMemory?: string | null;
  sessionMemory?: string | null;
  repositoryKnowledgeMemory?: string | null;
  semanticInspectionNeighborhood?: readonly TaskContextSemanticInspectionNeighborhoodItem[];
  focusNeighborhood?: RepositoryDependencyNeighborhood | null;
  focusDependencyPath?: RepositoryDependencyPath | null;
  focusImpact?: RepositoryImpactReport | null;
};

export function applyContextPromptBudget<
  TSnapshot extends BudgetableRepositoryPromptSnapshot<TRetrieval>,
  TRetrieval extends RetrievalResult | null,
>(
  params: {
    snapshot: TSnapshot;
    budget?: ContextPromptBudgetInput;
  },
): TSnapshot {
  const budget = resolveContextPromptBudget(params.budget);

  return {
    ...params.snapshot,
    summary: {
      ...params.snapshot.summary,
      directories: params.snapshot.summary.directories.slice(
        0,
        budget.directoryLimit,
      ),
      topExtensions: params.snapshot.summary.topExtensions.slice(
        0,
        budget.extensionLimit,
      ),
      externalDependencies: params.snapshot.summary.externalDependencies.slice(
        0,
        budget.dependencyLimit,
      ),
    },
    retrieval: compactRetrievalResult(params.snapshot.retrieval, budget),
    projectInstructions: compactTextSection(
      params.snapshot.projectInstructions,
      budget.projectRulesLineLimit,
      budget.memorySectionCharLimit,
    ),
    projectRulesMemory: compactTextSection(
      params.snapshot.projectRulesMemory,
      budget.projectRulesLineLimit,
      budget.memorySectionCharLimit,
    ),
    userPreferencesMemory: compactTextSection(
      params.snapshot.userPreferencesMemory,
      budget.userPreferencesLineLimit,
      budget.memorySectionCharLimit,
    ),
    sessionMemory: compactTextSection(
      params.snapshot.sessionMemory,
      budget.sessionMemoryLineLimit,
      budget.memorySectionCharLimit,
    ),
    repositoryKnowledgeMemory: compactTextSection(
      params.snapshot.repositoryKnowledgeMemory,
      budget.repositoryKnowledgeLineLimit,
      budget.memorySectionCharLimit,
    ),
    semanticInspectionNeighborhood:
      params.snapshot.semanticInspectionNeighborhood
        ? limitSemanticInspectionNeighborhoodItems(
            params.snapshot.semanticInspectionNeighborhood,
            budget.retrievalMatchLimit,
          )
        : undefined,
    focusNeighborhood: compactFocusNeighborhood(
      params.snapshot.focusNeighborhood,
      budget,
    ),
    focusDependencyPath: compactFocusDependencyPath(
      params.snapshot.focusDependencyPath,
      budget,
    ),
    focusImpact: compactFocusImpact(params.snapshot.focusImpact, budget),
  } as TSnapshot;
}

function compactRetrievalResult<TRetrieval extends RetrievalResult | null>(
  retrieval: TRetrieval,
  budget: ReturnType<typeof resolveContextPromptBudget>,
): TRetrieval {
  if (retrieval === null) {
    return retrieval;
  }

    return {
    query: retrieval.query,
    matches: retrieval.matches
      .slice(0, budget.retrievalMatchLimit)
      .map((match) => ({
        ...match,
        reasons: match.reasons.slice(0, budget.reasonLimit),
        neighbors: match.neighbors.slice(0, budget.neighborLimit),
      })),
    semanticSecondHopMatches: retrieval.semanticSecondHopMatches
      ?.slice(0, budget.retrievalMatchLimit)
      .map((match) => ({
        ...match,
        reasons: match.reasons.slice(0, budget.reasonLimit),
        neighbors: match.neighbors.slice(0, budget.neighborLimit),
      })),
  } as TRetrieval;
}

function compactFocusNeighborhood(
  neighborhood: RepositoryDependencyNeighborhood | null | undefined,
  budget: ReturnType<typeof resolveContextPromptBudget>,
): RepositoryDependencyNeighborhood | null | undefined {
  if (!neighborhood) {
    return neighborhood;
  }

  return {
    ...neighborhood,
    shared: neighborhood.shared.slice(0, budget.neighborLimit),
    incoming: neighborhood.incoming.slice(0, budget.neighborLimit),
    outgoing: neighborhood.outgoing.slice(0, budget.neighborLimit),
  };
}

function compactFocusDependencyPath(
  dependencyPath: RepositoryDependencyPath | null | undefined,
  budget: ReturnType<typeof resolveContextPromptBudget>,
): RepositoryDependencyPath | null | undefined {
  if (!dependencyPath) {
    return dependencyPath;
  }

  const maxHopCount = budget.neighborLimit;
  const compactedSteps = dependencyPath.steps.slice(0, maxHopCount);

  return {
    ...dependencyPath,
    steps: compactedSteps,
  };
}

function compactFocusImpact(
  impact: RepositoryImpactReport | null | undefined,
  budget: ReturnType<typeof resolveContextPromptBudget>,
): RepositoryImpactReport | null | undefined {
  if (!impact) {
    return impact;
  }

  const compactedProjects = impact.projects.slice(0, budget.neighborLimit);
  const compactedFiles = impact.files.slice(0, budget.neighborLimit);

  return {
    ...impact,
    projects: compactedProjects,
    files: compactedFiles,
    hiddenProjectCount:
      impact.hiddenProjectCount + (impact.projects.length - compactedProjects.length),
    hiddenFileCount:
      impact.hiddenFileCount + (impact.files.length - compactedFiles.length),
  };
}

function compactTextSection(
  value: string | null | undefined,
  lineLimit: number,
  charLimit: number,
): string | null | undefined {
  if (!value) {
    return value;
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  const lines = trimmed.split(/\r?\n/);
  const limitedLines = lines.slice(0, lineLimit);
  let compacted = limitedLines.join("\n");
  let truncated = lines.length > limitedLines.length;

  if (compacted.length > charLimit) {
    compacted = compacted.slice(0, charLimit);
    truncated = true;
  }

  if (truncated) {
    return `${compacted}\n... [truncated]`;
  }

  return compacted;
}
