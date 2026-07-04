import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { exec as execCallback } from "node:child_process";
import { promisify } from "node:util";
import { spawnTuiSmokeHarness } from "./tuiSmokeHarness.js";

const execAsync = promisify(execCallback);
const repoRoot = resolve(process.cwd());
const demoWorkspaceTemplate = resolve(repoRoot, "examples/demo-workspace");

async function main(): Promise<void> {
  const tempRoot = await mkdtemp(join(tmpdir(), "auto-code-change-ledger-"));
  const workspaceRoot = join(tempRoot, "workspace");
  const userHome = join(tempRoot, "user-home");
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
    await harness.expect(/Change ledger entries:\s*2/);

    await harness.send("/changes");
    await harness.expect(/Loaded 2 change ledger entries\./);
    await harness.expect(/src\/pricing\.js/);
    await harness.expect(/verification/);

    await harness.send("/review");
    await harness.expect(/Review state:\s*needs-review/);
    await harness.expect(/Applied:\s*yes/);

    await harness.send("/review accept");
    await harness.expect(/Accepted apply_patch src\/pricing\.js\./);

    const sessionPath = await findLatestSessionPath(sessionsDir);
    const session = JSON.parse(await readFile(sessionPath, "utf8")) as {
      taskRun?: {
        changeLedger?: {
          entries?: Array<{
            kind?: string;
            reviewState?: string;
            shellRisk?: string;
          }>;
        } | null;
      };
    };
    const entries = session.taskRun?.changeLedger?.entries ?? [];
    assert.equal(entries.length >= 2, true, "expected at least two change ledger entries");
    assert.equal(
      entries.some((entry) => entry.kind === "apply_patch" && entry.reviewState === "accepted"),
      true,
      "expected the patch entry to be accepted after /review accept",
    );
    assert.equal(
      entries.some((entry) => entry.kind === "verification" && entry.shellRisk === "package-script"),
      true,
      "expected the verification shell command to be recorded as a package-script review entry",
    );

    await harness.send("/undo");
    await harness.expect(/Reverted .*src\/pricing\.js/);

    await harness.send("/review accept 1");
    await harness.expect(/Cannot accept .*because it is not currently applied\./);

    const blockedAcceptSession = JSON.parse(await readFile(sessionPath, "utf8")) as {
      taskRun?: {
        changeLedger?: {
          entries?: Array<{
            kind?: string;
            reviewState?: string;
            applied?: boolean;
          }>;
        } | null;
      };
    };
    const blockedAcceptEntries = blockedAcceptSession.taskRun?.changeLedger?.entries ?? [];
    assert.equal(
      blockedAcceptEntries.some(
        (entry) => entry.kind === "apply_patch" && entry.reviewState === "reverted" && entry.applied === false,
      ),
      true,
      "expected reverted entries to remain reverted after a blocked accept attempt",
    );

    await harness.send("exit");
    harness.endInput();
    await harness.waitForClose();

    console.log("TUI change ledger smoke passed.");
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
