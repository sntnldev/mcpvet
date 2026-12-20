import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
const CONFIG_FILENAMES = [".mcpvet.json", "mcpvet.config.json"];
function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
function asStringArray(value) {
    if (!Array.isArray(value))
        return undefined;
    return value.filter((v) => typeof v === "string");
}
function asNumber(value) {
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
export function loadProjectConfig(cwd, explicitPath) {
    let targetPath = null;
    if (explicitPath) {
        targetPath = resolve(cwd, explicitPath);
        if (!existsSync(targetPath)) {
            throw new Error(`Config file not found: ${explicitPath}`);
        }
    }
    else {
        for (const name of CONFIG_FILENAMES) {
            const candidate = resolve(cwd, name);
            if (existsSync(candidate)) {
                targetPath = candidate;
                break;
            }
        }
    }
    if (!targetPath)
        return null;
    const parsed = JSON.parse(readFileSync(targetPath, "utf8"));
    if (!isRecord(parsed)) {
        throw new Error(`${targetPath}: config root must be a JSON object`);
    }
    const format = parsed.format === "text" ||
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
