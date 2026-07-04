import type { RepositoryRetrievalNeighborsRequest } from "./types.js";

export function findRetrievalNeighbors(
  params: RepositoryRetrievalNeighborsRequest,
): string[] {
  const neighbors = new Map<
    string,
    {
      incoming: boolean;
      outgoing: boolean;
    }
  >();

  for (const edge of params.edges) {
    if (edge.kind !== "local") {
      continue;
    }
    if (edge.from === params.path) {
      const entry = neighbors.get(edge.to) ?? {
        incoming: false,
        outgoing: false,
      };
      entry.outgoing = true;
      neighbors.set(edge.to, entry);
    }
    if (edge.to === params.path) {
      const entry = neighbors.get(edge.from) ?? {
        incoming: false,
        outgoing: false,
      };
      entry.incoming = true;
      neighbors.set(edge.from, entry);
    }
  }

  return [...neighbors.entries()]
    .sort(([leftPath], [rightPath]) => leftPath.localeCompare(rightPath))
    .map(([path, direction]) => formatRetrievalNeighbor(path, direction));
}

function formatRetrievalNeighbor(
  path: string,
  direction: {
    incoming: boolean;
    outgoing: boolean;
  },
): string {
  if (direction.incoming && direction.outgoing) {
    return `${path} (both)`;
  }

  if (direction.outgoing) {
    return `${path} (outgoing)`;
  }

  if (direction.incoming) {
    return `${path} (incoming)`;
  }

  return path;
}
