import type {
  ExternalDependencyReferenceEntry,
  ExternalDependencySummary,
} from "./types.js";

export function summarizeExternalDependencies(
  references: readonly ExternalDependencyReferenceEntry[],
): ExternalDependencySummary[] {
  const counts = new Map<string, number>();

  for (const reference of references) {
    counts.set(
      reference.name,
      (counts.get(reference.name) ?? 0) + reference.count,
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
    .slice(0, 12)
    .map(([name, count]) => ({ name, count }));
}
