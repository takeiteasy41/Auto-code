import {
  createContextCompactionStrategy,
  type ContextCompactionStrategy,
} from "./contextCompactionStrategy.js";
import type { ContextCompactionConfig } from "./contextCompactionConfig.js";
import type {
  CompactTaskContextSnapshotRequest,
  TaskContextPromptSnapshot,
} from "./taskContextSnapshot.js";

export type CreateBasicContextCompactorRequest = {
  config?: ContextCompactionConfig;
  strategy?: ContextCompactionStrategy;
};

export interface ContextCompactor {
  compactTaskContext(
    params: CompactTaskContextSnapshotRequest,
  ): TaskContextPromptSnapshot;
}

export function compactTaskContextSnapshot(
  params: CompactTaskContextSnapshotRequest,
): TaskContextPromptSnapshot {
  return createContextCompactionStrategy().compactTaskContext(params);
}

export class BasicContextCompactor implements ContextCompactor {
  private readonly config: ContextCompactionConfig;
  private readonly strategy: ContextCompactionStrategy;

  constructor(params: CreateBasicContextCompactorRequest = {}) {
    this.config = params.config ?? {};
    this.strategy =
      params.strategy ??
      createContextCompactionStrategy({ mode: this.config.mode });
  }

  compactTaskContext(
    params: CompactTaskContextSnapshotRequest,
  ): TaskContextPromptSnapshot {
    return this.strategy.compactTaskContext({
      snapshot: params.snapshot,
      budget: params.budget ?? this.config.promptBudget,
    });
  }
}

export function createBasicContextCompactor(
  params: CreateBasicContextCompactorRequest = {},
): ContextCompactor {
  return new BasicContextCompactor(params);
}
