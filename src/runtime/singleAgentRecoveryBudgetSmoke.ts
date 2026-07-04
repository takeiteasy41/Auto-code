import assert from "node:assert/strict";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CodingAgent } from "../core/agent.js";
import type { ModelClient, ModelMessage } from "../adapters/model/base.js";
import { ToolRegistry } from "./toolRegistry.js";
import type { ToolDefinition } from "../tools/base.js";
import {
  completeSuccessfulTaskRun,
} from "./taskRunCompletion.js";
import { createTaskRunStateMachine } from "./taskRunStateMachine.js";
import { applyPatchTool } from "../tools/applyPatch.js";
import { replaceRangeTool } from "../tools/replaceRange.js";

class SequencedModelClient implements ModelClient {
  private index = 0;

  constructor(private readonly responses: readonly string[]) {}

  async complete(_messages: ModelMessage[]): Promise<string> {
    const response =
      this.responses[this.index] ??
      this.responses[this.responses.length - 1] ??
      '{"type":"final","summary":"missing response"}';
    this.index += 1;
    return response;
  }
}

class PromptInspectingModelClient implements ModelClient {
  private index = 0;

  constructor(private readonly responses: readonly string[]) {}

  async complete(messages: ModelMessage[]): Promise<string> {
    if (this.index === 1) {
      const userPrompt = messages.find((message) => message.role === "user")?.content ?? "";
      assert.match(
        userPrompt,
        /SUGGESTED_REPLACE_RANGE_CANDIDATE:/,
        "the second prompt should preserve the replace_range recovery candidate after apply_patch misses",
      );
      assert.match(
        userPrompt,
        /replace_range/i,
        "the second prompt should still mention replace_range recovery guidance",
      );
    }

    const response =
      this.responses[this.index] ??
      this.responses[this.responses.length - 1] ??
      '{"type":"final","summary":"missing response"}';
    this.index += 1;
    return response;
  }
}

async function main(): Promise<void> {
  const workspaceRoot = join(
    process.cwd(),
    ".auto-code",
    ".tmp-single-agent-recovery-budget-smoke",
  );
  await rm(workspaceRoot, { recursive: true, force: true });
  await mkdir(workspaceRoot, { recursive: true });

  const protocolRecoveryAgent = new CodingAgent(
    new SequencedModelClient([
      '{"type":"tool","tool":"not_a_tool","args":{"path":"README.md"}}',
      '{"type":"tool","tool":"read_file","args":{"path":"README.md"}}',
      '{"type":"final","summary":"Recovered after protocol noise."}',
    ]),
    new ToolRegistry([
      createStubTool("read_file", {
        ok: true,
        content: "README contents",
      }),
    ]),
  );
  const protocolRecoveryResult = await protocolRecoveryAgent.run({
    task: "Inspect README and summarize it.",
    workspaceRoot,
    approvalMode: "always",
    role: "implementer",
    runId: "protocol-recovery-budget-smoke",
    repositoryContext: "Workspace summary: smoke repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    maxSteps: 1,
  });
  assert.equal(protocolRecoveryResult.finalSummary, "Recovered after protocol noise.");
  assert.equal(protocolRecoveryResult.stepTelemetry?.productiveStepCount, 1);
  assert.equal(protocolRecoveryResult.stepTelemetry?.recoveryStepCount, 1);
  assert.equal(protocolRecoveryResult.stepTelemetry?.protocolErrorCount, 1);

  const completedResult = await persistSuccessfulResult({
    workspaceRoot,
    result: protocolRecoveryResult,
  });
  assert.equal(
    completedResult.structuredOutput?.stepCounts?.productive_step_count,
    1,
    "structured output should persist productive step counts",
  );
  assert.equal(
    completedResult.structuredOutput?.stepCounts?.recovery_step_count,
    1,
    "structured output should persist recovery step counts",
  );

  const configurableRecoveryBudgetAgent = new CodingAgent(
    new SequencedModelClient([
      '{"type":"tool","tool":"not_a_tool","args":{"path":"README.md"}}',
      '{"type":"tool","tool":"not_a_tool","args":{"path":"README.md"}}',
      '{"type":"tool","tool":"not_a_tool","args":{"path":"README.md"}}',
      '{"type":"final","summary":"Recovered with explicit recovery budget."}',
    ]),
    new ToolRegistry([]),
  );
  const configurableRecoveryBudgetResult =
    await configurableRecoveryBudgetAgent.run({
      task: "Inspect README and summarize it.",
      workspaceRoot,
      approvalMode: "always",
      role: "implementer",
      runId: "configurable-recovery-budget-smoke",
      repositoryContext: "Workspace summary: smoke repo.",
      repositoryContextReader: createUnusedRepositoryContextReader(),
      maxSteps: 1,
      maxRecoverySteps: 3,
    });
  assert.equal(
    configurableRecoveryBudgetResult.finalSummary,
    "Recovered with explicit recovery budget.",
  );
  assert.equal(
    configurableRecoveryBudgetResult.stepTelemetry?.maxRecoverySteps,
    3,
    "explicit maxRecoverySteps should override the default derived budget",
  );
  assert.equal(
    configurableRecoveryBudgetResult.stepTelemetry?.recoveryStepCount,
    3,
    "explicit recovery budget should allow more recovery-only turns than maxSteps=1 derives by default",
  );
  assert.equal(
    configurableRecoveryBudgetResult.stepTelemetry?.protocolErrorCount,
    3,
  );

  const toolBackendRecoveryAgent = new CodingAgent(
    new SequencedModelClient([
      '{"type":"tool","tool":"grep","args":{"pattern":"needle"}}',
      '{"type":"tool","tool":"read_file","args":{"path":"README.md"}}',
      '{"type":"final","summary":"Recovered after backend tool failure."}',
    ]),
    new ToolRegistry([
      createStubTool("grep", {
        ok: false,
        content: "spawn EPERM",
      }),
      createStubTool("read_file", {
        ok: true,
        content: "README contents",
      }),
    ]),
  );
  const toolBackendRecoveryResult = await toolBackendRecoveryAgent.run({
    task: "Inspect README and summarize it.",
    workspaceRoot,
    approvalMode: "always",
    role: "implementer",
    runId: "tool-backend-recovery-budget-smoke",
    repositoryContext: "Workspace summary: smoke repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    maxSteps: 1,
  });
  assert.equal(
    toolBackendRecoveryResult.finalSummary,
    "Recovered after backend tool failure.",
  );
  assert.equal(toolBackendRecoveryResult.stepTelemetry?.productiveStepCount, 1);
  assert.equal(toolBackendRecoveryResult.stepTelemetry?.recoveryStepCount, 1);
  assert.equal(toolBackendRecoveryResult.stepTelemetry?.toolBackendErrorCount, 1);

  const approvalRecoveryAgent = new CodingAgent(
    new SequencedModelClient([
      '{"type":"tool","tool":"shell","args":{"command":"npm test"}}',
      '{"type":"final","summary":"Recovered after approval denial."}',
    ]),
    new ToolRegistry([
      createThrowingTool(
        "shell",
        new Error("Approval denied by mode=never for action: shell"),
      ),
    ]),
  );
  const approvalRecoveryResult = await approvalRecoveryAgent.run({
    task: "Inspect README and summarize it.",
    workspaceRoot,
    approvalMode: "never",
    role: "implementer",
    runId: "approval-recovery-budget-smoke",
    repositoryContext: "Workspace summary: smoke repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    maxSteps: 1,
  });
  assert.equal(approvalRecoveryResult.finalSummary, "Recovered after approval denial.");
  assert.equal(approvalRecoveryResult.stepTelemetry?.productiveStepCount, 0);
  assert.equal(approvalRecoveryResult.stepTelemetry?.recoveryStepCount, 1);
  assert.equal(approvalRecoveryResult.stepTelemetry?.approvalDeniedCount, 1);

  const widgetPath = join(workspaceRoot, "src", "widget.ts");
  await mkdir(join(workspaceRoot, "src"), { recursive: true });
  await writeFile(
    widgetPath,
    [
      "export function bump(value: number) {",
      "  return value + 1;",
      "}",
      "",
    ].join("\r\n"),
    "utf8",
  );

  const applyPatchRecoveryAgent = new CodingAgent(
    new PromptInspectingModelClient([
      '{"type":"tool","tool":"apply_patch","args":{"path":"src/widget.ts","search":"  return value+1;","replace":"  return value + 2;"}}',
      '{"type":"tool","tool":"replace_range","args":{"path":"src/widget.ts","startLine":2,"endLine":2,"content":"  return value + 2;"}}',
      '{"type":"final","summary":"Recovered by switching from apply_patch to replace_range."}',
    ]),
    new ToolRegistry([
      applyPatchTool,
      replaceRangeTool,
    ]),
  );
  const applyPatchRecoveryResult = await applyPatchRecoveryAgent.run({
    task: "Update src/widget.ts so bump returns value + 2.",
    workspaceRoot,
    approvalMode: "always",
    role: "implementer",
    runId: "apply-patch-recovery-budget-smoke",
    repositoryContext: "Workspace summary: smoke repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    maxSteps: 1,
  });
  assert.equal(
    applyPatchRecoveryResult.finalSummary,
    "Recovered by switching from apply_patch to replace_range.",
  );
  assert.equal(
    applyPatchRecoveryResult.stepTelemetry?.productiveStepCount,
    1,
    "replace_range should consume the single productive step after an apply_patch miss recovery",
  );
  assert.equal(
    applyPatchRecoveryResult.stepTelemetry?.recoveryStepCount,
    1,
    "apply_patch miss should be isolated as a recovery step",
  );
  const widgetContent = await readFile(widgetPath, "utf8");
  assert.match(widgetContent, /return value \+ 2;/);

  const invalidReplaceRangeAgent = new CodingAgent(
    new SequencedModelClient([
      '{"type":"tool","tool":"replace_range","args":{"path":"src/widget.ts","startLine":0,"endLine":0,"content":"bad"}}',
      '{"type":"tool","tool":"replace_range","args":{"path":"src/widget.ts","startLine":2,"endLine":2,"content":"  return value + 3;"}}',
      '{"type":"final","summary":"Recovered after invalid replace_range arguments."}',
    ]),
    new ToolRegistry([
      replaceRangeTool,
    ]),
  );
  const invalidReplaceRangeResult = await invalidReplaceRangeAgent.run({
    task: "Update src/widget.ts so bump returns value + 3.",
    workspaceRoot,
    approvalMode: "always",
    role: "implementer",
    runId: "invalid-replace-range-recovery-budget-smoke",
    repositoryContext: "Workspace summary: smoke repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    maxSteps: 1,
  });
  assert.equal(
    invalidReplaceRangeResult.finalSummary,
    "Recovered after invalid replace_range arguments.",
  );
  assert.equal(
    invalidReplaceRangeResult.stepTelemetry?.productiveStepCount,
    1,
    "the corrected replace_range should consume the single productive step",
  );
  assert.equal(
    invalidReplaceRangeResult.stepTelemetry?.recoveryStepCount,
    1,
    "invalid replace_range arguments should be isolated as a recovery step",
  );
  assert.equal(
    invalidReplaceRangeResult.stepTelemetry?.toolBackendErrorCount,
    0,
    "invalid replace_range arguments should not be misclassified as backend tool errors",
  );

  await rm(workspaceRoot, { recursive: true, force: true });
  console.log("Single-agent recovery budget smoke passed.");
}

async function persistSuccessfulResult(params: {
  workspaceRoot: string;
  result: Awaited<ReturnType<CodingAgent["run"]>>;
}) {
  const stateMachine = createTaskRunStateMachine();
  stateMachine.transitionTo("building_context");
  stateMachine.transitionTo("running_agent");
  stateMachine.transitionTo("persisting_session");

  return completeSuccessfulTaskRun({
    request: {
      task: "Inspect README and summarize it.",
      workspaceRoot: params.workspaceRoot,
      approvalMode: "always",
      verifyMode: "off",
      agentMode: "single",
    },
    stateMachine,
    result: params.result,
    taskContextSummary: null,
    taskContextPrompt: "Workspace summary: smoke repo.",
  });
}

function createStubTool(
  name: ToolDefinition["name"],
  result: { ok: boolean; content: string },
): ToolDefinition {
  return {
    name,
    description: `${name} stub`,
    argsDescription: "{}",
    async run() {
      return result;
    },
  };
}

function createThrowingTool(
  name: ToolDefinition["name"],
  error: Error,
): ToolDefinition {
  return {
    name,
    description: `${name} stub`,
    argsDescription: "{}",
    async run() {
      throw error;
    },
  };
}

function createUnusedRepositoryContextReader() {
  const fail = async (): Promise<never> => {
    throw new Error("repository context should not be used in this smoke");
  };

  return {
    getSummary: fail,
    retrieve: fail,
    getDependencyPath: fail,
    getDependencyNeighborhood: fail,
    getProjectSignals: fail,
    getExternalDependencyReferences: fail,
    getImpactReport: fail,
    getSymbolDefinitions: fail,
    getSymbolGraph: fail,
    getSymbolReferences: fail,
  };
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
