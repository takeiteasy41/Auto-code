import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ModelClient, ModelMessage } from "../adapters/model/base.js";
import { CodingAgent } from "../core/agent.js";
import { completeSuccessfulTaskRun } from "../runtime/taskRunCompletion.js";
import { createTaskRunStateMachine } from "../runtime/taskRunStateMachine.js";
import { ToolRegistry } from "../runtime/toolRegistry.js";
import { collectReadFileModeCounts } from "../runtime/taskRunEvidence.js";
import {
  loadPersistedSession,
} from "../runtime/sessionStore.js";
import { createEmptyTaskRunStructuredOutput } from "../runtime/taskRunOutput.js";
import { readFileTool } from "./readFile.js";

async function main(): Promise<void> {
  const workspaceRoot = join(
    process.cwd(),
    ".auto-code",
    ".tmp-read-file-symbol-smoke",
  );
  await rm(workspaceRoot, { recursive: true, force: true });
  await mkdir(join(workspaceRoot, "pkg"), { recursive: true });
  await writeFile(
    join(workspaceRoot, "pkg", "example.py"),
    [
      "class Widget:",
      "    \"\"\"",
      "    def fake():",
      "        pass",
      "    \"\"\"",
      "",
      "    @classmethod",
      "    def build(cls):",
      "        return cls()",
      "",
      "    def render(self):",
      "        def inner():",
      "            return 'nested'",
      "",
      "        return inner()",
      "",
      "def render():",
      "    return 'top-level'",
      "",
    ].join("\n"),
    "utf8",
  );

  const classMethodResult = await readFileTool.run(
    {
      path: "pkg/example.py",
      symbol: "Widget.build",
    },
    createToolContext(workspaceRoot),
  );
  assert.equal(classMethodResult.ok, true);
  assert.match(classMethodResult.content, /^SYMBOL Widget\.build \| kind=function \| lines=7-9$/m);
  assert.match(classMethodResult.content, /^7:     @classmethod$/m);
  assert.match(classMethodResult.content, /^8:     def build\(cls\):$/m);

  const nestedResult = await readFileTool.run(
    {
      path: "pkg/example.py",
      symbol: "Widget.render.inner",
    },
    createToolContext(workspaceRoot),
  );
  assert.equal(nestedResult.ok, true);
  assert.match(nestedResult.content, /^SYMBOL Widget\.render\.inner \| kind=function \| lines=12-13$/m);
  assert.match(nestedResult.content, /^12:         def inner\(\):$/m);

  const ambiguousResult = await readFileTool.run(
    {
      path: "pkg/example.py",
      symbol: "render",
    },
    createToolContext(workspaceRoot),
  );
  assert.equal(ambiguousResult.ok, false);
  assert.match(ambiguousResult.content, /Ambiguous Python symbol/i);
  assert.match(ambiguousResult.content, /Widget\.render/);
  assert.match(ambiguousResult.content, /render \(function 17-18\)/);

  const invalidMixedArgsResult = await readFileTool.run(
    {
      path: "pkg/example.py",
      symbol: "Widget.render",
      startLine: 1,
    },
    createToolContext(workspaceRoot),
  ).catch((error) => error);
  assert.match(
    String(invalidMixedArgsResult),
    /symbol cannot be combined with startLine\/endLine/i,
  );

  const model = new SequenceModelClient([
    [
      {
        type: "tool",
        tool: "read_file",
        rationale: "Inspect the exact symbol body first.",
        args: {
          path: "pkg/example.py",
          symbol: "Widget.build",
        },
      },
      {
        type: "tool",
        tool: "read_file",
        rationale: "Inspect a narrow line range inside the symbol.",
        args: {
          path: "pkg/example.py",
          startLine: 7,
          endLine: 9,
        },
      },
      {
        type: "tool",
        tool: "read_file",
        rationale: "Inspect the full file once.",
        args: {
          path: "pkg/example.py",
        },
      },
    ].map((payload) => JSON.stringify(payload)).join("\n"),
    JSON.stringify({
      type: "final",
      summary: "Observed symbol, line range, and full-file reads.",
    }),
  ]);
  const agent = new CodingAgent(model, new ToolRegistry([readFileTool]));
  const agentResult = await agent.run({
    task: "Inspect Widget.build and the surrounding file.",
    workspaceRoot,
    runId: "read-file-symbol-observability-smoke",
    role: "single-agent",
    approvalMode: "always",
    repositoryContext: "No repository context needed for this smoke.",
    repositoryContextReader: createRepositoryContextReader(),
    maxSteps: 4,
  });
  const eventCounts = collectReadFileModeCounts(agentResult.events);
  assert.deepEqual(eventCounts, {
    full: 1,
    line_range: 1,
    symbol: 1,
  });

  const completedResult = await completeSuccessfulResult({
    workspaceRoot,
    task: "Inspect Widget.build and the surrounding file.",
    result: {
      ...agentResult,
      finalArtifact: createEmptyTaskRunStructuredOutput(),
    },
  });
  assert.deepEqual(
    completedResult.structuredOutput?.toolObservability?.readFileModeCounts,
    {
      full: 1,
      line_range: 1,
      symbol: 1,
    },
  );

  const snapshot = await loadPersistedSession(completedResult.sessionPath);
  assert.ok(snapshot?.taskRun);
  assert.deepEqual(
    snapshot?.taskRun?.toolObservability?.readFileModeCounts,
    {
      full: 1,
      line_range: 1,
      symbol: 1,
    },
  );
  const readFileToolEvents = (snapshot?.events ?? []).filter((event) =>
    event.role === "tool" && event.toolCall?.toolName === "read_file"
  );
  assert.equal(readFileToolEvents.length, 3);
  assert.equal(readFileToolEvents[0]?.toolCall?.args?.symbol, "Widget.build");
  assert.equal(readFileToolEvents[1]?.toolCall?.args?.startLine, 7);
  assert.equal(readFileToolEvents[2]?.toolCall?.args?.path, "pkg/example.py");

  const invalidSymbolAgent = new CodingAgent(
    new SequenceModelClient([
      JSON.stringify({
        type: "tool",
        tool: "read_file",
        rationale: "Attempt a malformed symbol read.",
        args: {
          path: "pkg/example.py",
          symbol: "",
        },
      }),
      JSON.stringify({
        type: "final",
        summary: "Observed malformed symbol read attempt.",
      }),
    ]),
    new ToolRegistry([readFileTool]),
  );
  const invalidSymbolResult = await invalidSymbolAgent.run({
    task: "Attempt a malformed symbol read and stop.",
    workspaceRoot,
    runId: "read-file-invalid-symbol-observability-smoke",
    role: "single-agent",
    approvalMode: "always",
    repositoryContext: "No repository context needed for this smoke.",
    repositoryContextReader: createRepositoryContextReader(),
    maxSteps: 1,
  });
  assert.deepEqual(collectReadFileModeCounts(invalidSymbolResult.events), {
    full: 0,
    line_range: 0,
    symbol: 1,
  });

  const invalidLineRangeAgent = new CodingAgent(
    new SequenceModelClient([
      JSON.stringify({
        type: "tool",
        tool: "read_file",
        rationale: "Attempt a malformed line-range read.",
        args: {
          path: "pkg/example.py",
          startLine: "7",
        },
      }),
      JSON.stringify({
        type: "final",
        summary: "Observed malformed line-range read attempt.",
      }),
    ]),
    new ToolRegistry([readFileTool]),
  );
  const invalidLineRangeResult = await invalidLineRangeAgent.run({
    task: "Attempt a malformed line-range read and stop.",
    workspaceRoot,
    runId: "read-file-invalid-range-observability-smoke",
    role: "single-agent",
    approvalMode: "always",
    repositoryContext: "No repository context needed for this smoke.",
    repositoryContextReader: createRepositoryContextReader(),
    maxSteps: 1,
  });
  assert.deepEqual(collectReadFileModeCounts(invalidLineRangeResult.events), {
    full: 0,
    line_range: 1,
    symbol: 0,
  });

  await rm(workspaceRoot, { recursive: true, force: true });
  console.log("Read-file symbol smoke passed.");
}

function createToolContext(workspaceRoot: string) {
  const fail = async (): Promise<never> => {
    throw new Error("repository context should not be used in this smoke");
  };

  return {
    workspaceRoot,
    approvalMode: "always" as const,
    role: "single-agent" as const,
    runId: "read-file-symbol-smoke",
    repositoryContext: {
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
    },
  };
}

function createRepositoryContextReader() {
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

class SequenceModelClient implements ModelClient {
  constructor(private readonly responses: string[]) {}

  async complete(_messages: ModelMessage[]): Promise<string> {
    const next = this.responses.shift();
    assert.ok(next, "SequenceModelClient ran out of scripted responses.");
    return next;
  }
}

async function completeSuccessfulResult(params: {
  workspaceRoot: string;
  task: string;
  result: Awaited<ReturnType<CodingAgent["run"]>>;
}) {
  const stateMachine = createTaskRunStateMachine();
  stateMachine.transitionTo("building_context");
  stateMachine.transitionTo("running_agent");
  stateMachine.transitionTo("persisting_session");

  return completeSuccessfulTaskRun({
    request: {
      task: params.task,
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

void main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
