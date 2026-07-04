import { readFile } from "node:fs/promises";
import ts from "typescript";
import type {
  FileEntry,
  RepositoryProjectFamily,
  RepositoryProjectSignal,
  RepositorySymbolDefinitionEntry,
} from "./types.js";
import type {
  GetRepositorySymbolDefinitionsRequest,
  RepositorySymbolDefinition,
  RepositorySymbolDefinitions,
  RepositorySymbolKind,
} from "./repositoryContextTypes.js";
import { toWorkspaceRelativePath } from "./repositoryPathUtils.js";
import {
  getRepositoryProjectRootsBySpecificity,
  resolveRepositoryOwnerProject,
} from "./repositoryProjectModel.js";

type SymbolDefinitionMatch = {
  kind: RepositorySymbolKind;
  name: string;
  signature: string;
};

type SymbolPattern = {
  kind: RepositorySymbolKind;
  regex: RegExp;
};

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
const PYTHON_EXTENSIONS = new Set([".py"]);
const JAVA_EXTENSIONS = new Set([".java"]);
const GO_EXTENSIONS = new Set([".go"]);
const RUST_EXTENSIONS = new Set([".rs"]);

const SYMBOL_PATTERNS: ReadonlyMap<
  RepositoryProjectFamily,
  readonly SymbolPattern[]
> = new Map([
  [
    "js-ts",
    [
      {
        kind: "function",
        regex:
          /^(?:export\s+)?(?:declare\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/,
      },
      {
        kind: "function",
        regex:
          /^(?:export\s+)?(?:declare\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::\s*[^=]+)?\s*=\s*(?:async\s+)?function(?:\s*\*)?\b/,
      },
      {
        kind: "function",
        regex:
          /^(?:export\s+)?(?:declare\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::\s*[^=]+)?\s*=\s*(?:async\s+)?(?:<[^>]+>\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::\s*[^=]+)?=>/,
      },
      {
        kind: "class",
        regex:
          /^(?:export\s+)?(?:declare\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)\b/,
      },
      {
        kind: "interface",
        regex: /^(?:export\s+)?(?:declare\s+)?interface\s+([A-Za-z_$][\w$]*)\b/,
      },
      {
        kind: "type",
        regex: /^(?:export\s+)?(?:declare\s+)?type\s+([A-Za-z_$][\w$]*)\b/,
      },
      {
        kind: "enum",
        regex: /^(?:export\s+)?(?:declare\s+)?enum\s+([A-Za-z_$][\w$]*)\b/,
      },
      {
        kind: "global",
        regex: /^declare\s+(global)\b/,
      },
      {
        kind: "namespace",
        regex: /^(?:export\s+)?(?:declare\s+)?namespace\s+([A-Za-z_$][\w$]*)\b/,
      },
      {
        kind: "module",
        regex:
          /^(?:export\s+)?(?:declare\s+)?module\s+((?:[A-Za-z_$][\w$]*)|(?:"[^"]+")|(?:'[^']+'))/,
      },
      {
        kind: "const",
        regex:
          /^(?:export\s+)?(?:declare\s+)?const\s+([A-Za-z_$][\w$]*)\b/,
      },
      {
        kind: "variable",
        regex:
          /^(?:export\s+)?(?:declare\s+)?(?:let|var)\s+([A-Za-z_$][\w$]*)\b/,
      },
    ],
  ],
  [
    "python",
    [
      {
        kind: "function",
        regex: /^async\s+def\s+([A-Za-z_][\w]*)\s*\(/,
      },
      {
        kind: "function",
        regex: /^def\s+([A-Za-z_][\w]*)\s*\(/,
      },
      {
        kind: "class",
        regex: /^class\s+([A-Za-z_][\w]*)\b(?:\(|:)/,
      },
      {
        kind: "variable",
        regex: /^([A-Za-z_][\w]*)\s*:\s*[^=]+=/,
      },
      {
        kind: "variable",
        regex: /^([A-Za-z_][\w]*)\s*=/,
      },
    ],
  ],
  [
    "java",
    [
      {
        kind: "function",
        regex:
          /^(?:(?:public|protected|private|abstract|final|native|static|synchronized|strictfp|default)\s+)*(?:<[^>]+>\s+)?(?:[A-Za-z_][\w]*(?:<[^;=(){}]+>)?(?:\s*\[\])?|void|byte|short|int|long|float|double|boolean|char)\s+([A-Za-z_][\w]*)\s*\(/,
      },
      {
        kind: "class",
        regex:
          /^(?:(?:public|protected|private|abstract|final|sealed|non-sealed|static)\s+)*class\s+([A-Za-z_][\w]*)\b/,
      },
      {
        kind: "interface",
        regex:
          /^(?:(?:public|protected|private|abstract|final|sealed|non-sealed|static)\s+)*interface\s+([A-Za-z_][\w]*)\b/,
      },
      {
        kind: "enum",
        regex:
          /^(?:(?:public|protected|private|abstract|final|sealed|non-sealed|static)\s+)*enum\s+([A-Za-z_][\w]*)\b/,
      },
      {
        kind: "record",
        regex:
          /^(?:(?:public|protected|private|abstract|final|sealed|non-sealed|static)\s+)*record\s+([A-Za-z_][\w]*)\b/,
      },
      {
        kind: "variable",
        regex:
          /^(?:(?:public|protected|private|static|final|volatile|transient)\s+)*(?:[A-Za-z_][\w]*(?:<[^;=(){}]+>)?(?:\s*\[\])?|byte|short|int|long|float|double|boolean|char)\s+([A-Za-z_][\w]*)\s*(?:=|;)/,
      },
    ],
  ],
  [
    "go",
    [
      {
        kind: "function",
        regex: /^func\s+(?:\([^)]+\)\s*)?([A-Za-z_][\w]*)\s*\(/,
      },
      {
        kind: "struct",
        regex: /^type\s+([A-Za-z_][\w]*)\s+struct\b/,
      },
      {
        kind: "interface",
        regex: /^type\s+([A-Za-z_][\w]*)\s+interface\b/,
      },
      {
        kind: "type",
        regex: /^type\s+([A-Za-z_][\w]*)\b/,
      },
      {
        kind: "const",
        regex: /^const\s+([A-Za-z_][\w]*)\b/,
      },
      {
        kind: "variable",
        regex: /^var\s+([A-Za-z_][\w]*)\b/,
      },
    ],
  ],
  [
    "rust",
    [
      {
        kind: "function",
        regex: /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_][\w]*)\b/,
      },
      {
        kind: "struct",
        regex: /^(?:pub\s+)?struct\s+([A-Za-z_][\w]*)\b/,
      },
      {
        kind: "enum",
        regex: /^(?:pub\s+)?enum\s+([A-Za-z_][\w]*)\b/,
      },
      {
        kind: "trait",
        regex: /^(?:pub\s+)?trait\s+([A-Za-z_][\w]*)\b/,
      },
      {
        kind: "type",
        regex: /^(?:pub\s+)?type\s+([A-Za-z_][\w]*)\b/,
      },
      {
        kind: "const",
        regex: /^(?:pub\s+)?const\s+([A-Za-z_][\w]*)\b/,
      },
      {
        kind: "variable",
        regex: /^(?:pub\s+)?static\s+(?:mut\s+)?([A-Za-z_][\w]*)\b/,
      },
    ],
  ],
]);

export async function loadRepositorySymbolDefinitions(
  params: GetRepositorySymbolDefinitionsRequest & {
    workspaceRoot: string;
    definitions: readonly RepositorySymbolDefinitionEntry[];
  },
): Promise<RepositorySymbolDefinitions> {
  const normalizedRoot = params.root
    ? normalizeWorkspacePath(params.workspaceRoot, params.root)
    : null;
  const normalizedPath = params.path
    ? normalizeWorkspacePath(params.workspaceRoot, params.path)
    : null;
  const requestedKind = params.kind ?? null;
  const limit = resolvePositiveLimit(params.limit);
  const requestedName = params.name.trim();
  const requestedNameLower = requestedName.toLowerCase();

  const matchedDefinitions = params.definitions
    .filter((definition) =>
      normalizedPath
        ? isFileWithinPathFilter(definition.path, normalizedPath)
        : true,
    )
    .filter((definition) =>
      params.family ? definition.family === params.family : true,
    )
    .filter((definition) =>
      normalizedRoot
        ? definition.root === normalizedRoot ||
          (normalizedRoot === "." && definition.root === null)
        : true,
    )
    .filter((definition) =>
      definition.name.toLowerCase().includes(requestedNameLower),
    )
    .filter((definition) =>
      requestedKind ? definition.kind === requestedKind : true,
    )
    .sort((left, right) => compareSymbolDefinitions(left, right, requestedNameLower));
  const visibleDefinitions =
    limit === null ? matchedDefinitions : matchedDefinitions.slice(0, limit);

  return Object.freeze({
    requestedName,
    kind: requestedKind,
    family: params.family ?? null,
    root: normalizedRoot,
    path: normalizedPath,
    found: matchedDefinitions.length > 0,
    matchedDefinitionCount: matchedDefinitions.length,
    hiddenDefinitionCount: Math.max(
      0,
      matchedDefinitions.length - visibleDefinitions.length,
    ),
    definitions: Object.freeze(visibleDefinitions),
  });
}

export async function scanRepositorySymbolDefinitions(
  params: {
    files: readonly FileEntry[];
    projects: readonly RepositoryProjectSignal[];
  },
): Promise<readonly RepositorySymbolDefinitionEntry[]> {
  const projectRoots = getRepositoryProjectRootsBySpecificity(params.projects);

  const definitionGroups = await Promise.all(
    params.files
      .filter((file) => isCandidateFile(file))
      .map(async (file) => {
        const ownerProject = resolveRepositoryOwnerProject(
          file.path,
          params.projects,
          { projectRoots },
        );
        const symbolFamily =
          inferProjectFamily(file.extension) ?? ownerProject?.family ?? null;
        if (!symbolFamily) {
          return [] as RepositorySymbolDefinitionEntry[];
        }

        return extractFileSymbolDefinitions(file, {
          family: symbolFamily,
          symbolFamily,
          ownerProject,
        });
      }),
  );

  return Object.freeze(
    definitionGroups
      .flat()
      .sort(compareScannedSymbolDefinitions),
  );
}

export function mergeRepositorySymbolDefinitionEntries(
  ...groups: readonly (readonly RepositorySymbolDefinitionEntry[])[]
): readonly RepositorySymbolDefinitionEntry[] {
  const entriesByKey = new Map<string, RepositorySymbolDefinitionEntry>();

  for (const group of groups) {
    for (const entry of group) {
      entriesByKey.set(createSymbolDefinitionEntryKey(entry), entry);
    }
  }

  return Object.freeze(
    [...entriesByKey.values()].sort(compareScannedSymbolDefinitions),
  );
}

export function renderRepositorySymbolDefinitions(
  result: RepositorySymbolDefinitions,
): string {
  const summaryLines = [
    `Requested symbol: ${result.requestedName}`,
    `Kind filter: ${result.kind ?? "(none)"}`,
    `Family filter: ${result.family ? formatProjectFamily(result.family) : "(none)"}`,
    `Root filter: ${result.root ?? "(none)"}`,
    `Path filter: ${result.path ?? "(none)"}`,
    `Found: ${result.found ? "yes" : "no"}`,
    `Matched definitions: ${result.matchedDefinitionCount}`,
  ];

  const definitionLines =
    result.definitions.length === 0
      ? ["- (none)"]
      : result.definitions.map((definition) => {
          const family = definition.family
            ? formatProjectFamily(definition.family)
            : "(unknown)";
          const root = definition.root ?? "(none)";
          return `- ${definition.name} | kind=${definition.kind} | path=${definition.path}:${definition.line} | family=${family} | root=${root} | signature=${definition.signature}`;
        });

  if (result.hiddenDefinitionCount > 0) {
    definitionLines.push(
      `- +${result.hiddenDefinitionCount} more definitions not shown`,
    );
  }

  return [...summaryLines, "", "Definitions:", ...definitionLines].join("\n");
}

function isCandidateFile(file: FileEntry): boolean {
  return inferProjectFamily(file.extension) !== null;
}

function inferProjectFamily(
  extension: string,
): RepositoryProjectFamily | null {
  if (JS_TS_EXTENSIONS.has(extension)) {
    return "js-ts";
  }
  if (PYTHON_EXTENSIONS.has(extension)) {
    return "python";
  }
  if (JAVA_EXTENSIONS.has(extension)) {
    return "java";
  }
  if (GO_EXTENSIONS.has(extension)) {
    return "go";
  }
  if (RUST_EXTENSIONS.has(extension)) {
    return "rust";
  }

  return null;
}

async function extractFileSymbolDefinitions(
  file: FileEntry,
  params: {
    family: RepositoryProjectFamily;
    symbolFamily: RepositoryProjectFamily | null;
    ownerProject: RepositoryProjectSignal | null;
  },
): Promise<readonly RepositorySymbolDefinitionEntry[]> {
  const patterns = SYMBOL_PATTERNS.get(params.family) ?? [];
  if (patterns.length === 0) {
    return [];
  }

  const content = await readFile(file.absolutePath, "utf8");
  if (params.family === "js-ts") {
    return extractJsTsFileSymbolDefinitions(file, content, params);
  }
  if (params.family === "java") {
    return extractJavaFileSymbolDefinitions(file, content, params);
  }

  const definitions: RepositorySymbolDefinitionEntry[] = [];
  const lines = content.split(/\r?\n/);

  for (const [index, rawLine] of lines.entries()) {
    if (!rawLine) {
      continue;
    }

    const line = rawLine.trimEnd();
    if (line.length === 0 || hasLeadingIndentation(rawLine)) {
      continue;
    }

    const match = findSymbolDefinitionMatch(line, patterns);
    if (!match) {
      continue;
    }

    definitions.push(
      Object.freeze({
        name: match.name,
        kind: match.kind,
        path: file.path,
        line: index + 1,
        family: params.symbolFamily ?? params.ownerProject?.family ?? params.family,
        root: params.ownerProject?.root ?? null,
        signature: match.signature,
      }),
    );
  }

  return Object.freeze(definitions);
}

function extractJavaFileSymbolDefinitions(
  file: FileEntry,
  content: string,
  params: {
    family: RepositoryProjectFamily;
    symbolFamily: RepositoryProjectFamily | null;
    ownerProject: RepositoryProjectSignal | null;
  },
): readonly RepositorySymbolDefinitionEntry[] {
  const patterns = SYMBOL_PATTERNS.get("java") ?? [];
  const definitions: RepositorySymbolDefinitionEntry[] = [];
  const lines = content.split(/\r?\n/);
  let braceDepth = 0;

  for (const [index, rawLine] of lines.entries()) {
    if (!rawLine) {
      continue;
    }

    const line = rawLine.trim();
    if (line.length === 0) {
      braceDepth = Math.max(0, braceDepth + countJavaBraceDelta(rawLine));
      continue;
    }

    const canMatchMember = braceDepth === 1;
    const canMatchType = braceDepth === 0 && !hasLeadingIndentation(rawLine);
    const match = findSymbolDefinitionMatch(
      line,
      patterns.filter((pattern) =>
        pattern.kind === "variable" || pattern.kind === "function"
          ? canMatchMember
          : canMatchType,
      ),
    );
    if (match) {
      definitions.push(
        Object.freeze({
          name: match.name,
          kind: match.kind,
          path: file.path,
          line: index + 1,
          family: params.symbolFamily ?? params.ownerProject?.family ?? params.family,
          root: params.ownerProject?.root ?? null,
          signature: match.signature,
        }),
      );
    }

    braceDepth = Math.max(0, braceDepth + countJavaBraceDelta(rawLine));
  }

  return Object.freeze(definitions);
}

function extractJsTsFileSymbolDefinitions(
  file: FileEntry,
  content: string,
  params: {
    family: RepositoryProjectFamily;
    symbolFamily: RepositoryProjectFamily | null;
    ownerProject: RepositoryProjectSignal | null;
  },
): readonly RepositorySymbolDefinitionEntry[] {
  const sourceFile = ts.createSourceFile(
    file.absolutePath,
    content,
    ts.ScriptTarget.Latest,
    true,
    getJsTsScriptKind(file.extension),
  );
  const definitions: RepositorySymbolDefinitionEntry[] = [];

  for (const statement of sourceFile.statements) {
    definitions.push(
      ...extractJsTsStatementDefinitions(file, sourceFile, statement, params),
    );
  }

  const defaultDefinitions = sourceFile.statements.flatMap((statement) =>
    extractJsTsDefaultExportDefinitions(
      file,
      sourceFile,
      statement,
      definitions,
      params,
    ),
  );

  return Object.freeze([...definitions, ...defaultDefinitions]);
}

function extractJsTsStatementDefinitions(
  file: FileEntry,
  sourceFile: ts.SourceFile,
  statement: ts.Statement,
  params: {
    family: RepositoryProjectFamily;
    symbolFamily: RepositoryProjectFamily | null;
    ownerProject: RepositoryProjectSignal | null;
  },
): readonly RepositorySymbolDefinitionEntry[] {
  if (
    ts.isFunctionDeclaration(statement) ||
    ts.isClassDeclaration(statement) ||
    ts.isInterfaceDeclaration(statement) ||
    ts.isTypeAliasDeclaration(statement) ||
    ts.isEnumDeclaration(statement) ||
    ts.isModuleDeclaration(statement)
  ) {
    const definition = createJsTsDefinitionEntry(file, sourceFile, statement, params);
    return definition ? [definition] : [];
  }

  if (ts.isVariableStatement(statement)) {
    const definitions: RepositorySymbolDefinitionEntry[] = [];
    for (const declaration of statement.declarationList.declarations) {
      definitions.push(
        ...createJsTsVariableDefinitionEntries(
          file,
          sourceFile,
          declaration,
          params,
        ),
      );
    }

    return definitions;
  }

  const commonJsDefaultExportDefinition =
    createJsTsCommonJsDefaultExportExpressionNameDefinition(
      file,
      sourceFile,
      statement,
      params,
    );
  if (commonJsDefaultExportDefinition) {
    return [commonJsDefaultExportDefinition];
  }

  const commonJsNamedExportDefinitions =
    createJsTsCommonJsNamedExportExpressionDefinitions(
      file,
      sourceFile,
      statement,
      params,
    );
  if (commonJsNamedExportDefinitions.length > 0) {
    return commonJsNamedExportDefinitions;
  }

  return [];
}

function createJsTsDefinitionEntry(
  file: FileEntry,
  sourceFile: ts.SourceFile,
  node:
    | ts.FunctionDeclaration
    | ts.ClassDeclaration
    | ts.InterfaceDeclaration
    | ts.TypeAliasDeclaration
    | ts.EnumDeclaration
    | ts.ModuleDeclaration
    | ts.VariableDeclaration,
  params: {
    family: RepositoryProjectFamily;
    symbolFamily: RepositoryProjectFamily | null;
    ownerProject: RepositoryProjectSignal | null;
  },
): RepositorySymbolDefinitionEntry | null {
  const resolved = resolveJsTsDefinitionNode(node);
  if (!resolved) {
    return null;
  }

  const line =
    sourceFile.getLineAndCharacterOfPosition(
      resolved.nameNode.getStart(sourceFile),
    ).line + 1;
  return Object.freeze({
    name: resolved.name,
    kind: resolved.kind,
    path: file.path,
    line,
    family: params.symbolFamily ?? params.ownerProject?.family ?? params.family,
    root: params.ownerProject?.root ?? null,
    signature: formatJsTsDefinitionSignature(node, sourceFile),
  });
}

function createJsTsVariableDefinitionEntries(
  file: FileEntry,
  sourceFile: ts.SourceFile,
  declaration: ts.VariableDeclaration,
  params: {
    family: RepositoryProjectFamily;
    symbolFamily: RepositoryProjectFamily | null;
    ownerProject: RepositoryProjectSignal | null;
  },
): readonly RepositorySymbolDefinitionEntry[] {
  if (ts.isIdentifier(declaration.name)) {
    const definition = createJsTsDefinitionEntry(file, sourceFile, declaration, params);
    return definition ? [definition] : [];
  }

  const kind = inferJsTsVariableDefinitionKind(declaration);
  const signature = formatJsTsDefinitionSignature(declaration, sourceFile);
  const family =
    params.symbolFamily ?? params.ownerProject?.family ?? params.family;
  const root = params.ownerProject?.root ?? null;

  return collectJsTsBindingNames(declaration.name).map((bindingName) =>
    Object.freeze({
      name: bindingName.text,
      kind,
      path: file.path,
      line:
        sourceFile.getLineAndCharacterOfPosition(
          bindingName.getStart(sourceFile),
        ).line + 1,
      family,
      root,
      signature,
    }),
  );
}

function createJsTsCommonJsDefaultExportExpressionNameDefinition(
  file: FileEntry,
  sourceFile: ts.SourceFile,
  statement: ts.Statement,
  params: {
    family: RepositoryProjectFamily;
    symbolFamily: RepositoryProjectFamily | null;
    ownerProject: RepositoryProjectSignal | null;
  },
): RepositorySymbolDefinitionEntry | null {
  if (!isCommonJsModuleExportsAssignmentStatement(statement)) {
    return null;
  }

  const expression = unwrapJsTsExportDefaultExpression(
    statement.expression.right,
  );
  const namedExpression = resolveJsTsNamedExpressionDefinition(expression);
  if (!namedExpression) {
    return null;
  }

  return createJsTsNamedExpressionDefinitionEntry(
    file,
    sourceFile,
    statement.expression,
    namedExpression,
    params,
  );
}

function createJsTsCommonJsNamedExportExpressionDefinitions(
  file: FileEntry,
  sourceFile: ts.SourceFile,
  statement: ts.Statement,
  params: {
    family: RepositoryProjectFamily;
    symbolFamily: RepositoryProjectFamily | null;
    ownerProject: RepositoryProjectSignal | null;
  },
): readonly RepositorySymbolDefinitionEntry[] {
  if (
    !ts.isExpressionStatement(statement) ||
    !ts.isBinaryExpression(statement.expression) ||
    statement.expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken
  ) {
    return [];
  }

  const assignment = statement.expression;
  const namedExport = resolveCommonJsNamedExportTarget(assignment.left);
  if (namedExport) {
    const namedExpression = resolveJsTsNamedExpressionDefinition(
      unwrapJsTsExportDefaultExpression(assignment.right),
    );
    if (!namedExpression) {
      return [];
    }

    return Object.freeze([
      createJsTsNamedExpressionDefinitionEntry(
        file,
        sourceFile,
        assignment,
        namedExpression,
        params,
      ),
    ]);
  }

  if (
    !isCommonJsModuleExportsTarget(assignment.left) ||
    !ts.isObjectLiteralExpression(assignment.right)
  ) {
    return [];
  }

  const definitions: RepositorySymbolDefinitionEntry[] = [];
  for (const property of assignment.right.properties) {
    if (!ts.isPropertyAssignment(property)) {
      continue;
    }

    const namedExpression = resolveJsTsNamedExpressionDefinition(
      unwrapJsTsExportDefaultExpression(property.initializer),
    );
    if (!namedExpression) {
      continue;
    }

    definitions.push(
      createJsTsNamedExpressionDefinitionEntry(
        file,
        sourceFile,
        property,
        namedExpression,
        params,
      ),
    );
  }

  return Object.freeze(definitions);
}

function extractJsTsDefaultExportDefinitions(
  file: FileEntry,
  sourceFile: ts.SourceFile,
  statement: ts.Statement,
  definitions: readonly RepositorySymbolDefinitionEntry[],
  params: {
    family: RepositoryProjectFamily;
    symbolFamily: RepositoryProjectFamily | null;
    ownerProject: RepositoryProjectSignal | null;
  },
): readonly RepositorySymbolDefinitionEntry[] {
  if (
    (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) &&
    hasJsTsDefaultModifier(statement)
  ) {
    const kind = ts.isFunctionDeclaration(statement) ? "function" : "class";
    const lineOverride =
      statement.name && ts.isIdentifier(statement.name)
        ? getJsTsDefinitionLineForName(statement.name, sourceFile)
        : null;
    return [
      createJsTsSyntheticDefaultDefinitionEntry(
        file,
        sourceFile,
        statement,
        kind,
        params,
        lineOverride,
      ),
    ];
  }

  if (ts.isExportAssignment(statement) && !statement.isExportEquals) {
    const expression = unwrapJsTsExportDefaultExpression(statement.expression);
    const seed = inferJsTsDefaultExportExpressionSeed(
      expression,
      definitions,
      file.path,
    );
    if (!seed) {
      return [];
    }

    return [
      createJsTsSyntheticDefaultDefinitionEntry(
        file,
        sourceFile,
        statement,
        seed.kind,
        params,
        seed.line,
      ),
    ];
  }

  if (!isCommonJsModuleExportsAssignmentStatement(statement)) {
    return [];
  }

  const expression = unwrapJsTsExportDefaultExpression(
    statement.expression.right,
  );
  const seed = inferJsTsDefaultExportExpressionSeed(
    expression,
    definitions,
    file.path,
  );
  if (!seed) {
    return [];
  }

  return [
    createJsTsSyntheticDefaultDefinitionEntry(
      file,
      sourceFile,
      statement.expression,
      seed.kind,
      params,
      seed.line,
    ),
  ];
}

function createJsTsSyntheticDefaultDefinitionEntry(
  file: FileEntry,
  sourceFile: ts.SourceFile,
  node: ts.Node,
  kind: RepositorySymbolKind,
  params: {
    family: RepositoryProjectFamily;
    symbolFamily: RepositoryProjectFamily | null;
    ownerProject: RepositoryProjectSignal | null;
  },
  lineOverride: number | null = null,
): RepositorySymbolDefinitionEntry {
  return Object.freeze({
    name: "default",
    kind,
    path: file.path,
    line:
      lineOverride ??
      sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1,
    family: params.symbolFamily ?? params.ownerProject?.family ?? params.family,
    root: params.ownerProject?.root ?? null,
    signature: formatJsTsDefinitionSignature(node, sourceFile),
  });
}

function getJsTsDefinitionLineForName(
  name: ts.Identifier | ts.StringLiteral,
  sourceFile: ts.SourceFile,
): number {
  return sourceFile.getLineAndCharacterOfPosition(name.getStart(sourceFile)).line + 1;
}

function hasJsTsDefaultModifier(node: ts.Node): boolean {
  return ts.canHaveModifiers(node)
    ? (ts.getModifiers(node)?.some(
        (modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword,
      ) ?? false)
    : false;
}

function unwrapJsTsExportDefaultExpression(expression: ts.Expression): ts.Expression {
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

function resolveJsTsNamedExpressionDefinition(
  expression: ts.Expression,
): {
  name: ts.Identifier;
  kind: Extract<RepositorySymbolKind, "function" | "class">;
} | null {
  if (
    ts.isFunctionExpression(expression) &&
    expression.name &&
    ts.isIdentifier(expression.name)
  ) {
    return {
      name: expression.name,
      kind: "function",
    };
  }

  if (
    ts.isClassExpression(expression) &&
    expression.name &&
    ts.isIdentifier(expression.name)
  ) {
    return {
      name: expression.name,
      kind: "class",
    };
  }

  return null;
}

function createJsTsNamedExpressionDefinitionEntry(
  file: FileEntry,
  sourceFile: ts.SourceFile,
  signatureNode: ts.Node,
  namedExpression: {
    name: ts.Identifier;
    kind: Extract<RepositorySymbolKind, "function" | "class">;
  },
  params: {
    family: RepositoryProjectFamily;
    symbolFamily: RepositoryProjectFamily | null;
    ownerProject: RepositoryProjectSignal | null;
  },
): RepositorySymbolDefinitionEntry {
  return Object.freeze({
    name: namedExpression.name.text,
    kind: namedExpression.kind,
    path: file.path,
    line: getJsTsDefinitionLineForName(namedExpression.name, sourceFile),
    family: params.symbolFamily ?? params.ownerProject?.family ?? params.family,
    root: params.ownerProject?.root ?? null,
    signature: formatJsTsDefinitionSignature(signatureNode, sourceFile),
  });
}

function resolveCommonJsNamedExportTarget(
  expression: ts.Expression,
): string | null {
  const current = unwrapJsTsExportDefaultExpression(expression);
  if (
    ts.isPropertyAccessExpression(current) &&
    isCommonJsExportsContainer(current.expression)
  ) {
    return current.name.text;
  }

  if (
    ts.isElementAccessExpression(current) &&
    current.argumentExpression &&
    ts.isStringLiteralLike(current.argumentExpression) &&
    isCommonJsExportsContainer(current.expression)
  ) {
    return current.argumentExpression.text;
  }

  return null;
}

function isCommonJsModuleExportsAssignmentStatement(
  statement: ts.Statement,
): statement is ts.ExpressionStatement & {
  expression: ts.BinaryExpression;
} {
  if (
    !ts.isExpressionStatement(statement) ||
    !ts.isBinaryExpression(statement.expression) ||
    statement.expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken
  ) {
    return false;
  }

  return isCommonJsModuleExportsTarget(statement.expression.left);
}

function isCommonJsModuleExportsTarget(expression: ts.Expression): boolean {
  const current = unwrapJsTsExportDefaultExpression(expression);
  return (
    ts.isPropertyAccessExpression(current) &&
    ts.isIdentifier(current.expression) &&
    current.expression.text === "module" &&
    ts.isIdentifier(current.name) &&
    current.name.text === "exports"
  );
}

function isCommonJsExportsContainer(
  expression: ts.Expression,
): boolean {
  const current = unwrapJsTsExportDefaultExpression(expression);
  return (
    (ts.isIdentifier(current) && current.text === "exports") ||
    isCommonJsModuleExportsTarget(current)
  );
}

function inferJsTsDefaultExportExpressionSeed(
  expression: ts.Expression,
  definitions: readonly RepositorySymbolDefinitionEntry[],
  filePath: string,
): { kind: RepositorySymbolKind; line: number | null } | null {
  if (ts.isArrowFunction(expression) || ts.isFunctionExpression(expression)) {
    return { kind: "function", line: null };
  }

  if (ts.isClassExpression(expression)) {
    return { kind: "class", line: null };
  }

  if (ts.isIdentifier(expression)) {
    const matchedDefinition = definitions.find(
      (definition) =>
        definition.path === filePath && definition.name === expression.text,
    );
    return matchedDefinition
      ? { kind: matchedDefinition.kind, line: matchedDefinition.line }
      : null;
  }

  return null;
}

function collectJsTsBindingNames(
  name: ts.BindingName,
): readonly ts.Identifier[] {
  if (ts.isIdentifier(name)) {
    return [name];
  }

  const names: ts.Identifier[] = [];
  for (const element of name.elements) {
    if (ts.isOmittedExpression(element)) {
      continue;
    }

    names.push(...collectJsTsBindingNames(element.name));
  }

  return names;
}

function resolveJsTsDefinitionNode(
  node:
    | ts.FunctionDeclaration
    | ts.ClassDeclaration
    | ts.InterfaceDeclaration
    | ts.TypeAliasDeclaration
    | ts.EnumDeclaration
    | ts.ModuleDeclaration
    | ts.VariableDeclaration,
): {
  kind: RepositorySymbolKind;
  name: string;
  nameNode: ts.Identifier | ts.StringLiteral;
} | null {
  if (ts.isFunctionDeclaration(node)) {
    return node.name
      ? { kind: "function", name: node.name.text, nameNode: node.name }
      : null;
  }

  if (ts.isClassDeclaration(node)) {
    return node.name
      ? { kind: "class", name: node.name.text, nameNode: node.name }
      : null;
  }

  if (ts.isInterfaceDeclaration(node)) {
    return { kind: "interface", name: node.name.text, nameNode: node.name };
  }

  if (ts.isTypeAliasDeclaration(node)) {
    return { kind: "type", name: node.name.text, nameNode: node.name };
  }

  if (ts.isEnumDeclaration(node)) {
    return { kind: "enum", name: node.name.text, nameNode: node.name };
  }

  if (ts.isModuleDeclaration(node)) {
    if (ts.isIdentifier(node.name)) {
      return {
        kind: node.name.text === "global" ? "global" : "namespace",
        name: node.name.text,
        nameNode: node.name,
      };
    }

    return {
      kind: "module",
      name: node.name.text,
      nameNode: node.name,
    };
  }

  if (ts.isIdentifier(node.name)) {
    return {
      kind: inferJsTsVariableDefinitionKind(node),
      name: node.name.text,
      nameNode: node.name,
    };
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

function formatJsTsDefinitionSignature(
  node: ts.Node,
  sourceFile: ts.SourceFile,
): string {
  const raw = node.getText(sourceFile).trim().replace(/\s+/g, " ");
  return raw.length > 240 ? `${raw.slice(0, 237)}...` : raw;
}

function getJsTsScriptKind(extension: string): ts.ScriptKind {
  switch (extension) {
    case ".tsx":
      return ts.ScriptKind.TSX;
    case ".jsx":
      return ts.ScriptKind.JSX;
    case ".js":
    case ".mjs":
    case ".cjs":
      return ts.ScriptKind.JS;
    default:
      return ts.ScriptKind.TS;
  }
}

function countJavaBraceDelta(line: string): number {
  let delta = 0;
  for (const char of line) {
    if (char === "{") {
      delta += 1;
      continue;
    }
    if (char === "}") {
      delta -= 1;
    }
  }

  return delta;
}

function hasLeadingIndentation(line: string): boolean {
  return /^\s/.test(line);
}

function findSymbolDefinitionMatch(
  line: string,
  patterns: readonly SymbolPattern[],
): SymbolDefinitionMatch | null {
  for (const pattern of patterns) {
    const match = line.match(pattern.regex);
    const name = match?.[1];
    if (!name) {
      continue;
    }

    return {
      kind: pattern.kind,
      name,
      signature: line.trim(),
    };
  }

  return null;
}

function compareSymbolDefinitions(
  left: RepositorySymbolDefinition,
  right: RepositorySymbolDefinition,
  requestedNameLower: string,
): number {
  const scoreDifference =
    getSymbolNameMatchScore(right.name, requestedNameLower) -
    getSymbolNameMatchScore(left.name, requestedNameLower);
  if (scoreDifference !== 0) {
    return scoreDifference;
  }

  const pathDifference = left.path.localeCompare(right.path);
  if (pathDifference !== 0) {
    return pathDifference;
  }

  return left.line - right.line;
}

function compareScannedSymbolDefinitions(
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

function createSymbolDefinitionEntryKey(
  definition: RepositorySymbolDefinitionEntry,
): string {
  return `${definition.path}:${definition.line}:${definition.kind}:${definition.name}`;
}

function getSymbolNameMatchScore(name: string, requestedNameLower: string): number {
  const normalized = name.toLowerCase();
  if (normalized === requestedNameLower) {
    return 3;
  }
  if (normalized.startsWith(requestedNameLower)) {
    return 2;
  }
  return 1;
}

function resolvePositiveLimit(limit?: number): number | null {
  if (limit === undefined) {
    return null;
  }

  return Number.isInteger(limit) && limit > 0 ? limit : null;
}

function normalizeWorkspacePath(workspaceRoot: string, path: string): string {
  return toWorkspaceRelativePath(workspaceRoot, path, {
    allowWorkspaceRoot: true,
  });
}

function isFileWithinPathFilter(filePath: string, pathFilter: string): boolean {
  if (pathFilter === ".") {
    return true;
  }

  return filePath === pathFilter || filePath.startsWith(`${pathFilter}/`);
}

function formatProjectFamily(family: RepositoryProjectFamily): string {
  switch (family) {
    case "js-ts":
      return "js/ts";
    default:
      return family;
  }
}
