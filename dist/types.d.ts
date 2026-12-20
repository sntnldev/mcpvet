export type Severity = "error" | "warning";
export type RuleFamily = "directory" | "description" | "security" | "schema" | "budget";
export interface RuleSource {
    label: string;
    url: string;
}
/**
 * What a rule rests on: a directory's written submission policy, the MCP specification,
 * or engineering practice (no outside document requires it).
 */
export type RuleBasis = "policy" | "spec" | "practice";
export interface RuleSpec {
    id: string;
    family: RuleFamily;
    severity: Severity;
    basis: RuleBasis;
    title: string;
    /** What the rule checks and why it matters. */
    description: string;
    /** How to fix a finding. */
    help: string;
    /** Documents the rule is taken from (empty for practice-only rules). */
    sources: readonly RuleSource[];
}
export interface ToolAnnotations {
    title?: string;
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
    [key: string]: unknown;
}
export interface JsonSchemaProperty {
    type?: string | string[];
    description?: string;
    enum?: unknown[];
    items?: JsonSchemaProperty;
    properties?: Record<string, JsonSchemaProperty>;
    required?: string[];
    default?: unknown;
    [key: string]: unknown;
}
export interface JsonSchemaObject {
    type?: string;
    properties?: Record<string, JsonSchemaProperty>;
    required?: string[];
    additionalProperties?: boolean | JsonSchemaProperty;
    [key: string]: unknown;
}
export interface McpTool {
    name: string;
    title?: string;
    description?: string;
    inputSchema?: JsonSchemaObject;
    annotations?: ToolAnnotations;
    /** Source file line (1-based) when parsed statically from source code. */
    line?: number;
    /**
     * Parts of this tool that static parsing could not read (an imported constant, a helper
     * call, a type defined in another file): `"description"`, `"annotations"`, `"inputSchema"`,
     * or a parameter path such as `"inputSchema.filter"`. The linter does not report on these
     * instead of guessing. Never written by `mcpvet dump`.
     */
    unresolved?: string[];
}
export interface ToolCatalog {
    source: string;
    sourceKind: "json" | "python" | "typescript" | "http" | "stdio";
    serverName?: string;
    serverVersion?: string;
    instructions?: string;
    instructionsLine?: number;
    /**
     * Server-level parts static parsing could not read (today only `"instructions"`), with the
     * same meaning as `McpTool.unresolved`.
     */
    unresolved?: string[];
    tools: McpTool[];
}
export interface Finding {
    rule: string;
    severity: Severity;
    family: RuleFamily;
    file: string;
    line: number;
    tool?: string;
    message: string;
    help?: string;
}
export interface CheckOptions {
    /** URL prefixes allowed inside tool descriptions (e.g. your own product's citation URLs). */
    allowOrigins?: string[];
    /** Explicit retired tool names that must not appear in descriptions or instructions. */
    retiredTools?: string[];
    /** Maximum recommended tools per server before BUD002 warns (default: 15). */
    maxTools?: number;
    /** Maximum recommended estimated Turn-1 tokens before BUD001 warns (default: 4000). */
    maxTokens?: number;
    /** Hard estimated Turn-1 token ceiling before BUD001 escalates to error (default: 12000). */
    errorTokens?: number;
    /** Maximum estimated tokens for a single tool schema before BUD001 warns (default: 800). */
    maxToolTokens?: number;
    /** Rule IDs to ignore (e.g. ["DIR006", "SCH001"]). */
    ignoreRules?: string[];
    /**
     * When checking legacy OpenAI-only function catalogs that cannot encode MCP annotations,
     * skip annotation-only checks unless explicitly requested.
     */
    openaiFormatOnly?: boolean;
}
export interface ToolBudgetRow {
    name: string;
    title?: string;
    bytes: number;
    descriptionTokens: number;
    schemaTokens: number;
    totalTokens: number;
    paramCount: number;
}
export interface BudgetReport {
    source: string;
    serverName?: string;
    toolCount: number;
    instructionsBytes: number;
    instructionsTokens: number;
    toolsBytes: number;
    toolsTokens: number;
    totalBytes: number;
    totalTokens: number;
    pctOf128k: number;
    pctOf200k: number;
    tools: ToolBudgetRow[];
}
/** One tool whose Turn-1 cost differs between a baseline and the current server. */
export interface BudgetDiffRow {
    name: string;
    change: "added" | "removed" | "grew" | "shrank";
    /** Estimated tokens in the baseline; 0 for a tool that was added. */
    before: number;
    /** Estimated tokens now; 0 for a tool that was removed. */
    after: number;
    delta: number;
    descriptionDelta: number;
    schemaDelta: number;
}
/** What a change does to the Turn-1 bill: the totals, and each tool that moved. */
export interface BudgetDiff {
    before: number;
    after: number;
    delta: number;
    toolsBefore: number;
    toolsAfter: number;
    instructionsDelta: number;
    /** Largest increase first, then the decreases. */
    rows: BudgetDiffRow[];
    unchanged: number;
}
export interface McpServerConfigEntry {
    name: string;
    command?: string;
    args?: string[];
    url?: string;
    env?: Record<string, string>;
    headers?: Record<string, string>;
    line?: number;
}
export interface McpConfigDocument {
    file: string;
    servers: McpServerConfigEntry[];
}
