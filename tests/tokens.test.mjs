import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { estimateJsonTokens, estimateTokens } from "../dist/index.js";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE = JSON.parse(readFileSync(join(REPO, "tests/fixtures/token-calibration.json"), "utf8"));

function measure(samples) {
  let estimated = 0;
  let actual = 0;
  let relativeSum = 0;
  let worst = 0;
  let worstId = "";
  for (const s of samples) {
    const est = estimateTokens(s.text);
    estimated += est;
    actual += s.tokens;
    const rel = Math.abs(est - s.tokens) / s.tokens;
    relativeSum += rel;
    if (rel > worst) {
      worst = rel;
      worstId = s.id;
    }
  }
  return { total: estimated / actual - 1, mean: relativeSum / samples.length, worst, worstId };
}

const pct = (x) => `${(x * 100).toFixed(2)}%`;

test("the estimate stays close to exact o200k_base counts on the calibration set", () => {
  assert.equal(FIXTURE.encoding, "o200k_base");
  assert.ok(FIXTURE.samples.length >= 150);

  // Measured when the weights were fitted: total -0.24%, mean per-sample error 2.88%.
  const all = measure(FIXTURE.samples);
  assert.ok(Math.abs(all.total) < 0.015, `total off by ${pct(all.total)}`);
  assert.ok(all.mean < 0.04, `mean per-sample error ${pct(all.mean)}`);

  // What `mcpvet budget` adds up: whole tools and server instructions.
  const tools = measure(FIXTURE.samples.filter((s) => s.kind === "tool"));
  assert.ok(Math.abs(tools.total) < 0.015, `tools total off by ${pct(tools.total)}`);
  assert.ok(tools.worst < 0.06, `worst tool ${tools.worstId} off by ${pct(tools.worst)}`);

  const instructions = measure(FIXTURE.samples.filter((s) => s.kind === "instructions"));
  assert.ok(instructions.worst < 0.1, `worst instructions ${instructions.worstId} off by ${pct(instructions.worst)}`);

  // Other languages and symbol-heavy text are rougher, but must not be wildly off.
  const extra = measure(FIXTURE.samples.filter((s) => s.kind === "extra"));
  assert.ok(Math.abs(extra.total) < 0.08, `harder prose total off by ${pct(extra.total)}`);
  assert.ok(extra.worst < 0.3, `worst harder sample ${extra.worstId} off by ${pct(extra.worst)}`);
});

test("the estimate is deterministic and behaves at the edges", () => {
  assert.equal(estimateTokens(""), 0);
  assert.equal(estimateTokens("a"), 1);
  assert.equal(estimateTokens("   "), 1);
  assert.equal(estimateTokens("hello world"), 2);
  assert.equal(estimateTokens("hello world"), estimateTokens("hello world"));
  // Spaces attach to the next word; indentation does not multiply the bill.
  assert.equal(estimateTokens("one two three"), estimateTokens("one  two   three"));
  // Digits tokenize in groups of three.
  assert.ok(estimateTokens("1234567890") > estimateTokens("123"));
  // Longer text never costs less.
  const base = "Search issues by text, status, label or assignee.";
  assert.ok(estimateTokens(base + " Returns up to 25 matches.") > estimateTokens(base));

  assert.deepEqual(estimateJsonTokens({ a: 1 }), { bytes: 7, tokens: estimateTokens('{"a":1}') });
  assert.deepEqual(estimateJsonTokens(undefined), { bytes: 0, tokens: 0 });
});
