import type { ToolDefinition } from "../tools/base.js";
import { applyPatchTool } from "../tools/applyPatch.js";
import { grepTool } from "../tools/grep.js";
import { repoImpactTool } from "../tools/repoImpact.js";
import { repoExternalDependencyTool } from "../tools/repoExternalDependency.js";
import { repoSymbolsTool } from "../tools/repoSymbols.js";
import { repoSymbolGraphTool } from "../tools/repoSymbolGraph.js";
import { repoSymbolReferencesTool } from "../tools/repoSymbolReferences.js";
import { repoDependencyPathTool } from "../tools/repoDependencyPath.js";
import { listFilesTool } from "../tools/listFiles.js";
import { repoNeighborsTool } from "../tools/repoNeighbors.js";
import { repoProjectsTool } from "../tools/repoProjects.js";
import { readFileTool } from "../tools/readFile.js";
import { replaceRangeTool } from "../tools/replaceRange.js";
import { repoOverviewTool } from "../tools/repoOverview.js";
import { shellTool } from "../tools/shell.js";
import { writeFileTool } from "../tools/writeFile.js";

export function getDefaultToolSet(): ToolDefinition[] {
  return [
    repoOverviewTool,
    repoProjectsTool,
    repoNeighborsTool,
    repoDependencyPathTool,
    repoImpactTool,
    repoExternalDependencyTool,
    repoSymbolsTool,
    repoSymbolGraphTool,
    repoSymbolReferencesTool,
    listFilesTool,
    readFileTool,
    grepTool,
    applyPatchTool,
    replaceRangeTool,
    writeFileTool,
    shellTool,
  ];
}
