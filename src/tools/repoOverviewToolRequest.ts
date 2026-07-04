import { z } from "zod";
import { createRepositoryOverviewRenderRequest } from "../repo/repositoryOverviewRequest.js";
import type { RepositoryContextReader } from "../repo/repositoryContextReader.js";
import type { RepositoryOverviewRenderRequest } from "../repo/repositoryOverviewTypes.js";
import { parseToolArgs } from "./toolArgs.js";

const repoOverviewToolArgsSchema = z.object({
  query: z.string().min(1),
  focusPath: z.string().min(1).optional(),
  limit: z.number().int().positive().optional(),
  refreshContext: z.boolean().optional(),
});

export type RepoOverviewToolRequest = z.infer<
  typeof repoOverviewToolArgsSchema
>;

export type CreateRepoOverviewToolRenderRequest = {
  rawArgs: unknown;
  repositoryContext: RepositoryContextReader;
};

export function parseRepoOverviewToolRequest(
  rawArgs: unknown,
): RepoOverviewToolRequest {
  return parseToolArgs(repoOverviewToolArgsSchema, rawArgs);
}

export function createRepoOverviewToolRenderRequest(
  request: CreateRepoOverviewToolRenderRequest,
): RepositoryOverviewRenderRequest {
  const toolRequest = parseRepoOverviewToolRequest(request.rawArgs);

  return createRepositoryOverviewRenderRequest({
    repositoryContext: request.repositoryContext,
    query: toolRequest.query,
    focusPath: toolRequest.focusPath,
    limit: toolRequest.limit,
    forceRefresh: toolRequest.refreshContext,
    retrievalHeading: `Relevant files for query: ${toolRequest.query}`,
  });
}
