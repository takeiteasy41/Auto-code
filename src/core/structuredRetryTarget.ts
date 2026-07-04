import type { ToolCallStep } from "./protocol.js";
import type { SessionEvent, SessionToolCall } from "../runtime/sessionStore.js";
import {
  findVerificationLikeShellCommandUnit,
  isNarrowDiagnosticShellCommandBeforeDiff,
  isSuspiciousVerificationShellCommandBeforeDiff,
  normalizeShellExecutableSegment,
  splitShellCommandSegments,
  tokenizeShellCommandUnit,
  unwrapShellCommand,
} from "../runtime/verificationLikeShellCommand.js";
import { extractTracebackPythonSymbolsForPath } from "./evidenceShapeMatrix.js";

const STRUCTURED_RETRY_TARGET_MARKER = "WRAPPER_STRUCTURED_RETRY_TARGET_JSON:";
const DIFF_REQUIRED_PREREQUISITES = new Set([
  "create_minimal_write_tool_diff",
  "produce_source_diff_before_verification",
  "inspect_git_diff_name_only",
]);
const DIFF_GATED_VERIFICATION_ACTIONS = new Set([
  "run_verification",
  "run_available_narrow_check",
]);
const DIFF_GATED_FINAL_ACTIONS = new Set([
  "emit_final_summary",
  "report_environment_blocker",
]);
const GIT_DIFF_NAME_ONLY_REQUIRED_ACTION = "inspect_git_diff_name_only";

type StructuredRetryTargetPayload = {
  retry_mode?: unknown;
  primary_repair_target?: unknown;
  must_do_first?: unknown;
  must_not_do?: unknown;
  only_after_diff_exists?: unknown;
};

type StructuredRetryPrimaryRepairTarget = {
  retry_mode?: unknown;
  focus_files?: unknown;
  repair_target?: unknown;
};

type StructuredRetryRepairTarget = {
  path?: unknown;
  file?: unknown;
  function?: unknown;
  implementation_context_reads?: unknown;
};

type StructuredRetryImplementationContextReadPayload = {
  path?: unknown;
  symbol?: unknown;
  target?: unknown;
  body_excerpt?: unknown;
};

type RequiredPythonSymbolRead = {
  path: string;
  symbol: string | null;
};

export type StructuredRetryTargetImplementationContextRead = {
  path: string;
  symbol: string;
  target: string | null;
  bodyExcerpt: string;
};

export type StructuredRetryTargetGate = {
  retryMode: string | null;
  mustDoFirst: readonly string[];
  mustNotDo: readonly string[];
  onlyAfterDiffExists: readonly string[];
  forbidsReadOnlyLoop: boolean;
  requiresDiffBeforeVerification: boolean;
  requiresDiffBeforeFinal: boolean;
  requiresDiffInspectionBeforeVerification: boolean;
  requiresDiffInspectionBeforeFinal: boolean;
  requiredPythonSymbolRead: RequiredPythonSymbolRead | null;
  materializedImplementationContextReads: readonly StructuredRetryTargetImplementationContextRead[];
};

export type StructuredRetryTargetGateViolation = {
  kind: "structured_retry_target_gate";
  action:
    | "verification_before_diff"
    | "verification_before_diff_inspection"
    | "final_before_diff"
    | "final_before_diff_inspection"
    | "read_only_loop_before_diff"
    | "shell_write_before_diff"
    | "write_before_python_symbol_read";
  retryMode: string | null;
  mustDoFirst: readonly string[];
  mustNotDo: readonly string[];
  onlyAfterDiffExists: readonly string[];
  blockedTool: string | null;
  blockedCommand: string | null;
  requiredSymbolPath?: string | null;
  requiredSymbol?: string | null;
  readOnlyToolCallCountBeforeDiff?: number;
  message: string;
};

export type StructuredRetryTargetSymbolReadNormalizationDiagnostic = {
  kind: "structured_retry_target_symbol_read_normalized";
  requiredSymbolPath: string;
  requiredSymbol: string;
  originalArgs: Record<string, unknown>;
  normalizedArgs: Record<string, unknown>;
  message: string;
};

export function extractStructuredRetryTargetGate(
  task: string,
): StructuredRetryTargetGate | null {
  const targetLines = task
    .split(/\r?\n/)
    .filter((line) => line.includes(STRUCTURED_RETRY_TARGET_MARKER));
  if (targetLines.length === 0) {
    return null;
  }

  let parsed: unknown = null;
  for (const targetLine of [...targetLines].reverse()) {
    const serialized = targetLine.slice(
      targetLine.indexOf(STRUCTURED_RETRY_TARGET_MARKER) +
        STRUCTURED_RETRY_TARGET_MARKER.length,
    ).trim();
    if (!serialized) {
      continue;
    }

    try {
      parsed = JSON.parse(serialized);
    } catch {
      continue;
    }

    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      break;
    }
    parsed = null;
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }

  const payload = parsed as StructuredRetryTargetPayload;
  const mustDoFirst = coerceStringArray(payload.must_do_first);
  const mustNotDo = coerceStringArray(payload.must_not_do);
  const onlyAfterDiffExists = coerceStringArray(payload.only_after_diff_exists);
  const primaryRepairTarget = coerceObject<StructuredRetryPrimaryRepairTarget>(
    payload.primary_repair_target,
  );
  const retryMode = coerceOptionalString(payload.retry_mode) ??
    coerceNestedRetryMode(primaryRepairTarget);
  const hasDiffPrerequisite = mustDoFirst.some((action) =>
    DIFF_REQUIRED_PREREQUISITES.has(action)
  );
  const requiresDiffInspection = mustDoFirst.includes(
    GIT_DIFF_NAME_ONLY_REQUIRED_ACTION,
  );
  const forbidsReadOnlyLoop = mustNotDo.includes("read_only_loop");
  const requiresDiffBeforeVerification =
    hasDiffPrerequisite ||
    onlyAfterDiffExists.some((action) =>
      DIFF_GATED_VERIFICATION_ACTIONS.has(action)
    ) ||
    mustNotDo.some((action) =>
      action === "verification_before_edit" ||
      action === "unavailable_verification_before_edit"
    );
  const requiresDiffBeforeFinal =
    hasDiffPrerequisite ||
    onlyAfterDiffExists.some((action) =>
      DIFF_GATED_FINAL_ACTIONS.has(action)
    ) ||
    mustNotDo.includes("final_without_write_tool");
  const requiredPythonSymbolRead = mustDoFirst.includes(
    "reread_exact_python_symbol_body",
  )
    ? extractRequiredPythonSymbolRead(primaryRepairTarget, task)
    : null;
  const materializedImplementationContextReads =
    extractImplementationContextReads(primaryRepairTarget);

  if (
    !retryMode &&
    mustDoFirst.length === 0 &&
    mustNotDo.length === 0 &&
    onlyAfterDiffExists.length === 0
  ) {
    return null;
  }

  return {
    retryMode,
    mustDoFirst,
    mustNotDo,
    onlyAfterDiffExists,
    forbidsReadOnlyLoop,
    requiresDiffBeforeVerification,
    requiresDiffBeforeFinal,
    requiresDiffInspectionBeforeVerification: requiresDiffInspection,
    requiresDiffInspectionBeforeFinal: requiresDiffInspection,
    requiredPythonSymbolRead,
    materializedImplementationContextReads,
  };
}

export function evaluateStructuredRetryTargetToolGate(params: {
  gate: StructuredRetryTargetGate | null;
  step: ToolCallStep;
  hasContentDiff: boolean;
  hasPostEditDiffInspection: boolean;
  consecutiveReadOnlyToolCallsBeforeDiff: number;
  hasRequiredPythonSymbolReadBeforeDiff: boolean;
  allowReadOnlyLoopStepBeforeDiff?: boolean;
}): StructuredRetryTargetGateViolation | null {
  if (!params.gate) {
    return null;
  }

  const command = typeof params.step.args.command === "string"
    ? params.step.args.command.trim()
    : "";

  if (
    params.step.tool === "shell" &&
    command &&
    !params.hasContentDiff &&
    looksLikeWriteIntentShellCommand(command)
  ) {
    return {
      kind: "structured_retry_target_gate",
      action: "shell_write_before_diff",
      retryMode: params.gate.retryMode,
      mustDoFirst: params.gate.mustDoFirst,
      mustNotDo: params.gate.mustNotDo,
      onlyAfterDiffExists: params.gate.onlyAfterDiffExists,
      blockedTool: params.step.tool,
      blockedCommand: command,
      message:
        "Structured retry target blocks write-intent shell commands before a repository edit-tool diff exists. " +
        "Use apply_patch, replace_range, or write_file for the required source change, then inspect the diff before verification.",
    };
  }

  if (params.step.tool === "shell" && command) {
    const verificationLikeShellCommand = isVerificationLikeShellCommand(command);

    if (!params.hasContentDiff && params.gate.requiresDiffBeforeVerification) {
      if (isNarrowDiagnosticShellCommandBeforeDiff(command)) {
        return null;
      }

      if (
        verificationLikeShellCommand ||
        isSuspiciousVerificationShellCommandBeforeDiff(command)
      ) {
        return {
          kind: "structured_retry_target_gate",
          action: "verification_before_diff",
          retryMode: params.gate.retryMode,
          mustDoFirst: params.gate.mustDoFirst,
          mustNotDo: params.gate.mustNotDo,
          onlyAfterDiffExists: params.gate.onlyAfterDiffExists,
          blockedTool: params.step.tool,
          blockedCommand: command,
          message:
            "Structured retry target requires a real source diff before verification. " +
            "Create the required repository edit first, then run the narrow verification command.",
        };
      }
    }
    if (
      verificationLikeShellCommand &&
      params.hasContentDiff &&
      params.gate.requiresDiffInspectionBeforeVerification &&
      !params.hasPostEditDiffInspection
    ) {
      return {
        kind: "structured_retry_target_gate",
        action: "verification_before_diff_inspection",
        retryMode: params.gate.retryMode,
        mustDoFirst: params.gate.mustDoFirst,
        mustNotDo: params.gate.mustNotDo,
        onlyAfterDiffExists: params.gate.onlyAfterDiffExists,
        blockedTool: params.step.tool,
        blockedCommand: command,
        message:
          "Structured retry target requires inspecting `git diff --name-only` after the edit before verification. " +
          "Run the diff inspection first, then continue with the narrow verification command.",
      };
    }
  }

  if (
    !params.hasContentDiff &&
    params.gate.requiredPythonSymbolRead &&
    isRequiredPythonSymbolReadStep(
      params.step,
      params.gate.requiredPythonSymbolRead,
    )
  ) {
    return null;
  }

  if (
    !params.hasContentDiff &&
    params.gate.requiredPythonSymbolRead &&
    !params.hasRequiredPythonSymbolReadBeforeDiff &&
    isPotentialWriteToolStep(params.step)
  ) {
    const requiredSymbolText = params.gate.requiredPythonSymbolRead.symbol
      ? ` using read_file(symbol=${JSON.stringify(params.gate.requiredPythonSymbolRead.symbol)})`
      : " using read_file with a Python symbol";
    return {
      kind: "structured_retry_target_gate",
      action: "write_before_python_symbol_read",
      retryMode: params.gate.retryMode,
      mustDoFirst: params.gate.mustDoFirst,
      mustNotDo: params.gate.mustNotDo,
      onlyAfterDiffExists: params.gate.onlyAfterDiffExists,
      blockedTool: params.step.tool,
      blockedCommand: command || null,
      requiredSymbolPath: params.gate.requiredPythonSymbolRead.path,
      requiredSymbol: params.gate.requiredPythonSymbolRead.symbol,
      message:
        "Structured retry target requires rereading the target Python symbol body before another write. " +
        `Read ${params.gate.requiredPythonSymbolRead.path}${requiredSymbolText}, then apply the local edit.`,
    };
  }

  if (params.hasContentDiff) {
    return null;
  }

  if (
    !params.gate.forbidsReadOnlyLoop ||
    !isReadOnlyToolStep(params.step) ||
    params.allowReadOnlyLoopStepBeforeDiff
  ) {
    return null;
  }

  if (params.consecutiveReadOnlyToolCallsBeforeDiff < 1) {
    return null;
  }

  const requiredSymbolRead = params.gate.requiredPythonSymbolRead;
  const missingRequiredSymbolRead =
    !!requiredSymbolRead && !params.hasRequiredPythonSymbolReadBeforeDiff;
  const requiredSymbolText = missingRequiredSymbolRead
    ? requiredSymbolRead.symbol
      ? ` Use read_file(symbol=${JSON.stringify(requiredSymbolRead.symbol)}) on ${requiredSymbolRead.path}, then apply the local edit.`
      : ` Use read_file with a Python symbol on ${requiredSymbolRead.path}, then apply the local edit.`
    : " Use a repository edit tool now, then inspect or verify after the diff appears.";

  return {
    kind: "structured_retry_target_gate",
    action: "read_only_loop_before_diff",
    retryMode: params.gate.retryMode,
    mustDoFirst: params.gate.mustDoFirst,
    mustNotDo: params.gate.mustNotDo,
    onlyAfterDiffExists: params.gate.onlyAfterDiffExists,
    blockedTool: params.step.tool,
    blockedCommand: command || null,
    readOnlyToolCallCountBeforeDiff:
      params.consecutiveReadOnlyToolCallsBeforeDiff + 1,
    requiredSymbolPath: requiredSymbolRead?.path,
    requiredSymbol: requiredSymbolRead?.symbol,
    message:
      "Structured retry target forbids another read-only tool loop before a real source diff exists. " +
      requiredSymbolText,
  };
}

export function normalizeStructuredRetryTargetRequiredSymbolReadStep(params: {
  gate: StructuredRetryTargetGate | null;
  evidenceShapeMatrix?: {
    siblingSymbols: readonly string[];
    shapeForms: readonly string[];
  } | null;
  step: ToolCallStep;
  hasContentDiff: boolean;
  hasRequiredPythonSymbolReadBeforeDiff: boolean;
}): {
  step: ToolCallStep;
  diagnostic: StructuredRetryTargetSymbolReadNormalizationDiagnostic;
} | null {
  const requiredSymbolRead = params.gate?.requiredPythonSymbolRead;
  if (
    !requiredSymbolRead?.symbol ||
    params.hasContentDiff ||
    params.hasRequiredPythonSymbolReadBeforeDiff ||
    params.step.tool !== "read_file"
  ) {
    return null;
  }

  const requestedPath = typeof params.step.args.path === "string"
    ? normalizeStructuredRetryTargetPath(params.step.args.path)
    : "";
  if (
    !requestedPath ||
    !pathsMatchForStructuredRetryTarget(
      requestedPath,
      requiredSymbolRead.path,
    )
  ) {
    return null;
  }

  if (
    isRequiredPythonSymbolReadStep(
      params.step,
      requiredSymbolRead,
    )
  ) {
    return null;
  }
  if (
    shouldPreserveShapeMatrixParentLineRangeRead({
      step: params.step,
      evidenceShapeMatrix: params.evidenceShapeMatrix ?? null,
    })
  ) {
    return null;
  }

  const normalizedArgs = {
    path: typeof params.step.args.path === "string"
      ? params.step.args.path
      : requiredSymbolRead.path,
    symbol: requiredSymbolRead.symbol,
  };

  return {
    step: {
      ...params.step,
      args: normalizedArgs,
    },
    diagnostic: {
      kind: "structured_retry_target_symbol_read_normalized",
      requiredSymbolPath: requiredSymbolRead.path,
      requiredSymbol: requiredSymbolRead.symbol,
      originalArgs: params.step.args,
      normalizedArgs,
      message:
        "Structured retry target converted a same-file read_file request to the exact required Python symbol body before the first write.",
    },
  };
}

function shouldPreserveShapeMatrixParentLineRangeRead(params: {
  step: ToolCallStep;
  evidenceShapeMatrix: {
    siblingSymbols: readonly string[];
    shapeForms: readonly string[];
  } | null;
}): boolean {
  const matrix = params.evidenceShapeMatrix;
  if (!matrix || (matrix.siblingSymbols.length === 0 && matrix.shapeForms.length < 2)) {
    return false;
  }
  if (typeof params.step.args.symbol === "string" && params.step.args.symbol.trim()) {
    return false;
  }

  const startLine = coercePositiveInteger(params.step.args.startLine);
  const endLine = coercePositiveInteger(params.step.args.endLine);
  if (!startLine || !endLine || endLine < startLine) {
    return false;
  }

  const span = endLine - startLine + 1;
  return span >= 35 && span <= 180;
}

function coercePositiveInteger(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) {
    return value;
  }
  if (typeof value !== "string" || !/^\d+$/.test(value.trim())) {
    return null;
  }
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export function evaluateStructuredRetryTargetFinalGate(params: {
  gate: StructuredRetryTargetGate | null;
  hasContentDiff: boolean;
  hasPostEditDiffInspection: boolean;
}): StructuredRetryTargetGateViolation | null {
  if (
    !params.gate
  ) {
    return null;
  }

  if (!params.hasContentDiff && params.gate.requiresDiffBeforeFinal) {
    return {
      kind: "structured_retry_target_gate",
      action: "final_before_diff",
      retryMode: params.gate.retryMode,
      mustDoFirst: params.gate.mustDoFirst,
      mustNotDo: params.gate.mustNotDo,
      onlyAfterDiffExists: params.gate.onlyAfterDiffExists,
      blockedTool: null,
      blockedCommand: null,
      message:
        "Structured retry target blocked finalization before any real source diff existed. " +
        "Produce the required repository edit first, then summarize or report blockers.",
    };
  }

  if (
    params.hasContentDiff &&
    params.gate.requiresDiffInspectionBeforeFinal &&
    !params.hasPostEditDiffInspection
  ) {
    return {
      kind: "structured_retry_target_gate",
      action: "final_before_diff_inspection",
      retryMode: params.gate.retryMode,
      mustDoFirst: params.gate.mustDoFirst,
      mustNotDo: params.gate.mustNotDo,
      onlyAfterDiffExists: params.gate.onlyAfterDiffExists,
      blockedTool: null,
      blockedCommand: null,
      message:
        "Structured retry target requires inspecting `git diff --name-only` after the edit before finalizing. " +
        "Run the diff inspection first, then summarize or report blockers.",
    };
  }

  return null;
}

function coerceOptionalString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

function coerceObject<T extends object>(value: unknown): T | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  return value as T;
}

function coerceNestedRetryMode(value: unknown): string | null {
  return coerceOptionalString(
    coerceObject<{ retry_mode?: unknown }>(value)?.retry_mode,
  );
}

function coerceStringArray(value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return [...new Set(
    value
      .filter((entry): entry is string => typeof entry === "string")
      .map((entry) => entry.trim())
      .filter(Boolean),
  )];
}

function extractRequiredPythonSymbolRead(
  primaryRepairTarget: StructuredRetryPrimaryRepairTarget | null,
  task: string,
): RequiredPythonSymbolRead | null {
  if (!primaryRepairTarget) {
    return null;
  }

  const repairTarget = coerceObject<StructuredRetryRepairTarget>(
    primaryRepairTarget.repair_target,
  );
  const repairPath = coerceOptionalString(repairTarget?.path) ??
    coerceOptionalString(repairTarget?.file);
  const focusFiles = coerceStringArray(primaryRepairTarget.focus_files);
  const candidatePath = [repairPath, ...focusFiles].find(
    (path): path is string => typeof path === "string" && isPythonPath(path),
  );
  if (!candidatePath) {
    return null;
  }

  return {
    path: normalizeStructuredRetryTargetPath(candidatePath),
    symbol: coerceOptionalString(repairTarget?.function) ??
      inferRequiredPythonSymbolFromTask({
        task,
        path: candidatePath,
      }),
  };
}

function extractImplementationContextReads(
  primaryRepairTarget: StructuredRetryPrimaryRepairTarget | null,
): readonly StructuredRetryTargetImplementationContextRead[] {
  const repairTarget = coerceObject<StructuredRetryRepairTarget>(
    primaryRepairTarget?.repair_target,
  );
  const reads = Array.isArray(repairTarget?.implementation_context_reads)
    ? repairTarget.implementation_context_reads
    : [];
  const result: StructuredRetryTargetImplementationContextRead[] = [];
  const seen = new Set<string>();

  for (const rawRead of reads) {
    const read = coerceObject<StructuredRetryImplementationContextReadPayload>(
      rawRead,
    );
    const path = coerceOptionalString(read?.path);
    const symbol = coerceOptionalString(read?.symbol);
    const bodyExcerpt = coerceOptionalString(read?.body_excerpt);
    if (!path || !symbol || !bodyExcerpt) {
      continue;
    }

    const normalizedPath = normalizeStructuredRetryTargetPath(path);
    const key = `${normalizedPath}\0${symbol}\0${bodyExcerpt}`;
    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    result.push({
      path: normalizedPath,
      symbol,
      target: coerceOptionalString(read?.target),
      bodyExcerpt,
    });
  }

  return result;
}

function inferRequiredPythonSymbolFromTask(params: {
  task: string;
  path: string;
}): string | null {
  const tracebackSymbols = extractTracebackPythonSymbolsForPath(
    params.task,
    params.path,
  );
  return tracebackSymbols.at(-1) ?? null;
}

export function hasRequiredPythonSymbolReadBeforeDiff(
  events: readonly SessionEvent[],
  gate: StructuredRetryTargetGate | null,
): boolean {
  const requiredSymbolRead = gate?.requiredPythonSymbolRead;
  if (!requiredSymbolRead) {
    return false;
  }

  return events.some((event) => {
    const toolCall = event.toolCall;
    if (event.role !== "tool" || !toolCall) {
      return false;
    }

    return doesReadFileCallSatisfyRequiredSymbolRead(
      toolCall,
      requiredSymbolRead,
    );
  });
}

export function findMaterializedRequiredPythonSymbolRead(
  gate: StructuredRetryTargetGate | null,
): StructuredRetryTargetImplementationContextRead | null {
  const requiredSymbolRead = gate?.requiredPythonSymbolRead;
  if (!requiredSymbolRead) {
    return null;
  }

  return gate.materializedImplementationContextReads.find((entry) =>
      doesReadFileCallSatisfyRequiredSymbolRead(
        {
          toolName: "read_file",
          args: {
            path: entry.path,
            symbol: entry.symbol,
        },
      },
      requiredSymbolRead,
    )
    ) ?? null;
}

export function findPendingMaterializedImplementationContextReads(params: {
  gate: StructuredRetryTargetGate | null;
  events: readonly SessionEvent[];
}): readonly StructuredRetryTargetImplementationContextRead[] {
  const reads = params.gate?.materializedImplementationContextReads ?? [];
  if (reads.length === 0) {
    return [];
  }
  return reads.filter((read) =>
    !params.events.some((event) =>
      event.role === "tool" &&
      event.toolCall &&
      doesReadFileCallSatisfyImplementationContextRead(event.toolCall, read)
    )
  );
}

function isVerificationLikeShellCommand(command: string): boolean {
  return findVerificationLikeShellCommandUnit(command) !== null;
}

export function countConsecutiveReadOnlyToolCallsBeforeDiff(
  events: readonly SessionEvent[],
): number {
  let count = 0;

  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event.role !== "tool") {
      continue;
    }

    const toolCall = event.toolCall;
    if (!toolCall) {
      continue;
    }

    if (isPotentialWriteToolCall(toolCall)) {
      break;
    }

    if (isReadOnlyToolCall(toolCall)) {
      count += 1;
      continue;
    }

    break;
  }

  return count;
}

export function hasPostEditDiffInspectionEvidence(
  events: readonly SessionEvent[],
): boolean {
  const currentDiffPaths = collectCurrentWorkspaceDiffPaths(events);
  if (currentDiffPaths.length === 0) {
    return false;
  }
  const latestContentDiffIndex = findLatestCurrentDiffChangeIndex(events);
  if (latestContentDiffIndex < 0) {
    return false;
  }

  for (let index = latestContentDiffIndex + 1; index < events.length; index += 1) {
    const event = events[index];
    const toolCall = event?.toolCall;
    if (toolCall?.toolName !== "shell") {
      continue;
    }
    if (!isSuccessfulShellToolEvent(event)) {
      continue;
    }

    const command = typeof toolCall.args.command === "string"
      ? toolCall.args.command.trim()
      : "";
    if (
      command &&
      looksLikeGitDiffNameOnlyCommand(command) &&
      shellGitDiffNameOnlyOutputIncludesCurrentDiffPath(event, currentDiffPaths)
    ) {
      return true;
    }
  }

  return false;
}

export function hasCurrentWorkspaceContentDiffEvidence(
  events: readonly SessionEvent[],
): boolean {
  return collectCurrentWorkspaceDiffPaths(events).length > 0;
}

function isRequiredPythonSymbolReadStep(
  step: ToolCallStep,
  requiredSymbolRead: RequiredPythonSymbolRead,
): boolean {
  return doesReadFileCallSatisfyRequiredSymbolRead(
    {
      toolName: step.tool,
      args: step.args,
    },
    requiredSymbolRead,
  );
}

function isReadOnlyToolStep(step: ToolCallStep): boolean {
  return isReadOnlyToolCall({
    toolName: step.tool,
    args: step.args,
  });
}

function doesReadFileCallSatisfyRequiredSymbolRead(
  toolCall: SessionToolCall,
  requiredSymbolRead: RequiredPythonSymbolRead,
): boolean {
  if (toolCall.toolName !== "read_file") {
    return false;
  }

  const path = typeof toolCall.args.path === "string"
    ? normalizeStructuredRetryTargetPath(toolCall.args.path)
    : "";
  const symbol = typeof toolCall.args.symbol === "string"
    ? toolCall.args.symbol.trim()
    : "";
  if (!path || !symbol) {
    return false;
  }

  if (!pathsMatchForStructuredRetryTarget(path, requiredSymbolRead.path)) {
    return false;
  }

  if (!requiredSymbolRead.symbol) {
    return true;
  }

  return pythonSymbolRequestMatches(symbol, requiredSymbolRead.symbol);
}

function doesReadFileCallSatisfyImplementationContextRead(
  toolCall: SessionToolCall,
  read: StructuredRetryTargetImplementationContextRead,
): boolean {
  return doesReadFileCallSatisfyRequiredSymbolRead(
    toolCall,
    {
      path: read.path,
      symbol: read.symbol,
    },
  );
}

function isReadOnlyToolCall(toolCall: SessionToolCall): boolean {
  if (READ_ONLY_TOOL_NAMES.has(toolCall.toolName)) {
    return true;
  }

  if (toolCall.toolName !== "shell") {
    return false;
  }

  const command = typeof toolCall.args.command === "string"
    ? toolCall.args.command.trim()
    : "";
  if (!command) {
    return false;
  }

  return !looksLikeWriteIntentShellCommand(command);
}

function isPotentialWriteToolCall(toolCall: SessionToolCall): boolean {
  if (WRITE_TOOL_NAMES.has(toolCall.toolName)) {
    return true;
  }

  if (toolCall.toolName !== "shell") {
    return false;
  }

  const command = typeof toolCall.args.command === "string"
    ? toolCall.args.command.trim()
    : "";
  if (!command) {
    return false;
  }

  return looksLikeWriteIntentShellCommand(command);
}

function isPotentialWriteToolStep(step: ToolCallStep): boolean {
  return isPotentialWriteToolCall({
    toolName: step.tool,
    args: step.args,
  });
}

const READ_ONLY_TOOL_NAMES: ReadonlySet<string> = new Set([
  "read_file",
  "grep",
  "list_files",
  "repo_overview",
  "repo_projects",
  "repo_neighbors",
  "repo_dependency_path",
  "repo_impact",
  "repo_external_dependency",
  "repo_symbols",
  "repo_symbol_graph",
  "repo_symbol_references",
] as const);

const WRITE_TOOL_NAMES: ReadonlySet<string> = new Set([
  "apply_patch",
  "replace_range",
  "write_file",
] as const);

const SHELL_WRITE_INTENT_PATTERNS = [
  /\bwrite_(?:text|bytes)\s*\(/i,
  /\b(?:open|io\.open)\s*\([^)]*,\s*["'][^"']*[wax+][^"']*["'][\s,)]/i,
  /\bwriteFile(?:Sync)?\s*\(/i,
  /\.write\s*\(/i,
  /\.(?:unlink|remove|rmdir)\s*\(/i,
  /\b(?:os\.remove|os\.unlink|os\.rmdir|shutil\.rmtree)\s*\(/i,
  /\b(?:set-content|add-content|out-file|new-item|copy-item|move-item|remove-item)\b/i,
  /\b(?:sed\s+-i|perl\s+-pi|git\s+apply)\b/i,
  /\$\(\s*(?:touch|mv|cp|rm|del|remove-item|truncate|tee)\b[\s\S]*\s\S+\.(?:py|pyi|js|jsx|ts|tsx|json|md|txt|toml|ya?ml|ini|cfg|css|scss|html|java|go|rs|c|cc|cpp|h|hpp|cs|rb|php)\b/i,
  /`\s*(?:touch|mv|cp|rm|del|remove-item|truncate|tee)\b[\s\S]*\s\S+\.(?:py|pyi|js|jsx|ts|tsx|json|md|txt|toml|ya?ml|ini|cfg|css|scss|html|java|go|rs|c|cc|cpp|h|hpp|cs|rb|php)\b/i,
  /(?:^|[^<])(?:>>|>|1>|1>>)\s*(?!&)\S+\.(?:py|pyi|js|jsx|ts|tsx|json|md|txt|toml|ya?ml|ini|cfg|css|scss|html|java|go|rs|c|cc|cpp|h|hpp|cs|rb|php)\b/i,
] as const;
const SOURCE_MUTATION_COMMAND_PATTERN =
  /^(?:touch|mv|cp|rm|del|remove-item|truncate|tee)\b[\s\S]*\s\S+\.(?:py|pyi|js|jsx|ts|tsx|json|md|txt|toml|ya?ml|ini|cfg|css|scss|html|java|go|rs|c|cc|cpp|h|hpp|cs|rb|php)\b/i;

const GIT_DIFF_NAME_ONLY_PATTERN = /\bgit(?:\.exe)?\b[\s\S]*\bdiff\b[\s\S]*--name-only\b/i;

function looksLikeWriteIntentShellCommand(command: string): boolean {
  if (SHELL_WRITE_INTENT_PATTERNS.some((pattern) => pattern.test(command))) {
    return true;
  }

  return collectPosixWriteIntentShellCandidates(command)
    .some((candidate) => SOURCE_MUTATION_COMMAND_PATTERN.test(candidate));
}

function collectPosixWriteIntentShellCandidates(
  command: string,
  depth = 0,
): readonly string[] {
  const normalizedShell = unwrapShellCommand(command.trim());
  const candidates = [
    command,
    normalizedShell,
    ...splitShellCommandSegments(command),
    ...splitShellCommandSegments(normalizedShell),
  ]
    .map((candidate) => normalizeShellExecutableSegment(candidate.trim()))
    .filter(Boolean);

  if (depth >= 3) {
    return candidates;
  }

  const expanded: string[] = [...candidates];
  for (const candidate of candidates) {
    const unwrappedShell = unwrapShellCommand(candidate);
    if (unwrappedShell && unwrappedShell !== candidate) {
      expanded.push(
        unwrappedShell,
        ...collectPosixWriteIntentShellCandidates(unwrappedShell, depth + 1),
      );
    }

    const unwrappedExecutable =
      unwrapPosixWriteIntentShellWrapperExecutable(candidate);
    if (unwrappedExecutable) {
      expanded.push(
        unwrappedExecutable,
        ...collectPosixWriteIntentShellCandidates(
          unwrappedExecutable,
          depth + 1,
        ),
      );
    }
  }

  return expanded.filter((candidate, index, allCandidates) =>
    allCandidates.indexOf(candidate) === index
  );
}

function unwrapPosixWriteIntentShellWrapperExecutable(
  command: string,
): string | null {
  const tokens = tokenizeShellCommandUnit(command);
  if (tokens.length < 2) {
    return null;
  }

  const executable = normalizeShellExecutableName(tokens[0]!);
  if (executable === "env") {
    return unwrapEnvWrappedShellCommand(tokens);
  }

  if (executable === "command") {
    return unwrapCommandBuiltinWrappedShellCommand(tokens);
  }

  if (executable === "timeout") {
    return unwrapTimeoutWrappedShellCommand(tokens);
  }

  if (executable === "nohup") {
    return joinShellCommandTokens(tokens, tokens[1] === "--" ? 2 : 1);
  }

  if (executable === "nice") {
    return unwrapNiceWrappedShellCommand(tokens);
  }

  if (executable === "exec") {
    return unwrapExecWrappedShellCommand(tokens);
  }

  if (executable === "time") {
    return unwrapTimeWrappedShellCommand(tokens);
  }

  if (executable === "stdbuf") {
    return unwrapStdbufWrappedShellCommand(tokens);
  }

  if (executable === "xvfb-run") {
    return unwrapXvfbRunWrappedShellCommand(tokens);
  }

  if (executable === "poetry" || executable === "uv" || executable === "pipenv") {
    return unwrapRunSubcommandWrappedShellCommand(tokens);
  }

  return null;
}

function unwrapEnvWrappedShellCommand(tokens: readonly string[]): string | null {
  let commandIndex = 1;

  while (commandIndex < tokens.length) {
    const token = tokens[commandIndex]!;

    if (token === "--") {
      commandIndex += 1;
      break;
    }

    if (
      token === "-u" ||
      token === "--unset" ||
      token === "-C" ||
      token === "--chdir"
    ) {
      commandIndex += 2;
      continue;
    }

    if (
      token.startsWith("--unset=") ||
      token.startsWith("--chdir=") ||
      isShellEnvironmentAssignmentToken(token)
    ) {
      commandIndex += 1;
      continue;
    }

    if (token.startsWith("-")) {
      commandIndex += 1;
      continue;
    }

    break;
  }

  return joinShellCommandTokens(tokens, commandIndex);
}

function unwrapCommandBuiltinWrappedShellCommand(
  tokens: readonly string[],
): string | null {
  let commandIndex = 1;

  while (commandIndex < tokens.length) {
    const token = tokens[commandIndex]!;

    if (token === "--") {
      commandIndex += 1;
      break;
    }

    if (token === "-p") {
      commandIndex += 1;
      continue;
    }

    break;
  }

  return joinShellCommandTokens(tokens, commandIndex);
}

function unwrapTimeoutWrappedShellCommand(
  tokens: readonly string[],
): string | null {
  let durationIndex = 1;

  while (durationIndex < tokens.length) {
    const token = tokens[durationIndex]!;

    if (token === "--") {
      durationIndex += 1;
      break;
    }

    if (
      token === "-s" ||
      token === "--signal" ||
      token === "-k" ||
      token === "--kill-after"
    ) {
      durationIndex += 2;
      continue;
    }

    if (
      token.startsWith("--signal=") ||
      token.startsWith("--kill-after=")
    ) {
      durationIndex += 1;
      continue;
    }

    if (token.startsWith("-")) {
      durationIndex += 1;
      continue;
    }

    break;
  }

  return joinShellCommandTokens(tokens, durationIndex + 1);
}

function unwrapNiceWrappedShellCommand(tokens: readonly string[]): string | null {
  let commandIndex = 1;

  while (commandIndex < tokens.length) {
    const token = tokens[commandIndex]!;

    if (token === "--") {
      commandIndex += 1;
      break;
    }

    if (token === "-n" || token === "--adjustment") {
      commandIndex += 2;
      continue;
    }

    if (/^--adjustment=/.test(token) || /^-\d+$/.test(token)) {
      commandIndex += 1;
      continue;
    }

    break;
  }

  return joinShellCommandTokens(tokens, commandIndex);
}

function unwrapExecWrappedShellCommand(tokens: readonly string[]): string | null {
  let commandIndex = 1;

  while (commandIndex < tokens.length) {
    const token = tokens[commandIndex]!;

    if (token === "--") {
      commandIndex += 1;
      break;
    }

    if (token === "-a") {
      commandIndex += 2;
      continue;
    }

    if (token === "-c" || token === "-l") {
      commandIndex += 1;
      continue;
    }

    break;
  }

  return joinShellCommandTokens(tokens, commandIndex);
}

function unwrapTimeWrappedShellCommand(tokens: readonly string[]): string | null {
  return joinShellCommandTokens(
    tokens,
    skipShellWrapperOptions(
      tokens,
      1,
      new Set(["-f", "--format", "-o", "--output"]),
    ),
  );
}

function unwrapStdbufWrappedShellCommand(
  tokens: readonly string[],
): string | null {
  return joinShellCommandTokens(
    tokens,
    skipShellWrapperOptions(
      tokens,
      1,
      new Set(["-i", "-o", "-e", "--input", "--output", "--error"]),
    ),
  );
}

function unwrapXvfbRunWrappedShellCommand(
  tokens: readonly string[],
): string | null {
  let commandIndex = 1;
  const optionsWithValue = new Set([
    "-e",
    "-f",
    "-n",
    "-p",
    "-s",
    "--auth-file",
    "--error-file",
    "--server-args",
    "--server-num",
  ]);

  while (commandIndex < tokens.length) {
    const token = tokens[commandIndex]!;

    if (token === "--") {
      commandIndex += 1;
      break;
    }

    if (optionsWithValue.has(token)) {
      commandIndex += 2;
      continue;
    }

    if (
      token.startsWith("--auth-file=") ||
      token.startsWith("--error-file=") ||
      token.startsWith("--server-args=") ||
      token.startsWith("--server-num=")
    ) {
      commandIndex += 1;
      continue;
    }

    if (token.startsWith("-")) {
      commandIndex += 1;
      continue;
    }

    break;
  }

  return joinShellCommandTokens(tokens, commandIndex);
}

function unwrapRunSubcommandWrappedShellCommand(
  tokens: readonly string[],
): string | null {
  const runIndex = tokens.findIndex((token) => token === "run");
  if (runIndex < 1) {
    return null;
  }

  let commandIndex = runIndex + 1;
  if (tokens[commandIndex] === "--") {
    commandIndex += 1;
  }

  return joinShellCommandTokens(tokens, commandIndex);
}

function skipShellWrapperOptions(
  tokens: readonly string[],
  startIndex: number,
  optionsWithValue: ReadonlySet<string>,
): number {
  let commandIndex = startIndex;

  while (commandIndex < tokens.length) {
    const token = tokens[commandIndex]!;

    if (token === "--") {
      return commandIndex + 1;
    }

    if (optionsWithValue.has(token)) {
      commandIndex += 2;
      continue;
    }

    const optionName = token.split("=", 1)[0]!;
    if (optionsWithValue.has(optionName)) {
      commandIndex += 1;
      continue;
    }

    if (token.startsWith("-")) {
      commandIndex += 1;
      continue;
    }

    break;
  }

  return commandIndex;
}

function joinShellCommandTokens(
  tokens: readonly string[],
  startIndex: number,
): string | null {
  const command = tokens.slice(startIndex).join(" ").trim();
  return command.length > 0 ? command : null;
}

function normalizeShellExecutableName(token: string): string {
  const normalizedPath = token.replace(/\\/g, "/").toLowerCase();
  return (normalizedPath.split("/").pop() ?? normalizedPath).replace(/\.exe$/, "");
}

function isShellEnvironmentAssignmentToken(token: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*=/.test(token);
}

function looksLikeGitDiffNameOnlyCommand(command: string): boolean {
  const normalized = unwrapShellCommand(command.trim());
  if (!normalized) {
    return false;
  }

  return splitShellCommandSegments(normalized)
    .map((segment) => normalizeShellExecutableSegment(segment))
    .filter(Boolean)
    .some((segment) => GIT_DIFF_NAME_ONLY_PATTERN.test(segment));
}

function pathsMatchForStructuredRetryTarget(left: string, right: string): boolean {
  if (left === right) {
    return true;
  }

  return left.endsWith(`/${right}`) || right.endsWith(`/${left}`);
}

function pythonSymbolRequestMatches(
  observedSymbol: string,
  requiredSymbol: string,
): boolean {
  if (observedSymbol === requiredSymbol) {
    return true;
  }
  if (observedSymbol.endsWith(`.${requiredSymbol}`)) {
    return true;
  }
  if (requiredSymbol.endsWith(`.${observedSymbol}`)) {
    return true;
  }

  const observedLeaf = observedSymbol.split(".").at(-1);
  const requiredLeaf = requiredSymbol.split(".").at(-1);
  return Boolean(observedLeaf && requiredLeaf && observedLeaf === requiredLeaf);
}

function normalizeStructuredRetryTargetPath(path: string): string {
  return path.replace(/\\/g, "/").trim();
}

function isPythonPath(path: string): boolean {
  return normalizeStructuredRetryTargetPath(path).toLowerCase().endsWith(".py");
}

function collectCurrentWorkspaceDiffPaths(
  events: readonly SessionEvent[],
): readonly string[] {
  const states = collectWorkspaceDiffStates(events);
  return [...states.entries()]
    .filter(([, state]) => state.baselineBeforeContent !== state.currentAfterContent)
    .map(([path]) => path)
    .sort((left, right) => left.localeCompare(right));
}

function findLatestCurrentDiffChangeIndex(events: readonly SessionEvent[]): number {
  const states = collectWorkspaceDiffStates(events);
  let latestIndex = -1;

  for (const state of states.values()) {
    if (state.baselineBeforeContent === state.currentAfterContent) {
      continue;
    }
    latestIndex = Math.max(latestIndex, state.lastChangedEventIndex);
  }

  return latestIndex;
}

function collectWorkspaceDiffStates(
  events: readonly SessionEvent[],
): Map<string, {
  baselineBeforeContent: string | null;
  currentAfterContent: string | null;
  lastChangedEventIndex: number;
}> {
  const states = new Map<string, {
    baselineBeforeContent: string | null;
    currentAfterContent: string | null;
    lastChangedEventIndex: number;
  }>();

  events.forEach((event, eventIndex) => {
    const ledgerEntry = event.changeLedgerEntry;
    if (!ledgerEntry || ledgerEntry.kind === "shell" || ledgerEntry.kind === "verification") {
      return;
    }

    for (const fileChange of ledgerEntry.fileChanges) {
      if (fileChange.afterContent === fileChange.beforeContent) {
        continue;
      }

      const existing = states.get(fileChange.path);
      if (!existing) {
        states.set(fileChange.path, {
          baselineBeforeContent: fileChange.beforeContent,
          currentAfterContent: fileChange.afterContent,
          lastChangedEventIndex: eventIndex,
        });
        continue;
      }

      existing.currentAfterContent = fileChange.afterContent;
      existing.lastChangedEventIndex = eventIndex;
    }
  });

  return states;
}

function shellGitDiffNameOnlyOutputIncludesCurrentDiffPath(
  event: SessionEvent,
  currentDiffPaths: readonly string[],
): boolean {
  const stdout = extractShellStdout(event.content);
  if (!stdout) {
    return false;
  }
  const reportedPaths = stdout
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/\\/g, "/"))
    .filter((line) => line.length > 0 && line != "(empty)");
  if (reportedPaths.length === 0) {
    return false;
  }

  const currentPaths = new Set(
    currentDiffPaths.map((path) => path.replace(/\\/g, "/")),
  );
  return reportedPaths.some((path) => currentPaths.has(path));
}

function extractShellStdout(content: string): string {
  const stdoutMatch = content.match(/\nSTDOUT:\n([\s\S]*?)(?:\n\nSTDERR:\n|$)/);
  if (stdoutMatch?.[1]) {
    return stdoutMatch[1].trim();
  }

  const commandBodyMatch = content.match(
    /\nCOMMAND:\n[^\r\n]+\r?\n\r?\n([\s\S]+)$/);
  return commandBodyMatch?.[1]?.trim() ?? "";
}

function isSuccessfulShellToolEvent(event: SessionEvent): boolean {
  if (typeof event.toolResultOk === "boolean") {
    return event.toolResultOk;
  }

  const executionStatus = event.changeLedgerEntry?.executionStatus;
  if (executionStatus) {
    return executionStatus === "succeeded";
  }

  return !/\r?\nERROR:\r?\n/i.test(event.content);
}
