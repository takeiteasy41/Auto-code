import { getDefaultToolSet } from "./defaultToolSet.js";
import { ToolRegistry } from "./toolRegistry.js";

export function createDefaultToolRegistry(): ToolRegistry {
  return new ToolRegistry(getDefaultToolSet());
}
