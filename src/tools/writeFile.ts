import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import {
  createFileToolChangeLedgerEntry,
  createToolErrorChangeLedgerEntry,
} from "../runtime/changeLedger.js";
import { resolveInsideWorkspace } from "../runtime/pathUtils.js";
import {
  formatPermissionResolutionLines,
  requestApproval,
  type ApprovalRequest,
} from "../runtime/permissions.js";
import type { ToolDefinition } from "./base.js";
import { validatePythonWrite } from "./pythonEditSafety.js";

const argsSchema = z.object({
  path: z.string().min(1),
  content: z.string(),
});

export const writeFileTool: ToolDefinition = {
  name: "write_file",
  description: "Overwrite or create a file inside the workspace.",
  argsDescription: '{ "path": "src/app.ts", "content": "new file contents" }',
  async run(rawArgs, context) {
    const args = argsSchema.parse(rawArgs);
    const path = resolveInsideWorkspace(context.workspaceRoot, args.path);
    const existingContent = await readOptionalFile(path);
    const pythonWriteSafety = validatePythonWrite({
      requestedPath: args.path,
      original: existingContent,
      next: args.content,
    });
    if (!pythonWriteSafety.ok) {
      return {
        ok: false,
        content: pythonWriteSafety.message,
        diagnostics: pythonWriteSafety.diagnostics,
        changeLedgerEntry: createToolErrorChangeLedgerEntry({
          toolName: "write_file",
          args: {
            path: args.path,
          },
          message: pythonWriteSafety.message,
        }) ?? undefined,
      };
    }

    const approvalRequest: ApprovalRequest = {
      mode: context.approvalMode,
      action: "write_file",
      details: `About to write ${path}`,
      workspaceRoot: context.workspaceRoot,
      tool: "write_file",
      targetPath: args.path,
      role: context.role,
      runId: context.runId,
    };

    const resolution = await requestApproval(approvalRequest);
    const permissionLines = formatPermissionResolutionLines(resolution).join("\n");

    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, args.content, "utf8");

    return {
      ok: true,
      content:
        `${permissionLines}\n\n` +
        `WROTE ${path}\n${args.content.length} bytes written.`,
      changeLedgerEntry: createFileToolChangeLedgerEntry({
        kind: "write_file",
        path: args.path,
        beforeContent: existingContent,
        afterContent: args.content,
        summary: existingContent === null
          ? `Created ${args.path}.`
          : `Overwrote ${args.path}.`,
      }),
    };
  },
};

async function readOptionalFile(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return null;
    }

    throw error;
  }
}
