import { readFile } from "node:fs/promises";
import type {
  FileEntry,
  RepositoryProjectFamily,
  RepositoryProjectSignal,
  RepositorySymbolDefinitionEntry,
  RepositorySymbolReferenceEdgeEntry,
  RepositorySymbolReferenceResolutionKind,
  RepositorySymbolReferenceUsageKind,
} from "./types.js";
import type {
  GetRepositorySymbolGraphRequest,
  RepositorySymbolDefinition,
  RepositorySymbolGraph,
  RepositorySymbolGraphDefinition,
  RepositorySymbolGraphEdge,
  RepositorySymbolReference,
} from "./repositoryContextTypes.js";
import {
  deriveRepositorySymbolAggregationMode,
  deriveRepositorySymbolNarrowingFilters,
  loadRepositorySymbolReferenceMatches,
  matchRepositorySymbolDefinitions,
  type RepositorySymbolReferenceFileMatch,
} from "./repositorySymbolReferences.js";
import { toWorkspaceRelativePath } from "./repositoryPathUtils.js";
import {
  getRepositoryProjectRootsBySpecificity,
  resolveRepositoryOwnerRootFromRoots,
} from "./repositoryProjectModel.js";
import { loadGoModulePathForRoot } from "./repositoryGoModulePath.js";

const DEFAULT_EDGE_LIMIT = 20;
const MAX_VISIBLE_GRAPH_DEFINITIONS = 5;
const JS_TS_SEMANTIC_GRAPH_KINDS: ReadonlySet<
  RepositorySymbolDefinition["kind"]
> = new Set([
  "function",
  "class",
  "interface",
  "type",
  "enum",
  "namespace",
  "module",
  "const",
  "variable",
]);

type SemanticGraphDefinitionExpansion = {
  definitions: readonly RepositorySymbolDefinition[];
  aliasBridgeDefinitionKeys: ReadonlySet<string>;
};

type TextOccurrenceDefinitionResolution = Readonly<{
  definition: RepositorySymbolDefinition;
  resolutionKind: RepositorySymbolReferenceResolutionKind | null;
  resolutionDetail: string | null;
}>;

type JavaGraphImportRelation = {
  line: number;
  packageName: string;
  importedName: string | null;
  ownerTypeName: string | null;
  isStatic: boolean;
};

export async function loadRepositorySymbolGraph(
  params: GetRepositorySymbolGraphRequest & {
    workspaceRoot: string;
    files: readonly FileEntry[];
    projects: readonly RepositoryProjectSignal[];
    definitions: readonly RepositorySymbolDefinitionEntry[];
    referenceEdges: readonly RepositorySymbolReferenceEdgeEntry[];
  },
): Promise<RepositorySymbolGraph> {
  const normalizedRoot = params.root
    ? normalizeWorkspacePath(params.workspaceRoot, params.root)
    : null;
  const normalizedPath = params.path
    ? normalizeWorkspacePath(params.workspaceRoot, params.path)
    : null;
  const normalizedDefinitionPath = params.definitionPath
    ? normalizeWorkspacePath(params.workspaceRoot, params.definitionPath)
    : null;
  const requestedUsageKind = params.usageKind ?? null;
  const requestedResolutionKind = params.resolutionKind ?? null;
  const requestedResolutionDetail =
    params.resolutionDetail?.trim().length
      ? params.resolutionDetail.trim()
      : null;
  const requestedReferenceLine = params.referenceLine ?? null;
  const requestedReferenceColumn = params.referenceColumn ?? null;
  const hasResolutionFilter =
    requestedResolutionKind !== null || requestedResolutionDetail !== null;
  const hasReferenceOccurrenceFilter =
    requestedReferenceLine !== null || requestedReferenceColumn !== null;
  const hasDefinitionScopeFilter =
    hasResolutionFilter || hasReferenceOccurrenceFilter;
  const edgeLimit = resolvePositiveLimit(params.edgeLimit) ?? DEFAULT_EDGE_LIMIT;
  const fileLimit = resolvePositiveLimit(params.limit);
  const projectLimit = resolvePositiveLimit(params.projectLimit);
  const matchedDefinitions = matchRepositorySymbolDefinitions({
    workspaceRoot: params.workspaceRoot,
    name: params.name,
    kind: params.kind,
    family: params.family,
    root: params.root,
    path: params.path,
    definitionPath: params.definitionPath,
    definitionLine: params.definitionLine,
    definitions: params.definitions,
  });
  const {
    result: referenceResult,
    matchedFiles: referenceMatches,
    matchedDefinitions: referenceMatchedDefinitions,
    compatibleDefinitionKeysByPath,
  } = await loadRepositorySymbolReferenceMatches({
    workspaceRoot: params.workspaceRoot,
    name: params.name,
    kind: params.kind,
    family: params.family,
    root: params.root,
    path: params.path,
    definitionPath: params.definitionPath,
    definitionLine: params.definitionLine,
    usageKind: requestedUsageKind ?? undefined,
    limit: params.limit,
    projectLimit: params.projectLimit,
    files: params.files,
    projects: params.projects,
    definitions: params.definitions,
    referenceEdges: params.referenceEdges,
  });
  const projectRoots = getRepositoryProjectRootsBySpecificity(params.projects);
  const eligibleProjectRoots = resolveEligibleProjectRoots(params.projects, {
    family: params.family,
    root: normalizedRoot,
  });
  const semanticExpansion = expandSemanticGraphDefinitions(
    referenceMatchedDefinitions.length > 0
      ? referenceMatchedDefinitions
      : matchedDefinitions,
    params.definitions,
    params.referenceEdges,
  );
  const semanticEdges = await loadSemanticGraphEdges({
    files: params.files,
    referenceEdges: params.referenceEdges,
    definitions: semanticExpansion.definitions,
    aliasBridgeDefinitionKeys: semanticExpansion.aliasBridgeDefinitionKeys,
    normalizedPath,
    projectRoots,
    eligibleProjectRoots,
    usageKind: requestedUsageKind,
    edgeLimit,
  });
  const textFallbackEdges =
    await loadTextFallbackGraphEdges({
      files: params.files,
      matchedFiles: referenceMatches,
      definitions: hasDefinitionScopeFilter
        ? referenceMatchedDefinitions
        : referenceResult.definitions,
      matchedDefinitionCount: hasDefinitionScopeFilter
        ? referenceMatchedDefinitions.length
        : referenceResult.matchedDefinitionCount,
      totalReferenceCount: referenceResult.totalReferenceCount,
      semanticEdgeCount: semanticEdges.allEdges.length,
      edgeLimit,
      projectRoots,
      compatibleDefinitionKeysByPath,
    });
  const effectiveEdges = combineGraphEdgeViews({
    semanticEdges,
    textEdges: textFallbackEdges,
    edgeLimit,
  });
  const hydratedEffectiveEdges = await hydrateJavaTextGraphEdgeResolutions({
    files: params.files,
    graphEdges: effectiveEdges,
  });
  const queryFilteredEdges =
    hasDefinitionScopeFilter
      ? await filterGraphEdgesByQuery({
        files: params.files,
        edges: hydratedEffectiveEdges.allEdges,
        edgeLimit,
        resolutionKind: requestedResolutionKind,
        resolutionDetail: requestedResolutionDetail,
        referenceLine: requestedReferenceLine,
        referenceColumn: requestedReferenceColumn,
      })
      : hydratedEffectiveEdges;
  const edgeSourceCounts = countGraphEdgeSources(
    queryFilteredEdges.allEdges,
  );
  const visibleEdgeSourceCounts = countGraphEdgeSources(
    queryFilteredEdges.visibleEdges,
  );
  const effectiveDefinitionSource =
    hasDefinitionScopeFilter
    ? filterGraphDefinitionsByEdges({
        definitions: referenceMatchedDefinitions,
        edges: queryFilteredEdges.allEdges,
      })
    : referenceResult.definitions;
  const usageFilteredView =
    requestedUsageKind === null &&
    !hasResolutionFilter &&
    !hasReferenceOccurrenceFilter
      ? null
      : await buildUsageFilteredGraphView({
          files: params.files,
          projects: params.projects,
          definitions: semanticExpansion.definitions,
          edges: queryFilteredEdges.allEdges,
          fileLimit,
          projectLimit,
        });
  const useReferenceFallbackForUsageFilter =
    requestedUsageKind !== null &&
    !hasResolutionFilter &&
    !hasReferenceOccurrenceFilter &&
    queryFilteredEdges.allEdges.length === 0 &&
    referenceResult.found;
  const effectiveFiles =
    usageFilteredView?.allFiles ?? referenceResult.files;
  const definitionCounts = aggregateDefinitionReferenceCounts(
    effectiveFiles,
    queryFilteredEdges.allEdges,
  );
  const visibleDefinitions = hasDefinitionScopeFilter
    ? effectiveDefinitionSource.slice(0, MAX_VISIBLE_GRAPH_DEFINITIONS)
    : referenceResult.definitions;
  const definitions = visibleDefinitions.map((definition) => {
    const counts = resolveGraphDefinitionCounts({
      definition,
      countsByDefinition: definitionCounts,
      fallbackMatchedFileCount: referenceResult.matchedFileCount,
      fallbackTotalReferenceCount: referenceResult.totalReferenceCount,
      matchedDefinitionCount: hasDefinitionScopeFilter
        ? effectiveDefinitionSource.length
        : referenceResult.matchedDefinitionCount,
    });
    return Object.freeze<RepositorySymbolGraphDefinition>({
      ...definition,
      matchedFileCount: counts.matchedFileCount,
      totalReferenceCount: counts.totalReferenceCount,
    });
  });
  const aggregationMode = deriveRepositorySymbolAggregationMode(
    effectiveDefinitionSource,
  );
  const narrowingFilters = deriveRepositorySymbolNarrowingFilters({
    matchedDefinitions: effectiveDefinitionSource,
    matchedFiles: referenceMatches,
  });
  const semanticCoverage = deriveRepositorySymbolSemanticCoverage({
    semanticDefinitionCount: semanticExpansion.definitions.length,
    matchedSemanticEdgeCount: edgeSourceCounts.semantic,
    matchedTextEdgeCount: edgeSourceCounts.text,
  });

  return Object.freeze({
    requestedName: referenceResult.requestedName,
    kind: referenceResult.kind,
    family: referenceResult.family,
    root: referenceResult.root,
    path: referenceResult.path,
    definitionPath: normalizedDefinitionPath,
    definitionLine: params.definitionLine ?? null,
    usageKind: requestedUsageKind,
    resolutionKind: requestedResolutionKind,
    resolutionDetail: requestedResolutionDetail,
    referenceLine: requestedReferenceLine,
    referenceColumn: requestedReferenceColumn,
    projectLimit:
      requestedUsageKind === null
        ? hasDefinitionScopeFilter
          ? projectLimit
          : referenceResult.projectLimit
        : projectLimit,
    edgeLimit,
    found:
      requestedUsageKind === null &&
      !hasResolutionFilter &&
      !hasReferenceOccurrenceFilter
        ? referenceResult.found
        : useReferenceFallbackForUsageFilter
          ? referenceResult.found
        : (usageFilteredView?.allFiles.length ?? 0) > 0,
    semanticGraphAvailable: semanticExpansion.definitions.length > 0,
    semanticCoverage,
    matchedDefinitionCount: hasDefinitionScopeFilter
      ? effectiveDefinitionSource.length
      : referenceResult.matchedDefinitionCount,
    hiddenDefinitionCount: hasDefinitionScopeFilter
      ? Math.max(
          0,
          effectiveDefinitionSource.length - visibleDefinitions.length,
        )
      : referenceResult.hiddenDefinitionCount,
    matchedFileCount:
      requestedUsageKind === null
        ? referenceResult.matchedFileCount
        : useReferenceFallbackForUsageFilter
          ? referenceResult.matchedFileCount
          : usageFilteredView?.allFiles.length ?? 0,
    hiddenFileCount:
      requestedUsageKind === null
        ? referenceResult.hiddenFileCount
        : useReferenceFallbackForUsageFilter
          ? referenceResult.hiddenFileCount
          : usageFilteredView?.hiddenFileCount ?? 0,
    matchedProjectCount:
      requestedUsageKind === null
        ? referenceResult.matchedProjectCount
        : useReferenceFallbackForUsageFilter
          ? referenceResult.matchedProjectCount
          : usageFilteredView?.allProjects.length ?? 0,
    hiddenProjectCount:
      requestedUsageKind === null
        ? referenceResult.hiddenProjectCount
        : useReferenceFallbackForUsageFilter
          ? referenceResult.hiddenProjectCount
          : usageFilteredView?.hiddenProjectCount ?? 0,
    totalReferenceCount:
      requestedUsageKind === null &&
      !hasResolutionFilter &&
      !hasReferenceOccurrenceFilter
        ? referenceResult.totalReferenceCount
        : useReferenceFallbackForUsageFilter
          ? referenceResult.totalReferenceCount
          : usageFilteredView?.totalReferenceCount ?? 0,
    matchedEdgeCount: queryFilteredEdges.allEdges.length,
    matchedSemanticEdgeCount: edgeSourceCounts.semantic,
    matchedTextEdgeCount: edgeSourceCounts.text,
    visibleSemanticEdgeCount: visibleEdgeSourceCounts.semantic,
    visibleTextEdgeCount: visibleEdgeSourceCounts.text,
    hiddenEdgeCount: Math.max(
      0,
      queryFilteredEdges.allEdges.length -
        queryFilteredEdges.visibleEdges.length,
    ),
    aggregationMode,
    narrowingFilters,
    definitions: Object.freeze(definitions),
    projects: Object.freeze(
      useReferenceFallbackForUsageFilter
        ? referenceResult.projects
        : (usageFilteredView?.visibleProjects ?? referenceResult.projects),
    ),
    files: Object.freeze(
      useReferenceFallbackForUsageFilter
        ? referenceResult.files
        : (usageFilteredView?.visibleFiles ?? referenceResult.files),
    ),
    edges: Object.freeze(queryFilteredEdges.visibleEdges),
  });
}

function expandSemanticGraphDefinitions(
  matchedDefinitions: readonly RepositorySymbolDefinition[],
  allDefinitions: readonly RepositorySymbolDefinitionEntry[],
  referenceEdges: readonly RepositorySymbolReferenceEdgeEntry[],
): SemanticGraphDefinitionExpansion {
  const expanded = new Map<string, RepositorySymbolDefinition>();
  const aliasBridgeDefinitionKeys = new Set<string>();
  const definitionsByPathLine = new Map<string, RepositorySymbolDefinition[]>();
  const semanticEdgeDefinitionKeys = new Set(
    referenceEdges
      .filter((edge) => edge.source === "semantic")
      .map((edge) =>
        createDefinitionLookupKey({
          path: edge.definitionPath,
          line: edge.definitionLine,
          kind: edge.definitionKind,
          name: edge.definitionName,
        }),
      ),
  );

  for (const definition of allDefinitions) {
    if (!isJsTsSemanticGraphDefinition(definition)) {
      continue;
    }

    const key = createPathLineLookupKey({
      path: definition.path,
      line: definition.line,
    });
    const group = definitionsByPathLine.get(key) ?? [];
    group.push(definition);
    definitionsByPathLine.set(key, group);
  }

  for (const definition of matchedDefinitions) {
    const definitionKey = createDefinitionLookupKey(definition);
    if (
      !isJsTsSemanticGraphDefinition(definition) &&
      !semanticEdgeDefinitionKeys.has(definitionKey)
    ) {
      continue;
    }

    expanded.set(definitionKey, definition);

    if (definition.family !== "js-ts" || definition.name !== "default") {
      continue;
    }

    for (const sibling of allDefinitions) {
      if (
        sibling.family === "js-ts" &&
        sibling.path === definition.path &&
        sibling.line === definition.line &&
        sibling.kind === definition.kind
      ) {
        expanded.set(createDefinitionLookupKey(sibling), sibling);
      }
    }
  }

  let changed = true;
  while (changed) {
    changed = false;

    for (const edge of referenceEdges) {
      if (edge.usageKind !== "export") {
        continue;
      }

      if (
        !expanded.has(
          createDefinitionLookupKey({
            path: edge.definitionPath,
            line: edge.definitionLine,
            kind: edge.definitionKind,
            name: edge.definitionName,
          }),
        )
      ) {
        continue;
      }

      const siblingDefinitions =
        definitionsByPathLine.get(
          createPathLineLookupKey({
            path: edge.referencePath,
            line: edge.referenceLine,
          }),
        ) ?? [];
      for (const sibling of siblingDefinitions) {
        const siblingKey = createDefinitionLookupKey(sibling);
        if (expanded.has(siblingKey)) {
          continue;
        }

        if (
          sibling.path === edge.definitionPath &&
          sibling.line === edge.definitionLine
        ) {
          continue;
        }

        expanded.set(siblingKey, sibling);
        aliasBridgeDefinitionKeys.add(siblingKey);
        changed = true;
      }
    }
  }

  return {
    definitions: Object.freeze([...expanded.values()]),
    aliasBridgeDefinitionKeys: Object.freeze(new Set(aliasBridgeDefinitionKeys)),
  };
}

export function renderRepositorySymbolGraph(
  result: RepositorySymbolGraph,
): string {
  const summaryLines = [
    `Requested symbol: ${result.requestedName}`,
    `Kind filter: ${result.kind ?? "(none)"}`,
    `Family filter: ${result.family ? formatProjectFamily(result.family) : "(none)"}`,
    `Root filter: ${result.root ?? "(none)"}`,
    `Path filter: ${result.path ?? "(none)"}`,
    `Definition path filter: ${result.definitionPath ?? "(none)"}`,
    `Definition line filter: ${result.definitionLine ?? "(none)"}`,
    `Usage filter: ${result.usageKind ?? "(none)"}`,
    `Resolution kind filter: ${result.resolutionKind ?? "(none)"}`,
    `Resolution detail filter: ${result.resolutionDetail ?? "(none)"}`,
    `Reference line filter: ${result.referenceLine ?? "(none)"}`,
    `Reference column filter: ${result.referenceColumn ?? "(none)"}`,
    `Project limit: ${result.projectLimit ?? "(none)"}`,
    `Edge limit: ${result.edgeLimit}`,
    `Found: ${result.found ? "yes" : "no"}`,
    `Aggregation mode: ${result.aggregationMode}`,
    `Narrowing filters: ${result.narrowingFilters.join(", ") || "(none)"}`,
    `Semantic graph available: ${result.semanticGraphAvailable ? "yes" : "no"}`,
    `Semantic coverage: ${result.semanticCoverage}`,
    `Matched definitions: ${result.matchedDefinitionCount}`,
    `Matched files: ${result.matchedFileCount}`,
    `Total references: ${result.totalReferenceCount}`,
    `Matched edges: ${result.matchedEdgeCount}`,
    `Visible edges: ${result.edges.length}`,
    `Edge sources (matched): semantic=${result.matchedSemanticEdgeCount}, text=${result.matchedTextEdgeCount}`,
    `Edge sources (shown): semantic=${result.visibleSemanticEdgeCount}, text=${result.visibleTextEdgeCount}`,
  ];
  const definitionLines =
    result.definitions.length === 0
      ? ["- (none detected)"]
      : result.definitions.map((definition) => {
          const family = definition.family
            ? formatProjectFamily(definition.family)
            : "(unknown)";
          const root = definition.root ?? "(none)";
          return `- ${definition.name} | kind=${definition.kind} | path=${definition.path}:${definition.line} | refs=${definition.totalReferenceCount} | files=${definition.matchedFileCount} | family=${family} | root=${root} | signature=${definition.signature}`;
        });

  if (result.hiddenDefinitionCount > 0) {
    definitionLines.push(
      `- +${result.hiddenDefinitionCount} more definitions not shown`,
    );
  }

  const projectLines =
    result.projects.length === 0
      ? ["- (none detected)"]
      : result.projects.map((project) => {
          const families = project.families
            .map((family) => formatProjectFamily(family))
            .join(", ");
          return `- ${project.root} | families=${families} | files=${project.matchedFileCount} | references=${project.totalReferenceCount}`;
        });

  if (result.hiddenProjectCount > 0) {
    projectLines.push(
      `- +${result.hiddenProjectCount} more project roots not shown`,
    );
  }

  const fileLines =
    result.files.length === 0
      ? ["- (none)"]
      : result.files.map((file) => renderRepositorySymbolReferenceFile(file));

  if (result.hiddenFileCount > 0) {
    fileLines.push(`- +${result.hiddenFileCount} more files not shown`);
  }

  const edgeLines =
    result.edges.length === 0
      ? [
          result.semanticGraphAvailable
            ? "- (no edges matched)"
            : "- (no edges available for current visible definitions)",
        ]
      : result.edges.map(
          (edge) =>
            `- ${edge.definitionPath}:${edge.definitionLine}:${edge.definitionKind}:${edge.definitionName} -> ${edge.referencePath}:${edge.referenceLine}:${edge.referenceColumn} | usage=${edge.usageKind} | source=${edge.source}${edge.resolutionKind ? ` | resolution=${edge.resolutionKind}${edge.resolutionDetail ? `:${edge.resolutionDetail}` : ""}` : ""} | snippet=${edge.snippet}`,
        );

  if (result.hiddenEdgeCount > 0) {
    edgeLines.push(`- +${result.hiddenEdgeCount} more edges not shown`);
  }

  return [
    ...summaryLines,
    "",
    "Definitions:",
    ...definitionLines,
    "",
    "Project roots:",
    ...projectLines,
    "",
    "Files:",
    ...fileLines,
    "",
    "Edges:",
    ...edgeLines,
  ].join("\n");
}

async function loadSemanticGraphEdges(params: {
  files: readonly FileEntry[];
  referenceEdges: readonly RepositorySymbolReferenceEdgeEntry[];
  definitions: readonly RepositorySymbolDefinition[];
  aliasBridgeDefinitionKeys: ReadonlySet<string>;
  normalizedPath: string | null;
  projectRoots: readonly string[];
  eligibleProjectRoots: ReadonlySet<string> | null;
  usageKind: RepositorySymbolReferenceUsageKind | null;
  edgeLimit: number;
}): Promise<{
  allEdges: readonly RepositorySymbolGraphEdge[];
  visibleEdges: readonly RepositorySymbolGraphEdge[];
}> {
  if (params.definitions.length === 0 || params.referenceEdges.length === 0) {
    return {
      allEdges: [],
      visibleEdges: [],
    };
  }

  const definitionKeys = new Set(
    params.definitions.map(createDefinitionLookupKey),
  );
  const filesByPath = new Map(params.files.map((file) => [file.path, file]));
  const matchedReferenceEdges = params.referenceEdges
    .filter((edge) =>
      definitionKeys.has(
        createDefinitionLookupKey({
          path: edge.definitionPath,
          line: edge.definitionLine,
          kind: edge.definitionKind,
          name: edge.definitionName,
        }),
      ),
    )
    .filter((edge) =>
      params.normalizedPath
        ? isFileWithinPathFilter(edge.referencePath, params.normalizedPath)
        : true,
    )
    .filter((edge) =>
      isFileWithinEligibleProjectRoot(
        edge.referencePath,
        params.projectRoots,
        params.eligibleProjectRoots,
      ),
    )
    .filter((edge) =>
      params.usageKind ? edge.usageKind === params.usageKind : true,
    )
    .filter((edge) =>
      edge.source === "text"
        ? true
        : shouldKeepSemanticGraphEdge(edge, params.aliasBridgeDefinitionKeys),
    )
    .sort(compareReferenceEdges);

  const visibleReferenceEdges = matchedReferenceEdges.slice(0, params.edgeLimit);
  const snippetsByPath = await loadVisibleGraphEdgeSnippets(
    visibleReferenceEdges.map((edge) => ({
      referencePath: edge.referencePath,
      referenceLine: edge.referenceLine,
    })),
    filesByPath,
  );

  const allEdges = matchedReferenceEdges.map((edge) =>
    Object.freeze<RepositorySymbolGraphEdge>({
      definitionName: edge.definitionName,
      definitionKind: edge.definitionKind,
      definitionPath: edge.definitionPath,
      definitionLine: edge.definitionLine,
      referencePath: edge.referencePath,
      referenceLine: edge.referenceLine,
      referenceColumn: edge.referenceColumn,
      usageKind: edge.usageKind,
      snippet: "",
      source: edge.source,
      resolutionKind: edge.resolutionKind ?? null,
      resolutionDetail: edge.resolutionDetail ?? null,
    }),
  );
  const visibleEdges = visibleReferenceEdges.map((edge) =>
    Object.freeze<RepositorySymbolGraphEdge>({
      definitionName: edge.definitionName,
      definitionKind: edge.definitionKind,
      definitionPath: edge.definitionPath,
      definitionLine: edge.definitionLine,
      referencePath: edge.referencePath,
      referenceLine: edge.referenceLine,
      referenceColumn: edge.referenceColumn,
      usageKind: edge.usageKind,
      snippet:
        snippetsByPath.get(`${edge.referencePath}:${edge.referenceLine}`) ??
        `${edge.referenceLine}: (unavailable)`,
      source: edge.source,
      resolutionKind: edge.resolutionKind ?? null,
      resolutionDetail: edge.resolutionDetail ?? null,
    }),
  );

  return {
    allEdges: Object.freeze(allEdges),
    visibleEdges: Object.freeze(visibleEdges),
  };
}

async function loadTextFallbackGraphEdges(params: {
  files: readonly FileEntry[];
  matchedFiles: readonly RepositorySymbolReferenceFileMatch[];
  definitions: readonly RepositorySymbolDefinition[];
  matchedDefinitionCount: number;
  totalReferenceCount: number;
  semanticEdgeCount: number;
  edgeLimit: number;
  projectRoots: readonly string[];
  compatibleDefinitionKeysByPath: ReadonlyMap<string, ReadonlySet<string>>;
}): Promise<{
  allEdges: readonly RepositorySymbolGraphEdge[];
  visibleEdges: readonly RepositorySymbolGraphEdge[];
}> {
  const canUsePartialVisibleDefinitions =
    params.compatibleDefinitionKeysByPath.size > 0;
  if (
    params.definitions.length === 0 ||
    (!canUsePartialVisibleDefinitions &&
      params.definitions.length < params.matchedDefinitionCount) ||
    params.totalReferenceCount === 0
  ) {
    return EMPTY_GRAPH_EDGES;
  }

  const occurrences = params.matchedFiles.flatMap((file) =>
    file.occurrences.map((occurrence) => ({
      path: file.path,
      line: occurrence.line,
      column: occurrence.column,
      usageKind: occurrence.usageKind,
    })),
  );
  if (
    occurrences.length === 0 ||
    occurrences.length + params.semanticEdgeCount !== params.totalReferenceCount
  ) {
    return EMPTY_GRAPH_EDGES;
  }

  const filesByPath = new Map(params.files.map((file) => [file.path, file]));
  const mappedOccurrences = await mapTextFallbackOccurrencesToDefinitions({
    occurrences,
    definitions: params.definitions,
    projectRoots: params.projectRoots,
    compatibleDefinitionKeysByPath: params.compatibleDefinitionKeysByPath,
    filesByPath,
  });
  if (mappedOccurrences.length === 0) {
    return EMPTY_GRAPH_EDGES;
  }

  const sortedOccurrences = [...mappedOccurrences].sort(compareTextGraphOccurrences);
  const visibleOccurrences = sortedOccurrences.slice(0, params.edgeLimit);
  const snippetsByPath = await loadVisibleGraphEdgeSnippets(
    visibleOccurrences.map((occurrence) => ({
      referencePath: occurrence.path,
      referenceLine: occurrence.line,
    })),
    filesByPath,
  );
  const allEdges = sortedOccurrences.map((occurrence) =>
    Object.freeze<RepositorySymbolGraphEdge>({
      definitionName: occurrence.definition.name,
      definitionKind: occurrence.definition.kind,
      definitionPath: occurrence.definition.path,
      definitionLine: occurrence.definition.line,
      referencePath: occurrence.path,
      referenceLine: occurrence.line,
      referenceColumn: occurrence.column,
      usageKind: occurrence.usageKind,
      snippet: "",
      source: "text",
      resolutionKind: occurrence.resolutionKind,
      resolutionDetail: occurrence.resolutionDetail,
    }),
  );
  const visibleEdges = visibleOccurrences.map((occurrence) =>
    Object.freeze<RepositorySymbolGraphEdge>({
      definitionName: occurrence.definition.name,
      definitionKind: occurrence.definition.kind,
      definitionPath: occurrence.definition.path,
      definitionLine: occurrence.definition.line,
      referencePath: occurrence.path,
      referenceLine: occurrence.line,
      referenceColumn: occurrence.column,
      usageKind: occurrence.usageKind,
      snippet:
        snippetsByPath.get(`${occurrence.path}:${occurrence.line}`) ??
        `${occurrence.line}: (unavailable)`,
      source: "text",
      resolutionKind: occurrence.resolutionKind,
      resolutionDetail: occurrence.resolutionDetail,
    }),
  );

  return {
    allEdges: Object.freeze(allEdges),
    visibleEdges: Object.freeze(visibleEdges),
  };
}

async function hydrateJavaTextGraphEdgeResolutions(params: {
  files: readonly FileEntry[];
  graphEdges: {
    allEdges: readonly RepositorySymbolGraphEdge[];
    visibleEdges: readonly RepositorySymbolGraphEdge[];
  };
}): Promise<{
  allEdges: readonly RepositorySymbolGraphEdge[];
  visibleEdges: readonly RepositorySymbolGraphEdge[];
}> {
  const candidateEdges = params.graphEdges.allEdges.filter(
    (edge) =>
      edge.source === "text" &&
      edge.resolutionKind === null &&
      edge.referencePath.endsWith(".java") &&
      isJavaMemberLikeKind(edge.definitionKind),
  );
  if (candidateEdges.length === 0) {
    return params.graphEdges;
  }

  const filesByPath = new Map(params.files.map((file) => [file.path, file]));
  const fileLinesByPath = new Map<string, Promise<readonly string[] | null>>();
  const hydratedAllEdges = await Promise.all(
    params.graphEdges.allEdges.map(async (edge) => {
      if (
        edge.source !== "text" ||
        edge.resolutionKind !== null ||
        !edge.referencePath.endsWith(".java")
      ) {
        return edge;
      }

      const file = filesByPath.get(edge.referencePath);
      if (!file) {
        return edge;
      }

      const lines = await loadDefinitionMappingFileLines(file, fileLinesByPath);
      const line = lines?.[edge.referenceLine - 1] ?? "";
      if (!line) {
        return edge;
      }

      const resolution = resolveJavaSupplementalTextOccurrenceResolution({
        lines: lines ?? [],
        line,
        occurrence: {
          line: edge.referenceLine,
          column: edge.referenceColumn,
          usageKind: edge.usageKind,
        },
        definition: {
          name: edge.definitionName,
          kind: edge.definitionKind,
          path: edge.definitionPath,
          line: edge.definitionLine,
          family: "java",
          root: null,
          signature: "",
        },
      });
      return resolution
        ? Object.freeze<RepositorySymbolGraphEdge>({
            ...edge,
            resolutionKind: resolution.resolutionKind,
            resolutionDetail: resolution.resolutionDetail,
          })
        : edge;
    }),
  );
  const hydratedEdgeByKey = new Map(
    hydratedAllEdges.map((edge) => [createGraphEdgeLookupKey(edge), edge]),
  );
  const hydratedVisibleEdges = params.graphEdges.visibleEdges.map(
    (edge) => hydratedEdgeByKey.get(createGraphEdgeLookupKey(edge)) ?? edge,
  );

  return {
    allEdges: Object.freeze(hydratedAllEdges),
    visibleEdges: Object.freeze(hydratedVisibleEdges),
  };
}

async function mapTextFallbackOccurrencesToDefinitions(params: {
  occurrences: readonly {
    path: string;
    line: number;
    column: number;
    usageKind: RepositorySymbolReferenceUsageKind;
  }[];
  definitions: readonly RepositorySymbolDefinition[];
  projectRoots: readonly string[];
  compatibleDefinitionKeysByPath: ReadonlyMap<string, ReadonlySet<string>>;
  filesByPath: ReadonlyMap<string, FileEntry>;
}): Promise<
  readonly {
    path: string;
    line: number;
    column: number;
    usageKind: RepositorySymbolReferenceUsageKind;
    definition: RepositorySymbolDefinition;
    resolutionKind: RepositorySymbolReferenceResolutionKind | null;
    resolutionDetail: string | null;
  }[]
> {
  const fileLinesByPath = new Map<string, Promise<readonly string[] | null>>();
  const goModulePathByRoot = new Map<string, Promise<string | null>>();
  const goRawContentByPath = new Map<string, Promise<string | null>>();
  const loadGoFileContent = (file: FileEntry): Promise<string | null> => {
    const cached = goRawContentByPath.get(file.path);
    if (cached) {
      return cached;
    }

    const contentPromise = readFile(file.absolutePath, "utf8").catch(() => null);
    goRawContentByPath.set(file.path, contentPromise);
    return contentPromise;
  };
  const createMappedOccurrence = (
    occurrence: {
      path: string;
      line: number;
      column: number;
      usageKind: RepositorySymbolReferenceUsageKind;
    },
    resolution: TextOccurrenceDefinitionResolution,
  ) =>
    Object.freeze({
      ...occurrence,
      definition: resolution.definition,
      resolutionKind: resolution.resolutionKind,
      resolutionDetail: resolution.resolutionDetail,
    });

  const finalizeTextOccurrenceResolution = async (
    occurrence: {
      path: string;
      line: number;
      column: number;
      usageKind: RepositorySymbolReferenceUsageKind;
    },
    resolution: TextOccurrenceDefinitionResolution,
  ): Promise<TextOccurrenceDefinitionResolution> => {
    if (
      resolution.resolutionKind !== null ||
      resolution.definition.family !== "java"
    ) {
      return resolution;
    }

    const file = params.filesByPath.get(occurrence.path);
    if (!file) {
      return resolution;
    }

    const lines = await loadDefinitionMappingFileLines(file, fileLinesByPath);
    const line = lines?.[occurrence.line - 1] ?? "";
    if (!line) {
      return resolution;
    }

    const javaResolution = resolveJavaSupplementalTextOccurrenceResolution({
      lines: lines ?? [],
      line,
      occurrence,
      definition: resolution.definition,
    });
    return javaResolution
      ? createTextOccurrenceDefinitionResolution({
          definition: resolution.definition,
          ...javaResolution,
        })
      : resolution;
  };

  const resolveUniqueCompatibleDefinition = async (
    occurrence: {
      path: string;
      line: number;
      column: number;
      usageKind: RepositorySymbolReferenceUsageKind;
    },
    compatibleDefinitions: readonly RepositorySymbolDefinition[],
  ): Promise<TextOccurrenceDefinitionResolution | null> => {
    if (compatibleDefinitions.length === 1) {
      const definition = compatibleDefinitions[0] ?? null;
      if (!definition) {
        return null;
      }

      const resolution =
        (await resolveCompatibleDefinitionForTextOccurrence({
          occurrence,
          compatibleDefinitions,
          filesByPath: params.filesByPath,
          fileLinesByPath,
          loadGoFileContent,
          goModulePathByRoot,
        })) ??
        createTextOccurrenceDefinitionResolution({
          definition,
        });
      return finalizeTextOccurrenceResolution(occurrence, resolution);
    }

    const resolution = await resolveCompatibleDefinitionForTextOccurrence({
      occurrence,
      compatibleDefinitions,
      filesByPath: params.filesByPath,
      fileLinesByPath,
      loadGoFileContent,
      goModulePathByRoot,
    });
    return resolution
      ? finalizeTextOccurrenceResolution(occurrence, resolution)
      : null;
  };

  const mapDefinitionsForOccurrence = async (
    occurrence: {
      path: string;
      line: number;
      column: number;
      usageKind: RepositorySymbolReferenceUsageKind;
    },
  ): Promise<readonly TextOccurrenceDefinitionResolution[]> => {
    const ownerRoot = resolveRepositoryOwnerRootFromRoots(
      occurrence.path,
      params.projectRoots,
      { fallbackToSyntheticRoot: true },
    );
    if (!ownerRoot) {
      return [];
    }

    const definitions = definitionsByOwnerRoot.get(ownerRoot) ?? [];
    if (definitions.length === 0) {
      return [];
    }

    if (definitions.length === 1) {
      const resolution = await resolveUniqueCompatibleDefinition(
        occurrence,
        definitions,
      );
      return resolution ? [resolution] : [];
    }

    const compatibleDefinitionKeys =
      params.compatibleDefinitionKeysByPath.get(occurrence.path) ?? null;
    const compatibleDefinitions = compatibleDefinitionKeys
      ? definitions.filter((definition) =>
          compatibleDefinitionKeys.has(
            createDefinitionLookupKey({
              path: definition.path,
              line: definition.line,
              kind: definition.kind,
              name: definition.name,
            }),
          ),
        )
      : allDefinitionsShareSamePath(definitions)
        ? definitions
        : [];
    if (compatibleDefinitions.length === 0) {
      return [];
    }

    const pythonModuleImportResolutions =
      occurrence.usageKind === "import"
        ? await resolvePythonModuleImportDefinitionsForTextOccurrence({
            occurrence,
            compatibleDefinitions,
            filesByPath: params.filesByPath,
            fileLinesByPath,
          })
        : null;
    if ((pythonModuleImportResolutions?.length ?? 0) > 0) {
      return pythonModuleImportResolutions!;
    }

    const wildcardImportDefinitions =
      occurrence.usageKind === "import"
        ? dedupeGraphDefinitions([
            ...(await resolvePythonWildcardImportDefinitionsForTextOccurrence({
              occurrence,
              compatibleDefinitions,
              filesByPath: params.filesByPath,
              fileLinesByPath,
            })),
            ...(await resolveRustWildcardImportDefinitionsForTextOccurrence({
              occurrence,
              compatibleDefinitions,
              filesByPath: params.filesByPath,
              fileLinesByPath,
            })),
          ])
        : [];
    if (wildcardImportDefinitions.length > 0) {
      return wildcardImportDefinitions.map((definition) =>
        createTextOccurrenceDefinitionResolution({
          definition,
          resolutionKind: "wildcard",
          resolutionDetail: definition.path,
        }),
      );
    }

    const resolution = await resolveUniqueCompatibleDefinition(
      occurrence,
      compatibleDefinitions,
    );
    return resolution ? [resolution] : [];
  };

  if (params.definitions.length === 1) {
    const [definition] = params.definitions;
    if (!definition) {
      return EMPTY_TEXT_FALLBACK_GRAPH_OCCURRENCES;
    }

    const mappedOccurrences = (
      await Promise.all(
        params.occurrences.map(async (occurrence) =>
          createMappedOccurrence(
            occurrence,
            (await resolveUniqueCompatibleDefinition(occurrence, [definition])) ??
              createTextOccurrenceDefinitionResolution({
                definition,
              }),
          ),
        ),
      )
    );
    return Object.freeze(mappedOccurrences);
  }

  const definitionsByOwnerRoot = new Map<string, RepositorySymbolDefinition[]>();
  for (const definition of params.definitions) {
    const ownerRoot = definition.root ?? ".";
    const definitions = definitionsByOwnerRoot.get(ownerRoot) ?? [];
    definitions.push(definition);
    definitionsByOwnerRoot.set(ownerRoot, definitions);
  }

  const mappedOccurrences = (
    await Promise.all(
      params.occurrences.map(async (occurrence) => {
        const definitions = await mapDefinitionsForOccurrence(occurrence);
        return definitions.map((definition) =>
          createMappedOccurrence(occurrence, definition),
        );
      }),
    )
  ).flat();
  return mappedOccurrences.length > 0
    ? Object.freeze(mappedOccurrences)
    : EMPTY_TEXT_FALLBACK_GRAPH_OCCURRENCES;
}

function allDefinitionsShareSamePath(
  definitions: readonly RepositorySymbolDefinition[],
): boolean {
  if (definitions.length <= 1) {
    return true;
  }

  const firstPath = definitions[0]?.path ?? null;
  return firstPath !== null && definitions.every((definition) => definition.path === firstPath);
}

async function resolvePythonWildcardImportDefinitionsForTextOccurrence(params: {
  occurrence: {
    path: string;
    line: number;
    column: number;
    usageKind: RepositorySymbolReferenceUsageKind;
  };
  compatibleDefinitions: readonly RepositorySymbolDefinition[];
  filesByPath: ReadonlyMap<string, FileEntry>;
  fileLinesByPath: Map<string, Promise<readonly string[] | null>>;
}): Promise<readonly RepositorySymbolDefinition[]> {
  const families = [
    ...new Set(
      params.compatibleDefinitions.flatMap((definition) =>
        definition.family ? [definition.family] : [],
      ),
    ),
  ];
  if (families.length !== 1 || families[0] !== "python") {
    return [];
  }

  const filePathSet = new Set(params.filesByPath.keys());
  const importRelationsByPath = new Map<
    string,
    Promise<readonly PythonGraphImportRelation[]>
  >();
  const importRelations = await loadPythonGraphImportRelationsForFile({
    filePath: params.occurrence.path,
    filesByPath: params.filesByPath,
    fileLinesByPath: params.fileLinesByPath,
    filePathSet,
    cache: importRelationsByPath,
  });
  const matchedDefinitions: RepositorySymbolDefinition[] = [];

  for (const relation of importRelations) {
    if (
      relation.type !== "wildcard" ||
      relation.line !== params.occurrence.line
    ) {
      continue;
    }

    matchedDefinitions.push(
      ...(await resolvePythonWildcardCompatibleDefinitionsFromSourcePath({
        sourcePath: relation.sourcePath,
        compatibleDefinitions: params.compatibleDefinitions,
        filesByPath: params.filesByPath,
        fileLinesByPath: params.fileLinesByPath,
        filePathSet,
        importRelationsByPath,
        visitedPaths: new Set<string>(),
      })),
    );
  }

  return dedupeGraphDefinitions(matchedDefinitions);
}

async function resolvePythonWildcardCompatibleDefinitionsFromSourcePath(params: {
  sourcePath: string;
  compatibleDefinitions: readonly RepositorySymbolDefinition[];
  filesByPath: ReadonlyMap<string, FileEntry>;
  fileLinesByPath: Map<string, Promise<readonly string[] | null>>;
  filePathSet: ReadonlySet<string>;
  importRelationsByPath: Map<string, Promise<readonly PythonGraphImportRelation[]>>;
  visitedPaths: Set<string>;
}): Promise<readonly RepositorySymbolDefinition[]> {
  if (params.visitedPaths.has(params.sourcePath)) {
    return [];
  }
  params.visitedPaths.add(params.sourcePath);

  const matchedDefinitions: RepositorySymbolDefinition[] =
    params.compatibleDefinitions.filter(
      (definition) => definition.path === params.sourcePath,
    );
  const relations = await loadPythonGraphImportRelationsForFile({
    filePath: params.sourcePath,
    filesByPath: params.filesByPath,
    fileLinesByPath: params.fileLinesByPath,
    filePathSet: params.filePathSet,
    cache: params.importRelationsByPath,
  });

  for (const relation of relations) {
    if (relation.type === "module") {
      continue;
    }

    if (relation.type === "wildcard") {
      matchedDefinitions.push(
        ...(await resolvePythonWildcardCompatibleDefinitionsFromSourcePath({
          sourcePath: relation.sourcePath,
          compatibleDefinitions: params.compatibleDefinitions,
          filesByPath: params.filesByPath,
          fileLinesByPath: params.fileLinesByPath,
          filePathSet: params.filePathSet,
          importRelationsByPath: params.importRelationsByPath,
          visitedPaths: params.visitedPaths,
        })),
      );
      continue;
    }

    const directMatches = params.compatibleDefinitions.filter(
      (definition) =>
        relation.importedName === definition.name &&
        relation.sourcePath === definition.path,
    );
    matchedDefinitions.push(...directMatches);
    if (directMatches.length > 0) {
      continue;
    }

    matchedDefinitions.push(
      ...(await resolvePythonWildcardCompatibleDefinitionsFromImportedName({
        sourcePath: relation.sourcePath,
        importedName: relation.importedName,
        compatibleDefinitions: params.compatibleDefinitions,
        filesByPath: params.filesByPath,
        fileLinesByPath: params.fileLinesByPath,
        filePathSet: params.filePathSet,
        importRelationsByPath: params.importRelationsByPath,
        visitedPaths: params.visitedPaths,
      })),
    );
  }

  return dedupeGraphDefinitions(matchedDefinitions);
}

async function resolvePythonModuleImportDefinitionsForTextOccurrence(params: {
  occurrence: {
    path: string;
    line: number;
    column: number;
    usageKind: RepositorySymbolReferenceUsageKind;
  };
  compatibleDefinitions: readonly RepositorySymbolDefinition[];
  filesByPath: ReadonlyMap<string, FileEntry>;
  fileLinesByPath: Map<string, Promise<readonly string[] | null>>;
}): Promise<readonly TextOccurrenceDefinitionResolution[]> {
  const families = [
    ...new Set(
      params.compatibleDefinitions.flatMap((definition) =>
        definition.family ? [definition.family] : [],
      ),
    ),
  ];
  if (
    params.occurrence.usageKind !== "import" ||
    families.length !== 1 ||
    families[0] !== "python"
  ) {
    return [];
  }

  const file = params.filesByPath.get(params.occurrence.path);
  if (!file) {
    return [];
  }

  const lines =
    (await loadDefinitionMappingFileLines(file, params.fileLinesByPath)) ?? [];
  const line = lines[params.occurrence.line - 1] ?? "";
  if (!line) {
    return [];
  }

  const symbolStart = params.occurrence.column - 1;
  if (symbolStart < 0) {
    return [];
  }

  const filePathSet = new Set(params.filesByPath.keys());
  const importRelationsByPath = new Map<
    string,
    Promise<readonly PythonGraphImportRelation[]>
  >();
  const importRelations = await loadPythonGraphImportRelationsForFile({
    filePath: file.path,
    filesByPath: params.filesByPath,
    fileLinesByPath: params.fileLinesByPath,
    filePathSet,
    cache: importRelationsByPath,
  });
  const matchingRelation = importRelations.find(
    (
      relation,
    ): relation is Extract<PythonGraphImportRelation, { type: "module" }> =>
      relation.type === "module" &&
      relation.line === params.occurrence.line &&
      line.slice(
        symbolStart,
        symbolStart + relation.importReferenceName.length,
      ) === relation.importReferenceName,
  );
  if (!matchingRelation) {
    return [];
  }

  const definitions = await resolvePythonGraphDefinitionsForModuleOccurrence({
    line,
    occurrence: params.occurrence,
    compatibleDefinitions: params.compatibleDefinitions,
    filesByPath: params.filesByPath,
    fileLinesByPath: params.fileLinesByPath,
    filePathSet,
    importRelations,
    importRelationsByPath,
  });
  return (
    await Promise.all(
      definitions.map(async (definition) => {
        const memberLocalNames = await resolvePythonGraphModuleMemberNamesForDefinition(
          {
            filePath: matchingRelation.sourcePath,
            definition,
            filesByPath: params.filesByPath,
            fileLinesByPath: params.fileLinesByPath,
            filePathSet,
            importRelationsByPath,
            visited: new Set<string>(),
          },
        );
        const resolutionDetail =
          memberLocalNames.length === 1
            ? `${matchingRelation.importReferenceName}:${matchingRelation.sourcePath}:${memberLocalNames[0]}`
            : `${matchingRelation.importReferenceName}:${matchingRelation.sourcePath}`;
        return createTextOccurrenceDefinitionResolution({
          definition,
          resolutionKind: "import-path",
          resolutionDetail,
        });
      }),
    )
  ).filter(
    (
      resolution,
    ): resolution is TextOccurrenceDefinitionResolution => resolution !== null,
  );
}

async function resolvePythonWildcardCompatibleDefinitionsFromImportedName(params: {
  sourcePath: string;
  importedName: string;
  compatibleDefinitions: readonly RepositorySymbolDefinition[];
  filesByPath: ReadonlyMap<string, FileEntry>;
  fileLinesByPath: Map<string, Promise<readonly string[] | null>>;
  filePathSet: ReadonlySet<string>;
  importRelationsByPath: Map<string, Promise<readonly PythonGraphImportRelation[]>>;
  visitedPaths: Set<string>;
}): Promise<readonly RepositorySymbolDefinition[]> {
  const directMatches = params.compatibleDefinitions.filter(
    (definition) =>
      definition.name === params.importedName &&
      definition.path === params.sourcePath,
  );
  if (directMatches.length > 0) {
    return directMatches;
  }

  const relations = await loadPythonGraphImportRelationsForFile({
    filePath: params.sourcePath,
    filesByPath: params.filesByPath,
    fileLinesByPath: params.fileLinesByPath,
    filePathSet: params.filePathSet,
    cache: params.importRelationsByPath,
  });
  const matchedDefinitions: RepositorySymbolDefinition[] = [];

  for (const relation of relations) {
    if (relation.type === "module") {
      continue;
    }

    if (relation.type === "wildcard") {
      matchedDefinitions.push(
        ...(await resolvePythonWildcardCompatibleDefinitionsFromSourcePath({
          sourcePath: relation.sourcePath,
          compatibleDefinitions: params.compatibleDefinitions,
          filesByPath: params.filesByPath,
          fileLinesByPath: params.fileLinesByPath,
          filePathSet: params.filePathSet,
          importRelationsByPath: params.importRelationsByPath,
          visitedPaths: params.visitedPaths,
        })).filter((definition) => definition.name === params.importedName),
      );
      continue;
    }

    if (relation.localName !== params.importedName) {
      continue;
    }

    const namedDirectMatches = params.compatibleDefinitions.filter(
      (definition) =>
        relation.importedName === definition.name &&
        relation.sourcePath === definition.path,
    );
    matchedDefinitions.push(...namedDirectMatches);
    if (namedDirectMatches.length > 0) {
      continue;
    }

    matchedDefinitions.push(
      ...(await resolvePythonWildcardCompatibleDefinitionsFromImportedName({
        sourcePath: relation.sourcePath,
        importedName: relation.importedName,
        compatibleDefinitions: params.compatibleDefinitions,
        filesByPath: params.filesByPath,
        fileLinesByPath: params.fileLinesByPath,
        filePathSet: params.filePathSet,
        importRelationsByPath: params.importRelationsByPath,
        visitedPaths: params.visitedPaths,
      })),
    );
  }

  return dedupeGraphDefinitions(matchedDefinitions);
}

async function resolveRustWildcardImportDefinitionsForTextOccurrence(params: {
  occurrence: {
    path: string;
    line: number;
    column: number;
    usageKind: RepositorySymbolReferenceUsageKind;
  };
  compatibleDefinitions: readonly RepositorySymbolDefinition[];
  filesByPath: ReadonlyMap<string, FileEntry>;
  fileLinesByPath: Map<string, Promise<readonly string[] | null>>;
}): Promise<readonly RepositorySymbolDefinition[]> {
  const families = [
    ...new Set(
      params.compatibleDefinitions.flatMap((definition) =>
        definition.family ? [definition.family] : [],
      ),
    ),
  ];
  if (families.length !== 1 || families[0] !== "rust") {
    return [];
  }

  const rustUseRelationsByPath = new Map<
    string,
    Promise<readonly RustGraphUseRelation[]>
  >();
  const useRelations = await loadRustGraphUseRelationsForFile({
    filePath: params.occurrence.path,
    filesByPath: params.filesByPath,
    fileLinesByPath: params.fileLinesByPath,
    cache: rustUseRelationsByPath,
  });
  const ownerRoot =
    params.compatibleDefinitions[0]?.root ??
    inferGraphOwnerRootFromPath(params.occurrence.path);
  const matchedDefinitions: RepositorySymbolDefinition[] = [];

  for (const relation of useRelations) {
    if (
      relation.line !== params.occurrence.line ||
      !relation.isWildcard
    ) {
      continue;
    }

    const sourceFilePaths = findRustGraphModuleFilePaths({
      targetModuleSegments: relation.targetModuleSegments,
      filesByPath: params.filesByPath,
      ownerRoot,
    });
    for (const sourceFilePath of sourceFilePaths) {
      matchedDefinitions.push(
        ...(await resolveRustWildcardCompatibleDefinitionsFromSourceFile({
          filePath: sourceFilePath,
          compatibleDefinitions: params.compatibleDefinitions,
          filesByPath: params.filesByPath,
          fileLinesByPath: params.fileLinesByPath,
          rustUseRelationsByPath,
          visitedPaths: new Set<string>(),
          requirePublic: true,
          ownerRoot,
        })),
      );
    }
  }

  return dedupeGraphDefinitions(matchedDefinitions);
}

async function resolveRustWildcardCompatibleDefinitionsFromSourceFile(params: {
  filePath: string;
  compatibleDefinitions: readonly RepositorySymbolDefinition[];
  filesByPath: ReadonlyMap<string, FileEntry>;
  fileLinesByPath: Map<string, Promise<readonly string[] | null>>;
  rustUseRelationsByPath: Map<string, Promise<readonly RustGraphUseRelation[]>>;
  visitedPaths: Set<string>;
  requirePublic: boolean;
  ownerRoot: string | null;
}): Promise<readonly RepositorySymbolDefinition[]> {
  if (params.visitedPaths.has(params.filePath)) {
    return [];
  }
  params.visitedPaths.add(params.filePath);

  const matchedDefinitions: RepositorySymbolDefinition[] = params.compatibleDefinitions.filter(
    (definition) =>
      definition.path === params.filePath &&
      (!params.requirePublic || isRustDefinitionPublic(definition)),
  );
  const useRelations = await loadRustGraphUseRelationsForFile({
    filePath: params.filePath,
    filesByPath: params.filesByPath,
    fileLinesByPath: params.fileLinesByPath,
    cache: params.rustUseRelationsByPath,
  });

  for (const relation of useRelations) {
    if (params.requirePublic && !relation.isPublic) {
      continue;
    }

    if (relation.isWildcard) {
      const sourceFilePaths = findRustGraphModuleFilePaths({
        targetModuleSegments: relation.targetModuleSegments,
        filesByPath: params.filesByPath,
        ownerRoot: params.ownerRoot,
      });
      for (const sourceFilePath of sourceFilePaths) {
        matchedDefinitions.push(
          ...(await resolveRustWildcardCompatibleDefinitionsFromSourceFile({
            filePath: sourceFilePath,
            compatibleDefinitions: params.compatibleDefinitions,
            filesByPath: params.filesByPath,
            fileLinesByPath: params.fileLinesByPath,
            rustUseRelationsByPath: params.rustUseRelationsByPath,
            visitedPaths: params.visitedPaths,
            requirePublic: true,
            ownerRoot: params.ownerRoot,
          })),
        );
      }
      continue;
    }

    const directMatches = params.compatibleDefinitions.filter((definition) =>
      doesRustRelationDirectlyTargetDefinition(relation, definition),
    );
    matchedDefinitions.push(...directMatches);
    if (directMatches.length > 0) {
      continue;
    }

    const sourceFilePaths = findRustGraphModuleFilePaths({
      targetModuleSegments: relation.targetModuleSegments,
      filesByPath: params.filesByPath,
      ownerRoot: params.ownerRoot,
    });
    for (const sourceFilePath of sourceFilePaths) {
      matchedDefinitions.push(
        ...(await resolveRustWildcardCompatibleDefinitionsFromSourceFile({
          filePath: sourceFilePath,
          compatibleDefinitions: params.compatibleDefinitions,
          filesByPath: params.filesByPath,
          fileLinesByPath: params.fileLinesByPath,
          rustUseRelationsByPath: params.rustUseRelationsByPath,
          visitedPaths: params.visitedPaths,
          requirePublic: true,
          ownerRoot: params.ownerRoot,
        })),
      );
    }
  }

  return dedupeGraphDefinitions(matchedDefinitions);
}

async function resolveCompatibleDefinitionForTextOccurrence(params: {
  occurrence: {
    path: string;
    line: number;
    column: number;
    usageKind: RepositorySymbolReferenceUsageKind;
  };
  compatibleDefinitions: readonly RepositorySymbolDefinition[];
  filesByPath: ReadonlyMap<string, FileEntry>;
  fileLinesByPath: Map<string, Promise<readonly string[] | null>>;
  loadGoFileContent: (file: FileEntry) => Promise<string | null>;
  goModulePathByRoot: Map<string, Promise<string | null>>;
}): Promise<TextOccurrenceDefinitionResolution | null> {
  const families = [
    ...new Set(
      params.compatibleDefinitions.flatMap((definition) =>
        definition.family ? [definition.family] : [],
      ),
    ),
  ];
  if (families.length !== 1) {
    return null;
  }

  switch (families[0]) {
    case "python":
      return resolveCompatiblePythonDefinitionForTextOccurrence(params);
    case "java":
      return resolveCompatibleJavaDefinitionForTextOccurrence(params);
    case "go":
      return resolveCompatibleGoDefinitionForTextOccurrence(params);
    case "rust":
      return resolveCompatibleRustDefinitionForTextOccurrence(params);
    default:
      return null;
  }
}

async function resolveCompatiblePythonDefinitionForTextOccurrence(params: {
  occurrence: {
    path: string;
    line: number;
    column: number;
    usageKind: RepositorySymbolReferenceUsageKind;
  };
  compatibleDefinitions: readonly RepositorySymbolDefinition[];
  filesByPath: ReadonlyMap<string, FileEntry>;
  fileLinesByPath: Map<string, Promise<readonly string[] | null>>;
}): Promise<TextOccurrenceDefinitionResolution | null> {
  const file = params.filesByPath.get(params.occurrence.path);
  if (!file) {
    return null;
  }

  const lines = await loadDefinitionMappingFileLines(file, params.fileLinesByPath);
  const line = lines?.[params.occurrence.line - 1] ?? "";
  if (!line) {
    return null;
  }

  const filePathSet = new Set(params.filesByPath.keys());
  const importRelationsByPath = new Map<
    string,
    Promise<readonly PythonGraphImportRelation[]>
  >();
  const importRelations = await loadPythonGraphImportRelationsForFile({
    filePath: file.path,
    filesByPath: params.filesByPath,
    fileLinesByPath: params.fileLinesByPath,
    filePathSet,
    cache: importRelationsByPath,
  });
  const symbolStart = params.occurrence.column - 1;
  if (symbolStart < 0) {
    return null;
  }
  const occurrenceLocalName = extractGraphIdentifierAtColumn(
    line,
    params.occurrence.column,
  );

  const matchedDefinitions = dedupeGraphDefinitions([
    ...(await resolvePythonGraphDefinitionsForModuleOccurrence({
      line,
      occurrence: params.occurrence,
      compatibleDefinitions: params.compatibleDefinitions,
      filesByPath: params.filesByPath,
      fileLinesByPath: params.fileLinesByPath,
      filePathSet,
      importRelations,
      importRelationsByPath,
    })),
    ...(await resolvePythonGraphDefinitionsForLocalName({
      filePath: file.path,
      localName: occurrenceLocalName,
      importLine:
        params.occurrence.usageKind === "import"
          ? params.occurrence.line
          : null,
      compatibleDefinitions: params.compatibleDefinitions,
      filesByPath: params.filesByPath,
      fileLinesByPath: params.fileLinesByPath,
      filePathSet,
      importRelationsByPath,
      visited: new Set<string>(),
    })),
  ]);
  if (matchedDefinitions.length === 1) {
    const definition = matchedDefinitions[0] ?? null;
    return definition
      ? createTextOccurrenceDefinitionResolution({
          definition,
          ...resolvePythonTextOccurrenceResolution({
            line,
            occurrence: params.occurrence,
            definition,
            occurrenceLocalName,
            importRelations,
          }),
        })
      : null;
  }

  const stemFallbackDefinition = resolvePythonAliasStemFallbackDefinition({
    localName: occurrenceLocalName,
    compatibleDefinitions: params.compatibleDefinitions,
  });
  return stemFallbackDefinition
    ? createTextOccurrenceDefinitionResolution({
        definition: stemFallbackDefinition,
        resolutionKind:
          occurrenceLocalName &&
          occurrenceLocalName !== stemFallbackDefinition.name
            ? "alias-local"
            : null,
        resolutionDetail:
          occurrenceLocalName &&
          occurrenceLocalName !== stemFallbackDefinition.name
            ? occurrenceLocalName
            : null,
      })
    : null;
}

async function resolvePythonGraphDefinitionsForModuleOccurrence(params: {
  line: string;
  occurrence: {
    path: string;
    line: number;
    column: number;
    usageKind: RepositorySymbolReferenceUsageKind;
  };
  compatibleDefinitions: readonly RepositorySymbolDefinition[];
  filesByPath: ReadonlyMap<string, FileEntry>;
  fileLinesByPath: Map<string, Promise<readonly string[] | null>>;
  filePathSet: ReadonlySet<string>;
  importRelations: readonly PythonGraphImportRelation[];
  importRelationsByPath: Map<string, Promise<readonly PythonGraphImportRelation[]>>;
}): Promise<readonly RepositorySymbolDefinition[]> {
  const symbolStart = params.occurrence.column - 1;
  if (symbolStart < 0) {
    return [];
  }

  const matchedDefinitions: RepositorySymbolDefinition[] = [];
  for (const relation of params.importRelations) {
    if (relation.type !== "module") {
      continue;
    }

    if (
      params.occurrence.usageKind === "import" &&
      relation.line === params.occurrence.line &&
      params.line.slice(
        symbolStart,
        symbolStart + relation.importReferenceName.length,
      ) === relation.importReferenceName
    ) {
      matchedDefinitions.push(
        ...(await resolvePythonWildcardCompatibleDefinitionsFromSourcePath({
          sourcePath: relation.sourcePath,
          compatibleDefinitions: params.compatibleDefinitions,
          filesByPath: params.filesByPath,
          fileLinesByPath: params.fileLinesByPath,
          filePathSet: params.filePathSet,
          importRelationsByPath: params.importRelationsByPath,
          visitedPaths: new Set<string>(),
        })),
      );
    }

    const importedMemberName = extractQualifiedMemberNameAtColumn({
      line: params.line,
      column: params.occurrence.column,
      qualifier: relation.memberReferencePrefix,
    });
    if (!importedMemberName) {
      continue;
    }

    matchedDefinitions.push(
      ...(await resolvePythonGraphDefinitionsForImportedName({
        filePath: relation.sourcePath,
        importedName: importedMemberName,
        compatibleDefinitions: params.compatibleDefinitions,
        filesByPath: params.filesByPath,
        fileLinesByPath: params.fileLinesByPath,
        filePathSet: params.filePathSet,
        importRelationsByPath: params.importRelationsByPath,
        visited: new Set<string>(),
      })),
    );
  }

  return dedupeGraphDefinitions(matchedDefinitions);
}

async function resolveCompatibleJavaDefinitionForTextOccurrence(params: {
  occurrence: {
    path: string;
    line: number;
    column: number;
    usageKind: RepositorySymbolReferenceUsageKind;
  };
  compatibleDefinitions: readonly RepositorySymbolDefinition[];
  filesByPath: ReadonlyMap<string, FileEntry>;
  fileLinesByPath: Map<string, Promise<readonly string[] | null>>;
}): Promise<TextOccurrenceDefinitionResolution | null> {
  const file = params.filesByPath.get(params.occurrence.path);
  if (!file) {
    return null;
  }

  const lines = await loadDefinitionMappingFileLines(file, params.fileLinesByPath);
  const line = lines?.[params.occurrence.line - 1] ?? "";
  if (!line) {
    return null;
  }

  const importRelations = collectJavaGraphImportRelations(lines ?? []);
  const staticImportResolution =
    resolveJavaStaticImportOccurrenceResolution({
      line,
      occurrence: params.occurrence,
      compatibleDefinitions: params.compatibleDefinitions,
      importRelations,
    });
  if (staticImportResolution) {
    return staticImportResolution;
  }

  let matchedDefinitions = params.compatibleDefinitions.filter((definition) =>
    doesJavaOccurrenceMatchDefinition({
      line,
      symbolName: definition.name,
      symbolColumn: params.occurrence.column,
      definition,
    }),
  );
  let callArityResolution:
    | {
        parameterCount: number;
      }
    | null = null;
  if (
    params.occurrence.usageKind === "call" &&
    matchedDefinitions.length > 1 &&
    matchedDefinitions.every((definition) => definition.kind === "function")
  ) {
    const invocationArgumentCount = extractJavaInvocationArgumentCount({
      line,
      symbolName: matchedDefinitions[0]?.name ?? "",
      symbolColumn: params.occurrence.column,
    });
    if (invocationArgumentCount !== null) {
      const arityMatchedDefinitions = matchedDefinitions.filter(
        (definition) =>
          extractJavaDefinitionParameterCount(definition.signature) ===
          invocationArgumentCount,
      );
      if (arityMatchedDefinitions.length > 0) {
        matchedDefinitions = arityMatchedDefinitions;
        callArityResolution = {
          parameterCount: invocationArgumentCount,
        };
      }
    }
  }
  if (matchedDefinitions.length !== 1) {
    return null;
  }

  const definition = matchedDefinitions[0] ?? null;
  return definition
    ? createTextOccurrenceDefinitionResolution({
        definition,
        ...(callArityResolution
          ? {
              resolutionKind: "call-arity" as const,
              resolutionDetail: buildJavaCallArityResolutionDetail({
                definition,
                parameterCount: callArityResolution.parameterCount,
              }),
            }
          : resolveJavaTextOccurrenceResolution({
              lines: lines ?? [],
              line,
              occurrence: params.occurrence,
              definition,
              symbolColumn: params.occurrence.column,
            })),
      })
    : null;
}

async function resolveCompatibleGoDefinitionForTextOccurrence(params: {
  occurrence: {
    path: string;
    line: number;
    column: number;
    usageKind: RepositorySymbolReferenceUsageKind;
  };
  compatibleDefinitions: readonly RepositorySymbolDefinition[];
  filesByPath: ReadonlyMap<string, FileEntry>;
  fileLinesByPath: Map<string, Promise<readonly string[] | null>>;
  loadGoFileContent: (file: FileEntry) => Promise<string | null>;
  goModulePathByRoot: Map<string, Promise<string | null>>;
}): Promise<TextOccurrenceDefinitionResolution | null> {
  const file = params.filesByPath.get(params.occurrence.path);
  if (!file) {
    return null;
  }

  const lines = await loadDefinitionMappingFileLines(file, params.fileLinesByPath);
  const line = lines?.[params.occurrence.line - 1] ?? "";
  if (!line) {
    return null;
  }

  const importRelations = collectGoImportRelations((lines ?? []).join("\n"));
  if (params.occurrence.usageKind === "import") {
    const importMatchedDefinitions = (
      await Promise.all(
        params.compatibleDefinitions.map(async (definition) => {
          const importPathCandidates = await loadGoDefinitionImportPathCandidates({
            definition,
            filesByPath: params.filesByPath,
            loadGoFileContent: params.loadGoFileContent,
            goModulePathByRoot: params.goModulePathByRoot,
          });
          for (const relation of importRelations) {
            const importToken = relation.isDotImport || relation.isBlankImport
              ? relation.importPath
              : relation.localName;
            const symbolStart = params.occurrence.column - 1;
            if (
              symbolStart < 0 ||
              line.slice(symbolStart, symbolStart + importToken.length) !==
                importToken ||
              !importPathCandidates.has(relation.importPath)
            ) {
              continue;
            }

            return createTextOccurrenceDefinitionResolution({
              definition,
              resolutionKind: relation.isDotImport ? "wildcard" : "import-path",
              resolutionDetail: formatGoImportResolutionDetail(relation),
            });
          }

          return null;
        }),
      )
    ).filter(
      (
        resolution,
      ): resolution is TextOccurrenceDefinitionResolution => resolution !== null,
    );
    return importMatchedDefinitions.length === 1
      ? importMatchedDefinitions[0] ?? null
      : null;
  }

  const symbolStart = params.occurrence.column - 1;
  if (symbolStart < 0) {
    return null;
  }

  const symbolName = params.compatibleDefinitions[0]?.name ?? "";
  if (
    line.slice(symbolStart, symbolStart + symbolName.length) !== symbolName
  ) {
    return null;
  }

  const linePrefix = line.slice(0, symbolStart);
  const directPackageMatches = (
    await Promise.all(
      params.compatibleDefinitions.map(async (definition) => {
        const packageName = await loadGoDefinitionPackageName(definition, params.filesByPath);
        return packageName &&
          doesQualifiedLinePrefixMatch(linePrefix, [packageName])
          ? createTextOccurrenceDefinitionResolution({
              definition,
              resolutionKind: "qualified",
              resolutionDetail: packageName,
            })
          : null;
      }),
    )
  ).filter(
    (
      resolution,
    ): resolution is TextOccurrenceDefinitionResolution => resolution !== null,
  );
  if (directPackageMatches.length === 1) {
    return directPackageMatches[0] ?? null;
  }

  if (importRelations.length > 0) {
    const importQualifiedMatches = (
      await Promise.all(
        params.compatibleDefinitions.map(async (definition) => {
          const importPathCandidates = await loadGoDefinitionImportPathCandidates({
            definition,
            filesByPath: params.filesByPath,
            loadGoFileContent: params.loadGoFileContent,
            goModulePathByRoot: params.goModulePathByRoot,
          });
          for (const relation of importRelations) {
            if (
              relation.isDotImport ||
              relation.isBlankImport ||
              !doesQualifiedLinePrefixMatch(linePrefix, [relation.localName]) ||
              !importPathCandidates.has(relation.importPath)
            ) {
              continue;
            }

            return createTextOccurrenceDefinitionResolution({
              definition,
              resolutionKind: "qualified",
              resolutionDetail: relation.localName,
            });
          }

          return null;
        }),
      )
    ).filter(
      (
        resolution,
      ): resolution is TextOccurrenceDefinitionResolution => resolution !== null,
    );
    if (importQualifiedMatches.length === 1) {
      return importQualifiedMatches[0] ?? null;
    }

    const dotImportRelation =
      importRelations.find((relation) => relation.isDotImport) ?? null;
    const dotImportMatches = (
      await Promise.all(
        params.compatibleDefinitions.map(async (definition) => {
          if (!dotImportRelation) {
            return null;
          }
          const importPathCandidates = await loadGoDefinitionImportPathCandidates({
            definition,
            filesByPath: params.filesByPath,
            loadGoFileContent: params.loadGoFileContent,
            goModulePathByRoot: params.goModulePathByRoot,
          });
          return importPathCandidates.has(dotImportRelation.importPath)
            ? createTextOccurrenceDefinitionResolution({
                definition,
                resolutionKind: "wildcard",
                resolutionDetail: formatGoImportResolutionDetail(dotImportRelation),
              })
            : null;
        }),
      )
    ).filter(
      (
        resolution,
      ): resolution is TextOccurrenceDefinitionResolution => resolution !== null,
    );
    if (dotImportMatches.length === 1) {
      return dotImportMatches[0] ?? null;
    }
  }

  const filePackageName = collectGoPackageName(lines ?? []);
  if (!filePackageName) {
    return null;
  }

  const samePackageMatches = (
    await Promise.all(
      params.compatibleDefinitions.map(async (definition) => {
        const packageName = await loadGoDefinitionPackageName(
          definition,
          params.filesByPath,
        );
        return packageName === filePackageName
          ? createTextOccurrenceDefinitionResolution({
              definition,
              resolutionKind: "same-package",
              resolutionDetail: packageName,
            })
          : null;
      }),
    )
  ).filter(
    (
      resolution,
    ): resolution is TextOccurrenceDefinitionResolution => resolution !== null,
  );
  return samePackageMatches.length === 1
    ? samePackageMatches[0] ?? null
    : null;
}

async function resolveCompatibleRustDefinitionForTextOccurrence(params: {
  occurrence: {
    path: string;
    line: number;
    column: number;
    usageKind: RepositorySymbolReferenceUsageKind;
  };
  compatibleDefinitions: readonly RepositorySymbolDefinition[];
  filesByPath: ReadonlyMap<string, FileEntry>;
  fileLinesByPath: Map<string, Promise<readonly string[] | null>>;
}): Promise<TextOccurrenceDefinitionResolution | null> {
  const file = params.filesByPath.get(params.occurrence.path);
  if (!file) {
    return null;
  }

  const lines = await loadDefinitionMappingFileLines(file, params.fileLinesByPath);
  const line = lines?.[params.occurrence.line - 1] ?? "";
  if (!line) {
    return null;
  }

  const sanitizedLines = lines ?? [];
  const currentModuleSegments = getRustModuleSegmentsForGraphFilePath(file.path);
  if (!currentModuleSegments) {
    return null;
  }

  const rustUseRelationsByPath = new Map<
    string,
    Promise<readonly RustGraphUseRelation[]>
  >();
  const useRelations = await loadRustGraphUseRelationsForFile({
    filePath: file.path,
    filesByPath: params.filesByPath,
    fileLinesByPath: params.fileLinesByPath,
    cache: rustUseRelationsByPath,
  });
  const lineRelations = useRelations.filter(
    (relation) => relation.line === params.occurrence.line,
  );
  const symbolStart = params.occurrence.column - 1;
  if (symbolStart < 0) {
    return null;
  }
  const occurrenceLocalName = extractGraphIdentifierAtColumn(
    line,
    params.occurrence.column,
  );
  if (params.occurrence.usageKind === "import") {
    const matchedDefinitions = dedupeGraphDefinitions([
      ...params.compatibleDefinitions.filter((definition) =>
        lineRelations.some(
          (relation) =>
            !relation.isWildcard &&
            line.slice(symbolStart, symbolStart + relation.localName.length) ===
              relation.localName &&
            doesRustRelationTargetDefinition(relation, definition),
        ),
      ),
      ...(await resolveRustGraphDefinitionsForLocalName({
        filePath: file.path,
        localName: occurrenceLocalName,
        importLine: params.occurrence.line,
        compatibleDefinitions: params.compatibleDefinitions,
        filesByPath: params.filesByPath,
        fileLinesByPath: params.fileLinesByPath,
        rustUseRelationsByPath,
        visited: new Set<string>(),
        requirePublic: false,
      })),
    ]);
    if (matchedDefinitions.length !== 1) {
      return null;
    }

    const definition = matchedDefinitions[0] ?? null;
    return definition
      ? createTextOccurrenceDefinitionResolution({
          definition,
          ...resolveRustTextOccurrenceResolution({
            line,
            definition,
            occurrence: params.occurrence,
            occurrenceLocalName,
            currentModuleSegments,
            useRelations,
          }),
        })
      : null;
  }

  const matchedDefinitions = dedupeGraphDefinitions([
    ...params.compatibleDefinitions.filter((definition) =>
      doesRustOccurrenceMatchDefinition({
        line,
        symbolName: definition.name,
        symbolColumn: params.occurrence.column,
        currentModuleSegments,
        targetModuleSegments:
          getRustModuleSegmentsForGraphFilePath(definition.path) ?? [],
        useRelations,
      }),
    ),
    ...(await resolveRustGraphDefinitionsForModuleOccurrence({
      line,
      filePath: file.path,
      occurrence: params.occurrence,
      localName: occurrenceLocalName,
      compatibleDefinitions: params.compatibleDefinitions,
      filesByPath: params.filesByPath,
      fileLinesByPath: params.fileLinesByPath,
      rustUseRelationsByPath,
      currentModuleSegments,
    })),
    ...(await resolveRustGraphDefinitionsForLocalName({
      filePath: file.path,
      localName: occurrenceLocalName,
      importLine: null,
      compatibleDefinitions: params.compatibleDefinitions,
      filesByPath: params.filesByPath,
      fileLinesByPath: params.fileLinesByPath,
      rustUseRelationsByPath,
      visited: new Set<string>(),
      requirePublic: false,
    })),
  ]);
  if (matchedDefinitions.length !== 1) {
    return null;
  }

  const definition = matchedDefinitions[0] ?? null;
  return definition
    ? createTextOccurrenceDefinitionResolution({
        definition,
        ...resolveRustTextOccurrenceResolution({
          line,
          definition,
          occurrence: params.occurrence,
          occurrenceLocalName,
          currentModuleSegments,
          useRelations,
        }),
      })
      : null;
}

async function resolveRustGraphDefinitionsForModuleOccurrence(params: {
  line: string;
  filePath: string;
  occurrence: {
    line: number;
    column: number;
    usageKind: RepositorySymbolReferenceUsageKind;
  };
  localName: string | null;
  compatibleDefinitions: readonly RepositorySymbolDefinition[];
  filesByPath: ReadonlyMap<string, FileEntry>;
  fileLinesByPath: Map<string, Promise<readonly string[] | null>>;
  rustUseRelationsByPath: Map<string, Promise<readonly RustGraphUseRelation[]>>;
  currentModuleSegments: readonly string[];
}): Promise<readonly RepositorySymbolDefinition[]> {
  if (!params.localName) {
    return [];
  }

  const symbolStart = params.occurrence.column - 1;
  if (symbolStart <= 0) {
    return [];
  }

  const linePrefix = params.line.slice(0, symbolStart);
  const ownerRoot =
    params.compatibleDefinitions[0]?.root ??
    inferGraphOwnerRootFromPath(params.filePath);
  const matchedDefinitions: RepositorySymbolDefinition[] = [];
  const useRelations = await loadRustGraphUseRelationsForFile({
    filePath: params.filePath,
    filesByPath: params.filesByPath,
    fileLinesByPath: params.fileLinesByPath,
    cache: params.rustUseRelationsByPath,
  });

  for (const relation of useRelations) {
    if (
      relation.isWildcard ||
      !doesRustLinePrefixMatchPath(linePrefix, relation.localName)
    ) {
      continue;
    }

    for (const targetModuleSegments of resolveRustGraphRelationModuleTargets(
      relation,
    )) {
      const importSourceFilePaths = findRustGraphModuleFilePaths({
        targetModuleSegments,
        filesByPath: params.filesByPath,
        ownerRoot,
      });
      for (const importSourceFilePath of importSourceFilePaths) {
        matchedDefinitions.push(
          ...(await resolveRustGraphDefinitionsForLocalName({
            filePath: importSourceFilePath,
            localName: params.localName,
            importLine: null,
            compatibleDefinitions: params.compatibleDefinitions,
            filesByPath: params.filesByPath,
            fileLinesByPath: params.fileLinesByPath,
            rustUseRelationsByPath: params.rustUseRelationsByPath,
            visited: new Set([`${importSourceFilePath}\0${params.localName}`]),
            requirePublic: true,
          })),
        );
      }
    }
  }

  for (const file of params.filesByPath.values()) {
    if (
      !file.path.endsWith(".rs") ||
      file.path === params.filePath ||
      (ownerRoot && !isFilePathWithinGraphOwnerRoot(file.path, ownerRoot))
    ) {
      continue;
    }

    const targetModuleSegments = getRustModuleSegmentsForGraphFilePath(file.path);
    if (
      !targetModuleSegments ||
      !buildQualifiedRustGraphReferencePaths({
        currentModuleSegments: params.currentModuleSegments,
        targetModuleSegments,
      }).some((pathPrefix) => doesRustLinePrefixMatchPath(linePrefix, pathPrefix))
    ) {
      continue;
    }

    matchedDefinitions.push(
      ...(await resolveRustGraphDefinitionsForLocalName({
        filePath: file.path,
        localName: params.localName,
        importLine: null,
        compatibleDefinitions: params.compatibleDefinitions,
        filesByPath: params.filesByPath,
        fileLinesByPath: params.fileLinesByPath,
        rustUseRelationsByPath: params.rustUseRelationsByPath,
        visited: new Set([`${file.path}\0${params.localName}`]),
        requirePublic: true,
      })),
    );
  }

  return dedupeGraphDefinitions(matchedDefinitions);
}

async function loadPythonGraphImportRelationsForFile(params: {
  filePath: string;
  filesByPath: ReadonlyMap<string, FileEntry>;
  fileLinesByPath: Map<string, Promise<readonly string[] | null>>;
  filePathSet: ReadonlySet<string>;
  cache: Map<string, Promise<readonly PythonGraphImportRelation[]>>;
}): Promise<readonly PythonGraphImportRelation[]> {
  const cached = params.cache.get(params.filePath);
  if (cached) {
    return cached;
  }

  const relationsPromise = (async () => {
    const file = params.filesByPath.get(params.filePath);
    if (!file) {
      return [] as const;
    }

    const lines =
      (await loadDefinitionMappingFileLines(file, params.fileLinesByPath)) ?? [];
    return collectPythonGraphImportAliasRelations({
      lines,
      fromPath: file.path,
      filePathSet: params.filePathSet,
    });
  })();
  params.cache.set(params.filePath, relationsPromise);
  return relationsPromise;
}

async function resolvePythonGraphDefinitionsForLocalName(params: {
  filePath: string;
  localName: string | null;
  importLine: number | null;
  compatibleDefinitions: readonly RepositorySymbolDefinition[];
  filesByPath: ReadonlyMap<string, FileEntry>;
  fileLinesByPath: Map<string, Promise<readonly string[] | null>>;
  filePathSet: ReadonlySet<string>;
  importRelationsByPath: Map<string, Promise<readonly PythonGraphImportRelation[]>>;
  visited: Set<string>;
}): Promise<readonly RepositorySymbolDefinition[]> {
  const relations = await loadPythonGraphImportRelationsForFile({
    filePath: params.filePath,
    filesByPath: params.filesByPath,
    fileLinesByPath: params.fileLinesByPath,
    filePathSet: params.filePathSet,
    cache: params.importRelationsByPath,
  });
  const matchedDefinitions: RepositorySymbolDefinition[] = [];
  if (!params.localName) {
    return matchedDefinitions;
  }

  for (const relation of relations) {
    if (
      params.importLine !== null &&
      relation.line !== params.importLine
    ) {
      continue;
    }

    if (relation.type === "module") {
      continue;
    }

    if (relation.type === "named" && relation.localName !== params.localName) {
      continue;
    }

    if (relation.type === "wildcard") {
      const directMatches = params.compatibleDefinitions.filter(
        (definition) =>
          definition.name === params.localName &&
          relation.sourcePath === definition.path,
      );
      matchedDefinitions.push(...directMatches);
      if (directMatches.length > 0) {
        continue;
      }

      const visitKey = `${relation.sourcePath}\0*\0${params.localName}`;
      if (params.visited.has(visitKey)) {
        continue;
      }
      params.visited.add(visitKey);
      matchedDefinitions.push(
        ...(await resolvePythonGraphDefinitionsForImportedName({
          filePath: relation.sourcePath,
          importedName: params.localName,
          compatibleDefinitions: params.compatibleDefinitions,
          filesByPath: params.filesByPath,
          fileLinesByPath: params.fileLinesByPath,
          filePathSet: params.filePathSet,
          importRelationsByPath: params.importRelationsByPath,
          visited: params.visited,
        })),
      );
      continue;
    }

    const directMatches = params.compatibleDefinitions.filter(
      (definition) =>
        relation.importedName === definition.name &&
        relation.sourcePath === definition.path,
    );
    matchedDefinitions.push(...directMatches);
    if (directMatches.length > 0) {
      continue;
    }

    const visitKey = `${relation.sourcePath}\0${relation.importedName}`;
    if (params.visited.has(visitKey)) {
      continue;
    }
    params.visited.add(visitKey);
    matchedDefinitions.push(
      ...(await resolvePythonGraphDefinitionsForImportedName({
        filePath: relation.sourcePath,
        importedName: relation.importedName,
        compatibleDefinitions: params.compatibleDefinitions,
        filesByPath: params.filesByPath,
        fileLinesByPath: params.fileLinesByPath,
        filePathSet: params.filePathSet,
        importRelationsByPath: params.importRelationsByPath,
        visited: params.visited,
      })),
    );
  }

  return dedupeGraphDefinitions(matchedDefinitions);
}

async function resolvePythonGraphDefinitionsForImportedName(params: {
  filePath: string;
  importedName: string;
  compatibleDefinitions: readonly RepositorySymbolDefinition[];
  filesByPath: ReadonlyMap<string, FileEntry>;
  fileLinesByPath: Map<string, Promise<readonly string[] | null>>;
  filePathSet: ReadonlySet<string>;
  importRelationsByPath: Map<string, Promise<readonly PythonGraphImportRelation[]>>;
  visited: Set<string>;
}): Promise<readonly RepositorySymbolDefinition[]> {
  return resolvePythonGraphDefinitionsForLocalName({
    filePath: params.filePath,
    localName: params.importedName,
    importLine: null,
    compatibleDefinitions: params.compatibleDefinitions,
    filesByPath: params.filesByPath,
    fileLinesByPath: params.fileLinesByPath,
    filePathSet: params.filePathSet,
    importRelationsByPath: params.importRelationsByPath,
    visited: params.visited,
  });
}

async function resolvePythonGraphModuleMemberNamesForDefinition(params: {
  filePath: string;
  definition: RepositorySymbolDefinition;
  filesByPath: ReadonlyMap<string, FileEntry>;
  fileLinesByPath: Map<string, Promise<readonly string[] | null>>;
  filePathSet: ReadonlySet<string>;
  importRelationsByPath: Map<string, Promise<readonly PythonGraphImportRelation[]>>;
  visited: Set<string>;
}): Promise<readonly string[]> {
  const visitKey = `${params.filePath}\0${params.definition.path}\0${params.definition.line}`;
  if (params.visited.has(visitKey)) {
    return [];
  }
  params.visited.add(visitKey);

  const localNames = new Set<string>();
  if (params.definition.path === params.filePath) {
    localNames.add(params.definition.name);
  }

  const relations = await loadPythonGraphImportRelationsForFile({
    filePath: params.filePath,
    filesByPath: params.filesByPath,
    fileLinesByPath: params.fileLinesByPath,
    filePathSet: params.filePathSet,
    cache: params.importRelationsByPath,
  });
  for (const relation of relations) {
    if (relation.type === "module") {
      continue;
    }

    if (relation.type === "wildcard") {
      const wildcardNames = await resolvePythonGraphModuleMemberNamesForDefinition({
        filePath: relation.sourcePath,
        definition: params.definition,
        filesByPath: params.filesByPath,
        fileLinesByPath: params.fileLinesByPath,
        filePathSet: params.filePathSet,
        importRelationsByPath: params.importRelationsByPath,
        visited: params.visited,
      });
      for (const localName of wildcardNames) {
        localNames.add(localName);
      }
      continue;
    }

    if (
      relation.importedName === params.definition.name &&
      relation.sourcePath === params.definition.path
    ) {
      localNames.add(relation.localName);
      continue;
    }

    const relationDefinitions = await resolvePythonGraphDefinitionsForImportedName({
      filePath: relation.sourcePath,
      importedName: relation.importedName,
      compatibleDefinitions: [params.definition],
      filesByPath: params.filesByPath,
      fileLinesByPath: params.fileLinesByPath,
      filePathSet: params.filePathSet,
      importRelationsByPath: params.importRelationsByPath,
      visited: new Set<string>(),
    });
    if (
      relationDefinitions.some(
        (definition) =>
          definition.path === params.definition.path &&
          definition.line === params.definition.line &&
          definition.kind === params.definition.kind &&
          definition.name === params.definition.name,
      )
    ) {
      localNames.add(relation.localName);
    }
  }

  return Object.freeze([...localNames].sort());
}

async function loadRustGraphUseRelationsForFile(params: {
  filePath: string;
  filesByPath: ReadonlyMap<string, FileEntry>;
  fileLinesByPath: Map<string, Promise<readonly string[] | null>>;
  cache: Map<string, Promise<readonly RustGraphUseRelation[]>>;
}): Promise<readonly RustGraphUseRelation[]> {
  const cached = params.cache.get(params.filePath);
  if (cached) {
    return cached;
  }

  const relationsPromise = (async () => {
    const file = params.filesByPath.get(params.filePath);
    if (!file) {
      return [] as const;
    }

    const lines =
      (await loadDefinitionMappingFileLines(file, params.fileLinesByPath)) ?? [];
    return collectRustUseGraphRelations({
      lines,
      filePath: file.path,
    });
  })();
  params.cache.set(params.filePath, relationsPromise);
  return relationsPromise;
}

async function resolveRustGraphDefinitionsForLocalName(params: {
  filePath: string;
  localName: string | null;
  importLine: number | null;
  compatibleDefinitions: readonly RepositorySymbolDefinition[];
  filesByPath: ReadonlyMap<string, FileEntry>;
  fileLinesByPath: Map<string, Promise<readonly string[] | null>>;
  rustUseRelationsByPath: Map<string, Promise<readonly RustGraphUseRelation[]>>;
  visited: Set<string>;
  requirePublic: boolean;
}): Promise<readonly RepositorySymbolDefinition[]> {
  const relations = await loadRustGraphUseRelationsForFile({
    filePath: params.filePath,
    filesByPath: params.filesByPath,
    fileLinesByPath: params.fileLinesByPath,
    cache: params.rustUseRelationsByPath,
  });
  const matchedDefinitions: RepositorySymbolDefinition[] = [];
  if (!params.localName) {
    return matchedDefinitions;
  }
  const ownerRoot =
    params.compatibleDefinitions[0]?.root ??
    inferGraphOwnerRootFromPath(params.filePath);

  for (const relation of relations) {
    if (
      params.importLine !== null &&
      relation.line !== params.importLine
    ) {
      continue;
    }
    if (params.requirePublic && !relation.isPublic) {
      continue;
    }

    if (!relation.isWildcard && relation.localName !== params.localName) {
      continue;
    }

    if (relation.isWildcard) {
      const directWildcardMatches = params.compatibleDefinitions.filter(
        (definition) => definition.name === params.localName,
      ).filter((definition) =>
        doesRustRelationTargetDefinition(relation, definition),
      );
      matchedDefinitions.push(...directWildcardMatches);
      if (directWildcardMatches.length > 0) {
        continue;
      }
    }

    const directMatches = params.compatibleDefinitions.filter((definition) =>
      doesRustRelationDirectlyTargetDefinition(relation, definition),
    );
    matchedDefinitions.push(...directMatches);
    if (directMatches.length > 0) {
      continue;
    }

    const importSourceFilePaths = findRustGraphModuleFilePaths({
      targetModuleSegments: relation.targetModuleSegments,
      filesByPath: params.filesByPath,
      ownerRoot,
    });
    for (const importSourceFilePath of importSourceFilePaths) {
      const nextImportedName =
        relation.isWildcard ? params.localName : relation.importedName;
      const visitKey = `${importSourceFilePath}\0${nextImportedName}`;
      if (params.visited.has(visitKey)) {
        continue;
      }
      params.visited.add(visitKey);
      matchedDefinitions.push(
        ...(await resolveRustGraphDefinitionsForLocalName({
          filePath: importSourceFilePath,
          localName: nextImportedName,
          importLine: null,
          compatibleDefinitions: params.compatibleDefinitions,
          filesByPath: params.filesByPath,
          fileLinesByPath: params.fileLinesByPath,
          rustUseRelationsByPath: params.rustUseRelationsByPath,
          visited: params.visited,
          requirePublic: true,
        })),
      );
    }
  }

  return dedupeGraphDefinitions(matchedDefinitions);
}

function resolveRustGraphRelationModuleTargets(
  relation: RustGraphUseRelation,
): readonly (readonly string[])[] {
  if (relation.importedName === "self") {
    return Object.freeze([relation.targetModuleSegments]);
  }

  if (relation.localName !== relation.importedName) {
    return Object.freeze([relation.targetModuleSegments]);
  }

  return Object.freeze([
    Object.freeze([
      ...relation.targetModuleSegments,
      relation.importedName,
    ]),
  ]);
}

function doesRustRelationDirectlyTargetDefinition(
  relation: RustGraphUseRelation,
  definition: RepositorySymbolDefinition,
): boolean {
  const targetModuleSegments = getRustModuleSegmentsForGraphFilePath(definition.path);
  if (!targetModuleSegments) {
    return false;
  }

  const targetModuleKey = createRustGraphModuleSegmentsKey(targetModuleSegments);
  if (
    createRustGraphModuleSegmentsKey(relation.targetModuleSegments) ===
    createRustGraphModuleSegmentsKey([...targetModuleSegments, definition.name])
  ) {
    return true;
  }

  return (
    createRustGraphModuleSegmentsKey(relation.targetModuleSegments) ===
      targetModuleKey && relation.importedName === definition.name
  );
}

function findRustGraphModuleFilePaths(params: {
  targetModuleSegments: readonly string[];
  filesByPath: ReadonlyMap<string, FileEntry>;
  ownerRoot: string | null;
}): readonly string[] {
  const matchedPaths: string[] = [];
  const targetModuleKey = createRustGraphModuleSegmentsKey(params.targetModuleSegments);

  for (const file of params.filesByPath.values()) {
    if (!file.path.endsWith(".rs")) {
      continue;
    }
    if (
      params.ownerRoot &&
      !isFilePathWithinGraphOwnerRoot(file.path, params.ownerRoot)
    ) {
      continue;
    }
    const moduleSegments = getRustModuleSegmentsForGraphFilePath(file.path);
    if (
      moduleSegments &&
      createRustGraphModuleSegmentsKey(moduleSegments) === targetModuleKey
    ) {
      matchedPaths.push(file.path);
    }
  }

  return Object.freeze(matchedPaths);
}

function inferGraphOwnerRootFromPath(path: string): string | null {
  const normalizedPath = path.replace(/\\/g, "/");
  const srcMarkerIndex = normalizedPath.indexOf("/src/");
  return srcMarkerIndex > 0 ? normalizedPath.slice(0, srcMarkerIndex) : null;
}

function inferPythonGraphOwnerRootFromPath(path: string): string | null {
  const normalizedPath = path.replace(/\\/g, "/");
  const srcMarker = "/src/";
  const srcMarkerIndex = normalizedPath.indexOf(srcMarker);
  if (srcMarkerIndex >= 0) {
    return normalizedPath.slice(0, srcMarkerIndex + "/src".length);
  }

  if (normalizedPath.startsWith("src/")) {
    return "src";
  }

  return inferGraphOwnerRootFromPath(path);
}

function isRustDefinitionPublic(
  definition: RepositorySymbolDefinition,
): boolean {
  return /^\s*pub\b/.test(definition.signature);
}

function isFilePathWithinGraphOwnerRoot(path: string, ownerRoot: string): boolean {
  if (ownerRoot === ".") {
    return true;
  }

  return path === ownerRoot || path.startsWith(`${ownerRoot}/`);
}

function dedupeGraphDefinitions(
  definitions: readonly RepositorySymbolDefinition[],
): readonly RepositorySymbolDefinition[] {
  const uniqueDefinitions = new Map<string, RepositorySymbolDefinition>();
  for (const definition of definitions) {
    uniqueDefinitions.set(createDefinitionLookupKey(definition), definition);
  }
  return Object.freeze([...uniqueDefinitions.values()]);
}

async function loadDefinitionMappingFileLines(
  file: FileEntry,
  cache: Map<string, Promise<readonly string[] | null>>,
): Promise<readonly string[] | null> {
  const cached = cache.get(file.path);
  if (cached) {
    return cached;
  }

  const linesPromise = readFile(file.absolutePath, "utf8")
    .then((content) => Object.freeze(content.split(/\r?\n/)) as readonly string[])
    .catch(() => null);
  cache.set(file.path, linesPromise);
  return linesPromise;
}

function doesJavaOccurrenceMatchDefinition(params: {
  line: string;
  symbolName: string;
  symbolColumn: number;
  definition: RepositorySymbolDefinition;
}): boolean {
  const symbolStart = params.symbolColumn - 1;
  if (symbolStart < 0) {
    return false;
  }

  const symbolText = params.line.slice(
    symbolStart,
    symbolStart + params.symbolName.length,
  );
  if (symbolText !== params.symbolName) {
    return false;
  }

  const linePrefix = params.line.slice(0, symbolStart);
  if (isJavaTypeLikeKind(params.definition.kind)) {
    const packageName = inferJavaPackageNameFromPath(params.definition.path);
    return packageName
      ? doesJavaLinePrefixMatchQualifiedSegments(
          linePrefix,
          packageName.split("."),
        )
      : false;
  }

  if (isJavaMemberLikeKind(params.definition.kind)) {
    const ownerTypeName = resolveJavaOwnerTypeNameFromPath(params.definition.path);
    if (!ownerTypeName) {
      return false;
    }

    const packageName = inferJavaPackageNameFromPath(params.definition.path);
    const fullyQualifiedOwnerMatch = packageName
      ? doesJavaLinePrefixMatchQualifiedSegments(linePrefix, [
          ...packageName.split("."),
          ownerTypeName,
        ])
      : false;
    if (fullyQualifiedOwnerMatch) {
      return true;
    }

    if (hasQualifiedJavaOwnerTypePrefix(linePrefix, ownerTypeName)) {
      return false;
    }

    return doesJavaLinePrefixMatchQualifiedSegments(linePrefix, [ownerTypeName]);
  }

  return false;
}

function extractJavaInvocationArgumentCount(params: {
  line: string;
  symbolName: string;
  symbolColumn: number;
}): number | null {
  const symbolStart = params.symbolColumn - 1;
  if (symbolStart < 0 || !params.symbolName) {
    return null;
  }

  const symbolText = params.line.slice(
    symbolStart,
    symbolStart + params.symbolName.length,
  );
  if (symbolText !== params.symbolName) {
    return null;
  }

  let index = symbolStart + params.symbolName.length;
  while (index < params.line.length && /\s/.test(params.line[index] ?? "")) {
    index += 1;
  }
  if ((params.line[index] ?? "") !== "(") {
    return null;
  }

  index += 1;
  let argumentCount = 0;
  let hasToken = false;
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let angleDepth = 0;
  let inString: `"` | `'` | null = null;

  for (; index < params.line.length; index += 1) {
    const char = params.line[index] ?? "";
    if (inString) {
      if (char === "\\") {
        index += 1;
        continue;
      }
      if (char === inString) {
        inString = null;
      }
      hasToken = true;
      continue;
    }

    if (char === '"' || char === "'") {
      inString = char;
      hasToken = true;
      continue;
    }

    if (char === "(") {
      parenDepth += 1;
      hasToken = true;
      continue;
    }
    if (char === ")") {
      if (
        parenDepth === 0 &&
        bracketDepth === 0 &&
        braceDepth === 0 &&
        angleDepth === 0
      ) {
        return hasToken ? argumentCount + 1 : 0;
      }
      parenDepth = Math.max(0, parenDepth - 1);
      hasToken = true;
      continue;
    }
    if (char === "[") {
      bracketDepth += 1;
      hasToken = true;
      continue;
    }
    if (char === "]") {
      bracketDepth = Math.max(0, bracketDepth - 1);
      hasToken = true;
      continue;
    }
    if (char === "{") {
      braceDepth += 1;
      hasToken = true;
      continue;
    }
    if (char === "}") {
      braceDepth = Math.max(0, braceDepth - 1);
      hasToken = true;
      continue;
    }
    if (char === "<") {
      angleDepth += 1;
      hasToken = true;
      continue;
    }
    if (char === ">") {
      angleDepth = Math.max(0, angleDepth - 1);
      hasToken = true;
      continue;
    }

    if (
      char === "," &&
      parenDepth === 0 &&
      bracketDepth === 0 &&
      braceDepth === 0 &&
      angleDepth === 0
    ) {
      argumentCount += 1;
      hasToken = false;
      continue;
    }

    if (!/\s/.test(char)) {
      hasToken = true;
    }
  }

  return null;
}

function extractJavaDefinitionParameterCount(signature: string): number | null {
  const openParenIndex = signature.indexOf("(");
  if (openParenIndex < 0) {
    return null;
  }

  let depth = 0;
  let parameters = "";
  for (let index = openParenIndex + 1; index < signature.length; index += 1) {
    const char = signature[index] ?? "";
    if (char === "(") {
      depth += 1;
      parameters += char;
      continue;
    }
    if (char === ")") {
      if (depth === 0) {
        return countJavaTopLevelCommaSegments(parameters);
      }
      depth -= 1;
      parameters += char;
      continue;
    }
    parameters += char;
  }

  return null;
}

function countJavaTopLevelCommaSegments(value: string): number {
  if (value.trim().length === 0) {
    return 0;
  }

  let segmentCount = 1;
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let angleDepth = 0;
  let inString: `"` | `'` | null = null;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index] ?? "";
    if (inString) {
      if (char === "\\") {
        index += 1;
        continue;
      }
      if (char === inString) {
        inString = null;
      }
      continue;
    }

    if (char === '"' || char === "'") {
      inString = char;
      continue;
    }
    if (char === "(") {
      parenDepth += 1;
      continue;
    }
    if (char === ")") {
      parenDepth = Math.max(0, parenDepth - 1);
      continue;
    }
    if (char === "[") {
      bracketDepth += 1;
      continue;
    }
    if (char === "]") {
      bracketDepth = Math.max(0, bracketDepth - 1);
      continue;
    }
    if (char === "{") {
      braceDepth += 1;
      continue;
    }
    if (char === "}") {
      braceDepth = Math.max(0, braceDepth - 1);
      continue;
    }
    if (char === "<") {
      angleDepth += 1;
      continue;
    }
    if (char === ">") {
      angleDepth = Math.max(0, angleDepth - 1);
      continue;
    }
    if (
      char === "," &&
      parenDepth === 0 &&
      bracketDepth === 0 &&
      braceDepth === 0 &&
      angleDepth === 0
    ) {
      segmentCount += 1;
    }
  }

  return segmentCount;
}

function buildJavaCallArityResolutionDetail(params: {
  definition: RepositorySymbolDefinition;
  parameterCount: number;
}): string {
  const ownerTypeName = resolveJavaOwnerTypeNameFromPath(params.definition.path);
  const packageName = inferJavaPackageNameFromPath(params.definition.path);
  const symbolPath =
    packageName && ownerTypeName
      ? `${packageName}.${ownerTypeName}.${params.definition.name}`
      : ownerTypeName
        ? `${ownerTypeName}.${params.definition.name}`
        : params.definition.name;
  return `${symbolPath}/${params.parameterCount}`;
}

function doesRustOccurrenceMatchDefinition(params: {
  line: string;
  symbolName: string;
  symbolColumn: number;
  currentModuleSegments: readonly string[];
  targetModuleSegments: readonly string[];
  useRelations: readonly RustGraphUseRelation[];
}): boolean {
  const symbolStart = params.symbolColumn - 1;
  if (symbolStart < 0) {
    return false;
  }

  const symbolText = params.line.slice(
    symbolStart,
    symbolStart + params.symbolName.length,
  );
  if (symbolText !== params.symbolName) {
    return false;
  }

  const linePrefix = params.line.slice(0, symbolStart);
  const directPathMatch = buildQualifiedRustGraphReferencePaths({
    currentModuleSegments: params.currentModuleSegments,
    targetModuleSegments: params.targetModuleSegments,
  }).some((pathPrefix) =>
    doesRustLinePrefixMatchPath(linePrefix, pathPrefix),
  );
  if (directPathMatch) {
    return true;
  }

  return params.useRelations.some(
    (relation) =>
      doesRustRelationTargetModuleMatchDefinition(relation, params.targetModuleSegments) &&
      doesRustLinePrefixMatchPath(linePrefix, relation.localName),
  );
}

function doesJavaLinePrefixMatchQualifiedSegments(
  linePrefix: string,
  segments: readonly string[],
): boolean {
  return doesQualifiedLinePrefixMatch(linePrefix, segments);
}

function doesQualifiedLinePrefixMatch(
  linePrefix: string,
  segments: readonly string[],
): boolean {
  if (segments.length === 0) {
    return false;
  }

  return new RegExp(
    `(?<![A-Za-z0-9_$])${segments.map(escapeRegExp).join("\\s*\\.\\s*")}\\s*\\.\\s*$`,
  ).test(linePrefix);
}

function hasQualifiedJavaOwnerTypePrefix(
  linePrefix: string,
  ownerTypeName: string,
): boolean {
  return new RegExp(
    `(?<![A-Za-z0-9_$])(?:[A-Za-z_][\\w]*\\s*\\.\\s*)+${escapeRegExp(ownerTypeName)}\\s*\\.\\s*$`,
  ).test(linePrefix);
}

function doesRustLinePrefixMatchPath(linePrefix: string, path: string): boolean {
  if (!path) {
    return false;
  }

  return new RegExp(
    `(?<![A-Za-z0-9_])${escapeRegExp(path)}\\s*::\\s*$`,
  ).test(linePrefix);
}

function formatRustImportBindingResolutionDetail(
  relation: RustGraphUseRelation,
): string {
  const targetPath =
    relation.targetModuleSegments.length > 0
      ? `crate::${relation.targetModuleSegments.join("::")}`
      : "crate";
  return `${relation.localName}:${targetPath}`;
}

function inferJavaPackageNameFromPath(path: string): string | null {
  const normalizedPath = path.replace(/\\/g, "/");
  for (const marker of ["src/main/java/", "src/test/java/", "src/"]) {
    const relativePath = normalizedPath.startsWith(marker)
      ? normalizedPath.slice(marker.length)
      : (() => {
          const markerIndex = normalizedPath.indexOf(`/${marker}`);
          return markerIndex >= 0
            ? normalizedPath.slice(markerIndex + marker.length + 1)
            : null;
        })();
    if (relativePath === null) {
      continue;
    }

    const packageSegments = relativePath.split("/").slice(0, -1).filter(Boolean);
    return packageSegments.length > 0 ? packageSegments.join(".") : null;
  }

  return null;
}

async function loadGoDefinitionPackageName(
  definition: RepositorySymbolDefinition,
  filesByPath: ReadonlyMap<string, FileEntry>,
): Promise<string | null> {
  const cached = goDefinitionPackageNameByPath.get(definition.path);
  if (cached) {
    return cached;
  }

  const file = filesByPath.get(definition.path);
  if (!file) {
    return null;
  }

  const packageNamePromise = readFile(file.absolutePath, "utf8")
    .then((content) => content.match(/^\s*package\s+([A-Za-z_][\w]*)\b/m)?.[1] ?? null)
    .catch(() => null);
  goDefinitionPackageNameByPath.set(definition.path, packageNamePromise);
  return packageNamePromise;
}

function collectGoPackageName(lines: readonly string[]): string | null {
  for (const line of lines) {
    const match = line.trim().match(/^package\s+([A-Za-z_][\w]*)\b/);
    if (match?.[1]) {
      return match[1];
    }
  }
  return null;
}

function formatGoImportResolutionDetail(relation: GoImportRelation): string {
  if (relation.isDotImport || relation.isBlankImport || relation.isExplicitAlias) {
    return `${relation.localName}:${relation.importPath}`;
  }
  return relation.importPath;
}

async function loadGoDefinitionImportPathCandidates(params: {
  definition: RepositorySymbolDefinition;
  filesByPath: ReadonlyMap<string, FileEntry>;
  loadGoFileContent: (file: FileEntry) => Promise<string | null>;
  goModulePathByRoot: Map<string, Promise<string | null>>;
}): Promise<ReadonlySet<string>> {
  const candidates = new Set<string>();
  const normalizedPath = params.definition.path.replace(/\\/g, "/");
  const directoryPath = normalizedPath.includes("/")
    ? normalizedPath.slice(0, normalizedPath.lastIndexOf("/"))
    : "";
  const packageDirectoryName = directoryPath.split("/").pop() ?? "";
  if (packageDirectoryName) {
    candidates.add(packageDirectoryName);
  }

  const root = params.definition.root?.replace(/\\/g, "/") ?? null;
  if (root) {
    const relativeDirectory =
      root === "."
        ? directoryPath || null
        : directoryPath.startsWith(`${root}/`)
          ? directoryPath.slice(root.length + 1)
          : null;
    if (relativeDirectory) {
      candidates.add(relativeDirectory);
      const modulePath = await loadGoModulePathForRoot({
        root,
        files: [...params.filesByPath.values()],
        loadContent: params.loadGoFileContent,
        cache: params.goModulePathByRoot,
      });
      if (modulePath) {
        candidates.add(`${modulePath}/${relativeDirectory}`);
      }
    }
  }

  return Object.freeze(candidates);
}

function isJavaTypeLikeKind(
  kind: RepositorySymbolDefinition["kind"],
): boolean {
  switch (kind) {
    case "class":
    case "interface":
    case "enum":
    case "record":
      return true;
    default:
      return false;
  }
}

function isJavaMemberLikeKind(
  kind: RepositorySymbolDefinition["kind"],
): boolean {
  switch (kind) {
    case "function":
    case "variable":
      return true;
    default:
      return false;
  }
}

function resolveJavaOwnerTypeNameFromPath(path: string): string | null {
  const normalizedPath = path.replace(/\\/g, "/");
  const fileName = normalizedPath.split("/").pop() ?? "";
  if (!fileName.endsWith(".java")) {
    return null;
  }

  return fileName.slice(0, -".java".length) || null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractGraphIdentifierAtColumn(
  line: string,
  column: number,
): string | null {
  const symbolStart = column - 1;
  if (symbolStart < 0 || symbolStart >= line.length) {
    return null;
  }

  const char = line[symbolStart];
  if (!char || !/[A-Za-z_]/.test(char)) {
    return null;
  }

  let end = symbolStart + 1;
  while (end < line.length && /[A-Za-z0-9_]/.test(line[end] ?? "")) {
    end += 1;
  }

  return line.slice(symbolStart, end) || null;
}

function extractQualifiedMemberNameAtColumn(params: {
  line: string;
  column: number;
  qualifier: string;
}): string | null {
  const symbolStart = params.column - 1;
  if (symbolStart < 0 || symbolStart >= params.line.length) {
    return null;
  }

  const match = params.line
    .slice(symbolStart)
    .match(
      new RegExp(
        `^${escapeRegExp(params.qualifier)}\\s*\\.\\s*([A-Za-z_][\\w]*)`,
      ),
    );
  return match?.[1] ?? null;
}

function resolvePythonAliasStemFallbackDefinition(params: {
  localName: string | null;
  compatibleDefinitions: readonly RepositorySymbolDefinition[];
}): RepositorySymbolDefinition | null {
  if (!params.localName) {
    return null;
  }

  const matchedDefinitions = params.compatibleDefinitions.filter((definition) => {
    const sourceStem = resolvePythonGraphSourceStem(definition.path);
    return sourceStem
      ? params.localName === `${sourceStem}_${definition.name}`
      : false;
  });
  return matchedDefinitions.length === 1 ? matchedDefinitions[0] ?? null : null;
}

function resolvePythonGraphSourceStem(path: string): string | null {
  const normalizedPath = path.replace(/\\/g, "/");
  const fileName = normalizedPath.split("/").pop() ?? "";
  if (fileName === "__init__.py") {
    const parentSegments = normalizedPath.split("/");
    return parentSegments[parentSegments.length - 2] ?? null;
  }

  return fileName.endsWith(".py") ? fileName.slice(0, -".py".length) : null;
}

function createTextOccurrenceDefinitionResolution(params: {
  definition: RepositorySymbolDefinition;
  resolutionKind?: RepositorySymbolReferenceResolutionKind | null;
  resolutionDetail?: string | null;
}): TextOccurrenceDefinitionResolution {
  return Object.freeze({
    definition: params.definition,
    resolutionKind: params.resolutionKind ?? null,
    resolutionDetail: params.resolutionDetail ?? null,
  });
}

function resolvePythonTextOccurrenceResolution(params: {
  line: string;
  occurrence: {
    line: number;
    column: number;
    usageKind: RepositorySymbolReferenceUsageKind;
  };
  definition: RepositorySymbolDefinition;
  occurrenceLocalName: string | null;
  importRelations: readonly PythonGraphImportRelation[];
}): {
  resolutionKind: RepositorySymbolReferenceResolutionKind | null;
  resolutionDetail: string | null;
} {
  const symbolStart = params.occurrence.column - 1;
  if (symbolStart >= 0) {
    for (const relation of params.importRelations) {
      if (
        relation.type === "module" &&
        params.occurrence.usageKind === "import" &&
        relation.line === params.occurrence.line &&
        params.line.slice(
          symbolStart,
          symbolStart + relation.importReferenceName.length,
        ) === relation.importReferenceName
      ) {
        return {
          resolutionKind: "import-path",
          resolutionDetail: `${relation.importReferenceName}:${relation.sourcePath}`,
        };
      }

      if (relation.type !== "module") {
        continue;
      }

      const importedMemberName = extractQualifiedMemberNameAtColumn({
        line: params.line,
        column: params.occurrence.column,
        qualifier: relation.memberReferencePrefix,
      });
      if (importedMemberName) {
        return {
          resolutionKind: "qualified",
          resolutionDetail: `${relation.memberReferencePrefix}.${importedMemberName}`,
        };
      }
    }
  }

  if (params.occurrenceLocalName) {
    const namedImportRelation = params.importRelations.find(
      (
        relation,
      ): relation is Extract<PythonGraphImportRelation, { type: "named" }> => {
        if (relation.type !== "named") {
          return false;
        }
        return (
          relation.localName === params.occurrenceLocalName &&
          relation.localName === relation.importedName &&
          (params.occurrence.usageKind !== "import" ||
            relation.line === params.occurrence.line)
        );
      },
    );
    if (namedImportRelation) {
      return {
        resolutionKind: "import-path",
        resolutionDetail: `${namedImportRelation.localName}:${namedImportRelation.sourcePath}`,
      };
    }
  }

  if (
    params.occurrenceLocalName &&
    params.occurrenceLocalName !== params.definition.name
  ) {
    return {
      resolutionKind: "alias-local",
      resolutionDetail: params.occurrenceLocalName,
    };
  }

  const wildcardRelation = params.importRelations.find(
    (relation) =>
      relation.type === "wildcard" && relation.line === params.occurrence.line,
  );
  return wildcardRelation
    ? {
        resolutionKind: "wildcard",
        resolutionDetail: wildcardRelation.sourcePath,
      }
    : {
        resolutionKind: null,
        resolutionDetail: null,
      };
}

function resolveJavaTextOccurrenceResolution(params: {
  lines: readonly string[];
  line: string;
  occurrence: {
    line: number;
    column: number;
    usageKind: RepositorySymbolReferenceUsageKind;
  };
  definition: RepositorySymbolDefinition;
  symbolColumn: number;
}): {
  resolutionKind: RepositorySymbolReferenceResolutionKind | null;
  resolutionDetail: string | null;
} {
  const symbolStart = params.symbolColumn - 1;
  if (symbolStart < 0) {
    return {
      resolutionKind: null,
      resolutionDetail: null,
    };
  }

  const linePrefix = params.line.slice(0, symbolStart);
  if (isJavaTypeLikeKind(params.definition.kind)) {
    const packageName = inferJavaPackageNameFromPath(params.definition.path);
    if (!packageName) {
      return {
        resolutionKind: null,
        resolutionDetail: null,
      };
    }

    const directImportStatement = `import ${packageName}.${params.definition.name};`;
    const wildcardImportStatement = `import ${packageName}.*;`;
    const hasDirectImport = params.lines.some(
      (line) => line.trim() === directImportStatement,
    );
    const hasWildcardImport = params.lines.some(
      (line) => line.trim() === wildcardImportStatement,
    );
    if (params.occurrence.usageKind === "import") {
      if (params.line.trim() === directImportStatement) {
        return {
          resolutionKind: "import-path",
          resolutionDetail: `${packageName}.${params.definition.name}`,
        };
      }

      if (params.line.trim() === wildcardImportStatement) {
        return {
          resolutionKind: "wildcard",
          resolutionDetail: `${packageName}.*`,
        };
      }
    }

    if (
      doesJavaLinePrefixMatchQualifiedSegments(linePrefix, packageName.split("."))
    ) {
      return {
        resolutionKind: "qualified",
        resolutionDetail: `${packageName}.${params.definition.name}`,
      };
    }

    if (hasDirectImport) {
      return {
        resolutionKind: "import-path",
        resolutionDetail: `${packageName}.${params.definition.name}`,
      };
    }

    if (hasWildcardImport) {
      return {
        resolutionKind: "wildcard",
        resolutionDetail: `${packageName}.*`,
      };
    }

    return {
      resolutionKind: null,
      resolutionDetail: null,
    };
  }

  const ownerTypeName = resolveJavaOwnerTypeNameFromPath(params.definition.path);
  if (!ownerTypeName) {
    return {
      resolutionKind: null,
      resolutionDetail: null,
    };
  }

  const packageName = inferJavaPackageNameFromPath(params.definition.path);
  if (
    packageName &&
    doesJavaLinePrefixMatchQualifiedSegments(linePrefix, [
      ...packageName.split("."),
      ownerTypeName,
    ])
  ) {
    return {
      resolutionKind: "qualified",
      resolutionDetail: `${packageName}.${ownerTypeName}.${params.definition.name}`,
    };
  }

  if (doesJavaLinePrefixMatchQualifiedSegments(linePrefix, [ownerTypeName])) {
    return {
      resolutionKind: "qualified",
      resolutionDetail: `${ownerTypeName}.${params.definition.name}`,
    };
  }

  return {
    resolutionKind: null,
    resolutionDetail: null,
  };
}

function resolveJavaStaticImportOccurrenceResolution(params: {
  line: string;
  occurrence: {
    line: number;
    column: number;
    usageKind: RepositorySymbolReferenceUsageKind;
  };
  compatibleDefinitions: readonly RepositorySymbolDefinition[];
  importRelations: readonly JavaGraphImportRelation[];
}): TextOccurrenceDefinitionResolution | null {
  if (params.importRelations.length === 0) {
    return null;
  }

  const resolutions = params.compatibleDefinitions
    .map((definition) => {
      const staticImportResolution = resolveJavaStaticImportResolution({
        lines: params.importRelations.map((relation) =>
          relation.importedName === null
            ? `import static ${relation.packageName}.${relation.ownerTypeName ?? ""}.*;`
            : `import static ${relation.packageName}.${relation.ownerTypeName ?? ""}.${relation.importedName};`,
        ),
        line: params.line,
        occurrence: params.occurrence,
        definition,
      });
      return staticImportResolution
        ? createTextOccurrenceDefinitionResolution({
            definition,
            ...staticImportResolution,
          })
        : null;
    })
    .filter(
      (
        resolution,
      ): resolution is TextOccurrenceDefinitionResolution => resolution !== null,
    );

  return resolutions.length === 1 ? (resolutions[0] ?? null) : null;
}

function resolveJavaSupplementalTextOccurrenceResolution(params: {
  lines: readonly string[];
  line: string;
  occurrence: {
    line: number;
    column: number;
    usageKind: RepositorySymbolReferenceUsageKind;
  };
  definition: RepositorySymbolDefinition;
}): {
  resolutionKind: RepositorySymbolReferenceResolutionKind | null;
  resolutionDetail: string | null;
} | null {
  const baseResolution = resolveJavaTextOccurrenceResolution({
    lines: params.lines,
    line: params.line,
    occurrence: params.occurrence,
    definition: params.definition,
    symbolColumn: params.occurrence.column,
  });
  if (baseResolution.resolutionKind !== null) {
    return baseResolution;
  }

  return isJavaMemberLikeKind(params.definition.kind)
    ? resolveJavaStaticImportResolution(params)
    : null;
}

function resolveJavaStaticImportResolution(params: {
  lines: readonly string[];
  line: string;
  occurrence: {
    line: number;
    column: number;
    usageKind: RepositorySymbolReferenceUsageKind;
  };
  definition: RepositorySymbolDefinition;
}): {
  resolutionKind: RepositorySymbolReferenceResolutionKind | null;
  resolutionDetail: string | null;
} | null {
  if (!isJavaMemberLikeKind(params.definition.kind)) {
    return null;
  }

  const ownerTypeName = resolveJavaOwnerTypeNameFromPath(params.definition.path);
  const packageName = inferJavaPackageNameFromPath(params.definition.path);
  if (!ownerTypeName || !packageName) {
    return null;
  }

  const directImportStatement = `import static ${packageName}.${ownerTypeName}.${params.definition.name};`;
  const wildcardImportStatement = `import static ${packageName}.${ownerTypeName}.*;`;
  const hasDirectImport = params.lines.some(
    (line) => line.trim() === directImportStatement,
  );
  const hasWildcardImport = params.lines.some(
    (line) => line.trim() === wildcardImportStatement,
  );
  if (!hasDirectImport && !hasWildcardImport) {
    return null;
  }

  const fullyQualifiedMemberPath = `${packageName}.${ownerTypeName}.${params.definition.name}`;
  if (params.occurrence.usageKind === "import") {
    if (params.line.trim() === directImportStatement) {
      return {
        resolutionKind: "import-path",
        resolutionDetail: fullyQualifiedMemberPath,
      };
    }

    return params.line.trim() === wildcardImportStatement
      ? {
          resolutionKind: "wildcard",
          resolutionDetail: `${packageName}.${ownerTypeName}.*`,
        }
      : null;
  }

  const symbolText = extractGraphIdentifierAtColumn(
    params.line,
    params.occurrence.column,
  );
  if (symbolText !== params.definition.name) {
    return null;
  }

  const linePrefix = params.line.slice(0, params.occurrence.column - 1);
  if (
    doesJavaLinePrefixMatchQualifiedSegments(linePrefix, [
      ...packageName.split("."),
      ownerTypeName,
    ]) ||
    doesJavaLinePrefixMatchQualifiedSegments(linePrefix, [ownerTypeName]) ||
    hasQualifiedJavaOwnerTypePrefix(linePrefix, ownerTypeName)
  ) {
    return null;
  }

  if (hasDirectImport) {
    return {
      resolutionKind: "import-path",
      resolutionDetail: fullyQualifiedMemberPath,
    };
  }

  return hasWildcardImport
    ? {
        resolutionKind: "wildcard",
        resolutionDetail: `${packageName}.${ownerTypeName}.*`,
      }
    : null;
}

function resolveRustTextOccurrenceResolution(params: {
  line: string;
  definition: RepositorySymbolDefinition;
  occurrence: {
    line: number;
    column: number;
    usageKind: RepositorySymbolReferenceUsageKind;
  };
  occurrenceLocalName: string | null;
  currentModuleSegments: readonly string[];
  useRelations: readonly RustGraphUseRelation[];
}): {
  resolutionKind: RepositorySymbolReferenceResolutionKind | null;
  resolutionDetail: string | null;
} {
  if (
    params.occurrenceLocalName &&
    params.occurrenceLocalName !== params.definition.name
  ) {
    return {
      resolutionKind: "alias-local",
      resolutionDetail: params.occurrenceLocalName,
    };
  }

  const wildcardRelation = params.useRelations.find(
    (relation) =>
      relation.line === params.occurrence.line && relation.isWildcard,
  );
  if (wildcardRelation) {
    return {
      resolutionKind: "wildcard",
      resolutionDetail: wildcardRelation.targetModuleSegments.join("::"),
    };
  }

  const symbolStart = params.occurrence.column - 1;
  if (symbolStart < 0) {
    return {
      resolutionKind: null,
      resolutionDetail: null,
    };
  }

  const linePrefix = params.line.slice(0, symbolStart);
  const targetModuleSegments =
    getRustModuleSegmentsForGraphFilePath(params.definition.path) ?? [];
  const directPath = buildQualifiedRustGraphReferencePaths({
    currentModuleSegments: params.currentModuleSegments,
    targetModuleSegments,
  }).find((pathPrefix) => doesRustLinePrefixMatchPath(linePrefix, pathPrefix));
  if (directPath) {
    return {
      resolutionKind: "qualified",
      resolutionDetail: directPath,
    };
  }

  const importedBindingRelation =
    params.occurrenceLocalName === null
      ? null
      : params.useRelations.find(
          (relation) =>
            !relation.isWildcard &&
            relation.localName === params.occurrenceLocalName &&
            doesRustRelationTargetModuleMatchDefinition(
              relation,
              targetModuleSegments,
            ) &&
            !doesRustLinePrefixMatchPath(linePrefix, relation.localName),
        );
  if (importedBindingRelation) {
    return {
      resolutionKind: "import-path",
      resolutionDetail: formatRustImportBindingResolutionDetail(
        importedBindingRelation,
      ),
    };
  }

  const matchingRelation = params.useRelations.find(
    (relation) =>
      doesRustRelationTargetModuleMatchDefinition(relation, targetModuleSegments) &&
      doesRustLinePrefixMatchPath(linePrefix, relation.localName),
  );
  return matchingRelation
    ? {
        resolutionKind: "qualified",
        resolutionDetail: matchingRelation.localName,
      }
    : {
        resolutionKind: null,
        resolutionDetail: null,
      };
}

type RustGraphUseRelation = {
  line: number;
  localName: string;
  importedName: string;
  targetModuleSegments: readonly string[];
  isPublic: boolean;
  isWildcard: boolean;
};

type PythonGraphImportRelation =
  | {
      type: "named";
      line: number;
      sourcePath: string;
      importedName: string;
      localName: string;
    }
  | {
      type: "module";
      line: number;
      sourcePath: string;
      importReferenceName: string;
      memberReferencePrefix: string;
    }
  | {
      type: "wildcard";
      line: number;
      sourcePath: string;
    };

type GoImportRelation = {
  importPath: string;
  localName: string;
  isExplicitAlias: boolean;
  isDotImport: boolean;
  isBlankImport: boolean;
};

function collectJavaGraphImportRelations(
  lines: readonly string[],
): readonly JavaGraphImportRelation[] {
  const relations: JavaGraphImportRelation[] = [];

  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    const staticWildcardMatch = trimmed.match(
      /^import\s+static\s+([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)\.\*\s*;/,
    );
    if (staticWildcardMatch?.[1]) {
      const qualifiedType = parseJavaGraphQualifiedTypeName(
        staticWildcardMatch[1],
      );
      if (!qualifiedType) {
        continue;
      }

      relations.push(
        Object.freeze({
          line: index + 1,
          packageName: qualifiedType.packageName,
          importedName: null,
          ownerTypeName: qualifiedType.typeName,
          isStatic: true,
        }),
      );
      continue;
    }

    const staticDirectMatch = trimmed.match(
      /^import\s+static\s+([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)\.([A-Za-z_][\w]*)\s*;/,
    );
    if (staticDirectMatch?.[1] && staticDirectMatch[2]) {
      const qualifiedType = parseJavaGraphQualifiedTypeName(
        staticDirectMatch[1],
      );
      if (!qualifiedType) {
        continue;
      }

      relations.push(
        Object.freeze({
          line: index + 1,
          packageName: qualifiedType.packageName,
          importedName: staticDirectMatch[2],
          ownerTypeName: qualifiedType.typeName,
          isStatic: true,
        }),
      );
    }
  }

  return Object.freeze(relations);
}

function parseJavaGraphQualifiedTypeName(
  value: string,
): { packageName: string; typeName: string } | null {
  const lastDotIndex = value.lastIndexOf(".");
  if (lastDotIndex <= 0 || lastDotIndex >= value.length - 1) {
    return null;
  }

  return Object.freeze({
    packageName: value.slice(0, lastDotIndex),
    typeName: value.slice(lastDotIndex + 1),
  });
}

function collectGoImportRelations(content: string): readonly GoImportRelation[] {
  const relations: GoImportRelation[] = [];
  let inImportBlock = false;

  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!inImportBlock) {
      if (!/^import\b/.test(trimmed)) {
        continue;
      }

      const importClause = trimmed.replace(/^import\b/, "").trim();
      if (importClause === "(") {
        inImportBlock = true;
        continue;
      }

      const relation = parseGoImportRelation(importClause);
      if (relation) {
        relations.push(relation);
      }
      continue;
    }

    if (trimmed === ")" || trimmed.startsWith(")")) {
      inImportBlock = false;
      continue;
    }

    const relation = parseGoImportRelation(trimmed);
    if (relation) {
      relations.push(relation);
    }
  }

  return Object.freeze(relations);
}

function parseGoImportRelation(line: string): GoImportRelation | null {
  const match = line.match(/^(?:([A-Za-z_][\w]*|[._])\s+)?\"([^\"]+)\"/);
  if (!match) {
    return null;
  }

  const importPath = match[2] ?? "";
  const rawAlias = match[1] ?? null;
  const isDotImport = rawAlias === ".";
  const isBlankImport = rawAlias === "_";

  const localName =
    rawAlias === null ? deriveGoImportLocalName(importPath) : rawAlias;
  return localName
    ? Object.freeze({
        importPath,
        localName,
        isExplicitAlias: rawAlias !== null && !isDotImport && !isBlankImport,
        isDotImport,
        isBlankImport,
      })
    : null;
}

function deriveGoImportLocalName(importPath: string): string | null {
  const normalizedPath = importPath.trim().replace(/\/+$/, "");
  if (!normalizedPath) {
    return null;
  }

  const localName = normalizedPath.split("/").pop() ?? "";
  return /^[A-Za-z_][\w]*$/.test(localName) ? localName : null;
}

const goDefinitionPackageNameByPath = new Map<string, Promise<string | null>>();

function collectPythonGraphImportAliasRelations(params: {
  lines: readonly string[];
  fromPath: string;
  filePathSet: ReadonlySet<string>;
}): readonly PythonGraphImportRelation[] {
  const statements = collectPythonGraphImportStatementRecords(params.lines);
  const relations: PythonGraphImportRelation[] = [];

  for (const statement of statements) {
    relations.push(
      ...collectPythonGraphNamedImportRelations({
        line: statement.statement,
        lineNumber: statement.startLine,
        fromPath: params.fromPath,
        filePathSet: params.filePathSet,
      }),
      ...collectPythonGraphModuleImportRelations({
        line: statement.statement,
        lineNumber: statement.startLine,
        fromPath: params.fromPath,
        filePathSet: params.filePathSet,
      }),
      ...collectPythonGraphFromImportModuleRelations({
        line: statement.statement,
        lineNumber: statement.startLine,
        fromPath: params.fromPath,
        filePathSet: params.filePathSet,
      }),
    );
  }

  return Object.freeze(relations);
}

function collectPythonGraphImportStatementRecords(
  lines: readonly string[],
): readonly {
  statement: string;
  startLine: number;
}[] {
  const statements: {
    statement: string;
    startLine: number;
  }[] = [];
  let currentStatement: string[] | null = null;
  let currentStartLine = -1;
  let parenDepth = 0;
  let explicitLineContinuation = false;

  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    if (!currentStatement) {
      if (!isPythonGraphImportStatementStart(trimmed)) {
        continue;
      }

      currentStatement = [trimmed];
      currentStartLine = index + 1;
      parenDepth = countPythonGraphImportParenDelta(trimmed);
      explicitLineContinuation = trimmed.endsWith("\\");
      if (parenDepth <= 0 && !explicitLineContinuation) {
        statements.push({
          statement: currentStatement.join(" "),
          startLine: currentStartLine,
        });
        currentStatement = null;
        currentStartLine = -1;
      }
      continue;
    }

    currentStatement.push(trimmed);
    parenDepth += countPythonGraphImportParenDelta(trimmed);
    explicitLineContinuation = trimmed.endsWith("\\");
    if (parenDepth <= 0 && !explicitLineContinuation) {
      statements.push({
        statement: currentStatement.join(" "),
        startLine: currentStartLine,
      });
      currentStatement = null;
      currentStartLine = -1;
    }
  }

  return Object.freeze(statements);
}

function collectPythonGraphNamedImportRelations(params: {
  line: string;
  lineNumber: number;
  fromPath: string;
  filePathSet: ReadonlySet<string>;
}): readonly PythonGraphImportRelation[] {
  const match = params.line.match(/^\s*from\s+([^\s]+)\s+import\s+(.+)\s*$/);
  if (!match) {
    return [];
  }

  const moduleSpecifier = match[1] ?? "";
  const sourcePath = resolvePythonGraphImportSourcePath({
    moduleSpecifier,
    fromPath: params.fromPath,
    filePathSet: params.filePathSet,
  });
  if (!sourcePath) {
    return [];
  }

  const importClause = unwrapPythonGraphImportClause(match[2] ?? "");
  const relations: PythonGraphImportRelation[] = [];
  for (const rawSpecifier of importClause.split(",")) {
    const normalizedSpecifier = rawSpecifier.trim();
    if (!normalizedSpecifier) {
      continue;
    }

    if (normalizedSpecifier === "*") {
      relations.push(
        Object.freeze({
          type: "wildcard" as const,
          line: params.lineNumber,
          sourcePath,
        }),
      );
      continue;
    }

    const aliasMatch = normalizedSpecifier.match(
      /^([A-Za-z_][\w]*)(?:\s+as\s+([A-Za-z_][\w]*))?$/,
    );
    if (!aliasMatch) {
      continue;
    }

    const importedName = aliasMatch[1] ?? "";
    const localName = aliasMatch[2] ?? importedName;
    relations.push(
      Object.freeze({
        type: "named" as const,
        line: params.lineNumber,
        sourcePath,
        importedName,
        localName,
      }),
    );
  }

  return Object.freeze(relations);
}

function collectPythonGraphModuleImportRelations(params: {
  line: string;
  lineNumber: number;
  fromPath: string;
  filePathSet: ReadonlySet<string>;
}): readonly PythonGraphImportRelation[] {
  const match = params.line.match(/^\s*import\s+(.+)\s*$/);
  if (!match) {
    return [];
  }

  const importClause = match[1] ?? "";
  const relations: PythonGraphImportRelation[] = [];
  for (const rawSpecifier of importClause.split(",")) {
    const normalizedSpecifier = rawSpecifier.trim();
    if (!normalizedSpecifier) {
      continue;
    }

    const aliasMatch = normalizedSpecifier.match(
      /^([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)(?:\s+as\s+([A-Za-z_][\w]*))?$/,
    );
    if (!aliasMatch) {
      continue;
    }

    const moduleSpecifier = aliasMatch[1] ?? "";
    const sourcePath = resolvePythonGraphImportSourcePath({
      moduleSpecifier,
      fromPath: params.fromPath,
      filePathSet: params.filePathSet,
    });
    if (!sourcePath) {
      continue;
    }

    const memberReferencePrefix = aliasMatch[2] ?? moduleSpecifier;
    relations.push(
      Object.freeze({
        type: "module" as const,
        line: params.lineNumber,
        sourcePath,
        importReferenceName: memberReferencePrefix,
        memberReferencePrefix,
      }),
    );
  }

  return Object.freeze(relations);
}

function collectPythonGraphFromImportModuleRelations(params: {
  line: string;
  lineNumber: number;
  fromPath: string;
  filePathSet: ReadonlySet<string>;
}): readonly PythonGraphImportRelation[] {
  const match = params.line.match(/^\s*from\s+([^\s]+)\s+import\s+(.+)\s*$/);
  if (!match) {
    return [];
  }

  const baseModuleSpecifier = match[1] ?? "";
  const importClause = unwrapPythonGraphImportClause(match[2] ?? "");
  const relations: PythonGraphImportRelation[] = [];
  for (const rawSpecifier of importClause.split(",")) {
    const normalizedSpecifier = rawSpecifier.trim();
    if (!normalizedSpecifier || normalizedSpecifier === "*") {
      continue;
    }

    const aliasMatch = normalizedSpecifier.match(
      /^([A-Za-z_][\w]*)(?:\s+as\s+([A-Za-z_][\w]*))?$/,
    );
    if (!aliasMatch) {
      continue;
    }

    const importedName = aliasMatch[1] ?? "";
    const moduleSpecifier = buildPythonGraphNestedModuleSpecifier(
      baseModuleSpecifier,
      importedName,
    );
    if (!moduleSpecifier) {
      continue;
    }

    const sourcePath = resolvePythonGraphImportSourcePath({
      moduleSpecifier,
      fromPath: params.fromPath,
      filePathSet: params.filePathSet,
    });
    if (!sourcePath) {
      continue;
    }

    const memberReferencePrefix = aliasMatch[2] ?? importedName;
    relations.push(
      Object.freeze({
        type: "module" as const,
        line: params.lineNumber,
        sourcePath,
        importReferenceName: memberReferencePrefix,
        memberReferencePrefix,
      }),
    );
  }

  return Object.freeze(relations);
}

function resolvePythonGraphImportSourcePath(params: {
  moduleSpecifier: string;
  fromPath: string;
  filePathSet: ReadonlySet<string>;
}): string | null {
  if (params.moduleSpecifier.startsWith(".")) {
    const relativePath = convertPythonGraphRelativeSpecifierToPath(params);
    return relativePath
      ? resolvePythonGraphModuleCandidatePath(relativePath, params.filePathSet)
      : null;
  }

  const normalizedModulePath = params.moduleSpecifier.trim().replace(/\./g, "/");
  if (!normalizedModulePath) {
    return null;
  }

  const directMatch = resolvePythonGraphModuleCandidatePath(
    normalizedModulePath,
    params.filePathSet,
  );
  if (directMatch) {
    return directMatch;
  }

  const suffixes = [
    `/${normalizedModulePath}.py`,
    `/${normalizedModulePath}/__init__.py`,
    `/${normalizedModulePath}`,
  ];
  const matches = [...params.filePathSet].filter((filePath) =>
    suffixes.some((suffix) => filePath.endsWith(suffix)),
  );
  if (matches.length === 1) {
    return matches[0] ?? null;
  }

  const ownerRoot = inferPythonGraphOwnerRootFromPath(params.fromPath);
  if (!ownerRoot) {
    return null;
  }

  const rootScopedMatches = matches.filter((filePath) =>
    isFilePathWithinGraphOwnerRoot(filePath, ownerRoot),
  );
  return rootScopedMatches.length === 1 ? rootScopedMatches[0] ?? null : null;
}

function convertPythonGraphRelativeSpecifierToPath(params: {
  moduleSpecifier: string;
  fromPath: string;
}): string | null {
  const leadingDots = params.moduleSpecifier.match(/^\.+/)?.[0].length ?? 0;
  if (leadingDots === 0) {
    return null;
  }

  const fromDirectory = getPythonGraphRepositoryDirectoryPath(params.fromPath);
  const baseSegments =
    fromDirectory === "."
      ? []
      : fromDirectory.split("/");
  const parentDepth = Math.max(0, leadingDots - 1);
  const parentSegments =
    parentDepth > 0
      ? baseSegments.slice(0, Math.max(0, baseSegments.length - parentDepth))
      : baseSegments;
  const remainder = params.moduleSpecifier.slice(leadingDots).replace(/\./g, "/");

  return joinPythonGraphRepositoryPath(
    parentSegments.length > 0 ? parentSegments.join("/") : ".",
    remainder || ".",
  );
}

function resolvePythonGraphModuleCandidatePath(
  candidateBase: string,
  filePathSet: ReadonlySet<string>,
): string | null {
  const normalizedBase = normalizePythonGraphRepositoryPath(candidateBase);
  for (const candidate of [
    normalizedBase,
    `${normalizedBase}.py`,
    `${normalizedBase}/__init__.py`,
  ]) {
    if (filePathSet.has(candidate)) {
      return candidate;
    }
  }

  if (
    normalizedBase &&
    normalizedBase !== "." &&
    [...filePathSet].some((filePath) => filePath.startsWith(`${normalizedBase}/`))
  ) {
    return normalizedBase;
  }

  return null;
}

function getPythonGraphRepositoryDirectoryPath(path: string): string {
  const normalizedPath = normalizePythonGraphRepositoryPath(path);
  const lastSlashIndex = normalizedPath.lastIndexOf("/");
  return lastSlashIndex >= 0 ? normalizedPath.slice(0, lastSlashIndex) : ".";
}

function joinPythonGraphRepositoryPath(base: string, suffix: string): string {
  const normalizedBase = normalizePythonGraphRepositoryPath(base);
  const normalizedSuffix = normalizePythonGraphRepositoryPath(suffix);
  if (!normalizedBase || normalizedBase === ".") {
    return normalizedSuffix || ".";
  }

  if (!normalizedSuffix || normalizedSuffix === ".") {
    return normalizedBase;
  }

  return `${normalizedBase}/${normalizedSuffix}`.replace(/\/+/g, "/");
}

function normalizePythonGraphRepositoryPath(value: string): string {
  return value.replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/\/+/g, "/");
}

function buildPythonGraphNestedModuleSpecifier(
  baseModuleSpecifier: string,
  importedName: string,
): string | null {
  const normalizedBase = baseModuleSpecifier.trim();
  if (!normalizedBase || !importedName) {
    return null;
  }

  return normalizedBase.endsWith(".")
    ? `${normalizedBase}${importedName}`
    : `${normalizedBase}.${importedName}`;
}

function unwrapPythonGraphImportClause(value: string): string {
  const trimmed = value.trim();
  const wrappedMatch = trimmed.match(/^\(\s*([\s\S]*?)\s*\)$/);
  return wrappedMatch?.[1] ?? trimmed;
}

function isPythonGraphImportStatementStart(value: string): boolean {
  return /^(?:from|import)\b/.test(value);
}

function countPythonGraphImportParenDelta(value: string): number {
  return (
    [...value].filter((char) => char === "(").length -
    [...value].filter((char) => char === ")").length
  );
}

function collectRustUseGraphRelations(params: {
  lines: readonly string[];
  filePath: string;
}): readonly RustGraphUseRelation[] {
  const useStatements = collectRustUseGraphStatements(params.lines);
  const relations: RustGraphUseRelation[] = [];

  for (const statement of useStatements) {
    relations.push(
      ...collectRustUseGraphAliasRelations(statement.text, params.filePath).map(
        (relation) =>
          Object.freeze({
            line: statement.startLine,
            localName: relation.localName,
            importedName: relation.importedName,
            targetModuleSegments: relation.targetModuleSegments,
            isPublic: relation.isPublic,
            isWildcard: relation.isWildcard,
          }),
      ),
    );
  }

  return Object.freeze(relations);
}

function collectRustUseGraphStatements(
  lines: readonly string[],
): readonly {
  text: string;
  startLine: number;
}[] {
  const statements: {
    text: string;
    startLine: number;
  }[] = [];
  let currentStatement: string[] | null = null;
  let braceDepth = 0;
  let startLine = 0;

  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    if (!currentStatement) {
      if (!isRustGraphUseStatementStart(trimmed)) {
        continue;
      }

      currentStatement = [trimmed];
      startLine = index + 1;
      braceDepth = countRustGraphUseBraceDelta(trimmed);
      if (trimmed.includes(";") && braceDepth <= 0) {
        statements.push({
          text: currentStatement.join(" "),
          startLine,
        });
        currentStatement = null;
        braceDepth = 0;
      }
      continue;
    }

    currentStatement.push(trimmed);
    braceDepth += countRustGraphUseBraceDelta(trimmed);
    if (trimmed.includes(";") && braceDepth <= 0) {
      statements.push({
        text: currentStatement.join(" "),
        startLine,
      });
      currentStatement = null;
      braceDepth = 0;
    }
  }

  return Object.freeze(statements);
}

function collectRustUseGraphAliasRelations(
  line: string,
  filePath: string,
): readonly {
  localName: string;
  importedName: string;
  targetModuleSegments: readonly string[];
  isPublic: boolean;
  isWildcard: boolean;
}[] {
  const match = line.match(
    /^\s*((?:pub(?:\([^)]*\))?)\s+)?use\s+(.+?)\s*;\s*$/,
  );
  if (!match) {
    return [];
  }

  const currentModuleSegments = getRustModuleSegmentsForGraphFilePath(filePath);
  if (!currentModuleSegments) {
    return [];
  }

  return parseRustUseGraphClause(
    match[2] ?? "",
    currentModuleSegments,
    [],
    Boolean(match[1]),
  );
}

function parseRustUseGraphClause(
  clause: string,
  currentModuleSegments: readonly string[],
  prefixSegments: readonly string[],
  isPublic: boolean,
): readonly {
  localName: string;
  importedName: string;
  targetModuleSegments: readonly string[];
  isPublic: boolean;
  isWildcard: boolean;
}[] {
  const trimmedClause = clause.trim();
  if (!trimmedClause) {
    return [];
  }

  const braceIndex = trimmedClause.indexOf("{");
  if (braceIndex >= 0) {
    const closingIndex = findMatchingRustGraphUseBrace(trimmedClause, braceIndex);
    if (closingIndex < 0) {
      return [];
    }

    const beforeBrace = trimmedClause
      .slice(0, braceIndex)
      .trim()
      .replace(/::$/, "");
    const nestedPrefixSegments = beforeBrace.length
      ? [...prefixSegments, ...splitRustGraphUsePathSegments(beforeBrace)]
      : [...prefixSegments];
    const afterBrace = trimmedClause.slice(closingIndex + 1).trim();
    if (afterBrace.length > 0) {
      return [];
    }

    return splitRustGraphUseItems(
      trimmedClause.slice(braceIndex + 1, closingIndex),
    ).flatMap((item) =>
      parseRustUseGraphClause(
        item,
        currentModuleSegments,
        nestedPrefixSegments,
        isPublic,
      ),
    );
  }

  return parseRustUseGraphLeaf(
    trimmedClause,
    currentModuleSegments,
    prefixSegments,
    isPublic,
  );
}

function parseRustUseGraphLeaf(
  clause: string,
  currentModuleSegments: readonly string[],
  prefixSegments: readonly string[],
  isPublic: boolean,
): readonly {
  localName: string;
  importedName: string;
  targetModuleSegments: readonly string[];
  isPublic: boolean;
  isWildcard: boolean;
}[] {
  const aliasMatch = clause.match(/^(.*?)(?:\s+as\s+([A-Za-z_][\w]*))?$/);
  const rawSpecifier = aliasMatch?.[1]?.trim() ?? "";
  if (!rawSpecifier) {
    return [];
  }

  const rawPathSegments = [
    ...prefixSegments,
    ...splitRustGraphUsePathSegments(rawSpecifier),
  ];
  if (rawPathSegments.length === 0) {
    return [];
  }

  const importedName = rawPathSegments[rawPathSegments.length - 1] ?? "";
  if (importedName === "*") {
    return [
      Object.freeze({
        localName: "*",
        importedName: "*",
        targetModuleSegments: Object.freeze(
          resolveRustGraphUseModuleSegments(
            rawPathSegments.slice(0, -1),
            currentModuleSegments,
          ),
        ),
        isPublic,
        isWildcard: true,
      }),
    ];
  }

  if (importedName === "self") {
    const targetModuleSegments = resolveRustGraphUseModuleSegments(
      rawPathSegments.slice(0, -1),
      currentModuleSegments,
    );
    const localName =
      aliasMatch?.[2] ??
      (targetModuleSegments[targetModuleSegments.length - 1] ?? "");
    return isValidRustGraphIdentifier(localName)
      ? [
          Object.freeze({
            localName,
            importedName,
            targetModuleSegments: Object.freeze(targetModuleSegments),
            isPublic,
            isWildcard: false,
          }),
        ]
      : [];
  }

  if (
    !isValidRustGraphIdentifier(importedName) ||
    importedName === "crate" ||
    importedName === "super"
  ) {
    return [];
  }

  const localName = aliasMatch?.[2] ?? importedName;
  const baseModuleSegments = resolveRustGraphUseModuleSegments(
    rawPathSegments.slice(0, -1),
    currentModuleSegments,
  );
  const targetModuleSegments =
    aliasMatch?.[2] || importedName !== localName
      ? [...baseModuleSegments, importedName]
      : baseModuleSegments;
  return isValidRustGraphIdentifier(localName)
    ? [
        Object.freeze({
          localName,
          importedName,
          targetModuleSegments: Object.freeze(targetModuleSegments),
          isPublic,
          isWildcard: false,
        }),
      ]
    : [];
}

function splitRustGraphUseItems(value: string): readonly string[] {
  const items: string[] = [];
  let current = "";
  let depth = 0;

  for (const char of value) {
    if (char === "{") {
      depth += 1;
      current += char;
      continue;
    }

    if (char === "}") {
      depth = Math.max(0, depth - 1);
      current += char;
      continue;
    }

    if (char === "," && depth === 0) {
      const trimmed = current.trim();
      if (trimmed.length > 0) {
        items.push(trimmed);
      }
      current = "";
      continue;
    }

    current += char;
  }

  const trimmed = current.trim();
  if (trimmed.length > 0) {
    items.push(trimmed);
  }

  return Object.freeze(items);
}

function findMatchingRustGraphUseBrace(value: string, startIndex: number): number {
  let depth = 0;

  for (let index = startIndex; index < value.length; index += 1) {
    const char = value[index];
    if (char === "{") {
      depth += 1;
      continue;
    }

    if (char !== "}") {
      continue;
    }

    depth -= 1;
    if (depth === 0) {
      return index;
    }
  }

  return -1;
}

function countRustGraphUseBraceDelta(value: string): number {
  return (
    [...value].filter((char) => char === "{").length -
    [...value].filter((char) => char === "}").length
  );
}

function splitRustGraphUsePathSegments(value: string): readonly string[] {
  return Object.freeze(
    value
      .split("::")
      .map((segment) => segment.trim())
      .filter((segment) => segment.length > 0),
  );
}

function resolveRustGraphUseModuleSegments(
  pathSegments: readonly string[],
  currentModuleSegments: readonly string[],
): readonly string[] {
  if (pathSegments.length === 0) {
    return [];
  }

  if (pathSegments[0] === "crate") {
    return pathSegments.slice(1);
  }

  if (pathSegments[0] === "self") {
    return [...currentModuleSegments, ...pathSegments.slice(1)];
  }

  let baseSegments = [...currentModuleSegments];
  let index = 0;
  while (pathSegments[index] === "super") {
    baseSegments = baseSegments.slice(0, -1);
    index += 1;
  }

  return [...baseSegments, ...pathSegments.slice(index)];
}

function isRustGraphUseStatementStart(value: string): boolean {
  return /^(?:pub(?:\([^)]*\))?\s+)?use\b/.test(value);
}

function isValidRustGraphIdentifier(value: string): boolean {
  return /^[A-Za-z_][\w]*$/.test(value);
}

function getRustModuleSegmentsForGraphFilePath(
  filePath: string,
): readonly string[] | null {
  const normalizedPath = filePath.replace(/\\/g, "/");
  const srcMarkerIndex = normalizedPath.indexOf("/src/");
  const relativeRustPath =
    srcMarkerIndex >= 0
      ? normalizedPath.slice(srcMarkerIndex + "/src/".length)
      : normalizedPath.startsWith("src/")
        ? normalizedPath.slice("src/".length)
        : null;
  if (!relativeRustPath || !relativeRustPath.endsWith(".rs")) {
    return null;
  }

  if (relativeRustPath === "lib.rs" || relativeRustPath === "main.rs") {
    return Object.freeze([] as string[]);
  }

  if (relativeRustPath.endsWith("/mod.rs")) {
    return Object.freeze(
      relativeRustPath
        .slice(0, -"/mod.rs".length)
        .split("/")
        .filter((segment) => segment.length > 0),
    );
  }

  return Object.freeze(
    relativeRustPath
      .slice(0, -".rs".length)
      .split("/")
      .filter((segment) => segment.length > 0),
  );
}

function doesRustRelationTargetDefinition(
  relation: RustGraphUseRelation,
  definition: RepositorySymbolDefinition,
): boolean {
  const targetModuleSegments = getRustModuleSegmentsForGraphFilePath(definition.path);
  return (
    targetModuleSegments !== null &&
    doesRustRelationTargetModuleMatchDefinition(relation, targetModuleSegments)
  );
}

function doesRustRelationTargetModuleMatchDefinition(
  relation: RustGraphUseRelation,
  targetModuleSegments: readonly string[],
): boolean {
  return createRustGraphModuleSegmentsKey(relation.targetModuleSegments) ===
    createRustGraphModuleSegmentsKey(targetModuleSegments);
}

function buildQualifiedRustGraphReferencePaths(params: {
  currentModuleSegments: readonly string[];
  targetModuleSegments: readonly string[];
}): readonly string[] {
  const paths = new Set<string>();
  if (params.targetModuleSegments.length > 0) {
    paths.add(`crate::${params.targetModuleSegments.join("::")}`);
  }

  if (
    isRustGraphSegmentPrefix(
      params.currentModuleSegments,
      params.targetModuleSegments,
    )
  ) {
    const remainingSegments = params.targetModuleSegments.slice(
      params.currentModuleSegments.length,
    );
    if (remainingSegments.length > 0) {
      paths.add(remainingSegments.join("::"));
      paths.add(`self::${remainingSegments.join("::")}`);
    }
  }

  for (let depth = 1; depth <= params.currentModuleSegments.length; depth += 1) {
    const baseSegments = params.currentModuleSegments.slice(
      0,
      params.currentModuleSegments.length - depth,
    );
    if (!isRustGraphSegmentPrefix(baseSegments, params.targetModuleSegments)) {
      continue;
    }

    const remainingSegments = params.targetModuleSegments.slice(baseSegments.length);
    const prefix = Array(depth).fill("super").join("::");
    paths.add(`${prefix}::${remainingSegments.join("::")}`);
  }

  return Object.freeze([...paths].filter((path) => path.length > 0));
}

function isRustGraphSegmentPrefix(
  prefix: readonly string[],
  value: readonly string[],
): boolean {
  return prefix.every((segment, index) => value[index] === segment);
}

function createRustGraphModuleSegmentsKey(
  moduleSegments: readonly string[],
): string {
  return moduleSegments.join("\0");
}

function combineGraphEdgeViews(params: {
  semanticEdges: {
    allEdges: readonly RepositorySymbolGraphEdge[];
    visibleEdges: readonly RepositorySymbolGraphEdge[];
  };
  textEdges: {
    allEdges: readonly RepositorySymbolGraphEdge[];
    visibleEdges: readonly RepositorySymbolGraphEdge[];
  };
  edgeLimit: number;
}): {
  allEdges: readonly RepositorySymbolGraphEdge[];
  visibleEdges: readonly RepositorySymbolGraphEdge[];
} {
  const allEdges = dedupeGraphEdges([
    ...params.semanticEdges.allEdges,
    ...params.textEdges.allEdges,
  ]).sort(compareGraphEdges);
  const visibleEdges = dedupeGraphEdges([
    ...params.semanticEdges.visibleEdges,
    ...params.textEdges.visibleEdges,
  ])
    .sort(compareGraphEdges)
    .slice(0, params.edgeLimit);

  return {
    allEdges: Object.freeze(allEdges),
    visibleEdges: Object.freeze(visibleEdges),
  };
}

async function filterGraphEdgesByQuery(params: {
  files: readonly FileEntry[];
  edges: readonly RepositorySymbolGraphEdge[];
  edgeLimit: number;
  resolutionKind: RepositorySymbolReferenceResolutionKind | null;
  resolutionDetail: string | null;
  referenceLine: number | null;
  referenceColumn: number | null;
}): Promise<{
  allEdges: readonly RepositorySymbolGraphEdge[];
  visibleEdges: readonly RepositorySymbolGraphEdge[];
}> {
  const allEdges = params.edges.filter((edge) =>
    doesGraphEdgeMatchQueryFilters(edge, {
      resolutionKind: params.resolutionKind,
      resolutionDetail: params.resolutionDetail,
      referenceLine: params.referenceLine,
      referenceColumn: params.referenceColumn,
    }),
  );
  if (allEdges.length === 0) {
    return EMPTY_GRAPH_EDGES;
  }

  const visibleEdgesWithoutSnippets = allEdges.slice(0, params.edgeLimit);
  const filesByPath = new Map(params.files.map((file) => [file.path, file]));
  const snippetsByPath = await loadVisibleGraphEdgeSnippets(
    visibleEdgesWithoutSnippets.map((edge) => ({
      referencePath: edge.referencePath,
      referenceLine: edge.referenceLine,
    })),
    filesByPath,
  );
  const visibleEdges = visibleEdgesWithoutSnippets.map((edge) =>
    Object.freeze<RepositorySymbolGraphEdge>({
      ...edge,
      snippet:
        snippetsByPath.get(`${edge.referencePath}:${edge.referenceLine}`) ??
        `${edge.referenceLine}: (unavailable)`,
    }),
  );

  return {
    allEdges: Object.freeze(allEdges),
    visibleEdges: Object.freeze(visibleEdges),
  };
}

function doesGraphEdgeMatchQueryFilters(
  edge: RepositorySymbolGraphEdge,
  filters: {
    resolutionKind: RepositorySymbolReferenceResolutionKind | null;
    resolutionDetail: string | null;
    referenceLine: number | null;
    referenceColumn: number | null;
  },
): boolean {
  if (
    filters.resolutionKind !== null &&
    edge.resolutionKind !== filters.resolutionKind
  ) {
    return false;
  }

  if (
    filters.resolutionDetail !== null &&
    !doesResolutionDetailMatchFilter(
      edge.resolutionDetail ?? null,
      filters.resolutionDetail,
    )
  ) {
    return false;
  }

  if (
    filters.referenceLine !== null &&
    edge.referenceLine !== filters.referenceLine
  ) {
    return false;
  }

  if (
    filters.referenceColumn !== null &&
    edge.referenceColumn !== filters.referenceColumn
  ) {
    return false;
  }

  return true;
}

function doesResolutionDetailMatchFilter(
  resolutionDetail: string | null,
  filter: string,
): boolean {
  if (!resolutionDetail) {
    return false;
  }

  if (resolutionDetail === filter) {
    return true;
  }

  const fragments = new Set<string>([resolutionDetail]);
  for (const token of resolutionDetail.split(/[:./\\]+/).filter(Boolean)) {
    fragments.add(token);
  }

  for (const match of resolutionDetail.matchAll(/[:./\\]+/g)) {
    const separator = match[0] ?? "";
    const offset = match.index ?? -1;
    if (!separator || offset < 0) {
      continue;
    }

    const suffix = resolutionDetail.slice(offset + separator.length);
    if (suffix) {
      fragments.add(suffix);
    }
  }

  return fragments.has(filter);
}

function filterGraphDefinitionsByEdges(params: {
  definitions: readonly RepositorySymbolDefinition[];
  edges: readonly RepositorySymbolGraphEdge[];
}): readonly RepositorySymbolDefinition[] {
  if (params.definitions.length === 0 || params.edges.length === 0) {
    return [];
  }

  const definitionKeys = new Set(
    params.edges.map((edge) =>
      createDefinitionLookupKey({
        path: edge.definitionPath,
        line: edge.definitionLine,
        kind: edge.definitionKind,
        name: edge.definitionName,
      }),
    ),
  );

  return Object.freeze(
    params.definitions.filter((definition) =>
      definitionKeys.has(createDefinitionLookupKey(definition)),
    ),
  );
}

async function buildUsageFilteredGraphView(params: {
  files: readonly FileEntry[];
  projects: readonly RepositoryProjectSignal[];
  definitions: readonly RepositorySymbolDefinition[];
  edges: readonly RepositorySymbolGraphEdge[];
  fileLimit: number | null;
  projectLimit: number | null;
}): Promise<{
  allFiles: readonly RepositorySymbolReference[];
  visibleFiles: readonly RepositorySymbolReference[];
  hiddenFileCount: number;
  allProjects: readonly {
    root: string;
    families: readonly RepositoryProjectFamily[];
    matchedFileCount: number;
    totalReferenceCount: number;
  }[];
  visibleProjects: readonly {
    root: string;
    families: readonly RepositoryProjectFamily[];
    matchedFileCount: number;
    totalReferenceCount: number;
  }[];
  hiddenProjectCount: number;
  totalReferenceCount: number;
}> {
  if (params.edges.length === 0) {
    return {
      allFiles: [],
      visibleFiles: [],
      hiddenFileCount: 0,
      allProjects: [],
      visibleProjects: [],
      hiddenProjectCount: 0,
      totalReferenceCount: 0,
    };
  }

  const definitionLinesByPath = groupDefinitionLinesByPath(params.definitions);
  const filesByPath = new Map(params.files.map((file) => [file.path, file]));
  const groupedEdgesByPath = new Map<string, RepositorySymbolGraphEdge[]>();

  for (const edge of params.edges) {
    const group = groupedEdgesByPath.get(edge.referencePath) ?? [];
    group.push(edge);
    groupedEdgesByPath.set(edge.referencePath, group);
  }

  const allFiles = (
    await Promise.all(
      [...groupedEdgesByPath.entries()].map(async ([filePath, edges]) => {
        const file = filesByPath.get(filePath);
        if (!file) {
          return null;
        }

        return hydrateGraphReferenceFile(file, {
          edges,
          definitionLines:
            definitionLinesByPath.get(file.path) ?? EMPTY_NUMBERS,
        });
      }),
    )
  )
    .filter((file): file is RepositorySymbolReference => file !== null)
    .sort(compareGraphReferenceFiles);
  const visibleFiles =
    params.fileLimit === null
      ? allFiles
      : allFiles.slice(0, params.fileLimit);
  const totalReferenceCount = allFiles.reduce((sum, file) => sum + file.count, 0);
  const allProjects = aggregateReferenceProjects({
    files: allFiles,
    projects: params.projects,
  });
  const visibleProjects =
    params.projectLimit === null
      ? allProjects
      : allProjects.slice(0, params.projectLimit);

  return {
    allFiles: Object.freeze(allFiles),
    visibleFiles: Object.freeze(visibleFiles),
    hiddenFileCount: Math.max(0, allFiles.length - visibleFiles.length),
    allProjects: Object.freeze(allProjects),
    visibleProjects: Object.freeze(visibleProjects),
    hiddenProjectCount: Math.max(0, allProjects.length - visibleProjects.length),
    totalReferenceCount,
  };
}

async function loadVisibleGraphEdgeSnippets(
  edges: readonly {
    referencePath: string;
    referenceLine: number;
  }[],
  filesByPath: ReadonlyMap<string, FileEntry>,
): Promise<ReadonlyMap<string, string>> {
  const snippetsByPath = new Map<string, string>();
  if (edges.length === 0) {
    return snippetsByPath;
  }

  const uniquePaths = [...new Set(edges.map((edge) => edge.referencePath))];
  await Promise.all(
    uniquePaths.map(async (referencePath) => {
      const file = filesByPath.get(referencePath);
      if (!file) {
        return;
      }

      const content = await readFile(file.absolutePath, "utf8");
      const lines = content.split(/\r?\n/);
      for (const edge of edges) {
        if (edge.referencePath !== referencePath) {
          continue;
        }

        snippetsByPath.set(
          `${edge.referencePath}:${edge.referenceLine}`,
          formatReferenceSnippet(lines[edge.referenceLine - 1] ?? "", edge.referenceLine),
        );
      }
    }),
  );

  return snippetsByPath;
}

function aggregateDefinitionReferenceCounts(
  _files: readonly RepositorySymbolReference[],
  edges: readonly RepositorySymbolGraphEdge[],
): ReadonlyMap<
  string,
  { matchedFileCount: number; totalReferenceCount: number }
> {
  const countsByDefinition = new Map<
    string,
    { matchedFileCount: number; totalReferenceCount: number; paths: Set<string> }
  >();

  for (const edge of edges) {
    const key = createDefinitionLookupKey({
      path: edge.definitionPath,
      line: edge.definitionLine,
      kind: edge.definitionKind,
      name: edge.definitionName,
    });
    const counts = countsByDefinition.get(key) ?? {
      matchedFileCount: 0,
      totalReferenceCount: 0,
      paths: new Set<string>(),
    };
    counts.totalReferenceCount += 1;
    counts.paths.add(edge.referencePath);
    countsByDefinition.set(key, counts);
  }

  return new Map(
    [...countsByDefinition.entries()].map(([key, counts]) => [
      key,
      {
        matchedFileCount: counts.paths.size,
        totalReferenceCount: counts.totalReferenceCount,
      },
    ]),
  );
}

function resolveGraphDefinitionCounts(params: {
  definition: RepositorySymbolDefinition;
  countsByDefinition: ReadonlyMap<
    string,
    { matchedFileCount: number; totalReferenceCount: number }
  >;
  fallbackMatchedFileCount: number;
  fallbackTotalReferenceCount: number;
  matchedDefinitionCount: number;
}): {
  matchedFileCount: number;
  totalReferenceCount: number;
} {
  const counts =
    params.countsByDefinition.get(createDefinitionLookupKey(params.definition)) ??
    EMPTY_COUNTS;
  if (
    (counts.matchedFileCount > 0 || counts.totalReferenceCount > 0) ||
    params.matchedDefinitionCount !== 1 ||
    params.fallbackMatchedFileCount === 0
  ) {
    return counts;
  }

  return {
    matchedFileCount: params.fallbackMatchedFileCount,
    totalReferenceCount: params.fallbackTotalReferenceCount,
  };
}

function groupDefinitionLinesByPath(
  definitions: readonly RepositorySymbolDefinition[],
): ReadonlyMap<string, ReadonlySet<number>> {
  const linesByPath = new Map<string, Set<number>>();

  for (const definition of definitions) {
    const lines = linesByPath.get(definition.path) ?? new Set<number>();
    lines.add(definition.line);
    linesByPath.set(definition.path, lines);
  }

  return new Map(
    [...linesByPath.entries()].map(([path, lines]) => [
      path,
      Object.freeze(new Set(lines)),
    ]),
  );
}

async function hydrateGraphReferenceFile(
  file: FileEntry,
  params: {
    edges: readonly RepositorySymbolGraphEdge[];
    definitionLines: ReadonlySet<number>;
  },
): Promise<RepositorySymbolReference> {
  const content = await readFile(file.absolutePath, "utf8");
  const lines = content.split(/\r?\n/);
  const matchedLines = [...new Set(params.edges.map((edge) => edge.referenceLine))].sort(
    compareNumbers,
  );
  const visibleLines = matchedLines.slice(0, MAX_VISIBLE_REFERENCE_LINES);
  const visibleSnippets = visibleLines.map((lineNumber) =>
    formatReferenceSnippet(lines[lineNumber - 1] ?? "", lineNumber),
  );
  const definitionLines = [...params.definitionLines].sort(compareNumbers);
  const visibleDefinitionLines = definitionLines.slice(0, MAX_VISIBLE_REFERENCE_LINES);

  return Object.freeze({
    path: file.path,
    count: params.edges.length,
    lines: Object.freeze(visibleLines),
    snippets: Object.freeze(visibleSnippets),
    usageKinds: Object.freeze(
      [...new Set(params.edges.map((edge) => edge.usageKind))].sort(),
    ),
    hiddenLineCount: Math.max(0, matchedLines.length - visibleLines.length),
    definitionLines: Object.freeze(visibleDefinitionLines),
    hiddenDefinitionLineCount: Math.max(
      0,
      definitionLines.length - visibleDefinitionLines.length,
    ),
  });
}

function renderRepositorySymbolReferenceFile(
  file: RepositorySymbolReference,
): string {
  const lines = file.lines.join(", ");
  const hiddenLineSuffix =
    file.hiddenLineCount > 0
      ? file.hiddenLineCount === 1
        ? " (+1 more line)"
        : ` (+${file.hiddenLineCount} more lines)`
      : "";
  const definitionLines = file.definitionLines.join(", ");
  const hiddenDefinitionSuffix =
    file.hiddenDefinitionLineCount > 0
      ? file.hiddenDefinitionLineCount === 1
        ? " (+1 more def line)"
        : ` (+${file.hiddenDefinitionLineCount} more def lines)`
      : "";
  const definitionPart =
    file.definitionLines.length > 0 || file.hiddenDefinitionLineCount > 0
      ? ` | defs=${definitionLines || "(hidden only)"}${hiddenDefinitionSuffix}`
      : "";
  const usagePart =
    file.usageKinds.length > 0
      ? ` | usage=${file.usageKinds.join(",")}`
      : "";
  const snippetPart =
    file.snippets.length > 0
      ? ` | snippets=${file.snippets.join(" || ")}`
      : "";
  return `- ${file.path} | count=${file.count} | lines=${lines || "(none)"}${hiddenLineSuffix}${definitionPart}${usagePart}${snippetPart}`;
}

function compareGraphReferenceFiles(
  left: RepositorySymbolReference,
  right: RepositorySymbolReference,
): number {
  const definitionDifference =
    Number(right.definitionLines.length > 0) - Number(left.definitionLines.length > 0);
  if (definitionDifference !== 0) {
    return definitionDifference;
  }

  const countDifference = right.count - left.count;
  if (countDifference !== 0) {
    return countDifference;
  }

  return left.path.localeCompare(right.path);
}

function isJsTsSemanticGraphDefinition(
  definition: RepositorySymbolDefinition,
): boolean {
  return (
    definition.family === "js-ts" &&
    JS_TS_SEMANTIC_GRAPH_KINDS.has(definition.kind)
  );
}

function shouldKeepSemanticGraphEdge(
  edge: RepositorySymbolReferenceEdgeEntry,
  aliasBridgeDefinitionKeys: ReadonlySet<string>,
): boolean {
  if (
    edge.usageKind !== "export" ||
    !aliasBridgeDefinitionKeys.has(
      createDefinitionLookupKey({
        path: edge.definitionPath,
        line: edge.definitionLine,
        kind: edge.definitionKind,
        name: edge.definitionName,
      }),
    )
  ) {
    return true;
  }

  return !(
    edge.referencePath === edge.definitionPath &&
    edge.referenceLine === edge.definitionLine
  );
}

function compareReferenceEdges(
  left: RepositorySymbolReferenceEdgeEntry,
  right: RepositorySymbolReferenceEdgeEntry,
): number {
  const definitionPathDifference = left.definitionPath.localeCompare(
    right.definitionPath,
  );
  if (definitionPathDifference !== 0) {
    return definitionPathDifference;
  }

  const definitionLineDifference = left.definitionLine - right.definitionLine;
  if (definitionLineDifference !== 0) {
    return definitionLineDifference;
  }

  const referencePathDifference = left.referencePath.localeCompare(
    right.referencePath,
  );
  if (referencePathDifference !== 0) {
    return referencePathDifference;
  }

  const referenceLineDifference = left.referenceLine - right.referenceLine;
  if (referenceLineDifference !== 0) {
    return referenceLineDifference;
  }

  return left.referenceColumn - right.referenceColumn;
}

function createGraphEdgeLookupKey(edge: RepositorySymbolGraphEdge): string {
  return [
    edge.definitionPath,
    edge.definitionLine,
    edge.definitionKind,
    edge.definitionName,
    edge.referencePath,
    edge.referenceLine,
    edge.referenceColumn,
    edge.usageKind,
  ].join(":");
}

function dedupeGraphEdges(
  edges: readonly RepositorySymbolGraphEdge[],
): RepositorySymbolGraphEdge[] {
  if (edges.length <= 1) {
    return edges.slice();
  }

  const unique = new Map<string, RepositorySymbolGraphEdge>();
  for (const edge of edges) {
    const key = createGraphEdgeLookupKey(edge);
    const existing = unique.get(key);
    if (!existing || existing.source === "text") {
      unique.set(key, edge);
    }
  }

  return [...unique.values()];
}

function countGraphEdgeSources(
  edges: readonly RepositorySymbolGraphEdge[],
): {
  semantic: number;
  text: number;
} {
  let semantic = 0;
  let text = 0;

  for (const edge of edges) {
    if (edge.source === "semantic") {
      semantic += 1;
      continue;
    }

    text += 1;
  }

  return {
    semantic,
    text,
  };
}

function deriveRepositorySymbolSemanticCoverage(params: {
  semanticDefinitionCount: number;
  matchedSemanticEdgeCount: number;
  matchedTextEdgeCount: number;
}): RepositorySymbolGraph["semanticCoverage"] {
  if (
    params.semanticDefinitionCount === 0 &&
    params.matchedSemanticEdgeCount === 0
  ) {
    return "none";
  }

  if (params.matchedTextEdgeCount === 0) {
    return "complete-for-visible-results";
  }

  return "partial";
}

function compareGraphEdges(
  left: RepositorySymbolGraphEdge,
  right: RepositorySymbolGraphEdge,
): number {
  const definitionPathDifference = left.definitionPath.localeCompare(
    right.definitionPath,
  );
  if (definitionPathDifference !== 0) {
    return definitionPathDifference;
  }

  const definitionLineDifference = left.definitionLine - right.definitionLine;
  if (definitionLineDifference !== 0) {
    return definitionLineDifference;
  }

  const referencePathDifference = left.referencePath.localeCompare(
    right.referencePath,
  );
  if (referencePathDifference !== 0) {
    return referencePathDifference;
  }

  const referenceLineDifference = left.referenceLine - right.referenceLine;
  if (referenceLineDifference !== 0) {
    return referenceLineDifference;
  }

  const referenceColumnDifference = left.referenceColumn - right.referenceColumn;
  if (referenceColumnDifference !== 0) {
    return referenceColumnDifference;
  }

  const usageKindDifference = left.usageKind.localeCompare(right.usageKind);
  if (usageKindDifference !== 0) {
    return usageKindDifference;
  }

  return left.source.localeCompare(right.source);
}

function compareTextGraphOccurrences(
  left: {
    path: string;
    line: number;
    column: number;
    usageKind: RepositorySymbolReferenceUsageKind;
  },
  right: {
    path: string;
    line: number;
    column: number;
    usageKind: RepositorySymbolReferenceUsageKind;
  },
): number {
  const pathDifference = left.path.localeCompare(right.path);
  if (pathDifference !== 0) {
    return pathDifference;
  }

  const lineDifference = left.line - right.line;
  if (lineDifference !== 0) {
    return lineDifference;
  }

  const columnDifference = left.column - right.column;
  if (columnDifference !== 0) {
    return columnDifference;
  }

  return left.usageKind.localeCompare(right.usageKind);
}

function createDefinitionLookupKey(definition: {
  path: string;
  line: number;
  kind: RepositorySymbolDefinition["kind"];
  name: string;
}): string {
  return `${definition.path}:${definition.line}:${definition.kind}:${definition.name}`;
}

function createPathLineLookupKey(params: {
  path: string;
  line: number;
}): string {
  return `${params.path}:${params.line}`;
}

function resolveEligibleProjectRoots(
  projects: readonly RepositoryProjectSignal[],
  filters: {
    family?: RepositoryProjectFamily;
    root?: string | null;
  },
): ReadonlySet<string> | null {
  const filteredProjects = projects.filter((project) => {
    if (filters.family && project.family !== filters.family) {
      return false;
    }
    if (filters.root && project.root !== filters.root) {
      return false;
    }
    return true;
  });

  if (filteredProjects.length === 0) {
    return filters.root && filters.root !== "." ? new Set<string>() : null;
  }

  if (!filters.family && !filters.root) {
    return null;
  }

  return new Set(filteredProjects.map((project) => project.root));
}

function isFileWithinEligibleProjectRoot(
  filePath: string,
  projectRoots: readonly string[],
  eligibleProjectRoots: ReadonlySet<string> | null,
): boolean {
  if (!eligibleProjectRoots) {
    return true;
  }

  const ownerRoot = resolveRepositoryOwnerRootFromRoots(filePath, projectRoots);
  if (!ownerRoot) {
    return false;
  }

  return eligibleProjectRoots.has(ownerRoot);
}

function isFileWithinPathFilter(filePath: string, pathFilter: string): boolean {
  if (pathFilter === ".") {
    return true;
  }

  return filePath === pathFilter || filePath.startsWith(`${pathFilter}/`);
}

function normalizeWorkspacePath(workspaceRoot: string, path: string): string {
  return toWorkspaceRelativePath(workspaceRoot, path, {
    allowWorkspaceRoot: true,
  });
}

function resolvePositiveLimit(value?: number): number | null {
  if (value === undefined) {
    return null;
  }

  return Number.isInteger(value) && value > 0 ? value : null;
}

function formatProjectFamily(family: RepositoryProjectFamily): string {
  switch (family) {
    case "js-ts":
      return "js/ts";
    default:
      return family;
  }
}

function formatReferenceSnippet(line: string, lineNumber: number): string {
  const compact = line.trim().replace(/\s+/g, " ");
  const shortened =
    compact.length > 120 ? `${compact.slice(0, 117)}...` : compact;
  return `${lineNumber}: ${shortened || "(blank)"}`;
}

function aggregateReferenceProjects(params: {
  files: readonly RepositorySymbolReference[];
  projects: readonly RepositoryProjectSignal[];
}): readonly {
  root: string;
  families: readonly RepositoryProjectFamily[];
  matchedFileCount: number;
  totalReferenceCount: number;
}[] {
  if (params.files.length === 0 || params.projects.length === 0) {
    return [];
  }

  const projectRoots = getRepositoryProjectRootsBySpecificity(params.projects);
  const projectFamiliesByRoot = new Map<string, Set<RepositoryProjectFamily>>();

  for (const project of params.projects) {
    const families = projectFamiliesByRoot.get(project.root) ?? new Set();
    families.add(project.family);
    projectFamiliesByRoot.set(project.root, families);
  }

  const countsByRoot = new Map<
    string,
    { matchedFileCount: number; totalReferenceCount: number }
  >();

  for (const file of params.files) {
    const ownerRoot = resolveRepositoryOwnerRootFromRoots(
      file.path,
      projectRoots,
    );
    if (!ownerRoot) {
      continue;
    }

    const existing = countsByRoot.get(ownerRoot) ?? {
      matchedFileCount: 0,
      totalReferenceCount: 0,
    };
    existing.matchedFileCount += 1;
    existing.totalReferenceCount += file.count;
    countsByRoot.set(ownerRoot, existing);
  }

  return Object.freeze(
    [...countsByRoot.entries()]
      .map(([root, counts]) => ({
        root,
        families: Object.freeze(
          [...(projectFamiliesByRoot.get(root) ?? new Set())].sort(),
        ),
        matchedFileCount: counts.matchedFileCount,
        totalReferenceCount: counts.totalReferenceCount,
      }))
      .sort((left, right) => {
        const fileDifference = right.matchedFileCount - left.matchedFileCount;
        if (fileDifference !== 0) {
          return fileDifference;
        }

        const referenceDifference =
          right.totalReferenceCount - left.totalReferenceCount;
        if (referenceDifference !== 0) {
          return referenceDifference;
        }

        return left.root.localeCompare(right.root);
      }),
  );
}

function compareNumbers(left: number, right: number): number {
  return left - right;
}

const EMPTY_COUNTS = Object.freeze({
  matchedFileCount: 0,
  totalReferenceCount: 0,
});
const EMPTY_GRAPH_EDGES = Object.freeze({
  allEdges: Object.freeze([] as RepositorySymbolGraphEdge[]),
  visibleEdges: Object.freeze([] as RepositorySymbolGraphEdge[]),
});
const EMPTY_TEXT_FALLBACK_GRAPH_OCCURRENCES = Object.freeze(
  [] as {
    path: string;
    line: number;
    column: number;
    usageKind: RepositorySymbolReferenceUsageKind;
    definition: RepositorySymbolDefinition;
    resolutionKind: RepositorySymbolReferenceResolutionKind | null;
    resolutionDetail: string | null;
  }[],
);
const MAX_VISIBLE_REFERENCE_LINES = 5;
const EMPTY_NUMBERS = Object.freeze(new Set<number>()) as ReadonlySet<number>;
