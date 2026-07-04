import type { RepositoryKnowledgeStore } from "./repositoryKnowledgeStore.js";

export type BuildRepoSummaryRequest = {
  workspaceRoot: string;
};

export type GetRepositorySummaryRequest = {
  forceRefresh?: boolean;
};

export type CreateRepositorySummaryStoreRequest = {
  workspaceRoot: string;
  knowledgeStore?: RepositoryKnowledgeStore;
};
