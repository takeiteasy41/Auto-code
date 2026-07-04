import {
  renderRepositoryProjectSignalsResult,
} from "../repo/repositoryProjectRendering.js";
import { createRepoProjectsRequest } from "./repoProjectsToolRequest.js";
import type { ToolDefinition } from "./base.js";

export const repoProjectsTool: ToolDefinition = {
  name: "repo_projects",
  description:
    "Inspect detected project roots, language-family signals, ownership for a given path, and minimal per-root file statistics derived from manifest and config files.",
  argsDescription:
    '{ "path": "src/repo/repositoryProjectSignals.ts", "primaryOnly": true, "family": "js-ts", "limit": 5, "refreshContext": true }',
  async run(rawArgs, context) {
    const result = await context.repositoryContext.getProjectSignals(
      createRepoProjectsRequest(rawArgs),
    );

    return {
      ok: true,
      content: renderRepositoryProjectSignalsResult(result),
    };
  },
};
