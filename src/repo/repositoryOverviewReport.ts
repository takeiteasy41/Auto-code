import { resolveContextPromptBudget } from "../context/contextBudget.js";
import { applyContextPromptBudget } from "../context/repositoryPromptSnapshotBudget.js";
import {
  DEFAULT_REPOSITORY_OVERVIEW_RETRIEVAL_LIMIT,
  loadRepositoryOverviewSnapshot,
} from "./repositoryOverviewSnapshot.js";
import {
  buildRepositoryFocusSummaryLines,
  buildRepositoryOverviewContextText,
  buildRepositorySummaryLines as buildSharedRepositorySummaryLines,
  buildRepositoryRetrievalLines as buildSharedRepositoryRetrievalLines,
} from "./repositoryOverviewRendering.js";
import type {
  RepositoryOverviewRenderRequest,
  RepositoryOverviewSnapshot,
  RepositoryOverviewTextOptions,
  RepositoryRetrievalLinesOptions,
} from "./repositoryOverviewTypes.js";

export const DEFAULT_REPOSITORY_OVERVIEW_DIRECTORY_LIMIT = 8;
export const DEFAULT_REPOSITORY_OVERVIEW_DEPENDENCY_LIMIT = 8;
export const DEFAULT_REPOSITORY_OVERVIEW_EXTENSION_LIMIT = 8;
export function buildRepositorySummaryLines(
  summary: Parameters<typeof buildSharedRepositorySummaryLines>[0],
): string[] {
  return buildSharedRepositorySummaryLines(summary, {
    includeWorkspaceRoot: true,
    includeScannedAt: true,
  });
}

export function buildRepositoryFocusProjectLines(
  overview: RepositoryOverviewSnapshot,
): string[] {
  return buildRepositoryFocusSummaryLines(overview);
}

export function buildRepositoryRetrievalLines(
  params: RepositoryRetrievalLinesOptions,
): string[] {
  return buildSharedRepositoryRetrievalLines({
    retrieval: params.retrieval,
    heading: params.heading,
  });
}

export function buildRepositoryOverviewText(
  params: RepositoryOverviewTextOptions,
): string {
  const overview = applyContextPromptBudget({
    snapshot: params.overview,
    budget: params.budget,
  });

  return buildRepositoryOverviewContextText({
    snapshot: {
      summary: overview.summary,
      retrieval: overview.retrieval,
      focusProjects: overview.focusProjects,
      focusNeighborhood: overview.focusNeighborhood,
      focusDependencyPath: overview.focusDependencyPath,
      focusImpact: overview.focusImpact,
    },
    retrievalHeading: params.retrievalHeading,
  });
}

export async function renderRepositoryOverviewText(
  params: RepositoryOverviewRenderRequest,
): Promise<string> {
  const budget = resolveContextPromptBudget(params.budget);
  const overview = await loadRepositoryOverviewSnapshot({
    repositoryContext: params.repositoryContext,
    query: params.query,
    focusPath: params.focusPath,
    limit:
      params.limit ??
      budget.retrievalMatchLimit ??
      DEFAULT_REPOSITORY_OVERVIEW_RETRIEVAL_LIMIT,
    forceRefresh: params.forceRefresh,
  });

  return buildRepositoryOverviewText({
    overview,
    budget,
    retrievalHeading: params.retrievalHeading,
  });
}
