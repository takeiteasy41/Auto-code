import { mkdir, readFile, writeFile } from "node:fs/promises";
import {
  getRepositoryAutoCuratedContextMemoryPath,
  getRepositoryContextMemoryPath,
  getRepositoryKnowledgeDir,
  getRepositorySummaryKnowledgePath,
} from "./repositoryKnowledgeLayout.js";
import { countCodeFiles } from "./repositoryCodeExtensions.js";
import { summarizeExternalDependencies } from "./dependencyEdgeSummary.js";
import {
  deriveRepositoryProjectFactSources,
  resolvePrimaryProjectFactSource,
} from "./repositoryProjectDetection.js";
import {
  buildAutoCuratedRepositoryKnowledgeMemoryArtifact,
  buildRepositoryKnowledgeMemoryArtifact,
} from "./repositoryKnowledgeMemoryArtifact.js";
import { buildRepositoryProjectModels } from "./repositoryProjectModel.js";
import { createRepositoryKnowledgeSnapshot } from "./repositoryKnowledgeSnapshot.js";
import { createRepositorySummaryFingerprint } from "./repositorySummaryFingerprint.js";
import {
  mergeRepositorySymbolDefinitionEntries,
  scanRepositorySymbolDefinitions,
} from "./repositorySymbolDefinitions.js";
import { scanRepositoryNonJsTsSemanticIr } from "./repositoryNonJsTsSemanticIr.js";
import {
  scanRepositorySemanticJsTsExportDefinitions,
  scanRepositorySemanticJsTsSymbolReferences,
} from "./repositorySemanticJsTsSymbolReferences.js";
import { CURRENT_REPOSITORY_SEMANTIC_SCHEMA_VERSION } from "./repositorySemanticSchema.js";
import type {
  CreateRepositoryKnowledgeStoreRequest,
  PersistRepositoryKnowledgeRequest,
  RepositoryContextMemorySource,
  RepositoryKnowledgeSnapshot,
} from "./repositoryKnowledgeTypes.js";
import type {
  ExternalDependencyReferenceEntry,
  RepoSummary,
  RepositoryProjectFactSource,
  RepositoryProjectSignal,
  RepositorySymbolDefinitionEntry,
  RepositorySymbolReferenceEdgeEntry,
} from "./types.js";

export interface RepositoryKnowledgeStore {
  readSummarySnapshot(): Promise<RepositoryKnowledgeSnapshot | null>;
  writeSummarySnapshot(
    params: PersistRepositoryKnowledgeRequest,
  ): Promise<RepositoryKnowledgeSnapshot>;
}

export class FileRepositoryKnowledgeStore implements RepositoryKnowledgeStore {
  private readonly workspaceRoot: string;

  constructor(params: CreateRepositoryKnowledgeStoreRequest) {
    this.workspaceRoot = params.workspaceRoot;
  }

  async readSummarySnapshot(): Promise<RepositoryKnowledgeSnapshot | null> {
    const path = getRepositorySummaryKnowledgePath(this.workspaceRoot);

    let raw: string;
    try {
      raw = await readFile(path, "utf8");
    } catch (error) {
      if (isFileNotFoundError(error) || isRepositoryKnowledgePersistenceError(error)) {
        return null;
      }

      throw error;
    }

    let snapshot: RepositoryKnowledgeSnapshot | null;
    try {
      snapshot = await parseRepositoryKnowledgeSnapshot(raw);
    } catch (error) {
      if (isRepositoryKnowledgeSnapshotParseError(error)) {
        return null;
      }

      throw error;
    }
    if (!snapshot) {
      return null;
    }

    return applyPreferredRepositoryContextMemory({
      workspaceRoot: this.workspaceRoot,
      snapshot,
    });
  }

  async writeSummarySnapshot(
    params: PersistRepositoryKnowledgeRequest,
  ): Promise<RepositoryKnowledgeSnapshot> {
    const dir = getRepositoryKnowledgeDir(this.workspaceRoot);
    await mkdir(dir, { recursive: true });

    const curatedContextMemory = await loadCuratedRepositoryContextMemory(
      this.workspaceRoot,
    );
    const autoCuratedContextMemory =
      buildAutoCuratedRepositoryKnowledgeMemoryArtifact({
        summary: params.summary,
      });
    await persistAutoCuratedRepositoryContextMemory({
      workspaceRoot: this.workspaceRoot,
      contextMemory: autoCuratedContextMemory,
    });
    const snapshot = createRepositoryKnowledgeSnapshot({
      summary: params.summary,
      contextMemory: curatedContextMemory ?? autoCuratedContextMemory,
      contextMemorySource: curatedContextMemory
        ? "curated-file"
        : "auto-curated-file",
    });

    try {
      await writeFile(
        getRepositorySummaryKnowledgePath(this.workspaceRoot),
        JSON.stringify(snapshot, null, 2),
        "utf8",
      );
    } catch (error) {
      if (!isRepositoryKnowledgePersistenceError(error)) {
        throw error;
      }
    }

    return snapshot;
  }
}

export function createRepositoryKnowledgeStore(
  params: CreateRepositoryKnowledgeStoreRequest,
): RepositoryKnowledgeStore {
  return new FileRepositoryKnowledgeStore(params);
}

function parseRepositoryKnowledgeSnapshot(
  raw: string,
): Promise<RepositoryKnowledgeSnapshot | null> {
  const parsed = JSON.parse(raw) as unknown;
  const missingSymbolDefinitions = isSummaryFieldMissing(
    parsed,
    "symbolDefinitions",
  );
  const missingSymbolReferenceEdges = isSummaryFieldMissing(
    parsed,
    "symbolReferenceEdges",
  );

  const snapshot = normalizeRepositoryKnowledgeSnapshot(parsed);
  if (!snapshot) {
    return Promise.resolve(null);
  }

  if (!missingSymbolDefinitions && !missingSymbolReferenceEdges) {
    return Promise.resolve(snapshot);
  }

  return backfillRepositorySymbolKnowledge(snapshot, {
    missingSymbolDefinitions,
    missingSymbolReferenceEdges,
  });
}

function normalizeRepositoryKnowledgeSnapshot(
  value: unknown,
): RepositoryKnowledgeSnapshot | null {
  if (!value || typeof value !== "object") {
    return null;
  }

  const snapshot = value as Partial<RepositoryKnowledgeSnapshot>;
  if (typeof snapshot.savedAt !== "string") {
    return null;
  }

  if (
    typeof snapshot.semanticSchemaVersion !== "number" ||
    snapshot.semanticSchemaVersion !== CURRENT_REPOSITORY_SEMANTIC_SCHEMA_VERSION
  ) {
    return null;
  }

  const summary = normalizeRepoSummary(snapshot.summary);
  if (!summary) {
    return null;
  }

    return {
      savedAt: snapshot.savedAt,
      semanticSchemaVersion: snapshot.semanticSchemaVersion,
      summaryFingerprint:
        typeof snapshot.summaryFingerprint === "string"
          ? snapshot.summaryFingerprint
          : createRepositorySummaryFingerprint(summary.files),
      contextMemory:
        typeof snapshot.contextMemory === "string" &&
        snapshot.contextMemory.trim().length > 0
          ? snapshot.contextMemory
          : buildRepositoryKnowledgeMemoryArtifact({
              summary,
              snapshotSavedAt: snapshot.savedAt,
            }),
      contextMemorySource: resolveRepositoryContextMemorySource(
        snapshot.contextMemorySource,
      ),
      summary,
    };
}

function normalizeRepoSummary(value: unknown): RepoSummary | null {
  if (!value || typeof value !== "object") {
    return null;
  }

  const summary = value as Partial<RepoSummary> & {
    projects?: unknown;
    externalDependencyReferences?: unknown;
    semanticSchemaVersion?: unknown;
    semanticDocuments?: unknown;
    symbolDefinitions?: unknown;
    symbolReferenceEdges?: unknown;
  };
  if (
    typeof summary.workspaceRoot === "string" &&
    typeof summary.scannedAt === "string" &&
    typeof summary.semanticSchemaVersion === "number" &&
    typeof summary.totalFiles === "number" &&
    typeof summary.codeFiles === "number" &&
    Array.isArray(summary.directories) &&
    Array.isArray(summary.topExtensions) &&
    Array.isArray(summary.files) &&
    summary.files.every(isFileEntry) &&
    Array.isArray(summary.edges) &&
    Array.isArray(summary.externalDependencies)
  ) {
    const files = summary.files;
    const projects = normalizeRepositoryProjects(summary.projects, files);
    const externalDependencyReferences =
      normalizeExternalDependencyReferenceEntries(
        summary.externalDependencyReferences,
        summary.edges,
      );
    const semanticDocuments = normalizeRepositorySemanticDocuments(
      summary.semanticDocuments,
    );
    const symbolDefinitions = normalizeRepositorySymbolDefinitions(
      summary.symbolDefinitions,
    );
    const symbolReferenceEdges = normalizeRepositorySymbolReferenceEdges(
      summary.symbolReferenceEdges,
    );
    if (projects === null) {
      return null;
    }
    if (externalDependencyReferences === null) {
      return null;
    }
    if (semanticDocuments === null) {
      return null;
    }
    if (symbolDefinitions === null) {
      return null;
    }
    if (symbolReferenceEdges === null) {
      return null;
    }

    return {
      workspaceRoot: summary.workspaceRoot,
      scannedAt: summary.scannedAt,
      semanticSchemaVersion: summary.semanticSchemaVersion,
      totalFiles: summary.totalFiles,
      codeFiles: countCodeFiles(summary.files),
      directories: summary.directories,
      topExtensions: summary.topExtensions,
      files: summary.files,
      edges: summary.edges,
      externalDependencies: summarizeExternalDependencies(
        externalDependencyReferences,
      ),
      externalDependencyReferences,
      semanticDocuments,
      symbolDefinitions,
      symbolReferenceEdges,
      projects,
    };
  }

  return null;
}

function normalizeRepositoryProjects(
  value: unknown,
  files: RepoSummary["files"],
): RepoSummary["projects"] | null {
  const filesByPath = new Map(files.map((file) => [file.path, file] as const));

  if (value === undefined) {
    return buildRepositoryProjectModels({
      files,
    });
  }

  if (!Array.isArray(value)) {
    return null;
  }

  const signals = value
    .map((project) => normalizeRepositoryProjectSignal(project, filesByPath))
    .filter((project): project is RepositoryProjectSignal => project !== null);
  if (signals.length !== value.length) {
    return null;
  }

  return buildRepositoryProjectModels({
    projects: signals,
    files,
  });
}

function normalizeExternalDependencyReferenceEntries(
  value: unknown,
  edges: RepoSummary["edges"],
): readonly ExternalDependencyReferenceEntry[] | null {
  if (value === undefined) {
    return deriveExternalDependencyReferenceEntriesFromEdges(edges);
  }

  if (!Array.isArray(value) || !value.every(isExternalDependencyReferenceEntry)) {
    return null;
  }

  return value.map((entry) => ({
    path: entry.path,
    name: entry.name,
    count: entry.count,
  }));
}

function normalizeRepositorySymbolDefinitions(
  value: unknown,
): readonly RepositorySymbolDefinitionEntry[] | null {
  if (value === undefined) {
    return [];
  }

  if (!Array.isArray(value) || !value.every(isRepositorySymbolDefinitionEntry)) {
    return null;
  }

  return value.map((entry) => ({
    name: entry.name,
    kind: entry.kind,
    path: entry.path,
    line: entry.line,
    family: entry.family,
    root: entry.root,
    signature: entry.signature,
  }));
}

function normalizeRepositorySemanticDocuments(
  value: unknown,
): RepoSummary["semanticDocuments"] | null {
  if (value === undefined) {
    return [];
  }

  if (!Array.isArray(value) || !value.every(isRepositorySemanticDocumentEntry)) {
    return null;
  }

  return value.map((entry) => ({
    family: entry.family,
    root: entry.root,
    path: entry.path,
    parser: entry.parser,
    definitions: entry.definitions.map((definition) => ({
      name: definition.name,
      kind: definition.kind,
      line: definition.line,
      signature: definition.signature,
    })),
    bindings: entry.bindings.map((binding) => ({
      kind: binding.kind,
      localName: binding.localName,
      importedName: binding.importedName,
      modulePath: binding.modulePath,
      line: binding.line,
      column: binding.column,
      isPublic: binding.isPublic,
    })),
    reexports: entry.reexports.map((reexport) => ({
      localName: reexport.localName,
      sourceModulePath: reexport.sourceModulePath,
      sourceName: reexport.sourceName,
      line: reexport.line,
      column: reexport.column,
      isPublic: reexport.isPublic,
    })),
    occurrences: entry.occurrences.map((occurrence) => ({
      qualifierName: occurrence.qualifierName,
      memberName: occurrence.memberName,
      usageKind: occurrence.usageKind,
      line: occurrence.line,
      column: occurrence.column,
    })),
  }));
}

function normalizeRepositorySymbolReferenceEdges(
  value: unknown,
): readonly RepositorySymbolReferenceEdgeEntry[] | null {
  if (value === undefined) {
    return [];
  }

  if (
    !Array.isArray(value) ||
    !value.every(isRepositorySymbolReferenceEdgeEntry)
  ) {
    return null;
  }

  return value.map((entry) => ({
    definitionName: entry.definitionName,
    definitionKind: entry.definitionKind,
    definitionPath: entry.definitionPath,
    definitionLine: entry.definitionLine,
    referencePath: entry.referencePath,
    referenceLine: entry.referenceLine,
    referenceColumn: entry.referenceColumn,
    usageKind: entry.usageKind,
    family: entry.family,
    root: entry.root,
    source: entry.source ?? "semantic",
    ...(entry.resolutionKind !== undefined
      ? { resolutionKind: entry.resolutionKind }
      : {}),
    ...(entry.resolutionDetail !== undefined
      ? { resolutionDetail: entry.resolutionDetail }
      : {}),
  }));
}

function isFileEntry(value: unknown): boolean {
  if (!value || typeof value !== "object") {
    return false;
  }

  const file = value as {
    path?: unknown;
    absolutePath?: unknown;
    extension?: unknown;
    size?: unknown;
    modifiedAt?: unknown;
  };

  return (
    typeof file.path === "string" &&
    typeof file.absolutePath === "string" &&
    typeof file.extension === "string" &&
    typeof file.size === "number" &&
    typeof file.modifiedAt === "string"
  );
}

function normalizeRepositoryProjectSignal(
  value: unknown,
  filesByPath: ReadonlyMap<string, RepoSummary["files"][number]>,
): RepositoryProjectSignal | null {
  if (!value || typeof value !== "object") {
    return null;
  }

  const signal = value as {
    root?: unknown;
    family?: unknown;
    evidence?: unknown;
    rootSource?: unknown;
    factSources?: unknown;
  };

  if (
    typeof signal.root !== "string" ||
    !isRepositoryProjectFamily(signal.family) ||
    !Array.isArray(signal.evidence) ||
    !signal.evidence.every((item) => typeof item === "string")
  ) {
    return null;
  }
  const family = signal.family as RepositoryProjectSignal["family"];

  const factSources = normalizeRepositoryProjectFactSources(
    signal.root,
    family,
    signal.evidence,
    signal.factSources,
    filesByPath,
  );
  if (factSources === null) {
    return null;
  }

  return {
    root: signal.root,
    family,
    evidence: signal.evidence,
    rootSource: isRepositoryProjectFactSource(signal.rootSource)
      ? signal.rootSource
      : resolvePrimaryProjectFactSource(factSources),
    factSources,
  };
}

function normalizeRepositoryProjectFactSources(
  root: string,
  family: RepositoryProjectSignal["family"],
  evidence: readonly string[],
  value: unknown,
  filesByPath: ReadonlyMap<string, RepoSummary["files"][number]>,
): readonly RepositoryProjectFactSource[] | null {
  if (value === undefined) {
    return deriveRepositoryProjectFactSources({
      root,
      family,
      evidence,
      filesByPath,
    });
  }

  if (
    !Array.isArray(value) ||
    !value.every((item) => isRepositoryProjectFactSource(item))
  ) {
    return null;
  }

  return value;
}

function isExternalDependencyReferenceEntry(
  value: unknown,
): value is ExternalDependencyReferenceEntry {
  if (!value || typeof value !== "object") {
    return false;
  }

  const entry = value as {
    path?: unknown;
    name?: unknown;
    count?: unknown;
  };

  return (
    typeof entry.path === "string" &&
    typeof entry.name === "string" &&
    typeof entry.count === "number"
  );
}

function isRepositorySymbolDefinitionEntry(
  value: unknown,
): value is RepositorySymbolDefinitionEntry {
  if (!value || typeof value !== "object") {
    return false;
  }

  const entry = value as {
    name?: unknown;
    kind?: unknown;
    path?: unknown;
    line?: unknown;
    family?: unknown;
    root?: unknown;
    signature?: unknown;
  };

  return (
    typeof entry.name === "string" &&
    typeof entry.kind === "string" &&
    typeof entry.path === "string" &&
    typeof entry.line === "number" &&
    (entry.family === null || isRepositoryProjectFamily(entry.family)) &&
    (entry.root === null || typeof entry.root === "string") &&
    typeof entry.signature === "string"
  );
}

function isRepositorySemanticDocumentEntry(
  value: unknown,
): value is RepoSummary["semanticDocuments"][number] {
  if (!value || typeof value !== "object") {
    return false;
  }

  const entry = value as {
    family?: unknown;
    root?: unknown;
    path?: unknown;
    parser?: unknown;
    definitions?: unknown;
    bindings?: unknown;
    reexports?: unknown;
    occurrences?: unknown;
  };

  return (
    (entry.family === "python" ||
      entry.family === "go" ||
      entry.family === "java" ||
      entry.family === "rust") &&
    typeof entry.root === "string" &&
    typeof entry.path === "string" &&
    typeof entry.parser === "string" &&
    Array.isArray(entry.definitions) &&
    entry.definitions.every(isRepositorySemanticDocumentDefinitionEntry) &&
    Array.isArray(entry.bindings) &&
    entry.bindings.every(isRepositorySemanticDocumentBindingEntry) &&
    Array.isArray(entry.reexports) &&
    entry.reexports.every(isRepositorySemanticDocumentReexportEntry) &&
    Array.isArray(entry.occurrences) &&
    entry.occurrences.every(isRepositorySemanticDocumentOccurrenceEntry)
  );
}

function isRepositorySemanticDocumentDefinitionEntry(
  value: unknown,
): boolean {
  if (!value || typeof value !== "object") {
    return false;
  }

  const entry = value as {
    name?: unknown;
    kind?: unknown;
    line?: unknown;
    signature?: unknown;
  };

  return (
    typeof entry.name === "string" &&
    typeof entry.kind === "string" &&
    typeof entry.line === "number" &&
    typeof entry.signature === "string"
  );
}

function isRepositorySemanticDocumentBindingEntry(
  value: unknown,
): boolean {
  if (!value || typeof value !== "object") {
    return false;
  }

  const entry = value as {
    kind?: unknown;
    localName?: unknown;
    importedName?: unknown;
    modulePath?: unknown;
    line?: unknown;
    column?: unknown;
    isPublic?: unknown;
  };

  return (
    (entry.kind === "named-import" ||
      entry.kind === "namespace-import" ||
      entry.kind === "named-reexport") &&
    typeof entry.localName === "string" &&
    (entry.importedName === null || typeof entry.importedName === "string") &&
    typeof entry.modulePath === "string" &&
    typeof entry.line === "number" &&
    typeof entry.column === "number" &&
    typeof entry.isPublic === "boolean"
  );
}

function isRepositorySemanticDocumentReexportEntry(
  value: unknown,
): boolean {
  if (!value || typeof value !== "object") {
    return false;
  }

  const entry = value as {
    localName?: unknown;
    sourceModulePath?: unknown;
    sourceName?: unknown;
    line?: unknown;
    column?: unknown;
    isPublic?: unknown;
  };

  return (
    typeof entry.localName === "string" &&
    typeof entry.sourceModulePath === "string" &&
    typeof entry.sourceName === "string" &&
    typeof entry.line === "number" &&
    typeof entry.column === "number" &&
    typeof entry.isPublic === "boolean"
  );
}

function isRepositorySemanticDocumentOccurrenceEntry(
  value: unknown,
): boolean {
  if (!value || typeof value !== "object") {
    return false;
  }

  const entry = value as {
    qualifierName?: unknown;
    memberName?: unknown;
    usageKind?: unknown;
    line?: unknown;
    column?: unknown;
  };

  return (
    typeof entry.qualifierName === "string" &&
    typeof entry.memberName === "string" &&
    (entry.usageKind === "call" ||
      entry.usageKind === "read" ||
      entry.usageKind === "write") &&
    typeof entry.line === "number" &&
    typeof entry.column === "number"
  );
}

function isRepositorySymbolReferenceEdgeEntry(
  value: unknown,
): value is RepositorySymbolReferenceEdgeEntry {
  if (!value || typeof value !== "object") {
    return false;
  }

  const entry = value as {
    definitionName?: unknown;
    definitionKind?: unknown;
    definitionPath?: unknown;
    definitionLine?: unknown;
    referencePath?: unknown;
    referenceLine?: unknown;
    referenceColumn?: unknown;
    usageKind?: unknown;
    family?: unknown;
    root?: unknown;
    source?: unknown;
    resolutionKind?: unknown;
    resolutionDetail?: unknown;
  };

  return (
    typeof entry.definitionName === "string" &&
    typeof entry.definitionKind === "string" &&
    typeof entry.definitionPath === "string" &&
    typeof entry.definitionLine === "number" &&
    typeof entry.referencePath === "string" &&
    typeof entry.referenceLine === "number" &&
    typeof entry.referenceColumn === "number" &&
    isRepositorySymbolReferenceUsageKind(entry.usageKind) &&
    (entry.family === null || isRepositoryProjectFamily(entry.family)) &&
    (entry.root === null || typeof entry.root === "string") &&
    (entry.resolutionKind === undefined ||
      entry.resolutionKind === null ||
      isRepositorySymbolReferenceResolutionKind(entry.resolutionKind)) &&
    (entry.resolutionDetail === undefined ||
      entry.resolutionDetail === null ||
      typeof entry.resolutionDetail === "string") &&
    (entry.source === undefined ||
      entry.source === "semantic" ||
      entry.source === "text")
  );
}

function deriveExternalDependencyReferenceEntriesFromEdges(
  edges: RepoSummary["edges"],
): readonly ExternalDependencyReferenceEntry[] {
  const counts = new Map<string, number>();

  for (const edge of edges) {
    if (edge.kind !== "external") {
      continue;
    }

    const key = `${edge.from}::${edge.to}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  return Object.freeze(
    [...counts.entries()]
      .map(([key, count]) => {
        const separatorIndex = key.indexOf("::");
        return {
          path: key.slice(0, separatorIndex),
          name: key.slice(separatorIndex + 2),
          count,
        };
      })
      .sort((a, b) =>
        a.path === b.path ? a.name.localeCompare(b.name) : a.path.localeCompare(b.path),
      ),
  );
}

function isRepositoryProjectFamily(value: unknown): boolean {
  return (
    value === "js-ts" ||
    value === "python" ||
    value === "java" ||
    value === "go" ||
    value === "rust"
  );
}

function isRepositoryProjectFactSource(
  value: unknown,
): value is RepositoryProjectFactSource {
  return (
    value === "manifest" ||
    value === "build" ||
    value === "config" ||
    value === "lockfile" ||
    value === "import" ||
    value === "package-layout" ||
    value === "synthetic-source-markers"
  );
}

function isRepositorySymbolReferenceUsageKind(value: unknown): boolean {
  return (
    value === "import" ||
    value === "export" ||
    value === "call" ||
    value === "new" ||
    value === "jsx" ||
    value === "type" ||
    value === "extends" ||
    value === "implements" ||
    value === "write" ||
    value === "read"
  );
}

function isRepositorySymbolReferenceResolutionKind(
  value: unknown,
): boolean {
  return (
    value === "qualified" ||
    value === "import-path" ||
    value === "same-package" ||
    value === "alias-local" ||
    value === "wildcard" ||
    value === "call-arity"
  );
}

function isFileNotFoundError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    error.code === "ENOENT"
  );
}

function isRepositoryKnowledgePersistenceError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error.code === "EPERM" || error.code === "EACCES")
  );
}

function isRepositoryKnowledgeSnapshotParseError(error: unknown): boolean {
  return error instanceof SyntaxError;
}

function isSummaryFieldMissing(
  value: unknown,
  field: string,
): boolean {
  if (!value || typeof value !== "object") {
    return false;
  }

  const snapshot = value as { summary?: unknown };
  if (!snapshot.summary || typeof snapshot.summary !== "object") {
    return false;
  }

  return !(field in snapshot.summary);
}

async function backfillRepositorySymbolKnowledge(
  snapshot: RepositoryKnowledgeSnapshot,
  params: {
    missingSymbolDefinitions: boolean;
    missingSymbolReferenceEdges: boolean;
  },
): Promise<RepositoryKnowledgeSnapshot> {
  const scannedSymbolDefinitions = params.missingSymbolDefinitions
    ? await scanRepositorySymbolDefinitions({
        files: snapshot.summary.files,
        projects: snapshot.summary.projects,
      })
    : null;
  const symbolDefinitions = params.missingSymbolDefinitions
    ? mergeRepositorySymbolDefinitionEntries(
        scannedSymbolDefinitions ?? [],
        await scanRepositorySemanticJsTsExportDefinitions({
          workspaceRoot: snapshot.summary.workspaceRoot,
          files: snapshot.summary.files,
          projects: snapshot.summary.projects,
          definitions: scannedSymbolDefinitions ?? [],
        }),
      )
    : snapshot.summary.symbolDefinitions;
  const nonJsTsSemantic =
    params.missingSymbolDefinitions || params.missingSymbolReferenceEdges
      ? await scanRepositoryNonJsTsSemanticIr({
          workspaceRoot: snapshot.summary.workspaceRoot,
          files: snapshot.summary.files,
          projects: snapshot.summary.projects,
          definitions: symbolDefinitions,
        })
      : null;
  const symbolReferenceEdges =
    params.missingSymbolDefinitions || params.missingSymbolReferenceEdges
      ? [
          ...(await scanRepositorySemanticJsTsSymbolReferences({
            workspaceRoot: snapshot.summary.workspaceRoot,
            files: snapshot.summary.files,
            definitions: symbolDefinitions,
          })),
          ...(nonJsTsSemantic?.referenceEdges ?? []),
        ]
      : snapshot.summary.symbolReferenceEdges;
  const semanticDocuments =
    nonJsTsSemantic?.documents ?? snapshot.summary.semanticDocuments;
  const summary = {
    ...snapshot.summary,
    semanticSchemaVersion: CURRENT_REPOSITORY_SEMANTIC_SCHEMA_VERSION,
    semanticDocuments,
    symbolDefinitions,
    symbolReferenceEdges,
  };

  return createRepositoryKnowledgeSnapshot({
    summary,
    savedAt: snapshot.savedAt,
    contextMemory: snapshot.contextMemory,
    contextMemorySource: snapshot.contextMemorySource,
  });
}

function resolveRepositoryContextMemorySource(
  value: unknown,
): RepositoryContextMemorySource {
  if (value === "curated-file" || value === "auto-curated-file") {
    return value;
  }

  return "generated-summary";
}

async function applyPreferredRepositoryContextMemory(params: {
  workspaceRoot: string;
  snapshot: RepositoryKnowledgeSnapshot;
}): Promise<RepositoryKnowledgeSnapshot> {
  const curatedContextMemory = await loadCuratedRepositoryContextMemory(
    params.workspaceRoot,
  );
  if (curatedContextMemory) {
    return {
      ...params.snapshot,
      contextMemory: curatedContextMemory,
      contextMemorySource: "curated-file",
    };
  }

  return params.snapshot;
}

async function persistAutoCuratedRepositoryContextMemory(params: {
  workspaceRoot: string;
  contextMemory: string;
}): Promise<void> {
  try {
    await writeFile(
      getRepositoryAutoCuratedContextMemoryPath(params.workspaceRoot),
      params.contextMemory,
      "utf8",
    );
  } catch (error) {
    if (!isRepositoryKnowledgePersistenceError(error)) {
      throw error;
    }
  }
}

async function loadCuratedRepositoryContextMemory(
  workspaceRoot: string,
): Promise<string | null> {
  return loadRepositoryContextMemoryFile(
    getRepositoryContextMemoryPath(workspaceRoot),
  );
}

async function loadRepositoryContextMemoryFile(
  path: string,
): Promise<string | null> {
  try {
    const raw = await readFile(path, "utf8");
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch (error) {
    if (isFileNotFoundError(error) || isRepositoryKnowledgePersistenceError(error)) {
      return null;
    }

    throw error;
  }
}
