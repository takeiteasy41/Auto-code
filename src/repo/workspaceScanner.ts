import { readdir, stat } from "node:fs/promises";
import { extname, join, relative } from "node:path";
import type { FileEntry } from "./types.js";
import type { WorkspaceScanRequest } from "./repositoryStructureTypes.js";
import {
  shouldIgnoreWorkspaceDirectory as shouldIgnoreWorkspaceDirectoryEntry,
  shouldIgnoreWorkspaceFile as shouldIgnoreWorkspaceFileEntry,
} from "./workspaceIgnore.js";

export async function scanWorkspaceFiles(
  params: WorkspaceScanRequest,
): Promise<FileEntry[]> {
  return scanWorkspaceDirectory(params.workspaceRoot, params.workspaceRoot);
}

async function scanWorkspaceDirectory(
  workspaceRoot: string,
  dir: string,
): Promise<FileEntry[]> {
  const entries = (await readdir(dir, { withFileTypes: true })).sort((left, right) =>
    left.name.localeCompare(right.name),
  );
  const files: FileEntry[] = [];

  for (const entry of entries) {
    const absolutePath = join(dir, entry.name);
    const relativePath = relative(workspaceRoot, absolutePath).replace(/\\/g, "/");

    if (entry.isDirectory()) {
      if (isIgnoredWorkspaceDirectory(entry.name, relativePath)) {
        continue;
      }
      files.push(...(await scanWorkspaceDirectory(workspaceRoot, absolutePath)));
      continue;
    }

    if (!entry.isFile()) {
      continue;
    }

    if (isIgnoredWorkspaceFile(entry.name, relativePath)) {
      continue;
    }

    const fileStat = await stat(absolutePath);
    files.push({
      path: relativePath,
      absolutePath,
      extension: extname(entry.name).toLowerCase(),
      size: fileStat.size,
      modifiedAt: fileStat.mtime.toISOString(),
    });
  }

  return files;
}

function isIgnoredWorkspaceDirectory(
  directoryName: string,
  relativePath: string,
): boolean {
  return shouldIgnoreWorkspaceDirectoryEntry(directoryName, relativePath);
}

function isIgnoredWorkspaceFile(
  fileName: string,
  relativePath: string,
): boolean {
  return shouldIgnoreWorkspaceFileEntry(fileName, relativePath);
}
