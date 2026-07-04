import { appendFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { ModelClient } from "../adapters/model/base.js";
import { unwrapShellCommand } from "../runtime/verificationLikeShellCommand.js";
import { buildSystemPrompt, buildUserPrompt } from "./prompt.js";
import {
  getAgentProtocolParseErrorClassification,
  hasMixedToolFinalPayload,
  knownToolNames,
  parseAgentTurnFromRaw,
  recoverFirstToolStepFromRaw,
  recoverToolBatchFromRaw,
  type AgentTurn,
  type ToolCallStep,
} from "./protocol.js";
import {
  countConsecutiveReadOnlyToolCallsBeforeDiff,
  evaluateStructuredRetryTargetFinalGate,
  evaluateStructuredRetryTargetToolGate,
  extractStructuredRetryTargetGate,
  findPendingMaterializedImplementationContextReads,
  findMaterializedRequiredPythonSymbolRead,
  hasRequiredPythonSymbolReadBeforeDiff,
  hasCurrentWorkspaceContentDiffEvidence,
  hasPostEditDiffInspectionEvidence,
  normalizeStructuredRetryTargetRequiredSymbolReadStep,
  type StructuredRetryTargetImplementationContextRead,
  type StructuredRetryTargetGate,
  type StructuredRetryTargetGateViolation,
} from "./structuredRetryTarget.js";
import {
  evaluateEvidenceShapeMatrixFinalGate,
  evaluateEvidenceShapeMatrixToolGate,
  hasShapeMatrixEvidenceReadBeforeDiff,
  isShapeMatrixEvidenceReadStep,
  extractEvidenceShapeMatrix,
  type EvidenceShapeMatrix,
  type EvidenceShapeMatrixGateViolation,
} from "./evidenceShapeMatrix.js";
import type { SessionEvent } from "../runtime/sessionStore.js";
import {
  cloneChangeLedgerEntry,
  createToolErrorChangeLedgerEntry,
} from "../runtime/changeLedger.js";
import { ToolRegistry } from "../runtime/toolRegistry.js";
import type { ToolName } from "../tools/base.js";
import type { ToolResult } from "../tools/base.js";
import type {
  AgentRunRequest,
  AgentRunResult,
  AgentRunStepTelemetry,
} from "./agentTypes.js";

const MAX_SERIAL_TOOL_BATCH_SIZE = 3;
const EXTRA_RECOVERY_STEPS_AFTER_GATED_EDIT_MISMATCH = 4;
const EXTRA_RECOVERY_STEPS_AFTER_PYTHON_EDIT_SAFETY_GATE = 8;
const AGENT_TRACE_PATH_ENV = "AUTO_CODE_AGENT_TRACE_PATH";
const FIRST_TURN_READ_ONLY_TOOL_NAMES = new Set<ToolName>([
  "repo_overview",
  "repo_projects",
  "repo_neighbors",
  "repo_dependency_path",
  "repo_impact",
  "repo_external_dependency",
  "repo_symbols",
  "repo_symbol_graph",
  "repo_symbol_references",
  "list_files",
  "read_file",
  "grep",
]);

const POST_INSPECTION_ALLOWED_EDIT_TOOL_NAMES = new Set<ToolName>([
  "apply_patch",
  "replace_range",
]);

const POST_INSPECTION_BLOCKED_EXPLORATION_TOOL_NAMES = new Set<ToolName>([
  "repo_overview",
  "repo_projects",
  "repo_neighbors",
  "repo_dependency_path",
  "repo_impact",
  "repo_external_dependency",
  "repo_symbols",
  "repo_symbol_graph",
  "repo_symbol_references",
  "list_files",
  "shell",
  "write_file",
]);

type AgentTraceChatMessage = {
  role: "system" | "user";
  content: string;
};

type AgentTraceEventPayload = Record<string, unknown> & {
  kind: string;
};

type RecoveryRequestAfterGateTraceContext = {
  kind: "recovery_request_after_gate";
  gate: "final_write_evidence" | "post_inspection_edit_decision";
  diagnosticKind:
    | "final_without_write_tool_evidence"
    | "post_inspection_edit_decision_gate";
  action?: string;
  trigger?: string;
  blockedTool?: ToolName;
};

type ShapeMatrixProtocolRecoveryDiagnostic = {
  kind: "shape_matrix_protocol_recovery";
  action: "replace_range_required_after_read_only_gate";
  blockedTool: "apply_patch";
  message: string;
};

type ShapeMatrixReplaceRangeOnlyRecoveryDiagnostic = {
  kind: "shape_matrix_replace_range_only_recovery";
  action: "discard_read_only_after_read_only_gate";
  keptTool: "replace_range";
  discardedTools: readonly ToolName[];
  message: string;
};

type ReplaceRangeOnlyRecoverySource =
  | "apply_patch_mismatch"
  | "python_edit_safety"
  | "shape_matrix_read_only_gate";

type ReplaceRangeOnlyRecoveryDiagnostic = {
  kind: "replace_range_only_recovery";
  action: "discard_detours_after_replace_range_required";
  source: ReplaceRangeOnlyRecoverySource;
  keptTool: "replace_range";
  discardedTools: readonly ToolName[];
  message: string;
};

type ReplaceRangeOnlyToolGateDiagnostic = {
  kind: "replace_range_only_recovery";
  action: "block_non_replace_range_after_replace_range_required";
  source: ReplaceRangeOnlyRecoverySource;
  blockedTool: ToolName;
  blockedArgs: Record<string, unknown>;
  message: string;
};

type AnyReplaceRangeOnlyRecoveryDiagnostic =
  | ShapeMatrixReplaceRangeOnlyRecoveryDiagnostic
  | ReplaceRangeOnlyRecoveryDiagnostic;

type SuggestedReplaceRangeCandidate = {
  path: string;
  startLine: number;
  endLine: number;
  content: string;
};

type PythonEditSafetyRecoverySymbolReadMaterializedDiagnostic = {
  kind: "python_edit_safety_recovery_symbol_read_materialized";
  action: "materialize_exact_symbol_read";
  originalTool: ToolName;
  originalArgs: Record<string, unknown>;
  materializedTool: "read_file";
  materializedArgs: {
    path: string;
    symbol: string;
  };
  safetyPath: string;
  safetyFunctionName: string;
  message: string;
};

type ShapeMatrixMultiSymbolReplaceRangeSplitDiagnostic = {
  kind: "shape_matrix_multi_symbol_replace_range_split";
  action: "split_broad_replace_range";
  originalTool: "replace_range";
  originalArgs: Record<string, unknown>;
  splitTool: "replace_range";
  splitTargets: readonly {
    path: string;
    symbol: string;
    startLine: number;
    endLine: number;
  }[];
  message: string;
};

type StructuredRetryTargetContextReadMaterializedDiagnostic = {
  kind: "structured_retry_target_context_read_materialized";
  action: "materialize_cross_attempt_symbol_read";
  source: "implementation_context_reads";
  path: string;
  symbol: string;
  target: string | null;
  message: string;
};

type ShellReadOnlyToolNormalizationDiagnostic = {
  kind: "shell_read_only_tool_normalized";
  action: "shell_grep_to_grep" | "shell_file_read_to_read_file";
  originalTool: "shell";
  originalArgs: Record<string, unknown>;
  originalCommand: string;
  normalizedTool: "grep" | "read_file";
  normalizedArgs: Record<string, unknown>;
  message: string;
};

type NoDiffFinalWriteEvidenceDiagnostic = {
  kind: "final_without_write_tool_evidence";
  action: "recover_before_final";
  trigger:
    | "claimed_repository_mutation_or_verification"
    | "abandoned_change_after_post_inspection";
  claimedSummaryExcerpt: string;
  hasPriorRepositoryWriteAttempt: boolean;
  message: string;
};

type FirstTurnInspectionProtocolDiagnostic = {
  kind: "first_turn_inspection_protocol_violation";
  action: "discard_first_turn_non_inspection_payload";
  attemptedTools: readonly string[];
  message: string;
};

type RecoverableEditFailureDiagnostic = {
  kind: "recoverable_edit_failure";
  action: "apply_patch_mismatch_replace_range_required";
  failedTool: ToolName;
  message: string;
};

type ApplyPatchMismatchReplaceRangeMaterializedDiagnostic = {
  kind: "apply_patch_mismatch_replace_range_materialized";
  action: "materialize_suggested_replace_range";
  originalTool: "apply_patch";
  originalArgs: Record<string, unknown>;
  materializedTool: "replace_range";
  materializedArgs: SuggestedReplaceRangeCandidate;
  message: string;
};

type PostInspectionEditDecisionState = {
  active: boolean;
  implementationPaths: readonly string[];
  testOraclePaths: readonly string[];
  alreadyReadPaths: readonly string[];
  alreadyReadTargets: readonly string[];
  narrowReadUsed: boolean;
  scopedGrepUsed: boolean;
};

type PostInspectionEditDecisionGateDiagnostic = {
  kind: "post_inspection_edit_decision_gate";
  action:
    | "block_broad_exploration_after_implementation_and_test_read"
    | "block_repeated_read_after_implementation_and_test_read"
    | "block_broad_read_after_implementation_and_test_read"
    | "block_unscoped_grep_after_implementation_and_test_read"
    | "block_unread_path_grep_after_implementation_and_test_read"
    | "block_extra_narrow_read_after_implementation_and_test_read"
    | "block_extra_scoped_grep_after_implementation_and_test_read"
    | "block_write_file_after_implementation_and_test_read";
  blockedTool: ToolName;
  blockedArgs: Record<string, unknown>;
  implementationPaths: readonly string[];
  testOraclePaths: readonly string[];
  alreadyReadPaths: readonly string[];
  message: string;
};

export class AgentRunError extends Error {
  constructor(
    message: string,
    readonly events: SessionEvent[],
    readonly stepTelemetry?: AgentRunStepTelemetry,
    readonly failureKind?:
      | "step-limit-reached"
      | "recovery-limit-reached"
      | "model-transport-error",
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "AgentRunError";
  }
}

export class CodingAgent {
  constructor(
    private readonly modelClient: ModelClient,
    private readonly toolRegistry: ToolRegistry,
  ) {}

  withAllowedTools(
    toolNames: readonly ToolName[],
    options: { scopeLabel?: string } = {},
  ): CodingAgent {
    return new CodingAgent(
      this.modelClient,
      this.toolRegistry.scopeTo(toolNames, options),
    );
  }

  async run(params: AgentRunRequest): Promise<AgentRunResult> {
    const events: SessionEvent[] = [...(params.initialEvents ?? [])];
    const maxSteps = params.maxSteps ?? 12;
    const maxRecoverySteps = params.maxRecoverySteps ??
      getRecoveryStepBudget(maxSteps);
    const structuredRetryTargetGate = extractStructuredRetryTargetGate(
      params.task,
    );
    const evidenceShapeMatrix = extractEvidenceShapeMatrix(params.task);
    const postInspectionEditDecisionEnabled =
      isPostInspectionEditDecisionCandidateTask(params.task);
    let productiveStepCount = 0;
    let recoveryStepCount = 0;
    let protocolErrorCount = 0;
    let toolBackendErrorCount = 0;
    let approvalDeniedCount = 0;
    let modelTurnIndex = 0;

    const pushEvent = (event: SessionEvent): void => {
      events.push(event);
      params.onEvent?.(event);
    };

    await appendAgentTraceEvent(params, {
      kind: "agent_run_start",
      maxSteps,
      maxRecoverySteps,
      role: params.role,
      approvalMode: params.approvalMode,
      repositoryContextChars: params.repositoryContext.length,
      initialEventCount: params.initialEvents?.length ?? 0,
      toolDefinitions: this.toolRegistry.list().map((tool) => ({
        name: tool.name,
        description: tool.description,
        argsDescription: tool.argsDescription,
      })),
    });

    pushEvent({
      timestamp: new Date().toISOString(),
      role: "user",
      content: params.task,
    });
    await materializeStructuredRetryTargetContextReadEvidence({
      gate: structuredRetryTargetGate,
      events,
      params,
      pushEvent,
    });

    while (productiveStepCount <= maxSteps) {
      const effectiveMaxRecoverySteps = getEffectiveMaxRecoverySteps({
        events,
        maxRecoverySteps,
      });
      if (recoveryStepCount > effectiveMaxRecoverySteps) {
        throw new AgentRunError(
          `Agent reached the recovery step limit (${maxRecoverySteps}) without a final answer.`,
          events,
          createStepTelemetry({
            productiveStepCount,
            recoveryStepCount,
            maxProductiveSteps: maxSteps,
            maxRecoverySteps,
            protocolErrorCount,
            toolBackendErrorCount,
            approvalDeniedCount,
          }),
          "recovery-limit-reached",
        );
      }

      const history: Array<{
        role: "user" | "assistant" | "tool";
        content: string;
      }> = [];

      for (const event of events) {
        if (event.role === "system") {
          continue;
        }

        history.push({
          role: event.role,
          content: event.content,
        });
      }

      const isFirstModelTurn = !history.some((item) =>
        item.role === "assistant" || item.role === "tool"
      );
      const promptMode = isFirstModelTurn ? "first-turn-inspection" : "full";
      const systemPrompt = buildSystemPrompt(this.toolRegistry.list(), {
        mode: promptMode,
      });
      const userPrompt = buildUserPrompt({
        cwd: params.workspaceRoot,
        task: params.task,
        history,
        repositoryContext: params.repositoryContext,
        promptMode,
      });

      const turnIndex = modelTurnIndex;
      modelTurnIndex += 1;
      const recoveryRequestAfterGate =
        getRecoveryRequestAfterGateTraceContext(events);
      const modelMessages: AgentTraceChatMessage[] = [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ];
      await appendAgentTraceEvent(params, {
        kind: "model_request",
        turnIndex,
        historyEventCount: events.length,
        recoveryRequestAfterGate,
        messages: modelMessages,
      });

      let raw: string;
      try {
        raw = await this.modelClient.complete(modelMessages);
      } catch (error) {
        await appendAgentTraceEvent(params, {
          kind: "model_complete_error",
          turnIndex,
          historyEventCount: events.length,
          recoveryRequestAfterGate,
          error: serializeTraceError(error),
        });
        throw new AgentRunError(
          error instanceof Error ? error.message : String(error),
          events,
          createStepTelemetry({
            productiveStepCount,
            recoveryStepCount,
            maxProductiveSteps: maxSteps,
            maxRecoverySteps,
            protocolErrorCount,
            toolBackendErrorCount,
            approvalDeniedCount,
          }),
          "model-transport-error",
          { cause: error },
        );
      }
      await appendAgentTraceEvent(params, {
        kind: "model_response",
        turnIndex,
        raw,
      });

      let parsed: AgentTurn;
      let normalizedAssistantContentFromRecovery: string | null = null;
      let recoveryProtocolToolEventContent: string | null = null;
      let recoveryProtocolToolEventDiagnostics:
        | readonly Record<string, unknown>[]
        | undefined;
      try {
        parsed = this.parseTurn(raw);
      } catch (error) {
        const classification = getAgentProtocolParseErrorClassification(error);
        await appendAgentTraceEvent(params, {
          kind: "parse_error",
          turnIndex,
          raw,
          classification,
          error: serializeTraceError(error),
        });
      const replaceRangeOnlyRecovery =
          classification.category === "multiple-json"
            ? recoverReplaceRangeOnlyTurn({
              events,
              raw,
              evidenceShapeMatrix,
            })
            : null;
        const recoveredBatch =
          !replaceRangeOnlyRecovery &&
          classification.category === "multiple-json"
            ? recoverToolBatchFromRaw(raw)
            : null;
        const recoveredTurn =
          replaceRangeOnlyRecovery?.turn ?? recoveredBatch;
        if (recoveredTurn) {
          protocolErrorCount += 1;
          recoveryStepCount += 1;
          const effectiveMaxRecoveryStepsAfterBatchRecovery =
            getEffectiveMaxRecoverySteps({
              events,
              maxRecoverySteps,
            });
          if (recoveryStepCount > effectiveMaxRecoveryStepsAfterBatchRecovery) {
            throw new AgentRunError(
              error instanceof Error
                ? error.message
                : "Agent protocol parsing failed.",
              events,
              createStepTelemetry({
                productiveStepCount,
                recoveryStepCount,
                maxProductiveSteps: maxSteps,
                maxRecoverySteps,
                protocolErrorCount,
                toolBackendErrorCount,
                approvalDeniedCount,
              }),
              "recovery-limit-reached",
              { cause: error },
            );
          }
          normalizedAssistantContentFromRecovery =
            formatExecutableToolOnlyAssistantContent(recoveredTurn);
          if (replaceRangeOnlyRecovery) {
            recoveryProtocolToolEventContent =
              formatReplaceRangeOnlyRecoveryEventContent({
                raw,
                diagnostic:
                  replaceRangeOnlyRecovery.diagnostic,
              });
            recoveryProtocolToolEventDiagnostics = [
              replaceRangeOnlyRecovery.diagnostic,
            ];
          } else if (recoveredBatch) {
            recoveryProtocolToolEventContent =
              formatRecoveredBatchNormalizationEventContent({
                recoveredBatch,
              });
          }
          parsed = recoveredTurn;
        } else {
          const shapeMatrixProtocolRecoveryDiagnostic =
            createShapeMatrixProtocolRecoveryDiagnostic({
              events,
              raw,
              classification,
            });
          pushEvent({
            timestamp: new Date().toISOString(),
            role: "assistant",
            content: raw,
          });
          protocolErrorCount += 1;
          recoveryStepCount += 1;
          pushEvent({
            timestamp: new Date().toISOString(),
            role: "tool",
            content: formatProtocolErrorEventContent(raw, error, {
              shapeMatrixProtocolRecoveryDiagnostic,
            }),
            toolResultOk: false,
            diagnostics: shapeMatrixProtocolRecoveryDiagnostic
              ? [shapeMatrixProtocolRecoveryDiagnostic]
              : undefined,
          });
          const effectiveMaxRecoveryStepsAfterProtocolError =
            getEffectiveMaxRecoverySteps({
              events,
              maxRecoverySteps,
            });
          if (
            classification.recoverable &&
            recoveryStepCount <= effectiveMaxRecoveryStepsAfterProtocolError
          ) {
            continue;
          }

          throw new AgentRunError(
            error instanceof Error
              ? error.message
              : "Agent protocol parsing failed.",
            events,
            createStepTelemetry({
              productiveStepCount,
              recoveryStepCount,
              maxProductiveSteps: maxSteps,
              maxRecoverySteps,
              protocolErrorCount,
              toolBackendErrorCount,
              approvalDeniedCount,
            }),
            classification.recoverable ? "recovery-limit-reached" : undefined,
            { cause: error },
          );
        }
      }
      const firstTurnInspectionViolation = isFirstModelTurn
        ? createFirstTurnInspectionProtocolDiagnostic(parsed)
        : null;
      if (firstTurnInspectionViolation) {
        const firstTurnStructuredRetryViolation =
          createFirstTurnStructuredRetryTargetDiagnostic({
            parsed,
            events,
            structuredRetryTargetGate,
            evidenceShapeMatrix,
          });
        const firstTurnDiagnostics = [
          firstTurnInspectionViolation,
          ...(firstTurnStructuredRetryViolation
            ? [firstTurnStructuredRetryViolation]
            : []),
        ];
        protocolErrorCount += 1;
        recoveryStepCount += 1;
        await appendAgentTraceEvent(params, {
          kind: "first_turn_protocol_violation",
          turnIndex,
          parsed,
          violation: firstTurnInspectionViolation,
          structuredRetryViolation: firstTurnStructuredRetryViolation,
        });
        pushEvent({
          timestamp: new Date().toISOString(),
          role: "assistant",
          content: formatExecutableToolOnlyAssistantContent(parsed),
        });
        pushEvent({
          timestamp: new Date().toISOString(),
          role: "tool",
          content: formatFirstTurnInspectionProtocolGateEventContent(
            firstTurnInspectionViolation,
            firstTurnStructuredRetryViolation,
          ),
          toolResultOk: false,
          diagnostics: firstTurnDiagnostics,
        });
        const effectiveMaxRecoveryStepsAfterFirstTurnGate =
          getEffectiveMaxRecoverySteps({
            events,
            maxRecoverySteps,
          });
        if (recoveryStepCount <= effectiveMaxRecoveryStepsAfterFirstTurnGate) {
          continue;
        }

        throw new AgentRunError(
          firstTurnInspectionViolation.message,
          events,
          createStepTelemetry({
            productiveStepCount,
            recoveryStepCount,
            maxProductiveSteps: maxSteps,
            maxRecoverySteps,
            protocolErrorCount,
            toolBackendErrorCount,
            approvalDeniedCount,
          }),
          "recovery-limit-reached",
        );
      }
      const replaceRangeOnlyNormalization =
        normalizeParsedTurnAfterReplaceRangeRequired({
          events,
          parsed,
          evidenceShapeMatrix,
        });
      if (replaceRangeOnlyNormalization) {
        parsed = replaceRangeOnlyNormalization.turn;
        normalizedAssistantContentFromRecovery =
          formatExecutableToolOnlyAssistantContent(parsed);
        recoveryProtocolToolEventContent =
          formatReplaceRangeOnlyRecoveryEventContent({
            raw,
            diagnostic:
              replaceRangeOnlyNormalization.diagnostic,
          });
        recoveryProtocolToolEventDiagnostics = [
          replaceRangeOnlyNormalization.diagnostic,
        ];
      }
      const mixedToolFinalPayload =
        parsed.type !== "final" && hasMixedToolFinalPayload(raw);
      await appendAgentTraceEvent(params, {
        kind: "parsed_turn",
        turnIndex,
        parsed,
        normalizedAssistantContentFromRecovery,
        recoveryProtocolToolEventContent,
        recoveryProtocolToolEventDiagnostics,
        mixedToolFinalPayload,
      });
      pushEvent({
        timestamp: new Date().toISOString(),
        role: "assistant",
        content:
          normalizedAssistantContentFromRecovery ??
          (mixedToolFinalPayload
            ? formatExecutableToolOnlyAssistantContent(parsed)
            : raw),
      });
      if (recoveryProtocolToolEventContent) {
        pushEvent({
          timestamp: new Date().toISOString(),
          role: "tool",
          content: recoveryProtocolToolEventContent,
          toolResultOk: true,
          diagnostics: recoveryProtocolToolEventDiagnostics,
        });
      }
      if (mixedToolFinalPayload) {
        pushEvent({
          timestamp: new Date().toISOString(),
          role: "tool",
          content: formatIgnoredSameTurnFinalEventContent(),
          toolResultOk: true,
        });
      }
      if (parsed.type === "final") {
        const hasContentDiff = hasCurrentWorkspaceContentDiffEvidence(events);
        const retryTargetFinalViolation =
          evaluateStructuredRetryTargetFinalGate({
            gate: structuredRetryTargetGate,
            hasContentDiff,
            hasPostEditDiffInspection:
              hasPostEditDiffInspectionEvidence(events),
          });
        if (retryTargetFinalViolation) {
          recoveryStepCount += 1;
          pushEvent({
            timestamp: new Date().toISOString(),
            role: "tool",
            content: formatStructuredRetryTargetGateEventContent(
              retryTargetFinalViolation,
            ),
            toolResultOk: false,
            diagnostics: [retryTargetFinalViolation],
          });
          const effectiveMaxRecoveryStepsAfterFinalGate =
            getEffectiveMaxRecoverySteps({
              events,
              maxRecoverySteps,
            });
          if (recoveryStepCount <= effectiveMaxRecoveryStepsAfterFinalGate) {
            continue;
          }

          throw new AgentRunError(
            retryTargetFinalViolation.message,
            events,
            createStepTelemetry({
              productiveStepCount,
              recoveryStepCount,
              maxProductiveSteps: maxSteps,
              maxRecoverySteps,
              protocolErrorCount,
              toolBackendErrorCount,
              approvalDeniedCount,
            }),
            "recovery-limit-reached",
          );
        }
        const shapeMatrixFinalViolation =
          evaluateEvidenceShapeMatrixFinalGate({
            matrix: evidenceShapeMatrix,
            events,
            hasContentDiff,
          });
        if (shapeMatrixFinalViolation) {
          recoveryStepCount += 1;
          pushEvent({
            timestamp: new Date().toISOString(),
          role: "tool",
            content: formatEvidenceShapeMatrixGateEventContent({
              violation: shapeMatrixFinalViolation,
              events,
            }),
            toolResultOk: false,
            diagnostics: [shapeMatrixFinalViolation],
          });
          const effectiveMaxRecoveryStepsAfterFinalGate =
            getEffectiveMaxRecoverySteps({
              events,
              maxRecoverySteps,
            });
          if (recoveryStepCount <= effectiveMaxRecoveryStepsAfterFinalGate) {
            continue;
          }

          throw new AgentRunError(
            shapeMatrixFinalViolation.message,
            events,
            createStepTelemetry({
              productiveStepCount,
              recoveryStepCount,
              maxProductiveSteps: maxSteps,
              maxRecoverySteps,
              protocolErrorCount,
              toolBackendErrorCount,
              approvalDeniedCount,
            }),
            "recovery-limit-reached",
          );
        }
        const noDiffFinalWriteEvidenceViolation =
          createNoDiffFinalWriteEvidenceDiagnostic({
            task: params.task,
            finalSummary: parsed.summary,
            finalArtifact: parsed.artifact,
            events,
            hasContentDiff,
          });
        if (noDiffFinalWriteEvidenceViolation) {
          recoveryStepCount += 1;
          await appendAgentTraceEvent(params, {
            kind: "final_gate_violation",
            gate: "write_evidence",
            turnIndex,
            violation: noDiffFinalWriteEvidenceViolation,
          });
          pushEvent({
            timestamp: new Date().toISOString(),
            role: "tool",
            content: formatNoDiffFinalWriteEvidenceGateEventContent(
              noDiffFinalWriteEvidenceViolation,
            ),
            toolResultOk: false,
            diagnostics: [noDiffFinalWriteEvidenceViolation],
          });
          const effectiveMaxRecoveryStepsAfterFinalGate =
            getEffectiveMaxRecoverySteps({
              events,
              maxRecoverySteps,
            });
          if (recoveryStepCount <= effectiveMaxRecoveryStepsAfterFinalGate) {
            continue;
          }

          throw new AgentRunError(
            noDiffFinalWriteEvidenceViolation.message,
            events,
            createStepTelemetry({
              productiveStepCount,
              recoveryStepCount,
              maxProductiveSteps: maxSteps,
              maxRecoverySteps,
              protocolErrorCount,
              toolBackendErrorCount,
              approvalDeniedCount,
            }),
            "recovery-limit-reached",
          );
        }
        await appendAgentTraceEvent(params, {
          kind: "agent_run_final",
          turnIndex,
          summary: parsed.summary,
          hasArtifact: parsed.artifact !== undefined,
        });
        return {
          finalSummary: parsed.summary,
          events,
          finalArtifact: parsed.artifact,
          stepTelemetry: createStepTelemetry({
            productiveStepCount,
            recoveryStepCount,
            maxProductiveSteps: maxSteps,
            maxRecoverySteps,
            protocolErrorCount,
            toolBackendErrorCount,
            approvalDeniedCount,
          }),
        };
      }

      if (productiveStepCount >= maxSteps) {
        throw new AgentRunError(
          `Agent reached the step limit (${maxSteps}) without a final answer.`,
          events,
          createStepTelemetry({
            productiveStepCount,
            recoveryStepCount,
            maxProductiveSteps: maxSteps,
            maxRecoverySteps,
            protocolErrorCount,
            toolBackendErrorCount,
            approvalDeniedCount,
          }),
          "step-limit-reached",
        );
      }

      const toolSteps = parsed.type === "batch" ? parsed.steps : [parsed];
      const batchLimit = Math.min(toolSteps.length, MAX_SERIAL_TOOL_BATCH_SIZE);
      let stoppedByFailure = false;
      let executedCount = 0;
      for (let index = 0; index < batchLimit; index += 1) {
        if (productiveStepCount >= maxSteps) {
          break;
        }

        const execution = await this.executeToolStep({
          step: toolSteps[index],
          params,
          pushEvent,
          events,
          postInspectionEditDecisionEnabled,
          structuredRetryTargetGate,
          evidenceShapeMatrix,
          batchInfo:
            toolSteps.length > 1
              ? { index: index + 1, total: toolSteps.length }
              : undefined,
        });
        executedCount += 1;

        if (execution.recoveryClassification) {
          recoveryStepCount += 1;
          if (execution.recoveryClassification === "approval-denied") {
            approvalDeniedCount += 1;
          } else if (execution.recoveryClassification === "tool-backend-error") {
            toolBackendErrorCount += 1;
          }
        } else {
          productiveStepCount += 1;
        }

        if (!execution.ok) {
          stoppedByFailure = true;
          break;
        }
        if (execution.stopBatch) {
          stoppedByFailure = true;
          break;
        }
      }

      if (!stoppedByFailure && executedCount < toolSteps.length) {
        const reason =
          executedCount >= MAX_SERIAL_TOOL_BATCH_SIZE
            ? "serial batch item limit reached"
            : "productive step budget reached";
        const batchDiagnostic = createBatchTruncatedDiagnostic({
          toolSteps,
          executedCount,
          reason,
        });
        pushEvent({
          timestamp: new Date().toISOString(),
          role: "tool",
          content: formatBatchTruncatedEventContent({
            diagnostic: batchDiagnostic,
          }),
          toolResultOk: true,
          diagnostics: [batchDiagnostic],
        });
      }
    }

    throw new AgentRunError(
      `Agent reached the step limit (${maxSteps}) without a final answer.`,
      events,
      createStepTelemetry({
        productiveStepCount,
        recoveryStepCount,
        maxProductiveSteps: maxSteps,
        maxRecoverySteps,
        protocolErrorCount,
        toolBackendErrorCount,
        approvalDeniedCount,
      }),
      "step-limit-reached",
    );
  }

  private parseTurn(raw: string): AgentTurn {
    return parseAgentTurnFromRaw(raw);
  }

  private async executeToolStep(params: {
    step: ToolCallStep;
    params: AgentRunRequest;
    pushEvent: (event: SessionEvent) => void;
    events: readonly SessionEvent[];
    postInspectionEditDecisionEnabled: boolean;
    structuredRetryTargetGate: StructuredRetryTargetGate | null;
    evidenceShapeMatrix: EvidenceShapeMatrix | null;
    batchInfo?: { index: number; total: number };
  }): Promise<{
    ok: boolean;
    recoveryClassification: RecoveryToolClassification | null;
    stopBatch?: boolean;
  }> {
    const hasContentDiff = hasCurrentWorkspaceContentDiffEvidence(params.events);
    const hasRequiredSymbolRead = hasRequiredPythonSymbolReadBeforeDiff(
      params.events,
      params.structuredRetryTargetGate,
    );
    const shellReadOnlyNormalization = normalizeShellReadOnlyToolStep({
      step: params.step,
    });
    const symbolReadNormalization =
      normalizeStructuredRetryTargetRequiredSymbolReadStep({
        gate: params.structuredRetryTargetGate,
        evidenceShapeMatrix: params.evidenceShapeMatrix,
        step: shellReadOnlyNormalization?.step ?? params.step,
        hasContentDiff,
        hasRequiredPythonSymbolReadBeforeDiff: hasRequiredSymbolRead,
      });
    const step = symbolReadNormalization?.step ??
      shellReadOnlyNormalization?.step ??
      params.step;
    const stepDiagnostics = [
      ...(shellReadOnlyNormalization
        ? [shellReadOnlyNormalization.diagnostic]
        : []),
      ...(symbolReadNormalization ? [symbolReadNormalization.diagnostic] : []),
    ];
    const replaceRangeOnlyViolation = evaluateReplaceRangeOnlyToolGate({
      step,
      events: params.events,
      hasContentDiff,
      evidenceShapeMatrix: params.evidenceShapeMatrix,
    });
    if (replaceRangeOnlyViolation) {
      await appendAgentTraceEvent(params.params, {
        kind: "tool_gate_violation",
        gate: "replace_range_only_recovery",
        step,
        violation: replaceRangeOnlyViolation,
        batchInfo: params.batchInfo ?? null,
      });
      params.pushEvent({
        timestamp: new Date().toISOString(),
        role: "tool",
        content: formatReplaceRangeOnlyToolGateEventContent(
          replaceRangeOnlyViolation,
        ),
        toolResultOk: false,
        diagnostics: [replaceRangeOnlyViolation],
      });
      return {
        ok: false,
        recoveryClassification: "tool-recovery",
      };
    }
    const postInspectionToolViolation =
      evaluatePostInspectionEditDecisionToolGate({
        enabled: params.postInspectionEditDecisionEnabled,
        step,
        events: params.events,
        hasContentDiff,
      });
    if (postInspectionToolViolation) {
      await appendAgentTraceEvent(params.params, {
        kind: "tool_gate_violation",
        gate: "post_inspection_edit_decision",
        step,
        violation: postInspectionToolViolation,
        batchInfo: params.batchInfo ?? null,
      });
      params.pushEvent({
        timestamp: new Date().toISOString(),
        role: "tool",
        content: formatPostInspectionEditDecisionGateEventContent({
          diagnostic: postInspectionToolViolation,
          events: params.events,
        }),
        toolResultOk: false,
        diagnostics: [postInspectionToolViolation],
      });
      return {
        ok: false,
        recoveryClassification: "tool-recovery",
      };
    }
    await appendAgentTraceEvent(params.params, {
      kind: "tool_step_start",
      step: params.step,
      effectiveStep: step,
      batchInfo: params.batchInfo ?? null,
      normalizationDiagnostic: stepDiagnostics[0] ?? null,
      normalizationDiagnostics: stepDiagnostics,
    });
    const shapeMatrixToolViolation = evaluateEvidenceShapeMatrixToolGate({
      matrix: params.evidenceShapeMatrix,
      step,
      events: params.events,
      hasContentDiff,
      hasShapeMatrixEvidenceReadBeforeDiff:
        hasShapeMatrixEvidenceReadBeforeDiff({
          events: params.events,
          matrix: params.evidenceShapeMatrix,
        }),
    });
    if (shapeMatrixToolViolation) {
      await appendAgentTraceEvent(params.params, {
        kind: "tool_gate_violation",
        gate: "evidence_shape_matrix",
        step,
        violation: shapeMatrixToolViolation,
        batchInfo: params.batchInfo ?? null,
      });
      const materializedSplit =
        await this.materializeShapeMatrixMultiSymbolReplaceRangeSplit({
          violation: shapeMatrixToolViolation,
          originalStep: step,
          params: params.params,
          pushEvent: params.pushEvent,
          batchInfo: params.batchInfo,
        });
      if (materializedSplit) {
        return materializedSplit;
      }

      const materializedRecoveryRead =
        await this.materializePythonEditSafetyRecoverySymbolRead({
          violation: shapeMatrixToolViolation,
          originalStep: step,
          params: params.params,
          pushEvent: params.pushEvent,
          batchInfo: params.batchInfo,
        });
      if (materializedRecoveryRead) {
        return materializedRecoveryRead;
      }

      params.pushEvent({
        timestamp: new Date().toISOString(),
        role: "tool",
        content: formatEvidenceShapeMatrixGateEventContent({
          violation: shapeMatrixToolViolation,
          events: params.events,
        }),
        toolResultOk: false,
        diagnostics: [shapeMatrixToolViolation],
      });
      return {
        ok: false,
        recoveryClassification: "tool-recovery",
      };
    }

    const retryTargetToolViolation = evaluateStructuredRetryTargetToolGate({
      gate: params.structuredRetryTargetGate,
      step,
      hasContentDiff,
      hasPostEditDiffInspection:
        hasPostEditDiffInspectionEvidence(params.events),
      consecutiveReadOnlyToolCallsBeforeDiff:
        countConsecutiveReadOnlyToolCallsBeforeDiff(params.events),
      hasRequiredPythonSymbolReadBeforeDiff: hasRequiredSymbolRead,
      allowReadOnlyLoopStepBeforeDiff: isShapeMatrixEvidenceReadStep({
        step,
        matrix: params.evidenceShapeMatrix,
      }),
    });
    if (retryTargetToolViolation) {
      await appendAgentTraceEvent(params.params, {
        kind: "tool_gate_violation",
        gate: "structured_retry_target",
        step,
        violation: retryTargetToolViolation,
        batchInfo: params.batchInfo ?? null,
      });
      params.pushEvent({
        timestamp: new Date().toISOString(),
        role: "tool",
        content: formatStructuredRetryTargetGateEventContent(
          retryTargetToolViolation,
        ),
        toolResultOk: false,
        diagnostics: [retryTargetToolViolation],
      });
      return {
        ok: false,
        recoveryClassification: "tool-recovery",
      };
    }

    try {
      const tool = this.toolRegistry.get(step.tool);
      await appendAgentTraceEvent(params.params, {
        kind: "tool_execute_start",
        toolName: step.tool,
        args: step.args,
        rationale: step.rationale,
        batchInfo: params.batchInfo ?? null,
      });
      const result = await tool.run(step.args, {
        workspaceRoot: params.params.workspaceRoot,
        approvalMode: params.params.approvalMode,
        role: params.params.role,
        runId: params.params.runId,
        repositoryContext: params.params.repositoryContextReader,
      });
      const timestamp = new Date().toISOString();
      const diagnostics = [
        ...stepDiagnostics,
        ...createRecoverableEditFailureDiagnostics({
          step,
          result,
        }),
        ...(result.diagnostics ?? []),
      ];
      await appendAgentTraceEvent(params.params, {
        kind: "tool_execute_result",
        toolName: step.tool,
        args: step.args,
        ok: result.ok,
        content: result.content,
        diagnostics,
        batchInfo: params.batchInfo ?? null,
      });

      params.pushEvent({
        timestamp,
        role: "tool",
        content: formatToolResultEventContent({
          toolName: step.tool,
          rationale: step.rationale,
          result: result.content,
          batchInfo: params.batchInfo,
          diagnostics,
        }),
        toolResultOk: result.ok,
        diagnostics,
        toolCall: {
          toolName: step.tool,
          args: step.args,
        },
        changeLedgerEntry: resolveToolResultChangeLedgerEntry({
          toolName: step.tool,
          args: step.args,
          result,
          timestamp,
        }),
      });
      const materializedApplyPatchMismatch =
        await this.materializeApplyPatchMismatchSuggestedReplaceRange({
          originalStep: step,
          originalResult: result,
          originalDiagnostics: diagnostics,
          events: params.events,
          structuredRetryTargetGate: params.structuredRetryTargetGate,
          evidenceShapeMatrix: params.evidenceShapeMatrix,
          params: params.params,
          pushEvent: params.pushEvent,
          batchInfo: params.batchInfo,
        });
      if (materializedApplyPatchMismatch) {
        return materializedApplyPatchMismatch;
      }
      return {
        ok: result.ok,
        recoveryClassification: classifyRecoveryToolOutcome({
          message: result.content,
          toolName: step.tool,
          result,
        }),
      };
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Tool execution failed.";
      const timestamp = new Date().toISOString();
      await appendAgentTraceEvent(params.params, {
        kind: "tool_execute_error",
        toolName: step.tool,
        args: step.args,
        rationale: step.rationale,
        message,
        error: serializeTraceError(error),
        batchInfo: params.batchInfo ?? null,
      });
      params.pushEvent({
        timestamp,
        role: "tool",
        content: formatToolErrorEventContent({
          toolName: step.tool,
          rationale: step.rationale,
          args: step.args,
          message,
          batchInfo: params.batchInfo,
        }),
        toolResultOk: false,
        toolCall: {
          toolName: step.tool,
          args: step.args,
        },
        changeLedgerEntry: createToolErrorChangeLedgerEntry({
          toolName: step.tool,
          args: step.args,
          message,
          timestamp,
        }) ?? undefined,
      });
      return {
        ok: false,
        recoveryClassification: classifyRecoveryToolFailureMessage(
          message,
          step.tool,
        ),
      };
    }
  }

  private async materializeApplyPatchMismatchSuggestedReplaceRange(params: {
    originalStep: ToolCallStep;
    originalResult: ToolResult;
    originalDiagnostics: readonly Record<string, unknown>[];
    events: readonly SessionEvent[];
    structuredRetryTargetGate: StructuredRetryTargetGate | null;
    evidenceShapeMatrix: EvidenceShapeMatrix | null;
    params: AgentRunRequest;
    pushEvent: (event: SessionEvent) => void;
    batchInfo?: { index: number; total: number };
  }): Promise<{
    ok: boolean;
    recoveryClassification: RecoveryToolClassification | null;
    stopBatch?: boolean;
  } | null> {
    const materialization =
      createApplyPatchMismatchSuggestedReplaceRangeMaterialization({
        originalStep: params.originalStep,
        result: params.originalResult,
        diagnostics: params.originalDiagnostics,
      });
    if (!materialization) {
      return null;
    }

    const materializedStep: ToolCallStep = {
      type: "tool",
      tool: "replace_range",
      args: materialization.args,
    };
    const hasContentDiff = hasCurrentWorkspaceContentDiffEvidence(params.events);
    const shapeMatrixToolViolation = evaluateEvidenceShapeMatrixToolGate({
      matrix: params.evidenceShapeMatrix,
      step: materializedStep,
      events: params.events,
      hasContentDiff,
      hasShapeMatrixEvidenceReadBeforeDiff:
        hasShapeMatrixEvidenceReadBeforeDiff({
          events: params.events,
          matrix: params.evidenceShapeMatrix,
        }),
    });
    if (shapeMatrixToolViolation) {
      await appendAgentTraceEvent(params.params, {
        kind: "tool_auto_materialization_blocked",
        reason: "apply_patch_mismatch_suggested_replace_range_gate_violation",
        gate: "evidence_shape_matrix",
        originalStep: params.originalStep,
        materializedTool: "replace_range",
        materializedArgs: materialization.args,
        violation: shapeMatrixToolViolation,
        batchInfo: params.batchInfo ?? null,
      });
      params.pushEvent({
        timestamp: new Date().toISOString(),
        role: "tool",
        content: formatEvidenceShapeMatrixGateEventContent({
          violation: shapeMatrixToolViolation,
          events: params.events,
        }),
        toolResultOk: false,
        diagnostics: [materialization.diagnostic, shapeMatrixToolViolation],
      });
      return {
        ok: false,
        recoveryClassification: "tool-recovery",
        stopBatch: true,
      };
    }

    const retryTargetToolViolation = evaluateStructuredRetryTargetToolGate({
      gate: params.structuredRetryTargetGate,
      step: materializedStep,
      hasContentDiff,
      hasPostEditDiffInspection:
        hasPostEditDiffInspectionEvidence(params.events),
      consecutiveReadOnlyToolCallsBeforeDiff:
        countConsecutiveReadOnlyToolCallsBeforeDiff(params.events),
      hasRequiredPythonSymbolReadBeforeDiff:
        hasRequiredPythonSymbolReadBeforeDiff(
          params.events,
          params.structuredRetryTargetGate,
        ),
      allowReadOnlyLoopStepBeforeDiff: false,
    });
    if (retryTargetToolViolation) {
      await appendAgentTraceEvent(params.params, {
        kind: "tool_auto_materialization_blocked",
        reason: "apply_patch_mismatch_suggested_replace_range_gate_violation",
        gate: "structured_retry_target",
        originalStep: params.originalStep,
        materializedTool: "replace_range",
        materializedArgs: materialization.args,
        violation: retryTargetToolViolation,
        batchInfo: params.batchInfo ?? null,
      });
      params.pushEvent({
        timestamp: new Date().toISOString(),
        role: "tool",
        content: formatStructuredRetryTargetGateEventContent(
          retryTargetToolViolation,
        ),
        toolResultOk: false,
        diagnostics: [materialization.diagnostic, retryTargetToolViolation],
      });
      return {
        ok: false,
        recoveryClassification: "tool-recovery",
        stopBatch: true,
      };
    }

    let tool;
    try {
      tool = this.toolRegistry.get("replace_range");
    } catch {
      await appendAgentTraceEvent(params.params, {
        kind: "tool_auto_materialization_skipped",
        reason: "replace_range_unavailable",
        originalStep: params.originalStep,
        originalResult: {
          ok: params.originalResult.ok,
          content: params.originalResult.content,
          diagnostics: params.originalResult.diagnostics ?? [],
        },
      });
      return null;
    }

    await appendAgentTraceEvent(params.params, {
      kind: "tool_auto_materialization",
      reason: "apply_patch_mismatch_suggested_replace_range",
      originalStep: params.originalStep,
      materializedTool: "replace_range",
      materializedArgs: materialization.args,
      diagnostics: [materialization.diagnostic],
      batchInfo: params.batchInfo ?? null,
    });

    const result = await tool.run(materialization.args, {
      workspaceRoot: params.params.workspaceRoot,
      approvalMode: params.params.approvalMode,
      role: params.params.role,
      runId: params.params.runId,
      repositoryContext: params.params.repositoryContextReader,
    });
    const timestamp = new Date().toISOString();
    const diagnostics = [
      materialization.diagnostic,
      ...createRecoverableEditFailureDiagnostics({
        step: {
          type: "tool",
          tool: "replace_range",
          args: materialization.args,
        },
        result,
      }),
      ...(result.diagnostics ?? []),
    ];
    await appendAgentTraceEvent(params.params, {
      kind: "tool_execute_result",
      toolName: "replace_range",
      args: materialization.args,
      ok: result.ok,
      content: result.content,
      diagnostics,
      materializedFrom: "apply_patch_mismatch_suggested_replace_range",
      batchInfo: params.batchInfo ?? null,
    });
    params.pushEvent({
      timestamp,
      role: "tool",
      content: formatToolResultEventContent({
        toolName: "replace_range",
        rationale:
          "Auto-materialized the suggested line-range edit after apply_patch exact-string mismatch.",
        result: result.content,
        batchInfo: params.batchInfo,
        diagnostics,
      }),
      toolResultOk: result.ok,
      diagnostics,
      toolCall: {
        toolName: "replace_range",
        args: materialization.args,
      },
      changeLedgerEntry: resolveToolResultChangeLedgerEntry({
        toolName: "replace_range",
        args: materialization.args,
        result,
        timestamp,
      }),
    });

    return {
      ok: result.ok,
      recoveryClassification: classifyRecoveryToolOutcome({
        message: result.content,
        toolName: "replace_range",
        result,
      }),
      stopBatch: true,
    };
  }

  private async materializeShapeMatrixMultiSymbolReplaceRangeSplit(params: {
    violation: EvidenceShapeMatrixGateViolation;
    originalStep: ToolCallStep;
    params: AgentRunRequest;
    pushEvent: (event: SessionEvent) => void;
    batchInfo?: { index: number; total: number };
  }): Promise<{
    ok: boolean;
    recoveryClassification: RecoveryToolClassification | null;
    stopBatch?: boolean;
  } | null> {
    const materialization =
      createShapeMatrixMultiSymbolReplaceRangeSplitMaterialization({
        violation: params.violation,
        originalStep: params.originalStep,
      });
    if (!materialization) {
      return null;
    }

    let tool;
    try {
      tool = this.toolRegistry.get("replace_range");
    } catch {
      await appendAgentTraceEvent(params.params, {
        kind: "tool_auto_materialization_skipped",
        reason: "replace_range_unavailable",
        originalStep: params.originalStep,
        violation: params.violation,
      });
      return null;
    }

    await appendAgentTraceEvent(params.params, {
      kind: "tool_auto_materialization",
      reason: "shape_matrix_multi_symbol_replace_range_split",
      originalStep: params.originalStep,
      materializedTool: "replace_range",
      splitTargets: materialization.diagnostic.splitTargets,
      diagnostics: [params.violation, materialization.diagnostic],
      batchInfo: params.batchInfo ?? null,
    });

    for (const step of materialization.steps) {
      const result = await tool.run(step.args, {
        workspaceRoot: params.params.workspaceRoot,
        approvalMode: params.params.approvalMode,
        role: params.params.role,
        runId: params.params.runId,
        repositoryContext: params.params.repositoryContextReader,
      });
      const timestamp = new Date().toISOString();
      const toolStep: ToolCallStep = {
        type: "tool",
        tool: "replace_range",
        args: step.args,
      };
      const diagnostics = [
        params.violation,
        materialization.diagnostic,
        ...createRecoverableEditFailureDiagnostics({
          step: toolStep,
          result,
        }),
        ...(result.diagnostics ?? []),
      ];
      await appendAgentTraceEvent(params.params, {
        kind: "tool_execute_result",
        toolName: "replace_range",
        args: step.args,
        ok: result.ok,
        content: result.content,
        diagnostics,
        materializedFrom: "shape_matrix_multi_symbol_replace_range_split",
        splitSymbol: step.symbol,
        batchInfo: params.batchInfo ?? null,
      });
      params.pushEvent({
        timestamp,
        role: "tool",
        content: formatToolResultEventContent({
          toolName: "replace_range",
          rationale:
            `Auto-split broad sibling replace_range for ${step.symbol}.`,
          result: result.content,
          batchInfo: params.batchInfo,
          diagnostics,
        }),
        toolResultOk: result.ok,
        diagnostics,
        toolCall: {
          toolName: "replace_range",
          args: step.args,
        },
        changeLedgerEntry: resolveToolResultChangeLedgerEntry({
          toolName: "replace_range",
          args: step.args,
          result,
          timestamp,
        }),
      });

      if (!result.ok) {
        return {
          ok: false,
          recoveryClassification: classifyRecoveryToolOutcome({
            message: result.content,
            toolName: "replace_range",
            result,
          }) ?? "tool-recovery",
        };
      }
    }

    return {
      ok: true,
      recoveryClassification: null,
    };
  }

  private async materializePythonEditSafetyRecoverySymbolRead(params: {
    violation: EvidenceShapeMatrixGateViolation;
    originalStep: ToolCallStep;
    params: AgentRunRequest;
    pushEvent: (event: SessionEvent) => void;
    batchInfo?: { index: number; total: number };
  }): Promise<{
    ok: boolean;
    recoveryClassification: RecoveryToolClassification | null;
  } | null> {
    const materialization =
      createPythonEditSafetyRecoverySymbolReadMaterialization({
        violation: params.violation,
        originalStep: params.originalStep,
      });
    if (!materialization) {
      return null;
    }

    let tool;
    try {
      tool = this.toolRegistry.get("read_file");
    } catch {
      await appendAgentTraceEvent(params.params, {
        kind: "tool_auto_materialization_skipped",
        reason: "read_file_unavailable",
        originalStep: params.originalStep,
        violation: params.violation,
      });
      return null;
    }

    const result = await tool.run(materialization.args, {
      workspaceRoot: params.params.workspaceRoot,
      approvalMode: params.params.approvalMode,
      role: params.params.role,
      runId: params.params.runId,
      repositoryContext: params.params.repositoryContextReader,
    });
    const timestamp = new Date().toISOString();
    const diagnostics = [
      params.violation,
      materialization.diagnostic,
      ...(result.diagnostics ?? []),
    ];
    await appendAgentTraceEvent(params.params, {
      kind: "tool_auto_materialization",
      reason: "python_edit_safety_recovery_symbol_read",
      originalStep: params.originalStep,
      materializedTool: "read_file",
      materializedArgs: materialization.args,
      result: {
        ok: result.ok,
        content: result.content,
        diagnostics: result.diagnostics ?? [],
      },
      diagnostics,
      batchInfo: params.batchInfo ?? null,
    });

    params.pushEvent({
      timestamp,
      role: "tool",
      content: [
        formatToolResultEventContent({
          toolName: "read_file",
          rationale:
            "Auto-materialized the required Python edit-safety recovery symbol read.",
          result: result.content,
          batchInfo: params.batchInfo,
          diagnostics,
        }),
        formatPythonEditSafetyMaterializedReadContext(params.violation),
      ].filter(Boolean).join("\n"),
      toolResultOk: result.ok,
      diagnostics,
      toolCall: {
        toolName: "read_file",
        args: materialization.args,
      },
      changeLedgerEntry: resolveToolResultChangeLedgerEntry({
        toolName: "read_file",
        args: materialization.args,
        result,
        timestamp,
      }),
    });

    return {
      ok: false,
      recoveryClassification: classifyRecoveryToolOutcome({
        message: result.content,
        toolName: "read_file",
        result,
      }) ?? "tool-recovery",
    };
  }
}

function formatPythonEditSafetyMaterializedReadContext(
  violation: EvidenceShapeMatrixGateViolation,
): string {
  const safetyNames = violation.safetyNames?.join(", ") || "";
  return safetyNames ? `Safety names: ${safetyNames}` : "";
}

async function appendAgentTraceEvent(
  params: AgentRunRequest,
  payload: AgentTraceEventPayload,
): Promise<void> {
  const tracePath = process.env[AGENT_TRACE_PATH_ENV]?.trim();
  if (!tracePath) {
    return;
  }

  const resolvedTracePath = resolve(tracePath);
  await mkdir(dirname(resolvedTracePath), { recursive: true });
  await appendFile(
    resolvedTracePath,
    `${JSON.stringify({
      timestamp: new Date().toISOString(),
      runId: params.runId,
      workspaceRoot: params.workspaceRoot,
      ...payload,
    })}\n`,
    "utf8",
  );
}

async function materializeStructuredRetryTargetContextReadEvidence(params: {
  gate: StructuredRetryTargetGate | null;
  events: readonly SessionEvent[];
  params: AgentRunRequest;
  pushEvent: (event: SessionEvent) => void;
}): Promise<void> {
  const pendingReads = findPendingMaterializedImplementationContextReads({
    gate: params.gate,
    events: params.events,
  });
  if (pendingReads.length === 0) {
    return;
  }

  for (const materializedRead of pendingReads) {
    const timestamp = new Date().toISOString();
    const diagnostic =
      createStructuredRetryTargetContextReadMaterializedDiagnostic(
        materializedRead,
      );
    const toolCall = {
      toolName: "read_file" as const,
      args: {
        path: materializedRead.path,
        symbol: materializedRead.symbol,
      },
    };

    await appendAgentTraceEvent(params.params, {
      kind: "synthetic_read_evidence_materialized",
      reason: "structured_retry_target_implementation_context_reads",
      materializedTool: toolCall.toolName,
      materializedArgs: toolCall.args,
      source: "implementation_context_reads",
      target: materializedRead.target,
      bodyExcerptChars: materializedRead.bodyExcerpt.length,
      diagnostic,
    });
    params.pushEvent({
      timestamp,
      role: "tool",
      content: formatToolResultEventContent({
        toolName: "read_file",
        rationale:
          "Auto-materialized a cross-attempt structured retry target symbol read.",
        result: materializedRead.bodyExcerpt,
        diagnostics: [diagnostic],
      }),
      toolResultOk: true,
      diagnostics: [diagnostic],
      toolCall,
    });
  }
}

function createStructuredRetryTargetContextReadMaterializedDiagnostic(
  read: StructuredRetryTargetImplementationContextRead,
): StructuredRetryTargetContextReadMaterializedDiagnostic {
  return {
    kind: "structured_retry_target_context_read_materialized",
    action: "materialize_cross_attempt_symbol_read",
    source: "implementation_context_reads",
    path: read.path,
    symbol: read.symbol,
    target: read.target,
    message:
      "Structured retry target carried an implementation_context_reads symbol body from a previous real read; AutoCode materialized it as current-attempt read_file(symbol) evidence before the first write gate.",
  };
}

function serializeTraceError(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
    };
  }

  return {
    message: String(error),
  };
}

function getRecoveryRequestAfterGateTraceContext(
  events: readonly SessionEvent[],
): RecoveryRequestAfterGateTraceContext | null {
  const latestEvent = events[events.length - 1];
  if (!latestEvent || latestEvent.role !== "tool") {
    return null;
  }

  for (const diagnostic of latestEvent.diagnostics ?? []) {
    const diagnosticKind = diagnostic.kind;
    if (diagnosticKind === "final_without_write_tool_evidence") {
      return {
        kind: "recovery_request_after_gate",
        gate: "final_write_evidence",
        diagnosticKind,
        action: typeof diagnostic.action === "string"
          ? diagnostic.action
          : undefined,
        trigger: typeof diagnostic.trigger === "string"
          ? diagnostic.trigger
          : undefined,
      };
    }

    if (diagnosticKind === "post_inspection_edit_decision_gate") {
      return {
        kind: "recovery_request_after_gate",
        gate: "post_inspection_edit_decision",
        diagnosticKind,
        action: typeof diagnostic.action === "string"
          ? diagnostic.action
          : undefined,
        blockedTool: isKnownToolName(diagnostic.blockedTool)
          ? diagnostic.blockedTool
          : undefined,
      };
    }
  }

  return null;
}

function isKnownToolName(value: unknown): value is ToolName {
  return typeof value === "string" &&
    knownToolNames.includes(value as ToolName);
}

function getRecoveryStepBudget(maxSteps: number): number {
  return Math.max(2, Math.ceil(maxSteps / 2));
}

function evaluatePostInspectionEditDecisionToolGate(params: {
  enabled: boolean;
  step: ToolCallStep;
  events: readonly SessionEvent[];
  hasContentDiff: boolean;
}): PostInspectionEditDecisionGateDiagnostic | null {
  if (!params.enabled || params.hasContentDiff) {
    return null;
  }

  if (POST_INSPECTION_ALLOWED_EDIT_TOOL_NAMES.has(params.step.tool)) {
    return null;
  }

  const state = getPostInspectionEditDecisionState(params.events);
  if (!state.active) {
    return null;
  }

  const baseDiagnostic = {
    kind: "post_inspection_edit_decision_gate" as const,
    blockedTool: params.step.tool,
    blockedArgs: params.step.args,
    implementationPaths: state.implementationPaths,
    testOraclePaths: state.testOraclePaths,
    alreadyReadPaths: state.alreadyReadPaths,
  };

  if (params.step.tool === "read_file") {
    const requestedPath = getToolPathArg(params.step.args);
    const requestedTarget = getPostInspectionReadTarget(params.step.args);
    if (
      requestedTarget &&
      state.alreadyReadTargets.includes(requestedTarget)
    ) {
      return {
        ...baseDiagnostic,
        action: "block_repeated_read_after_implementation_and_test_read",
        message:
          `Post-inspection edit-decision mode is active after reading implementation path(s) ${state.implementationPaths.join(", ")} and test oracle path(s) ${state.testOraclePaths.join(", ")}. ` +
          `Do not reread already-read target ${requestedTarget}; choose apply_patch/replace_range, or request one different exact symbol/startLine-endLine range if truly missing.`,
      };
    }

    if (!isNarrowReadFileStep(params.step)) {
      return {
        ...baseDiagnostic,
        action: "block_broad_read_after_implementation_and_test_read",
        message:
          `Post-inspection edit-decision mode is active after implementation + test oracle reads. ` +
          "Full-file read_file is no longer allowed before the first edit; choose apply_patch/replace_range or one exact symbol/startLine-endLine range.",
      };
    }

    if (state.narrowReadUsed) {
      return {
        ...baseDiagnostic,
        action: "block_extra_narrow_read_after_implementation_and_test_read",
        message:
          "Post-inspection edit-decision mode allows at most one additional narrow read_file before the first edit. Choose apply_patch/replace_range now.",
      };
    }

    return null;
  }

  if (params.step.tool === "grep") {
    const grepPath = getToolPathArg(params.step.args);
    if (!grepPath) {
      return {
        ...baseDiagnostic,
        action: "block_unscoped_grep_after_implementation_and_test_read",
        message:
          "Post-inspection edit-decision mode is active; broad grep without path is no longer allowed. Choose apply_patch/replace_range or one grep scoped to an already-read file.",
      };
    }

    const normalizedGrepPath = normalizePostInspectionPath(grepPath);
    if (!state.alreadyReadPaths.includes(normalizedGrepPath)) {
      return {
        ...baseDiagnostic,
        action: "block_unread_path_grep_after_implementation_and_test_read",
        message:
          `Post-inspection edit-decision mode only allows one grep scoped to an already-read file before the first edit. ${grepPath} has not been read in this run.`,
      };
    }

    if (state.scopedGrepUsed) {
      return {
        ...baseDiagnostic,
        action: "block_extra_scoped_grep_after_implementation_and_test_read",
        message:
          "Post-inspection edit-decision mode allows at most one path-scoped grep after implementation + test oracle reads. Choose apply_patch/replace_range now.",
      };
    }

    return null;
  }

  if (params.step.tool === "write_file") {
    return {
      ...baseDiagnostic,
      action: "block_write_file_after_implementation_and_test_read",
      message:
        "Post-inspection edit-decision mode is active; write_file is too broad for the first SWE-bench edit. Use apply_patch or replace_range with the already-read context.",
    };
  }

  if (POST_INSPECTION_BLOCKED_EXPLORATION_TOOL_NAMES.has(params.step.tool)) {
    return {
      ...baseDiagnostic,
      action: "block_broad_exploration_after_implementation_and_test_read",
      message:
        `Post-inspection edit-decision mode is active after reading implementation path(s) ${state.implementationPaths.join(", ")} and test oracle path(s) ${state.testOraclePaths.join(", ")}. ` +
        `Do not use ${params.step.tool} before the first edit; choose apply_patch/replace_range or one missing exact range.`,
    };
  }

  return null;
}

function getPostInspectionEditDecisionState(
  events: readonly SessionEvent[],
): PostInspectionEditDecisionState {
  const implementationPaths = new Set<string>();
  const testOraclePaths = new Set<string>();
  const alreadyReadPaths = new Set<string>();
  const alreadyReadTargets = new Set<string>();
  let active = false;
  let narrowReadUsed = false;
  let scopedGrepUsed = false;

  for (const event of events) {
    if (event.role !== "tool" || event.toolResultOk === false || !event.toolCall) {
      continue;
    }

    const toolName = event.toolCall.toolName;
    if (
      toolName === "apply_patch" ||
      toolName === "replace_range" ||
      toolName === "write_file"
    ) {
      break;
    }

    if (toolName === "read_file") {
      const rawPath = getToolPathArg(event.toolCall.args);
      if (!rawPath) {
        continue;
      }
      const normalizedPath = normalizePostInspectionPath(rawPath);
      alreadyReadPaths.add(normalizedPath);
      alreadyReadTargets.add(getPostInspectionReadTarget(event.toolCall.args));
      if (isLikelyTestOraclePath(normalizedPath)) {
        testOraclePaths.add(normalizedPath);
      } else if (isLikelyImplementationPath(normalizedPath)) {
        implementationPaths.add(normalizedPath);
      }
      if (active && isNarrowReadFileCall(event.toolCall.args)) {
        narrowReadUsed = true;
      }
    } else if (toolName === "grep" && active && getToolPathArg(event.toolCall.args)) {
      scopedGrepUsed = true;
    }

    if (!active && implementationPaths.size > 0 && testOraclePaths.size > 0) {
      active = true;
    }
  }

  return {
    active,
    implementationPaths: [...implementationPaths],
    testOraclePaths: [...testOraclePaths],
    alreadyReadPaths: [...alreadyReadPaths],
    alreadyReadTargets: [...alreadyReadTargets],
    narrowReadUsed,
    scopedGrepUsed,
  };
}

function isPostInspectionEditDecisionCandidateTask(task: string): boolean {
  return [
    /\bswe-?bench\b/i,
    /\bfail-to-pass\b/i,
    /\bpass-to-pass\b/i,
    /\bwrapper-managed\b/i,
    /\bpatch is incomplete unless\b/i,
    /\bfix\b[\s\S]{0,160}\b(?:bug|failure|test|issue|repository|repo)\b/i,
  ].some((pattern) => pattern.test(task));
}

function createApplyPatchMismatchSuggestedReplaceRangeMaterialization(params: {
  originalStep: ToolCallStep;
  result: ToolResult;
  diagnostics: readonly Record<string, unknown>[];
}): {
  args: SuggestedReplaceRangeCandidate;
  diagnostic: ApplyPatchMismatchReplaceRangeMaterializedDiagnostic;
} | null {
  if (
    params.result.ok ||
    params.originalStep.tool !== "apply_patch" ||
    !params.diagnostics.some(isApplyPatchMismatchReplaceRangeRequiredDiagnostic)
  ) {
    return null;
  }

  const candidate = parseSuggestedReplaceRangeCandidate(params.result.content);
  if (!candidate) {
    return null;
  }

  const requestedPath = typeof params.originalStep.args.path === "string"
    ? params.originalStep.args.path.trim()
    : "";
  if (requestedPath && !pathsMatchForAgent(candidate.path, requestedPath)) {
    return null;
  }

  return {
    args: candidate,
    diagnostic: {
      kind: "apply_patch_mismatch_replace_range_materialized",
      action: "materialize_suggested_replace_range",
      originalTool: "apply_patch",
      originalArgs: params.originalStep.args,
      materializedTool: "replace_range",
      materializedArgs: candidate,
      message:
        "AutoCode immediately materialized SUGGESTED_REPLACE_RANGE_CANDIDATE into replace_range after an apply_patch exact-string mismatch, instead of spending another model turn retrying apply_patch or read-only detours.",
    },
  };
}

function isNarrowReadFileStep(step: ToolCallStep): boolean {
  return step.tool === "read_file" && isNarrowReadFileCall(step.args);
}

function isNarrowReadFileCall(args: Record<string, unknown>): boolean {
  if (typeof args.symbol === "string" && args.symbol.trim().length > 0) {
    return true;
  }

  return coerceToolLineNumber(args.startLine) !== null &&
    coerceToolLineNumber(args.endLine) !== null;
}

function getToolPathArg(args: Record<string, unknown>): string | null {
  return typeof args.path === "string" && args.path.trim().length > 0
    ? args.path.trim()
    : null;
}

function getPostInspectionReadTarget(args: Record<string, unknown>): string {
  const path = normalizePostInspectionPath(getToolPathArg(args) ?? "");
  const symbol = typeof args.symbol === "string" ? args.symbol.trim() : "";
  if (symbol) {
    return `${path}#symbol:${symbol}`;
  }

  const startLine = coerceToolLineNumber(args.startLine);
  const endLine = coerceToolLineNumber(args.endLine);
  if (startLine !== null && endLine !== null) {
    return `${path}#lines:${startLine}-${endLine}`;
  }

  return `${path}#full`;
}

function normalizePostInspectionPath(path: string): string {
  return path
    .replace(/\\/g, "/")
    .replace(/^[A-Za-z]:/, "")
    .replace(/^\/+/, "")
    .replace(/^\.\//, "")
    .toLowerCase();
}

function isLikelyImplementationPath(path: string): boolean {
  if (isLikelyTestOraclePath(path)) {
    return false;
  }
  return /\.(?:py|pyx|pxd|c|h|cpp|hpp|ts|tsx|js|jsx|java|go|rs|rb|php)$/.test(path);
}

function isLikelyTestOraclePath(path: string): boolean {
  const fileName = path.split("/").at(-1) ?? path;
  return /(?:^|\/)(?:test|tests|testing)(?:\/|$)/i.test(path) ||
    /(?:^test_|_test\.|\.test\.|\.spec\.)/i.test(fileName);
}

function createPythonEditSafetyRecoverySymbolReadMaterialization(params: {
  violation: EvidenceShapeMatrixGateViolation;
  originalStep: ToolCallStep;
}): {
  args: { path: string; symbol: string };
  diagnostic: PythonEditSafetyRecoverySymbolReadMaterializedDiagnostic;
} | null {
  const violation = params.violation;
  if (
    violation.kind !== "evidence_shape_matrix_gate" ||
    violation.action !== "python_edit_safety_minimal_replace_range_retry" ||
    typeof violation.message !== "string" ||
    !violation.message.includes("NEXT TOOL MUST BE read_file")
  ) {
    return null;
  }

  const safetyPath = typeof violation.safetyPath === "string"
    ? violation.safetyPath.trim()
    : "";
  const safetyFunctionName = typeof violation.safetyFunctionName === "string"
    ? violation.safetyFunctionName.trim()
    : "";
  if (!safetyPath || !safetyFunctionName) {
    return null;
  }
  if (
    params.originalStep.tool === "read_file" &&
    typeof params.originalStep.args.symbol === "string" &&
    params.originalStep.args.symbol.trim().length > 0
  ) {
    return null;
  }

  const args = {
    path: safetyPath,
    symbol: safetyFunctionName,
  };

  return {
    args,
    diagnostic: {
      kind: "python_edit_safety_recovery_symbol_read_materialized",
      action: "materialize_exact_symbol_read",
      originalTool: params.originalStep.tool,
      originalArgs: params.originalStep.args,
      materializedTool: "read_file",
      materializedArgs: args,
      safetyPath,
      safetyFunctionName,
      message:
        "Python edit-safety recovery auto-materialized the required same-file symbol body read and did not execute the requested action.",
    },
  };
}

function createShapeMatrixMultiSymbolReplaceRangeSplitMaterialization(params: {
  violation: EvidenceShapeMatrixGateViolation;
  originalStep: ToolCallStep;
}): {
  steps: readonly {
    symbol: string;
    args: {
      path: string;
      startLine: number;
      endLine: number;
      content: string;
    };
  }[];
  diagnostic: ShapeMatrixMultiSymbolReplaceRangeSplitDiagnostic;
} | null {
  const violation = params.violation;
  if (
    violation.kind !== "evidence_shape_matrix_gate" ||
    violation.action !== "pre_diff_replace_range_outside_target_symbol" ||
    params.originalStep.tool !== "replace_range"
  ) {
    return null;
  }

  const targets = violation.splitReplaceRangeTargets ?? [];
  if (targets.length < 2) {
    return null;
  }

  const path = typeof params.originalStep.args.path === "string"
    ? params.originalStep.args.path.trim()
    : "";
  const startLine = coerceToolLineNumber(params.originalStep.args.startLine);
  const endLine = coerceToolLineNumber(params.originalStep.args.endLine);
  const content = typeof params.originalStep.args.content === "string"
    ? params.originalStep.args.content
    : "";
  if (!path || startLine === null || endLine === null || !content.trim()) {
    return null;
  }

  const sortedTargets = targets
    .filter((target) =>
      target.startLine <= endLine &&
      target.endLine >= startLine &&
      (!target.path || normalizeAgentPath(target.path) === normalizeAgentPath(path))
    )
    .slice()
    .sort((left, right) => left.startLine - right.startLine);
  if (sortedTargets.length < 2) {
    return null;
  }

  const contentLines = content.split(/\r?\n/);
  const headerIndexes = new Map<string, number>();
  let searchStartIndex = 0;
  for (const target of sortedTargets) {
    const headerIndex = findPythonFunctionHeaderLineIndex({
      lines: contentLines,
      symbol: target.symbol,
      startIndex: searchStartIndex,
    });
    if (headerIndex !== null) {
      headerIndexes.set(target.symbol, headerIndex);
      searchStartIndex = headerIndex + 1;
      continue;
    }
    if (target.startLine >= startLine) {
      return null;
    }
  }

  const splitSteps = sortedTargets.map((target, index) => {
    const explicitHeaderIndex = headerIndexes.get(target.symbol);
    const segmentStartIndex = explicitHeaderIndex ?? (
      index === 0 ? 0 : null
    );
    if (segmentStartIndex === null) {
      return null;
    }

    const nextHeaderIndex = sortedTargets
      .slice(index + 1)
      .map((nextTarget) => headerIndexes.get(nextTarget.symbol))
      .find((candidate): candidate is number => candidate !== undefined);
    let segmentLines = contentLines.slice(
      segmentStartIndex,
      nextHeaderIndex ?? contentLines.length,
    );

    let replacementStartLine = Math.max(startLine, target.startLine + 1);
    const replacementEndLine = Math.min(endLine, target.endLine);
    if (
      segmentLines.length > 0 &&
      isPythonFunctionHeaderLine(segmentLines[0] ?? "", target.symbol)
    ) {
      segmentLines = segmentLines.slice(1);
      replacementStartLine = target.startLine + 1;
    }

    if (
      replacementStartLine > replacementEndLine ||
      segmentLines.length === 0 ||
      !segmentLines.join("\n").trim()
    ) {
      return null;
    }

    return {
      symbol: target.symbol,
      args: {
        path,
        startLine: replacementStartLine,
        endLine: replacementEndLine,
        content: segmentLines.join("\n"),
      },
    };
  });

  if (splitSteps.some((step) => step === null)) {
    return null;
  }

  const materializedSteps = splitSteps
    .filter((step): step is NonNullable<typeof step> => step !== null)
    .slice()
    .sort((left, right) => right.args.startLine - left.args.startLine);
  if (materializedSteps.length < 2) {
    return null;
  }

  const splitTargets = materializedSteps.map((step) => ({
    path: step.args.path,
    symbol: step.symbol,
    startLine: step.args.startLine,
    endLine: step.args.endLine,
  }));
  return {
    steps: materializedSteps,
    diagnostic: {
      kind: "shape_matrix_multi_symbol_replace_range_split",
      action: "split_broad_replace_range",
      originalTool: "replace_range",
      originalArgs: params.originalStep.args,
      splitTool: "replace_range",
      splitTargets,
      message:
        "Evidence shape-matrix recovery split a broad replace_range spanning multiple already-read sibling symbols into separate body-local replace_range tool executions: " +
        splitTargets
          .map((target) => `${target.symbol} ${target.startLine}-${target.endLine}`)
          .join(", ") +
        ".",
    },
  };
}

function findPythonFunctionHeaderLineIndex(params: {
  lines: readonly string[];
  symbol: string;
  startIndex: number;
}): number | null {
  for (let index = Math.max(0, params.startIndex); index < params.lines.length; index += 1) {
    if (isPythonFunctionHeaderLine(params.lines[index] ?? "", params.symbol)) {
      return index;
    }
  }
  return null;
}

function isPythonFunctionHeaderLine(line: string, symbol: string): boolean {
  return new RegExp(
    `^\\s*(?:async\\s+)?def\\s+${escapeRegExp(symbol)}\\s*\\(`,
  ).test(line);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function coerceToolLineNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) {
    return value;
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    return Number(value.trim());
  }
  return null;
}

function normalizeAgentPath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^[A-Za-z]:/, "").toLowerCase();
}

function normalizeShellReadOnlyToolStep(params: {
  step: ToolCallStep;
}): {
  step: ToolCallStep;
  diagnostic: ShellReadOnlyToolNormalizationDiagnostic;
} | null {
  if (params.step.tool !== "shell") {
    return null;
  }

  const originalCommand = typeof params.step.args.command === "string"
    ? params.step.args.command.trim()
    : "";
  if (!originalCommand) {
    return null;
  }

  const parsed = parseShellReadOnlyInspectionCommand(originalCommand);
  if (!parsed) {
    return null;
  }

  const normalizedArgs = parsed.args;
  const normalizedStep: ToolCallStep = {
    ...params.step,
    tool: parsed.tool,
    args: normalizedArgs,
  };
  return {
    step: normalizedStep,
    diagnostic: {
      kind: "shell_read_only_tool_normalized",
      action: parsed.action,
      originalTool: "shell",
      originalArgs: params.step.args,
      originalCommand,
      normalizedTool: parsed.tool,
      normalizedArgs,
      message:
        parsed.tool === "grep"
          ? "A read-only shell search command was normalized to the native grep tool before execution, avoiding shell quoting failure."
          : "A read-only shell file read command was normalized to the native read_file tool before execution, avoiding shell quoting failure.",
    },
  };
}

function parseShellReadOnlyInspectionCommand(
  command: string,
): {
  tool: "grep";
  action: "shell_grep_to_grep";
  args: Record<string, unknown>;
} | {
  tool: "read_file";
  action: "shell_file_read_to_read_file";
  args: Record<string, unknown>;
} | null {
  const normalizedCommand = normalizeShellInspectionCommand(command);
  if (
    !normalizedCommand ||
    looksUnsafeForShellReadOnlyNormalization(normalizedCommand)
  ) {
    return null;
  }

  const tokens = tokenizeShellLikeCommand(normalizedCommand);
  if (tokens.length === 0) {
    return null;
  }

  const grepFromPipeline = parseGetContentSelectStringInspection(tokens);
  if (grepFromPipeline) {
    return {
      tool: "grep",
      action: "shell_grep_to_grep",
      args: grepFromPipeline,
    };
  }

  const selectStringInspection = parseSelectStringInspection(tokens);
  if (selectStringInspection) {
    return {
      tool: "grep",
      action: "shell_grep_to_grep",
      args: selectStringInspection,
    };
  }

  const rgInspection = parseRgLikeInspection(tokens);
  if (rgInspection) {
    return {
      tool: "grep",
      action: "shell_grep_to_grep",
      args: rgInspection,
    };
  }

  const fileReadInspection = parseShellFileReadInspection(tokens);
  if (fileReadInspection) {
    return {
      tool: "read_file",
      action: "shell_file_read_to_read_file",
      args: fileReadInspection,
    };
  }

  return null;
}

function normalizeShellInspectionCommand(command: string): string {
  return unwrapShellCommand(command.trim())
    .replace(/\\"/g, "\"")
    .replace(/\\'/g, "'")
    .replace(/`"/g, "\"")
    .replace(/`'/g, "'")
    .trim();
}

function looksUnsafeForShellReadOnlyNormalization(command: string): boolean {
  return SHELL_READ_ONLY_NORMALIZATION_UNSAFE_PATTERNS.some((pattern) =>
    pattern.test(command)
  );
}

const SHELL_READ_ONLY_NORMALIZATION_UNSAFE_PATTERNS = [
  /\b(?:set-content|add-content|out-file|new-item|remove-item|copy-item|move-item|rename-item)\b/i,
  /\b(?:sed\s+-i|perl\s+-pi|git\s+apply)\b/i,
  /\b(?:write_text|write_bytes|writeFile(?:Sync)?|\.write\s*\()\b/i,
  /(?:^|[^<])(?:>>|>|1>|1>>)\s*(?!&)/,
] as const;

function tokenizeShellLikeCommand(command: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: "\"" | "'" | null = null;
  let escaped = false;

  for (let index = 0; index < command.length; index += 1) {
    const char = command[index];
    const next = command[index + 1];

    if (escaped) {
      current += char;
      escaped = false;
      continue;
    }

    if (char === "\\" && (next === "\"" || next === "'")) {
      escaped = true;
      continue;
    }

    if (quote) {
      if (char === quote) {
        quote = null;
      } else {
        current += char;
      }
      continue;
    }

    if (char === "\"" || char === "'") {
      quote = char;
      continue;
    }

    if (/\s/.test(char)) {
      pushShellToken(tokens, current);
      current = "";
      continue;
    }

    if (char === "|" || char === ";" || char === "&") {
      pushShellToken(tokens, current);
      current = "";
      tokens.push(char);
      continue;
    }

    current += char;
  }

  pushShellToken(tokens, current);
  return tokens;
}

function pushShellToken(tokens: string[], token: string): void {
  const trimmed = token.trim();
  if (trimmed) {
    tokens.push(trimmed);
  }
}

function parseRgLikeInspection(
  tokens: readonly string[],
): Record<string, unknown> | null {
  const executableIndex = findDirectShellExecutableIndex(
    tokens,
    isRgLikeExecutableToken,
  );
  if (executableIndex < 0) {
    return null;
  }

  let pattern: string | null = null;
  let glob: string | null = null;
  let index = executableIndex + 1;
  for (; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (isShellControlToken(token)) {
      break;
    }

    if (token === "--") {
      index += 1;
      break;
    }

    const regexpEquals = token.match(/^--(?:regexp|pattern)=(.+)$/i);
    if (regexpEquals?.[1]) {
      pattern = regexpEquals[1];
      continue;
    }

    const globEquals = token.match(/^--glob=(.+)$/i);
    if (globEquals?.[1]) {
      glob = normalizeShellInspectionPath(globEquals[1]);
      continue;
    }

    if (token === "-e" || token === "--regexp" || token === "--pattern") {
      const value = tokens[index + 1];
      if (value && !isShellControlToken(value)) {
        pattern = value;
        index += 1;
      }
      continue;
    }

    if (token === "-g" || token === "--glob") {
      const value = tokens[index + 1];
      if (value && !isShellControlToken(value)) {
        glob = normalizeShellInspectionPath(value);
        index += 1;
      }
      continue;
    }

    if (isShellOptionToken(token)) {
      if (shellGrepOptionConsumesValue(token)) {
        index += 1;
      }
      continue;
    }

    pattern = token;
    index += 1;
    break;
  }

  if (!pattern) {
    return null;
  }

  const path = glob ??
    chooseShellInspectionPath(tokens.slice(index)) ??
    chooseShellInspectionPath(tokens.slice(executableIndex + 1));
  return {
    pattern,
    ...(path ? { glob: path } : {}),
  };
}

const SHELL_GREP_LONG_OPTIONS_WITH_VALUE = new Set([
  "-m",
  "-g",
  "-t",
  "--after-context",
  "--before-context",
  "--context",
  "--glob",
  "--max-count",
  "--type",
  "--type-not",
]);

function shellGrepOptionConsumesValue(token: string): boolean {
  return token === "-A" ||
    token === "-B" ||
    token === "-C" ||
    SHELL_GREP_LONG_OPTIONS_WITH_VALUE.has(token.toLowerCase());
}

function parseSelectStringInspection(
  tokens: readonly string[],
): Record<string, unknown> | null {
  const executableIndex = findDirectShellExecutableIndex(
    tokens,
    isSelectStringExecutableToken,
  );
  if (executableIndex < 0) {
    return null;
  }

  const pattern = getNamedShellArgument(tokens, "-pattern", executableIndex);
  const path = getNamedShellArgument(tokens, "-path", executableIndex) ??
    getNamedShellArgument(tokens, "-literalpath", executableIndex) ??
    chooseShellInspectionPath(tokens.slice(executableIndex + 1));
  if (!pattern) {
    return null;
  }

  return {
    pattern,
    ...(path ? { glob: normalizeShellInspectionPath(path) } : {}),
  };
}

function parseGetContentSelectStringInspection(
  tokens: readonly string[],
): Record<string, unknown> | null {
  const getContentIndex = findDirectShellExecutableIndex(
    tokens,
    isGetContentExecutableToken,
  );
  const selectStringIndex = tokens.findIndex(isSelectStringExecutableToken);
  if (getContentIndex < 0 || selectStringIndex < 0) {
    return null;
  }

  const path = parseGetContentPath(tokens, getContentIndex);
  const pattern = getNamedShellArgument(tokens, "-pattern", selectStringIndex);
  if (!path || !pattern) {
    return null;
  }

  return {
    pattern,
    glob: path,
  };
}

function parseShellFileReadInspection(
  tokens: readonly string[],
): Record<string, unknown> | null {
  const getContentIndex = findDirectShellExecutableIndex(
    tokens,
    isGetContentExecutableToken,
  );
  if (getContentIndex >= 0) {
    const path = parseGetContentPath(tokens, getContentIndex);
    if (!path) {
      return null;
    }

    const skip = getNamedShellIntegerArgument(tokens, "-skip", getContentIndex);
    const first = getNamedShellIntegerArgument(tokens, "-first", getContentIndex);
    const totalCount =
      getNamedShellIntegerArgument(tokens, "-totalcount", getContentIndex) ??
        getNamedShellIntegerArgument(tokens, "-head", getContentIndex);
    return {
      path,
      ...(skip !== null && first !== null
        ? { startLine: skip + 1, endLine: skip + first }
        : totalCount !== null
          ? { startLine: 1, endLine: totalCount }
          : {}),
    };
  }

  const simpleReadIndex = findDirectShellExecutableIndex(
    tokens,
    isSimpleFileReadExecutableToken,
  );
  if (simpleReadIndex < 0) {
    return null;
  }

  const path = chooseShellInspectionPath(tokens.slice(simpleReadIndex + 1));
  return path ? { path } : null;
}

function parseGetContentPath(
  tokens: readonly string[],
  getContentIndex: number,
): string | null {
  const namedPath = getNamedShellArgument(tokens, "-path", getContentIndex) ??
    getNamedShellArgument(tokens, "-literalpath", getContentIndex);
  if (namedPath) {
    return normalizeShellInspectionPath(namedPath);
  }

  for (let index = getContentIndex + 1; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (isShellControlToken(token)) {
      break;
    }
    if (isShellOptionToken(token)) {
      if (SHELL_GET_CONTENT_OPTIONS_WITH_VALUE.has(token.toLowerCase())) {
        index += 1;
      }
      continue;
    }
    if (isLikelyShellInspectionPath(token)) {
      return normalizeShellInspectionPath(token);
    }
  }

  return null;
}

const SHELL_GET_CONTENT_OPTIONS_WITH_VALUE = new Set([
  "-path",
  "-literalpath",
  "-filter",
  "-include",
  "-exclude",
  "-totalcount",
  "-head",
  "-tail",
]);

function getNamedShellArgument(
  tokens: readonly string[],
  name: string,
  startIndex = 0,
): string | null {
  const lowerName = name.toLowerCase();
  for (let index = startIndex; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (isShellControlToken(token) && token !== "|") {
      break;
    }

    const lowerToken = token.toLowerCase();
    if (lowerToken === lowerName) {
      const value = tokens[index + 1];
      return value && !isShellControlToken(value) ? value : null;
    }

    if (lowerToken.startsWith(`${lowerName}=`)) {
      return token.slice(name.length + 1);
    }
  }

  return null;
}

function getNamedShellIntegerArgument(
  tokens: readonly string[],
  name: string,
  startIndex = 0,
): number | null {
  const value = getNamedShellArgument(tokens, name, startIndex);
  if (!value || !/^\d+$/.test(value)) {
    return null;
  }

  return Number.parseInt(value, 10);
}

function chooseShellInspectionPath(tokens: readonly string[]): string | null {
  for (const token of tokens) {
    if (isShellControlToken(token)) {
      break;
    }
    if (isShellOptionToken(token)) {
      continue;
    }
    if (isLikelyShellInspectionPath(token)) {
      return normalizeShellInspectionPath(token);
    }
  }

  return null;
}

function isLikelyShellInspectionPath(token: string): boolean {
  const value = stripShellTokenPunctuation(token);
  if (!value || value === "." || value === "..") {
    return false;
  }
  if (/^[A-Za-z0-9_-]+$/.test(value)) {
    return false;
  }

  return /[\\/]/.test(value) ||
    /\.[A-Za-z0-9]{1,8}$/.test(value) ||
    /\*\*?/.test(value);
}

function normalizeShellInspectionPath(path: string): string {
  return stripShellTokenPunctuation(path).replace(/\\/g, "/");
}

function stripShellTokenPunctuation(token: string): string {
  return token
    .trim()
    .replace(/^[({[]+/, "")
    .replace(/[),;\]]+$/, "")
    .replace(/:\d+(?::\d+)?$/, "");
}

function isRgLikeExecutableToken(token: string): boolean {
  return /^(?:rg|rg\.exe|grep|grep\.exe)$/i.test(stripShellExecutablePath(token));
}

function isSelectStringExecutableToken(token: string): boolean {
  return /^(?:select-string|sls)$/i.test(stripShellExecutablePath(token));
}

function isGetContentExecutableToken(token: string): boolean {
  return /^(?:get-content|gc|cat|type)$/i.test(stripShellExecutablePath(token));
}

function isSimpleFileReadExecutableToken(token: string): boolean {
  return /^(?:cat|type)$/i.test(stripShellExecutablePath(token));
}

function findDirectShellExecutableIndex(
  tokens: readonly string[],
  predicate: (token: string) => boolean,
): number {
  return tokens.findIndex((token, index) =>
    predicate(token) && isDirectShellExecutablePosition(tokens, index)
  );
}

function isDirectShellExecutablePosition(
  tokens: readonly string[],
  index: number,
): boolean {
  if (index === 0) {
    return true;
  }

  const previous = tokens[index - 1];
  return previous === "|" || previous === ";" || previous === "&";
}

function stripShellExecutablePath(token: string): string {
  return stripShellTokenPunctuation(token).split(/[\\/]/).at(-1) ?? token;
}

function isShellOptionToken(token: string): boolean {
  return /^-{1,2}[A-Za-z?]/.test(token);
}

function isShellControlToken(token: string): boolean {
  return token === "|" || token === ";" || token === "&";
}

function getEffectiveMaxRecoverySteps(params: {
  events: readonly SessionEvent[];
  maxRecoverySteps: number;
}): number {
  const shapeMatrixRecoveryExtra =
    hasRecoverableEditMismatchAfterShapeMatrixReadOnlyGate(params.events) ||
    hasShapeMatrixProtocolRecoveryAfterReadOnlyGate(params.events)
      ? EXTRA_RECOVERY_STEPS_AFTER_GATED_EDIT_MISMATCH
      : 0;
  const pythonEditSafetyExtra = hasPythonEditSafetyRecoveryPressure(params.events)
    ? EXTRA_RECOVERY_STEPS_AFTER_PYTHON_EDIT_SAFETY_GATE
    : 0;
  return params.maxRecoverySteps + shapeMatrixRecoveryExtra +
    pythonEditSafetyExtra;
}

function createShapeMatrixProtocolRecoveryDiagnostic(params: {
  events: readonly SessionEvent[];
  raw: string;
  classification: { recoverable: boolean };
}): ShapeMatrixProtocolRecoveryDiagnostic | null {
  if (
    !params.classification.recoverable ||
    !hasEvidenceShapeMatrixReadOnlyLoopGate(params.events) ||
    !/\bapply_patch\b/i.test(params.raw)
  ) {
    return null;
  }

  return {
    kind: "shape_matrix_protocol_recovery",
    action: "replace_range_required_after_read_only_gate",
    blockedTool: "apply_patch",
    message:
      "After the evidence shape-matrix read-only gate, prose plus apply_patch is a recovery dead end. Return exactly one replace_range tool JSON object using already-read path/startLine/endLine/content.",
  };
}

function recoverReplaceRangeOnlyTurn(params: {
  events: readonly SessionEvent[];
  raw: string;
  evidenceShapeMatrix: EvidenceShapeMatrix | null;
}): {
  turn: ToolCallStep;
  diagnostic: AnyReplaceRangeOnlyRecoveryDiagnostic;
} | null {
  const source = getActiveReplaceRangeOnlyRecoverySource({
    events: params.events,
    evidenceShapeMatrix: params.evidenceShapeMatrix,
    includeReadOnlyGateGuidance: true,
  });
  if (!source) {
    return null;
  }

  const replaceRangeStep = recoverFirstToolStepFromRaw(
    params.raw,
    (step) => step.tool === "replace_range",
  );
  if (!replaceRangeStep) {
    return null;
  }

  return {
    turn: replaceRangeStep,
    diagnostic: createReplaceRangeOnlyRecoveryDiagnostic({
      source,
      discardedTools: extractDiscardedToolNamesFromRaw({
        raw: params.raw,
        keptTool: "replace_range",
      }),
    }),
  };
}

function normalizeParsedTurnAfterReplaceRangeRequired(params: {
  events: readonly SessionEvent[];
  parsed: AgentTurn;
  evidenceShapeMatrix: EvidenceShapeMatrix | null;
}): {
  turn: ToolCallStep;
  diagnostic: AnyReplaceRangeOnlyRecoveryDiagnostic;
} | null {
  const source = getActiveReplaceRangeOnlyRecoverySource({
    events: params.events,
    evidenceShapeMatrix: params.evidenceShapeMatrix,
    includeReadOnlyGateGuidance: true,
  });
  if (!source || params.parsed.type !== "batch") {
    return null;
  }

  const replaceRangeIndex = params.parsed.steps.findIndex(
    (step) => step.tool === "replace_range",
  );
  if (replaceRangeIndex < 0) {
    return null;
  }

  const replaceRangeStep = params.parsed.steps[replaceRangeIndex];
  if (
    params.parsed.steps.length === 1 &&
    replaceRangeStep.tool === "replace_range"
  ) {
    return null;
  }

  return {
    turn: replaceRangeStep,
    diagnostic: createReplaceRangeOnlyRecoveryDiagnostic({
      source,
      discardedTools: params.parsed.steps
        .filter((_, index) => index !== replaceRangeIndex)
        .map((step) => step.tool),
    }),
  };
}

function createReplaceRangeOnlyRecoveryDiagnostic(params: {
  source: ReplaceRangeOnlyRecoverySource;
  discardedTools: readonly ToolName[];
}): AnyReplaceRangeOnlyRecoveryDiagnostic {
  if (params.source === "shape_matrix_read_only_gate") {
    return createShapeMatrixReplaceRangeOnlyRecoveryDiagnostic({
      discardedTools: params.discardedTools,
    });
  }

  const sourceLabel = params.source === "apply_patch_mismatch"
    ? "an apply_patch exact-string mismatch"
    : "a Python edit-safety recovery gate";
  const discardedReadOnlyTools = params.discardedTools.filter(
    (tool) => tool !== "replace_range" && tool !== "apply_patch" &&
      tool !== "write_file",
  );
  return {
    kind: "replace_range_only_recovery",
    action: "discard_detours_after_replace_range_required",
    source: params.source,
    keptTool: "replace_range",
    discardedTools: params.discardedTools,
    message:
      `After ${sourceLabel}, execution was narrowed to the first replace_range tool call. ` +
      (
        discardedReadOnlyTools.length > 0
          ? `Discarded read-only tools: ${discardedReadOnlyTools.join(", ")}. `
          : ""
      ) +
      "Do not continue read_file, grep, shell, verification, final, markdown, prose, or another apply_patch before the line-range edit. replace_range args must use content, not replacement.",
  };
}

function createShapeMatrixReplaceRangeOnlyRecoveryDiagnostic(params: {
  discardedTools: readonly ToolName[];
}): ShapeMatrixReplaceRangeOnlyRecoveryDiagnostic {
  const discardedReadOnlyTools = params.discardedTools.filter(
    (tool) => tool !== "replace_range" && tool !== "apply_patch" &&
      tool !== "write_file",
  );
  return {
    kind: "shape_matrix_replace_range_only_recovery",
    action: "discard_read_only_after_read_only_gate",
    keptTool: "replace_range",
    discardedTools: params.discardedTools,
    message:
      "After the evidence shape-matrix read-only gate, execution was narrowed to the first replace_range tool call. " +
      (
        discardedReadOnlyTools.length > 0
          ? `Discarded read-only tools: ${discardedReadOnlyTools.join(", ")}. `
          : ""
      ) +
      "Do not continue read_file, grep, shell, verification, final, markdown, or prose before the line-range edit. replace_range args must use content, not replacement.",
  };
}

function evaluateReplaceRangeOnlyToolGate(params: {
  step: ToolCallStep;
  events: readonly SessionEvent[];
  hasContentDiff: boolean;
  evidenceShapeMatrix: EvidenceShapeMatrix | null;
}): ReplaceRangeOnlyToolGateDiagnostic | null {
  if (params.step.tool === "replace_range") {
    return null;
  }

  const source = getActiveReplaceRangeOnlyRecoverySource({
    events: params.events,
    hasContentDiff: params.hasContentDiff,
    evidenceShapeMatrix: params.evidenceShapeMatrix,
  });
  if (!source) {
    return null;
  }
  if (source === "python_edit_safety") {
    return null;
  }

  const sourceLabel = source === "apply_patch_mismatch"
    ? "apply_patch exact-string mismatch"
    : "evidence shape-matrix recovery";
  return {
    kind: "replace_range_only_recovery",
    action: "block_non_replace_range_after_replace_range_required",
    source,
    blockedTool: params.step.tool,
    blockedArgs: params.step.args,
    message:
      `STOP. ${sourceLabel} already required the next executable action to be replace_range. ` +
      `Blocked ${params.step.tool}. Submit exactly one tool JSON object using replace_range with path/startLine/endLine/content. ` +
      "Do not call read_file, grep, shell, repo tools, list_files, verification, apply_patch, write_file, final, markdown, or prose before this line-range edit.",
  };
}

function getActiveReplaceRangeOnlyRecoverySource(params: {
  events: readonly SessionEvent[];
  hasContentDiff?: boolean;
  evidenceShapeMatrix?: EvidenceShapeMatrix | null;
  includeReadOnlyGateGuidance?: boolean;
}): ReplaceRangeOnlyRecoverySource | null {
  if (params.hasContentDiff ?? hasCurrentWorkspaceContentDiffEvidence(params.events)) {
    return null;
  }

  for (let index = params.events.length - 1; index >= 0; index -= 1) {
    const event = params.events[index];
    const toolName = event.toolCall?.toolName;
    if (
      event.role === "tool" &&
      event.toolResultOk !== false &&
      (toolName === "apply_patch" ||
        toolName === "replace_range" ||
        toolName === "write_file")
    ) {
      return null;
    }

    const diagnostics = event.diagnostics ?? [];
    const explicitSource = diagnostics
      .map((diagnostic) =>
        getReplaceRangeOnlySourceFromDiagnostic(diagnostic, {
          includeReadOnlyGateGuidance:
            params.includeReadOnlyGateGuidance ?? false,
        })
      )
      .find((source): source is ReplaceRangeOnlyRecoverySource => source !== null);
    if (explicitSource) {
      if (
        explicitSource === "apply_patch_mismatch" &&
        params.evidenceShapeMatrix
      ) {
        const candidate = parseSuggestedReplaceRangeCandidate(event.content);
        return candidate &&
            isCandidateCoveredByKnownShapeEvidence({
              candidate,
              events: params.events,
              matrix: params.evidenceShapeMatrix,
            })
          ? explicitSource
          : null;
      }
      return explicitSource;
    }

    if (diagnostics.some(isReplaceRangeRecoveryReadRequiredDiagnostic)) {
      return null;
    }

    if (
      event.role === "tool" &&
      event.toolResultOk === false &&
      toolName === "replace_range"
    ) {
      return null;
    }

    if (diagnostics.some(isApplyPatchMismatchReplaceRangeRequiredDiagnostic)) {
      const candidate = parseSuggestedReplaceRangeCandidate(event.content);
      if (!candidate) {
        return null;
      }

      if (
        params.evidenceShapeMatrix &&
        !isCandidateCoveredByKnownShapeEvidence({
          candidate,
          events: params.events,
          matrix: params.evidenceShapeMatrix,
        })
      ) {
        return null;
      }

      return "apply_patch_mismatch";
    }
  }

  return null;
}

function isApplyPatchMismatchReplaceRangeRequiredDiagnostic(
  diagnostic: Record<string, unknown>,
): boolean {
  return diagnostic.kind === "recoverable_edit_failure" &&
    diagnostic.action === "apply_patch_mismatch_replace_range_required";
}

function isReplaceRangeRecoveryReadRequiredDiagnostic(
  diagnostic: Record<string, unknown>,
): boolean {
  return diagnostic.kind === "evidence_shape_matrix_gate" &&
    typeof diagnostic.message === "string" &&
    diagnosticMessageRequiresTool(diagnostic.message, "read_file");
}

function diagnosticMessageRequiresTool(
  message: string,
  toolName: ToolName,
): boolean {
  return diagnosticMessageHasNextToolMustBe(message, toolName) ||
    diagnosticMessageHasNextResponseUsingTool(message, toolName);
}

function diagnosticMessageHasNextToolMustBe(
  message: string,
  toolName: ToolName,
): boolean {
  const escapedToolName = escapeRegExp(toolName);
  return new RegExp(
    `\\bNEXT TOOL MUST BE\\b[\\s\\S]{0,120}\\b${escapedToolName}\\b`,
    "i",
  ).test(message);
}

function diagnosticMessageHasNextResponseUsingTool(
  message: string,
  toolName: ToolName,
): boolean {
  const escapedToolName = escapeRegExp(toolName);
  return new RegExp(
    `\\bNext response must be\\b[\\s\\S]{0,180}\\busing\\s+(?:tool=)?${escapedToolName}\\b`,
    "i",
  ).test(message);
}

function parseSuggestedReplaceRangeCandidate(
  content: string,
): SuggestedReplaceRangeCandidate | null {
  const match = content.match(
    /\bSUGGESTED_REPLACE_RANGE_CANDIDATE:\s*(\{[^\n]*\})/i,
  );
  if (!match?.[1]) {
    return null;
  }

  let candidate: unknown;
  try {
    candidate = JSON.parse(match[1]);
  } catch {
    return null;
  }
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return null;
  }

  const payload = candidate as Record<string, unknown>;
  const path = typeof payload.path === "string" ? payload.path.trim() : "";
  const rawContent = payload.content;
  const startLine = coerceToolLineNumber(payload.startLine);
  const endLine = coerceToolLineNumber(payload.endLine);
  if (
    !path ||
    typeof rawContent !== "string" ||
    startLine === null ||
    endLine === null ||
    rawContent.trim() === "..."
  ) {
    return null;
  }

  return {
    path,
    startLine,
    endLine,
    content: rawContent,
  };
}

function isCandidateCoveredByKnownShapeEvidence(params: {
  candidate: SuggestedReplaceRangeCandidate;
  events: readonly SessionEvent[];
  matrix: EvidenceShapeMatrix;
}): boolean {
  const candidatePathMatchesMatrixTarget = params.matrix.targetFiles.some((file) =>
    pathsMatchForAgent(params.candidate.path, file)
  );
  if (!candidatePathMatchesMatrixTarget) {
    return false;
  }

  return params.events.some((event) =>
    collectReadFileCoverageRangesForCandidate({
      event,
      candidatePath: params.candidate.path,
    }).some((range) =>
      params.candidate.startLine >= range.startLine &&
      params.candidate.endLine <= range.endLine
    )
  );
}

function collectReadFileCoverageRangesForCandidate(params: {
  event: SessionEvent;
  candidatePath: string;
}): readonly { startLine: number; endLine: number }[] {
  const event = params.event;
  if (
    event.role !== "tool" ||
    event.toolResultOk === false ||
    event.toolCall?.toolName !== "read_file"
  ) {
    return [];
  }

  const readPath = extractReadFileContentPathForAgent(event.content) ??
    (typeof event.toolCall.args.path === "string" ? event.toolCall.args.path : "");
  if (readPath && !pathsMatchForAgent(params.candidatePath, readPath)) {
    return [];
  }

  const ranges: { startLine: number; endLine: number }[] = [];
  const argStartLine = coerceToolLineNumber(event.toolCall.args.startLine);
  const argEndLine = coerceToolLineNumber(event.toolCall.args.endLine);
  if (argStartLine !== null && argEndLine !== null && argEndLine >= argStartLine) {
    ranges.push({ startLine: argStartLine, endLine: argEndLine });
  }

  const symbolRange = extractReadFileSymbolHeaderRangeForAgent(event.content);
  if (symbolRange) {
    ranges.push(symbolRange);
  }

  const numberedLines = extractNumberedToolLineNumbersForAgent(event.content);
  if (numberedLines.length > 0) {
    ranges.push({
      startLine: Math.min(...numberedLines),
      endLine: Math.max(...numberedLines),
    });
  }

  return ranges;
}

function extractReadFileContentPathForAgent(content: string): string | null {
  const match = content.match(/(?:^|\n)FILE\s+([^\r\n]+)/);
  return match?.[1]?.trim() || null;
}

function extractReadFileSymbolHeaderRangeForAgent(
  content: string,
): { startLine: number; endLine: number } | null {
  const match = content.match(
    /(?:^|\n)SYMBOL\s+[^|\r\n]+?\s*\|[^\r\n]*\blines=(\d+)-(\d+)/,
  );
  const startLine = coerceToolLineNumber(match?.[1]);
  const endLine = coerceToolLineNumber(match?.[2]);
  if (startLine === null || endLine === null || endLine < startLine) {
    return null;
  }
  return { startLine, endLine };
}

function extractNumberedToolLineNumbersForAgent(content: string): readonly number[] {
  const lines: number[] = [];
  for (const line of content.split(/\r?\n/)) {
    const match = line.match(/^\s*(\d+):\s?/);
    const lineNumber = coerceToolLineNumber(match?.[1]);
    if (lineNumber !== null) {
      lines.push(lineNumber);
    }
  }
  return lines;
}

function pathsMatchForAgent(candidatePath: string, requiredPath: string): boolean {
  const candidate = normalizePathForAgentMatching(candidatePath);
  const required = normalizePathForAgentMatching(requiredPath);
  return candidate === required ||
    candidate.endsWith(`/${required}`) ||
    required.endsWith(`/${candidate}`);
}

function normalizePathForAgentMatching(path: string): string {
  return path
    .replace(/\\/g, "/")
    .replace(/^[A-Za-z]:/, "")
    .replace(/^\/+/, "")
    .replace(/^\.\//, "")
    .trim()
    .toLowerCase();
}

function getReplaceRangeOnlySourceFromDiagnostic(
  diagnostic: Record<string, unknown>,
  options: { includeReadOnlyGateGuidance?: boolean } = {},
): ReplaceRangeOnlyRecoverySource | null {
  if (
    diagnostic.kind === "replace_range_only_recovery" &&
    typeof diagnostic.source === "string" &&
    isReplaceRangeOnlyRecoverySource(diagnostic.source)
  ) {
    return diagnostic.source;
  }

  if (
    diagnostic.kind === "shape_matrix_replace_range_only_recovery" ||
    (
      diagnostic.kind === "shape_matrix_protocol_recovery" &&
      diagnostic.action === "replace_range_required_after_read_only_gate"
    )
  ) {
    return "shape_matrix_read_only_gate";
  }

  if (
    diagnostic.kind === "evidence_shape_matrix_gate" &&
    diagnostic.action === "read_only_loop_after_shape_matrix_evidence" &&
    typeof diagnostic.message === "string" &&
    (
      options.includeReadOnlyGateGuidance
        ? diagnosticMessageRequiresTool(diagnostic.message, "replace_range")
        : diagnosticMessageHasNextToolMustBe(diagnostic.message, "replace_range")
    )
  ) {
    return "shape_matrix_read_only_gate";
  }

  if (
    diagnostic.kind === "evidence_shape_matrix_gate" &&
    diagnostic.action === "python_edit_safety_minimal_replace_range_retry" &&
    typeof diagnostic.message === "string" &&
    diagnosticMessageRequiresTool(diagnostic.message, "replace_range")
  ) {
    return "python_edit_safety";
  }

  return null;
}

function isReplaceRangeOnlyRecoverySource(
  value: string,
): value is ReplaceRangeOnlyRecoverySource {
  return value === "apply_patch_mismatch" ||
    value === "python_edit_safety" ||
    value === "shape_matrix_read_only_gate";
}

function extractDiscardedToolNamesFromRaw(params: {
  raw: string;
  keptTool: ToolName;
}): readonly ToolName[] {
  const allTools = extractToolNamesFromRaw(params.raw);
  let kept = false;
  return allTools.filter((tool) => {
    if (!kept && tool === params.keptTool) {
      kept = true;
      return false;
    }
    return true;
  });
}

function extractToolNamesFromRaw(raw: string): readonly ToolName[] {
  const toolNames = new Set<string>(knownToolNames);
  const tools: ToolName[] = [];
  const patterns = [
    /"tool"\s*:\s*"([^"]+)"/gi,
    /"type"\s*:\s*"([^"]+)"/gi,
  ];
  for (const pattern of patterns) {
    for (const match of raw.matchAll(pattern)) {
      const candidate = match[1];
      if (candidate && toolNames.has(candidate)) {
        tools.push(candidate as ToolName);
      }
    }
  }
  return tools;
}

function createNoDiffFinalWriteEvidenceDiagnostic(params: {
  task: string;
  finalSummary: string;
  finalArtifact: unknown;
  events: readonly SessionEvent[];
  hasContentDiff: boolean;
}): NoDiffFinalWriteEvidenceDiagnostic | null {
  if (params.hasContentDiff) {
    return null;
  }

  const hasPriorWriteAttempt = hasPriorRepositoryWriteAttempt(params.events);
  const changeOriented = isChangeOrientedTask(params.task);
  if (!hasPriorWriteAttempt && !changeOriented) {
    return null;
  }

  if (
    finalClaimsRepositoryMutationOrPassedVerification({
      summary: params.finalSummary,
      artifact: params.finalArtifact,
    })
  ) {
    return {
      kind: "final_without_write_tool_evidence",
      action: "recover_before_final",
      trigger: "claimed_repository_mutation_or_verification",
      claimedSummaryExcerpt: excerptForDiagnostic(params.finalSummary),
      hasPriorRepositoryWriteAttempt: hasPriorWriteAttempt,
      message:
        "Final response claimed repository edits, a present diff, or passing verification, but no repository write-tool evidence or content diff exists in this Agent run.",
    };
  }

  const postInspectionState = getPostInspectionEditDecisionState(params.events);
  if (
    changeOriented &&
    postInspectionState.active &&
    finalAbandonsChangeOrientedTask({
      summary: params.finalSummary,
      artifact: params.finalArtifact,
    })
  ) {
    return {
      kind: "final_without_write_tool_evidence",
      action: "recover_before_final",
      trigger: "abandoned_change_after_post_inspection",
      claimedSummaryExcerpt: excerptForDiagnostic(params.finalSummary),
      hasPriorRepositoryWriteAttempt: hasPriorWriteAttempt,
      message:
        "Final response abandoned a change-oriented task after implementation and test-oracle context was available, but no repository write-tool evidence or content diff exists in this Agent run.",
    };
  }

  return null;
}

function formatNoDiffFinalWriteEvidenceGateEventContent(
  diagnostic: NoDiffFinalWriteEvidenceDiagnostic,
): string {
  const isAbandonedPostInspection =
    diagnostic.trigger === "abandoned_change_after_post_inspection";
  const rationale = isAbandonedPostInspection
    ? "Rationale: Finalization was blocked because this is a change-oriented task, implementation/test context is already available, but no repository write-tool evidence or content diff exists."
    : "Rationale: Finalization was blocked because the claimed repository change is not backed by this Agent run's tool evidence.";
  const nextStepGuidance = isAbandonedPostInspection
    ? [
        "Choose apply_patch or replace_range now, or one missing exact read_file(symbol/startLine-endLine) if the edit range is genuinely missing.",
        "Do not finalize, apologize, verify, or claim tests passed until a real content diff exists.",
      ]
    : [
        "If exact edit context is already known, call a minimal repository write tool such as replace_range, apply_patch, or write_file.",
        "If exact line or symbol context is missing, call one targeted read_file first; do not finalize, verify, or claim tests passed until a real content diff exists.",
      ];
  return [
    "Tool final_write_evidence_gate",
    rationale,
    "Result:",
    "ERROR:",
    diagnostic.message,
    "",
    "The previous final response is not accepted as completion.",
    "Next response must be exactly one JSON tool call.",
    ...nextStepGuidance,
    `Claimed final excerpt: ${diagnostic.claimedSummaryExcerpt}`,
    `DIAGNOSTIC_JSON: ${JSON.stringify(diagnostic)}`,
  ].join("\n");
}

function formatPostInspectionEditDecisionGateEventContent(params: {
  diagnostic: PostInspectionEditDecisionGateDiagnostic;
  events: readonly SessionEvent[];
}): string {
  const diagnostic = params.diagnostic;
  const editDecisionEvidence =
    formatPostInspectionEditDecisionEvidenceFromPriorGrep({
      diagnostic,
      events: params.events,
    });
  return [
    "Tool post_inspection_edit_decision_gate",
    "Rationale: Implementation and test oracle context are already available, so the next step must collapse to edit-decision instead of broad exploration.",
    "Result:",
    "ERROR:",
    diagnostic.message,
    "",
    "Next response must be exactly one JSON tool call.",
    "Choose one of: apply_patch, replace_range, or one missing exact read_file(symbol/startLine-endLine) or grep(path=<already-read file>) if the edit range is genuinely missing.",
    "Do not use repo_* tools, list_files, shell verification, broad grep, full-file read_file, repeated same-path read_file, write_file, markdown, or prose before the first edit.",
    ...(editDecisionEvidence ? ["", editDecisionEvidence] : []),
    `Implementation paths already read: ${diagnostic.implementationPaths.join(", ") || "(none)"}`,
    `Test oracle paths already read: ${diagnostic.testOraclePaths.join(", ") || "(none)"}`,
    `Already-read paths: ${diagnostic.alreadyReadPaths.join(", ") || "(none)"}`,
    `DIAGNOSTIC_JSON: ${JSON.stringify(diagnostic)}`,
  ].join("\n");
}

function formatPostInspectionEditDecisionEvidenceFromPriorGrep(params: {
  diagnostic: PostInspectionEditDecisionGateDiagnostic;
  events: readonly SessionEvent[];
}): string | null {
  const diagnostic = params.diagnostic;
  if (
    diagnostic.action !==
      "block_extra_narrow_read_after_implementation_and_test_read" ||
    diagnostic.blockedTool !== "read_file"
  ) {
    return null;
  }

  const blockedPath = getToolPathArg(diagnostic.blockedArgs);
  if (!blockedPath) {
    return null;
  }

  const startLine = coerceToolLineNumber(diagnostic.blockedArgs.startLine);
  const endLine = coerceToolLineNumber(diagnostic.blockedArgs.endLine);
  const evidenceLines = collectPostInspectionPriorGrepEvidenceLines({
    events: params.events,
    blockedPath,
    startLine,
    endLine,
  });
  if (evidenceLines.length === 0) {
    return null;
  }

  return [
    "Edit-decision evidence from prior grep for blocked read target:",
    ...evidenceLines.map((line) => `- ${line}`),
    "These lines were already available from earlier grep output; use them with the implementation/test reads to choose apply_patch or replace_range now.",
  ].join("\n");
}

function collectPostInspectionPriorGrepEvidenceLines(params: {
  events: readonly SessionEvent[];
  blockedPath: string;
  startLine: number | null;
  endLine: number | null;
}): readonly string[] {
  const normalizedBlockedPath = normalizePostInspectionPath(params.blockedPath);
  const exactRange =
    params.startLine !== null &&
    params.endLine !== null &&
    params.endLine >= params.startLine
      ? { startLine: params.startLine, endLine: params.endLine }
      : null;
  const inRangeLines: string[] = [];
  const samePathLines: string[] = [];
  const seen = new Set<string>();

  for (const event of params.events) {
    if (
      event.role !== "tool" ||
      event.toolResultOk === false ||
      event.toolCall?.toolName !== "grep"
    ) {
      continue;
    }

    for (const rawLine of event.content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || seen.has(line)) {
        continue;
      }
      const parsedLine = parseGrepResultLineForPathAndLineNumber(line);
      if (
        !parsedLine ||
        !pathsMatchForAgent(parsedLine.path, normalizedBlockedPath)
      ) {
        continue;
      }
      seen.add(line);
      if (
        exactRange &&
        parsedLine.lineNumber >= exactRange.startLine &&
        parsedLine.lineNumber <= exactRange.endLine
      ) {
        inRangeLines.push(line);
      } else {
        samePathLines.push(line);
      }
    }
  }

  const prioritizedLines = [...inRangeLines, ...samePathLines];
  const selectedLines: string[] = [];
  let totalChars = 0;
  for (const line of prioritizedLines) {
    const nextTotalChars = totalChars + line.length;
    if (selectedLines.length >= 8 || nextTotalChars > 1200) {
      break;
    }
    selectedLines.push(line);
    totalChars = nextTotalChars;
  }
  return selectedLines;
}

function parseGrepResultLineForPathAndLineNumber(
  line: string,
): { path: string; lineNumber: number } | null {
  const match = line.match(/^(.+?):(\d+):/);
  if (!match) {
    return null;
  }
  const lineNumber = Number.parseInt(match[2] ?? "", 10);
  if (!Number.isFinite(lineNumber)) {
    return null;
  }
  return {
    path: normalizePostInspectionPath(match[1] ?? ""),
    lineNumber,
  };
}

function isChangeOrientedTask(task: string): boolean {
  return [
    /\bfix\b[\s\S]{0,160}\b(?:issue|bug|failure|test|repository|repo)\b/i,
    /\bmake\b[\s\S]{0,120}\b(?:change|edit|fix|patch|fail-to-pass|tests?\s+pass)\b/i,
    /\b(?:implement|modify|edit|patch|repair)\b[\s\S]{0,120}\b(?:code|file|repository|repo|source|tests?)\b/i,
    /\bdo not only explain\b[\s\S]{0,120}\bmake the change\b/i,
    /\bswe-?bench\b/i,
  ].some((pattern) => pattern.test(task));
}

function hasPriorRepositoryWriteAttempt(
  events: readonly SessionEvent[],
): boolean {
  return events.some((event) => {
    const toolName = event.toolCall?.toolName;
    if (
      toolName === "apply_patch" ||
      toolName === "replace_range" ||
      toolName === "write_file"
    ) {
      return true;
    }

    return (event.diagnostics ?? []).some(
      (diagnostic) =>
        diagnostic.kind === "shell_write_intent_without_effect" ||
        diagnostic.kind === "python_edit_safety_violation",
    );
  });
}

function finalClaimsRepositoryMutationOrPassedVerification(params: {
  summary: string;
  artifact: unknown;
}): boolean {
  const text = [params.summary, stringifyDiagnosticSubject(params.artifact)]
    .filter((part) => part.trim().length > 0)
    .join("\n");
  if (!text.trim()) {
    return false;
  }

  return [
    /\b(?:patched|fixed|implemented|updated|modified|changed|edited|added|removed|wrote|created)\b/i,
    /\b(?:auditable\s+diff|diff\s+(?:is\s+|was\s+)?present|diff\s+exists|changed\s+files?)\b/i,
    /\b(?:pytest|tests?|checks?|build|npm(?:\.cmd)?|verification\s+command)\b.{0,80}\b(?:passed|green|succeeded)\b/i,
    /\b(?:passed|green|succeeded)\b.{0,80}\b(?:pytest|tests?|checks?|build|npm(?:\.cmd)?|verification\s+command)\b/i,
    /\bverification\s+(?:passed|green|succeeded)\b/i,
  ].some((pattern) => pattern.test(text));
}

function finalAbandonsChangeOrientedTask(params: {
  summary: string;
  artifact: unknown;
}): boolean {
  const text = [params.summary, stringifyDiagnosticSubject(params.artifact)]
    .filter((part) => part.trim().length > 0)
    .join("\n");
  if (!text.trim()) {
    return false;
  }

  return [
    /\b(?:i(?:'|\u2019)?m\s+sorry|sorry)\b/i,
    /\b(?:can(?:'|\u2019)?t|cannot|unable\s+to)\s+(?:complete|continue|proceed|perform|edit|modify|fix|make\s+the\s+change)\b/i,
    /\b(?:have\s+to|must)\s+stop\b/i,
    /\bstop\s+here\b/i,
    /\b(?:incorrect|wrong|invalid)\s+tool\b/i,
    /\btool[-\s]?only\s+json\s+workflow\b/i,
    /\bno\s+longer\s+continue\b/i,
  ].some((pattern) => pattern.test(text));
}

function stringifyDiagnosticSubject(value: unknown): string {
  if (value === undefined || value === null) {
    return "";
  }
  if (typeof value === "string") {
    return value;
  }
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
}

function excerptForDiagnostic(value: string, maxLength = 240): string {
  const normalized = value.trim().replace(/\s+/g, " ");
  return normalized.length > maxLength
    ? `${normalized.slice(0, maxLength)}...`
    : normalized;
}

function hasEvidenceShapeMatrixReadOnlyLoopGate(
  events: readonly SessionEvent[],
): boolean {
  return events.some(hasEvidenceShapeMatrixReadOnlyLoopGateDiagnostic);
}

function hasShapeMatrixProtocolRecoveryAfterReadOnlyGate(
  events: readonly SessionEvent[],
): boolean {
  return events.some((event) =>
    (event.diagnostics ?? []).some(
      (diagnostic) =>
        diagnostic.kind === "shape_matrix_protocol_recovery" &&
        diagnostic.action === "replace_range_required_after_read_only_gate",
    ),
  );
}

function hasPythonEditSafetyRecoveryPressure(
  events: readonly SessionEvent[],
): boolean {
  return events.some((event) =>
    (event.diagnostics ?? []).some(
      (diagnostic) =>
        diagnostic.kind === "python_edit_safety_violation" ||
        (
          diagnostic.kind === "evidence_shape_matrix_gate" &&
          diagnostic.action === "python_edit_safety_minimal_replace_range_retry"
        ),
    )
  );
}

function hasRecoverableEditMismatchAfterShapeMatrixReadOnlyGate(
  events: readonly SessionEvent[],
): boolean {
  let observedShapeMatrixReadOnlyGate = false;

  for (const event of events) {
    if (hasEvidenceShapeMatrixReadOnlyLoopGateDiagnostic(event)) {
      observedShapeMatrixReadOnlyGate = true;
      continue;
    }

    if (
      observedShapeMatrixReadOnlyGate &&
      isRecoverableEditMismatchToolEvent(event)
    ) {
      return true;
    }
  }

  return false;
}

function hasEvidenceShapeMatrixReadOnlyLoopGateDiagnostic(
  event: SessionEvent,
): boolean {
  return (event.diagnostics ?? []).some((diagnostic) =>
    diagnostic.kind === "evidence_shape_matrix_gate" &&
    diagnostic.action === "read_only_loop_after_shape_matrix_evidence"
  );
}

function isRecoverableEditMismatchToolEvent(event: SessionEvent): boolean {
  if (
    event.role !== "tool" ||
    event.toolResultOk !== false ||
    !event.toolCall ||
    (event.toolCall.toolName !== "apply_patch" &&
      event.toolCall.toolName !== "replace_range")
  ) {
    return false;
  }

  return isRecoverableEditFailureMessage(event.toolCall.toolName, event.content) ||
    (event.diagnostics ?? []).some((diagnostic) =>
      diagnostic.kind === "python_edit_safety_violation"
    );
}

function formatToolErrorEventContent(params: {
  toolName: ToolName;
  rationale?: string;
  args: Record<string, unknown>;
  message: string;
  batchInfo?: { index: number; total: number };
}): string {
  const lines = [
    ...formatBatchHeader(params.batchInfo),
    `Tool ${params.toolName}`,
    `Rationale: ${params.rationale ?? "No rationale provided."}`,
    "Result:",
  ];

  if (
    params.toolName === "shell" &&
    typeof params.args.command === "string" &&
    params.args.command.trim().length > 0
  ) {
    lines.push("COMMAND:");
    lines.push(params.args.command.trim());
    lines.push("");
  }

  lines.push("ERROR:");
  lines.push(params.message);
  return lines.join("\n");
}

function formatToolResultEventContent(params: {
  toolName: ToolName;
  rationale?: string;
  result: string;
  batchInfo?: { index: number; total: number };
  diagnostics?: readonly Record<string, unknown>[];
}): string {
  const diagnosticLines = (params.diagnostics ?? []).map(
    (diagnostic) => `DIAGNOSTIC_JSON: ${JSON.stringify(diagnostic)}`,
  );
  return [
    ...formatBatchHeader(params.batchInfo),
    `Tool ${params.toolName}`,
    `Rationale: ${params.rationale ?? "No rationale provided."}`,
    "Result:",
    params.result,
    ...diagnosticLines,
  ].join("\n");
}

function createRecoverableEditFailureDiagnostics(params: {
  step: ToolCallStep;
  result: ToolResult;
}): readonly RecoverableEditFailureDiagnostic[] {
  if (
    params.result.ok ||
    params.step.tool !== "apply_patch" ||
    !isApplyPatchSearchStringMismatchMessage(params.result.content)
  ) {
    return [];
  }

  return [
    {
      kind: "recoverable_edit_failure",
      action: "apply_patch_mismatch_replace_range_required",
      failedTool: params.step.tool,
      message:
        "Do not retry apply_patch after this exact-string mismatch. Use the suggested replace_range candidate with path/startLine/endLine/content, or one targeted read_file to recover exact line context, then issue a minimal replace_range edit before finalizing. Do not use a top-level patch field or replacement field.",
    },
  ];
}

function isApplyPatchSearchStringMismatchMessage(message: string): boolean {
  return /\bsearch string not found in\b/i.test(message);
}

function formatBatchHeader(
  batchInfo: { index: number; total: number } | undefined,
): string[] {
  return batchInfo ? [`Batch item ${batchInfo.index}/${batchInfo.total}`] : [];
}

type BatchTruncatedDiagnostic = {
  kind: "serial_tool_batch_truncated";
  executed_count: number;
  total_count: number;
  reason: string;
  executed_tools: ToolName[];
  remaining_tools: ToolName[];
};

function createBatchTruncatedDiagnostic(params: {
  toolSteps: readonly ToolCallStep[];
  executedCount: number;
  reason: string;
}): BatchTruncatedDiagnostic {
  return {
    kind: "serial_tool_batch_truncated",
    executed_count: params.executedCount,
    total_count: params.toolSteps.length,
    reason: params.reason,
    executed_tools: params.toolSteps
      .slice(0, params.executedCount)
      .map((step) => step.tool),
    remaining_tools: params.toolSteps
      .slice(params.executedCount)
      .map((step) => step.tool),
  };
}

function formatBatchTruncatedEventContent(params: {
  diagnostic: BatchTruncatedDiagnostic;
}): string {
  const diagnosticJson = JSON.stringify(params.diagnostic);
  return [
    "Tool batch",
    "Rationale: Serial tool batch execution stopped before all requested tools ran.",
    "Result:",
    `Executed ${params.diagnostic.executed_count} of ${params.diagnostic.total_count} requested tool calls.`,
    `Reason: ${params.diagnostic.reason}.`,
    `Remaining tools: ${params.diagnostic.remaining_tools.join(", ") || "(none)"}.`,
    `DIAGNOSTIC_JSON: ${diagnosticJson}`,
    "The remaining tool calls were not executed; decide the next best step from the tool results already returned.",
  ].join("\n");
}

function formatProtocolErrorEventContent(
  raw: string,
  error: unknown,
  options: {
    shapeMatrixProtocolRecoveryDiagnostic?: ShapeMatrixProtocolRecoveryDiagnostic | null;
  } = {},
): string {
  const message = error instanceof Error ? error.message : "Protocol parsing failed.";
  const classification = getAgentProtocolParseErrorClassification(error);
  const rawPreview = raw.trim().length > 1200
    ? `${raw.trim().slice(0, 1200)}\n... [truncated]`
    : raw.trim();
  const protocolSpecificGuidance =
    classification.category === "tool-final-mixed"
      ? [
        "Do not emit final/summary content in the same response as tool calls.",
        "After requesting tools, wait for tool results before continuing or finalizing.",
        "Your next response must be exactly one JSON object.",
        "If you need multiple tools, use one batch object with type=batch and a steps array.",
      ]
      : classification.category === "multiple-json"
        ? [
          "Do not emit adjacent JSON objects in one response.",
          "Your next response must be exactly one JSON object.",
          "If you need multiple tools, use one batch object with type=batch and a steps array.",
        ]
        : [];
  const shapeMatrixProtocolGuidance =
    options.shapeMatrixProtocolRecoveryDiagnostic
      ? [
        "The previous response looked like prose plus an apply_patch attempt after the shape-matrix read-only gate.",
        "Do not retry apply_patch in this state.",
        "Your next response must be exactly one tool JSON object using tool=replace_range with already-read path/startLine/endLine/content.",
        "replace_range requires content; do not use replacement.",
        "Do not use read_file, grep, shell, verification, final, markdown, or prose before that replace_range edit.",
      ]
      : [];
  const diagnostic = classification.category === "tool-final-mixed"
    ? {
      kind: "final_before_tool_results_protocol_error",
      message:
        "The assistant emitted tool action payloads and a final/summary in the same response before tool results were available.",
      raw_excerpt: rawPreview,
      invariant:
        "Request tool call(s), wait for their results, then continue with edits or final only after observing the results.",
    }
    : null;
  const diagnostics = [
    ...(diagnostic ? [diagnostic] : []),
    ...(options.shapeMatrixProtocolRecoveryDiagnostic
      ? [options.shapeMatrixProtocolRecoveryDiagnostic]
      : []),
  ];

  return [
    "Tool protocol",
    "Rationale: The previous assistant response did not match the required agent JSON protocol.",
    "Result:",
    "ERROR:",
    message,
    "",
    "CLASSIFICATION:",
    `category=${classification.category}`,
    `recoverable=${classification.recoverable ? "true" : "false"}`,
    "",
    "Return one valid protocol turn and nothing else.",
    "A valid turn is either one final JSON object, one tool JSON object, or a tool-only batch of up to three tool JSON objects.",
    "Do not wrap it in markdown fences.",
    "Do not emit placeholders like [...], prose, or mixed tool/final payloads.",
    ...protocolSpecificGuidance,
    ...shapeMatrixProtocolGuidance,
    ...diagnostics.map(
      (protocolDiagnostic) =>
        `DIAGNOSTIC_JSON: ${JSON.stringify(protocolDiagnostic)}`,
    ),
    "",
    "RAW RESPONSE:",
    rawPreview || "(empty response)",
  ].join("\n");
}

function formatExecutableToolOnlyAssistantContent(parsed: AgentTurn): string {
  if (parsed.type === "batch") {
    return JSON.stringify({
      type: "batch",
      steps: parsed.steps.map((step) => ({
        type: "tool",
        tool: step.tool,
        args: step.args,
        ...(step.rationale ? { rationale: step.rationale } : {}),
      })),
    });
  }

  if (parsed.type === "tool") {
    return JSON.stringify({
      type: "tool",
      tool: parsed.tool,
      args: parsed.args,
      ...(parsed.rationale ? { rationale: parsed.rationale } : {}),
    });
  }

  return JSON.stringify({
    type: "final",
    summary: parsed.summary,
    ...(typeof parsed.artifact === "undefined" ? {} : { artifact: parsed.artifact }),
  });
}

function formatIgnoredSameTurnFinalEventContent(): string {
  return [
    "Tool protocol",
    "Rationale: Same-turn final/summary content was ignored because tool calls must run first.",
    "Result:",
    "Ignored the same-turn final/summary payload and preserved the executable tool call(s). Continue only after the tool results are available.",
    "Next response must be exactly one JSON object.",
    "If you need multiple tools, use one batch object with type=batch and a steps array of up to three tool calls.",
    "Do not include any final/summary field, including an empty summary placeholder, while tool results are still pending.",
  ].join("\n");
}

function formatRecoveredBatchNormalizationEventContent(params: {
  recoveredBatch: { steps: readonly ToolCallStep[] };
}): string {
  const keptTools = params.recoveredBatch.steps.map((step) => step.tool);
  return [
    "Tool protocol",
    "Rationale: Non-compliant multi-tool JSON was normalized into one explicit batch object so execution can continue without preserving the bad shape in assistant history.",
    "Result:",
    `Recovered ${params.recoveredBatch.steps.length} tool call(s) into one explicit batch payload.`,
    "Only the first recoverable executable turn was kept; trailing structured payloads were discarded.",
    `Kept tools: ${keptTools.join(", ")}.`,
    "Future multi-tool turns must return exactly one JSON object with type=batch and a steps array of up to three tool calls.",
    "The discarded raw payload is available only in the agent trace, not in prompt history.",
  ].join("\n");
}

function formatReplaceRangeOnlyRecoveryEventContent(params: {
  raw: string;
  diagnostic: AnyReplaceRangeOnlyRecoveryDiagnostic;
}): string {
  const rawPreview = params.raw.trim().length > 800
    ? `${params.raw.trim().slice(0, 800)}\n... [truncated]`
    : params.raw.trim();
  const rationale = params.diagnostic.kind === "shape_matrix_replace_range_only_recovery"
    ? "Evidence shape-matrix read-only gate already required a line-range repository edit."
    : params.diagnostic.source === "apply_patch_mismatch"
      ? "apply_patch exact-string mismatch already provided or required a line-range repository edit."
      : "Python edit-safety recovery already required a minimal same-file line-range edit.";
  return [
    "Tool protocol",
    `Rationale: ${rationale}`,
    "Result:",
    "Recovered the first replace_range tool call and discarded read-only/prose detours so execution can continue with the required minimal edit path.",
    "replace_range args must use content, not replacement.",
    `Discarded tools: ${params.diagnostic.discardedTools.join(", ") || "(unknown from adjacent raw payloads)"}.`,
    `DIAGNOSTIC_JSON: ${JSON.stringify(params.diagnostic)}`,
    "",
    "RAW RESPONSE:",
    rawPreview || "(empty response)",
  ].join("\n");
}

function formatReplaceRangeOnlyToolGateEventContent(
  diagnostic: ReplaceRangeOnlyToolGateDiagnostic,
): string {
  return [
    "Tool replace_range_only_recovery",
    "Rationale: A prior recovery result already constrained the next executable action to replace_range.",
    "Result:",
    "ERROR:",
    diagnostic.message,
    `Blocked action: ${diagnostic.blockedTool}`,
    `DIAGNOSTIC_JSON: ${JSON.stringify(diagnostic)}`,
  ].join("\n");
}

function createFirstTurnStructuredRetryTargetDiagnostic(params: {
  parsed: AgentTurn;
  events: readonly SessionEvent[];
  structuredRetryTargetGate: StructuredRetryTargetGate | null;
  evidenceShapeMatrix: EvidenceShapeMatrix | null;
}): StructuredRetryTargetGateViolation | null {
  const firstStep = params.parsed.type === "batch"
    ? params.parsed.steps[0] ?? null
    : params.parsed.type === "tool"
      ? params.parsed
      : null;
  if (!firstStep) {
    return null;
  }

  return evaluateStructuredRetryTargetToolGate({
    gate: params.structuredRetryTargetGate,
    step: firstStep,
    hasContentDiff: hasCurrentWorkspaceContentDiffEvidence(params.events),
    hasPostEditDiffInspection:
      hasPostEditDiffInspectionEvidence(params.events),
    consecutiveReadOnlyToolCallsBeforeDiff:
      countConsecutiveReadOnlyToolCallsBeforeDiff(params.events),
    hasRequiredPythonSymbolReadBeforeDiff:
      hasRequiredPythonSymbolReadBeforeDiff(
        params.events,
        params.structuredRetryTargetGate,
      ),
    allowReadOnlyLoopStepBeforeDiff: isShapeMatrixEvidenceReadStep({
      matrix: params.evidenceShapeMatrix,
      step: firstStep,
    }),
  });
}

function createFirstTurnInspectionProtocolDiagnostic(
  parsed: AgentTurn,
): FirstTurnInspectionProtocolDiagnostic | null {
  if (parsed.type === "final") {
    return {
      kind: "first_turn_inspection_protocol_violation",
      action: "discard_first_turn_non_inspection_payload",
      attemptedTools: [],
      message:
        "First model turn returned a final answer before any repository inspection. Retry with one read-only inspection tool or one read-only inspection batch.",
    };
  }

  const steps = parsed.type === "batch" ? parsed.steps : [parsed];
  const attemptedTools = steps.map((step) => step.tool);
  const invalidTools = attemptedTools.filter(
    (tool) => !FIRST_TURN_READ_ONLY_TOOL_NAMES.has(tool),
  );
  if (invalidTools.length === 0) {
    return null;
  }

  return {
    kind: "first_turn_inspection_protocol_violation",
    action: "discard_first_turn_non_inspection_payload",
    attemptedTools,
    message:
      `First model turn attempted non-inspection tool(s): ${invalidTools.join(", ")}. ` +
      "Retry with only repo_* inspection tools, list_files, read_file, or grep.",
  };
}

function formatFirstTurnInspectionProtocolGateEventContent(
  diagnostic: FirstTurnInspectionProtocolDiagnostic,
  structuredRetryViolation?: StructuredRetryTargetGateViolation | null,
): string {
  return [
    "Tool first_turn_inspection_gate",
    "Rationale: The first model turn must only choose read-only inspection; edits, shell verification, and finals are discarded before execution.",
    "Result:",
    "ERROR:",
    diagnostic.message,
    "",
    `Attempted tools: ${diagnostic.attemptedTools.join(", ") || "(final/no tool)"}`,
    "Allowed first-turn tools: repo_overview, repo_projects, repo_neighbors, repo_dependency_path, repo_impact, repo_external_dependency, repo_symbols, repo_symbol_graph, repo_symbol_references, list_files, read_file, grep.",
    "Next response must be exactly one JSON object: one allowed tool or one allowed batch with at most three steps.",
    `DIAGNOSTIC_JSON: ${JSON.stringify(diagnostic)}`,
    ...(structuredRetryViolation
      ? [`DIAGNOSTIC_JSON: ${JSON.stringify(structuredRetryViolation)}`]
      : []),
  ].join("\n");
}

function formatStructuredRetryTargetGateEventContent(
  violation: StructuredRetryTargetGateViolation,
): string {
  const blockedAction = violation.blockedCommand
    ? `${violation.blockedTool ?? "tool"} ${violation.blockedCommand}`
    : violation.blockedTool ?? "final summary";
  return [
    "Tool retry_target_gate",
    "Rationale: Structured retry target blocked an action that violated the required retry order.",
    "Result:",
    "ERROR:",
    violation.message,
    "",
    `Blocked action: ${blockedAction}`,
    `Retry mode: ${violation.retryMode ?? "(unknown)"}`,
    `Must do first: ${violation.mustDoFirst.join(", ") || "(none)"}`,
    `Must not do: ${violation.mustNotDo.join(", ") || "(none)"}`,
    `Only after diff exists: ${violation.onlyAfterDiffExists.join(", ") || "(none)"}`,
    `DIAGNOSTIC_JSON: ${JSON.stringify(violation)}`,
  ].join("\n");
}

function formatEvidenceShapeMatrixGateEventContent(params: {
  violation: EvidenceShapeMatrixGateViolation;
  events: readonly SessionEvent[];
}): string {
  const violation = params.violation;
  const blockedAction = violation.blockedCommand
    ? `${violation.blockedTool ?? "tool"} ${violation.blockedCommand}`
    : violation.blockedTool ?? "final summary";
  const rationale =
    violation.action === "final_before_multi_local_edit_complete"
      ? "Evidence shape matrix blocked a final summary before local sibling shape forms were complete."
      : violation.action === "verification_before_multi_local_edit_complete"
        ? "Evidence shape matrix blocked verification before local sibling shape forms were complete."
      : violation.action === "read_only_before_multi_local_edit_complete"
        ? "Evidence shape matrix blocked post-diff read-only inspection before local sibling shape forms were complete."
        : violation.action === "missing_local_sibling_replace_range_retry"
          ? "Evidence shape matrix blocked an action until the missing local sibling shape form is patched with replace_range."
        : violation.action === "pre_diff_replace_range_outside_target_symbol"
          ? "Evidence shape matrix blocked a pre-diff replace_range outside an already-read traceback/local target symbol."
        : violation.action === "read_only_loop_after_shape_matrix_evidence"
        ? "Evidence shape matrix blocked repeated read-only inspection after sibling/test or local sibling shape evidence was already inspected."
          : violation.action === "python_edit_safety_minimal_replace_range_retry"
              ? "Python edit-safety recovery blocked an action until a minimal same-file replace_range retry is used."
              : "Evidence shape matrix blocked a write before sibling/test shape evidence was inspected.";
  const editDecisionMaterial =
    formatShapeMatrixPostInspectionEditDecisionMaterial({
      violation,
      events: params.events,
    });
  return [
    "Tool evidence_shape_matrix_gate",
    `Rationale: ${rationale}`,
    "Result:",
    "ERROR:",
    violation.message,
    "",
    `Blocked action: ${blockedAction}`,
    `Observed calls: ${violation.observedCalls.join(", ") || "(none)"}`,
    `Sibling symbols: ${violation.siblingSymbols.join(", ") || "(none)"}`,
    `Test symbols: ${violation.testSymbols.join(", ") || "(none)"}`,
    `Traceback target symbols: ${violation.targetSymbols.join(", ") || "(none)"}`,
    `Shape forms: ${violation.shapeForms.join(", ") || "(none)"}`,
    `Local sibling symbols: ${violation.localSiblingSymbols?.join(", ") || "(none)"}`,
    `Changed local sibling symbols: ${violation.changedLocalSiblingSymbols?.join(", ") || "(none)"}`,
    `Missing local sibling symbols: ${violation.missingLocalSiblingSymbols?.join(", ") || "(none)"}`,
    `Safety path: ${violation.safetyPath ?? "(none)"}`,
    `Safety symbol: ${violation.safetyFunctionName ?? "(none)"}`,
    `Safety names: ${violation.safetyNames?.join(", ") || "(none)"}`,
    `Safety failed range: ${violation.failedRange ? `${violation.failedRange.startLine}-${violation.failedRange.endLine}` : "(none)"}`,
    `Safety protected lines: ${violation.dangerousLines?.join(", ") || "(none)"}`,
    `Assignment targets: ${formatEvidenceShapeMatrixAssignmentTargets(violation.assignmentTargets ?? [])}`,
    ...(editDecisionMaterial ? ["", editDecisionMaterial] : []),
    `DIAGNOSTIC_JSON: ${JSON.stringify(violation)}`,
  ].join("\n");
}

function formatShapeMatrixPostInspectionEditDecisionMaterial(params: {
  violation: EvidenceShapeMatrixGateViolation;
  events: readonly SessionEvent[];
}): string | null {
  const violation = params.violation;
  if (violation.action !== "write_before_shape_matrix_evidence") {
    return null;
  }
  const postInspectionState = getPostInspectionEditDecisionState(params.events);
  const postInspectionDiagnostics = collectRecentPostInspectionDiagnostics(
    params.events,
  );
  if (postInspectionDiagnostics.length === 0 && !postInspectionState.active) {
    return null;
  }
  const readSummaries = collectRecentSuccessfulReadEvidenceSummaries({
    events: params.events,
    limit: 4,
  });
  if (readSummaries.length === 0) {
    return null;
  }

  const blockedTool = violation.blockedTool ?? "write tool";
  return [
    "Edit-decision material after post-inspection gate:",
    `- Blocked write tool: ${blockedTool}`,
    postInspectionDiagnostics.length > 0
      ? `- Recent post-inspection blockers: ${
        postInspectionDiagnostics.map((diagnostic) => diagnostic.action).join(", ")
      }`
      : `- Post-inspection state: active after implementation reads (${postInspectionState.implementationPaths.join(", ") || "(none)"}) and test oracle reads (${postInspectionState.testOraclePaths.join(", ") || "(none)"})`,
    "- Already materialized read evidence:",
    ...readSummaries.map((summary) => `  - ${summary}`),
    "Use these already-read test/implementation/symbol lines to choose the next single JSON tool call. If the shape-matrix evidence term is genuinely still missing, request exactly one targeted read_file/grep for that term; otherwise emit apply_patch or replace_range now.",
  ].join("\n");
}

function collectRecentPostInspectionDiagnostics(
  events: readonly SessionEvent[],
): readonly PostInspectionEditDecisionGateDiagnostic[] {
  const diagnostics: PostInspectionEditDecisionGateDiagnostic[] = [];
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    for (const diagnostic of event.diagnostics ?? []) {
      if (diagnostic.kind === "post_inspection_edit_decision_gate") {
        diagnostics.push(diagnostic as PostInspectionEditDecisionGateDiagnostic);
      }
    }
    if (diagnostics.length >= 3) {
      break;
    }
  }
  return diagnostics.reverse();
}

function collectRecentSuccessfulReadEvidenceSummaries(params: {
  events: readonly SessionEvent[];
  limit: number;
}): readonly string[] {
  const summaries: string[] = [];
  const seenTargets = new Set<string>();
  for (let index = params.events.length - 1; index >= 0; index -= 1) {
    const event = params.events[index];
    if (
      event.role !== "tool" ||
      event.toolResultOk === false ||
      event.toolCall?.toolName !== "read_file"
    ) {
      continue;
    }
    const path = getToolPathArg(event.toolCall.args);
    if (!path) {
      continue;
    }
    const target = getPostInspectionReadTarget(event.toolCall.args);
    if (seenTargets.has(target)) {
      continue;
    }
    seenTargets.add(target);
    const excerpt = summarizeReadFileContentForEditDecision(event.content);
    summaries.push(`${target}${excerpt ? ` | ${excerpt}` : ""}`);
    if (summaries.length >= params.limit) {
      break;
    }
  }
  return summaries.reverse();
}

function summarizeReadFileContentForEditDecision(content: string): string {
  const lines = content
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) =>
      /^\d+:\s*(?:class|def|assert|with|return|super\(|[A-Za-z_][A-Za-z0-9_]*\s*=)/.test(line.trim())
    )
    .slice(0, 6);
  return lines.join(" ; ").slice(0, 600);
}

function formatEvidenceShapeMatrixAssignmentTargets(
  targets: NonNullable<EvidenceShapeMatrixGateViolation["assignmentTargets"]>,
): string {
  if (targets.length === 0) {
    return "(none)";
  }

  return targets
    .map((target) =>
      `${target.symbol} ${target.startLine}-${target.endLine}${
        target.path ? ` in ${target.path}` : ""
      } (${target.assignmentName} = func(...))`
    )
    .join("; ");
}

function resolveToolResultChangeLedgerEntry(params: {
  toolName: ToolName;
  args: Record<string, unknown>;
  result: ToolResult;
  timestamp: string;
}) {
  if (params.result.changeLedgerEntry) {
    return cloneChangeLedgerEntry(params.result.changeLedgerEntry);
  }

  if (params.result.ok) {
    return undefined;
  }

  return createToolErrorChangeLedgerEntry({
    toolName: params.toolName,
    args: params.args,
    message: params.result.content,
    timestamp: params.timestamp,
  }) ?? undefined;
}

type RecoveryToolClassification =
  | "tool-backend-error"
  | "approval-denied"
  | "tool-recovery";

function classifyRecoveryToolOutcome(params: {
  message: string;
  toolName: ToolName;
  result: ToolResult;
}): RecoveryToolClassification | null {
  if (params.result.ok) {
    return null;
  }

  if (params.result.changeLedgerEntry?.executionStatus === "blocked") {
    return "approval-denied";
  }

  if (hasDiagnostic(params.result, "shell_write_intent_without_effect")) {
    return "tool-recovery";
  }

  if (hasDiagnostic(params.result, "tool_output_truncated")) {
    return "tool-recovery";
  }

  if (hasDiagnostic(params.result, "python_edit_safety_violation")) {
    return "tool-recovery";
  }

  if (isRecoverableEditFailureMessage(params.toolName, params.message)) {
    return "tool-recovery";
  }

  return classifyRecoveryToolFailureMessage(params.message);
}

function hasDiagnostic(result: ToolResult, kind: string): boolean {
  return (result.diagnostics ?? []).some(
    (diagnostic) => diagnostic.kind === kind,
  );
}

function classifyRecoveryToolFailureMessage(
  message: string,
  toolName: ToolName | null = null,
): RecoveryToolClassification | null {
  if (isApprovalDeniedMessage(message)) {
    return "approval-denied";
  }

  if (isRecoverableEditFailureMessage(toolName, message)) {
    return "tool-recovery";
  }

  return isToolBackendFailureMessage(message) ? "tool-backend-error" : null;
}

function isApprovalDeniedMessage(message: string): boolean {
  return /\bapproval denied\b|\bpermission denied\b|\bnot allowed\b/i.test(
    message,
  );
}

function isToolBackendFailureMessage(message: string): boolean {
  return [
    /\bspawn\s+(?:eperm|eacces|enoent)\b/i,
    /\b(?:eperm|eacces|enoent)\b/i,
    /\baccess is denied\b/i,
    /\bfailed to run\b/i,
    /\btool execution failed\b/i,
    /\bpowerShell fallback failed\b/i,
  ].some((pattern) => pattern.test(message));
}

function isRecoverableEditFailureMessage(
  toolName: ToolName | null,
  message: string,
): boolean {
  if (
    toolName !== null &&
    toolName !== "apply_patch" &&
    toolName !== "replace_range"
  ) {
    return false;
  }

  return [
    /\bsearch string not found in\b/i,
    /\bline range out of bounds\b/i,
    /\binvalid line range\b/i,
    /\bpython boundary safety check failed\b/i,
  ].some((pattern) => pattern.test(message));
}

function createStepTelemetry(
  params: AgentRunStepTelemetry,
): AgentRunStepTelemetry {
  return { ...params };
}
