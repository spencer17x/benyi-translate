import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";
import {
  createSelectionUi,
  initializeSelectionTranslation,
  MAX_SELECTION_CHARACTERS,
  positionPopover,
  validateSelectionText,
} from "./selection";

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

  it("keeps the popover open when scrolling inside the card and closes it on page scroll", async () => {
    const dom = new JSDOM("<!doctype html><body><p>Source</p></body>");
    const document = dom.window.document;
    const view = dom.window as unknown as Window;
    const controller = initializeSelectionTranslation(document, view);

    await controller.translate("   ");
    const host = document.querySelector<HTMLElement>("[data-benyi-root='selection']");
    expect(host).not.toBeNull();
    expect(host?.hidden).toBe(false);

    const internalScroll = new dom.window.Event("scroll", { bubbles: false, composed: true });
    Object.defineProperty(internalScroll, "composedPath", { value: () => [host] });
    host?.dispatchEvent(internalScroll);
    expect(host?.hidden).toBe(false);

    document.dispatchEvent(new dom.window.Event("scroll", { bubbles: false }));
    expect(host?.hidden).toBe(true);

    controller.dispose();
    expect(document.querySelector("[data-benyi-root='selection']")).toBeNull();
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
});
