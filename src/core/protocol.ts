import type { ToolName } from "../tools/base.js";
import { z } from "zod";

export const knownToolNames = [
  "read_file",
  "write_file",
  "replace_range",
  "grep",
  "shell",
  "list_files",
  "apply_patch",
  "repo_overview",
  "repo_projects",
  "repo_neighbors",
  "repo_dependency_path",
  "repo_impact",
  "repo_external_dependency",
  "repo_symbols",
  "repo_symbol_graph",
  "repo_symbol_references",
] as const satisfies readonly ToolName[];

export const finalAnswerSchema = z.object({
  type: z.literal("final"),
  summary: z.string().min(1),
  artifact: z.unknown().optional(),
}).strict();

export const toolCallSchema = z.object({
  type: z.literal("tool"),
  tool: z.custom<ToolName>(value =>
    knownToolNames.includes(String(value) as ToolName),
  ),
  rationale: z.string().min(1).optional(),
  args: z.record(z.unknown()),
}).strict();

export const toolBatchSchema = z.object({
  type: z.literal("batch"),
  steps: z.array(toolCallSchema).min(1).max(3),
}).strict();

export const agentStepSchema = z.union([finalAnswerSchema, toolCallSchema]);

export type FinalAnswer = z.infer<typeof finalAnswerSchema>;
export type ToolCallStep = z.infer<typeof toolCallSchema>;
export type AgentStep = z.infer<typeof agentStepSchema>;
export type AgentStepBatch = z.infer<typeof toolBatchSchema>;
export type AgentTurn = AgentStep | AgentStepBatch;
export type AgentProtocolParseErrorCategory =
  | "multiple-json"
  | "tool-final-mixed"
  | "schema-mismatch"
  | "invalid-json"
  | "tool-like-markup"
  | "empty-response";

export class AgentProtocolParseError extends Error {
  constructor(
    message: string,
    readonly category: AgentProtocolParseErrorCategory,
    readonly recoverable: boolean,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "AgentProtocolParseError";
  }
}

export function getAgentProtocolParseErrorClassification(
  error: unknown,
): { category: AgentProtocolParseErrorCategory; recoverable: boolean } {
  if (error instanceof AgentProtocolParseError) {
    return {
      category: error.category,
      recoverable: error.recoverable,
    };
  }

  return {
    category: "schema-mismatch",
    recoverable: true,
  };
}

export function extractJsonBlock(raw: string): string {
  const fenced = raw.match(/```json\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    return fenced[1].trim();
  }

  const plainFence = raw.match(/```\s*([\s\S]*?)```/i);
  if (plainFence?.[1]) {
    return plainFence[1].trim();
  }

  const trimmed = raw.trim();
  const inlineCandidate = extractFirstInlineJsonCandidate(trimmed);
  return inlineCandidate ?? trimmed;
}

export function extractJsonCandidates(raw: string): readonly string[] {
  const trimmed = raw.trim();
  if (!trimmed) {
    return [];
  }

  const candidates: string[] = [];
  const fencedRanges: Array<{ start: number; end: number }> = [];
  const fencedMatches = [
    ...trimmed.matchAll(/```json\s*([\s\S]*?)```/gi),
    ...trimmed.matchAll(/```\s*([\s\S]*?)```/gi),
  ].sort((left, right) => (left.index ?? 0) - (right.index ?? 0));
  for (const match of fencedMatches) {
    const start = match.index ?? -1;
    const end = start + match[0].length;
    if (
      start < 0 ||
      fencedRanges.some((range) => start < range.end && end > range.start)
    ) {
      continue;
    }
    fencedRanges.push({ start, end });

    const content = match[1]?.trim();
    if (!content) {
      continue;
    }

    const inlineCandidates = extractSequentialBalancedJsonCandidates(content);
    if (inlineCandidates.length > 0) {
      candidates.push(...inlineCandidates);
      continue;
    }

    candidates.push(content);
  }

  let cursor = 0;
  for (const range of fencedRanges) {
    if (cursor < range.start) {
      candidates.push(
        ...extractSequentialBalancedJsonCandidates(
          trimmed.slice(cursor, range.start),
        ),
      );
    }
    cursor = Math.max(cursor, range.end);
  }
  if (cursor < trimmed.length) {
    candidates.push(
      ...extractSequentialBalancedJsonCandidates(trimmed.slice(cursor)),
    );
  }

  return candidates;
}

export function parseAgentStepFromRaw(raw: string): AgentStep {
  const candidates = extractJsonCandidates(raw);
  const evaluations = candidates.map((candidate) =>
    evaluateJsonCandidate(candidate, candidates.length)
  );
  const validSteps = evaluations
    .filter((evaluation): evaluation is JsonCandidateEvaluation & { step: AgentStep } =>
      evaluation.step !== null
    );

  if (validSteps.length === 1) {
    return validSteps[0].step;
  }

  if (validSteps.length > 1) {
    const lastValidStep = validSteps.at(-1)?.step;
    if (lastValidStep?.type === "final") {
      return lastValidStep;
    }

    throw createProtocolParseError(
      "Model returned multiple adjacent JSON objects instead of the required single JSON object.",
      "multiple-json",
      true,
    );
  }

  const sawStructuredCandidate = evaluations.some((evaluation) =>
    evaluation.sawStructuredCandidate
  );
  const lastStructuredError = [...evaluations]
    .reverse()
    .find((evaluation) => evaluation.error)?.error ?? null;

  if (sawStructuredCandidate) {
    if (lastStructuredError instanceof AgentProtocolParseError) {
      throw lastStructuredError;
    }

    throw createProtocolParseError(
      lastStructuredError instanceof Error
        ? lastStructuredError.message
        : "Model returned structured-looking output that did not match the agent step protocol.",
      lastStructuredError instanceof SyntaxError ? "invalid-json" : "schema-mismatch",
      true,
      lastStructuredError,
    );
  }

  const fallback = normalizePlainTextAgentStep(raw);
  if (fallback) {
    return agentStepSchema.parse(fallback);
  }

  if (isToolCallLikePlainText(raw)) {
    throw createProtocolParseError(
      "Model returned tool-call-like markup instead of the required JSON object.",
      "tool-like-markup",
      false,
    );
  }

  throw createProtocolParseError(
    "Model returned an empty response.",
    "empty-response",
    true,
  );
}

export function parseAgentTurnFromRaw(raw: string): AgentTurn {
  const candidates = extractJsonCandidates(raw);
  const evaluations = candidates.map((candidate) =>
    evaluateJsonTurnCandidate(candidate, candidates.length)
  );
  const validTurns = evaluations
    .filter((evaluation): evaluation is JsonTurnCandidateEvaluation & { turn: AgentTurn } =>
      evaluation.turn !== null
    );
  const executableTurns = validTurns.filter((evaluation) =>
    evaluation.turn.type === "tool" || evaluation.turn.type === "batch"
  );
  const finalTurns = validTurns.filter((evaluation) => evaluation.turn.type === "final");

  if (validTurns.length === 1) {
    return validTurns[0].turn;
  }

  if (
    executableTurns.length === 1 &&
    finalTurns.length >= 1 &&
    validTurns.length === executableTurns.length + finalTurns.length &&
    executableTurns[0].sourceKind !== "array"
  ) {
    return executableTurns[0].turn;
  }

  if (validTurns.length > 1) {
    const lastValidTurn = validTurns.at(-1)?.turn;
    if (lastValidTurn?.type === "final" && executableTurns.length === 0) {
      return lastValidTurn;
    }

    throw createProtocolParseError(
      "Model returned multiple structured payloads. Return exactly one JSON object; if multiple tools are needed, use one batch object with type=batch.",
      "multiple-json",
      true,
    );
  }

  const sawStructuredCandidate = evaluations.some((evaluation) =>
    evaluation.sawStructuredCandidate
  );
  const lastStructuredError = [...evaluations]
    .reverse()
    .find((evaluation) => evaluation.error)?.error ?? null;

  if (sawStructuredCandidate) {
    if (lastStructuredError instanceof AgentProtocolParseError) {
      throw lastStructuredError;
    }

    throw createProtocolParseError(
      lastStructuredError instanceof Error
        ? lastStructuredError.message
        : "Model returned structured-looking output that did not match the agent step protocol.",
      lastStructuredError instanceof SyntaxError ? "invalid-json" : "schema-mismatch",
      true,
      lastStructuredError,
    );
  }

  const fallback = normalizePlainTextAgentStep(raw);
  if (fallback) {
    return agentStepSchema.parse(fallback);
  }

  if (isToolCallLikePlainText(raw)) {
    throw createProtocolParseError(
      "Model returned tool-call-like markup instead of the required JSON object.",
      "tool-like-markup",
      false,
    );
  }

  throw createProtocolParseError(
    "Model returned an empty response.",
    "empty-response",
    true,
  );
}

export function hasMixedToolFinalPayload(raw: string): boolean {
  const candidates = extractJsonCandidates(raw);
  const evaluations = candidates.map((candidate) =>
    evaluateJsonTurnCandidate(candidate, candidates.length)
  );
  const hasExecutableTurn = evaluations.some((evaluation) =>
    evaluation.turn?.type === "tool" || evaluation.turn?.type === "batch"
  );
  const hasFinalTurn = evaluations.some((evaluation) =>
    evaluation.turn?.type === "final"
  );
  const hasInlineFinalLikeFields = evaluations.some((evaluation) =>
    evaluation.hasForbiddenFinalLikeFields &&
      (evaluation.turn?.type === "tool" || evaluation.turn?.type === "batch")
  );
  return (hasExecutableTurn && hasFinalTurn) || hasInlineFinalLikeFields;
}

export function recoverToolBatchFromRaw(raw: string): AgentStepBatch | null {
  const candidates = extractJsonCandidates(raw);
  if (candidates.length === 0) {
    return null;
  }

  const parsedCandidates: unknown[] = [];
  for (const candidate of candidates) {
    if (isIgnorableStructuredNoiseCandidate(candidate) && candidates.length > 1) {
      continue;
    }

    try {
      parsedCandidates.push(JSON.parse(candidate));
    } catch {
      return null;
    }
  }

  if (parsedCandidates.length === 0) {
    return null;
  }

  const firstPayload = parsedCandidates[0];
  if (
    looksLikeExplicitBatchPayload(firstPayload) &&
    !containsForbiddenFinalLikeFields(firstPayload)
  ) {
    const parsedBatch = toolBatchSchema.safeParse(
      normalizeAgentTurnPayload(firstPayload),
    );
    if (parsedBatch.success) {
      return parsedBatch.data;
    }
    return null;
  }

  const recoveredSteps: ToolCallStep[] = [];
  for (const payload of parsedCandidates) {
    const payloadEntries = Array.isArray(payload) ? payload : [payload];
    if (payloadEntries.length === 0) {
      return null;
    }

    for (const entry of payloadEntries) {
      if (
        isFinalLikePayload(entry) ||
        containsForbiddenFinalLikeFields(entry) ||
        looksLikeExplicitBatchPayload(entry)
      ) {
        return recoveredSteps.length >= 2 && recoveredSteps.length <= 3
          ? { type: "batch", steps: recoveredSteps }
          : null;
      }

      const normalized = normalizeAgentStepPayload(entry);
      const parsedStep = toolCallSchema.safeParse(normalized);
      if (!parsedStep.success) {
        return recoveredSteps.length >= 2 && recoveredSteps.length <= 3
          ? { type: "batch", steps: recoveredSteps }
          : null;
      }

      recoveredSteps.push(parsedStep.data);
      if (recoveredSteps.length > 3) {
        return null;
      }
    }
  }

  return recoveredSteps.length >= 2
    ? { type: "batch", steps: recoveredSteps }
    : null;
}

export function recoverFirstToolStepFromRaw(
  raw: string,
  predicate: (step: ToolCallStep) => boolean,
): ToolCallStep | null {
  const candidates = extractJsonCandidates(raw);
  if (candidates.length === 0) {
    return null;
  }

  for (const candidate of candidates) {
    if (isIgnorableStructuredNoiseCandidate(candidate) && candidates.length > 1) {
      continue;
    }

    let parsedCandidate: unknown;
    try {
      parsedCandidate = JSON.parse(candidate);
    } catch {
      return null;
    }

    const steps = recoverToolStepsFromPayload(parsedCandidate);
    for (const step of steps) {
      if (predicate(step)) {
        return step;
      }
    }
  }

  return null;
}

type JsonCandidateEvaluation = {
  candidate: string;
  step: AgentStep | null;
  error: unknown;
  sawStructuredCandidate: boolean;
};

type JsonTurnCandidateEvaluation = {
  candidate: string;
  turn: AgentTurn | null;
  error: unknown;
  sawStructuredCandidate: boolean;
  containsTool: boolean;
  containsFinal: boolean;
  hasForbiddenFinalLikeFields: boolean;
  sourceKind: "step" | "explicit-batch" | "array" | "invalid";
};

function evaluateJsonCandidate(
  candidate: string,
  candidateCount: number,
): JsonCandidateEvaluation {
  if (isIgnorableStructuredNoiseCandidate(candidate) && candidateCount > 1) {
    return {
      candidate,
      step: null,
      error: null,
      sawStructuredCandidate: false,
    };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(candidate);
  } catch (error) {
    return {
      candidate,
      step: null,
      error,
      sawStructuredCandidate: true,
    };
  }

  if (Array.isArray(parsedJson) && parsedJson.length !== 1) {
    return {
      candidate,
      step: null,
      error: createProtocolParseError(
        "Model returned multiple structured payloads instead of the required single JSON object.",
        "multiple-json",
        true,
      ),
      sawStructuredCandidate: true,
    };
  }

  const payload = Array.isArray(parsedJson) ? parsedJson[0] : parsedJson;
  const normalized = normalizeAgentStepPayload(payload);
  const parsedStep = agentStepSchema.safeParse(normalized);
  if (parsedStep.success) {
    return {
      candidate,
      step: parsedStep.data,
      error: null,
      sawStructuredCandidate: true,
    };
  }

  return {
    candidate,
    step: null,
    error: parsedStep.error,
    sawStructuredCandidate: true,
  };
}

function evaluateJsonTurnCandidate(
  candidate: string,
  candidateCount: number,
): JsonTurnCandidateEvaluation {
  if (isIgnorableStructuredNoiseCandidate(candidate) && candidateCount > 1) {
    return {
      candidate,
      turn: null,
      error: null,
      sawStructuredCandidate: false,
      containsTool: false,
      containsFinal: false,
      hasForbiddenFinalLikeFields: false,
      sourceKind: "invalid",
    };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(candidate);
  } catch (error) {
    return {
      candidate,
      turn: null,
      error,
      sawStructuredCandidate: true,
      containsTool: false,
      containsFinal: false,
      hasForbiddenFinalLikeFields: false,
      sourceKind: "invalid",
    };
  }

  if (Array.isArray(parsedJson)) {
    const containsTool = parsedJson.some((entry) => isToolLikePayload(entry));
    const containsFinal = parsedJson.some((entry) => isFinalLikePayload(entry));
    return {
      candidate,
      turn: null,
      error: createProtocolParseError(
        containsTool && containsFinal
          ? "Model mixed tool and final payloads inside a JSON array. Return exactly one JSON object; if multiple tools are needed, use one batch object with type=batch."
          : "Model returned a JSON array instead of the required single JSON object. If multiple tools are needed, use one batch object with type=batch.",
        containsTool && containsFinal ? "tool-final-mixed" : "multiple-json",
        true,
      ),
      sawStructuredCandidate: true,
      containsTool,
      containsFinal,
      hasForbiddenFinalLikeFields: false,
      sourceKind: "array",
    };
  }

  const hasForbiddenFinalLikeFields = containsForbiddenFinalLikeFields(
    parsedJson,
  );
  const executableTurnPayload = hasForbiddenFinalLikeFields
    ? stripForbiddenFinalLikeFields(parsedJson)
    : parsedJson;
  const normalizedTurnPayload = normalizeAgentTurnPayload(parsedJson);
  const normalizedExecutableTurnPayload = normalizeAgentTurnPayload(
    executableTurnPayload,
  );
  const parsedBatch = toolBatchSchema.safeParse(normalizedTurnPayload);
  if (parsedBatch.success) {
    return {
      candidate,
      turn: parsedBatch.data,
      error: null,
      sawStructuredCandidate: true,
      containsTool: true,
      containsFinal: false,
      hasForbiddenFinalLikeFields,
      sourceKind: "explicit-batch",
    };
  }
  if (hasForbiddenFinalLikeFields) {
    const salvagedBatch = toolBatchSchema.safeParse(normalizedExecutableTurnPayload);
    if (salvagedBatch.success) {
      return {
        candidate,
        turn: salvagedBatch.data,
        error: null,
        sawStructuredCandidate: true,
        containsTool: true,
        containsFinal: true,
        hasForbiddenFinalLikeFields: true,
        sourceKind: "explicit-batch",
      };
    }
  }

  const parsedStep = agentStepSchema.safeParse(normalizedTurnPayload);
  if (parsedStep.success) {
    return {
      candidate,
      turn: parsedStep.data,
      error: null,
      sawStructuredCandidate: true,
      containsTool: parsedStep.data.type === "tool",
      containsFinal: parsedStep.data.type === "final",
      hasForbiddenFinalLikeFields,
      sourceKind: "step",
    };
  }

  if (hasForbiddenFinalLikeFields) {
    const salvagedStep = agentStepSchema.safeParse(normalizedExecutableTurnPayload);
    if (salvagedStep.success) {
      return {
        candidate,
        turn: salvagedStep.data,
        error: null,
        sawStructuredCandidate: true,
        containsTool: salvagedStep.data.type === "tool",
        containsFinal: true,
        hasForbiddenFinalLikeFields: true,
        sourceKind: "step",
      };
    }
  }

  return {
    candidate,
    turn: null,
    error: parsedStep.error,
    sawStructuredCandidate: true,
    containsTool: isToolLikePayload(parsedJson),
    containsFinal: isFinalLikePayload(parsedJson),
    hasForbiddenFinalLikeFields,
    sourceKind: "invalid",
  };
}

function createProtocolParseError(
  message: string,
  category: AgentProtocolParseErrorCategory,
  recoverable: boolean,
  cause?: unknown,
): AgentProtocolParseError {
  return new AgentProtocolParseError(
    message,
    category,
    recoverable,
    cause === undefined ? undefined : { cause },
  );
}

function extractFirstInlineJsonCandidate(raw: string): string | null {
  const objectCandidate = extractBalancedJsonCandidate(raw, "{", "}");
  const arrayCandidate = extractBalancedJsonCandidate(raw, "[", "]");

  if (!objectCandidate) {
    return arrayCandidate;
  }

  if (!arrayCandidate) {
    return objectCandidate;
  }

  const objectIndex = raw.indexOf(objectCandidate);
  const arrayIndex = raw.indexOf(arrayCandidate);
  return objectIndex <= arrayIndex ? objectCandidate : arrayCandidate;
}

function extractBalancedJsonCandidate(
  raw: string,
  openChar: "{" | "[",
  closeChar: "}" | "]",
): string | null {
  const startIndex = raw.indexOf(openChar);
  if (startIndex < 0) {
    return null;
  }

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let index = startIndex; index < raw.length; index += 1) {
    const char = raw[index];

    if (inString) {
      if (escaped) {
        escaped = false;
        continue;
      }

      if (char === "\\") {
        escaped = true;
        continue;
      }

      if (char === "\"") {
        inString = false;
      }
      continue;
    }

    if (char === "\"") {
      inString = true;
      continue;
    }

    if (char === openChar) {
      depth += 1;
      continue;
    }

    if (char === closeChar) {
      depth -= 1;
      if (depth === 0) {
        return raw.slice(startIndex, index + 1);
      }
    }
  }

  return null;
}

function extractSequentialBalancedJsonCandidates(raw: string): readonly string[] {
  const candidates: string[] = [];

  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index];
    if (char !== "{" && char !== "[") {
      continue;
    }

    const candidate = extractBalancedJsonCandidate(
      raw.slice(index),
      char as "{" | "[",
      char === "{" ? "}" : "]",
    );
    if (!candidate) {
      continue;
    }

    candidates.push(candidate);
    index += candidate.length - 1;
  }

  return candidates;
}

function isIgnorableStructuredNoiseCandidate(candidate: string): boolean {
  const trimmed = candidate.trim();
  return (
    /^\[\s*(?:\.\.\.|…)\s*\]$/.test(trimmed) ||
    /^\{\s*(?:\.\.\.|…)\s*\}$/.test(trimmed)
  );
}

function normalizeAgentStepPayload(parsed: unknown): unknown {
  if (typeof parsed === "string") {
    return {
      type: "final",
      summary: parsed,
    };
  }

  if (!parsed || typeof parsed !== "object") {
    return parsed;
  }

  const candidate = { ...(parsed as Record<string, unknown>) };
  if (
    typeof candidate.type !== "string" &&
    typeof candidate.tool === "string" &&
    candidate.args &&
    typeof candidate.args === "object"
  ) {
    candidate.type = "tool";
  }
  if (
    typeof candidate.type === "string" &&
    knownToolNames.includes(candidate.type as ToolName)
  ) {
    const {
      type,
      rationale,
      args,
      ...rest
    } = candidate;
    return {
      type: "tool",
      tool: type,
      rationale: typeof rationale === "string" ? rationale : undefined,
      args:
        args && typeof args === "object"
          ? args
          : rest,
     };
  }
  const implicitFinalArtifact = extractImplicitFinalArtifact(candidate);
  if (
    typeof candidate.type !== "string" &&
    typeof candidate.summary === "string"
  ) {
    candidate.type = "final";
    if (
      typeof candidate.artifact === "undefined" &&
      implicitFinalArtifact
    ) {
      candidate.artifact = implicitFinalArtifact;
    }
  }
  if (
    typeof candidate.type !== "string" &&
    implicitFinalArtifact
  ) {
    return {
      type: "final",
      summary: inferImplicitFinalSummary(implicitFinalArtifact),
      artifact: implicitFinalArtifact,
    };
  }
  if (
    candidate.type === "final" &&
    typeof candidate.summary !== "string" &&
    candidate.args &&
    typeof candidate.args === "object" &&
    typeof (candidate.args as Record<string, unknown>).summary === "string"
  ) {
    candidate.summary = (candidate.args as Record<string, unknown>).summary;
  }
  if (
    candidate.type === "final" &&
    typeof candidate.artifact === "undefined" &&
    implicitFinalArtifact
  ) {
    candidate.artifact = implicitFinalArtifact;
  }
  if (
    candidate.type === "final" &&
    typeof candidate.summary !== "string" &&
    implicitFinalArtifact
  ) {
    candidate.summary = inferImplicitFinalSummary(implicitFinalArtifact);
  }

  if (candidate.type === "final" && typeof candidate.summary === "string") {
    return {
      type: "final",
      summary: candidate.summary,
      ...(typeof candidate.artifact === "undefined"
        ? {}
        : { artifact: candidate.artifact }),
    };
  }

  return candidate;
}

function normalizeAgentTurnPayload(parsed: unknown): unknown {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return parsed;
  }

  const candidate = { ...(parsed as Record<string, unknown>) };
  if (
    typeof candidate.type !== "string" &&
    Array.isArray(candidate.steps)
  ) {
    candidate.type = "batch";
  }

  if (candidate.type === "batch" && Array.isArray(candidate.steps)) {
    return {
      ...candidate,
      steps: candidate.steps.map((step) => normalizeAgentStepPayload(step)),
    };
  }

  return normalizeAgentStepPayload(candidate);
}

function containsForbiddenFinalLikeFields(parsed: unknown): boolean {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return false;
  }

  const candidate = parsed as Record<string, unknown>;
  if (
    (
      candidate.type === "tool" ||
      candidate.type === "batch" ||
      (
        typeof candidate.type === "string" &&
        knownToolNames.includes(candidate.type as ToolName)
      ) ||
      (
        typeof candidate.tool === "string" &&
        !!candidate.args &&
        typeof candidate.args === "object"
      )
    ) &&
    ("summary" in candidate || "artifact" in candidate)
  ) {
    return true;
  }

  if (candidate.type === "batch" && Array.isArray(candidate.steps)) {
    return candidate.steps.some((step) => containsForbiddenFinalLikeFields(step));
  }

  return false;
}

function stripForbiddenFinalLikeFields(parsed: unknown): unknown {
  if (!parsed || typeof parsed !== "object") {
    return parsed;
  }

  if (Array.isArray(parsed)) {
    return parsed.map((entry) => stripForbiddenFinalLikeFields(entry));
  }

  const {
    summary: _summary,
    artifact: _artifact,
    ...rest
  } = parsed as Record<string, unknown>;

  if (rest.type === "batch" && Array.isArray(rest.steps)) {
    return {
      ...rest,
      steps: rest.steps.map((step) => stripForbiddenFinalLikeFields(step)),
    };
  }

  return rest;
}

function isToolLikePayload(parsed: unknown): boolean {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return false;
  }

  const candidate = parsed as Record<string, unknown>;
  return (
    candidate.type === "tool" ||
    candidate.type === "batch" ||
    (
      typeof candidate.type === "string" &&
      knownToolNames.includes(candidate.type as ToolName)
    ) ||
    (
      typeof candidate.tool === "string" &&
      !!candidate.args &&
      typeof candidate.args === "object"
    )
  );
}

function isFinalLikePayload(parsed: unknown): boolean {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return false;
  }

  const candidate = parsed as Record<string, unknown>;
  return candidate.type === "final" || "summary" in candidate;
}

function looksLikeExplicitBatchPayload(parsed: unknown): boolean {
  return !!parsed &&
    typeof parsed === "object" &&
    !Array.isArray(parsed) &&
    ((parsed as Record<string, unknown>).type === "batch" ||
      Array.isArray((parsed as Record<string, unknown>).steps));
}

function recoverToolStepsFromPayload(payload: unknown): readonly ToolCallStep[] {
  if (Array.isArray(payload)) {
    return payload.flatMap((entry) => recoverToolStepsFromPayload(entry));
  }

  if (
    looksLikeExplicitBatchPayload(payload) &&
    !containsForbiddenFinalLikeFields(payload)
  ) {
    const parsedBatch = toolBatchSchema.safeParse(
      normalizeAgentTurnPayload(payload),
    );
    return parsedBatch.success ? parsedBatch.data.steps : [];
  }

  if (isFinalLikePayload(payload) || containsForbiddenFinalLikeFields(payload)) {
    return [];
  }

  const parsedStep = toolCallSchema.safeParse(
    normalizeAgentStepPayload(payload),
  );
  return parsedStep.success ? [parsedStep.data] : [];
}

function normalizePlainTextAgentStep(raw: string): AgentStep | null {
  const trimmed = sanitizePlainTextFallback(raw);
  if (!trimmed || isToolCallLikePlainText(raw)) {
    return null;
  }

  return {
    type: "final",
    summary: trimmed,
  };
}

function sanitizePlainTextFallback(raw: string): string {
  return raw
    .split(/\r?\n/)
    .filter((line) => !/^<\/?[A-Za-z][^>]*>$/.test(line.trim()))
    .join("\n")
    .trim();
}

function isToolCallLikePlainText(raw: string): boolean {
  return [
    /<\s*tool\b/i,
    /<\/\s*tool\s*>/i,
    /<\s*minimax:tool_call\b/i,
    /<\s*tool_call\b/i,
    /<\s*invoke\b/i,
    /<\s*command["\s>]/i,
    /<\s*rationale["\s>]/i,
    /\btool\s*=>/i,
    /\bargs\s*=>/i,
    /^\s*\[tool\]\s*$/im,
    /^\s*<tool_call>\s*$/im,
  ].some((pattern) => pattern.test(raw));
}

function extractImplicitFinalArtifact(
  candidate: Record<string, unknown>,
): Record<string, unknown> | null {
  if (candidate.artifact && typeof candidate.artifact === "object") {
    return candidate.artifact as Record<string, unknown>;
  }

  const {
    type: _type,
    summary: _summary,
    artifact: _artifact,
    ...artifactCandidate
  } = candidate;
  return looksLikeImplicitFinalArtifact(artifactCandidate)
    ? artifactCandidate
    : null;
}

function looksLikeImplicitFinalArtifact(
  candidate: Record<string, unknown>,
): boolean {
  return looksLikeTaskPlanArtifact(candidate) ||
    looksLikeExplorerOutcomeArtifact(candidate) ||
    looksLikeImplementationOutcomeArtifact(candidate) ||
    looksLikeVerificationOutcomeArtifact(candidate) ||
    looksLikeRunVerdictArtifact(candidate);
}

function inferImplicitFinalSummary(
  artifact: Record<string, unknown>,
): string {
  if (looksLikeTaskPlanArtifact(artifact)) {
    return "Structured task plan prepared.";
  }

  if (looksLikeExplorerOutcomeArtifact(artifact)) {
    const files = coerceStringArray(artifact.highConfidenceFiles);
    return files.length > 0
      ? `Discovery artifact prepared for ${files.join(", ")}.`
      : "Discovery artifact prepared.";
  }

  if (looksLikeImplementationOutcomeArtifact(artifact)) {
    return `Implementation artifact reported status: ${String(artifact.status)}.`;
  }

  if (looksLikeVerificationOutcomeArtifact(artifact)) {
    return `Verification artifact reported verdict: ${String(artifact.verdict)}.`;
  }

  if (looksLikeRunVerdictArtifact(artifact)) {
    return `Run verdict reported status: ${String(artifact.status)}.`;
  }

  return "Structured final artifact recovered.";
}

function looksLikeTaskPlanArtifact(
  candidate: Record<string, unknown>,
): boolean {
  return typeof candidate.goal === "string" &&
    Array.isArray(candidate.targetFiles) &&
    Array.isArray(candidate.editScope) &&
    Array.isArray(candidate.risks) &&
    Array.isArray(candidate.explorerTasks) &&
    Array.isArray(candidate.verificationTargets) &&
    Array.isArray(candidate.doneCriteria);
}

function looksLikeExplorerOutcomeArtifact(
  candidate: Record<string, unknown>,
): boolean {
  return Array.isArray(candidate.highConfidenceFiles) &&
    Array.isArray(candidate.findings) &&
    Array.isArray(candidate.risks) &&
    Array.isArray(candidate.verificationHints) &&
    Array.isArray(candidate.tasks);
}

function looksLikeImplementationOutcomeArtifact(
  candidate: Record<string, unknown>,
): boolean {
  return (
    candidate.status === "completed" ||
    candidate.status === "blocked" ||
    candidate.status === "failed"
  ) &&
    Array.isArray(candidate.plannedEdits) &&
    Array.isArray(candidate.actualEdits) &&
    Array.isArray(candidate.changedFiles) &&
    Array.isArray(candidate.notes) &&
    Array.isArray(candidate.blockedReasons);
}

function looksLikeVerificationOutcomeArtifact(
  candidate: Record<string, unknown>,
): boolean {
  return (
    candidate.verdict === "passed" ||
    candidate.verdict === "blocked" ||
    candidate.verdict === "failed"
  ) &&
    Array.isArray(candidate.commands) &&
    Array.isArray(candidate.evidence) &&
    Array.isArray(candidate.verifiedFiles) &&
    Array.isArray(candidate.notes) &&
    Array.isArray(candidate.blockedReasons);
}

function looksLikeRunVerdictArtifact(
  candidate: Record<string, unknown>,
): boolean {
  return (
    candidate.status === "passed" ||
    candidate.status === "blocked" ||
    candidate.status === "failed"
  ) &&
    typeof candidate.verification === "string" &&
    Array.isArray(candidate.changedFiles) &&
    Array.isArray(candidate.remainingRisks) &&
    Array.isArray(candidate.blockingReasons);
}

function coerceStringArray(value: unknown): readonly string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

function dedupeStrings(values: readonly string[]): readonly string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}
