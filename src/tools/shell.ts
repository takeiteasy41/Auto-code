import { exec } from "node:child_process";
import { watch } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import {
  buildWorkspaceFileChanges,
  captureWorkspaceFileSnapshot,
  createShellToolChangeLedgerEntry,
} from "../runtime/changeLedger.js";
import {
  formatPermissionResolutionLines,
  requestApproval,
  type ApprovalRequest,
} from "../runtime/permissions.js";
import type { ToolDefinition } from "./base.js";
import { maybeTruncateToolOutput } from "./outputDiagnostics.js";

const execAsync = promisify(exec);
const SHELL_TRACKER_IGNORED_DIRECTORY_NAMES = new Set([".git"]);
const SHELL_STDOUT_CHAR_LIMIT = 18_000;
const SHELL_STDOUT_LINE_LIMIT = 240;
const SHELL_STDERR_CHAR_LIMIT = 16_000;
const SHELL_STDERR_LINE_LIMIT = 220;
const SHELL_WRITE_INTENT_SIGNAL_PATTERNS: ReadonlyArray<{
  signal: string;
  pattern: RegExp;
}> = [
  { signal: "python_path_write_text", pattern: /\bwrite_(?:text|bytes)\s*\(/i },
  { signal: "python_file_write", pattern: /\b(?:open|io\.open)\s*\([^)]*,\s*["'][^"']*[wax+][^"']*["'][\s,)]/i },
  { signal: "node_write_file", pattern: /\bwriteFile(?:Sync)?\s*\(/i },
  { signal: "generic_write_method", pattern: /\.write\s*\(/i },
  { signal: "powershell_file_write", pattern: /\b(?:set-content|add-content|out-file|new-item|copy-item|move-item)\b/i },
  { signal: "posix_in_place_edit", pattern: /\b(?:sed\s+-i|perl\s+-pi|git\s+apply)\b/i },
  { signal: "file_redirection", pattern: /(?:^|[^<])(?:>>|>|1>|1>>)\s*(?!&)\S+\.(?:py|pyi|js|jsx|ts|tsx|json|md|txt|toml|ya?ml|ini|cfg|css|scss|html|java|go|rs|c|cc|cpp|h|hpp|cs|rb|php)\b/i },
];
const SHELL_READ_ONLY_STREAM_WRITE_PATTERNS: ReadonlyArray<RegExp> = [
  /(?:^|[^\w.])(?:sys\.)?std(?:out|err)(?:\.buffer)?\.write\s*\(/i,
  /(?:^|[^\w.])process\.std(?:out|err)\.write\s*\(/i,
];

const argsSchema = z.object({
  command: z.string().min(1),
  timeoutMs: z.number().int().positive().max(120000).optional(),
});

export const shellTool: ToolDefinition = {
  name: "shell",
  description:
    "Run a shell command in the workspace. Use repository edit tools for file modifications and read_file/grep for source inspection; shell commands that look like file edits but produce no content diff, or read-only shell dumps that exceed the output budget, are treated as failed. On Windows, wrap PowerShell syntax with powershell -Command and do not use Unix heredocs such as python - <<'PY'.",
  argsDescription: '{ "command": "npm test", "timeoutMs": 60000 }',
  async run(rawArgs, context) {
    const args = argsSchema.parse(rawArgs);

    const approvalRequest: ApprovalRequest = {
      mode: context.approvalMode,
      action: "shell",
      details: `About to run:\n${args.command}`,
      workspaceRoot: context.workspaceRoot,
      tool: "shell",
      command: args.command,
      role: context.role,
      runId: context.runId,
    };

    const resolution = await requestApproval(approvalRequest);
    const permissionLines = formatPermissionResolutionLines(resolution).join("\n");
    const shouldTrackWorkspaceChanges =
      resolution.target.riskClass !== "destructive";
    const beforeSnapshot = shouldTrackWorkspaceChanges
      ? await captureWorkspaceFileSnapshot(context.workspaceRoot)
      : null;
    const workspaceMutationTracker = shouldTrackWorkspaceChanges
      ? await createWorkspaceMutationTracker(context.workspaceRoot)
      : null;

    try {
      const { stdout, stderr } = await execAsync(args.command, {
        cwd: context.workspaceRoot,
        timeout: args.timeoutMs ?? 60000,
        maxBuffer: 1024 * 1024 * 8,
      });
      const observedPaths = await workspaceMutationTracker?.stop();
      const afterSnapshot = beforeSnapshot
        ? await captureWorkspaceFileSnapshot(context.workspaceRoot)
        : null;
      const fileChanges = beforeSnapshot && afterSnapshot
        ? buildWorkspaceFileChanges({
            beforeSnapshot,
            afterSnapshot,
          })
        : [];
      const diagnostics = createShellWriteIntentWithoutEffectDiagnostics({
        command: args.command,
        fileChanges,
        observedPaths: observedPaths ?? [],
      });
      const output = formatShellToolContent({
        permissionLines,
        command: args.command,
        stdout,
        stderr,
      });
      const combinedDiagnostics = [
        ...output.diagnostics,
        ...(diagnostics ?? []),
      ];
      const noEffectWriteDiagnostic = diagnostics?.[0];
      const truncatedReadOnlyDiagnostic = shouldFailShellOutputTruncatedReadOnlyCommand({
        command: args.command,
        riskClass: resolution.target.riskClass ?? "unknown",
        diagnostics: output.diagnostics,
      })
        ? output.diagnostics.find(
            (diagnostic) => diagnostic.kind === "tool_output_truncated",
          )
        : undefined;
      const commandOk = !noEffectWriteDiagnostic && !truncatedReadOnlyDiagnostic;
      const errorMessage = noEffectWriteDiagnostic?.message ??
        (truncatedReadOnlyDiagnostic
          ? "Shell command returned oversized read-only output."
          : undefined);

      return {
        ok: commandOk,
        content: commandOk
          ? output.content
          : noEffectWriteDiagnostic
            ? appendShellNoEffectFailureContent(output.content, noEffectWriteDiagnostic)
            : appendShellTruncatedReadOnlyFailureContent(output.content),
        diagnostics: combinedDiagnostics.length > 0 ? combinedDiagnostics : undefined,
        changeLedgerEntry: createShellToolChangeLedgerEntry({
          command: args.command,
          ok: commandOk,
          stdout,
          stderr,
          errorMessage,
          fileChanges,
          observedPaths,
        }),
      };
    } catch (error) {
      const observedPaths = await workspaceMutationTracker?.stop();
      const afterSnapshot = beforeSnapshot
        ? await captureWorkspaceFileSnapshot(context.workspaceRoot)
        : null;
      const fileChanges = beforeSnapshot && afterSnapshot
        ? buildWorkspaceFileChanges({
            beforeSnapshot,
            afterSnapshot,
          })
        : [];
      const stdout =
        typeof error === "object" && error !== null && "stdout" in error
          ? String(error.stdout ?? "")
          : "";
      const stderr =
        typeof error === "object" && error !== null && "stderr" in error
          ? String(error.stderr ?? "")
          : "";
      const message = error instanceof Error ? error.message : "Command failed.";
      const output = formatShellToolContent({
        permissionLines,
        command: args.command,
        errorMessage: message,
        stdout,
        stderr,
      });

      return {
        ok: false,
        content: output.content,
        diagnostics: output.diagnostics.length > 0 ? output.diagnostics : undefined,
        changeLedgerEntry: createShellToolChangeLedgerEntry({
          command: args.command,
          ok: false,
          stdout,
          stderr,
          errorMessage: message,
          fileChanges,
          observedPaths,
        }),
      };
    }
  },
};

function appendShellNoEffectFailureContent(
  content: string,
  diagnostic: ShellWriteIntentWithoutEffectDiagnostic,
): string {
  return [
    content,
    "",
    "ERROR:",
    diagnostic.message,
    "The command completed, but AutoCode observed no repository content changes.",
    "Use replace_range, write_file, or apply_patch for the required file edits, then verify a non-empty diff.",
  ].join("\n");
}

function appendShellTruncatedReadOnlyFailureContent(content: string): string {
  return [
    content,
    "",
    "ERROR:",
    "Shell command returned oversized read-only output.",
    "Use read_file with startLine/endLine or grep with a narrower pattern instead of dumping large files through shell.",
  ].join("\n");
}

export function shouldFailShellOutputTruncatedReadOnlyCommand(params: {
  command: string;
  riskClass: string;
  diagnostics: readonly Record<string, unknown>[];
}): boolean {
  if (params.riskClass !== "read-only") {
    return false;
  }

  if (!params.diagnostics.some((diagnostic) => diagnostic.kind === "tool_output_truncated")) {
    return false;
  }

  return /\b(get-content|cat|type|select-string|findstr)\b/i.test(params.command);
}

function formatShellToolContent(params: {
  permissionLines: string;
  command: string;
  stdout: string;
  stderr: string;
  errorMessage?: string;
}): {
  content: string;
  diagnostics: readonly Record<string, unknown>[];
} {
  const stdout = maybeTruncateToolOutput({
    toolName: "shell",
    outputName: "stdout",
    content: params.stdout || "(empty)",
    charLimit: SHELL_STDOUT_CHAR_LIMIT,
    lineLimit: SHELL_STDOUT_LINE_LIMIT,
    command: params.command,
    guidance:
      "Use a command that prints a smaller summary, filters with a precise pattern, or writes only concise verification output; this was a partial result, not a missing tool result.",
    strategy: "head-tail",
  });
  const stderr = maybeTruncateToolOutput({
    toolName: "shell",
    outputName: "stderr",
    content: params.stderr || "(empty)",
    charLimit: SHELL_STDERR_CHAR_LIMIT,
    lineLimit: SHELL_STDERR_LINE_LIMIT,
    command: params.command,
    guidance:
      "Use a command that emits less stderr or filter the failing lines before retrying; this was a partial result, not a missing tool result.",
    strategy: "head-tail",
  });
  const diagnostics = [stdout.diagnostic, stderr.diagnostic]
    .filter((diagnostic): diagnostic is NonNullable<typeof diagnostic> => !!diagnostic);
  const lines = [
    params.permissionLines,
    "",
    "COMMAND:",
    params.command,
    "",
  ];

  if (params.errorMessage) {
    lines.push("ERROR:", params.errorMessage, "");
  }

  lines.push("STDOUT:", stdout.content, "", "STDERR:", stderr.content);
  return {
    content: lines.join("\n"),
    diagnostics,
  };
}

type ShellWriteIntentWithoutEffectDiagnostic = {
  kind: "shell_write_intent_without_effect";
  message: string;
  command_excerpt: string;
  write_intent_signals: string[];
  observed_paths: string[];
  invariant: string;
};

export function createShellWriteIntentWithoutEffectDiagnostics(params: {
  command: string;
  fileChanges: readonly unknown[];
  observedPaths: readonly string[];
}): readonly ShellWriteIntentWithoutEffectDiagnostic[] | undefined {
  if (params.fileChanges.length > 0) {
    return undefined;
  }

  const writeIntentSignals = collectShellWriteIntentSignals(params.command);
  if (writeIntentSignals.length === 0) {
    return undefined;
  }

  return [
    {
      kind: "shell_write_intent_without_effect",
      message:
        "Shell command looked like it intended to modify workspace files, but no content changes were observed.",
      command_excerpt: compactShellCommandExcerpt(params.command),
      write_intent_signals: writeIntentSignals,
      observed_paths: collectUniqueWorkspacePaths(params.observedPaths).slice(0, 12),
      invariant:
        "If the task requires edits, use repository edit tools or smaller auditable commands and verify a non-empty repository diff before finishing.",
    },
  ];
}

function collectShellWriteIntentSignals(command: string): string[] {
  const signals: string[] = [];
  for (const entry of SHELL_WRITE_INTENT_SIGNAL_PATTERNS) {
    if (entry.pattern.test(command)) {
      if (
        entry.signal === "generic_write_method" &&
        SHELL_READ_ONLY_STREAM_WRITE_PATTERNS.some((pattern) => pattern.test(command))
      ) {
        continue;
      }
      signals.push(entry.signal);
    }
  }
  return signals;
}

function compactShellCommandExcerpt(command: string): string {
  const compact = command.replace(/\s+/g, " ").trim();
  return compact.length > 360 ? `${compact.slice(0, 357).trimEnd()}...` : compact;
}

async function createWorkspaceMutationTracker(workspaceRoot: string): Promise<{
  stop(): Promise<readonly string[]>;
}> {
  const observedPaths = new Set<string>();
  let previousMetadata = await captureWorkspaceMetadataSnapshot(workspaceRoot);
  let disposed = false;
  let polling = false;
  let pollTimer: NodeJS.Timeout | null = null;
  const watcher = watch(
    workspaceRoot,
    { recursive: true },
    (_eventType, filename) => {
      if (typeof filename !== "string" || filename.trim().length === 0) {
        return;
      }

      const normalizedPath = normalizeWatchedPath(workspaceRoot, filename);
      if (!normalizedPath) {
        return;
      }

      observedPaths.add(normalizedPath);
    },
  );

  const poll = async (): Promise<void> => {
    if (disposed || polling) {
      return;
    }

    polling = true;
    try {
      const nextMetadata = await captureWorkspaceMetadataSnapshot(workspaceRoot);
      recordMetadataSnapshotDiff(previousMetadata, nextMetadata, observedPaths);
      previousMetadata = nextMetadata;
    } finally {
      polling = false;
    }
  };

  pollTimer = setInterval(() => {
    void poll();
  }, 50);
  pollTimer.unref();

  return {
    async stop(): Promise<readonly string[]> {
      disposed = true;
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      await poll();
      watcher.close();
      const finalMetadata = await captureWorkspaceMetadataSnapshot(workspaceRoot);
      recordMetadataSnapshotDiff(previousMetadata, finalMetadata, observedPaths);
      return collectUniqueWorkspacePaths([...observedPaths]);
    },
  };
}

async function captureWorkspaceMetadataSnapshot(
  workspaceRoot: string,
): Promise<Map<string, WorkspaceFileMetadata>> {
  const snapshot = new Map<string, WorkspaceFileMetadata>();
  await captureWorkspaceMetadataSnapshotDirectory({
    workspaceRoot,
    directory: workspaceRoot,
    snapshot,
  });
  return snapshot;
}

async function captureWorkspaceMetadataSnapshotDirectory(params: {
  workspaceRoot: string;
  directory: string;
  snapshot: Map<string, WorkspaceFileMetadata>;
}): Promise<void> {
  let entries;
  try {
    entries = (await readdir(params.directory, { withFileTypes: true })).sort(
      (left, right) => left.name.localeCompare(right.name),
    );
  } catch (error) {
    if (isTransientSnapshotPathError(error)) {
      return;
    }
    throw error;
  }

  for (const entry of entries) {
    const absolutePath = resolve(params.directory, entry.name);
    const relativePath = normalizeWatchedPath(params.workspaceRoot, absolutePath);

    if (!relativePath) {
      continue;
    }

    if (entry.isDirectory()) {
      if (shouldIgnoreShellLedgerDirectory(entry.name, relativePath)) {
        continue;
      }

      await captureWorkspaceMetadataSnapshotDirectory({
        workspaceRoot: params.workspaceRoot,
        directory: absolutePath,
        snapshot: params.snapshot,
      });
      continue;
    }

    if (!entry.isFile()) {
      continue;
    }

    let fileStat;
    try {
      fileStat = await stat(absolutePath);
    } catch (error) {
      if (isTransientSnapshotPathError(error)) {
        continue;
      }
      throw error;
    }
    params.snapshot.set(relativePath, {
      size: fileStat.size,
      mtimeMs: fileStat.mtimeMs,
    });
  }
}

function recordMetadataSnapshotDiff(
  previous: ReadonlyMap<string, WorkspaceFileMetadata>,
  next: ReadonlyMap<string, WorkspaceFileMetadata>,
  observedPaths: Set<string>,
): void {
  const paths = new Set<string>([...previous.keys(), ...next.keys()]);
  for (const path of paths) {
    const before = previous.get(path);
    const after = next.get(path);
    if (!before || !after) {
      observedPaths.add(path);
      continue;
    }

    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) {
      observedPaths.add(path);
    }
  }
}

type WorkspaceFileMetadata = {
  size: number;
  mtimeMs: number;
};

function isTransientSnapshotPathError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

function normalizeWatchedPath(
  workspaceRoot: string,
  filename: string,
): string | null {
  const absolutePath = resolveWatchedPath(workspaceRoot, filename);
  const relativePath = relative(workspaceRoot, absolutePath).replace(/\\/g, "/").trim();
  if (relativePath.length === 0 || relativePath.startsWith("..")) {
    return null;
  }

  if (
    relativePath === ".auto-code" ||
    relativePath === "node_modules" ||
    relativePath === ".git"
  ) {
    return null;
  }

  return relativePath;
}

function resolveWatchedPath(workspaceRoot: string, filename: string): string {
  return isAbsolute(filename) ? filename : resolve(workspaceRoot, filename);
}

function shouldIgnoreShellLedgerDirectory(
  directoryName: string,
  relativePath: string,
): boolean {
  if (SHELL_TRACKER_IGNORED_DIRECTORY_NAMES.has(directoryName)) {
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
  const uniquePaths = [...new Set(paths.map((path) => path.replace(/\\/g, "/").trim()))]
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
