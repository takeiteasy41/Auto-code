import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelClient, ModelMessage } from "../adapters/model/base.js";
import { CodingAgent } from "../core/agent.js";
import { buildGraphRuntimePlan } from "./graphRuntime.js";
import { executeGraphRuntimeRun } from "./graphRuntimeScheduler.js";
import { createDefaultTaskPlan } from "./taskRunOutput.js";
import { getDefaultToolSet } from "./defaultToolSet.js";
import { ToolRegistry } from "./toolRegistry.js";
import { buildVerificationPlan } from "./verificationPlan.js";

type SmokeStage =
  | "planning"
  | "discovery:file-scope"
  | "discovery:dependency-scope"
  | "discovery:symbol-scope"
  | "implementation"
  | "verification"
  | "synthesis";

type SmokeState = {
  calls: Array<{
    runId: string;
    stage: SmokeStage;
    at: number;
  }>;
  failImplementationOnce: boolean;
  failedImplementation: boolean;
  failImplementationAfterBlindWriteOnce: boolean;
  failedImplementationAfterBlindWrite: boolean;
  failPlanningOnce: boolean;
  failedPlanning: boolean;
  failDiscoveryWithNetwork: boolean;
  holdImplementationRunId: string | null;
  releaseImplementation: (() => void) | null;
  implementationStart: Record<string, number | null>;
  implementationEnd: Record<string, number | null>;
  verificationStart: Record<string, number | null>;
  verificationEnd: Record<string, number | null>;
  implementationToolName: "apply_patch" | "replace_range";
};

type SmokeGraphArtifact = {
  fanoutLimit: number;
  nodes: Array<{
    kind: string;
  }>;
};

async function main(): Promise<void> {
  assertGraphFocusedDiscoveryCollapse();
  assertGraphDiscoveryFanOutBound();
  await assertGraphFocusedDiscoveryVerifyRequiredBudgetFloor();
  await assertGraphFocusedImplementationClosureBudget();
  await assertGraphPythonHelpVerificationTargetInference();
  await assertGraphProviderBlockedClassification();
  await assertGraphReplaceRangeEvidenceRecognition();
  await assertGraphPlanningRetryBehavior();
  await assertGraphNodeRetryBehavior();
  await assertGraphBlindOverwriteRetryGuard();
  await assertGraphBareDiscoveryArtifactAvoidsProviderTimeout();
  await assertGraphAdjacentJsonImplementationRecoveryGuard();
  await assertGraphGlmStyleMalformedToolMarkupGuard();
  await assertGraphExecutionLaneSerialization();
  await assertGraphVerifyRequiredBudgetFloor();
  console.log("Graph Runtime P2 smoke passed.");
}

function assertGraphFocusedDiscoveryCollapse(): void {
  const graphPlan = buildGraphRuntimePlan({
    task:
      "Add shared --help support to statistics.py and md_to_txt_converter.py.",
  });

  assert.deepEqual(
    graphPlan.nodes
      .filter((node) => node.kind.startsWith("discovery:"))
      .map((node) => node.kind),
    ["discovery:file-scope"],
  );
}

function assertGraphDiscoveryFanOutBound(): void {
  const sourcePlan = createDefaultTaskPlan("graph p2 smoke");
  const graphPlan = buildGraphRuntimePlan({
    task: "graph p2 smoke",
    taskPlan: {
      ...sourcePlan,
      explorerTasks: [
        ...sourcePlan.explorerTasks,
        {
          id: "explorer-extra-file",
          kind: "file-scope",
          title: "Extra file scope",
          instructions: "extra",
          targetPaths: ["src/a.ts"],
          status: "pending",
        },
        {
          id: "explorer-extra-dependency",
          kind: "dependency-scope",
          title: "Extra dependency scope",
          instructions: "extra",
          targetPaths: ["src/b.ts"],
          status: "pending",
        },
      ],
    },
  });

  assert.equal(graphPlan.fanoutLimit, 3);
  assert.equal(
    graphPlan.nodes.filter((node) => node.kind.startsWith("discovery:")).length,
    3,
  );
}

async function assertGraphFocusedDiscoveryVerifyRequiredBudgetFloor(): Promise<void> {
  const task =
    "Add shared --help support to statistics.py and md_to_txt_converter.py.";
  await assert.rejects(
    runGraphRuntime({
      runId: "retry-run",
      state: createSmokeState({}),
      task,
      verifyMode: "required",
      maxSteps: 7,
    }),
    /maxSteps >= 8/i,
  );

  const result = await runGraphRuntime({
    runId: "retry-run",
    state: createSmokeState({}),
    task,
    verifyMode: "required",
    maxSteps: 8,
  });
  assert.deepEqual(
    getResultGraph(result).nodes
      .filter((node) => node.kind.startsWith("discovery:"))
      .map((node) => node.kind),
    ["discovery:file-scope"],
  );
}

async function assertGraphFocusedImplementationClosureBudget(): Promise<void> {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "auto-code-graph-focused-implementation-"));
  try {
    await mkdir(join(workspaceRoot, "src"), { recursive: true });
    await writeFile(join(workspaceRoot, "src", "a.ts"), "export const a = 1;\n", "utf8");
    await writeFile(join(workspaceRoot, "src", "b.ts"), "export const b = 1;\n", "utf8");
    await writeFile(
      join(workspaceRoot, "package.json"),
      JSON.stringify({
        name: "graph-focused-implementation-smoke",
        private: true,
        scripts: {
          smoke: "node -e \"process.exit(0)\"",
        },
      }, null, 2),
      "utf8",
    );

    const result = await runGraphRuntime({
      runId: "retry-run",
      state: createSmokeState({}),
      task:
        "Update src/a.ts and src/b.ts so both exports change, then run npm.cmd run smoke.",
      workspaceRoot,
      approvalMode: "always",
      verifyMode: "required",
      agentOverride: new CodingAgent(
        new FocusedImplementationClosureModelClient(),
        new ToolRegistry(getDefaultToolSet()),
      ) as never,
      maxSteps: 12,
    });

    const execution = getResultGraphExecution(result);
    assert.equal(execution.provenance.finalVerdict.status, "passed");
    assert.deepEqual(
      execution.provenance.implementation.changedFiles,
      ["src/a.ts", "src/b.ts"],
    );
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
}

async function assertGraphPythonHelpVerificationTargetInference(): Promise<void> {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "auto-code-graph-python-help-"));
  try {
    await writeFile(join(workspaceRoot, "statistics.py"), "import sys\n", "utf8");
    await writeFile(join(workspaceRoot, "md_to_txt_converter.py"), "import sys\n", "utf8");
    const task =
      "给 statistics.py 和 md_to_txt_converter.py 增加共享的 --help 支持；python script.py --help 应打印简短 usage 并成功退出，而不是把 --help 当目录名";

    const plan = await buildVerificationPlan({
      workspaceRoot,
      task,
      verifyMode: "required",
      focusPath: "statistics.py",
      taskPlan: createDefaultTaskPlan(task),
      repositoryContext: createSmokeContextProvider() as never,
    });

    assert(plan.selectedCommand);
    assert.equal(plan.selectedCommand.source, "explicit-target");
    assert.match(plan.selectedCommand.command, /statistics\.py/);
    assert.match(plan.selectedCommand.command, /md_to_txt_converter\.py/);
    assert.deepEqual(
      plan.targetFiles,
      ["statistics.py", "md_to_txt_converter.py"],
    );
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
}

async function assertGraphProviderBlockedClassification(): Promise<void> {
  const result = await runGraphRuntime({
    runId: "retry-run",
    state: createSmokeState({
      failDiscoveryWithNetwork: true,
    }),
    task: "Add shared --help support to statistics.py and md_to_txt_converter.py.",
    maxSteps: 8,
  });

  const execution = getResultGraphExecution(result);
  assert.equal(execution.provenance.finalVerdict.status, "blocked");
  assert.match(execution.provenance.implementation.summary, /provider-blocked/i);
}

async function assertGraphReplaceRangeEvidenceRecognition(): Promise<void> {
  const result = await runGraphRuntime({
    runId: "retry-run",
    state: createSmokeState({}),
    task: "Add shared --help support to statistics.py and md_to_txt_converter.py.",
    maxSteps: 8,
  });

  const graphExecution = getResultGraphExecution(result);
  assert.deepEqual(graphExecution.provenance.implementation.changedFiles, ["src/a.ts"]);
}

async function assertGraphPlanningRetryBehavior(): Promise<void> {
  const state = createSmokeState({
    failPlanningOnce: true,
  });
  const result = await runGraphRuntime({
    runId: "retry-run",
    state,
  });

  assert.equal(
    state.calls.filter((entry) => entry.stage === "planning").length,
    2,
  );
  assert.match(
    result.events.map((event) => event.content).join("\n"),
    /Graph node retry scheduled: Coordinator \(planning\)/,
  );
}

async function assertGraphNodeRetryBehavior(): Promise<void> {
  const state = createSmokeState({
    failImplementationOnce: true,
  });
  const result = await runGraphRuntime({
    runId: "retry-run",
    state,
  });

  assert.equal(
    state.calls.filter((entry) => entry.stage === "implementation").length,
    2,
  );
  assert.match(
    result.events.map((event) => event.content).join("\n"),
    /Graph node retry scheduled: Implementation/,
  );
  const graph = getResultGraph(result);
  assert.equal(graph.fanoutLimit, 3);
  assert.equal(
    graph.nodes.filter((node) => node.kind.startsWith("discovery:")).length,
    3,
  );
}

async function assertGraphBlindOverwriteRetryGuard(): Promise<void> {
  const state = createSmokeState({
    failImplementationAfterBlindWriteOnce: true,
  });
  const result = await runGraphRuntime({
    runId: "retry-run",
    state,
  });

  assert.equal(
    state.calls.filter((entry) => entry.stage === "implementation").length,
    1,
  );
  const execution = getResultGraphExecution(result);
  assert.equal(execution.provenance.finalVerdict.status, "blocked");
  assert.match(execution.provenance.implementation.summary, /blind overwrite retry/i);
  assert.deepEqual(execution.provenance.implementation.changedFiles, ["src/a.ts"]);
}

async function assertGraphBareDiscoveryArtifactAvoidsProviderTimeout(): Promise<void> {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "auto-code-graph-discovery-artifact-"));
  try {
    await mkdir(join(workspaceRoot, "src"), { recursive: true });
    await writeFile(join(workspaceRoot, "src", "a.ts"), "export const value = 1;\n", "utf8");

    const result = await runGraphRuntime({
      runId: "retry-run",
      state: createSmokeState({}),
      task: "Update src/a.ts so the exported value changes.",
      workspaceRoot,
      approvalMode: "always",
      verifyMode: "off",
      agentOverride: new CodingAgent(
        new BareDiscoveryArtifactThenTimeoutModelClient(),
        new ToolRegistry(getDefaultToolSet()),
      ) as never,
    });

    const transcript = result.events.map((event) => event.content).join("\n");
    assert.doesNotMatch(transcript, /Graph node retry scheduled: Discovery/);
    assert.doesNotMatch(transcript, /Tool protocol/);
    assert.doesNotMatch(transcript, /operation was aborted due to timeout/i);
    const execution = getResultGraphExecution(result);
    assert.equal(execution.provenance.finalVerdict.status, "passed");
    assert.deepEqual(execution.provenance.implementation.changedFiles, ["src/a.ts"]);
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
}

async function assertGraphAdjacentJsonImplementationRecoveryGuard(): Promise<void> {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "auto-code-graph-adjacent-json-"));
  try {
    await mkdir(join(workspaceRoot, "src"), { recursive: true });
    await writeFile(join(workspaceRoot, "src", "a.ts"), "export const value = 1;\n", "utf8");

    const result = await runGraphRuntime({
      runId: "retry-run",
      state: createSmokeState({}),
      task: "Update src/a.ts so the exported value changes.",
      workspaceRoot,
      approvalMode: "always",
      verifyMode: "off",
      agentOverride: new CodingAgent(
        new AdjacentJsonImplementationRecoveryModelClient(),
        new ToolRegistry(getDefaultToolSet()),
      ) as never,
      maxSteps: 12,
    });

    const transcript = result.events.map((event) => event.content).join("\n");
    assert.match(transcript, /multiple adjacent JSON objects instead of the required single JSON object/i);
    assert.equal(
      result.events.filter((event) => event.role === "tool" && /PATCHED/.test(event.content)).length,
      1,
    );
    const execution = getResultGraphExecution(result);
    assert.equal(execution.provenance.finalVerdict.status, "passed");
    assert.deepEqual(execution.provenance.implementation.changedFiles, ["src/a.ts"]);
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
}

async function assertGraphGlmStyleMalformedToolMarkupGuard(): Promise<void> {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "auto-code-graph-glm-smoke-"));
  try {
    await mkdir(join(workspaceRoot, "src"), { recursive: true });
    await writeFile(join(workspaceRoot, "src", "a.ts"), "export const value = 1;\n", "utf8");

    const result = await runGraphRuntime({
      runId: "retry-run",
      state: createSmokeState({}),
      task: "Update src/a.ts so the exported value changes.",
      workspaceRoot,
      approvalMode: "always",
      agentOverride: new CodingAgent(
        new GlmStyleMalformedToolModelClient(),
        new ToolRegistry(getDefaultToolSet()),
      ) as never,
    });

    const transcript = result.events.map((event) => event.content).join("\n");
    assert.match(transcript, /Tool protocol/);
    assert.match(transcript, /tool-call-like markup instead of the required JSON object/i);
    const execution = getResultGraphExecution(result);
    assert.equal(execution.provenance.finalVerdict.status, "blocked");
    assert.match(execution.provenance.implementation.summary, /blind overwrite retry/i);
    assert.deepEqual(execution.provenance.implementation.changedFiles, ["src/a.ts"]);
    assert.equal(
      result.events.filter((event) => event.role === "tool" && /PATCHED/.test(event.content)).length,
      1,
    );
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
}

async function assertGraphExecutionLaneSerialization(): Promise<void> {
  const state = createSmokeState({
    holdImplementationRunId: "run-a",
  });
  let releaseImplementation!: () => void;
  state.releaseImplementation = () => releaseImplementation();
  const releasePromise = new Promise<void>((resolve) => {
    releaseImplementation = resolve;
  });
  state.releaseImplementation = () => releaseImplementation();

  const runA = runGraphRuntime({
    runId: "run-a",
    state,
    releasePromise,
  });

  await delay(50);

  const runB = runGraphRuntime({
    runId: "run-b",
    state,
  });

  await delay(50);
  assert.equal(state.implementationStart["run-b"] ?? null, null);

  releaseImplementation();
  const [resultA, resultB] = await Promise.all([runA, runB]);

  assert(state.implementationStart["run-a"] !== null);
  assert(state.implementationEnd["run-a"] !== null);
  assert(state.implementationStart["run-b"] !== null);
  assert(state.implementationEnd["run-b"] !== null);
  assert(
    (state.implementationStart["run-b"] ?? 0) >=
      (state.implementationEnd["run-a"] ?? 0),
    "run-b implementation should not start before run-a releases the execution lane",
  );
  assert.equal(getResultGraph(resultA).fanoutLimit, 3);
  assert.equal(getResultGraph(resultB).fanoutLimit, 3);
}

async function assertGraphVerifyRequiredBudgetFloor(): Promise<void> {
  const state = createSmokeState({});
  await assert.rejects(
    runGraphRuntime({
      runId: "retry-run",
      state,
      verifyMode: "required",
    }),
    /maxSteps >= 9/i,
  );

  const result = await runGraphRuntime({
    runId: "retry-run",
    state: createSmokeState({}),
    verifyMode: "required",
    maxSteps: 9,
  });
  assert.equal(getResultGraph(result).fanoutLimit, 3);
}

function createSmokeState(
  init: Partial<Pick<SmokeState, "failPlanningOnce" | "failImplementationOnce" | "failImplementationAfterBlindWriteOnce" | "holdImplementationRunId" | "failDiscoveryWithNetwork">>,
): SmokeState {
  return {
    calls: [],
    failPlanningOnce: init.failPlanningOnce ?? false,
    failedPlanning: false,
    failImplementationOnce: init.failImplementationOnce ?? false,
    failedImplementation: false,
    failImplementationAfterBlindWriteOnce: init.failImplementationAfterBlindWriteOnce ?? false,
    failedImplementationAfterBlindWrite: false,
    failDiscoveryWithNetwork: init.failDiscoveryWithNetwork ?? false,
    holdImplementationRunId: init.holdImplementationRunId ?? null,
    releaseImplementation: null,
    implementationStart: {},
    implementationEnd: {},
    verificationStart: {},
    verificationEnd: {},
    implementationToolName: "replace_range",
  };
}

async function runGraphRuntime(params: {
  runId: "run-a" | "run-b" | "retry-run";
  state: SmokeState;
  releasePromise?: Promise<void>;
  task?: string;
  verifyMode?: "auto" | "required" | "off";
  maxSteps?: number;
  workspaceRoot?: string;
  approvalMode?: "always" | "never" | "on-request";
  agentOverride?: unknown;
}) {
  const agent = params.agentOverride ?? new FakeAgent(params.state, params.releasePromise);
  return executeGraphRuntimeRun({
    request: {
      task: params.task ?? "graph p2 smoke",
      workspaceRoot: params.workspaceRoot ?? process.cwd(),
      runId: params.runId,
      approvalMode: params.approvalMode ?? "never",
      verifyMode: params.verifyMode ?? "off",
      agentMode: "graph",
      maxSteps: params.maxSteps ?? 8,
    },
    initialTaskContext: createTaskContextSnapshot() as never,
    contextProvider: createSmokeContextProvider() as never,
    agent: agent as never,
  });
}

function createSmokeContextProvider(): {
  buildTaskContext: () => Promise<ReturnType<typeof createTaskContextSnapshot>>;
  getProjectSignals: () => Promise<{
    primaryProject: { root: string } | null;
  }>;
  getImpactReport: () => Promise<{
    projects: Array<{ root: string }>;
  }>;
} {
  return {
    async buildTaskContext() {
      return createTaskContextSnapshot();
    },
    async getProjectSignals() {
      return {
        primaryProject: { root: "." },
      };
    },
    async getImpactReport() {
      return {
        projects: [{ root: "." }],
      };
    },
  } as never;
}

function createTaskContextSnapshot() {
  return {
    task: "graph p2 smoke",
    summary: {},
    retrieval: {},
    referencedFiles: [],
    priorityPaths: ["src/a.ts"],
    projectInstructions: null,
    runMemory: null,
    projectRulesMemory: null,
    repositoryKnowledgeMemory: null,
    sessionMemory: null,
    userPreferencesMemory: null,
    focusProjects: null,
    focusNeighborhood: null,
    focusDependencyPath: null,
    focusImpact: null,
    prompt: "graph p2 smoke prompt",
    promptSnapshot: {
      summary: {},
      retrieval: {},
      priorityPaths: ["src/a.ts"],
      projectInstructions: null,
      runMemory: null,
      projectRulesMemory: null,
      repositoryKnowledgeMemory: null,
      sessionMemory: null,
      userPreferencesMemory: null,
      focusProjects: null,
      focusNeighborhood: null,
      focusDependencyPath: null,
      focusImpact: null,
    },
    surfaceSummary: {
      compactionMode: "default",
      priorityPaths: ["src/a.ts"],
      referencedFileCount: 0,
      promptSize: {
        originalChars: 0,
        compactedChars: 0,
        originalLines: 0,
        compactedLines: 0,
        truncated: false,
      },
      truncatedSections: [],
      retrievalMatches: { original: 0, compacted: 0, truncated: false },
      topDirectories: { original: 0, compacted: 0, truncated: false },
      topExtensions: { original: 0, compacted: 0, truncated: false },
      externalDependencies: { original: 0, compacted: 0, truncated: false },
      memoryLayers: [],
    },
  };
}

function createSmokeAgentResponse(stage: SmokeStage) {
  switch (stage) {
    case "planning":
      return {
        finalSummary: "planning ok",
        finalArtifact: {
          ...createDefaultTaskPlan("graph p2 smoke"),
          explorerTasks: [
            ...createDefaultTaskPlan("graph p2 smoke").explorerTasks,
            {
              id: "explorer-extra-file",
              kind: "file-scope",
              title: "Extra file scope",
              instructions: "extra",
              targetPaths: ["src/a.ts"],
              status: "pending",
            },
            {
              id: "explorer-extra-dependency",
              kind: "dependency-scope",
              title: "Extra dependency scope",
              instructions: "extra",
              targetPaths: ["src/b.ts"],
              status: "pending",
            },
          ],
        },
      };
    case "discovery:file-scope":
    case "discovery:dependency-scope":
    case "discovery:symbol-scope":
      return {
        finalSummary: `${stage} ok`,
        finalArtifact: {
          highConfidenceFiles: ["src/a.ts"],
          findings: [`${stage} finding`],
          risks: [`${stage} risk`],
          verificationHints: ["test/a.test.ts"],
          tasks: [
            {
              id: `task-${stage}`,
              kind: "file-scope",
              title: stage,
              instructions: stage,
              targetPaths: ["src/a.ts"],
              status: "completed",
              summary: stage,
            },
          ],
        },
      };
    case "implementation":
      return {
        finalSummary: "implementation ok",
        finalArtifact: {
          plannedEdits: ["edit src/a.ts"],
          actualEdits: ["edited src/a.ts"],
          changedFiles: ["src/a.ts"],
          status: "completed",
          notes: ["implementation ok"],
          blockedReasons: [],
        },
      };
    case "verification":
      return {
        finalSummary: "verification ok",
        finalArtifact: {
          verdict: "passed",
          commands: ["npm.cmd test"],
          evidence: ["test passed"],
          verifiedFiles: ["test/a.test.ts"],
          notes: ["verification ok"],
          blockedReasons: [],
        },
      };
    case "synthesis":
      return {
        finalSummary: "synthesis ok",
        finalArtifact: {
          status: "passed",
          summary: "synthesis ok",
          changedFiles: ["src/a.ts"],
          verification: "verification ok",
          remainingRisks: [],
          blockingReasons: [],
        },
      };
  }
}

class FakeAgent {
  constructor(
    private readonly state: SmokeState,
    private readonly releasePromise?: Promise<void>,
  ) {}

  withAllowedTools(): FakeAgent {
    return this;
  }

  async run(request: { task: string; runId: string }): Promise<{
    finalSummary: string;
    finalArtifact: unknown;
    events: Array<{ role: "tool"; content: string; toolResultOk: boolean }>;
  }> {
    const stage = stageFromTask(request.task);
    this.state.calls.push({
      runId: request.runId,
      stage,
      at: Date.now(),
    });

    if (
      this.state.failPlanningOnce &&
      stage === "planning" &&
      !this.state.failedPlanning
    ) {
      this.state.failedPlanning = true;
      throw new Error("transient planning failure");
    }

    if (
      this.state.failDiscoveryWithNetwork &&
      (
        stage === "discovery:file-scope" ||
        stage === "discovery:dependency-scope" ||
        stage === "discovery:symbol-scope"
      )
    ) {
      throw new Error(
        "Model network request failed for provider \"auto-code\" model \"smoke\" at https://example.invalid: The operation was aborted due to timeout",
      );
    }

    if (
      this.state.holdImplementationRunId === request.runId &&
      stage === "implementation"
    ) {
      this.state.implementationStart[request.runId] ??= Date.now();
      await this.releasePromise;
      this.state.implementationEnd[request.runId] ??= Date.now();
      return {
        ...createSmokeAgentResponse(stage),
        events: [],
      };
    }

    if (
      this.state.failImplementationOnce &&
      stage === "implementation" &&
      !this.state.failedImplementation
    ) {
      this.state.failedImplementation = true;
      throw new Error("transient implementation failure");
    }

    if (
      this.state.failImplementationAfterBlindWriteOnce &&
      stage === "implementation" &&
      !this.state.failedImplementationAfterBlindWrite
    ) {
      this.state.failedImplementationAfterBlindWrite = true;
      this.state.implementationStart[request.runId] ??= Date.now();
      this.state.implementationEnd[request.runId] ??= Date.now();
      return {
        finalSummary: "implementation stalled after a blind overwrite write",
        finalArtifact: {
          plannedEdits: ["edit src/a.ts"],
          actualEdits: ["edited src/a.ts"],
          changedFiles: ["src/a.ts"],
          status: "failed",
          notes: ["implementation stalled after writing src/a.ts"],
          blockedReasons: [],
        },
        events: [{
          role: "tool",
          content:
            this.state.implementationToolName === "replace_range"
              ? "Tool replace_range\nRationale: stable line-based patch\nResult:\nPATCHED src/a.ts\nrange=10-12"
              : "Tool write_file\nRationale: fallback full-file write\nResult:\nWROTE src/a.ts\n128 bytes written.",
          toolResultOk: true,
        }],
      };
    }

    if (stage === "implementation") {
      this.state.implementationStart[request.runId] ??= Date.now();
      this.state.implementationEnd[request.runId] ??= Date.now();
      return {
        ...createSmokeAgentResponse(stage),
        events: [{
          role: "tool",
          content:
            this.state.implementationToolName === "replace_range"
              ? "Tool replace_range\nRationale: stable line-based patch\nResult:\nPATCHED src/a.ts\nrange=10-12"
              : "Tool apply_patch\nRationale: exact patch\nResult:\nPATCHED src/a.ts\nreplaceAll=false",
          toolResultOk: true,
        }],
      };
    }

    if (stage === "verification") {
      this.state.verificationStart[request.runId] ??= Date.now();
      this.state.verificationEnd[request.runId] ??= Date.now();
    }

    return {
      ...createSmokeAgentResponse(stage),
      events: [],
    };
  }
}

class GlmStyleMalformedToolModelClient implements ModelClient {
  private readonly stageCallCounts = new Map<string, number>();

  async complete(messages: readonly ModelMessage[]): Promise<string> {
    const userMessage = [...messages]
      .reverse()
      .find((message) => message.role === "user")?.content ?? "";
    const stage = stageFromGraphPrompt(userMessage);
    const callIndex = this.stageCallCounts.get(stage) ?? 0;
    this.stageCallCounts.set(stage, callIndex + 1);

    switch (stage) {
      case "planning":
        return JSON.stringify({
          type: "final",
          summary: "planning ok",
          artifact: createDefaultTaskPlan("Update src/a.ts so the exported value changes."),
        });
      case "discovery:file-scope":
        return JSON.stringify({
          type: "final",
          summary: "discovery ok",
          artifact: {
            highConfidenceFiles: ["src/a.ts"],
            findings: ["src/a.ts is the only target file."],
            risks: ["Use a minimal line-based patch."],
            verificationHints: [],
            tasks: [{
              id: "task-discovery:file-scope",
              kind: "file-scope",
              title: "Inspect src/a.ts",
              instructions: "Inspect src/a.ts",
              targetPaths: ["src/a.ts"],
              status: "completed",
              summary: "src/a.ts confirmed.",
            }],
          },
        });
      case "implementation":
        if (callIndex === 0) {
          return JSON.stringify({
            type: "tool",
            tool: "replace_range",
            rationale: "Apply the minimal line-based edit.",
            args: {
              path: "src/a.ts",
              startLine: 1,
              endLine: 1,
              content: "export const value = 2;",
            },
          });
        }

        return [
          "<tool>",
          "replace_range",
          "src/a.ts",
          "1",
          "1",
          "export const value = 3;",
          "</tool>",
        ].join("\n");
      case "synthesis":
        return JSON.stringify({
          type: "final",
          summary: "synthesis blocked after malformed provider tool markup",
          artifact: {
            status: "blocked",
            summary: "synthesis blocked after malformed provider tool markup",
            changedFiles: ["src/a.ts"],
            verification: "verification blocked because implementation did not complete",
            remainingRisks: ["provider emitted malformed <tool> markup after a write"],
            blockingReasons: ["implementation retry was blocked to avoid a second blind overwrite"],
          },
        });
      default:
        return JSON.stringify({
          type: "final",
          summary: `${stage} ok`,
          artifact: {
            verdict: "blocked",
            commands: [],
            evidence: ["verification blocked because implementation did not complete"],
            verifiedFiles: [],
            notes: ["verification blocked because implementation did not complete"],
            blockedReasons: ["verification blocked because implementation did not complete"],
          },
        });
    }
  }
}

class AdjacentJsonImplementationRecoveryModelClient implements ModelClient {
  private readonly stageCallCounts = new Map<string, number>();

  async complete(messages: readonly ModelMessage[]): Promise<string> {
    const userMessage = [...messages]
      .reverse()
      .find((message) => message.role === "user")?.content ?? "";
    const stage = stageFromGraphPrompt(userMessage);
    const callIndex = this.stageCallCounts.get(stage) ?? 0;
    this.stageCallCounts.set(stage, callIndex + 1);

    switch (stage) {
      case "planning":
        return JSON.stringify({
          summary: "planning ok",
          goal: "Update src/a.ts so the exported value changes.",
          targetFiles: ["src/a.ts"],
          editScope: ["src/a.ts"],
          risks: ["Keep the patch minimal."],
          explorerTasks: [{
            id: "explorer-file-scope",
            kind: "file-scope",
            title: "Inspect src/a.ts",
            instructions: "Inspect src/a.ts",
            targetPaths: ["src/a.ts"],
            status: "pending",
          }],
          verificationTargets: ["src/a.ts"],
          doneCriteria: ["Update src/a.ts with a minimal change."],
        });
      case "discovery:file-scope":
        return JSON.stringify({
          highConfidenceFiles: ["src/a.ts"],
          findings: ["src/a.ts is the only target file."],
          risks: ["Use a minimal line-based patch."],
          verificationHints: ["src/a.ts"],
          tasks: [{
            id: "explorer-file-scope",
            kind: "file-scope",
            title: "Inspect src/a.ts",
            instructions: "Inspect src/a.ts",
            targetPaths: ["src/a.ts"],
            status: "completed",
            summary: "src/a.ts confirmed.",
          }],
        });
      case "implementation":
        if (callIndex === 0) {
          return [
            '{"type":"tool","tool":"replace_range","args":{"path":"src/a.ts","startLine":1,"endLine":1,"content":"export const value = 2;"}}',
            '{"type":"tool","tool":"replace_range","args":{"path":"src/a.ts","startLine":1,"endLine":1,"content":"export const value = 3;"}}',
          ].join("\n");
        }
        if (callIndex === 1) {
          return JSON.stringify({
            type: "tool",
            tool: "replace_range",
            rationale: "Apply the minimal line-based patch after protocol recovery.",
            args: {
              path: "src/a.ts",
              startLine: 1,
              endLine: 1,
              content: "export const value = 2;",
            },
          });
        }

        return JSON.stringify({
          summary: "implementation ok",
          plannedEdits: ["edit src/a.ts"],
          actualEdits: ["edited src/a.ts"],
          changedFiles: ["src/a.ts"],
          status: "completed",
          notes: ["implementation ok"],
          blockedReasons: [],
        });
      case "verification":
        return JSON.stringify({
          summary: "verification ok",
          verdict: "passed",
          commands: [],
          evidence: ["verification skipped in smoke"],
          verifiedFiles: ["src/a.ts"],
          notes: ["verification ok"],
          blockedReasons: [],
        });
      case "synthesis":
        return JSON.stringify({
          summary: "synthesis ok",
          status: "passed",
          changedFiles: ["src/a.ts"],
          verification: "verification ok",
          remainingRisks: [],
          blockingReasons: [],
        });
      default:
        throw new Error(`Unhandled stage in adjacent-json smoke: ${stage}`);
    }
  }
}

class FocusedImplementationClosureModelClient implements ModelClient {
  private readonly stageCallCounts = new Map<string, number>();

  async complete(messages: readonly ModelMessage[]): Promise<string> {
    const userMessage = [...messages]
      .reverse()
      .find((message) => message.role === "user")?.content ?? "";
    const stage = stageFromGraphPrompt(userMessage);
    const callIndex = this.stageCallCounts.get(stage) ?? 0;
    this.stageCallCounts.set(stage, callIndex + 1);
    const task =
      "Update src/a.ts and src/b.ts so both exports change, then run npm.cmd run smoke.";

    switch (stage) {
      case "planning":
        return JSON.stringify({
          type: "final",
          summary: "planning ok",
          artifact: createDefaultTaskPlan(task),
        });
      case "discovery:file-scope":
        return JSON.stringify({
          type: "final",
          summary: "focused discovery ok",
          artifact: {
            highConfidenceFiles: ["src/a.ts", "src/b.ts"],
            findings: [
              "src/a.ts and src/b.ts are the only files that need code edits.",
            ],
            risks: ["Use minimal line-based edits before running the explicit smoke command."],
            verificationHints: ["npm.cmd run smoke"],
            tasks: [{
              id: "explorer-file-scope",
              kind: "file-scope",
              title: "Inspect focused files",
              instructions: "Inspect src/a.ts and src/b.ts",
              targetPaths: ["src/a.ts", "src/b.ts"],
              status: "completed",
              summary: "Focused files confirmed.",
            }],
          },
        });
      case "implementation":
        if (callIndex === 0) {
          return JSON.stringify({
            type: "tool",
            tool: "replace_range",
            rationale: "Update src/a.ts with the minimal edit.",
            args: {
              path: "src/a.ts",
              startLine: 1,
              endLine: 1,
              content: "export const a = 2;",
            },
          });
        }
        if (callIndex === 1) {
          return JSON.stringify({
            type: "tool",
            tool: "replace_range",
            rationale: "Update src/b.ts with the minimal edit.",
            args: {
              path: "src/b.ts",
              startLine: 1,
              endLine: 1,
              content: "export const b = 2;",
            },
          });
        }
        return JSON.stringify({
          type: "final",
          summary: "implementation ok",
          artifact: {
            plannedEdits: ["edit src/a.ts", "edit src/b.ts"],
            actualEdits: ["edited src/a.ts", "edited src/b.ts"],
            changedFiles: ["src/a.ts", "src/b.ts"],
            status: "completed",
            notes: ["focused implementation completed after two edits"],
            blockedReasons: [],
          },
        });
      case "verification":
        if (callIndex === 0) {
          return JSON.stringify({
            type: "tool",
            tool: "shell",
            rationale: "Run the explicit smoke command from the verification plan.",
            args: {
              command: "npm.cmd run smoke",
              timeoutMs: 10000,
            },
          });
        }
        return JSON.stringify({
          type: "final",
          summary: "verification ok",
          artifact: {
            verdict: "passed",
            commands: ["npm.cmd run smoke"],
            evidence: ["smoke command completed successfully"],
            verifiedFiles: ["src/a.ts", "src/b.ts"],
            notes: ["verification ok"],
            blockedReasons: [],
          },
        });
      case "synthesis":
        return JSON.stringify({
          type: "final",
          summary: "synthesis ok",
          artifact: {
            status: "passed",
            summary: "focused implementation closed successfully",
            changedFiles: ["src/a.ts", "src/b.ts"],
            verification: "npm.cmd run smoke passed",
            remainingRisks: [],
            blockingReasons: [],
          },
        });
      default:
        throw new Error(`Unhandled stage in focused implementation smoke: ${stage}`);
    }
  }
}

class BareDiscoveryArtifactThenTimeoutModelClient implements ModelClient {
  private readonly stageCallCounts = new Map<string, number>();

  async complete(messages: readonly ModelMessage[]): Promise<string> {
    const userMessage = [...messages]
      .reverse()
      .find((message) => message.role === "user")?.content ?? "";
    const stage = stageFromGraphPrompt(userMessage);
    const callIndex = this.stageCallCounts.get(stage) ?? 0;
    this.stageCallCounts.set(stage, callIndex + 1);

    switch (stage) {
      case "planning":
        return JSON.stringify({
          summary: "planning ok",
          goal: "Update src/a.ts so the exported value changes.",
          targetFiles: ["src/a.ts"],
          editScope: ["src/a.ts"],
          risks: ["Keep the patch minimal."],
          explorerTasks: [{
            id: "explorer-file-scope",
            kind: "file-scope",
            title: "Inspect src/a.ts",
            instructions: "Inspect src/a.ts",
            targetPaths: ["src/a.ts"],
            status: "pending",
          }],
          verificationTargets: ["src/a.ts"],
          doneCriteria: ["Update src/a.ts with a minimal change."],
        });
      case "discovery:file-scope":
        if (callIndex > 0) {
          throw new Error(
            "Model network request failed for provider \"openai\" model \"gpt-5.4-mini\" at https://example.invalid: The operation was aborted due to timeout",
          );
        }

        return JSON.stringify({
          highConfidenceFiles: ["src/a.ts"],
          findings: ["src/a.ts is the only target file."],
          risks: ["Use a minimal line-based patch."],
          verificationHints: ["src/a.ts"],
          tasks: [{
            id: "explorer-file-scope",
            kind: "file-scope",
            title: "Inspect src/a.ts",
            instructions: "Inspect src/a.ts",
            targetPaths: ["src/a.ts"],
            status: "completed",
            summary: "src/a.ts confirmed.",
          }],
        });
      case "implementation":
        if (callIndex === 0) {
          return JSON.stringify({
            type: "tool",
            tool: "replace_range",
            rationale: "Apply the minimal line-based patch.",
            args: {
              path: "src/a.ts",
              startLine: 1,
              endLine: 1,
              content: "export const value = 2;",
            },
          });
        }

        return JSON.stringify({
          summary: "implementation ok",
          plannedEdits: ["edit src/a.ts"],
          actualEdits: ["edited src/a.ts"],
          changedFiles: ["src/a.ts"],
          status: "completed",
          notes: ["implementation ok"],
          blockedReasons: [],
        });
      case "verification":
        return JSON.stringify({
          summary: "verification ok",
          verdict: "passed",
          commands: [],
          evidence: ["verification skipped in smoke"],
          verifiedFiles: ["src/a.ts"],
          notes: ["verification ok"],
          blockedReasons: [],
        });
      case "synthesis":
        return JSON.stringify({
          summary: "synthesis ok",
          status: "passed",
          changedFiles: ["src/a.ts"],
          verification: "verification ok",
          remainingRisks: [],
          blockingReasons: [],
        });
      default:
        throw new Error(`Unhandled stage in bare discovery smoke: ${stage}`);
    }
  }
}

function stageFromTask(task: string): SmokeStage {
  const match = task.match(/Graph runtime node:\s*([^\n.]+)/i);
  if (!match?.[1]) {
    throw new Error(`Could not determine graph stage from task: ${task}`);
  }

  return match[1].trim() as SmokeStage;
}

function stageFromGraphPrompt(prompt: string): SmokeStage | "planning" | "synthesis" {
  const match = prompt.match(/Graph runtime node:\s*([^\n.]+)/i);
  if (!match?.[1]) {
    throw new Error(`Could not determine graph stage from prompt: ${prompt}`);
  }

  return match[1].trim() as SmokeStage | "planning" | "synthesis";
}

function getResultGraph(result: Awaited<ReturnType<typeof runGraphRuntime>>): SmokeGraphArtifact {
  const graph = (result.finalArtifact as { graph?: SmokeGraphArtifact } | undefined)?.graph;
  assert(graph, "expected graph runtime smoke result to include persisted graph metadata");
  return graph;
}

function getResultGraphExecution(result: Awaited<ReturnType<typeof runGraphRuntime>>) {
  const graphExecution = (result.finalArtifact as {
    graphExecution?: {
      provenance: {
        implementation: { summary: string; changedFiles: readonly string[] };
        finalVerdict: { status: string };
      };
    };
  } | undefined)?.graphExecution;
  assert(
    graphExecution,
    "expected graph runtime smoke result to include persisted graph execution metadata",
  );
  return graphExecution;
}

async function delay(ms: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.stack ?? error.message : String(error);
  console.error(message);
  process.exitCode = 1;
});
