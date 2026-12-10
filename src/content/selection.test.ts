import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";
import {
  createSelectionUi,
  initializeSelectionTranslation,
  MAX_SELECTION_CHARACTERS,
  positionPopover,
  validateSelectionText,
} from "./selection";
import { InferenceScheduler } from "../translation/scheduler";

describe("selection translation", () => {
  it("accepts and normalizes readable English text", () => {
    expect(validateSelectionText("  Hello\n  world  ")).toEqual({
      ok: true,
      text: "Hello world",
    });
  });

  it("rejects empty, Chinese, and oversized selections", () => {
    expect(validateSelectionText("  …  ")).toMatchObject({ ok: false, issue: "empty" });
    expect(validateSelectionText("这是一段中文")).toMatchObject({
      ok: false,
      issue: "already-chinese",
    });
    expect(validateSelectionText("a".repeat(MAX_SELECTION_CHARACTERS + 1))).toMatchObject({
      ok: false,
      issue: "too-long",
    });
  });

  it("keeps the popover inside the viewport and flips it above when needed", () => {
    expect(
      positionPopover(
        { left: 290, right: 310, top: 170, bottom: 190, width: 20 },
        120,
        80,
        320,
        220,
      ),
    ).toEqual({ left: 192, top: 80 });
  });

  it("renders selected text and translated output without parsing HTML", () => {
    const dom = new JSDOM("<!doctype html><body><p>Source</p></body>");
    const document = dom.window.document;
    const ui = createSelectionUi(document, dom.window as unknown as Window, "open");
    const maliciousText = '<img src=x onerror="alert(1)">译文';

    ui.showLoading("Selected source", new dom.window.DOMRect(20, 20, 100, 24), "翻译中");
    ui.showResult(maliciousText);

    expect(ui.host.shadowRoot?.querySelector(".source")?.textContent).toBe("Selected source");
    expect(ui.host.shadowRoot?.querySelector(".result")?.textContent).toBe(maliciousText);
    expect(ui.host.shadowRoot?.querySelector("img")).toBeNull();
  });

  it("keeps an open card on page scroll but hides the floating trigger", async () => {
    const dom = new JSDOM("<!doctype html><body><p id='source'>Source text</p></body>");
    const document = dom.window.document;
    const view = dom.window as unknown as Window;
    stubRangeRects(dom);
    const controller = initializeSelectionTranslation(document, view);
    const host = document.querySelector<HTMLElement>("[data-benyi-root='selection']");

    await controller.translate("   ");
    expect(host?.hidden).toBe(false);

    const internalScroll = new dom.window.Event("scroll", { bubbles: false, composed: true });
    Object.defineProperty(internalScroll, "composedPath", { value: () => [host] });
    host?.dispatchEvent(internalScroll);
    expect(host?.hidden).toBe(false);

    // The card is fixed in the viewport, so a page scroll must not close it.
    document.dispatchEvent(new dom.window.Event("scroll", { bubbles: false }));
    expect(host?.hidden).toBe(false);

    // Close the card, then show only the trigger: a page scroll hides it.
    document.body.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true }));
    selectText(dom, document.getElementById("source") as HTMLElement);
    document.dispatchEvent(new dom.window.Event("pointerup"));
    await vi.waitFor(() => expect(host?.hidden).toBe(false));
    document.dispatchEvent(new dom.window.Event("scroll", { bubbles: false }));
    expect(host?.hidden).toBe(true);

    controller.dispose();
    expect(document.querySelector("[data-benyi-root='selection']")).toBeNull();
  });

  it("does not show the trigger for selections inside editable regions", async () => {
    const dom = new JSDOM(
      "<!doctype html><body><div id='editor' contenteditable='true'>Draft text</div></body>",
    );
    const document = dom.window.document;
    stubRangeRects(dom);
    const controller = initializeSelectionTranslation(document, dom.window as unknown as Window);
    const host = document.querySelector<HTMLElement>("[data-benyi-root='selection']");

    selectText(dom, document.getElementById("editor") as HTMLElement);
    document.dispatchEvent(new dom.window.Event("pointerup"));
    await new Promise((resolve) => dom.window.setTimeout(resolve, 5));

    expect(host?.hidden).toBe(true);
    controller.dispose();
  });

  it("keeps selection translation usable after a back/forward cache pagehide", async () => {
    const dom = new JSDOM("<!doctype html><body><p>Source</p></body>");
    const document = dom.window.document;
    const view = dom.window as unknown as Window;
    const destroyTranslator = vi.fn();
    const create = vi.fn(async () => ({
      translate: vi.fn(async (input: string) => `译:${input}`),
      destroy: destroyTranslator,
    }));
    const runtime = globalThis as unknown as { Translator?: unknown };
    const previousTranslator = runtime.Translator;
    runtime.Translator = { availability: vi.fn(async () => "available"), create };

    try {
      const controller = initializeSelectionTranslation(document, view);
      await controller.translate("Hello world");
      const host = document.querySelector<HTMLElement>("[data-benyi-root='selection']");
      expect(host?.hidden).toBe(false);

      view.dispatchEvent(new dom.window.Event("pagehide"));
      expect(host?.hidden).toBe(true);
      expect(destroyTranslator).toHaveBeenCalledTimes(1);

      // After restoration the same instance must still render translations.
      await controller.translate("Hello again");
      expect(document.querySelector("[data-benyi-root='selection']")).toBe(host);
      expect(host?.hidden).toBe(false);
      expect(create).toHaveBeenCalledTimes(2);

      controller.dispose();
      expect(document.querySelector("[data-benyi-root='selection']")).toBeNull();
    } finally {
      runtime.Translator = previousTranslator;
    }
  });

  it("reuses the translator after the popover closes and translates again", async () => {
    const { dom, document, view, readCard } = setupSelectionDom();
    const runtime = installChromeLikeTranslator();

    try {
      const controller = initializeSelectionTranslation(document, view);
      await controller.translate("Hello world");
      expect(readCard().result).toBe("译:Hello world");

      // A right-click elsewhere closes the popover before the context menu translates again.
      document.body.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true }));
      await controller.translate("Second selection");

      expect(readCard()).toMatchObject({
        result: "译:Second selection",
        status: expect.any(String),
      });
      expect(readCard().status).not.toBe("正在翻译选中文本…");
      expect(runtime.create).toHaveBeenCalledTimes(1);
      controller.dispose();
    } finally {
      runtime.restore();
    }
  });

  it("shows an error instead of hanging when the translator is destroyed unexpectedly", async () => {
    const { document, view, readCard } = setupSelectionDom();
    const runtime = installChromeLikeTranslator();

    try {
      const controller = initializeSelectionTranslation(document, view);
      await controller.translate("Hello world");
      runtime.destroyAll();

      await controller.translate("After destroy");
      expect(readCard().status).toBe("翻译未完成");

      await controller.translate("Retry text");
      expect(readCard().result).toBe("译:Retry text");
      expect(runtime.create).toHaveBeenCalledTimes(2);
      controller.dispose();
    } finally {
      runtime.restore();
    }
  });

  it("waits for the page's running inference instead of translating concurrently", async () => {
    const { document, view, readCard } = setupSelectionDom();
    const runtime = installChromeLikeTranslator();
    const scheduler = new InferenceScheduler();
    let releasePageSegment: (() => void) | undefined;
    const pageSegment = scheduler.run(
      () => new Promise<void>((resolve) => (releasePageSegment = resolve)),
      { priority: "background" },
    );

    try {
      const controller = initializeSelectionTranslation(document, view, { scheduler });
      const translating = controller.translate("Hello world");
      await vi.waitFor(() => expect(scheduler.pending).toBe(1));
      expect(readCard().result).toBe("");

      releasePageSegment?.();
      await pageSegment;
      await translating;
      expect(readCard().result).toBe("译:Hello world");
      controller.dispose();
    } finally {
      runtime.restore();
    }
  });
});

function setupSelectionDom() {
  const dom = new JSDOM("<!doctype html><body><p>Source</p></body>");
  const document = dom.window.document;
  const view = dom.window as unknown as Window;
  // The popover uses a closed shadow root; open it so the test can read what the user sees.
  const attachShadow = dom.window.Element.prototype.attachShadow;
  dom.window.Element.prototype.attachShadow = function (init: ShadowRootInit) {
    return attachShadow.call(this, { ...init, mode: "open" });
  };
  const readCard = () => {
    const root = document.querySelector<HTMLElement>("[data-benyi-root='selection']")?.shadowRoot;
    return {
      status: root?.querySelector(".status")?.textContent ?? "",
      result: root?.querySelector(".result")?.textContent ?? "",
    };
  };
  return { dom, document, view, readCard };
}

/** Mimics Chrome: aborting the signal passed to create() destroys the created translator. */
function installChromeLikeTranslator() {
  const live = new Set<{ destroyed: boolean }>();
  const create = vi.fn(async (options?: { signal?: AbortSignal }) => {
    const state = { destroyed: false };
    live.add(state);
    options?.signal?.addEventListener("abort", () => (state.destroyed = true));
    return {
      translate: vi.fn(async (input: string) => {
        if (state.destroyed) throw new DOMException("The translator was destroyed", "AbortError");
        return `译:${input}`;
      }),
      destroy: () => (state.destroyed = true),
    };
  });
  const runtime = globalThis as unknown as { Translator?: unknown };
  const previous = runtime.Translator;
  runtime.Translator = { availability: vi.fn(async () => "available"), create };
  return {
    create,
    destroyAll() {
      for (const state of live) state.destroyed = true;
    },
    restore() {
      runtime.Translator = previous;
    },
  };
}

function stubRangeRects(dom: JSDOM): void {
  const rect = new dom.window.DOMRect(20, 20, 100, 20);
  Object.defineProperty(dom.window.Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => rect,
  });
  Object.defineProperty(dom.window.Range.prototype, "getClientRects", {
    configurable: true,
    value: () => ({ length: 1, item: () => rect }),
  });
}

function selectText(dom: JSDOM, element: HTMLElement): void {
  const range = dom.window.document.createRange();
  range.selectNodeContents(element);
  const selection = dom.window.document.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}
