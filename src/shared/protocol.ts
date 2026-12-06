export const PROTOCOL_VERSION = 1 as const;
export const TASK_PORT_NAME = "benyi-task-v1";
export const MAX_SELECTION_CHARACTERS = 8_000;

export type DisplayMode = "original" | "bilingual" | "translation";

export type TaskStatus =
  | "idle"
  | "collecting"
  | "preparing"
  | "translating"
  | "paused"
  | "cancelled"
  | "completed"
  | "failed";

export type TaskIdentity = {
  tabId: number;
  pageId: string;
  taskId: string;
};

export type SegmentInput = {
  segmentId: string;
  sourceText: string;
  contentHash: string;
  sourceLanguage: string;
  targetLanguage: string;
  priority: number;
};

export type TaskProgress = {
  total: number;
  completed: number;
  failed: number;
  skipped: number;
};

export type PanelToPageMessage =
  | { version: 1; type: "PANEL_HELLO"; tabId: number }
  | ({
      version: 1;
      type: "PAGE_COLLECT";
      sourceLanguage: string;
      targetLanguage: string;
      mode: DisplayMode;
    } & TaskIdentity)
  | ({ version: 1; type: "TRANSLATION_RESUME" } & TaskIdentity)
  | ({ version: 1; type: "TRANSLATION_PAUSE" } & TaskIdentity)
  | ({ version: 1; type: "TRANSLATION_CANCEL" } & TaskIdentity)
  | ({ version: 1; type: "PAGE_MODE_SET"; mode: DisplayMode } & TaskIdentity)
  | ({ version: 1; type: "PAGE_UNDO" } & TaskIdentity);

export type PageToPanelMessage =
  | {
      version: 1;
      type: "PAGE_STATE";
      tabId: number;
      pageId: string;
      taskId?: string;
      status: TaskStatus;
      mode: DisplayMode;
      progress: TaskProgress;
      downloadProgress?: number;
      errorCode?: string;
    }
  | ({ version: 1; type: "TASK_PROGRESS"; progress: TaskProgress } & TaskIdentity)
  | ({ version: 1; type: "TASK_STATUS"; status: TaskStatus } & TaskIdentity)
  | ({ version: 1; type: "TASK_ERROR"; errorCode: string } & TaskIdentity);

export type PingMessage = { version: 1; type: "BENYI_PING" };
export type PingResponse = { version: 1; type: "BENYI_PONG"; pageId: string };
export type SelectionTranslateMessage = {
  version: 1;
  type: "SELECTION_TRANSLATE";
  sourceText?: string;
};

export function isPanelToPageMessage(value: unknown): value is PanelToPageMessage {
  if (!isProtocolRecord(value)) return false;

  if (value.type === "PANEL_HELLO") return isSafeTabId(value.tabId);
  if (!hasTaskIdentity(value)) return false;

  switch (value.type) {
    case "PAGE_COLLECT":
      return (
        typeof value.sourceLanguage === "string" &&
        value.sourceLanguage.length <= 35 &&
        typeof value.targetLanguage === "string" &&
        value.targetLanguage.length <= 35 &&
        isDisplayMode(value.mode)
      );
    case "PAGE_MODE_SET":
      return isDisplayMode(value.mode);
    case "TRANSLATION_RESUME":
    case "TRANSLATION_PAUSE":
    case "TRANSLATION_CANCEL":
    case "PAGE_UNDO":
      return true;
    default:
      return false;
  }
}

export function isPageToPanelMessage(value: unknown): value is PageToPanelMessage {
  if (!isProtocolRecord(value)) return false;

  if (value.type === "PAGE_STATE") {
    return (
      isSafeTabId(value.tabId) &&
      typeof value.pageId === "string" &&
      value.pageId.length > 0 &&
      value.pageId.length <= 100 &&
      (value.taskId === undefined ||
        (typeof value.taskId === "string" && value.taskId.length <= 100)) &&
      isTaskStatus(value.status) &&
      isDisplayMode(value.mode) &&
      isTaskProgress(value.progress) &&
      (value.downloadProgress === undefined ||
        (typeof value.downloadProgress === "number" &&
          Number.isFinite(value.downloadProgress) &&
          value.downloadProgress >= 0 &&
          value.downloadProgress <= 1)) &&
      (value.errorCode === undefined ||
        (typeof value.errorCode === "string" && value.errorCode.length <= 100))
    );
  }

  if (!hasTaskIdentity(value)) return false;

  switch (value.type) {
    case "TASK_PROGRESS":
      return isTaskProgress(value.progress);
    case "TASK_STATUS":
      return isTaskStatus(value.status);
    case "TASK_ERROR":
      return typeof value.errorCode === "string" && value.errorCode.length <= 100;
    default:
      return false;
  }
}

export function isPingMessage(value: unknown): value is PingMessage {
  return isProtocolRecord(value) && value.type === "BENYI_PING";
}

export function isSelectionTranslateMessage(value: unknown): value is SelectionTranslateMessage {
  return (
    isProtocolRecord(value) &&
    value.type === "SELECTION_TRANSLATE" &&
    (value.sourceText === undefined ||
      (typeof value.sourceText === "string" &&
        value.sourceText.length <= MAX_SELECTION_CHARACTERS + 1))
  );
}

export function isDisplayMode(value: unknown): value is DisplayMode {
  return value === "original" || value === "bilingual" || value === "translation";
}

function isProtocolRecord(
  value: unknown,
): value is Record<string, unknown> & { version: 1; type: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as Record<string, unknown>).version === PROTOCOL_VERSION &&
    typeof (value as Record<string, unknown>).type === "string"
  );
}

function hasTaskIdentity(
  value: Record<string, unknown>,
): value is Record<string, unknown> & TaskIdentity {
  return (
    isSafeTabId(value.tabId) &&
    typeof value.pageId === "string" &&
    value.pageId.length > 0 &&
    value.pageId.length <= 100 &&
    typeof value.taskId === "string" &&
    value.taskId.length > 0 &&
    value.taskId.length <= 100
  );
}

function isSafeTabId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isTaskStatus(value: unknown): value is TaskStatus {
  return (
    value === "idle" ||
    value === "collecting" ||
    value === "preparing" ||
    value === "translating" ||
    value === "paused" ||
    value === "cancelled" ||
    value === "completed" ||
    value === "failed"
  );
}

function isTaskProgress(value: unknown): value is TaskProgress {
  if (typeof value !== "object" || value === null) return false;
  const progress = value as Record<string, unknown>;
  const hasValidCounts = ["total", "completed", "failed", "skipped"].every(
    (key) =>
      typeof progress[key] === "number" &&
      Number.isSafeInteger(progress[key]) &&
      progress[key] >= 0,
  );
  if (!hasValidCounts) return false;
  return (
    (progress.completed as number) + (progress.failed as number) + (progress.skipped as number) <=
    (progress.total as number)
  );
}
