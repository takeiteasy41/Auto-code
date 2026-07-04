import type { RetrievalScoreEntry } from "./types.js";
import type { RepositoryRetrievalGraphScoringRequest } from "./types.js";
import { toWorkspaceRelativePath } from "../repo/repositoryPathUtils.js";

const DEFAULT_RETRIEVAL_GRAPH_DISTANCE_LIMIT = 3;
const TRANSITIVE_IMPACT_SCORE_BONUS = 1;
const EMPTY_PATHS = Object.freeze([] as string[]) as readonly string[];

export function mergeGraphDistanceScoreMatches(
  params: RepositoryRetrievalGraphScoringRequest,
): void {
  const focusPath = normalizeRepositoryPath(params.workspaceRoot, params.focusPath);
  const maxDistance = resolveRetrievalGraphDistanceLimit(params.maxDistance);
  const outgoingAdjacency = createDirectedDependencyAdjacencyMap(
    params.edges,
    "outgoing",
  );
  const incomingAdjacency = createDirectedDependencyAdjacencyMap(
    params.edges,
    "incoming",
  );
  const adjacency = createUndirectedDependencyAdjacencyMap(params.edges);
  const outgoingDistances = createDirectedDependencyDistanceMap({
    focusPath,
    adjacency: outgoingAdjacency,
    maxDistance,
  });
  const incomingDistances = createDirectedDependencyDistanceMap({
    focusPath,
    adjacency: incomingAdjacency,
    maxDistance,
  });

  applyGraphScore({
    scores: params.scores,
    path: focusPath,
    score: 6,
    reason: `matches focus path "${focusPath}"`,
  });

  const visited = new Set<string>([focusPath]);
  let frontier = [focusPath];

  for (
    let currentDistance = 1;
    currentDistance <= maxDistance && frontier.length > 0;
    currentDistance += 1
  ) {
    const nextFrontierSet = new Set<string>();

    for (const path of frontier) {
      const adjacentPaths = adjacency.get(path) ?? EMPTY_PATHS;

      for (const adjacentPath of adjacentPaths) {
        if (visited.has(adjacentPath)) {
          continue;
        }

        visited.add(adjacentPath);
        nextFrontierSet.add(adjacentPath);
      }
    }

    const nextFrontier = [...nextFrontierSet].sort();
    const score = resolveGraphDistanceScore(currentDistance);

    if (score > 0) {
      for (const path of nextFrontier) {
        const graphRelation = classifyGraphRelation({
          focusPath,
          candidatePath: path,
          currentDistance,
          incomingDistance: incomingDistances.get(path),
          outgoingDistance: outgoingDistances.get(path),
        });
        applyGraphScore({
          scores: params.scores,
          path,
          score: score + graphRelation.scoreBonus,
          reason: graphRelation.reason,
        });
      }
    }

    frontier = nextFrontier;
  }
}

function normalizeRepositoryPath(workspaceRoot: string, inputPath: string): string {
  return toWorkspaceRelativePath(workspaceRoot, inputPath);
}

function resolveRetrievalGraphDistanceLimit(maxDistance?: number): number {
  if (maxDistance === undefined) {
    return DEFAULT_RETRIEVAL_GRAPH_DISTANCE_LIMIT;
  }

  return Number.isInteger(maxDistance) && maxDistance > 0
    ? maxDistance
    : DEFAULT_RETRIEVAL_GRAPH_DISTANCE_LIMIT;
}

function createUndirectedDependencyAdjacencyMap(
  edges: RepositoryRetrievalGraphScoringRequest["edges"],
): ReadonlyMap<string, readonly string[]> {
  const adjacency = new Map<string, Set<string>>();

  for (const edge of edges) {
    if (edge.kind !== "local") {
      continue;
    }

    registerAdjacency(adjacency, edge.from, edge.to);
    registerAdjacency(adjacency, edge.to, edge.from);
  }

  return new Map(
    [...adjacency.entries()].map(([path, neighbors]) => [
      path,
      Object.freeze([...neighbors].sort()),
    ]),
  );
}

function createDirectedDependencyAdjacencyMap(
  edges: RepositoryRetrievalGraphScoringRequest["edges"],
  direction: "incoming" | "outgoing",
): ReadonlyMap<string, readonly string[]> {
  const adjacency = new Map<string, Set<string>>();

  for (const edge of edges) {
    if (edge.kind !== "local") {
      continue;
    }

    const from = direction === "outgoing" ? edge.from : edge.to;
    const to = direction === "outgoing" ? edge.to : edge.from;
    registerAdjacency(adjacency, from, to);
  }

  return new Map(
    [...adjacency.entries()].map(([path, neighbors]) => [
      path,
      Object.freeze([...neighbors].sort()),
    ]),
  );
}

function createDirectedDependencyDistanceMap(params: {
  focusPath: string;
  adjacency: ReadonlyMap<string, readonly string[]>;
  maxDistance: number;
}): ReadonlyMap<string, number> {
  const distances = new Map<string, number>();
  const visited = new Set<string>([params.focusPath]);
  let frontier = [params.focusPath];

  for (
    let currentDistance = 1;
    currentDistance <= params.maxDistance && frontier.length > 0;
    currentDistance += 1
  ) {
    const nextFrontierSet = new Set<string>();

    for (const path of frontier) {
      const adjacentPaths = params.adjacency.get(path) ?? EMPTY_PATHS;

      for (const adjacentPath of adjacentPaths) {
        if (visited.has(adjacentPath)) {
          continue;
        }

        visited.add(adjacentPath);
        distances.set(adjacentPath, currentDistance);
        nextFrontierSet.add(adjacentPath);
      }
    }

    frontier = [...nextFrontierSet].sort();
  }

  return distances;
}

function registerAdjacency(
  adjacency: Map<string, Set<string>>,
  from: string,
  to: string,
): void {
  const neighbors = adjacency.get(from) ?? new Set<string>();
  neighbors.add(to);
  adjacency.set(from, neighbors);
}

function resolveGraphDistanceScore(distance: number): number {
  switch (distance) {
    case 1:
      return 4;
    case 2:
      return 2;
    case 3:
      return 1;
    default:
      return 0;
  }
}

function classifyGraphRelation(params: {
  focusPath: string;
  candidatePath: string;
  currentDistance: number;
  incomingDistance?: number;
  outgoingDistance?: number;
}): { reason: string; scoreBonus: number } {
  const isDirectDependency = params.outgoingDistance === 1;
  const directlyDependsOnFocus = params.incomingDistance === 1;

  if (isDirectDependency && directlyDependsOnFocus) {
    return {
      reason: `has a direct local dependency cycle with focus path "${params.focusPath}"`,
      scoreBonus: 0,
    };
  }

  if (isDirectDependency) {
    return {
      reason: `is a direct local dependency of focus path "${params.focusPath}"`,
      scoreBonus: 0,
    };
  }

  if (directlyDependsOnFocus) {
    return {
      reason: `directly depends on focus path "${params.focusPath}"`,
      scoreBonus: 0,
    };
  }

  if (
    params.incomingDistance !== undefined &&
    params.outgoingDistance !== undefined
  ) {
    return {
      reason: `has a transitive local dependency cycle with focus path "${params.focusPath}"`,
      scoreBonus: resolveTransitiveImpactScoreBonus(params.incomingDistance),
    };
  }

  if (params.incomingDistance !== undefined) {
    return {
      reason: `transitively depends on focus path "${params.focusPath}"`,
      scoreBonus: resolveTransitiveImpactScoreBonus(params.incomingDistance),
    };
  }

  if (params.outgoingDistance !== undefined) {
    return {
      reason: `is a transitive local dependency of focus path "${params.focusPath}"`,
      scoreBonus: 0,
    };
  }

  return {
    reason: `graph distance ${params.currentDistance} from focus path "${params.focusPath}"`,
    scoreBonus: 0,
  };
}

function resolveTransitiveImpactScoreBonus(incomingDistance: number): number {
  return incomingDistance > 1 ? TRANSITIVE_IMPACT_SCORE_BONUS : 0;
}

function applyGraphScore(params: {
  scores: Map<string, RetrievalScoreEntry>;
  path: string;
  score: number;
  reason: string;
}): void {
  const entry = params.scores.get(params.path) ?? {
    score: 0,
    reasons: [] as string[],
  };

  entry.score += params.score;
  entry.reasons.push(params.reason);
  params.scores.set(params.path, entry);
}
