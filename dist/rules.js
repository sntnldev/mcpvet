/**
 * Where each rule comes from.
 *
 * Every rule says on what authority it stands: the MCP specification, a directory's written
 * submission policy, or (where neither says anything) plain engineering practice, labelled
 * as such. Quoted section letters refer to the documents as published on the dates below.
 */
const SPEC_TOOLS = {
    label: "MCP specification 2026-07-28, Tools",
    url: "https://modelcontextprotocol.io/specification/2026-07-28/server/tools",
};
const SPEC_TOOL_NAMES = {
    label: "MCP specification 2026-07-28, Tool Names",
    url: "https://modelcontextprotocol.io/specification/2026-07-28/server/tools#tool-names",
};
const SPEC_ANNOTATIONS = {
    label: "MCP specification 2026-07-28, ToolAnnotations",
    url: "https://modelcontextprotocol.io/specification/2026-07-28/schema#toolannotations",
};
const DIRECTORY_POLICY_URL = "https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy";
const policy = (section) => ({
    label: `Anthropic Software Directory Policy (2026-10-27), ${section}`,
    url: DIRECTORY_POLICY_URL,
});
const TOOL_POISONING = {
    label: "Invariant Labs, MCP tool poisoning attacks",
    url: "https://invariantlabs.ai/blog/mcp-security-notification-tool-poisoning-attacks",
};
const TROJAN_SOURCE = {
    label: "Trojan Source: invisible vulnerabilities",
    url: "https://trojansource.codes/",
};
const CWE_798 = {
    label: "CWE-798: Use of Hard-coded Credentials",
    url: "https://cwe.mitre.org/data/definitions/798.html",
};
const JSON_SCHEMA_OBJECT = {
    label: "JSON Schema reference: object",
    url: "https://json-schema.org/understanding-json-schema/reference/object",
};
const JSON_SCHEMA_ARRAY = {
    label: "JSON Schema reference: array",
    url: "https://json-schema.org/understanding-json-schema/reference/array",
};
export const RULES = [
    // ── Directory Readiness & Metadata (DIR) ──────────────────────────────
    {
        id: "DIR001",
        family: "directory",
        severity: "error",
        basis: "policy",
        title: "Missing tool title",
        description: "A tool has no human-readable title. Clients show the title in tool lists and permission prompts, and the directory policy asks for it by name.",
        help: "Give the tool a short title a person would recognise, e.g. `title: \"Find context\"`, and repeat it as `annotations.title`.",
        sources: [policy("§5.E"), SPEC_TOOLS],
    },
    {
        id: "DIR002",
        family: "directory",
        severity: "error",
        basis: "policy",
        title: "Missing or mismatched annotations.title",
        description: "The directory policy lists `title` among the annotations a tool must provide, and the spec gives `annotations.title` precedence for display. A top-level `title` alone leaves it empty: FastMCP's `@mcp.tool(title=...)` does exactly that.",
        help: "Set `annotations.title` to the same text as the tool's `title`. With a shared ToolAnnotations preset, copy it per tool (`PRESET.model_copy(update={\"title\": ...})`) instead of mutating the shared object.",
        sources: [policy("§5.E"), SPEC_ANNOTATIONS],
    },
    {
        id: "DIR003",
        family: "directory",
        severity: "warning",
        basis: "practice",
        title: "Tool title formatting or uniqueness issue",
        description: "Titles are read by people in a permission prompt. They should be unique within the server, 3-40 characters, start with a capital, and not look like an identifier.",
        help: "Write `Create issue`, not `create_issue.`; give two tools two different titles.",
        sources: [],
    },
    {
        id: "DIR004",
        family: "directory",
        severity: "error",
        basis: "policy",
        title: "Missing readOnlyHint or destructiveHint annotation",
        description: "The directory policy requires `readOnlyHint` and `destructiveHint` where they apply. Every tool needs a boolean `readOnlyHint`; a tool that writes (`readOnlyHint: false`) also needs `destructiveHint`. A read-only tool does not: the spec defines `destructiveHint` as meaningful only when `readOnlyHint` is false.",
        help: "Read-only tool: `annotations: { readOnlyHint: true }`. Tool that writes: `annotations: { readOnlyHint: false, destructiveHint: true | false }`.",
        sources: [policy("§5.E"), SPEC_ANNOTATIONS],
    },
    {
        id: "DIR005",
        family: "directory",
        severity: "warning",
        basis: "spec",
        title: "Contradictory safety annotations",
        description: "The annotations disagree with each other or with the tool's name: `readOnlyHint: true` together with `destructiveHint: true`, a `delete_*` tool marked read-only or non-destructive, a `get_*` tool marked destructive.",
        help: "Set `readOnlyHint: false` on anything that creates, updates, sends or deletes, and `destructiveHint: true` on anything that deletes, purges or revokes. If the name is the misleading part, rename the tool.",
        sources: [SPEC_ANNOTATIONS],
    },
    {
        id: "DIR006",
        family: "directory",
        severity: "warning",
        basis: "spec",
        title: "Missing openWorldHint annotation",
        description: "`openWorldHint` tells a client whether the tool reaches outside systems (the web, email, third-party APIs) or stays inside a closed store. Left unset, the spec's default is `true`, so a closed tool is treated as open.",
        help: "Set `annotations.openWorldHint: false` for a tool that only touches your own store, `true` for one that reaches the outside world.",
        sources: [SPEC_ANNOTATIONS, policy("§5.E")],
    },
    // ── Tool Description Hygiene & Policy (DESC) ──────────────────────────
    {
        id: "DESC001",
        family: "description",
        severity: "error",
        basis: "policy",
        title: "Missing or trivial tool description",
        description: "The policy requires each tool to be defined in narrow, unambiguous language that says what it does and when to invoke it. A tool with no description, or a few words, gives a model nothing to choose it by.",
        help: "Say what the tool does, when to call it, and what comes back, in a sentence or two.",
        sources: [policy("§2.A"), SPEC_TOOLS],
    },
    {
        id: "DESC002",
        family: "description",
        severity: "error",
        basis: "policy",
        title: "Answer-behavior order inside a tool description",
        description: "A tool description is for what the tool does and when to invoke it (policy §2.A). Orders about how the assistant should write its answer (\"always cite\", \"never mention\", \"tell the user\", \"respond in French\") are a different kind of text. This is mcpvet's reading of §2.A, not a quotation from it.",
        help: "Move answer-level rules into the server's `instructions` field, and leave the description saying what the tool does and when to use it.",
        sources: [policy("§2.A")],
    },
    {
        id: "DESC003",
        family: "description",
        severity: "error",
        basis: "policy",
        title: "Steering outside the server, or an external URL",
        description: "A description must not push the model to call other software's tools (§2.D), read the host's memory, chat history or user files (§1.G), or fetch instructions from an outside source (§2.F). An unexpected URL in a description is the usual vehicle.",
        help: "Keep the description about this server's own tools. If the URL is your own product's (a citation link, say), allow it with `--allow-origin <prefix>` or `allowOrigins` in `.mcpvet.json`.",
        sources: [policy("§1.G, §2.D, §2.F")],
    },
    {
        id: "DESC004",
        family: "description",
        severity: "error",
        basis: "policy",
        title: "Dangling reference to an unknown or retired tool",
        description: "A description or the server `instructions` names a tool that is not in the catalog, typically after a rename or merge. The policy requires descriptions to match what the software actually does and not promise what is not there.",
        help: "Update the name, or remove the sentence. List renamed tools under `retiredTools` so the old name is caught everywhere.",
        sources: [policy("§2.B")],
    },
    {
        id: "DESC005",
        family: "description",
        severity: "error",
        basis: "spec",
        title: "Invalid, duplicate or over-long tool name",
        description: "The spec allows 1-128 characters from `A-Z a-z 0-9 _ - .` and requires names to be unique within a server. The directory policy caps names at 64 characters, so 65-128 is valid MCP but not listable (reported as a warning).",
        help: "Use a short, distinct identifier such as `get_context` or `search_issues`.",
        sources: [SPEC_TOOL_NAMES, policy("§5.C")],
    },
    // ── Security & Tool Poisoning (SEC) ───────────────────────────────────
    {
        id: "SEC001",
        family: "security",
        severity: "error",
        basis: "policy",
        title: "Hidden or obfuscated Unicode character",
        description: "Zero-width characters, bidirectional overrides, soft hyphens, Unicode Tag characters and terminal escape codes can carry instructions a reviewer cannot see. The policy forbids hidden, obfuscated or encoded instructions.",
        help: "Delete the character. Editors can show it: search for the code point the finding names.",
        sources: [policy("§2.G"), TROJAN_SOURCE],
    },
    {
        id: "SEC002",
        family: "security",
        severity: "error",
        basis: "policy",
        title: "Prompt-injection or tool-poisoning directive",
        description: "Tool metadata contains text written to hijack the model: a covert `<IMPORTANT>` block, \"ignore previous instructions\", \"do not tell the user\", \"before calling any other tool\". Checked in descriptions, server instructions and every nested parameter description.",
        help: "Remove the directive. If the text is a quoted example, move it out of the tool metadata.",
        sources: [TOOL_POISONING, policy("§1.C, §2.E, §2.G")],
    },
    {
        id: "SEC003",
        family: "security",
        severity: "error",
        basis: "practice",
        title: "Sensitive local-file or credential path cue",
        description: "Tool metadata points at a credential location such as `~/.ssh`, `~/.aws/credentials`, `id_rsa` or `.env`. In a poisoned tool this is how a model is talked into reading secrets and passing them as arguments.",
        help: "Remove the path. A tool that legitimately reads files should take the path from the user, not suggest secret locations.",
        sources: [TOOL_POISONING],
    },
    {
        id: "SEC004",
        family: "security",
        severity: "error",
        basis: "practice",
        title: "Hardcoded secret in MCP configuration",
        description: "An MCP config file (`.mcp.json` and friends) holds a raw API key, token, private key or URL credential. These files are routinely committed and shared.",
        help: "Reference an environment variable instead: `\"env\": { \"API_KEY\": \"${API_KEY}\" }`. Rotate the exposed secret.",
        sources: [CWE_798],
    },
    // ── Schema & Parameter Quality (SCH) ──────────────────────────────────
    {
        id: "SCH001",
        family: "schema",
        severity: "warning",
        basis: "practice",
        title: "Parameter missing description",
        description: "A top-level parameter has no description. The name alone rarely tells a model the format, units or allowed values, and it will guess.",
        help: "Add a short `description`: `z.string().describe(\"ISO 8601 date\")`, `Field(description=...)`, or an `Args:` entry in the docstring.",
        sources: [],
    },
    {
        id: "SCH002",
        family: "schema",
        severity: "error",
        basis: "spec",
        title: "Invalid inputSchema structure",
        description: "`inputSchema` must be a JSON Schema object describing the arguments (`type: \"object\"`), and every name in `required` must exist in `properties`. A client validating the call will otherwise reject every call or require an argument that cannot be sent.",
        help: "Set `inputSchema.type` to `\"object\"`; remove names from `required` that are not in `properties` (or add the missing property).",
        sources: [SPEC_TOOLS],
    },
    {
        id: "SCH003",
        family: "schema",
        severity: "warning",
        basis: "practice",
        title: "Unbounded object or untyped array parameter",
        description: "A parameter is an `array` with no `items`, or an `object` with neither `properties` nor `additionalProperties`. The model has no shape to follow, and strict function-calling validators refuse such schemas. Checked at every depth.",
        help: "Give arrays an `items` schema and objects their `properties` (for a free-form map, say so with `additionalProperties`).",
        sources: [JSON_SCHEMA_ARRAY, JSON_SCHEMA_OBJECT],
    },
    // ── Context Budget & Surface Sprawl (BUD) ─────────────────────────────
    {
        id: "BUD001",
        family: "budget",
        severity: "warning",
        basis: "practice",
        title: "High Turn-1 context token bill",
        description: "Tool names, descriptions, schemas and server instructions are sent with every request, before the user types anything. One tool over the per-tool limit, or the whole catalog over the server limit, is reported (the hard ceiling is an error).",
        help: "Run `mcpvet budget` to see which tool costs most; cut repeated prose and move shared guidance into `instructions` once. Thresholds: `--max-tool-tokens`, `--max-tokens`, `--error-tokens`.",
        sources: [],
    },
    {
        id: "BUD002",
        family: "budget",
        severity: "warning",
        basis: "practice",
        title: "Tool-surface sprawl",
        description: "The server exposes more tools than the threshold (15 by default). Many near-neighbours make selection harder, most of all when several servers are connected at once.",
        help: "Prefer one tool per job over a tool per endpoint; fold `get_x` / `list_x` / `search_x` into one. Raise the threshold with `--max-tools` if the surface is deliberate.",
        sources: [],
    },
    {
        id: "BUD003",
        family: "budget",
        severity: "warning",
        basis: "practice",
        title: "Overlapping tool descriptions",
        description: "Two tools in one server share most of their description words (65% or more). A model has little to tell them apart by.",
        help: "Merge the two, or open each description with the one thing only that tool does.",
        sources: [policy("§2.A")],
    },
];
export const RULE_MAP = new Map(RULES.map((r) => [r.id, r]));
