import { createRepositorySummaryFingerprint } from "./repositorySummaryFingerprint.js";
import { CURRENT_REPOSITORY_SEMANTIC_SCHEMA_VERSION } from "./repositorySemanticSchema.js";
import { buildRepositoryKnowledgeMemoryArtifact } from "./repositoryKnowledgeMemoryArtifact.js";
import type {
  RepositoryContextMemorySource,
  RepositoryKnowledgeSnapshot,
} from "./repositoryKnowledgeTypes.js";
import type { RepoSummary } from "./types.js";

export function createRepositoryKnowledgeSnapshot(params: {
  summary: RepoSummary;
  savedAt?: string;
  contextMemory?: string;
  contextMemorySource?: RepositoryContextMemorySource;
}): RepositoryKnowledgeSnapshot {
  const savedAt = params.savedAt ?? new Date().toISOString();
  const contextMemory = params.contextMemory?.trim();

  return {
    savedAt,
    semanticSchemaVersion: CURRENT_REPOSITORY_SEMANTIC_SCHEMA_VERSION,
    summaryFingerprint: createRepositorySummaryFingerprint(params.summary.files),
    contextMemory:
      contextMemory && contextMemory.length > 0
        ? contextMemory
        : buildRepositoryKnowledgeMemoryArtifact({
            summary: params.summary,
            snapshotSavedAt: savedAt,
          }),
    contextMemorySource:
      contextMemory && contextMemory.length > 0
        ? params.contextMemorySource ?? "generated-summary"
        : "generated-summary",
    summary: params.summary,
  };
}
