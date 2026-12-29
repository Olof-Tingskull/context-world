// Files sent to apps (sys.upload, or POST /__files with a service key). The server stores the original in
// <app>/data/files/ and queues a job; the worker reads it (images and PDFs with a cheap model, following the
// prompt and schema in app.json) and calls the app's handler with the result. App code never calls a model itself.
import { ReadError, readerFor, readStructured } from "@cw/ai";
import { getUserById } from "@cw/auth";
import { pdfText, renderPdfPage, uprightImage } from "@cw/extract";
import { classifyUpload, FsError, internal, isUnder, type NodeRow, putFile, sniffBinary, systemActor, toUtf8, validateName } from "@cw/fs";
import { enqueue, type Handler, type Job } from "@cw/jobs";
import { sha256 } from "@cw/storage";
import { type Caller, callApp } from "./calls";
import { ensureDataFolder, ensureFolder } from "./folders";
import { type AppRecord, findAppById } from "./registry";

export const APP_FILE_JOB = "app_file";
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
/** Handler arguments are limited to 1 MB; leave room for the envelope and JSON escaping. */
const MAX_TEXT_CHARS = 700_000;
const META = "appFile";

export type FileStatus = "queued" | "done" | "error";

interface FileMeta {
  status: FileStatus;
  /** Name the file had when it was sent. */
  name: string;
  userId: string | null;
  keyName: string | null;
  receivedAt: string;
  error?: string;
  result?: unknown;
}

export interface AppFileInfo {
  id: string;
  name: string;
  kind: string | null;
  status: FileStatus;
  error: string | null;
  /** What the handler returned. */
  result: unknown;
  receivedAt: string;
}

export interface ReceivedFile {
  id: string;
  name: string;
  status: FileStatus;
  /** The app already has a file with exactly this content; it was not processed again. */
  duplicate: boolean;
}

function metaOf(node: NodeRow): FileMeta | undefined {
  return (node.meta as { appFile?: FileMeta }).appFile;
}

const EXT = { pdf: "pdf", png: "png", jpeg: "jpg", gif: "gif", webp: "webp" } as const;

/** A valid file name: the last path segment, with an extension that fits the content when it had none. */
function cleanName(raw: string, bytes: Uint8Array): string {
  let name = (raw.split(/[\\/]/).pop() ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!name || name.startsWith(".")) name = `file${name}`;
  if (!/\.[a-z0-9]{1,8}$/i.test(name)) {
    const kind = sniffBinary(bytes);
    name += `.${kind && kind !== "sqlite" ? EXT[kind] : "txt"}`;
  }
  const dot = name.lastIndexOf(".");
  return name.slice(0, dot).slice(0, 80).trim() + name.slice(dot).toLowerCase();
}

/** Stores a file for an app and queues it for reading; `again` re-reads a file the app already has. Permission checks happen before this. */
export async function receiveFile(app: AppRecord, sender: { userId: string | null; keyName: string | null }, rawName: string, input: Uint8Array, again = false): Promise<ReceivedFile> {
  if (app.meta.status !== "live") throw new FsError("INVALID", `The app has an error: ${app.meta.error ?? "not built yet"}`);
  if (!app.meta.files) throw new FsError("UNSUPPORTED", `${app.meta.name} does not take files. Its app.json needs "files": { "handler": "<function>" }.`);
  if (input.length === 0) throw new FsError("INVALID", `${rawName || "The file"} is empty.`);
  if (input.length > MAX_FILE_BYTES) throw new FsError("TOO_LARGE", `${rawName} is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB.`);
  const name = cleanName(rawName, input);
  validateName(name);
  const bytes = sniffBinary(input) ? input : toUtf8(input);
  const kind = classifyUpload(name, bytes);
  const hash = sha256(bytes);
  const dir = `${await ensureDataFolder(app.folder.path, app.meta.name)}/files`;
  await ensureFolder(dir, `Files sent to the app ${app.meta.name}: the originals, as they were received`);

  const same = (await internal.subtreeFiles(dir)).find((f) => f.contentHash === hash);
  const known = same ? await internal.getNodeById(same.id) : undefined;
  const before = known && metaOf(known)?.status;
  if (known && before && before !== "error" && !(again && before === "done")) return { id: known.id, name, status: before, duplicate: true };

  const dot = name.lastIndexOf(".");
  const path = known?.path ?? `${dir}/${name.slice(0, dot)}-${hash.slice(0, 8)}${name.slice(dot)}`;
  const res = await putFile(systemActor, { path, bytes, expectedVersion: "any", via: "app", ...kind, purpose: `Sent to ${app.meta.name} as ${name}` });
  const meta: FileMeta = { status: "queued", name, userId: sender.userId, keyName: sender.keyName, receivedAt: new Date().toISOString() };
  await internal.setMeta(res.node.id, META, meta);
  await enqueue(APP_FILE_JOB, { nodeId: res.node.id, version: res.version }, { key: `${APP_FILE_JOB}:${res.node.id}` });
  return { id: res.node.id, name, status: "queued", duplicate: false };
}

/** Files a viewer may see: the app's owner sees all, others only what they sent themselves. */
function visibleTo(app: AppRecord, userId: string, node: NodeRow): boolean {
  return !!metaOf(node) && (app.folder.ownerId === userId || metaOf(node)!.userId === userId);
}

export async function listFiles(app: AppRecord, userId: string, limit = 50): Promise<AppFileInfo[]> {
  const dir = await internal.getLiveNodeByPath(`${app.folder.path}/data/files`);
  if (!dir) return [];
  return (await internal.childFiles(dir.id, 500))
    .filter((n) => visibleTo(app, userId, n))
    .slice(0, limit)
    .map((n) => {
      const m = metaOf(n)!;
      return { id: n.id, name: m.name, kind: n.fileKind, status: m.status, error: m.error ?? null, result: m.result ?? null, receivedAt: m.receivedAt };
    });
}

/** One received file's node, or null when it is not this app's or the viewer may not see it. */
export async function findFile(app: AppRecord, userId: string, id: string): Promise<NodeRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const node = await internal.getNodeById(id);
  if (!node || node.deletedAt || !isUnder(node.path, `${app.folder.path}/data/files`)) return null;
  return visibleTo(app, userId, node) ? node : null;
}

/** Failures of the runtime, not of the app's code: worth another attempt. */
const TRANSIENT = new Set(["BUSY", "TIMEOUT", "RUNNER_UNAVAILABLE", "RUNNER_ERROR", "HOST_ERROR", "APP_NOT_READY"]);

/** One handler call at a time per app, so handlers can check for duplicates without racing each other. */
const queues = new Map<string, Promise<unknown>>();
async function inTurn<T>(appId: string, work: () => Promise<T>): Promise<T> {
  const run = (queues.get(appId) ?? Promise.resolve()).then(work, work);
  const settled = run.catch(() => {});
  queues.set(appId, settled);
  try {
    return await run;
  } finally {
    if (queues.get(appId) === settled) queues.delete(appId);
  }
}

async function callerOf(meta: FileMeta): Promise<Caller> {
  if (meta.keyName) return { userId: null, handle: null, name: null, service: { name: meta.keyName } };
  const user = meta.userId ? await getUserById(meta.userId) : undefined;
  if (!user?.handle) throw new FsError("NOT_FOUND", "The user who sent this file no longer exists.");
  return { userId: user.id, handle: user.handle, name: user.name };
}

const MAX_SCANNED_PAGES = 5;

/** A scanned PDF has no text to read: its first pages as images. */
async function renderPages(bytes: Uint8Array, pages: number): Promise<{ bytes: Uint8Array; mime: string }[]> {
  const out = [];
  for (let p = 1; p <= Math.min(pages, MAX_SCANNED_PAGES); p++) out.push({ bytes: await renderPdfPage(bytes, p), mime: "image/png" });
  return out;
}

/** Text and (for images and PDFs, when app.json has a schema) structured data of a file. */
async function readContent(app: AppRecord, node: NodeRow, version: number, meta: FileMeta): Promise<{ text: string | null; data: unknown }> {
  const bytes = await internal.readCurrentBytes(node);
  if (node.fileKind === "text") {
    const text = bytes.toString("utf8");
    if (text.length > MAX_TEXT_CHARS) throw new FsError("TOO_LARGE", `The file has more than ${MAX_TEXT_CHARS} characters. Split it into smaller files.`);
    return { text, data: null };
  }
  const { prompt, schema } = app.meta.files!;
  // Only the owner can manage service keys, so what a key sends counts as sent by the owner.
  const reader = readerFor(node.path, meta.keyName !== null || meta.userId === app.folder.ownerId);
  if (!reader && node.fileKind === "image") throw new FsError("UNSUPPORTED", "Images cannot be read: neither OPENAI_API_KEY nor AI_CLAUDE_HANDLE is set on the server for this app.");
  const pdf = node.fileKind === "pdf" ? await pdfText(bytes, sha256(bytes), node.path) : null;
  const text = pdf?.text ?? null;
  if (!schema || !reader) return { text, data: null };
  const scanned = pdf && pdf.skippedOcr > 0;
  const input =
    text !== null && !scanned
      ? { text }
      : { images: pdf ? await renderPages(bytes, pdf.pages) : [await uprightImage(bytes)] };
  const data = await readStructured(input, {
    // The day matters for dates like "yesterday" in a screenshot.
    prompt: `${prompt ?? "Read the document."}\n\nThe file was received on ${meta.receivedAt.slice(0, 10)}.`,
    schema,
    ref: node.path,
    reader,
  });
  // The reading is also the file's text representation, so it can be found with search.
  await internal.setVersionText(node.id, version, text !== null && !scanned ? text : JSON.stringify(data, null, 1));
  return { text, data };
}

export const appFileJob: Handler = async (job: Job) => {
  const node = await internal.getNodeById(String(job.payload.nodeId));
  const meta = node && metaOf(node);
  if (!node || !meta || node.deletedAt) return;
  const finish = (patch: Partial<FileMeta>) => {
    const { error: _error, result: _result, ...rest } = meta;
    return internal.setMeta(node.id, META, { ...rest, ...patch });
  };
  try {
    // <app>/data/files/<file>
    const files = node.parentId ? await internal.getNodeById(node.parentId) : undefined;
    const data = files?.parentId ? await internal.getNodeById(files.parentId) : undefined;
    const app = data?.parentId ? await findAppById(data.parentId) : null;
    if (!app?.meta.files) throw new FsError("NOT_FOUND", "The app that received this file no longer takes files.");
    const content = await readContent(app, node, Number(job.payload.version), meta);
    const args = { id: node.id, name: meta.name, path: node.path, kind: node.fileKind, mime: node.mimeType, receivedAt: meta.receivedAt, ...content };
    const caller = await callerOf(meta);
    const res = await inTurn(app.folder.id, () => callApp(app, caller, app.meta.files!.handler, args));
    if (res.ok) {
      const small = JSON.stringify(res.result ?? null).length <= 20_000;
      return await finish({ status: "done", result: small ? res.result : null });
    }
    if (TRANSIENT.has(res.error.code)) throw new Error(`${res.error.code}: ${res.error.message}`);
    await finish({ status: "error", error: res.error.message });
  } catch (err) {
    if (err instanceof FsError || (err instanceof ReadError && err.final)) return void (await finish({ status: "error", error: err.message }));
    if (job.attempts >= job.maxAttempts) await finish({ status: "error", error: `Could not read the file: ${(err as Error).message}`.slice(0, 500) });
    throw err;
  }
};

export const appHandlers: Record<string, Handler> = { [APP_FILE_JOB]: appFileJob };
