import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { SEMANTIC_TEXT_SELECTOR } from "./candidates";
import { scanDocumentCandidates, scanRootCandidates } from "./scanner";

function mockVisibleRects(document: Document): void {
  for (const element of document.querySelectorAll<HTMLElement>("*")) {
    Object.defineProperty(element, "getClientRects", {
      configurable: true,
      value: () => ({ length: 1 }),
    });
    Object.defineProperty(element, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ top: 20, bottom: 60, left: 0, right: 200, width: 200, height: 40 }),
    });
  }
}

describe("DOM candidate scanner", () => {
  it("scans readable English elements while skipping excluded and Chinese content", async () => {
    const dom = new JSDOM(`
      <!doctype html>
      <body>
        <p id="keep">Hello local translation.</p>
        <p id="zh">这是一段中文段落。</p>
        <pre><p id="code">Code block text</p></pre>
        <p id="hidden" hidden>Hidden paragraph.</p>
      </body>
    `);
    const document = dom.window.document;
    mockVisibleRects(document);

    const candidates = await scanDocumentCandidates(
      document,
      dom.window as unknown as Window,
      SEMANTIC_TEXT_SELECTOR,
    );

    expect(candidates.map((item) => item.element.id)).toEqual(["keep"]);
  });

  it("scans only dirty roots for incremental dynamic updates", async () => {
    const dom = new JSDOM(`
      <!doctype html>
      <body>
        <section id="existing"><p id="p1">Existing paragraph.</p></section>
        <section id="added"><p id="p2">Newly added paragraph.</p></section>
      </body>
    `);
    const document = dom.window.document;
    mockVisibleRects(document);
    const added = document.getElementById("added") as HTMLElement;

    const candidates = await scanRootCandidates(
      [added],
      dom.window as unknown as Window,
      SEMANTIC_TEXT_SELECTOR,
    );

    expect(candidates.map((item) => item.element.id)).toEqual(["p2"]);
  });
});
