// Background extraction: text from PDFs (vision for scanned pages), descriptions of images, one-line purposes.
import { aiEnabled, cachedVision, describeImage, transcribePage, writePurpose } from "@cw/ai";
import { internal } from "@cw/fs";
import { enqueue, type Handler, type Job } from "@cw/jobs";
import { getObject, sha256 } from "@cw/storage";
import { pdfPages, renderPdfPage } from "./pdf";

export { uprightImage } from "./image";
export { pdfPages, pdfPagesText, renderPdfPage } from "./pdf";

export const EXTRACT_KINDS = ["extract_pdf", "describe_image", "purpose"] as const;

/** A page that draws an image and has fewer non-space characters than this is treated as scanned and sent to the vision model. */
const SCANNED_PAGE_CHARS = 25;
const MAX_OCR_PAGES = 30;

/** Queues the right jobs for a new file version. */
export async function enqueueForVersion(node: { id: string; fileKind: string | null }, version: number, needsPurpose: boolean): Promise<void> {
  const payload = { nodeId: node.id, version };
  if (node.fileKind === "pdf") await enqueue("extract_pdf", payload, { key: `extract:${node.id}:${version}` });
  else if (node.fileKind === "image") await enqueue("describe_image", payload, { key: `extract:${node.id}:${version}` });
  else if (needsPurpose) await enqueue("purpose", payload, { key: `purpose:${node.id}:${version}` });
}

function payloadOf(job: Job): { nodeId: string; version: number } {
  return { nodeId: String(job.payload.nodeId), version: Number(job.payload.version) };
}

async function load(job: Job) {
  const { nodeId, version } = payloadOf(job);
  const node = await internal.getNodeById(nodeId);
  const row = node ? await internal.getVersionRow(nodeId, version) : undefined;
  return { node, row, nodeId, version };
}

async function afterExtraction(nodeId: string, version: number, purpose: string): Promise<void> {
  if (!purpose) await enqueue("purpose", { nodeId, version }, { key: `purpose:${nodeId}:${version}` });
}

/** The text of a PDF. Scanned pages go to the vision model (up to a limit); without an API key they are counted as skipped. */
export async function pdfText(bytes: Uint8Array, contentHash: string, ref: string): Promise<{ text: string; pages: number; ocrPages: number; skippedOcr: number }> {
  const info = await pdfPages(bytes, SCANNED_PAGE_CHARS);
  const pages = info.map((p) => p.text);
  let ocrPages = 0;
  let skippedOcr = 0;
  for (let i = 0; i < pages.length; i++) {
    if (!info[i]!.hasImage) continue;
    if (!aiEnabled() || ocrPages >= MAX_OCR_PAGES) {
      skippedOcr++;
      continue;
    }
    // Cached by the file's content hash and page number: identical files are never processed twice.
    pages[i] = await cachedVision(`${contentHash}:p${i + 1}`, "ocr_page", async () => transcribePage(await renderPdfPage(bytes, i + 1), ref));
    ocrPages++;
  }
  return { text: pages.map((t, i) => `--- Page ${i + 1} ---\n${t.trim()}`).join("\n\n"), pages: pages.length, ocrPages, skippedOcr };
}

export const extractPdf: Handler = async (job) => {
  const { node, row, nodeId, version } = await load(job);
  if (!node || !row || node.deletedAt) return;
  const { text, pages, ocrPages, skippedOcr } = await pdfText(await getObject(row.originalKey), row.contentHash, node.path);
  await internal.setVersionText(nodeId, version, text, skippedOcr === 0);
  await internal.setMeta(nodeId, "extract", { status: "done", version, pages, ocrPages, skippedOcr, at: new Date().toISOString() });
  await afterExtraction(nodeId, version, row.purpose);
};

export const describeImageJob: Handler = async (job) => {
  const { node, row, nodeId, version } = await load(job);
  if (!node || !row || node.deletedAt) return;
  if (!aiEnabled()) {
    await internal.setMeta(nodeId, "extract", { status: "skipped", version, reason: "OPENAI_API_KEY is not set", at: new Date().toISOString() });
    await afterExtraction(nodeId, version, row.purpose);
    return;
  }
  const description = await cachedVision(row.contentHash, "describe_image", async () =>
    describeImage(await getObject(row.originalKey), node.mimeType ?? "image/png", node.path),
  );
  await internal.setVersionText(nodeId, version, description, true);
  await internal.setMeta(nodeId, "extract", { status: "done", version, at: new Date().toISOString() });
  await afterExtraction(nodeId, version, row.purpose);
};

function fallbackPurpose(name: string, kind: string | null): string {
  const label = kind === "pdf" ? "PDF document" : kind === "image" ? "Image" : "File";
  return `${label} ${name}`;
}

export const purposeJob: Handler = async (job) => {
  const { node, row, nodeId, version } = await load(job);
  if (!node || !row || node.deletedAt || row.purpose) return;
  let purpose = fallbackPurpose(node.name, node.fileKind);
  if (aiEnabled() && (row.text?.trim() || node.fileKind === "text")) {
    const text = row.text ?? "";
    // Cached by content hash too: the same content gets the same purpose without a new call.
    purpose = (await cachedVision(sha256(`purpose:${node.name}:${row.contentHash}`), "purpose", () => writePurpose(node.name, node.path, text, node.path))) || purpose;
  }
  await internal.setPurposeIfEmpty(nodeId, version, purpose);
};

export const extractHandlers: Record<string, Handler> = {
  extract_pdf: extractPdf,
  describe_image: describeImageJob,
  purpose: purposeJob,
};
