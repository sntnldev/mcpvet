import test from "node:test";
import assert from "node:assert/strict";

import { lintCatalog, parsePythonFastMcp, parseTypeScriptMcp, unresolvedNotes } from "../dist/index.js";

const TS = `
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { SHARED_DESC, FilterShape } from "./shared.js";

const DESC = "Look up the weather alerts in force for a US state " + "and return them most severe first.";
const server = new McpServer({ name: "wx", version: "2.1.0" }, { instructions: buildInstructions() });

server.registerTool("get_alerts", {
  title: "Get alerts",
  description: DESC,
  inputSchema: {
    state: z.string().length(2).describe("Two-letter state code (e.g. CA, NY)"),
    window: z.object({ from: z.string().describe("Start date."), to: z.string().describe("End date.") })
      .optional()
      .describe("Optional date window."),
    meta: z.record(z.string()).describe("Free-form labels."),
  },
  annotations: { title: "Get alerts", readOnlyHint: true, openWorldHint: true },
}, async () => ({ content: [] }));

server.registerTool("imported_parts", {
  title: "Imported parts",
  description: SHARED_DESC,
  inputSchema: { filter: FilterShape, q: z.string().describe("Query text.") },
  annotations: { title: "Imported parts", readOnlyHint: true, openWorldHint: false },
}, async () => ({ content: [] }));
`;

test("TypeScript: descriptions with parentheses, constants and nested objects are read in full", () => {
  const catalog = parseTypeScriptMcp(TS, "server.ts");
  assert.equal(catalog.serverName, "wx");
  assert.equal(catalog.serverVersion, "2.1.0");

  const tool = catalog.tools.find((t) => t.name === "get_alerts");
  assert.equal(
    tool.description,
    "Look up the weather alerts in force for a US state and return them most severe first.",
  );
  const props = tool.inputSchema.properties;
  // A `)` inside the string used to end the description early.
  assert.equal(props.state.description, "Two-letter state code (e.g. CA, NY)");
  assert.equal(props.state.minLength, 2);
  assert.equal(props.state.maxLength, 2);
  // `.optional()` on an object used to turn it into a string.
  assert.equal(props.window.type, "object");
  assert.deepEqual(Object.keys(props.window.properties), ["from", "to"]);
  assert.deepEqual(props.window.required, ["from", "to"]);
  assert.equal(props.window.description, "Optional date window.");
  assert.deepEqual(props.meta.additionalProperties, { type: "string" });
  assert.deepEqual(tool.inputSchema.required, ["state", "meta"]);
  assert.equal(tool.unresolved, undefined);
});

test("TypeScript: what cannot be read is marked, left open, and not reported on", () => {
  const catalog = parseTypeScriptMcp(TS, "server.ts");
  const tool = catalog.tools.find((t) => t.name === "imported_parts");

  assert.equal(tool.description, undefined);
  assert.deepEqual(tool.inputSchema.properties.filter, {});
  assert.deepEqual(tool.unresolved, ["description", "inputSchema.filter"]);
  assert.deepEqual(catalog.unresolved, ["instructions"]);

  // No "missing description" and no "untyped parameter" for parts that were never read.
  assert.deepEqual(lintCatalog(catalog), []);

  const notes = unresolvedNotes([catalog]);
  assert.equal(notes.length, 1);
  assert.match(notes[0], /^server\.ts: not read from source, so not checked: /);
  assert.match(notes[0], /server instructions/);
  assert.match(notes[0], /`imported_parts` \(description, inputSchema\.filter\)/);
  assert.match(notes[0], /--stdio/);
});

test("TypeScript: a part that is readable and wrong is still reported", () => {
  const catalog = parseTypeScriptMcp(
    `
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
const server = new McpServer({ name: "x", version: "1.0.0" });
server.registerTool("do_thing", {
  title: "Do thing",
  description: "Do it.",
  inputSchema: { items: z.array(z.any()), opts: z.object({}).passthrough() },
  annotations: { title: "Do thing" },
}, async () => ({ content: [] }));
`,
    "server.ts",
  );
  const rules = new Set(lintCatalog(catalog).map((f) => f.rule));
  assert.ok(rules.has("DESC001"));
  assert.ok(rules.has("DIR004"));
  assert.ok(rules.has("SCH001"));
  assert.equal(catalog.tools[0].unresolved, undefined);
});

const PY = `
from enum import Enum
from typing import Annotated, Optional
from pydantic import BaseModel, Field
from mcp.server.fastmcp import FastMCP
from mcp.types import ToolAnnotations
from .shared import SHARED_DESC, RemoteFilter

mcp = FastMCP("orders", instructions=build_instructions())


class Status(str, Enum):
    OPEN = "open"
    PAID = "paid"


class Window(BaseModel):
    start: str = Field(description="First day, YYYY-MM-DD.")
    end: Optional[str] = Field(None, description="Last day, YYYY-MM-DD.")


class Filter(BaseModel):
    status: Status = Field(description="Order state.")
    window: Optional[Window] = Field(None, description="Date window.")
    min_total: int = Field(0, ge=0, description="Smallest order total, in cents.")


def register(server):
    @server.tool(
        title="List orders",
        annotations=ToolAnnotations(title="List orders", readOnlyHint=True, openWorldHint=False),
    )
    def list_orders(
        filter: Annotated[Filter, Field(description="Which orders to return.")],
        limit: int = Field(description="Maximum number of orders."),
        cursor: Optional[str] = None,
        remote: RemoteFilter = None,
    ) -> str:
        """List orders that match a filter, newest first.

        Args:
            cursor: Token from a previous page.
            remote: Extra filter defined elsewhere.
        """
        return ""


@mcp.tool(
    title="Shared",
    description=SHARED_DESC,
    annotations=ToolAnnotations(title="Shared", readOnlyHint=True, openWorldHint=False),
)
def shared_tool(q: Annotated[str, Field(description="Query.")]) -> str:
    return ""
`;

test("Python: Pydantic models, enums, Field() defaults and indented decorators are read", () => {
  const catalog = parsePythonFastMcp(PY, "orders.py");
  assert.equal(catalog.serverName, "orders");

  // Registered inside `def register(server):`, which used to be skipped.
  const tool = catalog.tools.find((t) => t.name === "list_orders");
  assert.ok(tool, "tool registered inside a function is found");
  const props = tool.inputSchema.properties;

  // A BaseModel parameter is an object with its fields, not a string.
  assert.equal(props.filter.type, "object");
  assert.deepEqual(props.filter.properties.status.enum, ["open", "paid"]);
  assert.equal(props.filter.properties.min_total.minimum, 0);
  assert.equal(props.filter.properties.window.type, "object");
  assert.deepEqual(props.filter.properties.window.required, ["start"]);
  assert.deepEqual(props.filter.required, ["status"]);

  // `Field(description=...)` with no default leaves the parameter required.
  assert.deepEqual(tool.inputSchema.required, ["filter", "limit"]);
  assert.equal(props.limit.type, "integer");
  assert.equal(props.cursor.description, "Token from a previous page.");
});

test("Python: types and strings from other files are marked, left open, and not reported on", () => {
  const catalog = parsePythonFastMcp(PY, "orders.py");
  const listOrders = catalog.tools.find((t) => t.name === "list_orders");
  assert.equal(listOrders.inputSchema.properties.remote.type, undefined);
  assert.deepEqual(listOrders.unresolved, ["inputSchema.remote"]);

  const shared = catalog.tools.find((t) => t.name === "shared_tool");
  assert.equal(shared.description, undefined);
  assert.deepEqual(shared.unresolved, ["description"]);
  assert.deepEqual(catalog.unresolved, ["instructions"]);

  assert.deepEqual(lintCatalog(catalog), []);
});

test("Python: `@agent.tool` on another framework's Agent is not an MCP tool", () => {
  const catalog = parsePythonFastMcp(
    `
from pydantic_ai import Agent
agent = Agent("test")

@agent.tool
def roll(ctx) -> str:
    """Roll a die."""
    return "4"
`,
    "agent.py",
  );
  assert.deepEqual(catalog.tools, []);
});

test("TypeScript: a tool whose name is a constant from another file is named in a note, never skipped in silence", () => {
  const source = `
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { SEARCH_TOOL, TOOLS } from "./names.js";

const server = flags.traced ? tracer.createServer(info) : new McpServer(info);

server.registerTool(
  SEARCH_TOOL,
  { title: "Search", description: \`\${summaries.search} Returns the ten best matches.\`, inputSchema: { q: z.string() } },
  async ({ q }) => run(q),
);
server.tool(TOOLS.fetch, "Fetch one document by id.", { id: z.string() }, async ({ id }) => get(id));
server.registerTool("ping", { title: "Ping", description: "Check that the server is up." }, async () => ok());

// Not registrations: another library's \`.tool()\`, and a call with nothing after the name.
const helper = ai.tool(definition);
registry.tool(NAME);
`;
  const catalog = parseTypeScriptMcp(source, "server.ts");
  assert.deepEqual(catalog.tools.map((t) => t.name), ["ping"]);
  assert.deepEqual(catalog.unresolved, [
    "a tool registered as `SEARCH_TOOL` on line 8",
    "a tool registered as `TOOLS.fetch` on line 13",
  ]);
  const [note] = unresolvedNotes([catalog]);
  assert.match(note, /^server\.ts: not read from source, so not checked: a tool registered as `SEARCH_TOOL` on line 8; a tool registered as `TOOLS\.fetch` on line 13\./);
});

test("a file with no tools says so instead of reading as a pass", () => {
  const empty = parseTypeScriptMcp(`import { startServer } from "./server.js";\nstartServer();\n`, "index.ts");
  assert.equal(empty.tools.length, 0);
  const [note] = unresolvedNotes([empty]);
  assert.match(note, /^index\.ts: no tools were read from this file, so nothing was checked\./);
  assert.match(note, /--stdio/);

  const python = parsePythonFastMcp(`from .handlers import register\nregister()\n`, "server.py");
  assert.match(unresolvedNotes([python])[0], /^server\.py: no tools were read from this file/);

  // A file that has tools gets no such note.
  const full = parsePythonFastMcp(
    `from mcp.server.fastmcp import FastMCP\nmcp = FastMCP("x")\n\n@mcp.tool()\ndef ping() -> str:\n    """Check that the server is up."""\n    return "ok"\n`,
    "server.py",
  );
  assert.deepEqual(unresolvedNotes([full]), []);
});
