import { isAbsolute, relative, resolve } from "node:path";

export type WorkspaceRelativePathOptions = {
  allowWorkspaceRoot?: boolean;
};

export function resolveInsideWorkspace(
  workspaceRoot: string,
  inputPath: string,
): string {
  const absolutePath = resolveWorkspacePath(workspaceRoot, inputPath);
  getWorkspaceRelativePath(workspaceRoot, absolutePath, inputPath);
  return absolutePath;
}

export function toWorkspaceRelativePath(
  workspaceRoot: string,
  inputPath: string,
  options: WorkspaceRelativePathOptions = {},
): string {
  const absolutePath = resolveWorkspacePath(workspaceRoot, inputPath);
  const relativePath = getWorkspaceRelativePath(
    workspaceRoot,
    absolutePath,
    inputPath,
  );

  if (relativePath === "") {
    if (options.allowWorkspaceRoot) {
      return ".";
    }

    throw new Error(`Path escapes workspace: ${inputPath}`);
  }

  return relativePath;
}

function resolveWorkspacePath(workspaceRoot: string, inputPath: string): string {
  return isAbsolute(inputPath)
    ? resolve(inputPath)
    : resolve(workspaceRoot, inputPath);
}

function getWorkspaceRelativePath(
  workspaceRoot: string,
  absolutePath: string,
  inputPath: string,
): string {
  const relativePath = relative(workspaceRoot, absolutePath);
  const normalizedRelativePath = relativePath.replace(/\\/g, "/");

  if (isWorkspaceEscape(relativePath, normalizedRelativePath)) {
    throw new Error(`Path escapes workspace: ${inputPath}`);
  }

  return normalizedRelativePath;
}

function isWorkspaceEscape(
  rawRelativePath: string,
  normalizedRelativePath: string,
): boolean {
  return (
    isAbsolute(rawRelativePath) ||
    normalizedRelativePath === ".." ||
    normalizedRelativePath.startsWith("../")
  );
}
