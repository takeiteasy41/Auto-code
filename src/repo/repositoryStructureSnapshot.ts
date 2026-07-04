import { analyzeProjectStructure } from "./projectStructureAnalyzer.js";
import { scanWorkspaceFiles } from "./workspaceScanner.js";
import type {
  RepositoryStructureSnapshot,
  RepositoryStructureSnapshotRequest,
} from "./repositoryStructureTypes.js";

export async function loadRepositoryStructureSnapshot(
  params: RepositoryStructureSnapshotRequest,
): Promise<RepositoryStructureSnapshot> {
  const files = (await scanWorkspaceFiles({
    workspaceRoot: params.workspaceRoot,
  })).sort((left, right) => left.path.localeCompare(right.path));
  const analysis = analyzeProjectStructure({ files });

  return {
    totalFiles: analysis.totalFiles,
    codeFiles: analysis.codeFiles,
    directories: analysis.directories,
    topExtensions: analysis.topExtensions,
    projects: analysis.projects,
    files,
  };
}
