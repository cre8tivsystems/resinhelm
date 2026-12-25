import { expect, test } from "@jest/globals";
import { formatDuration, formatPercent, formatTime } from "./format.ts";

test.each([
  [-60_000, "less than a minute"],
  [0, "less than a minute"],
  [29_000, "less than a minute"],
  [60_000, "1 min"],
  [59 * 60_000, "59 min"],
  [60 * 60_000, "1 h 0 min"],
  [125 * 60_000, "2 h 5 min"],
])("%d ms is %s", (ms, text) => {
  expect(formatDuration(ms)).toBe(text);
});

test("100% means finished", () => {
  expect(formatPercent(0)).toBe("0%");
  expect(formatPercent(0.999)).toBe("99%");
  expect(formatPercent(1)).toBe("100%");
});

test("the date is shown unless it is today", () => {
  const now = new Date(2026, 5, 15, 12, 0);
  const at = (day: number) => new Date(2026, 5, day, 9, 30).toISOString();
  expect(formatTime(at(15), now)).not.toContain("2026");
  expect(formatTime(at(14), now)).toContain("2026");
});
