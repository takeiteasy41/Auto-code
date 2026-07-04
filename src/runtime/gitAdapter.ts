export type GitDiffFileStatus = "created" | "modified" | "deleted";

export type GitDiffPreview = {
  path: string;
  status: GitDiffFileStatus;
  addedLineCount: number;
  removedLineCount: number;
  previewLines: readonly string[];
  summary: string;
};

export function buildFileDiffPreview(params: {
  path: string;
  beforeContent: string | null;
  afterContent: string | null;
  maxPreviewLines?: number;
}): GitDiffPreview {
  const beforeLines = splitLines(params.beforeContent);
  const afterLines = splitLines(params.afterContent);
  const status = resolveDiffStatus(params.beforeContent, params.afterContent);
  const prefixLength = countCommonPrefix(beforeLines, afterLines);
  const suffixLength = countCommonSuffix(beforeLines, afterLines, prefixLength);
  const removedLines = beforeLines.slice(
    prefixLength,
    Math.max(prefixLength, beforeLines.length - suffixLength),
  );
  const addedLines = afterLines.slice(
    prefixLength,
    Math.max(prefixLength, afterLines.length - suffixLength),
  );
  const maxPreviewLines = Math.max(2, params.maxPreviewLines ?? 8);
  const previewLines = [
    `--- ${status === "created" ? "/dev/null" : `a/${params.path}`}`,
    `+++ ${status === "deleted" ? "/dev/null" : `b/${params.path}`}`,
    `@@ ${params.path} @@`,
    ...renderPreviewDeltaLines(removedLines, addedLines, maxPreviewLines),
  ];

  return {
    path: params.path,
    status,
    addedLineCount: addedLines.length,
    removedLineCount: removedLines.length,
    previewLines,
    summary: `${params.path} | ${status} | +${addedLines.length} -${removedLines.length}`,
  };
}

function renderPreviewDeltaLines(
  removedLines: readonly string[],
  addedLines: readonly string[],
  maxPreviewLines: number,
): readonly string[] {
  const lines: string[] = [];
  const removedPreview = takePreviewLines(removedLines, maxPreviewLines);
  const addedPreview = takePreviewLines(addedLines, maxPreviewLines);

  if (removedPreview.length === 0 && addedPreview.length === 0) {
    return ["(content changed without a line-level preview)"];
  }

  for (const line of removedPreview) {
    lines.push(`- ${truncatePreviewLine(line)}`);
  }
  if (removedLines.length > removedPreview.length) {
    lines.push(`- ... (+${removedLines.length - removedPreview.length} more removed lines)`);
  }

  for (const line of addedPreview) {
    lines.push(`+ ${truncatePreviewLine(line)}`);
  }
  if (addedLines.length > addedPreview.length) {
    lines.push(`+ ... (+${addedLines.length - addedPreview.length} more added lines)`);
  }

  return lines;
}

function takePreviewLines(
  lines: readonly string[],
  maxPreviewLines: number,
): readonly string[] {
  if (lines.length <= maxPreviewLines) {
    return [...lines];
  }

  return lines.slice(0, maxPreviewLines);
}

function truncatePreviewLine(value: string): string {
  return value.length > 180 ? `${value.slice(0, 180)}...` : value;
}

function resolveDiffStatus(
  beforeContent: string | null,
  afterContent: string | null,
): GitDiffFileStatus {
  if (beforeContent === null) {
    return "created";
  }

  if (afterContent === null) {
    return "deleted";
  }

  return "modified";
}

function splitLines(value: string | null): readonly string[] {
  if (value === null) {
    return [];
  }

  const normalized = value.replace(/\r\n/g, "\n");
  if (normalized.length === 0) {
    return [""];
  }

  return normalized.split("\n");
}

function countCommonPrefix(
  beforeLines: readonly string[],
  afterLines: readonly string[],
): number {
  const limit = Math.min(beforeLines.length, afterLines.length);
  let index = 0;
  while (index < limit && beforeLines[index] === afterLines[index]) {
    index += 1;
  }
  return index;
}

function countCommonSuffix(
  beforeLines: readonly string[],
  afterLines: readonly string[],
  prefixLength: number,
): number {
  const maxBeforeSuffix = beforeLines.length - prefixLength;
  const maxAfterSuffix = afterLines.length - prefixLength;
  const limit = Math.min(maxBeforeSuffix, maxAfterSuffix);
  let suffixLength = 0;

  while (
    suffixLength < limit &&
    beforeLines[beforeLines.length - 1 - suffixLength] ===
      afterLines[afterLines.length - 1 - suffixLength]
  ) {
    suffixLength += 1;
  }

  return suffixLength;
}
