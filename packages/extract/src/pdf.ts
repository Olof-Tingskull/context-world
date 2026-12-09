import { createCanvas } from "@napi-rs/canvas";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";

type TextItem = { str?: string; hasEOL?: boolean };

async function open(bytes: Uint8Array) {
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), useSystemFonts: true, disableFontFace: true, verbosity: 0 });
  const doc = await task.promise;
  return { doc, destroy: () => task.destroy() };
}

const IMAGE_OPS = new Set([pdfjs.OPS.paintImageXObject, pdfjs.OPS.paintInlineImageXObject, pdfjs.OPS.paintImageMaskXObject, pdfjs.OPS.paintImageXObjectRepeat]);

/** Text of every page (empty string for pages without a text layer). */
export async function pdfPagesText(bytes: Uint8Array): Promise<string[]> {
  return (await pdfPages(bytes, 0)).map((p) => p.text);
}

/** Text of every page, plus whether pages with less than `checkImagesBelow` characters draw an image (likely scanned). */
export async function pdfPages(bytes: Uint8Array, checkImagesBelow: number): Promise<{ text: string; hasImage: boolean }[]> {
  const { doc, destroy } = await open(bytes);
  try {
    const out: { text: string; hasImage: boolean }[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      let text = "";
      for (const item of content.items as TextItem[]) {
        if (typeof item.str !== "string") continue;
        text += item.str + (item.hasEOL ? "\n" : " ");
      }
      const clean = text.replace(/[ \t]+\n/g, "\n").replace(/ {2,}/g, " ").trim();
      let hasImage = false;
      if (clean.replace(/\s/g, "").length < checkImagesBelow) {
        const ops = await page.getOperatorList();
        hasImage = ops.fnArray.some((fn) => IMAGE_OPS.has(fn));
      }
      out.push({ text: clean, hasImage });
      page.cleanup();
    }
    return out;
  } finally {
    await destroy();
  }
}

/** Renders one page (1-based) to PNG for the vision model. */
export async function renderPdfPage(bytes: Uint8Array, pageNumber: number, scale = 2): Promise<Uint8Array> {
  const { doc, destroy } = await open(bytes);
  try {
    const page = await doc.getPage(pageNumber);
    const viewport = page.getViewport({ scale });
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    // biome-ignore lint: @napi-rs/canvas implements the 2D context pdf.js needs
    await page.render({ canvasContext: ctx as any, canvas: canvas as any, viewport }).promise;
    return canvas.toBuffer("image/png");
  } finally {
    await destroy();
  }
}
