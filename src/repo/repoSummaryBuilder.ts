import type { RepoSummary } from "./types.js";
import { loadRepositoryDependencySnapshot } from "./repositoryDependencySnapshot.js";
import { loadRepositoryStructureSnapshot } from "./repositoryStructureSnapshot.js";
import {
  mergeRepositorySymbolDefinitionEntries,
  scanRepositorySymbolDefinitions,
} from "./repositorySymbolDefinitions.js";
import {
  mergeRepositorySymbolReferenceEdges,
  scanRepositoryLightweightTextReferenceEdges,
} from "./repositoryLightweightTextReferenceEdges.js";
import {
  scanRepositorySemanticJsTsExportDefinitions,
  scanRepositorySemanticJsTsSymbolReferences,
} from "./repositorySemanticJsTsSymbolReferences.js";
import { scanRepositoryNonJsTsSemanticIr } from "./repositoryNonJsTsSemanticIr.js";
import { CURRENT_REPOSITORY_SEMANTIC_SCHEMA_VERSION } from "./repositorySemanticSchema.js";
import type { BuildRepoSummaryRequest } from "./repositorySummaryTypes.js";

export async function buildRepoSummary(
  params: BuildRepoSummaryRequest,
): Promise<RepoSummary> {
  const structure = await loadRepositoryStructureSnapshot({
    workspaceRoot: params.workspaceRoot,
  });
  const dependency = await loadRepositoryDependencySnapshot({
    files: structure.files,
    workspaceRoot: params.workspaceRoot,
  });
  const scannedSymbolDefinitions = await scanRepositorySymbolDefinitions({
    files: structure.files,
    projects: structure.projects,
  });
  const semanticExportDefinitions =
    await scanRepositorySemanticJsTsExportDefinitions({
      workspaceRoot: params.workspaceRoot,
      files: structure.files,
      projects: structure.projects,
      definitions: scannedSymbolDefinitions,
    });
  const symbolDefinitions = mergeRepositorySymbolDefinitionEntries(
    scannedSymbolDefinitions,
    semanticExportDefinitions,
  );
  const semanticSymbolReferenceEdges =
    await scanRepositorySemanticJsTsSymbolReferences({
      workspaceRoot: params.workspaceRoot,
      files: structure.files,
      definitions: symbolDefinitions,
    });
  const nonJsTsSemantic = await scanRepositoryNonJsTsSemanticIr({
    workspaceRoot: params.workspaceRoot,
    files: structure.files,
    projects: structure.projects,
    definitions: symbolDefinitions,
  });
  const lightweightTextSymbolReferenceEdges =
    await scanRepositoryLightweightTextReferenceEdges({
      workspaceRoot: params.workspaceRoot,
      files: structure.files,
      projects: structure.projects,
      definitions: symbolDefinitions,
      referenceEdges: mergeRepositorySymbolReferenceEdges(
        semanticSymbolReferenceEdges,
        nonJsTsSemantic.referenceEdges,
      ),
    });
  const symbolReferenceEdges = mergeRepositorySymbolReferenceEdges(
    semanticSymbolReferenceEdges,
    nonJsTsSemantic.referenceEdges,
    lightweightTextSymbolReferenceEdges,
  );

  return {
    workspaceRoot: params.workspaceRoot,
    scannedAt: new Date().toISOString(),
    semanticSchemaVersion: CURRENT_REPOSITORY_SEMANTIC_SCHEMA_VERSION,
    totalFiles: structure.totalFiles,
    codeFiles: structure.codeFiles,
    directories: structure.directories,
    topExtensions: structure.topExtensions,
    projects: structure.projects,
    files: structure.files,
    edges: dependency.edges,
    externalDependencies: dependency.externalDependencies,
    externalDependencyReferences: dependency.externalDependencyReferences,
    semanticDocuments: nonJsTsSemantic.documents,
    symbolDefinitions,
    symbolReferenceEdges,
  };
}
