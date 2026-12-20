import { estimateJsonTokens, estimateTokens } from "./tokens.js";
export function computeBudget(catalog) {
    const instructionsText = catalog.instructions ?? "";
    const instructionsBytes = Buffer.byteLength(instructionsText, "utf8");
    const instructionsTokens = estimateTokens(instructionsText);
    const rows = catalog.tools.map((tool) => {
        const descTokens = estimateTokens(tool.description ?? "");
        const schemaOnly = tool.inputSchema ?? {};
        const schemaEst = estimateJsonTokens(schemaOnly);
        const fullEst = estimateJsonTokens({
            name: tool.name,
            title: tool.title,
            description: tool.description,
            inputSchema: tool.inputSchema,
            annotations: tool.annotations,
        });
        return {
            name: tool.name,
            title: tool.title ?? tool.annotations?.title,
            bytes: fullEst.bytes,
            descriptionTokens: descTokens,
            schemaTokens: schemaEst.tokens,
            totalTokens: fullEst.tokens,
            paramCount: Object.keys(tool.inputSchema?.properties ?? {}).length,
        };
    });
    rows.sort((a, b) => b.totalTokens - a.totalTokens);
    const toolsBytes = rows.reduce((sum, r) => sum + r.bytes, 0);
    const toolsTokens = rows.reduce((sum, r) => sum + r.totalTokens, 0);
    const totalBytes = instructionsBytes + toolsBytes;
    const totalTokens = instructionsTokens + toolsTokens;
    return {
        source: catalog.source,
        serverName: catalog.serverName,
        toolCount: catalog.tools.length,
        instructionsBytes,
        instructionsTokens,
        toolsBytes,
        toolsTokens,
        totalBytes,
        totalTokens,
        pctOf128k: Number(((totalTokens / 128_000) * 100).toFixed(2)),
        pctOf200k: Number(((totalTokens / 200_000) * 100).toFixed(2)),
        tools: rows,
    };
}
function padRight(s, width) {
    return s.length >= width ? s : s + " ".repeat(width - s.length);
}
function padLeft(s, width) {
    return s.length >= width ? s : " ".repeat(width - s.length) + s;
}
function sharePct(part, total) {
    if (total <= 0)
        return "0.0%";
    return `${((part / total) * 100).toFixed(1)}%`;
}
export function formatBudgetText(reports) {
    const lines = [];
    let grandTotalTokens = 0;
    let grandTotalBytes = 0;
    let grandToolCount = 0;
    for (const report of reports) {
        grandTotalTokens += report.totalTokens;
        grandTotalBytes += report.totalBytes;
        grandToolCount += report.toolCount;
        const heading = report.serverName
            ? `${report.serverName} (${report.source})`
            : report.source;
        lines.push(`Turn-1 Context Bill — ${heading}`);
        lines.push(`  ${report.toolCount} tool(s) · ~${report.totalTokens.toLocaleString()} est. tokens (${report.totalBytes.toLocaleString()} bytes) · ${report.pctOf128k}% of 128k / ${report.pctOf200k}% of 200k window`);
        lines.push("");
        const nameW = Math.max(20, ...report.tools.map((r) => r.name.length), "server instructions".length);
        lines.push(`  ${padRight("Item", nameW)}  ${padLeft("Est. Tok", 9)}  ${padLeft("Share", 6)}  ${padLeft("Desc", 6)}  ${padLeft("Schema", 7)}  ${padLeft("Params", 6)}  ${padLeft("Bytes", 7)}`);
        lines.push(`  ${"-".repeat(nameW + 53)}`);
        if (report.instructionsTokens > 0) {
            lines.push(`  ${padRight("server instructions", nameW)}  ${padLeft(String(report.instructionsTokens), 9)}  ${padLeft(sharePct(report.instructionsTokens, report.totalTokens), 6)}  ${padLeft("-", 6)}  ${padLeft("-", 7)}  ${padLeft("-", 6)}  ${padLeft(String(report.instructionsBytes), 7)}`);
        }
        for (const row of report.tools) {
            lines.push(`  ${padRight(row.name, nameW)}  ${padLeft(String(row.totalTokens), 9)}  ${padLeft(sharePct(row.totalTokens, report.totalTokens), 6)}  ${padLeft(String(row.descriptionTokens), 6)}  ${padLeft(String(row.schemaTokens), 7)}  ${padLeft(String(row.paramCount), 6)}  ${padLeft(String(row.bytes), 7)}`);
        }
        lines.push("");
    }
    if (reports.length > 1) {
        const pct128 = ((grandTotalTokens / 128_000) * 100).toFixed(2);
        const pct200 = ((grandTotalTokens / 200_000) * 100).toFixed(2);
        lines.push(`TOTAL across ${reports.length} servers (${grandToolCount} tools): ~${grandTotalTokens.toLocaleString()} est. tokens (${grandTotalBytes.toLocaleString()} bytes) · ${pct128}% of 128k / ${pct200}% of 200k`);
    }
    return lines.join("\n");
}
/**
 * Compare the Turn-1 bill of the current server with a baseline (the catalog on the main branch,
 * a committed `tools.json`, the last release). Tools are matched by name across every server given.
 */
export function diffBudgets(base, head) {
    const rowsByName = (reports) => {
        const map = new Map();
        for (const report of reports)
            for (const row of report.tools)
                map.set(row.name, row);
        return map;
    };
    const sum = (reports, pick) => reports.reduce((total, r) => total + pick(r), 0);
    const before = rowsByName(base);
    const after = rowsByName(head);
    const rows = [];
    let unchanged = 0;
    for (const [name, now] of after) {
        const was = before.get(name);
        if (!was) {
            rows.push({
                name,
                change: "added",
                before: 0,
                after: now.totalTokens,
                delta: now.totalTokens,
                descriptionDelta: now.descriptionTokens,
                schemaDelta: now.schemaTokens,
            });
        }
        else if (was.totalTokens === now.totalTokens) {
            unchanged += 1;
        }
        else {
            rows.push({
                name,
                change: now.totalTokens > was.totalTokens ? "grew" : "shrank",
                before: was.totalTokens,
                after: now.totalTokens,
                delta: now.totalTokens - was.totalTokens,
                descriptionDelta: now.descriptionTokens - was.descriptionTokens,
                schemaDelta: now.schemaTokens - was.schemaTokens,
            });
        }
    }
    for (const [name, was] of before) {
        if (after.has(name))
            continue;
        rows.push({
            name,
            change: "removed",
            before: was.totalTokens,
            after: 0,
            delta: -was.totalTokens,
            descriptionDelta: -was.descriptionTokens,
            schemaDelta: -was.schemaTokens,
        });
    }
    rows.sort((a, b) => b.delta - a.delta || a.name.localeCompare(b.name));
    const totalBefore = sum(base, (r) => r.totalTokens);
    const totalAfter = sum(head, (r) => r.totalTokens);
    return {
        before: totalBefore,
        after: totalAfter,
        delta: totalAfter - totalBefore,
        toolsBefore: sum(base, (r) => r.toolCount),
        toolsAfter: sum(head, (r) => r.toolCount),
        instructionsDelta: sum(head, (r) => r.instructionsTokens) - sum(base, (r) => r.instructionsTokens),
        rows,
        unchanged,
    };
}
function signed(n) {
    return n > 0 ? `+${n.toLocaleString()}` : n.toLocaleString();
}
/** One sentence: where the bill stands and which way it moved. */
export function budgetDiffHeadline(diff, baseLabel) {
    const now = `~${diff.after.toLocaleString()} est. tokens`;
    const was = `${baseLabel} (~${diff.before.toLocaleString()})`;
    if (diff.delta === 0)
        return `Turn-1 bill: ${now}, the same as ${was}`;
    const amount = Math.abs(diff.delta).toLocaleString();
    return `Turn-1 bill: ${now}, ${diff.delta > 0 ? "up" : "down"} ${amount} from ${was}`;
}
export function formatBudgetDiffText(diff, baseLabel) {
    const lines = [budgetDiffHeadline(diff, baseLabel)];
    if (diff.delta > 0) {
        lines.push(`Every conversation that connects this server starts ${diff.delta.toLocaleString()} tokens heavier.`);
    }
    else if (diff.delta < 0) {
        lines.push(`Every conversation that connects this server starts ${Math.abs(diff.delta).toLocaleString()} tokens lighter.`);
    }
    if (diff.rows.length > 0 || diff.instructionsDelta !== 0) {
        const nameW = Math.max(19, ...diff.rows.map((r) => r.name.length));
        lines.push("");
        lines.push(`  ${padRight("Change", 8)} ${padRight("Tool", nameW)}  ${padLeft("Before", 7)}  ${padLeft("After", 7)}  ${padLeft("Delta", 7)}  Where`);
        lines.push(`  ${"-".repeat(nameW + 50)}`);
        for (const row of diff.rows) {
            const where = [];
            if (row.change === "grew" || row.change === "shrank") {
                if (row.descriptionDelta !== 0)
                    where.push(`description ${signed(row.descriptionDelta)}`);
                if (row.schemaDelta !== 0)
                    where.push(`schema ${signed(row.schemaDelta)}`);
            }
            lines.push(`  ${padRight(row.change, 8)} ${padRight(row.name, nameW)}  ${padLeft(row.change === "added" ? "-" : row.before.toLocaleString(), 7)}  ${padLeft(row.change === "removed" ? "-" : row.after.toLocaleString(), 7)}  ${padLeft(signed(row.delta), 7)}  ${where.join(", ")}`.trimEnd());
        }
        if (diff.instructionsDelta !== 0) {
            lines.push(`  ${padRight(diff.instructionsDelta > 0 ? "grew" : "shrank", 8)} ${padRight("server instructions", nameW)}  ${padLeft("", 7)}  ${padLeft("", 7)}  ${padLeft(signed(diff.instructionsDelta), 7)}`.trimEnd());
        }
    }
    if (diff.unchanged > 0) {
        lines.push("");
        lines.push(`  ${diff.unchanged} tool(s) unchanged`);
    }
    return lines.join("\n");
}
