import type { RepositoryContextReader } from "../repo/repositoryContextReader.js";
import type {
  ApprovalMode,
  PermissionActorRole,
} from "../runtime/permissions.js";
import type { ChangeLedgerEntry } from "../runtime/changeLedger.js";

export type ToolResult = {
  ok: boolean;
  content: string;
  changeLedgerEntry?: ChangeLedgerEntry;
  diagnostics?: readonly Record<string, unknown>[];
};

export type ToolContext = {
  workspaceRoot: string;
  approvalMode: ApprovalMode;
  role: PermissionActorRole;
  runId: string;
  repositoryContext: RepositoryContextReader;
};

export type ToolName =
  | "read_file"
  | "write_file"
  | "replace_range"
  | "grep"
  | "shell"
  | "list_files"
  | "apply_patch"
  | "repo_overview"
  | "repo_projects"
  | "repo_neighbors"
  | "repo_dependency_path"
  | "repo_impact"
  | "repo_external_dependency"
  | "repo_symbols"
  | "repo_symbol_graph"
  | "repo_symbol_references";

export interface ToolDefinition {
  name: ToolName;
  description: string;
  argsDescription: string;
  run(args: Record<string, unknown>, context: ToolContext): Promise<ToolResult>;
}
