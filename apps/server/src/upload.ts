// Uploads: PDFs, images and text files only. Bytes are sniffed so a renamed file cannot pass as another kind.
import { enqueueForVersion } from "@cw/extract";
import { classifyUpload, FsError, normalizePath, putFile, userActor, validateName } from "@cw/fs";
import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { requireUser, type Vars } from "./context";
import { rateLimited } from "./http";

export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

export function registerUploadRoutes(api: Hono<Vars>): void {
  api.post("/fs/upload", bodyLimit({ maxSize: MAX_UPLOAD_BYTES * 4, onError: (c) => c.json({ error: { code: "TOO_LARGE", message: "Upload too large." } }, 413) }), async (c) => {
    const user = requireUser(c);
    if (rateLimited(`upload:${user.id}`, 120)) {
      return c.json({ error: { code: "RATE_LIMITED", message: "Too many uploads. Wait a minute." } }, 429);
    }
    const body = await c.req.parseBody({ all: true });
    const folder = normalizePath(String(body.folder ?? ""));
    const raw = body.files;
    const files = (Array.isArray(raw) ? raw : raw ? [raw] : []).filter((f): f is File => f instanceof File);
    if (files.length === 0) throw new FsError("INVALID", "No files in the upload (field name: files).");
    const actor = userActor(user.id);
    const results: { name: string; path?: string; version?: number; changed?: boolean; error?: string }[] = [];
    for (const file of files) {
      try {
        validateName(file.name);
        if (file.size > MAX_UPLOAD_BYTES) throw new FsError("TOO_LARGE", `${file.name} is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`);
        const bytes = new Uint8Array(await file.arrayBuffer());
        const kind = classifyUpload(file.name, bytes);
        const path = `${folder === "/" ? "" : folder}/${file.name}`;
        // An upload to an existing path replaces it with a new version.
        const res = await putFile(actor, { path, bytes, expectedVersion: "any", via: "web", fileKind: kind.fileKind, mimeType: kind.mimeType, purpose: "" });
        if (res.changed) await enqueueForVersion(res.node, res.version, true);
        results.push({ name: file.name, path: res.node.path, version: res.version, changed: res.changed });
      } catch (err) {
        if (!(err instanceof FsError)) throw err;
        results.push({ name: file.name, error: err.message });
      }
    }
    const failed = results.filter((r) => r.error);
    if (failed.length === results.length) {
      return c.json({ error: { code: "UNSUPPORTED", message: failed.map((f) => f.error).join(" "), details: { results } } }, 415);
    }
    return c.json({ results });
  });
}
