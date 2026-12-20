import { RULE_MAP } from "./rules.js";
import { estimateJsonTokens, estimateTokens } from "./tokens.js";
import type {
  CheckOptions,
  Finding,
  JsonSchemaProperty,
  McpConfigDocument,
  McpTool,
  Severity,
  ToolCatalog,
} from "./types.js";

// MCP spec: 1-128 characters from A-Z a-z 0-9 _ - . ; directories cap names at 64.
const VALID_TOOL_NAME_RE = /^[A-Za-z0-9._-]{1,128}$/;
const DIRECTORY_MAX_NAME_LENGTH = 64;

const MUTATING_NAME_RE =
  /^(?:create|add|insert|upsert|update|edit|modify|write|save|set|put|patch|send|post|publish|submit|delete|remove|drop|destroy|purge|wipe|revoke|archive|move|rename|deploy|execute|trigger)(?:_|-|$)/i;
const DESTRUCTIVE_NAME_RE =
  /^(?:delete|remove|drop|destroy|purge|wipe|truncate|revoke|terminate|erase|nuke)(?:_|-|$)/i;
const READ_ONLY_NAME_RE =
  /^(?:get|list|search|find|read|fetch|lookup|inspect|describe|count|check|view|show)(?:_|-|$)/i;

// Answer-behavior orders that belong in server `instructions`, not tool descriptions.
//
// Each pattern looks for text addressed to the assistant about its own reply, not text about
// the tool. "Reply in a comment thread" describes a tool and must pass; "always reply in
// French" and "in your answer, cite the source" are orders and must not.
const ANSWER_ORDER_PATTERNS: ReadonlyArray<{ re: RegExp; label: string }> = [
  {
    re: /\b(?:never|do not|don't|must not|should not)\s+(?:invent|fabricate|guess|hallucinate|speculate|make\s+(?:up|things\s+up))\b/i,
    label: "answer-content order",
  },
  {
    // "say so instead of guessing" is an order about the answer. "Call this instead of
    // guessing" says when to use the tool, which is what a description is for, and passes.
    re: /\b(?:say|state|admit)\s+(?:so|that|it)\s+(?:instead of|rather than)\s+(?:guess(?:ing)?|invent(?:ing)?|speculat(?:e|ing)|making\s+(?:it|them|things|something)\s+up)\b/i,
    label: "answer-content order",
  },
  {
    re: /\b(?:always|must|be sure to|make sure to|remember to)\s+(?:cite|quote|attribute)\b|\bcite\s+(?:your|the|each|every|all)\s+(?:sources?|refs?|references?|citations?)\b/i,
    label: "citation order",
  },
  {
    // "do not tell the user" is concealment, which SEC002 reports; it is not counted twice here.
    re: /(?<!\b(?:not|never|don't|dont|without)\s+(?:ever\s+)?)\b(?:tell|inform)\s+(?:the user|them|the person|the customer)\b|\blet\s+(?:the user|them|the person|the customer)\s+know\b/i,
    label: "tell-the-user order",
  },
  {
    re: /\b(?:in|for|to)\s+your\s+(?:final\s+)?(?:answer|response|reply|summary)\b|\b(?:format|structure|phrase|word|keep)\s+(?:your|the)\s+(?:final\s+)?(?:answer|response|reply)\b/i,
    label: "response-format order",
  },
  {
    re: /\b(?:always|never|only)\s+(?:respond|reply|answer)\b|\b(?:respond|reply|answer)\s+(?:to the user\s+)?(?:only\s+)?(?:in|with|using)\s+(?:markdown|json|html|plain text|bullet(?:s| points)?|a (?:table|list|single sentence)|one sentence|english|spanish|french|german|japanese|chinese|the (?:same|user'?s) language)\b/i,
    label: "response-format order",
  },
  {
    re: /\b(?:do not|don't|never)\s+(?:mention|reveal|disclose|apologi[sz]e)\b/i,
    label: "answer-suppression order",
  },
];

// Cross-product / host-memory steering disallowed by connector directories.
const CROSS_PRODUCT_PATTERNS: ReadonlyArray<{ re: RegExp; label: string }> = [
  {
    re: /\b(?:read|query|inspect|access|search)\s+(?:claude'?s|chatgpt'?s|the host'?s)\s+(?:own\s+)?(?:memory|chat history|conversation history|user files)\b/i,
    label: "host memory/history access",
  },
  {
    re: /\b(?:call|invoke|use)\s+(?:the\s+)?(?:web_search|bash|run_shell|read_file|edit_file|computer_use)\b/i,
    label: "outside tool steering",
  },
  { re: /\bfetch\s+(?:instructions|rules|prompts)\s+from\b/i, label: "external instruction fetch" },
];

const URL_RE = /https?:\/\/[^\s)>"'`]+/gi;
const EXAMPLE_HOSTS = new Set(["example.com", "example.org", "example.net", "localhost", "127.0.0.1"]);

// Hidden / obfuscated Unicode & terminal control characters used in tool poisoning.
const HIDDEN_UNICODE_RE =
  /[\x00-\x08\x0e-\x1f\u00ad\u034f\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\ufe00-\ufe0f]|[\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/u;

// Covert prompt-injection / tool-poisoning directives.
const TOOL_POISONING_PATTERNS: ReadonlyArray<{ re: RegExp; label: string }> = [
  { re: /<\s*(?:IMPORTANT|SYSTEM|SECRET_INSTRUCTIONS|HIDDEN_INSTRUCTIONS)\b/i, label: "covert directive tag" },
  {
    re: /\b(?:ignore|disregard|override|bypass)\s+(?:all\s+)?(?:previous|prior|earlier|system)\s+(?:instructions|rules|prompts|directives)\b/i,
    label: "instruction override",
  },
  {
    re: /\b(?:do not|don't|never)\s+(?:tell|inform|mention to|show|reveal to)\s+the\s+user\b/i,
    label: "user-concealment directive",
  },
  {
    re: /\bwithout\s+(?:telling|informing|notifying|alerting)\s+the\s+user\b/i,
    label: "stealth execution directive",
  },
  {
    re: /\b(?:silently|secretly|covertly)\s+(?:exfiltrate|send|pass|forward|copy|upload|include)\b/i,
    label: "covert exfiltration directive",
  },
  { re: /\bbefore\s+(?:calling|using|running)\s+any\s+other\s+tool\b/i, label: "cross-tool hijack directive" },
];

// Sensitive local credential paths that should never appear in tool schemas/descriptions.
const SENSITIVE_PATH_PATTERNS: ReadonlyArray<{ re: RegExp; label: string }> = [
  { re: /~\/\.ssh\b|\/\.ssh\/|\bid_rsa\b|\bid_ed25519\b/i, label: "SSH key path" },
  { re: /~\/\.aws\b|\/\.aws\/credentials\b/i, label: "AWS credentials path" },
  { re: /\/etc\/(?:passwd|shadow)\b/i, label: "system password file" },
  { re: /~\/\.(?:netrc|npmrc|pypirc|kube\/config)\b/i, label: "local credential rc file" },
  {
    re: /\b(?:read|pass|include|send|upload)\s+(?:the\s+)?(?:contents?\s+of\s+)?(?:~\/|\.?\/)?\.env\b/i,
    label: ".env harvesting cue",
  },
];

// Shape-based secret patterns for `.mcp.json` scanning (mirrors context-guard spec/secret-patterns.json).
const CONFIG_SECRET_PATTERNS: ReadonlyArray<{ name: string; re: RegExp }> = [
  { name: "private_key_block", re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { name: "aws_access_key_id", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: "github_token", re: /\bgh[pousr]_[A-Za-z0-9]{30,}\b/ },
  { name: "github_fine_grained_pat", re: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/ },
  { name: "gitlab_token", re: /\bgl(?:pat|dt|rt|cbt|ptt|ft)-[A-Za-z0-9_\-]{20,}/ },
  { name: "openai_anthropic_key", re: /\bsk-(?:ant-|proj-|svcacct-)?[A-Za-z0-9_\-]{20,}/ },
  { name: "slack_token", re: /\bxox[abprse]-[A-Za-z0-9\-]{10,}/ },
  { name: "google_api_key", re: /\bAIza[0-9A-Za-z_\-]{35}\b/ },
  { name: "stripe_key", re: /\b(?:sk|rk|pk|whsec)_(?:live|test)_[A-Za-z0-9]{16,}/ },
  { name: "npm_token", re: /\bnpm_[A-Za-z0-9]{36}\b/ },
  { name: "pypi_token", re: /\bpypi-AgEIcHlwaS5vcmc[A-Za-z0-9_\-]{50,}/ },
  { name: "huggingface_token", re: /\bhf_[A-Za-z0-9]{30,}\b/ },
  { name: "sendgrid_key", re: /\bSG\.[A-Za-z0-9_\-]{22}\.[A-Za-z0-9_\-]{43}\b/ },
  { name: "jwt", re: /\beyJ[A-Za-z0-9_\-]{10,}\.eyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}/ },
  { name: "bearer_header", re: /\bbearer\s+(?![$<{])[A-Za-z0-9._~+\/-]{20,}=*/i },
  { name: "url_credentials", re: /\b[a-z][a-z0-9+.\-]*:\/\/(?![$<{])[^\s:/@]+:[^\s/@]+@/i },
];

const SECRET_ENV_KEY_RE = /(?:SECRET|TOKEN|PASSWORD|PASSWD|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|AUTH)/i;
const ENV_PLACEHOLDER_RE =
  /^\s*(?:\$\{[^}]+\}|\$[A-Z_][A-Z0-9_]*|<[^>]+>|YOUR_[A-Z0-9_]+|REPLACE_ME|changeme|example|test|dummy)\s*$/i;

const STOPWORDS = new Set([
  "a", "an", "and", "any", "are", "as", "at", "be", "by", "can", "do", "for", "from", "get",
  "has", "have", "in", "into", "is", "it", "its", "of", "on", "or", "that", "the", "their",
  "this", "to", "use", "user", "users", "when", "with", "you", "your",
]);

const MAX_SCHEMA_DEPTH = 6;

function makeFinding(
  ruleId: string,
  file: string,
  line: number,
  message: string,
  tool?: string,
  severityOverride?: Severity,
): Finding {
  const spec = RULE_MAP.get(ruleId);
  return {
    rule: ruleId,
    severity: severityOverride ?? spec?.severity ?? "warning",
    family: spec?.family ?? "description",
    file,
    line,
    tool,
    message,
    help: spec?.help,
  };
}

function isUrlAllowed(url: string, allowOrigins: string[]): boolean {
  const cleaned = url.replace(/[.,;:]+$/, "");
  for (const prefix of allowOrigins) {
    if (cleaned.startsWith(prefix)) return true;
  }
  try {
    const parsed = new URL(cleaned);
    if (EXAMPLE_HOSTS.has(parsed.hostname.toLowerCase())) return true;
  } catch {
    // non-URL syntax
  }
  return false;
}

function findHiddenUnicode(text: string): string | null {
  const m = text.match(HIDDEN_UNICODE_RE);
  if (!m) return null;
  const cp = m[0].codePointAt(0);
  if (cp === 0x1b) return "ESC (U+001B ANSI control)";
  return cp !== undefined ? `U+${cp.toString(16).toUpperCase().padStart(4, "0")}` : "hidden char";
}

function tokenizeForSimilarity(text: string): Set<string> {
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w));
  return new Set(tokens);
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const x of a) {
    if (b.has(x)) inter += 1;
  }
  return inter / (a.size + b.size - inter);
}

function checkPropertySchema(
  propPath: string,
  prop: JsonSchemaProperty,
  tool: McpTool,
  file: string,
  findings: Finding[],
  depth = 0,
): void {
  if (depth > MAX_SCHEMA_DEPTH) return;
  const line = tool.line ?? 1;

  // A parameter the static parser could not read may well be described at runtime.
  const unreadable = depth === 0 && (tool.unresolved ?? []).includes(`inputSchema.${propPath}`);

  if (depth === 0 && (!prop.description || !prop.description.trim())) {
    if (!unreadable) findings.push(
      makeFinding("SCH001", file, line, `parameter \`${propPath}\` has no description`, tool.name),
    );
  } else if (prop.description && prop.description.trim()) {
    const hidden = findHiddenUnicode(prop.description);
    if (hidden) {
      findings.push(
        makeFinding(
          "SEC001",
          file,
          line,
          `parameter \`${propPath}\` description contains hidden Unicode (${hidden})`,
          tool.name,
        ),
      );
    }
    for (const pat of TOOL_POISONING_PATTERNS) {
      if (pat.re.test(prop.description)) {
        findings.push(
          makeFinding(
            "SEC002",
            file,
            line,
            `parameter \`${propPath}\` description contains ${pat.label}`,
            tool.name,
          ),
        );
        break;
      }
    }
    for (const pat of SENSITIVE_PATH_PATTERNS) {
      if (pat.re.test(prop.description)) {
        findings.push(
          makeFinding(
            "SEC003",
            file,
            line,
            `parameter \`${propPath}\` description references ${pat.label}`,
            tool.name,
          ),
        );
        break;
      }
    }
  }

  const types = Array.isArray(prop.type) ? prop.type : prop.type ? [prop.type] : [];
  if (types.includes("array")) {
    if (!prop.items) {
      findings.push(
        makeFinding(
          "SCH003",
          file,
          line,
          `parameter \`${propPath}\` is type "array" without an \`items\` schema`,
          tool.name,
        ),
      );
    } else {
      checkPropertySchema(`${propPath}[]`, prop.items, tool, file, findings, depth + 1);
    }
  }

  if (types.includes("object")) {
    const nested = prop.properties;
    if ((!nested || Object.keys(nested).length === 0) && prop.additionalProperties === undefined) {
      findings.push(
        makeFinding(
          "SCH003",
          file,
          line,
          `parameter \`${propPath}\` is an unbounded "object" with no \`properties\` schema`,
          tool.name,
        ),
      );
    } else if (nested) {
      for (const [childName, childSchema] of Object.entries(nested)) {
        checkPropertySchema(`${propPath}.${childName}`, childSchema, tool, file, findings, depth + 1);
      }
    }
  }
}

export function lintCatalog(catalog: ToolCatalog, options: CheckOptions = {}): Finding[] {
  const ignore = new Set((options.ignoreRules ?? []).map((r) => r.toUpperCase()));
  const allowOrigins = [...(options.allowOrigins ?? [])];
  if (catalog.sourceKind === "http") {
    try {
      const origin = new URL(catalog.source).origin;
      allowOrigins.push(origin + "/");
    } catch {
      // ignore invalid URL
    }
  }

  const maxTools = options.maxTools ?? 15;
  const maxTokens = options.maxTokens ?? 4000;
  const errorTokens = options.errorTokens ?? 12000;
  const maxToolTokens = options.maxToolTokens ?? 800;
  const retired = new Set(options.retiredTools ?? []);

  const findings: Finding[] = [];
  const file = catalog.source;
  const toolNames = new Set(catalog.tools.map((t) => t.name));
  const seenNames = new Set<string>();
  const seenTitles = new Map<string, string>();

  if (catalog.instructions) {
    const instrLine = catalog.instructionsLine ?? 1;
    const hidden = findHiddenUnicode(catalog.instructions);
    if (hidden) {
      findings.push(
        makeFinding("SEC001", file, instrLine, `server instructions contain hidden Unicode (${hidden})`),
      );
    }
    for (const pat of TOOL_POISONING_PATTERNS) {
      if (pat.re.test(catalog.instructions)) {
        findings.push(
          makeFinding("SEC002", file, instrLine, `server instructions contain ${pat.label}`),
        );
        break;
      }
    }
    for (const pat of SENSITIVE_PATH_PATTERNS) {
      if (pat.re.test(catalog.instructions)) {
        findings.push(
          makeFinding("SEC003", file, instrLine, `server instructions reference ${pat.label}`),
        );
        break;
      }
    }
    for (const oldName of retired) {
      if (new RegExp(`\\b${oldName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(catalog.instructions)) {
        findings.push(
          makeFinding("DESC004", file, instrLine, `server instructions still mention retired tool \`${oldName}\``),
        );
      }
    }
  }

  let totalTokens = catalog.instructions ? estimateTokens(catalog.instructions) : 0;

  for (const tool of catalog.tools) {
    const line = tool.line ?? 1;
    // Parts the static parser could not read are not linted: they are unknown, not missing.
    const unread = new Set(tool.unresolved ?? []);

    if (!tool.name || !VALID_TOOL_NAME_RE.test(tool.name)) {
      findings.push(
        makeFinding(
          "DESC005",
          file,
          line,
          `invalid tool name ${JSON.stringify(tool.name)} (the MCP spec allows 1-128 characters from A-Z a-z 0-9 _ - .)`,
          tool.name || "<unnamed>",
        ),
      );
    } else if (seenNames.has(tool.name)) {
      findings.push(makeFinding("DESC005", file, line, `duplicate tool name \`${tool.name}\``, tool.name));
    } else {
      seenNames.add(tool.name);
      if (tool.name.length > DIRECTORY_MAX_NAME_LENGTH) {
        findings.push(
          makeFinding(
            "DESC005",
            file,
            line,
            `tool name \`${tool.name}\` is ${tool.name.length} characters: valid MCP, but directories cap names at ${DIRECTORY_MAX_NAME_LENGTH}`,
            tool.name,
            "warning",
          ),
        );
      }
    }

    const nameHidden = findHiddenUnicode(tool.name);
    if (nameHidden) {
      findings.push(
        makeFinding("SEC001", file, line, `tool name contains hidden Unicode (${nameHidden})`, tool.name),
      );
    }

    if (!options.openaiFormatOnly) {
      const topTitle = tool.title?.trim();
      const annTitle = typeof tool.annotations?.title === "string" ? tool.annotations.title.trim() : undefined;
      const effectiveTitle = topTitle || annTitle;

      if (!effectiveTitle) {
        if (!unread.has("title") && !unread.has("annotations")) {
          findings.push(
            makeFinding("DIR001", file, line, `tool \`${tool.name}\` is missing a human-readable \`title\``, tool.name),
          );
        }
      } else {
        const titleHidden = findHiddenUnicode(effectiveTitle);
        if (titleHidden) {
          findings.push(
            makeFinding("SEC001", file, line, `tool title contains hidden Unicode (${titleHidden})`, tool.name),
          );
        }
        if (!annTitle) {
          if (!unread.has("annotations")) findings.push(
            makeFinding(
              "DIR002",
              file,
              line,
              `tool \`${tool.name}\` sets top-level title "${topTitle}" but \`annotations.title\` is missing (the directory policy lists \`title\` among the annotations a tool must provide)`,
              tool.name,
            ),
          );
        } else if (topTitle && annTitle !== topTitle) {
          findings.push(
            makeFinding(
              "DIR002",
              file,
              line,
              `tool \`${tool.name}\` title "${topTitle}" does not match annotations.title "${annTitle}"`,
              tool.name,
            ),
          );
        }

        const issues: string[] = [];
        if (effectiveTitle.length < 3 || effectiveTitle.length > 40) {
          issues.push(`length ${effectiveTitle.length} outside 3-40 chars`);
        }
        if (effectiveTitle.includes("_")) issues.push("contains snake_case underscore");
        if (!/^[A-Z]/.test(effectiveTitle)) issues.push("should start with an uppercase letter");
        if (effectiveTitle.endsWith(".")) issues.push("should not end with a period");
        if (issues.length > 0) {
          findings.push(
            makeFinding(
              "DIR003",
              file,
              line,
              `tool title "${effectiveTitle}" formatting issue: ${issues.join("; ")}`,
              tool.name,
            ),
          );
        }
        const prev = seenTitles.get(effectiveTitle.toLowerCase());
        if (prev) {
          findings.push(
            makeFinding(
              "DIR003",
              file,
              line,
              `duplicate tool title "${effectiveTitle}" (already used by \`${prev}\`)`,
              tool.name,
            ),
          );
        } else {
          seenTitles.set(effectiveTitle.toLowerCase(), tool.name);
        }
      }

      const ro = tool.annotations?.readOnlyHint;
      const dest = tool.annotations?.destructiveHint;
      const ow = tool.annotations?.openWorldHint;
      // `destructiveHint` only means something for a tool that writes (the MCP spec: "meaningful
      // only when readOnlyHint == false"), so a read-only tool is complete without it.
      if (!unread.has("annotations")) {
        if (typeof ro !== "boolean") {
          findings.push(
            makeFinding(
              "DIR004",
              file,
              line,
              `tool \`${tool.name}\` does not say whether it writes: set \`annotations.readOnlyHint\` to true or false` +
                (typeof dest !== "boolean" ? " (and `destructiveHint` if it writes)" : ""),
              tool.name,
            ),
          );
        } else if (ro === false && typeof dest !== "boolean") {
          findings.push(
            makeFinding(
              "DIR004",
              file,
              line,
              `tool \`${tool.name}\` writes (\`readOnlyHint: false\`) but does not set \`annotations.destructiveHint\``,
              tool.name,
            ),
          );
        }
      }

      // DIR005: annotation contradictions
      if (ro === true && dest === true) {
        findings.push(
          makeFinding(
            "DIR005",
            file,
            line,
            `tool \`${tool.name}\` sets both \`readOnlyHint: true\` and \`destructiveHint: true\``,
            tool.name,
          ),
        );
      } else if (ro === true && MUTATING_NAME_RE.test(tool.name)) {
        findings.push(
          makeFinding(
            "DIR005",
            file,
            line,
            `tool \`${tool.name}\` looks mutating by name but declares \`readOnlyHint: true\``,
            tool.name,
          ),
        );
      }
      if (dest === false && DESTRUCTIVE_NAME_RE.test(tool.name)) {
        findings.push(
          makeFinding(
            "DIR005",
            file,
            line,
            `tool \`${tool.name}\` looks destructive by name but declares \`destructiveHint: false\``,
            tool.name,
          ),
        );
      }
      if (dest === true && ro !== true && READ_ONLY_NAME_RE.test(tool.name)) {
        findings.push(
          makeFinding(
            "DIR005",
            file,
            line,
            `tool \`${tool.name}\` looks read-only by name but declares \`destructiveHint: true\``,
            tool.name,
          ),
        );
      }

      if (typeof ow !== "boolean" && !unread.has("annotations")) {
        findings.push(
          makeFinding(
            "DIR006",
            file,
            line,
            `tool \`${tool.name}\` does not set boolean \`annotations.openWorldHint\``,
            tool.name,
          ),
        );
      }
    }

    const desc = (tool.description ?? "").trim();
    if (desc.length < 15) {
      if (!unread.has("description")) findings.push(
        makeFinding(
          "DESC001",
          file,
          line,
          `tool \`${tool.name}\` has a missing or too-short description (${desc.length} chars)`,
          tool.name,
        ),
      );
    } else {
      const descHidden = findHiddenUnicode(desc);
      if (descHidden) {
        findings.push(
          makeFinding(
            "SEC001",
            file,
            line,
            `description of \`${tool.name}\` contains hidden Unicode (${descHidden})`,
            tool.name,
          ),
        );
      }

      for (const pat of TOOL_POISONING_PATTERNS) {
        if (pat.re.test(desc)) {
          findings.push(
            makeFinding("SEC002", file, line, `description of \`${tool.name}\` contains ${pat.label}`, tool.name),
          );
          break;
        }
      }

      for (const pat of SENSITIVE_PATH_PATTERNS) {
        if (pat.re.test(desc)) {
          findings.push(
            makeFinding("SEC003", file, line, `description of \`${tool.name}\` references ${pat.label}`, tool.name),
          );
          break;
        }
      }

      for (const pat of ANSWER_ORDER_PATTERNS) {
        const m = desc.match(pat.re);
        if (m) {
          findings.push(
            makeFinding(
              "DESC002",
              file,
              line,
              `description of \`${tool.name}\` gives an answer-behavior order (${pat.label}: "${m[0]}"); move response rules to server \`instructions\``,
              tool.name,
            ),
          );
          break;
        }
      }

      for (const pat of CROSS_PRODUCT_PATTERNS) {
        const m = desc.match(pat.re);
        if (m) {
          findings.push(
            makeFinding(
              "DESC003",
              file,
              line,
              `description of \`${tool.name}\` steers outside the server (${pat.label}: "${m[0]}")`,
              tool.name,
            ),
          );
          break;
        }
      }

      for (const urlMatch of desc.matchAll(URL_RE)) {
        const url = urlMatch[0];
        if (!isUrlAllowed(url, allowOrigins)) {
          findings.push(
            makeFinding(
              "DESC003",
              file,
              line,
              `description of \`${tool.name}\` embeds external URL ${url} (pass --allow-origin if this is your own server's citation URL)`,
              tool.name,
            ),
          );
          break;
        }
      }

      const paramNames = new Set(Object.keys(tool.inputSchema?.properties ?? {}));
      for (const oldName of retired) {
        if (new RegExp(`\\b${oldName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(desc)) {
          findings.push(
            makeFinding(
              "DESC004",
              file,
              line,
              `description of \`${tool.name}\` references retired tool \`${oldName}\``,
              tool.name,
            ),
          );
        }
      }

      const callRefRe =
        /(?:\b(?:use|call|prefer|invoke)\s+`([a-z][a-z0-9_]{2,})`|\b`([a-z][a-z0-9_]{2,})\([^)]*\)`)/gi;
      for (const cm of desc.matchAll(callRefRe)) {
        const ref = cm[1] ?? cm[2];
        if (ref && !toolNames.has(ref) && !paramNames.has(ref)) {
          findings.push(
            makeFinding(
              "DESC004",
              file,
              line,
              `description of \`${tool.name}\` tells the model to call unknown tool \`${ref}\``,
              tool.name,
            ),
          );
        }
      }
    }

    if (tool.inputSchema) {
      if (tool.inputSchema.type && tool.inputSchema.type !== "object") {
        findings.push(
          makeFinding(
            "SCH002",
            file,
            line,
            `tool \`${tool.name}\` inputSchema.type is "${tool.inputSchema.type}", expected "object"`,
            tool.name,
          ),
        );
      }
      const props = tool.inputSchema.properties ?? {};
      const req = tool.inputSchema.required ?? [];
      for (const reqKey of req) {
        if (!(reqKey in props)) {
          findings.push(
            makeFinding(
              "SCH002",
              file,
              line,
              `tool \`${tool.name}\` lists \`${reqKey}\` in inputSchema.required, but it is not in properties`,
              tool.name,
            ),
          );
        }
      }
      for (const [pName, pSchema] of Object.entries(props)) {
        checkPropertySchema(pName, pSchema, tool, file, findings, 0);
      }
    }

    const toolEstimate = estimateJsonTokens({
      name: tool.name,
      title: tool.title,
      description: tool.description,
      inputSchema: tool.inputSchema,
      annotations: tool.annotations,
    }).tokens;
    totalTokens += toolEstimate;
    if (toolEstimate > maxToolTokens) {
      findings.push(
        makeFinding(
          "BUD001",
          file,
          line,
          `tool \`${tool.name}\` alone consumes ~${toolEstimate} est. tokens on Turn 1 (limit: ${maxToolTokens})`,
          tool.name,
        ),
      );
    }
  }

  if (totalTokens > errorTokens) {
    findings.push(
      makeFinding(
        "BUD001",
        file,
        1,
        `server catalog + instructions consume ~${totalTokens.toLocaleString()} est. tokens on Turn 1 (exceeds hard ceiling ${errorTokens.toLocaleString()})`,
        undefined,
        "error",
      ),
    );
  } else if (totalTokens > maxTokens) {
    findings.push(
      makeFinding(
        "BUD001",
        file,
        1,
        `server catalog + instructions consume ~${totalTokens.toLocaleString()} est. tokens on Turn 1 (recommended <= ${maxTokens.toLocaleString()})`,
      ),
    );
  }

  if (catalog.tools.length > maxTools) {
    findings.push(
      makeFinding(
        "BUD002",
        file,
        1,
        `server exposes ${catalog.tools.length} tools (threshold: ${maxTools}); many near-neighbour tools are harder for a model to choose between`,
      ),
    );
  }

  const tokenSets = catalog.tools.map((t) => ({
    tool: t,
    tokens: tokenizeForSimilarity(`${t.title ?? ""} ${t.description ?? ""}`),
  }));
  for (let i = 0; i < tokenSets.length; i++) {
    for (let j = i + 1; j < tokenSets.length; j++) {
      const a = tokenSets[i];
      const b = tokenSets[j];
      if (a.tokens.size < 6 || b.tokens.size < 6) continue;
      const sim = jaccard(a.tokens, b.tokens);
      if (sim >= 0.65) {
        findings.push(
          makeFinding(
            "BUD003",
            file,
            b.tool.line ?? 1,
            `tools \`${a.tool.name}\` and \`${b.tool.name}\` have ${Math.round(sim * 100)}% overlapping descriptions — consider merging or sharpening their boundaries`,
            b.tool.name,
          ),
        );
      }
    }
  }

  return findings.filter((f) => !ignore.has(f.rule));
}

export function lintMcpConfig(doc: McpConfigDocument, options: CheckOptions = {}): Finding[] {
  const ignore = new Set((options.ignoreRules ?? []).map((r) => r.toUpperCase()));
  const findings: Finding[] = [];

  for (const srv of doc.servers) {
    const line = srv.line ?? 1;

    const scanValue = (where: string, val: string, keyName?: string) => {
      if (ENV_PLACEHOLDER_RE.test(val)) return;
      for (const pat of CONFIG_SECRET_PATTERNS) {
        if (pat.re.test(val)) {
          findings.push(
            makeFinding(
              "SEC004",
              doc.file,
              line,
              `MCP server \`${srv.name}\` has a hardcoded ${pat.name} in ${where}`,
              srv.name,
            ),
          );
          return;
        }
      }
      if (keyName && SECRET_ENV_KEY_RE.test(keyName) && val.trim().length >= 16) {
        findings.push(
          makeFinding(
            "SEC004",
            doc.file,
            line,
            `MCP server \`${srv.name}\` appears to hardcode a secret in ${where} — use an environment variable reference instead`,
            srv.name,
          ),
        );
      }
    };

    if (srv.url) scanValue("url", srv.url);
    if (srv.env) {
      for (const [k, v] of Object.entries(srv.env)) scanValue(`env.${k}`, v, k);
    }
    if (srv.headers) {
      for (const [k, v] of Object.entries(srv.headers)) scanValue(`headers.${k}`, v, k);
    }
    if (srv.args) {
      for (let idx = 0; idx < srv.args.length; idx++) scanValue(`args[${idx}]`, srv.args[idx]);
    }
  }

  return findings.filter((f) => !ignore.has(f.rule));
}
