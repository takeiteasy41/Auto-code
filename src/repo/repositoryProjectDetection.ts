import { readFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import type {
  FileEntry,
  RepositoryProjectFactSource,
  RepositoryProjectFamily,
  RepositoryProjectSignal,
} from "./types.js";

type ProjectSignalMatcher = {
  family: RepositoryProjectFamily;
  matches: (baseName: string) => boolean;
};

const SYNTHETIC_PROJECT_FAMILIES = new Set<RepositoryProjectFamily>([
  "js-ts",
  "python",
  "java",
  "go",
  "rust",
]);

const SYNTHETIC_SOURCE_DIRECTORY_MARKERS = new Set([
  "src",
  "lib",
  "api",
  "app",
  "apps",
  "cli",
  "pkg",
  "packages",
  "cmd",
  "internal",
  "frontend",
  "backend",
  "server",
  "client",
  "service",
  "services",
  "crates",
]);

const JS_TS_MARKERS = new Set([
  "package.json",
  "package-lock.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "turbo.json",
  "nx.json",
  "lerna.json",
  "tsconfig.json",
  "jsconfig.json",
  "deno.json",
  "deno.jsonc",
]);

const PYTHON_MARKERS = new Set([
  "pyproject.toml",
  "requirements.txt",
  "pipfile",
  "pipfile.lock",
  "poetry.lock",
  "setup.py",
  "setup.cfg",
  "tox.ini",
  "uv.lock",
]);

const JAVA_MARKERS = new Set([
  "pom.xml",
  "mvnw",
  "mvnw.cmd",
  "build.gradle",
  "build.gradle.kts",
  "gradlew",
  "gradlew.bat",
  "settings.gradle",
  "settings.gradle.kts",
  "gradle.properties",
]);

const GO_MARKERS = new Set(["go.mod", "go.work", "go.sum"]);
const RUST_MARKERS = new Set(["cargo.toml", "cargo.lock"]);
const GO_MODULE_PATH_LOCAL_PACKAGE_MARKERS = new Set([
  "cmd",
  "internal",
  "pkg",
]);

const PROJECT_SIGNAL_MATCHERS: readonly ProjectSignalMatcher[] = [
  {
    family: "js-ts",
    matches: (baseName) =>
      JS_TS_MARKERS.has(baseName) || /^tsconfig\..+\.json$/i.test(baseName),
  },
  {
    family: "python",
    matches: (baseName) =>
      PYTHON_MARKERS.has(baseName) ||
      /^requirements(?:[-_.].+)?\.txt$/i.test(baseName),
  },
  {
    family: "java",
    matches: (baseName) => JAVA_MARKERS.has(baseName),
  },
  {
    family: "go",
    matches: (baseName) => GO_MARKERS.has(baseName),
  },
  {
    family: "rust",
    matches: (baseName) => RUST_MARKERS.has(baseName),
  },
];

export function detectRepositoryProjectSignals(
  files: readonly FileEntry[],
): readonly RepositoryProjectSignal[] {
  const filesByPath = new Map(files.map((file) => [file.path, file] as const));
  const signals = new Map<
    string,
    MutableProjectSignalRecord
  >();

  for (const file of files) {
    const normalizedPath = file.path.replace(/\\/g, "/");
    const baseName = basename(normalizedPath).toLowerCase();
    const matcher = PROJECT_SIGNAL_MATCHERS.find((candidate) =>
      candidate.matches(baseName),
    );
    if (!matcher) {
      continue;
    }

    const root = normalizeProjectRoot(dirname(normalizedPath));
    const key = `${root}::${matcher.family}`;
    const existing =
      signals.get(key) ??
      createProjectSignalRecord(root, matcher.family, signals, key);
    existing.evidence.add(normalizedPath);
    const factSource = classifyRepositoryProjectEvidenceSource(
      matcher.family,
      baseName,
    );
    if (factSource) {
      existing.factSources.add(factSource);
    }
  }

  const syntheticSignals = detectSyntheticProjectSignals(files, signals);
  for (const signal of syntheticSignals) {
    const key = `${signal.root}::${signal.family}`;
    if (signals.has(key)) {
      continue;
    }

    const record = createProjectSignalRecord(signal.root, signal.family, signals, key);
    for (const evidence of signal.evidence) {
      record.evidence.add(evidence);
    }
    for (const factSource of signal.factSources) {
      record.factSources.add(factSource);
    }
  }

  return [...signals.values()]
    .sort((a, b) =>
      a.root === b.root
        ? a.family.localeCompare(b.family)
        : a.root.localeCompare(b.root),
    )
    .map((signal) =>
      finalizeProjectSignalRecord(signal, filesByPath),
    );
}

type MutableProjectSignalRecord = {
  root: string;
  family: RepositoryProjectFamily;
  evidence: Set<string>;
  factSources: Set<RepositoryProjectFactSource>;
};

function createProjectSignalRecord(
  root: string,
  family: RepositoryProjectFamily,
  signals: Map<
    string,
    MutableProjectSignalRecord
  >,
  key: string,
) {
  const record = {
    root,
    family,
    evidence: new Set<string>(),
    factSources: new Set<RepositoryProjectFactSource>(),
  };
  signals.set(key, record);
  return record;
}

function normalizeProjectRoot(dir: string): string {
  return dir === "" || dir === "." ? "." : dir.replace(/\\/g, "/");
}

function detectSyntheticProjectSignals(
  files: readonly FileEntry[],
  explicitSignals: ReadonlyMap<
    string,
    MutableProjectSignalRecord
  >,
): readonly RepositoryProjectSignal[] {
  const filesByPath = new Map(files.map((file) => [file.path, file] as const));
  const importAwareRootCache = new Map<string, string | null>();
  const explicitRootsByFamily = new Map<RepositoryProjectFamily, Set<string>>();
  for (const signal of explicitSignals.values()) {
    const roots = explicitRootsByFamily.get(signal.family) ?? new Set<string>();
    roots.add(signal.root);
    explicitRootsByFamily.set(signal.family, roots);
  }

  const groupedSignals = new Map<
    string,
    MutableProjectSignalRecord
  >();
  for (const file of files) {
    const family = inferSyntheticProjectFamily(file.extension);
    if (!family || !SYNTHETIC_PROJECT_FAMILIES.has(family)) {
      continue;
    }

    const normalizedPath = file.path.replace(/\\/g, "/");
    const explicitRoots = explicitRootsByFamily.get(family);
    if (
      explicitRoots &&
      [...explicitRoots].some((root) => isPathWithinRoot(normalizedPath, root))
    ) {
      continue;
    }

    const root =
      inferImportAwareSyntheticProjectRoot({
        filePath: normalizedPath,
        family,
        filesByPath,
        cache: importAwareRootCache,
      }) ?? inferSyntheticProjectRoot(normalizedPath);
    if (!root) {
      continue;
    }

    const key = `${root}::${family}`;
    const existing =
      groupedSignals.get(key) ??
      createProjectSignalRecord(root, family, groupedSignals, key);
    existing.evidence.add(normalizedPath);
    existing.factSources.add("synthetic-source-markers");
  }

  coalesceSyntheticProjectSignalRoots(groupedSignals, filesByPath);

  return [...groupedSignals.values()]
    .filter((signal) => signal.evidence.size >= 2)
    .map((signal) =>
      finalizeProjectSignalRecord(signal, filesByPath),
    );
}

function coalesceSyntheticProjectSignalRoots(
  groupedSignals: Map<string, MutableProjectSignalRecord>,
  filesByPath: ReadonlyMap<string, FileEntry>,
): void {
  let changed = true;

  while (changed) {
    changed = false;
    const signals = [...groupedSignals.values()];

    for (const sourceSignal of signals) {
      const reassignments = findStrongerDescendantSyntheticSignalEvidenceReassignments(
        {
          sourceSignal,
          groupedSignals,
          filesByPath,
        },
      );
      if (reassignments.length === 0) {
        continue;
      }

      // Rehome only the compatible subset so unrelated weak-root evidence
      // does not block stronger descendant roots from taking ownership.
      for (const reassignment of reassignments) {
        sourceSignal.evidence.delete(reassignment.evidencePath);
        reassignment.targetSignal.evidence.add(reassignment.evidencePath);
      }

      if (sourceSignal.evidence.size === 0) {
        groupedSignals.delete(createProjectSignalKey(sourceSignal));
      }
      changed = true;
      break;
    }
  }
}

function findStrongerDescendantSyntheticSignalEvidenceReassignments(params: {
  sourceSignal: MutableProjectSignalRecord;
  groupedSignals: ReadonlyMap<string, MutableProjectSignalRecord>;
  filesByPath: ReadonlyMap<string, FileEntry>;
}): readonly {
  evidencePath: string;
  targetSignal: MutableProjectSignalRecord;
}[] {
  const sourceFinalized = finalizeProjectSignalRecord(
    params.sourceSignal,
    params.filesByPath,
  );
  const sourcePriority = getProjectFactSourcePriority(sourceFinalized.rootSource);
  const reassignments: {
    evidencePath: string;
    targetSignal: MutableProjectSignalRecord;
  }[] = [];

  for (const evidencePath of params.sourceSignal.evidence) {
    const targetSignal = findBestStrongerDescendantSyntheticSignalForEvidence({
      sourceSignal: params.sourceSignal,
      evidencePath,
      sourcePriority,
      groupedSignals: params.groupedSignals,
      filesByPath: params.filesByPath,
    });
    if (!targetSignal) {
      continue;
    }

    reassignments.push({
      evidencePath,
      targetSignal,
    });
  }

  return reassignments;
}

function findBestStrongerDescendantSyntheticSignalForEvidence(params: {
  sourceSignal: MutableProjectSignalRecord;
  evidencePath: string;
  sourcePriority: number;
  groupedSignals: ReadonlyMap<string, MutableProjectSignalRecord>;
  filesByPath: ReadonlyMap<string, FileEntry>;
}): MutableProjectSignalRecord | null {
  let bestTarget: {
    signal: MutableProjectSignalRecord;
    priority: number;
  } | null = null;

  for (const candidateSignal of params.groupedSignals.values()) {
    if (
      candidateSignal === params.sourceSignal ||
      candidateSignal.family !== params.sourceSignal.family
    ) {
      continue;
    }

    if (!isStrictDescendantRoot(params.sourceSignal.root, candidateSignal.root)) {
      continue;
    }

    if (!isPathWithinRoot(params.evidencePath, candidateSignal.root)) {
      continue;
    }

    const candidateFinalized = finalizeProjectSignalRecord(
      candidateSignal,
      params.filesByPath,
    );
    const candidatePriority = getProjectFactSourcePriority(
      candidateFinalized.rootSource,
    );
    if (candidatePriority >= params.sourcePriority) {
      continue;
    }

    if (
      bestTarget === null ||
      candidatePriority < bestTarget.priority ||
      (candidatePriority === bestTarget.priority &&
        compareSyntheticRootSpecificity(
          candidateSignal.root,
          bestTarget.signal.root,
        ) < 0)
    ) {
      bestTarget = {
        signal: candidateSignal,
        priority: candidatePriority,
      };
    }
  }

  return bestTarget?.signal ?? null;
}

function createProjectSignalKey(
  signal: Pick<MutableProjectSignalRecord, "root" | "family">,
): string {
  return `${signal.root}::${signal.family}`;
}

function isStrictDescendantRoot(
  ancestorRoot: string,
  descendantRoot: string,
): boolean {
  return (
    ancestorRoot !== descendantRoot &&
    isPathWithinRoot(descendantRoot, ancestorRoot)
  );
}

function compareSyntheticRootSpecificity(left: string, right: string): number {
  const depthDifference = getRootDepth(right) - getRootDepth(left);
  if (depthDifference !== 0) {
    return depthDifference;
  }

  return left.localeCompare(right);
}

function getRootDepth(root: string): number {
  return root === "." ? 0 : root.split("/").length;
}

function inferImportAwareSyntheticProjectRoot(params: {
  filePath: string;
  family: RepositoryProjectFamily;
  filesByPath: ReadonlyMap<string, FileEntry>;
  cache: Map<string, string | null>;
}): string | null {
  switch (params.family) {
    case "js-ts":
      return inferJsTsSyntheticProjectRoot(params.filePath);
    case "python":
      return inferPythonImportProjectRoot(params);
    case "go":
      return inferGoImportProjectRoot(params);
    case "java":
      return inferJavaImportProjectRoot(params);
    case "rust":
      return inferRustImportProjectRoot(params);
    default:
      return null;
  }
}

function inferJsTsSyntheticProjectRoot(filePath: string): string | null {
  const normalizedPath = filePath.replace(/\\/g, "/");
  const directory = dirname(normalizedPath).replace(/\\/g, "/");
  if (directory === "." || directory === "") {
    return null;
  }

  const segments = directory.split("/").filter(Boolean);
  const markerIndex = segments.findIndex((segment) =>
    SYNTHETIC_SOURCE_DIRECTORY_MARKERS.has(segment),
  );
  if (markerIndex < 0) {
    return null;
  }

  const rootSegments = segments.slice(0, markerIndex);
  return rootSegments.length === 0 ? "." : rootSegments.join("/");
}

function inferSyntheticProjectFamily(
  extension: string,
): RepositoryProjectFamily | null {
  switch (extension.toLowerCase()) {
    case ".js":
    case ".jsx":
    case ".mjs":
    case ".cjs":
    case ".ts":
    case ".tsx":
    case ".mts":
    case ".cts":
      return "js-ts";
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

export function inferSyntheticProjectRoot(path: string): string | null {
  const normalizedPath = path.replace(/\\/g, "/");
  const directory = dirname(normalizedPath).replace(/\\/g, "/");
  if (directory === "." || directory === "") {
    return null;
  }

  const segments = directory.split("/").filter(Boolean);
  let markerIndex = -1;
  for (let index = 0; index < segments.length; index += 1) {
    if (SYNTHETIC_SOURCE_DIRECTORY_MARKERS.has(segments[index] ?? "")) {
      markerIndex = index;
    }
  }

  if (markerIndex < 0) {
    return null;
  }

  const rootSegments = segments.slice(0, markerIndex);
  return rootSegments.length === 0 ? "." : rootSegments.join("/");
}

export function deriveRepositoryProjectFactSources(params: {
  root: string;
  family: RepositoryProjectFamily;
  evidence: readonly string[];
  baseFactSources?: Iterable<RepositoryProjectFactSource>;
  filesByPath?: ReadonlyMap<string, FileEntry>;
}): readonly RepositoryProjectFactSource[] {
  const factSources = new Set<RepositoryProjectFactSource>(
    params.baseFactSources ?? [],
  );
  const projectFactEvidence = collectProjectFactEvidencePaths({
    root: params.root,
    family: params.family,
    evidence: params.evidence,
    filesByPath: params.filesByPath,
  });

  for (const evidencePath of params.evidence) {
    const baseName = basename(evidencePath.replace(/\\/g, "/")).toLowerCase();
    const factSource = classifyRepositoryProjectEvidenceSource(
      params.family,
      baseName,
    );
    if (factSource) {
      factSources.add(factSource);
    }
  }

  if (hasSyntheticSourceMarkerFact(params.root, projectFactEvidence)) {
    factSources.add("synthetic-source-markers");
  }

  if (hasPackageLayoutFact(params.root, params.family, projectFactEvidence)) {
    factSources.add("package-layout");
  }

  if (
    hasImportFact(
      params.root,
      params.family,
      projectFactEvidence,
      params.filesByPath,
    )
  ) {
    factSources.add("import");
  }

  if (factSources.size === 0) {
    factSources.add("synthetic-source-markers");
  }

  return [...factSources].sort(compareProjectFactSources);
}

function collectProjectFactEvidencePaths(params: {
  root: string;
  family: RepositoryProjectFamily;
  evidence: readonly string[];
  filesByPath?: ReadonlyMap<string, FileEntry>;
}): readonly string[] {
  if (!params.filesByPath || params.family === "js-ts") {
    return params.evidence;
  }

  const paths = new Set(params.evidence);
  for (const file of params.filesByPath.values()) {
    if (
      isPathWithinRoot(file.path, params.root) &&
      inferSyntheticProjectFamily(file.extension) === params.family
    ) {
      paths.add(file.path);
    }
  }

  return [...paths].sort();
}

function finalizeProjectSignalRecord(
  signal: MutableProjectSignalRecord,
  filesByPath: ReadonlyMap<string, FileEntry>,
): RepositoryProjectSignal {
  const evidence = [...signal.evidence].sort();
  const factSources = deriveRepositoryProjectFactSources({
    root: signal.root,
    family: signal.family,
    evidence,
    baseFactSources: signal.factSources,
    filesByPath,
  });

  return {
    root: signal.root,
    family: signal.family,
    evidence,
    rootSource: resolvePrimaryProjectFactSource(factSources),
    factSources,
  };
}

function hasImportFact(
  root: string,
  family: RepositoryProjectFamily,
  evidence: readonly string[],
  filesByPath?: ReadonlyMap<string, FileEntry>,
): boolean {
  if (!filesByPath) {
    return false;
  }

  const relativeEvidencePaths = evidence
    .map((evidencePath) => toProjectRelativeEvidencePath(root, evidencePath))
    .filter((path): path is string => path !== null);
  if (relativeEvidencePaths.length === 0) {
    return false;
  }

  switch (family) {
    case "python":
      return hasPythonImportFact(evidence, relativeEvidencePaths, filesByPath);
    case "go":
      return hasGoImportFact(root, evidence, filesByPath);
    case "java":
      return hasJavaImportFact(root, evidence, filesByPath);
    case "rust":
      return hasRustImportFact(evidence, relativeEvidencePaths, filesByPath);
    default:
      return false;
  }
}

function inferPythonImportProjectRoot(params: {
  filePath: string;
  filesByPath: ReadonlyMap<string, FileEntry>;
  cache: Map<string, string | null>;
}): string | null {
  return inferPythonImportProjectRootInternal({
    filePath: params.filePath,
    filesByPath: params.filesByPath,
    cache: params.cache,
    activePaths: new Set<string>(),
  });
}

function inferPythonImportProjectRootInternal(params: {
  filePath: string;
  filesByPath: ReadonlyMap<string, FileEntry>;
  cache: Map<string, string | null>;
  activePaths: ReadonlySet<string>;
}): string | null {
  if (!params.filePath.endsWith(".py")) {
    return null;
  }

  const normalizedFilePath = params.filePath.replace(/\\/g, "/");
  const cached = params.cache.get(normalizedFilePath);
  if (cached !== undefined) {
    return cached;
  }

  if (params.activePaths.has(normalizedFilePath)) {
    return null;
  }

  const nextActivePaths = new Set(params.activePaths);
  nextActivePaths.add(normalizedFilePath);
  const content = readProjectEvidenceText(params.filePath, params.filesByPath);
  if (!content) {
    params.cache.set(normalizedFilePath, null);
    return null;
  }

  const moduleSpecifiers = collectPythonAbsoluteImportSpecifiers(content);
  if (moduleSpecifiers.length === 0) {
    const inferredRoot = inferPythonSiblingFileProjectRoot({
      filePath: normalizedFilePath,
      filesByPath: params.filesByPath,
      cache: params.cache,
      activePaths: nextActivePaths,
    });
    params.cache.set(normalizedFilePath, inferredRoot);
    return inferredRoot;
  }

  const inferredRoot = selectBestPythonImportProjectRootCandidate({
    candidateRoots: collectAncestorRootCandidates(params.filePath),
    moduleSpecifiers,
    filesByPath: params.filesByPath,
  });
  params.cache.set(normalizedFilePath, inferredRoot);
  return inferredRoot;
}

function selectBestPythonImportProjectRootCandidate(params: {
  candidateRoots: readonly string[];
  moduleSpecifiers: readonly string[];
  filesByPath: ReadonlyMap<string, FileEntry>;
}): string | null {
  let bestCandidate: {
    root: string;
    matchedImportCount: number;
  } | null = null;

  for (const root of params.candidateRoots) {
    let matchedImportCount = 0;

    for (const moduleSpecifier of params.moduleSpecifiers) {
      if (hasPythonModuleUnderRoot(root, moduleSpecifier, params.filesByPath)) {
        matchedImportCount += 1;
      }
    }

    if (matchedImportCount === 0) {
      continue;
    }

    if (
      bestCandidate === null ||
      matchedImportCount > bestCandidate.matchedImportCount ||
      (matchedImportCount === bestCandidate.matchedImportCount &&
        compareSyntheticRootSpecificity(root, bestCandidate.root) < 0)
    ) {
      bestCandidate = {
        root,
        matchedImportCount,
      };
    }
  }

  return bestCandidate?.root ?? null;
}

function inferPythonSiblingFileProjectRoot(params: {
  filePath: string;
  filesByPath: ReadonlyMap<string, FileEntry>;
  cache: Map<string, string | null>;
  activePaths: ReadonlySet<string>;
}): string | null {
  const siblingRoots = collectPythonCandidatePeerPaths({
    filePath: params.filePath,
    filesByPath: params.filesByPath,
  })
    .map((siblingPath) =>
      inferPythonImportProjectRootInternal({
        filePath: siblingPath,
        filesByPath: params.filesByPath,
        cache: params.cache,
        activePaths: params.activePaths,
      }),
    )
    .filter((root): root is string => root !== null);

  return selectMostSpecificFrequentRoot(siblingRoots);
}

function inferGoImportProjectRoot(params: {
  filePath: string;
  filesByPath: ReadonlyMap<string, FileEntry>;
  cache: Map<string, string | null>;
}): string | null {
  return inferGoImportProjectRootInternal({
    filePath: params.filePath,
    filesByPath: params.filesByPath,
    cache: params.cache,
    activePaths: new Set<string>(),
  });
}

function inferGoImportProjectRootInternal(params: {
  filePath: string;
  filesByPath: ReadonlyMap<string, FileEntry>;
  cache: Map<string, string | null>;
  activePaths: ReadonlySet<string>;
}): string | null {
  if (!params.filePath.endsWith(".go")) {
    return null;
  }

  const normalizedFilePath = params.filePath.replace(/\\/g, "/");
  const cached = params.cache.get(normalizedFilePath);
  if (cached !== undefined) {
    return cached;
  }

  if (params.activePaths.has(normalizedFilePath)) {
    return null;
  }

  const nextActivePaths = new Set(params.activePaths);
  nextActivePaths.add(normalizedFilePath);
  const content = readProjectEvidenceText(params.filePath, params.filesByPath);
  if (!content) {
    params.cache.set(normalizedFilePath, null);
    return null;
  }

  const importSpecifiers = collectGoImportSpecifiers(content);
  if (importSpecifiers.length === 0) {
    const inferredRoot = inferGoSiblingFileProjectRoot({
      filePath: normalizedFilePath,
      content,
      filesByPath: params.filesByPath,
      cache: params.cache,
      activePaths: nextActivePaths,
    });
    params.cache.set(normalizedFilePath, inferredRoot);
    return inferredRoot;
  }

  const inferredRoot = selectBestGoImportProjectRootCandidate({
    candidateRoots: collectAncestorRootCandidates(params.filePath),
    importSpecifiers,
    filesByPath: params.filesByPath,
  });
  params.cache.set(normalizedFilePath, inferredRoot);
  return inferredRoot;
}

function selectBestGoImportProjectRootCandidate(params: {
  candidateRoots: readonly string[];
  importSpecifiers: readonly string[];
  filesByPath: ReadonlyMap<string, FileEntry>;
}): string | null {
  let bestCandidate: {
    root: string;
    matchedImportCount: number;
  } | null = null;

  for (const root of params.candidateRoots) {
    let matchedImportCount = 0;

    for (const importSpecifier of params.importSpecifiers) {
      if (
        collectGoImportTargetCandidatesForRoot(
          root,
          importSpecifier,
          params.filesByPath,
        ).some((candidate) =>
          hasGoImportTargetUnderRoot(root, candidate, params.filesByPath),
        )
      ) {
        matchedImportCount += 1;
      }
    }

    if (matchedImportCount === 0) {
      continue;
    }

    if (
      bestCandidate === null ||
      matchedImportCount > bestCandidate.matchedImportCount ||
      (matchedImportCount === bestCandidate.matchedImportCount &&
        compareSyntheticRootSpecificity(root, bestCandidate.root) < 0)
    ) {
      bestCandidate = {
        root,
        matchedImportCount,
      };
    }
  }

  return bestCandidate?.root ?? null;
}

function inferGoSiblingFileProjectRoot(params: {
  filePath: string;
  content: string;
  filesByPath: ReadonlyMap<string, FileEntry>;
  cache: Map<string, string | null>;
  activePaths: ReadonlySet<string>;
}): string | null {
  const siblingRoots = collectGoCandidatePeerPaths({
    filePath: params.filePath,
    content: params.content,
    filesByPath: params.filesByPath,
  })
    .map((siblingPath) =>
      inferGoImportProjectRootInternal({
        filePath: siblingPath,
        filesByPath: params.filesByPath,
        cache: params.cache,
        activePaths: params.activePaths,
      }),
    )
    .filter((root): root is string => root !== null);

  return selectMostSpecificFrequentRoot(siblingRoots);
}

function inferJavaImportProjectRoot(params: {
  filePath: string;
  filesByPath: ReadonlyMap<string, FileEntry>;
}): string | null {
  if (!params.filePath.endsWith(".java")) {
    return null;
  }

  const content = readProjectEvidenceText(params.filePath, params.filesByPath);
  if (!content) {
    return null;
  }

  const currentPackageSegments = collectJavaPackageSegments(content);
  if (currentPackageSegments.length === 0) {
    return null;
  }

  const importTargets = collectJavaImportTargets(content).filter((target) =>
    countCommonPrefixSegments(currentPackageSegments, target.packageSegments) > 0,
  );
  const importRoot =
    importTargets.length > 0
      ? selectBestJavaImportProjectRootCandidate({
          candidateRoots: collectAncestorRootCandidates(params.filePath),
          importTargets,
          filesByPath: params.filesByPath,
        })
      : null;

  return (
    importRoot ??
    inferJavaPackageLayoutProjectRoot({
      filePath: params.filePath,
      packageSegments: currentPackageSegments,
    })
  );
}

function inferRustImportProjectRoot(params: {
  filePath: string;
  filesByPath: ReadonlyMap<string, FileEntry>;
  cache: Map<string, string | null>;
}): string | null {
  return inferRustImportProjectRootInternal({
    filePath: params.filePath,
    filesByPath: params.filesByPath,
    cache: params.cache,
    activePaths: new Set<string>(),
  });
}

function inferRustImportProjectRootInternal(params: {
  filePath: string;
  filesByPath: ReadonlyMap<string, FileEntry>;
  cache: Map<string, string | null>;
  activePaths: ReadonlySet<string>;
}): string | null {
  if (!params.filePath.endsWith(".rs")) {
    return null;
  }

  const normalizedFilePath = params.filePath.replace(/\\/g, "/");
  const cached = params.cache.get(normalizedFilePath);
  if (cached !== undefined) {
    return cached;
  }

  if (params.activePaths.has(normalizedFilePath)) {
    return null;
  }

  const nextActivePaths = new Set(params.activePaths);
  nextActivePaths.add(normalizedFilePath);
  const content = readProjectEvidenceText(params.filePath, params.filesByPath);
  if (!content) {
    params.cache.set(normalizedFilePath, null);
    return null;
  }

  const localImportModules = collectRustLocalImportModules(content);
  if (localImportModules.length === 0) {
    const inferredRoot = inferRustSiblingModuleProjectRoot({
      filePath: normalizedFilePath,
      content,
      filesByPath: params.filesByPath,
      cache: params.cache,
      activePaths: nextActivePaths,
    });
    params.cache.set(normalizedFilePath, inferredRoot);
    return inferredRoot;
  }

  const inferredRoot = selectBestRustImportProjectRootCandidate({
    candidateRoots: collectAncestorRootCandidates(params.filePath),
    moduleNames: localImportModules,
    filesByPath: params.filesByPath,
  });
  params.cache.set(normalizedFilePath, inferredRoot);
  return inferredRoot;
}

function selectBestRustImportProjectRootCandidate(params: {
  candidateRoots: readonly string[];
  moduleNames: readonly string[];
  filesByPath: ReadonlyMap<string, FileEntry>;
}): string | null {
  let bestCandidate: {
    root: string;
    matchedImportCount: number;
  } | null = null;

  for (const root of params.candidateRoots) {
    let matchedImportCount = 0;

    for (const moduleName of params.moduleNames) {
      if (hasRustModuleUnderRoot(root, moduleName, params.filesByPath)) {
        matchedImportCount += 1;
      }
    }

    if (matchedImportCount === 0) {
      continue;
    }

    if (
      bestCandidate === null ||
      matchedImportCount > bestCandidate.matchedImportCount ||
      (matchedImportCount === bestCandidate.matchedImportCount &&
        compareSyntheticRootSpecificity(root, bestCandidate.root) < 0)
    ) {
      bestCandidate = {
        root,
        matchedImportCount,
      };
    }
  }

  return bestCandidate?.root ?? null;
}

function hasPythonImportFact(
  evidence: readonly string[],
  relativeEvidencePaths: readonly string[],
  filesByPath: ReadonlyMap<string, FileEntry>,
): boolean {
  const topLevelModules = new Set(
    relativeEvidencePaths
      .filter((relativePath) => relativePath.endsWith(".py"))
      .flatMap((relativePath) =>
        collectPythonImportFactModuleCandidates(relativePath),
      )
      .filter(Boolean),
  );
  if (topLevelModules.size === 0) {
    return false;
  }

  for (const evidencePath of evidence) {
    if (!evidencePath.endsWith(".py")) {
      continue;
    }

    const content = readProjectEvidenceText(evidencePath, filesByPath);
    if (!content) {
      continue;
    }

    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.replace(/#.*/, "").trim();
      if (!line) {
        continue;
      }

      const fromMatch = line.match(/^from\s+([.\w]+)\s+import\b/);
      if (fromMatch) {
        const moduleSpecifier = fromMatch[1] ?? "";
        if (moduleSpecifier.startsWith(".")) {
          return true;
        }

        const topLevelModule = moduleSpecifier.split(".")[0] ?? "";
        if (topLevelModule && topLevelModules.has(topLevelModule)) {
          return true;
        }
      }

      const importMatch = line.match(/^import\s+(.+)$/);
      if (!importMatch) {
        continue;
      }

      for (const clause of importMatch[1].split(",")) {
        const moduleSpecifier =
          clause.trim().split(/\s+as\s+/i)[0]?.trim() ?? "";
        const topLevelModule = moduleSpecifier.split(".")[0] ?? "";
        if (topLevelModule && topLevelModules.has(topLevelModule)) {
          return true;
        }
      }
    }
  }

  return false;
}

function collectPythonImportFactModuleCandidates(
  relativePath: string,
): readonly string[] {
  const segments = relativePath.split("/").filter(Boolean);
  const firstSegment = segments[0] ?? "";
  const candidates = new Set<string>();
  if (firstSegment) {
    candidates.add(firstSegment);
  }

  if (
    (firstSegment === "src" || firstSegment === "lib") &&
    segments.length > 1
  ) {
    candidates.add(segments[1] ?? "");
  }

  return [...candidates];
}

function hasGoImportFact(
  root: string,
  evidence: readonly string[],
  filesByPath: ReadonlyMap<string, FileEntry>,
): boolean {
  const modulePath = readGoModulePath(root, filesByPath);
  for (const evidencePath of evidence) {
    if (!evidencePath.endsWith(".go")) {
      continue;
    }

    const content = readProjectEvidenceText(evidencePath, filesByPath);
    if (!content) {
      continue;
    }

    const importSpecifiers = collectGoImportSpecifiers(content);
    for (const importSpecifier of importSpecifiers) {
      if (
        collectGoImportTargetCandidatesForRoot(
          root,
          importSpecifier,
          filesByPath,
          modulePath,
        ).some((candidate) =>
          hasGoImportTargetUnderRoot(root, candidate, filesByPath),
        )
      ) {
        return true;
      }
    }
  }

  return false;
}

function collectGoImportTargetCandidatesForRoot(
  root: string,
  importSpecifier: string,
  filesByPath: ReadonlyMap<string, FileEntry>,
  knownModulePath: string | null = readGoModulePath(root, filesByPath),
): readonly string[] {
  const candidates = new Set<string>();
  const normalizedSpecifier = normalizeGoImportSpecifierForRoot(
    importSpecifier,
    knownModulePath,
  );

  if (
    looksLikeLocalGoImportSpecifier(importSpecifier) ||
    normalizedSpecifier !== importSpecifier
  ) {
    addGoImportTargetCandidate(candidates, normalizedSpecifier);
  }

  for (const suffixCandidate of collectGoModulePathLocalSuffixCandidates(
    root,
    importSpecifier,
  )) {
    addGoImportTargetCandidate(candidates, suffixCandidate);
  }

  return [...candidates];
}

function addGoImportTargetCandidate(
  candidates: Set<string>,
  candidate: string,
): void {
  const normalizedCandidate = candidate.replace(/^\/+|\/+$/g, "");
  if (normalizedCandidate && !normalizedCandidate.includes("..")) {
    candidates.add(normalizedCandidate);
  }
}

function collectGoModulePathLocalSuffixCandidates(
  root: string,
  importSpecifier: string,
): readonly string[] {
  if (looksLikeLocalGoImportSpecifier(importSpecifier)) {
    return [];
  }

  const segments = importSpecifier.split("/").filter(Boolean);
  const candidates = new Set<string>();
  const rootBaseName = root === "." ? null : basename(root).toLowerCase();

  if (rootBaseName) {
    for (let index = 0; index < segments.length - 1; index += 1) {
      if (segments[index]?.toLowerCase() === rootBaseName) {
        candidates.add(segments.slice(index + 1).join("/"));
      }
    }
  }

  for (let index = 0; index < segments.length - 1; index += 1) {
    const segment = segments[index]?.toLowerCase() ?? "";
    if (GO_MODULE_PATH_LOCAL_PACKAGE_MARKERS.has(segment)) {
      candidates.add(segments.slice(index).join("/"));
    }
  }

  return [...candidates];
}

function normalizeGoImportSpecifierForRoot(
  importSpecifier: string,
  modulePath: string | null,
): string {
  if (looksLikeLocalGoImportSpecifier(importSpecifier)) {
    return importSpecifier;
  }

  if (
    modulePath &&
    (importSpecifier === modulePath ||
      importSpecifier.startsWith(`${modulePath}/`))
  ) {
    return importSpecifier.slice(modulePath.length).replace(/^\/+/, "");
  }

  return importSpecifier;
}

function readGoModulePath(
  root: string,
  filesByPath: ReadonlyMap<string, FileEntry>,
): string | null {
  const goModPath = root === "." ? "go.mod" : `${root}/go.mod`;
  const content = readProjectEvidenceText(goModPath, filesByPath);
  if (!content) {
    return null;
  }

  const moduleMatch = content.match(/^\s*module\s+(\S+)\s*$/m);
  return moduleMatch?.[1] ?? null;
}

function hasJavaImportFact(
  root: string,
  evidence: readonly string[],
  filesByPath: ReadonlyMap<string, FileEntry>,
): boolean {
  const packagePrefix = deriveJavaPackagePrefix(root);
  if (!packagePrefix) {
    return false;
  }

  for (const evidencePath of evidence) {
    if (!evidencePath.endsWith(".java")) {
      continue;
    }

    const content = readProjectEvidenceText(evidencePath, filesByPath);
    if (!content) {
      continue;
    }

    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      const match = line.match(/^import\s+([A-Za-z_][\w.]*)(?:\.\*)?\s*;/);
      if (!match) {
        continue;
      }

      const importPath = match[1] ?? "";
      if (importPath.startsWith(`${packagePrefix}.`)) {
        return true;
      }
    }
  }

  return false;
}

function hasRustImportFact(
  evidence: readonly string[],
  relativeEvidencePaths: readonly string[],
  filesByPath: ReadonlyMap<string, FileEntry>,
): boolean {
  const moduleNames = new Set(
    relativeEvidencePaths
      .map((relativePath) => deriveRustModuleName(relativePath))
      .filter((moduleName): moduleName is string => moduleName !== null),
  );
  if (moduleNames.size === 0) {
    return false;
  }

  for (const evidencePath of evidence) {
    if (!evidencePath.endsWith(".rs")) {
      continue;
    }

    const content = readProjectEvidenceText(evidencePath, filesByPath);
    if (!content) {
      continue;
    }

    for (const moduleName of collectRustLocalImportModules(content)) {
      if (moduleName && moduleNames.has(moduleName)) {
        return true;
      }
    }
  }

  return false;
}

function hasSyntheticSourceMarkerFact(
  root: string,
  evidence: readonly string[],
): boolean {
  let matchedCount = 0;

  for (const evidencePath of evidence) {
    if (inferSyntheticProjectRoot(evidencePath) === root) {
      matchedCount += 1;
      if (matchedCount >= 2) {
        return true;
      }
    }
  }

  return false;
}

function hasPackageLayoutFact(
  root: string,
  family: RepositoryProjectFamily,
  evidence: readonly string[],
): boolean {
  const relativeEvidencePaths = evidence
    .map((evidencePath) => toProjectRelativeEvidencePath(root, evidencePath))
    .filter((path): path is string => path !== null);
  if (relativeEvidencePaths.length === 0) {
    return false;
  }

  switch (family) {
    case "python":
      return relativeEvidencePaths.some(
        (relativePath) =>
          relativePath.endsWith("/__init__.py") || relativePath === "__init__.py",
      );
    case "java":
      return looksLikeJavaPackageRoot(root);
    case "go":
      return relativeEvidencePaths.some(
        (relativePath) =>
          /^(internal|pkg|cmd)\/[^/]+\/.+\.go$/i.test(relativePath),
      );
    case "rust":
      return relativeEvidencePaths.some(
        (relativePath) =>
          relativePath === "src/lib.rs" ||
          relativePath === "src/main.rs" ||
          relativePath.startsWith("src/bin/"),
      );
    default:
      return false;
  }
}

function toProjectRelativeEvidencePath(
  root: string,
  evidencePath: string,
): string | null {
  const normalizedEvidencePath = evidencePath.replace(/\\/g, "/");
  if (root === ".") {
    return normalizedEvidencePath;
  }

  return normalizedEvidencePath.startsWith(`${root}/`)
    ? normalizedEvidencePath.slice(root.length + 1)
    : null;
}

function readProjectEvidenceText(
  evidencePath: string,
  filesByPath: ReadonlyMap<string, FileEntry>,
): string | null {
  const file = filesByPath.get(evidencePath);
  if (!file) {
    return null;
  }

  try {
    return readFileSync(file.absolutePath, "utf8");
  } catch {
    return null;
  }
}

function collectAncestorRootCandidates(filePath: string): readonly string[] {
  const candidates: string[] = [];
  let current = dirname(filePath).replace(/\\/g, "/");

  while (current && current !== ".") {
    candidates.push(current);
    const parent = dirname(current).replace(/\\/g, "/");
    if (parent === current) {
      break;
    }
    current = parent;
  }

  candidates.push(".");
  return candidates;
}

function collectPythonAbsoluteImportSpecifiers(
  content: string,
): readonly string[] {
  const specifiers = new Set<string>();

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*/, "").trim();
    if (!line) {
      continue;
    }

    const fromMatch = line.match(/^from\s+([.\w]+)\s+import\b/);
    if (fromMatch?.[1] && !fromMatch[1].startsWith(".")) {
      specifiers.add(fromMatch[1]);
    }

    const importMatch = line.match(/^import\s+(.+)$/);
    if (!importMatch?.[1]) {
      continue;
    }

    for (const clause of importMatch[1].split(",")) {
      const moduleSpecifier =
        clause.trim().split(/\s+as\s+/i)[0]?.trim() ?? "";
      if (moduleSpecifier) {
        specifiers.add(moduleSpecifier);
      }
    }
  }

  return [...specifiers];
}

function collectPythonCandidatePeerPaths(params: {
  filePath: string;
  filesByPath: ReadonlyMap<string, FileEntry>;
}): readonly string[] {
  const fileDirectory = dirname(params.filePath).replace(/\\/g, "/");
  const peerPaths = new Set<string>();
  const syntheticRoot = inferSyntheticProjectRoot(params.filePath);

  for (const siblingPath of params.filesByPath.keys()) {
    if (
      siblingPath !== params.filePath &&
      siblingPath.endsWith(".py") &&
      (dirname(siblingPath).replace(/\\/g, "/") === fileDirectory ||
        (syntheticRoot !== null &&
          inferSyntheticProjectRoot(siblingPath) === syntheticRoot))
    ) {
      peerPaths.add(siblingPath);
    }
  }

  return [...peerPaths];
}

function hasPythonModuleUnderRoot(
  root: string,
  moduleSpecifier: string,
  filesByPath: ReadonlyMap<string, FileEntry>,
): boolean {
  const normalizedRoot = root === "." ? "" : `${root}/`;
  const modulePath = moduleSpecifier.replace(/\./g, "/");
  return (
    filesByPath.has(`${normalizedRoot}${modulePath}.py`) ||
    filesByPath.has(`${normalizedRoot}${modulePath}/__init__.py`)
  );
}

function collectGoImportSpecifiers(content: string): readonly string[] {
  const imports: string[] = [];
  let inImportBlock = false;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }

    if (/^import\s*\($/.test(line)) {
      inImportBlock = true;
      continue;
    }

    if (inImportBlock) {
      if (line === ")") {
        inImportBlock = false;
        continue;
      }

      const match = line.match(/^(?:[._A-Za-z][\w]*\s+)?\"([^\"]+)\"$/);
      if (match?.[1]) {
        imports.push(match[1]);
      }
      continue;
    }

    const match = line.match(/^import\s+(?:[._A-Za-z][\w]*\s+)?\"([^\"]+)\"$/);
    if (match?.[1]) {
      imports.push(match[1]);
    }
  }

  return imports;
}

function looksLikeLocalGoImportSpecifier(specifier: string): boolean {
  return !specifier.includes(".");
}

function collectGoPackageName(content: string): string | null {
  const packageMatch = content.match(/^\s*package\s+([A-Za-z_][A-Za-z0-9_]*)\s*$/m);
  return packageMatch?.[1] ?? null;
}

function collectGoCandidatePeerPaths(params: {
  filePath: string;
  content: string;
  filesByPath: ReadonlyMap<string, FileEntry>;
}): readonly string[] {
  const peerPaths = new Set<string>();
  const fileDirectory = dirname(params.filePath).replace(/\\/g, "/");
  const packageName = collectGoPackageName(params.content);
  const syntheticRoot = inferSyntheticProjectRoot(params.filePath);

  for (const siblingPath of params.filesByPath.keys()) {
    if (
      siblingPath === params.filePath ||
      !siblingPath.endsWith(".go")
    ) {
      continue;
    }

    if (dirname(siblingPath).replace(/\\/g, "/") === fileDirectory) {
      if (!packageName) {
        peerPaths.add(siblingPath);
        continue;
      }

      const siblingContent = readProjectEvidenceText(siblingPath, params.filesByPath);
      if (!siblingContent || collectGoPackageName(siblingContent) !== packageName) {
        continue;
      }

      peerPaths.add(siblingPath);
      continue;
    }

    if (
      syntheticRoot !== null &&
      inferSyntheticProjectRoot(siblingPath) === syntheticRoot
    ) {
      peerPaths.add(siblingPath);
    }
  }

  return [...peerPaths];
}

function hasGoImportTargetUnderRoot(
  root: string,
  importSpecifier: string,
  filesByPath: ReadonlyMap<string, FileEntry>,
): boolean {
  const normalizedRoot = root === "." ? "" : `${root}/`;
  const expectedDirectory = `${normalizedRoot}${importSpecifier}`;

  for (const filePath of filesByPath.keys()) {
    if (
      filePath.startsWith(`${expectedDirectory}/`) &&
      filePath.endsWith(".go")
    ) {
      return true;
    }
  }

  return false;
}

function collectJavaPackageSegments(content: string): readonly string[] {
  const packageMatch = content.match(/^\s*package\s+([A-Za-z_][\w.]*)\s*;/m);
  return packageMatch?.[1]?.split(".").filter(Boolean) ?? [];
}

type JavaImportTarget = {
  packageSegments: readonly string[];
  importSegments: readonly string[];
  isWildcard: boolean;
};

function collectJavaImportTargets(content: string): readonly JavaImportTarget[] {
  const targets: JavaImportTarget[] = [];

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    const match = line.match(/^import\s+([A-Za-z_][\w.]*)(\.\*)?\s*;/);
    if (!match?.[1]) {
      continue;
    }

    const importSegments = match[1].split(".").filter(Boolean);
    if (importSegments.length === 0) {
      continue;
    }

    const isWildcard = Boolean(match[2]);
    const packageSegments = isWildcard
      ? importSegments
      : importSegments.slice(0, -1);
    targets.push({
      packageSegments,
      importSegments,
      isWildcard,
    });
  }

  return targets;
}

function countCommonPrefixSegments(
  left: readonly string[],
  right: readonly string[],
): number {
  const limit = Math.min(left.length, right.length);
  let index = 0;
  while (index < limit && left[index] === right[index]) {
    index += 1;
  }
  return index;
}

function hasJavaImportTargetUnderRoot(
  root: string,
  target: JavaImportTarget,
  filesByPath: ReadonlyMap<string, FileEntry>,
): boolean {
  const normalizedRoot = root === "." ? "" : `${root}/`;
  const relativePath = target.importSegments.join("/");
  if (target.isWildcard) {
    const expectedDirectory = `${normalizedRoot}${relativePath}`;
    for (const filePath of filesByPath.keys()) {
      if (
        filePath.startsWith(`${expectedDirectory}/`) &&
        filePath.endsWith(".java")
      ) {
        return true;
      }
    }
    return false;
  }

  return filesByPath.has(`${normalizedRoot}${relativePath}.java`);
}

function trimJavaImportTargetToRootPrefix(
  root: string,
  target: JavaImportTarget,
): JavaImportTarget | null {
  const packagePrefix = deriveJavaPackagePrefix(root);
  if (!packagePrefix) {
    return target;
  }

  const prefixSegments = packagePrefix.split(".").filter(Boolean);
  if (prefixSegments.length === 0) {
    return target;
  }

  for (let index = 0; index < prefixSegments.length; index += 1) {
    if (target.importSegments[index] !== prefixSegments[index]) {
      return null;
    }
  }

  const trimmedPackageSegments = target.packageSegments.slice(prefixSegments.length);
  const trimmedImportSegments = target.isWildcard
    ? trimmedPackageSegments
    : [
        ...trimmedPackageSegments,
        target.importSegments[target.importSegments.length - 1] ?? "",
      ].filter(Boolean);

  return {
    packageSegments: trimmedPackageSegments,
    importSegments: trimmedImportSegments,
    isWildcard: target.isWildcard,
  };
}

function selectBestJavaImportProjectRootCandidate(params: {
  candidateRoots: readonly string[];
  importTargets: readonly JavaImportTarget[];
  filesByPath: ReadonlyMap<string, FileEntry>;
}): string | null {
  let bestCandidate: {
    root: string;
    matchedImportCount: number;
  } | null = null;

  for (const root of params.candidateRoots) {
    let matchedImportCount = 0;

    for (const importTarget of params.importTargets) {
      const resolvedImportTarget = trimJavaImportTargetToRootPrefix(
        root,
        importTarget,
      );
      if (
        resolvedImportTarget &&
        hasJavaImportTargetUnderRoot(root, resolvedImportTarget, params.filesByPath)
      ) {
        matchedImportCount += 1;
      }
    }

    if (matchedImportCount === 0) {
      continue;
    }

    if (
      bestCandidate === null ||
      matchedImportCount > bestCandidate.matchedImportCount ||
      (matchedImportCount === bestCandidate.matchedImportCount &&
        compareSyntheticRootSpecificity(root, bestCandidate.root) < 0)
    ) {
      bestCandidate = {
        root,
        matchedImportCount,
      };
    }
  }

  return bestCandidate?.root ?? null;
}

function collectRustLocalImportModules(content: string): readonly string[] {
  const moduleNames = new Set<string>();
  const matches = content.matchAll(
    /\b(?:use\s+)?(?:crate|super)(?:::(?:super|[A-Za-z_][A-Za-z0-9_]*))+/g,
  );
  for (const match of matches) {
    const moduleName = extractRustLocalImportModuleName(match[0] ?? "");
    if (moduleName) {
      moduleNames.add(moduleName);
    }
  }
  for (const moduleName of collectRustDeclaredSubmoduleNames(content)) {
    moduleNames.add(moduleName);
  }
  for (const match of content.matchAll(
    /^\s*(?:(?:pub(?:\([^)]*\))?)\s+)?use\s+([A-Za-z_][A-Za-z0-9_]*)(?:::|\s*[::{;])/gm,
  )) {
    const moduleName = match[1] ?? "";
    if (
      moduleName &&
      moduleName !== "crate" &&
      moduleName !== "self" &&
      moduleName !== "super"
    ) {
      moduleNames.add(moduleName);
    }
  }
  return [...moduleNames];
}

function inferJavaPackageLayoutProjectRoot(params: {
  filePath: string;
  packageSegments: readonly string[];
}): string | null {
  if (params.packageSegments.length < 2) {
    return null;
  }

  const directorySegments = dirname(params.filePath)
    .replace(/\\/g, "/")
    .split("/")
    .filter(Boolean);
  const packageStartIndex = directorySegments.length - params.packageSegments.length;
  if (packageStartIndex < 0) {
    return null;
  }

  for (let index = 0; index < params.packageSegments.length; index += 1) {
    if (directorySegments[packageStartIndex + index] !== params.packageSegments[index]) {
      return null;
    }
  }

  const packageRootDepth = Math.min(2, params.packageSegments.length);
  const rootSegments = [
    ...directorySegments.slice(0, packageStartIndex),
    ...params.packageSegments.slice(0, packageRootDepth),
  ];

  return rootSegments.length > 0 ? rootSegments.join("/") : ".";
}

function inferRustSiblingModuleProjectRoot(params: {
  filePath: string;
  content: string;
  filesByPath: ReadonlyMap<string, FileEntry>;
  cache: Map<string, string | null>;
  activePaths: ReadonlySet<string>;
}): string | null {
  const siblingModuleRoots = collectRustSiblingModulePaths({
    filePath: params.filePath,
    content: params.content,
    filesByPath: params.filesByPath,
  })
    .map((siblingModulePath) =>
      inferRustImportProjectRootInternal({
        filePath: siblingModulePath,
        filesByPath: params.filesByPath,
        cache: params.cache,
        activePaths: params.activePaths,
      }),
    )
    .filter((root): root is string => root !== null);

  return selectMostSpecificFrequentRoot(siblingModuleRoots);
}

function extractRustLocalImportModuleName(importPath: string): string | null {
  const segments = importPath
    .replace(/^use\s+/, "")
    .split("::")
    .filter(Boolean);
  if (segments.length < 2) {
    return null;
  }

  for (let index = 1; index < segments.length; index += 1) {
    const segment = segments[index];
    if (segment !== "super") {
      return segment;
    }
  }

  return null;
}

function collectRustSiblingModulePaths(params: {
  filePath: string;
  content: string;
  filesByPath: ReadonlyMap<string, FileEntry>;
}): readonly string[] {
  return basename(params.filePath).toLowerCase() === "mod.rs"
    ? collectRustDeclaredSiblingModulePaths(params)
    : collectRustCandidatePeerModulePaths(params);
}

function collectRustDeclaredSubmoduleNames(content: string): readonly string[] {
  const moduleNames = new Set<string>();

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/\/\/.*$/, "").trim();
    const match = line.match(
      /^(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_][A-Za-z0-9_]*)\s*;\s*$/,
    );
    if (match?.[1]) {
      moduleNames.add(match[1]);
    }
  }

  return [...moduleNames];
}

function collectRustDeclaredSiblingModulePaths(params: {
  filePath: string;
  content: string;
  filesByPath: ReadonlyMap<string, FileEntry>;
}): readonly string[] {
  const moduleDirectory = dirname(params.filePath).replace(/\\/g, "/");
  const modulePaths = new Set<string>();

  for (const moduleName of collectRustDeclaredSubmoduleNames(params.content)) {
    const fileModulePath = `${moduleDirectory}/${moduleName}.rs`;
    if (params.filesByPath.has(fileModulePath)) {
      modulePaths.add(fileModulePath);
    }

    const directoryModulePath = `${moduleDirectory}/${moduleName}/mod.rs`;
    if (params.filesByPath.has(directoryModulePath)) {
      modulePaths.add(directoryModulePath);
    }
  }

  return [...modulePaths];
}

function collectRustCandidatePeerModulePaths(params: {
  filePath: string;
  filesByPath: ReadonlyMap<string, FileEntry>;
}): readonly string[] {
  const moduleDirectory = dirname(params.filePath).replace(/\\/g, "/");
  const modulePaths = new Set<string>();
  const syntheticRoot = inferSyntheticProjectRoot(params.filePath);

  for (const siblingPath of params.filesByPath.keys()) {
    if (
      siblingPath !== params.filePath &&
      siblingPath.endsWith(".rs") &&
      (dirname(siblingPath).replace(/\\/g, "/") === moduleDirectory ||
        (syntheticRoot !== null &&
          inferSyntheticProjectRoot(siblingPath) === syntheticRoot))
    ) {
      modulePaths.add(siblingPath);
    }
  }

  return [...modulePaths];
}

function selectMostSpecificFrequentRoot(roots: readonly string[]): string | null {
  let bestRoot: string | null = null;
  let bestCount = 0;
  const counts = new Map<string, number>();

  for (const root of roots) {
    counts.set(root, (counts.get(root) ?? 0) + 1);
  }

  for (const [root, count] of counts.entries()) {
    if (
      bestRoot === null ||
      count > bestCount ||
      (count === bestCount &&
        compareSyntheticRootSpecificity(root, bestRoot) < 0)
    ) {
      bestRoot = root;
      bestCount = count;
    }
  }

  return bestRoot;
}

function hasRustModuleUnderRoot(
  root: string,
  moduleName: string,
  filesByPath: ReadonlyMap<string, FileEntry>,
): boolean {
  const normalizedRoot = root === "." ? "" : `${root}/`;
  return (
    filesByPath.has(`${normalizedRoot}src/${moduleName}.rs`) ||
    filesByPath.has(`${normalizedRoot}src/${moduleName}/mod.rs`)
  );
}

function deriveJavaPackagePrefix(root: string): string | null {
  const segments = root.split("/").filter(Boolean);
  let markerIndex = -1;
  for (let index = 0; index < segments.length; index += 1) {
    if (SYNTHETIC_SOURCE_DIRECTORY_MARKERS.has(segments[index] ?? "")) {
      markerIndex = index;
    }
  }

  const packageSegments =
    markerIndex >= 0 ? segments.slice(markerIndex + 1) : segments.slice(-2);
  if (packageSegments.length === 0) {
    return null;
  }

  return packageSegments.join(".");
}

function deriveRustModuleName(relativePath: string): string | null {
  const normalizedPath = relativePath.replace(/\\/g, "/");
  if (!normalizedPath.startsWith("src/")) {
    return null;
  }

  if (/^src\/(main|lib)\.rs$/.test(normalizedPath)) {
    return null;
  }

  if (normalizedPath.startsWith("src/bin/")) {
    return null;
  }

  if (normalizedPath.endsWith("/mod.rs")) {
    const segments = normalizedPath.split("/");
    return segments[segments.length - 2] ?? null;
  }

  return basename(normalizedPath, ".rs");
}

function looksLikeJavaPackageRoot(root: string): boolean {
  if (root === ".") {
    return false;
  }

  const segments = root.split("/").filter(Boolean);
  if (segments.length < 3) {
    return false;
  }

  const trailingSegments = segments.slice(-2);
  return trailingSegments.every((segment) =>
    /^[a-z][a-z0-9_]*$/i.test(segment) && segment === segment.toLowerCase(),
  );
}

export function resolvePrimaryProjectFactSource(
  factSources: Iterable<RepositoryProjectFactSource>,
): RepositoryProjectFactSource {
  let resolved: RepositoryProjectFactSource | null = null;

  for (const factSource of factSources) {
    if (
      resolved === null ||
      compareProjectFactSources(factSource, resolved) < 0
    ) {
      resolved = factSource;
    }
  }

  return resolved ?? "synthetic-source-markers";
}

function classifyRepositoryProjectEvidenceSource(
  family: RepositoryProjectFamily,
  baseName: string,
): RepositoryProjectFactSource | null {
  switch (family) {
    case "js-ts":
      if (baseName === "package.json") {
        return "manifest";
      }
      if (
        baseName === "package-lock.json" ||
        baseName === "pnpm-lock.yaml" ||
        baseName === "yarn.lock" ||
        baseName === "bun.lock" ||
        baseName === "bun.lockb"
      ) {
        return "lockfile";
      }
      return JS_TS_MARKERS.has(baseName) || /^tsconfig\..+\.json$/i.test(baseName)
        ? "config"
        : null;
    case "python":
      if (
        baseName === "pyproject.toml" ||
        baseName === "setup.py" ||
        baseName === "setup.cfg" ||
        /^requirements(?:[-_.].+)?\.txt$/i.test(baseName) ||
        baseName === "pipfile"
      ) {
        return "manifest";
      }
      if (baseName === "pipfile.lock" || baseName === "poetry.lock" || baseName === "uv.lock") {
        return "lockfile";
      }
      return PYTHON_MARKERS.has(baseName) ? "config" : null;
    case "java":
      return JAVA_MARKERS.has(baseName)
        ? baseName === "pom.xml"
          ? "manifest"
          : "build"
        : null;
    case "go":
      if (baseName === "go.mod") {
        return "manifest";
      }
      return GO_MARKERS.has(baseName)
        ? baseName === "go.sum"
          ? "lockfile"
          : "config"
        : null;
    case "rust":
      return RUST_MARKERS.has(baseName)
        ? baseName === "cargo.toml"
          ? "manifest"
          : "lockfile"
        : null;
    default:
      return null;
  }
}

function compareProjectFactSources(
  left: RepositoryProjectFactSource,
  right: RepositoryProjectFactSource,
): number {
  return getProjectFactSourcePriority(left) - getProjectFactSourcePriority(right);
}

function getProjectFactSourcePriority(
  factSource: RepositoryProjectFactSource,
): number {
  switch (factSource) {
    case "manifest":
      return 0;
    case "build":
      return 1;
    case "config":
      return 2;
    case "lockfile":
      return 3;
    case "import":
      return 4;
    case "package-layout":
      return 5;
    case "synthetic-source-markers":
      return 6;
    default:
      return Number.MAX_SAFE_INTEGER;
  }
}

function isPathWithinRoot(path: string, root: string): boolean {
  return root === "." ? true : path === root || path.startsWith(`${root}/`);
}
