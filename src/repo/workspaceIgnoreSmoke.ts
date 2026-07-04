import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildDefaultWorkspaceRipgrepIgnoreArgs } from "./workspaceIgnore.js";
import { scanWorkspaceFiles } from "./workspaceScanner.js";

async function main(): Promise<void> {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "auto-code-workspace-ignore-"));

  try {
    await mkdir(join(workspaceRoot, "src"), { recursive: true });
    await mkdir(join(workspaceRoot, "__pycache__"), { recursive: true });
    await mkdir(join(workspaceRoot, "pkg", "__pycache__"), { recursive: true });

    await writeFile(join(workspaceRoot, "src", "main.py"), "print('ok')\n", "utf8");
    await writeFile(join(workspaceRoot, "module.pyc"), "compiled", "utf8");
    await writeFile(
      join(workspaceRoot, "__pycache__", "module.cpython-311.pyc"),
      "compiled",
      "utf8",
    );
    await writeFile(
      join(workspaceRoot, "pkg", "__pycache__", "helper.cpython-311.pyc"),
      "compiled",
      "utf8",
    );

    const files = await scanWorkspaceFiles({ workspaceRoot });
    assert.deepEqual(
      files.map((file) => file.path),
      ["src/main.py"],
      "workspace scan should ignore Python cache directories and .pyc files",
    );

    const rgIgnoreArgs = buildDefaultWorkspaceRipgrepIgnoreArgs();
    assert(rgIgnoreArgs.includes("!**/__pycache__/**"));
    assert(rgIgnoreArgs.includes("!**/*.pyc"));

    console.log("Workspace ignore smoke passed.");
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
