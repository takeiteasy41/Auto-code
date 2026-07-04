import { dirname } from "node:path";
import type { FileEntry, RepositoryProjectSignal } from "../repo/types.js";
import { toWorkspaceRelativePath } from "../repo/repositoryPathUtils.js";
import type { RepositoryRetrievalProjectScoringRequest } from "./types.js";

const SAME_PROJECT_ROOT_SCORE = 3;
const SAME_PROJECT_DIRECTORY_SCORE = 1;
const SAME_PROJECT_ROOT_SEED_SCORE = 1;
const SAME_DIRECTORY_PROJECT_ROOT_SEED_SCORE = 2;
const MAX_PROJECT_ROOT_SEED_MATCHES = 4;
const MAX_FOCUS_DIRECTORY_SEED_MATCHES = 4;
const PROJECT_ROOT_SEED_EXTENSIONS = new Set([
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

export function mergeProjectRootScoreMatches(
  params: RepositoryRetrievalProjectScoringRequest,
): void {
  const focusPath = normalizeRepositoryPath(params.workspaceRoot, params.focusPath);
  const focusProjectRoots = findMostSpecificFocusProjectRoots(
    params.projects,
    focusPath,
  );

  if (focusProjectRoots.length === 0) {
    if (hasWorkspaceRootProject(params.projects)) {
      mergeFocusDirectoryFallbackMatches({
        files: params.files,
        focusPath,
        scores: params.scores,
      });
    }
    return;
  }

  for (const [path, entry] of params.scores.entries()) {
    if (path === focusPath) {
      continue;
    }

    const matchedRoot = focusProjectRoots.find((root) =>
      isPathWithinProjectRoot(path, root),
    );
    if (!matchedRoot) {
      continue;
    }

    entry.score += SAME_PROJECT_ROOT_SCORE;
    entry.reasons.push(
      `shares detected project root "${matchedRoot}" with focus path "${focusPath}"`,
    );

    const projectDirectoryAffinity = getProjectDirectoryAffinity(
      focusPath,
      path,
      matchedRoot,
    );
    if (projectDirectoryAffinity.exactDirectory) {
      entry.score += SAME_PROJECT_DIRECTORY_SCORE;
      entry.reasons.push(
        formatProjectDirectoryReason(
          projectDirectoryAffinity.directory,
          matchedRoot,
        ),
      );
    } else {
      const sharedPrefix = projectDirectoryAffinity.sharedPrefix;
      const projectDirectoryPrefixBonus = getProjectDirectoryPrefixBonus(
        sharedPrefix,
      );
      if (projectDirectoryPrefixBonus <= 0 || !sharedPrefix) {
        continue;
      }

      entry.score += projectDirectoryPrefixBonus;
      entry.reasons.push(
        formatProjectDirectoryPrefixReason(
          sharedPrefix,
          matchedRoot,
        ),
      );
    }
  }

  seedProjectRootMatches({
    files: params.files,
    focusPath,
    focusProjectRoots,
    scores: params.scores,
  });
}

function findMostSpecificFocusProjectRoots(
  projects: readonly RepositoryProjectSignal[],
  focusPath: string,
): readonly string[] {
  const roots = [...new Set(
    projects
      .map((project) => project.root)
      .filter((root) => root !== ".")
      .filter((root) => isPathWithinProjectRoot(focusPath, root)),
  )].sort(compareProjectRootsBySpecificity);

  if (roots.length === 0) {
    return [];
  }

  const maxDepth = getProjectRootDepth(roots[0] ?? ".");
  return roots.filter((root) => getProjectRootDepth(root) === maxDepth);
}

function hasWorkspaceRootProject(
  projects: readonly RepositoryProjectSignal[],
): boolean {
  return projects.some((project) => project.root === ".");
}

function normalizeRepositoryPath(workspaceRoot: string, inputPath: string): string {
  return toWorkspaceRelativePath(workspaceRoot, inputPath);
}

function isPathWithinProjectRoot(path: string, root: string): boolean {
  if (root === ".") {
    return true;
  }

  return path === root || path.startsWith(`${root}/`);
}

function seedProjectRootMatches(params: {
  files: readonly FileEntry[];
  focusPath: string;
  focusProjectRoots: readonly string[];
  scores: Map<string, { score: number; reasons: string[] }>;
}): void {
  const focusDirectory = dirname(params.focusPath).replace(/\\/g, "/");
  const candidates = params.files
    .filter((file) => PROJECT_ROOT_SEED_EXTENSIONS.has(file.extension))
    .map((file) => file.path)
    .filter((path) => path !== params.focusPath)
    .filter((path) => !params.scores.has(path))
    .map((path) => ({
      path,
      matchedRoot: params.focusProjectRoots.find((root) =>
        isPathWithinProjectRoot(path, root),
      ),
    }))
    .filter(
      (
        candidate,
      ): candidate is {
        path: string;
        matchedRoot: string;
      } => candidate.matchedRoot !== undefined,
    )
    .sort((left, right) =>
      compareProjectRootSeedCandidates(
        left.path,
        right.path,
        focusDirectory,
      ),
    )
    .slice(0, MAX_PROJECT_ROOT_SEED_MATCHES);

  for (const candidate of candidates) {
    const projectDirectoryAffinity = getProjectDirectoryAffinity(
      params.focusPath,
      candidate.path,
      candidate.matchedRoot,
    );
    const sharedPrefix = projectDirectoryAffinity.sharedPrefix;
    const projectDirectoryPrefixBonus = getProjectDirectoryPrefixBonus(
      sharedPrefix,
    );
    const seedScore = projectDirectoryAffinity.exactDirectory
      ? SAME_DIRECTORY_PROJECT_ROOT_SEED_SCORE
      : SAME_PROJECT_ROOT_SEED_SCORE + projectDirectoryPrefixBonus;
    const reasons = [
      `shares detected project root "${candidate.matchedRoot}" with focus path "${params.focusPath}"`,
    ];
    if (projectDirectoryAffinity.exactDirectory) {
      reasons.push(
        formatProjectDirectoryReason(
          projectDirectoryAffinity.directory,
          candidate.matchedRoot,
        ),
      );
    } else if (projectDirectoryPrefixBonus > 0 && sharedPrefix) {
      reasons.push(
        formatProjectDirectoryPrefixReason(
          sharedPrefix,
          candidate.matchedRoot,
        ),
      );
    }

    params.scores.set(candidate.path, {
      score: seedScore,
      reasons,
    });
  }
}

function mergeFocusDirectoryFallbackMatches(params: {
  files: readonly FileEntry[];
  focusPath: string;
  scores: Map<string, { score: number; reasons: string[] }>;
}): void {
  const focusDirectory = dirname(params.focusPath).replace(/\\/g, "/");
  if (focusDirectory === "." || focusDirectory === "") {
    return;
  }

  for (const [path, entry] of params.scores.entries()) {
    if (path === params.focusPath) {
      continue;
    }

    const directoryAffinity = getFocusDirectoryAffinity(params.focusPath, path);
    if (directoryAffinity.exactDirectory) {
      entry.score += SAME_DIRECTORY_PROJECT_ROOT_SEED_SCORE;
      entry.reasons.push(
        `shares focus directory "${focusDirectory}" with focus path "${params.focusPath}"`,
      );
      continue;
    }

    const sharedPrefix = directoryAffinity.sharedPrefix;
    const directoryPrefixBonus = getDirectoryPrefixBonus(sharedPrefix);
    if (directoryPrefixBonus <= 0 || !sharedPrefix) {
      continue;
    }

    entry.score += directoryPrefixBonus;
    entry.reasons.push(
      formatFocusDirectoryPrefixReason(sharedPrefix, params.focusPath),
    );
  }

  const candidates = params.files
    .filter((file) => PROJECT_ROOT_SEED_EXTENSIONS.has(file.extension))
    .map((file) => file.path)
    .filter((path) => path !== params.focusPath)
    .filter((path) => !params.scores.has(path))
    .map((path) => {
      const directoryAffinity = getFocusDirectoryAffinity(params.focusPath, path);
      const sharedPrefix = directoryAffinity.sharedPrefix;
      const directoryPrefixBonus = getDirectoryPrefixBonus(sharedPrefix);
      const score = directoryAffinity.exactDirectory
        ? SAME_DIRECTORY_PROJECT_ROOT_SEED_SCORE
        : directoryPrefixBonus;

      return {
        path,
        directoryAffinity,
        sharedPrefix,
        score,
      };
    })
    .filter((candidate) => candidate.score > 0)
    .sort((left, right) =>
      compareFocusDirectorySeedCandidates(
        left.path,
        right.path,
        focusDirectory,
      ),
    )
    .slice(0, MAX_FOCUS_DIRECTORY_SEED_MATCHES);

  for (const candidate of candidates) {
    const { directoryAffinity, path, score, sharedPrefix } = candidate;
    const reasons = directoryAffinity.exactDirectory
      ? [
          `shares focus directory "${focusDirectory}" with focus path "${params.focusPath}"`,
        ]
      : sharedPrefix
        ? [formatFocusDirectoryPrefixReason(sharedPrefix, params.focusPath)]
        : [];

    params.scores.set(path, {
      score,
      reasons,
    });
  }
}

function compareProjectRootsBySpecificity(left: string, right: string): number {
  const depthDifference = getProjectRootDepth(right) - getProjectRootDepth(left);
  if (depthDifference !== 0) {
    return depthDifference;
  }

  return left.localeCompare(right);
}

function getProjectRootDepth(root: string): number {
  return root === "." ? 0 : root.split("/").length;
}

function compareProjectRootSeedCandidates(
  leftPath: string,
  rightPath: string,
  focusDirectory: string,
): number {
  const prefixDifference =
    countSharedDirectorySegments(rightPath, focusDirectory) -
    countSharedDirectorySegments(leftPath, focusDirectory);
  if (prefixDifference !== 0) {
    return prefixDifference;
  }

  const depthDifference =
    getDirectoryDepthDifference(leftPath, focusDirectory) -
    getDirectoryDepthDifference(rightPath, focusDirectory);
  if (depthDifference !== 0) {
    return depthDifference;
  }

  return leftPath.localeCompare(rightPath);
}

function compareFocusDirectorySeedCandidates(
  leftPath: string,
  rightPath: string,
  focusDirectory: string,
): number {
  const prefixDifference =
    countSharedDirectorySegments(rightPath, focusDirectory) -
    countSharedDirectorySegments(leftPath, focusDirectory);
  if (prefixDifference !== 0) {
    return prefixDifference;
  }

  const depthDifference =
    getDirectoryDepthDifference(leftPath, focusDirectory) -
    getDirectoryDepthDifference(rightPath, focusDirectory);
  if (depthDifference !== 0) {
    return depthDifference;
  }

  return leftPath.localeCompare(rightPath);
}

function countSharedDirectorySegments(path: string, focusDirectory: string): number {
  const pathSegments = splitDirectorySegments(dirname(path));
  const focusSegments = splitDirectorySegments(focusDirectory);
  const maxIndex = Math.min(pathSegments.length, focusSegments.length);
  let index = 0;

  while (index < maxIndex && pathSegments[index] === focusSegments[index]) {
    index += 1;
  }

  return index;
}

function getDirectoryDepthDifference(path: string, focusDirectory: string): number {
  const pathDepth = splitDirectorySegments(dirname(path)).length;
  const focusDepth = splitDirectorySegments(focusDirectory).length;
  return Math.abs(pathDepth - focusDepth);
}

function splitDirectorySegments(path: string): readonly string[] {
  const normalized = path.replace(/\\/g, "/");
  if (normalized === "." || normalized === "") {
    return [];
  }

  return normalized.split("/");
}

function getProjectDirectoryAffinity(
  focusPath: string,
  candidatePath: string,
  root: string,
):
  | {
      exactDirectory: true;
      directory: string;
      sharedPrefix: string;
    }
  | {
      exactDirectory: false;
      directory: null;
      sharedPrefix: string | null;
    } {
  const focusProjectDirectory = getProjectRelativeDirectory(focusPath, root);
  const candidateProjectDirectory = getProjectRelativeDirectory(candidatePath, root);

  if (
    focusProjectDirectory &&
    candidateProjectDirectory === focusProjectDirectory
  ) {
    return {
      exactDirectory: true,
      directory: focusProjectDirectory,
      sharedPrefix: focusProjectDirectory,
    };
  }

  return {
    exactDirectory: false,
    directory: null,
    sharedPrefix: getSharedProjectDirectoryPrefix(
      focusProjectDirectory,
      candidateProjectDirectory,
    ),
  };
}

function getProjectRelativeDirectory(path: string, root: string): string | null {
  const normalizedPath = path.replace(/\\/g, "/");
  const projectRelativePath =
    root === "."
      ? normalizedPath
      : normalizedPath === root
        ? ""
        : normalizedPath.startsWith(`${root}/`)
          ? normalizedPath.slice(root.length + 1)
          : normalizedPath;
  const directory = dirname(projectRelativePath).replace(/\\/g, "/");

  return directory === "." || directory === "" ? null : directory;
}

function getSharedProjectDirectoryPrefix(
  leftDirectory: string | null,
  rightDirectory: string | null,
): string | null {
  if (!leftDirectory || !rightDirectory) {
    return null;
  }

  const leftSegments = splitDirectorySegments(leftDirectory);
  const rightSegments = splitDirectorySegments(rightDirectory);
  const maxIndex = Math.min(leftSegments.length, rightSegments.length);
  const sharedSegments: string[] = [];
  let index = 0;

  while (index < maxIndex && leftSegments[index] === rightSegments[index]) {
    sharedSegments.push(leftSegments[index] ?? "");
    index += 1;
  }

  if (sharedSegments.length === 0) {
    return null;
  }

  return sharedSegments.join("/");
}

function getProjectDirectoryPrefixBonus(sharedPrefix: string | null): number {
  if (!sharedPrefix) {
    return 0;
  }

  return Math.max(0, splitDirectorySegments(sharedPrefix).length - 1);
}

function getFocusDirectoryAffinity(
  focusPath: string,
  candidatePath: string,
):
  | {
      exactDirectory: true;
      sharedPrefix: string;
    }
  | {
      exactDirectory: false;
      sharedPrefix: string | null;
    } {
  const focusDirectory = dirname(focusPath).replace(/\\/g, "/");
  const candidateDirectory = dirname(candidatePath).replace(/\\/g, "/");

  if (focusDirectory === candidateDirectory) {
    return {
      exactDirectory: true,
      sharedPrefix: focusDirectory,
    };
  }

  return {
    exactDirectory: false,
    sharedPrefix: getSharedProjectDirectoryPrefix(
      focusDirectory,
      candidateDirectory,
    ),
  };
}

function getDirectoryPrefixBonus(sharedPrefix: string | null): number {
  return getProjectDirectoryPrefixBonus(sharedPrefix);
}

function formatProjectDirectoryReason(
  projectDirectory: string,
  matchedRoot: string,
): string {
  return `shares project-relative directory "${projectDirectory}" under detected project root "${matchedRoot}"`;
}

function formatProjectDirectoryPrefixReason(
  projectDirectoryPrefix: string,
  matchedRoot: string,
): string {
  return `shares project-relative directory prefix "${projectDirectoryPrefix}" under detected project root "${matchedRoot}"`;
}

function formatFocusDirectoryPrefixReason(
  directoryPrefix: string,
  focusPath: string,
): string {
  return `shares focus directory prefix "${directoryPrefix}" with focus path "${focusPath}"`;
}
