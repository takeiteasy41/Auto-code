import type {
  TaskRunStateMachine,
  TaskRunStatusRecord,
} from "./taskRunStateMachine.js";

export class TaskRunFailureError extends Error {
  constructor(
    readonly sessionPath: string,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "TaskRunFailureError";
  }
}

export function isTaskRunFailureError(
  error: unknown,
): error is TaskRunFailureError {
  return error instanceof TaskRunFailureError;
}

export function getTaskRunFailureDetail(error: unknown): string {
  return error instanceof Error ? error.message : "Task run failed.";
}

export function transitionTaskRunToFailure(
  stateMachine: TaskRunStateMachine,
  error: unknown,
  timestamp?: string,
): TaskRunStatusRecord {
  return stateMachine.transitionTo(
    "failed",
    getTaskRunFailureDetail(error),
    timestamp,
  );
}

export function createTaskRunFailureError(
  error: unknown,
  sessionPath: string,
): TaskRunFailureError {
  const detail = getTaskRunFailureDetail(error);
  return new TaskRunFailureError(
    sessionPath,
    `${detail}\nFailed task session saved to ${sessionPath}`,
    { cause: error },
  );
}
