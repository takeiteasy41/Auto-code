#!/usr/bin/env node
import { Command, InvalidArgumentError, Option } from "commander";
import { realpathSync, statSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  renderDefaultModelClientDebugReport,
  type DefaultModelProvider,
} from "./adapters/model/defaultModelClientFactory.js";
import {
  resolveContextCompactionConfig,
  type ContextCompactionConfig,
  type ContextCompactionMode,
} from "./context/contextCompactionConfig.js";
import { loadUserPreferencesValue } from "./context/taskContextMemory.js";
import { executeContextCommand } from "./runtime/contextCommandExecutor.js";
import {
  createCliTaskRunConsoleUi,
  writeCliStdout,
} from "./runtime/cliConsoleUi.js";
import {
  createContextCompactionConfig,
  extractContextCompactionConfigValue,
  extractUserPreferenceContextCompactionConfig,
  mergeContextCompactionConfigs,
  type ContextCompactionCommandOptions,
} from "./runtime/contextCompactionCommandRequest.js";
import { createCliTaskExecutor } from "./runtime/cliTaskExecutor.js";
import { createTaskCommandRequest } from "./runtime/taskCommandRequest.js";
import { tuneContextCompactionInteractively } from "./runtime/contextCompactionInteractiveTune.js";
import {
  executeUserPreferencesCommand,
  UserPreferencesCommandInputError,
  type UserPreferencesCommandFormat,
} from "./runtime/userPreferencesCommand.js";
import { startTuiSession } from "./runtime/tui/tuiHost.js";
import type { ApprovalMode } from "./runtime/permissions.js";
import type { TaskAgentMode } from "./runtime/taskRunTypes.js";
import type { VerifyMode } from "./runtime/taskRunOutput.js";
import { renderTaskRunReport, type TaskRunReportFormat } from "./runtime/taskRunReport.js";
import type { PersistedSessionSnapshot } from "./runtime/sessionStore.js";

type ContextCompactionCliOptions = ContextCompactionCommandOptions & {
  focusPath?: string;
  disableFocusProjectBias?: boolean;
  disableDependencySymbolContext?: boolean;
  taskContextPrompt?: boolean;
  compactionDebug?: boolean;
  compactionTune?: boolean;
  saveCompactionProfile?: boolean;
  refreshContext?: boolean;
};

type TaskCommandCliOptions = ContextCompactionCliOptions & {
  cwd: string;
  provider: DefaultModelProvider;
  modelName?: string;
  modelDebug?: boolean;
  approval: ApprovalMode;
  verifyMode: VerifyMode;
  agentMode: TaskAgentMode;
  maxSteps: number;
  maxRecoverySteps?: number;
  refreshContext?: boolean;
  taskFile?: string;
};

export function createCliProgram(): Command {
  const program = new Command();
  const taskRunConsoleUi = createCliTaskRunConsoleUi();

  program
    .name("auto-code")
    .description("Clean-room coding agent CLI")
    .version("0.1.0");

  applyTaskCommandOptions(
    program
      .command("run")
      .argument("[task]", "task for the coding agent")
      .option("--task-file <path>", "read the task text from a file"),
    "maximum agent steps",
  )
    .action(async (
      task: string | undefined,
      options: TaskCommandCliOptions,
      command: Command,
    ) => {
      const resolvedTask = await resolveRunTaskInput(task, options.taskFile);
      const workspaceRoot = options.cwd;
      const cliModelName = resolveExplicitCliModelNameOption(options, command);
      maybeWriteModelDebugReport({
        provider: options.provider,
        modelName: cliModelName,
        modelDebug: options.modelDebug,
        workspaceRoot,
      });
      const contextCompaction = await resolveCliContextCompactionConfig(
        workspaceRoot,
        options,
      );
      const executor = createCliTaskExecutor({
        workspaceRoot,
        provider: options.provider,
        modelName: cliModelName,
        contextCompaction,
      });

      taskRunConsoleUi.renderRunStart({
        task: resolvedTask,
        workspaceRoot,
        approvalMode: options.approval,
        agentMode: options.agentMode,
      });

      try {
        const result = await executor.executeTask(createTaskCommandRequest({
          task: resolvedTask,
          workspaceRoot,
          provider: options.provider,
          modelName: cliModelName,
          approvalMode: options.approval,
          verifyMode: options.verifyMode,
          agentMode: options.agentMode,
          maxSteps: options.maxSteps,
          maxRecoverySteps: options.maxRecoverySteps,
          focusPath: options.focusPath,
          disableFocusProjectBias: options.disableFocusProjectBias,
          disableDependencySymbolContext:
            options.disableDependencySymbolContext,
          refreshContext: options.refreshContext,
          onEvent: taskRunConsoleUi.renderEvent,
          onStatusChange: taskRunConsoleUi.renderStatusChange,
        }));
        taskRunConsoleUi.renderSuccess(result);
        if (result.status !== "completed") {
          process.exitCode = 1;
        }
      } catch (error) {
        taskRunConsoleUi.handleFailure(error);
      }
    });

  applyTaskCommandOptions(
    program.command("chat"),
    "maximum agent steps per user turn",
  )
    .action(async (options: TaskCommandCliOptions, command: Command) => {
      const workspaceRoot = options.cwd;
      const cliModelName = resolveExplicitCliModelNameOption(options, command);
      maybeWriteModelDebugReport({
        provider: options.provider,
        modelName: cliModelName,
        modelDebug: options.modelDebug,
        workspaceRoot,
      });
      const contextCompaction = await resolveCliContextCompactionConfig(
        workspaceRoot,
        options,
      );
      await startTuiSession({
        workspaceRoot,
        provider: options.provider,
        modelName: cliModelName,
        approvalMode: options.approval,
        verifyMode: options.verifyMode,
        agentMode: options.agentMode,
        maxSteps: options.maxSteps,
        focusPath: options.focusPath,
        disableFocusProjectBias: options.disableFocusProjectBias,
        disableDependencySymbolContext:
          options.disableDependencySymbolContext,
        refreshContext: options.refreshContext,
        contextCompaction,
      });
    });

  applyContextCommandOptions(
    program
      .command("context")
      .argument("[query]", "optional retrieval query"),
  )
    .action(async (
      query: string | undefined,
      options: ContextCompactionCliOptions & {
        cwd: string;
      },
    ) => {
      const workspaceRoot = options.cwd;
      let contextCompaction = await resolveCliContextCompactionConfig(
        workspaceRoot,
        options,
      );
      const compactionDebug = options.compactionDebug || options.compactionTune;

      if (options.taskContextPrompt) {
        if (compactionDebug) {
          throw new InvalidArgumentError(
            "compaction debug/tune mode cannot be combined with --task-context-prompt",
          );
        }

        if (!query) {
          throw new InvalidArgumentError(
            "task context prompt mode requires a query argument",
          );
        }

        const content = await executeContextCommand({
          workspaceRoot,
          query,
          taskContextPrompt: true,
          focusPath: options.focusPath,
          disableFocusProjectBias: options.disableFocusProjectBias,
          disableDependencySymbolContext:
            options.disableDependencySymbolContext,
          refreshContext: options.refreshContext,
          contextCompaction,
        });

        const savedProfilePath = options.saveCompactionProfile
          ? await saveWorkspaceContextCompactionProfile(
              workspaceRoot,
              contextCompaction,
            )
          : null;
        writeCliStdout(
          savedProfilePath
            ? `${content}\n\nSaved context compaction profile: ${savedProfilePath}`
            : content,
        );
        return;
      }

      if (compactionDebug && !query) {
        throw new InvalidArgumentError(
          "compaction debug/tune mode requires a query argument",
        );
      }

      if (options.compactionTune) {
        contextCompaction = await tuneContextCompactionInteractively({
          initialConfig: contextCompaction,
          renderPreview: (candidateConfig) =>
            executeContextCommand({
              workspaceRoot,
              query: query ?? "",
              focusPath: options.focusPath,
              disableFocusProjectBias: options.disableFocusProjectBias,
              disableDependencySymbolContext:
                options.disableDependencySymbolContext,
              refreshContext: options.refreshContext,
              contextCompaction: candidateConfig,
              compactionDebug: true,
            }),
        });
      }

      const content = await executeContextCommand({
        workspaceRoot,
        query,
        focusPath: options.focusPath,
        disableFocusProjectBias: options.disableFocusProjectBias,
        disableDependencySymbolContext:
          options.disableDependencySymbolContext,
        refreshContext: options.refreshContext,
        contextCompaction,
        compactionDebug,
      });

      const savedProfilePath = options.saveCompactionProfile
        ? await saveWorkspaceContextCompactionProfile(
            workspaceRoot,
            contextCompaction,
          )
        : null;
      writeCliStdout(
        savedProfilePath
          ? `${content}\n\nSaved context compaction profile: ${savedProfilePath}`
          : content,
      );
    });

  program
    .command("report")
    .argument("<sessionPath>", "path to a saved task session json file")
    .option(
      "--format <format>",
      "report format: text | markdown",
      parseTaskRunReportFormatOption,
      "text",
    )
    .action(async (sessionPath: string, options: { format: TaskRunReportFormat }) => {
      const absolutePath = resolve(sessionPath);
      const raw = await readFile(absolutePath, "utf8");
      const session = JSON.parse(raw) as PersistedSessionSnapshot;
      writeCliStdout(renderTaskRunReport(session, options.format));
    });

  program
    .command("preferences")
    .argument("[entries...]", "optional key=value user preference entries to upsert")
    .option(
      "--format <format>",
      "preferences format: text | json",
      parseUserPreferencesCommandFormatOption,
      "text",
    )
    .action(async (
      entries: string[] | undefined,
      options: { format: UserPreferencesCommandFormat },
    ) => {
      try {
        writeCliStdout(await executeUserPreferencesCommand({
          entries,
          format: options.format,
        }));
      } catch (error) {
        if (error instanceof UserPreferencesCommandInputError) {
          throw new InvalidArgumentError(error.message);
        }

        throw error;
      }
    });

  return program;
}

function applyTaskCommandOptions(
  command: Command,
  maxStepsDescription: string,
): Command {
  return applyContextCompactionOptions(
    applyWorkspaceRootOption(command)
      .option(
        "--provider <provider>",
        "model provider: openai-compatible | mock",
        parseProviderOption,
        process.env.AUTO_CODE_PROVIDER ?? "openai-compatible",
      )
      .option(
        "--model-name <name>",
        "named model profile alias to use for openai-compatible runs",
      )
      .option(
        "--model-debug",
        "print model configuration resolution before startup",
      )
      .option(
        "--verify-mode <mode>",
        "verification mode: auto | required | off",
        parseVerifyModeOption,
        "auto",
      )
      .option(
        "--approval <mode>",
        "approval mode: always | never | on-request",
        parseApprovalModeOption,
        "on-request",
      )
      .option(
        "--agent-mode <mode>",
        "agent mode: single | multi | graph",
        parseAgentModeOption,
        "single",
      )
      .option(
        "--refresh-context",
        "force refresh repository summary and retrieval before building task context",
      )
      .option(
        "--focus-path <path>",
        "bias task-context retrieval toward a known workspace file using dependency-graph distance",
      )
      .option(
        "--disable-focus-project-bias",
        "disable focus-path and detected project-root bias during task-context retrieval",
      )
      .option(
        "--disable-deps-symbol-context",
        "disable dependency-graph and symbol-context retrieval signals while keeping the rest of the task run unchanged",
      ),
  )
    .option(
      "--max-steps <number>",
      maxStepsDescription,
      parsePositiveIntegerOption,
      12,
    )
    .option(
      "--max-recovery-steps <number>",
      "maximum recovery steps before the agent gives up; defaults to half of --max-steps",
      parsePositiveIntegerOption,
    );
}

function applyContextCommandOptions(command: Command): Command {
  return applyContextCompactionOptions(applyWorkspaceRootOption(command))
    .option(
      "--focus-path <path>",
      "bias overview retrieval toward a known workspace file using dependency-graph distance",
    )
    .option(
      "--disable-focus-project-bias",
      "disable focus-path and detected project-root bias during context retrieval",
    )
    .option(
      "--disable-deps-symbol-context",
      "disable dependency-graph and symbol-context retrieval signals during context rendering",
    )
    .option(
      "--refresh-context",
      "force refresh repository summary and retrieval before rendering context output",
    )
    .option(
      "--save-compaction-profile",
      "persist the effective compaction config into .auto-code/context-compaction.json for this workspace",
    );
}

function applyWorkspaceRootOption(command: Command): Command {
  return command.addOption(
    new Option("--cwd <path>", "workspace root")
      .argParser(parseWorkspaceRootOption)
      .default(
        parseWorkspaceRootOption(process.cwd()),
        "current working directory",
      ),
  );
}

function applyContextCompactionOptions(command: Command): Command {
  return command
    .option(
      "--context-compaction-mode <mode>",
      "context compaction mode",
      parseContextCompactionModeOption,
    )
    .option(
      "--context-max-files <number>",
      "max relevant files kept in task context prompt",
      parsePositiveIntegerOption,
    )
    .option(
      "--context-max-directories <number>",
      "max top directories kept in task context prompt",
      parsePositiveIntegerOption,
    )
    .option(
      "--context-max-extensions <number>",
      "max top extensions kept in task context prompt",
      parsePositiveIntegerOption,
    )
    .option(
      "--context-max-dependencies <number>",
      "max external dependencies kept in task context prompt",
      parsePositiveIntegerOption,
    )
    .option(
      "--context-max-reasons <number>",
      "max retrieval reasons kept per relevant file",
      parsePositiveIntegerOption,
    )
    .option(
      "--context-max-neighbors <number>",
      "max dependency neighbors kept per relevant file",
      parsePositiveIntegerOption,
    )
    .option(
      "--context-max-project-rules-lines <number>",
      "max project-rules memory lines kept in task context prompt",
      parsePositiveIntegerOption,
    )
    .option(
      "--context-max-user-preferences-lines <number>",
      "max user-preferences memory lines kept in task context prompt",
      parsePositiveIntegerOption,
    )
    .option(
      "--context-max-session-memory-lines <number>",
      "max session memory lines kept in task context prompt",
      parsePositiveIntegerOption,
    )
    .option(
      "--context-max-repository-knowledge-lines <number>",
      "max repository-knowledge memory lines kept in task context prompt",
      parsePositiveIntegerOption,
    )
    .option(
      "--context-max-memory-chars <number>",
      "max chars kept per compacted memory section in task context prompt",
      parsePositiveIntegerOption,
    )
    .option(
      "--task-context-prompt",
      "render the full task context prompt via ContextManager instead of the overview report",
    )
    .option(
      "--compaction-debug",
      "append a focused task-context compaction debug view for a query-driven context run",
    )
    .option(
      "--compaction-tune",
      "interactively tune the effective compaction config for a query-driven context run before rendering output",
    );
}

async function resolveCliContextCompactionConfig(
  workspaceRoot: string,
  options: ContextCompactionCliOptions,
): Promise<ContextCompactionConfig> {
  const preferences = await loadUserPreferencesValue();
  const workspaceProfile = await loadWorkspaceContextCompactionProfile(
    workspaceRoot,
  );
  return mergeContextCompactionConfigs(
    mergeContextCompactionConfigs(
      extractUserPreferenceContextCompactionConfig(preferences),
      workspaceProfile,
    ),
    createExplicitCliContextCompactionConfig(options),
  );
}

function maybeWriteModelDebugReport(params: {
  provider: DefaultModelProvider;
  modelName?: string;
  modelDebug?: boolean;
  workspaceRoot: string;
}): void {
  if (!shouldWriteModelDebugReport(params.modelDebug)) {
    return;
  }

  writeCliStdout(
    renderDefaultModelClientDebugReport(params.provider, {
      modelName: params.modelName,
      searchFrom: params.workspaceRoot,
    }),
  );
}

function resolveExplicitCliModelNameOption(
  options: Pick<TaskCommandCliOptions, "modelName">,
  command: Command,
): string | undefined {
  const valueSource = command.getOptionValueSource("modelName");
  return valueSource === "cli" ? options.modelName : undefined;
}

function shouldWriteModelDebugReport(flag: boolean | undefined): boolean {
  if (flag) {
    return true;
  }

  const value = process.env.AUTO_CODE_MODEL_DEBUG?.trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes" || value === "on";
}

async function loadWorkspaceContextCompactionProfile(
  workspaceRoot: string,
): Promise<ContextCompactionConfig | undefined> {
  const path = getWorkspaceContextCompactionProfilePath(workspaceRoot);

  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return undefined;
    }

    throw error;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (error) {
    throw new InvalidArgumentError(
      `could not parse workspace context-compaction profile at "${path}" as JSON`,
    );
  }

  const config = extractContextCompactionConfigValue(parsed);
  if (!config) {
    throw new InvalidArgumentError(
      `workspace context-compaction profile at "${path}" does not contain a valid compaction config object`,
    );
  }

  return config;
}

async function resolveRunTaskInput(
  task: string | undefined,
  taskFile: string | undefined,
): Promise<string> {
  if (task && taskFile) {
    throw new InvalidArgumentError("provide either a task argument or --task-file, not both");
  }
  if (taskFile) {
    const resolvedPath = resolve(taskFile);
    try {
      return await readFile(resolvedPath, "utf8");
    } catch (error) {
      throw new InvalidArgumentError(
        `could not read task file at "${resolvedPath}"`,
      );
    }
  }
  if (task) {
    return task;
  }
  throw new InvalidArgumentError("missing required task argument or --task-file");
}

async function saveWorkspaceContextCompactionProfile(
  workspaceRoot: string,
  contextCompaction: ContextCompactionConfig,
): Promise<string> {
  const path = getWorkspaceContextCompactionProfilePath(workspaceRoot);
  const resolvedContextCompaction =
    resolveContextCompactionConfig(contextCompaction);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(
    path,
    JSON.stringify(resolvedContextCompaction, null, 2),
    "utf8",
  );
  return path;
}

function getWorkspaceContextCompactionProfilePath(
  workspaceRoot: string,
): string {
  return resolve(workspaceRoot, ".auto-code", "context-compaction.json");
}

function createExplicitCliContextCompactionConfig(
  options: ContextCompactionCliOptions,
): ContextCompactionConfig {
  return createContextCompactionConfig({
    contextCompactionMode:
      options.contextCompactionMode === "default" ||
      options.contextCompactionMode === "focused"
        ? options.contextCompactionMode
        : undefined,
    contextMaxFiles: options.contextMaxFiles,
    contextMaxDirectories: options.contextMaxDirectories,
    contextMaxExtensions: options.contextMaxExtensions,
    contextMaxDependencies: options.contextMaxDependencies,
    contextMaxReasons: options.contextMaxReasons,
    contextMaxNeighbors: options.contextMaxNeighbors,
    contextMaxProjectRulesLines: options.contextMaxProjectRulesLines,
    contextMaxUserPreferencesLines: options.contextMaxUserPreferencesLines,
    contextMaxSessionMemoryLines: options.contextMaxSessionMemoryLines,
    contextMaxRepositoryKnowledgeLines: options.contextMaxRepositoryKnowledgeLines,
    contextMaxMemoryChars: options.contextMaxMemoryChars,
  });
}

function parsePositiveIntegerOption(value: string): number {
  if (!/^\d+$/.test(value)) {
    throw new InvalidArgumentError(
      `expected a positive integer, got "${value}"`,
    );
  }

  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new InvalidArgumentError(
      `expected a positive integer, got "${value}"`,
    );
  }

  return parsed;
}

function parseWorkspaceRootOption(value: string): string {
  const workspaceRoot = resolve(value);

  let stats;
  try {
    stats = statSync(workspaceRoot);
  } catch (error) {
    throw new InvalidArgumentError(
      `expected an existing directory path, got "${value}"`,
    );
  }

  if (!stats.isDirectory()) {
    throw new InvalidArgumentError(
      `expected a directory path, got "${value}"`,
    );
  }

  return workspaceRoot;
}

function parseProviderOption(value: string): DefaultModelProvider {
  return parseEnumOption(value, ["openai-compatible", "mock"]);
}

function parseApprovalModeOption(value: string): ApprovalMode {
  return parseEnumOption(value, ["always", "never", "on-request"]);
}

function parseAgentModeOption(value: string): TaskAgentMode {
  return parseEnumOption(value, ["single", "multi", "graph"]);
}

function parseVerifyModeOption(value: string): VerifyMode {
  return parseEnumOption(value, ["auto", "required", "off"]);
}

function parseContextCompactionModeOption(
  value: string,
): ContextCompactionMode {
  return parseEnumOption(value, ["default", "focused"]);
}

function parseTaskRunReportFormatOption(value: string): TaskRunReportFormat {
  return parseEnumOption(value, ["text", "markdown"]);
}

function parseUserPreferencesCommandFormatOption(
  value: string,
): UserPreferencesCommandFormat {
  return parseEnumOption(value, ["text", "json"]);
}

function parseEnumOption<const T extends string>(
  value: string,
  allowed: readonly T[],
): T {
  if (allowed.includes(value as T)) {
    return value as T;
  }

  throw new InvalidArgumentError(
    `expected one of: ${allowed.join(", ")}; got "${value}"`,
  );
}

if (isCliEntrypoint()) {
  void createCliProgram().parseAsync(
    normalizeCliArgvForDefaultChat(process.argv),
  );
}

function isCliEntrypoint(): boolean {
  const argvPath = process.argv[1];
  if (!argvPath) {
    return false;
  }

  try {
    return realpathSync(argvPath) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return import.meta.url === pathToFileURL(argvPath).href;
  }
}

function normalizeCliArgvForDefaultChat(argv: readonly string[]): string[] {
  const args = argv.slice(2);
  if (args.length === 0) {
    return [argv[0]!, argv[1]!, "chat"];
  }

  const firstArg = args[0]!;
  if (
    firstArg === "-h" ||
    firstArg === "--help" ||
    firstArg === "-V" ||
    firstArg === "--version"
  ) {
    return [...argv];
  }

  if (isKnownCliCommand(firstArg) || !firstArg.startsWith("-")) {
    return [...argv];
  }

  return [argv[0]!, argv[1]!, "chat", ...args];
}

function isKnownCliCommand(value: string): boolean {
  return (
    value === "run" ||
    value === "chat" ||
    value === "context" ||
    value === "report" ||
    value === "preferences" ||
    value === "help"
  );
}
