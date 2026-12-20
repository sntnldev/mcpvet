/**
 * Zero-dependency token estimate for tool catalogs: English prose and compact JSON Schema.
 *
 * The reference is OpenAI's `o200k_base` tokenizer. Instead of dividing bytes by a constant,
 * the text is split into the kinds of pieces a BPE tokenizer treats differently, and each kind
 * has a weight fitted by least squares against exact token counts
 * (`tests/fixtures/token-calibration.json`, re-fit with `scripts/calibrate-tokens.py`):
 *
 *   - a word is about one token, plus a little for every letter past the seventh;
 *   - a camelCase hump (`readOnlyHint`) starts a new token about half the time;
 *   - digits tokenize in groups of three;
 *   - a run of JSON punctuation (`":"`, `","`, `"},"`) is about one token however long it is;
 *   - spaces are free (they attach to the next word), newlines are not.
 *
 * `tests/tokens.test.mjs` fails if the estimate drifts from the fixture. Other models
 * tokenize differently, and clients re-render tool definitions before sending them, so the
 * number is for comparing tools and catching growth, not for billing.
 */

const WEIGHTS = {
  word: 1.04,
  longWordLetter: 0.11,
  camelHump: 0.5,
  accentedLetter: 0.47,
  cjkCharacter: 0.61,
  digitGroup: 1.18,
  jsonPunctuationRun: 0.95,
  symbol: 0.6,
  nonAsciiSymbol: 1.14,
  underscore: 0.06,
  newline: 0.7,
} as const;

const LONG_WORD_AFTER = 7;
const DIGITS_PER_GROUP = 3;

const enum Kind {
  Space,
  Newline,
  Digit,
  Underscore,
  JsonPunct,
  Cjk,
  Letter,
  Symbol,
}

const LETTER_OR_MARK_RE = /[\p{L}\p{M}]/u;

function isCjk(cp: number): boolean {
  return (
    (cp >= 0x3040 && cp <= 0x30ff) || // Hiragana, Katakana
    (cp >= 0x3400 && cp <= 0x4dbf) || // CJK extension A
    (cp >= 0x4e00 && cp <= 0x9fff) || // CJK unified
    (cp >= 0xac00 && cp <= 0xd7af) || // Hangul syllables
    (cp >= 0xf900 && cp <= 0xfaff) || // CJK compatibility
    (cp >= 0x1100 && cp <= 0x11ff) || // Hangul Jamo
    (cp >= 0x3130 && cp <= 0x318f) || // Hangul compatibility Jamo
    (cp >= 0x20000 && cp <= 0x2fa1f) // CJK extensions B and later
  );
}

function kindOf(ch: string, cp: number): Kind {
  if (cp < 128) {
    if (cp === 0x20 || cp === 0x09 || cp === 0x0d) return Kind.Space;
    if (cp === 0x0a) return Kind.Newline;
    if (cp >= 0x30 && cp <= 0x39) return Kind.Digit;
    if ((cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a)) return Kind.Letter;
    if (cp === 0x5f) return Kind.Underscore;
    // { } [ ] " : ,
    if (cp === 0x7b || cp === 0x7d || cp === 0x5b || cp === 0x5d || cp === 0x22 || cp === 0x3a || cp === 0x2c) {
      return Kind.JsonPunct;
    }
    return Kind.Symbol;
  }
  if (isCjk(cp)) return Kind.Cjk;
  if (LETTER_OR_MARK_RE.test(ch)) return Kind.Letter;
  return Kind.Symbol;
}

const isUpper = (ch: string) => ch !== ch.toLowerCase();
const isLower = (ch: string) => ch !== ch.toUpperCase();

export function estimateTokens(text: string): number {
  if (!text) return 0;

  let total = 0;
  let runKind: Kind | null = null;
  let runLength = 0;
  let prevChar = "";

  const closeRun = () => {
    if (runKind === Kind.Letter) {
      total += WEIGHTS.word + Math.max(0, runLength - LONG_WORD_AFTER) * WEIGHTS.longWordLetter;
    } else if (runKind === Kind.Digit) {
      total += Math.ceil(runLength / DIGITS_PER_GROUP) * WEIGHTS.digitGroup;
    } else if (runKind === Kind.JsonPunct) {
      total += WEIGHTS.jsonPunctuationRun;
    }
    runKind = null;
    runLength = 0;
  };

  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    const kind = kindOf(ch, cp);
    if (kind === Kind.Letter || kind === Kind.Digit || kind === Kind.JsonPunct) {
      if (runKind !== kind) {
        closeRun();
        runKind = kind;
      } else if (kind === Kind.Letter && isUpper(ch) && isLower(prevChar)) {
        total += WEIGHTS.camelHump;
      }
      runLength += 1;
      if (kind === Kind.Letter && cp >= 128) total += WEIGHTS.accentedLetter;
    } else {
      closeRun();
      if (kind === Kind.Newline) total += WEIGHTS.newline;
      else if (kind === Kind.Underscore) total += WEIGHTS.underscore;
      else if (kind === Kind.Cjk) total += WEIGHTS.cjkCharacter;
      else if (kind === Kind.Symbol) total += cp < 128 ? WEIGHTS.symbol : WEIGHTS.nonAsciiSymbol;
    }
    prevChar = ch;
  }
  closeRun();

  return Math.max(1, Math.round(total));
}

export function estimateJsonTokens(value: unknown): { bytes: number; tokens: number } {
  const serialized = JSON.stringify(value) ?? "";
  return {
    bytes: Buffer.byteLength(serialized, "utf8"),
    tokens: estimateTokens(serialized),
  };
}
