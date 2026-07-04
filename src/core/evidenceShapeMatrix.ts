import type { SessionEvent, SessionToolCall } from "../runtime/sessionStore.js";
import type { ToolName } from "../tools/base.js";
import type { ToolCallStep } from "./protocol.js";

const MATRIX_SHAPE_TRIGGER_PATTERN =
  /\b(?:empty(?:\s+(?:lists?|arrays?|tuples?|sequences?))?|zero[-\s]?size|shape|broadcast|scalar|vector|matrix|matrices|sibling forms?|sibling entries|multi[-\s]?entry|behavior[-\s]?matrix|list\/array|scalar\/array)\b/i;

const EMPTY_LIST_PATTERN = /\[\s*\]/;

const PAIRED_SYMBOL_TOKENS: readonly [string, string][] = [
  ["pix2world", "world2pix"],
  ["world2pix", "pix2world"],
  ["p2s", "s2p"],
  ["s2p", "p2s"],
  ["input", "output"],
  ["output", "input"],
  ["encode", "decode"],
  ["decode", "encode"],
  ["serialize", "deserialize"],
  ["deserialize", "serialize"],
  ["read", "write"],
  ["write", "read"],
  ["load", "dump"],
  ["dump", "load"],
];

const POTENTIAL_WRITE_TOOL_NAMES = new Set<ToolName>([
  "apply_patch",
  "replace_range",
  "write_file",
]);

const EVIDENCE_READ_TOOL_NAMES = new Set<ToolName>([
  "grep",
  "read_file",
  "repo_symbols",
  "repo_symbol_graph",
  "repo_symbol_references",
]);

const SHELL_WRITE_INTENT_PATTERN =
  /\b(?:python|node|powershell|pwsh)\b[\s\S]*(?:write_text|writeFile|Set-Content|Out-File|>>|>)/i;
const POWERSHELL_INSPECTION_READ_PATTERN = /\b(?:Get-Content|Select-String)\b/i;
const POWERSHELL_PROGRAM_PATTERN = /\b(?:powershell|pwsh)\b/i;
const SHAPE_MATRIX_READ_ONLY_TOOL_CALL_LIMIT_AFTER_EVIDENCE = 6;

export type EvidenceShapeMatrix = {
  trigger: string;
  observedCalls: readonly string[];
  apiSymbols: readonly string[];
  siblingSymbols: readonly string[];
  testHints: readonly string[];
  testSymbols: readonly string[];
  targetFiles: readonly string[];
  targetSymbols: readonly string[];
  shapeForms: readonly string[];
  evidenceSearchTerms: readonly string[];
};

export type EvidenceShapeMatrixGateViolation = {
  kind: "evidence_shape_matrix_gate";
  action:
    | "write_before_shape_matrix_evidence"
    | "read_only_loop_after_shape_matrix_evidence"
    | "read_only_before_multi_local_edit_complete"
    | "verification_before_multi_local_edit_complete"
    | "final_before_multi_local_edit_complete"
    | "missing_local_sibling_replace_range_retry"
    | "pre_diff_replace_range_outside_target_symbol"
    | "python_edit_safety_minimal_replace_range_retry";
  blockedTool: string | null;
  blockedCommand: string | null;
  observedCalls: readonly string[];
  siblingSymbols: readonly string[];
  testSymbols: readonly string[];
  targetSymbols: readonly string[];
  shapeForms: readonly string[];
  localSiblingSymbols?: readonly string[];
  changedLocalSiblingSymbols?: readonly string[];
  missingLocalSiblingSymbols?: readonly string[];
  safetyReason?: string;
  safetyPath?: string;
  safetyFunctionName?: string | null;
  safetyNames?: readonly string[];
  failedRange?: { startLine: number; endLine: number };
  dangerousLines?: readonly number[];
  assignmentTargets?: readonly EvidenceShapeMatrixAssignmentTarget[];
  splitReplaceRangeTargets?: readonly EvidenceShapeMatrixSplitReplaceRangeTarget[];
  message: string;
};

export type EvidenceShapeMatrixSplitReplaceRangeTarget = {
  path: string | null;
  symbol: string;
  startLine: number;
  endLine: number;
};

export type EvidenceShapeMatrixAssignmentTarget = {
  path: string | null;
  symbol: string;
  startLine: number;
  endLine: number;
  assignmentName: string;
  assignmentText: string;
};

export function extractEvidenceShapeMatrix(
  task: string,
): EvidenceShapeMatrix | null {
  const trigger = extractShapeTrigger(task);
  if (!trigger) {
    return null;
  }

  const observedCalls = extractObservedCalls(task);
  const apiSymbols = dedupeStrings(observedCalls.map(extractCallSymbol).filter(isString));
  const siblingSymbols = deriveSiblingSymbols(apiSymbols);
  const testHints = extractPytestNodeIdHints(task);
  const testSymbols = dedupeStrings(testHints.map(extractPytestSymbol).filter(isString));
  const targetFiles = dedupeStrings([
    ...testHints.map(extractPytestNodeIdFilePath).filter(isString),
    ...extractTracebackPythonFiles(task),
  ]);
  const targetSymbols = extractTracebackPythonSymbols(task);
  const shapeForms = extractShapeForms(task);

  if (shapeForms.length === 0) {
    return null;
  }

  if (
    observedCalls.length === 0 &&
    testSymbols.length === 0 &&
    targetSymbols.length === 0
  ) {
    return null;
  }
  if (siblingSymbols.length === 0 && testSymbols.length === 0) {
    return null;
  }

  const evidenceSearchTerms = dedupeStrings([
    ...siblingSymbols,
    ...testSymbols,
    ...apiSymbols,
  ]);

  return {
    trigger,
    observedCalls,
    apiSymbols,
    siblingSymbols,
    testHints,
    testSymbols,
    targetFiles,
    targetSymbols,
    shapeForms,
    evidenceSearchTerms,
  };
}

export function formatEvidenceShapeMatrixForPrompt(
  matrix: EvidenceShapeMatrix,
): string {
  return [
    `Trigger: ${matrix.trigger}`,
    `Observed failing forms: ${formatList(matrix.observedCalls)}`,
    `Shape obligations: ${formatList(matrix.shapeForms)}`,
    `Fail-to-pass tests: ${formatList(matrix.testHints)}`,
    `Sibling API/search terms: ${formatList(matrix.evidenceSearchTerms)}`,
    `Likely local edit symbols from traceback: ${formatList(matrix.targetSymbols)}`,
    "Before the first implementation write, inspect at least one fail-to-pass test name or sibling API/search term above, then make the smallest local edit inside the traceback target symbol.",
  ].join("\n");
}

export function evaluateEvidenceShapeMatrixToolGate(params: {
  matrix: EvidenceShapeMatrix | null;
  step: ToolCallStep;
  events: readonly SessionEvent[];
  hasContentDiff: boolean;
  hasShapeMatrixEvidenceReadBeforeDiff: boolean;
}): EvidenceShapeMatrixGateViolation | null {
  const pythonSafetyRecoveryViolation = evaluatePythonEditSafetyRecoveryToolGate(
    {
      matrix: params.matrix,
      step: params.step,
      events: params.events,
    },
  );
  if (pythonSafetyRecoveryViolation) {
    return pythonSafetyRecoveryViolation;
  }

  if (!params.matrix) {
    return null;
  }

  const localSiblingSymbolsBeforeDiff = collectLocalShapeSiblingSymbolsFromReadEvents({
    events: params.events,
    matrix: params.matrix,
  });
  const hasLocalShapeSiblingEvidenceBeforeDiff = hasLocalShapeSiblingContrast(
    localSiblingSymbolsBeforeDiff,
  );

  if (
    !params.hasContentDiff &&
    params.step.tool === "replace_range" &&
    (params.hasShapeMatrixEvidenceReadBeforeDiff ||
      hasLocalShapeSiblingEvidenceBeforeDiff)
  ) {
    const preDiffTargetViolation = evaluatePreDiffReplaceRangeTargetSymbolGate({
      matrix: params.matrix,
      events: params.events,
      step: params.step,
      localSiblingSymbols: localSiblingSymbolsBeforeDiff,
    });
    if (preDiffTargetViolation) {
      return preDiffTargetViolation;
    }
  }

  if (params.hasContentDiff) {
    const siblingRetryViolation = evaluateMissingLocalSiblingReplaceRangeGate({
      matrix: params.matrix,
      events: params.events,
      step: params.step,
      blockedCommand: typeof params.step.args.command === "string"
        ? params.step.args.command.trim() || null
        : null,
    });
    if (siblingRetryViolation) {
      return siblingRetryViolation;
    }
  }

  if (params.hasContentDiff && isVerificationToolStep(params.step)) {
    return evaluateEvidenceShapeMatrixCompletenessGate({
      matrix: params.matrix,
      events: params.events,
      blockedTool: params.step.tool,
      blockedCommand: typeof params.step.args.command === "string"
        ? params.step.args.command.trim() || null
        : null,
      action: "verification_before_multi_local_edit_complete",
    });
  }

  if (
    params.hasContentDiff &&
    isShapeMatrixReadOnlyExplorationStep(params.step)
  ) {
    return evaluateEvidenceShapeMatrixCompletenessGate({
      matrix: params.matrix,
      events: params.events,
      blockedTool: params.step.tool,
      blockedCommand: typeof params.step.args.command === "string"
        ? params.step.args.command.trim() || null
        : null,
      action: "read_only_before_multi_local_edit_complete",
    });
  }

  if (
    !params.hasContentDiff &&
    hasLocalShapeSiblingEvidenceBeforeDiff &&
    !params.hasShapeMatrixEvidenceReadBeforeDiff &&
    isShapeMatrixEvidenceReadStep({ step: params.step, matrix: params.matrix })
  ) {
    return null;
  }

  if (
    !params.hasContentDiff &&
    (params.hasShapeMatrixEvidenceReadBeforeDiff ||
      hasLocalShapeSiblingEvidenceBeforeDiff) &&
    isShapeMatrixReadOnlyExplorationStep(params.step) &&
    !isTargetedRecoveryReadAfterShapeMatrixEditFailure({
      events: params.events,
      step: params.step,
    }) &&
    countReadOnlyToolCallsAfterShapeMatrixTransitionEvidence({
      events: params.events,
      matrix: params.matrix,
    }) >= SHAPE_MATRIX_READ_ONLY_TOOL_CALL_LIMIT_AFTER_EVIDENCE
  ) {
    const command = typeof params.step.args.command === "string"
      ? params.step.args.command.trim()
      : "";
    const editGuidance = hasLatestShapeMatrixEarlyReturnSafetyFailure(
        params.events,
      )
      ? "The previous edit was rejected because it added an early return before existing post-processing. Next response must be exactly one tool JSON object using replace_range around the existing output = func(...) or result = func(...) assignment, preserving later normalization and return lines; do not use grep, read_file, shell, apply_patch, or prose before that edit."
      : "Next response must be exactly one tool JSON object using replace_range on the already-read local line range inside the traceback target symbol; do not use grep, read_file, shell, apply_patch, or prose before that edit.";
    return {
      kind: "evidence_shape_matrix_gate",
      action: "read_only_loop_after_shape_matrix_evidence",
      blockedTool: params.step.tool,
      blockedCommand: command || null,
      observedCalls: params.matrix.observedCalls,
      siblingSymbols: params.matrix.siblingSymbols,
      testSymbols: params.matrix.testSymbols,
      targetSymbols: params.matrix.targetSymbols,
      shapeForms: params.matrix.shapeForms,
      localSiblingSymbols: localSiblingSymbolsBeforeDiff,
      message:
        "Evidence shape matrix already has sibling/test or local sibling shape evidence. " +
        "Stop repeating read-only inspection or temporary view-file reads. " +
        editGuidance,
    };
  }

  if (
    params.hasContentDiff ||
    params.hasShapeMatrixEvidenceReadBeforeDiff ||
    hasLocalShapeSiblingEvidenceBeforeDiff ||
    !isPotentialWriteToolStep(params.step)
  ) {
    return null;
  }

  const command = typeof params.step.args.command === "string"
    ? params.step.args.command.trim()
    : "";
  const searchTerms = params.matrix.evidenceSearchTerms.slice(0, 6);
  return {
    kind: "evidence_shape_matrix_gate",
    action: "write_before_shape_matrix_evidence",
    blockedTool: params.step.tool,
    blockedCommand: command || null,
    observedCalls: params.matrix.observedCalls,
    siblingSymbols: params.matrix.siblingSymbols,
    testSymbols: params.matrix.testSymbols,
    targetSymbols: params.matrix.targetSymbols,
    shapeForms: params.matrix.shapeForms,
    message:
      "Evidence shape matrix requires one sibling/test evidence read before the first implementation write. " +
      `Search or read one of: ${searchTerms.join(", ") || "(none)"}. ` +
      "Then apply the smallest local edit inside the traceback target symbol.",
  };
}

export function evaluateEvidenceShapeMatrixFinalGate(params: {
  matrix: EvidenceShapeMatrix | null;
  events: readonly SessionEvent[];
  hasContentDiff: boolean;
}): EvidenceShapeMatrixGateViolation | null {
  const pythonSafetyRecovery = normalizePythonEditSafetyRecoveryTarget({
    recovery: findActivePythonEditSafetyRecovery(params.events),
    matrix: params.matrix,
    events: params.events,
  });
  if (pythonSafetyRecovery) {
    const hasExactSymbolRead =
      hasSuccessfulExactPythonEditSafetyRecoveryReadAfterEventIndex({
        events: params.events,
        startIndex: pythonSafetyRecovery.index,
        recovery: pythonSafetyRecovery,
      });
    const assignmentTargets = collectPythonEditSafetyAssignmentTargets({
      events: params.events,
      recovery: pythonSafetyRecovery,
      matrix: params.matrix,
    });
    return buildPythonEditSafetyRecoveryViolation({
      matrix: params.matrix,
      recovery: pythonSafetyRecovery,
      assignmentTargets,
      blockedTool: null,
      blockedCommand: null,
      message: hasExactSymbolRead
        ? buildPythonEditSafetyPostRecoveryReadMessage({
          recovery: pythonSafetyRecovery,
          assignmentTargets,
          blockedTool: "final",
        })
        : buildPythonEditSafetyRecoveryMessage({
          recovery: pythonSafetyRecovery,
          assignmentTargets,
          reason:
            "Do not finalize after a Python edit-safety rejection before an auditable minimal same-file replace_range succeeds.",
        }),
    });
  }

  const matrix = params.matrix;
  if (!matrix || !params.hasContentDiff || !hasContrastingShapeForms(matrix)) {
    return null;
  }

  return evaluateEvidenceShapeMatrixCompletenessGate({
    matrix,
    events: params.events,
    blockedTool: null,
    blockedCommand: null,
    action: "final_before_multi_local_edit_complete",
  });
}

function evaluateEvidenceShapeMatrixCompletenessGate(params: {
  matrix: EvidenceShapeMatrix;
  events: readonly SessionEvent[];
  blockedTool: string | null;
  blockedCommand: string | null;
  action:
    | "read_only_before_multi_local_edit_complete"
    | "verification_before_multi_local_edit_complete"
    | "final_before_multi_local_edit_complete";
}): EvidenceShapeMatrixGateViolation | null {
  if (!hasContrastingShapeForms(params.matrix)) {
      return null;
  }

  const completeness = buildLocalSiblingCompletenessState({
    events: params.events,
    matrix: params.matrix,
  });
  if (!completeness) {
    return null;
  }

  return buildMissingLocalSiblingReplaceRangeViolation({
    matrix: params.matrix,
    action: params.action,
    blockedTool: params.blockedTool,
    blockedCommand: params.blockedCommand,
    completeness,
  });
}

function evaluateMissingLocalSiblingReplaceRangeGate(params: {
  matrix: EvidenceShapeMatrix;
  events: readonly SessionEvent[];
  step: ToolCallStep;
  blockedCommand: string | null;
}): EvidenceShapeMatrixGateViolation | null {
  const completeness = buildLocalSiblingCompletenessState({
    events: params.events,
    matrix: params.matrix,
  });
  if (!completeness) {
    return null;
  }

  if (
    params.step.tool === "replace_range" &&
    replaceRangeTargetsMissingLocalSibling({
      step: params.step,
      completeness,
    })
  ) {
    return null;
  }

  return buildMissingLocalSiblingReplaceRangeViolation({
    matrix: params.matrix,
    action: "missing_local_sibling_replace_range_retry",
    blockedTool: params.step.tool,
    blockedCommand: params.blockedCommand,
    completeness,
  });
}

function evaluatePreDiffReplaceRangeTargetSymbolGate(params: {
  matrix: EvidenceShapeMatrix;
  events: readonly SessionEvent[];
  step: ToolCallStep;
  localSiblingSymbols: readonly string[];
}): EvidenceShapeMatrixGateViolation | null {
  const targetState = buildPreDiffReplaceRangeTargetState({
    matrix: params.matrix,
    events: params.events,
    localSiblingSymbols: params.localSiblingSymbols,
  });
  if (!targetState) {
    return null;
  }

  const splitReplaceRangeTargets = collectMultiSymbolReplaceRangeSplitTargets({
    step: params.step,
    definitions: targetState.definitions,
    localSiblingSymbols: params.localSiblingSymbols,
  });
  if (splitReplaceRangeTargets.length >= 2) {
    return {
      kind: "evidence_shape_matrix_gate",
      action: "pre_diff_replace_range_outside_target_symbol",
      blockedTool: params.step.tool,
      blockedCommand: null,
      observedCalls: params.matrix.observedCalls,
      siblingSymbols: params.matrix.siblingSymbols,
      testSymbols: params.matrix.testSymbols,
      targetSymbols: params.matrix.targetSymbols,
      shapeForms: params.matrix.shapeForms,
      localSiblingSymbols: params.localSiblingSymbols,
      splitReplaceRangeTargets,
      message: buildPreDiffReplaceRangeTargetMessage({
        step: params.step,
        targetState,
        splitReplaceRangeTargets,
      }),
    };
  }

  if (
    replaceRangeTargetsPythonDefinition({
      step: params.step,
      definitions: targetState.definitions,
    })
  ) {
    return null;
  }

  return {
    kind: "evidence_shape_matrix_gate",
    action: "pre_diff_replace_range_outside_target_symbol",
    blockedTool: params.step.tool,
    blockedCommand: null,
    observedCalls: params.matrix.observedCalls,
    siblingSymbols: params.matrix.siblingSymbols,
    testSymbols: params.matrix.testSymbols,
    targetSymbols: params.matrix.targetSymbols,
    shapeForms: params.matrix.shapeForms,
    localSiblingSymbols: params.localSiblingSymbols,
    message: buildPreDiffReplaceRangeTargetMessage({
      step: params.step,
      targetState,
      splitReplaceRangeTargets,
    }),
  };
}

type LocalSiblingCompletenessState = {
  localSiblingSymbols: readonly string[];
  changedLocalSiblingSymbols: readonly string[];
  missingLocalSiblingSymbols: readonly string[];
  definitions: readonly LocalShapeSiblingDefinition[];
  candidatePaths: readonly string[];
};

type LocalShapeSiblingDefinition = {
  path: string | null;
  symbol: string;
  startLine: number;
  endLine: number;
  source?: "symbol_header" | "parsed_header";
};

type PreDiffReplaceRangeTargetState = {
  targetSymbols: readonly string[];
  definitions: readonly LocalShapeSiblingDefinition[];
};

function buildLocalSiblingCompletenessState(params: {
  matrix: EvidenceShapeMatrix;
  events: readonly SessionEvent[];
}): LocalSiblingCompletenessState | null {
  if (!hasContrastingShapeForms(params.matrix)) {
    return null;
  }

  const localSiblingSymbols = collectLocalShapeSiblingSymbolsFromReadEvents({
    events: params.events,
    matrix: params.matrix,
  });
  if (localSiblingSymbols.length < 2) {
    return null;
  }

  const changedLocalSiblingSymbols = collectChangedLocalSiblingSymbolsFromEvents({
    events: params.events,
    localSiblingSymbols,
  });
  if (changedLocalSiblingSymbols.length === 0) {
    return null;
  }

  const changedSet = new Set(changedLocalSiblingSymbols);
  const missingLocalSiblingSymbols = localSiblingSymbols.filter(
    (symbol) => !changedSet.has(symbol),
  );
  if (missingLocalSiblingSymbols.length === 0) {
    return null;
  }

  return {
    localSiblingSymbols,
    changedLocalSiblingSymbols,
    missingLocalSiblingSymbols,
    definitions: collectLocalShapeSiblingDefinitionsFromReadEvents({
      events: params.events,
      localSiblingSymbols,
    }),
    candidatePaths: collectLocalSiblingCandidatePaths(params.events),
  };
}

function buildMissingLocalSiblingReplaceRangeViolation(params: {
  matrix: EvidenceShapeMatrix;
  action:
    | "read_only_before_multi_local_edit_complete"
    | "verification_before_multi_local_edit_complete"
    | "final_before_multi_local_edit_complete"
    | "missing_local_sibling_replace_range_retry";
  blockedTool: string | null;
  blockedCommand: string | null;
  completeness: LocalSiblingCompletenessState;
}): EvidenceShapeMatrixGateViolation {
  return {
    kind: "evidence_shape_matrix_gate",
    action: params.action,
    blockedTool: params.blockedTool,
    blockedCommand: params.blockedCommand,
    observedCalls: params.matrix.observedCalls,
    siblingSymbols: params.matrix.siblingSymbols,
    testSymbols: params.matrix.testSymbols,
    targetSymbols: params.matrix.targetSymbols,
    shapeForms: params.matrix.shapeForms,
    localSiblingSymbols: params.completeness.localSiblingSymbols,
    changedLocalSiblingSymbols: params.completeness.changedLocalSiblingSymbols,
    missingLocalSiblingSymbols: params.completeness.missingLocalSiblingSymbols,
    message: buildMissingLocalSiblingReplaceRangeMessage(params.completeness),
  };
}

function buildMissingLocalSiblingReplaceRangeMessage(
  completeness: LocalSiblingCompletenessState,
): string {
  const targetPathText = completeness.candidatePaths.length > 0
    ? ` in ${completeness.candidatePaths.join(", ")}`
    : "";
  const missingDefinitions = completeness.definitions.filter((definition) =>
    completeness.missingLocalSiblingSymbols.includes(definition.symbol)
  );
  const rangeHints = missingDefinitions.length > 0
    ? ` Known missing sibling range(s): ${
      missingDefinitions
        .map((definition) =>
          `${definition.symbol} ${definition.startLine}-${definition.endLine}`
        )
        .join(", ")
    }.`
    : "";
  return (
    "STOP. Local shape sibling diff incomplete. " +
    `Changed: ${completeness.changedLocalSiblingSymbols.join(", ")}. ` +
    `Missing: ${completeness.missingLocalSiblingSymbols.join(", ")}. ` +
    `NEXT TOOL MUST BE replace_range targeting the missing local sibling ${completeness.missingLocalSiblingSymbols.join(", ")}${targetPathText}. ` +
    "Use the already-read sibling body; do not call read_file, grep, shell, repo tools, list_files, verification, apply_patch, write_file, or final before this edit." +
    rangeHints
  );
}

function replaceRangeTargetsMissingLocalSibling(params: {
  step: ToolCallStep;
  completeness: LocalSiblingCompletenessState;
}): boolean {
  const retryPath = typeof params.step.args.path === "string"
    ? params.step.args.path
    : "";
  const retryStartLine = coerceLineNumber(params.step.args.startLine);
  const retryEndLine = coerceLineNumber(params.step.args.endLine);
  if (!retryPath || retryStartLine === null || retryEndLine === null) {
    return false;
  }

  const missingDefinitions = params.completeness.definitions.filter(
    (definition) =>
      params.completeness.missingLocalSiblingSymbols.includes(definition.symbol),
  );
  if (missingDefinitions.length > 0) {
    return missingDefinitions.some((definition) =>
      (definition.path === null || pathsMatch(retryPath, definition.path)) &&
      retryStartLine >= definition.startLine &&
      retryEndLine <= definition.endLine
    );
  }

  return params.completeness.candidatePaths.some((path) =>
    pathsMatch(retryPath, path)
  );
}

function buildPreDiffReplaceRangeTargetState(params: {
  matrix: EvidenceShapeMatrix;
  events: readonly SessionEvent[];
  localSiblingSymbols: readonly string[];
}): PreDiffReplaceRangeTargetState | null {
  const targetSymbols = dedupeStrings([
    ...params.matrix.targetSymbols,
    ...params.localSiblingSymbols,
  ]);
  if (targetSymbols.length === 0) {
    return null;
  }

  const definitions = collectPythonSymbolDefinitionsFromReadEvents({
    events: params.events,
    symbols: targetSymbols,
  });
  if (definitions.length === 0) {
    return null;
  }

  return {
    targetSymbols,
    definitions,
  };
}

function replaceRangeTargetsPythonDefinition(params: {
  step: ToolCallStep;
  definitions: readonly LocalShapeSiblingDefinition[];
}): boolean {
  const retryPath = typeof params.step.args.path === "string"
    ? params.step.args.path
    : "";
  const retryStartLine = coerceLineNumber(params.step.args.startLine);
  const retryEndLine = coerceLineNumber(params.step.args.endLine);
  if (!retryPath || retryStartLine === null || retryEndLine === null) {
    return false;
  }

  return params.definitions.some((definition) =>
    (definition.path === null || pathsMatch(retryPath, definition.path)) &&
    retryStartLine >= definition.startLine &&
    retryEndLine <= definition.endLine
  );
}

function collectMultiSymbolReplaceRangeSplitTargets(params: {
  step: ToolCallStep;
  definitions: readonly LocalShapeSiblingDefinition[];
  localSiblingSymbols: readonly string[];
}): readonly EvidenceShapeMatrixSplitReplaceRangeTarget[] {
  if (params.step.tool !== "replace_range") {
    return [];
  }

  const retryPath = typeof params.step.args.path === "string"
    ? params.step.args.path
    : "";
  const retryStartLine = coerceLineNumber(params.step.args.startLine);
  const retryEndLine = coerceLineNumber(params.step.args.endLine);
  const replacementContent = typeof params.step.args.content === "string"
    ? params.step.args.content
    : "";
  if (!retryPath || retryStartLine === null || retryEndLine === null) {
    return [];
  }

  const localSiblingSet = new Set(params.localSiblingSymbols);
  const spannedDefinitions = params.definitions
    .filter((definition) =>
      localSiblingSet.has(definition.symbol) &&
      (definition.path === null || pathsMatch(retryPath, definition.path)) &&
      retryStartLine <= definition.endLine &&
      retryEndLine >= definition.startLine
    )
    .sort((left, right) => left.startLine - right.startLine);
  if (spannedDefinitions.length < 2) {
    return [];
  }

  if (
    !spannedDefinitions.every((definition, index) =>
      index === 0 && definition.startLine < retryStartLine
        ? true
        : replacementContentContainsPythonFunctionHeader(
          replacementContent,
          definition.symbol,
        )
    )
  ) {
    return [];
  }

  return spannedDefinitions.map((definition) => ({
    path: definition.path,
    symbol: definition.symbol,
    startLine: definition.startLine,
    endLine: definition.endLine,
  }));
}

function replacementContentContainsPythonFunctionHeader(
  content: string,
  symbol: string,
): boolean {
  return new RegExp(
    `(?:^|\\n)\\s*(?:async\\s+)?def\\s+${escapeRegExp(symbol)}\\s*\\(`,
  ).test(content);
}

function buildPreDiffReplaceRangeTargetMessage(params: {
  step: ToolCallStep;
  targetState: PreDiffReplaceRangeTargetState;
  splitReplaceRangeTargets?: readonly EvidenceShapeMatrixSplitReplaceRangeTarget[];
}): string {
  const retryPath = typeof params.step.args.path === "string"
    ? params.step.args.path
    : "(unknown path)";
  const retryStartLine = coerceLineNumber(params.step.args.startLine);
  const retryEndLine = coerceLineNumber(params.step.args.endLine);
  const blockedRange = retryStartLine !== null && retryEndLine !== null
    ? `${retryPath} ${retryStartLine}-${retryEndLine}`
    : retryPath;
  const allowedRanges = params.targetState.definitions
    .map((definition) =>
      `${definition.symbol} ${definition.startLine}-${definition.endLine}${
        definition.path ? ` in ${definition.path}` : ""
      }`
    )
    .join(", ");
  const splitTargets = params.splitReplaceRangeTargets ?? [];
  const splitGuidance = splitTargets.length >= 2
    ? ` The blocked range spans multiple already-read local sibling symbols (${splitTargets.map((target) => target.symbol).join(", ")}). AutoCode will normalize this into separate body-local replace_range edits when the replacement content can be split safely; otherwise the next model action must use one replace_range per sibling target.`
    : "";
  return (
    "STOP. Pre-diff replace_range is outside the already-read traceback/local target symbol body. " +
    `Blocked range: ${blockedRange}. ` +
    `Allowed target range(s): ${allowedRanges}. ` +
    splitGuidance +
    "Do not use a SUGGESTED_REPLACE_RANGE_CANDIDATE from a neighboring function. " +
    "NEXT TOOL MUST BE replace_range inside one of the allowed target ranges; do not call read_file, grep, shell, repo tools, verification, apply_patch, or final before that edit."
  );
}

export function hasShapeMatrixEvidenceReadBeforeDiff(params: {
  events: readonly SessionEvent[];
  matrix: EvidenceShapeMatrix | null;
}): boolean {
  const matrix = params.matrix;
  if (!matrix) {
    return false;
  }

  return params.events.some((event) => {
    if (event.role !== "tool" || event.toolResultOk === false || !event.toolCall) {
      return false;
    }

    return doesToolCallSatisfyShapeMatrixEvidenceRead(
      event.toolCall,
      matrix,
    );
  });
}

export function isShapeMatrixEvidenceReadStep(params: {
  step: ToolCallStep;
  matrix: EvidenceShapeMatrix | null;
}): boolean {
  if (!params.matrix) {
    return false;
  }

  return doesToolCallSatisfyShapeMatrixEvidenceRead(
    {
      toolName: params.step.tool,
      args: params.step.args,
    },
    params.matrix,
  );
}

export function extractTracebackPythonSymbolsForPath(
  task: string,
  path: string,
): readonly string[] {
  const normalizedPath = normalizePathForMatching(path);
  if (!normalizedPath) {
    return [];
  }

  const symbols: string[] = [];
  for (const frame of extractTracebackFrames(task)) {
    if (!pathsMatch(frame.path, normalizedPath)) {
      continue;
    }
    symbols.push(frame.symbol);
  }

  return dedupeStrings(symbols);
}

function doesToolCallSatisfyShapeMatrixEvidenceRead(
  toolCall: SessionToolCall,
  matrix: EvidenceShapeMatrix,
): boolean {
  if (!EVIDENCE_READ_TOOL_NAMES.has(toolCall.toolName)) {
    return false;
  }

  const haystack = stringifyToolCallArgs(toolCall.args).toLowerCase();
  if (!haystack) {
    return false;
  }

  return matrix.evidenceSearchTerms.some((term) =>
    term.length > 0 && haystack.includes(term.toLowerCase())
  );
}

function countReadOnlyToolCallsAfterShapeMatrixTransitionEvidence(params: {
  events: readonly SessionEvent[];
  matrix: EvidenceShapeMatrix;
}): number {
  let observedEvidenceRead = false;
  let count = 0;

  for (const event of params.events) {
    if (event.role !== "tool" || event.toolResultOk === false || !event.toolCall) {
      continue;
    }

    if (!observedEvidenceRead) {
      observedEvidenceRead = isShapeMatrixTransitionEvidenceEvent({
        event,
        matrix: params.matrix,
      });
      continue;
    }

    if (isShapeMatrixReadOnlyExplorationToolCall(event.toolCall)) {
      count += 1;
      continue;
    }

    count = 0;
  }

  return count;
}

function isShapeMatrixTransitionEvidenceEvent(params: {
  event: SessionEvent;
  matrix: EvidenceShapeMatrix;
}): boolean {
  const toolCall = params.event.toolCall;
  if (!toolCall) {
    return false;
  }

  return doesToolCallSatisfyShapeMatrixEvidenceRead(toolCall, params.matrix) ||
    hasLocalShapeSiblingContrast(
      collectLocalShapeSiblingSymbolsFromReadEvent(params.event),
    );
}

function isShapeMatrixReadOnlyExplorationStep(step: ToolCallStep): boolean {
  return isShapeMatrixReadOnlyExplorationToolCall({
    toolName: step.tool,
    args: step.args,
  });
}

function isTargetedRecoveryReadAfterShapeMatrixEditFailure(params: {
  events: readonly SessionEvent[];
  step: ToolCallStep;
}): boolean {
  if (params.step.tool !== "read_file") {
    return false;
  }

  const readPath = typeof params.step.args.path === "string"
    ? params.step.args.path
    : "";
  if (!readPath || !isFocusedReadFileStep(params.step)) {
    return false;
  }

  const failedEdit = findLatestRecoverableEditFailure(params.events);
  if (!failedEdit || !pathsMatch(readPath, failedEdit.path)) {
    return false;
  }

  return !hasSuccessfulReadFileForPathAfterEventIndex({
    events: params.events,
    startIndex: failedEdit.index,
    path: failedEdit.path,
  });
}

type PythonEditSafetyRecoveryTarget = {
  index: number;
  path: string;
  reason: string | null;
  functionName: string | null;
  fallbackFunctionNames: readonly string[];
  names: readonly string[];
  startLine: number;
  endLine: number;
  protectedLines: readonly number[];
};

function evaluatePythonEditSafetyRecoveryToolGate(params: {
  matrix: EvidenceShapeMatrix | null;
  step: ToolCallStep;
  events: readonly SessionEvent[];
}): EvidenceShapeMatrixGateViolation | null {
  const recovery = normalizePythonEditSafetyRecoveryTarget({
    recovery: findActivePythonEditSafetyRecovery(params.events),
    matrix: params.matrix,
    events: params.events,
  });
  if (!recovery) {
    return null;
  }

  const hasExactSymbolRead =
    hasSuccessfulExactPythonEditSafetyRecoveryReadAfterEventIndex({
      events: params.events,
      startIndex: recovery.index,
      recovery,
    });
  if (
    !hasExactSymbolRead &&
    isExactPythonEditSafetyRecoveryReadStep(params.step, recovery)
  ) {
    return null;
  }
  if (
    !hasExactSymbolRead &&
    !recovery.functionName &&
    isPythonEditSafetyRecoveryDiscoveryReadStep({
      events: params.events,
      step: params.step,
      recovery,
    })
  ) {
    return null;
  }

  const blockedCommand = typeof params.step.args.command === "string"
    ? params.step.args.command.trim() || null
    : null;
  const assignmentTargets = collectPythonEditSafetyAssignmentTargets({
    events: params.events,
    recovery,
    matrix: params.matrix,
  });

  if (!hasExactSymbolRead) {
    return buildPythonEditSafetyRecoveryViolation({
      matrix: params.matrix,
      recovery,
      assignmentTargets,
      blockedTool: params.step.tool,
      blockedCommand,
      message: buildPythonEditSafetyRecoveryMessage({
        recovery,
        assignmentTargets,
        reason:
          "Reread the exact same-file Python symbol body once before any more exploration, verification, final summary, or edit retry.",
      }),
    });
  }

  if (params.step.tool !== "replace_range") {
    return buildPythonEditSafetyRecoveryViolation({
      matrix: params.matrix,
      recovery,
      assignmentTargets,
      blockedTool: params.step.tool,
      blockedCommand,
      message: buildPythonEditSafetyPostRecoveryReadMessage({
        recovery,
        assignmentTargets,
        blockedTool: params.step.tool,
      }),
    });
  }

  const retryPath = typeof params.step.args.path === "string"
    ? params.step.args.path
    : "";
  if (!retryPath || !pathsMatch(retryPath, recovery.path)) {
    return buildPythonEditSafetyRecoveryViolation({
      matrix: params.matrix,
      recovery,
      assignmentTargets,
      blockedTool: params.step.tool,
      blockedCommand,
      message: buildPythonEditSafetyInvalidRetryMessage({
        recovery,
        assignmentTargets,
        reason:
          `The retry edit must target the same file (${recovery.path}) that produced the Python edit-safety violation.`,
      }),
    });
  }

  const retryStartLine = coerceLineNumber(params.step.args.startLine);
  const retryEndLine = coerceLineNumber(params.step.args.endLine);
  if (retryStartLine === null || retryEndLine === null) {
    return buildPythonEditSafetyRecoveryViolation({
      matrix: params.matrix,
      recovery,
      assignmentTargets,
      blockedTool: params.step.tool,
      blockedCommand,
      message: buildPythonEditSafetyInvalidRetryMessage({
        recovery,
        assignmentTargets,
        reason:
          "The retry edit must use explicit replace_range startLine and endLine values.",
      }),
    });
  }

  const assignmentTargetValidation = validatePythonEditSafetyAssignmentTargetRetry({
    recovery,
    assignmentTargets,
    retryPath,
    retryStartLine,
    retryEndLine,
  });
  if (assignmentTargetValidation.applies) {
    if (!assignmentTargetValidation.ok) {
      return buildPythonEditSafetyRecoveryViolation({
        matrix: params.matrix,
        recovery,
        assignmentTargets,
        blockedTool: params.step.tool,
        blockedCommand,
        message: buildPythonEditSafetyInvalidRetryMessage({
          recovery,
          assignmentTargets,
          reason: assignmentTargetValidation.message,
        }),
      });
    }

    return null;
  }

  const retryBodyValidation = validatePythonEditSafetyRetryInsideRecoveryRead({
    events: params.events,
    recovery,
    retryPath,
    retryStartLine,
    retryEndLine,
  });
  if (!retryBodyValidation.ok) {
    return buildPythonEditSafetyRecoveryViolation({
      matrix: params.matrix,
      recovery,
      assignmentTargets,
      blockedTool: params.step.tool,
      blockedCommand,
      message: buildPythonEditSafetyInvalidRetryMessage({
        recovery,
        assignmentTargets,
        reason: retryBodyValidation.message,
      }),
    });
  }

  const retryRangeValidation = validatePythonEditSafetyRetryRange({
    failedStartLine: recovery.startLine,
    failedEndLine: recovery.endLine,
    retryStartLine,
    retryEndLine,
  });
  if (!retryRangeValidation.ok) {
    return buildPythonEditSafetyRecoveryViolation({
      matrix: params.matrix,
      recovery,
      assignmentTargets,
      blockedTool: params.step.tool,
      blockedCommand,
      message: buildPythonEditSafetyInvalidRetryMessage({
        recovery,
        assignmentTargets,
        reason: retryRangeValidation.message,
      }),
    });
  }

  const definitionHeaderLine =
    collectPythonEditSafetyRecoveryReadDefinitionHeaderLinesAfterEventIndex({
      events: params.events,
      startIndex: recovery.index,
      recovery,
    }).find((line) => line >= retryStartLine && line <= retryEndLine);
  if (definitionHeaderLine !== undefined) {
    return buildPythonEditSafetyRecoveryViolation({
      matrix: params.matrix,
      recovery,
      assignmentTargets,
      blockedTool: params.step.tool,
      blockedCommand,
      message: buildPythonEditSafetyInvalidRetryMessage({
        recovery,
        assignmentTargets,
        reason:
          `The retry range ${retryStartLine}-${retryEndLine} touches definition/header line ${definitionHeaderLine} from the recovery symbol read. Keep the edit body-local and below any def/class header.`,
      }),
    });
  }

  const protectedLine = recovery.protectedLines.find((line) =>
    line >= retryStartLine && line <= retryEndLine
  );
  if (protectedLine !== undefined) {
    return buildPythonEditSafetyRecoveryViolation({
      matrix: params.matrix,
      recovery,
      assignmentTargets,
      blockedTool: params.step.tool,
      blockedCommand,
      message: buildPythonEditSafetyInvalidRetryMessage({
        recovery,
        assignmentTargets,
        reason:
          `The retry range ${retryStartLine}-${retryEndLine} still touches protected line ${protectedLine} from the safety diagnostic. Edit a smaller downstream branch or return path that preserves the reported header or neighboring definition line.`,
      }),
    });
  }

  return null;
}

function findActivePythonEditSafetyRecovery(
  events: readonly SessionEvent[],
): PythonEditSafetyRecoveryTarget | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (
      event?.role !== "tool" ||
      event.toolResultOk !== false ||
      !event.toolCall ||
      !isEditToolName(event.toolCall.toolName)
    ) {
      continue;
    }

    const recovery = extractPythonEditSafetyRecoveryTarget(event, index);
    if (!recovery) {
      continue;
    }

    if (
      hasSuccessfulContentEditForPathAfterEventIndex({
        events,
        startIndex: index,
        path: recovery.path,
      })
    ) {
      return null;
    }

    return recovery;
  }

  return null;
}

function normalizePythonEditSafetyRecoveryTarget(params: {
  recovery: PythonEditSafetyRecoveryTarget | null;
  matrix: EvidenceShapeMatrix | null;
  events: readonly SessionEvent[];
}): PythonEditSafetyRecoveryTarget | null {
  if (!params.recovery) {
    return params.recovery;
  }

  if (params.recovery.functionName) {
    return params.recovery;
  }

  const inferredFunctionNames = inferPythonEditSafetyRecoveryFunctionNamesFromReadEvents({
    events: params.events,
    recovery: params.recovery,
  });
  const fallbackFunctionName = inferredFunctionNames[0];
  return fallbackFunctionName
    ? {
      ...params.recovery,
      functionName: fallbackFunctionName,
      fallbackFunctionNames: dedupeStrings([
        ...params.recovery.fallbackFunctionNames,
        ...inferredFunctionNames,
      ]),
    }
    : params.recovery;
}

function inferPythonEditSafetyRecoveryFunctionNamesFromReadEvents(params: {
  events: readonly SessionEvent[];
  recovery: PythonEditSafetyRecoveryTarget;
}): readonly string[] {
  const definitions = params.events.flatMap((event) =>
    collectPythonDefinitionRangesFromReadEvent({
      event,
      path: params.recovery.path,
    })
  );
  if (definitions.length === 0) {
    return [];
  }

  const containingDefinitions = definitions
    .filter((definition) =>
      definition.startLine <= params.recovery.startLine &&
      definition.endLine >= params.recovery.endLine
    )
    .sort(comparePythonDefinitionSpecificity);
  if (containingDefinitions.length > 0) {
    return dedupeStrings(containingDefinitions.map((definition) => definition.symbol));
  }

  return [];
}

function comparePythonDefinitionSpecificity(
  left: LocalShapeSiblingDefinition,
  right: LocalShapeSiblingDefinition,
): number {
  const leftSourcePriority = getPythonDefinitionSourcePriority(left);
  const rightSourcePriority = getPythonDefinitionSourcePriority(right);
  if (leftSourcePriority !== rightSourcePriority) {
    return rightSourcePriority - leftSourcePriority;
  }
  const leftSpan = left.endLine - left.startLine;
  const rightSpan = right.endLine - right.startLine;
  if (leftSpan !== rightSpan) {
    return leftSpan - rightSpan;
  }
  const leftQualification = left.symbol.split(".").length;
  const rightQualification = right.symbol.split(".").length;
  if (leftQualification !== rightQualification) {
    return rightQualification - leftQualification;
  }
  return right.startLine - left.startLine;
}

function getPythonDefinitionSourcePriority(
  definition: LocalShapeSiblingDefinition,
): number {
  return definition.source === "symbol_header" ? 1 : 0;
}

function collectPythonDefinitionRangesFromReadEvent(params: {
  event: SessionEvent;
  path: string;
}): readonly LocalShapeSiblingDefinition[] {
  const event = params.event;
  if (
    event.role !== "tool" ||
    event.toolResultOk === false ||
    event.toolCall?.toolName !== "read_file"
  ) {
    return [];
  }

  const readPath = extractReadFileContentPath(event.content) ??
    (typeof event.toolCall.args.path === "string" ? event.toolCall.args.path : null);
  if (readPath && !pathsMatch(readPath, params.path)) {
    return [];
  }

  const numberedLines = extractNumberedPythonToolLines(event.content);
  const symbolHeaderDefinition = extractReadFileSymbolHeaderDefinition({
    content: event.content,
    path: readPath,
  });
  if (numberedLines.length === 0) {
    return symbolHeaderDefinition ? [symbolHeaderDefinition] : [];
  }

  const headerDefinitions = collectPythonHeaderDefinitionsFromNumberedLines({
    numberedLines,
    readPath,
  });
  return symbolHeaderDefinition
    ? [symbolHeaderDefinition, ...headerDefinitions]
    : headerDefinitions;
}

function extractReadFileSymbolHeaderDefinition(params: {
  content: string;
  path: string | null;
}): LocalShapeSiblingDefinition | null {
  const match = params.content.match(
    /(?:^|\n)SYMBOL\s+([^|\r\n]+?)\s*\|[^\r\n]*\blines=(\d+)-(\d+)/,
  );
  if (!match?.[1] || !match[2] || !match[3]) {
    return null;
  }

  const startLine = coerceLineNumber(Number(match[2]));
  const endLine = coerceLineNumber(Number(match[3]));
  if (startLine === null || endLine === null || endLine < startLine) {
    return null;
  }

  return {
    path: params.path,
    symbol: match[1].trim(),
    startLine,
    endLine,
    source: "symbol_header",
  };
}

function collectPythonHeaderDefinitionsFromNumberedLines(params: {
  numberedLines: readonly { lineNumber: number; text: string }[];
  readPath: string | null;
}): readonly LocalShapeSiblingDefinition[] {
  if (params.numberedLines.length === 0) {
    return [];
  }

  const headers: {
    lineNumber: number;
    headerEndLine: number;
    indent: number;
    name: string;
    symbol: string;
  }[] = [];
  const stack: { indent: number; name: string }[] = [];
  for (let index = 0; index < params.numberedLines.length; index += 1) {
    const line = params.numberedLines[index];
    if (!line) {
      continue;
    }
    const match = line.text.match(
      /^([ \t]*)(?:(?:async\s+)?def|class)\s+([A-Za-z_]\w*)\b/,
    );
    if (!match?.[2]) {
      continue;
    }

    const indent = countLeadingWhitespace(match[1] ?? "");
    while (stack.length > 0 && stack[stack.length - 1]!.indent >= indent) {
      stack.pop();
    }
    const name = match[2];
    const symbol = [...stack.map((entry) => entry.name), name].join(".");
    headers.push({
      lineNumber: line.lineNumber,
      headerEndLine: findPythonDefinitionHeaderEndLine({
        numberedLines: params.numberedLines,
        startIndex: index,
      }),
      indent,
      name,
      symbol,
    });
    stack.push({ indent, name });
  }

  return headers.map((header, index) => {
    const boundaryLine = params.numberedLines.find((line) =>
      line.lineNumber > header.headerEndLine &&
      line.text.trim().length > 0 &&
      countLeadingWhitespace(line.text) <= header.indent
    );
    const nextHeader = headers
      .slice(index + 1)
      .find((candidate) => candidate.indent <= header.indent);
    const endBeforeLine = Math.min(
      boundaryLine?.lineNumber ?? Number.POSITIVE_INFINITY,
      nextHeader?.lineNumber ?? Number.POSITIVE_INFINITY,
    );
    return {
      path: params.readPath,
      symbol: header.symbol,
      startLine: header.lineNumber,
      endLine: Number.isFinite(endBeforeLine)
        ? Math.max(header.lineNumber, endBeforeLine - 1)
        : params.numberedLines.at(-1)?.lineNumber ?? header.lineNumber,
      source: "parsed_header",
    };
  });
}

function findPythonDefinitionHeaderEndLine(params: {
  numberedLines: readonly { lineNumber: number; text: string }[];
  startIndex: number;
}): number {
  const startLine = params.numberedLines[params.startIndex];
  if (!startLine) {
    return 1;
  }

  let bracketDepth = 0;
  for (let index = params.startIndex; index < params.numberedLines.length; index += 1) {
    const line = params.numberedLines[index];
    if (!line) {
      continue;
    }

    bracketDepth += countPythonHeaderBracketDelta(line.text);
    const code = line.text.replace(/\s+#.*$/, "").trimEnd();
    if (code.endsWith(":") && bracketDepth <= 0) {
      return line.lineNumber;
    }
  }

  return startLine.lineNumber;
}

function countPythonHeaderBracketDelta(text: string): number {
  let delta = 0;
  for (const char of text) {
    if (char === "(" || char === "[" || char === "{") {
      delta += 1;
    } else if (char === ")" || char === "]" || char === "}") {
      delta -= 1;
    }
  }
  return delta;
}

function extractPythonEditSafetyRecoveryTarget(
  event: SessionEvent,
  index: number,
): PythonEditSafetyRecoveryTarget | null {
  const diagnostic = (event.diagnostics ?? []).find((candidate) =>
    candidate.kind === "python_edit_safety_violation"
  );
  if (!diagnostic) {
    return null;
  }

  const path = typeof diagnostic.path === "string"
    ? diagnostic.path
    : typeof event.toolCall?.args.path === "string"
      ? event.toolCall.args.path
      : "";
  const startLine = coerceLineNumber(diagnostic.startLine) ??
    coerceLineNumber(event.toolCall?.args.startLine);
  const endLine = coerceLineNumber(diagnostic.endLine) ??
    coerceLineNumber(event.toolCall?.args.endLine);
  if (!path || startLine === null || endLine === null) {
    return null;
  }

  return {
    index,
    path,
    reason: typeof diagnostic.reason === "string"
      ? diagnostic.reason
      : null,
    functionName: typeof diagnostic.functionName === "string" &&
        diagnostic.functionName.trim().length > 0
      ? diagnostic.functionName.trim()
      : null,
    fallbackFunctionNames: [],
    names: Array.isArray(diagnostic.names)
      ? diagnostic.names
        .filter((name): name is string => typeof name === "string")
        .map((name) => name.trim())
        .filter(Boolean)
      : [],
    startLine,
    endLine,
    protectedLines: collectPythonEditSafetyProtectedLines(diagnostic),
  };
}

function hasSuccessfulContentEditForPathAfterEventIndex(params: {
  events: readonly SessionEvent[];
  startIndex: number;
  path: string;
}): boolean {
  for (let index = params.startIndex + 1; index < params.events.length; index += 1) {
    const event = params.events[index];
    if (event?.role !== "tool" || event.toolResultOk === false) {
      continue;
    }

    if (
      event.changeLedgerEntry?.fileChanges?.some((fileChange) =>
        pathsMatch(fileChange.path, params.path) &&
        fileChange.beforeContent !== fileChange.afterContent
      )
    ) {
      return true;
    }
  }

  return false;
}

function hasSuccessfulExactPythonEditSafetyRecoveryReadAfterEventIndex(params: {
  events: readonly SessionEvent[];
  startIndex: number;
  recovery: PythonEditSafetyRecoveryTarget;
}): boolean {
  for (let index = params.startIndex + 1; index < params.events.length; index += 1) {
    const event = params.events[index];
    if (
      event?.role === "tool" &&
      event.toolResultOk !== false &&
      doesReadEventSatisfyPythonEditSafetyRecoveryRead(
        event,
        params.recovery,
      )
    ) {
      return true;
    }
  }

  return false;
}

function isExactPythonEditSafetyRecoveryReadStep(
  step: ToolCallStep,
  recovery: PythonEditSafetyRecoveryTarget,
): boolean {
  return doesToolCallMatchExactPythonEditSafetyRecoveryRead(
    {
      toolName: step.tool,
      args: step.args,
    },
    recovery,
  );
}

function doesToolCallMatchExactPythonEditSafetyRecoveryRead(
  toolCall: SessionToolCall,
  recovery: PythonEditSafetyRecoveryTarget,
): boolean {
  if (toolCall.toolName !== "read_file" || !recovery.functionName) {
    return false;
  }

  const path = typeof toolCall.args.path === "string" ? toolCall.args.path : "";
  const symbol = typeof toolCall.args.symbol === "string"
    ? toolCall.args.symbol.trim()
    : "";
  const allowedSymbols = [
    recovery.functionName,
    ...recovery.fallbackFunctionNames,
  ].filter((value): value is string => !!value);
  return pathsMatch(path, recovery.path) &&
    allowedSymbols.some((allowedSymbol) =>
      pythonSymbolsMatch(symbol, allowedSymbol)
    ) &&
    coerceLineNumber(toolCall.args.startLine) === null &&
    coerceLineNumber(toolCall.args.endLine) === null;
}

function doesReadEventSatisfyPythonEditSafetyRecoveryRead(
  event: SessionEvent,
  recovery: PythonEditSafetyRecoveryTarget,
): boolean {
  if (
    event.role !== "tool" ||
    event.toolResultOk === false ||
    !event.toolCall ||
    event.toolCall.toolName !== "read_file" ||
    !recovery.functionName
  ) {
    return false;
  }

  if (
    doesToolCallMatchExactPythonEditSafetyRecoveryRead(
      event.toolCall,
      recovery,
    )
  ) {
    return true;
  }

  const readPath = extractReadFileContentPath(event.content) ??
    (typeof event.toolCall.args.path === "string" ? event.toolCall.args.path : null);
  if (readPath && !pathsMatch(readPath, recovery.path)) {
    return false;
  }

  const symbolHeaderDefinition = extractReadFileSymbolHeaderDefinition({
    content: event.content,
    path: readPath,
  });
  return !!symbolHeaderDefinition &&
    pythonSymbolsMatch(symbolHeaderDefinition.symbol, recovery.functionName) &&
    symbolHeaderDefinition.startLine <= recovery.startLine &&
    symbolHeaderDefinition.endLine >= recovery.endLine;
}

function isPythonEditSafetyRecoveryDiscoveryReadStep(params: {
  events: readonly SessionEvent[];
  step: ToolCallStep;
  recovery: PythonEditSafetyRecoveryTarget;
}): boolean {
  if (params.step.tool !== "read_file") {
    return false;
  }

  const path = typeof params.step.args.path === "string" ? params.step.args.path : "";
  if (!path || !pathsMatch(path, params.recovery.path)) {
    return false;
  }

  if (!isFocusedReadFileStep(params.step)) {
    return false;
  }

  return !hasSuccessfulReadFileForPathAfterEventIndex({
    events: params.events,
    startIndex: params.recovery.index,
    path: params.recovery.path,
  });
}

function pythonSymbolsMatch(candidate: string, required: string): boolean {
  if (!candidate || !required) {
    return false;
  }

  return candidate === required ||
    candidate.endsWith(`.${required}`) ||
    required.endsWith(`.${candidate}`) ||
    pythonSymbolReadContainsNestedSymbol(candidate, required);
}

function pythonSymbolReadContainsNestedSymbol(
  candidate: string,
  required: string,
): boolean {
  const requiredParts = required.split(".").filter(Boolean);
  if (requiredParts.length < 2) {
    return false;
  }

  const candidateParts = candidate.split(".").filter(Boolean);
  const maxPrefixLength = Math.min(
    candidateParts.length,
    requiredParts.length - 1,
  );
  for (let prefixLength = maxPrefixLength; prefixLength >= 1; prefixLength -= 1) {
    const candidateSuffix = candidateParts.slice(-prefixLength);
    const requiredPrefix = requiredParts.slice(0, prefixLength);
    if (
      candidateSuffix.every((part, index) => part === requiredPrefix[index])
    ) {
      return true;
    }
  }

  return false;
}

function collectPythonEditSafetyRecoveryReadDefinitionHeaderLinesAfterEventIndex(params: {
  events: readonly SessionEvent[];
  startIndex: number;
  recovery: PythonEditSafetyRecoveryTarget;
}): readonly number[] {
  const lines: number[] = [];
  for (let index = params.startIndex + 1; index < params.events.length; index += 1) {
    const event = params.events[index];
    if (
      event?.role !== "tool" ||
      event.toolResultOk === false ||
      !doesReadEventSatisfyPythonEditSafetyRecoveryRead(
        event,
        params.recovery,
      )
    ) {
      continue;
    }

    lines.push(...extractPythonDefinitionHeaderLinesFromToolContent(event.content));
  }

  return [...new Set(lines)].sort((a, b) => a - b);
}

function validatePythonEditSafetyRetryInsideRecoveryRead(params: {
  events: readonly SessionEvent[];
  recovery: PythonEditSafetyRecoveryTarget;
  retryPath: string;
  retryStartLine: number;
  retryEndLine: number;
}): { ok: true } | { ok: false; message: string } {
  const definitions = collectPythonEditSafetyRecoveryReadDefinitionsAfterEventIndex({
    events: params.events,
    startIndex: params.recovery.index,
    recovery: params.recovery,
  });
  if (definitions.length === 0) {
    return { ok: true };
  }

  const matchingDefinition = definitions.find((definition) =>
    (definition.path === null || pathsMatch(params.retryPath, definition.path)) &&
    params.retryStartLine >= definition.startLine &&
    params.retryEndLine <= definition.endLine
  );
  if (matchingDefinition) {
    return { ok: true };
  }

  return {
    ok: false,
    message:
      `The retry range ${params.retryStartLine}-${params.retryEndLine} must stay inside the already-read recovery symbol body. ` +
      `Allowed recovery body range(s): ${definitions.map((definition) => `${definition.symbol} ${definition.startLine}-${definition.endLine}`).join(", ")}.`,
  };
}

function collectPythonEditSafetyRecoveryReadDefinitionsAfterEventIndex(params: {
  events: readonly SessionEvent[];
  startIndex: number;
  recovery: PythonEditSafetyRecoveryTarget;
}): readonly LocalShapeSiblingDefinition[] {
  if (!params.recovery.functionName) {
    return [];
  }

  const definitions: LocalShapeSiblingDefinition[] = [];
  for (let index = params.startIndex + 1; index < params.events.length; index += 1) {
    const event = params.events[index];
    if (!event || !doesReadEventSatisfyPythonEditSafetyRecoveryRead(event, params.recovery)) {
      continue;
    }

    const readPath = extractReadFileContentPath(event.content) ??
      (typeof event.toolCall?.args.path === "string" ? event.toolCall.args.path : null);
    const symbolHeaderDefinition = extractReadFileSymbolHeaderDefinition({
      content: event.content,
      path: readPath,
    });
    if (
      symbolHeaderDefinition &&
      pythonSymbolsMatch(
        symbolHeaderDefinition.symbol,
        params.recovery.functionName,
      )
    ) {
      definitions.push(symbolHeaderDefinition);
      continue;
    }

    definitions.push(
      ...selectMostSpecificPythonDefinitions(
        collectPythonDefinitionRangesFromReadEvent({
          event,
          path: params.recovery.path,
        }).filter((definition) =>
          params.recovery.functionName &&
          pythonSymbolsMatch(definition.symbol, params.recovery.functionName)
        ),
      ),
    );
  }

  const seen = new Set<string>();
  return definitions.filter((definition) => {
    const key =
      `${definition.path ?? ""}:${definition.symbol}:${definition.startLine}:${definition.endLine}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function selectMostSpecificPythonDefinitions(
  definitions: readonly LocalShapeSiblingDefinition[],
): readonly LocalShapeSiblingDefinition[] {
  if (definitions.length === 0) {
    return [];
  }

  const sorted = [...definitions].sort(comparePythonDefinitionSpecificity);
  const best = sorted[0];
  if (!best) {
    return [];
  }
  return sorted.filter((definition) =>
    comparePythonDefinitionSpecificity(definition, best) === 0
  );
}

function validatePythonEditSafetyRetryRange(params: {
  failedStartLine: number;
  failedEndLine: number;
  retryStartLine: number;
  retryEndLine: number;
}): { ok: true } | { ok: false; message: string } {
  if (params.retryEndLine < params.retryStartLine) {
    return {
      ok: false,
      message:
        `The retry range ${params.retryStartLine}-${params.retryEndLine} must be a valid replace_range interval.`,
    };
  }

  if (params.failedStartLine === params.failedEndLine) {
    if (
      params.retryStartLine === params.failedStartLine &&
      params.retryEndLine === params.failedEndLine
    ) {
      return { ok: true };
    }

    return {
      ok: false,
      message:
        `The retry range ${params.retryStartLine}-${params.retryEndLine} must be the same single failed line ${params.failedStartLine}-${params.failedEndLine}; a single-line safety failure has no narrower line span to select.`,
    };
  }

  if (
    params.retryStartLine < params.failedStartLine ||
    params.retryEndLine > params.failedEndLine
  ) {
    return {
      ok: false,
      message:
        `The retry range ${params.retryStartLine}-${params.retryEndLine} must stay inside and be strictly narrower than the failed range ${params.failedStartLine}-${params.failedEndLine}.`,
    };
  }

  const failedSpan = params.failedEndLine - params.failedStartLine + 1;
  const retrySpan = params.retryEndLine - params.retryStartLine + 1;
  if (retrySpan >= failedSpan) {
    return {
      ok: false,
      message:
        `The retry range ${params.retryStartLine}-${params.retryEndLine} must stay inside and be strictly narrower than the failed range ${params.failedStartLine}-${params.failedEndLine}.`,
    };
  }

  return { ok: true };
}

function buildPythonEditSafetyRecoveryViolation(params: {
  matrix: EvidenceShapeMatrix | null;
  recovery: PythonEditSafetyRecoveryTarget;
  assignmentTargets: readonly EvidenceShapeMatrixAssignmentTarget[];
  blockedTool: string | null;
  blockedCommand: string | null;
  message: string;
}): EvidenceShapeMatrixGateViolation {
  return {
    kind: "evidence_shape_matrix_gate",
    action: "python_edit_safety_minimal_replace_range_retry",
    blockedTool: params.blockedTool,
    blockedCommand: params.blockedCommand,
    observedCalls: params.matrix?.observedCalls ?? [],
    siblingSymbols: params.matrix?.siblingSymbols ?? [],
    testSymbols: params.matrix?.testSymbols ?? [],
    targetSymbols: params.matrix?.targetSymbols ?? [],
    shapeForms: params.matrix?.shapeForms ?? [],
    safetyReason: params.recovery.reason ?? undefined,
    safetyPath: params.recovery.path,
    safetyFunctionName: params.recovery.functionName,
    safetyNames: params.recovery.names.length > 0
      ? params.recovery.names
      : undefined,
    failedRange: {
      startLine: params.recovery.startLine,
      endLine: params.recovery.endLine,
    },
    dangerousLines: params.recovery.protectedLines,
    assignmentTargets: params.assignmentTargets.length > 0
      ? params.assignmentTargets
      : undefined,
    message: params.message,
  };
}

function buildPythonEditSafetyRecoveryMessage(params: {
  recovery: PythonEditSafetyRecoveryTarget;
  assignmentTargets: readonly EvidenceShapeMatrixAssignmentTarget[];
  reason: string;
}): string {
  const fallbackSymbols = params.recovery.fallbackFunctionNames
    .filter((symbol) => symbol !== params.recovery.functionName);
  const fallbackText = fallbackSymbols.length > 0
    ? ` Qualified forms of traceback target symbols are also accepted: ${fallbackSymbols.join(", ")}.`
    : "";
  const protectedLines = params.recovery.protectedLines.length > 0
    ? ` Avoid protected header/neighbor line(s): ${params.recovery.protectedLines.join(", ")}.`
    : "";
  const nameGuidance = buildPythonEditSafetyNameGuidance(params.recovery);
  const rangeRule = buildPythonEditSafetyRetryRangeRule(params.recovery);
  const assignmentTargetGuidance =
    buildPythonEditSafetyAssignmentTargetGuidance(params.assignmentTargets);
  const reason = params.recovery.functionName
    ? params.reason
    : "The safety diagnostic did not report a functionName, so first discover the same-file enclosing symbol before any more exploration, verification, final summary, or edit retry.";
  return (
    `STOP. Python edit safety rejected the previous edit on ${params.recovery.path} lines ${params.recovery.startLine}-${params.recovery.endLine}. ` +
    `${reason} ` +
    buildPythonEditSafetyRecoveryReadInstruction(params.recovery) +
    " " +
    `Do not call replace_range, apply_patch, grep, shell, repo tools, list_files, verification, or final until this recovery read succeeds. ` +
    `After that read succeeds, retry with only replace_range on ${params.recovery.path} ${assignmentTargetGuidance || rangeRule}.` +
    nameGuidance +
    fallbackText +
    protectedLines
  );
}

function buildPythonEditSafetyRecoveryReadInstruction(
  recovery: PythonEditSafetyRecoveryTarget,
): string {
  if (recovery.functionName) {
    return (
      "NEXT TOOL MUST BE read_file(symbol=exact/enclosing recovery symbol). " +
      `Submit exactly one tool JSON object using same-file read_file(symbol=${JSON.stringify(recovery.functionName)})` +
      buildPythonEnclosingSymbolReadHint(recovery.functionName) +
      "."
    );
  }

  const discoveryStartLine = Math.max(1, recovery.startLine - 20);
  const discoveryEndLine = recovery.endLine + 20;
  return (
    "NEXT TOOL MUST BE a same-file focused discovery read_file. " +
    `Submit exactly one tool JSON object using read_file(path=${JSON.stringify(recovery.path)}, startLine=${discoveryStartLine}, endLine=${discoveryEndLine}) so the result includes the enclosing def/class or SYMBOL header. ` +
    "If you already know the exact function, same-file read_file(symbol=<that function>) is also allowed."
  );
}

function buildPythonEditSafetyPostRecoveryReadMessage(params: {
  recovery: PythonEditSafetyRecoveryTarget;
  assignmentTargets: readonly EvidenceShapeMatrixAssignmentTarget[];
  blockedTool: string | null;
}): string {
  const blockedAction = params.blockedTool
    ? `Blocked ${params.blockedTool}. `
    : "";
  const protectedLines = params.recovery.protectedLines.length > 0
    ? ` Preserve protected header/neighbor line(s): ${params.recovery.protectedLines.join(", ")}.`
    : "";
  const nameGuidance = buildPythonEditSafetyNameGuidance(params.recovery);
  const assignmentTargetGuidance =
    buildPythonEditSafetyAssignmentTargetGuidance(params.assignmentTargets);
  return (
    `STOP. ${blockedAction}The required recovery symbol body has already been reread. ` +
    `NEXT TOOL MUST BE replace_range. Submit exactly one tool JSON object using replace_range on ${params.recovery.path} ${assignmentTargetGuidance || buildPythonEditSafetyRetryRangeRule(params.recovery)}. ` +
    `Use the symbol body from the previous tool result; do not call read_file, grep, shell, repo tools, list_files, verification, apply_patch, or final before this edit.` +
    nameGuidance +
    protectedLines
  );
}

function buildPythonEditSafetyInvalidRetryMessage(params: {
  recovery: PythonEditSafetyRecoveryTarget;
  assignmentTargets: readonly EvidenceShapeMatrixAssignmentTarget[];
  reason: string;
}): string {
  const assignmentTargetGuidance =
    buildPythonEditSafetyAssignmentTargetGuidance(params.assignmentTargets);
  const nameGuidance = buildPythonEditSafetyNameGuidance(params.recovery);
  return (
    `STOP. Blocked replace_range. ${params.reason} ` +
    `NEXT TOOL MUST BE replace_range. Submit exactly one tool JSON object using replace_range on ${params.recovery.path} ${assignmentTargetGuidance || buildPythonEditSafetyRetryRangeRule(params.recovery)}. ` +
    "Use the already-read recovery symbol body; keep the edit body-local, do not include def/class headers or neighboring nested definitions, and do not call read_file, grep, shell, repo tools, list_files, verification, apply_patch, or final before this edit." +
    nameGuidance
  );
}

function buildPythonEditSafetyNameGuidance(
  recovery: PythonEditSafetyRecoveryTarget,
): string {
  if (recovery.names.length === 0) {
    return "";
  }

  const names = recovery.names.join(", ");
  if (recovery.reason === "unresolved_replacement_names") {
    return (
      ` Unresolved replacement name(s): ${names}. Do not paste code that references these names unless the recovery symbol body defines them; adapt the already-read in-scope variables instead.`
    );
  }

  if (
    recovery.reason === "removed_local_assignment_with_later_use" ||
    recovery.reason === "rewrote_local_assignment_cluster"
  ) {
    return ` Preserve local assignment name(s): ${names}. You may edit the reported assignment line itself only if the replacement still assigns the same name(s) before later use.`;
  }

  return ` Preserve local name(s): ${names}.`;
}

function buildPythonEditSafetyRetryRangeRule(
  recovery: PythonEditSafetyRecoveryTarget,
): string {
  return recovery.startLine === recovery.endLine
    ? `with the same single failed line ${recovery.startLine}-${recovery.endLine}; a single-line safety failure has no narrower line span`
    : `with a range strictly narrower than ${recovery.startLine}-${recovery.endLine}`;
}

function buildPythonEditSafetyAssignmentTargetGuidance(
  assignmentTargets: readonly EvidenceShapeMatrixAssignmentTarget[],
): string {
  if (assignmentTargets.length === 0) {
    return "";
  }

  const targetText = assignmentTargets
    .map((target) =>
      `${target.symbol} ${target.startLine}-${target.endLine}${
        target.path ? ` in ${target.path}` : ""
      } existing ${target.assignmentName} = func(...)`
    )
    .join("; ");
  return (
    `targeting the existing output/result assignment target(s): ${targetText}. ` +
    "Preserve existing broadcast/reshape/normalization/return path; do not add a pre-broadcast early return"
  );
}

function validatePythonEditSafetyAssignmentTargetRetry(params: {
  recovery: PythonEditSafetyRecoveryTarget;
  assignmentTargets: readonly EvidenceShapeMatrixAssignmentTarget[];
  retryPath: string;
  retryStartLine: number;
  retryEndLine: number;
}): { applies: false } | { applies: true; ok: true } | {
  applies: true;
  ok: false;
  message: string;
} {
  if (
    params.recovery.reason !== "shape_matrix_early_return_before_postprocessing" ||
    params.assignmentTargets.length === 0
  ) {
    return { applies: false };
  }

  const matchingTarget = params.assignmentTargets.find((target) =>
    (target.path === null || pathsMatch(params.retryPath, target.path)) &&
    params.retryStartLine >= target.startLine &&
    params.retryEndLine <= target.endLine
  );
  if (matchingTarget) {
    return { applies: true, ok: true };
  }

  return {
    applies: true,
    ok: false,
    message:
      `The retry range ${params.retryStartLine}-${params.retryEndLine} is not an existing output/result assignment target. ` +
      `Use one assignment target: ${formatPythonEditSafetyAssignmentTargets(params.assignmentTargets)}. ` +
      "Do not retry by adding an early return before broadcast, reshape, normalization, or return post-processing.",
  };
}

function formatPythonEditSafetyAssignmentTargets(
  assignmentTargets: readonly EvidenceShapeMatrixAssignmentTarget[],
): string {
  return assignmentTargets
    .map((target) =>
      `${target.path ?? "(unknown path)"} ${target.symbol} ${target.startLine}-${target.endLine} (${target.assignmentName} = func(...))`
    )
    .join("; ");
}

function buildPythonEnclosingSymbolReadHint(functionName: string): string {
  const parts = functionName.split(".").filter(Boolean);
  if (parts.length < 2) {
    return "";
  }

  return `, or read the enclosing symbol ${JSON.stringify(parts.slice(0, -1).join("."))} if the file tool returns nested functions as part of their parent body`;
}

function collectPythonEditSafetyAssignmentTargets(params: {
  events: readonly SessionEvent[];
  recovery: PythonEditSafetyRecoveryTarget;
  matrix: EvidenceShapeMatrix | null;
}): readonly EvidenceShapeMatrixAssignmentTarget[] {
  if (
    params.recovery.reason !== "shape_matrix_early_return_before_postprocessing"
  ) {
    return [];
  }

  const localSiblingSymbols = params.matrix
    ? collectLocalShapeSiblingSymbolsFromReadEvents({
      events: params.events,
      matrix: params.matrix,
    })
    : [];
  const recoverySymbols = [
    params.recovery.functionName,
    ...params.recovery.fallbackFunctionNames,
  ]
    .map((symbol) => symbol?.trim() ?? "")
    .filter(Boolean);
  const symbols = hasLocalShapeSiblingContrast(localSiblingSymbols)
    ? dedupeStrings([...localSiblingSymbols, ...recoverySymbols])
    : dedupeStrings(recoverySymbols);
  if (symbols.length === 0) {
    return [];
  }

  return collectPythonShapeAssignmentTargetsFromReadEvents({
    events: params.events,
    symbols,
    path: params.recovery.path,
  });
}

function collectPythonShapeAssignmentTargetsFromReadEvents(params: {
  events: readonly SessionEvent[];
  symbols: readonly string[];
  path: string;
}): readonly EvidenceShapeMatrixAssignmentTarget[] {
  const targets: EvidenceShapeMatrixAssignmentTarget[] = [];
  for (const event of params.events) {
    targets.push(
      ...collectPythonShapeAssignmentTargetsFromReadEvent({
        event,
        symbols: params.symbols,
        path: params.path,
      }),
    );
  }

  const seen = new Set<string>();
  return targets.filter((target) => {
    const key = `${target.path ?? ""}:${target.symbol}:${target.startLine}:${target.endLine}:${target.assignmentName}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function collectPythonShapeAssignmentTargetsFromReadEvent(params: {
  event: SessionEvent;
  symbols: readonly string[];
  path: string;
}): readonly EvidenceShapeMatrixAssignmentTarget[] {
  const event = params.event;
  if (
    event.role !== "tool" ||
    event.toolResultOk === false ||
    event.toolCall?.toolName !== "read_file"
  ) {
    return [];
  }

  const numberedLines = extractNumberedPythonToolLines(event.content);
  if (numberedLines.length === 0) {
    return [];
  }

  const readPath = extractReadFileContentPath(event.content) ??
    (typeof event.toolCall.args.path === "string" ? event.toolCall.args.path : null);
  if (readPath && !pathsMatch(readPath, params.path)) {
    return [];
  }

  const definitions = collectPythonSymbolDefinitionsFromReadEvent({
    event,
    symbols: params.symbols,
  });
  return definitions
    .map((definition) =>
      findShapeMatrixAssignmentTargetInDefinition({
        definition,
        numberedLines,
        fallbackPath: readPath,
      })
    )
    .filter((target): target is EvidenceShapeMatrixAssignmentTarget =>
      target !== null
    );
}

function findShapeMatrixAssignmentTargetInDefinition(params: {
  definition: LocalShapeSiblingDefinition;
  numberedLines: readonly { lineNumber: number; text: string }[];
  fallbackPath: string | null;
}): EvidenceShapeMatrixAssignmentTarget | null {
  const definitionLines = params.numberedLines.filter((line) =>
    line.lineNumber >= params.definition.startLine &&
    line.lineNumber <= params.definition.endLine
  );
  if (definitionLines.length === 0) {
    return null;
  }

  for (let index = 0; index < definitionLines.length; index += 1) {
    const line = definitionLines[index];
    if (!line) {
      continue;
    }
    const assignment = parseShapeMatrixOutputFuncAssignment(line.text);
    if (!assignment) {
      continue;
    }

    const endLine = findPythonAssignmentContinuationEndLine({
      lines: definitionLines,
      startIndex: index,
    });
    return {
      path: params.definition.path ?? params.fallbackPath,
      symbol: params.definition.symbol,
      startLine: line.lineNumber,
      endLine,
      assignmentName: assignment.name,
      assignmentText: assignment.text,
    };
  }

  return null;
}

function parseShapeMatrixOutputFuncAssignment(
  rawLine: string,
): { name: string; text: string } | null {
  const sanitized = sanitizePythonToolLineForAssignment(rawLine);
  const match = sanitized.match(
    /^\s*(output|result|out)\s*(?::[^=\n]+)?=\s*func\s*\(/,
  );
  if (!match?.[1]) {
    return null;
  }

  return {
    name: match[1],
    text: sanitized.trim(),
  };
}

function sanitizePythonToolLineForAssignment(rawLine: string): string {
  return rawLine.replace(/#.*$/, "");
}

function findPythonAssignmentContinuationEndLine(params: {
  lines: readonly { lineNumber: number; text: string }[];
  startIndex: number;
}): number {
  const startLine = params.lines[params.startIndex];
  if (!startLine) {
    return 0;
  }

  let balance = countParenthesisBalance(startLine.text);
  let endLine = startLine.lineNumber;
  for (
    let index = params.startIndex + 1;
    balance > 0 && index < params.lines.length;
    index += 1
  ) {
    const line = params.lines[index];
    if (!line) {
      continue;
    }
    balance += countParenthesisBalance(line.text);
    endLine = line.lineNumber;
  }

  return endLine;
}

function countParenthesisBalance(rawLine: string): number {
  const line = sanitizePythonToolLineForAssignment(rawLine);
  let balance = 0;
  for (const char of line) {
    if (char === "(") {
      balance += 1;
    } else if (char === ")") {
      balance -= 1;
    }
  }
  return balance;
}

function collectPythonEditSafetyProtectedLines(
  diagnostic: Record<string, unknown>,
): readonly number[] {
  const lines: number[] = [];
  for (
    const key of [
      "dangerousLines",
      "headerLines",
      "definitionLines",
      "neighboringDefinitionLines",
    ]
  ) {
    const value = diagnostic[key];
    if (Array.isArray(value)) {
      for (const item of value) {
        const line = coerceLineNumber(item);
        if (line !== null) {
          lines.push(line);
        }
      }
    }
  }

  for (
    const key of [
      "dangerousLine",
      "headerLine",
      "definitionLine",
      "neighboringDefinitionLine",
    ]
  ) {
    const line = coerceLineNumber(diagnostic[key]);
    if (line !== null) {
      lines.push(line);
    }
  }

  return [...new Set(lines)].sort((a, b) => a - b);
}

function coerceLineNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0
    ? value
    : null;
}

function isFocusedReadFileStep(step: ToolCallStep): boolean {
  return typeof step.args.symbol === "string" ||
    typeof step.args.startLine === "number" ||
    typeof step.args.endLine === "number";
}

function findLatestRecoverableEditFailure(
  events: readonly SessionEvent[],
): { index: number; path: string } | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (
      event?.role !== "tool" ||
      event.toolResultOk !== false ||
      !event.toolCall ||
      !isEditToolName(event.toolCall.toolName)
    ) {
      continue;
    }

    if (!isRecoverableEditFailureEvent(event)) {
      continue;
    }

    const path = extractEditFailurePath(event);
    if (path) {
      return { index, path };
    }
  }

  return null;
}

function isEditToolName(toolName: string): boolean {
  return toolName === "apply_patch" || toolName === "replace_range";
}

function isRecoverableEditFailureEvent(event: SessionEvent): boolean {
  if (
    event.diagnostics?.some((diagnostic) =>
      diagnostic.kind === "python_edit_safety_violation"
    )
  ) {
    return true;
  }

  return /\b(?:search string not found|line range out of bounds|invalid line range|python boundary safety check failed|SUGGESTED_REPLACE_RANGE_CANDIDATE)\b/i
    .test(event.content);
}

function hasLatestShapeMatrixEarlyReturnSafetyFailure(
  events: readonly SessionEvent[],
): boolean {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.role !== "tool" || event.toolResultOk !== false) {
      continue;
    }

    return event.diagnostics?.some((diagnostic) =>
      diagnostic.kind === "python_edit_safety_violation" &&
      diagnostic.reason === "shape_matrix_early_return_before_postprocessing"
    ) ?? false;
  }

  return false;
}

function extractEditFailurePath(event: SessionEvent): string | null {
  const diagnosticPath = event.diagnostics
    ?.map((diagnostic) =>
      typeof diagnostic.path === "string" ? diagnostic.path : null
    )
    .find((path): path is string => Boolean(path));
  if (diagnosticPath) {
    return diagnosticPath;
  }

  return typeof event.toolCall?.args.path === "string"
    ? event.toolCall.args.path
    : null;
}

function hasSuccessfulReadFileForPathAfterEventIndex(params: {
  events: readonly SessionEvent[];
  startIndex: number;
  path: string;
}): boolean {
  for (let index = params.startIndex + 1; index < params.events.length; index += 1) {
    const event = params.events[index];
    if (
      event?.role === "tool" &&
      event.toolResultOk !== false &&
      event.toolCall?.toolName === "read_file" &&
      typeof event.toolCall.args.path === "string" &&
      pathsMatch(event.toolCall.args.path, params.path)
    ) {
      return true;
    }
  }

  return false;
}

function isShapeMatrixReadOnlyExplorationToolCall(
  toolCall: SessionToolCall,
): boolean {
  if (isPotentialWriteToolCall(toolCall)) {
    return false;
  }

  return EVIDENCE_READ_TOOL_NAMES.has(toolCall.toolName as ToolName) ||
    toolCall.toolName === "shell";
}

function isPotentialWriteToolCall(toolCall: SessionToolCall): boolean {
  if (POTENTIAL_WRITE_TOOL_NAMES.has(toolCall.toolName as ToolName)) {
    return true;
  }

  if (toolCall.toolName !== "shell") {
    return false;
  }

  const command = typeof toolCall.args.command === "string"
    ? toolCall.args.command
    : "";
  if (!SHELL_WRITE_INTENT_PATTERN.test(command)) {
    return false;
  }

  return !isTemporaryShellInspectionWrite(command);
}

function isPotentialWriteToolStep(step: ToolCallStep): boolean {
  return isPotentialWriteToolCall({
    toolName: step.tool,
    args: step.args,
  });
}

function isVerificationToolStep(step: ToolCallStep): boolean {
  if (step.tool !== "shell") {
    return false;
  }

  const command = typeof step.args.command === "string"
    ? step.args.command
    : "";
  return /\b(?:pytest|unittest|tox|nox|npm\s+(?:run\s+)?test|pnpm\s+(?:run\s+)?test|yarn\s+test|go\s+test|cargo\s+test|mvn\s+test|gradle\s+test)\b/i
    .test(command);
}

function isTemporaryShellInspectionWrite(command: string): boolean {
  if (!POWERSHELL_PROGRAM_PATTERN.test(command)) {
    return false;
  }
  if (!POWERSHELL_INSPECTION_READ_PATTERN.test(command)) {
    return false;
  }
  if (/\b(?:write_text|writeFile)\b/i.test(command)) {
    return false;
  }

  const writeTargets = extractShellWriteTargets(command);
  return writeTargets.length > 0 &&
    writeTargets.every(isTemporaryInspectionWriteTarget);
}

function extractShellWriteTargets(command: string): readonly string[] {
  const targets: string[] = [];
  const namedTargetPattern =
    /\b(?:Out-File|Set-Content)\b[\s\S]{0,160}?\s-(?:FilePath|LiteralPath|Path)\s+(?:"([^"]+)"|'([^']+)'|([^\s;|]+))/gi;
  const outFileSegmentPattern = /\bOut-File\b([^;|]*)/gi;
  const setContentSegmentPattern = /\bSet-Content\b([^;|]*)/gi;
  const redirectionPattern =
    /(?:^|[\s)\]])>{1,2}\s*(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/g;

  for (const match of command.matchAll(namedTargetPattern)) {
    const target = normalizeShellWriteTarget(match[1] ?? match[2] ?? match[3] ?? "");
    if (target) {
      targets.push(target);
    }
  }

  for (const match of command.matchAll(outFileSegmentPattern)) {
    const segment = match[1] ?? "";
    if (/\s-(?:FilePath|LiteralPath|Path)\b/i.test(segment)) {
      continue;
    }
    const target = extractLastPositionalShellToken(segment);
    if (target) {
      targets.push(target);
    }
  }

  for (const match of command.matchAll(setContentSegmentPattern)) {
    const segment = match[1] ?? "";
    if (/\s-(?:FilePath|LiteralPath|Path)\b/i.test(segment)) {
      continue;
    }
    const target = extractFirstPositionalShellToken(segment);
    if (target) {
      targets.push(target);
    }
  }

  for (const match of command.matchAll(redirectionPattern)) {
    const target = normalizeShellWriteTarget(match[1] ?? match[2] ?? match[3] ?? "");
    if (target) {
      targets.push(target);
    }
  }

  return dedupeStrings(targets);
}

function extractLastPositionalShellToken(segment: string): string | null {
  const tokens = [...segment.matchAll(/"([^"]+)"|'([^']+)'|([^\s]+)/g)]
    .map((match) => normalizeShellWriteTarget(match[1] ?? match[2] ?? match[3] ?? ""))
    .filter((token) => token.length > 0 && !token.startsWith("-"));
  return tokens.at(-1) ?? null;
}

function extractFirstPositionalShellToken(segment: string): string | null {
  const token = [...segment.matchAll(/"([^"]+)"|'([^']+)'|([^\s]+)/g)]
    .map((match) => normalizeShellWriteTarget(match[1] ?? match[2] ?? match[3] ?? ""))
    .find((candidate) => candidate.length > 0 && !candidate.startsWith("-"));
  return token ?? null;
}

function normalizeShellWriteTarget(target: string): string {
  return target
    .trim()
    .replace(/^[`"']+/, "")
    .replace(/[`"');]+$/, "");
}

function isTemporaryInspectionWriteTarget(target: string): boolean {
  const normalized = normalizePathForMatching(target);
  if (!normalized || /[$*?]/.test(normalized)) {
    return false;
  }

  const basename = normalized.split("/").at(-1) ?? normalized;
  return (
    /^(?:_?tmp|temp|scratch)[a-z0-9_.-]*\.(?:txt|tmp|log)$/i.test(basename) ||
    /^_?[a-z0-9_.-]*(?:view|section|snippet|scratch)[a-z0-9_.-]*\.(?:txt|tmp|log)$/i
      .test(basename)
  );
}

function hasContrastingShapeForms(matrix: EvidenceShapeMatrix): boolean {
  const shapeForms = matrix.shapeForms.join(" ").toLowerCase();
  return (
    /\b(?:list|lists|sequence|sequences|tuple|tuples)\b/.test(shapeForms) &&
    /\b(?:array|arrays|zero-size|shape)\b/.test(shapeForms)
  );
}

function collectLocalShapeSiblingSymbolsFromReadEvents(params: {
  events: readonly SessionEvent[];
  matrix: EvidenceShapeMatrix;
}): readonly string[] {
  const symbols: string[] = [];
  for (const event of params.events) {
    symbols.push(...collectLocalShapeSiblingSymbolsFromReadEvent(event));
  }

  const dedupedSymbols = dedupeStrings(symbols);
  return hasLocalShapeSiblingContrast(dedupedSymbols) ? dedupedSymbols : [];
}

function collectLocalShapeSiblingSymbolsFromReadEvent(
  event: SessionEvent,
): readonly string[] {
  if (
    event.role !== "tool" ||
    event.toolResultOk === false ||
    event.toolCall?.toolName !== "read_file"
  ) {
    return [];
  }

  const readSymbols = selectLocalShapeSiblingSymbols(
    extractPythonFunctionNamesFromToolContent(event.content),
  )
    .filter(isShapeLocalSiblingSymbol);
  return readSymbols;
}

function collectLocalShapeSiblingDefinitionsFromReadEvents(params: {
  events: readonly SessionEvent[];
  localSiblingSymbols: readonly string[];
}): readonly LocalShapeSiblingDefinition[] {
  return collectPythonSymbolDefinitionsFromReadEvents({
    events: params.events,
    symbols: params.localSiblingSymbols,
  });
}

function collectPythonSymbolDefinitionsFromReadEvents(params: {
  events: readonly SessionEvent[];
  symbols: readonly string[];
}): readonly LocalShapeSiblingDefinition[] {
  const definitions: LocalShapeSiblingDefinition[] = [];
  for (const event of params.events) {
    definitions.push(
      ...collectPythonSymbolDefinitionsFromReadEvent({
        event,
        symbols: params.symbols,
      }),
    );
  }

  const seen = new Set<string>();
  return definitions.filter((definition) => {
    const key = `${definition.path ?? ""}:${definition.symbol}:${definition.startLine}:${definition.endLine}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function collectPythonSymbolDefinitionsFromReadEvent(params: {
  event: SessionEvent;
  symbols: readonly string[];
}): readonly LocalShapeSiblingDefinition[] {
  const event = params.event;
  if (
    event.role !== "tool" ||
    event.toolResultOk === false ||
    event.toolCall?.toolName !== "read_file"
  ) {
    return [];
  }

  const numberedLines = extractNumberedPythonToolLines(event.content);
  if (numberedLines.length === 0) {
    return [];
  }

  const readPath = extractReadFileContentPath(event.content) ??
    (typeof event.toolCall.args.path === "string" ? event.toolCall.args.path : null);
  const definitions = collectPythonHeaderDefinitionsFromNumberedLines({
    numberedLines,
    readPath,
  });
  const matchedDefinitions: LocalShapeSiblingDefinition[] = [];
  for (const definition of definitions) {
    for (const symbol of params.symbols) {
      if (pythonSymbolsMatch(definition.symbol, symbol)) {
        matchedDefinitions.push({
          ...definition,
          symbol,
        });
      }
    }
  }
  return matchedDefinitions;
}

function extractNumberedPythonToolLines(
  content: string,
): readonly { lineNumber: number; text: string }[] {
  const lines: { lineNumber: number; text: string }[] = [];
  for (const line of content.split(/\r?\n/)) {
    const match = line.match(/^\s*(\d+):\s?(.*)$/);
    const lineNumber = coerceLineNumber(match?.[1] ? Number(match[1]) : null);
    if (lineNumber !== null) {
      lines.push({ lineNumber, text: match?.[2] ?? "" });
    }
  }

  return lines;
}

function extractReadFileContentPath(content: string): string | null {
  const match = content.match(/(?:^|\n)FILE\s+([^\r\n]+)/);
  return match?.[1]?.trim() || null;
}

function collectLocalSiblingCandidatePaths(
  events: readonly SessionEvent[],
): readonly string[] {
  const paths: string[] = [];
  for (const event of events) {
    if (
      event.role === "tool" &&
      event.toolResultOk !== false &&
      event.toolCall?.toolName === "read_file"
    ) {
      const path = extractReadFileContentPath(event.content);
      if (path) {
        paths.push(path);
      }
      const argPath = typeof event.toolCall.args.path === "string"
        ? event.toolCall.args.path
        : "";
      if (argPath) {
        paths.push(argPath);
      }
    }

    for (const fileChange of event.changeLedgerEntry?.fileChanges ?? []) {
      if (fileChange.path) {
        paths.push(fileChange.path);
      }
    }
  }

  return dedupeStrings(paths);
}

function selectLocalShapeSiblingSymbols(
  symbols: readonly string[],
): readonly string[] {
  const returnHelpers = symbols.filter((symbol) => /^_?return_/i.test(symbol));
  return hasLocalShapeSiblingContrast(returnHelpers) ? returnHelpers : symbols;
}

function collectChangedLocalSiblingSymbolsFromEvents(params: {
  events: readonly SessionEvent[];
  localSiblingSymbols: readonly string[];
}): readonly string[] {
  const changedSymbols = new Set<string>();
  for (const event of params.events) {
    for (const fileChange of event.changeLedgerEntry?.fileChanges ?? []) {
      if (fileChange.beforeContent === null || fileChange.afterContent === null) {
        continue;
      }

      for (const symbol of params.localSiblingSymbols) {
        const beforeBlock = extractPythonFunctionBlockByName(
          fileChange.beforeContent,
          symbol,
        );
        const afterBlock = extractPythonFunctionBlockByName(
          fileChange.afterContent,
          symbol,
        );
        if (beforeBlock !== null && afterBlock !== null && beforeBlock !== afterBlock) {
          changedSymbols.add(symbol);
        }
      }
    }
  }

  return [...changedSymbols].sort();
}

function extractPythonFunctionNamesFromToolContent(
  content: string,
): readonly string[] {
  const names: string[] = [];
  const functionPattern =
    /(?:^|\n)\s*(?:\d+\s*:\s*)?(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/g;
  for (const match of content.matchAll(functionPattern)) {
    if (match[1]) {
      names.push(match[1]);
    }
  }

  return dedupeStrings(names);
}

function extractPythonDefinitionHeaderLinesFromToolContent(
  content: string,
): readonly number[] {
  const numberedLines = extractNumberedPythonToolLines(content);
  const headerLines = new Set<number>();
  for (let index = 0; index < numberedLines.length; index += 1) {
    const line = numberedLines[index];
    if (
      !line ||
      !/^[ \t]*(?:async\s+def|def|class)\s+[A-Za-z_]\w*/.test(line.text)
    ) {
      continue;
    }

    const headerEndLine = findPythonDefinitionHeaderEndLine({
      numberedLines,
      startIndex: index,
    });
    for (const candidate of numberedLines) {
      if (
        candidate.lineNumber >= line.lineNumber &&
        candidate.lineNumber <= headerEndLine
      ) {
        headerLines.add(candidate.lineNumber);
      }
    }
  }

  return [...headerLines].sort((a, b) => a - b);
}

function isShapeLocalSiblingSymbol(symbol: string): boolean {
  return /(?:list|array|arrays|single|scalar|tuple|sequence|shape|broadcast|empty|zero)/i
    .test(symbol);
}

function hasLocalShapeSiblingContrast(symbols: readonly string[]): boolean {
  if (symbols.length < 2) {
    return false;
  }

  const hasListLike = symbols.some((symbol) =>
    /(?:list|lists|tuple|tuples|sequence|sequences|many)/i.test(symbol)
  );
  const hasSingleLike = symbols.some((symbol) =>
    /(?:single|scalar|item|array|arrays|ndarray)/i.test(symbol) &&
    !/(?:list|lists)/i.test(symbol)
  );
  return hasListLike && hasSingleLike;
}

function extractPythonFunctionBlockByName(
  source: string,
  name: string,
): string | null {
  const lines = source.split(/\r?\n/);
  const definitionPattern = new RegExp(
    `^([ \\t]*)(?:async\\s+)?def\\s+${escapeRegExp(name)}\\s*\\(`,
  );
  const startIndex = lines.findIndex((line) => definitionPattern.test(line));
  if (startIndex < 0) {
    return null;
  }

  const indent = countLeadingWhitespace(lines[startIndex] ?? "");
  let endIndex = lines.length;
  for (let index = startIndex + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (line.trim().length === 0) {
      continue;
    }

    const currentIndent = countLeadingWhitespace(line);
    if (currentIndent <= indent) {
      endIndex = index;
      break;
    }
  }

  return lines.slice(startIndex, endIndex).join("\n");
}

function countLeadingWhitespace(line: string): number {
  const match = line.match(/^[ \t]*/);
  return match?.[0].length ?? 0;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractShapeTrigger(task: string): string | null {
  const match = task.match(MATRIX_SHAPE_TRIGGER_PATTERN);
  if (!match?.[0]) {
    return null;
  }

  return match[0];
}

function extractObservedCalls(task: string): readonly string[] {
  const calls: string[] = [];
  const callPattern =
    /\b[A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)+\([^()\r\n]*\)/g;

  for (const match of task.matchAll(callPattern)) {
    const call = match[0].trim();
    const symbol = extractCallSymbol(call);
    if (
      EMPTY_LIST_PATTERN.test(call) ||
      /(?:array|list|shape|scalar|pix2world|world2pix|serialize|deserialize)/i
        .test(call) ||
      (symbol && deriveSiblingSymbols([symbol]).length > 0)
    ) {
      calls.push(call);
    }
  }

  return dedupeStrings(calls);
}

function extractCallSymbol(call: string): string | null {
  const match = call.match(/\.([A-Za-z_][\w]*)\s*\(/);
  if (match?.[1]) {
    const allMatches = [...call.matchAll(/\.([A-Za-z_][\w]*)\s*(?:\.|\()/g)];
    return allMatches.at(-1)?.[1] ?? match[1];
  }

  return call.match(/\b([A-Za-z_][\w]*)\s*\(/)?.[1] ?? null;
}

function deriveSiblingSymbols(symbols: readonly string[]): readonly string[] {
  const siblings = new Set<string>();

  for (const symbol of symbols) {
    for (const [from, to] of PAIRED_SYMBOL_TOKENS) {
      if (!symbol.includes(from)) {
        continue;
      }
      siblings.add(symbol.replace(from, to));
    }

    if (symbol.startsWith("wcs_")) {
      const allVariant = `all_${symbol.slice("wcs_".length)}`;
      siblings.add(allVariant);
      for (const [from, to] of PAIRED_SYMBOL_TOKENS) {
        if (allVariant.includes(from)) {
          siblings.add(allVariant.replace(from, to));
        }
      }
    }

    if (symbol.startsWith("all_")) {
      const wcsVariant = `wcs_${symbol.slice("all_".length)}`;
      siblings.add(wcsVariant);
      for (const [from, to] of PAIRED_SYMBOL_TOKENS) {
        if (wcsVariant.includes(from)) {
          siblings.add(wcsVariant.replace(from, to));
        }
      }
    }
  }

  for (const symbol of symbols) {
    siblings.delete(symbol);
  }

  return [...siblings].sort();
}

function extractPytestNodeIdHints(text: string): readonly string[] {
  const hints: string[] = [];
  const pattern =
    /(?:^|[\s"'`-])((?:[\w.-]+\/)*[\w.-]+\.py(?:::[A-Za-z_][\w]*(?:\[[^\]\r\n]+\])?)+)(?=$|[\s"'`,;])/g;
  for (const match of text.matchAll(pattern)) {
    if (match[1]) {
      hints.push(match[1].replace(/\\/g, "/"));
    }
  }

  return dedupeStrings(hints);
}

function extractPytestNodeIdFilePath(nodeId: string): string | null {
  return nodeId.split("::")[0]?.trim() || null;
}

function extractPytestSymbol(nodeId: string): string | null {
  const parts = nodeId.split("::").filter(Boolean);
  return parts.at(-1)?.replace(/\[[^\]]+\]$/, "") ?? null;
}

function extractTracebackPythonFiles(task: string): readonly string[] {
  return dedupeStrings(extractTracebackFrames(task).map((frame) => frame.path));
}

function extractTracebackPythonSymbols(task: string): readonly string[] {
  return dedupeStrings(extractTracebackFrames(task).map((frame) => frame.symbol));
}

function extractTracebackFrames(task: string): ReadonlyArray<{
  path: string;
  symbol: string;
}> {
  const frames: Array<{ path: string; symbol: string }> = [];
  const framePattern =
    /((?:~?[\\/])?(?:[\w.-]+[\\/])+[\w.-]+\.py)\s+in\s+([A-Za-z_][\w]*)\b/g;

  for (const match of task.matchAll(framePattern)) {
    const rawPath = match[1];
    const symbol = match[2];
    if (!rawPath || !symbol) {
      continue;
    }

    frames.push({
      path: normalizeTracebackPath(rawPath),
      symbol,
    });
  }

  return frames;
}

function normalizeTracebackPath(path: string): string {
  const normalized = path.replace(/\\/g, "/").replace(/^~?\//, "");
  const parts = normalized.split("/").filter(Boolean);
  const astropyIndex = parts.lastIndexOf("astropy");
  if (astropyIndex >= 0 && astropyIndex < parts.length - 1) {
    return parts.slice(astropyIndex).join("/");
  }

  return normalized;
}

function normalizePathForMatching(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.\//, "").trim();
}

function pathsMatch(candidatePath: string, requiredPath: string): boolean {
  const candidate = normalizePathForMatching(candidatePath);
  const required = normalizePathForMatching(requiredPath);
  return candidate === required ||
    candidate.endsWith(`/${required}`) ||
    required.endsWith(`/${candidate}`);
}

function extractShapeForms(task: string): readonly string[] {
  const forms: string[] = [];
  if (EMPTY_LIST_PATTERN.test(task) || /\bempty\s+lists?\b/i.test(task)) {
    forms.push("empty list/sequence arguments");
  }
  if (hasEmptyArrayShapeEvidence(task)) {
    forms.push("empty or zero-size arrays");
  }
  if (/\bzero[-\s]?size\b/i.test(task)) {
    forms.push("zero-size dimensions");
  }
  if (/\bscalar\b/i.test(task)) {
    forms.push("scalar inputs");
  }
  if (/\bshape\b/i.test(task)) {
    forms.push("shape-preserving outputs");
  }
  if (/\bbroadcast/i.test(task)) {
    forms.push("broadcast-compatible inputs");
  }

  return dedupeStrings(forms);
}

function hasEmptyArrayShapeEvidence(task: string): boolean {
  return /\bempty\s+(?:lists?\s*\/\s*)?arrays?\b/i.test(task) ||
    /\bempty\b[\s\S]{0,80}\barrays?\b/i.test(task) ||
    /\barrays?\b[\s\S]{0,80}\bempty\b/i.test(task);
}

function stringifyToolCallArgs(args: Record<string, unknown>): string {
  return Object.values(args)
    .filter((value): value is string => typeof value === "string")
    .join(" ");
}

function formatList(values: readonly string[]): string {
  return values.length > 0 ? values.join(", ") : "(none)";
}

function isString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function dedupeStrings(values: readonly string[]): readonly string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}
