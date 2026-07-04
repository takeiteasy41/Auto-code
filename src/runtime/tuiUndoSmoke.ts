import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { exec as execCallback } from "node:child_process";
import { promisify } from "node:util";
import { spawnTuiSmokeHarness } from "./tuiSmokeHarness.js";

const execAsync = promisify(execCallback);
const repoRoot = resolve(process.cwd());
const demoWorkspaceTemplate = resolve(repoRoot, "examples/demo-workspace");

async function main(): Promise<void> {
  const tempRoot = await mkdtemp(join(tmpdir(), "auto-code-undo-"));
  const workspaceRoot = join(tempRoot, "workspace");
  const userHome = join(tempRoot, "user-home");
  const pricingPath = join(workspaceRoot, "src", "pricing.js");
  const sessionsDir = join(workspaceRoot, ".auto-code", "sessions");
  let harness: ReturnType<typeof spawnTuiSmokeHarness> | null = null;

  try {
    await cp(demoWorkspaceTemplate, workspaceRoot, { recursive: true });
    await runNodeScript(resolve(workspaceRoot, "tools/seedBug.js"), workspaceRoot);

    harness = spawnTuiSmokeHarness({
      command: [
        process.execPath,
        resolve(repoRoot, "dist/index.js"),
        "--provider",
        "mock",
        "--agent-mode",
        "multi",
        "--approval",
        "always",
        "--verify-mode",
        "required",
        "--cwd",
        workspaceRoot,
      ],
      cwd: repoRoot,
      env: {
        ...process.env,
        AUTO_CODE_TUI_TEST_MODE: "1",
        AUTO_CODE_USER_HOME: userHome,
      },
    });

    await harness.waitForPrompt();
    await harness.send(
      "Read README.md, src/pricing.js, and test/checkout.test.js. Fix the failing demo calculation in examples/demo-workspace, run npm.cmd test, and summarize the change and result.",
    );
    await harness.expect(/Task finished with status completed\./);
    await harness.send("/review accept");
    await harness.expect(/Accepted apply_patch src\/pricing\.js\./);

    await harness.send("/undo");
    await harness.expect(/Reverted .*?src\/pricing\.js/);
    const revertedPricingSource = await readFile(pricingPath, "utf8");
    assert.match(
      revertedPricingSource,
      /return items\.reduce\(\(total, item\) => total \+ item\.unitPrice, 0\);/,
      "undo should restore the buggy subtotal implementation",
    );

    await harness.send("/redo");
    await harness.expect(/Reapplied .*?src\/pricing\.js/);
    const restoredPricingSource = await readFile(pricingPath, "utf8");
    assert.match(
      restoredPricingSource,
      /unitPrice \* item\.quantity/,
      "redo should restore the fixed subtotal implementation",
    );

    await runCommand("npm.cmd test", workspaceRoot);

    await writeFile(
      pricingPath,
      `${restoredPricingSource}\n// newer turn edit\n`,
      "utf8",
    );

    await harness.send("/undo");
    await harness.expect(/Undo blocked .*current workspace no longer matches/i);
    const blockedUndoSource = await readFile(pricingPath, "utf8");
    assert.match(
      blockedUndoSource,
      /\/\/ newer turn edit/,
      "blocked undo should not overwrite the later workspace edit",
    );
    assert.match(
      blockedUndoSource,
      /unitPrice \* item\.quantity/,
      "blocked undo should preserve the restored subtotal implementation",
    );

    const sessionPath = await findLatestSessionPath(sessionsDir);
    const session = JSON.parse(await readFile(sessionPath, "utf8")) as {
      taskRun?: {
        changeLedger?: {
          revisionCursor?: number;
          revisionIds?: string[];
          entries?: Array<{
            kind?: string;
            reviewState?: string;
          }>;
        } | null;
      };
    };
    assert.equal(
      session.taskRun?.changeLedger?.revisionCursor,
      session.taskRun?.changeLedger?.revisionIds?.length,
      "redo should restore the applied revision cursor to the end of the revision stack",
    );
    assert.equal(
      session.taskRun?.changeLedger?.entries?.some(
        (entry) => entry.kind === "apply_patch" && entry.reviewState === "accepted",
      ),
      true,
      "the patch entry should end in accepted state after redo",
    );

    await harness.send("exit");
    harness.endInput();
    await harness.waitForClose();

    console.log("TUI undo smoke passed.");
  } finally {
    harness?.endInput();
    await rm(tempRoot, { recursive: true, force: true });
  }
}

async function runNodeScript(scriptPath: string, cwd: string): Promise<void> {
  await execAsync(`"${process.execPath}" "${scriptPath}"`, {
    cwd,
    windowsHide: true,
  });
}

async function runCommand(command: string, cwd: string): Promise<void> {
  await execAsync(command, {
    cwd,
    windowsHide: true,
  });
}

async function findLatestSessionPath(directory: string): Promise<string> {
  const entries = (await (await import("node:fs/promises")).readdir(directory))
    .filter((entry) => entry.endsWith(".json"))
    .sort();
  const latest = entries.at(-1);
  assert(latest, "expected at least one persisted session");
  return resolve(directory, latest);
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
