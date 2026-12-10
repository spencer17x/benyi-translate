import { normalizeText } from "../shared/text";
import type { DisplayMode, TaskProgress, TaskStatus } from "../shared/protocol";
import {
  DEFAULT_DARK_TRANSLATION_COLOR,
  DEFAULT_TRANSLATION_COLOR,
  normalizeTranslationColor,
} from "../shared/preferences";

export const STYLE_ID = "benyi-translation-style";
export const SOURCE_ATTRIBUTE = "data-benyi-source";
export const MODE_ATTRIBUTE = "data-benyi-mode";
export const TASK_NOTICE_ID = "benyi-task-notice";

const noticeTargets = new WeakMap<HTMLElement, HTMLElement>();

export function readSourceText(element: HTMLElement): string {
  const translations = Array.from(
    element.querySelectorAll<HTMLElement>("[data-benyi-translation]"),
  );
  if (translations.length === 0) return normalizeText(readRenderedText(element));
  // Without innerText (non-rendering environments) hiding has no effect; skip the nodes instead.
  if (typeof element.innerText !== "string") {
    return normalizeText(textContentWithoutTranslations(element));
  }

  // Read the live element with nested translations hidden rather than a detached clone: a clone
  // is not rendered, so its innerText would include hidden text and change the content hash.
  // Inline style changes are not observed by the page mutation observer (no attribute filter).
  const previous = translations.map((node) => ({
    node,
    value: node.style.getPropertyValue("display"),
    priority: node.style.getPropertyPriority("display"),
  }));
  for (const { node } of previous) node.style.setProperty("display", "none", "important");
  try {
    return normalizeText(readRenderedText(element));
  } finally {
    for (const { node, value, priority } of previous) {
      if (value) node.style.setProperty("display", value, priority);
      else node.style.removeProperty("display");
      if (!node.getAttribute("style")) node.removeAttribute("style");
    }
  }
}

function readRenderedText(element: HTMLElement): string {
  return element.innerText ?? element.textContent ?? "";
}

function textContentWithoutTranslations(node: Node): string {
  if (node.nodeType === 3) return node.textContent ?? "";
  if (node.nodeType === 1 && (node as HTMLElement).dataset.benyiTranslation !== undefined)
    return "";
  return Array.from(node.childNodes, textContentWithoutTranslations).join("");
}

export function renderTranslationNode(
  document: Document,
  sourceElement: HTMLElement,
  segmentId: string,
  translatedText: string,
): HTMLElement {
  ensureTranslationStyle(document);
  const translation = document.createElement("div");
  translation.dataset.benyiTranslation = "true";
  translation.dataset.benyiSegment = segmentId;
  translation.className = "benyi-translation";
  translation.setAttribute("role", "note");
  translation.setAttribute("aria-label", "本译译文");
  translation.textContent = translatedText;
  sourceElement.setAttribute(SOURCE_ATTRIBUTE, segmentId);
  if (sourceElement.tagName === "LI") {
    sourceElement.append(translation);
  } else {
    sourceElement.insertAdjacentElement("afterend", translation);
  }
  return translation;
}

export function applyDisplayMode(document: Document, mode: DisplayMode): void {
  ensureTranslationStyle(document);
  document.documentElement.setAttribute(MODE_ATTRIBUTE, mode);
}

export function applyTranslationColor(document: Document, color: string | undefined): void {
  const normalizedColor = normalizeTranslationColor(color);
  document.getElementById(STYLE_ID)?.remove();
  ensureTranslationStyle(document, normalizedColor);
}

export function clearTranslationUi(document: Document): void {
  document
    .querySelectorAll<HTMLElement>("[data-benyi-translation]")
    .forEach((node) => node.remove());
  document.querySelectorAll<HTMLElement>("[data-benyi-source]").forEach((node) => {
    node.removeAttribute(SOURCE_ATTRIBUTE);
  });
  document.documentElement.removeAttribute(MODE_ATTRIBUTE);
  document.getElementById(STYLE_ID)?.remove();
  document.getElementById(TASK_NOTICE_ID)?.remove();
}

export function renderTaskNotice(
  document: Document,
  status: TaskStatus,
  progress: TaskProgress,
  detail?: { downloadProgress?: number; errorMessage?: string },
): HTMLElement | undefined {
  if (status === "idle") {
    document.getElementById(TASK_NOTICE_ID)?.remove();
    return undefined;
  }

  let host = document.getElementById(TASK_NOTICE_ID);
  if (!host) {
    host = document.createElement("div");
    host.id = TASK_NOTICE_ID;
    host.dataset.benyiRoot = "task-notice";
    const shadow = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = `
      :host { all: initial; color-scheme: light dark; }
      .notice {
        position: fixed;
        right: 18px;
        bottom: 18px;
        z-index: 2147483646;
        box-sizing: border-box;
        max-width: min(320px, calc(100vw - 36px));
        padding: 10px 14px;
        border: 1px solid rgba(44, 92, 61, 0.18);
        border-radius: 13px;
        background: rgba(250, 253, 251, 0.96);
        color: #21452d;
        box-shadow: 0 10px 32px rgba(26, 67, 41, 0.18);
        font: 650 13px/1.45 Inter, ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        backdrop-filter: blur(14px);
      }
      .notice[data-tone="success"] { border-color: rgba(40, 122, 73, 0.32); color: #216b3e; }
      .notice[data-tone="error"] { border-color: rgba(163, 60, 56, 0.28); color: #9a3532; }
      @media (prefers-color-scheme: dark) {
        .notice { border-color: rgba(183, 216, 193, 0.18); background: rgba(27, 35, 30, 0.96); color: #dcebe0; }
        .notice[data-tone="success"] { color: #78d394; }
        .notice[data-tone="error"] { color: #f0a09b; }
      }
    `;
    const notice = document.createElement("div");
    notice.className = "notice";
    notice.setAttribute("role", "status");
    notice.setAttribute("aria-live", "polite");
    shadow.append(style, notice);
    noticeTargets.set(host, notice);
    (document.body ?? document.documentElement).append(host);
  }

  const target = noticeTargets.get(host);
  if (target) updateTaskNotice(target, status, progress, detail);
  return host;
}

function updateTaskNotice(
  target: HTMLElement,
  status: TaskStatus,
  progress: TaskProgress,
  detail?: { downloadProgress?: number; errorMessage?: string },
): void {
  target.textContent = taskNoticeText(status, progress, detail);
  target.dataset.tone =
    status === "completed" ? "success" : status === "failed" ? "error" : "active";
}

export function taskNoticeText(
  status: TaskStatus,
  progress: TaskProgress,
  detail?: { downloadProgress?: number; errorMessage?: string },
): string {
  const handled = progress.completed + progress.failed + progress.skipped;
  if (status === "preparing" && typeof detail?.downloadProgress === "number") {
    const percent = Math.round(Math.min(Math.max(detail.downloadProgress, 0), 1) * 100);
    return `本译正在下载本地语言资源 ${percent}%`;
  }
  if (status === "failed" && detail?.errorMessage) {
    return detail.errorMessage;
  }
  return status === "collecting" || status === "preparing"
    ? "本译正在准备本地翻译…"
    : status === "translating"
      ? progress.total > 0
        ? `本译正在翻译 ${handled} / ${progress.total}`
        : "本译正在翻译当前页面…"
      : status === "paused"
        ? "本译翻译已暂停"
        : status === "cancelled"
          ? "本译翻译已取消"
          : status === "completed"
            ? "本译翻译完成"
            : "本译翻译未完成，请重试";
}

export function ensureTranslationStyle(document: Document, customColor?: string): void {
  if (document.getElementById(STYLE_ID)) return;
  const lightColor = customColor ?? DEFAULT_TRANSLATION_COLOR;
  const darkColor = customColor ?? DEFAULT_DARK_TRANSLATION_COLOR;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  // Marks the style as extension-owned so the mutation observer ignores its insertion.
  style.dataset.benyiRoot = "style";
  style.textContent = `
    [data-benyi-translation] {
      display: block !important;
      margin-block: 0.45em 0.8em !important;
      padding: 0 !important;
      border: 0 !important;
      background: transparent !important;
      color: ${lightColor} !important;
      font: inherit !important;
      font-size: 0.96em !important;
      font-style: normal !important;
      font-weight: 450 !important;
      line-height: 1.65 !important;
      letter-spacing: normal !important;
      text-align: inherit !important;
      white-space: pre-wrap !important;
    }
    html[data-benyi-mode="original"] [data-benyi-translation] { display: none !important; }
    html[data-benyi-mode="translation"] [data-benyi-source]:not(li) { display: none !important; }
    html[data-benyi-mode="translation"] li[data-benyi-source] { font-size: 0 !important; line-height: 0 !important; }
    html[data-benyi-mode="translation"] li[data-benyi-source] > :not([data-benyi-translation]) { display: none !important; }
    html[data-benyi-mode="translation"] li[data-benyi-source] > [data-benyi-translation] { font-size: 1rem !important; line-height: 1.65 !important; }
    @media (prefers-color-scheme: dark) {
      [data-benyi-translation] { color: ${darkColor} !important; }
    }
  `;
  (document.head ?? document.documentElement).append(style);
}
