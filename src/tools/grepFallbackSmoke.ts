import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  grepTool,
  runGrepSearch,
  shouldFallbackToPowerShellGrep,
} from "./grep.js";

async function main(): Promise<void> {
  const workspaceRoot = join(
    process.cwd(),
    ".auto-code",
    ".tmp-grep-fallback-smoke",
  );
  await rm(workspaceRoot, { recursive: true, force: true });
  await mkdir(join(workspaceRoot, "src"), { recursive: true });
  await writeFile(
    join(workspaceRoot, "src", "example.ts"),
    [
      "export function alpha() {",
      "  return 'needle';",
      "}",
      "",
    ].join("\n"),
    "utf8",
  );

  const mockedFallback = await runGrepSearch({
    pattern: "needle",
    glob: "*.ts",
    workspaceRoot,
    platform: "win32",
    execFileImpl: async (file) => {
      if (file === "rg") {
        throw Object.assign(new Error("spawn EPERM"), {
          code: "EPERM",
        });
      }

      assert.equal(
        file,
        "powershell.exe",
        "PowerShell fallback should be invoked after rg spawn EPERM",
      );
      return {
        stdout: "src/example.ts:2:  return 'needle';",
        stderr: "",
      };
    },
    execImpl: async (command) => {
      assert.match(command, /^powershell\.exe\b/i);
      return {
        stdout: "src/example.ts:2:  return 'needle';",
        stderr: "",
      };
    },
  });
  assert.equal(mockedFallback.ok, true);
  assert.equal(mockedFallback.backend, "powershell-select-string-fallback");
  assert.match(
    mockedFallback.content,
    /^src\/example\.ts:2:/m,
    "fallback output should preserve rg-like path:line formatting",
  );

  await writeFile(
    join(workspaceRoot, "src", "other.py"),
    [
      "needle = 'wrong scope'",
      "",
    ].join("\n"),
    "utf8",
  );
  const scopedPathResult = await runGrepSearch({
    pattern: "needle",
    path: "src/example.ts",
    workspaceRoot,
    platform: "win32",
    execFileImpl: async (file, args) => {
      assert.equal(file, "rg");
      assert(
        (args ?? []).some((arg) => String(arg).replace(/\\/g, "/").endsWith("src/example.ts")),
        "path-scoped rg should search the requested file instead of the whole workspace",
      );
      return {
        stdout: "src/example.ts:2:  return 'needle';",
        stderr: "",
      };
    },
  });
  assert.equal(scopedPathResult.ok, true);
  assert.match(scopedPathResult.content, /^src\/example\.ts:2:/m);

  const scopedJsShimFallback = await runGrepSearch({
    pattern: "needle",
    path: "src/example.ts",
    workspaceRoot,
    platform: "win32",
    execFileImpl: async () => {
      throw Object.assign(new Error("spawn EACCES"), {
        code: "EACCES",
      });
    },
    execImpl: async () => {
      throw Object.assign(new Error("spawn EPERM"), {
        code: "EPERM",
      });
    },
  });
  assert.equal(scopedJsShimFallback.ok, true);
  assert.match(scopedJsShimFallback.content, /^src\/example\.ts:2:/m);
  assert.doesNotMatch(
    scopedJsShimFallback.content,
    /^src\/other\.py:/m,
    "path-scoped JavaScript fallback should not search unrelated files",
  );

  assert.equal(
    shouldFallbackToPowerShellGrep(
      Object.assign(new Error("rg missing"), { code: "ENOENT" }),
      "win32",
    ),
    true,
    "ENOENT should trigger Windows fallback",
  );
  assert.equal(
    shouldFallbackToPowerShellGrep(
      Object.assign(new Error("access is denied"), { code: "EACCES" }),
      "win32",
    ),
    true,
    "EACCES should trigger Windows fallback",
  );

  const scopedPowerShellFallback = await runGrepSearch({
    pattern: "needle",
    path: "src/example.ts",
    workspaceRoot,
    platform: "win32",
    execFileImpl: async () => {
      throw Object.assign(new Error("spawn EACCES"), {
        code: "EACCES",
      });
    },
    execImpl: async (command) => {
      assert.match(command, /\$pathScope = 'src\/example\.ts'/);
      assert.match(
        command,
        /\$relative -eq \$pathScope/,
        "PowerShell fallback should keep path-scoped grep narrow",
      );
      return {
        stdout: "src/example.ts:2:  return 'needle';",
        stderr: "",
      };
    },
  });
  assert.equal(scopedPowerShellFallback.ok, true);
  assert.match(scopedPowerShellFallback.content, /^src\/example\.ts:2:/m);

  const jsShimFallback = await runGrepSearch({
    pattern: "needle",
    glob: "*.ts",
    workspaceRoot,
    platform: "win32",
    execFileImpl: async () => {
      throw Object.assign(new Error("spawn EACCES"), {
        code: "EACCES",
      });
    },
    execImpl: async () => {
      throw Object.assign(new Error("spawn EPERM"), {
        code: "EPERM",
      });
    },
  });
  assert.equal(jsShimFallback.ok, true);
  assert.equal(
    jsShimFallback.backend,
    "powershell-select-string-fallback-js-shim",
  );
  assert.match(jsShimFallback.content, /^src\/example\.ts:2:/m);

  await writeFile(
    join(workspaceRoot, "src", "case-sensitive.ts"),
    [
      "export const Needle = 'UPPER';",
      "",
    ].join("\n"),
    "utf8",
  );
  const caseSensitiveFallback = await runGrepSearch({
    pattern: "needle",
    glob: "*.ts",
    workspaceRoot,
    platform: "win32",
    execFileImpl: async () => {
      throw Object.assign(new Error("spawn EACCES"), {
        code: "EACCES",
      });
    },
    execImpl: async (command) => {
      assert.match(
        command,
        /\b-CaseSensitive\b/,
        "PowerShell fallback command should keep rg-like case-sensitive matching",
      );
      return {
        stdout: "",
        stderr: "",
      };
    },
  });
  assert.doesNotMatch(
    caseSensitiveFallback.content,
    /case-sensitive\.ts:/,
    "PowerShell fallback should stay case-sensitive like rg",
  );

  const toolResult = await grepTool.run(
    {
      pattern: "needle",
      path: "src/example.ts",
    },
    {
      workspaceRoot,
      approvalMode: "always",
      role: "single-agent",
      runId: "grep-fallback-smoke",
      repositoryContext: createUnusedRepositoryContextReader(),
    },
  );
  assert.equal(toolResult.ok, true);
  assert.match(toolResult.content, /^BACKEND: /m);
  assert.match(toolResult.content, /example\.ts:2:/);
  assert.doesNotMatch(toolResult.content, /other\.py:/);

  await rm(workspaceRoot, { recursive: true, force: true });
  console.log("Grep fallback smoke passed.");
}

function createUnusedRepositoryContextReader() {
  const fail = async (): Promise<never> => {
    throw new Error("repository context should not be used in this smoke");
  };

  return {
    getSummary: fail,
    retrieve: fail,
    getDependencyPath: fail,
    getDependencyNeighborhood: fail,
    getProjectSignals: fail,
    getExternalDependencyReferences: fail,
    getImpactReport: fail,
    getSymbolDefinitions: fail,
    getSymbolGraph: fail,
    getSymbolReferences: fail,
  };
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
