import {
  normalizeDependencyPackageName,
} from "./dependencySpecifiers.js";
import type {
  ExternalDependencyReferenceEntry,
  FileEntry,
  RepositoryProjectFamily,
  RepositoryProjectSignal,
} from "./types.js";
import type {
  GetRepositoryExternalDependencyReferencesRequest,
  RepositoryExternalDependencyReference,
  RepositoryExternalDependencyReferences,
  RepositoryExternalDependencyProjectReference,
} from "./repositoryContextTypes.js";
import { toWorkspaceRelativePath } from "./repositoryPathUtils.js";

export async function loadRepositoryExternalDependencyReferences(
  params: GetRepositoryExternalDependencyReferencesRequest & {
    workspaceRoot: string;
    projects: readonly RepositoryProjectSignal[];
    references: readonly ExternalDependencyReferenceEntry[];
  },
): Promise<RepositoryExternalDependencyReferences> {
  const projectRoots = getProjectRootsBySpecificity(params.projects);
  const normalizedRoot = params.root
    ? normalizeProjectRootFilter(params.workspaceRoot, params.root)
    : null;
  const eligibleProjectRoots = resolveEligibleProjectRoots(params.projects, {
    family: params.family,
    root: normalizedRoot,
  });
  const normalizedPath = params.path
    ? toWorkspaceRelativePath(params.workspaceRoot, params.path, {
        allowWorkspaceRoot: true,
      })
    : null;
  const matchedFiles = new Map<string, number>();
  const matchedNames = new Set<string>();
  const requestedNames = resolveRequestedDependencyNames(params.name);

  for (const reference of params.references) {
    if (!requestedNames.has(reference.name)) {
      continue;
    }

    if (normalizedPath && !isFileWithinPathFilter(reference.path, normalizedPath)) {
      continue;
    }

    if (
      !isFileWithinEligibleProjectRoot(
        reference.path,
        projectRoots,
        eligibleProjectRoots,
      )
    ) {
      continue;
    }

    matchedNames.add(reference.name);
    matchedFiles.set(
      reference.path,
      (matchedFiles.get(reference.path) ?? 0) + reference.count,
    );
  }

  const matchedFileEntries = [...matchedFiles.entries()]
    .map(([path, count]) =>
      Object.freeze<RepositoryExternalDependencyReference>({
        path,
        count,
      }),
    )
    .sort((a, b) => {
    const countDifference = b.count - a.count;
    if (countDifference !== 0) {
      return countDifference;
    }

    return a.path.localeCompare(b.path);
  });

  const limit = resolveExternalDependencyReferenceLimit(params.limit);
  const files =
    limit === null ? matchedFileEntries : matchedFileEntries.slice(0, limit);
  const totalReferenceCount = matchedFileEntries.reduce(
    (sum, file) => sum + file.count,
    0,
  );
  const matchedProjects = aggregateExternalDependencyProjects({
    matchedFiles: matchedFileEntries,
    projects: filterProjects(params.projects, {
      family: params.family,
      root: normalizedRoot,
    }),
  });
  const projectLimit = resolveExternalDependencyProjectLimit(params.projectLimit);
  const visibleProjects =
    projectLimit === null
      ? matchedProjects
      : matchedProjects.slice(0, projectLimit);
  const normalizedName = resolveExternalDependencyDisplayName(
    params.name,
    matchedNames,
  );

  return Object.freeze({
    requestedName: params.name,
    normalizedName,
    family: params.family ?? null,
    root: normalizedRoot,
    path: normalizedPath,
    projectLimit,
    found: matchedFileEntries.length > 0,
    totalReferenceCount,
    matchedFileCount: matchedFileEntries.length,
    hiddenFileCount: Math.max(0, matchedFileEntries.length - files.length),
    matchedProjectCount: matchedProjects.length,
    hiddenProjectCount: Math.max(0, matchedProjects.length - visibleProjects.length),
    projects: Object.freeze(visibleProjects),
    files: Object.freeze(files),
  });
}

export function renderRepositoryExternalDependencyReferences(
  result: RepositoryExternalDependencyReferences,
): string {
  const summaryLines = [
    `Requested dependency: ${result.requestedName}`,
    `Normalized dependency: ${result.normalizedName}`,
    `Family filter: ${result.family ? formatProjectFamily(result.family) : "(none)"}`,
    `Root filter: ${result.root ?? "(none)"}`,
    `Path filter: ${result.path ?? "(none)"}`,
    `Project limit: ${result.projectLimit ?? "(none)"}`,
    `Found: ${result.found ? "yes" : "no"}`,
    `Matched files: ${result.matchedFileCount}`,
    `Total references: ${result.totalReferenceCount}`,
    `Matched project roots: ${result.matchedProjectCount}`,
  ];

  const projectLines =
    result.projects.length === 0
      ? ["- (none detected)"]
      : result.projects.map((project) => {
          const families = project.families
            .map((family) => formatProjectFamily(family))
            .join(", ");
          return `- ${project.root} | families=${families} | files=${project.matchedFileCount} | references=${project.totalReferenceCount}`;
        });

  if (result.hiddenProjectCount > 0) {
    projectLines.push(
      `- +${result.hiddenProjectCount} more project roots not shown`,
    );
  }

  const fileLines =
    result.files.length === 0
      ? ["- (none)"]
      : result.files.map((file) => `- ${file.path} | count=${file.count}`);

  if (result.hiddenFileCount > 0) {
    fileLines.push(`- +${result.hiddenFileCount} more files not shown`);
  }

  return [
    ...summaryLines,
    "",
    "Project roots:",
    ...projectLines,
    "",
    "Files:",
    ...fileLines,
  ].join("\n");
}

function isFileWithinPathFilter(filePath: string, pathFilter: string): boolean {
  if (pathFilter === ".") {
    return true;
  }

  return filePath === pathFilter || filePath.startsWith(`${pathFilter}/`);
}

function resolveRequestedDependencyNames(
  requestedName: string,
): ReadonlySet<string> {
  return new Set([
    normalizeDependencyPackageName({
      specifier: requestedName,
    }),
    normalizeDependencyPackageName({
      specifier: requestedName,
      extension: ".py",
    }),
  ]);
}

function resolveExternalDependencyDisplayName(
  requestedName: string,
  matchedNames: ReadonlySet<string>,
): string {
  const genericNormalized = normalizeDependencyPackageName({
    specifier: requestedName,
  });
  const pythonNormalized = normalizeDependencyPackageName({
    specifier: requestedName,
    extension: ".py",
  });

  if (matchedNames.has(pythonNormalized)) {
    return pythonNormalized;
  }

  if (matchedNames.has(genericNormalized)) {
    return genericNormalized;
  }

  return genericNormalized;
}

function resolveExternalDependencyReferenceLimit(limit?: number): number | null {
  if (limit === undefined) {
    return null;
  }

  return Number.isInteger(limit) && limit > 0 ? limit : null;
}

function filterProjects(
  projects: readonly RepositoryProjectSignal[],
  filters: {
    family?: RepositoryProjectFamily;
    root?: string | null;
  },
): readonly RepositoryProjectSignal[] {
  return projects.filter((project) => {
    if (filters.family && project.family !== filters.family) {
      return false;
    }

    if (filters.root && project.root !== filters.root) {
      return false;
    }

    return true;
  });
}

function getProjectRootsBySpecificity(
  projects: readonly RepositoryProjectSignal[],
): readonly string[] {
  return [...new Set(projects.map((project) => project.root))].sort(
    compareProjectRootSpecificity,
  );
}

function isFileWithinEligibleProjectRoot(
  filePath: string,
  projectRoots: readonly string[],
  eligibleProjectRoots: ReadonlySet<string> | null,
): boolean {
  if (!eligibleProjectRoots) {
    return true;
  }

  const ownerRoot = projectRoots.find((root) =>
    isFileWithinProjectRoot(filePath, root),
  );
  if (!ownerRoot) {
    return false;
  }

  return eligibleProjectRoots.has(ownerRoot);
}

function resolveEligibleProjectRoots(
  projects: readonly RepositoryProjectSignal[],
  filters: {
    family?: RepositoryProjectFamily;
    root?: string | null;
  },
): ReadonlySet<string> | null {
  const filteredProjects = filterProjects(projects, filters);
  if (filteredProjects.length === 0) {
    return filters.family || filters.root ? new Set<string>() : null;
  }

  if (!filters.family && !filters.root) {
    return null;
  }

  return new Set(filteredProjects.map((project) => project.root));
}

function aggregateExternalDependencyProjects(params: {
  matchedFiles: readonly RepositoryExternalDependencyReference[];
  projects: readonly RepositoryProjectSignal[];
}): readonly RepositoryExternalDependencyProjectReference[] {
  if (params.matchedFiles.length === 0 || params.projects.length === 0) {
    return [];
  }

  const projectRoots = getProjectRootsBySpecificity(params.projects);
  const projectFamiliesByRoot = new Map<string, Set<RepositoryProjectFamily>>();

  for (const project of params.projects) {
    const families = projectFamiliesByRoot.get(project.root) ?? new Set();
    families.add(project.family);
    projectFamiliesByRoot.set(project.root, families);
  }

  const countsByRoot = new Map<
    string,
    { matchedFileCount: number; totalReferenceCount: number }
  >();

  for (const file of params.matchedFiles) {
    const ownerRoot = projectRoots.find((root) =>
      isFileWithinProjectRoot(file.path, root),
    );
    if (!ownerRoot) {
      continue;
    }

    const existing = countsByRoot.get(ownerRoot) ?? {
      matchedFileCount: 0,
      totalReferenceCount: 0,
    };
    existing.matchedFileCount += 1;
    existing.totalReferenceCount += file.count;
    countsByRoot.set(ownerRoot, existing);
  }

  return [...countsByRoot.entries()]
    .map(([root, counts]) => ({
      root,
      families: Object.freeze(
        [...(projectFamiliesByRoot.get(root) ?? new Set())].sort(),
      ),
      matchedFileCount: counts.matchedFileCount,
      totalReferenceCount: counts.totalReferenceCount,
    }))
    .sort((left, right) => {
      const referenceDifference =
        right.totalReferenceCount - left.totalReferenceCount;
      if (referenceDifference !== 0) {
        return referenceDifference;
      }

      const fileDifference = right.matchedFileCount - left.matchedFileCount;
      if (fileDifference !== 0) {
        return fileDifference;
      }

      return left.root.localeCompare(right.root);
    });
}

function compareProjectRootSpecificity(left: string, right: string): number {
  const depthDifference = getProjectRootDepth(right) - getProjectRootDepth(left);
  if (depthDifference !== 0) {
    return depthDifference;
  }

  return left.localeCompare(right);
}

function getProjectRootDepth(root: string): number {
  return root === "." ? 0 : root.split("/").length;
}

function isFileWithinProjectRoot(filePath: string, root: string): boolean {
  if (root === ".") {
    return true;
  }

  return filePath === root || filePath.startsWith(`${root}/`);
}

function normalizeProjectRootFilter(
  workspaceRoot: string,
  root: string,
): string {
  return toWorkspaceRelativePath(workspaceRoot, root, {
    allowWorkspaceRoot: true,
  });
}

function resolveExternalDependencyProjectLimit(limit?: number): number | null {
  if (limit === undefined) {
    return null;
  }

  return Number.isInteger(limit) && limit > 0 ? limit : null;
}

function formatProjectFamily(family: RepositoryProjectFamily): string {
  switch (family) {
    case "js-ts":
      return "js/ts";
    default:
      return family;
  }
}
