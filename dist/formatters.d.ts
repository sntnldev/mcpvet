import type { Finding } from "./types.js";
export type OutputFormat = "text" | "json" | "github" | "sarif";
export interface CheckSummary {
    targets: number;
    tools: number;
    /** Things the reader should know that are not findings (parts that could not be read). */
    notes?: readonly string[];
}
export declare function formatFindingsText(findings: Finding[], summary: CheckSummary, options?: {
    color?: boolean;
}): string;
export declare function formatFindingsJson(findings: Finding[], summary: CheckSummary): string;
export declare function formatFindingsGithub(findings: Finding[], notes?: readonly string[]): string;
export declare function formatFindingsSarif(findings: Finding[], notes?: readonly string[]): string;
export declare function formatFindings(format: OutputFormat, findings: Finding[], summary: CheckSummary): string;
