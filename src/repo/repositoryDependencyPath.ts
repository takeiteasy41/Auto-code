import type { DependencyEdge } from "./types.js";
import type {
  GetRepositoryDependencyPathRequest,
  RepositoryDependencyDirection,
  RepositoryDependencyPath,
  RepositoryDependencyPathStep,
} from "./repositoryContextTypes.js";
import { toWorkspaceRelativePath } from "./repositoryPathUtils.js";

const EMPTY_PATHS = Object.freeze([] as string[]) as readonly string[];

export function buildRepositoryDependencyPath(
  params: GetRepositoryDependencyPathRequest & {
    workspaceRoot: string;
    edges: readonly DependencyEdge[];
  },
): RepositoryDependencyPath {
  const fromPath = normalizeRepositoryPath(params.workspaceRoot, params.fromPath);
  const toPath = normalizeRepositoryPath(params.workspaceRoot, params.toPath);
  const direction = params.direction ?? "outgoing";
  const maxDepth = resolveRepositoryDependencyPathMaxDepth(params.maxDepth);
  const localEdges = params.edges.filter((edge) => edge.kind === "local");
  const adjacency = createDependencyPathAdjacencyMap(localEdges, direction);
  const edgeSet = createDependencyPathEdgeSet(localEdges);

  if (fromPath === toPath) {
    return Object.freeze({
      fromPath,
      toPath,
      direction,
      maxDepth,
      found: true,
      edgeCount: 0,
      path: Object.freeze([fromPath]),
      steps: Object.freeze([] as RepositoryDependencyPathStep[]),
    });
  }

  const queue = [fromPath];
  const visited = new Set<string>([fromPath]);
  const distance = new Map<string, number>([[fromPath, 0]]);
  const predecessor = new Map<string, string>();

  while (queue.length > 0) {
    const currentPath = queue.shift();
    if (!currentPath) {
      break;
    }

    const currentDistance = distance.get(currentPath) ?? 0;
    if (maxDepth !== null && currentDistance >= maxDepth) {
      continue;
    }

    const adjacentPaths = adjacency.get(currentPath) ?? EMPTY_PATHS;

    for (const adjacentPath of adjacentPaths) {
      if (visited.has(adjacentPath)) {
        continue;
      }

      visited.add(adjacentPath);
      predecessor.set(adjacentPath, currentPath);
      distance.set(adjacentPath, currentDistance + 1);

      if (adjacentPath === toPath) {
        const path = reconstructRepositoryDependencyPath({
          fromPath,
          toPath,
          predecessor,
        });
        const steps = buildRepositoryDependencyPathSteps(path, edgeSet);

        return Object.freeze({
          fromPath,
          toPath,
          direction,
          maxDepth,
          found: true,
          edgeCount: path.length - 1,
          path: Object.freeze(path),
          steps: Object.freeze(steps),
        });
      }

      queue.push(adjacentPath);
    }
  }

  return Object.freeze({
    fromPath,
    toPath,
    direction,
    maxDepth,
    found: false,
    edgeCount: 0,
    path: Object.freeze([] as string[]),
    steps: Object.freeze([] as RepositoryDependencyPathStep[]),
  });
}

export function renderRepositoryDependencyPath(
  dependencyPath: RepositoryDependencyPath,
): string {
  return [
    `Dependency path from: ${dependencyPath.fromPath}`,
    `Dependency path to: ${dependencyPath.toPath}`,
    `Direction: ${dependencyPath.direction}`,
    `Max depth: ${dependencyPath.maxDepth ?? "unbounded"}`,
    `Found: ${dependencyPath.found ? "yes" : "no"}`,
    dependencyPath.found
      ? `Edge count: ${dependencyPath.edgeCount}`
      : "Edge count: (none)",
    formatRepositoryDependencyPathSection(dependencyPath),
    formatRepositoryDependencyPathStepsSection(dependencyPath),
  ].join("\n\n");
}

export function formatRepositoryDependencyPathSummary(
  dependencyPath: RepositoryDependencyPath,
): string {
  if (!dependencyPath.found) {
    return `${dependencyPath.fromPath} -> ${dependencyPath.toPath} | (no local dependency path found)`;
  }

  const hops =
    dependencyPath.steps.length > 0
      ? dependencyPath.steps
          .map((step) => formatRepositoryDependencyPathStep(step))
          .join(" | ")
      : "(same path)";
  const hiddenHopCount = Math.max(
    0,
    dependencyPath.edgeCount - dependencyPath.steps.length,
  );
  const hiddenHopSuffix =
    hiddenHopCount > 0
      ? ` | (+${hiddenHopCount} more hop${hiddenHopCount === 1 ? "" : "s"})`
      : "";

  return `${dependencyPath.fromPath} -> ${dependencyPath.toPath} | hops: ${hops}${hiddenHopSuffix}`;
}

function normalizeRepositoryPath(workspaceRoot: string, inputPath: string): string {
  return toWorkspaceRelativePath(workspaceRoot, inputPath);
}

function resolveRepositoryDependencyPathMaxDepth(
  maxDepth?: number,
): number | null {
  if (maxDepth === undefined) {
    return null;
  }

  return Number.isInteger(maxDepth) && maxDepth > 0 ? maxDepth : null;
}

function createDependencyPathAdjacencyMap(
  edges: readonly DependencyEdge[],
  direction: RepositoryDependencyDirection,
): ReadonlyMap<string, readonly string[]> {
  const adjacency = new Map<string, Set<string>>();

  for (const edge of edges) {
    registerDependencyPathAdjacencyEdge({
      adjacency,
      from: edge.from,
      to: edge.to,
      direction,
    });
  }

  return new Map(
    [...adjacency.entries()].map(([path, neighbors]) => [
      path,
      Object.freeze([...neighbors].sort()),
    ]),
  );
}

function registerDependencyPathAdjacencyEdge(params: {
  adjacency: Map<string, Set<string>>;
  from: string;
  to: string;
  direction: RepositoryDependencyDirection;
}): void {
  if (params.direction === "outgoing" || params.direction === "both") {
    const outgoingNeighbors = params.adjacency.get(params.from) ?? new Set<string>();
    outgoingNeighbors.add(params.to);
    params.adjacency.set(params.from, outgoingNeighbors);
  }

  if (params.direction === "incoming" || params.direction === "both") {
    const incomingNeighbors = params.adjacency.get(params.to) ?? new Set<string>();
    incomingNeighbors.add(params.from);
    params.adjacency.set(params.to, incomingNeighbors);
  }
}

function createDependencyPathEdgeSet(
  edges: readonly DependencyEdge[],
): ReadonlySet<string> {
  return new Set(
    edges.map((edge) => createDependencyPathEdgeKey(edge.from, edge.to)),
  );
}

function reconstructRepositoryDependencyPath(params: {
  fromPath: string;
  toPath: string;
  predecessor: ReadonlyMap<string, string>;
}): string[] {
  const path = [params.toPath];
  let currentPath = params.toPath;

  while (currentPath !== params.fromPath) {
    const previousPath = params.predecessor.get(currentPath);
    if (!previousPath) {
      break;
    }

    path.push(previousPath);
    currentPath = previousPath;
  }

  return path.reverse();
}

function buildRepositoryDependencyPathSteps(
  path: readonly string[],
  edgeSet: ReadonlySet<string>,
): readonly RepositoryDependencyPathStep[] {
  const steps: RepositoryDependencyPathStep[] = [];

  for (let index = 0; index < path.length - 1; index += 1) {
    const fromPath = path[index];
    const toPath = path[index + 1];

    if (!fromPath || !toPath) {
      continue;
    }

    steps.push(
      Object.freeze({
        fromPath,
        toPath,
        direction: resolveRepositoryDependencyPathStepDirection({
          fromPath,
          toPath,
          edgeSet,
        }),
      }),
    );
  }

  return Object.freeze(steps);
}

function resolveRepositoryDependencyPathStepDirection(params: {
  fromPath: string;
  toPath: string;
  edgeSet: ReadonlySet<string>;
}): RepositoryDependencyDirection {
  const hasOutgoing = params.edgeSet.has(
    createDependencyPathEdgeKey(params.fromPath, params.toPath),
  );
  const hasIncoming = params.edgeSet.has(
    createDependencyPathEdgeKey(params.toPath, params.fromPath),
  );

  if (hasOutgoing && hasIncoming) {
    return "both";
  }

  if (hasOutgoing) {
    return "outgoing";
  }

  if (hasIncoming) {
    return "incoming";
  }

  return "both";
}

function createDependencyPathEdgeKey(fromPath: string, toPath: string): string {
  return `${fromPath}\u0000${toPath}`;
}

function formatRepositoryDependencyPathSection(
  dependencyPath: RepositoryDependencyPath,
): string {
  if (!dependencyPath.found) {
    return "Path:\n- (none)";
  }

  return `Path:\n${dependencyPath.path.map((path) => `- ${path}`).join("\n")}`;
}

function formatRepositoryDependencyPathStepsSection(
  dependencyPath: RepositoryDependencyPath,
): string {
  if (!dependencyPath.found || dependencyPath.steps.length === 0) {
    return "Hops:\n- (none)";
  }

  return `Hops:\n${dependencyPath.steps
    .map((step) => `- ${formatRepositoryDependencyPathStep(step)}`)
    .join("\n")}`;
}

function formatRepositoryDependencyPathStep(
  step: RepositoryDependencyPathStep,
): string {
  switch (step.direction) {
    case "outgoing":
      return `${step.fromPath} -> ${step.toPath} (depends on)`;
    case "incoming":
      return `${step.fromPath} <- ${step.toPath} (depended on by)`;
    case "both":
      return `${step.fromPath} <-> ${step.toPath} (local dependency cycle)`;
  }
}
