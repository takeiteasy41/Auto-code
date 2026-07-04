import type { TuiLayoutMetrics } from "./tuiLayout.js";

const NAMED_ESCAPE_EVENTS = [
  ["\x1b[A", "up"],
  ["\x1b[B", "down"],
  ["\x1b[C", "right"],
  ["\x1b[D", "left"],
  ["\x1b[3~", "delete"],
  ["\x1b[5~", "pageup"],
  ["\x1b[6~", "pagedown"],
  ["\x1b[H", "home"],
  ["\x1b[F", "end"],
  ["\x1bOH", "home"],
  ["\x1bOF", "end"],
  ["\x1b[1~", "home"],
  ["\x1b[4~", "end"],
  ["\x1b[7~", "home"],
  ["\x1b[8~", "end"],
] as const satisfies readonly (readonly [string, TuiNamedInputCommand])[];

export type TuiNamedInputCommand =
  | "shutdown"
  | "repaint"
  | "toggle"
  | "submit"
  | "backspace"
  | "delete"
  | "left"
  | "right"
  | "home"
  | "end"
  | "up"
  | "down"
  | "pageup"
  | "pagedown"
  | "detailup"
  | "detaildown";

export type TuiRawInputEvent =
  | {
    type: "command";
    command: TuiNamedInputCommand;
  }
  | {
    type: "text";
    value: string;
  }
  | {
    type: "mouseWheel";
    column: number;
    row: number;
    delta: -1 | 1;
  };

export type TuiMouseZone = "transcript" | "detail" | "input" | "chrome";

export function consumeTuiRawInput(buffer: string): {
  events: TuiRawInputEvent[];
  rest: string;
} {
  const events: TuiRawInputEvent[] = [];
  let offset = 0;

  while (offset < buffer.length) {
    const remaining = buffer.slice(offset);

    const mouseMatch = remaining.match(/^\x1b\[<(\d+);(\d+);(\d+)([Mm])/);
    if (mouseMatch) {
      offset += mouseMatch[0].length;
      const code = Number(mouseMatch[1]);
      const column = Number(mouseMatch[2]);
      const row = Number(mouseMatch[3]);
      if ((code & 64) === 64) {
        events.push({
          type: "mouseWheel",
          column,
          row,
          delta: (code & 1) === 1 ? 1 : -1,
        });
      }
      continue;
    }

    if (remaining.startsWith("\x1b[<")) {
      break;
    }

    const namedEscapeEvent = NAMED_ESCAPE_EVENTS.find(([sequence]) => remaining.startsWith(sequence));
    if (namedEscapeEvent) {
      offset += namedEscapeEvent[0].length;
      events.push({
        type: "command",
        command: namedEscapeEvent[1],
      });
      continue;
    }

    if (
      isPartialNamedEscapeSequence(remaining) ||
      remaining === "\x1b" ||
      remaining === "\x1b[" ||
      remaining === "\x1bO" ||
      /^\x1b\[[0-9;<?;]*$/.test(remaining)
    ) {
      break;
    }

    const genericCsiMatch = remaining.match(/^\x1b\[[0-9;?]*[@-~]/);
    if (genericCsiMatch) {
      offset += genericCsiMatch[0].length;
      continue;
    }

    const genericSs3Match = remaining.match(/^\x1bO./);
    if (genericSs3Match) {
      offset += genericSs3Match[0].length;
      continue;
    }

    const char = buffer[offset]!;
    const controlEvent = mapControlCharacterToEvent(char);
    if (controlEvent) {
      offset += 1;
      events.push(controlEvent);
      continue;
    }

    if (char === "\x1b") {
      offset += 1;
      continue;
    }

    const nextOffset = findNextControlOffset(buffer, offset + 1);
    const value = buffer.slice(offset, nextOffset);
    offset = nextOffset;
    if (value.length > 0) {
      events.push({
        type: "text",
        value,
      });
    }
  }

  return {
    events,
    rest: buffer.slice(offset),
  };
}

export function resolveTuiMouseZone(params: {
  layout: TuiLayoutMetrics;
  hasStatusMessage: boolean;
  row: number;
}): TuiMouseZone {
  const headerRows = 3 + (params.hasStatusMessage ? 1 : 0);
  const transcriptStartRow = headerRows + 2;
  const transcriptEndRow = transcriptStartRow + params.layout.transcriptHeight;
  const detailStartRow = transcriptEndRow + 2;
  const detailEndRow = detailStartRow + params.layout.detailHeight;
  const inputStartRow = detailEndRow + 2;
  const inputEndRow = inputStartRow + 1;

  if (params.row >= transcriptStartRow && params.row <= transcriptEndRow) {
    return "transcript";
  }

  if (params.row >= detailStartRow && params.row <= detailEndRow) {
    return "detail";
  }

  if (params.row >= inputStartRow && params.row <= inputEndRow) {
    return "input";
  }

  return "chrome";
}

function mapControlCharacterToEvent(value: string): TuiRawInputEvent | null {
  switch (value) {
    case "\x03":
      return { type: "command", command: "shutdown" };
    case "\x0c":
      return { type: "command", command: "repaint" };
    case "\x14":
      return { type: "command", command: "toggle" };
    case "\x0a":
      return { type: "command", command: "detaildown" };
    case "\x0b":
      return { type: "command", command: "detailup" };
    case "\x0d":
      return { type: "command", command: "submit" };
    case "\x08":
    case "\x7f":
      return { type: "command", command: "backspace" };
    default:
      return null;
  }
}

function isPartialNamedEscapeSequence(value: string): boolean {
  return NAMED_ESCAPE_EVENTS.some(([sequence]) => sequence.startsWith(value));
}

function findNextControlOffset(value: string, start: number): number {
  for (let index = start; index < value.length; index += 1) {
    const char = value[index]!;
    if (char === "\x1b" || char < " " || char === "\x7f") {
      return index;
    }
  }

  return value.length;
}
