import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import {
  applyDisplayMode,
  applyTranslationColor,
  clearTranslationUi,
  MODE_ATTRIBUTE,
  readOwnSourceText,
  readSourceText,
  renderTaskNotice,
  renderTranslationNode,
  SCOPE_ATTRIBUTE,
  SOURCE_ATTRIBUTE,
  STYLE_ID,
  taskNoticeText,
  TASK_NOTICE_ID,
} from "./dom";

describe("safe translation rendering", () => {
  it("writes translated output as text and never parses its HTML", () => {
    const dom = new JSDOM("<!doctype html><p id='source'>Original</p>");
    const source = dom.window.document.getElementById("source") as HTMLElement;
    const maliciousText = '<img src=x onerror="alert(1)">译文';

    const translation = renderTranslationNode(
      dom.window.document,
      source,
      "segment-1",
      maliciousText,
    );

    expect(translation.textContent).toBe(maliciousText);
    expect(translation.querySelector("img")).toBeNull();
    expect(source.textContent).toBe("Original");
    expect(source.getAttribute(SOURCE_ATTRIBUTE)).toBe("segment-1");
  });

  it("renders list-item translations inside the item without breaking ordered list numbering", () => {
    const dom = new JSDOM("<!doctype html><ol><li id='source'>First</li><li>Second</li></ol>");
    const list = dom.window.document.querySelector("ol") as HTMLOListElement;
    const source = dom.window.document.getElementById("source") as HTMLElement;

    const translation = renderTranslationNode(dom.window.document, source, "segment-1", "第一");

    expect(translation.tagName).toBe("DIV");
    expect(translation.parentElement).toBe(source);
    expect(list.children).toHaveLength(2);
    expect(readSourceText(source)).toBe("First");
  });

  it("reads and renders only a container's own text around nested candidates", () => {
    const dom = new JSDOM(
      "<!doctype html><ul><li id='source'>Parent <b>item</b><ul><li>Child</li></ul></li></ul>",
    );
    const document = dom.window.document;
    for (const element of document.querySelectorAll<HTMLElement>("*")) {
      Object.defineProperty(element, "getClientRects", { value: () => ({ length: 1 }) });
    }
    const source = document.getElementById("source") as HTMLElement;

    expect(readOwnSourceText(source, "li")).toBe("Parent item");
    const translation = renderTranslationNode(document, source, "segment-1", "父项", "li");

    expect(translation.nextElementSibling?.tagName).toBe("UL");
    expect(source.getAttribute(SCOPE_ATTRIBUTE)).toBe("own");
    expect(readOwnSourceText(source, "li")).toBe("Parent item");

    clearTranslationUi(document);
    expect(source.hasAttribute(SCOPE_ATTRIBUTE)).toBe(false);
    expect(source.innerHTML).toBe("Parent <b>item</b><ul><li>Child</li></ul>");
  });

  it("switches display mode and fully removes extension UI", () => {
    const dom = new JSDOM("<!doctype html><p id='source'>Original</p>");
    const source = dom.window.document.getElementById("source") as HTMLElement;
    renderTranslationNode(dom.window.document, source, "segment-1", "译文");

    applyDisplayMode(dom.window.document, "translation");
    expect(dom.window.document.documentElement.getAttribute(MODE_ATTRIBUTE)).toBe("translation");
    expect(dom.window.document.getElementById(STYLE_ID)).not.toBeNull();

    clearTranslationUi(dom.window.document);
    expect(dom.window.document.querySelector("[data-benyi-translation]")).toBeNull();
    expect(source.hasAttribute(SOURCE_ATTRIBUTE)).toBe(false);
    expect(dom.window.document.documentElement.hasAttribute(MODE_ATTRIBUTE)).toBe(false);
    expect(dom.window.document.getElementById(STYLE_ID)).toBeNull();
  });

  it("applies a validated custom translation color", () => {
    const dom = new JSDOM("<!doctype html><p>Original</p>");

    applyTranslationColor(dom.window.document, "#3A7BC8");

    expect(dom.window.document.getElementById(STYLE_ID)?.textContent).toContain(
      "color: #3a7bc8 !important",
    );
  });

  it("picks the default translation color from the page background, not the system theme", () => {
    const light = new JSDOM("<!doctype html><body style='background: #ffffff'><p>Text</p></body>");
    applyTranslationColor(light.window.document, undefined);
    const lightStyle = light.window.document.getElementById(STYLE_ID)?.textContent ?? "";
    expect(lightStyle).toContain("color: #24683a !important");
    expect(lightStyle).not.toContain("prefers-color-scheme");

    const dark = new JSDOM(
      "<!doctype html><body style='background: rgb(20, 22, 24)'><p>Text</p></body>",
    );
    applyTranslationColor(dark.window.document, undefined);
    expect(dark.window.document.getElementById(STYLE_ID)?.textContent).toContain(
      "color: #72c68b !important",
    );

    // A transparent body falls back to the root element's background.
    const rootDark = new JSDOM(
      "<!doctype html><html style='background-color: #101010'><body><p>Text</p></body></html>",
    );
    applyTranslationColor(rootDark.window.document, undefined);
    expect(rootDark.window.document.getElementById(STYLE_ID)?.textContent).toContain(
      "color: #72c68b !important",
    );
  });

  it("renders a non-layout-blocking task notice and removes it when idle", () => {
    const dom = new JSDOM("<!doctype html><body></body>");
    const progress = { total: 5, completed: 2, failed: 1, skipped: 0 };

    const host = renderTaskNotice(dom.window.document, "translating", progress);

    expect(host?.id).toBe(TASK_NOTICE_ID);
    expect(host?.dataset.benyiRoot).toBe("task-notice");
    expect(taskNoticeText("translating", progress)).toBe("本译正在翻译 3 / 5");
    expect(taskNoticeText("preparing", progress, { downloadProgress: 0.42 })).toBe(
      "本译正在下载本地语言资源 42%",
    );
    expect(taskNoticeText("failed", progress, { errorMessage: "首版目前只支持英语网页" })).toBe(
      "首版目前只支持英语网页",
    );
    renderTaskNotice(dom.window.document, "idle", progress);
    expect(dom.window.document.getElementById(TASK_NOTICE_ID)).toBeNull();
  });
});
