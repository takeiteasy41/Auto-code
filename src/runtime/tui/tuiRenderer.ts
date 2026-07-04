import { extractToolNameFromEvent, extractToolResultSummary } from "../taskRunEvidence.js";
import type { SessionEvent } from "../sessionStore.js";
import { resolveTuiLayoutMetrics } from "./tuiLayout.js";
import type { TuiTurn, TuiViewState } from "./tuiTypes.js";

export type TuiDetailViewport = {
  lines: string[];
  scrollOffset: number;
  totalLines: number;
  visibleStart: number;
  visibleEnd: number;
  canScroll: boolean;
};

export function renderTuiFrame(state: TuiViewState): string {
  const layout = resolveTuiLayoutMetrics({
    width: state.width,
    height: state.height,
    hasStatusMessage: !!state.statusMessage,
  });
  const { width, transcriptHeight, detailHeight } = layout;
  const lines: string[] = [];
  const displayInput = [
    state.inputValue.slice(0, state.inputCursor),
    "|",
    state.inputValue.slice(state.inputCursor),
  ].join("");
  const detailViewport = createDetailViewport({
    lines: state.detailLines,
    width,
    maxLines: detailHeight,
    scrollOffset: state.detailScrollOffset,
  });

  lines.push(truncateLine("AutoCode Program Page", width));
  lines.push(
    truncateLine(
      [
        `Workspace: ${state.workspaceRoot}`,
        `Provider: ${state.provider}`,
        `Model: ${state.modelName ?? "(none)"}`,
      ].join(" | "),
      width,
    ),
  );
  lines.push(
    truncateLine(
      [
        `View: ${state.viewMode}${state.replayLabel ? ` | ${state.replayLabel}` : ""}`,
        `Search: ${state.searchQuery ? `${state.searchQuery} (${state.searchHitCount})` : "(none)"}`,
        `Mode: ${state.agentMode}`,
        `Approval: ${state.approvalMode}`,
        `Verify: ${state.verifyMode}`,
        `Status: ${state.taskRunStatus}${state.busy ? " [busy]" : ""}`,
      ].join(" | "),
      width,
    ),
  );

  if (state.statusMessage) {
    lines.push(truncateLine(`Message: ${state.statusMessage}`, width));
  }

  lines.push("");
  lines.push(truncateLine(`Transcript (${state.turns.length})`, width));
  lines.push(
    ...renderTranscriptLines(
      state.turns,
      state.selectedTurnIndex,
      state.transcriptScrollOffset,
      width,
      transcriptHeight,
      state.selectedSearchHitIndex,
    ),
  );

  lines.push("");
  lines.push(
    truncateLine(
      formatDetailTitle(state.detailTitle || "Detail", detailViewport),
      width,
    ),
  );
  lines.push(...detailViewport.lines);

  lines.push("");
  lines.push(
    truncateLine(
      `Input: ${displayInput}${state.busy ? "  [busy]" : ""}`,
      width,
    ),
  );
  lines.push(
    truncateLine(
      "Wheel=scroll pane  Enter=submit  Up/Down=select  PageUp/PageDown=detail->transcript  Ctrl+T=toggle  /detail /help /changes /review /undo /redo",
      width,
    ),
  );

  return lines.join("\n");
}

export function createDetailViewport(params: {
  lines: readonly string[];
  width: number;
  maxLines: number;
  scrollOffset: number;
}): TuiDetailViewport {
  const rendered = params.lines.length === 0
    ? ["(no detail)"]
    : renderWrappedDetailLines(params.lines, params.width);
  const totalLines = Math.max(1, rendered.length);
  const maxLines = Math.max(1, params.maxLines);
  const maxOffset = Math.max(0, totalLines - maxLines);
  const scrollOffset = clamp(params.scrollOffset, 0, maxOffset);
  const visibleLines = fitSectionLines(
    rendered.slice(scrollOffset, scrollOffset + maxLines),
    maxLines,
  );

  return {
    lines: visibleLines,
    scrollOffset,
    totalLines,
    visibleStart: totalLines === 0 ? 0 : scrollOffset + 1,
    visibleEnd: totalLines === 0 ? 0 : Math.min(totalLines, scrollOffset + maxLines),
    canScroll: totalLines > maxLines,
  };
}

function renderTranscriptLines(
  turns: readonly TuiTurn[],
  selectedIndex: number,
  scrollOffset: number,
  width: number,
  maxLines: number,
  selectedSearchHitIndex: number,
): string[] {
  if (turns.length === 0) {
    return fitSectionLines([truncateLine("(no turns yet)", width)], maxLines);
  }

  const start = Math.max(0, Math.min(scrollOffset, Math.max(turns.length - 1, 0)));
  const end = Math.min(turns.length, start + Math.max(1, maxLines));
  const visibleTurns = turns.slice(start, end);
  const lines: string[] = [];

  for (let index = 0; index < visibleTurns.length; index += 1) {
    const turn = visibleTurns[index]!;
    const absoluteIndex = start + index;
    const selected = absoluteIndex === selectedIndex ? ">" : " ";
    const hit = absoluteIndex === selectedSearchHitIndex ? "*" : " ";
    const header = `${selected}${hit} [${absoluteIndex + 1}] ${turn.kind} ${turn.status} ${turn.title}`;
    lines.push(truncateLine(header, width));
    lines.push(
      truncateLine(
        `  ${turn.summary}${turn.events.length > 0 ? ` | events=${turn.events.length}` : ""}`,
        width,
      ),
    );

    if (!turn.collapsed) {
      const preview = limitSectionLines(turn.detailLines, 3);
      for (const line of preview) {
        lines.push(truncateLine(`    ${line}`, width));
      }
    }
  }

  return fitSectionLines(limitSectionLines(lines, maxLines), maxLines);
}

export function createTurnDetailLinesFromEvents(events: readonly SessionEvent[]): string[] {
  const lines: string[] = [];

  for (const event of events) {
    const prefix = `${event.timestamp} | ${event.role}`;
    if (event.role === "tool") {
      const toolName = extractToolNameFromEvent(event);
      const summary = extractToolResultSummary(event.content, toolName);
      lines.push(`${prefix} | ${toolName ?? "tool"}`);
      if (summary) {
        lines.push(`  ${summary}`);
      }
      lines.push(...wrapLines(event.content.trim(), 100).map((line) => `  ${line}`));
      continue;
    }

    lines.push(prefix);
    lines.push(...wrapLines(event.content.trim(), 100).map((line) => `  ${line}`));
  }

  return lines;
}

export function createSlashDetailLines(output: string): string[] {
  return wrapLines(output.trim(), 100);
}

export function wrapLines(value: string, width: number): string[] {
  const sourceLines = value.split(/\r?\n/);
  const wrapped: string[] = [];

  for (const line of sourceLines) {
    if (line.length === 0) {
      wrapped.push("");
      continue;
    }

    wrapped.push(...chunkString(line, Math.max(20, width)));
  }

  return wrapped.length > 0 ? wrapped : [""];
}

function renderWrappedDetailLines(lines: readonly string[], width: number): string[] {
  const rendered: string[] = [];
  for (const line of lines) {
    rendered.push(...wrapLines(line, width).map((entry) => truncateLine(entry, width)));
  }
  return rendered.length > 0 ? rendered : ["(no detail)"];
}

function formatDetailTitle(title: string, viewport: TuiDetailViewport): string {
  if (!viewport.canScroll) {
    return title;
  }

  return `${title} (${viewport.visibleStart}-${viewport.visibleEnd}/${viewport.totalLines})`;
}

function chunkString(value: string, width: number): string[] {
  const chunks: string[] = [];
  let remaining = value;

  while (remaining.length > width) {
    chunks.push(remaining.slice(0, width));
    remaining = remaining.slice(width);
  }

  chunks.push(remaining);
  return chunks;
}

function limitSectionLines(lines: readonly string[], maxLines: number): string[] {
  if (lines.length <= maxLines) {
    return [...lines];
  }

  return lines.slice(0, Math.max(1, maxLines - 1)).concat("...");
}

function fitSectionLines(lines: readonly string[], maxLines: number): string[] {
  const fitted = lines.slice(0, maxLines);
  while (fitted.length < maxLines) {
    fitted.push("");
  }
  return fitted;
}

function truncateLine(value: string, width: number): string {
  if (value.length <= width) {
    return value;
  }

  if (width <= 3) {
    return value.slice(0, width);
  }

  return `${value.slice(0, width - 3)}...`;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
