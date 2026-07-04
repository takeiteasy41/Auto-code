import { readFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import type {
  ExtensionSummary,
  FileEntry,
  RepositoryProjectFamily,
  RepositoryProjectDirectoryRoles,
  RepositoryProjectProfile,
  RepositoryProjectSignal,
} from "./types.js";
import { countCodeFiles } from "./repositoryCodeExtensions.js";

const SOURCE_DIRECTORY_MARKERS = [
  "src",
  "lib",
  "api",
  "app",
  "apps",
  "cli",
  "pkg",
  "packages",
  "cmd",
  "internal",
  "frontend",
  "backend",
  "server",
  "client",
  "service",
  "services",
  "crates",
];
const TEST_DIRECTORY_MARKERS = [
  "test",
  "tests",
  "__tests__",
  "spec",
  "specs",
  "e2e",
  "integration",
  "integration-tests",
  "integration_tests",
];
const CONFIG_DIRECTORY_MARKERS = ["config", "configs", "conf", "settings"];
const SCRIPT_DIRECTORY_MARKERS = ["script", "scripts", "bin", "tools", "ops"];

export function buildRepositoryProjectProfiles(params: {
  projects: readonly RepositoryProjectSignal[];
  files: readonly FileEntry[];
}): readonly RepositoryProjectProfile[] {
  const projectFilesByRoot = assignFilesToMostSpecificProjectRoots(
    params.projects,
    params.files,
  );
  const filesByPath = new Map(
    params.files.map((file) => [file.path, file] as const),
  );

  return Object.freeze(
    params.projects.map((project) =>
      buildRepositoryProjectProfile(project, projectFilesByRoot, filesByPath),
    ),
  );
}

export function isRepositoryProjectProfile(
  value: RepositoryProjectSignal,
): value is RepositoryProjectProfile {
  const candidate = value as Partial<RepositoryProjectProfile>;

  return (
    (candidate.name === null || typeof candidate.name === "string") &&
    typeof candidate.fileCount === "number" &&
    typeof candidate.codeFileCount === "number" &&
    Array.isArray(candidate.topExtensions) &&
    Array.isArray(candidate.topDirectories) &&
    !!candidate.directoryRoles &&
    typeof candidate.directoryRoles === "object" &&
    Array.isArray(candidate.directoryRoles.sourceDirectories) &&
    Array.isArray(candidate.directoryRoles.testDirectories) &&
    Array.isArray(candidate.directoryRoles.configDirectories) &&
    Array.isArray(candidate.directoryRoles.scriptDirectories)
  );
}

export function compareProjectRootSpecificity(
  left: string,
  right: string,
): number {
  const depthDifference = getProjectRootDepth(right) - getProjectRootDepth(left);
  if (depthDifference !== 0) {
    return depthDifference;
  }

  return left.localeCompare(right);
}

export function isPathWithinProjectRoot(path: string, root: string): boolean {
  if (path === ".") {
    return root === ".";
  }

  return isFileUnderProjectRoot(path, root);
}

function buildRepositoryProjectProfile(
  project: RepositoryProjectSignal,
  projectFilesByRoot: ReadonlyMap<string, readonly FileEntry[]>,
  filesByPath: ReadonlyMap<string, FileEntry>,
): RepositoryProjectProfile {
  const projectFiles = projectFilesByRoot.get(project.root) ?? [];

  return {
    ...project,
    name: resolveProjectName(project, filesByPath),
    fileCount: projectFiles.length,
    codeFileCount: countCodeFiles(projectFiles),
    topExtensions: summarizeProjectExtensions(projectFiles),
    topDirectories: summarizeProjectDirectories(project.root, projectFiles),
    directoryRoles: summarizeProjectDirectoryRoles(project.root, projectFiles),
  };
}

function assignFilesToMostSpecificProjectRoots(
  projects: readonly RepositoryProjectSignal[],
  files: readonly FileEntry[],
): ReadonlyMap<string, readonly FileEntry[]> {
  const uniqueRoots = [...new Set(projects.map((project) => project.root))].sort(
    compareProjectRootSpecificity,
  );
  const filesByRoot = new Map<string, FileEntry[]>();

  for (const root of uniqueRoots) {
    filesByRoot.set(root, []);
  }

  for (const file of files) {
    const ownerRoot = uniqueRoots.find((root) =>
      isFileUnderProjectRoot(file.path, root),
    );
    if (!ownerRoot) {
      continue;
    }

    filesByRoot.get(ownerRoot)?.push(file);
  }

  return new Map(
    [...filesByRoot.entries()].map(([root, ownedFiles]) => [
      root,
      Object.freeze([...ownedFiles]),
    ]),
  );
}

function resolveProjectName(
  project: RepositoryProjectSignal,
  filesByPath: ReadonlyMap<string, FileEntry>,
): string | null {
  const evidenceFiles = project.evidence
    .map((path) => filesByPath.get(path))
    .filter((file): file is FileEntry => file !== undefined)
    .sort((left, right) =>
      compareProjectNameEvidence(project.family, left.path, right.path),
    );

  for (const evidenceFile of evidenceFiles) {
    const name = loadProjectNameFromEvidence(project.family, evidenceFile);
    if (name) {
      return name;
    }
  }

  return null;
}

function isFileUnderProjectRoot(path: string, root: string): boolean {
  if (root === ".") {
    return true;
  }

  return path === root || path.startsWith(`${root}/`);
}

function getProjectRootDepth(root: string): number {
  return root === "." ? 0 : root.split("/").length;
}

function compareProjectNameEvidence(
  family: RepositoryProjectFamily,
  leftPath: string,
  rightPath: string,
): number {
  const leftRank = getProjectNameEvidenceRank(family, leftPath);
  const rightRank = getProjectNameEvidenceRank(family, rightPath);
  if (leftRank !== rightRank) {
    return leftRank - rightRank;
  }

  return leftPath.localeCompare(rightPath);
}

function getProjectNameEvidenceRank(
  family: RepositoryProjectFamily,
  path: string,
): number {
  const baseName = basename(path).toLowerCase();

  switch (family) {
    case "js-ts":
      return rankBaseName(baseName, ["package.json"]);
    case "python":
      return rankBaseName(baseName, ["pyproject.toml", "setup.cfg", "setup.py"]);
    case "java":
      return rankBaseName(baseName, [
        "settings.gradle",
        "settings.gradle.kts",
        "pom.xml",
        "build.gradle",
        "build.gradle.kts",
      ]);
    case "go":
      return rankBaseName(baseName, ["go.mod"]);
    case "rust":
      return rankBaseName(baseName, ["cargo.toml"]);
    default:
      return Number.MAX_SAFE_INTEGER;
  }
}

function rankBaseName(baseName: string, orderedCandidates: readonly string[]): number {
  const index = orderedCandidates.indexOf(baseName);
  return index >= 0 ? index : Number.MAX_SAFE_INTEGER;
}

function loadProjectNameFromEvidence(
  family: RepositoryProjectFamily,
  file: FileEntry,
): string | null {
  const baseName = basename(file.path).toLowerCase();
  const content = readTextFile(file.absolutePath);
  if (!content) {
    return null;
  }

  switch (family) {
    case "js-ts":
      return baseName === "package.json"
        ? parsePackageJsonProjectName(content)
        : null;
    case "python":
      return parsePythonProjectName(baseName, content);
    case "java":
      return parseJavaProjectName(baseName, content);
    case "go":
      return baseName === "go.mod" ? parseGoModuleName(content) : null;
    case "rust":
      return baseName === "cargo.toml" ? parseCargoProjectName(content) : null;
    default:
      return null;
  }
}

function readTextFile(absolutePath: string): string | null {
  try {
    return readFileSync(absolutePath, "utf8");
  } catch {
    return null;
  }
}

function parsePackageJsonProjectName(content: string): string | null {
  try {
    const parsed = JSON.parse(content) as { name?: unknown };
    return typeof parsed.name === "string" ? cleanProjectName(parsed.name) : null;
  } catch {
    return null;
  }
}

function parsePythonProjectName(
  baseName: string,
  content: string,
): string | null {
  switch (baseName) {
    case "pyproject.toml":
      return (
        extractFirstMatch(
          content,
          /\[project\][\s\S]*?^\s*name\s*=\s*["']([^"']+)["']/m,
        ) ??
        extractFirstMatch(content, /^\s*name\s*=\s*["']([^"']+)["']/m)
      );
    case "setup.cfg":
      return extractFirstMatch(content, /^\s*name\s*=\s*([^\r\n#;]+)/m);
    case "setup.py":
      return extractFirstMatch(content, /name\s*=\s*["']([^"']+)["']/m);
    default:
      return null;
  }
}

function parseJavaProjectName(
  baseName: string,
  content: string,
): string | null {
  switch (baseName) {
    case "settings.gradle":
    case "settings.gradle.kts":
      return extractFirstMatch(
        content,
        /rootProject\.name\s*=\s*["']([^"']+)["']/m,
      );
    case "pom.xml":
      return extractFirstMatch(content, /<artifactId>([^<]+)<\/artifactId>/m);
    case "build.gradle":
    case "build.gradle.kts":
      return extractFirstMatch(content, /rootProject\.name\s*=\s*["']([^"']+)["']/m);
    default:
      return null;
  }
}

function parseGoModuleName(content: string): string | null {
  return extractFirstMatch(content, /^\s*module\s+([^\s]+)\s*$/m);
}

function parseCargoProjectName(content: string): string | null {
  return (
    extractFirstMatch(
      content,
      /\[package\][\s\S]*?^\s*name\s*=\s*["']([^"']+)["']/m,
    ) ??
    extractFirstMatch(content, /^\s*name\s*=\s*["']([^"']+)["']/m)
  );
}

function extractFirstMatch(content: string, pattern: RegExp): string | null {
  const match = content.match(pattern)?.[1];
  return match ? cleanProjectName(match) : null;
}

function cleanProjectName(value: string): string | null {
  const normalized = value.trim();
  return normalized.length > 0 ? normalized : null;
}

function summarizeProjectExtensions(
  files: readonly FileEntry[],
): readonly ExtensionSummary[] {
  const counts = new Map<string, number>();

  for (const file of files) {
    counts.set(file.extension, (counts.get(file.extension) ?? 0) + 1);
  }

  return [...counts.entries()]
    .sort((a, b) => {
      const countDifference = b[1] - a[1];
      if (countDifference !== 0) {
        return countDifference;
      }

      return a[0].localeCompare(b[0]);
    })
    .slice(0, 5)
    .map(([extension, count]) => ({ extension, count }));
}

function summarizeProjectDirectories(
  root: string,
  files: readonly FileEntry[],
): readonly string[] {
  const counts = new Map<string, number>();

  for (const file of files) {
    const projectRelativeDirectory = toProjectRelativeDirectory(root, file.path);
    if (!projectRelativeDirectory) {
      continue;
    }

    counts.set(
      projectRelativeDirectory,
      (counts.get(projectRelativeDirectory) ?? 0) + 1,
    );
  }

  return [...counts.entries()]
    .sort((a, b) => {
      const countDifference = b[1] - a[1];
      if (countDifference !== 0) {
        return countDifference;
      }

      return a[0].localeCompare(b[0]);
    })
    .slice(0, 5)
    .map(([directory]) => directory);
}

function summarizeProjectDirectoryRoles(
  root: string,
  files: readonly FileEntry[],
): RepositoryProjectDirectoryRoles {
  const sourceDirectories = new Map<string, number>();
  const testDirectories = new Map<string, number>();
  const configDirectories = new Map<string, number>();
  const scriptDirectories = new Map<string, number>();

  for (const file of files) {
    const topLevelDirectory = toProjectTopLevelDirectory(root, file.path);
    if (!topLevelDirectory) {
      continue;
    }

    const marker = topLevelDirectory.toLowerCase();
    if (matchesDirectoryMarker(marker, TEST_DIRECTORY_MARKERS)) {
      incrementDirectoryRoleCount(testDirectories, topLevelDirectory);
      continue;
    }

    if (matchesDirectoryMarker(marker, CONFIG_DIRECTORY_MARKERS)) {
      incrementDirectoryRoleCount(configDirectories, topLevelDirectory);
      continue;
    }

    if (matchesDirectoryMarker(marker, SCRIPT_DIRECTORY_MARKERS)) {
      incrementDirectoryRoleCount(scriptDirectories, topLevelDirectory);
      continue;
    }

    if (matchesDirectoryMarker(marker, SOURCE_DIRECTORY_MARKERS)) {
      incrementDirectoryRoleCount(sourceDirectories, topLevelDirectory);
    }
  }

  return Object.freeze({
    sourceDirectories: summarizeRankedDirectories(sourceDirectories),
    testDirectories: summarizeRankedDirectories(testDirectories),
    configDirectories: summarizeRankedDirectories(configDirectories),
    scriptDirectories: summarizeRankedDirectories(scriptDirectories),
  });
}

function toProjectRelativeDirectory(root: string, filePath: string): string | null {
  const projectRelativePath = toProjectRelativePath(root, filePath);
  const directory = dirname(projectRelativePath).replace(/\\/g, "/");

  return directory === "." ? null : directory;
}

function toProjectRelativePath(root: string, filePath: string): string {
  const normalizedFilePath = filePath.replace(/\\/g, "/");
  return root === "."
    ? normalizedFilePath
    : normalizedFilePath.startsWith(`${root}/`)
      ? normalizedFilePath.slice(root.length + 1)
      : normalizedFilePath;
}

function toProjectTopLevelDirectory(root: string, filePath: string): string | null {
  const projectRelativeDirectory = toProjectRelativeDirectory(root, filePath);
  if (!projectRelativeDirectory) {
    return null;
  }

  return projectRelativeDirectory.split("/")[0] ?? null;
}

function incrementDirectoryRoleCount(
  counts: Map<string, number>,
  directory: string,
): void {
  counts.set(directory, (counts.get(directory) ?? 0) + 1);
}

function matchesDirectoryMarker(
  directory: string,
  markers: readonly string[],
): boolean {
  return markers.some((marker) =>
    directory === marker ||
    directory.startsWith(`${marker}-`) ||
    directory.startsWith(`${marker}_`),
  );
}

function summarizeRankedDirectories(
  counts: ReadonlyMap<string, number>,
): readonly string[] {
  return Object.freeze(
    [...counts.entries()]
      .sort((a, b) => {
        const countDifference = b[1] - a[1];
        if (countDifference !== 0) {
          return countDifference;
        }

        return a[0].localeCompare(b[0]);
      })
      .slice(0, 3)
      .map(([directory]) => directory),
  );
}
