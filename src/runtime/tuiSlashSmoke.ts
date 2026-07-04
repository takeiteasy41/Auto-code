import assert from "node:assert/strict";
import { cp, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnTuiSmokeHarness } from "./tuiSmokeHarness.js";

const repoRoot = resolve(process.cwd());
const demoWorkspaceTemplate = resolve(repoRoot, "examples/demo-workspace");

async function main(): Promise<void> {
  const tempRoot = await mkdtemp(join(tmpdir(), "auto-code-tui-slash-"));
  const workspaceRoot = join(tempRoot, "workspace");
  const userHome = join(tempRoot, "user-home");
  const sessionsDir = join(workspaceRoot, ".auto-code", "sessions");

  try {
    await cp(demoWorkspaceTemplate, workspaceRoot, { recursive: true });
    await writeSmokeEnv(join(workspaceRoot, ".env"));

    const sessionCountBefore = await countSessions(sessionsDir);
    const harness = spawnTuiSmokeHarness({
      command: [
        process.execPath,
        resolve(repoRoot, "dist/index.js"),
        "--provider",
        "mock",
      ],
      cwd: workspaceRoot,
      env: {
        ...process.env,
        AUTO_CODE_TUI_TEST_MODE: "1",
        AUTO_CODE_USER_HOME: userHome,
        OPENAI_API_KEY: "test-openai-key",
        ZHIPU_API_KEY: "test-zhipu-key",
      },
    });

    await harness.waitForPrompt();
    await harness.expect(/AutoCode Program Page/);

    await harness.send("/status");
    await harness.expect(/Current chat session configuration:/);

    await harness.send("/help");
    await harness.expect(/Available slash commands:/);
    assert.equal(
      await countSessions(sessionsDir),
      sessionCountBefore,
      "/status and /help should not create a saved session",
    );

    await harness.send("/approval always");
    await harness.expect(/Approval mode set to always\./);

    await harness.send("/mode graph");
    await harness.expect(/Agent mode set to graph\./);

    await harness.send("/verify off");
    await harness.expect(/Verify mode set to off\./);

    await harness.send("/model");
    await harness.expect(/Available model aliases:/);
    await harness.expect(/alpha/);
    await harness.expect(/beta/);

    await harness.send("/provider openai-compatible");
    await harness.expect(/Provider set to openai-compatible\./);

    await harness.send("/model gamma");
    await harness.expect(/Model alias set to gamma\./);
    await harness.expect(
      /Rebuild failed: Missing api key configuration for selected model profile "gamma"/,
    );

    await harness.send("/status");
    await harness.expect(/- Provider: openai-compatible/);
    await harness.expect(/- Model alias: \(none\)/);

    await harness.send("/model missing-alias");
    await harness.expect(/Unknown model alias: missing-alias/);

    await harness.send("/model beta");
    await harness.expect(/Model alias set to beta\./);

    await harness.send("/provider mock");
    await harness.expect(/Provider set to mock\./);

    await harness.send("/model alpha");
    await harness.expect(/Mock provider ignores model selection\./);

    await harness.send("Inspect this project");
    await harness.expect(/Graph runtime scaffold active\./);
    await harness.expect(/Task finished with status completed\./);

    const sessionPath = await findLatestSessionPath(sessionsDir);
    const session = JSON.parse(await readFile(sessionPath, "utf8")) as {
      taskRun?: {
        runtimeConfig?: {
          provider?: string;
          modelName?: string | null;
          approvalMode?: string;
          agentMode?: string;
          verifyMode?: string;
        } | null;
      };
    };
    assert.equal(session.taskRun?.runtimeConfig?.provider, "mock");
    assert.equal(session.taskRun?.runtimeConfig?.approvalMode, "always");
    assert.equal(session.taskRun?.runtimeConfig?.agentMode, "graph");
    assert.equal(session.taskRun?.runtimeConfig?.verifyMode, "off");

    await harness.send("exit");
    harness.endInput();
    await harness.waitForClose();

    console.log("TUI slash smoke passed.");
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}

async function writeSmokeEnv(path: string): Promise<void> {
  const content = [
    "model_name: alpha",
    "",
    "models:",
    "  alpha:",
    "    provider: openai",
    "    api_key_env: OPENAI_API_KEY",
    "    model: alpha-model",
    "  beta:",
    "    provider: zhipu",
    "    api_key_env: ZHIPU_API_KEY",
    "    model: beta-model",
    "  gamma:",
    "    provider: openai",
    "    api_key_env: MISSING_API_KEY",
    "    model: gamma-model",
    "",
    "OPENAI_API_KEY=test-openai-key",
    "ZHIPU_API_KEY=test-zhipu-key",
  ].join("\n");
  await writeFile(path, content, "utf8");
}

async function countSessions(directory: string): Promise<number> {
  try {
    await stat(directory);
  } catch {
    return 0;
  }

  return (await readdir(directory)).filter((entry) => entry.endsWith(".json")).length;
}

async function findLatestSessionPath(directory: string): Promise<string> {
  const entries = (await readdir(directory))
    .filter((entry) => entry.endsWith(".json"))
    .sort();
  const latest = entries.at(-1);
  assert(latest, "expected a saved session file in the workspace session directory");
  return resolve(directory, latest);
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
