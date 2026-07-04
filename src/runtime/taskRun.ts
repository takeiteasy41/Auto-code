import { CodingAgent } from "../core/agent.js";
import type { AgentRunResult } from "../core/agentTypes.js";
import type {
  ExecuteTaskRunParams,
  TaskRunResult,
} from "./taskRunTypes.js";
import {
  createTaskRunFailureError,
  transitionTaskRunToFailure,
} from "./taskRunFailure.js";
import { completeSuccessfulTaskRun } from "./taskRunCompletion.js";
import {
  persistFailedTaskRun,
} from "./taskRunPersistence.js";
import {
  createPersistFailedTaskRunRequest,
} from "./taskRunPersistenceRequest.js";
import {
  transitionTaskRunStatusWithDefaultDetail,
} from "./taskRunStatusDetail.js";
import { createTaskRunAgentRequest } from "./taskRunAgentRequest.js";
import { executeGraphTaskRun } from "./graphTaskRun.js";
import { executeSequentialMultiAgentRun } from "./sequentialMultiAgentTaskRun.js";
import { finalizeSingleAgentRun } from "./singleAgentTaskRun.js";
import { createTaskRunContextRequest } from "./taskRunContextRequest.js";
import {
  createTaskRunStateMachine,
} from "./taskRunStateMachine.js";

export async function executeTaskRun(
  params: ExecuteTaskRunParams,
): Promise<TaskRunResult> {
  const { request, contextProvider, agent } = params;
  const stateMachine = createTaskRunStateMachine({
    onStatusChange: request.onStatusChange,
  });
  let taskContext: Awaited<ReturnType<typeof contextProvider.buildTaskContext>> | null =
    null;

  try {
    transitionTaskRunStatusWithDefaultDetail(
      stateMachine,
      "building_context",
    );
    taskContext = await contextProvider.buildTaskContext(
      createTaskRunContextRequest(request),
    );

    transitionTaskRunStatusWithDefaultDetail(stateMachine, "running_agent");
    const result = await resolveTaskRunExecution({
      request,
      taskContext,
      contextProvider,
      agent,
    });

    transitionTaskRunStatusWithDefaultDetail(
      stateMachine,
      "persisting_session",
    );
    return completeSuccessfulTaskRun({
      request,
      stateMachine,
      result,
      taskContextSummary: taskContext.surfaceSummary,
      taskContextPrompt: taskContext.prompt,
    });
  } catch (error) {
    transitionTaskRunToFailure(stateMachine, error);
    const failedResult = await persistFailedTaskRun(
      createPersistFailedTaskRunRequest({
        request,
        statusHistory: stateMachine.history,
        error,
        taskContextSummary: taskContext?.surfaceSummary ?? null,
        taskContextPrompt: taskContext?.prompt ?? null,
      }),
    );
    throw createTaskRunFailureError(error, failedResult.sessionPath);
  }
}

async function resolveTaskRunExecution(params: {
  request: ExecuteTaskRunParams["request"];
  taskContext: NonNullable<Awaited<ReturnType<ExecuteTaskRunParams["contextProvider"]["buildTaskContext"]>>>;
  contextProvider: ExecuteTaskRunParams["contextProvider"];
  agent: ExecuteTaskRunParams["agent"];
}): Promise<AgentRunResult> {
  switch (params.request.agentMode) {
    case "multi":
      return executeSequentialMultiAgentRun({
        request: params.request,
        initialTaskContext: params.taskContext,
        contextProvider: params.contextProvider,
        agent: params.agent,
      });
    case "graph":
      return executeGraphTaskRun({
        request: params.request,
        initialTaskContext: params.taskContext,
        contextProvider: params.contextProvider,
        agent: params.agent,
      });
    default:
      return finalizeSingleAgentRun({
        request: params.request,
        contextProvider: params.contextProvider,
        result: await params.agent.run(
          createTaskRunAgentRequest({
            request: params.request,
            repositoryContext: params.taskContext.prompt,
            repositoryContextReader: params.contextProvider,
          }),
        ),
      });
  }
}
