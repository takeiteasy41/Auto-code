export const DEFAULT_IGNORED_WORKSPACE_DIRECTORY_NAMES = [
  ".git",
  ".auto-code",
  "__pycache__",
  "node_modules",
  "dist",
  "build",
  "coverage",
  ".next",
  ".turbo",
  "target",
] as const;

export const DEFAULT_IGNORED_WORKSPACE_RIPGREP_GLOBS = [
  "!**/.git/**",
  "!**/.auto-code/**",
  "!**/__pycache__/**",
  "!**/node_modules/**",
  "!**/dist/**",
  "!**/build/**",
  "!**/coverage/**",
  "!**/.next/**",
  "!**/.turbo/**",
  "!**/target/**",
  "!**/*.pyc",
  "!**/.tmp-*/**",
] as const;

export function shouldIgnoreWorkspaceDirectory(
  directoryName: string,
  relativePath: string,
): boolean {
  if (
    DEFAULT_IGNORED_WORKSPACE_DIRECTORY_NAMES.includes(
      directoryName as (typeof DEFAULT_IGNORED_WORKSPACE_DIRECTORY_NAMES)[number],
    )
  ) {
    return true;
  }

  return relativePath === directoryName && directoryName.startsWith(".tmp-");
}

export function buildDefaultWorkspaceRipgrepIgnoreArgs(): string[] {
  return DEFAULT_IGNORED_WORKSPACE_RIPGREP_GLOBS.flatMap((glob) => [
    "--glob",
    glob,
  ]);
}

export function shouldIgnoreWorkspaceFile(
  fileName: string,
  _relativePath: string,
): boolean {
  return fileName.toLowerCase().endsWith(".pyc");
}
