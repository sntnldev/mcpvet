import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { McpConfigDocument, McpServerConfigEntry } from "../types.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function findKeyLine(raw: string, key: string): number {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = raw.match(new RegExp(`"${escaped}"\\s*:`));
  if (!m || m.index === undefined) return 1;
  return raw.slice(0, m.index).split("\n").length;
}

export function isMcpConfigObject(parsed: unknown): boolean {
  if (!isRecord(parsed)) return false;
  return isRecord(parsed.mcpServers) || isRecord(parsed.servers);
}

export function parseMcpConfigText(text: string, file: string): McpConfigDocument {
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed)) {
    throw new Error(`${file}: MCP config must be a JSON object`);
  }
  const serverMap = isRecord(parsed.mcpServers)
    ? parsed.mcpServers
    : isRecord(parsed.servers)
      ? parsed.servers
      : null;
  if (!serverMap) {
    throw new Error(`${file}: expected top-level "mcpServers" or "servers" object`);
  }

  const servers: McpServerConfigEntry[] = [];
  for (const [name, entry] of Object.entries(serverMap)) {
    if (!isRecord(entry)) continue;
    const env: Record<string, string> | undefined = isRecord(entry.env)
      ? Object.fromEntries(
          Object.entries(entry.env).filter(([, v]) => typeof v === "string") as [string, string][],
        )
      : undefined;
    const headers: Record<string, string> | undefined = isRecord(entry.headers)
      ? Object.fromEntries(
          Object.entries(entry.headers).filter(([, v]) => typeof v === "string") as [
            string,
            string,
          ][],
        )
      : undefined;
    const args = Array.isArray(entry.args)
      ? entry.args.filter((a): a is string => typeof a === "string")
      : undefined;

    servers.push({
      name,
      command: typeof entry.command === "string" ? entry.command : undefined,
      args,
      url:
        typeof entry.url === "string"
          ? entry.url
          : typeof entry.serverUrl === "string"
            ? entry.serverUrl
            : undefined,
      env,
      headers,
      line: findKeyLine(text, name),
    });
  }

  return { file, servers };
}

export function parseMcpConfigFile(filePath: string): McpConfigDocument {
  return parseMcpConfigText(readFileSync(filePath, "utf8"), filePath);
}

export const DEFAULT_CONFIG_CANDIDATES = [
  ".mcp.json",
  "mcp.json",
  "mcp_config.json",
  ".cursor/mcp.json",
  ".vscode/mcp.json",
] as const;

export function discoverMcpConfigs(cwd: string): string[] {
  const found: string[] = [];
  for (const rel of DEFAULT_CONFIG_CANDIDATES) {
    const abs = resolve(cwd, rel);
    if (existsSync(abs)) found.push(abs);
  }
  return found;
}
