import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { discoverTargetsInDirectory, globToRegExp, looksLikeMcpServerSource } from "../dist/index.js";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(REPO, "dist/cli.js");

const TS_SERVER = `
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
const server = new McpServer({ name: "demo", version: "1.0.0" });
server.registerTool("ping", { title: "Ping", description: "Check that the server answers and return the time.",
  inputSchema: { type: "object", properties: {} },
  annotations: { title: "Ping", readOnlyHint: true, openWorldHint: false } }, async () => ({ content: [] }));
`;

const PY_SERVER = `
from mcp.server.fastmcp import FastMCP
mcp = FastMCP("demo")

@mcp.tool()
def ping() -> str:
    """Check that the server answers and return the time."""
    return "pong"
`;

function write(root, rel, text) {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
}

function git(cwd, ...args) {
  execFileSync("git", args, { cwd, stdio: "ignore" });
}

function discovered(root, options) {
  return discoverTargetsInDirectory(root, options).map((p) => relative(root, p).replace(/\\/g, "/"));
}

test("a server is a file that imports an MCP SDK and defines tools; tool-shaped text alone is not", () => {
  assert.equal(looksLikeMcpServerSource("server.ts", TS_SERVER), true);
  assert.equal(looksLikeMcpServerSource("server.py", PY_SERVER), true);

  // A linter, parser or docs page that only talks about servers.
  const mentionsOnly = `
const CALL_RE = /\\.(registerTool|tool)\\s*\\(/g;
const hint = "Use server.registerTool(...) or new McpServer(...) from @modelcontextprotocol/sdk";
export function looks(text) { return text.includes("FastMCP(") || CALL_RE.test(text); }
`;
  assert.equal(looksLikeMcpServerSource("parser.ts", mentionsOnly), false);

  // Other frameworks with the same method names.
  const vscode = `
import * as vscode from "vscode";
export function activate(ctx) { ctx.subscriptions.push(vscode.lm.registerTool("x", new Tool())); }
`;
  assert.equal(looksLikeMcpServerSource("extension.ts", vscode), false);

  const pydanticAi = `
from pydantic_ai import Agent
agent = Agent("test")

@agent.tool
def roll(ctx) -> str:
    return "4"
`;
  assert.equal(looksLikeMcpServerSource("agent.py", pydanticAi), false);

  // Imports the SDK but defines nothing (a client, a type re-export).
  const clientOnly = `
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
export const client = new Client({ name: "c", version: "1" });
`;
  assert.equal(looksLikeMcpServerSource("client.ts", clientOnly), false);
});

test("inside a git repository, ignored files are never picked up and untracked ones are", () => {
  const dir = mkdtempSync(join(tmpdir(), "mcpvet-git-"));
  try {
    git(dir, "init", "-q");
    write(dir, ".gitignore", "generated/\n.venv/\n");
    write(dir, "src/server.ts", TS_SERVER);
    write(dir, "generated/server.ts", TS_SERVER);
    write(dir, ".venv/lib/python3.12/site-packages/mcp/server/demo.py", PY_SERVER);
    write(dir, "node_modules/some-pkg/server.ts", TS_SERVER);
    write(dir, "tests/fixtures/broken_server.py", PY_SERVER);
    write(dir, "src/server.test.ts", TS_SERVER);
    git(dir, "add", "src/server.ts", ".gitignore");
    // Not tracked yet, not ignored: a server someone is still writing.
    write(dir, "services/api/mcp_server.py", PY_SERVER);

    assert.deepEqual(discovered(dir), ["services/api/mcp_server.py", "src/server.ts"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("outside git, the tree is walked and build and dependency folders are skipped", () => {
  const dir = mkdtempSync(join(tmpdir(), "mcpvet-walk-"));
  try {
    write(dir, "app/server.py", PY_SERVER);
    write(dir, "node_modules/pkg/server.ts", TS_SERVER);
    write(dir, "dist/server.js", TS_SERVER);
    write(dir, ".mcp.json", JSON.stringify({ mcpServers: { demo: { command: "node", args: ["server.js"] } } }));
    // GIT_CEILING_DIRECTORIES keeps git from finding a repository above the temp folder.
    const prev = process.env.GIT_CEILING_DIRECTORIES;
    process.env.GIT_CEILING_DIRECTORIES = dirname(dir);
    try {
      assert.deepEqual(discovered(dir), [".mcp.json", "app/server.py"]);
    } finally {
      if (prev === undefined) delete process.env.GIT_CEILING_DIRECTORIES;
      else process.env.GIT_CEILING_DIRECTORIES = prev;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("exclude globs leave paths out of discovery", () => {
  assert.ok(globToRegExp("examples/**").test("examples/a/server.ts"));
  assert.ok(globToRegExp("examples").test("examples/a/server.ts"));
  assert.ok(globToRegExp("examples/").test("examples/server.ts"));
  assert.ok(!globToRegExp("examples/**").test("src/examples.ts"));
  assert.ok(globToRegExp("**/legacy/*.py").test("services/legacy/server.py"));
  assert.ok(globToRegExp("**/legacy/*.py").test("legacy/server.py"));
  assert.ok(!globToRegExp("src/*.ts").test("src/deep/server.ts"));
  assert.ok(globToRegExp("src/serv?r.ts").test("src/server.ts"));

  const dir = mkdtempSync(join(tmpdir(), "mcpvet-excl-"));
  try {
    git(dir, "init", "-q");
    write(dir, "src/server.ts", TS_SERVER);
    write(dir, "examples/demo/server.ts", TS_SERVER);
    assert.deepEqual(discovered(dir), ["examples/demo/server.ts", "src/server.ts"]);
    assert.deepEqual(discovered(dir, { exclude: ["examples/**"] }), ["src/server.ts"]);

    write(dir, ".mcpvet.json", JSON.stringify({ exclude: ["examples/**"] }));
    const run = spawnSync(process.execPath, [CLI], { cwd: dir, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stderr, /discovered 1 target\(s\): src\/server\.ts/);
    assert.match(run.stdout, /checked 1 target\(s\), 1 tool\(s\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("mcpvet does not mistake its own source for a server", () => {
  // The parsers and this test suite are full of `registerTool(` and `FastMCP(` in strings.
  assert.deepEqual(discovered(REPO, { exclude: ["examples/**"] }), []);

  const run = spawnSync(process.execPath, [CLI, "--exclude", "examples/**"], { cwd: REPO, encoding: "utf8" });
  assert.equal(run.status, 2);
  assert.match(run.stderr, /No MCP server source files/);
});

test("the reference servers in examples/ pass --strict", () => {
  const run = spawnSync(process.execPath, [CLI, "examples", "--strict"], { cwd: REPO, encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /checked 2 target\(s\), 7 tool\(s\): 0 error\(s\), 0 warning\(s\)/);
  assert.doesNotMatch(run.stdout, /note:/);
});
