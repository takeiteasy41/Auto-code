import { basename } from "node:path";
import type { RepositoryProjectSignalsResult } from "./repositoryContextTypes.js";
import type {
  RepositoryProjectDirectoryRoles,
  RepositoryProjectFamily,
  RepositoryProjectProfile,
  RepositoryProjectSignal,
} from "./types.js";

export function formatRepositoryProjectSignals(
  projects: readonly RepositoryProjectSignal[],
  options: {
    maxSignals?: number;
    maxEvidencePerSignal?: number;
  } = {},
): string {
  if (projects.length === 0) {
    return "(none detected)";
  }

  const maxSignals = options.maxSignals ?? 4;
  const maxEvidencePerSignal = options.maxEvidencePerSignal ?? 3;
  const visibleProjects = projects.slice(0, maxSignals);
  const renderedProjects = visibleProjects.map((project) => {
    const visibleEvidence = project.evidence
      .slice(0, maxEvidencePerSignal)
      .map((path) => basename(path))
      .join(", ");
    const evidenceSuffix =
      project.evidence.length > maxEvidencePerSignal
        ? `, +${project.evidence.length - maxEvidencePerSignal} more`
        : "";
    const projectName = getProjectName(project);
    const namePrefix = projectName ? `; name=${projectName}` : "";
    const profileSummary = formatProjectProfileSummary(project);
    const profilePrefix = profileSummary ? `; ${profileSummary}` : "";

    return `${project.root} [${formatProjectFamily(project.family)}${namePrefix}; ${formatProjectFactSummary(project)}${profilePrefix}: ${visibleEvidence}${evidenceSuffix}]`;
  });

  if (projects.length > maxSignals) {
    renderedProjects.push(`+${projects.length - maxSignals} more roots`);
  }

  return renderedProjects.join("; ");
}

export function formatRepositoryProjectOwnership(
  result: RepositoryProjectSignalsResult | null,
): string | null {
  if (!result?.path) {
    return null;
  }

  if (result.projects.length === 0) {
    return `${result.path} -> (none detected)`;
  }

  const primaryProject = result.primaryProject;
  if (!primaryProject) {
    const projects = result.projects
      .map((project) => formatProjectOwnershipLabel(project))
      .join("; ");

    return `${result.path} -> ${projects}`;
  }

  const otherProjects = result.projects.filter(
    (project) => !isSameProjectOwnership(project, primaryProject),
  );
  const hiddenSuffix = formatHiddenMatchedProjectsSuffix(
    result.hiddenMatchedProjectCount,
  );
  const primaryProjectSummary = formatProjectOwnershipSummary(primaryProject);

  if (otherProjects.length === 0) {
    return `${result.path} -> primary: ${primaryProjectSummary}${hiddenSuffix}`;
  }

  return `${result.path} -> primary: ${primaryProjectSummary}${hiddenSuffix}; also: ${otherProjects
    .map((project) => formatProjectOwnershipLabel(project))
    .join("; ")}`;
}

export function renderRepositoryProjectSignalsResult(
  result: RepositoryProjectSignalsResult,
): string {
  const summaryLines = [
    `Workspace: ${result.workspaceRoot}`,
    `Total detected project roots: ${result.totalProjectCount}`,
    `Matched project roots: ${result.matchedProjectCount}`,
    `Family filter: ${result.family ? formatProjectFamily(result.family) : "(none)"}`,
    `Root filter: ${result.root ?? "(none)"}`,
    `Path filter: ${result.path ?? "(none)"}`,
  ];
  if (result.path) {
    summaryLines.push(`Primary only: ${result.primaryOnly ? "yes" : "no"}`);
    summaryLines.push(
      `Primary owner: ${result.primaryProject ? formatProjectOwnershipLabel(result.primaryProject) : "(none)"}`,
    );
    summaryLines.push(
      `Hidden matched roots: ${result.hiddenMatchedProjectCount}`,
    );
  }

  const projectLines =
    result.projects.length === 0
      ? ["- (none)"]
      : result.projects.map((project) => {
          const evidence = project.evidence.map((path) => basename(path)).join(", ");
          const topExtensions =
            project.topExtensions.length > 0
              ? project.topExtensions
                  .map((item) => `${item.extension || "(none)"}:${item.count}`)
                  .join(", ")
              : "(none)";
          const topDirectories =
            project.topDirectories.length > 0
              ? project.topDirectories.join(", ")
              : "(none)";
          const sourceDirectories = formatDirectorySummary(
            project.directoryRoles.sourceDirectories,
          );
          const testDirectories = formatDirectorySummary(
            project.directoryRoles.testDirectories,
          );
          const configDirectories = formatDirectorySummary(
            project.directoryRoles.configDirectories,
          );
          const scriptDirectories = formatDirectorySummary(
            project.directoryRoles.scriptDirectories,
          );
          const projectName = project.name ?? "(none)";
          const factSources =
            project.factSources.length > 0
              ? project.factSources.join(", ")
              : "(none)";

          return `- ${project.root} | family=${formatProjectFamily(project.family)} | root_source=${project.rootSource} | fact_sources=${factSources} | name=${projectName} | files=${project.fileCount} | code_files=${project.codeFileCount} | top_extensions=${topExtensions} | top_directories=${topDirectories} | source_directories=${sourceDirectories} | test_directories=${testDirectories} | config_directories=${configDirectories} | script_directories=${scriptDirectories} | evidence=${evidence}`;
        });

  if (result.hiddenMatchedProjectCount > 0) {
    projectLines.push(
      `- +${result.hiddenMatchedProjectCount} more matched roots not shown`,
    );
  }

  return [...summaryLines, "", "Projects:", ...projectLines].join("\n");
}

function formatProjectFamily(family: RepositoryProjectFamily): string {
  switch (family) {
    case "js-ts":
      return "js/ts";
    default:
      return family;
  }
}

function formatProjectOwnershipLabel(project: RepositoryProjectSignal): string {
  const projectName = getProjectName(project);
  const namePrefix = projectName ? `; name=${projectName}` : "";

  return `${project.root} [${formatProjectFamily(project.family)}${namePrefix}; ${formatProjectFactSummary(project)}]`;
}

function formatProjectOwnershipSummary(
  project: RepositoryProjectProfile,
): string {
  const topDirectories =
    project.topDirectories.length > 0
      ? project.topDirectories.slice(0, 3).join(", ")
      : "(none)";
  const roleDirectories = formatProjectDirectoryRolesSummary(project.directoryRoles);
  const namePrefix = project.name ? `; name=${project.name}` : "";

  return `${project.root} [${formatProjectFamily(project.family)}${namePrefix}; ${formatProjectFactSummary(project)}; files=${project.fileCount}; code=${project.codeFileCount}; top_dirs=${topDirectories}${roleDirectories ? `; role_dirs=${roleDirectories}` : ""}]`;
}

function isSameProjectOwnership(
  left: RepositoryProjectSignal,
  right: RepositoryProjectSignal,
): boolean {
  return left.root === right.root && left.family === right.family;
}

function formatHiddenMatchedProjectsSuffix(hiddenCount: number): string {
  if (hiddenCount <= 0) {
    return "";
  }

  return hiddenCount === 1
    ? " (+1 more matched root)"
    : ` (+${hiddenCount} more matched roots)`;
}

function formatProjectDirectoryRolesSummary(
  directoryRoles: RepositoryProjectDirectoryRoles,
): string {
  const parts = [
    formatDirectoryRoleLabel("src", directoryRoles.sourceDirectories),
    formatDirectoryRoleLabel("tests", directoryRoles.testDirectories),
    formatDirectoryRoleLabel("config", directoryRoles.configDirectories),
    formatDirectoryRoleLabel("scripts", directoryRoles.scriptDirectories),
  ].filter(Boolean);

  return parts.join(", ");
}

function formatDirectoryRoleLabel(
  label: string,
  directories: readonly string[],
): string {
  if (directories.length === 0) {
    return "";
  }

  return `${label}:${directories.join("/")}`;
}

function formatDirectorySummary(directories: readonly string[]): string {
  return directories.length > 0 ? directories.join(", ") : "(none)";
}

function formatProjectFactSummary(project: RepositoryProjectSignal): string {
  const factSources =
    project.factSources.length > 0
      ? project.factSources.join(", ")
      : "(none)";

  return `root_source=${project.rootSource}; fact_sources=${factSources}`;
}

function formatProjectProfileSummary(project: RepositoryProjectSignal): string {
  const candidate = project as Partial<RepositoryProjectProfile>;
  if (
    typeof candidate.fileCount !== "number" ||
    typeof candidate.codeFileCount !== "number"
  ) {
    return "";
  }

  const parts = [
    `files=${candidate.fileCount}`,
    `code=${candidate.codeFileCount}`,
  ];
  const topDirectoriesSummary = formatProjectTopDirectoriesSummary(
    candidate.topDirectories,
  );
  if (topDirectoriesSummary) {
    parts.push(`top_dirs=${topDirectoriesSummary}`);
  }

  return parts.join("; ");
}

function formatProjectTopDirectoriesSummary(
  directories: readonly string[] | undefined,
): string {
  if (!directories || directories.length === 0) {
    return "";
  }

  const visibleDirectories = directories.slice(0, 2).join(", ");
  const hiddenCount = Math.max(0, directories.length - 2);
  if (hiddenCount === 0) {
    return visibleDirectories;
  }

  return `${visibleDirectories}, +${hiddenCount} more`;
}

function getProjectName(project: RepositoryProjectSignal): string | null {
  const candidate = project as Partial<RepositoryProjectProfile>;
  return typeof candidate.name === "string" && candidate.name.length > 0
    ? candidate.name
    : null;
}
