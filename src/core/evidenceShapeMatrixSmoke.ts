import assert from "node:assert/strict";
import type { ModelClient, ModelMessage } from "../adapters/model/base.js";
import { createFileToolChangeLedgerEntry } from "../runtime/changeLedger.js";
import { ToolRegistry } from "../runtime/toolRegistry.js";
import type { ToolDefinition } from "../tools/base.js";
import { AgentRunError, CodingAgent } from "./agent.js";
import { extractEvidenceShapeMatrix } from "./evidenceShapeMatrix.js";
import {
  extractStructuredRetryTargetGate,
  normalizeStructuredRetryTargetRequiredSymbolReadStep,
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
  extractsShapeMatrixFromHiddenStyleEvidence();
  doesNotTreatProtocolArrayOrReadWritePairAsShapeMatrix();
  extractsStructuredRetrySymbolFromTracebackWhenTargetOmittedFunction();
  preservesWideShapeMatrixParentReadFromSymbolNormalization();
  await blocksWriteUntilShapeMatrixEvidenceReadOccurs();
  await allowsTemporaryShellInspectionBeforeShapeMatrixEvidenceRead();
  await allowsPositionalOutFileShellInspectionBeforeShapeMatrixEvidenceRead();
  await allowsPositionalSetContentShellInspectionBeforeShapeMatrixEvidenceRead();
  await blocksShellSourceWriteBeforeShapeMatrixEvidenceRead();
  await allowsShapeMatrixEvidenceReadThroughStructuredReadOnlyLoop();
  await blocksReadOnlyLoopAfterShapeMatrixEvidenceBeforeDiff();
  await blocksReadOnlyLoopAfterLocalSiblingShapeMatrixEvidenceBeforeDiff();
  await allowsOneTargetedRecoveryReadAfterShapeMatrixEditMismatch();
  await allowsTargetedRecoveryAfterReadOnlyGateBudgetPressure();
  await recoversNarrowReplaceRangeAfterPythonEditSafetyViolation();
  await allowsAssignmentLineRetryWhenAssignmentNameIsPreserved();
  await materializesExactSymbolReadAfterPythonEditSafetyFailureBeforeUnsafeRecoveryTools();
  await infersSafetyRecoverySymbolFromPriorReadWhenDiagnosticOmitsFunctionName();
  await infersQualifiedSafetyRecoverySymbolFromReadFileSymbolHeader();
  await reportsUnresolvedReplacementNamesInSafetyRecoveryGuidance();
  await rejectsWrongMatrixTargetSymbolReadWhenSafetyFunctionNameExists();
  await doesNotFabricateSafetyRecoverySymbolFromHeaderlessPriorRead();
  await doesNotInferClassForTopLevelSafetyRangeAfterClassBody();
  await doesNotUseOverlapOnlyDefinitionInferenceToUnlockSiblingRetry();
  await infersSafetyRecoverySymbolAcrossMultiLineHeader();
  await normalizesShapeMatrixEarlyReturnSafetyRecoveryToAssignmentTargets();
  await recoversSameLineReplaceRangeAfterSingleLinePythonEditSafetyViolation();
  await acceptsEnclosingSymbolReadAfterNestedPythonEditSafetyViolation();
  await blocksHeaderTouchingReplaceRangeAfterBroadPythonSafetyRead();
  await blocksPreDiffReplaceRangeOutsideAlreadyReadTargetSymbol();
  await splitsBroadPreDiffReplaceRangeAcrossSiblingShapeHelpers();
  await allowsReplaceRangeAfterInvalidApplyPatchProtocolFollowingReadOnlyGate();
  await recoversReplaceRangeFromAdjacentReadOnlyBatchAfterReadOnlyGate();
  await normalizesLineRangeReadToRequiredTracebackSymbolBeforeEdit();
  await preservesSiblingShapeMatrixLineRangeReadBeforeExactSymbolRead();
  await blocksFinalUntilSiblingLocalShapeHelpersBothTouched();
  await blocksVerificationUntilSiblingLocalShapeHelpersBothTouched();
  await blocksPostDiffReadOnlyAndCompletionUntilSiblingLocalShapeHelpersBothTouched();
  console.log("Evidence shape matrix smoke passed.");
}

function extractsShapeMatrixFromHiddenStyleEvidence(): void {
  const matrix = extractEvidenceShapeMatrix(buildWcsTask());

  assert(matrix, "expected a shape matrix from empty list/array WCS evidence");
  assert(
    matrix.observedCalls.includes("wcs.wcs_pix2world([], [], 0)"),
    "matrix should retain the observed failing call shape",
  );
  assert(
    matrix.siblingSymbols.includes("wcs_world2pix"),
    "matrix should include the paired world2pix sibling for pix2world evidence",
  );
  assert(
    matrix.siblingSymbols.includes("all_pix2world") &&
      matrix.siblingSymbols.includes("all_world2pix"),
    "matrix should include sibling entrypoint variants in the same API family",
  );
  assert(
    matrix.testSymbols.includes("test_zero_size_input"),
    "matrix should extract the fail-to-pass test symbol",
  );
  assert(
    matrix.targetSymbols.includes("_return_list_of_arrays"),
    "matrix should extract the deepest traceback helper as a likely local edit target",
  );
  assert(
    matrix.shapeForms.some((shape) => /empty.*list/i.test(shape)),
    "matrix should record the empty-list shape obligation",
  );
}

function doesNotTreatProtocolArrayOrReadWritePairAsShapeMatrix(): void {
  const matrix = extractEvidenceShapeMatrix([
    "You are working in a real repository checkout for one SWE-bench instance.",
    "Task:",
    "ascii.qdp Table format assumes QDP commands are upper case",
    'The parser should accept "read serr 1 2" just like "READ SERR 1 2".',
    "If multiple tool calls are needed, emit one batch action object with a steps array.",
    "Fail-to-pass test hints:",
    "- astropy/io/ascii/tests/test_qdp.py::test_roundtrip[True]",
    ">>> Table.read('test.qdp',format='ascii.qdp')",
    "ValueError: Unrecognized QDP line: read serr 1 2",
  ].join("\n"));

  assert.equal(
    matrix,
    null,
    "protocol arrays plus read/write wording should not activate shape-matrix gates without real shape evidence",
  );
}

function extractsStructuredRetrySymbolFromTracebackWhenTargetOmittedFunction(): void {
  const gate = extractStructuredRetryTargetGate(
    buildWcsTaskWithStructuredRetryTarget({
      schema_version: 2,
      primary_repair_target: {
        retry_mode: "python_boundary_safe_local_edit",
        focus_files: ["astropy/wcs/wcs.py"],
        repair_target: {
          kind: "python_edit_safety_violation",
          path: "astropy/wcs/wcs.py",
          reason: "unsafe_implementation_boundary_hunk",
          startLine: 1213,
          endLine: 1242,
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
  );

  assert(gate, "expected a structured retry target gate");
  assert.equal(gate.requiredPythonSymbolRead?.path, "astropy/wcs/wcs.py");
  assert.equal(
    gate.requiredPythonSymbolRead?.symbol,
    "_return_list_of_arrays",
    "structured retry gate should recover the exact Python symbol from traceback evidence when the retry target omitted it",
  );
}

function preservesWideShapeMatrixParentReadFromSymbolNormalization(): void {
  const task = buildWcsTaskWithStructuredRetryTarget({
    schema_version: 2,
    primary_repair_target: {
      retry_mode: "python_boundary_safe_local_edit",
      focus_files: ["astropy/wcs/wcs.py"],
      repair_target: {
        kind: "python_edit_safety_violation",
        path: "astropy/wcs/wcs.py",
        reason: "unsafe_implementation_boundary_hunk",
        startLine: 1213,
        endLine: 1242,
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
      "emit_final_summary",
    ],
  });
  const gate = extractStructuredRetryTargetGate(task);
  const matrix = extractEvidenceShapeMatrix(task);
  assert(gate, "expected structured retry target gate");
  assert(matrix, "expected evidence shape matrix");

  const normalization = normalizeStructuredRetryTargetRequiredSymbolReadStep({
    gate,
    evidenceShapeMatrix: matrix,
    step: {
      type: "tool",
      tool: "read_file",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1200,
        endLine: 1275,
      },
    },
    hasContentDiff: false,
    hasRequiredPythonSymbolReadBeforeDiff: false,
  });

  assert.equal(
    normalization,
    null,
    "shape-matrix parent line-range reads should remain wide enough to expose sibling local forms before the exact leaf-symbol read is required",
  );
}

async function blocksWriteUntilShapeMatrixEvidenceReadOccurs(): Promise<void> {
  const executedTools: string[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1225,
        endLine: 1225,
        content: "            output = func(xy, origin)",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "wcs_world2pix|all_pix2world|all_world2pix|test_zero_size_input",
        glob: "*.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1225,
        endLine: 1225,
        content: "            output = func(xy, origin)",
      },
    }),
    '{"type":"final","summary":"Patched after shape matrix evidence."}',
  ]);
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("grep", executedTools, {
        ok: true,
        content:
          "astropy/wcs/wcs.py:1374:    def wcs_world2pix(self, *args, **kwargs):\n" +
          "astropy/wcs/wcs.py:1450:    def all_pix2world(self, *args, **kwargs):\n" +
          "astropy/wcs/wcs.py:1508:    def all_world2pix(self, *args, **kwargs):",
      }),
      createRecordingTool("replace_range", executedTools, {
        ok: true,
        content: "PATCHED E:/tmp/workspace/astropy/wcs/wcs.py\nrange=1225-1225",
        changeLedgerEntry: createFileToolChangeLedgerEntry({
          kind: "write_file",
          path: "astropy/wcs/wcs.py",
          beforeContent: "before\n",
          afterContent: "after\n",
          summary: "Patched astropy/wcs/wcs.py.",
        }),
      }),
    ]),
  );

  const result = await agent.run({
    task: buildWcsTask(),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "evidence-shape-matrix-gate-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
    maxSteps: 10,
  });

  assert.equal(result.finalSummary, "Patched after shape matrix evidence.");
  assert.deepEqual(
    executedTools,
    ["grep", "replace_range"],
    "first write should be blocked until a shape-matrix sibling/test evidence read occurs",
  );
  const diagnostics = result.events.flatMap((event) => event.diagnostics ?? []);
  const blockedWrite = diagnostics.find(
    (diagnostic) =>
      diagnostic.kind === "evidence_shape_matrix_gate" &&
      diagnostic.action === "write_before_shape_matrix_evidence",
  );
  assert(blockedWrite, "expected a shape-matrix write gate diagnostic");
}

async function allowsTemporaryShellInspectionBeforeShapeMatrixEvidenceRead(): Promise<void> {
  const executedTools: string[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command:
          "powershell -Command \"$lines = Get-Content astropy/wcs/wcs.py -Encoding UTF8; " +
          "($lines[1213..1294] -join [Environment]::NewLine) | Out-File -FilePath tmp_view.txt -Encoding UTF8; " +
          "Get-Content tmp_view.txt\"",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "wcs_world2pix|all_pix2world|all_world2pix|test_zero_size_input",
        glob: "*.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1225,
        endLine: 1225,
        content: "            output = func(xy, origin)",
      },
    }),
    '{"type":"final","summary":"Patched after temporary shell inspection and shape evidence."}',
  ]);
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("shell", executedTools, {
        ok: true,
        content:
          "1214:         def _return_list_of_arrays(axes, origin):\n" +
          "1236:         def _return_single_array(xy, origin):",
      }),
      createRecordingTool("grep", executedTools, {
        ok: true,
        content:
          "astropy/wcs/wcs.py:1374:    def wcs_world2pix(self, *args, **kwargs):\n" +
          "astropy/wcs/wcs.py:1450:    def all_pix2world(self, *args, **kwargs):\n" +
          "astropy/wcs/wcs.py:1508:    def all_world2pix(self, *args, **kwargs):",
      }),
      createRecordingTool("replace_range", executedTools, {
        ok: true,
        content: "PATCHED E:/tmp/workspace/astropy/wcs/wcs.py\nrange=1225-1225",
        changeLedgerEntry: createFileToolChangeLedgerEntry({
          kind: "write_file",
          path: "astropy/wcs/wcs.py",
          beforeContent: "before\n",
          afterContent: "after\n",
          summary: "Patched astropy/wcs/wcs.py.",
        }),
      }),
    ]),
  );

  const result = await agent.run({
    task: buildWcsTask(),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "evidence-shape-matrix-temp-shell-inspection-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
    maxSteps: 10,
  });

  assert.equal(
    result.finalSummary,
    "Patched after temporary shell inspection and shape evidence.",
  );
  assert.deepEqual(
    executedTools,
    ["shell", "grep", "replace_range"],
    "temporary shell inspection writes to tmp view files should not be treated as implementation writes",
  );
}

async function allowsPositionalOutFileShellInspectionBeforeShapeMatrixEvidenceRead(): Promise<void> {
  const executedTools: string[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command:
          "powershell -Command \"& {$lines = Get-Content astropy/wcs/wcs.py; " +
          "for ($i=1207; $i -lt 1295; $i++) { Write-Host ($($i+1).ToString() + ': ' + $lines[$i]) }} " +
          "| Out-File -Encoding utf8 _wcs_view.txt; Get-Content _wcs_view.txt\"",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "wcs_world2pix|all_pix2world|all_world2pix|test_zero_size_input",
        glob: "*.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1225,
        endLine: 1225,
        content: "            output = func(xy, origin)",
      },
    }),
    '{"type":"final","summary":"Patched after positional Out-File inspection and shape evidence."}',
  ]);
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("shell", executedTools, {
        ok: true,
        content:
          "1214:         def _return_list_of_arrays(axes, origin):\n" +
          "1236:         def _return_single_array(xy, origin):",
      }),
      createRecordingTool("grep", executedTools, {
        ok: true,
        content:
          "astropy/wcs/wcs.py:1374:    def wcs_world2pix(self, *args, **kwargs):\n" +
          "astropy/wcs/wcs.py:1450:    def all_pix2world(self, *args, **kwargs):\n" +
          "astropy/wcs/wcs.py:1508:    def all_world2pix(self, *args, **kwargs):",
      }),
      createRecordingTool("replace_range", executedTools, {
        ok: true,
        content: "PATCHED E:/tmp/workspace/astropy/wcs/wcs.py\nrange=1225-1225",
        changeLedgerEntry: createFileToolChangeLedgerEntry({
          kind: "write_file",
          path: "astropy/wcs/wcs.py",
          beforeContent: "before\n",
          afterContent: "after\n",
          summary: "Patched astropy/wcs/wcs.py.",
        }),
      }),
    ]),
  );

  const result = await agent.run({
    task: buildWcsTask(),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "evidence-shape-matrix-positional-outfile-inspection-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
    maxSteps: 10,
  });

  assert.equal(
    result.finalSummary,
    "Patched after positional Out-File inspection and shape evidence.",
  );
  assert.deepEqual(
    executedTools,
    ["shell", "grep", "replace_range"],
    "PowerShell Out-File positional temp view targets should not be treated as implementation writes",
  );
}

async function allowsPositionalSetContentShellInspectionBeforeShapeMatrixEvidenceRead(): Promise<void> {
  const executedTools: string[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command:
          "powershell -Command \"Get-Content astropy/wcs/wcs.py | Select-Object -Skip 1213 -First 80 " +
          "| Set-Content tmp_view.txt; Get-Content tmp_view.txt\"",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "wcs_world2pix|all_pix2world|all_world2pix|test_zero_size_input",
        glob: "*.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1225,
        endLine: 1225,
        content: "            output = func(xy, origin)",
      },
    }),
    '{"type":"final","summary":"Patched after positional Set-Content inspection and shape evidence."}',
  ]);
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("shell", executedTools, {
        ok: true,
        content:
          "1214:         def _return_list_of_arrays(axes, origin):\n" +
          "1236:         def _return_single_array(xy, origin):",
      }),
      createRecordingTool("grep", executedTools, {
        ok: true,
        content:
          "astropy/wcs/wcs.py:1374:    def wcs_world2pix(self, *args, **kwargs):\n" +
          "astropy/wcs/wcs.py:1450:    def all_pix2world(self, *args, **kwargs):\n" +
          "astropy/wcs/wcs.py:1508:    def all_world2pix(self, *args, **kwargs):",
      }),
      createRecordingTool("replace_range", executedTools, {
        ok: true,
        content: "PATCHED E:/tmp/workspace/astropy/wcs/wcs.py\nrange=1225-1225",
        changeLedgerEntry: createFileToolChangeLedgerEntry({
          kind: "write_file",
          path: "astropy/wcs/wcs.py",
          beforeContent: "before\n",
          afterContent: "after\n",
          summary: "Patched astropy/wcs/wcs.py.",
        }),
      }),
    ]),
  );

  const result = await agent.run({
    task: buildWcsTask(),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "evidence-shape-matrix-positional-setcontent-inspection-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
    maxSteps: 10,
  });

  assert.equal(
    result.finalSummary,
    "Patched after positional Set-Content inspection and shape evidence.",
  );
  assert.deepEqual(
    executedTools,
    ["shell", "grep", "replace_range"],
    "PowerShell Set-Content positional temp view targets should not be treated as implementation writes",
  );
}

async function blocksShellSourceWriteBeforeShapeMatrixEvidenceRead(): Promise<void> {
  const executedTools: string[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command:
          "powershell -Command \"$lines = Get-Content astropy/wcs/wcs.py -Encoding UTF8; " +
          "$lines | Set-Content -Path astropy/wcs/wcs.py -Encoding UTF8\"",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "wcs_world2pix|all_pix2world|all_world2pix|test_zero_size_input",
        glob: "*.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1225,
        endLine: 1225,
        content: "            output = func(xy, origin)",
      },
    }),
    '{"type":"final","summary":"Patched after shell source write was blocked."}',
  ]);
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("shell", executedTools, {
        ok: true,
        content: "unexpected source write",
      }),
      createRecordingTool("grep", executedTools, {
        ok: true,
        content:
          "astropy/wcs/wcs.py:1374:    def wcs_world2pix(self, *args, **kwargs):\n" +
          "astropy/wcs/wcs.py:1450:    def all_pix2world(self, *args, **kwargs):\n" +
          "astropy/wcs/wcs.py:1508:    def all_world2pix(self, *args, **kwargs):",
      }),
      createRecordingTool("replace_range", executedTools, {
        ok: true,
        content: "PATCHED E:/tmp/workspace/astropy/wcs/wcs.py\nrange=1225-1225",
        changeLedgerEntry: createFileToolChangeLedgerEntry({
          kind: "write_file",
          path: "astropy/wcs/wcs.py",
          beforeContent: "before\n",
          afterContent: "after\n",
          summary: "Patched astropy/wcs/wcs.py.",
        }),
      }),
    ]),
  );

  const result = await agent.run({
    task: buildWcsTask(),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "evidence-shape-matrix-shell-source-write-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
    maxSteps: 10,
  });

  assert.equal(
    result.finalSummary,
    "Patched after shell source write was blocked.",
  );
  assert.deepEqual(
    executedTools,
    ["grep", "replace_range"],
    "shell writes targeting source files should still be blocked before shape evidence",
  );
  const diagnostics = result.events.flatMap((event) => event.diagnostics ?? []);
  const blockedWrite = diagnostics.find(
    (diagnostic) =>
      diagnostic.kind === "evidence_shape_matrix_gate" &&
      diagnostic.action === "write_before_shape_matrix_evidence",
  );
  assert(blockedWrite, "expected shell source write to remain gated");
}

async function allowsShapeMatrixEvidenceReadThroughStructuredReadOnlyLoop(): Promise<void> {
  const executedTools: string[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1216,
        endLine: 1242,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "wcs_world2pix|all_pix2world|all_world2pix|test_zero_size_input",
        glob: "*.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1225,
        endLine: 1225,
        content: "            output = func(xy, origin)",
      },
    }),
    '{"type":"final","summary":"Patched after structured read-only loop allowed matrix evidence."}',
  ]);
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("read_file", executedTools, {
        ok: true,
        content:
          "FILE astropy/wcs/wcs.py\n" +
          "1216:         def _return_list_of_arrays(axes, origin):\n" +
          "1224:             xy = _array2string_stack(axes)\n" +
          "1225:             output = func(xy, origin)",
      }),
      createRecordingTool("grep", executedTools, {
        ok: true,
        content: "astropy/wcs/wcs.py:1508:    def all_world2pix(self, *args, **kwargs):",
      }),
      createRecordingTool("replace_range", executedTools, {
        ok: true,
        content: "PATCHED E:/tmp/workspace/astropy/wcs/wcs.py\nrange=1225-1225",
        changeLedgerEntry: createFileToolChangeLedgerEntry({
          kind: "write_file",
          path: "astropy/wcs/wcs.py",
          beforeContent: "before\n",
          afterContent: "after\n",
          summary: "Patched astropy/wcs/wcs.py.",
        }),
      }),
    ]),
  );

  const result = await agent.run({
    task: buildWcsTaskWithStructuredRetryTarget({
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
        "read_only_loop",
        "final_without_write_tool",
      ],
      only_after_diff_exists: [
        "emit_final_summary",
      ],
    }),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "evidence-shape-matrix-read-only-loop-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    maxSteps: 10,
  });

  assert.equal(
    result.finalSummary,
    "Patched after structured read-only loop allowed matrix evidence.",
  );
  assert.deepEqual(
    executedTools,
    ["read_file", "grep", "replace_range"],
    "shape-matrix evidence reads should remain allowed after one exploratory read even when structured retry forbids read-only loops",
  );
}

async function blocksReadOnlyLoopAfterShapeMatrixEvidenceBeforeDiff(): Promise<void> {
  const executedTools: string[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "test_zero_size_input",
        glob: "*.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1208,
        endLine: 1295,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command:
          "powershell -Command \"$lines = Get-Content astropy/wcs/wcs.py; ($lines[1207..1289]) -join \\\"`n\\\"\"",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1208,
        endLine: 1295,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "_return_list_of_arrays|_return_single_array",
        glob: "wcs.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command:
          "powershell -Command \"Get-Content astropy/wcs/wcs.py | Select-Object -Skip 1213 -First 80 | Set-Content tmp_view.txt; Get-Content tmp_view.txt\"",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "tmp_view.txt",
        startLine: 1,
        endLine: 80,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "tmp_view.txt",
        startLine: 1,
        endLine: 80,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1225,
        endLine: 1225,
        content: "            output = func(xy, origin)",
      },
    }),
    '{"type":"final","summary":"Patched after shape-matrix read-only loop was blocked."}',
  ]);
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("grep", executedTools, {
        ok: true,
        content:
          "astropy/wcs/tests/test_wcs.py:489:test_zero_size_input\n" +
          "astropy/wcs/wcs.py:1508:    def all_world2pix(self, *args, **kwargs):",
      }),
      createRecordingTool("read_file", executedTools, {
        ok: true,
        content:
          "FILE astropy/wcs/wcs.py\n" +
          "1208:     def _array_converter(self, func, sky, *args, ra_dec_order=False):\n" +
          "1214:         def _return_list_of_arrays(axes, origin):\n" +
          "1236:         def _return_single_array(xy, origin):\n" +
          "1269:             return _return_list_of_arrays(axes, origin)\n" +
          "1272:             return _return_single_array(xy, origin)",
      }),
      createRecordingTool("shell", executedTools, {
        ok: true,
        content:
          "1214:         def _return_list_of_arrays(axes, origin):\n" +
          "1236:         def _return_single_array(xy, origin):",
      }),
      createRecordingTool("replace_range", executedTools, {
        ok: true,
        content: "PATCHED E:/tmp/workspace/astropy/wcs/wcs.py\nrange=1225-1225",
        changeLedgerEntry: createFileToolChangeLedgerEntry({
          kind: "write_file",
          path: "astropy/wcs/wcs.py",
          beforeContent: "before\n",
          afterContent: "after\n",
          summary: "Patched astropy/wcs/wcs.py.",
        }),
      }),
    ]),
  );

  const result = await agent.run({
    task: buildWcsTask(),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "evidence-shape-matrix-read-only-loop-after-evidence-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
    maxSteps: 14,
  });

  assert.equal(
    result.finalSummary,
    "Patched after shape-matrix read-only loop was blocked.",
  );
  assert.deepEqual(
    executedTools,
    [
      "grep",
      "read_file",
      "shell",
      "read_file",
      "grep",
      "shell",
      "read_file",
      "replace_range",
    ],
    "after enough shape-matrix evidence reads, another read-only step should be blocked before the edit",
  );
  const diagnostics = result.events.flatMap((event) => event.diagnostics ?? []);
  const blockedReadLoop = diagnostics.find(
    (diagnostic) =>
      diagnostic.kind === "evidence_shape_matrix_gate" &&
      diagnostic.action === "read_only_loop_after_shape_matrix_evidence",
  );
  assert(blockedReadLoop, "expected shape-matrix read-only loop diagnostic");
}

async function blocksReadOnlyLoopAfterLocalSiblingShapeMatrixEvidenceBeforeDiff(): Promise<void> {
  const executedTools: string[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1208,
        endLine: 1295,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1214,
        endLine: 1280,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command:
          "powershell -Command \"$lines = Get-Content astropy/wcs/wcs.py; $lines[1207..1289]\"",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "tmp_view.txt",
        startLine: 1,
        endLine: 80,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "_return_list_of_arrays|_return_single_array",
        glob: "astropy/wcs/wcs.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command:
          "powershell -Command \"Get-Content astropy/wcs/wcs.py -TotalCount 1290 | Select-Object -Last 90 | Set-Content tmp_view.txt -Encoding ascii\"",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "tmp_view.txt",
        startLine: 1,
        endLine: 80,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command:
          "powershell -Command \"$lines = Get-Content astropy/wcs/wcs.py; $lines[1200..1290] | Set-Content tmp_view.txt -Encoding ascii\"",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1224,
        endLine: 1225,
        content:
          "            if xy.shape[0] == 0:\n" +
          "                output = np.zeros((0, self.naxis))\n" +
          "            else:\n" +
          "                output = func(xy, origin)",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1240,
        endLine: 1241,
        content:
          "            if xy.shape[0] == 0:\n" +
          "                output = xy.reshape((0, self.naxis))\n" +
          "            else:\n" +
          "                output = func(xy, origin)",
      },
    }),
    '{"type":"final","summary":"Patched after local sibling shape-matrix read-only loop was blocked."}',
  ]);
  const sourceBefore = buildWcsArrayConverterFixtureSource("none");
  const sourceAfterList = buildWcsArrayConverterFixtureSource("list");
  const sourceAfterBoth = buildWcsArrayConverterFixtureSource("both");
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("read_file", executedTools, {
        ok: true,
        content:
          "FILE astropy/wcs/wcs.py\n" +
          "1208:     def _array_converter(self, func, sky, *args, ra_dec_order=False):\n" +
          "1214:         def _return_list_of_arrays(axes, origin):\n" +
          "1236:         def _return_single_array(xy, origin):\n" +
          "1269:             return _return_list_of_arrays(axes, origin)\n" +
          "1272:             return _return_single_array(xy, origin)",
      }),
      createRecordingTool("shell", executedTools, {
        ok: true,
        content:
          "1214:         def _return_list_of_arrays(axes, origin):\n" +
          "1236:         def _return_single_array(xy, origin):",
      }),
      createRecordingTool("grep", executedTools, {
        ok: true,
        content:
          "astropy/wcs/wcs.py:1214:        def _return_list_of_arrays(axes, origin):\n" +
          "astropy/wcs/wcs.py:1236:        def _return_single_array(xy, origin):",
      }),
      createSequencedRecordingTool("replace_range", executedTools, [
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/astropy/wcs/wcs.py\nrange=1224-1225",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "write_file",
            path: "astropy/wcs/wcs.py",
            beforeContent: sourceBefore,
            afterContent: sourceAfterList,
            summary: "Patched list helper after local sibling evidence.",
          }),
        },
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/astropy/wcs/wcs.py\nrange=1240-1241",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "write_file",
            path: "astropy/wcs/wcs.py",
            beforeContent: sourceAfterList,
            afterContent: sourceAfterBoth,
            summary: "Patched single-array helper after local sibling evidence.",
          }),
        },
      ]),
    ]),
  );

  const result = await agent.run({
    task: buildWcsTask(),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "shape-matrix-local-sibling-search-to-edit-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
    maxSteps: 14,
  });

  assert.equal(
    result.finalSummary,
    "Patched after local sibling shape-matrix read-only loop was blocked.",
  );
  assert.deepEqual(
    executedTools,
    [
      "read_file",
      "read_file",
      "shell",
      "read_file",
      "grep",
      "shell",
      "read_file",
      "replace_range",
      "replace_range",
    ],
    "after local sibling shape forms are known, another tmp-view read-only loop should be blocked and the next repository edit should run",
  );
  const diagnostics = result.events.flatMap((event) => event.diagnostics ?? []);
  const blockedReadLoop = diagnostics.find(
    (diagnostic) =>
      diagnostic.kind === "evidence_shape_matrix_gate" &&
      diagnostic.action === "read_only_loop_after_shape_matrix_evidence" &&
      Array.isArray(diagnostic.localSiblingSymbols) &&
      diagnostic.localSiblingSymbols.includes("_return_single_array"),
  );
  assert(
    blockedReadLoop,
    "expected local-sibling shape-matrix read-only loop diagnostic",
  );
  assert(
    typeof blockedReadLoop.message === "string" &&
      blockedReadLoop.message.includes("replace_range"),
    "read-only loop gate should explicitly steer the next action to a line-range repository edit",
  );
}

async function allowsOneTargetedRecoveryReadAfterShapeMatrixEditMismatch(): Promise<void> {
  const executedTools: string[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "test_zero_size_input",
        glob: "*.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1208,
        endLine: 1295,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command:
          "powershell -Command \"$lines = Get-Content astropy/wcs/wcs.py; ($lines[1207..1289]) -join \\\"`n\\\"\"",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1208,
        endLine: 1295,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "_return_list_of_arrays|_return_single_array",
        glob: "wcs.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command:
          "powershell -Command \"Get-Content astropy/wcs/wcs.py | Select-Object -Skip 1213 -First 80 | Set-Content tmp_view.txt; Get-Content tmp_view.txt\"",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "tmp_view.txt",
        startLine: 1,
        endLine: 80,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "apply_patch",
      args: {
        path: "astropy/wcs/wcs.py",
        search:
          "        def _return_list_of_arrays(axes, origin):\n" +
          "            try:\n" +
          "                axes = np.broadcast_arrays(*axes)",
        replace:
          "        def _return_list_of_arrays(axes, origin):\n" +
          "            if any(x.size == 0 for x in axes):\n" +
          "                return axes\n\n" +
          "            try:\n" +
          "                axes = np.broadcast_arrays(*axes)",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1208,
        endLine: 1295,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1214,
        endLine: 1280,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1214,
        endLine: 1242,
        content:
          "        def _return_list_of_arrays(axes, origin):\n" +
          "            if any(x.size == 0 for x in axes):\n" +
          "                return axes\n\n" +
          "            try:\n" +
          "                axes = np.broadcast_arrays(*axes)",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "astropy/wcs/wcs.py",
        symbol: "WCS._array_converter",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1214,
        endLine: 1280,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1224,
        endLine: 1225,
        content:
          "            if xy.shape[0] == 0:\n" +
          "                output = np.zeros((0, self.naxis))\n" +
          "            else:\n" +
          "                output = func(xy, origin)",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1240,
        endLine: 1241,
        content:
          "            if xy.shape[0] == 0:\n" +
          "                output = xy.reshape((0, self.naxis))\n" +
          "            else:\n" +
          "                output = func(xy, origin)",
      },
    }),
    '{"type":"final","summary":"Converged after targeted recovery reads."}',
  ]);
  const sourceBefore = buildWcsArrayConverterFixtureSource("none");
  const sourceAfterList = buildWcsArrayConverterFixtureSource("list");
  const sourceAfterBoth = buildWcsArrayConverterFixtureSource("both");
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("grep", executedTools, {
        ok: true,
        content:
          "astropy/wcs/tests/test_wcs.py:97:def test_zero_size_input():\n" +
          "astropy/wcs/wcs.py:1214:        def _return_list_of_arrays(axes, origin):\n" +
          "astropy/wcs/wcs.py:1236:        def _return_single_array(xy, origin):",
      }),
      createRecordingTool("read_file", executedTools, {
        ok: true,
        content:
          "FILE astropy/wcs/wcs.py\n" +
          "1208:     def _array_converter(self, func, sky, *args, ra_dec_order=False):\n" +
          "1214:         def _return_list_of_arrays(axes, origin):\n" +
          "1236:         def _return_single_array(xy, origin):\n" +
          "1269:             return _return_list_of_arrays(axes, origin)\n" +
          "1272:             return _return_single_array(xy, origin)",
      }),
      createRecordingTool("shell", executedTools, {
        ok: true,
        content:
          "1214:         def _return_list_of_arrays(axes, origin):\n" +
          "1236:         def _return_single_array(xy, origin):",
      }),
      createRecordingTool("apply_patch", executedTools, {
        ok: false,
        content:
          "Search string not found in E:/tmp/workspace/astropy/wcs/wcs.py.\n" +
          "SUGGESTED_REPLACE_RANGE_CANDIDATE:\n" +
          '{"path":"astropy/wcs/wcs.py","startLine":1214,"endLine":1216,"content":"..."}',
      }),
      createSequencedRecordingTool("replace_range", executedTools, [
        {
          ok: false,
          content:
            "Python boundary safety check failed for astropy/wcs/wcs.py: replacing lines 1214-1242 in _array_converter._return_list_of_arrays introduces an empty/shape guarded early return before the existing broadcast/reshape/output post-processing path.",
          diagnostics: [
            {
              kind: "python_edit_safety_violation",
              reason: "shape_matrix_early_return_before_postprocessing",
              path: "astropy/wcs/wcs.py",
              startLine: 1214,
              endLine: 1242,
            },
          ],
        },
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/astropy/wcs/wcs.py\nrange=1224-1225",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "write_file",
            path: "astropy/wcs/wcs.py",
            beforeContent: sourceBefore,
            afterContent: sourceAfterList,
            summary: "Patched list helper output construction.",
          }),
        },
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/astropy/wcs/wcs.py\nrange=1240-1241",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "write_file",
            path: "astropy/wcs/wcs.py",
            beforeContent: sourceAfterList,
            afterContent: sourceAfterBoth,
            summary: "Patched single-array sibling helper.",
          }),
        },
      ]),
    ]),
  );

  const result = await agent.run({
    task: buildWcsTask(),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "shape-matrix-edit-mismatch-recovery-read-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
    maxSteps: 18,
  });

  assert.equal(result.finalSummary, "Converged after targeted recovery reads.");
  assert.deepEqual(
    executedTools,
    [
      "grep",
      "read_file",
      "shell",
      "read_file",
      "grep",
      "shell",
      "read_file",
      "apply_patch",
      "read_file",
      "replace_range",
      "read_file",
      "replace_range",
      "replace_range",
    ],
    "after an edit mismatch or Python edit-safety failure, one same-file read_file recovery read should be allowed so the next replace_range can converge",
  );
  const diagnostics = result.events.flatMap((event) => event.diagnostics ?? []);
  const blockedReadAfterSafetyRecoveryRead = diagnostics.find(
    (diagnostic) =>
      diagnostic.kind === "evidence_shape_matrix_gate" &&
      diagnostic.action === "python_edit_safety_minimal_replace_range_retry" &&
      typeof diagnostic.message === "string" &&
      diagnostic.message.includes("NEXT TOOL MUST BE replace_range"),
  );
  assert(
    blockedReadAfterSafetyRecoveryRead,
    "after an early-return Python safety failure recovery read, the gate should require the next replace_range with compressed guidance",
  );
}

async function allowsTargetedRecoveryAfterReadOnlyGateBudgetPressure(): Promise<void> {
  const executedTools: string[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1208,
        endLine: 1295,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1214,
        endLine: 1280,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command:
          "powershell -Command \"$lines = Get-Content astropy/wcs/wcs.py; $lines[1207..1289]\"",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "tmp_view.txt",
        startLine: 1,
        endLine: 80,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "_return_list_of_arrays|_return_single_array",
        glob: "astropy/wcs/wcs.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command:
          "powershell -Command \"Get-Content astropy/wcs/wcs.py -TotalCount 1290 | Select-Object -Last 90 | Set-Content tmp_view.txt -Encoding ascii\"",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "tmp_view.txt",
        startLine: 1,
        endLine: 80,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1214,
        endLine: 1280,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command:
          "powershell -Command \"$c = Get-Content astropy/wcs/wcs.py; for ($i=1213; $i -lt 1280; $i++) { '{0}: {1}' -f ($i+1), $c[$i] }\"",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "_return_list_of_arrays|_return_single_array",
        glob: "astropy/wcs/wcs.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "tmp_view.txt",
        startLine: 1,
        endLine: 80,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command:
          "powershell -Command \"$lines = Get-Content astropy/wcs/wcs.py; $lines[1200..1290] | Set-Content tmp_view.txt -Encoding ascii\"",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1214,
        endLine: 1280,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "apply_patch",
      args: {
        path: "astropy/wcs/wcs.py",
        search:
          "            output = func(xy, origin)\n" +
          "            if ra_dec_order and sky == 'output':",
        replace:
          "            if xy.shape[0] == 0:\n" +
          "                output = np.zeros((0, self.naxis))\n" +
          "            else:\n" +
          "                output = func(xy, origin)\n" +
          "            if ra_dec_order and sky == 'output':",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1214,
        endLine: 1280,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1224,
        endLine: 1225,
        content:
          "            if xy.shape[0] == 0:\n" +
          "                output = np.zeros((0, self.naxis))\n" +
          "            else:\n" +
          "                output = func(xy, origin)",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1240,
        endLine: 1241,
        content:
          "            if xy.shape[0] == 0:\n" +
          "                output = xy.reshape((0, self.naxis))\n" +
          "            else:\n" +
          "                output = func(xy, origin)",
      },
    }),
    '{"type":"final","summary":"Recovered after gated read-only loop and edit mismatch."}',
  ]);
  const sourceBefore = buildWcsArrayConverterFixtureSource("none");
  const sourceAfterList = buildWcsArrayConverterFixtureSource("list");
  const sourceAfterBoth = buildWcsArrayConverterFixtureSource("both");
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("read_file", executedTools, {
        ok: true,
        content:
          "FILE astropy/wcs/wcs.py\n" +
          "1208:     def _array_converter(self, func, sky, *args, ra_dec_order=False):\n" +
          "1214:         def _return_list_of_arrays(axes, origin):\n" +
          "1236:         def _return_single_array(xy, origin):\n" +
          "1269:             return _return_list_of_arrays(axes, origin)\n" +
          "1272:             return _return_single_array(xy, origin)",
      }),
      createRecordingTool("shell", executedTools, {
        ok: true,
        content:
          "1214:         def _return_list_of_arrays(axes, origin):\n" +
          "1236:         def _return_single_array(xy, origin):",
      }),
      createRecordingTool("grep", executedTools, {
        ok: true,
        content:
          "astropy/wcs/wcs.py:1214:        def _return_list_of_arrays(axes, origin):\n" +
          "astropy/wcs/wcs.py:1236:        def _return_single_array(xy, origin):",
      }),
      createRecordingTool("apply_patch", executedTools, {
        ok: false,
        content:
          "Search string not found in E:/tmp/workspace/astropy/wcs/wcs.py.\n" +
          "SUGGESTED_REPLACE_RANGE_CANDIDATE:\n" +
          '{"path":"astropy/wcs/wcs.py","startLine":1224,"endLine":1225,"content":"..."}',
      }),
      createSequencedRecordingTool("replace_range", executedTools, [
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/astropy/wcs/wcs.py\nrange=1224-1225",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "write_file",
            path: "astropy/wcs/wcs.py",
            beforeContent: sourceBefore,
            afterContent: sourceAfterList,
            summary: "Patched list helper after edit mismatch.",
          }),
        },
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/astropy/wcs/wcs.py\nrange=1240-1241",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "write_file",
            path: "astropy/wcs/wcs.py",
            beforeContent: sourceAfterList,
            afterContent: sourceAfterBoth,
            summary: "Patched single-array helper after edit mismatch.",
          }),
        },
      ]),
    ]),
  );

  const result = await agent.run({
    task: buildWcsTask(),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "shape-matrix-gated-loop-edit-mismatch-recovery-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
    maxSteps: 20,
  });

  assert.equal(
    result.finalSummary,
    "Recovered after gated read-only loop and edit mismatch.",
  );
  assert.deepEqual(
    executedTools,
    [
      "read_file",
      "read_file",
      "shell",
      "read_file",
      "grep",
      "shell",
      "read_file",
      "apply_patch",
      "read_file",
      "replace_range",
      "replace_range",
    ],
    "after repeated shape-matrix read-only gates, an edit mismatch should still get one focused same-file recovery read before line-range edits",
  );
}

async function recoversNarrowReplaceRangeAfterPythonEditSafetyViolation(): Promise<void> {
  const executedTools: string[] = [];
  const observedReadArgs: Record<string, unknown>[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "decode_points|test_empty_input_arrays",
        glob: "*.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 10,
        endLine: 20,
        content:
          "    if len(args) == self.ndim + 1:\n" +
          "        return _return_list_of_arrays(args[:-1], args[-1])",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 10,
        endLine: 20,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "axes",
        glob: "pkg/shape_ops.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command: "git status",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "repo_symbols",
      args: {
        name: "_convert",
        family: "python",
        root: ".",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "list_files",
      args: {
        path: "pkg",
        depth: 1,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command: "python -m pytest pkg/tests/test_shape_ops.py::test_empty_input_arrays",
      },
    }),
    '{"type":"final","summary":"Premature no-diff finish after safety failure."}',
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "pkg/shape_ops.py",
        symbol: "_convert",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 10,
        endLine: 20,
        content: "    return _return_list_of_arrays(axes, origin)",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/other.py",
        startLine: 14,
        endLine: 15,
        content: "    return []",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 16,
        endLine: 17,
        content:
          "        if all(axis.size == 0 for axis in axes):\n" +
          "            return [axis.copy() for axis in axes]",
      },
    }),
    '{"type":"final","summary":"Recovered through minimal safety-guided replace_range."}',
  ]);
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("grep", executedTools, {
        ok: true,
        content:
          "pkg/shape_ops.py:42:    def decode_points(self, *args):\n" +
          "pkg/tests/test_shape_ops.py:12:def test_empty_input_arrays():",
      }),
      createRecordingTool("read_file", executedTools, {
        ok: true,
        content:
          "FILE pkg/shape_ops.py\n" +
          "SYMBOL _convert | kind=function | lines=8-24\n" +
          "12:         axes = args[:-1]\n" +
          "16:         result = _return_list_of_arrays(axes, origin)",
        onRun(args) {
          observedReadArgs.push(args);
        },
      }),
      createSequencedRecordingTool("replace_range", executedTools, [
        {
          ok: false,
          content:
            "Python boundary safety check failed for pkg/shape_ops.py: replacing lines 10-20 in _convert would remove local assignment still used later (axes).",
          diagnostics: [
            {
              kind: "python_edit_safety_violation",
              reason: "removed_local_assignment_with_later_use",
              path: "pkg/shape_ops.py",
              startLine: 10,
              endLine: 20,
              functionName: "_convert",
              names: ["axes"],
              removedLines: [12],
            },
          ],
        },
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/pkg/shape_ops.py\nrange=16-17",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "write_file",
            path: "pkg/shape_ops.py",
            beforeContent: "before\n",
            afterContent: "after\n",
            summary: "Patched pkg/shape_ops.py after safety recovery.",
          }),
        },
      ]),
      createRecordingTool("shell", executedTools, {
        ok: true,
        content: "unexpected shell execution",
      }),
      createRecordingTool("repo_symbols", executedTools, {
        ok: true,
        content: "unexpected repo_symbols execution",
      }),
      createRecordingTool("list_files", executedTools, {
        ok: true,
        content: "unexpected list_files execution",
      }),
    ]),
  );

  const result = await agent.run({
    task: buildGenericPythonShapeSafetyTask(),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "python-edit-safety-minimal-replace-range-recovery-smoke",
    repositoryContext: "Workspace summary: generic Python test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
    maxSteps: 30,
  });

  assert.equal(
    result.finalSummary,
    "Recovered through minimal safety-guided replace_range.",
  );
  assert.deepEqual(
    executedTools,
    ["grep", "replace_range", "read_file", "replace_range"],
    "after a Python edit-safety violation, only the exact symbol reread and the final narrower same-file replace_range should execute",
  );
  assert.deepEqual(
    observedReadArgs,
    [
      {
        path: "pkg/shape_ops.py",
        symbol: "_convert",
      },
    ],
    "the recovery read must be the exact same-file symbol read from the safety diagnostic",
  );
  const diagnostics = result.events.flatMap((event) => event.diagnostics ?? []);
  const safetyRecoveryDiagnostics = diagnostics.filter(
    (diagnostic) =>
      diagnostic.kind === "evidence_shape_matrix_gate" &&
      diagnostic.action === "python_edit_safety_minimal_replace_range_retry",
  );
  const blockedTools = safetyRecoveryDiagnostics.map((diagnostic) =>
    diagnostic.blockedTool ?? "final"
  );
  assert(
    blockedTools.includes("read_file") &&
      blockedTools.includes("grep") &&
      blockedTools.includes("shell") &&
      blockedTools.includes("repo_symbols") &&
      blockedTools.includes("list_files") &&
      blockedTools.includes("final") &&
      blockedTools.includes("replace_range"),
    "safety recovery should gate read-only, shell, repo/list, final, and invalid replace_range attempts",
  );
  assert(
    safetyRecoveryDiagnostics.some((diagnostic) =>
      typeof diagnostic.message === "string" &&
      diagnostic.message.includes("strictly narrower")
    ),
    "same-range retry should be rejected with narrower-range guidance",
  );
}

async function allowsAssignmentLineRetryWhenAssignmentNameIsPreserved(): Promise<void> {
  const executedTools: string[] = [];
  const observedReadArgs: Record<string, unknown>[] = [];
  const observedReplaceArgs: Record<string, unknown>[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "_line_type|test_qdp",
        glob: "*.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "astropy/io/ascii/qdp.py",
        startLine: 71,
        endLine: 78,
        content:
          "    line_or_command = line_upper if re.match(_command_re, line_upper) else line\n" +
          "    match = re.match(_type_re, line_or_command)\n" +
          "    if match is None:\n" +
          "        raise ValueError(f\"Unrecognized QDP line: {line}\")\n",
      },
    }),
    '{"type":"final","summary":"Premature finish after assignment-preservation safety failure."}',
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "astropy/io/ascii/qdp.py",
        symbol: "_line_type",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "astropy/io/ascii/qdp.py",
        startLine: 76,
        endLine: 76,
        content: "    match = _line_type_re.match(line_upper)\n",
      },
    }),
    '{"type":"final","summary":"Recovered by editing the assignment line while preserving the assignment name."}',
  ]);
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("grep", executedTools, {
        ok: true,
        content:
          "astropy/io/ascii/qdp.py:20:def _line_type(line, delimiter=None):\n" +
          "astropy/io/ascii/tests/test_qdp.py:10:def test_get_tables_from_qdp_file(tmp_path):",
      }),
      createRecordingTool("read_file", executedTools, {
        ok: true,
        content:
          "FILE astropy/io/ascii/qdp.py\n" +
          "SYMBOL _line_type | kind=function | lines=20-86\n" +
          "71:     _type_re = rf\"^\\s*((?P<command>{_command_re})|(?P<new>{_new_re})|(?P<data>{_data_re})?)\\s*(\\!(?P<comment>.*))?\\s*$\"\n" +
          "72:     _line_type_re = re.compile(_type_re)\n" +
          "73:     line = line.strip()\n" +
          "74:     if not line:\n" +
          "75:         return \"comment\"\n" +
          "76:     match = _line_type_re.match(line)\n" +
          "77:\n" +
          "78:     if match is None:\n" +
          "79:         raise ValueError(f\"Unrecognized QDP line: {line}\")",
        onRun(args) {
          observedReadArgs.push(args);
        },
      }),
      createSequencedRecordingTool("replace_range", executedTools, [
        {
          ok: false,
          content:
            "Python boundary safety check failed for astropy/io/ascii/qdp.py: replacing lines 71-78 in _line_type would remove local assignments still used later (line, match). Keep the local setup-assignment cluster in place and edit the smallest downstream branch or return logic instead. Reread the exact Python symbol body before retrying.",
          diagnostics: [
            {
              kind: "python_edit_safety_violation",
              reason: "rewrote_local_assignment_cluster",
              path: "astropy/io/ascii/qdp.py",
              startLine: 71,
              endLine: 78,
              functionName: "_line_type",
              names: ["line", "match"],
              removedLines: [73, 76],
            },
          ],
        },
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/astropy/io/ascii/qdp.py\nrange=76-76",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "write_file",
            path: "astropy/io/ascii/qdp.py",
            beforeContent: "before\n",
            afterContent: "after\n",
            summary: "Patched qdp.py by preserving the match assignment.",
          }),
          onRun(args) {
            observedReplaceArgs.push(args);
          },
        },
      ]),
    ]),
  );

  const result = await agent.run({
    task: buildQdpCaseInsensitiveTask(),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "python-edit-safety-assignment-line-preserved-smoke",
    repositoryContext: "Workspace summary: Astropy QDP parser test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
    maxSteps: 12,
  });

  assert.equal(
    result.finalSummary,
    "Recovered by editing the assignment line while preserving the assignment name.",
  );
  assert.deepEqual(
    executedTools,
    ["grep", "replace_range", "read_file", "replace_range"],
    "the safety recovery should allow a narrower assignment-line retry after the exact symbol reread",
  );
  assert.deepEqual(
    observedReadArgs,
    [
      {
        path: "astropy/io/ascii/qdp.py",
        symbol: "_line_type",
      },
    ],
  );
  assert.deepEqual(
    observedReplaceArgs,
    [
      {
        path: "astropy/io/ascii/qdp.py",
        startLine: 76,
        endLine: 76,
        content: "    match = _line_type_re.match(line_upper)\n",
      },
    ],
    "the assignment-preserving retry should execute rather than being blocked as a dangerous-line edit",
  );

  const diagnostics = result.events.flatMap((event) => event.diagnostics ?? []);
  assert(
    diagnostics.some((diagnostic) =>
      diagnostic.kind === "evidence_shape_matrix_gate" &&
      diagnostic.action === "python_edit_safety_minimal_replace_range_retry" &&
      typeof diagnostic.message === "string" &&
      diagnostic.message.includes("Preserve local assignment name(s): line, match") &&
      !diagnostic.message.includes("dangerous line 76") &&
      !diagnostic.message.includes("protected line 76")
    ),
    "recovery guidance should describe assignment preservation without forbidding the assignment line itself",
  );
}

async function materializesExactSymbolReadAfterPythonEditSafetyFailureBeforeUnsafeRecoveryTools(): Promise<void> {
  const unsafeRecoverySteps = [
    {
      name: "line-range read",
      step: {
        type: "tool",
        tool: "read_file",
        args: {
          path: "pkg/shape_ops.py",
          startLine: 18,
          endLine: 31,
        },
      },
    },
    {
      name: "premature replace_range",
      step: {
        type: "tool",
        tool: "replace_range",
        args: {
          path: "pkg/shape_ops.py",
          startLine: 21,
          endLine: 22,
          content: "            output = []",
        },
      },
    },
    {
      name: "premature apply_patch",
      step: {
        type: "tool",
        tool: "apply_patch",
        args: {
          path: "pkg/shape_ops.py",
          search: "            output = func(xy, origin)",
          replace: "            output = []",
        },
      },
    },
    {
      name: "shell write intent",
      step: {
        type: "tool",
        tool: "shell",
        args: {
          command:
            "powershell -Command \"Set-Content pkg/shape_ops.py 'unsafe rewrite'\"",
        },
      },
    },
  ] as const;

  for (const unsafeRecovery of unsafeRecoverySteps) {
    const executedTools: string[] = [];
    const readFileArgs: Record<string, unknown>[] = [];
    const model = new SequencedModelClient([
      JSON.stringify({
        type: "tool",
        tool: "grep",
        args: {
          pattern: "_return_list_of_arrays|test_empty_input_arrays",
          glob: "pkg/**/*.py",
        },
      }),
      JSON.stringify({
        type: "tool",
        tool: "replace_range",
        args: {
          path: "pkg/shape_ops.py",
          startLine: 18,
          endLine: 28,
          content:
            "        def _return_list_of_arrays(axes, origin):\n" +
            "            if any(axis.size == 0 for axis in axes):\n" +
            "                return axes",
        },
      }),
      JSON.stringify(unsafeRecovery.step),
      JSON.stringify({
        type: "tool",
        tool: "replace_range",
        args: {
          path: "pkg/shape_ops.py",
          startLine: 21,
          endLine: 21,
          content:
            "            output = [] if xy.shape[0] == 0 else func(xy, origin)",
        },
      }),
      JSON.stringify({
        type: "final",
        summary: `Recovered after materialized read for ${unsafeRecovery.name}.`,
      }),
    ]);
    const agent = new CodingAgent(
      model,
      new ToolRegistry([
        createRecordingTool("grep", executedTools, {
          ok: true,
          content:
            "pkg/tests/test_shape_ops.py:12:def test_empty_input_arrays():\n" +
            "pkg/shape_ops.py:18:        def _return_list_of_arrays(axes, origin):",
        }),
        createRecordingTool("read_file", executedTools, {
          ok: true,
          content:
            "FILE pkg/shape_ops.py\n" +
            "SYMBOL _convert._return_list_of_arrays | kind=function | lines=18-31\n" +
            "18:         def _return_list_of_arrays(axes, origin):\n" +
            "19:             axes = np.broadcast_arrays(*axes)\n" +
            "20:             xy = np.hstack([axis.reshape((axis.size, 1)) for axis in axes])\n" +
            "21:             output = func(xy, origin)\n" +
            "22:             return [output[:, idx] for idx in range(output.shape[1])]",
          onRun: (args) => {
            readFileArgs.push(args);
          },
        }),
        createSequencedRecordingTool("replace_range", executedTools, [
          {
            ok: false,
            content:
              "Python boundary safety check failed for pkg/shape_ops.py: replacing lines 18-28 in _convert._return_list_of_arrays introduces an empty/shape guarded early return before the existing broadcast/reshape/output post-processing path.",
            diagnostics: [
              {
                kind: "python_edit_safety_violation",
                reason: "shape_matrix_early_return_before_postprocessing",
                path: "pkg/shape_ops.py",
                startLine: 18,
                endLine: 28,
                functionName: "_convert._return_list_of_arrays",
                message:
                  "Python boundary safety check failed for pkg/shape_ops.py: preserve post-processing.",
              },
            ],
          },
          {
            ok: true,
            content: "PATCHED E:/tmp/workspace/pkg/shape_ops.py\nrange=21-22",
            changeLedgerEntry: createFileToolChangeLedgerEntry({
              kind: "write_file",
              path: "pkg/shape_ops.py",
              beforeContent: "before",
              afterContent: "after",
              summary: "Patched empty output construction.",
            }),
          },
        ]),
        createRecordingTool("apply_patch", executedTools, {
          ok: false,
          content: "apply_patch should not execute during safety recovery read materialization",
        }),
        createRecordingTool("shell", executedTools, {
          ok: false,
          content: "shell should not execute during safety recovery read materialization",
        }),
      ]),
    );

    const result = await agent.run({
      task: buildGenericPythonShapeSafetyTask(),
      workspaceRoot: "E:/tmp/workspace",
      approvalMode: "on-request",
      role: "implementer",
      runId: `python-safety-materialized-read-${unsafeRecovery.name}`,
      repositoryContext: "Workspace summary: generic Python shape repo.",
      repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
      maxSteps: 10,
    });

    assert.equal(
      result.finalSummary,
      `Recovered after materialized read for ${unsafeRecovery.name}.`,
    );
    assert.deepEqual(
      executedTools,
      ["grep", "replace_range", "read_file", "replace_range"],
      `${unsafeRecovery.name} should be normalized to one materialized symbol read before the narrow edit`,
    );
    assert.deepEqual(
      readFileArgs,
      [
        {
          path: "pkg/shape_ops.py",
          symbol: "_convert._return_list_of_arrays",
        },
      ],
      `${unsafeRecovery.name} should materialize the exact recovery symbol read`,
    );

    const diagnostics = result.events.flatMap((event) => event.diagnostics ?? []);
    assert(
      diagnostics.some((diagnostic) =>
        diagnostic.kind === "python_edit_safety_recovery_symbol_read_materialized" &&
        diagnostic.originalTool === unsafeRecovery.step.tool
      ),
      `${unsafeRecovery.name} should record the tool normalization diagnostic`,
    );
    const promptAfterMaterializedRead = model.requests
      .slice(3)
      .map((request) => request[1]?.content ?? "")
      .join("\n--- request ---\n");
    assert(
      promptAfterMaterializedRead.includes("SYMBOL _convert._return_list_of_arrays"),
      `${unsafeRecovery.name} should feed the materialized symbol body back to the model`,
    );
  }
}

async function infersSafetyRecoverySymbolFromPriorReadWhenDiagnosticOmitsFunctionName(): Promise<void> {
  const executedTools: string[] = [];
  const readFileArgs: Record<string, unknown>[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "test_empty_input_arrays|RST",
        glob: "pkg/**/*.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "pkg/rst.py",
        startLine: 30,
        endLine: 80,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/rst.py",
        startLine: 35,
        endLine: 41,
        content:
          "class RST(FixedWidth):\n" +
          "    header_rows = []\n" +
          "    data_class = RSTData",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command: "git status",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/rst.py",
        startLine: 38,
        endLine: 39,
        content:
          "    header_class = RSTHeader\n" +
          "    data_class = RSTData",
      },
    }),
    JSON.stringify({
      type: "final",
      summary: "Recovered after inferred class-symbol safety read.",
    }),
  ]);
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("grep", executedTools, {
        ok: true,
        content:
          "pkg/tests/test_shape_ops.py:12:def test_empty_input_arrays():\n" +
          "pkg/rst.py:35:class RST(FixedWidth):",
      }),
      createSequencedRecordingTool("read_file", executedTools, [
        {
          ok: true,
          content:
            "FILE pkg/rst.py\n" +
            "35: class RST(FixedWidth):\n" +
            "36:     \"\"\"reStructuredText simple table.\"\"\"\n" +
            "37:\n" +
            "38:     header_class = RSTHeader\n" +
            "39:     data_class = RSTData\n" +
            "40:\n" +
            "41:     def __init__(self):\n" +
            "42:         super().__init__()",
          onRun: (args) => {
            readFileArgs.push(args);
          },
        },
        {
          ok: true,
          content:
            "FILE pkg/rst.py\n" +
            "SYMBOL RST | kind=class | lines=35-80\n" +
            "35: class RST(FixedWidth):\n" +
            "36:     \"\"\"reStructuredText simple table.\"\"\"\n" +
            "37:\n" +
            "38:     header_class = RSTHeader\n" +
            "39:     data_class = RSTData\n" +
            "40:\n" +
            "41:     def __init__(self):\n" +
            "42:         super().__init__()",
          onRun: (args) => {
            readFileArgs.push(args);
          },
        },
      ]),
      createSequencedRecordingTool("replace_range", executedTools, [
        {
          ok: false,
          content:
            "Python boundary safety check failed for pkg/rst.py: the requested edit range 35-41 is too broad for a Python implementation change (span=7, touches_def_class, touches_docstring). Reread the exact function or method body and retry with a smaller body-local edit.",
          diagnostics: [
            {
              kind: "python_edit_safety_violation",
              reason: "unsafe_implementation_boundary_hunk",
              path: "pkg/rst.py",
              startLine: 35,
              endLine: 41,
              message:
                "Python boundary safety check failed for pkg/rst.py: broad class edit.",
            },
          ],
        },
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/pkg/rst.py\nrange=38-39",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "write_file",
            path: "pkg/rst.py",
            beforeContent: "before\n",
            afterContent: "after\n",
            summary: "Patched pkg/rst.py after inferred symbol recovery.",
          }),
        },
      ]),
      createRecordingTool("shell", executedTools, {
        ok: true,
        content: "unexpected shell execution",
      }),
    ]),
  );

  const result = await agent.run({
    task: buildGenericPythonShapeSafetyTask(),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "python-edit-safety-inferred-symbol-recovery-smoke",
    repositoryContext: "Workspace summary: generic Python shape repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
    maxSteps: 12,
  });

  assert.equal(
    result.finalSummary,
    "Recovered after inferred class-symbol safety read.",
  );
  assert.deepEqual(
    executedTools,
    ["grep", "read_file", "replace_range", "read_file", "replace_range"],
    "a safety diagnostic without functionName should infer the recovery symbol from the already-read same-file definition range and materialize that read before shell/read/edit drift",
  );
  assert.deepEqual(
    readFileArgs,
    [
      {
        path: "pkg/rst.py",
        startLine: 30,
        endLine: 80,
      },
      {
        path: "pkg/rst.py",
        symbol: "RST",
      },
    ],
  );
  const diagnostics = result.events.flatMap((event) => event.diagnostics ?? []);
  assert(
    diagnostics.some((diagnostic) =>
      diagnostic.kind === "python_edit_safety_recovery_symbol_read_materialized" &&
      diagnostic.safetyFunctionName === "RST"
    ),
    "the recovery read materialization should use the inferred class symbol",
  );
}

async function infersQualifiedSafetyRecoverySymbolFromReadFileSymbolHeader(): Promise<void> {
  const executedTools: string[] = [];
  const readFileArgs: Record<string, unknown>[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "_return_list_of_arrays|test_empty_input_arrays",
        glob: "pkg/**/*.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 18,
        endLine: 31,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 19,
        endLine: 20,
        content:
          "            axes = []\n" +
          "            xy = np.empty((0, self.ndim))",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command: "git status",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 20,
        endLine: 20,
        content: "            xy = np.empty((0, self.ndim))",
      },
    }),
    JSON.stringify({
      type: "final",
      summary: "Recovered after qualified symbol-header safety read.",
    }),
  ]);
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("grep", executedTools, {
        ok: true,
        content:
          "pkg/tests/test_shape_ops.py:12:def test_empty_input_arrays():\n" +
          "pkg/shape_ops.py:18:        def _return_list_of_arrays(axes, origin):",
      }),
      createSequencedRecordingTool("read_file", executedTools, [
        {
          ok: true,
          content:
            "FILE pkg/shape_ops.py\n" +
            "SYMBOL Codec._convert._return_list_of_arrays | kind=function | lines=18-31\n" +
            "18:         def _return_list_of_arrays(axes, origin):\n" +
            "19:             axes = np.broadcast_arrays(*axes)\n" +
            "20:             xy = np.hstack([axis.reshape((axis.size, 1)) for axis in axes])\n" +
            "21:             output = func(xy, origin)\n" +
            "22:             return [output[:, idx] for idx in range(output.shape[1])]",
          onRun: (args) => {
            readFileArgs.push(args);
          },
        },
        {
          ok: true,
          content:
            "FILE pkg/shape_ops.py\n" +
            "SYMBOL Codec._convert._return_list_of_arrays | kind=function | lines=18-31\n" +
            "18:         def _return_list_of_arrays(axes, origin):\n" +
            "19:             axes = np.broadcast_arrays(*axes)\n" +
            "20:             xy = np.hstack([axis.reshape((axis.size, 1)) for axis in axes])\n" +
            "21:             output = func(xy, origin)\n" +
            "22:             return [output[:, idx] for idx in range(output.shape[1])]",
          onRun: (args) => {
            readFileArgs.push(args);
          },
        },
      ]),
      createSequencedRecordingTool("replace_range", executedTools, [
        {
          ok: false,
          content:
            "Python boundary safety check failed for pkg/shape_ops.py: replacing lines 19-20 needs recovery before retry.",
          diagnostics: [
            {
              kind: "python_edit_safety_violation",
              reason: "unsafe_implementation_boundary_hunk",
              path: "pkg/shape_ops.py",
              startLine: 19,
              endLine: 20,
              message:
                "Python boundary safety check failed for pkg/shape_ops.py: reread the symbol body before retry.",
            },
          ],
        },
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/pkg/shape_ops.py\nrange=20-20",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "write_file",
            path: "pkg/shape_ops.py",
            beforeContent: "before\n",
            afterContent: "after\n",
            summary: "Patched pkg/shape_ops.py after qualified symbol recovery.",
          }),
        },
      ]),
      createRecordingTool("shell", executedTools, {
        ok: true,
        content: "unexpected shell execution",
      }),
    ]),
  );

  const result = await agent.run({
    task: buildGenericPythonShapeSafetyTask(),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "python-edit-safety-qualified-symbol-header-recovery-smoke",
    repositoryContext: "Workspace summary: generic Python shape repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
    maxSteps: 12,
  });

  assert.equal(
    result.finalSummary,
    "Recovered after qualified symbol-header safety read.",
  );
  assert.deepEqual(
    executedTools,
    ["grep", "read_file", "replace_range", "read_file", "replace_range"],
  );
  assert.deepEqual(
    readFileArgs,
    [
      {
        path: "pkg/shape_ops.py",
        startLine: 18,
        endLine: 31,
      },
      {
        path: "pkg/shape_ops.py",
        symbol: "Codec._convert._return_list_of_arrays",
      },
    ],
    "when read_file provides a qualified SYMBOL header, recovery should materialize that qualified symbol rather than an unqualified nested def name",
  );
  const diagnostics = result.events.flatMap((event) => event.diagnostics ?? []);
  assert(
    diagnostics.some((diagnostic) =>
      diagnostic.kind === "python_edit_safety_recovery_symbol_read_materialized" &&
      diagnostic.safetyFunctionName === "Codec._convert._return_list_of_arrays"
    ),
    "recovery diagnostics should preserve the qualified SYMBOL header name even when numbered def lines are truncated",
  );
}

async function reportsUnresolvedReplacementNamesInSafetyRecoveryGuidance(): Promise<void> {
  const executedTools: string[] = [];
  const readFileArgs: Record<string, unknown>[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "serialize|test_empty_input_arrays",
        glob: "pkg/**/*.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/serializer.py",
        startLine: 119,
        endLine: 126,
        content:
          "        return \"%s.%s[%r]\" % (module, enum_class.__qualname__, self.value.name)",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "pkg/serializer.py",
        startLine: 119,
        endLine: 126,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/serializer.py",
        startLine: 123,
        endLine: 123,
        content:
          "        return \"%s.%s\" % (self.value.__class__.__module__, self.value.__class__.__qualname__)",
      },
    }),
    JSON.stringify({
      type: "final",
      summary: "Recovered after unresolved-name safety guidance.",
    }),
  ]);
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("grep", executedTools, {
        ok: true,
        content:
          "pkg/tests/test_shape_ops.py:12:def test_empty_input_arrays():\n" +
          "pkg/serializer.py:119:def serialize(self):",
      }),
      createRecordingTool("read_file", executedTools, {
        ok: true,
        content:
          "FILE pkg/serializer.py\n" +
          "SYMBOL serialize | kind=function | lines=119-126\n" +
          "119:     def serialize(self):\n" +
          "120:         enum_cls = self.value.__class__\n" +
          "121:         module = enum_cls.__module__\n" +
          "122:         return \"%s.%s\" % (module, enum_cls.__qualname__)",
        onRun: (args) => {
          readFileArgs.push(args);
        },
      }),
      createSequencedRecordingTool("replace_range", executedTools, [
        {
          ok: false,
          content:
            "Python boundary safety check failed for pkg/serializer.py: the replacement for lines 119-126 in serialize introduces names not available in the current function scope (enum_class, import_set).",
          diagnostics: [
            {
              kind: "python_edit_safety_violation",
              reason: "unresolved_replacement_names",
              path: "pkg/serializer.py",
              startLine: 119,
              endLine: 126,
              functionName: "serialize",
              names: ["enum_class", "import_set"],
              message:
                "Python boundary safety check failed for pkg/serializer.py: unresolved names.",
            },
          ],
        },
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/pkg/serializer.py\nrange=123-123",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "write_file",
            path: "pkg/serializer.py",
            beforeContent: "before\n",
            afterContent: "after\n",
            summary: "Patched pkg/serializer.py after unresolved-name recovery.",
          }),
        },
      ]),
    ]),
  );

  const result = await agent.run({
    task: buildGenericPythonShapeSafetyTask(),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "python-edit-safety-unresolved-name-guidance-smoke",
    repositoryContext: "Workspace summary: generic Python serializer repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
    maxSteps: 12,
  });

  assert.equal(
    result.finalSummary,
    "Recovered after unresolved-name safety guidance.",
  );
  assert.deepEqual(
    executedTools,
    ["grep", "replace_range", "read_file", "replace_range"],
  );
  assert.deepEqual(
    readFileArgs,
    [
      {
        path: "pkg/serializer.py",
        symbol: "serialize",
      },
    ],
    "unresolved-name recovery should materialize the exact diagnostic symbol read before retry edit",
  );
  const diagnostics = result.events.flatMap((event) => event.diagnostics ?? []);
  assert(
    diagnostics.some((diagnostic) =>
      diagnostic.kind === "evidence_shape_matrix_gate" &&
      diagnostic.action === "python_edit_safety_minimal_replace_range_retry" &&
      Array.isArray(diagnostic.safetyNames) &&
      diagnostic.safetyNames.includes("enum_class") &&
      typeof diagnostic.message === "string" &&
      diagnostic.message.includes("Unresolved replacement name(s): enum_class, import_set")
    ),
    "unresolved-name safety recovery should expose the unavailable names in both diagnostics and executable guidance",
  );
  assert(
    result.events.some((event) =>
      typeof event.content === "string" &&
      event.content.includes("Auto-materialized the required Python edit-safety recovery symbol read") &&
      event.content.includes("Safety names: enum_class, import_set")
    ),
    "auto-materialized recovery read event text should include Safety names for artifact grepability",
  );
}

async function rejectsWrongMatrixTargetSymbolReadWhenSafetyFunctionNameExists(): Promise<void> {
  const executedTools: string[] = [];
  const readFileArgs: Record<string, unknown>[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "deserialize|serialize|test_empty_input_arrays",
        glob: "pkg/**/*.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/serializer.py",
        startLine: 119,
        endLine: 126,
        content:
          "        return \"%s.%s[%r]\" % (module, enum_class.__qualname__, self.value.name)",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "pkg/serializer.py",
        symbol: "deserialize",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "pkg/serializer.py",
        symbol: "serialize",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/serializer.py",
        startLine: 123,
        endLine: 123,
        content:
          "        return \"%s.%s\" % (self.value.__class__.__module__, self.value.__class__.__qualname__)",
      },
    }),
    JSON.stringify({
      type: "final",
      summary: "Recovered after rejecting wrong matrix fallback symbol.",
    }),
  ]);
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("grep", executedTools, {
        ok: true,
        content:
          "pkg/tests/test_shape_ops.py:12:def test_empty_input_arrays():\n" +
          "pkg/serializer.py:99:def deserialize(value):\n" +
          "pkg/serializer.py:119:def serialize(self):",
      }),
      createRecordingTool("read_file", executedTools, {
        ok: true,
        content:
          "FILE pkg/serializer.py\n" +
          "SYMBOL serialize | kind=function | lines=119-126\n" +
          "119:     def serialize(self):\n" +
          "120:         enum_cls = self.value.__class__\n" +
          "121:         module = enum_cls.__module__\n" +
          "122:         return \"%s.%s\" % (module, enum_cls.__qualname__)",
        onRun: (args) => {
          readFileArgs.push(args);
        },
      }),
      createSequencedRecordingTool("replace_range", executedTools, [
        {
          ok: false,
          content:
            "Python boundary safety check failed for pkg/serializer.py: the replacement for lines 119-126 in serialize introduces names not available in the current function scope (enum_class).",
          diagnostics: [
            {
              kind: "python_edit_safety_violation",
              reason: "unresolved_replacement_names",
              path: "pkg/serializer.py",
              startLine: 119,
              endLine: 126,
              functionName: "serialize",
              names: ["enum_class"],
              message:
                "Python boundary safety check failed for pkg/serializer.py: unresolved names.",
            },
          ],
        },
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/pkg/serializer.py\nrange=123-123",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "write_file",
            path: "pkg/serializer.py",
            beforeContent: "before\n",
            afterContent: "after\n",
            summary: "Patched pkg/serializer.py after exact-symbol recovery.",
          }),
        },
      ]),
    ]),
  );

  const result = await agent.run({
    task: buildSerializerWrongTracebackTargetTask(),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "python-edit-safety-reject-wrong-matrix-fallback-smoke",
    repositoryContext: "Workspace summary: generic Python serializer repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
    maxSteps: 14,
  });

  assert.equal(
    result.finalSummary,
    "Recovered after rejecting wrong matrix fallback symbol.",
  );
  assert.deepEqual(
    readFileArgs,
    [
      {
        path: "pkg/serializer.py",
        symbol: "serialize",
      },
    ],
    "a wrong same-file matrix traceback symbol must not satisfy recovery when the safety diagnostic already names serialize",
  );
  assert.deepEqual(
    executedTools,
    ["grep", "replace_range", "read_file", "replace_range"],
  );
}

async function doesNotFabricateSafetyRecoverySymbolFromHeaderlessPriorRead(): Promise<void> {
  const executedTools: string[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "decode_points|test_empty_input_arrays",
        glob: "*.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 12,
        endLine: 16,
        content:
          "            if xy.size == 0:\n" +
          "                output = np.empty((0, self.ndim))",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 12,
        endLine: 16,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 14,
        endLine: 14,
        content: "                output = np.empty((0, self.ndim))",
      },
    }),
    JSON.stringify({
      type: "final",
      summary: "Should not be accepted after a headerless discovery read.",
    }),
  ]);
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("grep", executedTools, {
        ok: true,
        content:
          "pkg/shape_ops.py:42:    def decode_points(self, *args):\n" +
          "pkg/tests/test_shape_ops.py:12:def test_empty_input_arrays():",
      }),
      createRecordingTool("read_file", executedTools, {
        ok: true,
        content:
          "FILE pkg/shape_ops.py\n" +
          "12:             xy = np.hstack([axis.reshape((axis.size, 1)) for axis in axes])\n" +
          "13:             output = func(xy, origin)\n" +
          "14:             return list(output.T)",
      }),
      createSequencedRecordingTool("replace_range", executedTools, [
        {
          ok: false,
          content:
            "Python boundary safety check failed for pkg/shape_ops.py: replacing lines 12-16 is too broad for a Python implementation change.",
          diagnostics: [
            {
              kind: "python_edit_safety_violation",
              reason: "unsafe_implementation_boundary_hunk",
              path: "pkg/shape_ops.py",
              startLine: 12,
              endLine: 16,
            },
          ],
        },
        {
          ok: true,
          content: "unexpected second replace execution",
        },
      ]),
    ]),
  );

  let error: unknown = null;
  try {
    await agent.run({
      task: buildGenericPythonShapeSafetyTask(),
      workspaceRoot: "E:/tmp/workspace",
      approvalMode: "on-request",
      role: "implementer",
      runId: "python-edit-safety-headerless-prior-read-no-fabricated-symbol-smoke",
      repositoryContext: "Workspace summary: generic Python shape repo.",
      repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
      maxSteps: 10,
    });
  } catch (caught) {
    error = caught;
  }

  assert(error instanceof AgentRunError, "expected recovery to stay blocked");
  assert.deepEqual(
    executedTools,
    ["grep", "replace_range", "read_file"],
    "a headerless prior read must not fabricate a matrix fallback symbol and unlock replace_range",
  );
  const diagnostics = error.events.flatMap((event) => event.diagnostics ?? []);
  assert(
    diagnostics.some((diagnostic) =>
      diagnostic.kind === "evidence_shape_matrix_gate" &&
      diagnostic.action === "python_edit_safety_minimal_replace_range_retry" &&
      diagnostic.blockedTool === "replace_range" &&
      diagnostic.safetyFunctionName === null
    ),
    "headerless discovery read should leave the safety recovery symbol unresolved",
  );
}

async function doesNotInferClassForTopLevelSafetyRangeAfterClassBody(): Promise<void> {
  const executedTools: string[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "decode_points|test_empty_input_arrays",
        glob: "*.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 40,
        endLine: 40,
        content: "FORMATTERS = {\"empty\": EmptyFormatter}",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 32,
        endLine: 42,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 40,
        endLine: 40,
        content: "FORMATTERS = {\"empty\": EmptyFormatter}",
      },
    }),
    JSON.stringify({
      type: "final",
      summary: "Should not infer a class for top-level code.",
    }),
  ]);
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("grep", executedTools, {
        ok: true,
        content:
          "pkg/shape_ops.py:42:    def decode_points(self, *args):\n" +
          "pkg/tests/test_shape_ops.py:12:def test_empty_input_arrays():",
      }),
      createRecordingTool("read_file", executedTools, {
        ok: true,
        content:
          "FILE pkg/shape_ops.py\n" +
          "32: class Formatter:\n" +
          "33:     def normalize(self, value):\n" +
          "34:         return value\n" +
          "35: \n" +
          "40: FORMATTERS = {}",
      }),
      createSequencedRecordingTool("replace_range", executedTools, [
        {
          ok: false,
          content:
            "Python boundary safety check failed for pkg/shape_ops.py: replacing top-level registry line 40 failed semantic safety.",
          diagnostics: [
            {
              kind: "python_edit_safety_violation",
              reason: "unsafe_implementation_boundary_hunk",
              path: "pkg/shape_ops.py",
              startLine: 40,
              endLine: 40,
            },
          ],
        },
        {
          ok: true,
          content: "unexpected second replace execution",
        },
      ]),
    ]),
  );

  let error: unknown = null;
  try {
    await agent.run({
      task: buildGenericPythonShapeSafetyTask(),
      workspaceRoot: "E:/tmp/workspace",
      approvalMode: "on-request",
      role: "implementer",
      runId: "python-edit-safety-top-level-after-class-no-class-inference-smoke",
      repositoryContext: "Workspace summary: generic Python shape repo.",
      repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
      maxSteps: 10,
    });
  } catch (caught) {
    error = caught;
  }

  assert(error instanceof AgentRunError, "expected recovery to stay blocked");
  assert.deepEqual(
    executedTools,
    ["grep", "replace_range", "read_file"],
    "a top-level safety range after a class body must not be inferred as inside that class",
  );
  const diagnostics = error.events.flatMap((event) => event.diagnostics ?? []);
  assert(
    diagnostics.some((diagnostic) =>
      diagnostic.kind === "evidence_shape_matrix_gate" &&
      diagnostic.action === "python_edit_safety_minimal_replace_range_retry" &&
      diagnostic.blockedTool === "replace_range" &&
      diagnostic.safetyFunctionName === null
    ),
    "top-level code after a class should leave the safety recovery symbol unresolved",
  );
}

async function doesNotUseOverlapOnlyDefinitionInferenceToUnlockSiblingRetry(): Promise<void> {
  const executedTools: string[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "decode_points|test_empty_input_arrays",
        glob: "*.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 12,
        endLine: 24,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 12,
        endLine: 24,
        content:
          "        def _return_list_of_arrays(axes, origin):\n" +
          "            output = []\n" +
          "        def _return_single_array(xy, origin):\n" +
          "            result = xy",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "pkg/shape_ops.py",
        symbol: "_return_list_of_arrays",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 17,
        endLine: 17,
        content: "            result = np.empty((0, self.ndim))",
      },
    }),
    JSON.stringify({
      type: "final",
      summary: "Should not unlock sibling edit from overlap-only inference.",
    }),
  ]);
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("grep", executedTools, {
        ok: true,
        content:
          "pkg/shape_ops.py:42:    def decode_points(self, *args):\n" +
          "pkg/tests/test_shape_ops.py:12:def test_empty_input_arrays():",
      }),
      createSequencedRecordingTool("read_file", executedTools, [
        {
          ok: true,
          content:
            "FILE pkg/shape_ops.py\n" +
            "12:         def _return_list_of_arrays(axes, origin):\n" +
            "13:             output = func(xy, origin)\n" +
            "14:             return list(output.T)\n" +
            "16:         def _return_single_array(xy, origin):\n" +
            "17:             result = func(xy, origin)\n" +
            "18:             return result",
        },
        {
          ok: true,
          content:
            "FILE pkg/shape_ops.py\n" +
            "SYMBOL _return_list_of_arrays | kind=function | lines=12-14\n" +
            "12:         def _return_list_of_arrays(axes, origin):\n" +
            "13:             output = func(xy, origin)\n" +
            "14:             return list(output.T)",
        },
      ]),
      createSequencedRecordingTool("replace_range", executedTools, [
        {
          ok: false,
          content:
            "Python boundary safety check failed for pkg/shape_ops.py: replacing lines 12-24 spans multiple nested helpers.",
          diagnostics: [
            {
              kind: "python_edit_safety_violation",
              reason: "unsafe_implementation_boundary_hunk",
              path: "pkg/shape_ops.py",
              startLine: 12,
              endLine: 24,
            },
          ],
        },
        {
          ok: true,
          content: "unexpected sibling replace execution",
        },
      ]),
    ]),
  );

  let error: unknown = null;
  try {
    await agent.run({
      task: buildGenericPythonShapeSafetyTask(),
      workspaceRoot: "E:/tmp/workspace",
      approvalMode: "on-request",
      role: "implementer",
      runId: "python-edit-safety-no-overlap-only-sibling-unlock-smoke",
      repositoryContext: "Workspace summary: generic Python shape repo.",
      repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
      maxSteps: 12,
    });
  } catch (caught) {
    error = caught;
  }

  assert(error instanceof AgentRunError, "expected overlap-only inference to stay blocked");
  assert.deepEqual(
    executedTools,
    ["grep", "read_file", "replace_range", "read_file"],
    "a child definition that only overlaps the failed range must not unlock a sibling replace_range",
  );
  const diagnostics = error.events.flatMap((event) => event.diagnostics ?? []);
  assert(
    diagnostics.some((diagnostic) =>
      diagnostic.kind === "evidence_shape_matrix_gate" &&
      diagnostic.action === "python_edit_safety_minimal_replace_range_retry" &&
      diagnostic.blockedTool === "replace_range" &&
      diagnostic.safetyFunctionName === null
    ),
    "overlap-only definitions should not become the recovery functionName",
  );
}

async function infersSafetyRecoverySymbolAcrossMultiLineHeader(): Promise<void> {
  const executedTools: string[] = [];
  const readFileArgs: Record<string, unknown>[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "_convert|test_empty_input_arrays",
        glob: "*.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 8,
        endLine: 14,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 13,
        endLine: 13,
        content: "        return output.copy()",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "pkg/shape_ops.py",
        symbol: "_convert",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 13,
        endLine: 13,
        content: "        return output.copy()",
      },
    }),
    JSON.stringify({
      type: "final",
      summary: "Recovered through multi-line header symbol inference.",
    }),
  ]);
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("grep", executedTools, {
        ok: true,
        content:
          "pkg/shape_ops.py:8:def _convert(\n" +
          "pkg/tests/test_shape_ops.py:12:def test_empty_input_arrays():",
      }),
      createRecordingTool("read_file", executedTools, {
        ok: true,
        content:
          "FILE pkg/shape_ops.py\n" +
          "8: def _convert(\n" +
          "9:     self,\n" +
          "10:     func,\n" +
          "11: ):\n" +
          "12:     output = func()\n" +
          "13:     return output",
        onRun(args) {
          readFileArgs.push(args);
        },
      }),
      createSequencedRecordingTool("replace_range", executedTools, [
        {
          ok: false,
          content:
            "Python boundary safety check failed for pkg/shape_ops.py: line 13 replacement needs symbol recovery.",
          diagnostics: [
            {
              kind: "python_edit_safety_violation",
              reason: "unsafe_implementation_boundary_hunk",
              path: "pkg/shape_ops.py",
              startLine: 13,
              endLine: 13,
            },
          ],
        },
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/pkg/shape_ops.py\nrange=13-13",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "write_file",
            path: "pkg/shape_ops.py",
            beforeContent: "before\n",
            afterContent: "after\n",
            summary: "Patched pkg/shape_ops.py after multi-line header recovery.",
          }),
        },
      ]),
    ]),
  );

  const result = await agent.run({
    task: buildGenericPythonShapeSafetyTask(),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "python-edit-safety-multiline-header-inference-smoke",
    repositoryContext: "Workspace summary: generic Python shape repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
    maxSteps: 12,
  });

  assert.equal(
    result.finalSummary,
    "Recovered through multi-line header symbol inference.",
  );
  assert.deepEqual(
    executedTools,
    ["grep", "read_file", "replace_range", "read_file", "replace_range"],
    "multi-line def headers should infer the enclosing symbol body instead of treating the closing line as the body boundary",
  );
  assert.deepEqual(
    readFileArgs,
    [
      {
        path: "pkg/shape_ops.py",
        startLine: 8,
        endLine: 14,
      },
      {
        path: "pkg/shape_ops.py",
        symbol: "_convert",
      },
    ],
    "multi-line header inference should make the exact _convert recovery read executable",
  );
}

async function normalizesShapeMatrixEarlyReturnSafetyRecoveryToAssignmentTargets(): Promise<void> {
  const executedTools: string[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "_return_list_of_arrays|_return_single_array|test_empty_input_arrays",
        glob: "pkg/**/*.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "pkg/shape_ops.py",
        symbol: "_convert._return_list_of_arrays",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "pkg/shape_ops.py",
        symbol: "_convert._return_single_array",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 18,
        endLine: 20,
        content:
          "        def _return_list_of_arrays(axes, origin):\n" +
          "            if any(axis.size == 0 for axis in axes):\n" +
          "                return axes",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 18,
        endLine: 38,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 19,
        endLine: 20,
        content:
          "            if any(axis.size == 0 for axis in axes):\n" +
          "                return axes",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "apply_patch",
      args: {
        path: "pkg/shape_ops.py",
        search: "            output = func(xy, origin)",
        replace:
          "            if xy.shape[0] == 0:\n" +
          "                output = []\n" +
          "            else:\n" +
          "                output = func(xy, origin)",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command: "Get-Content pkg/shape_ops.py | Select-String output",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 21,
        endLine: 21,
        content:
          "            if xy.shape[0] == 0:\n" +
          "                output = np.empty((0, self.ndim))\n" +
          "            else:\n" +
          "                output = func(xy, origin)",
      },
    }),
    '{"type":"final","summary":"Patched list helper only."}',
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 34,
        endLine: 34,
        content:
          "            if xy.shape[0] == 0:\n" +
          "                result = xy.reshape((0, self.ndim))\n" +
          "            else:\n" +
          "                result = func(xy, origin)",
      },
    }),
    '{"type":"final","summary":"Recovered through assignment-target safety normalization."}',
  ]);
  const sourceBefore = buildGenericShapeOpsFixtureSource("none");
  const sourceAfterList = buildGenericShapeOpsFixtureSource("list");
  const sourceAfterBoth = buildGenericShapeOpsFixtureSource("both");
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("grep", executedTools, {
        ok: true,
        content:
          "pkg/tests/test_shape_ops.py:12:def test_empty_input_arrays():\n" +
          "pkg/shape_ops.py:18:        def _return_list_of_arrays(axes, origin):\n" +
          "pkg/shape_ops.py:32:        def _return_single_array(xy, origin):",
      }),
      createSequencedRecordingTool("read_file", executedTools, [
        {
          ok: true,
          content:
            "FILE pkg/shape_ops.py\n" +
            "SYMBOL _convert._return_list_of_arrays | kind=function | lines=18-23\n" +
            "18:         def _return_list_of_arrays(axes, origin):\n" +
            "19:             axes = np.broadcast_arrays(*axes)\n" +
            "20:             xy = np.hstack([axis.reshape((axis.size, 1)) for axis in axes])\n" +
            "21:             output = func(xy, origin)\n" +
            "22:             output = self._normalize_output(output)\n" +
            "23:             return list(output.T)",
        },
        {
          ok: true,
          content:
            "FILE pkg/shape_ops.py\n" +
            "SYMBOL _convert._return_single_array | kind=function | lines=32-36\n" +
            "32:         def _return_single_array(xy, origin):\n" +
            "33:             xy = np.asarray(xy)\n" +
            "34:             result = func(xy, origin)\n" +
            "35:             result = self._normalize_output(result)\n" +
            "36:             return result",
        },
        {
          ok: true,
          content:
            "FILE pkg/shape_ops.py\n" +
            "SYMBOL _convert._return_list_of_arrays | kind=function | lines=18-23\n" +
            "18:         def _return_list_of_arrays(axes, origin):\n" +
            "19:             axes = np.broadcast_arrays(*axes)\n" +
            "20:             xy = np.hstack([axis.reshape((axis.size, 1)) for axis in axes])\n" +
            "21:             output = func(xy, origin)\n" +
            "22:             output = self._normalize_output(output)\n" +
            "23:             return list(output.T)",
        },
      ]),
      createSequencedRecordingTool("replace_range", executedTools, [
        {
          ok: false,
          content:
            "Python boundary safety check failed for pkg/shape_ops.py: replacing lines 18-20 in _convert._return_list_of_arrays introduces an empty/shape guarded early return before the existing broadcast/reshape/output post-processing path.",
          diagnostics: [
            {
              kind: "python_edit_safety_violation",
              reason: "shape_matrix_early_return_before_postprocessing",
              path: "pkg/shape_ops.py",
              startLine: 18,
              endLine: 20,
              functionName: "_convert._return_list_of_arrays",
              message:
                "Python boundary safety check failed for pkg/shape_ops.py: preserve post-processing.",
            },
          ],
        },
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/pkg/shape_ops.py\nrange=21-21",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "write_file",
            path: "pkg/shape_ops.py",
            beforeContent: sourceBefore,
            afterContent: sourceAfterList,
            summary: "Patched list helper assignment target.",
          }),
        },
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/pkg/shape_ops.py\nrange=34-34",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "write_file",
            path: "pkg/shape_ops.py",
            beforeContent: sourceAfterList,
            afterContent: sourceAfterBoth,
            summary: "Patched single-array sibling assignment target.",
          }),
        },
      ]),
      createRecordingTool("apply_patch", executedTools, {
        ok: true,
        content: "unexpected apply_patch execution during safety recovery",
      }),
      createRecordingTool("shell", executedTools, {
        ok: true,
        content: "unexpected shell execution during safety recovery",
      }),
    ]),
  );

  const result = await agent.run({
    task: buildGenericPythonShapeSafetyTask(),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "shape-matrix-assignment-target-safety-normalization-smoke",
    repositoryContext: "Workspace summary: generic Python shape repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
    maxSteps: 20,
  });

  assert.equal(
    result.finalSummary,
    "Recovered through assignment-target safety normalization.",
  );
  assert.deepEqual(
    executedTools,
    [
      "grep",
      "read_file",
      "read_file",
      "replace_range",
      "read_file",
      "replace_range",
      "replace_range",
    ],
    "after an early-return safety failure, read/apply/shell/wrong upstream range should be normalized to assignment-target replace_range edits",
  );
  const diagnostics = result.events.flatMap((event) => event.diagnostics ?? []);
  const assignmentTargetDiagnostics = diagnostics.filter(
    (diagnostic) =>
      diagnostic.kind === "evidence_shape_matrix_gate" &&
      diagnostic.action === "python_edit_safety_minimal_replace_range_retry" &&
      Array.isArray(diagnostic.assignmentTargets),
  );
  assert(
    assignmentTargetDiagnostics.some((diagnostic) =>
      typeof diagnostic.message === "string" &&
      diagnostic.message.includes("output = func") &&
      diagnostic.message.includes("result = func") &&
      diagnostic.message.includes("_return_list_of_arrays 21-21") &&
      diagnostic.message.includes("_return_single_array 34-34")
    ),
    "shape-matrix early-return recovery should name both local sibling assignment targets",
  );
  assert(
    assignmentTargetDiagnostics.every((diagnostic) =>
      typeof diagnostic.message === "string" &&
      diagnostic.message.includes("Preserve existing broadcast/reshape/normalization/return")
    ),
    "assignment-target safety recovery should keep post-processing preservation explicit",
  );
  assert(
    diagnostics.some((diagnostic) =>
      diagnostic.kind === "evidence_shape_matrix_gate" &&
      diagnostic.blockedTool === "replace_range" &&
      typeof diagnostic.message === "string" &&
      diagnostic.message.includes("Blocked replace_range") &&
      diagnostic.message.includes("assignment target")
    ),
    "wrong upstream replace_range should be blocked with assignment-target guidance",
  );
}

async function recoversSameLineReplaceRangeAfterSingleLinePythonEditSafetyViolation(): Promise<void> {
  const executedTools: string[] = [];
  const observedReadArgs: Record<string, unknown>[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "decode_points|test_empty_input_arrays",
        glob: "*.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 18,
        endLine: 18,
        content:
          "            return _return_list_of_arrays(axes, origin, dtype=dtype)",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 16,
        endLine: 20,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command: "git status",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "pkg/shape_ops.py",
        symbol: "_convert",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "_return_list_of_arrays",
        glob: "pkg/shape_ops.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 17,
        endLine: 18,
        content:
          "            if not axes:\n" +
          "                return []",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/other.py",
        startLine: 18,
        endLine: 18,
        content: "            return []",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 18,
        endLine: 18,
        content: "            return [axis.copy() for axis in axes]",
      },
    }),
    '{"type":"final","summary":"Recovered single-line safety failure through same-line retry."}',
  ]);
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("grep", executedTools, {
        ok: true,
        content:
          "pkg/shape_ops.py:42:    def decode_points(self, *args):\n" +
          "pkg/tests/test_shape_ops.py:12:def test_empty_input_arrays():",
      }),
      createRecordingTool("read_file", executedTools, {
        ok: true,
        content:
          "FILE pkg/shape_ops.py\n" +
          "SYMBOL _convert | kind=function | lines=8-24\n" +
          "16:         result = _return_list_of_arrays(axes, origin)\n" +
          "18:         return result",
        onRun(args) {
          observedReadArgs.push(args);
        },
      }),
      createSequencedRecordingTool("replace_range", executedTools, [
        {
          ok: false,
          content:
            "Python boundary safety check failed for pkg/shape_ops.py: replacing line 18 in _convert introduced unresolved names.",
          diagnostics: [
            {
              kind: "python_edit_safety_violation",
              reason: "unresolved_replacement_names",
              path: "pkg/shape_ops.py",
              startLine: 18,
              endLine: 18,
              functionName: "_convert",
              names: ["dtype"],
            },
          ],
        },
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/pkg/shape_ops.py\nrange=18-18",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "write_file",
            path: "pkg/shape_ops.py",
            beforeContent: "before\n",
            afterContent: "after\n",
            summary: "Patched pkg/shape_ops.py after single-line safety recovery.",
          }),
        },
      ]),
      createRecordingTool("shell", executedTools, {
        ok: true,
        content: "unexpected shell execution",
      }),
    ]),
  );

  const result = await agent.run({
    task: buildGenericPythonShapeSafetyTask(),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "python-edit-safety-single-line-recovery-smoke",
    repositoryContext: "Workspace summary: generic Python test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
    maxSteps: 24,
  });

  assert.equal(
    result.finalSummary,
    "Recovered single-line safety failure through same-line retry.",
  );
  assert.deepEqual(
    executedTools,
    ["grep", "replace_range", "read_file", "replace_range"],
    "a single-line safety failure should allow only exact symbol reread and the same-line retry",
  );
  assert.deepEqual(
    observedReadArgs,
    [
      {
        path: "pkg/shape_ops.py",
        symbol: "_convert",
      },
    ],
    "the single-line recovery read must still be an exact same-file symbol read",
  );
  const diagnostics = result.events.flatMap((event) => event.diagnostics ?? []);
  const safetyRecoveryDiagnostics = diagnostics.filter(
    (diagnostic) =>
      diagnostic.kind === "evidence_shape_matrix_gate" &&
      diagnostic.action === "python_edit_safety_minimal_replace_range_retry",
  );
  const blockedTools = safetyRecoveryDiagnostics.map((diagnostic) =>
    diagnostic.blockedTool ?? "final"
  );
  assert(
    blockedTools.includes("read_file") &&
      blockedTools.includes("shell") &&
      blockedTools.includes("grep") &&
      blockedTools.includes("replace_range"),
    "single-line recovery should still gate read-only, shell, and invalid replace_range attempts",
  );
  assert(
    safetyRecoveryDiagnostics.some((diagnostic) =>
      typeof diagnostic.message === "string" &&
      diagnostic.message.includes("same single failed line")
    ),
    "single-line retry should explain that the only non-wider range is the same failed line",
  );
}

async function acceptsEnclosingSymbolReadAfterNestedPythonEditSafetyViolation(): Promise<void> {
  const executedTools: string[] = [];
  const observedReadArgs: Record<string, unknown>[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "decode_points|test_empty_input_arrays",
        glob: "*.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 12,
        endLine: 18,
        content:
          "        def _return_list_of_arrays(axes, origin):\n" +
          "            if not axes:\n" +
          "                return []\n" +
          "            return _return_list_of_arrays(axes, origin)",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "pkg/shape_ops.py",
        symbol: "Codec._other_helper",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "pkg/shape_ops.py",
        symbol: "Codec._convert",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "pkg/shape_ops.py",
        symbol: "Codec._convert._return_list_of_arrays",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 16,
        endLine: 16,
        content:
          "            if xy.size == 0:\n" +
          "                output = np.empty((0, self.ndim))",
      },
    }),
    '{"type":"final","summary":"Recovered nested safety failure through enclosing symbol read."}',
  ]);
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("grep", executedTools, {
        ok: true,
        content:
          "pkg/shape_ops.py:42:    def decode_points(self, *args):\n" +
          "pkg/tests/test_shape_ops.py:12:def test_empty_input_arrays():",
      }),
      createRecordingTool("read_file", executedTools, {
        ok: true,
        content:
          "FILE pkg/shape_ops.py\n" +
          "SYMBOL Codec._convert | kind=method | lines=8-24\n" +
          "12:         def _return_list_of_arrays(axes, origin):\n" +
          "16:             output = func(xy, origin)",
        onRun(args) {
          observedReadArgs.push(args);
        },
      }),
      createSequencedRecordingTool("replace_range", executedTools, [
        {
          ok: false,
          content:
            "Python boundary safety check failed for pkg/shape_ops.py: replacing lines 12-18 in _convert._return_list_of_arrays introduced an early return before post-processing.",
          diagnostics: [
            {
              kind: "python_edit_safety_violation",
              reason: "shape_matrix_early_return_before_postprocessing",
              path: "pkg/shape_ops.py",
              startLine: 12,
              endLine: 18,
              functionName: "_convert._return_list_of_arrays",
            },
          ],
        },
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/pkg/shape_ops.py\nrange=16-16",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "write_file",
            path: "pkg/shape_ops.py",
            beforeContent: "before\n",
            afterContent: "after\n",
            summary: "Patched pkg/shape_ops.py after nested safety recovery.",
          }),
        },
      ]),
    ]),
  );

  const result = await agent.run({
    task: buildGenericPythonShapeSafetyTask(),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "python-edit-safety-nested-enclosing-read-smoke",
    repositoryContext: "Workspace summary: generic Python test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
    maxSteps: 20,
  });

  assert.equal(
    result.finalSummary,
    "Recovered nested safety failure through enclosing symbol read.",
  );
  assert.deepEqual(
    executedTools,
    ["grep", "replace_range", "read_file", "replace_range"],
    "a nested safety failure should allow an enclosing symbol read and then the narrower same-file replace_range",
  );
  assert.deepEqual(
    observedReadArgs,
    [
      {
        path: "pkg/shape_ops.py",
        symbol: "Codec._convert",
      },
    ],
    "the recovery read may be the enclosing symbol that contains the nested diagnostic symbol",
  );
  const diagnostics = result.events.flatMap((event) => event.diagnostics ?? []);
  const safetyRecoveryDiagnostics = diagnostics.filter(
    (diagnostic) =>
      diagnostic.kind === "evidence_shape_matrix_gate" &&
      diagnostic.action === "python_edit_safety_minimal_replace_range_retry",
  );
  assert(
    safetyRecoveryDiagnostics.some((diagnostic) =>
      diagnostic.blockedTool === "read_file" &&
      typeof diagnostic.message === "string" &&
      diagnostic.message.includes("enclosing symbol")
    ),
    "nested recovery should reject unrelated symbol reads while explaining that enclosing symbol reads are accepted",
  );
  assert(
    safetyRecoveryDiagnostics.some((diagnostic) =>
      diagnostic.blockedTool === "read_file" &&
      typeof diagnostic.message === "string" &&
      diagnostic.message.includes("NEXT TOOL MUST BE replace_range")
    ),
    "after the recovery read succeeds, repeated reads should receive compressed next-edit-only guidance",
  );
}

async function blocksHeaderTouchingReplaceRangeAfterBroadPythonSafetyRead(): Promise<void> {
  const executedTools: string[] = [];
  const observedReadArgs: Record<string, unknown>[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "decode_points|test_empty_input_arrays",
        glob: "*.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 12,
        endLine: 24,
        content:
          "        def _return_list_of_arrays(axes, origin):\n" +
          "            if not axes:\n" +
          "                return []\n" +
          "        def _return_single_array(xy, origin):\n" +
          "            return xy",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 16,
        endLine: 17,
        content:
          "            if xy.size == 0:\n" +
          "                output = np.empty((0, self.ndim))\n" +
          "            else:\n" +
          "                output = func(xy, origin)",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 8,
        endLine: 25,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "pkg/shape_ops.py",
        symbol: "Codec._convert",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 13,
        endLine: 21,
        content:
          "            if xy.size == 0:\n" +
          "                output = np.empty((0, self.ndim))\n" +
          "        def _return_single_array(xy, origin):\n" +
          "            return xy",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command: "git status",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 16,
        endLine: 17,
        content:
          "            if xy.size == 0:\n" +
          "                output = np.empty((0, self.ndim))\n" +
          "            else:\n" +
          "                output = func(xy, origin)",
      },
    }),
    '{"type":"final","summary":"Recovered broad safety failure with a header-free body edit."}',
  ]);
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("grep", executedTools, {
        ok: true,
        content:
          "pkg/shape_ops.py:42:    def decode_points(self, *args):\n" +
          "pkg/tests/test_shape_ops.py:12:def test_empty_input_arrays():",
      }),
      createRecordingTool("read_file", executedTools, {
        ok: true,
        content:
          "FILE pkg/shape_ops.py\n" +
          "SYMBOL Codec._convert | kind=method | lines=8-25\n" +
          "8:     def _convert(self, func, *args):\n" +
          "9:         axes = args[:-1]\n" +
          "10:         origin = args[-1]\n" +
          "12:         def _return_list_of_arrays(axes, origin):\n" +
          "13:             xy = np.hstack([axis.reshape((axis.size, 1)) for axis in axes])\n" +
          "16:             output = func(xy, origin)\n" +
          "17:             return list(output.T)\n" +
          "19:         def _return_single_array(xy, origin):\n" +
          "20:             output = func(xy, origin)\n" +
          "21:             return output\n" +
          "24:         return _return_list_of_arrays(axes, origin)",
        onRun(args) {
          observedReadArgs.push(args);
        },
      }),
      createSequencedRecordingTool("replace_range", executedTools, [
        {
          ok: false,
          content:
            "Python boundary safety check failed for pkg/shape_ops.py: replacing lines 12-24 is too broad for a Python implementation change (span=13, touches_def_class).",
          diagnostics: [
            {
              kind: "python_edit_safety_violation",
              reason: "unsafe_implementation_boundary_hunk",
              path: "pkg/shape_ops.py",
              startLine: 12,
              endLine: 24,
            },
          ],
        },
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/pkg/shape_ops.py\nrange=16-17",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "write_file",
            path: "pkg/shape_ops.py",
            beforeContent: "before\n",
            afterContent: "after\n",
            summary: "Patched pkg/shape_ops.py after broad safety recovery.",
          }),
        },
      ]),
      createRecordingTool("shell", executedTools, {
        ok: true,
        content: "unexpected shell execution",
      }),
    ]),
  );

  const result = await agent.run({
    task: buildGenericPythonShapeSafetyTask(),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "python-edit-safety-broad-boundary-header-free-recovery-smoke",
    repositoryContext: "Workspace summary: generic Python test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
    maxSteps: 24,
  });

  assert.equal(
    result.finalSummary,
    "Recovered broad safety failure with a header-free body edit.",
  );
  assert.deepEqual(
    executedTools,
    ["grep", "replace_range", "read_file", "replace_range"],
    "after a broad/touches-def safety failure, only the exact/enclosing read and header-free body-local replace_range should execute",
  );
  assert.deepEqual(
    observedReadArgs,
    [
      {
        path: "pkg/shape_ops.py",
        startLine: 8,
        endLine: 25,
      },
    ],
    "when the safety diagnostic has no functionName, allow one same-file focused discovery read before the body-local retry",
  );
  const diagnostics = result.events.flatMap((event) => event.diagnostics ?? []);
  const safetyRecoveryDiagnostics = diagnostics.filter(
    (diagnostic) =>
      diagnostic.kind === "evidence_shape_matrix_gate" &&
      diagnostic.action === "python_edit_safety_minimal_replace_range_retry",
  );
  assert(
    safetyRecoveryDiagnostics.some((diagnostic) =>
      diagnostic.blockedTool === "replace_range" &&
      typeof diagnostic.message === "string" &&
      diagnostic.message.includes("NEXT TOOL MUST BE a same-file focused discovery read_file") &&
      diagnostic.message.includes('read_file(path="pkg/shape_ops.py"') &&
      diagnostic.message.includes("startLine=") &&
      diagnostic.message.includes("endLine=") &&
      !diagnostic.message.includes("NEXT TOOL MUST BE replace_range")
    ),
    "premature replace_range after a safety failure without functionName should receive executable focused discovery read guidance",
  );
  assert(
    safetyRecoveryDiagnostics.some((diagnostic) =>
      diagnostic.blockedTool === "replace_range" &&
      typeof diagnostic.message === "string" &&
      diagnostic.message.includes("definition/header line 19") &&
      diagnostic.message.includes("NEXT TOOL MUST BE replace_range")
    ),
    "header-touching retry ranges should be blocked with compressed body-local replace_range guidance",
  );
  assert(
    safetyRecoveryDiagnostics.some((diagnostic) =>
      diagnostic.blockedTool === "shell" &&
      typeof diagnostic.message === "string" &&
      diagnostic.message.includes("The required recovery symbol body has already been reread")
    ),
    "post-recovery-read non-edit tools should remain blocked",
  );
}

async function blocksPreDiffReplaceRangeOutsideAlreadyReadTargetSymbol(): Promise<void> {
  const executedTools: string[] = [];
  const observedReplaceRangeArgs: Record<string, unknown>[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "decode_points|test_empty_input_arrays",
        glob: "*.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "pkg/shape_ops.py",
        symbol: "Codec._convert",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "apply_patch",
      args: {
        path: "pkg/shape_ops.py",
        search: "            output = func(xy, origin)\n            return list(output.T)",
        replace:
          "            if xy.shape[0] == 0:\n" +
          "                output = np.empty((0, self.ndim))\n" +
          "            else:\n" +
          "                output = func(xy, origin)\n" +
          "            return list(output.T)",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 40,
        endLine: 52,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 42,
        endLine: 48,
        content:
          "        if not args:\n" +
          "            return []\n" +
          "        return self._decode_impl(*args)",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 16,
        endLine: 17,
        content:
          "            if xy.size == 0:\n" +
          "                output = np.empty((0, self.ndim))\n" +
          "            else:\n" +
          "                output = func(xy, origin)\n" +
          "            return list(output.T)",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "pkg/shape_ops.py",
        startLine: 20,
        endLine: 21,
        content:
          "            if xy.size == 0:\n" +
          "                output = xy.reshape((0, self.ndim))\n" +
          "            else:\n" +
          "                output = func(xy, origin)\n" +
          "            return output",
      },
    }),
    '{"type":"final","summary":"Recovered after rejecting neighboring replace_range candidate."}',
  ]);
  const sourceBefore = buildGenericShapeOpsFixtureSource("none");
  const sourceAfterList = buildGenericShapeOpsFixtureSource("list");
  const sourceAfterBoth = buildGenericShapeOpsFixtureSource("both");
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("grep", executedTools, {
        ok: true,
        content:
          "pkg/shape_ops.py:44:    def decode_points(self, *args):\n" +
          "pkg/tests/test_shape_ops.py:12:def test_empty_input_arrays():",
      }),
      createSequencedRecordingTool("read_file", executedTools, [
        {
          ok: true,
          content:
            "FILE pkg/shape_ops.py\n" +
            "8:     def _convert(self, func, *args):\n" +
            "9:         axes = args[:-1]\n" +
            "10:         origin = args[-1]\n" +
            "12:         def _return_list_of_arrays(axes, origin):\n" +
            "13:             xy = np.hstack([axis.reshape((axis.size, 1)) for axis in axes])\n" +
            "16:             output = func(xy, origin)\n" +
            "17:             return list(output.T)\n" +
            "19:         def _return_single_array(xy, origin):\n" +
            "20:             output = func(xy, origin)\n" +
            "21:             return output\n" +
            "24:         return _return_list_of_arrays(axes, origin)",
        },
        {
          ok: true,
          content:
            "FILE pkg/shape_ops.py\n" +
            "40:     def decode_points(self, *args):\n" +
            "41:         data = args[0]\n" +
            "42:         return self._decode_impl(data)\n" +
            "52:     def other_helper(self):\n" +
            "53:         return None",
        },
      ]),
      createRecordingTool("apply_patch", executedTools, {
        ok: false,
        content:
          "Search string not found in pkg/shape_ops.py.\n" +
          'SUGGESTED_REPLACE_RANGE_CANDIDATE: {"path":"pkg/shape_ops.py","startLine":42,"endLine":48,"content":"        if not args:\\n            return []"}',
      }),
      createSequencedRecordingTool("replace_range", executedTools, [
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/pkg/shape_ops.py\nrange=16-17",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "write_file",
            path: "pkg/shape_ops.py",
            beforeContent: sourceBefore,
            afterContent: sourceAfterList,
            summary: "Patched target list helper after neighboring candidate was rejected.",
          }),
          onRun(args) {
            observedReplaceRangeArgs.push(args);
          },
        },
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/pkg/shape_ops.py\nrange=20-21",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "write_file",
            path: "pkg/shape_ops.py",
            beforeContent: sourceAfterList,
            afterContent: sourceAfterBoth,
            summary: "Patched target single helper after neighboring candidate was rejected.",
          }),
          onRun(args) {
            observedReplaceRangeArgs.push(args);
          },
        },
      ]),
    ]),
  );

  const result = await agent.run({
    task: buildGenericPythonShapeSafetyTask(),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "shape-matrix-pre-diff-neighboring-replace-range-gate-smoke",
    repositoryContext: "Workspace summary: generic Python test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
    maxSteps: 24,
  });

  assert.equal(
    result.finalSummary,
    "Recovered after rejecting neighboring replace_range candidate.",
  );
  assert.deepEqual(
    executedTools,
    ["grep", "read_file", "apply_patch", "read_file", "replace_range", "replace_range"],
    "a neighboring-function replace_range candidate before diff should be blocked, leaving only target-symbol replace_range executions",
  );
  assert.deepEqual(
    observedReplaceRangeArgs.map((args) => ({
      path: args.path,
      startLine: args.startLine,
      endLine: args.endLine,
    })),
    [
      { path: "pkg/shape_ops.py", startLine: 16, endLine: 17 },
      { path: "pkg/shape_ops.py", startLine: 20, endLine: 21 },
    ],
    "only replace_range calls inside already-read traceback/local target symbols should reach the edit tool",
  );
  const diagnostics = result.events.flatMap((event) => event.diagnostics ?? []);
  assert(
    diagnostics.some((diagnostic) =>
      diagnostic.kind === "evidence_shape_matrix_gate" &&
      diagnostic.action === "pre_diff_replace_range_outside_target_symbol" &&
      diagnostic.blockedTool === "replace_range" &&
      typeof diagnostic.message === "string" &&
      diagnostic.message.includes("neighboring") &&
      diagnostic.message.includes("_convert")
    ),
    "the pre-diff target gate should reject neighboring replace_range candidates with target-symbol guidance",
  );
}

async function allowsReplaceRangeAfterInvalidApplyPatchProtocolFollowingReadOnlyGate(): Promise<void> {
  const executedTools: string[] = [];
  const invalidApplyPatchResponse = [
    "I have enough context. Let me apply the fix.",
    "{\"type\":\"tool\",\"tool\":\"apply_patch\",\"args\":{\"path\":\"astropy/wcs/wcs.py\",\"search\":\"            output = func(xy, origin)",
    "            if ra_dec_order and sky == 'output':\",\"replace\":\"            if xy.shape[0] == 0:",
    "                output = np.zeros((0, self.naxis))\"}}",
  ].join("\n");
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1208,
        endLine: 1295,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1214,
        endLine: 1280,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command:
          "powershell -Command \"$lines = Get-Content astropy/wcs/wcs.py; $lines[1207..1289]\"",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "tmp_view.txt",
        startLine: 1,
        endLine: 80,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "_return_list_of_arrays|_return_single_array",
        glob: "astropy/wcs/wcs.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command:
          "powershell -Command \"Get-Content astropy/wcs/wcs.py -TotalCount 1290 | Select-Object -Last 90 | Set-Content tmp_view.txt -Encoding ascii\"",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "tmp_view.txt",
        startLine: 1,
        endLine: 80,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1214,
        endLine: 1280,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command:
          "powershell -Command \"$c = Get-Content astropy/wcs/wcs.py; for ($i=1213; $i -lt 1280; $i++) { '{0}: {1}' -f ($i+1), $c[$i] }\"",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "_return_list_of_arrays|_return_single_array",
        glob: "astropy/wcs/wcs.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "tmp_view.txt",
        startLine: 1,
        endLine: 80,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command:
          "powershell -Command \"$lines = Get-Content astropy/wcs/wcs.py; $lines[1200..1290] | Set-Content tmp_view.txt -Encoding ascii\"",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1214,
        endLine: 1280,
      },
    }),
    invalidApplyPatchResponse,
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1224,
        endLine: 1225,
        content:
          "            if xy.shape[0] == 0:\n" +
          "                output = np.zeros((0, self.naxis))\n" +
          "            else:\n" +
          "                output = func(xy, origin)",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1240,
        endLine: 1241,
        content:
          "            if xy.shape[0] == 0:\n" +
          "                output = xy.reshape((0, self.naxis))\n" +
          "            else:\n" +
          "                output = func(xy, origin)",
      },
    }),
    '{"type":"final","summary":"Recovered after invalid apply_patch protocol and line-range edits."}',
  ]);
  const sourceBefore = buildWcsArrayConverterFixtureSource("none");
  const sourceAfterList = buildWcsArrayConverterFixtureSource("list");
  const sourceAfterBoth = buildWcsArrayConverterFixtureSource("both");
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("read_file", executedTools, {
        ok: true,
        content:
          "FILE astropy/wcs/wcs.py\n" +
          "1208:     def _array_converter(self, func, sky, *args, ra_dec_order=False):\n" +
          "1214:         def _return_list_of_arrays(axes, origin):\n" +
          "1236:         def _return_single_array(xy, origin):\n" +
          "1269:             return _return_list_of_arrays(axes, origin)\n" +
          "1272:             return _return_single_array(xy, origin)",
      }),
      createRecordingTool("shell", executedTools, {
        ok: true,
        content:
          "1214:         def _return_list_of_arrays(axes, origin):\n" +
          "1236:         def _return_single_array(xy, origin):",
      }),
      createRecordingTool("grep", executedTools, {
        ok: true,
        content:
          "astropy/wcs/wcs.py:1214:        def _return_list_of_arrays(axes, origin):\n" +
          "astropy/wcs/wcs.py:1236:        def _return_single_array(xy, origin):",
      }),
      createSequencedRecordingTool("replace_range", executedTools, [
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/astropy/wcs/wcs.py\nrange=1224-1225",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "write_file",
            path: "astropy/wcs/wcs.py",
            beforeContent: sourceBefore,
            afterContent: sourceAfterList,
            summary: "Patched list helper after invalid apply_patch protocol.",
          }),
        },
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/astropy/wcs/wcs.py\nrange=1240-1241",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "write_file",
            path: "astropy/wcs/wcs.py",
            beforeContent: sourceAfterList,
            afterContent: sourceAfterBoth,
            summary: "Patched single-array helper after invalid apply_patch protocol.",
          }),
        },
      ]),
    ]),
  );

  const result = await agent.run({
    task: buildWcsTask(),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "shape-matrix-gated-invalid-apply-patch-protocol-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
    maxSteps: 20,
  });

  assert.equal(
    result.finalSummary,
    "Recovered after invalid apply_patch protocol and line-range edits.",
  );
  assert.deepEqual(
    executedTools,
    [
      "read_file",
      "read_file",
      "shell",
      "read_file",
      "grep",
      "shell",
      "read_file",
      "replace_range",
      "replace_range",
    ],
    "after a read-only gate and invalid/prose apply_patch protocol, recovery should preserve enough budget for direct line-range edits",
  );
  const protocolRecovery = result.events.find(
    (event) =>
      event.role === "tool" &&
      event.toolResultOk === false &&
      event.content.includes("Do not retry apply_patch") &&
      event.content.includes("replace_range"),
  );
  assert(
    protocolRecovery,
    "protocol recovery after a shape-matrix read-only gate should forbid apply_patch retry and steer to replace_range",
  );
}

async function recoversReplaceRangeFromAdjacentReadOnlyBatchAfterReadOnlyGate(): Promise<void> {
  const executedTools: string[] = [];
  const adjacentReadOnlyBatchThenReplaceRange = [
    JSON.stringify({
      type: "batch",
      steps: [
        {
          type: "tool",
          tool: "read_file",
          args: {
            path: "astropy/wcs/wcs.py",
            startLine: 1214,
            endLine: 1280,
          },
        },
        {
          type: "tool",
          tool: "grep",
          args: {
            pattern: "_return_list_of_arrays|_return_single_array",
            glob: "astropy/wcs/wcs.py",
          },
        },
      ],
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1224,
        endLine: 1241,
        content:
          "            if xy.shape[0] == 0:\n" +
          "                output = np.zeros((0, self.naxis))\n" +
          "            else:\n" +
          "                output = func(xy, origin)\n" +
          "            output = self._normalize_output(output)\n" +
          "            return output\n" +
          "\n" +
          "        def _return_single_array(xy, origin):\n" +
          "            xy = np.asarray(xy)\n" +
          "            if xy.shape[0] == 0:\n" +
          "                output = xy.reshape((0, self.naxis))\n" +
          "            else:\n" +
          "                output = func(xy, origin)",
      },
    }),
  ].join("\n");
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "test_zero_size_input",
        glob: "*.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1208,
        endLine: 1295,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command:
          "powershell -Command \"$lines = Get-Content astropy/wcs/wcs.py; ($lines[1207..1289]) -join \\\"`n\\\"\"",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1208,
        endLine: 1295,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "_return_list_of_arrays|_return_single_array",
        glob: "wcs.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command:
          "powershell -Command \"Get-Content astropy/wcs/wcs.py | Select-Object -Skip 1213 -First 80 | Set-Content tmp_view.txt; Get-Content tmp_view.txt\"",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "tmp_view.txt",
        startLine: 1,
        endLine: 80,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "tmp_view.txt",
        startLine: 1,
        endLine: 80,
      },
    }),
    adjacentReadOnlyBatchThenReplaceRange,
    '{"type":"final","summary":"Patched after adjacent read-only batch recovery."}',
  ]);
  const sourceBefore = buildWcsArrayConverterFixtureSource("none");
  const sourceAfterBoth = buildWcsArrayConverterFixtureSource("both");
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("grep", executedTools, {
        ok: true,
        content:
          "astropy/wcs/tests/test_wcs.py:489:test_zero_size_input\n" +
          "astropy/wcs/wcs.py:1508:    def all_world2pix(self, *args, **kwargs):\n" +
          "astropy/wcs/wcs.py:1214:        def _return_list_of_arrays(axes, origin):\n" +
          "astropy/wcs/wcs.py:1236:        def _return_single_array(xy, origin):",
      }),
      createRecordingTool("read_file", executedTools, {
        ok: true,
        content:
          "FILE astropy/wcs/wcs.py\n" +
          "1208:     def _array_converter(self, func, sky, *args, ra_dec_order=False):\n" +
          "1214:         def _return_list_of_arrays(axes, origin):\n" +
          "1236:         def _return_single_array(xy, origin):\n" +
          "1269:             return _return_list_of_arrays(axes, origin)\n" +
          "1272:             return _return_single_array(xy, origin)",
      }),
      createRecordingTool("shell", executedTools, {
        ok: true,
        content:
          "1214:         def _return_list_of_arrays(axes, origin):\n" +
          "1236:         def _return_single_array(xy, origin):",
      }),
      createRecordingTool("replace_range", executedTools, {
        ok: true,
        content: "PATCHED E:/tmp/workspace/astropy/wcs/wcs.py\nrange=1224-1241",
        changeLedgerEntry: createFileToolChangeLedgerEntry({
          kind: "write_file",
          path: "astropy/wcs/wcs.py",
          beforeContent: sourceBefore,
          afterContent: sourceAfterBoth,
          summary: "Patched both sibling helpers after read-only gate.",
        }),
      }),
    ]),
  );

  const result = await agent.run({
    task: buildWcsTask(),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "shape-matrix-adjacent-read-only-batch-recovery-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
    maxSteps: 14,
  });

  assert.equal(
    result.finalSummary,
    "Patched after adjacent read-only batch recovery.",
  );
  assert.deepEqual(
    executedTools,
    [
      "grep",
      "read_file",
      "shell",
      "read_file",
      "grep",
      "shell",
      "read_file",
      "replace_range",
      "replace_range",
    ],
    "after a shape-matrix read-only gate, adjacent read-only batch plus sibling-spanning replace_range should recover and split the edit instead of preserving the read-only batch",
  );
  const diagnostics = result.events.flatMap((event) => event.diagnostics ?? []);
  const blockedReadLoop = diagnostics.find(
    (diagnostic) =>
      diagnostic.kind === "evidence_shape_matrix_gate" &&
      diagnostic.action === "read_only_loop_after_shape_matrix_evidence",
  );
  assert(blockedReadLoop, "expected the read-only gate to trigger first");
  const replaceRangeOnlyRecovery = diagnostics.find(
    (diagnostic) =>
      diagnostic.kind === "shape_matrix_replace_range_only_recovery" &&
      diagnostic.action === "discard_read_only_after_read_only_gate",
  );
  assert(
    replaceRangeOnlyRecovery,
    "after the read-only gate, recovery should record that it kept replace_range and discarded read-only tools",
  );
}

async function normalizesLineRangeReadToRequiredTracebackSymbolBeforeEdit(): Promise<void> {
  const executedTools: string[] = [];
  const observedReadArgs: Record<string, unknown>[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "wcs_world2pix|all_pix2world|all_world2pix|test_zero_size_input",
        glob: "*.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1214,
        endLine: 1235,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1225,
        endLine: 1225,
        content: "            output = func(xy, origin)",
      },
    }),
    '{"type":"final","summary":"Patched after normalized symbol reread."}',
  ]);
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("grep", executedTools, {
        ok: true,
        content: "astropy/wcs/wcs.py:1508:    def all_world2pix(self, *args, **kwargs):",
      }),
      createRecordingTool("read_file", executedTools, {
        ok: true,
        content:
          "FILE astropy/wcs/wcs.py\nSYMBOL _return_list_of_arrays | kind=function | lines=1214-1236",
        onRun(args) {
          observedReadArgs.push(args);
        },
      }),
      createRecordingTool("replace_range", executedTools, {
        ok: true,
        content: "PATCHED E:/tmp/workspace/astropy/wcs/wcs.py\nrange=1225-1225",
        changeLedgerEntry: createFileToolChangeLedgerEntry({
          kind: "write_file",
          path: "astropy/wcs/wcs.py",
          beforeContent: "before\n",
          afterContent: "after\n",
          summary: "Patched astropy/wcs/wcs.py.",
        }),
      }),
    ]),
  );

  const result = await agent.run({
    task: buildWcsTaskWithStructuredRetryTarget({
      schema_version: 2,
      primary_repair_target: {
        retry_mode: "python_boundary_safe_local_edit",
        focus_files: ["astropy/wcs/wcs.py"],
        repair_target: {
          kind: "python_edit_safety_violation",
          path: "astropy/wcs/wcs.py",
          reason: "unsafe_implementation_boundary_hunk",
          startLine: 1213,
          endLine: 1242,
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
        "emit_final_summary",
      ],
    }),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "structured-symbol-read-normalization-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
    maxSteps: 10,
  });

  assert.equal(result.finalSummary, "Patched after normalized symbol reread.");
  assert.deepEqual(
    executedTools,
    ["grep", "read_file", "replace_range"],
    "a same-path line-range read should be normalized to the required symbol read so the following local edit is not blocked",
  );
  assert.equal(observedReadArgs.length, 1);
  assert.deepEqual(
    observedReadArgs[0],
    {
      path: "astropy/wcs/wcs.py",
      symbol: "_return_list_of_arrays",
    },
    "runtime should execute the required exact symbol read instead of the model's line range read",
  );
  const diagnostics = result.events.flatMap((event) => event.diagnostics ?? []);
  const normalizationDiagnostic = diagnostics.find(
    (diagnostic) =>
      diagnostic.kind === "structured_retry_target_symbol_read_normalized" &&
      diagnostic.requiredSymbol === "_return_list_of_arrays",
  );
  assert(
    normalizationDiagnostic,
    "expected a diagnostic recording the read_file(symbol=...) normalization",
  );
}

async function preservesSiblingShapeMatrixLineRangeReadBeforeExactSymbolRead(): Promise<void> {
  const executedTools: string[] = [];
  const observedReadArgs: Record<string, unknown>[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "batch",
      steps: [
        {
          type: "tool",
          tool: "grep",
          args: {
            pattern: "wcs_world2pix|all_pix2world|all_world2pix|test_zero_size_input",
            glob: "*.py",
          },
        },
        {
          type: "tool",
          tool: "read_file",
          args: {
            path: "astropy/wcs/wcs.py",
            startLine: 1200,
            endLine: 1275,
          },
        },
        {
          type: "tool",
          tool: "replace_range",
          args: {
            path: "astropy/wcs/wcs.py",
            startLine: 1225,
            endLine: 1225,
            content: "            output = func(xy, origin)",
          },
        },
      ],
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "astropy/wcs/wcs.py",
        symbol: "_return_list_of_arrays",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1225,
        endLine: 1225,
        content: "            output = func(xy, origin)",
      },
    }),
    '{"type":"final","summary":"Patched after parent shape matrix read and exact symbol read."}',
  ]);
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("grep", executedTools, {
        ok: true,
        content: "astropy/wcs/wcs.py:1508:    def all_world2pix(self, *args, **kwargs):",
      }),
      createRecordingTool("read_file", executedTools, {
        ok: true,
        content:
          "FILE astropy/wcs/wcs.py\n" +
          "1208:     def _array_converter(self, func, sky, *args, ra_dec_order=False):\n" +
          "1214:         def _return_list_of_arrays(axes, origin):\n" +
          "1236:         def _return_single_array(xy, origin):",
        onRun(args) {
          observedReadArgs.push(args);
        },
      }),
      createRecordingTool("replace_range", executedTools, {
        ok: true,
        content: "PATCHED E:/tmp/workspace/astropy/wcs/wcs.py\nrange=1225-1225",
        changeLedgerEntry: createFileToolChangeLedgerEntry({
          kind: "write_file",
          path: "astropy/wcs/wcs.py",
          beforeContent: "before\n",
          afterContent: "after\n",
          summary: "Patched astropy/wcs/wcs.py.",
        }),
      }),
    ]),
  );

  const result = await agent.run({
    task: buildWcsTaskWithStructuredRetryTarget({
      schema_version: 2,
      primary_repair_target: {
        retry_mode: "python_boundary_safe_local_edit",
        focus_files: ["astropy/wcs/wcs.py"],
        repair_target: {
          kind: "python_edit_safety_violation",
          path: "astropy/wcs/wcs.py",
          reason: "unsafe_implementation_boundary_hunk",
          startLine: 1213,
          endLine: 1242,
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
        "emit_final_summary",
      ],
    }),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "shape-matrix-parent-read-preservation-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
    maxSteps: 12,
  });

  assert.equal(
    result.finalSummary,
    "Patched after parent shape matrix read and exact symbol read.",
  );
  assert.deepEqual(
    executedTools,
    ["grep", "read_file", "read_file", "replace_range"],
    "the parent line-range read should execute before the exact symbol read and final edit",
  );
  assert.deepEqual(
    observedReadArgs[0],
    {
      path: "astropy/wcs/wcs.py",
      startLine: 1200,
      endLine: 1275,
    },
    "shape-matrix parent reads should not be narrowed before sibling context is visible",
  );
  assert.deepEqual(
    observedReadArgs[1],
    {
      path: "astropy/wcs/wcs.py",
      symbol: "_return_list_of_arrays",
    },
    "the structured exact symbol read should still be required before writing",
  );
  const diagnostics = result.events.flatMap((event) => event.diagnostics ?? []);
  const blockedWrite = diagnostics.find(
    (diagnostic) =>
      diagnostic.kind === "structured_retry_target_gate" &&
      diagnostic.action === "write_before_python_symbol_read",
  );
  assert(
    blockedWrite,
    "expected the first write after the parent read to be blocked until exact symbol read occurs",
  );
}

async function blocksFinalUntilSiblingLocalShapeHelpersBothTouched(): Promise<void> {
  const executedTools: string[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "wcs_world2pix|all_pix2world|all_world2pix|test_zero_size_input",
        glob: "*.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1200,
        endLine: 1275,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1224,
        endLine: 1225,
        content:
          "            if xy.shape[0] == 0:\n" +
          "                output = np.zeros((0, self.naxis))\n" +
          "            else:\n" +
          "                output = func(xy, origin)",
      },
    }),
    '{"type":"final","summary":"Patched list helper only."}',
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1240,
        endLine: 1241,
        content:
          "            if xy.shape[0] == 0:\n" +
          "                output = xy.reshape((0, self.naxis))\n" +
          "            else:\n" +
          "                output = func(xy, origin)",
      },
    }),
    '{"type":"final","summary":"Patched both sibling shape helpers."}',
  ]);
  const sourceBefore = buildWcsArrayConverterFixtureSource("none");
  const sourceAfterList = buildWcsArrayConverterFixtureSource("list");
  const sourceAfterBoth = buildWcsArrayConverterFixtureSource("both");
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("grep", executedTools, {
        ok: true,
        content:
          "astropy/wcs/wcs.py:1374:    def wcs_world2pix(self, *args, **kwargs):\n" +
          "astropy/wcs/wcs.py:1450:    def all_pix2world(self, *args, **kwargs):\n" +
          "astropy/wcs/wcs.py:1508:    def all_world2pix(self, *args, **kwargs):\n" +
          "astropy/wcs/tests/test_wcs.py:97:def test_zero_size_input():",
      }),
      createRecordingTool("read_file", executedTools, {
        ok: true,
        content:
          "FILE astropy/wcs/wcs.py\n" +
          "1208:     def _array_converter(self, func, sky, *args, ra_dec_order=False):\n" +
          "1214:         def _return_list_of_arrays(axes, origin):\n" +
          "1236:         def _return_single_array(xy, origin):\n" +
          "1269:             return _return_list_of_arrays(axes, origin)\n" +
          "1272:             return _return_single_array(xy, origin)",
      }),
      createSequencedRecordingTool("replace_range", executedTools, [
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/astropy/wcs/wcs.py\nrange=1224-1225",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "write_file",
            path: "astropy/wcs/wcs.py",
            beforeContent: sourceBefore,
            afterContent: sourceAfterList,
            summary: "Patched list helper only.",
          }),
        },
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/astropy/wcs/wcs.py\nrange=1240-1241",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "write_file",
            path: "astropy/wcs/wcs.py",
            beforeContent: sourceAfterList,
            afterContent: sourceAfterBoth,
            summary: "Patched single-array sibling helper.",
          }),
        },
      ]),
    ]),
  );

  const result = await agent.run({
    task: buildWcsTask(),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "shape-matrix-sibling-completeness-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
    maxSteps: 10,
  });

  assert.equal(result.finalSummary, "Patched both sibling shape helpers.");
  assert.deepEqual(
    executedTools,
    ["grep", "read_file", "replace_range", "replace_range"],
    "final should be blocked after only one local shape sibling is patched, then allowed after both siblings are patched",
  );
  const diagnostics = result.events.flatMap((event) => event.diagnostics ?? []);
  const blockedFinal = diagnostics.find(
    (diagnostic) =>
      diagnostic.kind === "evidence_shape_matrix_gate" &&
      Array.isArray(diagnostic.missingLocalSiblingSymbols) &&
      diagnostic.missingLocalSiblingSymbols.includes("_return_single_array") &&
      typeof diagnostic.message === "string" &&
      diagnostic.message.includes("NEXT TOOL MUST BE replace_range"),
  );
  assert(
    blockedFinal,
    "expected a compressed missing-sibling replace_range gate diagnostic before final",
  );
}

async function blocksVerificationUntilSiblingLocalShapeHelpersBothTouched(): Promise<void> {
  const executedTools: string[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "wcs_world2pix|all_pix2world|all_world2pix|test_zero_size_input",
        glob: "*.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1200,
        endLine: 1275,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1224,
        endLine: 1225,
        content:
          "            if xy.shape[0] == 0:\n" +
          "                output = np.zeros((0, self.naxis))\n" +
          "            else:\n" +
          "                output = func(xy, origin)",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command: "python -m pytest astropy/wcs/tests/test_wcs.py -k zero_size_input",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1240,
        endLine: 1241,
        content:
          "            if xy.shape[0] == 0:\n" +
          "                output = xy.reshape((0, self.naxis))\n" +
          "            else:\n" +
          "                output = func(xy, origin)",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command: "python -m pytest astropy/wcs/tests/test_wcs.py -k zero_size_input",
      },
    }),
    '{"type":"final","summary":"Verified after both sibling shape helpers were patched."}',
  ]);
  const sourceBefore = buildWcsArrayConverterFixtureSource("none");
  const sourceAfterList = buildWcsArrayConverterFixtureSource("list");
  const sourceAfterBoth = buildWcsArrayConverterFixtureSource("both");
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("grep", executedTools, {
        ok: true,
        content:
          "astropy/wcs/wcs.py:1374:    def wcs_world2pix(self, *args, **kwargs):\n" +
          "astropy/wcs/wcs.py:1450:    def all_pix2world(self, *args, **kwargs):\n" +
          "astropy/wcs/wcs.py:1508:    def all_world2pix(self, *args, **kwargs):\n" +
          "astropy/wcs/tests/test_wcs.py:97:def test_zero_size_input():",
      }),
      createRecordingTool("read_file", executedTools, {
        ok: true,
        content:
          "FILE astropy/wcs/wcs.py\n" +
          "1208:     def _array_converter(self, func, sky, *args, ra_dec_order=False):\n" +
          "1214:         def _return_list_of_arrays(axes, origin):\n" +
          "1236:         def _return_single_array(xy, origin):\n" +
          "1269:             return _return_list_of_arrays(axes, origin)\n" +
          "1272:             return _return_single_array(xy, origin)",
      }),
      createSequencedRecordingTool("replace_range", executedTools, [
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/astropy/wcs/wcs.py\nrange=1224-1225",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "write_file",
            path: "astropy/wcs/wcs.py",
            beforeContent: sourceBefore,
            afterContent: sourceAfterList,
            summary: "Patched list helper only.",
          }),
        },
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/astropy/wcs/wcs.py\nrange=1240-1241",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "write_file",
            path: "astropy/wcs/wcs.py",
            beforeContent: sourceAfterList,
            afterContent: sourceAfterBoth,
            summary: "Patched single-array sibling helper.",
          }),
        },
      ]),
      createRecordingTool("shell", executedTools, {
        ok: true,
        content: "1 passed",
      }),
    ]),
  );

  const result = await agent.run({
    task: buildWcsTask(),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "shape-matrix-sibling-completeness-verification-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
    maxSteps: 12,
  });

  assert.equal(
    result.finalSummary,
    "Verified after both sibling shape helpers were patched.",
  );
  assert.deepEqual(
    executedTools,
    ["grep", "read_file", "replace_range", "replace_range", "shell"],
    "verification should be blocked after only one sibling edit, then allowed after the missing sibling is patched",
  );
  const diagnostics = result.events.flatMap((event) => event.diagnostics ?? []);
  const blockedVerification = diagnostics.find(
    (diagnostic) =>
      diagnostic.kind === "evidence_shape_matrix_gate" &&
      Array.isArray(diagnostic.missingLocalSiblingSymbols) &&
      diagnostic.missingLocalSiblingSymbols.includes("_return_single_array") &&
      typeof diagnostic.message === "string" &&
      diagnostic.message.includes("NEXT TOOL MUST BE replace_range"),
  );
  assert(
    blockedVerification,
    "expected compressed missing-sibling replace_range gate to block verification until sibling local edits are complete",
  );
}

async function blocksPostDiffReadOnlyAndCompletionUntilSiblingLocalShapeHelpersBothTouched(): Promise<void> {
  const executedTools: string[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "wcs_world2pix|all_pix2world|all_world2pix|test_zero_size_input",
        glob: "*.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1200,
        endLine: 1275,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1224,
        endLine: 1225,
        content:
          "            if xy.shape[0] == 0:\n" +
          "                output = np.zeros((0, self.naxis))\n" +
          "            else:\n" +
          "                output = func(xy, origin)",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1215,
        endLine: 1240,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "apply_patch",
      args: {
        path: "astropy/wcs/wcs.py",
        search: "            output = func(xy, origin)",
        replace: "            output = func(xy, origin)",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1228,
        endLine: 1229,
        content:
          "                return (output[:, 0].reshape(axes[0].shape),\n" +
          "                        output[:, 1].reshape(axes[0].shape))",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command:
          "powershell -Command \"$c = Get-Content astropy/wcs/wcs.py; for($i=1215;$i -lt 1240;$i++){ Write-Host ($i+1)':' $c[$i] }\"",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command: "python -m pytest astropy/wcs/tests/test_wcs.py -k zero_size_input",
      },
    }),
    '{"type":"final","summary":"Patched list helper only after post-diff exploration."}',
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1240,
        endLine: 1241,
        content:
          "            if xy.shape[0] == 0:\n" +
          "                output = xy.reshape((0, self.naxis))\n" +
          "            else:\n" +
          "                output = func(xy, origin)",
      },
    }),
    '{"type":"final","summary":"Patched both sibling shape helpers after post-diff gates."}',
  ]);
  const sourceBefore = buildWcsArrayConverterFixtureSource("none");
  const sourceAfterList = buildWcsArrayConverterFixtureSource("list");
  const sourceAfterBoth = buildWcsArrayConverterFixtureSource("both");
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("grep", executedTools, {
        ok: true,
        content:
          "astropy/wcs/wcs.py:1374:    def wcs_world2pix(self, *args, **kwargs):\n" +
          "astropy/wcs/wcs.py:1450:    def all_pix2world(self, *args, **kwargs):\n" +
          "astropy/wcs/wcs.py:1508:    def all_world2pix(self, *args, **kwargs):\n" +
          "astropy/wcs/tests/test_wcs.py:97:def test_zero_size_input():",
      }),
      createRecordingTool("read_file", executedTools, {
        ok: true,
        content:
          "FILE astropy/wcs/wcs.py\n" +
          "1208:     def _array_converter(self, func, sky, *args, ra_dec_order=False):\n" +
          "1214:         def _return_list_of_arrays(axes, origin):\n" +
          "1236:         def _return_single_array(xy, origin):\n" +
          "1269:             return _return_list_of_arrays(axes, origin)\n" +
          "1272:             return _return_single_array(xy, origin)",
      }),
      createSequencedRecordingTool("replace_range", executedTools, [
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/astropy/wcs/wcs.py\nrange=1224-1225",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "write_file",
            path: "astropy/wcs/wcs.py",
            beforeContent: sourceBefore,
            afterContent: sourceAfterList,
            summary: "Patched list helper only.",
          }),
        },
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/astropy/wcs/wcs.py\nrange=1240-1241",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "write_file",
            path: "astropy/wcs/wcs.py",
            beforeContent: sourceAfterList,
            afterContent: sourceAfterBoth,
            summary: "Patched single-array sibling helper.",
          }),
        },
      ]),
      createRecordingTool("shell", executedTools, {
        ok: true,
        content: "unexpected post-diff shell execution",
      }),
      createRecordingTool("apply_patch", executedTools, {
        ok: true,
        content: "unexpected post-diff apply_patch execution",
      }),
    ]),
  );

  const result = await agent.run({
    task: buildWcsTask(),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "shape-matrix-post-diff-sibling-completeness-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
    maxSteps: 16,
  });

  assert.equal(
    result.finalSummary,
    "Patched both sibling shape helpers after post-diff gates.",
  );
  assert.deepEqual(
    executedTools,
    ["grep", "read_file", "replace_range", "replace_range"],
    "after one sibling edit, post-diff read-only inspection and verification should be blocked until the missing sibling is patched",
  );
  const diagnostics = result.events.flatMap((event) => event.diagnostics ?? []);
  const incompleteSiblingDiagnostics = diagnostics.filter(
    (diagnostic) =>
      diagnostic.kind === "evidence_shape_matrix_gate" &&
      Array.isArray(diagnostic.missingLocalSiblingSymbols) &&
      diagnostic.missingLocalSiblingSymbols.includes("_return_single_array"),
  );
  assert(
    incompleteSiblingDiagnostics.length >= 4,
    "expected read_file, apply_patch, wrong replace_range, shell, verification, and final gates to name missing _return_single_array",
  );
  assert(
    incompleteSiblingDiagnostics.every((diagnostic) =>
      typeof diagnostic.message === "string" &&
      diagnostic.message.includes("NEXT TOOL MUST BE replace_range") &&
      diagnostic.message.includes("_return_single_array")
    ),
    "post-diff sibling gates should use compressed next-replace_range guidance naming the missing sibling",
  );
}

async function splitsBroadPreDiffReplaceRangeAcrossSiblingShapeHelpers(): Promise<void> {
  const executedTools: string[] = [];
  const model = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "wcs_pix2world|wcs_world2pix|all_pix2world|all_world2pix|test_zero_size_input",
        glob: "astropy/wcs/tests/test_wcs.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 1,
        endLine: 16,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "astropy/wcs/wcs.py",
        startLine: 4,
        endLine: 13,
        content:
          "            axes = np.broadcast_arrays(*axes)\n" +
          "            xy = np.hstack([x.reshape((x.size, 1)) for x in axes])\n" +
          "            if xy.shape[0] == 0:\n" +
          "                output = np.zeros((0, self.naxis))\n" +
          "            else:\n" +
          "                output = func(xy, origin)\n" +
          "            output = self._normalize_output(output)\n" +
          "            return output\n" +
          "\n" +
          "        def _return_single_array(xy, origin):\n" +
          "            xy = np.asarray(xy)\n" +
          "            if xy.shape[0] == 0:\n" +
          "                output = xy.reshape((0, self.naxis))\n" +
          "            else:\n" +
          "                output = func(xy, origin)",
      },
    }),
    '{"type":"final","summary":"Split sibling edit accepted."}',
  ]);
  const sourceBefore = buildWcsArrayConverterFixtureSource("none");
  const sourceAfterSingle = buildWcsArrayConverterFixtureSource("single");
  const sourceAfterBoth = buildWcsArrayConverterFixtureSource("both");
  const agent = new CodingAgent(
    model,
    new ToolRegistry([
      createRecordingTool("grep", executedTools, {
        ok: true,
        content:
          "astropy/wcs/wcs.py:1374:    def wcs_world2pix(self, *args, **kwargs):\n" +
          "astropy/wcs/wcs.py:1450:    def all_pix2world(self, *args, **kwargs):\n" +
          "astropy/wcs/tests/test_wcs.py:97:def test_zero_size_input():",
      }),
      createRecordingTool("read_file", executedTools, {
        ok: true,
        content:
          "FILE astropy/wcs/wcs.py\n" +
          "1: class WCS:\n" +
          "2:     def _array_converter(self, func, sky, *args, ra_dec_order=False):\n" +
          "3:         def _return_list_of_arrays(axes, origin):\n" +
          "4:             axes = np.broadcast_arrays(*axes)\n" +
          "5:             xy = np.hstack([x.reshape((x.size, 1)) for x in axes])\n" +
          "6:             output = func(xy, origin)\n" +
          "7:             output = self._normalize_output(output)\n" +
          "8:             return output\n" +
          "9: \n" +
          "10:         def _return_single_array(xy, origin):\n" +
          "11:             xy = np.asarray(xy)\n" +
          "12:             output = func(xy, origin)\n" +
          "13:             output = self._normalize_output(output)\n" +
          "14:             return output\n" +
          "15: \n" +
          "16:         if sky == 'output':",
      }),
      createSequencedRecordingTool("replace_range", executedTools, [
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/astropy/wcs/wcs.py\nrange=11-13",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "write_file",
            path: "astropy/wcs/wcs.py",
            beforeContent: sourceBefore,
            afterContent: sourceAfterSingle,
            summary: "Patched single-array sibling helper from split edit.",
          }),
        },
        {
          ok: true,
          content: "PATCHED E:/tmp/workspace/astropy/wcs/wcs.py\nrange=4-8",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "write_file",
            path: "astropy/wcs/wcs.py",
            beforeContent: sourceAfterSingle,
            afterContent: sourceAfterBoth,
            summary: "Patched list helper from split edit.",
          }),
        },
      ]),
    ]),
  );

  const result = await agent.run({
    task: buildWcsTask(),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "shape-matrix-multi-symbol-replace-range-split-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
    maxSteps: 8,
  });

  assert.equal(result.finalSummary, "Split sibling edit accepted.");
  assert.deepEqual(
    executedTools,
    ["grep", "read_file", "replace_range", "replace_range"],
    "a broad sibling-spanning replace_range should be normalized into per-symbol replace_range edits",
  );
  const diagnostics = result.events.flatMap((event) => event.diagnostics ?? []);
  assert(
    diagnostics.some((diagnostic) =>
      diagnostic.kind === "shape_matrix_multi_symbol_replace_range_split" &&
      typeof diagnostic.message === "string" &&
      diagnostic.message.includes("_return_list_of_arrays") &&
      diagnostic.message.includes("_return_single_array")
    ),
    "expected split materialization diagnostic naming both sibling helpers",
  );
}


function buildWcsTaskWithStructuredRetryTarget(
  retryTarget: Record<string, unknown>,
): string {
  return [
    buildWcsTask(),
    "",
    "Wrapper structured retry target:",
    `WRAPPER_STRUCTURED_RETRY_TARGET_JSON: ${JSON.stringify(retryTarget)}`,
  ].join("\n");
}

function buildWcsTask(): string {
  return [
    "You are working in a real repository checkout for one SWE-bench instance.",
    "",
    "Task:",
    "Issue when passing empty lists/arrays to WCS transformations",
    "The following should not fail but instead should return empty lists/arrays:",
    "",
    "```",
    "In [1]: from astropy.wcs import WCS",
    "In [2]: wcs = WCS('2MASS_h.fits')",
    "In [3]: wcs.wcs_pix2world([], [], 0)",
    "Traceback (most recent call last)",
    "~/astropy/astropy/wcs/wcs.py in wcs_pix2world(self, *args, **kwargs)",
    "-> 1354             'output', *args, **kwargs)",
    "~/astropy/astropy/wcs/wcs.py in _array_converter(self, func, sky, ra_dec_order, *args)",
    "-> 1269             return _return_list_of_arrays(axes, origin)",
    "~/astropy/astropy/wcs/wcs.py in _return_list_of_arrays(axes, origin)",
    "-> 1225             output = func(xy, origin)",
    "```",
    "",
    "Fail-to-pass test hints:",
    "- astropy/wcs/tests/test_wcs.py::test_zero_size_input",
    "",
    "Requirements:",
    "- Fix the issue in the current repository.",
    "- Keep edits minimal and repository-local.",
  ].join("\n");
}

function buildGenericPythonShapeSafetyTask(): string {
  return [
    "You are working in a real repository checkout for one SWE-bench instance.",
    "",
    "Task:",
    "Issue when passing empty lists/arrays to generic shape conversions",
    "The following should not fail but instead should return empty lists/arrays:",
    "",
    "```",
    "In [1]: codec.encode_points([], [], 0)",
    "Traceback (most recent call last)",
    "~/project/pkg/shape_ops.py in encode_points(self, *args)",
    "-> 44             return self._convert(*args)",
    "~/project/pkg/shape_ops.py in _convert(self, *args)",
    "-> 18             return _return_list_of_arrays(axes, origin)",
    "```",
    "",
    "Fail-to-pass test hints:",
    "- pkg/tests/test_shape_ops.py::test_empty_input_arrays",
    "",
    "Requirements:",
    "- Fix the issue in the current repository.",
    "- Keep edits minimal and repository-local.",
  ].join("\n");
}

function buildQdpCaseInsensitiveTask(): string {
  return [
    "You are working in a real repository checkout for one SWE-bench instance.",
    "",
    "Task:",
    "ascii.qdp Table format assumes QDP commands are upper case",
    "The parser should accept lower-case QDP error commands such as:",
    "",
    "```",
    ">>> Table.read('test.qdp',format='ascii.qdp')",
    "Traceback (most recent call last)",
    "astropy/io/ascii/qdp.py in _line_type(line, delimiter=None)",
    "-> 79         raise ValueError(f\"Unrecognized QDP line: {line}\")",
    "ValueError: Unrecognized QDP line: read serr 1 2",
    "```",
    "",
    "Fail-to-pass test hints:",
    "- astropy/io/ascii/tests/test_qdp.py::test_get_tables_from_qdp_file",
    "",
    "Requirements:",
    "- Fix the issue in the current repository.",
    "- Keep edits minimal and repository-local.",
  ].join("\n");
}

function buildSerializerWrongTracebackTargetTask(): string {
  return [
    "You are working in a real repository checkout for one SWE-bench instance.",
    "",
    "Task:",
    "Issue when passing empty lists/arrays through serializer shape handling.",
    "The following should not fail but instead should preserve shape-compatible empty output:",
    "",
    "```",
    "In [1]: serializer.deserialize([], [], 0)",
    "Traceback (most recent call last)",
    "~/project/pkg/serializer.py in deserialize(value)",
    "-> 99             return deserialize(value)",
    "```",
    "",
    "Fail-to-pass test hints:",
    "- pkg/tests/test_shape_ops.py::test_empty_input_arrays",
    "",
    "Requirements:",
    "- Fix the issue in the current repository.",
    "- Keep edits minimal and repository-local.",
  ].join("\n");
}

function createRecordingTool(
  name: ToolDefinition["name"],
  executedTools: string[],
  result: {
    ok: boolean;
    content: string;
    changeLedgerEntry?: ReturnType<typeof createFileToolChangeLedgerEntry>;
    diagnostics?: readonly Record<string, unknown>[];
    onRun?: (args: Record<string, unknown>) => void;
  },
): ToolDefinition {
  return {
    name,
    description: `${name} stub`,
    argsDescription: "{}",
    async run(rawArgs) {
      executedTools.push(name);
      result.onRun?.(rawArgs);
      return result;
    },
  };
}

function createCompletedInspectionEvents() {
  return [
    {
      timestamp: "2026-01-01T00:00:00.000Z",
      role: "assistant" as const,
      content:
        '{"type":"tool","tool":"read_file","args":{"path":"README.md","startLine":1,"endLine":20}}',
    },
    {
      timestamp: "2026-01-01T00:00:01.000Z",
      role: "tool" as const,
      content: [
        "Tool read_file",
        "Result:",
        "FILE E:/tmp/workspace/README.md",
        "1: Existing non-shape inspection context.",
      ].join("\n"),
      toolResultOk: true,
      toolCall: {
        toolName: "read_file" as const,
        args: {
          path: "README.md",
          startLine: 1,
          endLine: 20,
        },
      },
    },
  ];
}

function createSequencedRecordingTool(
  name: ToolDefinition["name"],
  executedTools: string[],
  results: ReadonlyArray<{
    ok: boolean;
    content: string;
    changeLedgerEntry?: ReturnType<typeof createFileToolChangeLedgerEntry>;
    diagnostics?: readonly Record<string, unknown>[];
    onRun?: (args: Record<string, unknown>) => void;
  }>,
): ToolDefinition {
  let index = 0;
  return {
    name,
    description: `${name} stub`,
    argsDescription: "{}",
    async run(rawArgs) {
      executedTools.push(name);
      const result = results[index] ?? results.at(-1);
      index += 1;
      if (!result) {
        throw new Error(`No stub result configured for ${name}.`);
      }
      result.onRun?.(rawArgs);
      return result;
    },
  };
}

function buildWcsArrayConverterFixtureSource(
  mode: "none" | "list" | "single" | "both",
): string {
  const listBody =
    mode === "none" || mode === "single"
      ? [
          "            output = func(xy, origin)",
        ]
      : [
          "            if xy.shape[0] == 0:",
          "                output = np.zeros((0, self.naxis))",
          "            else:",
          "                output = func(xy, origin)",
        ];
  const singleBody =
    mode === "single" || mode === "both"
      ? [
          "            if xy.shape[0] == 0:",
          "                output = xy.reshape((0, self.naxis))",
          "            else:",
          "                output = func(xy, origin)",
        ]
      : [
          "            output = func(xy, origin)",
        ];

  return [
    "class WCS:",
    "    def _array_converter(self, func, sky, *args, ra_dec_order=False):",
    "        def _return_list_of_arrays(axes, origin):",
    "            axes = np.broadcast_arrays(*axes)",
    "            xy = np.hstack([x.reshape((x.size, 1)) for x in axes])",
    ...listBody,
    "            output = self._normalize_output(output)",
    "            return output",
    "",
    "        def _return_single_array(xy, origin):",
    "            xy = np.asarray(xy)",
    ...singleBody,
    "            output = self._normalize_output(output)",
    "            return output",
    "",
    "        if sky == 'output':",
    "            return _return_list_of_arrays(args, 0)",
    "        return _return_single_array(args[0], 0)",
    "",
  ].join("\n");
}

function buildGenericShapeOpsFixtureSource(
  mode: "none" | "list" | "both",
): string {
  const listBody =
    mode === "none"
      ? [
          "            output = func(xy, origin)",
          "            return list(output.T)",
        ]
      : [
          "            if xy.size == 0:",
          "                output = np.empty((0, self.ndim))",
          "            else:",
          "                output = func(xy, origin)",
          "            return list(output.T)",
        ];
  const singleBody =
    mode === "both"
      ? [
          "            if xy.size == 0:",
          "                output = xy.reshape((0, self.ndim))",
          "            else:",
          "                output = func(xy, origin)",
          "            return output",
        ]
      : [
          "            output = func(xy, origin)",
          "            return output",
        ];

  return [
    "class Codec:",
    "    def _convert(self, func, *args):",
    "        axes = args[:-1]",
    "        origin = args[-1]",
    "",
    "        def _return_list_of_arrays(axes, origin):",
    "            xy = np.hstack([axis.reshape((axis.size, 1)) for axis in axes])",
    ...listBody,
    "",
    "        def _return_single_array(xy, origin):",
    "            xy = np.asarray(xy)",
    ...singleBody,
    "",
    "        return _return_list_of_arrays(axes, origin)",
    "",
    "    def decode_points(self, *args):",
    "        data = args[0]",
    "        return self._decode_impl(data)",
    "",
  ].join("\n");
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


