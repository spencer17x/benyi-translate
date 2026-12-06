import { describe, expect, it, vi } from "vitest";
import { createPageTranslationEngine, errorCode, PageTranslationError } from "./engine";

describe("PageTranslationEngine", () => {
  it("reports API_UNSUPPORTED when Chrome Translator API is missing", async () => {
    const engine = createPageTranslationEngine({});

    await expect(engine.prepare({ sourceSample: "Hello world" })).rejects.toMatchObject({
      code: "API_UNSUPPORTED",
    });
  });

  it("reports download progress and skips pages detected as Chinese", async () => {
    const destroyTranslator = vi.fn();
    const destroyDetector = vi.fn();
    const onDownloadProgress = vi.fn();

    const engine = createPageTranslationEngine({
      Translator: {
        availability: vi.fn(async () => "downloadable"),
        create: vi.fn(async (options) => {
          const monitor = new EventTarget();
          options?.monitor?.(monitor as unknown as CreateMonitor);
          const progressEvent = new Event("downloadprogress") as Event & { loaded: number };
          progressEvent.loaded = 0.65;
          monitor.dispatchEvent(progressEvent);
          return {
            translate: vi.fn(async (input: string) => input),
            destroy: destroyTranslator,
          } as unknown as Translator;
        }),
      } as unknown as typeof Translator,
      LanguageDetector: {
        create: vi.fn(async () => ({
          detect: vi.fn(async () => [{ detectedLanguage: "zh-CN", confidence: 0.95 }]),
          destroy: destroyDetector,
        })),
      } as unknown as typeof LanguageDetector,
    });

    const approved = await engine.prepare({
      sourceSample: "示例中文内容",
      onDownloadProgress,
    });

    expect(approved).toBe(false);
    expect(onDownloadProgress).toHaveBeenCalledWith(0);
    expect(onDownloadProgress).toHaveBeenCalledWith(0.65);
    expect(destroyDetector).toHaveBeenCalledTimes(1);

    engine.destroy();
    expect(destroyTranslator).toHaveBeenCalledTimes(1);
  });

  it("maps DOMException and PageTranslationError to stable error codes", () => {
    expect(errorCode(new PageTranslationError("SOURCE_LANGUAGE_UNSUPPORTED"))).toBe(
      "SOURCE_LANGUAGE_UNSUPPORTED",
    );
    expect(errorCode(new DOMException("Blocked", "NotAllowedError"))).toBe(
      "USER_ACTIVATION_REQUIRED",
    );
    expect(errorCode(new DOMException("Offline", "NetworkError"))).toBe("MODEL_DOWNLOAD_FAILED");
  });
});
