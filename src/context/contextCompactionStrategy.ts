import {
  resolveContextCompactionMode,
  type ContextCompactionMode,
} from "./contextCompactionConfig.js";
import { applyContextPromptBudget } from "./repositoryPromptSnapshotBudget.js";
import type { RetrievalMatch, RetrievalResult } from "../retrieval/types.js";
import type {
  CompactTaskContextSnapshotRequest,
  TaskContextSnapshotData,
  TaskContextPromptSnapshot,
} from "./taskContextSnapshot.js";

export interface ContextCompactionStrategy {
  compactTaskContext(
    params: CompactTaskContextSnapshotRequest,
  ): TaskContextPromptSnapshot;
}

export type CreateContextCompactionStrategyRequest = {
  mode?: ContextCompactionMode;
};

export class DefaultContextCompactionStrategy
  implements ContextCompactionStrategy
{
  compactTaskContext(
    params: CompactTaskContextSnapshotRequest,
  ): TaskContextPromptSnapshot {
    return applyContextPromptBudget({
      snapshot: params.snapshot,
      budget: params.budget,
    });
  }
}

export class FocusedContextCompactionStrategy
  implements ContextCompactionStrategy
{
  compactTaskContext(
    params: CompactTaskContextSnapshotRequest,
  ): TaskContextPromptSnapshot {
    const prioritizedSnapshot = {
      ...params.snapshot,
      retrieval: prioritizeFocusedRetrieval(params.snapshot),
    };
    const compacted = applyContextPromptBudget({
      snapshot: prioritizedSnapshot,
      budget: params.budget,
    });

    return {
      ...compacted,
      retrieval: prioritizeFocusedRetrieval(compacted),
    };
  }
}

export function createDefaultContextCompactionStrategy(): ContextCompactionStrategy {
  return new DefaultContextCompactionStrategy();
}

export function createFocusedContextCompactionStrategy(): ContextCompactionStrategy {
  return new FocusedContextCompactionStrategy();
}

export function createContextCompactionStrategy(
  params: CreateContextCompactionStrategyRequest = {},
): ContextCompactionStrategy {
  switch (resolveContextCompactionMode(params.mode)) {
    case "default":
      return createDefaultContextCompactionStrategy();
    case "focused":
      return createFocusedContextCompactionStrategy();
  }
}

function prioritizeFocusedRetrieval(
  snapshot: Pick<
    TaskContextSnapshotData,
    | "retrieval"
    | "priorityPaths"
    | "referencedFiles"
    | "focusNeighborhood"
    | "focusImpact"
  >,
): RetrievalResult {
  const prioritizedMatches: RetrievalMatch[] = [];
  const seenPaths = new Set<string>();
  const referencedFilePaths = new Set(
    snapshot.referencedFiles.map((file) => file.path),
  );
  const focusPaths = new Set<string>();

  if (snapshot.focusNeighborhood?.path) {
    focusPaths.add(snapshot.focusNeighborhood.path);
  }

  if (snapshot.focusImpact?.path) {
    focusPaths.add(snapshot.focusImpact.path);
  }

  const existingMatchesByPath = new Map(
    snapshot.retrieval.matches.map((match) => [match.path, match]),
  );

  for (const rawPath of snapshot.priorityPaths) {
    const path = rawPath.replace(/\\/g, "/");
    if (seenPaths.has(path)) {
      continue;
    }

    const existingMatch = existingMatchesByPath.get(path);
    const reasons = dedupeStrings([
      referencedFilePaths.has(path)
        ? "explicitly referenced in the task"
        : focusPaths.has(path)
          ? "selected focus path for this run"
          : "prioritized by focused compaction",
      ...(existingMatch?.reasons ?? []),
    ]);
    prioritizedMatches.push(
      existingMatch
        ? {
            ...existingMatch,
            reasons: [...reasons],
          }
        : {
            path,
            score: 0,
            reasons: [...reasons],
            neighbors: [...collectFocusedPriorityNeighbors(snapshot, path)],
          },
    );
    seenPaths.add(path);
  }

  for (const match of snapshot.retrieval.matches) {
    if (seenPaths.has(match.path)) {
      continue;
    }

    prioritizedMatches.push(match);
  }

  return {
    query: snapshot.retrieval.query,
    matches: prioritizedMatches,
  };
}

function collectFocusedPriorityNeighbors(
  snapshot: Pick<TaskContextSnapshotData, "focusNeighborhood">,
  path: string,
): readonly string[] {
  if (snapshot.focusNeighborhood?.path !== path) {
    return [];
  }

  return dedupeStrings([
    ...snapshot.focusNeighborhood.shared.map((neighbor) => neighbor.path),
    ...snapshot.focusNeighborhood.incoming.map((neighbor) => neighbor.path),
    ...snapshot.focusNeighborhood.outgoing.map((neighbor) => neighbor.path),
  ]);
}

function dedupeStrings(values: readonly string[]): readonly string[] {
  return [...new Set(values.filter((value) => value.trim().length > 0))];
}
