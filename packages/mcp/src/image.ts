// Images as agents see them: the picture itself, made no larger than a model looks at.
import { createCanvas, loadImage } from "@napi-rs/canvas";

const MAX_EDGE = 1568;
/** An image this small goes as it is. */
const MAX_BYTES = 1_000_000;

/** Null when it cannot be shown. */
export async function imageForModel(bytes: Buffer, mimeType: string): Promise<{ data: string; mimeType: string } | null> {
  try {
    const image = await loadImage(bytes);
    const edge = Math.max(image.width, image.height);
    if (!edge) return null;
    if (edge <= MAX_EDGE && bytes.length <= MAX_BYTES) return { data: bytes.toString("base64"), mimeType };
    const k = Math.min(1, MAX_EDGE / edge);
    const [w, h] = [Math.max(1, Math.round(image.width * k)), Math.max(1, Math.round(image.height * k))];
    const canvas = createCanvas(w, h);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, 0, 0, w, h);
    return { data: canvas.toBuffer("image/jpeg", 90).toString("base64"), mimeType: "image/jpeg" };
  } catch {
    return null;
  }
}
