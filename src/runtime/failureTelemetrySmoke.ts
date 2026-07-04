import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { ModelClient, ModelMessage } from "../adapters/model/base.js";
import { AgentRunError, CodingAgent } from "../core/agent.js";
import type { AgentRunResult, AgentRunStepTelemetry } from "../core/agentTypes.js";
import type { TaskContextProvider } from "../context/taskContextProvider.js";
import { finalizeSingleAgentRun } from "./singleAgentTaskRun.js";
import { completeSuccessfulTaskRun } from "./taskRunCompletion.js";
import { persistFailedTaskRun } from "./taskRunPersistence.js";
import { createTaskRunStateMachine } from "./taskRunStateMachine.js";
import { loadPersistedSession, type SessionEvent } from "./sessionStore.js";
import { ToolRegistry } from "./toolRegistry.js";

async function main(): Promise<void> {
  const workspaceRoot = join(
    process.cwd(),
    ".auto-code",
    ".tmp-failure-telemetry-smoke",
  );
  await rm(workspaceRoot, { recursive: true, force: true });
  await mkdir(workspaceRoot, { recursive: true });

  const protocolFailed = await persistFailedTaskRun({
    request: {
      task: "Inspect the workspace.",
      workspaceRoot,
      approvalMode: "always",
      verifyMode: "off",
      agentMode: "single",
    },
    statusHistory: createFailedHistory(),
    error: new AgentRunError(
      "Protocol parsing failed.",
      [
        userEvent("Inspect the workspace."),
        protocolEvent(),
      ],
      createStepTelemetry({
        recoveryStepCount: 1,
        protocolErrorCount: 1,
      }),
    ),
    taskContextSummary: null,
    taskContextPrompt: "Workspace summary: smoke repo.",
  });
  const protocolSnapshot = await loadSnapshot(protocolFailed.sessionPath);
  assert.equal(protocolSnapshot.taskRun?.failureTelemetry?.protocol_error, true);

  const backendCompleted = await completeSuccessfulResult({
    workspaceRoot,
    task: "Inspect the workspace.",
    result: {
      finalSummary: "Recovered after backend tool noise.",
      events: [
        userEvent("Inspect the workspace."),
        backendToolEvent(),
      ],
      stepTelemetry: createStepTelemetry({
        recoveryStepCount: 1,
        toolBackendErrorCount: 1,
      }),
    },
  });
  const backendSnapshot = await loadSnapshot(backendCompleted.sessionPath);
  assert.equal(
    backendSnapshot.taskRun?.failureTelemetry?.tool_backend_error,
    true,
  );

  const modelTransportFailed = await persistFailedTaskRun({
    request: {
      task: "Inspect the workspace.",
      workspaceRoot,
      approvalMode: "always",
      verifyMode: "off",
      agentMode: "single",
    },
    statusHistory: createFailedHistory(),
    error: new AgentRunError(
      'Model network request failed for provider "auto-code": fetch failed.',
      [userEvent("Inspect the workspace.")],
      createStepTelemetry({
        productiveStepCount: 1,
      }),
      "model-transport-error",
    ),
    taskContextSummary: null,
    taskContextPrompt: "Workspace summary: smoke repo.",
  });
  const modelTransportSnapshot = await loadSnapshot(
    modelTransportFailed.sessionPath,
  );
  assert.equal(
    modelTransportSnapshot.taskRun?.failureTelemetry?.model_transport_error,
    true,
  );
  assert.equal(
    modelTransportSnapshot.taskRun?.failureTelemetry?.tool_backend_error,
    false,
  );

  const realModelTransportAgent = new CodingAgent(
    new ThrowingModelClient(
      new Error("Model request failed for provider auto-code: upstream 500"),
    ),
    new ToolRegistry([]),
  );
  let realModelTransportError: AgentRunError | null = null;
  try {
    await realModelTransportAgent.run({
      task: "Inspect the workspace.",
      workspaceRoot,
      approvalMode: "always",
      role: "implementer",
      runId: "failure-telemetry-real-model-transport-smoke",
      repositoryContext: "Workspace summary: smoke repo.",
      repositoryContextReader: createUnusedRepositoryContextReader(),
      maxSteps: 1,
    });
  } catch (error) {
    assert(error instanceof AgentRunError);
    realModelTransportError = error;
  }
  assert(realModelTransportError);
  const realModelTransportFailed = await persistFailedTaskRun({
    request: {
      task: "Inspect the workspace.",
      workspaceRoot,
      approvalMode: "always",
      verifyMode: "off",
      agentMode: "single",
    },
    statusHistory: createFailedHistory(),
    error: realModelTransportError,
    taskContextSummary: null,
    taskContextPrompt: "Workspace summary: smoke repo.",
  });
  const realModelTransportSnapshot = await loadSnapshot(
    realModelTransportFailed.sessionPath,
  );
  assert.equal(
    realModelTransportSnapshot.taskRun?.failureTelemetry?.model_transport_error,
    true,
  );
  assert.equal(
    realModelTransportSnapshot.taskRun?.failureTelemetry?.tool_backend_error,
    false,
  );

  const verificationMissingResult = await finalizeChangeRun({
    workspaceRoot,
    task: "Fix the bug and verify it.",
    result: {
      finalSummary: "Patched the widget.",
      events: [writeEvent()],
    },
  });
  const verificationMissingCompleted = await completeSuccessfulResult({
    workspaceRoot,
    task: "Fix the bug and verify it.",
    result: verificationMissingResult,
  });
  const verificationMissingSnapshot = await loadSnapshot(
    verificationMissingCompleted.sessionPath,
  );
  assert.equal(
    verificationMissingSnapshot.taskRun?.failureTelemetry?.verification_missing,
    true,
  );

  const verificationFailedResult = await finalizeChangeRun({
    workspaceRoot,
    task: "Fix the bug and verify it.",
    result: {
      finalSummary: "Patched the widget and ran verification.",
      events: [writeEvent(), shellEvent(false)],
    },
  });
  const verificationFailedCompleted = await completeSuccessfulResult({
    workspaceRoot,
    task: "Fix the bug and verify it.",
    result: verificationFailedResult,
  });
  const verificationFailedSnapshot = await loadSnapshot(
    verificationFailedCompleted.sessionPath,
  );
  assert.equal(
    verificationFailedSnapshot.taskRun?.failureTelemetry?.verification_failed,
    true,
  );

  const missingWriteEvidenceResult = await finalizeChangeRun({
    workspaceRoot,
    task: "Fix the bug and verify it.",
    result: {
      finalSummary: "Implemented the fix.",
      events: [shellEvent(true)],
    },
  });
  const missingWriteEvidenceCompleted = await completeSuccessfulResult({
    workspaceRoot,
    task: "Fix the bug and verify it.",
    result: missingWriteEvidenceResult,
  });
  const missingWriteEvidenceSnapshot = await loadSnapshot(
    missingWriteEvidenceCompleted.sessionPath,
  );
  assert.equal(
    missingWriteEvidenceSnapshot.taskRun?.failureTelemetry?.write_evidence_missing,
    true,
  );

  const stepLimitFailed = await persistFailedTaskRun({
    request: {
      task: "Inspect the workspace.",
      workspaceRoot,
      approvalMode: "always",
      verifyMode: "off",
      agentMode: "single",
    },
    statusHistory: createFailedHistory(),
    error: new AgentRunError(
      "Agent reached the step limit (1) without a final answer.",
      [userEvent("Inspect the workspace.")],
      createStepTelemetry({
        productiveStepCount: 1,
      }),
      "step-limit-reached",
    ),
    taskContextSummary: null,
    taskContextPrompt: "Workspace summary: smoke repo.",
  });
  const stepLimitSnapshot = await loadSnapshot(stepLimitFailed.sessionPath);
  assert.equal(
    stepLimitSnapshot.taskRun?.failureTelemetry?.step_limit_reached,
    true,
  );

  await rm(workspaceRoot, { recursive: true, force: true });
  console.log("Failure telemetry smoke passed.");
}

async function finalizeChangeRun(params: {
  workspaceRoot: string;
  task: string;
  result: AgentRunResult;
}): Promise<AgentRunResult> {
  return finalizeSingleAgentRun({
    request: {
      task: params.task,
      workspaceRoot: params.workspaceRoot,
      approvalMode: "always",
      verifyMode: "auto",
      agentMode: "single",
    },
    result: params.result,
    contextProvider: createUnusedContextProvider(),
  });
}

async function completeSuccessfulResult(params: {
  workspaceRoot: string;
  task: string;
  result: AgentRunResult;
}) {
  const stateMachine = createTaskRunStateMachine();
  stateMachine.transitionTo("building_context");
  stateMachine.transitionTo("running_agent");
  stateMachine.transitionTo("persisting_session");

  return completeSuccessfulTaskRun({
    request: {
      task: params.task,
      workspaceRoot: params.workspaceRoot,
      approvalMode: "always",
      verifyMode: "off",
      agentMode: "single",
    },
    stateMachine,
    result: params.result,
    taskContextSummary: null,
    taskContextPrompt: "Workspace summary: smoke repo.",
  });
}

function createFailedHistory() {
  const stateMachine = createTaskRunStateMachine();
  stateMachine.transitionTo("building_context");
  stateMachine.transitionTo("running_agent");
  stateMachine.transitionTo("failed");
  return stateMachine.history;
}

async function loadSnapshot(sessionPath: string) {
  const snapshot = await loadPersistedSession(sessionPath);
  assert(snapshot?.taskRun, "expected persisted taskRun snapshot");
  return snapshot;
}

function createUnusedContextProvider(): TaskContextProvider {
  const fail = async (): Promise<never> => {
    throw new Error("context provider should not be used in this smoke");
  };

  return {
    getSummary: fail,
    retrieve: fail,
    getDependencyPath: fail,
    getDependencyNeighborhood: fail,
    getProjectSignals: fail,
    getExternalDependencyReferences: fail,
    getImpactReport: fail,
    getSymbolDefinitions: fail,
    getSymbolGraph: fail,
    getSymbolReferences: fail,
    buildTaskContext: fail,
  } as unknown as TaskContextProvider;
}

function createUnusedRepositoryContextReader() {
  const fail = async (): Promise<never> => {
    throw new Error("repository context reader should not be used in this smoke");
  };

  return {
    getSummary: fail,
    retrieve: fail,
    getDependencyPath: fail,
    getDependencyNeighborhood: fail,
    getProjectSignals: fail,
    getExternalDependencyReferences: fail,
    getImpactReport: fail,
    getSymbolDefinitions: fail,
    getSymbolGraph: fail,
    getSymbolReferences: fail,
  };
}

class ThrowingModelClient implements ModelClient {
  constructor(private readonly error: Error) {}

  async complete(_messages: ModelMessage[]): Promise<string> {
    throw this.error;
  }
}

function userEvent(task: string): SessionEvent {
  return {
    timestamp: new Date(0).toISOString(),
    role: "user",
    content: task,
  };
}

function protocolEvent(): SessionEvent {
  return {
    timestamp: new Date(0).toISOString(),
    role: "tool",
    content: [
      "Tool protocol",
      "Rationale: The previous assistant response did not match the required agent JSON protocol.",
      "Result:",
      "ERROR:",
      "Model returned multiple adjacent JSON objects instead of the required single JSON object.",
    ].join("\n"),
    toolResultOk: false,
  };
}

function backendToolEvent(): SessionEvent {
  return {
    timestamp: new Date(0).toISOString(),
    role: "tool",
    content: [
      "Tool grep",
      "Rationale: Search for a symbol.",
      "Result:",
      "ERROR:",
      "spawn EPERM",
    ].join("\n"),
    toolResultOk: false,
  };
}

function writeEvent(): SessionEvent {
  return {
    timestamp: new Date(0).toISOString(),
    role: "tool",
    content: [
      "Tool apply_patch",
      "Rationale: Patch the widget.",
      "Result:",
      "PATCHED src/widget.py",
      "replaceAll=false",
    ].join("\n"),
    toolResultOk: true,
  };
}

function shellEvent(ok: boolean): SessionEvent {
  return {
    timestamp: new Date(0).toISOString(),
    role: "tool",
    content: [
      "Tool shell",
      "Rationale: Run verification.",
      "Result:",
      "COMMAND:",
      "python -m pytest -xvs tests/test_widget.py::test_x",
      "",
      ok ? "1 passed" : "FAILED tests/test_widget.py::test_x",
    ].join("\n"),
    toolResultOk: ok,
  };
}

function createStepTelemetry(
  overrides: Partial<AgentRunStepTelemetry>,
): AgentRunStepTelemetry {
  return {
    productiveStepCount: 0,
    recoveryStepCount: 0,
    maxProductiveSteps: 1,
    maxRecoverySteps: 2,
    protocolErrorCount: 0,
    toolBackendErrorCount: 0,
    approvalDeniedCount: 0,
    ...overrides,
  };
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
