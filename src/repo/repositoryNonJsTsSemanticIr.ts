import { readFile } from "node:fs/promises";
import {
  getRepositoryProjectRootsBySpecificity,
  resolveRepositoryOwnerRootFromRoots,
} from "./repositoryProjectModel.js";
import {
  collectGoPackageName,
  collectJavaImportWildcardRelations,
  collectJavaPackageName,
  collectExplicitPythonAllNames,
  collectPythonFromImportModuleRelations,
  collectPythonImportAliasRelations,
  collectPythonImportModuleRelations,
  collectPythonImportStatementRecords,
  createPythonImportSourcePathResolver,
  createReferenceSanitizerState,
  inferPrecisePythonTextOccurrences,
  isPythonWildcardImportedNameVisible,
  resolveJavaOwnerRoot,
  resolvePythonPackageModuleRelationFromDefinitionPath,
  sanitizeReferenceLine,
  type PythonImportAliasRelation,
  type JavaImportWildcardRelation,
  type PythonImportModuleRelation,
} from "./repositorySymbolReferences.js";
import type {
  FileEntry,
  RepositoryProjectSignal,
  RepositorySemanticDocumentBindingEntry,
  RepositorySemanticDocumentDefinitionEntry,
  RepositorySemanticDocumentEntry,
  RepositorySemanticDocumentOccurrenceEntry,
  RepositorySemanticDocumentReexportEntry,
  RepositorySymbolDefinitionEntry,
  RepositorySymbolReferenceEdgeEntry,
  RepositorySymbolReferenceUsageKind,
} from "./types.js";

type RustSemanticDefinitionCandidate = {
  definitionKey: string;
  definitionPath: string;
  definitionLine: number;
  definitionName: string;
  definitionKind: RepositorySymbolDefinitionEntry["kind"];
  ownerRoot: string | null;
};

type RustUseRelation =
  | {
      type: "named";
      importedName: string;
      localName: string;
      moduleSegments: readonly string[];
      isPublic: boolean;
      statement: string;
      line: number;
      column: number;
    }
  | {
      type: "wildcard";
      moduleSegments: readonly string[];
      isPublic: boolean;
      statement: string;
      line: number;
      column: number;
    };

type RustUseStatementRecord = {
  statement: string;
  startLine: number;
  endLine: number;
};

type RustSemanticFile = {
  path: string;
  root: string | null;
  moduleSegments: readonly string[];
  lines: readonly string[];
  relations: readonly RustUseRelation[];
  useStatementLines: ReadonlySet<number>;
  localModuleTargets: ReadonlyMap<string, string>;
};

type RustQualifiedOccurrence = RepositorySemanticDocumentOccurrenceEntry & {
  targetModuleKey: string;
};

type RustImportedLocalTarget = {
  localName: string;
  modulePath: string;
  importedName: string;
  targetModuleKey: string;
  importLine: number;
  importColumn: number;
  importResolutionKind: RepositorySymbolReferenceEdgeEntry["resolutionKind"];
  occurrenceResolutionKind: RepositorySymbolReferenceEdgeEntry["resolutionKind"];
};

type RustImportedLocalOccurrence = {
  localName: string;
  modulePath: string;
  importedName: string;
  targetModuleKey: string;
  usageKind: Extract<RepositorySymbolReferenceUsageKind, "call" | "read" | "write">;
  line: number;
  column: number;
  resolutionKind: RepositorySymbolReferenceEdgeEntry["resolutionKind"];
};

type GoSemanticDefinitionCandidate = {
  definitionKey: string;
  definitionPath: string;
  definitionLine: number;
  definitionName: string;
  definitionKind: RepositorySymbolDefinitionEntry["kind"];
  ownerRoot: string | null;
};

type GoImportRelation = {
  localName: string;
  importPath: string;
  line: number;
  column: number;
  kind: "alias" | "dot" | "blank";
};

type GoImportStatementRecord = {
  clause: string;
  line: number;
};

type GoSemanticFile = {
  path: string;
  root: string | null;
  lines: readonly string[];
  sanitizedLines: readonly string[];
  packageName: string | null;
  relations: readonly GoImportRelation[];
};

type GoQualifiedOccurrence = RepositorySemanticDocumentOccurrenceEntry & {
  qualifierName: string;
  importPath: string;
};

type GoDotImportOccurrence = RepositorySemanticDocumentOccurrenceEntry & {
  importPath: string;
  importLine: number;
  importColumn: number;
};

type GoSamePackageOccurrence = RepositorySemanticDocumentOccurrenceEntry & {
  packageName: string;
};

type JavaSemanticDefinitionCandidate = {
  definitionKey: string;
  definitionPath: string;
  definitionLine: number;
  definitionName: string;
  definitionKind: RepositorySymbolDefinitionEntry["kind"];
  ownerRoot: string | null;
};

type JavaSemanticFile = {
  path: string;
  root: string | null;
  packageName: string | null;
  sanitizedLines: readonly string[];
  importRelations: readonly JavaImportWildcardRelation[];
};

type JavaImportedTypeOccurrence = {
  usageKind: Extract<
    RepositorySymbolReferenceUsageKind,
    "new" | "extends" | "implements" | "read"
  >;
  line: number;
  column: number;
};

type JavaImportedMemberOccurrence = {
  usageKind: Extract<RepositorySymbolReferenceUsageKind, "call" | "read" | "write">;
  line: number;
  column: number;
};

type PythonSemanticDefinitionCandidate = {
  definitionKey: string;
  definitionPath: string;
  definitionLine: number;
  definitionName: string;
  definitionKind: RepositorySymbolDefinitionEntry["kind"];
  ownerRoot: string | null;
};

type PythonSemanticFile = {
  path: string;
  root: string | null;
  lines: readonly string[];
  sanitizedLines: readonly string[];
  aliasRelations: readonly PythonImportAliasRelation[];
  moduleRelations: readonly PythonImportModuleRelation[];
  explicitAllNames: ReadonlySet<string> | null;
  importStatementLines: ReadonlySet<number>;
};

type PythonImportedLocalTarget = {
  localName: string;
  sourcePath: string;
  modulePath: string;
  importedName: string;
  importLine: number;
  importColumn: number;
};

type PythonImportedLocalOccurrence = {
  usageKind: Extract<RepositorySymbolReferenceUsageKind, "call" | "read" | "write">;
  line: number;
  column: number;
  localName: string;
  sourcePath: string;
  modulePath: string;
  importedName: string;
};

type PythonQualifiedOccurrence = RepositorySemanticDocumentOccurrenceEntry & {
  sourcePath: string;
  exportName: string;
};

type PythonWildcardImportedTarget = {
  exportName: string;
  sourcePath: string;
  modulePath: string;
  importLine: number;
  importColumn: number;
};

export async function scanRepositoryNonJsTsSemanticIr(params: {
  workspaceRoot: string;
  files: readonly FileEntry[];
  projects: readonly RepositoryProjectSignal[];
  definitions: readonly RepositorySymbolDefinitionEntry[];
}): Promise<{
  documents: readonly RepositorySemanticDocumentEntry[];
  referenceEdges: readonly RepositorySymbolReferenceEdgeEntry[];
}> {
  const [pythonResult, rustResult, goResult, javaResult] = await Promise.all([
    scanPythonSemanticIr(params),
    scanRustSemanticIr(params),
    scanGoAliasSemanticIr(params),
    scanJavaSemanticIr(params),
  ]);

  return {
    documents: Object.freeze(
      [
        ...pythonResult.documents,
        ...rustResult.documents,
        ...goResult.documents,
        ...javaResult.documents,
      ].sort(compareSemanticDocuments),
    ),
    referenceEdges: Object.freeze(
      [
        ...pythonResult.referenceEdges,
        ...rustResult.referenceEdges,
        ...goResult.referenceEdges,
        ...javaResult.referenceEdges,
      ].sort(compareSemanticEdges),
    ),
  };
}

async function scanPythonSemanticIr(params: {
  workspaceRoot: string;
  files: readonly FileEntry[];
  projects: readonly RepositoryProjectSignal[];
  definitions: readonly RepositorySymbolDefinitionEntry[];
}): Promise<{
  documents: readonly RepositorySemanticDocumentEntry[];
  referenceEdges: readonly RepositorySymbolReferenceEdgeEntry[];
}> {
  const pythonDefinitions = params.definitions.filter(
    (definition) => definition.family === "python",
  );
  const pythonFiles = params.files.filter((file) => file.extension === ".py");
  if (pythonDefinitions.length === 0 || pythonFiles.length === 0) {
    return {
      documents: [],
      referenceEdges: [],
    };
  }

  const projectRoots = getRepositoryProjectRootsBySpecificity(params.projects);
  const fileSet = new Set(params.files.map((file) => file.path));
  const resolvePythonImportSourcePath = createPythonImportSourcePathResolver({
    workspaceRoot: params.workspaceRoot,
    fileSet,
    projects: params.projects,
    projectRoots,
  });
  const definitionsByPath = new Map<string, RepositorySymbolDefinitionEntry[]>();
  const directExportDefinitionCandidatesByPath = new Map<
    string,
    Map<string, PythonSemanticDefinitionCandidate[]>
  >();
  const packageModuleNamesBySourcePath = new Map<string, Set<string>>();

  for (const definition of pythonDefinitions) {
    const pathDefinitions = definitionsByPath.get(definition.path) ?? [];
    pathDefinitions.push(definition);
    definitionsByPath.set(definition.path, pathDefinitions);

    addPythonSemanticDefinitionCandidates({
      candidatesByPath: directExportDefinitionCandidatesByPath,
      path: definition.path,
      exportName: definition.name,
      candidates: [
        {
          definitionKey: createDefinitionLookupKey(definition),
          definitionPath: definition.path,
          definitionLine: definition.line,
          definitionName: definition.name,
          definitionKind: definition.kind,
          ownerRoot: definition.root,
        },
      ],
    });

    const packageModuleRelation = resolvePythonPackageModuleRelationFromDefinitionPath({
      path: definition.path,
      fileSet,
    });
    if (!packageModuleRelation) {
      continue;
    }

    const moduleNames =
      packageModuleNamesBySourcePath.get(packageModuleRelation.sourcePath) ??
      new Set<string>();
    moduleNames.add(packageModuleRelation.moduleName);
    packageModuleNamesBySourcePath.set(
      packageModuleRelation.sourcePath,
      moduleNames,
    );
  }

  const semanticFiles = (
    await Promise.all(
      pythonFiles.map(async (file) => {
        const content = stripLeadingBom(await readFile(file.absolutePath, "utf8"));
        const lines = Object.freeze(content.split(/\r?\n/));
        const sanitizerState = createReferenceSanitizerState();
        const sanitizedLines = Object.freeze(
          lines.map((line) => sanitizeReferenceLine(line, "python", sanitizerState)),
        );
        const importStatements = collectPythonImportStatementRecords(sanitizedLines);
        const aliasRelations = Object.freeze(
          importStatements.flatMap((record) =>
            collectPythonImportAliasRelations({
              line: record.statement,
              lineNumber: record.startLine,
              fromPath: file.path,
              resolveSourcePath: resolvePythonImportSourcePath,
            }),
          ),
        );
        const moduleRelations = Object.freeze(
          importStatements.flatMap((record) => [
            ...collectPythonImportModuleRelations({
              line: record.statement,
              lineNumber: record.startLine,
              fromPath: file.path,
              resolveSourcePath: resolvePythonImportSourcePath,
            }),
            ...collectPythonFromImportModuleRelations({
              line: record.statement,
              lineNumber: record.startLine,
              fromPath: file.path,
              resolveSourcePath: resolvePythonImportSourcePath,
            }),
          ]),
        );
        const importStatementLines = new Set(
          importStatements.map((record) => record.startLine),
        );

        if (aliasRelations.length === 0 && moduleRelations.length === 0) {
          return null;
        }

        return Object.freeze<PythonSemanticFile>({
          path: file.path,
          root: resolveRepositoryOwnerRootFromRoots(file.path, projectRoots, {
            fallbackToSyntheticRoot: true,
          }),
          lines,
          sanitizedLines,
          aliasRelations,
          moduleRelations,
          explicitAllNames: collectExplicitPythonAllNames(content),
          importStatementLines: Object.freeze(importStatementLines),
        });
      }),
    )
  ).filter((file): file is PythonSemanticFile => file !== null);

  if (semanticFiles.length === 0) {
    return {
      documents: [],
      referenceEdges: [],
    };
  }

  const exportNamesByPath = new Map<string, Set<string>>();
  const exportedDefinitionCandidatesByPath = clonePythonDefinitionCandidateMap(
    directExportDefinitionCandidatesByPath,
  );
  const explicitAllNamesByPath = new Map<string, ReadonlySet<string>>();
  for (const [path, candidatesByName] of directExportDefinitionCandidatesByPath.entries()) {
    exportNamesByPath.set(path, new Set(candidatesByName.keys()));
  }
  for (const file of semanticFiles) {
    if (file.explicitAllNames) {
      explicitAllNamesByPath.set(file.path, file.explicitAllNames);
    }
  }

  let changed = true;
  while (changed) {
    changed = false;

    for (const file of semanticFiles) {
      const exportedNames = exportNamesByPath.get(file.path) ?? new Set<string>();
      exportNamesByPath.set(file.path, exportedNames);

      for (const relation of file.aliasRelations) {
        if (relation.type === "named") {
          if (
            (packageModuleNamesBySourcePath
              .get(relation.sourcePath)
              ?.has(relation.importedName) ?? false)
          ) {
            continue;
          }

          if (
            !exportNamesByPath
              .get(relation.sourcePath)
              ?.has(relation.importedName)
          ) {
            continue;
          }

          const sourceCandidates =
            exportedDefinitionCandidatesByPath
              .get(relation.sourcePath)
              ?.get(relation.importedName) ??
            directExportDefinitionCandidatesByPath
              .get(relation.sourcePath)
              ?.get(relation.importedName) ??
            [];
          if (!exportedNames.has(relation.localName)) {
            exportedNames.add(relation.localName);
            changed = true;
          }
          changed =
            addPythonSemanticDefinitionCandidates({
              candidatesByPath: exportedDefinitionCandidatesByPath,
              path: file.path,
              exportName: relation.localName,
              candidates: sourceCandidates,
            }) || changed;
          continue;
        }

        const sourceExportNames = exportNamesByPath.get(relation.sourcePath);
        if (!sourceExportNames || sourceExportNames.size === 0) {
          continue;
        }

        const sourceCandidatesByName =
          exportedDefinitionCandidatesByPath.get(relation.sourcePath) ??
          directExportDefinitionCandidatesByPath.get(relation.sourcePath);
        let wildcardMatched = false;
        for (const sourceExportName of sourceExportNames) {
          if (
            !isPythonWildcardImportedNameVisible(
              sourceExportName,
              explicitAllNamesByPath.get(relation.sourcePath) ?? null,
            )
          ) {
            continue;
          }

          wildcardMatched = true;
          if (!exportedNames.has(sourceExportName)) {
            exportedNames.add(sourceExportName);
            changed = true;
          }
          changed =
            addPythonSemanticDefinitionCandidates({
              candidatesByPath: exportedDefinitionCandidatesByPath,
              path: file.path,
              exportName: sourceExportName,
              candidates:
                sourceCandidatesByName?.get(sourceExportName) ?? [],
            }) || changed;
        }

        if (!wildcardMatched) {
          continue;
        }
      }
    }
  }

  const documents: RepositorySemanticDocumentEntry[] = [];
  const edgesByKey = new Map<string, RepositorySymbolReferenceEdgeEntry>();

  for (const file of semanticFiles) {
    const definitions =
      definitionsByPath.get(file.path)?.map((definition) =>
        Object.freeze<RepositorySemanticDocumentDefinitionEntry>({
          name: definition.name,
          kind: definition.kind,
          line: definition.line,
          signature: definition.signature,
        }),
      ) ?? [];
    const bindings: RepositorySemanticDocumentBindingEntry[] = [];
    const reexports: RepositorySemanticDocumentReexportEntry[] = [];
    const occurrences: RepositorySemanticDocumentOccurrenceEntry[] = [];
    const importedLocalTargets = collectPythonImportedLocalTargets({
      file,
      exportedDefinitionCandidatesByPath,
      packageModuleNamesBySourcePath,
    });
    const wildcardImportedTargets = collectPythonWildcardImportedTargets({
      file,
      exportedDefinitionCandidatesByPath,
    });
    const importedLocalOccurrences = collectPythonImportedLocalOccurrences({
      file,
      targets: importedLocalTargets,
    });
    const wildcardImportedOccurrences = collectPythonWildcardImportedOccurrences({
      file,
      targets: wildcardImportedTargets,
    });
    const usedImportedLocalNames = new Set(
      [
        ...importedLocalOccurrences.map((occurrence) => occurrence.localName),
        ...wildcardImportedOccurrences.map((occurrence) => occurrence.localName),
      ],
    );

    for (const relation of file.aliasRelations) {
      if (relation.type === "named") {
        if (
          (packageModuleNamesBySourcePath
            .get(relation.sourcePath)
            ?.has(relation.importedName) ?? false)
        ) {
          continue;
        }

        bindings.push(
          Object.freeze({
            kind: "named-import",
            localName: relation.localName,
            importedName: relation.importedName,
            modulePath: relation.modulePath,
            line: relation.line,
            column: relation.column,
            isPublic: true,
          }),
        );
        reexports.push(
          Object.freeze({
            localName: relation.localName,
            sourceModulePath: relation.modulePath,
            sourceName: relation.importedName,
            line: relation.line,
            column: relation.column,
            isPublic: true,
          }),
        );

        const sourceCandidates =
          exportedDefinitionCandidatesByPath
            .get(relation.sourcePath)
            ?.get(relation.importedName) ??
          directExportDefinitionCandidatesByPath
            .get(relation.sourcePath)
            ?.get(relation.importedName) ??
          [];
        for (const candidate of filterCompatiblePythonCandidates(
          sourceCandidates,
          file.root,
        )) {
          if (!usedImportedLocalNames.has(relation.localName)) {
            continue;
          }
          const resolution = resolvePythonNamedImportResolution(relation);
          const edge = Object.freeze<RepositorySymbolReferenceEdgeEntry>({
            definitionName: candidate.definitionName,
            definitionKind: candidate.definitionKind,
            definitionPath: candidate.definitionPath,
            definitionLine: candidate.definitionLine,
            referencePath: file.path,
            referenceLine: relation.line,
            referenceColumn: relation.column,
            usageKind: "import",
            family: "python",
            root: file.root,
            source: "semantic",
            resolutionKind: resolution.kind,
            resolutionDetail: resolution.detail,
          });
          edgesByKey.set(createReferenceEdgeLookupKey(edge), edge);
        }
        continue;
      }

      bindings.push(
        Object.freeze({
          kind: "named-import",
          localName: relation.statement,
          importedName: null,
          modulePath: relation.modulePath,
          line: relation.line,
          column: relation.column,
          isPublic: true,
        }),
      );
    }

    for (const relation of file.moduleRelations) {
      bindings.push(
        Object.freeze({
          kind: "namespace-import",
          localName: relation.memberReferencePrefix,
          importedName: null,
          modulePath: relation.modulePath,
          line: relation.line,
          column: relation.column,
          isPublic: true,
        }),
      );

      const sourceCandidatesByName =
        exportedDefinitionCandidatesByPath.get(relation.sourcePath) ??
        directExportDefinitionCandidatesByPath.get(relation.sourcePath);
      if (!sourceCandidatesByName) {
        continue;
      }

      for (const [exportName, sourceCandidates] of sourceCandidatesByName.entries()) {
        for (const candidate of filterCompatiblePythonCandidates(
          sourceCandidates,
          file.root,
        )) {
          const edge = Object.freeze<RepositorySymbolReferenceEdgeEntry>({
            definitionName: candidate.definitionName,
            definitionKind: candidate.definitionKind,
            definitionPath: candidate.definitionPath,
            definitionLine: candidate.definitionLine,
            referencePath: file.path,
            referenceLine: relation.line,
            referenceColumn: relation.column,
            usageKind: "import",
            family: "python",
            root: file.root,
            source: "semantic",
            resolutionKind: "import-path",
            resolutionDetail: `${renderPythonSourcePathLabel(relation.sourcePath)}:${exportName}`,
          });
          edgesByKey.set(createReferenceEdgeLookupKey(edge), edge);
        }
      }
    }
    for (const target of wildcardImportedTargets) {
      bindings.push(
        Object.freeze({
          kind: "named-import",
          localName: target.exportName,
          importedName: target.exportName,
          modulePath: target.modulePath,
          line: target.importLine,
          column: target.importColumn,
          isPublic: false,
        }),
      );

      const sourceCandidates =
        exportedDefinitionCandidatesByPath
          .get(target.sourcePath)
          ?.get(target.exportName) ??
        directExportDefinitionCandidatesByPath
          .get(target.sourcePath)
          ?.get(target.exportName) ??
        [];
      for (const candidate of filterCompatiblePythonCandidates(
        sourceCandidates,
        file.root,
      )) {
        const edge = Object.freeze<RepositorySymbolReferenceEdgeEntry>({
          definitionName: candidate.definitionName,
          definitionKind: candidate.definitionKind,
          definitionPath: candidate.definitionPath,
          definitionLine: candidate.definitionLine,
          referencePath: file.path,
          referenceLine: target.importLine,
          referenceColumn: target.importColumn,
          usageKind: "import",
          family: "python",
          root: file.root,
          source: "semantic",
          resolutionKind: "wildcard",
          resolutionDetail: `${target.exportName}:${target.sourcePath}`,
        });
        edgesByKey.set(createReferenceEdgeLookupKey(edge), edge);
      }
    }
    for (const occurrence of importedLocalOccurrences) {
      const sourceCandidates =
        exportedDefinitionCandidatesByPath
          .get(occurrence.sourcePath)
          ?.get(occurrence.importedName) ??
        directExportDefinitionCandidatesByPath
          .get(occurrence.sourcePath)
          ?.get(occurrence.importedName) ??
        [];
      for (const candidate of filterCompatiblePythonCandidates(
        sourceCandidates,
        file.root,
      )) {
        const resolution = resolvePythonNamedImportResolution(occurrence);
        const edge = Object.freeze<RepositorySymbolReferenceEdgeEntry>({
          definitionName: candidate.definitionName,
          definitionKind: candidate.definitionKind,
          definitionPath: candidate.definitionPath,
          definitionLine: candidate.definitionLine,
          referencePath: file.path,
          referenceLine: occurrence.line,
          referenceColumn: occurrence.column,
          usageKind: occurrence.usageKind,
          family: "python",
          root: file.root,
          source: "semantic",
          resolutionKind: resolution.kind,
          resolutionDetail: resolution.detail,
        });
        edgesByKey.set(createReferenceEdgeLookupKey(edge), edge);
      }
    }
    for (const occurrence of wildcardImportedOccurrences) {
      const sourceCandidates =
        exportedDefinitionCandidatesByPath
          .get(occurrence.sourcePath)
          ?.get(occurrence.exportName) ??
        directExportDefinitionCandidatesByPath
          .get(occurrence.sourcePath)
          ?.get(occurrence.exportName) ??
        [];
      for (const candidate of filterCompatiblePythonCandidates(
        sourceCandidates,
        file.root,
      )) {
        const edge = Object.freeze<RepositorySymbolReferenceEdgeEntry>({
          definitionName: candidate.definitionName,
          definitionKind: candidate.definitionKind,
          definitionPath: candidate.definitionPath,
          definitionLine: candidate.definitionLine,
          referencePath: file.path,
          referenceLine: occurrence.line,
          referenceColumn: occurrence.column,
          usageKind: occurrence.usageKind,
          family: "python",
          root: file.root,
          source: "semantic",
          resolutionKind: "wildcard",
          resolutionDetail: `${occurrence.localName}:${occurrence.sourcePath}`,
        });
        edgesByKey.set(createReferenceEdgeLookupKey(edge), edge);
      }
    }

    const qualifiedOccurrences = collectPythonQualifiedOccurrences({
      file,
      exportedDefinitionCandidatesByPath,
    });
    for (const occurrence of qualifiedOccurrences) {
      occurrences.push(
        Object.freeze<RepositorySemanticDocumentOccurrenceEntry>({
          qualifierName: occurrence.qualifierName,
          memberName: occurrence.memberName,
          usageKind: occurrence.usageKind,
          line: occurrence.line,
          column: occurrence.column,
        }),
      );

      const sourceCandidates =
        exportedDefinitionCandidatesByPath
          .get(occurrence.sourcePath)
          ?.get(occurrence.exportName) ??
        directExportDefinitionCandidatesByPath
          .get(occurrence.sourcePath)
          ?.get(occurrence.exportName) ??
        [];
      for (const candidate of filterCompatiblePythonCandidates(
        sourceCandidates,
        file.root,
      )) {
        const edge = Object.freeze<RepositorySymbolReferenceEdgeEntry>({
          definitionName: candidate.definitionName,
          definitionKind: candidate.definitionKind,
          definitionPath: candidate.definitionPath,
          definitionLine: candidate.definitionLine,
          referencePath: file.path,
          referenceLine: occurrence.line,
          referenceColumn: occurrence.column,
          usageKind: occurrence.usageKind,
          family: "python",
          root: file.root,
          source: "semantic",
          resolutionKind: "qualified",
          resolutionDetail: `${occurrence.qualifierName}.${occurrence.memberName}`,
        });
        edgesByKey.set(createReferenceEdgeLookupKey(edge), edge);
      }
    }

    if (
      bindings.length > 0 ||
      reexports.length > 0 ||
      occurrences.length > 0
    ) {
      documents.push(
        Object.freeze({
          family: "python",
          root: file.root ?? ".",
          path: file.path,
          parser: "python-import-graph-v1",
          definitions: Object.freeze(definitions),
          bindings: Object.freeze(bindings),
          reexports: Object.freeze(reexports),
          occurrences: Object.freeze(occurrences),
        }),
      );
    }
  }

  return {
    documents: Object.freeze(documents.sort(compareSemanticDocuments)),
    referenceEdges: Object.freeze(
      [...edgesByKey.values()].sort(compareSemanticEdges),
    ),
  };
}

async function scanRustSemanticIr(params: {
  files: readonly FileEntry[];
  projects: readonly RepositoryProjectSignal[];
  definitions: readonly RepositorySymbolDefinitionEntry[];
}): Promise<{
  documents: readonly RepositorySemanticDocumentEntry[];
  referenceEdges: readonly RepositorySymbolReferenceEdgeEntry[];
}> {
  const rustDefinitions = params.definitions.filter(
    (definition) => definition.family === "rust" && definition.root !== null,
  );
  const rustFiles = params.files.filter((file) => file.extension === ".rs");
  if (rustDefinitions.length === 0 || rustFiles.length === 0) {
    return {
      documents: [],
      referenceEdges: [],
    };
  }

  const projectRoots = getRepositoryProjectRootsBySpecificity(params.projects);
  const directDefinitionCandidatesByModule = new Map<
    string,
    Map<string, RustSemanticDefinitionCandidate[]>
  >();
  const definitionsByPath = new Map<string, RepositorySymbolDefinitionEntry[]>();

  for (const definition of rustDefinitions) {
    const moduleSegments = getRustModuleSegmentsForFilePath(definition.path);
    if (!moduleSegments) {
      continue;
    }

    const moduleKey = createRustModuleSegmentsKey(moduleSegments);
    addRustDefinitionCandidates({
      candidatesByModule: directDefinitionCandidatesByModule,
      moduleKey,
      exportName: definition.name,
      candidates: [
        {
          definitionKey: createDefinitionLookupKey(definition),
          definitionPath: definition.path,
          definitionLine: definition.line,
          definitionName: definition.name,
          definitionKind: definition.kind,
          ownerRoot: definition.root,
        },
      ],
    });

    const pathDefinitions = definitionsByPath.get(definition.path) ?? [];
    pathDefinitions.push(definition);
    definitionsByPath.set(definition.path, pathDefinitions);
  }

  const semanticFiles = (
    await Promise.all(
      rustFiles.map(async (file) => {
        const moduleSegments = getRustModuleSegmentsForFilePath(file.path);
        if (!moduleSegments) {
          return null;
        }

        const content = stripLeadingBom(await readFile(file.absolutePath, "utf8"));
        const lines = Object.freeze(content.split(/\r?\n/));
        const statementRecords = collectRustUseStatementRecords(lines);
        const relations = Object.freeze(
          statementRecords.flatMap((record) =>
            collectRustUseAliasRelations(record, file.path, lines),
          ),
        );
        const useStatementLines = buildRustUseStatementLines(statementRecords);
        const localModuleTargets = collectRustDeclaredModuleTargets({
          currentModuleSegments: moduleSegments,
          lines,
        });

        return Object.freeze<RustSemanticFile>({
          path: file.path,
          root: resolveRepositoryOwnerRootFromRoots(file.path, projectRoots, {
            fallbackToSyntheticRoot: true,
          }),
          moduleSegments,
          lines,
          relations,
          useStatementLines,
          localModuleTargets,
        });
      }),
    )
  ).filter((file): file is RustSemanticFile => file !== null);

  if (semanticFiles.length === 0) {
    return {
      documents: [],
      referenceEdges: [],
    };
  }

  const exportedDefinitionCandidatesByModule = cloneDefinitionCandidateMap(
    directDefinitionCandidatesByModule,
  );
  const reexportModuleKeys = new Set<string>();
  let changed = true;
  while (changed) {
    changed = false;

    for (const file of semanticFiles) {
      const currentModuleKey = createRustModuleSegmentsKey(file.moduleSegments);
      for (const relation of file.relations) {
        if (!relation.isPublic) {
          continue;
        }

        const sourceModuleKey = createRustModuleSegmentsKey(relation.moduleSegments);
        const sourceCandidatesByName =
          exportedDefinitionCandidatesByModule.get(sourceModuleKey);
        const namespaceCandidatesByName =
          relation.type === "named"
            ? exportedDefinitionCandidatesByModule.get(
                createRustNamespaceImportModuleKey(relation),
              )
            : null;
        if (
          (!sourceCandidatesByName || sourceCandidatesByName.size === 0) &&
          (!namespaceCandidatesByName || namespaceCandidatesByName.size === 0)
        ) {
          continue;
        }

        reexportModuleKeys.add(currentModuleKey);
        if (relation.type === "named") {
          const sourceCandidates =
            sourceCandidatesByName?.get(relation.importedName) ?? [];
          if (sourceCandidates.length > 0) {
            changed =
              addRustDefinitionCandidates({
                candidatesByModule: exportedDefinitionCandidatesByModule,
                moduleKey: currentModuleKey,
                exportName: relation.localName,
                candidates: sourceCandidates,
              }) || changed;
          }

          if (
            namespaceCandidatesByName &&
            namespaceCandidatesByName.size > 0
          ) {
            const namespaceAliasModuleKey = createRustModuleSegmentsKey([
              ...file.moduleSegments,
              relation.localName,
            ]);
            reexportModuleKeys.add(namespaceAliasModuleKey);
            for (const [exportName, candidates] of namespaceCandidatesByName.entries()) {
              changed =
                addRustDefinitionCandidates({
                  candidatesByModule: exportedDefinitionCandidatesByModule,
                  moduleKey: namespaceAliasModuleKey,
                  exportName,
                  candidates,
                }) || changed;
            }
          }
          continue;
        }

        if (!sourceCandidatesByName) {
          continue;
        }
        for (const [exportName, candidates] of sourceCandidatesByName.entries()) {
          changed =
            addRustDefinitionCandidates({
              candidatesByModule: exportedDefinitionCandidatesByModule,
              moduleKey: currentModuleKey,
              exportName,
              candidates,
            }) || changed;
        }
      }
    }
  }

  const documents: RepositorySemanticDocumentEntry[] = [];
  const edgesByKey = new Map<string, RepositorySymbolReferenceEdgeEntry>();

  for (const file of semanticFiles) {
    const currentModuleKey = createRustModuleSegmentsKey(file.moduleSegments);
    const definitions =
      definitionsByPath.get(file.path)?.map((definition) =>
        Object.freeze<RepositorySemanticDocumentDefinitionEntry>({
          name: definition.name,
          kind: definition.kind,
          line: definition.line,
          signature: definition.signature,
        }),
      ) ?? [];

    const bindings: RepositorySemanticDocumentBindingEntry[] = [];
    const reexports: RepositorySemanticDocumentReexportEntry[] = [];
    for (const relation of file.relations) {
      if (relation.type !== "named") {
        continue;
      }

      const namespaceTargetKey = createRustNamespaceImportModuleKey(relation);
      const modulePath = formatRustModulePath(relation.moduleSegments);
      const isNamespaceImport =
        (exportedDefinitionCandidatesByModule.get(namespaceTargetKey)?.size ?? 0) > 0;
      bindings.push(
        Object.freeze({
          kind:
            relation.isPublic && !isNamespaceImport
              ? "named-reexport"
              : isNamespaceImport
                ? "namespace-import"
                : "named-import",
          localName: relation.localName,
          importedName: relation.importedName,
          modulePath,
          line: relation.line,
          column: relation.column,
          isPublic: relation.isPublic,
        }),
      );

      const sourceCandidates =
        exportedDefinitionCandidatesByModule
          .get(createRustModuleSegmentsKey(relation.moduleSegments))
          ?.get(relation.importedName) ?? [];
      if (relation.isPublic && sourceCandidates.length > 0) {
        reexports.push(
          Object.freeze({
            localName: relation.localName,
            sourceModulePath: modulePath,
            sourceName: relation.importedName,
            line: relation.line,
            column: relation.column,
            isPublic: true,
          }),
        );
      }
    }

    for (const relation of file.relations) {
      if (relation.type !== "named") {
        continue;
      }

      const directSourceCandidates =
        exportedDefinitionCandidatesByModule
          .get(createRustModuleSegmentsKey(relation.moduleSegments))
          ?.get(relation.importedName) ?? [];
      const namespaceTargetKey = createRustNamespaceImportModuleKey(relation);
      const namespaceSourceCandidates = flattenRustCandidatesForModule(
        exportedDefinitionCandidatesByModule.get(namespaceTargetKey),
      );
      const isNamespaceImport =
        directSourceCandidates.length === 0 && namespaceSourceCandidates.length > 0;
      const sourceCandidates =
        directSourceCandidates.length > 0
          ? directSourceCandidates
          : namespaceSourceCandidates;
      if (sourceCandidates.length === 0) {
        continue;
      }

      for (const candidate of filterCompatibleRustCandidates(
        sourceCandidates,
        file.root,
      )) {
        const edge = createSemanticRustEdge({
          candidate,
          referencePath: file.path,
          referenceLine: relation.line,
          referenceColumn: relation.column,
          usageKind: "import",
          root: file.root,
          resolutionKind: "alias-local",
          resolutionDetail:
            relation.isPublic && isNamespaceImport
              ? formatRustNamespaceReexportResolutionDetail(relation)
              : relation.localName,
        });
        edgesByKey.set(createReferenceEdgeLookupKey(edge), edge);
      }
    }

    const localDefinitionNames = new Set(
      (definitionsByPath.get(file.path) ?? []).map((definition) => definition.name),
    );
    const wildcardImportTargets = collectRustWildcardImportTargets({
      file,
      exportedDefinitionCandidatesByModule,
      localDefinitionNames,
    });
    for (const target of wildcardImportTargets) {
      bindings.push(
        Object.freeze({
          kind: "named-import",
          localName: target.localName,
          importedName: target.importedName,
          modulePath: target.modulePath,
          line: target.importLine,
          column: target.importColumn,
          isPublic: false,
        }),
      );
    }
    for (const target of wildcardImportTargets) {
      const candidates =
        exportedDefinitionCandidatesByModule
          .get(target.targetModuleKey)
          ?.get(target.importedName) ?? [];
      for (const candidate of filterCompatibleRustCandidates(candidates, file.root)) {
        const edge = createSemanticRustEdge({
          candidate,
          referencePath: file.path,
          referenceLine: target.importLine,
          referenceColumn: target.importColumn,
          usageKind: "import",
          root: file.root,
          resolutionKind: target.importResolutionKind,
          resolutionDetail: `${target.localName}:${target.modulePath}`,
        });
        edgesByKey.set(createReferenceEdgeLookupKey(edge), edge);
      }
    }

    const importedLocalOccurrences = collectRustImportedLocalOccurrences({
      file,
      targets: [
        ...collectRustNamedImportTargets({
          file,
          exportedDefinitionCandidatesByModule,
          localDefinitionNames,
        }),
        ...wildcardImportTargets,
      ],
    });
    for (const occurrence of importedLocalOccurrences) {
      const candidates =
        exportedDefinitionCandidatesByModule
          .get(occurrence.targetModuleKey)
          ?.get(occurrence.importedName) ?? [];
      for (const candidate of filterCompatibleRustCandidates(candidates, file.root)) {
        const edge = createSemanticRustEdge({
          candidate,
          referencePath: file.path,
          referenceLine: occurrence.line,
          referenceColumn: occurrence.column,
          usageKind: occurrence.usageKind,
          root: file.root,
          resolutionKind: occurrence.resolutionKind,
          resolutionDetail: `${occurrence.localName}:${occurrence.modulePath}`,
        });
        edgesByKey.set(createReferenceEdgeLookupKey(edge), edge);
      }
    }

    const namespaceAliasTargets = buildRustNamespaceAliasTargetsForFile({
      file,
      exportedDefinitionCandidatesByModule,
    });
    const occurrences = collectRustQualifiedOccurrences({
      file,
      exportedDefinitionCandidatesByModule,
      namespaceAliasTargets,
      reexportModuleKeys,
    });

    for (const occurrence of occurrences) {
      const candidates =
        exportedDefinitionCandidatesByModule
          .get(occurrence.targetModuleKey)
          ?.get(occurrence.memberName) ?? [];
      for (const candidate of filterCompatibleRustCandidates(candidates, file.root)) {
        const edge = createSemanticRustEdge({
          candidate,
          referencePath: file.path,
          referenceLine: occurrence.line,
          referenceColumn: occurrence.column,
          usageKind: occurrence.usageKind,
          root: file.root,
          resolutionKind: "qualified",
          resolutionDetail: `${occurrence.qualifierName}::${occurrence.memberName}`,
        });
        edgesByKey.set(createReferenceEdgeLookupKey(edge), edge);
      }
    }

    if (
      bindings.length > 0 ||
      reexports.length > 0 ||
      occurrences.length > 0
    ) {
      documents.push(
        Object.freeze({
          family: "rust",
          root: file.root ?? ".",
          path: file.path,
          parser: "rust-use-graph-v1",
          definitions: Object.freeze(definitions),
          bindings: Object.freeze(bindings),
          reexports: Object.freeze(reexports),
          occurrences: Object.freeze(
            occurrences.map((occurrence) =>
              Object.freeze<RepositorySemanticDocumentOccurrenceEntry>({
                qualifierName: occurrence.qualifierName,
                memberName: occurrence.memberName,
                usageKind: occurrence.usageKind,
                line: occurrence.line,
                column: occurrence.column,
              }),
            ),
          ),
        }),
      );
    }
  }

  return {
    documents: Object.freeze(documents.sort(compareSemanticDocuments)),
    referenceEdges: Object.freeze(
      [...edgesByKey.values()].sort(compareSemanticEdges),
    ),
  };
}

function collectRustQualifiedOccurrences(params: {
  file: RustSemanticFile;
  exportedDefinitionCandidatesByModule: ReadonlyMap<
    string,
    ReadonlyMap<string, readonly RustSemanticDefinitionCandidate[]>
  >;
  namespaceAliasTargets: ReadonlyMap<string, string>;
  reexportModuleKeys: ReadonlySet<string>;
}): readonly RustQualifiedOccurrence[] {
  const occurrences: RustQualifiedOccurrence[] = [];

  for (let lineIndex = 0; lineIndex < params.file.lines.length; lineIndex += 1) {
    const line = params.file.lines[lineIndex] ?? "";
    const trimmed = line.trim();
    if (trimmed.length === 0 || /^(?:(?:pub(?:\([^)]*\))?\s+)?use)\b/.test(trimmed)) {
      continue;
    }

    const regex = /\b([A-Za-z_][\w]*)\s*::\s*([A-Za-z_][\w]*)/g;
    for (const match of line.matchAll(regex)) {
      const qualifierName = match[1] ?? "";
      const memberName = match[2] ?? "";
      if (!qualifierName || !memberName) {
        continue;
      }

      const targetModuleKey =
        params.namespaceAliasTargets.get(qualifierName) ??
        params.file.localModuleTargets.get(qualifierName) ??
        resolveRustDirectModuleTargetKey({
          qualifierName,
          currentModuleSegments: params.file.moduleSegments,
          exportedDefinitionCandidatesByModule: params.exportedDefinitionCandidatesByModule,
          reexportModuleKeys: params.reexportModuleKeys,
        });
      if (!targetModuleKey) {
        continue;
      }

      if (
        !(
          params.exportedDefinitionCandidatesByModule
            .get(targetModuleKey)
            ?.has(memberName) ?? false
        )
      ) {
        continue;
      }

      const matchText = match[0] ?? "";
      const column = (match.index ?? 0) + 1;
      const afterMatch = line.slice((match.index ?? 0) + matchText.length);
      occurrences.push(
        Object.freeze({
          qualifierName,
          memberName,
          targetModuleKey,
          usageKind: resolveQualifiedOccurrenceUsageKind(afterMatch),
          line: lineIndex + 1,
          column,
        }),
      );
    }
  }

  return Object.freeze(occurrences.sort(compareQualifiedOccurrences));
}

function buildRustNamespaceAliasTargetsForFile(params: {
  file: RustSemanticFile;
  exportedDefinitionCandidatesByModule: ReadonlyMap<
    string,
    ReadonlyMap<string, readonly RustSemanticDefinitionCandidate[]>
  >;
}): ReadonlyMap<string, string> {
    const targets = new Map<string, string>();

  for (const relation of params.file.relations) {
    if (relation.type !== "named") {
      continue;
    }

    const namespaceTargetKey = createRustNamespaceImportModuleKey(relation);
    if (
      (params.exportedDefinitionCandidatesByModule.get(namespaceTargetKey)?.size ?? 0) ===
      0
    ) {
      continue;
    }

    targets.set(relation.localName, namespaceTargetKey);
  }

  return targets;
}

function resolveRustDirectModuleTargetKey(params: {
  qualifierName: string;
  currentModuleSegments: readonly string[];
  exportedDefinitionCandidatesByModule: ReadonlyMap<
    string,
    ReadonlyMap<string, readonly RustSemanticDefinitionCandidate[]>
  >;
  reexportModuleKeys: ReadonlySet<string>;
}): string | null {
  const directChildModuleKey = createRustModuleSegmentsKey([
    ...params.currentModuleSegments,
    params.qualifierName,
  ]);
  if (
    params.reexportModuleKeys.has(directChildModuleKey) &&
    (params.exportedDefinitionCandidatesByModule.get(directChildModuleKey)?.size ?? 0) > 0
  ) {
    return directChildModuleKey;
  }

  if (params.currentModuleSegments.length > 0) {
    const crateRootModuleKey = createRustModuleSegmentsKey([params.qualifierName]);
    if (
      params.reexportModuleKeys.has(crateRootModuleKey) &&
      (params.exportedDefinitionCandidatesByModule.get(crateRootModuleKey)?.size ?? 0) > 0
    ) {
      return crateRootModuleKey;
    }
  }

  return null;
}

function resolveQualifiedOccurrenceUsageKind(
  afterMatch: string,
): Extract<RepositorySymbolReferenceUsageKind, "call" | "read" | "write"> {
  if (/^\s*\(/.test(afterMatch)) {
    return "call";
  }

  if (/^\s*=/.test(afterMatch)) {
    return "write";
  }

  return "read";
}

function createSemanticRustEdge(params: {
  candidate: RustSemanticDefinitionCandidate;
  referencePath: string;
  referenceLine: number;
  referenceColumn: number;
  usageKind: RepositorySymbolReferenceUsageKind;
  root: string | null;
  resolutionKind: RepositorySymbolReferenceEdgeEntry["resolutionKind"];
  resolutionDetail: string;
}): RepositorySymbolReferenceEdgeEntry {
  return Object.freeze({
    definitionName: params.candidate.definitionName,
    definitionKind: params.candidate.definitionKind,
    definitionPath: params.candidate.definitionPath,
    definitionLine: params.candidate.definitionLine,
    referencePath: params.referencePath,
    referenceLine: params.referenceLine,
    referenceColumn: params.referenceColumn,
    usageKind: params.usageKind,
    family: "rust",
    root: params.root,
    source: "semantic",
    resolutionKind: params.resolutionKind ?? null,
    resolutionDetail: params.resolutionDetail,
  });
}

function filterCompatibleRustCandidates(
  candidates: readonly RustSemanticDefinitionCandidate[],
  fileOwnerRoot: string | null,
): readonly RustSemanticDefinitionCandidate[] {
  return candidates.filter(
    (candidate) =>
      fileOwnerRoot === null ||
      candidate.ownerRoot === null ||
      candidate.ownerRoot === fileOwnerRoot,
  );
}

function flattenRustCandidatesForModule(
  candidatesByName:
    | ReadonlyMap<string, readonly RustSemanticDefinitionCandidate[]>
    | undefined,
): readonly RustSemanticDefinitionCandidate[] {
  if (!candidatesByName) {
    return [];
  }

  const merged = new Map<string, RustSemanticDefinitionCandidate>();
  for (const candidates of candidatesByName.values()) {
    for (const candidate of candidates) {
      merged.set(candidate.definitionKey, candidate);
    }
  }

  return [...merged.values()];
}

function addRustDefinitionCandidates(params: {
  candidatesByModule: Map<string, Map<string, RustSemanticDefinitionCandidate[]>>;
  moduleKey: string;
  exportName: string;
  candidates: readonly RustSemanticDefinitionCandidate[];
}): boolean {
  if (params.candidates.length === 0) {
    return false;
  }

  const candidatesByName =
    params.candidatesByModule.get(params.moduleKey) ??
    new Map<string, RustSemanticDefinitionCandidate[]>();
  const existing = candidatesByName.get(params.exportName) ?? [];
  const merged = new Map<string, RustSemanticDefinitionCandidate>();
  for (const candidate of existing) {
    merged.set(candidate.definitionKey, candidate);
  }
  for (const candidate of params.candidates) {
    merged.set(candidate.definitionKey, candidate);
  }

  const changed = merged.size !== existing.length;
  if (changed) {
    candidatesByName.set(params.exportName, [...merged.values()]);
    params.candidatesByModule.set(params.moduleKey, candidatesByName);
  }

  return changed;
}

function cloneDefinitionCandidateMap(
  source: ReadonlyMap<
    string,
    ReadonlyMap<string, readonly RustSemanticDefinitionCandidate[]>
  >,
): Map<string, Map<string, RustSemanticDefinitionCandidate[]>> {
  return new Map(
    [...source.entries()].map(([moduleKey, candidatesByName]) => [
      moduleKey,
      new Map(
        [...candidatesByName.entries()].map(([name, candidates]) => [
          name,
          [...candidates],
        ]),
      ),
    ]),
  );
}

function collectRustUseAliasRelations(
  record: RustUseStatementRecord,
  filePath: string,
  lines: readonly string[],
): readonly RustUseRelation[] {
  const match = record.statement.match(
    /^\s*(?:(pub(?:\([^)]*\))?)\s+)?use\s+(.+?)\s*;\s*$/,
  );
  if (!match) {
    return [];
  }

  const currentModuleSegments = getRustModuleSegmentsForFilePath(filePath);
  if (!currentModuleSegments) {
    return [];
  }

  return parseRustUseAliasClause(
    match[2] ?? "",
    currentModuleSegments,
    [],
    Boolean(match[1]),
    record.statement.trim(),
    record.startLine,
    lines,
  );
}

function collectRustUseStatementRecords(
  lines: readonly string[],
): readonly RustUseStatementRecord[] {
  const statements: RustUseStatementRecord[] = [];
  let currentStatement: string[] | null = null;
  let currentStartLine = -1;
  let braceDepth = 0;

  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = (lines[index] ?? "").trim();
    if (!currentStatement) {
      if (!isRustUseStatementStart(trimmed)) {
        continue;
      }

      currentStatement = [trimmed];
      currentStartLine = index + 1;
      braceDepth = countRustUseBraceDelta(trimmed);
      if (trimmed.includes(";") && braceDepth <= 0) {
        statements.push(
          Object.freeze({
            statement: currentStatement.join(" "),
            startLine: currentStartLine,
            endLine: currentStartLine,
          }),
        );
        currentStatement = null;
        currentStartLine = -1;
        braceDepth = 0;
      }
      continue;
    }

    currentStatement.push(trimmed);
    braceDepth += countRustUseBraceDelta(trimmed);
    if (trimmed.includes(";") && braceDepth <= 0) {
      statements.push(
        Object.freeze({
          statement: currentStatement.join(" "),
          startLine: currentStartLine,
          endLine: index + 1,
        }),
      );
      currentStatement = null;
      currentStartLine = -1;
      braceDepth = 0;
    }
  }

  return Object.freeze(statements);
}

function buildRustUseStatementLines(
  records: readonly RustUseStatementRecord[],
): ReadonlySet<number> {
  const lines = new Set<number>();
  for (const record of records) {
    for (let line = record.startLine; line <= record.endLine; line += 1) {
      lines.add(line);
    }
  }

  return lines;
}

function collectRustDeclaredModuleTargets(params: {
  currentModuleSegments: readonly string[];
  lines: readonly string[];
}): ReadonlyMap<string, string> {
  const targets = new Map<string, string>();

  for (const line of params.lines) {
    const trimmed = stripRustLineComment(line).trim();
    const match = trimmed.match(
      /^(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_][\w]*)\s*;\s*$/,
    );
    const localModuleName = match?.[1] ?? "";
    if (!localModuleName) {
      continue;
    }

    targets.set(
      localModuleName,
      createRustModuleSegmentsKey([
        ...params.currentModuleSegments,
        localModuleName,
      ]),
    );
  }

  return targets;
}

function collectRustNamedImportTargets(params: {
  file: RustSemanticFile;
  exportedDefinitionCandidatesByModule: ReadonlyMap<
    string,
    ReadonlyMap<string, readonly RustSemanticDefinitionCandidate[]>
  >;
  localDefinitionNames: ReadonlySet<string>;
}): readonly RustImportedLocalTarget[] {
  const directImportRelations = params.file.relations
    .filter(
      (relation): relation is Extract<RustUseRelation, { type: "named" }> =>
        relation.type === "named",
    )
    .map((relation) => {
      const targetModuleKey = createRustModuleSegmentsKey(relation.moduleSegments);
      const candidates =
        params.exportedDefinitionCandidatesByModule
          .get(targetModuleKey)
          ?.get(relation.importedName) ?? [];
      return {
        relation,
        targetModuleKey,
        modulePath: formatRustModulePath(relation.moduleSegments),
        hasCandidates: candidates.length > 0,
      };
    })
    .filter(
      (entry) =>
        entry.hasCandidates &&
        !params.localDefinitionNames.has(entry.relation.localName),
    );
  if (directImportRelations.length === 0) {
    return [];
  }

  return Object.freeze(
    directImportRelations.map((entry) =>
      Object.freeze({
        localName: entry.relation.localName,
        modulePath: entry.modulePath,
        importedName: entry.relation.importedName,
        targetModuleKey: entry.targetModuleKey,
        importLine: entry.relation.line,
        importColumn: entry.relation.column,
        importResolutionKind: "alias-local" as const,
        occurrenceResolutionKind: "import-path" as const,
      }),
    ),
  );
}

function collectRustWildcardImportTargets(params: {
  file: RustSemanticFile;
  exportedDefinitionCandidatesByModule: ReadonlyMap<
    string,
    ReadonlyMap<string, readonly RustSemanticDefinitionCandidate[]>
  >;
  localDefinitionNames: ReadonlySet<string>;
}): readonly RustImportedLocalTarget[] {
  const targetsByKey = new Map<string, RustImportedLocalTarget>();

  for (const relation of params.file.relations) {
    if (relation.type !== "wildcard") {
      continue;
    }

    const targetModuleKey = createRustModuleSegmentsKey(relation.moduleSegments);
    const exportedCandidatesByName =
      params.exportedDefinitionCandidatesByModule.get(targetModuleKey);
    if (!exportedCandidatesByName) {
      continue;
    }

    const modulePath = formatRustModulePath(relation.moduleSegments);
    for (const [importedName, candidates] of exportedCandidatesByName.entries()) {
      if (
        candidates.length === 0 ||
        params.localDefinitionNames.has(importedName)
      ) {
        continue;
      }

      targetsByKey.set(
        `${targetModuleKey}\0${importedName}`,
        Object.freeze({
          localName: importedName,
          modulePath,
          importedName,
          targetModuleKey,
          importLine: relation.line,
          importColumn: relation.column,
          importResolutionKind: "wildcard",
          occurrenceResolutionKind: "wildcard",
        }),
      );
    }
  }

  return Object.freeze([...targetsByKey.values()]);
}

function collectRustImportedLocalOccurrences(params: {
  file: RustSemanticFile;
  targets: readonly RustImportedLocalTarget[];
}): readonly RustImportedLocalOccurrence[] {
  if (params.targets.length === 0) {
    return [];
  }

  const occurrences: RustImportedLocalOccurrence[] = [];
  for (let lineIndex = 0; lineIndex < params.file.lines.length; lineIndex += 1) {
    const lineNumber = lineIndex + 1;
    if (params.file.useStatementLines.has(lineNumber)) {
      continue;
    }

    const line = stripRustLineComment(params.file.lines[lineIndex] ?? "");
    if (line.trim().length === 0) {
      continue;
    }

    for (const target of params.targets) {
      const localName = target.localName;
      const pattern = new RegExp(
        `(?<![A-Za-z0-9_])${escapeRegExp(localName)}(?![A-Za-z0-9_])`,
        "g",
      );
      for (const match of line.matchAll(pattern)) {
        const matchIndex = match.index ?? -1;
        if (matchIndex < 0) {
          continue;
        }

        if (
          !shouldKeepRustDirectImportOccurrence({
            line,
            localName,
            matchIndex,
          })
        ) {
          continue;
        }

        const afterMatch = line.slice(matchIndex + localName.length);
        occurrences.push(
          Object.freeze({
            localName,
            modulePath: target.modulePath,
            importedName: target.importedName,
            targetModuleKey: target.targetModuleKey,
            usageKind: resolveQualifiedOccurrenceUsageKind(afterMatch),
            line: lineNumber,
            column: matchIndex + 1,
            resolutionKind: target.occurrenceResolutionKind,
          }),
        );
      }
    }
  }

  return Object.freeze(
    occurrences.sort((left, right) => {
      const lineDifference = left.line - right.line;
      if (lineDifference !== 0) {
        return lineDifference;
      }

      const columnDifference = left.column - right.column;
      if (columnDifference !== 0) {
        return columnDifference;
      }

      return left.localName.localeCompare(right.localName);
    }),
  );
}

function shouldKeepRustDirectImportOccurrence(params: {
  line: string;
  localName: string;
  matchIndex: number;
}): boolean {
  const before = params.line.slice(0, params.matchIndex).trimEnd();
  const after = params.line.slice(params.matchIndex + params.localName.length);
  if (before.endsWith("::") || before.endsWith(".")) {
    return false;
  }

  if (/^\s*::/.test(after) || /^\s*:/.test(after)) {
    return false;
  }

  return !/\b(?:let|fn|struct|enum|trait|type|mod|const|static|impl)\s*$/.test(
    before,
  );
}

function stripRustLineComment(line: string): string {
  const commentIndex = line.indexOf("//");
  return commentIndex >= 0 ? line.slice(0, commentIndex) : line;
}

function parseRustUseAliasClause(
  clause: string,
  currentModuleSegments: readonly string[],
  prefixSegments: readonly string[],
  isPublic: boolean,
  statement: string,
  line: number,
  lines: readonly string[],
): readonly RustUseRelation[] {
  const trimmedClause = clause.trim();
  if (trimmedClause.length === 0) {
    return [];
  }

  const braceIndex = trimmedClause.indexOf("{");
  if (braceIndex >= 0) {
    const closingIndex = findMatchingRustUseBrace(trimmedClause, braceIndex);
    if (closingIndex < 0) {
      return [];
    }

    const beforeBrace = trimmedClause
      .slice(0, braceIndex)
      .trim()
      .replace(/::$/, "");
    const nestedPrefixSegments = beforeBrace.length
      ? [...prefixSegments, ...splitRustUsePathSegments(beforeBrace)]
      : [...prefixSegments];
    const afterBrace = trimmedClause.slice(closingIndex + 1).trim();
    if (afterBrace.length > 0) {
      return [];
    }

    return Object.freeze(
      splitRustUseItems(trimmedClause.slice(braceIndex + 1, closingIndex)).flatMap(
        (item) =>
          parseRustUseAliasClause(
            item,
            currentModuleSegments,
            nestedPrefixSegments,
            isPublic,
            statement,
            line,
            lines,
          ),
      ),
    );
  }

  return parseRustUseAliasLeaf(
    trimmedClause,
    currentModuleSegments,
    prefixSegments,
    isPublic,
    statement,
    line,
    lines,
  );
}

function parseRustUseAliasLeaf(
  clause: string,
  currentModuleSegments: readonly string[],
  prefixSegments: readonly string[],
  isPublic: boolean,
  statement: string,
  line: number,
  lines: readonly string[],
): readonly RustUseRelation[] {
  const aliasMatch = clause.match(/^(.*?)(?:\s+as\s+([A-Za-z_][\w]*))?$/);
  const rawSpecifier = aliasMatch?.[1]?.trim() ?? "";
  if (!rawSpecifier) {
    return [];
  }

  const rawPathSegments = [
    ...prefixSegments,
    ...splitRustUsePathSegments(rawSpecifier),
  ];
  if (rawPathSegments.length === 0) {
    return [];
  }

  const importedName = rawPathSegments[rawPathSegments.length - 1] ?? "";
  if (importedName === "*") {
    return Object.freeze([
      Object.freeze({
        type: "wildcard" as const,
        moduleSegments: Object.freeze(
          resolveRustUseModuleSegments(
            rawPathSegments.slice(0, -1),
            currentModuleSegments,
          ),
        ),
        isPublic,
        statement,
        line,
        column: 1,
      }),
    ]);
  }

  if (importedName === "self") {
    const namespaceTargetSegments = resolveRustUseModuleSegments(
      rawPathSegments.slice(0, -1),
      currentModuleSegments,
    );
    const localName =
      aliasMatch?.[2] ??
      (namespaceTargetSegments[namespaceTargetSegments.length - 1] ?? "");
    if (!isValidRustIdentifier(localName)) {
      return [];
    }

    return Object.freeze([
      Object.freeze({
        type: "named" as const,
        importedName,
        localName,
        moduleSegments: Object.freeze(namespaceTargetSegments),
        isPublic,
        statement,
        line,
        column: resolveRustUseRelationColumn(lines[line - 1] ?? "", localName),
      }),
    ]);
  }

  if (
    !isValidRustIdentifier(importedName) ||
    importedName === "crate" ||
    importedName === "super"
  ) {
    return [];
  }

  const localName = aliasMatch?.[2] ?? importedName;
  if (!isValidRustIdentifier(localName)) {
    return [];
  }

  return Object.freeze([
    Object.freeze({
      type: "named" as const,
      importedName,
      localName,
      moduleSegments: Object.freeze(
        resolveRustUseModuleSegments(
          rawPathSegments.slice(0, -1),
          currentModuleSegments,
        ),
      ),
      isPublic,
      statement,
      line,
      column: resolveRustUseRelationColumn(lines[line - 1] ?? "", localName),
    }),
  ]);
}

function resolveRustUseRelationColumn(line: string, localName: string): number {
  const aliasMatch = new RegExp(`\\bas\\s+${escapeRegExp(localName)}\\b`).exec(line);
  if (aliasMatch?.index !== undefined) {
    return aliasMatch.index + "as ".length + 1;
  }

  const directMatch = new RegExp(`\\b${escapeRegExp(localName)}\\b`).exec(line);
  return directMatch?.index !== undefined ? directMatch.index + 1 : 1;
}

function createRustNamespaceImportModuleKey(
  relation: Extract<RustUseRelation, { type: "named" }>,
): string {
  if (relation.importedName === "self") {
    return createRustModuleSegmentsKey(relation.moduleSegments);
  }

  return createRustModuleSegmentsKey([
    ...relation.moduleSegments,
    relation.importedName,
  ]);
}

function splitRustUseItems(value: string): readonly string[] {
  const items: string[] = [];
  let current = "";
  let depth = 0;

  for (const char of value) {
    if (char === "{") {
      depth += 1;
      current += char;
      continue;
    }

    if (char === "}") {
      depth = Math.max(0, depth - 1);
      current += char;
      continue;
    }

    if (char === "," && depth === 0) {
      const trimmed = current.trim();
      if (trimmed.length > 0) {
        items.push(trimmed);
      }
      current = "";
      continue;
    }

    current += char;
  }

  const trimmed = current.trim();
  if (trimmed.length > 0) {
    items.push(trimmed);
  }

  return Object.freeze(items);
}

function findMatchingRustUseBrace(value: string, startIndex: number): number {
  let depth = 0;

  for (let index = startIndex; index < value.length; index += 1) {
    const char = value[index];
    if (char === "{") {
      depth += 1;
      continue;
    }

    if (char !== "}") {
      continue;
    }

    depth -= 1;
    if (depth === 0) {
      return index;
    }
  }

  return -1;
}

function countRustUseBraceDelta(value: string): number {
  return (
    [...value].filter((char) => char === "{").length -
    [...value].filter((char) => char === "}").length
  );
}

function splitRustUsePathSegments(value: string): readonly string[] {
  return Object.freeze(
    value
      .split("::")
      .map((segment) => segment.trim())
      .filter((segment) => segment.length > 0),
  );
}

function resolveRustUseModuleSegments(
  pathSegments: readonly string[],
  currentModuleSegments: readonly string[],
): readonly string[] {
  if (pathSegments.length === 0) {
    return [];
  }

  if (pathSegments[0] === "crate") {
    return pathSegments.slice(1);
  }

  if (pathSegments[0] === "self") {
    return [...currentModuleSegments, ...pathSegments.slice(1)];
  }

  let baseSegments = [...currentModuleSegments];
  let index = 0;
  while (pathSegments[index] === "super") {
    baseSegments = baseSegments.slice(0, -1);
    index += 1;
  }

  return [...baseSegments, ...pathSegments.slice(index)];
}

function getRustModuleSegmentsForFilePath(
  filePath: string,
): readonly string[] | null {
  const normalizedPath = filePath.replace(/\\/g, "/");
  const srcMarkerIndex = normalizedPath.indexOf("/src/");
  const relativeRustPath =
    srcMarkerIndex >= 0
      ? normalizedPath.slice(srcMarkerIndex + "/src/".length)
      : normalizedPath.startsWith("src/")
        ? normalizedPath.slice("src/".length)
        : null;
  if (!relativeRustPath || !relativeRustPath.endsWith(".rs")) {
    return null;
  }

  if (relativeRustPath === "lib.rs" || relativeRustPath === "main.rs") {
    return Object.freeze([] as string[]);
  }

  if (relativeRustPath.endsWith("/mod.rs")) {
    return Object.freeze(
      relativeRustPath
        .slice(0, -"/mod.rs".length)
        .split("/")
        .filter((segment) => segment.length > 0),
    );
  }

  return Object.freeze(
    relativeRustPath
      .slice(0, -".rs".length)
      .split("/")
      .filter((segment) => segment.length > 0),
  );
}

function isRustUseStatementStart(value: string): boolean {
  return /^(?:pub(?:\([^)]*\))?\s+)?use\b/.test(value);
}

function isValidRustIdentifier(value: string): boolean {
  return /^[A-Za-z_][\w]*$/.test(value);
}

function createRustModuleSegmentsKey(moduleSegments: readonly string[]): string {
  return moduleSegments.join("\0");
}

function formatRustModulePath(moduleSegments: readonly string[]): string {
  return moduleSegments.length === 0 ? "crate" : `crate::${moduleSegments.join("::")}`;
}

function formatRustNamespaceReexportResolutionDetail(
  relation: Extract<RustUseRelation, { type: "named" }>,
): string {
  const sourceModulePath = formatRustModulePath([
    ...relation.moduleSegments,
    relation.importedName,
  ]);
  return `${sourceModulePath} as ${relation.localName}`;
}

function addPythonSemanticDefinitionCandidates(params: {
  candidatesByPath: Map<string, Map<string, PythonSemanticDefinitionCandidate[]>>;
  path: string;
  exportName: string;
  candidates: readonly PythonSemanticDefinitionCandidate[];
}): boolean {
  if (params.candidates.length === 0) {
    return false;
  }

  const candidatesByName =
    params.candidatesByPath.get(params.path) ??
    new Map<string, PythonSemanticDefinitionCandidate[]>();
  const existing = candidatesByName.get(params.exportName) ?? [];
  const merged = new Map<string, PythonSemanticDefinitionCandidate>();
  for (const candidate of existing) {
    merged.set(candidate.definitionKey, candidate);
  }
  for (const candidate of params.candidates) {
    merged.set(candidate.definitionKey, candidate);
  }
  candidatesByName.set(params.exportName, [...merged.values()]);
  params.candidatesByPath.set(params.path, candidatesByName);
  return merged.size !== existing.length;
}

function clonePythonDefinitionCandidateMap(
  source: ReadonlyMap<string, ReadonlyMap<string, readonly PythonSemanticDefinitionCandidate[]>>,
): Map<string, Map<string, PythonSemanticDefinitionCandidate[]>> {
  const cloned = new Map<string, Map<string, PythonSemanticDefinitionCandidate[]>>();
  for (const [path, candidatesByName] of source.entries()) {
    const clonedCandidatesByName = new Map<string, PythonSemanticDefinitionCandidate[]>();
    for (const [name, candidates] of candidatesByName.entries()) {
      clonedCandidatesByName.set(name, [...candidates]);
    }
    cloned.set(path, clonedCandidatesByName);
  }
  return cloned;
}

function filterCompatiblePythonCandidates(
  candidates: readonly PythonSemanticDefinitionCandidate[],
  fileOwnerRoot: string | null,
): readonly PythonSemanticDefinitionCandidate[] {
  return candidates.filter(
    (candidate) =>
      fileOwnerRoot === null ||
      candidate.ownerRoot === null ||
      candidate.ownerRoot === fileOwnerRoot,
  );
}

function collectPythonImportedLocalTargets(params: {
  file: PythonSemanticFile;
  exportedDefinitionCandidatesByPath: ReadonlyMap<
    string,
    ReadonlyMap<string, readonly PythonSemanticDefinitionCandidate[]>
  >;
  packageModuleNamesBySourcePath: ReadonlyMap<string, ReadonlySet<string>>;
}): readonly PythonImportedLocalTarget[] {
  const targets: PythonImportedLocalTarget[] = [];

  for (const relation of params.file.aliasRelations) {
    if (relation.type !== "named") {
      continue;
    }

    if (
      params.packageModuleNamesBySourcePath
        .get(relation.sourcePath)
        ?.has(relation.importedName) ?? false
    ) {
      continue;
    }

    const sourceCandidates =
      params.exportedDefinitionCandidatesByPath
        .get(relation.sourcePath)
        ?.get(relation.importedName) ?? [];
    if (sourceCandidates.length === 0) {
      continue;
    }

    targets.push(
      Object.freeze({
        localName: relation.localName,
        sourcePath: relation.sourcePath,
        modulePath: relation.modulePath,
        importedName: relation.importedName,
        importLine: relation.line,
        importColumn: relation.column,
      }),
    );
  }

  return Object.freeze(targets);
}

function collectPythonImportedLocalOccurrences(params: {
  file: PythonSemanticFile;
  targets: readonly PythonImportedLocalTarget[];
}): readonly PythonImportedLocalOccurrence[] {
  const occurrences: PythonImportedLocalOccurrence[] = [];
  const seen = new Set<string>();

  for (const target of params.targets) {
    for (let lineIndex = 0; lineIndex < params.file.sanitizedLines.length; lineIndex += 1) {
      const lineNumber = lineIndex + 1;
      if (params.file.importStatementLines.has(lineNumber)) {
        continue;
      }

      const lineOccurrences = inferPrecisePythonTextOccurrences(
        params.file.sanitizedLines[lineIndex] ?? "",
        new Set([target.localName]),
      );
      for (const occurrence of lineOccurrences) {
        const key = [
          target.localName,
          lineNumber,
          occurrence.column,
          occurrence.usageKind,
        ].join("\0");
        if (seen.has(key)) {
          continue;
        }

        seen.add(key);
        occurrences.push(
          Object.freeze({
            usageKind:
              occurrence.usageKind as PythonImportedLocalOccurrence["usageKind"],
            line: lineNumber,
            column: occurrence.column,
            localName: target.localName,
            sourcePath: target.sourcePath,
            modulePath: target.modulePath,
            importedName: target.importedName,
          }),
        );
      }
    }
  }

  return Object.freeze(occurrences.sort(comparePythonOccurrences));
}

function collectPythonWildcardImportedTargets(params: {
  file: PythonSemanticFile;
  exportedDefinitionCandidatesByPath: ReadonlyMap<
    string,
    ReadonlyMap<string, readonly PythonSemanticDefinitionCandidate[]>
  >;
}): readonly PythonWildcardImportedTarget[] {
  const targets: PythonWildcardImportedTarget[] = [];

  for (const relation of params.file.aliasRelations) {
    if (relation.type !== "wildcard") {
      continue;
    }

    const sourceCandidatesByName =
      params.exportedDefinitionCandidatesByPath.get(relation.sourcePath);
    if (!sourceCandidatesByName || sourceCandidatesByName.size === 0) {
      continue;
    }

    for (const exportName of sourceCandidatesByName.keys()) {
      targets.push(
        Object.freeze({
          exportName,
          sourcePath: relation.sourcePath,
          modulePath: relation.modulePath,
          importLine: relation.line,
          importColumn: relation.column,
        }),
      );
    }
  }

  return Object.freeze(targets);
}

function collectPythonWildcardImportedOccurrences(params: {
  file: PythonSemanticFile;
  targets: readonly PythonWildcardImportedTarget[];
}): readonly (PythonWildcardImportedTarget & {
  usageKind: Extract<RepositorySymbolReferenceUsageKind, "call" | "read" | "write">;
  line: number;
  column: number;
  localName: string;
})[] {
  const occurrences: (PythonWildcardImportedTarget & {
    usageKind: Extract<RepositorySymbolReferenceUsageKind, "call" | "read" | "write">;
    line: number;
    column: number;
    localName: string;
  })[] = [];
  const seen = new Set<string>();

  for (const target of params.targets) {
    for (let lineIndex = 0; lineIndex < params.file.sanitizedLines.length; lineIndex += 1) {
      const lineNumber = lineIndex + 1;
      if (params.file.importStatementLines.has(lineNumber)) {
        continue;
      }

      const lineOccurrences = inferPrecisePythonTextOccurrences(
        params.file.sanitizedLines[lineIndex] ?? "",
        new Set([target.exportName]),
      );
      for (const occurrence of lineOccurrences) {
        const key = [
          target.exportName,
          lineNumber,
          occurrence.column,
          occurrence.usageKind,
        ].join("\0");
        if (seen.has(key)) {
          continue;
        }

        seen.add(key);
        occurrences.push(
          Object.freeze({
            ...target,
            localName: target.exportName,
            usageKind:
              occurrence.usageKind as Extract<
                RepositorySymbolReferenceUsageKind,
                "call" | "read" | "write"
              >,
            line: lineNumber,
            column: occurrence.column,
          }),
        );
      }
    }
  }

  return Object.freeze(occurrences.sort(comparePythonOccurrences));
}

function collectPythonQualifiedOccurrences(params: {
  file: PythonSemanticFile;
  exportedDefinitionCandidatesByPath: ReadonlyMap<
    string,
    ReadonlyMap<string, readonly PythonSemanticDefinitionCandidate[]>
  >;
}): readonly PythonQualifiedOccurrence[] {
  const occurrences: PythonQualifiedOccurrence[] = [];
  const seen = new Set<string>();

  for (const relation of params.file.moduleRelations) {
    const sourceCandidatesByName =
      params.exportedDefinitionCandidatesByPath.get(relation.sourcePath);
    if (!sourceCandidatesByName || sourceCandidatesByName.size === 0) {
      continue;
    }

    for (let lineIndex = 0; lineIndex < params.file.sanitizedLines.length; lineIndex += 1) {
      const lineNumber = lineIndex + 1;
      if (params.file.importStatementLines.has(lineNumber)) {
        continue;
      }

      const line = params.file.sanitizedLines[lineIndex] ?? "";
      for (const exportName of sourceCandidatesByName.keys()) {
        const qualifiedName = `${relation.memberReferencePrefix}.${exportName}`;
        const pattern = new RegExp(`(?<![A-Za-z0-9_\\.])${escapeRegExp(qualifiedName)}(?![A-Za-z0-9_])`, "g");
        for (const match of line.matchAll(pattern)) {
          const matchIndex = match.index ?? -1;
          if (matchIndex < 0) {
            continue;
          }

          const key = [
            relation.sourcePath,
            exportName,
            lineNumber,
            matchIndex + 1,
          ].join("\0");
          if (seen.has(key)) {
            continue;
          }

          seen.add(key);
          occurrences.push(
            Object.freeze({
              qualifierName: relation.memberReferencePrefix,
              memberName: exportName,
              exportName,
              sourcePath: relation.sourcePath,
              usageKind: inferPrecisePythonQualifiedOccurrenceKind({
                line,
                qualifiedName,
                matchIndex,
              }),
              line: lineNumber,
              column: matchIndex + 1,
            }),
          );
        }
      }
    }
  }

  return Object.freeze(occurrences.sort(comparePythonOccurrences));
}

function inferPrecisePythonQualifiedOccurrenceKind(params: {
  line: string;
  qualifiedName: string;
  matchIndex: number;
}): Extract<RepositorySymbolReferenceUsageKind, "call" | "read" | "write"> {
  const after = params.line.slice(params.matchIndex);
  const escapedQualifiedName = escapeRegExp(params.qualifiedName);
  if (new RegExp(`^${escapedQualifiedName}\\s*\\(`).test(after)) {
    return "call";
  }

  if (matchesAssignmentWriteOccurrence(after, escapedQualifiedName)) {
    return "write";
  }

  return "read";
}

function comparePythonOccurrences(
  left: {
    line: number;
    column: number;
    memberName?: string;
    localName?: string;
  },
  right: {
    line: number;
    column: number;
    memberName?: string;
    localName?: string;
  },
): number {
  const lineDifference = left.line - right.line;
  if (lineDifference !== 0) {
    return lineDifference;
  }

  const columnDifference = left.column - right.column;
  if (columnDifference !== 0) {
    return columnDifference;
  }

  return (left.memberName ?? left.localName ?? "").localeCompare(
    right.memberName ?? right.localName ?? "",
  );
}

function renderPythonSourcePathLabel(sourcePath: string): string {
  const normalizedPath = sourcePath.replace(/\\/g, "/");
  return normalizedPath.split("/").pop() ?? normalizedPath;
}

function resolvePythonNamedImportResolution(params: {
  localName: string;
  importedName: string;
  sourcePath: string;
}): {
  kind: RepositorySymbolReferenceEdgeEntry["resolutionKind"];
  detail: string;
} {
  if (params.localName !== params.importedName) {
    return {
      kind: "alias-local",
      detail: params.localName,
    };
  }

  return {
    kind: "import-path",
    detail: `${params.localName}:${params.sourcePath}`,
  };
}

function shouldSkipTopLevelPythonPackageNamespaceRelation(
  relation: PythonImportModuleRelation,
): boolean {
  return (
    relation.sourcePath.endsWith("/__init__.py") &&
    !relation.modulePath.includes(".")
  );
}

function matchesAssignmentWriteOccurrence(
  after: string,
  escapedName: string,
): boolean {
  return new RegExp(`^${escapedName}\\s*=(?!=)`).test(after);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function createDefinitionLookupKey(definition: {
  path: string;
  line: number;
  kind: RepositorySymbolDefinitionEntry["kind"];
  name: string;
}): string {
  return [definition.path, definition.line, definition.kind, definition.name].join(
    "\0",
  );
}

function createReferenceEdgeLookupKey(
  edge: RepositorySymbolReferenceEdgeEntry,
): string {
  return [
    edge.definitionPath,
    edge.definitionLine,
    edge.definitionKind,
    edge.definitionName,
    edge.referencePath,
    edge.referenceLine,
    edge.referenceColumn,
    edge.usageKind,
  ].join("\0");
}

function stripLeadingBom(value: string): string {
  return value.charCodeAt(0) === 0xfeff ? value.slice(1) : value;
}

async function scanGoAliasSemanticIr(params: {
  files: readonly FileEntry[];
  projects: readonly RepositoryProjectSignal[];
  definitions: readonly RepositorySymbolDefinitionEntry[];
}): Promise<{
  documents: readonly RepositorySemanticDocumentEntry[];
  referenceEdges: readonly RepositorySymbolReferenceEdgeEntry[];
}> {
  const goDefinitions = params.definitions.filter(
    (definition) => definition.family === "go" && definition.root !== null,
  );
  const goFiles = params.files.filter((file) => file.extension === ".go");
  if (goDefinitions.length === 0 || goFiles.length === 0) {
    return {
      documents: [],
      referenceEdges: [],
    };
  }

  const projectRoots = getRepositoryProjectRootsBySpecificity(params.projects);
  const samePackageCandidatesByKey = new Map<
    string,
    Map<string, GoSemanticDefinitionCandidate[]>
  >();
  const candidatesByImportPath = new Map<
    string,
    Map<string, GoSemanticDefinitionCandidate[]>
  >();
  const definitionsByPath = new Map<string, RepositorySymbolDefinitionEntry[]>();
  for (const definition of goDefinitions) {
    for (const importPath of buildGoSemanticImportPaths(definition)) {
      addGoDefinitionCandidates({
        candidatesByImportPath,
        importPath,
        exportName: definition.name,
        candidates: [
          {
            definitionKey: createDefinitionLookupKey(definition),
            definitionPath: definition.path,
            definitionLine: definition.line,
            definitionName: definition.name,
            definitionKind: definition.kind,
            ownerRoot: definition.root,
          } satisfies GoSemanticDefinitionCandidate,
        ],
      });
    }

    const pathDefinitions = definitionsByPath.get(definition.path) ?? [];
    pathDefinitions.push(definition);
    definitionsByPath.set(definition.path, pathDefinitions);
  }

  const semanticFiles = (
    await Promise.all(
      goFiles.map(async (file) => {
        const content = stripLeadingBom(await readFile(file.absolutePath, "utf8"));
        const lines = Object.freeze(content.split(/\r?\n/));
        const sanitizerState = createReferenceSanitizerState();
        const sanitizedLines = Object.freeze(
          lines.map((line) => sanitizeReferenceLine(line, "go", sanitizerState)),
        );
        const statementRecords = collectGoImportStatementRecords(lines);
        const relations = Object.freeze(
          statementRecords.flatMap((record) =>
            parseGoImportAliasRelation(record, lines),
          ),
        );
        const packageName = collectGoPackageName(sanitizedLines);
        if (relations.length === 0 && packageName === null) {
          return null;
        }

        return Object.freeze<GoSemanticFile>({
          path: file.path,
          root: resolveRepositoryOwnerRootFromRoots(file.path, projectRoots, {
            fallbackToSyntheticRoot: true,
          }),
          lines,
          sanitizedLines,
          packageName,
          relations,
        });
      }),
    )
  ).filter((file): file is GoSemanticFile => file !== null);

  if (semanticFiles.length === 0) {
    return {
      documents: [],
      referenceEdges: [],
    };
  }

  const packageNameByPath = new Map<string, string>();
  for (const file of semanticFiles) {
    if (file.packageName) {
      packageNameByPath.set(file.path, file.packageName);
    }
  }
  for (const definition of goDefinitions) {
    const packageName = packageNameByPath.get(definition.path);
    if (
      !definition.root ||
      !packageName ||
      (definition.kind !== "function" &&
        definition.kind !== "variable" &&
        definition.kind !== "const")
    ) {
      continue;
    }

    const samePackageKey = createGoSamePackageSemanticKey({
      root: definition.root,
      packageName,
    });
    const samePackageCandidates =
      samePackageCandidatesByKey.get(samePackageKey) ??
      new Map<string, GoSemanticDefinitionCandidate[]>();
    const existing = samePackageCandidates.get(definition.name) ?? [];
    samePackageCandidates.set(definition.name, [
      ...existing,
      {
        definitionKey: createDefinitionLookupKey(definition),
        definitionPath: definition.path,
        definitionLine: definition.line,
        definitionName: definition.name,
        definitionKind: definition.kind,
        ownerRoot: definition.root,
      },
    ]);
    samePackageCandidatesByKey.set(samePackageKey, samePackageCandidates);
  }

  const documents: RepositorySemanticDocumentEntry[] = [];
  const edgesByKey = new Map<string, RepositorySymbolReferenceEdgeEntry>();

  for (const file of semanticFiles) {
    const definitions =
      definitionsByPath.get(file.path)?.map((definition) =>
        Object.freeze<RepositorySemanticDocumentDefinitionEntry>({
          name: definition.name,
          kind: definition.kind,
          line: definition.line,
          signature: definition.signature,
        }),
      ) ?? [];
    const bindings: RepositorySemanticDocumentBindingEntry[] = [];
    let hasSemanticEdges = false;

    for (const relation of file.relations) {
      bindings.push(
        Object.freeze({
          kind: "namespace-import",
          localName: relation.localName,
          importedName: null,
          modulePath: relation.importPath,
          line: relation.line,
          column: relation.column,
          isPublic: false,
        }),
      );

      if (relation.kind === "dot") {
        continue;
      }

      const importedCandidates = flattenGoCandidatesForImportPath(
        candidatesByImportPath.get(relation.importPath),
      );
      for (const candidate of filterCompatibleGoCandidates(
        importedCandidates,
        file.root,
      )) {
        const edge = Object.freeze<RepositorySymbolReferenceEdgeEntry>({
          definitionName: candidate.definitionName,
          definitionKind: candidate.definitionKind,
          definitionPath: candidate.definitionPath,
          definitionLine: candidate.definitionLine,
          referencePath: file.path,
          referenceLine: relation.line,
          referenceColumn: relation.column,
          usageKind: "import",
          family: "go",
          root: file.root,
          source: "semantic",
          resolutionKind: "import-path",
          resolutionDetail: `${relation.localName}:${relation.importPath}`,
        });
        edgesByKey.set(createReferenceEdgeLookupKey(edge), edge);
        hasSemanticEdges = true;
      }
    }

    const qualifiedOccurrences = collectGoQualifiedOccurrences({
      file,
      candidatesByImportPath,
    });
    for (const occurrence of qualifiedOccurrences) {
      const candidates =
        candidatesByImportPath.get(occurrence.importPath)?.get(occurrence.memberName) ?? [];
      for (const candidate of filterCompatibleGoCandidates(candidates, file.root)) {
        const edge = Object.freeze<RepositorySymbolReferenceEdgeEntry>({
          definitionName: candidate.definitionName,
          definitionKind: candidate.definitionKind,
          definitionPath: candidate.definitionPath,
          definitionLine: candidate.definitionLine,
          referencePath: file.path,
          referenceLine: occurrence.line,
          referenceColumn: occurrence.column,
          usageKind: occurrence.usageKind,
          family: "go",
          root: file.root,
          source: "semantic",
          resolutionKind: "qualified",
          resolutionDetail: occurrence.qualifierName,
        });
        edgesByKey.set(createReferenceEdgeLookupKey(edge), edge);
        hasSemanticEdges = true;
      }
    }

    const dotImportOccurrences = collectGoDotImportOccurrences({
      file,
      candidatesByImportPath,
    });
    const dotImportTargets = groupGoDotImportTargets(dotImportOccurrences);
    for (const target of dotImportTargets) {
      const candidates =
        candidatesByImportPath.get(target.importPath)?.get(target.memberName) ?? [];
      for (const candidate of filterCompatibleGoCandidates(candidates, file.root)) {
        const importEdge = Object.freeze<RepositorySymbolReferenceEdgeEntry>({
          definitionName: candidate.definitionName,
          definitionKind: candidate.definitionKind,
          definitionPath: candidate.definitionPath,
          definitionLine: candidate.definitionLine,
          referencePath: file.path,
          referenceLine: target.importLine,
          referenceColumn: target.importColumn,
          usageKind: "import",
          family: "go",
          root: file.root,
          source: "semantic",
          resolutionKind: "wildcard",
          resolutionDetail: `.:${target.importPath}`,
        });
        edgesByKey.set(createReferenceEdgeLookupKey(importEdge), importEdge);
        hasSemanticEdges = true;

        for (const occurrence of target.occurrences) {
          const edge = Object.freeze<RepositorySymbolReferenceEdgeEntry>({
            definitionName: candidate.definitionName,
            definitionKind: candidate.definitionKind,
            definitionPath: candidate.definitionPath,
            definitionLine: candidate.definitionLine,
            referencePath: file.path,
            referenceLine: occurrence.line,
            referenceColumn: occurrence.column,
            usageKind: occurrence.usageKind,
            family: "go",
            root: file.root,
            source: "semantic",
            resolutionKind: "wildcard",
            resolutionDetail: `.:${target.importPath}`,
          });
          edgesByKey.set(createReferenceEdgeLookupKey(edge), edge);
          hasSemanticEdges = true;
        }
      }
    }

    const samePackageOccurrences = collectGoSamePackageOccurrences({
      file,
      candidatesByName:
        file.root && file.packageName
          ? (samePackageCandidatesByKey.get(
              createGoSamePackageSemanticKey({
                root: file.root,
                packageName: file.packageName,
              }),
            ) ?? null)
          : null,
    });
    if (
      samePackageOccurrences.length > 0 &&
      file.root !== null &&
      file.packageName !== null
    ) {
      const samePackageCandidates =
        samePackageCandidatesByKey.get(
          createGoSamePackageSemanticKey({
            root: file.root,
            packageName: file.packageName,
          }),
        ) ?? null;
      if (samePackageCandidates) {
        for (const occurrence of samePackageOccurrences) {
          const candidates = samePackageCandidates.get(occurrence.memberName) ?? [];
          for (const candidate of filterCompatibleGoCandidates(candidates, file.root)) {
            const edge = Object.freeze<RepositorySymbolReferenceEdgeEntry>({
              definitionName: candidate.definitionName,
              definitionKind: candidate.definitionKind,
              definitionPath: candidate.definitionPath,
              definitionLine: candidate.definitionLine,
              referencePath: file.path,
              referenceLine: occurrence.line,
              referenceColumn: occurrence.column,
              usageKind: occurrence.usageKind,
              family: "go",
              root: file.root,
              source: "semantic",
              resolutionKind: "same-package",
              resolutionDetail: occurrence.packageName,
            });
            edgesByKey.set(createReferenceEdgeLookupKey(edge), edge);
            hasSemanticEdges = true;
          }
        }
      }
    }

    if (bindings.length > 0 || hasSemanticEdges) {
      documents.push(
        Object.freeze({
          family: "go",
          root: file.root ?? ".",
          path: file.path,
          parser: "go-import-alias-v1",
          definitions: Object.freeze(definitions),
          bindings: Object.freeze(bindings),
          reexports: Object.freeze([] as RepositorySemanticDocumentReexportEntry[]),
          occurrences: Object.freeze(
            [...qualifiedOccurrences, ...dotImportOccurrences, ...samePackageOccurrences].map(
              (occurrence) =>
                Object.freeze<RepositorySemanticDocumentOccurrenceEntry>({
                  qualifierName: occurrence.qualifierName,
                  memberName: occurrence.memberName,
                  usageKind: occurrence.usageKind,
                  line: occurrence.line,
                  column: occurrence.column,
                }),
            ),
          ),
        }),
      );
    }
  }

  return {
    documents: Object.freeze(documents.sort(compareSemanticDocuments)),
    referenceEdges: Object.freeze(
      [...edgesByKey.values()].sort(compareSemanticEdges),
    ),
  };
}

async function scanJavaSemanticIr(params: {
  files: readonly FileEntry[];
  projects: readonly RepositoryProjectSignal[];
  definitions: readonly RepositorySymbolDefinitionEntry[];
}): Promise<{
  documents: readonly RepositorySemanticDocumentEntry[];
  referenceEdges: readonly RepositorySymbolReferenceEdgeEntry[];
}> {
  const javaDefinitions = params.definitions.filter(
    (definition) => definition.family === "java",
  );
  const javaFiles = params.files.filter((file) => file.extension === ".java");
  if (javaDefinitions.length === 0 || javaFiles.length === 0) {
    return {
      documents: [],
      referenceEdges: [],
    };
  }

  const projectRoots = getRepositoryProjectRootsBySpecificity(params.projects);
  const semanticFiles = await Promise.all(
    javaFiles.map(async (file) => {
      const content = stripLeadingBom(await readFile(file.absolutePath, "utf8"));
      const sanitizerState = createReferenceSanitizerState();
      const sanitizedLines = Object.freeze(
        content
          .split(/\r?\n/)
          .map((line) =>
            sanitizeReferenceLine(line, "java", sanitizerState),
          ),
      );
      const packageName = collectJavaPackageName(sanitizedLines);
      const importRelations = Object.freeze(
        collectJavaImportWildcardRelations(sanitizedLines).filter(
          isSupportedJavaSemanticImportRelation,
        ),
      );
      return Object.freeze<JavaSemanticFile>({
        path: file.path,
        root: resolveJavaOwnerRoot(file.path, projectRoots),
        packageName,
        sanitizedLines,
        importRelations,
      });
    }),
  );

  const packageNameByPath = new Map<string, string>();
  const semanticFilesByPath = new Map<string, JavaSemanticFile>();
  for (const file of semanticFiles) {
    semanticFilesByPath.set(file.path, file);
    const packageName = collectJavaPackageName(file.sanitizedLines);
    if (packageName) {
      packageNameByPath.set(file.path, packageName);
    }
  }

  const definitionsByPath = new Map<string, RepositorySymbolDefinitionEntry[]>();
  const typeCandidatesByPackage = new Map<
    string,
    Map<string, JavaSemanticDefinitionCandidate[]>
  >();
  const typeCandidatesByQualifiedType = new Map<
    string,
    JavaSemanticDefinitionCandidate[]
  >();
  const memberCandidatesByQualifiedType = new Map<
    string,
    Map<string, JavaSemanticDefinitionCandidate[]>
  >();
  const memberCandidatesByPackageOwnerType = new Map<
    string,
    Map<string, Map<string, JavaSemanticDefinitionCandidate[]>>
  >();
  for (const definition of javaDefinitions) {
    const pathDefinitions = definitionsByPath.get(definition.path) ?? [];
    pathDefinitions.push(definition);
    definitionsByPath.set(definition.path, pathDefinitions);

    const packageName = packageNameByPath.get(definition.path);
    if (!packageName) {
      continue;
    }

    const sourceTypeName = resolveJavaSourceTypeName(definition.path);
    if (!sourceTypeName) {
      continue;
    }

    const candidate = Object.freeze<JavaSemanticDefinitionCandidate>({
      definitionKey: createDefinitionLookupKey(definition),
      definitionPath: definition.path,
      definitionLine: definition.line,
      definitionName: definition.name,
      definitionKind: definition.kind,
      ownerRoot: resolveJavaOwnerRoot(definition.path, projectRoots),
    });
    const qualifiedTypeKey = createJavaSemanticQualifiedTypeKey(
      packageName,
      sourceTypeName,
    );

    if (
      isJavaSemanticTypeCandidate(definition.kind) &&
      definition.name === sourceTypeName
    ) {
      const existing = typeCandidatesByQualifiedType.get(qualifiedTypeKey) ?? [];
      typeCandidatesByQualifiedType.set(qualifiedTypeKey, [...existing, candidate]);

      const packageCandidatesByName =
        typeCandidatesByPackage.get(packageName) ??
        new Map<string, JavaSemanticDefinitionCandidate[]>();
      const packageExisting = packageCandidatesByName.get(definition.name) ?? [];
      packageCandidatesByName.set(definition.name, [...packageExisting, candidate]);
      typeCandidatesByPackage.set(packageName, packageCandidatesByName);
    }

    if (!isJavaSemanticStaticMemberCandidate(definition.kind)) {
      continue;
    }

    const candidatesByName =
      memberCandidatesByQualifiedType.get(qualifiedTypeKey) ??
      new Map<string, JavaSemanticDefinitionCandidate[]>();
    const existing = candidatesByName.get(definition.name) ?? [];
    candidatesByName.set(definition.name, [...existing, candidate]);
    memberCandidatesByQualifiedType.set(qualifiedTypeKey, candidatesByName);

    const packageOwnerTypeCandidates =
      memberCandidatesByPackageOwnerType.get(packageName) ??
      new Map<string, Map<string, JavaSemanticDefinitionCandidate[]>>();
    const ownerTypeCandidates =
      packageOwnerTypeCandidates.get(sourceTypeName) ??
      new Map<string, JavaSemanticDefinitionCandidate[]>();
    const samePackageExisting = ownerTypeCandidates.get(definition.name) ?? [];
    ownerTypeCandidates.set(definition.name, [...samePackageExisting, candidate]);
    packageOwnerTypeCandidates.set(sourceTypeName, ownerTypeCandidates);
    memberCandidatesByPackageOwnerType.set(
      packageName,
      packageOwnerTypeCandidates,
    );
  }

  const documents: RepositorySemanticDocumentEntry[] = [];
  const edgesByKey = new Map<string, RepositorySymbolReferenceEdgeEntry>();

  for (const file of semanticFiles) {
    const samePackageTypeCandidatesByName = file.packageName
      ? (typeCandidatesByPackage.get(file.packageName) ?? null)
      : null;
    const samePackageMemberCandidatesByOwnerType = file.packageName
      ? (memberCandidatesByPackageOwnerType.get(file.packageName) ?? null)
      : null;
    if (
      file.importRelations.length === 0 &&
      samePackageTypeCandidatesByName === null &&
      samePackageMemberCandidatesByOwnerType === null
    ) {
      continue;
    }

    const definitions =
      definitionsByPath.get(file.path)?.map((definition) =>
        Object.freeze<RepositorySemanticDocumentDefinitionEntry>({
          name: definition.name,
          kind: definition.kind,
          line: definition.line,
          signature: definition.signature,
        }),
      ) ?? [];
    const bindings: RepositorySemanticDocumentBindingEntry[] = [];
    let hasSemanticEdges = false;

    for (const relation of file.importRelations) {
      if (
        !relation.isStatic &&
        relation.importedName === null &&
        relation.ownerTypeName === null
      ) {
        const candidatesByName = typeCandidatesByPackage.get(relation.packageName) ?? null;
        if (!candidatesByName) {
          continue;
        }

        for (const [typeName, wildcardCandidates] of candidatesByName.entries()) {
          const compatibleCandidates = filterCompatibleJavaCandidates(
            wildcardCandidates,
            file.root,
          );
          if (compatibleCandidates.length === 0) {
            continue;
          }

          bindings.push(
            Object.freeze({
              kind: "named-import",
              localName: typeName,
              importedName: typeName,
              modulePath: relation.packageName,
              line: relation.line,
              column: relation.column,
              isPublic: false,
            }),
          );

          const occurrences = collectJavaImportedTypeOccurrences({
            file,
            importedName: typeName,
            skipLine: relation.line,
            includeReadUsage: true,
          });
          for (const candidate of compatibleCandidates) {
            const importEdge = Object.freeze<RepositorySymbolReferenceEdgeEntry>({
              definitionName: candidate.definitionName,
              definitionKind: candidate.definitionKind,
              definitionPath: candidate.definitionPath,
              definitionLine: candidate.definitionLine,
              referencePath: file.path,
              referenceLine: relation.line,
              referenceColumn: relation.column,
              usageKind: "import",
              family: "java",
              root: file.root,
              source: "semantic",
              resolutionKind: "wildcard",
              resolutionDetail: `${relation.packageName}.*`,
            });
            edgesByKey.set(createReferenceEdgeLookupKey(importEdge), importEdge);
            hasSemanticEdges = true;

            for (const occurrence of occurrences) {
              const edge = Object.freeze<RepositorySymbolReferenceEdgeEntry>({
                definitionName: candidate.definitionName,
                definitionKind: candidate.definitionKind,
                definitionPath: candidate.definitionPath,
                definitionLine: candidate.definitionLine,
                referencePath: file.path,
                referenceLine: occurrence.line,
                referenceColumn: occurrence.column,
                usageKind: occurrence.usageKind,
                family: "java",
                root: file.root,
                source: "semantic",
                resolutionKind: "wildcard",
                resolutionDetail: `${relation.packageName}.*`,
              });
              edgesByKey.set(createReferenceEdgeLookupKey(edge), edge);
              hasSemanticEdges = true;
            }
          }
        }
        continue;
      }

      if (
        !relation.isStatic &&
        relation.importedName &&
        relation.ownerTypeName === null
      ) {
        bindings.push(
          Object.freeze({
            kind: "named-import",
            localName: relation.importedName,
            importedName: relation.importedName,
            modulePath: relation.packageName,
            line: relation.line,
            column: relation.column,
            isPublic: false,
          }),
        );

        const qualifiedType = `${relation.packageName}.${relation.importedName}`;
        const candidates =
          typeCandidatesByQualifiedType.get(
            createJavaSemanticQualifiedTypeKey(
              relation.packageName,
              relation.importedName,
            ),
          ) ?? [];
        const occurrences = collectJavaImportedTypeOccurrences({
          file,
          importedName: relation.importedName,
          skipLine: relation.line,
        });
        for (const candidate of filterCompatibleJavaCandidates(candidates, file.root)) {
          const importEdge = Object.freeze<RepositorySymbolReferenceEdgeEntry>({
            definitionName: candidate.definitionName,
            definitionKind: candidate.definitionKind,
            definitionPath: candidate.definitionPath,
            definitionLine: candidate.definitionLine,
            referencePath: file.path,
            referenceLine: relation.line,
            referenceColumn: relation.column,
            usageKind: "import",
            family: "java",
            root: file.root,
            source: "semantic",
            resolutionKind: "import-path",
            resolutionDetail: qualifiedType,
          });
          edgesByKey.set(createReferenceEdgeLookupKey(importEdge), importEdge);
          hasSemanticEdges = true;

          for (const occurrence of occurrences) {
            const edge = Object.freeze<RepositorySymbolReferenceEdgeEntry>({
              definitionName: candidate.definitionName,
              definitionKind: candidate.definitionKind,
              definitionPath: candidate.definitionPath,
              definitionLine: candidate.definitionLine,
              referencePath: file.path,
              referenceLine: occurrence.line,
              referenceColumn: occurrence.column,
              usageKind: occurrence.usageKind,
              family: "java",
              root: file.root,
              source: "semantic",
              resolutionKind: "import-path",
              resolutionDetail: qualifiedType,
            });
            edgesByKey.set(createReferenceEdgeLookupKey(edge), edge);
            hasSemanticEdges = true;
          }
        }
        continue;
      }

      if (
        relation.isStatic &&
        relation.importedName === null &&
        relation.ownerTypeName !== null
      ) {
        const qualifiedTypeKey = createJavaSemanticQualifiedTypeKey(
          relation.packageName,
          relation.ownerTypeName,
        );
        const wildcardModulePath = `${relation.packageName}.${relation.ownerTypeName}`;
        const wildcardResolutionDetail = `${wildcardModulePath}.*`;
        const candidatesByName =
          memberCandidatesByQualifiedType.get(qualifiedTypeKey) ?? null;
        if (!candidatesByName) {
          continue;
        }

        for (const [memberName, wildcardCandidates] of candidatesByName.entries()) {
          const compatibleCandidates = filterCompatibleJavaCandidates(
            wildcardCandidates,
            file.root,
          );
          if (compatibleCandidates.length === 0) {
            continue;
          }

          bindings.push(
            Object.freeze({
              kind: "named-import",
              localName: memberName,
              importedName: memberName,
              modulePath: wildcardModulePath,
              line: relation.line,
              column: relation.column,
              isPublic: false,
            }),
          );

          const occurrences = collectJavaImportedMemberOccurrences({
            file,
            localName: memberName,
            skipLine: relation.line,
          });
          for (const candidate of compatibleCandidates) {
            const importEdge = Object.freeze<RepositorySymbolReferenceEdgeEntry>({
              definitionName: candidate.definitionName,
              definitionKind: candidate.definitionKind,
              definitionPath: candidate.definitionPath,
              definitionLine: candidate.definitionLine,
              referencePath: file.path,
              referenceLine: relation.line,
              referenceColumn: relation.column,
              usageKind: "import",
              family: "java",
              root: file.root,
              source: "semantic",
              resolutionKind: "wildcard",
              resolutionDetail: wildcardResolutionDetail,
            });
            edgesByKey.set(createReferenceEdgeLookupKey(importEdge), importEdge);
            hasSemanticEdges = true;

            for (const occurrence of occurrences) {
              const edge = Object.freeze<RepositorySymbolReferenceEdgeEntry>({
                definitionName: candidate.definitionName,
                definitionKind: candidate.definitionKind,
                definitionPath: candidate.definitionPath,
                definitionLine: candidate.definitionLine,
                referencePath: file.path,
                referenceLine: occurrence.line,
                referenceColumn: occurrence.column,
                usageKind: occurrence.usageKind,
                family: "java",
                root: file.root,
                source: "semantic",
                resolutionKind: "wildcard",
                resolutionDetail: wildcardResolutionDetail,
              });
              edgesByKey.set(createReferenceEdgeLookupKey(edge), edge);
              hasSemanticEdges = true;
            }
          }
        }
        continue;
      }

      if (
        !relation.isStatic ||
        !relation.importedName ||
        relation.ownerTypeName === null
      ) {
        continue;
      }

      const qualifiedTypeKey = createJavaSemanticQualifiedTypeKey(
        relation.packageName,
        relation.ownerTypeName,
      );
      const qualifiedMemberPath = `${relation.packageName}.${relation.ownerTypeName}.${relation.importedName}`;
      bindings.push(
        Object.freeze({
          kind: "named-import",
          localName: relation.importedName,
          importedName: relation.importedName,
          modulePath: `${relation.packageName}.${relation.ownerTypeName}`,
          line: relation.line,
          column: relation.column,
          isPublic: false,
        }),
      );

      const candidates =
        memberCandidatesByQualifiedType
          .get(qualifiedTypeKey)
          ?.get(relation.importedName) ?? [];
      const occurrences = collectJavaImportedMemberOccurrences({
        file,
        localName: relation.importedName,
        skipLine: relation.line,
      });
      for (const candidate of filterCompatibleJavaCandidates(candidates, file.root)) {
        const importEdge = Object.freeze<RepositorySymbolReferenceEdgeEntry>({
          definitionName: candidate.definitionName,
          definitionKind: candidate.definitionKind,
          definitionPath: candidate.definitionPath,
          definitionLine: candidate.definitionLine,
          referencePath: file.path,
          referenceLine: relation.line,
          referenceColumn: relation.column,
          usageKind: "import",
          family: "java",
          root: file.root,
          source: "semantic",
          resolutionKind: "import-path",
          resolutionDetail: qualifiedMemberPath,
        });
        edgesByKey.set(createReferenceEdgeLookupKey(importEdge), importEdge);
        hasSemanticEdges = true;

        for (const occurrence of occurrences) {
          const edge = Object.freeze<RepositorySymbolReferenceEdgeEntry>({
            definitionName: candidate.definitionName,
            definitionKind: candidate.definitionKind,
            definitionPath: candidate.definitionPath,
            definitionLine: candidate.definitionLine,
            referencePath: file.path,
            referenceLine: occurrence.line,
            referenceColumn: occurrence.column,
            usageKind: occurrence.usageKind,
            family: "java",
            root: file.root,
            source: "semantic",
            resolutionKind: "import-path",
            resolutionDetail: qualifiedMemberPath,
          });
          edgesByKey.set(createReferenceEdgeLookupKey(edge), edge);
          hasSemanticEdges = true;
        }
      }
    }

    if (samePackageTypeCandidatesByName && file.packageName) {
      for (const [typeName, samePackageCandidates] of samePackageTypeCandidatesByName.entries()) {
        const compatibleCandidates = filterCompatibleJavaCandidates(
          samePackageCandidates,
          file.root,
        );
        if (compatibleCandidates.length === 0) {
          continue;
        }

        const occurrences = collectJavaImportedTypeOccurrences({
          file,
          importedName: typeName,
          skipLine: 0,
          includeReadUsage: true,
        });
        if (occurrences.length === 0) {
          continue;
        }

        for (const candidate of compatibleCandidates) {
          for (const occurrence of occurrences) {
            const edge = Object.freeze<RepositorySymbolReferenceEdgeEntry>({
              definitionName: candidate.definitionName,
              definitionKind: candidate.definitionKind,
              definitionPath: candidate.definitionPath,
              definitionLine: candidate.definitionLine,
              referencePath: file.path,
              referenceLine: occurrence.line,
              referenceColumn: occurrence.column,
              usageKind: occurrence.usageKind,
              family: "java",
              root: file.root,
              source: "semantic",
              resolutionKind: "same-package",
              resolutionDetail: file.packageName,
            });
            edgesByKey.set(createReferenceEdgeLookupKey(edge), edge);
            hasSemanticEdges = true;
          }
        }
      }
    }

    if (samePackageMemberCandidatesByOwnerType) {
      for (const [
        ownerTypeName,
        candidatesByName,
      ] of samePackageMemberCandidatesByOwnerType.entries()) {
        for (const [memberName, samePackageCandidates] of candidatesByName.entries()) {
          const compatibleCandidates = filterCompatibleJavaCandidates(
            samePackageCandidates,
            file.root,
          );
          if (compatibleCandidates.length === 0) {
            continue;
          }

          const occurrences = collectJavaSamePackageQualifiedMemberOccurrences({
            file,
            ownerTypeName,
            memberName,
          });
          if (occurrences.length === 0) {
            continue;
          }

          const resolutionDetail = `${ownerTypeName}.${memberName}`;
          for (const candidate of compatibleCandidates) {
            for (const occurrence of occurrences) {
              const edge = Object.freeze<RepositorySymbolReferenceEdgeEntry>({
                definitionName: candidate.definitionName,
                definitionKind: candidate.definitionKind,
                definitionPath: candidate.definitionPath,
                definitionLine: candidate.definitionLine,
                referencePath: file.path,
                referenceLine: occurrence.line,
                referenceColumn: occurrence.column,
                usageKind: occurrence.usageKind,
                family: "java",
                root: file.root,
                source: "semantic",
                resolutionKind: "qualified",
                resolutionDetail,
              });
              edgesByKey.set(createReferenceEdgeLookupKey(edge), edge);
              hasSemanticEdges = true;
            }
          }
        }
      }
    }

    if (bindings.length > 0 || hasSemanticEdges) {
      documents.push(
        Object.freeze({
          family: "java",
          root: file.root ?? ".",
          path: file.path,
          parser: "java-import-graph-v1",
          definitions: Object.freeze(definitions),
          bindings: Object.freeze(bindings),
          reexports: Object.freeze([] as RepositorySemanticDocumentReexportEntry[]),
          occurrences: Object.freeze([] as RepositorySemanticDocumentOccurrenceEntry[]),
        }),
      );
    }
  }

  return {
    documents: Object.freeze(documents.sort(compareSemanticDocuments)),
    referenceEdges: Object.freeze(
      [...edgesByKey.values()].sort(compareSemanticEdges),
    ),
  };
}

function buildGoSemanticImportPaths(
  definition: RepositorySymbolDefinitionEntry,
): readonly string[] {
  if (!definition.root) {
    return [];
  }

  const normalizedRoot = definition.root.replace(/\\/g, "/");
  const normalizedPath = definition.path.replace(/\\/g, "/");
  const lastSlashIndex = normalizedPath.lastIndexOf("/");
  if (lastSlashIndex < 0) {
    return [];
  }

  const directoryPath = normalizedPath.slice(0, lastSlashIndex);
  const relativeDirectory =
    normalizedRoot === "."
      ? directoryPath
      : directoryPath === normalizedRoot
        ? ""
        : directoryPath.startsWith(`${normalizedRoot}/`)
          ? directoryPath.slice(normalizedRoot.length + 1)
          : "";
  if (!relativeDirectory) {
    return [];
  }

  const segments = relativeDirectory.split("/").filter(Boolean);
  const paths = new Set<string>();
  paths.add(relativeDirectory);
  const leaf = segments[segments.length - 1] ?? "";
  if (leaf) {
    paths.add(leaf);
  }

  return Object.freeze([...paths].sort());
}

function addGoDefinitionCandidates(params: {
  candidatesByImportPath: Map<string, Map<string, GoSemanticDefinitionCandidate[]>>;
  importPath: string;
  exportName: string;
  candidates: readonly GoSemanticDefinitionCandidate[];
}): void {
  const candidatesByName =
    params.candidatesByImportPath.get(params.importPath) ??
    new Map<string, GoSemanticDefinitionCandidate[]>();
  const existing = candidatesByName.get(params.exportName) ?? [];
  const merged = new Map<string, GoSemanticDefinitionCandidate>();
  for (const candidate of existing) {
    merged.set(candidate.definitionKey, candidate);
  }
  for (const candidate of params.candidates) {
    merged.set(candidate.definitionKey, candidate);
  }
  candidatesByName.set(params.exportName, [...merged.values()]);
  params.candidatesByImportPath.set(params.importPath, candidatesByName);
}

function flattenGoCandidatesForImportPath(
  candidatesByName: ReadonlyMap<string, readonly GoSemanticDefinitionCandidate[]> | undefined,
): readonly GoSemanticDefinitionCandidate[] {
  if (!candidatesByName) {
    return [];
  }

  const merged = new Map<string, GoSemanticDefinitionCandidate>();
  for (const candidates of candidatesByName.values()) {
    for (const candidate of candidates) {
      merged.set(candidate.definitionKey, candidate);
    }
  }

  return [...merged.values()];
}

function filterCompatibleGoCandidates(
  candidates: readonly GoSemanticDefinitionCandidate[],
  fileOwnerRoot: string | null,
): readonly GoSemanticDefinitionCandidate[] {
  return candidates.filter(
    (candidate) =>
      fileOwnerRoot === null ||
      candidate.ownerRoot === null ||
      candidate.ownerRoot === fileOwnerRoot,
  );
}

function isSupportedJavaSemanticImportRelation(
  relation: JavaImportWildcardRelation,
): boolean {
  return (
    relation.importedName !== null ||
    (!relation.isStatic &&
      relation.importedName === null &&
      relation.ownerTypeName === null) ||
    (relation.isStatic &&
      relation.importedName === null &&
      relation.ownerTypeName !== null)
  );
}

function isJavaSemanticTypeCandidate(
  kind: RepositorySymbolDefinitionEntry["kind"],
): boolean {
  return kind === "class" || kind === "interface";
}

function isJavaSemanticStaticMemberCandidate(
  kind: RepositorySymbolDefinitionEntry["kind"],
): boolean {
  return kind === "function" || kind === "variable" || kind === "const";
}

function resolveJavaSourceTypeName(path: string): string | null {
  const normalizedPath = path.replace(/\\/g, "/");
  const fileName = normalizedPath.split("/").pop() ?? "";
  if (!fileName.endsWith(".java")) {
    return null;
  }

  return fileName.slice(0, -".java".length) || null;
}

function createJavaSemanticQualifiedTypeKey(
  packageName: string,
  typeName: string,
): string {
  return `${packageName}\0${typeName}`;
}

function filterCompatibleJavaCandidates(
  candidates: readonly JavaSemanticDefinitionCandidate[],
  fileOwnerRoot: string | null,
): readonly JavaSemanticDefinitionCandidate[] {
  if (fileOwnerRoot === null) {
    return candidates;
  }

  return candidates.filter(
    (candidate) =>
      candidate.ownerRoot !== null && candidate.ownerRoot === fileOwnerRoot,
  );
}

function collectJavaImportedTypeOccurrences(params: {
  file: JavaSemanticFile;
  importedName: string;
  skipLine: number;
  includeReadUsage?: boolean;
}): readonly JavaImportedTypeOccurrence[] {
  const occurrences: JavaImportedTypeOccurrence[] = [];
  const occurrenceKeys = new Set<string>();

  for (const [index, line] of params.file.sanitizedLines.entries()) {
    if (index + 1 === params.skipLine) {
      continue;
    }

    const newColumn = findJavaKeywordOccurrenceColumn({
      line,
      keyword: "new",
      name: params.importedName,
      requireCallSuffix: true,
    });
    if (newColumn !== null) {
      occurrences.push({
        usageKind: "new",
        line: index + 1,
        column: newColumn,
      });
    }

    const extendsColumn = findJavaKeywordOccurrenceColumn({
      line,
      keyword: "extends",
      name: params.importedName,
    });
    if (extendsColumn !== null) {
      occurrences.push({
        usageKind: "extends",
        line: index + 1,
        column: extendsColumn,
      });
    }

    const implementsColumn = findJavaKeywordOccurrenceColumn({
      line,
      keyword: "implements",
      name: params.importedName,
    });
    if (implementsColumn !== null) {
      occurrences.push({
        usageKind: "implements",
        line: index + 1,
        column: implementsColumn,
      });
    }

    if (params.includeReadUsage) {
      for (const readColumn of collectJavaTypeReadOccurrenceColumns({
        line,
        name: params.importedName,
      })) {
        occurrences.push({
          usageKind: "read",
          line: index + 1,
          column: readColumn,
        });
      }
    }
  }

  return Object.freeze(
    occurrences
      .filter((occurrence) => {
        const key = [
          occurrence.usageKind,
          occurrence.line,
          occurrence.column,
        ].join("\0");
        if (occurrenceKeys.has(key)) {
          return false;
        }
        occurrenceKeys.add(key);
        return true;
      })
      .sort((left, right) =>
        left.line === right.line
          ? left.column - right.column
          : left.line - right.line,
      ),
  );
}

function collectJavaImportedMemberOccurrences(params: {
  file: JavaSemanticFile;
  localName: string;
  skipLine: number;
}): readonly JavaImportedMemberOccurrence[] {
  const occurrences: JavaImportedMemberOccurrence[] = [];
  const pattern = new RegExp(`\\b${escapeRegExp(params.localName)}\\b`, "g");
  const escapedName = escapeRegExp(params.localName);

  for (const [index, line] of params.file.sanitizedLines.entries()) {
    if (index + 1 === params.skipLine) {
      continue;
    }

    for (const match of line.matchAll(pattern)) {
      const matchIndex = match.index ?? -1;
      if (matchIndex < 0) {
        continue;
      }

      const previousCharacter = matchIndex > 0 ? line[matchIndex - 1] : "";
      if (previousCharacter === "." || previousCharacter === ":") {
        continue;
      }

      const after = line.slice(matchIndex);
      const usageKind = new RegExp(`^${escapedName}\\s*\\(`).test(after)
        ? "call"
        : matchesAssignmentWriteOccurrence(after, escapedName)
          ? "write"
          : "read";
      occurrences.push({
        usageKind,
        line: index + 1,
        column: matchIndex + 1,
      });
    }
  }

  return Object.freeze(
    occurrences.sort((left, right) =>
      left.line === right.line
        ? left.column - right.column
        : left.line - right.line,
      ),
  );
}

function collectJavaSamePackageQualifiedMemberOccurrences(params: {
  file: JavaSemanticFile;
  ownerTypeName: string;
  memberName: string;
}): readonly JavaImportedMemberOccurrence[] {
  const occurrences: JavaImportedMemberOccurrence[] = [];
  const occurrenceKeys = new Set<string>();
  const escapedOwnerTypeName = escapeRegExp(params.ownerTypeName);
  const escapedMemberName = escapeRegExp(params.memberName);
  const pattern = new RegExp(
    `(?<![A-Za-z0-9_$.])${escapedOwnerTypeName}\\s*\\.\\s*${escapedMemberName}(?![A-Za-z0-9_])`,
    "g",
  );

  for (const [index, line] of params.file.sanitizedLines.entries()) {
    const trimmed = line.trim();
    if (/^(?:package|import)\b/.test(trimmed)) {
      continue;
    }

    for (const match of line.matchAll(pattern)) {
      const matchIndex = match.index ?? -1;
      if (matchIndex < 0) {
        continue;
      }

      const matchText = match[0] ?? "";
      const memberOffset = matchText.lastIndexOf(params.memberName);
      if (memberOffset < 0) {
        continue;
      }

      const column = matchIndex + memberOffset + 1;
      const after = line.slice(column - 1);
      const usageKind = new RegExp(`^${escapedMemberName}\\s*\\(`).test(after)
        ? "call"
        : matchesAssignmentWriteOccurrence(after, escapedMemberName)
          ? "write"
          : "read";
      const occurrenceKey = [usageKind, index + 1, column].join("\0");
      if (occurrenceKeys.has(occurrenceKey)) {
        continue;
      }

      occurrenceKeys.add(occurrenceKey);
      occurrences.push({
        usageKind,
        line: index + 1,
        column,
      });
    }
  }

  return Object.freeze(
    occurrences.sort((left, right) =>
      left.line === right.line
        ? left.column - right.column
        : left.line - right.line,
    ),
  );
}

function findJavaKeywordOccurrenceColumn(params: {
  line: string;
  keyword: "new" | "extends" | "implements";
  name: string;
  requireCallSuffix?: boolean;
}): number | null {
  const escapedName = escapeRegExp(params.name);
  const suffix = params.requireCallSuffix ? "\\s*\\(" : "\\b";
  const match = params.line.match(
    new RegExp(`\\b${params.keyword}\\s+(${escapedName})${suffix}`),
  );
  if (!match?.index) {
    return match?.index === 0 && match[1]
      ? match.index + match[0].indexOf(match[1]) + 1
      : null;
  }

  return match.index + match[0].indexOf(match[1] ?? params.name) + 1;
}

function collectJavaTypeReadOccurrenceColumns(params: {
  line: string;
  name: string;
}): readonly number[] {
  const trimmed = params.line.trim();
  if (/^(?:package|import)\b/.test(trimmed)) {
    return [];
  }

  const escapedName = escapeRegExp(params.name);
  const pattern = new RegExp(
    `(^|[^A-Za-z0-9_$.])(${escapedName})(?:\\s*<[^>{};=()]*>)?(?:\\s*\\[\\s*\\])*\\s+[A-Za-z_][\\w]*\\s*(?=[=;,)({])`,
    "g",
  );
  const columns: number[] = [];

  for (const match of params.line.matchAll(pattern)) {
    const prefix = match[1] ?? "";
    const matchIndex = match.index ?? -1;
    if (matchIndex < 0) {
      continue;
    }

    const column = matchIndex + prefix.length + 1;
    columns.push(column);
  }

  return Object.freeze([...new Set(columns)].sort((left, right) => left - right));
}

function collectGoImportStatementRecords(
  lines: readonly string[],
): readonly GoImportStatementRecord[] {
  const records: GoImportStatementRecord[] = [];
  let inBlock = false;

  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = (lines[index] ?? "").trim();
    if (!inBlock) {
      const singleLineMatch = trimmed.match(/^import\s+(.+)$/);
      if (!singleLineMatch?.[1]) {
        continue;
      }

      const clause = singleLineMatch[1].trim();
      if (clause === "(") {
        inBlock = true;
        continue;
      }

      records.push(
        Object.freeze({
          clause,
          line: index + 1,
        }),
      );
      continue;
    }

    if (trimmed === ")") {
      inBlock = false;
      continue;
    }

    if (!trimmed) {
      continue;
    }

    records.push(
      Object.freeze({
        clause: trimmed,
        line: index + 1,
      }),
    );
  }

  return Object.freeze(records);
}

function parseGoImportAliasRelation(
  record: GoImportStatementRecord,
  lines: readonly string[],
): readonly GoImportRelation[] {
  const trimmedClause = record.clause.replace(/\/\/.*$/, "").trim();
  if (!trimmedClause) {
    return [];
  }

  const match = trimmedClause.match(
    /^(?:([A-Za-z_][\w]*|\.)\s+)?\"([^\"]+)\"$/,
  );
  const alias = match?.[1] ?? null;
  const importPath = match?.[2] ?? "";
  if (!alias || !importPath) {
    return [];
  }

  return Object.freeze([
    Object.freeze({
      localName: alias,
      importPath,
      line: record.line,
      column:
        alias === "."
          ? resolveGoImportPathColumn(lines[record.line - 1] ?? "", importPath)
          : resolveGoImportAliasColumn(lines[record.line - 1] ?? "", alias),
      kind: alias === "." ? "dot" : alias === "_" ? "blank" : "alias",
    }),
  ]);
}

function resolveGoImportAliasColumn(line: string, alias: string): number {
  const match = new RegExp(`\\b${escapeRegExp(alias)}\\b`).exec(line);
  return match?.index !== undefined ? match.index + 1 : 1;
}

function resolveGoImportPathColumn(line: string, importPath: string): number {
  const quotedImportPath = `"${importPath}"`;
  const index = line.indexOf(quotedImportPath);
  return index >= 0 ? index + 2 : 1;
}

function collectGoQualifiedOccurrences(params: {
  file: GoSemanticFile;
  candidatesByImportPath: ReadonlyMap<
    string,
    ReadonlyMap<string, readonly GoSemanticDefinitionCandidate[]>
  >;
}): readonly GoQualifiedOccurrence[] {
  const importPathByAlias = new Map(
    params.file.relations.map((relation) => [relation.localName, relation.importPath] as const),
  );
  const occurrences: GoQualifiedOccurrence[] = [];

  for (let lineIndex = 0; lineIndex < params.file.lines.length; lineIndex += 1) {
    const line = params.file.lines[lineIndex] ?? "";
    const trimmed = line.trim();
    if (trimmed.length === 0 || /^import\b/.test(trimmed)) {
      continue;
    }

    const regex = /\b([A-Za-z_][\w]*)\s*\.\s*([A-Za-z_][\w]*)/g;
    for (const match of line.matchAll(regex)) {
      const qualifierName = match[1] ?? "";
      const memberName = match[2] ?? "";
      const importPath = importPathByAlias.get(qualifierName);
      if (!importPath || !memberName) {
        continue;
      }

      if (!(params.candidatesByImportPath.get(importPath)?.has(memberName) ?? false)) {
        continue;
      }

      const matchText = match[0] ?? "";
      const afterMatch = line.slice((match.index ?? 0) + matchText.length);
      occurrences.push(
        Object.freeze({
          qualifierName,
          importPath,
          memberName,
          usageKind: resolveGoQualifiedOccurrenceUsageKind(afterMatch),
          line: lineIndex + 1,
          column: (match.index ?? 0) + 1,
        }),
      );
    }
  }

  return Object.freeze(occurrences.sort(compareGoOccurrences));
}

function collectGoDotImportOccurrences(params: {
  file: GoSemanticFile;
  candidatesByImportPath: ReadonlyMap<
    string,
    ReadonlyMap<string, readonly GoSemanticDefinitionCandidate[]>
  >;
}): readonly GoDotImportOccurrence[] {
  const dotImportRelations = params.file.relations.filter(
    (relation) => relation.kind === "dot",
  );
  if (dotImportRelations.length === 0) {
    return [];
  }

  const occurrences: GoDotImportOccurrence[] = [];
  const seen = new Set<string>();

  for (const relation of dotImportRelations) {
    const candidatesByName = params.candidatesByImportPath.get(relation.importPath);
    if (!candidatesByName || candidatesByName.size === 0) {
      continue;
    }

    for (let lineIndex = 0; lineIndex < params.file.lines.length; lineIndex += 1) {
      const lineNumber = lineIndex + 1;
      if (lineNumber === relation.line) {
        continue;
      }

      const line = params.file.lines[lineIndex] ?? "";
      const trimmed = line.trim();
      if (trimmed.length === 0 || /^import\b/.test(trimmed)) {
        continue;
      }

      for (const memberName of candidatesByName.keys()) {
        const regex = new RegExp(`\\b${escapeRegExp(memberName)}\\b`, "g");
        for (const match of line.matchAll(regex)) {
          const matchIndex = match.index ?? -1;
          if (matchIndex < 0) {
            continue;
          }

          const beforeMatch = line.slice(0, matchIndex);
          const afterMatch = line.slice(matchIndex + memberName.length);
          if (
            /\b(?:func|var|const|type)\s+$/.test(beforeMatch) ||
            /^\s*:=/.test(afterMatch)
          ) {
            continue;
          }

          const occurrenceKey = [
            relation.importPath,
            memberName,
            lineNumber,
            matchIndex + 1,
          ].join("\0");
          if (seen.has(occurrenceKey)) {
            continue;
          }

          seen.add(occurrenceKey);
          occurrences.push(
            Object.freeze({
              qualifierName: ".",
              importPath: relation.importPath,
              memberName,
              usageKind: resolveGoQualifiedOccurrenceUsageKind(afterMatch),
              line: lineNumber,
              column: matchIndex + 1,
              importLine: relation.line,
              importColumn: relation.column,
            }),
          );
        }
      }
    }
  }

  return Object.freeze(occurrences.sort(compareGoOccurrences));
}

function groupGoDotImportTargets(
  occurrences: readonly GoDotImportOccurrence[],
): readonly (GoDotImportOccurrence & {
  occurrences: readonly GoDotImportOccurrence[];
})[] {
  const groups = new Map<string, GoDotImportOccurrence[]>();
  for (const occurrence of occurrences) {
    const key = [
      occurrence.importPath,
      occurrence.memberName,
      occurrence.importLine,
      occurrence.importColumn,
    ].join("\0");
    const group = groups.get(key) ?? [];
    group.push(occurrence);
    groups.set(key, group);
  }

  return Object.freeze(
    [...groups.values()]
      .map((group) =>
        Object.freeze({
          ...group[0]!,
          occurrences: Object.freeze(group),
        }),
      )
      .sort(compareGoOccurrences),
  );
}

function createGoSamePackageSemanticKey(params: {
  root: string;
  packageName: string;
}): string {
  return `${params.root}\0${params.packageName}`;
}

function collectGoSamePackageOccurrences(params: {
  file: GoSemanticFile;
  candidatesByName: ReadonlyMap<string, readonly GoSemanticDefinitionCandidate[]> | null;
}): readonly GoSamePackageOccurrence[] {
  if (!params.file.packageName || !params.candidatesByName) {
    return [];
  }

  const occurrences: GoSamePackageOccurrence[] = [];
  const seen = new Set<string>();
  for (const memberName of params.candidatesByName.keys()) {
    const escapedMemberName = escapeRegExp(memberName);
    const pattern = new RegExp(`(?<![A-Za-z0-9_$.])${escapedMemberName}(?![A-Za-z0-9_])`, "g");

    for (let lineIndex = 0; lineIndex < params.file.sanitizedLines.length; lineIndex += 1) {
      const line = params.file.sanitizedLines[lineIndex] ?? "";
      const trimmed = line.trim();
      if (trimmed.length === 0 || /^(?:package|import)\b/.test(trimmed)) {
        continue;
      }

      for (const match of line.matchAll(pattern)) {
        const matchIndex = match.index ?? -1;
        if (matchIndex < 0) {
          continue;
        }

        const beforeMatch = line.slice(0, matchIndex);
        const afterMatch = line.slice(matchIndex);
        if (
          /\b(?:func|var|const|type)\s+$/.test(beforeMatch) ||
          /^\s*:=/.test(line.slice(matchIndex + memberName.length))
        ) {
          continue;
        }

        const usageKind = new RegExp(`^${escapedMemberName}\\s*\\(`).test(afterMatch)
          ? "call"
          : matchesAssignmentWriteOccurrence(afterMatch, escapedMemberName)
            ? "write"
            : "read";
        const occurrenceKey = [memberName, usageKind, lineIndex + 1, matchIndex + 1].join("\0");
        if (seen.has(occurrenceKey)) {
          continue;
        }

        seen.add(occurrenceKey);
        occurrences.push(
          Object.freeze({
            qualifierName: params.file.packageName,
            memberName,
            usageKind,
            line: lineIndex + 1,
            column: matchIndex + 1,
            packageName: params.file.packageName,
          }),
        );
      }
    }
  }

  return Object.freeze(occurrences.sort(compareGoOccurrences));
}

function resolveGoQualifiedOccurrenceUsageKind(
  afterMatch: string,
): "call" | "read" | "write" {
  if (/^\s*\(/.test(afterMatch)) {
    return "call";
  }

  if (/^\s*=/.test(afterMatch)) {
    return "write";
  }

  return "read";
}

function compareGoOccurrences(
  left: {
    line: number;
    column: number;
    memberName: string;
  },
  right: {
    line: number;
    column: number;
    memberName: string;
  },
): number {
  const lineDifference = left.line - right.line;
  if (lineDifference !== 0) {
    return lineDifference;
  }

  const columnDifference = left.column - right.column;
  if (columnDifference !== 0) {
    return columnDifference;
  }

  return left.memberName.localeCompare(right.memberName);
}

function compareSemanticDocuments(
  left: RepositorySemanticDocumentEntry,
  right: RepositorySemanticDocumentEntry,
): number {
  const rootDifference = left.root.localeCompare(right.root);
  if (rootDifference !== 0) {
    return rootDifference;
  }

  return left.path.localeCompare(right.path);
}

function compareSemanticEdges(
  left: RepositorySymbolReferenceEdgeEntry,
  right: RepositorySymbolReferenceEdgeEntry,
): number {
  const definitionPathDifference = left.definitionPath.localeCompare(
    right.definitionPath,
  );
  if (definitionPathDifference !== 0) {
    return definitionPathDifference;
  }

  const definitionLineDifference = left.definitionLine - right.definitionLine;
  if (definitionLineDifference !== 0) {
    return definitionLineDifference;
  }

  const referencePathDifference = left.referencePath.localeCompare(
    right.referencePath,
  );
  if (referencePathDifference !== 0) {
    return referencePathDifference;
  }

  const referenceLineDifference = left.referenceLine - right.referenceLine;
  if (referenceLineDifference !== 0) {
    return referenceLineDifference;
  }

  const referenceColumnDifference = left.referenceColumn - right.referenceColumn;
  if (referenceColumnDifference !== 0) {
    return referenceColumnDifference;
  }

  return left.usageKind.localeCompare(right.usageKind);
}

function compareQualifiedOccurrences(
  left: RustQualifiedOccurrence,
  right: RustQualifiedOccurrence,
): number {
  const lineDifference = left.line - right.line;
  if (lineDifference !== 0) {
    return lineDifference;
  }

  const columnDifference = left.column - right.column;
  if (columnDifference !== 0) {
    return columnDifference;
  }

  return left.memberName.localeCompare(right.memberName);
}
