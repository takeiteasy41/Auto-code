import { basename, dirname } from "node:path";
import { buildRankedRetrievalMatches } from "./repositoryFileRanking.js";
import { loadRepositoryRetrievalSnapshot } from "./repositoryRetrievalSnapshot.js";
import {
  DEFAULT_RETRIEVAL_LIMIT,
  type RetrievalSecondHopCandidate,
  type RetrievalSecondHopHints,
  type RetrievalSecondHopReason,
  type RetrievalRequest,
  type RetrievalResult,
  type RetrievalScoreEntry,
} from "./types.js";
import type { DependencyEdge, RepoSummary } from "../repo/types.js";

const SYMBOL_KINDS = new Set([
  "class",
  "const",
  "enum",
  "function",
  "interface",
  "module",
  "namespace",
  "type",
  "variable",
]);

const USAGE_KINDS = new Set([
  "call",
  "export",
  "extends",
  "implements",
  "import",
  "jsx",
  "new",
  "read",
  "type",
  "write",
]);

const SYMBOL_EDGE_RETRIEVAL_SCORE = 50;
const SEMANTIC_SECOND_HOP_SCORE: Record<RetrievalSecondHopReason, number> = {
  "entry path": 34,
  "test oracle path": 34,
  "definition for symbol": 28,
  "reference consumer": 24,
  "dependency neighbor": 16,
  "oracle implementation peer": 38,
  "same-module consumer": 18,
  "nearby assertion file": 22,
  "downstream consumer": 20,
};
const STRUCTURE_FALLBACK_ENTRYPOINT_BASENAMES = new Set([
  "main",
  "index",
  "cli",
  "app",
  "server",
]);
const STRUCTURE_FALLBACK_CORE_MODULE_BASENAMES = new Set([
  "command",
  "commands",
  "context",
  "queryengine",
  "task",
  "tasks",
  "tool",
  "tools",
]);

export async function retrieveRelevantFiles(
  params: RetrievalRequest,
): Promise<RetrievalResult> {
  const snapshot = await loadRepositoryRetrievalSnapshot(params);
  const effectiveScores = selectEffectiveRetrievalScores({
    summary: params.summary,
    queryTerms: snapshot.queryTerms,
    orderedQueryTerms: snapshot.orderedQueryTerms,
    scores: snapshot.scores,
    focusPath: params.focusPath,
    disableDependencySymbolContext:
      params.disableDependencySymbolContext,
  });
  const semanticSecondHopScores = buildSemanticSecondHopScoreEntries({
    summary: params.summary,
    focusPath: params.focusPath,
    queryTerms: snapshot.queryTerms,
    hints: mergeRetrievalSecondHopHints(
      params.semanticInspectionHints,
      params.secondHopHints,
    ),
    disabled: params.disableDependencySymbolContext,
  });

  const ranked = buildRankedRetrievalMatches({
    scores: effectiveScores,
    edges: params.summary.edges,
    limit: params.limit ?? DEFAULT_RETRIEVAL_LIMIT,
    focusPath: params.focusPath,
  });
  const semanticSecondHopMatches = buildRankedRetrievalMatches({
    scores: semanticSecondHopScores,
    edges: params.summary.edges,
    limit: params.limit ?? DEFAULT_RETRIEVAL_LIMIT,
    focusPath: params.focusPath,
  });

  if (
    ranked.length === 0 &&
    snapshot.queryTerms.length === 0 &&
    !params.focusPath
  ) {
    const fallback = buildRankedRetrievalMatches({
      scores: buildStructureFallbackScores(params),
      edges: params.summary.edges,
      limit: params.limit ?? DEFAULT_RETRIEVAL_LIMIT,
      focusPath: params.focusPath,
    });
    if (fallback.length > 0) {
      return {
        query: params.query,
        matches: fallback,
        semanticSecondHopMatches,
      };
    }
  }

  return { query: params.query, matches: ranked, semanticSecondHopMatches };
}

export function buildSemanticSecondHopCandidates(params: {
  summary: RepoSummary;
  focusPath?: string;
  queryTerms?: readonly string[];
  hints?: RetrievalSecondHopHints | null;
  disabled?: boolean;
}): RetrievalSecondHopCandidate[] {
  if (params.disabled) {
    return [];
  }

  const hints = normalizeRetrievalSecondHopHints(params.hints);
  if (!hasRetrievalSecondHopHints(hints)) {
    return [];
  }

  const existingPaths = new Set(
    params.summary.files.map((file) => normalizePath(file.path)),
  );
  const candidates: RetrievalSecondHopCandidate[] = [];

  for (const path of hints.entryPaths) {
    addSecondHopCandidate(candidates, existingPaths, {
      path,
      sourceHint: path,
      reason: "entry path",
    });
  }

  for (const path of hints.testOraclePaths) {
    addSecondHopCandidate(candidates, existingPaths, {
      path,
      sourceHint: path,
      reason: "test oracle path",
    });
  }

  for (const seedPath of seedSecondHopPaths({
    focusPath: params.focusPath,
    hints,
  })) {
    for (const neighbor of directDependencyNeighborPaths(params.summary.edges, seedPath)) {
      addSecondHopCandidate(candidates, existingPaths, {
        path: neighbor,
        sourceHint: seedPath,
        reason: "dependency neighbor",
      });
    }
  }

  const symbolHints = normalizeSymbolHintNames([
    ...hints.symbolLikeNames,
    ...hints.oracleNames,
    ...(params.queryTerms ?? []),
  ]);
  for (const symbolName of symbolHints) {
    const definitions = params.summary.symbolDefinitions.filter(
      (definition) => normalizeSymbolName(definition.name) === symbolName,
    );
    for (const definition of definitions) {
      addSecondHopCandidate(candidates, existingPaths, {
        path: definition.path,
        sourceHint: definition.name,
        reason: "definition for symbol",
      });
    }

    const referenceEdges = params.summary.symbolReferenceEdges.filter(
      (edge) => normalizeSymbolName(edge.definitionName) === symbolName,
    );
    for (const edge of referenceEdges) {
      addSecondHopCandidate(candidates, existingPaths, {
        path: edge.definitionPath,
        sourceHint: edge.definitionName,
        reason: "definition for symbol",
      });
      addSecondHopCandidate(candidates, existingPaths, {
        path: edge.referencePath,
        sourceHint: edge.definitionName,
        reason: "reference consumer",
      });
    }
  }

  for (const seedPath of seedSecondHopPaths({
    focusPath: params.focusPath,
    hints,
  })) {
    for (const sameModulePath of sameModuleConsumerPaths({
      summary: params.summary,
      seedPath,
    })) {
      addSecondHopCandidate(candidates, existingPaths, {
        path: sameModulePath,
        sourceHint: seedPath,
        reason: "same-module consumer",
      });
    }
  }

  for (const oracleImplementationPath of oracleImplementationPeerPaths({
    summary: params.summary,
    hints,
  })) {
    addSecondHopCandidate(candidates, existingPaths, {
      path: oracleImplementationPath.path,
      sourceHint: oracleImplementationPath.sourceHint,
      reason: "oracle implementation peer",
    });
  }

  if (shouldPreferTestAssertionNeighborhood(hints)) {
    const assertionHints = [
      ...hints.oracleNames,
      ...hints.constants,
      ...hints.symbolLikeNames,
    ];
    for (const file of params.summary.files) {
      const path = normalizePath(file.path);
      if (!isLikelyTestPath(path)) {
        continue;
      }
      const score = testAssertionPathScore({
        path,
        hints: assertionHints,
        oraclePaths: hints.testOraclePaths,
      });
      if (score <= 0) {
        continue;
      }
      addSecondHopCandidate(candidates, existingPaths, {
        path,
        sourceHint: assertionHints.join(", ") || "test oracle",
        reason: "nearby assertion file",
        score,
      });
    }
  }

  if (shouldPreferDownstreamConsumers(hints)) {
    const downstreamTerms = downstreamConsumerTerms(hints);
    for (const file of params.summary.files) {
      const path = normalizePath(file.path);
      if (isLikelyTestPath(path)) {
        continue;
      }
      const score = downstreamConsumerPathScore({
        path,
        terms: downstreamTerms,
        entryPaths: hints.entryPaths,
      });
      if (score <= 0) {
        continue;
      }
      addSecondHopCandidate(candidates, existingPaths, {
        path,
        sourceHint: hints.downstreamTargets.join(", ") || "downstream target",
        reason: "downstream consumer",
        score,
      });
    }
  }

  return dedupeSecondHopCandidates(candidates);
}

function buildSemanticSecondHopScoreEntries(params: {
  summary: RepoSummary;
  focusPath?: string;
  queryTerms?: readonly string[];
  hints?: RetrievalSecondHopHints | null;
  disabled?: boolean;
}): Map<string, RetrievalScoreEntry> {
  const scores = new Map<string, RetrievalScoreEntry>();
  for (const candidate of buildSemanticSecondHopCandidates(params)) {
    const existing = scores.get(candidate.path) ?? {
      score: 0,
      reasons: [],
    };
    scores.set(candidate.path, {
      score: existing.score + candidate.score,
      reasons: [
        `semantic second-hop ${candidate.reason}: ${candidate.sourceHint}`,
        ...existing.reasons,
      ],
    });
  }
  return scores;
}

function mergeRetrievalSecondHopHints(
  left?: RetrievalSecondHopHints,
  right?: RetrievalSecondHopHints,
): RetrievalSecondHopHints | null {
  if (!left && !right) {
    return null;
  }

  return {
    entryPaths: dedupeStrings([
      ...normalizeStringList(left?.entryPaths),
      ...normalizeStringList(right?.entryPaths),
    ]),
    testOraclePaths: dedupeStrings([
      ...normalizeStringList(left?.testOraclePaths),
      ...normalizeStringList(right?.testOraclePaths),
    ]),
    oracleNames: dedupeStrings([
      ...normalizeStringList(left?.oracleNames),
      ...normalizeStringList(right?.oracleNames),
    ]),
    symbolLikeNames: dedupeStrings([
      ...normalizeStringList(left?.symbolLikeNames),
      ...normalizeStringList(right?.symbolLikeNames),
    ]),
    constants: dedupeStrings([
      ...normalizeStringList(left?.constants),
      ...normalizeStringList(right?.constants),
    ]),
    downstreamTargets: dedupeStrings([
      ...normalizeStringList(left?.downstreamTargets),
      ...normalizeStringList(right?.downstreamTargets),
    ]),
    verifierPatchContextPresent: Boolean(
      left?.verifierPatchContextPresent || right?.verifierPatchContextPresent,
    ),
  };
}

function normalizeRetrievalSecondHopHints(
  hints?: RetrievalSecondHopHints | null,
): Required<RetrievalSecondHopHints> {
  return {
    entryPaths: normalizeStringList(hints?.entryPaths).map(normalizePath),
    testOraclePaths: normalizeStringList(hints?.testOraclePaths).map(normalizePath),
    oracleNames: normalizeStringList(hints?.oracleNames),
    symbolLikeNames: normalizeStringList(hints?.symbolLikeNames),
    constants: normalizeStringList(hints?.constants),
    downstreamTargets: normalizeStringList(hints?.downstreamTargets),
    verifierPatchContextPresent: Boolean(hints?.verifierPatchContextPresent),
  };
}

function hasRetrievalSecondHopHints(
  hints: Required<RetrievalSecondHopHints>,
): boolean {
  return (
    hints.verifierPatchContextPresent ||
    hints.entryPaths.length > 0 ||
    hints.testOraclePaths.length > 0 ||
    hints.oracleNames.length > 0 ||
    hints.symbolLikeNames.length > 0 ||
    hints.constants.length > 0 ||
    hints.downstreamTargets.length > 0
  );
}

function addSecondHopCandidate(
  candidates: RetrievalSecondHopCandidate[],
  existingPaths: ReadonlySet<string>,
  candidate: Omit<RetrievalSecondHopCandidate, "score"> & { score?: number },
): void {
  const path = normalizePath(candidate.path);
  if (!path || !existingPaths.has(path)) {
    return;
  }
  candidates.push({
    path,
    sourceHint: candidate.sourceHint,
    reason: candidate.reason,
    score:
      candidate.score ??
      SEMANTIC_SECOND_HOP_SCORE[candidate.reason],
  });
}

function dedupeSecondHopCandidates(
  candidates: readonly RetrievalSecondHopCandidate[],
): RetrievalSecondHopCandidate[] {
  const byKey = new Map<string, RetrievalSecondHopCandidate>();
  for (const candidate of candidates) {
    const key = `${candidate.path}\n${candidate.sourceHint}\n${candidate.reason}`;
    const existing = byKey.get(key);
    if (!existing || candidate.score > existing.score) {
      byKey.set(key, candidate);
    }
  }
  return [...byKey.values()].sort(
    (left, right) =>
      right.score - left.score ||
      left.path.localeCompare(right.path) ||
      left.reason.localeCompare(right.reason),
  );
}

function seedSecondHopPaths(params: {
  focusPath?: string;
  hints: Required<RetrievalSecondHopHints>;
}): string[] {
  return dedupeStrings([
    ...(params.focusPath ? [params.focusPath] : []),
    ...params.hints.entryPaths,
    ...params.hints.testOraclePaths,
  ].map(normalizePath));
}

function directDependencyNeighborPaths(
  edges: readonly DependencyEdge[],
  seedPath: string,
): string[] {
  const normalizedSeed = normalizePath(seedPath);
  const neighbors: string[] = [];
  for (const edge of edges) {
    const from = normalizePath(edge.from);
    const to = normalizePath(edge.to);
    if (from === normalizedSeed) {
      neighbors.push(to);
    }
    if (to === normalizedSeed) {
      neighbors.push(from);
    }
  }
  return dedupeStrings(neighbors);
}

function sameModuleConsumerPaths(params: {
  summary: RepoSummary;
  seedPath: string;
}): string[] {
  const seedPath = normalizePath(params.seedPath);
  const seedDirectory = dirname(seedPath).replace(/\\/g, "/");
  const seedStem = basename(seedPath, extensionOfPath(seedPath)).toLowerCase();
  if (!seedPath || !seedDirectory) {
    return [];
  }

  const consumerTerms = [
    seedStem,
    "consumer",
    "reader",
    "writer",
    "parser",
    "formatter",
    "checks",
    "check",
    "settings",
    "prefix",
    "url",
  ];
  return params.summary.files
    .map((file) => normalizePath(file.path))
    .filter((path) => path !== seedPath)
    .filter((path) => dirname(path).replace(/\\/g, "/") === seedDirectory)
    .filter((path) => !isLikelyMarkdownPath(path))
    .filter((path) => {
      const lower = path.toLowerCase();
      return consumerTerms.some((term) => term && lower.includes(term));
    });
}

function oracleImplementationPeerPaths(params: {
  summary: RepoSummary;
  hints: Required<RetrievalSecondHopHints>;
}): Array<{ path: string; sourceHint: string }> {
  const implementationFiles = params.summary.files
    .map((file) => normalizePath(file.path))
    .filter((path) => !isLikelyTestPath(path))
    .filter((path) => !isLikelyMarkdownPath(path));
  const candidates: Array<{ path: string; sourceHint: string }> = [];
  const moduleHints = oracleImplementationModuleHints(params.hints);

  for (const testPath of params.hints.testOraclePaths) {
    const oracleDirectory = dirname(normalizePath(testPath)).replace(/\\/g, "/");
    const implementationDirectory = implementationDirectoryForTestPath(oracleDirectory);
    const oracleStem = stripTestAffixes(
      basename(testPath, extensionOfPath(testPath)).toLowerCase(),
    );
    const stems = dedupeStrings([
      oracleStem,
      ...moduleHints.map((hint) => hint.moduleStem),
    ].filter((stem) => stem.length >= 2));

    for (const path of implementationFiles) {
      const pathDirectory = dirname(path).replace(/\\/g, "/");
      if (pathDirectory !== implementationDirectory) {
        continue;
      }
      const stem = basename(path, extensionOfPath(path)).toLowerCase();
      if (!stems.includes(stem)) {
        continue;
      }
      candidates.push({
        path,
        sourceHint: testPath,
      });
    }
  }

  for (const hint of moduleHints) {
    if (!hint.packageHint) {
      continue;
    }
    for (const path of implementationFiles) {
      if (!doesPathMatchModuleHint(path, hint)) {
        continue;
      }
      candidates.push({
        path,
        sourceHint: hint.source,
      });
    }
  }

  return dedupePathSourcePairs(candidates);
}

function oracleImplementationModuleHints(
  hints: Required<RetrievalSecondHopHints>,
): Array<{ packageHint: string | null; moduleStem: string; source: string }> {
  const values = [
    ...hints.symbolLikeNames,
    ...hints.constants,
    ...hints.oracleNames,
  ];
  const moduleHints: Array<{
    packageHint: string | null;
    moduleStem: string;
    source: string;
  }> = [];

  for (const value of values) {
    const text = value.trim();
    if (!text || text.includes("/") || text.includes("\\")) {
      continue;
    }
    const parts = text
      .split(".")
      .map((part) => normalizeModuleStem(part))
      .filter(Boolean);
    if (parts.length === 0) {
      continue;
    }

    if (parts.length >= 2) {
      const moduleStem = parts.at(-1) ?? "";
      const packageHint = parts.at(-2) ?? null;
      if (isUsefulModuleStem(moduleStem)) {
        moduleHints.push({
          packageHint,
          moduleStem,
          source: text,
        });
      }
      continue;
    }

    const moduleStem = parts[0] ?? "";
    if (isUsefulModuleStem(moduleStem)) {
      moduleHints.push({
        packageHint: null,
        moduleStem,
        source: text,
      });
    }
  }

  return dedupeModuleHints(moduleHints);
}

function implementationDirectoryForTestPath(testDirectory: string): string {
  return testDirectory
    .replace(/\/tests?$/i, "")
    .replace(/^tests?\//i, "");
}

function stripTestAffixes(stem: string): string {
  return stem
    .replace(/^test_+/i, "")
    .replace(/_+test$/i, "")
    .toLowerCase();
}

function doesPathMatchModuleHint(
  path: string,
  hint: { packageHint: string | null; moduleStem: string },
): boolean {
  const stem = basename(path, extensionOfPath(path)).toLowerCase();
  if (stem !== hint.moduleStem) {
    return false;
  }
  if (!hint.packageHint) {
    return true;
  }

  const directoryParts = dirname(path)
    .replace(/\\/g, "/")
    .toLowerCase()
    .split("/")
    .filter(Boolean);
  return directoryParts.at(-1) === hint.packageHint;
}

function normalizeModuleStem(value: string): string {
  return value
    .trim()
    .replace(/(?<=[a-z0-9])(?=[A-Z])/g, "_")
    .replace(/[^A-Za-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
}

function isUsefulModuleStem(value: string): boolean {
  return (
    value.length >= 2 &&
    value.length <= 40 &&
    !COMMON_MODULE_HINT_WORDS.has(value)
  );
}

const COMMON_MODULE_HINT_WORDS = new Set([
  "assert",
  "class",
  "count",
  "data",
  "description",
  "expected",
  "format",
  "header",
  "headers",
  "name",
  "none",
  "output",
  "please",
  "python",
  "response",
  "row",
  "rows",
  "stdout",
  "table",
  "test",
  "tests",
  "unit",
  "value",
  "wave",
]);

function dedupeModuleHints(
  hints: Array<{ packageHint: string | null; moduleStem: string; source: string }>,
): Array<{ packageHint: string | null; moduleStem: string; source: string }> {
  const seen = new Set<string>();
  const result: Array<{
    packageHint: string | null;
    moduleStem: string;
    source: string;
  }> = [];
  for (const hint of hints) {
    const key = `${hint.packageHint ?? ""}\n${hint.moduleStem}\n${hint.source}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(hint);
  }
  return result;
}

function dedupePathSourcePairs(
  values: Array<{ path: string; sourceHint: string }>,
): Array<{ path: string; sourceHint: string }> {
  const seen = new Set<string>();
  const result: Array<{ path: string; sourceHint: string }> = [];
  for (const value of values) {
    const key = `${value.path}\n${value.sourceHint}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(value);
  }
  return result.sort(
    (left, right) =>
      left.path.localeCompare(right.path) ||
      left.sourceHint.localeCompare(right.sourceHint),
  );
}

function shouldPreferTestAssertionNeighborhood(
  hints: Required<RetrievalSecondHopHints>,
): boolean {
  return (
    hints.verifierPatchContextPresent ||
    hints.testOraclePaths.length > 0 ||
    hints.oracleNames.length > 0 ||
    hints.downstreamTargets.some((target) =>
      normalizePlainText(target).includes("assertion") ||
      normalizePlainText(target).includes("test"),
    )
  );
}

function shouldPreferDownstreamConsumers(
  hints: Required<RetrievalSecondHopHints>,
): boolean {
  return hints.downstreamTargets.length > 0;
}

function testAssertionPathScore(params: {
  path: string;
  hints: readonly string[];
  oraclePaths: readonly string[];
}): number {
  const normalizedPath = normalizePlainText(params.path);
  let score = 0;
  for (const oraclePath of params.oraclePaths) {
    const oracleDirectory = dirname(normalizePath(oraclePath)).replace(/\\/g, "/");
    if (oracleDirectory && dirname(params.path).replace(/\\/g, "/") === oracleDirectory) {
      score = Math.max(score, SEMANTIC_SECOND_HOP_SCORE["nearby assertion file"]);
    }
  }
  for (const hint of params.hints) {
    const normalizedHint = normalizePlainText(hint);
    if (normalizedHint.length >= 3 && normalizedPath.includes(normalizedHint)) {
      score += 6;
    }
  }
  return score;
}

function downstreamConsumerPathScore(params: {
  path: string;
  terms: readonly string[];
  entryPaths: readonly string[];
}): number {
  const normalizedPath = normalizePlainText(params.path);
  let score = 0;
  for (const term of params.terms) {
    const normalizedTerm = normalizePlainText(term);
    if (normalizedTerm.length >= 3 && normalizedPath.includes(normalizedTerm)) {
      score += 8;
    }
  }
  for (const entryPath of params.entryPaths) {
    const entryDirectory = dirname(normalizePath(entryPath)).replace(/\\/g, "/");
    if (entryDirectory && dirname(params.path).replace(/\\/g, "/") === entryDirectory) {
      score += 4;
    }
  }
  return score;
}

function downstreamConsumerTerms(
  hints: Required<RetrievalSecondHopHints>,
): string[] {
  const terms: string[] = [];
  for (const target of hints.downstreamTargets) {
    const normalized = normalizePlainText(target);
    if (normalized.includes("parser") || normalized.includes("conversion")) {
      terms.push("parse", "parser", "reader", "convert", "value");
    }
    if (normalized.includes("settings") || normalized.includes("prefix")) {
      terms.push("setting", "settings", "prefix", "static", "media", "url");
    }
    if (normalized.includes("error") || normalized.includes("assertion")) {
      terms.push("error", "errors", "warning", "warnings", "check", "checks", "message");
    }
    if (normalized.includes("layout") || normalized.includes("state")) {
      terms.push("reader", "writer", "row", "column", "header", "table");
    }
  }
  terms.push(...hints.symbolLikeNames, ...hints.oracleNames);
  return dedupeStrings(terms);
}

function normalizeSymbolHintNames(values: readonly string[]): string[] {
  const names: string[] = [];
  for (const value of values) {
    const text = value.trim();
    if (!text || text.includes("/")) {
      continue;
    }
    for (const part of text.split(".")) {
      const normalized = normalizeSymbolName(part);
      if (normalized.length >= 2) {
        names.push(normalized);
      }
    }
    const normalized = normalizeSymbolName(text);
    if (normalized.length >= 2) {
      names.push(normalized);
    }
  }
  return dedupeStrings(names);
}

function normalizeSymbolName(value: string): string {
  return value.trim().toLowerCase();
}

function normalizePlainText(value: string): string {
  return value
    .replace(/\\/g, "/")
    .replace(/(?<=[a-z0-9])(?=[A-Z])/g, " ")
    .toLowerCase()
    .replace(/[^a-z0-9_/.-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeStringList(values?: readonly string[]): string[] {
  return dedupeStrings(
    (values ?? [])
      .map((value) => String(value).trim())
      .filter(Boolean),
  );
}

function dedupeStrings(values: readonly string[]): string[] {
  return [...new Set(values.filter((value) => value.trim().length > 0))];
}

function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.\/+/, "").trim();
}

function extensionOfPath(path: string): string {
  const name = basename(path);
  const dotIndex = name.lastIndexOf(".");
  return dotIndex >= 0 ? name.slice(dotIndex) : "";
}

function isLikelyTestPath(path: string): boolean {
  return /(?:^|\/)(?:test|tests)\b|(?:^|\/)[^/]*(?:test|spec)[^/]*\.(?:py|js|jsx|ts|tsx)$/i
    .test(path.replace(/\\/g, "/"));
}

function isLikelyMarkdownPath(path: string): boolean {
  return path.toLowerCase().endsWith(".md");
}

function selectEffectiveRetrievalScores(params: {
  summary: RetrievalRequest["summary"];
  queryTerms: readonly string[];
  orderedQueryTerms: readonly string[];
  scores: ReadonlyMap<string, RetrievalScoreEntry>;
  focusPath?: string;
  disableDependencySymbolContext?: boolean;
}): Map<string, RetrievalScoreEntry> {
  if (params.disableDependencySymbolContext) {
    return new Map(params.scores);
  }

  if (
    !params.focusPath ||
    !isStructuredSymbolLikeRetrievalQuery(params.orderedQueryTerms)
  ) {
    return new Map(params.scores);
  }

  const symbolSignal = extractStructuredSymbolRetrievalSignal(params.orderedQueryTerms);
  if (!symbolSignal) {
    return new Map(params.scores);
  }

  const focusProjectRoots = findMostSpecificFocusProjectRoots(
    params.summary.projects.map((project) => project.root),
    symbolSignal.referencePath,
  );

  const matchedEdges = params.summary.symbolReferenceEdges.filter(
    (edge) =>
      edge.referencePath.toLowerCase() === symbolSignal.referencePath &&
      edge.definitionKind === symbolSignal.kind &&
      edge.usageKind === symbolSignal.usageKind &&
      edge.definitionName.toLowerCase() === symbolSignal.name,
  );
  if (matchedEdges.length === 0) {
    return filterScoresToFocusProjectRoots({
      scores: params.scores,
      focusPath: symbolSignal.referencePath,
      focusProjectRoots,
    });
  }

  const rootScopedEdges =
    focusProjectRoots.length === 0
      ? matchedEdges
      : matchedEdges.filter((edge) =>
          focusProjectRoots.some((root) =>
            isPathWithinProjectRoot(edge.definitionPath, root),
          ),
        );
  const effectiveEdges =
    rootScopedEdges.length > 0 ? rootScopedEdges : matchedEdges;

  const symbolPaths = new Set<string>();
  for (const edge of effectiveEdges) {
    symbolPaths.add(edge.referencePath);
    symbolPaths.add(edge.definitionPath);
  }

  const focusedScores = new Map<string, RetrievalScoreEntry>();
  for (const path of symbolPaths) {
    const existing = params.scores.get(path);
    const reasons = existing ? [...existing.reasons] : [];
    reasons.unshift(
      `matches symbol reference edge "${effectiveEdges[0]?.definitionName ?? symbolSignal.name}" for focus path "${symbolSignal.referencePath}"`,
    );
    focusedScores.set(path, {
      score: (existing?.score ?? 0) + SYMBOL_EDGE_RETRIEVAL_SCORE,
      reasons,
    });
  }

  return focusedScores;
}

function filterScoresToFocusProjectRoots(params: {
  scores: ReadonlyMap<string, RetrievalScoreEntry>;
  focusPath: string;
  focusProjectRoots: readonly string[];
}): Map<string, RetrievalScoreEntry> {
  if (params.focusProjectRoots.length === 0) {
    return new Map(params.scores);
  }

  const focusedScores = new Map<string, RetrievalScoreEntry>();
  for (const [path, entry] of params.scores.entries()) {
    if (
      path === params.focusPath ||
      params.focusProjectRoots.some((root) => isPathWithinProjectRoot(path, root))
    ) {
      focusedScores.set(path, {
        score: entry.score,
        reasons: [...entry.reasons],
      });
    }
  }

  return focusedScores.size > 0 ? focusedScores : new Map(params.scores);
}

function isStructuredSymbolLikeRetrievalQuery(
  queryTerms: readonly string[],
): boolean {
  return extractStructuredSymbolRetrievalSignal(queryTerms) !== null;
}

function extractStructuredSymbolRetrievalSignal(
  queryTerms: readonly string[],
): {
  name: string;
  kind: string;
  usageKind: string;
  referencePath: string;
} | null {
  const [nameTerm, kindTerm, usageKindTerm] = queryTerms;
  const referencePath = queryTerms.slice(3).find(
    (term) => term.includes("/") && /\.[a-z0-9]+$/.test(term),
  );
  if (
    !nameTerm ||
    !kindTerm ||
    !usageKindTerm ||
    !SYMBOL_KINDS.has(kindTerm) ||
    !USAGE_KINDS.has(usageKindTerm) ||
    !referencePath
  ) {
    return null;
  }

  const name = nameTerm.toLowerCase();
  const kind = kindTerm;
  const usageKind = usageKindTerm;
  if (!name || !kind || !usageKind) {
    return null;
  }

  return {
    name,
    kind,
    usageKind,
    referencePath,
  };
}

function findMostSpecificFocusProjectRoots(
  projectRoots: readonly string[],
  focusPath: string,
): readonly string[] {
  const matchingRoots = [...new Set(projectRoots)]
    .filter((root) => root !== ".")
    .filter((root) => isPathWithinProjectRoot(focusPath, root))
    .sort((left, right) => getProjectRootDepth(right) - getProjectRootDepth(left));
  if (matchingRoots.length === 0) {
    return [];
  }

  const maxDepth = getProjectRootDepth(matchingRoots[0] ?? ".");
  return matchingRoots.filter((root) => getProjectRootDepth(root) === maxDepth);
}

function isPathWithinProjectRoot(path: string, root: string): boolean {
  if (root === ".") {
    return true;
  }

  return path === root || path.startsWith(`${root}/`);
}

function getProjectRootDepth(root: string): number {
  if (root === "." || root === "") {
    return 0;
  }

  return root.split("/").length;
}

function buildStructureFallbackScores(
  params: RetrievalRequest,
): Map<string, RetrievalScoreEntry> {
  const inboundCounts = new Map<string, number>();
  const outboundCounts = new Map<string, number>();

  for (const edge of params.summary.edges) {
    if (edge.kind !== "local") {
      continue;
    }

    outboundCounts.set(edge.from, (outboundCounts.get(edge.from) ?? 0) + 1);
    inboundCounts.set(edge.to, (inboundCounts.get(edge.to) ?? 0) + 1);
  }

  const scores = new Map<string, RetrievalScoreEntry>();
  for (const file of params.summary.files) {
    const normalizedPath = file.path.replace(/\\/g, "/");
    const baseName = basename(normalizedPath, file.extension).toLowerCase();
    if (baseName === "readme" || file.extension === ".md") {
      continue;
    }

    const reasons: string[] = [];
    let score = 0;
    const inboundCount = inboundCounts.get(normalizedPath) ?? 0;
    const outboundCount = outboundCounts.get(normalizedPath) ?? 0;

    if (STRUCTURE_FALLBACK_ENTRYPOINT_BASENAMES.has(baseName)) {
      score += 40;
      reasons.push("is a likely entrypoint filename");
    }

    if (isTopLevelSourceFile(normalizedPath)) {
      score += 10;
      reasons.push("is a top-level source file");
    }

    if (
      normalizedPath.includes("/entrypoint/") ||
      normalizedPath.includes("/entrypoints/")
    ) {
      score += 8;
      reasons.push("lives under an entrypoint directory");
    }

    if (STRUCTURE_FALLBACK_CORE_MODULE_BASENAMES.has(baseName)) {
      score += 24;
      reasons.push("is a likely core module filename");
    }

    if (normalizedPath.startsWith("src/")) {
      score += 3;
      reasons.push('lives under the primary "src" tree');
    }

    if (inboundCount > 0 || outboundCount > 0) {
      score += Math.min(inboundCount, 24) + Math.min(outboundCount, 12);
      reasons.push(
        `has local dependency centrality (in=${inboundCount}, out=${outboundCount})`,
      );
    }

    if (score <= 0) {
      continue;
    }

    scores.set(normalizedPath, {
      score,
      reasons,
    });
  }

  return scores;
}

function isTopLevelSourceFile(path: string): boolean {
  const directory = dirname(path).replace(/\\/g, "/");
  if (directory === "." || directory === "") {
    return true;
  }

  return directory.split("/").length <= 1;
}
