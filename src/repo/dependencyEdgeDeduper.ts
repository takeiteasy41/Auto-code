import type { DependencyEdge } from "./types.js";

export function dedupeDependencyEdges(
  edges: DependencyEdge[],
): DependencyEdge[] {
  const seen = new Set<string>();
  const deduped: DependencyEdge[] = [];

  for (const edge of edges) {
    const key = `${edge.kind}:${edge.from}:${edge.to}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    deduped.push(edge);
  }

  return deduped;
}
