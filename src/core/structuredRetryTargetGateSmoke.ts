import assert from "node:assert/strict";
import { CodingAgent } from "./agent.js";
import type { ModelClient, ModelMessage } from "../adapters/model/base.js";
import {
  createFileToolChangeLedgerEntry,
  createShellToolChangeLedgerEntry,
} from "../runtime/changeLedger.js";
import { buildFileDiffPreview } from "../runtime/gitAdapter.js";
import { ToolRegistry } from "../runtime/toolRegistry.js";
import type { ToolDefinition } from "../tools/base.js";
import {
  countConsecutiveReadOnlyToolCallsBeforeDiff,
  evaluateStructuredRetryTargetToolGate,
  extractStructuredRetryTargetGate,
  hasCurrentWorkspaceContentDiffEvidence,
  hasRequiredPythonSymbolReadBeforeDiff,
} from "./structuredRetryTarget.js";

class SequencedModelClient implements ModelClient {
  private index = 0;
  readonly requests: ModelMessage[][] = [];

  constructor(private readonly responses: readonly string[]) {}

  async complete(messages: ModelMessage[]): Promise<string> {
    this.requests.push(messages);
    const response =
      this.responses[this.index] ??
      this.responses[this.responses.length - 1] ??
      '{"type":"final","summary":"missing stub response"}';
    this.index += 1;
    return response;
  }
}

async function main(): Promise<void> {
  await blocksVerificationUntilDiffExists();
  await blocksVerificationUntilGitDiffInspectionAfterEdit();
  await blocksFailedNoisyGitDiffInspectionUntilSuccessfulDiffInspection();
  await blocksFinalWhenDiffWasRevertedBeforeInspection();
  await blocksReadOnlyLoopWhenDiffWasReverted();
  await blocksReadOnlyLoopUntilDiffExists();
  await blocksWriteUntilPythonSymbolReadOccurs();
  await allowsRequiredPythonSymbolReadAfterInitialReadOnlyExploration();
  await blocksCombinedVerificationShellUntilDiffExists();
  await blocksNpmVerifyScriptUntilDiffExists();
  await blocksDirectNodeSmokeUntilDiffExists();
  await blocksFinalUntilDiffExists();
  await blocksFinalUntilGitDiffInspectionAfterEdit();
  verifiesParserPrefersLastValidStructuredRetryTargetMarker();
  blocksCompileAllVerificationBeforeDiff();
  blocksShellReadOnlyLoopAfterOneRead();
  blocksTsxSmokeVerificationBeforeDiff();
  allowsDiagnosticPytestNodeIdBeforeDiff();
  allowsDiagnosticPytestFileKeywordBeforeDiff();
  blocksBarePytestKeywordBeforeDiff();
  blocksBarePytestMaxfailBeforeDiff();
  blocksWriteIntentPythonShellBeforeDiff();
  blocksWriteIntentPosixShellBeforeDiff();
  blocksDiagnosticPytestUnsafeSetupExpansionBeforeDiff();
  blocksDiagnosticPytestTrailingExpansionBeforeDiff();
  blocksDiagnosticPytestEnvAssignmentBeforeDiff();
  blocksDiagnosticPytestWrappedEnvAssignmentBeforeDiff();
  blocksDiagnosticPytestEmptyNodeIdBeforeDiff();
  blocksDiagnosticPytestShellWrapperBeforeDiff();
  blocksDiagnosticPytestKeywordEqualsBeforeDiff();
  blocksWrappedDiagnosticPytestOuterTrailingCommandBeforeDiff();
  blocksWrappedDiagnosticPytestEnvAssignmentOuterTrailingCommandBeforeDiff();
  blocksWrappedDiagnosticPytestSetupOuterTrailingCommandBeforeDiff();
  blocksWrappedDiagnosticPytestSetupAndOuterTrailingCommandBeforeDiff();
  blocksWrappedDiagnosticPytestCommandStringSuffixOuterTrailingCommandBeforeDiff();
  blocksDiagnosticPytestEnvAndTimeoutWrapperExecutableBeforeDiff();
  blocksDiagnosticNestedWrapperExecutableShellBeforeDiff();
  blocksDiagnosticCommonWrapperExecutableBeforeDiff();
  blocksDiagnosticCommandExecOptionTerminatorWrapperBeforeDiff();
  blocksSuspiciousVerificationAnchorFallbackBeforeDiff();
  blocksVerificationAfterShellCreatedDiffBeforeContentDiff();
  console.log("Structured retry target gate smoke passed.");
}

async function blocksVerificationUntilDiffExists(): Promise<void> {
  const executedTools: string[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command: "python -m pytest -xvs tests/test_widget.py::test_x",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "apply_patch",
      args: {
        path: "src/widget.py",
        search: "before",
        replace: "after",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command: "python -m pytest -xvs tests/test_widget.py::test_x",
      },
    }),
    '{"type":"final","summary":"Patched and verified after diff existed."}',
  ]);
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("apply_patch", executedTools, {
        ok: true,
        content: "PATCHED E:/tmp/workspace/src/widget.py\nreplaceAll=false",
        changeLedgerEntry: createFileToolChangeLedgerEntry({
          kind: "apply_patch",
          path: "src/widget.py",
          beforeContent: "before\n",
          afterContent: "after\n",
          summary: "Patched src/widget.py.",
        }),
      }),
      createRecordingTool("shell", executedTools, {
        ok: true,
        content: [
          "COMMAND:",
          "python -m pytest -xvs tests/test_widget.py::test_x",
          "",
          "1 passed",
        ].join("\n"),
      }),
    ]),
  );

  const result = await agent.run({
    task: buildTaskWithStructuredRetryTarget({
      schema_version: 2,
      primary_repair_target: {
        retry_mode: "verification_environment_guard",
      },
      secondary_constraints: [],
      all_retry_modes: ["verification_environment_guard"],
      must_do_first: ["produce_source_diff_before_verification"],
      must_not_do: [
        "repeat_environment_blocked_command",
        "unavailable_verification_before_edit",
      ],
      only_after_diff_exists: [
        "run_available_narrow_check",
        "report_environment_blocker",
      ],
    }),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "structured-retry-target-verification-gate-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    maxSteps: 10,
  });

  assert.equal(
    result.finalSummary,
    "Patched and verified after diff existed.",
  );
  assert.deepEqual(
    executedTools,
    ["apply_patch", "shell"],
    "verification shell should be blocked until a diff-producing edit succeeds",
  );
  const diagnostics = result.events.flatMap((event) => event.diagnostics ?? []);
  const blockedVerification = diagnostics.find(
    (diagnostic) =>
      diagnostic.kind === "structured_retry_target_gate" &&
      diagnostic.action === "verification_before_diff",
  );
  assert(blockedVerification, "expected a structured retry target gate diagnostic");
  assert.equal(
    blockedVerification?.retryMode,
    "verification_environment_guard",
  );
}

async function blocksFinalUntilDiffExists(): Promise<void> {
  const executedTools: string[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "list_files",
      args: {
        path: "src",
      },
    }),
    '{"type":"final","summary":"Done too early."}',
    JSON.stringify({
      type: "tool",
      tool: "apply_patch",
      args: {
        path: "src/widget.py",
        search: "before",
        replace: "after",
      },
    }),
    '{"type":"final","summary":"Done after diff existed."}',
  ]);
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("list_files", executedTools, {
        ok: true,
        content: "src/widget.py",
      }),
      createRecordingTool("apply_patch", executedTools, {
        ok: true,
        content: "PATCHED E:/tmp/workspace/src/widget.py\nreplaceAll=false",
        changeLedgerEntry: createFileToolChangeLedgerEntry({
          kind: "apply_patch",
          path: "src/widget.py",
          beforeContent: "before\n",
          afterContent: "after\n",
          summary: "Patched src/widget.py.",
        }),
      }),
    ]),
  );

  const result = await agent.run({
    task: buildTaskWithStructuredRetryTarget({
      schema_version: 2,
      primary_repair_target: {
        retry_mode: "force_minimal_write_evidence",
      },
      secondary_constraints: [],
      all_retry_modes: ["force_minimal_write_evidence"],
      must_do_first: [
        "create_minimal_write_tool_diff",
      ],
      must_not_do: [
        "verification_before_edit",
        "final_without_write_tool",
      ],
      only_after_diff_exists: [
        "run_available_narrow_check",
        "emit_final_summary",
      ],
    }),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "structured-retry-target-final-gate-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    maxSteps: 10,
  });

  assert.equal(
    result.finalSummary,
    "Done after diff existed.",
  );
  assert.deepEqual(
    executedTools,
    ["list_files", "apply_patch"],
    "finalization should be blocked until a diff-producing edit succeeds",
  );
  const diagnostics = result.events.flatMap((event) => event.diagnostics ?? []);
  const blockedFinal = diagnostics.find(
    (diagnostic) =>
      diagnostic.kind === "structured_retry_target_gate" &&
      diagnostic.action === "final_before_diff",
  );
  assert(blockedFinal, "expected a structured retry target final gate diagnostic");
  assert.equal(
    blockedFinal?.retryMode,
    "force_minimal_write_evidence",
  );
}

async function blocksCombinedVerificationShellUntilDiffExists(): Promise<void> {
  const executedTools: string[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command: "git diff --name-only && python -m pytest -xvs tests/test_widget.py::test_x",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "apply_patch",
      args: {
        path: "src/widget.py",
        search: "before",
        replace: "after",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command: "python -m pytest -xvs tests/test_widget.py::test_x",
      },
    }),
    '{"type":"final","summary":"Patched after combined verification gate."}',
  ]);
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("apply_patch", executedTools, {
        ok: true,
        content: "PATCHED E:/tmp/workspace/src/widget.py\nreplaceAll=false",
        changeLedgerEntry: createFileToolChangeLedgerEntry({
          kind: "apply_patch",
          path: "src/widget.py",
          beforeContent: "before\n",
          afterContent: "after\n",
          summary: "Patched src/widget.py.",
        }),
      }),
      createRecordingTool("shell", executedTools, {
        ok: true,
        content: [
          "COMMAND:",
          "python -m pytest -xvs tests/test_widget.py::test_x",
          "",
          "1 passed",
        ].join("\n"),
      }),
    ]),
  );

  const result = await agent.run({
    task: buildTaskWithStructuredRetryTarget({
      schema_version: 2,
      primary_repair_target: {
        retry_mode: "verification_environment_guard",
      },
      secondary_constraints: [],
      all_retry_modes: ["verification_environment_guard"],
      must_do_first: ["produce_source_diff_before_verification"],
      must_not_do: [
        "repeat_environment_blocked_command",
        "unavailable_verification_before_edit",
      ],
      only_after_diff_exists: [
        "run_available_narrow_check",
        "report_environment_blocker",
      ],
    }),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "structured-retry-target-combined-verification-gate-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    maxSteps: 10,
  });

  assert.equal(
    result.finalSummary,
    "Patched after combined verification gate.",
  );
  assert.deepEqual(
    executedTools,
    ["apply_patch", "shell"],
    "combined shell commands that include verification must also be blocked until a diff exists",
  );
}

async function blocksReadOnlyLoopUntilDiffExists(): Promise<void> {
  const executedTools: string[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "list_files",
      args: {
        path: "src",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "widget",
        path: "src/widget.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "list_files",
      args: {
        path: "src",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "apply_patch",
      args: {
        path: "src/widget.py",
        search: "before",
        replace: "after",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command: "git diff --name-only",
      },
    }),
    '{"type":"final","summary":"Patched after read-only loop gate."}',
  ]);
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("list_files", executedTools, {
        ok: true,
        content: "src/widget.py",
      }),
      createRecordingTool("grep", executedTools, {
        ok: true,
        content: "before",
      }),
      createRecordingTool("list_files", executedTools, {
        ok: true,
        content: "src/widget.py",
      }),
      createRecordingTool("apply_patch", executedTools, {
        ok: true,
        content: "PATCHED E:/tmp/workspace/src/widget.py\nreplaceAll=false",
        changeLedgerEntry: createFileToolChangeLedgerEntry({
          kind: "apply_patch",
          path: "src/widget.py",
          beforeContent: "before\n",
          afterContent: "after\n",
          summary: "Patched src/widget.py.",
        }),
      }),
      createRecordingTool("shell", executedTools, {
        ok: true,
        content: [
          "COMMAND:",
          "git diff --name-only",
          "",
          "src/widget.py",
        ].join("\n"),
      }),
    ]),
  );

  const result = await agent.run({
    task: buildReadOnlyLoopDiffFirstTask(),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "structured-retry-target-read-only-loop-gate-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    maxSteps: 10,
  });

  assert.equal(result.finalSummary, "Patched after read-only loop gate.");
  assert.deepEqual(
    executedTools,
    ["list_files", "apply_patch", "shell"],
    "after one necessary read, repeated read-only tools should be blocked until the run edits a file and inspects git diff",
  );
  const diagnostics = result.events.flatMap((event) => event.diagnostics ?? []);
  const blockedReadOnlyLoopDiagnostics = diagnostics.filter(
    (diagnostic) =>
      diagnostic.kind === "structured_retry_target_gate" &&
      diagnostic.action === "read_only_loop_before_diff",
  );
  assert.equal(
    blockedReadOnlyLoopDiagnostics.length,
    2,
    "expected both grep and list_files to be blocked as a read-only loop before diff",
  );
}

async function blocksWriteUntilPythonSymbolReadOccurs(): Promise<void> {
  const executedTools: string[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "list_files",
      args: {
        path: "src",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "apply_patch",
      args: {
        path: "src/widget.py",
        search: "before",
        replace: "after",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "src/widget.py",
        symbol: "Widget.render",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "apply_patch",
      args: {
        path: "src/widget.py",
        search: "before",
        replace: "after",
      },
    }),
    '{"type":"final","summary":"Patched after rereading the Python symbol body."}',
  ]);
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("list_files", executedTools, {
        ok: true,
        content: "src/widget.py",
      }),
      createRecordingTool("read_file", executedTools, {
        ok: true,
        content: "before",
      }),
      createRecordingTool("read_file", executedTools, {
        ok: true,
        content: "FILE src/widget.py\nSYMBOL Widget.render | kind=function | lines=10-18",
      }),
      createRecordingTool("apply_patch", executedTools, {
        ok: true,
        content: "PATCHED E:/tmp/workspace/src/widget.py\nreplaceAll=false",
        changeLedgerEntry: createFileToolChangeLedgerEntry({
          kind: "apply_patch",
          path: "src/widget.py",
          beforeContent: "before\n",
          afterContent: "after\n",
          summary: "Patched src/widget.py.",
        }),
      }),
    ]),
  );

  const result = await agent.run({
    task: buildTaskWithStructuredRetryTarget({
      schema_version: 2,
      primary_repair_target: {
        retry_mode: "python_boundary_safe_local_edit",
        focus_files: ["src/widget.py"],
        repair_target: {
          kind: "python_edit_safety_violation",
          path: "src/widget.py",
          function: "Widget.render",
        },
      },
      secondary_constraints: [],
      all_retry_modes: ["python_boundary_safe_local_edit"],
      must_do_first: [
        "reread_exact_python_symbol_body",
        "apply_body_local_edit",
      ],
      must_not_do: [
        "broad_python_rewrite",
        "neighboring_definition_rewrite",
      ],
      only_after_diff_exists: [
        "run_verification",
        "emit_final_summary",
      ],
    }),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "structured-retry-target-python-symbol-read-gate-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    maxSteps: 10,
  });

  assert.equal(
    result.finalSummary,
    "Patched after rereading the Python symbol body.",
  );
  assert.deepEqual(
    executedTools,
    ["list_files", "read_file", "apply_patch"],
    "write tools should be blocked until the retry target's required Python symbol reread occurs",
  );
  const diagnostics = result.events.flatMap((event) => event.diagnostics ?? []);
  const blockedWrite = diagnostics.find(
    (diagnostic) =>
      diagnostic.kind === "structured_retry_target_gate" &&
      diagnostic.action === "write_before_python_symbol_read",
  );
  assert(blockedWrite, "expected a python-symbol-read-before-write gate diagnostic");
}

async function allowsRequiredPythonSymbolReadAfterInitialReadOnlyExploration(): Promise<void> {
  const executedTools: string[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "src/widget.py",
        startLine: 1,
        endLine: 12,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "src/widget.py",
        symbol: "Widget.render",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "apply_patch",
      args: {
        path: "src/widget.py",
        search: "before",
        replace: "after",
      },
    }),
    '{"type":"final","summary":"Patched after satisfying the required Python symbol reread."}',
  ]);
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("read_file", executedTools, {
        ok: true,
        content: "before",
      }),
      createRecordingTool("apply_patch", executedTools, {
        ok: true,
        content: "PATCHED E:/tmp/workspace/src/widget.py\nreplaceAll=false",
        changeLedgerEntry: createFileToolChangeLedgerEntry({
          kind: "apply_patch",
          path: "src/widget.py",
          beforeContent: "before\n",
          afterContent: "after\n",
          summary: "Patched src/widget.py.",
        }),
      }),
    ]),
  );

  const result = await agent.run({
    task: buildTaskWithStructuredRetryTarget({
      schema_version: 2,
      primary_repair_target: {
        retry_mode: "python_boundary_safe_local_edit",
        focus_files: ["src/widget.py"],
        repair_target: {
          kind: "python_edit_safety_violation",
          path: "src/widget.py",
          function: "Widget.render",
        },
      },
      secondary_constraints: [],
      all_retry_modes: ["python_boundary_safe_local_edit"],
      must_do_first: [
        "reread_exact_python_symbol_body",
        "apply_body_local_edit",
      ],
      must_not_do: [
        "read_only_loop",
        "broad_python_rewrite",
      ],
      only_after_diff_exists: [
        "run_verification",
        "emit_final_summary",
      ],
    }),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "structured-retry-target-python-symbol-reread-exemption-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    maxSteps: 10,
  });

  assert.equal(
    result.finalSummary,
    "Patched after satisfying the required Python symbol reread.",
  );
  assert.deepEqual(
    executedTools,
    ["read_file", "read_file", "apply_patch"],
    "the required symbol reread should remain allowed even after an initial read-only exploration step",
  );
  const diagnostics = result.events.flatMap((event) => event.diagnostics ?? []);
  const blockedRequiredSymbolRead = diagnostics.find(
    (diagnostic) =>
      diagnostic.kind === "structured_retry_target_gate" &&
      diagnostic.action === "read_only_loop_before_diff",
  );
  assert.equal(
    blockedRequiredSymbolRead,
    undefined,
    "the required symbol reread should not be mistaken for a forbidden read-only loop",
  );
}

async function blocksVerificationUntilGitDiffInspectionAfterEdit(): Promise<void> {
  const executedTools: string[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "src/widget.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "apply_patch",
      args: {
        path: "src/widget.py",
        search: "before",
        replace: "after",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command: "python -m pytest -xvs tests/test_widget.py::test_x",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command: "git diff --name-only",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command: "python -m pytest -xvs tests/test_widget.py::test_x",
      },
    }),
    '{"type":"final","summary":"Verified after diff inspection."}',
  ]);
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("read_file", executedTools, {
        ok: true,
        content: "before",
      }),
      createRecordingTool("apply_patch", executedTools, {
        ok: true,
        content: "PATCHED E:/tmp/workspace/src/widget.py\nreplaceAll=false",
        changeLedgerEntry: createFileToolChangeLedgerEntry({
          kind: "apply_patch",
          path: "src/widget.py",
          beforeContent: "before\n",
          afterContent: "after\n",
          summary: "Patched src/widget.py.",
        }),
      }),
      createRecordingTool("shell", executedTools, {
        ok: true,
        content: [
          "COMMAND:",
          "git diff --name-only",
          "",
          "src/widget.py",
        ].join("\n"),
      }),
    ]),
  );

  const result = await agent.run({
    task: buildReadOnlyLoopDiffFirstTask(),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "structured-retry-target-diff-inspection-verification-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    maxSteps: 12,
  });

  assert.equal(result.finalSummary, "Verified after diff inspection.");
  assert.deepEqual(
    executedTools,
    ["read_file", "apply_patch", "shell", "shell"],
    "verification should stay blocked after edit until git diff --name-only runs",
  );
  const diagnostics = result.events.flatMap((event) => event.diagnostics ?? []);
  const blockedVerification = diagnostics.find(
    (diagnostic) =>
      diagnostic.kind === "structured_retry_target_gate" &&
      diagnostic.action === "verification_before_diff_inspection",
  );
  assert(blockedVerification, "expected verification-before-diff-inspection diagnostic");
}

async function blocksFailedNoisyGitDiffInspectionUntilSuccessfulDiffInspection(): Promise<void> {
  const executedTools: string[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "src/widget.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "apply_patch",
      args: {
        path: "src/widget.py",
        search: "before",
        replace: "after",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command: "echo src/widget.py && git diff --name-only --bad-option",
      },
    }),
    '{"type":"final","summary":"Done after failed noisy diff inspection."}',
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command: "git diff --name-only",
      },
    }),
    '{"type":"final","summary":"Done after successful diff inspection."}',
  ]);
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("read_file", executedTools, {
        ok: true,
        content: "before",
      }),
      createRecordingTool("apply_patch", executedTools, {
        ok: true,
        content: "PATCHED E:/tmp/workspace/src/widget.py\nreplaceAll=false",
        changeLedgerEntry: createFileToolChangeLedgerEntry({
          kind: "apply_patch",
          path: "src/widget.py",
          beforeContent: "before\n",
          afterContent: "after\n",
          summary: "Patched src/widget.py.",
        }),
      }),
      createRecordingToolSequence("shell", executedTools, [
        {
          ok: false,
          content: [
            "COMMAND:",
            "echo src/widget.py && git diff --name-only --bad-option",
            "",
            "src/widget.py",
            "",
            "ERROR:",
            "unknown option: --bad-option",
          ].join("\n"),
        },
        {
          ok: true,
          content: [
            "COMMAND:",
            "git diff --name-only",
            "",
            "src/widget.py",
          ].join("\n"),
        },
      ]),
    ]),
  );

  const result = await agent.run({
    task: buildReadOnlyLoopDiffFirstTask(),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "structured-retry-target-noisy-diff-inspection-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    maxSteps: 12,
  });

  assert.equal(result.finalSummary, "Done after successful diff inspection.");
  assert.deepEqual(
    executedTools,
    ["read_file", "apply_patch", "shell", "shell"],
    "failed/noisy git diff inspection should not satisfy the inspection gate until a successful diff inspection runs",
  );
  const diagnostics = result.events.flatMap((event) => event.diagnostics ?? []);
  const blockedFinal = diagnostics.find(
    (diagnostic) =>
      diagnostic.kind === "structured_retry_target_gate" &&
      diagnostic.action === "final_before_diff_inspection",
  );
  assert(blockedFinal, "expected final-before-diff-inspection after failed noisy diff inspection");
}

async function blocksFinalWhenDiffWasRevertedBeforeInspection(): Promise<void> {
  const executedTools: string[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "src/widget.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "apply_patch",
      args: {
        path: "src/widget.py",
        search: "before",
        replace: "after",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "apply_patch",
      args: {
        path: "src/widget.py",
        search: "after",
        replace: "before",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command: "git diff --name-only",
      },
    }),
    '{"type":"final","summary":"Done after reverted diff."}',
    JSON.stringify({
      type: "tool",
      tool: "apply_patch",
      args: {
        path: "src/widget.py",
        search: "before",
        replace: "after",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command: "git diff --name-only",
      },
    }),
    '{"type":"final","summary":"Done after restoring non-empty diff."}',
  ]);
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("read_file", executedTools, {
        ok: true,
        content: "before",
      }),
      createRecordingToolSequence("apply_patch", executedTools, [
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/src/widget.py\nreplaceAll=false",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "apply_patch",
            path: "src/widget.py",
            beforeContent: "before\n",
            afterContent: "after\n",
            summary: "Patched src/widget.py.",
          }),
        },
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/src/widget.py\nreplaceAll=false",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "apply_patch",
            path: "src/widget.py",
            beforeContent: "after\n",
            afterContent: "before\n",
            summary: "Restored src/widget.py.",
          }),
        },
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/src/widget.py\nreplaceAll=false",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "apply_patch",
            path: "src/widget.py",
            beforeContent: "before\n",
            afterContent: "after\n",
            summary: "Patched src/widget.py again.",
          }),
        },
      ]),
      createRecordingToolSequence("shell", executedTools, [
        {
          ok: true,
          content: [
            "COMMAND:",
            "git diff --name-only",
            "",
            "(empty)",
          ].join("\n"),
        },
        {
          ok: true,
          content: [
            "COMMAND:",
            "git diff --name-only",
            "",
            "src/widget.py",
          ].join("\n"),
        },
      ]),
    ]),
  );

  const result = await agent.run({
    task: buildReadOnlyLoopDiffFirstTask(),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "structured-retry-target-current-diff-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    maxSteps: 12,
  });

  assert.equal(result.finalSummary, "Done after restoring non-empty diff.");
  assert.deepEqual(
    executedTools,
    ["read_file", "apply_patch", "apply_patch", "shell", "apply_patch", "shell"],
    "empty git diff output after a revert should not satisfy the current-diff gate",
  );
  const diagnostics = result.events.flatMap((event) => event.diagnostics ?? []);
  const blockedFinalBeforeDiff = diagnostics.find(
    (diagnostic) =>
      diagnostic.kind === "structured_retry_target_gate" &&
      diagnostic.action === "final_before_diff",
  );
  assert(blockedFinalBeforeDiff, "expected final-before-diff diagnostic after revert");
}

async function blocksReadOnlyLoopWhenDiffWasReverted(): Promise<void> {
  const executedTools: string[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "src/widget.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "apply_patch",
      args: {
        path: "src/widget.py",
        search: "before",
        replace: "after",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "apply_patch",
      args: {
        path: "src/widget.py",
        search: "after",
        replace: "before",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "src/widget.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "list_files",
      args: {
        path: "src",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command: "git status --short",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "apply_patch",
      args: {
        path: "src/widget.py",
        search: "before",
        replace: "after",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command: "git diff --name-only",
      },
    }),
    '{"type":"final","summary":"Done after restoring diff and inspection."}',
  ]);
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("read_file", executedTools, {
        ok: true,
        content: "before",
      }),
      createRecordingToolSequence("apply_patch", executedTools, [
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/src/widget.py\nreplaceAll=false",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "apply_patch",
            path: "src/widget.py",
            beforeContent: "before\n",
            afterContent: "after\n",
            summary: "Patched src/widget.py.",
          }),
        },
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/src/widget.py\nreplaceAll=false",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "apply_patch",
            path: "src/widget.py",
            beforeContent: "after\n",
            afterContent: "before\n",
            summary: "Restored src/widget.py.",
          }),
        },
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/src/widget.py\nreplaceAll=false",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "apply_patch",
            path: "src/widget.py",
            beforeContent: "before\n",
            afterContent: "after\n",
            summary: "Patched src/widget.py again.",
          }),
        },
      ]),
      createRecordingTool("read_file", executedTools, {
        ok: true,
        content: "before",
      }),
      createRecordingTool("list_files", executedTools, {
        ok: true,
        content: "src/widget.py",
      }),
      createRecordingTool("shell", executedTools, {
        ok: true,
        content: [
          "COMMAND:",
          "git status --short",
          "",
          " M src/widget.py",
        ].join("\n"),
      }),
      createRecordingTool("shell", executedTools, {
        ok: true,
        content: [
          "COMMAND:",
          "git diff --name-only",
          "",
          "src/widget.py",
        ].join("\n"),
      }),
    ]),
  );

  const result = await agent.run({
    task: buildReadOnlyLoopDiffFirstTask(),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "structured-retry-target-reverted-read-only-loop-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    maxSteps: 12,
  });

  assert.equal(result.finalSummary, "Done after restoring diff and inspection.");
  assert.deepEqual(
    executedTools,
    ["read_file", "apply_patch", "apply_patch", "read_file", "apply_patch", "shell"],
    "after a revert returns the current diff to empty, later list_files and read-only shell exploration should be blocked until the run edits again",
  );
  const diagnostics = result.events.flatMap((event) => event.diagnostics ?? []);
  const blockedReadOnlyLoops = diagnostics.filter(
    (diagnostic) =>
      diagnostic.kind === "structured_retry_target_gate" &&
      diagnostic.action === "read_only_loop_before_diff",
  );
  assert.equal(
    blockedReadOnlyLoops.length,
    2,
    "expected both list_files and read-only shell exploration to be blocked after reverted diff",
  );
}

async function blocksNpmVerifyScriptUntilDiffExists(): Promise<void> {
  const executedTools: string[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command: "npm.cmd run verify:structured-retry-target-gate-smoke",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "apply_patch",
      args: {
        path: "src/widget.py",
        search: "before",
        replace: "after",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command: "npm.cmd run verify:structured-retry-target-gate-smoke",
      },
    }),
    '{"type":"final","summary":"Patched after npm verify gate."}',
  ]);
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("apply_patch", executedTools, {
        ok: true,
        content: "PATCHED E:/tmp/workspace/src/widget.py\nreplaceAll=false",
        changeLedgerEntry: createFileToolChangeLedgerEntry({
          kind: "apply_patch",
          path: "src/widget.py",
          beforeContent: "before\n",
          afterContent: "after\n",
          summary: "Patched src/widget.py.",
        }),
      }),
      createRecordingTool("shell", executedTools, {
        ok: true,
        content: [
          "COMMAND:",
          "npm.cmd run verify:structured-retry-target-gate-smoke",
          "",
          "command completed",
        ].join("\n"),
      }),
    ]),
  );

  const result = await agent.run({
    task: buildVerificationDiffFirstTask(),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "structured-retry-target-npm-verify-gate-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    maxSteps: 10,
  });

  assert.equal(result.finalSummary, "Patched after npm verify gate.");
  assert.deepEqual(
    executedTools,
    ["apply_patch", "shell"],
    "npm verify scripts must be blocked until a diff-producing edit succeeds",
  );
}

async function blocksDirectNodeSmokeUntilDiffExists(): Promise<void> {
  const executedTools: string[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command: "node dist/core/agentProtocolRecoverySmoke.js",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "apply_patch",
      args: {
        path: "src/widget.py",
        search: "before",
        replace: "after",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command: "node dist/core/agentProtocolRecoverySmoke.js",
      },
    }),
    '{"type":"final","summary":"Patched after node smoke gate."}',
  ]);
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("apply_patch", executedTools, {
        ok: true,
        content: "PATCHED E:/tmp/workspace/src/widget.py\nreplaceAll=false",
        changeLedgerEntry: createFileToolChangeLedgerEntry({
          kind: "apply_patch",
          path: "src/widget.py",
          beforeContent: "before\n",
          afterContent: "after\n",
          summary: "Patched src/widget.py.",
        }),
      }),
      createRecordingTool("shell", executedTools, {
        ok: true,
        content: [
          "COMMAND:",
          "node dist/core/agentProtocolRecoverySmoke.js",
          "",
          "command completed",
        ].join("\n"),
      }),
    ]),
  );

  const result = await agent.run({
    task: buildVerificationDiffFirstTask(),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "structured-retry-target-node-smoke-gate-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    maxSteps: 10,
  });

  assert.equal(result.finalSummary, "Patched after node smoke gate.");
  assert.deepEqual(
    executedTools,
    ["apply_patch", "shell"],
    "direct node smoke commands must be blocked until a diff-producing edit succeeds",
  );
}

async function blocksFinalUntilGitDiffInspectionAfterEdit(): Promise<void> {
  const executedTools: string[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "src/widget.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "apply_patch",
      args: {
        path: "src/widget.py",
        search: "before",
        replace: "after",
      },
    }),
    '{"type":"final","summary":"Done before git diff inspection."}',
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command: "git diff --name-only",
      },
    }),
    '{"type":"final","summary":"Done after git diff inspection."}',
  ]);
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("read_file", executedTools, {
        ok: true,
        content: "before",
      }),
      createRecordingTool("apply_patch", executedTools, {
        ok: true,
        content: "PATCHED E:/tmp/workspace/src/widget.py\nreplaceAll=false",
        changeLedgerEntry: createFileToolChangeLedgerEntry({
          kind: "apply_patch",
          path: "src/widget.py",
          beforeContent: "before\n",
          afterContent: "after\n",
          summary: "Patched src/widget.py.",
        }),
      }),
      createRecordingTool("shell", executedTools, {
        ok: true,
        content: [
          "COMMAND:",
          "git diff --name-only",
          "",
          "src/widget.py",
        ].join("\n"),
      }),
    ]),
  );

  const result = await agent.run({
    task: buildReadOnlyLoopDiffFirstTask(),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "structured-retry-target-diff-inspection-final-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    maxSteps: 12,
  });

  assert.equal(result.finalSummary, "Done after git diff inspection.");
  assert.deepEqual(
    executedTools,
    ["read_file", "apply_patch", "shell"],
    "finalization should stay blocked after edit until git diff --name-only runs",
  );
  const diagnostics = result.events.flatMap((event) => event.diagnostics ?? []);
  const blockedFinal = diagnostics.find(
    (diagnostic) =>
      diagnostic.kind === "structured_retry_target_gate" &&
      diagnostic.action === "final_before_diff_inspection",
  );
  assert(blockedFinal, "expected final-before-diff-inspection diagnostic");
}

function verifiesParserPrefersLastValidStructuredRetryTargetMarker(): void {
  const gate = extractStructuredRetryTargetGate([
    "Problem statement includes noisy text.",
    "WRAPPER_STRUCTURED_RETRY_TARGET_JSON: not-json",
    "More task text.",
    buildTaskWithStructuredRetryTarget({
      schema_version: 2,
      primary_repair_target: {
        retry_mode: "verification_environment_guard",
      },
      secondary_constraints: [],
      all_retry_modes: ["verification_environment_guard"],
      must_do_first: ["produce_source_diff_before_verification"],
      must_not_do: ["unavailable_verification_before_edit"],
      only_after_diff_exists: ["run_available_narrow_check"],
    }),
  ].join("\n"));

  assert(gate, "expected parser to ignore an earlier invalid marker");
  assert.equal(gate.retryMode, "verification_environment_guard");
}

function blocksCompileAllVerificationBeforeDiff(): void {
  const gate = extractStructuredRetryTargetGate(buildVerificationDiffFirstTask());
  const violation = evaluateStructuredRetryTargetToolGate({
    gate,
    step: {
      type: "tool",
      tool: "shell",
      args: {
        command: "python -m compileall src",
      },
    },
    hasContentDiff: false,
    hasPostEditDiffInspection: false,
    consecutiveReadOnlyToolCallsBeforeDiff: 0,
    hasRequiredPythonSymbolReadBeforeDiff: false,
  });

  assert(violation, "expected compileall verification to be blocked before diff");
  assert.equal(violation.action, "verification_before_diff");
}

function blocksShellReadOnlyLoopAfterOneRead(): void {
  const gate = extractStructuredRetryTargetGate(buildReadOnlyLoopDiffFirstTask());
  const events = [
    {
      timestamp: new Date(0).toISOString(),
      role: "tool" as const,
      content: "Tool read_file\nResult:\nbefore",
      toolResultOk: true,
      toolCall: {
        toolName: "read_file" as const,
        args: { path: "src/widget.py" },
      },
    },
  ];
  const violation = evaluateStructuredRetryTargetToolGate({
    gate,
    step: {
      type: "tool",
      tool: "shell",
      args: {
        command: "git status --short",
      },
    },
    hasContentDiff: false,
    hasPostEditDiffInspection: false,
    consecutiveReadOnlyToolCallsBeforeDiff:
      countConsecutiveReadOnlyToolCallsBeforeDiff(events),
    hasRequiredPythonSymbolReadBeforeDiff:
      hasRequiredPythonSymbolReadBeforeDiff(events, gate),
  });

  assert(violation, "expected read-only shell loop to be blocked before diff");
  assert.equal(violation.action, "read_only_loop_before_diff");
}

function blocksTsxSmokeVerificationBeforeDiff(): void {
  const gate = extractStructuredRetryTargetGate(buildVerificationDiffFirstTask());
  const violation = evaluateStructuredRetryTargetToolGate({
    gate,
    step: {
      type: "tool",
      tool: "shell",
      args: {
        command: "tsx src/runtime/gitAdapterSmoke.ts",
      },
    },
    hasContentDiff: false,
    hasPostEditDiffInspection: false,
    consecutiveReadOnlyToolCallsBeforeDiff: 0,
    hasRequiredPythonSymbolReadBeforeDiff: false,
  });

  assert(violation, "expected tsx smoke verification to be blocked before diff");
  assert.equal(violation.action, "verification_before_diff");
}

function allowsDiagnosticPytestNodeIdBeforeDiff(): void {
  const gate = extractStructuredRetryTargetGate(buildVerificationDiffFirstTask());
  const violation = evaluateStructuredRetryTargetToolGate({
    gate,
    step: {
      type: "tool",
      tool: "shell",
      args: {
        command: "pytest tests/test_widget.py::test_x",
      },
    },
    hasContentDiff: false,
    hasPostEditDiffInspection: false,
    consecutiveReadOnlyToolCallsBeforeDiff: 0,
    hasRequiredPythonSymbolReadBeforeDiff: false,
  });

  assert.equal(violation, null);
}

function allowsDiagnosticPytestFileKeywordBeforeDiff(): void {
  const gate = extractStructuredRetryTargetGate(buildVerificationDiffFirstTask());
  const violation = evaluateStructuredRetryTargetToolGate({
    gate,
    step: {
      type: "tool",
      tool: "shell",
      args: {
        command: "pytest tests/test_widget.py -k test_x",
      },
    },
    hasContentDiff: false,
    hasPostEditDiffInspection: false,
    consecutiveReadOnlyToolCallsBeforeDiff: 0,
    hasRequiredPythonSymbolReadBeforeDiff: false,
  });

  assert.equal(violation, null);
}

function blocksBarePytestKeywordBeforeDiff(): void {
  const gate = extractStructuredRetryTargetGate(buildVerificationDiffFirstTask());
  const violation = evaluateStructuredRetryTargetToolGate({
    gate,
    step: {
      type: "tool",
      tool: "shell",
      args: {
        command: "pytest -k test_x",
      },
    },
    hasContentDiff: false,
    hasPostEditDiffInspection: false,
    consecutiveReadOnlyToolCallsBeforeDiff: 0,
    hasRequiredPythonSymbolReadBeforeDiff: false,
  });

  assert(violation, "expected bare pytest -k to be blocked before diff");
  assert.equal(violation.action, "verification_before_diff");
}

function blocksBarePytestMaxfailBeforeDiff(): void {
  const gate = extractStructuredRetryTargetGate(buildVerificationDiffFirstTask());
  const violation = evaluateStructuredRetryTargetToolGate({
    gate,
    step: {
      type: "tool",
      tool: "shell",
      args: {
        command: "pytest --maxfail=1",
      },
    },
    hasContentDiff: false,
    hasPostEditDiffInspection: false,
    consecutiveReadOnlyToolCallsBeforeDiff: 0,
    hasRequiredPythonSymbolReadBeforeDiff: false,
  });

  assert(violation, "expected bare pytest --maxfail=1 to be blocked before diff");
  assert.equal(violation.action, "verification_before_diff");
}

function blocksWriteIntentPythonShellBeforeDiff(): void {
  const gate = extractStructuredRetryTargetGate(buildVerificationDiffFirstTask());
  const commands = [
    "python -c \"from pathlib import Path; Path('src/widget.py').write_text('after')\"",
    "python -c \"from pathlib import Path; Path('src/widget.py').unlink()\"",
  ] as const;

  for (const command of commands) {
    const violation = evaluateStructuredRetryTargetToolGate({
      gate,
      step: {
        type: "tool",
        tool: "shell",
        args: { command },
      },
      hasContentDiff: false,
      hasPostEditDiffInspection: false,
      consecutiveReadOnlyToolCallsBeforeDiff: 0,
      hasRequiredPythonSymbolReadBeforeDiff: false,
    });

    assert(violation, `expected write-intent python shell to be blocked before diff: ${command}`);
    assert.equal(violation.action, "shell_write_before_diff");
  }
}

function blocksWriteIntentPosixShellBeforeDiff(): void {
  const gate = extractStructuredRetryTargetGate(buildVerificationDiffFirstTask());
  const commands = [
    "touch src/widget.py",
    "mv src/a.py src/b.py",
    "cp src/a.py src/b.py",
    "rm src/widget.py",
    "rm -f src/widget.py",
    "Remove-Item src/widget.py",
    "del src/widget.py",
    "truncate -s 0 src/widget.py",
    "tee src/widget.py",
    "env touch src/widget.py",
    "command touch src/widget.py",
    "command -- touch src/widget.py",
    "timeout 30 touch src/widget.py",
    "nohup touch src/widget.py",
    "nice touch src/widget.py",
    "exec touch src/widget.py",
    "exec -- touch src/widget.py",
    "exec -a alias -- touch src/widget.py",
    "bash -lc 'exec touch src/widget.py'",
    "time touch src/widget.py",
    "time -- touch src/widget.py",
    "stdbuf -oL touch src/widget.py",
    "xvfb-run touch src/widget.py",
    "uv run touch src/widget.py",
    "poetry run touch src/widget.py",
    "pipenv run touch src/widget.py",
  ] as const;

  for (const command of commands) {
    const violation = evaluateStructuredRetryTargetToolGate({
      gate,
      step: {
        type: "tool",
        tool: "shell",
        args: { command },
      },
      hasContentDiff: false,
      hasPostEditDiffInspection: false,
      consecutiveReadOnlyToolCallsBeforeDiff: 0,
      hasRequiredPythonSymbolReadBeforeDiff: false,
    });

    assert(violation, `expected POSIX write-intent shell to be blocked: ${command}`);
    assert.equal(violation.action, "shell_write_before_diff");
  }
}

function blocksDiagnosticPytestUnsafeSetupExpansionBeforeDiff(): void {
  const gate = extractStructuredRetryTargetGate(buildVerificationDiffFirstTask());
  const violation = evaluateStructuredRetryTargetToolGate({
    gate,
    step: {
      type: "tool",
      tool: "shell",
      args: {
        command: "cd $(touch src/widget.py); pytest tests/test_widget.py::test_x",
      },
    },
    hasContentDiff: false,
    hasPostEditDiffInspection: false,
    consecutiveReadOnlyToolCallsBeforeDiff: 0,
    hasRequiredPythonSymbolReadBeforeDiff: false,
  });

  assert(violation, "expected setup command substitution before pytest to be blocked");
  assert.equal(violation.action, "shell_write_before_diff");
}

function blocksDiagnosticPytestTrailingExpansionBeforeDiff(): void {
  const gate = extractStructuredRetryTargetGate(buildVerificationDiffFirstTask());
  const violation = evaluateStructuredRetryTargetToolGate({
    gate,
    step: {
      type: "tool",
      tool: "shell",
      args: {
        command: "pytest tests/test_widget.py::test_x $(touch src/widget.py)",
      },
    },
    hasContentDiff: false,
    hasPostEditDiffInspection: false,
    consecutiveReadOnlyToolCallsBeforeDiff: 0,
    hasRequiredPythonSymbolReadBeforeDiff: false,
  });

  assert(violation, "expected trailing command substitution after pytest selector to be blocked");
  assert.equal(violation.action, "shell_write_before_diff");
}

function blocksDiagnosticPytestEnvAssignmentBeforeDiff(): void {
  const gate = extractStructuredRetryTargetGate(buildVerificationDiffFirstTask());
  const violation = evaluateStructuredRetryTargetToolGate({
    gate,
    step: {
      type: "tool",
      tool: "shell",
      args: {
        command: "PYTEST_ADDOPTS=tests/test_other.py pytest tests/test_widget.py::test_x",
      },
    },
    hasContentDiff: false,
    hasPostEditDiffInspection: false,
    consecutiveReadOnlyToolCallsBeforeDiff: 0,
    hasRequiredPythonSymbolReadBeforeDiff: false,
  });

  assert(violation, "expected pytest env assignment before selector to be blocked");
  assert.equal(violation.action, "verification_before_diff");
}

function blocksDiagnosticPytestWrappedEnvAssignmentBeforeDiff(): void {
  const gate = extractStructuredRetryTargetGate(buildVerificationDiffFirstTask());
  const violation = evaluateStructuredRetryTargetToolGate({
    gate,
    step: {
      type: "tool",
      tool: "shell",
      args: {
        command: "bash -lc 'PYTEST_ADDOPTS=--maxfail=1 pytest tests/test_widget.py::test_x'",
      },
    },
    hasContentDiff: false,
    hasPostEditDiffInspection: false,
    consecutiveReadOnlyToolCallsBeforeDiff: 0,
    hasRequiredPythonSymbolReadBeforeDiff: false,
  });

  assert(violation, "expected wrapped pytest env assignment to be blocked");
  assert.equal(violation.action, "verification_before_diff");
}

function blocksDiagnosticPytestEmptyNodeIdBeforeDiff(): void {
  const gate = extractStructuredRetryTargetGate(buildVerificationDiffFirstTask());
  const violation = evaluateStructuredRetryTargetToolGate({
    gate,
    step: {
      type: "tool",
      tool: "shell",
      args: {
        command: "pytest tests/test_widget.py::",
      },
    },
    hasContentDiff: false,
    hasPostEditDiffInspection: false,
    consecutiveReadOnlyToolCallsBeforeDiff: 0,
    hasRequiredPythonSymbolReadBeforeDiff: false,
  });

  assert(violation, "expected empty pytest node id to be blocked");
  assert.equal(violation.action, "verification_before_diff");
}

function blocksDiagnosticPytestShellWrapperBeforeDiff(): void {
  const gate = extractStructuredRetryTargetGate(buildVerificationDiffFirstTask());
  const commands = [
    "bash -lc 'pytest tests/test_widget.py::test_x'",
    "sh -c 'pytest tests/test_widget.py::test_x'",
  ] as const;

  for (const command of commands) {
    const violation = evaluateStructuredRetryTargetToolGate({
      gate,
      step: {
        type: "tool",
        tool: "shell",
        args: { command },
      },
      hasContentDiff: false,
      hasPostEditDiffInspection: false,
      consecutiveReadOnlyToolCallsBeforeDiff: 0,
      hasRequiredPythonSymbolReadBeforeDiff: false,
    });

    assert(violation, `expected pytest shell wrapper before diff to be blocked: ${command}`);
    assert.equal(violation.action, "verification_before_diff");
  }
}

function blocksDiagnosticPytestKeywordEqualsBeforeDiff(): void {
  const gate = extractStructuredRetryTargetGate(buildVerificationDiffFirstTask());
  const violation = evaluateStructuredRetryTargetToolGate({
    gate,
    step: {
      type: "tool",
      tool: "shell",
      args: {
        command: "pytest tests/test_widget.py -k=test_x",
      },
    },
    hasContentDiff: false,
    hasPostEditDiffInspection: false,
    consecutiveReadOnlyToolCallsBeforeDiff: 0,
    hasRequiredPythonSymbolReadBeforeDiff: false,
  });

  assert(violation, "expected pytest -k=expr form to be blocked before diff");
  assert.equal(violation.action, "verification_before_diff");
}

function blocksWrappedDiagnosticPytestOuterTrailingCommandBeforeDiff(): void {
  const gate = extractStructuredRetryTargetGate(buildVerificationDiffFirstTask());
  const violation = evaluateStructuredRetryTargetToolGate({
    gate,
    step: {
      type: "tool",
      tool: "shell",
      args: {
        command: "bash -lc 'pytest tests/test_widget.py::test_x'; touch src/widget.py",
      },
    },
    hasContentDiff: false,
    hasPostEditDiffInspection: false,
    consecutiveReadOnlyToolCallsBeforeDiff: 0,
    hasRequiredPythonSymbolReadBeforeDiff: false,
  });

  assert(violation, "expected wrapped pytest with outer trailing command to be blocked");
  assert.equal(violation.action, "shell_write_before_diff");
}

function blocksWrappedDiagnosticPytestEnvAssignmentOuterTrailingCommandBeforeDiff(): void {
  const gate = extractStructuredRetryTargetGate(buildVerificationDiffFirstTask());
  const violation = evaluateStructuredRetryTargetToolGate({
    gate,
    step: {
      type: "tool",
      tool: "shell",
      args: {
        command:
          "bash -lc 'PYTEST_ADDOPTS=--maxfail=1 pytest tests/test_widget.py::test_x'; touch src/widget.py",
      },
    },
    hasContentDiff: false,
    hasPostEditDiffInspection: false,
    consecutiveReadOnlyToolCallsBeforeDiff: 0,
    hasRequiredPythonSymbolReadBeforeDiff: false,
  });

  assert(
    violation,
    "expected wrapped pytest env assignment with outer trailing command to be blocked",
  );
  assert.equal(violation.action, "shell_write_before_diff");
}

function blocksWrappedDiagnosticPytestSetupOuterTrailingCommandBeforeDiff(): void {
  const gate = extractStructuredRetryTargetGate(buildVerificationDiffFirstTask());
  const violation = evaluateStructuredRetryTargetToolGate({
    gate,
    step: {
      type: "tool",
      tool: "shell",
      args: {
        command: "bash -lc 'cd tests; pytest tests/test_widget.py::test_x'; touch src/widget.py",
      },
    },
    hasContentDiff: false,
    hasPostEditDiffInspection: false,
    consecutiveReadOnlyToolCallsBeforeDiff: 0,
    hasRequiredPythonSymbolReadBeforeDiff: false,
  });

  assert(
    violation,
    "expected wrapped pytest setup segment with outer trailing command to be blocked",
  );
  assert.equal(violation.action, "shell_write_before_diff");
}

function blocksWrappedDiagnosticPytestSetupAndOuterTrailingCommandBeforeDiff(): void {
  const gate = extractStructuredRetryTargetGate(buildVerificationDiffFirstTask());
  const violation = evaluateStructuredRetryTargetToolGate({
    gate,
    step: {
      type: "tool",
      tool: "shell",
      args: {
        command: "bash -lc 'cd tests && pytest tests/test_widget.py::test_x'; touch src/widget.py",
      },
    },
    hasContentDiff: false,
    hasPostEditDiffInspection: false,
    consecutiveReadOnlyToolCallsBeforeDiff: 0,
    hasRequiredPythonSymbolReadBeforeDiff: false,
  });

  assert(
    violation,
    "expected wrapped pytest setup && command with outer trailing command to be blocked",
  );
  assert.equal(violation.action, "shell_write_before_diff");
}

function blocksWrappedDiagnosticPytestCommandStringSuffixOuterTrailingCommandBeforeDiff(): void {
  const gate = extractStructuredRetryTargetGate(buildVerificationDiffFirstTask());
  const commands = [
    "bash -lc 'pytest tests/test_widget.py::test_x' --; touch src/widget.py",
    "bash -c 'pytest tests/test_widget.py::test_x' dummy; touch src/widget.py",
    "sh -c 'pytest tests/test_widget.py::test_x' dummy; touch src/widget.py",
    "bash -lc 'pytest tests/test_widget.py::test_x' > out; touch src/widget.py",
    "bash -lc 'pytest tests/test_widget.py::test_x' 2>&1; touch src/widget.py",
  ] as const;

  for (const command of commands) {
    const violation = evaluateStructuredRetryTargetToolGate({
      gate,
      step: {
        type: "tool",
        tool: "shell",
        args: { command },
      },
      hasContentDiff: false,
      hasPostEditDiffInspection: false,
      consecutiveReadOnlyToolCallsBeforeDiff: 0,
      hasRequiredPythonSymbolReadBeforeDiff: false,
    });

    assert(
      violation,
      `expected wrapped pytest command string suffix with outer trailing command to be blocked: ${command}`,
    );
    assert.equal(violation.action, "shell_write_before_diff");
  }
}

function blocksDiagnosticPytestEnvAndTimeoutWrapperExecutableBeforeDiff(): void {
  const gate = extractStructuredRetryTargetGate(buildVerificationDiffFirstTask());
  const commands = [
    "env PYTEST_ADDOPTS=--maxfail=1 pytest tests/test_widget.py::test_x; touch src/widget.py",
    "bash -lc 'env PYTEST_ADDOPTS=--maxfail=1 pytest tests/test_widget.py::test_x'; touch src/widget.py",
    "env PYTEST_ADDOPTS=tests/test_other.py pytest tests/test_widget.py::test_x",
    "timeout 30 pytest tests/test_widget.py::test_x; touch src/widget.py",
  ] as const;

  for (const command of commands) {
    const violation = evaluateStructuredRetryTargetToolGate({
      gate,
      step: {
        type: "tool",
        tool: "shell",
        args: { command },
      },
      hasContentDiff: false,
      hasPostEditDiffInspection: false,
      consecutiveReadOnlyToolCallsBeforeDiff: 0,
      hasRequiredPythonSymbolReadBeforeDiff: false,
    });

    assert(
      violation,
      `expected pytest wrapper executable before diff to be blocked: ${command}`,
    );
    assert.equal(
      violation.action,
      command.includes("touch src/widget.py")
        ? "shell_write_before_diff"
        : "verification_before_diff",
    );
  }
}

function blocksDiagnosticNestedWrapperExecutableShellBeforeDiff(): void {
  const gate = extractStructuredRetryTargetGate(buildVerificationDiffFirstTask());
  const commands = [
    "env bash -lc 'pytest tests/test_widget.py::test_x'; touch src/widget.py",
    "timeout 30 bash -lc 'pytest tests/test_widget.py::test_x'; touch src/widget.py",
    "env bash -lc 'python -m pytest -xvs tests/test_widget.py'; touch src/widget.py",
    "env bash -lc 'npm.cmd run check'; touch src/widget.py",
    "timeout 30 bash -lc 'tsx src/runtime/gitAdapterSmoke.ts'; touch src/widget.py",
  ] as const;

  for (const command of commands) {
    const violation = evaluateStructuredRetryTargetToolGate({
      gate,
      step: {
        type: "tool",
        tool: "shell",
        args: { command },
      },
      hasContentDiff: false,
      hasPostEditDiffInspection: false,
      consecutiveReadOnlyToolCallsBeforeDiff: 0,
      hasRequiredPythonSymbolReadBeforeDiff: false,
    });

    assert(
      violation,
      `expected nested pytest wrapper shell before diff to be blocked: ${command}`,
    );
    assert.equal(violation.action, "shell_write_before_diff");
  }
}

function blocksDiagnosticCommonWrapperExecutableBeforeDiff(): void {
  const gate = extractStructuredRetryTargetGate(buildVerificationDiffFirstTask());
  const commands = [
    "time pytest tests/test_widget.py::test_x; touch src/widget.py",
    "command pytest tests/test_widget.py::test_x; touch src/widget.py",
    "exec pytest tests/test_widget.py::test_x; touch src/widget.py",
    "nice pytest tests/test_widget.py::test_x; touch src/widget.py",
    "nohup pytest tests/test_widget.py::test_x; touch src/widget.py",
    "stdbuf -oL pytest tests/test_widget.py::test_x; touch src/widget.py",
    "xvfb-run pytest tests/test_widget.py::test_x; touch src/widget.py",
    "poetry run pytest tests/test_widget.py::test_x; touch src/widget.py",
    "uv run pytest tests/test_widget.py::test_x; touch src/widget.py",
    "pipenv run pytest tests/test_widget.py::test_x; touch src/widget.py",
  ] as const;

  for (const command of commands) {
    const violation = evaluateStructuredRetryTargetToolGate({
      gate,
      step: {
        type: "tool",
        tool: "shell",
        args: { command },
      },
      hasContentDiff: false,
      hasPostEditDiffInspection: false,
      consecutiveReadOnlyToolCallsBeforeDiff: 0,
      hasRequiredPythonSymbolReadBeforeDiff: false,
    });

    assert(
      violation,
      `expected common pytest wrapper executable before diff to be blocked: ${command}`,
    );
    assert.equal(violation.action, "shell_write_before_diff");
  }
}

function blocksDiagnosticCommandExecOptionTerminatorWrapperBeforeDiff(): void {
  const gate = extractStructuredRetryTargetGate(buildVerificationDiffFirstTask());
  const commands = [
    "command -- pytest tests/test_widget.py::test_x; touch src/widget.py",
    "exec -- pytest tests/test_widget.py::test_x; touch src/widget.py",
    "exec -a pytest-alias -- pytest tests/test_widget.py::test_x; touch src/widget.py",
  ] as const;

  for (const command of commands) {
    const violation = evaluateStructuredRetryTargetToolGate({
      gate,
      step: {
        type: "tool",
        tool: "shell",
        args: { command },
      },
      hasContentDiff: false,
      hasPostEditDiffInspection: false,
      consecutiveReadOnlyToolCallsBeforeDiff: 0,
      hasRequiredPythonSymbolReadBeforeDiff: false,
    });

    assert(
      violation,
      `expected command/exec option terminator wrapper before diff to be blocked: ${command}`,
    );
    assert.equal(violation.action, "shell_write_before_diff");
  }
}

function blocksSuspiciousVerificationAnchorFallbackBeforeDiff(): void {
  const gate = extractStructuredRetryTargetGate(buildVerificationDiffFirstTask());
  const commands = [
    "uv run --with pytest pytest tests/test_widget.py::test_x",
    "uv run --python 3.12 pytest tests/test_widget.py::test_x",
    "uv run --with=pytest pytest tests/test_widget.py::test_x",
    "nice -- pytest tests/test_widget.py::test_x",
    "nohup -- pytest tests/test_widget.py::test_x",
    "env bash -lc 'python -m pytest -xvs tests/test_widget.py'",
    "bash -lc 'pytest tests/test_widget.py::test_x' > out",
    "pytest tests/test_widget.py::test_x $(echo ok)",
    "command -- pytest tests/test_widget.py::test_x",
    "time pytest tests/test_widget.py::test_x",
  ] as const;

  for (const command of commands) {
    const violation = evaluateStructuredRetryTargetToolGate({
      gate,
      step: {
        type: "tool",
        tool: "shell",
        args: { command },
      },
      hasContentDiff: false,
      hasPostEditDiffInspection: false,
      consecutiveReadOnlyToolCallsBeforeDiff: 0,
      hasRequiredPythonSymbolReadBeforeDiff: false,
    });

    assert(
      violation,
      `expected suspicious verification anchor before diff to be blocked: ${command}`,
    );
    assert.equal(violation.action, "verification_before_diff");
  }
}

function blocksVerificationAfterShellCreatedDiffBeforeContentDiff(): void {
  const gate = extractStructuredRetryTargetGate(buildVerificationDiffFirstTask());
  const shellCreatedDiffEvent = {
    timestamp: new Date(0).toISOString(),
    role: "tool" as const,
    content: [
      "Tool shell",
      "COMMAND:",
      "python -c \"from pathlib import Path; Path('src/widget.py').write_text('after')\"",
    ].join("\n"),
    toolResultOk: true,
    toolCall: {
      toolName: "shell" as const,
      args: {
        command: "python -c \"from pathlib import Path; Path('src/widget.py').write_text('after')\"",
      },
    },
    changeLedgerEntry: createShellToolChangeLedgerEntry({
      command: "python -c \"from pathlib import Path; Path('src/widget.py').write_text('after')\"",
      ok: true,
      stdout: "",
      stderr: "",
      fileChanges: [
        createChangeLedgerFileChange({
          path: "src/widget.py",
          beforeContent: "before\n",
          afterContent: "after\n",
        }),
      ],
    }),
  };
  const hasContentDiff = hasCurrentWorkspaceContentDiffEvidence([
    shellCreatedDiffEvent,
  ]);
  const violation = evaluateStructuredRetryTargetToolGate({
    gate,
    step: {
      type: "tool",
      tool: "shell",
      args: {
        command: "npm.cmd run check",
      },
    },
    hasContentDiff,
    hasPostEditDiffInspection: false,
    consecutiveReadOnlyToolCallsBeforeDiff: 0,
    hasRequiredPythonSymbolReadBeforeDiff: false,
  });

  assert.equal(
    hasContentDiff,
    false,
    "shell-created diffs must not satisfy the pre-verification content diff gate",
  );
  assert.equal(
    violation?.action,
    "verification_before_diff",
    "shell-created diffs must not unlock broad verification before a repository edit-tool diff exists",
  );
}

function createChangeLedgerFileChange(params: {
  path: string;
  beforeContent: string | null;
  afterContent: string | null;
}) {
  const diff = buildFileDiffPreview(params);
  return {
    path: params.path,
    status: diff.status,
    beforeContent: params.beforeContent,
    afterContent: params.afterContent,
    diff,
  };
}

function buildVerificationDiffFirstTask(): string {
  return buildTaskWithStructuredRetryTarget({
    schema_version: 2,
    primary_repair_target: {
      retry_mode: "verification_environment_guard",
    },
    secondary_constraints: [],
    all_retry_modes: ["verification_environment_guard"],
    must_do_first: ["produce_source_diff_before_verification"],
    must_not_do: ["unavailable_verification_before_edit"],
    only_after_diff_exists: ["run_available_narrow_check"],
  });
}

function buildReadOnlyLoopDiffFirstTask(): string {
  return buildTaskWithStructuredRetryTarget({
    schema_version: 2,
    primary_repair_target: {
      retry_mode: "force_minimal_write_evidence",
    },
    secondary_constraints: [],
    all_retry_modes: ["force_minimal_write_evidence"],
    must_do_first: [
      "create_minimal_write_tool_diff",
      "inspect_git_diff_name_only",
    ],
    must_not_do: [
      "read_only_loop",
      "verification_before_edit",
      "final_without_write_tool",
    ],
    only_after_diff_exists: [
      "run_available_narrow_check",
      "emit_final_summary",
    ],
  });
}

function buildTaskWithStructuredRetryTarget(
  retryTarget: Record<string, unknown>,
): string {
  return [
    "Fix the bug in the repository.",
    "",
    "Wrapper structured retry target:",
    `WRAPPER_STRUCTURED_RETRY_TARGET_JSON: ${JSON.stringify(retryTarget)}`,
  ].join("\n");
}

function createRecordingTool(
  name: ToolDefinition["name"],
  executedTools: string[],
  result: {
    ok: boolean;
    content: string;
    changeLedgerEntry?: ReturnType<typeof createFileToolChangeLedgerEntry>;
  },
): ToolDefinition {
  return {
    name,
    description: `${name} stub`,
    argsDescription: "{}",
    async run() {
      executedTools.push(name);
      return result;
    },
  };
}

function createRecordingToolSequence(
  name: ToolDefinition["name"],
  executedTools: string[],
  results: Array<{
    ok: boolean;
    content: string;
    changeLedgerEntry?: ReturnType<typeof createFileToolChangeLedgerEntry>;
  }>,
): ToolDefinition {
  return {
    name,
    description: `${name} stub`,
    argsDescription: "{}",
    async run() {
      executedTools.push(name);
      const next = results.shift();
      assert(next, `No scripted result remained for ${name}.`);
      return next;
    },
  };
}

function createUnusedRepositoryContextReader() {
  const fail = async (): Promise<never> => {
    throw new Error("not used in this smoke");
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

void main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
