import { describe, expect, it } from "vitest";
import {
  isPageToPanelMessage,
  isPanelToPageMessage,
  isSelectionTranslateMessage,
  MAX_SELECTION_CHARACTERS,
  PROTOCOL_VERSION,
} from "./protocol";

describe("protocol validation", () => {
  it("accepts selection translation requests and rejects malformed text", () => {
    expect(
      isSelectionTranslateMessage({
        version: PROTOCOL_VERSION,
        type: "SELECTION_TRANSLATE",
        sourceText: "Selected text",
      }),
    ).toBe(true);
    expect(
      isSelectionTranslateMessage({
        version: PROTOCOL_VERSION,
        type: "SELECTION_TRANSLATE",
        sourceText: 42,
      }),
    ).toBe(false);
    expect(
      isSelectionTranslateMessage({
        version: PROTOCOL_VERSION,
        type: "SELECTION_TRANSLATE",
        sourceText: "x".repeat(MAX_SELECTION_CHARACTERS + 2),
      }),
    ).toBe(false);
  });

  it("accepts a valid panel hello", () => {
    expect(isPanelToPageMessage({ version: PROTOCOL_VERSION, type: "PANEL_HELLO", tabId: 7 })).toBe(
      true,
    );
  });

  it("rejects a task message with an invalid tab id", () => {
    expect(
      isPanelToPageMessage({
        version: PROTOCOL_VERSION,
        type: "TRANSLATION_CANCEL",
        tabId: -1,
        pageId: "page",
        taskId: "task",
      }),
    ).toBe(false);
  });

  it("rejects progress counts that exceed the task total", () => {
    expect(
      isPageToPanelMessage({
        version: PROTOCOL_VERSION,
        type: "PAGE_STATE",
        tabId: 1,
        pageId: "page",
        status: "translating",
        mode: "bilingual",
        progress: { total: 1, completed: 1, failed: 1, skipped: 0 },
      }),
    ).toBe(false);
  });

  it("accepts PAGE_STATE with bounded downloadProgress and errorCode, and rejects invalid values", () => {
    expect(
      isPageToPanelMessage({
        version: PROTOCOL_VERSION,
        type: "PAGE_STATE",
        tabId: 1,
        pageId: "page",
        taskId: "task",
        status: "preparing",
        mode: "bilingual",
        progress: { total: 2, completed: 0, failed: 0, skipped: 0 },
        downloadProgress: 0.5,
      }),
    ).toBe(true);
    expect(
      isPageToPanelMessage({
        version: PROTOCOL_VERSION,
        type: "PAGE_STATE",
        tabId: 1,
        pageId: "page",
        status: "preparing",
        mode: "bilingual",
        progress: { total: 0, completed: 0, failed: 0, skipped: 0 },
        downloadProgress: 1.5,
      }),
    ).toBe(false);
    expect(
      isPageToPanelMessage({
        version: PROTOCOL_VERSION,
        type: "PAGE_STATE",
        tabId: 1,
        pageId: "page",
        taskId: "task",
        status: "failed",
        mode: "bilingual",
        progress: { total: 1, completed: 0, failed: 1, skipped: 0 },
        errorCode: "API_UNSUPPORTED",
      }),
    ).toBe(true);
    expect(
      isPageToPanelMessage({
        version: PROTOCOL_VERSION,
        type: "PAGE_STATE",
        tabId: 1,
        pageId: "page",
        status: "failed",
        mode: "bilingual",
        progress: { total: 0, completed: 0, failed: 0, skipped: 0 },
        errorCode: "E".repeat(101),
      }),
    ).toBe(false);
  });

  it("rejects the removed TASK_STATUS message", () => {
    expect(
      isPageToPanelMessage({
        version: PROTOCOL_VERSION,
        type: "TASK_STATUS",
        tabId: 1,
        pageId: "page",
        taskId: "task",
        status: "paused",
      }),
    ).toBe(false);
  });
});
