import type { RepositoryKnowledgeStore } from "./repositoryKnowledgeStore.js";
import { createRepositoryKnowledgeSnapshot } from "./repositoryKnowledgeSnapshot.js";
import type {
  PersistRepositoryKnowledgeRequest,
  RepositoryKnowledgeSnapshot,
} from "./repositoryKnowledgeTypes.js";

export class InMemoryRepositoryKnowledgeStore implements RepositoryKnowledgeStore {
  private snapshot: RepositoryKnowledgeSnapshot | null = null;

  async readSummarySnapshot(): Promise<RepositoryKnowledgeSnapshot | null> {
    return this.snapshot;
  }

  async writeSummarySnapshot(
    params: PersistRepositoryKnowledgeRequest,
  ): Promise<RepositoryKnowledgeSnapshot> {
    const snapshot = createRepositoryKnowledgeSnapshot({
      summary: params.summary,
    });
    this.snapshot = snapshot;
    return snapshot;
  }
}
