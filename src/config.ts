import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { CheckOptions } from "./types.js";

export interface McpvetConfigFile extends CheckOptions {
  targets?: string[];
  /** Glob patterns left out of auto-discovery (repo-relative), e.g. `["examples/**"]`. */
  exclude?: string[];
  strict?: boolean;
  format?: "text" | "json" | "github" | "sarif";
}

const CONFIG_FILENAMES = [".mcpvet.json", "mcpvet.config.json"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((v): v is string => typeof v === "string");
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function loadProjectConfig(
  cwd: string,
  explicitPath?: string,
): { path: string; config: McpvetConfigFile } | null {
  let targetPath: string | null = null;
  if (explicitPath) {
    targetPath = resolve(cwd, explicitPath);
    if (!existsSync(targetPath)) {
      throw new Error(`Config file not found: ${explicitPath}`);
    }
  } else {
    for (const name of CONFIG_FILENAMES) {
      const candidate = resolve(cwd, name);
      if (existsSync(candidate)) {
        targetPath = candidate;
        break;
      }
    }
  }
  if (!targetPath) return null;

  const parsed: unknown = JSON.parse(readFileSync(targetPath, "utf8"));
  if (!isRecord(parsed)) {
    throw new Error(`${targetPath}: config root must be a JSON object`);
  }

  const format =
    parsed.format === "text" ||
    parsed.format === "json" ||
    parsed.format === "github" ||
    parsed.format === "sarif"
      ? parsed.format
      : undefined;

  return {
    path: targetPath,
    config: {
      targets: asStringArray(parsed.targets),
      exclude: asStringArray(parsed.exclude),
      allowOrigins: asStringArray(parsed.allowOrigins),
      retiredTools: asStringArray(parsed.retiredTools),
      ignoreRules: asStringArray(parsed.ignoreRules),
      maxTools: asNumber(parsed.maxTools),
      maxTokens: asNumber(parsed.maxTokens),
      errorTokens: asNumber(parsed.errorTokens),
      maxToolTokens: asNumber(parsed.maxToolTokens),
      strict: typeof parsed.strict === "boolean" ? parsed.strict : undefined,
      format,
    },
  };
}
