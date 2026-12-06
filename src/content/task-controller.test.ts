import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";
import type { PageToPanelMessage } from "../shared/protocol";
import { SEMANTIC_TEXT_SELECTOR } from "./candidates";
import type { PageTranslationEngine } from "./engine";
import { PageTranslationError } from "./engine";
import { PageTaskController } from "./task-controller";

function setupDom(html: string) {
  const dom = new JSDOM(`<!doctype html><html lang="en"><body>${html}</body></html>`);
  const document = dom.window.document;
  const view = dom.window as unknown as Window;

  const markVisible = (root: ParentNode = document) => {
    for (const element of root.querySelectorAll<HTMLElement>("*")) {
      Object.defineProperty(element, "getClientRects", {
        configurable: true,
        value: () => ({ length: 1 }),
      });
      Object.defineProperty(element, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ top: 10, bottom: 40, left: 0, right: 200, width: 200, height: 30 }),
      });
    }
  };
  markVisible();

  return { dom, document, view, markVisible };
}

function createFakeEngine(options?: {
  prepare?: PageTranslationEngine["prepare"];
  translate?: PageTranslationEngine["translate"];
}): PageTranslationEngine {
  let ready = false;
  return {
    hasTranslator: () => ready,
    async prepare(input) {
      if (options?.prepare) {
        const approved = await options.prepare(input);
        ready = approved;
        return approved;
      }
      ready = true;
      return true;
    },
    async translate(sourceText, signal) {
      if (options?.translate) return options.translate(sourceText, signal);
      return `译:${sourceText}`;
    },
    destroy() {
      ready = false;
    },
  };
}

describe("PageTaskController", () => {
  it("translates segments, supports pause and resume without undoing completed work", async () => {
    const { document, view } = setupDom(
      "<p id='p1'>First sentence.</p><p id='p2'>Second sentence.</p>",
    );
    const messages: PageToPanelMessage[] = [];
    let releaseSecond: (() => void) | undefined;
    let callCount = 0;

    const engine = createFakeEngine({
      async translate(sourceText, signal) {
        callCount += 1;
        if (callCount === 1) return `译:${sourceText}`;
        if (callCount === 2) {
          return await new Promise<string>((resolve, reject) => {
            signal.addEventListener("abort", () =>
              reject(new DOMException("Aborted", "AbortError")),
            );
            releaseSecond = () => resolve(`译:${sourceText}`);
          });
        }
        return `译:${sourceText}`;
      },
    });

    const controller = new PageTaskController({
      document,
      view,
      supportedSelector: SEMANTIC_TEXT_SELECTOR,
      engine,
      postToPanel: (message) => messages.push(message),
    });
    controller.setTrustedTabId(1);

    const taskId = "task-1";
    const startPromise = controller.startTask({
      tabId: 1,
      pageId: controller.getPageId(),
      taskId,
      sourceLanguage: "en",
      targetLanguage: "zh",
      mode: "bilingual",
    });

    // Wait until the second segment is in-flight, then pause.
    await vi.waitFor(() => expect(releaseSecond).toBeDefined());
    controller.pauseTask({ tabId: 1, pageId: controller.getPageId(), taskId });
    await startPromise;

    expect(controller.getStatus()).toBe("paused");
    expect(document.querySelectorAll("[data-benyi-translation]")).toHaveLength(1);

    // Resuming should keep the first translation and finish the second.
    await controller.resumeTask({ tabId: 1, pageId: controller.getPageId(), taskId });

    expect(controller.getStatus()).toBe("completed");
    expect(document.querySelectorAll("[data-benyi-translation]")).toHaveLength(2);
    controller.dispose();
  });

  it("does not infinite-loop when a segment is disconnected or mutated mid-translation", async () => {
    const { document, view } = setupDom(
      "<p id='removed'>Will be removed.</p><p id='changed'>Initial text.</p>",
    );
    const removed = document.getElementById("removed") as HTMLElement;
    const changed = document.getElementById("changed") as HTMLElement;
    const calls: string[] = [];

    const engine = createFakeEngine({
      async translate(sourceText) {
        calls.push(sourceText);
        if (sourceText === "Will be removed.") removed.remove();
        if (sourceText === "Initial text.") changed.textContent = "Updated text.";
        return `译:${sourceText}`;
      },
    });

    const controller = new PageTaskController({
      document,
      view,
      supportedSelector: SEMANTIC_TEXT_SELECTOR,
      engine,
    });
    controller.setTrustedTabId(1);

    await controller.startTask({
      tabId: 1,
      pageId: controller.getPageId(),
      taskId: "task-2",
      sourceLanguage: "en",
      targetLanguage: "zh",
      mode: "bilingual",
    });

    expect(controller.getStatus()).toBe("completed");
    expect(calls).toEqual(["Will be removed.", "Initial text.", "Updated text."]);
    expect(document.querySelectorAll("[data-benyi-translation]")).toHaveLength(1);
    expect(document.querySelector("[data-benyi-translation]")?.textContent).toBe(
      "译:Updated text.",
    );
    controller.dispose();
  });

  it("preserves exact errorCode on failed PAGE_STATE messages", async () => {
    const { document, view } = setupDom("<p>Hello world.</p>");
    const messages: PageToPanelMessage[] = [];
    const engine = createFakeEngine({
      async prepare() {
        throw new PageTranslationError("SOURCE_LANGUAGE_UNSUPPORTED");
      },
    });

    const controller = new PageTaskController({
      document,
      view,
      supportedSelector: SEMANTIC_TEXT_SELECTOR,
      engine,
      postToPanel: (message) => messages.push(message),
    });
    controller.setTrustedTabId(1);

    await controller.startTask({
      tabId: 1,
      pageId: controller.getPageId(),
      taskId: "task-3",
      sourceLanguage: "en",
      targetLanguage: "zh",
      mode: "bilingual",
    });

    const lastState = [...messages].reverse().find((message) => message.type === "PAGE_STATE");
    expect(lastState).toMatchObject({
      type: "PAGE_STATE",
      status: "failed",
      errorCode: "SOURCE_LANGUAGE_UNSUPPORTED",
    });
    controller.dispose();
  });

  it("translates dynamically added nodes incrementally and invalidates cleanly on navigation", async () => {
    const { document, view, markVisible } = setupDom("<p id='p1'>First paragraph.</p>");
    const engine = createFakeEngine();
    const controller = new PageTaskController({
      document,
      view,
      supportedSelector: SEMANTIC_TEXT_SELECTOR,
      engine,
    });
    controller.setTrustedTabId(1);

    await controller.startTask({
      tabId: 1,
      pageId: controller.getPageId(),
      taskId: "task-4",
      sourceLanguage: "en",
      targetLanguage: "zh",
      mode: "bilingual",
    });
    expect(document.querySelectorAll("[data-benyi-translation]")).toHaveLength(1);

    const added = document.createElement("p");
    added.textContent = "Dynamic paragraph.";
    document.body.append(added);
    markVisible(document.body);

    await controller.processDynamicRoots([added]);
    expect(document.querySelectorAll("[data-benyi-translation]")).toHaveLength(2);

    const previousPageId = controller.getPageId();
    controller.invalidateForNavigation();
    expect(controller.getPageId()).not.toBe(previousPageId);
    expect(controller.getStatus()).toBe("idle");
    expect(document.querySelectorAll("[data-benyi-translation]")).toHaveLength(0);
    controller.dispose();
  });
});
