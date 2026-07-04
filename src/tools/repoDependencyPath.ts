import {
  renderRepositoryDependencyPath,
} from "../repo/repositoryDependencyPath.js";
import { createRepoDependencyPathRequest } from "./repoDependencyPathToolRequest.js";
import type { ToolDefinition } from "./base.js";

export const repoDependencyPathTool: ToolDefinition = {
  name: "repo_dependency_path",
  description:
    "Find the shortest local dependency path between two workspace files, with incoming/outgoing/both traversal modes.",
  argsDescription:
    '{ "fromPath": "src/context/contextCompactionStrategy.ts", "toPath": "src/context/contextBudget.ts", "direction": "outgoing", "maxDepth": 3, "refreshContext": true }',
  async run(rawArgs, context) {
    const dependencyPath = await context.repositoryContext.getDependencyPath(
      createRepoDependencyPathRequest(rawArgs),
    );

    return {
      ok: true,
      content: renderRepositoryDependencyPath(dependencyPath),
    };
  },
};
