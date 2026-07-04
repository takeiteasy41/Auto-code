import type { CodingAgent } from "../core/agent.js";
import type { AgentRunResult } from "../core/agentTypes.js";
import type { TaskContextProvider } from "../context/taskContextProvider.js";
import type { TaskContextSnapshot } from "../context/taskContextSnapshot.js";
import type { TaskRunRequest } from "./taskRunTypes.js";
import { executeGraphRuntimeRun } from "./graphRuntimeScheduler.js";

export type ExecuteGraphTaskRunParams = {
  request: TaskRunRequest;
  initialTaskContext: TaskContextSnapshot;
  contextProvider: TaskContextProvider;
  agent: CodingAgent;
};

export async function executeGraphTaskRun(
  params: ExecuteGraphTaskRunParams,
): Promise<AgentRunResult> {
  return executeGraphRuntimeRun(params);
}

