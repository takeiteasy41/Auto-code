import { AgentRunError } from "../core/agent.js";
import {
  loadUserPreferencesValue,
  writeUserPreferencesValue,
} from "../context/taskContextMemory.js";
import type { TaskContextSurfaceSummary } from "../context/taskContextSnapshot.js";
import { persistSession, type SessionEvent } from "./sessionStore.js";
import { persistRunMemory } from "./runMemoryStore.js";
import {
  collectShellCommandEvidence,
  collectToolObservabilitySummary,
} from "./taskRunEvidence.js";
import { getTaskRunFailureDetail } from "./taskRunFailure.js";
import { buildChangeLedgerFromEvents, cloneChangeLedger } from "./changeLedger.js";
import type {
  PersistFailedTaskRunRequest,
  PersistSuccessfulTaskRunRequest,
  TaskRunFailureContext,
  TaskRunPersistenceRequest,
  TaskRunResult,
} from "./taskRunTypes.js";
import {
  createEmptyTaskRunStructuredOutput,
  type VerificationOutcome,
} from "./taskRunOutput.js";
import {
  deriveTaskRunFailureTelemetry,
  toTaskRunStepCounts,
} from "./taskRunTelemetry.js";

const APPROVAL_MODE_PREFERENCE_KEY = "approvalModePreference";
const SUMMARY_STYLE_PREFERENCE_KEY = "summaryStyle";
const PREFERRED_VERIFICATION_COMMANDS_KEY = "preferredVerificationCommands";
const PROFILE_PREFERENCE_KEY = "profile";
const PROFILE_TONE_PREFERENCE_KEY = "tone";
const USER_PREFERENCES_COMMAND_LIMIT = 8;
const USER_PREFERENCES_META_KEY = "_meta";
const USER_PREFERENCES_LEARNED_KEY = "_learned";
const DISABLE_LEARNED_USER_PREFERENCES_ENV =
  "AUTO_CODE_DISABLE_LEARNED_PREFERENCES";
const PREFERENCE_SOURCE_EXPLICIT = "explicit";
const PREFERENCE_SOURCE_LEARNED = "learned";

type SummaryStylePreferenceValue = "concise" | "verbose";
type TonePreferenceValue =
  | "direct"
  | "friendly"
  | "formal"
  | "warm"
  | "casual";

type PreferenceSignal<T extends string> = {
  value: T;
  patterns: readonly RegExp[];
};

type PreferenceSource = typeof PREFERENCE_SOURCE_EXPLICIT | typeof PREFERENCE_SOURCE_LEARNED;
type PreferenceVoteMap<T extends string> = Partial<Record<T, number>>;
type LearnedStylePreferenceSignals = {
  summaryStyleVotes: PreferenceVoteMap<SummaryStylePreferenceValue>;
  toneVotes: PreferenceVoteMap<TonePreferenceValue>;
};

const SUMMARY_STYLE_PREFERENCE_SIGNALS: readonly PreferenceSignal<SummaryStylePreferenceValue>[] = [
  {
    value: "verbose",
    patterns: [
      /\b(?:summary|summar(?:ize|y)|close-?out|final answer|response|answer|wrap-?up)\b[\s\S]{0,40}\b(?:verbose|detailed|detail-rich|thorough|comprehensive|step-by-step|walkthrough|full)\b/i,
      /\b(?:explain|walk through|go into)\b[\s\S]{0,24}\b(?:detail|details)\b/i,
      /(?:收尾|总结|结论|回复|回答|最后)(?:[^\n。；,，]{0,16})(?:详细|展开|多写点|讲清楚|具体一点|细一点)/,
    ],
  },
  {
    value: "concise",
    patterns: [
      /\b(?:summary|summar(?:ize|y)|close-?out|final answer|response|answer|wrap-?up)\b[\s\S]{0,40}\b(?:concise|brief|short|tight|high-?level|just the answer)\b/i,
      /\b(?:keep|make|stay)\s+(?:the\s+)?(?:summary|close-?out|final answer|response|answer|wrap-?up)?[\s\S]{0,20}\b(?:concise|brief|short|tight|high-?level)\b/i,
      /\b(?:just the answer|no long explanation|skip the long explanation)\b/i,
      /(?:收尾|总结|结论|回复|回答|最后)(?:[^\n。；,，]{0,16})(?:简洁|简短|精简|短一点|别太长|不要太长|不要长篇大论|直接给结论)/,
    ],
  },
];

const TONE_PREFERENCE_SIGNALS: readonly PreferenceSignal<TonePreferenceValue>[] = [
  {
    value: "direct",
    patterns: [
      /\b(?:use|keep|write in|respond in)\s+(?:a|an)?\s*direct\s+(?:tone|voice)\b/i,
      /\b(?:tone|voice)\s*(?:should be|should stay|=|:)?\s*direct\b/i,
      /\bdirect\s+(?:tone|voice)\b/i,
      /\b(?:be|stay|keep it|make it|respond|write)\s+(?:more\s+)?direct\b/i,
      /\b(?:straight to the point|no fluff|skip the fluff)\b/i,
      /(?:语气|口吻|风格|表达)(?:[^\n。；,，]{0,8})(?:直接|干脆)(?:一点|些|点)?/,
      /(?:直接|干脆)(?:一点|些|点)?(?:的)?(?:语气|口吻|风格|表达)/,
    ],
  },
  {
    value: "friendly",
    patterns: [
      /\b(?:use|keep|write in|respond in)\s+(?:a|an)?\s*friendly\s+(?:tone|voice)\b/i,
      /\b(?:tone|voice)\s*(?:should be|should stay|=|:)?\s*friendly\b/i,
      /\bfriendly\s+(?:tone|voice)\b/i,
      /\b(?:be|stay|keep it|make it)\s+(?:more\s+)?(?:friendly|approachable)\b/i,
      /(?:语气|口吻|风格|表达)(?:[^\n。；,，]{0,8})(?:友好|亲切)(?:一点|些|点)?/,
      /(?:友好|亲切)(?:一点|些|点)?(?:的)?(?:语气|口吻|风格|表达)/,
    ],
  },
  {
    value: "formal",
    patterns: [
      /\b(?:use|keep|write in|respond in)\s+(?:a|an)?\s*formal\s+(?:tone|voice)\b/i,
      /\b(?:tone|voice)\s*(?:should be|should stay|=|:)?\s*formal\b/i,
      /\bformal\s+(?:tone|voice)\b/i,
      /\b(?:be|stay|keep it|make it)\s+(?:more\s+)?(?:formal|professional)\b/i,
      /(?:语气|口吻|风格|表达)(?:[^\n。；,，]{0,8})(?:正式|专业)(?:一点|些|点)?/,
      /(?:正式|专业)(?:一点|些|点)?(?:的)?(?:语气|口吻|风格|表达)/,
    ],
  },
  {
    value: "warm",
    patterns: [
      /\b(?:use|keep|write in|respond in)\s+(?:a|an)?\s*warm\s+(?:tone|voice)\b/i,
      /\b(?:tone|voice)\s*(?:should be|should stay|=|:)?\s*warm\b/i,
      /\bwarm\s+(?:tone|voice)\b/i,
      /\b(?:be|stay|keep it|make it)\s+(?:more\s+)?(?:warm|supportive)\b/i,
      /(?:语气|口吻|风格|表达)(?:[^\n。；,，]{0,8})(?:温和|温暖)(?:一点|些|点)?/,
      /(?:温和|温暖)(?:一点|些|点)?(?:的)?(?:语气|口吻|风格|表达)/,
    ],
  },
  {
    value: "casual",
    patterns: [
      /\b(?:use|keep|write in|respond in)\s+(?:a|an)?\s*casual\s+(?:tone|voice)\b/i,
      /\b(?:tone|voice)\s*(?:should be|should stay|=|:)?\s*casual\b/i,
      /\bcasual\s+(?:tone|voice)\b/i,
      /\b(?:be|stay|keep it|make it)\s+(?:more\s+)?(?:casual|conversational)\b/i,
      /(?:语气|口吻|风格|表达)(?:[^\n。；,，]{0,8})(?:轻松|随意|口语|自然)(?:一点|些|点)?/,
      /(?:轻松|随意|口语|自然)(?:一点|些|点)?(?:的)?(?:语气|口吻|风格|表达)/,
    ],
  },
];

export async function persistTaskRunResult(
  params: TaskRunPersistenceRequest,
): Promise<TaskRunResult> {
  const enrichedStructuredOutput = enrichStructuredOutputWithToolObservability({
    structuredOutput: params.structuredOutput,
    events: params.events,
  });
  const persistedSession = await persistSession({
    workspaceRoot: params.workspaceRoot,
    task: params.task,
    taskRunStatus: params.status,
    taskRunStatusHistory: params.statusHistory,
    taskRunRuntimeConfig: params.runtimeConfig,
    taskRunFinalSummary: params.finalSummary,
    taskRunErrorMessage: params.errorMessage,
    taskRunStructuredOutput: enrichedStructuredOutput,
    taskContextSummary: params.taskContextSummary,
    taskContextPrompt: params.taskContextPrompt,
    events: params.events,
    taskRunChangeLedger: buildChangeLedgerFromEvents(params.events),
  });
  await persistRunMemory({
    workspaceRoot: params.workspaceRoot,
    task: params.task,
    sessionPath: persistedSession.sessionPath,
    finalSummary: params.finalSummary ?? params.errorMessage ?? "",
    status: params.status,
    structuredOutput: enrichedStructuredOutput,
  });
  await persistLearnedUserPreferences({
    task: params.task,
    approvalMode: params.approvalMode,
    status: params.status,
    structuredOutput: enrichedStructuredOutput,
    events: params.events,
    taskContextSummary: params.taskContextSummary,
  });

  return {
    status: params.status,
    statusHistory: params.statusHistory,
    finalSummary: params.finalSummary ?? "",
    events: params.events,
    sessionPath: persistedSession.sessionPath,
    structuredOutput: enrichedStructuredOutput,
    taskContextSummary: params.taskContextSummary,
    taskContextPrompt: params.taskContextPrompt,
    changeLedger: cloneChangeLedger(buildChangeLedgerFromEvents(params.events)),
  };
}

function enrichStructuredOutputWithToolObservability(params: {
  structuredOutput?: TaskRunPersistenceRequest["structuredOutput"];
  events: readonly SessionEvent[];
}) {
  const base = params.structuredOutput ?? createEmptyTaskRunStructuredOutput();
  return {
    ...base,
    toolObservability: collectToolObservabilitySummary(params.events),
  };
}

export async function persistSuccessfulTaskRun(
  params: PersistSuccessfulTaskRunRequest,
): Promise<TaskRunResult> {
  return persistTaskRunResult({
    task: params.task,
    workspaceRoot: params.workspaceRoot,
    runtimeConfig: params.runtimeConfig,
    approvalMode: params.approvalMode,
    status: params.status,
    statusHistory: params.statusHistory,
    finalSummary: params.finalSummary,
    events: params.events,
    structuredOutput: params.structuredOutput,
    taskContextSummary: params.taskContextSummary,
    taskContextPrompt: params.taskContextPrompt,
  });
}

export async function persistFailedTaskRun(
  params: PersistFailedTaskRunRequest,
): Promise<TaskRunResult> {
  const events = getTaskRunFailureEvents(params);
  const errorMessage = getTaskRunFailureDetail(params.error);
  const stepTelemetry =
    params.error instanceof AgentRunError ? params.error.stepTelemetry : undefined;
  const structuredOutput = {
    ...createEmptyTaskRunStructuredOutput(),
    stepCounts: toTaskRunStepCounts(stepTelemetry),
    failureTelemetry: deriveTaskRunFailureTelemetry({
      events,
      stepTelemetry,
      finalStatus: "failed",
      error: params.error,
    }),
  };
  return persistTaskRunResult({
    task: params.request.task,
    workspaceRoot: params.request.workspaceRoot,
    runtimeConfig: {
      provider: params.request.provider ?? "openai-compatible",
      modelName: params.request.modelName ?? null,
      agentMode: params.request.agentMode ?? "single",
      approvalMode: params.request.approvalMode,
      verifyMode: params.request.verifyMode ?? "auto",
    },
    status: "failed",
    statusHistory: params.statusHistory,
    errorMessage,
    events,
    structuredOutput,
    taskContextSummary: params.taskContextSummary,
    taskContextPrompt: params.taskContextPrompt,
  });
}

function getTaskRunFailureEvents(
  params: TaskRunFailureContext,
): SessionEvent[] {
  if (params.error instanceof AgentRunError) {
    return params.error.events;
  }

  const timestamp = new Date().toISOString();
  return [
    ...(params.request.priorEvents ?? []),
    {
      timestamp,
      role: "user",
      content: params.request.task,
    },
    {
      timestamp,
      role: "system",
      content: `Task failed before agent completion: ${getTaskRunFailureDetail(params.error)}`,
    },
  ];
}

async function persistLearnedUserPreferences(params: {
  task?: string;
  approvalMode?: TaskRunPersistenceRequest["approvalMode"];
  status: TaskRunPersistenceRequest["status"];
  structuredOutput: TaskRunPersistenceRequest["structuredOutput"];
  events: readonly SessionEvent[];
  taskContextSummary?: TaskContextSurfaceSummary | null;
}): Promise<void> {
  if (process.env[DISABLE_LEARNED_USER_PREFERENCES_ENV] === "1") {
    return;
  }

  const learnedCommands = collectLearnedVerificationCommands(params);
  const learnedApprovalMode = collectLearnedApprovalMode(params);
  const learnedStyleSignals = collectLearnedStylePreferenceSignals(params);
  if (
    learnedCommands.length === 0 &&
    !learnedApprovalMode &&
    !hasLearnedStyleSignals(learnedStyleSignals)
  ) {
    return;
  }

  try {
    const preferences = await loadUserPreferencesValue();
    let changed = false;
    const nextPreferences: Record<string, unknown> = {
      ...preferences,
    };

    if (learnedApprovalMode) {
      const currentApprovalMode =
        typeof preferences[APPROVAL_MODE_PREFERENCE_KEY] === "string"
          ? preferences[APPROVAL_MODE_PREFERENCE_KEY]
          : null;
      if (currentApprovalMode !== learnedApprovalMode) {
        nextPreferences[APPROVAL_MODE_PREFERENCE_KEY] = learnedApprovalMode;
        changed = true;
      }
    }

    if (hasLearnedStyleSignals(learnedStyleSignals)) {
      const mergedSummaryStyleVotes = mergePreferenceVotes(
        readLearnedPreferenceVotes<SummaryStylePreferenceValue>(
          preferences,
          "summaryStyleVotes",
        ),
        learnedStyleSignals.summaryStyleVotes,
      );
      const mergedToneVotes = mergePreferenceVotes(
        readLearnedPreferenceVotes<TonePreferenceValue>(
          preferences,
          "toneVotes",
        ),
        learnedStyleSignals.toneVotes,
      );
      setNestedPreferenceValue(
        nextPreferences,
        [USER_PREFERENCES_LEARNED_KEY, "summaryStyleVotes"],
        mergedSummaryStyleVotes,
      );
      setNestedPreferenceValue(
        nextPreferences,
        [USER_PREFERENCES_LEARNED_KEY, "toneVotes"],
        mergedToneVotes,
      );
      changed = true;

      const learnedSummaryStyle = resolveLearnedPreferenceWinner(
        mergedSummaryStyleVotes,
      );
      if (
        learnedSummaryStyle &&
        !isExplicitPreferenceSource(preferences, "summaryStyle")
      ) {
        const currentSummaryStyle =
          typeof preferences[SUMMARY_STYLE_PREFERENCE_KEY] === "string"
            ? preferences[SUMMARY_STYLE_PREFERENCE_KEY]
            : null;
        if (currentSummaryStyle !== learnedSummaryStyle) {
          nextPreferences[SUMMARY_STYLE_PREFERENCE_KEY] = learnedSummaryStyle;
          changed = true;
        }
        setPreferenceSource(nextPreferences, "summaryStyle", PREFERENCE_SOURCE_LEARNED);
        changed = true;
      }

      const learnedTone = resolveLearnedPreferenceWinner(mergedToneVotes);
      if (
        learnedTone &&
        !isExplicitPreferenceSource(preferences, "profileTone")
      ) {
        const currentTone = getNestedStringPreference(preferences, [
          PROFILE_PREFERENCE_KEY,
          PROFILE_TONE_PREFERENCE_KEY,
        ]);
        if (currentTone !== learnedTone) {
          setNestedPreferenceValue(
            nextPreferences,
            [PROFILE_PREFERENCE_KEY, PROFILE_TONE_PREFERENCE_KEY],
            learnedTone,
          );
          changed = true;
        }
        setPreferenceSource(nextPreferences, "profileTone", PREFERENCE_SOURCE_LEARNED);
        changed = true;
      }
    }

    if (learnedCommands.length > 0) {
      const mergedCommands = mergePreferredVerificationCommands(
        preferences[PREFERRED_VERIFICATION_COMMANDS_KEY],
        learnedCommands,
      );
      if (
        !hasSameStringEntries(
          preferences[PREFERRED_VERIFICATION_COMMANDS_KEY],
          mergedCommands,
        )
      ) {
        nextPreferences[PREFERRED_VERIFICATION_COMMANDS_KEY] = mergedCommands;
        changed = true;
      }
    }

    if (!changed) {
      return;
    }

    await writeUserPreferencesValue(nextPreferences);
  } catch (error) {
    if (!isUserPreferencesPersistenceError(error)) {
      throw error;
    }
  }
}

function collectLearnedVerificationCommands(params: {
  approvalMode?: TaskRunPersistenceRequest["approvalMode"];
  status: TaskRunPersistenceRequest["status"];
  structuredOutput: TaskRunPersistenceRequest["structuredOutput"];
  events: readonly SessionEvent[];
  taskContextSummary?: TaskContextSurfaceSummary | null;
}): readonly string[] {
  if (params.status !== "completed" || !params.structuredOutput) {
    return [];
  }

  const successfulShellCommands = new Set(
    collectShellCommandEvidence(params.events)
      .filter((entry) => entry.ok)
      .map((entry) => entry.command.trim())
      .filter((entry) => entry.length > 0),
  );
  if (successfulShellCommands.size === 0) {
    return [];
  }

  const candidateCommands = new Set<string>();
  for (const command of params.structuredOutput.verificationPlan?.commands ?? []) {
    const trimmed = command.command.trim();
    if (trimmed.length > 0) {
      candidateCommands.add(trimmed);
    }
  }

  const verificationArtifact = params.structuredOutput.artifacts.find((artifact) =>
    artifact.type === "verification-result"
  );
  if (verificationArtifact?.type === "verification-result") {
    for (const command of (verificationArtifact.data as VerificationOutcome).commands) {
      const trimmed = command.trim();
      if (trimmed.length > 0) {
        candidateCommands.add(trimmed);
      }
    }
  }

  return [...candidateCommands]
    .filter((command) => successfulShellCommands.has(command))
    .slice(0, USER_PREFERENCES_COMMAND_LIMIT);
}

function collectLearnedApprovalMode(params: {
  approvalMode?: TaskRunPersistenceRequest["approvalMode"];
  status: TaskRunPersistenceRequest["status"];
}): "always" | "never" | null {
  if (params.status !== "completed") {
    return null;
  }

  return params.approvalMode === "always" || params.approvalMode === "never"
    ? params.approvalMode
    : null;
}

function collectLearnedStylePreferenceSignals(params: {
  task?: string;
  status: TaskRunPersistenceRequest["status"];
  events: readonly SessionEvent[];
  taskContextSummary?: TaskContextSurfaceSummary | null;
}): LearnedStylePreferenceSignals {
  if (params.status !== "completed") {
    return {
      summaryStyleVotes: {},
      toneVotes: {},
    };
  }

  const summaryStyleVotes: PreferenceVoteMap<SummaryStylePreferenceValue> = {};
  const toneVotes: PreferenceVoteMap<TonePreferenceValue> = {};
  for (const message of collectLatestUserPreferenceMessages(params)) {
    mergePreferenceVoteMapsInPlace(
      summaryStyleVotes,
      extractSummaryStylePreferenceVotes(message),
    );
    mergePreferenceVoteMapsInPlace(
      toneVotes,
      extractTonePreferenceVotes(message),
    );
  }
  mergePreferenceVoteMapsInPlace(
    summaryStyleVotes,
    collectBehavioralSummaryStyleVotes(params.taskContextSummary),
  );

  return {
    summaryStyleVotes,
    toneVotes,
  };
}

function hasLearnedStyleSignals(
  value: LearnedStylePreferenceSignals,
): boolean {
  return (
    Object.keys(value.summaryStyleVotes).length > 0 ||
    Object.keys(value.toneVotes).length > 0
  );
}

function extractSummaryStylePreferenceVotes(
  value: string,
): PreferenceVoteMap<SummaryStylePreferenceValue> {
  const votes: PreferenceVoteMap<SummaryStylePreferenceValue> = {};
  const explicitAssignment =
    value.match(/\bsummaryStyle\s*[:=]\s*([a-z][\w-]*)/i)?.[1]?.trim().toLowerCase() ??
    null;
  if (
    explicitAssignment === "concise" ||
    explicitAssignment === "verbose"
  ) {
    votes[explicitAssignment] = (votes[explicitAssignment] ?? 0) + 5;
  }

  addPatternSignalVotes(votes, value, SUMMARY_STYLE_PREFERENCE_SIGNALS, 3);
  if (/\b(?:tl;dr|high level|briefly|tight scope|short close-?out)\b/i.test(value)) {
    votes.concise = (votes.concise ?? 0) + 2;
  }
  if (/\b(?:walkthrough|full details|write everything down|expanded close-?out)\b/i.test(value)) {
    votes.verbose = (votes.verbose ?? 0) + 2;
  }

  return votes;
}

function extractTonePreferenceVotes(
  value: string,
): PreferenceVoteMap<TonePreferenceValue> {
  const votes: PreferenceVoteMap<TonePreferenceValue> = {};
  const explicitAssignment =
    value.match(/\b(?:profile\.)?tone\s*[:=]\s*([a-z][\w-]*)/i)?.[1]?.trim().toLowerCase() ??
    null;
  if (isTonePreferenceValue(explicitAssignment)) {
    votes[explicitAssignment] = (votes[explicitAssignment] ?? 0) + 5;
  }

  addPatternSignalVotes(votes, value, TONE_PREFERENCE_SIGNALS, 3);
  const normalized = value.trim();
  if (/[!?]{2,}|(?:哈哈|hh|lol)\b/i.test(normalized)) {
    votes.casual = (votes.casual ?? 0) + 1;
  }
  if (/\b(?:please|thanks|thank you|appreciate it)\b/i.test(normalized)) {
    votes.friendly = (votes.friendly ?? 0) + 1;
    votes.warm = (votes.warm ?? 0) + 1;
  }
  if (/\b(?:must|do not|don't|avoid|need to|should)\b/i.test(normalized)) {
    votes.direct = (votes.direct ?? 0) + 1;
  }
  if (/[。；]|(?:请|麻烦|劳烦|烦请)/.test(normalized)) {
    votes.formal = (votes.formal ?? 0) + 1;
  }

  return votes;
}

function collectBehavioralSummaryStyleVotes(
  summary: TaskContextSurfaceSummary | null | undefined,
): PreferenceVoteMap<SummaryStylePreferenceValue> {
  if (!summary) {
    return {};
  }

  const votes: PreferenceVoteMap<SummaryStylePreferenceValue> = {};
  if (
    summary.compactionMode === "focused" ||
    summary.promptSize.compactedChars <= 3500 ||
    summary.truncatedSections.length >= 2
  ) {
    votes.concise = (votes.concise ?? 0) + 1;
  }
  if (
    summary.compactionMode === "default" &&
    summary.promptSize.compactedChars >= 4500 &&
    summary.referencedFileCount >= 2
  ) {
    votes.verbose = (votes.verbose ?? 0) + 1;
  }

  return votes;
}

function addPatternSignalVotes<const T extends string>(
  target: PreferenceVoteMap<T>,
  value: string,
  signals: readonly PreferenceSignal<T>[],
  weight: number,
): void {
  for (const signal of signals) {
    if (signal.patterns.some((pattern) => pattern.test(value))) {
      target[signal.value] = (target[signal.value] ?? 0) + weight;
    }
  }
}

function isTonePreferenceValue(value: string | null): value is TonePreferenceValue {
  return (
    value === "direct" ||
    value === "friendly" ||
    value === "formal" ||
    value === "warm" ||
    value === "casual"
  );
}

function mergePreferenceVotes<const T extends string>(
  current: PreferenceVoteMap<T>,
  learned: PreferenceVoteMap<T>,
): PreferenceVoteMap<T> {
  const merged: PreferenceVoteMap<T> = { ...current };
  mergePreferenceVoteMapsInPlace(merged, learned);
  return merged;
}

function mergePreferenceVoteMapsInPlace<const T extends string>(
  target: PreferenceVoteMap<T>,
  source: PreferenceVoteMap<T>,
): void {
  for (const [key, value] of Object.entries(source) as Array<[T, number | undefined]>) {
    if (!value || value <= 0) {
      continue;
    }

    target[key] = (target[key] ?? 0) + value;
  }
}

function readLearnedPreferenceVotes<const T extends string>(
  preferences: Record<string, unknown>,
  key: string,
): PreferenceVoteMap<T> {
  const learned = preferences[USER_PREFERENCES_LEARNED_KEY];
  if (!learned || typeof learned !== "object" || Array.isArray(learned)) {
    return {};
  }

  const value = (learned as Record<string, unknown>)[key];
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }

  const normalized: PreferenceVoteMap<T> = {};
  for (const [candidateKey, candidateValue] of Object.entries(value)) {
    if (
      typeof candidateValue === "number" &&
      Number.isFinite(candidateValue) &&
      candidateValue > 0
    ) {
      normalized[candidateKey as T] = candidateValue;
    }
  }

  return normalized;
}

function resolveLearnedPreferenceWinner<const T extends string>(
  votes: PreferenceVoteMap<T>,
): T | null {
  const ranked = Object.entries(votes)
    .filter((entry): entry is [T, number] =>
      typeof entry[1] === "number" && entry[1] > 0
    )
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]));
  if (ranked.length === 0) {
    return null;
  }

  const [winner, winnerScore] = ranked[0]!;
  const runnerUpScore = ranked[1]?.[1] ?? 0;
  return winnerScore >= runnerUpScore + 2 ? winner : null;
}

function mergePreferredVerificationCommands(
  currentValue: unknown,
  learnedCommands: readonly string[],
): readonly string[] {
  return [
    ...new Set([
      ...coerceStringList(currentValue),
      ...learnedCommands.filter((command) => command.trim().length > 0),
    ]),
  ].slice(0, USER_PREFERENCES_COMMAND_LIMIT);
}

function hasSameStringEntries(
  currentValue: unknown,
  nextValue: readonly string[],
): boolean {
  const currentEntries = coerceStringList(currentValue);
  return currentEntries.length === nextValue.length &&
    currentEntries.every((entry, index) => entry === nextValue[index]);
}

function coerceStringList(value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function collectLatestUserPreferenceMessages(params: {
  task?: string;
  events: readonly SessionEvent[];
}): readonly string[] {
  const candidates = [
    ...params.events
      .filter((event) => event.role === "user")
      .map((event) => event.content.trim())
      .filter((content) => content.length > 0),
    params.task?.trim() ?? "",
  ].filter((content) => content.length > 0);

  const seen = new Set<string>();
  const ordered: string[] = [];

  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    const candidate = candidates[index]!;
    if (seen.has(candidate)) {
      continue;
    }

    seen.add(candidate);
    ordered.push(candidate);
  }

  return ordered;
}

function isExplicitPreferenceSource(
  preferences: Record<string, unknown>,
  key: "summaryStyle" | "profileTone",
): boolean {
  const source = getPreferenceSource(preferences, key);
  if (source === PREFERENCE_SOURCE_EXPLICIT) {
    return true;
  }

  if (source === PREFERENCE_SOURCE_LEARNED) {
    return false;
  }

  if (key === "summaryStyle") {
    if (hasLearnedPreferenceVotes(preferences, "summaryStyleVotes")) {
      return false;
    }

    return typeof preferences[SUMMARY_STYLE_PREFERENCE_KEY] === "string";
  }

  if (hasLearnedPreferenceVotes(preferences, "toneVotes")) {
    return false;
  }

  return getNestedStringPreference(preferences, [
    PROFILE_PREFERENCE_KEY,
    PROFILE_TONE_PREFERENCE_KEY,
  ]) !== null;
}

function getPreferenceSource(
  preferences: Record<string, unknown>,
  key: "summaryStyle" | "profileTone",
): PreferenceSource | null {
  const source = getNestedStringPreference(preferences, [
    USER_PREFERENCES_META_KEY,
    "preferenceSources",
    key,
  ]);
  return source === PREFERENCE_SOURCE_EXPLICIT || source === PREFERENCE_SOURCE_LEARNED
    ? source
    : null;
}

function setPreferenceSource(
  preferences: Record<string, unknown>,
  key: "summaryStyle" | "profileTone",
  source: PreferenceSource,
): void {
  setNestedPreferenceValue(
    preferences,
    [USER_PREFERENCES_META_KEY, "preferenceSources", key],
    source,
  );
}

function hasLearnedPreferenceVotes(
  preferences: Record<string, unknown>,
  key: "summaryStyleVotes" | "toneVotes",
): boolean {
  return Object.keys(readLearnedPreferenceVotes(preferences, key)).length > 0;
}

function getNestedStringPreference(
  value: Record<string, unknown>,
  path: readonly string[],
): string | null {
  let cursor: unknown = value;

  for (const segment of path) {
    if (!cursor || typeof cursor !== "object" || Array.isArray(cursor)) {
      return null;
    }

    cursor = (cursor as Record<string, unknown>)[segment];
  }

  return typeof cursor === "string" ? cursor : null;
}

function setNestedPreferenceValue(
  target: Record<string, unknown>,
  path: readonly string[],
  value: unknown,
): void {
  let cursor: Record<string, unknown> = target;

  for (const segment of path.slice(0, -1)) {
    const next = cursor[segment];
    if (!next || typeof next !== "object" || Array.isArray(next)) {
      cursor[segment] = {};
    } else {
      cursor[segment] = { ...(next as Record<string, unknown>) };
    }

    cursor = cursor[segment] as Record<string, unknown>;
  }

  cursor[path[path.length - 1]!] = value;
}

function isUserPreferencesPersistenceError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error.code === "EACCES" ||
      error.code === "EPERM" ||
      error.code === "EROFS")
  );
}
