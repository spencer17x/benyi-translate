export type CacheKeyInput = {
  sourceLanguage: string;
  targetLanguage: string;
  contentHash: string;
};

export const CACHE_SCHEMA_VERSION = 1;
export const DEFAULT_CACHE_LIMIT = 1_000;

export class TranslationMemoryCache {
  private readonly entries = new Map<string, string>();

  constructor(private readonly limit = DEFAULT_CACHE_LIMIT) {}

  get size(): number {
    return this.entries.size;
  }

  get(input: CacheKeyInput): string | undefined {
    const key = formatCacheKey(input);
    const value = this.entries.get(key);
    if (value === undefined) return undefined;
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  set(input: CacheKeyInput, translatedText: string): void {
    const key = formatCacheKey(input);
    this.entries.delete(key);
    this.entries.set(key, translatedText);
    if (this.entries.size <= this.limit) return;
    const oldestKey = this.entries.keys().next().value;
    if (oldestKey !== undefined) this.entries.delete(oldestKey);
  }

  clear(): void {
    this.entries.clear();
  }
}

export function formatCacheKey(input: CacheKeyInput): string {
  return `${CACHE_SCHEMA_VERSION}:${input.sourceLanguage}:${input.targetLanguage}:${input.contentHash}`;
}
