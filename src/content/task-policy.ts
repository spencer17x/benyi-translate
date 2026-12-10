import type { TaskStatus } from "../shared/protocol";

/** Dynamic content is scanned and queued only while the task can translate it right away. */
export function acceptsDynamicContent(status: TaskStatus): boolean {
  return status === "translating" || status === "completed";
}

/**
 * Collecting and preparing can take a long time (for example a first model download). Page
 * changes in that window are kept and processed once translation starts instead of being lost.
 */
export function defersDynamicContent(status: TaskStatus): boolean {
  return status === "collecting" || status === "preparing";
}

/** Whether page mutations should be recorded at all for a task in this status. */
export function recordsDynamicContent(status: TaskStatus): boolean {
  return acceptsDynamicContent(status) || defersDynamicContent(status);
}

export type TranslationToggleAction = "start" | "undo";

export function translationToggleAction(status: TaskStatus): TranslationToggleAction {
  switch (status) {
    case "idle":
    // A failed task is retried, so "click the icon again" recovers it (for example when the
    // first model download needed a user gesture); undo stays available from the panel.
    case "failed":
      return "start";
    case "collecting":
    case "preparing":
    case "translating":
    case "paused":
    case "cancelled":
    case "completed":
      return "undo";
  }
}
