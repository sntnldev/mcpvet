import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { RULES, VERSION } from "../dist/index.js";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(REPO, "dist/cli.js");

function run(args, options = {}) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", ...options });
}

test("output to a pipe is complete and the process exits cleanly, every time", () => {
  // `process.exit()` right after writing can cut piped output short or crash on exit;
  // the CLI sets the exit code and lets the process end by itself.
  const last = RULES[RULES.length - 1];
  for (let i = 0; i < 25; i++) {
    const res = run(["rules"]);
    assert.equal(res.signal, null, `run ${i} was killed by ${res.signal}`);
    assert.equal(res.status, 0);
    assert.ok(res.stdout.startsWith(`mcpvet v${VERSION}`));
    assert.ok(res.stdout.includes(last.id) && res.stdout.includes(last.help), "last rule printed in full");
  }
  assert.equal(run(["--version"]).stdout.trim(), VERSION);
});

test("`mcpvet rules` prints the fix and the source for each rule", () => {
  const out = run(["rules"]).stdout;
  assert.match(out, /DIR004 +error +Missing readOnlyHint or destructiveHint annotation +\(directory policy\)/);
  assert.match(out, /fix: +Read-only tool: `annotations: \{ readOnlyHint: true \}`/);
  assert.match(out, /from: +MCP specification .*ToolAnnotations — https:\/\/modelcontextprotocol\.io\//);
  assert.match(out, /BUD002 +warn +Tool-surface sprawl +\(practice\)/);
});

const PARTLY_READABLE = `
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { SHARED_DESC } from "./shared.js";
const server = new McpServer({ name: "demo", version: "1.0.0" });
server.registerTool("lookup", {
  title: "Lookup",
  description: SHARED_DESC,
  inputSchema: { q: z.string().describe("Query text.") },
  annotations: { title: "Lookup", readOnlyHint: true, openWorldHint: false },
}, async () => ({ content: [] }));
`;

test("parts that cannot be read from source are named in every output, and left out of dumps", () => {
  const dir = mkdtempSync(join(tmpdir(), "mcpvet-notes-"));
  try {
    const file = join(dir, "server.ts");
    writeFileSync(file, PARTLY_READABLE);

    const text = run(["check", file]);
    assert.equal(text.status, 0);
    assert.match(text.stdout, /note: .*server\.ts: not read from source, so not checked: `lookup` \(description\)/);
    assert.match(text.stdout, /0 error\(s\), 0 warning\(s\)/);

    const json = JSON.parse(run(["check", file, "--format", "json"]).stdout);
    assert.equal(json.notes.length, 1);
    assert.deepEqual(json.findings, []);

    const github = run(["check", file, "--format", "github"]).stdout;
    assert.match(github, /^::notice title=mcpvet::/);

    const budget = run(["budget", file]);
    assert.match(budget.stderr, /note: .*`lookup` \(description\)/);

    const dump = run(["dump", file]);
    assert.equal(dump.status, 0);
    assert.match(dump.stderr, /note: .*`lookup` \(description\)/);
    const dumped = JSON.parse(dump.stdout);
    assert.equal(dumped.tools[0].name, "lookup");
    assert.ok(!("unresolved" in dumped.tools[0]));
    assert.ok(!("line" in dumped.tools[0]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a stdio server that ignores SIGTERM does not hang the run", () => {
  const dir = mkdtempSync(join(tmpdir(), "mcpvet-stubborn-"));
  try {
    const server = join(dir, "stubborn.mjs");
    writeFileSync(
      server,
      `
process.on("SIGTERM", () => {});
setInterval(() => {}, 1000);
let buf = "";
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf("\\n")) !== -1) {
    const msg = JSON.parse(buf.slice(0, nl));
    buf = buf.slice(nl + 1);
    if (msg.method === "initialize") {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "stubborn", version: "1" } } }) + "\\n");
    } else if (msg.method === "tools/list") {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{
        name: "ping", title: "Ping", description: "Check that the server answers and return the current time.",
        inputSchema: { type: "object", properties: {} },
        annotations: { title: "Ping", readOnlyHint: true, openWorldHint: false },
      }] } }) + "\\n");
    }
  }
});
`,
    );
    const started = Date.now();
    const res = run(["check", "--stdio", `${process.execPath} ${server}`], { timeout: 20_000 });
    const elapsed = Date.now() - started;
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /checked 1 target\(s\), 1 tool\(s\): 0 error\(s\), 0 warning\(s\)/);
    assert.ok(elapsed < 6_000, `took ${elapsed}ms`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const NOTES = "examples/notes-typescript/server.ts";
const NOTES_BEFORE = "tests/fixtures/notes-before.json";

test("budget --base says what a change adds to every conversation, tool by tool", () => {
  const res = run(["budget", NOTES, "--base", NOTES_BEFORE], { cwd: REPO });
  assert.equal(res.status, 0, res.stderr);
  const lines = res.stdout.split("\n");
  assert.equal(lines[0], `Turn-1 bill: ~481 est. tokens, up 89 from ${NOTES_BEFORE} (~392)`);
  assert.equal(lines[1], "Every conversation that connects this server starts 89 tokens heavier.");
  // Largest increase first, then what shrank; a tool that did not move is only counted.
  const rows = lines.filter((l) => /^ {2}(added|removed|grew|shrank) /.test(l)).map((l) => l.trim().replace(/\s+/g, " "));
  assert.deepEqual(rows, [
    "added delete_note - 85 +85",
    "grew search_notes 117 145 +28 description +27",
    "removed list_tags 24 - -24",
  ]);
  assert.match(res.stdout, /2 tool\(s\) unchanged/);
});

test("budget --base --max-increase fails the run when the bill grows too much, and only then", () => {
  const over = run(["budget", NOTES, "--base", NOTES_BEFORE, "--max-increase", "50", "--format", "github"], { cwd: REPO });
  assert.equal(over.status, 1);
  assert.match(over.stdout, /^::error title=mcpvet Turn-1 bill::Turn-1 bill: ~481 est\. tokens, up 89 from .* \(delete_note \+85, search_notes \+28\)\n$/);
  assert.match(over.stderr, /grew by 89 tokens, more than the 50 allowed/);

  const within = run(["budget", NOTES, "--base", NOTES_BEFORE, "--max-increase", "89", "--format", "github"], { cwd: REPO });
  assert.equal(within.status, 0);
  assert.match(within.stdout, /^::warning title=mcpvet Turn-1 bill::/);

  // Compared with itself nothing moved: a notice, and a limit of 0 passes.
  const same = run(["budget", NOTES, "--base", NOTES, "--max-increase", "0", "--format", "github"], { cwd: REPO });
  assert.equal(same.status, 0);
  assert.match(same.stdout, /^::notice title=mcpvet Turn-1 bill::Turn-1 bill: ~481 est\. tokens, the same as /);

  // The other way round the bill went down, which never fails.
  const down = run(["budget", NOTES_BEFORE, "--base", NOTES, "--max-increase", "0"], { cwd: REPO });
  assert.equal(down.status, 0);
  assert.match(down.stdout, /down 89 from/);
  assert.match(down.stdout, /starts 89 tokens lighter/);
});

test("budget --base in JSON carries the comparison, and a limit with nothing to compare is refused", () => {
  const res = run(["budget", NOTES, "--base", NOTES_BEFORE, "--format", "json", "--max-increase", "10"], { cwd: REPO });
  assert.equal(res.status, 1);
  const body = JSON.parse(res.stdout);
  assert.equal(body.overLimit, true);
  assert.deepEqual([body.diff.before, body.diff.after, body.diff.delta, body.diff.unchanged], [392, 481, 89, 2]);
  assert.deepEqual(body.diff.rows.map((r) => `${r.change} ${r.name} ${r.delta}`), [
    "added delete_note 85",
    "grew search_notes 28",
    "removed list_tags -24",
  ]);

  const noBase = run(["budget", NOTES, "--max-increase", "10"], { cwd: REPO });
  assert.equal(noBase.status, 2);
  assert.match(noBase.stderr, /--max-increase needs a baseline/);

  const badLimit = run(["budget", NOTES, "--base", NOTES_BEFORE, "--max-increase", "lots"], { cwd: REPO });
  assert.equal(badLimit.status, 2);
  assert.match(badLimit.stderr, /Invalid --max-increase/);

  const config = run(["budget", NOTES, "--base", "examples/notes-typescript/.mcp.json"], { cwd: REPO });
  assert.notEqual(config.status, 0);
});
