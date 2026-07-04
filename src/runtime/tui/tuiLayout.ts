const DEFAULT_WIDTH = 100;
const DEFAULT_HEIGHT = 32;
const MIN_WIDTH = 60;
const MIN_HEIGHT = 18;
const MIN_SECTION_HEIGHT = 3;
const TRANSCRIPT_HEIGHT_RATIO = 0.52;

const HEADER_LINE_COUNT = 3;
const OPTIONAL_MESSAGE_LINE_COUNT = 1;
const SECTION_SEPARATOR_LINE_COUNT = 3;
const SECTION_TITLE_LINE_COUNT = 2;
const INPUT_SECTION_LINE_COUNT = 2;

export type TuiLayoutMetrics = {
  width: number;
  height: number;
  transcriptHeight: number;
  detailHeight: number;
};

export function resolveTuiLayoutMetrics(params: {
  width: number;
  height: number;
  hasStatusMessage: boolean;
}): TuiLayoutMetrics {
  const width = Math.max(MIN_WIDTH, params.width || DEFAULT_WIDTH);
  const height = Math.max(MIN_HEIGHT, params.height || DEFAULT_HEIGHT);
  const fixedLineCount =
    HEADER_LINE_COUNT +
    (params.hasStatusMessage ? OPTIONAL_MESSAGE_LINE_COUNT : 0) +
    SECTION_SEPARATOR_LINE_COUNT +
    SECTION_TITLE_LINE_COUNT +
    INPUT_SECTION_LINE_COUNT;
  const bodyHeight = Math.max(height - fixedLineCount, MIN_SECTION_HEIGHT * 2);
  const transcriptHeight = clamp(
    Math.floor(bodyHeight * TRANSCRIPT_HEIGHT_RATIO),
    MIN_SECTION_HEIGHT,
    bodyHeight - MIN_SECTION_HEIGHT,
  );

  return {
    width,
    height,
    transcriptHeight,
    detailHeight: bodyHeight - transcriptHeight,
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
