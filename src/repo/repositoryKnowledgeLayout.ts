import { join } from "node:path";

export function getRepositoryKnowledgeDir(workspaceRoot: string): string {
  return join(workspaceRoot, ".auto-code", "repository-knowledge");
}

export function getRepositorySummaryKnowledgePath(workspaceRoot: string): string {
  return join(getRepositoryKnowledgeDir(workspaceRoot), "repo-summary.json");
}

export function getRepositoryContextMemoryPath(workspaceRoot: string): string {
  return join(getRepositoryKnowledgeDir(workspaceRoot), "context-memory.md");
}

export function getRepositoryAutoCuratedContextMemoryPath(
  workspaceRoot: string,
): string {
  return join(
    getRepositoryKnowledgeDir(workspaceRoot),
    "context-memory.generated.md",
  );
}
