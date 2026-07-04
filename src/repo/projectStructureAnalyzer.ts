import { dirname } from "node:path";
import type { ExtensionSummary } from "./types.js";
import type {
  AnalyzeProjectStructureRequest,
  ProjectStructureAnalysis,
} from "./repositoryStructureTypes.js";
import { countCodeFiles } from "./repositoryCodeExtensions.js";
import { buildRepositoryProjectModels } from "./repositoryProjectModel.js";

export function analyzeProjectStructure(
  params: AnalyzeProjectStructureRequest,
): ProjectStructureAnalysis {
  return {
    totalFiles: params.files.length,
    codeFiles: countCodeFiles(params.files),
    directories: summarizeDirectories(params.files.map(file => file.path)),
    topExtensions: summarizeExtensions(params.files),
    projects: buildRepositoryProjectModels({
      files: params.files,
    }),
  };
}

export function summarizeDirectories(paths: string[]): string[] {
  const counts = new Map<string, number>();

  for (const filePath of paths) {
    const dir = dirname(filePath).replace(/\\/g, "/");
    if (dir === ".") {
      continue;
    }
    counts.set(dir, (counts.get(dir) ?? 0) + 1);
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
    .map(([dir]) => dir);
}

export function summarizeExtensions(
  files: AnalyzeProjectStructureRequest["files"],
): ExtensionSummary[] {
  const counts = new Map<string, number>();

  for (const file of files) {
    counts.set(file.extension, (counts.get(file.extension) ?? 0) + 1);
  }

  return [...counts.entries()]
    .sort((a, b) => {
      const countDifference = b[1] - a[1];
      if (countDifference !== 0) {
        return countDifference;
      }

      return a[0].localeCompare(b[0]);
    })
    .slice(0, 10)
    .map(([extension, count]) => ({ extension, count }));
}
