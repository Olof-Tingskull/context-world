import { FsError } from "./errors";

const MAX_NAME = 200;
const MAX_DEPTH = 32;

/** Validates one path segment (a file or folder name). */
export function validateName(name: string): void {
  if (!name || name === "." || name === "..") throw new FsError("INVALID", `Invalid name "${name}". Names cannot be empty, "." or "..".`);
  if (name.length > MAX_NAME) throw new FsError("INVALID", `Name is too long (${name.length} > ${MAX_NAME} characters).`);
  if (/[\u0000-\u001f\u007f\\]/.test(name)) throw new FsError("INVALID", `Name "${name}" contains control characters or a backslash.`);
  if (name !== name.trim()) throw new FsError("INVALID", `Name "${name}" starts or ends with whitespace.`);
}

/**
 * Normalizes a tree path: NFC, absolute, no empty segments, no trailing slash.
 * Accepts an optional "fs:" prefix. "." and ".." are rejected rather than resolved.
 */
export function normalizePath(input: string): string {
  if (typeof input !== "string") throw new FsError("INVALID", "Path must be a string.");
  let p = input.normalize("NFC").trim();
  if (p.startsWith("fs:")) p = p.slice(3);
  if (!p.startsWith("/")) throw new FsError("INVALID", `Path must be absolute and start with "/", got "${input}". Example: /yourhandle/notes/todo.md`);
  const segments = p.split("/").filter((s) => s.length > 0);
  if (segments.length > MAX_DEPTH) throw new FsError("INVALID", `Path is too deep (max ${MAX_DEPTH} levels).`);
  for (const s of segments) {
    if (s === "." || s === "..") throw new FsError("INVALID", `Path "${input}" contains "${s}". Use absolute paths without "." or "..".`);
    validateName(s);
  }
  return "/" + segments.join("/");
}

export function segmentsOf(path: string): string[] {
  return path.split("/").filter(Boolean);
}

export function parentPath(path: string): string {
  const segs = segmentsOf(path);
  if (segs.length <= 1) return "/";
  return "/" + segs.slice(0, -1).join("/");
}

export function baseName(path: string): string {
  const segs = segmentsOf(path);
  return segs[segs.length - 1] ?? "";
}

export function joinPath(dir: string, name: string): string {
  return dir === "/" ? `/${name}` : `${dir}/${name}`;
}

export function depthOf(path: string): number {
  return segmentsOf(path).length;
}

/** The handle that owns the top-level root of a path, e.g. /olof/a/b -> "olof". */
export function rootHandleOf(path: string): string | undefined {
  return segmentsOf(path)[0];
}

/** Case-insensitive: true when path equals ancestor or lies inside it. */
export function isUnder(path: string, ancestor: string): boolean {
  if (ancestor === "/") return true;
  const p = path.toLowerCase();
  const a = ancestor.toLowerCase();
  return p === a || p.startsWith(a + "/");
}

/** All ancestor paths including the path itself, outermost first. "/a/b" -> ["/a", "/a/b"]. */
export function ancestorPaths(path: string): string[] {
  const segs = segmentsOf(path);
  const out: string[] = [];
  for (let i = 1; i <= segs.length; i++) out.push("/" + segs.slice(0, i).join("/"));
  return out;
}

/** Escapes a value for use inside a SQL LIKE pattern (escape char is backslash). */
export function likeEscape(value: string): string {
  return value.replace(/[\\%_]/g, (m) => "\\" + m);
}

/** Resolves a reference relative to a folder. Absolute refs are normalized as-is. */
export function resolveRelative(baseDir: string, ref: string): string {
  if (ref.startsWith("/")) return normalizePath(ref);
  const out = segmentsOf(baseDir);
  for (const seg of ref.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (out.length === 0) throw new FsError("INVALID", `Reference "${ref}" goes above the root.`);
      out.pop();
    } else out.push(seg);
  }
  return normalizePath("/" + out.join("/"));
}
