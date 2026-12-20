#!/usr/bin/env node
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, relative, resolve } from "node:path";
import { budgetDiffHeadline, computeBudget, diffBudgets, formatBudgetDiffText, formatBudgetText } from "./budget.js";
import { loadProjectConfig } from "./config.js";
import { discoverTargetsInDirectory } from "./discover.js";
import { formatFindings } from "./formatters.js";
import { lintCatalog, lintMcpConfig } from "./lint.js";
import { isMcpConfigObject, parseMcpConfigText } from "./parsers/config.js";
import { parseCatalogJsonText } from "./parsers/json.js";
import { inspectHttpMcpServer, inspectStdioMcpServer } from "./parsers/live.js";
import { parsePythonFastMcpFile } from "./parsers/python.js";
import { parseTypeScriptMcpFile } from "./parsers/typescript.js";
import { unresolvedNotes } from "./notes.js";
import { RULES } from "./rules.js";
import { VERSION } from "./version.js";
const HELP = `mcpvet v${VERSION} — what your MCP server costs every conversation, and whether it is ready to list

Usage:
  mcpvet [check] [target ...] [options]   Lint MCP tools, server source files, directories, or .mcp.json
  mcpvet budget  [target ...] [options]   Print Turn-1 token & byte bill per tool and server
  mcpvet budget  <target> --base <file>   Compare the bill with a baseline: what this change adds
                                          to every conversation (--max-increase <n> fails over n tokens)
  mcpvet dump    <source> [--out file]    Extract normalized tools.json offline from .py/.ts source
  mcpvet rules                            List all built-in rules

Targets:
  <file.json>                             MCP tools/list JSON, OpenAI tools JSON, or .mcp.json config
  <server.py>                             Python FastMCP source (offline static parse, no SDK needed)
  <server.ts | server.js>                 TypeScript/JS @modelcontextprotocol/sdk source (offline)
  <directory>                             Auto-discovers .mcp.json and MCP server source files
                                          (git-aware: ignored files are skipped; a server file is
                                          one that imports an MCP SDK and defines tools)
  --url <https://...>                     Live Streamable HTTP MCP server (initialize + tools/list)
  --stdio "<cmd args...>"                 Live stdio MCP server (spawns, queries tools/list, exits)
  (omitted)                               Reads .mcpvet.json targets or auto-discovers in cwd

Options:
  --config <path>                         Path to .mcpvet.json config file (auto-detected in cwd)
  --format <text|json|github|sarif>       Output format (default: text)
  --strict                                Exit 1 on warnings as well as errors
  --allow-origin <prefix>                 Allow a URL prefix in tool descriptions (repeatable)
  --retired <tool_name>                   Flag references to a retired/renamed tool (repeatable)
  --ignore <RULE_ID>                      Ignore a rule ID (repeatable, e.g. --ignore DIR006)
  --exclude <glob>                        Leave paths out of auto-discovery (repeatable, e.g. "examples/**")
  --max-tools <n>                         Tool count threshold for BUD002 (default: 15)
  --max-tokens <n>                        Warning threshold for Turn-1 tokens (default: 4000)
  --error-tokens <n>                      Error threshold for Turn-1 tokens (default: 12000)
  --base <file>                           With budget: a tools.json or server source to compare against (repeatable)
  --max-increase <n>                      With budget --base: exit 1 if the bill grew by more than n tokens
  --max-tool-tokens <n>                   Single-tool token warning threshold (default: 800)
  --header <Key:Value>                    HTTP header for --url (repeatable)
  --timeout <ms>                          Timeout for --url / --stdio (default: 15000)
  --probe                                 When checking/budgeting a .mcp.json, also probe live servers
  --check                                 With \`dump --out\`, exit 1 if output file is out of date
  -h, --help                              Show help
  -v, --version                           Show version
`;
function parseCliArgs(argv) {
    const args = [...argv];
    let command = "check";
    if (args.length > 0) {
        const first = args[0];
        if (first === "-h" || first === "--help" || first === "help") {
            return {
                command: "help",
                targets: [],
                urls: [],
                stdios: [],
                excludes: [],
                probe: false,
                dumpCheck: false,
                bases: [],
                headers: {},
                timeoutMs: 15_000,
                checkOptions: {},
            };
        }
        if (first === "-v" || first === "--version" || first === "version") {
            return {
                command: "version",
                targets: [],
                urls: [],
                stdios: [],
                excludes: [],
                probe: false,
                dumpCheck: false,
                bases: [],
                headers: {},
                timeoutMs: 15_000,
                checkOptions: {},
            };
        }
        if (first === "check" || first === "budget" || first === "dump" || first === "rules") {
            command = first;
            args.shift();
        }
    }
    const targets = [];
    const urls = [];
    const stdios = [];
    const allowOrigins = [];
    const retiredTools = [];
    const ignoreRules = [];
    const excludes = [];
    const headers = {};
    let configPath;
    let format;
    let strict;
    let probe = false;
    let dumpCheck = false;
    let outFile;
    const bases = [];
    let maxIncrease;
    let timeoutMs = 15_000;
    let maxTools;
    let maxTokens;
    let errorTokens;
    let maxToolTokens;
    const takeValue = (flag, i) => {
        const v = args[i + 1];
        if (v === undefined)
            throw new Error(`Missing value for ${flag}`);
        return v;
    };
    for (let i = 0; i < args.length; i++) {
        const tok = args[i];
        if (tok === "-h" || tok === "--help") {
            command = "help";
            break;
        }
        if (tok === "-v" || tok === "--version") {
            command = "version";
            break;
        }
        if (tok === "--config" || tok === "-c") {
            configPath = takeValue(tok, i);
            i += 1;
        }
        else if (tok === "--format" || tok === "-f") {
            const v = takeValue(tok, i);
            i += 1;
            if (v !== "text" && v !== "json" && v !== "github" && v !== "sarif") {
                throw new Error(`Invalid --format "${v}" (expected text, json, github, or sarif)`);
            }
            format = v;
        }
        else if (tok === "--strict") {
            strict = true;
        }
        else if (tok === "--probe") {
            probe = true;
        }
        else if (tok === "--check") {
            dumpCheck = true;
        }
        else if (tok === "--out" || tok === "-o") {
            outFile = takeValue(tok, i);
            i += 1;
        }
        else if (tok === "--url") {
            urls.push(takeValue(tok, i));
            i += 1;
        }
        else if (tok === "--stdio") {
            stdios.push(takeValue(tok, i));
            i += 1;
        }
        else if (tok === "--allow-origin") {
            allowOrigins.push(takeValue(tok, i));
            i += 1;
        }
        else if (tok === "--retired") {
            retiredTools.push(takeValue(tok, i));
            i += 1;
        }
        else if (tok === "--ignore") {
            ignoreRules.push(takeValue(tok, i));
            i += 1;
        }
        else if (tok === "--exclude") {
            excludes.push(takeValue(tok, i));
            i += 1;
        }
        else if (tok === "--max-tools") {
            maxTools = Number(takeValue(tok, i));
            i += 1;
        }
        else if (tok === "--max-tokens") {
            maxTokens = Number(takeValue(tok, i));
            i += 1;
        }
        else if (tok === "--error-tokens") {
            errorTokens = Number(takeValue(tok, i));
            i += 1;
        }
        else if (tok === "--base") {
            bases.push(takeValue(tok, i));
            i += 1;
        }
        else if (tok === "--max-increase") {
            const raw = takeValue(tok, i);
            i += 1;
            maxIncrease = Number(raw);
            if (!Number.isFinite(maxIncrease) || maxIncrease < 0) {
                throw new Error(`Invalid --max-increase "${raw}" (expected a number of tokens, 0 or more)`);
            }
        }
        else if (tok === "--max-tool-tokens") {
            maxToolTokens = Number(takeValue(tok, i));
            i += 1;
        }
        else if (tok === "--timeout") {
            timeoutMs = Number(takeValue(tok, i));
            i += 1;
        }
        else if (tok === "--header") {
            const raw = takeValue(tok, i);
            i += 1;
            const idx = raw.indexOf(":");
            if (idx === -1)
                throw new Error(`Invalid --header "${raw}" (expected Key:Value)`);
            headers[raw.slice(0, idx).trim()] = raw.slice(idx + 1).trim();
        }
        else if (tok.startsWith("-")) {
            throw new Error(`Unknown option: ${tok}`);
        }
        else {
            targets.push(tok);
        }
    }
    return {
        command,
        targets,
        urls,
        stdios,
        excludes,
        configPath,
        format,
        strict,
        probe,
        dumpCheck,
        outFile,
        bases,
        maxIncrease,
        headers,
        timeoutMs,
        checkOptions: {
            allowOrigins,
            retiredTools,
            ignoreRules,
            maxTools,
            maxTokens,
            errorTokens,
            maxToolTokens,
        },
    };
}
function expandTargets(rawTargets, exclude) {
    const expanded = [];
    const cwd = process.cwd();
    for (const raw of rawTargets) {
        const abs = resolve(raw);
        if (!existsSync(abs)) {
            throw new Error(`Target not found: ${raw}`);
        }
        if (statSync(abs).isDirectory()) {
            const discovered = discoverTargetsInDirectory(abs, { exclude });
            for (const d of discovered) {
                expanded.push(relative(cwd, d) || d);
            }
        }
        else {
            expanded.push(raw);
        }
    }
    return [...new Set(expanded)];
}
function loadSourceCatalog(filePath) {
    const abs = resolve(filePath);
    if (!existsSync(abs)) {
        throw new Error(`Target not found: ${filePath}`);
    }
    const ext = extname(abs).toLowerCase();
    if (ext === ".py") {
        const catalog = parsePythonFastMcpFile(abs);
        catalog.source = filePath;
        return { catalog };
    }
    if (ext === ".ts" || ext === ".tsx" || ext === ".js" || ext === ".mjs" || ext === ".cjs") {
        const catalog = parseTypeScriptMcpFile(abs);
        catalog.source = filePath;
        return { catalog };
    }
    if (ext === ".json") {
        const raw = readFileSync(abs, "utf8");
        const parsed = JSON.parse(raw);
        if (isMcpConfigObject(parsed)) {
            return { configText: raw };
        }
        const { catalog, openaiFormatOnly } = parseCatalogJsonText(raw, filePath);
        return { catalog, openaiFormatOnly };
    }
    throw new Error(`Unsupported file extension "${ext}" for ${filePath} (expected .json, .py, .ts, .js, .mjs)`);
}
function printRules() {
    const byFamily = new Map();
    for (const r of RULES) {
        const list = byFamily.get(r.family) ?? [];
        list.push(r);
        byFamily.set(r.family, list);
    }
    console.log(`mcpvet v${VERSION} — ${RULES.length} built-in rules across ${byFamily.size} families\n`);
    const basisLabel = { policy: "directory policy", spec: "MCP spec", practice: "practice" };
    for (const [family, list] of byFamily) {
        console.log(`[${family.toUpperCase()}]`);
        for (const r of list) {
            const sev = r.severity === "error" ? "error" : "warn ";
            console.log(`  ${r.id}  ${sev}  ${r.title}  (${basisLabel[r.basis]})`);
            console.log(`    what:  ${r.description}`);
            console.log(`    fix:   ${r.help}`);
            for (const s of r.sources) {
                console.log(`    from:  ${s.label} — ${s.url}`);
            }
            console.log("");
        }
    }
}
async function runDump(parsed) {
    if (parsed.targets.length !== 1) {
        console.error("Usage: mcpvet dump <server.py | server.ts> [--out tools.json] [--check]");
        return 2;
    }
    const { catalog } = loadSourceCatalog(parsed.targets[0]);
    if (!catalog) {
        console.error(`Cannot dump tools from ${parsed.targets[0]} (not a server source file or catalog)`);
        return 2;
    }
    const payload = {
        serverInfo: catalog.serverName
            ? {
                name: catalog.serverName,
                ...(catalog.serverVersion ? { version: catalog.serverVersion } : {}),
            }
            : undefined,
        instructions: catalog.instructions,
        tools: catalog.tools.map(({ line: _line, unresolved: _unresolved, ...rest }) => rest),
    };
    const rendered = JSON.stringify(payload, null, 2) + "\n";
    // A snapshot with a part missing must say so: the file alone would look complete.
    for (const note of unresolvedNotes([catalog])) {
        console.error(`note: ${note}`);
    }
    if (parsed.outFile) {
        const outAbs = resolve(parsed.outFile);
        if (parsed.dumpCheck) {
            const existing = existsSync(outAbs) ? readFileSync(outAbs, "utf8") : "";
            if (existing !== rendered) {
                console.error(`${parsed.outFile} is out of date; regenerate with: mcpvet dump ${parsed.targets[0]} --out ${parsed.outFile}`);
                return 1;
            }
            console.log(`${parsed.outFile} is up to date (${catalog.tools.length} tools).`);
            return 0;
        }
        writeFileSync(outAbs, rendered, "utf8");
        console.log(`Wrote ${parsed.outFile} (${catalog.tools.length} tools).`);
        return 0;
    }
    process.stdout.write(rendered);
    return 0;
}
async function runCheckOrBudget(parsed) {
    const cwd = process.cwd();
    const projectCfg = loadProjectConfig(cwd, parsed.configPath);
    const cfg = projectCfg?.config ?? {};
    const mergedOptions = {
        allowOrigins: [...(cfg.allowOrigins ?? []), ...(parsed.checkOptions.allowOrigins ?? [])],
        retiredTools: [...(cfg.retiredTools ?? []), ...(parsed.checkOptions.retiredTools ?? [])],
        ignoreRules: [...(cfg.ignoreRules ?? []), ...(parsed.checkOptions.ignoreRules ?? [])],
        maxTools: parsed.checkOptions.maxTools ?? cfg.maxTools,
        maxTokens: parsed.checkOptions.maxTokens ?? cfg.maxTokens,
        errorTokens: parsed.checkOptions.errorTokens ?? cfg.errorTokens,
        maxToolTokens: parsed.checkOptions.maxToolTokens ?? cfg.maxToolTokens,
    };
    const format = parsed.format ?? cfg.format ?? "text";
    const strict = parsed.strict ?? cfg.strict ?? false;
    const exclude = [...(cfg.exclude ?? []), ...parsed.excludes];
    let rawTargets = parsed.targets.length > 0 ? [...parsed.targets] : [...(cfg.targets ?? [])];
    let autoDiscovered = false;
    if (rawTargets.length === 0 && parsed.urls.length === 0 && parsed.stdios.length === 0) {
        const discovered = discoverTargetsInDirectory(cwd, { exclude });
        if (discovered.length === 0) {
            console.error("No MCP server source files or .mcp.json configs found in current directory.\n" +
                "Auto-discovery looks for files that import an MCP SDK (`mcp` / `fastmcp` in Python, " +
                "`@modelcontextprotocol/sdk` in TypeScript) and define tools.\n" +
                "Pass a target file, directory, --url, or --stdio (run `mcpvet --help` for usage).");
            return 2;
        }
        rawTargets = discovered.map((d) => relative(cwd, d) || d);
        autoDiscovered = true;
    }
    const targets = expandTargets(rawTargets, exclude);
    if (targets.length === 0 && parsed.urls.length === 0 && parsed.stdios.length === 0) {
        console.error("No MCP targets discovered in the specified directory.");
        return 2;
    }
    if (format === "text" && (autoDiscovered || targets.length !== rawTargets.length)) {
        // Say what was picked up, so a surprising target is visible instead of silently linted.
        console.error(`mcpvet discovered ${targets.length} target(s): ${targets.join(", ")}`);
    }
    const catalogs = [];
    const findings = [];
    let targetCount = 0;
    for (const t of targets) {
        targetCount += 1;
        const loaded = loadSourceCatalog(t);
        if (loaded.configText) {
            const mcpCfg = parseMcpConfigText(loaded.configText, t);
            if (parsed.command === "check") {
                findings.push(...lintMcpConfig(mcpCfg, mergedOptions));
            }
            if (parsed.probe) {
                for (const srv of mcpCfg.servers) {
                    if (srv.url) {
                        const cat = await inspectHttpMcpServer(srv.url, {
                            headers: { ...(srv.headers ?? {}), ...parsed.headers },
                            timeoutMs: parsed.timeoutMs,
                        });
                        cat.serverName = cat.serverName ?? srv.name;
                        catalogs.push({ catalog: cat });
                    }
                    else if (srv.command) {
                        const cat = await inspectStdioMcpServer([srv.command, ...(srv.args ?? [])], {
                            env: srv.env,
                            timeoutMs: parsed.timeoutMs,
                        });
                        cat.serverName = cat.serverName ?? srv.name;
                        catalogs.push({ catalog: cat });
                    }
                }
            }
            else if (parsed.command === "budget") {
                console.error(`Note: ${t} is an MCP server config (${mcpCfg.servers.length} server(s)). Pass --probe to connect and measure live tools/list token cost, or pass a tools.json / server.py / server.ts file directly.`);
            }
        }
        else if (loaded.catalog) {
            catalogs.push({ catalog: loaded.catalog, openaiFormatOnly: loaded.openaiFormatOnly });
        }
    }
    for (const url of parsed.urls) {
        targetCount += 1;
        const cat = await inspectHttpMcpServer(url, {
            headers: parsed.headers,
            timeoutMs: parsed.timeoutMs,
        });
        catalogs.push({ catalog: cat });
    }
    for (const cmd of parsed.stdios) {
        targetCount += 1;
        const cat = await inspectStdioMcpServer(cmd, { timeoutMs: parsed.timeoutMs });
        catalogs.push({ catalog: cat });
    }
    const notes = unresolvedNotes(catalogs.map((c) => c.catalog));
    if (parsed.command === "budget") {
        const reports = catalogs.map((c) => computeBudget(c.catalog));
        if (parsed.bases.length > 0) {
            const baseReports = parsed.bases.map((b) => {
                const loaded = loadSourceCatalog(b);
                if (!loaded.catalog) {
                    throw new Error(`--base ${b} is a server config, not a tool catalog: pass a tools.json or a server source file`);
                }
                return computeBudget(loaded.catalog);
            });
            const diff = diffBudgets(baseReports, reports);
            const baseLabel = parsed.bases.join(", ");
            const over = parsed.maxIncrease !== undefined && diff.delta > parsed.maxIncrease;
            const overMessage = over
                ? `the Turn-1 bill grew by ${diff.delta.toLocaleString()} tokens, more than the ${parsed.maxIncrease.toLocaleString()} allowed (--max-increase)`
                : undefined;
            if (format === "json") {
                console.log(JSON.stringify({ tool: "mcpvet", version: VERSION, base: parsed.bases, diff, reports, notes, overLimit: over }, null, 2));
            }
            else if (format === "github") {
                // One annotation on the run: an error over the limit, a warning when it grew, a notice otherwise.
                const level = over ? "error" : diff.delta > 0 ? "warning" : "notice";
                const grew = diff.rows.filter((r) => r.delta > 0).slice(0, 5);
                const detail = grew.map((r) => `${r.name} +${r.delta.toLocaleString()}`).join(", ");
                console.log(`::${level} title=mcpvet Turn-1 bill::${budgetDiffHeadline(diff, baseLabel)}${detail ? ` (${detail})` : ""}`);
            }
            else {
                console.log(formatBudgetDiffText(diff, baseLabel));
                for (const note of notes)
                    console.error(`note: ${note}`);
            }
            if (overMessage)
                console.error(`mcpvet: ${overMessage}`);
            return over ? 1 : 0;
        }
        if (parsed.maxIncrease !== undefined) {
            throw new Error("--max-increase needs a baseline to compare with: add --base <tools.json or server source>");
        }
        if (format === "json") {
            console.log(JSON.stringify({ tool: "mcpvet", version: VERSION, reports, notes }, null, 2));
        }
        else {
            console.log(formatBudgetText(reports));
            for (const note of notes)
                console.error(`note: ${note}`);
        }
        return 0;
    }
    let toolCount = 0;
    for (const { catalog, openaiFormatOnly } of catalogs) {
        toolCount += catalog.tools.length;
        findings.push(...lintCatalog(catalog, {
            ...mergedOptions,
            openaiFormatOnly: openaiFormatOnly ?? mergedOptions.openaiFormatOnly,
        }));
    }
    const output = formatFindings(format, findings, {
        targets: targetCount,
        tools: toolCount,
        notes,
    });
    if (output)
        console.log(output);
    const hasErrors = findings.some((f) => f.severity === "error");
    const hasWarnings = findings.some((f) => f.severity === "warning");
    if (hasErrors || (strict && hasWarnings))
        return 1;
    return 0;
}
async function main() {
    try {
        const parsed = parseCliArgs(process.argv.slice(2));
        if (parsed.command === "help") {
            console.log(HELP);
            return 0;
        }
        if (parsed.command === "version") {
            console.log(VERSION);
            return 0;
        }
        if (parsed.command === "rules") {
            printRules();
            return 0;
        }
        if (parsed.command === "dump") {
            return await runDump(parsed);
        }
        return await runCheckOrBudget(parsed);
    }
    catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`mcpvet error: ${message}`);
        return 2;
    }
}
void main().then((code) => {
    // Set the exit code and let the process end by itself, so output going to a pipe (CI logs,
    // `| jq`, a SARIF file) is always written in full. `process.exit()` can cut it short.
    process.exitCode = code;
    // Safety net: a handle left open must not hang a CI job. Unref'd, so it never delays a clean exit.
    setTimeout(() => process.exit(code), 5_000).unref();
});
