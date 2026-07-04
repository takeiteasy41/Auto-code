import { cp, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  loadAutoCodeEnvironment,
  type AutoCodeModelProfile,
} from "../adapters/model/environment.js";
import { createDefaultTaskExecutor } from "./defaultTaskExecutor.js";
import { createTaskCommandRequest } from "./taskCommandRequest.js";
import { isTaskRunFailureError } from "./taskRunFailure.js";
import type { TaskRunResult } from "./taskRunTypes.js";

const repoRoot = resolve(process.cwd());
const demoWorkspaceTemplateRelativePath = "examples/demo-workspace";
const demoWorkspaceTemplateAbsolutePath = resolve(
  repoRoot,
  demoWorkspaceTemplateRelativePath,
);
const demoWorkspaceRelativePath = ".tmp-demo-real-provider-workspace";
const demoWorkspaceAbsolutePath = resolve(repoRoot, demoWorkspaceRelativePath);
const demoReadOnlyTask =
  "Read README.md and src/pricing.js. Summarize the current demo pricing logic and the default verification command. Do not modify files and do not run shell commands.";

export type RealProviderSmokeAttempt = {
  alias: string | null;
  label: string;
  providerLabel: string;
};

export type RealProviderSmokeFailure = {
  attempt: RealProviderSmokeAttempt;
  detail: string;
  sessionPath?: string;
};

export type RealProviderSmokeAttemptOutcome =
  | {
      kind: "success";
      lines: readonly string[];
    }
  | {
      kind: "failure";
      failure: RealProviderSmokeFailure;
    };

export type RealProviderSmokeFinalOutcome =
  | {
      kind: "skipped";
      lines: readonly string[];
    }
  | {
      kind: "failed";
      lines: readonly string[];
    };

async function main(): Promise<void> {
  const resolvedEnvironment = loadAutoCodeEnvironment(repoRoot);

  const attempts = resolveRealProviderSmokeAttempts(resolvedEnvironment);
  if (attempts.length === 0) {
    console.log(
      [
        "Demo real-provider smoke skipped.",
        `Workspace: ${demoWorkspaceTemplateRelativePath}`,
        "Reason: No configured real-provider model profile with both model and api key entry was found.",
      ].join("\n"),
    );
    return;
  }

  const failures: RealProviderSmokeFailure[] = [];

  for (const [index, attempt] of attempts.entries()) {
    await prepareWorkspace();
    try {
      const result = await runRealProviderAttempt(attempt);
      const outcome = classifyRealProviderSmokeAttemptResult({
        attempt,
        attemptIndex: index,
        totalAttempts: attempts.length,
        result,
        priorFailures: failures,
      });
      if (outcome.kind === "failure") {
        failures.push(outcome.failure);
        if (index < attempts.length - 1) {
          await rm(demoWorkspaceAbsolutePath, { recursive: true, force: true });
          continue;
        }

        break;
      }

      console.log(outcome.lines.join("\n"));
      await rm(demoWorkspaceAbsolutePath, { recursive: true, force: true });
      return;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (isConfigurationSkip(detail)) {
        failures.push({ attempt, detail });
        await rm(demoWorkspaceAbsolutePath, { recursive: true, force: true });
        continue;
      }

      if (isTaskRunFailureError(error)) {
        failures.push({
          attempt,
          detail,
          sessionPath: error.sessionPath,
        });
      } else {
        failures.push({ attempt, detail });
      }

      if (index < attempts.length - 1) {
        await rm(demoWorkspaceAbsolutePath, { recursive: true, force: true });
      }
    }
  }

  const finalFailure = failures.at(-1) ?? null;
  const finalOutcome = classifyRealProviderSmokeFinalOutcome({
    failures,
    retainedWorkspace: demoWorkspaceAbsolutePath,
    workspaceLabel: demoWorkspaceTemplateRelativePath,
  });
  if (finalOutcome.kind === "skipped") {
    console.log(finalOutcome.lines.join("\n"));
    return;
  }

  console.error(finalOutcome.lines.join("\n"));
  process.exitCode = 1;
}

async function runRealProviderAttempt(
  attempt: RealProviderSmokeAttempt,
) {
  const executor = createDefaultTaskExecutor({
    workspaceRoot: demoWorkspaceAbsolutePath,
    provider: "openai-compatible",
    modelName: resolveRealProviderSmokeRequestedModelName(attempt),
  });
  return executor.executeTask(
    createTaskCommandRequest({
      task: demoReadOnlyTask,
      workspaceRoot: demoWorkspaceAbsolutePath,
      approvalMode: "never",
      verifyMode: "off",
      agentMode: "single",
      maxSteps: 6,
    }),
  );
}

export function classifyRealProviderSmokeAttemptResult(params: {
  attempt: RealProviderSmokeAttempt;
  attemptIndex: number;
  totalAttempts: number;
  result: Pick<TaskRunResult, "status" | "finalSummary" | "sessionPath">;
  priorFailures: readonly RealProviderSmokeFailure[];
}): RealProviderSmokeAttemptOutcome {
  if (params.result.status !== "completed") {
    return {
      kind: "failure",
      failure: {
        attempt: params.attempt,
        detail: buildNonCompletedAttemptDetail(params.result),
        sessionPath: params.result.sessionPath,
      },
    };
  }

  return {
    kind: "success",
    lines: [
      "Demo real-provider smoke passed.",
      `Workspace: ${demoWorkspaceTemplateRelativePath}`,
      `Attempt: ${params.attemptIndex + 1}/${params.totalAttempts}`,
      `Model alias: ${params.attempt.label}`,
      `Provider: ${params.attempt.providerLabel}`,
      params.priorFailures.length > 0
        ? `Recovered after prior failures: ${params.priorFailures.map((entry) =>
            `${entry.attempt.label} -> ${truncateFailureDetail(entry.detail)}`
          ).join(" || ")}`
        : "Recovered after prior failures: (none)",
      `Status: ${params.result.status}`,
      `Session: ${params.result.sessionPath}`,
    ],
  };
}

function resolveRealProviderSmokeAttempts(
  resolvedEnvironment: ReturnType<typeof loadAutoCodeEnvironment>,
): readonly RealProviderSmokeAttempt[] {
  const profiles = resolvedEnvironment.modelProfiles;
  const selectedModelName =
    process.env.AUTO_CODE_MODEL_NAME ??
    process.env.MODEL_NAME ??
    resolvedEnvironment.settings.modelName ??
    null;
  const explicitOrder = (process.env.AUTO_CODE_REAL_PROVIDER_SMOKE_MODEL_NAMES ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  const availableProfiles = profiles.filter(isConfiguredProfileForSmoke);
  const attempts = buildRealProviderSmokeAttempts({
    availableProfiles,
    selectedModelName,
    explicitOrder,
    includeDirectConfig: hasDirectProviderConfiguration(),
    directProviderLabel: process.env.AUTO_CODE_PROVIDER ?? "(auto-resolved)",
  });

  if (attempts.length > 0) {
    return attempts;
  }

  return [];
}

export function buildRealProviderSmokeAttempts(params: {
  availableProfiles: readonly AutoCodeModelProfile[];
  selectedModelName: string | null;
  explicitOrder: readonly string[];
  includeDirectConfig: boolean;
  directProviderLabel?: string | null;
}): readonly RealProviderSmokeAttempt[] {
  const profileMap = new Map(
    params.availableProfiles.map((profile) => [profile.alias, profile] as const),
  );
  const orderedAliases = [
    ...(params.selectedModelName ? [params.selectedModelName] : []),
    ...params.explicitOrder,
    "gpt-5.4",
    ...params.availableProfiles
      .slice()
      .sort(compareProfilesForSmoke)
      .map((profile) => profile.alias),
  ];
  const attempts: RealProviderSmokeAttempt[] = [];
  const seenAliases = new Set<string | null>();

  for (const alias of orderedAliases) {
    if (seenAliases.has(alias)) {
      continue;
    }

    const profile = profileMap.get(alias);
    if (!profile) {
      continue;
    }

    attempts.push({
      alias,
      label: alias,
      providerLabel: profile.provider ?? "openai-compatible",
    });
    seenAliases.add(alias);
  }

  if (params.includeDirectConfig && !seenAliases.has(null)) {
    attempts.push({
      alias: null,
      label: "(direct env config)",
      providerLabel: params.directProviderLabel ?? "(auto-resolved)",
    });
  }

  return attempts;
}

function isConfiguredProfileForSmoke(profile: AutoCodeModelProfile): boolean {
  if (!profile.alias || !profile.model || !profile.apiKeyEnv) {
    return false;
  }

  const apiKey = process.env[profile.apiKeyEnv];
  return typeof apiKey === "string" && apiKey.trim().length > 0;
}

function compareProfilesForSmoke(
  left: AutoCodeModelProfile,
  right: AutoCodeModelProfile,
): number {
  return scoreProfileForSmoke(right) - scoreProfileForSmoke(left);
}

function scoreProfileForSmoke(profile: AutoCodeModelProfile): number {
  let score = 0;

  if (profile.alias === "gpt-5.4") {
    score += 1000;
  }

  switch (profile.provider) {
    case "openai":
      score += 300;
      break;
    case "ark":
      score += 200;
      break;
    case "zhipu":
      score += 100;
      break;
    default:
      score += 50;
      break;
  }

  if (/gpt/i.test(profile.alias)) {
    score += 50;
  }

  return score;
}

function hasDirectProviderConfiguration(): boolean {
  const candidates = [
    {
      apiKey: process.env.AUTO_CODE_API_KEY,
      model: process.env.AUTO_CODE_MODEL,
    },
    {
      apiKey: process.env.OPENAI_API_KEY,
      model: process.env.OPENAI_MODEL,
    },
    {
      apiKey: process.env.ARK_API_KEY,
      model: process.env.ARK_MODEL,
    },
    {
      apiKey: process.env.ZHIPU_API_KEY,
      model: process.env.ZHIPU_MODEL,
    },
  ];

  return candidates.some((candidate) =>
    typeof candidate.apiKey === "string" &&
    candidate.apiKey.trim().length > 0 &&
    typeof candidate.model === "string" &&
    candidate.model.trim().length > 0
  );
}

async function prepareWorkspace(): Promise<void> {
  await rm(demoWorkspaceAbsolutePath, { recursive: true, force: true });
  await cp(
    demoWorkspaceTemplateAbsolutePath,
    demoWorkspaceAbsolutePath,
    {
      recursive: true,
      filter(source) {
        return !source.includes(`${demoWorkspaceTemplateAbsolutePath}\\.auto-code`);
      },
    },
  );
}

function isConfigurationSkip(message: string): boolean {
  return /missing api key configuration|missing model configuration|unable to resolve selected model profile|unable to resolve a consistent openai-compatible/i
    .test(message);
}

export function buildNonCompletedAttemptDetail(
  result: Pick<TaskRunResult, "status" | "finalSummary">,
): string {
  const summary = result.finalSummary.trim();
  return [
    `Provider run returned status=${result.status}.`,
    `Final summary: ${summary.length > 0 ? summary : "(empty)"}`,
  ].join(" ");
}

export function resolveRealProviderSmokeRequestedModelName(
  attempt: RealProviderSmokeAttempt,
): string | undefined {
  return attempt.alias ?? "";
}

export function classifyRealProviderSmokeFinalOutcome(params: {
  failures: readonly RealProviderSmokeFailure[];
  retainedWorkspace: string;
  workspaceLabel?: string;
}): RealProviderSmokeFinalOutcome {
  const workspaceLabel = params.workspaceLabel ?? demoWorkspaceTemplateRelativePath;
  const finalFailure = params.failures.at(-1) ?? null;
  const attemptSummary = params.failures.map((entry) =>
    `${entry.attempt.label} [${entry.attempt.providerLabel}]`
  ).join(" -> ") || "(none)";
  const failureSummary = params.failures.map((entry) =>
    `${entry.attempt.label}: ${truncateFailureDetail(entry.detail)}`
  ).join(" || ") || "(none)";
  const failureDiagnosis = classifyRealProviderSmokeFailureDiagnosis(
    params.failures,
  );

  if (
    params.failures.length > 0 &&
    params.failures.every((entry) => isConfigurationSkip(entry.detail))
  ) {
    return {
      kind: "skipped",
      lines: [
        "Demo real-provider smoke skipped.",
        `Workspace: ${workspaceLabel}`,
        `Attempts: ${attemptSummary}`,
        `Configuration summary: ${failureSummary}`,
        "Reason: All candidate real-provider attempts were skipped because no runnable provider configuration could be resolved.",
      ],
    };
  }

  return {
    kind: "failed",
    lines: [
      "Demo real-provider smoke failed.",
      `Workspace: ${workspaceLabel}`,
      `Attempts: ${attemptSummary}`,
      `Failure summary: ${failureSummary}`,
      failureDiagnosis ? `Diagnosis: ${failureDiagnosis}` : null,
      finalFailure?.sessionPath
        ? `Session: ${finalFailure.sessionPath}`
        : "Session: (not available)",
      `Retained temp workspace: ${params.retainedWorkspace}`,
      `Reason: ${finalFailure?.detail ?? "Unknown real-provider smoke failure."}`,
    ].filter((line): line is string => !!line),
  };
}

export function classifyRealProviderSmokeFailureDiagnosis(
  failures: readonly RealProviderSmokeFailure[],
): string | null {
  if (failures.length === 0) {
    return null;
  }

  if (failures.every((failure) => isNetworkAttemptFailure(failure.detail))) {
    const uniqueProviders = new Set(
      failures.map((failure) => failure.attempt.providerLabel),
    );
    return uniqueProviders.size > 1
      ? "Likely global network or egress failure across all configured providers."
      : "Likely network or egress failure for the configured provider.";
  }

  return null;
}

function isNetworkAttemptFailure(detail: string): boolean {
  return /\bmodel network request failed\b/i.test(detail) ||
    /\bfetch failed\b/i.test(detail) ||
    /\bECONN(?:RESET|REFUSED)?\b/i.test(detail) ||
    /\bENOTFOUND\b/i.test(detail) ||
    /\bETIMEDOUT\b/i.test(detail) ||
    (/\bnetwork\b/i.test(detail) && /\bfailed\b/i.test(detail));
}

function truncateFailureDetail(detail: string): string {
  const compact = detail.replace(/\s+/g, " ").trim();
  return compact.length > 180 ? `${compact.slice(0, 177)}...` : compact;
}

if (isDirectEntrypoint()) {
  void main().catch((error: unknown) => {
    const detail = error instanceof Error ? error.stack ?? error.message : String(error);
    console.error(detail);
    process.exitCode = 1;
  });
}

function isDirectEntrypoint(): boolean {
  return !!process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
}
