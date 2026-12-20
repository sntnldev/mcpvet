# Changelog

All notable changes to `mcpvet` are recorded here. Versions follow [semantic versioning](https://semver.org/).

## 0.1.0 — 2026-12-06

First release.

### Checks

- 21 rules in five families (`DIR`, `DESC`, `SEC`, `SCH`, `BUD`). Each rule states what it rests on (a directory policy, the MCP specification, or practice), how to fix a finding, and links to its source; `mcpvet rules` prints all of it and SARIF output carries it.
- `DIR004` asks every tool for `readOnlyHint` and only tools that write for `destructiveHint`, as the specification defines the two.
- `DESC005` follows the specification for tool names (1-128 characters, `A-Z a-z 0-9 _ - .`) and warns from 65 characters, the directory limit.

### Reading servers

- Python FastMCP and TypeScript `@modelcontextprotocol/sdk` servers are parsed from source without running them, including constants, string concatenation, zod chains, Pydantic models, dataclasses, `TypedDict` and enums defined in the same file.
- What cannot be read from source (an imported constant, a schema built by a helper) is left open, not linted, and named in a note in every output format. `mcpvet` does not guess.
- A tool registered under a name that is a constant from another file is named in that note too, and a file with no tools in it says so: neither can read as a clean pass.
- `tools/list` JSON, OpenAI-style catalogs and `.mcp.json` configs.
- Running servers over stdio (`--stdio`) and Streamable HTTP (`--url`), with pagination. A stdio server that ignores SIGTERM is killed after a second, so a run cannot hang.

### Discovery

- With a directory or no target, finds config files and source files that import an MCP SDK and define tools. Inside a git repository the file list comes from git, so ignored files are never read. `--exclude` and `exclude` in `.mcpvet.json` leave paths out.

### Turn-1 token budget

- `mcpvet budget --base <tools.json or server source>` reports what a change adds to the bill: each tool that was added, removed, grew or shrank, and where the tokens went. `--max-increase <n>` exits 1 when the bill grew by more than `n` tokens, and `--format github` puts the result on the run as one annotation.
- `mcpvet budget` prints tokens per tool and per server. The estimate is fitted against exact `o200k_base` counts on a calibration set that ships with the repository; a test fails if it drifts. Measured error is in the README.

### Running it

- `text`, `json`, `github` and `sarif` output; `.mcpvet.json` project config; `mcpvet dump --out tools.json --check` to keep a committed catalog in step with the source.
- Composite GitHub Action (`sntnldev/mcpvet@v1`) that runs the committed `dist/` with no install, tested on Linux and macOS runners.
- The CLI sets its exit code and lets the process end by itself, so output sent to a pipe or a file is always complete.
