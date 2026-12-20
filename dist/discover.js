import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { DEFAULT_CONFIG_CANDIDATES } from "./parsers/config.js";
/** Directories that never hold a server worth linting (build output, vendored code, test fixtures). */
const SKIP_DIRS = new Set([
    ".git",
    "node_modules",
    "dist",
    "build",
    "out",
    ".next",
    ".venv",
    "venv",
    "site-packages",
    "__pycache__",
    ".mypy_cache",
    ".pytest_cache",
    ".ruff_cache",
    "coverage",
    "vendor",
    "target",
    "test",
    "tests",
    "__tests__",
    "fixtures",
    "__fixtures__",
    "testdata",
]);
const SOURCE_EXTENSIONS = new Set([".py", ".ts", ".tsx", ".js", ".mjs", ".cjs"]);
const SKIP_FILE_RE = /(?:\.test\.|\.spec\.|^test_|_test\.py$|^conftest\.py$|\.d\.ts$)/i;
/**
 * A file is a server only when it both *imports* an MCP SDK and *defines* tools.
 *
 * Matching tool-shaped text alone is not enough: a parser, a linter or a docs generator that
 * merely mentions `registerTool(` or `FastMCP(` in a string would be linted as if it were a
 * server (mcpvet used to fail on its own source this way), and so would `@agent.tool` from
 * other agent frameworks or `vscode.lm.registerTool(`.
 */
const PY_SDK_IMPORT_RE = /^[ \t]*(?:from[ \t]+(?:mcp|fastmcp)\b[\w.]*[ \t]+import\b|import[ \t]+(?:mcp|fastmcp)\b|from[ \t]+[\w.]+[ \t]+import[ \t]+(?:\([^)]*\bmcp\b|[^\n#]*\bmcp\b))/m;
const PY_TOOL_MARKER_RE = /\bFastMCP[ \t]*\(|^[ \t]*@[A-Za-z_][\w.]*\.tool\b/m;
const TS_SDK_IMPORT_RE = /(?:\bfrom[ \t]*|\brequire[ \t]*\([ \t]*|\bimport[ \t]*\([ \t]*|^[ \t]*import[ \t]+)["']@modelcontextprotocol\/sdk(?:\/[^"']*)?["']/m;
const TS_TOOL_MARKER_RE = /\bnew[ \t]+(?:McpServer|Server)[ \t]*[(<]|\.(?:registerTool|tool)[ \t]*\(|\bListToolsRequestSchema\b/;
/** One cheap pattern for `git grep`, to find candidate files without reading the whole tree. */
const GIT_GREP_PREFILTER = "modelcontextprotocol/sdk|fastmcp|FastMCP|import[[:space:]].*mcp|from[[:space:]]+mcp";
const MAX_SCAN_FILE_BYTES = 512_000;
const MAX_WALK_DEPTH = 8;
const GIT_TIMEOUT_MS = 20_000;
const GIT_MAX_BUFFER = 64 * 1024 * 1024;
/** `**` crosses directories, `*` and `?` stay inside one path segment. A bare directory name matches everything under it. */
export function globToRegExp(glob) {
    let g = glob.trim().replace(/\\/g, "/").replace(/^\.\//, "");
    if (g.endsWith("/"))
        g += "**";
    let re = "";
    for (let i = 0; i < g.length; i++) {
        const ch = g[i];
        if (ch === "*") {
            if (g[i + 1] === "*") {
                if (g[i + 2] === "/") {
                    re += "(?:.*/)?";
                    i += 2;
                }
                else {
                    re += ".*";
                    i += 1;
                }
            }
            else {
                re += "[^/]*";
            }
        }
        else if (ch === "?") {
            re += "[^/]";
        }
        else {
            re += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
        }
    }
    return new RegExp(`^${re}(?:/.*)?$`);
}
function hasSkippedSegment(relPath) {
    const parts = relPath.split("/");
    for (let i = 0; i < parts.length - 1; i++) {
        const seg = parts[i];
        if (SKIP_DIRS.has(seg) || seg.startsWith("."))
            return true;
    }
    return false;
}
function isCandidatePath(relPath) {
    const slash = relPath.lastIndexOf("/");
    const base = slash >= 0 ? relPath.slice(slash + 1) : relPath;
    if (!SOURCE_EXTENSIONS.has(extname(base).toLowerCase()))
        return false;
    if (SKIP_FILE_RE.test(base))
        return false;
    return !hasSkippedSegment(relPath);
}
/** True when the file imports an MCP SDK and defines tools or a server. */
export function looksLikeMcpServerSource(fileName, text) {
    if (extname(fileName).toLowerCase() === ".py") {
        return PY_SDK_IMPORT_RE.test(text) && PY_TOOL_MARKER_RE.test(text);
    }
    return TS_SDK_IMPORT_RE.test(text) && TS_TOOL_MARKER_RE.test(text);
}
function runGit(cwd, args) {
    try {
        return execFileSync("git", args, {
            cwd,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
            timeout: GIT_TIMEOUT_MS,
            maxBuffer: GIT_MAX_BUFFER,
        });
    }
    catch (err) {
        // `git grep` exits 1 when nothing matches: that is an answer (no files), not a failure.
        const e = err;
        if (e && e.status === 1 && typeof e.stdout === "string")
            return e.stdout;
        return null;
    }
}
/**
 * Candidate files as git sees them: tracked files plus untracked files that are not ignored.
 * This is what keeps `.gitignore`d output, virtualenvs and extra worktrees out of the run.
 * Returns null when `dir` is not inside a git work tree (or git is unavailable).
 */
function gitCandidateFiles(absRoot) {
    const inside = runGit(absRoot, ["rev-parse", "--is-inside-work-tree"]);
    if (inside === null || inside.trim() !== "true")
        return null;
    const grep = runGit(absRoot, [
        "grep",
        "--untracked",
        "-I",
        "-l",
        "-z",
        "-E",
        GIT_GREP_PREFILTER,
        "--",
        "*.py",
        "*.ts",
        "*.tsx",
        "*.js",
        "*.mjs",
        "*.cjs",
    ]);
    if (grep !== null) {
        return grep.split("\0").filter(Boolean);
    }
    // `git grep` unavailable for some reason: fall back to the plain file list.
    const listed = runGit(absRoot, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
    if (listed === null)
        return null;
    return listed.split("\0").filter(Boolean);
}
function walkCandidateFiles(absRoot) {
    const out = [];
    const walk = (dir, rel, depth) => {
        if (depth > MAX_WALK_DEPTH)
            return;
        let entries;
        try {
            entries = readdirSync(dir, { withFileTypes: true });
        }
        catch {
            return;
        }
        for (const entry of entries) {
            const childRel = rel ? `${rel}/${entry.name}` : entry.name;
            if (entry.isDirectory()) {
                if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith(".")) {
                    walk(join(dir, entry.name), childRel, depth + 1);
                }
            }
            else if (entry.isFile()) {
                out.push(childRel);
            }
        }
    };
    walk(absRoot, "", 0);
    return out;
}
/**
 * Find `.mcp.json`-style configs and MCP server source files under a directory.
 *
 * Inside a git repository the file list comes from git, so ignored files are never read.
 * Outside one, the tree is walked with the usual build and dependency folders skipped.
 * Returns absolute paths, sorted.
 */
export function discoverTargetsInDirectory(rootDir, options = {}) {
    const absRoot = resolve(rootDir);
    const excludes = (options.exclude ?? []).filter((g) => g.trim().length > 0).map(globToRegExp);
    const isExcluded = (rel) => excludes.some((re) => re.test(rel));
    const found = new Set();
    for (const rel of DEFAULT_CONFIG_CANDIDATES) {
        if (isExcluded(rel))
            continue;
        const abs = resolve(absRoot, rel);
        if (existsSync(abs))
            found.add(abs);
    }
    const candidates = gitCandidateFiles(absRoot) ?? walkCandidateFiles(absRoot);
    for (const relRaw of candidates) {
        const rel = relRaw.replace(/\\/g, "/");
        if (!isCandidatePath(rel) || isExcluded(rel))
            continue;
        const full = join(absRoot, rel);
        try {
            const st = statSync(full);
            if (!st.isFile() || st.size > MAX_SCAN_FILE_BYTES)
                continue;
            if (looksLikeMcpServerSource(rel, readFileSync(full, "utf8")))
                found.add(full);
        }
        catch {
            // unreadable or deleted since listing: not a target
        }
    }
    return [...found].sort();
}
