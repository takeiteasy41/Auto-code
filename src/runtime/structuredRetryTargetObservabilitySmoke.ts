import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { CodingAgent } from "../core/agent.js";
import type { ModelClient, ModelMessage } from "../adapters/model/base.js";
import { createFileToolChangeLedgerEntry } from "./changeLedger.js";
import { completeSuccessfulTaskRun } from "./taskRunCompletion.js";
import { collectStructuredRetryTargetGateCounts } from "./taskRunEvidence.js";
import { createTaskRunStateMachine } from "./taskRunStateMachine.js";
import { loadPersistedSession } from "./sessionStore.js";
import { ToolRegistry } from "./toolRegistry.js";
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
  const workspaceRoot = "E:/tmp/workspace";
  await materializesAllStructuredRetryImplementationContextReads();
  const task = buildTaskWithStructuredRetryTarget({
    schema_version: 2,
    primary_repair_target: {
      retry_mode: "force_minimal_write_evidence",
    },
    secondary_constraints: [],
    all_retry_modes: ["force_minimal_write_evidence"],
    must_do_first: [
      "create_minimal_write_tool_diff",
      "inspect_git_diff_name_only",
    ],
    must_not_do: [
      "read_only_loop",
      "verification_before_edit",
      "final_without_write_tool",
    ],
    only_after_diff_exists: [
      "run_available_narrow_check",
      "emit_final_summary",
    ],
  });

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
        tool: "shell",
        args: {
          command: "python -m pytest -xvs tests/test_widget.py::test_x",
        },
      }),
      '{"type":"final","summary":"Done before any diff exists."}',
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
      '{"type":"final","summary":"Done after git diff inspection."}',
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
    task,
    workspaceRoot,
    approvalMode: "on-request",
    role: "implementer",
    runId: "structured-retry-target-observability-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    maxSteps: 12,
  });

  assert.deepEqual(executedTools, ["read_file", "apply_patch", "shell"]);
  assert.deepEqual(
    collectStructuredRetryTargetGateCounts(result.events),
    {
      read_only_loop_before_diff: 2,
      verification_before_diff: 1,
      verification_before_diff_inspection: 1,
      final_before_diff: 1,
      final_before_diff_inspection: 1,
    },
  );

  const completedResult = await completeSuccessfulResult({
    workspaceRoot,
    task,
    result: {
      ...result,
      finalArtifact: {
        plan: null,
        artifacts: [],
        verificationPlan: null,
        finalVerdict: null,
        stepCounts: null,
        failureTelemetry: null,
        toolObservability: null,
        graph: null,
        graphExecution: null,
      },
    },
  });

  assert.deepEqual(
    completedResult.structuredOutput?.toolObservability?.structuredRetryTargetGateCounts,
    {
      read_only_loop_before_diff: 2,
      verification_before_diff: 1,
      verification_before_diff_inspection: 1,
      final_before_diff: 1,
      final_before_diff_inspection: 1,
    },
  );
  const snapshot = await loadPersistedSession(completedResult.sessionPath);
  assert.deepEqual(
    snapshot?.taskRun?.toolObservability?.structuredRetryTargetGateCounts,
    {
      read_only_loop_before_diff: 2,
      verification_before_diff: 1,
      verification_before_diff_inspection: 1,
      final_before_diff: 1,
      final_before_diff_inspection: 1,
    },
  );
  assert.deepEqual(
    readWrapperStructuredRetryTargetGateObservability(completedResult.sessionPath),
    {
      read_only_loop_before_diff: 2,
      verification_before_diff: 1,
      verification_before_diff_inspection: 1,
      final_before_diff: 1,
      final_before_diff_inspection: 1,
    },
  );
  const wrapperBridge = runWrapperBridgeFromPersistedSession({
    repoRoot: process.cwd(),
    repoPath: workspaceRoot,
    sessionPath: completedResult.sessionPath,
    outputDir: join(workspaceRoot, ".auto-code", ".tmp-wrapper-observability-bridge"),
  });
  const wrapperBridgeOutputDir = join(
    workspaceRoot,
    ".auto-code",
    ".tmp-wrapper-observability-bridge",
  );
  assert.deepEqual(
    wrapperBridge.result.structured_retry_target_gate_observability,
    {
      read_only_loop_before_diff: 2,
      verification_before_diff: 1,
      verification_before_diff_inspection: 1,
      final_before_diff: 1,
      final_before_diff_inspection: 1,
    },
  );
  assert.deepEqual(
    wrapperBridge.result.latest_attempt_structured_retry_target_gate_observability,
    {
      read_only_loop_before_diff: 2,
      verification_before_diff: 1,
      verification_before_diff_inspection: 1,
      final_before_diff: 1,
      final_before_diff_inspection: 1,
    },
  );
  assert.deepEqual(
    wrapperBridge.result.attempt_logs?.[0]?.structured_retry_target_gate_observability,
    {
      read_only_loop_before_diff: 2,
      verification_before_diff: 1,
      verification_before_diff_inspection: 1,
      final_before_diff: 1,
      final_before_diff_inspection: 1,
    },
  );
  assert.deepEqual(
    wrapperBridge.summary.structured_retry_target_gate_observability_totals,
    {
      read_only_loop_before_diff: 2,
      verification_before_diff: 1,
      verification_before_diff_inspection: 1,
      final_before_diff: 1,
      final_before_diff_inspection: 1,
    },
  );
  assert.deepEqual(
    wrapperBridge.summary.latest_attempt_structured_retry_target_gate_observability_totals,
    {
      read_only_loop_before_diff: 2,
      verification_before_diff: 1,
      verification_before_diff_inspection: 1,
      final_before_diff: 1,
      final_before_diff_inspection: 1,
    },
  );
  await rm(wrapperBridgeOutputDir, { recursive: true, force: true });
  await rm(completedResult.sessionPath, { force: true });
  console.log("Structured retry target observability smoke passed.");
}

async function materializesAllStructuredRetryImplementationContextReads(): Promise<void> {
  const executedTools: string[] = [];
  const agent = new CodingAgent(
    new SequencedModelClient([
      JSON.stringify({
        type: "tool",
        tool: "apply_patch",
        args: {
          path: "src/widget.py",
          search: "before",
          replace: "after",
        },
      }),
      '{"type":"final","summary":"Materialized reads available before first tool turn."}',
    ]),
    new ToolRegistry([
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
    ]),
  );

  const result = await agent.run({
    task: buildTaskWithStructuredRetryTarget({
      schema_version: 2,
      primary_repair_target: {
        retry_mode: "official_verification_failure_repair",
        repair_target: {
          path: "src/widget.py",
          function: "Widget.parse",
          implementation_context_reads: [
            {
              path: "src/widget.py",
              symbol: "Widget.parse",
              target: "src/widget.py::Widget.parse",
              body_excerpt: "10: def parse(self, rows):\n11:     return rows\n",
            },
            {
              path: "src/widget.py",
              symbol: "Widget.write",
              target: "src/widget.py::Widget.write",
              body_excerpt: "20: def write(self, rows):\n21:     return rows\n",
            },
          ],
        },
      },
      secondary_constraints: [],
      all_retry_modes: ["official_verification_failure_repair"],
      must_do_first: [
        "reread_exact_python_symbol_body",
        "inspect_round_trip_parse_emit_symmetry",
        "create_minimal_write_tool_diff",
      ],
      must_not_do: [
        "reuse_previous_patch_without_semantic_change",
        "verification_before_edit",
        "final_without_write_tool",
      ],
      only_after_diff_exists: [
        "run_available_narrow_check",
        "emit_final_summary",
      ],
      retry_mode: "official_verification_failure_repair",
      repair_target: {
        path: "src/widget.py",
        function: "Widget.parse",
      },
    }),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "structured-retry-target-materialized-context-reads-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    maxSteps: 4,
  });

  const materializedReads = result.events.filter((event) =>
    event.role === "tool" &&
    event.toolCall?.toolName === "read_file" &&
    event.diagnostics?.some((diagnostic) =>
      diagnostic.kind === "structured_retry_target_context_read_materialized"
    )
  );
  assert.equal(materializedReads.length, 2);
  assert.deepEqual(
    materializedReads.map((event) => event.toolCall?.args.symbol),
    ["Widget.parse", "Widget.write"],
  );
  assert.deepEqual(executedTools, ["apply_patch"]);
}

function buildTaskWithStructuredRetryTarget(
  retryTarget: Record<string, unknown>,
): string {
  return [
    "Fix the bug in the repository.",
    "",
    "Wrapper structured retry target:",
    `WRAPPER_STRUCTURED_RETRY_TARGET_JSON: ${JSON.stringify(retryTarget)}`,
  ].join("\n");
}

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
    taskContextPrompt: "Workspace summary: retry gate observability smoke.",
  });
}

function readWrapperStructuredRetryTargetGateObservability(
  sessionPath: string,
): Record<string, number> {
  const script = [
    "from pathlib import Path",
    "import json",
    "import sys",
    "repo_root = Path(sys.argv[1])",
    "session_path = Path(sys.argv[2])",
    "if str(repo_root) not in sys.path:",
    "    sys.path.insert(0, str(repo_root))",
    "from scripts.swebench_wrapper.run_instance import _collect_structured_retry_target_gate_observability",
    "from scripts.swebench_wrapper.session_utils import load_session_summary",
    "summary = load_session_summary(session_path)",
    "print(json.dumps(_collect_structured_retry_target_gate_observability(summary), ensure_ascii=False))",
  ].join("\n");

  for (const command of PYTHON_COMMAND_CANDIDATES) {
    const result = spawnSync(
      command[0],
      [
        ...command.slice(1),
        "-c",
        script,
        process.cwd(),
        sessionPath,
      ],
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
      return JSON.parse(result.stdout.trim()) as Record<string, number>;
    }
    throw new Error(
      [
        `Python wrapper observability bridge failed with ${command.join(" ")}.`,
        result.stderr.trim(),
        result.stdout.trim(),
      ].filter(Boolean).join("\n"),
    );
  }

  throw new Error("No compatible Python interpreter was available for wrapper observability bridge.");
}

function runWrapperBridgeFromPersistedSession(params: {
  repoRoot: string;
  repoPath: string;
  sessionPath: string;
  outputDir: string;
}): {
  result: {
    structured_retry_target_gate_observability: Record<string, number>;
    latest_attempt_structured_retry_target_gate_observability: Record<string, number>;
    attempt_logs: Array<{
      structured_retry_target_gate_observability: Record<string, number>;
    }>;
  };
  summary: Record<string, unknown>;
} {
  const script = [
    "from pathlib import Path",
    "import json",
    "import subprocess",
    "import sys",
    "from unittest.mock import patch",
    "repo_root = Path(sys.argv[1])",
    "repo_path = Path(sys.argv[2])",
    "session_path = Path(sys.argv[3])",
    "output_dir = Path(sys.argv[4])",
    "output_dir.mkdir(parents=True, exist_ok=True)",
    "if str(repo_root) not in sys.path:",
    "    sys.path.insert(0, str(repo_root))",
    "from scripts.swebench_wrapper.run_instance import WrapperConfig, InstanceSpec, run_single_instance",
    "from scripts.swebench_wrapper.run_batch import build_summary",
    "config = WrapperConfig(",
    "    node_executable='node',",
    "    auto_code_entry='dist/index.js',",
    "    model_name_or_path='auto-code+smoke',",
    "    default_agent_mode='single',",
    "    default_verify_mode='auto',",
    "    default_approval_mode='always',",
    "    default_provider='openai-compatible',",
    "    default_max_steps=12,",
    "    default_max_recovery_steps=None,",
    "    max_attempts=1,",
    "    pre_submit_python_executable='python',",
    "    auto_pre_submit_verification=False,",
    "    auto_pre_submit_include_pass_to_pass=False,",
    "    auto_pre_submit_max_commands=1,",
    "    auto_pre_submit_runner='local',",
    "    pre_submit_wsl_distro='Ubuntu-24.04',",
    "    pre_submit_docker_image_template='unused',",
    "    pre_submit_docker_setup_command='',",
    "    pre_submit_apply_test_patch=False,",
    "    auto_pre_submit_warm_instance_image_on_missing=True,",
    "    pre_submit_dataset_name='SWE-bench/SWE-bench_Lite',",
    "    pre_submit_dataset_split='test',",
    "    pre_submit_image_namespace=None,",
    "    pre_submit_instance_image_tag='latest',",
    "    pre_submit_env_image_tag='latest',",
    "    reject_pre_submit_environment_failures=False,",
    "    reject_removed_python_definitions=True,",
    "    retry_on_no_patch=False,",
    "    retry_on_patch_acceptance_failure=False,",
    "    retry_max_steps_increment=1,",
    "    required_env=[],",
    ")",
    "spec = InstanceSpec(",
    "    instance_id='repo__bridge',",
    "    repo_path=str(repo_path),",
    "    problem_statement='Fix the bug in the repository.',",
    ")",
    "process = subprocess.CompletedProcess(",
    "    args=['auto-code', 'run'],",
    "    returncode=0,",
    "    stdout=f'Session saved to {session_path}\\n',",
    "    stderr='',",
    ")",
    "patch_text = (",
    "    'diff --git a/src/widget.py b/src/widget.py\\n'",
    "    '--- a/src/widget.py\\n'",
    "    '+++ b/src/widget.py\\n'",
    "    '@@\\n'",
    "    '-before\\n'",
    "    '+after\\n'",
    ")",
    "with (",
    "    patch('scripts.swebench_wrapper.run_instance._run_autocode_process', return_value=process),",
    "    patch('scripts.swebench_wrapper.run_instance.export_repo_patch', return_value=patch_text),",
    "):",
    "    result = run_single_instance(config, spec, output_dir)",
    "summary = build_summary([result])",
    "print(json.dumps({",
    "    'result': result,",
    "    'summary': summary,",
    "}, ensure_ascii=False))",
  ].join("\n");

  for (const command of PYTHON_COMMAND_CANDIDATES) {
    const result = spawnSync(
      command[0],
      [
        ...command.slice(1),
        "-c",
        script,
        params.repoRoot,
        params.repoPath,
        params.sessionPath,
        params.outputDir,
      ],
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
      return JSON.parse(result.stdout.trim()) as {
        result: {
          structured_retry_target_gate_observability: Record<string, number>;
          latest_attempt_structured_retry_target_gate_observability: Record<string, number>;
          attempt_logs: Array<{
            structured_retry_target_gate_observability: Record<string, number>;
          }>;
        };
        summary: Record<string, unknown>;
      };
    }
    throw new Error(
      [
        `Python wrapper bridge failed with ${command.join(" ")}.`,
        result.stderr.trim(),
        result.stdout.trim(),
      ].filter(Boolean).join("\n"),
    );
  }

  throw new Error("No compatible Python interpreter was available for wrapper bridge run.");
}

const PYTHON_COMMAND_CANDIDATES = [
  ["python"],
  ["py", "-3"],
] as const;

void main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
