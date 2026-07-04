import { z } from "zod";
import type {
  GetRepositoryDependencyPathRequest,
} from "../repo/repositoryContextTypes.js";
import { parseToolArgs } from "./toolArgs.js";

const repoDependencyPathToolArgsSchema = z.object({
  fromPath: z.string().min(1),
  toPath: z.string().min(1),
  direction: z.enum(["incoming", "outgoing", "both"]).optional(),
  maxDepth: z.number().int().positive().optional(),
  refreshContext: z.boolean().optional(),
});

export type RepoDependencyPathToolRequest = z.infer<
  typeof repoDependencyPathToolArgsSchema
>;

export function parseRepoDependencyPathToolRequest(
  rawArgs: unknown,
): RepoDependencyPathToolRequest {
  return parseToolArgs(repoDependencyPathToolArgsSchema, rawArgs);
}

export function createRepoDependencyPathRequest(
  rawArgs: unknown,
): GetRepositoryDependencyPathRequest {
  const request = parseRepoDependencyPathToolRequest(rawArgs);

  return {
    fromPath: request.fromPath,
    toPath: request.toPath,
    direction: request.direction,
    maxDepth: request.maxDepth,
    forceRefresh: request.refreshContext,
  };
}
