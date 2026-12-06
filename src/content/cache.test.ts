import { describe, expect, it } from "vitest";
import { TranslationMemoryCache } from "./cache";

describe("TranslationMemoryCache", () => {
  it("stores and refreshes LRU entries within the configured limit", () => {
    const cache = new TranslationMemoryCache(2);
    const first = { sourceLanguage: "en", targetLanguage: "zh", contentHash: "h1" };
    const second = { sourceLanguage: "en", targetLanguage: "zh", contentHash: "h2" };
    const third = { sourceLanguage: "en", targetLanguage: "zh", contentHash: "h3" };

    cache.set(first, "第一");
    cache.set(second, "第二");
    expect(cache.get(first)).toBe("第一");

    cache.set(third, "第三");
    expect(cache.size).toBe(2);
    expect(cache.get(first)).toBe("第一");
    expect(cache.get(second)).toBeUndefined();
    expect(cache.get(third)).toBe("第三");
  });
});
