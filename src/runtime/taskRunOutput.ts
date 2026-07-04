import type { GraphRuntimePlan } from "./graphRuntimeTypes.js";

export type VerifyMode = "auto" | "required" | "off";

export type TaskRunRuntimeConfig = {
  provider: string;
  modelName: string | null;
  agentMode: string;
  approvalMode: string;
  verifyMode: string;
};

export type TaskRunStepCounts = {
  productive_step_count: number;
  recovery_step_count: number;
  max_productive_steps: number;
  max_recovery_steps: number;
};

export type TaskRunFailureTelemetry = {
  protocol_error: boolean;
  tool_backend_error: boolean;
  model_transport_error: boolean;
  verification_missing: boolean;
  verification_failed: boolean;
  write_evidence_missing: boolean;
  step_limit_reached: boolean;
};

export type TaskNodeKind =
  | "file-scope"
  | "dependency-scope"
  | "symbol-scope"
  | "implementation"
  | "verification";

export type TaskNodeStatus =
  | "pending"
  | "in_progress"
  | "completed"
  | "blocked"
  | "failed";

export type TaskNode = {
  id: string;
  kind: TaskNodeKind;
  title: string;
  instructions: string;
  targetPaths: readonly string[];
  status: TaskNodeStatus;
  summary?: string;
};

export type TaskPlan = {
  goal: string;
  targetFiles: readonly string[];
  editScope: readonly string[];
  risks: readonly string[];
  explorerTasks: readonly TaskNode[];
  verificationTargets: readonly string[];
  doneCriteria: readonly string[];
};

export type ExplorerOutcome = {
  highConfidenceFiles: readonly string[];
  findings: readonly string[];
  risks: readonly string[];
  verificationHints: readonly string[];
  tasks: readonly TaskNode[];
};

export type ImplementationOutcomeStatus = "completed" | "blocked" | "failed";

export type ImplementationOutcome = {
  plannedEdits: readonly string[];
  actualEdits: readonly string[];
  changedFiles: readonly string[];
  status: ImplementationOutcomeStatus;
  notes: readonly string[];
  blockedReasons: readonly string[];
};

export type VerificationOutcomeVerdict = "passed" | "blocked" | "failed";

export type VerificationOutcome = {
  verdict: VerificationOutcomeVerdict;
  commands: readonly string[];
  evidence: readonly string[];
  verifiedFiles: readonly string[];
  notes: readonly string[];
  blockedReasons: readonly string[];
};

export type VerificationCommandSource =
  | "explicit-command"
  | "explicit-target"
  | "test-hint"
  | "project-script"
  | "fallback"
  | "off";

export type VerificationCommand = {
  command: string;
  reason: string;
  source: VerificationCommandSource;
  targetFiles: readonly string[];
};

export type VerificationPlan = {
  mode: VerifyMode;
  blocking: boolean;
  summary: string;
  targetFiles: readonly string[];
  selectedCommand: VerificationCommand | null;
  commands: readonly VerificationCommand[];
};

export type AgentArtifactType =
  | "task-plan"
  | "explorer-findings"
  | "implementation-result"
  | "verification-result"
  | "run-verdict";

export type AgentArtifactData =
  | TaskPlan
  | ExplorerOutcome
  | ImplementationOutcome
  | VerificationOutcome
  | RunVerdict;

export type AgentArtifact = {
  stageId: string;
  stageLabel: string;
  role: string;
  type: AgentArtifactType;
  summary: string;
  data: AgentArtifactData;
};

export type RunVerdictStatus = "passed" | "blocked" | "failed";

export type RunVerdict = {
  status: RunVerdictStatus;
  summary: string;
  changedFiles: readonly string[];
  verification: string;
  remainingRisks: readonly string[];
  blockingReasons: readonly string[];
};

export type GraphRuntimeExecutionSourceNode = {
  nodeId: string;
  kind: string;
  status: string;
  attempts: number;
  summary: string;
  sourceTaskNodeId: string | null;
  sourceTaskKind: TaskNodeKind | null;
};

export type GraphRuntimeMergedDiscoveryArtifact = {
  usable: boolean;
  outcome: ExplorerOutcome;
  sourceNodes: readonly GraphRuntimeExecutionSourceNode[];
};

export type GraphRuntimeExecutionProvenance = {
  implementation: {
    summary: string;
    status: ImplementationOutcomeStatus;
    attempts: number;
    changedFiles: readonly string[];
    notes: readonly string[];
    blockedReasons: readonly string[];
  };
  verification: {
    summary: string;
    verdict: VerificationOutcomeVerdict;
    attempts: number;
    selectedCommand: string | null;
    commands: readonly string[];
    evidence: readonly string[];
    verifiedFiles: readonly string[];
    blockedReasons: readonly string[];
  };
  finalVerdict: RunVerdict;
};

export type GraphRuntimeExecutionArtifact = {
  mergedDiscovery: GraphRuntimeMergedDiscoveryArtifact;
  provenance: GraphRuntimeExecutionProvenance;
};

export type ReadFileModeCounts = {
  full: number;
  line_range: number;
  symbol: number;
};

export type StructuredRetryTargetGateCounts = {
  read_only_loop_before_diff: number;
  verification_before_diff: number;
  verification_before_diff_inspection: number;
  final_before_diff: number;
  final_before_diff_inspection: number;
};

export type ToolObservabilitySummary = {
  readFileModeCounts: ReadFileModeCounts;
  structuredRetryTargetGateCounts: StructuredRetryTargetGateCounts;
};

export type TaskRunStructuredOutput = {
  plan: TaskPlan | null;
  artifacts: readonly AgentArtifact[];
  verificationPlan: VerificationPlan | null;
  finalVerdict: RunVerdict | null;
  stepCounts: TaskRunStepCounts | null;
  failureTelemetry: TaskRunFailureTelemetry | null;
  toolObservability: ToolObservabilitySummary | null;
  graph: GraphRuntimePlan | null;
  graphExecution: GraphRuntimeExecutionArtifact | null;
};

const explorerTaskKinds = [
  "file-scope",
  "dependency-scope",
  "symbol-scope",
] as const;

export function createEmptyTaskRunStructuredOutput(): TaskRunStructuredOutput {
  return {
    plan: null,
    artifacts: [],
    verificationPlan: null,
    finalVerdict: null,
    stepCounts: null,
    failureTelemetry: null,
    toolObservability: null,
    graph: null,
    graphExecution: null,
  };
}

export function extractWorkspacePathCandidatesFromText(
  value: string,
): readonly string[] {
  const orderedMatches =
    value.match(
      /\b(?:[\w.-]+\/)+[\w.-]+\b|\b[\w.-]+\.(?:md|txt|json|ya?ml|toml|js|jsx|ts|tsx|py|go|rs|java|c|cc|cpp|h|hpp|sh|ps1)\b/gi,
    ) ?? [];

  return dedupeStrings(
    orderedMatches
      .map((candidate) => candidate.replace(/\\/g, "/"))
      .filter(isLikelyWorkspaceFileCandidatePath),
  );
}

export function createDefaultTaskPlan(task: string): TaskPlan {
  const targetFiles = extractWorkspacePathCandidatesFromText(task);
  const editScope =
    targetFiles.length > 0
      ? targetFiles
      : ["Limit edits to the smallest reliable workspace scope."];
  const verificationTargets = targetFiles.filter(isLikelyVerificationTargetPath);

  return {
    goal: task.trim() || "Complete the requested repository task.",
    targetFiles,
    editScope,
    risks: ["Avoid claiming code changes or verification without tool evidence."],
    explorerTasks: createDefaultExplorerTasks(targetFiles),
    verificationTargets,
    doneCriteria: [
      "The final answer is grounded in actual tool evidence.",
      "Any workspace edits stay inside the intended scope.",
      "Verification status is explicit when the task changes code.",
    ],
  };
}

export function createDefaultExplorerTasks(
  targetFiles: readonly string[],
): readonly TaskNode[] {
  return [
    createTaskNode({
      id: "explorer-file-scope",
      kind: "file-scope",
      title: "Inspect likely source files",
      instructions:
        "Read the most relevant files first and identify where the task should be implemented.",
      targetPaths: targetFiles,
    }),
    createTaskNode({
      id: "explorer-dependency-scope",
      kind: "dependency-scope",
      title: "Check dependency neighborhood",
      instructions:
        "Inspect direct dependencies, dependents, and project ownership for the hot files.",
      targetPaths: targetFiles,
    }),
    createTaskNode({
      id: "explorer-symbol-scope",
      kind: "symbol-scope",
      title: "Inspect symbol references",
      instructions:
        "Review definitions, references, and likely verification targets for the affected symbols.",
      targetPaths: targetFiles,
    }),
  ];
}

export function createTaskNode(params: {
  id: string;
  kind: TaskNodeKind;
  title: string;
  instructions: string;
  targetPaths?: readonly string[];
  status?: TaskNodeStatus;
  summary?: string;
}): TaskNode {
  return {
    id: params.id,
    kind: params.kind,
    title: params.title,
    instructions: params.instructions,
    targetPaths: dedupeStrings(params.targetPaths ?? []),
    status: params.status ?? "pending",
    summary: params.summary,
  };
}

export function coerceTaskPlanArtifact(
  value: unknown,
  fallbackTask: string,
): TaskPlan {
  const fallback = createDefaultTaskPlan(fallbackTask);
  if (!value || typeof value !== "object") {
    return fallback;
  }

  const candidate = value as Record<string, unknown>;
  const targetFiles = sanitizeWorkspaceFileCandidateList(
    candidate.targetFiles,
    fallback.targetFiles,
  );
  const verificationTargets = sanitizeWorkspaceFileCandidateList(
    candidate.verificationTargets,
    targetFiles.filter(isLikelyVerificationTargetPath),
  );

  return {
    goal: coerceNonEmptyString(candidate.goal, fallback.goal),
    targetFiles,
    editScope: sanitizeTaskScopeList(candidate.editScope, fallback.editScope),
    risks: coerceStringList(candidate.risks, fallback.risks),
    explorerTasks: coerceExplorerTaskNodes(
      candidate.explorerTasks,
      createDefaultExplorerTasks(targetFiles),
    ),
    verificationTargets,
    doneCriteria: coerceStringList(candidate.doneCriteria, fallback.doneCriteria),
  };
}

export function coerceExplorerOutcomeArtifact(
  value: unknown,
  fallbackPlan: TaskPlan,
  summary: string,
): ExplorerOutcome {
  if (!value || typeof value !== "object") {
    return {
      highConfidenceFiles: fallbackPlan.targetFiles,
      findings: [summary],
      risks: fallbackPlan.risks,
      verificationHints: fallbackPlan.verificationTargets,
      tasks: fallbackPlan.explorerTasks.map((task) => ({
        ...task,
        status: "completed",
        summary,
      })),
    };
  }

  const candidate = value as Record<string, unknown>;
  return {
    highConfidenceFiles: sanitizeWorkspaceFileCandidateList(
      candidate.highConfidenceFiles,
      fallbackPlan.targetFiles,
    ),
    findings: coerceStringList(candidate.findings, [summary]),
    risks: coerceStringList(candidate.risks, fallbackPlan.risks),
    verificationHints: sanitizePathList(
      candidate.verificationHints,
      fallbackPlan.verificationTargets,
    ),
    tasks: coerceExplorerTaskNodes(
      candidate.tasks,
      fallbackPlan.explorerTasks.map((task) => ({
        ...task,
        status: "completed",
        summary,
      })),
    ),
  };
}

export function coerceImplementationOutcomeArtifact(
  value: unknown,
  fallbackPlan: TaskPlan,
  summary: string,
  options: {
    changedFiles?: readonly string[];
    blocked?: boolean;
    allowNoEditCompletion?: boolean;
    actualEdits?: readonly string[];
    notes?: readonly string[];
    blockedReasons?: readonly string[];
  } = {},
): ImplementationOutcome {
  const fallbackChangedFiles = dedupeStrings(options.changedFiles ?? []);
  const fallbackActualEdits = coerceStringList(
    options.actualEdits,
    fallbackChangedFiles,
  );
  const noEditCompletion =
    fallbackChangedFiles.length === 0 &&
    (
      options.allowNoEditCompletion ||
      inferNoEditCompletionFromText(summary)
    );
  const fallbackStatus =
    options.blocked || inferStatusFromText(summary) === "blocked"
      ? "blocked"
      : inferStatusFromText(summary) === "failed"
        ? "failed"
        : fallbackChangedFiles.length > 0 || noEditCompletion
          ? "completed"
          : "failed";
  const fallback: ImplementationOutcome = {
    plannedEdits:
      fallbackPlan.editScope.length > 0
        ? fallbackPlan.editScope
        : fallbackPlan.targetFiles,
    actualEdits: fallbackActualEdits,
    changedFiles: fallbackChangedFiles,
    status: fallbackStatus,
    notes: coerceStringList(
      options.notes,
      fallbackStatus === "completed" && noEditCompletion ? [summary] : [],
    ),
    blockedReasons:
      fallbackStatus === "blocked"
        ? coerceStringList(options.blockedReasons, [summary])
        : [],
  };

  if (!value || typeof value !== "object") {
    return fallback;
  }

  const candidate = value as Record<string, unknown>;
  const status = mergeImplementationStatus(
    fallback.status,
    coerceImplementationStatus(candidate.status, fallback.status),
  );
  const preserveEvidenceFields =
    fallback.status !== "completed" ||
    fallback.changedFiles.length > 0 ||
    fallback.actualEdits.length > 0;

  return {
    plannedEdits: coerceStringList(
      candidate.plannedEdits,
      fallback.plannedEdits,
    ),
    actualEdits: preserveEvidenceFields
      ? fallback.actualEdits
      : coerceStringList(candidate.actualEdits, fallback.actualEdits),
    changedFiles: preserveEvidenceFields
      ? fallback.changedFiles
      : sanitizePathList(candidate.changedFiles, fallback.changedFiles),
    status,
    notes: preserveEvidenceFields
      ? fallback.notes
      : coerceStringList(candidate.notes, fallback.notes),
    blockedReasons: status === "blocked"
      ? fallback.blockedReasons
      : coerceStringList(candidate.blockedReasons, []),
  };
}

export function coerceVerificationOutcomeArtifact(
  value: unknown,
  summary: string,
  options: {
    commands?: readonly string[];
    verifiedFiles?: readonly string[];
    blocked?: boolean;
    failed?: boolean;
    evidence?: readonly string[];
    notes?: readonly string[];
    blockedReasons?: readonly string[];
  } = {},
): VerificationOutcome {
  const inferredVerdict =
    options.blocked || inferStatusFromText(summary) === "blocked"
      ? "blocked"
      : options.failed || inferStatusFromText(summary) === "failed"
        ? "failed"
        : "passed";
  const fallback: VerificationOutcome = {
    verdict: inferredVerdict,
    commands: dedupeStrings(options.commands ?? []),
    evidence: coerceStringList(
      options.evidence,
      inferredVerdict === "blocked" ? [summary] : [],
    ),
    verifiedFiles: dedupeStrings(options.verifiedFiles ?? []),
    notes: coerceStringList(
      options.notes,
      inferredVerdict === "passed" ? [summary] : [],
    ),
    blockedReasons: inferredVerdict === "blocked"
      ? coerceStringList(options.blockedReasons, [summary])
      : [],
  };

  if (!value || typeof value !== "object") {
    return fallback;
  }

  const candidate = value as Record<string, unknown>;
  const verdict = mergeVerificationVerdict(
    fallback.verdict,
    coerceVerificationVerdict(
      candidate.verdict,
      fallback.verdict,
    ),
  );
  const preserveEvidenceFields =
    fallback.verdict !== "passed" ||
    fallback.commands.length > 0 ||
    fallback.evidence.length > 0 ||
    fallback.verifiedFiles.length > 0;

  return {
    verdict,
    commands: preserveEvidenceFields
      ? fallback.commands
      : coerceStringList(candidate.commands, fallback.commands),
    evidence: preserveEvidenceFields
      ? fallback.evidence
      : coerceStringList(candidate.evidence, fallback.evidence),
    verifiedFiles: preserveEvidenceFields
      ? fallback.verifiedFiles
      : sanitizePathList(
        candidate.verifiedFiles,
        fallback.verifiedFiles,
      ),
    notes: preserveEvidenceFields
      ? fallback.notes
      : coerceStringList(candidate.notes, fallback.notes),
    blockedReasons: verdict === "blocked"
      ? fallback.blockedReasons
      : coerceStringList(candidate.blockedReasons, []),
  };
}

export function coerceRunVerdictArtifact(
  value: unknown,
  summary: string,
  options: {
    changedFiles?: readonly string[];
    verificationSummary?: string;
    remainingRisks?: readonly string[];
    blockingReasons?: readonly string[];
    defaultStatus?: RunVerdictStatus;
  } = {},
): RunVerdict {
  const inferredStatus =
    options.defaultStatus ??
    (inferStatusFromText(summary) === "blocked"
      ? "blocked"
      : inferStatusFromText(summary) === "failed"
        ? "failed"
        : "passed");
  const fallback: RunVerdict = {
    status: inferredStatus,
    summary,
    changedFiles: dedupeStrings(options.changedFiles ?? []),
    verification: options.verificationSummary ?? "Verification was not summarized.",
    remainingRisks: coerceStringList(options.remainingRisks, []),
    blockingReasons: coerceStringList(
      options.blockingReasons,
      inferredStatus === "blocked" ? [summary] : [],
    ),
  };

  if (!value || typeof value !== "object") {
    return fallback;
  }

  const candidate = value as Record<string, unknown>;
  const status = mergeRunVerdictStatus(
    fallback.status,
    coerceRunVerdictStatus(candidate.status, fallback.status),
  );
  return {
    status,
    summary: coerceNonEmptyString(candidate.summary, fallback.summary),
    changedFiles: sanitizePathList(candidate.changedFiles, fallback.changedFiles),
    verification: coerceNonEmptyString(
      candidate.verification,
      fallback.verification,
    ),
    remainingRisks: coerceStringList(
      candidate.remainingRisks,
      fallback.remainingRisks,
    ),
    blockingReasons: coerceStringList(
      candidate.blockingReasons,
      status === "blocked" ? fallback.blockingReasons : [],
    ),
  };
}

export function isTaskRunStructuredOutput(
  value: unknown,
): value is TaskRunStructuredOutput {
  if (!value || typeof value !== "object") {
    return false;
  }

  const candidate = value as Record<string, unknown>;
  return Array.isArray(candidate.artifacts);
}

export function sanitizePathList(
  value: unknown,
  fallback: readonly string[] = [],
): readonly string[] {
  return dedupeStrings(
    coerceStringList(value, fallback).map((entry) => entry.replace(/\\/g, "/")),
  );
}

export function coerceStringList(
  value: unknown,
  fallback: readonly string[] = [],
): readonly string[] {
  if (!Array.isArray(value)) {
    return dedupeStrings(fallback);
  }

  const strings = value
    .map((entry) => (typeof entry === "string" ? entry.trim() : ""))
    .filter((entry) => entry.length > 0);
  return strings.length > 0 ? dedupeStrings(strings) : dedupeStrings(fallback);
}

export function coerceTaskNodes(
  value: unknown,
  fallback: readonly TaskNode[],
): readonly TaskNode[] {
  if (!Array.isArray(value)) {
    return fallback;
  }

  const nodes = value
    .map((entry, index) => coerceTaskNode(entry, fallback[index]))
    .filter((entry): entry is TaskNode => entry !== null);
  return nodes.length > 0 ? nodes : fallback;
}

function coerceExplorerTaskNodes(
  value: unknown,
  fallback: readonly TaskNode[],
): readonly TaskNode[] {
  const candidateEntries = Array.isArray(value) ? value : [];

  return explorerTaskKinds.map((kind) => {
    const fallbackTask =
      fallback.find((task) => task.kind === kind) ??
      createTaskNode({
        id: `explorer-${kind}`,
        kind,
        title: kind,
        instructions: "Inspect the requested repository scope.",
      });
    const candidateEntry = candidateEntries.find((entry) =>
      !!entry &&
      typeof entry === "object" &&
      "kind" in (entry as Record<string, unknown>) &&
      (entry as Record<string, unknown>).kind === kind
    );

    return coerceTaskNode(candidateEntry, fallbackTask) ?? fallbackTask;
  });
}

function coerceTaskNode(
  value: unknown,
  fallback?: TaskNode,
): TaskNode | null {
  if (!value || typeof value !== "object") {
    return fallback ?? null;
  }

  const candidate = value as Record<string, unknown>;
  const kind = coerceTaskNodeKind(candidate.kind, fallback?.kind ?? "file-scope");
  return {
    id: coerceNonEmptyString(
      candidate.id,
      fallback?.id ?? `task-node-${kind}`,
    ),
    kind,
    title: coerceNonEmptyString(candidate.title, fallback?.title ?? kind),
    instructions: coerceNonEmptyString(
      candidate.instructions,
      fallback?.instructions ?? "Inspect the requested repository scope.",
    ),
    targetPaths: sanitizePathList(
      sanitizeWorkspaceFileCandidateList(
        candidate.targetPaths,
        fallback?.targetPaths ?? [],
      ),
      fallback?.targetPaths ?? [],
    ),
    status: coerceTaskNodeStatus(
      candidate.status,
      fallback?.status ?? "pending",
    ),
    summary:
      typeof candidate.summary === "string" && candidate.summary.trim().length > 0
        ? candidate.summary.trim()
        : fallback?.summary,
  };
}

function sanitizeWorkspaceFileCandidateList(
  value: unknown,
  fallback: readonly string[] = [],
): readonly string[] {
  return sanitizePathList(value, fallback).filter(isLikelyWorkspaceFileCandidatePath);
}

function sanitizeTaskScopeList(
  value: unknown,
  fallback: readonly string[] = [],
): readonly string[] {
  return dedupeStrings(
    coerceStringList(value, fallback)
      .map((entry) => entry.replace(/\\/g, "/"))
      .filter((entry) =>
        !looksLikeWorkspacePathToken(entry) || isLikelyWorkspaceFileCandidatePath(entry)
      ),
  );
}

function looksLikeWorkspacePathToken(value: string): boolean {
  return /^[\w./\\-]+$/.test(value) && /[\\/]/.test(value);
}

function isLikelyWorkspaceFileCandidatePath(path: string): boolean {
  const normalizedPath = path.replace(/\\/g, "/").trim();
  const baseName =
    normalizedPath.split("/").at(-1)?.toLowerCase() ??
    normalizedPath.toLowerCase();

  return baseName.includes(".") || extensionlessWorkspaceFileBaseNames.has(baseName);
}

const extensionlessWorkspaceFileBaseNames = new Set([
  "dockerfile",
  "makefile",
  "jenkinsfile",
  "procfile",
  "gemfile",
  "rakefile",
  "podfile",
  "gradlew",
  "mvnw",
  "license",
  "readme",
]);

function coerceTaskNodeKind(
  value: unknown,
  fallback: TaskNodeKind,
): TaskNodeKind {
  switch (value) {
    case "file-scope":
    case "dependency-scope":
    case "symbol-scope":
    case "implementation":
    case "verification":
      return value;
    default:
      return fallback;
  }
}

function coerceTaskNodeStatus(
  value: unknown,
  fallback: TaskNodeStatus,
): TaskNodeStatus {
  switch (value) {
    case "pending":
    case "in_progress":
    case "completed":
    case "blocked":
    case "failed":
      return value;
    default:
      return fallback;
  }
}

function coerceImplementationStatus(
  value: unknown,
  fallback: ImplementationOutcomeStatus,
): ImplementationOutcomeStatus {
  switch (value) {
    case "completed":
    case "blocked":
    case "failed":
      return value;
    default:
      return fallback;
  }
}

function mergeImplementationStatus(
  evidenceStatus: ImplementationOutcomeStatus,
  requestedStatus: ImplementationOutcomeStatus,
): ImplementationOutcomeStatus {
  return evidenceStatus !== "completed" ? evidenceStatus : requestedStatus;
}

function coerceVerificationVerdict(
  value: unknown,
  fallback: VerificationOutcomeVerdict,
): VerificationOutcomeVerdict {
  switch (value) {
    case "passed":
    case "blocked":
    case "failed":
      return value;
    default:
      return fallback;
  }
}

function mergeVerificationVerdict(
  evidenceVerdict: VerificationOutcomeVerdict,
  requestedVerdict: VerificationOutcomeVerdict,
): VerificationOutcomeVerdict {
  return evidenceVerdict !== "passed" ? evidenceVerdict : requestedVerdict;
}

function coerceRunVerdictStatus(
  value: unknown,
  fallback: RunVerdictStatus,
): RunVerdictStatus {
  switch (value) {
    case "passed":
    case "blocked":
    case "failed":
      return value;
    default:
      return fallback;
  }
}

function mergeRunVerdictStatus(
  evidenceStatus: RunVerdictStatus,
  requestedStatus: RunVerdictStatus,
): RunVerdictStatus {
  return evidenceStatus !== "passed" ? evidenceStatus : requestedStatus;
}

function coerceNonEmptyString(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : fallback;
}

function inferStatusFromText(
  summary: string,
): "completed" | "blocked" | "failed" {
  if (/\b(blocked|approval denied|denied|not allowed)\b/i.test(summary)) {
    return "blocked";
  }

  if (/\b(failed|failure|error|unable)\b/i.test(summary)) {
    return "failed";
  }

  return "completed";
}

function inferNoEditCompletionFromText(summary: string): boolean {
  return /\b(no code changes were required|no additional edit was required|already fixed|already uses|already multiplies|read-only)\b/i
    .test(summary);
}

function isLikelyVerificationTargetPath(path: string): boolean {
  return /(?:^|\/)(?:test|tests|spec|specs)\b|(?:^|\/).+\.(?:test|spec)\.[^.]+$/i
    .test(path);
}

function dedupeStrings(values: readonly string[]): readonly string[] {
  return [...new Set(values.filter((value) => value.trim().length > 0))];
}
