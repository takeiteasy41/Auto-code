import { dirname, join, relative, resolve } from "node:path";
import type { ResolveLocalDependencyPathRequest } from "./repositoryDependencyTypes.js";

const LOCAL_DEPENDENCY_CANDIDATE_EXTENSIONS = [
  ".ts",
  ".mts",
  ".cts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
];

export function resolveLocalDependencyPath(
  params: ResolveLocalDependencyPathRequest,
): string | null {
  const sourceDir = dirname(resolve(params.workspaceRoot, params.fromPath));
  const normalizedSpecifier = normalizeLocalDependencySpecifier(params.specifier);
  const base = resolve(sourceDir, normalizedSpecifier);
  const candidates = buildLocalDependencyCandidates(base);

  for (const candidate of candidates) {
    const rel = relative(params.workspaceRoot, candidate).replace(/\\/g, "/");
    if (params.fileSet.has(rel)) {
      return rel;
    }
  }

  return null;
}

function buildLocalDependencyCandidates(base: string): string[] {
  const normalizedBase = base.replace(/\\/g, "/");
  const extensionlessBase = normalizedBase.replace(
    /(\.[^.\/]+)$/,
    "",
  );

  return [
    normalizedBase,
    ...LOCAL_DEPENDENCY_CANDIDATE_EXTENSIONS.map((extension) =>
      `${extensionlessBase}${extension}`
    ),
    ...LOCAL_DEPENDENCY_CANDIDATE_EXTENSIONS.map((extension) =>
      join(extensionlessBase, `index${extension}`)
    ),
    join(extensionlessBase, "__init__.py"),
  ];
}

function normalizeLocalDependencySpecifier(specifier: string): string {
  if (!isPythonRelativeSpecifier(specifier)) {
    return specifier;
  }

  return convertPythonRelativeSpecifierToPath(specifier);
}

function isPythonRelativeSpecifier(specifier: string): boolean {
  return (
    specifier.startsWith(".") &&
    !specifier.startsWith("./") &&
    !specifier.startsWith("../")
  );
}

function convertPythonRelativeSpecifierToPath(specifier: string): string {
  const leadingDots = specifier.match(/^\.+/)?.[0].length ?? 0;
  const relativePrefix =
    leadingDots <= 1
      ? "."
      : Array.from({ length: leadingDots - 1 }, () => "..").join("/");
  const remainder = specifier
    .slice(leadingDots)
    .replace(/\./g, "/");

  return remainder ? `${relativePrefix}/${remainder}` : relativePrefix;
}
