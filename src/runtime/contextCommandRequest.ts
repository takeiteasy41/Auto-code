import type { ContextCompactionConfig } from "../context/contextCompactionConfig.js";
import { createBuildTaskContextRequest } from "../context/taskContextRequest.js";
import type { BuildTaskContextRequest } from "../context/taskContextSnapshot.js";
import { createRepositoryOverviewRenderRequest } from "../repo/repositoryOverviewRequest.js";
import type { RepositoryContextReader } from "../repo/repositoryContextReader.js";
import type { RepositoryOverviewRenderRequest } from "../repo/repositoryOverviewTypes.js";

export type CreateContextCommandTaskContextRequest = {
  task: string;
  focusPath?: string;
  disableFocusProjectBias?: boolean;
  disableDependencySymbolContext?: boolean;
  refreshContext?: boolean;
};

export type CreateContextCommandOverviewRequest = {
  repositoryContext: RepositoryContextReader;
  query?: string;
  focusPath?: string;
  disableFocusProjectBias?: boolean;
  disableDependencySymbolContext?: boolean;
  refreshContext?: boolean;
  contextCompaction?: ContextCompactionConfig;
};

export function createContextCommandTaskContextRequest(
  request: CreateContextCommandTaskContextRequest,
): BuildTaskContextRequest {
  return createBuildTaskContextRequest({
    task: request.task,
    focusPath: request.focusPath,
    disableFocusProjectBias: request.disableFocusProjectBias,
    disableDependencySymbolContext:
      request.disableDependencySymbolContext,
    forceRefresh: request.refreshContext,
  });
}

export function createContextCommandOverviewRequest(
  request: CreateContextCommandOverviewRequest,
): RepositoryOverviewRenderRequest {
  return createRepositoryOverviewRenderRequest({
    repositoryContext: request.repositoryContext,
    query: request.query,
    focusPath: request.focusPath,
    disableFocusProjectBias: request.disableFocusProjectBias,
    disableDependencySymbolContext:
      request.disableDependencySymbolContext,
    limit: request.contextCompaction?.retrievalLimit,
    budget: request.contextCompaction?.promptBudget,
    forceRefresh: request.refreshContext,
  });
}
