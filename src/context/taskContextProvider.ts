import type { RepoSummary } from "../repo/types.js";
import type { RepositoryContextReader } from "../repo/repositoryContextReader.js";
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
} from "../repo/repositoryContextTypes.js";
import type { RetrievalResult } from "../retrieval/types.js";
import type { ContextManager } from "./contextManager.js";
import type {
  BuildTaskContextRequest,
  TaskContextSnapshot,
} from "./taskContextSnapshot.js";

export interface TaskContextProvider extends RepositoryContextReader {
  buildTaskContext(
    params: BuildTaskContextRequest,
  ): Promise<TaskContextSnapshot>;
}

export type CreateBasicTaskContextProviderRequest = {
  repositoryContext: RepositoryContextReader;
  contextManager: ContextManager;
};

export class BasicTaskContextProvider implements TaskContextProvider {
  private readonly repositoryContext: RepositoryContextReader;
  private readonly contextManager: ContextManager;

  constructor(params: CreateBasicTaskContextProviderRequest) {
    this.repositoryContext = params.repositoryContext;
    this.contextManager = params.contextManager;
  }

  async getSummary(
    params: GetRepositorySummaryRequest = {},
  ): Promise<RepoSummary> {
    return this.repositoryContext.getSummary(params);
  }

  async retrieve(
    params: RetrieveRepositoryContextRequest,
  ): Promise<RetrievalResult> {
    return this.repositoryContext.retrieve(params);
  }

  async getDependencyPath(
    params: GetRepositoryDependencyPathRequest,
  ): Promise<RepositoryDependencyPath> {
    return this.repositoryContext.getDependencyPath(params);
  }

  async getDependencyNeighborhood(
    params: GetRepositoryDependencyNeighborhoodRequest,
  ): Promise<RepositoryDependencyNeighborhood> {
    return this.repositoryContext.getDependencyNeighborhood(params);
  }

  async getProjectSignals(
    params: GetRepositoryProjectSignalsRequest = {},
  ): Promise<RepositoryProjectSignalsResult> {
    return this.repositoryContext.getProjectSignals(params);
  }

  async getExternalDependencyReferences(
    params: GetRepositoryExternalDependencyReferencesRequest,
  ): Promise<RepositoryExternalDependencyReferences> {
    return this.repositoryContext.getExternalDependencyReferences(params);
  }

  async getImpactReport(
    params: GetRepositoryImpactReportRequest,
  ): Promise<RepositoryImpactReport> {
    return this.repositoryContext.getImpactReport(params);
  }

  async getSymbolDefinitions(
    params: GetRepositorySymbolDefinitionsRequest,
  ): Promise<RepositorySymbolDefinitions> {
    return this.repositoryContext.getSymbolDefinitions(params);
  }

  async getSymbolGraph(
    params: GetRepositorySymbolGraphRequest,
  ): Promise<RepositorySymbolGraph> {
    return this.repositoryContext.getSymbolGraph(params);
  }

  async getSymbolReferences(
    params: GetRepositorySymbolReferencesRequest,
  ): Promise<RepositorySymbolReferences> {
    return this.repositoryContext.getSymbolReferences(params);
  }

  async buildTaskContext(
    params: BuildTaskContextRequest,
  ): Promise<TaskContextSnapshot> {
    return this.contextManager.buildTaskContext(params);
  }
}

export function createBasicTaskContextProvider(
  params: CreateBasicTaskContextProviderRequest,
): TaskContextProvider {
  return new BasicTaskContextProvider(params);
}
