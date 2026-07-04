import { z } from "zod";
import type {
  GetRepositoryProjectSignalsRequest,
} from "../repo/repositoryContextTypes.js";
import { parseToolArgs } from "./toolArgs.js";

const repoProjectsToolArgsSchema = z.object({
  family: z.enum(["js-ts", "python", "java", "go", "rust"]).optional(),
  root: z.string().min(1).optional(),
  path: z.string().min(1).optional(),
  primaryOnly: z.boolean().optional(),
  limit: z.number().int().positive().optional(),
  refreshContext: z.boolean().optional(),
});

export type RepoProjectsToolRequest = z.infer<typeof repoProjectsToolArgsSchema>;

export function parseRepoProjectsToolRequest(
  rawArgs: unknown,
): RepoProjectsToolRequest {
  return parseToolArgs(repoProjectsToolArgsSchema, rawArgs);
}

export function createRepoProjectsRequest(
  rawArgs: unknown,
): GetRepositoryProjectSignalsRequest {
  const request = parseRepoProjectsToolRequest(rawArgs);

  return {
    family: request.family,
    root: request.root,
    path: request.path,
    primaryOnly: request.primaryOnly,
    limit: request.limit,
    forceRefresh: request.refreshContext,
  };
}
