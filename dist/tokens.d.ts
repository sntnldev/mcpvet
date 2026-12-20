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
export declare function estimateTokens(text: string): number;
export declare function estimateJsonTokens(value: unknown): {
    bytes: number;
    tokens: number;
};
