import type { RepositoryOverviewRenderRequest } from "./repositoryOverviewTypes.js";

export function createRepositoryOverviewRenderRequest(
  request: RepositoryOverviewRenderRequest,
): RepositoryOverviewRenderRequest {
  return {
    repositoryContext: request.repositoryContext,
    query: request.query,
    focusPath: request.focusPath,
    disableFocusProjectBias: request.disableFocusProjectBias,
    disableDependencySymbolContext:
      request.disableDependencySymbolContext,
    limit: request.limit,
    forceRefresh: request.forceRefresh,
    budget: request.budget,
    retrievalHeading: request.retrievalHeading,
  };
}
