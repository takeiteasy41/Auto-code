import { readFile } from "node:fs/promises";
import ts from "typescript";
import type {
  FileEntry,
  RepositoryProjectFamily,
  RepositoryProjectSignal,
  RepositorySymbolDefinitionEntry,
  RepositorySymbolReferenceEdgeEntry,
  RepositorySymbolKind,
  RepositorySymbolReferenceUsageKind,
} from "./types.js";
import type {
  GetRepositorySymbolReferencesRequest,
  RepositorySymbolAggregationMode,
  RepositorySymbolDefinition,
  RepositorySymbolNarrowingFilter,
  RepositorySymbolReference,
  RepositorySymbolReferenceProject,
  RepositorySymbolReferences,
} from "./repositoryContextTypes.js";
import { resolveLocalDependencyPath } from "./dependencyPathResolver.js";
import {
  compareRepositoryProjectRootSpecificity,
  getRepositoryProjectRootsBySpecificity,
  isPathWithinRepositoryProjectRoot,
  resolveRepositoryOwnerRootFromRoots,
} from "./repositoryProjectModel.js";
import { loadGoModulePathForRoot } from "./repositoryGoModulePath.js";
import { isRepositoryProjectProfile } from "./repositoryProjectProfiles.js";
import { toWorkspaceRelativePath } from "./repositoryPathUtils.js";

const JS_TS_EXTENSIONS = new Set([
  ".ts",
  ".mts",
  ".cts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
]);
const PYTHON_EXTENSIONS = new Set([".py"]);
const JAVA_EXTENSIONS = new Set([".java"]);
const GO_EXTENSIONS = new Set([".go"]);
const RUST_EXTENSIONS = new Set([".rs"]);

const MAX_VISIBLE_REFERENCE_LINES = 5;
const MAX_VISIBLE_DEFINITIONS = 5;
const SUPPORTED_JS_TS_SEMANTIC_REFERENCE_KINDS: ReadonlySet<
  RepositorySymbolDefinitionEntry["kind"]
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

export type ReferenceSanitizerState = {
  inBlockComment: boolean;
  inPythonTripleQuote: `"""` | `'''` | null;
  inBacktickString: boolean;
};

type RustUseLineTrackingState = {
  active: boolean;
  braceDepth: number;
};

type JavaTypeClauseKind = "extends" | "implements";

type JavaTypeClauseLineTrackingState = {
  activeClause: JavaTypeClauseKind | null;
};

export type JavaImportWildcardRelation = {
  packageName: string;
  statement: string;
  importedName: string | null;
  ownerTypeName: string | null;
  isStatic: boolean;
  line: number;
  column: number;
};

type GoImportLineTrackingState = {
  active: boolean;
  parenDepth: number;
};

type PythonImportLineTrackingState = {
  active: boolean;
  parenDepth: number;
  explicitLineContinuation: boolean;
};

export type PythonImportAliasRelation =
  | {
      type: "named";
      sourcePath: string;
      modulePath: string;
      importedName: string;
      localName: string;
      line: number;
      column: number;
    }
  | {
      type: "wildcard";
      sourcePath: string;
      modulePath: string;
      statement: string;
      line: number;
      column: number;
    };

export type PythonImportModuleRelation = {
  sourcePath: string;
  modulePath: string;
  importReferenceName: string;
  memberReferencePrefix: string;
  line: number;
  column: number;
};

export type PythonImportStatementRecord = {
  statement: string;
  startLine: number;
};

export type PythonImportSourcePathResolver = (params: {
  moduleSpecifier: string;
  fromPath: string;
}) => string | null;

type GoImportRelation = {
  importPath: string;
  localName: string;
  isExplicitAlias: boolean;
  isDotImport: boolean;
  isBlankImport: boolean;
};

type GoImportDefinitionCandidate = {
  definitionKey: string;
  name: string;
  path: string;
  line: number;
  ownerRoot: string | null;
};

type PythonImportDefinitionCandidate = {
  definitionKey: string;
  name: string;
  ownerRoot: string | null;
};

type JavaImportDefinitionCandidate = {
  definitionKey: string;
  name: string;
  kind: RepositorySymbolKind;
  path: string;
  line: number;
  ownerRoot: string | null;
};

type RustImportDefinitionCandidate = {
  definitionKey: string;
  ownerRoot: string | null;
};

export type RepositorySymbolReferenceTextOccurrence = {
  line: number;
  column: number;
  usageKind: RepositorySymbolReferenceUsageKind;
};

export type RepositorySymbolReferenceFileMatch = RepositorySymbolReference & {
  occurrenceKeys: readonly string[];
  occurrences: readonly RepositorySymbolReferenceTextOccurrence[];
};

type SymbolReferenceFileMatch = RepositorySymbolReferenceFileMatch & {
  source: "semantic" | "text";
};

const EMPTY_DEFINITION_KEYS = Object.freeze(new Set<string>());
const JAVA_SAME_PACKAGE_TYPE_REFERENCE_USAGE_KINDS = new Set<
  RepositorySymbolReferenceUsageKind
>(["read", "new", "extends", "implements"]);

export async function loadRepositorySymbolReferences(
  params: GetRepositorySymbolReferencesRequest & {
    workspaceRoot: string;
    files: readonly FileEntry[];
    projects: readonly RepositoryProjectSignal[];
    definitions: readonly RepositorySymbolDefinitionEntry[];
    referenceEdges: readonly RepositorySymbolReferenceEdgeEntry[];
  },
): Promise<RepositorySymbolReferences> {
  const requestedResolutionDetail = params.resolutionDetail?.trim();
  const hasDefinitionScopeFilter =
    params.resolutionKind !== undefined ||
    (requestedResolutionDetail !== undefined &&
      requestedResolutionDetail.length > 0) ||
    params.referenceLine !== undefined ||
    params.referenceColumn !== undefined;
  if (hasDefinitionScopeFilter) {
    const { loadRepositorySymbolGraph } = await import("./repositorySymbolGraph.js");
    const graph = await loadRepositorySymbolGraph({
      ...params,
      edgeLimit: Math.max(resolvePositiveLimit(params.limit) ?? 0, 1000),
    });
    return Object.freeze({
      requestedName: graph.requestedName,
      kind: graph.kind,
      family: graph.family,
      root: graph.root,
      path: graph.path,
      definitionPath: graph.definitionPath,
      definitionLine: graph.definitionLine,
      usageKind: graph.usageKind,
      resolutionKind: graph.resolutionKind,
      resolutionDetail: graph.resolutionDetail,
      referenceLine: graph.referenceLine,
      referenceColumn: graph.referenceColumn,
      projectLimit: graph.projectLimit,
      found: graph.found,
      matchedDefinitionCount: graph.matchedDefinitionCount,
      hiddenDefinitionCount: graph.hiddenDefinitionCount,
      matchedFileCount: graph.matchedFileCount,
      hiddenFileCount: graph.hiddenFileCount,
      matchedProjectCount: graph.matchedProjectCount,
      hiddenProjectCount: graph.hiddenProjectCount,
      totalReferenceCount: graph.totalReferenceCount,
      aggregationMode: graph.aggregationMode,
      narrowingFilters: graph.narrowingFilters,
      definitions: Object.freeze(
        graph.definitions.map((definition) => ({
          name: definition.name,
          kind: definition.kind,
          path: definition.path,
          line: definition.line,
          family: definition.family,
          root: definition.root,
          signature: definition.signature,
        })),
      ),
      projects: graph.projects,
      files: graph.files,
    });
  }
  const { result } = await loadRepositorySymbolReferenceMatches(params);
  return result;
}

export async function loadRepositorySymbolReferenceMatches(
  params: GetRepositorySymbolReferencesRequest & {
    workspaceRoot: string;
    files: readonly FileEntry[];
    projects: readonly RepositoryProjectSignal[];
    definitions: readonly RepositorySymbolDefinitionEntry[];
    referenceEdges: readonly RepositorySymbolReferenceEdgeEntry[];
  },
): Promise<{
  result: RepositorySymbolReferences;
  matchedFiles: readonly RepositorySymbolReferenceFileMatch[];
  matchedDefinitions: readonly RepositorySymbolDefinitionEntry[];
  compatibleDefinitionKeysByPath: ReadonlyMap<string, ReadonlySet<string>>;
}> {
  const projectRoots = getRepositoryProjectRootsBySpecificity(params.projects);
  const normalizedRoot = params.root
    ? normalizeWorkspacePath(params.workspaceRoot, params.root)
    : null;
  const normalizedPath = params.path
    ? normalizeWorkspacePath(params.workspaceRoot, params.path)
    : null;
  const normalizedDefinitionPath = params.definitionPath
    ? normalizeWorkspacePath(params.workspaceRoot, params.definitionPath)
    : null;
  const projectLimit = resolvePositiveLimit(params.projectLimit);
  const fileLimit = resolvePositiveLimit(params.limit);
  const requestedName = params.name.trim();
  const requestedUsageKind = params.usageKind ?? null;
  const requestedResolutionKind = params.resolutionKind ?? null;
  const requestedResolutionDetail =
    params.resolutionDetail?.trim().length
      ? params.resolutionDetail.trim()
      : null;
  const requestedReferenceLine = params.referenceLine ?? null;
  const requestedReferenceColumn = params.referenceColumn ?? null;
  const eligibleProjectRoots = resolveEligibleProjectRoots(params.projects, {
    family: params.family,
    root: normalizedRoot,
  });
  const initialMatchedDefinitions = matchRepositorySymbolDefinitions({
    workspaceRoot: params.workspaceRoot,
    name: requestedName,
    kind: params.kind,
    family: params.family,
    root: params.root,
    path: params.path,
    definitionPath: params.definitionPath,
    definitionLine: params.definitionLine,
    definitions: params.definitions,
  });
  const seededMatchedDefinitions =
    initialMatchedDefinitions.length === 0
      ? await bootstrapPythonAliasMatchedDefinitions({
          workspaceRoot: params.workspaceRoot,
          requestedName,
          requestedKind: params.kind ?? null,
          requestedFamily: params.family ?? null,
          requestedRoot: params.root,
          requestedDefinitionPath: normalizedDefinitionPath,
          requestedDefinitionLine: params.definitionLine ?? null,
          normalizedPath,
          files: params.files,
          projects: params.projects,
          definitions: params.definitions,
          projectRoots,
          eligibleProjectRoots,
        })
      : initialMatchedDefinitions;
  const [
    pythonReferenceNamesByPath,
    javaImportReferenceNamesByPath,
    goImportReferenceNamesByPath,
    jsTsAliasReferenceNamesByPath,
    rustAliasReferenceNamesByPath,
  ] = await Promise.all([
    buildPythonAliasReferenceNamesByPath({
      workspaceRoot: params.workspaceRoot,
      files: params.files,
      projects: params.projects,
      matchedDefinitions: seededMatchedDefinitions,
      normalizedPath,
      projectRoots,
      eligibleProjectRoots,
    }),
    buildJavaImportReferenceNamesByPath({
      files: params.files,
      matchedDefinitions: seededMatchedDefinitions,
      normalizedPath,
      projectRoots,
      eligibleProjectRoots,
    }),
    buildGoImportReferenceNamesByPath({
      files: params.files,
      projects: params.projects,
      matchedDefinitions: seededMatchedDefinitions,
      normalizedPath,
      projectRoots,
      eligibleProjectRoots,
    }),
    buildJsTsAliasReferenceNamesByPath({
      workspaceRoot: params.workspaceRoot,
      files: params.files,
      matchedDefinitions: seededMatchedDefinitions,
      requestedName,
      normalizedPath,
      projectRoots,
      eligibleProjectRoots,
    }),
    buildRustAliasReferenceNamesByPath({
      files: params.files,
      matchedDefinitions: seededMatchedDefinitions,
      normalizedPath,
      projectRoots,
      eligibleProjectRoots,
    }),
  ]);
  const goNarrowedDefinitions = narrowImportMatchedDefinitions({
    matchedDefinitions: seededMatchedDefinitions,
    requestedFamily: params.family ?? null,
    requestedUsageKind,
    targetFamily: "go",
    allowedUsageKinds: ["import", "call", "read", "write"],
    compatibleDefinitionKeys:
      goImportReferenceNamesByPath.compatibleDefinitionKeys,
  });
  const matchedDefinitions = narrowImportMatchedDefinitions({
    matchedDefinitions: goNarrowedDefinitions,
    requestedFamily: params.family ?? null,
    requestedUsageKind,
    targetFamily: "python",
    allowedUsageKinds: ["import", "call", "read", "write"],
    compatibleDefinitionKeys:
      pythonReferenceNamesByPath.compatibleDefinitionKeys,
  });
  const javaNarrowedDefinitions = narrowImportMatchedDefinitions({
    matchedDefinitions,
    requestedFamily: params.family ?? null,
    requestedUsageKind,
    targetFamily: "java",
    allowedUsageKinds: [
      "import",
      "call",
      "new",
      "extends",
      "implements",
      "read",
      "write",
    ],
    compatibleDefinitionKeys:
      javaImportReferenceNamesByPath.compatibleDefinitionKeys,
  });
  const rustNarrowedDefinitions = narrowImportMatchedDefinitions({
    matchedDefinitions: javaNarrowedDefinitions,
    requestedFamily: params.family ?? null,
    requestedUsageKind,
    targetFamily: "rust",
    allowedUsageKinds: ["import", "call", "read", "write"],
    compatibleDefinitionKeys:
      rustAliasReferenceNamesByPath.compatibleDefinitionKeys,
  });
  const effectiveMatchedDefinitions = rustNarrowedDefinitions;
  const ignoredDefinitionLines = mergeDefinitionLinesByPath([
    groupDefinitionLinesByPath(seededMatchedDefinitions),
    pythonReferenceNamesByPath.definitionLikeLinesByPath,
  ]);
  const semanticMatchedDefinitions = collectSemanticMatchedDefinitions(
    effectiveMatchedDefinitions,
    params.definitions,
    params.referenceEdges,
  );
  const semanticMatchedDefinitionKeys = new Set(
    semanticMatchedDefinitions.map(createDefinitionEdgeLookupKey),
  );
  const textMatchedDefinitions =
    requestedUsageKind === null
      ? effectiveMatchedDefinitions
      : effectiveMatchedDefinitions.filter(
          (definition) =>
            !semanticMatchedDefinitionKeys.has(
              createDefinitionEdgeLookupKey(definition),
            ),
        );
  const referenceNames = resolveTextReferenceNames({
    requestedName,
    matchedDefinitions:
      effectiveMatchedDefinitions.length === 0
        ? effectiveMatchedDefinitions
        : textMatchedDefinitions,
    requestedKind: params.kind ?? null,
    allowRequestedNameFallback: effectiveMatchedDefinitions.length === 0,
  });
  const textFallbackFamilies = resolveTextReferenceFamilies({
    requestedFamily: params.family ?? null,
    matchedDefinitions: effectiveMatchedDefinitions,
    textMatchedDefinitions,
  });
  const textReferenceNamesByPath = mergeReferenceNamesByPath([
    pythonReferenceNamesByPath.referenceNamesByPath,
    jsTsAliasReferenceNamesByPath,
    rustAliasReferenceNamesByPath.referenceNamesByPath,
  ]);
  const [semanticMatchedFiles, initialTextMatchedFiles] = await Promise.all([
    loadSemanticSymbolReferenceFiles({
      files: params.files,
      referenceEdges: params.referenceEdges,
      matchedDefinitions: semanticMatchedDefinitions,
      definitionLinesByPath: ignoredDefinitionLines,
      normalizedPath,
      projectRoots,
      eligibleProjectRoots,
      usageKind: requestedUsageKind,
    }),
    loadTextSymbolReferenceFiles({
      files: params.files,
      families: textFallbackFamilies,
      normalizedPath,
      projectRoots,
      eligibleProjectRoots,
      referenceNames,
      definitionLinesByPath: ignoredDefinitionLines,
      usageKind: requestedUsageKind,
      referenceNamesByPath: textReferenceNamesByPath,
      importOnlyReferenceNamesByPath: mergeReferenceNamesByPath([
        pythonReferenceNamesByPath.importOnlyReferenceNamesByPath,
        goImportReferenceNamesByPath.importOnlyReferenceNamesByPath,
        rustAliasReferenceNamesByPath.importOnlyReferenceNamesByPath,
      ]),
      rawImportReferenceNamesByPath:
        mergeReferenceNamesByPath([
          pythonReferenceNamesByPath.rawImportReferenceNamesByPath,
          javaImportReferenceNamesByPath.rawImportReferenceNamesByPath,
          goImportReferenceNamesByPath.rawImportReferenceNamesByPath,
          rustAliasReferenceNamesByPath.rawImportReferenceNamesByPath,
        ]),
    }),
  ]);
  const requestedNameFallbackFiles =
    semanticMatchedDefinitions.length === 0 ||
    semanticMatchedFiles.length > 0 ||
    initialTextMatchedFiles.length > 0
      ? ([] as readonly SymbolReferenceFileMatch[])
      : await loadTextSymbolReferenceFiles({
          files: params.files,
          families: resolveRequestedNameTextFallbackFamilies({
            requestedFamily: params.family ?? null,
            matchedDefinitions: semanticMatchedDefinitions,
          }),
          normalizedPath,
          projectRoots,
          eligibleProjectRoots,
           referenceNames: new Set([requestedName]),
           definitionLinesByPath: ignoredDefinitionLines,
           usageKind: requestedUsageKind,
           referenceNamesByPath: textReferenceNamesByPath,
           importOnlyReferenceNamesByPath: mergeReferenceNamesByPath([
             pythonReferenceNamesByPath.importOnlyReferenceNamesByPath,
             goImportReferenceNamesByPath.importOnlyReferenceNamesByPath,
             rustAliasReferenceNamesByPath.importOnlyReferenceNamesByPath,
           ]),
           rawImportReferenceNamesByPath:
             mergeReferenceNamesByPath([
               pythonReferenceNamesByPath.rawImportReferenceNamesByPath,
               javaImportReferenceNamesByPath.rawImportReferenceNamesByPath,
               goImportReferenceNamesByPath.rawImportReferenceNamesByPath,
               rustAliasReferenceNamesByPath.rawImportReferenceNamesByPath,
             ]),
         });
  const matchedFiles = [...mergeSymbolReferenceFiles([
    ...semanticMatchedFiles,
    ...initialTextMatchedFiles,
    ...requestedNameFallbackFiles,
  ])].sort(compareSymbolReferenceFiles);
  const javaCompatibilityFilteredMatchedFiles =
    filterMatchedFilesByCompatibilityMap({
      matchedFiles,
      requestedFamily: params.family ?? null,
      requestedUsageKind,
      targetFamily: "java",
      allowedUsageKinds: ["call", "new", "extends", "implements", "read", "write"],
      compatibleDefinitionKeysByPath:
        javaImportReferenceNamesByPath.compatibleDefinitionKeysByPath,
    });
  const compatibilityFilteredMatchedFiles =
    filterMatchedFilesByCompatibilityMap({
      matchedFiles: javaCompatibilityFilteredMatchedFiles,
      requestedFamily: params.family ?? null,
      requestedUsageKind,
      targetFamily: "rust",
      allowedUsageKinds: ["call", "read", "write"],
      compatibleDefinitionKeysByPath:
        rustAliasReferenceNamesByPath.compatibleDefinitionKeysByPath,
    });
  const pythonFileNarrowedDefinitions = narrowMatchedDefinitionsByFileCompatibility({
    matchedDefinitions: effectiveMatchedDefinitions,
    requestedFamily: params.family ?? null,
    requestedUsageKind,
    targetFamily: "python",
    allowedUsageKinds: ["import", "call", "read", "write"],
    compatibleDefinitionKeysByPath:
      pythonReferenceNamesByPath.compatibleDefinitionKeysByPath,
    matchedFiles: compatibilityFilteredMatchedFiles,
  });
  const javaFileNarrowedDefinitions = narrowMatchedDefinitionsByFileCompatibility({
    matchedDefinitions: pythonFileNarrowedDefinitions,
    requestedFamily: params.family ?? null,
    requestedUsageKind,
    targetFamily: "java",
    allowedUsageKinds: [
      "import",
      "call",
      "new",
      "extends",
      "implements",
      "read",
      "write",
    ],
    compatibleDefinitionKeysByPath:
      javaImportReferenceNamesByPath.compatibleDefinitionKeysByPath,
    matchedFiles: compatibilityFilteredMatchedFiles,
  });
  const finalMatchedDefinitions = narrowMatchedDefinitionsByFileCompatibility({
    matchedDefinitions: javaFileNarrowedDefinitions,
    requestedFamily: params.family ?? null,
    requestedUsageKind,
    targetFamily: "rust",
    allowedUsageKinds: ["import", "call", "read", "write"],
    compatibleDefinitionKeysByPath:
      rustAliasReferenceNamesByPath.compatibleDefinitionKeysByPath,
    matchedFiles: compatibilityFilteredMatchedFiles,
  });
  const pythonOwnerRootNarrowedDefinitions =
    narrowMatchedDefinitionsByMatchedFileOwnerRoots({
      matchedDefinitions: finalMatchedDefinitions,
      requestedFamily: params.family ?? null,
      requestedUsageKind,
      targetFamily: "python",
      allowedUsageKinds: ["import", "call", "read", "write"],
      matchedFiles: compatibilityFilteredMatchedFiles,
      resolveOwnerRoot: (path) => resolvePythonOwnerRoot(path, projectRoots),
    });
  const goOwnerRootNarrowedDefinitions =
    narrowMatchedDefinitionsByMatchedFileOwnerRoots({
      matchedDefinitions: pythonOwnerRootNarrowedDefinitions,
      requestedFamily: params.family ?? null,
      requestedUsageKind,
      targetFamily: "go",
      allowedUsageKinds: ["import", "call", "read", "write"],
      matchedFiles: compatibilityFilteredMatchedFiles,
      resolveOwnerRoot: (path) => resolveGoOwnerRoot(path, projectRoots),
    });
  const rustOwnerRootNarrowedDefinitions =
    narrowMatchedDefinitionsByMatchedFileOwnerRoots({
      matchedDefinitions: goOwnerRootNarrowedDefinitions,
      requestedFamily: params.family ?? null,
      requestedUsageKind,
      targetFamily: "rust",
      allowedUsageKinds: ["import", "call", "read", "write"],
      matchedFiles: compatibilityFilteredMatchedFiles,
      resolveOwnerRoot: (path) => resolveRustOwnerRoot(path, projectRoots),
    });
  const javaOwnerRootNarrowedDefinitions =
    narrowMatchedDefinitionsByMatchedFileOwnerRoots({
      matchedDefinitions: rustOwnerRootNarrowedDefinitions,
      requestedFamily: params.family ?? null,
      requestedUsageKind,
      targetFamily: "java",
      allowedUsageKinds: [
        "import",
        "call",
        "new",
        "extends",
        "implements",
        "read",
        "write",
      ],
      matchedFiles: compatibilityFilteredMatchedFiles,
      resolveOwnerRoot: (path) => resolveJavaOwnerRoot(path, projectRoots),
    });
  const jsTsSemanticEdgeNarrowedDefinitions =
    narrowJsTsSemanticMatchedDefinitionsByReferenceEdges({
      matchedDefinitions: javaOwnerRootNarrowedDefinitions,
      requestedFamily: params.family ?? null,
      requestedUsageKind,
      referenceEdges: params.referenceEdges,
      normalizedPath,
      projectRoots,
      eligibleProjectRoots,
    });
  const jsTsOwnerRootNarrowedDefinitions =
    narrowMatchedDefinitionsByMatchedFileOwnerRoots({
      matchedDefinitions: jsTsSemanticEdgeNarrowedDefinitions,
      requestedFamily: params.family ?? null,
      requestedUsageKind,
      targetFamily: "js-ts",
      allowedUsageKinds: [
        "import",
        "call",
        "read",
        "export",
        "type",
        "extends",
        "implements",
        "new",
        "write",
        "jsx",
      ],
      matchedFiles: compatibilityFilteredMatchedFiles,
      resolveOwnerRoot: (path) =>
        resolveRepositoryOwnerRootFromRoots(path, projectRoots),
    });
  const ownerRootFilteredMatchedFiles =
    filterLightweightMatchedFilesByDefinitionOwnerRoots({
      matchedFiles: compatibilityFilteredMatchedFiles,
      definitions: jsTsOwnerRootNarrowedDefinitions,
      requestedFamily: params.family ?? null,
      requestedUsageKind,
      projectRoots,
    });
  const mergedCompatibleDefinitionKeysByPath = mergeReferenceNamesByPath([
    pythonReferenceNamesByPath.compatibleDefinitionKeysByPath,
    goImportReferenceNamesByPath.compatibleDefinitionKeysByPath,
    javaImportReferenceNamesByPath.compatibleDefinitionKeysByPath,
    rustAliasReferenceNamesByPath.compatibleDefinitionKeysByPath,
  ]);
  const visibleDefinitions = prioritizeVisibleMatchedDefinitions({
    matchedDefinitions: jsTsOwnerRootNarrowedDefinitions,
    matchedFiles: ownerRootFilteredMatchedFiles,
    compatibleDefinitionKeysByPath: mergedCompatibleDefinitionKeysByPath,
  }).slice(0, MAX_VISIBLE_DEFINITIONS);
  const aggregationMode = deriveRepositorySymbolAggregationMode(
    jsTsOwnerRootNarrowedDefinitions,
  );
  const narrowingFilters = deriveRepositorySymbolNarrowingFilters({
    matchedDefinitions: jsTsOwnerRootNarrowedDefinitions,
    matchedFiles: ownerRootFilteredMatchedFiles,
  });
  const visibleFiles =
    fileLimit === null
      ? ownerRootFilteredMatchedFiles
      : ownerRootFilteredMatchedFiles.slice(0, fileLimit);
  const publicVisibleFiles = visibleFiles.map(stripSymbolReferenceFileMatch);
  const totalReferenceCount = ownerRootFilteredMatchedFiles.reduce(
    (sum, file) => sum + file.count,
    0,
  );
  const matchedProjects = aggregateSymbolReferenceProjects({
    matchedFiles: ownerRootFilteredMatchedFiles,
    projects: filterProjects(params.projects, {
      family: params.family,
      root: normalizedRoot,
    }),
  });
  const visibleProjects =
    projectLimit === null
      ? matchedProjects
      : matchedProjects.slice(0, projectLimit);

  return Object.freeze({
    result: Object.freeze({
      requestedName,
      kind: params.kind ?? null,
      family: params.family ?? null,
      root: normalizedRoot,
      path: normalizedPath,
      definitionPath: normalizedDefinitionPath,
      definitionLine: params.definitionLine ?? null,
      usageKind: requestedUsageKind,
      resolutionKind: requestedResolutionKind,
      resolutionDetail: requestedResolutionDetail,
      referenceLine: requestedReferenceLine,
      referenceColumn: requestedReferenceColumn,
      projectLimit,
      found: ownerRootFilteredMatchedFiles.length > 0,
      matchedDefinitionCount: jsTsOwnerRootNarrowedDefinitions.length,
      hiddenDefinitionCount: Math.max(
        0,
        jsTsOwnerRootNarrowedDefinitions.length - visibleDefinitions.length,
      ),
      matchedFileCount: ownerRootFilteredMatchedFiles.length,
      hiddenFileCount: Math.max(
        0,
        ownerRootFilteredMatchedFiles.length - visibleFiles.length,
      ),
      matchedProjectCount: matchedProjects.length,
      hiddenProjectCount: Math.max(
        0,
        matchedProjects.length - visibleProjects.length,
      ),
      totalReferenceCount,
      aggregationMode,
      narrowingFilters,
      definitions: Object.freeze(visibleDefinitions),
      projects: Object.freeze(visibleProjects),
      files: Object.freeze(publicVisibleFiles),
    }),
    matchedFiles: Object.freeze(ownerRootFilteredMatchedFiles),
    matchedDefinitions: Object.freeze(jsTsOwnerRootNarrowedDefinitions),
    compatibleDefinitionKeysByPath: mergedCompatibleDefinitionKeysByPath,
  });
}

export function matchRepositorySymbolDefinitions(params: {
  workspaceRoot: string;
  name: string;
  kind?: RepositorySymbolDefinitionEntry["kind"];
  family?: RepositoryProjectFamily;
  root?: string;
  path?: string;
  definitionPath?: string;
  definitionLine?: number;
  definitions: readonly RepositorySymbolDefinitionEntry[];
}): readonly RepositorySymbolDefinitionEntry[] {
  const normalizedRoot = params.root
    ? normalizeWorkspacePath(params.workspaceRoot, params.root)
    : null;
  const normalizedPath = params.path
    ? normalizeWorkspacePath(params.workspaceRoot, params.path)
    : null;
  const normalizedDefinitionPath = params.definitionPath
    ? normalizeWorkspacePath(params.workspaceRoot, params.definitionPath)
    : null;
  const requestedNameLower = params.name.trim().toLowerCase();

  const matchedDefinitions = params.definitions
    .filter((definition) =>
      definition.name.toLowerCase() === requestedNameLower,
    )
    .filter((definition) =>
      params.kind ? definition.kind === params.kind : true,
    )
    .filter((definition) =>
      params.family ? definition.family === params.family : true,
    )
    .filter((definition) =>
      normalizedRoot
        ? definition.root === normalizedRoot ||
          (normalizedRoot === "." && definition.root === null)
        : true,
    )
    .filter((definition) =>
      normalizedPath
        ? isFileWithinPathFilter(definition.path, normalizedPath)
        : true,
    )
    .filter((definition) =>
      normalizedDefinitionPath ? definition.path === normalizedDefinitionPath : true,
    )
    .filter((definition) =>
      params.definitionLine ? definition.line === params.definitionLine : true,
    )
    .sort(compareSymbolDefinitions);
  const exactCaseMatchedDefinitions = matchedDefinitions.filter(
    (definition) => definition.name === params.name.trim(),
  );
  const casePreferredDefinitions =
    exactCaseMatchedDefinitions.length > 0
      ? exactCaseMatchedDefinitions
      : matchedDefinitions;

  const nonProjectionDefinitions = casePreferredDefinitions.filter(
    (definition) => !isLikelyJsTsImportProjectionDefinition(definition),
  );
  if (
    nonProjectionDefinitions.length > 0 &&
    nonProjectionDefinitions.length < casePreferredDefinitions.length
  ) {
    return nonProjectionDefinitions;
  }

  return casePreferredDefinitions;
}

function isLikelyJsTsImportProjectionDefinition(
  definition: RepositorySymbolDefinitionEntry,
): boolean {
  if (
    definition.family !== "js-ts" ||
    (definition.kind !== "const" && definition.kind !== "variable")
  ) {
    return false;
  }

  return (
    /\brequire\s*\(/.test(definition.signature) ||
    /^\s*import\b/.test(definition.signature)
  );
}

function collectSemanticMatchedDefinitions(
  matchedDefinitions: readonly RepositorySymbolDefinitionEntry[],
  allDefinitions: readonly RepositorySymbolDefinitionEntry[],
  referenceEdges: readonly RepositorySymbolReferenceEdgeEntry[],
): readonly RepositorySymbolDefinitionEntry[] {
  const expanded = new Map<string, RepositorySymbolDefinitionEntry>();
  const semanticEdgeDefinitionKeys = new Set(
    referenceEdges
      .filter((edge) => edge.source === "semantic")
      .map(createDefinitionEdgeLookupKey),
  );

  for (const definition of matchedDefinitions) {
    const definitionKey = createDefinitionEdgeLookupKey(definition);
    if (
      definition.family !== "js-ts" &&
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
        expanded.set(createDefinitionEdgeLookupKey(sibling), sibling);
      }
    }
  }

  return Object.freeze([...expanded.values()]);
}

export function renderRepositorySymbolReferences(
  result: RepositorySymbolReferences,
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
    `Found: ${result.found ? "yes" : "no"}`,
    `Aggregation mode: ${result.aggregationMode}`,
    `Narrowing filters: ${result.narrowingFilters.join(", ") || "(none)"}`,
    `Matched definitions: ${result.matchedDefinitionCount}`,
    `Matched files: ${result.matchedFileCount}`,
    `Total references: ${result.totalReferenceCount}`,
    `Matched project roots: ${result.matchedProjectCount}`,
  ];
  const definitionLines =
    result.definitions.length === 0
      ? ["- (none detected)"]
      : result.definitions.map((definition) => {
          const family = definition.family
            ? formatProjectFamily(definition.family)
            : "(unknown)";
          const root = definition.root ?? "(none)";
          return `- ${definition.name} | kind=${definition.kind} | path=${definition.path}:${definition.line} | family=${family} | root=${root} | signature=${definition.signature}`;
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
      : result.files.map((file) => {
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
        });

  if (result.hiddenFileCount > 0) {
    fileLines.push(`- +${result.hiddenFileCount} more files not shown`);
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
  ].join("\n");
}

function resolveTextReferenceNames(params: {
  requestedName: string;
  matchedDefinitions: readonly RepositorySymbolDefinitionEntry[];
  requestedKind: RepositorySymbolReferences["kind"];
  allowRequestedNameFallback?: boolean;
}): ReadonlySet<string> {
  if (params.matchedDefinitions.length > 0) {
    return new Set(params.matchedDefinitions.map((definition) => definition.name));
  }

  if (params.requestedKind || params.allowRequestedNameFallback === false) {
    return EMPTY_NAMES;
  }

  return new Set([params.requestedName]);
}

function groupDefinitionLinesByPath(
  definitions: readonly RepositorySymbolDefinitionEntry[],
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

function mergeDefinitionLinesByPath(
  maps: readonly ReadonlyMap<string, ReadonlySet<number>>[],
): ReadonlyMap<string, ReadonlySet<number>> {
  const merged = new Map<string, Set<number>>();

  for (const map of maps) {
    for (const [path, lines] of map.entries()) {
      const trackedLines = merged.get(path) ?? new Set<number>();
      for (const line of lines) {
        trackedLines.add(line);
      }
      merged.set(path, trackedLines);
    }
  }

  return freezeDefinitionLinesByPath(merged);
}

function freezeDefinitionLinesByPath(
  linesByPath: ReadonlyMap<string, ReadonlySet<number>> | Map<string, Set<number>>,
): ReadonlyMap<string, ReadonlySet<number>> {
  if (linesByPath.size === 0) {
    return EMPTY_NUMBERS_BY_PATH;
  }

  return new Map(
    [...linesByPath.entries()].map(([path, lines]) => [
      path,
      Object.freeze(new Set(lines)),
    ]),
  );
}

async function loadSemanticSymbolReferenceFiles(params: {
  files: readonly FileEntry[];
  referenceEdges: readonly RepositorySymbolReferenceEdgeEntry[];
  matchedDefinitions: readonly RepositorySymbolDefinitionEntry[];
  definitionLinesByPath: ReadonlyMap<string, ReadonlySet<number>>;
  normalizedPath: string | null;
  projectRoots: readonly string[];
  eligibleProjectRoots: ReadonlySet<string> | null;
  usageKind: RepositorySymbolReferenceUsageKind | null;
}): Promise<readonly SymbolReferenceFileMatch[]> {
  if (
    params.matchedDefinitions.length === 0 ||
    params.referenceEdges.length === 0
  ) {
    return [];
  }

  const filesByPath = new Map(params.files.map((file) => [file.path, file]));
  const matchedDefinitionKeys = new Set(
    params.matchedDefinitions.map(createDefinitionEdgeLookupKey),
  );
  const seenOccurrences = new Set<string>();
  const countsByPath = new Map<
    string,
    {
      occurrenceKeys: Set<string>;
      lines: Set<number>;
      usageKinds: Set<RepositorySymbolReferenceUsageKind>;
    }
  >();

  for (const edge of params.referenceEdges) {
    if (!matchedDefinitionKeys.has(createDefinitionEdgeLookupKey(edge))) {
      continue;
    }

    if (
      params.normalizedPath &&
      !isFileWithinPathFilter(edge.referencePath, params.normalizedPath)
    ) {
      continue;
    }

    if (
      !isFileWithinEligibleProjectRoot(
        edge.referencePath,
        params.projectRoots,
        params.eligibleProjectRoots,
      )
    ) {
      continue;
    }

    if (params.usageKind && edge.usageKind !== params.usageKind) {
      continue;
    }

    const occurrenceKey = [
      edge.referencePath,
      edge.referenceLine,
      edge.referenceColumn,
    ].join(":");
    if (seenOccurrences.has(occurrenceKey)) {
      continue;
    }

    seenOccurrences.add(occurrenceKey);
    const counts = countsByPath.get(edge.referencePath) ?? {
      occurrenceKeys: new Set<string>(),
      lines: new Set<number>(),
      usageKinds: new Set<RepositorySymbolReferenceUsageKind>(),
    };
    counts.occurrenceKeys.add(occurrenceKey);
    counts.lines.add(edge.referenceLine);
    counts.usageKinds.add(edge.usageKind);
    countsByPath.set(edge.referencePath, counts);
  }

  const files = await Promise.all(
    [...countsByPath.entries()].map(async ([filePath, counts]) => {
      const file = filesByPath.get(filePath);
      if (!file) {
        return null;
      }

      return hydrateSymbolReferenceFile(file, {
        occurrenceKeys: [...counts.occurrenceKeys].sort(),
        matchedLines: [...counts.lines].sort(compareNumbers),
        usageKinds: [...counts.usageKinds].sort(),
        definitionLines:
          params.definitionLinesByPath.get(file.path) ?? EMPTY_NUMBERS,
        source: "semantic",
      });
    }),
  );

  return Object.freeze(
    files
      .filter((file): file is SymbolReferenceFileMatch => file !== null)
      .sort(compareSymbolReferenceFiles),
  );
}

async function loadTextSymbolReferenceFiles(params: {
  files: readonly FileEntry[];
  families: ReadonlySet<RepositoryProjectFamily> | null;
  normalizedPath: string | null;
  projectRoots: readonly string[];
  eligibleProjectRoots: ReadonlySet<string> | null;
  referenceNames: ReadonlySet<string>;
  definitionLinesByPath: ReadonlyMap<string, ReadonlySet<number>>;
  usageKind: RepositorySymbolReferenceUsageKind | null;
  referenceNamesByPath: ReadonlyMap<string, ReadonlySet<string>>;
  importOnlyReferenceNamesByPath: ReadonlyMap<string, ReadonlySet<string>>;
  rawImportReferenceNamesByPath: ReadonlyMap<string, ReadonlySet<string>>;
}): Promise<readonly SymbolReferenceFileMatch[]> {
  if (
    (params.referenceNames.size === 0 &&
      params.referenceNamesByPath.size === 0 &&
      params.importOnlyReferenceNamesByPath.size === 0 &&
      params.rawImportReferenceNamesByPath.size === 0) ||
    (isEmptyFamilySet(params.families) &&
      params.referenceNamesByPath.size === 0 &&
      params.importOnlyReferenceNamesByPath.size === 0 &&
      params.rawImportReferenceNamesByPath.size === 0)
  ) {
    return [];
  }

  const files = await Promise.all(
    params.files
        .filter((file) =>
          shouldSearchTextReferenceFile(
            file,
            params.families,
            params.referenceNamesByPath.has(file.path) ||
              params.importOnlyReferenceNamesByPath.has(file.path) ||
              params.rawImportReferenceNamesByPath.has(file.path),
          ),
        )
      .filter((file) =>
        params.normalizedPath
          ? isFileWithinPathFilter(file.path, params.normalizedPath)
          : true,
      )
      .filter((file) =>
        isFileWithinEligibleProjectRoot(
          file.path,
          params.projectRoots,
          params.eligibleProjectRoots,
        ),
      )
        .map((file) =>
          loadFileSymbolReferences(file, {
            referenceNames:
              params.referenceNamesByPath.get(file.path) ?? params.referenceNames,
            importOnlyReferenceNames:
              params.importOnlyReferenceNamesByPath.get(file.path) ??
              EMPTY_NAMES,
            rawImportReferenceNames:
              params.rawImportReferenceNamesByPath.get(file.path) ??
              EMPTY_NAMES,
            definitionLines:
              params.definitionLinesByPath.get(file.path) ?? EMPTY_NUMBERS,
            usageKind: params.usageKind,
        }),
      ),
  );

  return Object.freeze(
    files
      .filter((file): file is SymbolReferenceFileMatch => file !== null)
      .sort(compareSymbolReferenceFiles),
  );
}

async function loadFileSymbolReferences(
  file: FileEntry,
  params: {
    referenceNames: ReadonlySet<string>;
    importOnlyReferenceNames: ReadonlySet<string>;
    rawImportReferenceNames: ReadonlySet<string>;
    definitionLines: ReadonlySet<number>;
    usageKind: RepositorySymbolReferenceUsageKind | null;
  },
): Promise<SymbolReferenceFileMatch | null> {
  const family = inferProjectFamily(file.extension);
  if (!family) {
    return null;
  }

  const content = stripLeadingBom(await readFile(file.absolutePath, "utf8"));
  const lines = content.split(/\r?\n/);
  const patterns = [...params.referenceNames].map((name) =>
    createSymbolReferenceRegex(name),
  );
  const importOnlyPatterns = [...params.importOnlyReferenceNames].map((name) =>
    createSymbolReferenceRegex(name),
  );
  const rawImportPatterns = [...params.rawImportReferenceNames].map((name) =>
    createLiteralTextRegex(name),
  );
  const sanitizerState = createReferenceSanitizerState();
  const pythonImportState = createPythonImportLineTrackingState();
  const goImportState = createGoImportLineTrackingState();
  const rustUseState = createRustUseLineTrackingState();
  const javaTypeClauseState = createJavaTypeClauseLineTrackingState();
  const occurrenceKeys = new Set<string>();
  const occurrences: RepositorySymbolReferenceTextOccurrence[] = [];
  const matchedLines = new Set<number>();
  const usageKinds = new Set<RepositorySymbolReferenceUsageKind>();
  const definitionLines = [...params.definitionLines].sort((left, right) => left - right);

  for (const [index, line] of lines.entries()) {
    const lineNumber = index + 1;
    const sanitizedLine = sanitizeReferenceLine(line, family, sanitizerState);
    const isPythonImportLine =
      family === "python"
        ? updatePythonImportLineTrackingState(sanitizedLine, pythonImportState)
        : false;
    const isRustUseLine =
      family === "rust"
        ? updateRustUseLineTrackingState(sanitizedLine, rustUseState)
        : false;
    const isGoImportLine =
      family === "go"
        ? updateGoImportLineTrackingState(line, goImportState)
        : false;
    const isJavaImportLine =
      family === "java" ? /^\s*import\b/.test(sanitizedLine) : false;
    const javaTypeClauseKind =
      family === "java"
        ? updateJavaTypeClauseLineTrackingState(
            sanitizedLine,
            javaTypeClauseState,
          )
        : null;
    const effectiveReferenceNames =
      (isPythonImportLine || isGoImportLine || isRustUseLine) &&
      params.importOnlyReferenceNames.size > 0
        ? new Set([
            ...params.referenceNames,
            ...params.importOnlyReferenceNames,
          ])
        : params.referenceNames;
    const effectivePatterns =
      (isPythonImportLine || isGoImportLine || isRustUseLine) &&
      importOnlyPatterns.length > 0
        ? [...patterns, ...importOnlyPatterns]
        : patterns;
    const rawImportMatchColumns =
      (isPythonImportLine ||
        isGoImportLine ||
        isRustUseLine ||
        isJavaImportLine) &&
      rawImportPatterns.length > 0
        ? collectLineMatchColumns(
            family === "go" ? line : sanitizedLine,
            rawImportPatterns,
          )
        : EMPTY_COLUMNS;
    const matchColumns = Object.freeze(
      [...new Set([
        ...collectLineMatchColumns(sanitizedLine, effectivePatterns),
        ...rawImportMatchColumns,
      ])].sort(compareNumbers),
    );
    if (matchColumns.length === 0) {
      continue;
    }

    if (
      params.definitionLines.has(lineNumber) &&
      matchColumns.length <= 1
    ) {
      continue;
    }

    const lineUsageKinds = inferTextReferenceUsageKinds(
      sanitizedLine,
      effectiveReferenceNames,
      family,
      file.extension,
      isPythonImportLine,
      isGoImportLine,
      isRustUseLine,
      javaTypeClauseKind,
    );
    const effectiveLineUsageKinds =
      rawImportMatchColumns.length > 0
        ? Object.freeze(
            [...new Set([
              ...lineUsageKinds.filter((usageKind) => usageKind !== "read"),
              "import" as const,
            ])].sort(),
          )
        : lineUsageKinds;
    const preciseLineOccurrences =
      family === "js-ts"
        ? inferPreciseJsTsTextReferenceOccurrences(
            sanitizedLine,
            params.referenceNames,
            file.extension,
          ).map((occurrence) => ({
            line: lineNumber,
            column: occurrence.column,
            usageKind: occurrence.usageKind,
          }))
        : family === "python"
          ? inferPrecisePythonTextOccurrences(
              sanitizedLine,
              effectiveReferenceNames,
              isPythonImportLine,
            ).map((occurrence) => ({
              line: lineNumber,
              column: occurrence.column,
              usageKind: occurrence.usageKind,
            }))
          : family === "java"
            ? inferPreciseJavaTextOccurrences(
                sanitizedLine,
                params.referenceNames,
                javaTypeClauseKind,
              ).map((occurrence) => ({
                line: lineNumber,
                column: occurrence.column,
                usageKind: occurrence.usageKind,
              }))
          : family === "go" || family === "rust"
            ? inferPreciseGoRustTextOccurrences(
                sanitizedLine,
                effectiveReferenceNames,
                family,
                isGoImportLine,
                isRustUseLine,
              ).map((occurrence) => ({
                line: lineNumber,
                column: occurrence.column,
                usageKind: occurrence.usageKind,
              }))
        : EMPTY_OCCURRENCES;
    const shouldPreferPreciseImportOccurrences =
      rawImportMatchColumns.length > 0 &&
      preciseLineOccurrences.some((occurrence) => occurrence.usageKind === "import");
    const effectiveMatchColumns = shouldPreferPreciseImportOccurrences
      ? Object.freeze(
          [...new Set(collectLineMatchColumns(sanitizedLine, effectivePatterns))].sort(
            compareNumbers,
          ),
        )
      : matchColumns;
    const manualImportOccurrences =
      rawImportMatchColumns.length > 0 && !shouldPreferPreciseImportOccurrences
        ? rawImportMatchColumns.map((column) => ({
            line: lineNumber,
            column,
            usageKind: "import" as const,
          }))
        : EMPTY_OCCURRENCES;
    const mergedPreciseLineOccurrences = dedupeSymbolReferenceOccurrences([
      ...preciseLineOccurrences,
      ...manualImportOccurrences,
    ]);
    const preciseLineCoverageComplete =
      mergedPreciseLineOccurrences.length === effectiveMatchColumns.length;
    const effectivePreciseLineOccurrences =
      params.usageKind === null
        ? mergedPreciseLineOccurrences
        : mergedPreciseLineOccurrences.filter(
            (occurrence) => occurrence.usageKind === params.usageKind,
          );
    if (
      params.usageKind !== null &&
      !effectiveLineUsageKinds.includes(params.usageKind)
    ) {
      continue;
    }

    matchedLines.add(lineNumber);
    if (preciseLineCoverageComplete) {
      for (const occurrence of effectivePreciseLineOccurrences) {
        occurrenceKeys.add(
          createSymbolReferenceOccurrenceKey(
            file.path,
            lineNumber,
            occurrence.column,
          ),
        );
      }
      occurrences.push(...effectivePreciseLineOccurrences);
      for (const usageKind of effectivePreciseLineOccurrences.map(
        (occurrence) => occurrence.usageKind,
      )) {
        usageKinds.add(usageKind);
      }
      continue;
    }

    for (const column of effectiveMatchColumns) {
      occurrenceKeys.add(
        createSymbolReferenceOccurrenceKey(file.path, lineNumber, column),
      );
    }
    for (const usageKind of effectiveLineUsageKinds) {
      usageKinds.add(usageKind);
    }
  }

  if (occurrenceKeys.size === 0) {
    return null;
  }

  const sortedMatchedLines = [...matchedLines].sort(compareNumbers);
  const visibleLines = sortedMatchedLines.slice(0, MAX_VISIBLE_REFERENCE_LINES);
  const visibleSnippets = visibleLines.map((lineNumber) =>
    formatReferenceSnippet(lines[lineNumber - 1] ?? "", lineNumber),
  );
  const visibleDefinitionLines = definitionLines.slice(0, MAX_VISIBLE_REFERENCE_LINES);
  return Object.freeze({
    path: file.path,
    count: occurrenceKeys.size,
    lines: Object.freeze(visibleLines),
    snippets: Object.freeze(visibleSnippets),
    usageKinds: Object.freeze([...usageKinds].sort()),
    hiddenLineCount: Math.max(0, sortedMatchedLines.length - visibleLines.length),
    definitionLines: Object.freeze(visibleDefinitionLines),
    hiddenDefinitionLineCount: Math.max(
      0,
      definitionLines.length - visibleDefinitionLines.length,
    ),
    source: "text",
    occurrenceKeys: Object.freeze([...occurrenceKeys].sort()),
    occurrences: Object.freeze(dedupeSymbolReferenceOccurrences(occurrences)),
  });
}

async function hydrateSymbolReferenceFile(
  file: FileEntry,
  params: {
    occurrenceKeys: readonly string[];
    matchedLines: readonly number[];
    usageKinds: readonly RepositorySymbolReferenceUsageKind[];
    definitionLines: ReadonlySet<number>;
    occurrences?: readonly RepositorySymbolReferenceTextOccurrence[];
    source: "semantic" | "text";
  },
): Promise<SymbolReferenceFileMatch> {
  const content = stripLeadingBom(await readFile(file.absolutePath, "utf8"));
  const lines = content.split(/\r?\n/);
  const definitionLines = [...params.definitionLines].sort(compareNumbers);
  const visibleLines = params.matchedLines.slice(0, MAX_VISIBLE_REFERENCE_LINES);
  const visibleSnippets = visibleLines.map((lineNumber) =>
    formatReferenceSnippet(lines[lineNumber - 1] ?? "", lineNumber),
  );
  const visibleDefinitionLines = definitionLines.slice(0, MAX_VISIBLE_REFERENCE_LINES);

  return Object.freeze({
    path: file.path,
    count: params.occurrenceKeys.length,
    lines: Object.freeze(visibleLines),
    snippets: Object.freeze(visibleSnippets),
    usageKinds: Object.freeze([...params.usageKinds]),
    hiddenLineCount: Math.max(0, params.matchedLines.length - visibleLines.length),
    definitionLines: Object.freeze(visibleDefinitionLines),
    hiddenDefinitionLineCount: Math.max(
      0,
      definitionLines.length - visibleDefinitionLines.length,
    ),
    source: params.source,
    occurrenceKeys: Object.freeze([...params.occurrenceKeys]),
    occurrences: Object.freeze(
      dedupeSymbolReferenceOccurrences(params.occurrences ?? EMPTY_OCCURRENCES),
    ),
  });
}

function collectLineMatchColumns(
  line: string,
  patterns: readonly RegExp[],
): readonly number[] {
  const columns = new Set<number>();

  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    for (const match of line.matchAll(pattern)) {
      const matchIndex = match.index ?? -1;
      if (matchIndex < 0) {
        continue;
      }

      columns.add(matchIndex + 1);
    }
  }

  return Object.freeze([...columns].sort(compareNumbers));
}

function createSymbolReferenceRegex(name: string): RegExp {
  return new RegExp(
    `(?<![A-Za-z0-9_$])${escapeRegExp(name)}(?![A-Za-z0-9_$])`,
    "g",
  );
}

function createLiteralTextRegex(value: string): RegExp {
  return new RegExp(escapeRegExp(value), "g");
}

function inferTextReferenceUsageKinds(
  line: string,
  referenceNames: ReadonlySet<string>,
  family: RepositoryProjectFamily,
  extension?: string,
  isPythonImportLine = false,
  isGoImportLine = false,
  isRustUseLine = false,
  javaTypeClauseKind: JavaTypeClauseKind | null = null,
): readonly RepositorySymbolReferenceUsageKind[] {
  if (family === "python") {
    return inferPythonTextReferenceUsageKinds(
      line,
      referenceNames,
      isPythonImportLine,
    );
  }

  if (family === "java") {
    return inferJavaTextReferenceUsageKinds(
      line,
      referenceNames,
      javaTypeClauseKind,
    );
  }

  if (family === "go" || family === "rust") {
    return inferGoRustTextReferenceUsageKinds(
      line,
      referenceNames,
      family,
      isGoImportLine,
      isRustUseLine,
    );
  }

  if (family !== "js-ts") {
    return EMPTY_USAGE_KINDS;
  }

  const kinds = new Set<RepositorySymbolReferenceUsageKind>();
  const allowTypeHeuristics =
    extension === undefined ? true : supportsJsTsTypeHeuristics(extension);
  for (const name of referenceNames) {
    addJsTsTextReferenceUsageKinds(line, name, kinds, allowTypeHeuristics);
  }

  if (kinds.size === 0) {
    kinds.add("read");
  }

  return Object.freeze([...kinds].sort());
}

function inferPreciseJsTsTextReferenceOccurrences(
  line: string,
  referenceNames: ReadonlySet<string>,
  extension?: string,
): readonly {
  column: number;
  usageKind: RepositorySymbolReferenceUsageKind;
}[] {
  const occurrences: {
    column: number;
    usageKind: RepositorySymbolReferenceUsageKind;
  }[] = [];

  for (const name of referenceNames) {
    const pattern = createSymbolReferenceRegex(name);
    pattern.lastIndex = 0;
    for (const match of line.matchAll(pattern)) {
      const matchIndex = match.index ?? -1;
      if (matchIndex < 0) {
        continue;
      }

      const usageKind = inferPreciseJsTsTextOccurrenceKind(
        line,
        name,
        matchIndex,
        extension === undefined ? true : supportsJsTsTypeHeuristics(extension),
      );
      if (!usageKind) {
        continue;
      }

      occurrences.push({
        column: matchIndex + 1,
        usageKind,
      });
    }
  }

  return Object.freeze(
    dedupePreciseJsTsLineOccurrences(occurrences),
  );
}

function inferPreciseJsTsTextOccurrenceKind(
  line: string,
  name: string,
  matchIndex: number,
  allowTypeHeuristics: boolean,
): RepositorySymbolReferenceUsageKind | null {
  const escapedName = escapeRegExp(name);
  const before = line.slice(0, matchIndex);
  const after = line.slice(matchIndex);
  const isTypeOnlyImport = /\bimport\s+type\b/.test(line);
  const isTypeOnlyExport = /\bexport\s+type\b/.test(line);
  const isInlineTypeImportOccurrence =
    isPreciseJsTsInlineTypeSpecifierOccurrence({
      before,
      after,
      escapedName,
      keyword: "import",
    });
  const isInlineTypeExportOccurrence =
    isPreciseJsTsInlineTypeSpecifierOccurrence({
      before,
      after,
      escapedName,
      keyword: "export",
    });

  if (
    /\b(?:const|let|var)\s+$/.test(before) &&
    new RegExp(`^${escapedName}\\s*=\\s*require\\s*\\(`).test(after)
  ) {
    return "import";
  }

  if (
    /\b(?:const|let|var)\s*\{[^}]*:\s*$/.test(before) &&
    new RegExp(`^${escapedName}\\b[^}]*\\}\\s*=\\s*require\\s*\\(`).test(after)
  ) {
    return "import";
  }

  if (
    /\b(?:const|let|var)\s*\{[^}]*$/.test(before) &&
    new RegExp(
      `^${escapedName}\\b(?=\\s*(?:,|\\}))[^}]*\\}\\s*=\\s*require\\s*\\(`,
    ).test(after)
  ) {
    return "import";
  }

  if (
    /\bimport\s+$/.test(before) &&
    new RegExp(`^${escapedName}\\s*=\\s*require\\s*\\(`).test(after)
  ) {
    return "import";
  }

  if (
    allowTypeHeuristics &&
    isTypeOnlyImport &&
    /\bimport\s+type\s+$/.test(before) &&
    new RegExp(`^${escapedName}\\b`).test(after)
  ) {
    return "type";
  }

  if (
    allowTypeHeuristics &&
    isTypeOnlyImport &&
    /\bimport\s+type\s+\*\s+as\s+$/.test(before) &&
    new RegExp(`^${escapedName}\\b`).test(after)
  ) {
    return "type";
  }

  if (
    allowTypeHeuristics &&
    isTypeOnlyImport &&
    /\bimport\s+type\b[^;]*\bas\s+$/.test(before) &&
    new RegExp(`^${escapedName}\\b`).test(after)
  ) {
    return "type";
  }

  if (
    allowTypeHeuristics &&
    isTypeOnlyImport &&
    /\bimport\s+type\b[^;]*\{[^}]*$/.test(before) &&
    new RegExp(`^${escapedName}\\b(?=\\s*(?:,|}|from\\b))`).test(after)
  ) {
    return "type";
  }

  if (allowTypeHeuristics && isInlineTypeImportOccurrence) {
    return "type";
  }

  if (
    /\bimport\s+(?:type\s+)?$/.test(before) &&
    !isTypeOnlyImport &&
    !isInlineTypeImportOccurrence &&
    new RegExp(`^${escapedName}\\b`).test(after)
  ) {
    return "import";
  }

  if (
    /\bimport\s+(?:type\s+)?\*\s+as\s+$/.test(before) &&
    !isTypeOnlyImport &&
    !isInlineTypeImportOccurrence &&
    new RegExp(`^${escapedName}\\b`).test(after)
  ) {
    return "import";
  }

  if (
    /\bimport\b[^;]*\bas\s+$/.test(before) &&
    !isTypeOnlyImport &&
    !isInlineTypeImportOccurrence &&
    new RegExp(`^${escapedName}\\b`).test(after)
  ) {
    return "import";
  }

  if (
    /\bimport\b[^;]*\{[^}]*$/.test(before) &&
    !isTypeOnlyImport &&
    !isInlineTypeImportOccurrence &&
    new RegExp(`^${escapedName}\\b(?=\\s*(?:,|}|from\\b))`).test(after)
  ) {
    return "import";
  }

  if (allowTypeHeuristics && isInlineTypeExportOccurrence) {
    return "type";
  }

  if (
    !isTypeOnlyExport &&
    !isInlineTypeExportOccurrence &&
    /\bexport\s+\*\s+as\s+$/.test(before) &&
    new RegExp(`^${escapedName}\\b`).test(after)
  ) {
    return "export";
  }

  if (
    !isTypeOnlyExport &&
    !isInlineTypeExportOccurrence &&
    /\bexport\s*\{[^}]*$/.test(before) &&
    new RegExp(`^${escapedName}\\b(?=\\s*(?:,|}|as\\b))`).test(after)
  ) {
    return "export";
  }

  if (
    !isTypeOnlyExport &&
    !isInlineTypeExportOccurrence &&
    /\bexport\s+default\s+$/.test(before) &&
    new RegExp(`^${escapedName}\\b`).test(after)
  ) {
    return "export";
  }

  if (
    !isTypeOnlyExport &&
    !isInlineTypeExportOccurrence &&
    /\bexport\s*=\s*$/.test(before) &&
    new RegExp(`^${escapedName}\\b`).test(after)
  ) {
    return "export";
  }

  if (
    allowTypeHeuristics &&
    isTypeOnlyExport &&
    /\bexport\s+type\s*\{[^}]*$/.test(before) &&
    new RegExp(`^${escapedName}\\b(?=\\s*(?:,|}|as\\b))`).test(after)
  ) {
    return "type";
  }

  if (
    allowTypeHeuristics &&
    !/\b(?:import|export)\b/.test(line) &&
    /[:<,(|&]\s*$/.test(before) &&
    new RegExp(`^${escapedName}\\b`).test(after)
  ) {
    return "type";
  }

  if (
    allowTypeHeuristics &&
    /\bimport\s*\([^)]*\)\s*\.\s*$/.test(before) &&
    new RegExp(`^${escapedName}\\b`).test(after)
  ) {
    return "type";
  }

  if (
    /\bnew\s+$/.test(before) &&
    new RegExp(`^${escapedName}\\b`).test(after)
  ) {
    return "new";
  }

  if (
    new RegExp(`^${escapedName}\\s*(?:\\?\\.)?\\s*\\(`).test(after) ||
    new RegExp(
      `^${escapedName}\\s*(?:\\.|\\?\\.)\\s*[A-Za-z_$][\\w$]*\\s*(?:\\?\\.)?\\s*\\(`,
    ).test(after) ||
    new RegExp(
      `^${escapedName}\\s*(?:\\.|\\?\\.)\\s*\\[[^\\]]*\\]\\s*(?:\\?\\.)?\\s*\\(`,
    ).test(after)
  ) {
    return "call";
  }

  if (
    new RegExp(`^${escapedName}\\s*(?:\\+\\+|--|[+\\-*/%&|^]?=)`).test(after)
  ) {
    return "write";
  }

  return null;
}

function inferPythonTextReferenceUsageKinds(
  line: string,
  referenceNames: ReadonlySet<string>,
  isPythonImportLine = false,
): readonly RepositorySymbolReferenceUsageKind[] {
  const kinds = new Set<RepositorySymbolReferenceUsageKind>();

  for (const name of referenceNames) {
    addPythonTextReferenceUsageKinds(line, name, kinds, isPythonImportLine);
  }

  if (kinds.size === 0) {
    kinds.add("read");
  }

  return Object.freeze([...kinds].sort());
}

export function inferPrecisePythonTextOccurrences(
  line: string,
  referenceNames: ReadonlySet<string>,
  isPythonImportLine = false,
): readonly {
  column: number;
  usageKind: RepositorySymbolReferenceUsageKind;
}[] {
  const occurrences: {
    column: number;
    usageKind: RepositorySymbolReferenceUsageKind;
  }[] = [];

  for (const name of referenceNames) {
    const pattern = createSymbolReferenceRegex(name);
    pattern.lastIndex = 0;
    for (const match of line.matchAll(pattern)) {
      const matchIndex = match.index ?? -1;
      if (matchIndex < 0) {
        continue;
      }

      occurrences.push({
        column: matchIndex + 1,
        usageKind: inferPrecisePythonTextOccurrenceKind(
          line,
          name,
          matchIndex,
          isPythonImportLine,
        ),
      });
    }
  }

  return Object.freeze(
    dedupePreciseJsTsLineOccurrences(occurrences),
  );
}

function inferPrecisePythonTextOccurrenceKind(
  line: string,
  name: string,
  matchIndex: number,
  isPythonImportLine = false,
): RepositorySymbolReferenceUsageKind {
  const escapedName = escapeRegExp(name);
  const before = line.slice(0, matchIndex);
  const after = line.slice(matchIndex);

  if (
    /^\s*from\b/.test(line) &&
    /\bimport\b/.test(before) &&
    new RegExp(`^${escapedName}\\b`).test(after)
  ) {
    return "import";
  }

  if (
    /^\s*import\b/.test(line) &&
    /\bimport\b/.test(before) &&
    new RegExp(`^${escapedName}\\b`).test(after)
  ) {
    return "import";
  }

  if (
    isPythonImportLine &&
    new RegExp(`^${escapedName}\\b(?=\\s*(?:,|\\)|as\\b|$))`).test(after)
  ) {
    return "import";
  }

  if (matchesAssignmentWriteOccurrence(after, escapedName)) {
    return "write";
  }

  if (new RegExp(`^${escapedName}\\s*\\(`).test(after)) {
    return "call";
  }

  return "read";
}

function inferJavaTextReferenceUsageKinds(
  line: string,
  referenceNames: ReadonlySet<string>,
  javaTypeClauseKind: JavaTypeClauseKind | null = null,
): readonly RepositorySymbolReferenceUsageKind[] {
  const kinds = new Set<RepositorySymbolReferenceUsageKind>();

  for (const name of referenceNames) {
    addJavaTextReferenceUsageKinds(
      line,
      name,
      kinds,
      javaTypeClauseKind,
    );
  }

  if (kinds.size === 0) {
    kinds.add("read");
  }

  return Object.freeze([...kinds].sort());
}

function inferPreciseJavaTextOccurrences(
  line: string,
  referenceNames: ReadonlySet<string>,
  javaTypeClauseKind: JavaTypeClauseKind | null = null,
): readonly {
  column: number;
  usageKind: RepositorySymbolReferenceUsageKind;
}[] {
  const occurrences: {
    column: number;
    usageKind: RepositorySymbolReferenceUsageKind;
  }[] = [];

  for (const name of referenceNames) {
    const pattern = createSymbolReferenceRegex(name);
    pattern.lastIndex = 0;
    for (const match of line.matchAll(pattern)) {
      const matchIndex = match.index ?? -1;
      if (matchIndex < 0) {
        continue;
      }

      occurrences.push({
        column: matchIndex + 1,
        usageKind: inferPreciseJavaTextOccurrenceKind(
          line,
          name,
          matchIndex,
          javaTypeClauseKind,
        ),
      });
    }
  }

  return Object.freeze(
    dedupePreciseJsTsLineOccurrences(occurrences),
  );
}

function inferPreciseJavaTextOccurrenceKind(
  line: string,
  name: string,
  matchIndex: number,
  javaTypeClauseKind: JavaTypeClauseKind | null = null,
): RepositorySymbolReferenceUsageKind {
  const escapedName = escapeRegExp(name);
  const before = line.slice(0, matchIndex);
  const after = line.slice(matchIndex);

  if (
    /^\s*import\b/.test(line) &&
    /\bimport\b/.test(before) &&
    new RegExp(`^${escapedName}\\b`).test(after)
  ) {
    return "import";
  }

  if (
    /\bextends\s+$/.test(before) &&
    new RegExp(`^${escapedName}\\b`).test(after)
  ) {
    return "extends";
  }

  if (
    /\bimplements\b[^;{]*$/.test(before) &&
    new RegExp(`^${escapedName}\\b`).test(after)
  ) {
    return "implements";
  }

  if (
    matchesQualifiedJavaTypeKeywordOccurrence(before, after, escapedName, "new")
  ) {
    return "new";
  }

  if (
    /\bnew\s+$/.test(before) &&
    new RegExp(`^${escapedName}\\b`).test(after)
  ) {
    return "new";
  }

  if (
    javaTypeClauseKind &&
    new RegExp(`^${escapedName}\\b`).test(after)
  ) {
    return javaTypeClauseKind;
  }

  if (matchesAssignmentWriteOccurrence(after, escapedName)) {
    return "write";
  }

  if (new RegExp(`^${escapedName}\\s*\\(`).test(after)) {
    return "call";
  }

  return "read";
}

function matchesQualifiedJavaTypeKeywordOccurrence(
  before: string,
  after: string,
  escapedName: string,
  keyword: "new",
): boolean {
  return (
    new RegExp(
      `\\b${keyword}\\s+(?:[A-Za-z_][\\w]*\\s*\\.\\s*)*$`,
    ).test(before) &&
    new RegExp(`^${escapedName}\\b`).test(after)
  );
}

function containsQualifiedJavaTypeReference(
  line: string,
  packageName: string,
  name: string,
): boolean {
  const trimmed = line.trim();
  if (/^(?:package|import)\b/.test(trimmed)) {
    return false;
  }

  return new RegExp(
    `(?<![A-Za-z0-9_.])${escapeRegExp(packageName)}\\.${escapeRegExp(name)}(?![A-Za-z0-9_])`,
  ).test(line);
}

function containsSimpleJavaTypeReference(
  line: string,
  name: string,
  javaTypeClauseKind: JavaTypeClauseKind | null = null,
): boolean {
  const trimmed = line.trim();
  if (/^(?:package|import)\b/.test(trimmed)) {
    return false;
  }

  return inferPreciseJavaTextOccurrences(
    line,
    new Set([name]),
    javaTypeClauseKind,
  ).some((occurrence) =>
    JAVA_SAME_PACKAGE_TYPE_REFERENCE_USAGE_KINDS.has(occurrence.usageKind),
  );
}

function containsSamePackageJavaQualifiedMemberReference(params: {
  line: string;
  ownerTypeName: string;
  memberName: string;
}): boolean {
  const trimmed = params.line.trim();
  if (/^(?:package|import)\b/.test(trimmed)) {
    return false;
  }

  return new RegExp(
    `(?<![A-Za-z0-9_$.])${escapeRegExp(params.ownerTypeName)}\\s*\\.\\s*${escapeRegExp(params.memberName)}(?![A-Za-z0-9_])`,
  ).test(params.line);
}

function containsQualifiedJavaMemberReference(params: {
  line: string;
  packageName: string;
  ownerTypeName: string;
  memberName: string;
}): boolean {
  const trimmed = params.line.trim();
  if (/^(?:package|import)\b/.test(trimmed)) {
    return false;
  }

  return new RegExp(
    `(?<![A-Za-z0-9_.])${escapeRegExp(params.packageName)}\\.${escapeRegExp(params.ownerTypeName)}\\s*\\.\\s*${escapeRegExp(params.memberName)}(?![A-Za-z0-9_])`,
  ).test(params.line);
}

function isJavaTypeDefinitionKind(kind: RepositorySymbolKind): boolean {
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

function inferGoRustTextReferenceUsageKinds(
  line: string,
  referenceNames: ReadonlySet<string>,
  family: "go" | "rust",
  isGoImportLine = false,
  isRustUseLine = false,
): readonly RepositorySymbolReferenceUsageKind[] {
  const kinds = new Set<RepositorySymbolReferenceUsageKind>();

  for (const name of referenceNames) {
    addGoRustTextReferenceUsageKinds(
        line,
        name,
        kinds,
        family,
        isGoImportLine,
        isRustUseLine,
      );
  }

  if (kinds.size === 0) {
    kinds.add("read");
  }

  return Object.freeze([...kinds].sort());
}

function inferPreciseGoRustTextOccurrences(
  line: string,
  referenceNames: ReadonlySet<string>,
  family: "go" | "rust",
  isGoImportLine = false,
  isRustUseLine = false,
): readonly {
  column: number;
  usageKind: RepositorySymbolReferenceUsageKind;
}[] {
  const occurrences: {
    column: number;
    usageKind: RepositorySymbolReferenceUsageKind;
  }[] = [];

  for (const name of referenceNames) {
    const pattern = createSymbolReferenceRegex(name);
    pattern.lastIndex = 0;
    for (const match of line.matchAll(pattern)) {
      const matchIndex = match.index ?? -1;
      if (matchIndex < 0) {
        continue;
      }

      occurrences.push({
        column: matchIndex + 1,
        usageKind: inferPreciseGoRustTextOccurrenceKind(
          line,
          name,
          matchIndex,
          family,
          isGoImportLine,
          isRustUseLine,
        ),
      });
    }
  }

  return Object.freeze(
    dedupePreciseJsTsLineOccurrences(occurrences),
  );
}

function inferPreciseGoRustTextOccurrenceKind(
  line: string,
  name: string,
  matchIndex: number,
  family: "go" | "rust",
  isGoImportLine = false,
  isRustUseLine = false,
): RepositorySymbolReferenceUsageKind {
  const escapedName = escapeRegExp(name);
  const before = line.slice(0, matchIndex);
  const after = line.slice(matchIndex);

  if (
    family === "go" &&
    isGoImportLine &&
    new RegExp(`^${escapedName}\\b`).test(after)
  ) {
    return "import";
  }

  if (
    family === "rust" &&
    isRustUseLine &&
    new RegExp(`^${escapedName}\\b(?=\\s*(?:,|;|\\}|as\\b|$))`).test(after)
  ) {
    return "import";
  }

  if (matchesAssignmentWriteOccurrence(after, escapedName)) {
    return "write";
  }

  if (new RegExp(`^${escapedName}\\s*\\(`).test(after)) {
    return "call";
  }

  return "read";
}

function isPreciseJsTsInlineTypeSpecifierOccurrence(params: {
  before: string;
  after: string;
  escapedName: string;
  keyword: "import" | "export";
}): boolean {
  return (
    (new RegExp(
      `\\b${params.keyword}\\b[^;]*\\{[^}]*\\btype\\s+$`,
    ).test(params.before) &&
      new RegExp(
        `^${params.escapedName}\\b(?=\\s*(?:,|}|as\\b|from\\b))`,
      ).test(params.after)) ||
    (new RegExp(
      `\\b${params.keyword}\\b[^;]*\\{[^}]*\\btype\\b[^}]*\\bas\\s+$`,
    ).test(params.before) &&
      new RegExp(
        `^${params.escapedName}\\b(?=\\s*(?:,|}|from\\b))`,
      ).test(params.after))
  );
}

function dedupePreciseJsTsLineOccurrences(
  occurrences: readonly {
    column: number;
    usageKind: RepositorySymbolReferenceUsageKind;
  }[],
): readonly {
  column: number;
  usageKind: RepositorySymbolReferenceUsageKind;
}[] {
  if (occurrences.length <= 1) {
    return occurrences.slice().sort(comparePreciseJsTsLineOccurrences);
  }

  const unique = new Map<
    string,
    {
      column: number;
      usageKind: RepositorySymbolReferenceUsageKind;
    }
  >();
  for (const occurrence of occurrences) {
    unique.set(
      `${occurrence.column}:${occurrence.usageKind}`,
      occurrence,
    );
  }

  return [...unique.values()].sort(comparePreciseJsTsLineOccurrences);
}

function comparePreciseJsTsLineOccurrences(
  left: {
    column: number;
    usageKind: RepositorySymbolReferenceUsageKind;
  },
  right: {
    column: number;
    usageKind: RepositorySymbolReferenceUsageKind;
  },
): number {
  const columnDifference = left.column - right.column;
  if (columnDifference !== 0) {
    return columnDifference;
  }

  return left.usageKind.localeCompare(right.usageKind);
}

function addJsTsTextReferenceUsageKinds(
  line: string,
  name: string,
  kinds: Set<RepositorySymbolReferenceUsageKind>,
  allowTypeHeuristics: boolean,
): void {
  const escapedName = escapeRegExp(name);
  const startsWithImportDeclaration = /^\s*import\b/.test(line);
  const isInlineTypeImport =
    hasJsTsInlineTypeSpecifierReference(line, name, "import");
  const isInlineTypeExport =
    hasJsTsInlineTypeSpecifierReference(line, name, "export");
  const isRequireImportAssignment = new RegExp(
    `\\b(?:const|let|var)\\s+${escapedName}\\s*=\\s*require\\s*\\(`,
  ).test(line);
  const isRequireMemberImportAssignment = new RegExp(
    `\\b(?:const|let|var)\\s+${escapedName}\\s*=\\s*require\\s*\\([^)]*\\)\\s*(?:\\.[A-Za-z_$][\\w$]*|\\[\\s*['"][^'"]+['"]\\s*\\])`,
  ).test(line);
  const isRequireDestructureImport = new RegExp(
    `\\b(?:const|let|var)\\s*\\{[^}]*\\b${escapedName}\\b(?:\\s*:\\s*[A-Za-z_$][\\w$]*)?[^}]*\\}\\s*=\\s*require\\s*\\(`,
  ).test(line);

  if (
    allowTypeHeuristics &&
    !isRequireDestructureImport &&
    (isInlineTypeImport ||
      isInlineTypeExport ||
      new RegExp(`\\b(?:import|export)\\s+type\\b[^;]*\\b${escapedName}\\b`).test(
        line,
      ) ||
      new RegExp(`\\btypeof\\s+${escapedName}\\b`).test(line) ||
      new RegExp(`\\bimport\\s*\\([^)]*\\)\\s*\\.\\s*${escapedName}\\b`).test(line) ||
      new RegExp(`[:<,(]\\s*${escapedName}\\b`).test(line) ||
      (!/\b(?:import|export)\b/.test(line) &&
        new RegExp(`\\bas\\s+${escapedName}\\b`).test(line)))
  ) {
    kinds.add("type");
  }

  if (
    new RegExp(`\\bimport\\b[^;]*\\b${escapedName}\\b`).test(line) &&
    !new RegExp(`\\bimport\\s+type\\b`).test(line) &&
    !isInlineTypeImport
  ) {
    kinds.add("import");
  }

  if (isRequireImportAssignment) {
    kinds.add("import");
  }

  if (isRequireMemberImportAssignment) {
    kinds.add("import");
  }

  if (isRequireDestructureImport) {
    kinds.add("import");
  }

  if (
    !new RegExp(`\\bexport\\s+type\\b`).test(line) &&
    !isInlineTypeExport &&
    (new RegExp(`\\bexport\\s*\\{[^}]*\\b${escapedName}\\b[^}]*\\}`).test(line) ||
      new RegExp(`\\bexport\\s+\\*\\s+as\\s+${escapedName}\\b`).test(line) ||
      new RegExp(`\\bexport\\s+default\\s+${escapedName}\\b`).test(line) ||
      new RegExp(`\\bexport\\s*=\\s*${escapedName}\\b`).test(line))
  ) {
    kinds.add("export");
  }

  if (new RegExp(`<\\s*${escapedName}(?=[\\s>/])`).test(line)) {
    kinds.add("jsx");
  }

  if (new RegExp(`\\bnew\\s+${escapedName}\\b`).test(line)) {
    kinds.add("new");
  }

  if (new RegExp(`\\bextends\\s+${escapedName}\\b`).test(line)) {
    kinds.add("extends");
  }

  if (new RegExp(`\\bimplements\\b[^;{]*\\b${escapedName}\\b`).test(line)) {
    kinds.add("implements");
  }

  if (
    !startsWithImportDeclaration &&
    !isRequireImportAssignment &&
    !isRequireMemberImportAssignment &&
    (new RegExp(`(?:^|[^A-Za-z0-9_$])${escapedName}\\s*(?:\\+\\+|--|[+\\-*/%&|^]?=)`).test(
      line,
    ) ||
      new RegExp(`\\.${escapedName}\\s*(?:\\+\\+|--|[+\\-*/%&|^]?=)`).test(line))
  ) {
    kinds.add("write");
  }

  if (
    new RegExp(`(?:^|[^A-Za-z0-9_$])${escapedName}\\s*(?:\\?\\.)?\\s*\\(`).test(
      line,
    ) ||
    new RegExp(
      `(?:^|[^A-Za-z0-9_$])${escapedName}\\s*(?:\\?\\.)?\\s*\\[[^\\]]*\\]\\s*(?:\\?\\.)?\\s*\\(`,
    ).test(line) ||
    new RegExp(
      `(?:^|[^A-Za-z0-9_$])${escapedName}\\s*(?:\\.|\\?\\.)\\s*[A-Za-z_$][\\w$]*\\s*(?:\\?\\.)?\\s*\\(`,
    ).test(line)
  ) {
    kinds.add("call");
  }
}

function addPythonTextReferenceUsageKinds(
  line: string,
  name: string,
  kinds: Set<RepositorySymbolReferenceUsageKind>,
  isPythonImportLine = false,
): void {
  const escapedName = escapeRegExp(name);

  if (
    /^\s*from\b/.test(line) &&
    new RegExp(`\\bimport\\b[^#\\n]*\\b${escapedName}\\b`).test(line)
  ) {
    kinds.add("import");
  }

  if (
    /^\s*import\b/.test(line) &&
    new RegExp(`\\bimport\\b[^#\\n]*\\b${escapedName}\\b`).test(line)
  ) {
    kinds.add("import");
  }

  if (
    isPythonImportLine &&
    new RegExp(`(?:^|\\s)${escapedName}\\b(?=\\s*(?:,|\\)|as\\b|$))`).test(
      line.trim(),
    )
  ) {
    kinds.add("import");
  }

  if (containsAssignmentWriteReference(line, escapedName)) {
    kinds.add("write");
  }

  if (new RegExp(`(?:^|[^A-Za-z0-9_])${escapedName}\\s*\\(`).test(line)) {
    kinds.add("call");
  }
}

function addJavaTextReferenceUsageKinds(
  line: string,
  name: string,
  kinds: Set<RepositorySymbolReferenceUsageKind>,
  javaTypeClauseKind: JavaTypeClauseKind | null = null,
): void {
  const escapedName = escapeRegExp(name);

  if (
    /^\s*import\b/.test(line) &&
    new RegExp(`\\bimport\\b[^;]*\\b${escapedName}\\b`).test(line)
  ) {
    kinds.add("import");
  }

  if (
    new RegExp(
      `\\bnew\\s+(?:[A-Za-z_][\\w]*\\s*\\.\\s*)*${escapedName}\\b`,
    ).test(line)
  ) {
    kinds.add("new");
  }

  if (new RegExp(`\\bextends\\s+${escapedName}\\b`).test(line)) {
    kinds.add("extends");
  }

  if (new RegExp(`\\bimplements\\b[^;{]*\\b${escapedName}\\b`).test(line)) {
    kinds.add("implements");
  }

  if (
    javaTypeClauseKind &&
    new RegExp(`(?:^|[^A-Za-z0-9_])${escapedName}\\b`).test(line)
  ) {
    kinds.add(javaTypeClauseKind);
  }

  if (containsAssignmentWriteReference(line, escapedName)) {
    kinds.add("write");
  }

  if (new RegExp(`(?:^|[^A-Za-z0-9_])${escapedName}\\s*\\(`).test(line)) {
    kinds.add("call");
  }
}

function addGoRustTextReferenceUsageKinds(
  line: string,
  name: string,
  kinds: Set<RepositorySymbolReferenceUsageKind>,
  family: "go" | "rust",
  isGoImportLine = false,
  isRustUseLine = false,
): void {
  const escapedName = escapeRegExp(name);

  if (
    family === "go" &&
    isGoImportLine &&
    new RegExp(`(?:^|\\s)${escapedName}\\b`).test(line.trim())
  ) {
    kinds.add("import");
  }

  if (
    family === "rust" &&
    isRustUseLine &&
    new RegExp(
      `(?:^|::|\\{|,|\\buse\\s+|\\bas\\s+)\\s*${escapedName}\\b(?=\\s*(?:,|;|\\}|as\\b|$))`,
    ).test(line.trim())
  ) {
    kinds.add("import");
  }

  if (containsAssignmentWriteReference(line, escapedName)) {
    kinds.add("write");
  }

  if (new RegExp(`(?:^|[^A-Za-z0-9_])${escapedName}\\s*\\(`).test(line)) {
    kinds.add("call");
  }
}

const ASSIGNMENT_WRITE_OPERATOR_PATTERN =
  "(?:\\+\\+|--|(?:(?:\\+|-|\\*\\*?|//?|%|&|\\||\\^|<<|>>)?=(?![=>])|:=))";

function matchesAssignmentWriteOccurrence(
  after: string,
  escapedName: string,
): boolean {
  return new RegExp(
    `^${escapedName}\\s*${ASSIGNMENT_WRITE_OPERATOR_PATTERN}`,
  ).test(after);
}

function containsAssignmentWriteReference(
  line: string,
  escapedName: string,
): boolean {
  return new RegExp(
    `(?:^|[^A-Za-z0-9_])${escapedName}\\s*${ASSIGNMENT_WRITE_OPERATOR_PATTERN}`,
  ).test(line);
}

function supportsJsTsTypeHeuristics(extension: string): boolean {
  switch (extension) {
    case ".ts":
    case ".mts":
    case ".cts":
    case ".tsx":
      return true;
    default:
      return false;
  }
}

function hasJsTsInlineTypeSpecifierReference(
  line: string,
  name: string,
  keyword: "import" | "export",
): boolean {
  const escapedName = escapeRegExp(name);

  return (
    new RegExp(
      `\\b${keyword}\\b[^;]*\\{[^}]*\\btype\\s+${escapedName}\\b(?=\\s*(?:,|}|as\\b|from\\b))`,
    ).test(line) ||
    new RegExp(
      `\\b${keyword}\\b[^;]*\\{[^}]*\\btype\\s+[A-Za-z_$][\\w$]*\\s+as\\s+${escapedName}\\b`,
    ).test(line)
  );
}

type RustAliasCandidateDefinition = {
  name: string;
  moduleSegments: readonly string[];
  candidate: RustImportDefinitionCandidate;
};

type RustUseAliasRelation =
  | {
      type: "named";
      importedName: string;
      localName: string;
      moduleSegments: readonly string[];
      isPublic: boolean;
      statement: string;
    }
  | {
      type: "wildcard";
      moduleSegments: readonly string[];
      isPublic: boolean;
      statement: string;
    };

function mergeReferenceNamesByPath(
  maps: readonly ReadonlyMap<string, ReadonlySet<string>>[],
): ReadonlyMap<string, ReadonlySet<string>> {
  if (maps.length === 0) {
    return EMPTY_NAMES_BY_PATH;
  }

  const merged = new Map<string, Set<string>>();
  for (const map of maps) {
    for (const [path, names] of map.entries()) {
      const trackedNames = merged.get(path) ?? new Set<string>();
      for (const name of names) {
        trackedNames.add(name);
      }
      merged.set(path, trackedNames);
    }
  }

  if (merged.size === 0) {
    return EMPTY_NAMES_BY_PATH;
  }

  return new Map(
    [...merged.entries()].map(([path, names]) => [
      path,
      Object.freeze(new Set(names)),
    ]),
  );
}

function freezeReferenceNamesByPath(
  namesByPath: ReadonlyMap<string, ReadonlySet<string>> | Map<string, Set<string>>,
): ReadonlyMap<string, ReadonlySet<string>> {
  if (namesByPath.size === 0) {
    return EMPTY_NAMES_BY_PATH;
  }

  return new Map(
    [...namesByPath.entries()].map(([path, names]) => [
      path,
      Object.freeze(new Set(names)),
    ]),
  );
}

export async function buildPythonAliasReferenceNamesByPath(params: {
  workspaceRoot: string;
  files: readonly FileEntry[];
  projects: readonly RepositoryProjectSignal[];
  matchedDefinitions: readonly RepositorySymbolDefinitionEntry[];
  normalizedPath: string | null;
  projectRoots: readonly string[];
  eligibleProjectRoots: ReadonlySet<string> | null;
}): Promise<{
  referenceNamesByPath: ReadonlyMap<string, ReadonlySet<string>>;
  importOnlyReferenceNamesByPath: ReadonlyMap<string, ReadonlySet<string>>;
  rawImportReferenceNamesByPath: ReadonlyMap<string, ReadonlySet<string>>;
  compatibleDefinitionKeys: ReadonlySet<string>;
  compatibleDefinitionKeysByPath: ReadonlyMap<string, ReadonlySet<string>>;
  definitionLikeLinesByPath: ReadonlyMap<string, ReadonlySet<number>>;
}> {
  const trackedDefinitionsByPath = new Map<string, Set<string>>();
  const trackedDefinitionCandidatesByPath = new Map<
    string,
    PythonImportDefinitionCandidate[]
  >();
  for (const definition of params.matchedDefinitions) {
    if (definition.family !== "python") {
      continue;
    }

    const names = trackedDefinitionsByPath.get(definition.path) ?? new Set<string>();
    names.add(definition.name);
    trackedDefinitionsByPath.set(definition.path, names);

    const candidates =
      trackedDefinitionCandidatesByPath.get(definition.path) ?? [];
    candidates.push({
      definitionKey: createDefinitionEdgeLookupKey(definition),
      name: definition.name,
      ownerRoot: resolvePythonOwnerRoot(definition.path, params.projectRoots),
    });
    trackedDefinitionCandidatesByPath.set(definition.path, candidates);
  }
  if (trackedDefinitionsByPath.size === 0) {
    return {
      referenceNamesByPath: EMPTY_NAMES_BY_PATH,
      importOnlyReferenceNamesByPath: EMPTY_NAMES_BY_PATH,
      rawImportReferenceNamesByPath: EMPTY_NAMES_BY_PATH,
      compatibleDefinitionKeys: EMPTY_DEFINITION_KEYS,
      compatibleDefinitionKeysByPath: EMPTY_NAMES_BY_PATH,
      definitionLikeLinesByPath: EMPTY_NUMBERS_BY_PATH,
    };
  }

  const fileSet = new Set(params.files.map((file) => file.path));
  const resolvePythonImportSourcePath = createPythonImportSourcePathResolver({
    workspaceRoot: params.workspaceRoot,
    fileSet,
    projects: params.projects,
    projectRoots: params.projectRoots,
  });
  const pythonPackageModuleNamesBySourcePath =
    buildPythonPackageModuleNamesBySourcePath({
      matchedDefinitions: params.matchedDefinitions,
      fileSet,
    });
  const relevantFiles = params.files
    .filter((file) => inferProjectFamily(file.extension) === "python")
    .filter((file) =>
      params.normalizedPath ? isFileWithinPathFilter(file.path, params.normalizedPath) : true,
    )
    .filter((file) =>
      isFileWithinEligibleProjectRoot(
        file.path,
        params.projectRoots,
        params.eligibleProjectRoots,
      ),
    );
  if (relevantFiles.length === 0) {
    return {
      referenceNamesByPath: EMPTY_NAMES_BY_PATH,
      importOnlyReferenceNamesByPath: EMPTY_NAMES_BY_PATH,
      rawImportReferenceNamesByPath: EMPTY_NAMES_BY_PATH,
      compatibleDefinitionKeys: EMPTY_DEFINITION_KEYS,
      compatibleDefinitionKeysByPath: EMPTY_NAMES_BY_PATH,
      definitionLikeLinesByPath: EMPTY_NUMBERS_BY_PATH,
    };
  }

  const pythonImportRelationFiles = await Promise.all(
    relevantFiles.map(async (file) => {
      const content = stripLeadingBom(await readFile(file.absolutePath, "utf8"));
      const lines = content.split(/\r?\n/);
      const sanitizerState = createReferenceSanitizerState();
      const pythonImportStatementRecords = collectPythonImportStatementRecords(
        lines.map((line) => sanitizeReferenceLine(line, "python", sanitizerState)),
      );
      return Object.freeze({
        path: file.path,
        explicitAllNames: collectExplicitPythonAllNames(content),
        moduleRelations: Object.freeze(
          pythonImportStatementRecords.flatMap((record) => [
            ...collectPythonImportModuleRelations({
              line: record.statement,
              lineNumber: record.startLine,
              fromPath: file.path,
              resolveSourcePath: resolvePythonImportSourcePath,
            }),
            ...collectPythonFromImportModuleRelations({
              line: record.statement,
              lineNumber: record.startLine,
              fromPath: file.path,
              resolveSourcePath: resolvePythonImportSourcePath,
            }),
          ]),
        ),
        relations: Object.freeze(
          pythonImportStatementRecords.flatMap((record) =>
            collectPythonImportAliasRelations({
              line: record.statement,
              lineNumber: record.startLine,
              fromPath: file.path,
              resolveSourcePath: resolvePythonImportSourcePath,
            }),
          ),
        ),
      });
    }),
  );

  const trackedExportNamesByPath = new Map<string, Set<string>>();
  const trackedExportDefinitionCandidatesByPath = new Map<
    string,
    Map<string, PythonImportDefinitionCandidate[]>
  >();
  const explicitAllNamesByPath = new Map<string, ReadonlySet<string>>();
  for (const [filePath, names] of trackedDefinitionsByPath.entries()) {
    trackedExportNamesByPath.set(filePath, new Set(names));
  }
  for (const [filePath, candidates] of trackedDefinitionCandidatesByPath.entries()) {
    const exportCandidatesByName = new Map<string, PythonImportDefinitionCandidate[]>();
    for (const candidate of candidates) {
      const exportCandidates = exportCandidatesByName.get(candidate.name) ?? [];
      exportCandidates.push(candidate);
      exportCandidatesByName.set(candidate.name, exportCandidates);
    }
    trackedExportDefinitionCandidatesByPath.set(filePath, exportCandidatesByName);
  }
  for (const file of pythonImportRelationFiles) {
    if (!file.explicitAllNames) {
      continue;
    }

    explicitAllNamesByPath.set(file.path, file.explicitAllNames);
  }

  const aliasNamesByPath = new Map<string, Set<string>>();
  const rawImportReferenceNamesByPath = new Map<string, Set<string>>();
  const compatibleDefinitionKeys = new Set<string>();
  const compatibleDefinitionKeysByPath = new Map<string, Set<string>>();
  const definitionLikeLinesByPath = new Map<string, Set<number>>();
  let changed = true;
  while (changed) {
    changed = false;

    for (const file of pythonImportRelationFiles) {
      const fileOwnerRoot = resolvePythonOwnerRoot(file.path, params.projectRoots);
      const localNames = aliasNamesByPath.get(file.path) ?? new Set<string>();
      const exportNames =
        trackedExportNamesByPath.get(file.path) ?? new Set<string>();
      trackedExportNamesByPath.set(file.path, exportNames);

      for (const relation of file.relations) {
        if (relation.type === "named") {
          const sourceCandidates =
            trackedExportDefinitionCandidatesByPath
              .get(relation.sourcePath)
              ?.get(relation.importedName) ??
            (trackedDefinitionCandidatesByPath
              .get(relation.sourcePath)
              ?.filter((candidate) => candidate.name === relation.importedName) ??
              []);
          if (
            !trackedExportNamesByPath
              .get(relation.sourcePath)
              ?.has(relation.importedName)
          ) {
            continue;
          }

          addCompatiblePythonDefinitionKeys({
            compatibleDefinitionKeys,
            candidates: sourceCandidates,
            fileOwnerRoot,
          });
          addCompatiblePythonDefinitionKeysByPath({
            compatibleDefinitionKeysByPath,
            path: file.path,
            candidates: sourceCandidates,
            fileOwnerRoot,
          });

          if (!localNames.has(relation.localName)) {
            localNames.add(relation.localName);
            aliasNamesByPath.set(file.path, localNames);
            changed = true;
          }

          if (!exportNames.has(relation.localName)) {
            exportNames.add(relation.localName);
            changed = true;
          }
          if (sourceCandidates.length > 0) {
            addPythonExportDefinitionCandidates({
              trackedExportDefinitionCandidatesByPath,
              path: file.path,
              exportName: relation.localName,
              candidates: sourceCandidates,
            });
          }
          addPythonDefinitionLikeLine({
            definitionLikeLinesByPath,
            filePath: file.path,
            line: relation.line,
          });
          continue;
        }

        const importedNames =
          trackedExportNamesByPath.get(relation.sourcePath);
        const sourceExportDefinitionCandidatesByName =
          trackedExportDefinitionCandidatesByPath.get(relation.sourcePath);
        if (!importedNames || importedNames.size === 0) {
          continue;
        }

        let wildcardMatched = false;
        for (const importedName of importedNames) {
          if (
            !isPythonWildcardImportedNameVisible(
              importedName,
              explicitAllNamesByPath.get(relation.sourcePath) ?? null,
            )
          ) {
            continue;
          }

          wildcardMatched = true;
          if (!localNames.has(importedName)) {
            localNames.add(importedName);
            aliasNamesByPath.set(file.path, localNames);
            changed = true;
          }

          if (!exportNames.has(importedName)) {
            exportNames.add(importedName);
            changed = true;
          }
          const sourceCandidates =
            sourceExportDefinitionCandidatesByName?.get(importedName) ?? [];
          if (sourceCandidates.length > 0) {
            addPythonExportDefinitionCandidates({
              trackedExportDefinitionCandidatesByPath,
              path: file.path,
              exportName: importedName,
              candidates: sourceCandidates,
            });
          }
        }

        if (!wildcardMatched) {
          continue;
        }

        addPythonDefinitionLikeLine({
          definitionLikeLinesByPath,
          filePath: file.path,
          line: relation.line,
        });
        const wildcardSourceCandidates = sourceExportDefinitionCandidatesByName
          ? [...sourceExportDefinitionCandidatesByName.values()].flat()
          : (trackedDefinitionCandidatesByPath.get(relation.sourcePath) ?? []);
        addCompatiblePythonDefinitionKeys({
          compatibleDefinitionKeys,
          candidates: wildcardSourceCandidates,
          fileOwnerRoot,
        });
        addCompatiblePythonDefinitionKeysByPath({
          compatibleDefinitionKeysByPath,
          path: file.path,
          candidates: wildcardSourceCandidates,
          fileOwnerRoot,
        });

        const rawImportNames =
          rawImportReferenceNamesByPath.get(file.path) ?? new Set<string>();
        if (!rawImportNames.has(relation.statement)) {
          rawImportNames.add(relation.statement);
          rawImportReferenceNamesByPath.set(file.path, rawImportNames);
          changed = true;
        }
      }
    }
  }

  const moduleReferenceNamesByPath = new Map<string, Set<string>>();
  const importOnlyReferenceNamesByPath = new Map<string, Set<string>>();
  const directModuleImportReferenceNamesByPath = new Map<string, Set<string>>();
  for (const file of pythonImportRelationFiles) {
    const fileOwnerRoot = resolvePythonOwnerRoot(file.path, params.projectRoots);
    for (const relation of file.relations) {
      if (relation.type !== "named") {
        continue;
      }

      if (
        !pythonPackageModuleNamesBySourcePath
          .get(relation.sourcePath)
          ?.has(relation.importedName)
      ) {
        continue;
      }

      const importOnlyNames =
        importOnlyReferenceNamesByPath.get(file.path) ?? new Set<string>();
      importOnlyNames.add(relation.localName);
      importOnlyReferenceNamesByPath.set(file.path, importOnlyNames);
    }

    for (const relation of file.moduleRelations) {
      const trackedExportNames = trackedExportNamesByPath.get(relation.sourcePath);
      const sourceExportDefinitionCandidatesByName =
        trackedExportDefinitionCandidatesByPath.get(relation.sourcePath);
      if (!trackedExportNames || trackedExportNames.size === 0) {
        continue;
      }

      const referenceNames =
        moduleReferenceNamesByPath.get(file.path) ?? new Set<string>();
      for (const exportName of trackedExportNames) {
        referenceNames.add(`${relation.memberReferencePrefix}.${exportName}`);
        const sourceCandidates =
          sourceExportDefinitionCandidatesByName?.get(exportName) ?? [];
        if (sourceCandidates.length > 0) {
          addCompatiblePythonDefinitionKeys({
            compatibleDefinitionKeys,
            candidates: sourceCandidates,
            fileOwnerRoot,
          });
          addCompatiblePythonDefinitionKeysByPath({
            compatibleDefinitionKeysByPath,
            path: file.path,
            candidates: sourceCandidates,
            fileOwnerRoot,
          });
        }
      }
      moduleReferenceNamesByPath.set(file.path, referenceNames);

      const importOnlyNames =
        importOnlyReferenceNamesByPath.get(file.path) ?? new Set<string>();
      importOnlyNames.add(relation.importReferenceName);
      importOnlyReferenceNamesByPath.set(file.path, importOnlyNames);

      if (!trackedDefinitionsByPath.has(relation.sourcePath)) {
        continue;
      }

      const directImportNames =
        directModuleImportReferenceNamesByPath.get(file.path) ?? new Set<string>();
      directImportNames.add(relation.memberReferencePrefix);
      directModuleImportReferenceNamesByPath.set(file.path, directImportNames);
    }
  }

  return {
    referenceNamesByPath: mergeReferenceNamesByPath([
      freezeReferenceNamesByPath(aliasNamesByPath),
      freezeReferenceNamesByPath(moduleReferenceNamesByPath),
    ]),
    importOnlyReferenceNamesByPath: mergeReferenceNamesByPath([
      freezeReferenceNamesByPath(importOnlyReferenceNamesByPath),
      freezeReferenceNamesByPath(directModuleImportReferenceNamesByPath),
    ]),
    rawImportReferenceNamesByPath:
      freezeReferenceNamesByPath(rawImportReferenceNamesByPath),
    compatibleDefinitionKeys: Object.freeze(new Set(compatibleDefinitionKeys)),
    compatibleDefinitionKeysByPath:
      freezeReferenceNamesByPath(compatibleDefinitionKeysByPath),
    definitionLikeLinesByPath:
      freezeDefinitionLinesByPath(definitionLikeLinesByPath),
  };
}

async function bootstrapPythonAliasMatchedDefinitions(params: {
  workspaceRoot: string;
  requestedName: string;
  requestedKind: RepositorySymbolDefinitionEntry["kind"] | null;
  requestedFamily: RepositoryProjectFamily | null;
  requestedRoot?: string;
  requestedDefinitionPath: string | null;
  requestedDefinitionLine: number | null;
  normalizedPath: string | null;
  files: readonly FileEntry[];
  projects: readonly RepositoryProjectSignal[];
  definitions: readonly RepositorySymbolDefinitionEntry[];
  projectRoots: readonly string[];
  eligibleProjectRoots: ReadonlySet<string> | null;
}): Promise<readonly RepositorySymbolDefinitionEntry[]> {
  if (params.requestedFamily !== null && params.requestedFamily !== "python") {
    return Object.freeze([]);
  }

  const pythonDefinitions = params.definitions.filter(
    (definition) =>
      definition.family === "python" &&
      (params.requestedDefinitionPath
        ? definition.path === params.requestedDefinitionPath
        : true) &&
      (params.requestedDefinitionLine
        ? definition.line === params.requestedDefinitionLine
        : true),
  );
  if (pythonDefinitions.length === 0) {
    return Object.freeze([]);
  }

  const fileSet = new Set(params.files.map((file) => file.path));
  const resolvePythonImportSourcePath = createPythonImportSourcePathResolver({
    workspaceRoot: params.workspaceRoot,
    fileSet,
    projects: params.projects,
    projectRoots: params.projectRoots,
  });
  const pythonPackageModuleNamesBySourcePath =
    buildPythonPackageModuleNamesBySourcePath({
      matchedDefinitions: pythonDefinitions,
      fileSet,
    });
  const relevantFiles = params.files
    .filter((file) => inferProjectFamily(file.extension) === "python")
    .filter((file) =>
      params.normalizedPath ? isFileWithinPathFilter(file.path, params.normalizedPath) : true,
    )
    .filter((file) =>
      isFileWithinEligibleProjectRoot(
        file.path,
        params.projectRoots,
        params.eligibleProjectRoots,
      ),
    );
  if (relevantFiles.length === 0) {
    return Object.freeze([]);
  }

  const pythonImportRelationFiles = await Promise.all(
    relevantFiles.map(async (file) => {
      const content = stripLeadingBom(await readFile(file.absolutePath, "utf8"));
      const lines = content.split(/\r?\n/);
      const sanitizerState = createReferenceSanitizerState();
      const pythonImportStatementRecords = collectPythonImportStatementRecords(
        lines.map((line) => sanitizeReferenceLine(line, "python", sanitizerState)),
      );
      return Object.freeze({
        path: file.path,
        moduleRelations: Object.freeze(
          pythonImportStatementRecords.flatMap((record) => [
            ...collectPythonImportModuleRelations({
              line: record.statement,
              lineNumber: record.startLine,
              fromPath: file.path,
              resolveSourcePath: resolvePythonImportSourcePath,
            }),
            ...collectPythonFromImportModuleRelations({
              line: record.statement,
              lineNumber: record.startLine,
              fromPath: file.path,
              resolveSourcePath: resolvePythonImportSourcePath,
            }),
          ]),
        ),
        relations: Object.freeze(
          pythonImportStatementRecords.flatMap((record) =>
            collectPythonImportAliasRelations({
              line: record.statement,
              lineNumber: record.startLine,
              fromPath: file.path,
              resolveSourcePath: resolvePythonImportSourcePath,
            }),
          ),
        ),
      });
    }),
  );

  const trackedExportNamesByPath = new Map<string, Set<string>>();
  const trackedExportDefinitionCandidatesByPath = new Map<
    string,
    Map<string, PythonImportDefinitionCandidate[]>
  >();

  for (const definition of pythonDefinitions) {
    const names = trackedExportNamesByPath.get(definition.path) ?? new Set<string>();
    names.add(definition.name);
    trackedExportNamesByPath.set(definition.path, names);

    addPythonExportDefinitionCandidates({
      trackedExportDefinitionCandidatesByPath,
      path: definition.path,
      exportName: definition.name,
      candidates: [
        {
          definitionKey: createDefinitionEdgeLookupKey(definition),
          name: definition.name,
          ownerRoot: resolvePythonOwnerRoot(definition.path, params.projectRoots),
        },
      ],
    });
  }

  let changed = true;
  while (changed) {
    changed = false;

    for (const file of pythonImportRelationFiles) {
      const exportNames = trackedExportNamesByPath.get(file.path) ?? new Set<string>();
      trackedExportNamesByPath.set(file.path, exportNames);

      for (const relation of file.relations) {
        if (relation.type !== "named") {
          continue;
        }

        if (
          !trackedExportNamesByPath
            .get(relation.sourcePath)
            ?.has(relation.importedName)
        ) {
          continue;
        }

        if (!exportNames.has(relation.localName)) {
          exportNames.add(relation.localName);
          changed = true;
        }

        const sourceCandidates =
          trackedExportDefinitionCandidatesByPath
            .get(relation.sourcePath)
            ?.get(relation.importedName) ?? [];
        if (sourceCandidates.length === 0) {
          continue;
        }

        const previousCount =
          trackedExportDefinitionCandidatesByPath
            .get(file.path)
            ?.get(relation.localName)?.length ?? 0;
        addPythonExportDefinitionCandidates({
          trackedExportDefinitionCandidatesByPath,
          path: file.path,
          exportName: relation.localName,
          candidates: sourceCandidates,
        });
        const nextCount =
          trackedExportDefinitionCandidatesByPath
            .get(file.path)
            ?.get(relation.localName)?.length ?? 0;
        if (nextCount > previousCount) {
          changed = true;
        }
      }
    }
  }

  const relationScopedDefinitionKeys = new Set<string>();
  for (const file of pythonImportRelationFiles) {
    for (const relation of file.moduleRelations) {
      const exportedNames = trackedExportNamesByPath.get(relation.sourcePath);
      if (!exportedNames?.has(params.requestedName)) {
        continue;
      }

      const candidates =
        trackedExportDefinitionCandidatesByPath
          .get(relation.sourcePath)
          ?.get(params.requestedName) ?? [];
      for (const candidate of candidates) {
        relationScopedDefinitionKeys.add(candidate.definitionKey);
      }
    }
  }

  const candidateDefinitionKeys = new Set(
    relationScopedDefinitionKeys.size > 0 ? relationScopedDefinitionKeys : [],
  );
  if (candidateDefinitionKeys.size === 0) {
  for (const [path, exportNames] of trackedExportNamesByPath.entries()) {
    if (!exportNames.has(params.requestedName)) {
      continue;
    }

    const candidates =
      trackedExportDefinitionCandidatesByPath
        .get(path)
        ?.get(params.requestedName) ?? [];
    for (const candidate of candidates) {
      candidateDefinitionKeys.add(candidate.definitionKey);
    }
  }
  }

  if (candidateDefinitionKeys.size === 0) {
    return Object.freeze([]);
  }

  const normalizedRoot = params.requestedRoot
    ? normalizeWorkspacePath(params.workspaceRoot, params.requestedRoot)
    : null;

  return Object.freeze(
    params.definitions
      .filter((definition) =>
        candidateDefinitionKeys.has(createDefinitionEdgeLookupKey(definition)),
      )
      .filter((definition) => definition.family === "python")
      .filter((definition) =>
        normalizedRoot
          ? definition.root === normalizedRoot ||
            (normalizedRoot === "." && definition.root === null)
          : true,
      )
      .filter((definition) =>
        params.normalizedPath
          ? isFileWithinPathFilter(definition.path, params.normalizedPath)
          : true,
      )
      .filter((definition) =>
        params.requestedKind ? definition.kind === params.requestedKind : true,
      )
      .sort(compareSymbolDefinitions),
  );
}

function buildPythonPackageModuleNamesBySourcePath(params: {
  matchedDefinitions: readonly RepositorySymbolDefinitionEntry[];
  fileSet: ReadonlySet<string>;
}): ReadonlyMap<string, ReadonlySet<string>> {
  const moduleNamesBySourcePath = new Map<string, Set<string>>();

  for (const definition of params.matchedDefinitions) {
    if (definition.family !== "python") {
      continue;
    }

    const relation = resolvePythonPackageModuleRelationFromDefinitionPath({
      path: definition.path,
      fileSet: params.fileSet,
    });
    if (!relation) {
      continue;
    }

    const moduleNames =
      moduleNamesBySourcePath.get(relation.sourcePath) ?? new Set<string>();
    moduleNames.add(relation.moduleName);
    moduleNamesBySourcePath.set(relation.sourcePath, moduleNames);
  }

  return freezeReferenceNamesByPath(moduleNamesBySourcePath);
}

export function collectExplicitPythonAllNames(
  content: string,
): ReadonlySet<string> | null {
  const matches = [
    ...content.matchAll(
      /(?:^|\n)\s*__all__\s*=\s*([\[\(][\s\S]*?[\]\)])/g,
    ),
  ];
  if (matches.length === 0) {
    return null;
  }

  const expression = matches[matches.length - 1]?.[1] ?? null;
  if (!expression) {
    return null;
  }

  const names = new Set<string>();
  const literalPattern = /'([^'\\]*(?:\\.[^'\\]*)*)'|\"([^\"\\]*(?:\\.[^\"\\]*)*)\"/g;
  for (const match of expression.matchAll(literalPattern)) {
    const candidate = match[1] ?? match[2] ?? "";
    if (!candidate) {
      continue;
    }

    names.add(candidate);
  }

  return Object.freeze(names);
}

export function isPythonWildcardImportedNameVisible(
  name: string,
  explicitAllNames: ReadonlySet<string> | null,
): boolean {
  if (explicitAllNames) {
    return explicitAllNames.has(name);
  }

  return !name.startsWith("_");
}

export async function buildJavaImportReferenceNamesByPath(params: {
  files: readonly FileEntry[];
  matchedDefinitions: readonly RepositorySymbolDefinitionEntry[];
  normalizedPath: string | null;
  projectRoots: readonly string[];
  eligibleProjectRoots: ReadonlySet<string> | null;
}): Promise<{
  rawImportReferenceNamesByPath: ReadonlyMap<string, ReadonlySet<string>>;
  compatibleDefinitionKeys: ReadonlySet<string>;
  compatibleDefinitionKeysByPath: ReadonlyMap<string, ReadonlySet<string>>;
}> {
  const relevantFiles = params.files
    .filter((file) => inferProjectFamily(file.extension) === "java")
    .filter((file) =>
      params.normalizedPath ? isFileWithinPathFilter(file.path, params.normalizedPath) : true,
    )
    .filter((file) =>
      isFileWithinEligibleProjectRoot(
        file.path,
        params.projectRoots,
        params.eligibleProjectRoots,
      ),
    );
  if (relevantFiles.length === 0) {
    return {
      rawImportReferenceNamesByPath: EMPTY_NAMES_BY_PATH,
      compatibleDefinitionKeys: EMPTY_DEFINITION_KEYS,
      compatibleDefinitionKeysByPath: EMPTY_NAMES_BY_PATH,
    };
  }

  const javaImportRelationFiles = await Promise.all(
    relevantFiles.map(async (file) => {
      const content = stripLeadingBom(await readFile(file.absolutePath, "utf8"));
      const lines = content.split(/\r?\n/);
      const sanitizerState = createReferenceSanitizerState();
      const sanitizedLines = lines.map((line) =>
        sanitizeReferenceLine(line, "java", sanitizerState),
      );
      return Object.freeze({
        path: file.path,
        packageName: collectJavaPackageName(sanitizedLines),
        importRelations: collectJavaImportWildcardRelations(sanitizedLines),
        sanitizedLines: Object.freeze(sanitizedLines),
      });
    }),
  );

  const packageNameByPath = new Map<string, string>();
  for (const file of javaImportRelationFiles) {
    if (file.packageName) {
      packageNameByPath.set(file.path, file.packageName);
    }
  }
  const trackedDefinitionCandidatesByPackage = new Map<
    string,
    JavaImportDefinitionCandidate[]
  >();
  const trackedDefinitionCandidatesByQualifiedType = new Map<
    string,
    JavaImportDefinitionCandidate[]
  >();
  const trackedDefinitionCandidatesByPackageOwnerType = new Map<
    string,
    Map<string, JavaImportDefinitionCandidate[]>
  >();
  for (const definition of params.matchedDefinitions) {
    if (definition.family !== "java") {
      continue;
    }

    const packageName = packageNameByPath.get(definition.path);
    if (!packageName) {
      continue;
    }

    const candidates =
      trackedDefinitionCandidatesByPackage.get(packageName) ?? [];
    candidates.push({
      definitionKey: createDefinitionEdgeLookupKey(definition),
      name: definition.name,
      kind: definition.kind,
      path: definition.path,
      line: definition.line,
      ownerRoot: resolveJavaOwnerRoot(definition.path, params.projectRoots),
    });
    trackedDefinitionCandidatesByPackage.set(packageName, candidates);

    const sourceTypeName = getJavaSourceTypeName(definition.path);
    if (!sourceTypeName) {
      continue;
    }

    const qualifiedTypeKey = createJavaQualifiedTypeKey(
      packageName,
      sourceTypeName,
    );
    const packageOwnerTypeCandidates =
      trackedDefinitionCandidatesByPackageOwnerType.get(packageName) ??
      new Map<string, JavaImportDefinitionCandidate[]>();
    const ownerTypeCandidates =
      packageOwnerTypeCandidates.get(sourceTypeName) ?? [];
    ownerTypeCandidates.push({
      definitionKey: createDefinitionEdgeLookupKey(definition),
      name: definition.name,
      kind: definition.kind,
      path: definition.path,
      line: definition.line,
      ownerRoot: resolveJavaOwnerRoot(definition.path, params.projectRoots),
    });
    packageOwnerTypeCandidates.set(sourceTypeName, ownerTypeCandidates);
    trackedDefinitionCandidatesByPackageOwnerType.set(
      packageName,
      packageOwnerTypeCandidates,
    );
    const typeCandidates =
      trackedDefinitionCandidatesByQualifiedType.get(qualifiedTypeKey) ?? [];
    typeCandidates.push({
      definitionKey: createDefinitionEdgeLookupKey(definition),
      name: definition.name,
      kind: definition.kind,
      path: definition.path,
      line: definition.line,
      ownerRoot: resolveJavaOwnerRoot(definition.path, params.projectRoots),
    });
    trackedDefinitionCandidatesByQualifiedType.set(
      qualifiedTypeKey,
      typeCandidates,
    );
  }

  if (trackedDefinitionCandidatesByPackage.size === 0) {
    return {
      rawImportReferenceNamesByPath: EMPTY_NAMES_BY_PATH,
      compatibleDefinitionKeys: EMPTY_DEFINITION_KEYS,
      compatibleDefinitionKeysByPath: EMPTY_NAMES_BY_PATH,
    };
  }

  const rawImportReferenceNamesByPath = new Map<string, Set<string>>();
  const compatibleDefinitionKeys = new Set<string>();
  const compatibleDefinitionKeysByPath = new Map<string, Set<string>>();
  for (const file of javaImportRelationFiles) {
    const fileOwnerRoot = resolveJavaOwnerRoot(file.path, params.projectRoots);
    for (const relation of file.importRelations) {
      const trackedCandidates =
        relation.isStatic && relation.ownerTypeName
          ? (trackedDefinitionCandidatesByQualifiedType.get(
              createJavaQualifiedTypeKey(
                relation.packageName,
                relation.ownerTypeName,
              ),
            ) ?? [])
          : (trackedDefinitionCandidatesByPackage.get(relation.packageName) ?? []);
      const compatibleDefinitions =
        trackedCandidates.filter(
          (definition) =>
            (relation.importedName === null ||
              definition.name === relation.importedName) &&
            areCompatibleImportRoots(fileOwnerRoot, definition.ownerRoot),
        );
      if (compatibleDefinitions.length === 0) {
        continue;
      }

      for (const definition of compatibleDefinitions) {
        compatibleDefinitionKeys.add(definition.definitionKey);
        addCompatibleDefinitionKeyByPath({
          compatibleDefinitionKeysByPath,
          path: file.path,
          definitionKey: definition.definitionKey,
        });
      }

      const rawImportNames =
        rawImportReferenceNamesByPath.get(file.path) ?? new Set<string>();
      rawImportNames.add(relation.statement);
      rawImportReferenceNamesByPath.set(file.path, rawImportNames);
    }
    if (file.packageName) {
      const samePackageDefinitions =
        trackedDefinitionCandidatesByPackage.get(file.packageName) ?? [];
      const samePackageDefinitionsByOwnerType =
        trackedDefinitionCandidatesByPackageOwnerType.get(file.packageName) ??
        null;
      const javaTypeClauseState = createJavaTypeClauseLineTrackingState();
      const samePackageTypeReferenceLines = file.sanitizedLines.map((line) =>
        Object.freeze({
          line,
          javaTypeClauseKind: updateJavaTypeClauseLineTrackingState(
            line,
            javaTypeClauseState,
          ),
        }),
      );
      for (const definition of samePackageDefinitions) {
        if (!isJavaTypeDefinitionKind(definition.kind)) {
          continue;
        }

        const matchedTypeReference = samePackageTypeReferenceLines.some(
          (entry, index) =>
            !(file.path === definition.path && index + 1 === definition.line) &&
            containsSimpleJavaTypeReference(
              entry.line,
              definition.name,
              entry.javaTypeClauseKind,
            ),
        );
        if (
          matchedTypeReference &&
          areCompatibleImportRoots(fileOwnerRoot, definition.ownerRoot)
        ) {
          compatibleDefinitionKeys.add(definition.definitionKey);
          addCompatibleDefinitionKeyByPath({
            compatibleDefinitionKeysByPath,
            path: file.path,
            definitionKey: definition.definitionKey,
          });
        }
      }
      if (samePackageDefinitionsByOwnerType) {
        for (const [
          ownerTypeName,
          ownerTypeDefinitions,
        ] of samePackageDefinitionsByOwnerType.entries()) {
          for (const definition of ownerTypeDefinitions) {
            if (
              !areCompatibleImportRoots(fileOwnerRoot, definition.ownerRoot)
            ) {
              continue;
            }

            const matchedQualifiedMemberReference = file.sanitizedLines.some(
              (line, index) =>
                !(file.path === definition.path && index + 1 === definition.line) &&
                containsSamePackageJavaQualifiedMemberReference({
                  line,
                  ownerTypeName,
                  memberName: definition.name,
                }),
            );
            if (!matchedQualifiedMemberReference) {
              continue;
            }

            compatibleDefinitionKeys.add(definition.definitionKey);
            addCompatibleDefinitionKeyByPath({
              compatibleDefinitionKeysByPath,
              path: file.path,
              definitionKey: definition.definitionKey,
            });
          }
        }
      }
    }

    for (const [packageName, candidates] of trackedDefinitionCandidatesByPackage) {
      const matchedNames = new Set(
        candidates
          .map((candidate) => candidate.name)
          .filter((name) =>
            file.sanitizedLines.some((line) =>
              containsQualifiedJavaTypeReference(line, packageName, name),
            ),
          ),
      );
      if (matchedNames.size === 0) {
        continue;
      }

      for (const definition of candidates) {
        if (
          matchedNames.has(definition.name) &&
          areCompatibleImportRoots(fileOwnerRoot, definition.ownerRoot)
        ) {
          compatibleDefinitionKeys.add(definition.definitionKey);
          addCompatibleDefinitionKeyByPath({
            compatibleDefinitionKeysByPath,
            path: file.path,
            definitionKey: definition.definitionKey,
          });
        }
      }
    }

    for (const [
      packageName,
      packageOwnerTypeCandidates,
    ] of trackedDefinitionCandidatesByPackageOwnerType.entries()) {
      for (const [
        ownerTypeName,
        ownerTypeDefinitions,
      ] of packageOwnerTypeCandidates.entries()) {
        for (const definition of ownerTypeDefinitions) {
          if (
            !areCompatibleImportRoots(fileOwnerRoot, definition.ownerRoot)
          ) {
            continue;
          }

          const matchedQualifiedMemberReference = file.sanitizedLines.some(
            (line, index) =>
              !(file.path === definition.path && index + 1 === definition.line) &&
              containsQualifiedJavaMemberReference({
                line,
                packageName,
                ownerTypeName,
                memberName: definition.name,
              }),
          );
          if (!matchedQualifiedMemberReference) {
            continue;
          }

          compatibleDefinitionKeys.add(definition.definitionKey);
          addCompatibleDefinitionKeyByPath({
            compatibleDefinitionKeysByPath,
            path: file.path,
            definitionKey: definition.definitionKey,
          });
        }
      }
    }
  }

  return {
    rawImportReferenceNamesByPath:
      freezeReferenceNamesByPath(rawImportReferenceNamesByPath),
    compatibleDefinitionKeys: Object.freeze(new Set(compatibleDefinitionKeys)),
    compatibleDefinitionKeysByPath:
      freezeReferenceNamesByPath(compatibleDefinitionKeysByPath),
  };
}

export async function buildGoImportReferenceNamesByPath(params: {
  files: readonly FileEntry[];
  projects: readonly RepositoryProjectSignal[];
  matchedDefinitions: readonly RepositorySymbolDefinitionEntry[];
  normalizedPath: string | null;
  projectRoots: readonly string[];
  eligibleProjectRoots: ReadonlySet<string> | null;
}): Promise<{
  importOnlyReferenceNamesByPath: ReadonlyMap<string, ReadonlySet<string>>;
  rawImportReferenceNamesByPath: ReadonlyMap<string, ReadonlySet<string>>;
  compatibleDefinitionKeys: ReadonlySet<string>;
  compatibleDefinitionKeysByPath: ReadonlyMap<string, ReadonlySet<string>>;
}> {
  const trackedDefinitionsByImportPath = new Map<
    string,
    GoImportDefinitionCandidate[]
  >();
  const trackedDefinitionsByPackageKey = new Map<
    string,
    GoImportDefinitionCandidate[]
  >();
  const goFilePackageNames = await collectGoPackageNames(params.files);
  const goModulePathByRoot = new Map<string, Promise<string | null>>();
  const goRawContentByPath = new Map<string, Promise<string | null>>();
  const loadGoFileContent = (file: FileEntry): Promise<string | null> => {
    const cached = goRawContentByPath.get(file.path);
    if (cached) {
      return cached;
    }

    const contentPromise = readFile(file.absolutePath, "utf8")
      .then(stripLeadingBom)
      .catch(() => null);
    goRawContentByPath.set(file.path, contentPromise);
    return contentPromise;
  };

  for (const project of params.projects) {
    if (
      project.family === "go" &&
      isRepositoryProjectProfile(project) &&
      project.name
    ) {
      goModulePathByRoot.set(project.root, Promise.resolve(project.name));
    }
  }

  for (const definition of params.matchedDefinitions) {
    if (definition.family !== "go") {
      continue;
    }

    const ownerRoot = resolveGoOwnerRoot(definition.path, params.projectRoots);
    const packageName = goFilePackageNames.get(definition.path) ?? null;
    const moduleName =
      ownerRoot !== null
        ? await loadGoModulePathForRoot({
            root: ownerRoot,
            files: params.files,
            loadContent: loadGoFileContent,
            cache: goModulePathByRoot,
          })
        : null;
    const packageImportPaths =
      ownerRoot !== null && moduleName
      ? [
          buildGoPackageImportPath({
            definitionPath: definition.path,
            root: ownerRoot,
            moduleName,
          }),
        ].filter((path): path is string => Boolean(path))
      : buildGoFallbackImportPaths({
          definitionPath: definition.path,
        });
    if (packageImportPaths.length === 0) {
      continue;
    }

    for (const packageImportPath of packageImportPaths) {
      const trackedDefinitions =
        trackedDefinitionsByImportPath.get(packageImportPath) ?? [];
      trackedDefinitions.push({
        definitionKey: createDefinitionEdgeLookupKey(definition),
        name: definition.name,
        path: definition.path,
        line: definition.line,
        ownerRoot,
      });
      trackedDefinitionsByImportPath.set(packageImportPath, trackedDefinitions);
    }

    if (ownerRoot && packageName) {
      const samePackageKey = createGoSamePackageKey(ownerRoot, packageName);
      const trackedDefinitions =
        trackedDefinitionsByPackageKey.get(samePackageKey) ?? [];
      trackedDefinitions.push({
        definitionKey: createDefinitionEdgeLookupKey(definition),
        name: definition.name,
        path: definition.path,
        line: definition.line,
        ownerRoot,
      });
      trackedDefinitionsByPackageKey.set(samePackageKey, trackedDefinitions);
    }
  }

  if (trackedDefinitionsByImportPath.size === 0) {
    return {
      importOnlyReferenceNamesByPath: EMPTY_NAMES_BY_PATH,
      rawImportReferenceNamesByPath: EMPTY_NAMES_BY_PATH,
      compatibleDefinitionKeys: EMPTY_DEFINITION_KEYS,
      compatibleDefinitionKeysByPath: EMPTY_NAMES_BY_PATH,
    };
  }

  const relevantFiles = params.files
    .filter((file) => inferProjectFamily(file.extension) === "go")
    .filter((file) =>
      params.normalizedPath ? isFileWithinPathFilter(file.path, params.normalizedPath) : true,
    )
    .filter((file) =>
      isFileWithinEligibleProjectRoot(
        file.path,
        params.projectRoots,
        params.eligibleProjectRoots,
      ),
    );
  if (relevantFiles.length === 0) {
    return {
      importOnlyReferenceNamesByPath: EMPTY_NAMES_BY_PATH,
      rawImportReferenceNamesByPath: EMPTY_NAMES_BY_PATH,
      compatibleDefinitionKeys: EMPTY_DEFINITION_KEYS,
      compatibleDefinitionKeysByPath: EMPTY_NAMES_BY_PATH,
    };
  }

  const importNamesByPath = new Map<string, Set<string>>();
  const rawImportPathsByPath = new Map<string, Set<string>>();
  const compatibleDefinitionKeys = new Set<string>();
  const compatibleDefinitionKeysByPath = new Map<string, Set<string>>();
  for (const file of relevantFiles) {
    const content = stripLeadingBom(await readFile(file.absolutePath, "utf8"));
    const lines = content.split(/\r?\n/);
    const sanitizerState = createReferenceSanitizerState();
    const sanitizedLines = lines.map((line) =>
      sanitizeReferenceLine(line, "go", sanitizerState),
    );
    const relations = collectGoImportRelations(content);
    const fileOwnerRoot = resolveGoOwnerRoot(file.path, params.projectRoots);
    const filePackageName = goFilePackageNames.get(file.path) ?? null;

    if (relations.length > 0) {
      for (const relation of relations) {
        const compatibleDefinitions =
          trackedDefinitionsByImportPath
            .get(relation.importPath)
            ?.filter((definition) =>
              areCompatibleImportRoots(fileOwnerRoot, definition.ownerRoot),
            ) ?? [];
        if (compatibleDefinitions.length === 0) {
          continue;
        }

        for (const definition of compatibleDefinitions) {
          compatibleDefinitionKeys.add(definition.definitionKey);
          addCompatibleDefinitionKeyByPath({
            compatibleDefinitionKeysByPath,
            path: file.path,
            definitionKey: definition.definitionKey,
          });
        }

        if (relation.isExplicitAlias) {
          const importNames = importNamesByPath.get(file.path) ?? new Set<string>();
          importNames.add(relation.localName);
          importNamesByPath.set(file.path, importNames);
          continue;
        }

        const importPaths = rawImportPathsByPath.get(file.path) ?? new Set<string>();
        importPaths.add(relation.importPath);
        rawImportPathsByPath.set(file.path, importPaths);
      }
    }

    if (!fileOwnerRoot || !filePackageName) {
      continue;
    }

    const samePackageDefinitions =
      trackedDefinitionsByPackageKey.get(
        createGoSamePackageKey(fileOwnerRoot, filePackageName),
      ) ?? [];
    if (samePackageDefinitions.length === 0) {
      continue;
    }

    for (const definition of samePackageDefinitions) {
      const matchedSamePackageReference = sanitizedLines.some(
        (line, index) =>
          !(file.path === definition.path && index + 1 === definition.line) &&
          inferPreciseGoRustTextOccurrences(
            line,
            new Set([definition.name]),
            "go",
          ).length > 0,
      );
      if (!matchedSamePackageReference) {
        continue;
      }

      compatibleDefinitionKeys.add(definition.definitionKey);
      addCompatibleDefinitionKeyByPath({
        compatibleDefinitionKeysByPath,
        path: file.path,
        definitionKey: definition.definitionKey,
      });
    }
  }

  return {
    importOnlyReferenceNamesByPath: freezeReferenceNamesByPath(importNamesByPath),
    rawImportReferenceNamesByPath: freezeReferenceNamesByPath(rawImportPathsByPath),
    compatibleDefinitionKeys: Object.freeze(new Set(compatibleDefinitionKeys)),
    compatibleDefinitionKeysByPath:
      freezeReferenceNamesByPath(compatibleDefinitionKeysByPath),
  };
}

function narrowImportMatchedDefinitions(params: {
  matchedDefinitions: readonly RepositorySymbolDefinitionEntry[];
  requestedFamily: RepositoryProjectFamily | null;
  requestedUsageKind: RepositorySymbolReferenceUsageKind | null;
  targetFamily: RepositoryProjectFamily;
  allowedUsageKinds: readonly RepositorySymbolReferenceUsageKind[];
  compatibleDefinitionKeys: ReadonlySet<string>;
}): readonly RepositorySymbolDefinitionEntry[] {
  if (
    params.requestedFamily !== params.targetFamily ||
    params.requestedUsageKind === null ||
    !params.allowedUsageKinds.includes(params.requestedUsageKind) ||
    params.compatibleDefinitionKeys.size === 0
  ) {
    return params.matchedDefinitions;
  }

  const narrowedDefinitions = params.matchedDefinitions.filter((definition) =>
    params.compatibleDefinitionKeys.has(createDefinitionEdgeLookupKey(definition)),
  );
  return narrowedDefinitions.length > 0
    ? Object.freeze(narrowedDefinitions)
    : params.matchedDefinitions;
}

function narrowMatchedDefinitionsByFileCompatibility(params: {
  matchedDefinitions: readonly RepositorySymbolDefinitionEntry[];
  requestedFamily: RepositoryProjectFamily | null;
  requestedUsageKind: RepositorySymbolReferenceUsageKind | null;
  targetFamily: RepositoryProjectFamily;
  allowedUsageKinds: readonly RepositorySymbolReferenceUsageKind[];
  compatibleDefinitionKeysByPath: ReadonlyMap<string, ReadonlySet<string>>;
  matchedFiles: readonly RepositorySymbolReferenceFileMatch[];
}): readonly RepositorySymbolDefinitionEntry[] {
  if (
    params.requestedFamily !== params.targetFamily ||
    params.requestedUsageKind === null ||
    !params.allowedUsageKinds.includes(params.requestedUsageKind) ||
    params.compatibleDefinitionKeysByPath.size === 0 ||
    params.matchedFiles.length === 0
  ) {
    return params.matchedDefinitions;
  }

  const compatibleDefinitionKeys = new Set<string>();
  for (const file of params.matchedFiles) {
    const fileCompatibleDefinitionKeys =
      params.compatibleDefinitionKeysByPath.get(file.path);
    if (!fileCompatibleDefinitionKeys) {
      continue;
    }

    for (const definitionKey of fileCompatibleDefinitionKeys) {
      compatibleDefinitionKeys.add(definitionKey);
    }
  }

  if (compatibleDefinitionKeys.size === 0) {
    return params.matchedDefinitions;
  }

  const narrowedDefinitions = params.matchedDefinitions.filter((definition) =>
    compatibleDefinitionKeys.has(createDefinitionEdgeLookupKey(definition)),
  );
  return narrowedDefinitions.length > 0
    ? Object.freeze(narrowedDefinitions)
    : params.matchedDefinitions;
}

function filterMatchedFilesByCompatibilityMap(params: {
  matchedFiles: readonly RepositorySymbolReferenceFileMatch[];
  requestedFamily: RepositoryProjectFamily | null;
  requestedUsageKind: RepositorySymbolReferenceUsageKind | null;
  targetFamily: RepositoryProjectFamily;
  allowedUsageKinds: readonly RepositorySymbolReferenceUsageKind[];
  compatibleDefinitionKeysByPath: ReadonlyMap<string, ReadonlySet<string>>;
}): readonly RepositorySymbolReferenceFileMatch[] {
  if (
    params.requestedFamily !== params.targetFamily ||
    params.requestedUsageKind === null ||
    !params.allowedUsageKinds.includes(params.requestedUsageKind) ||
    params.compatibleDefinitionKeysByPath.size === 0 ||
    params.matchedFiles.length === 0
  ) {
    return params.matchedFiles;
  }

  const filteredFiles = params.matchedFiles.filter((file) =>
    params.compatibleDefinitionKeysByPath.has(file.path),
  );
  return Object.freeze(filteredFiles);
}

function narrowMatchedDefinitionsByMatchedFileOwnerRoots(params: {
  matchedDefinitions: readonly RepositorySymbolDefinitionEntry[];
  requestedFamily: RepositoryProjectFamily | null;
  requestedUsageKind: RepositorySymbolReferenceUsageKind | null;
  targetFamily: RepositoryProjectFamily;
  allowedUsageKinds: readonly RepositorySymbolReferenceUsageKind[];
  matchedFiles: readonly RepositorySymbolReferenceFileMatch[];
  resolveOwnerRoot: (path: string) => string | null;
}): readonly RepositorySymbolDefinitionEntry[] {
  if (
    params.requestedFamily !== params.targetFamily ||
    params.requestedUsageKind === null ||
    !params.allowedUsageKinds.includes(params.requestedUsageKind) ||
    params.matchedFiles.length === 0
  ) {
    return params.matchedDefinitions;
  }

  const matchedOwnerRoots = new Set(
    params.matchedFiles
      .map((file) => params.resolveOwnerRoot(file.path))
      .filter((root): root is string => root !== null),
  );
  if (matchedOwnerRoots.size === 0) {
    return params.matchedDefinitions;
  }

  const narrowedDefinitions = params.matchedDefinitions.filter((definition) => {
    const ownerRoot =
      definition.root ?? params.resolveOwnerRoot(definition.path);
    return ownerRoot !== null && matchedOwnerRoots.has(ownerRoot);
  });

  return narrowedDefinitions.length > 0
    ? Object.freeze(narrowedDefinitions)
    : params.matchedDefinitions;
}

function filterLightweightMatchedFilesByDefinitionOwnerRoots(params: {
  matchedFiles: readonly RepositorySymbolReferenceFileMatch[];
  definitions: readonly RepositorySymbolDefinitionEntry[];
  requestedFamily: RepositoryProjectFamily | null;
  requestedUsageKind: RepositorySymbolReferenceUsageKind | null;
  projectRoots: readonly string[];
}): readonly RepositorySymbolReferenceFileMatch[] {
  if (
    params.requestedFamily === null ||
    params.requestedFamily === "js-ts" ||
    params.requestedUsageKind === null ||
    params.matchedFiles.length === 0 ||
    params.definitions.length === 0
  ) {
    return params.matchedFiles;
  }

  const definitionOwnerRoots = new Set(
    params.definitions
      .filter((definition) => definition.family === params.requestedFamily)
      .map((definition) =>
        definition.root ??
        resolveRepositoryOwnerRootFromRoots(
          definition.path,
          params.projectRoots,
          { fallbackToSyntheticRoot: true },
        ),
      )
      .filter((root): root is string => root !== null),
  );
  if (definitionOwnerRoots.size === 0) {
    return params.matchedFiles;
  }

  return Object.freeze(
    params.matchedFiles.filter((file) => {
      const ownerRoot = resolveRepositoryOwnerRootFromRoots(
        file.path,
        params.projectRoots,
        { fallbackToSyntheticRoot: true },
      );
      return ownerRoot !== null && definitionOwnerRoots.has(ownerRoot);
    }),
  );
}

function prioritizeVisibleMatchedDefinitions(params: {
  matchedDefinitions: readonly RepositorySymbolDefinitionEntry[];
  matchedFiles: readonly RepositorySymbolReferenceFileMatch[];
  compatibleDefinitionKeysByPath: ReadonlyMap<string, ReadonlySet<string>>;
}): readonly RepositorySymbolDefinitionEntry[] {
  if (
    params.matchedDefinitions.length <= MAX_VISIBLE_DEFINITIONS ||
    params.matchedFiles.length === 0 ||
    params.compatibleDefinitionKeysByPath.size === 0
  ) {
    return params.matchedDefinitions;
  }

  const prioritizedDefinitionKeys = new Set<string>();
  for (const file of params.matchedFiles) {
    const compatibleDefinitionKeys =
      params.compatibleDefinitionKeysByPath.get(file.path);
    if (!compatibleDefinitionKeys) {
      continue;
    }

    for (const definitionKey of compatibleDefinitionKeys) {
      prioritizedDefinitionKeys.add(definitionKey);
    }
  }

  if (prioritizedDefinitionKeys.size === 0) {
    return params.matchedDefinitions;
  }

  const prioritizedDefinitions: RepositorySymbolDefinitionEntry[] = [];
  const remainingDefinitions: RepositorySymbolDefinitionEntry[] = [];
  for (const definition of params.matchedDefinitions) {
    if (prioritizedDefinitionKeys.has(createDefinitionEdgeLookupKey(definition))) {
      prioritizedDefinitions.push(definition);
      continue;
    }

    remainingDefinitions.push(definition);
  }

  return prioritizedDefinitions.length > 0
    ? Object.freeze([...prioritizedDefinitions, ...remainingDefinitions])
    : params.matchedDefinitions;
}

export function deriveRepositorySymbolAggregationMode(
  matchedDefinitions: readonly RepositorySymbolDefinitionEntry[],
): RepositorySymbolAggregationMode {
  if (matchedDefinitions.length <= 1) {
    return "single-definition";
  }

  const roots = new Set(
    matchedDefinitions
      .map((definition) => definition.root)
      .filter((root): root is string => root !== null),
  );
  return roots.size === 1
    ? "same-root-multi-definition"
    : "multi-definition";
}

export function deriveRepositorySymbolNarrowingFilters(params: {
  matchedDefinitions: readonly RepositorySymbolDefinitionEntry[];
  matchedFiles: readonly RepositorySymbolReferenceFileMatch[];
}): readonly RepositorySymbolNarrowingFilter[] {
  if (params.matchedDefinitions.length <= 1) {
    return Object.freeze([] as RepositorySymbolNarrowingFilter[]);
  }

  const filters: RepositorySymbolNarrowingFilter[] = [
    "definitionPath/definitionLine",
  ];
  const hasNonImportOccurrence = params.matchedFiles.some((file) =>
    file.occurrences.some((occurrence) => occurrence.usageKind !== "import") ||
    (file.occurrences.length === 0 &&
      file.usageKinds.some((usageKind) => usageKind !== "import")),
  );
  if (hasNonImportOccurrence) {
    filters.push("referenceLine/referenceColumn");
  }

  const hasNonJsTsDefinition = params.matchedDefinitions.some(
    (definition) => definition.family !== "js-ts",
  );
  if (hasNonJsTsDefinition) {
    filters.push("resolutionKind/resolutionDetail");
  }

  return Object.freeze(filters);
}

function narrowJsTsSemanticMatchedDefinitionsByReferenceEdges(params: {
  matchedDefinitions: readonly RepositorySymbolDefinitionEntry[];
  requestedFamily: RepositoryProjectFamily | null;
  requestedUsageKind: RepositorySymbolReferenceUsageKind | null;
  referenceEdges: readonly RepositorySymbolReferenceEdgeEntry[];
  normalizedPath: string | null;
  projectRoots: readonly string[];
  eligibleProjectRoots: ReadonlySet<string> | null;
}): readonly RepositorySymbolDefinitionEntry[] {
  if (
    params.requestedFamily !== "js-ts" ||
    params.requestedUsageKind === null ||
    params.matchedDefinitions.length === 0 ||
    params.referenceEdges.length === 0
  ) {
    return params.matchedDefinitions;
  }

  const candidateDefinitionKeys = new Set(
    params.matchedDefinitions.map(createDefinitionEdgeLookupKey),
  );
  const matchedDefinitionKeys = new Set<string>();

  for (const edge of params.referenceEdges) {
    const definitionKey = createDefinitionEdgeLookupKey(edge);
    if (!candidateDefinitionKeys.has(definitionKey)) {
      continue;
    }

    if (
      params.normalizedPath &&
      !isFileWithinPathFilter(edge.referencePath, params.normalizedPath)
    ) {
      continue;
    }

    if (
      !isFileWithinEligibleProjectRoot(
        edge.referencePath,
        params.projectRoots,
        params.eligibleProjectRoots,
      )
    ) {
      continue;
    }

    if (edge.usageKind !== params.requestedUsageKind) {
      continue;
    }

    matchedDefinitionKeys.add(definitionKey);
  }

  if (matchedDefinitionKeys.size === 0) {
    return params.matchedDefinitions;
  }

  const narrowedDefinitions = params.matchedDefinitions.filter((definition) =>
    matchedDefinitionKeys.has(createDefinitionEdgeLookupKey(definition)),
  );
  return narrowedDefinitions.length > 0
    ? Object.freeze(narrowedDefinitions)
    : params.matchedDefinitions;
}

export function resolvePythonPackageModuleRelationFromDefinitionPath(params: {
  path: string;
  fileSet: ReadonlySet<string>;
}): {
  sourcePath: string;
  moduleName: string;
} | null {
  if (!params.path.endsWith(".py")) {
    return null;
  }

  const segments = params.path.split("/");
  if (segments.length === 0) {
    return null;
  }

  if (segments[segments.length - 1] === "__init__.py") {
    if (segments.length < 3) {
      return null;
    }

    const moduleName = segments[segments.length - 2] ?? "";
    const parentSegments = segments.slice(0, -2);
    if (!moduleName || parentSegments.length === 0) {
      return null;
    }

    const sourcePath = resolvePythonPackageSourceKey(
      parentSegments.join("/"),
      params.fileSet,
    );
    if (!sourcePath) {
      return null;
    }

    return {
      sourcePath,
      moduleName,
    };
  }

  if (segments.length < 2) {
    return null;
  }

  const filename = segments[segments.length - 1] ?? "";
  const moduleName = filename.replace(/\.py$/, "");
  const parentSegments = segments.slice(0, -1);
  if (!moduleName || parentSegments.length === 0) {
    return null;
  }

  const sourcePath = resolvePythonPackageSourceKey(
    parentSegments.join("/"),
    params.fileSet,
  );
  if (!sourcePath) {
    return null;
  }

  return {
    sourcePath,
    moduleName,
  };
}

function isPythonPackageInitFile(path: string): boolean {
  return path === "__init__.py" || path.endsWith("/__init__.py");
}

function buildGoPackageImportPath(params: {
  definitionPath: string;
  root: string;
  moduleName: string;
}): string | null {
  const directoryPath = getRepositoryDirectoryPath(params.definitionPath);
  const relativeDirectory =
    params.root === "."
      ? directoryPath
      : directoryPath === params.root
        ? "."
        : directoryPath.startsWith(`${params.root}/`)
          ? directoryPath.slice(params.root.length + 1)
          : null;
  if (relativeDirectory === null) {
    return null;
  }

  return relativeDirectory === "." || relativeDirectory.length === 0
    ? params.moduleName
    : `${params.moduleName}/${relativeDirectory}`;
}

function buildGoFallbackImportPaths(params: {
  definitionPath: string;
}): readonly string[] {
  const directoryPath = getRepositoryDirectoryPath(params.definitionPath);
  if (directoryPath === ".") {
    return Object.freeze([]);
  }

  const normalizedDirectory = normalizeRepositoryRelativePath(directoryPath);
  const segments = normalizedDirectory.split("/").filter(Boolean);
  const nestedImportPath =
    segments.length > 1 ? segments.slice(1).join("/") : "";
  const importPaths = new Set<string>();
  if (normalizedDirectory) {
    importPaths.add(normalizedDirectory);
  }
  for (let index = 1; index < segments.length; index += 1) {
    const suffix = segments.slice(index).join("/");
    if (suffix) {
      importPaths.add(suffix);
    }
  }
  if (nestedImportPath) {
    importPaths.add(nestedImportPath);
  }
  const leafDirectory = segments[segments.length - 1] ?? "";
  if (leafDirectory) {
    importPaths.add(leafDirectory);
  }

  return Object.freeze([...importPaths].sort());
}

function addCompatiblePythonDefinitionKeys(params: {
  compatibleDefinitionKeys: Set<string>;
  candidates: readonly PythonImportDefinitionCandidate[];
  fileOwnerRoot: string | null;
  requiredName?: string;
}): void {
  for (const candidate of params.candidates) {
    if (
      params.requiredName !== undefined &&
      candidate.name !== params.requiredName
    ) {
      continue;
    }

    if (
      !areCompatibleImportRoots(params.fileOwnerRoot, candidate.ownerRoot)
    ) {
      continue;
    }

    params.compatibleDefinitionKeys.add(candidate.definitionKey);
  }
}

function addCompatiblePythonDefinitionKeysByPath(params: {
  compatibleDefinitionKeysByPath: Map<string, Set<string>>;
  path: string;
  candidates: readonly PythonImportDefinitionCandidate[];
  fileOwnerRoot: string | null;
  requiredName?: string;
}): void {
  const compatibleDefinitionKeys =
    params.compatibleDefinitionKeysByPath.get(params.path) ?? new Set<string>();

  for (const candidate of params.candidates) {
    if (
      params.requiredName !== undefined &&
      candidate.name !== params.requiredName
    ) {
      continue;
    }

    if (!areCompatibleImportRoots(params.fileOwnerRoot, candidate.ownerRoot)) {
      continue;
    }

    compatibleDefinitionKeys.add(candidate.definitionKey);
  }

  if (compatibleDefinitionKeys.size > 0) {
    params.compatibleDefinitionKeysByPath.set(
      params.path,
      compatibleDefinitionKeys,
    );
  }
}

function addCompatibleDefinitionKeyByPath(params: {
  compatibleDefinitionKeysByPath: Map<string, Set<string>>;
  path: string;
  definitionKey: string;
}): void {
  const compatibleDefinitionKeys =
    params.compatibleDefinitionKeysByPath.get(params.path) ?? new Set<string>();
  compatibleDefinitionKeys.add(params.definitionKey);
  params.compatibleDefinitionKeysByPath.set(
    params.path,
    compatibleDefinitionKeys,
  );
}

function addPythonDefinitionLikeLine(params: {
  definitionLikeLinesByPath: Map<string, Set<number>>;
  filePath: string;
  line: number;
}): void {
  if (!isPythonPackageInitFile(params.filePath)) {
    return;
  }

  const lines =
    params.definitionLikeLinesByPath.get(params.filePath) ?? new Set<number>();
  lines.add(params.line);
  params.definitionLikeLinesByPath.set(params.filePath, lines);
}

function addPythonExportDefinitionCandidates(params: {
  trackedExportDefinitionCandidatesByPath: Map<
    string,
    Map<string, PythonImportDefinitionCandidate[]>
  >;
  path: string;
  exportName: string;
  candidates: readonly PythonImportDefinitionCandidate[];
}): void {
  const exportCandidatesByName =
    params.trackedExportDefinitionCandidatesByPath.get(params.path) ?? new Map();
  const existingCandidates =
    exportCandidatesByName.get(params.exportName) ?? [];
  const mergedCandidates = new Map<string, PythonImportDefinitionCandidate>();
  for (const candidate of existingCandidates) {
    mergedCandidates.set(candidate.definitionKey, candidate);
  }
  for (const candidate of params.candidates) {
    mergedCandidates.set(candidate.definitionKey, candidate);
  }
  exportCandidatesByName.set(params.exportName, [...mergedCandidates.values()]);
  params.trackedExportDefinitionCandidatesByPath.set(
    params.path,
    exportCandidatesByName,
  );
}

function addCompatibleRustDefinitionKeys(params: {
  compatibleDefinitionKeys: Set<string>;
  candidates: readonly RustImportDefinitionCandidate[];
  fileOwnerRoot: string | null;
}): void {
  for (const candidate of params.candidates) {
    if (!areCompatibleImportRoots(params.fileOwnerRoot, candidate.ownerRoot)) {
      continue;
    }

    params.compatibleDefinitionKeys.add(candidate.definitionKey);
  }
}

function addCompatibleRustDefinitionKeysByPath(params: {
  compatibleDefinitionKeysByPath: Map<string, Set<string>>;
  path: string;
  candidates: readonly RustImportDefinitionCandidate[];
  fileOwnerRoot: string | null;
}): void {
  const compatibleDefinitionKeys =
    params.compatibleDefinitionKeysByPath.get(params.path) ?? new Set<string>();

  for (const candidate of params.candidates) {
    if (!areCompatibleImportRoots(params.fileOwnerRoot, candidate.ownerRoot)) {
      continue;
    }

    compatibleDefinitionKeys.add(candidate.definitionKey);
  }

  if (compatibleDefinitionKeys.size > 0) {
    params.compatibleDefinitionKeysByPath.set(
      params.path,
      compatibleDefinitionKeys,
    );
  }
}

function addRustExportDefinitionCandidates(params: {
  trackedExportDefinitionCandidatesByModule: Map<
    string,
    Map<string, RustImportDefinitionCandidate[]>
  >;
  moduleKey: string;
  exportName: string;
  candidates: readonly RustImportDefinitionCandidate[];
}): void {
  if (params.candidates.length === 0) {
    return;
  }

  const exportCandidatesByName =
    params.trackedExportDefinitionCandidatesByModule.get(params.moduleKey) ??
    new Map<string, RustImportDefinitionCandidate[]>();
  const existingCandidates =
    exportCandidatesByName.get(params.exportName) ?? [];
  const mergedCandidates = new Map<string, RustImportDefinitionCandidate>();
  for (const candidate of existingCandidates) {
    mergedCandidates.set(candidate.definitionKey, candidate);
  }
  for (const candidate of params.candidates) {
    mergedCandidates.set(candidate.definitionKey, candidate);
  }
  exportCandidatesByName.set(params.exportName, [...mergedCandidates.values()]);
  params.trackedExportDefinitionCandidatesByModule.set(
    params.moduleKey,
    exportCandidatesByName,
  );
}

function resolveGoOwnerRoot(
  filePath: string,
  projectRoots: readonly string[],
): string | null {
  return resolveRepositoryOwnerRootFromRoots(filePath, projectRoots, {
    fallbackToSyntheticRoot: true,
  });
}

function resolvePythonOwnerRoot(
  filePath: string,
  projectRoots: readonly string[],
): string | null {
  return resolveRepositoryOwnerRootFromRoots(filePath, projectRoots, {
    fallbackToSyntheticRoot: true,
  });
}

export function resolveJavaOwnerRoot(
  filePath: string,
  projectRoots: readonly string[],
): string | null {
  return resolveRepositoryOwnerRootFromRoots(filePath, projectRoots, {
    fallbackToSyntheticRoot: true,
  });
}

function resolveRustOwnerRoot(
  filePath: string,
  projectRoots: readonly string[],
): string | null {
  return resolveRepositoryOwnerRootFromRoots(filePath, projectRoots, {
    fallbackToSyntheticRoot: true,
  });
}

function areCompatibleImportRoots(
  fileOwnerRoot: string | null,
  candidateOwnerRoot: string | null,
): boolean {
  return (
    fileOwnerRoot === null ||
    candidateOwnerRoot === null ||
    fileOwnerRoot === candidateOwnerRoot
  );
}

async function buildJsTsAliasReferenceNamesByPath(params: {
  workspaceRoot: string;
  files: readonly FileEntry[];
  matchedDefinitions: readonly RepositorySymbolDefinitionEntry[];
  requestedName: string;
  normalizedPath: string | null;
  projectRoots: readonly string[];
  eligibleProjectRoots: ReadonlySet<string> | null;
}): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
  if (params.matchedDefinitions.length === 0) {
    return EMPTY_NAMES_BY_PATH;
  }

  const candidateDefinitionPaths = new Set(
    params.matchedDefinitions.map((definition) => definition.path),
  );
  const candidateDefinitionNames = new Set(
    params.matchedDefinitions.map((definition) => definition.name),
  );
  candidateDefinitionNames.add(params.requestedName);
  const fileSet = new Set(params.files.map((file) => file.path));
  const relevantFiles = params.files
    .filter((file) => inferProjectFamily(file.extension) === "js-ts")
    .filter((file) =>
      params.normalizedPath ? isFileWithinPathFilter(file.path, params.normalizedPath) : true,
    )
    .filter((file) =>
      isFileWithinEligibleProjectRoot(
        file.path,
        params.projectRoots,
        params.eligibleProjectRoots,
      ),
    );
  const aliasRelationFiles = await Promise.all(
    relevantFiles.map(async (file) => {
      const content = await readFile(file.absolutePath, "utf8");
      const sourceFile = ts.createSourceFile(
        file.path,
        content,
        ts.ScriptTarget.ES2022,
        true,
        getJsTsTextFallbackScriptKind(file.extension),
      );
      return Object.freeze({
        path: file.path,
        relations: collectJsTsAliasRelations({
          sourceFile,
          filePath: file.path,
          workspaceRoot: params.workspaceRoot,
          fileSet,
        }),
      });
    }),
  );

  const trackedLocalNamesByPath = new Map<string, Set<string>>();
  const trackedExportNamesByPath = new Map<string, Set<string>>();

  for (const definitionPath of candidateDefinitionPaths) {
    const localNames = trackedLocalNamesByPath.get(definitionPath) ?? new Set<string>();
    const exportNames =
      trackedExportNamesByPath.get(definitionPath) ?? new Set<string>();
    for (const name of candidateDefinitionNames) {
      localNames.add(name);
      exportNames.add(name);
    }
    trackedLocalNamesByPath.set(definitionPath, localNames);
    trackedExportNamesByPath.set(definitionPath, exportNames);
  }

  let changed = true;
  while (changed) {
    changed = false;

    for (const file of aliasRelationFiles) {
      const localNames =
        trackedLocalNamesByPath.get(file.path) ?? new Set<string>();
      const exportNames =
        trackedExportNamesByPath.get(file.path) ?? new Set<string>();

      trackedLocalNamesByPath.set(file.path, localNames);
      trackedExportNamesByPath.set(file.path, exportNames);

      for (const relation of file.relations) {
        if (relation.type === "import") {
          if (
            !hasTrackedJsTsExportName(
              trackedExportNamesByPath,
              relation.sourcePath,
              relation.importedName,
            )
          ) {
            continue;
          }

          if (!localNames.has(relation.localName)) {
            localNames.add(relation.localName);
            changed = true;
          }
          continue;
        }

        if (relation.type === "namespace-import") {
          if (
            !hasAnyTrackedJsTsExportNames(
              trackedExportNamesByPath,
              relation.sourcePath,
            )
          ) {
            continue;
          }

          if (!localNames.has(relation.localName)) {
            localNames.add(relation.localName);
            changed = true;
          }
          continue;
        }

        if (relation.type === "re-export") {
          if (
            !hasTrackedJsTsExportName(
              trackedExportNamesByPath,
              relation.sourcePath,
              relation.importedName,
            )
          ) {
            continue;
          }

          if (!localNames.has(relation.exportedName)) {
            localNames.add(relation.exportedName);
            changed = true;
          }
          if (!exportNames.has(relation.exportedName)) {
            exportNames.add(relation.exportedName);
            changed = true;
          }
          continue;
        }

        if (relation.type === "namespace-re-export") {
          if (
            !hasAnyTrackedJsTsExportNames(
              trackedExportNamesByPath,
              relation.sourcePath,
            )
          ) {
            continue;
          }

          if (!localNames.has(relation.exportedName)) {
            localNames.add(relation.exportedName);
            changed = true;
          }
          if (!exportNames.has(relation.exportedName)) {
            exportNames.add(relation.exportedName);
            changed = true;
          }
          continue;
        }

        if (
          !localNames.has(relation.localName) &&
          !exportNames.has(relation.localName)
        ) {
          continue;
        }

        if (relation.type === "commonjs-export-alias") {
          if (!exportNames.has(relation.exportedName)) {
            exportNames.add(relation.exportedName);
            changed = true;
          }
          continue;
        }

        if (!localNames.has(relation.exportedName)) {
          localNames.add(relation.exportedName);
          changed = true;
        }
        if (!exportNames.has(relation.exportedName)) {
          exportNames.add(relation.exportedName);
          changed = true;
        }
      }
    }
  }

  const aliasNamesByPath = new Map<string, ReadonlySet<string>>();
  for (const [path, aliasNames] of trackedLocalNamesByPath.entries()) {
    if (aliasNames.size === 0) {
      continue;
    }

    aliasNamesByPath.set(path, Object.freeze(aliasNames));
  }

  return aliasNamesByPath.size > 0 ? aliasNamesByPath : EMPTY_NAMES_BY_PATH;
}

export async function buildRustAliasReferenceNamesByPath(params: {
  files: readonly FileEntry[];
  matchedDefinitions: readonly RepositorySymbolDefinitionEntry[];
  normalizedPath: string | null;
  projectRoots: readonly string[];
  eligibleProjectRoots: ReadonlySet<string> | null;
}): Promise<{
  referenceNamesByPath: ReadonlyMap<string, ReadonlySet<string>>;
  importOnlyReferenceNamesByPath: ReadonlyMap<string, ReadonlySet<string>>;
  rawImportReferenceNamesByPath: ReadonlyMap<string, ReadonlySet<string>>;
  compatibleDefinitionKeys: ReadonlySet<string>;
  compatibleDefinitionKeysByPath: ReadonlyMap<string, ReadonlySet<string>>;
}> {
  const trackedDefinitionCandidatesByModule = new Map<
    string,
    RustImportDefinitionCandidate[]
  >();
  const trackedModuleSegmentsByKey = new Map<string, readonly string[]>();
  const candidateDefinitions = dedupeRustAliasCandidateDefinitions(
    params.matchedDefinitions
      .filter((definition) => definition.family === "rust")
      .map((definition) => {
        const moduleSegments = getRustModuleSegmentsForFilePath(definition.path);
        if (!moduleSegments) {
          return null;
        }

        const moduleKey = createRustModuleSegmentsKey(moduleSegments);
        trackedModuleSegmentsByKey.set(moduleKey, moduleSegments);
        const candidates =
          trackedDefinitionCandidatesByModule.get(moduleKey) ?? [];
        const candidate = {
          definitionKey: createDefinitionEdgeLookupKey(definition),
          ownerRoot: resolveRustOwnerRoot(definition.path, params.projectRoots),
        };
        candidates.push(candidate);
        trackedDefinitionCandidatesByModule.set(moduleKey, candidates);

        return {
          name: definition.name,
          moduleSegments,
          candidate,
        };
      })
      .filter(
        (definition): definition is RustAliasCandidateDefinition =>
          definition !== null,
      ),
  );
  if (candidateDefinitions.length === 0) {
    return {
      referenceNamesByPath: EMPTY_NAMES_BY_PATH,
      importOnlyReferenceNamesByPath: EMPTY_NAMES_BY_PATH,
      rawImportReferenceNamesByPath: EMPTY_NAMES_BY_PATH,
      compatibleDefinitionKeys: EMPTY_DEFINITION_KEYS,
      compatibleDefinitionKeysByPath: EMPTY_NAMES_BY_PATH,
    };
  }

  const relevantFiles = params.files
    .filter((file) => inferProjectFamily(file.extension) === "rust")
    .filter((file) =>
      params.normalizedPath ? isFileWithinPathFilter(file.path, params.normalizedPath) : true,
    )
    .filter((file) =>
      isFileWithinEligibleProjectRoot(
        file.path,
        params.projectRoots,
        params.eligibleProjectRoots,
      ),
    );
  if (relevantFiles.length === 0) {
    return {
      referenceNamesByPath: EMPTY_NAMES_BY_PATH,
      importOnlyReferenceNamesByPath: EMPTY_NAMES_BY_PATH,
      rawImportReferenceNamesByPath: EMPTY_NAMES_BY_PATH,
      compatibleDefinitionKeys: EMPTY_DEFINITION_KEYS,
      compatibleDefinitionKeysByPath: EMPTY_NAMES_BY_PATH,
    };
  }

  const rustUseRelationFiles = (
    await Promise.all(
      relevantFiles.map(async (file) => {
        const content = stripLeadingBom(await readFile(file.absolutePath, "utf8"));
        const lines = content.split(/\r?\n/);
        const sanitizerState = createReferenceSanitizerState();
        const sanitizedLines = lines.map((line) =>
          sanitizeReferenceLine(line, "rust", sanitizerState),
        );
        const rustUseStatements = collectRustUseStatements(sanitizedLines);
        const fileModuleSegments = getRustModuleSegmentsForFilePath(file.path);
        if (!fileModuleSegments) {
          return null;
        }

        return Object.freeze({
          path: file.path,
          moduleSegments: fileModuleSegments,
          sanitizedLines: Object.freeze(sanitizedLines),
          relations: Object.freeze(
            rustUseStatements.flatMap((statement) =>
              collectRustUseAliasRelations(statement, file.path),
            ),
          ),
        });
      }),
    )
  ).filter(
    (
      file,
    ): file is {
      path: string;
      moduleSegments: readonly string[];
      sanitizedLines: readonly string[];
      relations: readonly RustUseAliasRelation[];
    } => file !== null,
  );

  const trackedExportNamesByModule = new Map<string, Set<string>>();
  const trackedExportDefinitionCandidatesByModule = new Map<
    string,
    Map<string, RustImportDefinitionCandidate[]>
  >();
  const trackedNamespaceAliasTargetsByModule = new Map<
    string,
    Map<string, string>
  >();
  for (const definition of candidateDefinitions) {
    const moduleKey = createRustModuleSegmentsKey(definition.moduleSegments);
    trackedModuleSegmentsByKey.set(moduleKey, definition.moduleSegments);
    const trackedNames = trackedExportNamesByModule.get(moduleKey) ?? new Set<string>();
    trackedNames.add(definition.name);
    trackedExportNamesByModule.set(moduleKey, trackedNames);
    addRustExportDefinitionCandidates({
      trackedExportDefinitionCandidatesByModule,
      moduleKey,
      exportName: definition.name,
      candidates: [definition.candidate],
    });
  }

  const aliasNamesByPath = new Map<string, Set<string>>();
  const importOnlyReferenceNamesByPath = new Map<string, Set<string>>();
  const rawImportReferenceNamesByPath = new Map<string, Set<string>>();
  const compatibleDefinitionKeys = new Set<string>();
  const compatibleDefinitionKeysByPath = new Map<string, Set<string>>();
  let changed = true;
  while (changed) {
    changed = false;

    for (const file of rustUseRelationFiles) {
      const fileOwnerRoot = resolveRustOwnerRoot(file.path, params.projectRoots);
      const currentModuleKey = createRustModuleSegmentsKey(file.moduleSegments);
      trackedModuleSegmentsByKey.set(currentModuleKey, file.moduleSegments);
      const localNames = aliasNamesByPath.get(file.path) ?? new Set<string>();
      const exportedNames =
        trackedExportNamesByModule.get(currentModuleKey) ?? new Set<string>();
      trackedExportNamesByModule.set(
        currentModuleKey,
        exportedNames,
      );
      const exportedNamespaceAliases =
        trackedNamespaceAliasTargetsByModule.get(currentModuleKey) ??
        new Map<string, string>();
      trackedNamespaceAliasTargetsByModule.set(
        currentModuleKey,
        exportedNamespaceAliases,
      );

      for (const relation of file.relations) {
        if (relation.type === "named") {
          if (
            doesRustUseAliasRelationMatchAnyTrackedExport(
              relation,
              trackedExportNamesByModule,
            )
          ) {
            const sourceModuleKey = createRustModuleSegmentsKey(
              relation.moduleSegments,
            );
            const sourceCandidates =
              trackedExportDefinitionCandidatesByModule
                .get(sourceModuleKey)
                ?.get(relation.importedName) ?? [];
            addCompatibleRustDefinitionKeys({
              compatibleDefinitionKeys,
              candidates: sourceCandidates,
              fileOwnerRoot,
            });
            addCompatibleRustDefinitionKeysByPath({
              compatibleDefinitionKeysByPath,
              path: file.path,
              candidates: sourceCandidates,
              fileOwnerRoot,
            });
            if (!localNames.has(relation.localName)) {
              localNames.add(relation.localName);
              aliasNamesByPath.set(file.path, localNames);
              changed = true;
            }

            if (relation.isPublic && !exportedNames.has(relation.localName)) {
              exportedNames.add(relation.localName);
              addRustExportDefinitionCandidates({
                trackedExportDefinitionCandidatesByModule,
                moduleKey: currentModuleKey,
                exportName: relation.localName,
                candidates: sourceCandidates,
              });
              changed = true;
            }
            continue;
          }

          const namespaceAliasTargetKey = resolveRustNamespaceAliasTargetKey(
            relation,
            trackedNamespaceAliasTargetsByModule,
          );
          const namespaceImportedNames =
            trackedExportNamesByModule.get(namespaceAliasTargetKey);
          if (!namespaceImportedNames || namespaceImportedNames.size === 0) {
            continue;
          }
          const namespaceCandidateMap =
            trackedExportDefinitionCandidatesByModule.get(namespaceAliasTargetKey);
          const namespaceCandidates = namespaceCandidateMap
            ? [...namespaceCandidateMap.values()].flat()
            : [];

          addCompatibleRustDefinitionKeys({
            compatibleDefinitionKeys,
            candidates: namespaceCandidates,
            fileOwnerRoot,
          });
          addCompatibleRustDefinitionKeysByPath({
            compatibleDefinitionKeysByPath,
            path: file.path,
            candidates: namespaceCandidates,
            fileOwnerRoot,
          });

          const importOnlyNames =
            importOnlyReferenceNamesByPath.get(file.path) ?? new Set<string>();
          if (!importOnlyNames.has(relation.localName)) {
            importOnlyNames.add(relation.localName);
            importOnlyReferenceNamesByPath.set(file.path, importOnlyNames);
            changed = true;
          }

          const rawImportNames =
            rawImportReferenceNamesByPath.get(file.path) ?? new Set<string>();
          if (!rawImportNames.has(relation.statement)) {
            rawImportNames.add(relation.statement);
            rawImportReferenceNamesByPath.set(file.path, rawImportNames);
            changed = true;
          }

          if (
            relation.isPublic &&
            exportedNamespaceAliases.get(relation.localName) !== namespaceAliasTargetKey
          ) {
            exportedNamespaceAliases.set(
              relation.localName,
              namespaceAliasTargetKey,
            );
            changed = true;
          }
          continue;
        }

        const sourceModuleKey = createRustModuleSegmentsKey(relation.moduleSegments);
        const importedNames =
          trackedExportNamesByModule.get(sourceModuleKey);
        if (!importedNames || importedNames.size === 0) {
          continue;
        }
        const sourceCandidateMap =
          trackedExportDefinitionCandidatesByModule.get(sourceModuleKey);
        const sourceCandidates = sourceCandidateMap
          ? [...sourceCandidateMap.values()].flat()
          : [];

        addCompatibleRustDefinitionKeys({
          compatibleDefinitionKeys,
          candidates: sourceCandidates,
          fileOwnerRoot,
        });
        addCompatibleRustDefinitionKeysByPath({
          compatibleDefinitionKeysByPath,
          path: file.path,
          candidates: sourceCandidates,
          fileOwnerRoot,
        });

        let wildcardMatched = false;
        for (const importedName of importedNames) {
          wildcardMatched = true;

          if (!localNames.has(importedName)) {
            localNames.add(importedName);
            aliasNamesByPath.set(file.path, localNames);
            changed = true;
          }

          if (relation.isPublic && !exportedNames.has(importedName)) {
            exportedNames.add(importedName);
            addRustExportDefinitionCandidates({
              trackedExportDefinitionCandidatesByModule,
              moduleKey: currentModuleKey,
              exportName: importedName,
              candidates: sourceCandidateMap?.get(importedName) ?? [],
            });
            changed = true;
          }
        }

        if (!wildcardMatched) {
          continue;
        }

        const rawImportNames =
          rawImportReferenceNamesByPath.get(file.path) ?? new Set<string>();
        if (!rawImportNames.has(relation.statement)) {
          rawImportNames.add(relation.statement);
          rawImportReferenceNamesByPath.set(file.path, rawImportNames);
          changed = true;
        }
      }
    }
  }

  for (const file of rustUseRelationFiles) {
    const fileOwnerRoot = resolveRustOwnerRoot(file.path, params.projectRoots);
    const localNames = aliasNamesByPath.get(file.path) ?? new Set<string>();

    for (const relation of file.relations) {
      if (relation.type !== "named") {
        continue;
      }

      const namespaceTargetKey = resolveRustNamespaceAliasTargetKey(
        relation,
        trackedNamespaceAliasTargetsByModule,
      );
      const namespaceCandidateMap =
        trackedExportDefinitionCandidatesByModule.get(namespaceTargetKey);
      if (!namespaceCandidateMap || namespaceCandidateMap.size === 0) {
        continue;
      }

      for (const [exportName, candidates] of namespaceCandidateMap.entries()) {
        if (
          candidates.length === 0 ||
          !file.sanitizedLines.some((line) =>
            containsQualifiedRustNamespaceAliasReference({
              line,
              namespaceLocalName: relation.localName,
              exportName,
            }),
          )
        ) {
          continue;
        }

        addCompatibleRustDefinitionKeys({
          compatibleDefinitionKeys,
          candidates,
          fileOwnerRoot,
        });
        addCompatibleRustDefinitionKeysByPath({
          compatibleDefinitionKeysByPath,
          path: file.path,
          candidates,
          fileOwnerRoot,
        });

        if (!localNames.has(exportName)) {
          localNames.add(exportName);
          aliasNamesByPath.set(file.path, localNames);
        }
      }
    }

    for (const [
      moduleKey,
      exportCandidatesByName,
    ] of trackedExportDefinitionCandidatesByModule.entries()) {
      const moduleSegments = trackedModuleSegmentsByKey.get(moduleKey);
      if (!moduleSegments || exportCandidatesByName.size === 0) {
        continue;
      }

      for (const [exportName, candidates] of exportCandidatesByName.entries()) {
        if (
          candidates.length === 0 ||
          !file.sanitizedLines.some((line) =>
            containsQualifiedRustPathReference({
              line,
              currentModuleSegments: file.moduleSegments,
              targetModuleSegments: moduleSegments,
              name: exportName,
            }),
          )
        ) {
          continue;
        }

        addCompatibleRustDefinitionKeys({
          compatibleDefinitionKeys,
          candidates,
          fileOwnerRoot,
        });
        addCompatibleRustDefinitionKeysByPath({
          compatibleDefinitionKeysByPath,
          path: file.path,
          candidates,
          fileOwnerRoot,
        });

        if (!localNames.has(exportName)) {
          localNames.add(exportName);
          aliasNamesByPath.set(file.path, localNames);
        }
      }
    }

    for (const definition of candidateDefinitions) {
      if (
        !file.sanitizedLines.some((line) =>
          containsQualifiedRustPathReference({
            line,
            currentModuleSegments: file.moduleSegments,
            targetModuleSegments: definition.moduleSegments,
            name: definition.name,
          }),
        )
      ) {
        continue;
      }

      addCompatibleRustDefinitionKeys({
        compatibleDefinitionKeys,
        candidates:
          trackedDefinitionCandidatesByModule.get(
            createRustModuleSegmentsKey(definition.moduleSegments),
          ) ?? [],
        fileOwnerRoot,
      });
      addCompatibleRustDefinitionKeysByPath({
        compatibleDefinitionKeysByPath,
        path: file.path,
        candidates:
          trackedDefinitionCandidatesByModule.get(
            createRustModuleSegmentsKey(definition.moduleSegments),
          ) ?? [],
        fileOwnerRoot,
      });
    }
  }

  return {
    referenceNamesByPath: freezeReferenceNamesByPath(aliasNamesByPath),
    importOnlyReferenceNamesByPath:
      freezeReferenceNamesByPath(importOnlyReferenceNamesByPath),
    rawImportReferenceNamesByPath:
      freezeReferenceNamesByPath(rawImportReferenceNamesByPath),
    compatibleDefinitionKeys: Object.freeze(new Set(compatibleDefinitionKeys)),
    compatibleDefinitionKeysByPath:
      freezeReferenceNamesByPath(compatibleDefinitionKeysByPath),
  };
}

type JsTsAliasRelation =
  | {
      type: "import";
      sourcePath: string;
      importedName: string;
      localName: string;
    }
  | {
      type: "namespace-import";
      sourcePath: string;
      localName: string;
    }
  | {
      type: "re-export";
      sourcePath: string;
      importedName: string;
      exportedName: string;
    }
  | {
      type: "namespace-re-export";
      sourcePath: string;
      exportedName: string;
    }
  | {
      type: "local-re-export";
      localName: string;
      exportedName: string;
    }
  | {
      type: "commonjs-export-alias";
      localName: string;
      exportedName: string;
    };

function collectJsTsAliasRelations(params: {
  sourceFile: ts.SourceFile;
  filePath: string;
  workspaceRoot: string;
  fileSet: Set<string>;
}): readonly JsTsAliasRelation[] {
  const relations: JsTsAliasRelation[] = [];

  for (const statement of params.sourceFile.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (!declaration.initializer) {
          continue;
        }

        if (ts.isIdentifier(declaration.name)) {
          const memberImport = resolveRequireMemberImport({
            workspaceRoot: params.workspaceRoot,
            fromPath: params.filePath,
            expression: declaration.initializer,
            fileSet: params.fileSet,
          });
          if (memberImport) {
            relations.push(
              Object.freeze({
                type: "import",
                sourcePath: memberImport.sourcePath,
                importedName: memberImport.importedName,
                localName: declaration.name.text,
              }),
            );
            continue;
          }
        }

        const resolvedPath = resolveRequireCallLocalDependencyPath({
          workspaceRoot: params.workspaceRoot,
          fromPath: params.filePath,
          expression: declaration.initializer,
          fileSet: params.fileSet,
        });
        if (!resolvedPath) {
          continue;
        }

        if (ts.isIdentifier(declaration.name)) {
          relations.push(
            Object.freeze({
              type: "namespace-import",
              sourcePath: resolvedPath,
              localName: declaration.name.text,
            }),
          );
          continue;
        }

        if (!ts.isObjectBindingPattern(declaration.name)) {
          continue;
        }

        for (const element of declaration.name.elements) {
          if (
            element.dotDotDotToken ||
            !ts.isIdentifier(element.name)
          ) {
            continue;
          }

          const importedName = resolveObjectBindingImportedName(element);
          if (!importedName) {
            continue;
          }

          relations.push(
            Object.freeze({
              type: "import",
              sourcePath: resolvedPath,
              importedName,
              localName: element.name.text,
            }),
          );
        }
      }
    }

    if (
      ts.isImportEqualsDeclaration(statement) &&
      ts.isExternalModuleReference(statement.moduleReference) &&
      statement.moduleReference.expression &&
      ts.isStringLiteralLike(statement.moduleReference.expression)
    ) {
      const resolvedPath = resolveLocalDependencyPath({
        workspaceRoot: params.workspaceRoot,
        fromPath: params.filePath,
        specifier: statement.moduleReference.expression.text,
        fileSet: params.fileSet,
      });
      if (!resolvedPath) {
        continue;
      }

      relations.push(
        Object.freeze({
          type: "namespace-import",
          sourcePath: resolvedPath,
          localName: statement.name.text,
        }),
      );
      continue;
    }

    if (
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteralLike(statement.moduleSpecifier)
    ) {
      const resolvedPath = resolveLocalDependencyPath({
        workspaceRoot: params.workspaceRoot,
        fromPath: params.filePath,
        specifier: statement.moduleSpecifier.text,
        fileSet: params.fileSet,
      });
      if (
        !resolvedPath ||
        !statement.importClause
      ) {
        continue;
      }

      if (statement.importClause.name) {
        relations.push(
          Object.freeze({
            type: "import",
            sourcePath: resolvedPath,
            importedName: "default",
            localName: statement.importClause.name.text,
          }),
        );
      }

      if (
        statement.importClause.namedBindings &&
        ts.isNamespaceImport(statement.importClause.namedBindings)
      ) {
        relations.push(
          Object.freeze({
            type: "namespace-import",
            sourcePath: resolvedPath,
            localName: statement.importClause.namedBindings.name.text,
          }),
        );
        continue;
      }

      if (
        statement.importClause.namedBindings &&
        ts.isNamedImports(statement.importClause.namedBindings)
      ) {
        for (const specifier of statement.importClause.namedBindings.elements) {
          relations.push(
            Object.freeze({
              type: "import",
              sourcePath: resolvedPath,
              importedName:
                specifier.propertyName?.text ?? specifier.name.text,
              localName: specifier.name.text,
            }),
          );
        }
      }
      continue;
    }

    if (
      ts.isExportDeclaration(statement) &&
      statement.moduleSpecifier &&
      ts.isStringLiteralLike(statement.moduleSpecifier) &&
      statement.exportClause
    ) {
      const resolvedPath = resolveLocalDependencyPath({
        workspaceRoot: params.workspaceRoot,
        fromPath: params.filePath,
        specifier: statement.moduleSpecifier.text,
        fileSet: params.fileSet,
      });
      if (
        !resolvedPath
      ) {
        continue;
      }

      if (ts.isNamedExports(statement.exportClause)) {
        for (const specifier of statement.exportClause.elements) {
          relations.push(
            Object.freeze({
              type: "re-export",
              sourcePath: resolvedPath,
              importedName:
                specifier.propertyName?.text ?? specifier.name.text,
              exportedName: specifier.name.text,
            }),
          );
        }
        continue;
      }

      if (ts.isNamespaceExport(statement.exportClause)) {
        relations.push(
          Object.freeze({
            type: "namespace-re-export",
            sourcePath: resolvedPath,
            exportedName: statement.exportClause.name.text,
          }),
        );
      }

      continue;
    }

    if (
      ts.isExportDeclaration(statement) &&
      !statement.moduleSpecifier &&
      statement.exportClause &&
      ts.isNamedExports(statement.exportClause)
    ) {
      for (const specifier of statement.exportClause.elements) {
        relations.push(
          Object.freeze({
            type: "local-re-export",
            localName: specifier.propertyName?.text ?? specifier.name.text,
            exportedName: specifier.name.text,
          }),
        );
      }
      continue;
    }

    if (
      ts.isExportAssignment(statement) &&
      !statement.isExportEquals &&
      ts.isIdentifier(statement.expression)
    ) {
      relations.push(
        Object.freeze({
          type: "local-re-export",
          localName: statement.expression.text,
          exportedName: "default",
        }),
      );
      continue;
    }

    relations.push(...collectCommonJsExportAliasRelations(statement));
  }

  return Object.freeze(relations);
}

function resolveRequireCallLocalDependencyPath(params: {
  workspaceRoot: string;
  fromPath: string;
  expression: ts.Expression;
  fileSet: Set<string>;
}): string | null {
  if (!ts.isCallExpression(params.expression)) {
    return null;
  }

  if (
    !ts.isIdentifier(params.expression.expression) ||
    params.expression.expression.text !== "require"
  ) {
    return null;
  }

  const [firstArgument] = params.expression.arguments;
  if (!firstArgument || !ts.isStringLiteralLike(firstArgument)) {
    return null;
  }

  return resolveLocalDependencyPath({
    workspaceRoot: params.workspaceRoot,
    fromPath: params.fromPath,
    specifier: firstArgument.text,
    fileSet: params.fileSet,
  });
}

function resolveRequireMemberImport(params: {
  workspaceRoot: string;
  fromPath: string;
  expression: ts.Expression;
  fileSet: Set<string>;
}): { sourcePath: string; importedName: string } | null {
  if (ts.isPropertyAccessExpression(params.expression)) {
    const sourcePath = resolveRequireCallLocalDependencyPath({
      workspaceRoot: params.workspaceRoot,
      fromPath: params.fromPath,
      expression: params.expression.expression,
      fileSet: params.fileSet,
    });
    if (!sourcePath) {
      return null;
    }

    return {
      sourcePath,
      importedName: params.expression.name.text,
    };
  }

  if (
    ts.isElementAccessExpression(params.expression) &&
    ts.isStringLiteralLike(params.expression.argumentExpression)
  ) {
    const sourcePath = resolveRequireCallLocalDependencyPath({
      workspaceRoot: params.workspaceRoot,
      fromPath: params.fromPath,
      expression: params.expression.expression,
      fileSet: params.fileSet,
    });
    if (!sourcePath) {
      return null;
    }

    return {
      sourcePath,
      importedName: params.expression.argumentExpression.text,
    };
  }

  return null;
}

function resolveObjectBindingImportedName(
  element: ts.BindingElement,
): string | null {
  if (!element.propertyName) {
    return ts.isIdentifier(element.name) ? element.name.text : null;
  }

  if (
    ts.isIdentifier(element.propertyName) ||
    ts.isStringLiteral(element.propertyName)
  ) {
    return element.propertyName.text;
  }

  return null;
}

function collectCommonJsExportAliasRelations(
  statement: ts.Statement,
): readonly JsTsAliasRelation[] {
  if (
    !ts.isExpressionStatement(statement) ||
    !ts.isBinaryExpression(statement.expression) ||
    statement.expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken
  ) {
    return EMPTY_ALIAS_RELATIONS;
  }

  const assignment = statement.expression;
  const namedExport = resolveCommonJsNamedExportTarget(assignment.left);
  const assignmentLocalName = resolveCommonJsExportAliasLocalName(
    assignment.right,
  );
  if (namedExport && assignmentLocalName) {
    return Object.freeze([
      Object.freeze({
        type: "commonjs-export-alias" as const,
        localName: assignmentLocalName,
        exportedName: namedExport,
      }),
    ]);
  }

  if (
    !isCommonJsModuleExportsExpression(assignment.left) ||
    !ts.isObjectLiteralExpression(assignment.right)
  ) {
    return EMPTY_ALIAS_RELATIONS;
  }

  const relations: JsTsAliasRelation[] = [];
  for (const property of assignment.right.properties) {
    const relation = resolveCommonJsObjectLiteralExportAlias(property);
    if (!relation) {
      continue;
    }

    relations.push(relation);
  }

  return relations.length > 0 ? Object.freeze(relations) : EMPTY_ALIAS_RELATIONS;
}

export function collectPythonImportAliasRelations(params: {
  line: string;
  lineNumber: number;
  fromPath: string;
  resolveSourcePath: PythonImportSourcePathResolver;
}): readonly PythonImportAliasRelation[] {
  const match = params.line.match(/^\s*from\s+([^\s]+)\s+import\s+(.+)\s*$/);
  if (!match) {
    return EMPTY_PYTHON_IMPORT_ALIAS_RELATIONS;
  }

  const moduleSpecifier = match[1] ?? "";
  const sourcePath = params.resolveSourcePath({
    moduleSpecifier,
    fromPath: params.fromPath,
  });
  if (!sourcePath) {
    return EMPTY_PYTHON_IMPORT_ALIAS_RELATIONS;
  }

  const importClause = unwrapPythonImportClause(match[2] ?? "");
  const relations: PythonImportAliasRelation[] = [];
  for (const rawSpecifier of importClause.split(",")) {
    const normalizedSpecifier = rawSpecifier.trim();
    if (!normalizedSpecifier) {
      continue;
    }

    if (normalizedSpecifier === "*") {
      relations.push(
        Object.freeze({
          type: "wildcard" as const,
          sourcePath,
          modulePath: moduleSpecifier,
          statement: params.line.trim(),
          line: params.lineNumber,
          column: resolvePythonWildcardImportColumn(params.line),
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
        sourcePath,
        modulePath: moduleSpecifier,
        importedName,
        localName,
        line: params.lineNumber,
        column: resolvePythonImportedSpecifierColumn({
          line: params.line,
          importedName,
          localName,
        }),
      }),
    );
  }

  return relations.length > 0
    ? Object.freeze(relations)
    : EMPTY_PYTHON_IMPORT_ALIAS_RELATIONS;
}

export function collectPythonImportModuleRelations(params: {
  line: string;
  lineNumber: number;
  fromPath: string;
  resolveSourcePath: PythonImportSourcePathResolver;
}): readonly PythonImportModuleRelation[] {
  const match = params.line.match(/^\s*import\s+(.+)\s*$/);
  if (!match) {
    return EMPTY_PYTHON_IMPORT_MODULE_RELATIONS;
  }

  const importClause = match[1] ?? "";
  const relations: PythonImportModuleRelation[] = [];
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
    const sourcePath = params.resolveSourcePath({
      moduleSpecifier,
      fromPath: params.fromPath,
    });
    if (!sourcePath) {
      continue;
    }

    relations.push(
      Object.freeze({
        sourcePath,
        modulePath: moduleSpecifier,
        importReferenceName: aliasMatch[2] ?? moduleSpecifier,
        memberReferencePrefix: aliasMatch[2] ?? moduleSpecifier,
        line: params.lineNumber,
        column: resolvePythonModuleImportColumn({
          line: params.line,
          moduleSpecifier,
          localName: aliasMatch[2] ?? null,
        }),
      }),
    );
  }

  return relations.length > 0
    ? Object.freeze(relations)
    : EMPTY_PYTHON_IMPORT_MODULE_RELATIONS;
}

export function collectPythonFromImportModuleRelations(params: {
  line: string;
  lineNumber: number;
  fromPath: string;
  resolveSourcePath: PythonImportSourcePathResolver;
}): readonly PythonImportModuleRelation[] {
  const match = params.line.match(/^\s*from\s+([^\s]+)\s+import\s+(.+)\s*$/);
  if (!match) {
    return EMPTY_PYTHON_IMPORT_MODULE_RELATIONS;
  }

  const baseModuleSpecifier = match[1] ?? "";
  const importClause = unwrapPythonImportClause(match[2] ?? "");
  const relations: PythonImportModuleRelation[] = [];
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
    const localName = aliasMatch[2] ?? importedName;
    const moduleSpecifier = buildPythonFromImportModuleSpecifier(
      baseModuleSpecifier,
      importedName,
    );
    if (!moduleSpecifier) {
      continue;
    }

    const sourcePath = params.resolveSourcePath({
      moduleSpecifier,
      fromPath: params.fromPath,
    });
    if (!sourcePath) {
      continue;
    }

    relations.push(
      Object.freeze({
        sourcePath,
        modulePath: moduleSpecifier,
        importReferenceName: localName,
        memberReferencePrefix: localName,
        line: params.lineNumber,
        column: resolvePythonImportedSpecifierColumn({
          line: params.line,
          importedName,
          localName,
        }),
      }),
    );
  }

  return relations.length > 0
    ? Object.freeze(relations)
    : EMPTY_PYTHON_IMPORT_MODULE_RELATIONS;
}

function buildPythonFromImportModuleSpecifier(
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

function resolvePythonWildcardImportColumn(line: string): number {
  const index = line.indexOf("*");
  return index >= 0 ? index + 1 : 1;
}

function resolvePythonImportedSpecifierColumn(params: {
  line: string;
  importedName: string;
  localName: string;
}): number {
  if (params.localName !== params.importedName) {
    const aliasPattern = new RegExp(`\\bas\\s+${escapeRegExp(params.localName)}\\b`);
    const aliasMatch = aliasPattern.exec(params.line);
    if (aliasMatch?.index !== undefined) {
      return aliasMatch.index + 4;
    }
  }

  const importedPattern = new RegExp(`\\b${escapeRegExp(params.importedName)}\\b`);
  const importedMatch = importedPattern.exec(params.line);
  return importedMatch?.index !== undefined ? importedMatch.index + 1 : 1;
}

function resolvePythonModuleImportColumn(params: {
  line: string;
  moduleSpecifier: string;
  localName: string | null;
}): number {
  if (params.localName) {
    const aliasPattern = new RegExp(`\\bas\\s+${escapeRegExp(params.localName)}\\b`);
    const aliasMatch = aliasPattern.exec(params.line);
    if (aliasMatch?.index !== undefined) {
      return aliasMatch.index + 4;
    }
  }

  const moduleIndex = params.line.indexOf(params.moduleSpecifier);
  return moduleIndex >= 0 ? moduleIndex + 1 : 1;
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

  return relations.length > 0
    ? Object.freeze(relations)
    : EMPTY_GO_IMPORT_RELATIONS;
}

async function collectGoPackageNames(
  files: readonly FileEntry[],
): Promise<ReadonlyMap<string, string>> {
  const goFiles = files.filter((file) => inferProjectFamily(file.extension) === "go");
  if (goFiles.length === 0) {
    return new Map();
  }

  const packageEntries = await Promise.all(
    goFiles.map(async (file) => {
      const content = stripLeadingBom(await readFile(file.absolutePath, "utf8"));
      const sanitizerState = createReferenceSanitizerState();
      const sanitizedLines = content.split(/\r?\n/).map((line) =>
        sanitizeReferenceLine(line, "go", sanitizerState),
      );
      const packageName = collectGoPackageName(sanitizedLines);
      return packageName ? ([file.path, packageName] as const) : null;
    }),
  );

  const resolvedEntries = packageEntries.filter(
    (entry): entry is readonly [string, string] => entry !== null,
  );
  return resolvedEntries.length > 0
    ? new Map(resolvedEntries)
    : new Map();
}

export function collectGoPackageName(lines: readonly string[]): string | null {
  for (const line of lines) {
    const match = line.trim().match(/^package\s+([A-Za-z_][\w]*)\b/);
    if (match?.[1]) {
      return match[1];
    }
  }

  return null;
}

function createGoSamePackageKey(root: string, packageName: string): string {
  return `${root}\0${packageName}`;
}

export function collectJavaPackageName(lines: readonly string[]): string | null {
  for (const line of lines) {
    const match = line.trim().match(
      /^package\s+([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)\s*;/,
    );
    if (match?.[1]) {
      return match[1];
    }
  }

  return null;
}

export function collectJavaImportWildcardRelations(
  lines: readonly string[],
): readonly JavaImportWildcardRelation[] {
  const relations: JavaImportWildcardRelation[] = [];

  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    const staticWildcardMatch = trimmed.match(
      /^import\s+static\s+([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)\.\*\s*;/,
    );
    if (staticWildcardMatch?.[1]) {
      const qualifiedType = parseJavaQualifiedTypeName(staticWildcardMatch[1]);
      if (!qualifiedType) {
        continue;
      }

      relations.push(
        Object.freeze({
          packageName: qualifiedType.packageName,
          statement: trimmed,
          importedName: null,
          ownerTypeName: qualifiedType.typeName,
          isStatic: true,
          line: index + 1,
          column: 1,
        }),
      );
      continue;
    }

    const staticDirectMatch = trimmed.match(
      /^import\s+static\s+([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)\.([A-Za-z_][\w]*)\s*;/,
    );
    if (staticDirectMatch?.[1] && staticDirectMatch[2]) {
      const qualifiedType = parseJavaQualifiedTypeName(staticDirectMatch[1]);
      if (!qualifiedType) {
        continue;
      }

      relations.push(
        Object.freeze({
          packageName: qualifiedType.packageName,
          statement: trimmed,
          importedName: staticDirectMatch[2],
          ownerTypeName: qualifiedType.typeName,
          isStatic: true,
          line: index + 1,
          column: line.lastIndexOf(staticDirectMatch[2]) + 1,
        }),
      );
      continue;
    }

    const wildcardMatch = trimmed.match(
      /^import\s+([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)\.\*\s*;/,
    );
    if (wildcardMatch?.[1]) {
      relations.push(
        Object.freeze({
          packageName: wildcardMatch[1],
          statement: trimmed,
          importedName: null,
          ownerTypeName: null,
          isStatic: false,
          line: index + 1,
          column: 1,
        }),
      );
      continue;
    }

    const directMatch = trimmed.match(
      /^import\s+([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)\.([A-Za-z_][\w]*)\s*;/,
    );
    if (!directMatch?.[1] || !directMatch[2]) {
      continue;
    }

    relations.push(
      Object.freeze({
        packageName: directMatch[1],
        statement: trimmed,
        importedName: directMatch[2],
        ownerTypeName: null,
        isStatic: false,
        line: index + 1,
        column: line.lastIndexOf(directMatch[2]) + 1,
      }),
    );
  }

  return relations.length > 0
    ? Object.freeze(relations)
    : EMPTY_JAVA_IMPORT_WILDCARD_RELATIONS;
}

function parseJavaQualifiedTypeName(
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

function parseGoImportRelation(line: string): GoImportRelation | null {
  const match = line.match(
    /^(?:([A-Za-z_][\w]*|[._])\s+)?\"([^\"]+)\"/,
  );
  if (!match) {
    return null;
  }

  const importPath = match[2] ?? "";
  const rawAlias = match[1] ?? null;
  const isDotImport = rawAlias === ".";
  const isBlankImport = rawAlias === "_";
  const localName =
    rawAlias === null
      ? deriveGoImportLocalName(importPath)
      : isDotImport || isBlankImport
        ? rawAlias
        : rawAlias;
  if (!localName) {
    return null;
  }

  return Object.freeze({
    localName,
    importPath,
    isExplicitAlias: rawAlias !== null && !isDotImport && !isBlankImport,
    isDotImport,
    isBlankImport,
  });
}

function deriveGoImportLocalName(importPath: string): string | null {
  const normalizedPath = importPath.trim().replace(/\/+$/, "");
  if (!normalizedPath) {
    return null;
  }

  const localName = normalizedPath.split("/").pop() ?? "";
  return /^[A-Za-z_][\w]*$/.test(localName) ? localName : null;
}

function getJavaSourceTypeName(path: string): string | null {
  const normalizedPath = normalizeRepositoryRelativePath(path);
  const fileName = normalizedPath.split("/").pop() ?? "";
  const match = fileName.match(/^([A-Za-z_][\w]*)\.java$/);
  return match?.[1] ?? null;
}

function createJavaQualifiedTypeKey(packageName: string, typeName: string): string {
  return `${packageName}.${typeName}`;
}

export function createPythonImportSourcePathResolver(params: {
  workspaceRoot: string;
  fileSet: ReadonlySet<string>;
  projects: readonly RepositoryProjectSignal[];
  projectRoots: readonly string[];
}): PythonImportSourcePathResolver {
  const pythonSourceBasesByRoot = new Map<string, readonly string[]>();

  for (const root of params.projectRoots) {
    const sourceBases = new Set<string>();
    const matchingProfiles = params.projects
      .filter(isRepositoryProjectProfile)
      .filter(
        (project) => project.root === root && project.family === "python",
      );

    for (const profile of matchingProfiles) {
      for (const sourceDirectory of profile.directoryRoles.sourceDirectories) {
        sourceBases.add(joinRepositoryRelativePath(root, sourceDirectory));
      }
    }

    sourceBases.add(root);
    pythonSourceBasesByRoot.set(
      root,
      Object.freeze(
        [...sourceBases].sort(compareRepositoryProjectRootSpecificity),
      ),
    );
  }

  return ({ moduleSpecifier, fromPath }) => {
    if (moduleSpecifier.startsWith(".")) {
      const resolvedRelativePath = resolveLocalDependencyPath({
        workspaceRoot: params.workspaceRoot,
        fromPath,
        specifier: moduleSpecifier,
        fileSet: new Set(params.fileSet),
      });
      if (resolvedRelativePath) {
        return resolvedRelativePath;
      }

      return resolvePythonRelativeImportSourcePath({
        moduleSpecifier,
        fromPath,
        fileSet: params.fileSet,
      });
    }

    const candidateRoots = params.projectRoots.filter((root) =>
      isPathWithinRepositoryProjectRoot(fromPath, root),
    );
    for (const root of candidateRoots) {
      const sourceBases = prioritizePythonSourceBasesForFile(
        pythonSourceBasesByRoot.get(root) ?? Object.freeze([root]),
        fromPath,
      );
      for (const sourceBase of sourceBases) {
        const resolved = resolvePythonAbsoluteImportSourcePath({
          moduleSpecifier,
          sourceBase,
          fileSet: params.fileSet,
        });
        if (resolved) {
          return resolved;
        }
      }
    }

    const inferredSourceBases = prioritizePythonSourceBasesForFile(
      inferPythonAbsoluteImportSourceBases({
        moduleSpecifier,
        fileSet: params.fileSet,
      }),
      fromPath,
    );
    for (const sourceBase of inferredSourceBases) {
      const resolved = resolvePythonAbsoluteImportSourcePath({
        moduleSpecifier,
        sourceBase,
        fileSet: params.fileSet,
      });
      if (resolved) {
        return resolved;
      }
    }

    return null;
  };
}

function prioritizePythonSourceBasesForFile(
  sourceBases: readonly string[],
  filePath: string,
): readonly string[] {
  return Object.freeze(
    [...sourceBases].sort((left, right) => {
      const leftContains = isFileWithinNamedBasePath(filePath, left);
      const rightContains = isFileWithinNamedBasePath(filePath, right);
      if (leftContains !== rightContains) {
        return leftContains ? -1 : 1;
      }

      return compareRepositoryProjectRootSpecificity(left, right);
    }),
  );
}

function inferPythonAbsoluteImportSourceBases(params: {
  moduleSpecifier: string;
  fileSet: ReadonlySet<string>;
}): readonly string[] {
  const normalizedModulePath = params.moduleSpecifier.trim().replace(/\./g, "/");
  if (!normalizedModulePath) {
    return Object.freeze([]);
  }

  const moduleFilePath = `${normalizedModulePath}.py`;
  const moduleInitPath = `${normalizedModulePath}/__init__.py`;
  const moduleDirectoryPrefix = `${normalizedModulePath}/`;
  const moduleFileSuffix = `/${moduleFilePath}`;
  const moduleInitSuffix = `/${moduleInitPath}`;
  const moduleDirectoryNeedle = `/${moduleDirectoryPrefix}`;
  const sourceBases = new Set<string>();

  for (const filePath of params.fileSet) {
    const normalizedFilePath = normalizeRepositoryRelativePath(filePath);
    if (!normalizedFilePath) {
      continue;
    }

    if (
      normalizedFilePath === moduleFilePath ||
      normalizedFilePath === moduleInitPath ||
      normalizedFilePath.startsWith(moduleDirectoryPrefix)
    ) {
      sourceBases.add(".");
      continue;
    }

    if (normalizedFilePath.endsWith(moduleFileSuffix)) {
      sourceBases.add(
        normalizeRepositoryRelativePath(
          normalizedFilePath.slice(0, -moduleFileSuffix.length),
        ) || ".",
      );
      continue;
    }

    if (normalizedFilePath.endsWith(moduleInitSuffix)) {
      sourceBases.add(
        normalizeRepositoryRelativePath(
          normalizedFilePath.slice(0, -moduleInitSuffix.length),
        ) || ".",
      );
      continue;
    }

    const directoryIndex = normalizedFilePath.indexOf(moduleDirectoryNeedle);
    if (directoryIndex > 0) {
      sourceBases.add(
        normalizeRepositoryRelativePath(
          normalizedFilePath.slice(0, directoryIndex),
        ) || ".",
      );
    }
  }

  return Object.freeze(
    [...sourceBases].sort(compareRepositoryProjectRootSpecificity),
  );
}

function resolvePythonAbsoluteImportSourcePath(params: {
  moduleSpecifier: string;
  sourceBase: string;
  fileSet: ReadonlySet<string>;
}): string | null {
  const normalizedModulePath = params.moduleSpecifier
    .trim()
    .replace(/\./g, "/");
  if (!normalizedModulePath) {
    return null;
  }

  const candidateBase = joinRepositoryRelativePath(
    params.sourceBase,
    normalizedModulePath,
  );
  return resolvePythonModuleCandidatePath(candidateBase, params.fileSet);
}

function resolvePythonModuleCandidatePath(
  candidateBase: string,
  fileSet: ReadonlySet<string>,
): string | null {
  const normalizedBase = normalizeRepositoryRelativePath(candidateBase);
  for (const candidate of [
    normalizedBase,
    `${normalizedBase}.py`,
    `${normalizedBase}/__init__.py`,
  ]) {
    if (fileSet.has(candidate)) {
      return candidate;
    }
  }

  if (
    normalizedBase &&
    normalizedBase !== "." &&
    [...fileSet].some((filePath) => filePath.startsWith(`${normalizedBase}/`))
  ) {
    return normalizedBase;
  }

  return null;
}

function resolvePythonRelativeImportSourcePath(params: {
  moduleSpecifier: string;
  fromPath: string;
  fileSet: ReadonlySet<string>;
}): string | null {
  const relativePath = convertPythonRelativeSpecifierToRepositoryPath({
    moduleSpecifier: params.moduleSpecifier,
    fromPath: params.fromPath,
  });
  if (!relativePath) {
    return null;
  }

  return resolvePythonModuleCandidatePath(relativePath, params.fileSet);
}

function convertPythonRelativeSpecifierToRepositoryPath(params: {
  moduleSpecifier: string;
  fromPath: string;
}): string | null {
  const leadingDots = params.moduleSpecifier.match(/^\.+/)?.[0].length ?? 0;
  if (leadingDots === 0) {
    return null;
  }

  const fromDirectory = getRepositoryDirectoryPath(params.fromPath);
  const baseSegments =
    fromDirectory === "."
      ? []
      : normalizeRepositoryRelativePath(fromDirectory).split("/");
  const parentDepth = Math.max(0, leadingDots - 1);
  const parentSegments =
    parentDepth > 0
      ? baseSegments.slice(0, Math.max(0, baseSegments.length - parentDepth))
      : baseSegments;
  const remainder = params.moduleSpecifier
    .slice(leadingDots)
    .replace(/\./g, "/");

  return joinRepositoryRelativePath(
    parentSegments.length > 0 ? parentSegments.join("/") : ".",
    remainder || ".",
  );
}

function getRepositoryDirectoryPath(path: string): string {
  const normalizedPath = normalizeRepositoryRelativePath(path);
  const lastSlashIndex = normalizedPath.lastIndexOf("/");
  if (lastSlashIndex < 0) {
    return ".";
  }

  return normalizedPath.slice(0, lastSlashIndex) || ".";
}

function resolvePythonPackageSourceKey(
  packageDirectory: string,
  fileSet: ReadonlySet<string>,
): string | null {
  const normalizedDirectory = normalizeRepositoryRelativePath(packageDirectory);
  if (!normalizedDirectory || normalizedDirectory === ".") {
    return null;
  }

  const initPath = `${normalizedDirectory}/__init__.py`;
  if (fileSet.has(initPath)) {
    return initPath;
  }

  if ([...fileSet].some((filePath) => filePath.startsWith(`${normalizedDirectory}/`))) {
    return normalizedDirectory;
  }

  return null;
}

function joinRepositoryRelativePath(base: string, suffix: string): string {
  const normalizedSuffix = normalizeRepositoryRelativePath(suffix);
  if (!normalizedSuffix || normalizedSuffix === ".") {
    return normalizeRepositoryRelativePath(base);
  }

  return base === "."
    ? normalizedSuffix
    : `${normalizeRepositoryRelativePath(base)}/${normalizedSuffix}`;
}

function normalizeRepositoryRelativePath(value: string): string {
  return value
    .replace(/\\/g, "/")
    .replace(/^\.\/+/, "")
    .replace(/^\/+/, "")
    .replace(/\/+/g, "/")
    .replace(/\/$/, "");
}

function isFileWithinNamedBasePath(filePath: string, basePath: string): boolean {
  const normalizedBasePath = normalizeRepositoryRelativePath(basePath);
  if (!normalizedBasePath || normalizedBasePath === ".") {
    return false;
  }

  return (
    filePath === normalizedBasePath ||
    filePath.startsWith(`${normalizedBasePath}/`)
  );
}

export function collectPythonImportStatementRecords(
  lines: readonly string[],
): readonly PythonImportStatementRecord[] {
  const statements: PythonImportStatementRecord[] = [];
  let currentStatement: string[] | null = null;
  let currentStartLine = -1;
  let parenDepth = 0;
  let explicitLineContinuation = false;

  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    if (!currentStatement) {
      if (!isPythonImportStatementStart(trimmed)) {
        continue;
      }

      currentStatement = [trimmed];
      currentStartLine = index + 1;
      parenDepth = countPythonImportParenDelta(trimmed);
      explicitLineContinuation = trimmed.endsWith("\\");
      if (parenDepth <= 0 && !explicitLineContinuation) {
        statements.push(
          Object.freeze({
            statement: currentStatement.join(" "),
            startLine: currentStartLine,
          }),
        );
        currentStatement = null;
        currentStartLine = -1;
      }
      continue;
    }

    currentStatement.push(trimmed);
    parenDepth += countPythonImportParenDelta(trimmed);
    explicitLineContinuation = trimmed.endsWith("\\");
    if (parenDepth <= 0 && !explicitLineContinuation) {
      statements.push(
        Object.freeze({
          statement: currentStatement.join(" "),
          startLine: currentStartLine,
        }),
      );
      currentStatement = null;
      currentStartLine = -1;
    }
  }

  return Object.freeze(statements);
}

function unwrapPythonImportClause(value: string): string {
  const trimmed = value.trim();
  const wrappedMatch = trimmed.match(/^\(\s*([\s\S]*?)\s*\)$/);
  return wrappedMatch?.[1] ?? trimmed;
}

function collectRustUseAliasRelations(
  line: string,
  filePath: string,
): readonly RustUseAliasRelation[] {
  const match = line.match(/^\s*(?:(pub(?:\([^)]*\))?)\s+)?use\s+(.+?)\s*;\s*$/);
  if (!match) {
    return EMPTY_RUST_USE_ALIAS_RELATIONS;
  }

  const currentModuleSegments = getRustModuleSegmentsForFilePath(filePath);
  if (!currentModuleSegments) {
    return EMPTY_RUST_USE_ALIAS_RELATIONS;
  }

  return parseRustUseAliasClause(
    match[2] ?? "",
    currentModuleSegments,
    [],
    Boolean(match[1]),
    line.trim(),
  );
}

function collectRustUseStatements(
  lines: readonly string[],
): readonly string[] {
  const statements: string[] = [];
  let currentStatement: string[] | null = null;
  let braceDepth = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!currentStatement) {
      if (!isRustUseStatementStart(trimmed)) {
        continue;
      }

      currentStatement = [trimmed];
      braceDepth = countRustUseBraceDelta(trimmed);
      if (trimmed.includes(";") && braceDepth <= 0) {
        statements.push(currentStatement.join(" "));
        currentStatement = null;
        braceDepth = 0;
      }
      continue;
    }

    currentStatement.push(trimmed);
    braceDepth += countRustUseBraceDelta(trimmed);
    if (trimmed.includes(";") && braceDepth <= 0) {
      statements.push(currentStatement.join(" "));
      currentStatement = null;
      braceDepth = 0;
    }
  }

  return Object.freeze(statements);
}

function parseRustUseAliasClause(
  clause: string,
  currentModuleSegments: readonly string[],
  prefixSegments: readonly string[],
  isPublic: boolean,
  statement: string,
): readonly RustUseAliasRelation[] {
  const trimmedClause = clause.trim();
  if (trimmedClause.length === 0) {
    return EMPTY_RUST_USE_ALIAS_RELATIONS;
  }

  const braceIndex = trimmedClause.indexOf("{");
  if (braceIndex >= 0) {
    const closingIndex = findMatchingRustUseBrace(trimmedClause, braceIndex);
    if (closingIndex < 0) {
      return EMPTY_RUST_USE_ALIAS_RELATIONS;
    }

    const beforeBrace = trimmedClause
      .slice(0, braceIndex)
      .trim()
      .replace(/::$/, "");
    const nestedPrefixSegments = beforeBrace.length
      ? [...prefixSegments, ...splitRustUsePathSegments(beforeBrace)]
      : [...prefixSegments];
    const afterBrace = trimmedClause.slice(closingIndex + 1).trim();
    if (afterBrace.length > 0) {
      return EMPTY_RUST_USE_ALIAS_RELATIONS;
    }

    const relations: RustUseAliasRelation[] = [];
    for (const item of splitRustUseItems(
      trimmedClause.slice(braceIndex + 1, closingIndex),
    )) {
      relations.push(
        ...parseRustUseAliasClause(
          item,
          currentModuleSegments,
          nestedPrefixSegments,
          isPublic,
          statement,
        ),
      );
    }

    return relations.length > 0
      ? Object.freeze(relations)
      : EMPTY_RUST_USE_ALIAS_RELATIONS;
  }

  return parseRustUseAliasLeaf(
    trimmedClause,
    currentModuleSegments,
    prefixSegments,
    isPublic,
    statement,
  );
}

function parseRustUseAliasLeaf(
  clause: string,
  currentModuleSegments: readonly string[],
  prefixSegments: readonly string[],
  isPublic: boolean,
  statement: string,
): readonly RustUseAliasRelation[] {
  const aliasMatch = clause.match(/^(.*?)(?:\s+as\s+([A-Za-z_][\w]*))?$/);
  const rawSpecifier = aliasMatch?.[1]?.trim() ?? "";
  if (!rawSpecifier) {
    return EMPTY_RUST_USE_ALIAS_RELATIONS;
  }

  const rawPathSegments = [
    ...prefixSegments,
    ...splitRustUsePathSegments(rawSpecifier),
  ];
  if (rawPathSegments.length === 0) {
    return EMPTY_RUST_USE_ALIAS_RELATIONS;
  }

  const importedName = rawPathSegments[rawPathSegments.length - 1] ?? "";
  if (importedName === "*") {
    return Object.freeze([
      Object.freeze({
        type: "wildcard" as const,
        moduleSegments: Object.freeze(
          resolveRustUseModuleSegments(
            rawPathSegments.slice(0, -1),
            currentModuleSegments,
          ),
        ),
        isPublic,
        statement,
      }),
    ]);
  }

  if (importedName === "self") {
    const namespaceTargetSegments = resolveRustUseModuleSegments(
      rawPathSegments.slice(0, -1),
      currentModuleSegments,
    );
    const localName =
      aliasMatch?.[2] ??
      (namespaceTargetSegments[namespaceTargetSegments.length - 1] ?? "");
    if (!isValidRustIdentifier(localName)) {
      return EMPTY_RUST_USE_ALIAS_RELATIONS;
    }

    return Object.freeze([
      Object.freeze({
        type: "named" as const,
        importedName,
        localName,
        moduleSegments: Object.freeze(namespaceTargetSegments),
        isPublic,
        statement,
      }),
    ]);
  }

  if (
    !isValidRustIdentifier(importedName) ||
    importedName === "crate" ||
    importedName === "super"
  ) {
    return EMPTY_RUST_USE_ALIAS_RELATIONS;
  }

  const localName = aliasMatch?.[2] ?? importedName;
  if (!isValidRustIdentifier(localName)) {
    return EMPTY_RUST_USE_ALIAS_RELATIONS;
  }

  return Object.freeze([
    Object.freeze({
      type: "named" as const,
      importedName,
      localName,
      moduleSegments: Object.freeze(
        resolveRustUseModuleSegments(
          rawPathSegments.slice(0, -1),
          currentModuleSegments,
        ),
      ),
      isPublic,
      statement,
    }),
  ]);
}

function splitRustUseItems(value: string): readonly string[] {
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

function findMatchingRustUseBrace(value: string, startIndex: number): number {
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

function countRustUseBraceDelta(value: string): number {
  return (
    [...value].filter((char) => char === "{").length -
    [...value].filter((char) => char === "}").length
  );
}

function splitRustUsePathSegments(value: string): readonly string[] {
  return Object.freeze(
    value
      .split("::")
      .map((segment) => segment.trim())
      .filter((segment) => segment.length > 0),
  );
}

function resolveRustUseModuleSegments(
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

function getRustModuleSegmentsForFilePath(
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

function doesRustUseAliasRelationMatchAnyTrackedExport(
  relation: RustUseAliasRelation,
  trackedExportNamesByModule: ReadonlyMap<string, ReadonlySet<string>>,
): boolean {
  if (relation.type !== "named") {
    return (
      trackedExportNamesByModule
        .get(createRustModuleSegmentsKey(relation.moduleSegments))
        ?.size ?? 0
    ) > 0;
  }

  return (
    trackedExportNamesByModule
      .get(createRustModuleSegmentsKey(relation.moduleSegments))
      ?.has(relation.importedName) ?? false
  );
}

function createRustNamespaceImportModuleKey(
  relation: Extract<RustUseAliasRelation, { type: "named" }>,
): string {
  if (relation.importedName === "self") {
    return createRustModuleSegmentsKey(relation.moduleSegments);
  }

  return createRustModuleSegmentsKey([
    ...relation.moduleSegments,
    relation.importedName,
  ]);
}

function resolveRustNamespaceAliasTargetKey(
  relation: Extract<RustUseAliasRelation, { type: "named" }>,
  trackedNamespaceAliasTargetsByModule: ReadonlyMap<
    string,
    ReadonlyMap<string, string>
  >,
): string {
  const sourceModuleKey = createRustModuleSegmentsKey(relation.moduleSegments);
  return (
    trackedNamespaceAliasTargetsByModule
      .get(sourceModuleKey)
      ?.get(relation.importedName) ?? createRustNamespaceImportModuleKey(relation)
  );
}

function containsQualifiedRustPathReference(params: {
  line: string;
  currentModuleSegments: readonly string[];
  targetModuleSegments: readonly string[];
  name: string;
}): boolean {
  const trimmed = params.line.trim();
  if (/^(?:(?:pub(?:\([^)]*\))?\s+)?use)\b/.test(trimmed)) {
    return false;
  }

  return buildQualifiedRustReferencePaths({
    currentModuleSegments: params.currentModuleSegments,
    targetModuleSegments: params.targetModuleSegments,
    name: params.name,
  }).some((path) =>
    new RegExp(
      `(?<![A-Za-z0-9_])${escapeRegExp(path)}(?![A-Za-z0-9_])`,
    ).test(params.line),
  );
}

function containsQualifiedRustNamespaceAliasReference(params: {
  line: string;
  namespaceLocalName: string;
  exportName: string;
}): boolean {
  const trimmed = params.line.trim();
  if (/^(?:(?:pub(?:\([^)]*\))?\s+)?use)\b/.test(trimmed)) {
    return false;
  }

  return new RegExp(
    `(?<![A-Za-z0-9_])${escapeRegExp(params.namespaceLocalName)}\\s*::\\s*${escapeRegExp(params.exportName)}(?![A-Za-z0-9_])`,
  ).test(params.line);
}

function buildQualifiedRustReferencePaths(params: {
  currentModuleSegments: readonly string[];
  targetModuleSegments: readonly string[];
  name: string;
}): readonly string[] {
  const paths = new Set<string>();
  const absoluteSegments = [...params.targetModuleSegments, params.name];
  if (absoluteSegments.length > 0) {
    paths.add(`crate::${absoluteSegments.join("::")}`);
  }

  if (
    isSegmentPrefix(
      params.currentModuleSegments,
      params.targetModuleSegments,
    )
  ) {
    const remainingSegments = params.targetModuleSegments.slice(
      params.currentModuleSegments.length,
    );
    if (remainingSegments.length > 0) {
      paths.add([...remainingSegments, params.name].join("::"));
    }
    paths.add(`self::${[...remainingSegments, params.name].join("::")}`);
  }

  for (
    let depth = 1;
    depth <= params.currentModuleSegments.length;
    depth += 1
  ) {
    const baseSegments = params.currentModuleSegments.slice(
      0,
      params.currentModuleSegments.length - depth,
    );
    if (!isSegmentPrefix(baseSegments, params.targetModuleSegments)) {
      continue;
    }

    const remainingSegments = params.targetModuleSegments.slice(
      baseSegments.length,
    );
    const prefix = Array(depth).fill("super").join("::");
    paths.add(`${prefix}::${[...remainingSegments, params.name].join("::")}`);
  }

  return Object.freeze([...paths]);
}

function isSegmentPrefix(
  prefix: readonly string[],
  value: readonly string[],
): boolean {
  return prefix.every((segment, index) => value[index] === segment);
}

function dedupeRustAliasCandidateDefinitions(
  definitions: readonly RustAliasCandidateDefinition[],
): readonly RustAliasCandidateDefinition[] {
  if (definitions.length <= 1) {
    return definitions;
  }

  const uniqueDefinitions = new Map<string, RustAliasCandidateDefinition>();
  for (const definition of definitions) {
    const key = `${definition.moduleSegments.join("::")}::${definition.name}:${definition.candidate.definitionKey}`;
    uniqueDefinitions.set(key, definition);
  }

  return Object.freeze([...uniqueDefinitions.values()]);
}

function isValidRustIdentifier(value: string): boolean {
  return /^[A-Za-z_][\w]*$/.test(value);
}

function createRustModuleSegmentsKey(
  moduleSegments: readonly string[],
): string {
  return moduleSegments.join("::");
}

function resolveCommonJsNamedExportTarget(
  expression: ts.Expression,
): string | null {
  if (
    ts.isPropertyAccessExpression(expression) &&
    isCommonJsExportsContainer(expression.expression)
  ) {
    return expression.name.text;
  }

  if (
    ts.isElementAccessExpression(expression) &&
    expression.argumentExpression &&
    ts.isStringLiteralLike(expression.argumentExpression) &&
    isCommonJsExportsContainer(expression.expression)
  ) {
    return expression.argumentExpression.text;
  }

  return null;
}

function resolveCommonJsObjectLiteralExportAlias(
  property: ts.ObjectLiteralElementLike,
): JsTsAliasRelation | null {
  if (ts.isShorthandPropertyAssignment(property)) {
    return Object.freeze({
      type: "commonjs-export-alias",
      localName: property.name.text,
      exportedName: property.name.text,
    });
  }

  if (!ts.isPropertyAssignment(property)) {
    return null;
  }

  const exportedName = resolveCommonJsPropertyName(property.name);
  if (!exportedName) {
    return null;
  }

  const localName = resolveCommonJsExportAliasLocalName(property.initializer);
  if (!localName) {
    return null;
  }

  return Object.freeze({
    type: "commonjs-export-alias",
    localName,
    exportedName,
  });
}

function resolveCommonJsPropertyName(
  name: ts.PropertyName,
): string | null {
  if (
    ts.isIdentifier(name) ||
    ts.isStringLiteralLike(name) ||
    ts.isNumericLiteral(name)
  ) {
    return name.text;
  }

  if (
    ts.isComputedPropertyName(name) &&
    ts.isStringLiteralLike(name.expression)
  ) {
    return name.expression.text;
  }

  return null;
}

function isCommonJsExportsContainer(
  expression: ts.Expression,
): boolean {
  return (
    isCommonJsExportsIdentifier(expression) ||
    isCommonJsModuleExportsExpression(expression)
  );
}

function isCommonJsExportsIdentifier(
  expression: ts.Expression,
): boolean {
  return ts.isIdentifier(expression) && expression.text === "exports";
}

function isCommonJsModuleExportsExpression(
  expression: ts.Expression,
): boolean {
  return (
    ts.isPropertyAccessExpression(expression) &&
    ts.isIdentifier(expression.expression) &&
    expression.expression.text === "module" &&
    expression.name.text === "exports"
  );
}

function resolveCommonJsExportAliasLocalName(
  expression: ts.Expression,
): string | null {
  if (ts.isIdentifier(expression)) {
    return expression.text;
  }

  if (
    ts.isFunctionExpression(expression) &&
    expression.name &&
    ts.isIdentifier(expression.name)
  ) {
    return expression.name.text;
  }

  if (
    ts.isClassExpression(expression) &&
    expression.name &&
    ts.isIdentifier(expression.name)
  ) {
    return expression.name.text;
  }

  return null;
}

function hasTrackedJsTsExportName(
  namesByPath: ReadonlyMap<string, ReadonlySet<string>>,
  path: string,
  name: string,
): boolean {
  return namesByPath.get(path)?.has(name) ?? false;
}

function hasAnyTrackedJsTsExportNames(
  namesByPath: ReadonlyMap<string, ReadonlySet<string>>,
  path: string,
): boolean {
  return (namesByPath.get(path)?.size ?? 0) > 0;
}

function getJsTsTextFallbackScriptKind(extension: string): ts.ScriptKind {
  switch (extension) {
    case ".tsx":
      return ts.ScriptKind.TSX;
    case ".jsx":
      return ts.ScriptKind.JSX;
    case ".js":
    case ".mjs":
    case ".cjs":
      return ts.ScriptKind.JS;
    default:
      return ts.ScriptKind.TS;
  }
}

export function sanitizeReferenceLine(
  line: string,
  family: RepositoryProjectFamily,
  state: ReferenceSanitizerState,
): string {
  switch (family) {
    case "python":
      return sanitizePythonReferenceLine(line, state);
    case "js-ts":
    case "java":
    case "go":
    case "rust":
      return sanitizeSlashCommentReferenceLine(line, state, {
        allowBacktickStrings: family === "js-ts" || family === "go",
      });
    default:
      return line;
  }
}

function sanitizePythonReferenceLine(
  line: string,
  state: ReferenceSanitizerState,
): string {
  let sanitized = "";
  let index = 0;

  while (index < line.length) {
    if (state.inPythonTripleQuote) {
      const closingIndex = line.indexOf(state.inPythonTripleQuote, index);
      if (closingIndex < 0) {
        return sanitized + maskSkippedLength(line.length - index);
      }

      sanitized += maskSkippedLength(closingIndex + 3 - index);
      index = closingIndex + 3;
      state.inPythonTripleQuote = null;
      continue;
    }

    const tripleQuote = getPythonTripleQuoteAt(line, index);
    if (tripleQuote) {
      state.inPythonTripleQuote = tripleQuote;
      sanitized += maskSkippedLength(3);
      index += 3;
      continue;
    }

    const char = line[index];
    if (char === "#") {
      break;
    }

    if (char === `"` || char === `'`) {
      const nextIndex = skipQuotedString(line, index, char);
      sanitized += maskSkippedLength(nextIndex - index);
      index = nextIndex;
      continue;
    }

    sanitized += char;
    index += 1;
  }

  return sanitized;
}

function sanitizeSlashCommentReferenceLine(
  line: string,
  state: ReferenceSanitizerState,
  options: {
    allowBacktickStrings: boolean;
  },
): string {
  let sanitized = "";
  let index = 0;

  while (index < line.length) {
    if (state.inBacktickString) {
      const closingIndex = line.indexOf("`", index);
      if (closingIndex < 0) {
        return sanitized + maskSkippedLength(line.length - index);
      }

      sanitized += maskSkippedLength(closingIndex + 1 - index);
      index = closingIndex + 1;
      state.inBacktickString = false;
      continue;
    }

    if (state.inBlockComment) {
      const closingIndex = line.indexOf("*/", index);
      if (closingIndex < 0) {
        return sanitized + maskSkippedLength(line.length - index);
      }

      sanitized += maskSkippedLength(closingIndex + 2 - index);
      index = closingIndex + 2;
      state.inBlockComment = false;
      continue;
    }

    const nextTwo = line.slice(index, index + 2);
    if (nextTwo === "//") {
      break;
    }

    if (nextTwo === "/*") {
      state.inBlockComment = true;
      sanitized += maskSkippedLength(2);
      index += 2;
      continue;
    }

    const char = line[index];
    if (
      char === `"` ||
      char === `'` ||
      (options.allowBacktickStrings && char === "`")
    ) {
      if (char === "`") {
        state.inBacktickString = true;
      }
      const nextIndex = skipQuotedString(line, index, char, {
        allowMultiline: char === "`",
      });
      sanitized += maskSkippedLength(nextIndex - index);
      index = nextIndex;
      if (char === "`" && index <= line.length && line[index - 1] === "`") {
        state.inBacktickString = false;
      }
      continue;
    }

    sanitized += char;
    index += 1;
  }

  return sanitized;
}

function getPythonTripleQuoteAt(
  line: string,
  index: number,
): ReferenceSanitizerState["inPythonTripleQuote"] {
  const candidate = line.slice(index, index + 3);
  if (candidate === `"""` || candidate === `'''`) {
    return candidate;
  }

  return null;
}

function skipQuotedString(
  line: string,
  startIndex: number,
  delimiter: `"` | `'` | "`",
  options: {
    allowMultiline?: boolean;
  } = {},
): number {
  let index = startIndex + 1;
  let escaped = false;

  while (index < line.length) {
    const char = line[index];

    if (delimiter !== "`" && char === "\\" && !escaped) {
      escaped = true;
      index += 1;
      continue;
    }

    if (char === delimiter && !escaped) {
      return index + 1;
    }

    escaped = false;
    index += 1;
  }

  return options.allowMultiline ? line.length : line.length;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function shouldSearchTextReferenceFile(
  file: FileEntry,
  families: ReadonlySet<RepositoryProjectFamily> | null,
  hasScopedReferenceNames = false,
): boolean {
  const family = inferProjectFamily(file.extension);
  if (!family) {
    return false;
  }

  if (hasScopedReferenceNames) {
    return true;
  }

  if (!families) {
    return true;
  }

  return families.has(family);
}

function isCandidateFile(file: FileEntry): boolean {
  return inferProjectFamily(file.extension) !== null;
}

function isJsTsSemanticReferenceDefinition(
  definition: RepositorySymbolDefinitionEntry,
): boolean {
  return (
    definition.family === "js-ts" &&
    SUPPORTED_JS_TS_SEMANTIC_REFERENCE_KINDS.has(definition.kind)
  );
}

function resolveTextReferenceFamilies(params: {
  requestedFamily: RepositoryProjectFamily | null;
  matchedDefinitions: readonly RepositorySymbolDefinitionEntry[];
  textMatchedDefinitions: readonly RepositorySymbolDefinitionEntry[];
}): ReadonlySet<RepositoryProjectFamily> | null {
  if (params.matchedDefinitions.length === 0) {
    return params.requestedFamily
      ? new Set([params.requestedFamily])
      : null;
  }

  if (params.textMatchedDefinitions.length === 0) {
    return EMPTY_FAMILIES;
  }

  return new Set(
    params.textMatchedDefinitions.flatMap((definition) =>
      definition.family ? [definition.family] : [],
    ),
  );
}

function resolveRequestedNameTextFallbackFamilies(params: {
  requestedFamily: RepositoryProjectFamily | null;
  matchedDefinitions: readonly RepositorySymbolDefinitionEntry[];
}): ReadonlySet<RepositoryProjectFamily> | null {
  if (params.requestedFamily) {
    return new Set([params.requestedFamily]);
  }

  const families = new Set(
    params.matchedDefinitions.flatMap((definition) =>
      definition.family ? [definition.family] : [],
    ),
  );
  return families.size > 0 ? families : null;
}

function isEmptyFamilySet(
  families: ReadonlySet<RepositoryProjectFamily> | null,
): boolean {
  return families !== null && families.size === 0;
}

function inferProjectFamily(
  extension: string,
): RepositoryProjectFamily | null {
  if (JS_TS_EXTENSIONS.has(extension)) {
    return "js-ts";
  }
  if (PYTHON_EXTENSIONS.has(extension)) {
    return "python";
  }
  if (JAVA_EXTENSIONS.has(extension)) {
    return "java";
  }
  if (GO_EXTENSIONS.has(extension)) {
    return "go";
  }
  if (RUST_EXTENSIONS.has(extension)) {
    return "rust";
  }

  return null;
}

function compareSymbolDefinitions(
  left: RepositorySymbolDefinition,
  right: RepositorySymbolDefinition,
): number {
  const pathDifference = left.path.localeCompare(right.path);
  if (pathDifference !== 0) {
    return pathDifference;
  }

  return left.line - right.line;
}

function compareSymbolReferenceFiles(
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

function mergeSymbolReferenceFiles(
  files: readonly SymbolReferenceFileMatch[],
): readonly SymbolReferenceFileMatch[] {
  if (files.length <= 1) {
    return files;
  }

  const mergedByPath = new Map<string, SymbolReferenceFileMatch>();
  for (const file of files) {
    const existing = mergedByPath.get(file.path);
    if (!existing) {
      mergedByPath.set(file.path, file);
      continue;
    }

    mergedByPath.set(file.path, mergeSymbolReferenceFile(existing, file));
  }

  return Object.freeze([...mergedByPath.values()]);
}

function mergeSymbolReferenceFile(
  left: SymbolReferenceFileMatch,
  right: SymbolReferenceFileMatch,
): SymbolReferenceFileMatch {
  const filteredLeft = filterTextSupplementAgainstSemanticFile({
    textFile: left,
    semanticFile: right,
  });
  const filteredRight = filterTextSupplementAgainstSemanticFile({
    textFile: right,
    semanticFile: left,
  });
  const lines = Object.freeze(
    [...new Set([...left.lines, ...right.lines])].sort(compareNumbers),
  );
  const definitionLines = Object.freeze(
    [...new Set([...left.definitionLines, ...right.definitionLines])].sort(
      compareNumbers,
    ),
  );
  const usageKinds = Object.freeze(
    [...new Set([...left.usageKinds, ...right.usageKinds])].sort(),
  );
  const snippets = Object.freeze(
    [...new Set([...left.snippets, ...right.snippets])],
  );
  const occurrenceKeys = Object.freeze(
    [
      ...new Set([
        ...filteredLeft.occurrenceKeys,
        ...filteredRight.occurrenceKeys,
      ]),
    ].sort(),
  );
  const occurrences = Object.freeze(
    dedupeSymbolReferenceOccurrences([
      ...filteredLeft.occurrences,
      ...filteredRight.occurrences,
    ]),
  );

  return Object.freeze({
    path: left.path,
    count: occurrenceKeys.length,
    lines,
    snippets,
    usageKinds,
    hiddenLineCount: Math.max(0, lines.length - MAX_VISIBLE_REFERENCE_LINES),
    definitionLines,
    hiddenDefinitionLineCount: Math.max(
      0,
      definitionLines.length - MAX_VISIBLE_REFERENCE_LINES,
    ),
    source:
      left.source === "semantic" || right.source === "semantic"
        ? "semantic"
        : "text",
    occurrenceKeys,
    occurrences,
  });
}

function filterTextSupplementAgainstSemanticFile(params: {
  textFile: SymbolReferenceFileMatch;
  semanticFile: SymbolReferenceFileMatch;
}): {
  occurrenceKeys: readonly string[];
  occurrences: readonly RepositorySymbolReferenceTextOccurrence[];
} {
  if (
    params.semanticFile.source !== "semantic" ||
    params.textFile.source !== "text"
  ) {
    return {
      occurrenceKeys: params.textFile.occurrenceKeys,
      occurrences: params.textFile.occurrences,
    };
  }

  const semanticLines = new Set(params.semanticFile.lines);
  const semanticUsageKinds = new Set(params.semanticFile.usageKinds);
  if (params.textFile.occurrences.length === 0) {
    const singleUsageKind =
      params.textFile.usageKinds.length === 1
        ? params.textFile.usageKinds[0]
        : null;
    if (!singleUsageKind || !semanticUsageKinds.has(singleUsageKind)) {
      return {
        occurrenceKeys: params.textFile.occurrenceKeys,
        occurrences: params.textFile.occurrences,
      };
    }

    const filteredOccurrenceKeys = params.textFile.occurrenceKeys.filter((key) => {
      const occurrenceLine = parseSymbolReferenceOccurrenceKeyLine(key);
      return occurrenceLine === null || !semanticLines.has(occurrenceLine);
    });
    if (filteredOccurrenceKeys.length === params.textFile.occurrenceKeys.length) {
      return {
        occurrenceKeys: params.textFile.occurrenceKeys,
        occurrences: params.textFile.occurrences,
      };
    }

    return {
      occurrenceKeys: Object.freeze(filteredOccurrenceKeys),
      occurrences: params.textFile.occurrences,
    };
  }

  const filteredOccurrences = params.textFile.occurrences.filter(
    (occurrence) =>
      !(
        semanticLines.has(occurrence.line) &&
        semanticUsageKinds.has(occurrence.usageKind)
      ),
  );
  if (filteredOccurrences.length === params.textFile.occurrences.length) {
    return {
      occurrenceKeys: params.textFile.occurrenceKeys,
      occurrences: params.textFile.occurrences,
    };
  }

  const filteredOccurrenceKeySet = new Set(
    filteredOccurrences.map((occurrence) =>
      createSymbolReferenceOccurrenceKey(
        params.textFile.path,
        occurrence.line,
        occurrence.column,
      ),
    ),
  );

  return {
    occurrenceKeys: Object.freeze(
      params.textFile.occurrenceKeys.filter((key) =>
        filteredOccurrenceKeySet.has(key),
      ),
    ),
    occurrences: Object.freeze(filteredOccurrences),
  };
}

function stripSymbolReferenceFileMatch(
  file: RepositorySymbolReferenceFileMatch,
): RepositorySymbolReference {
  return Object.freeze({
    path: file.path,
    count: file.count,
    lines: file.lines,
    snippets: file.snippets,
    usageKinds: file.usageKinds,
    hiddenLineCount: file.hiddenLineCount,
    definitionLines: file.definitionLines,
    hiddenDefinitionLineCount: file.hiddenDefinitionLineCount,
  });
}

function createSymbolReferenceOccurrenceKey(
  path: string,
  line: number,
  column: number,
): string {
  return `${path}:${line}:${column}`;
}

function parseSymbolReferenceOccurrenceKeyLine(key: string): number | null {
  const match = key.match(/:(\d+):\d+$/);
  if (!match?.[1]) {
    return null;
  }

  const line = Number.parseInt(match[1], 10);
  return Number.isInteger(line) && line > 0 ? line : null;
}

function createTextOccurrenceKey(
  occurrence: RepositorySymbolReferenceTextOccurrence,
): string {
  return `${occurrence.line}:${occurrence.column}:${occurrence.usageKind}`;
}

function dedupeSymbolReferenceOccurrences(
  occurrences: readonly RepositorySymbolReferenceTextOccurrence[],
): readonly RepositorySymbolReferenceTextOccurrence[] {
  if (occurrences.length <= 1) {
    return occurrences.slice().sort(compareSymbolReferenceOccurrences);
  }

  const unique = new Map<string, RepositorySymbolReferenceTextOccurrence>();
  for (const occurrence of occurrences) {
    unique.set(createTextOccurrenceKey(occurrence), occurrence);
  }

  return [...unique.values()].sort(compareSymbolReferenceOccurrences);
}

function compareSymbolReferenceOccurrences(
  left: RepositorySymbolReferenceTextOccurrence,
  right: RepositorySymbolReferenceTextOccurrence,
): number {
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

function stripLeadingBom(value: string): string {
  return value.charCodeAt(0) === 0xfeff ? value.slice(1) : value;
}

function maskSkippedLength(length: number): string {
  return " ".repeat(Math.max(0, length));
}

function createDefinitionEdgeLookupKey(definition: {
  definitionPath?: string;
  definitionLine?: number;
  definitionKind?: RepositorySymbolDefinition["kind"];
  definitionName?: string;
  path?: string;
  line?: number;
  kind?: RepositorySymbolDefinition["kind"];
  name?: string;
}): string {
  const path = definition.definitionPath ?? definition.path ?? "";
  const line = definition.definitionLine ?? definition.line ?? 0;
  const kind = definition.definitionKind ?? definition.kind ?? "";
  const name = definition.definitionName ?? definition.name ?? "";
  return `${path}:${line}:${kind}:${name}`;
}

function compareNumbers(left: number, right: number): number {
  return left - right;
}

function aggregateSymbolReferenceProjects(params: {
  matchedFiles: readonly RepositorySymbolReference[];
  projects: readonly RepositoryProjectSignal[];
}): readonly RepositorySymbolReferenceProject[] {
  if (params.matchedFiles.length === 0 || params.projects.length === 0) {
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

  for (const file of params.matchedFiles) {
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
      .map(([root, counts]) =>
        Object.freeze<RepositorySymbolReferenceProject>({
          root,
          families: Object.freeze(
            [...(projectFamiliesByRoot.get(root) ?? new Set())].sort(),
          ),
          matchedFileCount: counts.matchedFileCount,
          totalReferenceCount: counts.totalReferenceCount,
        }),
      )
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

function filterProjects(
  projects: readonly RepositoryProjectSignal[],
  filters: {
    family?: RepositoryProjectFamily;
    root?: string | null;
  },
): readonly RepositoryProjectSignal[] {
  return projects.filter((project) => {
    if (filters.family && project.family !== filters.family) {
      return false;
    }

    if (filters.root && project.root !== filters.root) {
      return false;
    }

    return true;
  });
}

function resolveEligibleProjectRoots(
  projects: readonly RepositoryProjectSignal[],
  filters: {
    family?: RepositoryProjectFamily;
    root?: string | null;
  },
): ReadonlySet<string> | null {
  const filteredProjects = filterProjects(projects, filters);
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

export function createReferenceSanitizerState(): ReferenceSanitizerState {
  return {
    inBlockComment: false,
    inPythonTripleQuote: null,
    inBacktickString: false,
  };
}

function createPythonImportLineTrackingState(): PythonImportLineTrackingState {
  return {
    active: false,
    parenDepth: 0,
    explicitLineContinuation: false,
  };
}

function createGoImportLineTrackingState(): GoImportLineTrackingState {
  return {
    active: false,
    parenDepth: 0,
  };
}

function createRustUseLineTrackingState(): RustUseLineTrackingState {
  return {
    active: false,
    braceDepth: 0,
  };
}

function createJavaTypeClauseLineTrackingState(): JavaTypeClauseLineTrackingState {
  return {
    activeClause: null,
  };
}

function updatePythonImportLineTrackingState(
  line: string,
  state: PythonImportLineTrackingState,
): boolean {
  const trimmed = line.trim();
  if (!state.active) {
    if (!isPythonImportStatementStart(trimmed)) {
      return false;
    }

    state.active = true;
    state.parenDepth = countPythonImportParenDelta(trimmed);
    state.explicitLineContinuation = trimmed.endsWith("\\");
    if (state.parenDepth <= 0 && !state.explicitLineContinuation) {
      state.active = false;
    }

    return true;
  }

  state.parenDepth += countPythonImportParenDelta(trimmed);
  state.explicitLineContinuation = trimmed.endsWith("\\");
  const isImportLine = true;
  if (state.parenDepth <= 0 && !state.explicitLineContinuation) {
    state.active = false;
  }

  return isImportLine;
}

function updateRustUseLineTrackingState(
  line: string,
  state: RustUseLineTrackingState,
): boolean {
  const trimmed = line.trim();
  if (!state.active) {
    if (!isRustUseStatementStart(trimmed)) {
      return false;
    }

    state.active = true;
    state.braceDepth = countRustUseBraceDelta(trimmed);
    if (trimmed.includes(";") && state.braceDepth <= 0) {
      state.active = false;
      state.braceDepth = 0;
    }

    return true;
  }

  state.braceDepth += countRustUseBraceDelta(trimmed);
  const isUseLine = true;
  if (trimmed.includes(";") && state.braceDepth <= 0) {
    state.active = false;
    state.braceDepth = 0;
  }

  return isUseLine;
}

function updateJavaTypeClauseLineTrackingState(
  line: string,
  state: JavaTypeClauseLineTrackingState,
): JavaTypeClauseKind | null {
  const trimmed = line.trim();
  const explicitClauseKind = resolveJavaExplicitTypeClauseKind(trimmed);
  const clauseKind = explicitClauseKind ?? state.activeClause;
  if (!clauseKind) {
    return null;
  }

  if (/[{;]/.test(trimmed)) {
    state.activeClause = null;
  } else {
    state.activeClause = clauseKind;
  }

  return clauseKind;
}

function updateGoImportLineTrackingState(
  line: string,
  state: GoImportLineTrackingState,
): boolean {
  const trimmed = line.trim();
  if (!state.active) {
    if (!isGoImportStatementStart(trimmed)) {
      return false;
    }

    state.active = trimmed.endsWith("(");
    state.parenDepth = countGoImportParenDelta(trimmed);
    if (state.parenDepth <= 0) {
      state.active = false;
    }

    return true;
  }

  state.parenDepth += countGoImportParenDelta(trimmed);
  const isImportLine = trimmed !== ")" && trimmed.length > 0;
  if (state.parenDepth <= 0) {
    state.active = false;
    state.parenDepth = 0;
  }

  return isImportLine;
}

function isPythonImportStatementStart(value: string): boolean {
  return /^(?:from|import)\b/.test(value);
}

function isGoImportStatementStart(value: string): boolean {
  return /^import\b/.test(value);
}

function isRustUseStatementStart(value: string): boolean {
  return /^(?:pub(?:\([^)]*\))?\s+)?use\b/.test(value);
}

function countPythonImportParenDelta(value: string): number {
  return (
    [...value].filter((char) => char === "(").length -
    [...value].filter((char) => char === ")").length
  );
}

function countGoImportParenDelta(value: string): number {
  return (
    [...value].filter((char) => char === "(").length -
    [...value].filter((char) => char === ")").length
  );
}

function resolveJavaExplicitTypeClauseKind(
  value: string,
): JavaTypeClauseKind | null {
  const maskedValue = maskJavaGenericParameterContent(value);
  const extendsMatch = /\bextends\b/g.exec(maskedValue);
  const implementsMatch = /\bimplements\b/g.exec(maskedValue);
  if (!extendsMatch && !implementsMatch) {
    return null;
  }

  if (
    extendsMatch &&
    (!implementsMatch || extendsMatch.index > implementsMatch.index)
  ) {
    return "extends";
  }

  return "implements";
}

function maskJavaGenericParameterContent(value: string): string {
  let depth = 0;
  let masked = "";

  for (const char of value) {
    if (char === "<") {
      depth += 1;
      masked += " ";
      continue;
    }

    if (char === ">") {
      if (depth > 0) {
        depth -= 1;
      }
      masked += " ";
      continue;
    }

    masked += depth > 0 ? " " : char;
  }

  return masked;
}

const EMPTY_FAMILIES = Object.freeze(
  new Set<RepositoryProjectFamily>(),
) as ReadonlySet<RepositoryProjectFamily>;
const EMPTY_NAMES = Object.freeze(new Set<string>()) as ReadonlySet<string>;
const EMPTY_NAMES_BY_PATH = Object.freeze(
  new Map<string, ReadonlySet<string>>(),
) as ReadonlyMap<string, ReadonlySet<string>>;
const EMPTY_NUMBERS_BY_PATH = Object.freeze(
  new Map<string, ReadonlySet<number>>(),
) as ReadonlyMap<string, ReadonlySet<number>>;
const EMPTY_ALIAS_RELATIONS = Object.freeze(
  [] as JsTsAliasRelation[],
) as readonly JsTsAliasRelation[];
const EMPTY_PYTHON_IMPORT_ALIAS_RELATIONS = Object.freeze(
  [] as PythonImportAliasRelation[],
) as readonly PythonImportAliasRelation[];
const EMPTY_PYTHON_IMPORT_MODULE_RELATIONS = Object.freeze(
  [] as PythonImportModuleRelation[],
) as readonly PythonImportModuleRelation[];
const EMPTY_JAVA_IMPORT_WILDCARD_RELATIONS = Object.freeze(
  [] as JavaImportWildcardRelation[],
) as readonly JavaImportWildcardRelation[];
const EMPTY_GO_IMPORT_RELATIONS = Object.freeze(
  [] as GoImportRelation[],
) as readonly GoImportRelation[];
const EMPTY_RUST_USE_ALIAS_RELATIONS = Object.freeze(
  [] as RustUseAliasRelation[],
) as readonly RustUseAliasRelation[];
const EMPTY_NUMBERS = Object.freeze(new Set<number>()) as ReadonlySet<number>;
const EMPTY_COLUMNS = Object.freeze([] as number[]) as readonly number[];
const EMPTY_USAGE_KINDS = Object.freeze(
  [] as RepositorySymbolReferenceUsageKind[],
) as readonly RepositorySymbolReferenceUsageKind[];
const EMPTY_OCCURRENCES = Object.freeze(
  [] as RepositorySymbolReferenceTextOccurrence[],
) as readonly RepositorySymbolReferenceTextOccurrence[];
