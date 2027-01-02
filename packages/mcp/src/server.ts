import type { FullUser } from "@cw/auth";
import { env } from "@cw/config";
import { list as fsList, readFile, userActor } from "@cw/fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { formatError, formatList, numberLines } from "./format";
import * as ops from "./ops";
import * as S from "./schemas";

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
type ToolResult = { content: Content[]; isError?: boolean };

const text = (t: string): ToolResult => ({ content: [{ type: "text", text: t }] });

async function run(fn: () => Promise<string | Content[]>): Promise<ToolResult> {
  try {
    const r = await fn();
    return typeof r === "string" ? text(r) : { content: r };
  } catch (err) {
    return { content: [{ type: "text", text: formatError(err) }], isError: true };
  }
}

const DOCS_CAP = 40_000;

/** Server instructions: tree conventions, the user's memory.md and the docs in /system/docs. */
export async function buildInstructions(user: FullUser): Promise<string> {
  const actor = userActor(user.id);
  const handle = user.handle!;
  let memory = "(empty)";
  try {
    memory = (await readFile(actor, `/${handle}/memory.md`, { full: true })).text ?? "(empty)";
  } catch {
    memory = "(missing: create it with write)";
  }
  let docs = "";
  try {
    const { entries } = await fsList(actor, "/system/docs", 1);
    for (const e of entries.filter((x) => x.kind === "file").sort((a, b) => (a.name === "README.md" ? -1 : b.name === "README.md" ? 1 : a.name.localeCompare(b.name)))) {
      const body = (await readFile(actor, e.path, { full: true })).text ?? "";
      if (docs.length + body.length > DOCS_CAP) {
        docs += `\n\n## ${e.path}\n(${e.purpose}. Not included here: read it with the read tool.)`;
      } else docs += `\n\n## ${e.path}\n${body}`;
    }
  } catch {
    docs = "\n(no docs found)";
  }
  return `You are connected to context-world: one shared, hierarchical file tree on a server, built for AI agents to navigate and for people to build things in.

You act as @${handle}. Your root is /${handle}. Work there unless asked otherwise.

Conventions:
- One global tree. The top level holds only user roots (/<handle>). /system holds built-in schemas, docs and examples (read-only).
- Every folder has a one-line purpose (mkdir requires it). Every file version has a purpose (write requires it for new files). Write good purposes: they are how others find things.
- Writes need expectedVersion: "new" for a new file, else the current version. On CONFLICT you get the current content: merge your change into it and retry. Identical content creates no new version.
- Use edit for small changes, write for new files or full rewrites. Paths are absolute; names are case-insensitive unique per folder.
- File kinds: text (md, code, html, json, csv: write/edit), pdf and image (uploaded in the web UI; read returns the text of a PDF, and an image as it is), sqlite (read with query, create and change with execute; databases of apps are changed only by the app).
- Find things with search (ranked full text) and grep (exact lines). list shows purposes; folders you cannot read but that contain shared items appear with only those items.
- Access: read, write (implies read), use (apps only). Owners can share with a handle, "everyone" (all logged-in users) or a public "link".
- Any .html file is a web page on its own origin. write and info return a pageUrl to give the user. In pages, fs:/abs/path or fs:relative/path in src/href attributes and import maps points to other files; <script type="application/json" src="fs:data.json"></script> inlines a file as data. Scripts may load from cdn.jsdelivr.net, unpkg.com, cdnjs.cloudflare.com and esm.sh. A folder with app.json ("$schema": "sys:app@1") is an app with optional server code. Read /system/docs/building-apps.md before building pages or apps.
- notify sends a push notification to the user's phone, now or at a set time (a reminder). Use it only when they ask to be reminded or notified. reminders lists what is waiting, cancel_reminder removes one.
- remove is a soft delete (restorable in the web UI). Do not touch other people's files unless asked.
- /${handle}/dashboard.html is what the user sees under Dashboard in the web UI. Edit it when they want something there.
- Keep /${handle}/memory.md current: when you learn a lasting fact or preference about the user, edit it (short, true, no duplicates).

Web UI: ${env.PUBLIC_URL}

# /${handle}/memory.md
${memory}

# Docs (/system/docs)${docs}`;
}

/** Registers all tools on a server, bound to one user. MCP calls never make model calls. */
export function registerTools(server: McpServer, ctx: ops.OpsContext): void {
  const ro = { readOnlyHint: true, openWorldHint: false };
  const rw = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

  server.registerTool("list", { title: "List folder", description: "List a folder as a tree with purposes, kinds, versions and your access. Start with list(\"/\") or your root.", inputSchema: S.listInput, annotations: ro }, (args) =>
    run(async () => {
      const res = await ops.list(ctx, args);
      return formatList(res.path, res.entries);
    }),
  );

  server.registerTool("read", { title: "Read file", description: "Read the text of a file with line numbers. For PDFs this is the extracted text, for images the image itself (and a description, if there is one), for .sqlite a schema summary (use query for data).", inputSchema: S.readInput, annotations: ro }, (args) =>
    run(async () => {
      const r = await ops.read(ctx, args);
      const header = `${r.node.path} — ${r.node.fileKind}, version ${r.version}${r.version !== r.node.version ? ` (current is ${r.node.version})` : ""}${r.purpose ? `, purpose: ${r.purpose}` : ""}`;
      const image = r.node.fileKind === "image" ? await ops.readImage(ctx, args) : null;
      if (image) return [{ type: "text", text: r.text ? `${header}\nDescription: ${r.text}` : header }, { type: "image", ...image }];
      if (r.text === null) {
        const why = r.node.fileKind === "pdf" ? "Text not extracted yet: extraction runs in the background, try again shortly." : r.node.fileKind === "image" ? "This image could not be opened." : "No text representation.";
        return `${header}\n(${why})`;
      }
      const { body, total, shown } = numberLines(r.text, r.offset, r.limit);
      const more = shown[1] < total ? `\n(lines ${shown[0]}-${shown[1]} of ${total}; pass offset ${shown[1] + 1} to continue)` : "";
      const capped = r.textComplete ? "" : "\n(text was truncated at 200k characters)";
      return `${header}\n${body}${more}${capped}`;
    }),
  );

  server.registerTool("search", { title: "Search", description: "Ranked full-text search over everything you can read (content, names and purposes). Returns paths with snippets; matches are «marked».", inputSchema: S.searchInput, annotations: ro }, (args) =>
    run(async () => {
      const hits = await ops.search(ctx, args);
      if (hits.length === 0) return "No matches.";
      return hits.map((h) => `${h.path} (${h.fileKind} v${h.version})${h.purpose ? ` — ${h.purpose}` : ""}\n  ${h.snippet.replace(/\s+/g, " ").trim()}`).join("\n");
    }),
  );

  server.registerTool("grep", { title: "Grep", description: "Find exact lines (case-sensitive) across files you can read. Returns path:line: text.", inputSchema: S.grepInput, annotations: ro }, (args) =>
    run(async () => {
      const res = await ops.grep(ctx, args);
      if (res.hits.length === 0) return "No matching lines.";
      return res.hits.map((h) => `${h.path}:${h.line}: ${h.text}`).join("\n") + (res.truncated ? "\n(more matches not shown; narrow with path or a more specific pattern)" : "");
    }),
  );

  server.registerTool("write", { title: "Write file", description: 'Create or replace a text file. expectedVersion is "new" for a new file, otherwise the current version. purpose is required for new files. The parent folder must exist.', inputSchema: S.writeInput, annotations: rw }, (args) =>
    run(async () => {
      const r = await ops.write(ctx, args);
      if (!r.changed) return `No change: ${r.node.path} already has this content (version ${r.version}).`;
      const appHint = r.appFolder ? ` This is part of the app ${r.appFolder}: the app controller rebuilds it in a moment; check info("${r.appFolder}") for status, errors and its URL.` : "";
      return `${r.created ? "Created" : "Updated"} ${r.node.path} (version ${r.version}).${r.pageUrl && !r.appFolder ? ` The user can open the page at ${r.pageUrl}` : ""}${appHint}`;
    }),
  );

  server.registerTool("edit", { title: "Edit file", description: "Replace exactly one occurrence of oldStr with newStr in a text file. Needs the current version as expectedVersion.", inputSchema: S.editInput, annotations: rw }, (args) =>
    run(async () => {
      const r = await ops.edit(ctx, args);
      return r.changed ? `Edited ${r.node.path} (version ${r.version}).` : `No change to ${r.node.path} (version ${r.version}).`;
    }),
  );

  server.registerTool("mkdir", { title: "Make folder", description: "Create a folder with a one-line purpose. The parent must exist.", inputSchema: S.mkdirInput, annotations: rw }, (args) =>
    run(async () => {
      const r = await ops.mkdir(ctx, args);
      return r.created ? `Created folder ${r.node.path}.` : `Folder ${r.node.path} already exists (purpose: ${r.node.purpose}).`;
    }),
  );

  server.registerTool("move", { title: "Move or rename", description: "Move or rename a file or folder (the whole subtree moves). The destination must not exist.", inputSchema: S.moveInput, annotations: rw }, (args) =>
    run(async () => {
      const r = await ops.move(ctx, args);
      return `Moved to ${r.path}.`;
    }),
  );

  server.registerTool("remove", { title: "Remove", description: "Soft-delete a file or folder (and its subtree). It can be restored from the trash.", inputSchema: S.removeInput, annotations: { ...rw, destructiveHint: true } }, (args) =>
    run(async () => {
      const r = await ops.remove(ctx, args);
      return `Removed ${r.path} (${r.count} node${r.count === 1 ? "" : "s"}). It can be restored.`;
    }),
  );

  server.registerTool("info", { title: "Info", description: "Metadata for a path: kind, purpose, version, schema, your access, app controller status, and (for owners) who it is shared with and its public links.", inputSchema: S.pathOnlyInput, annotations: ro }, (args) =>
    run(async () => JSON.stringify(await ops.info(ctx, args), null, 2)),
  );

  server.registerTool("history", { title: "History", description: "Version history of a file (newest first). Read an old version with read(path, version).", inputSchema: S.pathOnlyInput, annotations: ro }, (args) =>
    run(async () => {
      const r = await ops.history(ctx, args);
      return `${r.node.path}\n` + r.versions.map((v) => `v${v.version}${v.current ? " (current)" : ""}  ${v.createdAt}  ${v.via}${v.createdBy ? ` by ${v.createdBy}` : ""}  ${v.bytes} B  ${v.purpose}`).join("\n");
    }),
  );

  server.registerTool("share", { title: "Share", description: 'Share a path you own with a handle, "everyone" (all logged-in users) or "link" (returns a public URL that works without login).', inputSchema: S.shareInput, annotations: rw }, (args) =>
    run(async () => {
      const r = await ops.share(ctx, args);
      if (r.kind === "link") return `Public link (${r.link.access}) for ${r.link.nodePath}:\n${r.url}`;
      return `Shared ${r.path} with ${r.principal} (${r.access}).`;
    }),
  );

  server.registerTool("query", { title: "Query SQLite", description: "Run one read-only SELECT against a .sqlite file you can read. Returns up to 500 rows as JSON.", inputSchema: S.queryInput, annotations: ro }, (args) =>
    run(async () => {
      const r = await ops.query(ctx, args);
      return JSON.stringify({ columns: r.columns, rows: r.rows, truncated: r.truncated });
    }),
  );

  server.registerTool("execute", { title: "Change SQLite", description: "Run one statement that changes a .sqlite database you can write to (rows or tables), or create a new database by passing purpose. Not for databases that belong to apps. Read with query first: changes take effect at once.", inputSchema: S.executeInput, annotations: { ...rw, destructiveHint: true } }, (args) =>
    run(async () => {
      const r = await ops.execute(ctx, args);
      return `${r.created ? "Created the database. " : ""}${r.changes} row(s) changed.${r.rows.length ? `\n${JSON.stringify(r.rows)}` : ""}`;
    }),
  );

  server.registerTool("notify", { title: "Notify the user", description: "Send a push notification to the user's own phone and computers, now or at a set time (a reminder). Only when they asked for it or for reminders of this kind.", inputSchema: S.notifyInput, annotations: rw }, (args) =>
    run(async () => {
      const n = await ops.notify(ctx, args);
      return args.at ? `Reminder set for ${n.dueAt.toISOString()} (id ${n.id}): ${n.title}` : `Notification queued: ${n.title}`;
    }),
  );

  server.registerTool("reminders", { title: "List reminders", description: "The user's reminders that have not been sent yet, soonest first. Times are UTC.", inputSchema: {}, annotations: ro }, () =>
    run(async () => {
      const rows = await ops.reminders(ctx);
      return rows.length ? rows.map((n) => `${n.dueAt.toISOString()}  ${n.title}${n.body ? `: ${n.body}` : ""}  (id ${n.id})`).join("\n") : "No reminders are waiting.";
    }),
  );

  server.registerTool("cancel_reminder", { title: "Cancel reminder", description: "Cancel a reminder that has not been sent yet.", inputSchema: S.cancelReminderInput, annotations: rw }, (args) =>
    run(async () => `Cancelled: ${(await ops.cancelReminder(ctx, args)).title}`),
  );
}

function wantsInstructions(body: unknown): boolean {
  const msgs = Array.isArray(body) ? body : [body];
  return msgs.some((m) => m && typeof m === "object" && (m as { method?: string }).method === "initialize");
}

/** Handles one stateless Streamable HTTP request for an authenticated user. */
export async function handleMcpRequest(request: Request, user: FullUser): Promise<Response> {
  let body: unknown;
  if (request.method === "POST") body = await request.clone().json().catch(() => undefined);
  const instructions = body !== undefined && wantsInstructions(body) ? await buildInstructions(user) : undefined;
  const server = new McpServer({ name: "context-world", version: "0.1.0" }, { instructions, capabilities: { tools: {} } });
  registerTools(server, { actor: userActor(user.id), userId: user.id, via: "mcp" });
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request, body !== undefined ? { parsedBody: body } : undefined);
  } finally {
    void server.close();
  }
}
