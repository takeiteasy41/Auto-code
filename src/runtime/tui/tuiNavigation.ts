import type { TuiTurn } from "./tuiTypes.js";

export function selectTurnIndexByDelta(params: {
  turnCount: number;
  selectedTurnIndex: number;
  delta: number;
}): number {
  if (params.turnCount === 0) {
    return -1;
  }

  const currentIndex =
    params.selectedTurnIndex < 0 ? 0 : params.selectedTurnIndex + params.delta;
  return clamp(currentIndex, 0, params.turnCount - 1);
}

export function selectTurnIndexByPage(params: {
  turnCount: number;
  selectedTurnIndex: number;
  transcriptHeight: number;
  delta: number;
}): number {
  if (params.turnCount === 0) {
    return -1;
  }

  const pageSize = Math.max(1, params.transcriptHeight - 1);
  const currentIndex = params.selectedTurnIndex < 0 ? 0 : params.selectedTurnIndex;
  return clamp(currentIndex + params.delta * pageSize, 0, params.turnCount - 1);
}

export function ensureVisibleTurnSelection(params: {
  turnCount: number;
  selectedTurnIndex: number;
  transcriptScrollOffset: number;
  transcriptHeight: number;
}): {
  selectedTurnIndex: number;
  transcriptScrollOffset: number;
} {
  if (params.turnCount === 0) {
    return {
      selectedTurnIndex: -1,
      transcriptScrollOffset: 0,
    };
  }

  const transcriptHeight = Math.max(1, params.transcriptHeight);
  const selectedTurnIndex = clamp(
    params.selectedTurnIndex,
    0,
    params.turnCount - 1,
  );
  const maxOffset = Math.max(0, params.turnCount - transcriptHeight);
  let transcriptScrollOffset = clamp(params.transcriptScrollOffset, 0, maxOffset);

  if (selectedTurnIndex < transcriptScrollOffset) {
    transcriptScrollOffset = selectedTurnIndex;
  } else if (selectedTurnIndex >= transcriptScrollOffset + transcriptHeight) {
    transcriptScrollOffset = selectedTurnIndex - transcriptHeight + 1;
  }

  return {
    selectedTurnIndex,
    transcriptScrollOffset: clamp(transcriptScrollOffset, 0, maxOffset),
  };
}

export function toggleTurnCollapsed(turns: readonly TuiTurn[], selectedTurnIndex: number): boolean | null {
  const turn = turns[selectedTurnIndex];
  return turn ? !turn.collapsed : null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
