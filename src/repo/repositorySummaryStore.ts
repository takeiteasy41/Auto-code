import type { RepoSummary } from "./types.js";
import {
  createRepositoryKnowledgeStore,
  type RepositoryKnowledgeStore,
} from "./repositoryKnowledgeStore.js";
import { buildRepoSummary } from "./repoSummaryBuilder.js";
import { createRepositorySummaryFingerprint } from "./repositorySummaryFingerprint.js";
import { InMemoryRepositoryKnowledgeStore } from "./inMemoryRepositoryKnowledgeStore.js";
import { scanWorkspaceFiles } from "./workspaceScanner.js";
import type {
  CreateRepositorySummaryStoreRequest,
  GetRepositorySummaryRequest,
} from "./repositorySummaryTypes.js";

export interface RepositorySummaryStore {
  getSummary(params?: GetRepositorySummaryRequest): Promise<RepoSummary>;
}

export class CachedRepositorySummaryStore implements RepositorySummaryStore {
  private summaryCache: RepoSummary | null = null;
  private readonly workspaceRoot: string;
  private readonly knowledgeStore: RepositoryKnowledgeStore;
  private readonly reuseHotSummaryCache: boolean;

  constructor(params: CreateRepositorySummaryStoreRequest) {
    this.workspaceRoot = params.workspaceRoot;
    this.knowledgeStore =
      params.knowledgeStore ?? createRepositoryKnowledgeStore(params);
    this.reuseHotSummaryCache =
      this.knowledgeStore instanceof InMemoryRepositoryKnowledgeStore;
  }

  async getSummary(
    params: GetRepositorySummaryRequest = {},
  ): Promise<RepoSummary> {
    // Smoke harnesses use an in-memory knowledge store and often issue many
    // back-to-back read-only queries against an unchanged workspace.
    if (!params.forceRefresh && this.summaryCache && this.reuseHotSummaryCache) {
      return this.summaryCache;
    }

    if (!params.forceRefresh) {
      const currentFingerprint = await loadWorkspaceSummaryFingerprint(
        this.workspaceRoot,
      );

      if (
        this.summaryCache &&
        createRepositorySummaryFingerprint(this.summaryCache.files) ===
          currentFingerprint
      ) {
        return this.summaryCache;
      }

      const persistedSnapshot = await this.knowledgeStore.readSummarySnapshot();
      if (
        persistedSnapshot &&
        persistedSnapshot.summaryFingerprint === currentFingerprint
      ) {
        this.summaryCache = persistedSnapshot.summary;
        return this.summaryCache;
      }
    }

    this.summaryCache = await buildRepoSummary({ workspaceRoot: this.workspaceRoot });
    await this.knowledgeStore.writeSummarySnapshot({
      summary: this.summaryCache,
    });

    return this.summaryCache;
  }
}

export function createRepositorySummaryStore(
  params: CreateRepositorySummaryStoreRequest,
): RepositorySummaryStore {
  return new CachedRepositorySummaryStore(params);
}

async function loadWorkspaceSummaryFingerprint(
  workspaceRoot: string,
): Promise<string> {
  const currentFiles = await scanWorkspaceFiles({ workspaceRoot });
  return createRepositorySummaryFingerprint(currentFiles);
}
