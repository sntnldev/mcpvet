import type { ToolCatalog } from "./types.js";
/**
 * One note per source file whose tools (or server instructions) have parts the static parsers
 * could not read. Those parts are not linted and count as empty in the token budget, so the
 * reader has to be told: a clean report must not be mistaken for a complete one.
 */
export declare function unresolvedNotes(catalogs: readonly ToolCatalog[]): string[];
