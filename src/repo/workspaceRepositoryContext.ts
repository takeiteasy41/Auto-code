import type { RepositoryContextReader } from "./repositoryContextReader.js";
import type {
  CreateWorkspaceRepositoryContextRequest,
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
import type { RepoSummary } from "./types.js";
import {
  createRepositoryKnowledgeStore,
  type RepositoryKnowledgeStore,
} from "./repositoryKnowledgeStore.js";
import type { RepositoryKnowledgeSnapshot } from "./repositoryKnowledgeTypes.js";
import type { RetrievalResult } from "../retrieval/types.js";
import {
  buildRepositoryDependencyPath,
} from "./repositoryDependencyPath.js";
import {
  buildRepositoryDependencyNeighborhood,
} from "./repositoryDependencyNeighborhood.js";
import {
  buildRepositoryProjectSignalsResult,
} from "./repositoryProjectQuery.js";
import {
  buildRepositoryImpactReport,
} from "./repositoryImpactReport.js";
import {
  loadRepositoryExternalDependencyReferences,
} from "./repositoryExternalDependencyReferences.js";
import { loadRepositorySymbolDefinitions } from "./repositorySymbolDefinitions.js";
import { loadRepositorySymbolGraph } from "./repositorySymbolGraph.js";
import { loadRepositorySymbolReferences } from "./repositorySymbolReferences.js";
import {
  createRepositoryRetrievalBroker,
  type RepositoryRetrievalBroker,
} from "../retrieval/repositoryRetrievalBroker.js";
import {
  createRepositorySummaryStore,
  type RepositorySummaryStore,
} from "./repositorySummaryStore.js";
import { createRepositoryKnowledgeSnapshot } from "./repositoryKnowledgeSnapshot.js";

export class WorkspaceRepositoryContext implements RepositoryContextReader {
  private readonly retrievalBroker: RepositoryRetrievalBroker;
  private readonly summaryStore: RepositorySummaryStore;
  private readonly repositoryKnowledgeStore: RepositoryKnowledgeStore;

  constructor(params: CreateWorkspaceRepositoryContextRequest) {
    const { repositoryKnowledgeStore, workspaceRoot } = params;
    const resolvedKnowledgeStore =
      repositoryKnowledgeStore ??
      createRepositoryKnowledgeStore({ workspaceRoot });

    this.repositoryKnowledgeStore = resolvedKnowledgeStore;
    this.summaryStore = createRepositorySummaryStore({
      workspaceRoot,
      knowledgeStore: resolvedKnowledgeStore,
    });
    this.retrievalBroker = createRepositoryRetrievalBroker({
      workspaceRoot,
      getSummary: request => this.getSummary(request),
    });
  }

  async getSummary(
    params: GetRepositorySummaryRequest = {},
  ): Promise<RepoSummary> {
    return this.summaryStore.getSummary(params);
  }

  async getKnowledgeSnapshot(
    params: GetRepositorySummaryRequest = {},
  ): Promise<RepositoryKnowledgeSnapshot | null> {
    const summary = await this.summaryStore.getSummary(params);
    const snapshot = await this.repositoryKnowledgeStore.readSummarySnapshot();

    return snapshot ?? createRepositoryKnowledgeSnapshot({ summary });
  }

  async retrieve(
    params: RetrieveRepositoryContextRequest,
  ): Promise<RetrievalResult> {
    return this.retrievalBroker.retrieve(params);
  }

  async getProjectSignals(
    params: GetRepositoryProjectSignalsRequest = {},
  ): Promise<RepositoryProjectSignalsResult> {
    const summary = await this.summaryStore.getSummary({
      forceRefresh: params.forceRefresh,
    });

    return buildRepositoryProjectSignalsResult({
      workspaceRoot: summary.workspaceRoot,
      projects: summary.projects,
      family: params.family,
      root: params.root,
      path: params.path,
      primaryOnly: params.primaryOnly,
      limit: params.limit,
    });
  }

  async getDependencyPath(
    params: GetRepositoryDependencyPathRequest,
  ): Promise<RepositoryDependencyPath> {
    const summary = await this.summaryStore.getSummary({
      forceRefresh: params.forceRefresh,
    });

    return buildRepositoryDependencyPath({
      workspaceRoot: summary.workspaceRoot,
      fromPath: params.fromPath,
      toPath: params.toPath,
      direction: params.direction,
      maxDepth: params.maxDepth,
      edges: summary.edges,
    });
  }

  async getDependencyNeighborhood(
    params: GetRepositoryDependencyNeighborhoodRequest,
  ): Promise<RepositoryDependencyNeighborhood> {
    const summary = await this.summaryStore.getSummary({
      forceRefresh: params.forceRefresh,
    });

    return buildRepositoryDependencyNeighborhood({
      workspaceRoot: summary.workspaceRoot,
      path: params.path,
      direction: params.direction,
      depth: params.depth,
      limit: params.limit,
      edges: summary.edges,
    });
  }

  async getExternalDependencyReferences(
    params: GetRepositoryExternalDependencyReferencesRequest,
  ): Promise<RepositoryExternalDependencyReferences> {
    const summary = await this.summaryStore.getSummary({
      forceRefresh: params.forceRefresh,
    });

    return loadRepositoryExternalDependencyReferences({
      workspaceRoot: summary.workspaceRoot,
      name: params.name,
      family: params.family,
      root: params.root,
      path: params.path,
      limit: params.limit,
      projectLimit: params.projectLimit,
      projects: summary.projects,
      references: summary.externalDependencyReferences,
    });
  }

  async getSymbolDefinitions(
    params: GetRepositorySymbolDefinitionsRequest,
  ): Promise<RepositorySymbolDefinitions> {
    const summary = await this.summaryStore.getSummary({
      forceRefresh: params.forceRefresh,
    });

    return loadRepositorySymbolDefinitions({
      workspaceRoot: summary.workspaceRoot,
      name: params.name,
      kind: params.kind,
      family: params.family,
      root: params.root,
      path: params.path,
      limit: params.limit,
      definitions: summary.symbolDefinitions,
    });
  }

  async getSymbolGraph(
    params: GetRepositorySymbolGraphRequest,
  ): Promise<RepositorySymbolGraph> {
    const summary = await this.summaryStore.getSummary({
      forceRefresh: params.forceRefresh,
    });

    return loadRepositorySymbolGraph({
      workspaceRoot: summary.workspaceRoot,
      name: params.name,
      kind: params.kind,
      family: params.family,
      root: params.root,
      path: params.path,
      definitionPath: params.definitionPath,
      definitionLine: params.definitionLine,
      usageKind: params.usageKind,
      resolutionKind: params.resolutionKind,
      resolutionDetail: params.resolutionDetail,
      referenceLine: params.referenceLine,
      referenceColumn: params.referenceColumn,
      limit: params.limit,
      projectLimit: params.projectLimit,
      edgeLimit: params.edgeLimit,
      files: summary.files,
      projects: summary.projects,
      definitions: summary.symbolDefinitions,
      referenceEdges: summary.symbolReferenceEdges,
    });
  }

  async getSymbolReferences(
    params: GetRepositorySymbolReferencesRequest,
  ): Promise<RepositorySymbolReferences> {
    const summary = await this.summaryStore.getSummary({
      forceRefresh: params.forceRefresh,
    });

    if (
      params.resolutionKind ||
      params.resolutionDetail ||
      params.definitionPath ||
      params.definitionLine ||
      params.referenceLine ||
      params.referenceColumn
    ) {
      const graph = await loadRepositorySymbolGraph({
        workspaceRoot: summary.workspaceRoot,
        name: params.name,
        kind: params.kind,
        family: params.family,
        root: params.root,
        path: params.path,
        definitionPath: params.definitionPath,
        definitionLine: params.definitionLine,
        usageKind: params.usageKind,
        resolutionKind: params.resolutionKind,
        resolutionDetail: params.resolutionDetail,
        referenceLine: params.referenceLine,
        referenceColumn: params.referenceColumn,
        limit: params.limit,
        projectLimit: params.projectLimit,
        edgeLimit: params.limit,
        files: summary.files,
        projects: summary.projects,
        definitions: summary.symbolDefinitions,
        referenceEdges: summary.symbolReferenceEdges,
      });
      return createRepositorySymbolReferencesFromGraph(graph);
    }

    return loadRepositorySymbolReferences({
      workspaceRoot: summary.workspaceRoot,
      name: params.name,
      kind: params.kind,
      family: params.family,
      root: params.root,
      path: params.path,
      definitionPath: params.definitionPath,
      definitionLine: params.definitionLine,
      usageKind: params.usageKind,
      resolutionKind: params.resolutionKind,
      resolutionDetail: params.resolutionDetail,
      referenceLine: params.referenceLine,
      referenceColumn: params.referenceColumn,
      limit: params.limit,
      projectLimit: params.projectLimit,
      files: summary.files,
      projects: summary.projects,
      definitions: summary.symbolDefinitions,
      referenceEdges: summary.symbolReferenceEdges,
    });
  }

  async getImpactReport(
    params: GetRepositoryImpactReportRequest,
  ): Promise<RepositoryImpactReport> {
    const summary = await this.summaryStore.getSummary({
      forceRefresh: params.forceRefresh,
    });

    return buildRepositoryImpactReport({
      workspaceRoot: summary.workspaceRoot,
      path: params.path,
      maxDepth: params.maxDepth,
      limit: params.limit,
      projectLimit: params.projectLimit,
      files: summary.files,
      projects: summary.projects,
      edges: summary.edges,
    });
  }
}

export function createWorkspaceRepositoryContext(
  params: CreateWorkspaceRepositoryContextRequest,
): WorkspaceRepositoryContext {
  return new WorkspaceRepositoryContext(params);
}

function createRepositorySymbolReferencesFromGraph(
  graph: RepositorySymbolGraph,
): RepositorySymbolReferences {
  return Object.freeze({
    requestedName: graph.requestedName,
    kind: graph.kind,
    family: graph.family,
    root: graph.root,
    path: graph.path,
    definitionPath: graph.definitionPath,
    definitionLine: graph.definitionLine,
    usageKind: graph.usageKind,
    resolutionKind: graph.resolutionKind,
    resolutionDetail: graph.resolutionDetail,
    referenceLine: graph.referenceLine,
    referenceColumn: graph.referenceColumn,
    projectLimit: graph.projectLimit,
    found: graph.found,
    matchedDefinitionCount: graph.matchedDefinitionCount,
    hiddenDefinitionCount: graph.hiddenDefinitionCount,
    matchedFileCount: graph.matchedFileCount,
    hiddenFileCount: graph.hiddenFileCount,
    matchedProjectCount: graph.matchedProjectCount,
    hiddenProjectCount: graph.hiddenProjectCount,
    totalReferenceCount: graph.totalReferenceCount,
    aggregationMode: graph.aggregationMode,
    narrowingFilters: graph.narrowingFilters,
    definitions: Object.freeze([...graph.definitions]),
    projects: graph.projects,
    files: graph.files,
  });
}
