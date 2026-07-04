import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnTuiSmokeHarness } from "./tuiSmokeHarness.js";

const repoRoot = resolve(process.cwd());
const OPEN_SMOKE_HEIGHT = 18;

async function main(): Promise<void> {
  const tempRoot = await mkdtemp(join(tmpdir(), "auto-code-tui-open-"));
  const workspaceRoot = join(tempRoot, "workspace");

  try {
    await mkdir(workspaceRoot, { recursive: true });
    const harness = spawnTuiSmokeHarness({
      command: [process.execPath, resolve(repoRoot, "dist/index.js")],
      cwd: workspaceRoot,
      env: {
        ...process.env,
        AUTO_CODE_PROVIDER: "mock",
        AUTO_CODE_TUI_TEST_MODE: "1",
        AUTO_CODE_TUI_WIDTH: "72",
        AUTO_CODE_TUI_HEIGHT: String(OPEN_SMOKE_HEIGHT),
      },
    });

    await harness.waitForPrompt();
    await harness.expect(/AutoCode Program Page/);
    await harness.expect(/Workspace:/);
    await harness.expect(/^Transcript \(0\)$/m);
    await harness.expect(/^Detail$/m);
    await harness.expect(/Input:\s*\|/);
    const frame = extractLastFrame(harness.output, OPEN_SMOKE_HEIGHT);
    assert.equal(
      frame.length,
      OPEN_SMOKE_HEIGHT,
      "the initial TUI frame should stay clipped to the configured viewport height",
    );
    assert.equal(frame[0], "AutoCode Program Page");
    assert(frame.some((line) => line === "Transcript (0)"));
    assert(frame.some((line) => line === "Detail"));
    assert(frame.some((line) => /^Input:\s*\|/.test(line)));
    await harness.send("exit");
    harness.endInput();
    await harness.waitForClose();

    console.log("TUI open smoke passed.");
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}

function extractLastFrame(output: string, frameHeight: number): string[] {
  const lines = output.trimEnd().split("\n");
  const titleIndex = lines.lastIndexOf("AutoCode Program Page");
  if (titleIndex < 0) {
    throw new Error(`could not find a TUI frame in output\n${output}`);
  }

  return lines.slice(titleIndex, titleIndex + frameHeight);
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
