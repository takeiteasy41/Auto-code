import assert from "node:assert/strict";
import { resolveTuiLayoutMetrics } from "./tui/tuiLayout.js";
import { consumeTuiRawInput, resolveTuiMouseZone } from "./tui/tuiInput.js";

function main(): void {
  assert.deepEqual(
    consumeTuiRawInput("\x1b[<64;10;12M"),
    {
      events: [{ type: "mouseWheel", column: 10, row: 12, delta: -1 }],
      rest: "",
    },
    "wheel-up mouse reports should parse into a mouseWheel event",
  );

  assert.deepEqual(
    consumeTuiRawInput("\x1b[<65;10;12M"),
    {
      events: [{ type: "mouseWheel", column: 10, row: 12, delta: 1 }],
      rest: "",
    },
    "wheel-down mouse reports should parse into a mouseWheel event",
  );

  assert.deepEqual(
    consumeTuiRawInput("\x1b[<0;10;12M"),
    {
      events: [],
      rest: "",
    },
    "non-wheel mouse reports should be consumed without leaking into text input",
  );

  assert.deepEqual(
    consumeTuiRawInput("\x1b[<64;10;12"),
    {
      events: [],
      rest: "\x1b[<64;10;12",
    },
    "partial mouse reports should stay buffered until the trailing terminator arrives",
  );

  assert.deepEqual(
    consumeTuiRawInput("abc\x1b[A\x7f"),
    {
      events: [
        { type: "text", value: "abc" },
        { type: "command", command: "up" },
        { type: "command", command: "backspace" },
      ],
      rest: "",
    },
    "text, navigation keys, and backspace should parse in order",
  );

  const layout = resolveTuiLayoutMetrics({
    width: 100,
    height: 32,
    hasStatusMessage: true,
  });

  assert.equal(
    resolveTuiMouseZone({
      layout,
      hasStatusMessage: true,
      row: 6,
    }),
    "transcript",
    "rows inside the transcript pane should resolve to the transcript zone",
  );

  assert.equal(
    resolveTuiMouseZone({
      layout,
      hasStatusMessage: true,
      row: 22,
    }),
    "detail",
    "rows inside the detail pane should resolve to the detail zone",
  );

  assert.equal(
    resolveTuiMouseZone({
      layout,
      hasStatusMessage: true,
      row: 31,
    }),
    "input",
    "rows inside the input/footer section should resolve to the input zone",
  );

  console.log("TUI input smoke passed.");
}

main();
