import { execFile } from "node:child_process";
import { isAbsolute, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { toWorkspaceRelativePath } from "../repo/repositoryPathUtils.js";
import { buildDefaultWorkspaceRipgrepIgnoreArgs } from "../repo/workspaceIgnore.js";
import type { RepositoryRipgrepSearchRequest } from "./types.js";

const execFileAsync = promisify(execFile);

export async function searchRepositoryContentPaths(
  params: RepositoryRipgrepSearchRequest,
): Promise<string[] | null> {
  try {
    const { stdout } = await execFileAsync(
      "rg",
      buildRipgrepSearchArgs(params),
      {
        cwd: params.workspaceRoot,
        maxBuffer: 1024 * 1024 * 8,
      },
    );

    return collectRipgrepMatchPaths(params.workspaceRoot, stdout);
  } catch (error) {
    if (isRipgrepNoMatchError(error)) {
      return [];
    }
    return null;
  }
}

export function buildRipgrepSearchArgs(
  params: RepositoryRipgrepSearchRequest,
): string[] {
  return [
    "-n",
    "-F",
    "--hidden",
    ...buildDefaultWorkspaceRipgrepIgnoreArgs(),
    "--",
    params.term,
    params.workspaceRoot,
  ];
}

function isRipgrepNoMatchError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  return code === 1 || code === "1";
}

export function collectRipgrepMatchPaths(
  workspaceRoot: string,
  stdout: string,
): string[] {
  const paths = new Set<string>();

  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) {
      continue;
    }

    const parsed = parseRipgrepLine(line);
    if (!parsed) {
      continue;
    }

    const absolutePath = isAbsolute(parsed.path)
      ? parsed.path
      : resolve(workspaceRoot, parsed.path);
    try {
      paths.add(toWorkspaceRelativePath(workspaceRoot, absolutePath));
    } catch {
      continue;
    }
  }

  return [...paths];
}

function parseRipgrepLine(
  line: string,
): { path: string; lineNumber: number } | null {
  const windowsMatch = line.match(/^([A-Za-z]:\\.+?):(\d+):/);
  if (windowsMatch) {
    return {
      path: windowsMatch[1],
      lineNumber: Number(windowsMatch[2]),
    };
  }

  const unixMatch = line.match(/^(.+?):(\d+):/);
  if (unixMatch) {
    return {
      path: unixMatch[1],
      lineNumber: Number(unixMatch[2]),
    };
  }

  return null;
}
