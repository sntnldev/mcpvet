export interface DiscoverOptions {
    /** Glob patterns (repo-relative, POSIX separators) to leave out, e.g. `["examples/**"]`. */
    exclude?: readonly string[];
}
/** `**` crosses directories, `*` and `?` stay inside one path segment. A bare directory name matches everything under it. */
export declare function globToRegExp(glob: string): RegExp;
/** True when the file imports an MCP SDK and defines tools or a server. */
export declare function looksLikeMcpServerSource(fileName: string, text: string): boolean;
/**
 * Find `.mcp.json`-style configs and MCP server source files under a directory.
 *
 * Inside a git repository the file list comes from git, so ignored files are never read.
 * Outside one, the tree is walked with the usual build and dependency folders skipped.
 * Returns absolute paths, sorted.
 */
export declare function discoverTargetsInDirectory(rootDir: string, options?: DiscoverOptions): string[];
