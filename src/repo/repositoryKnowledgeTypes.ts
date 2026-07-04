import type { RepoSummary } from "./types.js";

export type RepositoryContextMemorySource =
  | "generated-summary"
  | "curated-file"
  | "auto-curated-file";

export type RepositoryKnowledgeSnapshot = {
  savedAt: string;
  semanticSchemaVersion: number;
  summaryFingerprint: string;
  contextMemory?: string;
  contextMemorySource?: RepositoryContextMemorySource;
  summary: RepoSummary;
};

export type CreateRepositoryKnowledgeStoreRequest = {
  workspaceRoot: string;
};

export type PersistRepositoryKnowledgeRequest = {
  summary: RepoSummary;
};
