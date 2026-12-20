import { readFileSync } from "node:fs";
import type { JsonSchemaObject, McpTool, ToolAnnotations, ToolCatalog } from "../types.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeAnnotations(raw: unknown): ToolAnnotations | undefined {
  if (!isRecord(raw)) return undefined;
  const out: ToolAnnotations = {};
  for (const [k, v] of Object.entries(raw)) {
    out[k] = v;
  }
  return out;
}

function normalizeTool(raw: unknown): { tool: McpTool; openaiShape: boolean } | null {
  if (!isRecord(raw)) return null;

  // OpenAI function-calling wrapper: { type: "function", function: { name, description, parameters } }
  if (raw.type === "function" && isRecord(raw.function)) {
    const fn = raw.function;
    const name = typeof fn.name === "string" ? fn.name : "";
    const tool: McpTool = {
      name,
      title: typeof fn.title === "string" ? fn.title : (typeof raw.title === "string" ? raw.title : undefined),
      description: typeof fn.description === "string" ? fn.description : undefined,
      inputSchema: isRecord(fn.parameters) ? (fn.parameters as JsonSchemaObject) : undefined,
      annotations: normalizeAnnotations(raw.annotations ?? fn.annotations),
    };
    return { tool, openaiShape: !tool.annotations && !tool.title };
  }

  // Native MCP Tool shape: { name, title?, description?, inputSchema?, annotations? }
  const name = typeof raw.name === "string" ? raw.name : "";
  const schema = isRecord(raw.inputSchema)
    ? (raw.inputSchema as JsonSchemaObject)
    : isRecord(raw.input_schema)
      ? (raw.input_schema as JsonSchemaObject)
      : isRecord(raw.parameters)
        ? (raw.parameters as JsonSchemaObject)
        : undefined;

  return {
    tool: {
      name,
      title: typeof raw.title === "string" ? raw.title : undefined,
      description: typeof raw.description === "string" ? raw.description : undefined,
      inputSchema: schema,
      annotations: normalizeAnnotations(raw.annotations),
    },
    openaiShape: false,
  };
}

export function parseCatalogJsonText(
  text: string,
  source: string,
): { catalog: ToolCatalog; openaiFormatOnly: boolean } {
  const parsed: unknown = JSON.parse(text);

  let rawTools: unknown[] = [];
  let instructions: string | undefined;
  let serverName: string | undefined;
  let serverVersion: string | undefined;

  if (Array.isArray(parsed)) {
    rawTools = parsed;
  } else if (isRecord(parsed)) {
    // Support JSON-RPC envelope `{ jsonrpc: "2.0", result: { tools: [...] } }`
    const container = isRecord(parsed.result) ? parsed.result : parsed;
    if (Array.isArray(container.tools)) {
      rawTools = container.tools;
    } else if (Array.isArray(parsed.tools)) {
      rawTools = parsed.tools;
    } else {
      throw new Error(
        `${source}: expected a JSON array of tools or an object containing a "tools" array`,
      );
    }

    const instr =
      container.instructions ??
      container._server_instructions ??
      parsed.instructions ??
      parsed._server_instructions;
    if (typeof instr === "string") {
      instructions = instr;
    }

    const info = isRecord(container.serverInfo)
      ? container.serverInfo
      : isRecord(parsed.serverInfo)
        ? parsed.serverInfo
        : undefined;
    if (info) {
      if (typeof info.name === "string") serverName = info.name;
      if (typeof info.version === "string") serverVersion = info.version;
    }
  } else {
    throw new Error(`${source}: JSON root must be an object or array`);
  }

  const tools: McpTool[] = [];
  let openaiShapeCount = 0;
  for (const item of rawTools) {
    const normalized = normalizeTool(item);
    if (normalized) {
      tools.push(normalized.tool);
      if (normalized.openaiShape) openaiShapeCount += 1;
    }
  }

  return {
    catalog: {
      source,
      sourceKind: "json",
      serverName,
      serverVersion,
      instructions,
      tools,
    },
    openaiFormatOnly: tools.length > 0 && openaiShapeCount === tools.length,
  };
}

export function parseCatalogJsonFile(filePath: string): {
  catalog: ToolCatalog;
  openaiFormatOnly: boolean;
} {
  const text = readFileSync(filePath, "utf8");
  return parseCatalogJsonText(text, filePath);
}
