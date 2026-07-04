import { readFile } from "node:fs/promises";
import { z } from "zod";
import { resolveInsideWorkspace } from "../runtime/pathUtils.js";
import type { ToolDefinition } from "./base.js";
import { maybeTruncateToolOutput } from "./outputDiagnostics.js";

const READ_FILE_CHAR_LIMIT = 32_000;
const READ_FILE_LINE_LIMIT = 420;

const argsSchema = z.object({
  path: z.string().min(1),
  startLine: z.number().int().positive().optional(),
  endLine: z.number().int().positive().optional(),
  symbol: z.string().min(1).optional(),
}).superRefine((value, context) => {
  if (
    value.symbol &&
    (value.startLine !== undefined || value.endLine !== undefined)
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message:
        "symbol cannot be combined with startLine/endLine; choose one read mode.",
      path: ["symbol"],
    });
  }
});

export const readFileTool: ToolDefinition = {
  name: "read_file",
  description:
    "Read a file from the workspace, optionally by line range or by exact Python symbol body.",
  argsDescription:
    '{ "path": "src/index.ts", "startLine": 1, "endLine": 120 } or { "path": "pkg/example.py", "symbol": "Widget.render" }',
  async run(rawArgs, context) {
    const args = argsSchema.parse(rawArgs);
    const path = resolveInsideWorkspace(context.workspaceRoot, args.path);
    const content = await readFile(path, "utf8");
    const lines = content.split(/\r?\n/);

    if (args.symbol) {
      const symbolResolution = resolvePythonSymbolRead({
        path,
        source: content,
        symbol: args.symbol,
      });
      if (!symbolResolution.ok) {
        return {
          ok: false,
          content: symbolResolution.message,
        };
      }

      const start = Math.max(symbolResolution.range.startLine - 1, 0);
      const end = Math.min(symbolResolution.range.endLine, lines.length);
      const slice = [
        `FILE ${path}`,
        `SYMBOL ${symbolResolution.range.qualifiedName} | kind=${symbolResolution.range.kind} | lines=${symbolResolution.range.startLine}-${symbolResolution.range.endLine}`,
        formatNumberedLines(lines, start, end),
      ].join("\n");
      const output = maybeTruncateToolOutput({
        toolName: "read_file",
        outputName: "python symbol body",
        content: slice,
        charLimit: READ_FILE_CHAR_LIMIT,
        lineLimit: READ_FILE_LINE_LIMIT,
        path,
        requestedRange:
          `symbol ${symbolResolution.range.qualifiedName} ` +
          `lines ${symbolResolution.range.startLine}-${symbolResolution.range.endLine}`,
        guidance:
          "Use a narrower startLine/endLine range inside the shown symbol before editing if the symbol body is still too large.",
      });
      return {
        ok: true,
        content: output.content,
        diagnostics: output.diagnostic ? [output.diagnostic] : undefined,
      };
    }

    if (!args.startLine && !args.endLine) {
      const output = maybeTruncateToolOutput({
        toolName: "read_file",
        outputName: "file content",
        content: formatReadFileContent({
          path,
          body: content,
          lines,
          numbered: shouldTruncateReadFileBody(content, lines),
        }),
        charLimit: READ_FILE_CHAR_LIMIT,
        lineLimit: READ_FILE_LINE_LIMIT,
        path,
        requestedRange: "full file",
        guidance:
          "Use read_file with startLine/endLine or grep with a narrow pattern before continuing; this was a partial result, not a missing tool result.",
      });
      return {
        ok: true,
        content: output.content,
        diagnostics: output.diagnostic ? [output.diagnostic] : undefined,
      };
    }

    const start = Math.max((args.startLine ?? 1) - 1, 0);
    const end = Math.min(args.endLine ?? lines.length, lines.length);
    const slice = formatNumberedLines(lines, start, end);
    const output = maybeTruncateToolOutput({
      toolName: "read_file",
      outputName: "line range",
      content: `FILE ${path}\n${slice}`,
      charLimit: READ_FILE_CHAR_LIMIT,
      lineLimit: READ_FILE_LINE_LIMIT,
      path,
      requestedRange: `lines ${start + 1}-${end}`,
      guidance:
        "Use a smaller startLine/endLine range or grep for the exact symbol before editing; this was a partial result, not a missing tool result.",
    });

    return {
      ok: true,
      content: output.content,
      diagnostics: output.diagnostic ? [output.diagnostic] : undefined,
    };
  },
};

function shouldTruncateReadFileBody(content: string, lines: readonly string[]): boolean {
  return content.length > READ_FILE_CHAR_LIMIT || lines.length + 1 > READ_FILE_LINE_LIMIT;
}

function formatReadFileContent(params: {
  path: string;
  body: string;
  lines: readonly string[];
  numbered: boolean;
}): string {
  if (!params.numbered) {
    return `FILE ${params.path}\n${params.body}`;
  }

  return [
    `FILE ${params.path}`,
    "OUTPUT_TRUNCATED_PREVIEW: full file is large, so preview lines are numbered.",
    formatNumberedLines(params.lines, 0, params.lines.length),
  ].join("\n");
}

function formatNumberedLines(
  lines: readonly string[],
  start: number,
  end: number,
): string {
  return lines
    .slice(start, end)
    .map((line, index) => `${start + index + 1}: ${line}`)
    .join("\n");
}

type PythonSymbolKind = "function" | "class";

type PythonSymbolRange = {
  name: string;
  qualifiedName: string;
  kind: PythonSymbolKind;
  startLine: number;
  headerLine: number;
  endLine: number;
  indent: number;
};

type TripleQuoteState = {
  delimiter: `'''` | `"""`;
};

function resolvePythonSymbolRead(params: {
  path: string;
  source: string;
  symbol: string;
}):
  | { ok: true; range: PythonSymbolRange }
  | { ok: false; message: string } {
  if (!params.path.toLowerCase().endsWith(".py")) {
    return {
      ok: false,
      message:
        `Symbol reads are currently supported only for Python files: ${params.path}. ` +
        "Use startLine/endLine for non-Python files.",
    };
  }

  const definitions = collectPythonSymbolRanges(params.source);
  if (definitions.length === 0) {
    return {
      ok: false,
      message:
        `No Python class/function bodies were detected in ${params.path}. ` +
        "Use startLine/endLine instead.",
    };
  }

  return matchPythonSymbolRange({
    path: params.path,
    requestedSymbol: params.symbol,
    definitions,
  });
}

function collectPythonSymbolRanges(source: string): PythonSymbolRange[] {
  const lines = source.split(/\r?\n/);
  const definitions: PythonSymbolRange[] = [];
  const stack: PythonSymbolRange[] = [];
  let tripleQuoteState: TripleQuoteState | null = null;

  for (let index = 0; index < lines.length; index += 1) {
    const rawLine = lines[index] ?? "";
    const trimmed = rawLine.trim();
    const lineNumber = index + 1;

    if (!tripleQuoteState && trimmed.length > 0) {
      const indent = countLeadingIndent(rawLine);
      const headerMatch = trimmed.startsWith("#")
        ? null
        : trimmed.match(/^(async\s+def|def|class)\s+([A-Za-z_][\w]*)\b/);
      if (!headerMatch) {
        while (
          stack.length > 0 &&
          indent <= stack[stack.length - 1]!.indent
        ) {
          finalizePythonSymbolRange(stack.pop()!, lineNumber - 1, lines);
        }
      }
      if (headerMatch) {
        while (
          stack.length > 0 &&
          stack[stack.length - 1]!.indent >= indent
        ) {
          finalizePythonSymbolRange(stack.pop()!, lineNumber - 1, lines);
        }

        const name = headerMatch[2]!;
        const kind: PythonSymbolKind = headerMatch[1] === "class"
          ? "class"
          : "function";
        const qualifiedName = [...stack.map((entry) => entry.name), name].join(".");
        const definition: PythonSymbolRange = {
          name,
          qualifiedName,
          kind,
          startLine: resolveDecoratorStartLine(lines, index, indent),
          headerLine: lineNumber,
          endLine: lineNumber,
          indent,
        };
        definitions.push(definition);
        stack.push(definition);
      }
    }

    tripleQuoteState = advanceTripleQuoteState(rawLine, tripleQuoteState);
  }

  while (stack.length > 0) {
    finalizePythonSymbolRange(stack.pop()!, lines.length, lines);
  }

  return definitions;
}

function finalizePythonSymbolRange(
  definition: PythonSymbolRange,
  endLine: number,
  lines: readonly string[],
): void {
  definition.endLine = normalizePythonSymbolEndLine({
    startLine: definition.startLine,
    endLine,
    lines,
  });
}

function countLeadingIndent(line: string): number {
  return line.match(/^[\t ]*/)?.[0].length ?? 0;
}

function normalizePythonSymbolEndLine(params: {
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

    const nextSingle = line.indexOf("'''", index);
    const nextDouble = line.indexOf('"""', index);
    const nextDelimiter = pickNextTripleQuoteDelimiter(nextSingle, nextDouble);
    if (!nextDelimiter) {
      return current;
    }

    const closeIndex = line.indexOf(
      nextDelimiter.delimiter,
      nextDelimiter.index + nextDelimiter.delimiter.length,
    );
    if (closeIndex === -1) {
      return {
        delimiter: nextDelimiter.delimiter,
      };
    }

    index = closeIndex + nextDelimiter.delimiter.length;
  }

  return current;
}

function pickNextTripleQuoteDelimiter(
  nextSingle: number,
  nextDouble: number,
): { index: number; delimiter: `'''` | `"""` } | null {
  if (nextSingle === -1 && nextDouble === -1) {
    return null;
  }
  if (nextSingle !== -1 && (nextDouble === -1 || nextSingle < nextDouble)) {
    return {
      index: nextSingle,
      delimiter: "'''",
    };
  }
  return {
    index: nextDouble,
    delimiter: '"""',
  };
}

function matchPythonSymbolRange(params: {
  path: string;
  requestedSymbol: string;
  definitions: readonly PythonSymbolRange[];
}):
  | { ok: true; range: PythonSymbolRange }
  | { ok: false; message: string } {
  const requested = params.requestedSymbol.trim();
  const requestedLower = requested.toLowerCase();
  const requestedHasQualifier = requested.includes(".");

  const exactMatches = requestedHasQualifier
    ? params.definitions.filter((definition) =>
      definition.qualifiedName === requested ||
      definition.qualifiedName.endsWith(`.${requested}`)
    )
    : params.definitions.filter((definition) => definition.name === requested);
  const exactResolution = resolveUniquePythonSymbolMatch({
    path: params.path,
    requestedSymbol: requested,
    matches: exactMatches,
  });
  if (exactResolution) {
    return exactResolution;
  }

  const caseInsensitiveMatches = requestedHasQualifier
    ? params.definitions.filter((definition) => {
      const qualifiedNameLower = definition.qualifiedName.toLowerCase();
      return (
        qualifiedNameLower === requestedLower ||
        qualifiedNameLower.endsWith(`.${requestedLower}`)
      );
    })
    : params.definitions.filter((definition) =>
      definition.name.toLowerCase() === requestedLower
    );
  const caseInsensitiveResolution = resolveUniquePythonSymbolMatch({
    path: params.path,
    requestedSymbol: requested,
    matches: caseInsensitiveMatches,
  });
  if (caseInsensitiveResolution) {
    return caseInsensitiveResolution;
  }

  const similarMatches = params.definitions.filter((definition) => {
    const qualifiedNameLower = definition.qualifiedName.toLowerCase();
    return requestedHasQualifier
      ? qualifiedNameLower.includes(requestedLower)
      : definition.name.toLowerCase().includes(requestedLower);
  });
  const similarText = formatPythonSymbolCandidates(similarMatches.slice(0, 5));
  return {
    ok: false,
    message:
      `Python symbol not found in ${params.path}: ${requested}.` +
      (similarText
        ? ` Similar available symbols: ${similarText}.`
        : " Use grep or startLine/endLine to inspect the surrounding file."),
  };
}

function resolveUniquePythonSymbolMatch(params: {
  path: string;
  requestedSymbol: string;
  matches: readonly PythonSymbolRange[];
}):
  | { ok: true; range: PythonSymbolRange }
  | { ok: false; message: string }
  | null {
  if (params.matches.length === 0) {
    return null;
  }
  if (params.matches.length === 1) {
    return {
      ok: true,
      range: params.matches[0]!,
    };
  }
  return {
    ok: false,
    message:
      `Ambiguous Python symbol in ${params.path}: ${params.requestedSymbol}. ` +
      `Matches: ${formatPythonSymbolCandidates(params.matches.slice(0, 8))}. ` +
      "Use a more specific qualified symbol such as Class.method or Outer.inner.",
  };
}

function formatPythonSymbolCandidates(
  matches: readonly PythonSymbolRange[],
): string {
  return matches
    .map((match) =>
      `${match.qualifiedName} (${match.kind} ${match.startLine}-${match.endLine})`
    )
    .join(", ");
}
