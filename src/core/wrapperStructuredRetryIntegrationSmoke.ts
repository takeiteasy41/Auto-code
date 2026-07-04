import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { CodingAgent } from "./agent.js";
import type { ModelClient, ModelMessage } from "../adapters/model/base.js";
import { createFileToolChangeLedgerEntry } from "../runtime/changeLedger.js";
import { ToolRegistry } from "../runtime/toolRegistry.js";
import type { ToolDefinition } from "../tools/base.js";

class SequencedModelClient implements ModelClient {
  private index = 0;

  constructor(private readonly responses: readonly string[]) {}

  async complete(_messages: ModelMessage[]): Promise<string> {
    const response =
      this.responses[this.index] ??
      this.responses[this.responses.length - 1] ??
      '{"type":"final","summary":"missing stub response"}';
    this.index += 1;
    return response;
  }
}

async function main(): Promise<void> {
  const wrapperTask = buildSecondAttemptTaskFromWrapper();
  assert.match(
    wrapperTask.target.primary_repair_target.retry_mode,
    /^force_minimal_write_evidence$/,
  );
  assert.match(
    wrapperTask.task,
    /WRAPPER_STRUCTURED_RETRY_TARGET_JSON:/,
  );

  const executedTools: string[] = [];
  const agent = new CodingAgent(
    new SequencedModelClient([
      JSON.stringify({
        type: "tool",
        tool: "read_file",
        args: { path: "src/widget.py" },
      }),
      JSON.stringify({
        type: "tool",
        tool: "grep",
        args: { pattern: "widget", path: "src/widget.py" },
      }),
      JSON.stringify({
        type: "tool",
        tool: "list_files",
        args: { path: "src" },
      }),
      JSON.stringify({
        type: "tool",
        tool: "apply_patch",
        args: {
          path: "src/widget.py",
          search: "before",
          replace: "after",
        },
      }),
      JSON.stringify({
        type: "tool",
        tool: "shell",
        args: {
          command: "python -m pytest -xvs tests/test_widget.py::test_x",
        },
      }),
      '{"type":"final","summary":"Done before git diff inspection."}',
      JSON.stringify({
        type: "tool",
        tool: "shell",
        args: {
          command: "git diff --name-only",
        },
      }),
      '{"type":"final","summary":"Patched after wrapper-integrated retry gate."}',
    ]),
    new ToolRegistry([
      createRecordingTool("read_file", executedTools, {
        ok: true,
        content: "before",
      }),
      createRecordingTool("grep", executedTools, {
        ok: true,
        content: "before",
      }),
      createRecordingTool("list_files", executedTools, {
        ok: true,
        content: "src/widget.py",
      }),
      createRecordingTool("apply_patch", executedTools, {
        ok: true,
        content: "PATCHED E:/tmp/workspace/src/widget.py\nreplaceAll=false",
        changeLedgerEntry: createFileToolChangeLedgerEntry({
          kind: "apply_patch",
          path: "src/widget.py",
          beforeContent: "before\n",
          afterContent: "after\n",
          summary: "Patched src/widget.py.",
        }),
      }),
      createRecordingTool("shell", executedTools, {
        ok: true,
        content: [
          "COMMAND:",
          "git diff --name-only",
          "",
          "src/widget.py",
        ].join("\n"),
      }),
    ]),
  );

  const result = await agent.run({
    task: wrapperTask.task,
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "wrapper-structured-retry-integration-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    maxSteps: 12,
  });

  assert.equal(
    result.finalSummary,
    "Patched after wrapper-integrated retry gate.",
  );
  assert.deepEqual(
    executedTools,
    ["read_file", "apply_patch", "shell"],
    "wrapper-injected force_minimal_write_evidence target should drive the agent out of a read-only loop, into an edit, and through verification/final diff-inspection gates before finalizing",
  );
  const diagnostics = result.events.flatMap((event) => event.diagnostics ?? []);
  const blockedReadOnlyLoopDiagnostics = diagnostics.filter(
    (diagnostic) =>
      diagnostic.kind === "structured_retry_target_gate" &&
      diagnostic.action === "read_only_loop_before_diff",
  );
  assert.equal(
    blockedReadOnlyLoopDiagnostics.length,
    2,
    "grep and list_files should both be blocked once the wrapper target forbids a read-only loop before diff",
  );
  const blockedFinal = diagnostics.find(
    (diagnostic) =>
      diagnostic.kind === "structured_retry_target_gate" &&
      diagnostic.action === "final_before_diff_inspection",
  );
  assert(blockedFinal, "expected final-before-diff-inspection diagnostic in wrapper-integrated flow");
  const blockedVerification = diagnostics.find(
    (diagnostic) =>
      diagnostic.kind === "structured_retry_target_gate" &&
      diagnostic.action === "verification_before_diff_inspection",
  );
  assert(blockedVerification, "expected verification-before-diff-inspection diagnostic in wrapper-integrated flow");
  console.log("Wrapper structured retry integration smoke passed.");
}

function buildSecondAttemptTaskFromWrapper(): {
  task: string;
  target: {
    primary_repair_target: {
      retry_mode: string;
    };
  };
} {
  const script = [
    "from pathlib import Path",
    "import json",
    "import subprocess",
    "from scripts.swebench_wrapper.run_instance import (",
    "    AttemptOutcome,",
    "    _append_retry_feedback,",
    "    _build_retry_feedback,",
    "    _build_structured_retry_target,",
    ")",
    "from scripts.swebench_wrapper.session_utils import SessionSummary",
    "outcome = AttemptOutcome(",
    "    attempt=1,",
    "    max_steps=12,",
    "    process=subprocess.CompletedProcess(args=['auto-code', 'run'], returncode=1, stdout='', stderr=''),",
    "    source_session_path=None,",
    "    session_summary=SessionSummary(",
    "        session_path=None,",
    "        task_status='blocked',",
    "        final_verdict_status='blocked',",
    "        final_summary='Task appears to require a workspace change, but no write-tool evidence was produced.',",
    "        changed_files=[],",
    "        raw_task_run=None,",
    "    ),",
    "    task_path=Path('attempt1-task.txt'),",
    "    patch_text='',",
    "    patch_error=None,",
    "    patch_changed_files=[],",
    "    patch_acceptance_errors=[],",
    "    patch_acceptance_diagnostics=[],",
    "    pre_submit_verification_results=[],",
    "    agent_diagnostics=[{",
    "        'kind': 'shell_write_intent_without_effect',",
    "        'command_excerpt': \"python -c \\\"Path('src/widget.py').write_text(text)\\\"\",",
    "        'message': 'Shell command looked like it intended to modify workspace files.',",
    "    }],",
    "    diagnostic_flags=[],",
    "    stdout_path=Path('attempt1-stdout.txt'),",
    "    stderr_path=Path('attempt1-stderr.txt'),",
    "    agent_trace_path=Path('attempt1-agent-trace.jsonl'),",
    ")",
    "target = _build_structured_retry_target(outcome)",
    "task = _append_retry_feedback(",
    "    'Fix the bug in the repository.',",
    "    _build_retry_feedback(outcome),",
    "    structured_retry_target=target,",
    ")",
    "print(json.dumps({'task': task, 'target': target}, ensure_ascii=False))",
  ].join("\n");

  const output = runPythonSnippet(script);
  return JSON.parse(output) as {
    task: string;
    target: {
      primary_repair_target: {
        retry_mode: string;
      };
    };
  };
}

function runPythonSnippet(script: string): string {
  for (const command of PYTHON_COMMAND_CANDIDATES) {
    const result = spawnSync(
      command[0],
      [...command.slice(1), "-c", script],
      {
        encoding: "utf8",
        timeout: 15000,
        windowsHide: true,
      },
    );
    if (result.error) {
      continue;
    }
    if (result.status === 0) {
      return result.stdout.trim();
    }
    throw new Error(
      [
        `Python wrapper snippet failed with ${command.join(" ")}.`,
        result.stderr.trim(),
        result.stdout.trim(),
      ].filter(Boolean).join("\n"),
    );
  }

  throw new Error("No compatible Python interpreter was available for wrapper integration smoke.");
}

const PYTHON_COMMAND_CANDIDATES = [
  ["python"],
  ["py", "-3"],
] as const;

function createRecordingTool(
  name: ToolDefinition["name"],
  executedTools: string[],
  result: {
    ok: boolean;
    content: string;
    changeLedgerEntry?: ReturnType<typeof createFileToolChangeLedgerEntry>;
  },
): ToolDefinition {
  return {
    name,
    description: `${name} stub`,
    argsDescription: "{}",
    async run() {
      executedTools.push(name);
      return result;
    },
  };
}

function createUnusedRepositoryContextReader() {
  const fail = async (): Promise<never> => {
    throw new Error("not used in this smoke");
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
