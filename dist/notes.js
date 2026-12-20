/**
 * One note per source file whose tools (or server instructions) have parts the static parsers
 * could not read. Those parts are not linted and count as empty in the token budget, so the
 * reader has to be told: a clean report must not be mistaken for a complete one.
 */
export function unresolvedNotes(catalogs) {
    const notes = [];
    for (const catalog of catalogs) {
        const parts = [];
        for (const item of catalog.unresolved ?? []) {
            // "instructions" belongs to the server; a tool whose name could not be read names itself.
            parts.push(item.startsWith("a tool ") ? item : `server ${item}`);
        }
        for (const tool of catalog.tools) {
            if (tool.unresolved && tool.unresolved.length > 0) {
                parts.push(`\`${tool.name}\` (${tool.unresolved.join(", ")})`);
            }
        }
        if (parts.length === 0) {
            if (catalog.tools.length === 0) {
                // A file with nothing in it to check must not read as a file that passed.
                notes.push(`${catalog.source}: no tools were read from this file, so nothing was checked. ` +
                    "mcpvet reads the tools registered in the file it is given. If this server registers them " +
                    "in other files, pass those files or the directory; to check what a client receives, " +
                    "use `mcpvet --stdio \"<command>\"` or `mcpvet --url <url>`.");
            }
            continue;
        }
        notes.push(`${catalog.source}: not read from source, so not checked: ${parts.join("; ")}. ` +
            "These values are built at runtime or defined in another file. " +
            "Check the running server for the full picture: `mcpvet --stdio \"<command>\"` or `mcpvet --url <url>`.");
    }
    return notes;
}
