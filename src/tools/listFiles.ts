import { readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { z } from "zod";
import { resolveInsideWorkspace } from "../runtime/pathUtils.js";
import {
  shouldIgnoreWorkspaceDirectory,
} from "../repo/workspaceIgnore.js";
import type { ToolDefinition } from "./base.js";

const argsSchema = z.object({
  path: z.string().default("."),
  depth: z.number().int().min(0).max(4).default(2),
});

export const listFilesTool: ToolDefinition = {
  name: "list_files",
  description:
    "List files and directories in the workspace, skipping default generated directories.",
  argsDescription: '{ "path": ".", "depth": 2 }',
  async run(rawArgs, context) {
    const args = argsSchema.parse(rawArgs);
    const safePath = resolveInsideWorkspace(context.workspaceRoot, args.path);
    const relativePath = relative(context.workspaceRoot, safePath) || ".";
    const lines = await walk(context.workspaceRoot, relativePath, args.depth, 0);
    return {
      ok: true,
      content: lines.length > 0 ? lines.join("\n") : "(empty)",
    };
  },
};

async function walk(
  workspaceRoot: string,
  relativePath: string,
  maxDepth: number,
  currentDepth: number,
): Promise<string[]> {
  const absolute = join(workspaceRoot, relativePath);
  const entries = await readdir(absolute, { withFileTypes: true });
  const lines: string[] = [];

  for (const entry of entries) {
    const rel = relative(workspaceRoot, join(absolute, entry.name)).replace(/\\/g, "/");
    if (entry.isDirectory() && shouldIgnoreWorkspaceDirectory(entry.name, rel)) {
      continue;
    }

    lines.push(`${"  ".repeat(currentDepth)}${entry.isDirectory() ? "[D]" : "[F]"} ${rel}`);

    if (entry.isDirectory() && currentDepth < maxDepth) {
      lines.push(...(await walk(workspaceRoot, rel, maxDepth, currentDepth + 1)));
    }
  }

  return lines;
}
