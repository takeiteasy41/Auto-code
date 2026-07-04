import type {
  ExtensionSummary,
  FileEntry,
  RepositoryProjectModel,
} from "./types.js";

export type ProjectStructureAnalysis = {
  totalFiles: number;
  codeFiles: number;
  directories: string[];
  topExtensions: ExtensionSummary[];
  projects: readonly RepositoryProjectModel[];
};

export type AnalyzeProjectStructureRequest = {
  files: FileEntry[];
};

export type WorkspaceScanRequest = {
  workspaceRoot: string;
};

export type RepositoryStructureSnapshot = {
  totalFiles: number;
  codeFiles: number;
  directories: string[];
  topExtensions: ExtensionSummary[];
  projects: readonly RepositoryProjectModel[];
  files: FileEntry[];
};

export type RepositoryStructureSnapshotRequest = {
  workspaceRoot: string;
};
