import assert from "node:assert/strict";
import {
  AgentProtocolParseError,
  hasMixedToolFinalPayload,
  parseAgentTurnFromRaw,
  parseAgentStepFromRaw,
  recoverToolBatchFromRaw,
} from "./protocol.js";

async function main(): Promise<void> {
  const singleToolWithTag = parseAgentStepFromRaw(
    [
      '{"type":"tool","tool":"read_file","args":{"path":"prima_method/agent/rp_project.py"}}',
      "</intradoc>",
    ].join("\n"),
  );
  assert.equal(singleToolWithTag.type, "tool");
  assert.equal(singleToolWithTag.tool, "read_file");
  assert.deepEqual(singleToolWithTag.args, {
    path: "prima_method/agent/rp_project.py",
  });

  assert.throws(
    () =>
      parseAgentStepFromRaw(
        [
          '{"type":"read_file","args":{"path":"prima_method/agent/rp_project.py","startLine":1,"endLine":200}}',
          '{"type":"grep","args":{"pattern":"class|def main","glob":"prima_method/__main__.py"}}',
          '{"type":"grep","args":{"pattern":"def main","path":"prima_method/cli.py"}}',
          "</intradoc>",
        ].join("\n"),
      ),
    /multiple adjacent JSON objects instead of the required single JSON object/i,
  );

  const plainTextFinal = parseAgentStepFromRaw("Hello.");
  assert.equal(plainTextFinal.type, "final");
  assert.equal(plainTextFinal.summary, "Hello.");

  const topLevelTaskPlanFinal = parseAgentStepFromRaw(
    JSON.stringify({
      summary: "Planning complete.",
      goal: "Update src/a.ts",
      targetFiles: ["src/a.ts"],
      editScope: ["src/a.ts"],
      risks: ["Keep the patch minimal."],
      explorerTasks: [],
      verificationTargets: ["src/a.ts"],
      doneCriteria: ["Do the edit."],
    }),
  );
  assert.equal(topLevelTaskPlanFinal.type, "final");
  assert.equal(topLevelTaskPlanFinal.summary, "Planning complete.");
  assert.deepEqual(topLevelTaskPlanFinal.artifact, {
    goal: "Update src/a.ts",
    targetFiles: ["src/a.ts"],
    editScope: ["src/a.ts"],
    risks: ["Keep the patch minimal."],
    explorerTasks: [],
    verificationTargets: ["src/a.ts"],
    doneCriteria: ["Do the edit."],
  });

  const bareDiscoveryArtifactFinal = parseAgentStepFromRaw(
    JSON.stringify({
      highConfidenceFiles: ["statistics.py", "md_to_txt_converter.py"],
      findings: ["Both files need an early --help guard."],
      risks: ["Keep existing path handling intact for non-help runs."],
      verificationHints: ["python statistics.py --help"],
      tasks: [],
    }),
  );
  assert.equal(bareDiscoveryArtifactFinal.type, "final");
  assert.match(
    bareDiscoveryArtifactFinal.summary,
    /Discovery artifact prepared for statistics\.py, md_to_txt_converter\.py\./,
  );
  assert.deepEqual(bareDiscoveryArtifactFinal.artifact, {
    highConfidenceFiles: ["statistics.py", "md_to_txt_converter.py"],
    findings: ["Both files need an early --help guard."],
    risks: ["Keep existing path handling intact for non-help runs."],
    verificationHints: ["python statistics.py --help"],
    tasks: [],
  });

  const replaceRangeToolCall = parseAgentStepFromRaw(
    '{"type":"tool","tool":"replace_range","args":{"path":"src/app.ts","startLine":10,"endLine":14,"content":"replacement"}}',
  );
  assert.equal(replaceRangeToolCall.type, "tool");
  assert.equal(replaceRangeToolCall.tool, "replace_range");
  assert.deepEqual(replaceRangeToolCall.args, {
    path: "src/app.ts",
    startLine: 10,
    endLine: 14,
    content: "replacement",
  });
  const singleToolTurn = parseAgentTurnFromRaw(
    '{"type":"tool","tool":"read_file","args":{"path":"README.md"}}',
  );
  assert.equal(singleToolTurn.type, "tool");
  if (singleToolTurn.type !== "tool") {
    throw new Error("single tool turn did not parse as a tool");
  }
  assert.equal(singleToolTurn.tool, "read_file");

  assert.throws(
    () =>
      parseAgentTurnFromRaw(
        [
          '{"type":"tool","tool":"read_file","args":{"path":"a.txt"}}',
          '{"type":"tool","tool":"grep","args":{"pattern":"x"}}',
        ].join("\n"),
      ),
    /type=batch/i,
  );

  assert.throws(
    () =>
      parseAgentTurnFromRaw(
        JSON.stringify([
          { type: "tool", tool: "read_file", args: { path: "a.txt" } },
          { type: "tool", tool: "grep", args: { pattern: "x" } },
        ]),
      ),
    /type=batch/i,
  );

  const explicitBatchTurn = parseAgentTurnFromRaw(
    JSON.stringify({
      type: "batch",
      steps: [
        { type: "tool", tool: "read_file", args: { path: "a.txt" } },
        { type: "tool", tool: "grep", args: { pattern: "x" } },
      ],
    }),
  );
  assert.equal(explicitBatchTurn.type, "batch");
  if (explicitBatchTurn.type !== "batch") {
    throw new Error("explicit batch turn did not parse as a batch");
  }
  assert.deepEqual(
    explicitBatchTurn.steps.map((step) => step.tool),
    ["read_file", "grep"],
  );

  const toolPlusFinalRaw = [
    '{"type":"tool","tool":"read_file","args":{"path":"README.md"}}',
    '{"type":"final","summary":"Do not finish before the tool result."}',
  ].join("\n");
  const toolPlusFinalTurn = parseAgentTurnFromRaw(toolPlusFinalRaw);
  assert.equal(toolPlusFinalTurn.type, "tool");
  if (toolPlusFinalTurn.type !== "tool") {
    throw new Error("tool plus final turn did not preserve the executable tool");
  }
  assert.equal(toolPlusFinalTurn.tool, "read_file");
  assert.equal(
    hasMixedToolFinalPayload(toolPlusFinalRaw),
    true,
    "tool plus final turn should be diagnosed even when the tool is preserved",
  );

  const inlineSummaryToolRaw = JSON.stringify({
    type: "tool",
    tool: "read_file",
    args: { path: "README.md" },
    summary: "",
  });
  const inlineSummaryToolTurn = parseAgentTurnFromRaw(inlineSummaryToolRaw);
  assert.equal(inlineSummaryToolTurn.type, "tool");
  assert.equal(
    hasMixedToolFinalPayload(inlineSummaryToolRaw),
    true,
    "tool payloads with stray summary fields should be diagnosed as mixed payloads",
  );

  const batchPlusFinalRaw = [
    '{"type":"batch","steps":[{"type":"tool","tool":"read_file","args":{"path":"README.md"}},{"type":"tool","tool":"grep","args":{"pattern":"Usage"}}]}',
    '{"type":"final","summary":"Do not finish before the batch results."}',
  ].join("\n");
  const batchPlusFinalTurn = parseAgentTurnFromRaw(batchPlusFinalRaw);
  assert.equal(batchPlusFinalTurn.type, "batch");
  if (batchPlusFinalTurn.type !== "batch") {
    throw new Error("batch plus final turn did not preserve executable tools");
  }
  assert.deepEqual(
    batchPlusFinalTurn.steps.map((step) => step.tool),
    ["read_file", "grep"],
  );
  assert.equal(
    hasMixedToolFinalPayload(batchPlusFinalRaw),
    true,
    "batch plus final turn should be diagnosed even when the batch is preserved",
  );

  assert.throws(
    () =>
      parseAgentTurnFromRaw(
        [
          '{"type":"tool","tool":"read_file","args":{"path":"README.md"}}',
          '{"type":"tool","tool":"grep","args":{"pattern":"Usage"}}',
          '{"type":"final","summary":"Do not finish before the tool results."}',
        ].join("\n"),
      ),
    /type=batch/i,
  );

  const duplicateBatchPlusSummaryRaw = [
    '{"type":"batch","steps":[{"type":"tool","tool":"grep","args":{"pattern":"Unrecognized QDP line","glob":"astropy/io/ascii/qdp.py"}},{"type":"tool","tool":"read_file","args":{"path":"astropy/io/ascii/qdp.py","startLine":1,"endLine":260}}]}',
    '{"type":"batch","steps":[{"type":"tool","tool":"apply_patch","args":{"path":"astropy/io/ascii/qdp.py","search":"elif re.match(command_re, line):","replace":"elif re.match(command_re, line, re.IGNORECASE):","replaceAll":true}}]}',
    '{"summary":"I am missing the tool outputs for the inspection and test run."}',
  ].join("");
  assert.throws(
    () => parseAgentTurnFromRaw(duplicateBatchPlusSummaryRaw),
    /type=batch/i,
  );
  const duplicateBatchPlusSummaryTurn = recoverToolBatchFromRaw(
    duplicateBatchPlusSummaryRaw,
  );
  assert(duplicateBatchPlusSummaryTurn);
  if (!duplicateBatchPlusSummaryTurn) {
    throw new Error("duplicate batch plus summary did not preserve the first batch");
  }
  assert.deepEqual(
    duplicateBatchPlusSummaryTurn.steps.map((step) => step.tool),
    ["grep", "read_file"],
  );
  assert.equal(
    hasMixedToolFinalPayload(duplicateBatchPlusSummaryRaw),
    true,
    "duplicate batch plus summary should be diagnosed even when the first batch is preserved",
  );

  const finalOnlyTurn = parseAgentTurnFromRaw(
    '{"type":"final","summary":"Done."}',
  );
  assert.equal(finalOnlyTurn.type, "final");
  if (finalOnlyTurn.type !== "final") {
    throw new Error("final-only turn did not parse as a final answer");
  }
  assert.equal(finalOnlyTurn.summary, "Done.");

  const ignoresPlaceholderNoise = parseAgentStepFromRaw(
    [
      "[...]",
      '{"type":"final","summary":"Recovered after placeholder noise."}',
    ].join("\n"),
  );
  assert.equal(ignoresPlaceholderNoise.type, "final");
  assert.equal(ignoresPlaceholderNoise.summary, "Recovered after placeholder noise.");

  const salvagesLastAdjacentFinal = parseAgentStepFromRaw(
    [
      '{"type":"tool","tool":"read_file","args":{"path":"README.md"}}',
      '{"type":"final","summary":"Recovered final after adjacent tool JSON."}',
    ].join("\n"),
  );
  assert.equal(salvagesLastAdjacentFinal.type, "final");
  assert.equal(
    salvagesLastAdjacentFinal.summary,
    "Recovered final after adjacent tool JSON.",
  );

  const salvagesToolAfterStructuredNoise = parseAgentStepFromRaw(
    [
      '{"note":"I will inspect the file next."}',
      '{"type":"tool","tool":"read_file","args":{"path":"README.md"}}',
    ].join("\n"),
  );
  assert.equal(salvagesToolAfterStructuredNoise.type, "tool");
  assert.equal(salvagesToolAfterStructuredNoise.tool, "read_file");

  const salvagesFinalAfterToolAndProse = parseAgentStepFromRaw(
    [
      '{"type":"tool","tool":"grep","args":{"pattern":"Usage"}}',
      "I found the relevant location and can finish now.",
      '{"type":"final","summary":"Recovered final after mixed output."}',
    ].join("\n"),
  );
  assert.equal(salvagesFinalAfterToolAndProse.type, "final");
  assert.equal(
    salvagesFinalAfterToolAndProse.summary,
    "Recovered final after mixed output.",
  );

  assert.throws(
    () =>
      parseAgentStepFromRaw(
        JSON.stringify([
          { type: "tool", tool: "read_file", args: { path: "a.txt" } },
          { type: "tool", tool: "grep", args: { pattern: "x" } },
        ]),
      ),
    /multiple structured payloads instead of the required single JSON object/i,
  );

  assert.throws(
    () =>
      parseAgentStepFromRaw(
        [
          '{"type":"tool","tool":"read_file","args":{"path":"a.txt"}}',
          '{"type":"tool","tool":"grep","args":{"pattern":"x"}}',
        ].join("\n"),
      ),
    (error) =>
      error instanceof AgentProtocolParseError &&
      error.category === "multiple-json" &&
      error.recoverable,
  );

  assert.throws(
    () =>
      parseAgentStepFromRaw(
        [
          '{"type":"tool","tool":"read_file","args":{"path":"a.txt"}}',
          '{"type":"tool","tool":"read_file","args":{"path":"a.txt"}}',
        ].join("\n"),
      ),
    (error) =>
      error instanceof AgentProtocolParseError &&
      error.category === "multiple-json" &&
      error.recoverable,
  );

  assert.throws(
    () =>
      parseAgentStepFromRaw(
        [
          "<minimax:tool_call>",
          '<invoke name="shell">',
          '<command">powershell -Command "Get-Content README.md"</command>',
          '<rationale">read the readme</rationale>',
          "</minimax:tool_call>",
        ].join("\n"),
      ),
    /tool-call-like markup instead of the required JSON object/i,
  );

  assert.throws(
    () =>
      parseAgentStepFromRaw(
        [
          "<tool>",
          "replace_range",
          "statistics.py",
          "80",
          "86",
          "patched content",
          "</tool>",
        ].join("\n"),
      ),
    /tool-call-like markup instead of the required JSON object/i,
  );

  console.log("Protocol parser smoke passed.");
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
