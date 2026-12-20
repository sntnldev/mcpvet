/**
 * A small TypeScript MCP server that passes `mcpvet --strict`.
 *
 * Run it:  npm install @modelcontextprotocol/sdk zod && npx tsx server.ts
 * Lint it: npx github:sntnldev/mcpvet examples/notes-typescript/server.ts --strict
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

interface Note {
  id: string;
  title: string;
  body: string;
  tags: string[];
}

const notes = new Map<string, Note>();

const server = new McpServer(
  { name: "notes", version: "1.0.0" },
  {
    instructions:
      "A private notebook for this session. Notes are addressed by the id that create_note and search_notes return.",
  },
);

// Hints shared by the tools that only read. `title` is set per tool, never shared.
const READ_ONLY = { readOnlyHint: true, openWorldHint: false } as const;

server.registerTool(
  "search_notes",
  {
    title: "Search notes",
    description:
      "Find notes whose title, body or tags contain the query. Returns each match's id, title and tags; call get_note for the full text.",
    inputSchema: {
      query: z.string().min(1).describe("Words to look for (case-insensitive)."),
      tag: z.string().optional().describe("Only return notes carrying this tag."),
      limit: z.number().int().min(1).max(50).default(10).describe("Maximum number of notes to return."),
    },
    annotations: { title: "Search notes", ...READ_ONLY },
  },
  async ({ query, tag, limit }) => {
    const needle = query.toLowerCase();
    const hits = [...notes.values()]
      .filter((n) => (tag ? n.tags.includes(tag) : true))
      .filter((n) => `${n.title}\n${n.body}\n${n.tags.join(" ")}`.toLowerCase().includes(needle))
      .slice(0, limit)
      .map(({ id, title, tags }) => ({ id, title, tags }));
    return { content: [{ type: "text", text: JSON.stringify(hits, null, 2) }] };
  },
);

server.registerTool(
  "get_note",
  {
    title: "Get note",
    description: "Return one note's title, body and tags by id.",
    inputSchema: {
      id: z.string().describe("Note id, as returned by search_notes or create_note."),
    },
    annotations: { title: "Get note", ...READ_ONLY },
  },
  async ({ id }) => {
    const note = notes.get(id);
    if (!note) return { isError: true, content: [{ type: "text", text: `No note with id ${id}.` }] };
    return { content: [{ type: "text", text: JSON.stringify(note, null, 2) }] };
  },
);

server.registerTool(
  "create_note",
  {
    title: "Create note",
    description: "Save a new note and return its id. Existing notes are never changed by this tool.",
    inputSchema: {
      title: z.string().min(1).max(120).describe("Short title shown in search results."),
      body: z.string().describe("The note's text, in Markdown."),
      tags: z.array(z.string()).max(10).default([]).describe("Labels to file the note under."),
    },
    annotations: {
      title: "Create note",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  async ({ title, body, tags }) => {
    const id = `note_${notes.size + 1}`;
    notes.set(id, { id, title, body, tags });
    return { content: [{ type: "text", text: `Created ${id}.` }] };
  },
);

server.registerTool(
  "delete_note",
  {
    title: "Delete note",
    description: "Permanently delete one note by id. There is no undo.",
    inputSchema: {
      id: z.string().describe("Id of the note to delete."),
    },
    annotations: {
      title: "Delete note",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  async ({ id }) => {
    const existed = notes.delete(id);
    return { content: [{ type: "text", text: existed ? `Deleted ${id}.` : `No note with id ${id}.` }] };
  },
);

await server.connect(new StdioServerTransport());
