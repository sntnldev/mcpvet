import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { RULES, VERSION } from "../dist/index.js";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(REPO, "dist/cli.js");
const README = readFileSync(join(REPO, "README.md"), "utf8");

test("every output shown in the README is what the command prints today", () => {
  const blocks = [...README.matchAll(/<!-- generated: ([^\n]+?) -->\n```text\n([\s\S]*?)\n```/g)];
  assert.ok(blocks.length >= 2, "README has generated blocks");
  for (const [, command, shown] of blocks) {
    const res = spawnSync(process.execPath, [CLI, ...command.split(" ")], {
      cwd: REPO,
      encoding: "utf8",
      env: { ...process.env, NO_COLOR: "1" },
    });
    assert.equal(res.stdout.replace(/\n+$/, ""), shown, `README block for \`mcpvet ${command}\` is out of date`);
  }
});

test("the README's facts match the code", () => {
  assert.ok(README.includes(`${RULES.length} rules in five families`));
  assert.ok(README.includes(`#v${VERSION}`), "pinned install command names the current version");
  for (const rule of RULES) {
    const family = rule.id.replace(/\d+$/, "");
    assert.ok(README.includes(`\`${family}0`), `README mentions the ${family} family`);
  }
  // Files the README links to exist.
  for (const [, target] of README.matchAll(/\]\((?!https?:)([^)#]+)\)/g)) {
    assert.ok(existsSync(join(REPO, target)), `README links to ${target}`);
  }
  // Calibration numbers quoted in the README are the fixture's.
  const fixture = JSON.parse(readFileSync(join(REPO, "tests/fixtures/token-calibration.json"), "utf8"));
  assert.ok(README.includes(`${fixture.samples.length} samples`));
  assert.ok(README.includes(`whole tools (${fixture.samples.filter((s) => s.kind === "tool").length})`));
});
