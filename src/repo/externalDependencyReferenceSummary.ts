import { readFile } from "node:fs/promises";
import {
  extractDependencySpecifiers,
  normalizeDependencyPackageName,
} from "./dependencySpecifiers.js";
import { selectDependencySourceFiles } from "./dependencySourceFiles.js";
import type {
  ExternalDependencyReferenceEntry,
  FileEntry,
} from "./types.js";

export async function loadExternalDependencyReferenceEntries(params: {
  files: readonly FileEntry[];
}): Promise<readonly ExternalDependencyReferenceEntry[]> {
  const codeFiles = selectDependencySourceFiles({ files: [...params.files] });
  const entries: ExternalDependencyReferenceEntry[] = [];

  for (const file of codeFiles) {
    const content = await safelyReadText(file.absolutePath);
    if (!content) {
      continue;
    }

    const counts = new Map<string, number>();
    for (const specifier of extractDependencySpecifiers({
      content,
      extension: file.extension,
    })) {
      if (specifier.startsWith(".") || specifier.startsWith("/")) {
        continue;
      }

      const normalizedName = normalizeDependencyPackageName({
        specifier,
        extension: file.extension,
      });
      counts.set(normalizedName, (counts.get(normalizedName) ?? 0) + 1);
    }

    for (const [name, count] of [...counts.entries()].sort((a, b) =>
      a[0].localeCompare(b[0]),
    )) {
      entries.push(
        Object.freeze({
          path: file.path,
          name,
          count,
        }),
      );
    }
  }

  return Object.freeze(
    entries.sort((a, b) =>
      a.path === b.path ? a.name.localeCompare(b.name) : a.path.localeCompare(b.path),
    ),
  );
}

async function safelyReadText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}
