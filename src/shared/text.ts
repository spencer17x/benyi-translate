const URL_ONLY = /^(?:https?:\/\/|www\.)\S+$/i;
const NO_LETTERS_OR_NUMBERS = /^[\s\p{P}\p{S}]+$/u;

export function normalizeText(value: string): string {
  return value.replace(/\s+/gu, " ").trim();
}

export function shouldSkipText(value: string): boolean {
  const normalized = normalizeText(value);
  return (
    normalized.length < 2 || URL_ONLY.test(normalized) || NO_LETTERS_OR_NUMBERS.test(normalized)
  );
}

export function isProbablyChinese(value: string): boolean {
  const letters = normalizeText(value).match(/\p{L}/gu) ?? [];
  if (letters.length < 2) return false;
  const hanCharacters = value.match(/\p{Script=Han}/gu) ?? [];
  return hanCharacters.length / letters.length >= 0.6;
}

export function hashText(value: string): string {
  let primary = 0x811c9dc5;
  let secondary = 0x050c5d1f;
  const normalized = normalizeText(value);

  for (let index = 0; index < normalized.length; index += 1) {
    const code = normalized.charCodeAt(index);
    primary ^= code;
    primary = Math.imul(primary, 0x01000193);
    secondary ^= code + index;
    secondary = Math.imul(secondary, 0x27d4eb2d);
  }

  return `${(primary >>> 0).toString(16).padStart(8, "0")}${(secondary >>> 0).toString(16).padStart(8, "0")}`;
}

export function splitText(value: string, maxLength = 1_200): string[] {
  const normalized = normalizeText(value);
  if (!normalized) return [];
  if (normalized.length <= maxLength) return [normalized];
  if (maxLength < 20) throw new RangeError("maxLength must be at least 20");

  const chunks: string[] = [];
  let remainder = normalized;

  while (remainder.length > maxLength) {
    const window = remainder.slice(0, maxLength + 1);
    const minimumCut = Math.floor(maxLength * 0.5);
    const cut = findCutIndex(window, minimumCut, maxLength);
    const chunk = remainder.slice(0, cut).trim();

    if (chunk) chunks.push(chunk);
    remainder = remainder.slice(cut).trimStart();
  }

  if (remainder) chunks.push(remainder);
  return chunks;
}

function findCutIndex(value: string, minimum: number, maximum: number): number {
  const sentenceBoundary = /[.!?。！？]\s+/gu;
  const clauseBoundary = /[,;，；:]\s+/gu;
  let best = -1;

  for (const pattern of [sentenceBoundary, clauseBoundary]) {
    for (const match of value.matchAll(pattern)) {
      const end = (match.index ?? 0) + match[0].length;
      if (end >= minimum && end <= maximum) best = Math.max(best, end);
    }
    if (best >= minimum) return best;
  }

  const whitespace = value.lastIndexOf(" ", maximum);
  if (whitespace >= minimum) return whitespace + 1;
  return maximum;
}
