import { z } from "zod";
import type {
  GetRepositoryDependencyNeighborhoodRequest,
} from "../repo/repositoryContextTypes.js";
import { parseToolArgs } from "./toolArgs.js";

const repoNeighborsToolArgsSchema = z.object({
  path: z.string().min(1),
  direction: z.enum(["incoming", "outgoing", "both"]).optional(),
  depth: z.number().int().positive().optional(),
  limit: z.number().int().positive().optional(),
  refreshContext: z.boolean().optional(),
});

export type RepoNeighborsToolRequest = z.infer<
  typeof repoNeighborsToolArgsSchema
>;

export function parseRepoNeighborsToolRequest(
  rawArgs: unknown,
): RepoNeighborsToolRequest {
  return parseToolArgs(repoNeighborsToolArgsSchema, rawArgs);
}

export function createRepoNeighborsRequest(
  rawArgs: unknown,
): GetRepositoryDependencyNeighborhoodRequest {
  const request = parseRepoNeighborsToolRequest(rawArgs);

  return {
    path: request.path,
    direction: request.direction,
    depth: request.depth,
    limit: request.limit,
    forceRefresh: request.refreshContext,
  };
}
