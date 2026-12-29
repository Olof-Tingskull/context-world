// Input schemas shared by the MCP tools and the REST API.
import { z } from "zod";

const path = z.string().min(1).describe("Absolute tree path, e.g. /yourhandle/notes/todo.md");
const expectedVersion = z
  .union([z.literal("new"), z.number().int().min(1), z.string().regex(/^\d+$/)])
  .describe('"new" when creating a file, otherwise the current version number (from read, list or info). A mismatch returns CONFLICT with the current content.');
const purpose = z.string().max(300).describe("One line saying what this is for.");

export const listInput = {
  path: path.default("/").describe("Folder to list. Default: the root, which shows the user roots you can see."),
  depth: z.number().int().min(1).max(6).default(2).describe("How many levels to show (1-6). Default 2."),
};

export const readInput = {
  path,
  offset: z.number().int().min(1).optional().describe("First line to return (1-based)."),
  limit: z.number().int().min(1).max(5000).optional().describe("Max lines to return. Default 2000."),
  version: z.number().int().min(1).optional().describe("Read an older version (see history)."),
};

export const searchInput = {
  query: z.string().min(1).describe("Words to search for (web-search syntax: quotes for phrases, -word to exclude). Swedish and English stemming; accents ignored."),
  path: z.string().optional().describe("Only search inside this folder."),
  kind: z.enum(["text", "pdf", "image", "sqlite"]).optional().describe("Only this file kind."),
  limit: z.number().int().min(1).max(50).optional().describe("Max results. Default 10."),
};

export const grepInput = {
  pattern: z.string().min(1).describe("Text to find (exact, case-sensitive). With regex: true, a regular expression."),
  path: z.string().optional().describe("Only search inside this folder."),
  regex: z.boolean().optional().describe("Treat pattern as a regular expression."),
  limit: z.number().int().min(1).max(500).optional().describe("Max matching lines. Default 100."),
};

export const writeInput = {
  path,
  content: z.string().describe("The full new content of the text file."),
  expectedVersion,
  purpose: purpose.optional().describe("Required when creating a file: one line saying what it is for. Optional on updates."),
};

export const editInput = {
  path,
  oldStr: z.string().min(1).describe("Exact text to replace. Must occur exactly once."),
  newStr: z.string().describe("Replacement text."),
  expectedVersion,
};

export const mkdirInput = {
  path,
  purpose: purpose.min(1).describe("Required: one line saying what the folder is for."),
};

export const moveInput = {
  from: path.describe("Current path."),
  to: path.describe("New path (rename or move). The destination folder must exist."),
};

export const removeInput = { path };
export const pathOnlyInput = { path };

export const shareInput = {
  path,
  target: z.string().min(1).describe('A user handle (e.g. "anna"), "everyone" (all logged-in users) or "link" (a public URL anyone can open without logging in).'),
  access: z.enum(["read", "use", "write"]).default("read").describe('"read", "write" (includes read) or "use" (for apps: open it and call its functions, but not read its files). Links allow read or use.'),
};

export const queryInput = {
  path: path.describe("A .sqlite file you can read."),
  sql: z.string().min(1).describe("One read-only SELECT statement."),
  params: z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])).optional().describe("Positional parameters for ? placeholders."),
};

export const executeInput = {
  path: path.describe("A .sqlite file you can write to. Created if missing and purpose is given."),
  sql: z.string().min(1).describe("One statement: INSERT, UPDATE, DELETE, CREATE, ALTER or DROP. Add RETURNING to see the changed rows."),
  params: z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])).optional().describe("Positional parameters for ? placeholders. Use them for all values."),
  purpose: purpose.min(1).optional().describe("Only to create the database: one line saying what it is for."),
};

export const notifyInput = {
  title: z.string().trim().min(1).max(100).describe("Short headline, in the user's language."),
  body: z.string().trim().max(500).optional().describe("One or two sentences with what they need to act on it."),
  path: path.optional().describe("File or folder to open when the notification is tapped."),
  at: z.iso.datetime({ offset: true }).optional().describe('When to send it, ISO 8601 with UTC offset, e.g. "2026-03-02T09:00:00+01:00". Leave out to send now.'),
};

export const cancelReminderInput = { id: z.uuid().describe("The reminder's id (from notify or reminders).") };

export const deviceInput = {
  endpoint: z.url().max(2000),
  keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }),
};

export type Shape = Record<string, z.ZodType>;
export const toObject = <S extends Shape>(shape: S) => z.object(shape);
