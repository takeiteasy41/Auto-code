import { readFile } from "node:fs/promises";
import { join } from "node:path";

const AUTO_CODE_INSTRUCTIONS_FILENAME = "AUTO_CODE.md";

export async function loadAutoCodeInstructions(
  workspaceRoot: string,
): Promise<string | null> {
  try {
    const content = await readFile(
      join(workspaceRoot, AUTO_CODE_INSTRUCTIONS_FILENAME),
      "utf8",
    );
    const trimmed = content.trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return null;
    }

    throw error;
  }
}
