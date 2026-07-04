import { readFile, writeFile } from "node:fs/promises";
import { z } from "zod";
import {
  createFileToolChangeLedgerEntry,
  createToolErrorChangeLedgerEntry,
} from "../runtime/changeLedger.js";
import { resolveInsideWorkspace } from "../runtime/pathUtils.js";
import {
  formatPermissionResolutionLines,
  requestApproval,
  type ApprovalRequest,
} from "../runtime/permissions.js";
import type { ToolDefinition } from "./base.js";
import { validatePythonEdit } from "./pythonEditSafety.js";

const argsSchema = z.object({
  path: z.string().min(1),
  search: z.string().min(1),
  replace: z.string(),
  replaceAll: z.boolean().default(false),
});

export const applyPatchTool: ToolDefinition = {
  name: "apply_patch",
  description: "Patch an existing file with exact string replacement.",
  argsDescription:
    '{ "path": "src/app.ts", "search": "oldText", "replace": "newText", "replaceAll": false }',
  async run(rawArgs, context) {
    const args = argsSchema.parse(rawArgs);
    const path = resolveInsideWorkspace(context.workspaceRoot, args.path);
    const original = await readFile(path, "utf8");

    if (!original.includes(args.search)) {
      const diagnostic = buildApplyPatchMissDiagnostic({
        requestedPath: args.path,
        path,
        original,
        search: args.search,
        replace: args.replace,
      });
      return {
        ok: false,
        content: diagnostic,
        changeLedgerEntry: createToolErrorChangeLedgerEntry({
          toolName: "apply_patch",
          args: {
            path: args.path,
          },
          message: diagnostic,
        }) ?? undefined,
      };
    }

    const next = args.replaceAll
      ? original.split(args.search).join(args.replace)
      : original.replace(args.search, args.replace);
    const inferredEditContexts = inferApplyPatchEditContexts({
      original,
      search: args.search,
      replace: args.replace,
      replaceAll: args.replaceAll,
    });
    for (const inferredContext of inferredEditContexts) {
      const pythonEditSafety = validatePythonEdit({
        requestedPath: args.path,
        original,
        next,
        startLine: inferredContext.startLine,
        endLine: inferredContext.endLine,
        replacementContent: inferredContext.replacementContent,
      });
      if (!pythonEditSafety.ok) {
        return {
          ok: false,
          content: pythonEditSafety.message,
          diagnostics: pythonEditSafety.diagnostics,
          changeLedgerEntry: createToolErrorChangeLedgerEntry({
            toolName: "apply_patch",
            args: {
              path: args.path,
            },
            message: pythonEditSafety.message,
          }) ?? undefined,
        };
      }
    }

    const approvalRequest: ApprovalRequest = {
      mode: context.approvalMode,
      action: "apply_patch",
      details: `About to patch ${path}\nSearch: ${truncate(args.search)}\nReplace: ${truncate(args.replace)}`,
      workspaceRoot: context.workspaceRoot,
      tool: "apply_patch",
      targetPath: args.path,
      role: context.role,
      runId: context.runId,
    };

    const resolution = await requestApproval(approvalRequest);
    const permissionLines = formatPermissionResolutionLines(resolution).join("\n");

    await writeFile(path, next, "utf8");

    return {
      ok: true,
      content:
        `${permissionLines}\n\n` +
        `PATCHED ${path}\nreplaceAll=${args.replaceAll}`,
      changeLedgerEntry: createFileToolChangeLedgerEntry({
        kind: "apply_patch",
        path: args.path,
        beforeContent: original,
        afterContent: next,
        summary: `Patched ${args.path}.`,
      }),
    };
  },
};

function truncate(value: string): string {
  return value.length > 160 ? `${value.slice(0, 160)}...` : value;
}

function buildApplyPatchMissDiagnostic(params: {
  requestedPath: string;
  path: string;
  original: string;
  search: string;
  replace: string;
}): string {
  const searchLines = params.search.split(/\r?\n/);
  const searchFirstLine = searchLines.find((line) => line.trim().length > 0) ??
    searchLines[0] ??
    "";
  const normalizedOriginal = normalizeLineEndings(params.original);
  const normalizedSearch = normalizeLineEndings(params.search);
  const lineEndingHint =
    !params.original.includes(params.search) &&
      normalizedSearch.length > 0 &&
      normalizedOriginal.includes(normalizedSearch)
      ? "The exact text appears to differ only by line endings. On Windows, switch to replace_range if the file uses CRLF."
      : null;
  const bestSimilarLineNumber = findBestSimilarLineNumber(
    params.original,
    searchFirstLine,
  );
  const nearbyContext = buildNearbySimilarContext(
    params.original,
    bestSimilarLineNumber,
  );
  const suggestedReplaceRange = buildSuggestedReplaceRangeCandidate({
    requestedPath: params.requestedPath,
    search: params.search,
    replace: params.replace,
    anchorLine: bestSimilarLineNumber,
  });

  return [
    `Search string not found in ${params.path}.`,
    `SEARCH_FIRST_LINE: ${truncate(searchFirstLine || "(empty)")}`,
    nearbyContext
      ? [
        "SIMILAR_CONTEXT:",
        nearbyContext,
      ].join("\n")
      : "SIMILAR_CONTEXT: (no close line match found)",
    suggestedReplaceRange,
    lineEndingHint,
    "HINT: Exact-string patching is brittle after formatting drift or CRLF/LF mismatches.",
    "HINT: If apply_patch misses again, read the file with line numbers and use replace_range instead.",
  ]
    .filter((line): line is string => !!line)
    .join("\n");
}

function findBestSimilarLineNumber(
  original: string,
  searchFirstLine: string,
): number | null {
  const normalizedSearch = searchFirstLine.trim();
  if (!normalizedSearch) {
    return null;
  }

  const lines = original.split(/\r?\n/);
  let bestIndex = -1;
  let bestScore = 0;

  for (let index = 0; index < lines.length; index += 1) {
    const candidate = lines[index]?.trim() ?? "";
    const score = scoreSimilarLine(candidate, normalizedSearch);
    if (score > bestScore) {
      bestScore = score;
      bestIndex = index;
    }
  }

  if (bestIndex < 0 || bestScore <= 0) {
    return null;
  }

  return bestIndex + 1;
}

function buildNearbySimilarContext(
  original: string,
  anchorLineNumber: number | null,
): string | null {
  if (!anchorLineNumber) {
    return null;
  }

  const lines = original.split(/\r?\n/);
  const bestIndex = anchorLineNumber - 1;
  const start = Math.max(0, bestIndex - 1);
  const end = Math.min(lines.length - 1, bestIndex + 1);
  return lines
    .slice(start, end + 1)
    .map((line, offset) =>
      `${start + offset + 1}: ${truncate(line)}`)
    .join("\n");
}

function scoreSimilarLine(candidate: string, search: string): number {
  if (!candidate || !search) {
    return 0;
  }

  if (candidate === search) {
    return Number.MAX_SAFE_INTEGER;
  }

  const normalizedCandidate = candidate.toLowerCase();
  const normalizedSearch = search.toLowerCase();
  let score = sharedPrefixLength(normalizedCandidate, normalizedSearch);

  if (normalizedCandidate.includes(normalizedSearch) ||
    normalizedSearch.includes(normalizedCandidate)) {
    score += 24;
  }

  const searchTokens = new Set(
    normalizedSearch.split(/[^a-z0-9_.$-]+/i).filter(Boolean),
  );
  for (const token of searchTokens) {
    if (token.length >= 3 && normalizedCandidate.includes(token)) {
      score += token.length;
    }
  }

  return score;
}

function sharedPrefixLength(left: string, right: string): number {
  const length = Math.min(left.length, right.length);
  let index = 0;
  while (index < length && left[index] === right[index]) {
    index += 1;
  }
  return index;
}

function normalizeLineEndings(value: string): string {
  return value.replace(/\r\n/g, "\n");
}

function buildSuggestedReplaceRangeCandidate(params: {
  requestedPath: string;
  search: string;
  replace: string;
  anchorLine: number | null;
}): string | null {
  if (!params.anchorLine) {
    return null;
  }

  const searchLineCount = Math.max(1, params.search.split(/\r?\n/).length);
  const startLine = params.anchorLine;
  const endLine = params.anchorLine + searchLineCount - 1;

  return [
    "SUGGESTED_REPLACE_RANGE_CANDIDATE:",
    JSON.stringify({
      path: params.requestedPath,
      startLine,
      endLine,
      content: params.replace,
    }),
  ].join("\n");
}

function inferApplyPatchEditContexts(params: {
  original: string;
  search: string;
  replace: string;
  replaceAll: boolean;
}): ReadonlyArray<{ startLine: number; endLine: number; replacementContent: string }> {
  const contexts: Array<{
    startLine: number;
    endLine: number;
    replacementContent: string;
  }> = [];
  let searchStartIndex = 0;
  while (searchStartIndex <= params.original.length) {
    const matchIndex = params.original.indexOf(params.search, searchStartIndex);
    if (matchIndex < 0) {
      break;
    }

    const startLine = params.original.slice(0, matchIndex).split(/\r?\n/).length;
    const searchLineCount = Math.max(1, params.search.split(/\r?\n/).length);
    const sliceStartIndex = findApplyPatchTouchedLineStartIndex(
      params.original,
      matchIndex,
    );
    const sliceEndIndex = findApplyPatchTouchedLineEndIndex(
      params.original,
      matchIndex + params.search.length,
    );
    const originalSlice = params.original.slice(sliceStartIndex, sliceEndIndex);
    const localMatchIndex = matchIndex - sliceStartIndex;
    const replacementContent =
      originalSlice.slice(0, localMatchIndex) +
      params.replace +
      originalSlice.slice(localMatchIndex + params.search.length);
    contexts.push({
      startLine,
      endLine: startLine + searchLineCount - 1,
      replacementContent,
    });
    if (!params.replaceAll) {
      break;
    }
    searchStartIndex = matchIndex + params.search.length;
  }
  return contexts;
}

function findApplyPatchTouchedLineStartIndex(
  original: string,
  matchIndex: number,
): number {
  const previousNewlineIndex = original.lastIndexOf("\n", Math.max(0, matchIndex - 1));
  return previousNewlineIndex < 0 ? 0 : previousNewlineIndex + 1;
}

function findApplyPatchTouchedLineEndIndex(
  original: string,
  searchEndIndex: number,
): number {
  const nextNewlineIndex = original.indexOf("\n", searchEndIndex);
  return nextNewlineIndex < 0 ? original.length : nextNewlineIndex;
}
