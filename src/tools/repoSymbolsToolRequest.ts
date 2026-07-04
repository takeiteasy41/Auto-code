import { z } from "zod";
import type {
  GetRepositorySymbolDefinitionsRequest,
} from "../repo/repositoryContextTypes.js";
import { parseToolArgs } from "./toolArgs.js";

const repositorySymbolKinds = [
  "function",
  "class",
  "interface",
  "type",
  "enum",
  "global",
  "namespace",
  "module",
  "const",
  "variable",
  "struct",
  "trait",
  "record",
] as const;

const repoSymbolsToolArgsSchema = z.object({
  name: z.string().min(1),
  kind: z.enum(repositorySymbolKinds).optional(),
  family: z.enum(["js-ts", "python", "java", "go", "rust"]).optional(),
  root: z.string().min(1).optional(),
  path: z.string().min(1).optional(),
  limit: z.number().int().positive().optional(),
  refreshContext: z.boolean().optional(),
});

export type RepoSymbolsToolRequest = z.infer<typeof repoSymbolsToolArgsSchema>;

export function parseRepoSymbolsToolRequest(
  rawArgs: unknown,
): RepoSymbolsToolRequest {
  return parseToolArgs(repoSymbolsToolArgsSchema, rawArgs);
}

export function createRepoSymbolsRequest(
  rawArgs: unknown,
): GetRepositorySymbolDefinitionsRequest {
  const request = parseRepoSymbolsToolRequest(rawArgs);

  return {
    name: request.name,
    kind: request.kind,
    family: request.family,
    root: request.root,
    path: request.path,
    limit: request.limit,
    forceRefresh: request.refreshContext,
  };
}
