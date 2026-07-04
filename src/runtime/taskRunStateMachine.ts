export type TaskRunStatus =
  | "pending"
  | "building_context"
  | "running_agent"
  | "persisting_session"
  | "completed"
  | "blocked"
  | "failed";

export type TaskRunStatusRecord = {
  readonly status: TaskRunStatus;
  readonly timestamp: string;
  readonly detail?: string;
};

export type CreateTaskRunStateMachineRequest = {
  onStatusChange?: (record: TaskRunStatusRecord) => void;
};

export type TaskRunTransitionPreview = {
  readonly record: TaskRunStatusRecord;
  readonly history: readonly TaskRunStatusRecord[];
};

export interface TaskRunStateMachine {
  readonly status: TaskRunStatus;
  readonly history: readonly TaskRunStatusRecord[];
  previewTransitionTo(
    status: TaskRunStatus,
    detail?: string,
    timestamp?: string,
  ): TaskRunTransitionPreview;
  transitionTo(
    status: TaskRunStatus,
    detail?: string,
    timestamp?: string,
  ): TaskRunStatusRecord;
}

const allowedTaskRunTransitions: Record<TaskRunStatus, TaskRunStatus[]> = {
  pending: ["building_context", "failed"],
  building_context: ["running_agent", "failed"],
  running_agent: ["persisting_session", "failed"],
  persisting_session: ["completed", "blocked", "failed"],
  completed: [],
  blocked: [],
  failed: [],
};

export class BasicTaskRunStateMachine implements TaskRunStateMachine {
  private currentStatus: TaskRunStatus;
  private readonly records: TaskRunStatusRecord[];
  private readonly onStatusChange?: (record: TaskRunStatusRecord) => void;

  constructor(params: CreateTaskRunStateMachineRequest = {}) {
    this.onStatusChange = params.onStatusChange;
    const initialRecord = createTaskRunStatusRecord("pending");
    this.currentStatus = initialRecord.status;
    this.records = [initialRecord];
    this.onStatusChange?.(initialRecord);
  }

  get status(): TaskRunStatus {
    return this.currentStatus;
  }

  get history(): readonly TaskRunStatusRecord[] {
    return createTaskRunStatusHistorySnapshot(this.records);
  }

  previewTransitionTo(
    status: TaskRunStatus,
    detail?: string,
    timestamp?: string,
  ): TaskRunTransitionPreview {
    const record = createTaskRunTransitionRecord(
      this.currentStatus,
      status,
      detail,
      timestamp,
    );

    return Object.freeze({
      record,
      history: createTaskRunStatusHistorySnapshot([...this.records, record]),
    });
  }

  transitionTo(
    status: TaskRunStatus,
    detail?: string,
    timestamp?: string,
  ): TaskRunStatusRecord {
    const record = createTaskRunTransitionRecord(
      this.currentStatus,
      status,
      detail,
      timestamp,
    );
    this.currentStatus = record.status;
    this.records.push(record);
    this.onStatusChange?.(record);
    return record;
  }
}

export function createTaskRunStateMachine(
  params: CreateTaskRunStateMachineRequest = {},
): TaskRunStateMachine {
  return new BasicTaskRunStateMachine(params);
}

export function createTaskRunStatusRecord(
  status: TaskRunStatus,
  detail?: string,
  timestamp?: string,
): TaskRunStatusRecord {
  return Object.freeze({
    status,
    timestamp: timestamp ?? new Date().toISOString(),
    detail,
  });
}

export function createTaskRunStatusHistorySnapshot(
  history: readonly TaskRunStatusRecord[],
): readonly TaskRunStatusRecord[] {
  return Object.freeze(history.map((record) => createTaskRunStatusRecord(
    record.status,
    record.detail,
    record.timestamp,
  )));
}

function createTaskRunTransitionRecord(
  currentStatus: TaskRunStatus,
  nextStatus: TaskRunStatus,
  detail?: string,
  timestamp?: string,
): TaskRunStatusRecord {
  const allowed = allowedTaskRunTransitions[currentStatus];
  if (!allowed.includes(nextStatus)) {
    throw new Error(
      `Invalid task run status transition: ${currentStatus} -> ${nextStatus}`,
    );
  }

  return createTaskRunStatusRecord(nextStatus, detail, timestamp);
}
