#!/usr/bin/env python3
"""Re-fit the weights in src/tokens.ts against exact o200k_base token counts.

Not needed to build, test or use mcpvet: the fitted weights are written into src/tokens.ts
and tests/tokens.test.mjs checks them against the counts stored in the fixture. Run this
only to change the calibration texts or to re-fit.

    pip install tiktoken numpy          # MIT and BSD-3-Clause; used by this script only
    python3 scripts/calibrate-tokens.py            # print weights and error
    python3 scripts/calibrate-tokens.py --write    # also refresh the counts in the fixture

Then copy the printed weights into WEIGHTS in src/tokens.ts and run `npm run build && npm test`.
"""
import json
import math
import sys
import unicodedata
from pathlib import Path

import numpy as np
import tiktoken

FIXTURE = Path(__file__).resolve().parent.parent / "tests" / "fixtures" / "token-calibration.json"
JSON_PUNCT = set('{}[]":,')
LONG_WORD_AFTER = 7
DIGITS_PER_GROUP = 3
# Same order as WEIGHTS in src/tokens.ts.
FEATURES = [
    "word", "longWordLetter", "camelHump", "accentedLetter", "cjkCharacter", "digitGroup",
    "jsonPunctuationRun", "symbol", "nonAsciiSymbol", "underscore", "newline",
]


def is_cjk(cp: int) -> bool:
    return (
        0x3040 <= cp <= 0x30FF or 0x3400 <= cp <= 0x4DBF or 0x4E00 <= cp <= 0x9FFF
        or 0xAC00 <= cp <= 0xD7AF or 0xF900 <= cp <= 0xFAFF or 0x1100 <= cp <= 0x11FF
        or 0x3130 <= cp <= 0x318F or 0x20000 <= cp <= 0x2FA1F
    )


def kind_of(ch: str) -> str:
    """Mirror of kindOf() in src/tokens.ts."""
    if ch in " \t\r":
        return "space"
    if ch == "\n":
        return "newline"
    if "0" <= ch <= "9":
        return "digit"
    if ch == "_":
        return "underscore"
    if ch in JSON_PUNCT:
        return "json"
    if is_cjk(ord(ch)):
        return "cjk"
    if ch.isalpha() or unicodedata.category(ch).startswith("M"):
        return "letter"
    return "symbol"


def features(text: str) -> dict:
    f = dict.fromkeys(FEATURES, 0)
    i, n = 0, len(text)
    while i < n:
        kind = kind_of(text[i])
        j = i + 1
        if kind in ("letter", "digit", "json"):
            while j < n and kind_of(text[j]) == kind:
                j += 1
        run = text[i:j]
        if kind == "letter":
            f["word"] += 1
            f["longWordLetter"] += max(0, len(run) - LONG_WORD_AFTER)
            f["camelHump"] += sum(
                1 for q in range(1, len(run))
                if run[q] != run[q].lower() and run[q - 1] != run[q - 1].upper()
            )
            f["accentedLetter"] += sum(1 for ch in run if ord(ch) > 127)
        elif kind == "digit":
            f["digitGroup"] += math.ceil(len(run) / DIGITS_PER_GROUP)
        elif kind == "json":
            f["jsonPunctuationRun"] += 1
        elif kind == "cjk":
            f["cjkCharacter"] += 1
        elif kind == "underscore":
            f["underscore"] += 1
        elif kind == "newline":
            f["newline"] += 1
        elif kind == "symbol":
            f["nonAsciiSymbol" if ord(run) > 127 else "symbol"] += 1
        i = j
    return f


def main() -> int:
    data = json.loads(FIXTURE.read_text(encoding="utf-8"))
    enc = tiktoken.get_encoding(data["encoding"])
    samples = data["samples"]
    counts = np.array([len(enc.encode(s["text"])) for s in samples], dtype=float)

    stale = [s["id"] for s, c in zip(samples, counts) if s["tokens"] != int(c)]
    if stale:
        print(f"{len(stale)} stored count(s) differ from this tokenizer: {', '.join(stale[:5])}")

    x = np.array([[features(s["text"])[k] for k in FEATURES] for s in samples], dtype=float)
    # Weight by 1/sqrt(tokens): a relative-error fit that tiny samples cannot dominate.
    w = 1 / np.sqrt(counts)
    coef, *_ = np.linalg.lstsq(x * w[:, None], counts * w, rcond=None)
    rounded = np.round(coef, 2)
    predicted = x @ rounded

    print("WEIGHTS for src/tokens.ts:")
    for name, value in zip(FEATURES, rounded):
        print(f"  {name}: {value:g},")
    relative = np.abs(predicted - counts) / counts
    print(
        f"{len(samples)} samples, {int(counts.sum())} tokens: total {100 * (predicted.sum() / counts.sum() - 1):+.2f}%, "
        f"mean per-sample error {100 * relative.mean():.2f}%"
    )
    for kind in sorted({s["kind"] for s in samples}):
        idx = [i for i, s in enumerate(samples) if s["kind"] == kind]
        print(
            f"  {kind:<13} n={len(idx):<3} total {100 * (predicted[idx].sum() / counts[idx].sum() - 1):+.2f}%  "
            f"mean {100 * relative[idx].mean():.2f}%  worst {100 * relative[idx].max():.1f}%"
        )

    if "--write" in sys.argv[1:]:
        for s, c in zip(samples, counts):
            s["tokens"] = int(c)
        data["counted_with"] = f"tiktoken {tiktoken.__version__}"
        FIXTURE.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
        print(f"wrote {FIXTURE}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
