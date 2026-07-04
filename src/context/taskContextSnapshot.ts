import type { RepoSummary } from "../repo/types.js";
import type { RepositoryContextReader } from "../repo/repositoryContextReader.js";
import type {
  RepositoryDependencyPath,
  RepositoryDependencyNeighborhood,
  RepositoryImpactReport,
  RepositoryProjectSignalsResult,
} from "../repo/repositoryContextTypes.js";
import type {
  RetrievalResult,
  RetrievalSecondHopReason,
} from "../retrieval/types.js";
import type { ContextPromptBudgetInput } from "./contextBudget.js";
import type { RunMemory } from "../runtime/runMemoryStore.js";
import type { ContextCompactionMode } from "./contextCompactionConfig.js";

export type BuildTaskContextRequest = {
  task: string;
  focusPath?: string;
  disableFocusProjectBias?: boolean;
  disableDependencySymbolContext?: boolean;
  forceRefresh?: boolean;
  priorityPaths?: readonly string[];
};

export type TaskContextReferencedFile = {
  path: string;
  content: string;
};

export type TaskContextSemanticInspectionHints = {
  entryPaths: readonly string[];
  testOraclePaths: readonly string[];
  oracleNames: readonly string[];
  symbolLikeNames: readonly string[];
  constants: readonly string[];
  downstreamTargets: readonly string[];
  verifierPatchContextPresent: boolean;
};

export type TaskContextSemanticInspectionNeighborhoodSource =
  | "retrieval_second_hop"
  | "repository_impact_report"
  | "repository_symbol_graph"
  | "repository_symbol_references"
  | "repository_context_error";

export type TaskContextSemanticInspectionNeighborhoodItem = {
  sourceHint: string;
  resolvedPath: string;
  reason: RetrievalSecondHopReason;
  source?: TaskContextSemanticInspectionNeighborhoodSource;
  detail?: string;
};

export type TaskContextRequest = {
  repositoryContext: RepositoryContextReader;
  task: string;
  focusPath?: string;
  disableFocusProjectBias?: boolean;
  disableDependencySymbolContext?: boolean;
  retrievalLimit?: number;
  forceRefresh?: boolean;
  priorityPaths?: readonly string[];
};

export type TaskContextRetrievalQueryMode =
  | "clean_query"
  | "full_task_fallback";

export type TaskContextRetrievalQueryMetadata = {
  query: string;
  mode: TaskContextRetrievalQueryMode;
  excludedSections: readonly string[];
};

export type TaskContextSnapshotData = {
  task: string;
  retrievalQuery: TaskContextRetrievalQueryMetadata;
  summary: RepoSummary;
  retrieval: RetrievalResult;
  referencedFiles: readonly TaskContextReferencedFile[];
  semanticInspectionHints: TaskContextSemanticInspectionHints;
  semanticInspectionNeighborhood: readonly TaskContextSemanticInspectionNeighborhoodItem[];
  priorityPaths: readonly string[];
  projectInstructions: string | null;
  runMemory: RunMemory | null;
  projectRulesMemory: string | null;
  repositoryKnowledgeMemory: string | null;
  sessionMemory: string | null;
  userPreferencesMemory: string | null;
  focusProjects: RepositoryProjectSignalsResult | null;
  focusNeighborhood: RepositoryDependencyNeighborhood | null;
  focusDependencyPath: RepositoryDependencyPath | null;
  focusImpact: RepositoryImpactReport | null;
};

export type TaskContextPromptSnapshot = Pick<
  TaskContextSnapshotData,
  | "summary"
  | "retrieval"
  | "referencedFiles"
  | "semanticInspectionHints"
  | "semanticInspectionNeighborhood"
  | "priorityPaths"
  | "projectInstructions"
  | "runMemory"
  | "projectRulesMemory"
  | "repositoryKnowledgeMemory"
  | "sessionMemory"
  | "userPreferencesMemory"
  | "focusProjects"
  | "focusNeighborhood"
  | "focusDependencyPath"
  | "focusImpact"
>;

export type RepositoryPromptContextSnapshot = TaskContextPromptSnapshot;

export type TaskContextCountSurfaceSummary = {
  original: number;
  compacted: number;
  truncated: boolean;
};

export type TaskContextPromptSizeSurfaceSummary = {
  originalChars: number;
  compactedChars: number;
  originalLines: number;
  compactedLines: number;
  truncated: boolean;
};

export type TaskContextMemoryLayerSurfaceSummary = {
  label: string;
  present: boolean;
  originalLineCount: number;
  compactedLineCount: number;
  truncated: boolean;
  preview: string | null;
};

export type TaskContextSemanticInspectionHintSurfaceSummary = {
  totalCount: number;
  entryPathCount: number;
  testOraclePathCount: number;
  oracleNameCount: number;
  symbolLikeNameCount: number;
  constantCount: number;
  downstreamTargetCount: number;
  verifierPatchContextPresent: boolean;
  hints: TaskContextSemanticInspectionHints;
};

export type TaskContextSemanticInspectionNeighborhoodSurfaceSummary = {
  totalCount: number;
  originalCount: number;
  promptVisibleCount: number;
  truncated: boolean;
  definitionForSymbolCount: number;
  referenceConsumerCount: number;
  dependencyNeighborCount: number;
  sameModuleConsumerCount: number;
  nearbyAssertionFileCount: number;
  downstreamConsumerCount: number;
  retrievalSecondHopSourceCount: number;
  repositoryImpactReportSourceCount: number;
  repositorySymbolGraphSourceCount: number;
  repositorySymbolReferencesSourceCount: number;
  repositoryContextErrorSourceCount: number;
  activeRepositoryContextCount: number;
  items: readonly TaskContextSemanticInspectionNeighborhoodItem[];
};

export type TaskContextSurfaceSummary = {
  compactionMode: ContextCompactionMode;
  retrievalQuery?: TaskContextRetrievalQueryMetadata;
  priorityPaths: readonly string[];
  referencedFileCount: number;
  semanticInspectionHints: TaskContextSemanticInspectionHintSurfaceSummary;
  semanticInspectionNeighborhood: TaskContextSemanticInspectionNeighborhoodSurfaceSummary;
  promptSize: TaskContextPromptSizeSurfaceSummary;
  truncatedSections: readonly string[];
  retrievalMatches: TaskContextCountSurfaceSummary;
  semanticSecondHopMatches: TaskContextCountSurfaceSummary;
  topDirectories: TaskContextCountSurfaceSummary;
  topExtensions: TaskContextCountSurfaceSummary;
  externalDependencies: TaskContextCountSurfaceSummary;
  memoryLayers: readonly TaskContextMemoryLayerSurfaceSummary[];
};

export type CompactTaskContextSnapshotRequest = {
  snapshot: TaskContextSnapshotData;
  budget?: ContextPromptBudgetInput;
};

export type TaskContextSnapshot = TaskContextSnapshotData & {
  prompt: string;
  promptSnapshot: TaskContextPromptSnapshot;
  surfaceSummary: TaskContextSurfaceSummary;
};
