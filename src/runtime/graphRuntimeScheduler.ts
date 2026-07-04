import { readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import type { CodingAgent } from "../core/agent.js";
import type { AgentRunResult } from "../core/agentTypes.js";
import type { TaskContextProvider } from "../context/taskContextProvider.js";
import type { TaskContextSnapshot } from "../context/taskContextSnapshot.js";
import type { ToolName } from "../tools/base.js";
import type { SessionEvent } from "./sessionStore.js";
import {
  buildGraphRuntimePlan,
  listGraphRuntimeDiscoveryNodeIds,
  updateGraphRuntimeNode,
  updateGraphRuntimePlanTaskPlan,
} from "./graphRuntime.js";
import type { GraphRuntimePlan, GraphRuntimeNode } from "./graphRuntimeTypes.js";
import {
  buildCanonicalRunVerdict,
  prioritizeStageContextPaths,
  selectStageDefaultFocusPath,
} from "./sequentialMultiAgentTaskRun.js";
import { getSequentialMultiAgentAllowedToolNames } from "./sequentialMultiAgentToolPolicy.js";
import { buildVerificationPlan, formatVerificationPlanForPrompt } from "./verificationPlan.js";
import { createTaskRunAgentRequest } from "./taskRunAgentRequest.js";
import {
  coerceExplorerOutcomeArtifact,
  coerceImplementationOutcomeArtifact,
  type GraphRuntimeExecutionArtifact,
  coerceRunVerdictArtifact,
  coerceTaskPlanArtifact,
  coerceVerificationOutcomeArtifact,
  createDefaultTaskPlan,
  createEmptyTaskRunStructuredOutput,
  type AgentArtifact,
  type ExplorerOutcome,
  type ImplementationOutcome,
  type RunVerdict,
  type TaskPlan,
  type VerificationOutcome,
  type VerificationOutcomeVerdict,
  type VerificationPlan,
} from "./taskRunOutput.js";
import {
  collectChangedFilesFromEvents,
  collectShellCommandEvidence,
  collectShellCommandsFromEvents,
  collectToolErrorSummaries,
  collectToolResultSummaries,
  extractToolNameFromEvent,
  findShellCommandEvidence,
  hasBlockingToolError,
} from "./taskRunEvidence.js";
import type { TaskRunRequest } from "./taskRunTypes.js";

type NodeRole = "coordinator" | "explorer" | "implementer" | "verifier";

type NodeAttemptResult<TArtifact, TStatus extends string = "completed" | "blocked" | "failed"> = {
  status: TStatus;
  summary: string;
  artifact: TArtifact;
  events: SessionEvent[];
};

type NodeResult<
  TArtifact,
  TStatus extends string = "completed" | "blocked" | "failed",
  TExtra extends Record<string, unknown> = Record<never, never>,
> = NodeAttemptResult<TArtifact, TStatus> &
  TExtra & {
    attempts: number;
  };

type GraphRuntimeRunState = {
  graphPlan: GraphRuntimePlan;
  taskPlan: TaskPlan;
  discoveryOutcomes: readonly ExplorerOutcome[];
  implementationOutcome: ImplementationOutcome | null;
  verificationPlan: VerificationPlan | null;
  verificationOutcome: VerificationOutcome | null;
  finalVerdict: RunVerdict | null;
  artifacts: AgentArtifact[];
};

export type ExecuteGraphRuntimeRunParams = {
  request: TaskRunRequest;
  initialTaskContext: TaskContextSnapshot;
  contextProvider: TaskContextProvider;
  agent: CodingAgent;
};

const GRAPH_NODE_RETRY_LIMIT = 2;
const GRAPH_NODE_RETRY_BACKOFF_MS = 5_000;
const GRAPH_FOCUSED_TARGET_FILE_LIMIT = 3;
const GRAPH_FOCUSED_FILE_CONTEXT_LIMIT = 3;
const GRAPH_FOCUSED_FILE_CONTEXT_MAX_FILE_CHARS = 12_000;
const GRAPH_FOCUSED_FILE_CONTEXT_MAX_TOTAL_CHARS = 24_000;
const GRAPH_FOCUSED_DISCOVERY_TOOL_NAMES: readonly ToolName[] = [
  "repo_overview",
  "repo_projects",
  "repo_neighbors",
  "repo_dependency_path",
  "repo_impact",
  "repo_external_dependency",
  "repo_symbols",
  "repo_symbol_graph",
  "repo_symbol_references",
  "list_files",
  "grep",
];
const GRAPH_FOCUSED_IMPLEMENTATION_TOOL_NAMES: readonly ToolName[] = [
  "apply_patch",
  "replace_range",
  "write_file",
];
const GRAPH_FOCUSED_VERIFICATION_TOOL_NAMES: readonly ToolName[] = ["shell"];

export async function executeGraphRuntimeRun(
  params: ExecuteGraphRuntimeRunParams,
): Promise<AgentRunResult> {
  const events = cloneSessionEvents(params.request.priorEvents);
  const emitEvent = (event: SessionEvent): void => {
    events.push(event);
    params.request.onEvent?.(event);
  };

  const graphPlan = buildGraphRuntimePlan({
    task: params.request.task,
    taskPlan: createDefaultTaskPlan(params.request.task),
  });
  const state: GraphRuntimeRunState = {
    graphPlan,
    taskPlan: createDefaultTaskPlan(params.request.task),
    discoveryOutcomes: [],
    implementationOutcome: null,
    verificationPlan: null,
    verificationOutcome: null,
    finalVerdict: null,
    artifacts: [],
  };

  emitEvent(createSystemEvent("Graph runtime scaffold active. Fixed DAG template prepared before node execution."));

  const planningResult = await runPlanningNode({
    params,
    state,
    emitEvent,
    verifyMode: params.request.verifyMode ?? "auto",
  });
  state.taskPlan = planningResult.artifact;
  updateGraphRuntimePlanTaskPlan(state.graphPlan, planningResult.artifact);
  updateGraphRuntimeNode(state.graphPlan, "planning", {
    status: planningResult.status,
    summary: planningResult.summary,
  });
  state.artifacts.push(createGraphArtifact({
    stageId: "planning",
    stageLabel: "Planning",
    role: "coordinator",
    type: "task-plan",
    summary: planningResult.summary,
    data: planningResult.artifact,
  }));

  const discoveryNodeIds = listGraphRuntimeDiscoveryNodeIds(state.graphPlan);
  const discoveryResults = await runDiscoveryNodes({
    params,
    state,
    discoveryNodeIds,
    emitEvent,
  });
  state.discoveryOutcomes = discoveryResults
    .filter((result) => result.status === "completed")
    .map((result) => result.artifact);
  for (const result of discoveryResults) {
    updateGraphRuntimeNode(state.graphPlan, result.nodeId, {
      status: result.status,
      summary: result.summary,
    });
    state.artifacts.push(createGraphArtifact({
      stageId: result.nodeId,
      stageLabel: discoveryStageLabelForNode(result.nodeId),
      role: "explorer",
      type: "explorer-findings",
      summary: result.summary,
      data: result.artifact,
    }));
  }

  const mergedDiscoveryOutcome = mergeDiscoveryOutcomes(state.discoveryOutcomes, state.taskPlan);
  const discoveryUsable =
    state.discoveryOutcomes.length > 0 &&
    hasUsableDiscoveryEvidence(mergedDiscoveryOutcome);

  const implementationResult = await runImplementationNode({
    params,
    state,
    discoveryResults,
    mergedDiscoveryOutcome,
    discoveryUsable,
    emitEvent,
  });
  state.implementationOutcome = implementationResult.artifact;
  updateGraphRuntimeNode(state.graphPlan, "implementation", {
    status: implementationResult.status,
    summary: implementationResult.summary,
  });
  state.artifacts.push(createGraphArtifact({
    stageId: "implementation",
    stageLabel: "Implementation",
    role: "implementer",
    type: "implementation-result",
    summary: implementationResult.summary,
    data: implementationResult.artifact,
  }));

  const verificationResult = await runVerificationNode({
    params,
    state,
    implementationResult,
    mergedDiscoveryOutcome,
    emitEvent,
  });
  state.verificationPlan = verificationResult.verificationPlan;
  state.verificationOutcome = verificationResult.artifact;
  updateGraphRuntimeNode(state.graphPlan, "verification", {
    status:
      verificationResult.status === "passed"
        ? "completed"
        : verificationResult.status,
    summary: verificationResult.summary,
  });
  state.artifacts.push(createGraphArtifact({
    stageId: "verification",
    stageLabel: "Verification",
    role: "verifier",
    type: "verification-result",
    summary: verificationResult.summary,
    data: verificationResult.artifact,
  }));

  const synthesisResult = await runSynthesisNode({
    params,
    state,
    discoveryOutcome: mergedDiscoveryOutcome,
    emitEvent,
  });
  state.finalVerdict = synthesisResult.artifact;
  updateGraphRuntimeNode(state.graphPlan, "synthesis", {
    status: synthesisResult.status === "passed" ? "completed" : synthesisResult.status,
    summary: synthesisResult.summary,
  });
  state.artifacts.push(createGraphArtifact({
    stageId: "synthesis",
    stageLabel: "Coordinator (synthesis)",
    role: "coordinator",
    type: "run-verdict",
    summary: synthesisResult.summary,
    data: synthesisResult.artifact,
  })); 

  emitEvent(createSystemEvent(`Graph runtime scaffold completed. Discovery fan-out limit=${state.graphPlan.fanoutLimit}.`));

  const graphExecution = buildGraphExecutionArtifact({
    graphPlan: state.graphPlan,
    discoveryResults,
    discoveryOutcome: mergedDiscoveryOutcome,
    discoveryUsable,
    implementationResult,
    verificationResult,
    finalVerdict: state.finalVerdict ?? synthesisResult.artifact,
  });

  const structuredOutput = {
    ...createEmptyTaskRunStructuredOutput(),
    plan: state.taskPlan,
    artifacts: state.artifacts,
    verificationPlan: state.verificationPlan,
    finalVerdict: state.finalVerdict,
    graph: state.graphPlan,
    graphExecution,
  };

  return {
    finalSummary: state.finalVerdict?.summary ?? synthesisResult.summary,
    events,
    finalArtifact: structuredOutput,
  };
}

async function runPlanningNode(params: {
  params: ExecuteGraphRuntimeRunParams;
  state: GraphRuntimeRunState;
  emitEvent: (event: SessionEvent) => void;
  verifyMode: TaskRunRequest["verifyMode"];
}): Promise<NodeResult<TaskPlan>> {
  const budgets = allocateGraphNodeBudgets(
    params.params.request.maxSteps ?? 12,
    listGraphRuntimeDiscoveryNodeIds(params.state.graphPlan).length,
    params.verifyMode,
  );
  const contractOnlyPlanning = shouldUseContractOnlyPlanning(params.state.taskPlan);
  const nodeContext = contractOnlyPlanning
    ? buildContractOnlyPlanningContext({
      task: params.params.request.task,
      targetFiles: params.state.taskPlan.targetFiles,
    })
    : params.params.initialTaskContext.prompt;
  return runNodeWithRetry({
    stageLabel: "Coordinator (planning)",
    emitEvent: params.emitEvent,
    run: async (attemptIndex) => {
      try {
        const result = await runAgentNode({
          request: params.params.request,
          agent: params.params.agent,
          contextProvider: params.params.contextProvider,
          role: "coordinator",
          task: buildPlanningNodeTask(
            params.params.request.task,
            attemptIndex,
            contractOnlyPlanning,
          ),
          repositoryContext: nodeContext,
          maxSteps: budgets.planning,
          onEvent: params.emitEvent,
          allowedToolNames: contractOnlyPlanning ? [] : undefined,
        });
        return {
          status: "completed",
          summary: result.finalSummary,
          artifact: coerceTaskPlanArtifact(result.finalArtifact, params.params.request.task),
          events: result.events,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : "Planning failed.";
        return {
          status: "failed",
          summary: message,
          artifact: coerceTaskPlanArtifact(null, params.params.request.task),
          events: error instanceof Error && "events" in error && Array.isArray((error as { events?: unknown }).events)
            ? ((error as { events: SessionEvent[] }).events)
            : [],
        };
      }
    },
  });
}

async function runDiscoveryNodes(params: {
  params: ExecuteGraphRuntimeRunParams;
  state: GraphRuntimeRunState;
  discoveryNodeIds: readonly string[];
  emitEvent: (event: SessionEvent) => void;
}): Promise<readonly (NodeResult<ExplorerOutcome> & { nodeId: string })[]> {
  const budgets = allocateGraphNodeBudgets(
    params.params.request.maxSteps ?? 12,
    params.discoveryNodeIds.length,
    params.params.request.verifyMode ?? "auto",
  );
  const completionOrder: (NodeResult<ExplorerOutcome> & { nodeId: string })[] = [];

  await Promise.all(
    params.discoveryNodeIds.map(async (nodeId, index) => {
      const attemptEvents: SessionEvent[] = [];

      const result = await runDiscoveryNode({
        params: params.params,
        state: params.state,
        nodeId,
        maxSteps: budgets.discovery[index] ?? 1,
        emitEvent: (event) => {
          attemptEvents.push(event);
          params.emitEvent(event);
        },
      });

      completionOrder.push({
        ...result,
        nodeId,
      });
    }),
  );

  return completionOrder;
}

async function runDiscoveryNode(params: {
  params: ExecuteGraphRuntimeRunParams;
  state: GraphRuntimeRunState;
  nodeId: string;
  maxSteps: number;
  emitEvent: (event: SessionEvent) => void;
}): Promise<NodeResult<ExplorerOutcome>> {
  const node = getGraphNodeOrThrow(params.state.graphPlan, params.nodeId);
  const discoveryContext = await params.params.contextProvider.buildTaskContext({
    task: params.params.request.task,
    focusPath:
      params.params.request.focusPath ??
      node.targetPaths[0] ??
      params.state.taskPlan.targetFiles[0],
    disableFocusProjectBias:
      params.params.request.disableFocusProjectBias,
    forceRefresh: params.params.request.forceRefreshContext,
    priorityPaths: resolveDiscoveryPriorityPaths({
      initialPriorityPaths: params.params.initialTaskContext.priorityPaths,
      taskPlan: params.state.taskPlan,
      discoveryNode: node,
    }),
  });
  const focusedDiscoveryFileContext = node.kind === "discovery:file-scope"
    ? await loadFocusedFileContextBlock({
        repositoryContext: discoveryContext.prompt,
        workspaceRoot: params.params.request.workspaceRoot,
        candidatePaths: dedupeStrings([
          ...params.state.taskPlan.targetFiles,
          ...node.targetPaths,
        ]),
      })
    : null;
  const discoveryRepositoryContext = appendFocusedFileContexts({
    repositoryContext: discoveryContext.prompt,
    fileContext: focusedDiscoveryFileContext,
  });
  const discoveryAllowedToolNames = shouldRestrictDiscoveryFileScopeTools({
    taskPlan: params.state.taskPlan,
    discoveryNode: node,
    focusedFileContext: focusedDiscoveryFileContext,
  })
    ? GRAPH_FOCUSED_DISCOVERY_TOOL_NAMES
    : undefined;

  return runNodeWithRetry({
    stageLabel: discoveryStageLabelForNode(node.id),
    emitEvent: params.emitEvent,
    run: async (attemptIndex) => {
      try {
        const result = await runAgentNode({
          request: params.params.request,
          agent: params.params.agent,
          contextProvider: params.params.contextProvider,
          role: "explorer",
          task: buildDiscoveryNodeTask({
            originalTask: params.params.request.task,
            node,
            taskPlan: params.state.taskPlan,
            discoveryContextPrompt: discoveryRepositoryContext,
            retryFeedback:
              attemptIndex > 0
                ? "Retry after a failed discovery pass."
                : undefined,
            }),
            repositoryContext: discoveryRepositoryContext,
            maxSteps: params.maxSteps,
            onEvent: params.emitEvent,
            allowedToolNames: discoveryAllowedToolNames,
          });

        const artifact = coerceExplorerOutcomeArtifact(
          result.finalArtifact,
          params.state.taskPlan,
          result.finalSummary,
        );
        const status = hasUsableDiscoveryEvidence(artifact) ? "completed" : "failed";
        return {
          status,
          summary: result.finalSummary,
          artifact,
          events: result.events,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : "Discovery failed.";
        return {
          status: "failed",
          summary: message,
          artifact: coerceExplorerOutcomeArtifact(
            null,
            params.state.taskPlan,
            message,
          ),
          events: error instanceof Error && "events" in error && Array.isArray((error as { events?: unknown }).events)
            ? ((error as { events: SessionEvent[] }).events)
            : [],
        };
      }
    },
  });
}

async function runImplementationNode(params: {
  params: ExecuteGraphRuntimeRunParams;
  state: GraphRuntimeRunState;
  discoveryResults: readonly (NodeResult<ExplorerOutcome> & { nodeId: string })[];
  mergedDiscoveryOutcome: ExplorerOutcome;
  discoveryUsable: boolean;
  emitEvent: (event: SessionEvent) => void;
}): Promise<NodeResult<ImplementationOutcome>> {
  const lane = getGlobalExecutionLane();
  return lane.runExclusive(async () => {
    const budgets = allocateGraphNodeBudgets(
      params.params.request.maxSteps ?? 12,
      listGraphRuntimeDiscoveryNodeIds(params.state.graphPlan).length,
      params.params.request.verifyMode ?? "auto",
    );
    const node = getGraphNodeOrThrow(params.state.graphPlan, "implementation");

    if (!params.discoveryUsable) {
      const blockedSummary =
        resolveDiscoveryBlockedSummary(params.discoveryResults) ??
        "Implementation blocked because discovery did not produce any usable artifact.";
      return {
        status: "blocked",
        summary: blockedSummary,
        artifact: coerceImplementationOutcomeArtifact(
          null,
          params.state.taskPlan,
          blockedSummary,
          {
            blocked: true,
            allowNoEditCompletion: false,
            notes: [blockedSummary],
            blockedReasons: [blockedSummary],
          },
        ),
        events: [],
        attempts: 1,
      };
    }

    const implementationContext = await params.params.contextProvider.buildTaskContext({
      task: params.params.request.task,
      focusPath:
        params.params.request.focusPath ??
        params.mergedDiscoveryOutcome.highConfidenceFiles[0] ??
        params.state.taskPlan.targetFiles[0],
      disableFocusProjectBias:
        params.params.request.disableFocusProjectBias,
      forceRefresh: params.params.request.forceRefreshContext,
      priorityPaths: resolveImplementationPriorityPaths({
        initialPriorityPaths: params.params.initialTaskContext.priorityPaths,
        taskPlan: params.state.taskPlan,
        discoveryOutcome: params.mergedDiscoveryOutcome,
      }),
    });
    const focusedImplementationFileContext = await loadFocusedFileContextBlock({
      repositoryContext: implementationContext.prompt,
      workspaceRoot: params.params.request.workspaceRoot,
      candidatePaths: dedupeStrings([
        ...params.state.taskPlan.targetFiles,
        ...params.mergedDiscoveryOutcome.highConfidenceFiles,
      ]),
    });
    const implementationAllowedToolNames = shouldRestrictImplementationTools({
      taskPlan: params.state.taskPlan,
      focusedFileContext: focusedImplementationFileContext,
    })
      ? GRAPH_FOCUSED_IMPLEMENTATION_TOOL_NAMES
      : undefined;
    const implementationRepositoryContext =
      implementationAllowedToolNames === GRAPH_FOCUSED_IMPLEMENTATION_TOOL_NAMES &&
        focusedImplementationFileContext
        ? buildFocusedImplementationRepositoryContext(focusedImplementationFileContext)
        : appendFocusedFileContexts({
          repositoryContext: implementationContext.prompt,
          fileContext: focusedImplementationFileContext,
        });

    return runNodeWithRetry({
      stageLabel: "Implementation",
      emitEvent: params.emitEvent,
      run: async (attemptIndex, previousResult) => {
        const retrySafetyBlock = resolveImplementationRetrySafetyBlock({
          attemptIndex,
          previousResult,
          taskPlan: params.state.taskPlan,
          workspaceRoot: params.params.request.workspaceRoot,
        });
        if (retrySafetyBlock) {
          return retrySafetyBlock;
        }

        try {
          const result = await runAgentNode({
            request: params.params.request,
            agent: params.params.agent,
            contextProvider: params.params.contextProvider,
            role: "implementer",
            task: buildImplementationNodeTask({
              originalTask: params.params.request.task,
              taskPlan: params.state.taskPlan,
              discoveryOutcome: params.mergedDiscoveryOutcome,
              verificationPlan: params.state.verificationPlan,
              shellAllowed:
                implementationAllowedToolNames === undefined ||
                implementationAllowedToolNames.includes("shell"),
              retryFeedback: buildImplementationRetryFeedback({
                attemptIndex,
                previousResult,
                workspaceRoot: params.params.request.workspaceRoot,
              }),
            }),
            repositoryContext: implementationRepositoryContext,
            maxSteps: budgets.implementation,
            onEvent: params.emitEvent,
            allowedToolNames: implementationAllowedToolNames,
          });

          const artifact = coerceImplementationOutcomeArtifact(
            result.finalArtifact,
            params.state.taskPlan,
            result.finalSummary,
            {
              changedFiles: collectChangedFilesFromEvents(
                result.events,
                params.params.request.workspaceRoot,
              ),
              blocked: false,
              allowNoEditCompletion: !taskLikelyRequiresEdit(params.params.request.task),
              actualEdits: buildImplementationEvidenceLines(
                result.events,
                params.params.request.workspaceRoot,
              ),
              notes: buildImplementationEvidenceLines(
                result.events,
                params.params.request.workspaceRoot,
              ),
              blockedReasons: collectToolErrorSummaries(result.events, [
                "apply_patch",
                "replace_range",
                "write_file",
              ]),
            },
          );

          return {
            status: artifact.status,
            summary: result.finalSummary,
            artifact,
            events: result.events,
          };
        } catch (error) {
          const message = error instanceof Error ? error.message : "Implementation failed.";
          return {
            status: "failed",
            summary: message,
            artifact: coerceImplementationOutcomeArtifact(
              null,
              params.state.taskPlan,
              message,
              {
                blocked: false,
                notes: [message],
                blockedReasons: [message],
              },
            ),
            events: error instanceof Error && "events" in error && Array.isArray((error as { events?: unknown }).events)
              ? ((error as { events: SessionEvent[] }).events)
              : [],
          };
        }
      },
    });
  });
}

async function runVerificationNode(params: {
  params: ExecuteGraphRuntimeRunParams;
  state: GraphRuntimeRunState;
  implementationResult: NodeResult<ImplementationOutcome>;
  mergedDiscoveryOutcome: ExplorerOutcome;
  emitEvent: (event: SessionEvent) => void;
}): Promise<NodeResult<VerificationOutcome, VerificationOutcomeVerdict, { verificationPlan: VerificationPlan | null }>> {
  const lane = getGlobalExecutionLane();
  return lane.runExclusive(async () => {
    const budgets = allocateGraphNodeBudgets(
      params.params.request.maxSteps ?? 12,
      listGraphRuntimeDiscoveryNodeIds(params.state.graphPlan).length,
      params.params.request.verifyMode ?? "auto",
    );
    const node = getGraphNodeOrThrow(params.state.graphPlan, "verification");
    const blockedSummary =
      params.implementationResult.status !== "completed"
        ? "Verification blocked because implementation did not complete."
        : null;
    const verificationPlan = await buildVerificationPlan({
      workspaceRoot: params.params.request.workspaceRoot,
      task: params.params.request.task,
      verifyMode: params.params.request.verifyMode ?? "auto",
      focusPath:
        params.params.request.focusPath ??
        selectStageDefaultFocusPath({
          stageId: "verifier",
          initialPriorityPaths: params.params.initialTaskContext.priorityPaths,
          taskPlan: params.state.taskPlan,
          explorerOutcome: params.mergedDiscoveryOutcome,
          verificationPlan: null,
        }) ??
        params.implementationResult.artifact.changedFiles[0] ??
        params.state.taskPlan.verificationTargets[0],
      taskPlan:
        params.state.taskPlan && params.implementationResult.artifact.changedFiles.length > 0
          ? {
              ...params.state.taskPlan,
              verificationTargets: dedupeStrings([
                ...params.state.taskPlan.verificationTargets,
                ...params.implementationResult.artifact.changedFiles,
              ]),
            }
          : params.state.taskPlan,
      repositoryContext: params.params.contextProvider,
    });

    if (blockedSummary) {
      return {
        status: "blocked",
        summary: blockedSummary,
        artifact: coerceVerificationOutcomeArtifact(
          null,
          blockedSummary,
          {
            blocked: true,
            failed: false,
            commands: [],
            verifiedFiles: [],
            evidence: [blockedSummary],
            notes: [blockedSummary],
            blockedReasons: [blockedSummary],
          },
        ),
        verificationPlan,
        events: [],
        attempts: 1,
      };
    }

    const verificationContext = await params.params.contextProvider.buildTaskContext({
      task: params.params.request.task,
      focusPath:
        params.params.request.focusPath ??
        selectStageDefaultFocusPath({
          stageId: "verifier",
          initialPriorityPaths: params.params.initialTaskContext.priorityPaths,
          taskPlan: params.state.taskPlan,
          explorerOutcome: params.mergedDiscoveryOutcome,
          verificationPlan,
        }) ??
        verificationPlan.targetFiles[0] ??
        params.implementationResult.artifact.changedFiles[0],
      disableFocusProjectBias:
        params.params.request.disableFocusProjectBias,
      forceRefresh: params.params.request.forceRefreshContext,
      priorityPaths: resolveVerificationPriorityPaths({
        initialPriorityPaths: params.params.initialTaskContext.priorityPaths,
        taskPlan: params.state.taskPlan,
        discoveryOutcome: params.mergedDiscoveryOutcome,
        implementationOutcome: params.implementationResult.artifact,
        verificationPlan,
      }),
    });
    const focusedVerificationFileContext = await loadFocusedFileContextBlock({
      repositoryContext: verificationContext.prompt,
      workspaceRoot: params.params.request.workspaceRoot,
      candidatePaths: dedupeStrings([
        ...params.state.taskPlan.targetFiles,
        ...params.implementationResult.artifact.changedFiles,
        ...(verificationPlan.targetFiles ?? []),
      ]),
    });
    const verificationAllowedToolNames = shouldRestrictVerificationTools({
      taskPlan: params.state.taskPlan,
      verificationPlan,
      focusedFileContext: focusedVerificationFileContext,
    })
      ? GRAPH_FOCUSED_VERIFICATION_TOOL_NAMES
      : undefined;
    const verificationRepositoryContext = appendFocusedFileContexts({
      repositoryContext: verificationContext.prompt,
      fileContext: focusedVerificationFileContext,
    });

    return runNodeWithRetry({
      stageLabel: "Verification",
      emitEvent: params.emitEvent,
      run: async (attemptIndex) => {
        try {
          const result = await runAgentNode({
            request: params.params.request,
            agent: params.params.agent,
            contextProvider: params.params.contextProvider,
            role: "verifier",
            task: buildVerificationNodeTask({
              originalTask: params.params.request.task,
              taskPlan: params.state.taskPlan,
              discoveryOutcome: params.mergedDiscoveryOutcome,
              implementationOutcome: params.implementationResult.artifact,
              verificationPlan,
              verifyMode: params.params.request.verifyMode ?? "auto",
              shellOnly:
                verificationAllowedToolNames === GRAPH_FOCUSED_VERIFICATION_TOOL_NAMES,
              retryFeedback:
                attemptIndex > 0
                  ? "Retry after a failed verification pass."
                  : undefined,
              }),
            repositoryContext: verificationRepositoryContext,
            maxSteps: budgets.verification,
            onEvent: params.emitEvent,
            allowedToolNames: verificationAllowedToolNames,
          });

          const artifact = coerceVerificationOutcomeArtifact(
            result.finalArtifact,
            result.finalSummary,
            {
              commands: collectShellCommandsFromEvents(result.events),
              verifiedFiles: resolveVerifiedFiles({
                events: result.events,
                verificationPlan,
                taskPlan: params.state.taskPlan,
                implementationOutcome: params.implementationResult.artifact,
              }),
              blocked: hasBlockingToolError(result.events),
              failed: false,
              evidence: buildVerificationEvidenceLines({
                events: result.events,
                verificationPlan,
                verifyMode: params.params.request.verifyMode ?? "auto",
              }),
              notes: buildVerificationEvidenceLines({
                events: result.events,
                verificationPlan,
                verifyMode: params.params.request.verifyMode ?? "auto",
              }),
              blockedReasons: collectToolErrorSummaries(result.events, ["shell"]),
            },
          );

          return {
            status: artifact.verdict,
            summary: result.finalSummary,
            artifact,
            verificationPlan,
            events: result.events,
          };
        } catch (error) {
          const message = error instanceof Error ? error.message : "Verification failed.";
          return {
            status: "failed",
            summary: message,
            artifact: coerceVerificationOutcomeArtifact(
              null,
              message,
              {
                blocked: false,
                failed: true,
                commands: [],
                verifiedFiles: [],
                evidence: [message],
                notes: [message],
                blockedReasons: [message],
              },
            ),
            verificationPlan,
            events: error instanceof Error && "events" in error && Array.isArray((error as { events?: unknown }).events)
              ? ((error as { events: SessionEvent[] }).events)
              : [],
          };
        }
      },
    });
  });
}

async function runSynthesisNode(params: {
  params: ExecuteGraphRuntimeRunParams;
  state: GraphRuntimeRunState;
  discoveryOutcome: ExplorerOutcome;
  emitEvent: (event: SessionEvent) => void;
}): Promise<NodeResult<RunVerdict, RunVerdict["status"]>> {
  const budgets = allocateGraphNodeBudgets(
    params.params.request.maxSteps ?? 12,
    listGraphRuntimeDiscoveryNodeIds(params.state.graphPlan).length,
    params.params.request.verifyMode ?? "auto",
  );
  const node = getGraphNodeOrThrow(params.state.graphPlan, "synthesis");
  const synthesisContext = await params.params.contextProvider.buildTaskContext({
    task: params.params.request.task,
    focusPath:
      params.params.request.focusPath ??
      params.state.verificationPlan?.targetFiles[0] ??
      params.state.implementationOutcome?.changedFiles[0] ??
      params.state.taskPlan.targetFiles[0],
    disableFocusProjectBias:
      params.params.request.disableFocusProjectBias,
    forceRefresh: params.params.request.forceRefreshContext,
    priorityPaths: resolveSynthesisPriorityPaths({
      initialPriorityPaths: params.params.initialTaskContext.priorityPaths,
      taskPlan: params.state.taskPlan,
      discoveryOutcome: params.discoveryOutcome,
      implementationOutcome: params.state.implementationOutcome,
      verificationPlan: params.state.verificationPlan,
    }),
  });

  return runNodeWithRetry({
    stageLabel: "Coordinator (synthesis)",
    emitEvent: params.emitEvent,
    run: async (attemptIndex) => {
      try {
        const result = await runAgentNode({
          request: params.params.request,
          agent: params.params.agent,
          contextProvider: params.params.contextProvider,
          role: "coordinator",
          task: buildSynthesisNodeTask({
            originalTask: params.params.request.task,
            taskPlan: params.state.taskPlan,
            discoveryOutcome: params.discoveryOutcome,
            implementationOutcome: params.state.implementationOutcome,
            verificationPlan: params.state.verificationPlan,
            verificationOutcome: params.state.verificationOutcome,
            retryFeedback:
              attemptIndex > 0
                ? "Retry after a failed synthesis pass."
                : undefined,
            }),
            repositoryContext: synthesisContext.prompt,
            maxSteps: budgets.synthesis,
            onEvent: params.emitEvent,
          });

        const artifact = coerceRunVerdictArtifact(
          result.finalArtifact,
          result.finalSummary,
          {
            changedFiles: params.state.implementationOutcome?.changedFiles ?? [],
            verificationSummary: params.state.verificationOutcome
              ? `Verdict=${params.state.verificationOutcome.verdict} ; Commands=${params.state.verificationOutcome.commands.join(" | ") || "(none)"} ; Evidence=${params.state.verificationOutcome.evidence.join(" | ") || "(none)"}`
              : params.state.verificationPlan?.summary ?? "Verification was not summarized.",
            remainingRisks: dedupeStrings([
              ...(params.state.taskPlan.risks ?? []),
              ...(params.discoveryOutcome.risks ?? []),
            ]),
            blockingReasons: dedupeStrings([
              ...(params.state.implementationOutcome?.blockedReasons ?? []),
              ...(params.state.verificationOutcome?.blockedReasons ?? []),
              ...(params.state.verificationPlan?.blocking && !params.state.verificationPlan.selectedCommand
                ? [params.state.verificationPlan.summary]
                : []),
            ]),
            defaultStatus: resolveGraphFinalStatus({
              implementationOutcome: params.state.implementationOutcome,
              verificationOutcome: params.state.verificationOutcome,
              verificationPlan: params.state.verificationPlan,
            }),
          },
        );
        const finalVerdict = buildCanonicalRunVerdict({
          summary: result.finalSummary,
          stageArtifact: artifact,
          taskPlan: params.state.taskPlan,
          explorerOutcome: params.discoveryOutcome,
          implementationOutcome: params.state.implementationOutcome,
          verificationOutcome: params.state.verificationOutcome,
          verificationPlan: params.state.verificationPlan,
        });

        return {
          status: finalVerdict.status,
          summary: finalVerdict.summary,
          artifact: finalVerdict,
          events: result.events,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : "Synthesis failed.";
        return {
          status: "failed",
          summary: message,
          artifact: coerceRunVerdictArtifact(
            null,
            message,
            {
              changedFiles: params.state.implementationOutcome?.changedFiles ?? [],
              verificationSummary: params.state.verificationPlan?.summary ?? "Verification was not summarized.",
              remainingRisks: dedupeStrings([
                ...(params.state.taskPlan.risks ?? []),
                ...(params.discoveryOutcome.risks ?? []),
              ]),
              blockingReasons: [message],
              defaultStatus: resolveGraphFinalStatus({
                implementationOutcome: params.state.implementationOutcome,
                verificationOutcome: params.state.verificationOutcome,
                verificationPlan: params.state.verificationPlan,
              }),
            },
          ),
          events: error instanceof Error && "events" in error && Array.isArray((error as { events?: unknown }).events)
            ? ((error as { events: SessionEvent[] }).events)
            : [],
        };
      }
    },
  });
}

async function runNodeWithRetry<TArtifact, TStatus extends string = "completed" | "blocked" | "failed", TExtra extends Record<string, unknown> = Record<never, never>>(params: {
  stageLabel: string;
  emitEvent?: (event: SessionEvent) => void;
  run: (
    attemptIndex: number,
    previousResult: NodeResult<TArtifact, TStatus, TExtra> | null,
  ) => Promise<NodeAttemptResult<TArtifact, TStatus> & TExtra>;
}): Promise<NodeResult<TArtifact, TStatus, TExtra>> {
  let attemptIndex = 0;
  let lastResult: NodeResult<TArtifact, TStatus, TExtra> | null = null;

  for (;;) {
    attemptIndex += 1;
    params.emitEvent?.(createSystemEvent(`Graph node starting: ${params.stageLabel}. Attempt ${attemptIndex}.`));
    const result = await params.run(attemptIndex - 1, lastResult);
    lastResult = {
      ...result,
      attempts: attemptIndex,
    };

    if (result.status !== "failed" || attemptIndex >= GRAPH_NODE_RETRY_LIMIT) {
      params.emitEvent?.(createSystemEvent(`Graph node completed: ${params.stageLabel}. Summary: ${result.summary}`));
      return lastResult;
    }

    params.emitEvent?.(createSystemEvent(`Graph node retry scheduled: ${params.stageLabel}. Reason: ${result.summary}`));
    if (shouldBackoffGraphNodeRetry(result.summary)) {
      await sleep(GRAPH_NODE_RETRY_BACKOFF_MS);
    }
  }
}

async function runAgentNode(params: {
  request: TaskRunRequest;
  agent: CodingAgent;
  contextProvider: TaskContextProvider;
  role: NodeRole;
  task: string;
  repositoryContext: string;
  maxSteps: number;
  onEvent?: (event: SessionEvent) => void;
  allowedToolNames?: readonly ToolName[];
}): Promise<AgentRunResult> {
  const nodeAgent = params.agent.withAllowedTools(
    params.allowedToolNames ?? getSequentialMultiAgentAllowedToolNames(params.role),
    { scopeLabel: params.role },
  );
  return nodeAgent.run(
    createTaskRunAgentRequest({
      request: params.request,
      repositoryContext: params.repositoryContext,
      repositoryContextReader: params.contextProvider,
      role: params.role,
      task: params.task,
      maxSteps: params.maxSteps,
      onEvent: params.onEvent,
    }),
  );
}

function buildImplementationRetryFeedback(params: {
  attemptIndex: number;
  previousResult: NodeResult<ImplementationOutcome> | null;
  workspaceRoot: string;
}): string | undefined {
  if (params.attemptIndex <= 0) {
    return undefined;
  }

  const feedback: string[] = [];
  if (params.previousResult?.summary === "Model returned empty content.") {
    feedback.push(
      "Previous implementation attempt returned empty content. Do not restate the plan. Use the provided focused file contents and apply the patch now.",
    );
  }

  if (params.previousResult) {
    const changedFiles = collectChangedFilesFromEvents(
      params.previousResult.events,
      params.workspaceRoot,
    );
    const applyPatchSearchFailures = collectToolErrorSummaries(
      params.previousResult.events,
      ["apply_patch"],
    ).filter((summary) => /Search string not found/i.test(summary));
    const repeatedReadTargets = summarizeRepeatedReadTargets(
      params.previousResult.events,
      params.workspaceRoot,
    );
    if (applyPatchSearchFailures.length > 0) {
      feedback.push(
        "Previous implementation attempt failed because an exact-string apply_patch search did not match the current file contents. Do not retry the same brittle apply_patch. Use replace_range against the numbered focused file context instead.",
      );
    }
    if (changedFiles.length === 0 && repeatedReadTargets.length > 0) {
      feedback.push(
        `Previous implementation attempt only used read_file and made zero edits. Re-read avoidance targets: ${repeatedReadTargets.join(", ")}. Do not keep rereading them. Apply the minimal patch now.`,
      );
    }
  }

  if (feedback.length === 0) {
    return "Retry after a failed implementation pass. Do not restate the plan; use the current evidence and apply the minimal patch now.";
  }

  return feedback.join(" ");
}

function resolveImplementationRetrySafetyBlock(params: {
  attemptIndex: number;
  previousResult: NodeResult<ImplementationOutcome> | null;
  taskPlan: TaskPlan;
  workspaceRoot: string;
}): NodeAttemptResult<ImplementationOutcome> | null {
  if (params.attemptIndex <= 0 || !params.previousResult) {
    return null;
  }

  const blindOverwriteTools = collectSuccessfulBlindOverwriteToolNames(
    params.previousResult.events,
  );
  if (blindOverwriteTools.length === 0) {
    return null;
  }

  const changedFiles = collectSuccessfulBlindOverwriteChangedFiles(
    params.previousResult.events,
    params.workspaceRoot,
  );
  const evidenceLines = buildImplementationEvidenceLines(
    params.previousResult.events,
    params.workspaceRoot,
  );
  const toolLabel = blindOverwriteTools.join("/");
  const fileLabel = changedFiles.join(", ") || "the current target files";
  const previousFailure =
    params.previousResult.summary.trim() || "the previous implementation attempt failed";
  const summary =
    `Implementation retry blocked because the previous attempt already used ${toolLabel} on ${fileLabel} and then failed. ` +
    "A second blind overwrite retry could corrupt the current workspace state.";

  return {
    status: "blocked",
    summary,
    artifact: coerceImplementationOutcomeArtifact(
      null,
      params.taskPlan,
      summary,
      {
        changedFiles,
        blocked: true,
        allowNoEditCompletion: false,
        actualEdits: evidenceLines,
        notes: evidenceLines,
        blockedReasons: [
          summary,
          `Previous implementation failure: ${previousFailure}`,
        ],
      },
    ),
    events: [],
  };
}

function summarizeRepeatedReadTargets(
  events: readonly SessionEvent[],
  workspaceRoot: string,
): readonly string[] {
  const counts = new Map<string, number>();
  for (const event of events) {
    if (extractToolNameFromEvent(event) !== "read_file") {
      continue;
    }

    const filePath = event.content.match(/^FILE\s+([^\r\n]+)/m)?.[1]?.trim();
    if (!filePath) {
      continue;
    }

    const normalizedPath = normalizeWorkspacePathForPrompt(filePath, workspaceRoot);
    counts.set(normalizedPath, (counts.get(normalizedPath) ?? 0) + 1);
  }

  return [...counts.entries()]
    .filter(([, count]) => count > 0)
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .map(([filePath, count]) => `${filePath} (${count}x)`);
}

function appendFocusedFileContexts(params: {
  repositoryContext: string;
  fileContext: string | null;
}): string {
  if (!params.fileContext) {
    return params.repositoryContext;
  }

  return `${params.repositoryContext}\n\nFocused target file contents:\n${params.fileContext}`;
}

function buildFocusedImplementationRepositoryContext(
  fileContext: string,
): string {
  return [
    "Focused implementation context for a small explicit file set.",
    "Treat the numbered file contents below as the source of truth for the current edit.",
    "Do not assume any missing repository-wide context is needed unless the task explicitly requires it.",
    "Focused target file contents:",
    fileContext,
  ].join("\n\n");
}

async function loadFocusedFileContextBlock(params: {
  repositoryContext: string;
  workspaceRoot: string;
  candidatePaths: readonly string[];
}): Promise<string | null> {
  const normalizedPaths = dedupeStrings(params.candidatePaths)
    .slice(0, GRAPH_FOCUSED_FILE_CONTEXT_LIMIT);
  if (
    normalizedPaths.length === 0 ||
    normalizedPaths.length > GRAPH_FOCUSED_FILE_CONTEXT_LIMIT
  ) {
    return null;
  }

  const blocks: string[] = [];
  let totalChars = 0;
  for (const relativePath of normalizedPaths) {
    const absolutePath = resolve(params.workspaceRoot, relativePath);
    const workspaceRelative = normalizeWorkspacePathForPrompt(
      absolutePath,
      params.workspaceRoot,
    );
    if (workspaceRelative.startsWith("..")) {
      return null;
    }

    try {
      const content = await readFile(absolutePath, "utf8");
      if (content.length > GRAPH_FOCUSED_FILE_CONTEXT_MAX_FILE_CHARS) {
        return null;
      }

      totalChars += content.length;
      const renderedBlock = renderFocusedFileContextBlock({
        workspaceRelative,
        content,
      });
      totalChars += renderedBlock.length - content.length;
      if (totalChars > GRAPH_FOCUSED_FILE_CONTEXT_MAX_TOTAL_CHARS) {
        return null;
      }

      blocks.push(renderedBlock);
    } catch {
      continue;
    }
  }

  return blocks.length > 0 ? blocks.join("\n\n") : null;
}

function renderFocusedFileContextBlock(params: {
  workspaceRelative: string;
  content: string;
}): string {
  const numberedLines = params.content
    .split(/\r?\n/)
    .map((line, index) => `${index + 1}: ${line}`)
    .join("\n");
  return `--- ${params.workspaceRelative} ---\n${numberedLines}`;
}

function resolveDiscoveryBlockedSummary(
  discoveryResults: readonly (NodeResult<ExplorerOutcome> & { nodeId: string })[],
): string | null {
  if (
    discoveryResults.length === 0 ||
    !discoveryResults.every((result) => isProviderFailureSummary(result.summary))
  ) {
    return null;
  }

  const primaryReason = discoveryResults[0]?.summary?.trim() ??
    "Provider failure during discovery.";
  return `Implementation blocked because discovery was provider-blocked: ${primaryReason}`;
}

function isProviderFailureSummary(summary: string): boolean {
  return /\bmodel (?:network )?request failed\b/i.test(summary) ||
    /\bmodel provider returned an error payload\b/i.test(summary) ||
    /\bfetch failed\b/i.test(summary) ||
    /\b(?:timed out|timeout|operation was aborted due to timeout)\b/i.test(summary) ||
    /\bsystem cpu overloaded\b/i.test(summary) ||
    /\boverloaded\b/i.test(summary) ||
    /\brate limit\b/i.test(summary) ||
    /\bECONN(?:RESET|REFUSED)?\b/i.test(summary) ||
    /\bENOTFOUND\b/i.test(summary) ||
    /\b503\b/i.test(summary) ||
    /\b429\b/i.test(summary);
}

function shouldBackoffGraphNodeRetry(summary: string): boolean {
  return isProviderFailureSummary(summary);
}

function normalizeWorkspacePathForPrompt(
  path: string,
  workspaceRoot: string,
): string {
  const normalizedPath = path.replace(/\\/g, "/");
  if (!isAbsolute(path)) {
    return normalizedPath;
  }

  const relativePath = relative(resolve(workspaceRoot), path).replace(/\\/g, "/");
  return relativePath.length > 0 ? relativePath : ".";
}

function buildPlanningNodeTask(
  originalTask: string,
  attemptIndex: number,
  contractOnlyPlanning = false,
): string {
  return [
    "Sequential multi-agent role: Coordinator (planning).",
    "Graph runtime node: planning.",
    `Original user task: ${originalTask}`,
    "Produce a structured TaskPlan before any implementation work begins.",
    "Return a final artifact shaped like:",
    '{"goal":"...","targetFiles":["path"],"editScope":["..."],"risks":["..."],"explorerTasks":[{"id":"explorer-file-scope","kind":"file-scope","title":"...","instructions":"...","targetPaths":["path"],"status":"pending"}],"verificationTargets":["path or script"],"doneCriteria":["..."]}',
    "Explorer tasks must stay within the fixed kinds file-scope, dependency-scope, and symbol-scope.",
    "If the original task names files or tests, preserve those exact targets in the plan.",
    "If the task uses generic example invocation text like `python script.py --help`, treat `script.py` as a placeholder unless that file actually exists in the workspace evidence you receive.",
    contractOnlyPlanning
      ? "The task already names a small explicit file set. Do not call tools in planning. Preserve those exact targets and hand off all file inspection to discovery."
      : "Use tools only when they materially improve the plan.",
    "Do not claim edits or verification unless tool results prove it.",
    attemptIndex > 0 ? "Retry feedback: Previous planning attempt failed. Rebuild the plan with the same fixed DAG template." : undefined,
    "Return a concise summary plus the structured artifact.",
  ].filter((line): line is string => !!line).join("\n");
}

function buildContractOnlyPlanningContext(params: {
  task: string;
  targetFiles: readonly string[];
}): string {
  return [
    "Focused planning context for a small explicit file set.",
    `Original task: ${params.task}`,
    `Named target files: ${params.targetFiles.join(", ") || "(none)"}`,
    "Do not assume any other repository-wide context is required for planning.",
  ].join("\n");
}

function shouldUseContractOnlyPlanning(taskPlan: TaskPlan): boolean {
  return taskPlan.targetFiles.length > 0 &&
    taskPlan.targetFiles.length <= GRAPH_FOCUSED_TARGET_FILE_LIMIT;
}

function shouldRestrictImplementationTools(params: {
  taskPlan: TaskPlan;
  focusedFileContext: string | null;
}): boolean {
  return params.focusedFileContext !== null &&
    params.taskPlan.targetFiles.length > 0 &&
    params.taskPlan.targetFiles.length <= GRAPH_FOCUSED_TARGET_FILE_LIMIT;
}

function shouldRestrictDiscoveryFileScopeTools(params: {
  taskPlan: TaskPlan;
  discoveryNode: GraphRuntimeNode;
  focusedFileContext: string | null;
}): boolean {
  return params.discoveryNode.kind === "discovery:file-scope" &&
    params.focusedFileContext !== null &&
    params.taskPlan.targetFiles.length > 0 &&
    params.taskPlan.targetFiles.length <= GRAPH_FOCUSED_TARGET_FILE_LIMIT;
}

function shouldRestrictVerificationTools(params: {
  taskPlan: TaskPlan;
  verificationPlan: VerificationPlan | null;
  focusedFileContext: string | null;
}): boolean {
  return params.focusedFileContext !== null &&
    params.verificationPlan?.selectedCommand !== null &&
    params.taskPlan.targetFiles.length > 0 &&
    params.taskPlan.targetFiles.length <= GRAPH_FOCUSED_TARGET_FILE_LIMIT;
}

function buildDiscoveryNodeTask(params: {
  originalTask: string;
  node: GraphRuntimeNode;
  taskPlan: TaskPlan;
  discoveryContextPrompt: string;
  retryFeedback?: string;
}): string {
  return [
    "Sequential multi-agent role: Explorer.",
    `Graph runtime node: ${params.node.kind}.`,
    `Original user task: ${params.originalTask}`,
    "Coordinator planning handoff:",
    [
      `Goal: ${params.taskPlan.goal}`,
      `Target files: ${params.taskPlan.targetFiles.join(", ") || "(none)"}`,
      `Edit scope: ${params.taskPlan.editScope.join(" | ") || "(none)"}`,
      `Risks: ${params.taskPlan.risks.join(" | ") || "(none)"}`,
      `Verification targets: ${params.taskPlan.verificationTargets.join(", ") || "(none)"}`,
      `Done criteria: ${params.taskPlan.doneCriteria.join(" | ") || "(none)"}`,
    ].join("\n"),
    "Graph discovery scope:",
    `${params.node.kind} | target paths: ${params.node.targetPaths.join(", ") || "(none)"}`,
    "Discovery prompt context:",
    params.discoveryContextPrompt,
    "Return a final artifact shaped like:",
    '{"highConfidenceFiles":["path"],"findings":["..."],"risks":["..."],"verificationHints":["..."],"tasks":[{"id":"explorer-file-scope","kind":"file-scope","title":"...","instructions":"...","targetPaths":["path"],"status":"completed","summary":"..."}]}',
    "Your job in this stage:",
    "- inspect likely relevant files, dependencies, symbols, and risks",
    "- gather evidence that will help the Implementer make the minimum necessary change",
    "- mark the explorer tasks as completed, blocked, or failed with short summaries",
    "If the task uses generic example invocation text like `python script.py --help`, do not assume `script.py` is a real workspace file unless the current evidence shows that it exists.",
    params.node.kind === "discovery:file-scope"
      ? "If focused target file contents are already included in the repository context, do not call read_file on those same files again. Use the provided file contents and return the discovery artifact directly."
      : undefined,
    "Prefer repository, read, and search tools before suggesting edits.",
    "Do not claim that code is fixed or verified unless tool results prove it.",
    params.retryFeedback ? `Retry feedback: ${params.retryFeedback}` : undefined,
    "Return a concise summary plus the structured artifact.",
  ].filter((line): line is string => !!line).join("\n\n");
}

function buildImplementationNodeTask(params: {
  originalTask: string;
  taskPlan: TaskPlan;
  discoveryOutcome: ExplorerOutcome;
  verificationPlan: VerificationPlan | null;
  shellAllowed: boolean;
  retryFeedback?: string;
}): string {
  return [
    "Sequential multi-agent role: Implementer.",
    "Graph runtime node: implementation.",
    `Original user task: ${params.originalTask}`,
    "Coordinator and Explorer handoff:",
    [
      `Goal: ${params.taskPlan.goal}`,
      `Target files: ${params.taskPlan.targetFiles.join(", ") || "(none)"}`,
      `Edit scope: ${params.taskPlan.editScope.join(" | ") || "(none)"}`,
      `Risks: ${params.taskPlan.risks.join(" | ") || "(none)"}`,
    ].join("\n"),
    "Merged discovery findings:",
    [
      `High-confidence files: ${params.discoveryOutcome.highConfidenceFiles.join(", ") || "(none)"}`,
      `Findings: ${params.discoveryOutcome.findings.join(" | ") || "(none)"}`,
      `Risks: ${params.discoveryOutcome.risks.join(" | ") || "(none)"}`,
      `Verification hints: ${params.discoveryOutcome.verificationHints.join(", ") || "(none)"}`,
    ].join("\n"),
    "Verification plan draft:",
    formatVerificationPlanForPrompt(params.verificationPlan),
    "Return a final artifact shaped like:",
    '{"plannedEdits":["..."],"actualEdits":["..."],"changedFiles":["path"],"status":"completed|blocked|failed","notes":["..."],"blockedReasons":["..."]}',
    "Your job in this stage:",
    "- make the minimum necessary code changes for the original task",
    "- preserve unrelated behavior",
    "- if approval or tool policy prevents the change, mark status as blocked and explain why",
    params.shellAllowed
      ? "Available write tools in this stage: apply_patch, replace_range, write_file, shell."
      : "Available write tools in this stage: apply_patch, replace_range, write_file. Shell is intentionally unavailable here; the dedicated verification node handles command execution after implementation.",
    "If the task uses generic example invocation text like `python script.py --help`, do not block on a missing `script.py` file unless discovery evidence confirmed that it exists and must be edited.",
    "This stage is for doing the edit, not only proposing it.",
    "If the repository context already includes focused target file contents, use that context first instead of rereading the same files repeatedly.",
    "Prefer the smallest possible replace_range or apply_patch against the existing entrypoint logic before attempting any full-file rewrite.",
    "For small CLI-help tasks, add an early `-h`/`--help` guard near the existing `sys.argv` handling instead of rewriting the whole script or migrating to argparse unless the task explicitly requires that refactor.",
    "On Windows focused-file tasks, prefer replace_range first using the existing line numbers in the focused file context. Use apply_patch only when you are copying an exact snippet that visibly matches the current file contents.",
    "Use write_file only when a minimal apply_patch or replace_range is genuinely impossible.",
    "A dedicated verification node runs after this stage. Do not try to exhaust every verification hint here unless the original task explicitly requires that before handoff.",
    params.shellAllowed
      ? "If you use shell in implementation, run at most one focused sanity check after the edits, then return the final artifact immediately on the next response."
      : "Do not block on shell verification in this stage. Finish the edits and return the final artifact so the verifier can run the command-based checks next.",
    "Once the planned edits are applied, prefer returning the final artifact immediately instead of spending remaining steps on extra reads or repeated verification.",
    "Do not claim verification unless tool results prove it, but do not block on proving every verification target inside this stage.",
    params.retryFeedback ? `Retry feedback: ${params.retryFeedback}` : undefined,
    "Return a concise summary plus the structured artifact.",
  ].filter((line): line is string => !!line).join("\n\n");
}

function buildVerificationNodeTask(params: {
  originalTask: string;
  taskPlan: TaskPlan;
  discoveryOutcome: ExplorerOutcome;
  implementationOutcome: ImplementationOutcome;
  verificationPlan: VerificationPlan | null;
  verifyMode: TaskRunRequest["verifyMode"];
  shellOnly: boolean;
  retryFeedback?: string;
}): string {
  return [
    "Sequential multi-agent role: Verifier.",
    "Graph runtime node: verification.",
    `Original user task: ${params.originalTask}`,
    "Prior stage handoff:",
    [
      `Goal: ${params.taskPlan.goal}`,
      `Target files: ${params.taskPlan.targetFiles.join(", ") || "(none)"}`,
      `Risks: ${params.taskPlan.risks.join(" | ") || "(none)"}`,
    ].join("\n"),
    "Discovery findings:",
    [
      `High-confidence files: ${params.discoveryOutcome.highConfidenceFiles.join(", ") || "(none)"}`,
      `Findings: ${params.discoveryOutcome.findings.join(" | ") || "(none)"}`,
      `Risks: ${params.discoveryOutcome.risks.join(" | ") || "(none)"}`,
      `Verification hints: ${params.discoveryOutcome.verificationHints.join(", ") || "(none)"}`,
    ].join("\n"),
    "Implementation outcome:",
    [
      `Status: ${params.implementationOutcome.status}`,
      `Planned edits: ${params.implementationOutcome.plannedEdits.join(" | ") || "(none)"}`,
      `Actual edits: ${params.implementationOutcome.actualEdits.join(" | ") || "(none)"}`,
      `Changed files: ${params.implementationOutcome.changedFiles.join(", ") || "(none)"}`,
      `Blocked reasons: ${params.implementationOutcome.blockedReasons.join(" | ") || "(none)"}`,
    ].join("\n"),
    "Verification plan:",
    formatVerificationPlanForPrompt(params.verificationPlan),
    `Verification mode: ${params.verifyMode}`,
    "Return a final artifact shaped like:",
    '{"verdict":"passed|blocked|failed","commands":["..."],"evidence":["..."],"verifiedFiles":["path"],"notes":["..."],"blockedReasons":["..."]}',
    "Your job in this stage:",
    "- validate the workspace against the original task and the Implementer claims",
    "- if the verification plan names a command and shell is allowed, run that focused command now",
    "- if verification is required but no executable command exists, return verdict=blocked with a clear reason",
    params.shellOnly
      ? "Focused verification mode already includes the target file contents in context. Do not reread those files. Run the selected verification command once, then return the final artifact immediately."
      : undefined,
    "Do not make unrelated edits in this stage.",
    params.retryFeedback ? `Retry feedback: ${params.retryFeedback}` : undefined,
    "Return a concise summary plus the structured artifact.",
  ].filter((line): line is string => !!line).join("\n\n");
}

function buildSynthesisNodeTask(params: {
  originalTask: string;
  taskPlan: TaskPlan;
  discoveryOutcome: ExplorerOutcome;
  implementationOutcome: ImplementationOutcome | null;
  verificationPlan: VerificationPlan | null;
  verificationOutcome: VerificationOutcome | null;
  retryFeedback?: string;
}): string {
  return [
    "Sequential multi-agent role: Coordinator (synthesis).",
    "Graph runtime node: synthesis.",
    `Original user task: ${params.originalTask}`,
    "Prior stage outputs:",
    [
      `Goal: ${params.taskPlan.goal}`,
      `Target files: ${params.taskPlan.targetFiles.join(", ") || "(none)"}`,
      `Risks: ${params.taskPlan.risks.join(" | ") || "(none)"}`,
    ].join("\n"),
    "Discovery findings:",
    [
      `High-confidence files: ${params.discoveryOutcome.highConfidenceFiles.join(", ") || "(none)"}`,
      `Findings: ${params.discoveryOutcome.findings.join(" | ") || "(none)"}`,
      `Risks: ${params.discoveryOutcome.risks.join(" | ") || "(none)"}`,
    ].join("\n"),
    "Implementation outcome:",
    params.implementationOutcome
      ? [
          `Status: ${params.implementationOutcome.status}`,
          `Changed files: ${params.implementationOutcome.changedFiles.join(", ") || "(none)"}`,
          `Blocked reasons: ${params.implementationOutcome.blockedReasons.join(" | ") || "(none)"}`,
        ].join("\n")
      : "(none)",
    "Verification plan:",
    formatVerificationPlanForPrompt(params.verificationPlan),
    "Verification outcome:",
    params.verificationOutcome
      ? [
          `Verdict: ${params.verificationOutcome.verdict}`,
          `Commands: ${params.verificationOutcome.commands.join(" | ") || "(none)"}`,
          `Evidence: ${params.verificationOutcome.evidence.join(" | ") || "(none)"}`,
          `Blocked reasons: ${params.verificationOutcome.blockedReasons.join(" | ") || "(none)"}`,
        ].join("\n")
      : "(none)",
    "Return a final artifact shaped like:",
    '{"status":"passed|blocked|failed","summary":"...","changedFiles":["path"],"verification":"...","remainingRisks":["..."],"blockingReasons":["..."]}',
    "Your job in this stage:",
    "- synthesize the final result for the user",
    "- be explicit about outcome, verification evidence, and remaining risk",
    "- if the task is blocked or failed, state that clearly instead of sounding successful",
    "Ground the final answer in actual tool evidence from prior stages.",
    params.retryFeedback ? `Retry feedback: ${params.retryFeedback}` : undefined,
    "Return a concise summary plus the structured artifact.",
  ].filter((line): line is string => !!line).join("\n\n");
}

function mergeDiscoveryOutcomes(
  outcomes: readonly ExplorerOutcome[],
  fallbackTaskPlan: TaskPlan,
): ExplorerOutcome {
  if (outcomes.length === 0) {
    return {
      highConfidenceFiles: fallbackTaskPlan.targetFiles,
      findings: [`No discovery artifacts were produced for ${fallbackTaskPlan.goal}.`],
      risks: [...fallbackTaskPlan.risks],
      verificationHints: [...fallbackTaskPlan.verificationTargets],
      tasks: [...fallbackTaskPlan.explorerTasks],
    };
  }

  return {
    highConfidenceFiles: dedupeStrings(outcomes.flatMap((outcome) => outcome.highConfidenceFiles)),
    findings: dedupeStrings(outcomes.flatMap((outcome) => outcome.findings)),
    risks: dedupeStrings(outcomes.flatMap((outcome) => outcome.risks)),
    verificationHints: dedupeStrings(outcomes.flatMap((outcome) => outcome.verificationHints)),
    tasks: outcomes.flatMap((outcome) => outcome.tasks),
  };
}

function hasUsableDiscoveryEvidence(outcome: ExplorerOutcome): boolean {
  return (
    outcome.highConfidenceFiles.length > 0 ||
    outcome.findings.length > 0 ||
    outcome.risks.length > 0 ||
    outcome.verificationHints.length > 0
  );
}

function resolveGraphFinalStatus(params: {
  implementationOutcome: ImplementationOutcome | null;
  verificationOutcome: VerificationOutcome | null;
  verificationPlan: VerificationPlan | null;
}): RunVerdict["status"] {
  if (
    params.implementationOutcome?.status === "failed" ||
    params.verificationOutcome?.verdict === "failed"
  ) {
    return "failed";
  }

  if (
    params.implementationOutcome?.status === "blocked" ||
    params.verificationOutcome?.verdict === "blocked" ||
    (params.verificationPlan?.blocking && !params.verificationPlan.selectedCommand)
  ) {
    return "blocked";
  }

  return "passed";
}

function allocateGraphNodeBudgets(
  totalMaxSteps: number,
  discoveryCount: number,
  verifyMode: TaskRunRequest["verifyMode"],
): {
  planning: number;
  discovery: number[];
  implementation: number;
  verification: number;
  synthesis: number;
} {
  // Focused single-discovery runs already inline the hot files, so keep discovery
  // at one minimum step and reserve the extra step for implementation closure.
  const focusedSingleDiscovery = discoveryCount <= 1;
  const verificationMinimum = verifyMode === "off" ? 1 : 2;
  const discoveryMinimum = 1;
  const implementationMinimum = focusedSingleDiscovery ? 3 : 2;
  const minimumRequired =
    1 + (discoveryCount * discoveryMinimum) + implementationMinimum + verificationMinimum + 1;
  if (totalMaxSteps < minimumRequired) {
    throw new Error(
      `Graph multi-agent mode requires maxSteps >= ${minimumRequired} so implementation and verification nodes have enough steps to use tools and emit a final artifact.`,
    );
  }

  const budgets = {
    planning: 1,
    discovery: new Array<number>(discoveryCount).fill(discoveryMinimum),
    implementation: implementationMinimum,
    verification: verificationMinimum,
    synthesis: 1,
  };

  let remaining = totalMaxSteps - minimumRequired;
  const priority: Array<"implementation" | "verification" | "planning" | "discovery" | "synthesis"> = [
    "implementation",
    "verification",
    "planning",
    "discovery",
    "synthesis",
  ];

  let index = 0;
  while (remaining > 0) {
    const slot = priority[index % priority.length];
    switch (slot) {
      case "implementation":
        budgets.implementation += 1;
        break;
      case "verification":
        budgets.verification += 1;
        break;
      case "planning":
        budgets.planning += 1;
        break;
      case "discovery":
        if (budgets.discovery.length > 0) {
          const discoveryIndex = index % budgets.discovery.length;
          budgets.discovery[discoveryIndex] += 1;
        }
        break;
      case "synthesis":
        budgets.synthesis += 1;
        break;
    }
    remaining -= 1;
    index += 1;
  }

  return budgets;
}

function resolveDiscoveryPriorityPaths(params: {
  initialPriorityPaths: readonly string[];
  taskPlan: TaskPlan;
  discoveryNode: GraphRuntimeNode;
}): readonly string[] {
  return prioritizeStageContextPaths(
    dedupeStrings([
      ...params.initialPriorityPaths,
      ...params.taskPlan.targetFiles,
      ...params.discoveryNode.targetPaths,
    ]),
    "explorer",
  );
}

function resolveImplementationPriorityPaths(params: {
  initialPriorityPaths: readonly string[];
  taskPlan: TaskPlan;
  discoveryOutcome: ExplorerOutcome;
}): readonly string[] {
  return prioritizeStageContextPaths(
    dedupeStrings([
      ...params.initialPriorityPaths,
      ...params.taskPlan.targetFiles,
      ...params.discoveryOutcome.highConfidenceFiles,
      ...params.discoveryOutcome.verificationHints,
    ]),
    "implementer",
  );
}

function resolveVerificationPriorityPaths(params: {
  initialPriorityPaths: readonly string[];
  taskPlan: TaskPlan;
  discoveryOutcome: ExplorerOutcome;
  implementationOutcome: ImplementationOutcome;
  verificationPlan: VerificationPlan | null;
}): readonly string[] {
  return prioritizeStageContextPaths(
    dedupeStrings([
      ...params.initialPriorityPaths,
      ...params.taskPlan.targetFiles,
      ...params.taskPlan.verificationTargets,
      ...params.discoveryOutcome.highConfidenceFiles,
      ...params.implementationOutcome.changedFiles,
      ...(params.verificationPlan?.targetFiles ?? []),
    ]),
    "verifier",
  );
}

function resolveSynthesisPriorityPaths(params: {
  initialPriorityPaths: readonly string[];
  taskPlan: TaskPlan;
  discoveryOutcome: ExplorerOutcome;
  implementationOutcome: ImplementationOutcome | null;
  verificationPlan: VerificationPlan | null;
}): readonly string[] {
  return prioritizeStageContextPaths(
    dedupeStrings([
      ...params.initialPriorityPaths,
      ...params.taskPlan.targetFiles,
      ...params.taskPlan.verificationTargets,
      ...params.discoveryOutcome.highConfidenceFiles,
      ...(params.implementationOutcome?.changedFiles ?? []),
      ...(params.verificationPlan?.targetFiles ?? []),
    ]),
    "coordinator-synthesis",
  );
}

function discoveryStageLabelForNode(nodeId: string): string {
  switch (nodeId) {
    case "discovery:file-scope":
      return "Discovery (file-scope)";
    case "discovery:dependency-scope":
      return "Discovery (dependency-scope)";
    case "discovery:symbol-scope":
      return "Discovery (symbol-scope)";
    default:
      return nodeId;
  }
}

function getGraphNodeOrThrow(
  plan: GraphRuntimePlan,
  nodeId: string,
): GraphRuntimeNode {
  const node = plan.nodes.find((entry) => entry.id === nodeId);
  if (!node) {
    throw new Error(`Unknown graph node: ${nodeId}`);
  }

  return node;
}

function buildGraphExecutionArtifact(params: {
  graphPlan: GraphRuntimePlan;
  discoveryResults: readonly (NodeResult<ExplorerOutcome> & { nodeId: string })[];
  discoveryOutcome: ExplorerOutcome;
  discoveryUsable: boolean;
  implementationResult: NodeResult<ImplementationOutcome>;
  verificationResult: NodeResult<VerificationOutcome, VerificationOutcomeVerdict, { verificationPlan: VerificationPlan | null }>;
  finalVerdict: RunVerdict;
}): GraphRuntimeExecutionArtifact {
  return {
    mergedDiscovery: {
      usable: params.discoveryUsable,
      outcome: params.discoveryOutcome,
      sourceNodes: params.discoveryResults.map((result) => {
        const node = getGraphNodeOrThrow(params.graphPlan, result.nodeId);
        return {
          nodeId: result.nodeId,
          kind: node.kind,
          status: result.status,
          attempts: result.attempts,
          summary: result.summary,
          sourceTaskNodeId: node.sourceTaskNodeId,
          sourceTaskKind: node.sourceTaskKind,
        };
      }),
    },
    provenance: {
      implementation: {
        summary: params.implementationResult.summary,
        status: params.implementationResult.artifact.status,
        attempts: params.implementationResult.attempts,
        changedFiles: params.implementationResult.artifact.changedFiles,
        notes: params.implementationResult.artifact.notes,
        blockedReasons: params.implementationResult.artifact.blockedReasons,
      },
      verification: {
        summary: params.verificationResult.summary,
        verdict: params.verificationResult.artifact.verdict,
        attempts: params.verificationResult.attempts,
        selectedCommand:
          params.verificationResult.verificationPlan?.selectedCommand?.command ??
          null,
        commands: params.verificationResult.artifact.commands,
        evidence: params.verificationResult.artifact.evidence,
        verifiedFiles: params.verificationResult.artifact.verifiedFiles,
        blockedReasons: params.verificationResult.artifact.blockedReasons,
      },
      finalVerdict: params.finalVerdict,
    },
  };
}

function createGraphArtifact(params: {
  stageId: string;
  stageLabel: string;
  role: string;
  type: AgentArtifact["type"];
  summary: string;
  data: AgentArtifact["data"];
}): AgentArtifact {
  return {
    stageId: params.stageId,
    stageLabel: params.stageLabel,
    role: params.role,
    type: params.type,
    summary: params.summary,
    data: params.data,
  };
}

function createSystemEvent(content: string): SessionEvent {
  return {
    timestamp: new Date().toISOString(),
    role: "system",
    content,
  };
}

function cloneSessionEvents(
  events: readonly SessionEvent[] | undefined,
): SessionEvent[] {
  return events?.map((event) => ({ ...event })) ?? [];
}

class GraphExecutionLane {
  private queue: Promise<void> = Promise.resolve();

  runExclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}

let sharedGraphExecutionLane: GraphExecutionLane | null = null;

function getGlobalExecutionLane(): GraphExecutionLane {
  sharedGraphExecutionLane ??= new GraphExecutionLane();
  return sharedGraphExecutionLane;
}

function taskLikelyRequiresEdit(task: string): boolean {
  return /\b(fix|patch|change|edit|update|modify|rewrite|implement|refactor)\b/i
    .test(task);
}

function dedupeStrings(values: readonly string[]): readonly string[] {
  return [...new Set(values.filter((value) => value.trim().length > 0))];
}

async function sleep(ms: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function buildImplementationEvidenceLines(
  events: readonly SessionEvent[],
  workspaceRoot?: string,
): readonly string[] {
  const changedFiles = collectChangedFilesFromEvents(events, workspaceRoot);
  if (changedFiles.length > 0) {
    return changedFiles.map((path) => `Updated ${path}`);
  }

  return collectToolResultSummaries(events, [
    "apply_patch",
    "replace_range",
    "write_file",
  ]);
}

function collectSuccessfulBlindOverwriteToolNames(
  events: readonly SessionEvent[],
): readonly ToolName[] {
  const toolNames = new Set<ToolName>();
  for (const event of events) {
    const toolName = extractToolNameFromEvent(event);
    if (
      (toolName === "replace_range" || toolName === "write_file") &&
      didToolEventSucceed(event)
    ) {
      toolNames.add(toolName);
    }
  }

  return [...toolNames];
}

function collectSuccessfulBlindOverwriteChangedFiles(
  events: readonly SessionEvent[],
  workspaceRoot?: string,
): readonly string[] {
  const changedFiles = new Set<string>();
  for (const event of events) {
    const toolName = extractToolNameFromEvent(event);
    if (
      (toolName !== "replace_range" && toolName !== "write_file") ||
      !didToolEventSucceed(event)
    ) {
      continue;
    }

    for (const path of collectChangedFilesFromEvents([event], workspaceRoot)) {
      changedFiles.add(path);
    }
  }

  return [...changedFiles];
}

function didToolEventSucceed(event: SessionEvent): boolean {
  if (event.role !== "tool") {
    return false;
  }

  if (typeof event.toolResultOk === "boolean") {
    return event.toolResultOk;
  }

  const executionStatus = event.changeLedgerEntry?.executionStatus;
  if (executionStatus) {
    return executionStatus === "succeeded";
  }

  return !/\r?\nERROR:\r?\n/i.test(event.content);
}

function buildVerificationEvidenceLines(params: {
  events: readonly SessionEvent[];
  verificationPlan: VerificationPlan | null;
  verifyMode: TaskRunRequest["verifyMode"];
}): readonly string[] {
  const shellEvidence = collectToolResultSummaries(params.events, ["shell"]);
  if (shellEvidence.length > 0) {
    return shellEvidence;
  }

  if (
    params.verifyMode === "required" &&
    params.verificationPlan &&
    !params.verificationPlan.selectedCommand
  ) {
    return [params.verificationPlan.summary];
  }

  return collectToolErrorSummaries(params.events, ["shell"]);
}

function resolveVerifiedFiles(params: {
  events: readonly SessionEvent[];
  verificationPlan: VerificationPlan | null;
  taskPlan: TaskPlan;
  implementationOutcome: ImplementationOutcome;
}): readonly string[] {
  const selectedCommand = params.verificationPlan?.selectedCommand?.command;
  if (selectedCommand) {
    const selectedCommandEvidence = findShellCommandEvidence(
      params.events,
      selectedCommand,
    );
    if (!selectedCommandEvidence?.ok) {
      return [];
    }
  } else {
    const successfulCommands = collectShellCommandEvidence(params.events)
      .filter((entry) => entry.ok);
    if (successfulCommands.length === 0) {
      return [];
    }
  }

  return selectFirstNonEmptyStringList([
    params.verificationPlan?.targetFiles ?? [],
    params.taskPlan?.verificationTargets ?? [],
    params.implementationOutcome.changedFiles ?? [],
  ]);
}

function selectFirstNonEmptyStringList(
  candidates: readonly (readonly string[])[],
): readonly string[] {
  for (const candidate of candidates) {
    if (candidate.length > 0) {
      return dedupeStrings(candidate);
    }
  }

  return [];
}
