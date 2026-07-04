import {
  getUserPreferencesMemoryPath,
  loadUserPreferencesMemory,
  loadUserPreferencesValue,
  writeUserPreferencesValue,
} from "../context/taskContextMemory.js";

export type UserPreferencesCommandFormat = "text" | "json";

export class UserPreferencesCommandInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UserPreferencesCommandInputError";
  }
}

const INTERNAL_PREFERENCE_KEYS = new Set([
  "_meta",
  "_learned",
]);

export async function executeUserPreferencesCommand(params: {
  entries?: readonly string[];
  format?: UserPreferencesCommandFormat;
}): Promise<string> {
  const preferences = await loadUserPreferencesValue();
  const updates = [...(params.entries ?? [])];

  for (const entry of updates) {
    applyUserPreferenceEntry(preferences, entry);
  }

  if (updates.length > 0) {
    markExplicitPreferenceSources(preferences, updates);
  }

  if (updates.length > 0) {
    await writeUserPreferencesValue(preferences);
  }

  const format = params.format ?? "text";
  return format === "json"
    ? JSON.stringify(
        {
          path: getUserPreferencesMemoryPath(),
          updated: updates.length > 0,
          preferences,
        },
        null,
        2,
      )
    : renderUserPreferencesText({
        updated: updates.length > 0,
        preferences,
      });
}

function renderUserPreferencesText(params: {
  updated: boolean;
  preferences: Record<string, unknown>;
}): string {
  const formattedPreferences = formatUserPreferencesText(params.preferences);
  const lines = [
    `User preferences path: ${getUserPreferencesMemoryPath()}`,
    `Updated: ${params.updated ? "yes" : "no"}`,
    "Preferences:",
  ];
  if (formattedPreferences.length > 0) {
    lines.push(...formattedPreferences.map((line) => `- ${line}`));
  } else {
    lines.push("- (none)");
  }

  return lines.join("\n");
}

function formatUserPreferencesText(
  preferences: Record<string, unknown>,
  prefix = "",
): readonly string[] {
  const lines: string[] = [];

  for (const key of Object.keys(preferences).sort()) {
    if (INTERNAL_PREFERENCE_KEYS.has(key)) {
      continue;
    }

    const label = prefix ? `${prefix}.${key}` : key;
    const value = preferences[key];

    if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    ) {
      lines.push(`${label}: ${value}`);
      continue;
    }

    if (Array.isArray(value)) {
      lines.push(`${label}: ${value.map(renderPreferenceValue).join(" | ")}`);
      continue;
    }

    if (value && typeof value === "object") {
      lines.push(
        ...formatUserPreferencesText(value as Record<string, unknown>, label),
      );
    }
  }

  return lines;
}

function renderPreferenceValue(value: unknown): string {
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return String(value);
  }

  return JSON.stringify(value);
}

function applyUserPreferenceEntry(
  preferences: Record<string, unknown>,
  entry: string,
): void {
  const separatorIndex = entry.indexOf("=");
  if (separatorIndex <= 0 || separatorIndex === entry.length - 1) {
    throw new UserPreferencesCommandInputError(
      `Expected key=value preference entry, got "${entry}"`,
    );
  }

  const key = entry.slice(0, separatorIndex).trim();
  const rawValue = entry.slice(separatorIndex + 1).trim();
  if (!key) {
    throw new UserPreferencesCommandInputError(
      `Expected a non-empty preference key in "${entry}"`,
    );
  }

  const path = key.split(".").map((segment) => segment.trim()).filter(Boolean);
  if (path.length === 0) {
    throw new UserPreferencesCommandInputError(
      `Expected a non-empty preference key in "${entry}"`,
    );
  }

  setNestedPreferenceValue(
    preferences,
    path,
    parseUserPreferenceValue(rawValue),
  );
}

function setNestedPreferenceValue(
  target: Record<string, unknown>,
  path: readonly string[],
  value: unknown,
): void {
  let cursor: Record<string, unknown> = target;

  for (const segment of path.slice(0, -1)) {
    const next = cursor[segment];
    if (!next || typeof next !== "object" || Array.isArray(next)) {
      cursor[segment] = {};
    }

    cursor = cursor[segment] as Record<string, unknown>;
  }

  cursor[path[path.length - 1]!] = value;
}

function parseUserPreferenceValue(value: string): unknown {
  if (value === "true") {
    return true;
  }

  if (value === "false") {
    return false;
  }

  if (/^-?\d+(?:\.\d+)?$/.test(value)) {
    return Number(value);
  }

  if (/^[\[{"]/.test(value)) {
    try {
      return JSON.parse(value) as unknown;
    } catch (error) {
      throw new UserPreferencesCommandInputError(
        `Could not parse JSON preference value "${value}"`,
      );
    }
  }

  return value;
}

function markExplicitPreferenceSources(
  preferences: Record<string, unknown>,
  entries: readonly string[],
): void {
  for (const entry of entries) {
    const separatorIndex = entry.indexOf("=");
    if (separatorIndex <= 0) {
      continue;
    }

    const key = entry.slice(0, separatorIndex).trim();
    if (key === "summaryStyle") {
      setNestedPreferenceValue(preferences, ["_meta", "preferenceSources", "summaryStyle"], "explicit");
      continue;
    }

    if (key === "profile.tone") {
      setNestedPreferenceValue(preferences, ["_meta", "preferenceSources", "profileTone"], "explicit");
    }
  }
}
