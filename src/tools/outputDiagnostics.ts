import type { ToolName } from "./base.js";

export type ToolOutputTruncationDiagnostic = {
  kind: "tool_output_truncated";
  tool_name: ToolName;
  output_name: string;
  original_chars: number;
  returned_chars: number;
  original_lines: number;
  returned_lines: number;
  limit_chars: number;
  limit_lines: number;
  message: string;
  invariant: string;
  path?: string;
  command_excerpt?: string;
  requested_range?: string;
};

export function maybeTruncateToolOutput(params: {
  toolName: ToolName;
  outputName: string;
  content: string;
  charLimit: number;
  lineLimit: number;
  guidance: string;
  path?: string;
  command?: string;
  requestedRange?: string;
  strategy?: "head" | "head-tail";
}): {
  content: string;
  diagnostic?: ToolOutputTruncationDiagnostic;
} {
  const originalLines = splitLines(params.content);
  const exceedsCharLimit = params.content.length > params.charLimit;
  const exceedsLineLimit = originalLines.length > params.lineLimit;

  if (!exceedsCharLimit && !exceedsLineLimit) {
    return { content: params.content };
  }

  const strategy = params.strategy ?? "head";
  const truncatedContent = strategy === "head-tail"
    ? truncateHeadTail({
        lines: originalLines,
        charLimit: params.charLimit,
        lineLimit: params.lineLimit,
      })
    : truncateHead({
        lines: originalLines,
        charLimit: params.charLimit,
        lineLimit: params.lineLimit,
      });
  const returnedLines = splitLines(truncatedContent).length;
  const notice = [
    "",
    `... [tool output truncated: showing ${returnedLines}/${originalLines.length} lines and ${Math.min(truncatedContent.length, params.content.length)}/${params.content.length} chars from ${params.outputName}]`,
    params.guidance,
  ].join("\n");
  const content = `${truncatedContent}${notice}`;

  return {
    content,
    diagnostic: {
      kind: "tool_output_truncated",
      tool_name: params.toolName,
      output_name: params.outputName,
      path: params.path,
      command_excerpt: params.command
        ? compactCommandExcerpt(params.command)
        : undefined,
      requested_range: params.requestedRange,
      original_chars: params.content.length,
      returned_chars: content.length,
      original_lines: originalLines.length,
      returned_lines: splitLines(content).length,
      limit_chars: params.charLimit,
      limit_lines: params.lineLimit,
      message:
        `${params.toolName} ${params.outputName} exceeded the prompt output budget and was returned as a partial result.`,
      invariant: params.guidance,
    },
  };
}

function truncateHead(params: {
  lines: readonly string[];
  charLimit: number;
  lineLimit: number;
}): string {
  const lineLimited = params.lines.slice(0, params.lineLimit).join("\n");
  if (lineLimited.length <= params.charLimit) {
    return lineLimited;
  }
  return lineLimited.slice(0, params.charLimit).trimEnd();
}

function truncateHeadTail(params: {
  lines: readonly string[];
  charLimit: number;
  lineLimit: number;
}): string {
  if (params.lineLimit <= 6) {
    return truncateHead(params);
  }

  const headCount = Math.max(3, Math.ceil(params.lineLimit * 0.6));
  const tailCount = Math.max(3, params.lineLimit - headCount);
  let result = [
    ...params.lines.slice(0, headCount),
    "... [middle omitted]",
    ...params.lines.slice(Math.max(headCount, params.lines.length - tailCount)),
  ].join("\n");

  if (result.length <= params.charLimit) {
    return result;
  }

  const headCharLimit = Math.max(200, Math.ceil(params.charLimit * 0.6));
  const tailCharLimit = Math.max(200, params.charLimit - headCharLimit);
  const text = params.lines.join("\n");
  result = [
    text.slice(0, headCharLimit).trimEnd(),
    "... [middle omitted]",
    text.slice(Math.max(headCharLimit, text.length - tailCharLimit)).trimStart(),
  ].join("\n");

  if (result.length <= params.charLimit) {
    return result;
  }

  return result.slice(0, params.charLimit).trimEnd();
}

function splitLines(value: string): string[] {
  if (!value) {
    return [];
  }
  return value.split(/\r?\n/);
}

function compactCommandExcerpt(command: string): string {
  const compact = command.replace(/\s+/g, " ").trim();
  return compact.length > 360 ? `${compact.slice(0, 357).trimEnd()}...` : compact;
}
