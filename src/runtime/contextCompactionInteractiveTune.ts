import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import {
  resolveContextCompactionConfig,
  type ContextCompactionConfig,
  type ContextCompactionMode,
  type ResolvedContextCompactionConfig,
} from "../context/contextCompactionConfig.js";

type InteractivePromptReader = {
  question(prompt: string): Promise<string>;
  close(): void;
};

type TuneCommandResult =
  | {
      kind: "continue";
      config: ResolvedContextCompactionConfig;
      message: string;
    }
  | {
      kind: "show";
      config: ResolvedContextCompactionConfig;
      message?: string;
    }
  | {
      kind: "done";
      config: ResolvedContextCompactionConfig;
    }
  | {
      kind: "error";
      message: string;
    };

export async function tuneContextCompactionInteractively(params: {
  initialConfig: ContextCompactionConfig;
  renderPreview: (config: ContextCompactionConfig) => Promise<string>;
}): Promise<ContextCompactionConfig> {
  const initialResolved = resolveContextCompactionConfig(params.initialConfig);
  let current = initialResolved;
  const promptReader = await createInteractivePromptReader();

  try {
    output.write(
      [
        "",
        "Interactive compaction tuning",
        "Commands: show | done | reset | help | preset <balanced|focused|tight|roomy>",
        "Setters: mode <default|focused> | retrieval <n> | matches <n> | dirs <n> | ext <n> | deps <n> | user <n> | session <n> | repo <n> | chars <n>",
        "",
      ].join("\n"),
    );
    output.write(`${await params.renderPreview(resolvedConfigToWritableConfig(current))}\n\n`);

    for (;;) {
      const answer = (await promptReader.question("compaction> ")).trim();
      if (!answer) {
        continue;
      }

      const result = applyTuneCommand(current, answer, initialResolved);
      if (result.kind === "error") {
        output.write(`${result.message}\n`);
        continue;
      }

      if (result.kind === "done") {
        return resolvedConfigToWritableConfig(result.config);
      }

      current = result.config;
      if (result.message) {
        output.write(`${result.message}\n`);
      }
      output.write(`${await params.renderPreview(resolvedConfigToWritableConfig(current))}\n\n`);
    }
  } finally {
    promptReader.close();
  }
}

function applyTuneCommand(
  current: ResolvedContextCompactionConfig,
  answer: string,
  initial: ResolvedContextCompactionConfig,
): TuneCommandResult {
  const [rawCommand, rawValue] = answer.split(/\s+/, 2);
  const command = rawCommand?.trim().toLowerCase() ?? "";
  const value = rawValue?.trim() ?? "";

  switch (command) {
    case "done":
    case "accept":
      return {
        kind: "done",
        config: current,
      };
    case "show":
      return {
        kind: "show",
        config: current,
        message: "Previewing the current compaction config.",
      };
    case "help":
      return {
        kind: "show",
        config: current,
        message: [
          "Commands:",
          "- show: rerender the current preview",
          "- done: accept the current config",
          "- reset: restore the initial config",
          "- preset balanced|focused|tight|roomy",
          "- mode default|focused",
          "- retrieval <n> | matches <n> | dirs <n> | ext <n> | deps <n> | user <n> | session <n> | repo <n> | chars <n>",
        ].join("\n"),
      };
    case "reset":
      return {
        kind: "continue",
        config: initial,
        message: `Reset to the initial config: ${formatResolvedConfigSummary(initial)}`,
      };
    case "preset":
      if (!value) {
        return {
          kind: "error",
          message: "Preset requires one of: balanced, focused, tight, roomy.",
        };
      }
      return applyPreset(current, value);
    case "mode":
      if (value !== "default" && value !== "focused") {
        return {
          kind: "error",
          message: "Mode requires default or focused.",
        };
      }
      return finalizeConfigUpdate(
        {
          ...current,
          mode: value,
        },
        `Updated mode: ${value}`,
      );
    case "retrieval":
      return applyNumericUpdate(current, value, "retrieval", (next, parsed) => ({
        ...next,
        retrievalLimit: parsed,
      }));
    case "matches":
      return applyNumericUpdate(current, value, "matches", (next, parsed) => ({
        ...next,
        promptBudget: {
          ...next.promptBudget,
          retrievalMatchLimit: parsed,
        },
      }));
    case "dirs":
      return applyNumericUpdate(current, value, "dirs", (next, parsed) => ({
        ...next,
        promptBudget: {
          ...next.promptBudget,
          directoryLimit: parsed,
        },
      }));
    case "ext":
      return applyNumericUpdate(current, value, "ext", (next, parsed) => ({
        ...next,
        promptBudget: {
          ...next.promptBudget,
          extensionLimit: parsed,
        },
      }));
    case "deps":
      return applyNumericUpdate(current, value, "deps", (next, parsed) => ({
        ...next,
        promptBudget: {
          ...next.promptBudget,
          dependencyLimit: parsed,
        },
      }));
    case "user":
      return applyNumericUpdate(current, value, "user", (next, parsed) => ({
        ...next,
        promptBudget: {
          ...next.promptBudget,
          userPreferencesLineLimit: parsed,
        },
      }));
    case "session":
      return applyNumericUpdate(current, value, "session", (next, parsed) => ({
        ...next,
        promptBudget: {
          ...next.promptBudget,
          sessionMemoryLineLimit: parsed,
        },
      }));
    case "repo":
      return applyNumericUpdate(current, value, "repo", (next, parsed) => ({
        ...next,
        promptBudget: {
          ...next.promptBudget,
          repositoryKnowledgeLineLimit: parsed,
        },
      }));
    case "chars":
      return applyNumericUpdate(current, value, "chars", (next, parsed) => ({
        ...next,
        promptBudget: {
          ...next.promptBudget,
          memorySectionCharLimit: parsed,
        },
      }));
    default:
      return {
        kind: "error",
        message: `Unknown command "${answer}". Use help to list supported commands.`,
      };
  }
}

function applyPreset(
  current: ResolvedContextCompactionConfig,
  preset: string,
): TuneCommandResult {
  switch (preset.toLowerCase()) {
    case "balanced":
      return finalizeConfigUpdate(
        {
          ...current,
          mode: "default",
          retrievalLimit: 6,
          promptBudget: {
            ...current.promptBudget,
            retrievalMatchLimit: 6,
            directoryLimit: 6,
            extensionLimit: 6,
            dependencyLimit: 5,
            userPreferencesLineLimit: 5,
            sessionMemoryLineLimit: 5,
            repositoryKnowledgeLineLimit: 5,
            memorySectionCharLimit: 1000,
          },
        },
        `Applied preset balanced: ${formatResolvedConfigSummary({
          ...current,
          mode: "default",
          retrievalLimit: 6,
          promptBudget: {
            ...current.promptBudget,
            retrievalMatchLimit: 6,
            directoryLimit: 6,
            extensionLimit: 6,
            dependencyLimit: 5,
            userPreferencesLineLimit: 5,
            sessionMemoryLineLimit: 5,
            repositoryKnowledgeLineLimit: 5,
            memorySectionCharLimit: 1000,
          },
        })}`,
      );
    case "focused":
      return finalizeConfigUpdate(
        {
          ...current,
          mode: "focused",
          retrievalLimit: 4,
          promptBudget: {
            ...current.promptBudget,
            retrievalMatchLimit: 3,
            directoryLimit: 4,
            extensionLimit: 6,
            dependencyLimit: 4,
            userPreferencesLineLimit: 4,
            sessionMemoryLineLimit: 5,
            repositoryKnowledgeLineLimit: 4,
            memorySectionCharLimit: 850,
          },
        },
        `Applied preset focused: ${formatResolvedConfigSummary({
          ...current,
          mode: "focused",
          retrievalLimit: 4,
          promptBudget: {
            ...current.promptBudget,
            retrievalMatchLimit: 3,
            directoryLimit: 4,
            extensionLimit: 6,
            dependencyLimit: 4,
            userPreferencesLineLimit: 4,
            sessionMemoryLineLimit: 5,
            repositoryKnowledgeLineLimit: 4,
            memorySectionCharLimit: 850,
          },
        })}`,
      );
    case "tight":
      return finalizeConfigUpdate(
        {
          ...current,
          mode: "focused",
          retrievalLimit: 3,
          promptBudget: {
            ...current.promptBudget,
            retrievalMatchLimit: 2,
            directoryLimit: 2,
            extensionLimit: 4,
            dependencyLimit: 3,
            userPreferencesLineLimit: 3,
            sessionMemoryLineLimit: 4,
            repositoryKnowledgeLineLimit: 3,
            memorySectionCharLimit: 650,
          },
        },
        `Applied preset tight: ${formatResolvedConfigSummary({
          ...current,
          mode: "focused",
          retrievalLimit: 3,
          promptBudget: {
            ...current.promptBudget,
            retrievalMatchLimit: 2,
            directoryLimit: 2,
            extensionLimit: 4,
            dependencyLimit: 3,
            userPreferencesLineLimit: 3,
            sessionMemoryLineLimit: 4,
            repositoryKnowledgeLineLimit: 3,
            memorySectionCharLimit: 650,
          },
        })}`,
      );
    case "roomy":
      return finalizeConfigUpdate(
        {
          ...current,
          mode: "default",
          retrievalLimit: 8,
          promptBudget: {
            ...current.promptBudget,
            retrievalMatchLimit: 8,
            directoryLimit: 8,
            extensionLimit: 8,
            dependencyLimit: 6,
            userPreferencesLineLimit: 6,
            sessionMemoryLineLimit: 6,
            repositoryKnowledgeLineLimit: 6,
            memorySectionCharLimit: 1400,
          },
        },
        `Applied preset roomy: ${formatResolvedConfigSummary({
          ...current,
          mode: "default",
          retrievalLimit: 8,
          promptBudget: {
            ...current.promptBudget,
            retrievalMatchLimit: 8,
            directoryLimit: 8,
            extensionLimit: 8,
            dependencyLimit: 6,
            userPreferencesLineLimit: 6,
            sessionMemoryLineLimit: 6,
            repositoryKnowledgeLineLimit: 6,
            memorySectionCharLimit: 1400,
          },
        })}`,
      );
    default:
      return {
        kind: "error",
        message: `Unknown preset "${preset}". Use balanced, focused, tight, or roomy.`,
      };
  }
}

function applyNumericUpdate(
  current: ResolvedContextCompactionConfig,
  rawValue: string,
  label: string,
  apply: (
    current: ResolvedContextCompactionConfig,
    parsed: number,
  ) => ResolvedContextCompactionConfig,
): TuneCommandResult {
  const parsed = parsePositiveInteger(rawValue);
  if (parsed === null) {
    return {
      kind: "error",
      message: `${label} requires a positive integer value.`,
    };
  }

  const next = apply(current, parsed);
  return finalizeConfigUpdate(
    next,
    `Updated ${label}: ${formatResolvedConfigSummary(next)}`,
  );
}

function finalizeConfigUpdate(
  config: ResolvedContextCompactionConfig,
  message: string,
): TuneCommandResult {
  return {
    kind: "continue",
    config,
    message,
  };
}

function formatResolvedConfigSummary(
  config: ResolvedContextCompactionConfig,
): string {
  return [
    `mode=${config.mode}`,
    `retrieval=${config.retrievalLimit}`,
    `matches=${config.promptBudget.retrievalMatchLimit}`,
    `dirs=${config.promptBudget.directoryLimit}`,
    `ext=${config.promptBudget.extensionLimit}`,
    `deps=${config.promptBudget.dependencyLimit}`,
    `user=${config.promptBudget.userPreferencesLineLimit}`,
    `session=${config.promptBudget.sessionMemoryLineLimit}`,
    `repo=${config.promptBudget.repositoryKnowledgeLineLimit}`,
    `chars=${config.promptBudget.memorySectionCharLimit}`,
  ].join(" | ");
}

function resolvedConfigToWritableConfig(
  config: ResolvedContextCompactionConfig,
): ContextCompactionConfig {
  return {
    mode: config.mode,
    retrievalLimit: config.retrievalLimit,
    promptBudget: {
      ...config.promptBudget,
    },
  };
}

function parsePositiveInteger(value: string): number | null {
  if (!/^\d+$/.test(value)) {
    return null;
  }

  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

async function createInteractivePromptReader(): Promise<InteractivePromptReader> {
  if (input.isTTY) {
    const rl = createInterface({ input, output });
    return {
      question(prompt: string): Promise<string> {
        return rl.question(prompt);
      },
      close(): void {
        rl.close();
      },
    };
  }

  const answers = await loadBufferedPromptAnswers();
  let answerIndex = 0;
  return {
    async question(prompt: string): Promise<string> {
      output.write(prompt);
      const answer = answers[answerIndex] ?? "";
      answerIndex += 1;
      output.write("\n");
      return answer;
    },
    close(): void {
    },
  };
}

async function loadBufferedPromptAnswers(): Promise<readonly string[]> {
  const chunks: string[] = [];
  for await (const chunk of input) {
    chunks.push(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
  }

  return chunks.join("").split(/\r?\n/);
}
