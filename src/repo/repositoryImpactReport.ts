import type {
  DependencyEdge,
  FileEntry,
  RepositoryProjectFamily,
  RepositoryProjectSignal,
} from "./types.js";
import type {
  GetRepositoryImpactReportRequest,
  RepositoryImpactFile,
  RepositoryImpactProject,
  RepositoryImpactReport,
} from "./repositoryContextTypes.js";
import { toWorkspaceRelativePath } from "./repositoryPathUtils.js";

export function buildRepositoryImpactReport(
  params: GetRepositoryImpactReportRequest & {
    workspaceRoot: string;
    files: readonly FileEntry[];
    projects: readonly RepositoryProjectSignal[];
    edges: readonly DependencyEdge[];
  },
): RepositoryImpactReport {
  const path = normalizeImpactPath(params.workspaceRoot, params.path);
  const maxDepth = resolvePositiveLimit(params.maxDepth);
  const limit = resolvePositiveLimit(params.limit);
  const projectLimit = resolvePositiveLimit(params.projectLimit);
  const found = params.files.some((file) => file.path === path);
  const impactedFiles = found
    ? collectImpactedFiles(path, params.edges, maxDepth)
    : [];
  const impactedProjects = aggregateImpactedProjects({
    impactedFiles,
    projects: params.projects,
  });
  const visibleFiles =
    limit === null ? impactedFiles : impactedFiles.slice(0, limit);
  const visibleProjects =
    projectLimit === null
      ? impactedProjects
      : impactedProjects.slice(0, projectLimit);

  return Object.freeze({
    path,
    maxDepth,
    limit,
    projectLimit,
    found,
    impactedFileCount: impactedFiles.length,
    hiddenFileCount: Math.max(0, impactedFiles.length - visibleFiles.length),
    impactedProjectCount: impactedProjects.length,
    hiddenProjectCount: Math.max(
      0,
      impactedProjects.length - visibleProjects.length,
    ),
    projects: Object.freeze(visibleProjects),
    files: Object.freeze(visibleFiles),
  });
}

export function renderRepositoryImpactReport(
  result: RepositoryImpactReport,
): string {
  const summaryLines = [
    `Path: ${result.path}`,
    `Max depth: ${result.maxDepth ?? "(none)"}`,
    `File limit: ${result.limit ?? "(none)"}`,
    `Project limit: ${result.projectLimit ?? "(none)"}`,
    `Found in workspace: ${result.found ? "yes" : "no"}`,
    `Impacted files: ${result.impactedFileCount}`,
    `Impacted project roots: ${result.impactedProjectCount}`,
  ];

  const projectLines =
    result.projects.length === 0
      ? ["- (none detected)"]
      : result.projects.map((project) => {
          const families = project.families
            .map((family) => formatProjectFamily(family))
            .join(", ");
          return `- ${project.root} | families=${families} | files=${project.impactedFileCount} | nearest_depth=${project.nearestDepth}`;
        });

  if (result.hiddenProjectCount > 0) {
    projectLines.push(
      `- +${result.hiddenProjectCount} more impacted project roots not shown`,
    );
  }

  const fileLines =
    result.files.length === 0
      ? ["- (none)"]
      : result.files.map(
          (file) => `- ${file.path} | depth=${file.depth}`,
        );

  if (result.hiddenFileCount > 0) {
    fileLines.push(`- +${result.hiddenFileCount} more impacted files not shown`);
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

export function formatRepositoryImpactSummary(
  result: RepositoryImpactReport,
): string {
  if (!result.found) {
    return `${result.path} -> (not found in workspace)`;
  }

  if (result.impactedFileCount === 0) {
    return `${result.path} -> no impacted local dependents`;
  }

  const visibleProjects =
    result.projects.length > 0
      ? result.projects.map((project) => formatImpactProjectSummary(project)).join(", ")
      : "(none detected)";
  const hiddenProjectsSuffix =
    result.hiddenProjectCount > 0
      ? result.hiddenProjectCount === 1
        ? ", +1 more root"
        : `, +${result.hiddenProjectCount} more roots`
      : "";

  return `${result.path} -> files=${result.impactedFileCount}; projects=${result.impactedProjectCount}; roots=${visibleProjects}${hiddenProjectsSuffix}`;
}

function normalizeImpactPath(workspaceRoot: string, path: string): string {
  return toWorkspaceRelativePath(workspaceRoot, path, {
    allowWorkspaceRoot: false,
  });
}

function collectImpactedFiles(
  path: string,
  edges: readonly DependencyEdge[],
  maxDepth: number | null,
): readonly RepositoryImpactFile[] {
  const incomingAdjacency = buildIncomingAdjacency(edges);
  const visited = new Set<string>([path]);
  const impactedFiles: RepositoryImpactFile[] = [];
  let frontier = [path];
  let currentDepth = 0;

  while (frontier.length > 0 && (maxDepth === null || currentDepth < maxDepth)) {
    currentDepth += 1;
    const nextFrontier: string[] = [];

    for (const currentPath of frontier) {
      const incoming = incomingAdjacency.get(currentPath) ?? EMPTY_PATHS;

      for (const dependentPath of incoming) {
        if (visited.has(dependentPath)) {
          continue;
        }

        visited.add(dependentPath);
        impactedFiles.push(
          Object.freeze({
            path: dependentPath,
            depth: currentDepth,
          }),
        );
        nextFrontier.push(dependentPath);
      }
    }

    frontier = nextFrontier;
  }

  return Object.freeze(
    impactedFiles.sort((left, right) => {
      const depthDifference = left.depth - right.depth;
      if (depthDifference !== 0) {
        return depthDifference;
      }

      return left.path.localeCompare(right.path);
    }),
  );
}

function buildIncomingAdjacency(
  edges: readonly DependencyEdge[],
): ReadonlyMap<string, readonly string[]> {
  const incomingAdjacency = new Map<string, Set<string>>();

  for (const edge of edges) {
    if (edge.kind !== "local") {
      continue;
    }

    const incoming = incomingAdjacency.get(edge.to) ?? new Set<string>();
    incoming.add(edge.from);
    incomingAdjacency.set(edge.to, incoming);
  }

  return new Map(
    [...incomingAdjacency.entries()].map(([path, incoming]) => [
      path,
      Object.freeze([...incoming].sort()),
    ]),
  );
}

function aggregateImpactedProjects(params: {
  impactedFiles: readonly RepositoryImpactFile[];
  projects: readonly RepositoryProjectSignal[];
}): readonly RepositoryImpactProject[] {
  if (params.impactedFiles.length === 0 || params.projects.length === 0) {
    return [];
  }

  const projectRoots = getProjectRootsBySpecificity(params.projects);
  const projectFamiliesByRoot = new Map<string, Set<RepositoryProjectFamily>>();

  for (const project of params.projects) {
    const families = projectFamiliesByRoot.get(project.root) ?? new Set();
    families.add(project.family);
    projectFamiliesByRoot.set(project.root, families);
  }

  const impactByRoot = new Map<
    string,
    { impactedFileCount: number; nearestDepth: number }
  >();

  for (const impactedFile of params.impactedFiles) {
    const ownerRoot = projectRoots.find((root) =>
      isFileWithinProjectRoot(impactedFile.path, root),
    );
    if (!ownerRoot) {
      continue;
    }

    const existing = impactByRoot.get(ownerRoot) ?? {
      impactedFileCount: 0,
      nearestDepth: impactedFile.depth,
    };
    existing.impactedFileCount += 1;
    existing.nearestDepth = Math.min(existing.nearestDepth, impactedFile.depth);
    impactByRoot.set(ownerRoot, existing);
  }

  return Object.freeze(
    [...impactByRoot.entries()]
      .map(([root, impact]) =>
        Object.freeze<RepositoryImpactProject>({
          root,
          families: Object.freeze(
            [...(projectFamiliesByRoot.get(root) ?? new Set())].sort(),
          ),
          impactedFileCount: impact.impactedFileCount,
          nearestDepth: impact.nearestDepth,
        }),
      )
      .sort((left, right) => {
        const depthDifference = left.nearestDepth - right.nearestDepth;
        if (depthDifference !== 0) {
          return depthDifference;
        }

        const fileDifference =
          right.impactedFileCount - left.impactedFileCount;
        if (fileDifference !== 0) {
          return fileDifference;
        }

        return left.root.localeCompare(right.root);
      }),
  );
}

function getProjectRootsBySpecificity(
  projects: readonly RepositoryProjectSignal[],
): readonly string[] {
  return [...new Set(projects.map((project) => project.root))].sort(
    compareProjectRootSpecificity,
  );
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

function resolvePositiveLimit(value?: number): number | null {
  if (value === undefined) {
    return null;
  }

  return Number.isInteger(value) && value > 0 ? value : null;
}

function formatProjectFamily(family: RepositoryProjectFamily): string {
  switch (family) {
    case "js-ts":
      return "js/ts";
    default:
      return family;
  }
}

function formatImpactProjectSummary(project: RepositoryImpactProject): string {
  return `${project.root} (files=${project.impactedFileCount}, depth=${project.nearestDepth})`;
}

const EMPTY_PATHS = Object.freeze([]) as readonly string[];
