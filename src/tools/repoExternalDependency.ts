import {
  renderRepositoryExternalDependencyReferences,
} from "../repo/repositoryExternalDependencyReferences.js";
import {
  createRepoExternalDependencyRequest,
} from "./repoExternalDependencyToolRequest.js";
import type { ToolDefinition } from "./base.js";

export const repoExternalDependencyTool: ToolDefinition = {
  name: "repo_external_dependency",
  description:
    "Inspect which workspace files and detected project roots reference a given external dependency, optionally scoped to a project family, project root, or workspace path, with configurable file and project-root result limits.",
  argsDescription:
    '{ "name": "@scope/pkg/subpath", "family": "js-ts", "root": "packages/app", "path": "packages/app", "limit": 5, "projectLimit": 2, "refreshContext": true }',
  async run(rawArgs, context) {
    const result = await context.repositoryContext.getExternalDependencyReferences(
      createRepoExternalDependencyRequest(rawArgs),
    );

    return {
      ok: true,
      content: renderRepositoryExternalDependencyReferences(result),
    };
  },
};
