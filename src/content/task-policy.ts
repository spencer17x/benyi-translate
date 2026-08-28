import type { TaskStatus } from "../shared/protocol";

export function acceptsDynamicContent(status: TaskStatus): boolean {
  return status === "translating" || status === "completed";
}

export type TranslationToggleAction = "start" | "cancel";

export function translationToggleAction(status: TaskStatus): TranslationToggleAction {
  switch (status) {
    case "collecting":
    case "preparing":
    case "translating":
    case "paused":
      return "cancel";
    case "idle":
    case "cancelled":
    case "completed":
    case "failed":
      return "start";
  }
}
