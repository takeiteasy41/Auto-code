import type { RepositoryKnowledgeStore } from "./repositoryKnowledgeStore.js";
import { createRepositoryKnowledgeStore } from "./repositoryKnowledgeStore.js";
import type { CreateWorkspaceRepositoryContextRequest } from "./repositoryContextTypes.js";
import {
  createWorkspaceRepositoryContext,
  type WorkspaceRepositoryContext,
} from "./workspaceRepositoryContext.js";

export type WorkspaceRepositoryServices = {
  repositoryKnowledgeStore: RepositoryKnowledgeStore;
  repositoryContext: WorkspaceRepositoryContext;
};

export function createWorkspaceRepositoryServices(
  params: CreateWorkspaceRepositoryContextRequest,
): WorkspaceRepositoryServices {
  const repositoryKnowledgeStore =
    params.repositoryKnowledgeStore ??
    createRepositoryKnowledgeStore({
      workspaceRoot: params.workspaceRoot,
    });

  return {
    repositoryKnowledgeStore,
    repositoryContext: createWorkspaceRepositoryContext({
      ...params,
      repositoryKnowledgeStore,
    }),
  };
}
