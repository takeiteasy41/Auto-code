import type { TaskNodeKind } from "./taskRunOutput.js";

export type GraphRuntimeVersion = "graph-v1";

export type GraphRuntimeNodeKind =
  | "planning"
  | "discovery:file-scope"
  | "discovery:dependency-scope"
  | "discovery:symbol-scope"
  | "implementation"
  | "verification"
  | "synthesis";

export type GraphRuntimeNodeStatus =
  | "pending"
  | "in_progress"
  | "completed"
  | "blocked"
  | "failed";

export type GraphRuntimeEdgeKind =
  | "fanout"
  | "dependency"
  | "handoff";

export type GraphRuntimeLaneMode = "parallel" | "serial";

export type GraphRuntimeNode = {
  id: string;
  kind: GraphRuntimeNodeKind;
  title: string;
  status: GraphRuntimeNodeStatus;
  laneId: string | null;
  sourceTaskNodeId: string | null;
  sourceTaskKind: TaskNodeKind | null;
  targetPaths: readonly string[];
  summary: string;
};

export type GraphRuntimeEdge = {
  from: string;
  to: string;
  kind: GraphRuntimeEdgeKind;
};

export type GraphRuntimeLane = {
  id: string;
  label: string;
  mode: GraphRuntimeLaneMode;
  nodeIds: readonly string[];
};

export type GraphRuntimeTaskPlanSnapshot = {
  goal: string;
  targetFiles: readonly string[];
  verificationTargets: readonly string[];
  discoveryKinds: readonly string[];
};

export type GraphRuntimePlan = {
  version: GraphRuntimeVersion;
  task: string;
  summary: string;
  fanoutLimit: number;
  sourceTaskPlan: GraphRuntimeTaskPlanSnapshot;
  nodes: readonly GraphRuntimeNode[];
  edges: readonly GraphRuntimeEdge[];
  lanes: readonly GraphRuntimeLane[];
};

