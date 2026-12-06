import type { TaskStatus } from "../shared/protocol";

export function acceptsDynamicContent(status: TaskStatus): boolean {
  return status === "translating" || status === "completed";
}

export type TranslationToggleAction = "start" | "undo";

export function translationToggleAction(status: TaskStatus): TranslationToggleAction {
  switch (status) {
    case "idle":
      return "start";
    case "collecting":
    case "preparing":
    case "translating":
    case "paused":
    case "cancelled":
    case "completed":
    case "failed":
      return "undo";
  }
}
