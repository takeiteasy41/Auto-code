import { buildDependencyEdges } from "./dependencyGraph.js";
import { summarizeExternalDependencies } from "./dependencyEdgeSummary.js";
import { loadExternalDependencyReferenceEntries } from "./externalDependencyReferenceSummary.js";
import type {
  RepositoryDependencySnapshot,
  RepositoryDependencySnapshotRequest,
} from "./repositoryDependencyTypes.js";

export async function loadRepositoryDependencySnapshot(
  params: RepositoryDependencySnapshotRequest,
): Promise<RepositoryDependencySnapshot> {
  const edges = await buildDependencyEdges(params);
  const externalDependencyReferences =
    await loadExternalDependencyReferenceEntries({
      files: params.files,
    });

  return {
    edges,
    externalDependencies: summarizeExternalDependencies(
      externalDependencyReferences,
    ),
    externalDependencyReferences,
  };
}
