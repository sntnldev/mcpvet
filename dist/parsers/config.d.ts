import type { McpConfigDocument } from "../types.js";
export declare function isMcpConfigObject(parsed: unknown): boolean;
export declare function parseMcpConfigText(text: string, file: string): McpConfigDocument;
export declare function parseMcpConfigFile(filePath: string): McpConfigDocument;
export declare const DEFAULT_CONFIG_CANDIDATES: readonly [".mcp.json", "mcp.json", "mcp_config.json", ".cursor/mcp.json", ".vscode/mcp.json"];
export declare function discoverMcpConfigs(cwd: string): string[];
