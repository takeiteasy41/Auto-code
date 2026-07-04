import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  ImplementationOutcome,
  RunVerdict,
  TaskRunStructuredOutput,
  VerificationPlan,
  VerificationOutcome,
} from "./taskRunOutput.js";
import { extractWorkspacePathCandidatesFromText } from "./taskRunOutput.js";

export type RunMemoryTaskRecord = {
  task: string;
  sessionPath: string;
  summary: string;
  changedFiles: readonly string[];
};

export type RunMemoryFailureRecord = {
  task: string;
  sessionPath: string;
  summary: string;
  status: "blocked" | "failed";
};

export type RunMemoryTaskHistoryRecord = {
  savedAt: string;
  task: string;
  sessionPath: string;
  status: "completed" | "blocked" | "failed";
  summary: string;
  targetFiles: readonly string[];
  changedFiles: readonly string[];
  verifiedFiles: readonly string[];
  verificationCommands: readonly string[];
};

export type RunMemory = {
  savedAt: string;
  lastSucceededTask: RunMemoryTaskRecord | null;
  lastFailure: RunMemoryFailureRecord | null;
  recentModifiedFiles: readonly string[];
  recentVerificationCommands: readonly string[];
  recentTaskHistory: readonly RunMemoryTaskHistoryRecord[];
};

const RUN_MEMORY_FILENAME = "run-memory.json";
const RUN_MEMORY_LIST_LIMIT = 8;

export async function loadRunMemory(
  workspaceRoot: string,
): Promise<RunMemory | null> {
  const path = getRunMemoryPath(workspaceRoot);

  try {
    const raw = await readFile(path, "utf8");
    return normalizeRunMemory(JSON.parse(raw));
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

export async function persistRunMemory(params: {
  workspaceRoot: string;
  task: string;
  sessionPath: string;
  finalSummary: string;
  status: "completed" | "blocked" | "failed";
  structuredOutput?: TaskRunStructuredOutput | null;
}): Promise<RunMemory> {
  const current = (await loadRunMemory(params.workspaceRoot)) ?? createEmptyRunMemory();
  const next = buildUpdatedRunMemory({
    current,
    task: params.task,
    sessionPath: params.sessionPath,
    finalSummary: params.finalSummary,
    status: params.status,
    structuredOutput: params.structuredOutput ?? null,
  });

  const dir = getRunMemoryDir(params.workspaceRoot);
  await mkdir(dir, { recursive: true });
  await writeFile(
    getRunMemoryPath(params.workspaceRoot),
    JSON.stringify(next, null, 2),
    "utf8",
  );

  return next;
}

export function getRunMemoryDir(workspaceRoot: string): string {
  return join(workspaceRoot, ".auto-code");
}

export function getRunMemoryPath(workspaceRoot: string): string {
  return join(getRunMemoryDir(workspaceRoot), RUN_MEMORY_FILENAME);
}

function createEmptyRunMemory(): RunMemory {
  return {
    savedAt: new Date().toISOString(),
    lastSucceededTask: null,
    lastFailure: null,
    recentModifiedFiles: [],
    recentVerificationCommands: [],
    recentTaskHistory: [],
  };
}

function buildUpdatedRunMemory(params: {
  current: RunMemory;
  task: string;
  sessionPath: string;
  finalSummary: string;
  status: "completed" | "blocked" | "failed";
  structuredOutput: TaskRunStructuredOutput | null;
}): RunMemory {
  const finalVerdict = params.structuredOutput?.finalVerdict;
  const changedFiles = collectChangedFiles(params.structuredOutput, finalVerdict);
  const verificationCommands = collectVerificationCommands(
    params.structuredOutput?.verificationPlan ?? null,
  );

  return {
    savedAt: new Date().toISOString(),
    lastSucceededTask:
      params.status === "completed"
        ? {
            task: params.task,
            sessionPath: params.sessionPath,
            summary: params.finalSummary,
            changedFiles,
          }
        : params.current.lastSucceededTask,
    lastFailure:
      params.status === "blocked" || params.status === "failed"
        ? {
            task: params.task,
            sessionPath: params.sessionPath,
            summary: finalVerdict?.summary ?? params.finalSummary,
            status: params.status,
          }
        : params.current.lastFailure,
    recentModifiedFiles: mergeLimitedValues(
      changedFiles,
      params.current.recentModifiedFiles,
    ),
    recentVerificationCommands: mergeLimitedValues(
      verificationCommands,
      params.current.recentVerificationCommands,
    ),
    recentTaskHistory: mergeRecentTaskHistory(
      buildRunMemoryTaskHistoryRecord({
        savedAt: new Date().toISOString(),
        task: params.task,
        sessionPath: params.sessionPath,
        finalSummary: finalVerdict?.summary ?? params.finalSummary,
        status: params.status,
        structuredOutput: params.structuredOutput,
        changedFiles,
        verificationCommands,
      }),
      params.current.recentTaskHistory,
    ),
  };
}

function collectChangedFiles(
  structuredOutput: TaskRunStructuredOutput | null | undefined,
  finalVerdict: RunVerdict | null | undefined,
): readonly string[] {
  if (finalVerdict?.changedFiles?.length) {
    return finalVerdict.changedFiles;
  }

  const implementationArtifact = structuredOutput?.artifacts.find(
    (artifact) => artifact.type === "implementation-result",
  );
  if (!implementationArtifact || implementationArtifact.type !== "implementation-result") {
    return [];
  }

  return (implementationArtifact.data as ImplementationOutcome).changedFiles;
}

function collectVerificationCommands(
  verificationPlan: VerificationPlan | null,
): readonly string[] {
  if (!verificationPlan) {
    return [];
  }

  return mergeLimitedValues(
    verificationPlan.selectedCommand ? [verificationPlan.selectedCommand.command] : [],
    verificationPlan.commands.map((command) => command.command),
  );
}

function collectVerifiedFiles(
  structuredOutput: TaskRunStructuredOutput | null,
): readonly string[] {
  const verificationArtifact = structuredOutput?.artifacts.find(
    (artifact) => artifact.type === "verification-result",
  );
  if (verificationArtifact?.type === "verification-result") {
    return (verificationArtifact.data as VerificationOutcome).verifiedFiles;
  }

  return structuredOutput?.verificationPlan?.targetFiles ?? [];
}

function collectTargetFiles(
  task: string,
  structuredOutput: TaskRunStructuredOutput | null,
): readonly string[] {
  const plannedTargetFiles = structuredOutput?.plan?.targetFiles ?? [];
  if (plannedTargetFiles.length > 0) {
    return plannedTargetFiles;
  }

  return extractWorkspacePathCandidatesFromText(task);
}

function buildRunMemoryTaskHistoryRecord(params: {
  savedAt: string;
  task: string;
  sessionPath: string;
  finalSummary: string;
  status: "completed" | "blocked" | "failed";
  structuredOutput: TaskRunStructuredOutput | null;
  changedFiles: readonly string[];
  verificationCommands: readonly string[];
}): RunMemoryTaskHistoryRecord {
  return {
    savedAt: params.savedAt,
    task: params.task,
    sessionPath: params.sessionPath,
    status: params.status,
    summary: params.finalSummary,
    targetFiles: collectTargetFiles(params.task, params.structuredOutput),
    changedFiles: params.changedFiles,
    verifiedFiles: collectVerifiedFiles(params.structuredOutput),
    verificationCommands: params.verificationCommands,
  };
}

function mergeRecentTaskHistory(
  latest: RunMemoryTaskHistoryRecord,
  existing: readonly RunMemoryTaskHistoryRecord[],
): readonly RunMemoryTaskHistoryRecord[] {
  const merged = [latest];

  for (const entry of existing) {
    if (entry.sessionPath === latest.sessionPath) {
      continue;
    }

    merged.push(entry);
    if (merged.length >= RUN_MEMORY_LIST_LIMIT) {
      break;
    }
  }

  return merged;
}

function mergeLimitedValues(
  preferred: readonly string[],
  existing: readonly string[],
): readonly string[] {
  return [...new Set([...preferred, ...existing].filter((value) => value.trim().length > 0))]
    .slice(0, RUN_MEMORY_LIST_LIMIT);
}

function normalizeRunMemory(value: unknown): RunMemory | null {
  if (!value || typeof value !== "object") {
    return null;
  }

  const candidate = value as Partial<RunMemory>;
  return {
    savedAt:
      typeof candidate.savedAt === "string"
        ? candidate.savedAt
        : new Date().toISOString(),
    lastSucceededTask: normalizeRunMemoryTaskRecord(candidate.lastSucceededTask),
    lastFailure: normalizeRunMemoryFailureRecord(candidate.lastFailure),
    recentModifiedFiles: normalizeStringList(candidate.recentModifiedFiles),
    recentVerificationCommands: normalizeStringList(
      candidate.recentVerificationCommands,
    ),
    recentTaskHistory: normalizeRunMemoryTaskHistory(candidate.recentTaskHistory),
  };
}

function normalizeRunMemoryTaskRecord(
  value: unknown,
): RunMemoryTaskRecord | null {
  if (!value || typeof value !== "object") {
    return null;
  }

  const candidate = value as Partial<RunMemoryTaskRecord>;
  if (
    typeof candidate.task !== "string" ||
    typeof candidate.sessionPath !== "string" ||
    typeof candidate.summary !== "string"
  ) {
    return null;
  }

  return {
    task: candidate.task,
    sessionPath: candidate.sessionPath,
    summary: candidate.summary,
    changedFiles: normalizeStringList(candidate.changedFiles),
  };
}

function normalizeRunMemoryFailureRecord(
  value: unknown,
): RunMemoryFailureRecord | null {
  if (!value || typeof value !== "object") {
    return null;
  }

  const candidate = value as Partial<RunMemoryFailureRecord>;
  if (
    typeof candidate.task !== "string" ||
    typeof candidate.sessionPath !== "string" ||
    typeof candidate.summary !== "string" ||
    (candidate.status !== "blocked" && candidate.status !== "failed")
  ) {
    return null;
  }

  return {
    task: candidate.task,
    sessionPath: candidate.sessionPath,
    summary: candidate.summary,
    status: candidate.status,
  };
}

function normalizeRunMemoryTaskHistory(
  value: unknown,
): readonly RunMemoryTaskHistoryRecord[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((entry) => normalizeRunMemoryTaskHistoryRecord(entry))
    .filter((entry): entry is RunMemoryTaskHistoryRecord => entry !== null)
    .slice(0, RUN_MEMORY_LIST_LIMIT);
}

function normalizeRunMemoryTaskHistoryRecord(
  value: unknown,
): RunMemoryTaskHistoryRecord | null {
  if (!value || typeof value !== "object") {
    return null;
  }

  const candidate = value as Partial<RunMemoryTaskHistoryRecord>;
  if (
    typeof candidate.savedAt !== "string" ||
    typeof candidate.task !== "string" ||
    typeof candidate.sessionPath !== "string" ||
    typeof candidate.summary !== "string" ||
    (candidate.status !== "completed" &&
      candidate.status !== "blocked" &&
      candidate.status !== "failed")
  ) {
    return null;
  }

  return {
    savedAt: candidate.savedAt,
    task: candidate.task,
    sessionPath: candidate.sessionPath,
    status: candidate.status,
    summary: candidate.summary,
    targetFiles: normalizeStringList(candidate.targetFiles),
    changedFiles: normalizeStringList(candidate.changedFiles),
    verifiedFiles: normalizeStringList(candidate.verifiedFiles),
    verificationCommands: normalizeStringList(candidate.verificationCommands),
  };
}

function normalizeStringList(value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return [...new Set(value.filter((entry): entry is string =>
    typeof entry === "string" && entry.trim().length > 0
  ))];
}
