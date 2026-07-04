import type { RepoSummary } from "./types.js";
import type {
  RepositoryDependencyPath,
  RepositoryDependencyNeighborhood,
  RepositoryImpactReport,
  RepositoryProjectSignalsResult,
} from "./repositoryContextTypes.js";
import type {
  TaskContextReferencedFile,
  TaskContextSemanticInspectionHints,
  TaskContextSemanticInspectionNeighborhoodItem,
} from "../context/taskContextSnapshot.js";
import { formatRepositoryDependencyNeighborhoodSummary } from "./repositoryDependencyNeighborhood.js";
import { formatRepositoryDependencyPathSummary } from "./repositoryDependencyPath.js";
import { formatRepositoryImpactSummary } from "./repositoryImpactReport.js";
import {
  formatRepositoryProjectOwnership,
  formatRepositoryProjectSignals,
} from "./repositoryProjectRendering.js";
import type { RetrievalResult } from "../retrieval/types.js";
import type { RunMemory } from "../runtime/runMemoryStore.js";

export type RepositoryFocusSummarySnapshot = {
  focusProjects: RepositoryProjectSignalsResult | null;
  focusNeighborhood: RepositoryDependencyNeighborhood | null;
  focusDependencyPath: RepositoryDependencyPath | null;
  focusImpact: RepositoryImpactReport | null;
};

export type RepositoryContextTextSnapshot = {
  summary: RepoSummary;
  retrieval?: RetrievalResult | null;
  referencedFiles?: readonly TaskContextReferencedFile[];
  priorityPaths?: readonly string[];
  semanticInspectionHints?: TaskContextSemanticInspectionHints;
  semanticInspectionNeighborhood?: readonly TaskContextSemanticInspectionNeighborhoodItem[];
  projectInstructions?: string | null;
  runMemory?: RunMemory | null;
  projectRulesMemory?: string | null;
  repositoryKnowledgeMemory?: string | null;
  sessionMemory?: string | null;
  userPreferencesMemory?: string | null;
} & RepositoryFocusSummarySnapshot;

export function buildRepositorySummaryLines(
  summary: RepoSummary,
  options: {
    linePrefix?: string;
    includeWorkspaceRoot?: boolean;
    includeScannedAt?: boolean;
    codeFilesLabel?: string;
    externalDependenciesLabel?: string;
    emptyExternalDependenciesLabel?: string;
  } = {},
): string[] {
  const linePrefix = options.linePrefix ?? "";
  const lines: string[] = [];

  if (options.includeWorkspaceRoot ?? false) {
    lines.push(`${linePrefix}Workspace: ${summary.workspaceRoot}`);
  }

  if (options.includeScannedAt ?? false) {
    lines.push(`${linePrefix}Scanned at: ${summary.scannedAt}`);
  }

  lines.push(`${linePrefix}Total files: ${summary.totalFiles}`);
  lines.push(
    `${linePrefix}${options.codeFilesLabel ?? "Code files"}: ${summary.codeFiles}`,
  );
  lines.push(
    `${linePrefix}Top directories: ${summary.directories.join(", ") || "(none)"}`,
  );
  lines.push(
    `${linePrefix}Project signals: ${formatRepositoryProjectSignals(summary.projects)}`,
  );
  lines.push(
    `${linePrefix}Top extensions: ${summary.topExtensions.map((item) => `${item.extension || "(none)"}:${item.count}`).join(", ") || "(none)"}`,
  );
  lines.push(
    `${linePrefix}${options.externalDependenciesLabel ?? "External dependencies"}: ${summary.externalDependencies.map((dep) => `${dep.name}:${dep.count}`).join(", ") || (options.emptyExternalDependenciesLabel ?? "(none)")}`,
  );

  return lines;
}

export function buildRepositorySummarySectionText(params: {
  summary: RepoSummary;
  focus: RepositoryFocusSummarySnapshot;
  sectionHeading?: string;
  linePrefix?: string;
  includeWorkspaceRoot?: boolean;
  includeScannedAt?: boolean;
  codeFilesLabel?: string;
  externalDependenciesLabel?: string;
  emptyExternalDependenciesLabel?: string;
}): string {
  const summaryLines = buildRepositorySummaryLines(params.summary, {
    linePrefix: params.linePrefix,
    includeWorkspaceRoot: params.includeWorkspaceRoot,
    includeScannedAt: params.includeScannedAt,
    codeFilesLabel: params.codeFilesLabel,
    externalDependenciesLabel: params.externalDependenciesLabel,
    emptyExternalDependenciesLabel: params.emptyExternalDependenciesLabel,
  });
  const focusSummaryLines = buildRepositoryFocusSummaryLines(params.focus, {
    linePrefix: params.linePrefix,
  });
  const focusInsertionIndex =
    (params.includeWorkspaceRoot ? 1 : 0) +
    (params.includeScannedAt ? 1 : 0) +
    4;

  const lines = [
    ...summaryLines.slice(0, focusInsertionIndex),
    ...focusSummaryLines,
    ...summaryLines.slice(focusInsertionIndex),
  ];

  if (!params.sectionHeading) {
    return lines.join("\n");
  }

  return [params.sectionHeading, ...lines].join("\n");
}

export function buildRepositoryFocusSummaryLines(
  snapshot: RepositoryFocusSummarySnapshot,
  options: {
    linePrefix?: string;
  } = {},
): string[] {
  const linePrefix = options.linePrefix ?? "";
  const ownership = formatRepositoryProjectOwnership(snapshot.focusProjects);
  const lines = ownership
    ? [`${linePrefix}Focus path projects: ${ownership}`]
    : [];

  if (snapshot.focusNeighborhood) {
    lines.push(
      `${linePrefix}Focus path neighbors: ${formatRepositoryDependencyNeighborhoodSummary(
        snapshot.focusNeighborhood,
      )}`,
    );
  }

  if (snapshot.focusDependencyPath) {
    lines.push(
      `${linePrefix}Focus path top match path: ${formatRepositoryDependencyPathSummary(
        snapshot.focusDependencyPath,
      )}`,
    );
  }

  if (snapshot.focusImpact) {
    lines.push(
      `${linePrefix}Focus path impact: ${formatRepositoryImpactSummary(
        snapshot.focusImpact,
      )}`,
    );
  }

  return lines;
}

export function buildRepositoryRetrievalLines(params: {
  retrieval: RetrievalResult;
  heading?: string;
  emptyLine?: string;
}): string[] {
  const heading =
    params.heading ?? `Relevant files for "${params.retrieval.query}":`;
  const emptyLine = params.emptyLine ?? "- No relevant files found.";

  const matches =
    params.retrieval.matches.length > 0
      ? params.retrieval.matches.map((match) => {
          const neighbors =
            match.neighbors.length > 0
              ? ` | neighbors: ${match.neighbors.join(", ")}`
              : "";
          return `- ${match.path} | score=${match.score} | ${match.reasons.join("; ")}${neighbors}`;
        })
      : [emptyLine];

  return [heading, ...matches];
}

export function buildRepositoryRetrievalSectionText(params: {
  retrieval: RetrievalResult;
  heading?: string;
  emptyLine?: string;
  headingBodySeparator?: string;
}): string {
  const [heading, ...lines] = buildRepositoryRetrievalLines({
    retrieval: params.retrieval,
    heading: params.heading,
    emptyLine: params.emptyLine,
  });

  return [heading, lines.join("\n")].join(
    params.headingBodySeparator ?? "\n",
  );
}

export function buildRepositoryContextText(params: {
  summary: RepoSummary;
  focus: RepositoryFocusSummarySnapshot;
  retrieval?: RetrievalResult | null;
  referencedFiles?: readonly TaskContextReferencedFile[];
  priorityPaths?: readonly string[];
  semanticInspectionHints?: TaskContextSemanticInspectionHints;
  semanticInspectionNeighborhood?: readonly TaskContextSemanticInspectionNeighborhoodItem[];
  summarySectionHeading?: string;
  linePrefix?: string;
  includeWorkspaceRoot?: boolean;
  includeScannedAt?: boolean;
  codeFilesLabel?: string;
  externalDependenciesLabel?: string;
  emptyExternalDependenciesLabel?: string;
  retrievalHeading?: string;
  retrievalEmptyLine?: string;
  retrievalHeadingBodySeparator?: string;
  sectionSeparator?: string;
}): string {
  const sections = [
    buildRepositorySummarySectionText({
      summary: params.summary,
      focus: params.focus,
      sectionHeading: params.summarySectionHeading,
      linePrefix: params.linePrefix,
      includeWorkspaceRoot: params.includeWorkspaceRoot,
      includeScannedAt: params.includeScannedAt,
      codeFilesLabel: params.codeFilesLabel,
      externalDependenciesLabel: params.externalDependenciesLabel,
      emptyExternalDependenciesLabel: params.emptyExternalDependenciesLabel,
    }),
  ];

  if (params.priorityPaths && params.priorityPaths.length > 0) {
    sections.push(
      buildPriorityPathSectionText({
        priorityPaths: params.priorityPaths,
      }),
    );
  }

  if (params.referencedFiles && params.referencedFiles.length > 0) {
    sections.push(
      buildReferencedFileSectionText({
        referencedFiles: params.referencedFiles,
      }),
    );
  }

  if (
    params.semanticInspectionHints &&
    hasSemanticInspectionHints(params.semanticInspectionHints)
  ) {
    sections.push(
      buildSemanticInspectionHintSectionText({
        hints: params.semanticInspectionHints,
      }),
    );
  }

  if (
    params.semanticInspectionNeighborhood &&
    params.semanticInspectionNeighborhood.length > 0
  ) {
    sections.push(
      buildSemanticInspectionNeighborhoodSectionText({
        neighborhood: params.semanticInspectionNeighborhood,
      }),
    );
  }

  if (
    params.retrieval?.semanticSecondHopMatches &&
    params.retrieval.semanticSecondHopMatches.length > 0
  ) {
    sections.push(
      buildRepositoryRetrievalSectionText({
        retrieval: {
          query: params.retrieval.query,
          matches: params.retrieval.semanticSecondHopMatches,
        },
        heading: "Semantic second-hop retrieval candidates:",
        emptyLine: "- No semantic second-hop retrieval candidates found yet.",
        headingBodySeparator: "\n\n",
      }),
    );
  }

  if (params.retrieval) {
    sections.push(
      buildRepositoryRetrievalSectionText({
        retrieval: params.retrieval,
        heading: params.retrievalHeading,
        emptyLine: params.retrievalEmptyLine,
        headingBodySeparator: params.retrievalHeadingBodySeparator,
      }),
    );
  }

  return sections.join(params.sectionSeparator ?? "\n\n");
}

export function buildRepositoryOverviewContextText(params: {
  snapshot: RepositoryContextTextSnapshot;
  retrievalHeading?: string;
}): string {
  return buildRepositoryContextText({
    summary: params.snapshot.summary,
    focus: {
      focusProjects: params.snapshot.focusProjects,
      focusNeighborhood: params.snapshot.focusNeighborhood,
      focusDependencyPath: params.snapshot.focusDependencyPath,
      focusImpact: params.snapshot.focusImpact,
    },
    retrieval: params.snapshot.retrieval,
    referencedFiles: params.snapshot.referencedFiles,
    priorityPaths: params.snapshot.priorityPaths,
    semanticInspectionHints: params.snapshot.semanticInspectionHints,
    semanticInspectionNeighborhood:
      params.snapshot.semanticInspectionNeighborhood,
    includeWorkspaceRoot: true,
    includeScannedAt: true,
    retrievalHeading: params.retrievalHeading,
  });
}

export function buildTaskContextPromptText(params: {
  snapshot: RepositoryContextTextSnapshot;
}): string {
  const sections: string[] = [];

  if (params.snapshot.projectRulesMemory ?? params.snapshot.projectInstructions) {
    sections.push(
      buildMemorySectionText({
        heading: "Project rules memory (AUTO_CODE.md)",
        content:
          params.snapshot.projectRulesMemory ??
          params.snapshot.projectInstructions ??
          "",
      }),
    );
  }

  if (params.snapshot.userPreferencesMemory) {
    sections.push(
      buildMemorySectionText({
        heading: "User preferences memory (~/.auto-code/user-preferences.json)",
        content: params.snapshot.userPreferencesMemory,
      }),
    );
  }

  if (params.snapshot.sessionMemory) {
    sections.push(
      buildMemorySectionText({
        heading: "Session memory (run-memory.json)",
        content: params.snapshot.sessionMemory,
      }),
    );
  } else if (params.snapshot.runMemory) {
    sections.push(
      buildMemorySectionText({
        heading: "Session memory (run-memory.json)",
        content: buildSessionMemoryFallbackText(params.snapshot.runMemory),
      }),
    );
  }

  if (params.snapshot.repositoryKnowledgeMemory) {
    sections.push(
      buildMemorySectionText({
        heading: "Repository knowledge memory",
        content: params.snapshot.repositoryKnowledgeMemory,
      }),
    );
  }

  sections.push(buildRepositoryContextText({
    summary: params.snapshot.summary,
    focus: {
      focusProjects: params.snapshot.focusProjects,
      focusNeighborhood: params.snapshot.focusNeighborhood,
      focusDependencyPath: params.snapshot.focusDependencyPath,
      focusImpact: params.snapshot.focusImpact,
    },
    retrieval: params.snapshot.retrieval,
    referencedFiles: params.snapshot.referencedFiles,
    priorityPaths: params.snapshot.priorityPaths,
    semanticInspectionHints: params.snapshot.semanticInspectionHints,
    semanticInspectionNeighborhood:
      params.snapshot.semanticInspectionNeighborhood,
    summarySectionHeading: "Workspace summary",
    linePrefix: "- ",
    codeFilesLabel: "Code-like files",
    externalDependenciesLabel: "Top external dependencies",
    emptyExternalDependenciesLabel: "(none detected)",
    retrievalHeading: "Relevant files for the current task:",
    retrievalEmptyLine: "- No relevant files found yet.",
    retrievalHeadingBodySeparator: "\n\n",
  }));

  return sections.join("\n\n");
}

function buildReferencedFileSectionText(params: {
  referencedFiles: readonly TaskContextReferencedFile[];
}): string {
  const sections = params.referencedFiles.map((file) =>
    [
      `Referenced file: ${file.path}`,
      "```text",
      file.content,
      "```",
    ].join("\n"),
  );

  return [
    "High-confidence task file snapshots (explicit paths, traceback paths, or test hints):",
    ...sections,
  ].join("\n\n");
}

function buildPriorityPathSectionText(params: {
  priorityPaths: readonly string[];
}): string {
  return [
    "High-confidence entry files / priority paths:",
    ...dedupeStrings(params.priorityPaths).map((path) => `- ${path}`),
  ].join("\n");
}

function buildSemanticInspectionHintSectionText(params: {
  hints: TaskContextSemanticInspectionHints;
}): string {
  const lines = ["Semantic inspection hints:"];
  appendHintList(lines, "Entry paths", params.hints.entryPaths);
  appendHintList(lines, "Test oracle paths", params.hints.testOraclePaths);
  appendHintList(lines, "Assertion/test names", params.hints.oracleNames);
  appendHintList(lines, "Symbol-like names", params.hints.symbolLikeNames);
  appendHintList(lines, "Constants / expected values", params.hints.constants);
  appendHintList(lines, "Required downstream checks", params.hints.downstreamTargets);
  if (params.hints.verifierPatchContextPresent) {
    lines.push("- Verifier-added test patch context is present in the task.");
  }
  return lines.join("\n");
}

function buildSemanticInspectionNeighborhoodSectionText(params: {
  neighborhood: readonly TaskContextSemanticInspectionNeighborhoodItem[];
}): string {
  return [
    "Semantic inspection neighborhood (inspect before editing or explicitly rule out):",
    ...params.neighborhood.map((item) =>
      [
        `- ${item.resolvedPath}`,
        `reason=${item.reason}`,
        `source=${item.sourceHint}`,
        item.source ? `origin=${item.source}` : null,
        item.detail ? `detail=${item.detail}` : null,
      ]
        .filter(Boolean)
        .join(" | ")
    ),
  ].join("\n");
}

function appendHintList(
  lines: string[],
  label: string,
  values: readonly string[],
): void {
  if (values.length === 0) {
    return;
  }
  lines.push(`- ${label}: ${values.join(", ")}`);
}

function hasSemanticInspectionHints(
  hints: TaskContextSemanticInspectionHints,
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

function dedupeStrings(values: readonly string[]): readonly string[] {
  return [...new Set(values.filter((value) => value.trim().length > 0))];
}

function buildMemorySectionText(params: {
  heading: string;
  content: string;
}): string {
  return [params.heading, params.content].join("\n\n");
}

function buildSessionMemoryFallbackText(runMemory: RunMemory): string {
  const lines = [
    `Saved at: ${runMemory.savedAt}`,
    runMemory.lastSucceededTask
      ? `Last succeeded task: ${runMemory.lastSucceededTask.task}`
      : "Last succeeded task: (none)",
    runMemory.lastFailure
      ? `Last failure: ${runMemory.lastFailure.status} | ${runMemory.lastFailure.task}`
      : "Last failure: (none)",
    `Recent modified files: ${runMemory.recentModifiedFiles.join(", ") || "(none)"}`,
    `Recent verification commands: ${runMemory.recentVerificationCommands.join(" | ") || "(none)"}`,
  ];

  return lines.join("\n");
}
