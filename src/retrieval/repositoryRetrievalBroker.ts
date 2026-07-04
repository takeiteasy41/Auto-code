import { retrieveRelevantFiles } from "./repositoryRetrieval.js";
import {
  DEFAULT_RETRIEVAL_LIMIT,
  type CreateRepositoryRetrievalBrokerRequest,
  type RetrievalQueryRequest,
  type RetrievalRequest,
  type RetrievalResult,
} from "./types.js";

export interface RepositoryRetrievalBroker {
  retrieve(params: RetrievalQueryRequest): Promise<RetrievalResult>;
}

export class DefaultRepositoryRetrievalBroker
  implements RepositoryRetrievalBroker
{
  private readonly workspaceRoot: string;
  private readonly getSummary: CreateRepositoryRetrievalBrokerRequest["getSummary"];

  constructor(config: CreateRepositoryRetrievalBrokerRequest) {
    this.workspaceRoot = config.workspaceRoot;
    this.getSummary = config.getSummary;
  }

  async retrieve(params: RetrievalQueryRequest): Promise<RetrievalResult> {
    const summary = await this.getSummary({
      forceRefresh: params.forceRefresh,
    });
    const retrievalRequest: RetrievalRequest = {
      workspaceRoot: this.workspaceRoot,
      summary,
      query: params.query,
      focusPath: params.focusPath,
      disableDependencySymbolContext: params.disableDependencySymbolContext,
      semanticInspectionHints: params.semanticInspectionHints,
      secondHopHints: params.secondHopHints,
      limit: params.limit ?? DEFAULT_RETRIEVAL_LIMIT,
    };

    return retrieveRelevantFiles(retrievalRequest);
  }
}

export function createRepositoryRetrievalBroker(
  config: CreateRepositoryRetrievalBrokerRequest,
): RepositoryRetrievalBroker {
  return new DefaultRepositoryRetrievalBroker(config);
}
