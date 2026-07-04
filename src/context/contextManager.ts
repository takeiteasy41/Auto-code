import type { RepositoryContextReader } from "../repo/repositoryContextReader.js";
import {
  resolveContextCompactionConfig,
  type ContextCompactionConfig,
} from "./contextCompactionConfig.js";
import {
  createBasicContextCompactor,
  type ContextCompactor,
} from "./contextCompactor.js";
import { composeTaskContextFromSnapshot } from "./taskContextComposer.js";
import type {
  BuildTaskContextRequest,
  TaskContextSnapshot,
} from "./taskContextSnapshot.js";
import { loadTaskContextSnapshot } from "./taskContextSnapshotLoader.js";

export type CreateBasicContextManagerRequest = {
  repositoryContext: RepositoryContextReader;
  retrievalLimit?: number;
  contextCompaction?: ContextCompactionConfig;
  contextCompactor?: ContextCompactor;
};

export interface ContextManager {
  buildTaskContext(
    params: BuildTaskContextRequest,
  ): Promise<TaskContextSnapshot>;
}

export class BasicContextManager implements ContextManager {
  private readonly compactionMode: ReturnType<typeof resolveContextCompactionConfig>["mode"];
  private readonly retrievalLimit: number;
  private readonly contextCompactor: ContextCompactor;
  private readonly repositoryContext: RepositoryContextReader;

  constructor(params: CreateBasicContextManagerRequest) {
    const resolvedContextCompaction = resolveContextCompactionConfig(
      params.contextCompaction,
    );

    this.repositoryContext = params.repositoryContext;
    this.compactionMode = resolvedContextCompaction.mode;
    this.retrievalLimit =
      params.retrievalLimit ?? resolvedContextCompaction.retrievalLimit;
    this.contextCompactor =
      params.contextCompactor ??
      createBasicContextCompactor({
        config: {
          ...params.contextCompaction,
          mode: resolvedContextCompaction.mode,
          promptBudget: resolvedContextCompaction.promptBudget,
        },
      });
  }

  async buildTaskContext(
    params: BuildTaskContextRequest,
  ): Promise<TaskContextSnapshot> {
    const snapshot = await loadTaskContextSnapshot({
      repositoryContext: this.repositoryContext,
      task: params.task,
      focusPath: params.focusPath,
      disableFocusProjectBias: params.disableFocusProjectBias,
      disableDependencySymbolContext:
        params.disableDependencySymbolContext,
      retrievalLimit: this.retrievalLimit,
      forceRefresh: params.forceRefresh,
      priorityPaths: params.priorityPaths,
    });

    return composeTaskContextFromSnapshot({
      snapshot,
      contextCompactor: this.contextCompactor,
      compactionMode: this.compactionMode,
    });
  }
}

export function createBasicContextManager(
  params: CreateBasicContextManagerRequest,
): ContextManager {
  return new BasicContextManager(params);
}
