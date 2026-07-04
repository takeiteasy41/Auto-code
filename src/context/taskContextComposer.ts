import {
  compactTaskContextSnapshot,
  type ContextCompactor,
} from "./contextCompactor.js";
import { buildTaskContextPromptText } from "../repo/repositoryOverviewRendering.js";
import { buildTaskContextSurfaceSummary } from "./taskContextSurfaceSummary.js";
import type {
  TaskContextRequest,
  TaskContextSnapshotData,
  TaskContextSnapshot,
} from "./taskContextSnapshot.js";
import { loadTaskContextSnapshot } from "./taskContextSnapshotLoader.js";
import type { ContextCompactionMode } from "./contextCompactionConfig.js";

export type ComposeTaskContextFromSnapshotRequest = {
  snapshot: TaskContextSnapshotData;
  contextCompactor?: ContextCompactor;
  compactionMode?: ContextCompactionMode;
};

export function composeTaskContextFromSnapshot(
  params: ComposeTaskContextFromSnapshotRequest,
): TaskContextSnapshot {
  const promptSnapshot =
    params.contextCompactor?.compactTaskContext({
      snapshot: params.snapshot,
    }) ??
    compactTaskContextSnapshot({
      snapshot: params.snapshot,
    });

  return {
    ...params.snapshot,
    promptSnapshot,
    surfaceSummary: buildTaskContextSurfaceSummary({
      snapshot: params.snapshot,
      promptSnapshot,
      compactionMode: params.compactionMode ?? "default",
    }),
    prompt: buildTaskContextPromptText({
      snapshot: promptSnapshot,
    }),
  };
}

export async function composeTaskContextSnapshot(
  params: TaskContextRequest,
): Promise<TaskContextSnapshot> {
  const snapshot = await loadTaskContextSnapshot(params);
  return composeTaskContextFromSnapshot({ snapshot });
}
