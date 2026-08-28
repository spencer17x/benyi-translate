import { describe, expect, it } from "vitest";
import type { TaskStatus } from "../shared/protocol";
import { acceptsDynamicContent, translationToggleAction } from "./task-policy";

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

describe("translationToggleAction", () => {
  it.each([
    ["idle", "start"],
    ["collecting", "cancel"],
    ["preparing", "cancel"],
    ["translating", "cancel"],
    ["paused", "cancel"],
    ["cancelled", "start"],
    ["completed", "start"],
    ["failed", "start"],
  ] satisfies [TaskStatus, "start" | "cancel"][])("maps %s to %s", (status, expected) => {
    expect(translationToggleAction(status)).toBe(expected);
  });
});
