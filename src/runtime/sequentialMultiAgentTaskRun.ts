import { AgentRunError, type CodingAgent } from "../core/agent.js";
import type { AgentRunResult } from "../core/agentTypes.js";
import type { TaskContextProvider } from "../context/taskContextProvider.js";
import type { TaskContextSnapshot } from "../context/taskContextSnapshot.js";
import type { ToolName } from "../tools/base.js";
import type { SessionEvent } from "./sessionStore.js";
import { createTaskRunAgentRequest } from "./taskRunAgentRequest.js";
import {
  coerceExplorerOutcomeArtifact,
  coerceImplementationOutcomeArtifact,
  coerceRunVerdictArtifact,
  coerceTaskPlanArtifact,
  coerceVerificationOutcomeArtifact,
  createEmptyTaskRunStructuredOutput,
  type AgentArtifact,
  type AgentArtifactType,
  type ExplorerOutcome,
  type ImplementationOutcome,
  type RunVerdict,
  type TaskPlan,
  type VerificationOutcome,
  type VerificationPlan,
} from "./taskRunOutput.js";
import {
  buildVerificationPlan,
  formatVerificationPlanForPrompt,
} from "./verificationPlan.js";
import {
  collectChangedFilesFromEvents,
  findShellCommandEvidence,
  collectShellCommandEvidence,
  collectToolErrorSummaries,
  collectToolResultSummaries,
  collectShellCommandsFromEvents,
  extractToolNameFromEvent,
  hasBlockingToolError,
} from "./taskRunEvidence.js";
import {
  getSequentialMultiAgentAllowedToolNames,
  type SequentialMultiAgentRole,
} from "./sequentialMultiAgentToolPolicy.js";
import type { TaskRunRequest } from "./taskRunTypes.js";

type SequentialStageId =
  | "coordinator-planning"
  | "explorer"
  | "implementer"
  | "verifier"
  | "coordinator-synthesis";

type SequentialStageSummary = {
  label: string;
  summary: string;
};

type SequentialStage = {
  id: SequentialStageId;
  label: string;
  role: SequentialMultiAgentRole;
  buildTask(params: {
    originalTask: string;
    stageSummaries: readonly SequentialStageSummary[];
    taskPlan: TaskPlan | null;
    explorerOutcome: ExplorerOutcome | null;
    implementationOutcome: ImplementationOutcome | null;
    verificationPlan: VerificationPlan | null;
    verifyMode: TaskRunRequest["verifyMode"];
    retryFeedback?: string;
  }): string;
};

type StageEvidenceRequirement = {
  requiredTools: readonly ToolName[];
  message: string;
  expectedCommand?: string;
};

export type ExecuteSequentialMultiAgentRunParams = {
  request: TaskRunRequest;
  initialTaskContext: TaskContextSnapshot;
  contextProvider: TaskContextProvider;
  agent: CodingAgent;
};

const WRITE_TOOL_NAMES: readonly ToolName[] = [
  "apply_patch",
  "replace_range",
  "write_file",
];
const VERIFICATION_TOOL_NAMES: readonly ToolName[] = ["shell"];
const STAGE_EVIDENCE_RETRY_LIMIT = 2;
const STAGE_SUMMARY_LINE_LIMIT = 4;
const STAGE_SUMMARY_CHAR_LIMIT = 480;
const STALE_STAGE_SUMMARY_LINE_LIMIT = 2;
const STALE_STAGE_SUMMARY_CHAR_LIMIT = 220;
const STAGE_PROMPT_LIST_LIMIT = 4;
const STAGE_PROMPT_CHAR_LIMIT = 220;

const sequentialStages: readonly SequentialStage[] = [
  {
    id: "coordinator-planning",
    label: "Coordinator (planning)",
    role: "coordinator",
    buildTask: ({ originalTask, retryFeedback }) =>
      [
        "Sequential multi-agent role: Coordinator (planning).",
        `Original user task: ${originalTask}`,
        "Produce a structured TaskPlan before any implementation work begins.",
        "Return a final artifact shaped like:",
        '{"goal":"...","targetFiles":["path"],"editScope":["..."],"risks":["..."],"explorerTasks":[{"id":"explorer-file-scope","kind":"file-scope","title":"...","instructions":"...","targetPaths":["path"],"status":"pending"}],"verificationTargets":["path or script"],"doneCriteria":["..."]}',
        "Explorer tasks must stay within the fixed kinds file-scope, dependency-scope, and symbol-scope.",
        "If the original task names files or tests, preserve those exact targets in the plan.",
        "Use tools only when they materially improve the plan.",
        "Do not claim edits or verification unless tool results prove them.",
        retryFeedback ? `Retry feedback: ${retryFeedback}` : undefined,
        "Return a concise summary plus the structured artifact.",
      ]
        .filter((line): line is string => !!line)
        .join("\n"),
  },
  {
    id: "explorer",
    label: "Explorer",
    role: "explorer",
    buildTask: ({
      originalTask,
      taskPlan,
      verificationPlan,
      stageSummaries,
      retryFeedback,
    }) =>
      [
        "Sequential multi-agent role: Explorer.",
        `Original user task: ${originalTask}`,
        "Coordinator planning handoff:",
        formatStageSummaryBlock(stageSummaries, ["Coordinator (planning)"]),
        "Structured task plan:",
        formatTaskPlanForPrompt(taskPlan),
        "Verification plan draft:",
        formatVerificationPlanForPrompt(verificationPlan),
        "Return a final artifact shaped like:",
        '{"highConfidenceFiles":["path"],"findings":["..."],"risks":["..."],"verificationHints":["..."],"tasks":[{"id":"explorer-file-scope","kind":"file-scope","title":"...","instructions":"...","targetPaths":["path"],"status":"completed","summary":"..."}]}',
        "Your job in this stage:",
        "- inspect likely relevant files, dependencies, symbols, and risks",
        "- gather evidence that will help the Implementer make the minimum necessary change",
        "- mark the explorer tasks as completed, blocked, or failed with short summaries",
        "Prefer repository, read, and search tools before suggesting edits.",
        "Do not claim that code is fixed or verified unless tool results prove it.",
        retryFeedback ? `Retry feedback: ${retryFeedback}` : undefined,
        "Return a concise summary plus the structured artifact.",
      ]
        .filter((line): line is string => !!line)
        .join("\n\n"),
  },
  {
    id: "implementer",
    label: "Implementer",
    role: "implementer",
    buildTask: ({
      originalTask,
      taskPlan,
      explorerOutcome,
      verificationPlan,
      stageSummaries,
      retryFeedback,
    }) =>
      [
        "Sequential multi-agent role: Implementer.",
        `Original user task: ${originalTask}`,
        "Coordinator and Explorer handoff:",
        formatStageSummaryBlock(stageSummaries, [
          "Coordinator (planning)",
          "Explorer",
        ]),
        "Structured task plan:",
        formatTaskPlanForPrompt(taskPlan),
        "Explorer findings:",
        formatExplorerOutcomeForPrompt(explorerOutcome),
        "Verification plan draft:",
        formatVerificationPlanForPrompt(verificationPlan),
        "Return a final artifact shaped like:",
        '{"plannedEdits":["..."],"actualEdits":["..."],"changedFiles":["path"],"status":"completed|blocked|failed","notes":["..."],"blockedReasons":["..."]}',
        "Your job in this stage:",
        "- make the minimum necessary code changes for the original task",
        "- preserve unrelated behavior",
        "- if approval or tool policy prevents the change, mark status as blocked and explain why",
        "This stage is for doing the edit, not only proposing it.",
        "Use apply_patch or write_file when the task requires a code change.",
        "Do not claim verification unless tool results prove it.",
        retryFeedback ? `Retry feedback: ${retryFeedback}` : undefined,
        "Return a concise summary plus the structured artifact.",
      ]
        .filter((line): line is string => !!line)
        .join("\n\n"),
  },
  {
    id: "verifier",
    label: "Verifier",
    role: "verifier",
    buildTask: ({
      originalTask,
      taskPlan,
      explorerOutcome,
      implementationOutcome,
      verificationPlan,
      verifyMode,
      stageSummaries,
      retryFeedback,
    }) =>
      [
        "Sequential multi-agent role: Verifier.",
        `Original user task: ${originalTask}`,
        "Prior stage handoff:",
        formatStageSummaryBlock(stageSummaries, [
          "Coordinator (planning)",
          "Explorer",
          "Implementer",
        ]),
        "Structured task plan:",
        formatTaskPlanForPrompt(taskPlan),
        "Explorer findings:",
        formatExplorerOutcomeForPrompt(explorerOutcome),
        "Implementation outcome:",
        formatImplementationOutcomeForPrompt(implementationOutcome),
        "Verification plan:",
        formatVerificationPlanForPrompt(verificationPlan),
        `Verification mode: ${verifyMode}`,
        "Return a final artifact shaped like:",
        '{"verdict":"passed|blocked|failed","commands":["..."],"evidence":["..."],"verifiedFiles":["path"],"notes":["..."],"blockedReasons":["..."]}',
        "Your job in this stage:",
        "- validate the workspace against the original task and the Implementer claims",
        "- if the verification plan names a command and shell is allowed, run that focused command now",
        "- if verification is required but no executable command exists, return verdict=blocked with a clear reason",
        "Do not make unrelated edits in this stage.",
        retryFeedback ? `Retry feedback: ${retryFeedback}` : undefined,
        "Return a concise summary plus the structured artifact.",
      ]
        .filter((line): line is string => !!line)
        .join("\n\n"),
  },
  {
    id: "coordinator-synthesis",
    label: "Coordinator (synthesis)",
    role: "coordinator",
    buildTask: ({
      originalTask,
      taskPlan,
      explorerOutcome,
      implementationOutcome,
      verificationPlan,
      stageSummaries,
      retryFeedback,
    }) =>
      [
        "Sequential multi-agent role: Coordinator (synthesis).",
        `Original user task: ${originalTask}`,
        "Prior stage outputs:",
        formatStageSummaryBlock(stageSummaries, [
          "Coordinator (planning)",
          "Explorer",
          "Implementer",
          "Verifier",
        ]),
        "Structured task plan:",
        formatTaskPlanForPrompt(taskPlan),
        "Explorer findings:",
        formatExplorerOutcomeForPrompt(explorerOutcome),
        "Implementation outcome:",
        formatImplementationOutcomeForPrompt(implementationOutcome),
        "Verification plan:",
        formatVerificationPlanForPrompt(verificationPlan),
        "Return a final artifact shaped like:",
        '{"status":"passed|blocked|failed","summary":"...","changedFiles":["path"],"verification":"...","remainingRisks":["..."],"blockingReasons":["..."]}',
        "Your job in this stage:",
        "- synthesize the final result for the user",
        "- be explicit about outcome, verification evidence, and remaining risk",
        "- if the task is blocked or failed, state that clearly instead of sounding successful",
        "Ground the final answer in actual tool evidence from prior stages.",
        retryFeedback ? `Retry feedback: ${retryFeedback}` : undefined,
        "Return a concise summary plus the structured artifact.",
      ]
        .filter((line): line is string => !!line)
        .join("\n\n"),
  },
];

export async function executeSequentialMultiAgentRun(
  params: ExecuteSequentialMultiAgentRunParams,
): Promise<AgentRunResult> {
  const totalMaxSteps = params.request.maxSteps ?? 12;
  const verifyMode = params.request.verifyMode ?? "auto";
  ensureSequentialMultiAgentStepBudget(totalMaxSteps);

  const stageBudgets = allocateSequentialStageBudgets(
    totalMaxSteps,
    sequentialStages.length,
  );
  const stageSummaries: SequentialStageSummary[] = [];
  const artifacts: AgentArtifact[] = [];
  let events = cloneSessionEvents(params.request.priorEvents);
  let taskPlan: TaskPlan | null = null;
  let explorerOutcome: ExplorerOutcome | null = null;
  let implementationOutcome: ImplementationOutcome | null = null;
  let verificationOutcome: VerificationOutcome | null = null;
  let verificationPlan: VerificationPlan | null = null;
  let finalVerdict: RunVerdict | null = null;

  events = appendSystemEvent({
    events,
    onEvent: params.request.onEvent,
    content:
      "Sequential multi-agent orchestration active. Running Coordinator (planning) -> Explorer -> Implementer -> Verifier -> Coordinator (synthesis).",
  });

  for (const [index, stage] of sequentialStages.entries()) {
    if (stage.id === "verifier") {
      verificationPlan = await buildVerificationPlan({
        workspaceRoot: params.request.workspaceRoot,
        task: params.request.task,
        verifyMode,
        focusPath:
          params.request.focusPath ??
          selectStageDefaultFocusPath({
            stageId: "verifier",
            initialPriorityPaths: params.initialTaskContext.priorityPaths,
            taskPlan:
              taskPlan && implementationOutcome?.changedFiles.length
                ? {
                    ...taskPlan,
                    verificationTargets: dedupeStrings([
                      ...taskPlan.verificationTargets,
                      ...implementationOutcome.changedFiles,
                    ]),
                  }
                : taskPlan,
            explorerOutcome,
            verificationPlan,
          }),
        taskPlan:
          taskPlan && implementationOutcome?.changedFiles.length
            ? {
                ...taskPlan,
                verificationTargets: dedupeStrings([
                  ...taskPlan.verificationTargets,
                  ...implementationOutcome.changedFiles,
                ]),
              }
            : taskPlan,
        repositoryContext: params.contextProvider,
      });
    }

    const allowedToolNames = getSequentialMultiAgentAllowedToolNames(stage.role);
    const stageAgent = params.agent.withAllowedTools(allowedToolNames, {
      scopeLabel: stage.label,
    });
    events = appendSystemEvent({
      events,
      onEvent: params.request.onEvent,
      content:
        `Stage ${index + 1}/${sequentialStages.length} starting: ${stage.label}. ` +
        `Stage max steps: ${stageBudgets[index]}. ` +
        `Allowed tools: ${allowedToolNames.join(", ")}.`,
    });

    const stageRepositoryContext = await buildStageRepositoryContext({
      stageId: stage.id,
      request: params.request,
      initialTaskContext: params.initialTaskContext,
      contextProvider: params.contextProvider,
      taskPlan,
      explorerOutcome,
      verificationPlan,
    });
    const evidenceRequirement = getStageEvidenceRequirement({
      stageId: stage.id,
      originalTask: params.request.task,
      verifyMode,
      verificationPlan,
    });
    const stageStartEventCount = events.length;
    let retryFeedback: string | undefined;
    let stageResult: AgentRunResult | null = null;

    for (let attemptIndex = 0; attemptIndex < STAGE_EVIDENCE_RETRY_LIMIT; attemptIndex += 1) {
      const attemptStartEventCount = events.length;
      try {
        stageResult = await stageAgent.run(
          createTaskRunAgentRequest({
            request: params.request,
            repositoryContext: stageRepositoryContext,
            repositoryContextReader: params.contextProvider,
            role: stage.role,
            task: stage.buildTask({
              originalTask: params.request.task,
              stageSummaries,
              taskPlan,
              explorerOutcome,
              implementationOutcome,
              verificationPlan,
              verifyMode,
              retryFeedback,
            }),
            initialEvents: events,
            maxSteps: stageBudgets[index],
          }),
        );
      } catch (error) {
        throw wrapSequentialStageError({
          stageLabel: stage.label,
          error,
          fallbackEvents: events,
          onEvent: params.request.onEvent,
        });
      }

      const missingEvidenceMessage = evaluateMissingStageEvidence({
        requirement: evidenceRequirement,
        attemptEvents: stageResult.events.slice(attemptStartEventCount),
      });
      if (!missingEvidenceMessage) {
        break;
      }

      if (attemptIndex === STAGE_EVIDENCE_RETRY_LIMIT - 1) {
        throw createMissingStageEvidenceError({
          stageLabel: stage.label,
          detail: missingEvidenceMessage,
          events: stageResult.events,
          onEvent: params.request.onEvent,
        });
      }

      events = appendSystemEvent({
        events: stageResult.events,
        onEvent: params.request.onEvent,
        content:
          `Stage ${index + 1}/${sequentialStages.length} requires another pass: ${stage.label}.\n` +
          `Reason: ${missingEvidenceMessage}`,
      });
      retryFeedback = missingEvidenceMessage;
    }

    if (!stageResult) {
      throw new Error(`Stage ${stage.label} did not produce a result.`);
    }

    events = stageResult.events;
    const stageEvents = stageResult.events.slice(stageStartEventCount);
    stageSummaries.push({
      label: stage.label,
      summary: compactSequentialStageSummaryForPrompt(stageResult.finalSummary),
    });

    switch (stage.id) {
      case "coordinator-planning": {
        taskPlan = coerceTaskPlanArtifact(
          stageResult.finalArtifact,
          params.request.task,
        );
        verificationPlan = await buildVerificationPlan({
          workspaceRoot: params.request.workspaceRoot,
          task: params.request.task,
          verifyMode,
          focusPath:
            params.request.focusPath ??
            selectStageDefaultFocusPath({
              stageId: "verifier",
              initialPriorityPaths: params.initialTaskContext.priorityPaths,
              taskPlan,
              explorerOutcome,
              verificationPlan,
            }),
          taskPlan,
          repositoryContext: params.contextProvider,
        });
        artifacts.push(
          createAgentArtifact({
            stage,
            type: "task-plan",
            summary: stageResult.finalSummary,
            data: taskPlan,
          }),
        );
        break;
      }
      case "explorer": {
        explorerOutcome = coerceExplorerOutcomeArtifact(
          stageResult.finalArtifact,
          taskPlan ?? coerceTaskPlanArtifact(null, params.request.task),
          stageResult.finalSummary,
        );
        artifacts.push(
          createAgentArtifact({
            stage,
            type: "explorer-findings",
            summary: stageResult.finalSummary,
            data: explorerOutcome,
          }),
        );
        break;
      }
      case "implementer": {
        implementationOutcome = coerceImplementationOutcomeArtifact(
          stageResult.finalArtifact,
          taskPlan ?? coerceTaskPlanArtifact(null, params.request.task),
          stageResult.finalSummary,
          {
            changedFiles: collectChangedFilesFromEvents(
              stageEvents,
              params.request.workspaceRoot,
            ),
            blocked: hasBlockingToolError(stageEvents),
            allowNoEditCompletion: !taskLikelyRequiresEdit(params.request.task),
            actualEdits: buildImplementationEvidenceLines(
              stageEvents,
              params.request.workspaceRoot,
            ),
            notes: buildImplementationEvidenceNotes(
              stageEvents,
              params.request.workspaceRoot,
            ),
            blockedReasons: collectToolErrorSummaries(stageEvents, [
              "apply_patch",
              "replace_range",
              "write_file",
            ]),
          },
        );
        artifacts.push(
          createAgentArtifact({
            stage,
            type: "implementation-result",
            summary: stageResult.finalSummary,
            data: implementationOutcome,
          }),
        );
        break;
      }
      case "verifier": {
        const selectedVerificationCommand =
          verificationPlan?.selectedCommand?.command ?? null;
        const selectedVerificationEvidence =
          selectedVerificationCommand
            ? findShellCommandEvidence(stageEvents, selectedVerificationCommand)
            : null;
        const shellEvidence = collectShellCommandEvidence(stageEvents);
        const missingSelectedVerificationCommand =
          !!selectedVerificationCommand &&
          !selectedVerificationEvidence &&
          shellEvidence.length > 0;
        verificationOutcome = coerceVerificationOutcomeArtifact(
          stageResult.finalArtifact,
          stageResult.finalSummary,
          {
            commands: collectShellCommandsFromEvents(stageEvents),
            blocked:
              hasBlockingToolError(stageEvents) ||
              (verifyMode === "required" &&
                !verificationPlan?.selectedCommand) ||
              missingSelectedVerificationCommand,
            failed:
              !!selectedVerificationEvidence &&
              !selectedVerificationEvidence.ok,
            evidence: buildVerificationEvidenceLines({
              events: stageEvents,
              verificationPlan,
              verifyMode,
            }),
            verifiedFiles: resolveVerifiedFiles({
              events: stageEvents,
              verificationPlan,
              taskPlan,
              implementationOutcome,
            }),
            blockedReasons: dedupeStrings([
              ...collectToolErrorSummaries(stageEvents, ["shell"]),
              ...(missingSelectedVerificationCommand &&
              selectedVerificationCommand
                ? [
                    `Planned verification command was not executed: ${selectedVerificationCommand}`,
                  ]
                : []),
            ]),
          },
        );
        artifacts.push(
          createAgentArtifact({
            stage,
            type: "verification-result",
            summary: stageResult.finalSummary,
            data: verificationOutcome,
          }),
        );
        break;
      }
      case "coordinator-synthesis": {
        finalVerdict = buildCanonicalRunVerdict({
          summary: stageResult.finalSummary,
          stageArtifact: stageResult.finalArtifact,
          taskPlan,
          explorerOutcome,
          implementationOutcome,
          verificationOutcome,
          verificationPlan,
        });
        break;
      }
    }

    events = appendSystemEvent({
      events,
      onEvent: params.request.onEvent,
      content:
        `Stage ${index + 1}/${sequentialStages.length} completed: ${stage.label}.\n` +
        `Summary:\n${stageResult.finalSummary}`,
    });
  }

  events = appendSystemEvent({
    events,
    onEvent: params.request.onEvent,
    content: "Sequential multi-agent orchestration completed.",
  });

  const structuredOutput = {
    ...createEmptyTaskRunStructuredOutput(),
    plan: taskPlan,
    artifacts,
    verificationPlan,
    finalVerdict:
      finalVerdict ??
      buildCanonicalRunVerdict({
        summary: stageSummaries.at(-1)?.summary ?? "Sequential multi-agent run completed.",
        stageArtifact: null,
        taskPlan,
        explorerOutcome,
        implementationOutcome,
        verificationOutcome,
        verificationPlan,
      }),
  };

  return {
    finalSummary: buildSequentialMultiAgentFinalSummary(
      params.request.task,
      structuredOutput.finalVerdict,
    ),
    events,
    finalArtifact: structuredOutput,
  };
}

function ensureSequentialMultiAgentStepBudget(totalMaxSteps: number): void {
  if (totalMaxSteps < sequentialStages.length) {
    throw new Error(
      `Sequential multi-agent mode requires maxSteps >= ${sequentialStages.length} so each stage can run at least once.`,
    );
  }
}

function allocateSequentialStageBudgets(
  totalMaxSteps: number,
  stageCount: number,
): number[] {
  const budgets = new Array<number>(stageCount).fill(1);
  let remaining = totalMaxSteps - stageCount;
  const guaranteedBonusOrder = [2, 3, 2];
  const priorityOrder = [2, 3, 1, 4, 0];

  for (const budgetIndex of guaranteedBonusOrder) {
    if (remaining <= 0) {
      return budgets;
    }

    budgets[budgetIndex] += 1;
    remaining -= 1;
  }

  let priorityIndex = 0;

  while (remaining > 0) {
    const budgetIndex = priorityOrder[priorityIndex % priorityOrder.length];
    budgets[budgetIndex] += 1;
    remaining -= 1;
    priorityIndex += 1;
  }

  return budgets;
}

function buildSequentialMultiAgentFinalSummary(
  originalTask: string,
  verdict: RunVerdict | null,
): string {
  if (!verdict) {
    return [
      "Sequential multi-agent run completed.",
      `Original task: ${originalTask}`,
    ].join("\n");
  }

  return [
    `Sequential multi-agent run ${verdict.status}.`,
    `Original task: ${originalTask}`,
    `Summary: ${verdict.summary}`,
    `Changed files: ${verdict.changedFiles.join(", ") || "(none)"}`,
    `Verification: ${verdict.verification}`,
    verdict.remainingRisks.length > 0
      ? `Remaining risks: ${verdict.remainingRisks.join(" | ")}`
      : "Remaining risks: (none)",
    verdict.blockingReasons.length > 0
      ? `Blocking reasons: ${verdict.blockingReasons.join(" | ")}`
      : undefined,
  ]
    .filter((line): line is string => !!line)
    .join("\n");
}

function wrapSequentialStageError(params: {
  stageLabel: string;
  error: unknown;
  fallbackEvents: readonly SessionEvent[];
  onEvent?: (event: SessionEvent) => void;
}): AgentRunError {
  const baseEvents =
    params.error instanceof AgentRunError
      ? params.error.events
      : [...params.fallbackEvents];
  const failedEvents = appendSystemEvent({
    events: baseEvents,
    onEvent: params.onEvent,
    content: `Sequential multi-agent stage failed: ${params.stageLabel}.`,
  });
  const detail =
    params.error instanceof Error ? params.error.message : "Unknown error.";

  return new AgentRunError(
    `${params.stageLabel} stage failed: ${detail}`,
    failedEvents,
    undefined,
    undefined,
    { cause: params.error },
  );
}

function createMissingStageEvidenceError(params: {
  stageLabel: string;
  detail: string;
  events: readonly SessionEvent[];
  onEvent?: (event: SessionEvent) => void;
}): AgentRunError {
  const failedEvents = appendSystemEvent({
    events: params.events,
    onEvent: params.onEvent,
    content:
      `Sequential multi-agent stage failed evidence check: ${params.stageLabel}.\n` +
      `Reason: ${params.detail}`,
  });

  return new AgentRunError(
    `${params.stageLabel} stage failed: ${params.detail}`,
    failedEvents,
  );
}

function appendSystemEvent(params: {
  events: readonly SessionEvent[];
  content: string;
  onEvent?: (event: SessionEvent) => void;
}): SessionEvent[] {
  const event: SessionEvent = {
    timestamp: new Date().toISOString(),
    role: "system",
    content: params.content,
  };
  const nextEvents = [...params.events, event];
  params.onEvent?.(event);
  return nextEvents;
}

function cloneSessionEvents(
  events: readonly SessionEvent[] | undefined,
): SessionEvent[] {
  return events?.map((event) => ({ ...event })) ?? [];
}

function formatStageSummaryBlock(
  stageSummaries: readonly SequentialStageSummary[],
  labels: readonly string[],
): string {
  const filtered = labels
    .map((label) => stageSummaries.find((summary) => summary.label === label))
    .filter((summary): summary is SequentialStageSummary => summary !== undefined);

  if (filtered.length === 0) {
    return "(none)";
  }

  return filtered
    .map((summary, index) => {
      const isStale = index < filtered.length - 1;
      return `${summary.label}:\n${compactSequentialStageSummaryForPrompt(summary.summary, {
        stale: isStale,
      })}`;
    })
    .join("\n\n");
}

export function compactSequentialStageSummaryForPrompt(
  summary: string,
  options: { stale?: boolean } = {},
): string {
  const lines = summary
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) {
    return "(none)";
  }

  const selectedLines = selectPreferredStageSummaryLines(lines);
  const lineLimit = options.stale
    ? STALE_STAGE_SUMMARY_LINE_LIMIT
    : STAGE_SUMMARY_LINE_LIMIT;
  const charLimit = options.stale
    ? STALE_STAGE_SUMMARY_CHAR_LIMIT
    : STAGE_SUMMARY_CHAR_LIMIT;

  return compactLinesForPrompt(selectedLines, lineLimit, charLimit);
}

function selectPreferredStageSummaryLines(
  lines: readonly string[],
): readonly string[] {
  const orderedPatterns = [
    /^Summary:/i,
    /^Verification:/i,
    /^Changed files:/i,
    /^Blocking reasons:/i,
    /^Remaining risks:/i,
    /^Sequential multi-agent run /i,
    /^Original task:/i,
  ];
  const selectedLines: string[] = [];

  for (const pattern of orderedPatterns) {
    const matchedLine = lines.find((line) => pattern.test(line));
    if (matchedLine) {
      selectedLines.push(matchedLine);
    }
  }

  if (selectedLines.length > 0) {
    return selectedLines;
  }

  return [lines[0] ?? "(none)"];
}

function getStageEvidenceRequirement(params: {
  stageId: SequentialStageId;
  originalTask: string;
  verifyMode: TaskRunRequest["verifyMode"];
  verificationPlan: VerificationPlan | null;
}): StageEvidenceRequirement | null {
  if (params.stageId === "implementer" && taskLikelyRequiresEdit(params.originalTask)) {
    return {
      requiredTools: WRITE_TOOL_NAMES,
      message:
        "The Implementer finished without any write-tool evidence. Use apply_patch or write_file to make the minimum necessary code change now, or explicitly explain that tool evidence proved the task was already complete or blocked.",
    };
  }

  if (
    params.stageId === "verifier" &&
    params.verifyMode !== "off" &&
    taskLikelyRequiresVerification(params.originalTask) &&
    params.verificationPlan?.selectedCommand
  ) {
    return {
      requiredTools: VERIFICATION_TOOL_NAMES,
      message:
        `The Verifier finished without evidence for the planned verification command (${params.verificationPlan.selectedCommand.command}). Run that exact command now, or explicitly explain that tool evidence proved verification was blocked.`,
      expectedCommand: params.verificationPlan.selectedCommand.command,
    };
  }

  return null;
}

function evaluateMissingStageEvidence(params: {
  requirement: StageEvidenceRequirement | null;
  attemptEvents: readonly SessionEvent[];
}): string | null {
  if (!params.requirement) {
    return null;
  }

  if (params.requirement.expectedCommand) {
    return findShellCommandEvidence(
      params.attemptEvents,
      params.requirement.expectedCommand,
    )
      ? null
      : params.requirement.message;
  }

  const usedToolNames = collectUsedToolNames(params.attemptEvents);
  const satisfied = params.requirement.requiredTools.some((toolName) =>
    usedToolNames.has(toolName)
  );

  return satisfied ? null : params.requirement.message;
}

function collectUsedToolNames(
  events: readonly SessionEvent[],
): ReadonlySet<ToolName> {
  const toolNames = new Set<ToolName>();

  for (const event of events) {
    const toolName = extractToolNameFromEvent(event);
    if (!toolName) {
      continue;
    }

    toolNames.add(toolName);
  }

  return toolNames;
}

function taskLikelyRequiresEdit(task: string): boolean {
  return /\b(fix|patch|change|edit|update|modify|rewrite|implement|refactor)\b/i
    .test(task);
}

function taskLikelyRequiresVerification(task: string): boolean {
  const sanitizedTask = task.replace(/\b[\w.-]+\.[a-z0-9]+\b/gi, " ");
  const hasExplicitVerificationVerb =
    /\b(run|verify|verification|validate|check|assert|build|typecheck|smoke)\b/i
      .test(sanitizedTask);
  const mentionsTestOutcome =
    /\btest(?:s)?\b/i.test(sanitizedTask) &&
    /\b(run|pass|result|failing|fails|failure|verify|verified)\b/i.test(
      sanitizedTask,
    );
  const editLikelyNeedsProof =
    taskLikelyRequiresEdit(task) &&
    /\b(bug|failing|fails|failure|regression|issue)\b/i.test(sanitizedTask);

  return hasExplicitVerificationVerb || mentionsTestOutcome || editLikelyNeedsProof;
}

function createAgentArtifact(params: {
  stage: SequentialStage;
  type: AgentArtifactType;
  summary: string;
  data: AgentArtifact["data"];
}): AgentArtifact {
  return {
    stageId: params.stage.id,
    stageLabel: params.stage.label,
    role: params.stage.role,
    type: params.type,
    summary: params.summary,
    data: params.data,
  };
}

async function buildStageRepositoryContext(params: {
  stageId: SequentialStageId;
  request: TaskRunRequest;
  initialTaskContext: TaskContextSnapshot;
  contextProvider: TaskContextProvider;
  taskPlan: TaskPlan | null;
  explorerOutcome: ExplorerOutcome | null;
  verificationPlan: VerificationPlan | null;
}): Promise<string> {
  if (params.stageId === "coordinator-planning") {
    return params.initialTaskContext.prompt;
  }

  const priorityPaths = resolveStagePriorityPaths({
    initialPriorityPaths: params.initialTaskContext.priorityPaths,
    taskPlan: params.taskPlan,
    explorerOutcome: params.explorerOutcome,
    verificationPlan: params.verificationPlan,
    stageId: params.stageId,
  });
  const taskContext = await params.contextProvider.buildTaskContext({
    task: params.request.task,
    focusPath:
      params.request.focusPath ??
      selectStageDefaultFocusPath({
        stageId: params.stageId,
        initialPriorityPaths: params.initialTaskContext.priorityPaths,
        taskPlan: params.taskPlan,
        explorerOutcome: params.explorerOutcome,
        verificationPlan: params.verificationPlan,
      }) ??
      priorityPaths[0],
    disableFocusProjectBias: params.request.disableFocusProjectBias,
    forceRefresh: false,
    priorityPaths,
  });

  return taskContext.prompt;
}

function resolveStagePriorityPaths(params: {
  initialPriorityPaths: readonly string[];
  taskPlan: TaskPlan | null;
  explorerOutcome: ExplorerOutcome | null;
  verificationPlan: VerificationPlan | null;
  stageId: SequentialStageId;
}): readonly string[] {
  const priorityPaths = new Set<string>(params.initialPriorityPaths);

  for (const path of params.taskPlan?.targetFiles ?? []) {
    priorityPaths.add(path);
  }

  if (params.stageId !== "explorer") {
    for (const path of params.explorerOutcome?.highConfidenceFiles ?? []) {
      priorityPaths.add(path);
    }
  }

  if (params.stageId === "verifier" || params.stageId === "coordinator-synthesis") {
    for (const path of params.verificationPlan?.targetFiles ?? []) {
      priorityPaths.add(path);
    }
  }

  return prioritizeStageContextPaths([...priorityPaths], params.stageId);
}

export function selectStageDefaultFocusPath(params: {
  stageId: SequentialStageId;
  initialPriorityPaths: readonly string[];
  taskPlan: TaskPlan | null;
  explorerOutcome: ExplorerOutcome | null;
  verificationPlan: VerificationPlan | null;
}): string | undefined {
  return resolveStagePriorityPaths(params)[0];
}

export function prioritizeStageContextPaths(
  paths: readonly string[],
  stageId: SequentialStageId,
): readonly string[] {
  return paths
    .map((path, index) => ({
      path,
      index,
      score: getStagePriorityScore(path, stageId),
    }))
    .sort((left, right) => left.score - right.score || left.index - right.index)
    .map((entry) => entry.path);
}

function getStagePriorityScore(
  path: string,
  stageId: SequentialStageId,
): number {
  const pathKind = classifyStagePriorityPathKind(path);

  if (stageId === "verifier" || stageId === "coordinator-synthesis") {
    switch (pathKind) {
      case "test":
        return 0;
      case "source":
        return 1;
      case "other":
        return 2;
      case "doc":
        return 3;
    }
  }

  switch (pathKind) {
    case "source":
      return 0;
    case "test":
      return 1;
    case "other":
      return 2;
    case "doc":
      return 3;
  }
}

function classifyStagePriorityPathKind(
  path: string,
): "source" | "test" | "doc" | "other" {
  const normalizedPath = path.replace(/\\/g, "/");
  if (isLikelyVerificationTargetPath(normalizedPath)) {
    return "test";
  }

  if (/\.(?:md|txt|rst|adoc)$/i.test(normalizedPath)) {
    return "doc";
  }

  if (/\.(?:js|jsx|ts|tsx|py|go|rs|java|c|cc|cpp|h|hpp)$/i.test(normalizedPath)) {
    return "source";
  }

  return "other";
}

function isLikelyVerificationTargetPath(path: string): boolean {
  return /(?:^|\/)(?:test|tests|spec|specs)\b|(?:^|\/).+\.(?:test|spec)\.[^.]+$/i
    .test(path);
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

function buildImplementationEvidenceNotes(
  events: readonly SessionEvent[],
  workspaceRoot?: string,
): readonly string[] {
  const evidenceLines = buildImplementationEvidenceLines(events, workspaceRoot);
  return evidenceLines.length > 0 ? evidenceLines : [];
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
  taskPlan: TaskPlan | null;
  implementationOutcome: ImplementationOutcome | null;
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

  return dedupeStrings(
    params.verificationPlan?.targetFiles ??
      params.taskPlan?.verificationTargets ??
      params.implementationOutcome?.changedFiles ??
      [],
  );
}

export function buildCanonicalRunVerdict(params: {
  summary: string;
  stageArtifact: unknown;
  taskPlan: TaskPlan | null;
  explorerOutcome: ExplorerOutcome | null;
  implementationOutcome: ImplementationOutcome | null;
  verificationOutcome: VerificationOutcome | null;
  verificationPlan: VerificationPlan | null;
}): RunVerdict {
  const computedStatus = resolveCanonicalRunVerdictStatus(params);
  const changedFiles = params.implementationOutcome?.changedFiles ?? [];
  const remainingRisks = dedupeStrings([
    ...(params.taskPlan?.risks ?? []),
    ...(params.explorerOutcome?.risks ?? []),
  ]);
  const blockingReasons = dedupeStrings([
    ...(params.implementationOutcome?.blockedReasons ?? []),
    ...(params.verificationOutcome?.blockedReasons ?? []),
    ...(params.verificationPlan?.blocking &&
    !params.verificationPlan.selectedCommand
      ? [params.verificationPlan.summary]
      : []),
  ]);
  const verificationSummary = params.verificationOutcome
    ? [
        `Verdict=${params.verificationOutcome.verdict}`,
        params.verificationOutcome.commands.length > 0
          ? `Commands=${params.verificationOutcome.commands.join(" | ")}`
          : null,
        params.verificationOutcome.evidence.length > 0
          ? `Evidence=${params.verificationOutcome.evidence.join(" | ")}`
          : null,
      ]
        .filter((entry): entry is string => !!entry)
        .join(" ; ")
    : params.verificationPlan?.summary ?? "Verification was not summarized.";
  const requestedVerdict = coerceRunVerdictArtifact(params.stageArtifact, params.summary, {
    changedFiles,
    verificationSummary,
    remainingRisks:
      computedStatus === "passed" ? [] : remainingRisks,
    blockingReasons,
    defaultStatus: computedStatus,
  });
  const summary =
    isRunVerdictSummaryAligned({
      status: computedStatus,
      summary: requestedVerdict.summary,
      changedFiles,
    })
      ? requestedVerdict.summary
      : buildEvidenceAlignedRunVerdictSummary({
          status: computedStatus,
          changedFiles,
          blockingReasons,
          verificationOutcome: params.verificationOutcome,
        });

  return {
    ...requestedVerdict,
    status: computedStatus,
    summary,
    changedFiles,
    verification: verificationSummary,
    remainingRisks:
      computedStatus === "passed" ? [] : remainingRisks,
    blockingReasons,
  };
}

function resolveCanonicalRunVerdictStatus(params: {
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

function buildEvidenceAlignedRunVerdictSummary(params: {
  status: RunVerdict["status"];
  changedFiles: readonly string[];
  blockingReasons: readonly string[];
  verificationOutcome: VerificationOutcome | null;
}): string {
  switch (params.status) {
    case "passed":
      return params.changedFiles.length > 0
        ? "The requested changes were completed and verification passed."
        : "The workspace already satisfied the requested change, and verification passed without additional edits.";
    case "blocked":
      return params.blockingReasons[0] ??
        "The task is blocked by the current tool or verification constraints.";
    case "failed":
      return params.verificationOutcome?.verdict === "failed"
        ? "The requested work did not pass verification."
        : "The requested work could not be completed from the available tool evidence.";
  }
}

function isRunVerdictSummaryAligned(params: {
  status: RunVerdict["status"];
  summary: string;
  changedFiles: readonly string[];
}): boolean {
  const soundsSuccessful = /\b(success|succeeded|passed|fixed|completed)\b/i.test(params.summary);
  const claimsWorkspaceChangeWithoutEvidence =
    params.changedFiles.length === 0 &&
    summaryClaimsWorkspaceWasChanged(params.summary);

  switch (params.status) {
    case "passed":
      if (claimsWorkspaceChangeWithoutEvidence) {
        return false;
      }

      return !/\b(blocked|failed|failure|error|denied|not allowed|unable|could not|couldn't|did not)\b/i
        .test(params.summary) &&
        !/\bnot run\b/i.test(params.summary);
    case "blocked":
      return !soundsSuccessful &&
        !claimsWorkspaceChangeWithoutEvidence &&
        /\b(blocked|deny|denied|not allowed|required verification|not executed)\b/i
          .test(params.summary);
    case "failed":
      return !soundsSuccessful &&
        !claimsWorkspaceChangeWithoutEvidence &&
        /\b(failed|failure|error|unable|did not)\b/i.test(params.summary);
  }
}

function summaryClaimsWorkspaceWasChanged(summary: string): boolean {
  return /\b(fix|fixed|patch|patched|change|changed|update|updated|modify|modified|repair|repaired|implement|implemented|refactor|refactored)\b/i
    .test(summary);
}

function formatTaskPlanForPrompt(taskPlan: TaskPlan | null): string {
  if (!taskPlan) {
    return "(none)";
  }

  return [
    `Goal: ${compactPromptTextValue(taskPlan.goal)}`,
    `Target files: ${compactPromptValueList(taskPlan.targetFiles, {
      separator: ", ",
    })}`,
    `Edit scope: ${compactPromptValueList(taskPlan.editScope)}`,
    `Risks: ${compactPromptValueList(taskPlan.risks)}`,
    `Explorer tasks: ${compactPromptValueList(
      taskPlan.explorerTasks.map((task) => `${task.kind}:${task.title}`),
    )}`,
    `Verification targets: ${compactPromptValueList(taskPlan.verificationTargets, {
      separator: ", ",
    })}`,
    `Done criteria: ${compactPromptValueList(taskPlan.doneCriteria)}`,
  ].join("\n");
}

function formatExplorerOutcomeForPrompt(
  outcome: ExplorerOutcome | null,
): string {
  if (!outcome) {
    return "(none)";
  }

  return [
    `High-confidence files: ${compactPromptValueList(outcome.highConfidenceFiles, {
      separator: ", ",
    })}`,
    `Findings: ${compactPromptValueList(outcome.findings)}`,
    `Risks: ${compactPromptValueList(outcome.risks)}`,
    `Verification hints: ${compactPromptValueList(outcome.verificationHints, {
      separator: ", ",
    })}`,
  ].join("\n");
}

function formatImplementationOutcomeForPrompt(
  outcome: ImplementationOutcome | null,
): string {
  if (!outcome) {
    return "(none)";
  }

  return [
    `Status: ${outcome.status}`,
    `Planned edits: ${compactPromptValueList(outcome.plannedEdits)}`,
    `Actual edits: ${compactPromptValueList(outcome.actualEdits)}`,
    `Changed files: ${compactPromptValueList(outcome.changedFiles, {
      separator: ", ",
    })}`,
    `Blocked reasons: ${compactPromptValueList(outcome.blockedReasons)}`,
  ].join("\n");
}

function compactPromptValueList(
  values: readonly string[],
  options: {
    separator?: string;
  } = {},
): string {
  const compactedValues = values
    .map((value) => compactPromptTextValue(value))
    .filter((value) => value.length > 0);

  if (compactedValues.length === 0) {
    return "(none)";
  }

  const separator = options.separator ?? " | ";
  const selectedValues = compactedValues.slice(0, STAGE_PROMPT_LIST_LIMIT);
  let result = selectedValues.join(separator);

  if (compactedValues.length > selectedValues.length) {
    result = `${result}${separator}... [truncated]`;
  }

  if (result.length > STAGE_PROMPT_CHAR_LIMIT) {
    return `${result.slice(0, STAGE_PROMPT_CHAR_LIMIT)}... [truncated]`;
  }

  return result;
}

function compactPromptTextValue(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length <= STAGE_PROMPT_CHAR_LIMIT) {
    return trimmed;
  }

  return `${trimmed.slice(0, STAGE_PROMPT_CHAR_LIMIT)}... [truncated]`;
}

function compactLinesForPrompt(
  lines: readonly string[],
  lineLimit: number,
  charLimit: number,
): string {
  const selectedLines = lines.slice(0, lineLimit);
  let result = selectedLines.join("\n");
  let truncated = lines.length > selectedLines.length;

  if (result.length > charLimit) {
    result = result.slice(0, charLimit);
    truncated = true;
  }

  if (truncated) {
    return `${result}\n... [truncated]`;
  }

  return result;
}

function dedupeStrings(values: readonly string[]): readonly string[] {
  return [...new Set(values.filter((value) => value.trim().length > 0))];
}
