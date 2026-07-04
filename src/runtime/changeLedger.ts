import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import {
  classifyShellPermissionRisk,
  type PermissionRiskClass,
} from "./permissions.js";
import type { SessionEvent } from "./sessionStore.js";
import type { VerificationOutcomeVerdict } from "./taskRunOutput.js";
import {
  buildFileDiffPreview,
  type GitDiffFileStatus,
  type GitDiffPreview,
} from "./gitAdapter.js";

export type ChangeLedgerEntryKind =
  | "apply_patch"
  | "replace_range"
  | "write_file"
  | "shell"
  | "verification";

export type ChangeReviewState =
  | "needs-review"
  | "accepted"
  | "unsafe"
  | "reverted";

export type RestorableChangeReviewState = Exclude<ChangeReviewState, "reverted">;

export type ChangeLedgerExecutionStatus = "succeeded" | "failed" | "blocked";

export type ChangeLedgerFileChange = {
  path: string;
  status: GitDiffFileStatus;
  beforeContent: string | null;
  afterContent: string | null;
  diff: GitDiffPreview;
};

export type ChangeLedgerVerification = {
  verdict: VerificationOutcomeVerdict;
  summary: string;
  commands: readonly string[];
  evidence: readonly string[];
  verifiedFiles: readonly string[];
};

export type ChangeLedgerEntry = {
  id: string;
  timestamp: string;
  kind: ChangeLedgerEntryKind;
  title: string;
  summary: string;
  executionStatus: ChangeLedgerExecutionStatus;
  affectedFiles: readonly string[];
  workspaceMutationPaths?: readonly string[];
  diffSummary: readonly string[];
  reviewState: ChangeReviewState;
  previousReviewState?: RestorableChangeReviewState;
  reversible: boolean;
  applied: boolean;
  fileChanges: readonly ChangeLedgerFileChange[];
  shellCommand?: string;
  shellRisk?: PermissionRiskClass;
  verification?: ChangeLedgerVerification | null;
};

export type PersistedChangeLedger = {
  entries: readonly ChangeLedgerEntry[];
  revisionIds: readonly string[];
  revisionCursor: number;
};

export type ChangeLedgerAcceptResult =
  | {
      kind: "accepted";
      ledger: PersistedChangeLedger;
      entry: ChangeLedgerEntry;
    }
  | {
      kind: "blocked";
      entry: ChangeLedgerEntry;
      reason: string;
      details: readonly string[];
    };

export type ChangeLedgerApplyResult =
  | {
      kind: "applied";
      ledger: PersistedChangeLedger;
      entry: ChangeLedgerEntry;
    }
  | {
      kind: "blocked";
      entry: ChangeLedgerEntry;
      reason: string;
      details: readonly string[];
    };

export type WorkspaceFileSnapshot = ReadonlyMap<string, string>;

const SHELL_LEDGER_IGNORED_DIRECTORY_NAMES = new Set([
  ".git",
]);

export function createEmptyChangeLedger(): PersistedChangeLedger {
  return {
    entries: [],
    revisionIds: [],
    revisionCursor: 0,
  };
}

export function cloneChangeLedgerEntry(
  entry: ChangeLedgerEntry,
): ChangeLedgerEntry {
  return {
    ...entry,
    affectedFiles: [...entry.affectedFiles],
    workspaceMutationPaths: entry.workspaceMutationPaths
      ? [...entry.workspaceMutationPaths]
      : entry.workspaceMutationPaths,
    diffSummary: [...entry.diffSummary],
    fileChanges: entry.fileChanges.map(cloneChangeLedgerFileChange),
    verification: entry.verification
      ? {
          ...entry.verification,
          commands: [...entry.verification.commands],
          evidence: [...entry.verification.evidence],
          verifiedFiles: [...entry.verification.verifiedFiles],
        }
      : entry.verification ?? null,
  };
}

export function cloneChangeLedger(
  ledger: PersistedChangeLedger | null | undefined,
): PersistedChangeLedger {
  if (!ledger) {
    return createEmptyChangeLedger();
  }

  return {
    entries: ledger.entries.map(cloneChangeLedgerEntry),
    revisionIds: [...ledger.revisionIds],
    revisionCursor: ledger.revisionCursor,
  };
}

export function appendChangeLedgerEntry(
  ledger: PersistedChangeLedger | null | undefined,
  entry: ChangeLedgerEntry,
): PersistedChangeLedger {
  const nextLedger = cloneChangeLedger(ledger);
  const nextEntry = cloneChangeLedgerEntry(entry);
  nextLedger.entries = [...nextLedger.entries, nextEntry];

  if (nextEntry.reversible) {
    const activeRevisionIds = nextLedger.revisionIds.slice(
      0,
      nextLedger.revisionCursor,
    );
    nextLedger.revisionIds = [...activeRevisionIds, nextEntry.id];
    nextLedger.revisionCursor = nextLedger.revisionIds.length;
  }

  return nextLedger;
}

export function buildChangeLedgerFromEvents(
  events: readonly SessionEvent[],
): PersistedChangeLedger {
  let ledger = createEmptyChangeLedger();
  for (const event of events) {
    if (!event.changeLedgerEntry) {
      continue;
    }

    ledger = appendChangeLedgerEntry(ledger, event.changeLedgerEntry);
  }
  return ledger;
}

export function createFileToolChangeLedgerEntry(params: {
  kind: Extract<ChangeLedgerEntryKind, "apply_patch" | "replace_range" | "write_file">;
  path: string;
  beforeContent: string | null;
  afterContent: string;
  summary: string;
  reviewState?: RestorableChangeReviewState;
  timestamp?: string;
}): ChangeLedgerEntry {
  const diff = buildFileDiffPreview({
    path: normalizeWorkspacePath(params.path),
    beforeContent: params.beforeContent,
    afterContent: params.afterContent,
  });
  const fileChange: ChangeLedgerFileChange = {
    path: normalizeWorkspacePath(params.path),
    status: diff.status,
    beforeContent: params.beforeContent,
    afterContent: params.afterContent,
    diff,
  };

  return {
    id: randomUUID(),
    timestamp: params.timestamp ?? new Date().toISOString(),
    kind: params.kind,
    title: `${params.kind} ${fileChange.path}`,
    summary: params.summary,
    executionStatus: "succeeded",
    affectedFiles: [fileChange.path],
    diffSummary: [...diff.previewLines],
    reviewState: params.reviewState ?? "needs-review",
    reversible: true,
    applied: true,
    fileChanges: [fileChange],
  };
}

export function createShellToolChangeLedgerEntry(params: {
  command: string;
  ok: boolean;
  stdout?: string;
  stderr?: string;
  errorMessage?: string;
  timestamp?: string;
  fileChanges?: readonly ChangeLedgerFileChange[];
  observedPaths?: readonly string[];
}): ChangeLedgerEntry {
  const shellRisk = classifyShellPermissionRisk(params.command);
  const fileChanges = (params.fileChanges ?? []).map(cloneChangeLedgerFileChange);
  const observedPaths = collectUniqueWorkspacePaths(params.observedPaths ?? []);
  const executionStatus = resolveChangeLedgerExecutionStatus({
    ok: params.ok,
    message: params.errorMessage,
  });
  const workspaceMutationPaths = collectUniqueWorkspacePaths([
    ...fileChanges.map((change) => change.path),
    ...observedPaths,
  ]);
  const hasWorkspaceChanges = workspaceMutationPaths.length > 0;
  const verificationVerdict =
    executionStatus === "succeeded"
      ? "passed"
      : executionStatus === "blocked"
        ? "blocked"
        : "failed";
  const isVerification =
    !hasWorkspaceChanges &&
    (shellRisk === "read-only" || shellRisk === "package-script");
  const affectedFiles = collectFileChangePaths(fileChanges);
  const verificationSummary = createShellChangeLedgerSummary({
    command: params.command,
    errorMessage: params.errorMessage,
    executionStatus,
    fileChanges,
    observedPaths: workspaceMutationPaths,
  });
  const reviewState = resolveShellReviewState({
    executionStatus,
    hasWorkspaceChanges,
    isVerification,
    shellRisk,
  });

  return {
    id: randomUUID(),
    timestamp: params.timestamp ?? new Date().toISOString(),
    kind: isVerification ? "verification" : "shell",
    title: `${isVerification ? "verification" : "shell"} ${params.command}`,
    summary: verificationSummary,
    executionStatus,
    affectedFiles: hasWorkspaceChanges ? workspaceMutationPaths : affectedFiles,
    workspaceMutationPaths: hasWorkspaceChanges ? workspaceMutationPaths : undefined,
    diffSummary: createShellDiffSummaryLines({
      command: params.command,
      executionStatus,
      stdout: params.stdout,
      stderr: params.stderr,
      errorMessage: params.errorMessage,
      fileChanges,
      observedPaths: workspaceMutationPaths,
    }),
    reviewState,
    reversible: fileChanges.length > 0,
    applied: fileChanges.length > 0,
    fileChanges,
    shellCommand: params.command,
    shellRisk,
    verification: isVerification
      ? {
        verdict: verificationVerdict,
          summary: verificationSummary,
          commands: [params.command],
          evidence: collectShellEvidenceLines(params),
          verifiedFiles: [],
        }
      : null,
  };
}

export function createToolErrorChangeLedgerEntry(params: {
  toolName: string;
  args: Record<string, unknown>;
  message: string;
  timestamp?: string;
}): ChangeLedgerEntry | null {
  const timestamp = params.timestamp ?? new Date().toISOString();

  if (params.toolName === "shell" && typeof params.args.command === "string") {
    return createShellToolChangeLedgerEntry({
      command: params.args.command,
      ok: false,
      errorMessage: params.message,
      fileChanges: [],
      timestamp,
    });
  }

  if (
    (params.toolName === "apply_patch" || params.toolName === "write_file") &&
    typeof params.args.path === "string"
  ) {
    const normalizedPath = normalizeWorkspacePath(params.args.path);
    const executionStatus = resolveChangeLedgerExecutionStatus({
      ok: false,
      message: params.message,
    });
    return {
      id: randomUUID(),
      timestamp,
      kind: params.toolName,
      title: `${params.toolName} ${normalizedPath}`,
      summary: params.message,
      executionStatus,
      affectedFiles: [normalizedPath],
      workspaceMutationPaths: [normalizedPath],
      diffSummary: [
        `${params.toolName} ${executionStatus === "blocked" ? "was blocked" : "failed"} before the workspace changed.`,
        `Reason: ${params.message}`,
      ],
      reviewState: "unsafe",
      reversible: false,
      applied: false,
      fileChanges: [],
    };
  }

  return null;
}

export function renderChangeLedgerLines(
  ledger: PersistedChangeLedger | null | undefined,
): readonly string[] {
  const resolvedLedger = cloneChangeLedger(ledger);
  if (resolvedLedger.entries.length === 0) {
    return ["No change ledger entries were recorded for this run."];
  }

  return resolvedLedger.entries.map((entry, index) => {
    const undoAvailable = getUndoAvailability(resolvedLedger, entry) ? "yes" : "no";
    const redoAvailable = getRedoAvailability(resolvedLedger, entry) ? "yes" : "no";
    const affectedFiles =
      entry.affectedFiles.length > 0
        ? entry.affectedFiles.join(", ")
        : "(none)";

    return [
      `${index + 1}. [${entry.kind}] ${entry.reviewState}`,
      `exec=${entry.executionStatus}`,
      `files=${affectedFiles}`,
      `undo=${undoAvailable}`,
      `redo=${redoAvailable}`,
      entry.summary,
    ].join(" | ");
  });
}

export function renderChangeLedgerEntryDetailLines(
  ledger: PersistedChangeLedger,
  entry: ChangeLedgerEntry,
): readonly string[] {
  const lines = [
    `Change: ${entry.id}`,
    `Kind: ${entry.kind}`,
    `Review state: ${entry.reviewState}`,
    `Execution status: ${entry.executionStatus}`,
    `Applied: ${entry.applied ? "yes" : "no"}`,
    `Affected files: ${entry.affectedFiles.join(", ") || "(none)"}`,
    `Undo available: ${getUndoAvailability(ledger, entry) ? "yes" : "no"}`,
    `Redo available: ${getRedoAvailability(ledger, entry) ? "yes" : "no"}`,
    `Summary: ${entry.summary}`,
  ];

  if (entry.previousReviewState) {
    lines.push(`Previous review state: ${entry.previousReviewState}`);
  }
  if (entry.workspaceMutationPaths && entry.workspaceMutationPaths.length > 0) {
    lines.push(`Workspace mutation paths: ${entry.workspaceMutationPaths.join(", ")}`);
  }
  if (entry.shellCommand) {
    lines.push(`Command: ${entry.shellCommand}`);
  }
  if (entry.shellRisk) {
    lines.push(`Shell risk: ${entry.shellRisk}`);
  }
  if (entry.verification) {
    lines.push(`Verification verdict: ${entry.verification.verdict}`);
    lines.push(`Verification commands: ${entry.verification.commands.join(" | ") || "(none)"}`);
    lines.push(`Verification evidence: ${entry.verification.evidence.join(" | ") || "(none)"}`);
    lines.push(`Verified files: ${entry.verification.verifiedFiles.join(", ") || "(none)"}`);
  }

  lines.push("Diff summary:");
  lines.push(...(entry.diffSummary.length > 0 ? entry.diffSummary : ["(none)"]));
  return lines;
}

export function findChangeLedgerEntryBySelector(
  ledger: PersistedChangeLedger | null | undefined,
  selector: string | undefined,
  fallbackEntryId?: string | null,
): ChangeLedgerEntry | null {
  const resolvedLedger = cloneChangeLedger(ledger);
  if (resolvedLedger.entries.length === 0) {
    return null;
  }

  const normalizedSelector = selector?.trim();
  if (!normalizedSelector) {
    if (fallbackEntryId) {
      const fallbackEntry = resolvedLedger.entries.find((entry) => entry.id === fallbackEntryId);
      if (fallbackEntry) {
        return fallbackEntry;
      }
    }

    return findLatestReviewableChangeLedgerEntry(resolvedLedger) ??
      resolvedLedger.entries[resolvedLedger.entries.length - 1] ??
      null;
  }

  if (normalizedSelector === "latest") {
    return resolvedLedger.entries[resolvedLedger.entries.length - 1] ?? null;
  }

  if (/^\d+$/.test(normalizedSelector)) {
    const index = Number(normalizedSelector);
    if (Number.isSafeInteger(index) && index >= 1) {
      return resolvedLedger.entries[index - 1] ?? null;
    }
  }

  return resolvedLedger.entries.find((entry) => entry.id === normalizedSelector) ?? null;
}

export function findLatestReviewableChangeLedgerEntry(
  ledger: PersistedChangeLedger,
): ChangeLedgerEntry | null {
  return [...ledger.entries]
    .reverse()
    .find((entry) => entry.reviewState === "needs-review" || entry.reviewState === "unsafe")
    ?? null;
}

export function acceptChangeLedgerEntry(
  ledger: PersistedChangeLedger,
  entryId: string,
): ChangeLedgerAcceptResult | null {
  const originalEntry = ledger.entries.find((entry) => entry.id === entryId);
  if (!originalEntry) {
    return null;
  }

  if (!originalEntry.applied) {
    return {
      kind: "blocked",
      entry: cloneChangeLedgerEntry(originalEntry),
      reason: `Cannot accept ${originalEntry.title} because it is not currently applied.`,
      details: [
        "This entry does not have applied workspace changes in the current session.",
        `Execution status: ${originalEntry.executionStatus}.`,
        `Review state remains ${originalEntry.reviewState}.`,
      ],
    };
  }

  const updatedLedger = replaceChangeLedgerEntry(ledger, entryId, (entry) => ({
    ...entry,
    reviewState: "accepted",
    previousReviewState: undefined,
  }));
  const updatedEntry = updatedLedger.entries.find((entry) => entry.id === entryId);
  if (!updatedEntry) {
    return null;
  }

  return {
    kind: "accepted",
    ledger: updatedLedger,
    entry: updatedEntry,
  };
}

export async function undoLatestChangeLedgerEntry(params: {
  ledger: PersistedChangeLedger;
  workspaceRoot: string;
}): Promise<ChangeLedgerApplyResult | null> {
  if (params.ledger.revisionCursor <= 0) {
    return null;
  }

  const changeId = params.ledger.revisionIds[params.ledger.revisionCursor - 1];
  if (!changeId) {
    return null;
  }

  const originalEntry = params.ledger.entries.find((entry) => entry.id === changeId);
  if (!originalEntry) {
    return null;
  }

  const safetyViolation = await validateChangeLedgerWorkspaceState({
    action: "undo",
    workspaceRoot: params.workspaceRoot,
    fileChanges: originalEntry.fileChanges,
    expectedCurrentState: "after",
    entry: originalEntry,
  });
  if (safetyViolation) {
    return safetyViolation;
  }

  await applyFileChanges(params.workspaceRoot, originalEntry.fileChanges, "before");
  const updatedLedger = replaceChangeLedgerEntry(
    {
      ...cloneChangeLedger(params.ledger),
      revisionCursor: params.ledger.revisionCursor - 1,
    },
    changeId,
    (entry) => ({
      ...entry,
      applied: false,
      previousReviewState: toRestorableReviewState(entry.reviewState),
      reviewState: "reverted",
    }),
  );
  const updatedEntry = updatedLedger.entries.find((entry) => entry.id === changeId);
  if (!updatedEntry) {
    return null;
  }

  return {
    kind: "applied",
    ledger: updatedLedger,
    entry: updatedEntry,
  };
}

export async function redoNextChangeLedgerEntry(params: {
  ledger: PersistedChangeLedger;
  workspaceRoot: string;
}): Promise<ChangeLedgerApplyResult | null> {
  if (params.ledger.revisionCursor >= params.ledger.revisionIds.length) {
    return null;
  }

  const changeId = params.ledger.revisionIds[params.ledger.revisionCursor];
  if (!changeId) {
    return null;
  }

  const originalEntry = params.ledger.entries.find((entry) => entry.id === changeId);
  if (!originalEntry) {
    return null;
  }

  const safetyViolation = await validateChangeLedgerWorkspaceState({
    action: "redo",
    workspaceRoot: params.workspaceRoot,
    fileChanges: originalEntry.fileChanges,
    expectedCurrentState: "before",
    entry: originalEntry,
  });
  if (safetyViolation) {
    return safetyViolation;
  }

  await applyFileChanges(params.workspaceRoot, originalEntry.fileChanges, "after");
  const updatedLedger = replaceChangeLedgerEntry(
    {
      ...cloneChangeLedger(params.ledger),
      revisionCursor: params.ledger.revisionCursor + 1,
    },
    changeId,
    (entry) => ({
      ...entry,
      applied: true,
      reviewState: entry.previousReviewState ?? "needs-review",
      previousReviewState: undefined,
    }),
  );
  const updatedEntry = updatedLedger.entries.find((entry) => entry.id === changeId);
  if (!updatedEntry) {
    return null;
  }

  return {
    kind: "applied",
    ledger: updatedLedger,
    entry: updatedEntry,
  };
}

export function getUndoAvailability(
  ledger: PersistedChangeLedger,
  entry: ChangeLedgerEntry,
): boolean {
  if (!entry.reversible || !entry.applied || ledger.revisionCursor <= 0) {
    return false;
  }

  return ledger.revisionIds[ledger.revisionCursor - 1] === entry.id;
}

export function getRedoAvailability(
  ledger: PersistedChangeLedger,
  entry: ChangeLedgerEntry,
): boolean {
  if (!entry.reversible || entry.applied || ledger.revisionCursor >= ledger.revisionIds.length) {
    return false;
  }

  return ledger.revisionIds[ledger.revisionCursor] === entry.id;
}

async function applyFileChanges(
  workspaceRoot: string,
  fileChanges: readonly ChangeLedgerFileChange[],
  direction: "before" | "after",
): Promise<void> {
  for (const fileChange of fileChanges) {
    const absolutePath = resolve(workspaceRoot, fileChange.path);
    const content =
      direction === "before"
        ? fileChange.beforeContent
        : fileChange.afterContent;

    if (content === null) {
      await rm(absolutePath, { force: true });
      continue;
    }

    await mkdir(dirname(absolutePath), { recursive: true });
    await writeFile(absolutePath, content, "utf8");
  }
}

export async function captureWorkspaceFileSnapshot(
  workspaceRoot: string,
): Promise<WorkspaceFileSnapshot> {
  const snapshot = new Map<string, string>();
  await captureWorkspaceFileSnapshotDirectory({
    workspaceRoot: resolve(workspaceRoot),
    directory: resolve(workspaceRoot),
    snapshot,
  });
  return snapshot;
}

export function buildWorkspaceFileChanges(params: {
  beforeSnapshot: WorkspaceFileSnapshot;
  afterSnapshot: WorkspaceFileSnapshot;
}): readonly ChangeLedgerFileChange[] {
  const paths = [...new Set([
    ...params.beforeSnapshot.keys(),
    ...params.afterSnapshot.keys(),
  ])].sort((left, right) => left.localeCompare(right));
  const changes: ChangeLedgerFileChange[] = [];

  for (const path of paths) {
    const beforeContent = params.beforeSnapshot.get(path) ?? null;
    const afterContent = params.afterSnapshot.get(path) ?? null;
    if (beforeContent === afterContent) {
      continue;
    }

    const diff = buildFileDiffPreview({
      path,
      beforeContent,
      afterContent,
    });
    changes.push({
      path,
      status: diff.status,
      beforeContent,
      afterContent,
      diff,
    });
  }

  return changes;
}

function replaceChangeLedgerEntry(
  ledger: PersistedChangeLedger,
  entryId: string,
  update: (entry: ChangeLedgerEntry) => ChangeLedgerEntry,
): PersistedChangeLedger {
  const nextLedger = cloneChangeLedger(ledger);
  nextLedger.entries = nextLedger.entries.map((entry) =>
    entry.id === entryId ? cloneChangeLedgerEntry(update(entry)) : entry
  );
  return nextLedger;
}

function createShellDiffSummaryLines(params: {
  command: string;
  executionStatus: ChangeLedgerExecutionStatus;
  stdout?: string;
  stderr?: string;
  errorMessage?: string;
  fileChanges: readonly ChangeLedgerFileChange[];
  observedPaths: readonly string[];
}): readonly string[] {
  const lines = [
    `COMMAND: ${params.command}`,
    params.executionStatus === "succeeded"
      ? "Result: command completed."
      : `Result: ${params.errorMessage ?? "command failed."}`,
  ];
  const stdoutPreview = extractPreviewLine(params.stdout);
  if (stdoutPreview) {
    lines.push(`STDOUT: ${stdoutPreview}`);
  }
  const stderrPreview = extractPreviewLine(params.stderr);
  if (stderrPreview) {
    lines.push(`STDERR: ${stderrPreview}`);
  }
  if (params.fileChanges.length > 0) {
    lines.push(
      `Workspace changes: ${params.fileChanges.length} file${params.fileChanges.length === 1 ? "" : "s"}.`,
    );
    for (const fileChange of params.fileChanges) {
      lines.push(fileChange.diff.summary);
      lines.push(...fileChange.diff.previewLines);
    }
  }
  const observedOnlyPaths = params.observedPaths.filter((path) =>
    !params.fileChanges.some((fileChange) => fileChange.path === path)
  );
  if (observedOnlyPaths.length > 0) {
    lines.push(
      "Observed workspace mutations with no remaining net diff:",
    );
    lines.push(...observedOnlyPaths.map((path) => `TOUCHED: ${path}`));
  }
  return lines;
}

function collectShellEvidenceLines(params: {
  stdout?: string;
  stderr?: string;
  errorMessage?: string;
  ok: boolean;
}): readonly string[] {
  const lines: string[] = [];
  const stdoutPreview = extractPreviewLine(params.stdout);
  if (stdoutPreview) {
    lines.push(`stdout: ${stdoutPreview}`);
  }
  const stderrPreview = extractPreviewLine(params.stderr);
  if (stderrPreview) {
    lines.push(`stderr: ${stderrPreview}`);
  }
  if (!params.ok && params.errorMessage) {
    lines.push(params.errorMessage);
  }
  return lines.length > 0 ? lines : [params.ok ? "command completed" : "command failed"];
}

function extractPreviewLine(value: string | undefined): string | null {
  if (!value) {
    return null;
  }

  const firstLine = value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return firstLine ? (firstLine.length > 180 ? `${firstLine.slice(0, 180)}...` : firstLine) : null;
}

function toRestorableReviewState(
  reviewState: ChangeReviewState,
): RestorableChangeReviewState {
  return reviewState === "reverted" ? "needs-review" : reviewState;
}

function normalizeWorkspacePath(path: string): string {
  return path.replace(/\\/g, "/");
}

function cloneChangeLedgerFileChange(
  change: ChangeLedgerFileChange,
): ChangeLedgerFileChange {
  return {
    ...change,
    diff: {
      ...change.diff,
      previewLines: [...change.diff.previewLines],
    },
  };
}

function resolveChangeLedgerExecutionStatus(params: {
  ok: boolean;
  message?: string;
}): ChangeLedgerExecutionStatus {
  if (params.ok) {
    return "succeeded";
  }

  return isBlockedChangeLedgerMessage(params.message) ? "blocked" : "failed";
}

function isBlockedChangeLedgerMessage(message: string | undefined): boolean {
  return /approval denied|denied|not allowed/i.test(message ?? "");
}

function collectFileChangePaths(
  fileChanges: readonly ChangeLedgerFileChange[],
): readonly string[] {
  return [...new Set(fileChanges.map((fileChange) => fileChange.path))];
}

function createShellChangeLedgerSummary(params: {
  command: string;
  errorMessage?: string;
  executionStatus: ChangeLedgerExecutionStatus;
  fileChanges: readonly ChangeLedgerFileChange[];
  observedPaths: readonly string[];
}): string {
  if (params.fileChanges.length > 0) {
    const fileLabel =
      params.fileChanges.length === 1 ? "workspace file" : "workspace files";
    if (params.executionStatus === "succeeded") {
      return `Command completed and modified ${params.fileChanges.length} ${fileLabel}: ${params.command}`;
    }

    return params.errorMessage
      ? `Command failed after modifying ${params.fileChanges.length} ${fileLabel}: ${params.command} | ${params.errorMessage}`
      : `Command failed after modifying ${params.fileChanges.length} ${fileLabel}: ${params.command}`;
  }

  if (params.executionStatus === "succeeded") {
    if (params.observedPaths.length > 0) {
      return `Command completed after touching ${params.observedPaths.length} workspace path${params.observedPaths.length === 1 ? "" : "s"} without leaving a net diff: ${params.command}`;
    }

    return `Command completed successfully: ${params.command}`;
  }

  return params.errorMessage
    ? `Command failed: ${params.command} | ${params.errorMessage}`
    : `Command failed: ${params.command}`;
}

function resolveShellReviewState(params: {
  executionStatus: ChangeLedgerExecutionStatus;
  hasWorkspaceChanges: boolean;
  isVerification: boolean;
  shellRisk: PermissionRiskClass;
}): RestorableChangeReviewState {
  if (params.hasWorkspaceChanges) {
    return params.shellRisk === "destructive" ||
      params.shellRisk === "networked" ||
      params.shellRisk === "read-only"
      ? "unsafe"
      : "needs-review";
  }

  if (params.isVerification) {
    return params.executionStatus === "succeeded" ? "accepted" : "needs-review";
  }

  return params.executionStatus === "succeeded" ? "needs-review" : "unsafe";
}

async function validateChangeLedgerWorkspaceState(params: {
  action: "undo" | "redo";
  workspaceRoot: string;
  fileChanges: readonly ChangeLedgerFileChange[];
  expectedCurrentState: "before" | "after";
  entry: ChangeLedgerEntry;
}): Promise<Extract<ChangeLedgerApplyResult, { kind: "blocked" }> | null> {
  const mismatchDetails: string[] = [];

  for (const fileChange of params.fileChanges) {
    const absolutePath = resolve(params.workspaceRoot, fileChange.path);
    const currentContent = await readOptionalWorkspaceFile(absolutePath);
    const expectedContent =
      params.expectedCurrentState === "before"
        ? fileChange.beforeContent
        : fileChange.afterContent;
    if (currentContent === expectedContent) {
      continue;
    }

    mismatchDetails.push(
      describeWorkspaceStateMismatch({
        action: params.action,
        path: fileChange.path,
        expectedContent,
        currentContent,
      }),
    );
  }

  if (mismatchDetails.length === 0) {
    return null;
  }

  return {
    kind: "blocked",
    entry: cloneChangeLedgerEntry(params.entry),
    reason:
      params.action === "undo"
        ? `Undo blocked for ${params.entry.title} because the current workspace no longer matches the recorded applied state.`
        : `Redo blocked for ${params.entry.title} because the current workspace no longer matches the recorded pre-change state.`,
    details: [
      params.action === "undo"
        ? "Undo would overwrite newer workspace changes, so it was blocked."
        : "Redo would overwrite newer workspace changes, so it was blocked.",
      ...mismatchDetails,
    ],
  };
}

async function readOptionalWorkspaceFile(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return null;
    }

    throw error;
  }
}

function describeWorkspaceStateMismatch(params: {
  action: "undo" | "redo";
  path: string;
  expectedContent: string | null;
  currentContent: string | null;
}): string {
  const expectedDescription =
    params.expectedContent === null ? "absent" : "the recorded file contents";
  const currentDescription =
    params.currentContent === null ? "absent" : "different live contents";
  return `${params.path}: expected ${expectedDescription} before ${params.action}, but found ${currentDescription}.`;
}

async function captureWorkspaceFileSnapshotDirectory(params: {
  workspaceRoot: string;
  directory: string;
  snapshot: Map<string, string>;
}): Promise<void> {
  const entries = (await readdir(params.directory, { withFileTypes: true })).sort(
    (left, right) => left.name.localeCompare(right.name),
  );

  for (const entry of entries) {
    const absolutePath = join(params.directory, entry.name);
    const relativePath = normalizeWorkspacePath(
      relative(params.workspaceRoot, absolutePath),
    );

    if (entry.isDirectory()) {
      if (shouldIgnoreShellLedgerDirectory(entry.name, relativePath)) {
        continue;
      }

      await captureWorkspaceFileSnapshotDirectory({
        workspaceRoot: params.workspaceRoot,
        directory: absolutePath,
        snapshot: params.snapshot,
      });
      continue;
    }

    if (!entry.isFile()) {
      continue;
    }

    params.snapshot.set(relativePath, await readFile(absolutePath, "utf8"));
  }
}

function shouldIgnoreShellLedgerDirectory(
  directoryName: string,
  relativePath: string,
): boolean {
  if (SHELL_LEDGER_IGNORED_DIRECTORY_NAMES.has(directoryName)) {
    return true;
  }

  if (
    relativePath.startsWith(".auto-code/sessions/") ||
    relativePath === ".auto-code/sessions" ||
    relativePath.startsWith(".auto-code/repository-knowledge/") ||
    relativePath === ".auto-code/repository-knowledge"
  ) {
    return true;
  }

  return relativePath === directoryName && directoryName.startsWith(".tmp-");
}

function collectUniqueWorkspacePaths(paths: readonly string[]): readonly string[] {
  const uniquePaths = [...new Set(paths.map(normalizeWorkspacePath))]
    .filter((path) => path.length > 0)
    .sort((left, right) => left.localeCompare(right));
  return uniquePaths.filter((candidate) =>
    !uniquePaths.some(
      (other) =>
        other !== candidate &&
        other.startsWith(`${candidate}/`),
    ),
  );
}
