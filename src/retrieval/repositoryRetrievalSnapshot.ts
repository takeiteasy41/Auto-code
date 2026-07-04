import { searchRepositoryContent } from "./repositoryContentSearch.js";
import { mergeGraphDistanceScoreMatches } from "./repositoryRetrievalGraphScoring.js";
import { mergeProjectRootScoreMatches } from "./repositoryRetrievalProjectScoring.js";
import { createPathScoreMap } from "./repositoryPathScoring.js";
import {
  normalizeRetrievalQuery,
  tokenizeRetrievalQuery,
} from "./repositoryRetrievalQueryTerms.js";
import { mergeContentScoreMatches } from "./repositoryRetrievalScoring.js";
import type { RepositoryRetrievalSnapshot, RetrievalRequest } from "./types.js";

export async function loadRepositoryRetrievalSnapshot(
  params: RetrievalRequest,
): Promise<RepositoryRetrievalSnapshot> {
  const queryTerms = normalizeRetrievalQuery({
    query: params.query,
  });
  const orderedQueryTerms = tokenizeRetrievalQuery({
    query: params.query,
  });
  const scores = createPathScoreMap({
    files: params.summary.files,
    queryTerms,
  });

  const contentMatches = await searchRepositoryContent({
    workspaceRoot: params.workspaceRoot,
    queryTerms,
  });
  mergeContentScoreMatches({
    scores,
    contentMatches,
  });

  if (params.focusPath) {
    if (!params.disableDependencySymbolContext) {
      mergeGraphDistanceScoreMatches({
        workspaceRoot: params.workspaceRoot,
        edges: params.summary.edges,
        focusPath: params.focusPath,
        scores,
      });
    }
    mergeProjectRootScoreMatches({
      workspaceRoot: params.workspaceRoot,
      files: params.summary.files,
      projects: params.summary.projects,
      focusPath: params.focusPath,
      scores,
    });
  }

  return {
    queryTerms,
    orderedQueryTerms,
    scores,
  };
}
