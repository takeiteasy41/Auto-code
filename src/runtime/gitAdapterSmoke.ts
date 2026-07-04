import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  acceptChangeLedgerEntry,
  appendChangeLedgerEntry,
  createEmptyChangeLedger,
  createFileToolChangeLedgerEntry,
  createShellToolChangeLedgerEntry,
  redoNextChangeLedgerEntry,
  undoLatestChangeLedgerEntry,
} from "./changeLedger.js";
import { buildFileDiffPreview } from "./gitAdapter.js";
import { shellTool } from "../tools/shell.js";
import type { RepositoryContextReader } from "../repo/repositoryContextReader.js";

const repoRoot = resolve(process.cwd());
const demoWorkspaceTemplate = resolve(repoRoot, "examples/demo-workspace");

async function main(): Promise<void> {
  const tempRoot = await mkdtemp(join(tmpdir(), "auto-code-git-adapter-"));
  const workspaceRoot = join(tempRoot, "workspace");
  const filePath = join(workspaceRoot, "src", "example.txt");
  const packageWorkspaceRoot = join(tempRoot, "package-workspace");

  try {
    await mkdir(resolve(workspaceRoot, "src"), { recursive: true });
    await writeFile(filePath, "alpha\nbeta\n", "utf8");

    const preview = buildFileDiffPreview({
      path: "src/example.txt",
      beforeContent: "alpha\nbeta\n",
      afterContent: "alpha\ngamma\n",
    });
    assert.equal(preview.status, "modified");
    assert.match(preview.summary, /\+1 -1/);
    assert.match(preview.previewLines.join("\n"), /- beta/);
    assert.match(preview.previewLines.join("\n"), /\+ gamma/);

    const entry = createFileToolChangeLedgerEntry({
      kind: "apply_patch",
      path: "src/example.txt",
      beforeContent: "alpha\nbeta\n",
      afterContent: "alpha\ngamma\n",
      summary: "Patched src/example.txt.",
      reviewState: "needs-review",
    });
    let ledger = appendChangeLedgerEntry(createEmptyChangeLedger(), entry);
    const acceptance = acceptChangeLedgerEntry(ledger, entry.id);
    assert(acceptance?.kind === "accepted", "expected the patch entry to be accepted");
    ledger = acceptance.ledger;
    await writeFile(filePath, "alpha\ngamma\n", "utf8");

    const undoResult = await undoLatestChangeLedgerEntry({
      ledger,
      workspaceRoot,
    });
    if (!undoResult || undoResult.kind !== "applied") {
      throw new Error("expected undo to succeed for the reversible file change");
    }
    assert.equal(undoResult.entry.reviewState, "reverted");
    assert.match(
      await readFile(filePath, "utf8"),
      /alpha\nbeta\n/,
      "undo should restore the original file content",
    );

    const redoResult = await redoNextChangeLedgerEntry({
      ledger: undoResult.ledger,
      workspaceRoot,
    });
    if (!redoResult || redoResult.kind !== "applied") {
      throw new Error("expected redo to succeed after undo");
    }
    assert.equal(redoResult.entry.reviewState, "accepted");
    assert.match(
      await readFile(filePath, "utf8"),
      /alpha\ngamma\n/,
      "redo should restore the patched file content",
    );

    const shellEntry = createShellToolChangeLedgerEntry({
      command: "npm.cmd test",
      ok: true,
    });
    assert.equal(shellEntry.kind, "verification");
    assert.equal(shellEntry.shellRisk, "package-script");

    await cp(demoWorkspaceTemplate, packageWorkspaceRoot, { recursive: true });
    const packageJsonPath = resolve(packageWorkspaceRoot, "package.json");
    const packageJson = JSON.parse(
      await readFile(packageJsonPath, "utf8"),
    ) as {
      scripts?: Record<string, string>;
    };
    packageJson.scripts = {
      ...(packageJson.scripts ?? {}),
      mark: "node tools/markAutoCode.js",
    };
    await writeFile(
      packageJsonPath,
      `${JSON.stringify(packageJson, null, 2)}\n`,
      "utf8",
    );
    await writeFile(
      resolve(packageWorkspaceRoot, "tools", "markAutoCode.js"),
      [
        'import { mkdirSync, writeFileSync } from "node:fs";',
        'mkdirSync(".auto-code", { recursive: true });',
        'writeFileSync(".auto-code/flag.txt", "marked\\n", "utf8");',
      ].join("\n"),
      "utf8",
    );
    await writeFile(
      resolve(packageWorkspaceRoot, "tools", "writeNodeModules.js"),
      [
        'import { mkdirSync, writeFileSync } from "node:fs";',
        'mkdirSync("node_modules/demo-pkg", { recursive: true });',
        'writeFileSync("node_modules/demo-pkg/flag.txt", "installed\\n", "utf8");',
      ].join("\n"),
      "utf8",
    );
    await writeFile(
      resolve(packageWorkspaceRoot, "tools", "netZeroWrite.js"),
      [
        'import { readFileSync, writeFileSync } from "node:fs";',
        'const path = "src/example.txt";',
        'const original = readFileSync(path, "utf8");',
        'writeFileSync(path, `${original}temporary\\n`, "utf8");',
        'writeFileSync(path, original, "utf8");',
      ].join("\n"),
      "utf8",
    );
    await writeFile(
      resolve(packageWorkspaceRoot, "src", "example.txt"),
      "alpha\nbeta\n",
      "utf8",
    );

    const shellResult = await shellTool.run(
      {
        command: "npm.cmd run seed-bug",
        timeoutMs: 120000,
      },
      {
        workspaceRoot: packageWorkspaceRoot,
        approvalMode: "always",
        role: "implementer",
        runId: "shell-ledger-smoke",
        repositoryContext: null as unknown as RepositoryContextReader,
      },
    );
    assert.equal(shellResult.ok, true);
    assert.equal(shellResult.changeLedgerEntry?.kind, "shell");
    assert.equal(shellResult.changeLedgerEntry?.shellRisk, "package-script");
    assert.equal(shellResult.changeLedgerEntry?.executionStatus, "succeeded");
    assert.equal(shellResult.changeLedgerEntry?.reviewState, "needs-review");
    assert.equal(shellResult.changeLedgerEntry?.affectedFiles.join(","), "src/pricing.js");
    assert.equal(shellResult.changeLedgerEntry?.fileChanges.length, 1);
    assert.match(
      shellResult.changeLedgerEntry?.fileChanges[0]?.diff.previewLines.join("\n") ?? "",
      /unitPrice \* item\.quantity/,
      "package-script shell entries should capture the real workspace diff",
    );

    const packageLedger = appendChangeLedgerEntry(
      createEmptyChangeLedger(),
      shellResult.changeLedgerEntry!,
    );
    const packageUndo = await undoLatestChangeLedgerEntry({
      ledger: packageLedger,
      workspaceRoot: packageWorkspaceRoot,
    });
    assert(packageUndo, "expected package-script shell entries to be undoable");
    assert(packageUndo?.kind === "applied", "expected the package-script shell undo to apply");
    assert.match(
      await readFile(resolve(packageWorkspaceRoot, "src", "pricing.js"), "utf8"),
      /unitPrice \* item\.quantity/,
      "undo should restore the original package-script workspace state",
    );

    const ignoredDirWriteResult = await shellTool.run(
      {
        command: "npm.cmd run mark",
        timeoutMs: 120000,
      },
      {
        workspaceRoot: packageWorkspaceRoot,
        approvalMode: "always",
        role: "implementer",
        runId: "shell-ledger-ignored-dir-smoke",
        repositoryContext: null as unknown as RepositoryContextReader,
      },
    );
    assert.equal(ignoredDirWriteResult.ok, true);
    assert.equal(ignoredDirWriteResult.changeLedgerEntry?.kind, "shell");
    assert.equal(ignoredDirWriteResult.changeLedgerEntry?.shellRisk, "package-script");
    assert.equal(
      ignoredDirWriteResult.changeLedgerEntry?.affectedFiles.join(","),
      ".auto-code/flag.txt",
      "package-script writes under .auto-code should still be tracked as shell workspace changes",
    );
    assert.equal(ignoredDirWriteResult.changeLedgerEntry?.fileChanges.length, 1);
    assert.match(
      ignoredDirWriteResult.changeLedgerEntry?.fileChanges[0]?.diff.previewLines.join("\n") ?? "",
      /\+ marked/,
      "ignored-directory package-script writes should retain a diff preview",
    );

    const nodeModulesWriteResult = await shellTool.run(
      {
        command: "node tools/writeNodeModules.js",
        timeoutMs: 120000,
      },
      {
        workspaceRoot: packageWorkspaceRoot,
        approvalMode: "always",
        role: "implementer",
        runId: "shell-ledger-node-modules-smoke",
        repositoryContext: null as unknown as RepositoryContextReader,
      },
    );
    assert.equal(nodeModulesWriteResult.ok, true);
    assert.equal(nodeModulesWriteResult.changeLedgerEntry?.kind, "shell");
    assert.equal(nodeModulesWriteResult.changeLedgerEntry?.shellRisk, "workspace-write");
    assert.equal(
      nodeModulesWriteResult.changeLedgerEntry?.affectedFiles.join(","),
      "node_modules/demo-pkg/flag.txt",
      "node_modules writes should be captured in shell ledger affected files",
    );
    assert.equal(nodeModulesWriteResult.changeLedgerEntry?.fileChanges.length, 1);
    assert.equal(nodeModulesWriteResult.changeLedgerEntry?.reversible, true);
    const nodeModulesLedger = appendChangeLedgerEntry(
      createEmptyChangeLedger(),
      nodeModulesWriteResult.changeLedgerEntry!,
    );
    const nodeModulesUndo = await undoLatestChangeLedgerEntry({
      ledger: nodeModulesLedger,
      workspaceRoot: packageWorkspaceRoot,
    });
    if (!nodeModulesUndo || nodeModulesUndo.kind !== "applied") {
      throw new Error("expected node_modules write to be undoable");
    }
    assert.equal(
      await fileExists(resolve(packageWorkspaceRoot, "node_modules", "demo-pkg", "flag.txt")),
      false,
      "undo should remove the node_modules file created by the shell command",
    );

    const netZeroWriteResult = await shellTool.run(
      {
        command: "node tools/netZeroWrite.js",
        timeoutMs: 120000,
      },
      {
        workspaceRoot: packageWorkspaceRoot,
        approvalMode: "always",
        role: "implementer",
        runId: "shell-ledger-net-zero-smoke",
        repositoryContext: null as unknown as RepositoryContextReader,
      },
    );
    assert.equal(netZeroWriteResult.ok, true);
    assert.equal(netZeroWriteResult.changeLedgerEntry?.kind, "shell");
    assert.equal(
      netZeroWriteResult.changeLedgerEntry?.affectedFiles.join(","),
      "src/example.txt",
      "net-zero writes should still surface the touched workspace file",
    );
    assert.equal(netZeroWriteResult.changeLedgerEntry?.fileChanges.length, 0);
    assert.equal(netZeroWriteResult.changeLedgerEntry?.reversible, false);
    assert.match(
      netZeroWriteResult.changeLedgerEntry?.summary ?? "",
      /touching 1 workspace path/i,
      "net-zero writes should explain that the command touched the workspace even without a net diff",
    );

    const benignShellResult = await shellTool.run(
      {
        command: "cmd /c echo hello",
        timeoutMs: 120000,
      },
      {
        workspaceRoot: packageWorkspaceRoot,
        approvalMode: "always",
        role: "verifier",
        runId: "shell-ledger-benign-smoke",
        repositoryContext: null as unknown as RepositoryContextReader,
      },
    );
    assert.equal(benignShellResult.ok, true);
    assert.equal(
      benignShellResult.changeLedgerEntry?.kind,
      "verification",
      "benign echo commands should not be promoted into workspace-review shell entries",
    );
    assert.equal(benignShellResult.changeLedgerEntry?.shellRisk, "read-only");
    assert.equal(benignShellResult.changeLedgerEntry?.affectedFiles.length, 0);

    const redirectedWriteResult = await shellTool.run(
      {
        command: "cmd /c echo hello>note.txt",
        timeoutMs: 120000,
      },
      {
        workspaceRoot: packageWorkspaceRoot,
        approvalMode: "always",
        role: "implementer",
        runId: "shell-ledger-redirected-write-smoke",
        repositoryContext: null as unknown as RepositoryContextReader,
      },
    );
    assert.equal(redirectedWriteResult.ok, true);
    assert.equal(redirectedWriteResult.changeLedgerEntry?.kind, "shell");
    assert.equal(redirectedWriteResult.changeLedgerEntry?.shellRisk, "workspace-write");
    assert.equal(redirectedWriteResult.changeLedgerEntry?.reviewState, "needs-review");
    assert.equal(redirectedWriteResult.changeLedgerEntry?.affectedFiles.join(","), "note.txt");
    assert.equal(redirectedWriteResult.changeLedgerEntry?.reversible, true);

    console.log("git adapter smoke passed.");
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await readFile(path, "utf8");
    return true;
  } catch {
    return false;
  }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
