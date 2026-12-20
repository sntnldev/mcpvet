import type { CheckOptions, Finding, McpConfigDocument, ToolCatalog } from "./types.js";
export declare function lintCatalog(catalog: ToolCatalog, options?: CheckOptions): Finding[];
export declare function lintMcpConfig(doc: McpConfigDocument, options?: CheckOptions): Finding[];
