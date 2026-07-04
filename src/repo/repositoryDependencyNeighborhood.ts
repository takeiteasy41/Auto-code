import type { DependencyEdge } from "./types.js";
import type {
  GetRepositoryDependencyNeighborhoodRequest,
  RepositoryDependencyNeighbor,
  RepositoryDependencyDirection,
  RepositoryDependencyNeighborhood,
} from "./repositoryContextTypes.js";
import { toWorkspaceRelativePath } from "./repositoryPathUtils.js";

const EMPTY_NEIGHBORS = Object.freeze(
  [] as RepositoryDependencyNeighbor[],
) as readonly RepositoryDependencyNeighbor[];
const EMPTY_PATHS = Object.freeze([] as string[]) as readonly string[];

export function buildRepositoryDependencyNeighborhood(
  params: GetRepositoryDependencyNeighborhoodRequest & {
    workspaceRoot: string;
    edges: readonly DependencyEdge[];
  },
): RepositoryDependencyNeighborhood {
  const direction = params.direction ?? "both";
  const relativePath = normalizeRepositoryPath(params.workspaceRoot, params.path);
  const localEdges = params.edges.filter((edge) => edge.kind === "local");
  const limit = resolveRepositoryDependencyNeighborhoodLimit(params.limit);
  const depth = resolveRepositoryDependencyNeighborhoodDepth(params.depth);
  const incomingAdjacency = createDependencyAdjacencyMap(localEdges, "incoming");
  const outgoingAdjacency = createDependencyAdjacencyMap(localEdges, "outgoing");
  const incoming = Object.freeze(
    selectDependencyDirectionResults(direction, "incoming")
      ? collectDependencyNeighborhoodNeighbors({
          startPath: relativePath,
          adjacency: incomingAdjacency,
          depth,
          limit,
        })
      : EMPTY_NEIGHBORS,
  );
  const outgoing = Object.freeze(
    selectDependencyDirectionResults(direction, "outgoing")
      ? collectDependencyNeighborhoodNeighbors({
          startPath: relativePath,
          adjacency: outgoingAdjacency,
          depth,
          limit,
        })
      : EMPTY_NEIGHBORS,
  );
  const groupedNeighbors = groupRepositoryDependencyNeighborhoodNeighbors({
    incoming,
    outgoing,
  });

  return Object.freeze({
    path: relativePath,
    direction,
    depth,
    shared: groupedNeighbors.shared,
    incoming: groupedNeighbors.incoming,
    outgoing: groupedNeighbors.outgoing,
  });
}

export function renderRepositoryDependencyNeighborhood(
  neighborhood: RepositoryDependencyNeighborhood,
): string {
  return [
    `Dependency neighborhood for: ${neighborhood.path}`,
    `Direction: ${neighborhood.direction}`,
    `Depth: ${neighborhood.depth}`,
    formatDependencyNeighborhoodSection("Both", neighborhood.shared),
    formatDependencyNeighborhoodSection("Incoming", neighborhood.incoming),
    formatDependencyNeighborhoodSection("Outgoing", neighborhood.outgoing),
  ].join("\n\n");
}

export function formatRepositoryDependencyNeighborhoodSummary(
  neighborhood: RepositoryDependencyNeighborhood,
): string {
  return `${neighborhood.path} | both: ${formatDependencyNeighborSummary(
    neighborhood.shared,
  )} | incoming: ${formatDependencyNeighborSummary(
    neighborhood.incoming,
  )} | outgoing: ${formatDependencyNeighborSummary(neighborhood.outgoing)}`;
}

function normalizeRepositoryPath(workspaceRoot: string, inputPath: string): string {
  return toWorkspaceRelativePath(workspaceRoot, inputPath);
}

function resolveRepositoryDependencyNeighborhoodLimit(limit?: number): number {
  if (limit === undefined) {
    return Number.POSITIVE_INFINITY;
  }

  return Number.isFinite(limit) && limit > 0 ? limit : Number.POSITIVE_INFINITY;
}

function resolveRepositoryDependencyNeighborhoodDepth(depth?: number): number {
  if (depth === undefined) {
    return 1;
  }

  return Number.isInteger(depth) && depth > 0 ? depth : 1;
}

function selectDependencyDirectionResults(
  selectedDirection: RepositoryDependencyDirection,
  sectionDirection: Exclude<RepositoryDependencyDirection, "both">,
): boolean {
  if (
    selectedDirection !== "both" &&
    selectedDirection !== sectionDirection
  ) {
    return false;
  }

  return true;
}

function createDependencyAdjacencyMap(
  edges: readonly DependencyEdge[],
  direction: Exclude<RepositoryDependencyDirection, "both">,
): ReadonlyMap<string, readonly string[]> {
  const adjacency = new Map<string, Set<string>>();

  for (const edge of edges) {
    const key = direction === "incoming" ? edge.to : edge.from;
    const neighbor = direction === "incoming" ? edge.from : edge.to;
    const neighbors = adjacency.get(key) ?? new Set<string>();
    neighbors.add(neighbor);
    adjacency.set(key, neighbors);
  }

  return new Map(
    [...adjacency.entries()].map(([path, neighbors]) => [
      path,
      Object.freeze([...neighbors].sort()),
    ]),
  );
}

function collectDependencyNeighborhoodNeighbors(params: {
  startPath: string;
  adjacency: ReadonlyMap<string, readonly string[]>;
  depth: number;
  limit: number;
}): readonly RepositoryDependencyNeighbor[] {
  const visited = new Set<string>([params.startPath]);
  let frontier = [params.startPath];
  const neighbors: RepositoryDependencyNeighbor[] = [];

  for (
    let currentDepth = 1;
    currentDepth <= params.depth &&
    frontier.length > 0 &&
    neighbors.length < params.limit;
    currentDepth += 1
  ) {
    const nextFrontierSet = new Set<string>();

    for (const path of frontier) {
      const adjacentPaths = params.adjacency.get(path) ?? EMPTY_PATHS;

      for (const adjacentPath of adjacentPaths) {
        if (visited.has(adjacentPath)) {
          continue;
        }

        visited.add(adjacentPath);
        nextFrontierSet.add(adjacentPath);
      }
    }

    const nextFrontier = [...nextFrontierSet].sort();

    for (const path of nextFrontier) {
      neighbors.push(Object.freeze({ path, depth: currentDepth }));

      if (neighbors.length >= params.limit) {
        break;
      }
    }

    frontier = nextFrontier;
  }

  return Object.freeze(neighbors);
}

function groupRepositoryDependencyNeighborhoodNeighbors(
  params: {
    incoming: readonly RepositoryDependencyNeighbor[];
    outgoing: readonly RepositoryDependencyNeighbor[];
  },
): {
  shared: readonly RepositoryDependencyNeighbor[];
  incoming: readonly RepositoryDependencyNeighbor[];
  outgoing: readonly RepositoryDependencyNeighbor[];
} {
  const incomingByPath = new Map(
    params.incoming.map((neighbor) => [neighbor.path, neighbor] as const),
  );
  const outgoingByPath = new Map(
    params.outgoing.map((neighbor) => [neighbor.path, neighbor] as const),
  );

  const sharedPaths = [...incomingByPath.keys()]
    .filter((path) => outgoingByPath.has(path))
    .sort();

  const shared = sharedPaths.map((path) => {
    const incomingNeighbor = incomingByPath.get(path);
    const outgoingNeighbor = outgoingByPath.get(path);
    const depth = Math.min(
      incomingNeighbor?.depth ?? Number.POSITIVE_INFINITY,
      outgoingNeighbor?.depth ?? Number.POSITIVE_INFINITY,
    );

    return Object.freeze({
      path,
      depth: Number.isFinite(depth) ? depth : 1,
    });
  });

  const sharedPathSet = new Set(sharedPaths);
  const incoming = params.incoming.filter(
    (neighbor) => !sharedPathSet.has(neighbor.path),
  );
  const outgoing = params.outgoing.filter(
    (neighbor) => !sharedPathSet.has(neighbor.path),
  );

  return {
    shared: Object.freeze(shared),
    incoming: Object.freeze(incoming),
    outgoing: Object.freeze(outgoing),
  };
}

function formatDependencyNeighborhoodSection(
  title: string,
  neighbors: readonly RepositoryDependencyNeighbor[],
): string {
  if (neighbors.length === 0) {
    return `${title}:\n- (none)`;
  }

  return `${title}:\n${neighbors
    .map((neighbor) => `- ${neighbor.path} (depth ${neighbor.depth})`)
    .join("\n")}`;
}

function formatDependencyNeighborSummary(
  neighbors: readonly RepositoryDependencyNeighbor[],
): string {
  if (neighbors.length === 0) {
    return "(none)";
  }

  return neighbors
    .map((neighbor) =>
      neighbor.depth === 1
        ? neighbor.path
        : `${neighbor.path} (depth ${neighbor.depth})`,
    )
    .join(", ");
}
