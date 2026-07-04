import { dirname } from "node:path";
import type {
  RepositoryFileRankingRequest,
  RetrievalMatch,
} from "./types.js";
import { findRetrievalNeighbors } from "./repositoryRetrievalNeighbors.js";

export function buildRankedRetrievalMatches(
  params: RepositoryFileRankingRequest,
): RetrievalMatch[] {
  return [...params.scores.entries()]
    .sort((a, b) => compareRankedRetrievalMatches(a, b, params.focusPath))
    .slice(0, params.limit)
    .map(([path, info]) => ({
      path,
      score: info.score,
      reasons: dedupe(info.reasons).slice(0, 3),
      neighbors: findRetrievalNeighbors({
        edges: params.edges,
        path,
      }).slice(0, 5),
    }));
}

function dedupe(values: string[]): string[] {
  return [...new Set(values)];
}

function compareRankedRetrievalMatches(
  left: [string, { score: number }],
  right: [string, { score: number }],
  focusPath?: string,
): number {
  const scoreDifference = right[1].score - left[1].score;
  if (scoreDifference !== 0) {
    return scoreDifference;
  }

  if (focusPath) {
    const focusDirectory = normalizeDirectory(dirname(focusPath));
    const leftCloseness = getPathCloseness(left[0], focusDirectory);
    const rightCloseness = getPathCloseness(right[0], focusDirectory);
    const prefixDifference = rightCloseness.sharedPrefixDepth - leftCloseness.sharedPrefixDepth;
    if (prefixDifference !== 0) {
      return prefixDifference;
    }

    const depthDifference = leftCloseness.depthDifference - rightCloseness.depthDifference;
    if (depthDifference !== 0) {
      return depthDifference;
    }
  }

  return left[0].localeCompare(right[0]);
}

function getPathCloseness(
  path: string,
  focusDirectory: string,
): { sharedPrefixDepth: number; depthDifference: number } {
  const directory = normalizeDirectory(dirname(path));
  return {
    sharedPrefixDepth: countSharedDirectorySegments(directory, focusDirectory),
    depthDifference: Math.abs(
      splitDirectorySegments(directory).length - splitDirectorySegments(focusDirectory).length,
    ),
  };
}

function countSharedDirectorySegments(left: string, right: string): number {
  const leftSegments = splitDirectorySegments(left);
  const rightSegments = splitDirectorySegments(right);
  const maxIndex = Math.min(leftSegments.length, rightSegments.length);
  let index = 0;

  while (index < maxIndex && leftSegments[index] === rightSegments[index]) {
    index += 1;
  }

  return index;
}

function splitDirectorySegments(path: string): readonly string[] {
  const normalized = normalizeDirectory(path);
  if (normalized === "." || normalized === "") {
    return [];
  }

  return normalized.split("/");
}

function normalizeDirectory(path: string): string {
  return path.replace(/\\/g, "/");
}
