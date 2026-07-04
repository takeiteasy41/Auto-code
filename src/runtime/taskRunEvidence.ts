import { isAbsolute, relative, resolve } from "node:path";
import type { SessionEvent } from "./sessionStore.js";
import type { ToolName } from "../tools/base.js";
import type {
  ReadFileModeCounts,
  StructuredRetryTargetGateCounts,
  ToolObservabilitySummary,
} from "./taskRunOutput.js";

export type ShellCommandEvidence = {
  command: string;
  ok: boolean;
  content: string;
  event: SessionEvent;
};

export type ToolResultEvidence = {
  toolName: ToolName;
  summary: string;
  ok: boolean;
  content: string;
  event: SessionEvent;
};

export function collectReadFileModeCounts(
  events: readonly SessionEvent[],
): ReadFileModeCounts {
  const counts = createEmptyReadFileModeCounts();

  for (const event of events) {
    const toolCall = event.toolCall;
    if (event.role !== "tool" || toolCall?.toolName !== "read_file") {
      continue;
    }

    if (Object.hasOwn(toolCall.args, "symbol")) {
      counts.symbol += 1;
      continue;
    }

    if (
      Object.hasOwn(toolCall.args, "startLine") ||
      Object.hasOwn(toolCall.args, "endLine")
    ) {
      counts.line_range += 1;
      continue;
    }

    counts.full += 1;
  }

  return counts;
}

export function collectToolObservabilitySummary(
  events: readonly SessionEvent[],
): ToolObservabilitySummary {
  return {
    readFileModeCounts: collectReadFileModeCounts(events),
    structuredRetryTargetGateCounts:
      collectStructuredRetryTargetGateCounts(events),
  };
}

export function collectStructuredRetryTargetGateCounts(
  events: readonly SessionEvent[],
): StructuredRetryTargetGateCounts {
  const counts = createEmptyStructuredRetryTargetGateCounts();

  for (const event of events) {
    if (event.role !== "tool") {
      continue;
    }

    for (const diagnostic of event.diagnostics ?? []) {
      if (
        diagnostic.kind !== "structured_retry_target_gate" ||
        typeof diagnostic.action !== "string"
      ) {
        continue;
      }

      if (
        diagnostic.action === "read_only_loop_before_diff" ||
        diagnostic.action === "verification_before_diff" ||
        diagnostic.action === "verification_before_diff_inspection" ||
        diagnostic.action === "final_before_diff" ||
        diagnostic.action === "final_before_diff_inspection"
      ) {
        counts[diagnostic.action] += 1;
      }
    }
  }

  return counts;
}

export function collectChangedFilesFromEvents(
  events: readonly SessionEvent[],
  workspaceRoot?: string,
): readonly string[] {
  const changedFiles = new Set<string>();

  for (const event of events) {
    if (event.role !== "tool") {
      continue;
    }

    const ledgerFileChanges = event.changeLedgerEntry?.fileChanges ?? [];
    for (const fileChange of ledgerFileChanges) {
      if (fileChange.afterContent === fileChange.beforeContent) {
        continue;
      }

      changedFiles.add(
        normalizeWorkspacePath(fileChange.path, workspaceRoot),
      );
    }

    if (event.changeLedgerEntry?.kind === "shell") {
      const ledgerAffectedFiles = event.changeLedgerEntry.workspaceMutationPaths ??
        event.changeLedgerEntry.affectedFiles ?? [];
      for (const path of ledgerAffectedFiles) {
        changedFiles.add(normalizeWorkspacePath(path, workspaceRoot));
      }
    }

    for (const match of event.content.matchAll(/^(?:PATCHED|WROTE)\s+(.+)$/gm)) {
      if (match[1]) {
        changedFiles.add(normalizeWorkspacePath(match[1].trim(), workspaceRoot));
      }
    }
  }

  return [...changedFiles];
}

function createEmptyReadFileModeCounts(): ReadFileModeCounts {
  return {
    full: 0,
    line_range: 0,
    symbol: 0,
  };
}

function createEmptyStructuredRetryTargetGateCounts(): StructuredRetryTargetGateCounts {
  return {
    read_only_loop_before_diff: 0,
    verification_before_diff: 0,
    verification_before_diff_inspection: 0,
    final_before_diff: 0,
    final_before_diff_inspection: 0,
  };
}

export function collectShellCommandsFromEvents(
  events: readonly SessionEvent[],
): readonly string[] {
  return collectShellCommandEvidence(events).map((entry) => entry.command);
}

export function collectShellCommandEvidence(
  events: readonly SessionEvent[],
): readonly ShellCommandEvidence[] {
  const evidence: ShellCommandEvidence[] = [];

  for (const event of events) {
    if (extractToolNameFromEvent(event) !== "shell") {
      continue;
    }

    const command = event.content.match(/COMMAND:\r?\n([^\r\n]+)/)?.[1]?.trim();
    if (!command) {
      continue;
    }

    evidence.push({
      command,
      ok: resolveToolEventOk(event),
      content: event.content,
      event,
    });
  }

  return evidence;
}

export function hasWorkspaceWriteEvidence(
  events: readonly SessionEvent[],
  workspaceRoot?: string,
): boolean {
  if (collectChangedFilesFromEvents(events, workspaceRoot).length > 0) {
    return true;
  }

  return collectToolResultEvidence(events, [
    "apply_patch",
    "replace_range",
    "write_file",
  ]).some((entry) => entry.ok);
}

export function findShellCommandEvidence(
  events: readonly SessionEvent[],
  command: string,
): ShellCommandEvidence | null {
  const matches = collectShellCommandEvidence(events).filter((entry) =>
    entry.command === command
  );
  return matches.at(-1) ?? null;
}

export function hasBlockingToolError(events: readonly SessionEvent[]): boolean {
  return events.some((event) => {
    if (event.role !== "tool") {
      return false;
    }

    const ledgerStatus = event.changeLedgerEntry?.executionStatus;
    if (ledgerStatus === "blocked") {
      return true;
    }

    if (ledgerStatus === "failed") {
      return false;
    }

    return /ERROR:\n(?:.*approval denied.*|.*denied.*|.*not allowed.*)/is.test(
      event.content,
    );
  });
}

export function collectToolResultEvidence(
  events: readonly SessionEvent[],
  toolNames?: readonly ToolName[],
): readonly ToolResultEvidence[] {
  const entries: ToolResultEvidence[] = [];
  const allowedToolNames = toolNames ? new Set(toolNames) : null;

  for (const event of events) {
    const toolName = extractToolNameFromEvent(event);
    if (!toolName) {
      continue;
    }

    if (allowedToolNames && !allowedToolNames.has(toolName)) {
      continue;
    }

    const summary = extractToolResultSummary(event.content, toolName);
    if (!summary) {
      continue;
    }

    entries.push({
      toolName,
      summary,
      ok: resolveToolEventOk(event),
      content: event.content,
      event,
    });
  }

  return entries;
}

export function collectToolResultSummaries(
  events: readonly SessionEvent[],
  toolNames?: readonly ToolName[],
): readonly string[] {
  return collectToolResultEvidence(events, toolNames).map((entry) => entry.summary);
}

export function collectToolErrorSummaries(
  events: readonly SessionEvent[],
  toolNames?: readonly ToolName[],
): readonly string[] {
  return collectToolResultEvidence(events, toolNames)
    .filter((entry) => !entry.ok)
    .map((entry) => entry.summary);
}

export function extractToolResultSummary(
  content: string,
  toolName: ToolName | null,
): string | null {
  if (!toolName) {
    return null;
  }

  if (toolName === "shell") {
    return summarizeShellToolResult(content);
  }

  if (
    toolName === "apply_patch" ||
    toolName === "replace_range" ||
    toolName === "write_file"
  ) {
    return summarizeWriteToolResult(content);
  }

  const resultBody = extractToolResultBody(content);
  return resultBody ? extractFirstMeaningfulLine(resultBody) : null;
}

export function extractToolNameFromEvent(
  event: SessionEvent,
): ToolName | null {
  if (event.role !== "tool") {
    return null;
  }

  const match = event.content.match(/^Tool ([a-z_]+)/m);
  return match?.[1] ? (match[1] as ToolName) : null;
}

function extractToolResultBody(content: string): string | null {
  const match = content.match(/\nResult:\n([\s\S]+)$/);
  return match?.[1]?.trim() ?? null;
}

function extractFirstMeaningfulLine(content: string): string | null {
  const line = content
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .find((entry) => entry.length > 0);
  return line ?? null;
}

function summarizeWriteToolResult(content: string): string | null {
  const permissionSummary = extractPermissionSummary(content);
  const patchedLine = content.match(/^(?:PATCHED|WROTE)\s+(.+)$/m)?.[0];
  if (patchedLine) {
    return appendPermissionSummary(patchedLine, permissionSummary);
  }

  const errorLine = content.match(/\r?\nERROR:\r?\n([^\r\n]+)/)?.[1]?.trim();
  if (errorLine) {
    return appendPermissionSummary(errorLine, permissionSummary);
  }

  const resultBody = extractToolResultBody(content);
  const summary = resultBody ? extractFirstMeaningfulLine(resultBody) : null;
  return appendPermissionSummary(summary, permissionSummary);
}

function summarizeShellToolResult(content: string): string | null {
  const permissionSummary = extractPermissionSummary(content);
  const command = content.match(/COMMAND:\r?\n([^\r\n]+)/)?.[1]?.trim() ?? "(unknown)";
  const errorSummary = content.match(/\r?\nERROR:\r?\n([^\r\n]+)/)?.[1]?.trim();
  if (errorSummary) {
    return appendPermissionSummary(
      `${command} | failed | ${errorSummary}`,
      permissionSummary,
    );
  }

  const verificationSummary =
    content.match(/# pass \d+/i)?.[0] ??
    content.match(/# fail \d+/i)?.[0] ??
    content.match(/\bok \d+ - .+/i)?.[0] ??
    null;

  const summary = verificationSummary
    ? `${command} | ${verificationSummary}`
    : `${command} | command completed`;
  return appendPermissionSummary(summary, permissionSummary);
}

function extractPermissionSummary(content: string): string | null {
  const summaryLine = content.match(/PERMISSION:\r?\n([^\r\n]+)/)?.[1]?.trim();
  if (!summaryLine) {
    return null;
  }

  const segments = summaryLine.split("|").map((segment) => segment.trim());
  const decision = segments[0];
  if (!decision) {
    return null;
  }

  const source = extractPermissionSegmentValue(summaryLine, "source");
  const risk = extractPermissionSegmentValue(summaryLine, "risk");
  const rule = extractPermissionSegmentValue(summaryLine, "rule");
  const details = [
    risk ? `risk=${risk}` : null,
    rule ? `rule=${rule}` : null,
  ].filter((value): value is string => !!value);

  const base = source
    ? `permission=${decision} via ${source}`
    : `permission=${decision}`;
  return details.length > 0 ? `${base} (${details.join(", ")})` : base;
}

function extractPermissionSegmentValue(
  content: string,
  label: string,
): string | null {
  const match = content.match(new RegExp(`\\b${label}=([^|\\r\\n]+)`));
  return match?.[1]?.trim() ?? null;
}

function appendPermissionSummary(
  summary: string | null,
  permissionSummary: string | null,
): string | null {
  if (!summary) {
    return permissionSummary;
  }

  return permissionSummary ? `${summary} | ${permissionSummary}` : summary;
}

function normalizeWorkspacePath(
  path: string,
  workspaceRoot?: string,
): string {
  const normalizedPath = path.replace(/\\/g, "/");
  if (!workspaceRoot || !isAbsolute(path)) {
    return normalizedPath;
  }

  const relativePath = relative(resolve(workspaceRoot), path).replace(/\\/g, "/");
  return relativePath.length > 0 && !relativePath.startsWith("..")
    ? relativePath
    : normalizedPath;
}

function resolveToolEventOk(event: SessionEvent): boolean {
  if (typeof event.toolResultOk === "boolean") {
    return event.toolResultOk;
  }

  const executionStatus = event.changeLedgerEntry?.executionStatus;
  if (executionStatus) {
    return executionStatus === "succeeded";
  }

  return !/\r?\nERROR:\r?\n/i.test(event.content);
}
