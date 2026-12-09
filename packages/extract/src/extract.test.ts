import { getDb, jobs } from "@cw/db";
import { internal, mkdir, putFile, readFile, search } from "@cw/fs";
import { claim, complete, countPending, drain, enqueue, fail } from "@cw/jobs";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createUser, resetWorld, type TestUser } from "../../../test/helpers";
import { enqueueForVersion, extractHandlers, pdfPagesText } from "./index";

/** Builds a small valid PDF with one text line per page (Helvetica, correct xref offsets). "[image]" draws only an image. */
export function makePdf(pages: string[]): Uint8Array {
  const objects: string[] = [];
  const pageIds = pages.map((_, i) => 4 + i * 2);
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  pages.forEach((text, i) => {
    const pageId = pageIds[i]!;
    const stream =
      text === "[image]"
        ? "q 200 0 0 200 72 500 cm BI /W 2 /H 2 /CS /G /BPC 8 ID \u0000\u00ff\u00ff\u0000 EI Q"
        : text
          ? `BT /F1 18 Tf 72 720 Td (${text.replace(/[()\\]/g, "\\$&")}) Tj ET`
          : "";
    objects[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageId + 1} 0 R >>`;
    objects[pageId + 1] = `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`;
  });
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = Buffer.byteLength(out, "latin1");
    out += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id++) out += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, "latin1"));
}

// 1x1 transparent PNG.
const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64"));

let anna: TestUser;
beforeAll(async () => {
  await resetWorld();
  anna = await createUser("anna");
  await mkdir(anna.actor, "/anna/docs", "Test documents", { via: "web" });
  await mkdir(anna.actor, "/anna/photos", "Test photos", { via: "web" });
});

describe("job queue", () => {
  it("dedupes pending jobs by key, claims once and retries with backoff", async () => {
    await enqueue("test_kind", { n: 1 }, { key: "k1" });
    await enqueue("test_kind", { n: 2 }, { key: "k1" });
    expect(await countPending("test_kind")).toBe(1);
    const job = await claim(["test_kind"]);
    expect(job?.payload).toEqual({ n: 2 });
    expect(await claim(["test_kind"])).toBeUndefined();
    await fail(job!, new Error("boom"));
    const [row] = await getDb().select().from(jobs).where(eq(jobs.id, job!.id));
    expect(row!.status).toBe("pending");
    expect(row!.runAfter.getTime()).toBeGreaterThan(row!.updatedAt.getTime());
    // Not due yet because of the backoff.
    expect(await claim(["test_kind"])).toBeUndefined();
    await getDb().update(jobs).set({ runAfter: new Date(0) }).where(eq(jobs.id, job!.id));
    const again = await claim(["test_kind"]);
    expect(again?.attempts).toBe(2);
    await complete(again!);
    expect(await countPending("test_kind")).toBe(0);
  });

  it("debounces: a repeated enqueue pushes run_after out", async () => {
    await enqueue("test_debounce", {}, { key: "d1", delayMs: 50 });
    await enqueue("test_debounce", {}, { key: "d1", delayMs: 60_000 });
    expect(await claim(["test_debounce"])).toBeUndefined();
  });
});

describe("extraction", () => {
  it("extracts PDF text per page and writes a fallback purpose without AI", async () => {
    const bytes = makePdf(["Invoice 4711 from Acme Rocket Supplies", "Total due: 1299 SEK"]);
    expect(await pdfPagesText(bytes)).toEqual(["Invoice 4711 from Acme Rocket Supplies", "Total due: 1299 SEK"]);
    const res = await putFile(anna.actor, { path: "/anna/docs/invoice.pdf", bytes, expectedVersion: "any", via: "web", fileKind: "pdf", mimeType: "application/pdf", purpose: "" });
    await enqueueForVersion(res.node, res.version, true);
    await drain(extractHandlers);
    const read = await readFile(anna.actor, "/anna/docs/invoice.pdf");
    expect(read.text).toContain("--- Page 2 ---");
    expect(read.text).toContain("Acme Rocket Supplies");
    expect(read.node.purpose).toBe("PDF document invoice.pdf");
    const node = await internal.getNodeById(res.node.id);
    expect((node!.meta as { extract: { status: string; pages: number } }).extract).toMatchObject({ status: "done", pages: 2, skippedOcr: 0 });
    const hits = await search(anna.actor, "rocket supplies");
    expect(hits.map((h) => h.path)).toContain("/anna/docs/invoice.pdf");
  });

  it("marks scanned pages (image, little text) as not fully extracted when AI is off", async () => {
    const bytes = makePdf(["A page with plenty of real text on it", "[image]", "Short page"]);
    const res = await putFile(anna.actor, { path: "/anna/docs/scan.pdf", bytes, expectedVersion: "any", via: "web", fileKind: "pdf", mimeType: "application/pdf", purpose: "" });
    await enqueueForVersion(res.node, res.version, true);
    await drain(extractHandlers);
    const node = await internal.getNodeById(res.node.id);
    expect((node!.meta as { extract: { skippedOcr: number } }).extract.skippedOcr).toBe(1);
    expect((await readFile(anna.actor, "/anna/docs/scan.pdf")).textComplete).toBe(false);
  });

  it("skips image description without an API key but still sets a purpose", async () => {
    const res = await putFile(anna.actor, { path: "/anna/photos/receipt.png", bytes: PNG, expectedVersion: "any", via: "web", fileKind: "image", mimeType: "image/png", purpose: "" });
    await enqueueForVersion(res.node, res.version, true);
    await drain(extractHandlers);
    const node = await internal.getNodeById(res.node.id);
    expect((node!.meta as { extract: { status: string } }).extract.status).toBe("skipped");
    expect(node!.purpose).toBe("Image receipt.png");
  });

  it("does not overwrite a purpose the user already gave", async () => {
    const res = await putFile(anna.actor, { path: "/anna/docs/kept.pdf", bytes: makePdf(["Some content that is long enough"]), expectedVersion: "any", via: "web", fileKind: "pdf", mimeType: "application/pdf", purpose: "My own words" });
    await enqueueForVersion(res.node, res.version, true);
    await drain(extractHandlers);
    expect((await internal.getNodeById(res.node.id))!.purpose).toBe("My own words");
  });
});
