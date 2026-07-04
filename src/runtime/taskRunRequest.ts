import { cloneChangeLedgerEntry } from "./changeLedger.js";
import { randomUUID } from "node:crypto";
import type { SessionEvent } from "./sessionStore.js";
import type { TaskRunRequest } from "./taskRunTypes.js";

export function createTaskRunRequest(
  request: TaskRunRequest,
): TaskRunRequest {
  return normalizeTaskRunRequest(request);
}

export function normalizeTaskRunRequest(
  request: TaskRunRequest,
): TaskRunRequest {
  return {
    ...request,
    runId: request.runId ?? randomUUID(),
    role: request.role ?? "single-agent",
    agentMode: request.agentMode ?? "single",
    verifyMode: request.verifyMode ?? "auto",
    priorEvents: cloneSessionEvents(request.priorEvents),
  };
}

function cloneSessionEvents(
  events: readonly SessionEvent[] | undefined,
): SessionEvent[] | undefined {
  return events?.map((event) => ({
    ...event,
    changeLedgerEntry: event.changeLedgerEntry
      ? cloneChangeLedgerEntry(event.changeLedgerEntry)
      : undefined,
  }));
}
