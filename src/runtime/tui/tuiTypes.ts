import type { SessionEvent } from "../sessionStore.js";
import type { PersistedChangeLedger } from "../changeLedger.js";
import type { TaskRunStatus } from "../taskRunStateMachine.js";

export type TuiTurnKind = "task" | "slash" | "system";

export type TuiTurnStatus = TaskRunStatus | "idle";

export type TuiTurn = {
  id: string;
  kind: TuiTurnKind;
  title: string;
  input: string;
  summary: string;
  status: TuiTurnStatus;
  collapsed: boolean;
  createdAt: string;
  updatedAt: string;
  detailLines: string[];
  sessionPath?: string;
  errorMessage?: string;
  changeLedger?: PersistedChangeLedger | null;
  events: SessionEvent[];
};

export type TuiViewMode = "live" | "replay";

export type TuiViewState = {
  workspaceRoot: string;
  provider: string;
  modelName: string | null;
  agentMode: string;
  approvalMode: string;
  verifyMode: string;
  maxSteps: number;
  focusPath?: string;
  disableFocusProjectBias?: boolean;
  disableDependencySymbolContext?: boolean;
  refreshContext?: boolean;
  taskRunStatus: TaskRunStatus | "idle";
  taskRunDetail?: string;
  busy: boolean;
  inputValue: string;
  inputCursor: number;
  transcriptScrollOffset: number;
  detailScrollOffset: number;
  searchQuery: string;
  searchHitCount: number;
  selectedSearchHitIndex: number;
  viewMode: TuiViewMode;
  replayLabel: string | null;
  detailTitle: string;
  detailLines: string[];
  statusMessage: string | null;
  turns: TuiTurn[];
  selectedTurnIndex: number;
  testMode: boolean;
  width: number;
  height: number;
};
