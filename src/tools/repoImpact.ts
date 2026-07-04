import {
  renderRepositoryImpactReport,
} from "../repo/repositoryImpactReport.js";
import { createRepoImpactRequest } from "./repoImpactToolRequest.js";
import type { ToolDefinition } from "./base.js";

export const repoImpactTool: ToolDefinition = {
  name: "repo_impact",
  description:
    "Inspect the transitive local dependency impact of changing a workspace file, including impacted files and detected project roots.",
  argsDescription:
    '{ "path": "src/context/contextBudget.ts", "maxDepth": 3, "limit": 10, "projectLimit": 5, "refreshContext": true }',
  async run(rawArgs, context) {
    const impactReport = await context.repositoryContext.getImpactReport(
      createRepoImpactRequest(rawArgs),
    );

    return {
      ok: true,
      content: renderRepositoryImpactReport(impactReport),
    };
  },
};
