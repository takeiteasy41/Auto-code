import {
  renderRepositorySymbolDefinitions,
} from "../repo/repositorySymbolDefinitions.js";
import { createRepoSymbolsRequest } from "./repoSymbolsToolRequest.js";
import type { ToolDefinition } from "./base.js";

export const repoSymbolsTool: ToolDefinition = {
  name: "repo_symbols",
  description:
    "Inspect top-level symbol definitions by name across the workspace, optionally filtered by symbol kind or scoped to a project family, project root, or workspace path.",
  argsDescription:
    '{ "name": "buildTaskContextPromptText", "kind": "function", "family": "js-ts", "root": ".", "path": "src/repo", "limit": 5, "refreshContext": true }',
  async run(rawArgs, context) {
    const result = await context.repositoryContext.getSymbolDefinitions(
      createRepoSymbolsRequest(rawArgs),
    );

    return {
      ok: true,
      content: renderRepositorySymbolDefinitions(result),
    };
  },
};
