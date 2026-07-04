import type { ModelClient, ModelMessage } from "./base.js";

export class MockModelClient implements ModelClient {
  async complete(messages: ModelMessage[]): Promise<string> {
    const userMessage = messages.at(-1)?.content ?? "";
    const stageRole = extractSequentialStageRole(userMessage);

    if (!stageRole) {
      return JSON.stringify({
        type: "final",
        summary:
          "Mock provider is active. The CLI, prompt assembly, session persistence, and command wiring are working. Switch to a real provider to execute repository tasks.",
      });
    }

    const originalTask = extractOriginalTask(userMessage);

    switch (stageRole) {
      case "coordinator-planning":
        return JSON.stringify({
          type: "final",
          summary: "Prepared a structured task plan for the sequential demo run.",
          artifact: createPlanningArtifact(originalTask),
        });
      case "explorer":
        return JSON.stringify({
          type: "final",
          summary: buildExplorerSummary(userMessage, originalTask),
          artifact: createExplorerArtifact(userMessage, originalTask),
        });
      case "implementer":
        return JSON.stringify(handleImplementerStage(userMessage, originalTask));
      case "verifier":
        return JSON.stringify(handleVerifierStage(userMessage, originalTask));
      case "coordinator-synthesis":
        return JSON.stringify({
          type: "final",
          summary: buildSynthesisSummary(userMessage, originalTask),
          artifact: createSynthesisArtifact(userMessage, originalTask),
        });
    }

    return JSON.stringify({
      type: "final",
      summary: "Mock provider completed the demonstration run.",
    });
  }
}

function handleImplementerStage(
  userMessage: string,
  originalTask: string,
): Record<string, unknown> {
  if (!taskLikelyRequiresEdit(originalTask)) {
    return {
      type: "final",
      summary: "No code changes were required for this task.",
      artifact: {
        plannedEdits: [],
        actualEdits: [],
        changedFiles: [],
        status: "completed",
        notes: ["The task was read-only."],
        blockedReasons: [],
      },
    };
  }

  if (hasApprovalDenied(userMessage, "apply_patch")) {
    return {
      type: "final",
      summary: "The code change is blocked because apply_patch was denied by the current approval mode.",
      artifact: {
        plannedEdits: ["Fix subtotal calculation in src/pricing.js."],
        actualEdits: [],
        changedFiles: [],
        status: "blocked",
        notes: [],
        blockedReasons: [
          "apply_patch was denied by the current approval mode.",
        ],
      },
    };
  }

  const applyPatchSection = extractToolSection(userMessage, "apply_patch");
  if (applyPatchSection && /PATCHED |WROTE /i.test(applyPatchSection)) {
    return {
      type: "final",
      summary: "Updated src/pricing.js so subtotal multiplies unit price by quantity before the member discount.",
      artifact: {
        plannedEdits: ["Fix subtotal calculation in src/pricing.js."],
        actualEdits: [
          "Changed subtotal to multiply unit price by quantity.",
        ],
        changedFiles: ["src/pricing.js"],
        status: "completed",
        notes: ["The patch was applied successfully."],
        blockedReasons: [],
      },
    };
  }

  if (applyPatchSection && /Search string not found/i.test(applyPatchSection)) {
    if (taskAppearsAlreadyFixed(userMessage)) {
      return {
        type: "final",
        summary:
          "src/pricing.js already multiplies unit price by quantity, so no additional edit was required.",
        artifact: {
          plannedEdits: ["Fix subtotal calculation in src/pricing.js if needed."],
          actualEdits: [
            "Confirmed that src/pricing.js already uses the quantity-aware subtotal logic.",
          ],
          changedFiles: [],
          status: "completed",
          notes: [
            "apply_patch could not find the buggy source because the workspace was already fixed.",
          ],
          blockedReasons: [],
        },
      };
    }

    return {
      type: "final",
      summary: "The mock patch step did not find the expected buggy subtotal code to replace.",
      artifact: {
        plannedEdits: ["Fix subtotal calculation in src/pricing.js."],
        actualEdits: [],
        changedFiles: [],
        status: "failed",
        notes: ["The expected buggy source was not present in src/pricing.js."],
        blockedReasons: [],
      },
    };
  }

  if (isDemoFixTask(originalTask)) {
    return {
      type: "tool",
      tool: "apply_patch",
      rationale:
        "Fix the subtotal bug by multiplying each item unit price by its quantity.",
      args: {
        path: "src/pricing.js",
        search: "return items.reduce((total, item) => total + item.unitPrice, 0);",
        replace:
          "return items.reduce(\n    (total, item) => total + item.unitPrice * item.quantity,\n    0,\n  );",
      },
    };
  }

  return {
    type: "final",
    summary: "No deterministic edit path is configured for this mock task.",
    artifact: {
      plannedEdits: [],
      actualEdits: [],
      changedFiles: [],
      status: "failed",
      notes: ["The mock provider only automates the seeded demo repair flow."],
      blockedReasons: [],
    },
  };
}

function handleVerifierStage(
  userMessage: string,
  originalTask: string,
): Record<string, unknown> {
  const verificationCommand = extractVerificationCommand(userMessage) ?? "npm.cmd test";

  if (/\bVerification mode:\s*off\b/i.test(userMessage)) {
    return {
      type: "final",
      summary: "Verification is disabled for this run.",
      artifact: {
        verdict: "passed",
        commands: [],
        evidence: ["Verification mode is off."],
        verifiedFiles: [],
        notes: [],
        blockedReasons: [],
      },
    };
  }

  if (/No command available\./.test(userMessage) && /\bVerification mode:\s*required\b/i.test(userMessage)) {
    return {
      type: "final",
      summary: "Verification is blocked because required verification has no executable command.",
      artifact: {
        verdict: "blocked",
        commands: [],
        evidence: [],
        verifiedFiles: ["test/checkout.test.js"],
        notes: [],
        blockedReasons: [
          "Required verification did not have an executable command.",
        ],
      },
    };
  }

  if (hasApprovalDenied(userMessage, "shell")) {
    return {
      type: "final",
      summary: "Verification is blocked because shell execution was denied by the current approval mode.",
      artifact: {
        verdict: "blocked",
        commands: [verificationCommand],
        evidence: [],
        verifiedFiles: ["test/checkout.test.js"],
        notes: [],
        blockedReasons: ["shell execution was denied by the current approval mode."],
      },
    };
  }

  const shellSection = extractToolSection(userMessage, "shell");
  if (shellSection && hasToolSuccess(userMessage, "shell")) {
    if (
      /\b1\s+pass\b|\b1\s+tests?,\s*1\s+pass\b|#\s*pass\s+1|#\s*fail\s+0\b/i
        .test(shellSection)
    ) {
      return {
        type: "final",
        summary: "Ran the focused verification command and the checkout test passed.",
        artifact: {
          verdict: "passed",
          commands: [verificationCommand],
          evidence: ["The checkout test passed."],
          verifiedFiles: ["test/checkout.test.js"],
          notes: [],
          blockedReasons: [],
        },
      };
    }

    return {
      type: "final",
      summary: "The verification command ran, but the result still indicates a failure.",
      artifact: {
        verdict: "failed",
        commands: [verificationCommand],
        evidence: ["The verification command reported a failure."],
        verifiedFiles: ["test/checkout.test.js"],
        notes: [],
        blockedReasons: [],
      },
    };
  }

  if (isDemoFixTask(originalTask)) {
    return {
      type: "tool",
      tool: "shell",
      rationale: "Run the smallest relevant verification command for the demo workspace.",
      args: {
        command: verificationCommand,
        timeoutMs: 60000,
      },
    };
  }

  return {
    type: "final",
    summary: "No deterministic verification path is configured for this mock task.",
    artifact: {
      verdict: "passed",
      commands: [],
      evidence: ["This mock task does not require verification."],
      verifiedFiles: [],
      notes: [],
      blockedReasons: [],
    },
  };
}

function createPlanningArtifact(originalTask: string): Record<string, unknown> {
  const targetFiles = extractLikelyPaths(originalTask);
  return {
    goal: originalTask,
    targetFiles,
    editScope: targetFiles.length > 0 ? targetFiles : ["Keep the change minimal."],
    risks: ["Do not claim edits or verification without tool evidence."],
    explorerTasks: [
      createExplorerTask("explorer-file-scope", "file-scope", targetFiles),
      createExplorerTask("explorer-dependency-scope", "dependency-scope", targetFiles),
      createExplorerTask("explorer-symbol-scope", "symbol-scope", targetFiles),
    ],
    verificationTargets: ["test/checkout.test.js"],
    doneCriteria: [
      "Workspace changes are evidence-backed.",
      "Verification status is explicit.",
    ],
  };
}

function createExplorerArtifact(
  userMessage: string,
  originalTask: string,
): Record<string, unknown> {
  const targetFiles = extractLikelyPaths(originalTask);
  const demoPricingState = resolveDemoPricingState(userMessage);
  return {
    highConfidenceFiles:
      targetFiles.length > 0
        ? targetFiles
        : ["src/pricing.js", "src/cart.js", "test/checkout.test.js"],
    findings: isDemoFixTask(originalTask)
      ? buildDemoExplorerFindings(demoPricingState)
      : ["The task can be handled within the most relevant repository files."],
    risks: ["Avoid unrelated changes outside the requested scope."],
    verificationHints: ["test/checkout.test.js", "npm.cmd test"],
    tasks: [
      {
        ...createExplorerTask(
          "explorer-file-scope",
          "file-scope",
          targetFiles,
        ),
        status: "completed",
        summary: "Reviewed the likely implementation files.",
      },
      {
        ...createExplorerTask(
          "explorer-dependency-scope",
          "dependency-scope",
          targetFiles,
        ),
        status: "completed",
        summary: "Reviewed the small dependency neighborhood for the task.",
      },
      {
        ...createExplorerTask(
          "explorer-symbol-scope",
          "symbol-scope",
          targetFiles,
        ),
        status: "completed",
        summary: "Identified the verification target and hot symbols.",
      },
    ],
  };
}

function createExplorerTask(
  id: string,
  kind: string,
  targetFiles: readonly string[],
): Record<string, unknown> {
  return {
    id,
    kind,
    title: `Mock ${kind} task`,
    instructions: `Inspect the ${kind} evidence for the requested task.`,
    targetPaths: targetFiles,
    status: "pending",
  };
}

function buildExplorerSummary(
  userMessage: string,
  originalTask: string,
): string {
  if (!isDemoFixTask(originalTask)) {
    return "Collected the relevant repository files and verification hints.";
  }

  switch (resolveDemoPricingState(userMessage)) {
    case "buggy":
      return "The bug is in src/pricing.js where subtotal ignores quantity; checkout.test.js is the focused verification target.";
    case "fixed":
      return "src/pricing.js already uses the quantity-aware subtotal logic; checkout.test.js remains the focused verification target.";
    default:
      return "Inspected src/pricing.js and checkout.test.js; checkout.test.js is the focused verification target.";
  }
}

function buildDemoExplorerFindings(
  pricingState: "buggy" | "fixed" | "unknown",
): readonly string[] {
  switch (pricingState) {
    case "buggy":
      return [
        "src/pricing.js calculates subtotal without multiplying by quantity.",
        "test/checkout.test.js is the focused regression test.",
      ];
    case "fixed":
      return [
        "src/pricing.js already multiplies unit price by quantity.",
        "test/checkout.test.js remains the focused regression test.",
      ];
    default:
      return [
        "src/pricing.js is the hot path for the subtotal logic.",
        "test/checkout.test.js is the focused regression test.",
      ];
  }
}

function createSynthesisArtifact(
  userMessage: string,
  originalTask: string,
): Record<string, unknown> {
  const status = hasApprovalDenied(userMessage)
    ? "blocked"
    : hasPassingVerificationSignal(userMessage)
      ? "passed"
      : isDemoFixTask(originalTask)
        ? "failed"
        : "passed";

  return {
    status,
    summary: buildSynthesisSummary(userMessage, originalTask),
    changedFiles: hasToolSuccess(userMessage, "apply_patch")
      ? ["src/pricing.js"]
      : [],
    verification:
      hasToolSuccess(userMessage, "shell") && hasPassingVerificationSignal(userMessage)
        ? "Ran npm.cmd test successfully."
        : hasApprovalDenied(userMessage, "shell")
          ? "Verification could not run because shell was denied."
          : "Verification was not run.",
    remainingRisks: status === "passed" ? [] : ["Task did not complete with a verified successful result."],
    blockingReasons:
      status === "blocked"
        ? ["Approval mode denied a required tool action."]
        : [],
  };
}

function buildSynthesisSummary(
  userMessage: string,
  originalTask: string,
): string {
  if (hasApprovalDenied(userMessage)) {
    return "The task is blocked because the current approval mode denied a required tool action.";
  }

  if (isDemoFixTask(originalTask) && hasPassingVerificationSignal(userMessage)) {
    return "The demo bug was fixed and the focused checkout test passed.";
  }

  if (isDemoFixTask(originalTask)) {
    return "The demo repair flow did not reach a verified passing result.";
  }

  return "The mock sequential demo completed with structured stage outputs.";
}

function extractSequentialStageRole(userMessage: string): string | null {
  const label =
    userMessage.match(/Sequential multi-agent role:\s*([A-Za-z ()-]+)/)?.[1]?.trim() ??
    null;
  switch (label) {
    case "Coordinator (planning)":
      return "coordinator-planning";
    case "Explorer":
      return "explorer";
    case "Implementer":
      return "implementer";
    case "Verifier":
      return "verifier";
    case "Coordinator (synthesis)":
      return "coordinator-synthesis";
    default:
      return null;
  }
}

function extractOriginalTask(userMessage: string): string {
  return (
    userMessage.match(/Original user task:\s*(.+)/)?.[1]?.trim() ??
    userMessage.match(/Task:\s*(.+)/)?.[1]?.trim() ??
    "Mock task"
  );
}

function extractVerificationCommand(userMessage: string): string | null {
  const candidateCommand =
    userMessage.match(/- ([^\n]+?) \| [a-z-]+ \|/)?.[1]?.trim() ??
    userMessage.match(/Commands:\s*([^\n]+)/)?.[1]?.trim() ??
    null;

  return candidateCommand && candidateCommand !== "(none)"
    ? candidateCommand
    : null;
}

function hasToolSuccess(userMessage: string, toolName: string): boolean {
  const toolSection = extractToolSection(userMessage, toolName);
  if (!toolSection) {
    return false;
  }

  return !/ERROR:/i.test(toolSection);
}

function hasApprovalDenied(userMessage: string, toolName?: string): boolean {
  const content = toolName ? extractToolSection(userMessage, toolName) : userMessage;
  if (!content) {
    return false;
  }

  return /approval denied|denied by the current approval mode|not allowed/i.test(content);
}

function extractToolSection(
  userMessage: string,
  toolName: string,
): string | null {
  const pattern = new RegExp(`\\[tool\\][\\s\\S]*?Tool ${toolName}[\\s\\S]*?(?=\\n\\n\\[[a-z]+\\]|$)`, "i");
  return userMessage.match(pattern)?.[0] ?? null;
}

function extractLikelyPaths(task: string): readonly string[] {
  const matches =
    task.match(
      /\b(?:[\w.-]+\/)+[\w.-]+\b|\b[\w.-]+\.(?:md|txt|json|js|jsx|ts|tsx|py|go|rs|java)\b/gi,
    ) ?? [];
  return [...new Set(matches.map((entry) => entry.replace(/\\/g, "/")))];
}

function isDemoFixTask(task: string): boolean {
  return /failing demo calculation|src\/pricing\.js|checkout\.test\.js/i.test(task);
}

function taskLikelyRequiresEdit(task: string): boolean {
  return /\b(fix|patch|change|edit|update|modify|rewrite|implement|refactor)\b/i
    .test(task);
}

function hasPassingVerificationSignal(userMessage: string): boolean {
  return /\b1\s+pass\b|\b1\s+tests?,\s*1\s+pass\b|#\s*pass\s+1|#\s*fail\s+0\b/i
    .test(userMessage);
}

function taskAppearsAlreadyFixed(userMessage: string): boolean {
  return resolveDemoPricingState(userMessage) === "fixed";
}

function resolveDemoPricingState(
  userMessage: string,
): "buggy" | "fixed" | "unknown" {
  const pricingSnapshot = extractReferencedFileContent(
    userMessage,
    "src/pricing.js",
  );
  const pricingContent = pricingSnapshot ?? userMessage;

  if (/unitPrice\s*\*\s*item\.quantity/.test(pricingContent)) {
    return "fixed";
  }

  if (/return items\.reduce\(\(total, item\) => total \+ item\.unitPrice, 0\);/.test(pricingContent)) {
    return "buggy";
  }

  return "unknown";
}

function extractReferencedFileContent(
  userMessage: string,
  path: string,
): string | null {
  const escapedPath = escapeRegExp(path);
  const match = userMessage.match(
    new RegExp(
      `Referenced file: ${escapedPath}\\s*\\n\`\`\`text\\n([\\s\\S]*?)\\n\`\`\``,
      "i",
    ),
  );
  return match?.[1] ?? null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
