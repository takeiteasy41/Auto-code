import assert from "node:assert/strict";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnTuiSmokeHarness } from "./tuiSmokeHarness.js";

const repoRoot = resolve(process.cwd());
const demoWorkspaceTemplate = resolve(repoRoot, "examples/demo-workspace");

async function main(): Promise<void> {
  const tempRoot = await mkdtemp(join(tmpdir(), "auto-code-tui-fold-"));
  const workspaceRoot = join(tempRoot, "workspace");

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
      },
    });

    await harness.waitForPrompt();
    await harness.send("Inspect this project");
    await harness.expect(/Task finished with status completed\./);
    await harness.expect(/^Summary:$/m);
    await harness.expect(/Process hidden\. Mouse wheel or PageUp\/PageDown scroll this pane; Ctrl\+T expands execution details\./);
    assert.equal(
      /COMMAND:/i.test(harness.output),
      false,
      "collapsed detail view should not dump raw command output by default",
    );
    assert.equal(
      /^Metadata:$/m.test(harness.output),
      false,
      "collapsed detail view should prioritize the final summary instead of defaulting to metadata",
    );

    await harness.send("exit");
    harness.endInput();
    await harness.waitForClose();

    console.log("TUI fold smoke passed.");
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
