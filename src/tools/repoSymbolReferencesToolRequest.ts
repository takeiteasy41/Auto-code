import { z } from "zod";
import type {
  GetRepositorySymbolReferencesRequest,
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

const repoSymbolReferencesToolArgsSchema = z.object({
  name: z.string().min(1),
  kind: z.enum(repositorySymbolKinds).optional(),
  family: z.enum(["js-ts", "python", "java", "go", "rust"]).optional(),
  root: z.string().min(1).optional(),
  path: z.string().min(1).optional(),
  definitionPath: z.string().min(1).optional(),
  definitionLine: z.number().int().positive().optional(),
  usageKind: z
    .enum([
      "import",
      "export",
      "call",
      "new",
      "jsx",
      "type",
      "extends",
      "implements",
      "write",
      "read",
    ])
    .optional(),
  resolutionKind: z
    .enum([
      "qualified",
      "import-path",
      "same-package",
      "alias-local",
      "wildcard",
      "call-arity",
    ])
    .optional(),
  resolutionDetail: z.string().min(1).optional(),
  referenceLine: z.number().int().positive().optional(),
  referenceColumn: z.number().int().positive().optional(),
  limit: z.number().int().positive().optional(),
  projectLimit: z.number().int().positive().optional(),
  refreshContext: z.boolean().optional(),
});

export type RepoSymbolReferencesToolRequest = z.infer<
  typeof repoSymbolReferencesToolArgsSchema
>;

export function parseRepoSymbolReferencesToolRequest(
  rawArgs: unknown,
): RepoSymbolReferencesToolRequest {
  return parseToolArgs(repoSymbolReferencesToolArgsSchema, rawArgs);
}

export function createRepoSymbolReferencesRequest(
  rawArgs: unknown,
): GetRepositorySymbolReferencesRequest {
  const request = parseRepoSymbolReferencesToolRequest(rawArgs);

  return {
    name: request.name,
    kind: request.kind,
    family: request.family,
    root: request.root,
    path: request.path,
    definitionPath: request.definitionPath,
    definitionLine: request.definitionLine,
    usageKind: request.usageKind,
    resolutionKind: request.resolutionKind,
    resolutionDetail: request.resolutionDetail,
    referenceLine: request.referenceLine,
    referenceColumn: request.referenceColumn,
    limit: request.limit,
    projectLimit: request.projectLimit,
    forceRefresh: request.refreshContext,
  };
}
