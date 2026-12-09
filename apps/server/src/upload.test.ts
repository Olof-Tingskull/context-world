import { describe, expect, it } from "vitest";
import { classifyUpload } from "./upload";

const enc = (s: string) => new TextEncoder().encode(s);
const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64"));

describe("classifyUpload", () => {
  it("accepts PDFs, images and text by content, not just name", () => {
    expect(classifyUpload("a.pdf", enc("%PDF-1.4\n..."))).toEqual({ fileKind: "pdf", mimeType: "application/pdf" });
    expect(classifyUpload("photo.jpg", PNG)).toEqual({ fileKind: "image", mimeType: "image/png" });
    expect(classifyUpload("notes.md", enc("# Hello\n")).fileKind).toBe("text");
    expect(classifyUpload("data.csv", enc("a,b\n1,2\n")).fileKind).toBe("text");
  });

  it("rejects renamed binaries, office files and sqlite", () => {
    expect(() => classifyUpload("fake.pdf", enc("hello"))).toThrow(/does not look like a PDF/);
    expect(() => classifyUpload("fake.png", enc("hello"))).toThrow(/does not look like/);
    expect(() => classifyUpload("notes.md", PNG)).toThrow(/cannot be uploaded/);
    expect(() => classifyUpload("report.docx", enc("PK\u0003\u0004"))).toThrow(/Office documents/);
    expect(() => classifyUpload("db.sqlite", enc("SQLite format 3\u0000"))).toThrow(/SQLite files/);
  });
});
