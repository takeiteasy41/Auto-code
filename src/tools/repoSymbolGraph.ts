import {
  renderRepositorySymbolGraph,
} from "../repo/repositorySymbolGraph.js";
import {
  createRepoSymbolGraphRequest,
} from "./repoSymbolGraphToolRequest.js";
import type { ToolDefinition } from "./base.js";

export const repoSymbolGraphTool: ToolDefinition = {
  name: "repo_symbol_graph",
  description:
    "Inspect an explicit symbol graph view for a symbol. JS/TS queries prefer persisted TypeScript semantic definition-reference edges, label them with usage kinds like import/export/call/new/jsx/type/extends/implements/write/read, and can optionally filter to a specific usage kind, definition path/line, resolution kind/detail, or reference line/column; Python/Go/Java/Rust queries can also emit explicit source=text edges in single-definition and selected multi-definition lightweight fallback scenarios.",
  argsDescription:
    '{ "name": "buildTaskContextPromptText", "kind": "function", "family": "js-ts", "root": ".", "path": "src", "definitionPath": "src/context/buildTaskContextPromptText.ts", "definitionLine": 42, "usageKind": "call", "resolutionKind": "qualified", "resolutionDetail": "buildTaskContextPromptText", "referenceLine": 42, "referenceColumn": 17, "limit": 5, "projectLimit": 3, "edgeLimit": 10, "refreshContext": true }',
  async run(rawArgs, context) {
    const result = await context.repositoryContext.getSymbolGraph(
      createRepoSymbolGraphRequest(rawArgs),
    );

    return {
      ok: true,
      content: renderRepositorySymbolGraph(result),
    };
  },
};
