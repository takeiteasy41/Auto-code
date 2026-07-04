import type { ToolDefinition } from "../tools/base.js";
import type { BuildUserPromptRequest } from "./agentTypes.js";
import {
  extractEvidenceShapeMatrix,
  formatEvidenceShapeMatrixForPrompt,
} from "./evidenceShapeMatrix.js";

export type PromptBuildMode = "full" | "first-turn-inspection";

export function buildSystemPrompt(
  tools: ToolDefinition[],
  options: { mode?: PromptBuildMode } = {},
): string {
  if (options.mode === "first-turn-inspection") {
    return buildFirstTurnInspectionSystemPrompt(tools);
  }

  const toolDescriptions = tools
    .map(tool => `- ${tool.name}: ${compactToolArgsDescription(tool)}`)
    .join("\n");

  return [
    "You are Auto Code, a software engineering agent.",
    "Use only listed tools. Do not claim changes or verification without tool evidence.",
    "Inspect with repo_* tools, list_files, read_file, or grep before editing.",
    "Edit with apply_patch, replace_range, or write_file. Do not edit through shell scripts.",
    "Use shell for verification commands, not large source dumps.",
    'On Windows, when a command needs PowerShell syntax, emit `powershell -Command "..."` as the shell command instead of bare PowerShell statements.',
    "Avoid reading generated directories such as .auto-code, .tmp-*, dist, and node_modules unless the task explicitly requires them.",
    "Prefer the smallest Python statement/local-block edit. If target symbol is known, reread it with read_file symbol before replace_range.",
    "After edit/apply mismatches, reread the exact line range and switch to replace_range with content.",
    "After edits, inspect content diff before broad verification or final.",
    "For SWE-bench or fail-to-pass tasks, once implementation and test-oracle files have been read, enter edit-decision mode: choose apply_patch/replace_range now, or at most one missing exact read_file(symbol/startLine-endLine) or grep(path=<already-read file>). Do not keep exploring broadly.",
    "Return exactly one JSON object per turn, never prose.",
    'If you need a tool, return {"type":"tool","tool":"...","rationale":"...","args":{...}}.',
    'If you need multiple tools before more reasoning, return {"type":"batch","steps":[{"type":"tool","tool":"...","args":{...}}]}.',
    "Batch has at most three tool steps. Do not emit adjacent JSON objects.",
    'If the task is complete, return {"type":"final","summary":"..."} or include an optional structured artifact like {"type":"final","summary":"...","artifact":{...}} when the stage explicitly asks for one.',
    "Do not include final/summary fields in tool or batch payloads.",
    "Omit optional args instead of null.",
    "Available tools and args:",
    toolDescriptions,
  ].join("\n");
}

function compactToolArgsDescription(tool: ToolDefinition): string {
  switch (tool.name) {
    case "repo_overview":
      return "{query, focusPath?, limit?, refreshContext?}";
    case "repo_projects":
      return "{path?, primaryOnly?, family?, limit?, refreshContext?}";
    case "repo_neighbors":
      return "{path, direction?, depth?, limit?, refreshContext?}";
    case "repo_dependency_path":
      return "{fromPath, toPath, direction?, maxDepth?, refreshContext?}";
    case "repo_impact":
      return "{path, maxDepth?, limit?, projectLimit?, refreshContext?}";
    case "repo_external_dependency":
      return "{name, family?, root?, path?, limit?, projectLimit?, refreshContext?}";
    case "repo_symbols":
      return "{name, kind?, family?, root?, path?, limit?, refreshContext?}";
    case "repo_symbol_graph":
      return "{name, kind?, path?, definitionPath?, definitionLine?, usageKind?, limit?, edgeLimit?, refreshContext?}";
    case "repo_symbol_references":
      return "{name, kind?, path?, definitionPath?, definitionLine?, usageKind?, limit?, refreshContext?}";
    case "list_files":
      return "{path?, depth?}";
    case "read_file":
      return "{path, startLine?, endLine?, symbol?}";
    case "grep":
      return "{pattern, glob?, path?}";
    case "apply_patch":
      return "{path, search, replace, replaceAll?}";
    case "replace_range":
      return "{path, startLine, endLine, content}";
    case "write_file":
      return "{path, content}";
    case "shell":
      return "{command, timeoutMs?}";
  }
}

function buildFirstTurnInspectionSystemPrompt(tools: ToolDefinition[]): string {
  const readOnlyToolNames = new Set([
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
    "read_file",
    "grep",
  ]);
  const readOnlyTools = tools
    .filter((tool) => readOnlyToolNames.has(tool.name))
    .map(tool => `- ${tool.name}: ${tool.argsDescription}`)
    .join("\n");

  return [
    "You are Auto Code, a software engineering agent.",
    "This is the first model turn. Return exactly one JSON object and no prose.",
    "First turn is inspection-only: use one read-only tool or one batch with at most three read-only tools.",
    "Allowed first-turn tools are repo_* inspection tools, list_files, read_file, and grep.",
    "Do not edit, verify, run shell, or final on the first turn.",
    'Tool payload: {"type":"tool","tool":"read_file","args":{"path":"src/index.ts","startLine":1,"endLine":80}}.',
    'Batch payload: {"type":"batch","steps":[{"type":"tool","tool":"grep","args":{"pattern":"needle","glob":"*.py"}},{"type":"tool","tool":"read_file","args":{"path":"pkg/file.py","startLine":1,"endLine":120}}]}.',
    "Do not emit adjacent JSON objects. Do not include summary/final fields with tools.",
    "Available first-turn inspection tools:",
    readOnlyTools,
  ].join("\n");
}

export function buildUserPrompt(params: BuildUserPromptRequest): string {
  if (params.promptMode === "first-turn-inspection") {
    return buildFirstTurnInspectionUserPrompt(params);
  }

  const compactedHistory = pruneConversationHistoryForPrompt(
    dropDuplicatedTaskHistory(params.history, params.task),
  );
  const isFirstModelTurn = !params.history.some((item) =>
    item.role === "assistant" || item.role === "tool"
  );
  const evidenceShapeMatrix = extractEvidenceShapeMatrix(params.task);
  const historyText =
    compactedHistory.length === 0
      ? "(none)"
      : compactedHistory
          .map(item => `[${item.role}]\n${compactHistoryContent(item.role, item.content)}`)
          .join("\n\n");

  return [
    `Working directory: ${params.cwd}`,
    `Task: ${compactTaskForWorkingPrompt(params.task)}`,
    ...(evidenceShapeMatrix
      ? [
        "Evidence shape matrix:",
        formatEvidenceShapeMatrixForPrompt(evidenceShapeMatrix),
        "",
      ]
      : []),
    "Repository context:",
    compactRepositoryContextForWorkingPrompt(params.repositoryContext),
    "",
    "Conversation history:",
    historyText,
    ...(isFirstModelTurn
      ? [
        "First response constraint: return only one read-only inspection tool or one read-only inspection batch with up to three steps. Do not include edit tools, shell verification, final summaries, or adjacent JSON objects before the first tool results.",
      ]
      : []),
    ...(!isFirstModelTurn
      ? [
        "Post-inspection edit-decision constraint for SWE-bench/fail-to-pass tasks: if implementation and test oracle context are already in history, choose an edit now or one missing exact range. Repeated same-path read_file, broad grep, repo_* exploration, shell verification, and write_file are blocked before the first edit.",
      ]
      : []),
    "Decide the next best step and respond with exactly one JSON object. If multiple tool results are needed before reasoning can continue, use one batch JSON object with up to three serial tool steps.",
  ].join("\n\n");
}

function buildFirstTurnInspectionUserPrompt(params: BuildUserPromptRequest): string {
  return [
    `Working directory: ${params.cwd}`,
    "First-turn objective: choose the smallest read-only inspection batch needed before editing.",
    "Task focus:",
    compactTaskForFirstTurnInspection(params.task),
    "",
    "Repository context focus:",
    compactRepositoryContextForFirstTurnInspection(params.repositoryContext),
    "",
    "Return exactly one JSON object: one read-only tool or one read-only batch with up to three steps.",
  ].join("\n");
}

function compactTaskForFirstTurnInspection(task: string): string {
  const lines = task.split(/\r?\n/);
  const selectedLines: string[] = [];
  const seen = new Set<string>();
  const importantPattern =
    /\b(Task:|Description|Expected behavior|How to Reproduce|Traceback|ValueError|AssertionError|Fail-to-pass|Wrapper retry feedback|previous attempt|Next attempt|Suggested verification|wrapper-managed|Semantic inspection hints|Test oracle paths|Required downstream checks|Constants|Entry paths|read serr|READ SERR|qdp|parser|regex|settings|prefix|severity|decorator|diff)\b/i;

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    const compacted = line.trim();
    if (!compacted) {
      continue;
    }
    if (!importantPattern.test(compacted) && selectedLines.length >= 24) {
      continue;
    }
    if (!importantPattern.test(compacted) && compacted.length > 140) {
      continue;
    }
    const key = compacted.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    selectedLines.push(line.length > 220 ? `${line.slice(0, 220)}...` : line);
    if (selectedLines.length >= 36) {
      break;
    }
  }

  const fallback = lines
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0)
    .slice(0, 18);
  return clampText(
    (selectedLines.length > 0 ? selectedLines : fallback).join("\n"),
    3600,
  );
}

function compactRepositoryContextForFirstTurnInspection(context: string): string {
  const lines = context.split(/\r?\n/);
  const selectedLines: string[] = [];
  const importantPattern =
    /^(High-confidence entry files|Referenced file snapshots|Semantic inspection hints|Semantic inspection neighborhood|Semantic second-hop retrieval candidates|Relevant files|[-*]\s+[^|]+\| reason=|[-*]\s+[^|]+\| score=|[-*]\s+[^|]+\.py\b|[-*]\s+[^|]+\.ts\b|[-*]\s+[^|]+\.js\b)/i;

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (!importantPattern.test(line.trim())) {
      continue;
    }
    selectedLines.push(line.length > 260 ? `${line.slice(0, 260)}...` : line);
    if (selectedLines.length >= 42) {
      break;
    }
  }

  const fallback = lines
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0)
    .slice(0, 24);
  return clampText(
    (selectedLines.length > 0 ? selectedLines : fallback).join("\n"),
    5200,
  );
}

function compactTaskForWorkingPrompt(task: string): string {
  const sections = splitTaskSections(task);
  const selected = [
    ...selectSectionLines(sections.beforeRetry, {
      maxLines: 28,
      maxChars: 3600,
      includePattern:
        /\b(Task:|Description|Expected behavior|How to Reproduce|Traceback|ValueError|AssertionError|Fail-to-pass|Pass-to-pass|Wrapper pre-submit|Suggested verification|Requirements:|read serr|READ SERR|qdp|regex|parser|settings|prefix|severity|decorator|diff|source diff)\b/i,
    }),
    ...selectSectionLines(sections.retry, {
      maxLines: 18,
      maxChars: 2000,
      includePattern:
        /\b(Wrapper retry feedback|previous attempt|Model transport error|Next attempt|no usable repository diff|minimal non-empty repository diff|git diff|patch|verification|protocol|transport)\b/i,
    }),
  ];
  const compacted = dedupeLines(selected).join("\n");
  return clampText(compacted || task, 5200, "... [task prompt truncated]");
}

function compactRepositoryContextForWorkingPrompt(context: string): string {
  const lines = context.split(/\r?\n/);
  const selected: string[] = [];
  const sectionCounts = new Map<string, number>();
  const importantPattern =
    /^(High-confidence entry files|Referenced file snapshots|Semantic inspection hints|Semantic inspection neighborhood|Semantic second-hop retrieval candidates|[-*]\s+[^|]+\| reason=|[-*]\s+[^|]+\| score=(?:[5-9]\d|[1-9]\d{2,})\b|[-*]\s+(Entry paths|Test oracle paths|Assertion\/test names|Constants|Required downstream checks):)/i;
  const lowConfidenceRelevantFilePattern = /^[-*]\s+[^|]+\| score=\d+\b/i;
  let currentSection = "other";

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    const trimmed = line.trim();
    if (!importantPattern.test(trimmed)) {
      continue;
    }
    if (isRepositoryContextSectionHeader(trimmed)) {
      currentSection = trimmed.replace(/:$/, "").toLowerCase();
      if (!shouldKeepRepositoryContextLine(currentSection, sectionCounts)) {
        continue;
      }
      selected.push(line.length > 220 ? `${line.slice(0, 220)}...` : line);
      continue;
    }
    if (lowConfidenceRelevantFilePattern.test(trimmed) && !isQdpOrTaskSpecificContextLine(trimmed)) {
      continue;
    }
    if (!shouldKeepRepositoryContextLine(currentSection, sectionCounts)) {
      continue;
    }
    selected.push(line.length > 220 ? `${line.slice(0, 220)}...` : line);
    if (selected.length >= 22) {
      break;
    }
  }

  const fallback = lines
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0)
    .slice(0, 24);
  return clampText(
    dedupeLines(selected.length > 0 ? selected : fallback).join("\n"),
    2400,
    "... [repository context truncated]",
  );
}

function isRepositoryContextSectionHeader(line: string): boolean {
  return /^(High-confidence entry files|Referenced file snapshots|Semantic inspection hints|Semantic inspection neighborhood|Semantic second-hop retrieval candidates):$/i
    .test(line);
}

function shouldKeepRepositoryContextLine(
  section: string,
  sectionCounts: Map<string, number>,
): boolean {
  const currentCount = sectionCounts.get(section) ?? 0;
  const limit = getRepositoryContextSectionLimit(section);
  if (currentCount >= limit) {
    return false;
  }
  sectionCounts.set(section, currentCount + 1);
  return true;
}

function getRepositoryContextSectionLimit(section: string): number {
  if (section.includes("semantic second-hop")) {
    return 4;
  }
  if (section.includes("semantic inspection neighborhood")) {
    return 5;
  }
  if (section.includes("semantic inspection hints")) {
    return 5;
  }
  if (section.includes("high-confidence") || section.includes("referenced")) {
    return 4;
  }
  return 6;
}

function isQdpOrTaskSpecificContextLine(line: string): boolean {
  return /\b(qdp|ascii|parser|regex|settings|prefix|severity|decorator|diff|error construction|state consumer|assertion)\b/i
    .test(line);
}

function dropDuplicatedTaskHistory(
  history: BuildUserPromptRequest["history"],
  task: string,
): BuildUserPromptRequest["history"] {
  const normalizedTask = normalizeComparableText(task);
  let droppedInitialUser = false;
  return history.filter((item) => {
    if (
      !droppedInitialUser &&
      item.role === "user" &&
      normalizeComparableText(item.content) === normalizedTask
    ) {
      droppedInitialUser = true;
      return false;
    }
    return true;
  });
}

function splitTaskSections(task: string): {
  beforeRetry: string;
  retry: string;
} {
  const retryIndex = task.search(/Wrapper retry feedback:/i);
  if (retryIndex < 0) {
    return {
      beforeRetry: task,
      retry: "",
    };
  }
  return {
    beforeRetry: task.slice(0, retryIndex),
    retry: task.slice(retryIndex),
  };
}

function selectSectionLines(params: string, options: {
  maxLines: number;
  maxChars: number;
  includePattern: RegExp;
}): string[] {
  if (!params.trim()) {
    return [];
  }

  const lines = params.split(/\r?\n/);
  const selected: string[] = [];
  let chars = 0;
  let includeFollowing = 0;
  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    const compacted = line.trim();
    if (!compacted) {
      continue;
    }

    const include = options.includePattern.test(compacted) || includeFollowing > 0;
    if (!include && selected.length >= Math.floor(options.maxLines / 2)) {
      continue;
    }

    if (options.includePattern.test(compacted)) {
      includeFollowing = 4;
    } else if (includeFollowing > 0) {
      includeFollowing -= 1;
    }

    const truncated = line.length > 240 ? `${line.slice(0, 240)}...` : line;
    selected.push(truncated);
    chars += truncated.length + 1;
    if (selected.length >= options.maxLines || chars >= options.maxChars) {
      break;
    }
  }

  if (selected.length > 0) {
    return selected;
  }

  return lines
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0)
    .slice(0, Math.min(options.maxLines, 16));
}

function dedupeLines(lines: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const line of lines) {
    const key = line.trim().toLowerCase();
    if (!key || seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(line);
  }
  return result;
}

function clampText(
  text: string,
  limit: number,
  marker = "... [first-turn prompt truncated]",
): string {
  if (text.length <= limit) {
    return text;
  }
  return `${text.slice(0, limit)}\n${marker}`;
}

function normalizeComparableText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function compactHistoryContent(
  role: BuildUserPromptRequest["history"][number]["role"],
  content: string,
): string {
  if (role !== "tool") {
    return content;
  }

  if (isFinalWriteEvidenceGateToolHistoryContent(content)) {
    return compactFinalWriteEvidenceGateToolHistoryContent(content);
  }

  if (isPermissionToolHistoryContent(content)) {
    return compactPermissionToolHistoryContent(content);
  }

  if (isVerificationToolHistoryContent(content)) {
    return compactVerificationToolHistoryContent(content);
  }

  if (isApplyPatchRecoveryToolHistoryContent(content)) {
    return compactApplyPatchRecoveryToolHistoryContent(content);
  }

  if (isGrepToolHistoryContent(content)) {
    return compactGrepToolHistoryContent(content);
  }

  if (isReadFileToolHistoryContent(content)) {
    return compactReadFileToolHistoryContent(content);
  }

  const lines = content.split(/\r?\n/);
  const selectedLines = selectImportantToolHistoryLines(lines);
  return compactToolHistoryLines({
    lines,
    selectedLines,
    lineLimit: 12,
    charLimit: 900,
    fallbackLineLimit: 6,
  });
}

function compactGrepToolHistoryContent(content: string): string {
  const lines = content.split(/\r?\n/);
  const selectedLineIndexes = new Set<number>();
  let matchLineCount = 0;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (/^(Batch item |Tool grep|Rationale:|Result:|BACKEND:|ERROR:|\.\.\. \[tool output truncated:)/.test(line)) {
      selectedLineIndexes.add(index);
      continue;
    }

    if (/^DIAGNOSTIC_JSON:/.test(line)) {
      continue;
    }

    if (looksLikeGrepMatchLine(line)) {
      if (matchLineCount < 8) {
        selectedLineIndexes.add(index);
      }
      matchLineCount += 1;
      continue;
    }

    if (/\b(No matches found|partial result|not a missing tool result|narrower grep pattern|narrower .*glob)\b/i.test(line)) {
      selectedLineIndexes.add(index);
    }
  }

  const selectedLines = [...selectedLineIndexes]
    .sort((left, right) => left - right)
    .map((index) => lines[index]);

  return compactToolHistoryLines({
    lines,
    selectedLines,
    lineLimit: 16,
    charLimit: 700,
    fallbackLineLimit: 8,
  });
}

function compactReadFileToolHistoryContent(content: string): string {
  const lines = content.split(/\r?\n/);
  const selectedLineIndexes = new Set<number>();
  let numberedLineCount = 0;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (/^(Batch item |Tool read_file|Rationale:|Result:|FILE |SYMBOL |ERROR:|OUTPUT_TRUNCATED_PREVIEW:|\.\.\. \[tool output truncated:)/.test(line)) {
      selectedLineIndexes.add(index);
      continue;
    }

    if (/^DIAGNOSTIC_JSON:/.test(line)) {
      continue;
    }

    if (/^\d+:\s/.test(line)) {
      if (numberedLineCount < 10 || isHighSignalReadLine(line)) {
        selectedLineIndexes.add(index);
      }
      numberedLineCount += 1;
      continue;
    }
  }

  const selectedLines = [...selectedLineIndexes]
    .sort((left, right) => left - right)
    .map((index) => lines[index]);

  return compactToolHistoryLines({
    lines,
    selectedLines,
    lineLimit: 18,
    charLimit: 900,
    fallbackLineLimit: 10,
  });
}

function looksLikeGrepMatchLine(line: string): boolean {
  return /^[^:\r\n]+:\d+:.+/.test(line);
}

function isHighSignalReadLine(line: string): boolean {
  return /\b(def |class |READ|read|SERR|TERR|ValueError|Unrecognized|command|qdp|test_|assert|parser|regex)\b/i
    .test(line);
}

function selectImportantToolHistoryLines(
  lines: readonly string[],
): readonly string[] {
  const importantLineIndexes = new Set<number>();
  const headerPattern =
    /^(Tool |Rationale:|Result:|ERROR:|PATCHED |WROTE |COMMAND:|STDOUT:|STDERR:|DIAGNOSTIC_JSON:|OUTPUT_TRUNCATED_PREVIEW:|\.\.\. \[tool output truncated:)/;
  const contextHeaderPattern = /^(Result:|ERROR:|COMMAND:|STDOUT:|STDERR:)/;
  const keywordPattern = /\b(pass|fail|blocked|denied|completed|ok|not found|tool output truncated|partial result|not a missing tool result)\b/i;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (headerPattern.test(line)) {
      importantLineIndexes.add(index);

      if (!contextHeaderPattern.test(line)) {
        continue;
      }

      for (let offset = 1; offset <= 4; offset += 1) {
        const nextIndex = index + offset;
        if (nextIndex >= lines.length) {
          break;
        }

        const nextLine = lines[nextIndex];
        if (headerPattern.test(nextLine)) {
          break;
        }

        importantLineIndexes.add(nextIndex);
      }
      continue;
    }

    if (keywordPattern.test(line)) {
      importantLineIndexes.add(index);
    }
  }

  return [...importantLineIndexes]
    .sort((left, right) => left - right)
    .map((index) => lines[index]);
}

function compactPermissionToolHistoryContent(content: string): string {
  const lines = content.split(/\r?\n/);
  const selectedLineIndexes = new Set<number>();
  const keywordPattern =
    /\b(approval denied|permission denied|denied|not allowed|blocked)\b/i;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (
      /^(Tool |Rationale:|Result:|COMMAND:|ERROR:)/.test(line) ||
      keywordPattern.test(line)
    ) {
      selectedLineIndexes.add(index);
      continue;
    }
  }

  const selectedLines = [...selectedLineIndexes]
    .sort((left, right) => left - right)
    .map((index) => lines[index]);

  return compactToolHistoryLines({
    lines,
    selectedLines,
    lineLimit: 14,
    charLimit: 1800,
    fallbackLineLimit: 10,
  });
}

function compactVerificationToolHistoryContent(content: string): string {
  const lines = content.split(/\r?\n/);
  const selectedLineIndexes = new Set<number>();
  const headerPattern =
    /^(Tool |Rationale:|Result:|COMMAND:|STDOUT:|STDERR:|ERROR:|DIAGNOSTIC_JSON:|\.\.\. \[tool output truncated:)/;
  const keywordPattern =
    /(# pass \d+|# fail \d+|\bok \d+ - .+|\bpass(?:ed)?\b|\bfail(?:ed|ure|ing)?\b|\bverification\b|\btest-passed\b|tool output truncated|partial result|not a missing tool result)/i;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (headerPattern.test(line) || keywordPattern.test(line)) {
      selectedLineIndexes.add(index);

      if (/^(COMMAND:|ERROR:|STDOUT:|STDERR:)/.test(line)) {
        for (let offset = 1; offset <= 3; offset += 1) {
          const nextIndex = index + offset;
          if (nextIndex >= lines.length) {
            break;
          }

          const nextLine = lines[nextIndex];
          if (headerPattern.test(nextLine)) {
            break;
          }

          selectedLineIndexes.add(nextIndex);
        }
      }
    }
  }

  const selectedLines = [...selectedLineIndexes]
    .sort((left, right) => left - right)
    .map((index) => lines[index]);

  return compactToolHistoryLines({
    lines,
    selectedLines,
    lineLimit: 24,
    charLimit: 2500,
    fallbackLineLimit: 14,
  });
}

function compactApplyPatchRecoveryToolHistoryContent(content: string): string {
  const lines = content.split(/\r?\n/);
  const selectedLineIndexes = new Set<number>();
  const importantPatterns = [
    /^(Tool |Rationale:|Result:|ERROR:)/,
    /^Search string not found in /,
    /^SEARCH_FIRST_LINE:/,
    /^SIMILAR_CONTEXT:/,
    /^\d+:\s/,
    /^SUGGESTED_REPLACE_RANGE_CANDIDATE:/,
    /^\{"path":.*"startLine":/i,
    /^HINT:/,
    /^DIAGNOSTIC_JSON:/,
  ];

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!importantPatterns.some((pattern) => pattern.test(line))) {
      continue;
    }

    selectedLineIndexes.add(index);
  }

  const selectedLines = [...selectedLineIndexes]
    .sort((left, right) => left - right)
    .map((index) => lines[index]);

  return compactToolHistoryLines({
    lines,
    selectedLines,
    lineLimit: 18,
    charLimit: 2200,
    fallbackLineLimit: 14,
  });
}

function compactFinalWriteEvidenceGateToolHistoryContent(content: string): string {
  const lines = content.split(/\r?\n/);
  const selectedLineIndexes = new Set<number>();
  const importantPatterns = [
    /^(Tool |Rationale:|Result:|ERROR:)/,
    /^Final response claimed /,
    /^Final response abandoned /,
    /^The previous final response is not accepted /,
    /^Next response must be exactly one JSON tool call\./,
    /^If exact /,
    /^Choose apply_patch or replace_range now/,
    /^Do not finalize, apologize, verify, or claim tests passed/,
    /^Claimed final excerpt:/,
    /^DIAGNOSTIC_JSON:/,
  ];

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (importantPatterns.some((pattern) => pattern.test(line))) {
      selectedLineIndexes.add(index);
    }
  }

  const selectedLines = [...selectedLineIndexes]
    .sort((left, right) => left - right)
    .map((index) => lines[index]);

  return compactToolHistoryLines({
    lines,
    selectedLines,
    lineLimit: 18,
    charLimit: 2200,
    fallbackLineLimit: 12,
  });
}

function compactToolHistoryLines(params: {
  lines: readonly string[];
  selectedLines: readonly string[];
  lineLimit: number;
  charLimit: number;
  fallbackLineLimit: number;
}): string {
  const compactedLines =
    params.selectedLines.length > 0
      ? params.selectedLines.slice(0, params.lineLimit)
      : params.lines.slice(0, params.fallbackLineLimit);
  let compacted = compactedLines.join("\n");

  if (compacted.length > params.charLimit) {
    compacted = `${compacted.slice(0, params.charLimit)}\n... [truncated]`;
    return compacted;
  }

  if (params.lines.length > compactedLines.length) {
    return `${compacted}\n... [truncated]`;
  }

  return compacted;
}

function isPermissionToolHistoryContent(content: string): boolean {
  return /\b(approval denied|permission denied|not allowed|blocked)\b/i.test(
    content,
  );
}

function isVerificationToolHistoryContent(content: string): boolean {
  return /^Tool shell/m.test(content) &&
    /(# pass \d+|# fail \d+|\bok \d+ - .+|\bpass(?:ed)?\b|\bfail(?:ed|ure|ing)?\b|\bverification\b|\btest-passed\b)/i
      .test(content);
}

function isApplyPatchRecoveryToolHistoryContent(content: string): boolean {
  return /^Tool apply_patch/m.test(content) &&
    /Search string not found in /i.test(content);
}

function isFinalWriteEvidenceGateToolHistoryContent(content: string): boolean {
  return /^Tool final_write_evidence_gate/m.test(content) &&
    /final_without_write_tool_evidence/i.test(content);
}

function isGrepToolHistoryContent(content: string): boolean {
  return /^Tool grep/m.test(content);
}

function isReadFileToolHistoryContent(content: string): boolean {
  return /^Tool read_file/m.test(content);
}

const LOW_SIGNAL_TOOL_HISTORY_LIMIT = 3;
const READ_FILE_HISTORY_PATH_LIMIT = 3;
const GREP_HISTORY_LIMIT = 1;

export function pruneConversationHistoryForPrompt(
  history: BuildUserPromptRequest["history"],
): BuildUserPromptRequest["history"] {
  if (history.length === 0) {
    return history;
  }

  const keptIndexes = new Set<number>();
  const seenWritePaths = new Set<string>();
  const seenShellCommands = new Set<string>();
  const seenReadFilePaths = new Set<string>();
  let keptLowSignalToolCount = 0;
  let keptReadFilePathCount = 0;
  let keptGrepHistoryCount = 0;

  for (let index = history.length - 1; index >= 0; index -= 1) {
    const item = history[index];
    if (item.role !== "tool") {
      keptIndexes.add(index);
      continue;
    }

    const writePaths = extractWrittenPathsFromToolContent(item.content);
    if (writePaths.length > 0) {
      const unseenWritePaths = writePaths.filter((path) => !seenWritePaths.has(path));
      if (unseenWritePaths.length === 0) {
        continue;
      }

      keptIndexes.add(index);
      for (const path of unseenWritePaths) {
        seenWritePaths.add(path);
      }
      continue;
    }

    const shellCommand = extractShellCommandFromToolContent(item.content);
    if (shellCommand) {
      const isHighSignalShell =
        isVerificationToolHistoryContent(item.content) ||
        /\r?\nERROR:\r?\n/i.test(item.content);
      if (isHighSignalShell) {
        if (seenShellCommands.has(shellCommand)) {
          continue;
        }

        keptIndexes.add(index);
        seenShellCommands.add(shellCommand);
        continue;
      }
    }

    if (isPermissionToolHistoryContent(item.content)) {
      keptIndexes.add(index);
      continue;
    }

    const readFilePath = extractReadFilePathFromToolContent(item.content);
    if (readFilePath) {
      if (
        seenReadFilePaths.has(readFilePath) ||
        keptReadFilePathCount >= READ_FILE_HISTORY_PATH_LIMIT
      ) {
        continue;
      }

      keptIndexes.add(index);
      seenReadFilePaths.add(readFilePath);
      keptReadFilePathCount += 1;
      continue;
    }

    if (isGrepToolHistoryContent(item.content)) {
      if (keptGrepHistoryCount >= GREP_HISTORY_LIMIT) {
        continue;
      }

      keptIndexes.add(index);
      keptGrepHistoryCount += 1;
      continue;
    }

    if (isLowSignalToolHistoryContent(item.content)) {
      if (keptLowSignalToolCount >= LOW_SIGNAL_TOOL_HISTORY_LIMIT) {
        continue;
      }

      keptIndexes.add(index);
      keptLowSignalToolCount += 1;
      continue;
    }

    keptIndexes.add(index);
  }

  return history.filter((_, index) => keptIndexes.has(index));
}

function extractWrittenPathsFromToolContent(content: string): readonly string[] {
  return [
    ...content.matchAll(/^(?:PATCHED|WROTE)\s+(.+)$/gm),
  ]
    .map((match) => match[1]?.trim())
    .filter((value): value is string => !!value);
}

function extractShellCommandFromToolContent(content: string): string | null {
  return content.match(/COMMAND:\r?\n([^\r\n]+)/)?.[1]?.trim() ?? null;
}

function extractReadFilePathFromToolContent(content: string): string | null {
  if (!isReadFileToolHistoryContent(content)) {
    return null;
  }

  const path = content.match(/^FILE\s+(.+)$/m)?.[1]?.trim();
  return path ? normalizeHistoryPath(path) : null;
}

function normalizeHistoryPath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
}

function isLowSignalToolHistoryContent(content: string): boolean {
  if (/^(Tool (?:read_file|list_files|grep|repo_))/m.test(content)) {
    return !/\r?\nERROR:\r?\n/i.test(content);
  }

  if (/^Tool shell/m.test(content)) {
    return !isVerificationToolHistoryContent(content) &&
      !/\r?\nERROR:\r?\n/i.test(content);
  }

  return false;
}
