import type { CheckOptions } from "./types.js";
export interface McpvetConfigFile extends CheckOptions {
    targets?: string[];
    /** Glob patterns left out of auto-discovery (repo-relative), e.g. `["examples/**"]`. */
    exclude?: string[];
    strict?: boolean;
    format?: "text" | "json" | "github" | "sarif";
}
export declare function loadProjectConfig(cwd: string, explicitPath?: string): {
    path: string;
    config: McpvetConfigFile;
} | null;
