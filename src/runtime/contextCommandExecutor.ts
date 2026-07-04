import type { ContextCompactionConfig } from "../context/contextCompactionConfig.js";
import { resolveContextCompactionConfig } from "../context/contextCompactionConfig.js";
import {
  renderTaskContextCompactionDebugText,
  renderTaskContextSurfaceSummaryText,
} from "../context/taskContextSurfaceSummary.js";
import { createTaskContextWorkspaceServices } from "../context/taskContextProviderFactory.js";
import type { RepositoryKnowledgeStore } from "../repo/repositoryKnowledgeStore.js";
import {
  buildRepositoryOverviewText,
  renderRepositoryOverviewText,
} from "../repo/repositoryOverviewReport.js";
import { createWorkspaceRepositoryServices } from "../repo/workspaceRepositoryServices.js";
import {
  createContextCommandOverviewRequest,
  createContextCommandTaskContextRequest,
} from "./contextCommandRequest.js";

export type ExecuteContextOverviewCommandRequest = {
  workspaceRoot: string;
  query?: string;
  focusPath?: string;
  disableFocusProjectBias?: boolean;
  disableDependencySymbolContext?: boolean;
  refreshContext?: boolean;
  contextCompaction?: ContextCompactionConfig;
  repositoryKnowledgeStore?: RepositoryKnowledgeStore;
  compactionDebug?: boolean;
  taskContextPrompt?: false;
};

export type ExecuteTaskContextPromptCommandRequest = {
  workspaceRoot: string;
  query: string;
  focusPath?: string;
  disableFocusProjectBias?: boolean;
  disableDependencySymbolContext?: boolean;
  refreshContext?: boolean;
  contextCompaction?: ContextCompactionConfig;
  repositoryKnowledgeStore?: RepositoryKnowledgeStore;
  taskContextPrompt: true;
};

export type ExecuteContextCommandRequest =
  | ExecuteContextOverviewCommandRequest
  | ExecuteTaskContextPromptCommandRequest;

export async function executeContextCommand(
  request: ExecuteContextCommandRequest,
): Promise<string> {
  if (request.taskContextPrompt) {
    const { contextProvider } = createTaskContextWorkspaceServices({
      workspaceRoot: request.workspaceRoot,
      contextCompaction: request.contextCompaction,
      repositoryKnowledgeStore: request.repositoryKnowledgeStore,
    });
    const taskContext = await contextProvider.buildTaskContext(
      createContextCommandTaskContextRequest({
        task: request.query,
        focusPath: request.focusPath,
        disableFocusProjectBias: request.disableFocusProjectBias,
        disableDependencySymbolContext:
          request.disableDependencySymbolContext,
        refreshContext: request.refreshContext,
      }),
    );

    return taskContext.prompt;
  }

  if (request.query) {
    const resolvedContextCompaction = resolveContextCompactionConfig(
      request.contextCompaction,
    );
    const { contextProvider } = createTaskContextWorkspaceServices({
      workspaceRoot: request.workspaceRoot,
      contextCompaction: request.contextCompaction,
      repositoryKnowledgeStore: request.repositoryKnowledgeStore,
    });
    const taskContext = await contextProvider.buildTaskContext(
      createContextCommandTaskContextRequest({
        task: request.query,
        focusPath: request.focusPath,
        disableFocusProjectBias: request.disableFocusProjectBias,
        disableDependencySymbolContext:
          request.disableDependencySymbolContext,
        refreshContext: request.refreshContext,
      }),
    );

    const overviewText = buildRepositoryOverviewText({
      overview: {
        summary: taskContext.promptSnapshot.summary,
        retrieval: taskContext.promptSnapshot.retrieval,
        focusProjects: taskContext.promptSnapshot.focusProjects,
        focusNeighborhood: taskContext.promptSnapshot.focusNeighborhood,
        focusDependencyPath: taskContext.promptSnapshot.focusDependencyPath,
        focusImpact: taskContext.promptSnapshot.focusImpact,
      },
      budget: request.contextCompaction?.promptBudget,
    });

    return [
      overviewText,
      renderTaskContextSurfaceSummaryText({
        summary: taskContext.surfaceSummary,
      }),
      ...(request.compactionDebug
        ? [
            renderTaskContextCompactionDebugText({
              snapshot: taskContext,
              promptBudget: resolvedContextCompaction.promptBudget,
              retrievalLimit: resolvedContextCompaction.retrievalLimit,
            }),
          ]
        : []),
    ].join("\n\n");
  }

  const { repositoryContext } = createWorkspaceRepositoryServices({
    workspaceRoot: request.workspaceRoot,
    repositoryKnowledgeStore: request.repositoryKnowledgeStore,
  });

  return renderRepositoryOverviewText(
    createContextCommandOverviewRequest({
      repositoryContext,
      query: request.query,
      focusPath: request.focusPath,
      disableFocusProjectBias: request.disableFocusProjectBias,
      disableDependencySymbolContext:
        request.disableDependencySymbolContext,
      refreshContext: request.refreshContext,
      contextCompaction: request.contextCompaction,
    }),
  );
}
