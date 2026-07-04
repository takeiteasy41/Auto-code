import assert from "node:assert/strict";
import { exec as execCallback } from "node:child_process";
import { access, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const execAsync = promisify(execCallback);
const repoRoot = resolve(process.cwd());

async function main(): Promise<void> {
  const tempRoot = await mkdtemp(join(tmpdir(), "auto-code-pack-smoke-"));
  const globalPrefix = join(tempRoot, "global-prefix");
  const appData = join(tempRoot, "appdata");
  const home = join(tempRoot, "home");
  const globalBin = join(globalPrefix);
  const isolatedCliPath = join(globalPrefix, "auto-code.cmd");
  const smokeEnv: NodeJS.ProcessEnv = {
    ...process.env,
    APPDATA: appData,
    HOME: home,
    USERPROFILE: home,
    npm_config_prefix: globalPrefix,
    PATH: `${globalBin};${process.env.PATH ?? ""}`,
  };

  try {
    await mkdir(globalPrefix, { recursive: true });
    await mkdir(appData, { recursive: true });
    await mkdir(home, { recursive: true });

    await runCmdCommand("npm.cmd pack", {
      cwd: repoRoot,
      timeout: 120000,
    });

    const tarballName = (await readdir(repoRoot))
      .filter((entry) => /^auto-code-\d+\.\d+\.\d+\.tgz$/.test(entry))
      .sort()
      .at(-1);
    assert(tarballName, "expected npm pack to produce an auto-code .tgz");
    const tarballPath = resolve(repoRoot, tarballName);

    await runCmdCommand(
      `npm.cmd install -g "${tarballPath}"`,
      {
        cwd: repoRoot,
        timeout: 120000,
        env: smokeEnv,
      },
    );

    assert.equal(
      await fileExists(isolatedCliPath),
      true,
      "isolated global install should create the auto-code.cmd shim inside the isolated prefix",
    );
    const whereOutput = await runCmdCommand("where.exe auto-code.cmd", {
      cwd: repoRoot,
      timeout: 20000,
      env: smokeEnv,
    });
    assert.equal(
      firstNonEmptyLine(whereOutput).toLowerCase(),
      isolatedCliPath.toLowerCase(),
      "the first resolved auto-code.cmd on PATH should come from the isolated prefix",
    );

    const helpOutput = await runCmdCommand(`"${isolatedCliPath}" --help`, {
      cwd: repoRoot,
      timeout: 120000,
      env: smokeEnv,
    });
    assert.match(helpOutput, /Clean-room coding agent CLI/);

    const tuiOpenOutput = await runCmdCommand(
      `(echo exit)|"${isolatedCliPath}"`,
      {
        cwd: resolve(repoRoot, "examples/demo-workspace"),
        timeout: 120000,
        env: {
          ...smokeEnv,
          AUTO_CODE_PROVIDER: "mock",
          AUTO_CODE_TUI_TEST_MODE: "1",
        },
      },
    );
    assert.match(tuiOpenOutput, /AutoCode Program Page/);

    const runOutput = await runCmdCommand(
      `"${isolatedCliPath}" run "Inspect this project" --provider mock --cwd "${resolve(repoRoot, "examples/demo-workspace")}"`,
      {
        cwd: repoRoot,
        timeout: 120000,
        env: smokeEnv,
      },
    );
    assert.match(runOutput, /Task status:\s+completed/);

    await runCmdCommand("npm.cmd uninstall -g auto-code", {
      cwd: repoRoot,
      timeout: 120000,
      env: {
        ...smokeEnv,
        AUTO_CODE_TUI_TEST_MODE: "1",
      },
    });

    assert.equal(
      await fileExists(isolatedCliPath),
      false,
      "isolated global uninstall should remove the auto-code.cmd shim from the isolated prefix",
    );

    console.log("Package install smoke passed.");
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
    for (const entry of await readdir(repoRoot)) {
      if (/^auto-code-\d+\.\d+\.\d+\.tgz$/.test(entry)) {
        await rm(resolve(repoRoot, entry), { force: true });
      }
    }
  }
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function firstNonEmptyLine(value: string): string {
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0) ?? "";
}

async function runCmdCommand(
  command: string,
  options: {
    cwd: string;
    timeout: number;
    env?: NodeJS.ProcessEnv;
    windowsHide?: boolean;
    maxBuffer?: number;
    allowFailure?: boolean;
  },
): Promise<string> {
  try {
    const { stdout, stderr } = await execAsync(command, {
      cwd: options.cwd,
      timeout: options.timeout,
      env: options.env,
      windowsHide: options.windowsHide ?? true,
      maxBuffer: options.maxBuffer ?? 1024 * 1024 * 8,
    });
    return [stdout, stderr].filter((value) => value.trim().length > 0).join("\n");
  } catch (error) {
    const stdout =
      typeof error === "object" && error !== null && "stdout" in error
        ? String(error.stdout ?? "")
        : "";
    const stderr =
      typeof error === "object" && error !== null && "stderr" in error
        ? String(error.stderr ?? "")
        : "";
    const output = [stdout, stderr].filter((value) => value.trim().length > 0).join("\n");

    if (options.allowFailure) {
      return output;
    }

    throw new Error(
      `${error instanceof Error ? error.message : String(error)}\n${output}`.trim(),
    );
  }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
