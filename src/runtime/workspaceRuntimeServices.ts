import type { ContextCompactionConfig } from "../context/contextCompactionConfig.js";
import type { ContextCompactor } from "../context/contextCompactor.js";
import type { ContextManager } from "../context/contextManager.js";
import { createTaskContextWorkspaceServices } from "../context/taskContextProviderFactory.js";
import type { TaskContextProvider } from "../context/taskContextProvider.js";
import type { RepositoryContextReader } from "../repo/repositoryContextReader.js";
import type { RepositoryKnowledgeStore } from "../repo/repositoryKnowledgeStore.js";

export type WorkspaceRuntimeServices = {
  repositoryKnowledgeStore: RepositoryKnowledgeStore;
  repositoryContext: RepositoryContextReader;
  contextCompactor: ContextCompactor;
  contextManager: ContextManager;
  contextProvider: TaskContextProvider;
};

export type CreateWorkspaceRuntimeServicesRequest = {
  workspaceRoot: string;
  contextCompaction?: ContextCompactionConfig;
  repositoryKnowledgeStore?: RepositoryKnowledgeStore;
};

export function createWorkspaceRuntimeServices(
  params: CreateWorkspaceRuntimeServicesRequest,
): WorkspaceRuntimeServices {
  const {
    repositoryKnowledgeStore,
    repositoryContext,
    contextCompactor,
    contextManager,
    contextProvider,
  } =
    createTaskContextWorkspaceServices({
      workspaceRoot: params.workspaceRoot,
      contextCompaction: params.contextCompaction,
      repositoryKnowledgeStore: params.repositoryKnowledgeStore,
    });

  return {
    repositoryKnowledgeStore,
    repositoryContext,
    contextCompactor,
    contextManager,
    contextProvider,
  };
}
