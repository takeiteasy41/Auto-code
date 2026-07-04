import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  buildRepositoryKnowledgeMemoryArtifact,
  buildTaskAwareRepositoryKnowledgeMemoryOverlay,
} from "../repo/repositoryKnowledgeMemoryArtifact.js";
import type { RepositoryKnowledgeSnapshot } from "../repo/repositoryKnowledgeTypes.js";
import type { RepoSummary } from "../repo/types.js";
import type { RetrievalResult } from "../retrieval/types.js";
import type { RunMemory } from "../runtime/runMemoryStore.js";

const USER_PREFERENCES_FILENAME = "user-preferences.json";
const INTERNAL_PREFERENCE_KEYS = new Set([
  "_meta",
  "_learned",
]);

export async function loadUserPreferencesMemory(): Promise<string | null> {
  try {
    const preferences = await loadUserPreferencesValue();
    return formatUserPreferencesMemory(preferences);
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return null;
    }

    return null;
  }
}

export function buildProjectRulesMemory(
  projectInstructions: string | null,
): string | null {
  const trimmed = projectInstructions?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : null;
}

export function buildRepositoryKnowledgeMemory(
  summary: RepoSummary,
  snapshot?: RepositoryKnowledgeSnapshot | null,
  options: {
    task: string;
    retrieval: RetrievalResult;
    priorityPaths?: readonly string[];
    runMemory?: RunMemory | null;
    disableDependencySymbolContext?: boolean;
  } = {
    task: "",
    retrieval: {
      query: "",
      matches: [],
    },
  },
): string {
  const persistedMemory = snapshot?.contextMemory?.trim();
  const baseMemory = paramsDisableDependencySymbolContext(options)
    ? buildRepositoryKnowledgeMemoryArtifact({
        summary,
        snapshotSavedAt: snapshot?.savedAt,
        disableDependencySymbolContext: true,
      })
    : persistedMemory && persistedMemory.length > 0
    ? persistedMemory
    : buildRepositoryKnowledgeMemoryArtifact({
        summary,
        snapshotSavedAt: snapshot?.savedAt,
      });
  const taskAwareOverlay = buildTaskAwareRepositoryKnowledgeMemoryOverlay({
    summary,
    task: options.task,
    retrieval: options.retrieval,
    priorityPaths: options.priorityPaths,
    runMemory: options.runMemory ?? null,
    contextMemorySource: paramsDisableDependencySymbolContext(options)
      ? "curated-file"
      : snapshot?.contextMemorySource,
    disableDependencySymbolContext:
      paramsDisableDependencySymbolContext(options),
  });

  return taskAwareOverlay
    ? `${baseMemory}\n${taskAwareOverlay}`
    : baseMemory;
}

function paramsDisableDependencySymbolContext(options: {
  disableDependencySymbolContext?: boolean;
}): boolean {
  return options.disableDependencySymbolContext ?? false;
}

export function buildSessionMemory(
  runMemory: RunMemory | null,
): string | null {
  if (!runMemory) {
    return null;
  }

  const lines = [
    `Saved at: ${runMemory.savedAt}`,
    runMemory.lastSucceededTask
      ? `Last succeeded task: ${runMemory.lastSucceededTask.task}`
      : "Last succeeded task: (none)",
    runMemory.lastFailure
      ? `Last failure: ${runMemory.lastFailure.status} | ${runMemory.lastFailure.task}`
      : "Last failure: (none)",
    `Recent modified files: ${runMemory.recentModifiedFiles.join(", ") || "(none)"}`,
    `Recent verification commands: ${runMemory.recentVerificationCommands.join(" | ") || "(none)"}`,
  ];

  return lines.join("\n");
}

export function getUserPreferencesMemoryPath(): string {
  return join(resolveUserPreferencesHome(), ".auto-code", USER_PREFERENCES_FILENAME);
}

export async function loadUserPreferencesValue(): Promise<Record<string, unknown>> {
  try {
    const raw = await readFile(getUserPreferencesMemoryPath(), "utf8");
    const parsed = JSON.parse(raw) as unknown;
    return normalizeUserPreferencesValue(parsed);
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return {};
    }

    return {};
  }
}

export async function writeUserPreferencesValue(
  preferences: Record<string, unknown>,
): Promise<void> {
  const path = getUserPreferencesMemoryPath();
  await mkdir(dirname(path), { recursive: true });
  await writeFile(
    path,
    JSON.stringify({ preferences }, null, 2),
    "utf8",
  );
}

function resolveUserPreferencesHome(): string {
  const override = process.env.AUTO_CODE_USER_HOME?.trim();
  return override && override.length > 0 ? override : homedir();
}

function formatUserPreferencesMemory(value: unknown): string | null {
  const candidate = normalizeUserPreferencesValue(value);
  if (Object.keys(candidate).length === 0) {
    return null;
  }

  const lines = formatPreferenceEntries(
    candidate,
  );
  return lines.length > 0 ? lines.join("\n") : null;
}

function normalizeUserPreferencesValue(
  value: unknown,
): Record<string, unknown> {
  const candidate =
    value && typeof value === "object" && !Array.isArray(value) &&
    "preferences" in (value as Record<string, unknown>) &&
    (value as Record<string, unknown>).preferences &&
    typeof (value as Record<string, unknown>).preferences === "object"
      ? (value as Record<string, unknown>).preferences
      : value;

  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return {};
  }

  return { ...(candidate as Record<string, unknown>) };
}

function formatPreferenceEntries(
  value: Record<string, unknown>,
  prefix = "",
): readonly string[] {
  const lines: string[] = [];

  for (const key of Object.keys(value).sort()) {
    if (INTERNAL_PREFERENCE_KEYS.has(key)) {
      continue;
    }

    const label = prefix ? `${prefix}.${key}` : key;
    const entry = value[key];

    if (
      typeof entry === "string" ||
      typeof entry === "number" ||
      typeof entry === "boolean"
    ) {
      lines.push(`${label}: ${entry}`);
      continue;
    }

    if (Array.isArray(entry)) {
      const primitiveValues = entry.filter((item) =>
        typeof item === "string" ||
        typeof item === "number" ||
        typeof item === "boolean"
      );
      if (primitiveValues.length > 0) {
        lines.push(`${label}: ${primitiveValues.join(" | ")}`);
      }
      continue;
    }

    if (entry && typeof entry === "object") {
      lines.push(
        ...formatPreferenceEntries(entry as Record<string, unknown>, label),
      );
    }
  }

  return lines;
}
