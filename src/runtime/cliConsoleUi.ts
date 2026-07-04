import type { ApprovalMode } from "./permissions.js";
import type { SessionEvent } from "./sessionStore.js";
import type { TaskRunStatusRecord } from "./taskRunStateMachine.js";
import { isTaskRunFailureError } from "./taskRunFailure.js";
import type { TaskAgentMode, TaskRunResult } from "./taskRunTypes.js";

type CliWriter = (content: string) => void;

export type CliTaskRunConsoleUi = {
  renderRunStart(params: {
    task: string;
    workspaceRoot: string;
    approvalMode: ApprovalMode;
    agentMode: TaskAgentMode;
  }): void;
  renderEvent(event: SessionEvent): void;
  renderStatusChange(record: TaskRunStatusRecord): void;
  renderSuccess(result: TaskRunResult): void;
  handleFailure(
    error: unknown,
    options?: { continueAfterFailure?: boolean },
  ): boolean;
};

export function createCliTaskRunConsoleUi(options: {
  write?: CliWriter;
  errorWrite?: CliWriter;
} = {}): CliTaskRunConsoleUi {
  const write = options.write ?? writeCliStdout;
  const errorWrite = options.errorWrite ?? writeCliStderr;

  return {
    renderRunStart(params) {
      write(`Task: ${params.task}`);
      write(`Workspace: ${params.workspaceRoot}`);
      write(`Approval mode: ${params.approvalMode}`);
      write(`Agent mode: ${formatAgentModeForDisplay(params.agentMode)}`);
    },
    renderEvent(event) {
      if (event.role === "system") {
        write(`\n[system]\n${event.content}\n`);
        return;
      }

      if (event.role === "tool") {
        write(`\n[tool]\n${event.content}\n`);
        return;
      }

      if (event.role === "assistant") {
        write(`\n[assistant raw]\n${event.content}\n`);
      }
    },
    renderStatusChange(record) {
      const detail = record.detail ? ` | ${record.detail}` : "";
      write(`\n[task]\n${record.status}${detail}\n`);
    },
    renderSuccess(result) {
      write("\nFinal summary:");
      write(result.finalSummary);
      write(`Task status: ${result.status}`);
      write(`\nSession saved to ${result.sessionPath}`);
    },
    handleFailure(error, failureOptions = {}) {
      if (!isTaskRunFailureError(error)) {
        return false;
      }

      errorWrite("\nTask failed:");
      errorWrite(error.message);
      if (failureOptions.continueAfterFailure) {
        errorWrite("");
        return true;
      }

      process.exitCode = 1;
      return true;
    },
  };
}

export function writeCliStdout(content: string): void {
  process.stdout.write(ensureTrailingNewline(content));
}

export function writeCliStderr(content: string): void {
  process.stderr.write(ensureTrailingNewline(content));
}

function ensureTrailingNewline(content: string): string {
  return content.endsWith("\n") ? content : `${content}\n`;
}

function formatAgentModeForDisplay(agentMode: TaskAgentMode): string {
  if (agentMode === "multi") {
    return "multi (sequential multi-agent orchestration)";
  }

  if (agentMode === "graph") {
    return "graph (fixed DAG runtime scaffold)";
  }

  return "single";
}
