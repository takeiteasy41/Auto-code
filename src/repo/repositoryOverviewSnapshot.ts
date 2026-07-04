import type {
  RepositoryOverviewRequest,
  RepositoryOverviewSnapshot,
} from "./repositoryOverviewTypes.js";
import { loadRepositoryFocusSnapshot } from "./repositoryFocusSnapshot.js";

export const DEFAULT_REPOSITORY_OVERVIEW_RETRIEVAL_LIMIT = 8;

export async function loadRepositoryOverviewSnapshot(
  params: RepositoryOverviewRequest,
): Promise<RepositoryOverviewSnapshot> {
  const effectiveFocusPath = params.disableFocusProjectBias
    ? undefined
    : params.focusPath;
  const disableDependencySymbolContext =
    params.disableDependencySymbolContext ?? false;
  const summary = await params.repositoryContext.getSummary({
    forceRefresh: params.forceRefresh ?? false,
  });

  const retrieval = params.query
      ? await params.repositoryContext.retrieve({
          query: params.query,
          focusPath: effectiveFocusPath,
          disableDependencySymbolContext,
          limit: params.limit,
          forceRefresh: params.forceRefresh,
        })
      : null;
  const focusSnapshot = disableDependencySymbolContext
    ? await loadRepositoryFocusSnapshot({
        repositoryContext: params.repositoryContext,
        focusPath: effectiveFocusPath,
        retrieval: null,
        forceRefresh: params.forceRefresh,
        disableDependencySymbolContext: true,
      })
    : await loadRepositoryFocusSnapshot({
        repositoryContext: params.repositoryContext,
        focusPath: effectiveFocusPath,
        retrieval,
        forceRefresh: params.forceRefresh,
      });

  return {
    summary,
    retrieval,
    ...focusSnapshot,
  };
}
