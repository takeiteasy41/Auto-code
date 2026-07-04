import { join } from "node:path";

export function getSessionStorageDir(workspaceRoot: string): string {
  return join(workspaceRoot, ".auto-code", "sessions");
}

export function createSessionStoragePath(workspaceRoot: string): string {
  const filename = `${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  return join(getSessionStorageDir(workspaceRoot), filename);
}
