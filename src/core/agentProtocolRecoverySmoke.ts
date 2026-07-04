import assert from "node:assert/strict";
import { AgentRunError, CodingAgent } from "./agent.js";
import { buildSystemPrompt } from "./prompt.js";
import type { ModelClient, ModelMessage } from "../adapters/model/base.js";
import { createFileToolChangeLedgerEntry } from "../runtime/changeLedger.js";
import type { SessionEvent } from "../runtime/sessionStore.js";
import { ToolRegistry } from "../runtime/toolRegistry.js";
import type { ToolDefinition, ToolResult } from "../tools/base.js";

class SequencedModelClient implements ModelClient {
  private index = 0;
  readonly requests: ModelMessage[][] = [];

  constructor(private readonly responses: readonly string[]) {}

  async complete(_messages: ModelMessage[]): Promise<string> {
    this.requests.push(_messages);
    const response =
      this.responses[this.index] ??
      this.responses[this.responses.length - 1] ??
      '{"type":"final","summary":"missing stub response"}';
    this.index += 1;
    return response;
  }
}

class ThrowingAfterFirstResponseModelClient implements ModelClient {
  private index = 0;
  readonly requests: ModelMessage[][] = [];

  constructor(
    private readonly firstResponse: string,
    private readonly error: Error,
  ) {}

  async complete(_messages: ModelMessage[]): Promise<string> {
    this.requests.push(_messages);
    if (this.index === 0) {
      this.index += 1;
      return this.firstResponse;
    }
    this.index += 1;
    throw this.error;
  }
}

async function main(): Promise<void> {
  const editPrompt = buildSystemPrompt([
    createPromptOnlyTool("apply_patch",
      '{ "path": "src/app.ts", "search": "old", "replace": "new" }'),
    createPromptOnlyTool("replace_range",
      '{ "path": "src/app.ts", "startLine": 10, "endLine": 12, "content": "new" }'),
  ]);
  assert(
    editPrompt.includes("- apply_patch: {path, search, replace, replaceAll?}"),
    "system prompt should document apply_patch as exact search/replace only",
  );
  assert(
    editPrompt.includes("- replace_range: {path, startLine, endLine, content}"),
    "system prompt should document the real replace_range content field",
  );
  assert(
    !editPrompt.includes("patch payload"),
    "system prompt must not advertise an unsupported apply_patch patch payload field",
  );
  assert(
    !editPrompt.includes("content|replacement"),
    "system prompt must not advertise an unsupported replace_range replacement alias",
  );

  const executedTools: string[] = [];
  const serialBatchModelClient = new SequencedModelClient([
    JSON.stringify({
      type: "batch",
      steps: [
        { type: "tool", tool: "read_file", args: { path: "README.md" } },
        { type: "tool", tool: "grep", args: { pattern: "Usage", path: "README.md" } },
      ],
    }),
    '{"type":"final","summary":"Completed after explicit batch object."}',
  ]);
  const agent = new CodingAgent(
    serialBatchModelClient,
    new ToolRegistry([
      createRecordingTool("read_file", executedTools, {
        ok: true,
        content: "README contents",
      }),
      createRecordingTool("grep", executedTools, {
        ok: true,
        content: "Usage: auto-code",
      }),
    ]),
  );

  const result = await agent.run({
    task: "say hello",
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "agent-protocol-recovery-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: {
      async getSummary() {
        throw new Error("not used in this smoke");
      },
      async retrieve() {
        throw new Error("not used in this smoke");
      },
      async getDependencyPath() {
        throw new Error("not used in this smoke");
      },
      async getDependencyNeighborhood() {
        throw new Error("not used in this smoke");
      },
      async getProjectSignals() {
        throw new Error("not used in this smoke");
      },
      async getExternalDependencyReferences() {
        throw new Error("not used in this smoke");
      },
      async getImpactReport() {
        throw new Error("not used in this smoke");
      },
      async getSymbolDefinitions() {
        throw new Error("not used in this smoke");
      },
      async getSymbolGraph() {
        throw new Error("not used in this smoke");
      },
      async getSymbolReferences() {
        throw new Error("not used in this smoke");
      },
    },
  });

  assert.equal(
    result.finalSummary,
    "Completed after explicit batch object.",
  );
  assert.deepEqual(executedTools, ["read_file", "grep"]);
  assert.equal(
    result.events.filter((event) => event.role === "assistant").length,
    2,
    "agent should make a second model attempt after returning tool results",
  );
  assert(
    !result.events.some(
      (event) =>
        event.role === "tool" &&
        event.content.includes("Tool protocol")
    ),
    "serial tool batches should not be treated as protocol errors",
  );
  assert(
    result.events.some(
      (event) => event.role === "tool" && event.content.includes("Batch item 1/2")
    ),
    "first batch tool result should be labeled with batch position",
  );
  assert(
    serialBatchModelClient.requests[0]?.[0]?.content.includes('{"type":"batch","steps"'),
    "system prompt should explicitly document the batch protocol",
  );
  assert(
    serialBatchModelClient.requests[0]?.[0]?.content.includes("This is the first model turn"),
    "first request system prompt should use the compact inspection-only first-turn prompt",
  );
  assert(
    !serialBatchModelClient.requests[0]?.[0]?.content.includes("smallest statement or local block change"),
    "first request system prompt should not spend tokens on post-inspection edit rules",
  );
  assert(
    serialBatchModelClient.requests[1]?.[0]?.content.includes("smallest Python statement"),
    "second request system prompt should restore boundary-safe Python implementation edits",
  );
  assert(
    serialBatchModelClient.requests[1]?.[0]?.content.includes("inspect content diff before broad verification or final"),
    "second request system prompt should require checking content diff after code changes",
  );
  assert(
    serialBatchModelClient.requests[0]?.[1]?.content.includes(
      "First-turn objective",
    ),
    "initial user prompt should be a compact first-turn inspection prompt",
  );
  assert(
    serialBatchModelClient.requests[0] &&
      serialBatchModelClient.requests[1] &&
      totalMessageChars(serialBatchModelClient.requests[0]) <
        totalMessageChars(serialBatchModelClient.requests[1]),
    "first request should be materially smaller than the full post-inspection prompt",
  );
  const longTaskMarker = "UNIQUE_DETAILED_CONTEXT_LINE";
  const firstTurnPromptBudgetModelClient = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: { path: "README.md" },
    }),
    '{"type":"final","summary":"Completed after compact first turn."}',
  ]);
  const firstTurnPromptBudgetAgent = new CodingAgent(
    firstTurnPromptBudgetModelClient,
    new ToolRegistry([
      createRecordingTool("read_file", [], {
        ok: true,
        content: "README contents",
      }),
    ]),
  );
  await firstTurnPromptBudgetAgent.run({
    task:
      "Fix the repository issue.\n" +
      Array.from({ length: 140 }, (_, index) =>
        `${longTaskMarker}_${index}: filler details that should not be duplicated into the first request.`,
      ).join("\n"),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "agent-protocol-first-turn-budget-smoke",
    repositoryContext:
      "Semantic inspection neighborhood:\n" +
      "- src/entry.py | reason=test oracle path | source=tests/test_entry.py\n" +
      "Relevant files for the current task:\n" +
      "- src/entry.py | score=99 | direct entry\n" +
      Array.from({ length: 80 }, (_, index) =>
        `low signal repository context line ${index} that should be trimmed`,
      ).join("\n"),
    repositoryContextReader: createUnusedRepositoryContextReader(),
  });
  const firstBudgetRequest = firstTurnPromptBudgetModelClient.requests[0] ?? [];
  assert(
    totalMessageChars(firstBudgetRequest) < 12000,
    "first-turn prompt should stay within a bounded real-provider-friendly size",
  );
  assert(
    countSubstring(
      firstBudgetRequest.map((message) => message.content).join("\n"),
      longTaskMarker,
    ) < 30,
    "first-turn prompt should hard-budget arbitrary low-signal task filler instead of carrying full duplicated history",
  );

  const firstTurnEditExecuted: string[] = [];
  const firstTurnEditGateModelClient = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "apply_patch",
      args: {
        path: "src/example.py",
        search: "old",
        replace: "new",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: { path: "src/example.py", startLine: 1, endLine: 40 },
    }),
    '{"type":"final","summary":"Completed after first-turn gate recovery."}',
  ]);
  const firstTurnEditGateAgent = new CodingAgent(
    firstTurnEditGateModelClient,
    new ToolRegistry([
      createRecordingTool("apply_patch", firstTurnEditExecuted, {
        ok: true,
        content: "PATCHED src/example.py",
      }),
      createRecordingTool("read_file", firstTurnEditExecuted, {
        ok: true,
        content: "FILE E:/tmp/workspace/src/example.py\n1: old",
      }),
    ]),
  );
  const firstTurnEditGateResult = await firstTurnEditGateAgent.run({
    task: "Fix a repository bug by editing src/example.py.",
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "agent-protocol-first-turn-edit-gate-smoke",
    repositoryContext: "Relevant files for the current task:\n- src/example.py | score=99",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    maxSteps: 10,
  });
  assert.deepEqual(firstTurnEditExecuted, ["read_file"]);
  assert(
    firstTurnEditGateResult.events.some(
      (event) =>
        event.role === "tool" &&
        event.content.includes("first_turn_inspection_protocol_violation"),
    ),
    "first-turn edit attempts should be blocked before tool execution",
  );
  assert(
    firstTurnEditGateModelClient.requests[1]?.[1]?.content.includes(
      "Allowed first-turn tools",
    ),
    "recovery prompt should explain the first-turn inspection-only invariant",
  );

  const toolPlusFinalExecuted: string[] = [];
  const toolPlusFinalModelClient = new SequencedModelClient([
    [
      '{"type":"tool","tool":"read_file","args":{"path":"README.md"}}',
      '{"type":"final","summary":"This same-turn final must be ignored."}',
    ].join("\n"),
    '{"type":"final","summary":"Recovered after the tool result."}',
  ]);
  const toolPlusFinalAgent = new CodingAgent(
    toolPlusFinalModelClient,
    new ToolRegistry([
      createRecordingTool("read_file", toolPlusFinalExecuted, {
        ok: true,
        content: "README contents",
      }),
    ]),
  );
  const toolPlusFinalResult = await toolPlusFinalAgent.run({
    task: "ignore same-turn final until tool result is available",
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "agent-protocol-tool-plus-final-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
  });
  assert.deepEqual(toolPlusFinalExecuted, ["read_file"]);
  assert.equal(
    toolPlusFinalResult.finalSummary,
    "Recovered after the tool result.",
  );
  assert.equal(
    toolPlusFinalResult.events.filter((event) => event.role === "assistant").length,
    2,
    "same-turn finals after tool calls should not complete the task",
  );
  assert(
    toolPlusFinalResult.events.some(
      (event) =>
        event.role === "tool" &&
        event.content.includes("Same-turn final/summary content was ignored")
    ),
    "same-turn finals after tool calls should be ignored without blocking tool execution",
  );
  assert(
    !toolPlusFinalResult.events.some(
      (event) =>
        event.role === "tool" &&
        event.content.includes("final_before_tool_results_protocol_error")
    ),
    "salvaged same-turn finals should not emit retry diagnostics",
  );
  assert(
    !toolPlusFinalResult.events.some(
      (event) =>
        event.role === "assistant" &&
        event.content.includes("This same-turn final must be ignored.")
    ),
    "ignored same-turn finals should not be preserved in assistant history",
  );
  const secondTurnPrompt = toolPlusFinalModelClient.requests[1]?.[1]?.content ?? "";
  assert.match(
    secondTurnPrompt,
    /exactly one JSON object/i,
    "same-turn final recovery guidance should reinforce the single-object protocol",
  );
  assert.match(
    secondTurnPrompt,
    /type=batch/i,
    "same-turn final recovery guidance should mention the explicit batch format",
  );
  assert.match(
    secondTurnPrompt,
    /Do not include any final\/summary field/i,
    "same-turn final recovery guidance should forbid empty or premature summaries while tools are pending",
  );

  const adjacentToolRecoveryExecuted: string[] = [];
  const adjacentToolRecoveryModelClient = new SequencedModelClient([
    [
      '{"type":"tool","tool":"read_file","args":{"path":"README.md"}}',
      '{"type":"tool","tool":"grep","args":{"pattern":"Usage","path":"README.md"}}',
    ].join("\n"),
    '{"type":"final","summary":"Recovered after adjacent tool normalization."}',
  ]);
  const adjacentToolRecoveryAgent = new CodingAgent(
    adjacentToolRecoveryModelClient,
    new ToolRegistry([
      createRecordingTool("read_file", adjacentToolRecoveryExecuted, {
        ok: true,
        content: "README contents",
      }),
      createRecordingTool("grep", adjacentToolRecoveryExecuted, {
        ok: true,
        content: "Usage: auto-code",
      }),
    ]),
  );
  const adjacentToolRecoveryResult = await adjacentToolRecoveryAgent.run({
    task: "recover from adjacent tool JSON objects by requiring explicit batch format",
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "agent-protocol-adjacent-tool-recovery-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
    maxSteps: 10,
  });
  assert.equal(
    adjacentToolRecoveryResult.finalSummary,
    "Recovered after adjacent tool normalization.",
  );
  assert.deepEqual(adjacentToolRecoveryExecuted, [
    "read_file",
    "grep",
  ]);
  assert(
    adjacentToolRecoveryResult.events.some(
      (event) =>
        event.role === "tool" &&
        event.content.includes("normalized into one explicit batch"),
    ),
    "adjacent tool JSON recovery should emit protocol guidance that requires explicit batch format",
  );
  assert.equal(
    adjacentToolRecoveryModelClient.requests.length,
    2,
    "adjacent tool JSON recovery should normalize and execute the recovered batch without spending an extra model turn on restating the batch",
  );
  const adjacentToolRecoveryPrompt = adjacentToolRecoveryModelClient.requests[1]?.[1]?.content ?? "";
  const normalizedAdjacentBatch =
    '{"type":"batch","steps":[{"type":"tool","tool":"read_file","args":{"path":"README.md"}},{"type":"tool","tool":"grep","args":{"pattern":"Usage","path":"README.md"}}]}';
  assert(
    !adjacentToolRecoveryPrompt.includes(
      '{"type":"tool","tool":"read_file","args":{"path":"README.md"}}\n{"type":"tool","tool":"grep","args":{"pattern":"Usage","path":"README.md"}}',
    ),
    "recovered adjacent tool JSON should not be preserved verbatim in the next turn prompt history",
  );
  assert(
    adjacentToolRecoveryPrompt.includes(normalizedAdjacentBatch),
    "the next turn prompt should retain the normalized explicit batch form instead of the raw adjacent tool JSON",
  );
  assert.equal(
    adjacentToolRecoveryPrompt.split(normalizedAdjacentBatch).length - 1,
    1,
    "the normalized recovered batch should appear exactly once in the next turn prompt history",
  );
  const adjacentBatchAssistantIndex = adjacentToolRecoveryResult.events.findIndex(
    (event) => event.role === "assistant" && event.content === normalizedAdjacentBatch,
  );
  const adjacentBatchRecoveryNoteIndex = adjacentToolRecoveryResult.events.findIndex(
    (event) =>
      event.role === "tool" &&
      event.content.includes("normalized into one explicit batch"),
  );
  assert(
    adjacentBatchAssistantIndex >= 0 &&
      adjacentBatchRecoveryNoteIndex > adjacentBatchAssistantIndex,
    "recovered adjacent tool JSON should be recorded as an assistant batch turn before the protocol normalization note",
  );

  const duplicateBatchRecoveryExecuted: string[] = [];
  const duplicateBatchRecoveryModelClient = new SequencedModelClient([
    [
      JSON.stringify({
        type: "batch",
        steps: [
          { type: "tool", tool: "read_file", args: { path: "README.md" } },
          { type: "tool", tool: "grep", args: { pattern: "Usage", path: "README.md" } },
        ],
      }),
      JSON.stringify({
        type: "batch",
        steps: [
          { type: "tool", tool: "read_file", args: { path: "SECOND.md" } },
          { type: "tool", tool: "grep", args: { pattern: "Other", path: "SECOND.md" } },
        ],
      }),
      '{"summary":"I need the tool results before I can continue."}',
    ].join("\n"),
    '{"type":"final","summary":"Recovered after keeping the first executable batch."}',
  ]);
  const duplicateBatchRecoveryAgent = new CodingAgent(
    duplicateBatchRecoveryModelClient,
    new ToolRegistry([
      createRecordingTool("read_file", duplicateBatchRecoveryExecuted, {
        ok: true,
        content: "README contents",
      }),
      createRecordingTool("grep", duplicateBatchRecoveryExecuted, {
        ok: true,
        content: "Usage: auto-code",
      }),
    ]),
  );
  const duplicateBatchRecoveryResult = await duplicateBatchRecoveryAgent.run({
    task: "recover when the model emits multiple explicit batches in one response",
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "agent-protocol-duplicate-batch-recovery-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    maxSteps: 10,
  });
  assert.equal(
    duplicateBatchRecoveryResult.finalSummary,
    "Recovered after keeping the first executable batch.",
  );
  assert.deepEqual(duplicateBatchRecoveryExecuted, [
    "read_file",
    "grep",
  ]);
  assert.equal(
    duplicateBatchRecoveryModelClient.requests.length,
    2,
    "duplicate explicit batches should be recovered by executing only the first batch and then continuing with the next model turn",
  );
  const duplicateBatchRecoveryPrompt = duplicateBatchRecoveryModelClient.requests[1]?.[1]?.content ?? "";
  const normalizedDuplicateBatch =
    '{"type":"batch","steps":[{"type":"tool","tool":"read_file","args":{"path":"README.md"}},{"type":"tool","tool":"grep","args":{"pattern":"Usage","path":"README.md"}}]}';
  assert(
    !duplicateBatchRecoveryPrompt.includes('SECOND.md'),
    "only the first executable recovered batch should remain in the next turn prompt history",
  );
  assert(
    !duplicateBatchRecoveryPrompt.includes("RAW RESPONSE:"),
    "protocol recovery should not feed raw polluted adjacent JSON back into prompt history",
  );
  assert(
    !duplicateBatchRecoveryResult.events.some(
      (event) => event.role === "tool" && event.content.includes('SECOND.md'),
    ),
    "protocol recovery notes should summarize discarded payloads without preserving their raw JSON",
  );
  assert.equal(
    duplicateBatchRecoveryPrompt.split(normalizedDuplicateBatch).length - 1,
    1,
    "the recovered first batch should appear only once in the next turn prompt history",
  );
  const duplicateBatchAssistantIndex = duplicateBatchRecoveryResult.events.findIndex(
    (event) => event.role === "assistant" && event.content === normalizedDuplicateBatch,
  );
  const duplicateBatchRecoveryNoteIndex = duplicateBatchRecoveryResult.events.findIndex(
    (event) =>
      event.role === "tool" &&
      event.content.includes("Recovered 2 tool call(s) into one explicit batch payload"),
  );
  assert(
    duplicateBatchAssistantIndex >= 0 &&
      duplicateBatchRecoveryNoteIndex > duplicateBatchAssistantIndex,
    "recovered explicit batch history should keep assistant batch before the protocol normalization note",
  );
  assert(
    duplicateBatchRecoveryResult.events.some(
      (event) =>
        event.role === "tool" &&
        event.content.includes("Recovered 2 tool call(s) into one explicit batch payload"),
    ),
    "duplicate explicit batch recovery should log that the first executable batch was recovered",
  );

  const overLimitBatchExecuted: string[] = [];
  const overLimitBatchModelClient = new SequencedModelClient([
    JSON.stringify({
      type: "batch",
      steps: [
        { type: "tool", tool: "read_file", args: { path: "one.txt" } },
        { type: "tool", tool: "read_file", args: { path: "two.txt" } },
        { type: "tool", tool: "read_file", args: { path: "three.txt" } },
        { type: "tool", tool: "read_file", args: { path: "four.txt" } },
      ],
    }),
    JSON.stringify({
      type: "batch",
      steps: [
        { type: "tool", tool: "read_file", args: { path: "one.txt" } },
        { type: "tool", tool: "read_file", args: { path: "two.txt" } },
        { type: "tool", tool: "read_file", args: { path: "three.txt" } },
      ],
    }),
    '{"type":"final","summary":"Recovered after reducing an over-limit batch."}',
  ]);
  const overLimitBatchAgent = new CodingAgent(
    overLimitBatchModelClient,
    new ToolRegistry([
      createRecordingTool("read_file", overLimitBatchExecuted, {
        ok: true,
        content: "file contents",
      }),
    ]),
  );
  const overLimitBatchResult = await overLimitBatchAgent.run({
    task: "recover when a batch exceeds the three-tool protocol limit",
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "agent-protocol-over-limit-batch-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    maxSteps: 10,
  });
  assert.deepEqual(overLimitBatchExecuted, ["read_file", "read_file", "read_file"]);
  assert.equal(
    overLimitBatchResult.finalSummary,
    "Recovered after reducing an over-limit batch.",
  );
  const overLimitBatchPrompt = overLimitBatchModelClient.requests[1]?.[1]?.content ?? "";
  assert.match(
    overLimitBatchPrompt,
    /up to three serial tool steps/i,
    "over-limit batch recovery should remind the model about the three-step batch limit",
  );

  const exhaustedRecoveryExecuted: string[] = [];
  const exhaustedRecoveryAgent = new CodingAgent(
    new SequencedModelClient([
      '{"type":"tool","tool":"not_a_tool","args":{"path":"README.md"}}',
      '{"type":"tool","tool":"still_not_a_tool","args":{"path":"README.md"}}',
      [
        '{"type":"tool","tool":"read_file","args":{"path":"README.md"}}',
        '{"type":"tool","tool":"grep","args":{"pattern":"Usage","path":"README.md"}}',
      ].join("\n"),
    ]),
    new ToolRegistry([
      createRecordingTool("read_file", exhaustedRecoveryExecuted, {
        ok: true,
        content: "README contents",
      }),
      createRecordingTool("grep", exhaustedRecoveryExecuted, {
        ok: true,
        content: "Usage: auto-code",
      }),
    ]),
  );
  await assert.rejects(
    () =>
      exhaustedRecoveryAgent.run({
        task: "fail immediately when a recovered batch would exceed the recovery budget",
        workspaceRoot: "E:/tmp/workspace",
        approvalMode: "on-request",
        role: "implementer",
        runId: "agent-protocol-recovered-batch-budget-smoke",
        repositoryContext: "Workspace summary: test repo.",
        repositoryContextReader: createUnusedRepositoryContextReader(),
        maxSteps: 1,
      }),
    /multiple structured payloads|required single JSON object|protocol parsing failed/i,
    "recovered batches should honor the same recovery budget as ordinary recoverable protocol errors",
  );
  assert.deepEqual(
    exhaustedRecoveryExecuted,
    [],
    "no tools should execute once the recovery budget is already exhausted before a recovered batch would run",
  );

  const broadGrepPromptBudgetExecuted: string[] = [];
  const broadGrepPromptBudgetModelClient = new SequencedModelClient([
    JSON.stringify({
      type: "batch",
      steps: [
        {
          type: "tool",
          tool: "grep",
          args: {
            pattern:
              "test_read_example|test_get_tables_from_qdp_file|test_roundtrip",
            path: "astropy/io/ascii/tests/test_qdp.py",
          },
        },
        {
          type: "tool",
          tool: "read_file",
          args: {
            path: "astropy/io/ascii/qdp.py",
            startLine: 1,
            endLine: 260,
          },
        },
      ],
    }),
    '{"type":"final","summary":"Stopped after budgeted broad grep history."}',
  ]);
  const broadGrepPromptBudgetAgent = new CodingAgent(
    broadGrepPromptBudgetModelClient,
    new ToolRegistry([
      createRecordingTool("grep", broadGrepPromptBudgetExecuted, {
        ok: true,
        content: createLargeGrepToolOutput(),
        diagnostics: [
          {
            kind: "tool_output_truncated",
            tool_name: "grep",
            output_name: "search results",
            requested_range: "path astropy/io/ascii/tests/test_qdp.py",
            original_chars: 293832,
            returned_chars: 6211,
            original_lines: 270,
            returned_lines: 82,
            limit_chars: 6000,
            limit_lines: 80,
            message:
              "grep search results exceeded the prompt output budget and was returned as a partial result.",
            invariant:
              "Use a narrower grep pattern or glob, then read only the relevant line ranges; this was a partial result, not a missing tool result.",
          },
        ],
      }),
      createRecordingTool("read_file", broadGrepPromptBudgetExecuted, {
        ok: true,
        content: createLargeReadFileToolOutput(),
      }),
    ]),
  );
  const broadGrepPromptBudgetResult = await broadGrepPromptBudgetAgent.run({
    task: [
      "You are working in a real repository checkout for one SWE-bench instance.",
      "Task:",
      "ascii.qdp Table format assumes QDP commands are upper case",
      "read serr 1 2 should be accepted like READ SERR 1 2.",
      "Fail-to-pass tests: astropy/io/ascii/tests/test_qdp.py::test_roundtrip, astropy/io/ascii/tests/test_qdp.py::test_get_tables_from_qdp_file",
    ].join("\n"),
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "agent-protocol-broad-grep-history-budget-smoke",
    repositoryContext: createLargeSemanticRepositoryContext(),
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
    maxSteps: 10,
  });
  assert.deepEqual(broadGrepPromptBudgetExecuted, ["grep", "read_file"]);
  assert.equal(
    broadGrepPromptBudgetResult.finalSummary,
    "Stopped after budgeted broad grep history.",
  );
  const broadGrepNextPrompt = broadGrepPromptBudgetModelClient.requests[1]?.[1]?.content ?? "";
  assert(
    totalMessageChars(broadGrepPromptBudgetModelClient.requests[1] ?? []) < 8000,
    "post-grep request should stay under the provider-friendly budget instead of growing past the observed transport-failure range",
  );
  assert(
    !broadGrepNextPrompt.includes("Evidence shape matrix:"),
    "qdp/parser read/write tasks should not inherit unrelated shape-matrix prompt budget",
  );
  assert(
    !broadGrepNextPrompt.includes("DIAGNOSTIC_JSON:"),
    "large grep/read history should not carry verbose diagnostic JSON into the next prompt",
  );
  assert(
    !broadGrepNextPrompt.includes("astropy/samp/lockfile_helpers.py"),
    "low-confidence generic relevant files should be filtered from working-turn repository context",
  );
  assert(
    broadGrepNextPrompt.includes("astropy/io/ascii/tests/test_qdp.py:1:"),
    "grep history compaction should keep concrete first-match evidence",
  );
  assert(
    broadGrepNextPrompt.includes("... [truncated]"),
    "grep/read compaction should make truncation visible to the next model turn",
  );

  const repeatedReadPromptBudgetExecuted: string[] = [];
  const repeatedReadPromptBudgetModelClient = new SequencedModelClient([
    JSON.stringify({
      type: "batch",
      steps: [
        {
          type: "tool",
          tool: "read_file",
          args: {
            path: "astropy/io/ascii/qdp.py",
            startLine: 1,
            endLine: 320,
          },
        },
        {
          type: "tool",
          tool: "read_file",
          args: {
            path: "astropy/io/ascii/tests/test_qdp.py",
            startLine: 1,
            endLine: 260,
          },
        },
      ],
    }),
    JSON.stringify({
      type: "batch",
      steps: [
        {
          type: "tool",
          tool: "grep",
          args: {
            pattern: "READ SERR|READ TERR|[Rr][Ee][Aa][Dd]",
            path: "astropy/io/ascii/qdp.py",
          },
        },
        {
          type: "tool",
          tool: "read_file",
          args: {
            path: "astropy/io/ascii/qdp.py",
            startLine: 1,
            endLine: 220,
          },
        },
        {
          type: "tool",
          tool: "read_file",
          args: {
            path: "astropy/io/ascii/tests/test_qdp.py",
            startLine: 1,
            endLine: 260,
          },
        },
      ],
    }),
    JSON.stringify({
      type: "batch",
      steps: [
        {
          type: "tool",
          tool: "read_file",
          args: {
            path: "astropy/io/ascii/qdp.py",
            startLine: 20,
            endLine: 120,
          },
        },
        {
          type: "tool",
          tool: "read_file",
          args: {
            path: "astropy/io/ascii/tests/test_qdp.py",
            startLine: 1,
            endLine: 260,
          },
        },
      ],
    }),
    '{"type":"final","summary":"Stopped after repeated read history stayed compact."}',
  ]);
  const repeatedReadPromptBudgetAgent = new CodingAgent(
    repeatedReadPromptBudgetModelClient,
    new ToolRegistry([
      createRecordingTool("read_file", repeatedReadPromptBudgetExecuted, {
        ok: true,
        content: createLargeReadFileToolOutput(),
      }),
      createRecordingTool("grep", repeatedReadPromptBudgetExecuted, {
        ok: true,
        content: createLargeGrepToolOutput(),
      }),
    ]),
  );
  const repeatedReadPromptBudgetResult =
    await repeatedReadPromptBudgetAgent.run({
      task: [
        "You are working in a real repository checkout for one parser inspection task.",
        "Task:",
        "ascii.qdp Table format assumes QDP commands are upper case",
        "read serr 1 2 should be accepted like READ SERR 1 2.",
        "Target test reference: astropy/io/ascii/tests/test_qdp.py::test_roundtrip",
      ].join("\n"),
      workspaceRoot: "E:/tmp/workspace",
      approvalMode: "on-request",
      role: "implementer",
      runId: "agent-protocol-repeated-read-history-budget-smoke",
      repositoryContext: createLargeSemanticRepositoryContext(),
      repositoryContextReader: createUnusedRepositoryContextReader(),
      initialEvents: createCompletedInspectionEvents(),
      maxSteps: 10,
    });
  assert.equal(
    repeatedReadPromptBudgetResult.finalSummary,
    "Stopped after repeated read history stayed compact.",
  );
  assert.deepEqual(repeatedReadPromptBudgetExecuted, [
    "read_file",
    "read_file",
    "grep",
    "read_file",
    "read_file",
    "read_file",
    "read_file",
  ]);
  const repeatedReadFourthRequest =
    repeatedReadPromptBudgetModelClient.requests[3] ?? [];
  const repeatedReadFourthPrompt =
    repeatedReadPromptBudgetModelClient.requests[3]?.[1]?.content ?? "";
  assert(
    totalMessageChars(repeatedReadFourthRequest) < 8000,
    "repeated same-path read_file history should be deduped before later model turns",
  );
  assert.equal(
    countSubstring(repeatedReadFourthPrompt, "Tool grep"),
    1,
    "only the latest grep history should be retained in compact prompt history",
  );
  assert.equal(
    countSubstring(
      repeatedReadFourthPrompt,
      "FILE E:/tmp/workspace/astropy/io/ascii/qdp.py",
    ),
    1,
    "only the latest qdp.py read_file history should be retained",
  );

  const stepBudgetBatchExecuted: string[] = [];
  const stepBudgetBatchAgent = new CodingAgent(
    new SequencedModelClient([
      JSON.stringify({
        type: "batch",
        steps: [
          { type: "tool", tool: "read_file", args: { path: "one.txt" } },
          { type: "tool", tool: "read_file", args: { path: "two.txt" } },
          { type: "tool", tool: "read_file", args: { path: "three.txt" } },
        ],
      }),
      '{"type":"final","summary":"Stopped after step-budget batch truncation."}',
    ]),
    new ToolRegistry([
      createRecordingTool("read_file", stepBudgetBatchExecuted, {
        ok: true,
        content: "file contents",
      }),
    ]),
  );
  const stepBudgetBatchResult = await stepBudgetBatchAgent.run({
    task: "record a serial batch truncated by step budget",
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "agent-protocol-step-budget-batch-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    maxSteps: 1,
  });
  assert.deepEqual(stepBudgetBatchExecuted, ["read_file"]);
  assert.equal(
    stepBudgetBatchResult.finalSummary,
    "Stopped after step-budget batch truncation.",
  );
  const stepBudgetDiagnostic = stepBudgetBatchResult.events
    .flatMap((event) => event.diagnostics ?? [])
    .find((diagnostic) => diagnostic.kind === "serial_tool_batch_truncated");
  assert.equal(stepBudgetDiagnostic?.reason, "productive step budget reached");
  assert.equal(stepBudgetDiagnostic?.executed_count, 1);
  assert.equal(stepBudgetDiagnostic?.total_count, 3);
  assert.deepEqual(stepBudgetDiagnostic?.remaining_tools, ["read_file", "read_file"]);

  const failedBatchExecuted: string[] = [];
  const failedBatchAgent = new CodingAgent(
    new SequencedModelClient([
      JSON.stringify({
        type: "batch",
        steps: [
          { type: "tool", tool: "read_file", args: { path: "missing.txt" } },
          { type: "tool", tool: "grep", args: { pattern: "needle" } },
        ],
      }),
      '{"type":"final","summary":"Stopped after first batch failure."}',
    ]),
    new ToolRegistry([
      createRecordingTool("read_file", failedBatchExecuted, {
        ok: false,
        content: "missing file",
      }),
      createRecordingTool("grep", failedBatchExecuted, {
        ok: true,
        content: "should not run",
      }),
    ]),
  );
  const failedBatchResult = await failedBatchAgent.run({
    task: "stop a serial batch after a failed tool",
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "agent-protocol-failed-batch-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    maxSteps: 10,
  });
  assert.deepEqual(failedBatchExecuted, ["read_file"]);
  assert.equal(
    failedBatchResult.finalSummary,
    "Stopped after first batch failure.",
  );

  const softRecoveryBudgetAgent = new CodingAgent(
    new SequencedModelClient([
      '{"type":"tool","tool":"not_a_tool","args":{"path":"README.md"}}',
      '{"type":"final","summary":"Recovered despite maxSteps=1."}',
    ]),
    new ToolRegistry([]),
  );
  const softRecoveryBudgetResult = await softRecoveryBudgetAgent.run({
    task: "recover within a tiny step budget",
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "agent-protocol-soft-budget-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    maxSteps: 1,
  });
  assert.equal(
    softRecoveryBudgetResult.finalSummary,
    "Recovered despite maxSteps=1.",
    "recoverable protocol errors should get a small retry allowance separate from productive steps",
  );

  const modelCompletionFailureExecuted: string[] = [];
  const modelCompletionFailureError = new Error(
    'Model network request failed for provider "auto-code" model "gpt-5.4-high": timeout',
  );
  const modelCompletionFailureAgent = new CodingAgent(
    new ThrowingAfterFirstResponseModelClient(
      JSON.stringify({
        type: "batch",
        steps: [
          { type: "tool", tool: "read_file", args: { path: "README.md" } },
        ],
      }),
      modelCompletionFailureError,
    ),
    new ToolRegistry([
      createRecordingTool("read_file", modelCompletionFailureExecuted, {
        ok: true,
        content: "README contents before transport failure",
      }),
    ]),
  );
  await assert.rejects(
    () =>
      modelCompletionFailureAgent.run({
        task: "preserve tool context when the next model turn times out",
        workspaceRoot: "E:/tmp/workspace",
        approvalMode: "on-request",
        role: "implementer",
        runId: "agent-protocol-model-completion-failure-smoke",
        repositoryContext: "Workspace summary: test repo.",
        repositoryContextReader: createUnusedRepositoryContextReader(),
        maxSteps: 10,
      }),
    (error: unknown) => {
      assert(error instanceof AgentRunError);
      assert.equal(error.message, modelCompletionFailureError.message);
      assert.equal(error.failureKind, "model-transport-error");
      assert(
        error.events.some(
          (event) =>
            event.role === "tool" &&
            event.content.includes("README contents before transport failure"),
        ),
        "model completion failures should preserve successful tool events for failed-session persistence",
      );
      assert.equal(error.stepTelemetry?.productiveStepCount, 1);
      return true;
    },
  );
  assert.deepEqual(modelCompletionFailureExecuted, ["read_file"]);

  const shellGrepNormalizationCommand = String.raw`powershell -Command "rg -n \"test_zero_size_input|def test_zero_size_input\" astropy/wcs/tests/test_wcs.py"`;
  const shellGrepNormalizationExecuted: string[] = [];
  const shellGrepNormalizationArgs: Record<string, unknown>[] = [];
  const shellGrepNormalizationModelClient = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command: shellGrepNormalizationCommand,
        timeoutMs: 60000,
      },
    }),
    '{"type":"final","summary":"Recovered after native grep."}',
  ]);
  const shellGrepNormalizationAgent = new CodingAgent(
    shellGrepNormalizationModelClient,
    new ToolRegistry([
      createRecordingTool(
        "grep",
        shellGrepNormalizationExecuted,
        {
          ok: true,
          content:
            "astropy/wcs/tests/test_wcs.py:1480:def test_zero_size_input",
        },
        {
          onRun(args) {
            shellGrepNormalizationArgs.push(args);
          },
        },
      ),
    ]),
  );
  const shellGrepNormalizationResult = await shellGrepNormalizationAgent.run({
    task: "normalize shell grep inspection after a transport retry",
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "agent-protocol-shell-grep-normalization-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
    maxSteps: 10,
  });
  assert.deepEqual(shellGrepNormalizationExecuted, ["grep"]);
  assert.deepEqual(shellGrepNormalizationArgs, [
    {
      pattern: "test_zero_size_input|def test_zero_size_input",
      glob: "astropy/wcs/tests/test_wcs.py",
    },
  ]);
  assert.equal(
    shellGrepNormalizationResult.finalSummary,
    "Recovered after native grep.",
  );
  assert(
    !shellGrepNormalizationResult.events.some(
      (event) => event.toolCall?.toolName === "shell",
    ),
    "Windows shell grep inspection should not execute the shell tool",
  );
  const normalizedGrepEvent = shellGrepNormalizationResult.events.find(
    (event) => event.toolCall?.toolName === "grep",
  );
  assert(normalizedGrepEvent);
  assert.match(
    normalizedGrepEvent.content,
    /shell_read_only_tool_normalized/,
    "normalized grep result should carry a diagnostic into retry context",
  );

  const shellReadFileNormalizationCommand =
    String.raw`powershell -Command "Get-Content astropy/wcs/wcs.py | Select-Object -Skip 1213 -First 18"`;
  const shellReadFileNormalizationExecuted: string[] = [];
  const shellReadFileNormalizationArgs: Record<string, unknown>[] = [];
  const shellReadFileNormalizationModelClient = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "shell",
      args: {
        command: shellReadFileNormalizationCommand,
        timeoutMs: 60000,
      },
    }),
    '{"type":"final","summary":"Recovered after native read_file."}',
  ]);
  const shellReadFileNormalizationAgent = new CodingAgent(
    shellReadFileNormalizationModelClient,
    new ToolRegistry([
      createRecordingTool(
        "read_file",
        shellReadFileNormalizationExecuted,
        {
          ok: true,
          content: "FILE E:/tmp/workspace/astropy/wcs/wcs.py\n1214: output = func(xy, origin)",
        },
        {
          onRun(args) {
            shellReadFileNormalizationArgs.push(args);
          },
        },
      ),
    ]),
  );
  const shellReadFileNormalizationResult =
    await shellReadFileNormalizationAgent.run({
      task: "normalize shell line-range inspection after a transport retry",
      workspaceRoot: "E:/tmp/workspace",
      approvalMode: "on-request",
      role: "implementer",
      runId: "agent-protocol-shell-read-file-normalization-smoke",
      repositoryContext: "Workspace summary: test repo.",
      repositoryContextReader: createUnusedRepositoryContextReader(),
      initialEvents: createCompletedInspectionEvents(),
      maxSteps: 10,
    });
  assert.deepEqual(shellReadFileNormalizationExecuted, ["read_file"]);
  assert.deepEqual(shellReadFileNormalizationArgs, [
    {
      path: "astropy/wcs/wcs.py",
      startLine: 1214,
      endLine: 1231,
    },
  ]);
  assert.equal(
    shellReadFileNormalizationResult.finalSummary,
    "Recovered after native read_file.",
  );
  assert(
    !shellReadFileNormalizationResult.events.some(
      (event) => event.toolCall?.toolName === "shell",
    ),
    "Windows shell file inspection should not execute the shell tool",
  );
  const normalizedReadFileEvent = shellReadFileNormalizationResult.events.find(
    (event) =>
      event.toolCall?.toolName === "read_file" &&
      event.content.includes("shell_read_only_tool_normalized"),
  );
  assert(normalizedReadFileEvent);
  assert.match(
    normalizedReadFileEvent.content,
    /shell_read_only_tool_normalized/,
    "normalized read_file result should carry a diagnostic into retry context",
  );

  const materializedContextWriteExecuted: string[] = [];
  const materializedContextTask = [
    "Fix this SWE-bench retry. Create the required source diff before final.",
    "WRAPPER_STRUCTURED_RETRY_TARGET_JSON: " + JSON.stringify({
      schema_version: 2,
      primary_repair_target: {
        retry_mode: "semantic_verification_failure_repair",
        focus_files: ["src/foo.py", "tests/test_foo.py"],
        repair_target: {
          kind: "pre_submit_fail_to_pass_failed",
          path: "src/foo.py",
          function: "Foo.convert",
          failed_tests: ["tests/test_foo.py::test_empty_input"],
          implementation_context_reads: [
            {
              path: "src/foo.py",
              symbol: "Foo.convert",
              target: "src/foo.py::Foo.convert",
              body_excerpt: [
                "FILE E:/tmp/workspace/src/foo.py",
                "SYMBOL Foo.convert | kind=function | lines=10-14",
                "10:     def convert(self, xy, origin):",
                "11:         if xy.size == 0:",
                "12:             return []",
                "13:         return func(xy, origin)",
              ].join("\n"),
            },
          ],
        },
        must_do_first: [
          "reread_exact_python_symbol_body",
          "create_minimal_write_tool_diff",
        ],
        must_not_do: [
          "verification_before_edit",
          "final_without_write_tool",
        ],
        only_after_diff_exists: ["emit_final_summary"],
      },
      must_do_first: [
        "reread_exact_python_symbol_body",
        "create_minimal_write_tool_diff",
      ],
      must_not_do: [
        "verification_before_edit",
        "final_without_write_tool",
      ],
      only_after_diff_exists: ["emit_final_summary"],
    }),
  ].join("\n");
  const materializedContextModelClient = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "src/foo.py",
        startLine: 11,
        endLine: 12,
        content: "        if xy.size == 0:\n            return np.zeros((0, self.naxis))\n",
      },
    }),
    '{"type":"final","summary":"Completed after materialized symbol evidence."}',
  ]);
  const materializedContextAgent = new CodingAgent(
    materializedContextModelClient,
    new ToolRegistry([
      createRecordingTool("replace_range", materializedContextWriteExecuted, {
        ok: true,
        content: "Updated src/foo.py",
        changeLedgerEntry: createFileToolChangeLedgerEntry({
          kind: "replace_range",
          path: "src/foo.py",
          beforeContent: "        if xy.size == 0:\n            return []\n",
          afterContent:
            "        if xy.size == 0:\n            return np.zeros((0, self.naxis))\n",
          summary: "Updated src/foo.py",
        }),
      }),
    ]),
  );
  const materializedContextResult = await materializedContextAgent.run({
    task: materializedContextTask,
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "agent-protocol-materialized-context-gate-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
    maxSteps: 10,
  });
  assert.deepEqual(materializedContextWriteExecuted, ["replace_range"]);
  assert.equal(
    materializedContextResult.finalSummary,
    "Completed after materialized symbol evidence.",
  );
  assert(
    materializedContextResult.events.some(
      (event) =>
        event.toolCall?.toolName === "read_file" &&
        event.toolCall.args.symbol === "Foo.convert" &&
        event.content.includes("structured_retry_target_context_read_materialized"),
    ),
    "cross-attempt implementation_context_reads should become synthetic read_file(symbol) evidence",
  );
  assert(
    !materializedContextResult.events.some(
      (event) =>
        event.role === "tool" &&
        (event.diagnostics ?? []).some(
          (diagnostic) =>
            diagnostic.kind === "structured_retry_target_gate" &&
            diagnostic.action === "write_before_python_symbol_read",
        ),
    ),
    "first write should not be blocked once synthetic symbol-read evidence exists",
  );

  const noDiffFinalExecuted: string[] = [];
  const noDiffFinalModelClient = new SequencedModelClient([
    JSON.stringify({
      type: "final",
      summary:
        "Patched src/example.py and pytest passed. Auditable diff is present.",
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "src/example.py",
        startLine: 1,
        endLine: 1,
        content: "print('fixed')\n",
      },
    }),
    '{"type":"final","summary":"Completed after a real diff."}',
  ]);
  const noDiffFinalAgent = new CodingAgent(
    noDiffFinalModelClient,
    new ToolRegistry([
      createRecordingTool("replace_range", noDiffFinalExecuted, {
        ok: true,
        content: "Updated src/example.py",
        changeLedgerEntry: createFileToolChangeLedgerEntry({
          kind: "replace_range",
          path: "src/example.py",
          beforeContent: "print('bug')\n",
          afterContent: "print('fixed')\n",
          summary: "Updated src/example.py",
        }),
      }),
    ]),
  );
  const noDiffFinalResult = await noDiffFinalAgent.run({
    task:
      "Fix the issue in the current repository. Do not only explain a plan; make the change.",
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "agent-protocol-no-diff-final-recovery-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
    maxSteps: 10,
  });
  assert.deepEqual(noDiffFinalExecuted, ["replace_range"]);
  assert.equal(
    noDiffFinalResult.finalSummary,
    "Completed after a real diff.",
  );
  assert(
    noDiffFinalResult.events.some(
      (event) =>
        event.role === "tool" &&
        event.content.includes("final_without_write_tool_evidence"),
    ),
    "a no-diff final that claims a patch should be converted into recovery state",
  );
  assert(
    noDiffFinalModelClient.requests[1]?.[1]?.content.includes(
      "no repository write-tool evidence or content diff exists",
    ),
    "the retry prompt should tell the model the claimed final had no real diff",
  );

  const abandonedNoDiffFinalExecuted: string[] = [];
  const abandonedNoDiffFinalModelClient = new SequencedModelClient([
    JSON.stringify({
      type: "final",
      summary:
        "I\u2019m sorry, but I can\u2019t complete this task because I used an incorrect tool and can no longer continue within the required tool-only JSON workflow.",
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "astropy/io/ascii/qdp.py",
        startLine: 100,
        endLine: 100,
        content: "fixed\n",
      },
    }),
    '{"type":"final","summary":"Completed after abandoned final recovery."}',
  ]);
  const abandonedNoDiffFinalAgent = new CodingAgent(
    abandonedNoDiffFinalModelClient,
    new ToolRegistry([
      createRecordingTool("replace_range", abandonedNoDiffFinalExecuted, {
        ok: true,
        content: "Updated astropy/io/ascii/qdp.py",
        changeLedgerEntry: createFileToolChangeLedgerEntry({
          kind: "replace_range",
          path: "astropy/io/ascii/qdp.py",
          beforeContent: "old\n",
          afterContent: "fixed\n",
          summary: "Updated qdp parser.",
        }),
      }),
    ]),
  );
  const abandonedNoDiffFinalResult = await abandonedNoDiffFinalAgent.run({
    task:
      "SWE-bench fail-to-pass task: fix ascii.qdp lowercase command parsing in the repository.",
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "agent-protocol-abandoned-no-diff-final-recovery-smoke",
    repositoryContext: "Workspace summary: Astropy ascii parser.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedImplementationAndTestInspectionEvents(),
    maxSteps: 10,
    maxRecoverySteps: 4,
  });
  assert.deepEqual(
    abandonedNoDiffFinalExecuted,
    ["replace_range"],
    "post-inspection apology final with no diff should be recovered into an edit instead of accepted",
  );
  assert.equal(
    abandonedNoDiffFinalResult.finalSummary,
    "Completed after abandoned final recovery.",
  );
  const abandonedNoDiffFinalDiagnostics =
    abandonedNoDiffFinalResult.events.flatMap(
      (event) => event.diagnostics ?? [],
    );
  assert(
    abandonedNoDiffFinalDiagnostics.some(
      (diagnostic) =>
        diagnostic.kind === "final_without_write_tool_evidence" &&
        diagnostic.action === "recover_before_final" &&
        diagnostic.trigger === "abandoned_change_after_post_inspection",
    ),
    "post-inspection apology final should record an abandoned_change_after_post_inspection diagnostic",
  );
  const abandonedNoDiffFinalRetryPrompt =
    abandonedNoDiffFinalModelClient.requests[1]?.[1]?.content ?? "";
  assert(
    abandonedNoDiffFinalRetryPrompt.includes(
      "The previous final response is not accepted as completion.",
    ) &&
      abandonedNoDiffFinalRetryPrompt.includes(
        "Choose apply_patch or replace_range now",
      ) &&
      abandonedNoDiffFinalRetryPrompt.includes(
        "Do not finalize, apologize, verify, or claim tests passed",
      ),
    "recovery prompt should force edit-decision after abandoned no-diff final",
  );

  const applyPatchMismatchExecuted: string[] = [];
  const applyPatchMismatchModelClient = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "apply_patch",
      args: {
        path: "src/example.py",
        search: "print('old')\n",
        replace: "print('new')\n",
      },
    }),
    '{"type":"final","summary":"Completed after line-range edit."}',
  ]);
  const applyPatchMismatchAgent = new CodingAgent(
    applyPatchMismatchModelClient,
    new ToolRegistry([
      createRecordingTool("apply_patch", applyPatchMismatchExecuted, {
        ok: false,
        content: [
          "ERROR:",
          "Search string not found in src/example.py",
          "SUGGESTED_REPLACE_RANGE_CANDIDATE:",
          '{"path":"src/example.py","startLine":10,"endLine":10,"content":"print(\'new\')\\n"}',
        ].join("\n"),
      }),
      createRecordingTool("replace_range", applyPatchMismatchExecuted, {
        ok: true,
        content: "Updated src/example.py",
        changeLedgerEntry: createFileToolChangeLedgerEntry({
          kind: "replace_range",
          path: "src/example.py",
          beforeContent: "print('old')\n",
          afterContent: "print('new')\n",
          summary: "Updated src/example.py",
        }),
      }),
    ]),
  );
  const applyPatchMismatchResult = await applyPatchMismatchAgent.run({
    task:
      "Fix the issue in the current repository. Do not only explain a plan; make the change.",
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "agent-protocol-apply-patch-mismatch-normalization-smoke",
    repositoryContext: "Workspace summary: test repo.",
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedInspectionEvents(),
    maxSteps: 10,
  });
  assert.deepEqual(applyPatchMismatchExecuted, ["apply_patch", "replace_range"]);
  assert.equal(
    applyPatchMismatchResult.finalSummary,
    "Completed after line-range edit.",
  );
  assert.equal(
    applyPatchMismatchModelClient.requests.length,
    2,
    "apply_patch mismatch with a suggested candidate should auto-materialize replace_range before the next model request",
  );
  assert(
    applyPatchMismatchResult.events.some(
      (event) =>
        event.role === "tool" &&
        event.toolCall?.toolName === "replace_range" &&
        (event.diagnostics ?? []).some(
          (diagnostic) =>
            diagnostic.kind ===
              "apply_patch_mismatch_replace_range_materialized" &&
            diagnostic.action === "materialize_suggested_replace_range",
        ),
    ),
    "apply_patch exact-string mismatch should record immediate replace_range materialization evidence",
  );
  assert(
    applyPatchMismatchModelClient.requests[1]?.[1]?.content.includes(
      "apply_patch_mismatch_replace_range_materialized",
    ),
    "post-materialization prompt history should include the automatic replace_range diagnostic",
  );
  const applyPatchMismatchRetryPrompt =
    applyPatchMismatchModelClient.requests[1]?.[1]?.content ?? "";
  assert(
    applyPatchMismatchRetryPrompt.includes('"content"') &&
      applyPatchMismatchRetryPrompt.includes("print('new')"),
    "apply_patch mismatch recovery prompt should preserve the content-based replace_range candidate",
  );
  assert(
    !applyPatchMismatchRetryPrompt.includes('"replacement"'),
    "apply_patch mismatch recovery prompt must not preserve replacement-based replace_range guidance",
  );
  assert(
    !applyPatchMismatchRetryPrompt.includes("patch payload"),
    "apply_patch mismatch recovery prompt must not suggest unsupported patch payloads",
  );

  const applyPatchMismatchDetourExecuted: string[] = [];
  let applyPatchMismatchDetourReplaceRangeArgs: Record<string, unknown> | null =
    null;
  const applyPatchMismatchDetourModelClient = new SequencedModelClient([
    JSON.stringify({
      type: "batch",
      steps: [
        {
          type: "tool",
          tool: "apply_patch",
          args: {
            path: "django/core/checks/model_checks.py",
            search:
              "            db_table_models[model._meta.db_table].append(model._meta.label)\n",
            replace:
              "            db_table_models[router.db_for_write(model), model._meta.db_table].append(model._meta.label)\n",
          },
        },
        {
          type: "tool",
          tool: "read_file",
          args: {
            path: "django/core/checks/model_checks.py",
            symbol: "check_all_models",
          },
        },
        {
          type: "tool",
          tool: "apply_patch",
          args: {
            path: "django/core/checks/model_checks.py",
            search: "obj=db_table",
            replace: "obj=db_table[1]",
          },
        },
      ],
    }),
    '{"type":"final","summary":"Completed after normalized line-range edit."}',
  ]);
  const applyPatchMismatchDetourAgent = new CodingAgent(
    applyPatchMismatchDetourModelClient,
    new ToolRegistry([
      createRecordingTool("apply_patch", applyPatchMismatchDetourExecuted, {
        ok: false,
        content: [
          "ERROR:",
          "Search string not found in django/core/checks/model_checks.py",
          "SIMILAR_CONTEXT:",
          "22:             db_table_models[model._meta.db_table].append(model._meta.label)",
          "SUGGESTED_REPLACE_RANGE_CANDIDATE:",
          "{\"path\":\"django/core/checks/model_checks.py\",\"startLine\":22,\"endLine\":22,\"content\":\"            db_table_models[router.db_for_write(model), model._meta.db_table].append(model._meta.label)\\n\"}",
        ].join("\n"),
      }),
      createRecordingTool("read_file", applyPatchMismatchDetourExecuted, {
        ok: true,
        content: "should not execute detour read after apply_patch mismatch",
      }),
      createRecordingTool("shell", applyPatchMismatchDetourExecuted, {
        ok: true,
        content: "should not execute diff inspection before recovery edit",
      }),
      createRecordingTool("replace_range", applyPatchMismatchDetourExecuted, {
        ok: true,
        content: "Updated django/core/checks/model_checks.py",
        changeLedgerEntry: createFileToolChangeLedgerEntry({
          kind: "replace_range",
          path: "django/core/checks/model_checks.py",
          beforeContent:
            "            db_table_models[model._meta.db_table].append(model._meta.label)\n",
          afterContent:
            "            db_table_models[router.db_for_write(model), model._meta.db_table].append(model._meta.label)\n",
          summary: "Updated duplicate db_table grouping.",
        }),
      }, {
        onRun(args) {
          applyPatchMismatchDetourReplaceRangeArgs = args;
        },
      }),
    ]),
  );
  const applyPatchMismatchDetourResult =
    await applyPatchMismatchDetourAgent.run({
      task:
        "SWE-bench fail-to-pass task: fix django duplicate db_table system check. If an edit/apply operation reports an exact-string mismatch, immediately switch to replace_range.",
      workspaceRoot: "E:/tmp/workspace",
      approvalMode: "on-request",
      role: "implementer",
      runId: "agent-protocol-apply-patch-mismatch-detour-recovery-smoke",
      repositoryContext: "Workspace summary: Django.",
      repositoryContextReader: createUnusedRepositoryContextReader(),
      initialEvents: createCompletedImplementationAndTestInspectionEvents(),
      maxSteps: 10,
    });
  assert.deepEqual(
    applyPatchMismatchDetourExecuted,
    ["apply_patch", "replace_range"],
    "apply_patch mismatch recovery should execute the suggested replace_range and stop before model-proposed read/repeated apply_patch detours",
  );
  assert.equal(
    applyPatchMismatchDetourModelClient.requests.length,
    2,
    "apply_patch mismatch recovery should not require a model retry turn before executing replace_range",
  );
  assert.deepEqual(applyPatchMismatchDetourReplaceRangeArgs, {
    path: "django/core/checks/model_checks.py",
    startLine: 22,
    endLine: 22,
    content:
      "            db_table_models[router.db_for_write(model), model._meta.db_table].append(model._meta.label)\n",
  });
  assert.equal(
    applyPatchMismatchDetourResult.finalSummary,
    "Completed after normalized line-range edit.",
  );
  assert(
    applyPatchMismatchDetourResult.events.some(
      (event) =>
        event.role === "tool" &&
        (event.diagnostics ?? []).some(
          (diagnostic) =>
            diagnostic.kind ===
              "apply_patch_mismatch_replace_range_materialized" &&
            diagnostic.action === "materialize_suggested_replace_range",
        ),
    ),
    "apply_patch mismatch recovery should record direct replace_range materialization evidence",
  );

  const applyPatchMismatchDeletionExecuted: string[] = [];
  let applyPatchMismatchDeletionArgs: Record<string, unknown> | null = null;
  const applyPatchMismatchDeletionModelClient = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "apply_patch",
      args: {
        path: "src/cleanup.py",
        search: "    obsolete_call()\n",
        replace: "",
      },
    }),
    '{"type":"final","summary":"Completed after deletion line-range edit."}',
  ]);
  const applyPatchMismatchDeletionAgent = new CodingAgent(
    applyPatchMismatchDeletionModelClient,
    new ToolRegistry([
      createRecordingTool("apply_patch", applyPatchMismatchDeletionExecuted, {
        ok: false,
        content: [
          "ERROR:",
          "Search string not found in src/cleanup.py",
          "SUGGESTED_REPLACE_RANGE_CANDIDATE:",
          "{\"path\":\"src/cleanup.py\",\"startLine\":44,\"endLine\":44,\"content\":\"\"}",
        ].join("\n"),
      }),
      createRecordingTool("replace_range", applyPatchMismatchDeletionExecuted, {
        ok: true,
        content: "Updated src/cleanup.py",
        changeLedgerEntry: createFileToolChangeLedgerEntry({
          kind: "replace_range",
          path: "src/cleanup.py",
          beforeContent: "    obsolete_call()\n",
          afterContent: "",
          summary: "Removed obsolete cleanup call.",
        }),
      }, {
        onRun(args) {
          applyPatchMismatchDeletionArgs = args;
        },
      }),
    ]),
  );
  const applyPatchMismatchDeletionResult =
    await applyPatchMismatchDeletionAgent.run({
      task:
        "Fix the repository issue by removing the obsolete call. If apply_patch misses, use the suggested replace_range candidate.",
      workspaceRoot: "E:/tmp/workspace",
      approvalMode: "on-request",
      role: "implementer",
      runId: "agent-protocol-apply-patch-mismatch-deletion-smoke",
      repositoryContext: "Workspace summary: test repo.",
      repositoryContextReader: createUnusedRepositoryContextReader(),
      initialEvents: createCompletedInspectionEvents(),
      maxSteps: 10,
    });
  assert.deepEqual(
    applyPatchMismatchDeletionExecuted,
    ["apply_patch", "replace_range"],
    "apply_patch mismatch recovery should also materialize deletion candidates with empty replace_range content",
  );
  assert.deepEqual(applyPatchMismatchDeletionArgs, {
    path: "src/cleanup.py",
    startLine: 44,
    endLine: 44,
    content: "",
  });
  assert.equal(
    applyPatchMismatchDeletionResult.finalSummary,
    "Completed after deletion line-range edit.",
  );
  assert(
    applyPatchMismatchDeletionResult.events.some(
      (event) =>
        event.toolCall?.toolName === "replace_range" &&
        (event.diagnostics ?? []).some(
          (diagnostic) =>
            diagnostic.kind ===
              "apply_patch_mismatch_replace_range_materialized" &&
            diagnostic.action === "materialize_suggested_replace_range",
        ),
    ),
    "empty-content replacement should still carry the materialization diagnostic",
  );

  const postInspectionBlockedExecuted: string[] = [];
  const postInspectionBlockedModelClient = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: { pattern: "READ SERR|read serr" },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "astropy/io/ascii/qdp.py",
        startLine: 1,
        endLine: 320,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "repo_overview",
      args: { query: "qdp parser" },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "astropy/io/ascii/qdp.py",
        startLine: 84,
        endLine: 84,
        content: "    _line_type_re = re.compile(_type_re, re.IGNORECASE)\n",
      },
    }),
    '{"type":"final","summary":"Completed after edit-decision gate recovery."}',
  ]);
  const postInspectionBlockedAgent = new CodingAgent(
    postInspectionBlockedModelClient,
    new ToolRegistry([
      createRecordingTool("grep", postInspectionBlockedExecuted, {
        ok: true,
        content: "should not execute broad grep",
      }),
      createRecordingTool("read_file", postInspectionBlockedExecuted, {
        ok: true,
        content: "should not reread same file",
      }),
      createRecordingTool("repo_overview", postInspectionBlockedExecuted, {
        ok: true,
        content: "should not execute repo overview",
      }),
      createRecordingTool("replace_range", postInspectionBlockedExecuted, {
        ok: true,
        content: "Updated astropy/io/ascii/qdp.py",
        changeLedgerEntry: createFileToolChangeLedgerEntry({
          kind: "replace_range",
          path: "astropy/io/ascii/qdp.py",
          beforeContent: "    _line_type_re = re.compile(_type_re)\n",
          afterContent: "    _line_type_re = re.compile(_type_re, re.IGNORECASE)\n",
          summary: "Updated qdp command parser regex.",
        }),
      }),
    ]),
  );
  const postInspectionBlockedResult = await postInspectionBlockedAgent.run({
    task:
      "SWE-bench fail-to-pass task: fix ascii.qdp lowercase command parsing in the repository.",
    workspaceRoot: "E:/tmp/workspace",
    approvalMode: "on-request",
    role: "implementer",
    runId: "agent-protocol-post-inspection-edit-decision-block-smoke",
    repositoryContext: createLargeSemanticRepositoryContext(),
    repositoryContextReader: createUnusedRepositoryContextReader(),
    initialEvents: createCompletedImplementationAndTestInspectionEvents(),
    maxSteps: 10,
    maxRecoverySteps: 6,
  });
  assert.deepEqual(
    postInspectionBlockedExecuted,
    ["replace_range"],
    "post-inspection edit-decision mode should block broad grep, same-path reread, and repo exploration before executing the eventual edit",
  );
  assert.equal(
    postInspectionBlockedResult.finalSummary,
    "Completed after edit-decision gate recovery.",
  );
  const postInspectionDiagnostics = postInspectionBlockedResult.events.flatMap(
    (event) => event.diagnostics ?? [],
  );
  assert(
    postInspectionDiagnostics.some(
      (diagnostic) =>
        diagnostic.kind === "post_inspection_edit_decision_gate" &&
        diagnostic.action ===
          "block_unscoped_grep_after_implementation_and_test_read",
    ),
    "broad grep should be blocked after implementation + test oracle reads",
  );
  assert(
    postInspectionDiagnostics.some(
      (diagnostic) =>
        diagnostic.kind === "post_inspection_edit_decision_gate" &&
        diagnostic.action ===
          "block_repeated_read_after_implementation_and_test_read",
    ),
    "same-path read_file should be blocked after implementation + test oracle reads",
  );
  assert(
    postInspectionDiagnostics.some(
      (diagnostic) =>
        diagnostic.kind === "post_inspection_edit_decision_gate" &&
        diagnostic.action ===
          "block_broad_exploration_after_implementation_and_test_read",
    ),
    "repo_* exploration should be blocked after implementation + test oracle reads",
  );
  assert(
    postInspectionBlockedModelClient.requests[1]?.[1]?.content.includes(
      "Post-inspection edit-decision",
    ),
    "retry prompt should surface the edit-decision mode guidance",
  );

  const postInspectionNarrowReadExecuted: string[] = [];
  const postInspectionNarrowReadModelClient = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "astropy/io/ascii/core.py",
        startLine: 420,
        endLine: 455,
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "astropy/io/ascii/qdp.py",
        startLine: 100,
        endLine: 100,
        content: "fixed\n",
      },
    }),
    '{"type":"final","summary":"Completed after one narrow read."}',
  ]);
  const postInspectionNarrowReadAgent = new CodingAgent(
    postInspectionNarrowReadModelClient,
    new ToolRegistry([
      createRecordingTool("read_file", postInspectionNarrowReadExecuted, {
        ok: true,
        content:
          "FILE E:/tmp/workspace/astropy/io/ascii/core.py\n420: def read(...):\n455:     return reader.read(table)",
      }),
      createRecordingTool("replace_range", postInspectionNarrowReadExecuted, {
        ok: true,
        content: "Updated astropy/io/ascii/qdp.py",
        changeLedgerEntry: createFileToolChangeLedgerEntry({
          kind: "replace_range",
          path: "astropy/io/ascii/qdp.py",
          beforeContent: "old\n",
          afterContent: "fixed\n",
          summary: "Updated qdp parser.",
        }),
      }),
    ]),
  );
  const postInspectionNarrowReadResult =
    await postInspectionNarrowReadAgent.run({
      task:
        "SWE-bench fail-to-pass task: fix ascii.qdp lowercase command parsing in the repository.",
      workspaceRoot: "E:/tmp/workspace",
      approvalMode: "on-request",
      role: "implementer",
      runId: "agent-protocol-post-inspection-narrow-read-smoke",
      repositoryContext: createLargeSemanticRepositoryContext(),
      repositoryContextReader: createUnusedRepositoryContextReader(),
      initialEvents: createCompletedImplementationAndTestInspectionEvents(),
      maxSteps: 10,
    });
  assert.deepEqual(postInspectionNarrowReadExecuted, [
    "read_file",
    "replace_range",
  ]);
  assert.equal(
    postInspectionNarrowReadResult.finalSummary,
    "Completed after one narrow read.",
  );

  const postInspectionBlockedReadGrepEvidenceExecuted: string[] = [];
  const postInspectionBlockedReadGrepEvidenceModelClient =
    new SequencedModelClient([
      JSON.stringify({
        type: "tool",
        tool: "read_file",
        args: {
          path: "astropy/io/ascii/core.py",
          startLine: 420,
          endLine: 455,
        },
      }),
      JSON.stringify({
        type: "tool",
        tool: "read_file",
        args: {
          path: "astropy/io/ascii/fixedwidth.py",
          startLine: 240,
          endLine: 320,
        },
      }),
      JSON.stringify({
        type: "tool",
        tool: "replace_range",
        args: {
          path: "astropy/io/ascii/rst.py",
          startLine: 58,
          endLine: 62,
          content: "fixed\n",
        },
      }),
      '{"type":"final","summary":"Completed after grep evidence edit-decision."}',
    ]);
  const postInspectionBlockedReadGrepEvidenceAgent = new CodingAgent(
    postInspectionBlockedReadGrepEvidenceModelClient,
    new ToolRegistry([
      createRecordingTool(
        "read_file",
        postInspectionBlockedReadGrepEvidenceExecuted,
        {
          ok: true,
          content:
            "FILE E:/tmp/workspace/astropy/io/ascii/core.py\n420: def read(...):\n455:     return reader.read(table)",
        },
      ),
      createRecordingTool(
        "replace_range",
        postInspectionBlockedReadGrepEvidenceExecuted,
        {
          ok: true,
          content: "Updated astropy/io/ascii/rst.py",
          changeLedgerEntry: createFileToolChangeLedgerEntry({
            kind: "replace_range",
            path: "astropy/io/ascii/rst.py",
            beforeContent: "old\n",
            afterContent: "fixed\n",
            summary: "Updated rst parser.",
          }),
        },
      ),
    ]),
  );
  const postInspectionBlockedReadGrepEvidenceResult =
    await postInspectionBlockedReadGrepEvidenceAgent.run({
      task:
        "SWE-bench fail-to-pass task: support RST header rows in the repository.",
      workspaceRoot: "E:/tmp/workspace",
      approvalMode: "on-request",
      role: "implementer",
      runId: "agent-protocol-post-inspection-grep-evidence-smoke",
      repositoryContext: createLargeSemanticRepositoryContext(),
      repositoryContextReader: createUnusedRepositoryContextReader(),
      initialEvents: [
        ...createCompletedImplementationAndTestInspectionEvents(),
        createSuccessfulGrepEventForPostInspectionBlockedReadEvidence(),
      ],
      maxSteps: 10,
      maxRecoverySteps: 6,
    });
  assert.deepEqual(
    postInspectionBlockedReadGrepEvidenceExecuted,
    ["read_file", "replace_range"],
    "extra narrow read should be blocked, while prior grep evidence lets the model collapse to edit",
  );
  assert.equal(
    postInspectionBlockedReadGrepEvidenceResult.finalSummary,
    "Completed after grep evidence edit-decision.",
  );
  const postInspectionBlockedReadGrepEvidencePrompt =
    postInspectionBlockedReadGrepEvidenceModelClient.requests[2]?.[1]
      ?.content ?? "";
  assert(
    postInspectionBlockedReadGrepEvidencePrompt.includes(
      "Edit-decision evidence from prior grep for blocked read target:",
    ),
    "retry prompt should materialize prior grep evidence for the blocked read target",
  );
  assert(
    postInspectionBlockedReadGrepEvidencePrompt.includes(
      "astropy/io/ascii/fixedwidth.py:262:class FixedWidth(TableOutputter):",
    ) &&
      postInspectionBlockedReadGrepEvidencePrompt.includes(
        "astropy/io/ascii/fixedwidth.py:273:    header_rows = []",
    ),
    "retry prompt should include same-path grep lines for the blocked read range",
  );
  const postInspectionBlockedReadGrepEvidenceBlock =
    postInspectionBlockedReadGrepEvidencePrompt
      .split("Edit-decision evidence from prior grep for blocked read target:")[1]
      ?.split(
        "These lines were already available from earlier grep output; use them with the implementation/test reads to choose apply_patch or replace_range now.",
      )[0] ?? "";
  assert(
    !postInspectionBlockedReadGrepEvidenceBlock.includes(
      "docs/rst.py:273:    unrelated = True",
    ),
    "materialized evidence block should not include grep lines from unrelated paths",
  );
  const postInspectionBlockedReadGrepEvidenceDiagnostics =
    postInspectionBlockedReadGrepEvidenceResult.events.flatMap(
      (event) => event.diagnostics ?? [],
    );
  assert(
    postInspectionBlockedReadGrepEvidenceDiagnostics.some(
      (diagnostic) =>
        diagnostic.kind === "post_inspection_edit_decision_gate" &&
        diagnostic.action ===
          "block_extra_narrow_read_after_implementation_and_test_read",
    ),
    "gate should remain the blocker for the second narrow read",
  );

  const postInspectionSamePathSymbolReadExecuted: string[] = [];
  const postInspectionSamePathSymbolReadModelClient = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "astropy/io/ascii/core.py",
        symbol: "_get_writer",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "read_file",
      args: {
        path: "astropy/io/ascii/core.py",
        symbol: "_get_writer",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "replace_range",
      args: {
        path: "astropy/io/ascii/core.py",
        startLine: 1719,
        endLine: 1719,
        content: "    writer = Writer(**writer_kwargs)\n",
      },
    }),
    '{"type":"final","summary":"Completed after same-path symbol read."}',
  ]);
  const postInspectionSamePathSymbolReadAgent = new CodingAgent(
    postInspectionSamePathSymbolReadModelClient,
    new ToolRegistry([
      createRecordingTool("read_file", postInspectionSamePathSymbolReadExecuted, {
        ok: true,
        content:
          "FILE E:/tmp/workspace/astropy/io/ascii/core.py\n1710: def _get_writer(...):\n1719:     writer = Writer(**writer_kwargs)",
      }),
      createRecordingTool("replace_range", postInspectionSamePathSymbolReadExecuted, {
        ok: true,
        content: "Updated astropy/io/ascii/core.py",
        changeLedgerEntry: createFileToolChangeLedgerEntry({
          kind: "replace_range",
          path: "astropy/io/ascii/core.py",
          beforeContent: "    writer = Writer(**writer_kwargs)\n",
          afterContent: "    writer = Writer(**writer_kwargs)\n",
          summary: "Touched writer factory.",
        }),
      }),
    ]),
  );
  const postInspectionSamePathSymbolReadResult =
    await postInspectionSamePathSymbolReadAgent.run({
      task:
        "SWE-bench fail-to-pass task: support RST header rows in the repository.",
      workspaceRoot: "E:/tmp/workspace",
      approvalMode: "on-request",
      role: "implementer",
      runId: "agent-protocol-post-inspection-same-path-symbol-read-smoke",
      repositoryContext: createLargeSemanticRepositoryContext(),
      repositoryContextReader: createUnusedRepositoryContextReader(),
      initialEvents: createCompletedImplementationAndTestInspectionEvents(),
      maxSteps: 10,
      maxRecoverySteps: 6,
    });
  assert.deepEqual(
    postInspectionSamePathSymbolReadExecuted,
    ["read_file", "replace_range"],
    "same-path exact symbol read should be allowed once after broad/file-head context, then repeated same target should be blocked before eventual edit",
  );
  assert.equal(
    postInspectionSamePathSymbolReadResult.finalSummary,
    "Completed after same-path symbol read.",
  );
  const postInspectionSamePathSymbolReadDiagnostics =
    postInspectionSamePathSymbolReadResult.events.flatMap(
      (event) => event.diagnostics ?? [],
    );
  assert(
    postInspectionSamePathSymbolReadDiagnostics.some(
      (diagnostic) =>
        diagnostic.kind === "post_inspection_edit_decision_gate" &&
        diagnostic.action ===
          "block_repeated_read_after_implementation_and_test_read",
    ),
    "repeating the same exact symbol target should still be blocked",
  );

  const postInspectionScopedGrepExecuted: string[] = [];
  const postInspectionScopedGrepModelClient = new SequencedModelClient([
    JSON.stringify({
      type: "tool",
      tool: "grep",
      args: {
        pattern: "NO|no|READ|read",
        path: "astropy/io/ascii/qdp.py",
      },
    }),
    JSON.stringify({
      type: "tool",
      tool: "apply_patch",
      args: {
        path: "astropy/io/ascii/qdp.py",
        search: "NO",
        replace: "NO|no",
      },
    }),
    '{"type":"final","summary":"Completed after one scoped grep."}',
  ]);
  const postInspectionScopedGrepAgent = new CodingAgent(
    postInspectionScopedGrepModelClient,
    new ToolRegistry([
      createRecordingTool("grep", postInspectionScopedGrepExecuted, {
        ok: true,
        content: "astropy/io/ascii/qdp.py:101: if value == 'NO':",
      }),
      createRecordingTool("apply_patch", postInspectionScopedGrepExecuted, {
        ok: true,
        content: "PATCHED astropy/io/ascii/qdp.py",
        changeLedgerEntry: createFileToolChangeLedgerEntry({
          kind: "apply_patch",
          path: "astropy/io/ascii/qdp.py",
          beforeContent: "NO\n",
          afterContent: "NO|no\n",
          summary: "Updated qdp missing value parser.",
        }),
      }),
    ]),
  );
  const postInspectionScopedGrepResult =
    await postInspectionScopedGrepAgent.run({
      task:
        "SWE-bench fail-to-pass task: fix ascii.qdp lowercase command parsing in the repository.",
      workspaceRoot: "E:/tmp/workspace",
      approvalMode: "on-request",
      role: "implementer",
      runId: "agent-protocol-post-inspection-scoped-grep-smoke",
      repositoryContext: createLargeSemanticRepositoryContext(),
      repositoryContextReader: createUnusedRepositoryContextReader(),
      initialEvents: createCompletedImplementationAndTestInspectionEvents(),
      maxSteps: 10,
    });
  assert.deepEqual(postInspectionScopedGrepExecuted, ["grep", "apply_patch"]);
  assert.equal(
    postInspectionScopedGrepResult.finalSummary,
    "Completed after one scoped grep.",
  );

  console.log("Agent protocol recovery smoke passed.");
}

function createRecordingTool(
  name: ToolDefinition["name"],
  executedTools: string[],
  result: ToolResult,
  options: {
    onRun?: (args: Record<string, unknown>) => void;
  } = {},
): ToolDefinition {
  return {
    name,
    description: `${name} stub`,
    argsDescription: "{}",
    async run(rawArgs) {
      executedTools.push(name);
      options.onRun?.(rawArgs);
      return result;
    },
  };
}

function createPromptOnlyTool(
  name: ToolDefinition["name"],
  argsDescription: string,
): ToolDefinition {
  return {
    name,
    description: `${name} prompt fixture`,
    argsDescription,
    async run() {
      throw new Error("prompt fixture should not execute");
    },
  };
}

function createUnusedRepositoryContextReader() {
  const fail = async (): Promise<never> => {
    throw new Error("not used in this smoke");
  };

  return {
    getSummary: fail,
    retrieve: fail,
    getDependencyPath: fail,
    getDependencyNeighborhood: fail,
    getProjectSignals: fail,
    getExternalDependencyReferences: fail,
    getImpactReport: fail,
    getSymbolDefinitions: fail,
    getSymbolGraph: fail,
    getSymbolReferences: fail,
  };
}

function createCompletedInspectionEvents(): readonly SessionEvent[] {
  return [
    {
      timestamp: "2026-01-01T00:00:00.000Z",
      role: "assistant",
      content:
        '{"type":"tool","tool":"read_file","args":{"path":"README.md","startLine":1,"endLine":20}}',
    },
    {
      timestamp: "2026-01-01T00:00:01.000Z",
      role: "tool",
      content: [
        "Tool read_file",
        "Result:",
        "FILE E:/tmp/workspace/README.md",
        "1: Existing inspection context.",
      ].join("\n"),
      toolResultOk: true,
      toolCall: {
        toolName: "read_file",
        args: {
          path: "README.md",
          startLine: 1,
          endLine: 20,
        },
      },
    },
  ];
}

function createCompletedImplementationAndTestInspectionEvents(): readonly SessionEvent[] {
  return [
    {
      timestamp: "2026-01-01T00:00:00.000Z",
      role: "assistant",
      content:
        '{"type":"batch","steps":[{"type":"tool","tool":"read_file","args":{"path":"astropy/io/ascii/tests/test_qdp.py","startLine":1,"endLine":260}},{"type":"tool","tool":"read_file","args":{"path":"astropy/io/ascii/qdp.py","startLine":1,"endLine":320}}]}',
    },
    {
      timestamp: "2026-01-01T00:00:01.000Z",
      role: "tool",
      content: [
        "Tool read_file",
        "Result:",
        "FILE E:/tmp/workspace/astropy/io/ascii/tests/test_qdp.py",
        "1: def test_roundtrip():",
        "2:     assert table.read('read serr')",
      ].join("\n"),
      toolResultOk: true,
      toolCall: {
        toolName: "read_file",
        args: {
          path: "astropy/io/ascii/tests/test_qdp.py",
          startLine: 1,
          endLine: 260,
        },
      },
    },
    {
      timestamp: "2026-01-01T00:00:02.000Z",
      role: "tool",
      content: [
        "Tool read_file",
        "Result:",
        "FILE E:/tmp/workspace/astropy/io/ascii/qdp.py",
        "80: _line_type_re = re.compile(_type_re)",
        "100: def _line_type(line):",
      ].join("\n"),
      toolResultOk: true,
      toolCall: {
        toolName: "read_file",
        args: {
          path: "astropy/io/ascii/qdp.py",
          startLine: 1,
          endLine: 320,
        },
      },
    },
  ];
}

function createSuccessfulGrepEventForPostInspectionBlockedReadEvidence(): SessionEvent {
  return {
    timestamp: "2026-01-01T00:00:03.000Z",
    role: "tool",
    content: [
      "Tool grep",
      "Result:",
      "astropy/io/ascii/fixedwidth.py:262:class FixedWidth(TableOutputter):",
      "astropy/io/ascii/fixedwidth.py:273:    header_rows = []",
      "astropy/io/ascii/rst.py:59:    header_rows = ['name', 'unit']",
      "docs/rst.py:273:    unrelated = True",
    ].join("\n"),
    toolResultOk: true,
    toolCall: {
      toolName: "grep",
      args: {
        pattern: "header_rows|FixedWidth|header",
        path: "astropy/io/ascii",
      },
    },
  };
}

function createLargeSemanticRepositoryContext(): string {
  return [
    "- Project signals: . [python; files=1862; low-signal metadata that should not dominate working turns]",
    "- Top extensions: .py:942, .rst:325, .c:58",
    "High-confidence entry files / priority paths:",
    "- astropy/io/ascii/tests/test_qdp.py",
    "Semantic inspection hints:",
    "- Entry paths: docs.astropy.org/en/stable/api/astropy.io.ascii.QDP.html",
    "- Test oracle paths: astropy/io/ascii/tests/test_qdp.py",
    "- Assertion/test names: test_roundtrip, test_get_tables_from_qdp_file, test_read_example",
    "- Required downstream checks: parser/value-conversion path, nearby test assertion neighborhood",
    "Semantic inspection neighborhood (inspect before editing or explicitly rule out):",
    "- astropy/io/ascii/tests/test_qdp.py | reason=test oracle path | source=astropy/io/ascii/tests/test_qdp.py",
    "- astropy/io/ascii/qdp.py | reason=definition for symbol | source=QDP",
    "Semantic second-hop retrieval candidates:",
    "- astropy/io/ascii/tests/test_qdp.py | score=358 | semantic second-hop reference consumer: read; semantic second-hop reference consumer: Table; semantic second-hop reference consumer: QDP",
    "- astropy/io/ascii/tests/test_c_reader.py | score=112 | semantic second-hop nearby assertion file: test_roundtrip, test_get_tables_from_qdp_file",
    "Relevant files for the current task:",
    "- astropy/samp/lockfile_helpers.py | score=23 | path matches \"astropy\"; path matches \"file\"; filename matches \"file\"",
    "- astropy/samp/tests/web_profile_test_helpers.py | score=23 | path matches \"astropy\"; path matches \"file\"",
    "- astropy/table/table_helpers.py | score=23 | path matches \"astropy\"; path matches \"Table\"",
    "- astropy/io/ascii/qdp.py | score=91 | path matches \"qdp\"; semantic qdp parser target",
    ...Array.from({ length: 80 }, (_, index) =>
      `low signal repository context line ${index} that should be trimmed`,
    ),
  ].join("\n");
}

function createLargeGrepToolOutput(): string {
  return [
    "BACKEND: powershell-select-string-fallback",
    ...Array.from({ length: 120 }, (_, index) =>
      `astropy/io/ascii/tests/test_qdp.py:${index + 1}:def test_roundtrip_case_${index}(): assert Table.read('case.qdp', format='ascii.qdp')`,
    ),
    "",
    "... [tool output truncated: showing 80/270 lines and 6000/293832 chars from search results]",
    "Use a narrower grep pattern or glob, then read only the relevant line ranges; this was a partial result, not a missing tool result.",
  ].join("\n");
}

function createLargeReadFileToolOutput(): string {
  return [
    "FILE E:/tmp/workspace/astropy/io/ascii/qdp.py",
    ...Array.from({ length: 180 }, (_, index) => {
      const lineNumber = index + 1;
      if (lineNumber === 68) {
        return `${lineNumber}:             raise ValueError(f'Unrecognized QDP line: {line}')`;
      }
      if (lineNumber === 92) {
        return `${lineNumber}: def _line_type(line, delimiter=None):`;
      }
      return `${lineNumber}: qdp parser filler line ${index}`;
    }),
  ].join("\n");
}

function totalMessageChars(messages: readonly ModelMessage[]): number {
  return messages.reduce((sum, message) => sum + message.content.length, 0);
}

function countSubstring(value: string, needle: string): number {
  return value.split(needle).length - 1;
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
