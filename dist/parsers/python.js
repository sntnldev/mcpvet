import { readFileSync } from "node:fs";
/**
 * Zero-dependency static parser for Python FastMCP servers (`@mcp.tool(...)`, `FastMCP(...)`).
 *
 * Handles:
 *  - Google-style `Args:` and Sphinx `:param x:` docstrings
 *  - Pydantic `Field(description="...")`, `Annotated[T, Field(description="...")]`, `Annotated[T, "..."]`
 *  - `Literal[...]` enums, `Optional[T]`, `T | None`, unions, `list[T]`, `dict[K, V]`, dates, UUIDs
 *  - same-file Pydantic models, dataclasses, TypedDicts and Enums used as parameter types
 *  - module-level string constants, implicit concatenation, `textwrap.dedent(...)`, `.strip()`
 *  - `ToolAnnotations(...)` presets, `.model_copy(update={...})`, dict-literal annotations,
 *    and post-registration title propagation helpers
 *  - Multi-line stacked decorators, indented decorators (tools registered inside a function)
 *    and return annotations
 *
 * A type or value that cannot be read statically (imported from another module, computed at
 * runtime) is never guessed: its schema is left open (`{}`) and its path is recorded in
 * `tool.unresolved`, so the linter stays quiet about it instead of reporting a wrong type.
 */
class Unresolved extends Error {
}
const MAX_RESOLVE_DEPTH = 10;
function lineNumberAt(text, index) {
    let line = 1;
    for (let i = 0; i < index && i < text.length; i++) {
        if (text.charCodeAt(i) === 10)
            line += 1;
    }
    return line;
}
function findMatchingDelim(src, openIdx, openChar, closeChar) {
    let depth = 0;
    let i = openIdx;
    while (i < src.length) {
        const ch = src[i];
        if (ch === "#") {
            const nl = src.indexOf("\n", i);
            if (nl === -1)
                return -1;
            i = nl + 1;
            continue;
        }
        if (ch === '"' || ch === "'") {
            const triple = src.slice(i, i + 3) === ch.repeat(3);
            const quote = triple ? ch.repeat(3) : ch;
            i += quote.length;
            while (i < src.length) {
                if (!triple && src[i] === "\\") {
                    i += 2;
                    continue;
                }
                if (src.startsWith(quote, i)) {
                    i += quote.length;
                    break;
                }
                if (triple && src[i] === "\\" && src[i + 1] === ch) {
                    i += 2;
                    continue;
                }
                i += 1;
            }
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
function unescapePythonString(raw) {
    const m = raw.match(/^([rRuUbBfF]{0,2})("""|'''|"|')([\s\S]*)\2$/);
    if (!m)
        return raw;
    const prefix = m[1].toLowerCase();
    const body = m[3];
    if (prefix.includes("r"))
        return body;
    return body.replace(/\\(u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|x[0-9a-fA-F]{2}|[nrt\\'"abfv0\n])/g, (_, esc) => {
        if (esc === "n")
            return "\n";
        if (esc === "r")
            return "\r";
        if (esc === "t")
            return "\t";
        if (esc === "\\")
            return "\\";
        if (esc === "'")
            return "'";
        if (esc === '"')
            return '"';
        if (esc === "\n")
            return "";
        if (esc.startsWith("u") || esc.startsWith("U")) {
            return String.fromCodePoint(parseInt(esc.slice(1), 16));
        }
        if (esc.startsWith("x")) {
            return String.fromCharCode(parseInt(esc.slice(1), 16));
        }
        return esc;
    });
}
/** `textwrap.dedent`: remove the whitespace prefix common to every non-blank line. */
function textwrapDedent(text) {
    const lines = text.split("\n");
    let margin = null;
    for (const line of lines) {
        if (!line.trim())
            continue;
        const indent = line.match(/^[ \t]*/)?.[0] ?? "";
        if (margin === null)
            margin = indent;
        else {
            let n = 0;
            while (n < margin.length && n < indent.length && margin[n] === indent[n])
                n += 1;
            margin = margin.slice(0, n);
        }
    }
    const cut = margin?.length ?? 0;
    return lines.map((l) => (l.trim() ? l.slice(cut) : "")).join("\n");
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
/**
 * Evaluate an expression that should produce a string: literals (including implicit
 * concatenation and `+`), module-level constants, `textwrap.dedent(...)` / `inspect.cleandoc(...)`,
 * `.strip()`, `.replace()` and `sep.join([...])`. Throws `Unresolved` for anything else
 * (f-strings with fields, `.format()`, function calls).
 */
function evalPyStringValue(exprRaw, ctx) {
    const s = exprRaw.trim();
    let i = 0;
    const skipWs = () => {
        for (;;) {
            while (i < s.length && (/\s/.test(s[i]) || s[i] === "\\"))
                i += 1;
            if (s[i] === "#") {
                const nl = s.indexOf("\n", i);
                i = nl === -1 ? s.length : nl + 1;
                continue;
            }
            return;
        }
    };
    const startsLiteral = () => /^[rRuUbBfF]{0,2}["']/.test(s.slice(i, i + 3));
    const readLiteral = () => {
        const start = i;
        let prefix = "";
        while (/[rRuUbBfF]/.test(s[i] ?? "")) {
            prefix += s[i].toLowerCase();
            i += 1;
        }
        const q = s[i];
        const delim = s.startsWith(q.repeat(3), i) ? q.repeat(3) : q;
        i += delim.length;
        while (i < s.length) {
            if (s[i] === "\\") {
                i += 2;
                continue;
            }
            if (s.startsWith(delim, i)) {
                i += delim.length;
                const text = unescapePythonString(s.slice(start, i));
                if (!prefix.includes("f"))
                    return text;
                // An f-string with no replacement fields is still a constant.
                if (/\{(?!\{)/.test(text.replace(/\{\{|\}\}/g, "")))
                    throw new Unresolved("f-string");
                return text.replace(/\{\{/g, "{").replace(/\}\}/g, "}");
            }
            i += 1;
        }
        throw new Unresolved("unterminated string");
    };
    const readSequence = (open, close) => {
        const end = findMatchingDelim(s, i, open, close);
        if (end === -1)
            throw new Unresolved("sequence");
        const inner = s.slice(i + 1, end);
        i = end + 1;
        const parts = splitTopLevelArgs(inner);
        const isTuple = open === "(" && (parts.length > 1 || /,\s*$/.test(inner.trim()));
        if (open === "(" && !isTuple)
            return evalPyStringValue(inner, ctx);
        return parts.map((part) => {
            const v = evalPyStringValue(part, ctx);
            if (typeof v !== "string")
                throw new Unresolved("nested sequence");
            return v;
        });
    };
    const parsePrimary = () => {
        skipWs();
        if (startsLiteral()) {
            let out = readLiteral();
            for (;;) {
                const save = i;
                skipWs();
                if (startsLiteral())
                    out += readLiteral();
                else {
                    i = save;
                    return out;
                }
            }
        }
        if (s[i] === "(")
            return readSequence("(", ")");
        if (s[i] === "[")
            return readSequence("[", "]");
        const idM = /^[A-Za-z_]\w*/.exec(s.slice(i));
        if (!idM)
            throw new Unresolved("expression");
        const name = idM[0];
        if (ctx.consts.has(name)) {
            i += name.length;
            return withResolving(name, ctx, (init) => evalPyStringValue(init, ctx));
        }
        // `textwrap.dedent(...)`, `dedent(...)`, `inspect.cleandoc(...)`
        const callM = /^[A-Za-z_][\w.]*/.exec(s.slice(i));
        const dotted = callM ? callM[0] : name;
        const after = i + dotted.length;
        if (s[after] !== "(")
            throw new Unresolved(dotted);
        const close = findMatchingDelim(s, after, "(", ")");
        if (close === -1)
            throw new Unresolved(dotted);
        const fn = dotted.split(".").pop();
        if (fn !== "dedent" && fn !== "cleandoc")
            throw new Unresolved(dotted);
        const arg = splitTopLevelArgs(s.slice(after + 1, close))[0];
        if (!arg)
            throw new Unresolved(dotted);
        const v = evalPyStringValue(arg, ctx);
        if (typeof v !== "string")
            throw new Unresolved(dotted);
        i = close + 1;
        return fn === "dedent" ? textwrapDedent(v) : dedent(v);
    };
    const parsePostfix = () => {
        let val = parsePrimary();
        for (;;) {
            const save = i;
            skipWs();
            if (s[i] !== ".") {
                i = save;
                return val;
            }
            const nameM = /^[A-Za-z_]\w*/.exec(s.slice(i + 1));
            const open = nameM ? i + 1 + nameM[0].length : -1;
            if (!nameM || s[open] !== "(")
                throw new Unresolved("attribute");
            const close = findMatchingDelim(s, open, "(", ")");
            if (close === -1)
                throw new Unresolved("call");
            const args = splitTopLevelArgs(s.slice(open + 1, close));
            const method = nameM[0];
            if (typeof val !== "string")
                throw new Unresolved(`.${method}()`);
            if ((method === "strip" || method === "lstrip" || method === "rstrip") && args.length === 0) {
                val = method === "strip" ? val.trim() : method === "lstrip" ? val.trimStart() : val.trimEnd();
            }
            else if (method === "join" && args.length === 1) {
                const seq = evalPyStringValue(args[0], ctx);
                if (!Array.isArray(seq))
                    throw new Unresolved("join");
                val = seq.join(val);
            }
            else if (method === "replace" && args.length === 2) {
                const from = evalPyStringValue(args[0], ctx);
                const to = evalPyStringValue(args[1], ctx);
                if (typeof from !== "string" || typeof to !== "string")
                    throw new Unresolved("replace");
                val = val.split(from).join(to);
            }
            else {
                throw new Unresolved(`.${method}()`);
            }
            i = close + 1;
        }
    };
    let acc = parsePostfix();
    for (;;) {
        skipWs();
        if (s[i] !== "+")
            break;
        i += 1;
        const rhs = parsePostfix();
        if (typeof acc !== "string" || typeof rhs !== "string")
            throw new Unresolved("concat");
        acc += rhs;
    }
    skipWs();
    if (i !== s.length)
        throw new Unresolved("trailing");
    return acc;
}
/** A string-valued expression, or `undefined` when it cannot be read statically. */
function evalPythonStringExpr(expr, ctx) {
    try {
        const v = evalPyStringValue(expr, ctx);
        return typeof v === "string" ? v : undefined;
    }
    catch (err) {
        if (err instanceof Unresolved)
            return undefined;
        throw err;
    }
}
function splitTopLevelArgs(argStr) {
    const parts = [];
    let cur = "";
    let depth = 0;
    let i = 0;
    while (i < argStr.length) {
        const ch = argStr[i];
        if (ch === "#") {
            const nl = argStr.indexOf("\n", i);
            if (nl === -1)
                break;
            i = nl + 1;
            continue;
        }
        if (ch === '"' || ch === "'") {
            const triple = argStr.slice(i, i + 3) === ch.repeat(3);
            const delim = triple ? ch.repeat(3) : ch;
            const start = i;
            i += delim.length;
            while (i < argStr.length) {
                if (argStr[i] === "\\") {
                    i += 2;
                    continue;
                }
                if (argStr.startsWith(delim, i)) {
                    i += delim.length;
                    break;
                }
                i += 1;
            }
            cur += argStr.slice(start, i);
            continue;
        }
        if (ch === "(" || ch === "[" || ch === "{")
            depth += 1;
        else if (ch === ")" || ch === "]" || ch === "}")
            depth -= 1;
        if (ch === "," && depth === 0) {
            if (cur.trim())
                parts.push(cur.trim());
            cur = "";
        }
        else {
            cur += ch;
        }
        i += 1;
    }
    if (cur.trim())
        parts.push(cur.trim());
    return parts;
}
function parseKwargs(argStr) {
    const positional = [];
    const kw = {};
    for (const part of splitTopLevelArgs(argStr)) {
        const m = part.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([\s\S]+)$/);
        if (m)
            kw[m[1]] = m[2].trim();
        else
            positional.push(part);
    }
    return { positional, kw };
}
function parseBoolLiteral(val) {
    if (!val)
        return undefined;
    const trimmed = val.trim();
    if (trimmed === "True")
        return true;
    if (trimmed === "False")
        return false;
    return undefined;
}
function parseAnnotationsDictLiteral(expr, ctx) {
    const s = expr.trim();
    if (!s.startsWith("{") || !s.endsWith("}"))
        return undefined;
    const out = {};
    for (const entry of splitTopLevelArgs(s.slice(1, -1))) {
        const m = entry.match(/^["']([A-Za-z_][A-Za-z0-9_]*)["']\s*:\s*([\s\S]+)$/);
        if (!m)
            continue;
        const key = m[1];
        const val = m[2].trim();
        if (key === "title") {
            const t = evalPythonStringExpr(val, ctx);
            if (t !== undefined)
                out.title = t;
        }
        else if (key === "readOnlyHint" ||
            key === "destructiveHint" ||
            key === "idempotentHint" ||
            key === "openWorldHint") {
            const b = parseBoolLiteral(val);
            if (b !== undefined)
                out[key] = b;
        }
    }
    return Object.keys(out).length > 0 ? out : undefined;
}
function parseToolAnnotationsExpr(expr, ctx) {
    const s = expr.trim();
    if (s.startsWith("{"))
        return parseAnnotationsDictLiteral(s, ctx);
    const callMatch = s.match(/ToolAnnotations\s*\(/);
    if (!callMatch || callMatch.index === undefined)
        return undefined;
    const openIdx = callMatch.index + callMatch[0].length - 1;
    const closeIdx = findMatchingDelim(s, openIdx, "(", ")");
    if (closeIdx === -1)
        return undefined;
    const { kw } = parseKwargs(s.slice(openIdx + 1, closeIdx));
    const out = {};
    if (kw.title) {
        const t = evalPythonStringExpr(kw.title, ctx);
        if (t !== undefined)
            out.title = t;
    }
    for (const key of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"]) {
        const b = parseBoolLiteral(kw[key]);
        if (b !== undefined)
            out[key] = b;
    }
    return out;
}
function parseAnnotationPresets(src, ctx) {
    const presets = new Map();
    const re = /^([A-Za-z_][A-Za-z0-9_]*)\s*(?::[^=\n]+)?=\s*(ToolAnnotations\s*\(|\{)/gm;
    let m;
    while ((m = re.exec(src)) !== null) {
        const name = m[1];
        const openChar = m[2].endsWith("(") ? "(" : "{";
        const closeChar = openChar === "(" ? ")" : "}";
        const openIdx = m.index + m[0].length - 1;
        const closeIdx = findMatchingDelim(src, openIdx, openChar, closeChar);
        if (closeIdx === -1)
            continue;
        const ann = parseToolAnnotationsExpr(src.slice(openIdx - (openChar === "(" ? "ToolAnnotations".length : 0), closeIdx + 1), ctx);
        if (ann && Object.keys(ann).some((k) => k.endsWith("Hint") || k === "title")) {
            presets.set(name, ann);
        }
    }
    return presets;
}
/** Index of a top-level `=` (not `==`, `<=`, `>=`, `!=`) outside strings and brackets, or -1. */
function topLevelAssign(expr) {
    let depth = 0;
    let i = 0;
    while (i < expr.length) {
        const ch = expr[i];
        if (ch === '"' || ch === "'") {
            i = skipPyString(expr, i);
            continue;
        }
        if (ch === "(" || ch === "[" || ch === "{")
            depth += 1;
        else if (ch === ")" || ch === "]" || ch === "}")
            depth -= 1;
        else if (ch === "=" && depth === 0 && expr[i + 1] !== "=" && !/[=!<>]/.test(expr[i - 1] ?? ""))
            return i;
        i += 1;
    }
    return -1;
}
/** Index just past the Python string literal whose opening quote is at `i`. */
function skipPyString(src, i) {
    const ch = src[i];
    const delim = src.startsWith(ch.repeat(3), i) ? ch.repeat(3) : ch;
    i += delim.length;
    while (i < src.length) {
        if (src[i] === "\\") {
            i += 2;
            continue;
        }
        if (src.startsWith(delim, i))
            return i + delim.length;
        if (delim.length === 1 && src[i] === "\n")
            return i; // unterminated single-line string
        i += 1;
    }
    return src.length;
}
/** Index of the newline that ends the logical line starting at `start` (brackets and strings may span lines). */
function statementEnd(src, start) {
    let depth = 0;
    let i = start;
    while (i < src.length) {
        const ch = src[i];
        if (ch === "#") {
            const nl = src.indexOf("\n", i);
            if (nl === -1)
                return src.length;
            i = nl;
            continue;
        }
        if (ch === '"' || ch === "'") {
            i = skipPyString(src, i);
            continue;
        }
        if (ch === "\\" && src[i + 1] === "\n") {
            i += 2;
            continue;
        }
        if (ch === "(" || ch === "[" || ch === "{")
            depth += 1;
        else if (ch === ")" || ch === "]" || ch === "}")
            depth -= 1;
        else if (ch === "\n" && depth <= 0)
            return i;
        i += 1;
    }
    return src.length;
}
function collectModuleConsts(src) {
    const consts = new Map();
    const re = /^(?:type[ \t]+)?([A-Za-z_]\w*)[ \t]*(?::[ \t]*[^=\n]+)?=(?!=)[ \t]*/gm;
    let m;
    while ((m = re.exec(src)) !== null) {
        const start = m.index + m[0].length;
        const init = src.slice(start, statementEnd(src, start)).trim();
        if (init && !consts.has(m[1]))
            consts.set(m[1], init);
    }
    return consts;
}
function collectClasses(src) {
    const classes = new Map();
    const re = /^([ \t]*)class[ \t]+([A-Za-z_]\w*)[ \t]*(\()?/gm;
    let m;
    while ((m = re.exec(src)) !== null) {
        let i = m.index + m[0].length;
        let basesSrc = "";
        if (m[3]) {
            const close = findMatchingDelim(src, i - 1, "(", ")");
            if (close === -1)
                continue;
            basesSrc = src.slice(i, close);
            i = close + 1;
        }
        const colon = src.indexOf(":", i);
        if (colon === -1 || src.slice(i, colon).trim() !== "")
            continue;
        const { positional, kw } = parseKwargs(basesSrc);
        const before = src.slice(0, m.index);
        const isDataclass = /@(?:[\w.]*\.)?dataclass\b[^\n]*(?:\n[ \t]*@[^\n]*)*\s*$/.test(before);
        const classIndent = m[1].length;
        const fields = [];
        const members = [];
        let pos = src.indexOf("\n", colon);
        pos = pos === -1 ? src.length : pos + 1;
        let bodyIndent = -1;
        while (pos < src.length) {
            const nl = src.indexOf("\n", pos);
            const lineEnd = nl === -1 ? src.length : nl;
            const line = src.slice(pos, lineEnd);
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith("#")) {
                pos = lineEnd + 1;
                continue;
            }
            const indent = line.match(/^[ \t]*/)?.[0].length ?? 0;
            if (indent <= classIndent)
                break;
            if (bodyIndent === -1)
                bodyIndent = indent;
            const stmtEnd = statementEnd(src, pos);
            if (indent === bodyIndent) {
                const stmt = src.slice(pos + indent, stmtEnd);
                const ann = stmt.match(/^([A-Za-z_]\w*)[ \t]*:[ \t]*([\s\S]+)$/);
                if (ann) {
                    const eq = topLevelAssign(ann[2]);
                    fields.push({
                        name: ann[1],
                        type: (eq === -1 ? ann[2] : ann[2].slice(0, eq)).trim(),
                        default: eq === -1 ? undefined : ann[2].slice(eq + 1).trim(),
                    });
                }
                else {
                    const asg = stmt.match(/^([A-Za-z_]\w*)[ \t]*=(?!=)[ \t]*([\s\S]+)$/);
                    if (asg)
                        members.push({ name: asg[1], value: asg[2].trim() });
                }
            }
            pos = stmtEnd + 1;
        }
        classes.set(m[2], {
            name: m[2],
            bases: positional.map((b) => b.split(".").pop() ?? b),
            isDataclass,
            totalFalse: kw.total?.trim() === "False",
            fields,
            members,
        });
    }
    return classes;
}
const ENUM_BASES = new Set(["Enum", "StrEnum", "IntEnum", "Flag", "IntFlag"]);
const MODEL_BASES = new Set(["BaseModel", "TypedDict", "NamedTuple", "BaseSettings", "SQLModel"]);
function classKind(cls, ctx, seen = new Set()) {
    if (seen.has(cls.name))
        return null;
    seen.add(cls.name);
    if (cls.bases.some((b) => ENUM_BASES.has(b)))
        return "enum";
    if (cls.isDataclass || cls.bases.some((b) => MODEL_BASES.has(b)))
        return "model";
    for (const b of cls.bases) {
        const parent = ctx.classes.get(b);
        const kind = parent ? classKind(parent, ctx, seen) : null;
        if (kind)
            return kind;
    }
    return null;
}
function parsePyLiteral(exprRaw, ctx) {
    const s = exprRaw.trim();
    if (s === "None")
        return { ok: true, value: null };
    if (s === "True")
        return { ok: true, value: true };
    if (s === "False")
        return { ok: true, value: false };
    if (/^-?\d[\d_]*$/.test(s) || /^-?(?:\d[\d_]*\.\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(s)) {
        return { ok: true, value: Number(s.replace(/_/g, "")) };
    }
    if (s === "[]" || s === "()")
        return { ok: true, value: [] };
    if (s === "{}")
        return { ok: true, value: {} };
    const str = evalPythonStringExpr(s, ctx);
    if (str !== undefined)
        return { ok: true, value: str };
    return { ok: false };
}
const FIELD_NUMERIC_CONSTRAINTS = {
    ge: "minimum",
    le: "maximum",
    gt: "exclusiveMinimum",
    lt: "exclusiveMaximum",
    min_length: "minLength",
    max_length: "maxLength",
    multiple_of: "multipleOf",
};
function parseFieldCall(expr, ctx) {
    if (!expr)
        return undefined;
    const fieldMatch = expr.match(/\bField\s*\(/);
    if (!fieldMatch || fieldMatch.index === undefined)
        return undefined;
    const openIdx = fieldMatch.index + fieldMatch[0].length - 1;
    const closeIdx = findMatchingDelim(expr, openIdx, "(", ")");
    if (closeIdx === -1)
        return undefined;
    const { positional, kw } = parseKwargs(expr.slice(openIdx + 1, closeIdx));
    const info = { constraints: {} };
    if (kw.description)
        info.description = evalPythonStringExpr(kw.description, ctx);
    const defaultExpr = kw.default ?? positional[0];
    if (defaultExpr !== undefined) {
        if (defaultExpr.trim() === "...")
            info.hasDefault = false;
        else {
            info.hasDefault = true;
            info.defaultExpr = defaultExpr;
        }
    }
    else if (kw.default_factory) {
        info.hasDefault = true;
    }
    for (const [pyName, schemaName] of Object.entries(FIELD_NUMERIC_CONSTRAINTS)) {
        const raw = kw[pyName]?.trim();
        if (raw && /^-?\d[\d_]*(?:\.\d+)?$/.test(raw))
            info.constraints[schemaName] = Number(raw.replace(/_/g, ""));
    }
    if (kw.pattern) {
        const pat = evalPythonStringExpr(kw.pattern, ctx);
        if (pat !== undefined)
            info.constraints.pattern = pat;
    }
    return info;
}
/** Split `A | B | None` on top-level pipes. */
function splitTopLevelPipes(t) {
    const parts = [];
    let depth = 0;
    let cur = "";
    let i = 0;
    while (i < t.length) {
        const ch = t[i];
        if (ch === '"' || ch === "'") {
            const end = skipPyString(t, i);
            cur += t.slice(i, end);
            i = end;
            continue;
        }
        if (ch === "(" || ch === "[" || ch === "{")
            depth += 1;
        else if (ch === ")" || ch === "]" || ch === "}")
            depth -= 1;
        if (ch === "|" && depth === 0) {
            parts.push(cur.trim());
            cur = "";
        }
        else {
            cur += ch;
        }
        i += 1;
    }
    parts.push(cur.trim());
    return parts.filter(Boolean);
}
const PRIMITIVE_TYPES = {
    str: { type: "string" },
    int: { type: "integer" },
    float: { type: "number" },
    bool: { type: "boolean" },
    bytes: { type: "string", format: "binary" },
    None: { type: "null" },
    NoneType: { type: "null" },
    Any: {},
    object: {},
    datetime: { type: "string", format: "date-time" },
    date: { type: "string", format: "date" },
    time: { type: "string", format: "time" },
    timedelta: { type: "string", format: "duration" },
    UUID: { type: "string", format: "uuid" },
    UUID4: { type: "string", format: "uuid" },
    EmailStr: { type: "string", format: "email" },
    AnyUrl: { type: "string", format: "uri" },
    AnyHttpUrl: { type: "string", format: "uri" },
    HttpUrl: { type: "string", format: "uri" },
    Path: { type: "string", format: "path" },
    PurePath: { type: "string", format: "path" },
    FilePath: { type: "string", format: "file-path" },
    DirectoryPath: { type: "string", format: "directory-path" },
    Decimal: { anyOf: [{ type: "number" }, { type: "string" }] },
};
const ARRAY_TYPES = new Set([
    "list", "List", "Sequence", "MutableSequence", "Iterable", "Collection", "deque",
    "set", "Set", "frozenset", "FrozenSet", "AbstractSet", "tuple", "Tuple",
]);
const UNIQUE_ARRAY_TYPES = new Set(["set", "Set", "frozenset", "FrozenSet", "AbstractSet"]);
const OBJECT_TYPES = new Set(["dict", "Dict", "Mapping", "MutableMapping", "OrderedDict", "defaultdict"]);
function pyTypeToJsonSchema(typeExpr, ctx, path, unresolved) {
    const unknown = () => {
        if (!unresolved.includes(path))
            unresolved.push(path);
        return { schema: {} };
    };
    // An un-annotated parameter accepts anything.
    if (!typeExpr || !typeExpr.trim())
        return { schema: {} };
    let t = typeExpr.trim();
    if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
        t = t.slice(1, -1).trim(); // forward reference
    }
    const members = splitTopLevelPipes(t);
    if (members.length > 1) {
        const nonNull = members.filter((m) => m !== "None");
        if (nonNull.length === 1)
            return pyTypeToJsonSchema(nonNull[0], ctx, path, unresolved);
        const parts = nonNull.map((m) => pyTypeToJsonSchema(m, ctx, path, unresolved));
        return {
            schema: { anyOf: parts.map((p) => p.schema) },
            description: parts.find((p) => p.description)?.description,
        };
    }
    const bracket = t.indexOf("[");
    const rawHead = (bracket === -1 ? t : t.slice(0, bracket)).trim();
    const head = rawHead.split(".").pop() ?? rawHead;
    if (!/^[A-Za-z_]\w*$/.test(head))
        return unknown();
    const hasArgs = bracket !== -1;
    if (hasArgs && findMatchingDelim(t, bracket, "[", "]") !== t.length - 1)
        return unknown();
    const args = hasArgs ? splitTopLevelArgs(t.slice(bracket + 1, -1)) : [];
    if (head === "Annotated" && args.length >= 1) {
        const inner = pyTypeToJsonSchema(args[0], ctx, path, unresolved);
        let description = inner.description;
        let field = inner.field;
        for (const meta of args.slice(1)) {
            const info = parseFieldCall(meta, ctx);
            if (info) {
                field = info;
                if (info.description)
                    description = info.description;
                continue;
            }
            const bare = evalPythonStringExpr(meta, ctx);
            if (bare)
                description = bare;
        }
        return { ...inner, description, field };
    }
    if ((head === "Optional" || head === "Required" || head === "ReadOnly" || head === "Final") && args.length === 1) {
        return pyTypeToJsonSchema(args[0], ctx, path, unresolved);
    }
    if (head === "NotRequired" && args.length === 1) {
        return { ...pyTypeToJsonSchema(args[0], ctx, path, unresolved), notRequired: true };
    }
    if (head === "ClassVar" || head === "InitVar")
        return { schema: {}, skip: true };
    if (head === "Union" && args.length >= 1) {
        return pyTypeToJsonSchema(args.join(" | "), ctx, path, unresolved);
    }
    if (head === "Literal" && hasArgs) {
        const values = [];
        for (const item of args) {
            const lit = parsePyLiteral(item, ctx);
            if (lit.ok && (typeof lit.value === "string" || typeof lit.value === "number" || typeof lit.value === "boolean")) {
                values.push(lit.value);
            }
        }
        if (values.length === 0)
            return unknown();
        const baseType = values.every((v) => typeof v === "number")
            ? "integer"
            : values.every((v) => typeof v === "boolean")
                ? "boolean"
                : "string";
        return { schema: { type: baseType, enum: values } };
    }
    if (!hasArgs && head in PRIMITIVE_TYPES)
        return { schema: { ...PRIMITIVE_TYPES[head] } };
    if (ARRAY_TYPES.has(head)) {
        const schema = { type: "array" };
        if (UNIQUE_ARRAY_TYPES.has(head))
            schema.uniqueItems = true;
        if (args.length > 0) {
            const isTuple = head === "tuple" || head === "Tuple";
            const homogeneous = !isTuple || (args.length === 2 && args[1].trim() === "...");
            schema.items = homogeneous ? pyTypeToJsonSchema(args[0], ctx, `${path}[]`, unresolved).schema : {};
        }
        return { schema };
    }
    if (OBJECT_TYPES.has(head)) {
        const schema = { type: "object" };
        if (args.length === 2) {
            const scratch = [];
            const value = pyTypeToJsonSchema(args[1], ctx, `${path}.*`, scratch).schema;
            schema.additionalProperties = Object.keys(value).length > 0 ? value : true;
        }
        return { schema };
    }
    if (!hasArgs) {
        const cls = ctx.classes.get(head);
        if (cls) {
            const schema = classToSchema(cls, ctx, path, unresolved);
            return schema ? { schema } : unknown();
        }
        // A same-file type alias: `Severity = Literal["minor", "severe"]`
        if (ctx.consts.has(head)) {
            try {
                return withResolving(head, ctx, (init) => {
                    if (/^[rRuUbBfF]{0,2}["']/.test(init) || /^[-\d{(]/.test(init))
                        throw new Unresolved(head);
                    const newType = init.match(/^NewType\s*\(/);
                    if (newType) {
                        const close = findMatchingDelim(init, init.indexOf("("), "(", ")");
                        const target = close === -1 ? undefined : splitTopLevelArgs(init.slice(init.indexOf("(") + 1, close))[1];
                        if (!target)
                            throw new Unresolved(head);
                        return pyTypeToJsonSchema(target, ctx, path, unresolved);
                    }
                    const scratch = [];
                    const aliased = pyTypeToJsonSchema(init, ctx, path, scratch);
                    if (scratch.length > 0)
                        throw new Unresolved(head);
                    return aliased;
                });
            }
            catch (err) {
                if (!(err instanceof Unresolved))
                    throw err;
            }
        }
    }
    return unknown();
}
function classToSchema(cls, ctx, path, unresolved) {
    const guard = `class:${cls.name}`;
    if (ctx.resolving.has(guard) || ctx.resolving.size > MAX_RESOLVE_DEPTH)
        return null;
    const kind = classKind(cls, ctx);
    if (kind === "enum") {
        const values = [];
        for (const member of cls.members) {
            if (member.name.startsWith("_"))
                continue;
            const lit = parsePyLiteral(member.value, ctx);
            if (lit.ok && (typeof lit.value === "string" || typeof lit.value === "number"))
                values.push(lit.value);
        }
        if (values.length === 0)
            return null; // `auto()` members and the like
        return { type: values.every((v) => typeof v === "number") ? "integer" : "string", enum: values };
    }
    if (kind === "model") {
        ctx.resolving.add(guard);
        try {
            const properties = {};
            const required = [];
            for (const base of cls.bases) {
                const parent = ctx.classes.get(base);
                if (!parent || classKind(parent, ctx) !== "model")
                    continue;
                const inherited = classToSchema(parent, ctx, path, unresolved);
                if (inherited?.properties) {
                    Object.assign(properties, inherited.properties);
                    for (const r of inherited.required ?? [])
                        if (!required.includes(r))
                            required.push(r);
                }
            }
            for (const f of cls.fields) {
                if (f.name.startsWith("_") || f.name === "model_config")
                    continue;
                const r = fieldToSchema(f.type, f.default, ctx, `${path}.${f.name}`, unresolved);
                if (!r)
                    continue;
                properties[f.name] = r.schema;
                const at = required.indexOf(f.name);
                const isRequired = r.required && !cls.totalFalse;
                if (!isRequired && at !== -1)
                    required.splice(at, 1);
                if (isRequired && at === -1)
                    required.push(f.name);
            }
            return { type: "object", properties, required };
        }
        finally {
            ctx.resolving.delete(guard);
        }
    }
    return null;
}
/** One parameter or model field: its JSON Schema, and whether a value must be supplied. */
function fieldToSchema(typeExpr, defaultExpr, ctx, path, unresolved) {
    const typed = pyTypeToJsonSchema(typeExpr, ctx, path, unresolved);
    if (typed.skip)
        return null;
    const schema = { ...typed.schema };
    let description = typed.description;
    let required = !typed.notRequired;
    const setDefault = (expr) => {
        const lit = parsePyLiteral(expr, ctx);
        if (lit.ok)
            schema.default = lit.value;
    };
    const applyField = (info) => {
        Object.assign(schema, info.constraints);
        if (!description && info.description)
            description = info.description;
        if (info.hasDefault === true) {
            required = false;
            if (info.defaultExpr !== undefined)
                setDefault(info.defaultExpr);
        }
        else if (info.hasDefault === false) {
            required = true;
        }
    };
    if (typed.field)
        applyField(typed.field);
    if (defaultExpr !== undefined) {
        const rhsField = parseFieldCall(defaultExpr, ctx);
        if (rhsField) {
            // `x: int = Field(description="...")` has no default: the value is still required.
            applyField(rhsField);
        }
        else {
            required = false;
            setDefault(defaultExpr);
        }
    }
    if (description)
        schema.description = description;
    return { schema, required };
}
function dedent(text) {
    const lines = text.split("\n");
    if (lines.length <= 1)
        return text.trim();
    let minIndent = Infinity;
    for (let i = 1; i < lines.length; i++) {
        const line = lines[i];
        if (!line.trim())
            continue;
        const indent = line.match(/^[ \t]*/)?.[0].length ?? 0;
        if (indent < minIndent)
            minIndent = indent;
    }
    if (!Number.isFinite(minIndent))
        minIndent = 0;
    return [
        lines[0].trim(),
        ...lines.slice(1).map((l) => (l.trim() ? l.slice(minIndent) : "")),
    ]
        .join("\n")
        .trim();
}
function splitDocstring(rawDoc) {
    const doc = dedent(rawDoc);
    const argDocs = {};
    // Parse Sphinx `:param name: description` directives
    for (const m of doc.matchAll(/^:param\s+([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.+)$/gm)) {
        argDocs[m[1]] = m[2].trim();
    }
    const argsIdx = doc.search(/\nArgs:\s*\n/);
    const head = argsIdx === -1 ? doc : doc.slice(0, argsIdx);
    let tail = "";
    if (argsIdx !== -1) {
        const rest = doc.slice(argsIdx + 1);
        const tailMatch = rest.match(/\n((?:Returns|Raises|Examples|Notes):\s*\n[\s\S]*)$/);
        if (tailMatch)
            tail = tailMatch[1].trim();
        const body = rest
            .replace(/^Args:\s*\n/, "")
            .split(/\n(?:Returns|Raises|Examples|Notes):\s*\n/)[0];
        let current = null;
        for (const line of body.split("\n")) {
            const m = line.match(/^\s+([A-Za-z_][A-Za-z0-9_]*)(?:\s*\([^)]*\))?\s*:\s*(.*)$/);
            if (m) {
                current = m[1];
                argDocs[current] = m[2].trim();
            }
            else if (current && line.trim()) {
                argDocs[current] = `${argDocs[current]} ${line.trim()}`.trim();
            }
        }
    }
    const description = [head.trim(), tail].filter(Boolean).join("\n\n");
    return { description, argDocs };
}
function extractLeadingDocstring(src, bodyStartIdx) {
    let i = bodyStartIdx;
    while (i < src.length && /[ \t\r\n]/.test(src[i]))
        i += 1;
    const prefixMatch = src.slice(i, i + 5).match(/^([rRuU]{0,2})("""|'''|"|')/);
    if (!prefixMatch)
        return undefined;
    const quote = prefixMatch[2];
    const start = i;
    i += prefixMatch[0].length;
    while (i < src.length) {
        if (src[i] === "\\") {
            i += 2;
            continue;
        }
        if (src.startsWith(quote, i)) {
            i += quote.length;
            return unescapePythonString(src.slice(start, i));
        }
        i += 1;
    }
    return undefined;
}
/** Skip stacked decorators (including multi-line `@foo(\n...\n)`), comments, and blank lines. */
function skipDecoratorsToDef(src, startIdx) {
    let i = startIdx;
    while (i < src.length) {
        while (i < src.length && /[ \t\r\n]/.test(src[i]))
            i += 1;
        if (src[i] === "#") {
            const nl = src.indexOf("\n", i);
            if (nl === -1)
                return null;
            i = nl + 1;
            continue;
        }
        if (src[i] === "@") {
            // Advance to newline or matching `)` if decorator has call arguments
            i += 1;
            while (i < src.length && src[i] !== "\n" && src[i] !== "(")
                i += 1;
            if (src[i] === "(") {
                const close = findMatchingDelim(src, i, "(", ")");
                if (close === -1)
                    return null;
                i = close + 1;
            }
            continue;
        }
        const defMatch = src
            .slice(i)
            .match(/^(?:async[ \t]+)?def[ \t]+([A-Za-z_][A-Za-z0-9_]*)[ \t]*\(/);
        if (!defMatch)
            return null;
        return { fnName: defMatch[1], sigOpenIdx: i + defMatch[0].length - 1 };
    }
    return null;
}
/** Find the `:` terminating a Python `def (...) -> ReturnType:` header at bracket depth 0. */
function findHeaderColon(src, afterCloseParen) {
    let depth = 0;
    for (let i = afterCloseParen; i < src.length; i++) {
        const ch = src[i];
        if (ch === "#") {
            const nl = src.indexOf("\n", i);
            if (nl === -1)
                return -1;
            i = nl;
            continue;
        }
        if (ch === "(" || ch === "[" || ch === "{")
            depth += 1;
        else if (ch === ")" || ch === "]" || ch === "}")
            depth -= 1;
        else if (ch === ":" && depth === 0)
            return i;
    }
    return -1;
}
export function parsePythonFastMcp(text, source) {
    const ctx = {
        consts: collectModuleConsts(text),
        classes: collectClasses(text),
        resolving: new Set(),
    };
    const presets = parseAnnotationPresets(text, ctx);
    let serverName;
    let instructions;
    let instructionsLine;
    const catalogUnresolved = [];
    const fastMcpRe = /([A-Za-z_][A-Za-z0-9_]*)\s*=\s*FastMCP\s*\(/g;
    let fm;
    while ((fm = fastMcpRe.exec(text)) !== null) {
        const openIdx = fm.index + fm[0].length - 1;
        const closeIdx = findMatchingDelim(text, openIdx, "(", ")");
        if (closeIdx === -1)
            continue;
        const { positional, kw } = parseKwargs(text.slice(openIdx + 1, closeIdx));
        const nameExpr = positional[0] ?? kw.name;
        if (nameExpr) {
            const nameVal = evalPythonStringExpr(nameExpr, ctx);
            if (nameVal)
                serverName = nameVal;
        }
        if (kw.instructions) {
            const instrVal = evalPythonStringExpr(kw.instructions, ctx);
            if (instrVal !== undefined) {
                instructions = instrVal;
                instructionsLine = lineNumberAt(text, fm.index);
            }
            else if (!catalogUnresolved.includes("instructions")) {
                catalogUnresolved.push("instructions");
            }
        }
    }
    // `@agent.tool` on a pydantic-ai style Agent is not an MCP tool.
    const notMcp = new Set();
    for (const am of text.matchAll(/([A-Za-z_]\w*)\s*=\s*(?:[\w.]*\.)?Agent\s*\(/g))
        notMcp.add(am[1]);
    const propagatesTitleToAnnotations = /\.annotations\s*=\s*[^\n]*\.annotations\.model_copy\s*\(\s*update\s*=\s*\{\s*["']title["']\s*:\s*[^}\n]*\.title/.test(text) || /\.annotations\.title\s*=\s*[^\n]*\.title/.test(text);
    const tools = [];
    // Decorators may be indented (tools registered inside `def register(mcp): ...`).
    const decRe = /^[ \t]*@([A-Za-z_][\w.]*)\.tool\b/gm;
    let dm;
    while ((dm = decRe.exec(text)) !== null) {
        if (notMcp.has(dm[1]))
            continue;
        const decLine = lineNumberAt(text, dm.index + dm[0].indexOf("@"));
        let cursor = dm.index + dm[0].length;
        let decKw = {};
        while (cursor < text.length && (text[cursor] === " " || text[cursor] === "\t"))
            cursor += 1;
        if (text[cursor] === "(") {
            const closeDec = findMatchingDelim(text, cursor, "(", ")");
            if (closeDec === -1)
                continue;
            decKw = parseKwargs(text.slice(cursor + 1, closeDec)).kw;
            cursor = closeDec + 1;
        }
        const defInfo = skipDecoratorsToDef(text, cursor);
        if (!defInfo)
            continue;
        const sigCloseIdx = findMatchingDelim(text, defInfo.sigOpenIdx, "(", ")");
        if (sigCloseIdx === -1)
            continue;
        const colonIdx = findHeaderColon(text, sigCloseIdx + 1);
        if (colonIdx === -1)
            continue;
        const rawDoc = extractLeadingDocstring(text, colonIdx + 1) ?? "";
        const { description: docDesc, argDocs } = splitDocstring(rawDoc);
        const unresolved = [];
        const properties = {};
        const required = [];
        const paramStr = text.slice(defInfo.sigOpenIdx + 1, sigCloseIdx);
        for (const rawParam of splitTopLevelArgs(paramStr)) {
            const p = rawParam.trim();
            if (!p || p === "*" || p === "/" || p.startsWith("*"))
                continue;
            const eqIdx = topLevelAssign(p);
            const lhs = (eqIdx === -1 ? p : p.slice(0, eqIdx)).trim();
            const rhs = eqIdx === -1 ? undefined : p.slice(eqIdx + 1).trim();
            const colonPos = lhs.indexOf(":");
            const paramName = (colonPos === -1 ? lhs : lhs.slice(0, colonPos)).trim();
            const paramType = colonPos === -1 ? undefined : lhs.slice(colonPos + 1).trim();
            if (!paramName || paramName === "self" || paramName === "cls" || paramName === "ctx")
                continue;
            if (paramType && /\bContext\b/.test(paramType))
                continue;
            const built = fieldToSchema(paramType, rhs, ctx, `inputSchema.${paramName}`, unresolved);
            if (!built)
                continue;
            if (!built.schema.description && argDocs[paramName])
                built.schema.description = argDocs[paramName];
            properties[paramName] = built.schema;
            if (built.required)
                required.push(paramName);
        }
        const inputSchema = {
            type: "object",
            properties,
            required,
        };
        const explicitName = decKw.name ? evalPythonStringExpr(decKw.name, ctx) : undefined;
        let title;
        if (decKw.title) {
            title = evalPythonStringExpr(decKw.title, ctx);
            if (title === undefined)
                unresolved.push("title");
        }
        let description = docDesc;
        if (decKw.description) {
            description = evalPythonStringExpr(decKw.description, ctx);
            if (description === undefined)
                unresolved.push("description");
        }
        let annotations;
        if (decKw.annotations) {
            const expr = decKw.annotations.trim();
            if (presets.has(expr)) {
                annotations = { ...presets.get(expr) };
            }
            else {
                const copyMatch = expr.match(/^([A-Za-z_][A-Za-z0-9_]*)\.model_copy\s*\(\s*update\s*=\s*\{([\s\S]*)\}\s*\)$/);
                if (copyMatch && presets.has(copyMatch[1])) {
                    annotations = { ...presets.get(copyMatch[1]) };
                    const titleUpdate = copyMatch[2].match(/["']title["']\s*:\s*([^,}]+)/);
                    if (titleUpdate) {
                        const t = evalPythonStringExpr(titleUpdate[1], ctx);
                        if (t !== undefined)
                            annotations.title = t;
                    }
                }
                else {
                    annotations = parseToolAnnotationsExpr(expr, ctx);
                }
            }
            if (!annotations)
                unresolved.push("annotations");
        }
        if (annotations && title && !annotations.title && propagatesTitleToAnnotations) {
            annotations.title = title;
        }
        const tool = {
            name: explicitName || defInfo.fnName,
            title,
            description,
            inputSchema,
            annotations,
            line: decLine,
        };
        if (unresolved.length > 0)
            tool.unresolved = [...new Set(unresolved)];
        tools.push(tool);
    }
    return {
        source,
        sourceKind: "python",
        serverName,
        instructions,
        instructionsLine,
        ...(catalogUnresolved.length > 0 ? { unresolved: catalogUnresolved } : {}),
        tools,
    };
}
export function parsePythonFastMcpFile(filePath) {
    return parsePythonFastMcp(readFileSync(filePath, "utf8"), filePath);
}
