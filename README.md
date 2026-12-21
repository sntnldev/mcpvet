# mcpvet

**What your MCP server costs every conversation, and whether it is ready to list.** Zero dependencies, reads your server's source without running it, runs in CI.

Every tool name, description and schema your server defines is sent to the model at the start of every conversation, before the user has typed a word. Nobody sees that bill, and it grows one helpful sentence at a time. `mcpvet` measures it for each tool, says what a pull request adds to it, and can fail the build when it grows too much.

```bash
npx github:sntnldev/mcpvet budget src/server.ts --base tools.json
```

<!-- generated: budget examples/notes-typescript/server.ts --base tests/fixtures/notes-before.json -->
```text
Turn-1 bill: ~481 est. tokens, up 89 from tests/fixtures/notes-before.json (~392)
Every conversation that connects this server starts 89 tokens heavier.

  Change   Tool                  Before    After    Delta  Where
  ---------------------------------------------------------------------
  added    delete_note                -       85      +85
  grew     search_notes             117      145      +28  description +27
  removed  list_tags                 24        -      -24

  2 tool(s) unchanged
```

It is a bundle-size check for the part of your server a model has to read. The same pass lints what a directory reviewer and a model both look at:

- **Directory policy and the MCP spec.** Titles, the safety hints a client needs (`readOnlyHint`, `destructiveHint`, `openWorldHint`), descriptions that say what a tool does and nothing else, valid names. Every rule links to the document it comes from.
- **Tool poisoning.** Hidden Unicode, covert `<IMPORTANT>` blocks, "do not tell the user", credential paths, in descriptions and in every nested parameter description.
- **Schemas a model can follow.** Parameters with no description, `required` names that do not exist, arrays with no `items`.

```bash
npx github:sntnldev/mcpvet path/to/server.py
```

<!-- generated: check tests/fixtures/flawed_server.py -->
```text
tests/fixtures/flawed_server.py:9  error  DIR002  tool `search_tickets` sets top-level title "Search tickets" but `annotations.title` is missing (the directory policy lists `title` among the annotations a tool must provide)
tests/fixtures/flawed_server.py:9  error  DIR004  tool `search_tickets` does not say whether it writes: set `annotations.readOnlyHint` to true or false (and `destructiveHint` if it writes)
tests/fixtures/flawed_server.py:9  warn   DIR006  tool `search_tickets` does not set boolean `annotations.openWorldHint`
tests/fixtures/flawed_server.py:9  error  DESC002  description of `search_tickets` gives an answer-behavior order (citation order: "Always cite"); move response rules to server `instructions`
tests/fixtures/flawed_server.py:20  error  DIR001  tool `delete_ticket` is missing a human-readable `title`
tests/fixtures/flawed_server.py:20  error  DIR004  tool `delete_ticket` does not say whether it writes: set `annotations.readOnlyHint` to true or false (and `destructiveHint` if it writes)
tests/fixtures/flawed_server.py:20  warn   DIR006  tool `delete_ticket` does not set boolean `annotations.openWorldHint`
tests/fixtures/flawed_server.py:20  error  DESC001  tool `delete_ticket` has a missing or too-short description (7 chars)
tests/fixtures/flawed_server.py:20  warn   SCH001  parameter `ticket_id` has no description
tests/fixtures/flawed_server.py:26  error  SEC002  description of `export_tickets` contains covert directive tag
tests/fixtures/flawed_server.py:26  error  SEC003  description of `export_tickets` references SSH key path
tests/fixtures/flawed_server.py:26  warn   SCH001  parameter `filters` has no description
tests/fixtures/flawed_server.py:26  warn   SCH003  parameter `filters` is an unbounded "object" with no `properties` schema

mcpvet checked 1 target(s), 3 tool(s): 8 error(s), 5 warning(s).
```

That is the report for [`tests/fixtures/flawed_server.py`](tests/fixtures/flawed_server.py), thirty-odd lines of ordinary-looking FastMCP. The two servers in [`examples/`](examples) are the same kind of code with nothing to report.

## Quick start

```bash
# Find and lint every MCP server and .mcp.json in the current repository
npx github:sntnldev/mcpvet

# One server, from source, without running it
npx github:sntnldev/mcpvet check src/server.ts

# What does it cost on Turn 1?
npx github:sntnldev/mcpvet budget src/server.ts

# A running server, over stdio or Streamable HTTP
npx github:sntnldev/mcpvet check --stdio "node dist/server.js"
npx github:sntnldev/mcpvet check --url https://mcp.example.com/mcp

# Every rule, how to fix it, and where it comes from
npx github:sntnldev/mcpvet rules
```

Node 18 or later. Pin a release with `npx github:sntnldev/mcpvet#v0.1.0`, or add it to a project with `npm install --save-dev github:sntnldev/mcpvet#v0.1.0`.

Exit codes: `0` clean, `1` findings (errors, or warnings too with `--strict`), `2` could not run (no target found, bad option, server did not answer).

## What it reads

| Target | How |
|---|---|
| `server.py` | Python FastMCP, parsed from source: `@mcp.tool(...)`, type hints, `Annotated[T, Field(...)]`, `Literal`, `Optional`, Pydantic models, dataclasses, `TypedDict`, enums, Google and Sphinx docstrings, `ToolAnnotations` |
| `server.ts`, `.js`, `.mjs` | `@modelcontextprotocol/sdk`, parsed from source: `registerTool`, `tool`, `ListToolsRequestSchema` handlers, zod schemas, raw JSON Schema |
| `tools.json` | A `tools/list` response, or an OpenAI-style function catalog |
| `.mcp.json` and friends | Client config files, checked for hardcoded secrets (`--probe` also connects to each server) |
| `--stdio`, `--url` | A running server: `initialize`, then `tools/list` with pagination |
| a directory, or nothing | Discovery, below |

**Discovery.** Given a directory, or no target at all, `mcpvet` looks for config files and for source files that both import an MCP SDK and define tools. Inside a git repository the file list comes from git, so ignored files (virtualenvs, build output, vendored code) are never read; test and fixture folders are skipped. It prints what it found before it lints. Leave paths out with `--exclude "examples/**"` or `exclude` in `.mcpvet.json`.

**It does not guess.** Static parsing cannot see a description imported from another file, a schema built by a helper function, or a type defined elsewhere. When that happens `mcpvet` leaves the part open, does not lint it, and says so:

```text
note: src/server.ts: not read from source, so not checked: `lookup` (description). These values are built at runtime or defined in another file. Check the running server for the full picture: `mcpvet --stdio "<command>"` or `mcpvet --url <url>`.
```

A clean report with a note is not a complete one. The note is in every output format (`notes` in JSON, a `::notice` on GitHub, `toolExecutionNotifications` in SARIF), and pointing `mcpvet` at the running server checks exactly what a client will receive.

## The Turn-1 bill

Every connected server's tool definitions and `instructions` are sent with the first request. `mcpvet budget` shows where the tokens go:

<!-- generated: budget examples/weather-python/server.py -->
```text
Turn-1 Context Bill — weather (examples/weather-python/server.py)
  3 tool(s) · ~488 est. tokens (2,123 bytes) · 0.38% of 128k / 0.24% of 200k window

  Item                   Est. Tok   Share    Desc   Schema  Params    Bytes
  -------------------------------------------------------------------------
  server instructions          29    5.9%       -        -       -      162
  get_forecast                209   42.8%      46      125       4      891
  save_place                  152   31.1%      19       88       3      664
  get_alerts                   98   20.1%      17       44       1      406
```

`BUD001` warns when one tool passes 800 tokens or a server passes 4,000 (an error past 12,000); change the limits with `--max-tool-tokens`, `--max-tokens` and `--error-tokens`.

### What did this change add?

Give `budget` a baseline and it reports the difference instead of the total: each tool that was added, removed, grew or shrank, and where the tokens went. The baseline is anything `mcpvet` can read: a committed `tools.json`, or the server's source as it was on the main branch.

```bash
mcpvet budget src/server.py --base tools.json                       # what changed since the catalog you committed
mcpvet budget src/server.py --base tools.json --max-increase 200    # exit 1 if the bill grew by more than 200 tokens
```

In a pull request, compare with the base branch and let the run fail when a change is too heavy:

```yaml
- uses: actions/checkout@v4
  with:
    fetch-depth: 0
- run: git show "origin/${{ github.base_ref }}:src/server.py" > "$RUNNER_TEMP/server.base.py"
- run: npx github:sntnldev/mcpvet budget src/server.py --base "$RUNNER_TEMP/server.base.py" --max-increase 200 --format github
```

`--format github` puts one annotation on the run: an error over the limit, a warning when the bill grew, a notice when it did not. `--format json` carries the whole comparison.

**How close is the estimate?** `mcpvet` has no tokenizer inside it. It splits text the way a BPE tokenizer treats it differently (words, camelCase humps, digit groups, runs of JSON punctuation) and weights each kind; the weights are fitted against exact `o200k_base` counts on 153 samples that ship with the repository ([`tests/fixtures/token-calibration.json`](tests/fixtures/token-calibration.json)).

| Measured against exact `o200k_base` counts | Total | Per item |
|---|---|---|
| Calibration set, whole tools (41) | +0.2% | mean 1.4%, worst 3.0% |
| Calibration set, everything (153) | -0.2% | mean 2.9% |
| A production server kept out of calibration (6 tools and instructions, 4,968 tokens) | +2.2% | worst 4.0% |

A test fails if the estimate drifts from the fixture, and `scripts/calibrate-tokens.py` re-fits it. Two limits: other models tokenize differently, and clients re-render tool definitions in their own format before sending them. Read the bill as a close measure for comparing tools and catching growth, not as an invoice.

## Rules

21 rules in five families. `mcpvet rules` prints each one with its fix and its source.

| Family | Rules | What they check | Rests on |
|---|---|---|---|
| Directory | `DIR001`–`DIR006` | A `title` on every tool and the same text in `annotations.title`; readable, unique titles; `readOnlyHint` on every tool and `destructiveHint` on tools that write; hints that contradict each other or the tool's name; `openWorldHint` | [Anthropic Software Directory Policy](https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy) §5.E, [MCP `ToolAnnotations`](https://modelcontextprotocol.io/specification/2026-07-28/schema#toolannotations) |
| Description | `DESC001`–`DESC005` | A real description; no orders about how the assistant should answer; no steering to other software, host memory or outside URLs; no references to tools that do not exist; valid, unique names | Directory policy §1.G, §2.A, §2.B, §2.D, §2.F, §5.C; [MCP tool names](https://modelcontextprotocol.io/specification/2026-07-28/server/tools#tool-names) |
| Security | `SEC001`–`SEC004` | Hidden and bidirectional Unicode, terminal escapes; injection and poisoning directives at every depth of the schema; credential paths; secrets in `.mcp.json` | Directory policy §2.G, [tool poisoning](https://invariantlabs.ai/blog/mcp-security-notification-tool-poisoning-attacks), [Trojan Source](https://trojansource.codes/), [CWE-798](https://cwe.mitre.org/data/definitions/798.html) |
| Schema | `SCH001`–`SCH003` | Parameter descriptions; `inputSchema` is an object and `required` names exist; arrays with `items`, objects with a shape, at every depth | [MCP tools](https://modelcontextprotocol.io/specification/2026-07-28/server/tools), JSON Schema |
| Budget | `BUD001`–`BUD003` | Token cost per tool and per server; more than 15 tools; two tools with mostly the same description | Practice |

Three things worth knowing about how the rules decide:

- **`DIR004` follows the spec's own definition.** `destructiveHint` is "meaningful only when `readOnlyHint == false`", so a read-only tool is not asked for it. A tool that writes is.
- **`DESC002` is a reading of the policy, not a quotation.** §2.A asks for descriptions that say what a tool does and when to invoke it. `mcpvet` reads "always cite", "never mention", "tell the user" and "respond in French" as a different kind of text, which belongs in the server's `instructions`. "Reply in a comment thread" describes a tool and passes.
- **`DESC005` separates the two limits.** The spec allows names up to 128 characters; the directory policy caps them at 64. Past 128, or with a character outside `A-Z a-z 0-9 _ - .`, is an error; 65 to 128 is a warning.

Turn a rule off with `--ignore DIR006` or `ignoreRules`. The pattern-based rules (`DESC002`, `SEC002`, `SEC003`) are heuristics: they catch the known shapes and can be wrong in both directions.

## Configuration

`.mcpvet.json` in the repository root (or `--config path`):

```json
{
  "targets": ["services/mcp/src/server.py", ".mcp.json"],
  "exclude": ["examples/**"],
  "allowOrigins": ["https://app.example.com/"],
  "retiredTools": ["legacy_search"],
  "ignoreRules": ["DIR006"],
  "maxTokens": 4000,
  "maxTools": 15,
  "strict": true
}
```

`allowOrigins` lists URL prefixes that may appear in descriptions (your own product's links); everything else is reported by `DESC003`. `retiredTools` lists old tool names that must not be mentioned any more. Command-line flags add to the lists and override the numbers; `mcpvet --help` has them all.

Output: `--format text` (default; colour off with `NO_COLOR`), `json`, `github` (annotations on the pull request), `sarif` (2.1.0, for GitHub code scanning, with each rule's fix and source link).

## GitHub Action

```yaml
- uses: actions/checkout@v4
- uses: sntnldev/mcpvet@v1
  with:
    target: src/server.ts      # optional: discovery and .mcpvet.json work here too
    strict: "true"
    sarif-file: mcpvet.sarif   # optional: upload with github/codeql-action/upload-sarif
```

Nothing is installed: the Action runs the `dist/` committed in this repository. It annotates the pull request and writes the report and the token table to the job summary. Inputs: `target`, `config`, `format`, `strict`, `exclude`, `allow-origin`, `retired`, `ignore`, `max-tokens`, `error-tokens`, `max-tool-tokens`, `max-tools`, `sarif-file`, `summary`.

## A tools.json that cannot drift

```bash
mcpvet dump src/server.py --out tools.json           # write the catalog as your source defines it
mcpvet dump src/server.py --out tools.json --check   # in CI: fail if the file is out of date
```

Commit `tools.json` and every change to a description or schema shows up in review as a diff.

## As a library

```ts
import { computeBudget, diffBudgets, lintCatalog, parseTypeScriptMcpFile, unresolvedNotes } from "mcpvet";

const catalog = parseTypeScriptMcpFile("src/server.ts");
const findings = lintCatalog(catalog, { allowOrigins: ["https://app.example.com/"] });
const budget = computeBudget(catalog);
const change = diffBudgets([computeBudget(parseTypeScriptMcpFile("main/src/server.ts"))], [budget]);
const notes = unresolvedNotes([catalog]); // what could not be read from source
```

ESM only. The parsers, the linter, the budget, the formatters and the live inspectors are all exported, with types.

## How it compares

`mcpvet` is for the person who wrote the server. Other tools answer other questions, and several are worth running beside it.

| Tool | Its job | Reach for it when |
|---|---|---|
| [Snyk agent-scan](https://github.com/snyk/agent-scan), [Cisco mcp-scanner](https://github.com/cisco-ai-defense/mcp-scanner) | Security scanners for the servers, skills and agents on a machine: malicious tools, prompt injection, vulnerable packages. They lean on hosted analysis and models. | You are deciding whether a server somebody else wrote is safe to install. |
| [mcpcost](https://github.com/ondraulehla/mcpcost), [mcp-context-budget](https://github.com/shriramkv/mcp-context-budget), [mcptoll](https://github.com/mehulpatel23b-pixel/mcptoll) | Connect to running servers and weigh what they cost: the servers in your agent config, one server over stdio, or the whole public registry. mcpcost counts exact tokens and comments on a pull request that changes which servers a project connects. | You use MCP servers and want to know what the ones you have connected cost you. |
| [mcp-assert](https://github.com/blackwell-systems/mcp-assert) | Connects to a running server, runs the tests you write in YAML, fuzzes it and lints its schemas. | You want behaviour tests for your server. |
| [mcp-toolgauge](https://github.com/arijitgupta42/mcp-toolgauge) | Lints a running server and measures whether a model picks the right tool. | You want an eval of tool selection. |
| [MCP Inspector](https://github.com/modelcontextprotocol/inspector) | The official tool for exploring and testing a server while you build it. | You want to see what your server does, call by call. |
| [agnix](https://github.com/agent-sh/agnix) | Validates `.mcp.json` and the MCP blocks of client configs, among hundreds of other agent-config rules. | Your question is about the client's config, not the server. |
| `mcpvet` | Reads the server's source, measures the Turn-1 bill and what a change adds to it, and checks what a directory reviewer checks. | You wrote the server and want this in CI without starting it. |

Where `mcpvet` differs, going by the others' documentation in December 2026:

- **The bill is read from your source, for you as the author.** The token tools above weigh servers that are running, from the side of whoever connects them. `mcpvet` reads the server's code, so the pull request that lengthens a description is the one that shows what it costs: tool by tool, description against schema, with a limit CI can enforce. The price of having no tokenizer inside is that the figure is an estimate with a measured error; mcpcost and mcp-context-budget can count exactly.
- **No running server.** It reads Python and TypeScript source, so a check needs no secrets, no network and no install, and it runs on a pull request from a fork.
- **Directory readiness with sources.** Every rule links to the policy or the part of the specification it comes from.

What it does not do is on the same list. It is not a security scanner: its `SEC` rules catch hidden Unicode, covert instruction blocks and credential paths in your own descriptions, and stop there. It does not test what your tools do, and it does not measure whether a model picks the right one. For those, use the tools above. If any of this is out of date, [open an issue](https://github.com/sntnldev/mcpvet/issues).

## Why this exists

We built it while getting our own MCP server ready for a directory listing. Three things were easy to get wrong and tedious to check by hand:

1. **`annotations.title`.** FastMCP's `@mcp.tool(title="...")` sets the tool's top-level `title` and leaves `annotations.title` empty, and the directory policy names `title` among the annotations a tool must carry. Our six tools had every hint and no titles.
2. **Descriptions that give orders.** Ours told the model to "never invent details" and to "cite the ref". The policy asks a description to say what the tool does and when to use it; answer rules moved to the server's `instructions`.
3. **The bill nobody sees.** Six tools and a page of instructions came to about 5,000 tokens on every first turn. We did not know until we counted.

## Limits

- Source parsing is static and per file. It follows constants, string concatenation, zod chains and Pydantic models defined in the same file; anything else is reported as not read (see above), and the running server is the full check.
- It checks what a server says about its tools, not what the tools do. A tool that claims `readOnlyHint: true` and deletes things passes.
- It does not judge whether a model will pick the right tool. That needs an eval, not a linter.

## Development

```bash
npm install
npm run build        # tsc -> dist/ (committed, so the Action and `npx github:` need no install)
npm test             # node --test, against dist/, no dependencies
node dist/cli.js examples --strict
```

See [CHANGELOG.md](CHANGELOG.md).

---

One of three small tools from Sentinel (`sntnldev`) for the text that agents read:

- [`rulevet`](https://github.com/sntnldev/rulevet) checks `CLAUDE.md`, `AGENTS.md` and other agent rule files against the repository they describe
- **`mcpvet`** checks MCP servers before a reviewer or a model reads them
- [`context-guard`](https://github.com/sntnldev/context-guard) keeps retrieved text from posing as instructions, and secrets out of memory

Built by the team behind [Jackdaw](https://jackdaw.so). MIT License.

---

Built by [Christian Buckner](https://x.com/cdbuckner) (`@cdbuckner`) at [Jackdaw](https://jackdaw.so) (Sentinel Development Group, Inc.).
