import assert from "node:assert/strict";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { applyPatchTool } from "./applyPatch.js";
import { replaceRangeTool } from "./replaceRange.js";

async function main(): Promise<void> {
  const workspaceRoot = join(
    process.cwd(),
    ".auto-code",
    ".tmp-apply-patch-recovery-smoke",
  );
  await rm(workspaceRoot, { recursive: true, force: true });
  await mkdir(join(workspaceRoot, "src"), { recursive: true });

  const sourcePath = join(workspaceRoot, "src", "widget.ts");
  await writeFile(
    sourcePath,
    [
      "export function bump(value: number) {",
      "  return value + 1;",
      "}",
      "",
    ].join("\r\n"),
    "utf8",
  );

  const missResult = await applyPatchTool.run(
    {
      path: "src/widget.ts",
      search: "  return value+1;",
      replace: "  return value + 2;",
    },
    createToolContext(workspaceRoot),
  );
  assert.equal(missResult.ok, false);
  assert.match(missResult.content, /Search string not found in .*src[\\/]widget\.ts\./);
  assert.match(missResult.content, /SEARCH_FIRST_LINE:   return value\+1;/);
  assert.match(missResult.content, /SIMILAR_CONTEXT:/);
  assert.match(missResult.content, /2:   return value \+ 1;/);
  assert.match(missResult.content, /SUGGESTED_REPLACE_RANGE_CANDIDATE:/);
  assert.match(missResult.content, /"path":"src\/widget\.ts"/);
  assert.match(missResult.content, /"startLine":2/);
  assert.match(missResult.content, /"endLine":2/);
  assert.match(missResult.content, /replace_range/i);

  const topLineSourcePath = join(workspaceRoot, "src", "top-line.ts");
  await writeFile(
    topLineSourcePath,
    [
      "export function topLine() {",
      "  return value + 1;",
      "}",
      "",
    ].join("\n"),
    "utf8",
  );
  const topLineMissResult = await applyPatchTool.run(
    {
      path: "src/top-line.ts",
      search: "export function topline() {",
      replace: "export function topLineRenamed() {",
    },
    createToolContext(workspaceRoot),
  );
  assert.equal(topLineMissResult.ok, false);
  assert.match(topLineMissResult.content, /SUGGESTED_REPLACE_RANGE_CANDIDATE:/);
  assert.match(
    topLineMissResult.content,
    /"startLine":1/,
    "top-line recovery candidate should anchor to line 1",
  );
  assert.match(
    topLineMissResult.content,
    /"endLine":1/,
    "top-line recovery candidate should keep the correct range width",
  );

  const replaceRangeResult = await replaceRangeTool.run(
    {
      path: "src/widget.ts",
      startLine: 2,
      endLine: 2,
      content: "  return value + 2;",
    },
    createToolContext(workspaceRoot),
  );
  assert.equal(replaceRangeResult.ok, true);

  const next = await readFile(sourcePath, "utf8");
  assert.match(next, /\r\n/, "replace_range should preserve CRLF files");
  assert.match(next, /return value \+ 2;/);

  await rm(workspaceRoot, { recursive: true, force: true });
  console.log("Apply-patch recovery smoke passed.");
}

function createToolContext(workspaceRoot: string) {
  const fail = async (): Promise<never> => {
    throw new Error("repository context should not be used in this smoke");
  };

  return {
    workspaceRoot,
    approvalMode: "always" as const,
    role: "single-agent" as const,
    runId: "apply-patch-recovery-smoke",
    repositoryContext: {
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
    },
  };
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
