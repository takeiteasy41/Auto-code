import assert from "node:assert/strict";
import { exec as execCallback, spawn } from "node:child_process";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { promisify } from "node:util";
import { createCliProgram } from "../index.js";
import { createTaskContextWorkspaceServices } from "../context/taskContextProviderFactory.js";
import { loadTaskContextSnapshot } from "../context/taskContextSnapshotLoader.js";
import {
  buildSystemPrompt,
  buildUserPrompt,
  pruneConversationHistoryForPrompt,
} from "../core/prompt.js";
import { getRunMemoryPath } from "./runMemoryStore.js";
import { MockModelClient } from "../adapters/model/mock.js";
import { CodingAgent } from "../core/agent.js";
import { InMemoryRepositoryKnowledgeStore } from "../repo/inMemoryRepositoryKnowledgeStore.js";
import { scanWorkspaceFiles } from "../repo/workspaceScanner.js";
import { buildDefaultWorkspaceRipgrepIgnoreArgs } from "../repo/workspaceIgnore.js";
import {
  getRepositoryAutoCuratedContextMemoryPath,
  getRepositoryContextMemoryPath,
  getRepositorySummaryKnowledgePath,
} from "../repo/repositoryKnowledgeLayout.js";
import { executeTaskRun } from "./taskRun.js";
import { createTaskCommandRequest } from "./taskCommandRequest.js";
import {
  normalizeSuccessfulTaskRunStructuredOutput,
  resolveSuccessfulTaskRunFinalSummary,
  resolveSuccessfulTaskRunStatus,
} from "./taskRunCompletion.js";
import { persistSuccessfulTaskRun } from "./taskRunPersistence.js";
import { executeUserPreferencesCommand } from "./userPreferencesCommand.js";
import { getDefaultToolSet } from "./defaultToolSet.js";
import { ToolRegistry } from "./toolRegistry.js";
import {
  buildCanonicalRunVerdict,
  compactSequentialStageSummaryForPrompt,
  prioritizeStageContextPaths,
  selectStageDefaultFocusPath,
} from "./sequentialMultiAgentTaskRun.js";
import {
  buildNonCompletedAttemptDetail,
  buildRealProviderSmokeAttempts,
  classifyRealProviderSmokeFailureDiagnosis,
  classifyRealProviderSmokeFinalOutcome,
  classifyRealProviderSmokeAttemptResult,
  resolveRealProviderSmokeRequestedModelName,
} from "./demoRealProviderSmoke.js";
import { renderTaskRunReport } from "./taskRunReport.js";
import { listFilesTool } from "../tools/listFiles.js";
import { shellTool } from "../tools/shell.js";
import type { RunMemory } from "./runMemoryStore.js";
import type { AutoCodeModelProfile } from "../adapters/model/environment.js";
import type { PersistedSessionSnapshot } from "./sessionStore.js";
import {
  classifyShellPermissionRisk,
  formatPermissionResolutionLines,
  getProjectPermissionRulesPath,
  getSessionPermissionRulesPath,
  getUserPermissionRulesPath,
  resolveApprovalRequest,
} from "./permissions.js";
import {
  coerceImplementationOutcomeArtifact,
  coerceTaskPlanArtifact,
  coerceVerificationOutcomeArtifact,
  createDefaultTaskPlan,
  createEmptyTaskRunStructuredOutput,
} from "./taskRunOutput.js";

type PersistedDemoSession = {
  taskRun?: {
    task?: string;
    status?: string;
    runtimeConfig?: {
      provider?: string;
      modelName?: string | null;
      agentMode?: string;
      approvalMode?: string;
      verifyMode?: string;
    } | null;
    finalSummary?: string;
    verificationPlan?: {
      mode?: string;
      targetFiles?: string[];
      selectedCommand?: {
        command?: string;
      } | null;
    } | null;
    finalVerdict?: {
      status?: string;
      summary?: string;
    } | null;
    changeLedger?: {
      entries?: Array<{
        kind?: string;
        executionStatus?: string;
        applied?: boolean;
        reviewState?: string;
      }>;
    } | null;
    contextSummary?: {
      compactionMode?: string;
      promptSize?: {
        originalChars?: number;
        compactedChars?: number;
        originalLines?: number;
        compactedLines?: number;
        truncated?: boolean;
      } | null;
      truncatedSections?: string[];
      retrievalMatches?: {
        original?: number;
        compacted?: number;
      } | null;
      memoryLayers?: Array<{
        label?: string;
        present?: boolean;
        truncated?: boolean;
      }>;
    } | null;
    contextPrompt?: string | null;
    plan?: {
      targetFiles?: string[];
    } | null;
    artifacts?: Array<{
      type?: string;
      summary?: string;
      data?: {
        changedFiles?: string[];
        status?: string;
        notes?: string[];
      };
    }>;
  };
  events?: Array<{
    role?: string;
    content?: string;
  }>;
};

const demoFixTask =
  "Read README.md, src/pricing.js, and test/checkout.test.js. Fix the failing demo calculation in examples/demo-workspace, run npm.cmd test, and summarize the change and result.";
const demoVerificationTargetFiles = [
  "test/checkout.test.js",
] as const;

const repoRoot = resolve(process.cwd());
const demoWorkspaceTemplateRelativePath = "examples/demo-workspace";
const demoWorkspaceRelativePath = ".tmp-demo-mvp-smoke-workspace";
const demoWorkspaceTemplateAbsolutePath = resolve(
  repoRoot,
  demoWorkspaceTemplateRelativePath,
);
const demoWorkspaceAbsolutePath = resolve(repoRoot, demoWorkspaceRelativePath);
const demoSmokeUserHomeAbsolutePath = resolve(
  repoRoot,
  ".tmp-demo-mvp-user-home",
);
const permissionWorkspaceAbsolutePath = resolve(
  repoRoot,
  ".tmp-demo-mvp-permissions-workspace",
);
const permissionUserHomeAbsolutePath = resolve(
  permissionWorkspaceAbsolutePath,
  "user-home",
);
const workspaceIgnoreAbsolutePath = resolve(
  repoRoot,
  ".tmp-demo-mvp-ignore-workspace",
);
const memoryWorkspaceAbsolutePath = resolve(
  repoRoot,
  ".tmp-demo-mvp-memory-workspace",
);
const memoryUserHomeAbsolutePath = resolve(
  memoryWorkspaceAbsolutePath,
  "user-home",
);
const successReportFixturePath = resolve(
  demoWorkspaceTemplateAbsolutePath,
  "reports",
  "repair-success.md",
);
const successTextReportFixturePath = resolve(
  demoWorkspaceTemplateAbsolutePath,
  "reports",
  "repair-success.txt",
);
const blockedReportFixturePath = resolve(
  demoWorkspaceTemplateAbsolutePath,
  "reports",
  "approval-blocked.md",
);
const blockedTextReportFixturePath = resolve(
  demoWorkspaceTemplateAbsolutePath,
  "reports",
  "approval-blocked.txt",
);
const failedReportFixturePath = resolve(
  demoWorkspaceTemplateAbsolutePath,
  "reports",
  "agent-failed.md",
);
const failedTextReportFixturePath = resolve(
  demoWorkspaceTemplateAbsolutePath,
  "reports",
  "agent-failed.txt",
);
const smokeKnowledgeStore = new InMemoryRepositoryKnowledgeStore();
const execAsync = promisify(execCallback);

async function main(): Promise<void> {
  await prepareSmokeWorkspace();
  const originalUserHomeOverride = process.env.AUTO_CODE_USER_HOME;
  const originalDisableLearnedPreferences =
    process.env.AUTO_CODE_DISABLE_LEARNED_PREFERENCES;

  try {
    await assertCanonicalRunVerdictIgnoresInconsistentSynthesisStatus();
    await assertPermissionRuleResolutionBehaviors();
    await assertLayeredMemoryContextBehaviors();
    await rm(demoSmokeUserHomeAbsolutePath, {
      recursive: true,
      force: true,
    });
    process.env.AUTO_CODE_USER_HOME = demoSmokeUserHomeAbsolutePath;
    process.env.AUTO_CODE_DISABLE_LEARNED_PREFERENCES = "1";
    await assertDefaultWindowsShellAndWorkspaceIgnoreBehavior();
    await assertCheckedInDemoWorkspaceCommandsStillRun();
    await assertAllowedFailingShellPermissionSurface();
    await runWorkspaceCommand(["test"], demoWorkspaceRelativePath);

    const contextOutput = await runCliCommand([
      "dist/index.js",
      "context",
      "demo task",
      "--cwd",
      demoWorkspaceRelativePath,
    ]);
    assert.match(
      contextOutput,
      /^Workspace:\s.+demo-mvp-smoke-workspace/m,
      "demo context output should include the temporary demo smoke workspace path",
    );
    assert.match(
      contextOutput,
      /^Project signals:\s.+demo-workspace/m,
      "demo context output should include project signals for demo-workspace",
    );
    assert.match(
      contextOutput,
      /^Total files:\s+\d+/m,
      "demo context output should include a file-count summary",
    );
    assert.match(
      contextOutput,
      /^Task context surface:$/m,
      "demo context output should now surface the task-context summary section",
    );
    assert.match(
      contextOutput,
      /^- Compaction mode: default$/m,
      "demo context output should report the default compaction mode",
    );
    assert.match(
      contextOutput,
      /^- Prompt size: \d+\/\d+ chars \| \d+\/\d+ lines(?: \| truncated)?$/m,
      "demo context output should surface prompt-size compaction diagnostics",
    );
    assert.match(
      contextOutput,
      /^- Truncated sections: .+$/m,
      "demo context output should surface which task-context sections were truncated",
    );
    assert.match(
      contextOutput,
      /^- Retrieval matches kept: \d+\/\d+(?: \| truncated)?$/m,
      "demo context output should surface retrieval compaction counts",
    );
    assert.match(
      contextOutput,
      /^- Repository knowledge memory: \d+\/\d+ lines(?: \| truncated)? \| preview: Auto-curated repository memory:/m,
      "demo context output should surface repository-knowledge memory through the task-context summary",
    );
    const compactionDebugOutput = await runCliCommand([
      "dist/index.js",
      "context",
      "demo task",
      "--cwd",
      demoWorkspaceRelativePath,
      "--compaction-debug",
    ]);
    assert.match(
      compactionDebugOutput,
      /^Task context compaction debug:$/m,
      "query-driven context output should expose a dedicated compaction-debug section when requested",
    );
    assert.match(
      compactionDebugOutput,
      /^- Retrieval budget: \d+ files requested \| \d+ files kept \| \d+ reasons\/match \| \d+ neighbors\/match$/m,
      "compaction-debug output should surface the effective retrieval budget",
    );
    assert.match(
      compactionDebugOutput,
      /^- Memory budget: \d+ project-rules lines \| \d+ user-preferences lines \| \d+ session lines \| \d+ repository-knowledge lines \| \d+ chars\/section$/m,
      "compaction-debug output should surface the effective memory budgets",
    );
    const tightCompactionDebugOutput = await runCliCommand([
      "dist/index.js",
      "context",
      "demo task",
      "--cwd",
      demoWorkspaceRelativePath,
      "--compaction-debug",
      "--context-max-files",
      "1",
      "--context-max-directories",
      "1",
      "--context-max-extensions",
      "1",
      "--context-max-dependencies",
      "1",
    ]);
    assert.match(
      tightCompactionDebugOutput,
      /^- Retrieval matches dropped: .+$/m,
      "compaction-debug output should list dropped retrieval matches under tighter budgets",
    );
    assert.match(
      tightCompactionDebugOutput,
      /^- Top directories dropped: .+$/m,
      "compaction-debug output should list dropped directories under tighter budgets",
    );
    assert.match(
      tightCompactionDebugOutput,
      /^- Top extensions dropped: .+$/m,
      "compaction-debug output should list dropped extensions under tighter budgets",
    );
    assert.match(
      tightCompactionDebugOutput,
      /^- External dependencies dropped: .+$/m,
      "compaction-debug output should list dropped external dependencies under tighter budgets",
    );

    const runOutput = await runCliCommand([
      "dist/index.js",
      "run",
      "Inspect this project",
      "--provider",
      "mock",
      "--cwd",
      demoWorkspaceRelativePath,
      "--approval",
      "never",
      "--agent-mode",
      "multi",
      "--max-steps",
      "8",
    ]);

    assert.match(
      runOutput,
      /^Agent mode:\s+multi \(sequential multi-agent orchestration\)$/m,
      "mock multi-agent run should confirm multi agent mode",
    );
    assert.match(
      runOutput,
      /Sequential multi-agent orchestration active\./,
      "mock multi-agent run should announce orchestration start",
    );
    assert.match(
      runOutput,
      /Stage 1\/5 starting: Coordinator \(planning\)\..+Allowed tools: .+grep\./,
      "coordinator stage should list read-only tools",
    );
    assert.match(
      runOutput,
      /Stage 2\/5 starting: Explorer\..+Allowed tools: .+grep\./,
      "explorer stage should list read-only tools",
    );
    assert.match(
      runOutput,
      /Stage 3\/5 starting: Implementer\..+Allowed tools: .+apply_patch, replace_range, write_file, shell\./,
      "implementer stage should expose write and shell tools",
    );
    assert.match(
      runOutput,
      /Stage 4\/5 starting: Verifier\..+Allowed tools: .+grep, shell\./,
      "verifier stage should expose shell but not write tools",
    );
    assert.match(
      runOutput,
      /Stage 5\/5 starting: Coordinator \(synthesis\)\..+Allowed tools: .+grep\./,
      "coordinator synthesis stage should list read-only tools",
    );
    assert.match(
      runOutput,
      /^Task status:\s+completed$/m,
      "mock multi-agent run should complete successfully",
    );

    const sessionPath = extractSessionPath(runOutput);
    assert(
      sessionPath.startsWith(demoWorkspaceAbsolutePath),
      `expected session path under ${demoWorkspaceAbsolutePath}, got ${sessionPath}`,
    );

    const session = JSON.parse(
      await readFile(sessionPath, "utf8"),
    ) as PersistedDemoSession;
    assert.equal(
      session.taskRun?.status,
      "completed",
      "persisted demo smoke session should be marked completed",
    );
    assert.match(
      session.taskRun?.finalSummary ?? "",
      /Sequential multi-agent run (?:passed|blocked|failed)\./,
      "persisted demo smoke session should include the sequential multi-agent final summary",
    );
    assert(
      session.events?.some((event) =>
        event.role === "system" &&
        event.content?.includes("Sequential multi-agent orchestration active.")
      ) ?? false,
      "persisted demo smoke session should capture orchestration system events",
    );
    assert(
      session.events?.some((event) =>
        event.role === "system" &&
        event.content?.includes("Allowed tools:")
      ) ?? false,
      "persisted demo smoke session should capture stage tool-policy events",
    );

    const singleRunOutput = await runCliCommand([
      "dist/index.js",
      "run",
      "Inspect this project",
      "--provider",
      "mock",
      "--cwd",
      demoWorkspaceRelativePath,
      "--approval",
      "never",
      "--agent-mode",
      "single",
      "--max-steps",
      "4",
    ]);
    assert.match(
      singleRunOutput,
      /^Agent mode:\s+single$/m,
      "single-agent run should keep the legacy execution mode",
    );
    assert.match(
      singleRunOutput,
      /^Task status:\s+completed$/m,
      "single-agent run should still complete successfully",
    );
    const singleRunSessionPath = extractSessionPath(singleRunOutput);

    const singleRequiredRunOutput = await runCliCommandAllowFailure([
      "dist/index.js",
      "run",
      demoFixTask,
      "--provider",
      "mock",
      "--cwd",
      demoWorkspaceRelativePath,
      "--approval",
      "always",
      "--verify-mode",
      "required",
      "--agent-mode",
      "single",
      "--max-steps",
      "8",
    ]);
    assert.match(
      singleRequiredRunOutput,
      /^Task status:\s+blocked$/m,
      "single-agent required verification should not complete without actually running the planned verification command",
    );
    const singleRequiredSessionPath = extractSessionPath(singleRequiredRunOutput);
    const singleRequiredSession = await loadPersistedSession(singleRequiredSessionPath);
    assert.equal(
      singleRequiredSession.taskRun?.status,
      "blocked",
      "single-agent required verification should persist a blocked task status",
    );
    assert.equal(
      singleRequiredSession.taskRun?.verificationPlan?.selectedCommand?.command,
      "npm.cmd test",
      "single-agent required verification should persist the selected verification command",
    );
    assert.equal(
      singleRequiredSession.taskRun?.finalVerdict?.status,
      "blocked",
      "single-agent required verification should persist a blocked final verdict",
    );
    assert.match(
      singleRequiredSession.taskRun?.finalVerdict?.summary ?? "",
      /required verification command was not executed/i,
      "single-agent required verification should explain the missing verification evidence",
    );

    const focusedContextOutput = await runCliCommand([
      "dist/index.js",
      "context",
      "Read README.md and src/pricing.js before fixing the demo calculation",
      "--cwd",
      demoWorkspaceRelativePath,
      "--task-context-prompt",
      "--context-compaction-mode",
      "focused",
    ]);
    assert.match(
      focusedContextOutput,
      /Project rules memory \(AUTO_CODE\.md\)/,
      "focused task context should include the explicit project-rules memory section",
    );
    assert.match(
      focusedContextOutput,
      /Referenced file: README\.md/,
      "focused task context should include the explicitly referenced README snapshot",
    );
    assert.match(
      focusedContextOutput,
      /Referenced file: src\/pricing\.js/,
      "focused task context should include the explicitly referenced pricing snapshot",
    );
    assert.match(
      focusedContextOutput,
      /Session memory \(run-memory\.json\)/,
      "task context prompt should include the explicit session-memory section",
    );
    assert.match(
      focusedContextOutput,
      /Repository knowledge memory/,
      "task context prompt should include the explicit repository-knowledge memory section",
    );

    const defaultFocusedContextOutput = await runCliCommand([
      "dist/index.js",
      "context",
      "demo",
      "--cwd",
      demoWorkspaceRelativePath,
      "--task-context-prompt",
      "--focus-path",
      "src/pricing.js",
      "--context-max-files",
      "1",
      "--context-compaction-mode",
      "default",
    ]);
    const focusedPriorityContextOutput = await runCliCommand([
      "dist/index.js",
      "context",
      "demo",
      "--cwd",
      demoWorkspaceRelativePath,
      "--task-context-prompt",
      "--focus-path",
      "src/pricing.js",
      "--context-max-files",
      "1",
      "--context-compaction-mode",
      "focused",
    ]);
    const defaultFocusedRetrievalLine = extractFirstRetrievalMatchLine(
      defaultFocusedContextOutput,
    );
    const focusedPriorityRetrievalLine = extractFirstRetrievalMatchLine(
      focusedPriorityContextOutput,
    );
    assert.match(
      defaultFocusedRetrievalLine,
      /^- src\/cart\.js \| score=/,
      "default compaction should keep the top retrieval match without forced focus promotion",
    );
    assert.doesNotMatch(
      defaultFocusedRetrievalLine,
      /^- src\/pricing\.js \| score=/,
      "default compaction should not synthesize a focused priority retrieval entry",
    );
    assert.match(
      focusedPriorityRetrievalLine,
      /^- src\/pricing\.js \| score=/,
      "focused compaction should surface the focus path in the retrieval section",
    );
    const defaultFocusedOverviewOutput = await runCliCommand([
      "dist/index.js",
      "context",
      "demo",
      "--cwd",
      demoWorkspaceRelativePath,
      "--focus-path",
      "src/pricing.js",
      "--context-max-files",
      "1",
      "--context-compaction-mode",
      "default",
    ]);
    const focusedPriorityOverviewOutput = await runCliCommand([
      "dist/index.js",
      "context",
      "demo",
      "--cwd",
      demoWorkspaceRelativePath,
      "--focus-path",
      "src/pricing.js",
      "--context-max-files",
      "1",
      "--context-compaction-mode",
      "focused",
    ]);
    const defaultFocusedOverviewLine = extractFirstOverviewRetrievalMatchLine(
      defaultFocusedOverviewOutput,
    );
    const focusedPriorityOverviewLine = extractFirstOverviewRetrievalMatchLine(
      focusedPriorityOverviewOutput,
    );
    assert.match(
      defaultFocusedOverviewLine,
      /^- src\/cart\.js \| score=/,
      "default overview compaction should keep the top retrieval match without forced focus promotion",
    );
    assert.match(
      focusedPriorityOverviewLine,
      /^- src\/pricing\.js \| score=/,
      "focused overview compaction should surface the focus path in the regular context output",
    );
    const { contextProvider: focusedContextProvider } =
      createTaskContextWorkspaceServices({
        workspaceRoot: demoWorkspaceAbsolutePath,
        repositoryKnowledgeStore: smokeKnowledgeStore,
        contextCompaction: {
          mode: "focused",
          promptBudget: {
            retrievalMatchLimit: 1,
          },
        },
      });
    const directFocusedTaskContext = await focusedContextProvider.buildTaskContext({
      task: "demo",
      priorityPaths: ["src/pricing.js"],
    });
    assert.match(
      directFocusedTaskContext.prompt,
      /Relevant files for the current task:\s*\r?\n\r?\n- src\/pricing\.js \| score=/,
      "priorityPaths should flow through ContextManager into focused compaction, not get dropped before the loader",
    );

    const runMemoryAfterSuccess = await loadRunMemorySnapshot();
    assert(
      [sessionPath, singleRunSessionPath].includes(
        runMemoryAfterSuccess.lastSucceededTask?.sessionPath ?? "",
      ),
      "run memory should keep the latest successful inspect session path",
    );

    await runWorkspaceCommand(["run", "seed-bug"], demoWorkspaceRelativePath);
    const seededBugSource = await readFile(
      resolve(demoWorkspaceAbsolutePath, "src/pricing.js"),
      "utf8",
    );
    assert.match(
      seededBugSource,
      /return items\.reduce\(\(total, item\) => total \+ item\.unitPrice, 0\);/,
      "seed-bug should put the temp demo workspace into the known failing subtotal state",
    );
    const successfulFixRunOutput = await runCliCommand([
      "dist/index.js",
      "run",
      demoFixTask,
      "--provider",
      "mock",
      "--cwd",
      demoWorkspaceRelativePath,
      "--approval",
      "always",
      "--verify-mode",
      "off",
      "--agent-mode",
      "multi",
      "--max-steps",
      "16",
      "--context-compaction-mode",
      "focused",
    ]);
    assert.match(
      successfulFixRunOutput,
      /^Task status:\s+completed$/m,
      "the actual CLI repair flow should still complete when verification is explicitly disabled for this sandboxed smoke",
    );
    assert.match(
      successfulFixRunOutput,
      /PERMISSION:\s*\r?\nallow \| source=approval-mode \| role=implementer\s*\r?\nREASON: Approval mode always automatically allows this action\./,
      "the successful CLI repair flow should surface the allowed permission decision for implementer edits",
    );
    const successfulFixSessionPath = extractSessionPath(successfulFixRunOutput);
    const successfulFixSession = await loadPersistedSession(successfulFixSessionPath);
    assert.equal(
      successfulFixSession.taskRun?.finalVerdict?.status,
      "passed",
      "the sandbox-safe successful repair flow should persist a passed final verdict",
    );
    assert.equal(
      successfulFixSession.taskRun?.verificationPlan?.mode,
      "off",
      "the sandbox-safe successful repair flow should persist verification mode off",
    );
    assert.match(
      successfulFixSession.taskRun?.contextPrompt ?? "",
      /Relevant files for the current task:/,
      "the sandbox-safe successful repair flow should persist the full task-context prompt",
    );
    const fixedPricingSource = await readFile(
      resolve(demoWorkspaceAbsolutePath, "src/pricing.js"),
      "utf8",
    );
    assert.match(
      fixedPricingSource,
      /item\.unitPrice \* item\.quantity/,
      "the sandbox-safe successful repair flow should really patch the temp workspace source",
    );
    await runWorkspaceCommand(["test"], demoWorkspaceRelativePath);
    await runWorkspaceCommand(["run", "seed-bug"], demoWorkspaceRelativePath);
    const verifierSuccessResult = await runVerifierSuccessHarness();
    assert.equal(
      verifierSuccessResult.status,
      "completed",
      "the verifier-success harness should complete successfully",
    );
    assert.equal(
      verifierSuccessResult.structuredOutput?.finalVerdict?.status,
      "passed",
      "the verifier-success harness should persist a passed final verdict",
    );
    assert.equal(
      verifierSuccessResult.structuredOutput?.verificationPlan?.selectedCommand?.command,
      "npm.cmd test",
      "the verifier-success harness should still use the planned npm.cmd test verification command",
    );
    const verifierSuccessVerificationArtifact =
      verifierSuccessResult.structuredOutput?.artifacts.find((artifact) =>
        artifact.type === "verification-result"
      );
    assert(
      verifierSuccessVerificationArtifact?.type === "verification-result",
      "the verifier-success harness should persist a verification artifact",
    );
    const verifierSuccessVerificationData = verifierSuccessVerificationArtifact.data as {
      commands: readonly string[];
      evidence: readonly string[];
    };
    assert(
      verifierSuccessVerificationData.commands.includes("npm.cmd test"),
      "the verifier-success harness should persist the shell command in the verification artifact",
    );
    assert(
      verifierSuccessVerificationData.evidence.some((line: string) =>
        /npm\.cmd test \| # pass 1/i.test(line)
      ),
      "the verifier-success harness should persist positive shell evidence",
    );
    const verifierSuccessSession = await loadPersistedSession(
      verifierSuccessResult.sessionPath,
    );
    assert.match(
      verifierSuccessSession.taskRun?.contextPrompt ?? "",
      /Explicitly referenced file snapshots:/,
      "the verifier-success harness should persist the full task-context prompt into the saved session",
    );
    assert.equal(
      verifierSuccessSession.taskRun?.runtimeConfig?.provider,
      "mock",
      "the verifier-success harness should persist provider metadata in the saved session",
    );
    assert.equal(
      verifierSuccessSession.taskRun?.runtimeConfig?.verifyMode,
      "required",
      "the verifier-success harness should persist verify mode metadata in the saved session",
    );
    await assertInteractiveAskPathPermissionSurface();
    const successfulMarkdownReportOutput = await runCliCommand([
      "dist/index.js",
      "report",
      verifierSuccessResult.sessionPath,
      "--format",
      "markdown",
    ]);
    assert.match(
      successfulMarkdownReportOutput,
      /^## Runtime Config$/m,
      "the success report should render the runtime config section",
    );
    assert.match(
      successfulMarkdownReportOutput,
      /- Provider: mock/,
      "the success report should render the persisted provider",
    );
    assert.match(
      successfulMarkdownReportOutput,
      /^## Task Context Surface$/m,
      "the success report should render the persisted task-context surface section",
    );
    assert.match(
      successfulMarkdownReportOutput,
      /^## Task Context Prompt$/m,
      "the success report should render the persisted full task-context prompt section",
    );
    assert.match(
      successfulMarkdownReportOutput,
      /- Session memory \(run-memory\.json\): \d+\/\d+ lines \| preview: Saved at:/,
      "the success report should surface the persisted session-memory summary",
    );
    assert.match(
      successfulMarkdownReportOutput,
      /- Prompt size: \d+\/\d+ chars \| \d+\/\d+ lines(?: \| truncated)?/,
      "the success report should surface prompt-size compaction diagnostics",
    );
    assert.match(
      successfulMarkdownReportOutput,
      /- Truncated sections: .+/,
      "the success report should surface truncated-section diagnostics",
    );
    assert.match(
      successfulMarkdownReportOutput,
      /- Retrieval matches kept: \d+\/\d+(?: \| truncated)?/,
      "the success report should surface retrieval compaction counts",
    );
    assert.match(
      successfulMarkdownReportOutput,
      /## Task Context Prompt[\s\S]*Relevant files for the current task:/,
      "the success report should include the persisted task-context prompt body",
    );
    assert.match(
      successfulMarkdownReportOutput,
      /### Explorer[\s\S]*- Tasks: file-scope:completed \(/,
      "the success report should render explorer task status details",
    );
    assert.match(
      successfulMarkdownReportOutput,
      /### Implementer[\s\S]*- Notes: Updated src\/pricing\.js/,
      "the success report should render implementation notes from tool evidence",
    );
    assert.match(
      successfulMarkdownReportOutput,
      /### Verifier[\s\S]*- Notes: Ran the focused verification command and the checkout test passed\./,
      "the success report should render verification notes",
    );
    assert.match(
      successfulMarkdownReportOutput,
      /### Verifier[\s\S]*- Blocked reasons: \(none\)/,
      "the success report should render an explicit empty blocked-reasons line for verification",
    );
    assert.match(
      successfulMarkdownReportOutput,
      /shell \| npm\.cmd test \| # pass 1 \| permission=allow via approval-mode \(risk=package-script\)/i,
      "the success report should surface allowed shell permission evidence in the key-evidence summary",
    );
    await assertNormalizedReportFixtureMatches({
      fixturePath: successReportFixturePath,
      actualReport: successfulMarkdownReportOutput,
      label: "repair-success report fixture",
    });
    const successfulTextReportOutput = await runCliCommand([
      "dist/index.js",
      "report",
      verifierSuccessResult.sessionPath,
      "--format",
      "text",
    ]);
    assert.match(
      successfulTextReportOutput,
      /^Runtime config:$/m,
      "the success text report should render the runtime config section",
    );
    assert.match(
      successfulTextReportOutput,
      /^- Provider: mock$/m,
      "the success text report should render the persisted provider",
    );
    assert.match(
      successfulTextReportOutput,
      /^Task context surface:$/m,
      "the success text report should render the persisted task-context surface section",
    );
    assert.match(
      successfulTextReportOutput,
      /^Task context prompt:$/m,
      "the success text report should render the persisted full task-context prompt section",
    );
    assert.match(
      successfulTextReportOutput,
      /^AutoCode Task Report$/m,
      "the success text report should render the plain-text heading",
    );
    assert.match(
      successfulTextReportOutput,
      /^Verification plan:$/m,
      "the success text report should render the verification plan section",
    );
    assert.match(
      successfulTextReportOutput,
      /^Stage artifacts:$/m,
      "the success text report should render the stage artifacts section",
    );
    assert.match(
      successfulTextReportOutput,
      /^Stage timeline:$/m,
      "the success text report should render the stage timeline section",
    );
    assert.match(
      successfulTextReportOutput,
      /^- Prompt size: \d+\/\d+ chars \| \d+\/\d+ lines(?: \| truncated)?$/m,
      "the success text report should surface prompt-size compaction diagnostics",
    );
    assert.match(
      successfulTextReportOutput,
      /^- Truncated sections: .+$/m,
      "the success text report should surface truncated-section diagnostics",
    );
    assert.match(
      successfulTextReportOutput,
      /^Key evidence:$/m,
      "the success text report should render the key evidence section",
    );
    await assertNormalizedReportFixtureMatches({
      fixturePath: successTextReportFixturePath,
      actualReport: successfulTextReportOutput,
      label: "repair-success text report fixture",
    });

    const blockedFixRunOutput = await runCliCommandAllowFailure([
      "dist/index.js",
      "run",
      demoFixTask,
      "--provider",
      "mock",
      "--cwd",
      demoWorkspaceRelativePath,
      "--approval",
      "never",
      "--verify-mode",
      "required",
      "--agent-mode",
      "multi",
      "--max-steps",
      "16",
    ]);
    assert.match(
      blockedFixRunOutput,
      /^Task status:\s+blocked$/m,
      "approval=never should end in a blocked task status instead of completed",
    );
    const blockedFixSessionPath = extractSessionPath(blockedFixRunOutput);
    const blockedFixSession = await loadPersistedSession(blockedFixSessionPath);
    assert.equal(
      blockedFixSession.taskRun?.status,
      "blocked",
      "approval=never should persist a blocked task status",
    );
    assert.equal(
      blockedFixSession.taskRun?.finalVerdict?.status,
      "blocked",
      "approval=never should persist a blocked final verdict",
    );
    const blockedExplorerArtifact = blockedFixSession.taskRun?.artifacts?.find(
      (artifact) => artifact.type === "explorer-findings",
    );
    assert(
      blockedExplorerArtifact,
      "the blocked mock repair flow should persist explorer findings",
    );
    assert.doesNotMatch(
      blockedExplorerArtifact.summary ?? "",
      /subtotal ignores quantity/i,
      "the blocked mock repair flow should not claim the pricing bug still exists once the workspace is already fixed",
    );
    assert.match(
      blockedFixSession.taskRun?.finalVerdict?.summary ?? "",
      /blocked/i,
      "the blocked run verdict should explain the blocked state",
    );
    assert.equal(
      blockedFixSession.taskRun?.verificationPlan?.selectedCommand?.command,
      "npm.cmd test",
      "the blocked mock repair flow should still persist the selected verification command",
    );
    const blockedApplyPatchEntry = blockedFixSession.taskRun?.changeLedger?.entries?.find(
      (entry) => entry.kind === "apply_patch",
    );
    assert.equal(
      blockedApplyPatchEntry?.executionStatus,
      "failed",
      "the blocked mock repair flow should persist the no-op apply_patch failure in the change ledger",
    );
    assert.equal(
      blockedApplyPatchEntry?.applied,
      false,
      "the blocked mock repair flow should not mark the no-op apply_patch failure as applied",
    );
    assert.equal(
      blockedApplyPatchEntry?.reviewState,
      "unsafe",
      "the blocked mock repair flow should surface the no-op apply_patch failure as unsafe in the ledger",
    );
    assert.equal(
      [...(blockedFixSession.taskRun?.verificationPlan?.targetFiles ?? [])]
        .sort()
        .join("|"),
      [...demoVerificationTargetFiles].sort().join("|"),
      "the blocked mock repair flow should still persist cleaned verification target files",
    );
    assert.equal(
      blockedFixSession.taskRun?.contextSummary?.compactionMode,
      "default",
      "the blocked mock repair flow should persist the task-context surface summary",
    );
    assert(
      (blockedFixSession.taskRun?.contextSummary?.promptSize?.compactedChars ?? 0) > 0,
      "the blocked mock repair flow should persist prompt-size compaction diagnostics",
    );
    assert(
      blockedFixSession.taskRun?.contextSummary?.truncatedSections?.includes(
        "Repository knowledge memory",
      ) ?? false,
      "the blocked mock repair flow should persist a visible truncated-section diagnostic",
    );
    assert(
      blockedFixSession.taskRun?.contextSummary?.memoryLayers?.some((layer) =>
        layer.label === "Session memory (run-memory.json)" && layer.present
      ) ?? false,
      "the blocked mock repair flow should persist a visible session-memory layer summary",
    );
    assert.match(
      blockedFixSession.taskRun?.contextPrompt ?? "",
      /Relevant files for the current task:/,
      "the blocked mock repair flow should persist the full task-context prompt",
    );

    const markdownReportOutput = await runCliCommand([
      "dist/index.js",
      "report",
      blockedFixSessionPath,
      "--format",
      "markdown",
    ]);
    assert.match(
      markdownReportOutput,
      /^# AutoCode Task Report$/m,
      "the report command should render a markdown heading",
    );
    assert.match(
      markdownReportOutput,
      /^## Verification Plan$/m,
      "the report command should render the verification plan section",
    );
    assert.match(
      markdownReportOutput,
      /^## Runtime Config$/m,
      "the blocked report should render the runtime config section",
    );
    assert.match(
      markdownReportOutput,
      /^## Task Context Surface$/m,
      "the blocked report should render the persisted task-context surface section",
    );
    assert.match(
      markdownReportOutput,
      /^## Task Context Prompt$/m,
      "the blocked report should render the persisted full task-context prompt section",
    );
    assert.match(
      markdownReportOutput,
      /^### Implementer$/m,
      "the report command should render stage artifact sections",
    );
    assert.match(
      markdownReportOutput,
      /^## Stage Timeline$/m,
      "the report command should render the stage timeline section",
    );
    assert.match(
      markdownReportOutput,
      /^## Key Evidence$/m,
      "the report command should render the key evidence section",
    );
    assert.match(
      markdownReportOutput,
      /### Explorer[\s\S]*- Tasks: file-scope:completed \(/,
      "the blocked report should render explorer task status details",
    );
    assert.match(
      markdownReportOutput,
      /### Implementer[\s\S]*- Notes: Search string not found in /,
      "the blocked report should render implementation notes from no-op tool evidence",
    );
    assert.match(
      markdownReportOutput,
      /### Verifier[\s\S]*- Notes: \(none\)/,
      "the blocked report should render an explicit empty verification notes line",
    );
    assert.match(
      markdownReportOutput,
      /### Verifier[\s\S]*- Blocked reasons: npm\.cmd test \| failed \| Approval denied by mode=never for action: shell/,
      "the blocked report should render evidence-backed verification blocked reasons from the persisted artifact",
    );
    assert.match(
      markdownReportOutput,
      /apply_patch \| Search string not found in /i,
      "the report command should surface the no-op apply_patch evidence instead of collapsing it to completed",
    );
    assert.match(
      markdownReportOutput,
      /shell \| npm\.cmd test \| failed \| Approval denied by mode=never for action: shell/i,
      "the report command should surface blocked verification command evidence with the planned command name",
    );
    assert.match(
      markdownReportOutput,
      /- Project rules memory \(AUTO_CODE\.md\): \d+\/\d+ lines(?: \| truncated)? \| preview: # Demo Workspace Rules/,
      "the blocked report should surface the persisted project-rules memory summary",
    );
    assert.match(
      markdownReportOutput,
      /- Prompt size: \d+\/\d+ chars \| \d+\/\d+ lines(?: \| truncated)?/,
      "the blocked report should surface prompt-size compaction diagnostics",
    );
    assert.match(
      markdownReportOutput,
      /- Truncated sections: .+/,
      "the blocked report should surface truncated-section diagnostics",
    );
    assert.match(
      markdownReportOutput,
      /- Retrieval matches kept: \d+\/\d+(?: \| truncated)?/,
      "the blocked report should surface retrieval compaction counts",
    );
    assert.match(
      markdownReportOutput,
      /## Task Context Prompt[\s\S]*Relevant files for the current task:/,
      "the blocked report should include the persisted task-context prompt body",
    );
    assert.doesNotMatch(
      markdownReportOutput,
      /\bpricing\.js, checkout\.test\.js\b/,
      "the report should not reintroduce nonexistent bare verification target paths",
    );
    assert.doesNotMatch(
      markdownReportOutput,
      /subtotal ignores quantity/i,
      "the blocked report should not claim a pricing bug after the workspace has already been repaired",
    );
    await assertNormalizedReportFixtureMatches({
      fixturePath: blockedReportFixturePath,
      actualReport: markdownReportOutput,
      label: "approval-blocked report fixture",
    });
    const blockedTextReportOutput = await runCliCommand([
      "dist/index.js",
      "report",
      blockedFixSessionPath,
      "--format",
      "text",
    ]);
    assert.match(
      blockedTextReportOutput,
      /^AutoCode Task Report$/m,
      "the blocked text report should render the plain-text heading",
    );
    assert.match(
      blockedTextReportOutput,
      /^Verification plan:$/m,
      "the blocked text report should render the verification plan section",
    );
    assert.match(
      blockedTextReportOutput,
      /^Runtime config:$/m,
      "the blocked text report should render the runtime config section",
    );
    assert.match(
      blockedTextReportOutput,
      /^Task context surface:$/m,
      "the blocked text report should render the persisted task-context surface section",
    );
    assert.match(
      blockedTextReportOutput,
      /^Task context prompt:$/m,
      "the blocked text report should render the persisted full task-context prompt section",
    );
    assert.match(
      blockedTextReportOutput,
      /^Stage artifacts:$/m,
      "the blocked text report should render the stage artifacts section",
    );
    assert.match(
      blockedTextReportOutput,
      /^Stage timeline:$/m,
      "the blocked text report should render the stage timeline section",
    );
    assert.match(
      blockedTextReportOutput,
      /^- Prompt size: \d+\/\d+ chars \| \d+\/\d+ lines(?: \| truncated)?$/m,
      "the blocked text report should surface prompt-size compaction diagnostics",
    );
    assert.match(
      blockedTextReportOutput,
      /^- Truncated sections: .+$/m,
      "the blocked text report should surface truncated-section diagnostics",
    );
    assert.match(
      blockedTextReportOutput,
      /^Key evidence:$/m,
      "the blocked text report should render the key evidence section",
    );
    await assertNormalizedReportFixtureMatches({
      fixturePath: blockedTextReportFixturePath,
      actualReport: blockedTextReportOutput,
      label: "approval-blocked text report fixture",
    });

    const runMemoryAfterBlocked = await loadRunMemorySnapshot();
    assert.equal(
      runMemoryAfterBlocked.lastSucceededTask?.task,
      demoFixTask,
      "run memory should retain the latest successful repair task after the later blocked run",
    );
    assert.equal(
      runMemoryAfterBlocked.lastFailure?.status,
      "blocked",
      "run memory should retain the blocked outcome from the latest failed demo run",
    );
    assert.equal(
      runMemoryAfterBlocked.lastFailure?.sessionPath,
      blockedFixSessionPath,
      "run memory should point to the blocked demo session",
    );
    assert(
      runMemoryAfterBlocked.recentModifiedFiles.includes("src/pricing.js"),
      "run memory should retain the modified demo file from the successful repair flow",
    );
    assert(
      runMemoryAfterBlocked.recentVerificationCommands.includes("npm.cmd test"),
      "run memory should retain the focused verification command from the blocked repair flow",
    );

    console.log(
      `Demo-MVP smoke passed for ${demoWorkspaceTemplateRelativePath}. Session: ${blockedFixSessionPath}`,
    );
  } finally {
    if (originalUserHomeOverride === undefined) {
      delete process.env.AUTO_CODE_USER_HOME;
    } else {
      process.env.AUTO_CODE_USER_HOME = originalUserHomeOverride;
    }
    if (originalDisableLearnedPreferences === undefined) {
      delete process.env.AUTO_CODE_DISABLE_LEARNED_PREFERENCES;
    } else {
      process.env.AUTO_CODE_DISABLE_LEARNED_PREFERENCES =
        originalDisableLearnedPreferences;
    }
    await rm(demoSmokeUserHomeAbsolutePath, { recursive: true, force: true });
    await rm(demoWorkspaceAbsolutePath, { recursive: true, force: true });
  }
}

async function runCliCommand(args: string[]): Promise<string> {
  try {
    return await executeCliCommand(args);
  } catch (error) {
    if (error instanceof SmokeCliCommandError) {
      throw error;
    }

    throw new SmokeCliCommandError(String(error), "");
  }
}

async function runCliCommandAllowFailure(args: string[]): Promise<string> {
  try {
    return await runCliCommand(args);
  } catch (error) {
    if (error instanceof SmokeCliCommandError) {
      return error.output;
    }

    throw error;
  }
}

async function runCliCommandWithInput(params: {
  args: string[];
  inputLines: readonly string[];
  env?: NodeJS.ProcessEnv;
}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, params.args, {
      cwd: repoRoot,
      env: params.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdoutParts: string[] = [];
    const stderrParts: string[] = [];

    child.stdout.on("data", (chunk: string | Buffer) => {
      stdoutParts.push(chunk.toString());
    });
    child.stderr.on("data", (chunk: string | Buffer) => {
      stderrParts.push(chunk.toString());
    });
    child.on("error", (error) => {
      reject(error);
    });
    child.on("close", (code) => {
      const output = [
        stdoutParts.join(""),
        stderrParts.join(""),
      ].filter((value) => value.trim().length > 0).join("\n");
      if (code && code !== 0) {
        reject(
          new SmokeCliCommandError(
            `Interactive CLI command exited with non-zero status: ${code}`,
            output.length > 0 ? `${output}\n` : "",
          ),
        );
        return;
      }

      resolve(output);
    });

    child.stdin.write(`${params.inputLines.join("\n")}\n`);
    child.stdin.end();
  });
}

async function runWorkspaceCommand(
  args: string[],
  workspaceRelativePath: string,
): Promise<string> {
  const workspaceRoot = resolve(repoRoot, workspaceRelativePath);

  if (args[0] === "run" && args[1] === "seed-bug") {
    await seedDemoWorkspaceBug();
    return "seed-bug";
  }

  if (args[0] === "run" && args[1] === "seed-fix") {
    await seedDemoWorkspaceFix();
    return "seed-fix";
  }

  if (args[0] === "test") {
    await assertDemoWorkspaceTestPasses();
    return "test-passed";
  }

  throw new Error(`Unsupported workspace command in smoke: ${args.join(" ")}`);
}

class SmokeCliCommandError extends Error {
  constructor(
    message: string,
    readonly output: string,
  ) {
    super(message);
    this.name = "SmokeCliCommandError";
  }
}

async function executeCliCommand(args: string[]): Promise<string> {
  if (args[0] !== "dist/index.js") {
    throw new Error(`Unsupported CLI entrypoint in smoke: ${args.join(" ")}`);
  }

  const originalArgv = [...process.argv];
  const originalExitCode = process.exitCode;
  const outputParts: string[] = [];
  const originalConsoleLog = console.log;
  const originalConsoleError = console.error;
  const originalStdoutWrite = process.stdout.write.bind(process.stdout);
  const originalStderrWrite = process.stderr.write.bind(process.stderr);

  console.log = (...messages: unknown[]) => {
    outputParts.push(messages.map(formatConsoleValue).join(" "));
  };
  console.error = (...messages: unknown[]) => {
    outputParts.push(messages.map(formatConsoleValue).join(" "));
  };
  process.stdout.write = ((chunk: string | Uint8Array, encoding?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => {
    outputParts.push(formatConsoleValue(typeof chunk === "string" ? chunk : chunk.toString()));
    if (typeof encoding === "function") {
      encoding();
    } else if (typeof callback === "function") {
      callback();
    }
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array, encoding?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => {
    outputParts.push(formatConsoleValue(typeof chunk === "string" ? chunk : chunk.toString()));
    if (typeof encoding === "function") {
      encoding();
    } else if (typeof callback === "function") {
      callback();
    }
    return true;
  }) as typeof process.stderr.write;
  process.exitCode = 0;
  process.argv = ["node", "auto-code", ...args.slice(1)];

  try {
    const program = createCliProgram();
    await program.parseAsync(process.argv);
  } catch (error) {
    const output = `${outputParts.join("\n")}\n`.trim();
    throw new SmokeCliCommandError(
      error instanceof Error ? error.message : String(error),
      output.length > 0 ? `${output}\n` : "",
    );
  } finally {
    console.log = originalConsoleLog;
    console.error = originalConsoleError;
    process.stdout.write = originalStdoutWrite;
    process.stderr.write = originalStderrWrite;
    process.argv = originalArgv;
  }

  const output = `${outputParts.join("\n")}\n`;
  const exitCode = process.exitCode ?? 0;
  process.exitCode = originalExitCode;

  if (exitCode !== 0) {
    throw new SmokeCliCommandError(
      `Command exited with non-zero status: ${exitCode}`,
      output,
    );
  }

  return output;
}

function formatConsoleValue(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }

  return String(value);
}

async function assertDemoWorkspaceTestPasses(): Promise<void> {
  const cartModule = await importDemoWorkspaceCartModule();
  const items = [
    { sku: "pen", quantity: 2, unitPrice: 15 },
    { sku: "notebook", quantity: 1, unitPrice: 20 },
  ];
  const cart = cartModule.createCart(items, true);
  const summary = cartModule.checkout(cart);

  assert.equal(summary.itemCount, 3);
  assert.equal(summary.total, 45);
}

async function importDemoWorkspaceCartModule(): Promise<{
  createCart: (
    items: Array<{ quantity: number; unitPrice: number; sku: string }>,
    isMember?: boolean,
  ) => {
    items: Array<{ quantity: number; unitPrice: number; sku: string }>;
    isMember: boolean;
  };
  checkout: (cart: { items: Array<{ quantity: number; unitPrice: number }>; isMember: boolean }) => {
    itemCount: number;
    total: number;
  };
}> {
  const pricingPath = resolve(demoWorkspaceAbsolutePath, "src/pricing.js");
  const cartPath = resolve(demoWorkspaceAbsolutePath, "src/cart.js");
  const pricingSource = await readFile(pricingPath, "utf8");
  const pricingUrl = `data:text/javascript;base64,${Buffer.from(pricingSource, "utf8").toString("base64")}`;
  const cartSource = (await readFile(cartPath, "utf8")).replace(
    /from\s+"\.\/pricing\.js"/,
    `from "${pricingUrl}"`,
  );

  return import(
    `data:text/javascript;base64,${Buffer.from(cartSource, "utf8").toString("base64")}`
  ) as Promise<{
    createCart: (
      items: Array<{ quantity: number; unitPrice: number; sku: string }>,
      isMember?: boolean,
    ) => {
      items: Array<{ quantity: number; unitPrice: number; sku: string }>;
      isMember: boolean;
    };
    checkout: (cart: { items: Array<{ quantity: number; unitPrice: number }>; isMember: boolean }) => {
      itemCount: number;
      total: number;
    };
  }>;
}

async function seedDemoWorkspaceBug(): Promise<void> {
  await withWorkingDirectory(demoWorkspaceAbsolutePath, async () => {
    await writeFile(
      "src/pricing.js",
      `export function calculateSubtotal(items) {
  return items.reduce((total, item) => total + item.unitPrice, 0);
}

export function applyMemberDiscount(subtotal, isMember) {
  if (!isMember) {
    return subtotal;
  }

  return subtotal - 5;
}

export function calculateFinalTotal(items, isMember) {
  const subtotal = calculateSubtotal(items);
  return applyMemberDiscount(subtotal, isMember);
}
`,
      "utf8",
    );
  });
}

async function seedDemoWorkspaceFix(): Promise<void> {
  await withWorkingDirectory(demoWorkspaceAbsolutePath, async () => {
    await writeFile(
      "src/pricing.js",
      `export function calculateSubtotal(items) {
  return items.reduce(
    (total, item) => total + item.unitPrice * item.quantity,
    0,
  );
}

export function applyMemberDiscount(subtotal, isMember) {
  if (!isMember) {
    return subtotal;
  }

  return subtotal - 5;
}

export function calculateFinalTotal(items, isMember) {
  const subtotal = calculateSubtotal(items);
  return applyMemberDiscount(subtotal, isMember);
}
`,
      "utf8",
    );
  });
}

async function assertPermissionRuleResolutionBehaviors(): Promise<void> {
  await rm(permissionWorkspaceAbsolutePath, {
    recursive: true,
    force: true,
  });
  await mkdir(resolve(permissionWorkspaceAbsolutePath, ".auto-code"), {
    recursive: true,
  });
  await mkdir(resolve(permissionUserHomeAbsolutePath, ".auto-code"), {
    recursive: true,
  });

  const originalUserHomeOverride = process.env.AUTO_CODE_USER_HOME;
  process.env.AUTO_CODE_USER_HOME = permissionUserHomeAbsolutePath;

  try {
    assert.equal(
      classifyShellPermissionRisk("npm.cmd test"),
      "package-script",
      "permission classifier should recognize package-script shell commands",
    );
    assert.equal(
      classifyShellPermissionRisk("curl https://example.com"),
      "networked",
      "permission classifier should recognize network shell commands",
    );
    assert.equal(
      classifyShellPermissionRisk("Get-Content README.md"),
      "read-only",
      "permission classifier should recognize read-only shell commands",
    );
    assert.equal(
      classifyShellPermissionRisk("cmd /c echo hello>note.txt"),
      "workspace-write",
      "permission classifier should recognize shell redirection writes as workspace-write commands",
    );
    assert.equal(
      classifyShellPermissionRisk("Remove-Item -Recurse dist"),
      "destructive",
      "permission classifier should recognize destructive shell commands",
    );

    await writeFile(
      getProjectPermissionRulesPath(permissionWorkspaceAbsolutePath),
      JSON.stringify(
        {
          rules: [
            {
              id: "allow-implementer-patch",
              tool: "apply_patch",
              role: "implementer",
              pathPattern: "src/*",
              decision: "allow",
              reason: "Allow implementer patch writes for the smoke workspace.",
            },
          ],
        },
        null,
        2,
      ),
      "utf8",
    );
    await writeFile(
      getSessionPermissionRulesPath(permissionWorkspaceAbsolutePath),
      JSON.stringify(
        {
          runRules: {
            "session-1": [
              {
                id: "deny-session-shell-test",
                tool: "shell",
                commandPattern: "npm.cmd test",
                decision: "deny",
                reason: "Deny this shell command for one smoke run only.",
              },
            ],
          },
        },
        null,
        2,
      ),
      "utf8",
    );
    await writeFile(
      getUserPermissionRulesPath(),
      JSON.stringify(
        {
          rules: [
            {
              id: "ask-network-shell",
              tool: "shell",
              riskClass: "networked",
              decision: "ask",
              reason: "Networked shell commands must be explicitly approved.",
            },
          ],
        },
        null,
        2,
      ),
      "utf8",
    );

    const projectAllowResolution = await resolveApprovalRequest({
      mode: "never",
      action: "apply_patch",
      details: "demo",
      workspaceRoot: permissionWorkspaceAbsolutePath,
      tool: "apply_patch",
      targetPath: "src/pricing.js",
      role: "implementer",
      runId: "project-rule-run",
    });
    assert.equal(
      projectAllowResolution.decision,
      "allow",
      "project permission rules should override the plain approval-mode fallback",
    );
    assert.equal(
      projectAllowResolution.source,
      "project",
      "project permission rules should report project as the decision source",
    );
    assert.match(
      formatPermissionResolutionLines(projectAllowResolution).join("\n"),
      /^PERMISSION:\r?\nallow \| source=project \| role=implementer \| rule=allow-implementer-patch\r?\nREASON: Allow implementer patch writes for the smoke workspace\.$/m,
      "formatted project permission evidence should surface the rule-backed allow decision for demo outputs",
    );

    const sessionDenyResolution = await resolveApprovalRequest({
      mode: "always",
      action: "shell",
      details: "demo",
      workspaceRoot: permissionWorkspaceAbsolutePath,
      tool: "shell",
      command: "npm.cmd test",
      role: "verifier",
      runId: "session-1",
    });
    assert.equal(
      sessionDenyResolution.decision,
      "deny",
      "session permission rules should be able to deny a specific runId even when approval mode would allow it",
    );
    assert.equal(
      sessionDenyResolution.source,
      "session",
      "session permission rules should report session as the decision source",
    );
    assert.equal(
      sessionDenyResolution.target.riskClass,
      "package-script",
      "session shell permission decisions should include the classified shell risk",
    );

    const userAskResolution = await resolveApprovalRequest({
      mode: "always",
      action: "shell",
      details: "demo",
      workspaceRoot: permissionWorkspaceAbsolutePath,
      tool: "shell",
      command: "curl https://example.com",
      role: "single-agent",
      runId: "user-rule-run",
    });
    assert.equal(
      userAskResolution.decision,
      "ask",
      "user permission rules should override approval-mode allow decisions for matching risk classes",
    );
    assert.equal(
      userAskResolution.source,
      "user",
      "user permission rules should report user as the decision source",
    );
    assert.equal(
      userAskResolution.target.riskClass,
      "networked",
      "user shell permission decisions should include the classified networked risk",
    );
    assert.match(
      formatPermissionResolutionLines(userAskResolution).join("\n"),
      /^PERMISSION:\r?\nask \| source=user \| role=single-agent \| risk=networked \| rule=ask-network-shell\r?\nREASON: Networked shell commands must be explicitly approved\.$/m,
      "formatted user permission evidence should surface the risk-scoped ask decision for demo outputs",
    );

    const systemDenyResolution = await resolveApprovalRequest({
      mode: "always",
      action: "shell",
      details: "demo",
      workspaceRoot: permissionWorkspaceAbsolutePath,
      tool: "shell",
      command: "Remove-Item -Recurse dist",
      role: "implementer",
      runId: "system-policy-run",
    });
    assert.equal(
      systemDenyResolution.decision,
      "deny",
      "system policy should deny destructive shell commands before approval-mode fallback",
    );
    assert.equal(
      systemDenyResolution.source,
      "system-policy",
      "destructive shell denials should report system policy as the decision source",
    );
    assert.equal(
      systemDenyResolution.target.riskClass,
      "destructive",
      "system-policy denials should expose the destructive shell risk class",
    );
    assert.match(
      formatPermissionResolutionLines(systemDenyResolution).join("\n"),
      /^PERMISSION:\r?\ndeny \| source=system-policy \| role=implementer \| risk=destructive \| rule=system-shell-destructive-deny\r?\nREASON: Destructive shell commands are denied by system policy\.$/m,
      "formatted system-policy evidence should surface destructive shell denials for demo outputs",
    );
  } finally {
    if (originalUserHomeOverride === undefined) {
      delete process.env.AUTO_CODE_USER_HOME;
    } else {
      process.env.AUTO_CODE_USER_HOME = originalUserHomeOverride;
    }
    await rm(permissionWorkspaceAbsolutePath, {
      recursive: true,
      force: true,
    });
  }
}

async function assertLayeredMemoryContextBehaviors(): Promise<void> {
  await rm(memoryWorkspaceAbsolutePath, {
    recursive: true,
    force: true,
  });
  await cp(
    demoWorkspaceTemplateAbsolutePath,
    memoryWorkspaceAbsolutePath,
    {
      recursive: true,
      filter(source) {
        return !source.includes(`${demoWorkspaceTemplateAbsolutePath}\\.auto-code`);
      },
    },
  );
  await mkdir(resolve(memoryWorkspaceAbsolutePath, ".auto-code"), {
    recursive: true,
  });
  await mkdir(resolve(memoryUserHomeAbsolutePath, ".auto-code"), {
    recursive: true,
  });

  const originalUserHomeOverride = process.env.AUTO_CODE_USER_HOME;
  process.env.AUTO_CODE_USER_HOME = memoryUserHomeAbsolutePath;
  const seededRunMemory = {
    savedAt: "2026-05-09T00:00:00.000Z",
    lastSucceededTask: {
      task: "Inspect this project",
      sessionPath: "E:\\demo\\.auto-code\\sessions\\inspect.json",
      summary: "Inspect summary",
      changedFiles: ["src/pricing.js"],
    },
    lastFailure: {
      task: "Fix the demo calculation",
      sessionPath: "E:\\demo\\.auto-code\\sessions\\blocked.json",
      summary: "Blocked summary",
      status: "blocked",
    },
    recentModifiedFiles: ["src/pricing.js", "src/cart.js"],
    recentVerificationCommands: ["npm.cmd test"],
    recentTaskHistory: [
      {
        savedAt: "2026-05-09T00:00:00.000Z",
        task: "Fix the demo calculation",
        sessionPath: "E:\\demo\\.auto-code\\sessions\\repair.json",
        status: "completed",
        summary: "The requested changes were completed and verification passed.",
        targetFiles: ["src/pricing.js", "test/checkout.test.js"],
        changedFiles: ["src/pricing.js"],
        verifiedFiles: ["test/checkout.test.js"],
        verificationCommands: ["npm.cmd test"],
      },
    ],
  };

  try {
    await writeFile(
      getRunMemoryPath(memoryWorkspaceAbsolutePath),
      JSON.stringify(seededRunMemory, null, 2),
      "utf8",
    );
    await writeFile(
      resolve(memoryUserHomeAbsolutePath, ".auto-code", "user-preferences.json"),
      JSON.stringify(
        {
          approvalModePreference: "on-request",
          preferredVerificationCommands: ["npm.cmd test"],
        },
        null,
        2,
      ),
      "utf8",
    );

    const preferencesReadOutput = await runCliCommand([
      "dist/index.js",
      "preferences",
    ]);
    assert.match(
      preferencesReadOutput,
      /^User preferences path:\s.+user-preferences\.json$/m,
      "preferences command should show the user-preferences file path",
    );
    assert.match(
      preferencesReadOutput,
      /^Updated:\s+no$/m,
      "preferences command should report a read-only invocation when no entries are supplied",
    );
    assert.match(
      preferencesReadOutput,
      /^- approvalModePreference: on-request$/m,
      "preferences command should render the current approval-mode preference",
    );

    const preferencesWriteOutput = await runCliCommand([
      "dist/index.js",
      "preferences",
      "summaryStyle=verbose",
      "profile.tone=direct",
      "preferredVerificationCommands=[\"npm.cmd test\",\"npm.cmd run check\"]",
      "contextCompaction.mode=focused",
      "contextCompaction.retrievalLimit=1",
      "contextCompaction.promptBudget.directoryLimit=1",
      "contextCompaction.promptBudget.repositoryKnowledgeLineLimit=2",
    ]);
    assert.match(
      preferencesWriteOutput,
      /^Updated:\s+yes$/m,
      "preferences command should report successful writes when entries are supplied",
    );
    assert.match(
      preferencesWriteOutput,
      /^- summaryStyle: verbose$/m,
      "preferences command should render updated primitive preferences",
    );
    assert.match(
      preferencesWriteOutput,
      /^- profile\.tone: direct$/m,
      "preferences command should support dotted nested preference keys",
    );
    assert.match(
      preferencesWriteOutput,
      /^- preferredVerificationCommands: npm\.cmd test \| npm\.cmd run check$/m,
      "preferences command should support JSON array preference values",
    );
    assert.match(
      preferencesWriteOutput,
      /^- contextCompaction\.mode: focused$/m,
      "preferences command should support persisted context-compaction mode preferences",
    );
    assert.match(
      preferencesWriteOutput,
      /^- contextCompaction\.retrievalLimit: 1$/m,
      "preferences command should support persisted retrieval-limit preferences for context compaction",
    );
    assert.match(
      preferencesWriteOutput,
      /^- contextCompaction\.promptBudget\.directoryLimit: 1$/m,
      "preferences command should support persisted prompt-budget preferences for context compaction",
    );
    assert.match(
      preferencesWriteOutput,
      /^- contextCompaction\.promptBudget\.repositoryKnowledgeLineLimit: 2$/m,
      "preferences command should support persisted repository-knowledge budget preferences for context compaction",
    );
    await persistSuccessfulTaskRun({
      task:
        "Run npm.cmd run build, keep the close-out concise, use a friendly tone, and remember it as a successful verification command.",
      workspaceRoot: memoryWorkspaceAbsolutePath,
      approvalMode: "always",
      status: "completed",
      statusHistory: [
        {
          status: "pending",
          timestamp: "2026-05-10T00:00:00.000Z",
        },
        {
          status: "completed",
          timestamp: "2026-05-10T00:00:01.000Z",
        },
      ],
      finalSummary: "Completed a verification-backed run.",
      events: [
        {
          timestamp: "2026-05-10T00:00:00.000Z",
          role: "user",
          content:
            "Run npm.cmd run build, keep the close-out concise, use a friendly tone, and remember it as a successful verification command.",
        },
        {
          timestamp: "2026-05-10T00:00:01.000Z",
          role: "tool",
          content: [
            "Tool shell",
            "Rationale: Run focused verification",
            "Result:",
            "PERMISSION:",
            "allow | source=approval-mode | role=verifier | risk=package-script",
            "REASON: Approval mode always automatically allows this action.",
            "COMMAND:",
            "npm.cmd run build",
            "",
            "# pass 1",
          ].join("\n"),
        },
      ],
      structuredOutput: {
        ...createEmptyTaskRunStructuredOutput(),
        verificationPlan: {
          mode: "required",
          blocking: true,
          summary:
            "Using the explicit verification command from the task: npm.cmd run build",
          targetFiles: ["src/pricing.js"],
          selectedCommand: {
            command: "npm.cmd run build",
            reason: "Explicit verification command from the task.",
            source: "explicit-command",
            targetFiles: ["src/pricing.js"],
          },
          commands: [
            {
              command: "npm.cmd run build",
              reason: "Explicit verification command from the task.",
              source: "explicit-command",
              targetFiles: ["src/pricing.js"],
            },
          ],
        },
        artifacts: [
          {
            stageId: "verifier",
            stageLabel: "Verifier",
            role: "verifier",
            type: "verification-result",
            summary: "Ran npm.cmd run build successfully.",
            data: {
              verdict: "passed",
              commands: ["npm.cmd run build"],
              evidence: ["npm.cmd run build | # pass 1"],
              verifiedFiles: ["src/pricing.js"],
              notes: ["Ran npm.cmd run build successfully."],
              blockedReasons: [],
            },
          },
        ],
        finalVerdict: {
          status: "passed",
          summary: "The requested changes were completed and verification passed.",
          changedFiles: ["src/pricing.js"],
          verification:
            "Verdict=passed ; Commands=npm.cmd run build ; Evidence=npm.cmd run build | # pass 1",
          remainingRisks: [],
          blockingReasons: [],
        },
      },
    });
    const learnedPreferencesOutput = await runCliCommand([
      "dist/index.js",
      "preferences",
    ]);
    assert.match(
      learnedPreferencesOutput,
      /^- approvalModePreference: always$/m,
      "completed runs should automatically learn an explicit non-default approval mode into user preferences",
    );
    assert.match(
      learnedPreferencesOutput,
      /^- summaryStyle: verbose$/m,
      "explicit summary-style preferences should remain stable instead of being overwritten by one successful run",
    );
    assert.match(
      learnedPreferencesOutput,
      /^- profile\.tone: direct$/m,
      "explicit tone preferences should remain stable instead of being overwritten by one successful run",
    );
    assert.match(
      learnedPreferencesOutput,
      /^- preferredVerificationCommands: npm\.cmd test \| npm\.cmd run check \| npm\.cmd run build$/m,
      "completed runs should automatically learn successful verification commands into user preferences",
    );
    const learnedPreferencesJson = JSON.parse(
      await executeUserPreferencesCommand({
        format: "json",
      }),
    ) as {
      preferences?: {
        _learned?: {
          summaryStyleVotes?: {
            concise?: number;
          };
          toneVotes?: {
            friendly?: number;
          };
        };
      };
    };
    assert(
      (learnedPreferencesJson.preferences?._learned?.summaryStyleVotes?.concise ?? 0) >= 3,
      "successful runs should accumulate learned summary-style evidence even when an explicit preference override exists",
    );
    assert(
      (learnedPreferencesJson.preferences?._learned?.toneVotes?.friendly ?? 0) >= 3,
      "successful runs should accumulate learned tone evidence even when an explicit preference override exists",
    );
    await persistSuccessfulTaskRun({
      task:
        "跑 npm.cmd run build，最后展开一点，语气轻松一点，也把这个验证命令记成常用。",
      workspaceRoot: memoryWorkspaceAbsolutePath,
      approvalMode: "always",
      status: "completed",
      statusHistory: [
        {
          status: "pending",
          timestamp: "2026-05-10T00:05:00.000Z",
        },
        {
          status: "completed",
          timestamp: "2026-05-10T00:05:01.000Z",
        },
      ],
      finalSummary: "Completed an implicitly styled verification-backed run.",
      events: [
        {
          timestamp: "2026-05-10T00:05:00.000Z",
          role: "user",
          content:
            "跑 npm.cmd run build，最后展开一点，语气轻松一点，也把这个验证命令记成常用。",
        },
        {
          timestamp: "2026-05-10T00:05:01.000Z",
          role: "tool",
          content: [
            "Tool shell",
            "Rationale: Run focused verification",
            "Result:",
            "PERMISSION:",
            "allow | source=approval-mode | role=verifier | risk=package-script",
            "REASON: Approval mode always automatically allows this action.",
            "COMMAND:",
            "npm.cmd run build",
            "",
            "# pass 2",
          ].join("\n"),
        },
      ],
      structuredOutput: {
        ...createEmptyTaskRunStructuredOutput(),
        verificationPlan: {
          mode: "required",
          blocking: true,
          summary:
            "Using the explicit verification command from the task: npm.cmd run build",
          targetFiles: ["src/pricing.js"],
          selectedCommand: {
            command: "npm.cmd run build",
            reason: "Explicit verification command from the task.",
            source: "explicit-command",
            targetFiles: ["src/pricing.js"],
          },
          commands: [
            {
              command: "npm.cmd run build",
              reason: "Explicit verification command from the task.",
              source: "explicit-command",
              targetFiles: ["src/pricing.js"],
            },
          ],
        },
        artifacts: [
          {
            stageId: "verifier",
            stageLabel: "Verifier",
            role: "verifier",
            type: "verification-result",
            summary: "Ran npm.cmd run build successfully.",
            data: {
              verdict: "passed",
              commands: ["npm.cmd run build"],
              evidence: ["npm.cmd run build | # pass 2"],
              verifiedFiles: ["src/pricing.js"],
              notes: ["Ran npm.cmd run build successfully."],
              blockedReasons: [],
            },
          },
        ],
        finalVerdict: {
          status: "passed",
          summary: "The requested changes were completed and verification passed.",
          changedFiles: ["src/pricing.js"],
          verification:
            "Verdict=passed ; Commands=npm.cmd run build ; Evidence=npm.cmd run build | # pass 2",
          remainingRisks: [],
          blockingReasons: [],
        },
      },
    });
    const implicitLearnedPreferencesOutput = await runCliCommand([
      "dist/index.js",
      "preferences",
    ]);
    assert.match(
      implicitLearnedPreferencesOutput,
      /^- summaryStyle: verbose$/m,
      "explicit summary-style preferences should still outrank later implicit learned signals",
    );
    assert.match(
      implicitLearnedPreferencesOutput,
      /^- profile\.tone: direct$/m,
      "explicit tone preferences should still outrank later implicit learned signals",
    );
    const implicitLearnedPreferencesJson = JSON.parse(
      await executeUserPreferencesCommand({
        format: "json",
      }),
    ) as {
      preferences?: {
        _learned?: {
          summaryStyleVotes?: {
            verbose?: number;
          };
          toneVotes?: {
            casual?: number;
          };
        };
      };
    };
    assert(
      (implicitLearnedPreferencesJson.preferences?._learned?.summaryStyleVotes?.verbose ?? 0) >= 3,
      "implicit broader close-out wording should still be recorded into learned summary-style evidence",
    );
    assert(
      (implicitLearnedPreferencesJson.preferences?._learned?.toneVotes?.casual ?? 0) >= 3,
      "implicit broader tone cues should still be recorded into learned tone evidence",
    );
    const runMemoryWithLearning = JSON.parse(
      await readFile(
        getRunMemoryPath(memoryWorkspaceAbsolutePath),
        "utf8",
      ),
    ) as RunMemory & {
      recentTaskHistory?: Array<{
        changedFiles?: string[];
        verificationCommands?: string[];
      }>;
    };
    assert(
      (runMemoryWithLearning.recentTaskHistory?.length ?? 0) >= 2,
      "workspace run memory should persist recent task history for continuous repository learning",
    );
    assert(
      runMemoryWithLearning.recentTaskHistory?.some((entry) =>
        entry.changedFiles?.includes("src/pricing.js") &&
        entry.verificationCommands?.includes("npm.cmd run build")
      ) ?? false,
      "workspace run memory should retain changed-file and verification-command history for repository learning",
    );
    const fileBackedContextServices = createTaskContextWorkspaceServices({
      workspaceRoot: memoryWorkspaceAbsolutePath,
    });
    await fileBackedContextServices.contextProvider.buildTaskContext({
      task: "Read README.md and inspect src/pricing.js",
    });
    const knowledgeSnapshotPath = getRepositorySummaryKnowledgePath(
      memoryWorkspaceAbsolutePath,
    );
    const persistedKnowledgeSnapshot = JSON.parse(
      await readFile(knowledgeSnapshotPath, "utf8"),
    ) as {
      contextMemory?: string;
      contextMemorySource?: string;
      summary?: unknown;
    };
    const autoCuratedContextMemoryPath = getRepositoryAutoCuratedContextMemoryPath(
      memoryWorkspaceAbsolutePath,
    );
    const persistedAutoCuratedContextMemory = await readFile(
      autoCuratedContextMemoryPath,
      "utf8",
    );
    assert.match(
      persistedKnowledgeSnapshot.contextMemory ?? "",
      /^Auto-curated repository memory:/m,
      "repository knowledge snapshots should persist a dedicated auto-curated context-memory artifact",
    );
    assert.match(
      persistedKnowledgeSnapshot.contextMemory ?? "",
      /^Hot local files:/m,
      "the persisted auto-curated repository knowledge memory artifact should include curated hotspot lines instead of only generic summary facts",
    );
    assert.equal(
      persistedKnowledgeSnapshot.contextMemory,
      persistedAutoCuratedContextMemory,
      "repository knowledge snapshot refresh should persist the same auto-curated memory artifact that is written to the generated repository-memory file",
    );
    assert.equal(
      persistedKnowledgeSnapshot.contextMemorySource,
      "auto-curated-file",
      "repository knowledge snapshots should record that the default persisted contextMemory came from the auto-curated repository-memory pipeline",
    );
    assert.match(
      persistedAutoCuratedContextMemory,
      /^Dependency reference hotspots:/m,
      "the generated repository-memory file should include dependency-reference hotspot curation",
    );
    await writeFile(
      knowledgeSnapshotPath,
      JSON.stringify(
        {
          ...persistedKnowledgeSnapshot,
          contextMemory: [
            "Knowledge snapshot: persisted-memory-smoke",
            "Projects: custom persisted knowledge artifact",
          ].join("\n"),
        },
        null,
        2,
      ),
      "utf8",
    );
    const persistedKnowledgeSnapshotReuse = await loadTaskContextSnapshot({
      repositoryContext: createTaskContextWorkspaceServices({
        workspaceRoot: memoryWorkspaceAbsolutePath,
      }).repositoryContext,
      task: "Read README.md and inspect src/pricing.js",
    });
    assert(
      persistedKnowledgeSnapshotReuse.repositoryKnowledgeMemory?.includes(
        "persisted-memory-smoke",
      ),
      "layered memory snapshot should prefer the persisted repository knowledge memory artifact when it exists",
    );
    assert(
      persistedKnowledgeSnapshotReuse.repositoryKnowledgeMemory?.includes(
        "Task-aware hotspots:",
      ),
      "layered memory snapshots should layer task-aware repository curation on top of persisted repository-memory artifacts",
    );
    await writeFile(
      knowledgeSnapshotPath,
      JSON.stringify(persistedKnowledgeSnapshot, null, 2),
      "utf8",
    );
    await writeFile(
      getRunMemoryPath(memoryWorkspaceAbsolutePath),
      JSON.stringify(seededRunMemory, null, 2),
      "utf8",
    );
    const curatedContextMemoryPath = getRepositoryContextMemoryPath(
      memoryWorkspaceAbsolutePath,
    );
    const curatedContextMemory = [
      "Curated repository memory: memory-smoke",
      "Hot paths: src/pricing.js, test/checkout.test.js",
    ].join("\n");
    await writeFile(
      curatedContextMemoryPath,
      curatedContextMemory,
      "utf8",
    );
    const curatedKnowledgeSnapshot = await loadTaskContextSnapshot({
      repositoryContext: createTaskContextWorkspaceServices({
        workspaceRoot: memoryWorkspaceAbsolutePath,
      }).repositoryContext,
      task: "Read README.md and inspect src/pricing.js",
    });
    assert(
      curatedKnowledgeSnapshot.repositoryKnowledgeMemory?.includes(
        "Curated repository memory: memory-smoke",
      ),
      "layered memory snapshot should prefer a dedicated curated repository-memory file over the auto-curated repository-memory artifact",
    );
    assert(
      !curatedKnowledgeSnapshot.repositoryKnowledgeMemory?.includes(
        "Task-aware hotspots:",
      ),
      "dedicated curated repository-memory files should keep exact override control instead of receiving auto task-aware overlays",
    );
    await fileBackedContextServices.contextProvider.buildTaskContext({
      task: "Read README.md and inspect src/pricing.js",
      forceRefresh: true,
    });
    const persistedCuratedKnowledgeSnapshot = JSON.parse(
      await readFile(knowledgeSnapshotPath, "utf8"),
    ) as {
      contextMemory?: string;
      contextMemorySource?: string;
    };
    assert.equal(
      persistedCuratedKnowledgeSnapshot.contextMemory,
      curatedContextMemory,
      "repository knowledge snapshot refresh should persist curated repository memory into the contextMemory artifact",
    );
    assert.equal(
      persistedCuratedKnowledgeSnapshot.contextMemorySource,
      "curated-file",
      "repository knowledge snapshot refresh should record that contextMemory came from the curated repository-memory file",
    );
    await rm(curatedContextMemoryPath, { force: true });
    await fileBackedContextServices.contextProvider.buildTaskContext({
      task: "Read README.md and inspect src/pricing.js",
      forceRefresh: true,
    });
    const restoredKnowledgeSnapshot = JSON.parse(
      await readFile(knowledgeSnapshotPath, "utf8"),
    ) as {
      contextMemory?: string;
      contextMemorySource?: string;
    };
    assert.match(
      restoredKnowledgeSnapshot.contextMemory ?? "",
      /^Auto-curated repository memory:/m,
      "repository knowledge snapshots should fall back to the auto-curated repository-memory artifact after the curated repository-memory file is removed",
    );
    assert.equal(
      restoredKnowledgeSnapshot.contextMemorySource,
      "auto-curated-file",
      "repository knowledge snapshots should record auto-curated-file after the curated repository-memory file is removed",
    );

    const { contextProvider } = createTaskContextWorkspaceServices({
      workspaceRoot: memoryWorkspaceAbsolutePath,
      repositoryKnowledgeStore: new InMemoryRepositoryKnowledgeStore(),
    });
    const snapshot = await loadTaskContextSnapshot({
      repositoryContext: createTaskContextWorkspaceServices({
        workspaceRoot: memoryWorkspaceAbsolutePath,
        repositoryKnowledgeStore: new InMemoryRepositoryKnowledgeStore(),
      }).repositoryContext,
      task: "Read README.md and inspect src/pricing.js",
    });
    assert(
      snapshot.projectRulesMemory?.includes("Demo Workspace Rules"),
      "layered memory snapshot should include project-rules memory from AUTO_CODE.md",
    );
    assert(
      snapshot.repositoryKnowledgeMemory?.includes("Projects:"),
      "layered memory snapshot should include repository-knowledge memory",
    );
    assert.match(
      snapshot.repositoryKnowledgeMemory ?? "",
      /Task-aware hotspots: .*src\/pricing\.js \[.*task path.*recent successful edit.*recently modified.*\]/,
      "layered memory snapshot should add task-aware repository hotspots using current task paths and learned run-memory feedback",
    );
    assert(
      snapshot.repositoryKnowledgeMemory?.includes(
        "Learned repository precedents: src/pricing.js [tasks=",
      ),
      "layered memory snapshot should surface continuously learned repository precedents from recent task history",
    );
    assert(
      snapshot.repositoryKnowledgeMemory?.includes(
        "Feedback-aware workflow cues: recent success: src/pricing.js | verification reuse: npm.cmd test | learned precedents: src/pricing.js",
      ),
      "layered memory snapshot should surface feedback-aware repository workflow cues from recent successful runs",
    );
    assert(
      snapshot.sessionMemory?.includes("Recent modified files: src/pricing.js, src/cart.js"),
      "layered memory snapshot should include explicit session memory",
    );
    assert(
      snapshot.userPreferencesMemory?.includes("approvalModePreference: always"),
      "layered memory snapshot should reflect approval-mode preferences learned from completed runs",
    );
    assert(
      snapshot.userPreferencesMemory?.includes("summaryStyle: verbose"),
      "layered memory snapshot should retain the explicit summary-style preference after learned evidence accumulates",
    );
    assert(
      snapshot.userPreferencesMemory?.includes("profile.tone: direct"),
      "layered memory snapshot should retain the explicit tone preference after learned evidence accumulates",
    );
    assert(
      snapshot.userPreferencesMemory?.includes(
        "preferredVerificationCommands: npm.cmd test | npm.cmd run check | npm.cmd run build",
      ),
      "layered memory snapshot should reflect successful verification commands learned from completed runs",
    );

    const taskContext = await contextProvider.buildTaskContext({
      task: "Read README.md and inspect src/pricing.js",
    });
    assert.match(
      taskContext.prompt,
      /Project rules memory \(AUTO_CODE\.md\)/,
      "layered memory prompt should render the project-rules memory section",
    );
    assert.match(
      taskContext.prompt,
      /User preferences memory \(~\/\.auto-code\/user-preferences\.json\)/,
      "layered memory prompt should render the user-preferences memory section",
    );
    assert.match(
      taskContext.prompt,
      /Session memory \(run-memory\.json\)/,
      "layered memory prompt should render the session-memory section",
    );
    assert.match(
      taskContext.prompt,
      /Repository knowledge memory/,
      "layered memory prompt should render the repository-knowledge memory section",
    );
    assert.equal(
      taskContext.surfaceSummary.compactionMode,
      "default",
      "layered memory task-context summaries should record the active compaction mode",
    );
    assert(
      taskContext.surfaceSummary.promptSize.compactedChars > 0,
      "layered memory task-context summaries should record prompt-size diagnostics",
    );
    assert(
      taskContext.surfaceSummary.memoryLayers.some((layer) =>
        layer.label === "Session memory (run-memory.json)" &&
        layer.present &&
        layer.preview?.includes("Saved at:")
      ),
      "layered memory task-context summaries should expose the session-memory layer preview",
    );

    const layeredContextOutput = await runCliCommand([
      "dist/index.js",
      "context",
      "Read README.md and inspect src/pricing.js",
      "--cwd",
      memoryWorkspaceAbsolutePath,
      "--compaction-debug",
    ]);
    assert.match(
      layeredContextOutput,
      /^Task context surface:$/m,
      "context command output should render the task-context surface section when a query is provided",
    );
    assert.match(
      layeredContextOutput,
      /^- Compaction mode: focused$/m,
      "context command output should apply the persisted context-compaction mode preference when no CLI override is provided",
    );
    assert.match(
      layeredContextOutput,
      /^- Prompt size: \d+\/\d+ chars \| \d+\/\d+ lines(?: \| truncated)?$/m,
      "context command output should surface prompt-size compaction diagnostics",
    );
    assert.match(
      layeredContextOutput,
      /^- Truncated sections: .+$/m,
      "context command output should surface truncated-section diagnostics",
    );
    assert.match(
      layeredContextOutput,
      /^- Project rules memory \(AUTO_CODE\.md\): \d+\/\d+ lines \| preview: # Demo Workspace Rules/m,
      "context command output should surface project-rules memory directly",
    );
    assert.match(
      layeredContextOutput,
      /^- User preferences memory \(~\/\.auto-code\/user-preferences\.json\): \d+\/\d+ lines(?: \| truncated)? \| preview: approvalModePreference: /m,
      "context command output should surface user-preferences memory directly",
    );
    assert.match(
      layeredContextOutput,
      /^- Session memory \(run-memory\.json\): \d+\/\d+ lines \| preview: Saved at: 2026-05-09T00:00:00\.000Z/m,
      "context command output should surface session memory directly",
    );
    assert.match(
      layeredContextOutput,
      /^- Repository knowledge memory: \d+\/\d+ lines(?: \| truncated)? \| preview: Auto-curated repository memory: /m,
      "context command output should surface repository-knowledge memory directly",
    );
    assert.match(
      layeredContextOutput,
      /^- Retrieval budget: 1 files requested \| 6 files kept \| 4 reasons\/match \| 3 neighbors\/match$/m,
      "compaction-debug output should reflect the persisted retrieval-limit preference while retaining the default retrieval keep budget when no CLI override is provided",
    );
    assert.match(
      layeredContextOutput,
      /^- Summary budget: 1 directories \| 8 extensions \| 6 external dependencies$/m,
      "compaction-debug output should reflect the persisted summary-budget preferences when no CLI override is provided",
    );
    assert.match(
      layeredContextOutput,
      /^- Memory budget: 8 project-rules lines \| 6 user-preferences lines \| 6 session lines \| 2 repository-knowledge lines \| 1200 chars\/section$/m,
      "compaction-debug output should reflect the persisted memory-budget preferences when no CLI override is provided",
    );
    const savedWorkspaceProfileOutput = await runCliCommand([
      "dist/index.js",
      "context",
      "Read README.md and inspect src/pricing.js",
      "--cwd",
      memoryWorkspaceAbsolutePath,
      "--compaction-debug",
      "--context-compaction-mode",
      "default",
      "--context-max-files",
      "2",
      "--context-max-directories",
      "3",
      "--context-max-extensions",
      "4",
      "--context-max-user-preferences-lines",
      "2",
      "--context-max-session-memory-lines",
      "4",
      "--context-max-repository-knowledge-lines",
      "5",
      "--context-max-memory-chars",
      "900",
      "--save-compaction-profile",
    ]);
    assert.match(
      savedWorkspaceProfileOutput,
      /^Saved context compaction profile: .+context-compaction\.json$/m,
      "context command should be able to persist the effective compaction config into the workspace-local compaction profile",
    );
    const savedWorkspaceProfile = JSON.parse(
      await readFile(
        resolve(memoryWorkspaceAbsolutePath, ".auto-code", "context-compaction.json"),
        "utf8",
      ),
    ) as {
      mode?: string;
      retrievalLimit?: number;
      promptBudget?: {
        retrievalMatchLimit?: number;
        directoryLimit?: number;
        extensionLimit?: number;
        userPreferencesLineLimit?: number;
        sessionMemoryLineLimit?: number;
        repositoryKnowledgeLineLimit?: number;
        memorySectionCharLimit?: number;
      };
    };
    assert.equal(
      savedWorkspaceProfile.mode,
      "default",
      "saved workspace-local compaction profiles should persist the effective compaction mode",
    );
    assert.equal(
      savedWorkspaceProfile.retrievalLimit,
      2,
      "saved workspace-local compaction profiles should persist the effective retrieval limit",
    );
    assert.equal(
      savedWorkspaceProfile.promptBudget?.retrievalMatchLimit,
      2,
      "saved workspace-local compaction profiles should persist the effective retrieval keep budget",
    );
    assert.equal(
      savedWorkspaceProfile.promptBudget?.directoryLimit,
      3,
      "saved workspace-local compaction profiles should persist the effective directory budget",
    );
    assert.equal(
      savedWorkspaceProfile.promptBudget?.extensionLimit,
      4,
      "saved workspace-local compaction profiles should persist the effective extension budget",
    );
    assert.equal(
      savedWorkspaceProfile.promptBudget?.userPreferencesLineLimit,
      2,
      "saved workspace-local compaction profiles should persist the effective user-preferences memory budget",
    );
    assert.equal(
      savedWorkspaceProfile.promptBudget?.sessionMemoryLineLimit,
      4,
      "saved workspace-local compaction profiles should persist the effective session-memory budget",
    );
    assert.equal(
      savedWorkspaceProfile.promptBudget?.repositoryKnowledgeLineLimit,
      5,
      "saved workspace-local compaction profiles should persist the effective repository-knowledge memory budget",
    );
    assert.equal(
      savedWorkspaceProfile.promptBudget?.memorySectionCharLimit,
      900,
      "saved workspace-local compaction profiles should persist the effective memory-section char budget",
    );
    const workspaceProfileContextOutput = await runCliCommand([
      "dist/index.js",
      "context",
      "Read README.md and inspect src/pricing.js",
      "--cwd",
      memoryWorkspaceAbsolutePath,
      "--compaction-debug",
    ]);
    assert.match(
      workspaceProfileContextOutput,
      /^- Compaction mode: default$/m,
      "workspace-local context-compaction profiles should override the persisted user-preference mode when no CLI override is provided",
    );
    assert.match(
      workspaceProfileContextOutput,
      /^- Retrieval budget: 2 files requested \| 2 files kept \| 4 reasons\/match \| 3 neighbors\/match$/m,
      "workspace-local context-compaction profiles should override the persisted retrieval-limit preference and replay the saved retrieval keep budget when no CLI override is provided",
    );
    assert.match(
      workspaceProfileContextOutput,
      /^- Summary budget: 3 directories \| 4 extensions \| 6 external dependencies$/m,
      "workspace-local context-compaction profiles should override selected persisted summary budgets when no CLI override is provided",
    );
    assert.match(
      workspaceProfileContextOutput,
      /^- Memory budget: 8 project-rules lines \| 2 user-preferences lines \| 4 session lines \| 5 repository-knowledge lines \| 900 chars\/section$/m,
      "workspace-local context-compaction profiles should replay the saved effective memory-budget fields when no CLI override is provided",
    );
    const overrideContextOutput = await runCliCommand([
      "dist/index.js",
      "context",
      "Read README.md and inspect src/pricing.js",
      "--cwd",
      memoryWorkspaceAbsolutePath,
      "--compaction-debug",
      "--context-compaction-mode",
      "focused",
      "--context-max-files",
      "4",
      "--context-max-directories",
      "5",
      "--context-max-extensions",
      "6",
      "--context-max-dependencies",
      "3",
      "--context-max-user-preferences-lines",
      "3",
    ]);
    assert.match(
      overrideContextOutput,
      /^- Compaction mode: focused$/m,
      "explicit CLI compaction mode should override the workspace-local context-compaction profile",
    );
    assert.match(
      overrideContextOutput,
      /^- Retrieval budget: 4 files requested \| 4 files kept \| 4 reasons\/match \| 3 neighbors\/match$/m,
      "explicit CLI retrieval limits should override the workspace-local context-compaction profile",
    );
    assert.match(
      overrideContextOutput,
      /^- Summary budget: 5 directories \| 6 extensions \| 3 external dependencies$/m,
      "explicit CLI summary budgets should override the workspace-local context-compaction profile",
    );
    assert.match(
      overrideContextOutput,
      /^- Memory budget: 8 project-rules lines \| 3 user-preferences lines \| 4 session lines \| 5 repository-knowledge lines \| 900 chars\/section$/m,
      "explicit CLI memory budgets should override the workspace-local context-compaction profile",
    );
    const interactiveTuneOutput = await runCliCommandWithInput({
      args: [
        "dist/index.js",
        "context",
        "Read README.md and inspect src/pricing.js",
        "--cwd",
        memoryWorkspaceAbsolutePath,
        "--compaction-tune",
        "--compaction-debug",
        "--save-compaction-profile",
      ],
      inputLines: [
        "preset focused",
        "retrieval 3",
        "matches 1",
        "dirs 2",
        "ext 5",
        "deps 4",
        "user 3",
        "session 5",
        "repo 4",
        "chars 700",
        "done",
      ],
      env: {
        ...process.env,
        AUTO_CODE_USER_HOME: memoryUserHomeAbsolutePath,
      },
    });
    assert.match(
      interactiveTuneOutput,
      /Interactive compaction tuning/i,
      "interactive compaction tuning should announce the live tuning header",
    );
    assert.match(
      interactiveTuneOutput,
      /Commands: show \| done \| reset \| help \| preset <balanced\|focused\|tight\|roomy>/i,
      "interactive compaction tuning should expose an iterative command palette instead of only one-shot prompts",
    );
    assert.match(
      interactiveTuneOutput,
      /Applied preset focused: mode=focused \| retrieval=4 \| matches=3/i,
      "interactive compaction tuning should support applying a starting preset before fine-grained edits",
    );
    assert.match(
      interactiveTuneOutput,
      /Updated retrieval: mode=focused \| retrieval=3 \| matches=3/i,
      "interactive compaction tuning should acknowledge incremental retrieval edits during the live loop",
    );
    assert.match(
      interactiveTuneOutput,
      /^- Compaction mode: focused$/m,
      "interactive compaction tuning should apply the tuned compaction mode before rendering output",
    );
    assert.match(
      interactiveTuneOutput,
      /^- Retrieval budget: 3 files requested \| 1 files kept \| 4 reasons\/match \| 3 neighbors\/match$/m,
      "interactive compaction tuning should apply tuned retrieval request and keep budgets before rendering output",
    );
    assert.match(
      interactiveTuneOutput,
      /^- Summary budget: 2 directories \| 5 extensions \| 4 external dependencies$/m,
      "interactive compaction tuning should apply tuned summary budgets before rendering output",
    );
    assert.match(
      interactiveTuneOutput,
      /^- Memory budget: 8 project-rules lines \| 3 user-preferences lines \| 5 session lines \| 4 repository-knowledge lines \| 700 chars\/section$/m,
      "interactive compaction tuning should apply tuned layered memory budgets before rendering output",
    );
    assert.match(
      interactiveTuneOutput,
      /^Saved context compaction profile: .+context-compaction\.json$/m,
      "interactive compaction tuning should still support saving the tuned profile back into the workspace-local compaction profile",
    );
    const interactivelySavedWorkspaceProfile = JSON.parse(
      await readFile(
        resolve(memoryWorkspaceAbsolutePath, ".auto-code", "context-compaction.json"),
        "utf8",
      ),
    ) as {
      mode?: string;
      retrievalLimit?: number;
      promptBudget?: {
        retrievalMatchLimit?: number;
        directoryLimit?: number;
        extensionLimit?: number;
        dependencyLimit?: number;
        userPreferencesLineLimit?: number;
        sessionMemoryLineLimit?: number;
        repositoryKnowledgeLineLimit?: number;
        memorySectionCharLimit?: number;
      };
    };
    assert.equal(
      interactivelySavedWorkspaceProfile.mode,
      "focused",
      "interactive compaction tuning should persist the tuned compaction mode into the workspace-local compaction profile",
    );
    assert.equal(
      interactivelySavedWorkspaceProfile.retrievalLimit,
      3,
      "interactive compaction tuning should persist the tuned retrieval request limit into the workspace-local compaction profile",
    );
    assert.equal(
      interactivelySavedWorkspaceProfile.promptBudget?.retrievalMatchLimit,
      1,
      "interactive compaction tuning should persist the tuned retrieval keep budget into the workspace-local compaction profile",
    );
    assert.equal(
      interactivelySavedWorkspaceProfile.promptBudget?.directoryLimit,
      2,
      "interactive compaction tuning should persist the tuned directory budget into the workspace-local compaction profile",
    );
    assert.equal(
      interactivelySavedWorkspaceProfile.promptBudget?.extensionLimit,
      5,
      "interactive compaction tuning should persist the tuned extension budget into the workspace-local compaction profile",
    );
    assert.equal(
      interactivelySavedWorkspaceProfile.promptBudget?.dependencyLimit,
      4,
      "interactive compaction tuning should persist the tuned external-dependency budget into the workspace-local compaction profile",
    );
    assert.equal(
      interactivelySavedWorkspaceProfile.promptBudget?.userPreferencesLineLimit,
      3,
      "interactive compaction tuning should persist the tuned user-preferences memory budget into the workspace-local compaction profile",
    );
    assert.equal(
      interactivelySavedWorkspaceProfile.promptBudget?.sessionMemoryLineLimit,
      5,
      "interactive compaction tuning should persist the tuned session-memory budget into the workspace-local compaction profile",
    );
    assert.equal(
      interactivelySavedWorkspaceProfile.promptBudget?.repositoryKnowledgeLineLimit,
      4,
      "interactive compaction tuning should persist the tuned repository-knowledge memory budget into the workspace-local compaction profile",
    );
    assert.equal(
      interactivelySavedWorkspaceProfile.promptBudget?.memorySectionCharLimit,
      700,
      "interactive compaction tuning should persist the tuned memory-section char budget into the workspace-local compaction profile",
    );

    const compactedContextProvider = createTaskContextWorkspaceServices({
      workspaceRoot: memoryWorkspaceAbsolutePath,
      repositoryKnowledgeStore: new InMemoryRepositoryKnowledgeStore(),
      contextCompaction: {
        mode: "default",
        promptBudget: {
          projectRulesLineLimit: 2,
          userPreferencesLineLimit: 1,
          sessionMemoryLineLimit: 2,
          repositoryKnowledgeLineLimit: 2,
          memorySectionCharLimit: 160,
        },
      },
    }).contextProvider;
    const compactedTaskContext = await compactedContextProvider.buildTaskContext({
      task: "Read README.md and inspect src/pricing.js",
    });
    assert.match(
      compactedTaskContext.prompt,
      /Project rules memory \(AUTO_CODE\.md\)[\s\S]*\.\.\. \[truncated\]/,
      "layered compaction should compact project-rules memory independently",
    );
    assert.match(
      compactedTaskContext.prompt,
      /User preferences memory \(~\/\.auto-code\/user-preferences\.json\)[\s\S]*\.\.\. \[truncated\]/,
      "layered compaction should compact user-preferences memory independently",
    );
    assert.match(
      compactedTaskContext.prompt,
      /Session memory \(run-memory\.json\)[\s\S]*\.\.\. \[truncated\]/,
      "layered compaction should compact session memory independently",
    );
    assert.match(
      compactedTaskContext.prompt,
      /Repository knowledge memory[\s\S]*\.\.\. \[truncated\]/,
      "layered compaction should compact repository-knowledge memory independently",
    );
    assert(
      compactedTaskContext.surfaceSummary.memoryLayers.every((layer) =>
        !layer.present || layer.truncated
      ),
      "task-context surface summaries should record truncated layered memory after compaction",
    );
    assert(
      compactedTaskContext.surfaceSummary.truncatedSections.includes(
        "Project rules memory (AUTO_CODE.md)",
      ) &&
      compactedTaskContext.surfaceSummary.truncatedSections.includes(
        "Repository knowledge memory",
      ),
      "task-context surface summaries should list truncated sections for compaction debugging",
    );
    assert.equal(
      compactedTaskContext.surfaceSummary.compactionMode,
      "default",
      "task-context surface summaries should preserve the active compaction mode after compaction",
    );

    const verificationHeavyPrompt = buildUserPrompt({
      cwd: memoryWorkspaceAbsolutePath,
      task: "demo verification history",
      repositoryContext: "demo repository context",
      history: [
        {
          role: "tool",
          content: [
            "Tool shell",
            "Rationale: Run focused verification",
            "Result:",
            "COMMAND:",
            "npm.cmd test",
            "",
            "STDOUT:",
            "line-1",
            "line-2",
            "line-3",
            "line-4",
            "line-5",
            "# pass 1",
            "line-6",
            "line-7",
            "line-8",
            "STDERR:",
            "(empty)",
          ].join("\n"),
        },
        {
          role: "tool",
          content: [
            "Tool apply_patch",
            "Rationale: Attempt write",
            "Result:",
            "ERROR:",
            "Approval denied by mode=never for action: apply_patch",
            "Noise",
            "Noise 2",
          ].join("\n"),
        },
      ],
    });
    assert.match(
      verificationHeavyPrompt,
      /COMMAND:\nnpm\.cmd test[\s\S]*# pass 1/,
      "tool-history compaction should preserve focused verification evidence separately from generic shell noise",
    );
    assert.match(
      verificationHeavyPrompt,
      /Approval denied by mode=never for action: apply_patch/,
      "tool-history compaction should preserve permission-denial evidence separately from generic tool noise",
    );

    const workspaceMutationPrompt = buildUserPrompt({
      cwd: memoryWorkspaceAbsolutePath,
      task: "demo workspace mutation history",
      repositoryContext: "demo repository context",
      history: [
        {
          role: "user",
          content: "Earlier turn before workspace mutation.",
        },
        {
          role: "assistant",
          content: "Earlier assistant reasoning anchor.",
        },
        {
          role: "tool",
          content: [
            "Tool workspace_mutation",
            "Rationale: Preserve the live workspace history after a slash mutation.",
            "Result:",
            "UNDO completed for apply_patch src/pricing.js.",
          ].join("\n"),
        },
      ],
    });
    assert.match(
      workspaceMutationPrompt,
      /Earlier turn before workspace mutation\./,
      "workspace-mutation history should retain earlier non-system turns",
    );
    assert.match(
      workspaceMutationPrompt,
      /UNDO completed for apply_patch src\/pricing\.js\./,
      "workspace-mutation history should expose the undo/redo marker to the next prompt",
    );

    const prunedHistory = pruneConversationHistoryForPrompt([
      {
        role: "tool",
        content: "Tool read_file\nRationale: read old file\nResult:\nFILE src/old-1.js\ncontent",
      },
      {
        role: "tool",
        content: "Tool grep\nRationale: search old string\nResult:\nmatch-1",
      },
      {
        role: "tool",
        content: "Tool list_files\nRationale: list old tree\nResult:\nfile-a",
      },
      {
        role: "tool",
        content: "Tool repo_overview\nRationale: old overview\nResult:\nold-overview",
      },
      {
        role: "tool",
        content: "Tool repo_symbols\nRationale: old symbols\nResult:\nold-symbols",
      },
      {
        role: "tool",
        content: "Tool read_file\nRationale: read another old file\nResult:\nFILE src/old-2.js\ncontent",
      },
      {
        role: "tool",
        content: "Tool grep\nRationale: search another old string\nResult:\nmatch-2",
      },
      {
        role: "tool",
        content: "Tool shell\nRationale: old verification\nResult:\nCOMMAND:\nnpm.cmd test\n\nSTDOUT:\n# fail 1\n\nSTDERR:\n(empty)",
      },
      {
        role: "tool",
        content: "Tool apply_patch\nRationale: write once\nResult:\nPATCHED src/pricing.js\nreplaceAll=false",
      },
      {
        role: "tool",
        content: "Tool apply_patch\nRationale: write latest\nResult:\nPATCHED src/pricing.js\nreplaceAll=false",
      },
      {
        role: "tool",
        content: "Tool shell\nRationale: latest verification\nResult:\nCOMMAND:\nnpm.cmd test\n\nSTDOUT:\n# pass 1\n\nSTDERR:\n(empty)",
      },
      {
        role: "tool",
        content: "Tool read_file\nRationale: recent read\nResult:\nFILE src/new.js\ncontent",
      },
      {
        role: "tool",
        content: "Tool read_file\nRationale: recent read 2\nResult:\nFILE src/new-2.js\ncontent",
      },
      {
        role: "tool",
        content: "Tool read_file\nRationale: recent read 3\nResult:\nFILE src/new-3.js\ncontent",
      },
      {
        role: "tool",
        content: "Tool grep\nRationale: recent grep\nResult:\nmatch-3",
      },
      {
        role: "assistant",
        content: "Latest assistant reasoning anchor.",
      },
    ]);
    const prunedHistoryText = prunedHistory
      .map((entry) => entry.content)
      .join("\n---\n");
    assert.doesNotMatch(
      prunedHistoryText,
      /read old file/,
      "stale-context pruning should drop older low-signal tool noise when newer low-signal tool context exists",
    );
    assert.doesNotMatch(
      prunedHistoryText,
      /# fail 1/,
      "stale-context pruning should drop superseded older verification results when a newer result for the same command exists",
    );
    assert.doesNotMatch(
      prunedHistoryText,
      /write once/,
      "stale-context pruning should drop older write events when a newer write to the same path exists",
    );
    assert.match(
      prunedHistoryText,
      /# pass 1/,
      "stale-context pruning should preserve the latest verification evidence",
    );
    assert.match(
      prunedHistoryText,
      /write latest/,
      "stale-context pruning should preserve the latest write event for the same path",
    );

    const compactedStageSummary = compactSequentialStageSummaryForPrompt(
      [
        "Sequential multi-agent run passed.",
        "Original task: demo",
        "Summary: The requested changes were completed and verification passed.",
        "Changed files: src/pricing.js, src/cart.js",
        "Verification: npm.cmd test | # pass 1",
        "Remaining risks: (none)",
        "Noise line 1",
        "Noise line 2",
      ].join("\n"),
      { stale: true },
    );
    assert.match(
      compactedStageSummary,
      /Summary: The requested changes were completed and verification passed\./,
      "multi-agent stage-summary compaction should keep the high-signal summary line",
    );
    assert.doesNotMatch(
      compactedStageSummary,
      /Noise line 1/,
      "multi-agent stage-summary compaction should prune superseded low-signal stage output",
    );
    assert.match(
      compactedStageSummary,
      /\.\.\. \[truncated\]/,
      "multi-agent stage-summary compaction should mark stale stage output as truncated when compacted",
    );

    await writeFile(
      resolve(memoryUserHomeAbsolutePath, ".auto-code", "user-preferences.json"),
      JSON.stringify(
        {
          preferences: {
            approvalModePreference: "always",
            summaryStyle: "verbose",
            profile: {
              tone: "casual",
            },
            preferredVerificationCommands: [
              "npm.cmd test",
              "npm.cmd run build",
            ],
            _meta: {
              preferenceSources: {
                summaryStyle: "learned",
                profileTone: "learned",
              },
            },
            _learned: {
              summaryStyleVotes: {
                verbose: 6,
              },
              toneVotes: {
                casual: 6,
              },
            },
          },
        },
        null,
        2,
      ),
      "utf8",
    );
    await writeFile(
      resolve(memoryUserHomeAbsolutePath, ".auto-code", "user-preferences.json"),
      JSON.stringify(
        {
          approvalModePreference: "on-request",
          summaryStyle: "verbose",
          profile: {
            tone: "casual",
          },
          preferredVerificationCommands: [
            "npm.cmd test",
            "npm.cmd run build",
          ],
          _learned: {
            summaryStyleVotes: {
              verbose: 6,
            },
            toneVotes: {
              casual: 6,
            },
          },
        },
        null,
        2,
      ),
      "utf8",
    );
    await persistSuccessfulTaskRun({
      task:
        "summaryStyle=concise profile.tone=warm Run npm.cmd run build and keep learning from this verification-backed run.",
      workspaceRoot: memoryWorkspaceAbsolutePath,
      approvalMode: "always",
      status: "completed",
      statusHistory: [
        {
          status: "pending",
          timestamp: "2026-05-10T00:10:00.000Z",
        },
        {
          status: "completed",
          timestamp: "2026-05-10T00:10:01.000Z",
        },
      ],
      finalSummary: "Completed a relearned preference run.",
      events: [
        {
          timestamp: "2026-05-10T00:10:00.000Z",
          role: "user",
          content:
            "summaryStyle=concise profile.tone=warm Run npm.cmd run build and keep learning from this verification-backed run.",
        },
        {
          timestamp: "2026-05-10T00:10:00.500Z",
          role: "user",
          content:
            "Please keep the close-out concise, warm, and supportive with no fluff.",
        },
        {
          timestamp: "2026-05-10T00:10:01.000Z",
          role: "tool",
          content: [
            "Tool shell",
            "Rationale: Run focused verification",
            "Result:",
            "PERMISSION:",
            "allow | source=approval-mode | role=verifier | risk=package-script",
            "REASON: Approval mode always automatically allows this action.",
            "COMMAND:",
            "npm.cmd run build",
            "",
            "# pass 3",
          ].join("\n"),
        },
      ],
      structuredOutput: {
        ...createEmptyTaskRunStructuredOutput(),
        verificationPlan: {
          mode: "required",
          blocking: true,
          summary:
            "Using the explicit verification command from the task: npm.cmd run build",
          targetFiles: ["src/pricing.js"],
          selectedCommand: {
            command: "npm.cmd run build",
            reason: "Explicit verification command from the task.",
            source: "explicit-command",
            targetFiles: ["src/pricing.js"],
          },
          commands: [
            {
              command: "npm.cmd run build",
              reason: "Explicit verification command from the task.",
              source: "explicit-command",
              targetFiles: ["src/pricing.js"],
            },
          ],
        },
        artifacts: [
          {
            stageId: "verifier",
            stageLabel: "Verifier",
            role: "verifier",
            type: "verification-result",
            summary: "Ran npm.cmd run build successfully.",
            data: {
              verdict: "passed",
              commands: ["npm.cmd run build"],
              evidence: ["npm.cmd run build | # pass 3"],
              verifiedFiles: ["src/pricing.js"],
              notes: ["Ran npm.cmd run build successfully."],
              blockedReasons: [],
            },
          },
        ],
        finalVerdict: {
          status: "passed",
          summary: "The requested changes were completed and verification passed.",
          changedFiles: ["src/pricing.js"],
          verification:
            "Verdict=passed ; Commands=npm.cmd run build ; Evidence=npm.cmd run build | # pass 3",
          remainingRisks: [],
          blockingReasons: [],
        },
      },
    });
    const relearnedPreferencesJson = JSON.parse(
      await executeUserPreferencesCommand({
        format: "json",
      }),
    ) as {
      preferences?: {
        summaryStyle?: string;
        profile?: {
          tone?: string;
        };
        _meta?: {
          preferenceSources?: {
            summaryStyle?: string;
            profileTone?: string;
          };
        };
      };
    };
    assert.equal(
      relearnedPreferencesJson.preferences?.summaryStyle,
      "concise",
      "learned summary-style preferences should continue updating when their stored source is learned rather than explicit",
    );
    assert.equal(
      relearnedPreferencesJson.preferences?.profile?.tone,
      "warm",
      "learned tone preferences should continue updating when their stored source is learned rather than explicit",
    );
    assert.equal(
      relearnedPreferencesJson.preferences?._meta?.preferenceSources?.summaryStyle,
      "learned",
      "relearned summary-style preferences should keep the learned source marker after updating",
    );
    assert.equal(
      relearnedPreferencesJson.preferences?._meta?.preferenceSources?.profileTone,
      "learned",
      "relearned tone preferences should keep the learned source marker after updating",
    );
  } finally {
    if (originalUserHomeOverride === undefined) {
      delete process.env.AUTO_CODE_USER_HOME;
    } else {
      process.env.AUTO_CODE_USER_HOME = originalUserHomeOverride;
    }
    await rm(memoryWorkspaceAbsolutePath, {
      recursive: true,
      force: true,
    });
  }
}

async function withWorkingDirectory<T>(
  directory: string,
  fn: () => Promise<T>,
): Promise<T> {
  const previous = process.cwd();
  process.chdir(directory);
  try {
    return await fn();
  } finally {
    process.chdir(previous);
  }
}

function extractSessionPath(output: string): string {
  const match = output.match(/^Session saved to (.+\.json)$/m);
  assert(match?.[1], "demo smoke run output should include a saved session path");
  return resolve(match[1].trim());
}

async function loadPersistedSession(
  sessionPath: string,
): Promise<PersistedDemoSession> {
  return JSON.parse(
    await readFile(sessionPath, "utf8"),
  ) as PersistedDemoSession;
}

async function loadRunMemorySnapshot(): Promise<RunMemory> {
  return JSON.parse(
    await readFile(
      resolve(demoWorkspaceAbsolutePath, ".auto-code", "run-memory.json"),
      "utf8",
    ),
  ) as RunMemory;
}

async function assertNormalizedReportFixtureMatches(params: {
  fixturePath: string;
  actualReport: string;
  label: string;
}): Promise<void> {
  if (process.env.AUTO_CODE_WRITE_REPORT_FIXTURE_OUTPUTS === "1") {
    const outputDir = resolve(repoRoot, ".tmp-generated-reports");
    await mkdir(outputDir, { recursive: true });
    await writeFile(
      resolve(outputDir, basename(params.fixturePath)),
      params.actualReport,
      "utf8",
    );
    return;
  }

  const expectedReport = await readFile(params.fixturePath, "utf8");
  assert.equal(
    normalizeDemoReportFixture(params.actualReport),
    normalizeDemoReportFixture(expectedReport),
    `${params.label} should stay aligned with the generated markdown report output`,
  );
}

function normalizeDemoReportFixture(content: string): string {
  return content
    .replace(/\r\n/g, "\n")
    .replace(
      /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\b/g,
      "<timestamp>",
    )
    .replace(
      /[A-Za-z]:\\[^\r\n]*?\\src\\pricing\.js/g,
      "<workspace>\\src\\pricing.js",
    )
    .trim();
}

async function prepareSmokeWorkspace(): Promise<void> {
  await rm(demoWorkspaceAbsolutePath, { recursive: true, force: true });
  await cp(
    demoWorkspaceTemplateAbsolutePath,
    demoWorkspaceAbsolutePath,
    {
      recursive: true,
      filter(source) {
        return !source.includes(`${demoWorkspaceTemplateAbsolutePath}\\.auto-code`);
      },
    },
  );
}

async function runVerifierSuccessHarness() {
  const knowledgeStore = new InMemoryRepositoryKnowledgeStore();
  const { contextProvider } = createTaskContextWorkspaceServices({
    workspaceRoot: demoWorkspaceAbsolutePath,
    repositoryKnowledgeStore: knowledgeStore,
    contextCompaction: {
      mode: "focused",
    },
  });
  const toolRegistry = new ToolRegistry(
    getDefaultToolSet().map((tool) =>
      tool.name === "shell"
        ? {
            ...tool,
            async run(rawArgs, context) {
              const command =
                typeof rawArgs.command === "string"
                  ? rawArgs.command.trim()
                  : "";
              assert.equal(
                command,
                "npm.cmd test",
                "the verifier-success harness should only be used for the planned npm.cmd test command",
              );
              return tool.run(rawArgs, context);
            },
          }
        : tool
    ),
  );
  const agent = new CodingAgent(new MockModelClient(), toolRegistry);

  return executeTaskRun({
    request: createTaskCommandRequest({
      task: demoFixTask,
      workspaceRoot: demoWorkspaceAbsolutePath,
      provider: "mock",
      approvalMode: "always",
      verifyMode: "required",
      agentMode: "multi",
      maxSteps: 16,
      refreshContext: true,
    }),
    contextProvider,
    agent,
  });
}

function extractFirstRetrievalMatchLine(output: string): string {
  const match = output.match(
    /Relevant files for the current task:\s*\r?\n\r?\n(- [^\r\n]+)/,
  );
  assert(
    match?.[1],
    "expected the context prompt to render at least one retrieval match line",
  );
  return match[1];
}

function extractFirstOverviewRetrievalMatchLine(output: string): string {
  const match = output.match(
    /Relevant files for ".*?":\s*\r?\n(- [^\r\n]+)/,
  );
  assert(
    match?.[1],
    "expected the regular context output to render at least one retrieval match line",
  );
  return match[1];
}

async function assertInteractiveAskPathPermissionSurface(): Promise<void> {
  const scriptPath = resolve(
    repoRoot,
    ".tmp-demo-mvp-approval-ask-smoke.mjs",
  );
  const script = [
    "import { shellTool } from './dist/tools/shell.js';",
    "const result = await shellTool.run({ command: 'dir src\\\\pricing.js', timeoutMs: 20000 }, {",
    `  workspaceRoot: ${JSON.stringify(demoWorkspaceAbsolutePath)},`,
    "  approvalMode: 'on-request',",
    "  role: 'single-agent',",
    "  runId: 'demo-mvp-ask-path',",
    "  repositoryContext: null,",
    "});",
    "console.log(result.content);",
    "",
  ].join("\n");

  await writeFile(scriptPath, script, "utf8");

  try {
    const { stdout, stderr } = await execAsync(
      'cmd /c "echo y| node .tmp-demo-mvp-approval-ask-smoke.mjs"',
      {
        cwd: repoRoot,
        maxBuffer: 1024 * 1024 * 8,
      },
    );
    const output = [stdout, stderr].filter((value) => value.trim().length > 0).join("\n");
    assert.match(
      output,
      /PERMISSION:\r?\nallow \| source=approval-mode \| role=single-agent \| risk=read-only/i,
      "interactive ask-path approval should surface a final allow decision after user approval",
    );
    assert.doesNotMatch(
      output,
      /PERMISSION:\r?\nask \| source=approval-mode \| role=single-agent \| risk=read-only/i,
      "interactive ask-path approval should no longer keep the original ask decision in the final tool output",
    );
  } finally {
    await rm(scriptPath, { force: true });
  }
}

async function assertCheckedInDemoWorkspaceCommandsStillRun(): Promise<void> {
  const checkedInWorkspaceAbsolutePath = demoWorkspaceTemplateAbsolutePath;
  const knowledgePath = getRepositorySummaryKnowledgePath(
    checkedInWorkspaceAbsolutePath,
  );
  let originalKnowledge: string | null = null;
  try {
    originalKnowledge = await readFile(knowledgePath, "utf8");
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !("code" in error) ||
      error.code !== "ENOENT"
    ) {
      throw error;
    }
  }

  try {
    const checkedInContextOutput = await runCliCommand([
      "dist/index.js",
      "context",
      "demo",
      "--cwd",
      demoWorkspaceTemplateRelativePath,
    ]);
    assert.match(
      checkedInContextOutput,
      /^Workspace:\s.+examples\\demo-workspace/m,
      "the checked-in demo workspace should support in-place context rendering",
    );
  } finally {
    if (originalKnowledge !== null) {
      const currentKnowledge = await readFile(knowledgePath, "utf8");
      if (currentKnowledge !== originalKnowledge) {
        await writeFile(knowledgePath, originalKnowledge, "utf8");
      }
    } else {
      await rm(resolve(checkedInWorkspaceAbsolutePath, ".auto-code"), {
        recursive: true,
        force: true,
      });
    }
  }
}

async function assertAllowedFailingShellPermissionSurface(): Promise<void> {
  const result = await shellTool.run(
    {
      command: "dir definitely-does-not-exist.txt",
      timeoutMs: 20000,
    },
    {
      workspaceRoot: repoRoot,
      approvalMode: "always",
      role: "single-agent",
      runId: "demo-mvp-shell-fail",
      repositoryContext: null as never,
    },
  );
  assert.equal(
    result.ok,
    false,
    "the allowed failing shell smoke should still return a failing tool result",
  );
  assert.match(
    result.content,
    /PERMISSION:\r?\nallow \| source=approval-mode \| role=single-agent \| risk=read-only/i,
    "allowed failing shell output should retain the permission audit block",
  );
}

async function assertDefaultWindowsShellAndWorkspaceIgnoreBehavior(): Promise<void> {
  const systemPrompt = buildSystemPrompt(getDefaultToolSet());
  assert.match(
    systemPrompt,
    /On Windows, when a command needs PowerShell syntax, emit `powershell -Command "/i,
    "system prompt should tell the model to wrap PowerShell syntax explicitly on Windows",
  );
  assert.match(
    systemPrompt,
    /generated directories such as \.auto-code, \.tmp-\*, dist, and node_modules/i,
    "system prompt should describe the default workspace ignore directories",
  );

  const ignoreArgs = buildDefaultWorkspaceRipgrepIgnoreArgs();
  assert(
    ignoreArgs.includes("!**/.auto-code/**"),
    "ripgrep search defaults should ignore .auto-code",
  );
  assert(
    ignoreArgs.includes("!**/.tmp-*/**"),
    "ripgrep search defaults should ignore .tmp-* directories",
  );
  assert(
    ignoreArgs.includes("!**/dist/**"),
    "ripgrep search defaults should ignore dist",
  );
  assert(
    ignoreArgs.includes("!**/node_modules/**"),
    "ripgrep search defaults should ignore node_modules",
  );

  await rm(workspaceIgnoreAbsolutePath, {
    recursive: true,
    force: true,
  });

  try {
    await mkdir(resolve(workspaceIgnoreAbsolutePath, "src"), {
      recursive: true,
    });
    await mkdir(resolve(workspaceIgnoreAbsolutePath, ".auto-code"), {
      recursive: true,
    });
    await mkdir(resolve(workspaceIgnoreAbsolutePath, ".tmp-cache"), {
      recursive: true,
    });
    await mkdir(resolve(workspaceIgnoreAbsolutePath, "dist"), {
      recursive: true,
    });
    await mkdir(resolve(workspaceIgnoreAbsolutePath, "node_modules", "pkg"), {
      recursive: true,
    });

    await writeFile(
      resolve(workspaceIgnoreAbsolutePath, "src", "keep.ts"),
      "export const keep = true;\n",
      "utf8",
    );
    await writeFile(
      resolve(workspaceIgnoreAbsolutePath, ".auto-code", "ignored.txt"),
      "ignored marker\n",
      "utf8",
    );
    await writeFile(
      resolve(workspaceIgnoreAbsolutePath, ".tmp-cache", "ignored.txt"),
      "ignored marker\n",
      "utf8",
    );
    await writeFile(
      resolve(workspaceIgnoreAbsolutePath, "dist", "bundle.js"),
      "ignored marker\n",
      "utf8",
    );
    await writeFile(
      resolve(workspaceIgnoreAbsolutePath, "node_modules", "pkg", "index.js"),
      "ignored marker\n",
      "utf8",
    );

    const scannedFiles = await scanWorkspaceFiles({
      workspaceRoot: workspaceIgnoreAbsolutePath,
    });
    assert.deepEqual(
      scannedFiles.map((file) => file.path),
      ["src/keep.ts"],
      "workspace scanning should ignore generated directories by default",
    );

    const listFilesOutput = await listFilesTool.run(
      {
        path: ".",
        depth: 3,
      },
      {
        workspaceRoot: workspaceIgnoreAbsolutePath,
        approvalMode: "never",
        role: "single-agent",
        runId: "demo-mvp-ignore-defaults",
        repositoryContext: null as never,
      },
    );
    assert.equal(listFilesOutput.ok, true, "list_files should still succeed");
    assert.match(
      listFilesOutput.content,
      /\[D\] src[\s\S]*\[F\] src\/keep\.ts/,
      "list_files should still surface visible workspace files",
    );
    assert.doesNotMatch(
      listFilesOutput.content,
      /\.auto-code|\.tmp-cache|dist|node_modules/,
      "list_files should hide generated directories by default",
    );
  } finally {
    await rm(workspaceIgnoreAbsolutePath, {
      recursive: true,
      force: true,
    });
  }
}

async function assertCanonicalRunVerdictIgnoresInconsistentSynthesisStatus(): Promise<void> {
  const fallbackPlan = createDefaultTaskPlan(demoFixTask);
  assert.equal(
    fallbackPlan.targetFiles.join(" | "),
    "README.md | src/pricing.js | test/checkout.test.js",
    "default task planning should keep the explicitly named demo files in mention order while dropping directory-only workspace mentions from targetFiles",
  );
  const coercedTaskPlan = coerceTaskPlanArtifact({
    goal: demoFixTask,
    targetFiles: [
      "README.md",
      "src/pricing.js",
      "test/checkout.test.js",
      "examples/demo-workspace",
    ],
    editScope: [
      "README.md",
      "src/pricing.js",
      "test/checkout.test.js",
      "examples/demo-workspace",
    ],
    verificationTargets: [
      "test/checkout.test.js",
      "examples/demo-workspace",
    ],
    explorerTasks: [],
    risks: [],
    doneCriteria: [],
  }, demoFixTask);
  assert.equal(
    coercedTaskPlan.targetFiles.join(" | "),
    "README.md | src/pricing.js | test/checkout.test.js",
    "task-plan artifact coercion should strip directory-only workspace mentions from targetFiles without scrambling mention order",
  );
  assert.equal(
    coercedTaskPlan.editScope.join(" | "),
    "README.md | src/pricing.js | test/checkout.test.js",
    "task-plan artifact coercion should strip directory-only workspace mentions from editScope while preserving mention order",
  );
  const contextSnapshot = await loadTaskContextSnapshot({
    repositoryContext: createTaskContextWorkspaceServices({
      workspaceRoot: demoWorkspaceAbsolutePath,
      repositoryKnowledgeStore: new InMemoryRepositoryKnowledgeStore(),
    }).repositoryContext,
    task: demoFixTask,
  });
  assert.equal(
    contextSnapshot.priorityPaths.join(" | "),
    "README.md | src/pricing.js | test/checkout.test.js",
    "task-context snapshot loading should reuse the shared explicit-file extractor so directory-only workspace mentions do not leak into priorityPaths and explicit file order follows the task text",
  );
  const implementerPriorityPaths = prioritizeStageContextPaths(
    ["README.md", "src/pricing.js", "test/checkout.test.js"],
    "implementer",
  );
  assert.equal(
    implementerPriorityPaths.join(" | "),
    "src/pricing.js | test/checkout.test.js | README.md",
    "implementer stage priority ordering should promote source files ahead of tests and docs for better edit focus",
  );
  const verifierFocusPath = selectStageDefaultFocusPath({
    stageId: "verifier",
    initialPriorityPaths: ["README.md", "src/pricing.js", "test/checkout.test.js"],
    taskPlan: fallbackPlan,
    explorerOutcome: null,
    verificationPlan: {
      mode: "required",
      blocking: true,
      summary: "demo",
      targetFiles: ["test/checkout.test.js"],
      selectedCommand: null,
      commands: [],
    },
  });
  assert.equal(
    verifierFocusPath,
    "test/checkout.test.js",
    "verifier stage default focusPath should prefer the focused test file over README-style task mentions",
  );
  const implementationOutcome = coerceImplementationOutcomeArtifact(
    {
      plannedEdits: ["Fix subtotal calculation in src/pricing.js."],
      actualEdits: ["The model incorrectly claimed success."],
      changedFiles: ["src/pricing.js"],
      status: "completed",
      notes: ["The model incorrectly claimed success."],
      blockedReasons: [],
    },
    fallbackPlan,
    "The model incorrectly claimed success.",
    {
      changedFiles: [],
      blocked: true,
    },
  );
  assert.equal(
    implementationOutcome.status,
    "blocked",
    "implementation artifact coercion should not allow a model to override blocked evidence with completed",
  );

  const noOpImplementationOutcome = coerceImplementationOutcomeArtifact(
    {
      plannedEdits: ["Fix subtotal calculation in src/pricing.js if needed."],
      actualEdits: [
        "Confirmed that src/pricing.js already uses the quantity-aware subtotal logic.",
      ],
      changedFiles: [],
      status: "completed",
      notes: [
        "apply_patch could not find the buggy source because the workspace was already fixed.",
      ],
      blockedReasons: [],
    },
    fallbackPlan,
    "src/pricing.js already multiplies unit price by quantity, so no additional edit was required.",
    {
      changedFiles: [],
    },
  );
  assert.equal(
    noOpImplementationOutcome.status,
    "completed",
    "implementation artifact coercion should preserve already-fixed no-op completions instead of forcing them to failed",
  );

  const verificationOutcome = coerceVerificationOutcomeArtifact(
    {
      verdict: "passed",
      commands: ["npm.cmd test"],
      evidence: ["The model incorrectly claimed success."],
      verifiedFiles: ["test/checkout.test.js"],
      notes: [],
      blockedReasons: [],
    },
    "The model incorrectly claimed success.",
    {
      commands: [],
      verifiedFiles: [],
      blocked: true,
    },
  );
  assert.equal(
    verificationOutcome.verdict,
    "blocked",
    "verification artifact coercion should not allow a model to override blocked evidence with passed",
  );

  const failedVerificationOutcome = coerceVerificationOutcomeArtifact(
    {
      verdict: "passed",
      commands: ["npm.cmd test"],
      evidence: ["The model incorrectly claimed success."],
      verifiedFiles: ["test/checkout.test.js"],
      notes: [],
      blockedReasons: [],
    },
    "The model incorrectly claimed success.",
    {
      commands: ["npm.cmd test"],
      evidence: ["npm.cmd test | failed | # fail 1"],
      verifiedFiles: ["test/checkout.test.js"],
      failed: true,
    },
  );
  assert.equal(
    failedVerificationOutcome.verdict,
    "failed",
    "verification artifact coercion should not allow a model to override failed shell evidence with passed",
  );

  const unstructuredBlockedEvents = [
    {
      timestamp: "2026-01-01T00:00:00.000Z",
      role: "tool" as const,
      content:
        "Tool apply_patch\nResult:\nERROR:\nApproval denied by mode=never for action: apply_patch",
    },
  ];
  const unstructuredBlockedStatus = resolveSuccessfulTaskRunStatus({
    structuredOutput: createEmptyTaskRunStructuredOutput(),
    finalSummary: "The model stopped after a tool denial without producing a structured final verdict.",
    events: unstructuredBlockedEvents,
  });
  assert.equal(
    unstructuredBlockedStatus,
    "blocked",
    "successful task-run persistence should not collapse approval-denied tool evidence into completed when no structured verdict was returned",
  );

  const unstructuredFailedStatus = resolveSuccessfulTaskRunStatus({
    structuredOutput: createEmptyTaskRunStructuredOutput(),
    finalSummary: "The requested work failed because verification did not pass.",
    events: [],
  });
  assert.equal(
    unstructuredFailedStatus,
    "failed",
    "successful task-run persistence should not collapse an unstructured failed summary into completed",
  );
  const structuredPassedStatus = resolveSuccessfulTaskRunStatus({
    structuredOutput: {
      ...createEmptyTaskRunStructuredOutput(),
      finalVerdict: {
        status: "passed",
        summary: "The requested changes were completed and verification passed.",
        changedFiles: ["src/pricing.js"],
        verification: "Verification mode is off.",
        remainingRisks: [],
        blockingReasons: [],
      },
    },
    finalSummary: [
      "Sequential multi-agent run passed.",
      "Original task: demo",
      "Summary: The demo repair flow did not reach a verified passing result.",
    ].join("\n"),
    events: [],
  });
  assert.equal(
    structuredPassedStatus,
    "completed",
    "a structured passed final verdict should outrank pessimistic natural-language summary text during final status persistence",
  );

  const inferredBlockedSummary = resolveSuccessfulTaskRunFinalSummary({
    structuredOutput: createEmptyTaskRunStructuredOutput(),
    finalStatus: "blocked",
    finalSummary: "Completed the requested patch successfully.",
    events: unstructuredBlockedEvents,
  });
  assert.match(
    inferredBlockedSummary,
    /task is blocked/i,
    "an unstructured blocked run should rewrite the final summary so it matches the evidence-backed blocked outcome",
  );
  const synthesizedBlockedOutput = normalizeSuccessfulTaskRunStructuredOutput({
    structuredOutput: createEmptyTaskRunStructuredOutput(),
    finalStatus: "blocked",
    finalSummary: inferredBlockedSummary,
    events: unstructuredBlockedEvents,
  });
  assert.equal(
    synthesizedBlockedOutput.finalVerdict?.status,
    "blocked",
    "an unstructured blocked run should synthesize a final verdict for session/report consistency",
  );

  const verdict = buildCanonicalRunVerdict({
    summary: "The model claimed success despite a failed implementation.",
    stageArtifact: {
      status: "passed",
      summary: "The model claimed success despite a failed implementation.",
      changedFiles: ["src/pricing.js"],
      verification: "Ran npm.cmd test successfully.",
      remainingRisks: [],
      blockingReasons: [],
    },
    taskPlan: null,
    explorerOutcome: null,
    implementationOutcome: {
      plannedEdits: ["Fix src/pricing.js."],
      actualEdits: ["Patch attempt failed."],
      changedFiles: ["src/pricing.js"],
      status: "failed",
      notes: ["Patch attempt failed."],
      blockedReasons: [],
    },
    verificationOutcome: {
      verdict: "passed",
      commands: ["npm.cmd test"],
      evidence: ["The checkout test passed."],
      verifiedFiles: ["test/checkout.test.js"],
      notes: [],
      blockedReasons: [],
    },
    verificationPlan: null,
  });

  assert.equal(
    verdict.status,
    "failed",
    "canonical run verdict status should follow implementation and verification evidence, not the synthesis artifact status",
  );
  assert(
    verdict.summary.includes("could not be completed") ||
      verdict.summary.includes("did not pass verification"),
    "canonical run verdict summary should stay aligned with the evidence-backed failed outcome",
  );

  const passedVerdict = buildCanonicalRunVerdict({
    summary: "The model provided a pessimistic synthesis despite a passed outcome.",
    stageArtifact: {
      status: "failed",
      summary: "The demo repair flow did not reach a verified passing result.",
      changedFiles: ["src/pricing.js"],
      verification: "Verification was not run.",
      remainingRisks: ["Task did not complete with a verified successful result."],
      blockingReasons: [],
    },
    taskPlan: null,
    explorerOutcome: null,
    implementationOutcome: {
      plannedEdits: ["Fix src/pricing.js."],
      actualEdits: ["Updated src/pricing.js."],
      changedFiles: ["src/pricing.js"],
      status: "completed",
      notes: ["Updated src/pricing.js."],
      blockedReasons: [],
    },
    verificationOutcome: {
      verdict: "passed",
      commands: [],
      evidence: ["Verification mode is off."],
      verifiedFiles: [],
      notes: [],
      blockedReasons: [],
    },
    verificationPlan: {
      mode: "off",
      blocking: false,
      summary: "Verification is disabled for this run.",
      targetFiles: [],
      selectedCommand: null,
      commands: [],
    },
  });
  assert.equal(
    passedVerdict.status,
    "passed",
    "canonical run verdict status should stay passed when implementation and verification evidence are both positive",
  );
  assert.equal(
    passedVerdict.summary,
    "The requested changes were completed and verification passed.",
    "canonical run verdict summary should not preserve pessimistic synthesis text when the evidence-backed outcome is passed",
  );
  const noEditPassedVerdict = buildCanonicalRunVerdict({
    summary: "The demo bug was fixed and all tests passed.",
    stageArtifact: {
      status: "passed",
      summary: "The demo bug was fixed and all tests passed.",
      changedFiles: [],
      verification: "Ran npm.cmd test successfully.",
      remainingRisks: [],
      blockingReasons: [],
    },
    taskPlan: fallbackPlan,
    explorerOutcome: null,
    implementationOutcome: noOpImplementationOutcome,
    verificationOutcome: {
      verdict: "passed",
      commands: ["npm.cmd test"],
      evidence: ["npm.cmd test | # pass 1"],
      verifiedFiles: ["test/checkout.test.js"],
      notes: [],
      blockedReasons: [],
    },
    verificationPlan: {
      mode: "required",
      blocking: true,
      summary: "Run npm.cmd test",
      targetFiles: ["test/checkout.test.js"],
      selectedCommand: {
        command: "npm.cmd test",
        reason: "demo",
        source: "explicit-command",
        targetFiles: ["test/checkout.test.js"],
      },
      commands: [],
    },
  });
  assert.equal(
    noEditPassedVerdict.summary,
    "The workspace already satisfied the requested change, and verification passed without additional edits.",
    "canonical run verdict summary should not claim a repair happened when the run has no changed files",
  );
  const nonCompletedProviderAttemptDetail = buildNonCompletedAttemptDetail({
    status: "blocked",
    finalSummary: "Single-agent run blocked.\nSummary: Required verification command was not executed: npm.cmd test",
  });
  assert.match(
    nonCompletedProviderAttemptDetail,
    /status=blocked/i,
    "real-provider smoke should explain the non-completed task status in the retained failure detail",
  );
  assert.match(
    nonCompletedProviderAttemptDetail,
    /Required verification command was not executed: npm\.cmd test/i,
    "real-provider smoke should preserve the task final summary when a provider attempt returns blocked or failed instead of completed",
  );
  const nonCompletedProviderOutcome = classifyRealProviderSmokeAttemptResult({
    attempt: {
      alias: "gpt-5.4",
      label: "gpt-5.4",
      providerLabel: "openai",
    },
    attemptIndex: 0,
    totalAttempts: 2,
    result: {
      status: "blocked",
      finalSummary: "Single-agent run blocked.\nSummary: Required verification command was not executed: npm.cmd test",
      sessionPath: "E:\\demo\\.auto-code\\sessions\\blocked.json",
    },
    priorFailures: [],
  });
  assert.equal(
    nonCompletedProviderOutcome.kind,
    "failure",
    "real-provider smoke should treat a non-completed task result as a failure instead of printing a passed banner",
  );
  if (nonCompletedProviderOutcome.kind === "failure") {
    assert.equal(
      nonCompletedProviderOutcome.failure.sessionPath,
      "E:\\demo\\.auto-code\\sessions\\blocked.json",
      "real-provider smoke should retain the failed session path for non-completed provider attempts",
    );
  }
  const completedProviderOutcome = classifyRealProviderSmokeAttemptResult({
    attempt: {
      alias: "gpt-5.4",
      label: "gpt-5.4",
      providerLabel: "openai",
    },
    attemptIndex: 1,
    totalAttempts: 2,
    result: {
      status: "completed",
      finalSummary: "Mock summary",
      sessionPath: "E:\\demo\\.auto-code\\sessions\\completed.json",
    },
    priorFailures: [
      {
        attempt: {
          alias: "fallback-a",
          label: "fallback-a",
          providerLabel: "zhipu",
        },
        detail: "fetch failed",
      },
    ],
  });
  assert.equal(
    completedProviderOutcome.kind,
    "success",
    "real-provider smoke should still print a passed banner when a later fallback attempt really completes",
  );
  if (completedProviderOutcome.kind === "success") {
    assert.equal(
      completedProviderOutcome.lines[0],
      "Demo real-provider smoke passed.",
      "real-provider smoke success output should keep the explicit passed banner for genuinely completed attempts",
    );
  }
  const skippedProviderFinalOutcome = classifyRealProviderSmokeFinalOutcome({
    failures: [
      {
        attempt: {
          alias: "broken-profile-a",
          label: "broken-profile-a",
          providerLabel: "openai",
        },
        detail: 'Missing api key configuration for selected model profile "broken-profile-a" (provider "openai"). Expected environment variable: OPENAI_API_KEY.',
      },
      {
        attempt: {
          alias: "broken-profile-b",
          label: "broken-profile-b",
          providerLabel: "ark",
        },
        detail: 'Unable to resolve a consistent OpenAI-compatible configuration for selected provider "ark".',
      },
    ],
    retainedWorkspace: "E:\\demo\\tmp-workspace",
    workspaceLabel: "examples/demo-workspace",
  });
  assert.equal(
    skippedProviderFinalOutcome.kind,
    "skipped",
    "real-provider smoke should end in skipped when every candidate attempt was rejected for configuration-only reasons",
  );
  if (skippedProviderFinalOutcome.kind === "skipped") {
    assert.equal(
      skippedProviderFinalOutcome.lines[0],
      "Demo real-provider smoke skipped.",
      "real-provider smoke should print an explicit skipped banner when no runnable provider configuration exists",
    );
  }
  const failedProviderFinalOutcome = classifyRealProviderSmokeFinalOutcome({
    failures: [
      {
        attempt: {
          alias: "gpt-5.4",
          label: "gpt-5.4",
          providerLabel: "openai",
        },
        detail: 'Model network request failed for provider "openai" model "gpt-5.4" at https://api.openai.com: fetch failed',
        sessionPath: "E:\\demo\\.auto-code\\sessions\\network-failed.json",
      },
    ],
    retainedWorkspace: "E:\\demo\\tmp-workspace",
    workspaceLabel: "examples/demo-workspace",
  });
  assert.equal(
    failedProviderFinalOutcome.kind,
    "failed",
    "real-provider smoke should still report failed when at least one attempt reached a genuine provider/runtime failure",
  );
  if (failedProviderFinalOutcome.kind === "failed") {
    assert.match(
      failedProviderFinalOutcome.lines.join("\n"),
      /Retained temp workspace: E:\\demo\\tmp-workspace/i,
      "real-provider smoke failed output should keep the retained temp workspace note for postmortem diagnosis",
    );
  }
  const networkFailureDiagnosis = classifyRealProviderSmokeFailureDiagnosis([
    {
      attempt: {
        alias: "gpt-5.4",
        label: "gpt-5.4",
        providerLabel: "openai",
      },
      detail: 'Model network request failed for provider "openai" model "gpt-5.4" at https://api.openai.com: fetch failed',
    },
    {
      attempt: {
        alias: "glm-5.1",
        label: "glm-5.1",
        providerLabel: "zhipu",
      },
      detail: 'Model network request failed for provider "zhipu" model "glm-5.1" at https://open.bigmodel.cn: fetch failed',
    },
  ]);
  assert.equal(
    networkFailureDiagnosis,
    "Likely global network or egress failure across all configured providers.",
    "real-provider smoke should diagnose all-provider network failures as a likely global network or egress problem",
  );
  const realProviderAttemptPlan = buildRealProviderSmokeAttempts({
    availableProfiles: [
      {
        alias: "glm-5.1",
        provider: "zhipu",
        apiKeyEnv: "ZHIPU_API_KEY",
        model: "glm-5.1",
      },
      {
        alias: "gpt-5.4",
        provider: "openai",
        apiKeyEnv: "OPENAI_API_KEY",
        model: "gpt-5.4",
      },
    ] satisfies readonly AutoCodeModelProfile[],
    selectedModelName: null,
    explicitOrder: [],
    includeDirectConfig: true,
    directProviderLabel: "openai",
  });
  assert.equal(
    realProviderAttemptPlan.map((attempt) => attempt.label).join(" | "),
    "gpt-5.4 | glm-5.1 | (direct env config)",
    "real-provider smoke should keep direct env config as a final fallback after configured profiles",
  );
  assert.equal(
    resolveRealProviderSmokeRequestedModelName(realProviderAttemptPlan[2]),
    "",
    "the direct env fallback should clear selected model-name resolution so the default client can bypass a broken selected profile alias",
  );

  const failedSessionSnapshot: PersistedSessionSnapshot = {
    savedAt: "2026-01-01T00:00:00.000Z",
    taskRun: {
      task: "demo failed task",
      status: "failed",
      runtimeConfig: {
        provider: "openai-compatible",
        modelName: "gpt-5.4",
        agentMode: "single",
        approvalMode: "on-request",
        verifyMode: "auto",
      },
      history: [
        {
          status: "pending",
          timestamp: "2026-01-01T00:00:00.000Z",
        },
        {
          status: "failed",
          timestamp: "2026-01-01T00:00:01.000Z",
          detail: "Task failed before agent completion: missing workspace file",
        },
      ],
      errorMessage: "Task failed before agent completion: missing workspace file",
      finalSummary: "Task failed before agent completion: missing workspace file",
      plan: null,
      artifacts: [],
      verificationPlan: null,
      finalVerdict: null,
    },
    events: [
      {
        timestamp: "2026-01-01T00:00:00.000Z",
        role: "user",
        content: "demo failed task",
      },
      {
        timestamp: "2026-01-01T00:00:01.000Z",
        role: "system",
        content: "Task failed before agent completion: missing workspace file",
      },
    ],
  };
  const failedSessionReport = renderTaskRunReport(
    failedSessionSnapshot,
    "markdown",
  );
  assert.match(
    failedSessionReport,
    /- Final summary: Task failed before agent completion: missing workspace file/,
    "failed markdown reports should render the persisted final summary when no final verdict exists",
  );
  assert.match(
    failedSessionReport,
    /- Error: Task failed before agent completion: missing workspace file/,
    "failed markdown reports should render the persisted error message so report output matches the saved session failure detail",
  );
  assert.match(
    failedSessionReport,
    /## Runtime Config/,
    "failed markdown reports should render the persisted runtime config section",
  );
  await assertNormalizedReportFixtureMatches({
    fixturePath: failedReportFixturePath,
    actualReport: failedSessionReport,
    label: "agent-failed report fixture",
  });
  const failedSessionTextReport = renderTaskRunReport(
    failedSessionSnapshot,
    "text",
  );
  assert.match(
    failedSessionTextReport,
    /^AutoCode Task Report$/m,
    "failed text reports should render the plain-text heading",
  );
  assert.match(
    failedSessionTextReport,
    /^Final summary: Task failed before agent completion: missing workspace file$/m,
    "failed text reports should render the persisted final summary when no final verdict exists",
  );
  assert.match(
    failedSessionTextReport,
    /^Error: Task failed before agent completion: missing workspace file$/m,
    "failed text reports should render the persisted error message",
  );
  assert.match(
    failedSessionTextReport,
    /^Runtime config:$/m,
    "failed text reports should render the persisted runtime config section",
  );
  await assertNormalizedReportFixtureMatches({
    fixturePath: failedTextReportFixturePath,
    actualReport: failedSessionTextReport,
    label: "agent-failed text report fixture",
  });
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.stack ?? error.message : String(error);
  console.error(message);
  if (error instanceof SmokeCliCommandError && error.output) {
    console.error(`Captured CLI output:\n${error.output}`);
  }
  process.exitCode = 1;
});
