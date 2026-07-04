import assert from "node:assert/strict";
import { shouldPrecomputeLightweightTextReferenceEdges } from "./repositoryLightweightTextReferenceEdges.js";

function main(): void {
  assert.equal(
    shouldPrecomputeLightweightTextReferenceEdges({
      fileCount: 24,
      targetCount: 80,
    }),
    true,
    "small repositories should keep lightweight text-edge precompute enabled",
  );

  assert.equal(
    shouldPrecomputeLightweightTextReferenceEdges({
      fileCount: 106,
      targetCount: 870,
    }),
    false,
    "larger repositories should defer heavyweight text-edge precompute",
  );

  assert.equal(
    shouldPrecomputeLightweightTextReferenceEdges({
      fileCount: 90,
      targetCount: 240,
    }),
    false,
    "repositories that exceed the file-target scan budget should defer precompute",
  );

  console.log("Repository lightweight text-edge smoke passed.");
}

main();
