import { z } from "zod";
import type {
  GetRepositoryImpactReportRequest,
} from "../repo/repositoryContextTypes.js";
import { parseToolArgs } from "./toolArgs.js";

const repoImpactToolArgsSchema = z.object({
  path: z.string().min(1),
  maxDepth: z.number().int().positive().optional(),
  limit: z.number().int().positive().optional(),
  projectLimit: z.number().int().positive().optional(),
  refreshContext: z.boolean().optional(),
});

export type RepoImpactToolRequest = z.infer<typeof repoImpactToolArgsSchema>;

export function parseRepoImpactToolRequest(
  rawArgs: unknown,
): RepoImpactToolRequest {
  return parseToolArgs(repoImpactToolArgsSchema, rawArgs);
}

export function createRepoImpactRequest(
  rawArgs: unknown,
): GetRepositoryImpactReportRequest {
  const request = parseRepoImpactToolRequest(rawArgs);

  return {
    path: request.path,
    maxDepth: request.maxDepth,
    limit: request.limit,
    projectLimit: request.projectLimit,
    forceRefresh: request.refreshContext,
  };
}
