import { readFile, writeFile } from "node:fs/promises";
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
import { validatePythonEdit } from "./pythonEditSafety.js";

const argsSchema = z.object({
  path: z.string().min(1),
  startLine: z.number().int(),
  endLine: z.number().int(),
  content: z.string(),
});

export const replaceRangeTool: ToolDefinition = {
  name: "replace_range",
  description:
    "Replace an existing inclusive line range in a file with new content. Prefer this over brittle exact-string patching on Windows.",
  argsDescription:
    '{ "path": "src/app.ts", "startLine": 10, "endLine": 18, "content": "replacement lines" }',
  async run(rawArgs, context) {
    const parsedArgs = argsSchema.safeParse(rawArgs);
    if (!parsedArgs.success) {
      const message = buildReplaceRangeInvalidArgsMessage(rawArgs, parsedArgs.error);
      return {
        ok: false,
        content: message,
        changeLedgerEntry: createToolErrorChangeLedgerEntry({
          toolName: "replace_range",
          args: coerceReplaceRangeErrorArgs(rawArgs),
          message,
        }) ?? undefined,
      };
    }

    const args = parsedArgs.data;
    if (args.startLine <= 0 || args.endLine <= 0) {
      const message =
        `Invalid line range for ${args.path}: startLine=${args.startLine}, endLine=${args.endLine}. Line numbers must be positive integers.`;
      return {
        ok: false,
        content: message,
        changeLedgerEntry: createToolErrorChangeLedgerEntry({
          toolName: "replace_range",
          args: {
            path: args.path,
            startLine: args.startLine,
            endLine: args.endLine,
          },
          message,
        }) ?? undefined,
      };
    }

    if (args.endLine < args.startLine) {
      const message = `Invalid line range for ${args.path}: startLine=${args.startLine}, endLine=${args.endLine}`;
      return {
        ok: false,
        content: message,
        changeLedgerEntry: createToolErrorChangeLedgerEntry({
          toolName: "replace_range",
          args: {
            path: args.path,
            startLine: args.startLine,
            endLine: args.endLine,
          },
          message,
        }) ?? undefined,
      };
    }

    const path = resolveInsideWorkspace(context.workspaceRoot, args.path);
    const original = await readFile(path, "utf8");
    const eol = original.includes("\r\n") ? "\r\n" : "\n";
    const lines = original.split(/\r?\n/);
    if (args.startLine > lines.length + 1 || args.endLine > lines.length) {
      const message =
        `Line range out of bounds for ${path}: file has ${lines.length} lines, requested ${args.startLine}-${args.endLine}`;
      return {
        ok: false,
        content: message,
        changeLedgerEntry: createToolErrorChangeLedgerEntry({
          toolName: "replace_range",
          args: {
            path: args.path,
            startLine: args.startLine,
            endLine: args.endLine,
          },
          message,
        }) ?? undefined,
      };
    }

    const replacementLines = args.content.split(/\r?\n/);
    const startIndex = args.startLine - 1;
    const endIndex = args.endLine;
    const nextLines = [
      ...lines.slice(0, startIndex),
      ...replacementLines,
      ...lines.slice(endIndex),
    ];
    const next = nextLines.join(eol);
    const pythonEditSafety = validatePythonEdit({
      requestedPath: args.path,
      original,
      next,
      startLine: args.startLine,
      endLine: args.endLine,
      replacementContent: args.content,
    });
    if (!pythonEditSafety.ok) {
      return {
        ok: false,
        content: pythonEditSafety.message,
        diagnostics: pythonEditSafety.diagnostics,
        changeLedgerEntry: createToolErrorChangeLedgerEntry({
          toolName: "replace_range",
          args: {
            path: args.path,
            startLine: args.startLine,
            endLine: args.endLine,
          },
          message: pythonEditSafety.message,
        }) ?? undefined,
      };
    }

    const approvalRequest: ApprovalRequest = {
      mode: context.approvalMode,
      action: "write_file",
      details:
        `About to replace lines ${args.startLine}-${args.endLine} in ${path}\n` +
        `Replacement preview: ${truncate(args.content)}`,
      workspaceRoot: context.workspaceRoot,
      tool: "write_file",
      targetPath: args.path,
      role: context.role,
      runId: context.runId,
    };

    const resolution = await requestApproval(approvalRequest);
    const permissionLines = formatPermissionResolutionLines(resolution).join("\n");

    await writeFile(path, next, "utf8");

    return {
      ok: true,
      content:
        `${permissionLines}\n\n` +
        `PATCHED ${path}\nrange=${args.startLine}-${args.endLine}`,
      changeLedgerEntry: createFileToolChangeLedgerEntry({
        kind: "write_file",
        path: args.path,
        beforeContent: original,
        afterContent: next,
        summary: `Replaced lines ${args.startLine}-${args.endLine} in ${args.path}.`,
      }),
    };
  },
};

function truncate(value: string): string {
  return value.length > 160 ? `${value.slice(0, 160)}...` : value;
}

function buildReplaceRangeInvalidArgsMessage(
  rawArgs: Record<string, unknown>,
  error: z.ZodError,
): string {
  const path = typeof rawArgs.path === "string" && rawArgs.path.trim().length > 0
    ? rawArgs.path
    : "(unknown path)";
  const issues = error.issues
    .filter((issue) =>
      issue.path[0] === "startLine" || issue.path[0] === "endLine"
    )
    .map((issue) => `${String(issue.path[0])}: ${issue.message}`);
  const details = issues.length > 0
    ? issues.join(" | ")
    : error.issues.map((issue) => issue.message).join(" | ");

  return `Invalid line range for ${path}: ${details}`;
}

function coerceReplaceRangeErrorArgs(
  rawArgs: Record<string, unknown>,
): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  if (typeof rawArgs.path === "string") {
    next.path = rawArgs.path;
  }
  if ("startLine" in rawArgs) {
    next.startLine = rawArgs.startLine;
  }
  if ("endLine" in rawArgs) {
    next.endLine = rawArgs.endLine;
  }
  return next;
}
