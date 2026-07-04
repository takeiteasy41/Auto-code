import { createInterface } from "node:readline";
import { StringDecoder } from "node:string_decoder";
import type { ReadStream, WriteStream } from "node:tty";
import type { DefaultModelProvider } from "../../adapters/model/defaultModelClientFactory.js";
import type { ContextCompactionConfig } from "../../context/contextCompactionConfig.js";
import type { ApprovalMode } from "../permissions.js";
import {
  createCliTaskExecutor,
  createCliTaskExecutorOptions,
  type CliTaskExecutor,
} from "../cliTaskExecutor.js";
import {
  type PersistedSessionCatalogEntry,
  loadPersistedSessionBySelector,
  listPersistedSessions,
  updatePersistedSessionChangeLedger,
} from "../sessionStore.js";
import { createSessionStateFromCliOptions, executeSlashCommand } from "../slashCommands.js";
import { createTaskCommandRequest } from "../taskCommandRequest.js";
import { isTaskRunFailureError } from "../taskRunFailure.js";
import {
  buildTaskRunReportModel,
  renderTaskRunReportSummaryLines,
} from "../taskRunReport.js";
import {
  acceptChangeLedgerEntry as acceptLedgerReviewEntry,
  appendChangeLedgerEntry,
  cloneChangeLedger,
  createEmptyChangeLedger,
  findChangeLedgerEntryBySelector,
  findLatestReviewableChangeLedgerEntry,
  redoNextChangeLedgerEntry,
  renderChangeLedgerEntryDetailLines,
  renderChangeLedgerLines,
  undoLatestChangeLedgerEntry,
  type ChangeLedgerEntry,
  type PersistedChangeLedger,
} from "../changeLedger.js";
import type { TaskAgentMode } from "../taskRunTypes.js";
import type { VerifyMode } from "../taskRunOutput.js";
import type { TaskRunStatusRecord } from "../taskRunStateMachine.js";
import {
  createDetailViewport,
  createSlashDetailLines,
  createTurnDetailLinesFromEvents,
  renderTuiFrame,
} from "./tuiRenderer.js";
import { resolveTuiLayoutMetrics, type TuiLayoutMetrics } from "./tuiLayout.js";
import {
  ensureVisibleTurnSelection,
  selectTurnIndexByDelta,
  selectTurnIndexByPage,
  toggleTurnCollapsed,
} from "./tuiNavigation.js";
import {
  consumeTuiRawInput,
  resolveTuiMouseZone,
  type TuiRawInputEvent,
} from "./tuiInput.js";
import type { TuiTurn, TuiViewMode, TuiViewState } from "./tuiTypes.js";

type StartTuiSessionParams = {
  workspaceRoot: string;
  provider: DefaultModelProvider;
  modelName?: string;
  approvalMode: ApprovalMode;
  verifyMode: VerifyMode;
  agentMode: TaskAgentMode;
  maxSteps: number;
  focusPath?: string;
  disableFocusProjectBias?: boolean;
  disableDependencySymbolContext?: boolean;
  refreshContext?: boolean;
  contextCompaction: ContextCompactionConfig;
  input?: ReadStream;
  output?: WriteStream;
};

type SearchMatch = {
  turnIndex: number;
  lineIndex: number;
  snippet: string;
};

type SavedLiveUiState = {
  selectedTurnIndex: number;
  transcriptScrollOffset: number;
  detailScrollOffset: number;
  searchQuery: string;
  selectedSearchHitIndex: number;
  selectedChangeEntryId: string | null;
  statusMessage: string | null;
  provider: DefaultModelProvider;
  modelName?: string;
  resolvedModelName?: string;
  approvalMode: ApprovalMode;
  verifyMode: VerifyMode;
  agentMode: TaskAgentMode;
  maxSteps: number;
  focusPath?: string;
  disableFocusProjectBias?: boolean;
  disableDependencySymbolContext?: boolean;
  refreshContext?: boolean;
};

export async function startTuiSession(params: StartTuiSessionParams): Promise<void> {
  const input = params.input ?? process.stdin;
  const output = params.output ?? process.stdout;
  const controller = new TuiSessionController(params, input, output);
  await controller.run();
}

class TuiSessionController {
  private readonly input: ReadStream;
  private readonly output: WriteStream;
  private readonly testMode: boolean;
  private readonly interactiveMode: boolean;
  private readonly sessionState;
  private readonly liveTurns: TuiTurn[] = [];
  private turns: TuiTurn[] = this.liveTurns;
  private contextCompaction: ContextCompactionConfig;
  private executor: CliTaskExecutor;
  private viewMode: TuiViewMode = "live";
  private replayLabel: string | null = null;
  private savedLiveUiState: SavedLiveUiState | null = null;
  private selectedTurnIndex = -1;
  private transcriptScrollOffset = 0;
  private detailScrollOffset = 0;
  private searchQuery = "";
  private searchMatches: SearchMatch[] = [];
  private selectedSearchHitIndex = -1;
  private selectedChangeEntryId: string | null = null;
  private inputValue = "";
  private inputCursor = 0;
  private busy = false;
  private taskRunStatus: TuiViewState["taskRunStatus"] = "idle";
  private taskRunDetail = "";
  private statusMessage: string | null = null;
  private detailTitle = "Detail";
  private detailLines: string[] = ["(no turn selected)"];
  private closed = false;
  private closePromise!: Promise<void>;
  private closeResolve!: () => void;
  private rl: ReturnType<typeof createInterface> | null = null;
  private rawModeEnabled = false;
  private rawInputBuffer = "";
  private readonly rawInputDecoder = new StringDecoder("utf8");
  private priorEvents: readonly import("../sessionStore.js").SessionEvent[] = [];

  constructor(
    private readonly params: StartTuiSessionParams,
    input: ReadStream,
    output: WriteStream,
  ) {
    this.input = input;
    this.output = output;
    this.testMode =
      process.env.AUTO_CODE_TUI_TEST_MODE === "1" ||
      !this.input.isTTY ||
      !this.output.isTTY;
    this.interactiveMode = !this.testMode;
    this.sessionState = createSessionStateFromCliOptions({
      workspaceRoot: this.params.workspaceRoot,
      provider: this.params.provider,
      modelName: this.params.modelName,
      approvalMode: this.params.approvalMode,
      verifyMode: this.params.verifyMode,
      agentMode: this.params.agentMode,
      maxSteps: this.params.maxSteps,
      focusPath: this.params.focusPath,
      disableFocusProjectBias: this.params.disableFocusProjectBias,
      disableDependencySymbolContext:
        this.params.disableDependencySymbolContext,
      refreshContext: this.params.refreshContext,
    });
    this.contextCompaction = params.contextCompaction;
    this.executor = createCliTaskExecutor(
      createCliTaskExecutorOptions({
        workspaceRoot: this.params.workspaceRoot,
        provider: this.params.provider,
        modelName: this.params.modelName,
        contextCompaction: this.contextCompaction,
      }),
    );
  }

  async run(): Promise<void> {
    this.closePromise = new Promise<void>((resolve) => {
      this.closeResolve = resolve;
    });

    this.prepareTerminal();
    this.paint();
    this.startInputLoop();

    try {
      await this.closePromise;
    } finally {
      this.restoreTerminal();
    }
  }

  private startInputLoop(): void {
    if (this.interactiveMode) {
      this.startRawInputLoop();
      return;
    }

    this.startLineInputLoop();
  }

  private startRawInputLoop(): void {
    if (typeof this.input.setRawMode === "function") {
      this.input.setRawMode(true);
      this.rawModeEnabled = true;
    }

    this.input.resume();
    this.input.on("data", this.handleRawInput);
  }

  private startLineInputLoop(): void {
    this.rl = createInterface({
      input: this.input,
      output: this.output,
      terminal: false,
    });
    this.rl.on("line", (line) => {
      void this.handleSubmittedLine(line);
    });
    this.rl.on("close", () => {
      void this.shutdown();
    });
    this.rl.setPrompt("");
    this.rl.prompt();
  }

  private readonly handleRawInput = (chunk: string | Buffer): void => {
    if (this.closed) {
      return;
    }

    this.rawInputBuffer +=
      typeof chunk === "string"
        ? chunk
        : this.rawInputDecoder.write(chunk);
    if (this.rawInputBuffer.length === 0) {
      return;
    }

    const parsed = consumeTuiRawInput(this.rawInputBuffer);
    this.rawInputBuffer = parsed.rest;
    for (const event of parsed.events) {
      this.dispatchRawInputEvent(event);
    }
  };

  private dispatchRawInputEvent(event: TuiRawInputEvent): void {
    if (this.closed) {
      return;
    }

    if (event.type === "mouseWheel") {
      this.handleMouseWheel(event);
      return;
    }

    if (event.type === "text") {
      if (this.busy) {
        return;
      }

      if (this.searchQuery && this.inputValue.length === 0 && event.value.length === 1) {
        if (event.value === "n") {
          this.jumpSearchMatch(1);
          return;
        }

        if (event.value === "N") {
          this.jumpSearchMatch(-1);
          return;
        }
      }

      this.insertText(event.value);
      return;
    }

    if (
      this.busy &&
      event.command !== "shutdown" &&
      event.command !== "repaint" &&
      event.command !== "toggle" &&
      event.command !== "detaildown" &&
      event.command !== "detailup" &&
      event.command !== "up" &&
      event.command !== "down" &&
      event.command !== "pageup" &&
      event.command !== "pagedown"
    ) {
      return;
    }

    switch (event.command) {
      case "shutdown":
        void this.shutdown();
        return;
      case "repaint":
        this.paint();
        return;
      case "toggle":
        this.toggleSelectedTurn();
        return;
      case "detaildown":
        this.scrollDetailByDelta(1);
        return;
      case "detailup":
        this.scrollDetailByDelta(-1);
        return;
      case "up":
        this.selectTurnByDelta(-1);
        return;
      case "down":
        this.selectTurnByDelta(1);
        return;
      case "pageup":
        this.pageScroll(-1);
        return;
      case "pagedown":
        this.pageScroll(1);
        return;
      case "submit":
        void this.handleSubmittedLine(this.inputValue);
        return;
      case "backspace":
        this.deleteBeforeCursor();
        return;
      case "delete":
        this.deleteAtCursor();
        return;
      case "left":
        this.moveCursor(-1);
        return;
      case "right":
        this.moveCursor(1);
        return;
      case "home":
        this.inputCursor = 0;
        this.paint();
        return;
      case "end":
        this.inputCursor = this.inputValue.length;
        this.paint();
        return;
      default:
        return;
    }
  }

  private readonly handleResize = (): void => {
    if (this.closed) {
      return;
    }

    this.paint();
  };

  private async handleSubmittedLine(line: string): Promise<void> {
    if (this.closed) {
      return;
    }

    this.rl?.pause();
    try {
      const trimmed = line.trim();
      this.inputValue = "";
      this.inputCursor = 0;

      if (!trimmed) {
        this.paint();
        return;
      }

      if (trimmed === "exit" || trimmed === "quit") {
        await this.shutdown();
        return;
      }

      if (this.searchQuery && (trimmed === "n" || trimmed === "N")) {
        this.jumpSearchMatch(trimmed === "n" ? 1 : -1);
        this.paint();
        return;
      }

      if (trimmed.toLowerCase() === "pageup") {
        this.pageScroll(-1);
        return;
      }

      if (trimmed.toLowerCase() === "pagedown") {
        this.pageScroll(1);
        return;
      }

      if (trimmed.startsWith("/")) {
        await this.handleSlashCommand(trimmed);
        this.paint();
        return;
      }

      if (this.viewMode === "replay") {
        this.statusMessage = "Replay mode is read-only. Use /replay live to return.";
        this.paint();
        return;
      }

      await this.handleTaskRun(trimmed);
      this.paint();
    } finally {
      if (this.rl && !this.closed) {
        this.rl.resume();
        this.resumePrompt();
      }
    }
  }

  private async handleSlashCommand(input: string): Promise<void> {
    const { command, argument } = parseSlashCommand(input);

    if (command === "search") {
      this.handleSearchCommand(argument);
      return;
    }

    if (command === "detail") {
      this.handleDetailCommand(argument);
      return;
    }

    if (command === "changes") {
      await this.handleChangesCommand(argument);
      return;
    }

    if (command === "review") {
      await this.handleReviewCommand(argument);
      return;
    }

    if (command === "undo") {
      await this.handleUndoCommand();
      return;
    }

    if (command === "redo") {
      await this.handleRedoCommand();
      return;
    }

    if (command === "sessions") {
      await this.handleSessionsCommand();
      return;
    }

    if (command === "replay") {
      await this.handleReplayCommand(argument);
      return;
    }

    if (this.viewMode === "replay") {
      if (command === "status" || command === "help") {
        const replayResult = executeSlashCommand(input, this.sessionState);
        if (replayResult.kind === "message") {
          const detailLines = createSlashDetailLines(
            command === "status"
              ? [
                  replayResult.output,
                  `View mode: ${this.viewMode}${this.replayLabel ? ` | ${this.replayLabel}` : ""}`,
                  `Selected turn: ${formatSelectedTurn(this.selectedTurnIndex, this.turns.length)}`,
                  `Search query: ${this.searchQuery || "(none)"}`,
                  `Search hits: ${this.searchMatches.length}`,
                  `Scroll offset: ${this.transcriptScrollOffset}`,
                  `Detail scroll: ${this.describeDetailViewport()}`,
                ].join("\n")
              : replayResult.output,
          );

          this.appendSystemTurn({
            title: `Replay slash: ${input}`,
            input,
            summary: firstLine(replayResult.output),
            detailLines,
            collapsed: false,
          }, { select: true, refreshSearch: false });
          this.statusMessage = firstLine(replayResult.output);
        }
      } else if (command === "sessions") {
        const entries = await listPersistedSessions(this.params.workspaceRoot);
        const summary =
          entries.length > 0
            ? `Loaded ${entries.length} saved sessions.`
            : "No saved sessions found.";
        this.appendSystemTurn({
          title: `Replay slash: ${input}`,
          input,
          summary,
          detailLines: createSessionCatalogLines(entries),
          collapsed: false,
        }, { select: true, refreshSearch: false });
        this.statusMessage = summary;
      } else {
        this.statusMessage = "Replay mode is read-only. Use /replay live to return.";
      }
      return;
    }

    const pendingState = { ...this.sessionState };
    const result = executeSlashCommand(input, pendingState);
    if (result.kind === "not-a-command") {
      this.statusMessage = "Not a slash command.";
      return;
    }

    if (result.rebuildExecutor) {
      try {
        this.executor = createCliTaskExecutor(
          createCliTaskExecutorOptions({
            workspaceRoot: this.params.workspaceRoot,
            provider: result.nextState.provider,
            modelName: result.nextState.modelName,
            contextCompaction: this.contextCompaction,
          }),
        );
        Object.assign(this.sessionState, result.nextState);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        const output = `${result.output}\nRebuild failed: ${detail}`;
        this.appendSystemTurn({
          title: `Slash: ${input}`,
          input,
          status: "failed",
          summary: firstLine(output),
          detailLines: createSlashDetailLines(output),
          errorMessage: detail,
          collapsed: false,
        });
        return;
      }
    } else {
      Object.assign(this.sessionState, result.nextState);
    }

    const detailLines = createSlashDetailLines(
      command === "status"
        ? [
            result.output,
            `View mode: ${this.viewMode}${this.replayLabel ? ` | ${this.replayLabel}` : ""}`,
            `Selected turn: ${formatSelectedTurn(this.selectedTurnIndex, this.turns.length)}`,
            `Search query: ${this.searchQuery || "(none)"}`,
            `Search hits: ${this.searchMatches.length}`,
            `Scroll offset: ${this.transcriptScrollOffset}`,
            `Detail scroll: ${this.describeDetailViewport()}`,
          ].join("\n")
        : result.output,
    );

    this.appendSystemTurn({
      title: `Slash: ${input}`,
      input,
      summary: firstLine(result.output),
      detailLines,
      collapsed: command !== "help" && command !== "status" && command !== "model",
    });
    this.statusMessage = firstLine(result.output);
  }

  private handleSearchCommand(query: string): void {
    this.searchQuery = query.trim();
    this.refreshSearchMatches();

    if (!this.searchQuery) {
      this.selectedSearchHitIndex = -1;
      this.statusMessage = "Search cleared.";
      return;
    }

    const summary =
      this.searchMatches.length > 0
        ? `Search "${this.searchQuery}" found ${this.searchMatches.length} matches.`
        : `Search "${this.searchQuery}" found no matches.`;

    if (this.searchMatches.length > 0) {
      this.selectedSearchHitIndex = 0;
      this.selectTurn(this.searchMatches[0]!.turnIndex);
      this.statusMessage = summary;
      if (this.viewMode === "live") {
        this.appendSystemTurn({
          title: `Search: ${this.searchQuery}`,
          input: `/search ${this.searchQuery}`,
          summary,
          detailLines: createSearchResultLines(this.searchQuery, this.searchMatches, this.turns),
          collapsed: false,
        }, { select: false, refreshSearch: false });
      }
      return;
    }

    this.selectedSearchHitIndex = -1;
    this.statusMessage = summary;
    if (this.viewMode === "live") {
      this.appendSystemTurn({
        title: `Search: ${this.searchQuery}`,
        input: `/search ${this.searchQuery}`,
        summary,
        detailLines: createSearchResultLines(this.searchQuery, this.searchMatches, this.turns),
        collapsed: false,
      }, { select: this.searchMatches.length === 0, refreshSearch: false });
    }
  }

  private async handleSessionsCommand(): Promise<void> {
    const entries = await listPersistedSessions(this.params.workspaceRoot);
    this.statusMessage =
      entries.length > 0
        ? `Loaded ${entries.length} saved sessions.`
        : "No saved sessions found.";
    this.appendSystemTurn({
      title: this.viewMode === "replay" ? "Replay slash: /sessions" : "Sessions",
      input: "/sessions",
      summary: this.statusMessage,
      detailLines: createSessionCatalogLines(entries),
      collapsed: false,
    }, { select: true, refreshSearch: false });
  }

  private async handleChangesCommand(argument: string): Promise<void> {
    const context = this.resolveChangeLedgerContext(argument);
    if (!context) {
      this.statusMessage = "No change ledger is available for the current turn.";
      return;
    }

    const summary =
      context.ledger.entries.length > 0
        ? `Loaded ${context.ledger.entries.length} change ledger entries.`
        : "No change ledger entries were recorded.";
    if (context.entry) {
      this.selectedChangeEntryId = context.entry.id;
    }

    const detailLines: string[] = [...renderChangeLedgerLines(context.ledger)];
    if (context.entry) {
      detailLines.push("");
      detailLines.push(...renderChangeLedgerEntryDetailLines(context.ledger, context.entry));
    }

    this.appendSystemTurn({
      title: this.viewMode === "replay" ? "Replay changes" : "Changes",
      input: argument.trim().length > 0 ? `/changes ${argument.trim()}` : "/changes",
      summary,
      detailLines,
      collapsed: false,
    }, { select: true, refreshSearch: false });
    this.statusMessage = summary;
  }

  private async handleReviewCommand(argument: string): Promise<void> {
    const trimmed = argument.trim();
    const lower = trimmed.toLowerCase();
    if (lower.startsWith("accept")) {
      const selector = trimmed.slice("accept".length).trim();
      await this.acceptChangeLedgerEntry(selector);
      return;
    }

    const context = this.resolveChangeLedgerContext(trimmed);
    if (!context) {
      this.statusMessage = "No change ledger is available for the current turn.";
      return;
    }

    const entry = context.entry
      ?? findLatestReviewableChangeLedgerEntry(context.ledger)
      ?? context.ledger.entries.at(-1)
      ?? null;
    if (!entry) {
      this.statusMessage = "No change ledger entries were recorded.";
      return;
    }

    this.selectedChangeEntryId = entry.id;
    const detailLines: string[] = [...renderChangeLedgerEntryDetailLines(context.ledger, entry)];
    this.appendSystemTurn({
      title: this.viewMode === "replay" ? "Replay review" : "Review",
      input: trimmed.length > 0 ? `/review ${trimmed}` : "/review",
      summary: entry.summary,
      detailLines,
      collapsed: false,
    }, { select: true, refreshSearch: false });
    this.statusMessage = entry.summary;
  }

  private async acceptChangeLedgerEntry(selector: string): Promise<void> {
    if (this.viewMode === "replay") {
      this.statusMessage = "Replay mode is read-only. Use /replay live to return.";
      return;
    }

    const context = this.resolveChangeLedgerContext(selector);
    if (!context || !context.turn.sessionPath) {
      this.statusMessage = "No change ledger is available for the current turn.";
      return;
    }

    const entry = context.entry
      ?? findLatestReviewableChangeLedgerEntry(context.ledger)
      ?? context.ledger.entries.at(-1)
      ?? null;
    if (!entry) {
      this.statusMessage = "No change ledger entries were recorded.";
      return;
    }

    const acceptance = acceptLedgerReviewEntry(context.ledger, entry.id);
    if (!acceptance) {
      this.statusMessage = `Could not resolve change ledger entry ${entry.id}.`;
      return;
    }

    if (acceptance.kind === "blocked") {
      this.appendSystemTurn({
        title: "Review blocked",
        input: selector.trim().length > 0 ? `/review accept ${selector.trim()}` : "/review accept",
        status: "blocked",
        summary: acceptance.reason,
        detailLines: [
          ...renderChangeLedgerEntryDetailLines(context.ledger, acceptance.entry),
          "",
          acceptance.reason,
          ...acceptance.details,
        ],
        collapsed: false,
      }, { select: true, refreshSearch: false });
      this.statusMessage = acceptance.reason;
      return;
    }

    context.turn.changeLedger = acceptance.ledger;
    this.selectedChangeEntryId = acceptance.entry.id;
    await updatePersistedSessionChangeLedger(context.turn.sessionPath, acceptance.ledger);

    this.appendSystemTurn({
      title: "Review accepted",
      input: selector.trim().length > 0 ? `/review accept ${selector.trim()}` : "/review accept",
      summary: `Accepted ${acceptance.entry.title}.`,
      detailLines: [
        ...renderChangeLedgerEntryDetailLines(acceptance.ledger, acceptance.entry),
        "",
        "Accepted change review.",
      ],
      collapsed: false,
    }, { select: true, refreshSearch: false });
    this.statusMessage = `Accepted ${acceptance.entry.title}.`;
  }

  private async handleUndoCommand(): Promise<void> {
    if (this.viewMode === "replay") {
      this.statusMessage = "Replay mode is read-only. Use /replay live to return.";
      return;
    }

    const context = this.resolveChangeLedgerContext("");
    if (!context || !context.turn.sessionPath) {
      this.statusMessage = "No change ledger is available for undo.";
      return;
    }

    const result = await undoLatestChangeLedgerEntry({
      ledger: context.ledger,
      workspaceRoot: this.params.workspaceRoot,
    });
    if (!result) {
      this.statusMessage = "No reversible changes are available to undo.";
      return;
    }

    if (result.kind === "blocked") {
      this.selectedChangeEntryId = result.entry.id;
      this.appendSystemTurn({
        title: "Undo blocked",
        input: "/undo",
        status: "blocked",
        summary: result.reason,
        detailLines: [
          ...renderChangeLedgerEntryDetailLines(context.ledger, result.entry),
          "",
          result.reason,
          ...result.details,
        ],
        collapsed: false,
      }, { select: true, refreshSearch: false });
      this.statusMessage = result.reason;
      return;
    }

    context.turn.changeLedger = result.ledger;
    this.selectedChangeEntryId = result.entry.id;
    await updatePersistedSessionChangeLedger(context.turn.sessionPath, result.ledger);
    this.priorEvents = buildPriorEventsAfterWorkspaceMutation({
      priorEvents: this.priorEvents,
      action: "undo",
      entryTitle: result.entry.title,
    });

    this.appendSystemTurn({
      title: "Undo",
      input: "/undo",
      summary: `Reverted ${result.entry.title}.`,
      detailLines: [
        ...renderChangeLedgerEntryDetailLines(result.ledger, result.entry),
        "",
        "Undo applied to the workspace.",
      ],
      collapsed: false,
    }, { select: true, refreshSearch: false });
    this.statusMessage = `Reverted ${result.entry.title}.`;
  }

  private async handleRedoCommand(): Promise<void> {
    if (this.viewMode === "replay") {
      this.statusMessage = "Replay mode is read-only. Use /replay live to return.";
      return;
    }

    const context = this.resolveChangeLedgerContext("");
    if (!context || !context.turn.sessionPath) {
      this.statusMessage = "No change ledger is available for redo.";
      return;
    }

    const result = await redoNextChangeLedgerEntry({
      ledger: context.ledger,
      workspaceRoot: this.params.workspaceRoot,
    });
    if (!result) {
      this.statusMessage = "No reverted changes are available to redo.";
      return;
    }

    if (result.kind === "blocked") {
      this.selectedChangeEntryId = result.entry.id;
      this.appendSystemTurn({
        title: "Redo blocked",
        input: "/redo",
        status: "blocked",
        summary: result.reason,
        detailLines: [
          ...renderChangeLedgerEntryDetailLines(context.ledger, result.entry),
          "",
          result.reason,
          ...result.details,
        ],
        collapsed: false,
      }, { select: true, refreshSearch: false });
      this.statusMessage = result.reason;
      return;
    }

    context.turn.changeLedger = result.ledger;
    this.selectedChangeEntryId = result.entry.id;
    await updatePersistedSessionChangeLedger(context.turn.sessionPath, result.ledger);
    this.priorEvents = buildPriorEventsAfterWorkspaceMutation({
      priorEvents: this.priorEvents,
      action: "redo",
      entryTitle: result.entry.title,
    });

    this.appendSystemTurn({
      title: "Redo",
      input: "/redo",
      summary: `Reapplied ${result.entry.title}.`,
      detailLines: [
        ...renderChangeLedgerEntryDetailLines(result.ledger, result.entry),
        "",
        "Redo applied to the workspace.",
      ],
      collapsed: false,
    }, { select: true, refreshSearch: false });
    this.statusMessage = `Reapplied ${result.entry.title}.`;
  }

  private resolveChangeLedgerContext(
    selector: string,
  ): { turn: TuiTurn; ledger: PersistedChangeLedger; entry: ChangeLedgerEntry | null } | null {
    const turn = this.getActiveChangeLedgerTurn();
    if (!turn?.changeLedger || turn.changeLedger.entries.length === 0) {
      return null;
    }

    const ledger = turn.changeLedger;
    const entry = findChangeLedgerEntryBySelector(
      ledger,
      selector,
      this.selectedChangeEntryId,
    );
    return {
      turn,
      ledger,
      entry,
    };
  }

  private getActiveChangeLedgerTurn(): TuiTurn | null {
    const selectedTurn = this.turns[this.selectedTurnIndex];
    if (selectedTurn?.changeLedger && selectedTurn.changeLedger.entries.length > 0) {
      return selectedTurn;
    }

    for (let index = this.selectedTurnIndex; index >= 0; index -= 1) {
      const turn = this.turns[index];
      if (turn?.changeLedger && turn.changeLedger.entries.length > 0) {
        return turn;
      }
    }

    for (let index = this.turns.length - 1; index >= 0; index -= 1) {
      const turn = this.turns[index];
      if (turn?.changeLedger && turn.changeLedger.entries.length > 0) {
        return turn;
      }
    }

    return null;
  }

  private getSelectedChangeLedgerEntryForTurn(turn: TuiTurn): ChangeLedgerEntry | null {
    if (!turn.changeLedger || turn.changeLedger.entries.length === 0) {
      return null;
    }

    const explicitEntry = this.selectedChangeEntryId
      ? findChangeLedgerEntryBySelector(turn.changeLedger, this.selectedChangeEntryId)
      : null;
    return explicitEntry
      ?? findLatestReviewableChangeLedgerEntry(turn.changeLedger)
      ?? turn.changeLedger.entries.at(-1)
      ?? null;
  }

  private async handleReplayCommand(selector: string): Promise<void> {
    const normalizedSelector = selector.trim();
    if (normalizedSelector === "live") {
      this.restoreLiveView();
      return;
    }

    const loaded = await loadPersistedSessionBySelector(
      this.params.workspaceRoot,
      normalizedSelector || "latest",
    );
    if (!loaded) {
      this.statusMessage = `Could not load replay session for selector "${normalizedSelector || "latest"}".`;
      return;
    }

    if (this.viewMode === "live") {
      this.savedLiveUiState = {
        selectedTurnIndex: this.selectedTurnIndex,
        transcriptScrollOffset: this.transcriptScrollOffset,
        detailScrollOffset: this.detailScrollOffset,
        searchQuery: this.searchQuery,
        selectedSearchHitIndex: this.selectedSearchHitIndex,
        selectedChangeEntryId: this.selectedChangeEntryId,
        statusMessage: this.statusMessage,
        provider: this.sessionState.provider,
        modelName: this.sessionState.modelName,
        resolvedModelName: this.sessionState.resolvedModelName,
        approvalMode: this.sessionState.approvalMode,
        verifyMode: this.sessionState.verifyMode,
        agentMode: this.sessionState.agentMode,
        maxSteps: this.sessionState.maxSteps,
        focusPath: this.sessionState.focusPath,
        refreshContext: this.sessionState.refreshContext,
      };
    }

    const model = buildTaskRunReportModel(loaded.snapshot);
    const replayLedger = model.changeLedger ?? createEmptyChangeLedger();
    this.turns = [
      createReplayTurn(loaded.entry, model, loaded.snapshot.events),
    ];
    this.viewMode = "replay";
    this.replayLabel = `${loaded.entry.sessionId} | ${loaded.entry.savedAt}`;
    this.selectedTurnIndex = 0;
    this.transcriptScrollOffset = 0;
    this.detailScrollOffset = 0;
    this.searchQuery = "";
    this.searchMatches = [];
    this.selectedSearchHitIndex = -1;
    this.selectedChangeEntryId =
      findLatestReviewableChangeLedgerEntry(replayLedger)?.id ??
      replayLedger.entries.at(-1)?.id ??
      null;
    this.statusMessage = `Loaded replay session ${loaded.entry.sessionId}.`;
  }

  private restoreLiveView(): void {
    if (this.viewMode === "live") {
      this.statusMessage = "Already in the live session view.";
      return;
    }

    const snapshot = this.savedLiveUiState;
    this.turns = this.liveTurns;
    this.viewMode = "live";
    this.replayLabel = null;
    this.selectedTurnIndex = snapshot?.selectedTurnIndex ?? this.liveTurns.length - 1;
    this.transcriptScrollOffset = snapshot?.transcriptScrollOffset ?? 0;
    this.detailScrollOffset = snapshot?.detailScrollOffset ?? 0;
    this.searchQuery = snapshot?.searchQuery ?? "";
    this.selectedSearchHitIndex = snapshot?.selectedSearchHitIndex ?? -1;
    this.selectedChangeEntryId = snapshot?.selectedChangeEntryId ?? this.selectedChangeEntryId;
    this.statusMessage = "Returned to the live session view.";
    if (snapshot) {
      this.sessionState.provider = snapshot.provider;
      this.sessionState.modelName = snapshot.modelName;
      this.sessionState.resolvedModelName = snapshot.resolvedModelName;
      this.sessionState.approvalMode = snapshot.approvalMode;
      this.sessionState.verifyMode = snapshot.verifyMode;
      this.sessionState.agentMode = snapshot.agentMode;
      this.sessionState.maxSteps = snapshot.maxSteps;
      this.sessionState.focusPath = snapshot.focusPath;
      this.sessionState.disableFocusProjectBias = snapshot.disableFocusProjectBias;
      this.sessionState.disableDependencySymbolContext =
        snapshot.disableDependencySymbolContext;
      this.sessionState.refreshContext = snapshot.refreshContext;
      this.executor = createCliTaskExecutor(
        createCliTaskExecutorOptions({
          workspaceRoot: this.params.workspaceRoot,
          provider: this.sessionState.provider,
          modelName: this.sessionState.modelName,
          contextCompaction: this.contextCompaction,
        }),
      );
    }
    this.refreshSearchMatches();
  }

  private async handleTaskRun(task: string): Promise<void> {
    const turn = this.appendTurn({
      kind: "task",
      title: `Task: ${task}`,
      input: task,
      summary: "Submitting task.",
      status: "pending",
      collapsed: true,
      detailLines: [`Task: ${task}`],
      changeLedger: createEmptyChangeLedger(),
      events: [],
    });

    this.busy = true;
    this.taskRunStatus = "running_agent";
    this.taskRunDetail = "Executing task through the coding agent loop.";
    this.statusMessage = `Running task: ${task}`;
    this.paint();

    try {
      const result = await this.executor.executeTask(
        createTaskCommandRequest({
          task,
          workspaceRoot: this.params.workspaceRoot,
          provider: this.sessionState.provider,
          modelName: this.sessionState.modelName,
          approvalMode: this.sessionState.approvalMode,
          verifyMode: this.sessionState.verifyMode,
          agentMode: this.sessionState.agentMode,
          maxSteps: this.sessionState.maxSteps,
          focusPath: this.sessionState.focusPath,
          disableFocusProjectBias: this.sessionState.disableFocusProjectBias,
          disableDependencySymbolContext:
            this.sessionState.disableDependencySymbolContext,
          refreshContext: this.sessionState.refreshContext,
          priorEvents: this.priorEvents,
          onEvent: (event) => {
            turn.events.push(event);
            if (event.changeLedgerEntry) {
              turn.changeLedger = appendChangeLedgerEntry(
                turn.changeLedger,
                event.changeLedgerEntry,
              );
              if (event.changeLedgerEntry.kind !== "verification") {
                this.selectedChangeEntryId = event.changeLedgerEntry.id;
              }
            }
            turn.summary = summarizeEvent(event);
            turn.updatedAt = nowIso();
            turn.detailLines.push(...createTurnDetailLinesFromEvents([event]));
            this.paint();
          },
          onStatusChange: (record) => {
            this.handleTaskStatusChange(turn, record);
          },
        }),
      );

      turn.status = result.status;
      turn.summary = result.finalSummary;
      turn.sessionPath = result.sessionPath;
      turn.updatedAt = nowIso();
      turn.detailLines = [
        `Task: ${task}`,
        `Task status: ${result.status}`,
        `Final summary: ${result.finalSummary}`,
        `Session saved to ${result.sessionPath}`,
        ...turn.detailLines,
      ];
      turn.changeLedger = cloneChangeLedger(result.changeLedger ?? turn.changeLedger);
      this.selectedChangeEntryId =
        findLatestReviewableChangeLedgerEntry(turn.changeLedger)?.id ??
        turn.changeLedger.entries.at(-1)?.id ??
        this.selectedChangeEntryId;
      this.priorEvents = result.events.slice();
      this.taskRunStatus = result.status;
      this.taskRunDetail = result.finalSummary;
      this.statusMessage = `Task finished with status ${result.status}.`;
      this.selectTurn(this.turns.length - 1);
      this.refreshSearchMatches();
    } catch (error) {
      if (isTaskRunFailureError(error)) {
        const failureTurnIndex = this.turns.indexOf(turn);
        turn.status = "failed";
        turn.errorMessage = error.message;
        turn.summary = error.message.split(/\r?\n/)[0] ?? "Task failed.";
        turn.sessionPath = error.sessionPath;
        turn.updatedAt = nowIso();
        turn.detailLines = [
          `Task: ${task}`,
          `Task status: failed`,
          `Error: ${error.message}`,
          `Session saved to ${error.sessionPath}`,
          ...turn.detailLines,
        ];
        const loadedSession = await loadPersistedSessionBySelector(
          this.params.workspaceRoot,
          error.sessionPath,
        );
        turn.changeLedger = cloneChangeLedger(
          loadedSession?.snapshot.taskRun?.changeLedger ?? turn.changeLedger,
        );
        this.selectedChangeEntryId =
          findLatestReviewableChangeLedgerEntry(turn.changeLedger)?.id ??
          turn.changeLedger.entries.at(-1)?.id ??
          this.selectedChangeEntryId;
        this.priorEvents = [];
        this.taskRunStatus = "failed";
        this.taskRunDetail = error.message;
        this.statusMessage = "Task failed. Live run history was reset for the next turn.";
        this.appendSystemTurn({
          title: "Run history reset",
          input: task,
          summary: "Chat session event history reset after failed turn.",
          detailLines: ["Chat session event history reset after failed turn."],
          collapsed: false,
        }, { select: false });
        this.selectTurn(failureTurnIndex);
        this.refreshSearchMatches();
      } else {
        throw error;
      }
    } finally {
      this.busy = false;
    }
  }

  private handleTaskStatusChange(turn: TuiTurn, record: TaskRunStatusRecord): void {
    this.taskRunStatus = record.status;
    this.taskRunDetail = record.detail ?? "";
    turn.status = record.status;
    turn.updatedAt = nowIso();
    turn.detailLines.push(
      `${record.timestamp} | status | ${record.status}${record.detail ? ` | ${record.detail}` : ""}`,
    );
    this.paint();
  }

  private appendTurn(params: Omit<TuiTurn, "id" | "createdAt" | "updatedAt">): TuiTurn {
    const turn: TuiTurn = {
      id: `turn-${this.turns.length + 1}`,
      createdAt: nowIso(),
      updatedAt: nowIso(),
      ...params,
    };

    this.turns.push(turn);
    this.selectTurn(this.turns.length - 1);
    return turn;
  }

  private appendSystemTurn(
    params: {
      title: string;
      input: string;
      summary: string;
      detailLines: string[];
      status?: TuiTurn["status"];
      errorMessage?: string;
      collapsed?: boolean;
    },
    options: { select?: boolean; refreshSearch?: boolean } = {},
  ): void {
    const turn: TuiTurn = {
      id: `turn-${this.turns.length + 1}`,
      kind: "system",
      title: params.title,
      input: params.input,
      summary: params.summary,
      status: params.status ?? "completed",
      collapsed: params.collapsed ?? true,
      createdAt: nowIso(),
      updatedAt: nowIso(),
      detailLines: params.detailLines,
      errorMessage: params.errorMessage,
      events: [],
    };

    this.turns.push(turn);
    if (options.select ?? true) {
      this.selectTurn(this.turns.length - 1);
    }
    if (options.refreshSearch ?? true) {
      this.refreshSearchMatches();
    }
  }

  private selectTurn(index: number): void {
    if (this.selectedTurnIndex !== index) {
      this.detailScrollOffset = 0;
    }
    this.selectedTurnIndex = index;
    this.ensureSelectedTurnVisible();
  }

  private selectTurnByDelta(delta: number): void {
    const nextIndex = selectTurnIndexByDelta({
      turnCount: this.turns.length,
      selectedTurnIndex: this.selectedTurnIndex,
      delta,
    });
    if (nextIndex < 0) {
      return;
    }

    this.selectTurn(nextIndex);
    this.paint();
  }

  private pageNavigate(delta: number): void {
    const nextIndex = selectTurnIndexByPage({
      turnCount: this.turns.length,
      selectedTurnIndex: this.selectedTurnIndex,
      transcriptHeight: this.getLayoutMetrics().transcriptHeight,
      delta,
    });
    if (nextIndex < 0) {
      return;
    }

    this.selectTurn(nextIndex);
    this.paint();
  }

  private pageScroll(delta: number): void {
    const detailViewport = this.getDetailViewport();
    if (detailViewport.canScroll) {
      const canScrollUp = detailViewport.scrollOffset > 0;
      const canScrollDown = detailViewport.visibleEnd < detailViewport.totalLines;
      if ((delta < 0 && canScrollUp) || (delta > 0 && canScrollDown)) {
        this.scrollDetailByPage(delta);
        return;
      }
    }

    this.pageNavigate(delta);
  }

  private handleMouseWheel(event: Extract<TuiRawInputEvent, { type: "mouseWheel" }>): void {
    const layout = this.getLayoutMetrics();
    const zone = resolveTuiMouseZone({
      layout,
      hasStatusMessage: !!this.statusMessage,
      row: event.row,
    });

    switch (zone) {
      case "detail":
        this.handleDetailPaneWheel(event.delta);
        return;
      case "transcript":
        this.handleTranscriptPaneWheel(event.delta);
        return;
      default:
        return;
    }
  }

  private handleDetailPaneWheel(delta: number): void {
    const viewport = this.getDetailViewport();
    if (!viewport.canScroll) {
      return;
    }

    this.scrollDetailByDelta(delta * 3);
  }

  private handleTranscriptPaneWheel(delta: number): void {
    this.selectTurnByDelta(delta);
  }

  private jumpSearchMatch(delta: number): void {
    if (this.searchMatches.length === 0) {
      this.statusMessage = "No active search matches.";
      this.paint();
      return;
    }

    const currentIndex = this.selectedSearchHitIndex < 0 ? 0 : this.selectedSearchHitIndex;
    const nextIndex = clamp(currentIndex + delta, 0, this.searchMatches.length - 1);
    this.selectedSearchHitIndex = nextIndex;
    this.selectTurn(this.searchMatches[nextIndex]!.turnIndex);
    this.statusMessage = `Search hit ${nextIndex + 1}/${this.searchMatches.length} for "${this.searchQuery}".`;
    this.paint();
  }

  private toggleSelectedTurn(): void {
    const turn = this.turns[this.selectedTurnIndex];
    if (!turn) {
      return;
    }

    const nextCollapsed = toggleTurnCollapsed(this.turns, this.selectedTurnIndex);
    if (nextCollapsed === null) {
      return;
    }
    turn.collapsed = nextCollapsed;
    this.detailScrollOffset = 0;
    turn.updatedAt = nowIso();
    this.statusMessage = nextCollapsed
      ? "Execution details collapsed. Mouse wheel and PageUp/PageDown still scroll the summary pane."
      : this.describeDetailViewport();
    this.paint();
  }

  private insertText(value: string): void {
    if (this.busy || value.length === 0) {
      return;
    }

    this.inputValue =
      this.inputValue.slice(0, this.inputCursor) +
      value +
      this.inputValue.slice(this.inputCursor);
    this.inputCursor += value.length;
    this.paint();
  }

  private deleteBeforeCursor(): void {
    if (this.busy || this.inputCursor <= 0) {
      return;
    }

    this.inputValue =
      this.inputValue.slice(0, this.inputCursor - 1) +
      this.inputValue.slice(this.inputCursor);
    this.inputCursor -= 1;
    this.paint();
  }

  private deleteAtCursor(): void {
    if (this.busy || this.inputCursor >= this.inputValue.length) {
      return;
    }

    this.inputValue =
      this.inputValue.slice(0, this.inputCursor) +
      this.inputValue.slice(this.inputCursor + 1);
    this.paint();
  }

  private moveCursor(delta: number): void {
    if (this.busy) {
      return;
    }

    this.inputCursor = clamp(this.inputCursor + delta, 0, this.inputValue.length);
    this.paint();
  }

  private async shutdown(): Promise<void> {
    if (this.closed) {
      return;
    }

    this.closed = true;
    this.paint();
    this.cleanupInput();
    this.resolveClosed();
  }

  private prepareTerminal(): void {
    if (!this.interactiveMode) {
      return;
    }

    this.output.on("resize", this.handleResize);
    this.output.write("\x1b[?1049h\x1b[?1000h\x1b[?1006h\x1b[?25l");
  }

  private restoreTerminal(): void {
    this.cleanupInput();
    this.output.removeListener("resize", this.handleResize);
    if (this.interactiveMode) {
      this.output.write("\x1b[?1000l\x1b[?1006l\x1b[?25h\x1b[?1049l");
    }
  }

  private cleanupInput(): void {
    if (this.rl) {
      this.rl.removeAllListeners();
      this.rl.close();
      this.rl = null;
    }

    this.input.removeListener("data", this.handleRawInput);
    this.input.pause();
    if (this.rawModeEnabled && typeof this.input.setRawMode === "function") {
      this.input.setRawMode(false);
      this.rawModeEnabled = false;
    }
    this.rawInputBuffer = "";
    this.rawInputDecoder.end();
  }

  private resumePrompt(): void {
    if (this.rl) {
      this.rl.prompt(true);
    }
  }

  private resolveClosed(): void {
    if (this.closeResolve) {
      this.closeResolve();
      this.closeResolve = () => {};
    }
  }

  private paint(): void {
    const layout = this.getLayoutMetrics();
    this.ensureSelectedTurnVisible(layout.transcriptHeight);
    this.refreshDetailPanel();
    this.synchronizeDetailViewport(layout);
    const frame = renderTuiFrame(this.getViewState(layout));
    if (this.interactiveMode) {
      this.output.write("\x1b[H\x1b[2J");
      this.output.write(frame);
      return;
    }

    this.output.write(`${frame}\n`);
  }

  private refreshSearchMatches(): void {
    if (!this.searchQuery) {
      this.searchMatches = [];
      this.selectedSearchHitIndex = -1;
      return;
    }

    this.searchMatches = buildSearchMatches(this.turns, this.searchQuery);
    if (this.searchMatches.length === 0) {
      this.selectedSearchHitIndex = -1;
      return;
    }

    this.selectedSearchHitIndex = clamp(
      this.selectedSearchHitIndex < 0 ? 0 : this.selectedSearchHitIndex,
      0,
      this.searchMatches.length - 1,
    );
  }

  private ensureSelectedTurnVisible(transcriptHeight = this.getLayoutMetrics().transcriptHeight): void {
    const nextState = ensureVisibleTurnSelection({
      turnCount: this.turns.length,
      selectedTurnIndex: this.selectedTurnIndex,
      transcriptScrollOffset: this.transcriptScrollOffset,
      transcriptHeight,
    });
    this.selectedTurnIndex = nextState.selectedTurnIndex;
    this.transcriptScrollOffset = nextState.transcriptScrollOffset;
  }

  private refreshDetailPanel(): void {
    const turn = this.turns[this.selectedTurnIndex] ?? null;
    if (!turn) {
      this.detailTitle = this.viewMode === "replay" ? "Replay" : "Detail";
      this.detailLines = ["(no turn selected)"];
      return;
    }

    this.detailTitle = `${turn.kind} | ${turn.status} | ${turn.title}`;
    const lines: string[] = [];

    if (this.viewMode === "replay" && this.replayLabel) {
      lines.push(`Replay session: ${this.replayLabel}`);
      lines.push("Replay mode is read-only.");
    }

    lines.push("Summary:");
    lines.push(...splitDetailTextBlock(turn.summary));

    if (turn.changeLedger && turn.changeLedger.entries.length > 0) {
      lines.push(`Change ledger entries: ${turn.changeLedger.entries.length}`);
      if (!turn.collapsed) {
        const activeChangeEntry = this.getSelectedChangeLedgerEntryForTurn(turn);
        if (activeChangeEntry) {
          lines.push(`Change selection: ${activeChangeEntry.id}`);
          lines.push(
            ...renderChangeLedgerEntryDetailLines(turn.changeLedger, activeChangeEntry),
          );
        }
      }
    }

    if (this.searchQuery) {
      lines.push(`Search query: ${this.searchQuery}`);
      lines.push(`Search hits: ${this.searchMatches.length}`);
      const activeMatch = this.getSelectedSearchMatchForTurn(turn);
      if (activeMatch) {
        lines.push(`Search hit: ${this.selectedSearchHitIndex + 1}/${this.searchMatches.length}`);
        lines.push(`Match: ${activeMatch.snippet}`);
        for (const contextLine of extractSearchContextLines(turn, activeMatch)) {
          lines.push(contextLine);
        }
      }
    }

    if (turn.collapsed) {
      lines.push("Process hidden. Mouse wheel or PageUp/PageDown scroll this pane; Ctrl+T expands execution details.");
      if (turn.sessionPath) {
        lines.push(`Session: ${turn.sessionPath}`);
      }
      if (turn.errorMessage) {
        lines.push(`Error: ${turn.errorMessage}`);
      }
    } else {
      lines.push("Execution details:");
      lines.push(...turn.detailLines);
      lines.push("");
      lines.push("Metadata:");
      lines.push(`Input: ${turn.input}`);
      lines.push(`Created: ${turn.createdAt}`);
      lines.push(`Updated: ${turn.updatedAt}`);
      if (turn.sessionPath) {
        lines.push(`Session: ${turn.sessionPath}`);
      }
      if (turn.errorMessage) {
        lines.push(`Error: ${turn.errorMessage}`);
      }
    }

    this.detailLines = lines;
  }

  private handleDetailCommand(argument: string): void {
    const tokens = argument
      .split(/\s+/)
      .map((token) => token.trim().toLowerCase())
      .filter((token) => token.length > 0);
    const action = tokens[0] ?? "status";
    const count = parsePositiveDetailCount(tokens[1]);

    switch (action) {
      case "status":
        this.statusMessage = this.describeDetailViewport();
        return;
      case "up":
        this.scrollDetailByDelta(-(count ?? 1));
        return;
      case "down":
        this.scrollDetailByDelta(count ?? 1);
        return;
      case "pageup":
        this.scrollDetailByPage(-1);
        return;
      case "pagedown":
        this.scrollDetailByPage(1);
        return;
      case "top":
        this.scrollDetailToOffset(0);
        return;
      case "bottom":
        this.scrollDetailToOffset(Number.MAX_SAFE_INTEGER);
        return;
      default:
        this.statusMessage =
          "Detail command: /detail <status|up|down|pageup|pagedown|top|bottom> [count]";
    }
  }

  private getSelectedSearchMatchForTurn(turn: TuiTurn): SearchMatch | null {
    const activeMatch =
      this.selectedSearchHitIndex >= 0
        ? this.searchMatches[this.selectedSearchHitIndex] ?? null
        : null;
    if (!activeMatch) {
      return null;
    }

    const turnIndex = this.turns.indexOf(turn);
    return activeMatch.turnIndex === turnIndex ? activeMatch : null;
  }

  private getViewState(layout: TuiLayoutMetrics): TuiViewState {
    return {
      workspaceRoot: this.params.workspaceRoot,
      provider: this.sessionState.provider,
      modelName:
        this.sessionState.resolvedModelName ??
        this.sessionState.modelName ??
        null,
      agentMode: this.sessionState.agentMode,
      approvalMode: this.sessionState.approvalMode,
      verifyMode: this.sessionState.verifyMode,
      maxSteps: this.sessionState.maxSteps,
      focusPath: this.sessionState.focusPath,
      disableFocusProjectBias: this.sessionState.disableFocusProjectBias,
      disableDependencySymbolContext:
        this.sessionState.disableDependencySymbolContext,
      refreshContext: this.sessionState.refreshContext,
      taskRunStatus: this.taskRunStatus,
      taskRunDetail: this.taskRunDetail,
      busy: this.busy,
      inputValue: this.inputValue,
      inputCursor: this.inputCursor,
      transcriptScrollOffset: this.transcriptScrollOffset,
      detailScrollOffset: this.detailScrollOffset,
      searchQuery: this.searchQuery,
      searchHitCount: this.searchMatches.length,
      selectedSearchHitIndex:
        this.selectedSearchHitIndex >= 0
          ? this.searchMatches[this.selectedSearchHitIndex]?.turnIndex ?? -1
          : -1,
      viewMode: this.viewMode,
      replayLabel: this.replayLabel,
      detailTitle: this.detailTitle,
      detailLines: this.detailLines,
      statusMessage: this.statusMessage,
      turns: this.turns,
      selectedTurnIndex: this.selectedTurnIndex,
      testMode: this.testMode,
      width: layout.width,
      height: layout.height,
    };
  }

  private getLayoutMetrics(): TuiLayoutMetrics {
    return resolveTuiLayoutMetrics({
      width: readSizeValue(
        process.env.AUTO_CODE_TUI_WIDTH,
        this.output.columns ?? 0,
        100,
      ),
      height: readSizeValue(
        process.env.AUTO_CODE_TUI_HEIGHT,
        this.output.rows ?? 0,
        32,
      ),
      hasStatusMessage: !!this.statusMessage,
    });
  }

  private scrollDetailByDelta(delta: number): void {
    this.scrollDetailToOffset(this.detailScrollOffset + delta);
  }

  private scrollDetailByPage(delta: number): void {
    const layout = this.getLayoutMetrics();
    const pageSize = Math.max(1, layout.detailHeight - 1);
    this.scrollDetailToOffset(this.detailScrollOffset + delta * pageSize);
  }

  private scrollDetailToOffset(nextOffset: number): void {
    const viewport = this.getDetailViewport(nextOffset);
    this.detailScrollOffset = viewport.scrollOffset;
    this.statusMessage = describeDetailViewport(viewport);
    this.paint();
  }

  private synchronizeDetailViewport(layout: TuiLayoutMetrics): void {
    const viewport = createDetailViewport({
      lines: this.detailLines,
      width: layout.width,
      maxLines: layout.detailHeight,
      scrollOffset: this.detailScrollOffset,
    });
    this.detailScrollOffset = viewport.scrollOffset;
  }

  private describeDetailViewport(): string {
    const viewport = this.getDetailViewport();
    this.detailScrollOffset = viewport.scrollOffset;
    return describeDetailViewport(viewport);
  }

  private getDetailViewport(scrollOffset = this.detailScrollOffset) {
    const layout = this.getLayoutMetrics();
    this.refreshDetailPanel();
    return createDetailViewport({
      lines: this.detailLines,
      width: layout.width,
      maxLines: layout.detailHeight,
      scrollOffset,
    });
  }
}

function parseSlashCommand(input: string): { command: string; argument: string } {
  const trimmed = input.trim();
  const [commandToken, ...argTokens] = trimmed.slice(1).split(/\s+/);
  return {
    command: (commandToken ?? "").trim().toLowerCase(),
    argument: argTokens.join(" ").trim(),
  };
}

function createReplayTurn(
  entry: PersistedSessionCatalogEntry,
  model: ReturnType<typeof buildTaskRunReportModel>,
  events: readonly import("../sessionStore.js").SessionEvent[],
): TuiTurn {
  return {
    id: `replay-${entry.sessionId}`,
    kind: "task",
    title: `Replay: ${entry.sessionId}`,
    input: model.task,
    summary: model.finalSummary ?? model.finalVerdict?.summary ?? `Replay status: ${model.status}`,
    status: model.status === "(unknown)" ? "idle" : (model.status as TuiTurn["status"]),
    collapsed: true,
    createdAt: model.savedAt,
    updatedAt: model.savedAt,
    detailLines: [
      ...renderTaskRunReportSummaryLines(model),
      ...(model.changeLedger && model.changeLedger.entries.length > 0
        ? [
            "",
            "Change ledger:",
            ...renderChangeLedgerLines(model.changeLedger),
          ]
        : []),
      "",
      "Replay transcript:",
      ...createTurnDetailLinesFromEvents(events),
    ],
    sessionPath: entry.sessionPath,
    errorMessage: model.errorMessage ?? undefined,
    changeLedger: model.changeLedger,
    events: [...events],
  };
}

function createSessionCatalogLines(
  entries: readonly PersistedSessionCatalogEntry[],
): string[] {
  if (entries.length === 0) {
    return ["No saved sessions were found in this workspace."];
  }

  const lines = ["Recent sessions:"];
  entries.forEach((entry, index) => {
    lines.push(
      `${index + 1}. ${entry.sessionId} | ${entry.savedAt} | ${entry.status} | ${entry.task}`,
    );
  });
  lines.push("");
  lines.push("Use /replay latest, /replay <index>, or /replay <sessionId>.");
  return lines;
}

function createSearchResultLines(
  query: string,
  matches: readonly SearchMatch[],
  turns: readonly TuiTurn[],
): string[] {
  if (matches.length === 0) {
    return [`No matches found for "${query}".`];
  }

  const lines = [
    `Search query: ${query}`,
    `Matches: ${matches.length}`,
    "",
  ];
  for (let index = 0; index < matches.length; index += 1) {
    const match = matches[index]!;
    const turn = turns[match.turnIndex];
    const label = turn ? `${match.turnIndex + 1} | ${turn.title}` : `${match.turnIndex + 1}`;
    lines.push(`${index + 1}. ${label} | ${match.snippet}`);
  }
  lines.push("");
  lines.push("Press n / N to jump between matches.");
  return lines;
}

function buildSearchMatches(turns: readonly TuiTurn[], query: string): SearchMatch[] {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) {
    return [];
  }

  const matches: SearchMatch[] = [];
  for (let turnIndex = 0; turnIndex < turns.length; turnIndex += 1) {
    const turn = turns[turnIndex]!;
    if (shouldExcludeTurnFromSearch(turn, normalizedQuery)) {
      continue;
    }

    const lines = getTurnSearchLines(turn);
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
      const line = lines[lineIndex]!;
      if (line.toLowerCase().includes(normalizedQuery)) {
        matches.push({
          turnIndex,
          lineIndex,
          snippet: line.trim() || "(blank line)",
        });
      }
    }
  }

  return matches;
}

function shouldExcludeTurnFromSearch(turn: TuiTurn, normalizedQuery: string): boolean {
  if (turn.kind !== "system") {
    return false;
  }

  if (turn.title.startsWith("Search:")) {
    return true;
  }

  if (turn.input.trim().toLowerCase().startsWith("/search ")) {
    return true;
  }

  return false;
}

function getTurnSearchLines(turn: TuiTurn): readonly string[] {
  return [
    turn.title,
    turn.summary,
    turn.input,
    ...turn.detailLines,
  ];
}

function extractSearchContextLines(turn: TuiTurn, match: SearchMatch): string[] {
  const lines = getTurnSearchLines(turn);
  const start = Math.max(0, match.lineIndex - 1);
  const end = Math.min(lines.length, match.lineIndex + 2);
  const context: string[] = ["Search context:"];
  for (let index = start; index < end; index += 1) {
    const marker = index === match.lineIndex ? ">" : " ";
    context.push(`${marker} ${lines[index] ?? ""}`);
  }
  return context;
}

function summarizeEvent(event: import("../sessionStore.js").SessionEvent): string {
  const firstLine = event.content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return firstLine ?? event.role;
}

function formatSelectedTurn(selectedTurnIndex: number, turnCount: number): string {
  if (selectedTurnIndex < 0 || turnCount === 0) {
    return "(none)";
  }

  return `${selectedTurnIndex + 1}/${turnCount}`;
}

function describeDetailViewport(viewport: {
  scrollOffset: number;
  visibleStart: number;
  visibleEnd: number;
  totalLines: number;
  canScroll: boolean;
}): string {
  if (!viewport.canScroll) {
    return `Detail view fits in the pane (${viewport.totalLines} line${viewport.totalLines === 1 ? "" : "s"}).`;
  }

  const location =
    viewport.scrollOffset === 0
      ? "top"
      : viewport.visibleEnd >= viewport.totalLines
        ? "bottom"
        : "middle";
  return `Detail lines ${viewport.visibleStart}-${viewport.visibleEnd} of ${viewport.totalLines} (${location}). Scroll with mouse wheel, PageUp/PageDown, or /detail.`;
}

function firstLine(value: string): string {
  return value.split(/\r?\n/).map((line) => line.trim()).find((line) => line.length > 0) ?? value;
}

function splitDetailTextBlock(value: string): string[] {
  const lines = value
    .split(/\r?\n/)
    .map((line) => line.trimEnd());
  return lines.length > 0 ? lines : [""];
}

function buildPriorEventsAfterWorkspaceMutation(params: {
  priorEvents: readonly import("../sessionStore.js").SessionEvent[];
  action: "undo" | "redo";
  entryTitle: string;
}): import("../sessionStore.js").SessionEvent[] {
  return [
    ...params.priorEvents,
    {
      timestamp: nowIso(),
      role: "tool",
      content: [
        "Tool workspace_mutation",
        "Rationale: Preserve the live workspace history after a slash mutation.",
        "Result:",
        `${params.action.toUpperCase()} completed for ${params.entryTitle}.`,
      ].join("\n"),
    },
  ];
}

function nowIso(): string {
  return new Date().toISOString();
}

function readSizeValue(
  envValue: string | undefined,
  streamValue: number,
  fallback: number,
): number {
  if (envValue && /^\d+$/.test(envValue)) {
    const parsed = Number(envValue);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }

  return streamValue > 0 ? streamValue : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function parsePositiveDetailCount(value: string | undefined): number | null {
  if (!value || !/^\d+$/.test(value)) {
    return null;
  }

  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}
