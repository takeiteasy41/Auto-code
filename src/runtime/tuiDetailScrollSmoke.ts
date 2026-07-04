import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnTuiSmokeHarness } from "./tuiSmokeHarness.js";

const repoRoot = resolve(process.cwd());
const DETAIL_SCROLL_SMOKE_HEIGHT = 18;

async function main(): Promise<void> {
  const tempRoot = await mkdtemp(join(tmpdir(), "auto-code-tui-detail-scroll-"));
  const workspaceRoot = join(tempRoot, "workspace");
  const sessionsDir = join(workspaceRoot, ".auto-code", "sessions");

  try {
    await mkdir(sessionsDir, { recursive: true });
    await seedSessionCatalog(sessionsDir, 24);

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
        AUTO_CODE_TUI_WIDTH: "72",
        AUTO_CODE_TUI_HEIGHT: String(DETAIL_SCROLL_SMOKE_HEIGHT),
      },
    });

    await harness.waitForPrompt();
    await harness.send("/sessions");
    await harness.expect(/Recent sessions:/);

    const topFrame = await waitForLastFrame(
      harness,
      (frame) => frame.some((line) => line.includes("Recent sessions:")),
      "top detail frame",
    );
    assert(
      !topFrame.some((line) => line.includes("Use /replay latest, /replay <index>, or /replay <sessionId>.")),
      "the bottom-of-detail instruction should not be reachable without scrolling",
    );

    await harness.send("pagedown");
    await harness.expect(/Detail lines \d+-\d+ of \d+ \((middle|bottom)\)\./);
    const pagedFrame = await waitForLastFrame(
      harness,
      (frame) => frame.some((line) => /Sessions \((?!1-)\d+-\d+\/\d+\)/.test(line)),
      "paged detail frame",
    );
    assert(
      pagedFrame.some((line) => /Sessions \((?!1-)\d+-\d+\/\d+\)/.test(line)),
      "expected pagedown to advance the detail viewport before moving the transcript selection",
    );

    for (let attempt = 0; attempt < 30; attempt += 1) {
      await harness.send("pagedown");
    }
    const bottomFrame = await waitForLastFrame(
      harness,
      (frame) => frame.some((line) => line.includes("Metadata:")),
      "bottom detail frame",
    );
    assert(
      bottomFrame.some((line) => line.includes("Metadata:")),
      "expected the bottom-of-detail metadata to become visible after scrolling to the bottom",
    );

    for (let attempt = 0; attempt < 30; attempt += 1) {
      await harness.send("pageup");
    }
    const restoredTopFrame = await waitForLastFrame(
      harness,
      (frame) => frame.some((line) => line.includes("Recent sessions:")),
      "restored top detail frame",
    );
    assert(
      restoredTopFrame.some((line) => line.includes("Recent sessions:")),
      "expected pageup to restore the start of the detail viewport",
    );

    await harness.send("exit");
    harness.endInput();
    await harness.waitForClose();

    console.log("TUI detail scroll smoke passed.");
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}

async function seedSessionCatalog(directory: string, count: number): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    const fileName = `2026-05-12T07-40-${String(index).padStart(2, "0")}-000Z.json`;
    await writeFile(
      join(directory, fileName),
      JSON.stringify({
        savedAt: `2026-05-12T07:40:${String(index).padStart(2, "0")}.000Z`,
        taskRun: {
          task: `Synthetic task ${index + 1}`,
          status: "completed",
          history: [],
          runtimeConfig: null,
          finalSummary: `Synthetic summary ${index + 1}`,
        },
        events: [],
      }, null, 2),
      "utf8",
    );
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

async function waitForLastFrame(
  harness: ReturnType<typeof spawnTuiSmokeHarness>,
  predicate: (frame: readonly string[]) => boolean,
  label: string,
): Promise<string[]> {
  const startedAt = Date.now();
  while (Date.now() - startedAt <= 120000) {
    const frame = extractLastFrame(harness.output, DETAIL_SCROLL_SMOKE_HEIGHT);
    if (predicate(frame)) {
      return frame;
    }

    await delay(50);
  }

  throw new Error(`Timed out while waiting for ${label}\n${harness.output}`);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
