import type { RepoSummary } from "../repo/types.js";
import type { GetRepositorySummaryRequest } from "../repo/repositorySummaryTypes.js";

export const DEFAULT_RETRIEVAL_LIMIT = 8;

export type RetrievalMatch = {
  path: string;
  score: number;
  reasons: string[];
  neighbors: string[];
};

export type RetrievalScoreEntry = {
  score: number;
  reasons: string[];
};

export type RetrievalScoreMatch = {
  path: string;
  score: number;
  reasons: string[];
};

export type RetrievalResult = {
  query: string;
  matches: RetrievalMatch[];
  semanticSecondHopMatches?: RetrievalMatch[];
};

export type RetrievalSecondHopHints = {
  entryPaths?: readonly string[];
  testOraclePaths?: readonly string[];
  oracleNames?: readonly string[];
  symbolLikeNames?: readonly string[];
  constants?: readonly string[];
  downstreamTargets?: readonly string[];
  verifierPatchContextPresent?: boolean;
};

export type RetrievalSecondHopReason =
  | "entry path"
  | "test oracle path"
  | "definition for symbol"
  | "reference consumer"
  | "dependency neighbor"
  | "oracle implementation peer"
  | "same-module consumer"
  | "nearby assertion file"
  | "downstream consumer";

export type RetrievalSecondHopCandidate = {
  path: string;
  sourceHint: string;
  reason: RetrievalSecondHopReason;
  score: number;
};

export type RetrievalQueryRequest = {
  query: string;
  focusPath?: string;
  disableDependencySymbolContext?: boolean;
  semanticInspectionHints?: RetrievalSecondHopHints;
  secondHopHints?: RetrievalSecondHopHints;
  limit?: number;
  forceRefresh?: boolean;
};

export type RepositoryContentSearchRequest = {
  workspaceRoot: string;
  queryTerms: string[];
  searchContentPaths?: (term: string) => Promise<string[] | null>;
};

export type RepositoryRipgrepSearchRequest = {
  workspaceRoot: string;
  term: string;
};

export type RepositoryPathScoringRequest = {
  files: RepoSummary["files"];
  queryTerms: string[];
};

export type RepositoryRetrievalGraphScoringRequest = {
  workspaceRoot: string;
  edges: RepoSummary["edges"];
  focusPath: string;
  scores: Map<string, RetrievalScoreEntry>;
  maxDistance?: number;
};

export type RepositoryRetrievalProjectScoringRequest = {
  workspaceRoot: string;
  files: RepoSummary["files"];
  projects: RepoSummary["projects"];
  focusPath: string;
  scores: Map<string, RetrievalScoreEntry>;
};

export type RepositoryFileRankingRequest = {
  scores: Map<string, RetrievalScoreEntry>;
  edges: RepoSummary["edges"];
  limit: number;
  focusPath?: string;
};

export type RepositoryRetrievalScoringRequest = {
  scores: Map<string, RetrievalScoreEntry>;
  contentMatches: RetrievalScoreMatch[];
};

export type RepositoryRetrievalNeighborsRequest = {
  edges: RepoSummary["edges"];
  path: string;
};

export type RepositoryRetrievalQueryTermsRequest = {
  query: string;
};

export type RepositoryRetrievalSnapshot = {
  queryTerms: string[];
  orderedQueryTerms: string[];
  scores: Map<string, RetrievalScoreEntry>;
};

export type CreateRepositoryRetrievalBrokerRequest = {
  workspaceRoot: string;
  getSummary: (params?: GetRepositorySummaryRequest) => Promise<RepoSummary>;
};

export type RetrievalRequest = {
  workspaceRoot: string;
  summary: RepoSummary;
  query: string;
  focusPath?: string;
  disableDependencySymbolContext?: boolean;
  semanticInspectionHints?: RetrievalSecondHopHints;
  secondHopHints?: RetrievalSecondHopHints;
  limit?: number;
};
