import type { FileEntry } from "./types.js";

export const CODE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".java",
  ".go",
  ".rs",
]);

export function isCodeFileExtension(extension: string): boolean {
  return CODE_EXTENSIONS.has(extension);
}

export function countCodeFiles(
  files: readonly Pick<FileEntry, "extension">[],
): number {
  return files.filter((file) => isCodeFileExtension(file.extension)).length;
}
