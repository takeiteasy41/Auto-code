import type { ContextCompactionConfig } from "./contextCompactionConfig.js";
import type { CreateWorkspaceRepositoryContextRequest } from "../repo/repositoryContextTypes.js";
import type { RepositoryContextReader } from "../repo/repositoryContextReader.js";
import type { RepositoryKnowledgeStore } from "../repo/repositoryKnowledgeStore.js";
import { createWorkspaceRepositoryServices } from "../repo/workspaceRepositoryServices.js";
import {
  createBasicContextCompactor,
  type ContextCompactor,
} from "./contextCompactor.js";
import {
  createBasicContextManager,
  type ContextManager,
} from "./contextManager.js";
import {
  createBasicTaskContextProvider,
  type TaskContextProvider,
} from "./taskContextProvider.js";

export type CreateTaskContextProviderForWorkspaceRequest =
  CreateWorkspaceRepositoryContextRequest & {
    contextCompaction?: ContextCompactionConfig;
  };

export type TaskContextWorkspaceServices = {
  repositoryKnowledgeStore: RepositoryKnowledgeStore;
  repositoryContext: RepositoryContextReader;
  contextCompactor: ContextCompactor;
  contextManager: ContextManager;
  contextProvider: TaskContextProvider;
};

export function createTaskContextProviderForWorkspace(
  params: CreateTaskContextProviderForWorkspaceRequest,
): TaskContextProvider {
  return createTaskContextWorkspaceServices(params).contextProvider;
}

export function createTaskContextWorkspaceServices(
  params: CreateTaskContextProviderForWorkspaceRequest,
): TaskContextWorkspaceServices {
  const { repositoryContext, repositoryKnowledgeStore } =
    createWorkspaceRepositoryServices(params);
  const contextCompactor = createBasicContextCompactor({
    config: params.contextCompaction,
  });
  const contextManager = createBasicContextManager({
    repositoryContext,
    contextCompaction: params.contextCompaction,
    contextCompactor,
  });

  return {
    repositoryKnowledgeStore,
    repositoryContext,
    contextCompactor,
    contextManager,
    contextProvider: createBasicTaskContextProvider({
      repositoryContext,
      contextManager,
    }),
  };
}
