import assert from "node:assert/strict";
import { spawn } from "node:child_process";

export type TuiSmokeHarness = {
  readonly output: string;
  send(line: string): Promise<void>;
  endInput(): void;
  expect(pattern: RegExp): Promise<void>;
  waitForPrompt(pattern?: RegExp): Promise<void>;
  waitForClose(): Promise<void>;
};

export function spawnTuiSmokeHarness(params: {
  command: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
}): TuiSmokeHarness {
  const child = spawn(params.command[0]!, params.command.slice(1), {
    cwd: params.cwd,
    env: params.env,
    stdio: ["pipe", "pipe", "pipe"],
  });

  let output = "";
  let closed = false;
  let closeCode: number | null = null;

  child.stdout.on("data", (chunk: string | Buffer) => {
    output += normalizeTerminalOutput(chunk.toString());
  });
  child.stderr.on("data", (chunk: string | Buffer) => {
    output += normalizeTerminalOutput(chunk.toString());
  });
  child.on("close", (code) => {
    closed = true;
    closeCode = code;
  });

  return {
    get output() {
      return output;
    },
    async send(line: string) {
      if (!child.stdin) {
        throw new Error("child stdin is not available");
      }

      child.stdin.write(`${line}\n`);
      await delay(20);
    },
    endInput() {
      child.stdin?.end();
    },
    async expect(pattern: RegExp) {
      await waitForOutput(() => pattern.test(output), () => output, pattern);
    },
    async waitForPrompt(pattern = /Input:\s*\|/m) {
      await waitForOutput(() => pattern.test(output), () => output, pattern);
    },
    async waitForClose() {
      await waitForOutput(() => closed, () => output);
      assert.equal(closeCode, 0, `expected harness to exit cleanly, got ${closeCode}\n${output}`);
    },
  };
}

async function waitForOutput(
  predicate: () => boolean,
  readOutput: () => string,
  pattern?: RegExp,
): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > 120000) {
      throw new Error(
        `Timed out while waiting for ${pattern ? pattern.toString() : "condition"}\n--- output ---\n${readOutput()}`,
      );
    }
    await delay(50);
  }
}

function normalizeTerminalOutput(value: string): string {
  return value
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\r/g, "");
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
