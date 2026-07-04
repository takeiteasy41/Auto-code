import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { spawnTuiSmokeHarness } from "./tuiSmokeHarness.js";

const repoRoot = resolve(process.cwd());
const demoWorkspaceTemplate = resolve(repoRoot, "examples/demo-workspace");

async function main(): Promise<void> {
  const tempRoot = await mkdtemp(join(tmpdir(), "auto-code-tui-session-"));
  const workspaceRoot = join(tempRoot, "workspace");
  const userHome = join(tempRoot, "user-home");

  try {
    await cp(demoWorkspaceTemplate, workspaceRoot, { recursive: true });

    const harness = spawnTuiSmokeHarness({
      command: [
        process.execPath,
        resolve(repoRoot, "dist/index.js"),
        "--provider",
        "mock",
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
    await harness.send("Inspect this project");
    await harness.expect(/Task finished with status completed\./);
    const sessionPath = await findLatestSessionPath(workspaceRoot);
    const sessionFileName = basename(sessionPath);

    await harness.send("/sessions");
    await harness.expect(/Recent sessions:/);

    await harness.send("/replay latest");
    await harness.expect(/View: replay/);
    await harness.expect(/Replay session:/);
    await harness.expect(/Replay mode is read-only\./);

    await harness.send("/replay 1");
    await harness.expect(/Loaded replay session/);
    await harness.expect(/View: replay/);

    await harness.send(`/replay ${basename(sessionFileName, ".json")}`);
    await harness.expect(/Loaded replay session/);
    await harness.expect(/View: replay/);

    await harness.send("/status");
    await harness.expect(/Replay slash: \/status/);
    await harness.expect(/Current chat session configuration:/);

    await harness.send("/help");
    await harness.expect(/Replay slash: \/help/);
    await harness.expect(/Available slash commands:/);

    await harness.send("/sessions");
    await harness.expect(/Replay slash: \/sessions/);
    await harness.expect(/Recent sessions:/);

    await harness.send("/approval always");
    await harness.expect(/Replay mode is read-only\. Use \/replay live to return\./);

    await harness.send("Inspect this project");
    await harness.expect(/Replay mode is read-only\. Use \/replay live to return\./);

    await harness.send("/replay live");
    await harness.expect(/View: live/);
    await harness.send("/status");
    await harness.expect(/- Approval mode: on-request/);

    await harness.send(`/replay .auto-code/sessions/${sessionFileName}`);
    await harness.expect(/View: replay/);

    await harness.send("exit");
    await harness.waitForClose();

    console.log("TUI session restore smoke passed.");
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}

async function findLatestSessionPath(workspaceRoot: string): Promise<string> {
  const sessionsDir = join(workspaceRoot, ".auto-code", "sessions");
  const sessionFiles = (await readdir(sessionsDir))
    .filter((entry) => entry.endsWith(".json"))
    .sort();
  const latest = sessionFiles.at(-1);
  if (!latest) {
    throw new Error("expected at least one persisted session");
  }
  return resolve(sessionsDir, latest);
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
