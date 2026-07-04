import {
  renderRepositoryOverviewText,
} from "../repo/repositoryOverviewReport.js";
import { createRepoOverviewToolRenderRequest } from "./repoOverviewToolRequest.js";
import type { ToolDefinition } from "./base.js";

export const repoOverviewTool: ToolDefinition = {
  name: "repo_overview",
  description:
    "Summarize repository structure, dependency hints, and relevant files for a query, optionally biased toward a focus path.",
  argsDescription:
    '{ "query": "where is auth implemented", "focusPath": "src/auth/service.ts", "limit": 3, "refreshContext": true }',
  async run(rawArgs, context) {
    const content = await renderRepositoryOverviewText(
      createRepoOverviewToolRenderRequest({
        rawArgs,
        repositoryContext: context.repositoryContext,
      }),
    );

    return {
      ok: true,
      content,
    };
  },
};
