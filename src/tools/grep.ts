import { exec, execFile } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import {
  DEFAULT_IGNORED_WORKSPACE_DIRECTORY_NAMES,
  buildDefaultWorkspaceRipgrepIgnoreArgs,
} from "../repo/workspaceIgnore.js";
import {
  resolveInsideWorkspace,
  toWorkspaceRelativePath,
} from "../repo/repositoryPathUtils.js";
import type { ToolDefinition } from "./base.js";
import { maybeTruncateToolOutput } from "./outputDiagnostics.js";

const execFileAsync = promisify(execFile);
const execAsync = promisify(exec);
const EXEC_MAX_BUFFER = 1024 * 1024 * 8;
const GREP_OUTPUT_CHAR_LIMIT = 6_000;
const GREP_OUTPUT_LINE_LIMIT = 80;

const argsSchema = z.object({
  pattern: z.string().min(1),
  glob: z.string().optional(),
  path: z.string().min(1).optional(),
}).superRefine((value, context) => {
  if (value.glob && value.path) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "glob cannot be combined with path; choose one grep scope.",
      path: ["path"],
    });
  }
});

type ExecFileAsyncLike = (
  file: string,
  args?: readonly string[] | null,
  options?: {
    cwd?: string;
    maxBuffer?: number;
  },
) => Promise<{
  stdout: string;
  stderr: string;
}>;

type ExecAsyncLike = (
  command: string,
  options?: {
    cwd?: string;
    maxBuffer?: number;
  },
) => Promise<{
  stdout: string;
  stderr: string;
}>;

export type GrepSearchBackend =
  | "rg"
  | "powershell-select-string-fallback"
  | "powershell-select-string-fallback-js-shim";

export type GrepSearchResult = {
  ok: boolean;
  backend: GrepSearchBackend;
  content: string;
};

export const grepTool: ToolDefinition = {
  name: "grep",
  description:
    "Search workspace file contents with ripgrep, using the default generated-directory ignore rules.",
  argsDescription:
    '{ "pattern": "buildEffectiveSystemPrompt", "glob": "*.ts" } or { "pattern": "needle", "path": "src/file.ts" }',
  async run(rawArgs, context) {
    const args = argsSchema.parse(rawArgs);
    const result = await runGrepSearch({
      pattern: args.pattern,
      glob: args.glob,
      path: args.path,
      workspaceRoot: context.workspaceRoot,
    });
    const formatted = formatGrepToolContent(result);
    const output = maybeTruncateToolOutput({
      toolName: "grep",
      outputName: "search results",
      content: formatted,
      charLimit: GREP_OUTPUT_CHAR_LIMIT,
      lineLimit: GREP_OUTPUT_LINE_LIMIT,
      requestedRange: args.path
        ? `path ${args.path}`
        : args.glob
          ? `glob ${args.glob}`
          : "workspace",
      guidance:
        "Use a narrower grep pattern or glob, then read only the relevant line ranges; this was a partial result, not a missing tool result.",
    });

    return {
      ok: result.ok,
      content: output.content,
      diagnostics: output.diagnostic ? [output.diagnostic] : undefined,
    };
  },
};

export async function runGrepSearch(params: {
  pattern: string;
  glob?: string;
  path?: string;
  workspaceRoot: string;
  execFileImpl?: ExecFileAsyncLike;
  execImpl?: ExecAsyncLike;
  platform?: NodeJS.Platform;
}): Promise<GrepSearchResult> {
  const execFileImpl = params.execFileImpl ?? execFileAsync;
  const execImpl = params.execImpl ?? execAsync;
  const rgArgs = buildRipgrepArgs(
    params.pattern,
    params.glob,
    params.path,
    params.workspaceRoot,
  );

  try {
    const { stdout, stderr } = await execFileImpl("rg", rgArgs, {
      cwd: params.workspaceRoot,
      maxBuffer: EXEC_MAX_BUFFER,
    });
    return {
      ok: true,
      backend: "rg",
      content: (stdout || stderr || "No matches found.").trim(),
    };
  } catch (error) {
    if (isRipgrepNoMatchError(error)) {
      return {
        ok: true,
        backend: "rg",
        content: "No matches found.",
      };
    }

    if (shouldFallbackToPowerShellGrep(error, params.platform ?? process.platform)) {
      try {
        const { stdout, stderr } = await execImpl(
          buildPowerShellFallbackCommand({
            workspaceRoot: params.workspaceRoot,
            pattern: params.pattern,
            glob: params.glob,
            path: params.path,
          }),
          {
            cwd: params.workspaceRoot,
            maxBuffer: EXEC_MAX_BUFFER,
          },
        );
        return {
          ok: true,
          backend: "powershell-select-string-fallback",
          content: (stdout || stderr || "No matches found.").trim(),
        };
      } catch (fallbackError) {
        if (
          shouldFallbackToPowerShellGrep(
            fallbackError,
            params.platform ?? process.platform,
          )
        ) {
          try {
            return await runJavaScriptFallbackSearch({
              workspaceRoot: params.workspaceRoot,
              pattern: params.pattern,
              glob: params.glob,
              path: params.path,
            });
          } catch (jsFallbackError) {
            return {
              ok: false,
              backend: "powershell-select-string-fallback-js-shim",
              content:
                `${getExecFailureMessage(error, "ripgrep execution failed.")}\n` +
                `PowerShell fallback failed: ${getExecFailureMessage(fallbackError, "PowerShell fallback failed.")}\n` +
                `JavaScript fallback failed: ${getExecFailureMessage(jsFallbackError, "JavaScript fallback failed.")}`,
            };
          }
        }

        return {
          ok: false,
          backend: "powershell-select-string-fallback",
          content:
            `${getExecFailureMessage(error, "ripgrep execution failed.")}\n` +
            `PowerShell fallback failed: ${getExecFailureMessage(fallbackError, "PowerShell fallback failed.")}`,
        };
      }
    }

    return {
      ok: false,
      backend: "rg",
      content: getExecFailureMessage(error, "ripgrep execution failed."),
    };
  }
}

function buildRipgrepArgs(
  pattern: string,
  glob: string | undefined,
  path: string | undefined,
  workspaceRoot: string,
): string[] {
  const rgArgs = ["-n", "--hidden"];
  rgArgs.push(...buildDefaultWorkspaceRipgrepIgnoreArgs());

  if (glob) {
    rgArgs.push("-g", glob);
  }

  rgArgs.push(pattern, path ? resolveInsideWorkspace(workspaceRoot, path) : workspaceRoot);
  return rgArgs;
}

function formatGrepToolContent(result: GrepSearchResult): string {
  return [
    `BACKEND: ${result.backend}`,
    result.content || "No matches found.",
  ].join("\n");
}

function isRipgrepNoMatchError(error: unknown): boolean {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? (error as { code?: unknown }).code
      : undefined;
  return code === 1 || code === "1";
}

export function shouldFallbackToPowerShellGrep(
  error: unknown,
  platform: NodeJS.Platform,
): boolean {
  if (platform !== "win32") {
    return false;
  }

  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code ?? "")
      : "";
  if (code === "ENOENT" || code === "EPERM" || code === "EACCES") {
    return true;
  }

  const message = getExecFailureMessage(error, "").toLowerCase();
  return (
    message.includes("spawn eperm") ||
    message.includes("spawn eacces") ||
    message.includes("spawn enoent") ||
    message.includes("access is denied")
  );
}

function buildPowerShellFallbackScript(params: {
  workspaceRoot: string;
  pattern: string;
  glob?: string;
  path?: string;
}): string {
  const ignoredDirectoriesPattern = DEFAULT_IGNORED_WORKSPACE_DIRECTORY_NAMES
    .map(escapeRegexForPowerShell)
    .join("|");
  const globLiteral = params.glob
    ? quotePowerShellLiteral(normalizeWindowsGlob(params.glob))
    : "$null";
  const pathScope = normalizeSearchPathScope(params.workspaceRoot, params.path);
  const pathScopeLiteral = pathScope
    ? quotePowerShellLiteral(pathScope)
    : "$null";

  return [
    `$root = [System.IO.Path]::GetFullPath(${quotePowerShellLiteral(params.workspaceRoot)})`,
    `$pattern = ${quotePowerShellLiteral(params.pattern)}`,
    `$glob = ${globLiteral}`,
    `$pathScope = ${pathScopeLiteral}`,
    `$files = Get-ChildItem -LiteralPath $root -Recurse -Force -File -ErrorAction SilentlyContinue`,
    `$files = $files | Where-Object {`,
    `  $relative = $_.FullName.Substring($root.Length).TrimStart('\\', '/').Replace('\\', '/')`,
    `  if ($relative -match '(^|/)(${ignoredDirectoriesPattern})(/|$)') { return $false }`,
    `  if ($relative -match '(^|/)\\.tmp-[^/]+(/|$)') { return $false }`,
    `  if ($relative -like '*.pyc') { return $false }`,
    `  if ($pathScope -and -not ($relative -eq $pathScope -or $relative.StartsWith($pathScope.TrimEnd('/') + '/'))) { return $false }`,
    `  if ($glob -and -not ($relative -like $glob -or $_.Name -like $glob)) { return $false }`,
    `  return $true`,
    `}`,
    `$matches = $files | Select-String -Pattern $pattern -CaseSensitive -ErrorAction SilentlyContinue`,
    `if (-not $matches) { return }`,
    `$matches | ForEach-Object {`,
    `  $relative = $_.Path.Substring($root.Length).TrimStart('\\', '/').Replace('\\', '/')`,
    `  '{0}:{1}:{2}' -f $relative, $_.LineNumber, $_.Line`,
    `}`,
  ].join("; ");
}

function buildPowerShellFallbackCommand(params: {
  workspaceRoot: string;
  pattern: string;
  glob?: string;
  path?: string;
}): string {
  return [
    "powershell.exe",
    "-NoLogo",
    "-NoProfile",
    "-Command",
    `"${buildPowerShellFallbackScript(params).replace(/"/g, '\\"')}"`,
  ].join(" ");
}

async function runJavaScriptFallbackSearch(params: {
  workspaceRoot: string;
  pattern: string;
  glob?: string;
  path?: string;
}): Promise<GrepSearchResult> {
  const matcher = createSearchPatternMatcher(params.pattern);
  const globMatcher = createGlobMatcher(params.glob);
  const pathScope = normalizeSearchPathScope(params.workspaceRoot, params.path);
  const files = await collectSearchableFiles(params.workspaceRoot, "");
  const matches: string[] = [];

  for (const relativePath of files) {
    if (pathScope && !isInsideSearchPathScope(relativePath, pathScope)) {
      continue;
    }

    if (globMatcher && !globMatcher(relativePath)) {
      continue;
    }

    const absolutePath = join(params.workspaceRoot, relativePath);
    const content = await readOptionalUtf8File(absolutePath);
    if (content === null) {
      continue;
    }
    const lines = content.split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index] ?? "";
      if (matcher(line)) {
        matches.push(`${relativePath}:${index + 1}:${line}`);
      }
    }
  }

  return {
    ok: true,
    backend: "powershell-select-string-fallback-js-shim",
    content: matches.join("\n") || "No matches found.",
  };
}

async function collectSearchableFiles(
  workspaceRoot: string,
  relativeDirectory: string,
): Promise<readonly string[]> {
  const directoryPath = relativeDirectory
    ? join(workspaceRoot, relativeDirectory)
    : workspaceRoot;
  const entries = await readOptionalDirectoryEntries(directoryPath);
  if (entries === null) {
    return [];
  }
  const files: string[] = [];

  for (const entry of entries) {
    const relativePath = relativeDirectory
      ? `${relativeDirectory}/${entry.name}`
      : entry.name;
    const normalizedRelativePath = relativePath.replace(/\\/g, "/");

    if (entry.isDirectory()) {
      if (shouldIgnoreRelativeDirectory(normalizedRelativePath)) {
        continue;
      }

      files.push(
        ...await collectSearchableFiles(workspaceRoot, normalizedRelativePath),
      );
      continue;
    }

    if (!entry.isFile() || normalizedRelativePath.toLowerCase().endsWith(".pyc")) {
      continue;
    }

    files.push(normalizedRelativePath);
  }

  return files.sort((left, right) => left.localeCompare(right));
}

async function readOptionalDirectoryEntries(path: string) {
  try {
    return await readdir(path, { withFileTypes: true });
  } catch (error) {
    if (isRecoverableFallbackFilesystemError(error)) {
      return null;
    }
    throw error;
  }
}

async function readOptionalUtf8File(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isRecoverableFallbackFilesystemError(error)) {
      return null;
    }
    throw error;
  }
}

function shouldIgnoreRelativeDirectory(relativePath: string): boolean {
  const directoryName = relativePath.split("/").at(-1) ?? relativePath;
  if (
    DEFAULT_IGNORED_WORKSPACE_DIRECTORY_NAMES.includes(
      directoryName as (typeof DEFAULT_IGNORED_WORKSPACE_DIRECTORY_NAMES)[number],
    )
  ) {
    return true;
  }

  return directoryName.startsWith(".tmp-");
}

function createSearchPatternMatcher(
  pattern: string,
): (line: string) => boolean {
  const regex = new RegExp(pattern);
  return (line) => regex.test(line);
}

function createGlobMatcher(
  glob: string | undefined,
): ((relativePath: string) => boolean) | null {
  if (!glob) {
    return null;
  }

  const normalizedGlob = normalizeWindowsGlob(glob).replace(/\./g, "\\.")
    .replace(/\*/g, ".*").replace(/\?/g, ".");
  const regex = new RegExp(`^${normalizedGlob}$`, "i");
  return (relativePath) =>
    regex.test(relativePath) ||
    regex.test(relativePath.split("/").at(-1) ?? relativePath);
}

function normalizeWindowsGlob(glob: string): string {
  return glob.replace(/\\/g, "/").replace(/\*\*/g, "*");
}

function normalizeSearchPathScope(
  workspaceRoot: string,
  path: string | undefined,
): string | null {
  if (!path) {
    return null;
  }

  const relativePath = toWorkspaceRelativePath(workspaceRoot, path, {
    allowWorkspaceRoot: true,
  }).replace(/\\/g, "/");
  return relativePath === "." ? null : relativePath.replace(/\/+$/g, "");
}

function isInsideSearchPathScope(relativePath: string, pathScope: string): boolean {
  const normalizedPath = relativePath.replace(/\\/g, "/");
  return normalizedPath === pathScope ||
    normalizedPath.startsWith(`${pathScope}/`);
}

function quotePowerShellLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function escapeRegexForPowerShell(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getExecFailureMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function isRecoverableFallbackFilesystemError(error: unknown): boolean {
  if (!(error instanceof Error) || !("code" in error)) {
    return false;
  }

  const code = String(error.code ?? "");
  return code === "EACCES" ||
    code === "EPERM" ||
    code === "ENOENT" ||
    code === "EISDIR" ||
    code === "EINVAL";
}
