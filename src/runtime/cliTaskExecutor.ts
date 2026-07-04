import type { ContextCompactionConfig } from "../context/contextCompactionConfig.js";
import type { DefaultModelProvider } from "../adapters/model/defaultModelClientFactory.js";
import { executeTaskRun } from "./taskRun.js";
import {
  createDefaultTaskRuntime,
  type DefaultTaskRuntimeOptions,
} from "./defaultTaskRuntime.js";
import { normalizeTaskRunRequest } from "./taskRunRequest.js";
import type { TaskRunRequest, TaskRunResult } from "./taskRunTypes.js";

export type CliTaskExecutorOptions = DefaultTaskRuntimeOptions;

export type CliTaskExecutor = {
  executeTask(params: TaskRunRequest): Promise<TaskRunResult>;
};

export function createCliTaskExecutor(
  options: CliTaskExecutorOptions,
): CliTaskExecutor {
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

export function createCliTaskExecutorOptions(params: {
  workspaceRoot: string;
  provider: DefaultModelProvider;
  modelName?: string;
  contextCompaction?: ContextCompactionConfig;
}): CliTaskExecutorOptions {
  return {
    workspaceRoot: params.workspaceRoot,
    provider: params.provider,
    modelName: params.modelName,
    contextCompaction: params.contextCompaction,
  };
}

