import {
  renderRepositorySymbolReferences,
} from "../repo/repositorySymbolReferences.js";
import {
  createRepoSymbolReferencesRequest,
} from "./repoSymbolReferencesToolRequest.js";
import type { ToolDefinition } from "./base.js";

export const repoSymbolReferencesTool: ToolDefinition = {
  name: "repo_symbol_references",
  description:
    "Inspect which workspace source files and detected project roots reference a symbol name; JS/TS queries prefer semantic TypeScript definition-reference edges, while other languages fall back to lightweight text matching. Results include reference counts and line numbers, and can be filtered by symbol kind, definition path/line, semantic usage kind, resolution kind/detail, reference line/column, project family, project root, or workspace path.",
  argsDescription:
    '{ "name": "buildTaskContextPromptText", "kind": "function", "family": "js-ts", "root": ".", "path": "src", "definitionPath": "src/context/buildTaskContextPromptText.ts", "definitionLine": 42, "usageKind": "call", "resolutionKind": "qualified", "resolutionDetail": "buildTaskContextPromptText", "referenceLine": 42, "referenceColumn": 17, "limit": 5, "projectLimit": 3, "refreshContext": true }',
  async run(rawArgs, context) {
    const result = await context.repositoryContext.getSymbolReferences(
      createRepoSymbolReferencesRequest(rawArgs),
    );

    return {
      ok: true,
      content: renderRepositorySymbolReferences(result),
    };
  },
};
