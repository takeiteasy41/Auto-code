import {
  detectRepositoryProjectSignals,
  inferSyntheticProjectRoot,
} from "./repositoryProjectDetection.js";
import {
  buildRepositoryProjectProfiles,
  compareProjectRootSpecificity,
  isPathWithinProjectRoot,
} from "./repositoryProjectProfiles.js";
import type {
  FileEntry,
  RepositoryProjectModel,
  RepositoryProjectSignal,
} from "./types.js";

export {
  compareProjectRootSpecificity as compareRepositoryProjectRootSpecificity,
  isPathWithinProjectRoot as isPathWithinRepositoryProjectRoot,
} from "./repositoryProjectProfiles.js";

export function buildRepositoryProjectModels(params: {
  files: readonly FileEntry[];
  projects?: readonly RepositoryProjectSignal[];
}): readonly RepositoryProjectModel[] {
  return buildRepositoryProjectProfiles({
    projects: params.projects ?? detectRepositoryProjectSignals(params.files),
    files: params.files,
  });
}

export function getRepositoryProjectRootsBySpecificity(
  projects: readonly RepositoryProjectSignal[],
): readonly string[] {
  return [...new Set(projects.map((project) => project.root))].sort(
    compareProjectRootSpecificity,
  );
}

export function resolveRepositoryOwnerRoot(
  filePath: string,
  projects: readonly RepositoryProjectSignal[],
  options: {
    fallbackToSyntheticRoot?: boolean;
    projectRoots?: readonly string[];
  } = {},
): string | null {
  return resolveRepositoryOwnerRootFromRoots(
    filePath,
    options.projectRoots ?? getRepositoryProjectRootsBySpecificity(projects),
    {
      fallbackToSyntheticRoot: options.fallbackToSyntheticRoot,
    },
  );
}

export function resolveRepositoryOwnerRootFromRoots(
  filePath: string,
  projectRoots: readonly string[],
  options: {
    fallbackToSyntheticRoot?: boolean;
  } = {},
): string | null {
  const ownerRoot =
    projectRoots.find((root) => isPathWithinProjectRoot(filePath, root)) ?? null;
  if (ownerRoot) {
    return ownerRoot;
  }

  return options.fallbackToSyntheticRoot
    ? inferSyntheticProjectRoot(filePath)
    : null;
}

export function resolveRepositoryOwnerProject(
  filePath: string,
  projects: readonly RepositoryProjectSignal[],
  options: {
    fallbackToSyntheticRoot?: boolean;
    projectRoots?: readonly string[];
  } = {},
): RepositoryProjectSignal | null {
  const ownerRoot = resolveRepositoryOwnerRoot(filePath, projects, options);
  if (!ownerRoot) {
    return null;
  }

  return projects.find((project) => project.root === ownerRoot) ?? null;
}
