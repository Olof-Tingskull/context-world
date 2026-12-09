// Text formatting of operation results for MCP clients (agents read these).
import type { ListEntry } from "@cw/fs";
import { FsError } from "@cw/fs";

function size(bytes?: number): string {
  if (bytes === undefined) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function entryLine(e: ListEntry): string {
  const parts: string[] = [];
  if (e.kind === "folder") parts.push(`${e.name}/`);
  else parts.push(`${e.name}  (${e.fileKind} v${e.version}${e.bytes !== undefined ? `, ${size(e.bytes)}` : ""})`);
  if (e.purpose) parts.push(`— ${e.purpose}`);
  const flags: string[] = [];
  if (e.access === "none") flags.push("no access: only shared items inside are shown");
  else if (e.access !== "owner") flags.push(e.access);
  if (e.locked) flags.push("locked");
  if (e.app) flags.push(`app: ${String(e.app.status ?? "?")}${e.app.url ? ` ${String(e.app.url)}` : ""}${e.app.error ? ` error: ${String(e.app.error).slice(0, 200)}` : ""}`);
  if (flags.length) parts.push(`[${flags.join("; ")}]`);
  return parts.join(" ");
}

export function formatList(path: string, entries: ListEntry[]): string {
  const lines: string[] = [];
  const walk = (list: ListEntry[], indent: string) => {
    for (const e of list) {
      lines.push(indent + entryLine(e));
      if (e.children?.length) walk(e.children, indent + "  ");
    }
  };
  walk(entries, "");
  if (lines.length === 0) return `${path} is empty (or nothing in it is visible to you).`;
  return `${path}\n${lines.join("\n")}`;
}

export function numberLines(text: string, offset = 1, limit = 2000): { body: string; total: number; shown: [number, number] } {
  const lines = text.split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  const start = Math.max(1, offset);
  const end = Math.min(lines.length, start + limit - 1);
  const width = String(end).length;
  const body = lines
    .slice(start - 1, end)
    .map((l, i) => `${String(start + i).padStart(width, " ")}\t${l}`)
    .join("\n");
  return { body, total: lines.length, shown: [start, end] };
}

export function formatError(err: unknown): string {
  if (err instanceof FsError) {
    let out = `Error ${err.code}: ${err.message}`;
    const current = err.details?.currentContent;
    if (typeof current === "string") {
      out += `\n\nCurrent content (version ${String(err.details?.currentVersion)}):\n${current}`;
    }
    return out;
  }
  console.error("[mcp] unexpected error", err);
  return `Error INTERNAL: ${(err as Error)?.message ?? String(err)}`;
}
