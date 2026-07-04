export type FileEntry = {
  path: string;
  absolutePath: string;
  extension: string;
  size: number;
  modifiedAt: string;
};

export type DependencyEdge = {
  from: string;
  to: string;
  kind: "local" | "external";
};

export type ExtensionSummary = {
  extension: string;
  count: number;
};

export type ExternalDependencySummary = {
  name: string;
  count: number;
};

export type ExternalDependencyReferenceEntry = {
  path: string;
  name: string;
  count: number;
};

export type RepositorySymbolKind =
  | "function"
  | "class"
  | "interface"
  | "type"
  | "enum"
  | "global"
  | "namespace"
  | "module"
  | "const"
  | "variable"
  | "struct"
  | "trait"
  | "record";

export type RepositorySymbolReferenceUsageKind =
  | "import"
  | "export"
  | "call"
  | "new"
  | "jsx"
  | "type"
  | "extends"
  | "implements"
  | "write"
  | "read";

export type RepositoryProjectFamily =
  | "js-ts"
  | "python"
  | "java"
  | "go"
  | "rust";

export type RepositoryNonJsTsSemanticFamily = Exclude<
  RepositoryProjectFamily,
  "js-ts"
>;

export type RepositoryProjectFactSource =
  | "manifest"
  | "build"
  | "config"
  | "lockfile"
  | "import"
  | "package-layout"
  | "synthetic-source-markers";

export type RepositoryProjectSignal = {
  root: string;
  family: RepositoryProjectFamily;
  evidence: readonly string[];
  rootSource: RepositoryProjectFactSource;
  factSources: readonly RepositoryProjectFactSource[];
};

export type RepositoryProjectDirectoryRoles = {
  sourceDirectories: readonly string[];
  testDirectories: readonly string[];
  configDirectories: readonly string[];
  scriptDirectories: readonly string[];
};

export type RepositoryProjectProfile = RepositoryProjectSignal & {
  name: string | null;
  fileCount: number;
  codeFileCount: number;
  topExtensions: readonly ExtensionSummary[];
  topDirectories: readonly string[];
  directoryRoles: RepositoryProjectDirectoryRoles;
};

export type RepositoryProjectModel = RepositoryProjectProfile;

export type RepositorySymbolDefinitionEntry = {
  name: string;
  kind: RepositorySymbolKind;
  path: string;
  line: number;
  family: RepositoryProjectFamily | null;
  root: string | null;
  signature: string;
};

export type RepositorySymbolReferenceResolutionKind =
  | "qualified"
  | "import-path"
  | "same-package"
  | "alias-local"
  | "wildcard"
  | "call-arity";

export type RepositorySymbolReferenceEdgeEntry = {
  definitionName: string;
  definitionKind: RepositorySymbolKind;
  definitionPath: string;
  definitionLine: number;
  referencePath: string;
  referenceLine: number;
  referenceColumn: number;
  usageKind: RepositorySymbolReferenceUsageKind;
  family: RepositoryProjectFamily | null;
  root: string | null;
  source: "semantic" | "text";
  resolutionKind?: RepositorySymbolReferenceResolutionKind | null;
  resolutionDetail?: string | null;
};

export type RepositorySemanticDocumentBindingKind =
  | "named-import"
  | "namespace-import"
  | "named-reexport";

export type RepositorySemanticDocumentBindingEntry = {
  kind: RepositorySemanticDocumentBindingKind;
  localName: string;
  importedName: string | null;
  modulePath: string;
  line: number;
  column: number;
  isPublic: boolean;
};

export type RepositorySemanticDocumentReexportEntry = {
  localName: string;
  sourceModulePath: string;
  sourceName: string;
  line: number;
  column: number;
  isPublic: boolean;
};

export type RepositorySemanticDocumentOccurrenceEntry = {
  qualifierName: string;
  memberName: string;
  usageKind: Exclude<
    RepositorySymbolReferenceUsageKind,
    "import" | "export" | "new" | "jsx" | "type" | "extends" | "implements"
  >;
  line: number;
  column: number;
};

export type RepositorySemanticDocumentDefinitionEntry = {
  name: string;
  kind: RepositorySymbolKind;
  line: number;
  signature: string;
};

export type RepositorySemanticDocumentEntry = {
  family: RepositoryNonJsTsSemanticFamily;
  root: string;
  path: string;
  parser: string;
  definitions: readonly RepositorySemanticDocumentDefinitionEntry[];
  bindings: readonly RepositorySemanticDocumentBindingEntry[];
  reexports: readonly RepositorySemanticDocumentReexportEntry[];
  occurrences: readonly RepositorySemanticDocumentOccurrenceEntry[];
};

export type RepositorySymbolSemanticCoverage =
  | "none"
  | "partial"
  | "complete-for-visible-results";

export type RepoSummary = {
  workspaceRoot: string;
  scannedAt: string;
  semanticSchemaVersion: number;
  totalFiles: number;
  codeFiles: number;
  directories: string[];
  topExtensions: ExtensionSummary[];
  files: FileEntry[];
  edges: DependencyEdge[];
  externalDependencies: ExternalDependencySummary[];
  externalDependencyReferences: readonly ExternalDependencyReferenceEntry[];
  semanticDocuments: readonly RepositorySemanticDocumentEntry[];
  symbolDefinitions: readonly RepositorySymbolDefinitionEntry[];
  symbolReferenceEdges: readonly RepositorySymbolReferenceEdgeEntry[];
  projects: readonly RepositoryProjectModel[];
};
