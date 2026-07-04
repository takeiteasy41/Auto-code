import { readFile } from "node:fs/promises";
import { toWorkspaceRelativePath, resolveInsideWorkspace } from "../repo/repositoryPathUtils.js";
import type {
  TaskContextRequest,
  TaskContextRetrievalQueryMetadata,
  TaskContextSnapshotData,
  TaskContextReferencedFile,
  TaskContextSemanticInspectionHints,
  TaskContextSemanticInspectionNeighborhoodItem,
} from "./taskContextSnapshot.js";
import { resolveContextRetrievalLimit } from "./contextBudget.js";
import { loadRepositoryFocusSnapshot } from "../repo/repositoryFocusSnapshot.js";
import { loadAutoCodeInstructions } from "./projectInstructions.js";
import { loadRunMemory } from "../runtime/runMemoryStore.js";
import { extractWorkspacePathCandidatesFromText } from "../runtime/taskRunOutput.js";
import { buildSemanticSecondHopCandidates } from "../retrieval/repositoryRetrieval.js";
import {
  buildProjectRulesMemory,
  buildRepositoryKnowledgeMemory,
  buildSessionMemory,
  loadUserPreferencesMemory,
} from "./taskContextMemory.js";
import { limitSemanticInspectionNeighborhoodItems } from "./semanticInspectionNeighborhoodBudget.js";

export const DEFAULT_TASK_CONTEXT_RETRIEVAL_LIMIT =
  resolveContextRetrievalLimit();
const TASK_REFERENCED_FILE_LIMIT = 3;
const TASK_REFERENCED_FILE_MAX_LINES = 120;
const TASK_REFERENCED_FILE_MAX_CHARS = 6000;
const SEMANTIC_HINT_LIST_LIMIT = 12;
const ACTIVE_REPOSITORY_CONTEXT_PATH_LIMIT = 4;
const ACTIVE_REPOSITORY_CONTEXT_SYMBOL_LIMIT = 6;
const ACTIVE_REPOSITORY_CONTEXT_REFERENCE_LIMIT = 4;
const ACTIVE_REPOSITORY_CONTEXT_EDGE_LIMIT = 8;
const CLEAN_QUERY_TASK_SECTION_HEADING = "Task";
const WRAPPER_REQUIREMENTS_FIRST_BULLET =
  "- Fix the issue in the current repository.";
const TASK_RETRIEVAL_EXCLUDED_SECTION_HEADINGS = [
  "Requirements",
  "Target files to inspect first",
  "High-confidence task files to inspect first",
  "Structured semantic inspection checklist",
  "Required changed files for an acceptable fix",
  "Wrapper pre-submit verification checks that must pass",
  "Verified semantic findings",
  "Implementation guardrails",
  "Retry-specific instructions",
  "Suggested verification commands",
  "Additional hints",
  "Fail-to-pass test hints",
  "Verifier-added fail-to-pass test patch context",
  "Pass-to-pass regression guidance",
  "Pass-to-pass regression hints",
] as const;
const COMMON_TASK_WORDS = new Set([
  "a",
  "about",
  "after",
  "all",
  "also",
  "and",
  "are",
  "before",
  "bug",
  "but",
  "can",
  "case",
  "change",
  "code",
  "current",
  "do",
  "does",
  "expected",
  "fail",
  "fails",
  "fix",
  "for",
  "from",
  "has",
  "have",
  "in",
  "input",
  "instead",
  "is",
  "issue",
  "it",
  "line",
  "not",
  "now",
  "of",
  "on",
  "or",
  "output",
  "pass",
  "patch",
  "path",
  "problem",
  "read",
  "should",
  "test",
  "that",
  "the",
  "this",
  "to",
  "use",
  "value",
  "when",
  "with",
]);

export async function loadTaskContextSnapshot(
  params: TaskContextRequest,
): Promise<TaskContextSnapshotData> {
  const effectiveFocusPath = params.disableFocusProjectBias
    ? undefined
    : params.focusPath;
  const disableDependencySymbolContext =
    params.disableDependencySymbolContext ?? false;
  const knowledgeSnapshot =
    await params.repositoryContext.getKnowledgeSnapshot?.({
      forceRefresh: params.forceRefresh,
    }) ?? null;
  const summary = knowledgeSnapshot?.summary ?? await params.repositoryContext.getSummary({
    forceRefresh: params.forceRefresh,
  });
  const retrievalQuery = resolveTaskRetrievalQuery(params.task);
  const priorityPaths = resolvePriorityPaths({
    focusPath: effectiveFocusPath,
    referencedFiles: extractTaskReferencedPathCandidates(params.task),
    explicitPriorityPaths: params.priorityPaths,
  });
  const semanticInspectionHints = extractSemanticInspectionHints({
    task: params.task,
    priorityPaths,
  });
  const retrieval = await params.repositoryContext.retrieve({
    query: retrievalQuery.query,
    focusPath: effectiveFocusPath,
    disableDependencySymbolContext,
    semanticInspectionHints,
    limit: resolveContextRetrievalLimit(params.retrievalLimit),
    forceRefresh: params.forceRefresh,
  });
  const semanticInspectionNeighborhood = await buildSemanticInspectionNeighborhood({
    repositoryContext: params.repositoryContext,
    summary,
    focusPath: effectiveFocusPath,
    semanticInspectionHints,
    disableDependencySymbolContext,
    forceRefresh: params.forceRefresh,
  });
  const focusSnapshot = disableDependencySymbolContext
    ? await loadRepositoryFocusSnapshot({
        repositoryContext: params.repositoryContext,
        focusPath: effectiveFocusPath,
        retrieval: null,
        forceRefresh: params.forceRefresh,
        disableDependencySymbolContext: true,
      })
    : await loadRepositoryFocusSnapshot({
        repositoryContext: params.repositoryContext,
        focusPath: effectiveFocusPath,
        retrieval,
        forceRefresh: params.forceRefresh,
      });
  const referencedFiles = await loadTaskReferencedFiles({
    workspaceRoot: summary.workspaceRoot,
    task: params.task,
    priorityPaths,
  });
  const [projectInstructions, runMemory, userPreferencesMemory] = await Promise.all([
    loadAutoCodeInstructions(summary.workspaceRoot),
    loadRunMemory(summary.workspaceRoot),
    loadUserPreferencesMemory(),
  ]);
  const projectRulesMemory = buildProjectRulesMemory(projectInstructions);
  const repositoryKnowledgeMemory = buildRepositoryKnowledgeMemory(
    summary,
    knowledgeSnapshot,
    {
      task: params.task,
      retrieval,
      priorityPaths,
      runMemory,
      disableDependencySymbolContext,
    },
  );
  const sessionMemory = buildSessionMemory(runMemory);

  return {
    task: params.task,
    retrievalQuery,
    summary,
    retrieval,
    referencedFiles,
    semanticInspectionHints,
    semanticInspectionNeighborhood,
    priorityPaths,
    projectInstructions,
    runMemory,
    projectRulesMemory,
    repositoryKnowledgeMemory,
    sessionMemory,
    userPreferencesMemory,
    ...focusSnapshot,
  };
}

export function extractSemanticInspectionHints(params: {
  task: string;
  priorityPaths?: readonly string[];
}): TaskContextSemanticInspectionHints {
  const task = buildSemanticInspectionExtractionText(params.task);
  const testOraclePaths = extractTaskTestOraclePathCandidates(task);
  const verifierPatchContext = extractPromptSectionBody(
    params.task,
    "Verifier-added fail-to-pass test patch context",
  );
  const verifierPatchPaths = verifierPatchContext
    ? extractPatchChangedFileCandidates(verifierPatchContext)
    : [];
  const entryPaths = (params.priorityPaths ?? []).filter(
    (path) => !isLikelyTestPath(path),
  );
  const oracleNames = extractOracleNames(task);
  const symbolLikeNames = extractSymbolLikeNames(task);
  const constants = extractSemanticConstants(task);
  const downstreamTargets = inferDownstreamInspectionTargets({
    task,
    constants,
    symbolLikeNames,
    oracleNames,
  });

  return {
    entryPaths: limitStrings(entryPaths, SEMANTIC_HINT_LIST_LIMIT),
    testOraclePaths: limitStrings(
      [...testOraclePaths, ...verifierPatchPaths].filter(isLikelyTestPath),
      SEMANTIC_HINT_LIST_LIMIT,
    ),
    oracleNames: limitStrings(oracleNames, SEMANTIC_HINT_LIST_LIMIT),
    symbolLikeNames: limitStrings(symbolLikeNames, SEMANTIC_HINT_LIST_LIMIT),
    constants: limitStrings(constants, SEMANTIC_HINT_LIST_LIMIT),
    downstreamTargets: limitStrings(downstreamTargets, SEMANTIC_HINT_LIST_LIMIT),
    verifierPatchContextPresent: verifierPatchContext.trim().length > 0,
  };
}

function buildSemanticInspectionExtractionText(task: string): string {
  const retrievalQuery = resolveTaskRetrievalQuery(task);
  const parts = [retrievalQuery.query];

  const failToPassHints = extractPromptSectionBody(task, "Fail-to-pass test hints");
  if (failToPassHints) {
    parts.push(failToPassHints);
  }

  const verifierPatchContext = extractPromptSectionBody(
    task,
    "Verifier-added fail-to-pass test patch context",
  );
  if (verifierPatchContext) {
    parts.push(verifierPatchContext);
  }

  const tracebackText = extractTracebackSemanticText(task);
  if (tracebackText && !parts.some((part) => part.includes(tracebackText))) {
    parts.push(tracebackText);
  }

  return parts.filter((part) => part.trim().length > 0).join("\n\n");
}

function extractTracebackSemanticText(task: string): string {
  const tracebackLines: string[] = [];
  for (const line of task.split(/\r?\n/)) {
    if (
      /^\s*Traceback\b/.test(line) ||
      /^\s*File\s+["'][^"']+["']\s*,\s*line\s+\d+/.test(line) ||
      /^\s*[A-Za-z_][A-Za-z0-9_.]*(?:Error|Exception|Warning)\b/.test(line)
    ) {
      tracebackLines.push(line.trim());
    }
  }
  return tracebackLines.join("\n");
}

export async function buildSemanticInspectionNeighborhood(params: {
  repositoryContext?: TaskContextRequest["repositoryContext"];
  summary: TaskContextSnapshotData["summary"];
  focusPath?: string;
  semanticInspectionHints: TaskContextSemanticInspectionHints;
  disableDependencySymbolContext?: boolean;
  forceRefresh?: boolean;
}): Promise<readonly TaskContextSemanticInspectionNeighborhoodItem[]> {
  if (params.disableDependencySymbolContext) {
    return [];
  }

  const retrievalSecondHopItems = buildSemanticSecondHopCandidates({
    summary: params.summary,
    focusPath: params.focusPath,
    hints: params.semanticInspectionHints,
  })
    .map((candidate) => ({
      sourceHint: candidate.sourceHint,
      resolvedPath: candidate.path,
      reason: candidate.reason,
      source: "retrieval_second_hop" as const,
    }));

  const activeRepositoryContextItems =
    params.repositoryContext && shouldRequestActiveRepositoryContextNeighborhood(
      params.semanticInspectionHints,
    )
      ? await buildActiveRepositoryContextNeighborhood({
          repositoryContext: params.repositoryContext,
          summary: params.summary,
          focusPath: params.focusPath,
          semanticInspectionHints: params.semanticInspectionHints,
          forceRefresh: params.forceRefresh,
        })
      : [];

  return limitSemanticInspectionNeighborhoodItems([
    ...activeRepositoryContextItems,
    ...retrievalSecondHopItems,
  ], SEMANTIC_HINT_LIST_LIMIT);
}

async function buildActiveRepositoryContextNeighborhood(params: {
  repositoryContext: TaskContextRequest["repositoryContext"];
  summary: TaskContextSnapshotData["summary"];
  focusPath?: string;
  semanticInspectionHints: TaskContextSemanticInspectionHints;
  forceRefresh?: boolean;
}): Promise<readonly TaskContextSemanticInspectionNeighborhoodItem[]> {
  const items: TaskContextSemanticInspectionNeighborhoodItem[] = [];
  const existingPaths = new Set(
    params.summary.files.map((file) => normalizeCandidatePath(file.path)),
  );
  const pathSeeds = selectActiveRepositoryContextPathSeeds({
    focusPath: params.focusPath,
    hints: params.semanticInspectionHints,
    existingPaths,
  });
  const symbolSeeds = selectActiveRepositoryContextSymbolSeeds({
    summary: params.summary,
    hints: params.semanticInspectionHints,
    pathSeeds,
  });

  for (const path of pathSeeds) {
    try {
      const impact = await params.repositoryContext.getImpactReport({
        path,
        maxDepth: 2,
        limit: ACTIVE_REPOSITORY_CONTEXT_PATH_LIMIT,
        projectLimit: 1,
        forceRefresh: params.forceRefresh,
      });

      for (const impactedFile of impact.files) {
        addNeighborhoodItem(items, existingPaths, {
          sourceHint: `impact:${path}`,
          resolvedPath: impactedFile.path,
          reason: isLikelyTestPath(impactedFile.path)
            ? "nearby assertion file"
            : "downstream consumer",
          source: "repository_impact_report",
          detail: `depth=${impactedFile.depth}; total_impacted_files=${impact.impactedFileCount}`,
        });
      }
    } catch (error) {
      addRepositoryContextErrorItem(items, existingPaths, {
        seed: path,
        api: "getImpactReport",
        error,
        fallbackPaths: [path],
      });
    }
  }

  for (const symbolName of symbolSeeds) {
    try {
      const graph = await params.repositoryContext.getSymbolGraph({
        name: symbolName,
        limit: ACTIVE_REPOSITORY_CONTEXT_REFERENCE_LIMIT,
        edgeLimit: ACTIVE_REPOSITORY_CONTEXT_EDGE_LIMIT,
        forceRefresh: params.forceRefresh,
      });

      for (const definition of graph.definitions) {
        addNeighborhoodItem(items, existingPaths, {
          sourceHint: `symbol:${symbolName}`,
          resolvedPath: definition.path,
          reason: "definition for symbol",
          source: "repository_symbol_graph",
          detail: `definition=${definition.name}:${definition.line}; references=${definition.totalReferenceCount}`,
        });
      }

      for (const edge of graph.edges) {
        addNeighborhoodItem(items, existingPaths, {
          sourceHint: `symbol:${symbolName}`,
          resolvedPath: edge.referencePath,
          reason: isLikelyTestPath(edge.referencePath)
            ? "nearby assertion file"
            : "reference consumer",
          source: "repository_symbol_graph",
          detail: `usage=${edge.usageKind}; line=${edge.referenceLine}; edge_source=${edge.source}`,
        });
      }

      for (const file of graph.files) {
        addNeighborhoodItem(items, existingPaths, {
          sourceHint: `symbol:${symbolName}`,
          resolvedPath: file.path,
          reason: isLikelyTestPath(file.path)
            ? "nearby assertion file"
            : "reference consumer",
          source: "repository_symbol_graph",
          detail: `references=${file.count}; usage=${file.usageKinds.join(",") || "unknown"}`,
        });
      }
    } catch (error) {
      addRepositoryContextErrorItem(items, existingPaths, {
        seed: symbolName,
        api: "getSymbolGraph",
        error,
        fallbackPaths: lookupSymbolDefinitionPaths(params.summary, symbolName),
      });
    }

    try {
      const references = await params.repositoryContext.getSymbolReferences({
        name: symbolName,
        limit: ACTIVE_REPOSITORY_CONTEXT_REFERENCE_LIMIT,
        forceRefresh: params.forceRefresh,
      });

      for (const file of references.files) {
        addNeighborhoodItem(items, existingPaths, {
          sourceHint: `symbol:${symbolName}`,
          resolvedPath: file.path,
          reason: isLikelyTestPath(file.path)
            ? "nearby assertion file"
            : "reference consumer",
          source: "repository_symbol_references",
          detail: `references=${file.count}; usage=${file.usageKinds.join(",") || "unknown"}`,
        });
      }
    } catch (error) {
      addRepositoryContextErrorItem(items, existingPaths, {
        seed: symbolName,
        api: "getSymbolReferences",
        error,
        fallbackPaths: lookupSymbolDefinitionPaths(params.summary, symbolName),
      });
    }
  }

  return items;
}

function shouldRequestActiveRepositoryContextNeighborhood(
  hints: TaskContextSemanticInspectionHints,
): boolean {
  return (
    hints.entryPaths.length > 0 ||
    hints.testOraclePaths.length > 0 ||
    hints.oracleNames.length > 0 ||
    hints.symbolLikeNames.length > 0 ||
    hints.downstreamTargets.length > 0 ||
    hints.verifierPatchContextPresent
  );
}

function selectActiveRepositoryContextPathSeeds(params: {
  focusPath?: string;
  hints: TaskContextSemanticInspectionHints;
  existingPaths: ReadonlySet<string>;
}): readonly string[] {
  return limitStrings(
    [
      ...(params.focusPath ? [params.focusPath] : []),
      ...params.hints.testOraclePaths,
      ...[...params.hints.entryPaths].reverse(),
      ...params.hints.entryPaths,
    ]
      .map(normalizeCandidatePath)
      .filter((path) => params.existingPaths.has(path)),
    ACTIVE_REPOSITORY_CONTEXT_PATH_LIMIT,
  );
}

function selectActiveRepositoryContextSymbolSeeds(params: {
  summary: TaskContextSnapshotData["summary"];
  hints: TaskContextSemanticInspectionHints;
  pathSeeds: readonly string[];
}): readonly string[] {
  const pathSeedSet = new Set(params.pathSeeds);
  const pathSymbols = params.summary.symbolDefinitions
    .filter((definition) => pathSeedSet.has(normalizeCandidatePath(definition.path)))
    .map((definition) => definition.name);
  const indexedSymbolNames = new Set(
    params.summary.symbolDefinitions.map((definition) => definition.name),
  );

  return limitStrings(
    [
      ...expandSymbolHintNames(params.hints.symbolLikeNames),
      ...expandSymbolHintNames(params.hints.oracleNames),
      ...pathSymbols,
    ].filter((name) =>
      isUsefulActiveRepositoryContextSymbolName(name, indexedSymbolNames),
    ),
    ACTIVE_REPOSITORY_CONTEXT_SYMBOL_LIMIT,
  );
}

function expandSymbolHintNames(values: readonly string[]): string[] {
  const names: string[] = [];
  for (const value of values) {
    const text = value.trim();
    if (!text || text.includes("/") || text.includes("\\")) {
      continue;
    }
    names.push(text);
    if (text.includes(".")) {
      names.push(...text.split("."));
    }
  }
  return names;
}

function isUsefulActiveRepositoryContextSymbolName(
  value: string,
  indexedSymbolNames: ReadonlySet<string>,
): boolean {
  const text = value.trim();
  return !/^test$/i.test(text) && (
    indexedSymbolNames.has(text) ||
    isUsefulSymbolLikeName(text)
  );
}

function addNeighborhoodItem(
  items: TaskContextSemanticInspectionNeighborhoodItem[],
  existingPaths: ReadonlySet<string>,
  item: TaskContextSemanticInspectionNeighborhoodItem,
): void {
  const resolvedPath = normalizeCandidatePath(item.resolvedPath);
  if (!resolvedPath || !existingPaths.has(resolvedPath)) {
    return;
  }

  items.push({
    ...item,
    resolvedPath,
  });
}

function addRepositoryContextErrorItem(
  items: TaskContextSemanticInspectionNeighborhoodItem[],
  existingPaths: ReadonlySet<string>,
  params: {
    seed: string;
    api: string;
    error: unknown;
    fallbackPaths?: readonly string[];
  },
): void {
  const seedPath = normalizeCandidatePath(params.seed);
  const resolvedPath = [
    seedPath,
    ...(params.fallbackPaths ?? []),
  ]
    .map(normalizeCandidatePath)
    .find((path) => existingPaths.has(path));
  if (!resolvedPath) {
    return;
  }

  addNeighborhoodItem(items, existingPaths, {
    sourceHint: `repository_context:${params.api}:${params.seed}`,
    resolvedPath,
    reason: "downstream consumer",
    source: "repository_context_error",
    detail: `failed:${params.api}; seed=${params.seed}; error=${formatRepositoryContextError(params.error)}`,
  });
}

function formatRepositoryContextError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/\s+/g, " ").slice(0, 160);
}

function lookupSymbolDefinitionPaths(
  summary: TaskContextSnapshotData["summary"],
  symbolName: string,
): readonly string[] {
  return summary.symbolDefinitions
    .filter((definition) => definition.name === symbolName)
    .map((definition) => definition.path);
}

export function resolveTaskRetrievalQuery(
  task: string,
): TaskContextRetrievalQueryMetadata {
  const taskHeading = findPromptSectionHeading(
    task,
    CLEAN_QUERY_TASK_SECTION_HEADING,
  );
  if (!taskHeading) {
    return buildFullTaskRetrievalQueryFallback(task);
  }

  const afterTaskHeading = task.slice(taskHeading.end);
  const wrapperRequirementsHeading =
    findWrapperRequirementsHeading(afterTaskHeading);
  const excludedSectionText = wrapperRequirementsHeading
    ? afterTaskHeading.slice(wrapperRequirementsHeading.start)
    : afterTaskHeading;
  const excludedSections = collectTaskRetrievalExcludedSections(excludedSectionText);
  const cleanQueryEnd =
    wrapperRequirementsHeading?.start ??
    excludedSections[0]?.start ??
    afterTaskHeading.length;
  const cleanQuery = afterTaskHeading.slice(0, cleanQueryEnd).trim();

  if (!cleanQuery) {
    return buildFullTaskRetrievalQueryFallback(task);
  }

  return {
    query: cleanQuery,
    mode: "clean_query",
    excludedSections: dedupeSectionLabels(excludedSections),
  };
}

async function loadTaskReferencedFiles(params: {
  workspaceRoot: string;
  task: string;
  priorityPaths?: readonly string[];
}): Promise<readonly TaskContextReferencedFile[]> {
  const referencedFiles: TaskContextReferencedFile[] = [];

  const candidates = resolvePriorityPaths({
    referencedFiles: extractTaskReferencedPathCandidates(params.task),
    explicitPriorityPaths: params.priorityPaths,
  });

  for (const candidatePath of candidates) {
    if (referencedFiles.length >= TASK_REFERENCED_FILE_LIMIT) {
      break;
    }

    try {
      const absolutePath = resolveInsideWorkspace(
        params.workspaceRoot,
        candidatePath,
      );
      const relativePath = toWorkspaceRelativePath(
        params.workspaceRoot,
        absolutePath,
      );
      const content = await readFile(absolutePath, "utf8");
      referencedFiles.push({
        path: relativePath,
        content: compactReferencedFileContent(content),
      });
    } catch {
      continue;
    }
  }

  return referencedFiles;
}

function extractTaskReferencedPathCandidates(task: string): string[] {
  const candidates: string[] = [];

  candidates.push(...extractTracebackFilePathCandidates(task));

  for (const line of task.split(/\r?\n/)) {
    if (/^\s*File\s+["'][^"']+["']\s*,\s*line\s+\d+/.test(line)) {
      continue;
    }
    for (const path of extractWorkspacePathCandidatesFromText(line)) {
      candidates.push(...expandRepoRelativePathCandidates(path));
    }
  }

  candidates.push(...extractPytestNodeIdPathCandidates(task));
  candidates.push(...extractUnittestHintPathCandidates(task));

  return dedupeStrings(
    candidates
      .map(normalizeCandidatePath)
      .filter((path) => path.length > 0),
  );
}

function extractTaskTestOraclePathCandidates(task: string): string[] {
  return dedupeStrings([
    ...extractPytestNodeIdPathCandidates(task),
    ...extractUnittestHintPathCandidates(task),
  ]);
}

function extractOracleNames(task: string): string[] {
  const names: string[] = [];

  const pytestExpression =
    /(?:^|[\s-])(?:[\w.-]+\/)+[\w.-]+\.(?:py|js|jsx|ts|tsx)(?:::[A-Za-z_][A-Za-z0-9_.\[\]-]*)+/g;
  for (const match of task.matchAll(pytestExpression)) {
    const nodeId = match[0].trim().replace(/^-+\s*/, "");
    for (const part of nodeId.split("::").slice(1)) {
      const cleaned = part.replace(/\[[^\]]+\]$/, "").trim();
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(cleaned)) {
        names.push(cleaned);
      }
    }
  }

  const unittestExpression =
    /^\s*(?:[-*]\s*)?(test[A-Za-z0-9_]*)\s+\(([A-Za-z_][A-Za-z0-9_.]*\.[A-Za-z_][A-Za-z0-9_]*)\)(?:\s+(?:\.\.\.\s*)?(?:ok|FAIL|ERROR|SKIP|skipped.*))?\s*$/gim;
  for (const match of task.matchAll(unittestExpression)) {
    names.push(match[1] ?? "");
    const className = (match[2] ?? "").split(".").at(-1) ?? "";
    names.push(className);
  }

  const functionExpression = /\b(?:def|function)\s+(test[A-Za-z0-9_]*)\s*\(/g;
  for (const match of task.matchAll(functionExpression)) {
    names.push(match[1] ?? "");
  }

  return dedupeStrings(names.filter(Boolean));
}

function extractSymbolLikeNames(task: string): string[] {
  const names: string[] = [];
  const expression =
    /\b[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*\b/g;
  for (const match of task.matchAll(expression)) {
    const value = match[0];
    if (!isUsefulSymbolLikeName(value)) {
      continue;
    }
    names.push(value);
  }
  return dedupeStrings(names);
}

function extractSemanticConstants(task: string): string[] {
  const constants: string[] = [];
  for (const match of task.matchAll(/(["'`])([^"'`\r\n]{1,80})\1/g)) {
    const value = (match[2] ?? "").trim();
    if (isUsefulSemanticConstant(value)) {
      constants.push(value);
    }
  }

  for (const match of task.matchAll(/\b[A-Z][A-Z0-9_]{1,}\b/g)) {
    const value = match[0];
    if (isUsefulSemanticConstant(value)) {
      constants.push(value);
    }
  }

  return dedupeStrings(constants);
}

function inferDownstreamInspectionTargets(params: {
  task: string;
  constants: readonly string[];
  symbolLikeNames: readonly string[];
  oracleNames: readonly string[];
}): string[] {
  const normalized = params.task.toLowerCase();
  const targets: string[] = [];

  if (/\b(parser|parse|regex|regexp|format|formatter|reader|read|write|roundtrip|round-trip)\b/.test(normalized)) {
    targets.push("parser/value-conversion path");
  }
  if (/\b(setting|settings|url|prefix|script_name|static_url|media_url|get_script_prefix)\b/.test(normalized)) {
    targets.push("downstream settings/prefix consumer");
  }
  if (/\b(error|warning|check|validator|validation|severity|type|message)\b/.test(normalized)) {
    targets.push("error construction and assertion path");
  }
  if (/\b(row|rows|column|columns|header|offset|shape|layout|table)\b/.test(normalized)) {
    targets.push("downstream layout/state consumer");
  }
  if (/\b(no|yes|true|false|null|none|nan)\b/i.test(params.constants.join("\n"))) {
    targets.push("expected-value normalization path");
  }
  if (params.oracleNames.length > 0) {
    targets.push("nearby test assertion neighborhood");
  }
  if (params.symbolLikeNames.some((name) => name.includes("."))) {
    targets.push("sibling API entry points");
  }

  return dedupeStrings(targets);
}

function extractPromptSectionBody(task: string, heading: string): string {
  const sectionHeading = findPromptSectionHeading(task, heading);
  if (!sectionHeading) {
    return "";
  }
  const afterHeading = task.slice(sectionHeading.end);
  const nextHeading = afterHeading.search(/^\S[^:\r\n]{1,80}:\s*$/m);
  return (nextHeading >= 0 ? afterHeading.slice(0, nextHeading) : afterHeading).trim();
}

function extractPatchChangedFileCandidates(text: string): string[] {
  const paths: string[] = [];
  for (const match of text.matchAll(/^diff --git a\/(.+?) b\/(.+)$/gm)) {
    paths.push(normalizeCandidatePath(match[2] ?? match[1] ?? ""));
  }
  for (const match of text.matchAll(/^\+\+\+\s+(?:b\/)?(.+)$/gm)) {
    paths.push(normalizeCandidatePath(match[1] ?? ""));
  }
  return dedupeStrings(paths.filter((path) => path && path !== "/dev/null"));
}

function isLikelyTestPath(path: string): boolean {
  return /(?:^|\/)(?:test|tests)\b|(?:^|\/)[^/]*(?:test|spec)[^/]*\.(?:py|js|jsx|ts|tsx)$/i
    .test(path.replace(/\\/g, "/"));
}

function isUsefulSymbolLikeName(value: string): boolean {
  if (value.length < 3 || value.length > 80) {
    return false;
  }
  if (/^\d/.test(value) || value.includes("__")) {
    return false;
  }
  if (COMMON_TASK_WORDS.has(value.toLowerCase())) {
    return false;
  }
  return (
    value.includes(".") ||
    /_/.test(value) ||
    /^[A-Z][A-Za-z0-9]*$/.test(value) ||
    /^[a-z]+[A-Z][A-Za-z0-9]*$/.test(value) ||
    /^test[A-Za-z0-9_]+$/.test(value)
  );
}

function isUsefulSemanticConstant(value: string): boolean {
  if (value.length === 0 || value.length > 80) {
    return false;
  }
  if (/^\d+$/.test(value)) {
    return false;
  }
  if (value.includes("/") || value.includes("\\")) {
    return false;
  }
  if (value !== value.toUpperCase() && COMMON_TASK_WORDS.has(value.toLowerCase())) {
    return false;
  }
  return (
    value.length <= 16 ||
    /^[A-Z][A-Z0-9_]+$/.test(value) ||
    /^[a-z0-9_.-]+$/.test(value)
  );
}

function limitStrings(
  values: readonly string[],
  limit: number,
): readonly string[] {
  return dedupeStrings(values.map((value) => value.trim()).filter(Boolean))
    .slice(0, limit);
}

function expandRepoRelativePathCandidates(
  path: string,
  options: { allowContainerWorkspacePrefix?: boolean } = {},
): string[] {
  const normalized = normalizeCandidatePath(path);
  if (!normalized) {
    return [];
  }

  const runtimeRelative = stripKnownRuntimePathPrefix(normalized, options);
  if (runtimeRelative) {
    return [runtimeRelative];
  }

  if (looksLikeExternalRuntimePath(normalized)) {
    return [];
  }

  return [normalized];
}

function stripKnownRuntimePathPrefix(
  path: string,
  options: { allowContainerWorkspacePrefix?: boolean } = {},
): string {
  const windowsRuntimePackageMatch = path.match(
    /^[a-z]:\/.+\/(?:site-packages|dist-packages)\/(.+\.(?:py|js|jsx|ts|tsx|go|rs|java|c|cc|cpp|h|hpp|md|txt|json|ya?ml|toml|sh|ps1))$/i,
  );
  if (windowsRuntimePackageMatch) {
    return normalizeCandidatePath(windowsRuntimePackageMatch[1] ?? "");
  }

  const runtimePackageMatch = path.match(
    /^(?:[a-z]:\/)?(?:usr|lib|opt|home|mnt|tmp|var|private)\/.+\/(?:site-packages|dist-packages)\/(.+\.(?:py|js|jsx|ts|tsx|go|rs|java|c|cc|cpp|h|hpp|md|txt|json|ya?ml|toml|sh|ps1))$/i,
  );
  if (runtimePackageMatch) {
    return normalizeCandidatePath(runtimePackageMatch[1] ?? "");
  }

  const containerWorkspaceMatch = options.allowContainerWorkspacePrefix
    ? path.match(
        /^(?:testbed|candidate)\/(.+\.(?:py|js|jsx|ts|tsx|go|rs|java|c|cc|cpp|h|hpp|md|txt|json|ya?ml|toml|sh|ps1))$/i,
      )
    : null;
  return normalizeCandidatePath(containerWorkspaceMatch?.[1] ?? "");
}

function looksLikeExternalRuntimePath(path: string): boolean {
  const lower = path.toLowerCase();
  return (
    /^[a-z]:\//i.test(path) ||
    /^(?:usr|lib|opt|home|mnt|tmp|var|private)\//.test(lower) ||
    looksLikeRuntimePackagePathTail(lower)
  );
}

function looksLikeRuntimePackagePathTail(path: string): boolean {
  return /(?:^|\/)(?:users\/[^/]+\/|home\/[^/]+\/|[^/]*\.?venv[^/]*\/|python\d+(?:\.\d+)?\/|lib\/python\d+(?:\.\d+)?\/).*(?:site-packages|dist-packages)\//i.test(
    path,
  );
}

function extractTracebackFilePathCandidates(task: string): string[] {
  const candidates: string[] = [];
  const expression = /^\s*File\s+["']([^"']+)["']\s*,\s*line\s+\d+/gm;
  for (const match of task.matchAll(expression)) {
    candidates.push(...expandRepoRelativePathCandidates(match[1] ?? "", {
      allowContainerWorkspacePrefix: true,
    }));
  }
  return candidates;
}

function extractPytestNodeIdPathCandidates(task: string): string[] {
  const candidates: string[] = [];
  const expression =
    /((?:[\w.-]+\/)+[\w.-]+\.(?:py|js|jsx|ts|tsx))(?:::[A-Za-z_][A-Za-z0-9_.\[\]-]*)+/g;
  for (const match of task.matchAll(expression)) {
    candidates.push(match[1]);
  }
  return candidates;
}

function extractUnittestHintPathCandidates(task: string): string[] {
  const candidates: string[] = [];
  const expression =
    /^\s*(?:[-*]\s*)?(test[A-Za-z0-9_]*)\s+\(([A-Za-z_][A-Za-z0-9_.]*\.[A-Za-z_][A-Za-z0-9_]*)\)(?:\s+(?:\.\.\.\s*)?(?:ok|FAIL|ERROR|SKIP|skipped.*))?\s*$/i;
  for (const line of task.split(/\r?\n/)) {
    const match = line.match(expression);
    if (!match) {
      continue;
    }
    const methodName = match[1] ?? "";
    const qualifiedCase = match[2] ?? "";
    if (!/^test/i.test(methodName)) {
      continue;
    }
    candidates.push(...pathCandidatesFromUnittestCase(qualifiedCase));
  }
  return candidates;
}

function pathCandidatesFromUnittestCase(qualifiedCase: string): string[] {
  const parts = qualifiedCase.split(".").filter(Boolean);
  if (parts.length < 2) {
    return [];
  }

  const moduleParts = [...parts];
  const lastPart = moduleParts.at(-1) ?? "";
  if (/^[A-Z]/.test(lastPart)) {
    moduleParts.pop();
  }
  if (moduleParts.length === 0) {
    return [];
  }

  const modulePath = `${moduleParts.join("/")}.py`;
  if (moduleParts.includes("tests") || moduleParts[0] === "tests") {
    return [modulePath];
  }
  return [`tests/${modulePath}`, modulePath];
}

function normalizeCandidatePath(path: string): string {
  return path
    .replace(/\\/g, "/")
    .replace(/^[("'`<]+/, "")
    .replace(/[)"'`>,.;:]+$/, "")
    .replace(/^\/+/, "")
    .trim();
}

function dedupeStrings(values: readonly string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (!value || seen.has(value)) {
      continue;
    }
    seen.add(value);
    result.push(value);
  }
  return result;
}

function compactReferencedFileContent(content: string): string {
  const lines = content.split(/\r?\n/);
  const limitedLines = lines.slice(0, TASK_REFERENCED_FILE_MAX_LINES);
  let compacted = limitedLines
    .map((line, index) => `${index + 1}: ${line}`)
    .join("\n");

  if (compacted.length > TASK_REFERENCED_FILE_MAX_CHARS) {
    compacted = `${compacted.slice(0, TASK_REFERENCED_FILE_MAX_CHARS)}\n... [truncated]`;
  } else if (lines.length > TASK_REFERENCED_FILE_MAX_LINES) {
    compacted = `${compacted}\n... [truncated]`;
  }

  return compacted;
}

function resolvePriorityPaths(params: {
  focusPath?: string;
  referencedFiles?: readonly string[];
  explicitPriorityPaths?: readonly string[];
}): readonly string[] {
  const priorityPaths = new Set<string>();

  if (params.focusPath) {
    priorityPaths.add(params.focusPath.replace(/\\/g, "/"));
  }

  for (const path of params.explicitPriorityPaths ?? []) {
    priorityPaths.add(path.replace(/\\/g, "/"));
  }

  for (const path of params.referencedFiles ?? []) {
    priorityPaths.add(path.replace(/\\/g, "/"));
  }

  return [...priorityPaths];
}

type PromptSectionHeading = {
  label: string;
  start: number;
  end: number;
};

function buildFullTaskRetrievalQueryFallback(
  task: string,
): TaskContextRetrievalQueryMetadata {
  return {
    query: task,
    mode: "full_task_fallback",
    excludedSections: [],
  };
}

function collectTaskRetrievalExcludedSections(
  text: string,
): readonly PromptSectionHeading[] {
  return TASK_RETRIEVAL_EXCLUDED_SECTION_HEADINGS.flatMap((heading) =>
    findPromptSectionHeadings(text, heading)
  ).sort((left, right) => left.start - right.start);
}

function findPromptSectionHeading(
  text: string,
  heading: string,
): PromptSectionHeading | null {
  return findPromptSectionHeadings(text, heading)[0] ?? null;
}

function findWrapperRequirementsHeading(
  text: string,
): PromptSectionHeading | null {
  for (const heading of findPromptSectionHeadings(text, "Requirements")) {
    if (isWrapperRequirementsBody(text.slice(heading.end))) {
      return heading;
    }
  }

  return null;
}

function findPromptSectionHeadings(
  text: string,
  heading: string,
): readonly PromptSectionHeading[] {
  const expression = new RegExp(
    `^${escapeRegExp(heading)}:\\s*$`,
    "gim",
  );
  const matches: PromptSectionHeading[] = [];

  for (const match of text.matchAll(expression)) {
    matches.push({
      label: heading,
      start: match.index,
      end: match.index + match[0].length,
    });
  }

  return matches;
}

function isWrapperRequirementsBody(text: string): boolean {
  const firstContentLine = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return firstContentLine === WRAPPER_REQUIREMENTS_FIRST_BULLET;
}

function dedupeSectionLabels(
  sections: readonly PromptSectionHeading[],
): readonly string[] {
  const labels: string[] = [];
  const seen = new Set<string>();

  for (const section of sections) {
    if (seen.has(section.label)) {
      continue;
    }

    seen.add(section.label);
    labels.push(section.label);
  }

  return labels;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
