import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";
import type { PageToPanelMessage } from "../shared/protocol";
import { SEMANTIC_TEXT_SELECTOR } from "./candidates";
import type { PageTranslationEngine } from "./engine";
import { PageTranslationError } from "./engine";
import { TASK_NOTICE_ID } from "./dom";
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
  it("keeps a cancelled task cancelled when model preparation fails afterwards", async () => {
    const { document, view } = setupDom("<p>Hello world.</p>");
    const messages: PageToPanelMessage[] = [];
    let failPrepare: ((error: unknown) => void) | undefined;
    const engine = createFakeEngine({
      prepare: () => new Promise((_resolve, reject) => (failPrepare = reject)),
    });
    const controller = new PageTaskController({
      document,
      view,
      supportedSelector: SEMANTIC_TEXT_SELECTOR,
      engine,
      postToPanel: (message) => messages.push(message),
    });
    controller.setTrustedTabId(1);
    const identity = { tabId: 1, pageId: controller.getPageId(), taskId: "task-cancel" };

    const starting = controller.startTask({
      ...identity,
      sourceLanguage: "en",
      targetLanguage: "zh",
      mode: "bilingual",
    });
    await vi.waitFor(() => expect(failPrepare).toBeDefined());
    controller.cancelTask(identity);
    failPrepare?.(new TypeError("late failure"));
    await starting;

    expect(controller.getStatus()).toBe("cancelled");
    expect(messages.some((message) => message.type === "TASK_ERROR")).toBe(false);
    controller.dispose();
  });

  it("does not fail a newer task when a replaced task's preparation fails", async () => {
    const { document, view } = setupDom("<p>Hello world.</p>");
    let prepareCalls = 0;
    let failFirst: ((error: unknown) => void) | undefined;
    const engine = createFakeEngine({
      prepare: () => {
        prepareCalls += 1;
        if (prepareCalls === 1) return new Promise((_resolve, reject) => (failFirst = reject));
        return Promise.resolve(true);
      },
    });
    const controller = new PageTaskController({
      document,
      view,
      supportedSelector: SEMANTIC_TEXT_SELECTOR,
      engine,
    });
    controller.setTrustedTabId(1);
    const base = {
      tabId: 1,
      pageId: controller.getPageId(),
      sourceLanguage: "en",
      targetLanguage: "zh",
      mode: "bilingual" as const,
    };

    const first = controller.startTask({ ...base, taskId: "task-old" });
    await vi.waitFor(() => expect(failFirst).toBeDefined());
    await controller.startTask({ ...base, taskId: "task-new" });
    failFirst?.(new TypeError("late failure"));
    await first;

    expect(controller.getActiveTaskId()).toBe("task-new");
    expect(controller.getStatus()).toBe("completed");
    controller.dispose();
  });

  it("skips pages already in the target language without re-preparing on mutations", async () => {
    const { document, view, markVisible } = setupDom("<p>Hello world.</p>");
    const messages: PageToPanelMessage[] = [];
    const prepare = vi.fn(async () => false);
    const controller = new PageTaskController({
      document,
      view,
      supportedSelector: SEMANTIC_TEXT_SELECTOR,
      engine: createFakeEngine({ prepare }),
      postToPanel: (message) => messages.push(message),
    });
    controller.setTrustedTabId(1);

    await controller.startTask({
      tabId: 1,
      pageId: controller.getPageId(),
      taskId: "task-zh",
      sourceLanguage: "en",
      targetLanguage: "zh",
      mode: "bilingual",
    });

    expect(controller.getStatus()).toBe("completed");
    expect(controller.acceptsDynamicMutations()).toBe(false);
    const lastState = [...messages].reverse().find((message) => message.type === "PAGE_STATE");
    expect(lastState).toMatchObject({ progress: { total: 1, completed: 0, skipped: 1 } });

    const added = document.createElement("p");
    added.textContent = "Another paragraph.";
    document.body.append(added);
    markVisible(document.body);
    await controller.processDynamicRoots([added]);

    expect(prepare).toHaveBeenCalledTimes(1);
    controller.dispose();
  });

  it("does not re-show the completion notice for mutations without new segments", async () => {
    const { document, view } = setupDom("<p id='p1'>First paragraph.</p><div id='ad'></div>");
    const controller = new PageTaskController({
      document,
      view,
      supportedSelector: SEMANTIC_TEXT_SELECTOR,
      engine: createFakeEngine(),
    });
    controller.setTrustedTabId(1);

    await controller.startTask({
      tabId: 1,
      pageId: controller.getPageId(),
      taskId: "task-notice",
      sourceLanguage: "en",
      targetLanguage: "zh",
      mode: "bilingual",
    });
    expect(controller.getStatus()).toBe("completed");
    document.getElementById(TASK_NOTICE_ID)?.remove();

    const ad = document.getElementById("ad") as HTMLElement;
    ad.append(document.createElement("span"));
    await controller.processDynamicRoots([ad]);

    expect(document.getElementById(TASK_NOTICE_ID)).toBeNull();
    controller.dispose();
  });

  it("ignores pause, cancel and undo requests for a stale task identity", async () => {
    const { document, view } = setupDom("<p>First sentence.</p><p>Second sentence.</p>");
    let release: (() => void) | undefined;
    const engine = createFakeEngine({
      translate: (sourceText) =>
        new Promise((resolve) => (release = () => resolve(`译:${sourceText}`))),
    });
    const controller = new PageTaskController({
      document,
      view,
      supportedSelector: SEMANTIC_TEXT_SELECTOR,
      engine,
    });
    controller.setTrustedTabId(1);
    const identity = { tabId: 1, pageId: controller.getPageId(), taskId: "task-current" };
    const stale = { ...identity, taskId: "task-stale" };

    const starting = controller.startTask({
      ...identity,
      sourceLanguage: "en",
      targetLanguage: "zh",
      mode: "bilingual",
    });
    await vi.waitFor(() => expect(release).toBeDefined());

    controller.pauseTask(stale);
    controller.cancelTask(stale);
    controller.undoPage(true, stale);
    expect(controller.getStatus()).toBe("translating");
    expect(controller.getActiveTaskId()).toBe("task-current");

    controller.pauseTask(identity);
    expect(controller.getStatus()).toBe("paused");
    await starting;
    controller.dispose();
  });

  it("resumes translation even when the engine ignores the abort signal", async () => {
    const { document, view } = setupDom("<p>First sentence.</p><p>Second sentence.</p>");
    let calls = 0;
    const engine = createFakeEngine({
      translate: (sourceText) => {
        calls += 1;
        // The first request never settles and does not react to abort.
        if (calls === 1) return new Promise<string>(() => undefined);
        return Promise.resolve(`译:${sourceText}`);
      },
    });
    const controller = new PageTaskController({
      document,
      view,
      supportedSelector: SEMANTIC_TEXT_SELECTOR,
      engine,
    });
    controller.setTrustedTabId(1);
    const identity = { tabId: 1, pageId: controller.getPageId(), taskId: "task-stuck" };

    const starting = controller.startTask({
      ...identity,
      sourceLanguage: "en",
      targetLanguage: "zh",
      mode: "bilingual",
    });
    await vi.waitFor(() => expect(calls).toBe(1));
    controller.pauseTask(identity);
    await starting;

    await controller.resumeTask(identity);

    expect(controller.getStatus()).toBe("completed");
    expect(document.querySelectorAll("[data-benyi-translation]")).toHaveLength(2);
    controller.dispose();
  });

  it("does not retranslate list items whose hidden text differs from their text content", async () => {
    const { dom, document, view } = setupDom(
      "<ul><li id='item'>Visible item text<span hidden> hidden helper</span></li></ul>",
    );
    // jsdom has no layout, so emulate Chrome: rendered elements skip hidden content in
    // innerText, while detached (unrendered) elements fall back to textContent.
    Object.defineProperty(dom.window.HTMLElement.prototype, "innerText", {
      configurable: true,
      get(this: HTMLElement) {
        if (!this.isConnected) return this.textContent;
        const read = (node: Node): string => {
          if (node.nodeType === 3) return node.textContent ?? "";
          const element = node as HTMLElement;
          if (element.hidden || element.style?.display === "none") return "";
          return Array.from(node.childNodes, read).join("");
        };
        return read(this);
      },
    });
    const translate = vi.fn(async (sourceText: string) => `译:${sourceText}`);
    const controller = new PageTaskController({
      document,
      view,
      supportedSelector: SEMANTIC_TEXT_SELECTOR,
      engine: createFakeEngine({ translate }),
    });
    controller.setTrustedTabId(1);

    await controller.startTask({
      tabId: 1,
      pageId: controller.getPageId(),
      taskId: "task-li",
      sourceLanguage: "en",
      targetLanguage: "zh",
      mode: "bilingual",
    });
    expect(translate).toHaveBeenCalledTimes(1);
    const item = document.getElementById("item") as HTMLElement;
    const translation = item.querySelector("[data-benyi-translation]");
    expect(translation).not.toBeNull();

    await controller.processDynamicRoots([item]);

    expect(translate).toHaveBeenCalledTimes(1);
    expect(item.querySelector("[data-benyi-translation]")).toBe(translation);
    expect(translation?.hasAttribute("style")).toBe(false);
    controller.dispose();
  });

  it("translates content added while the models are still being prepared", async () => {
    const { document, view, markVisible } = setupDom("<p id='p1'>First paragraph.</p>");
    let finishPrepare: (() => void) | undefined;
    const engine = createFakeEngine({
      prepare: () =>
        new Promise<boolean>((resolve) => {
          finishPrepare = () => resolve(true);
        }),
    });
    const controller = new PageTaskController({
      document,
      view,
      supportedSelector: SEMANTIC_TEXT_SELECTOR,
      engine,
    });
    controller.setTrustedTabId(1);

    const starting = controller.startTask({
      tabId: 1,
      pageId: controller.getPageId(),
      taskId: "task-prepare-dynamic",
      sourceLanguage: "en",
      targetLanguage: "zh",
      mode: "bilingual",
    });
    await vi.waitFor(() => expect(finishPrepare).toBeDefined());
    expect(controller.getStatus()).toBe("preparing");
    // The content script must keep recording mutations during a (possibly long) download.
    expect(controller.acceptsDynamicMutations()).toBe(true);

    const added = document.createElement("p");
    added.textContent = "Loaded during the model download.";
    document.body.append(added);
    markVisible(document.body);
    await controller.processDynamicRoots([added]);
    expect(added.nextElementSibling?.hasAttribute("data-benyi-translation")).not.toBe(true);

    finishPrepare?.();
    await starting;
    await vi.waitFor(() => expect(controller.getStatus()).toBe("completed"));

    expect(document.querySelectorAll("[data-benyi-translation]")).toHaveLength(2);
    expect(added.nextElementSibling?.textContent).toBe("译:Loaded during the model download.");
    controller.dispose();
  });

  it("keeps the translator for dynamic content after completion and re-prepares quietly", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { document, view, markVisible } = setupDom("<p>First paragraph.</p>");
      const prepare = vi.fn(async () => true);
      const controller = new PageTaskController({
        document,
        view,
        supportedSelector: SEMANTIC_TEXT_SELECTOR,
        engine: createFakeEngine({ prepare }),
        modelIdleReleaseMs: 1_000,
      });
      controller.setTrustedTabId(1);
      const addParagraph = (text: string): HTMLElement => {
        const element = document.createElement("p");
        element.textContent = text;
        document.body.append(element);
        markVisible(document.body);
        return element;
      };

      await controller.startTask({
        tabId: 1,
        pageId: controller.getPageId(),
        taskId: "task-retain",
        sourceLanguage: "en",
        targetLanguage: "zh",
        mode: "bilingual",
      });
      expect(controller.getStatus()).toBe("completed");
      expect(controller.holdsModels()).toBe(true);

      // New feed items reuse the translator instead of preparing (and detecting) again.
      const first = addParagraph("First dynamic item.");
      const scanning = controller.processDynamicRoots([first]);
      await vi.advanceTimersByTimeAsync(0);
      await scanning;
      expect(prepare).toHaveBeenCalledTimes(1);
      expect(document.querySelectorAll("[data-benyi-translation]")).toHaveLength(2);

      // After the idle period the translator is released ...
      await vi.advanceTimersByTimeAsync(1_000);
      expect(controller.holdsModels()).toBe(false);

      // ... and later content prepares again without running language detection.
      const second = addParagraph("Second dynamic item.");
      const rescanning = controller.processDynamicRoots([second]);
      await vi.advanceTimersByTimeAsync(0);
      await rescanning;

      expect(prepare).toHaveBeenCalledTimes(2);
      expect(prepare).toHaveBeenLastCalledWith(expect.objectContaining({ detectLanguage: false }));
      expect(document.querySelectorAll("[data-benyi-translation]")).toHaveLength(3);
      expect(controller.getStatus()).toBe("completed");
      controller.dispose();
      expect(controller.holdsModels()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("translates a list item's own text without duplicating its nested list", async () => {
    const { document, view } = setupDom(
      "<ul><li id='parent'>Parent item <a href='#'>with link</a><ul><li id='child'>Child item</li></ul></li></ul>",
    );
    const translate = vi.fn(async (sourceText: string) => `译:${sourceText}`);
    const controller = new PageTaskController({
      document,
      view,
      supportedSelector: SEMANTIC_TEXT_SELECTOR,
      engine: createFakeEngine({ translate }),
    });
    controller.setTrustedTabId(1);

    await controller.startTask({
      tabId: 1,
      pageId: controller.getPageId(),
      taskId: "task-nested",
      sourceLanguage: "en",
      targetLanguage: "zh",
      mode: "bilingual",
    });

    expect(translate.mock.calls.map(([text]) => text).sort()).toEqual([
      "Child item",
      "Parent item with link",
    ]);
    const parent = document.getElementById("parent") as HTMLElement;
    const parentTranslation = parent.querySelector(":scope > [data-benyi-translation]");
    expect(parentTranslation?.textContent).toBe("译:Parent item with link");
    // The parent's translation sits with its own text, before the nested list.
    expect(parentTranslation?.nextElementSibling?.tagName).toBe("UL");
    expect(parent.getAttribute("data-benyi-scope")).toBe("own");

    // Rescanning must not see a content change (stable own-text hash) or retranslate.
    await controller.processDynamicRoots([parent]);
    expect(translate).toHaveBeenCalledTimes(2);

    controller.undoPage();
    expect(document.querySelector("[data-benyi-translation]")).toBeNull();
    expect(parent.hasAttribute("data-benyi-scope")).toBe(false);
    expect(parent.hasAttribute("data-benyi-source")).toBe(false);
    controller.dispose();
  });

  it("fails a hung segment after the timeout, replaces the translator and retries it on resume", async () => {
    const { document, view } = setupDom("<p>Hung paragraph.</p><p>Normal paragraph.</p>");
    const prepare = vi.fn(async () => true);
    let hang = true;
    const translate = vi.fn(async (sourceText: string) => {
      // Ignores the abort signal, like a stuck on-device call.
      if (sourceText === "Hung paragraph." && hang) return new Promise<string>(() => undefined);
      return `译:${sourceText}`;
    });
    const controller = new PageTaskController({
      document,
      view,
      supportedSelector: SEMANTIC_TEXT_SELECTOR,
      engine: createFakeEngine({ prepare, translate }),
      segmentTimeoutMs: 20,
    });
    controller.setTrustedTabId(1);
    const identity = { tabId: 1, pageId: controller.getPageId(), taskId: "task-timeout" };

    await controller.startTask({
      ...identity,
      sourceLanguage: "en",
      targetLanguage: "zh",
      mode: "bilingual",
    });

    expect(controller.getStatus()).toBe("completed");
    // The stuck translator was replaced before the rest of the queue continued.
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(prepare).toHaveBeenLastCalledWith(expect.objectContaining({ detectLanguage: false }));
    expect(document.querySelectorAll("[data-benyi-translation]")).toHaveLength(1);

    hang = false;
    await controller.resumeTask(identity);
    expect(controller.getStatus()).toBe("completed");
    expect(document.querySelectorAll("[data-benyi-translation]")).toHaveLength(2);
    controller.dispose();
  });

  it("prepares a new translator when Chrome destroyed the current one mid-task", async () => {
    const { document, view } = setupDom("<p>First paragraph.</p><p>Second paragraph.</p>");
    const prepare = vi.fn(async () => true);
    let lost = true;
    const translate = vi.fn(async (sourceText: string) => {
      if (lost) {
        lost = false;
        throw new DOMException("The translator has been destroyed.", "InvalidStateError");
      }
      return `译:${sourceText}`;
    });
    const controller = new PageTaskController({
      document,
      view,
      supportedSelector: SEMANTIC_TEXT_SELECTOR,
      engine: createFakeEngine({ prepare, translate }),
    });
    controller.setTrustedTabId(1);

    await controller.startTask({
      tabId: 1,
      pageId: controller.getPageId(),
      taskId: "task-lost",
      sourceLanguage: "en",
      targetLanguage: "zh",
      mode: "bilingual",
    });

    expect(prepare).toHaveBeenCalledTimes(2);
    expect(controller.getStatus()).toBe("completed");
    expect(document.querySelectorAll("[data-benyi-translation]")).toHaveLength(2);
    controller.dispose();
  });

  it("stops recovering and reports a failure when the translator keeps getting lost", async () => {
    const { document, view } = setupDom("<p>Only paragraph.</p>");
    const messages: PageToPanelMessage[] = [];
    const prepare = vi.fn(async () => true);
    const controller = new PageTaskController({
      document,
      view,
      supportedSelector: SEMANTIC_TEXT_SELECTOR,
      engine: createFakeEngine({
        prepare,
        translate: async () => {
          throw new DOMException("Destroyed", "InvalidStateError");
        },
      }),
      postToPanel: (message) => messages.push(message),
    });
    controller.setTrustedTabId(1);

    await controller.startTask({
      tabId: 1,
      pageId: controller.getPageId(),
      taskId: "task-lost-forever",
      sourceLanguage: "en",
      targetLanguage: "zh",
      mode: "bilingual",
    });

    expect(controller.getStatus()).toBe("failed");
    expect(prepare).toHaveBeenCalledTimes(3);
    expect(messages.some((message) => message.type === "TASK_ERROR")).toBe(true);
    controller.dispose();
  });

  it("retries a failed task when the toolbar command runs again", async () => {
    const { document, view } = setupDom("<p>Hello world.</p>");
    let needsGesture = true;
    const engine = createFakeEngine({
      prepare: async () => {
        if (needsGesture) throw new DOMException("Needs a user gesture", "NotAllowedError");
        return true;
      },
    });
    const messages: PageToPanelMessage[] = [];
    const controller = new PageTaskController({
      document,
      view,
      supportedSelector: SEMANTIC_TEXT_SELECTOR,
      engine,
      postToPanel: (message) => messages.push(message),
    });
    controller.setTrustedTabId(1);

    await controller.handlePageCommand("translate-page");
    expect(controller.getStatus()).toBe("failed");
    expect([...messages].reverse().find((message) => message.type === "PAGE_STATE")).toMatchObject({
      errorCode: "USER_ACTIVATION_REQUIRED",
    });

    // The failure notice asks the user to click the icon again; that click must retry, not undo.
    needsGesture = false;
    await controller.handlePageCommand("translate-page");
    expect(controller.getStatus()).toBe("completed");
    expect(document.querySelectorAll("[data-benyi-translation]")).toHaveLength(1);
    controller.dispose();
  });

  it("remembers the chosen display mode across undo for the panel and the next task", async () => {
    const { document, view } = setupDom("<p>Hello world.</p>");
    const messages: PageToPanelMessage[] = [];
    const controller = new PageTaskController({
      document,
      view,
      supportedSelector: SEMANTIC_TEXT_SELECTOR,
      engine: createFakeEngine(),
      postToPanel: (message) => messages.push(message),
    });
    controller.setTrustedTabId(1);

    await controller.handlePageCommand("translate-page");
    controller.setDisplayMode("translation");
    controller.undoPage();

    const idleState = [...messages].reverse().find((message) => message.type === "PAGE_STATE");
    expect(idleState).toMatchObject({ status: "idle", mode: "translation" });

    await controller.handlePageCommand("translate-page");
    expect(document.documentElement.getAttribute("data-benyi-mode")).toBe("translation");
    controller.dispose();
  });
});
