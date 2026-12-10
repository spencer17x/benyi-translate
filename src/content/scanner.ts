import { hashText, isProbablyChinese, shouldSkipText } from "../shared/text";
import { readOwnSourceText, readSourceText } from "./dom";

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
    if (index > 0 && index % 100 === 0) await yieldFn();
    const element = elements[index];
    if (!element || !isReadableElement(element, view, supportedSelector)) continue;

    const sourceText = readCandidateText(element, supportedSelector);
    if (shouldSkipText(sourceText) || isProbablyChinese(sourceText)) continue;

    candidates.push({
      element,
      sourceText,
      contentHash: hashText(sourceText),
      priority: getViewportBand(element, view) * 1_000_000 + index,
    });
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
  if (element.hidden || element.getAttribute("aria-hidden") === "true") return false;
  if (typeof element.getClientRects === "function" && element.getClientRects().length === 0) {
    return false;
  }
  const style = view.getComputedStyle(element);
  return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0";
}

/**
 * Reads a candidate's translatable text. A candidate that contains other candidates (for example
 * a list item with a nested list) contributes only its own text, so nested items are neither
 * lost nor translated twice. Scanning and result validation must both use this function so their
 * content hashes agree.
 */
export function readCandidateText(element: HTMLElement, supportedSelector: string): string {
  return element.querySelector(supportedSelector)
    ? readOwnSourceText(element, supportedSelector)
    : readSourceText(element);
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
