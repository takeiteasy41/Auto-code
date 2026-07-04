import { formatRepositoryProjectSignals } from "./repositoryProjectRendering.js";
import type { RetrievalResult } from "../retrieval/types.js";
import type { RunMemory } from "../runtime/runMemoryStore.js";
import { extractWorkspacePathCandidatesFromText } from "../runtime/taskRunOutput.js";
import type { RepositoryContextMemorySource } from "./repositoryKnowledgeTypes.js";
import type {
  DependencyEdge,
  ExtensionSummary,
  ExternalDependencyReferenceEntry,
  RepoSummary,
  RepositoryProjectFamily,
  RepositoryProjectModel,
  RepositorySymbolReferenceEdgeEntry,
} from "./types.js";

export function buildRepositoryKnowledgeMemoryArtifact(params: {
  summary: RepoSummary;
  snapshotSavedAt?: string;
  disableDependencySymbolContext?: boolean;
}): string {
  const { summary } = params;
  const lines = [
    `Knowledge snapshot: ${params.snapshotSavedAt ?? summary.scannedAt}`,
    `Repository scan: ${summary.scannedAt}`,
    `Projects: ${formatRepositoryProjectSignals(summary.projects)}`,
    `Repository scale: total files=${summary.totalFiles}, code-like files=${summary.codeFiles}`,
    `Top directories: ${summary.directories.join(", ") || "(none)"}`,
    `Top file extensions: ${formatTopExtensions(summary.topExtensions)}`,
    `Top external dependencies: ${summary.externalDependencies.map((dep) => `${dep.name}:${dep.count}`).join(", ") || "(none)"}`,
  ];
  lines.push(
    params.disableDependencySymbolContext
      ? "Semantic knowledge: omitted because dependency/symbol context is disabled for this run."
      : `Semantic knowledge: symbol definitions=${summary.symbolDefinitions.length}, reference edges=${summary.symbolReferenceEdges.length}, semantic documents=${summary.semanticDocuments.length}`,
  );

  return lines.join("\n");
}

export function buildAutoCuratedRepositoryKnowledgeMemoryArtifact(params: {
  summary: RepoSummary;
  snapshotSavedAt?: string;
}): string {
  const { summary } = params;
  const lines = [
    `Auto-curated repository memory: ${params.snapshotSavedAt ?? summary.scannedAt}`,
    `Repository scan: ${summary.scannedAt}`,
    `Projects: ${formatRepositoryProjectSignals(summary.projects)}`,
    `Repository scale: total files=${summary.totalFiles}, code-like files=${summary.codeFiles}`,
    `Primary roots: ${formatPrimaryRoots(summary.projects)}`,
    `Hot local files: ${formatHotLocalFiles(summary.edges)}`,
    `Dependency reference hotspots: ${formatDependencyReferenceHotspots(summary.externalDependencyReferences)}`,
    `High-signal symbols: ${formatHotSymbols(summary.symbolReferenceEdges)}`,
    `Top directories: ${summary.directories.join(", ") || "(none)"}`,
    `Top file extensions: ${formatTopExtensions(summary.topExtensions)}`,
  ];

  return lines.join("\n");
}

export function buildTaskAwareRepositoryKnowledgeMemoryOverlay(params: {
  summary: RepoSummary;
  task: string;
  retrieval: RetrievalResult;
  priorityPaths?: readonly string[];
  runMemory?: RunMemory | null;
  contextMemorySource?: RepositoryContextMemorySource;
  disableDependencySymbolContext?: boolean;
}): string | null {
  if (params.disableDependencySymbolContext) {
    return null;
  }

  if (params.contextMemorySource === "curated-file") {
    return null;
  }

  const taskAwareHotspots = collectTaskAwareHotspots(params);
  const lines = taskAwareHotspots.length > 0
    ? [`Task-aware hotspots: ${formatTaskAwareHotspots(taskAwareHotspots)}`]
    : [];
  const learnedPrecedentsLine = buildLearnedRepositoryPrecedentsLine({
    taskAwareHotspotPaths: taskAwareHotspots.map((entry) => entry.path),
    runMemory: params.runMemory,
  });
  if (learnedPrecedentsLine) {
    lines.push(learnedPrecedentsLine);
  }
  const workflowCueLine = buildFeedbackAwareWorkflowCueLine({
    taskAwareHotspotPaths: taskAwareHotspots.map((entry) => entry.path),
    runMemory: params.runMemory,
  });
  if (workflowCueLine) {
    lines.push(workflowCueLine);
  }

  return lines.length > 0 ? lines.join("\n") : null;
}

type TaskAwareHotspotReason =
  | "task path"
  | "retrieval top match"
  | "retrieval match"
  | "learned precedent"
  | "recent successful edit"
  | "recently modified"
  | "recent blocked task";

type TaskAwareHotspot = {
  path: string;
  reasons: readonly TaskAwareHotspotReason[];
  score: number;
};

function collectTaskAwareHotspots(params: {
  summary: RepoSummary;
  retrieval: RetrievalResult;
  priorityPaths?: readonly string[];
  runMemory?: RunMemory | null;
}): readonly TaskAwareHotspot[] {
  const workspacePaths = new Set(params.summary.files.map((file) => file.path));
  const hotspots = new Map<string, {
    score: number;
    reasons: TaskAwareHotspotReason[];
  }>();
  const recentSuccessfulEdits = new Set(
    params.runMemory?.lastSucceededTask?.changedFiles ?? [],
  );
  const recentlyModifiedPaths = new Set(
    params.runMemory?.recentModifiedFiles ?? [],
  );
  const learnedPrecedentPaths = new Set(
    collectLearnedRepositoryPrecedents(params.runMemory)
      .map((entry) => entry.path),
  );
  const recentBlockedTaskPaths = new Set(
    extractWorkspacePathCandidatesFromText(
      params.runMemory?.lastFailure?.task ?? "",
    ),
  );

  for (const candidatePath of params.priorityPaths ?? []) {
    const normalizedPath = candidatePath.replace(/\\/g, "/");
    if (!workspacePaths.has(normalizedPath)) {
      continue;
    }

    addTaskAwareHotspotReason(hotspots, normalizedPath, "task path", 8);
  }

  params.retrieval.matches
    .slice(0, 4)
    .forEach((match, index) => {
      if (!workspacePaths.has(match.path)) {
        return;
      }

      addTaskAwareHotspotReason(
        hotspots,
        match.path,
        index === 0 ? "retrieval top match" : "retrieval match",
        7 - index,
      );
    });

  for (const [path, aggregate] of hotspots.entries()) {
    if (recentSuccessfulEdits.has(path)) {
      addTaskAwareHotspotReason(hotspots, path, "recent successful edit", 3);
    }
    if (recentlyModifiedPaths.has(path)) {
      addTaskAwareHotspotReason(hotspots, path, "recently modified", 2);
    }
    if (learnedPrecedentPaths.has(path)) {
      addTaskAwareHotspotReason(hotspots, path, "learned precedent", 2);
    }
    if (recentBlockedTaskPaths.has(path)) {
      addTaskAwareHotspotReason(hotspots, path, "recent blocked task", 1);
    }

    aggregate.score = aggregate.reasons.length === 0 ? 0 : aggregate.score;
  }

  return [...hotspots.entries()]
    .map(([path, aggregate]) => ({
      path,
      reasons: aggregate.reasons,
      score: aggregate.score,
    }))
    .sort((left, right) =>
      right.score - left.score ||
      right.reasons.length - left.reasons.length ||
      left.path.localeCompare(right.path)
    )
    .slice(0, 5);
}

function addTaskAwareHotspotReason(
  hotspots: Map<string, {
    score: number;
    reasons: TaskAwareHotspotReason[];
  }>,
  path: string,
  reason: TaskAwareHotspotReason,
  score: number,
): void {
  const existing = hotspots.get(path);
  if (!existing) {
    hotspots.set(path, {
      score,
      reasons: [reason],
    });
    return;
  }

  if (existing.reasons.includes(reason)) {
    return;
  }

  existing.reasons.push(reason);
  existing.score += score;
}

function formatTaskAwareHotspots(
  hotspots: readonly TaskAwareHotspot[],
): string {
  return hotspots
    .map((entry) => `${entry.path} [${entry.reasons.join("; ")}]`)
    .join(" | ");
}

function buildFeedbackAwareWorkflowCueLine(params: {
  taskAwareHotspotPaths: readonly string[];
  runMemory?: RunMemory | null;
}): string | null {
  if (!params.runMemory || params.taskAwareHotspotPaths.length === 0) {
    return null;
  }

  const hotspotPaths = new Set(params.taskAwareHotspotPaths);
  const learnedPrecedentPaths = collectLearnedRepositoryPrecedents(
    params.runMemory,
  )
    .filter((entry) => hotspotPaths.has(entry.path))
    .map((entry) => entry.path);
  const overlappingSuccessPaths = (params.runMemory.lastSucceededTask?.changedFiles ?? [])
    .filter((path) => hotspotPaths.has(path));
  const overlappingRecentPaths = params.runMemory.recentModifiedFiles
    .filter((path) => hotspotPaths.has(path));
  const overlappingBlockedPaths = extractWorkspacePathCandidatesFromText(
    params.runMemory.lastFailure?.task ?? "",
  ).filter((path) => hotspotPaths.has(path));
  const parts: string[] = [];

  if (overlappingSuccessPaths.length > 0) {
    parts.push(`recent success: ${overlappingSuccessPaths.join(", ")}`);
  } else if (overlappingRecentPaths.length > 0) {
    parts.push(`recent edits: ${overlappingRecentPaths.join(", ")}`);
  }

  if (overlappingBlockedPaths.length > 0) {
    parts.push(`recent blocked overlap: ${overlappingBlockedPaths.join(", ")}`);
  }

  if (
    params.runMemory.recentVerificationCommands.length > 0 &&
    parts.length > 0
  ) {
    parts.push(
      `verification reuse: ${params.runMemory.recentVerificationCommands.slice(0, 3).join(" | ")}`,
    );
  }
  if (learnedPrecedentPaths.length > 0) {
    parts.push(`learned precedents: ${learnedPrecedentPaths.join(", ")}`);
  }

  return parts.length > 0
    ? `Feedback-aware workflow cues: ${parts.join(" | ")}`
    : null;
}

function buildLearnedRepositoryPrecedentsLine(params: {
  taskAwareHotspotPaths: readonly string[];
  runMemory?: RunMemory | null;
}): string | null {
  const precedents = collectLearnedRepositoryPrecedents(params.runMemory)
    .filter((entry) => params.taskAwareHotspotPaths.includes(entry.path))
    .slice(0, 4);
  if (precedents.length === 0) {
    return null;
  }

  return `Learned repository precedents: ${precedents.map(formatLearnedRepositoryPrecedent).join(" | ")}`;
}

type LearnedRepositoryPrecedent = {
  path: string;
  taskCount: number;
  editCount: number;
  verifiedCount: number;
  blockedCount: number;
};

function collectLearnedRepositoryPrecedents(
  runMemory?: RunMemory | null,
): readonly LearnedRepositoryPrecedent[] {
  if (!runMemory?.recentTaskHistory?.length) {
    return [];
  }

  const byPath = new Map<string, LearnedRepositoryPrecedent>();

  for (const entry of runMemory.recentTaskHistory) {
    const touchedPaths = new Set<string>([
      ...entry.targetFiles,
      ...entry.changedFiles,
      ...entry.verifiedFiles,
    ]);
    for (const path of touchedPaths) {
      const aggregate = byPath.get(path) ?? {
        path,
        taskCount: 0,
        editCount: 0,
        verifiedCount: 0,
        blockedCount: 0,
      };
      aggregate.taskCount += 1;
      if (entry.changedFiles.includes(path)) {
        aggregate.editCount += 1;
      }
      if (entry.verifiedFiles.includes(path)) {
        aggregate.verifiedCount += 1;
      }
      if (entry.status === "blocked") {
        aggregate.blockedCount += 1;
      }
      byPath.set(path, aggregate);
    }
  }

  return [...byPath.values()]
    .sort((left, right) =>
      right.taskCount - left.taskCount ||
      right.editCount - left.editCount ||
      right.verifiedCount - left.verifiedCount ||
      left.path.localeCompare(right.path)
    )
    .slice(0, 6);
}

function formatLearnedRepositoryPrecedent(
  entry: LearnedRepositoryPrecedent,
): string {
  const detailParts = [
    `tasks=${entry.taskCount}`,
    entry.editCount > 0 ? `edits=${entry.editCount}` : null,
    entry.verifiedCount > 0 ? `verified=${entry.verifiedCount}` : null,
    entry.blockedCount > 0 ? `blocked=${entry.blockedCount}` : null,
  ].filter((value): value is string => !!value);
  return `${entry.path} [${detailParts.join("; ")}]`;
}

function formatTopExtensions(
  topExtensions: readonly ExtensionSummary[],
): string {
  return topExtensions.map((entry) => `${entry.extension}:${entry.count}`).join(", ") || "(none)";
}

function formatPrimaryRoots(
  projects: readonly RepositoryProjectModel[],
): string {
  if (projects.length === 0) {
    return "(none detected)";
  }

  return projects
    .slice()
    .sort((left, right) =>
      right.codeFileCount - left.codeFileCount ||
      right.fileCount - left.fileCount ||
      left.root.localeCompare(right.root)
    )
    .slice(0, 4)
    .map((project) => formatPrimaryRoot(project))
    .join(" | ");
}

function formatPrimaryRoot(project: RepositoryProjectModel): string {
  const nameSegment = project.name ? `; name=${project.name}` : "";
  const topDirectories =
    project.topDirectories.length > 0
      ? project.topDirectories.slice(0, 2).join(", ")
      : "(none)";
  const sourceDirectories =
    project.directoryRoles.sourceDirectories.length > 0
      ? project.directoryRoles.sourceDirectories.join("/")
      : "(none)";
  const testDirectories =
    project.directoryRoles.testDirectories.length > 0
      ? project.directoryRoles.testDirectories.join("/")
      : "(none)";

  return `${project.root} [${formatProjectFamily(project.family)}${nameSegment}; code=${project.codeFileCount}; top_dirs=${topDirectories}; src=${sourceDirectories}; tests=${testDirectories}]`;
}

function formatHotLocalFiles(
  edges: readonly DependencyEdge[],
): string {
  const inboundCounts = new Map<string, number>();
  const outboundCounts = new Map<string, number>();

  for (const edge of edges) {
    if (edge.kind !== "local") {
      continue;
    }

    inboundCounts.set(edge.to, (inboundCounts.get(edge.to) ?? 0) + 1);
    outboundCounts.set(edge.from, (outboundCounts.get(edge.from) ?? 0) + 1);
  }

  const paths = new Set<string>([
    ...inboundCounts.keys(),
    ...outboundCounts.keys(),
  ]);
  const hotspots = [...paths]
    .map((path) => ({
      path,
      inboundCount: inboundCounts.get(path) ?? 0,
      outboundCount: outboundCounts.get(path) ?? 0,
    }))
    .filter((entry) => entry.inboundCount > 0 || entry.outboundCount > 0)
    .sort((left, right) =>
      computeLocalFileHotspotScore(right) - computeLocalFileHotspotScore(left) ||
      right.inboundCount - left.inboundCount ||
      right.outboundCount - left.outboundCount ||
      left.path.localeCompare(right.path)
    )
    .slice(0, 5);

  if (hotspots.length === 0) {
    return "(none detected)";
  }

  return hotspots
    .map((entry) =>
      `${entry.path} [in=${entry.inboundCount}; out=${entry.outboundCount}]`
    )
    .join(" | ");
}

function computeLocalFileHotspotScore(entry: {
  inboundCount: number;
  outboundCount: number;
}): number {
  return entry.inboundCount * 3 + entry.outboundCount;
}

function formatDependencyReferenceHotspots(
  references: readonly ExternalDependencyReferenceEntry[],
): string {
  const byDependency = new Map<
    string,
    {
      totalCount: number;
      paths: Map<string, number>;
    }
  >();

  for (const reference of references) {
    const aggregate = byDependency.get(reference.name) ?? {
      totalCount: 0,
      paths: new Map<string, number>(),
    };
    aggregate.totalCount += reference.count;
    aggregate.paths.set(
      reference.path,
      (aggregate.paths.get(reference.path) ?? 0) + reference.count,
    );
    byDependency.set(reference.name, aggregate);
  }

  const hotspots = [...byDependency.entries()]
    .map(([name, aggregate]) => ({
      name,
      totalCount: aggregate.totalCount,
      referencingPaths: [...aggregate.paths.entries()]
        .sort((left, right) =>
          right[1] - left[1] || left[0].localeCompare(right[0])
        )
        .slice(0, 3)
        .map(([path, count]) => `${path}:${count}`),
      uniquePathCount: aggregate.paths.size,
    }))
    .sort((left, right) =>
      right.totalCount - left.totalCount ||
      right.uniquePathCount - left.uniquePathCount ||
      left.name.localeCompare(right.name)
    )
    .slice(0, 5);

  if (hotspots.length === 0) {
    return "(none detected)";
  }

  return hotspots
    .map((entry) =>
      `${entry.name}:${entry.totalCount} <- ${entry.referencingPaths.join(", ")}`
    )
    .join(" | ");
}

function formatHotSymbols(
  edges: readonly RepositorySymbolReferenceEdgeEntry[],
): string {
  const bySymbol = new Map<
    string,
    {
      name: string;
      kind: string;
      definitionPath: string;
      definitionLine: number;
      referenceCount: number;
      referenceFiles: Set<string>;
    }
  >();

  for (const edge of edges) {
    const key = [
      edge.definitionPath,
      edge.definitionLine,
      edge.definitionName,
      edge.definitionKind,
    ].join(":");
    const aggregate = bySymbol.get(key) ?? {
      name: edge.definitionName,
      kind: edge.definitionKind,
      definitionPath: edge.definitionPath,
      definitionLine: edge.definitionLine,
      referenceCount: 0,
      referenceFiles: new Set<string>(),
    };
    aggregate.referenceCount += 1;
    aggregate.referenceFiles.add(edge.referencePath);
    bySymbol.set(key, aggregate);
  }

  const hotspots = [...bySymbol.values()]
    .sort((left, right) =>
      right.referenceCount - left.referenceCount ||
      right.referenceFiles.size - left.referenceFiles.size ||
      left.definitionPath.localeCompare(right.definitionPath) ||
      left.name.localeCompare(right.name)
    )
    .slice(0, 5);

  if (hotspots.length === 0) {
    return "(none detected)";
  }

  return hotspots
    .map((entry) =>
      `${entry.name} (${entry.kind}) @ ${entry.definitionPath}:${entry.definitionLine} <- refs=${entry.referenceCount} in ${entry.referenceFiles.size} files`
    )
    .join(" | ");
}

function formatProjectFamily(
  family: RepositoryProjectFamily,
): string {
  return family === "js-ts" ? "js/ts" : family;
}
