import { hashText, isProbablyChinese, shouldSkipText } from "../shared/text";
import { readSourceText } from "./dom";

export const EXCLUDED_SELECTOR = [
  "script",
  "style",
  "noscript",
  "textarea",
  "input",
  "select",
  "option",
  "pre",
  "code",
  "svg",
  "canvas",
  "[contenteditable='true']",
  "[contenteditable='']",
  "[data-benyi-translation]",
  "[data-benyi-root]",
].join(", ");

export type ScannedCandidate = {
  element: HTMLElement;
  sourceText: string;
  contentHash: string;
  priority: number;
};

export type ViewportTracker = {
  observe(element: HTMLElement): void;
  unobserve(element: HTMLElement): void;
  isVisible(element: HTMLElement): boolean;
  disconnect(): void;
};

export function createViewportTracker(view: Window): ViewportTracker {
  const visible = new Set<HTMLElement>();
  const ObserverConstructor = (
    view as Window & { IntersectionObserver?: typeof IntersectionObserver }
  ).IntersectionObserver;

  if (typeof ObserverConstructor !== "function") {
    return {
      observe() {},
      unobserve() {},
      isVisible(element) {
        return getViewportBand(element, view) === 0;
      },
      disconnect() {
        visible.clear();
      },
    };
  }

  const observer = new ObserverConstructor(
    (entries) => {
      for (const entry of entries) {
        const element = entry.target as HTMLElement;
        if (entry.isIntersecting) visible.add(element);
        else visible.delete(element);
      }
    },
    { rootMargin: "150px 0px" },
  );

  return {
    observe(element) {
      observer.observe(element);
    },
    unobserve(element) {
      visible.delete(element);
      observer.unobserve(element);
    },
    isVisible(element) {
      return visible.has(element);
    },
    disconnect() {
      visible.clear();
      observer.disconnect();
    },
  };
}

export async function scanDocumentCandidates(
  document: Document,
  view: Window,
  supportedSelector: string,
  yieldFn: () => Promise<void> = () => yieldToMainThread(view),
): Promise<ScannedCandidate[]> {
  const elements = Array.from(document.querySelectorAll<HTMLElement>(supportedSelector));
  return measureCandidates(elements, view, supportedSelector, yieldFn);
}

export async function scanRootCandidates(
  roots: Iterable<Node>,
  view: Window,
  supportedSelector: string,
  yieldFn: () => Promise<void> = () => yieldToMainThread(view),
): Promise<ScannedCandidate[]> {
  const unique = new Set<HTMLElement>();
  for (const root of roots) {
    const base = root.nodeType === 1 ? (root as HTMLElement) : root.parentElement;
    if (!base || !base.isConnected) continue;
    const ancestorMatch = base.closest<HTMLElement>(supportedSelector);
    if (ancestorMatch) unique.add(ancestorMatch);
    for (const descendant of base.querySelectorAll<HTMLElement>(supportedSelector)) {
      unique.add(descendant);
    }
  }
  return measureCandidates(Array.from(unique), view, supportedSelector, yieldFn);
}

async function measureCandidates(
  elements: HTMLElement[],
  view: Window,
  supportedSelector: string,
  yieldFn: () => Promise<void>,
): Promise<ScannedCandidate[]> {
  const candidates: ScannedCandidate[] = [];

  for (let index = 0; index < elements.length; index += 1) {
    const element = elements[index];
    if (!element || !isReadableElement(element, view, supportedSelector)) continue;

    const sourceText = readSourceText(element);
    if (shouldSkipText(sourceText) || isProbablyChinese(sourceText)) continue;

    candidates.push({
      element,
      sourceText,
      contentHash: hashText(sourceText),
      priority: getViewportBand(element, view) * 1_000_000 + index,
    });

    if (index > 0 && index % 100 === 0) await yieldFn();
  }

  return candidates;
}

export function isReadableElement(
  element: HTMLElement,
  view: Window,
  supportedSelector: string,
): boolean {
  if (!element.isConnected) return false;
  if (element.closest(EXCLUDED_SELECTOR)) return false;
  if (element.querySelector(supportedSelector)) return false;
  if (element.hidden || element.getAttribute("aria-hidden") === "true") return false;
  if (typeof element.getClientRects === "function" && element.getClientRects().length === 0) {
    return false;
  }
  const style = view.getComputedStyle(element);
  return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0";
}

export function getViewportBand(element: HTMLElement, view: Window): number {
  const rect = element.getBoundingClientRect();
  const viewportHeight = view.innerHeight;
  if (rect.bottom >= 0 && rect.top <= viewportHeight) return 0;
  if (rect.bottom >= -viewportHeight && rect.top <= viewportHeight * 2) return 1;
  return 2;
}

export function isExtensionNode(node: Node): boolean {
  const element = node.nodeType === 1 ? (node as Element) : node.parentElement;
  return Boolean(element?.closest("[data-benyi-translation], [data-benyi-root]"));
}

function yieldToMainThread(view: Window): Promise<void> {
  return new Promise((resolve) => view.setTimeout(resolve, 0));
}
