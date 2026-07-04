import { basename, resolve } from "node:path";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import {
  createSessionStoragePath,
  getSessionStorageDir,
} from "./sessionStorageLayout.js";
import type {
  TaskRunStatus,
  TaskRunStatusRecord,
} from "./taskRunStateMachine.js";
import type { TaskContextSurfaceSummary } from "../context/taskContextSnapshot.js";
import type {
  AgentArtifact,
  TaskRunFailureTelemetry,
  GraphRuntimeExecutionArtifact,
  RunVerdict,
  TaskPlan,
  TaskRunRuntimeConfig,
  TaskRunStepCounts,
  TaskRunStructuredOutput,
  VerificationPlan,
} from "./taskRunOutput.js";
import type { GraphRuntimePlan } from "./graphRuntimeTypes.js";
import type { ChangeLedgerEntry, PersistedChangeLedger } from "./changeLedger.js";
import type { ToolName } from "../tools/base.js";

export type SessionToolCall = {
  toolName: ToolName;
  args: Record<string, unknown>;
};

export type SessionEvent = {
  timestamp: string;
  role: "user" | "assistant" | "tool" | "system";
  content: string;
  toolResultOk?: boolean;
  diagnostics?: readonly Record<string, unknown>[];
  changeLedgerEntry?: ChangeLedgerEntry;
  toolCall?: SessionToolCall;
};

export type PersistedTaskRunSession = {
  task?: string;
  status: TaskRunStatus;
  history: readonly TaskRunStatusRecord[];
  runtimeConfig?: TaskRunRuntimeConfig | null;
  finalSummary?: string;
  errorMessage?: string;
  plan?: TaskPlan | null;
  artifacts?: readonly AgentArtifact[];
  verificationPlan?: VerificationPlan | null;
  finalVerdict?: RunVerdict | null;
  stepCounts?: TaskRunStepCounts | null;
  failureTelemetry?: TaskRunFailureTelemetry | null;
  toolObservability?: TaskRunStructuredOutput["toolObservability"];
  graph?: GraphRuntimePlan | null;
  graphExecution?: GraphRuntimeExecutionArtifact | null;
  contextSummary?: TaskContextSurfaceSummary | null;
  contextPrompt?: string | null;
  changeLedger?: PersistedChangeLedger | null;
};

export type PersistedSessionSnapshot = {
  savedAt: string;
  taskRun?: PersistedTaskRunSession;
  events: SessionEvent[];
};

export type SessionPersistenceRequest = {
  workspaceRoot: string;
  task?: string;
  events: SessionEvent[];
  taskRunStatus?: TaskRunStatus;
  taskRunStatusHistory?: readonly TaskRunStatusRecord[];
  taskRunRuntimeConfig?: TaskRunRuntimeConfig | null;
  taskRunErrorMessage?: string;
  taskRunFinalSummary?: string;
  taskRunStructuredOutput?: TaskRunStructuredOutput | null;
  taskContextSummary?: TaskContextSurfaceSummary | null;
  taskContextPrompt?: string | null;
  taskRunChangeLedger?: PersistedChangeLedger | null;
};

export type SessionPersistenceResult = {
  sessionPath: string;
  snapshot: PersistedSessionSnapshot;
};

export type PersistedSessionCatalogEntry = {
  sessionId: string;
  sessionPath: string;
  savedAt: string;
  task: string;
  status: TaskRunStatus | "unknown";
};

export async function persistSession(
  params: SessionPersistenceRequest,
): Promise<SessionPersistenceResult> {
  const dir = getSessionStorageDir(params.workspaceRoot);
  await mkdir(dir, { recursive: true });

  const path = createSessionStoragePath(params.workspaceRoot);
  const snapshot = createPersistedSessionSnapshot(params);

  await writeFile(
    path,
    JSON.stringify(snapshot, null, 2),
    "utf8",
  );

  return {
    sessionPath: path,
    snapshot,
  };
}

export async function listPersistedSessions(
  workspaceRoot: string,
): Promise<readonly PersistedSessionCatalogEntry[]> {
  const dir = getSessionStorageDir(workspaceRoot);
  let fileNames: string[];
  try {
    fileNames = (await readdir(dir))
      .filter((entry) => entry.endsWith(".json"))
      .sort()
      .reverse();
  } catch (error) {
    if (isMissingPathError(error)) {
      return [];
    }

    throw error;
  }

  const entries: PersistedSessionCatalogEntry[] = [];
  for (const fileName of fileNames) {
    const sessionPath = resolve(dir, fileName);
    const snapshot = await loadPersistedSession(sessionPath);
    if (!snapshot) {
      continue;
    }

    entries.push({
      sessionId: basename(fileName, ".json"),
      sessionPath,
      savedAt: snapshot.savedAt,
      task: snapshot.taskRun?.task ?? findLatestUserTask(snapshot) ?? "(unknown)",
      status: snapshot.taskRun?.status ?? "unknown",
    });
  }

  return entries;
}

export async function loadPersistedSession(
  sessionPath: string,
): Promise<PersistedSessionSnapshot | null> {
  let raw: string;
  try {
    raw = await readFile(resolve(sessionPath), "utf8");
  } catch (error) {
    if (isMissingPathError(error)) {
      return null;
    }

    throw error;
  }

  try {
    return JSON.parse(raw) as PersistedSessionSnapshot;
  } catch {
    return null;
  }
}

export async function updatePersistedSessionChangeLedger(
  sessionPath: string,
  changeLedger: PersistedChangeLedger,
): Promise<PersistedSessionSnapshot | null> {
  const snapshot = await loadPersistedSession(sessionPath);
  if (!snapshot?.taskRun) {
    return snapshot;
  }

  const nextSnapshot: PersistedSessionSnapshot = {
    ...snapshot,
    taskRun: {
      ...snapshot.taskRun,
      changeLedger,
    },
  };

  await writeFile(
    resolve(sessionPath),
    JSON.stringify(nextSnapshot, null, 2),
    "utf8",
  );

  return nextSnapshot;
}

export async function loadLatestPersistedSession(
  workspaceRoot: string,
): Promise<{ entry: PersistedSessionCatalogEntry; snapshot: PersistedSessionSnapshot } | null> {
  const entries = await listPersistedSessions(workspaceRoot);
  const latest = entries[0];
  if (!latest) {
    return null;
  }

  const snapshot = await loadPersistedSession(latest.sessionPath);
  if (!snapshot) {
    return null;
  }

  return {
    entry: latest,
    snapshot,
  };
}

export async function loadPersistedSessionBySelector(
  workspaceRoot: string,
  selector: string,
): Promise<{ entry: PersistedSessionCatalogEntry; snapshot: PersistedSessionSnapshot } | null> {
  const normalizedSelector = selector.trim();
  if (!normalizedSelector || normalizedSelector === "latest") {
    return loadLatestPersistedSession(workspaceRoot);
  }

  const entries = await listPersistedSessions(workspaceRoot);
  let entry: PersistedSessionCatalogEntry | undefined;

  if (/^\d+$/.test(normalizedSelector)) {
    const index = Number(normalizedSelector);
    if (Number.isSafeInteger(index) && index >= 1) {
      entry = entries[index - 1];
    }
  } else if (/[\\/]/.test(normalizedSelector) || normalizedSelector.endsWith(".json")) {
    const resolvedPath = resolve(workspaceRoot, normalizedSelector);
    entry = entries.find((candidate) => resolve(candidate.sessionPath) === resolvedPath) ?? {
      sessionId: basename(resolvedPath, ".json"),
      sessionPath: resolvedPath,
      savedAt: "",
      task: "(unknown)",
      status: "unknown",
    };
  } else {
    entry = entries.find((candidate) => candidate.sessionId === normalizedSelector);
  }

  if (!entry) {
    return null;
  }

  const snapshot = await loadPersistedSession(entry.sessionPath);
  if (!snapshot) {
    return null;
  }

  return {
    entry: {
      ...entry,
      savedAt: entry.savedAt || snapshot.savedAt,
      task: entry.task === "(unknown)"
        ? snapshot.taskRun?.task ?? findLatestUserTask(snapshot) ?? "(unknown)"
        : entry.task,
      status: entry.status === "unknown"
        ? snapshot.taskRun?.status ?? "unknown"
        : entry.status,
    },
    snapshot,
  };
}

function isMissingPathError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    error.code === "ENOENT"
  );
}

function findLatestUserTask(session: PersistedSessionSnapshot): string | null {
  const userEvent = [...session.events].reverse().find((event) => event.role === "user");
  return userEvent?.content?.trim() || null;
}

function createPersistedSessionSnapshot(
  params: SessionPersistenceRequest,
): PersistedSessionSnapshot {
  return {
    savedAt: new Date().toISOString(),
    taskRun:
      params.taskRunStatus === undefined
        ? undefined
        : {
            status: params.taskRunStatus,
            history: params.taskRunStatusHistory ?? [],
            task: params.task,
            runtimeConfig: params.taskRunRuntimeConfig ?? null,
            finalSummary: params.taskRunFinalSummary,
            errorMessage: params.taskRunErrorMessage,
            plan: params.taskRunStructuredOutput?.plan ?? null,
            artifacts: params.taskRunStructuredOutput?.artifacts ?? [],
            verificationPlan:
              params.taskRunStructuredOutput?.verificationPlan ?? null,
            finalVerdict: params.taskRunStructuredOutput?.finalVerdict ?? null,
            stepCounts: params.taskRunStructuredOutput?.stepCounts ?? null,
            failureTelemetry:
              params.taskRunStructuredOutput?.failureTelemetry ?? null,
            toolObservability:
              params.taskRunStructuredOutput?.toolObservability ?? null,
            graph: params.taskRunStructuredOutput?.graph ?? null,
            graphExecution:
              params.taskRunStructuredOutput?.graphExecution ?? null,
            contextSummary: params.taskContextSummary ?? null,
            contextPrompt: params.taskContextPrompt ?? null,
            changeLedger: params.taskRunChangeLedger ?? null,
          },
    events: params.events,
  };
}
