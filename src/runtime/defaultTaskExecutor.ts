import type { DefaultModelProvider } from "../adapters/model/defaultModelClientFactory.js";
import { executeTaskRun } from "./taskRun.js";
import {
  createDefaultTaskRuntime,
  type DefaultTaskRuntimeOptions,
} from "./defaultTaskRuntime.js";
import { normalizeTaskRunRequest } from "./taskRunRequest.js";
import type { TaskRunRequest, TaskRunResult } from "./taskRunTypes.js";

export type DefaultTaskExecutor = {
  executeTask(params: TaskRunRequest): Promise<TaskRunResult>;
};

export function createDefaultTaskExecutor(
  options: DefaultTaskRuntimeOptions,
): DefaultTaskExecutor {
  const runtime = createDefaultTaskRuntime(options);

  return {
    executeTask(params) {
      return executeTaskRun({
        request: normalizeTaskRunRequest(params),
        contextProvider: runtime.contextProvider,
        agent: runtime.agent,
      });
    },
  };
}
