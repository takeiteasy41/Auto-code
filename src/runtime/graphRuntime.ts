import { createDefaultTaskPlan, type TaskNode, type TaskPlan } from "./taskRunOutput.js";
import type { GraphRuntimeExecutionArtifact } from "./taskRunOutput.js";
import type {
  GraphRuntimeEdge,
  GraphRuntimeLane,
  GraphRuntimeNode,
  GraphRuntimeNodeKind,
  GraphRuntimeNodeStatus,
  GraphRuntimePlan,
} from "./graphRuntimeTypes.js";

const GRAPH_RUNTIME_VERSION = "graph-v1" as const;
const GRAPH_DISCOVERY_FANOUT_LIMIT = 3;
const GRAPH_FOCUSED_DISCOVERY_TARGET_LIMIT = 3;
const DISCOVERY_NODE_KIND_ORDER: readonly Extract<
  TaskNode["kind"],
  "file-scope" | "dependency-scope" | "symbol-scope"
>[] = [
  "file-scope",
  "dependency-scope",
  "symbol-scope",
];

export type BuildGraphRuntimePlanRequest = {
  task: string;
  taskPlan?: TaskPlan | null;
};

export function buildGraphRuntimePlan(
  request: BuildGraphRuntimePlanRequest,
): GraphRuntimePlan {
  const fallbackPlan = createDefaultTaskPlan(request.task);
  const sourcePlan = request.taskPlan ?? fallbackPlan;
  const discoverySeeds = selectDiscoverySeeds(
    sourcePlan.explorerTasks,
    fallbackPlan.explorerTasks,
    sourcePlan.targetFiles,
  );
  const discoveryNodes = discoverySeeds.map((seed) =>
    createGraphDiscoveryNode(seed),
  );
  const planningNode = createGraphNode({
    id: "planning",
    kind: "planning",
    title: "Planning",
    status: "pending",
    laneId: null,
    sourceTaskNodeId: null,
    sourceTaskKind: null,
    targetPaths: sourcePlan.targetFiles,
    summary: "Seed graph execution from the task contract before any discovery work begins.",
  });
  const implementationNode = createGraphNode({
    id: "implementation",
    kind: "implementation",
    title: "Implementation",
    status: "pending",
    laneId: "execution",
    sourceTaskNodeId: null,
    sourceTaskKind: null,
    targetPaths: sourcePlan.targetFiles,
    summary: "Apply the minimum required workspace edits after discovery evidence is merged.",
  });
  const verificationNode = createGraphNode({
    id: "verification",
    kind: "verification",
    title: "Verification",
    status: "pending",
    laneId: "execution",
    sourceTaskNodeId: null,
    sourceTaskKind: null,
    targetPaths: sourcePlan.verificationTargets,
    summary: "Run the selected verification command under the existing permission system.",
  });
  const synthesisNode = createGraphNode({
    id: "synthesis",
    kind: "synthesis",
    title: "Synthesis",
    status: "pending",
    laneId: null,
    sourceTaskNodeId: null,
    sourceTaskKind: null,
    targetPaths: [],
    summary: "Synthesize the final verdict from the graph execution evidence.",
  });
  const nodes = [
    planningNode,
    ...discoveryNodes,
    implementationNode,
    verificationNode,
    synthesisNode,
  ];
  const discoveryNodeIds = discoveryNodes.map((node) => node.id);

  return {
    version: GRAPH_RUNTIME_VERSION,
    task: request.task.trim() || sourcePlan.goal,
    summary: buildGraphRuntimeSummary(discoveryNodes.length),
    fanoutLimit: GRAPH_DISCOVERY_FANOUT_LIMIT,
    sourceTaskPlan: {
      goal: sourcePlan.goal,
      targetFiles: sourcePlan.targetFiles,
      verificationTargets: sourcePlan.verificationTargets,
      discoveryKinds: discoverySeeds.map((seed) => seed.kind),
    },
    nodes,
    edges: buildGraphEdges(discoveryNodeIds),
    lanes: buildGraphLanes(discoveryNodeIds),
  };
}

export function formatGraphRuntimePlanLines(
  plan: GraphRuntimePlan,
): readonly string[] {
  return [
    `Version: ${plan.version}`,
    `Task: ${plan.task}`,
    `Summary: ${plan.summary}`,
    `Discovery fan-out limit: ${plan.fanoutLimit}`,
    `Source goal: ${plan.sourceTaskPlan.goal}`,
    `Target files: ${plan.sourceTaskPlan.targetFiles.join(", ") || "(none)"}`,
    `Verification targets: ${plan.sourceTaskPlan.verificationTargets.join(", ") || "(none)"}`,
    `Discovery kinds: ${plan.sourceTaskPlan.discoveryKinds.join(", ") || "(none)"}`,
    `Nodes: ${plan.nodes.map(formatGraphRuntimeNode).join(" | ")}`,
    `Edges: ${plan.edges.map((edge) => `${edge.from} -> ${edge.to} (${edge.kind})`).join(" | ")}`,
    `Lanes: ${plan.lanes.map((lane) => `${lane.id}:${lane.mode} [${lane.nodeIds.join(", ") || "(none)"}]`).join(" | ")}`,
  ];
}

export function formatGraphRuntimeExecutionLines(
  artifact: GraphRuntimeExecutionArtifact,
): readonly string[] {
  return [
    "Merged discovery:",
    `Usable: ${artifact.mergedDiscovery.usable ? "yes" : "no"}`,
    `Source nodes: ${artifact.mergedDiscovery.sourceNodes.map(formatGraphRuntimeExecutionSourceNode).join(" | ") || "(none)"}`,
    `High-confidence files: ${artifact.mergedDiscovery.outcome.highConfidenceFiles.join(", ") || "(none)"}`,
    `Findings: ${artifact.mergedDiscovery.outcome.findings.join(" | ") || "(none)"}`,
    `Risks: ${artifact.mergedDiscovery.outcome.risks.join(" | ") || "(none)"}`,
    `Verification hints: ${artifact.mergedDiscovery.outcome.verificationHints.join(", ") || "(none)"}`,
    "Provenance:",
    `Implementation: ${artifact.provenance.implementation.status} after ${artifact.provenance.implementation.attempts} attempt${artifact.provenance.implementation.attempts === 1 ? "" : "s"}`,
    `Implementation summary: ${artifact.provenance.implementation.summary}`,
    `Implementation changed files: ${artifact.provenance.implementation.changedFiles.join(", ") || "(none)"}`,
    `Implementation notes: ${artifact.provenance.implementation.notes.join(" | ") || "(none)"}`,
    `Implementation blocked reasons: ${artifact.provenance.implementation.blockedReasons.join(" | ") || "(none)"}`,
    `Verification: ${artifact.provenance.verification.verdict} after ${artifact.provenance.verification.attempts} attempt${artifact.provenance.verification.attempts === 1 ? "" : "s"}`,
    `Verification summary: ${artifact.provenance.verification.summary}`,
    `Verification command: ${artifact.provenance.verification.selectedCommand ?? "(none)"}`,
    `Verification commands: ${artifact.provenance.verification.commands.join(" | ") || "(none)"}`,
    `Verification evidence: ${artifact.provenance.verification.evidence.join(" | ") || "(none)"}`,
    `Verification files: ${artifact.provenance.verification.verifiedFiles.join(", ") || "(none)"}`,
    `Verification blocked reasons: ${artifact.provenance.verification.blockedReasons.join(" | ") || "(none)"}`,
    `Final verdict: ${artifact.provenance.finalVerdict.status}`,
    `Final verdict summary: ${artifact.provenance.finalVerdict.summary}`,
    `Final changed files: ${artifact.provenance.finalVerdict.changedFiles.join(", ") || "(none)"}`,
    `Final verification: ${artifact.provenance.finalVerdict.verification}`,
    `Final remaining risks: ${artifact.provenance.finalVerdict.remainingRisks.join(" | ") || "(none)"}`,
    `Final blocking reasons: ${artifact.provenance.finalVerdict.blockingReasons.join(" | ") || "(none)"}`,
  ];
}

export function getGraphRuntimeNode(
  plan: GraphRuntimePlan,
  nodeId: string,
): GraphRuntimeNode | null {
  return plan.nodes.find((node) => node.id === nodeId) ?? null;
}

export function updateGraphRuntimeNode(
  plan: GraphRuntimePlan,
  nodeId: string,
  patch: Partial<Pick<GraphRuntimeNode, "status" | "title" | "summary" | "targetPaths">>,
): GraphRuntimePlan {
  const node = plan.nodes.find((entry) => entry.id === nodeId);
  if (!node) {
    return plan;
  }

  Object.assign(node, patch);
  return plan;
}

export function updateGraphRuntimePlanTaskPlan(
  plan: GraphRuntimePlan,
  taskPlan: TaskPlan,
): GraphRuntimePlan {
  plan.summary = buildGraphRuntimeSummary(
    selectDiscoverySeeds(
      taskPlan.explorerTasks,
      taskPlan.explorerTasks,
      taskPlan.targetFiles,
    ).length,
  );
  plan.sourceTaskPlan.goal = taskPlan.goal;
  plan.sourceTaskPlan.targetFiles = [...taskPlan.targetFiles];
  plan.sourceTaskPlan.verificationTargets = [...taskPlan.verificationTargets];
  plan.sourceTaskPlan.discoveryKinds = selectDiscoverySeeds(
    taskPlan.explorerTasks,
    taskPlan.explorerTasks,
    taskPlan.targetFiles,
  ).map((seed) => seed.kind);

  const discoverySeeds = selectDiscoverySeeds(
    taskPlan.explorerTasks,
    createDefaultTaskPlan(plan.task).explorerTasks,
    taskPlan.targetFiles,
  );
  for (const seed of discoverySeeds) {
    const nodeId = `discovery:${seed.kind}`;
    updateGraphRuntimeNode(plan, nodeId, {
      title: seed.title,
      summary: seed.instructions,
      targetPaths: [...seed.targetPaths],
    });
  }

  updateGraphRuntimeNode(plan, "implementation", {
    targetPaths: [...taskPlan.targetFiles],
  });
  updateGraphRuntimeNode(plan, "verification", {
    targetPaths: [...taskPlan.verificationTargets],
  });

  return plan;
}

export function listGraphRuntimeDiscoveryNodeIds(
  plan: GraphRuntimePlan,
): readonly string[] {
  return plan.nodes
    .filter((node) => node.kind.startsWith("discovery:"))
    .map((node) => node.id);
}

export function createGraphRuntimeNodeFailureSummary(
  nodeId: string,
  status: GraphRuntimeNodeStatus,
  retryCount: number,
  reason: string,
): string {
  return `${nodeId} ${status} after ${retryCount} attempt${retryCount === 1 ? "" : "s"}: ${reason}`;
}

function selectDiscoverySeeds(
  sourceSeeds: readonly TaskNode[],
  fallbackSeeds: readonly TaskNode[],
  targetFiles: readonly string[],
): readonly TaskNode[] {
  const focusedSeed = selectFocusedDiscoverySeed(
    sourceSeeds,
    fallbackSeeds,
    targetFiles,
  );
  if (focusedSeed) {
    return [focusedSeed];
  }

  const selected = new Map<string, TaskNode>();

  for (const kind of DISCOVERY_NODE_KIND_ORDER) {
    const match = sourceSeeds.find((seed) => seed.kind === kind);
    if (match) {
      selected.set(kind, match);
    }
  }

  if (selected.size < GRAPH_DISCOVERY_FANOUT_LIMIT) {
    for (const kind of DISCOVERY_NODE_KIND_ORDER) {
      if (selected.size >= GRAPH_DISCOVERY_FANOUT_LIMIT) {
        break;
      }

      if (selected.has(kind)) {
        continue;
      }

      const fallback = fallbackSeeds.find((seed) => seed.kind === kind);
      if (fallback) {
        selected.set(kind, fallback);
      }
    }
  }

  return DISCOVERY_NODE_KIND_ORDER
    .map((kind) => selected.get(kind))
    .filter((seed): seed is TaskNode => !!seed)
    .slice(0, GRAPH_DISCOVERY_FANOUT_LIMIT);
}

function selectFocusedDiscoverySeed(
  sourceSeeds: readonly TaskNode[],
  fallbackSeeds: readonly TaskNode[],
  targetFiles: readonly string[],
): TaskNode | null {
  const explicitTargetFiles = [...new Set(targetFiles.filter((path) => path.trim().length > 0))];
  if (
    explicitTargetFiles.length === 0 ||
    explicitTargetFiles.length > GRAPH_FOCUSED_DISCOVERY_TARGET_LIMIT
  ) {
    return null;
  }

  return sourceSeeds.find((seed) => seed.kind === "file-scope") ??
    fallbackSeeds.find((seed) => seed.kind === "file-scope") ??
    null;
}

function createGraphDiscoveryNode(seed: TaskNode): GraphRuntimeNode {
  const id = `discovery:${seed.kind}`;
  return createGraphNode({
    id,
    kind: id as GraphRuntimeNodeKind,
    title: seed.title,
    status: "pending",
    laneId: "discovery",
    sourceTaskNodeId: seed.id,
    sourceTaskKind: seed.kind,
    targetPaths: seed.targetPaths,
    summary: seed.instructions,
  });
}

function createGraphNode(params: {
  id: string;
  kind: GraphRuntimeNodeKind;
  title: string;
  status: GraphRuntimeNode["status"];
  laneId: string | null;
  sourceTaskNodeId: string | null;
  sourceTaskKind: TaskNode["kind"] | null;
  targetPaths: readonly string[];
  summary: string;
}): GraphRuntimeNode {
  return {
    id: params.id,
    kind: params.kind,
    title: params.title,
    status: params.status,
    laneId: params.laneId,
    sourceTaskNodeId: params.sourceTaskNodeId,
    sourceTaskKind: params.sourceTaskKind,
    targetPaths: [...params.targetPaths],
    summary: params.summary,
  };
}

function buildGraphEdges(
  discoveryNodeIds: readonly string[],
): readonly GraphRuntimeEdge[] {
  const edges: GraphRuntimeEdge[] = [];

  for (const nodeId of discoveryNodeIds) {
    edges.push({
      from: "planning",
      to: nodeId,
      kind: "fanout",
    });
    edges.push({
      from: nodeId,
      to: "implementation",
      kind: "dependency",
    });
  }

  edges.push(
    {
      from: "implementation",
      to: "verification",
      kind: "handoff",
    },
    {
      from: "verification",
      to: "synthesis",
      kind: "handoff",
    },
  );

  return edges;
}

function buildGraphLanes(
  discoveryNodeIds: readonly string[],
): readonly GraphRuntimeLane[] {
  return [
    {
      id: "planning",
      label: "Planning",
      mode: "serial",
      nodeIds: ["planning"],
    },
    {
      id: "discovery",
      label: "Discovery",
      mode: "parallel",
      nodeIds: [...discoveryNodeIds],
    },
    {
      id: "execution",
      label: "Execution",
      mode: "serial",
      nodeIds: ["implementation", "verification"],
    },
    {
      id: "synthesis",
      label: "Synthesis",
      mode: "serial",
      nodeIds: ["synthesis"],
    },
  ];
}

function buildGraphRuntimeSummary(discoveryCount: number): string {
  return `Fixed graph template with ${discoveryCount} discovery node${discoveryCount === 1 ? "" : "s"} seeded from TaskPlan.explorerTasks.`;
}

function formatGraphRuntimeNode(node: GraphRuntimeNode): string {
  return `${node.id}:${node.status}`;
}

function formatGraphRuntimeExecutionSourceNode(
  node: GraphRuntimeExecutionArtifact["mergedDiscovery"]["sourceNodes"][number],
): string {
  return `${node.nodeId}:${node.status} (${node.attempts} attempt${node.attempts === 1 ? "" : "s"})`;
}
