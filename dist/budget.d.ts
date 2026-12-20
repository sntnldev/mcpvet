import type { BudgetDiff, BudgetReport, ToolCatalog } from "./types.js";
export declare function computeBudget(catalog: ToolCatalog): BudgetReport;
export declare function formatBudgetText(reports: BudgetReport[]): string;
/**
 * Compare the Turn-1 bill of the current server with a baseline (the catalog on the main branch,
 * a committed `tools.json`, the last release). Tools are matched by name across every server given.
 */
export declare function diffBudgets(base: BudgetReport[], head: BudgetReport[]): BudgetDiff;
/** One sentence: where the bill stands and which way it moved. */
export declare function budgetDiffHeadline(diff: BudgetDiff, baseLabel: string): string;
export declare function formatBudgetDiffText(diff: BudgetDiff, baseLabel: string): string;
