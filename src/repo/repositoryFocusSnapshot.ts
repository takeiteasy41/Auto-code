import type { RetrievalResult } from "../retrieval/types.js";
import type { RepositoryContextReader } from "./repositoryContextReader.js";
import type {
  RepositoryDependencyPath,
  RepositoryDependencyNeighborhood,
  RepositoryImpactReport,
  RepositoryProjectSignalsResult,
} from "./repositoryContextTypes.js";

export const DEFAULT_REPOSITORY_FOCUS_PROJECT_LIMIT = 3;
export const DEFAULT_REPOSITORY_FOCUS_NEIGHBOR_LIMIT = 8;
export const DEFAULT_REPOSITORY_FOCUS_DEPENDENCY_PATH_MAX_DEPTH = 4;
export const DEFAULT_REPOSITORY_FOCUS_IMPACT_MAX_DEPTH = 3;
export const DEFAULT_REPOSITORY_FOCUS_IMPACT_LIMIT = 8;
export const DEFAULT_REPOSITORY_FOCUS_IMPACT_PROJECT_LIMIT = 3;

export type RepositoryFocusSnapshot = {
  focusProjects: RepositoryProjectSignalsResult | null;
  focusNeighborhood: RepositoryDependencyNeighborhood | null;
  focusDependencyPath: RepositoryDependencyPath | null;
  focusImpact: RepositoryImpactReport | null;
};

export async function loadRepositoryFocusSnapshot(params: {
  repositoryContext: RepositoryContextReader;
  focusPath?: string;
  retrieval: RetrievalResult | null;
  forceRefresh?: boolean;
  disableDependencySymbolContext?: boolean;
}): Promise<RepositoryFocusSnapshot> {
  if (!params.focusPath) {
    return {
      focusProjects: null,
      focusNeighborhood: null,
      focusDependencyPath: null,
      focusImpact: null,
    };
  }

  const focusProjects = await params.repositoryContext.getProjectSignals({
    path: params.focusPath,
    primaryOnly: true,
    limit: DEFAULT_REPOSITORY_FOCUS_PROJECT_LIMIT,
    forceRefresh: params.forceRefresh,
  });
  if (params.disableDependencySymbolContext) {
    return {
      focusProjects,
      focusNeighborhood: null,
      focusDependencyPath: null,
      focusImpact: null,
    };
  }

  const focusNeighborhood = await params.repositoryContext.getDependencyNeighborhood(
    {
      path: params.focusPath,
      direction: "both",
      depth: 1,
      limit: DEFAULT_REPOSITORY_FOCUS_NEIGHBOR_LIMIT,
      forceRefresh: params.forceRefresh,
    },
  );
  const focusDependencyPathTarget = selectFocusDependencyPathTarget(
    params.retrieval,
    params.focusPath,
  );
  const focusDependencyPath = focusDependencyPathTarget
    ? await loadFocusDependencyPath({
        repositoryContext: params.repositoryContext,
        focusPath: params.focusPath,
        targetPath: focusDependencyPathTarget,
        forceRefresh: params.forceRefresh,
      })
    : null;
  const focusImpact = await params.repositoryContext.getImpactReport({
    path: params.focusPath,
    maxDepth: DEFAULT_REPOSITORY_FOCUS_IMPACT_MAX_DEPTH,
    limit: DEFAULT_REPOSITORY_FOCUS_IMPACT_LIMIT,
    projectLimit: DEFAULT_REPOSITORY_FOCUS_IMPACT_PROJECT_LIMIT,
    forceRefresh: params.forceRefresh,
  });

  return {
    focusProjects,
    focusNeighborhood,
    focusDependencyPath,
    focusImpact,
  };
}

async function loadFocusDependencyPath(params: {
  repositoryContext: RepositoryContextReader;
  focusPath: string;
  targetPath: string;
  forceRefresh?: boolean;
}): Promise<RepositoryDependencyPath | null> {
  const dependencyPath = await params.repositoryContext.getDependencyPath({
    fromPath: params.focusPath,
    toPath: params.targetPath,
    direction: "both",
    maxDepth: DEFAULT_REPOSITORY_FOCUS_DEPENDENCY_PATH_MAX_DEPTH,
    forceRefresh: params.forceRefresh,
  });

  return dependencyPath.found ? dependencyPath : null;
}

function selectFocusDependencyPathTarget(
  retrieval: RetrievalResult | null,
  focusPath: string,
): string | null {
  return retrieval?.matches.find((match) => match.path !== focusPath)?.path ?? null;
}
