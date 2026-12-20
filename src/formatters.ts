import { RULES } from "./rules.js";
import type { Finding } from "./types.js";
import { VERSION } from "./version.js";

export type OutputFormat = "text" | "json" | "github" | "sarif";

export interface CheckSummary {
  targets: number;
  tools: number;
  /** Things the reader should know that are not findings (parts that could not be read). */
  notes?: readonly string[];
}

function useColor(explicit?: boolean): boolean {
  if (explicit !== undefined) return explicit;
  if (process.env.NO_COLOR !== undefined) return false;
  if (process.env.FORCE_COLOR === "0") return false;
  return Boolean(process.stdout.isTTY);
}

const ANSI = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  red: "\x1b[31m",
  yellow: "\x1b[33m",
  green: "\x1b[32m",
  cyan: "\x1b[36m",
};

export function formatFindingsText(
  findings: Finding[],
  summary: CheckSummary,
  options: { color?: boolean } = {},
): string {
  const color = useColor(options.color);
  const paint = (code: string, text: string) => (color ? `${code}${text}${ANSI.reset}` : text);

  const lines: string[] = [];
  for (const f of findings) {
    const sev =
      f.severity === "error"
        ? paint(ANSI.red + ANSI.bold, "error")
        : paint(ANSI.yellow, "warn ");
    const loc = paint(ANSI.dim, `${f.file}:${f.line}`);
    const rule = paint(ANSI.cyan, f.rule);
    lines.push(`${loc}  ${sev}  ${rule}  ${f.message}`);
  }
  const errors = findings.filter((f) => f.severity === "error").length;
  const warnings = findings.filter((f) => f.severity === "warning").length;
  if (lines.length > 0) lines.push("");
  for (const note of summary.notes ?? []) {
    lines.push(`${paint(ANSI.cyan, "note:")} ${note}`);
  }
  if ((summary.notes ?? []).length > 0) lines.push("");

  const statusText =
    errors > 0
      ? paint(ANSI.red, `${errors} error(s)`)
      : paint(ANSI.green, "0 error(s)");
  const warnText =
    warnings > 0
      ? paint(ANSI.yellow, `${warnings} warning(s)`)
      : "0 warning(s)";
  lines.push(
    `mcpvet checked ${summary.targets} target(s), ${summary.tools} tool(s): ${statusText}, ${warnText}.`,
  );
  return lines.join("\n");
}

export function formatFindingsJson(findings: Finding[], summary: CheckSummary): string {
  const errors = findings.filter((f) => f.severity === "error").length;
  const warnings = findings.filter((f) => f.severity === "warning").length;
  return JSON.stringify(
    {
      tool: "mcpvet",
      version: VERSION,
      summary: {
        targets: summary.targets,
        tools: summary.tools,
        errors,
        warnings,
      },
      findings,
      notes: [...(summary.notes ?? [])],
    },
    null,
    2,
  );
}

function escapeGithubData(s: string): string {
  return s.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}

export function formatFindingsGithub(findings: Finding[], notes: readonly string[] = []): string {
  const lines = findings.map((f) => {
    const cmd = f.severity === "error" ? "error" : "warning";
    const file = f.file.replace(/,/g, "%2C").replace(/:/g, "%3A");
    const title = escapeGithubData(`${f.rule}${f.tool ? ` (${f.tool})` : ""}`);
    const msg = escapeGithubData(f.message);
    return `::${cmd} file=${file},line=${f.line},title=${title}::${msg}`;
  });
  for (const note of notes) {
    lines.push(`::notice title=mcpvet::${escapeGithubData(note)}`);
  }
  return lines.join("\n");
}

export function formatFindingsSarif(findings: Finding[], notes: readonly string[] = []): string {
  const usedRules = new Set(findings.map((f) => f.rule));
  const sarifRules = RULES.filter((r) => usedRules.has(r.id)).map((r) => ({
    id: r.id,
    name: r.title,
    shortDescription: { text: r.title },
    fullDescription: { text: r.description },
    help: { text: r.help },
    ...(r.sources.length > 0 ? { helpUri: r.sources[0].url } : {}),
    defaultConfiguration: {
      level: r.severity === "error" ? "error" : "warning",
    },
  }));

  const results = findings.map((f) => ({
    ruleId: f.rule,
    level: f.severity === "error" ? "error" : "warning",
    message: { text: f.message },
    locations: [
      {
        physicalLocation: {
          artifactLocation: { uri: f.file },
          region: { startLine: Math.max(1, f.line) },
        },
      },
    ],
  }));

  return JSON.stringify(
    {
      $schema:
        "https://raw.githubusercontent.com/oasis-tcs/sarif-spec/main/sarif-2.1/schema/sarif-schema-2.1.0.json",
      version: "2.1.0",
      runs: [
        {
          tool: {
            driver: {
              name: "mcpvet",
              version: VERSION,
              informationUri: "https://github.com/sntnldev/mcpvet",
              rules: sarifRules,
            },
          },
          ...(notes.length > 0
            ? {
                invocations: [
                  {
                    executionSuccessful: true,
                    toolExecutionNotifications: notes.map((text) => ({
                      level: "note",
                      message: { text },
                    })),
                  },
                ],
              }
            : {}),
          results,
        },
      ],
    },
    null,
    2,
  );
}

export function formatFindings(format: OutputFormat, findings: Finding[], summary: CheckSummary): string {
  if (format === "json") return formatFindingsJson(findings, summary);
  if (format === "github") return formatFindingsGithub(findings, summary.notes);
  if (format === "sarif") return formatFindingsSarif(findings, summary.notes);
  return formatFindingsText(findings, summary);
}
