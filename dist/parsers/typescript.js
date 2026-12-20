import { readFileSync } from "node:fs";
/**
 * Zero-dependency static parser for TypeScript / JavaScript `@modelcontextprotocol/sdk` servers.
 *
 * Recognizes the three common SDK styles:
 *   1. `server.registerTool("name", { title, description, inputSchema, annotations }, handler)`
 *   2. `server.tool("name", "description", schema?, annotations?, handler)`
 *   3. `server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [ ... ] }))`
 * plus `new McpServer({ name, version }, { instructions })`.
 *
 * Values are read the way a careful reviewer reads them: string concatenation, template
 * literals, `[...].join()`, same-file `const` references, object spreads and zod call chains
 * (`z.object({...}).optional()`, `.describe()`, `.array()`, `.extend()` ...) are followed.
 *
 * What cannot be read statically (an imported constant, a helper call, a computed value) is
 * never guessed. The schema for that part is left open (`{}`) and its path is recorded in
 * `tool.unresolved`, so the linter stays quiet about it instead of reporting a wrong type or
 * a "missing" description that exists at runtime.
 */
const IDENT_RE = /^[A-Za-z_$][\w$]*/;
const MAX_RESOLVE_DEPTH = 12;
class Unresolved extends Error {
}
function lineNumberAt(text, index) {
    let line = 1;
    for (let i = 0; i < index && i < text.length; i++) {
        if (text.charCodeAt(i) === 10)
            line += 1;
    }
    return line;
}
/** Index just past the string or template literal that starts at `i`. */
function skipQuoted(src, i) {
    const quote = src[i];
    i += 1;
    while (i < src.length) {
        const ch = src[i];
        if (ch === "\\") {
            i += 2;
            continue;
        }
        if (quote === "`" && ch === "$" && src[i + 1] === "{") {
            const close = findMatchingDelim(src, i + 1, "{", "}");
            if (close === -1)
                return src.length;
            i = close + 1;
            continue;
        }
        if (ch === quote)
            return i + 1;
        i += 1;
    }
    return src.length;
}
function skipWsAndComments(src, i) {
    for (;;) {
        while (i < src.length && /\s/.test(src[i]))
            i += 1;
        if (src.startsWith("//", i)) {
            const nl = src.indexOf("\n", i);
            i = nl === -1 ? src.length : nl + 1;
            continue;
        }
        if (src.startsWith("/*", i)) {
            const end = src.indexOf("*/", i + 2);
            i = end === -1 ? src.length : end + 2;
            continue;
        }
        return i;
    }
}
function findMatchingDelim(src, openIdx, openChar, closeChar) {
    let depth = 0;
    let i = openIdx;
    while (i < src.length) {
        const ch = src[i];
        if (ch === "/" && src[i + 1] === "/") {
            const nl = src.indexOf("\n", i);
            if (nl === -1)
                return -1;
            i = nl + 1;
            continue;
        }
        if (ch === "/" && src[i + 1] === "*") {
            const end = src.indexOf("*/", i + 2);
            if (end === -1)
                return -1;
            i = end + 2;
            continue;
        }
        if (ch === '"' || ch === "'" || ch === "`") {
            i = skipQuoted(src, i);
            continue;
        }
        if (ch === openChar)
            depth += 1;
        else if (ch === closeChar) {
            depth -= 1;
            if (depth === 0)
                return i;
        }
        i += 1;
    }
    return -1;
}
/** Split on top-level commas, ignoring commas inside strings, comments and brackets. */
function splitTopLevel(str) {
    const out = [];
    let cur = "";
    let depth = 0;
    let i = 0;
    while (i < str.length) {
        const ch = str[i];
        if (ch === "/" && str[i + 1] === "/") {
            const nl = str.indexOf("\n", i);
            if (nl === -1)
                break;
            i = nl + 1;
            continue;
        }
        if (ch === "/" && str[i + 1] === "*") {
            const end = str.indexOf("*/", i + 2);
            if (end === -1)
                break;
            i = end + 2;
            continue;
        }
        if (ch === '"' || ch === "'" || ch === "`") {
            const end = skipQuoted(str, i);
            cur += str.slice(i, end);
            i = end;
            continue;
        }
        if (ch === "(" || ch === "[" || ch === "{")
            depth += 1;
        else if (ch === ")" || ch === "]" || ch === "}")
            depth -= 1;
        if (ch === "," && depth === 0) {
            if (cur.trim())
                out.push(cur.trim());
            cur = "";
        }
        else {
            cur += ch;
        }
        i += 1;
    }
    if (cur.trim())
        out.push(cur.trim());
    return out;
}
/** Replace comments with spaces (offsets and line numbers are preserved; strings are untouched). */
function blankComments(src) {
    const out = [];
    let i = 0;
    let last = 0;
    const blank = (from, to) => {
        out.push(src.slice(last, from));
        out.push(src.slice(from, to).replace(/[^\n]/g, " "));
        last = to;
    };
    while (i < src.length) {
        const ch = src[i];
        if (ch === '"' || ch === "'" || ch === "`") {
            i = skipQuoted(src, i);
            continue;
        }
        if (ch === "/" && src[i + 1] === "/") {
            // `https://...` inside code never reaches here (it lives in a string), but a regex
            // literal like /a\//g could: only treat `//` as a comment when not preceded by `\`.
            if (src[i - 1] !== "\\") {
                const nl = src.indexOf("\n", i);
                const end = nl === -1 ? src.length : nl;
                blank(i, end);
                i = end;
                continue;
            }
        }
        if (ch === "/" && src[i + 1] === "*") {
            const close = src.indexOf("*/", i + 2);
            const end = close === -1 ? src.length : close + 2;
            blank(i, end);
            i = end;
            continue;
        }
        i += 1;
    }
    out.push(src.slice(last));
    return out.join("");
}
/** Drop a trailing `as const`, `as SomeType` or `satisfies SomeType`, and redundant outer parens. */
function stripWrappers(expr) {
    let s = expr.trim();
    for (;;) {
        const before = s;
        s = s.replace(/\s+(?:as|satisfies)\s+[A-Za-z_$][\w$.<>[\]|&, ]*$/, "").trim();
        if (s.startsWith("(") && findMatchingDelim(s, 0, "(", ")") === s.length - 1) {
            s = s.slice(1, -1).trim();
        }
        if (s === before)
            return s;
    }
}
/** Where the initializer that starts at `start` ends: a top-level `;`, or a newline that completes the statement. */
function findExpressionEnd(src, start) {
    let depth = 0;
    let i = start;
    while (i < src.length) {
        const ch = src[i];
        if (ch === '"' || ch === "'" || ch === "`") {
            i = skipQuoted(src, i);
            continue;
        }
        if (ch === "(" || ch === "[" || ch === "{")
            depth += 1;
        else if (ch === ")" || ch === "]" || ch === "}") {
            depth -= 1;
            if (depth < 0)
                return i;
        }
        else if (depth === 0 && ch === ";") {
            return i;
        }
        else if (depth === 0 && ch === "\n") {
            const prev = src.slice(start, i).trimEnd().slice(-1);
            const next = src[skipWsAndComments(src, i)] ?? "";
            const continuesAfter = /[.+?:|&,)\]}*/=-]/.test(next) && !src.startsWith("//", skipWsAndComments(src, i));
            const continuesBefore = prev === "" || /[+\-*/=([{,.?:|&<>]/.test(prev);
            if (!continuesAfter && !continuesBefore)
                return i;
        }
        i += 1;
    }
    return src.length;
}
function collectConsts(src) {
    const consts = new Map();
    const re = /(?:^|[\n;{}])[ \t]*(?:export[ \t]+)?(?:const|let|var)[ \t]+([A-Za-z_$][\w$]*)[ \t]*(?::[^=\n;]+)?=(?![=>])/g;
    let m;
    while ((m = re.exec(src)) !== null) {
        const start = m.index + m[0].length;
        const end = findExpressionEnd(src, start);
        const init = src.slice(start, end).trim();
        // First definition wins: module-level constants come before handler-local shadows.
        if (init && !consts.has(m[1]))
            consts.set(m[1], init);
    }
    return consts;
}
function withResolving(name, ctx, fn) {
    const init = ctx.consts.get(name);
    if (init === undefined || ctx.resolving.has(name) || ctx.resolving.size > MAX_RESOLVE_DEPTH) {
        throw new Unresolved(name);
    }
    ctx.resolving.add(name);
    try {
        return fn(init);
    }
    finally {
        ctx.resolving.delete(name);
    }
}
/** Decode the escape sequence whose backslash is at `i`; returns the text it stands for and the index after it. */
function decodeEscape(s, i) {
    const next = s[i + 1];
    if (next === undefined)
        return { text: "", end: i + 1 };
    if (next === "n")
        return { text: "\n", end: i + 2 };
    if (next === "r")
        return { text: "\r", end: i + 2 };
    if (next === "t")
        return { text: "\t", end: i + 2 };
    if (next === "\n")
        return { text: "", end: i + 2 }; // line continuation
    if (next === "x" && /^[0-9a-fA-F]{2}$/.test(s.slice(i + 2, i + 4))) {
        return { text: String.fromCharCode(parseInt(s.slice(i + 2, i + 4), 16)), end: i + 4 };
    }
    if (next === "u") {
        if (s[i + 2] === "{") {
            const close = s.indexOf("}", i + 3);
            const hex = close === -1 ? "" : s.slice(i + 3, close);
            if (/^[0-9a-fA-F]{1,6}$/.test(hex)) {
                return { text: String.fromCodePoint(parseInt(hex, 16)), end: close + 1 };
            }
        }
        else if (/^[0-9a-fA-F]{4}$/.test(s.slice(i + 2, i + 6))) {
            return { text: String.fromCharCode(parseInt(s.slice(i + 2, i + 6), 16)), end: i + 6 };
        }
    }
    return { text: next, end: i + 2 };
}
/** Read one quoted JS string that starts at `i`; returns its value and the index after it. */
function readQuotedString(s, i) {
    const q = s[i];
    let body = "";
    i += 1;
    while (i < s.length) {
        const ch = s[i];
        if (ch === "\\") {
            const esc = decodeEscape(s, i);
            body += esc.text;
            i = esc.end;
            continue;
        }
        if (ch === q)
            return { value: body, end: i + 1 };
        body += ch;
        i += 1;
    }
    throw new Unresolved("unterminated string");
}
/** Build the RegExp a regex literal (`/\s+/g`) denotes. Only used for `.replace()` on constant text. */
function parseRegexLiteral(literal) {
    let p = 1;
    let inClass = false;
    while (p < literal.length) {
        const c = literal[p];
        if (c === "\\") {
            p += 2;
            continue;
        }
        if (c === "[")
            inClass = true;
        else if (c === "]")
            inClass = false;
        else if (c === "/" && !inClass)
            break;
        p += 1;
    }
    const flags = literal.slice(p + 1);
    if (p >= literal.length || !/^[dgimsuvy]*$/.test(flags))
        throw new Unresolved("regex");
    try {
        return new RegExp(literal.slice(1, p), flags);
    }
    catch {
        throw new Unresolved("regex");
    }
}
/**
 * Evaluate an expression that should produce a string: literals, `+` concatenation, template
 * literals with resolvable `${...}`, same-file constants, `[..].join()`, `.trim()` and
 * `.replace()` with a literal pattern. Throws `Unresolved` for anything else.
 */
function evalStringValue(exprRaw, ctx) {
    const s = stripWrappers(exprRaw);
    let i = 0;
    const readTemplate = () => {
        let body = "";
        i += 1; // opening backtick
        while (i < s.length) {
            const ch = s[i];
            if (ch === "\\") {
                const esc = decodeEscape(s, i);
                body += esc.text;
                i = esc.end;
                continue;
            }
            if (ch === "$" && s[i + 1] === "{") {
                const close = findMatchingDelim(s, i + 1, "{", "}");
                if (close === -1)
                    throw new Unresolved("template");
                const inner = s.slice(i + 2, close).trim();
                if (/^-?\d+(?:\.\d+)?$/.test(inner)) {
                    body += inner;
                }
                else {
                    const v = evalStringValue(inner, ctx);
                    if (typeof v !== "string")
                        throw new Unresolved("template value");
                    body += v;
                }
                i = close + 1;
                continue;
            }
            if (ch === "`") {
                i += 1;
                return body;
            }
            body += ch;
            i += 1;
        }
        throw new Unresolved("unterminated template");
    };
    const parsePrimary = () => {
        i = skipWsAndComments(s, i);
        const ch = s[i];
        if (ch === '"' || ch === "'") {
            const { value, end } = readQuotedString(s, i);
            i = end;
            return value;
        }
        if (ch === "`")
            return readTemplate();
        if (ch === "(") {
            const close = findMatchingDelim(s, i, "(", ")");
            if (close === -1)
                throw new Unresolved("paren");
            const inner = s.slice(i + 1, close);
            i = close + 1;
            return evalStringValue(inner, ctx);
        }
        if (ch === "[") {
            const close = findMatchingDelim(s, i, "[", "]");
            if (close === -1)
                throw new Unresolved("array");
            const items = splitTopLevel(s.slice(i + 1, close));
            i = close + 1;
            return items.map((item) => {
                const v = evalStringValue(item, ctx);
                if (typeof v !== "string")
                    throw new Unresolved("nested array");
                return v;
            });
        }
        const id = IDENT_RE.exec(s.slice(i));
        if (id) {
            i += id[0].length;
            // Tagged template (`dedent`...``): read the template text as written.
            if (s[i] === "`")
                return readTemplate();
            return withResolving(id[0], ctx, (init) => evalStringValue(init, ctx));
        }
        throw new Unresolved("expression");
    };
    const applyMethod = (val, method, argSrc) => {
        if (method === "join" && Array.isArray(val)) {
            const sep = argSrc.trim() ? evalStringValue(argSrc, ctx) : ",";
            if (typeof sep !== "string")
                throw new Unresolved("join separator");
            return val.join(sep);
        }
        if (typeof val !== "string")
            throw new Unresolved(`.${method}()`);
        if (method === "trim")
            return val.trim();
        if (method === "trimStart")
            return val.trimStart();
        if (method === "trimEnd")
            return val.trimEnd();
        if (method === "replace" || method === "replaceAll") {
            const parts = splitTopLevel(argSrc);
            if (parts.length !== 2)
                throw new Unresolved("replace");
            const replacement = evalStringValue(parts[1], ctx);
            if (typeof replacement !== "string")
                throw new Unresolved("replace");
            const pattern = parts[0].trim();
            if (pattern.startsWith("/"))
                return val.replace(parseRegexLiteral(pattern), replacement);
            const needle = evalStringValue(pattern, ctx);
            if (typeof needle !== "string")
                throw new Unresolved("replace");
            return method === "replaceAll" ? val.split(needle).join(replacement) : val.replace(needle, replacement);
        }
        throw new Unresolved(`.${method}()`);
    };
    const parsePostfix = () => {
        let val = parsePrimary();
        for (;;) {
            const dot = skipWsAndComments(s, i);
            if (s[dot] !== ".")
                return val;
            const nameAt = skipWsAndComments(s, dot + 1);
            const nameM = IDENT_RE.exec(s.slice(nameAt));
            if (!nameM)
                throw new Unresolved("member");
            const open = skipWsAndComments(s, nameAt + nameM[0].length);
            if (s[open] !== "(")
                throw new Unresolved("member access");
            const close = findMatchingDelim(s, open, "(", ")");
            if (close === -1)
                throw new Unresolved("call");
            val = applyMethod(val, nameM[0], s.slice(open + 1, close));
            i = close + 1;
        }
    };
    let acc = parsePostfix();
    for (;;) {
        i = skipWsAndComments(s, i);
        if (s[i] !== "+")
            break;
        i += 1;
        const rhs = parsePostfix();
        if (typeof acc !== "string" || typeof rhs !== "string")
            throw new Unresolved("concat");
        acc = acc + rhs;
    }
    if (skipWsAndComments(s, i) !== s.length)
        throw new Unresolved("trailing");
    return acc;
}
/** A string-valued expression, or `undefined` when it cannot be read statically. */
function evalStringExpr(expr, ctx) {
    try {
        const v = evalStringValue(expr, ctx);
        return typeof v === "string" ? v : undefined;
    }
    catch (err) {
        if (err instanceof Unresolved)
            return undefined;
        throw err;
    }
}
function parseObjectEntries(objLiteral) {
    const s = stripWrappers(objLiteral);
    if (!s.startsWith("{") || findMatchingDelim(s, 0, "{", "}") !== s.length - 1)
        return null;
    const out = [];
    for (const raw of splitTopLevel(s.slice(1, -1))) {
        const entry = raw.trim();
        if (entry.startsWith("...")) {
            out.push({ kind: "spread", expr: entry.slice(3).trim() });
            continue;
        }
        const m = entry.match(/^(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([A-Za-z_$][\w$]*))\s*:\s*([\s\S]+)$/);
        if (m) {
            out.push({ kind: "prop", key: m[1] ?? m[2] ?? m[3], value: m[4].trim() });
        }
        else if (/^[A-Za-z_$][\w$]*$/.test(entry)) {
            out.push({ kind: "shorthand", key: entry });
        }
        // methods, getters and computed keys carry nothing we can read
    }
    return out;
}
function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
/**
 * Evaluate a JSON-like literal (object, array, string, number, boolean, null), following
 * same-file constants and spreads. Parts that cannot be read are dropped and their path is
 * pushed to `unresolved`.
 */
function evalLiteral(exprRaw, ctx, path, unresolved) {
    const s = stripWrappers(exprRaw);
    if (s === "true")
        return true;
    if (s === "false")
        return false;
    if (s === "null")
        return null;
    if (s === "undefined")
        return undefined;
    if (/^-?(?:\d[\d_]*\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(s))
        return Number(s.replace(/_/g, ""));
    if (s.startsWith("{")) {
        const entries = parseObjectEntries(s);
        if (!entries) {
            unresolved.push(path);
            return undefined;
        }
        const out = {};
        for (const e of entries) {
            if (e.kind === "spread") {
                const v = evalLiteral(e.expr, ctx, path, unresolved);
                if (isRecord(v))
                    Object.assign(out, v);
                continue;
            }
            const valueExpr = e.kind === "shorthand" ? e.key : e.value;
            const v = evalLiteral(valueExpr, ctx, `${path}.${e.key}`, unresolved);
            if (v !== undefined)
                out[e.key] = v;
        }
        return out;
    }
    if (s.startsWith("[")) {
        if (findMatchingDelim(s, 0, "[", "]") !== s.length - 1) {
            unresolved.push(path);
            return undefined;
        }
        const out = [];
        for (const item of splitTopLevel(s.slice(1, -1))) {
            if (item.startsWith("...")) {
                const v = evalLiteral(item.slice(3), ctx, path, unresolved);
                if (Array.isArray(v))
                    out.push(...v);
                continue;
            }
            const v = evalLiteral(item, ctx, `${path}[]`, unresolved);
            if (v !== undefined)
                out.push(v);
        }
        return out;
    }
    if (/^[A-Za-z_$][\w$]*$/.test(s)) {
        try {
            return withResolving(s, ctx, (init) => evalLiteral(init, ctx, path, unresolved));
        }
        catch (err) {
            if (!(err instanceof Unresolved))
                throw err;
            unresolved.push(path);
            return undefined;
        }
    }
    const str = evalStringExpr(s, ctx);
    if (str !== undefined)
        return str;
    unresolved.push(path);
    return undefined;
}
function toAnnotations(value) {
    if (!isRecord(value))
        return undefined;
    const out = {};
    if (typeof value.title === "string")
        out.title = value.title;
    for (const key of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"]) {
        if (typeof value[key] === "boolean")
            out[key] = value[key];
    }
    return Object.keys(out).length > 0 ? out : undefined;
}
const ANNOTATION_KEYS = new Set(["title", "readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"]);
/** `head.a(x).b.c(y)` -> { head, calls: [a(x), b, c(y)] }; null when the text is not a pure member chain. */
function parseCallChain(s) {
    const headM = IDENT_RE.exec(s);
    if (!headM)
        return null;
    let i = headM[0].length;
    const calls = [];
    for (;;) {
        i = skipWsAndComments(s, i);
        if (s[i] === "?" && s[i + 1] === ".")
            i += 1;
        if (s[i] !== ".")
            break;
        i = skipWsAndComments(s, i + 1);
        const nameM = IDENT_RE.exec(s.slice(i));
        if (!nameM)
            return null;
        i += nameM[0].length;
        const j = skipWsAndComments(s, i);
        if (s[j] === "(") {
            const close = findMatchingDelim(s, j, "(", ")");
            if (close === -1)
                return null;
            calls.push({ name: nameM[0], args: s.slice(j + 1, close) });
            i = close + 1;
        }
        else {
            calls.push({ name: nameM[0], args: null });
        }
    }
    if (skipWsAndComments(s, i) !== s.length)
        return null;
    return { head: headM[0], calls };
}
const ZOD_BASE_KINDS = new Set([
    "string", "number", "bigint", "boolean", "date", "any", "unknown", "null", "undefined", "void", "never",
    "literal", "enum", "nativeEnum", "array", "set", "tuple", "object", "strictObject", "looseObject",
    "record", "map", "union", "discriminatedUnion", "intersection", "optional", "nullable", "lazy",
    "int", "int32", "float32", "float64", "email", "url", "uuid", "guid", "cuid", "ulid", "datetime",
    "templateLiteral", "custom", "instanceof", "file", "json",
]);
const STRING_FORMATS = {
    email: "email",
    url: "uri",
    uuid: "uuid",
    guid: "uuid",
    datetime: "date-time",
};
function firstArg(args) {
    if (args === null)
        return undefined;
    return splitTopLevel(args)[0];
}
function numericArg(args) {
    const a = firstArg(args);
    if (a === undefined || !/^-?\d[\d_]*(?:\.\d+)?$/.test(a.trim()))
        return undefined;
    return Number(a.trim().replace(/_/g, ""));
}
function makeNullable(schema) {
    if (typeof schema.type === "string")
        return { ...schema, type: [schema.type, "null"] };
    if (Array.isArray(schema.anyOf))
        return { ...schema, anyOf: [...schema.anyOf, { type: "null" }] };
    return schema;
}
function zodShapeToSchema(shapeExpr, ctx, path, unresolved) {
    const s = stripWrappers(shapeExpr);
    if (/^[A-Za-z_$][\w$]*$/.test(s)) {
        try {
            return withResolving(s, ctx, (init) => zodShapeToSchema(init, ctx, path, unresolved));
        }
        catch (err) {
            if (!(err instanceof Unresolved))
                throw err;
            return null;
        }
    }
    // `Base.shape` used as a raw shape
    const shapeOf = s.match(/^([A-Za-z_$][\w$]*)\.shape$/);
    if (shapeOf) {
        const base = parseZod(shapeOf[1], ctx, path, unresolved);
        return base.schema.type === "object" ? base.schema : null;
    }
    if (!s.startsWith("{"))
        return null;
    const entries = parseObjectEntries(s);
    if (!entries)
        return null;
    const properties = {};
    const required = [];
    for (const e of entries) {
        if (e.kind === "spread") {
            const base = zodShapeToSchema(e.expr, ctx, path, unresolved);
            if (base && base.properties) {
                Object.assign(properties, base.properties);
                for (const r of base.required ?? [])
                    if (!required.includes(r))
                        required.push(r);
            }
            else {
                // An unreadable spread means the property list is incomplete.
                unresolved.push(path);
            }
            continue;
        }
        const valueExpr = e.kind === "shorthand" ? e.key : e.value;
        const { schema, optional } = parseZod(valueExpr, ctx, `${path}.${e.key}`, unresolved);
        properties[e.key] = schema;
        const at = required.indexOf(e.key);
        if (optional && at !== -1)
            required.splice(at, 1);
        if (!optional && at === -1)
            required.push(e.key);
    }
    return { type: "object", properties, required };
}
function parseZod(exprRaw, ctx, path, unresolved) {
    const unknown = () => {
        if (!unresolved.includes(path))
            unresolved.push(path);
        return { schema: {}, optional: false };
    };
    const s = stripWrappers(exprRaw);
    const chain = parseCallChain(s);
    if (!chain)
        return unknown();
    let schema;
    let optional = false;
    let idx = 0;
    const calls = chain.calls;
    const headIsConst = ctx.consts.has(chain.head) && chain.head !== "z";
    const looksLikeZod = !headIsConst &&
        (chain.head === "z" || chain.head === "zod" || calls.some((c, n) => n < 2 && ZOD_BASE_KINDS.has(c.name)));
    if (looksLikeZod) {
        let iso = false;
        while (idx < calls.length && calls[idx].args === null) {
            if (calls[idx].name === "iso")
                iso = true;
            idx += 1; // `z.coerce`, `z.iso`
        }
        const base = calls[idx];
        if (!base || base.args === null)
            return unknown();
        idx += 1;
        const arg0 = firstArg(base.args);
        switch (base.name) {
            case "string":
            case "templateLiteral":
                schema = { type: "string" };
                break;
            case "email":
            case "url":
            case "uuid":
            case "guid":
                schema = { type: "string", format: STRING_FORMATS[base.name] };
                break;
            case "cuid":
            case "ulid":
                schema = { type: "string" };
                break;
            case "datetime":
                schema = { type: "string", format: "date-time" };
                break;
            case "date":
                schema = { type: "string", format: iso ? "date" : "date-time" };
                break;
            case "number":
            case "float32":
            case "float64":
                schema = { type: "number" };
                break;
            case "int":
            case "int32":
            case "bigint":
                schema = { type: "integer" };
                break;
            case "boolean":
                schema = { type: "boolean" };
                break;
            case "null":
                schema = { type: "null" };
                break;
            case "any":
            case "unknown":
            case "json":
                schema = {};
                break;
            case "undefined":
            case "void":
            case "never":
                schema = {};
                optional = true;
                break;
            case "literal": {
                const scratch = [];
                const v = arg0 !== undefined ? evalLiteral(arg0, ctx, path, scratch) : undefined;
                if (typeof v === "string")
                    schema = { type: "string", const: v };
                else if (typeof v === "number")
                    schema = { type: "number", const: v };
                else if (typeof v === "boolean")
                    schema = { type: "boolean", const: v };
                else
                    return unknown();
                break;
            }
            case "enum": {
                const scratch = [];
                const v = arg0 !== undefined ? evalLiteral(arg0, ctx, path, scratch) : undefined;
                const values = Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
                schema = values.length > 0 ? { type: "string", enum: values } : { type: "string" };
                break;
            }
            case "array":
            case "set": {
                if (arg0 === undefined)
                    return unknown();
                const inner = parseZod(arg0, ctx, `${path}[]`, unresolved);
                schema = { type: "array", items: inner.schema };
                if (base.name === "set")
                    schema.uniqueItems = true;
                break;
            }
            case "tuple":
                schema = { type: "array", items: {} };
                break;
            case "object":
            case "strictObject":
            case "looseObject": {
                const shape = arg0 !== undefined ? zodShapeToSchema(arg0, ctx, path, unresolved) : null;
                if (!shape)
                    return unknown();
                schema = shape;
                if (base.name === "strictObject")
                    schema.additionalProperties = false;
                if (base.name === "looseObject")
                    schema.additionalProperties = true;
                break;
            }
            case "record": {
                const parts = splitTopLevel(base.args);
                const valueExpr = parts[parts.length - 1];
                const scratch = [];
                const value = valueExpr ? parseZod(valueExpr, ctx, `${path}.*`, scratch).schema : {};
                schema = {
                    type: "object",
                    additionalProperties: Object.keys(value).length > 0 ? value : true,
                };
                break;
            }
            case "union":
            case "discriminatedUnion": {
                const parts = splitTopLevel(base.args);
                const listExpr = stripWrappers(parts[parts.length - 1] ?? "");
                if (!listExpr.startsWith("[") || findMatchingDelim(listExpr, 0, "[", "]") !== listExpr.length - 1) {
                    return unknown();
                }
                const members = splitTopLevel(listExpr.slice(1, -1)).map((m, n) => parseZod(m, ctx, `${path}|${n}`, unresolved).schema);
                const allStringConsts = members.length > 0 && members.every((m) => m.type === "string" && typeof m.const === "string");
                schema = allStringConsts
                    ? { type: "string", enum: members.map((m) => m.const) }
                    : { anyOf: members };
                break;
            }
            case "intersection": {
                const parts = splitTopLevel(base.args);
                schema = { allOf: parts.map((m, n) => parseZod(m, ctx, `${path}&${n}`, unresolved).schema) };
                break;
            }
            case "optional":
            case "nullable": {
                if (arg0 === undefined)
                    return unknown();
                const inner = parseZod(arg0, ctx, path, unresolved);
                schema = base.name === "nullable" ? makeNullable(inner.schema) : inner.schema;
                optional = base.name === "optional" ? true : inner.optional;
                break;
            }
            default:
                // nativeEnum, lazy, custom, instanceof, map, file ...: not readable as JSON Schema here.
                return unknown();
        }
    }
    else {
        // A same-file schema constant, optionally followed by modifiers: `Address.optional()`.
        let resolved;
        try {
            resolved = withResolving(chain.head, ctx, (init) => parseZod(init, ctx, path, unresolved));
        }
        catch (err) {
            if (!(err instanceof Unresolved))
                throw err;
            return unknown();
        }
        schema = { ...resolved.schema };
        optional = resolved.optional;
    }
    for (; idx < calls.length; idx++) {
        const call = calls[idx];
        const arg0 = firstArg(call.args);
        switch (call.name) {
            case "describe": {
                const d = arg0 !== undefined ? evalStringExpr(arg0, ctx) : undefined;
                if (d !== undefined)
                    schema.description = d;
                else if (!unresolved.includes(path))
                    unresolved.push(path);
                break;
            }
            case "meta": {
                const scratch = [];
                const meta = arg0 !== undefined ? evalLiteral(arg0, ctx, path, scratch) : undefined;
                if (isRecord(meta)) {
                    if (typeof meta.description === "string")
                        schema.description = meta.description;
                    if (typeof meta.title === "string")
                        schema.title = meta.title;
                }
                break;
            }
            case "optional":
            case "nullish":
            case "exactOptional":
                optional = true;
                if (call.name === "nullish")
                    schema = makeNullable(schema);
                break;
            case "default":
            case "prefault": {
                optional = true;
                const scratch = [];
                const v = arg0 !== undefined ? evalLiteral(arg0, ctx, path, scratch) : undefined;
                if (v !== undefined && scratch.length === 0)
                    schema.default = v;
                break;
            }
            case "nullable":
                schema = makeNullable(schema);
                break;
            case "int":
                if (schema.type === "number")
                    schema.type = "integer";
                break;
            case "email":
            case "url":
            case "uuid":
            case "datetime":
                if (schema.type === "string")
                    schema.format = STRING_FORMATS[call.name];
                break;
            case "min":
            case "gte":
            case "max":
            case "lte":
            case "length": {
                const n = numericArg(call.args);
                if (n === undefined)
                    break;
                const lower = call.name === "min" || call.name === "gte";
                const t = schema.type;
                if (call.name === "length") {
                    if (t === "string") {
                        schema.minLength = n;
                        schema.maxLength = n;
                    }
                    else if (t === "array") {
                        schema.minItems = n;
                        schema.maxItems = n;
                    }
                }
                else if (t === "number" || t === "integer") {
                    schema[lower ? "minimum" : "maximum"] = n;
                }
                else if (t === "string") {
                    schema[lower ? "minLength" : "maxLength"] = n;
                }
                else if (t === "array") {
                    schema[lower ? "minItems" : "maxItems"] = n;
                }
                break;
            }
            case "array":
                schema = { type: "array", items: schema };
                break;
            case "or": {
                if (arg0 === undefined)
                    break;
                const other = parseZod(arg0, ctx, `${path}|or`, unresolved).schema;
                schema = { anyOf: [schema, other] };
                break;
            }
            case "and": {
                if (arg0 === undefined)
                    break;
                const other = parseZod(arg0, ctx, `${path}&and`, unresolved).schema;
                schema = { allOf: [schema, other] };
                break;
            }
            case "partial":
                if (schema.type === "object")
                    schema.required = [];
                break;
            case "required":
                if (schema.type === "object" && schema.properties)
                    schema.required = Object.keys(schema.properties);
                break;
            case "extend":
            case "safeExtend":
            case "merge": {
                if (schema.type !== "object" || arg0 === undefined)
                    break;
                const extra = call.name === "merge"
                    ? parseZod(arg0, ctx, path, unresolved).schema
                    : zodShapeToSchema(arg0, ctx, path, unresolved);
                if (extra && extra.type === "object" && extra.properties) {
                    const extraRequired = new Set(extra.required ?? []);
                    const overridden = new Set(Object.keys(extra.properties));
                    schema.properties = { ...(schema.properties ?? {}), ...extra.properties };
                    schema.required = [
                        ...(schema.required ?? []).filter((r) => !overridden.has(r)),
                        ...extraRequired,
                    ];
                }
                else if (!unresolved.includes(path)) {
                    unresolved.push(path);
                }
                break;
            }
            case "pick":
            case "omit": {
                if (schema.type !== "object" || !schema.properties || arg0 === undefined)
                    break;
                const scratch = [];
                const mask = evalLiteral(arg0, ctx, path, scratch);
                if (!isRecord(mask)) {
                    if (!unresolved.includes(path))
                        unresolved.push(path);
                    break;
                }
                const keys = new Set(Object.keys(mask));
                const keep = (k) => (call.name === "pick" ? keys.has(k) : !keys.has(k));
                schema.properties = Object.fromEntries(Object.entries(schema.properties).filter(([k]) => keep(k)));
                schema.required = (schema.required ?? []).filter(keep);
                break;
            }
            case "passthrough":
            case "loose":
                if (schema.type === "object")
                    schema.additionalProperties = true;
                break;
            case "strict":
                if (schema.type === "object")
                    schema.additionalProperties = false;
                break;
            default:
                // refine / transform / trim / regex / brand / readonly ...: no effect on the visible schema
                break;
        }
    }
    return { schema, optional };
}
function parseInputSchema(exprRaw, ctx, unresolved) {
    const fail = () => {
        if (!unresolved.includes("inputSchema"))
            unresolved.push("inputSchema");
        return undefined;
    };
    let s = stripWrappers(exprRaw);
    // `zodToJsonSchema(Schema)` / `z.toJSONSchema(Schema)` wrap a zod schema.
    const wrap = s.match(/^(?:zodToJsonSchema|z\.toJSONSchema|toJSONSchema)\s*\(/);
    if (wrap) {
        const open = s.indexOf("(");
        if (findMatchingDelim(s, open, "(", ")") !== s.length - 1)
            return fail();
        const inner = splitTopLevel(s.slice(open + 1, -1))[0];
        if (!inner)
            return fail();
        s = stripWrappers(inner);
    }
    if (/^[A-Za-z_$][\w$]*$/.test(s)) {
        try {
            return withResolving(s, ctx, (init) => parseInputSchema(init, ctx, unresolved));
        }
        catch (err) {
            if (!(err instanceof Unresolved))
                throw err;
            return fail();
        }
    }
    if (s.startsWith("{")) {
        const entries = parseObjectEntries(s);
        if (!entries)
            return fail();
        const typeEntry = entries.find((e) => e.kind === "prop" && e.key === "type");
        if (typeEntry && typeEntry.kind === "prop" && evalStringExpr(typeEntry.value, ctx) !== undefined) {
            // A raw JSON Schema literal: keep every key as written.
            const v = evalLiteral(s, ctx, "inputSchema", unresolved);
            return isRecord(v) ? v : fail();
        }
        // A zod raw shape: `{ query: z.string() }`
        const shape = zodShapeToSchema(s, ctx, "inputSchema", unresolved);
        return shape ? shape : fail();
    }
    const parsed = parseZod(s, ctx, "inputSchema", unresolved);
    if (parsed.schema.type === "object")
        return parsed.schema;
    return fail();
}
/** An object-literal expression (or a constant naming one) as key -> value source, spreads flattened. */
function objectExprMap(exprRaw, ctx) {
    const s = stripWrappers(exprRaw);
    if (/^[A-Za-z_$][\w$]*$/.test(s)) {
        try {
            return withResolving(s, ctx, (init) => objectExprMap(init, ctx));
        }
        catch (err) {
            if (!(err instanceof Unresolved))
                throw err;
            return null;
        }
    }
    const entries = parseObjectEntries(s);
    if (!entries)
        return null;
    const out = new Map();
    for (const e of entries) {
        if (e.kind === "spread") {
            const base = objectExprMap(e.expr, ctx);
            if (base)
                for (const [k, v] of base)
                    out.set(k, v);
        }
        else {
            out.set(e.key, e.kind === "shorthand" ? e.key : e.value);
        }
    }
    return out;
}
function toolFromConfig(name, cfg, ctx, line) {
    const unresolved = [];
    const tool = { name, line };
    const titleExpr = cfg.get("title");
    if (titleExpr !== undefined) {
        const t = evalStringExpr(titleExpr, ctx);
        if (t !== undefined)
            tool.title = t;
        else
            unresolved.push("title");
    }
    const descExpr = cfg.get("description");
    if (descExpr !== undefined) {
        const d = evalStringExpr(descExpr, ctx);
        if (d !== undefined)
            tool.description = d;
        else
            unresolved.push("description");
    }
    const annExpr = cfg.get("annotations");
    if (annExpr !== undefined) {
        const annUnresolved = [];
        const ann = toAnnotations(evalLiteral(annExpr, ctx, "annotations", annUnresolved));
        if (ann)
            tool.annotations = ann;
        if (annUnresolved.length > 0)
            unresolved.push("annotations");
    }
    const schemaExpr = cfg.get("inputSchema") ?? cfg.get("paramsSchema");
    if (schemaExpr !== undefined) {
        const schema = parseInputSchema(schemaExpr, ctx, unresolved);
        if (schema)
            tool.inputSchema = schema;
    }
    if (unresolved.length > 0)
        tool.unresolved = [...new Set(unresolved)];
    return tool;
}
export function parseTypeScriptMcp(text, source) {
    const src = blankComments(text);
    const ctx = { consts: collectConsts(src), resolving: new Set() };
    let serverName;
    let serverVersion;
    let instructions;
    let instructionsLine;
    const catalogUnresolved = [];
    const ctorRe = /new\s+(?:McpServer|Server)\s*(?:<[^>(]*>)?\s*\(/g;
    let cm;
    while ((cm = ctorRe.exec(src)) !== null) {
        const openIdx = cm.index + cm[0].length - 1;
        const closeIdx = findMatchingDelim(src, openIdx, "(", ")");
        if (closeIdx === -1)
            continue;
        const args = splitTopLevel(src.slice(openIdx + 1, closeIdx));
        const info = args[0] ? objectExprMap(args[0], ctx) : null;
        if (info) {
            const n = info.get("name");
            const v = info.get("version");
            if (n !== undefined)
                serverName = evalStringExpr(n, ctx) ?? serverName;
            if (v !== undefined)
                serverVersion = evalStringExpr(v, ctx) ?? serverVersion;
        }
        const opts = args[1] ? objectExprMap(args[1], ctx) : null;
        const instr = opts?.get("instructions");
        if (instr !== undefined) {
            const val = evalStringExpr(instr, ctx);
            if (val !== undefined) {
                instructions = val;
                instructionsLine = lineNumberAt(src, cm.index);
            }
            else if (!catalogUnresolved.includes("instructions")) {
                catalogUnresolved.push("instructions");
            }
        }
    }
    const tools = [];
    // 1. `server.registerTool(...)` and `server.tool(...)`
    const callRe = /\.(registerTool|tool)\s*\(/g;
    let m;
    while ((m = callRe.exec(src)) !== null) {
        const method = m[1];
        const openIdx = m.index + m[0].length - 1;
        const closeIdx = findMatchingDelim(src, openIdx, "(", ")");
        if (closeIdx === -1)
            continue;
        const args = splitTopLevel(src.slice(openIdx + 1, closeIdx));
        if (args.length < 2)
            continue;
        const name = evalStringExpr(args[0], ctx);
        if (!name) {
            // The name is a constant from another file or is built at runtime. The tool is real and
            // it is not checked, so it is named in a note: a registration is never skipped in silence.
            const expr = args[0].trim();
            const last = args[args.length - 1].trim();
            const registers = method === "registerTool" || (args.length >= 3 && /^(?:async\b|function\b|\(|[A-Za-z_$][\w$]*\s*=>)/.test(last));
            if (registers && /^[A-Za-z_$][\w$.]*$/.test(expr)) {
                catalogUnresolved.push(`a tool registered as \`${expr}\` on line ${lineNumberAt(src, m.index)}`);
            }
            continue;
        }
        const line = lineNumberAt(src, m.index);
        if (method === "registerTool") {
            const cfg = objectExprMap(args[1], ctx);
            if (cfg) {
                tools.push(toolFromConfig(name, cfg, ctx, line));
            }
            else {
                // The whole config is out of reach (imported or built at runtime).
                tools.push({ name, line, unresolved: ["title", "description", "annotations", "inputSchema"] });
            }
            continue;
        }
        // `server.tool(name, description?, paramsSchema?, annotations?, handler)`
        const unresolved = [];
        const tool = { name, line };
        const middle = args.slice(1, -1);
        for (let n = 0; n < middle.length; n++) {
            const a = stripWrappers(middle[n]);
            if (n === 0 && tool.description === undefined) {
                const strVal = evalStringExpr(a, ctx);
                if (strVal !== undefined) {
                    tool.description = strVal;
                    continue;
                }
            }
            const asMap = objectExprMap(a, ctx);
            const keys = asMap ? [...asMap.keys()] : [];
            const looksLikeAnnotations = keys.length > 0 && keys.every((k) => ANNOTATION_KEYS.has(k));
            if (looksLikeAnnotations && !tool.annotations) {
                const annUnresolved = [];
                const ann = toAnnotations(evalLiteral(a, ctx, "annotations", annUnresolved));
                if (ann) {
                    tool.annotations = ann;
                    if (ann.title)
                        tool.title = ann.title;
                }
                if (annUnresolved.length > 0)
                    unresolved.push("annotations");
            }
            else if (!tool.inputSchema && !unresolved.includes("inputSchema")) {
                const schema = parseInputSchema(a, ctx, unresolved);
                if (schema)
                    tool.inputSchema = schema;
                else if (n === 0 && middle.length > 1) {
                    // First middle argument was neither a readable string nor a schema: it is the description.
                    const at = unresolved.indexOf("inputSchema");
                    if (at !== -1)
                        unresolved.splice(at, 1);
                    unresolved.push("description");
                }
            }
        }
        if (unresolved.length > 0)
            tool.unresolved = [...new Set(unresolved)];
        tools.push(tool);
    }
    // 2. Low-level SDK: `setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [...] }))`
    const listHandlerRe = /\.setRequestHandler\s*\(\s*ListToolsRequestSchema\b/g;
    let lm;
    while ((lm = listHandlerRe.exec(src)) !== null) {
        const openCall = src.indexOf("(", lm.index);
        const closeCall = findMatchingDelim(src, openCall, "(", ")");
        if (closeCall === -1)
            continue;
        const handlerBody = src.slice(openCall, closeCall + 1);
        // `tools: [ ... ]`, `tools: TOOLS`, or shorthand `{ tools }`
        let listExpr;
        let listOffsetInSrc = openCall;
        const keyed = handlerBody.match(/\btools\s*:\s*/);
        if (keyed && keyed.index !== undefined) {
            const start = keyed.index + keyed[0].length;
            if (handlerBody[start] === "[") {
                const end = findMatchingDelim(handlerBody, start, "[", "]");
                if (end === -1)
                    continue;
                listExpr = handlerBody.slice(start, end + 1);
                listOffsetInSrc = openCall + start;
            }
            else {
                const ident = IDENT_RE.exec(handlerBody.slice(start));
                if (ident)
                    listExpr = ident[0];
            }
        }
        else if (/[{,]\s*tools\s*[,}]/.test(handlerBody)) {
            listExpr = "tools";
        }
        if (!listExpr)
            continue;
        let items = null;
        let itemsInline = false;
        const resolveList = (expr) => {
            const e = stripWrappers(expr);
            if (e.startsWith("[") && findMatchingDelim(e, 0, "[", "]") === e.length - 1) {
                return splitTopLevel(e.slice(1, -1));
            }
            if (/^[A-Za-z_$][\w$]*$/.test(e)) {
                try {
                    return withResolving(e, ctx, (init) => resolveList(init));
                }
                catch (err) {
                    if (!(err instanceof Unresolved))
                        throw err;
                }
            }
            return null;
        };
        items = resolveList(listExpr);
        itemsInline = stripWrappers(listExpr).startsWith("[");
        if (!items)
            continue;
        let searchCursor = listOffsetInSrc;
        for (const item of items) {
            const cfg = objectExprMap(item, ctx);
            if (!cfg)
                continue;
            const nameExpr = cfg.get("name");
            const name = nameExpr !== undefined ? evalStringExpr(nameExpr, ctx) : undefined;
            if (!name)
                continue;
            let line = lineNumberAt(src, lm.index);
            const posInSrc = src.indexOf(name, itemsInline ? searchCursor : 0);
            if (posInSrc !== -1) {
                line = lineNumberAt(src, posInSrc);
                if (itemsInline)
                    searchCursor = posInSrc + name.length;
            }
            tools.push(toolFromConfig(name, cfg, ctx, line));
        }
    }
    return {
        source,
        sourceKind: "typescript",
        serverName,
        serverVersion,
        instructions,
        instructionsLine,
        ...(catalogUnresolved.length > 0 ? { unresolved: catalogUnresolved } : {}),
        tools,
    };
}
export function parseTypeScriptMcpFile(filePath) {
    return parseTypeScriptMcp(readFileSync(filePath, "utf8"), filePath);
}
