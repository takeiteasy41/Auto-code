import { access } from "node:fs/promises";
import { resolve } from "node:path";
import { InMemoryRepositoryKnowledgeStore } from "./inMemoryRepositoryKnowledgeStore.js";
import { createWorkspaceRepositoryContext } from "./workspaceRepositoryContext.js";
import type {
  PersistRepositoryKnowledgeRequest,
  RepositoryKnowledgeSnapshot,
} from "./repositoryKnowledgeTypes.js";
import type { RepositorySymbolGraph } from "./repositoryContextTypes.js";
import type {
  RepoSummary,
  RepositoryProjectFamily,
  RepositorySymbolKind,
  RepositorySymbolReferenceEdgeEntry,
  RepositorySymbolReferenceUsageKind,
} from "./types.js";

type RealWorkspaceSymbolGraphSmokeCase = {
  id: string;
  workspaceRoot: string;
  minTotalFiles: number;
  referencePathPrefixes: readonly string[];
  requiredUsageKinds: readonly RepositorySymbolReferenceUsageKind[];
  optional?: boolean;
};

type SymbolGraphUsageCase = {
  name: string;
  kind: RepositorySymbolKind;
  family: RepositoryProjectFamily;
  usageKind: RepositorySymbolReferenceUsageKind;
  root: string;
  definitionPath: string;
  definitionLine: number;
  referencePath: string;
  referenceLine: number;
  referenceColumn: number;
};

type CandidateGroup = {
  key: string;
  usageKind: RepositorySymbolReferenceUsageKind;
  edges: readonly RepositorySymbolReferenceEdgeEntry[];
  representative: RepositorySymbolReferenceEdgeEntry;
};

const MAX_GROUP_REFERENCE_EDGES = 40;
const QUERY_LIMIT = 200;
const JS_TS_SEMANTIC_USAGE_PRIORITY: readonly RepositorySymbolReferenceUsageKind[] = [
  "type",
  "import",
  "call",
  "read",
  "write",
  "new",
  "extends",
  "implements",
  "export",
  "jsx",
];

async function main(): Promise<void> {
  const optionalReferenceWorkspaceRoot =
    process.env.AUTO_CODE_OPTIONAL_REAL_WORKSPACE ??
    resolve(process.cwd(), "..", "external-reference-workspace");

  const smokeCases: RealWorkspaceSymbolGraphSmokeCase[] = [
    {
      id: "current-auto-code-symbol-graph-workspace",
      workspaceRoot: process.cwd(),
      minTotalFiles: 150,
      referencePathPrefixes: ["src/"],
      requiredUsageKinds: [
        "type",
        "import",
        "call",
        "read",
        "write",
        "new",
        "extends",
        "implements",
        "export",
      ],
    },
    {
      id: "local-reference-rootless-js-ts-symbol-graph-workspace",
      workspaceRoot: optionalReferenceWorkspaceRoot,
      minTotalFiles: 1000,
      referencePathPrefixes: ["src/"],
      requiredUsageKinds: [
        "type",
        "import",
        "call",
        "read",
        "write",
        "new",
        "extends",
        "implements",
        "export",
        "jsx",
      ],
      optional: true,
    },
  ];

  let executedCount = 0;
  for (const smokeCase of smokeCases) {
    if (smokeCase.optional && !(await pathExists(smokeCase.workspaceRoot))) {
      console.log(`${smokeCase.id}: skipped | workspace not found`);
      continue;
    }

    await runRealWorkspaceSymbolGraphSmokeCase(smokeCase);
    executedCount += 1;
  }

  assert(executedCount > 0, "no real workspace symbol graph smoke cases executed");
  console.log(
    `P3-H3 real-workspace symbol graph smoke passed for ${executedCount} workspaces.`,
  );
}

async function runRealWorkspaceSymbolGraphSmokeCase(
  smokeCase: RealWorkspaceSymbolGraphSmokeCase,
): Promise<void> {
  const knowledgeStore = new InstrumentedInMemoryRepositoryKnowledgeStore();
  const refreshContext = createWorkspaceRepositoryContext({
    workspaceRoot: smokeCase.workspaceRoot,
    repositoryKnowledgeStore: knowledgeStore,
  });
  const refreshedSummary = await refreshContext.getSummary({
    forceRefresh: true,
  });
  const cachedContext = createWorkspaceRepositoryContext({
    workspaceRoot: smokeCase.workspaceRoot,
    repositoryKnowledgeStore: knowledgeStore,
  });
  const cachedSummary = await cachedContext.getSummary();

  assert(
    cachedSummary.totalFiles >= smokeCase.minTotalFiles,
    `${smokeCase.id}: expected at least ${smokeCase.minTotalFiles} files, got ${cachedSummary.totalFiles}`,
  );
  assertEqual(
    cachedSummary.symbolReferenceEdges.length,
    refreshedSummary.symbolReferenceEdges.length,
    `${smokeCase.id}: persisted symbol reference edge count`,
  );

  const usageCases = selectSymbolGraphUsageCases(cachedSummary, smokeCase);
  assertEqual(
    usageCases.map((usageCase) => usageCase.usageKind).join(","),
    smokeCase.requiredUsageKinds.join(","),
    `${smokeCase.id}: selected usage kinds`,
  );
  const defaultOriginalExportCase = selectOptionalDefaultOriginalSymbolCase(
    cachedSummary,
    smokeCase,
    "export",
  );
  const defaultOriginalImportCase = selectOptionalDefaultOriginalSymbolCase(
    cachedSummary,
    smokeCase,
    "import",
  );

  for (const usageCase of usageCases) {
    const symbolGraph = await cachedContext.getSymbolGraph({
      name: usageCase.name,
      kind: usageCase.kind,
      family: usageCase.family,
      usageKind: usageCase.usageKind,
      limit: QUERY_LIMIT,
      projectLimit: QUERY_LIMIT,
      edgeLimit: QUERY_LIMIT,
    });
    assertSemanticSymbolGraphUsageCase(smokeCase.id, usageCase, symbolGraph);
  }
  if (defaultOriginalExportCase) {
    const symbolGraph = await cachedContext.getSymbolGraph({
      name: defaultOriginalExportCase.name,
      kind: defaultOriginalExportCase.kind,
      family: defaultOriginalExportCase.family,
      usageKind: defaultOriginalExportCase.usageKind,
      limit: QUERY_LIMIT,
      projectLimit: QUERY_LIMIT,
      edgeLimit: QUERY_LIMIT,
    });
    assertSemanticSymbolGraphUsageCase(
      smokeCase.id,
      defaultOriginalExportCase,
      symbolGraph,
    );
  }
  if (defaultOriginalImportCase) {
    const symbolGraph = await cachedContext.getSymbolGraph({
      name: defaultOriginalImportCase.name,
      kind: defaultOriginalImportCase.kind,
      family: defaultOriginalImportCase.family,
      usageKind: defaultOriginalImportCase.usageKind,
      limit: QUERY_LIMIT,
      projectLimit: QUERY_LIMIT,
      edgeLimit: QUERY_LIMIT,
    });
    assertSemanticSymbolGraphUsageCase(
      smokeCase.id,
      defaultOriginalImportCase,
      symbolGraph,
    );
  }

  assertEqual(
    knowledgeStore.writeCount,
    1,
    `${smokeCase.id}: symbol graph smoke should not force extra knowledge snapshot writes`,
  );
  assert(
    knowledgeStore.readCount >= 1,
    `${smokeCase.id}: cached symbol graph smoke did not read the in-memory snapshot`,
  );

  console.log(
    [
      `${smokeCase.id}: ok`,
      `totalFiles=${cachedSummary.totalFiles}`,
      `projects=${cachedSummary.projects.length}`,
      `edges=${cachedSummary.symbolReferenceEdges.length}`,
      `cases=${usageCases.length}`,
      `usage=${usageCases.map((usageCase) => usageCase.usageKind).join(",")}`,
      `defaultOriginalExport=${defaultOriginalExportCase?.usageKind ?? "none"}`,
      `defaultOriginalImport=${defaultOriginalImportCase?.usageKind ?? "none"}`,
      `snapshotWrites=${knowledgeStore.writeCount}`,
    ].join(" | "),
  );
}

function selectSymbolGraphUsageCases(
  summary: RepoSummary,
  smokeCase: RealWorkspaceSymbolGraphSmokeCase,
): readonly SymbolGraphUsageCase[] {
  const candidateGroups = collectCandidateGroups(summary, smokeCase);

  const usageCases: SymbolGraphUsageCase[] = [];
  const selectedNames = new Set<string>();
  for (const usageKind of smokeCase.requiredUsageKinds) {
    const group = candidateGroups.find(
      (candidate) =>
        candidate.usageKind === usageKind &&
        !selectedNames.has(candidate.representative.definitionName),
    );
    assert(group, `${smokeCase.id}: missing semantic graph candidate for ${usageKind}`);
    usageCases.push(createSymbolGraphUsageCase(group));
    selectedNames.add(group.representative.definitionName);
  }

  return Object.freeze(usageCases);
}

function selectOptionalDefaultOriginalSymbolCase(
  summary: RepoSummary,
  smokeCase: RealWorkspaceSymbolGraphSmokeCase,
  usageKind: RepositorySymbolReferenceUsageKind,
): SymbolGraphUsageCase | null {
  const candidateGroups = collectCandidateGroups(summary, smokeCase);
  const selectedGroup = candidateGroups.find(
    (group) =>
      group.usageKind === usageKind &&
      group.representative.definitionName === "default",
  );
  return selectedGroup ? createSymbolGraphUsageCase(selectedGroup) : null;
}

function collectCandidateGroups(
  summary: RepoSummary,
  smokeCase: RealWorkspaceSymbolGraphSmokeCase,
): readonly CandidateGroup[] {
  const groupsByKey = new Map<string, RepositorySymbolReferenceEdgeEntry[]>();
  for (const edge of summary.symbolReferenceEdges) {
    if (edge.family !== "js-ts" || !edge.root) {
      continue;
    }

    const key = createEdgeGroupKey(edge);
    const group = groupsByKey.get(key) ?? [];
    group.push(edge);
    groupsByKey.set(key, group);
  }

  const candidateGroups = [...groupsByKey.entries()]
    .map(([key, edges]) =>
      createCandidateGroup({
        key,
        edges,
        smokeCase,
      }),
    )
    .filter((group): group is CandidateGroup => group !== null)
    .sort(compareCandidateGroups);
  return Object.freeze(candidateGroups);
}

function createCandidateGroup(params: {
  key: string;
  edges: readonly RepositorySymbolReferenceEdgeEntry[];
  smokeCase: RealWorkspaceSymbolGraphSmokeCase;
}): CandidateGroup | null {
  if (params.edges.length === 0 || params.edges.length > MAX_GROUP_REFERENCE_EDGES) {
    return null;
  }

  const [firstEdge] = params.edges;
  if (!firstEdge || firstEdge.family !== "js-ts" || !firstEdge.root) {
    return null;
  }

  if (!params.smokeCase.requiredUsageKinds.includes(firstEdge.usageKind)) {
    return null;
  }

  const roots = new Set(params.edges.map((edge) => edge.root));
  if (roots.size !== 1) {
    return null;
  }

  const representative = params.edges
    .filter((edge) =>
      isWithinAnyPrefix(edge.definitionPath, params.smokeCase.referencePathPrefixes),
    )
    .filter((edge) =>
      isWithinAnyPrefix(edge.referencePath, params.smokeCase.referencePathPrefixes),
    )
    .sort(compareReferenceEdges)[0];
  if (!representative || representative.family !== "js-ts" || !representative.root) {
    return null;
  }

  return {
    key: params.key,
    usageKind: representative.usageKind,
    edges: Object.freeze([...params.edges].sort(compareReferenceEdges)),
    representative,
  };
}

function createSymbolGraphUsageCase(
  group: CandidateGroup,
): SymbolGraphUsageCase {
  return Object.freeze({
    name: group.representative.definitionName,
    kind: group.representative.definitionKind,
    family: "js-ts",
    usageKind: group.representative.usageKind,
    root: group.representative.root ?? ".",
    definitionPath: group.representative.definitionPath,
    definitionLine: group.representative.definitionLine,
    referencePath: group.representative.referencePath,
    referenceLine: group.representative.referenceLine,
    referenceColumn: group.representative.referenceColumn,
  });
}

function assertSemanticSymbolGraphUsageCase(
  workspaceId: string,
  usageCase: SymbolGraphUsageCase,
  symbolGraph: RepositorySymbolGraph,
): void {
  const label = `${workspaceId}/${formatUsageCase(usageCase)}`;
  assert(symbolGraph.found, `${label}: symbol graph not found`);
  assert(
    symbolGraph.semanticGraphAvailable,
    `${label}: semantic graph was not available`,
  );
  assert(
    symbolGraph.matchedSemanticEdgeCount > 0,
    `${label}: no semantic graph edges matched`,
  );
  assert(
    symbolGraph.visibleSemanticEdgeCount > 0,
    `${label}: no visible semantic graph edges matched`,
  );
  assert(
    symbolGraph.definitions.some(
      (definition) =>
        definition.path === usageCase.definitionPath &&
        definition.line === usageCase.definitionLine &&
        definition.root === usageCase.root,
    ),
    `${label}: expected definition was not visible`,
  );
  assert(
    symbolGraph.edges.some(
      (edge) =>
        edge.source === "semantic" &&
        edge.definitionPath === usageCase.definitionPath &&
        edge.definitionLine === usageCase.definitionLine &&
        edge.referencePath === usageCase.referencePath &&
        edge.referenceLine === usageCase.referenceLine &&
        edge.referenceColumn === usageCase.referenceColumn &&
        edge.usageKind === usageCase.usageKind,
    ),
    `${label}: expected semantic usage edge was not visible`,
  );
}

function createEdgeGroupKey(edge: RepositorySymbolReferenceEdgeEntry): string {
  return [
    edge.definitionName,
    edge.definitionKind,
    edge.family ?? "",
    edge.usageKind,
  ].join("\0");
}

function compareCandidateGroups(left: CandidateGroup, right: CandidateGroup): number {
  const usageDifference =
    getUsagePriority(left.usageKind) - getUsagePriority(right.usageKind);
  if (usageDifference !== 0) {
    return usageDifference;
  }

  const edgeCountDifference = left.edges.length - right.edges.length;
  if (edgeCountDifference !== 0) {
    return edgeCountDifference;
  }

  return left.key.localeCompare(right.key);
}

function getUsagePriority(usageKind: RepositorySymbolReferenceUsageKind): number {
  const index = JS_TS_SEMANTIC_USAGE_PRIORITY.indexOf(usageKind);
  return index >= 0 ? index : JS_TS_SEMANTIC_USAGE_PRIORITY.length;
}

function compareReferenceEdges(
  left: RepositorySymbolReferenceEdgeEntry,
  right: RepositorySymbolReferenceEdgeEntry,
): number {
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

function isWithinAnyPrefix(path: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) => path === prefix || path.startsWith(prefix));
}

function formatUsageCase(usageCase: SymbolGraphUsageCase): string {
  return [
    usageCase.family,
    usageCase.root,
    usageCase.name,
    usageCase.kind,
    usageCase.usageKind,
    usageCase.referencePath,
  ].join(":");
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function assert(
  condition: unknown,
  message: string,
): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${String(expected)}, got ${String(actual)}`);
  }
}

class InstrumentedInMemoryRepositoryKnowledgeStore extends InMemoryRepositoryKnowledgeStore {
  readCount = 0;
  writeCount = 0;

  override async readSummarySnapshot(): Promise<RepositoryKnowledgeSnapshot | null> {
    this.readCount += 1;
    return super.readSummarySnapshot();
  }

  override async writeSummarySnapshot(
    params: PersistRepositoryKnowledgeRequest,
  ): Promise<RepositoryKnowledgeSnapshot> {
    this.writeCount += 1;
    return super.writeSummarySnapshot(params);
  }
}

await main();
