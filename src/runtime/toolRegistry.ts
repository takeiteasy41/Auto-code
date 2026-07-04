import type { ToolDefinition, ToolName } from "../tools/base.js";

export class ToolRegistry {
  private readonly byName = new Map<string, ToolDefinition>();
  private readonly knownToolNames: ReadonlySet<string>;
  private readonly scopeLabel?: string;

  constructor(
    tools: ToolDefinition[],
    options: {
      knownToolNames?: ReadonlySet<string>;
      scopeLabel?: string;
    } = {},
  ) {
    for (const tool of tools) {
      this.byName.set(tool.name, tool);
    }
    this.knownToolNames =
      options.knownToolNames ??
      new Set(tools.map((tool) => tool.name));
    this.scopeLabel = options.scopeLabel;
  }

  list(): ToolDefinition[] {
    return [...this.byName.values()];
  }

  listToolNames(): ToolName[] {
    return this.list().map((tool) => tool.name);
  }

  scopeTo(
    toolNames: readonly ToolName[],
    options: {
      scopeLabel?: string;
    } = {},
  ): ToolRegistry {
    return new ToolRegistry(
      toolNames.map((toolName) => this.get(toolName)),
      {
        knownToolNames: this.knownToolNames,
        scopeLabel: options.scopeLabel,
      },
    );
  }

  get(name: string): ToolDefinition {
    const tool = this.byName.get(name);
    if (!tool) {
      if (this.knownToolNames.has(name)) {
        throw new Error(this.createDisallowedToolMessage(name));
      }
      throw new Error(`Unknown tool: ${name}`);
    }
    return tool;
  }

  private createDisallowedToolMessage(name: string): string {
    if (this.scopeLabel) {
      return `Tool "${name}" is not allowed for ${this.scopeLabel}.`;
    }

    return `Tool "${name}" is not allowed in the current tool policy.`;
  }
}
