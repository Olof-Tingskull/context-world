import type { FullUser } from "@cw/auth";
import { classifyUpload, info, list, type ListEntry } from "@cw/fs";
import { Hono } from "hono";
import { beforeAll, describe, expect, it } from "vitest";
import { createUser, resetWorld, type TestUser } from "../../../test/helpers";
import type { Vars } from "./context";
import { errorResponse } from "./http";
import { registerUploadRoutes } from "./upload";

const enc = (s: string) => new TextEncoder().encode(s);
const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64"));

describe("classifyUpload", () => {
  it("accepts PDFs, images and text by content, not just name", () => {
    expect(classifyUpload("a.pdf", enc("%PDF-1.4\n..."))).toEqual({ fileKind: "pdf", mimeType: "application/pdf" });
    expect(classifyUpload("photo.jpg", PNG)).toEqual({ fileKind: "image", mimeType: "image/png" });
    expect(classifyUpload("notes.md", enc("# Hello\n")).fileKind).toBe("text");
    expect(classifyUpload("data.csv", enc("a,b\n1,2\n")).fileKind).toBe("text");
    expect(classifyUpload("main.lua", enc("print(1)\n")).fileKind).toBe("text");
  });

  it("rejects renamed binaries, office files and sqlite", () => {
    expect(() => classifyUpload("fake.pdf", enc("hello"))).toThrow(/does not look like a PDF/);
    expect(() => classifyUpload("fake.png", enc("hello"))).toThrow(/does not look like/);
    expect(() => classifyUpload("notes.md", PNG)).toThrow(/cannot be uploaded/);
    expect(() => classifyUpload("report.docx", enc("PK\u0003\u0004"))).toThrow(/Office documents/);
    expect(() => classifyUpload("db.sqlite", enc("SQLite format 3\u0000"))).toThrow(/SQLite files/);
  });
});

describe("uploading a folder", () => {
  let ann: TestUser;
  const app = new Hono<Vars>();
  beforeAll(async () => {
    await resetWorld();
    ann = await createUser("ann");
    app.use("*", async (c, next) => {
      c.set("user", { id: ann.id, handle: ann.handle } as FullUser);
      await next();
    });
    app.onError((err, c) => errorResponse(c, err));
    registerUploadRoutes(app);
  });

  async function upload(folder: string, files: [string, string | Uint8Array<ArrayBuffer>][], paths = true) {
    const form = new FormData();
    form.set("folder", folder);
    for (const [path, content] of files) {
      form.append("files", new File([content], path.slice(path.lastIndexOf("/") + 1)));
      if (paths) form.append("paths", path);
    }
    const res = await app.request("/fs/upload", { method: "POST", body: form });
    return { status: res.status, body: (await res.json()) as { results: { name: string; path?: string; error?: string }[]; error?: { message: string } } };
  }

  it("keeps its folders", async () => {
    const { status, body } = await upload("/ann", [
      ["trip/plan.md", "# Plan"],
      ["trip/days/one/notes.txt", "Rain"],
      ["trip/days/two.txt", "Sun"],
    ]);
    expect(status).toBe(200);
    expect(body.results.map((r) => r.path)).toEqual(["/ann/trip/plan.md", "/ann/trip/days/one/notes.txt", "/ann/trip/days/two.txt"]);
    const names = (entries: ListEntry[] = []): string[] => entries.flatMap((e) => [e.path, ...names(e.children)]);
    expect(names((await list(ann.actor, "/ann/trip", 4)).entries)).toEqual(["/ann/trip/days", "/ann/trip/days/one", "/ann/trip/days/one/notes.txt", "/ann/trip/days/two.txt", "/ann/trip/plan.md"]);
  });

  it("says which files were refused and takes the rest", async () => {
    const { status, body } = await upload("/ann", [
      ["mixed/a.txt", "ok"],
      ["mixed/b.docx", "PK\u0003\u0004"],
      ["../bob/c.txt", "no"],
    ]);
    expect(status).toBe(200);
    expect(body.results.map((r) => !!r.error)).toEqual([false, true, true]);
    expect((await info(ann.actor, "/ann/mixed/a.txt")).node.version).toBe(1);
  });

  it("judges a file by the name it gets, and makes no folder for a refused one", async () => {
    const form = new FormData();
    form.set("folder", "/ann");
    form.append("files", new File(["hello"], "a.txt"));
    form.append("paths", "fake/a.pdf");
    const res = await app.request("/fs/upload", { method: "POST", body: form });
    expect(res.status).toBe(415);
    await expect(info(ann.actor, "/ann/fake")).rejects.toThrow();
  });

  it("still takes plain files", async () => {
    expect((await upload("/ann", [["plain.txt", "x"]], false)).body.results[0]?.path).toBe("/ann/plain.txt");
  });
});
