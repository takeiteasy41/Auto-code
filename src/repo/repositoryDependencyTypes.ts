import type {
  DependencyEdge,
  ExternalDependencyReferenceEntry,
  ExternalDependencySummary,
  FileEntry,
} from "./types.js";

export type RepositoryDependencySnapshot = {
  edges: DependencyEdge[];
  externalDependencies: ExternalDependencySummary[];
  externalDependencyReferences: readonly ExternalDependencyReferenceEntry[];
};

export type RepositoryDependencySnapshotRequest = {
  files: FileEntry[];
  workspaceRoot: string;
};

export type BuildDependencyEdgesRequest = {
  files: FileEntry[];
  workspaceRoot: string;
};

export type SelectDependencySourceFilesRequest = {
  files: FileEntry[];
};

export type CollectDependencyEdgesForFileRequest = {
  file: FileEntry;
  fileSet: Set<string>;
  workspaceRoot: string;
};

export type ExtractDependencySpecifiersRequest = {
  content: string;
  extension: string;
};

export type NormalizeDependencyPackageNameRequest = {
  specifier: string;
  extension?: string;
};

export type ResolveLocalDependencyPathRequest = {
  fromPath: string;
  specifier: string;
  fileSet: Set<string>;
  workspaceRoot: string;
};
