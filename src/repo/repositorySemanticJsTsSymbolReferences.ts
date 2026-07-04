import path from "node:path";
import ts from "typescript";
import type {
  FileEntry,
  RepositoryProjectSignal,
  RepositorySymbolDefinitionEntry,
  RepositorySymbolKind,
  RepositorySymbolReferenceEdgeEntry,
  RepositorySymbolReferenceUsageKind,
} from "./types.js";
import { resolveLocalDependencyPath } from "./dependencyPathResolver.js";
import {
  getRepositoryProjectRootsBySpecificity,
  resolveRepositoryOwnerProject,
} from "./repositoryProjectModel.js";

const JS_TS_EXTENSIONS = new Set([
  ".ts",
  ".mts",
  ".cts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
]);

const SUPPORTED_JS_TS_SEMANTIC_REFERENCE_KINDS = new Set<
  RepositorySymbolKind
>([
  "function",
  "class",
  "interface",
  "type",
  "enum",
  "namespace",
  "module",
  "const",
  "variable",
]);

type SupportedDeclarationName = ts.Identifier | ts.StringLiteral;

export async function scanRepositorySemanticJsTsSymbolReferences(params: {
  workspaceRoot: string;
  files: readonly FileEntry[];
  definitions: readonly RepositorySymbolDefinitionEntry[];
}): Promise<readonly RepositorySymbolReferenceEdgeEntry[]> {
  const jsTsFiles = params.files.filter(isJsTsFile);
  const jsTsDefinitions = params.definitions.filter(
    isJsTsSemanticReferenceDefinition,
  );
  if (jsTsFiles.length === 0 || jsTsDefinitions.length === 0) {
    return [];
  }

  const filesByAbsolutePath = new Map(
    jsTsFiles.map((file) => [normalizeAbsolutePath(file.absolutePath), file]),
  );
  const filesByPath = new Map(jsTsFiles.map((file) => [file.path, file]));
  const workspaceFileSet = new Set(jsTsFiles.map((file) => file.path));
  const definitionIndex = createDefinitionIndex(jsTsDefinitions);
  const compilerOptions = loadJsTsCompilerOptions(params.workspaceRoot);
  const moduleResolutionCache = ts.createModuleResolutionCache(
    params.workspaceRoot,
    normalizeAbsolutePath,
    compilerOptions,
  );
  const program = ts.createProgram(
    jsTsFiles.map((file) => file.absolutePath),
    compilerOptions,
  );
  const checker = program.getTypeChecker();
  const edgesByKey = new Map<string, RepositorySymbolReferenceEdgeEntry>();

  for (const sourceFile of program.getSourceFiles()) {
    const file = filesByAbsolutePath.get(
      normalizeAbsolutePath(sourceFile.fileName),
    );
    if (!file) {
      continue;
    }

    visitSourceFile(sourceFile, (node) => {
      if (
        !ts.isIdentifier(node) ||
        isJsTsDefinitionNameNode(node) ||
        isJsTsImportAliasBindingNameNode(node) ||
        isCommonJsExportTargetReferenceNode(node)
      ) {
        return;
      }

      const matchedDefinitions = resolveDefinitionEntriesForNode({
        workspaceRoot: params.workspaceRoot,
        node,
        symbol: checker.getSymbolAtLocation(node),
        definitionIndex,
        filesByAbsolutePath,
        filesByPath,
        workspaceFileSet,
        checker,
        compilerOptions,
        moduleResolutionCache,
      });
      if (matchedDefinitions.length === 0) {
        return;
      }

      const position = sourceFile.getLineAndCharacterOfPosition(
        node.getStart(sourceFile),
      );
      const referenceLine = position.line + 1;
      const referenceColumn = position.character + 1;
      const usageKind = classifyJsTsReferenceUsage(node);

      for (const definition of matchedDefinitions) {
        const edgeKey = createReferenceEdgeKey({
          definition,
          referencePath: file.path,
          referenceLine,
          referenceColumn,
        });
        if (edgesByKey.has(edgeKey)) {
          continue;
        }

        edgesByKey.set(
          edgeKey,
          Object.freeze({
            definitionName: definition.name,
            definitionKind: definition.kind,
            definitionPath: definition.path,
            definitionLine: definition.line,
            referencePath: file.path,
            referenceLine,
            referenceColumn,
            usageKind,
            family: definition.family,
            root: definition.root,
            source: "semantic",
          }),
        );
      }
    });

    for (const edge of createSyntheticExportAllReferenceEdges({
      workspaceRoot: params.workspaceRoot,
      file,
      sourceFile,
      checker,
      program,
      definitionIndex,
      filesByAbsolutePath,
      filesByPath,
      workspaceFileSet,
      compilerOptions,
      moduleResolutionCache,
    })) {
      edgesByKey.set(
        createReferenceEdgeKey({
          definition: {
            name: edge.definitionName,
            kind: edge.definitionKind,
            path: edge.definitionPath,
            line: edge.definitionLine,
          },
          referencePath: edge.referencePath,
          referenceLine: edge.referenceLine,
          referenceColumn: edge.referenceColumn,
        }),
        edge,
      );
    }

    for (const edge of createSyntheticNamespaceExportBridgeReferenceEdges({
      workspaceRoot: params.workspaceRoot,
      file,
      sourceFile,
      checker,
      program,
      definitionIndex,
      filesByAbsolutePath,
      filesByPath,
      workspaceFileSet,
      compilerOptions,
      moduleResolutionCache,
    })) {
      edgesByKey.set(
        createReferenceEdgeKey({
          definition: {
            name: edge.definitionName,
            kind: edge.definitionKind,
            path: edge.definitionPath,
            line: edge.definitionLine,
          },
          referencePath: edge.referencePath,
          referenceLine: edge.referenceLine,
          referenceColumn: edge.referenceColumn,
        }),
        edge,
      );
    }
  }

  return Object.freeze(
    [...edgesByKey.values()].sort(compareReferenceEdges),
  );
}

export async function scanRepositorySemanticJsTsExportDefinitions(params: {
  workspaceRoot: string;
  files: readonly FileEntry[];
  projects: readonly RepositoryProjectSignal[];
  definitions: readonly RepositorySymbolDefinitionEntry[];
}): Promise<readonly RepositorySymbolDefinitionEntry[]> {
  const jsTsFiles = params.files.filter(isJsTsFile);
  if (jsTsFiles.length === 0) {
    return [];
  }

  const filesByAbsolutePath = new Map(
    jsTsFiles.map((file) => [normalizeAbsolutePath(file.absolutePath), file]),
  );
  const filesByPath = new Map(jsTsFiles.map((file) => [file.path, file]));
  const workspaceFileSet = new Set(jsTsFiles.map((file) => file.path));
  const compilerOptions = loadJsTsCompilerOptions(params.workspaceRoot);
  const moduleResolutionCache = ts.createModuleResolutionCache(
    params.workspaceRoot,
    normalizeAbsolutePath,
    compilerOptions,
  );
  const program = ts.createProgram(
    jsTsFiles.map((file) => file.absolutePath),
    compilerOptions,
  );
  const checker = program.getTypeChecker();
  const projectRoots = getRepositoryProjectRootsBySpecificity(params.projects);
  const syntheticDefinitions = new Map<string, RepositorySymbolDefinitionEntry>();
  let workingDefinitionIndex = createDefinitionIndex(params.definitions);

  const registerSyntheticDefinition = (
    definition: RepositorySymbolDefinitionEntry,
  ): void => {
    syntheticDefinitions.set(
      createDefinitionLookupKey(definition),
      definition,
    );
    workingDefinitionIndex = createDefinitionIndex([
      ...params.definitions,
      ...syntheticDefinitions.values(),
    ]);
  };

  for (const sourceFile of program.getSourceFiles()) {
    const file = filesByAbsolutePath.get(
      normalizeAbsolutePath(sourceFile.fileName),
    );
    if (!file) {
      continue;
    }

    const ownerProject = resolveRepositoryOwnerProject(
      file.path,
      params.projects,
      { projectRoots },
    );
    for (const statement of sourceFile.statements) {
      if (ts.isExportDeclaration(statement)) {
        if (!statement.exportClause) {
          for (const definition of createSyntheticExportAllDefinitions({
            workspaceRoot: params.workspaceRoot,
            file,
            sourceFile,
            statement,
            checker,
            program,
            definitionIndex: workingDefinitionIndex,
            filesByAbsolutePath,
            filesByPath,
            workspaceFileSet,
            compilerOptions,
            moduleResolutionCache,
            ownerProject,
          })) {
            registerSyntheticDefinition(definition);
          }
        } else if (ts.isNamedExports(statement.exportClause)) {
          for (const specifier of statement.exportClause.elements) {
            const definition = createSyntheticExportDefinitionForSpecifier({
              workspaceRoot: params.workspaceRoot,
              file,
              sourceFile,
              statement,
              specifier,
              checker,
              definitionIndex: workingDefinitionIndex,
              filesByAbsolutePath,
              filesByPath,
              workspaceFileSet,
              compilerOptions,
              moduleResolutionCache,
              ownerProject,
            });
            if (!definition) {
              continue;
            }

            registerSyntheticDefinition(definition);
          }
        } else if (ts.isNamespaceExport(statement.exportClause)) {
          const definition = createSyntheticNamespaceExportDefinition({
            file,
            sourceFile,
            statement,
            exportClause: statement.exportClause,
            ownerProject,
          });
          registerSyntheticDefinition(definition);
        }
      }

      for (const definition of createSyntheticCommonJsExportDefinitionsForStatement({
        file,
        sourceFile,
        statement,
        checker,
        definitionIndex: workingDefinitionIndex,
        filesByAbsolutePath,
        ownerProject,
      })) {
        registerSyntheticDefinition(definition);
      }
    }
  }

  return Object.freeze(
    [...syntheticDefinitions.values()].sort(compareSyntheticDefinitions),
  );
}

function createSyntheticExportAllDefinitions(params: {
  workspaceRoot: string;
  file: FileEntry;
  sourceFile: ts.SourceFile;
  statement: ts.ExportDeclaration;
  checker: ts.TypeChecker;
  program: ts.Program;
  definitionIndex: DefinitionIndex;
  filesByAbsolutePath: ReadonlyMap<string, FileEntry>;
  filesByPath: ReadonlyMap<string, FileEntry>;
  workspaceFileSet: ReadonlySet<string>;
  compilerOptions: ts.CompilerOptions;
  moduleResolutionCache: ts.ModuleResolutionCache;
  ownerProject: RepositoryProjectSignal | null;
}): readonly RepositorySymbolDefinitionEntry[] {
  const line =
    params.sourceFile.getLineAndCharacterOfPosition(
      params.statement.getStart(params.sourceFile),
    ).line + 1;
  const definitions: RepositorySymbolDefinitionEntry[] = [];
  const seen = new Set<string>();

    for (const seed of resolveStarExportDefinitionSeeds({
      workspaceRoot: params.workspaceRoot,
      sourceFile: params.sourceFile,
      statement: params.statement,
      checker: params.checker,
      program: params.program,
      definitionIndex: params.definitionIndex,
      filesByAbsolutePath: params.filesByAbsolutePath,
      filesByPath: params.filesByPath,
      workspaceFileSet: params.workspaceFileSet,
      compilerOptions: params.compilerOptions,
      moduleResolutionCache: params.moduleResolutionCache,
    })) {
    if (
      hasConflictingSameFileDefinition(
        params.definitionIndex,
        params.file.path,
        seed.exportedName,
        line,
      )
    ) {
      continue;
    }

    for (const targetDefinition of seed.definitions) {
      const definition = Object.freeze({
        name: seed.exportedName,
        kind: targetDefinition.kind,
        path: params.file.path,
        line,
        family: params.ownerProject?.family ?? "js-ts",
        root: params.ownerProject?.root ?? null,
        signature: formatJsTsDefinitionSignature(
          params.statement,
          params.sourceFile,
        ),
      } satisfies RepositorySymbolDefinitionEntry);
      const key = createDefinitionLookupKey(definition);
      if (seen.has(key)) {
        continue;
      }

      seen.add(key);
      definitions.push(definition);
    }
  }

  return Object.freeze(definitions);
}

function createSyntheticExportAllReferenceEdges(params: {
  workspaceRoot: string;
  file: FileEntry;
  sourceFile: ts.SourceFile;
  checker: ts.TypeChecker;
  program: ts.Program;
  definitionIndex: DefinitionIndex;
  filesByAbsolutePath: ReadonlyMap<string, FileEntry>;
  filesByPath: ReadonlyMap<string, FileEntry>;
  workspaceFileSet: ReadonlySet<string>;
  compilerOptions: ts.CompilerOptions;
  moduleResolutionCache: ts.ModuleResolutionCache;
}): readonly RepositorySymbolReferenceEdgeEntry[] {
  const edges: RepositorySymbolReferenceEdgeEntry[] = [];
  const seen = new Set<string>();

  for (const statement of params.sourceFile.statements) {
    if (!ts.isExportDeclaration(statement) || statement.exportClause) {
      continue;
    }

    const line =
      params.sourceFile.getLineAndCharacterOfPosition(
        statement.getStart(params.sourceFile),
      ).line + 1;
    const column =
      params.sourceFile.getLineAndCharacterOfPosition(
        statement.getStart(params.sourceFile),
      ).character + 1;

    for (const seed of resolveStarExportDefinitionSeeds({
      workspaceRoot: params.workspaceRoot,
      sourceFile: params.sourceFile,
      statement,
      checker: params.checker,
      program: params.program,
      definitionIndex: params.definitionIndex,
      filesByAbsolutePath: params.filesByAbsolutePath,
      filesByPath: params.filesByPath,
      workspaceFileSet: params.workspaceFileSet,
      compilerOptions: params.compilerOptions,
      moduleResolutionCache: params.moduleResolutionCache,
    })) {
      const syntheticDefinitions =
        params.definitionIndex.byPathLineName.get(
          createPathLineNameKey({
            path: params.file.path,
            line,
            name: seed.exportedName,
          }),
        ) ?? [];

      for (const definition of syntheticDefinitions) {
        const edge = Object.freeze({
          definitionName: definition.name,
          definitionKind: definition.kind,
          definitionPath: definition.path,
          definitionLine: definition.line,
          referencePath: params.file.path,
          referenceLine: line,
          referenceColumn: column,
          usageKind: "export",
          family: definition.family,
          root: definition.root,
          source: "semantic",
        } satisfies RepositorySymbolReferenceEdgeEntry);
        const key = createReferenceEdgeKey({
          definition,
          referencePath: edge.referencePath,
          referenceLine: edge.referenceLine,
          referenceColumn: edge.referenceColumn,
        });
        if (seen.has(key)) {
          continue;
        }

        seen.add(key);
        edges.push(edge);
      }
    }
  }

  return Object.freeze(edges);
}

function createSyntheticNamespaceExportBridgeReferenceEdges(params: {
  workspaceRoot: string;
  file: FileEntry;
  sourceFile: ts.SourceFile;
  checker: ts.TypeChecker;
  program: ts.Program;
  definitionIndex: DefinitionIndex;
  filesByAbsolutePath: ReadonlyMap<string, FileEntry>;
  filesByPath: ReadonlyMap<string, FileEntry>;
  workspaceFileSet: ReadonlySet<string>;
  compilerOptions: ts.CompilerOptions;
  moduleResolutionCache: ts.ModuleResolutionCache;
}): readonly RepositorySymbolReferenceEdgeEntry[] {
  const edges: RepositorySymbolReferenceEdgeEntry[] = [];
  const seen = new Set<string>();

  for (const statement of params.sourceFile.statements) {
    if (
      !ts.isExportDeclaration(statement) ||
      !statement.exportClause ||
      !ts.isNamespaceExport(statement.exportClause)
    ) {
      continue;
    }

    const line =
      params.sourceFile.getLineAndCharacterOfPosition(
        statement.exportClause.name.getStart(params.sourceFile),
      ).line + 1;
    const column =
      params.sourceFile.getLineAndCharacterOfPosition(
        statement.exportClause.name.getStart(params.sourceFile),
      ).character + 1;

    for (const seed of resolveStarExportDefinitionSeeds({
      workspaceRoot: params.workspaceRoot,
      sourceFile: params.sourceFile,
      statement,
      checker: params.checker,
      program: params.program,
      definitionIndex: params.definitionIndex,
      filesByAbsolutePath: params.filesByAbsolutePath,
      filesByPath: params.filesByPath,
      workspaceFileSet: params.workspaceFileSet,
      compilerOptions: params.compilerOptions,
      moduleResolutionCache: params.moduleResolutionCache,
    })) {
      for (const definition of seed.definitions) {
        const edge = Object.freeze({
          definitionName: definition.name,
          definitionKind: definition.kind,
          definitionPath: definition.path,
          definitionLine: definition.line,
          referencePath: params.file.path,
          referenceLine: line,
          referenceColumn: column,
          usageKind: "export",
          family: definition.family,
          root: definition.root,
          source: "semantic",
        } satisfies RepositorySymbolReferenceEdgeEntry);
        const key = createReferenceEdgeKey({
          definition,
          referencePath: edge.referencePath,
          referenceLine: edge.referenceLine,
          referenceColumn: edge.referenceColumn,
        });
        if (seen.has(key)) {
          continue;
        }

        seen.add(key);
        edges.push(edge);
      }
    }
  }

  return Object.freeze(edges);
}

function visitSourceFile(
  node: ts.Node,
  visitor: (node: ts.Node) => void,
): void {
  visitor(node);
  ts.forEachChild(node, (child) => visitSourceFile(child, visitor));
}

function isJsTsFile(file: FileEntry): boolean {
  return JS_TS_EXTENSIONS.has(file.extension);
}

function isJsTsSemanticReferenceDefinition(
  definition: RepositorySymbolDefinitionEntry,
): boolean {
  return (
    definition.family === "js-ts" &&
    SUPPORTED_JS_TS_SEMANTIC_REFERENCE_KINDS.has(definition.kind)
  );
}

function loadJsTsCompilerOptions(workspaceRoot: string): ts.CompilerOptions {
  const defaults: ts.CompilerOptions = {
    allowJs: true,
    checkJs: false,
    jsx: ts.JsxEmit.Preserve,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    resolveJsonModule: true,
    skipLibCheck: true,
    noEmit: true,
    incremental: false,
    composite: false,
    declaration: false,
    emitDeclarationOnly: false,
  };

  const configPath =
    ts.findConfigFile(workspaceRoot, ts.sys.fileExists, "tsconfig.json") ??
    ts.findConfigFile(workspaceRoot, ts.sys.fileExists, "jsconfig.json");
  if (!configPath) {
    return {
      ...defaults,
      // Without an explicit TS config, prefer bundler-style resolution so
      // semantic references still work for extensionless ESM imports.
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
    };
  }

  const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
  if (configFile.error) {
    return defaults;
  }

  const parsed = ts.parseJsonConfigFileContent(
    configFile.config,
    ts.sys,
    path.dirname(configPath),
    undefined,
    configPath,
  );
  return mergeJsTsSemanticCompilerOptions(defaults, parsed.options);
}

function mergeJsTsSemanticCompilerOptions(
  defaults: ts.CompilerOptions,
  parsedOptions: ts.CompilerOptions,
): ts.CompilerOptions {
  return {
    ...defaults,
    ...parsedOptions,
    // Keep semantic scanning broad and side-effect free while still honoring
    // workspace-specific resolution settings such as moduleResolution/paths/jsx.
    allowJs: true,
    checkJs: false,
    resolveJsonModule: true,
    skipLibCheck: true,
    noEmit: true,
    incremental: false,
    composite: false,
    declaration: false,
    emitDeclarationOnly: false,
  };
}

function resolveReferencedSymbol(
  symbol: ts.Symbol | undefined,
  checker: ts.TypeChecker,
): ts.Symbol | null {
  if (!symbol) {
    return null;
  }

  if ((symbol.flags & ts.SymbolFlags.Alias) !== 0) {
    return checker.getAliasedSymbol(symbol);
  }

  return symbol;
}

function resolveDefinitionEntriesForNode(params: {
  workspaceRoot: string;
  node: ts.Identifier;
  symbol: ts.Symbol | undefined;
  definitionIndex: DefinitionIndex;
  filesByAbsolutePath: ReadonlyMap<string, FileEntry>;
  filesByPath: ReadonlyMap<string, FileEntry>;
  workspaceFileSet: ReadonlySet<string>;
  checker: ts.TypeChecker;
  compilerOptions: ts.CompilerOptions;
  moduleResolutionCache: ts.ModuleResolutionCache;
}): readonly RepositorySymbolDefinitionEntry[] {
  const syntheticExportMatches = resolveSyntheticExportDefinitionEntriesForNode({
    node: params.node,
    definitionIndex: params.definitionIndex,
    filesByAbsolutePath: params.filesByAbsolutePath,
  });
  if (syntheticExportMatches.length > 0) {
    return syntheticExportMatches;
  }

  const aliasedModuleExportMatches = resolveModuleExportDefinitionEntriesForAlias({
    workspaceRoot: params.workspaceRoot,
    node: params.node,
    symbol: params.symbol,
    definitionIndex: params.definitionIndex,
    filesByAbsolutePath: params.filesByAbsolutePath,
    filesByPath: params.filesByPath,
    workspaceFileSet: params.workspaceFileSet,
    compilerOptions: params.compilerOptions,
    moduleResolutionCache: params.moduleResolutionCache,
  });
  if (aliasedModuleExportMatches.length > 0) {
    return aliasedModuleExportMatches;
  }

  const shorthandAssignmentMatches =
    resolveShorthandAssignmentValueDefinitionEntries({
      node: params.node,
      checker: params.checker,
      definitionIndex: params.definitionIndex,
      filesByAbsolutePath: params.filesByAbsolutePath,
    });
  if (shorthandAssignmentMatches.length > 0) {
    return shorthandAssignmentMatches;
  }

  const resolvedSymbol = resolveReferencedSymbol(params.symbol, params.checker);
  if (resolvedSymbol) {
    const matches = resolveDefinitionEntriesForSymbol({
      symbol: resolvedSymbol,
      definitionIndex: params.definitionIndex,
      filesByAbsolutePath: params.filesByAbsolutePath,
    });
    if (matches.length > 0) {
      return matches;
    }
  }

  return [];
}

function resolveShorthandAssignmentValueDefinitionEntries(params: {
  node: ts.Identifier;
  checker: ts.TypeChecker;
  definitionIndex: DefinitionIndex;
  filesByAbsolutePath: ReadonlyMap<string, FileEntry>;
}): readonly RepositorySymbolDefinitionEntry[] {
  const parent = params.node.parent;
  if (
    !parent ||
    !ts.isShorthandPropertyAssignment(parent) ||
    parent.name !== params.node
  ) {
    return [];
  }

  const valueSymbol =
    params.checker.getShorthandAssignmentValueSymbol(parent);
  if (!valueSymbol) {
    return [];
  }

  return resolveDefinitionEntriesForSymbol({
    symbol: valueSymbol,
    definitionIndex: params.definitionIndex,
    filesByAbsolutePath: params.filesByAbsolutePath,
  });
}

function resolveDefinitionEntriesForSymbol(params: {
  symbol: ts.Symbol;
  definitionIndex: DefinitionIndex;
  filesByAbsolutePath: ReadonlyMap<string, FileEntry>;
}): readonly RepositorySymbolDefinitionEntry[] {
  const matches: RepositorySymbolDefinitionEntry[] = [];
  const seen = new Set<string>();

  for (const declaration of params.symbol.getDeclarations() ?? []) {
    const match = resolveDefinitionEntryForDeclaration({
      declaration,
      definitionIndex: params.definitionIndex,
      filesByAbsolutePath: params.filesByAbsolutePath,
    });
    if (!match) {
      continue;
    }

    const key = createDefinitionLookupKey(match);
    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    matches.push(match);
  }

  return matches;
}

type DefinitionIndex = {
  byFullKey: ReadonlyMap<string, RepositorySymbolDefinitionEntry>;
  byPathName: ReadonlyMap<string, readonly RepositorySymbolDefinitionEntry[]>;
  byPathLineName: ReadonlyMap<
    string,
    readonly RepositorySymbolDefinitionEntry[]
  >;
};

function createDefinitionIndex(
  definitions: readonly RepositorySymbolDefinitionEntry[],
): DefinitionIndex {
  const byFullKey = new Map<string, RepositorySymbolDefinitionEntry>();
  const byPathName = new Map<string, RepositorySymbolDefinitionEntry[]>();
  const byPathLineName = new Map<string, RepositorySymbolDefinitionEntry[]>();

  for (const definition of definitions) {
    byFullKey.set(createDefinitionLookupKey(definition), definition);

    const pathNameKey = createPathNameKey({
      path: definition.path,
      name: definition.name,
    });
    const pathNameGroup = byPathName.get(pathNameKey) ?? [];
    pathNameGroup.push(definition);
    byPathName.set(pathNameKey, pathNameGroup);

    const lineKey = createPathLineNameKey({
      path: definition.path,
      line: definition.line,
      name: definition.name,
    });
    const group = byPathLineName.get(lineKey) ?? [];
    group.push(definition);
    byPathLineName.set(lineKey, group);
  }

  return {
    byFullKey: byFullKey,
    byPathName: new Map(
      [...byPathName.entries()].map(([key, group]) => [
        key,
        Object.freeze([...group]),
      ]),
    ),
    byPathLineName: new Map(
      [...byPathLineName.entries()].map(([key, group]) => [
        key,
        Object.freeze([...group]),
      ]),
    ),
  };
}

function createSyntheticExportDefinitionForSpecifier(params: {
  workspaceRoot: string;
  file: FileEntry;
  sourceFile: ts.SourceFile;
  statement: ts.ExportDeclaration;
  specifier: ts.ExportSpecifier;
  checker: ts.TypeChecker;
  definitionIndex: DefinitionIndex;
  filesByAbsolutePath: ReadonlyMap<string, FileEntry>;
  filesByPath: ReadonlyMap<string, FileEntry>;
  workspaceFileSet: ReadonlySet<string>;
  compilerOptions: ts.CompilerOptions;
  moduleResolutionCache: ts.ModuleResolutionCache;
  ownerProject: RepositoryProjectSignal | null;
}): RepositorySymbolDefinitionEntry | null {
  const exportedName = getModuleExportNameText(
    params.specifier.name,
    params.sourceFile,
  );
  const exportedLine =
    params.sourceFile.getLineAndCharacterOfPosition(
      params.specifier.name.getStart(params.sourceFile),
    ).line + 1;
  const referencedNode = params.specifier.propertyName ?? params.specifier.name;
  const localTargetSymbol = params.checker.getExportSpecifierLocalTargetSymbol(
    params.specifier,
  );
  const resolvedSymbol = resolveReferencedSymbol(
    localTargetSymbol ?? params.checker.getSymbolAtLocation(referencedNode),
    params.checker,
  );
  const resolvedDefinitions = resolvedSymbol
    ? resolveDefinitionEntriesForSymbol({
        symbol: resolvedSymbol,
        definitionIndex: params.definitionIndex,
        filesByAbsolutePath: params.filesByAbsolutePath,
      })
    : [];
  const aliasedModuleExportDefinitions = resolveModuleExportDefinitionEntriesForAlias(
    {
      workspaceRoot: params.workspaceRoot,
      node: referencedNode,
      symbol:
        localTargetSymbol ?? params.checker.getSymbolAtLocation(referencedNode),
      definitionIndex: params.definitionIndex,
      filesByAbsolutePath: params.filesByAbsolutePath,
      filesByPath: params.filesByPath,
      workspaceFileSet: params.workspaceFileSet,
      compilerOptions: params.compilerOptions,
      moduleResolutionCache: params.moduleResolutionCache,
    },
  );
  const candidateDefinitions =
    resolvedDefinitions.length > 0
      ? resolvedDefinitions
      : aliasedModuleExportDefinitions;
  const existingSameFileDefinition = resolvedDefinitions.find(
    (definition) =>
      definition.path === params.file.path && definition.name === exportedName,
  );
  if (
    !params.statement.moduleSpecifier &&
    !params.specifier.propertyName &&
      existingSameFileDefinition
  ) {
    return null;
  }

  const isTypeOnlyExport =
    params.specifier.isTypeOnly || params.statement.isTypeOnly;
  const kind =
    candidateDefinitions[0]?.kind ??
    (isTypeOnlyExport ? "type" : null) ??
    inferJsTsDefinitionKindFromSymbolDeclarations(resolvedSymbol) ??
    "variable";

  return Object.freeze({
    name: exportedName,
    kind,
    path: params.file.path,
    line: exportedLine,
    family: params.ownerProject?.family ?? "js-ts",
    root: params.ownerProject?.root ?? null,
    signature: formatJsTsDefinitionSignature(params.statement, params.sourceFile),
  });
}

function createSyntheticNamespaceExportDefinition(params: {
  file: FileEntry;
  sourceFile: ts.SourceFile;
  statement: ts.ExportDeclaration;
  exportClause: ts.NamespaceExport;
  ownerProject: RepositoryProjectSignal | null;
}): RepositorySymbolDefinitionEntry {
  return Object.freeze({
    name: params.exportClause.name.text,
    kind: "namespace",
    path: params.file.path,
    line:
      params.sourceFile.getLineAndCharacterOfPosition(
        params.exportClause.name.getStart(params.sourceFile),
      ).line + 1,
    family: params.ownerProject?.family ?? "js-ts",
    root: params.ownerProject?.root ?? null,
    signature: formatJsTsDefinitionSignature(params.statement, params.sourceFile),
  });
}

function createSyntheticCommonJsExportDefinitionsForStatement(params: {
  file: FileEntry;
  sourceFile: ts.SourceFile;
  statement: ts.Statement;
  checker: ts.TypeChecker;
  definitionIndex: DefinitionIndex;
  filesByAbsolutePath: ReadonlyMap<string, FileEntry>;
  ownerProject: RepositoryProjectSignal | null;
}): readonly RepositorySymbolDefinitionEntry[] {
  if (
    !ts.isExpressionStatement(params.statement) ||
    !ts.isBinaryExpression(params.statement.expression) ||
    params.statement.expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken
  ) {
    return [];
  }

  const assignment = params.statement.expression;
  const namedExportDefinition =
    createSyntheticCommonJsNamedExportDefinitionFromAssignment({
      ...params,
      assignment,
    });
  if (namedExportDefinition) {
    return [namedExportDefinition];
  }

  if (
    !isCommonJsModuleExportsTarget(assignment.left) ||
    !ts.isObjectLiteralExpression(assignment.right)
  ) {
    return [];
  }

  const definitions: RepositorySymbolDefinitionEntry[] = [];
  for (const property of assignment.right.properties) {
    const definition = createSyntheticCommonJsObjectExportDefinition({
      ...params,
      statement: params.statement,
      property,
    });
    if (!definition) {
      continue;
    }

    definitions.push(definition);
  }

  return Object.freeze(definitions);
}

function createSyntheticCommonJsNamedExportDefinitionFromAssignment(params: {
  file: FileEntry;
  sourceFile: ts.SourceFile;
  statement: ts.Statement;
  assignment: ts.BinaryExpression;
  checker: ts.TypeChecker;
  definitionIndex: DefinitionIndex;
  filesByAbsolutePath: ReadonlyMap<string, FileEntry>;
  ownerProject: RepositoryProjectSignal | null;
}): RepositorySymbolDefinitionEntry | null {
  const target = getCommonJsNamedExportTarget(params.assignment.left, params.sourceFile);
  if (!target) {
    return null;
  }

  return createSyntheticCommonJsExportDefinition({
    file: params.file,
    sourceFile: params.sourceFile,
    signatureNode: params.statement,
    exportedName: target.name,
    exportedLine: target.line,
    checker: params.checker,
    definitionIndex: params.definitionIndex,
    filesByAbsolutePath: params.filesByAbsolutePath,
    ownerProject: params.ownerProject,
    valueExpression: params.assignment.right,
  });
}

function createSyntheticCommonJsObjectExportDefinition(params: {
  file: FileEntry;
  sourceFile: ts.SourceFile;
  statement: ts.Statement;
  property: ts.ObjectLiteralElementLike;
  checker: ts.TypeChecker;
  definitionIndex: DefinitionIndex;
  filesByAbsolutePath: ReadonlyMap<string, FileEntry>;
  ownerProject: RepositoryProjectSignal | null;
}): RepositorySymbolDefinitionEntry | null {
  if (ts.isShorthandPropertyAssignment(params.property)) {
    return createSyntheticCommonJsExportDefinition({
      file: params.file,
      sourceFile: params.sourceFile,
      signatureNode: params.property,
      exportedName: params.property.name.text,
      exportedLine: getJsTsNodeLine(params.property.name, params.sourceFile),
      checker: params.checker,
      definitionIndex: params.definitionIndex,
      filesByAbsolutePath: params.filesByAbsolutePath,
      ownerProject: params.ownerProject,
      valueSymbol: params.checker.getShorthandAssignmentValueSymbol(params.property),
    });
  }

  if (ts.isPropertyAssignment(params.property)) {
    const exportedName = getCommonJsPropertyNameText(
      params.property.name,
      params.sourceFile,
    );
    if (!exportedName) {
      return null;
    }

    return createSyntheticCommonJsExportDefinition({
      file: params.file,
      sourceFile: params.sourceFile,
      signatureNode: params.property,
      exportedName: exportedName.name,
      exportedLine: exportedName.line,
      checker: params.checker,
      definitionIndex: params.definitionIndex,
      filesByAbsolutePath: params.filesByAbsolutePath,
      ownerProject: params.ownerProject,
      valueExpression: params.property.initializer,
    });
  }

  if (ts.isMethodDeclaration(params.property)) {
    const exportedName = getCommonJsPropertyNameText(
      params.property.name,
      params.sourceFile,
    );
    if (!exportedName) {
      return null;
    }

    return createSyntheticCommonJsExportDefinition({
      file: params.file,
      sourceFile: params.sourceFile,
      signatureNode: params.property,
      exportedName: exportedName.name,
      exportedLine: exportedName.line,
      checker: params.checker,
      definitionIndex: params.definitionIndex,
      filesByAbsolutePath: params.filesByAbsolutePath,
      ownerProject: params.ownerProject,
      kindOverride: "function",
    });
  }

  return null;
}

function createSyntheticCommonJsExportDefinition(params: {
  file: FileEntry;
  sourceFile: ts.SourceFile;
  signatureNode: ts.Node;
  exportedName: string;
  exportedLine: number;
  checker: ts.TypeChecker;
  definitionIndex: DefinitionIndex;
  filesByAbsolutePath: ReadonlyMap<string, FileEntry>;
  ownerProject: RepositoryProjectSignal | null;
  valueExpression?: ts.Expression;
  valueSymbol?: ts.Symbol | null;
  kindOverride?: RepositorySymbolKind;
}): RepositorySymbolDefinitionEntry | null {
  if (
    hasConflictingSameFileDefinition(
      params.definitionIndex,
      params.file.path,
      params.exportedName,
      params.exportedLine,
    )
  ) {
    return null;
  }

  const resolvedSymbol =
    resolveReferencedSymbol(
      params.valueSymbol ??
        resolveCommonJsExportValueSymbol({
          expression: params.valueExpression,
          checker: params.checker,
        }),
      params.checker,
    ) ?? null;
  const resolvedDefinitions = resolvedSymbol
    ? resolveDefinitionEntriesForSymbol({
        symbol: resolvedSymbol,
        definitionIndex: params.definitionIndex,
        filesByAbsolutePath: params.filesByAbsolutePath,
      })
    : [];
  const kind =
    params.kindOverride ??
    resolvedDefinitions[0]?.kind ??
    inferJsTsDefinitionKindFromSymbolDeclarations(resolvedSymbol) ??
    (params.valueExpression
      ? inferCommonJsExportExpressionKind(params.valueExpression)
      : null) ??
    "variable";

  return Object.freeze({
    name: params.exportedName,
    kind,
    path: params.file.path,
    line: params.exportedLine,
    family: params.ownerProject?.family ?? "js-ts",
    root: params.ownerProject?.root ?? null,
    signature: formatJsTsDefinitionSignature(
      params.signatureNode,
      params.sourceFile,
    ),
  });
}

function getCommonJsNamedExportTarget(
  expression: ts.Expression,
  sourceFile: ts.SourceFile,
): { name: string; line: number } | null {
  if (
    ts.isPropertyAccessExpression(expression) &&
    (isCommonJsExportsTarget(expression.expression) ||
      isCommonJsModuleExportsMemberTarget(expression.expression))
  ) {
    return {
      name: expression.name.text,
      line: getJsTsNodeLine(expression.name, sourceFile),
    };
  }

  if (
    ts.isElementAccessExpression(expression) &&
    expression.argumentExpression &&
    ts.isStringLiteralLike(expression.argumentExpression) &&
    (isCommonJsExportsTarget(expression.expression) ||
      isCommonJsModuleExportsMemberTarget(expression.expression))
  ) {
    return {
      name: expression.argumentExpression.text,
      line: getJsTsNodeLine(expression.argumentExpression, sourceFile),
    };
  }

  return null;
}

function getCommonJsPropertyNameText(
  name: ts.PropertyName,
  sourceFile: ts.SourceFile,
): { name: string; line: number } | null {
  if (
    ts.isIdentifier(name) ||
    ts.isStringLiteralLike(name) ||
    ts.isNumericLiteral(name)
  ) {
    return {
      name: name.text,
      line: getJsTsNodeLine(name, sourceFile),
    };
  }

  if (
    ts.isComputedPropertyName(name) &&
    ts.isStringLiteralLike(name.expression)
  ) {
    return {
      name: name.expression.text,
      line: getJsTsNodeLine(name.expression, sourceFile),
    };
  }

  return null;
}

function resolveCommonJsExportValueSymbol(params: {
  expression: ts.Expression | undefined;
  checker: ts.TypeChecker;
}): ts.Symbol | undefined {
  if (!params.expression) {
    return undefined;
  }

  const expression = unwrapJsTsValueExpression(params.expression);
  if (ts.isIdentifier(expression) || ts.isStringLiteralLike(expression)) {
    return params.checker.getSymbolAtLocation(expression);
  }

  if (ts.isPropertyAccessExpression(expression)) {
    return params.checker.getSymbolAtLocation(expression.name);
  }

  if (
    ts.isElementAccessExpression(expression) &&
    expression.argumentExpression &&
    ts.isStringLiteralLike(expression.argumentExpression)
  ) {
    return params.checker.getSymbolAtLocation(expression.argumentExpression);
  }

  return params.checker.getSymbolAtLocation(expression);
}

function inferCommonJsExportExpressionKind(
  expression: ts.Expression,
): RepositorySymbolKind | null {
  const unwrapped = unwrapJsTsValueExpression(expression);
  if (ts.isArrowFunction(unwrapped) || ts.isFunctionExpression(unwrapped)) {
    return "function";
  }
  if (ts.isClassExpression(unwrapped)) {
    return "class";
  }

  return null;
}

function unwrapJsTsValueExpression(expression: ts.Expression): ts.Expression {
  let current = expression;

  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isTypeAssertionExpression(current)
  ) {
    current = current.expression;
  }

  return current;
}

function isCommonJsExportsTarget(expression: ts.Expression): boolean {
  return ts.isIdentifier(expression) && expression.text === "exports";
}

function isCommonJsModuleExportsTarget(expression: ts.Expression): boolean {
  const current = unwrapJsTsValueExpression(expression);
  return (
    ts.isPropertyAccessExpression(current) &&
    isCommonJsExportsTarget(current.name) &&
    ts.isIdentifier(current.expression) &&
    current.expression.text === "module"
  );
}

function isCommonJsModuleExportsMemberTarget(expression: ts.Expression): boolean {
  return isCommonJsModuleExportsTarget(expression);
}

function getJsTsNodeLine(node: ts.Node, sourceFile: ts.SourceFile): number {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

function resolveStarExportDefinitionSeeds(params: {
  workspaceRoot: string;
  sourceFile: ts.SourceFile;
  statement: ts.ExportDeclaration;
  checker: ts.TypeChecker;
  program: ts.Program;
  definitionIndex: DefinitionIndex;
  filesByAbsolutePath: ReadonlyMap<string, FileEntry>;
  filesByPath: ReadonlyMap<string, FileEntry>;
  workspaceFileSet: ReadonlySet<string>;
  compilerOptions: ts.CompilerOptions;
  moduleResolutionCache: ts.ModuleResolutionCache;
}): readonly {
  exportedName: string;
  definitions: readonly RepositorySymbolDefinitionEntry[];
}[] {
  const moduleSymbol = resolveModuleSymbolForExportDeclaration(params);
  if (!moduleSymbol) {
    return [];
  }

  const seeds: {
    exportedName: string;
    definitions: readonly RepositorySymbolDefinitionEntry[];
  }[] = [];
  const seen = new Set<string>();

  for (const exportSymbol of params.checker.getExportsOfModule(moduleSymbol)) {
    const exportedName = exportSymbol.getName();
    if (exportedName === "default") {
      continue;
    }

    const resolvedSymbol =
      resolveReferencedSymbol(exportSymbol, params.checker) ?? exportSymbol;
    const definitions = resolveDefinitionEntriesForSymbol({
      symbol: resolvedSymbol,
      definitionIndex: params.definitionIndex,
      filesByAbsolutePath: params.filesByAbsolutePath,
    });
    if (definitions.length === 0) {
      continue;
    }

    const key = `${params.sourceFile.fileName}:${params.statement.pos}:${exportedName}`;
    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    seeds.push(
      Object.freeze({
        exportedName,
        definitions,
      }),
    );
  }

  return Object.freeze(seeds);
}

function resolveModuleSymbolForExportDeclaration(params: {
  workspaceRoot: string;
  sourceFile: ts.SourceFile;
  statement: ts.ExportDeclaration;
  checker: ts.TypeChecker;
  program: ts.Program;
  filesByAbsolutePath: ReadonlyMap<string, FileEntry>;
  filesByPath: ReadonlyMap<string, FileEntry>;
  workspaceFileSet: ReadonlySet<string>;
  compilerOptions: ts.CompilerOptions;
  moduleResolutionCache: ts.ModuleResolutionCache;
}): ts.Symbol | null {
  if (
    !params.statement.moduleSpecifier ||
    !ts.isStringLiteralLike(params.statement.moduleSpecifier)
  ) {
    return null;
  }

  const resolvedFile = resolveJsTsModuleLookupFile({
    workspaceRoot: params.workspaceRoot,
    moduleSpecifier: params.statement.moduleSpecifier.text,
    containingFile: params.sourceFile.fileName,
    filesByAbsolutePath: params.filesByAbsolutePath,
    filesByPath: params.filesByPath,
    workspaceFileSet: params.workspaceFileSet,
    compilerOptions: params.compilerOptions,
    moduleResolutionCache: params.moduleResolutionCache,
  });
  if (!resolvedFile) {
    return null;
  }

  const moduleSourceFile = params.program.getSourceFile(
    resolvedFile.absolutePath,
  );
  if (!moduleSourceFile) {
    return null;
  }

  return (
    params.checker.getSymbolAtLocation(moduleSourceFile) ?? null
  );
}

function hasConflictingSameFileDefinition(
  definitionIndex: DefinitionIndex,
  filePath: string,
  exportedName: string,
  line: number,
): boolean {
  const sameFileDefinitions =
    definitionIndex.byPathName.get(
      createPathNameKey({
        path: filePath,
        name: exportedName,
      }),
    ) ?? [];

  return sameFileDefinitions.some((definition) => definition.line !== line);
}

function inferJsTsDefinitionKindFromSymbolDeclarations(
  symbol: ts.Symbol | null,
): RepositorySymbolKind | null {
  if (!symbol) {
    return null;
  }

  for (const declaration of symbol.getDeclarations() ?? []) {
    const kind = inferJsTsDefinitionKind(declaration);
    if (kind) {
      return kind;
    }
  }

  return null;
}

function formatJsTsDefinitionSignature(
  node: ts.Node,
  sourceFile: ts.SourceFile,
): string {
  const raw = node.getText(sourceFile).trim().replace(/\s+/g, " ");
  return raw.length > 240 ? `${raw.slice(0, 237)}...` : raw;
}

function resolveDefinitionEntryForDeclaration(params: {
  declaration: ts.Declaration;
  definitionIndex: DefinitionIndex;
  filesByAbsolutePath: ReadonlyMap<string, FileEntry>;
}): RepositorySymbolDefinitionEntry | null {
  const sourceFile = params.declaration.getSourceFile();
  const file = params.filesByAbsolutePath.get(
    normalizeAbsolutePath(sourceFile.fileName),
  );
  if (!file) {
    return null;
  }

  const nameNode = getSupportedDeclarationName(params.declaration);
  if (!nameNode) {
    return null;
  }

  const kind = inferJsTsDefinitionKind(params.declaration);
  if (!kind) {
    return null;
  }

  const line =
    sourceFile.getLineAndCharacterOfPosition(nameNode.getStart(sourceFile)).line +
    1;
  const lookup = {
    path: file.path,
    line,
    name: getDeclarationNameText(nameNode, sourceFile),
    kind,
  };
  const exactMatch = params.definitionIndex.byFullKey.get(
    createDefinitionLookupKey(lookup),
  );
  if (exactMatch) {
    return exactMatch;
  }

  const lineMatches =
    params.definitionIndex.byPathLineName.get(createPathLineNameKey(lookup)) ?? [];
  if (lineMatches.length === 1) {
    return lineMatches[0] ?? null;
  }

  return lineMatches.find((definition) => definition.kind === kind) ?? null;
}

function resolveSyntheticExportDefinitionEntriesForNode(params: {
  node: ts.Identifier | ts.StringLiteral;
  definitionIndex: DefinitionIndex;
  filesByAbsolutePath: ReadonlyMap<string, FileEntry>;
}): readonly RepositorySymbolDefinitionEntry[] {
  const parent = params.node.parent;
  if (
    !(
      (ts.isExportSpecifier(parent) && parent.name === params.node) ||
      (ts.isNamespaceExport(parent) && parent.name === params.node)
    )
  ) {
    return [];
  }

  const sourceFile = params.node.getSourceFile();
  const file = params.filesByAbsolutePath.get(
    normalizeAbsolutePath(sourceFile.fileName),
  );
  if (!file) {
    return [];
  }

  const line =
    sourceFile.getLineAndCharacterOfPosition(params.node.getStart(sourceFile)).line +
    1;
  return (
    params.definitionIndex.byPathLineName.get(
      createPathLineNameKey({
        path: file.path,
        line,
        name: params.node.text,
      }),
    ) ?? []
  );
}

function resolveModuleExportDefinitionEntriesForAlias(params: {
  workspaceRoot: string;
  node: ts.Identifier | ts.StringLiteral;
  symbol: ts.Symbol | undefined;
  definitionIndex: DefinitionIndex;
  filesByAbsolutePath: ReadonlyMap<string, FileEntry>;
  filesByPath: ReadonlyMap<string, FileEntry>;
  workspaceFileSet: ReadonlySet<string>;
  compilerOptions: ts.CompilerOptions;
  moduleResolutionCache: ts.ModuleResolutionCache;
}): readonly RepositorySymbolDefinitionEntry[] {
  const moduleLookup = getJsTsModuleExportLookup({
    node: params.node,
    symbol: params.symbol,
  });
  if (!moduleLookup) {
    return [];
  }

  const file = resolveJsTsModuleLookupFile({
    workspaceRoot: params.workspaceRoot,
    moduleSpecifier: moduleLookup.moduleSpecifier,
    containingFile: moduleLookup.containingFile,
    filesByAbsolutePath: params.filesByAbsolutePath,
    filesByPath: params.filesByPath,
    workspaceFileSet: params.workspaceFileSet,
    compilerOptions: params.compilerOptions,
    moduleResolutionCache: params.moduleResolutionCache,
  });
  if (!file) {
    return [];
  }

  return (
    params.definitionIndex.byPathName.get(
      createPathNameKey({
        path: file.path,
        name: moduleLookup.exportedName,
      }),
    ) ?? []
  );
}

function resolveJsTsModuleLookupFile(params: {
  workspaceRoot: string;
  moduleSpecifier: string;
  containingFile: string;
  filesByAbsolutePath: ReadonlyMap<string, FileEntry>;
  filesByPath: ReadonlyMap<string, FileEntry>;
  workspaceFileSet: ReadonlySet<string>;
  compilerOptions: ts.CompilerOptions;
  moduleResolutionCache: ts.ModuleResolutionCache;
}): FileEntry | null {
  const resolvedModule = ts.resolveModuleName(
    params.moduleSpecifier,
    params.containingFile,
    params.compilerOptions,
    ts.sys,
    params.moduleResolutionCache,
  ).resolvedModule;
  if (resolvedModule) {
    const resolvedFile = params.filesByAbsolutePath.get(
      normalizeAbsolutePath(resolvedModule.resolvedFileName),
    );
    if (resolvedFile) {
      return resolvedFile;
    }
  }

  const containingWorkspaceFile = params.filesByAbsolutePath.get(
    normalizeAbsolutePath(params.containingFile),
  );
  if (!containingWorkspaceFile) {
    return null;
  }

  const fallbackPath = resolveLocalDependencyPath({
    workspaceRoot: params.workspaceRoot,
    fromPath: containingWorkspaceFile.path,
    specifier: params.moduleSpecifier,
    fileSet: new Set(params.workspaceFileSet),
  });
  if (!fallbackPath) {
    return null;
  }

  return params.filesByPath.get(fallbackPath) ?? null;
}

function getJsTsModuleExportLookup(params: {
  node: ts.Identifier | ts.StringLiteral;
  symbol: ts.Symbol | undefined;
}): {
  moduleSpecifier: string;
  containingFile: string;
  exportedName: string;
} | null {
  const fromNode = getJsTsModuleExportLookupFromNode(params.node);
  if (fromNode) {
    return fromNode;
  }

  return getJsTsModuleExportLookupFromSymbol(params.symbol);
}

function getJsTsModuleExportLookupFromNode(
  node: ts.Identifier | ts.StringLiteral,
): {
  moduleSpecifier: string;
  containingFile: string;
  exportedName: string;
} | null {
  const parent = node.parent;

  if (
    ts.isImportClause(parent) &&
    parent.name === node &&
    ts.isImportDeclaration(parent.parent) &&
    ts.isStringLiteralLike(parent.parent.moduleSpecifier)
  ) {
    return {
      moduleSpecifier: parent.parent.moduleSpecifier.text,
      containingFile: node.getSourceFile().fileName,
      exportedName: "default",
    };
  }

  if (
    ts.isImportSpecifier(parent) &&
    (parent.name === node || parent.propertyName === node) &&
    ts.isNamedImports(parent.parent) &&
    ts.isImportClause(parent.parent.parent) &&
    ts.isImportDeclaration(parent.parent.parent.parent) &&
    ts.isStringLiteralLike(parent.parent.parent.parent.moduleSpecifier)
  ) {
    return {
      moduleSpecifier: parent.parent.parent.parent.moduleSpecifier.text,
      containingFile: node.getSourceFile().fileName,
      exportedName: parent.propertyName?.text ?? parent.name.text,
    };
  }

  if (
    ts.isExportSpecifier(parent) &&
    (parent.propertyName === node ||
      (!parent.propertyName && parent.name === node)) &&
    ts.isNamedExports(parent.parent) &&
    ts.isExportDeclaration(parent.parent.parent) &&
    parent.parent.parent.moduleSpecifier &&
    ts.isStringLiteralLike(parent.parent.parent.moduleSpecifier)
  ) {
    return {
      moduleSpecifier: parent.parent.parent.moduleSpecifier.text,
      containingFile: node.getSourceFile().fileName,
      exportedName: parent.propertyName?.text ?? parent.name.text,
    };
  }

  return null;
}

function getJsTsModuleExportLookupFromSymbol(
  symbol: ts.Symbol | undefined,
): {
  moduleSpecifier: string;
  containingFile: string;
  exportedName: string;
} | null {
  if (!symbol || (symbol.flags & ts.SymbolFlags.Alias) === 0) {
    return null;
  }

  for (const declaration of symbol.declarations ?? []) {
    if (
      ts.isImportClause(declaration) &&
      declaration.name &&
      ts.isImportDeclaration(declaration.parent) &&
      ts.isStringLiteralLike(declaration.parent.moduleSpecifier)
    ) {
      return {
        moduleSpecifier: declaration.parent.moduleSpecifier.text,
        containingFile: declaration.getSourceFile().fileName,
        exportedName: "default",
      };
    }

    if (
      ts.isImportSpecifier(declaration) &&
      ts.isNamedImports(declaration.parent) &&
      ts.isImportClause(declaration.parent.parent) &&
      ts.isImportDeclaration(declaration.parent.parent.parent) &&
      ts.isStringLiteralLike(declaration.parent.parent.parent.moduleSpecifier)
    ) {
      return {
        moduleSpecifier: declaration.parent.parent.parent.moduleSpecifier.text,
        containingFile: declaration.getSourceFile().fileName,
        exportedName: declaration.propertyName?.text ?? declaration.name.text,
      };
    }
  }

  return null;
}

function getSupportedDeclarationName(
  declaration: ts.Declaration,
): SupportedDeclarationName | null {
  if (
    ts.isFunctionDeclaration(declaration) ||
    ts.isClassDeclaration(declaration) ||
    ts.isInterfaceDeclaration(declaration) ||
    ts.isTypeAliasDeclaration(declaration) ||
    ts.isEnumDeclaration(declaration)
  ) {
    return declaration.name && ts.isIdentifier(declaration.name)
      ? declaration.name
      : null;
  }

  if (ts.isVariableDeclaration(declaration)) {
    return ts.isIdentifier(declaration.name) ? declaration.name : null;
  }

  if (ts.isBindingElement(declaration)) {
    return ts.isIdentifier(declaration.name) ? declaration.name : null;
  }

  if (ts.isModuleDeclaration(declaration)) {
    return ts.isIdentifier(declaration.name) || ts.isStringLiteral(declaration.name)
      ? declaration.name
      : null;
  }

  return null;
}

function getDeclarationNameText(
  name: SupportedDeclarationName,
  sourceFile: ts.SourceFile,
): string {
  return ts.isIdentifier(name) ? name.text : name.getText(sourceFile);
}

function getModuleExportNameText(
  name: ts.ModuleExportName,
  sourceFile: ts.SourceFile,
): string {
  return ts.isIdentifier(name) ? name.text : name.getText(sourceFile);
}

function inferJsTsDefinitionKind(
  declaration: ts.Declaration,
): RepositorySymbolKind | null {
  if (ts.isFunctionDeclaration(declaration)) {
    return "function";
  }
  if (ts.isClassDeclaration(declaration)) {
    return "class";
  }
  if (ts.isInterfaceDeclaration(declaration)) {
    return "interface";
  }
  if (ts.isTypeAliasDeclaration(declaration)) {
    return "type";
  }
  if (ts.isEnumDeclaration(declaration)) {
    return "enum";
  }
  if (ts.isModuleDeclaration(declaration)) {
    return ts.isStringLiteral(declaration.name) ? "module" : "namespace";
  }
  if (ts.isVariableDeclaration(declaration)) {
    return inferJsTsVariableDefinitionKind(declaration);
  }
  if (ts.isBindingElement(declaration)) {
    const containingVariableDeclaration =
      getContainingJsTsVariableDeclaration(declaration);
    return containingVariableDeclaration
      ? inferJsTsVariableDefinitionKind(containingVariableDeclaration)
      : null;
  }

  return null;
}

function inferJsTsVariableDefinitionKind(
  declaration: ts.VariableDeclaration,
): RepositorySymbolKind {
  if (
    declaration.initializer &&
    (ts.isArrowFunction(declaration.initializer) ||
      ts.isFunctionExpression(declaration.initializer))
  ) {
    return "function";
  }

  if (declaration.initializer && ts.isClassExpression(declaration.initializer)) {
    return "class";
  }

  const declarationList = declaration.parent;
  if (
    ts.isVariableDeclarationList(declarationList) &&
    (declarationList.flags & ts.NodeFlags.Const) !== 0
  ) {
    return "const";
  }

  return "variable";
}

function getContainingJsTsVariableDeclaration(
  declaration: ts.BindingElement,
): ts.VariableDeclaration | null {
  const bindingPattern = declaration.parent;
  if (
    !ts.isArrayBindingPattern(bindingPattern) &&
    !ts.isObjectBindingPattern(bindingPattern)
  ) {
    return null;
  }

  return ts.isVariableDeclaration(bindingPattern.parent)
    ? bindingPattern.parent
    : null;
}

function isJsTsDefinitionNameNode(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (!parent) {
    return false;
  }

  if (
    (ts.isFunctionDeclaration(parent) ||
      ts.isFunctionExpression(parent) ||
      ts.isClassDeclaration(parent) ||
      ts.isClassExpression(parent) ||
      ts.isInterfaceDeclaration(parent) ||
      ts.isTypeAliasDeclaration(parent) ||
      ts.isEnumDeclaration(parent) ||
      ts.isVariableDeclaration(parent) ||
      ts.isBindingElement(parent) ||
      ts.isModuleDeclaration(parent)) &&
    parent.name === node
  ) {
    return true;
  }

  return false;
}

function isJsTsImportAliasBindingNameNode(node: ts.Identifier): boolean {
  const parent = node.parent;
  return ts.isImportSpecifier(parent) && parent.propertyName !== undefined && parent.name === node;
}

function classifyJsTsReferenceUsage(
  node: ts.Identifier,
): RepositorySymbolReferenceUsageKind {
  if (isTypeOnlyImportOrExportReference(node)) {
    return "type";
  }

  if (isImportReference(node)) {
    return "import";
  }

  if (isExportReference(node)) {
    return "export";
  }

  if (isJsxReference(node)) {
    return "jsx";
  }

  if (isConstructReference(node)) {
    return "new";
  }

  if (isCallReference(node)) {
    return "call";
  }

  const heritageUsage = getHeritageReferenceUsage(node);
  if (heritageUsage) {
    return heritageUsage;
  }

  if (isTypeReference(node)) {
    return "type";
  }

  if (isWriteReference(node)) {
    return "write";
  }

  return "read";
}

function isTypeOnlyImportOrExportReference(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (!parent) {
    return false;
  }

  if (
    ts.isImportSpecifier(parent) &&
    (parent.isTypeOnly ||
      (ts.isNamedImports(parent.parent) &&
        ts.isImportClause(parent.parent.parent) &&
        parent.parent.parent.isTypeOnly))
  ) {
    return true;
  }

  if (
    ts.isExportSpecifier(parent) &&
    (parent.isTypeOnly ||
      (ts.isNamedExports(parent.parent) &&
        ts.isExportDeclaration(parent.parent.parent) &&
        parent.parent.parent.isTypeOnly))
  ) {
    return true;
  }

  if (
    ts.isImportClause(parent) &&
    parent.name === node &&
    parent.isTypeOnly
  ) {
    return true;
  }

  if (
    ts.isNamespaceImport(parent) &&
    parent.name === node
  ) {
    const importClause = parent.parent;
    return ts.isImportClause(importClause) && importClause.isTypeOnly;
  }

  return false;
}

function isImportReference(node: ts.Identifier): boolean {
  const parent = node.parent;
  return (
    ts.isImportSpecifier(parent) ||
    (ts.isImportClause(parent) && parent.name === node) ||
    (ts.isNamespaceImport(parent) && parent.name === node) ||
    (ts.isImportEqualsDeclaration(parent) && parent.name === node)
  );
}

function isExportReference(node: ts.Identifier): boolean {
  const parent = node.parent;
  return (
    ts.isExportSpecifier(parent) ||
    (ts.isNamespaceExport(parent) && parent.name === node) ||
    (ts.isExportAssignment(parent) && parent.expression === node)
  );
}

function isCallReference(node: ts.Identifier): boolean {
  const expression = getPropertyAccessReferenceSubject(node);
  return !!expression.parent &&
    ts.isCallExpression(expression.parent) &&
    expression.parent.expression === expression;
}

function isConstructReference(node: ts.Identifier): boolean {
  const expression = getPropertyAccessReferenceSubject(node);
  return !!expression.parent &&
    ts.isNewExpression(expression.parent) &&
    expression.parent.expression === expression;
}

function isJsxReference(node: ts.Identifier): boolean {
  const expression = getPropertyAccessReferenceSubject(node);
  return !!expression.parent &&
    ts.isJsxOpeningLikeElement(expression.parent) &&
    expression.parent.tagName === expression;
}

function getHeritageReferenceUsage(
  node: ts.Identifier,
): Extract<
  RepositorySymbolReferenceUsageKind,
  "extends" | "implements"
> | null {
  const expression = getPropertyAccessReferenceSubject(node);
  if (
    !expression.parent ||
    !ts.isExpressionWithTypeArguments(expression.parent) ||
    expression.parent.expression !== expression ||
    !ts.isHeritageClause(expression.parent.parent)
  ) {
    return null;
  }

  switch (expression.parent.parent.token) {
    case ts.SyntaxKind.ExtendsKeyword:
      return "extends";
    case ts.SyntaxKind.ImplementsKeyword:
      return "implements";
    default:
      return null;
  }
}

function isTypeReference(node: ts.Identifier): boolean {
  const typeSubject = getQualifiedTypeReferenceSubject(node);
  if (!typeSubject.parent) {
    return false;
  }

  return (
    (ts.isTypeReferenceNode(typeSubject.parent) &&
      typeSubject.parent.typeName === typeSubject) ||
    (ts.isTypeQueryNode(typeSubject.parent) &&
      typeSubject.parent.exprName === typeSubject) ||
    (ts.isExpressionWithTypeArguments(typeSubject.parent) &&
      typeSubject.parent.expression === typeSubject &&
      !ts.isHeritageClause(typeSubject.parent.parent))
  );
}

function isWriteReference(node: ts.Identifier): boolean {
  return getJsTsReferenceAccessKind(node) !== "read";
}

function isCommonJsExportTargetReferenceNode(node: ts.Identifier): boolean {
  const subject = getPropertyAccessReferenceSubject(node);
  const parent = subject.parent;
  if (
    !parent ||
    !ts.isBinaryExpression(parent) ||
    parent.left !== subject ||
    !isJsTsAssignmentOperator(parent.operatorToken.kind)
  ) {
    return false;
  }

  return (
    isCommonJsModuleExportsTarget(subject) ||
    getCommonJsNamedExportTarget(subject, node.getSourceFile()) !== null
  );
}

type JsTsReferenceAccessKind = "read" | "write" | "readwrite";

function getJsTsReferenceAccessKind(node: ts.Node): JsTsReferenceAccessKind {
  const parent = node.parent;
  if (!parent) {
    return "read";
  }

  switch (parent.kind) {
    case ts.SyntaxKind.ParenthesizedExpression:
      return getJsTsReferenceAccessKind(parent);
    case ts.SyntaxKind.PrefixUnaryExpression:
    case ts.SyntaxKind.PostfixUnaryExpression: {
      const operator = (
        parent as ts.PrefixUnaryExpression | ts.PostfixUnaryExpression
      ).operator;
      return operator === ts.SyntaxKind.PlusPlusToken ||
        operator === ts.SyntaxKind.MinusMinusToken
        ? "readwrite"
        : "read";
    }
    case ts.SyntaxKind.BinaryExpression: {
      const binaryExpression = parent as ts.BinaryExpression;
      if (
        binaryExpression.left !== node ||
        !isJsTsAssignmentOperator(binaryExpression.operatorToken.kind)
      ) {
        return "read";
      }

      return binaryExpression.operatorToken.kind === ts.SyntaxKind.EqualsToken
        ? "write"
        : "readwrite";
    }
    case ts.SyntaxKind.PropertyAccessExpression: {
      const propertyAccess = parent as ts.PropertyAccessExpression;
      return propertyAccess.name === node
        ? getJsTsReferenceAccessKind(propertyAccess)
        : "read";
    }
    case ts.SyntaxKind.PropertyAssignment: {
      const propertyAssignment = parent as ts.PropertyAssignment;
      const parentAccess = getJsTsReferenceAccessKind(propertyAssignment.parent);
      return node === propertyAssignment.name
        ? reverseJsTsReferenceAccessKind(parentAccess)
        : parentAccess;
    }
    case ts.SyntaxKind.ShorthandPropertyAssignment: {
      const shorthandPropertyAssignment =
        parent as ts.ShorthandPropertyAssignment;
      return node === shorthandPropertyAssignment.objectAssignmentInitializer
        ? "read"
        : getJsTsReferenceAccessKind(shorthandPropertyAssignment.parent);
    }
    case ts.SyntaxKind.ObjectLiteralExpression:
    case ts.SyntaxKind.ArrayLiteralExpression:
      return getJsTsReferenceAccessKind(parent);
    case ts.SyntaxKind.ForInStatement:
    case ts.SyntaxKind.ForOfStatement: {
      const statement = parent as ts.ForInOrOfStatement;
      return statement.initializer === node ? "write" : "read";
    }
    default:
      return "read";
  }
}

function reverseJsTsReferenceAccessKind(
  accessKind: JsTsReferenceAccessKind,
): JsTsReferenceAccessKind {
  switch (accessKind) {
    case "read":
      return "write";
    case "write":
      return "read";
    default:
      return accessKind;
  }
}

function isJsTsAssignmentOperator(kind: ts.SyntaxKind): boolean {
  return (
    kind === ts.SyntaxKind.EqualsToken ||
    kind === ts.SyntaxKind.PlusEqualsToken ||
    kind === ts.SyntaxKind.MinusEqualsToken ||
    kind === ts.SyntaxKind.AsteriskEqualsToken ||
    kind === ts.SyntaxKind.AsteriskAsteriskEqualsToken ||
    kind === ts.SyntaxKind.SlashEqualsToken ||
    kind === ts.SyntaxKind.PercentEqualsToken ||
    kind === ts.SyntaxKind.LessThanLessThanEqualsToken ||
    kind === ts.SyntaxKind.GreaterThanGreaterThanEqualsToken ||
    kind === ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken ||
    kind === ts.SyntaxKind.AmpersandEqualsToken ||
    kind === ts.SyntaxKind.BarEqualsToken ||
    kind === ts.SyntaxKind.CaretEqualsToken ||
    kind === ts.SyntaxKind.BarBarEqualsToken ||
    kind === ts.SyntaxKind.AmpersandAmpersandEqualsToken ||
    kind === ts.SyntaxKind.QuestionQuestionEqualsToken
  );
}

function getQualifiedTypeReferenceSubject(
  node: ts.Identifier,
): ts.Identifier | ts.QualifiedName {
  let current: ts.Node = node;
  while (
    current.parent &&
    ts.isQualifiedName(current.parent) &&
    (current.parent.left === current || current.parent.right === current)
  ) {
    current = current.parent;
  }

  return current as ts.Identifier | ts.QualifiedName;
}

function getPropertyAccessReferenceSubject(
  node: ts.Identifier,
): ts.Identifier | ts.PropertyAccessExpression {
  let current: ts.Node = node;
  while (
    current.parent &&
    ts.isPropertyAccessExpression(current.parent) &&
    (current.parent.expression === current || current.parent.name === current)
  ) {
    current = current.parent;
  }

  return current as ts.Identifier | ts.PropertyAccessExpression;
}

function normalizeAbsolutePath(filePath: string): string {
  const normalized = path.resolve(filePath).replace(/\\/g, "/");
  return ts.sys.useCaseSensitiveFileNames ? normalized : normalized.toLowerCase();
}

function createDefinitionLookupKey(definition: {
  path: string;
  line: number;
  name: string;
  kind: RepositorySymbolKind;
}): string {
  return `${definition.path}:${definition.line}:${definition.kind}:${definition.name}`;
}

function createPathLineNameKey(definition: {
  path: string;
  line: number;
  name: string;
}): string {
  return `${definition.path}:${definition.line}:${definition.name}`;
}

function createPathNameKey(definition: {
  path: string;
  name: string;
}): string {
  return `${definition.path}:${definition.name}`;
}

function createReferenceEdgeKey(params: {
  definition: {
    path: string;
    line: number;
    kind: RepositorySymbolKind;
    name: string;
  };
  referencePath: string;
  referenceLine: number;
  referenceColumn: number;
}): string {
  return [
    createDefinitionLookupKey(params.definition),
    params.referencePath,
    params.referenceLine,
    params.referenceColumn,
  ].join("::");
}

function compareReferenceEdges(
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

  return left.referenceColumn - right.referenceColumn;
}

function compareSyntheticDefinitions(
  left: RepositorySymbolDefinitionEntry,
  right: RepositorySymbolDefinitionEntry,
): number {
  const pathDifference = left.path.localeCompare(right.path);
  if (pathDifference !== 0) {
    return pathDifference;
  }

  const lineDifference = left.line - right.line;
  if (lineDifference !== 0) {
    return lineDifference;
  }

  const kindDifference = left.kind.localeCompare(right.kind);
  if (kindDifference !== 0) {
    return kindDifference;
  }

  return left.name.localeCompare(right.name);
}
