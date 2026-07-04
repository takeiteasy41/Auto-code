import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export type AutoCodeModelProfile = {
  alias: string;
  provider?: string;
  apiKeyEnv?: string;
  baseUrlEnv?: string;
  model?: string;
};

export type AutoCodeModelProfileFieldSources = {
  provider?: string;
  apiKeyEnv?: string;
  baseUrlEnv?: string;
  model?: string;
};

export type AutoCodeEnvironmentSettings = {
  modelName?: string;
};

export type ResolvedAutoCodeEnvironment = {
  entries: Readonly<Record<string, string>>;
  entrySources: Readonly<Record<string, string>>;
  modelProfiles: readonly AutoCodeModelProfile[];
  modelProfileSources: Readonly<Record<string, string>>;
  modelProfileFieldSources: Readonly<
    Record<string, Readonly<AutoCodeModelProfileFieldSources>>
  >;
  settings: Readonly<AutoCodeEnvironmentSettings>;
  settingSources: Readonly<AutoCodeEnvironmentSettings>;
  searchFrom: string;
  resolvedPaths: readonly string[];
  loadedPaths: readonly string[];
};

export function loadAutoCodeEnvironment(
  searchFrom = process.cwd(),
): ResolvedAutoCodeEnvironment {
  const loadedEntries = new Map<string, string>();
  const loadedEntrySources = new Map<string, string>();
  const loadedModelProfiles = new Map<string, AutoCodeModelProfile>();
  const loadedModelProfileSources = new Map<string, string>();
  const loadedModelProfileFieldSources =
    new Map<string, AutoCodeModelProfileFieldSources>();
  const loadedSettings: AutoCodeEnvironmentSettings = {};
  const loadedSettingSources: AutoCodeEnvironmentSettings = {};
  const resolvedPaths = resolveEnvironmentPaths(searchFrom);
  const loadedPaths: string[] = [];

  for (const envPath of resolvedPaths) {
    if (!existsSync(envPath)) {
      continue;
    }

    loadedPaths.push(envPath);
    const parsed = parseEnvironmentFile(readFileSync(envPath, "utf8"));
    for (const [name, value] of parsed.entries) {
      if (value.length > 0 && !loadedEntries.has(name)) {
        loadedEntries.set(name, value);
        loadedEntrySources.set(name, envPath);
      }
    }

    for (const profile of parsed.modelProfiles) {
      let mergedProfile = loadedModelProfiles.get(profile.alias);
      if (!mergedProfile) {
        mergedProfile = { alias: profile.alias };
        loadedModelProfiles.set(profile.alias, mergedProfile);
      }
      if (!loadedModelProfileSources.has(profile.alias)) {
        loadedModelProfileSources.set(profile.alias, envPath);
      }
      let fieldSources = loadedModelProfileFieldSources.get(profile.alias);
      if (!fieldSources) {
        fieldSources = {};
        loadedModelProfileFieldSources.set(profile.alias, fieldSources);
      }

      mergeModelProfileField(
        mergedProfile,
        fieldSources,
        "provider",
        profile.provider,
        envPath,
      );
      mergeModelProfileField(
        mergedProfile,
        fieldSources,
        "apiKeyEnv",
        profile.apiKeyEnv,
        envPath,
      );
      mergeModelProfileField(
        mergedProfile,
        fieldSources,
        "baseUrlEnv",
        profile.baseUrlEnv,
        envPath,
      );
      mergeModelProfileField(
        mergedProfile,
        fieldSources,
        "model",
        profile.model,
        envPath,
      );
    }
    if (!loadedSettings.modelName && parsed.settings.modelName) {
      loadedSettings.modelName = parsed.settings.modelName;
      loadedSettingSources.modelName = envPath;
    }
  }

  return {
    entries: Object.freeze(Object.fromEntries(loadedEntries)),
    entrySources: Object.freeze(Object.fromEntries(loadedEntrySources)),
    modelProfiles: Object.freeze(
      [...loadedModelProfiles.values()].map((profile) => Object.freeze({ ...profile })),
    ),
    modelProfileSources: Object.freeze(
      Object.fromEntries(loadedModelProfileSources),
    ),
    modelProfileFieldSources: Object.freeze(
      Object.fromEntries(
        [...loadedModelProfileFieldSources.entries()].map(([alias, sources]) => [
          alias,
          Object.freeze({ ...sources }),
        ]),
      ),
    ),
    settings: Object.freeze({ ...loadedSettings }),
    settingSources: Object.freeze({ ...loadedSettingSources }),
    searchFrom: resolve(searchFrom),
    resolvedPaths,
    loadedPaths: Object.freeze([...loadedPaths]),
  };
}

function resolveEnvironmentPaths(searchFrom: string): string[] {
  const currentDirectory = resolve(searchFrom);
  const parentDirectory = resolve(currentDirectory, "..");

  if (parentDirectory === currentDirectory) {
    return [
      resolve(currentDirectory, ".auto-code", "local.env"),
      resolve(currentDirectory, ".env.local"),
      resolve(currentDirectory, ".env"),
    ];
  }

  return [
    resolve(currentDirectory, ".auto-code", "local.env"),
    resolve(currentDirectory, ".env.local"),
    resolve(currentDirectory, ".env"),
    resolve(parentDirectory, ".auto-code", "local.env"),
    resolve(parentDirectory, ".env.local"),
    resolve(parentDirectory, ".env"),
  ];
}

function parseEnvironmentFile(content: string): {
  entries: Array<[string, string]>;
  modelProfiles: AutoCodeModelProfile[];
  settings: AutoCodeEnvironmentSettings;
} {
  const entries: Array<[string, string]> = [];
  const modelProfiles: AutoCodeModelProfile[] = [];
  const settings: AutoCodeEnvironmentSettings = {};
  let insideModelsBlock = false;
  let currentModelProfile: AutoCodeModelProfile | null = null;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }

    if (line === "models:") {
      insideModelsBlock = true;
      currentModelProfile = null;
      continue;
    }

    const entryMatch = rawLine.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (entryMatch) {
      const name = entryMatch[1].trim();
      const value = unwrapQuotedEnvironmentValue(entryMatch[2].trim());

      if (name && isMeaningfulConfigValue(value)) {
        entries.push([name, value]);
      }
      continue;
    }

    const topLevelSettingMatch = rawLine.match(
      /^(model_name)\s*:\s*(.+)\s*$/,
    );
    if (topLevelSettingMatch) {
      if (topLevelSettingMatch[1] === "model_name") {
        const modelName = unwrapQuotedEnvironmentValue(
          topLevelSettingMatch[2].trim(),
        );
        if (isMeaningfulConfigValue(modelName)) {
          settings.modelName = modelName;
        }
      }
      continue;
    }

    if (!insideModelsBlock) {
      continue;
    }

    const modelAliasMatch = rawLine.match(/^\s{2}([^:#][^:]*)\s*:\s*$/);
    if (modelAliasMatch) {
      currentModelProfile = {
        alias: modelAliasMatch[1].trim(),
      };
      modelProfiles.push(currentModelProfile);
      continue;
    }

    const modelPropertyMatch = rawLine.match(
      /^\s{4}(provider|api_key_env|base_url_env|model)\s*:\s*(.+)\s*$/,
    );
    if (!modelPropertyMatch || currentModelProfile === null) {
      continue;
    }

    const propertyName = modelPropertyMatch[1];
    const propertyValue = unwrapQuotedEnvironmentValue(
      modelPropertyMatch[2].trim(),
    );
    if (!isMeaningfulConfigValue(propertyValue)) {
      continue;
    }

    switch (propertyName) {
      case "provider":
        currentModelProfile.provider = propertyValue;
        break;
      case "api_key_env":
        currentModelProfile.apiKeyEnv = propertyValue;
        break;
      case "base_url_env":
        currentModelProfile.baseUrlEnv = propertyValue;
        break;
      case "model":
        currentModelProfile.model = propertyValue;
        break;
      default:
        break;
    }
  }

  return {
    entries,
    modelProfiles,
    settings,
  };
}

function unwrapQuotedEnvironmentValue(value: string): string {
  if (
    (value.startsWith("\"") && value.endsWith("\"")) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }

  return value;
}

function mergeModelProfileField(
  profile: AutoCodeModelProfile,
  fieldSources: AutoCodeModelProfileFieldSources,
  key: keyof Omit<AutoCodeModelProfile, "alias">,
  value: string | undefined,
  sourcePath: string,
): void {
  if (!isMeaningfulConfigValue(value) || profile[key]) {
    return;
  }

  profile[key] = value;
  fieldSources[key] = sourcePath;
}

function isMeaningfulConfigValue(value: string | undefined): value is string {
  return typeof value === "string" && value.trim().length > 0;
}
