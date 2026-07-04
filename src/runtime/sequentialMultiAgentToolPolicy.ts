import type { ToolName } from "../tools/base.js";

export type SequentialMultiAgentRole =
  | "coordinator"
  | "explorer"
  | "implementer"
  | "verifier";

const sequentialMultiAgentAllowedTools: Record<
  SequentialMultiAgentRole,
  readonly ToolName[]
> = {
  coordinator: [
    "repo_overview",
    "repo_projects",
    "repo_neighbors",
    "repo_dependency_path",
    "repo_impact",
    "repo_external_dependency",
    "repo_symbols",
    "repo_symbol_graph",
    "repo_symbol_references",
    "list_files",
    "read_file",
    "grep",
  ],
  explorer: [
    "repo_overview",
    "repo_projects",
    "repo_neighbors",
    "repo_dependency_path",
    "repo_impact",
    "repo_external_dependency",
    "repo_symbols",
    "repo_symbol_graph",
    "repo_symbol_references",
    "list_files",
    "read_file",
    "grep",
  ],
  implementer: [
    "repo_overview",
    "repo_projects",
    "repo_neighbors",
    "repo_dependency_path",
    "repo_impact",
    "repo_external_dependency",
    "repo_symbols",
    "repo_symbol_graph",
    "repo_symbol_references",
    "list_files",
    "read_file",
    "grep",
    "apply_patch",
    "replace_range",
    "write_file",
    "shell",
  ],
  verifier: [
    "repo_overview",
    "repo_projects",
    "repo_neighbors",
    "repo_dependency_path",
    "repo_impact",
    "repo_external_dependency",
    "repo_symbols",
    "repo_symbol_graph",
    "repo_symbol_references",
    "list_files",
    "read_file",
    "grep",
    "shell",
  ],
};

export function getSequentialMultiAgentAllowedToolNames(
  role: SequentialMultiAgentRole,
): readonly ToolName[] {
  return sequentialMultiAgentAllowedTools[role];
}
