import {
  renderRepositoryDependencyNeighborhood,
} from "../repo/repositoryDependencyNeighborhood.js";
import { createRepoNeighborsRequest } from "./repoNeighborsToolRequest.js";
import type { ToolDefinition } from "./base.js";

export const repoNeighborsTool: ToolDefinition = {
  name: "repo_neighbors",
  description:
    "Inspect local dependency neighbors for a workspace file, with optional bounded transitive traversal.",
  argsDescription:
    '{ "path": "src/repo/workspaceRepositoryContext.ts", "direction": "both", "depth": 2, "limit": 8, "refreshContext": false }',
  async run(rawArgs, context) {
    const neighborhood = await context.repositoryContext.getDependencyNeighborhood(
      createRepoNeighborsRequest(rawArgs),
    );

    return {
      ok: true,
      content: renderRepositoryDependencyNeighborhood(neighborhood),
    };
  },
};
