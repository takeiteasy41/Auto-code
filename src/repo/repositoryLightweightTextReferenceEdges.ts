import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { loadRepositorySymbolGraph } from "./repositorySymbolGraph.js";
import {
  buildGoImportReferenceNamesByPath,
  buildJavaImportReferenceNamesByPath,
  buildPythonAliasReferenceNamesByPath,
  buildRustAliasReferenceNamesByPath,
  createPythonImportSourcePathResolver,
  type PythonImportSourcePathResolver,
} from "./repositorySymbolReferences.js";
import {
  getRepositoryProjectRootsBySpecificity,
  isPathWithinRepositoryProjectRoot,
} from "./repositoryProjectModel.js";
import { loadGoModulePathForRoot } from "./repositoryGoModulePath.js";
import type {
  FileEntry,
  RepositoryProjectSignal,
  RepositorySymbolDefinitionEntry,
  RepositorySymbolReferenceEdgeEntry,
} from "./types.js";

const MAX_PRECOMPUTED_TEXT_EDGE_FILES_PER_TARGET = 200;
const MAX_PRECOMPUTED_TEXT_EDGE_CONTENT_SCAN_FILES_PER_TARGET = 1000;
const DEFAULT_MAX_PRECOMPUTED_TEXT_EDGE_TOTAL_CANDIDATE_FILES = 5000;
const MIN_PRECOMPUTED_EDGE_LIMIT = 1000;
const EDGE_LIMIT_PER_FILE = 200;
const MAX_PRECOMPUTED_TEXT_EDGE_TARGETS = 250;
const MAX_PRECOMPUTED_TEXT_EDGE_FILE_TARGET_PRODUCT = 20_000;

type LightweightTextEdgeTarget = {
  family: NonNullable<RepositorySymbolDefinitionEntry["family"]>;
  kind: RepositorySymbolDefinitionEntry["kind"];
  name: string;
  definition: RepositorySymbolDefinitionEntry;
  candidateDefinitions: readonly RepositorySymbolDefinitionEntry[];
};

type PreparedLightweightTextEdgeTarget = {
  target: LightweightTextEdgeTarget;
  candidateFiles: readonly FileEntry[];
  minimumRetainedCandidateFileCount: number;
  minimumCompatibleReferenceFileCount: number;
  nonDefinitionCandidateFileCount: number;
};

type ResolvedLightweightTargetCandidateFiles = {
  candidateFiles: readonly FileEntry[];
  minimumRetainedCandidateFileCount: number;
  minimumCompatibleReferenceFileCount: number;
};

type JavaTypeCandidateSearchInfo = {
  packageName: string | null;
  importedTypes: ReadonlySet<string>;
  wildcardPackages: ReadonlySet<string>;
  staticImportedMembers: ReadonlySet<string>;
  staticWildcardOwnerTypes: ReadonlySet<string>;
};

type JavaTypeTargetInfo = {
  packageName: string | null;
  typeName: string;
};

type JavaMemberTargetInfo = {
  packageName: string | null;
  ownerTypeName: string | null;
  memberName: string;
};

type GoCandidateSearchInfo = {
  packageName: string | null;
  importPaths: ReadonlySet<string>;
};

type GoTargetInfo = {
  packageName: string | null;
  importPathCandidates: ReadonlySet<string>;
};

type PythonTargetInfo = {
  root: string | null;
  definitionPath: string;
  name: string;
};

type RustTargetInfo = {
  moduleSegments: readonly string[];
  name: string;
};

type RustUseCandidateRelation = {
  localName: string;
  targetModuleSegments: readonly string[];
};

const EMPTY_COMPATIBLE_DEFINITION_KEYS_BY_PATH = new Map<
  string,
  ReadonlySet<string>
>();

export function shouldPrecomputeLightweightTextReferenceEdges(params: {
  fileCount: number;
  targetCount: number;
}): boolean {
  if (params.fileCount <= 0 || params.targetCount <= 0) {
    return false;
  }

  return (
    params.targetCount <= resolveMaxPrecomputedTextEdgeTargetCount() &&
    params.fileCount * params.targetCount <=
      resolveMaxPrecomputedTextEdgeFileTargetProduct()
  );
}

export async function scanRepositoryLightweightTextReferenceEdges(params: {
  workspaceRoot: string;
  files: readonly FileEntry[];
  projects: readonly RepositoryProjectSignal[];
  definitions: readonly RepositorySymbolDefinitionEntry[];
  referenceEdges: readonly RepositorySymbolReferenceEdgeEntry[];
}): Promise<readonly RepositorySymbolReferenceEdgeEntry[]> {
  const eligibleDefinitions = params.definitions.filter(
    (definition) => definition.family !== null && definition.family !== "js-ts",
  );
  if (params.files.length === 0 || eligibleDefinitions.length === 0) {
    return [];
  }

  const targets = collectEligibleTargets(eligibleDefinitions);
  if (targets.length === 0) {
    return [];
  }

  // Cold summary builds should stay responsive. Larger repositories can still
  // resolve text fallback edges lazily through repo_symbol_graph /
  // repo_symbol_references without paying this full precompute cost upfront.
  if (
    !shouldPrecomputeLightweightTextReferenceEdges({
      fileCount: params.files.length,
      targetCount: targets.length,
    })
  ) {
    return [];
  }

  const definitionIndex = new Map(
    params.definitions.map((definition) => [
      createDefinitionLookupKey({
        path: definition.path,
        line: definition.line,
        kind: definition.kind,
        name: definition.name,
      }),
      definition,
    ]),
  );
  const edgesByKey = new Map<string, RepositorySymbolReferenceEdgeEntry>();
  const semanticOccurrenceKeys = new Set(
    params.referenceEdges
      .filter((edge) => edge.source === "semantic")
      .map(createReferenceEdgeOccurrenceLookupKey),
  );
  const scopedFilesByKey = new Map<string, readonly FileEntry[]>();
  const rawFileContentByPath = new Map<string, Promise<string | null>>();
  const fileSearchTextByPath = new Map<string, Promise<string | null>>();
  const projectRoots = getRepositoryProjectRootsBySpecificity(params.projects);
  const filePathSet = new Set(params.files.map((file) => file.path));
  const pythonImportSourcePathResolver = createPythonImportSourcePathResolver({
    workspaceRoot: params.workspaceRoot,
    fileSet: filePathSet,
    projects: params.projects,
    projectRoots,
  });
  const javaTypeSearchInfoByPath = new Map<
    string,
    Promise<JavaTypeCandidateSearchInfo | null>
  >();
  const goSearchInfoByPath = new Map<string, Promise<GoCandidateSearchInfo | null>>();
  const goModulePathByRoot = new Map<string, Promise<string | null>>();
  const compatibleDefinitionKeysByPathCache = new Map<
    string,
    Promise<ReadonlyMap<string, ReadonlySet<string>>>
  >();
  const preparedTargets: PreparedLightweightTextEdgeTarget[] = [];

  for (const target of targets) {
    const rootScopedFiles = resolveScopedFilesForTarget(
      params.files,
      target,
      scopedFilesByKey,
    );
    if (rootScopedFiles.length === 0) {
      continue;
    }

    const resolvedCandidateFiles = await resolveCandidateFilesForTarget({
      workspaceRoot: params.workspaceRoot,
      files: rootScopedFiles,
      projects: params.projects,
      projectRoots,
      target,
      rawFileContentByPath,
      fileSearchTextByPath,
      javaTypeSearchInfoByPath,
      goSearchInfoByPath,
      goModulePathByRoot,
      compatibleDefinitionKeysByPathCache,
      pythonImportSourcePathResolver,
    });
    if (resolvedCandidateFiles.candidateFiles.length === 0) {
      continue;
    }

    const definitionPaths = new Set(
      target.candidateDefinitions.map((definition) => definition.path),
    );
    const nonDefinitionCandidateFileCount = resolvedCandidateFiles.candidateFiles.reduce(
      (count, file) => count + (definitionPaths.has(file.path) ? 0 : 1),
      0,
    );
    preparedTargets.push({
      target,
      candidateFiles: resolvedCandidateFiles.candidateFiles,
      minimumRetainedCandidateFileCount:
        resolvedCandidateFiles.minimumRetainedCandidateFileCount,
      minimumCompatibleReferenceFileCount:
        resolvedCandidateFiles.minimumCompatibleReferenceFileCount,
      nonDefinitionCandidateFileCount,
    });
  }

  const prioritizedTargets = selectPreparedTargetsForPrecompute(preparedTargets);

  for (const preparedTarget of prioritizedTargets) {
    const { target, candidateFiles } = preparedTarget;
    const edgeLimit = Math.max(
      MIN_PRECOMPUTED_EDGE_LIMIT,
      candidateFiles.length * EDGE_LIMIT_PER_FILE,
    );
    const graph = await loadRepositorySymbolGraph({
      workspaceRoot: params.workspaceRoot,
      name: target.name,
      kind: target.kind,
      family: target.family,
      root: target.definition.root ?? undefined,
      limit: edgeLimit,
      projectLimit: edgeLimit,
      edgeLimit,
      files: candidateFiles,
      projects: params.projects,
      definitions: target.candidateDefinitions,
      referenceEdges: params.referenceEdges,
    });
    if (
      !graph.found ||
      graph.hiddenEdgeCount > 0 ||
      graph.edges.length === 0 ||
      !graph.definitions.some(
        (definition) =>
          definition.path === target.definition.path &&
          definition.line === target.definition.line &&
          definition.kind === target.definition.kind &&
          definition.name === target.definition.name,
      )
    ) {
      continue;
    }

    for (const edge of graph.edges) {
      if (edge.source !== "text") {
        continue;
      }

      const definition = definitionIndex.get(
        createDefinitionLookupKey({
          path: edge.definitionPath,
          line: edge.definitionLine,
          kind: edge.definitionKind,
          name: edge.definitionName,
        }),
      );
      if (
        !definition ||
        definition.path !== target.definition.path ||
        definition.line !== target.definition.line ||
        definition.kind !== target.definition.kind ||
        definition.name !== target.definition.name ||
        definition.family !== target.family
      ) {
        continue;
      }

      const storedEdge = Object.freeze<RepositorySymbolReferenceEdgeEntry>({
        definitionName: edge.definitionName,
        definitionKind: edge.definitionKind,
        definitionPath: edge.definitionPath,
        definitionLine: edge.definitionLine,
        referencePath: edge.referencePath,
        referenceLine: edge.referenceLine,
        referenceColumn: edge.referenceColumn,
        usageKind: edge.usageKind,
        family: definition.family,
        root: definition.root,
        source: "text",
        resolutionKind: edge.resolutionKind ?? null,
        resolutionDetail: edge.resolutionDetail ?? null,
      });
      if (semanticOccurrenceKeys.has(createReferenceEdgeOccurrenceLookupKey(storedEdge))) {
        continue;
      }
      const key = createReferenceEdgeLookupKey(storedEdge);
      const existing = edgesByKey.get(key);
      if (!existing || existing.source === "text") {
        edgesByKey.set(key, storedEdge);
      }
    }
  }

  return Object.freeze([...edgesByKey.values()].sort(compareReferenceEdges));
}

export function mergeRepositorySymbolReferenceEdges(
  ...groups: readonly (readonly RepositorySymbolReferenceEdgeEntry[])[]
): readonly RepositorySymbolReferenceEdgeEntry[] {
  const edgesByKey = new Map<string, RepositorySymbolReferenceEdgeEntry>();

  for (const group of groups) {
    for (const edge of group) {
      const key = createReferenceEdgeLookupKey(edge);
      const existing = edgesByKey.get(key);
      if (!existing || (existing.source === "text" && edge.source === "semantic")) {
        edgesByKey.set(key, edge);
      }
    }
  }

  return Object.freeze([...edgesByKey.values()].sort(compareReferenceEdges));
}

function collectEligibleTargets(
  definitions: readonly RepositorySymbolDefinitionEntry[],
): readonly LightweightTextEdgeTarget[] {
  const definitionsByKey = new Map<string, RepositorySymbolDefinitionEntry[]>();

  for (const definition of definitions) {
    if (definition.family === null || definition.family === "js-ts" || !definition.root) {
      continue;
    }

    const groupKey = createDefinitionGroupKey(definition);
    const group = definitionsByKey.get(groupKey) ?? [];
    group.push(definition);
    definitionsByKey.set(groupKey, group);
  }

  const targets: LightweightTextEdgeTarget[] = [];
  for (const group of definitionsByKey.values()) {
    if (group.length === 1) {
      const [definition] = group;
      targets.push({
        family: definition!.family!,
        kind: definition!.kind,
        name: definition!.name,
        definition: definition!,
        candidateDefinitions: Object.freeze([definition!]),
      });
      continue;
    }

    for (const definition of group) {
      targets.push({
        family: definition.family!,
        kind: definition.kind,
        name: definition.name,
        definition,
        candidateDefinitions: Object.freeze([...group]),
      });
    }
  }

  return Object.freeze(targets.sort(compareTargets));
}

function createDefinitionGroupKey(
  definition: RepositorySymbolDefinitionEntry,
): string {
  return [
    definition.family ?? "",
    definition.kind,
    definition.name,
    definition.root ?? "",
  ].join("\0");
}

function createDefinitionLookupKey(params: {
  path: string;
  line: number;
  kind: RepositorySymbolDefinitionEntry["kind"];
  name: string;
}): string {
  return [params.path, params.line, params.kind, params.name].join("\0");
}

function createCompatibleDefinitionLookupKey(params: {
  path: string;
  line: number;
  kind: RepositorySymbolDefinitionEntry["kind"];
  name: string;
}): string {
  return `${params.path}:${params.line}:${params.kind}:${params.name}`;
}

function createReferenceEdgeLookupKey(
  edge: RepositorySymbolReferenceEdgeEntry,
): string {
  return [
    edge.definitionPath,
    edge.definitionLine,
    edge.definitionKind,
    edge.definitionName,
    edge.referencePath,
    edge.referenceLine,
    edge.referenceColumn,
    edge.usageKind,
  ].join("\0");
}

function createReferenceEdgeOccurrenceLookupKey(
  edge: RepositorySymbolReferenceEdgeEntry,
): string {
  return [
    edge.definitionPath,
    edge.definitionLine,
    edge.definitionKind,
    edge.definitionName,
    edge.referencePath,
    edge.referenceLine,
    edge.usageKind,
  ].join("\0");
}

function compareTargets(
  left: LightweightTextEdgeTarget,
  right: LightweightTextEdgeTarget,
): number {
  const familyDifference = left.family.localeCompare(right.family);
  if (familyDifference !== 0) {
    return familyDifference;
  }

  const scopeDifference = (left.definition.root ?? "").localeCompare(
    right.definition.root ?? "",
  );
  if (scopeDifference !== 0) {
    return scopeDifference;
  }

  const pathDifference = left.definition.path.localeCompare(right.definition.path);
  if (pathDifference !== 0) {
    return pathDifference;
  }

  const nameDifference = left.name.localeCompare(right.name);
  if (nameDifference !== 0) {
    return nameDifference;
  }

  return left.kind.localeCompare(right.kind);
}

function compareReferenceEdges(
  left: RepositorySymbolReferenceEdgeEntry,
  right: RepositorySymbolReferenceEdgeEntry,
): number {
  const definitionNameDifference = left.definitionName.localeCompare(
    right.definitionName,
  );
  if (definitionNameDifference !== 0) {
    return definitionNameDifference;
  }

  const definitionKindDifference = left.definitionKind.localeCompare(
    right.definitionKind,
  );
  if (definitionKindDifference !== 0) {
    return definitionKindDifference;
  }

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

  return left.usageKind.localeCompare(right.usageKind);
}

function comparePreparedTargets(
  left: PreparedLightweightTextEdgeTarget,
  right: PreparedLightweightTextEdgeTarget,
): number {
  const leftHasExternalCandidates =
    left.nonDefinitionCandidateFileCount > 0 ? 0 : 1;
  const rightHasExternalCandidates =
    right.nonDefinitionCandidateFileCount > 0 ? 0 : 1;
  const externalCandidateDifference =
    leftHasExternalCandidates - rightHasExternalCandidates;
  if (externalCandidateDifference !== 0) {
    return externalCandidateDifference;
  }

  const multiDefinitionDifference =
    right.target.candidateDefinitions.length -
    left.target.candidateDefinitions.length;
  if (multiDefinitionDifference !== 0) {
    return multiDefinitionDifference;
  }

  const compatibleReferenceDifference =
    right.minimumCompatibleReferenceFileCount -
    left.minimumCompatibleReferenceFileCount;
  if (compatibleReferenceDifference !== 0) {
    return compatibleReferenceDifference;
  }

  const nonDefinitionCountDifference =
    left.nonDefinitionCandidateFileCount - right.nonDefinitionCandidateFileCount;
  if (nonDefinitionCountDifference !== 0) {
    return nonDefinitionCountDifference;
  }

  const candidateFileCountDifference =
    left.candidateFiles.length - right.candidateFiles.length;
  if (candidateFileCountDifference !== 0) {
    return candidateFileCountDifference;
  }

  return compareTargets(left.target, right.target);
}

function selectPreparedTargetsForPrecompute(
  preparedTargets: readonly PreparedLightweightTextEdgeTarget[],
): readonly PreparedLightweightTextEdgeTarget[] {
  if (preparedTargets.length <= 1) {
    return preparedTargets;
  }

  const sortedTargets = [...preparedTargets].sort(comparePreparedTargets);
  const totalCandidateFileBudget =
    resolveMaxPrecomputedTextEdgeTotalCandidateFiles();
  const totalUniqueCandidateFileCount = countUniqueCandidateFiles(sortedTargets);
  if (totalUniqueCandidateFileCount <= totalCandidateFileBudget) {
    return Object.freeze(sortedTargets);
  }

  const selectedTargets: PreparedLightweightTextEdgeTarget[] = [];
  const selectedCandidateFilePaths = new Set<string>();
  let remainingBudget = totalCandidateFileBudget;

  for (const [index, preparedTarget] of sortedTargets.entries()) {
    if (remainingBudget <= 0 && preparedTarget.minimumRetainedCandidateFileCount > 0) {
      break;
    }

    const remainingTargetCount = sortedTargets.length - index;
    const fairShare = Math.max(1, Math.floor(remainingBudget / remainingTargetCount));
    const minimumRetainedCandidateFileCount = Math.min(
      preparedTarget.candidateFiles.length,
      preparedTarget.minimumRetainedCandidateFileCount,
    );
    const minimumRetainedAdditionalFileCount = countAdditionalCandidateFilesForPrefix({
      candidateFiles: preparedTarget.candidateFiles,
      retainedCandidateFileCount: minimumRetainedCandidateFileCount,
      selectedCandidateFilePaths,
    });
    let additionalFileBudget = Math.max(
      fairShare,
      minimumRetainedAdditionalFileCount,
    );
    if (additionalFileBudget > remainingBudget) {
      if (remainingBudget < minimumRetainedAdditionalFileCount) {
        continue;
      }
      additionalFileBudget = remainingBudget;
    }
    const candidateFileCount = resolveCandidateFileCountForAdditionalBudget({
      candidateFiles: preparedTarget.candidateFiles,
      selectedCandidateFilePaths,
      minimumRetainedCandidateFileCount,
      additionalFileBudget,
    });
    if (candidateFileCount < minimumRetainedCandidateFileCount) {
      continue;
    }
    if (candidateFileCount <= 0) {
      continue;
    }

    const trimmedPreparedTarget = trimPreparedTargetCandidateFiles(
      preparedTarget,
      candidateFileCount,
    );
    selectedTargets.push(trimmedPreparedTarget);
    for (const file of trimmedPreparedTarget.candidateFiles) {
      selectedCandidateFilePaths.add(file.path);
    }
    remainingBudget = Math.max(
      0,
      totalCandidateFileBudget - selectedCandidateFilePaths.size,
    );
  }

  return Object.freeze(selectedTargets);
}

function trimPreparedTargetCandidateFiles(
  preparedTarget: PreparedLightweightTextEdgeTarget,
  candidateFileCount: number,
): PreparedLightweightTextEdgeTarget {
  const candidateFiles = Object.freeze(
    preparedTarget.candidateFiles.slice(0, candidateFileCount),
  );
  const definitionPaths = new Set(
    preparedTarget.target.candidateDefinitions.map((definition) => definition.path),
  );
  const nonDefinitionCandidateFileCount = candidateFiles.reduce(
    (count, file) => count + (definitionPaths.has(file.path) ? 0 : 1),
    0,
  );
  return Object.freeze({
    target: preparedTarget.target,
    candidateFiles,
    minimumRetainedCandidateFileCount: Math.min(
      preparedTarget.minimumRetainedCandidateFileCount,
      candidateFiles.length,
    ),
    minimumCompatibleReferenceFileCount: Math.min(
      preparedTarget.minimumCompatibleReferenceFileCount,
      Math.max(
        0,
        candidateFiles.length -
          preparedTarget.target.candidateDefinitions.length,
      ),
    ),
    nonDefinitionCandidateFileCount,
  });
}

function countUniqueCandidateFiles(
  preparedTargets: readonly PreparedLightweightTextEdgeTarget[],
): number {
  const uniquePaths = new Set<string>();
  for (const preparedTarget of preparedTargets) {
    for (const file of preparedTarget.candidateFiles) {
      uniquePaths.add(file.path);
    }
  }
  return uniquePaths.size;
}

function countAdditionalCandidateFilesForPrefix(params: {
  candidateFiles: readonly FileEntry[];
  retainedCandidateFileCount: number;
  selectedCandidateFilePaths: ReadonlySet<string>;
}): number {
  const additionalPaths = new Set<string>();
  for (const file of params.candidateFiles.slice(0, params.retainedCandidateFileCount)) {
    if (!params.selectedCandidateFilePaths.has(file.path)) {
      additionalPaths.add(file.path);
    }
  }
  return additionalPaths.size;
}

function resolveCandidateFileCountForAdditionalBudget(params: {
  candidateFiles: readonly FileEntry[];
  selectedCandidateFilePaths: ReadonlySet<string>;
  minimumRetainedCandidateFileCount: number;
  additionalFileBudget: number;
}): number {
  let additionalFileCount = 0;
  let retainedCandidateFileCount = 0;

  for (const file of params.candidateFiles) {
    const addsNewFile = !params.selectedCandidateFilePaths.has(file.path);
    if (addsNewFile && additionalFileCount >= params.additionalFileBudget) {
      break;
    }

    retainedCandidateFileCount += 1;
    if (addsNewFile) {
      additionalFileCount += 1;
    }
  }

  return Math.max(
    0,
    Math.min(
      params.candidateFiles.length,
      Math.max(retainedCandidateFileCount, params.minimumRetainedCandidateFileCount),
    ),
  );
}

function resolveScopedFilesForTarget(
  files: readonly FileEntry[],
  target: LightweightTextEdgeTarget,
  cache: Map<string, readonly FileEntry[]>,
): readonly FileEntry[] {
  const cacheKey = [target.family, target.definition.root ?? ""].join("\0");
  const cached = cache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const root = target.definition.root;
  if (!root) {
    cache.set(cacheKey, Object.freeze([]));
    return [];
  }

  const scopedFiles = Object.freeze(
    files.filter(
      (file) =>
        isPathWithinRepositoryProjectRoot(file.path, root) &&
        inferProjectFamilyFromExtension(file.extension) === target.family,
    ),
  );
  cache.set(cacheKey, scopedFiles);
  return scopedFiles;
}

async function resolveCandidateFilesForTarget(params: {
  workspaceRoot: string;
  files: readonly FileEntry[];
  projects: readonly RepositoryProjectSignal[];
  projectRoots: readonly string[];
  target: LightweightTextEdgeTarget;
  rawFileContentByPath: Map<string, Promise<string | null>>;
  fileSearchTextByPath: Map<string, Promise<string | null>>;
  javaTypeSearchInfoByPath: Map<
    string,
    Promise<JavaTypeCandidateSearchInfo | null>
  >;
  goSearchInfoByPath: Map<string, Promise<GoCandidateSearchInfo | null>>;
  goModulePathByRoot: Map<string, Promise<string | null>>;
  compatibleDefinitionKeysByPathCache: Map<
    string,
    Promise<ReadonlyMap<string, ReadonlySet<string>>>
  >;
  pythonImportSourcePathResolver: PythonImportSourcePathResolver;
}): Promise<ResolvedLightweightTargetCandidateFiles> {
  const definitionPaths = new Set(
    params.target.candidateDefinitions.map((definition) => definition.path),
  );
  const targetDefinitionKey = createCompatibleDefinitionLookupKey({
    path: params.target.definition.path,
    line: params.target.definition.line,
    kind: params.target.definition.kind,
    name: params.target.definition.name,
  });
  const maxContentScanFilesPerTarget =
    resolveMaxPrecomputedTextEdgeContentScanFilesPerTarget();
  const maxFilesPerTarget = resolveMaxPrecomputedTextEdgeFilesPerTarget();
  let compatibleDefinitionKeysByPath =
    params.files.length > maxContentScanFilesPerTarget
      ? await loadCompatibleDefinitionKeysByPathForTarget({
          workspaceRoot: params.workspaceRoot,
          files: params.files,
          projects: params.projects,
          projectRoots: params.projectRoots,
          target: params.target,
          cache: params.compatibleDefinitionKeysByPathCache,
        })
      : null;
  if (params.files.length <= maxFilesPerTarget) {
    if (
      !compatibleDefinitionKeysByPath &&
      params.target.candidateDefinitions.length > 1
    ) {
      compatibleDefinitionKeysByPath =
        await loadCompatibleDefinitionKeysByPathForTarget({
          workspaceRoot: params.workspaceRoot,
          files: params.files,
          projects: params.projects,
          projectRoots: params.projectRoots,
          target: params.target,
          cache: params.compatibleDefinitionKeysByPathCache,
        });
    }
    const candidateFiles = prioritizeCandidateFilesForPrecompute({
      candidateFiles: params.files,
      candidateDefinitions: params.target.candidateDefinitions,
      definitionPaths,
      targetDefinitionKey,
      compatibleDefinitionKeysByPath,
    });
    return {
      candidateFiles,
      ...resolveMinimumRetainedCandidateFileStats({
        candidateFiles,
        candidateDefinitions: params.target.candidateDefinitions,
        targetDefinitionKey,
        compatibleDefinitionKeysByPath,
      }),
    };
  }
  const filesToInspect = selectFilesForCandidateContentScan({
    files: params.files,
    candidateDefinitions: params.target.candidateDefinitions,
    definitionPaths,
    targetDefinitionKey,
    compatibleDefinitionKeysByPath,
  });
  if (filesToInspect.length === 0) {
    return {
      candidateFiles: Object.freeze([]),
      minimumRetainedCandidateFileCount: 0,
      minimumCompatibleReferenceFileCount: 0,
    };
  }
  const filePathSet = new Set(params.files.map((file) => file.path));
  const namePattern = createSymbolNamePattern(params.target.name);
  const pythonTargetInfo = resolvePythonTargetInfo(params.target);
  const rustTargetInfo = resolveRustTargetInfo(params.target);
  const javaTypeTargetInfo = await resolveJavaTypeTargetInfo({
    files: params.files,
    target: params.target,
    rawFileContentByPath: params.rawFileContentByPath,
    fileSearchTextByPath: params.fileSearchTextByPath,
    javaTypeSearchInfoByPath: params.javaTypeSearchInfoByPath,
  });
  const javaMemberTargetInfo = await resolveJavaMemberTargetInfo({
    files: params.files,
    target: params.target,
    rawFileContentByPath: params.rawFileContentByPath,
    fileSearchTextByPath: params.fileSearchTextByPath,
    javaTypeSearchInfoByPath: params.javaTypeSearchInfoByPath,
  });
  const goTargetInfo = await resolveGoTargetInfo({
    files: params.files,
    target: params.target,
    rawFileContentByPath: params.rawFileContentByPath,
    goSearchInfoByPath: params.goSearchInfoByPath,
    goModulePathByRoot: params.goModulePathByRoot,
  });
  const candidateFiles: FileEntry[] = [];

  for (const file of filesToInspect) {
    if (definitionPaths.has(file.path)) {
      candidateFiles.push(file);
      continue;
    }

    const content = await loadCandidateFileContent(
      file,
      params.target.family,
      params.fileSearchTextByPath,
    );
    if (content === null) {
      continue;
    }
    const hasDirectNameMatch = namePattern.test(content);
    let hasCompatibleAliasReference =
      compatibleDefinitionKeysByPath?.get(file.path)?.has(targetDefinitionKey) ?? false;
    if (!hasDirectNameMatch) {
      const compatibleDefinitionKeyMap =
        compatibleDefinitionKeysByPath ??
        (await loadCompatibleDefinitionKeysByPathForTarget({
          workspaceRoot: params.workspaceRoot,
          files: params.files,
          projects: params.projects,
          projectRoots: params.projectRoots,
          target: params.target,
          cache: params.compatibleDefinitionKeysByPathCache,
        }));
      hasCompatibleAliasReference =
        compatibleDefinitionKeyMap.get(file.path)?.has(targetDefinitionKey) ?? false;
      if (!hasCompatibleAliasReference) {
        continue;
      }
    }

    if (
      pythonTargetInfo &&
      !hasCompatibleAliasReference &&
      !(await isCompatiblePythonCandidateFile({
        file,
        targetInfo: pythonTargetInfo,
        rawFileContentByPath: params.rawFileContentByPath,
        resolveSourcePath: params.pythonImportSourcePathResolver,
      }))
    ) {
      continue;
    }

    if (
      rustTargetInfo &&
      !hasCompatibleAliasReference &&
      !isCompatibleRustCandidateFile({
        filePath: file.path,
        content,
        targetInfo: rustTargetInfo,
      })
    ) {
      continue;
    }

    if (
      javaTypeTargetInfo &&
      !(await isCompatibleJavaTypeCandidateFile({
        file,
        content,
        targetInfo: javaTypeTargetInfo,
        fileSearchTextByPath: params.fileSearchTextByPath,
        javaTypeSearchInfoByPath: params.javaTypeSearchInfoByPath,
      }))
    ) {
      continue;
    }

    if (
      javaMemberTargetInfo &&
      !(await isCompatibleJavaMemberCandidateFile({
        file,
        content,
        targetInfo: javaMemberTargetInfo,
        fileSearchTextByPath: params.fileSearchTextByPath,
        javaTypeSearchInfoByPath: params.javaTypeSearchInfoByPath,
      }))
    ) {
      continue;
    }

    if (
      goTargetInfo &&
      !(await isCompatibleGoCandidateFile({
        file,
        targetInfo: goTargetInfo,
        rawFileContentByPath: params.rawFileContentByPath,
        goSearchInfoByPath: params.goSearchInfoByPath,
      }))
    ) {
      continue;
    }

    if (
      definitionPaths.has(file.path) ||
      hasDirectNameMatch ||
      hasCompatibleAliasReference
    ) {
      candidateFiles.push(file);
    }
  }

  if (candidateFiles.length > maxFilesPerTarget && !compatibleDefinitionKeysByPath) {
    compatibleDefinitionKeysByPath =
      await loadCompatibleDefinitionKeysByPathForTarget({
        workspaceRoot: params.workspaceRoot,
        files: params.files,
        projects: params.projects,
        projectRoots: params.projectRoots,
        target: params.target,
        cache: params.compatibleDefinitionKeysByPathCache,
      });
  }

  const selectedCandidateFiles = selectCandidateFilesForPrecompute({
    candidateFiles,
    candidateDefinitions: params.target.candidateDefinitions,
    definitionPaths,
    targetDefinitionKey,
    compatibleDefinitionKeysByPath,
  });
  return {
    candidateFiles: selectedCandidateFiles,
    ...resolveMinimumRetainedCandidateFileStats({
      candidateFiles: selectedCandidateFiles,
      candidateDefinitions: params.target.candidateDefinitions,
      targetDefinitionKey,
      compatibleDefinitionKeysByPath,
    }),
  };
}

function selectFilesForCandidateContentScan(params: {
  files: readonly FileEntry[];
  candidateDefinitions: readonly RepositorySymbolDefinitionEntry[];
  definitionPaths: ReadonlySet<string>;
  targetDefinitionKey: string;
  compatibleDefinitionKeysByPath:
    | ReadonlyMap<string, ReadonlySet<string>>
    | null;
}): readonly FileEntry[] {
  const maxContentScanFilesPerTarget =
    resolveMaxPrecomputedTextEdgeContentScanFilesPerTarget();
  const prioritizedFiles = prioritizeCandidateFilesForPrecompute({
    candidateFiles: params.files,
    candidateDefinitions: params.candidateDefinitions,
    definitionPaths: params.definitionPaths,
    targetDefinitionKey: params.targetDefinitionKey,
    compatibleDefinitionKeysByPath: params.compatibleDefinitionKeysByPath,
  }).slice(0, maxContentScanFilesPerTarget);

  return Object.freeze(prioritizedFiles);
}

function selectCandidateFilesForPrecompute(params: {
  candidateFiles: readonly FileEntry[];
  candidateDefinitions: readonly RepositorySymbolDefinitionEntry[];
  definitionPaths: ReadonlySet<string>;
  targetDefinitionKey: string;
  compatibleDefinitionKeysByPath:
    | ReadonlyMap<string, ReadonlySet<string>>
    | null;
}): readonly FileEntry[] {
  const prioritizedFiles = prioritizeCandidateFilesForPrecompute({
    candidateFiles: params.candidateFiles,
    candidateDefinitions: params.candidateDefinitions,
    definitionPaths: params.definitionPaths,
    targetDefinitionKey: params.targetDefinitionKey,
    compatibleDefinitionKeysByPath: params.compatibleDefinitionKeysByPath,
  });
  const maxFilesPerTarget = resolveMaxPrecomputedTextEdgeFilesPerTarget();
  if (prioritizedFiles.length <= maxFilesPerTarget) {
    return prioritizedFiles;
  }

  return Object.freeze(
    prioritizedFiles.slice(0, maxFilesPerTarget),
  );
}

function prioritizeCandidateFilesForPrecompute(params: {
  candidateFiles: readonly FileEntry[];
  candidateDefinitions: readonly RepositorySymbolDefinitionEntry[];
  definitionPaths: ReadonlySet<string>;
  targetDefinitionKey: string;
  compatibleDefinitionKeysByPath:
    | ReadonlyMap<string, ReadonlySet<string>>
    | null;
}): readonly FileEntry[] {
  const definitionDirectories = params.candidateDefinitions.map((definition) =>
    dirname(definition.path).replace(/\\/g, "/"),
  );
  const requiredDefinitionPaths = resolveRequiredDefinitionPathsForTarget({
    files: params.candidateFiles,
    candidateDefinitions: params.candidateDefinitions,
    targetDefinitionKey: params.targetDefinitionKey,
    compatibleDefinitionKeysByPath: params.compatibleDefinitionKeysByPath,
  });
  return Object.freeze(
    params.candidateFiles
      .map((file) =>
        Object.freeze({
          file,
          isRequiredDefinition: requiredDefinitionPaths.has(file.path),
          isDefinition: params.definitionPaths.has(file.path),
          hasCompatibleAliasReference:
            params.compatibleDefinitionKeysByPath
              ?.get(file.path)
              ?.has(params.targetDefinitionKey) ?? false,
          pathProximityScore: scoreCandidateFilePathProximity(
            file.path,
            definitionDirectories,
          ),
        }),
      )
      .sort(compareCandidateContentScanFiles)
      .map((entry) => entry.file),
  );
}

function compareCandidateContentScanFiles(
  left: {
    file: FileEntry;
    isRequiredDefinition: boolean;
    isDefinition: boolean;
    hasCompatibleAliasReference: boolean;
    pathProximityScore: number;
  },
  right: {
    file: FileEntry;
    isRequiredDefinition: boolean;
    isDefinition: boolean;
    hasCompatibleAliasReference: boolean;
    pathProximityScore: number;
  },
): number {
  const requiredDefinitionDifference =
    Number(right.isRequiredDefinition) - Number(left.isRequiredDefinition);
  if (requiredDefinitionDifference !== 0) {
    return requiredDefinitionDifference;
  }

  const aliasDifference =
    Number(right.hasCompatibleAliasReference) -
    Number(left.hasCompatibleAliasReference);
  if (aliasDifference !== 0) {
    return aliasDifference;
  }

  const definitionDifference = Number(right.isDefinition) - Number(left.isDefinition);
  if (definitionDifference !== 0) {
    return definitionDifference;
  }

  const proximityDifference = right.pathProximityScore - left.pathProximityScore;
  if (proximityDifference !== 0) {
    return proximityDifference;
  }

  return left.file.path.localeCompare(right.file.path);
}

function resolveRequiredDefinitionPathsForTarget(params: {
  files: readonly FileEntry[];
  candidateDefinitions: readonly RepositorySymbolDefinitionEntry[];
  targetDefinitionKey: string;
  compatibleDefinitionKeysByPath:
    | ReadonlyMap<string, ReadonlySet<string>>
    | null;
}): ReadonlySet<string> {
  const definitionPathByKey = new Map(
    params.candidateDefinitions.map((definition) => [
      createCompatibleDefinitionLookupKey({
        path: definition.path,
        line: definition.line,
        kind: definition.kind,
        name: definition.name,
      }),
      definition.path,
    ]),
  );
  const requiredDefinitionKeys = new Set<string>([params.targetDefinitionKey]);
  if (params.compatibleDefinitionKeysByPath) {
    for (const file of params.files) {
      const compatibleDefinitionKeys =
        params.compatibleDefinitionKeysByPath.get(file.path);
      if (
        !compatibleDefinitionKeys ||
        !compatibleDefinitionKeys.has(params.targetDefinitionKey)
      ) {
        continue;
      }

      for (const definitionKey of compatibleDefinitionKeys) {
        requiredDefinitionKeys.add(definitionKey);
      }
    }
  }

  return Object.freeze(
    new Set(
      [...requiredDefinitionKeys]
        .map((definitionKey) => definitionPathByKey.get(definitionKey) ?? null)
        .filter((path): path is string => path !== null),
    ),
  );
}

function resolveMinimumRetainedCandidateFileStats(params: {
  candidateFiles: readonly FileEntry[];
  candidateDefinitions: readonly RepositorySymbolDefinitionEntry[];
  targetDefinitionKey: string;
  compatibleDefinitionKeysByPath:
    | ReadonlyMap<string, ReadonlySet<string>>
    | null;
}): {
  minimumRetainedCandidateFileCount: number;
  minimumCompatibleReferenceFileCount: number;
} {
  if (params.candidateFiles.length === 0) {
    return {
      minimumRetainedCandidateFileCount: 0,
      minimumCompatibleReferenceFileCount: 0,
    };
  }

  const requiredDefinitionPaths = resolveRequiredDefinitionPathsForTarget({
    files: params.candidateFiles,
    candidateDefinitions: params.candidateDefinitions,
    targetDefinitionKey: params.targetDefinitionKey,
    compatibleDefinitionKeysByPath: params.compatibleDefinitionKeysByPath,
  });
  let minimumRetainedCandidateFileCount = 0;
  let minimumCompatibleReferenceFileCount = 0;
  for (const file of params.candidateFiles) {
    const isRequiredDefinition = requiredDefinitionPaths.has(file.path);
    const isCompatibleReference =
      params.compatibleDefinitionKeysByPath
        ?.get(file.path)
        ?.has(params.targetDefinitionKey) ?? false;
    if (isRequiredDefinition || isCompatibleReference) {
      minimumRetainedCandidateFileCount += 1;
    }
    if (!isRequiredDefinition && isCompatibleReference) {
      minimumCompatibleReferenceFileCount += 1;
    }
  }
  return {
    minimumRetainedCandidateFileCount,
    minimumCompatibleReferenceFileCount,
  };
}

function resolveMaxPrecomputedTextEdgeTotalCandidateFiles(): number {
  const override = Number.parseInt(
    process.env.AUTOCODE_TEXT_EDGE_TOTAL_CANDIDATE_FILES ?? "",
    10,
  );
  if (Number.isInteger(override) && override > 0) {
    return override;
  }

  return DEFAULT_MAX_PRECOMPUTED_TEXT_EDGE_TOTAL_CANDIDATE_FILES;
}

function resolveMaxPrecomputedTextEdgeFileTargetProduct(): number {
  const override = Number.parseInt(
    process.env.AUTOCODE_TEXT_EDGE_FILE_TARGET_PRODUCT ?? "",
    10,
  );
  if (Number.isInteger(override) && override > 0) {
    return override;
  }

  return MAX_PRECOMPUTED_TEXT_EDGE_FILE_TARGET_PRODUCT;
}

function resolveMaxPrecomputedTextEdgeTargetCount(): number {
  const override = Number.parseInt(
    process.env.AUTOCODE_TEXT_EDGE_TARGET_COUNT ?? "",
    10,
  );
  if (Number.isInteger(override) && override > 0) {
    return override;
  }

  return MAX_PRECOMPUTED_TEXT_EDGE_TARGETS;
}

function resolveMaxPrecomputedTextEdgeFilesPerTarget(): number {
  const override = Number.parseInt(
    process.env.AUTOCODE_TEXT_EDGE_FILES_PER_TARGET ?? "",
    10,
  );
  if (Number.isInteger(override) && override > 0) {
    return override;
  }

  return MAX_PRECOMPUTED_TEXT_EDGE_FILES_PER_TARGET;
}

function resolveMaxPrecomputedTextEdgeContentScanFilesPerTarget(): number {
  const override = Number.parseInt(
    process.env.AUTOCODE_TEXT_EDGE_CONTENT_SCAN_FILES_PER_TARGET ?? "",
    10,
  );
  if (Number.isInteger(override) && override > 0) {
    return override;
  }

  return MAX_PRECOMPUTED_TEXT_EDGE_CONTENT_SCAN_FILES_PER_TARGET;
}

function scoreCandidateFilePathProximity(
  filePath: string,
  definitionDirectories: readonly string[],
): number {
  const normalizedFileDirectory = dirname(filePath).replace(/\\/g, "/");
  let bestScore = 0;

  for (const definitionDirectory of definitionDirectories) {
    if (normalizedFileDirectory === definitionDirectory) {
      bestScore = Math.max(bestScore, 1000);
      continue;
    }

    if (
      normalizedFileDirectory.startsWith(`${definitionDirectory}/`) ||
      definitionDirectory.startsWith(`${normalizedFileDirectory}/`)
    ) {
      bestScore = Math.max(bestScore, 500);
    }

    const sharedSegmentCount = countSharedPathPrefixSegments(
      normalizedFileDirectory,
      definitionDirectory,
    );
    bestScore = Math.max(bestScore, sharedSegmentCount);
  }

  return bestScore;
}

function countSharedPathPrefixSegments(
  leftPath: string,
  rightPath: string,
): number {
  const leftSegments = leftPath.split("/").filter((segment) => segment.length > 0);
  const rightSegments = rightPath
    .split("/")
    .filter((segment) => segment.length > 0);
  const limit = Math.min(leftSegments.length, rightSegments.length);
  let count = 0;

  while (count < limit && leftSegments[count] === rightSegments[count]) {
    count += 1;
  }

  return count;
}

function inferProjectFamilyFromExtension(
  extension: string,
): LightweightTextEdgeTarget["family"] | null {
  switch (extension) {
    case ".py":
      return "python";
    case ".java":
      return "java";
    case ".go":
      return "go";
    case ".rs":
      return "rust";
    default:
      return null;
  }
}

function createSymbolNamePattern(name: string): RegExp {
  return new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(name)}(?![A-Za-z0-9_])`);
}

async function loadCandidateFileContent(
  file: FileEntry,
  family: LightweightTextEdgeTarget["family"],
  cache: Map<string, Promise<string | null>>,
): Promise<string | null> {
  const cached = cache.get(file.path);
  if (cached) {
    return cached;
  }

  const contentPromise = readFile(file.absolutePath, "utf8")
    .then((content) => sanitizeCandidateFileSearchText(content, family))
    .catch(() => null);
  cache.set(file.path, contentPromise);
  return contentPromise;
}

async function loadRawCandidateFileContent(
  file: FileEntry,
  cache: Map<string, Promise<string | null>>,
): Promise<string | null> {
  const cached = cache.get(file.path);
  if (cached) {
    return cached;
  }

  const contentPromise = readFile(file.absolutePath, "utf8").catch(() => null);
  cache.set(file.path, contentPromise);
  return contentPromise;
}

function sanitizeCandidateFileSearchText(
  content: string,
  family: LightweightTextEdgeTarget["family"],
): string {
  switch (family) {
    case "python":
      return content
        .replace(/#.*$/gm, "")
        .replace(/'''[\s\S]*?'''/g, "")
        .replace(/"""[\s\S]*?"""/g, "")
        .replace(/"(?:\\.|[^"\\\r\n])*"/g, "")
        .replace(/'(?:\\.|[^'\\\r\n])*'/g, "");
    case "java":
    case "go":
    case "rust":
      return content
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/.*$/gm, "")
        .replace(/"(?:\\.|[^"\\\r\n])*"/g, "")
        .replace(/'(?:\\.|[^'\\\r\n])*'/g, "")
        .replace(/`[\s\S]*?`/g, "");
    default:
      return content;
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function resolveJavaTypeTargetInfo(params: {
  files: readonly FileEntry[];
  target: LightweightTextEdgeTarget;
  rawFileContentByPath: Map<string, Promise<string | null>>;
  fileSearchTextByPath: Map<string, Promise<string | null>>;
  javaTypeSearchInfoByPath: Map<string, Promise<JavaTypeCandidateSearchInfo | null>>;
}): Promise<JavaTypeTargetInfo | null> {
  if (
    params.target.family !== "java" ||
    !isJavaTypeLikeKind(params.target.kind)
  ) {
    return null;
  }

  const definitionFile =
    params.files.find((file) => file.path === params.target.definition.path) ?? null;
  if (!definitionFile) {
    return null;
  }

  const definitionInfo = await loadJavaTypeCandidateSearchInfo({
    file: definitionFile,
    fileSearchTextByPath: params.fileSearchTextByPath,
    javaTypeSearchInfoByPath: params.javaTypeSearchInfoByPath,
  });
  return {
    packageName: definitionInfo?.packageName ?? null,
    typeName: params.target.name,
  };
}

async function resolveJavaMemberTargetInfo(params: {
  files: readonly FileEntry[];
  target: LightweightTextEdgeTarget;
  rawFileContentByPath: Map<string, Promise<string | null>>;
  fileSearchTextByPath: Map<string, Promise<string | null>>;
  javaTypeSearchInfoByPath: Map<string, Promise<JavaTypeCandidateSearchInfo | null>>;
}): Promise<JavaMemberTargetInfo | null> {
  if (
    params.target.family !== "java" ||
    !isJavaMemberLikeKind(params.target.kind)
  ) {
    return null;
  }

  const definitionFile =
    params.files.find((file) => file.path === params.target.definition.path) ?? null;
  if (!definitionFile) {
    return null;
  }

  const definitionInfo = await loadJavaTypeCandidateSearchInfo({
    file: definitionFile,
    fileSearchTextByPath: params.fileSearchTextByPath,
    javaTypeSearchInfoByPath: params.javaTypeSearchInfoByPath,
  });
  return {
    packageName: definitionInfo?.packageName ?? null,
    ownerTypeName: resolveJavaOwnerTypeNameFromPath(params.target.definition.path),
    memberName: params.target.name,
  };
}

function resolvePythonTargetInfo(
  target: LightweightTextEdgeTarget,
): PythonTargetInfo | null {
  if (target.family !== "python") {
    return null;
  }

  return {
    root: target.definition.root ?? null,
    definitionPath: target.definition.path,
    name: target.name,
  };
}

async function loadCompatibleDefinitionKeysByPathForTarget(params: {
  workspaceRoot: string;
  files: readonly FileEntry[];
  projects: readonly RepositoryProjectSignal[];
  projectRoots: readonly string[];
  target: LightweightTextEdgeTarget;
  cache: Map<string, Promise<ReadonlyMap<string, ReadonlySet<string>>>>;
}): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
  if (
    params.target.family !== "python" &&
    params.target.family !== "rust" &&
    params.target.family !== "java" &&
    params.target.family !== "go"
  ) {
    return EMPTY_COMPATIBLE_DEFINITION_KEYS_BY_PATH;
  }

  const cacheKey = createCompatibleDefinitionKeysByPathCacheKey(params.target);
  const cached = params.cache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const eligibleProjectRoots = params.target.definition.root
    ? new Set([params.target.definition.root])
    : null;
  const compatibleDefinitionKeysByPathPromise = (async () => {
    switch (params.target.family) {
      case "java":
        return (
          await buildJavaImportReferenceNamesByPath({
            files: params.files,
            matchedDefinitions: params.target.candidateDefinitions,
            normalizedPath: null,
            projectRoots: params.projectRoots,
            eligibleProjectRoots,
          })
        ).compatibleDefinitionKeysByPath;
      case "go":
        return (
          await buildGoImportReferenceNamesByPath({
            files: params.files,
            projects: params.projects,
            matchedDefinitions: params.target.candidateDefinitions,
            normalizedPath: null,
            projectRoots: params.projectRoots,
            eligibleProjectRoots,
          })
        ).compatibleDefinitionKeysByPath;
      case "python":
        return (
          await buildPythonAliasReferenceNamesByPath({
            workspaceRoot: params.workspaceRoot,
            files: params.files,
            projects: params.projects,
            matchedDefinitions: params.target.candidateDefinitions,
            normalizedPath: null,
            projectRoots: params.projectRoots,
            eligibleProjectRoots,
          })
        ).compatibleDefinitionKeysByPath;
      case "rust":
        return (
          await buildRustAliasReferenceNamesByPath({
            files: params.files,
            matchedDefinitions: params.target.candidateDefinitions,
            normalizedPath: null,
            projectRoots: params.projectRoots,
            eligibleProjectRoots,
          })
        ).compatibleDefinitionKeysByPath;
      default:
        return EMPTY_COMPATIBLE_DEFINITION_KEYS_BY_PATH;
    }
  })();
  params.cache.set(cacheKey, compatibleDefinitionKeysByPathPromise);
  return compatibleDefinitionKeysByPathPromise;
}

function createCompatibleDefinitionKeysByPathCacheKey(
  target: LightweightTextEdgeTarget,
): string {
  return [
    target.family,
    target.definition.root ?? "",
    ...target.candidateDefinitions
      .map((definition) =>
        createDefinitionLookupKey({
          path: definition.path,
          line: definition.line,
          kind: definition.kind,
          name: definition.name,
        }),
      )
      .sort(),
  ].join("\0");
}

function resolveRustTargetInfo(
  target: LightweightTextEdgeTarget,
): RustTargetInfo | null {
  if (target.family !== "rust") {
    return null;
  }

  const moduleSegments = getRustModuleSegmentsForFilePath(target.definition.path);
  if (!moduleSegments || moduleSegments.length === 0) {
    return null;
  }

  return {
    moduleSegments,
    name: target.name,
  };
}

async function resolveGoTargetInfo(params: {
  files: readonly FileEntry[];
  target: LightweightTextEdgeTarget;
  rawFileContentByPath: Map<string, Promise<string | null>>;
  goSearchInfoByPath: Map<string, Promise<GoCandidateSearchInfo | null>>;
  goModulePathByRoot: Map<string, Promise<string | null>>;
}): Promise<GoTargetInfo | null> {
  if (params.target.family !== "go") {
    return null;
  }

  const definitionFile =
    params.files.find((file) => file.path === params.target.definition.path) ?? null;
  if (!definitionFile) {
    return null;
  }

  const definitionInfo = await loadGoCandidateSearchInfo({
    file: definitionFile,
    rawFileContentByPath: params.rawFileContentByPath,
    goSearchInfoByPath: params.goSearchInfoByPath,
  });
  const importPathCandidates = new Set<string>();
  const root = params.target.definition.root;
  if (root) {
    const relativeDirectory = toRootRelativeDirectory(root, params.target.definition.path);
    if (relativeDirectory) {
      importPathCandidates.add(relativeDirectory);
      const moduleName = await loadGoModulePathForRoot({
        root,
        files: params.files,
        loadContent: (file) =>
          loadRawCandidateFileContent(file, params.rawFileContentByPath),
        cache: params.goModulePathByRoot,
      });
      if (moduleName) {
        importPathCandidates.add(`${moduleName}/${relativeDirectory}`);
      }
    }
  }

  return {
    packageName: definitionInfo?.packageName ?? null,
    importPathCandidates: Object.freeze(importPathCandidates),
  };
}

async function isCompatibleJavaTypeCandidateFile(params: {
  file: FileEntry;
  content: string;
  targetInfo: JavaTypeTargetInfo;
  fileSearchTextByPath: Map<string, Promise<string | null>>;
  javaTypeSearchInfoByPath: Map<string, Promise<JavaTypeCandidateSearchInfo | null>>;
}): Promise<boolean> {
  const fileInfo = await loadJavaTypeCandidateSearchInfo({
    file: params.file,
    fileSearchTextByPath: params.fileSearchTextByPath,
    javaTypeSearchInfoByPath: params.javaTypeSearchInfoByPath,
  });
  const targetPackageName = params.targetInfo.packageName;
  if ((fileInfo?.packageName ?? null) === targetPackageName) {
    return true;
  }

  if (!targetPackageName) {
    return false;
  }

  const qualifiedTypeName = `${targetPackageName}.${params.targetInfo.typeName}`;
  if (fileInfo?.importedTypes.has(qualifiedTypeName)) {
    return true;
  }

  if (fileInfo?.wildcardPackages.has(targetPackageName)) {
    return true;
  }

  return containsQualifiedJavaTypeReferenceInSearchText(
    params.content,
    targetPackageName,
    params.targetInfo.typeName,
  );
}

async function loadJavaTypeCandidateSearchInfo(params: {
  file: FileEntry;
  fileSearchTextByPath: Map<string, Promise<string | null>>;
  javaTypeSearchInfoByPath: Map<string, Promise<JavaTypeCandidateSearchInfo | null>>;
}): Promise<JavaTypeCandidateSearchInfo | null> {
  const cached = params.javaTypeSearchInfoByPath.get(params.file.path);
  if (cached) {
    return cached;
  }

  const infoPromise = loadCandidateFileContent(
    params.file,
    "java",
    params.fileSearchTextByPath,
  ).then((content) => {
    if (content === null) {
      return null;
    }

    return {
      packageName: collectJavaPackageNameFromSearchText(content),
      importedTypes: collectJavaImportedTypesFromSearchText(content),
      wildcardPackages: collectJavaWildcardImportsFromSearchText(content),
      staticImportedMembers: collectJavaStaticImportedMembersFromSearchText(content),
      staticWildcardOwnerTypes:
        collectJavaStaticWildcardOwnerTypesFromSearchText(content),
    };
  });
  params.javaTypeSearchInfoByPath.set(params.file.path, infoPromise);
  return infoPromise;
}

async function loadGoCandidateSearchInfo(params: {
  file: FileEntry;
  rawFileContentByPath: Map<string, Promise<string | null>>;
  goSearchInfoByPath: Map<string, Promise<GoCandidateSearchInfo | null>>;
}): Promise<GoCandidateSearchInfo | null> {
  const cached = params.goSearchInfoByPath.get(params.file.path);
  if (cached) {
    return cached;
  }

  const infoPromise = loadRawCandidateFileContent(
    params.file,
    params.rawFileContentByPath,
  ).then((content) => {
    if (content === null) {
      return null;
    }

    return {
      packageName: collectGoPackageNameFromRawContent(content),
      importPaths: collectGoImportPathsFromRawContent(content),
    };
  });
  params.goSearchInfoByPath.set(params.file.path, infoPromise);
  return infoPromise;
}

function collectJavaPackageNameFromSearchText(content: string): string | null {
  return (
    content.match(/^\s*package\s+([A-Za-z_][\w.]*)\s*;/m)?.[1] ?? null
  );
}

function collectGoPackageNameFromRawContent(content: string): string | null {
  return content.match(/^\s*package\s+([A-Za-z_][\w]*)\b/m)?.[1] ?? null;
}

function collectGoImportPathsFromRawContent(content: string): ReadonlySet<string> {
  const importPaths = new Set<string>();
  let inImportBlock = false;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!inImportBlock) {
      if (!/^import\b/.test(line)) {
        continue;
      }

      const importClause = line.replace(/^import\b/, "").trim();
      if (importClause === "(") {
        inImportBlock = true;
        continue;
      }

      const importPath = parseGoImportPath(importClause);
      if (importPath) {
        importPaths.add(importPath);
      }
      continue;
    }

    if (line === ")" || line.startsWith(")")) {
      inImportBlock = false;
      continue;
    }

    const importPath = parseGoImportPath(line);
    if (importPath) {
      importPaths.add(importPath);
    }
  }

  return Object.freeze(importPaths);
}

function parseGoImportPath(value: string): string | null {
  return value.match(/^(?:[._A-Za-z][\w]*\s+)?\"([^\"]+)\"$/)?.[1] ?? null;
}

function collectPythonImportedSourcePaths(params: {
  content: string;
  fromPath: string;
  resolveSourcePath: PythonImportSourcePathResolver;
}): ReadonlySet<string> {
  const sourcePaths = new Set<string>();

  for (const rawLine of params.content.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) {
      continue;
    }

    const fromMatch = line.match(/^from\s+([.\w]+)\s+import\s+(.+)$/);
    if (fromMatch?.[1] && fromMatch[2]) {
      const baseModuleSpecifier = fromMatch[1];
      const importedClause = fromMatch[2]
        .replace(/[()]/g, "")
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0);
      const baseSourcePath = resolvePythonImportSourcePath({
        moduleSpecifier: baseModuleSpecifier,
        fromPath: params.fromPath,
      }, params.resolveSourcePath);
      if (baseSourcePath) {
        sourcePaths.add(baseSourcePath);
      }

      for (const importedEntry of importedClause) {
        const importedName =
          importedEntry.split(/\s+as\s+/i)[0]?.trim() ?? "";
        if (!importedName || importedName === "*") {
          continue;
        }

        const nestedModuleSpecifier = buildPythonNestedModuleSpecifier(
          baseModuleSpecifier,
          importedName,
        );
        if (!nestedModuleSpecifier) {
          continue;
        }

        const nestedSourcePath = resolvePythonImportSourcePath({
          moduleSpecifier: nestedModuleSpecifier,
          fromPath: params.fromPath,
        }, params.resolveSourcePath);
        if (nestedSourcePath) {
          sourcePaths.add(nestedSourcePath);
        }
      }
      continue;
    }

    const importMatch = line.match(/^import\s+(.+)$/);
    if (!importMatch?.[1]) {
      continue;
    }

    for (const clause of importMatch[1].split(",")) {
      const moduleSpecifier = clause.split(/\s+as\s+/i)[0]?.trim() ?? "";
      if (!moduleSpecifier) {
        continue;
      }

      const sourcePath = resolvePythonImportSourcePath({
        moduleSpecifier,
        fromPath: params.fromPath,
      }, params.resolveSourcePath);
      if (sourcePath) {
        sourcePaths.add(sourcePath);
      }
    }
  }

  return Object.freeze(sourcePaths);
}

function buildPythonNestedModuleSpecifier(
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

function resolvePythonImportSourcePath(
  params: Parameters<PythonImportSourcePathResolver>[0],
  resolveSourcePath: PythonImportSourcePathResolver,
): string | null {
  return resolveSourcePath(params);
}

function collectJavaImportedTypesFromSearchText(
  content: string,
): ReadonlySet<string> {
  const importedTypes = new Set<string>();
  for (const match of content.matchAll(/^\s*import\s+([A-Za-z_][\w.]*)\s*;/gm)) {
    const importPath = match[1] ?? "";
    if (!importPath || importPath.endsWith(".*") || importPath.includes(".static.")) {
      continue;
    }
    importedTypes.add(importPath);
  }
  return Object.freeze(importedTypes);
}

function collectJavaWildcardImportsFromSearchText(
  content: string,
): ReadonlySet<string> {
  const wildcardPackages = new Set<string>();
  for (const match of content.matchAll(
    /^\s*import\s+([A-Za-z_][\w.]*)\s*\.\s*\*\s*;/gm,
  )) {
    const packageName = match[1] ?? "";
    if (packageName) {
      wildcardPackages.add(packageName);
    }
  }
  return Object.freeze(wildcardPackages);
}

function collectJavaStaticImportedMembersFromSearchText(
  content: string,
): ReadonlySet<string> {
  const importedMembers = new Set<string>();
  for (const match of content.matchAll(
    /^\s*import\s+static\s+([A-Za-z_][\w.]*)\.([A-Za-z_][\w]*)\s*;/gm,
  )) {
    const ownerPath = match[1] ?? "";
    const memberName = match[2] ?? "";
    if (!ownerPath || !memberName) {
      continue;
    }
    importedMembers.add(`${ownerPath}.${memberName}`);
  }
  return Object.freeze(importedMembers);
}

function collectJavaStaticWildcardOwnerTypesFromSearchText(
  content: string,
): ReadonlySet<string> {
  const ownerTypes = new Set<string>();
  for (const match of content.matchAll(
    /^\s*import\s+static\s+([A-Za-z_][\w.]*)\s*\.\s*\*\s*;/gm,
  )) {
    const ownerPath = match[1] ?? "";
    if (ownerPath) {
      ownerTypes.add(ownerPath);
    }
  }
  return Object.freeze(ownerTypes);
}

function containsQualifiedJavaTypeReferenceInSearchText(
  content: string,
  packageName: string,
  typeName: string,
): boolean {
  return new RegExp(
    `(?<![A-Za-z0-9_.])${escapeRegExp(packageName)}\\.${escapeRegExp(typeName)}(?![A-Za-z0-9_])`,
  ).test(content);
}

async function isCompatibleJavaMemberCandidateFile(params: {
  file: FileEntry;
  content: string;
  targetInfo: JavaMemberTargetInfo;
  fileSearchTextByPath: Map<string, Promise<string | null>>;
  javaTypeSearchInfoByPath: Map<string, Promise<JavaTypeCandidateSearchInfo | null>>;
}): Promise<boolean> {
  const ownerTypeName = params.targetInfo.ownerTypeName;
  const targetPackageName = params.targetInfo.packageName;
  if (!ownerTypeName || !targetPackageName) {
    return true;
  }

  const fileInfo = await loadJavaTypeCandidateSearchInfo({
    file: params.file,
    fileSearchTextByPath: params.fileSearchTextByPath,
    javaTypeSearchInfoByPath: params.javaTypeSearchInfoByPath,
  });
  const qualifiedOwnerType = `${targetPackageName}.${ownerTypeName}`;
  if (
    containsQualifiedJavaMemberReferenceInSearchText(
      params.content,
      ownerTypeName,
      params.targetInfo.memberName,
    )
  ) {
    if ((fileInfo?.packageName ?? null) === targetPackageName) {
      return true;
    }

    if (fileInfo?.importedTypes.has(qualifiedOwnerType)) {
      return true;
    }

    if (fileInfo?.wildcardPackages.has(targetPackageName)) {
      return true;
    }

    if (
      containsFullyQualifiedJavaMemberReferenceInSearchText(
        params.content,
        targetPackageName,
        ownerTypeName,
        params.targetInfo.memberName,
      )
    ) {
      return true;
    }
  }

  const fullyQualifiedMember = `${qualifiedOwnerType}.${params.targetInfo.memberName}`;
  if (fileInfo?.staticImportedMembers.has(fullyQualifiedMember)) {
    return true;
  }

  if (fileInfo?.staticWildcardOwnerTypes.has(qualifiedOwnerType)) {
    return true;
  }

  return false;
}

async function isCompatibleGoCandidateFile(params: {
  file: FileEntry;
  targetInfo: GoTargetInfo;
  rawFileContentByPath: Map<string, Promise<string | null>>;
  goSearchInfoByPath: Map<string, Promise<GoCandidateSearchInfo | null>>;
}): Promise<boolean> {
  const fileInfo = await loadGoCandidateSearchInfo({
    file: params.file,
    rawFileContentByPath: params.rawFileContentByPath,
    goSearchInfoByPath: params.goSearchInfoByPath,
  });
  if (!fileInfo) {
    return false;
  }

  if (
    params.targetInfo.packageName &&
    fileInfo.packageName === params.targetInfo.packageName
  ) {
    return true;
  }

  for (const importPath of params.targetInfo.importPathCandidates) {
    if (fileInfo.importPaths.has(importPath)) {
      return true;
    }
  }

  return false;
}

function isCompatibleRustCandidateFile(params: {
  filePath: string;
  content: string;
  targetInfo: RustTargetInfo;
}): boolean {
  const modulePath = params.targetInfo.moduleSegments.join("\\s*::\\s*");
  const memberName = escapeRegExp(params.targetInfo.name);
  if (
    new RegExp(
      `(?<![A-Za-z0-9_])${modulePath}\\s*::\\s*${memberName}(?![A-Za-z0-9_])`,
    ).test(params.content) ||
    new RegExp(
      `(?<![A-Za-z0-9_])${modulePath}\\s*::\\s*\\{[^}]*\\b${memberName}\\b[^}]*\\}`,
    ).test(params.content)
  ) {
    return true;
  }

  const candidateRelations = collectRustUseCandidateRelations({
    content: params.content,
    filePath: params.filePath,
  });
  return candidateRelations.some(
    (relation) =>
      createRustModuleSegmentsKey(relation.targetModuleSegments) ===
        createRustModuleSegmentsKey(params.targetInfo.moduleSegments) &&
      new RegExp(
        `(?<![A-Za-z0-9_])${escapeRegExp(relation.localName)}\\s*::\\s*${memberName}(?![A-Za-z0-9_])`,
      ).test(params.content),
  );
}

async function isCompatiblePythonCandidateFile(params: {
  file: FileEntry;
  targetInfo: PythonTargetInfo;
  rawFileContentByPath: Map<string, Promise<string | null>>;
  resolveSourcePath: PythonImportSourcePathResolver;
}): Promise<boolean> {
  if (!params.targetInfo.root) {
    return false;
  }

  const content = await loadRawCandidateFileContent(
    params.file,
    params.rawFileContentByPath,
  );
  if (!content) {
    return false;
  }

  for (const sourcePath of collectPythonImportedSourcePaths({
    content,
    fromPath: params.file.path,
    resolveSourcePath: params.resolveSourcePath,
  })) {
    if (sourcePath === params.targetInfo.definitionPath) {
      return true;
    }
  }

  return false;
}

function containsQualifiedJavaMemberReferenceInSearchText(
  content: string,
  ownerTypeName: string,
  memberName: string,
): boolean {
  return new RegExp(
    `(?<![A-Za-z0-9_$.])${escapeRegExp(ownerTypeName)}\\s*\\.\\s*${escapeRegExp(memberName)}(?![A-Za-z0-9_])`,
  ).test(content);
}

function containsFullyQualifiedJavaMemberReferenceInSearchText(
  content: string,
  packageName: string,
  ownerTypeName: string,
  memberName: string,
): boolean {
  return new RegExp(
    `(?<![A-Za-z0-9_.])${escapeRegExp(packageName)}\\.${escapeRegExp(ownerTypeName)}\\s*\\.\\s*${escapeRegExp(memberName)}(?![A-Za-z0-9_])`,
  ).test(content);
}

function isJavaTypeLikeKind(
  kind: RepositorySymbolDefinitionEntry["kind"],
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
  kind: RepositorySymbolDefinitionEntry["kind"],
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

function toRootRelativeDirectory(root: string, filePath: string): string | null {
  const normalizedRoot = root.replace(/\\/g, "/");
  const normalizedFilePath = filePath.replace(/\\/g, "/");
  const directory = dirname(normalizedFilePath).replace(/\\/g, "/");
  if (normalizedRoot === ".") {
    return directory.length > 0 ? directory : null;
  }

  if (!directory.startsWith(`${normalizedRoot}/`)) {
    return null;
  }

  const relativeDirectory = directory.slice(normalizedRoot.length + 1);
  return relativeDirectory.length > 0 ? relativeDirectory : null;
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

function collectRustUseCandidateRelations(params: {
  content: string;
  filePath: string;
}): readonly RustUseCandidateRelation[] {
  const currentModuleSegments = getRustModuleSegmentsForFilePath(params.filePath);
  if (!currentModuleSegments) {
    return [];
  }

  const statements = collectRustUseCandidateStatements(params.content.split(/\r?\n/));
  const relations = statements.flatMap((statement) =>
    parseRustUseCandidateClause(statement, currentModuleSegments, []),
  );
  return Object.freeze(relations);
}

function collectRustUseCandidateStatements(
  lines: readonly string[],
): readonly string[] {
  const statements: string[] = [];
  let currentStatement: string[] | null = null;
  let braceDepth = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!currentStatement) {
      if (!isRustUseCandidateStatementStart(trimmed)) {
        continue;
      }

      currentStatement = [trimmed];
      braceDepth = countRustUseCandidateBraceDelta(trimmed);
      if (trimmed.includes(";") && braceDepth <= 0) {
        statements.push(currentStatement.join(" "));
        currentStatement = null;
        braceDepth = 0;
      }
      continue;
    }

    currentStatement.push(trimmed);
    braceDepth += countRustUseCandidateBraceDelta(trimmed);
    if (trimmed.includes(";") && braceDepth <= 0) {
      statements.push(currentStatement.join(" "));
      currentStatement = null;
      braceDepth = 0;
    }
  }

  return Object.freeze(statements);
}

function parseRustUseCandidateClause(
  clause: string,
  currentModuleSegments: readonly string[],
  prefixSegments: readonly string[],
): readonly RustUseCandidateRelation[] {
  const trimmedClause = clause.trim();
  if (!trimmedClause) {
    return [];
  }

  const match = trimmedClause.match(
    /^\s*(?:(?:pub(?:\([^)]*\))?)\s+)?use\s+(.+?)\s*;\s*$/,
  );
  const effectiveClause = match?.[1] ?? trimmedClause;
  const braceIndex = effectiveClause.indexOf("{");
  if (braceIndex >= 0) {
    const closingIndex = findMatchingRustUseCandidateBrace(
      effectiveClause,
      braceIndex,
    );
    if (closingIndex < 0) {
      return [];
    }

    const beforeBrace = effectiveClause
      .slice(0, braceIndex)
      .trim()
      .replace(/::$/, "");
    const nestedPrefixSegments = beforeBrace.length
      ? [...prefixSegments, ...splitRustUseCandidatePathSegments(beforeBrace)]
      : [...prefixSegments];
    const afterBrace = effectiveClause.slice(closingIndex + 1).trim();
    if (afterBrace.length > 0) {
      return [];
    }

    return splitRustUseCandidateItems(
      effectiveClause.slice(braceIndex + 1, closingIndex),
    ).flatMap((item) =>
      parseRustUseCandidateClause(item, currentModuleSegments, nestedPrefixSegments),
    );
  }

  return parseRustUseCandidateLeaf(
    effectiveClause,
    currentModuleSegments,
    prefixSegments,
  );
}

function parseRustUseCandidateLeaf(
  clause: string,
  currentModuleSegments: readonly string[],
  prefixSegments: readonly string[],
): readonly RustUseCandidateRelation[] {
  const aliasMatch = clause.match(/^(.*?)(?:\s+as\s+([A-Za-z_][\w]*))?$/);
  const rawSpecifier = aliasMatch?.[1]?.trim() ?? "";
  if (!rawSpecifier) {
    return [];
  }

  const rawPathSegments = [
    ...prefixSegments,
    ...splitRustUseCandidatePathSegments(rawSpecifier),
  ];
  if (rawPathSegments.length === 0) {
    return [];
  }

  const importedName = rawPathSegments[rawPathSegments.length - 1] ?? "";
  if (importedName === "*") {
    return [];
  }

  if (importedName === "self") {
    const targetModuleSegments = resolveRustUseCandidateModuleSegments(
      rawPathSegments.slice(0, -1),
      currentModuleSegments,
    );
    const localName =
      aliasMatch?.[2] ??
      (targetModuleSegments[targetModuleSegments.length - 1] ?? "");
    return isValidRustCandidateIdentifier(localName)
      ? [
          Object.freeze({
            localName,
            targetModuleSegments: Object.freeze(targetModuleSegments),
          }),
        ]
      : [];
  }

  if (
    !isValidRustCandidateIdentifier(importedName) ||
    importedName === "crate" ||
    importedName === "super"
  ) {
    return [];
  }

  const localName = aliasMatch?.[2] ?? importedName;
  const baseModuleSegments = resolveRustUseCandidateModuleSegments(
    rawPathSegments.slice(0, -1),
    currentModuleSegments,
  );
  const targetModuleSegments = [...baseModuleSegments, importedName];
  return isValidRustCandidateIdentifier(localName)
    ? [
        Object.freeze({
          localName,
          targetModuleSegments: Object.freeze(targetModuleSegments),
        }),
      ]
    : [];
}

function splitRustUseCandidateItems(value: string): readonly string[] {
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
      if (trimmed) {
        items.push(trimmed);
      }
      current = "";
      continue;
    }

    current += char;
  }

  const trimmed = current.trim();
  if (trimmed) {
    items.push(trimmed);
  }

  return Object.freeze(items);
}

function findMatchingRustUseCandidateBrace(
  value: string,
  startIndex: number,
): number {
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

function countRustUseCandidateBraceDelta(value: string): number {
  return (
    [...value].filter((char) => char === "{").length -
    [...value].filter((char) => char === "}").length
  );
}

function splitRustUseCandidatePathSegments(value: string): readonly string[] {
  return Object.freeze(
    value
      .split("::")
      .map((segment) => segment.trim())
      .filter((segment) => segment.length > 0),
  );
}

function resolveRustUseCandidateModuleSegments(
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

function isRustUseCandidateStatementStart(value: string): boolean {
  return /^(?:pub(?:\([^)]*\))?\s+)?use\b/.test(value);
}

function isValidRustCandidateIdentifier(value: string): boolean {
  return /^[A-Za-z_][\w]*$/.test(value);
}

function createRustModuleSegmentsKey(moduleSegments: readonly string[]): string {
  return moduleSegments.join("\0");
}
