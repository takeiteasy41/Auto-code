import { z } from "zod";
import type {
  GetRepositoryExternalDependencyReferencesRequest,
} from "../repo/repositoryContextTypes.js";
import { parseToolArgs } from "./toolArgs.js";

const repoExternalDependencyToolArgsSchema = z.object({
  name: z.string().min(1),
  family: z.enum(["js-ts", "python", "java", "go", "rust"]).optional(),
  root: z.string().min(1).optional(),
  path: z.string().min(1).optional(),
  limit: z.number().int().positive().optional(),
  projectLimit: z.number().int().positive().optional(),
  refreshContext: z.boolean().optional(),
});

export type RepoExternalDependencyToolRequest = z.infer<
  typeof repoExternalDependencyToolArgsSchema
>;

export function parseRepoExternalDependencyToolRequest(
  rawArgs: unknown,
): RepoExternalDependencyToolRequest {
  return parseToolArgs(repoExternalDependencyToolArgsSchema, rawArgs);
}

export function createRepoExternalDependencyRequest(
  rawArgs: unknown,
): GetRepositoryExternalDependencyReferencesRequest {
  const request = parseRepoExternalDependencyToolRequest(rawArgs);

  return {
    name: request.name,
    family: request.family,
    root: request.root,
    path: request.path,
    limit: request.limit,
    projectLimit: request.projectLimit,
    forceRefresh: request.refreshContext,
  };
}
