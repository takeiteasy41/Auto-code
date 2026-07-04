import type { ContextCompactionMode } from "./contextCompactionConfig.js";
import type { ContextPromptBudget } from "./contextBudget.js";
import { buildTaskContextPromptText } from "../repo/repositoryOverviewRendering.js";
import type {
  TaskContextPromptSnapshot,
  TaskContextSnapshot,
  TaskContextSnapshotData,
  TaskContextSurfaceSummary,
  TaskContextMemoryLayerSurfaceSummary,
  TaskContextSemanticInspectionNeighborhoodItem,
} from "./taskContextSnapshot.js";

const truncationSuffix = "... [truncated]";

export function buildTaskContextSurfaceSummary(params: {
  snapshot: TaskContextSnapshotData;
  promptSnapshot: TaskContextPromptSnapshot;
  compactionMode: ContextCompactionMode;
}): TaskContextSurfaceSummary {
  const originalPrompt = buildTaskContextPromptText({
    snapshot: params.snapshot,
  });
  const compactedPrompt = buildTaskContextPromptText({
    snapshot: params.promptSnapshot,
  });
  const memoryLayers = [
    buildMemoryLayerSurfaceSummary({
      label: "Project rules memory (AUTO_CODE.md)",
      original: params.snapshot.projectRulesMemory ?? params.snapshot.projectInstructions,
      compacted:
        params.promptSnapshot.projectRulesMemory ??
        params.promptSnapshot.projectInstructions,
    }),
    buildMemoryLayerSurfaceSummary({
      label: "User preferences memory (~/.auto-code/user-preferences.json)",
      original: params.snapshot.userPreferencesMemory,
      compacted: params.promptSnapshot.userPreferencesMemory,
    }),
    buildMemoryLayerSurfaceSummary({
      label: "Session memory (run-memory.json)",
      original: params.snapshot.sessionMemory,
      compacted: params.promptSnapshot.sessionMemory,
    }),
    buildMemoryLayerSurfaceSummary({
      label: "Repository knowledge memory",
      original: params.snapshot.repositoryKnowledgeMemory,
      compacted: params.promptSnapshot.repositoryKnowledgeMemory,
    }),
  ];
  const retrievalMatches = {
    original: params.snapshot.retrieval.matches.length,
    compacted: params.promptSnapshot.retrieval.matches.length,
    truncated:
      params.promptSnapshot.retrieval.matches.length <
      params.snapshot.retrieval.matches.length,
  };
  const semanticSecondHopMatches = {
    original: params.snapshot.retrieval.semanticSecondHopMatches?.length ?? 0,
    compacted:
      params.promptSnapshot.retrieval.semanticSecondHopMatches?.length ?? 0,
    truncated:
      (params.promptSnapshot.retrieval.semanticSecondHopMatches?.length ?? 0) <
      (params.snapshot.retrieval.semanticSecondHopMatches?.length ?? 0),
  };
  const topDirectories = {
    original: params.snapshot.summary.directories.length,
    compacted: params.promptSnapshot.summary.directories.length,
    truncated:
      params.promptSnapshot.summary.directories.length <
      params.snapshot.summary.directories.length,
  };
  const topExtensions = {
    original: params.snapshot.summary.topExtensions.length,
    compacted: params.promptSnapshot.summary.topExtensions.length,
    truncated:
      params.promptSnapshot.summary.topExtensions.length <
      params.snapshot.summary.topExtensions.length,
  };
  const externalDependencies = {
    original: params.snapshot.summary.externalDependencies.length,
    compacted: params.promptSnapshot.summary.externalDependencies.length,
    truncated:
      params.promptSnapshot.summary.externalDependencies.length <
      params.snapshot.summary.externalDependencies.length,
  };
  const semanticInspectionHints = buildSemanticInspectionHintSurfaceSummary(
    params.snapshot.semanticInspectionHints,
  );
  const semanticInspectionNeighborhood =
    buildSemanticInspectionNeighborhoodSurfaceSummary(
      params.snapshot.semanticInspectionNeighborhood,
      params.promptSnapshot.semanticInspectionNeighborhood,
    );

  return {
    compactionMode: params.compactionMode,
    retrievalQuery: params.snapshot.retrievalQuery,
    priorityPaths: params.snapshot.priorityPaths,
    referencedFileCount: params.snapshot.referencedFiles.length,
    semanticInspectionHints,
    semanticInspectionNeighborhood,
    promptSize: {
      originalChars: originalPrompt.length,
      compactedChars: compactedPrompt.length,
      originalLines: countTextLines(originalPrompt),
      compactedLines: countTextLines(compactedPrompt),
      truncated: compactedPrompt.length < originalPrompt.length,
    },
    truncatedSections: collectTruncatedSections({
      retrievalMatches,
      semanticSecondHopMatches,
      topDirectories,
      topExtensions,
      externalDependencies,
      memoryLayers,
    }),
    retrievalMatches,
    semanticSecondHopMatches,
    topDirectories,
    topExtensions,
    externalDependencies,
    memoryLayers,
  };
}

export function renderTaskContextSurfaceSummaryLines(
  summary: TaskContextSurfaceSummary,
): readonly string[] {
  const retrievalQuery = resolveSurfaceRetrievalQuery(summary);
  const lines = [
    `Compaction mode: ${summary.compactionMode}`,
    `Retrieval query mode: ${retrievalQuery.mode} | excluded sections: ${retrievalQuery.excludedSections.join(" | ") || "(none)"}`,
    `Priority paths: ${summary.priorityPaths.join(", ") || "(none)"}`,
    `Referenced file snapshots: ${summary.referencedFileCount}`,
    `Semantic inspection hints: ${summary.semanticInspectionHints.totalCount} | verifier patch context: ${summary.semanticInspectionHints.verifierPatchContextPresent ? "present" : "absent"}`,
    `Semantic inspection neighborhood: ${summary.semanticInspectionNeighborhood.promptVisibleCount}/${summary.semanticInspectionNeighborhood.originalCount} prompt-visible | definitions=${summary.semanticInspectionNeighborhood.definitionForSymbolCount}, references=${summary.semanticInspectionNeighborhood.referenceConsumerCount}, dependency neighbors=${summary.semanticInspectionNeighborhood.dependencyNeighborCount}, same-module=${summary.semanticInspectionNeighborhood.sameModuleConsumerCount}, nearby assertions=${summary.semanticInspectionNeighborhood.nearbyAssertionFileCount}, downstream=${summary.semanticInspectionNeighborhood.downstreamConsumerCount}, active repo context=${summary.semanticInspectionNeighborhood.activeRepositoryContextCount}${summary.semanticInspectionNeighborhood.truncated ? " | truncated" : ""}`,
    `Prompt size: ${summary.promptSize.compactedChars}/${summary.promptSize.originalChars} chars | ${summary.promptSize.compactedLines}/${summary.promptSize.originalLines} lines${summary.promptSize.truncated ? " | truncated" : ""}`,
    `Truncated sections: ${summary.truncatedSections.join(" | ") || "(none)"}`,
    `Retrieval matches kept: ${summary.retrievalMatches.compacted}/${summary.retrievalMatches.original}${summary.retrievalMatches.truncated ? " | truncated" : ""}`,
    `Semantic second-hop matches kept: ${summary.semanticSecondHopMatches.compacted}/${summary.semanticSecondHopMatches.original}${summary.semanticSecondHopMatches.truncated ? " | truncated" : ""}`,
    `Top directories kept: ${summary.topDirectories.compacted}/${summary.topDirectories.original}${summary.topDirectories.truncated ? " | truncated" : ""}`,
    `Top extensions kept: ${summary.topExtensions.compacted}/${summary.topExtensions.original}${summary.topExtensions.truncated ? " | truncated" : ""}`,
    `External dependencies kept: ${summary.externalDependencies.compacted}/${summary.externalDependencies.original}${summary.externalDependencies.truncated ? " | truncated" : ""}`,
  ];

  for (const layer of summary.memoryLayers) {
    lines.push(formatMemoryLayerSurfaceSummary(layer));
  }

  return lines;
}

export function renderTaskContextSurfaceSummaryText(params: {
  summary: TaskContextSurfaceSummary;
  heading?: string;
}): string {
  const lines = renderTaskContextSurfaceSummaryLines(params.summary);
  return [
    params.heading ?? "Task context surface:",
    ...lines.map((line) => `- ${line}`),
  ].join("\n");
}

export function renderTaskContextCompactionDebugText(params: {
  snapshot: TaskContextSnapshot;
  promptBudget: ContextPromptBudget;
  retrievalLimit: number;
  heading?: string;
}): string {
  const summary = params.snapshot.surfaceSummary;
  const retrievalQuery = resolveSurfaceRetrievalQuery(summary);
  const promptSnapshot = params.snapshot.promptSnapshot;
  const lines = [
    `Compaction mode: ${summary.compactionMode}`,
    `Retrieval query mode: ${retrievalQuery.mode} | excluded sections: ${retrievalQuery.excludedSections.join(" | ") || "(none)"}`,
    `Retrieval budget: ${params.retrievalLimit} files requested | ${params.promptBudget.retrievalMatchLimit} files kept | ${params.promptBudget.reasonLimit} reasons/match | ${params.promptBudget.neighborLimit} neighbors/match`,
    `Summary budget: ${params.promptBudget.directoryLimit} directories | ${params.promptBudget.extensionLimit} extensions | ${params.promptBudget.dependencyLimit} external dependencies`,
    `Memory budget: ${params.promptBudget.projectRulesLineLimit} project-rules lines | ${params.promptBudget.userPreferencesLineLimit} user-preferences lines | ${params.promptBudget.sessionMemoryLineLimit} session lines | ${params.promptBudget.repositoryKnowledgeLineLimit} repository-knowledge lines | ${params.promptBudget.memorySectionCharLimit} chars/section`,
    `Prompt truncation: ${summary.promptSize.compactedChars}/${summary.promptSize.originalChars} chars | ${summary.promptSize.compactedLines}/${summary.promptSize.originalLines} lines${summary.promptSize.truncated ? " | truncated" : ""}`,
    `Retrieval matches kept: ${summary.retrievalMatches.compacted}/${summary.retrievalMatches.original} | kept: ${formatRetrievalMatchPaths(promptSnapshot.retrieval.matches)}`,
    `Retrieval matches dropped: ${formatDroppedPreview({
      original: params.snapshot.retrieval.matches.map((match) => match.path),
      compacted: promptSnapshot.retrieval.matches.map((match) => match.path),
    })}`,
    `Semantic second-hop matches kept: ${summary.semanticSecondHopMatches.compacted}/${summary.semanticSecondHopMatches.original} | kept: ${formatRetrievalMatchPaths(promptSnapshot.retrieval.semanticSecondHopMatches ?? [])}`,
    `Semantic second-hop matches dropped: ${formatDroppedPreview({
      original: (params.snapshot.retrieval.semanticSecondHopMatches ?? []).map((match) => match.path),
      compacted: (promptSnapshot.retrieval.semanticSecondHopMatches ?? []).map((match) => match.path),
    })}`,
    `Semantic inspection hints: ${summary.semanticInspectionHints.totalCount} | entry paths=${summary.semanticInspectionHints.entryPathCount}, test oracle paths=${summary.semanticInspectionHints.testOraclePathCount}, oracle names=${summary.semanticInspectionHints.oracleNameCount}, symbols=${summary.semanticInspectionHints.symbolLikeNameCount}, constants=${summary.semanticInspectionHints.constantCount}, downstream=${summary.semanticInspectionHints.downstreamTargetCount}, verifier patch context=${summary.semanticInspectionHints.verifierPatchContextPresent ? "present" : "absent"}`,
    `Semantic inspection neighborhood: ${summary.semanticInspectionNeighborhood.promptVisibleCount}/${summary.semanticInspectionNeighborhood.originalCount} prompt-visible | retrieval-second-hop=${summary.semanticInspectionNeighborhood.retrievalSecondHopSourceCount}, impact=${summary.semanticInspectionNeighborhood.repositoryImpactReportSourceCount}, symbol-graph=${summary.semanticInspectionNeighborhood.repositorySymbolGraphSourceCount}, symbol-references=${summary.semanticInspectionNeighborhood.repositorySymbolReferencesSourceCount}, errors=${summary.semanticInspectionNeighborhood.repositoryContextErrorSourceCount} | kept: ${formatPreviewList(summary.semanticInspectionNeighborhood.items.map((item) => `${item.resolvedPath} (${item.reason}${item.source ? `; ${item.source}` : ""})`))}`,
    `Top directories kept: ${summary.topDirectories.compacted}/${summary.topDirectories.original} | kept: ${formatPreviewList(promptSnapshot.summary.directories)}`,
    `Top directories dropped: ${formatDroppedPreview({
      original: params.snapshot.summary.directories,
      compacted: promptSnapshot.summary.directories,
    })}`,
    `Top extensions kept: ${summary.topExtensions.compacted}/${summary.topExtensions.original} | kept: ${formatTopExtensionEntries(promptSnapshot.summary.topExtensions)}`,
    `Top extensions dropped: ${formatDroppedPreview({
      original: params.snapshot.summary.topExtensions.map(formatTopExtensionEntry),
      compacted: promptSnapshot.summary.topExtensions.map(formatTopExtensionEntry),
    })}`,
    `External dependencies kept: ${summary.externalDependencies.compacted}/${summary.externalDependencies.original} | kept: ${formatExternalDependencyEntries(promptSnapshot.summary.externalDependencies)}`,
    `External dependencies dropped: ${formatDroppedPreview({
      original: params.snapshot.summary.externalDependencies.map(formatExternalDependencyEntry),
      compacted: promptSnapshot.summary.externalDependencies.map(formatExternalDependencyEntry),
    })}`,
    ...summary.memoryLayers.map((layer) => `Memory layer: ${formatMemoryLayerSurfaceSummary(layer)}`),
  ];

  return [
    params.heading ?? "Task context compaction debug:",
    ...lines.map((line) => `- ${line}`),
  ].join("\n");
}

function buildSemanticInspectionHintSurfaceSummary(
  hints: TaskContextSurfaceSummary["semanticInspectionHints"]["hints"],
): TaskContextSurfaceSummary["semanticInspectionHints"] {
  const entryPathCount = hints.entryPaths.length;
  const testOraclePathCount = hints.testOraclePaths.length;
  const oracleNameCount = hints.oracleNames.length;
  const symbolLikeNameCount = hints.symbolLikeNames.length;
  const constantCount = hints.constants.length;
  const downstreamTargetCount = hints.downstreamTargets.length;
  return {
    totalCount:
      entryPathCount +
      testOraclePathCount +
      oracleNameCount +
      symbolLikeNameCount +
      constantCount +
      downstreamTargetCount +
      (hints.verifierPatchContextPresent ? 1 : 0),
    entryPathCount,
    testOraclePathCount,
    oracleNameCount,
    symbolLikeNameCount,
    constantCount,
    downstreamTargetCount,
    verifierPatchContextPresent: hints.verifierPatchContextPresent,
    hints,
  };
}

function buildSemanticInspectionNeighborhoodSurfaceSummary(
  originalNeighborhood: readonly TaskContextSemanticInspectionNeighborhoodItem[],
  promptVisibleNeighborhood: readonly TaskContextSemanticInspectionNeighborhoodItem[],
): TaskContextSurfaceSummary["semanticInspectionNeighborhood"] {
  const neighborhood = promptVisibleNeighborhood;
  return {
    totalCount: neighborhood.length,
    originalCount: originalNeighborhood.length,
    promptVisibleCount: neighborhood.length,
    truncated: neighborhood.length < originalNeighborhood.length,
    definitionForSymbolCount: countNeighborhoodReason(
      neighborhood,
      "definition for symbol",
    ),
    referenceConsumerCount: countNeighborhoodReason(
      neighborhood,
      "reference consumer",
    ),
    dependencyNeighborCount: countNeighborhoodReason(
      neighborhood,
      "dependency neighbor",
    ),
    sameModuleConsumerCount: countNeighborhoodReason(
      neighborhood,
      "same-module consumer",
    ),
    nearbyAssertionFileCount: countNeighborhoodReason(
      neighborhood,
      "nearby assertion file",
    ),
    downstreamConsumerCount: countNeighborhoodReason(
      neighborhood,
      "downstream consumer",
    ),
    retrievalSecondHopSourceCount: countNeighborhoodSource(
      neighborhood,
      "retrieval_second_hop",
    ),
    repositoryImpactReportSourceCount: countNeighborhoodSource(
      neighborhood,
      "repository_impact_report",
    ),
    repositorySymbolGraphSourceCount: countNeighborhoodSource(
      neighborhood,
      "repository_symbol_graph",
    ),
    repositorySymbolReferencesSourceCount: countNeighborhoodSource(
      neighborhood,
      "repository_symbol_references",
    ),
    repositoryContextErrorSourceCount: countNeighborhoodSource(
      neighborhood,
      "repository_context_error",
    ),
    activeRepositoryContextCount: neighborhood.filter(
      (item) =>
        item.source === "repository_impact_report" ||
        item.source === "repository_symbol_graph" ||
        item.source === "repository_symbol_references",
    ).length,
    items: neighborhood,
  };
}

function countNeighborhoodReason(
  neighborhood: readonly TaskContextSemanticInspectionNeighborhoodItem[],
  reason: TaskContextSemanticInspectionNeighborhoodItem["reason"],
): number {
  return neighborhood.filter((item) => item.reason === reason).length;
}

function countNeighborhoodSource(
  neighborhood: readonly TaskContextSemanticInspectionNeighborhoodItem[],
  source: NonNullable<TaskContextSemanticInspectionNeighborhoodItem["source"]>,
): number {
  return neighborhood.filter((item) => item.source === source).length;
}

function buildMemoryLayerSurfaceSummary(params: {
  label: string;
  original: string | null | undefined;
  compacted: string | null | undefined;
}): TaskContextMemoryLayerSurfaceSummary {
  const originalLineCount = countTextLines(params.original);
  const compactedLineCount = countTextLines(params.compacted);
  const preview = extractPreview(params.compacted);

  return {
    label: params.label,
    present: originalLineCount > 0,
    originalLineCount,
    compactedLineCount,
    truncated:
      compactedLineCount < originalLineCount ||
      !!params.compacted?.includes(truncationSuffix),
    preview,
  };
}

function resolveSurfaceRetrievalQuery(
  summary: TaskContextSurfaceSummary,
): NonNullable<TaskContextSurfaceSummary["retrievalQuery"]> {
  return summary.retrievalQuery ?? {
    query: "",
    mode: "full_task_fallback",
    excludedSections: [],
  };
}

function formatMemoryLayerSurfaceSummary(
  layer: TaskContextMemoryLayerSurfaceSummary,
): string {
  if (!layer.present) {
    return `${layer.label}: absent`;
  }

  const suffixParts = [
    layer.truncated ? "truncated" : null,
    layer.preview ? `preview: ${layer.preview}` : null,
  ].filter((value): value is string => !!value);
  const suffix =
    suffixParts.length > 0
      ? ` | ${suffixParts.join(" | ")}`
      : "";

  return `${layer.label}: ${layer.compactedLineCount}/${layer.originalLineCount} lines${suffix}`;
}

function countTextLines(value: string | null | undefined): number {
  if (!value) {
    return 0;
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return 0;
  }

  return trimmed.split(/\r?\n/).length;
}

function extractPreview(value: string | null | undefined): string | null {
  if (!value) {
    return null;
  }

  const preview = value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0 && line !== truncationSuffix);

  if (!preview) {
    return null;
  }

  return preview.length > 120 ? `${preview.slice(0, 120)}...` : preview;
}

function formatRetrievalMatchPaths(
  matches: TaskContextPromptSnapshot["retrieval"]["matches"],
): string {
  return formatPreviewList(matches.map((match) => match.path));
}

function formatTopExtensionEntries(
  entries: TaskContextPromptSnapshot["summary"]["topExtensions"],
): string {
  return formatPreviewList(entries.map(formatTopExtensionEntry));
}

function formatTopExtensionEntry(entry: {
  extension: string;
  count: number;
}): string {
  return `${entry.extension || "(none)"}:${entry.count}`;
}

function formatExternalDependencyEntries(
  entries: TaskContextPromptSnapshot["summary"]["externalDependencies"],
): string {
  return formatPreviewList(entries.map(formatExternalDependencyEntry));
}

function formatExternalDependencyEntry(entry: {
  name: string;
  count: number;
}): string {
  return `${entry.name}:${entry.count}`;
}

function formatDroppedPreview(params: {
  original: readonly string[];
  compacted: readonly string[];
}): string {
  const compactedValues = new Set(params.compacted);
  const dropped = params.original.filter((entry) => !compactedValues.has(entry));
  return formatPreviewList(dropped);
}

function formatPreviewList(
  values: readonly string[],
  maxEntries = 3,
): string {
  if (values.length === 0) {
    return "(none)";
  }

  const preview = values.slice(0, maxEntries).join(" | ");
  if (values.length <= maxEntries) {
    return preview;
  }

  return `${preview} | ... (+${values.length - maxEntries} more)`;
}

function collectTruncatedSections(params: {
  retrievalMatches: TaskContextSurfaceSummary["retrievalMatches"];
  semanticSecondHopMatches: TaskContextSurfaceSummary["semanticSecondHopMatches"];
  topDirectories: TaskContextSurfaceSummary["topDirectories"];
  topExtensions: TaskContextSurfaceSummary["topExtensions"];
  externalDependencies: TaskContextSurfaceSummary["externalDependencies"];
  memoryLayers: readonly TaskContextMemoryLayerSurfaceSummary[];
}): readonly string[] {
  const sections: string[] = [];

  if (params.retrievalMatches.truncated) {
    sections.push("retrieval matches");
  }

  if (params.semanticSecondHopMatches.truncated) {
    sections.push("semantic second-hop matches");
  }

  if (params.topDirectories.truncated) {
    sections.push("top directories");
  }

  if (params.topExtensions.truncated) {
    sections.push("top extensions");
  }

  if (params.externalDependencies.truncated) {
    sections.push("external dependencies");
  }

  for (const layer of params.memoryLayers) {
    if (layer.truncated) {
      sections.push(layer.label);
    }
  }

  return sections;
}
