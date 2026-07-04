import type {
  TaskRunStateMachine,
  TaskRunStatus,
  TaskRunStatusRecord,
  TaskRunTransitionPreview,
} from "./taskRunStateMachine.js";

export type TaskRunStatusWithDefaultDetail = Extract<
  TaskRunStatus,
  | "building_context"
  | "running_agent"
  | "persisting_session"
  | "completed"
  | "blocked"
>;

const defaultTaskRunStatusDetails: Record<
  TaskRunStatusWithDefaultDetail,
  string
> = {
  building_context: "Building repository-backed task context.",
  running_agent: "Executing task through the coding agent loop.",
  persisting_session: "Persisting task result and session transcript.",
  completed: "Task execution finished and session persistence completed.",
  blocked: "Task execution stopped in a blocked state with an auditable session.",
};

export function getTaskRunStatusDetail(
  status: TaskRunStatusWithDefaultDetail,
): string {
  return defaultTaskRunStatusDetails[status];
}

export function transitionTaskRunStatusWithDefaultDetail(
  stateMachine: TaskRunStateMachine,
  status: TaskRunStatusWithDefaultDetail,
  timestamp?: string,
): TaskRunStatusRecord {
  return stateMachine.transitionTo(
    status,
    getTaskRunStatusDetail(status),
    timestamp,
  );
}

export function previewTaskRunStatusTransitionWithDefaultDetail(
  stateMachine: TaskRunStateMachine,
  status: TaskRunStatusWithDefaultDetail,
  timestamp?: string,
): TaskRunTransitionPreview {
  return stateMachine.previewTransitionTo(
    status,
    getTaskRunStatusDetail(status),
    timestamp,
  );
}
