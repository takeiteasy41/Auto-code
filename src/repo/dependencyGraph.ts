import type { DependencyEdge } from "./types.js";
import { dedupeDependencyEdges } from "./dependencyEdgeDeduper.js";
import { collectDependencyEdgesForFile } from "./dependencyEdgesForFile.js";
import type { BuildDependencyEdgesRequest } from "./repositoryDependencyTypes.js";
import { selectDependencySourceFiles } from "./dependencySourceFiles.js";

export async function buildDependencyEdges(
  params: BuildDependencyEdgesRequest,
): Promise<DependencyEdge[]> {
  const fileSet = new Set(params.files.map(file => file.path));
  const codeFiles = selectDependencySourceFiles({ files: params.files });
  const edges: DependencyEdge[] = [];

  for (const file of codeFiles) {
    edges.push(
      ...(await collectDependencyEdgesForFile({
        file,
        fileSet,
        workspaceRoot: params.workspaceRoot,
      })),
    );
  }

  return dedupeDependencyEdges(edges);
}
