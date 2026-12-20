import { spawn } from "node:child_process";
import { VERSION } from "../version.js";
// The revision that added the tool `title` field. A server answers with the revision it
// speaks; the reply's version is echoed back on later HTTP requests, as the spec asks.
const MCP_PROTOCOL_VERSION = "2025-06-18";
const SIGKILL_AFTER_MS = 1_000;
const MAX_TOOL_PAGES = 20;
function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
function normalizeLiveTool(raw) {
    if (!isRecord(raw) || typeof raw.name !== "string")
        return null;
    return {
        name: raw.name,
        title: typeof raw.title === "string" ? raw.title : undefined,
        description: typeof raw.description === "string" ? raw.description : undefined,
        inputSchema: isRecord(raw.inputSchema) ? raw.inputSchema : undefined,
        annotations: isRecord(raw.annotations) ? raw.annotations : undefined,
    };
}
function extractSseJson(body) {
    const events = [];
    let dataLines = [];
    for (const line of body.split(/\r?\n/)) {
        if (line.startsWith("data:")) {
            dataLines.push(line.slice(5).trim());
        }
        else if (!line.trim() && dataLines.length > 0) {
            const payload = dataLines.join("\n").trim();
            dataLines = [];
            if (payload && payload !== "[DONE]") {
                try {
                    events.push(JSON.parse(payload));
                }
                catch {
                    // ignore non-JSON SSE keepalives
                }
            }
        }
    }
    if (dataLines.length > 0) {
        try {
            events.push(JSON.parse(dataLines.join("\n").trim()));
        }
        catch {
            // ignore
        }
    }
    return events.find((e) => isRecord(e) && ("result" in e || "error" in e)) ?? events[0];
}
async function httpJsonRpc(url, payload, headers, timeoutMs, fetchImpl) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetchImpl(url, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Accept: "application/json, text/event-stream",
                ...headers,
            },
            body: JSON.stringify(payload),
            signal: controller.signal,
        });
        if (!res.ok) {
            const text = await res.text().catch(() => "");
            throw new Error(`HTTP ${res.status} from ${url}: ${text.slice(0, 200)}`);
        }
        const sessionId = res.headers.get("mcp-session-id") ?? undefined;
        if (res.status === 202 || res.status === 204) {
            return { body: null, sessionId };
        }
        const ct = res.headers.get("content-type") ?? "";
        const raw = await res.text();
        if (!raw.trim())
            return { body: null, sessionId };
        const parsed = ct.includes("text/event-stream") ? extractSseJson(raw) : JSON.parse(raw);
        return { body: isRecord(parsed) ? parsed : null, sessionId };
    }
    finally {
        clearTimeout(timer);
    }
}
export async function inspectHttpMcpServer(url, options = {}) {
    const timeoutMs = options.timeoutMs ?? 15_000;
    const fetchImpl = options.fetchImpl ?? fetch;
    const baseHeaders = { ...(options.headers ?? {}) };
    const init = await httpJsonRpc(url, {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: {},
            clientInfo: { name: "mcpvet", version: VERSION },
        },
    }, baseHeaders, timeoutMs, fetchImpl);
    if (init.sessionId) {
        baseHeaders["Mcp-Session-Id"] = init.sessionId;
    }
    const initResult = isRecord(init.body?.result) ? init.body.result : {};
    if (typeof initResult.protocolVersion === "string" && initResult.protocolVersion) {
        baseHeaders["MCP-Protocol-Version"] = initResult.protocolVersion;
    }
    const serverInfo = isRecord(initResult.serverInfo) ? initResult.serverInfo : {};
    const serverName = typeof serverInfo.name === "string" ? serverInfo.name : undefined;
    const serverVersion = typeof serverInfo.version === "string" ? serverInfo.version : undefined;
    const instructions = typeof initResult.instructions === "string" ? initResult.instructions : undefined;
    await httpJsonRpc(url, { jsonrpc: "2.0", method: "notifications/initialized" }, baseHeaders, timeoutMs, fetchImpl).catch(() => undefined);
    // Follow nextCursor pagination across tools/list pages
    const tools = [];
    let cursor;
    let reqId = 2;
    for (let page = 0; page < MAX_TOOL_PAGES; page++) {
        const list = await httpJsonRpc(url, {
            jsonrpc: "2.0",
            id: reqId++,
            method: "tools/list",
            params: cursor ? { cursor } : {},
        }, baseHeaders, timeoutMs, fetchImpl);
        const listResult = isRecord(list.body?.result) ? list.body.result : {};
        const rawTools = Array.isArray(listResult.tools) ? listResult.tools : [];
        for (const raw of rawTools) {
            const normalized = normalizeLiveTool(raw);
            if (normalized)
                tools.push(normalized);
        }
        const nextCursor = typeof listResult.nextCursor === "string" && listResult.nextCursor
            ? listResult.nextCursor
            : undefined;
        if (!nextCursor || nextCursor === cursor)
            break;
        cursor = nextCursor;
    }
    return {
        source: url,
        sourceKind: "http",
        serverName,
        serverVersion,
        instructions,
        tools,
    };
}
function splitCommand(cmd) {
    const tokens = [];
    let cur = "";
    let quote = null;
    for (let i = 0; i < cmd.length; i++) {
        const ch = cmd[i];
        if (quote) {
            if (ch === quote)
                quote = null;
            else
                cur += ch;
        }
        else if (ch === '"' || ch === "'") {
            quote = ch;
        }
        else if (/\s/.test(ch)) {
            if (cur) {
                tokens.push(cur);
                cur = "";
            }
        }
        else {
            cur += ch;
        }
    }
    if (cur)
        tokens.push(cur);
    return tokens;
}
export async function inspectStdioMcpServer(commandOrTokens, options = {}) {
    const tokens = Array.isArray(commandOrTokens) ? commandOrTokens : splitCommand(commandOrTokens);
    if (tokens.length === 0)
        throw new Error("Empty stdio command");
    const timeoutMs = options.timeoutMs ?? 15_000;
    const sourceLabel = tokens.join(" ");
    return new Promise((resolvePromise, rejectPromise) => {
        const child = spawn(tokens[0], tokens.slice(1), {
            stdio: ["pipe", "pipe", "pipe"],
            env: { ...process.env, ...(options.env ?? {}) },
        });
        let stdoutBuf = "";
        let stderrBuf = "";
        let settled = false;
        let initResult = {};
        let expectedListId = 2;
        let pageCount = 0;
        const collectedTools = [];
        const finish = (err, catalog) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            try {
                child.stdin.end();
                child.kill("SIGTERM");
            }
            catch {
                // ignore
            }
            // A server that ignores SIGTERM is killed, so the run ends and nothing is left behind.
            if (child.exitCode === null && child.signalCode === null) {
                const killTimer = setTimeout(() => {
                    try {
                        child.kill("SIGKILL");
                    }
                    catch {
                        // ignore
                    }
                }, SIGKILL_AFTER_MS);
                child.once("exit", () => clearTimeout(killTimer));
            }
            if (err)
                rejectPromise(err);
            else
                resolvePromise(catalog);
        };
        const timer = setTimeout(() => {
            finish(new Error(`Timed out after ${timeoutMs}ms waiting for stdio MCP server: ${sourceLabel}`));
        }, timeoutMs);
        const send = (msg) => {
            if (settled || child.stdin.destroyed)
                return;
            child.stdin.write(JSON.stringify(msg) + "\n");
        };
        // A server that exits early closes its stdin; the `exit` handler reports it.
        child.stdin.on("error", () => undefined);
        child.stderr.on("data", (chunk) => {
            stderrBuf += chunk.toString("utf8");
        });
        child.on("error", (err) => finish(err));
        child.on("exit", (code) => {
            if (!settled) {
                finish(new Error(`MCP stdio server exited with code ${code} before returning tools/list. stderr: ${stderrBuf.slice(0, 300)}`));
            }
        });
        child.stdout.on("data", (chunk) => {
            stdoutBuf += chunk.toString("utf8");
            const lines = stdoutBuf.split(/\r?\n/);
            stdoutBuf = lines.pop() ?? "";
            for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed.startsWith("{"))
                    continue;
                let msg;
                try {
                    msg = JSON.parse(trimmed);
                }
                catch {
                    continue;
                }
                if (!isRecord(msg))
                    continue;
                if (msg.id === 1 && pageCount === 0) {
                    initResult = isRecord(msg.result) ? msg.result : {};
                    send({ jsonrpc: "2.0", method: "notifications/initialized" });
                    send({ jsonrpc: "2.0", id: expectedListId, method: "tools/list", params: {} });
                }
                else if (msg.id === expectedListId) {
                    pageCount += 1;
                    const listResult = isRecord(msg.result) ? msg.result : {};
                    const rawTools = Array.isArray(listResult.tools) ? listResult.tools : [];
                    for (const raw of rawTools) {
                        const normalized = normalizeLiveTool(raw);
                        if (normalized)
                            collectedTools.push(normalized);
                    }
                    const nextCursor = typeof listResult.nextCursor === "string" && listResult.nextCursor
                        ? listResult.nextCursor
                        : undefined;
                    if (nextCursor && pageCount < MAX_TOOL_PAGES) {
                        expectedListId += 1;
                        send({
                            jsonrpc: "2.0",
                            id: expectedListId,
                            method: "tools/list",
                            params: { cursor: nextCursor },
                        });
                    }
                    else {
                        const serverInfo = isRecord(initResult.serverInfo) ? initResult.serverInfo : {};
                        finish(null, {
                            source: sourceLabel,
                            sourceKind: "stdio",
                            serverName: typeof serverInfo.name === "string" ? serverInfo.name : undefined,
                            serverVersion: typeof serverInfo.version === "string" ? serverInfo.version : undefined,
                            instructions: typeof initResult.instructions === "string" ? initResult.instructions : undefined,
                            tools: collectedTools,
                        });
                    }
                }
            }
        });
        send({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
                protocolVersion: MCP_PROTOCOL_VERSION,
                capabilities: {},
                clientInfo: { name: "mcpvet", version: VERSION },
            },
        });
    });
}
