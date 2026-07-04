import { extname } from "node:path";
import type {
  GetRepositoryProjectSignalsRequest,
  RepositoryProjectSignalsResult,
} from "./repositoryContextTypes.js";
import type {
  RepositoryProjectFamily,
  RepositoryProjectModel,
} from "./types.js";
import { toWorkspaceRelativePath } from "./repositoryPathUtils.js";
import {
  compareRepositoryProjectRootSpecificity,
  isPathWithinRepositoryProjectRoot,
} from "./repositoryProjectModel.js";

export function buildRepositoryProjectSignalsResult(
  params: GetRepositoryProjectSignalsRequest & {
    workspaceRoot: string;
    projects: readonly RepositoryProjectModel[];
  },
): RepositoryProjectSignalsResult {
  const normalizedRoot = params.root
    ? normalizeProjectRootFilter(params.workspaceRoot, params.root)
    : null;
  const normalizedPath = params.path
    ? normalizeWorkspaceRelativePath(params.workspaceRoot, params.path)
    : null;

  const matchedProjects = params.projects.filter((project) => {
    if (params.family && project.family !== params.family) {
      return false;
    }

    if (normalizedRoot && project.root !== normalizedRoot) {
      return false;
    }

    if (
      normalizedPath &&
      !isPathWithinRepositoryProjectRoot(normalizedPath, project.root)
    ) {
      return false;
    }

    return true;
  });

  const limit = resolveProjectSignalLimit(params.limit);
  const projectProfiles = matchedProjects
    .map((project) => project)
    .sort((a, b) =>
      normalizedPath
        ? comparePathMatchedProjects(a, b, normalizedPath)
        : compareProjectSignalRoots(a.root, b.root),
    );
  const projects =
    params.primaryOnly && normalizedPath
      ? projectProfiles.slice(0, 1)
      : limit === null
        ? projectProfiles
        : projectProfiles.slice(0, limit);
  const hiddenMatchedProjectCount = Math.max(
    0,
    matchedProjects.length - projects.length,
  );

  return Object.freeze({
    workspaceRoot: params.workspaceRoot,
    family: params.family ?? null,
    root: normalizedRoot,
    path: normalizedPath,
    primaryOnly: params.primaryOnly ?? false,
    totalProjectCount: params.projects.length,
    matchedProjectCount: matchedProjects.length,
    hiddenMatchedProjectCount,
    primaryProject: normalizedPath ? (projectProfiles[0] ?? null) : null,
    projects: Object.freeze(projects),
  });
}

function normalizeProjectRootFilter(
  workspaceRoot: string,
  root: string,
): string {
  return normalizeWorkspaceRelativePath(workspaceRoot, root);
}

function resolveProjectSignalLimit(limit?: number): number | null {
  if (limit === undefined) {
    return null;
  }

  return Number.isInteger(limit) && limit > 0 ? limit : null;
}

function normalizeWorkspaceRelativePath(
  workspaceRoot: string,
  path: string,
): string {
  return toWorkspaceRelativePath(workspaceRoot, path, {
    allowWorkspaceRoot: true,
  });
}

function compareProjectSignalRoots(left: string, right: string): number {
  return left.localeCompare(right);
}

function comparePathMatchedProjects(
  left: RepositoryProjectModel,
  right: RepositoryProjectModel,
  path: string,
): number {
  const specificity = compareRepositoryProjectRootSpecificity(
    left.root,
    right.root,
  );
  if (specificity !== 0) {
    return specificity;
  }

  const pathFamily = inferRepositoryProjectFamilyFromPath(path);
  if (pathFamily) {
    const leftFamilyMatch = left.family === pathFamily ? 0 : 1;
    const rightFamilyMatch = right.family === pathFamily ? 0 : 1;
    if (leftFamilyMatch !== rightFamilyMatch) {
      return leftFamilyMatch - rightFamilyMatch;
    }
  }

  return left.family.localeCompare(right.family);
}

function inferRepositoryProjectFamilyFromPath(
  path: string,
): RepositoryProjectFamily | null {
  switch (extname(path).toLowerCase()) {
    case ".js":
    case ".jsx":
    case ".mjs":
    case ".cjs":
    case ".ts":
    case ".tsx":
    case ".mts":
    case ".cts":
      return "js-ts";
    case ".py":
      return "python";
    case ".java":
      return "java";
    case ".go":
      return "go";
    case ".rs":
      return "rust";
    default:
      return null;
  }
}
