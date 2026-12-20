import type { ToolCatalog } from "../types.js";
export declare function inspectHttpMcpServer(url: string, options?: {
    headers?: Record<string, string>;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
}): Promise<ToolCatalog>;
export declare function inspectStdioMcpServer(commandOrTokens: string | string[], options?: {
    env?: Record<string, string>;
    timeoutMs?: number;
}): Promise<ToolCatalog>;
