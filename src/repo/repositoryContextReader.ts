import type { RepoSummary } from "./types.js";
import type { RepositoryKnowledgeSnapshot } from "./repositoryKnowledgeTypes.js";
import type { RetrievalResult } from "../retrieval/types.js";
import type {
  GetRepositoryDependencyPathRequest,
  RepositoryDependencyPath,
  GetRepositoryDependencyNeighborhoodRequest,
  RepositoryDependencyNeighborhood,
  GetRepositoryImpactReportRequest,
  RepositoryImpactReport,
  GetRepositoryExternalDependencyReferencesRequest,
  RepositoryExternalDependencyReferences,
  GetRepositorySymbolDefinitionsRequest,
  RepositorySymbolDefinitions,
  GetRepositorySymbolGraphRequest,
  RepositorySymbolGraph,
  GetRepositorySymbolReferencesRequest,
  RepositorySymbolReferences,
  GetRepositoryProjectSignalsRequest,
  RepositoryProjectSignalsResult,
  GetRepositorySummaryRequest,
  RetrieveRepositoryContextRequest,
} from "./repositoryContextTypes.js";

export interface RepositoryContextReader {
  getSummary(params?: GetRepositorySummaryRequest): Promise<RepoSummary>;
  getKnowledgeSnapshot?(
    params?: GetRepositorySummaryRequest,
  ): Promise<RepositoryKnowledgeSnapshot | null>;
  retrieve(params: RetrieveRepositoryContextRequest): Promise<RetrievalResult>;
  getProjectSignals(
    params?: GetRepositoryProjectSignalsRequest,
  ): Promise<RepositoryProjectSignalsResult>;
  getDependencyPath(
    params: GetRepositoryDependencyPathRequest,
  ): Promise<RepositoryDependencyPath>;
  getDependencyNeighborhood(
    params: GetRepositoryDependencyNeighborhoodRequest,
  ): Promise<RepositoryDependencyNeighborhood>;
  getImpactReport(
    params: GetRepositoryImpactReportRequest,
  ): Promise<RepositoryImpactReport>;
  getExternalDependencyReferences(
    params: GetRepositoryExternalDependencyReferencesRequest,
  ): Promise<RepositoryExternalDependencyReferences>;
  getSymbolDefinitions(
    params: GetRepositorySymbolDefinitionsRequest,
  ): Promise<RepositorySymbolDefinitions>;
  getSymbolGraph(
    params: GetRepositorySymbolGraphRequest,
  ): Promise<RepositorySymbolGraph>;
  getSymbolReferences(
    params: GetRepositorySymbolReferencesRequest,
  ): Promise<RepositorySymbolReferences>;
}
