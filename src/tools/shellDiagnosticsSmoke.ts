import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { maybeTruncateToolOutput } from "./outputDiagnostics.js";
import {
  createShellWriteIntentWithoutEffectDiagnostics,
  shellTool,
  shouldFailShellOutputTruncatedReadOnlyCommand,
} from "./shell.js";

async function main(): Promise<void> {
  const noEffectDiagnostics = createShellWriteIntentWithoutEffectDiagnostics({
    command: "python -c \"Path('target.py').write_text(text)\"",
    fileChanges: [],
    observedPaths: [],
  });
  const diagnostic = noEffectDiagnostics?.find(
    (entry) => entry.kind === "shell_write_intent_without_effect",
  );
  assert(diagnostic, "expected no-effect write-intent diagnostic");
  assert.deepEqual(diagnostic.write_intent_signals, [
    "python_path_write_text",
  ]);
  assert.match(diagnostic.invariant, /verify a non-empty repository diff/);

  const withContentDiff = createShellWriteIntentWithoutEffectDiagnostics({
    command: "python -c \"Path('target.py').write_text(text)\"",
    fileChanges: [{ path: "target.py" }],
    observedPaths: ["target.py"],
  });
  assert.equal(withContentDiff, undefined);

  const readOnly = createShellWriteIntentWithoutEffectDiagnostics({
    command: "python -m pytest tests/test_target.py",
    fileChanges: [],
    observedPaths: [],
  });
  assert.equal(readOnly, undefined);

  const stdoutOnlyReadback = createShellWriteIntentWithoutEffectDiagnostics({
    command:
      "python -c \"import pathlib, sys; lines=pathlib.Path('target.py').read_text().splitlines(); sys.stdout.write('\\n'.join(lines))\"",
    fileChanges: [],
    observedPaths: [],
  });
  assert.equal(stdoutOnlyReadback, undefined);

  const observedNoDiff = createShellWriteIntentWithoutEffectDiagnostics({
    command: "Set-Content target.txt value",
    fileChanges: [],
    observedPaths: ["target.txt"],
  });
  assert.equal(observedNoDiff?.[0]?.observed_paths[0], "target.txt");

  const oversized = maybeTruncateToolOutput({
    toolName: "read_file",
    outputName: "file content",
    content: Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join("\n"),
    charLimit: 80,
    lineLimit: 5,
    path: "src/large.ts",
    requestedRange: "full file",
    guidance: "Use read_file with startLine/endLine; this was a partial result, not a missing tool result.",
  });
  assert(oversized.diagnostic, "expected output truncation diagnostic");
  assert.equal(oversized.diagnostic.kind, "tool_output_truncated");
  assert.equal(oversized.diagnostic.tool_name, "read_file");
  assert.match(oversized.content, /tool output truncated/);
  assert.match(oversized.content, /partial result, not a missing tool result/);
  assert.equal(
    shouldFailShellOutputTruncatedReadOnlyCommand({
      command: "powershell -Command \"Get-Content src/large.ts\"",
      riskClass: "read-only",
      diagnostics: [oversized.diagnostic],
    }),
    true,
  );
  assert.equal(
    shouldFailShellOutputTruncatedReadOnlyCommand({
      command: "npm run test",
      riskClass: "package-script",
      diagnostics: [oversized.diagnostic],
    }),
    false,
  );

  const workspaceRoot = join(
    process.cwd(),
    ".auto-code",
    ".tmp-shell-no-effect-smoke",
  );
  await rm(workspaceRoot, { recursive: true, force: true });
  await mkdir(workspaceRoot, { recursive: true });
  const noEffectShellResult = await shellTool.run(
    {
      command: "cmd /c rem writeFileSync('target.txt')",
    },
    {
      workspaceRoot,
      approvalMode: "always",
      role: "single-agent",
      runId: "shell-no-effect-smoke",
      repositoryContext: createUnusedRepositoryContextReader(),
    },
  );
  assert.equal(noEffectShellResult.ok, false);
  if (/spawn EPERM/i.test(noEffectShellResult.content)) {
    assert.match(noEffectShellResult.content, /ERROR:\nspawn EPERM/);
  } else {
    assert.equal(
      noEffectShellResult.changeLedgerEntry?.executionStatus,
      "failed",
    );
    assert.match(noEffectShellResult.content, /observed no repository content changes/);
    assert(
      noEffectShellResult.diagnostics?.some(
        (entry) => entry.kind === "shell_write_intent_without_effect",
      ),
      "expected shell no-effect diagnostic on tool result",
    );
  }
  await rm(workspaceRoot, { recursive: true, force: true });

  console.log("Shell diagnostics smoke passed.");
}

function createUnusedRepositoryContextReader() {
  const fail = async (): Promise<never> => {
    throw new Error("repository context should not be used in this smoke");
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

void main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
