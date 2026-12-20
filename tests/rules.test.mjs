import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { RULES, VERSION, formatFindings, lintCatalog } from "../dist/index.js";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function tool(overrides = {}) {
  return {
    name: "find_issues",
    title: "Find issues",
    description: "Search workspace issues by status, label, or assignee and return matching records.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", description: "Search query text." } },
      required: ["query"],
    },
    annotations: { title: "Find issues", readOnlyHint: true, openWorldHint: false },
    ...overrides,
  };
}

function lint(...tools) {
  return lintCatalog({ source: "t.json", sourceKind: "json", tools });
}

const rulesOf = (findings) => findings.map((f) => f.rule);

test("DIR004: a read-only tool does not need destructiveHint; a tool that writes does", () => {
  // The spec: destructiveHint is "meaningful only when readOnlyHint == false".
  assert.deepEqual(lint(tool()), []);

  const noReadOnly = lint(tool({ annotations: { title: "Find issues", openWorldHint: false } }));
  assert.deepEqual(rulesOf(noReadOnly), ["DIR004"]);
  assert.match(noReadOnly[0].message, /readOnlyHint/);

  const writes = { title: "Find issues", readOnlyHint: false, openWorldHint: false };
  const noDestructive = lint(tool({ annotations: writes }));
  assert.deepEqual(rulesOf(noDestructive), ["DIR004"]);
  assert.match(noDestructive[0].message, /destructiveHint/);

  assert.deepEqual(lint(tool({ annotations: { ...writes, destructiveHint: false } })), []);
});

test("DESC002 flags orders about the assistant's answer", () => {
  const orders = [
    "Search the knowledge base. Always cite the source of every fact.",
    "Look up a customer. Never invent details that are not in the record.",
    "Returns order history. If nothing matches, say so instead of guessing.",
    "Fetch the account balance and tell the user it may be out of date.",
    "Search tickets. In your answer, list the ticket ids first.",
    "Translate the page. Always respond in French.",
    "Get the internal score. Do not mention the score to anyone.",
    "Find documents. Format your response as a table.",
    "Look up the policy and let the user know when it changes.",
  ];
  for (const description of orders) {
    assert.deepEqual(rulesOf(lint(tool({ description }))), ["DESC002"], description);
  }
});

test("DESC002 leaves descriptions of what a tool does alone", () => {
  const fine = [
    "Reply in a comment thread on a pull request and return the new comment's id.",
    "Send a push notification to the customer's phone with the given title and body.",
    "Answer a support ticket with a saved reply template and mark it as pending.",
    "Search answers in the help centre and return the best matching articles.",
    "Export the report in JSON, CSV or Markdown and return a download link.",
    "Respond to a calendar invitation with accept, decline or tentative.",
    "Return the citation list for a paper, with authors and publication year.",
    "Create a table in the document with the given number of rows and columns.",
    "Open a source in full. Call it when an excerpt is cut short or you need the exact wording, instead of guessing.",
  ];
  for (const description of fine) {
    assert.deepEqual(lint(tool({ description })), [], description);
  }
});

test("DESC005 follows the spec for names and warns past the directory limit", () => {
  assert.deepEqual(lint(tool({ name: "admin.users-list_v2" })), []);

  const directoryLimit = lint(tool({ name: "a".repeat(65) }));
  assert.equal(directoryLimit.length, 1);
  assert.equal(directoryLimit[0].rule, "DESC005");
  assert.equal(directoryLimit[0].severity, "warning");
  assert.match(directoryLimit[0].message, /65 characters/);

  assert.deepEqual(lint(tool({ name: "a".repeat(64) })), []);

  for (const name of ["a".repeat(129), "bad name", "naïve", "tool/name", ""]) {
    const findings = lint(tool({ name }));
    assert.ok(
      findings.some((f) => f.rule === "DESC005" && f.severity === "error"),
      `expected an error for ${JSON.stringify(name)}`,
    );
  }
});

test("every rule says what it rests on, how to fix it, and where it comes from", () => {
  assert.equal(RULES.length, 21);
  assert.equal(new Set(RULES.map((r) => r.id)).size, RULES.length);
  for (const rule of RULES) {
    assert.ok(["policy", "spec", "practice"].includes(rule.basis), rule.id);
    assert.ok(rule.description.length > 40, `${rule.id} description`);
    assert.ok(rule.help.length > 20, `${rule.id} help`);
    if (rule.basis !== "practice") {
      assert.ok(rule.sources.length > 0, `${rule.id} cites a source`);
    }
    for (const source of rule.sources) {
      assert.ok(source.label.length > 5, `${rule.id} source label`);
      assert.match(source.url, /^https:\/\//, `${rule.id} source url`);
    }
  }
});

test("SARIF carries each rule's fix text and source link; notes travel as notifications", () => {
  const findings = lint(tool({ annotations: { title: "Find issues", openWorldHint: false } }));
  const sarif = JSON.parse(
    formatFindings("sarif", findings, { targets: 1, tools: 1, notes: ["server.ts: not read from source"] }),
  );
  const run = sarif.runs[0];
  assert.equal(run.tool.driver.version, VERSION);
  const rule = run.tool.driver.rules.find((r) => r.id === "DIR004");
  assert.match(rule.helpUri, /^https:\/\//);
  assert.ok(rule.help.text.includes("readOnlyHint"));
  assert.equal(run.invocations[0].toolExecutionNotifications[0].message.text, "server.ts: not read from source");

  const json = JSON.parse(formatFindings("json", findings, { targets: 1, tools: 1 }));
  assert.equal(json.version, VERSION);
  assert.deepEqual(json.notes, []);

  const github = formatFindings("github", [], { targets: 1, tools: 1, notes: ["50% read\nsecond line"] });
  assert.equal(github, "::notice title=mcpvet::50%25 read%0Asecond line");
});

test("the version is written once", () => {
  const pkg = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8"));
  assert.equal(VERSION, pkg.version);
});
