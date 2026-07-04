import type { BuildTaskContextRequest } from "./taskContextSnapshot.js";

export function createBuildTaskContextRequest(
  request: BuildTaskContextRequest,
): BuildTaskContextRequest {
  return {
    task: request.task,
    focusPath: request.focusPath,
    disableFocusProjectBias: request.disableFocusProjectBias,
    disableDependencySymbolContext: request.disableDependencySymbolContext,
    forceRefresh: request.forceRefresh,
    priorityPaths: request.priorityPaths,
  };
}
