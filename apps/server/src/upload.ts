// Uploads: PDFs, images and text files only. Bytes are sniffed so a renamed file cannot pass as another kind.
// A folder is uploaded as its files, each with its path inside the folder (`paths`, one for each of `files`).
import { enqueueForVersion } from "@cw/extract";
import { type Actor, baseName, classifyUpload, FsError, joinPath, mkdir, normalizePath, parentPath, putFile, userActor } from "@cw/fs";
import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { requireUser, type Vars } from "./context";
import { rateLimited } from "./http";

export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

const list = <T>(v: T | T[] | undefined): T[] => (Array.isArray(v) ? v : v === undefined ? [] : [v]);

/** Creates the folders between `base` and `folder` that are missing. `made` remembers those already seen to. */
async function ensureFolders(actor: Actor, base: string, folder: string, made: Set<string>): Promise<void> {
  if (folder.length <= base.length || made.has(folder)) return;
  await ensureFolders(actor, base, parentPath(folder), made);
  await mkdir(actor, folder, "Uploaded from a computer. No purpose written yet.", { via: "web" });
  made.add(folder);
}

export function registerUploadRoutes(api: Hono<Vars>): void {
  api.post("/fs/upload", bodyLimit({ maxSize: MAX_UPLOAD_BYTES * 4, onError: (c) => c.json({ error: { code: "TOO_LARGE", message: "Upload too large." } }, 413) }), async (c) => {
    const user = requireUser(c);
    if (rateLimited(`upload:${user.id}`, 120)) {
      return c.json({ error: { code: "RATE_LIMITED", message: "Too many uploads. Wait a minute." } }, 429);
    }
    const body = await c.req.parseBody({ all: true });
    const folder = normalizePath(String(body.folder ?? ""));
    const files = list(body.files).filter((f): f is File => f instanceof File);
    const paths = list(body.paths).map(String);
    if (files.length === 0) throw new FsError("INVALID", "No files in the upload (field name: files).");
    const actor = userActor(user.id);
    const results: { name: string; path?: string; version?: number; changed?: boolean; error?: string }[] = [];
    if (paths.length && paths.length !== files.length) throw new FsError("INVALID", "Send one path for each file, or none.");
    const made = new Set<string>();
    for (const [i, file] of files.entries()) {
      const name = paths[i] ?? file.name;
      try {
        if (!paths.length && file.name.includes("/")) throw new FsError("INVALID", `Invalid name "${file.name}".`);
        const path = normalizePath(joinPath(folder, name));
        if (file.size > MAX_UPLOAD_BYTES) throw new FsError("TOO_LARGE", `${file.name} is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`);
        const bytes = new Uint8Array(await file.arrayBuffer());
        const kind = classifyUpload(baseName(path), bytes);
        await ensureFolders(actor, folder, parentPath(path), made);
        // An upload to an existing path replaces it with a new version.
        const res = await putFile(actor, { path, bytes, expectedVersion: "any", via: "web", fileKind: kind.fileKind, mimeType: kind.mimeType, purpose: "" });
        if (res.changed) await enqueueForVersion(res.node, res.version, true);
        results.push({ name, path: res.node.path, version: res.version, changed: res.changed });
      } catch (err) {
        if (!(err instanceof FsError)) throw err;
        results.push({ name, error: err.message });
      }
    }
    const failed = results.filter((r) => r.error);
    if (failed.length === results.length) {
      return c.json({ error: { code: "UNSUPPORTED", message: failed.map((f) => f.error).join(" "), details: { results } } }, 415);
    }
    return c.json({ results });
  });
}
