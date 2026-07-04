import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { DependencyEdge } from "./types.js";
import {
  extractDependencySpecifiers,
  normalizeDependencyPackageName,
} from "./dependencySpecifiers.js";
import { resolveLocalDependencyPath } from "./dependencyPathResolver.js";
import type { CollectDependencyEdgesForFileRequest } from "./repositoryDependencyTypes.js";

export async function collectDependencyEdgesForFile(
  params: CollectDependencyEdgesForFileRequest,
): Promise<DependencyEdge[]> {
  const content = await safelyReadText(params.file.absolutePath);
  if (!content) {
    return [];
  }

  if (params.file.extension === ".java") {
    return collectJavaDependencyEdges({
      fromPath: params.file.path,
      content,
      fileSet: params.fileSet,
    });
  }

  const edges: DependencyEdge[] = [];

  for (const specifier of extractDependencySpecifiers({
    content,
    extension: params.file.extension,
  })) {
    if (specifier.startsWith(".") || specifier.startsWith("/")) {
      const resolved = resolveLocalDependencyPath({
        fromPath: params.file.path,
        specifier,
        fileSet: params.fileSet,
        workspaceRoot: params.workspaceRoot,
      });
      if (resolved) {
        edges.push({ from: params.file.path, to: resolved, kind: "local" });
      }
      continue;
    }

    edges.push({
      from: params.file.path,
      to: normalizeDependencyPackageName({
        specifier,
        extension: params.file.extension,
      }),
      kind: "external",
    });
  }

  return edges;
}

type JavaImportTarget = {
  importSegments: readonly string[];
  isWildcard: boolean;
};

function collectJavaDependencyEdges(params: {
  fromPath: string;
  content: string;
  fileSet: ReadonlySet<string>;
}): DependencyEdge[] {
  const importTargets = collectJavaImportTargets(params.content);
  if (importTargets.length === 0) {
    return [];
  }

  const bestRoot = selectBestJavaImportRootCandidate({
    fromPath: params.fromPath,
    importTargets,
    fileSet: params.fileSet,
  });
  const edges: DependencyEdge[] = [];

  for (const target of importTargets) {
    const localPaths =
      bestRoot === null
        ? []
        : resolveJavaLocalImportPaths({
            root: bestRoot,
            target,
            fileSet: params.fileSet,
          });

    if (localPaths.length > 0) {
      for (const path of localPaths) {
        edges.push({
          from: params.fromPath,
          to: path,
          kind: "local",
        });
      }
      continue;
    }

    edges.push({
      from: params.fromPath,
      to: target.importSegments.join("."),
      kind: "external",
    });
  }

  return edges;
}

function collectJavaImportTargets(content: string): readonly JavaImportTarget[] {
  const targets: JavaImportTarget[] = [];

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    const match = line.match(/^import\s+([A-Za-z_][\w.]*)(\.\*)?\s*;/);
    if (!match?.[1]) {
      continue;
    }

    const importSegments = match[1].split(".").filter(Boolean);
    if (importSegments.length === 0) {
      continue;
    }

    targets.push({
      importSegments,
      isWildcard: Boolean(match[2]),
    });
  }

  return targets;
}

function selectBestJavaImportRootCandidate(params: {
  fromPath: string;
  importTargets: readonly JavaImportTarget[];
  fileSet: ReadonlySet<string>;
}): string | null {
  let bestCandidate: {
    root: string;
    matchedImportCount: number;
  } | null = null;

  for (const root of collectAncestorRootCandidates(params.fromPath)) {
    let matchedImportCount = 0;

    for (const target of params.importTargets) {
      const localPaths = resolveJavaLocalImportPaths({
        root,
        target,
        fileSet: params.fileSet,
      });
      if (localPaths.length > 0) {
        matchedImportCount += 1;
      }
    }

    if (matchedImportCount === 0) {
      continue;
    }

    if (
      bestCandidate === null ||
      matchedImportCount > bestCandidate.matchedImportCount ||
      (matchedImportCount === bestCandidate.matchedImportCount &&
        compareJavaRootSpecificity(root, bestCandidate.root) < 0)
    ) {
      bestCandidate = {
        root,
        matchedImportCount,
      };
    }
  }

  return bestCandidate?.root ?? null;
}

function collectAncestorRootCandidates(filePath: string): readonly string[] {
  const candidates: string[] = [];
  let current = normalizeDirectoryPath(dirname(filePath));

  while (current && current !== ".") {
    candidates.push(current);
    const parent = normalizeDirectoryPath(dirname(current));
    if (parent === current) {
      break;
    }
    current = parent;
  }

  candidates.push(".");
  return candidates;
}

function resolveJavaLocalImportPaths(params: {
  root: string;
  target: JavaImportTarget;
  fileSet: ReadonlySet<string>;
}): readonly string[] {
  const trimmedTarget = trimJavaImportTargetToRootPrefix(
    params.root,
    params.target,
  );
  if (!trimmedTarget || trimmedTarget.importSegments.length === 0) {
    return [];
  }

  const rootPrefix = params.root === "." ? "" : `${params.root}/`;
  if (trimmedTarget.isWildcard) {
    const directoryPrefix = `${rootPrefix}${trimmedTarget.importSegments.join("/")}/`;
    return [...params.fileSet]
      .filter(
        (path) =>
          path.startsWith(directoryPrefix) &&
          path.endsWith(".java"),
      )
      .sort();
  }

  const resolvedPath = `${rootPrefix}${trimmedTarget.importSegments.join("/")}.java`;
  return params.fileSet.has(resolvedPath) ? [resolvedPath] : [];
}

function trimJavaImportTargetToRootPrefix(
  root: string,
  target: JavaImportTarget,
): JavaImportTarget | null {
  const packagePrefix = deriveJavaPackagePrefix(root);
  if (!packagePrefix) {
    return target;
  }

  const prefixSegments = packagePrefix.split(".").filter(Boolean);
  if (prefixSegments.length === 0) {
    return target;
  }

  for (let index = 0; index < prefixSegments.length; index += 1) {
    if (target.importSegments[index] !== prefixSegments[index]) {
      return null;
    }
  }

  return {
    importSegments: target.importSegments.slice(prefixSegments.length),
    isWildcard: target.isWildcard,
  };
}

function deriveJavaPackagePrefix(root: string): string | null {
  const segments = root.split("/").filter(Boolean);
  let markerIndex = -1;

  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    if (segment === "src" || segment === "source" || segment === "sources") {
      markerIndex = index;
    }
  }

  const packageSegments =
    markerIndex >= 0 ? segments.slice(markerIndex + 1) : segments.slice(-2);
  if (packageSegments.length === 0) {
    return null;
  }

  return packageSegments.join(".");
}

function compareJavaRootSpecificity(left: string, right: string): number {
  const depthDifference = getJavaRootDepth(right) - getJavaRootDepth(left);
  if (depthDifference !== 0) {
    return depthDifference;
  }

  return left.localeCompare(right);
}

function getJavaRootDepth(root: string): number {
  return root === "." ? 0 : root.split("/").length;
}

function normalizeDirectoryPath(path: string): string {
  return path.replace(/\\/g, "/");
}

async function safelyReadText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}
