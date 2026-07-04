import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnTuiSmokeHarness } from "./tuiSmokeHarness.js";

const repoRoot = resolve(process.cwd());

async function main(): Promise<void> {
  const tempRoot = await mkdtemp(join(tmpdir(), "auto-code-tui-search-"));
  const workspaceRoot = join(tempRoot, "workspace");

  try {
    await mkdir(workspaceRoot, { recursive: true });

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
      },
    });

    await harness.waitForPrompt();
    await harness.send("/model alpha");
    await harness.expect(/Mock provider ignores model selection\./);
    await harness.send("/model alpha");
    await harness.expect(/Mock provider ignores model selection\./);

    await harness.send("/search Mock provider ignores model selection.");
    await harness.expect(/Search "Mock provider ignores model selection\." found 4 matches\./);
    await harness.expect(/Search hit: 1\/4/);

    await harness.send("/help");
    await harness.expect(/Available slash commands:/);
    await harness.send("/search Mock provider ignores model selection.");
    await harness.expect(/Search "Mock provider ignores model selection\." found 4 matches\./);
    await harness.expect(/Search hit: 1\/4/);

    await harness.send("n");
    await harness.expect(/Search hit: 2\/4/);

    await harness.send("N");
    await harness.expect(/Search hit: 1\/4/);

    await harness.send("exit");
    harness.endInput();
    await harness.waitForClose();

    console.log("TUI search smoke passed.");
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
