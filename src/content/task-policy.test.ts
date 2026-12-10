import { describe, expect, it } from "vitest";
import type { TaskStatus } from "../shared/protocol";
import {
  acceptsDynamicContent,
  defersDynamicContent,
  recordsDynamicContent,
  translationToggleAction,
} from "./task-policy";

describe("acceptsDynamicContent", () => {
  it.each([
    ["idle", false],
    ["collecting", false],
    ["preparing", false],
    ["translating", true],
    ["paused", false],
    ["cancelled", false],
    ["completed", true],
    ["failed", false],
  ] satisfies [TaskStatus, boolean][])("returns %s => %s", (status, expected) => {
    expect(acceptsDynamicContent(status)).toBe(expected);
  });
});

describe("dynamic content recording", () => {
  it.each([
    ["idle", false, false],
    ["collecting", true, true],
    ["preparing", true, true],
    ["translating", false, true],
    ["paused", false, false],
    ["cancelled", false, false],
    ["completed", false, true],
    ["failed", false, false],
  ] satisfies [TaskStatus, boolean, boolean][])(
    "%s defers=%s records=%s",
    (status, defers, records) => {
      expect(defersDynamicContent(status)).toBe(defers);
      expect(recordsDynamicContent(status)).toBe(records);
    },
  );
});

describe("translationToggleAction", () => {
  it.each([
    ["idle", "start"],
    ["collecting", "undo"],
    ["preparing", "undo"],
    ["translating", "undo"],
    ["paused", "undo"],
    ["cancelled", "undo"],
    ["completed", "undo"],
    ["failed", "start"],
  ] satisfies [TaskStatus, "start" | "undo"][])("maps %s to %s", (status, expected) => {
    expect(translationToggleAction(status)).toBe(expected);
  });
});
