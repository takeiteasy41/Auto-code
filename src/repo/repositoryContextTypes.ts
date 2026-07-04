import type { RepositoryKnowledgeStore } from "./repositoryKnowledgeStore.js";
import type { RetrievalQueryRequest } from "../retrieval/types.js";
import type {
  ExtensionSummary,
  RepositoryProjectFamily,
  RepositoryProjectModel,
  RepositorySymbolDefinitionEntry,
  RepositorySymbolSemanticCoverage,
  RepositorySymbolKind,
  RepositorySymbolReferenceResolutionKind,
  RepositorySymbolReferenceUsageKind,
} from "./types.js";
export type { GetRepositorySummaryRequest } from "./repositorySummaryTypes.js";
export type {
  RepositoryProjectDirectoryRoles,
  RepositoryProjectModel,
  RepositorySymbolKind,
} from "./types.js";

export type CreateWorkspaceRepositoryContextRequest = {
  workspaceRoot: string;
  repositoryKnowledgeStore?: RepositoryKnowledgeStore;
};

export type RetrieveRepositoryContextRequest = RetrievalQueryRequest;

export type RepositoryDependencyDirection = "incoming" | "outgoing" | "both";

export type GetRepositoryProjectSignalsRequest = {
  family?: RepositoryProjectFamily;
  root?: string;
  path?: string;
  primaryOnly?: boolean;
  limit?: number;
  forceRefresh?: boolean;
};

export type GetRepositoryDependencyNeighborhoodRequest = {
  path: string;
  direction?: RepositoryDependencyDirection;
  depth?: number;
  limit?: number;
  forceRefresh?: boolean;
};

export type GetRepositoryDependencyPathRequest = {
  fromPath: string;
  toPath: string;
  direction?: RepositoryDependencyDirection;
  maxDepth?: number;
  forceRefresh?: boolean;
};

export type GetRepositoryExternalDependencyReferencesRequest = {
  name: string;
  family?: RepositoryProjectFamily;
  root?: string;
  path?: string;
  limit?: number;
  projectLimit?: number;
  forceRefresh?: boolean;
};

export type GetRepositorySymbolDefinitionsRequest = {
  name: string;
  kind?: RepositorySymbolKind;
  family?: RepositoryProjectFamily;
  root?: string;
  path?: string;
  limit?: number;
  forceRefresh?: boolean;
};

export type GetRepositorySymbolReferencesRequest = {
  name: string;
  kind?: RepositorySymbolKind;
  family?: RepositoryProjectFamily;
  root?: string;
  path?: string;
  definitionPath?: string;
  definitionLine?: number;
  usageKind?: RepositorySymbolReferenceUsageKind;
  resolutionKind?: RepositorySymbolReferenceResolutionKind;
  resolutionDetail?: string;
  referenceLine?: number;
  referenceColumn?: number;
  limit?: number;
  projectLimit?: number;
  forceRefresh?: boolean;
};

export type GetRepositorySymbolGraphRequest = {
  name: string;
  kind?: RepositorySymbolKind;
  family?: RepositoryProjectFamily;
  root?: string;
  path?: string;
  definitionPath?: string;
  definitionLine?: number;
  usageKind?: RepositorySymbolReferenceUsageKind;
  resolutionKind?: RepositorySymbolReferenceResolutionKind;
  resolutionDetail?: string;
  referenceLine?: number;
  referenceColumn?: number;
  limit?: number;
  projectLimit?: number;
  edgeLimit?: number;
  forceRefresh?: boolean;
};

export type GetRepositoryImpactReportRequest = {
  path: string;
  maxDepth?: number;
  limit?: number;
  projectLimit?: number;
  forceRefresh?: boolean;
};

export type RepositoryDependencyNeighbor = {
  path: string;
  depth: number;
};

export type RepositoryDependencyNeighborhood = {
  path: string;
  direction: RepositoryDependencyDirection;
  depth: number;
  shared: readonly RepositoryDependencyNeighbor[];
  incoming: readonly RepositoryDependencyNeighbor[];
  outgoing: readonly RepositoryDependencyNeighbor[];
};

export type RepositoryDependencyPath = {
  fromPath: string;
  toPath: string;
  direction: RepositoryDependencyDirection;
  maxDepth: number | null;
  found: boolean;
  edgeCount: number;
  path: readonly string[];
  steps: readonly RepositoryDependencyPathStep[];
};

export type RepositoryDependencyPathStep = {
  fromPath: string;
  toPath: string;
  direction: RepositoryDependencyDirection;
};

export type RepositoryExternalDependencyReference = {
  path: string;
  count: number;
};

export type RepositorySymbolDefinition = RepositorySymbolDefinitionEntry;

export type RepositoryExternalDependencyProjectReference = {
  root: string;
  families: readonly RepositoryProjectFamily[];
  matchedFileCount: number;
  totalReferenceCount: number;
};

export type RepositorySymbolReference = {
  path: string;
  count: number;
  lines: readonly number[];
  snippets: readonly string[];
  usageKinds: readonly RepositorySymbolReferenceUsageKind[];
  hiddenLineCount: number;
  definitionLines: readonly number[];
  hiddenDefinitionLineCount: number;
};

export type RepositorySymbolReferenceProject = {
  root: string;
  families: readonly RepositoryProjectFamily[];
  matchedFileCount: number;
  totalReferenceCount: number;
};

export type RepositorySymbolAggregationMode =
  | "single-definition"
  | "multi-definition"
  | "same-root-multi-definition";

export type RepositorySymbolNarrowingFilter =
  | "definitionPath/definitionLine"
  | "referenceLine/referenceColumn"
  | "resolutionKind/resolutionDetail";

export type RepositorySymbolGraphEdge = {
  definitionName: string;
  definitionKind: RepositorySymbolKind;
  definitionPath: string;
  definitionLine: number;
  referencePath: string;
  referenceLine: number;
  referenceColumn: number;
  usageKind: RepositorySymbolReferenceUsageKind;
  snippet: string;
  source: "semantic" | "text";
  resolutionKind?: RepositorySymbolReferenceResolutionKind | null;
  resolutionDetail?: string | null;
};

export type RepositorySymbolGraphDefinition = RepositorySymbolDefinition & {
  matchedFileCount: number;
  totalReferenceCount: number;
};

export type RepositoryImpactFile = {
  path: string;
  depth: number;
};

export type RepositoryImpactProject = {
  root: string;
  families: readonly RepositoryProjectFamily[];
  impactedFileCount: number;
  nearestDepth: number;
};

export type RepositoryExternalDependencyReferences = {
  requestedName: string;
  normalizedName: string;
  family: RepositoryProjectFamily | null;
  root: string | null;
  path: string | null;
  projectLimit: number | null;
  found: boolean;
  totalReferenceCount: number;
  matchedFileCount: number;
  hiddenFileCount: number;
  matchedProjectCount: number;
  hiddenProjectCount: number;
  projects: readonly RepositoryExternalDependencyProjectReference[];
  files: readonly RepositoryExternalDependencyReference[];
};

export type RepositorySymbolDefinitions = {
  requestedName: string;
  kind: RepositorySymbolKind | null;
  family: RepositoryProjectFamily | null;
  root: string | null;
  path: string | null;
  found: boolean;
  matchedDefinitionCount: number;
  hiddenDefinitionCount: number;
  definitions: readonly RepositorySymbolDefinition[];
};

export type RepositorySymbolReferences = {
  requestedName: string;
  kind: RepositorySymbolKind | null;
  family: RepositoryProjectFamily | null;
  root: string | null;
  path: string | null;
  definitionPath: string | null;
  definitionLine: number | null;
  usageKind: RepositorySymbolReferenceUsageKind | null;
  resolutionKind: RepositorySymbolReferenceResolutionKind | null;
  resolutionDetail: string | null;
  referenceLine: number | null;
  referenceColumn: number | null;
  projectLimit: number | null;
  found: boolean;
  matchedDefinitionCount: number;
  hiddenDefinitionCount: number;
  matchedFileCount: number;
  hiddenFileCount: number;
  matchedProjectCount: number;
  hiddenProjectCount: number;
  totalReferenceCount: number;
  aggregationMode: RepositorySymbolAggregationMode;
  narrowingFilters: readonly RepositorySymbolNarrowingFilter[];
  definitions: readonly RepositorySymbolDefinition[];
  projects: readonly RepositorySymbolReferenceProject[];
  files: readonly RepositorySymbolReference[];
};

export type RepositorySymbolGraph = {
  requestedName: string;
  kind: RepositorySymbolKind | null;
  family: RepositoryProjectFamily | null;
  root: string | null;
  path: string | null;
  definitionPath: string | null;
  definitionLine: number | null;
  usageKind: RepositorySymbolReferenceUsageKind | null;
  resolutionKind: RepositorySymbolReferenceResolutionKind | null;
  resolutionDetail: string | null;
  referenceLine: number | null;
  referenceColumn: number | null;
  projectLimit: number | null;
  edgeLimit: number;
  found: boolean;
  semanticGraphAvailable: boolean;
  semanticCoverage: RepositorySymbolSemanticCoverage;
  matchedDefinitionCount: number;
  hiddenDefinitionCount: number;
  matchedFileCount: number;
  hiddenFileCount: number;
  matchedProjectCount: number;
  hiddenProjectCount: number;
  totalReferenceCount: number;
  matchedEdgeCount: number;
  matchedSemanticEdgeCount: number;
  matchedTextEdgeCount: number;
  visibleSemanticEdgeCount: number;
  visibleTextEdgeCount: number;
  hiddenEdgeCount: number;
  aggregationMode: RepositorySymbolAggregationMode;
  narrowingFilters: readonly RepositorySymbolNarrowingFilter[];
  definitions: readonly RepositorySymbolGraphDefinition[];
  projects: readonly RepositorySymbolReferenceProject[];
  files: readonly RepositorySymbolReference[];
  edges: readonly RepositorySymbolGraphEdge[];
};

export type RepositoryImpactReport = {
  path: string;
  maxDepth: number | null;
  limit: number | null;
  projectLimit: number | null;
  found: boolean;
  impactedFileCount: number;
  hiddenFileCount: number;
  impactedProjectCount: number;
  hiddenProjectCount: number;
  projects: readonly RepositoryImpactProject[];
  files: readonly RepositoryImpactFile[];
};

export type RepositoryProjectSignalsResult = {
  workspaceRoot: string;
  family: RepositoryProjectFamily | null;
  root: string | null;
  path: string | null;
  primaryOnly: boolean;
  totalProjectCount: number;
  matchedProjectCount: number;
  hiddenMatchedProjectCount: number;
  primaryProject: RepositoryProjectModel | null;
  projects: readonly RepositoryProjectModel[];
};
