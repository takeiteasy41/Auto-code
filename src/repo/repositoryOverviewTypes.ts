import type { RetrievalResult } from "../retrieval/types.js";
import type { RepositoryContextReader } from "./repositoryContextReader.js";
import type { RepoSummary } from "./types.js";
import type { ContextPromptBudgetInput } from "../context/contextBudget.js";
import type { GetRepositorySummaryRequest } from "./repositorySummaryTypes.js";
import type {
  RepositoryDependencyPath,
  RepositoryDependencyNeighborhood,
  RepositoryImpactReport,
  RepositoryProjectSignalsResult,
} from "./repositoryContextTypes.js";

export type RepositoryOverviewSnapshot = {
  summary: RepoSummary;
  retrieval: RetrievalResult | null;
  focusProjects: RepositoryProjectSignalsResult | null;
  focusNeighborhood: RepositoryDependencyNeighborhood | null;
  focusDependencyPath: RepositoryDependencyPath | null;
  focusImpact: RepositoryImpactReport | null;
};

export type RepositoryOverviewRequest = GetRepositorySummaryRequest & {
  repositoryContext: RepositoryContextReader;
  query?: string;
  focusPath?: string;
  disableFocusProjectBias?: boolean;
  disableDependencySymbolContext?: boolean;
  limit?: number;
};

export type RepositoryRetrievalLinesOptions = {
  retrieval: RetrievalResult;
  heading?: string;
};

export type RepositoryOverviewTextOptions = {
  overview: RepositoryOverviewSnapshot;
  budget?: ContextPromptBudgetInput;
  retrievalHeading?: string;
};

export type RepositoryOverviewRenderRequest = RepositoryOverviewRequest & {
  budget?: ContextPromptBudgetInput;
  retrievalHeading?: string;
};
