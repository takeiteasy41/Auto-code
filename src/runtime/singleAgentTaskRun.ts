import type { AgentRunResult } from "../core/agentTypes.js";
import type { TaskContextProvider } from "../context/taskContextProvider.js";
import {
  createEmptyTaskRunStructuredOutput,
  type RunVerdict,
} from "./taskRunOutput.js";
import {
  collectShellCommandEvidence,
  collectChangedFilesFromEvents,
  findShellCommandEvidence,
  hasBlockingToolError,
  hasWorkspaceWriteEvidence,
  type ShellCommandEvidence,
} from "./taskRunEvidence.js";
import { extractStrictVerificationCommandUnit } from "./verificationLikeShellCommand.js";
import type { TaskRunRequest } from "./taskRunTypes.js";
import { buildVerificationPlan } from "./verificationPlan.js";
import { toTaskRunStepCounts } from "./taskRunTelemetry.js";

export async function finalizeSingleAgentRun(
  params: {
    request: TaskRunRequest;
    result: AgentRunResult;
    contextProvider: TaskContextProvider;
  },
): Promise<AgentRunResult> {
  const verifyMode = params.request.verifyMode ?? "auto";
  const hasWriteEvidence = hasWorkspaceWriteEvidence(
    params.result.events,
    params.request.workspaceRoot,
  );
  const taskRequiresWorkspaceChange = taskImpliesWorkspaceChange(
    params.request.task,
  );
  const finalSummaryClaimsWorkspaceChange = summaryClaimsWorkspaceChange(
    params.result.finalSummary,
  );
  const shouldEnforceVerification =
    verifyMode === "required" ||
    (
      verifyMode === "auto" &&
      (
        hasWriteEvidence ||
        taskRequiresWorkspaceChange ||
        finalSummaryClaimsWorkspaceChange
      )
    );

  if (!shouldEnforceVerification) {
    return params.result;
  }

  const verificationPlan = await buildVerificationPlan({
    workspaceRoot: params.request.workspaceRoot,
    task: params.request.task,
    verifyMode,
    focusPath: params.request.focusPath,
    taskPlan: null,
    repositoryContext: params.contextProvider,
  });
  const finalVerdict = buildSingleAgentVerificationVerdict({
    task: params.request.task,
    result: params.result,
    verificationPlan,
    enforcePlannedCommand: verifyMode === "required" ||
      verificationPlan.selectedCommand !== null,
    hasWriteEvidence,
    taskRequiresWorkspaceChange,
    finalSummaryClaimsWorkspaceChange,
  });
  const structuredOutput = {
    ...createEmptyTaskRunStructuredOutput(),
    verificationPlan,
    finalVerdict,
    stepCounts: toTaskRunStepCounts(params.result.stepTelemetry),
  };

  return {
    ...params.result,
    finalSummary: buildSingleAgentFinalSummary(params.request.task, finalVerdict),
    finalArtifact: structuredOutput,
  };
}

function buildSingleAgentVerificationVerdict(params: {
  task: string;
  result: AgentRunResult;
  verificationPlan: Awaited<ReturnType<typeof buildVerificationPlan>>;
  enforcePlannedCommand: boolean;
  hasWriteEvidence: boolean;
  taskRequiresWorkspaceChange: boolean;
  finalSummaryClaimsWorkspaceChange: boolean;
}): RunVerdict {
  const changedFiles = collectChangedFilesFromEvents(params.result.events);
  const blockingReasons: string[] = [];

  if (hasBlockingToolError(params.result.events)) {
    blockingReasons.push(
      "A required tool action was denied by the current approval mode.",
    );
  }

  if (!params.verificationPlan.selectedCommand && params.enforcePlannedCommand) {
    blockingReasons.push(params.verificationPlan.summary);
    return {
      status: "blocked",
      summary: params.verificationPlan.summary,
      changedFiles,
      verification: "Required verification could not be planned.",
      remainingRisks: [
        "The single-agent run did not satisfy required verification.",
      ],
      blockingReasons,
    };
  }

  const selectedCommand = params.verificationPlan.selectedCommand?.command ?? null;
  const commandEvidence = findSingleAgentVerificationEvidence({
    events: params.result.events,
    selectedCommand,
    enforcePlannedCommand: params.enforcePlannedCommand,
  });
  const verificationTarget = selectedCommand ?? "any shell verification command";
  const missingExpectedWriteEvidence =
    (params.taskRequiresWorkspaceChange ||
      params.finalSummaryClaimsWorkspaceChange) &&
    !params.hasWriteEvidence &&
    !hasVerifiedNoEditCompletion({
      summary: params.result.finalSummary,
      commandEvidence,
    });

  if (blockingReasons.length > 0) {
    return {
      status: "blocked",
      summary: blockingReasons[0],
      changedFiles,
      verification:
        commandEvidence?.ok
          ? `Verification ran, but the run is still blocked: ${verificationTarget}`
          : `Verification could not complete cleanly: ${verificationTarget}`,
      remainingRisks: [
        "The single-agent run did not satisfy required verification.",
      ],
      blockingReasons,
    };
  }

  if (missingExpectedWriteEvidence) {
    return {
      status: "blocked",
      summary:
        "Task appears to require a workspace change, but no write-tool evidence was produced.",
      changedFiles,
      verification: commandEvidence
        ? `Verification evidence was present, but no write-tool evidence supports the claimed fix: ${commandEvidence.command}`
        : "Missing write-tool evidence and shell verification for a change-oriented task.",
      remainingRisks: [
        "The single-agent run did not prove that the requested code change was made.",
      ],
      blockingReasons: [
        "Task appears to require a workspace change, but no write-tool evidence was produced.",
      ],
    };
  }

  if (!commandEvidence) {
    return {
      status: "blocked",
      summary: selectedCommand
        ? `Required verification command was not executed: ${selectedCommand}`
        : "Workspace changes were made without shell verification evidence.",
      changedFiles,
      verification: selectedCommand
        ? `Missing required verification command: ${selectedCommand}`
        : "Missing shell verification after workspace changes.",
      remainingRisks: [
        "The single-agent run did not satisfy required verification.",
      ],
      blockingReasons: [
        selectedCommand
          ? `Required verification command was not executed: ${selectedCommand}`
          : "Workspace changes were made without shell verification evidence.",
      ],
    };
  }

  if (!commandEvidence.ok) {
    return {
      status: "failed",
      summary: `Verification command failed: ${commandEvidence.command}`,
      changedFiles,
      verification: `Verification command failed: ${commandEvidence.command}`,
      remainingRisks: [
        "The single-agent run did not satisfy required verification.",
      ],
      blockingReasons: [],
    };
  }

  return {
    status: "passed",
    summary: `Verification command succeeded: ${commandEvidence.command}`,
    changedFiles,
    verification: `Verification command succeeded: ${commandEvidence.command}`,
    remainingRisks: [],
    blockingReasons: [],
  };
}

function taskImpliesWorkspaceChange(task: string): boolean {
  const sanitizedTask = task.replace(/\b[\w.-]+\.[a-z0-9]+\b/gi, " ");
  if (
    /\b(read[-\s]?only|no code changes?|no edits?|do not (?:edit|modify|change|write))\b/i
      .test(sanitizedTask)
  ) {
    return false;
  }

  return /\b(fix|patch|change|edit|update|modify|rewrite|implement|refactor|repair)\b/i
    .test(sanitizedTask) ||
    /\b(add|make|allow|support|enable|introduce|handle|accept|permit|remove|prevent|ensure|avoid)\b/i
    .test(sanitizedTask);
}

function summaryClaimsWorkspaceChange(summary: string): boolean {
  const sanitizedSummary = summary.replace(/\b[\w.-]+\.[a-z0-9]+\b/gi, " ");
  if (
    /\b(no code changes? (?:were )?(?:required|needed|made)|no edits? (?:were )?(?:required|needed|made)|without code changes?|read[-\s]?only|already (?:satisfied|passes|works))\b/i
      .test(sanitizedSummary)
  ) {
    return false;
  }

  return /\b(fixed|patched|changed|updated|modified|rewrote|implemented|refactored|repaired|added|removed|allowed|enabled|supported|introduced|handled|accepted|permitted|prevented|ensured|avoided)\b/i
    .test(sanitizedSummary) ||
    /\bcompleted (?:the )?(?:fix|patch|change|edit|update|implementation|modification|repair)\b/i
      .test(sanitizedSummary);
}

function hasVerifiedNoEditCompletion(params: {
  summary: string;
  commandEvidence: ShellCommandEvidence | null;
}): boolean {
  return !!params.commandEvidence?.ok &&
    /\b(no code changes? (?:were )?(?:required|needed)|no edits? (?:were )?(?:required|needed)|already (?:fixed|satisfied|passes|works)|read[-\s]?only)\b/i
      .test(params.summary);
}

function findSingleAgentVerificationEvidence(params: {
  events: AgentRunResult["events"];
  selectedCommand: string | null;
  enforcePlannedCommand: boolean;
}): ShellCommandEvidence | null {
  if (params.selectedCommand && params.enforcePlannedCommand) {
    return findShellCommandEvidence(params.events, params.selectedCommand);
  }

  return collectShellCommandEvidence(params.events)
    .filter(isUsableFallbackVerificationEvidence)
    .at(-1) ?? null;
}

function isUsableFallbackVerificationEvidence(
  evidence: ShellCommandEvidence,
): boolean {
  if (shellEventMutatedWorkspace(evidence)) {
    return false;
  }

  return isVerificationLikeShellCommand(evidence.command);
}

function shellEventMutatedWorkspace(evidence: ShellCommandEvidence): boolean {
  const ledgerEntry = evidence.event.changeLedgerEntry;
  if ((ledgerEntry?.workspaceMutationPaths?.length ?? 0) > 0) {
    return true;
  }

  if ((ledgerEntry?.fileChanges?.length ?? 0) > 0) {
    return true;
  }

  return collectChangedFilesFromEvents([evidence.event]).length > 0;
}

function isVerificationLikeShellCommand(command: string): boolean {
  return extractStrictVerificationCommandUnit(command) !== null;
}

function buildSingleAgentFinalSummary(
  originalTask: string,
  verdict: RunVerdict,
): string {
  return [
    `Single-agent run ${verdict.status}.`,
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
