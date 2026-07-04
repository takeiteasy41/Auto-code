import {
  createDefaultModelClient,
  type DefaultModelProvider,
} from "../adapters/model/defaultModelClientFactory.js";
import type { ContextCompactionConfig } from "../context/contextCompactionConfig.js";
import type { TaskContextProvider } from "../context/taskContextProvider.js";
import { CodingAgent } from "../core/agent.js";
import type { RepositoryKnowledgeStore } from "../repo/repositoryKnowledgeStore.js";
import { createDefaultToolRegistry } from "./defaultToolRegistry.js";
import { createWorkspaceRuntimeServices } from "./workspaceRuntimeServices.js";

export type DefaultTaskRuntimeOptions = {
  workspaceRoot: string;
  provider: DefaultModelProvider;
  modelName?: string;
  contextCompaction?: ContextCompactionConfig;
  repositoryKnowledgeStore?: RepositoryKnowledgeStore;
};

export type DefaultTaskRuntime = {
  contextProvider: TaskContextProvider;
  agent: CodingAgent;
};

export function createDefaultTaskRuntime(
  options: DefaultTaskRuntimeOptions,
): DefaultTaskRuntime {
  const { contextProvider } = createWorkspaceRuntimeServices({
    workspaceRoot: options.workspaceRoot,
    contextCompaction: options.contextCompaction,
    repositoryKnowledgeStore: options.repositoryKnowledgeStore,
  });
  const modelClient = createDefaultModelClient(options.provider, {
    modelName: options.modelName,
    searchFrom: options.workspaceRoot,
  });
  const toolRegistry = createDefaultToolRegistry();

  return {
    contextProvider,
    agent: new CodingAgent(modelClient, toolRegistry),
  };
}
