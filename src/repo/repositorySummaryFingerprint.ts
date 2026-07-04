import type { FileEntry } from "./types.js";

export function createRepositorySummaryFingerprint(
  files: readonly FileEntry[],
): string {
  return [...files]
    .sort((left, right) => left.path.localeCompare(right.path))
    .map((file) => `${file.path}:${file.size}:${file.modifiedAt}`)
    .join("|");
}
