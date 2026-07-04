import { createBuildTaskContextRequest } from "../context/taskContextRequest.js";
import type { BuildTaskContextRequest } from "../context/taskContextSnapshot.js";
import type { TaskRunRequest } from "./taskRunTypes.js";

export function createTaskRunContextRequest(
  request: TaskRunRequest,
): BuildTaskContextRequest {
  return createBuildTaskContextRequest({
    task: request.task,
    focusPath: request.focusPath,
    disableFocusProjectBias: request.disableFocusProjectBias,
    disableDependencySymbolContext:
      request.disableDependencySymbolContext,
    forceRefresh: request.forceRefreshContext,
  });
}
