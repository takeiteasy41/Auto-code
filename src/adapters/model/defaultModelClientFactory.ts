import type { ModelClient } from "./base.js";
import {
  loadAutoCodeEnvironment,
  type AutoCodeModelProfile,
  type ResolvedAutoCodeEnvironment,
} from "./environment.js";
import { MockModelClient } from "./mock.js";
import { OpenAICompatibleClient } from "./openaiCompatible.js";

export type DefaultModelProvider = "openai-compatible" | "mock";

type ProviderCandidateName = "auto-code" | "openai" | "zhipu" | "ark";
const DEFAULT_OPENAI_COMPATIBLE_BASE_URL = "https://api.openai.com/v1";

type ResolvedValueSource =
  | "cli"
  | "process-env"
  | "env-file"
  | "profile-field"
  | "default"
  | "inferred-explicit-model"
  | "none";

type ValueResolution = {
  value?: string;
  source: ResolvedValueSource;
  label: string;
  sourcePath?: string;
};

type SelectedModelNameResolution = ValueResolution;

type SelectedProviderResolution = Omit<ValueResolution, "value"> & {
  value: ProviderCandidateName | null;
  ignoredResolution?: ValueResolution;
};

type ProviderCandidate = {
  name: ProviderCandidateName;
  apiKeyEnv: string;
  baseUrlEnv?: string;
  modelEnv?: string;
  apiKeyResolution: ValueResolution;
  baseUrlResolution: ValueResolution;
  modelResolution: ValueResolution;
  apiKey?: string;
  baseUrl?: string;
  model?: string;
};

type SelectedModelProfileResolution =
  | {
      kind: "none";
      selectedModelName: SelectedModelNameResolution;
    }
  | {
      kind: "missing";
      alias: string;
      selectedModelName: SelectedModelNameResolution;
    }
  | {
      kind: "selected";
      profile: AutoCodeModelProfile;
      selectedModelName: SelectedModelNameResolution;
    };

type OpenAICompatibleModelConfig = {
  apiKey: string;
  model: string;
  baseUrl: string;
  provider?: string;
};

type SelectedProfileConfigResolution = {
  config: OpenAICompatibleModelConfig;
  apiKeyResolution: ValueResolution;
  baseUrlResolution: ValueResolution;
  modelResolution: ValueResolution;
};

type ProviderConfigResolution = {
  config: OpenAICompatibleModelConfig;
  candidate: ProviderCandidate;
};

type OpenAICompatibleClientResolution =
  | {
      status: "success";
      strategy: "selected-profile" | "direct-env" | "profiled-env";
      resolvedEnvironment: ResolvedAutoCodeEnvironment;
      selectedModelProfile: SelectedModelProfileResolution;
      selectedProvider: SelectedProviderResolution;
      providerCandidates: readonly ProviderCandidate[];
      config: OpenAICompatibleModelConfig;
      profile?: AutoCodeModelProfile;
      apiKeyResolution: ValueResolution;
      baseUrlResolution: ValueResolution;
      modelResolution: ValueResolution;
    }
  | {
      status: "error";
      resolvedEnvironment: ResolvedAutoCodeEnvironment;
      selectedModelProfile: SelectedModelProfileResolution;
      selectedProvider: SelectedProviderResolution;
      providerCandidates: readonly ProviderCandidate[];
      error: Error;
    };

export function listDefaultModelProfileAliases(
  searchFrom = process.cwd(),
): readonly string[] {
  return loadAutoCodeEnvironment(searchFrom).modelProfiles.map((profile) => profile.alias);
}

export function resolveConfiguredModelName(options: {
  modelName?: string;
  searchFrom?: string;
} = {}): string | null {
  const resolvedEnvironment = loadAutoCodeEnvironment(
    options.searchFrom ?? process.cwd(),
  );
  return resolveSelectedModelName(
    options.modelName,
    resolvedEnvironment,
  ).value ?? null;
}

export function createDefaultModelClient(
  provider: DefaultModelProvider,
  options: {
    modelName?: string;
    searchFrom?: string;
  } = {},
): ModelClient {
  if (provider === "mock") {
    return new MockModelClient();
  }

  const resolution = resolveOpenAICompatibleClientConfig(
    options.modelName,
    options.searchFrom,
  );
  if (resolution.status === "error") {
    throw resolution.error;
  }

  return new OpenAICompatibleClient(resolution.config);
}

export function renderDefaultModelClientDebugReport(
  provider: DefaultModelProvider,
  options: {
    modelName?: string;
    searchFrom?: string;
  } = {},
): string {
  const searchFrom = options.searchFrom ?? process.cwd();
  const lines = [
    "Model resolution debug",
    `- Provider mode: ${provider}`,
    `- Search base: ${searchFrom}`,
  ];

  if (provider === "mock") {
    lines.push("- Mock provider selected; no model API configuration is required.");
    return lines.join("\n");
  }

  const resolution = resolveOpenAICompatibleClientConfig(
    options.modelName,
    searchFrom,
  );

  lines.push(
    `- Effective search root: ${resolution.resolvedEnvironment.searchFrom}`,
    "- Checked config files:",
    ...formatCheckedEnvironmentPaths(
      resolution.resolvedEnvironment.resolvedPaths,
      resolution.resolvedEnvironment.loadedPaths,
    ),
    `- Selected model alias: ${formatSelectedModelNameResolution(
      resolution.selectedModelProfile.selectedModelName,
    )}`,
    `- Provider filter: ${formatSelectedProviderResolution(
      resolution.selectedProvider,
    )}`,
    "- Provider candidates:",
    ...resolution.providerCandidates.flatMap((candidate) =>
      formatProviderCandidateDebugLines(candidate),
    ),
  );

  if (resolution.selectedModelProfile.kind === "selected") {
    const profile = resolution.selectedModelProfile.profile;
    const fieldSources =
      resolution.resolvedEnvironment.modelProfileFieldSources[profile.alias] ?? {};
    lines.push(
      "- Selected profile:",
      `  - alias=${profile.alias} (first defined in ${resolution.resolvedEnvironment.modelProfileSources[profile.alias] ?? "(unknown source)"})`,
      `  - ${formatProfileFieldResolution(profile.alias, "provider", profile.provider, fieldSources.provider)}`,
      `  - ${formatProfileFieldResolution(profile.alias, "model", profile.model, fieldSources.model)}`,
      `  - ${formatProfileFieldResolution(profile.alias, "api_key_env", profile.apiKeyEnv, fieldSources.apiKeyEnv)}`,
      `  - ${formatProfileFieldResolution(profile.alias, "base_url_env", profile.baseUrlEnv, fieldSources.baseUrlEnv)}`,
    );
  } else if (resolution.selectedModelProfile.kind === "missing") {
    lines.push(
      `- Selected profile alias "${resolution.selectedModelProfile.alias}" did not match any loaded models block entry.`,
    );
  }

  if (resolution.status === "error") {
    lines.push(`- Resolution error: ${resolution.error.message}`);
    return lines.join("\n");
  }

  lines.push(
    `- Resolution strategy: ${resolution.strategy}`,
    `- Final provider: ${resolution.config.provider ?? "openai-compatible"}`,
    `- Final model: ${resolution.config.model}`,
    `- Final api key: ${formatEnvironmentValueResolution(
      resolution.apiKeyResolution,
      { revealValue: false },
    )}`,
    `- Final base URL: ${formatEnvironmentValueResolution(
      resolution.baseUrlResolution,
      { revealValue: true },
    )}`,
  );

  if (resolution.modelResolution) {
    lines.push(
      `- Final model source: ${formatEnvironmentValueResolution(
        resolution.modelResolution,
        { revealValue: true },
      )}`,
    );
  }

  return lines.join("\n");
}

function resolveOpenAICompatibleClientConfig(
  selectedModelNameOverride?: string,
  searchFrom = process.cwd(),
): OpenAICompatibleClientResolution {
  const resolvedEnvironment = loadAutoCodeEnvironment(searchFrom);
  const selectedModelProfile = resolveSelectedModelProfile(
    selectedModelNameOverride,
    resolvedEnvironment,
  );
  const providerCandidates = getProviderCandidates(resolvedEnvironment);
  const selectedProvider = resolveSelectedProviderName(
    providerCandidates,
    resolvedEnvironment,
  );
  const resolvedProviderCandidates =
    selectedProvider.value === null
      ? providerCandidates
      : providerCandidates.filter((candidate) => candidate.name === selectedProvider.value);
  const directConfig = resolveDirectOpenAICompatibleConfig(
    resolvedProviderCandidates,
  );

  if (
    directConfig &&
    shouldPreferDirectConfigOverEnvFileModelProfile(
      selectedModelProfile,
      selectedProvider,
    )
  ) {
    return {
      status: "success",
      strategy: "direct-env",
      resolvedEnvironment,
      selectedModelProfile,
      selectedProvider,
      providerCandidates: resolvedProviderCandidates,
      config: directConfig.config,
      apiKeyResolution: directConfig.candidate.apiKeyResolution,
      baseUrlResolution: resolveFinalBaseUrlResolution(
        directConfig.candidate.baseUrlResolution,
      ),
      modelResolution: directConfig.candidate.modelResolution,
    };
  }

  if (selectedModelProfile.kind === "missing") {
    return {
      status: "error",
      resolvedEnvironment,
      selectedModelProfile,
      selectedProvider,
      providerCandidates: resolvedProviderCandidates,
      error: createMissingSelectedModelProfileError(selectedModelProfile.alias),
    };
  }

  if (selectedModelProfile.kind === "selected") {
    const selectedProfileConfig = resolveSelectedModelProfileConfig(
      selectedModelProfile.profile,
      resolvedEnvironment,
    );
    if (selectedProfileConfig) {
      return {
        status: "success",
        strategy: "selected-profile",
        resolvedEnvironment,
        selectedModelProfile,
        selectedProvider,
        providerCandidates: resolvedProviderCandidates,
        config: selectedProfileConfig.config,
        profile: selectedModelProfile.profile,
        apiKeyResolution: selectedProfileConfig.apiKeyResolution,
        baseUrlResolution: selectedProfileConfig.baseUrlResolution,
        modelResolution: selectedProfileConfig.modelResolution,
      };
    }

    return {
      status: "error",
      resolvedEnvironment,
      selectedModelProfile,
      selectedProvider,
      providerCandidates: resolvedProviderCandidates,
      error: createSelectedModelProfileConfigurationError(
        selectedModelProfile.profile,
        resolvedEnvironment,
      ),
    };
  }

  if (directConfig) {
    return {
      status: "success",
      strategy: "direct-env",
      resolvedEnvironment,
      selectedModelProfile,
      selectedProvider,
      providerCandidates: resolvedProviderCandidates,
      config: directConfig.config,
      apiKeyResolution: directConfig.candidate.apiKeyResolution,
      baseUrlResolution: resolveFinalBaseUrlResolution(
        directConfig.candidate.baseUrlResolution,
      ),
      modelResolution: directConfig.candidate.modelResolution,
    };
  }

  const profiledConfig = resolveProfiledOpenAICompatibleConfig(
    resolvedProviderCandidates,
    resolvedEnvironment,
  );
  if (profiledConfig) {
    return {
      status: "success",
      strategy: "profiled-env",
      resolvedEnvironment,
      selectedModelProfile,
      selectedProvider,
      providerCandidates: resolvedProviderCandidates,
      config: profiledConfig.config,
      profile: profiledConfig.profile,
      apiKeyResolution: profiledConfig.candidate.apiKeyResolution,
      baseUrlResolution: resolveFinalBaseUrlResolution(
        profiledConfig.candidate.baseUrlResolution,
      ),
      modelResolution: profiledConfig.modelResolution,
    };
  }

  return {
    status: "error",
    resolvedEnvironment,
    selectedModelProfile,
    selectedProvider,
    providerCandidates: resolvedProviderCandidates,
    error: createOpenAICompatibleConfigurationError(
      providerCandidates,
      selectedProvider,
      resolvedEnvironment,
    ),
  };
}

function shouldPreferDirectConfigOverEnvFileModelProfile(
  selectedModelProfile: SelectedModelProfileResolution,
  selectedProvider: SelectedProviderResolution,
): boolean {
  if (selectedProvider.value !== "auto-code") {
    return false;
  }

  if (selectedModelProfile.kind === "none") {
    return false;
  }

  return selectedModelProfile.selectedModelName.source === "env-file";
}

function resolveSelectedModelProfile(
  selectedModelNameOverride: string | undefined,
  resolvedEnvironment: ResolvedAutoCodeEnvironment,
): SelectedModelProfileResolution {
  const selectedModelName = resolveSelectedModelName(
    selectedModelNameOverride,
    resolvedEnvironment,
  );
  if (!selectedModelName.value) {
    return { kind: "none", selectedModelName };
  }

  const matchedProfile = resolvedEnvironment.modelProfiles.find((profile) =>
    profile.alias === selectedModelName.value
  );
  if (!matchedProfile) {
    return {
      kind: "missing",
      alias: selectedModelName.value,
      selectedModelName,
    };
  }

  return {
    kind: "selected",
    profile: matchedProfile,
    selectedModelName,
  };
}

function resolveSelectedModelName(
  selectedModelNameOverride: string | undefined,
  resolvedEnvironment: ResolvedAutoCodeEnvironment,
): SelectedModelNameResolution {
  if (selectedModelNameOverride) {
    return {
      value: selectedModelNameOverride,
      source: "cli",
      label: "--model-name",
    };
  }

  const autoCodeModelName = normalizeRuntimeValue(process.env.AUTO_CODE_MODEL_NAME);
  if (autoCodeModelName) {
    return {
      value: autoCodeModelName,
      source: "process-env",
      label: "AUTO_CODE_MODEL_NAME",
    };
  }

  const genericModelName = normalizeRuntimeValue(process.env.MODEL_NAME);
  if (genericModelName) {
    return {
      value: genericModelName,
      source: "process-env",
      label: "MODEL_NAME",
    };
  }

  if (resolvedEnvironment.settings.modelName) {
    return {
      value: resolvedEnvironment.settings.modelName,
      source: "env-file",
      label: "model_name",
      sourcePath: resolvedEnvironment.settingSources.modelName,
    };
  }

  return {
    source: "none",
    label: "(none)",
  };
}

function resolveSelectedModelProfileConfig(
  profile: AutoCodeModelProfile,
  resolvedEnvironment: ResolvedAutoCodeEnvironment,
): SelectedProfileConfigResolution | null {
  const apiKeyResolution = profile.apiKeyEnv
    ? resolveEnvironmentValue(profile.apiKeyEnv, resolvedEnvironment)
    : createNoneResolution("api key env");
  const baseUrlEnvResolution = profile.baseUrlEnv
    ? resolveEnvironmentValue(profile.baseUrlEnv, resolvedEnvironment)
    : createNoneResolution("base URL env");
  const baseUrlResolution = resolveFinalBaseUrlResolution(baseUrlEnvResolution);
  const modelFieldSource =
    resolvedEnvironment.modelProfileFieldSources[profile.alias]?.model;
  const modelResolution = createProfileFieldValueResolution(
    profile.alias,
    "model",
    profile.model,
    modelFieldSource,
  );

  if (!apiKeyResolution.value || !profile.model) {
    return null;
  }

  return {
    config: {
      apiKey: apiKeyResolution.value,
      model: profile.model,
      baseUrl: baseUrlResolution.value ?? DEFAULT_OPENAI_COMPATIBLE_BASE_URL,
      provider: profile.provider,
    },
    apiKeyResolution,
    baseUrlResolution,
    modelResolution,
  };
}

function resolveDirectOpenAICompatibleConfig(
  candidates: readonly ProviderCandidate[],
): ProviderConfigResolution | null {
  for (const candidate of candidates) {
    if (!candidate.apiKey || !candidate.model) {
      continue;
    }

    return {
      config: {
        apiKey: candidate.apiKey,
        model: candidate.model,
        baseUrl: candidate.baseUrl ?? DEFAULT_OPENAI_COMPATIBLE_BASE_URL,
        provider: candidate.name,
      },
      candidate,
    };
  }

  return null;
}

function resolveProfiledOpenAICompatibleConfig(
  candidates: readonly ProviderCandidate[],
  resolvedEnvironment: ResolvedAutoCodeEnvironment,
): (ProviderConfigResolution & {
  profile: AutoCodeModelProfile;
  modelResolution: ValueResolution;
}) | null {
  for (const candidate of candidates) {
    if (!candidate.apiKey) {
      continue;
    }

    const matchingProfile = resolvedEnvironment.modelProfiles.find((profile) =>
      profile.apiKeyEnv === candidate.apiKeyEnv &&
      (!profile.baseUrlEnv || profile.baseUrlEnv === candidate.baseUrlEnv) &&
      !!profile.model
    );
    if (!matchingProfile?.model) {
      continue;
    }
    const modelResolution = createProfileFieldValueResolution(
      matchingProfile.alias,
      "model",
      matchingProfile.model,
      resolvedEnvironment.modelProfileFieldSources[matchingProfile.alias]?.model,
    );

    return {
      config: {
        apiKey: candidate.apiKey,
        model: matchingProfile.model,
        baseUrl: candidate.baseUrl ?? DEFAULT_OPENAI_COMPATIBLE_BASE_URL,
        provider: matchingProfile.provider ?? candidate.name,
      },
      candidate,
      profile: matchingProfile,
      modelResolution,
    };
  }

  return null;
}

function getProviderCandidates(
  resolvedEnvironment: ResolvedAutoCodeEnvironment,
): readonly ProviderCandidate[] {
  return [
    createProviderCandidate(
      "auto-code",
      "AUTO_CODE_API_KEY",
      "AUTO_CODE_BASE_URL",
      "AUTO_CODE_MODEL",
      resolvedEnvironment,
    ),
    createProviderCandidate(
      "openai",
      "OPENAI_API_KEY",
      "OPENAI_BASE_URL",
      "OPENAI_MODEL",
      resolvedEnvironment,
    ),
    createProviderCandidate(
      "zhipu",
      "ZHIPU_API_KEY",
      "ZHIPU_BASE_URL",
      "ZHIPU_MODEL",
      resolvedEnvironment,
    ),
    createProviderCandidate(
      "ark",
      "ARK_API_KEY",
      "ARK_BASE_URL",
      "ARK_MODEL",
      resolvedEnvironment,
    ),
  ];
}

function createProviderCandidate(
  name: ProviderCandidateName,
  apiKeyEnv: string,
  baseUrlEnv: string,
  modelEnv: string,
  resolvedEnvironment: ResolvedAutoCodeEnvironment,
): ProviderCandidate {
  const apiKeyResolution = resolveEnvironmentValue(apiKeyEnv, resolvedEnvironment);
  const baseUrlResolution = resolveEnvironmentValue(baseUrlEnv, resolvedEnvironment);
  const modelResolution = resolveEnvironmentValue(modelEnv, resolvedEnvironment);

  return {
    name,
    apiKeyEnv,
    baseUrlEnv,
    modelEnv,
    apiKeyResolution,
    baseUrlResolution,
    modelResolution,
    apiKey: apiKeyResolution.value,
    baseUrl: baseUrlResolution.value,
    model: modelResolution.value,
  };
}

function resolveSelectedProviderName(
  candidates: readonly ProviderCandidate[],
  resolvedEnvironment: ResolvedAutoCodeEnvironment,
): SelectedProviderResolution {
  const configuredProvider = resolveEnvironmentValue(
    "AUTO_CODE_PROVIDER",
    resolvedEnvironment,
  );
  const configuredCandidateName = configuredProvider.value
    ? resolveProviderCandidateName(configuredProvider.value)
    : null;
  if (configuredCandidateName) {
    return {
      value: configuredCandidateName,
      source: configuredProvider.source,
      label: configuredProvider.label,
      sourcePath: configuredProvider.sourcePath,
    };
  }

  const ignoredConfiguredProvider =
    configuredProvider.value
      ? configuredProvider
      : undefined;
  const providersWithExplicitModel = candidates.filter((candidate) => !!candidate.model);
  if (providersWithExplicitModel.length === 1) {
    return {
      value: providersWithExplicitModel[0]!.name,
      source: "inferred-explicit-model",
      label: "single explicit provider model",
      ignoredResolution: ignoredConfiguredProvider,
    };
  }

  return {
    value: null,
    source: "none",
    label: "(none)",
    ignoredResolution: ignoredConfiguredProvider,
  };
}

function resolveProviderCandidateName(value: string): ProviderCandidateName | null {
  const normalized = normalizeRuntimeValue(value)?.toLowerCase();
  if (!normalized) {
    return null;
  }

  if (normalized === "openai-compatible") {
    return "auto-code";
  }

  return isProviderCandidateName(normalized) ? normalized : null;
}

function resolveEnvironmentValue(
  name: string,
  resolvedEnvironment: ResolvedAutoCodeEnvironment,
): ValueResolution {
  const processValue = normalizeRuntimeValue(process.env[name]);
  if (processValue) {
    return {
      label: name,
      value: processValue,
      source: "process-env",
    };
  }

  const fileValue = normalizeRuntimeValue(resolvedEnvironment.entries[name]);
  if (fileValue) {
    return {
      label: name,
      value: fileValue,
      source: "env-file",
      sourcePath: resolvedEnvironment.entrySources[name],
    };
  }

  return {
    label: name,
    source: "none",
  };
}

function isProviderCandidateName(value: string): value is ProviderCandidateName {
  return ["auto-code", "openai", "zhipu", "ark"].includes(value);
}

function createOpenAICompatibleConfigurationError(
  candidates: readonly ProviderCandidate[],
  selectedProvider: SelectedProviderResolution,
  resolvedEnvironment: ResolvedAutoCodeEnvironment,
): Error {
  const resolvedCandidates =
    selectedProvider.value === null
      ? candidates
      : candidates.filter((candidate) => candidate.name === selectedProvider.value);
  const apiKeyConfigured = resolvedCandidates.some((candidate) => !!candidate.apiKey);
  const modelConfigured = resolvedCandidates.some((candidate) => !!candidate.model);
  const profiledModelConfigured = resolvedEnvironment.modelProfiles.some((profile) => !!profile.model);

  if (!apiKeyConfigured) {
    return new Error(
      selectedProvider.value
        ? `Missing api key configuration for selected provider "${selectedProvider.value}". Set AUTO_CODE_* or provider-specific OPENAI_* / ZHIPU_* / ARK_* environment variables.`
        : "Missing api key configuration. Set AUTO_CODE_* or provider-specific OPENAI_* / ZHIPU_* / ARK_* environment variables.",
    );
  }

  if (!modelConfigured && !profiledModelConfigured) {
    return new Error(
      selectedProvider.value
        ? `Missing model configuration for selected provider "${selectedProvider.value}". Set AUTO_CODE_MODEL / OPENAI_MODEL / ZHIPU_MODEL / ARK_MODEL or provide a model entry in the env files models block.`
        : "Missing model configuration. Set AUTO_CODE_MODEL / OPENAI_MODEL / ZHIPU_MODEL / ARK_MODEL or provide a model entry in the env files models block.",
    );
  }

  return new Error(
    selectedProvider.value
      ? `Unable to resolve a consistent OpenAI-compatible configuration for selected provider "${selectedProvider.value}".`
      : "Unable to resolve a consistent OpenAI-compatible provider configuration from the current environment.",
  );
}

function createSelectedModelProfileConfigurationError(
  profile: AutoCodeModelProfile,
  resolvedEnvironment: ResolvedAutoCodeEnvironment,
): Error {
  if (
    profile.apiKeyEnv &&
    !resolveEnvironmentValue(profile.apiKeyEnv, resolvedEnvironment).value
  ) {
    return new Error(
      `Missing api key configuration for selected model profile "${profile.alias}" (provider "${profile.provider ?? "unknown"}"). Expected environment variable: ${profile.apiKeyEnv}.`,
    );
  }

  if (!profile.model) {
    return new Error(
      `Missing resolved model name for selected model profile "${profile.alias}".`,
    );
  }

  return new Error(
    `Unable to resolve selected model profile "${profile.alias}".`,
  );
}

function createMissingSelectedModelProfileError(alias: string): Error {
  return new Error(`Unknown model alias: ${alias}`);
}

function formatCheckedEnvironmentPaths(
  resolvedPaths: readonly string[],
  loadedPaths: readonly string[],
): readonly string[] {
  const loadedSet = new Set(loadedPaths);
  return resolvedPaths.map((path) => `  - [${loadedSet.has(path) ? "loaded" : "missing"}] ${path}`);
}

function formatSelectedModelNameResolution(
  resolution: SelectedModelNameResolution,
): string {
  if (!resolution.value) {
    return "(none)";
  }

  if (resolution.source === "env-file") {
    return `${resolution.value} (${resolution.label} in ${resolution.sourcePath ?? "(unknown source)"})`;
  }

  if (resolution.source === "process-env") {
    return `${resolution.value} (${resolution.label})`;
  }

  if (resolution.source === "cli") {
    return `${resolution.value} (${resolution.label})`;
  }

  return resolution.value;
}

function formatSelectedProviderResolution(
  resolution: SelectedProviderResolution,
): string {
  const ignoredSuffix = resolution.ignoredResolution
    ? `; ignored invalid ${formatInlineValueResolution(resolution.ignoredResolution)}`
    : "";
  if (!resolution.value) {
    return ignoredSuffix ? `(none${ignoredSuffix})` : "(none)";
  }

  if (resolution.source === "process-env") {
    return `${resolution.value} (${resolution.label} from process env)`;
  }

  if (resolution.source === "env-file") {
    return `${resolution.value} (${resolution.label} in ${resolution.sourcePath ?? "(unknown source)"})`;
  }

  if (resolution.source === "inferred-explicit-model") {
    return `${resolution.value} (single provider with explicit model env${ignoredSuffix})`;
  }

  return resolution.value;
}

function formatProviderCandidateDebugLines(
  candidate: ProviderCandidate,
): readonly string[] {
  const lines = [
    `  - ${candidate.name}`,
    `    - ${formatEnvironmentValueResolution(candidate.apiKeyResolution, { revealValue: false })}`,
  ];

  if (candidate.baseUrlResolution) {
    lines.push(
      `    - ${formatEnvironmentValueResolution(candidate.baseUrlResolution, { revealValue: true })}`,
    );
  }

  if (candidate.modelResolution) {
    lines.push(
      `    - ${formatEnvironmentValueResolution(candidate.modelResolution, { revealValue: true })}`,
    );
  }

  return lines;
}

function formatEnvironmentValueResolution(
  resolution: ValueResolution | null,
  options: { revealValue: boolean },
): string {
  if (!resolution) {
    return "(none)";
  }

  if (resolution.source === "none") {
    return `${resolution.label}=unset`;
  }

  const valueLabel =
    options.revealValue && typeof resolution.value === "string"
      ? resolution.value
      : "set";
  switch (resolution.source) {
    case "process-env":
      return `${resolution.label}=${valueLabel} (process env)`;
    case "env-file":
      return `${resolution.label}=${valueLabel} (env file ${resolution.sourcePath ?? "(unknown source)"})`;
    case "profile-field":
      return `${resolution.label}=${valueLabel} (profile field in ${resolution.sourcePath ?? "(unknown source)"})`;
    case "default":
      return `${resolution.label}=${valueLabel} (built-in default)`;
    case "cli":
      return `${resolution.label}=${valueLabel} (CLI)`;
    default:
      return `${resolution.label}=${valueLabel}`;
  }
}

function formatProfileFieldResolution(
  alias: string,
  fieldLabel: string,
  value: string | undefined,
  sourcePath: string | undefined,
): string {
  return `${fieldLabel}=${value ?? "(none)"} (${sourcePath ? `from ${sourcePath}` : `models.${alias}.${fieldLabel} source unknown`})`;
}

function createProfileFieldValueResolution(
  alias: string,
  fieldName: "model" | "provider" | "apiKeyEnv" | "baseUrlEnv",
  value: string | undefined,
  sourcePath: string | undefined,
): ValueResolution {
  if (!value) {
    return createNoneResolution(`models.${alias}.${fieldName}`);
  }

  return {
    value,
    source: "profile-field",
    label: `models.${alias}.${fieldName}`,
    sourcePath,
  };
}

function createDefaultResolution(label: string, value: string): ValueResolution {
  return {
    value,
    source: "default",
    label,
  };
}

function resolveFinalBaseUrlResolution(
  resolution: ValueResolution,
): ValueResolution {
  if (resolution.value) {
    return resolution;
  }

  return createDefaultResolution(
    "base URL",
    DEFAULT_OPENAI_COMPATIBLE_BASE_URL,
  );
}

function createNoneResolution(label: string): ValueResolution {
  return {
    source: "none",
    label,
  };
}

function normalizeRuntimeValue(value: string | undefined): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }

  return value.trim().length > 0 ? value : undefined;
}

function formatInlineValueResolution(resolution: ValueResolution): string {
  if (!resolution.value) {
    return `${resolution.label}=unset`;
  }

  if (resolution.source === "env-file") {
    return `${resolution.label}=${resolution.value} in ${resolution.sourcePath ?? "(unknown source)"}`;
  }

  if (resolution.source === "process-env") {
    return `${resolution.label}=${resolution.value} from process env`;
  }

  return `${resolution.label}=${resolution.value}`;
}
