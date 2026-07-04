import type { FileEntry } from "./types.js";
import type { SelectDependencySourceFilesRequest } from "./repositoryDependencyTypes.js";

export const DEPENDENCY_SOURCE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".java",
]);

export function selectDependencySourceFiles(
  params: SelectDependencySourceFilesRequest,
): FileEntry[] {
  return params.files.filter(file =>
    DEPENDENCY_SOURCE_EXTENSIONS.has(file.extension),
  );
}
