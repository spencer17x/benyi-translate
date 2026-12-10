import type { InferenceScheduler } from "../translation/scheduler";
import { translateText, type TranslationAdapter } from "../translation/translate";

export const SOURCE_LANGUAGE = "en";
export const TARGET_LANGUAGE = "zh";
export const DETECTION_CONFIDENCE = 0.6;

export type PrepareModelsInput = {
  sourceSample: string;
  declaredLanguage?: string;
  /** False when the task already approved the page language; skips the detector entirely. */
  detectLanguage?: boolean;
  onDownloadProgress?: (loaded: number) => void;
};

export type PageTranslationEngine = {
  hasTranslator(): boolean;
  prepare(input: PrepareModelsInput): Promise<boolean>;
  translate(sourceText: string, signal: AbortSignal): Promise<string>;
  destroy(): void;
};

export type ChromeLanguageRuntime = {
  Translator?: typeof Translator;
  LanguageDetector?: typeof LanguageDetector;
};

export function createPageTranslationEngine(
  runtime: ChromeLanguageRuntime = globalThis as unknown as ChromeLanguageRuntime,
  scheduler?: InferenceScheduler,
): PageTranslationEngine {
  let pageTranslator: (TranslationAdapter & { destroy(): void }) | undefined;
  let pageDetector: LanguageDetector | undefined;
  let modelController: AbortController | undefined;

  async function prepare(input: PrepareModelsInput): Promise<boolean> {
    if (pageTranslator) return true;
    const TranslatorApi = runtime.Translator;
    if (!TranslatorApi) throw new PageTranslationError("API_UNSUPPORTED");

    modelController?.abort();
    const controller = new AbortController();
    modelController = controller;

    const availability = await TranslatorApi.availability({
      sourceLanguage: SOURCE_LANGUAGE,
      targetLanguage: TARGET_LANGUAGE,
    });
    if (availability === "unavailable") throw new PageTranslationError("PAIR_UNAVAILABLE");
    if (availability === "downloadable" || availability === "downloading") {
      input.onDownloadProgress?.(0);
    }

    const [translator, detector] = await Promise.all([
      TranslatorApi.create({
        sourceLanguage: SOURCE_LANGUAGE,
        targetLanguage: TARGET_LANGUAGE,
        signal: controller.signal,
        monitor(monitor) {
          monitor.addEventListener("downloadprogress", (event) => {
            if (!controller.signal.aborted) {
              input.onDownloadProgress?.(event.loaded);
            }
          });
        },
      }),
      input.detectLanguage === false
        ? Promise.resolve(undefined)
        : prepareDetector(runtime.LanguageDetector, controller.signal),
    ]);

    if (controller.signal.aborted) {
      translator.destroy();
      detector?.destroy();
      throw new DOMException("Cancelled", "AbortError");
    }

    pageTranslator = translator;
    pageDetector = detector;
    if (modelController === controller) modelController = undefined;
    if (input.detectLanguage === false) return true;

    let sourceLanguage = languageBase(input.declaredLanguage);
    if (detector) {
      try {
        if (input.sourceSample) {
          const [result] = await detector.detect(input.sourceSample);
          const detected = languageBase(result?.detectedLanguage);
          if (detected && (result?.confidence ?? 0) >= DETECTION_CONFIDENCE) {
            sourceLanguage = detected;
          }
        }
      } catch {
        // Fall back to a declared language, or the configured English source.
      } finally {
        // destroy() may have already released this detector while detection was pending.
        if (pageDetector === detector) {
          detector.destroy();
          pageDetector = undefined;
        }
      }
    }

    // The engine was destroyed (cancel, undo or navigation) while detection was pending.
    if (pageTranslator !== translator) throw new DOMException("Cancelled", "AbortError");

    if (sourceLanguage === TARGET_LANGUAGE) return false;
    if (sourceLanguage && sourceLanguage !== SOURCE_LANGUAGE) {
      throw new PageTranslationError("SOURCE_LANGUAGE_UNSUPPORTED");
    }
    return true;
  }

  async function translate(sourceText: string, signal: AbortSignal): Promise<string> {
    const translator = pageTranslator;
    if (!translator) throw new PageTranslationError("API_UNSUPPORTED");
    const work = (): Promise<string> => translateText(translator, sourceText, signal);
    // Page segments yield to selection requests that share the page's inference slot.
    return scheduler ? scheduler.run(work, { priority: "background", signal }) : work();
  }

  function destroy(): void {
    modelController?.abort();
    pageDetector?.destroy();
    pageTranslator?.destroy();
    modelController = undefined;
    pageDetector = undefined;
    pageTranslator = undefined;
  }

  return {
    hasTranslator: () => pageTranslator !== undefined,
    prepare,
    translate,
    destroy,
  };
}

async function prepareDetector(
  DetectorApi: typeof LanguageDetector | undefined,
  signal: AbortSignal,
): Promise<LanguageDetector | undefined> {
  if (!DetectorApi) return undefined;
  try {
    return await DetectorApi.create({ signal });
  } catch {
    return undefined;
  }
}

export function languageBase(value: string | undefined): string | undefined {
  return value?.trim().toLowerCase().split("-")[0] || undefined;
}

export function errorCode(error: unknown): string {
  if (error instanceof PageTranslationError) return error.code;
  if (error instanceof DOMException) {
    if (error.name === "NotAllowedError") return "USER_ACTIVATION_REQUIRED";
    if (error.name === "NotSupportedError") return "PAIR_UNAVAILABLE";
    if (error.name === "NetworkError") return "MODEL_DOWNLOAD_FAILED";
    if (error.name === "QuotaExceededError") return "INPUT_TOO_LARGE";
    if (error.name === "AbortError") return "TRANSLATION_CANCELLED";
    if (error.name === "TimeoutError") return "TRANSLATION_TIMEOUT";
  }
  return "UNKNOWN_ERROR";
}

export function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

export class PageTranslationError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "PageTranslationError";
  }
}

export function pageNoticeErrorMessage(code: string): string {
  switch (code) {
    case "API_UNSUPPORTED":
      return "当前 Chrome 不支持本地翻译，请升级浏览器";
    case "PAIR_UNAVAILABLE":
      return "当前设备暂不支持英译中本地翻译";
    case "MODEL_DOWNLOAD_FAILED":
      return "本地语言资源下载失败，请检查网络后重试";
    case "SOURCE_LANGUAGE_UNSUPPORTED":
      return "首版目前只支持英语网页到简体中文";
    case "USER_ACTIVATION_REQUIRED":
      return "请再次点击工具栏中的本译图标下载语言资源";
    case "INPUT_TOO_LARGE":
      return "部分段落超过本地翻译长度限制";
    case "TRANSLATION_TIMEOUT":
      return "本地翻译长时间无响应，请再次点击本译图标重试";
    default:
      return "本译翻译未完成，请重试";
  }
}
