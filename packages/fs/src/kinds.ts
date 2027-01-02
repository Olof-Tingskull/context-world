import type { FileKind } from "@cw/db";
import { FsError } from "./errors";

const TEXT_MIME: Record<string, string> = {
  md: "text/markdown",
  markdown: "text/markdown",
  txt: "text/plain",
  html: "text/html",
  htm: "text/html",
  css: "text/css",
  js: "text/javascript",
  mjs: "text/javascript",
  cjs: "text/javascript",
  jsx: "text/javascript",
  ts: "text/typescript",
  tsx: "text/typescript",
  json: "application/json",
  jsonc: "application/json",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  yaml: "text/yaml",
  yml: "text/yaml",
  xml: "application/xml",
  svg: "image/svg+xml",
  toml: "text/plain",
  ini: "text/plain",
  sql: "text/plain",
  py: "text/x-python",
  rb: "text/plain",
  go: "text/plain",
  rs: "text/plain",
  java: "text/plain",
  c: "text/plain",
  h: "text/plain",
  cpp: "text/plain",
  sh: "text/plain",
  log: "text/plain",
  glsl: "text/plain",
  lua: "text/plain",
  vtt: "text/vtt",
  srt: "text/plain",
};

const IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

export function extensionOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i + 1).toLowerCase() : "";
}

export interface KindInfo {
  fileKind: FileKind;
  mimeType: string;
}

/** Decides the file kind from the name. Unknown extensions are treated as plain text. */
export function kindFromName(name: string): KindInfo {
  const ext = extensionOf(name);
  if (ext === "pdf") return { fileKind: "pdf", mimeType: "application/pdf" };
  if (IMAGE_MIME[ext]) return { fileKind: "image", mimeType: IMAGE_MIME[ext] };
  if (ext === "sqlite") return { fileKind: "sqlite", mimeType: "application/vnd.sqlite3" };
  return { fileKind: "text", mimeType: TEXT_MIME[ext] ?? "text/plain" };
}

export function isKnownTextExtension(name: string): boolean {
  return extensionOf(name) in TEXT_MIME;
}

/** Sniffs the real type of uploaded bytes so a renamed file cannot pass as another kind. */
export function sniffBinary(bytes: Uint8Array): "pdf" | "png" | "jpeg" | "gif" | "webp" | "sqlite" | null {
  const b = bytes;
  const ascii = (start: number, len: number) => String.fromCharCode(...b.subarray(start, start + len));
  if (b.length >= 5 && ascii(0, 5) === "%PDF-") return "pdf";
  if (b.length >= 8 && b[0] === 0x89 && ascii(1, 3) === "PNG") return "png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  if (b.length >= 6 && (ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a")) return "gif";
  if (b.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") return "webp";
  if (b.length >= 16 && ascii(0, 15) === "SQLite format 3") return "sqlite";
  return null;
}

/** True when the bytes decode as UTF-8 text without NUL bytes. */
export function looksLikeText(bytes: Uint8Array): boolean {
  if (bytes.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/** Max characters of the text representation stored in Postgres. */
export const TEXT_CAP = 200_000;

export function capText(text: string): { text: string; complete: boolean } {
  if (text.length <= TEXT_CAP) return { text, complete: true };
  return { text: text.slice(0, TEXT_CAP), complete: false };
}

const IMAGE_SNIFF: Record<string, string> = { png: "image/png", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };

/** Checks an upload and returns its kind and mime type, or throws an agent/user-readable error. */
export function classifyUpload(name: string, bytes: Uint8Array): { fileKind: "pdf" | "image" | "text"; mimeType: string } {
  const byName = kindFromName(name);
  const sniffed = sniffBinary(bytes);
  if (byName.fileKind === "pdf") {
    if (sniffed !== "pdf") throw new FsError("UNSUPPORTED", `${name} does not look like a PDF.`);
    return { fileKind: "pdf", mimeType: "application/pdf" };
  }
  if (byName.fileKind === "image") {
    if (!sniffed || !IMAGE_SNIFF[sniffed]) throw new FsError("UNSUPPORTED", `${name} does not look like a PNG, JPEG, WebP or GIF image.`);
    return { fileKind: "image", mimeType: IMAGE_SNIFF[sniffed]! };
  }
  if (byName.fileKind === "sqlite") throw new FsError("UNSUPPORTED", "SQLite files are created and changed by apps, not uploaded.");
  if (isKnownTextExtension(name) && !sniffed && looksLikeText(bytes)) return { fileKind: "text", mimeType: byName.mimeType };
  throw new FsError(
    "UNSUPPORTED",
    `${name} cannot be uploaded. Only PDFs, images (png, jpg, webp, gif) and text files (md, txt, csv, json, html, code…) are accepted. Office documents are not supported yet.`,
  );
}

/** Text files from banks and Windows programs are often Windows-1252 or UTF-16. Returns the same text as UTF-8 (unchanged if it already is). */
export function toUtf8(bytes: Uint8Array): Uint8Array {
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) {
    return new TextEncoder().encode(new TextDecoder(bytes[0] === 0xff ? "utf-16le" : "utf-16be").decode(bytes));
  }
  if (bytes.includes(0) || looksLikeText(bytes)) return bytes;
  return new TextEncoder().encode(new TextDecoder("windows-1252").decode(bytes));
}
