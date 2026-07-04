import { renderTaskContextSurfaceSummaryLines } from "../context/taskContextSurfaceSummary.js";
import type { PersistedSessionSnapshot } from "./sessionStore.js";
import { collectToolResultEvidence } from "./taskRunEvidence.js";
import {
  buildChangeLedgerFromEvents,
  cloneChangeLedger,
  renderChangeLedgerEntryDetailLines,
  renderChangeLedgerLines,
  type PersistedChangeLedger,
} from "./changeLedger.js";
import type {
  AgentArtifact,
  GraphRuntimeExecutionArtifact,
  ExplorerOutcome,
  ImplementationOutcome,
  RunVerdict,
  TaskPlan,
  VerificationOutcome,
  VerificationPlan,
} from "./taskRunOutput.js";
import type { GraphRuntimePlan } from "./graphRuntimeTypes.js";
import {
  formatGraphRuntimeExecutionLines,
  formatGraphRuntimePlanLines,
} from "./graphRuntime.js";

export type TaskRunReportFormat = "text" | "markdown";

export type TaskRunReportModel = {
  task: string;
  savedAt: string;
  status: string;
  finalSummary: string | null;
  finalVerdict: RunVerdict | null;
  runtimeConfig: NonNullable<PersistedSessionSnapshot["taskRun"]>["runtimeConfig"] | null;
  errorMessage: string | null;
  plan: TaskPlan | null;
  verificationPlan: VerificationPlan | null;
  graph: GraphRuntimePlan | null;
  graphExecution: GraphRuntimeExecutionArtifact | null;
  contextSummary: NonNullable<PersistedSessionSnapshot["taskRun"]>["contextSummary"] | null;
  contextPrompt: string | null;
  changeLedger: PersistedChangeLedger | null;
  artifacts: readonly AgentArtifact[];
  history: NonNullable<PersistedSessionSnapshot["taskRun"]>["history"];
  stageTimelineLines: readonly string[];
  keyEvidenceLines: readonly string[];
};

export function renderTaskRunReport(
  session: PersistedSessionSnapshot,
  format: TaskRunReportFormat = "text",
): string {
  return format === "markdown"
    ? renderMarkdownTaskRunReport(session)
    : renderTextTaskRunReport(session);
}

export function buildTaskRunReportModel(
  session: PersistedSessionSnapshot,
): TaskRunReportModel {
  const taskRun = session.taskRun;
  return {
    task: taskRun?.task ?? findLatestUserTask(session) ?? "(unknown)",
    savedAt: session.savedAt,
    status: taskRun?.status ?? "(unknown)",
    finalSummary: taskRun?.finalSummary ?? null,
    finalVerdict: taskRun?.finalVerdict ?? null,
    runtimeConfig: taskRun?.runtimeConfig ?? null,
    errorMessage: taskRun?.errorMessage ?? null,
    plan: taskRun?.plan ?? null,
    verificationPlan: taskRun?.verificationPlan ?? null,
    graph: taskRun?.graph ?? null,
    graphExecution: taskRun?.graphExecution ?? null,
    contextSummary: taskRun?.contextSummary ?? null,
    contextPrompt: taskRun?.contextPrompt ?? null,
    changeLedger: cloneChangeLedger(
      taskRun?.changeLedger ?? buildChangeLedgerFromEvents(session.events),
    ),
    artifacts: taskRun?.artifacts ?? [],
    history: taskRun?.history ?? [],
    stageTimelineLines: renderStageTimelineLines(session),
    keyEvidenceLines: renderKeyToolEvidenceLines(session),
  };
}

export function renderTaskRunReportSummaryLines(
  model: TaskRunReportModel,
): readonly string[] {
  const lines = [
    `Task: ${model.task}`,
    `Saved at: ${model.savedAt}`,
    `Status: ${model.status}`,
  ];

  if (model.finalVerdict) {
    lines.push(`Final verdict: ${model.finalVerdict.status}`);
    lines.push(`Verdict summary: ${model.finalVerdict.summary}`);
  } else if (model.finalSummary) {
    lines.push(`Final summary: ${model.finalSummary}`);
  }

  if (model.runtimeConfig) {
    lines.push(`Provider: ${model.runtimeConfig.provider}`);
    lines.push(`Model: ${model.runtimeConfig.modelName ?? "(none)"}`);
    lines.push(`Agent mode: ${model.runtimeConfig.agentMode}`);
    lines.push(`Approval mode: ${model.runtimeConfig.approvalMode}`);
    lines.push(`Verify mode: ${model.runtimeConfig.verifyMode}`);
  }

  if (model.changeLedger && model.changeLedger.entries.length > 0) {
    lines.push(`Change ledger entries: ${model.changeLedger.entries.length}`);
    lines.push(
      `Change ledger reviewable entries: ${model.changeLedger.entries.filter((entry) => entry.reviewState === "needs-review" || entry.reviewState === "unsafe").length}`,
    );
  }

  if (model.errorMessage) {
    lines.push(`Error: ${model.errorMessage}`);
  }

  return lines;
}

function renderTextTaskRunReport(session: PersistedSessionSnapshot): string {
  const model = buildTaskRunReportModel(session);
  const lines = [
    "AutoCode Task Report",
    `Task: ${model.task}`,
    `Saved at: ${model.savedAt}`,
    `Status: ${model.status}`,
  ];

  if (model.finalVerdict) {
    lines.push(`Final verdict: ${model.finalVerdict.status}`);
    lines.push(`Verdict summary: ${model.finalVerdict.summary}`);
  } else if (model.finalSummary) {
    lines.push(`Final summary: ${model.finalSummary}`);
  }

  if (model.runtimeConfig) {
    lines.push("");
    lines.push("Runtime config:");
    lines.push(
      `- Provider: ${model.runtimeConfig.provider}`,
      `- Model: ${model.runtimeConfig.modelName ?? "(none)"}`,
      `- Agent mode: ${model.runtimeConfig.agentMode}`,
      `- Approval mode: ${model.runtimeConfig.approvalMode}`,
      `- Verify mode: ${model.runtimeConfig.verifyMode}`,
    );
  }

  if (model.changeLedger && model.changeLedger.entries.length > 0) {
    lines.push("");
    lines.push("Change ledger:");
    lines.push(...renderChangeLedgerLines(model.changeLedger).map((line) => `- ${line}`));
  }

  if (model.errorMessage) {
    lines.push(`Error: ${model.errorMessage}`);
  }

  if (model.plan) {
    lines.push("");
    lines.push("Task plan:");
    lines.push(...renderPlanLines(model.plan).map((line) => `- ${line}`));
  }

  if (model.verificationPlan) {
    lines.push("");
    lines.push("Verification plan:");
    lines.push(
      ...renderVerificationPlanLines(model.verificationPlan).map((line) => `- ${line}`),
    );
  }

  if (model.graph) {
    lines.push("");
    lines.push("Graph plan:");
    lines.push(
      ...renderGraphPlanLines(model.graph).map((line) => `- ${line}`),
    );
  }

  if (model.graphExecution) {
    lines.push("");
    lines.push("Graph execution:");
    lines.push(
      ...renderGraphExecutionLines(model.graphExecution).map((line) => `- ${line}`),
    );
  }

  if (model.contextSummary) {
    lines.push("");
    lines.push("Task context surface:");
    lines.push(
      ...renderTaskContextSurfaceSummaryLines(model.contextSummary).map((line) => `- ${line}`),
    );
  }

  if (model.contextPrompt) {
    lines.push("");
    lines.push("Task context prompt:");
    lines.push(model.contextPrompt);
  }

  if (model.artifacts.length > 0) {
    lines.push("");
    lines.push("Stage artifacts:");
    for (const artifact of model.artifacts) {
      lines.push(`- ${artifact.stageLabel} [${artifact.type}]`);
      lines.push(`  Summary: ${artifact.summary}`);
      for (const detail of renderArtifactDetails(artifact)) {
        lines.push(`  ${detail}`);
      }
    }
  }

  if (model.history.length > 0) {
    lines.push("");
    lines.push("Timeline:");
    for (const record of model.history) {
      lines.push(
        `- ${record.timestamp} | ${record.status}${record.detail ? ` | ${record.detail}` : ""}`,
      );
    }
  }

  if (model.stageTimelineLines.length > 0) {
    lines.push("");
    lines.push("Stage timeline:");
    lines.push(...model.stageTimelineLines.map((line) => `- ${line}`));
  }

  if (model.keyEvidenceLines.length > 0) {
    lines.push("");
    lines.push("Key evidence:");
    lines.push(...model.keyEvidenceLines.map((line) => `- ${line}`));
  }

  return lines.join("\n");
}

function renderMarkdownTaskRunReport(session: PersistedSessionSnapshot): string {
  const model = buildTaskRunReportModel(session);
  const sections = [
    "# AutoCode Task Report",
    `- Task: ${model.task}`,
    `- Saved at: ${model.savedAt}`,
    `- Status: ${model.status}`,
  ];

  if (model.finalVerdict) {
    sections.push(`- Final verdict: ${model.finalVerdict.status}`);
    sections.push(`- Verdict summary: ${model.finalVerdict.summary}`);
  } else if (model.finalSummary) {
    sections.push(`- Final summary: ${model.finalSummary}`);
  }

  if (model.runtimeConfig) {
    sections.push("");
    sections.push("## Runtime Config");
    sections.push(`- Provider: ${model.runtimeConfig.provider}`);
    sections.push(`- Model: ${model.runtimeConfig.modelName ?? "(none)"}`);
    sections.push(`- Agent mode: ${model.runtimeConfig.agentMode}`);
    sections.push(`- Approval mode: ${model.runtimeConfig.approvalMode}`);
    sections.push(`- Verify mode: ${model.runtimeConfig.verifyMode}`);
  }

  if (model.changeLedger && model.changeLedger.entries.length > 0) {
    sections.push("");
    sections.push("## Change Ledger");
    sections.push(...renderChangeLedgerLines(model.changeLedger).map((line) => `- ${line}`));
  }

  if (model.errorMessage) {
    sections.push(`- Error: ${model.errorMessage}`);
  }

  if (model.plan) {
    sections.push("");
    sections.push("## Task Plan");
    sections.push(...renderPlanLines(model.plan).map((line) => `- ${line}`));
  }

  if (model.verificationPlan) {
    sections.push("");
    sections.push("## Verification Plan");
    sections.push(
      ...renderVerificationPlanLines(model.verificationPlan).map((line) => `- ${line}`),
    );
  }

  if (model.graph) {
    sections.push("");
    sections.push("## Graph Plan");
    sections.push(
      ...renderGraphPlanLines(model.graph).map((line) => `- ${line}`),
    );
  }

  if (model.graphExecution) {
    sections.push("");
    sections.push("## Graph Execution");
    sections.push(
      ...renderGraphExecutionLines(model.graphExecution).map((line) => `- ${line}`),
    );
  }

  if (model.contextSummary) {
    sections.push("");
    sections.push("## Task Context Surface");
    sections.push(
      ...renderTaskContextSurfaceSummaryLines(model.contextSummary).map((line) => `- ${line}`),
    );
  }

  if (model.contextPrompt) {
    sections.push("");
    sections.push("## Task Context Prompt");
    sections.push("````text");
    sections.push(model.contextPrompt);
    sections.push("````");
  }

  if (model.artifacts.length > 0) {
    sections.push("");
    sections.push("## Stage Artifacts");
    for (const artifact of model.artifacts) {
      sections.push(`### ${artifact.stageLabel}`);
      sections.push(`- Type: ${artifact.type}`);
      sections.push(`- Summary: ${artifact.summary}`);
      sections.push(...renderArtifactDetails(artifact).map((line) => `- ${line}`));
      sections.push("");
    }
  }

  if (model.history.length > 0) {
    sections.push("## Timeline");
    sections.push(
      ...model.history.map(
        (record) =>
          `- ${record.timestamp} | ${record.status}${record.detail ? ` | ${record.detail}` : ""}`,
      ),
    );
  }

  if (model.stageTimelineLines.length > 0) {
    sections.push("");
    sections.push("## Stage Timeline");
    sections.push(...model.stageTimelineLines.map((line) => `- ${line}`));
  }

  if (model.keyEvidenceLines.length > 0) {
    sections.push("");
    sections.push("## Key Evidence");
    sections.push(...model.keyEvidenceLines.map((line) => `- ${line}`));
  }

  return sections.join("\n");
}

function renderPlanLines(plan: TaskPlan): readonly string[] {
  return [
    `Goal: ${plan.goal}`,
    `Target files: ${plan.targetFiles.join(", ") || "(none)"}`,
    `Edit scope: ${plan.editScope.join(" | ") || "(none)"}`,
    `Risks: ${plan.risks.join(" | ") || "(none)"}`,
    `Verification targets: ${plan.verificationTargets.join(", ") || "(none)"}`,
    `Done criteria: ${plan.doneCriteria.join(" | ") || "(none)"}`,
  ];
}

function renderVerificationPlanLines(plan: VerificationPlan): readonly string[] {
  const commandSummary =
    plan.commands.length > 0
      ? plan.commands
          .map((command) => `${command.command} (${command.source})`)
          .join(" | ")
      : "(none)";
  return [
    `Mode: ${plan.mode}`,
    `Blocking: ${plan.blocking ? "yes" : "no"}`,
    `Summary: ${plan.summary}`,
    `Target files: ${plan.targetFiles.join(", ") || "(none)"}`,
    `Commands: ${commandSummary}`,
  ];
}

function renderGraphPlanLines(plan: GraphRuntimePlan): readonly string[] {
  return formatGraphRuntimePlanLines(plan);
}

function renderGraphExecutionLines(
  artifact: GraphRuntimeExecutionArtifact,
): readonly string[] {
  return formatGraphRuntimeExecutionLines(artifact);
}

function renderArtifactDetails(artifact: AgentArtifact): readonly string[] {
  switch (artifact.type) {
    case "task-plan":
      return renderPlanLines(artifact.data as TaskPlan);
    case "explorer-findings":
      return renderExplorerOutcomeLines(artifact.data as ExplorerOutcome);
    case "implementation-result":
      return renderImplementationOutcomeLines(
        artifact.data as ImplementationOutcome,
      );
    case "verification-result":
      return renderVerificationOutcomeLines(
        artifact.data as VerificationOutcome,
      );
    case "run-verdict":
      return renderRunVerdictLines(artifact.data as RunVerdict);
  }
}

function renderExplorerOutcomeLines(
  outcome: ExplorerOutcome,
): readonly string[] {
  return [
    `High-confidence files: ${outcome.highConfidenceFiles.join(", ") || "(none)"}`,
    `Findings: ${outcome.findings.join(" | ") || "(none)"}`,
    `Risks: ${outcome.risks.join(" | ") || "(none)"}`,
    `Verification hints: ${outcome.verificationHints.join(", ") || "(none)"}`,
    `Tasks: ${outcome.tasks.map((task) =>
      `${task.kind}:${task.status}${task.summary ? ` (${task.summary})` : ""}`
    ).join(" | ") || "(none)"}`,
  ];
}

function renderImplementationOutcomeLines(
  outcome: ImplementationOutcome,
): readonly string[] {
  return [
    `Status: ${outcome.status}`,
    `Planned edits: ${outcome.plannedEdits.join(" | ") || "(none)"}`,
    `Actual edits: ${outcome.actualEdits.join(" | ") || "(none)"}`,
    `Changed files: ${outcome.changedFiles.join(", ") || "(none)"}`,
    `Notes: ${outcome.notes.join(" | ") || "(none)"}`,
    `Blocked reasons: ${outcome.blockedReasons.join(" | ") || "(none)"}`,
  ];
}

function renderVerificationOutcomeLines(
  outcome: VerificationOutcome,
): readonly string[] {
  return [
    `Verdict: ${outcome.verdict}`,
    `Commands: ${outcome.commands.join(" | ") || "(none)"}`,
    `Evidence: ${outcome.evidence.join(" | ") || "(none)"}`,
    `Verified files: ${outcome.verifiedFiles.join(", ") || "(none)"}`,
    `Notes: ${outcome.notes.join(" | ") || "(none)"}`,
    `Blocked reasons: ${outcome.blockedReasons.join(" | ") || "(none)"}`,
  ];
}

function renderRunVerdictLines(outcome: RunVerdict): readonly string[] {
  return [
    `Status: ${outcome.status}`,
    `Summary: ${outcome.summary}`,
    `Changed files: ${outcome.changedFiles.join(", ") || "(none)"}`,
    `Verification: ${outcome.verification}`,
    `Remaining risks: ${outcome.remainingRisks.join(" | ") || "(none)"}`,
    `Blocking reasons: ${outcome.blockingReasons.join(" | ") || "(none)"}`,
  ];
}

function findLatestUserTask(session: PersistedSessionSnapshot): string | null {
  const userEvent = [...session.events].reverse().find((event) => event.role === "user");
  return userEvent?.content?.trim() || null;
}

function renderStageTimelineLines(
  session: PersistedSessionSnapshot,
): readonly string[] {
  const lines: string[] = [];

  for (const event of session.events) {
    if (event.role !== "system") {
      continue;
    }

    const stageStartMatch = event.content.match(
      /^Stage \d+\/\d+ starting: ([\s\S]+?)\. Stage max steps:/,
    );
    if (stageStartMatch?.[1]) {
      lines.push(`${event.timestamp} | start | ${stageStartMatch[1].trim()}`);
      continue;
    }

    const stageCompleteMatch = event.content.match(
      /^Stage \d+\/\d+ completed: ([\s\S]+?)\.\nSummary:\n([\s\S]+)$/m,
    );
    if (stageCompleteMatch?.[1]) {
      lines.push(
        `${event.timestamp} | completed | ${stageCompleteMatch[1].trim()} | ${firstLine(stageCompleteMatch[2])}`,
      );
      continue;
    }

    const stageRetryMatch = event.content.match(
      /^Stage \d+\/\d+ requires another pass: ([\s\S]+?)\.\nReason: ([\s\S]+)$/m,
    );
    if (stageRetryMatch?.[1]) {
      lines.push(
        `${event.timestamp} | retry | ${stageRetryMatch[1].trim()} | ${firstLine(stageRetryMatch[2])}`,
      );
      continue;
    }

    if (event.content.startsWith("Sequential multi-agent orchestration active.")) {
      lines.push(`${event.timestamp} | orchestration | started`);
      continue;
    }

    if (event.content.startsWith("Sequential multi-agent orchestration completed.")) {
      lines.push(`${event.timestamp} | orchestration | completed`);
      continue;
    }

    if (event.content.startsWith("Graph runtime scaffold active.")) {
      lines.push(`${event.timestamp} | graph-orchestration | started`);
      continue;
    }

    if (event.content.startsWith("Graph runtime scaffold completed.")) {
      lines.push(`${event.timestamp} | graph-orchestration | completed`);
      continue;
    }
  }

  return lines;
}

function renderKeyToolEvidenceLines(
  session: PersistedSessionSnapshot,
): readonly string[] {
  return collectToolResultEvidence(session.events, [
    "apply_patch",
    "write_file",
    "shell",
  ]).map((entry) => `${entry.event.timestamp} | ${entry.toolName} | ${entry.summary}`);
}

function firstLine(value: string): string {
  return value.trim().split(/\r?\n/)[0] ?? "";
}
