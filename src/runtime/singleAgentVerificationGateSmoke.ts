import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { finalizeSingleAgentRun } from "./singleAgentTaskRun.js";
import type { AgentRunResult } from "../core/agentTypes.js";
import type { TaskContextProvider } from "../context/taskContextProvider.js";
import type { SessionEvent } from "./sessionStore.js";
import type { TaskRunStructuredOutput } from "./taskRunOutput.js";
import { resolveSuccessfulTaskRunStatus } from "./taskRunCompletion.js";
import { createShellToolChangeLedgerEntry } from "./changeLedger.js";

const workspaceRoot = process.cwd();
const task =
  "Fix the bug and verify it by running pytest tests/test_widget.py::test_x";
const verificationCommand = "python -m pytest -xvs tests/test_widget.py::test_x";

async function main(): Promise<void> {
  const noManifestWorkspaceRoot = join(
    workspaceRoot,
    ".auto-code",
    ".tmp-single-agent-verification-gate-smoke",
  );
  await rm(noManifestWorkspaceRoot, { force: true, recursive: true });
  await mkdir(noManifestWorkspaceRoot, { recursive: true });

  const noWriteResult = await finalize(
    noWriteFinalResult(),
    "Summarize the current repository state.",
  );
  assert.equal(noWriteResult.finalSummary, "No workspace changes were needed.");
  assert.equal(
    noWriteResult.finalArtifact,
    undefined,
    "single auto mode should not synthesize a verification gate when no write occurred",
  );

  const missingWriteResult = await finalize({
    finalSummary: "Fixed the bug.",
    events: [],
  });
  assert.equal(
    getFinalVerdictStatus(missingWriteResult),
    "blocked",
    "fix/patch/change tasks with no write evidence must block completion",
  );
  assert.equal(
    getResolvedTaskStatus(missingWriteResult),
    "blocked",
    "blocked finalVerdict should map to a blocked task-run status",
  );

  for (const changeTask of [
    "Add support for widgets.",
    "Make the parser accept widgets.",
    "Allow widgets in the parser.",
    "Support widgets in the parser.",
    "Remove obsolete fallback branch.",
    "Prevent duplicate entries in parser.",
    "Ensure parser keeps order.",
    "Avoid duplicate parser entries.",
  ]) {
    const result = await finalize({
      finalSummary: "Implemented widget support.",
      events: [],
    }, changeTask);
    assert.equal(
      getResolvedTaskStatus(result),
      "blocked",
      `${changeTask} without write evidence should be blocked`,
    );
  }

  const claimedChangeWithoutTaskVerb = await finalize({
    finalSummary: "Implemented parser support.",
    events: [],
  }, "Investigate parser behavior.");
  assert.equal(
    getResolvedTaskStatus(claimedChangeWithoutTaskVerb),
    "blocked",
    "a final summary that claims an implementation without write evidence should be blocked",
  );

  const missingVerificationResult = await finalize({
    finalSummary: "Patched the widget.",
    events: [writeEvent()],
  });
  assert.equal(
    getFinalVerdictStatus(missingVerificationResult),
    "blocked",
    "write evidence without shell verification must block completion",
  );
  assert.equal(getResolvedTaskStatus(missingVerificationResult), "blocked");

  const unrelatedShellResult = await finalize(
    {
      finalSummary: "Patched the widget and ran pwd.",
      events: [writeEvent(), shellEvent({ command: "pwd", ok: true })],
    },
    "Change widget behavior.",
    noManifestWorkspaceRoot,
  );
  assert.equal(
    getResolvedTaskStatus(unrelatedShellResult),
    "blocked",
    "write evidence plus unrelated successful shell should not satisfy verification",
  );

  for (const fakeVerificationCommand of [
    "echo pytest",
    "grep -R pytest README.md",
  ]) {
    const result = await finalize(
      {
        finalSummary: `Patched the widget and ran ${fakeVerificationCommand}.`,
        events: [
          writeEvent(),
          shellEvent({ command: fakeVerificationCommand, ok: true }),
        ],
      },
      "Change widget behavior.",
      noManifestWorkspaceRoot,
    );
    assert.equal(
      getResolvedTaskStatus(result),
      "blocked",
      `${fakeVerificationCommand} should not satisfy fallback verification`,
    );
  }

  const wrappedVerificationResult = await finalize(
    {
      finalSummary: "Patched the widget and ran focused tests.",
      events: [
        writeEvent(),
        shellEvent({
          command: "cd tests && python -m pytest test_widget.py",
          ok: true,
        }),
      ],
    },
    "Change widget behavior.",
    noManifestWorkspaceRoot,
  );
  assert.equal(
    getResolvedTaskStatus(wrappedVerificationResult),
    "completed",
    "a cd wrapper around a real pytest command should satisfy fallback verification",
  );

  for (const verificationLikeCommand of [
    "npm.cmd run verify:structured-retry-target-gate-smoke",
    "node dist/core/agentProtocolRecoverySmoke.js",
    "tsx src/runtime/gitAdapterSmoke.ts",
  ]) {
    const result = await finalize(
      {
        finalSummary: `Patched the widget and ran ${verificationLikeCommand}.`,
        events: [
          writeEvent(),
          shellEvent({ command: verificationLikeCommand, ok: true }),
        ],
      },
      "Change widget behavior.",
      noManifestWorkspaceRoot,
    );
    assert.equal(
      getResolvedTaskStatus(result),
      "completed",
      `${verificationLikeCommand} should satisfy fallback verification with the shared verification-like command rules`,
    );
  }

  for (const maskedVerificationCommand of [
    "python -m pytest tests || true",
    "python -m pytest tests | tee pytest.log",
    "cd tests && python -m pytest test_widget.py || true",
  ]) {
    const result = await finalize(
      {
        finalSummary: `Patched the widget and ran ${maskedVerificationCommand}.`,
        events: [
          writeEvent(),
          shellEvent({ command: maskedVerificationCommand, ok: true }),
        ],
      },
      "Change widget behavior.",
      noManifestWorkspaceRoot,
    );
    assert.equal(
      getResolvedTaskStatus(result),
      "blocked",
      `${maskedVerificationCommand} can mask verification failure and should not satisfy fallback verification`,
    );
  }

  const mutatingShellResult = await finalize(
    {
      finalSummary: "Patched the widget and ran a command.",
      events: [
        writeEvent(),
        shellEvent({
          command: "python -m pytest tests/test_widget.py",
          ok: true,
          mutatesWorkspace: true,
        }),
      ],
    },
    "Change widget behavior.",
    noManifestWorkspaceRoot,
  );
  assert.equal(
    getResolvedTaskStatus(mutatingShellResult),
    "blocked",
    "a shell command that mutates the workspace should not also satisfy fallback verification",
  );

  const successfulVerificationResult = await finalize({
    finalSummary: "Patched and verified the widget.",
    events: [writeEvent(), shellEvent({ ok: true })],
  });
  assert.equal(
    getFinalVerdictStatus(successfulVerificationResult),
    "passed",
    "write evidence plus successful target verification should pass the gate",
  );
  assert.equal(getResolvedTaskStatus(successfulVerificationResult), "completed");

  const failedVerificationResult = await finalize({
    finalSummary: "Patched and tried to verify the widget.",
    events: [writeEvent(), shellEvent({ ok: false })],
  });
  assert.equal(
    getFinalVerdictStatus(failedVerificationResult),
    "failed",
    "write evidence plus failing target verification should fail the run",
  );
  assert.equal(getResolvedTaskStatus(failedVerificationResult), "failed");

  console.log("Single-agent verification gate smoke passed.");

  await rm(noManifestWorkspaceRoot, { force: true, recursive: true });
}

async function finalize(
  result: AgentRunResult,
  taskOverride = task,
  workspaceRootOverride = workspaceRoot,
): Promise<AgentRunResult> {
  return finalizeSingleAgentRun({
    request: {
      task: taskOverride,
      workspaceRoot: workspaceRootOverride,
      approvalMode: "always",
      verifyMode: "auto",
      agentMode: "single",
    },
    result,
    contextProvider: createUnusedContextProvider(),
  });
}

function noWriteFinalResult(): AgentRunResult {
  return {
    finalSummary: "No workspace changes were needed.",
    events: [],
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

function shellEvent(params: {
  ok: boolean;
  command?: string;
  mutatesWorkspace?: boolean;
}): SessionEvent {
  const command = params.command ?? verificationCommand;
  return {
    timestamp: new Date(0).toISOString(),
    role: "tool",
    content: [
      "Tool shell",
      "Rationale: Run the target test.",
      "Result:",
      "COMMAND:",
      command,
      "",
      params.ok ? "1 passed" : "FAILED tests/test_widget.py::test_x",
    ].join("\n"),
    toolResultOk: params.ok,
    changeLedgerEntry: params.mutatesWorkspace
      ? createShellToolChangeLedgerEntry({
          command,
          ok: params.ok,
          observedPaths: ["src/generated.txt"],
          timestamp: new Date(0).toISOString(),
        })
      : undefined,
  };
}

function getFinalVerdictStatus(result: AgentRunResult): string | null {
  const artifact = result.finalArtifact as TaskRunStructuredOutput | undefined;
  return artifact?.finalVerdict?.status ?? null;
}

function getResolvedTaskStatus(
  result: AgentRunResult,
): "completed" | "blocked" | "failed" {
  const structuredOutput = result.finalArtifact as TaskRunStructuredOutput | undefined;
  assert(structuredOutput, "expected structured output");
  return resolveSuccessfulTaskRunStatus({
    structuredOutput,
    finalSummary: result.finalSummary,
    events: result.events,
  });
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

void main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
