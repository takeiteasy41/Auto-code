import assert from "node:assert/strict";
import {
  ensureVisibleTurnSelection,
  selectTurnIndexByDelta,
  selectTurnIndexByPage,
  toggleTurnCollapsed,
} from "./tui/tuiNavigation.js";
import type { TuiTurn } from "./tui/tuiTypes.js";

function main(): void {
  assert.equal(
    selectTurnIndexByDelta({
      turnCount: 0,
      selectedTurnIndex: -1,
      delta: 1,
    }),
    -1,
    "empty transcripts should keep selection unset",
  );
  assert.equal(
    selectTurnIndexByDelta({
      turnCount: 5,
      selectedTurnIndex: -1,
      delta: -1,
    }),
    0,
    "first Up/Down navigation from no selection should land on the first turn",
  );
  assert.equal(
    selectTurnIndexByDelta({
      turnCount: 5,
      selectedTurnIndex: 1,
      delta: 1,
    }),
    2,
    "Down should advance the selected turn by one",
  );
  assert.equal(
    selectTurnIndexByDelta({
      turnCount: 5,
      selectedTurnIndex: 0,
      delta: -1,
    }),
    0,
    "selection should clamp at the top of the transcript",
  );
  assert.equal(
    selectTurnIndexByPage({
      turnCount: 10,
      selectedTurnIndex: 1,
      transcriptHeight: 5,
      delta: 1,
    }),
    5,
    "PageDown should advance by one transcript page minus one row",
  );
  assert.equal(
    selectTurnIndexByPage({
      turnCount: 10,
      selectedTurnIndex: 8,
      transcriptHeight: 5,
      delta: 1,
    }),
    9,
    "PageDown should clamp at the final turn",
  );
  assert.deepEqual(
    ensureVisibleTurnSelection({
      turnCount: 8,
      selectedTurnIndex: 6,
      transcriptScrollOffset: 0,
      transcriptHeight: 4,
    }),
    {
      selectedTurnIndex: 6,
      transcriptScrollOffset: 3,
    },
    "selection below the visible window should scroll the transcript down",
  );
  assert.deepEqual(
    ensureVisibleTurnSelection({
      turnCount: 8,
      selectedTurnIndex: 1,
      transcriptScrollOffset: 4,
      transcriptHeight: 4,
    }),
    {
      selectedTurnIndex: 1,
      transcriptScrollOffset: 1,
    },
    "selection above the visible window should scroll the transcript up",
  );
  assert.equal(
    toggleTurnCollapsed(createTurns(2), 0),
    false,
    "Ctrl+T should expand a collapsed turn",
  );
  assert.equal(
    toggleTurnCollapsed(createTurns(2, false), 1),
    true,
    "Ctrl+T should collapse an expanded turn",
  );
  assert.equal(
    toggleTurnCollapsed(createTurns(2), 5),
    null,
    "toggle should ignore missing selections",
  );

  console.log("TUI navigation smoke passed.");
}

function createTurns(count: number, collapsed = true): TuiTurn[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `turn-${index + 1}`,
    kind: "task",
    title: `Turn ${index + 1}`,
    input: `task ${index + 1}`,
    summary: "summary",
    status: "completed",
    collapsed,
    createdAt: "2026-05-12T00:00:00.000Z",
    updatedAt: "2026-05-12T00:00:00.000Z",
    detailLines: [],
    events: [],
  }));
}

main();
