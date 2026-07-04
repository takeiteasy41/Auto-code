import { spawnSync } from "node:child_process";

type PythonFunctionRange = {
  name: string;
  qualifiedName: string;
  startLine: number;
  headerLine: number;
  endLine: number;
  indent: number;
  parameterNames: readonly string[];
};

type TripleQuoteState = {
  delimiter: `'''` | `"""`;
};

type PythonEditSafetyFailure = {
  kind: "python_edit_safety_violation";
  reason:
    | "unsafe_implementation_boundary_hunk"
    | "unsafe_existing_python_full_write"
    | "removed_local_assignment_with_later_use"
    | "rewrote_local_assignment_cluster"
    | "unresolved_replacement_names"
    | "shape_matrix_early_return_before_postprocessing"
    | "introduced_python_syntax_error"
    | "python_syntax_preflight_unavailable";
  path: string;
  startLine: number;
  endLine: number;
  message: string;
  functionName?: string;
  names?: readonly string[];
  removedLines?: readonly number[];
};

type PythonSyntaxErrorInfo = {
  message: string;
  lineNumber: number | null;
  offset: number | null;
  sourceLine: string;
};

type PythonSyntaxCheckResult =
  | { available: false }
  | { available: true; error: PythonSyntaxErrorInfo | null };

type PythonEditSafetyResult =
  | { ok: true }
  | { ok: false; message: string; diagnostics: readonly PythonEditSafetyFailure[] };

const SIMPLE_LOCAL_ASSIGNMENT_PATTERN =
  /^(?<indent>\s+)(?<name>[A-Za-z_][A-Za-z0-9_]*)\s*(?::[^=\n]+)?\s*(?:=|\+=|-=|\*=|\/=|\/\/=|%=|\|=|&=|\^=|>>=|<<=)/;
const PYTHON_DEFINITION_PATTERN =
  /^\s*(?:async\s+def|def|class)\s+[A-Za-z_][A-Za-z0-9_]*/;
const PYTHON_FOR_TARGET_PATTERN =
  /^\s*for\s+(?<name>[A-Za-z_][A-Za-z0-9_]*)\s+in\b/;
const PYTHON_LEADING_STRING_LITERAL_PATTERN =
  /^(?:[rRuUbBfF]{1,2})?(?<delimiter>'''|"""|'|")/;
const PYTHON_INLINE_STRING_PATTERN =
  /(?:[rRuUbBfF]{1,2})?(?:'''[^]*?'''|"""[^]*?"""|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")/g;
const PYTHON_CONTROL_FLOW_HEADER_PATTERN =
  /^\s*(?:if|elif|else|for|while|try|except|finally|with)\b.*:\s*$/;
const PYTHON_KEYWORDS = new Set([
  "and", "as", "assert", "async", "await", "break", "class", "continue",
  "def", "del", "elif", "else", "except", "False", "finally", "for",
  "from", "global", "if", "import", "in", "is", "lambda", "None",
  "nonlocal", "not", "or", "pass", "raise", "return", "True", "try",
  "while", "with", "yield",
]);
const PYTHON_BUILTIN_NAMES = new Set([
  "abs", "all", "any", "ArithmeticError", "AssertionError", "AttributeError",
  "BaseException", "bool", "BrokenPipeError", "BufferError", "bytes",
  "ChildProcessError", "classmethod", "ConnectionAbortedError",
  "ConnectionError", "ConnectionRefusedError", "ConnectionResetError",
  "dict", "enumerate", "EnvironmentError", "EOFError", "Exception", "False",
  "FileExistsError", "FileNotFoundError", "filter", "float", "GeneratorExit",
  "ImportError", "IndexError", "int", "InterruptedError", "isinstance",
  "iter", "KeyError", "KeyboardInterrupt", "len", "list", "LookupError",
  "map", "max", "MemoryError", "min", "ModuleNotFoundError", "NameError",
  "next", "None", "NotADirectoryError", "NotImplementedError", "object",
  "open", "OSError", "OverflowError", "PermissionError", "print", "property",
  "range", "RecursionError", "ReferenceError", "repr", "reversed",
  "RuntimeError", "set", "setattr", "slice", "sorted", "staticmethod",
  "StopAsyncIteration", "StopIteration", "str", "sum", "super", "SyntaxError",
  "SystemError", "SystemExit", "True", "tuple", "TypeError", "UnboundLocalError",
  "UnicodeDecodeError", "UnicodeEncodeError", "UnicodeError",
  "UnicodeTranslateError", "UserWarning", "ValueError", "Warning",
  "ZeroDivisionError", "zip",
]);
const PYTHON_SYNTAX_CHECK_SCRIPT = [
  "import ast",
  "import json",
  "import sys",
  "source = sys.stdin.read()",
  "filename = sys.argv[1]",
  "try:",
  "    ast.parse(source, filename=filename)",
  "except SyntaxError as exc:",
  "    print(json.dumps({",
  "        'message': str(exc.msg or 'invalid syntax'),",
  "        'lineNumber': exc.lineno,",
  "        'offset': exc.offset,",
  "        'sourceLine': (exc.text or '').rstrip('\\n'),",
  "    }))",
  "    raise SystemExit(3)",
].join("\n");
const PYTHON_SYNTAX_COMMAND_CANDIDATES = [
  ["python"],
  ["py", "-3"],
] as const;

let cachedPythonSyntaxCommand:
  | (readonly [string, ...string[]])
  | null
  | undefined;

export function validatePythonEdit(params: {
  requestedPath: string;
  original: string;
  next: string;
  startLine: number;
  endLine: number;
  replacementContent: string;
}): PythonEditSafetyResult {
  if (!isLikelyPythonSourcePath(params.requestedPath)) {
    return { ok: true };
  }
  const isPythonImplementationPath = isLikelyPythonImplementationPath(
    params.requestedPath,
  );

  const lines = params.original.split(/\r?\n/);
  const replacementLines = params.replacementContent.split(/\r?\n/);
  const changedSpan = Math.max(
    Math.max(params.endLine - params.startLine + 1, 0),
    replacementLines.length,
  );
  const touchedLines = lines.slice(
    Math.max(params.startLine - 1, 0),
    Math.min(params.endLine, lines.length),
  );
  const touchesDefinition = touchedLines.some((line) =>
    PYTHON_DEFINITION_PATTERN.test(line)
  );
  const touchesDocstring = touchedLines.some((line) =>
    line.includes(`"""`) || line.includes(`'''`)
  );
  const onlyTouchesUnchangedLeadingDefinition =
    hasOnlyUnchangedLeadingDefinitionBoundary({
      touchedLines,
      replacementLines,
    });

  if (isPythonImplementationPath) {
    if (
      changedSpan >= 80 ||
      (
        (
          (touchesDefinition && !onlyTouchesUnchangedLeadingDefinition) ||
          touchesDocstring
        ) &&
        changedSpan >= 12
      )
    ) {
      const signals: string[] = [`span=${changedSpan}`];
      if (touchesDefinition) {
        signals.push("touches_def_class");
      }
      if (touchesDocstring) {
        signals.push("touches_docstring");
      }
      const message =
        `Python boundary safety check failed for ${params.requestedPath}: ` +
        `the requested edit range ${params.startLine}-${params.endLine} is too broad for a Python implementation change (${signals.join(", ")}). ` +
        "Reread the exact function or method body and retry with a smaller body-local edit.";
      return {
        ok: false,
        message,
        diagnostics: [
          {
            kind: "python_edit_safety_violation",
            reason: "unsafe_implementation_boundary_hunk",
            path: params.requestedPath,
            startLine: params.startLine,
            endLine: params.endLine,
            message,
          },
        ],
      };
    }

    const shapeMatrixEarlyReturnFailure =
      detectShapeMatrixEarlyReturnBeforePostprocessingFailure(params);
    if (shapeMatrixEarlyReturnFailure) {
      return {
        ok: false,
        message: shapeMatrixEarlyReturnFailure.message,
        diagnostics: [shapeMatrixEarlyReturnFailure],
      };
    }

    const assignmentFailure = detectRemovedLocalAssignmentFailure(params);
    if (assignmentFailure) {
      return {
        ok: false,
        message: assignmentFailure.message,
        diagnostics: [assignmentFailure],
      };
    }

    const unresolvedNameFailure = detectUnresolvedReplacementNameFailure(params);
    if (unresolvedNameFailure) {
      return {
        ok: false,
        message: unresolvedNameFailure.message,
        diagnostics: [unresolvedNameFailure],
      };
    }

  }

  const syntaxFailure = detectIntroducedPythonSyntaxFailure(params);
  if (syntaxFailure) {
    return {
      ok: false,
      message: syntaxFailure.message,
      diagnostics: [syntaxFailure],
    };
  }

  return {
    ok: true,
  };
}

function hasOnlyUnchangedLeadingDefinitionBoundary(params: {
  touchedLines: readonly string[];
  replacementLines: readonly string[];
}): boolean {
  const touchedDefinitionIndexes = collectDefinitionLineIndexes(
    params.touchedLines,
  );
  const replacementDefinitionIndexes = collectDefinitionLineIndexes(
    params.replacementLines,
  );
  if (
    touchedDefinitionIndexes.length !== 1 ||
    replacementDefinitionIndexes.length !== 1 ||
    touchedDefinitionIndexes[0] !== 0 ||
    replacementDefinitionIndexes[0] !== 0
  ) {
    return false;
  }

  const originalHeader = params.touchedLines[0]?.trimEnd() ?? "";
  const replacementHeader = params.replacementLines[0]?.trimEnd() ?? "";
  return originalHeader === replacementHeader;
}

function collectDefinitionLineIndexes(lines: readonly string[]): readonly number[] {
  const indexes: number[] = [];
  lines.forEach((line, index) => {
    if (PYTHON_DEFINITION_PATTERN.test(line)) {
      indexes.push(index);
    }
  });
  return indexes;
}

export function validatePythonWrite(params: {
  requestedPath: string;
  original: string | null;
  next: string;
}): PythonEditSafetyResult {
  if (!isLikelyPythonSourcePath(params.requestedPath)) {
    return { ok: true };
  }
  const isPythonImplementationPath = isLikelyPythonImplementationPath(
    params.requestedPath,
  );

  if (params.original !== null) {
    if (params.original === params.next) {
      return { ok: true };
    }
    if (isPythonImplementationPath) {
      const message =
        `Python boundary safety check failed for ${params.requestedPath}: ` +
        "overwriting an existing Python implementation file with write_file is unsafe. " +
        "Reread the exact Python symbol body and use replace_range or apply_patch for a smaller edit instead.";
      return {
        ok: false,
        message,
        diagnostics: [
          {
            kind: "python_edit_safety_violation",
            reason: "unsafe_existing_python_full_write",
            path: params.requestedPath,
            startLine: 1,
            endLine: Math.max(1, params.next.split(/\r?\n/).length),
            message,
          },
        ],
      };
    }
  }

  const syntaxCheck = runPythonSyntaxCheck(params.next, params.requestedPath);
  if (!syntaxCheck.available) {
    return {
      ok: false,
      message: buildPythonSyntaxPreflightUnavailableMessage(params.requestedPath),
      diagnostics: [
        buildPythonSyntaxPreflightUnavailableFailure({
          requestedPath: params.requestedPath,
          startLine: 1,
          endLine: Math.max(1, params.next.split(/\r?\n/).length),
        }),
      ],
    };
  }
  if (!syntaxCheck.error) {
    return { ok: true };
  }

  const failure = buildPythonSyntaxFailure({
    requestedPath: params.requestedPath,
    startLine: 1,
    endLine: Math.max(1, params.next.split(/\r?\n/).length),
    error: syntaxCheck.error,
  });
  return {
    ok: false,
    message: failure.message,
    diagnostics: [failure],
  };
}

function detectRemovedLocalAssignmentFailure(params: {
  requestedPath: string;
  original: string;
  next: string;
  startLine: number;
  endLine: number;
}): PythonEditSafetyFailure | null {
  const originalFunctions = collectPythonFunctionRanges(params.original);
  const nextFunctions = collectPythonFunctionRanges(params.next);
  const overlappingFunctions = originalFunctions.filter((range) =>
    params.startLine <= range.endLine && params.endLine >= range.startLine
  );
  if (overlappingFunctions.length === 0) {
    return null;
  }

  for (const originalFunction of overlappingFunctions) {
    const nextFunction = nextFunctions.find((range) =>
      range.qualifiedName === originalFunction.qualifiedName
    );
    if (!nextFunction) {
      continue;
    }

    const originalFunctionLines = sliceLines(
      params.original,
      originalFunction.startLine,
      originalFunction.endLine,
    );
    const nextFunctionLines = sliceLines(
      params.next,
      nextFunction.startLine,
      nextFunction.endLine,
    );
    const touchedFunctionStart = Math.max(params.startLine, originalFunction.startLine);
    const touchedFunctionEnd = Math.min(params.endLine, originalFunction.endLine);
    const removedAssignments = collectRemovedLocalAssignments({
      lines: originalFunctionLines,
      functionStartLine: originalFunction.startLine,
      functionIndent: originalFunction.indent,
      touchedStartLine: touchedFunctionStart,
      touchedEndLine: touchedFunctionEnd,
    });
    if (removedAssignments.length === 0) {
      continue;
    }

    const flaggedAssignments = removedAssignments.filter((assignment) => {
      if (!hasLaterUseBeforeReassignment({
        lines: originalFunctionLines,
        functionStartLine: originalFunction.startLine,
        assignment,
      })) {
        return false;
      }

      return hasLoadBeforeAssignment({
        lines: nextFunctionLines,
        functionStartLine: nextFunction.startLine,
        functionHeaderLine: nextFunction.headerLine,
        assignmentName: assignment.name,
      });
    });
    if (flaggedAssignments.length === 0) {
      continue;
    }

    const flaggedNames = [...new Set(flaggedAssignments.map((assignment) => assignment.name))].sort();
    const removedLines = flaggedAssignments
      .map((assignment) => assignment.lineNumber)
      .sort((left, right) => left - right);
    const cluster =
      flaggedNames.length >= 2 &&
      removedLines.length >= 2 &&
      removedLines[removedLines.length - 1]! - removedLines[0]! <= 6;
    const message =
      `Python boundary safety check failed for ${params.requestedPath}: ` +
      `replacing lines ${params.startLine}-${params.endLine} in ${originalFunction.qualifiedName} would remove local assignment` +
      `${flaggedNames.length === 1 ? "" : "s"} still used later (${flaggedNames.join(", ")}). ` +
      (cluster
        ? "Keep the local setup-assignment cluster in place and edit the smallest downstream branch or return logic instead."
        : "Keep the local setup assignment in place and edit the smallest downstream branch or return logic instead.") +
      " Reread the exact Python symbol body before retrying.";

    return {
      kind: "python_edit_safety_violation",
      reason: cluster
        ? "rewrote_local_assignment_cluster"
        : "removed_local_assignment_with_later_use",
      path: params.requestedPath,
      startLine: params.startLine,
      endLine: params.endLine,
      functionName: originalFunction.qualifiedName,
      names: flaggedNames,
      removedLines,
      message,
    };
  }

  return null;
}

function detectUnresolvedReplacementNameFailure(params: {
  requestedPath: string;
  original: string;
  startLine: number;
  endLine: number;
  replacementContent: string;
}): PythonEditSafetyFailure | null {
  const originalFunctions = collectPythonFunctionRanges(params.original);
  const overlappingFunction = findInnermostOverlappingPythonFunction({
    functions: originalFunctions,
    startLine: params.startLine,
    endLine: params.endLine,
  });
  if (!overlappingFunction) {
    return null;
  }

  const availableNames = new Set<string>([
    ...overlappingFunction.parameterNames,
    ...collectEnclosingFunctionScopeNames({
      source: params.original,
      functions: originalFunctions,
      functionRange: overlappingFunction,
    }),
    ...collectPriorFunctionAssignedNames({
      source: params.original,
      functionRange: overlappingFunction,
      beforeLine: params.startLine,
    }),
    ...collectModuleGlobalNames(params.original),
    ...PYTHON_BUILTIN_NAMES,
  ]);
  const replacementLines = params.replacementContent.split(/\r?\n/);
  const assignedInReplacement = new Set<string>();
  const unresolvedNames = new Set<string>();

  for (const rawLine of replacementLines) {
    const stripped = stripPythonInlineComment(rawLine);
    const assignedName = matchAssignedName(stripped);
    if (assignedName) {
      assignedInReplacement.add(assignedName);
    }
    const forTargetName = matchForTargetName(stripped);
    if (forTargetName) {
      assignedInReplacement.add(forTargetName);
    }
    for (const comprehensionTargetName of collectComprehensionTargetNames(stripped)) {
      assignedInReplacement.add(comprehensionTargetName);
    }
    for (const definitionHeaderName of collectDefinitionHeaderDeclaredNames(stripped)) {
      assignedInReplacement.add(definitionHeaderName);
    }
    for (const keywordArgumentName of collectKeywordArgumentLabelNames(stripped)) {
      assignedInReplacement.add(keywordArgumentName);
    }

    for (const token of collectBareNameTokens(stripped)) {
      if (PYTHON_KEYWORDS.has(token)) {
        continue;
      }
      if (availableNames.has(token) || assignedInReplacement.has(token)) {
        continue;
      }
      unresolvedNames.add(token);
    }
  }

  if (unresolvedNames.size === 0) {
    return null;
  }

  const sortedNames = [...unresolvedNames].sort();
  const message =
    `Python boundary safety check failed for ${params.requestedPath}: ` +
    `the replacement for lines ${params.startLine}-${params.endLine} in ${overlappingFunction.qualifiedName} introduces name` +
    `${sortedNames.length === 1 ? "" : "s"} not available in the current function scope (${sortedNames.join(", ")}). ` +
    "Reread the exact Python symbol body and keep the edit inside the intended existing block instead of pasting code from a neighboring function.";
  return {
    kind: "python_edit_safety_violation",
    reason: "unresolved_replacement_names",
    path: params.requestedPath,
    startLine: params.startLine,
    endLine: params.endLine,
    functionName: overlappingFunction.qualifiedName,
    names: sortedNames,
    message,
  };
}

function detectShapeMatrixEarlyReturnBeforePostprocessingFailure(params: {
  requestedPath: string;
  original: string;
  next: string;
  startLine: number;
  endLine: number;
}): PythonEditSafetyFailure | null {
  const originalFunctions = collectPythonFunctionRanges(params.original);
  const nextFunctions = collectPythonFunctionRanges(params.next);
  const overlappingFunctions = originalFunctions.filter((range) =>
    params.startLine <= range.endLine && params.endLine >= range.startLine
  );
  if (overlappingFunctions.length === 0) {
    return null;
  }

  for (const originalFunction of overlappingFunctions) {
    const nextFunction = nextFunctions.find((range) =>
      range.qualifiedName === originalFunction.qualifiedName
    );
    if (!nextFunction) {
      continue;
    }

    const originalFunctionLines = sliceLines(
      params.original,
      originalFunction.startLine,
      originalFunction.endLine,
    );
    if (!looksLikeShapeMatrixPostProcessingFunction(originalFunctionLines)) {
      continue;
    }

    const nextFunctionLines = sliceLines(
      params.next,
      nextFunction.startLine,
      nextFunction.endLine,
    );
    const originalFirstPostProcessingIndex =
      findFirstShapeOutputPostProcessingLineIndex(originalFunctionLines);
    const nextFirstPostProcessingIndex =
      findFirstShapeOutputPostProcessingLineIndex(nextFunctionLines);
    if (
      originalFirstPostProcessingIndex === null ||
      nextFirstPostProcessingIndex === null
    ) {
      continue;
    }
    if (
      hasAnyReturnBeforeLineIndex({
        lines: originalFunctionLines,
        functionStartLine: originalFunction.startLine,
        functionRange: originalFunction,
        allFunctions: originalFunctions,
        limitIndex: originalFirstPostProcessingIndex,
      })
    ) {
      continue;
    }

    const earlyReturn = findEmptyShapeGuardedReturnBeforeLineIndex({
      lines: nextFunctionLines,
      functionStartLine: nextFunction.startLine,
      functionRange: nextFunction,
      allFunctions: nextFunctions,
      limitIndex: nextFirstPostProcessingIndex,
    });
    if (!earlyReturn) {
      continue;
    }

    const message =
      `Python boundary safety check failed for ${params.requestedPath}: ` +
      `replacing lines ${params.startLine}-${params.endLine} in ${originalFunction.qualifiedName} introduces an empty/shape guarded early return at line ${earlyReturn.lineNumber} before the existing broadcast/reshape/output post-processing path. ` +
      "Preserve the current normalization and output slicing path; add the smallest local branch inside the existing output construction instead of returning normalized inputs early.";
    return {
      kind: "python_edit_safety_violation",
      reason: "shape_matrix_early_return_before_postprocessing",
      path: params.requestedPath,
      startLine: params.startLine,
      endLine: params.endLine,
      functionName: originalFunction.qualifiedName,
      message,
    };
  }

  return null;
}

function looksLikeShapeMatrixPostProcessingFunction(
  lines: readonly string[],
): boolean {
  const signals = new Set<string>();
  for (const rawLine of lines) {
    const line = sanitizePythonExpressionLine(rawLine);
    if (/\bnp\.broadcast(?:_arrays|_to)?\s*\(/.test(line)) {
      signals.add("broadcast");
    }
    if (/\.(?:reshape|ravel|flatten)\s*\(/.test(line)) {
      signals.add("reshape");
    }
    if (/\bnp\.(?:hstack|vstack|stack|column_stack|concatenate)\s*\(/.test(line)) {
      signals.add("stack");
    }
    if (/\b(?:output|result|out)\s*=/.test(line) || /=\s*func\s*\(/.test(line)) {
      signals.add("outputAssignment");
    }
    if (/^\s*return\b.*\b(?:output|result|out)\b/.test(line)) {
      signals.add("outputReturn");
    }
  }

  return (
    signals.has("broadcast") &&
    (signals.has("reshape") || signals.has("stack")) &&
    signals.has("outputAssignment") &&
    signals.has("outputReturn")
  );
}

function findFirstShapePostProcessingLineIndex(
  lines: readonly string[],
): number | null {
  for (let index = 0; index < lines.length; index += 1) {
    if (isShapePostProcessingLine(lines[index] ?? "")) {
      return index;
    }
  }
  return null;
}

function findFirstShapeOutputPostProcessingLineIndex(
  lines: readonly string[],
): number | null {
  for (let index = 0; index < lines.length; index += 1) {
    if (isShapeOutputPostProcessingLine(lines[index] ?? "")) {
      return index;
    }
  }
  return null;
}

function isShapeOutputPostProcessingLine(rawLine: string): boolean {
  const line = sanitizePythonExpressionLine(rawLine);
  return (
    /\b(?:output|result|out)\s*=/.test(line) ||
    /^\s*return\b.*\b(?:output|result|out)\b/.test(line)
  );
}

function isShapePostProcessingLine(rawLine: string): boolean {
  const line = sanitizePythonExpressionLine(rawLine);
  return (
    /\bnp\.broadcast(?:_arrays|_to)?\s*\(/.test(line) ||
    /\.(?:reshape|ravel|flatten)\s*\(/.test(line) ||
    /\bnp\.(?:hstack|vstack|stack|column_stack|concatenate)\s*\(/.test(line) ||
    /\b(?:output|result|out)\s*=/.test(line) ||
    /^\s*return\b.*\b(?:output|result|out)\b/.test(line)
  );
}

function hasAnyReturnBeforeLineIndex(params: {
  lines: readonly string[];
  functionStartLine: number;
  functionRange: PythonFunctionRange;
  allFunctions: readonly PythonFunctionRange[];
  limitIndex: number;
}): boolean {
  for (let index = 0; index < params.limitIndex; index += 1) {
    const rawLine = params.lines[index] ?? "";
    const lineNumber = params.functionStartLine + index;
    if (
      isLineInsideNestedPythonFunction({
        lineNumber,
        functionRange: params.functionRange,
        allFunctions: params.allFunctions,
      })
    ) {
      continue;
    }
    const stripped = stripPythonInlineComment(rawLine);
    if (
      countLeadingIndent(rawLine) > params.functionRange.indent &&
      /^\s*return\b/.test(stripped)
    ) {
      return true;
    }
  }
  return false;
}

function findEmptyShapeGuardedReturnBeforeLineIndex(params: {
  lines: readonly string[];
  functionStartLine: number;
  functionRange: PythonFunctionRange;
  allFunctions: readonly PythonFunctionRange[];
  limitIndex: number;
}): { lineNumber: number } | null {
  for (let index = 0; index < params.limitIndex; index += 1) {
    const rawLine = params.lines[index] ?? "";
    const lineNumber = params.functionStartLine + index;
    if (
      isLineInsideNestedPythonFunction({
        lineNumber,
        functionRange: params.functionRange,
        allFunctions: params.allFunctions,
      })
    ) {
      continue;
    }
    const stripped = stripPythonInlineComment(rawLine);
    const returnIndent = countLeadingIndent(rawLine);
    if (
      returnIndent <= params.functionRange.indent ||
      !/^\s*return\b/.test(stripped)
    ) {
      continue;
    }
    if (
      hasNearestShapeEmptyGuard({
        lines: params.lines,
        returnIndex: index,
        returnIndent,
        functionIndent: params.functionRange.indent,
      })
    ) {
      return { lineNumber };
    }
  }
  return null;
}

function hasNearestShapeEmptyGuard(params: {
  lines: readonly string[];
  returnIndex: number;
  returnIndent: number;
  functionIndent: number;
}): boolean {
  for (let index = params.returnIndex - 1; index >= 0; index -= 1) {
    const rawLine = params.lines[index] ?? "";
    const stripped = stripPythonInlineComment(rawLine);
    if (!stripped.trim()) {
      continue;
    }

    const indent = countLeadingIndent(rawLine);
    if (indent >= params.returnIndent) {
      continue;
    }
    if (indent <= params.functionIndent) {
      return false;
    }
    return isShapeEmptyGuardLine(stripped);
  }
  return false;
}

function isShapeEmptyGuardLine(line: string): boolean {
  const sanitized = sanitizePythonExpressionLine(line);
  return (
    /^\s*if\b/.test(sanitized) &&
    /(?:\.size\b|\.shape\b|len\s*\(|empty|zero)/i.test(sanitized) &&
    /(?:==\s*0|<=\s*0|<\s*1|\bnot\b|\bany\s*\(|\ball\s*\()/i.test(sanitized)
  );
}

function isLineInsideNestedPythonFunction(params: {
  lineNumber: number;
  functionRange: PythonFunctionRange;
  allFunctions: readonly PythonFunctionRange[];
}): boolean {
  return params.allFunctions.some((range) =>
    range.qualifiedName !== params.functionRange.qualifiedName &&
    range.indent > params.functionRange.indent &&
    params.lineNumber >= range.startLine &&
    params.lineNumber <= range.endLine
  );
}

function findInnermostOverlappingPythonFunction(params: {
  functions: readonly PythonFunctionRange[];
  startLine: number;
  endLine: number;
}): PythonFunctionRange | null {
  const matches = params.functions.filter((range) =>
    params.startLine <= range.endLine && params.endLine >= range.startLine
  );
  if (matches.length === 0) {
    return null;
  }

  return matches.sort((left, right) => {
    const indentDelta = right.indent - left.indent;
    if (indentDelta !== 0) {
      return indentDelta;
    }

    const leftSpan = left.endLine - left.startLine;
    const rightSpan = right.endLine - right.startLine;
    const spanDelta = leftSpan - rightSpan;
    if (spanDelta !== 0) {
      return spanDelta;
    }

    return right.startLine - left.startLine;
  })[0] ?? null;
}

function collectEnclosingFunctionScopeNames(params: {
  source: string;
  functions: readonly PythonFunctionRange[];
  functionRange: PythonFunctionRange;
}): readonly string[] {
  const names = new Set<string>();
  const enclosingFunctions = params.functions
    .filter((range) =>
      range.qualifiedName !== params.functionRange.qualifiedName &&
      range.indent < params.functionRange.indent &&
      range.startLine <= params.functionRange.startLine &&
      range.endLine >= params.functionRange.endLine
    )
    .sort((left, right) => left.indent - right.indent);

  for (const enclosingFunction of enclosingFunctions) {
    for (const name of enclosingFunction.parameterNames) {
      names.add(name);
    }
    for (const name of collectPriorFunctionAssignedNames({
      source: params.source,
      functionRange: enclosingFunction,
      beforeLine: params.functionRange.headerLine,
    })) {
      names.add(name);
    }
  }

  return [...names];
}

function detectIntroducedPythonSyntaxFailure(params: {
  requestedPath: string;
  original: string;
  next: string;
  startLine: number;
  endLine: number;
}): PythonEditSafetyFailure | null {
  const originalCheck = runPythonSyntaxCheck(params.original, params.requestedPath);
  if (!originalCheck.available) {
    return buildPythonSyntaxPreflightUnavailableFailure(params);
  }
  if (originalCheck.error) {
    return null;
  }

  const nextCheck = runPythonSyntaxCheck(params.next, params.requestedPath);
  if (!nextCheck.available) {
    return buildPythonSyntaxPreflightUnavailableFailure(params);
  }
  if (!nextCheck.error) {
    return null;
  }

  return buildPythonSyntaxFailure({
    requestedPath: params.requestedPath,
    startLine: params.startLine,
    endLine: params.endLine,
    error: nextCheck.error,
  });
}

function collectRemovedLocalAssignments(params: {
  lines: readonly string[];
  functionStartLine: number;
  functionIndent: number;
  touchedStartLine: number;
  touchedEndLine: number;
}): Array<{ name: string; lineNumber: number }> {
  const assignments: Array<{ name: string; lineNumber: number }> = [];
  for (let index = 0; index < params.lines.length; index += 1) {
    const lineNumber = params.functionStartLine + index;
    if (lineNumber < params.touchedStartLine || lineNumber > params.touchedEndLine) {
      continue;
    }

    const rawLine = params.lines[index] ?? "";
    if (countLeadingIndent(rawLine) <= params.functionIndent) {
      continue;
    }
    const stripped = stripPythonInlineComment(rawLine);
    const match = stripped.match(SIMPLE_LOCAL_ASSIGNMENT_PATTERN);
    const name = match?.groups?.name?.trim();
    if (!name) {
      continue;
    }
    assignments.push({ name, lineNumber });
  }
  return assignments;
}

function hasLaterUseBeforeReassignment(params: {
  lines: readonly string[];
  functionStartLine: number;
  assignment: { name: string; lineNumber: number };
}): boolean {
  const tokenPattern = createNameTokenPattern(params.assignment.name);
  for (let index = params.assignment.lineNumber - params.functionStartLine + 1; index < params.lines.length; index += 1) {
    const rawLine = params.lines[index] ?? "";
    const stripped = stripPythonInlineComment(rawLine);
    if (isSimpleAssignmentForName(stripped, params.assignment.name)) {
      return false;
    }
    if (referencesNameOutsideAssignment(stripped, tokenPattern, params.assignment.name)) {
      return true;
    }
  }
  return false;
}

function hasLoadBeforeAssignment(params: {
  lines: readonly string[];
  functionStartLine: number;
  functionHeaderLine: number;
  assignmentName: string;
}): boolean {
  const tokenPattern = createNameTokenPattern(params.assignmentName);
  const ignoredDocstringLines = collectLeadingFunctionDocstringLineIndexes({
    lines: params.lines,
    functionStartLine: params.functionStartLine,
    functionHeaderLine: params.functionHeaderLine,
  });
  for (let index = 0; index < params.lines.length; index += 1) {
    if (ignoredDocstringLines.has(index)) {
      continue;
    }
    const stripped = stripPythonInlineComment(params.lines[index] ?? "");
    if (/^\s*(?:global|nonlocal)\b/.test(stripped)) {
      continue;
    }
    if (isSimpleAssignmentForName(stripped, params.assignmentName)) {
      return false;
    }
    if (referencesNameOutsideAssignment(stripped, tokenPattern, params.assignmentName)) {
      return true;
    }
  }
  return false;
}

function referencesNameOutsideAssignment(
  strippedLine: string,
  tokenPattern: RegExp,
  name: string,
): boolean {
  const sanitizedLine = sanitizePythonExpressionLine(strippedLine);
  if (!tokenPattern.test(sanitizedLine)) {
    return false;
  }
  if (/^\s*(?:def|class)\b/.test(sanitizedLine)) {
    return false;
  }
  if (isSimpleAssignmentForName(sanitizedLine, name)) {
    return false;
  }
  return true;
}

function isSimpleAssignmentForName(line: string, name: string): boolean {
  const match = line.match(SIMPLE_LOCAL_ASSIGNMENT_PATTERN);
  return (match?.groups?.name?.trim() ?? "") === name;
}

function createNameTokenPattern(name: string): RegExp {
  return new RegExp(`\\b${escapeRegExp(name)}\\b`);
}

function sliceLines(source: string, startLine: number, endLine: number): readonly string[] {
  return source.split(/\r?\n/).slice(startLine - 1, endLine);
}

function isLikelyPythonImplementationPath(path: string): boolean {
  if (!isLikelyPythonSourcePath(path)) {
    return false;
  }
  const normalized = path.replace(/\\/g, "/").toLowerCase();
  if (/(^|\/)(tests?|testing)\//.test(normalized)) {
    return false;
  }
  return !/(^|\/)test_[^/]+\.py$/.test(normalized);
}

function isLikelyPythonSourcePath(path: string): boolean {
  const normalized = path.replace(/\\/g, "/").toLowerCase();
  return normalized.endsWith(".py");
}

function collectPythonFunctionRanges(source: string): PythonFunctionRange[] {
  const lines = source.split(/\r?\n/);
  const definitions: PythonFunctionRange[] = [];
  const stack: PythonFunctionRange[] = [];
  let tripleQuoteState: TripleQuoteState | null = null;

  for (let index = 0; index < lines.length; index += 1) {
    const rawLine = lines[index] ?? "";
    const trimmed = rawLine.trim();
    const lineNumber = index + 1;

    if (!tripleQuoteState && trimmed.length > 0) {
      const indent = countLeadingIndent(rawLine);
      const headerMatch = trimmed.startsWith("#")
        ? null
        : trimmed.match(/^(async\s+def|def)\s+([A-Za-z_][\w]*)\b/);
      if (!headerMatch) {
        while (stack.length > 0 && indent <= stack[stack.length - 1]!.indent) {
          finalizePythonFunctionRange(stack.pop()!, lineNumber - 1, lines);
        }
      }
      if (headerMatch) {
        while (stack.length > 0 && stack[stack.length - 1]!.indent >= indent) {
          finalizePythonFunctionRange(stack.pop()!, lineNumber - 1, lines);
        }

        const name = headerMatch[2]!;
        const qualifiedName = [...stack.map((entry) => entry.name), name].join(".");
        const definition: PythonFunctionRange = {
          name,
          qualifiedName,
          startLine: resolveDecoratorStartLine(lines, index, indent),
          headerLine: lineNumber,
          endLine: lineNumber,
          indent,
          parameterNames: extractPythonParameterNames(trimmed),
        };
        definitions.push(definition);
        stack.push(definition);
      }
    }

    tripleQuoteState = advanceTripleQuoteState(rawLine, tripleQuoteState);
  }

  while (stack.length > 0) {
    finalizePythonFunctionRange(stack.pop()!, lines.length, lines);
  }

  return definitions;
}

function finalizePythonFunctionRange(
  definition: PythonFunctionRange,
  endLine: number,
  lines: readonly string[],
): void {
  definition.endLine = normalizePythonEndLine({
    startLine: definition.startLine,
    endLine,
    lines,
  });
}

function countLeadingIndent(line: string): number {
  return line.match(/^[\t ]*/)?.[0].length ?? 0;
}

function normalizePythonEndLine(params: {
  startLine: number;
  endLine: number;
  lines: readonly string[];
}): number {
  let effectiveEndLine = Math.max(params.startLine, params.endLine);
  while (effectiveEndLine > params.startLine) {
    const line = params.lines[effectiveEndLine - 1] ?? "";
    if (line.trim().length > 0) {
      break;
    }
    effectiveEndLine -= 1;
  }
  return effectiveEndLine;
}

function resolveDecoratorStartLine(
  lines: readonly string[],
  headerIndex: number,
  indent: number,
): number {
  let startLine = headerIndex + 1;
  for (let index = headerIndex - 1; index >= 0; index -= 1) {
    const rawLine = lines[index] ?? "";
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      break;
    }
    if (!trimmed.startsWith("@")) {
      break;
    }
    if (countLeadingIndent(rawLine) !== indent) {
      break;
    }
    startLine = index + 1;
  }
  return startLine;
}

function advanceTripleQuoteState(
  line: string,
  state: TripleQuoteState | null,
): TripleQuoteState | null {
  let index = 0;
  let current = state;

  while (index < line.length) {
    if (current) {
      const closeIndex = line.indexOf(current.delimiter, index);
      if (closeIndex === -1) {
        return current;
      }
      index = closeIndex + current.delimiter.length;
      current = null;
      continue;
    }

    const singleQuoteIndex = line.indexOf(`'''`, index);
    const doubleQuoteIndex = line.indexOf(`"""`, index);
    const nextIndexCandidates = [singleQuoteIndex, doubleQuoteIndex]
      .filter((candidate) => candidate >= 0)
      .sort((left, right) => left - right);
    if (nextIndexCandidates.length === 0) {
      return null;
    }

    const nextIndex = nextIndexCandidates[0]!;
    const delimiter = line.slice(
      nextIndex,
      nextIndex + 3,
    ) as TripleQuoteState["delimiter"];
    current = { delimiter };
    index = nextIndex + delimiter.length;
  }

  return current;
}

function stripPythonInlineComment(line: string): string {
  let index = 0;
  while (index < line.length) {
    const stringStart = matchPythonStringStart(line, index);
    if (!stringStart || stringStart.index > index) {
      const hashIndex = line.indexOf("#", index);
      if (
        hashIndex < 0 ||
        (stringStart && stringStart.index >= 0 && stringStart.index < hashIndex)
      ) {
        if (stringStart && stringStart.index > index) {
          index = stringStart.index;
          continue;
        }
        return line;
      }
      return line.slice(0, hashIndex);
    }

    const stringEnd = findPythonStringEnd({
      text: line,
      contentStartIndex:
        stringStart.index + stringStart.prefixLength + stringStart.delimiter.length,
      delimiter: stringStart.delimiter,
    });
    index = stringEnd.endIndex;
  }
  return line;
}

function collectPriorFunctionAssignedNames(params: {
  source: string;
  functionRange: PythonFunctionRange;
  beforeLine: number;
}): readonly string[] {
  const lines = sliceLines(
    params.source,
    params.functionRange.startLine,
    Math.min(params.functionRange.endLine, params.beforeLine - 1),
  );
  const names = new Set<string>();
  for (const rawLine of lines) {
    if (countLeadingIndent(rawLine) <= params.functionRange.indent) {
      continue;
    }
    const stripped = stripPythonInlineComment(rawLine);
    const assignedName = matchAssignedName(stripped);
    if (assignedName) {
      names.add(assignedName);
    }
    const forTargetName = matchForTargetName(stripped);
    if (forTargetName) {
      names.add(forTargetName);
    }
  }
  return [...names];
}

function collectModuleGlobalNames(source: string): readonly string[] {
  const names = new Set<string>();
  const lines = source.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const rawLine = lines[index] ?? "";
    const stripped = stripPythonInlineComment(rawLine).trim();
    if (!stripped || countLeadingIndent(rawLine) > 0) {
      continue;
    }
    const definitionMatch = stripped.match(/^(?:async\s+def|def|class)\s+([A-Za-z_][A-Za-z0-9_]*)\b/);
    if (definitionMatch?.[1]) {
      names.add(definitionMatch[1]);
      continue;
    }
    const importMatch = stripped.match(/^import\s+(.+)$/);
    if (importMatch?.[1]) {
      const statement = collectModuleLevelImportStatement({
        lines,
        startIndex: index,
      });
      index = statement.endIndex;
      const importClause = statement.text.replace(/^import\s+/, "");
      for (const part of importClause.split(",")) {
        const segment = part.trim();
        if (!segment) {
          continue;
        }
        const aliasMatch = segment.match(/^(?:[A-Za-z_][A-Za-z0-9_.]*)(?:\s+as\s+([A-Za-z_][A-Za-z0-9_]*))?$/);
        const alias = aliasMatch?.[1];
        if (alias) {
          names.add(alias);
          continue;
        }
        const rootName = segment.split(".")[0]?.trim();
        if (rootName) {
          names.add(rootName);
        }
      }
      continue;
    }
    const statement = collectModuleLevelImportStatement({
      lines,
      startIndex: index,
    });
    const fromImportMatch = statement.text.match(
      /^from\s+(?:\.+[A-Za-z_][A-Za-z0-9_.]*|\.+|[A-Za-z_][A-Za-z0-9_.]*)\s+import\s+(.+)$/,
    );
    if (fromImportMatch?.[1]) {
      index = statement.endIndex;
      const importClause = stripWrappedImportClause(fromImportMatch[1]);
      for (const part of importClause.split(",")) {
        const segment = part.trim();
        if (!segment || segment === "*") {
          continue;
        }
        const aliasMatch = segment.match(/^(?:[A-Za-z_][A-Za-z0-9_]*)(?:\s+as\s+([A-Za-z_][A-Za-z0-9_]*))?$/);
        const alias = aliasMatch?.[1];
        if (alias) {
          names.add(alias);
          continue;
        }
        const importedName = segment.split(/\s+/)[0]?.trim();
        if (importedName) {
          names.add(importedName);
        }
      }
      continue;
    }
    const assignedName = matchAssignedName(stripped);
    if (assignedName) {
      names.add(assignedName);
    }
  }
  return [...names];
}

function extractPythonParameterNames(headerLine: string): readonly string[] {
  const match = headerLine.match(/^(?:async\s+def|def)\s+[A-Za-z_][A-Za-z0-9_]*\s*\((.*)\)\s*:/);
  if (!match?.[1]) {
    return [];
  }

  const names: string[] = [];
  for (const part of match[1].split(",")) {
    const candidate = part
      .replace(/=.*/, "")
      .replace(/:.*/, "")
      .replace(/^\s*[*]+/, "")
      .trim();
    if (!candidate || candidate === "/" || candidate === "*") {
      continue;
    }
    names.push(candidate);
  }
  return names;
}

function collectDefinitionHeaderDeclaredNames(line: string): readonly string[] {
  const sanitized = sanitizePythonExpressionLine(line).trim();
  const names = new Set<string>();
  const functionMatch = sanitized.match(
    /^(?:async\s+def|def)\s+([A-Za-z_][A-Za-z0-9_]*)\b/,
  );
  if (functionMatch?.[1]) {
    names.add(functionMatch[1]);
    for (const parameterName of extractPythonParameterNames(sanitized)) {
      names.add(parameterName);
    }
    return [...names];
  }

  const classMatch = sanitized.match(/^class\s+([A-Za-z_][A-Za-z0-9_]*)\b/);
  if (classMatch?.[1]) {
    names.add(classMatch[1]);
  }

  return [...names];
}

function collectKeywordArgumentLabelNames(line: string): readonly string[] {
  return [
    ...sanitizePythonExpressionLine(line).matchAll(
      /(?:^|[,(])\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/g,
    ),
  ]
    .map((match) => match[1]?.trim())
    .filter((value): value is string => !!value);
}

function matchAssignedName(line: string): string | null {
  return sanitizePythonExpressionLine(line)
    .match(SIMPLE_LOCAL_ASSIGNMENT_PATTERN)
    ?.groups?.name?.trim() ?? null;
}

function matchForTargetName(line: string): string | null {
  return sanitizePythonExpressionLine(line)
    .match(PYTHON_FOR_TARGET_PATTERN)
    ?.groups?.name?.trim() ?? null;
}

function collectComprehensionTargetNames(line: string): readonly string[] {
  return [
    ...sanitizePythonExpressionLine(line).matchAll(
      /\bfor\s+([A-Za-z_][A-Za-z0-9_]*)\s+in\b/g,
    ),
  ]
    .map((match) => match[1]?.trim())
    .filter((value): value is string => !!value);
}

function collectBareNameTokens(line: string): readonly string[] {
  const matches = sanitizePythonExpressionLine(line)
    .match(/(?<!\.)\b[A-Za-z_][A-Za-z0-9_]*\b/g);
  return matches ?? [];
}

function sanitizePythonExpressionLine(line: string): string {
  const withoutComment = stripPythonInlineComment(line);
  let result = "";
  let index = 0;

  while (index < withoutComment.length) {
    const stringStart = matchPythonStringStart(withoutComment, index);
    if (!stringStart) {
      result += withoutComment.slice(index);
      break;
    }

    if (stringStart.index > index) {
      result += withoutComment.slice(index, stringStart.index);
    }

    const stringEnd = findPythonStringEnd({
      text: withoutComment,
      contentStartIndex:
        stringStart.index + stringStart.prefixLength + stringStart.delimiter.length,
      delimiter: stringStart.delimiter,
    });
    const stringSource = withoutComment.slice(
      stringStart.index,
      stringEnd.endIndex,
    );
    result += stringStart.isFString
      ? sanitizePythonFStringLiteral(stringSource, stringStart.delimiter)
      : " ".repeat(stringSource.length);
    index = stringEnd.endIndex;
  }

  return result;
}

function runPythonSyntaxCheck(
  source: string,
  filename: string,
): PythonSyntaxCheckResult {
  const commands =
    cachedPythonSyntaxCommand === undefined
      ? PYTHON_SYNTAX_COMMAND_CANDIDATES
      : cachedPythonSyntaxCommand
        ? [cachedPythonSyntaxCommand]
        : [];

  for (const command of commands) {
    const result = spawnSync(
      command[0],
      [...command.slice(1), "-c", PYTHON_SYNTAX_CHECK_SCRIPT, filename],
      {
        encoding: "utf8",
        input: source,
        timeout: 4000,
        windowsHide: true,
      },
    );
    if (result.error) {
      continue;
    }
    if (result.status === 0) {
      cachedPythonSyntaxCommand = command;
      return { available: true, error: null };
    }
    if (result.status === 3) {
      cachedPythonSyntaxCommand = command;
      return {
        available: true,
        error: parsePythonSyntaxErrorInfo(result.stdout, result.stderr),
      };
    }
  }

  cachedPythonSyntaxCommand = null;
  return { available: false };
}

function buildPythonSyntaxFailure(params: {
  requestedPath: string;
  startLine: number;
  endLine: number;
  error: PythonSyntaxErrorInfo;
}): PythonEditSafetyFailure {
  const guidance = buildPythonSyntaxRetryGuidance(params.error);
  const location =
    params.error.lineNumber !== null
      ? ` at line ${params.error.lineNumber}`
      : "";
  const excerpt = params.error.sourceLine.trim()
    ? ` Problematic line: ${params.error.sourceLine.trim()}`
    : "";
  const message =
    `Python boundary safety check failed for ${params.requestedPath}: ` +
    `the requested edit introduces a Python syntax error${location} (${params.error.message}).` +
    excerpt +
    ` ${guidance}`;
  return {
    kind: "python_edit_safety_violation",
    reason: "introduced_python_syntax_error",
    path: params.requestedPath,
    startLine: params.startLine,
    endLine: params.endLine,
    message,
  };
}

function buildPythonSyntaxPreflightUnavailableFailure(params: {
  requestedPath: string;
  startLine: number;
  endLine: number;
}): PythonEditSafetyFailure {
  const message = buildPythonSyntaxPreflightUnavailableMessage(
    params.requestedPath,
  );
  return {
    kind: "python_edit_safety_violation",
    reason: "python_syntax_preflight_unavailable",
    path: params.requestedPath,
    startLine: params.startLine,
    endLine: params.endLine,
    message,
  };
}

function buildPythonSyntaxPreflightUnavailableMessage(
  requestedPath: string,
): string {
  return (
    `Python boundary safety check failed for ${requestedPath}: ` +
    "Python syntax preflight is unavailable because no compatible `python` or `py -3` executable was found. " +
    "Restore Python interpreter access before editing implementation Python files."
  );
}

function parsePythonSyntaxErrorInfo(
  stdout: string,
  stderr: string,
): PythonSyntaxErrorInfo {
  try {
    const parsed = JSON.parse(stdout) as Record<string, unknown>;
    return {
      message: typeof parsed.message === "string" && parsed.message.trim()
        ? parsed.message.trim()
        : "invalid syntax",
      lineNumber: typeof parsed.lineNumber === "number" ? parsed.lineNumber : null,
      offset: typeof parsed.offset === "number" ? parsed.offset : null,
      sourceLine: typeof parsed.sourceLine === "string" ? parsed.sourceLine : "",
    };
  } catch {
    const text = `${stdout}\n${stderr}`.trim();
    return {
      message: text || "invalid syntax",
      lineNumber: null,
      offset: null,
      sourceLine: "",
    };
  }
}

function buildPythonSyntaxRetryGuidance(error: PythonSyntaxErrorInfo): string {
  const strippedLine = error.sourceLine.trim();
  if (
    /indented block/i.test(error.message) ||
    PYTHON_CONTROL_FLOW_HEADER_PATTERN.test(strippedLine) ||
    /^(?:elif|else|except|finally)\b/.test(strippedLine)
  ) {
    return "Keep the existing control-flow and indentation scaffolding intact, reread the exact function body, and retry with a smaller branch-local edit.";
  }
  if (strippedLine.includes(`"""`) || strippedLine.includes(`'''`)) {
    return "Restore the original docstring/string delimiters first and keep the replacement range outside docstring blocks unless documentation is the intended change.";
  }
  return "Reread the exact Python symbol body and retry with a smaller body-local edit that preserves surrounding indentation and block structure.";
}

function matchPythonStringStart(
  line: string,
  searchStartIndex: number,
):
  | {
      index: number;
      prefixLength: number;
      delimiter: `'''` | `"""` | "'" | '"';
      isFString: boolean;
    }
  | null {
  for (let index = searchStartIndex; index < line.length; index += 1) {
    const previous = index > 0 ? line[index - 1] ?? "" : "";
    if (previous && /[A-Za-z0-9_]/.test(previous)) {
      continue;
    }

    const match = line.slice(index).match(
      /^(?<prefix>[rRuUbBfF]{0,2})(?<delimiter>'''|"""|'|")/,
    );
    if (!match?.groups?.delimiter) {
      continue;
    }

    const prefix = match.groups.prefix ?? "";
    const delimiter = match.groups.delimiter as `'''` | `"""` | "'" | '"';
    return {
      index,
      prefixLength: prefix.length,
      delimiter,
      isFString: /f/i.test(prefix),
    };
  }

  return null;
}

function findPythonStringEnd(params: {
  text: string;
  contentStartIndex: number;
  delimiter: `'''` | `"""` | "'" | '"';
}): { endIndex: number } {
  const start = params.contentStartIndex;
  if (params.delimiter.length === 3) {
    const endIndex = params.text.indexOf(params.delimiter, start);
    return {
      endIndex: endIndex >= 0 ? endIndex + params.delimiter.length : params.text.length,
    };
  }

  let escaped = false;
  for (let index = start; index < params.text.length; index += 1) {
    const character = params.text[index]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === "\\") {
      escaped = true;
      continue;
    }
    if (character === params.delimiter) {
      return { endIndex: index + 1 };
    }
  }

  return { endIndex: params.text.length };
}

function sanitizePythonFStringLiteral(
  stringSource: string,
  delimiter: `'''` | `"""` | "'" | '"',
): string {
  const prefixLength = stringSource.indexOf(delimiter);
  if (prefixLength < 0) {
    return " ".repeat(stringSource.length);
  }

  const literalStart = prefixLength + delimiter.length;
  const literalEnd = stringSource.length - delimiter.length;
  if (literalEnd < literalStart) {
    return " ".repeat(stringSource.length);
  }

  let result = " ".repeat(literalStart);
  let index = literalStart;
  while (index < literalEnd) {
    const character = stringSource[index]!;
    const next = index + 1 < literalEnd ? stringSource[index + 1]! : "";

    if (character === "{" && next === "{") {
      result += "  ";
      index += 2;
      continue;
    }
    if (character === "}" && next === "}") {
      result += "  ";
      index += 2;
      continue;
    }
    if (character === "{") {
      const expressionEnd = findPythonFStringExpressionEnd(stringSource, index + 1, literalEnd);
      const expression = stringSource.slice(index + 1, expressionEnd);
      result += "{" + sanitizePythonFStringExpression(expression) + "}";
      index = Math.min(expressionEnd + 1, literalEnd);
      continue;
    }

    result += " ";
    index += 1;
  }

  result += " ".repeat(Math.max(0, stringSource.length - result.length));
  return result;
}

function sanitizePythonFStringExpression(expression: string): string {
  return sanitizePythonExpressionLine(
    stripTopLevelFStringConversionAndFormatSpec(expression),
  );
}

function stripTopLevelFStringConversionAndFormatSpec(expression: string): string {
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let quote: `'''` | `"""` | "'" | '"' | null = null;
  let escaped = false;

  for (let index = 0; index < expression.length; index += 1) {
    if (quote) {
      const delimiterLength = quote.length;
      if (delimiterLength === 1) {
        const character = expression[index]!;
        if (escaped) {
          escaped = false;
          continue;
        }
        if (character === "\\") {
          escaped = true;
          continue;
        }
        if (character === quote) {
          quote = null;
        }
        continue;
      }

      if (expression.startsWith(quote, index)) {
        quote = null;
        index += delimiterLength - 1;
      }
      continue;
    }

    const stringStart = matchPythonStringStart(expression, index);
    if (stringStart && stringStart.index === index) {
      quote = stringStart.delimiter;
      index += stringStart.prefixLength + stringStart.delimiter.length - 1;
      continue;
    }

    const character = expression[index]!;
    if (character === "(") {
      parenDepth += 1;
      continue;
    }
    if (character === ")") {
      parenDepth = Math.max(0, parenDepth - 1);
      continue;
    }
    if (character === "[") {
      bracketDepth += 1;
      continue;
    }
    if (character === "]") {
      bracketDepth = Math.max(0, bracketDepth - 1);
      continue;
    }
    if (character === "{") {
      braceDepth += 1;
      continue;
    }
    if (character === "}") {
      braceDepth = Math.max(0, braceDepth - 1);
      continue;
    }
    if (
      parenDepth === 0 &&
      bracketDepth === 0 &&
      braceDepth === 0 &&
      (character === "!" || character === ":")
    ) {
      return expression.slice(0, index);
    }
  }

  return expression;
}

function findPythonFStringExpressionEnd(
  text: string,
  startIndex: number,
  limit: number,
): number {
  let depth = 0;
  let quote: `'''` | `"""` | "'" | '"' | null = null;
  let escaped = false;

  for (let index = startIndex; index < limit; index += 1) {
    if (quote) {
      const delimiterLength = quote.length;
      if (delimiterLength === 1) {
        const character = text[index]!;
        if (escaped) {
          escaped = false;
          continue;
        }
        if (character === "\\") {
          escaped = true;
          continue;
        }
        if (character === quote) {
          quote = null;
        }
        continue;
      }

      if (text.startsWith(quote, index)) {
        quote = null;
        index += delimiterLength - 1;
      }
      continue;
    }

    const tripleDelimiter = text.startsWith(`'''`, index)
      ? `'''`
      : text.startsWith(`"""`, index)
        ? `"""`
        : null;
    if (tripleDelimiter) {
      quote = tripleDelimiter;
      index += 2;
      continue;
    }

    const character = text[index]!;
    if (character === "'" || character === '"') {
      quote = character;
      continue;
    }
    if (character === "{") {
      depth += 1;
      continue;
    }
    if (character === "}") {
      if (depth === 0) {
        return index;
      }
      depth -= 1;
    }
  }

  return limit;
}

function collectLeadingFunctionDocstringLineIndexes(params: {
  lines: readonly string[];
  functionStartLine: number;
  functionHeaderLine: number;
}): ReadonlySet<number> {
  const indexes = new Set<number>();
  const headerIndex = Math.max(0, params.functionHeaderLine - params.functionStartLine);
  let index = headerIndex + 1;
  while (index < params.lines.length) {
    const trimmed = stripPythonInlineComment(params.lines[index] ?? "").trim();
    if (!trimmed) {
      index += 1;
      continue;
    }
    if (trimmed.startsWith("@")) {
      index += 1;
      continue;
    }
    const delimiter = trimmed.match(PYTHON_LEADING_STRING_LITERAL_PATTERN)?.groups?.delimiter;
    if (!delimiter) {
      return indexes;
    }
    indexes.add(index);
    if (delimiter.length === 1) {
      return indexes;
    }
    const startMarkerCount = countSubstringOccurrences(trimmed, delimiter);
    if (startMarkerCount >= 2) {
      return indexes;
    }
    index += 1;
    while (index < params.lines.length) {
      indexes.add(index);
      if ((params.lines[index] ?? "").includes(delimiter)) {
        break;
      }
      index += 1;
    }
    return indexes;
  }
  return indexes;
}

function collectModuleLevelImportStatement(params: {
  lines: readonly string[];
  startIndex: number;
}): { text: string; endIndex: number } {
  let text = stripPythonInlineComment(params.lines[params.startIndex] ?? "").trim();
  let endIndex = params.startIndex;
  let parenDepth = countSubstringOccurrences(text, "(") - countSubstringOccurrences(text, ")");
  while (
    endIndex + 1 < params.lines.length &&
    (parenDepth > 0 || text.endsWith("\\"))
  ) {
    endIndex += 1;
    const next = stripPythonInlineComment(params.lines[endIndex] ?? "").trim();
    text += ` ${next}`;
    parenDepth += countSubstringOccurrences(next, "(") - countSubstringOccurrences(next, ")");
  }
  return { text, endIndex };
}

function stripWrappedImportClause(importClause: string): string {
  const trimmed = importClause.trim();
  if (trimmed.startsWith("(") && trimmed.endsWith(")")) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function countSubstringOccurrences(text: string, pattern: string): number {
  if (!pattern) {
    return 0;
  }
  let count = 0;
  let index = 0;
  while (index <= text.length - pattern.length) {
    const nextIndex = text.indexOf(pattern, index);
    if (nextIndex < 0) {
      break;
    }
    count += 1;
    index = nextIndex + pattern.length;
  }
  return count;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, `\\$&`);
}
