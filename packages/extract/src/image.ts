// Photos for a vision model: turned upright, straightened and not larger than useful.
import { createCanvas, loadImage, type SKRSContext2D } from "@napi-rs/canvas";

/** Claude looks at images up to this long; more only makes the request bigger. */
const MAX_EDGE = 2576;
/** Text rows are found in a copy this large. */
const PROBE_EDGE = 1000;
const MAX_TILT = 12;

/**
 * How many degrees the text rows lean (positive: down to the right). Along the true angle, dark pixels pile up in rows with
 * empty gaps between; the angle with the sharpest rows wins. 0 when nothing stands out.
 */
export function textTilt(gray: Uint8Array, width: number, height: number): number {
  // Darker than the surroundings: works in shadow, and leaves out plain dark areas such as the table.
  const sums = new Float64Array((width + 1) * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      row += gray[y * width + x]!;
      sums[(y + 1) * (width + 1) + x + 1] = sums[y * (width + 1) + x + 1]! + row;
    }
  }
  const r = 10;
  const xs: number[] = [];
  const ys: number[] = [];
  for (let y = r; y < height - r; y++) {
    for (let x = r; x < width - r; x++) {
      const at = (yy: number, xx: number) => sums[yy * (width + 1) + xx]!;
      const mean = (at(y + r + 1, x + r + 1) - at(y - r, x + r + 1) - at(y + r + 1, x - r) + at(y - r, x - r)) / (2 * r + 1) ** 2;
      if (gray[y * width + x]! < mean * 0.8) {
        xs.push(x);
        ys.push(y);
      }
    }
  }
  if (xs.length < 500) return 0;
  const rows = new Float64Array(width + 2 * height);
  const score = (degrees: number) => {
    const t = Math.tan((degrees * Math.PI) / 180);
    rows.fill(0);
    for (let i = 0; i < xs.length; i++) rows[Math.round(ys[i]! - xs[i]! * t) + width]! += 1;
    let s = 0;
    for (let i = 1; i < rows.length; i++) s += (rows[i]! - rows[i - 1]!) ** 2;
    return s;
  };
  let best = 0;
  let top = score(0);
  const straight = top;
  for (let step = 1; step >= 0.1; step /= 5) {
    const around = best;
    const reach = step === 1 ? MAX_TILT : step * 5;
    for (let d = around - reach; d <= around + reach; d += step) {
      const s = score(d);
      if (s > top) [top, best] = [s, d];
    }
  }
  return top > straight * 1.1 ? best : 0;
}

function draw(width: number, height: number, paint: (ctx: SKRSContext2D) => void) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.imageSmoothingQuality = "high";
  paint(ctx);
  return { canvas, ctx };
}

/**
 * Phone photos carry their rotation as metadata, which models never see (decoding applies it), and receipts are rarely
 * photographed straight: with leaning rows a model puts prices on the wrong item.
 */
export async function uprightImage(bytes: Uint8Array): Promise<{ bytes: Uint8Array; mime: string }> {
  const image = await loadImage(Buffer.from(bytes));
  const size = (edge: number) => {
    const k = Math.min(1, edge / Math.max(image.width, image.height));
    return [Math.max(1, Math.round(image.width * k)), Math.max(1, Math.round(image.height * k))] as const;
  };
  const [pw, ph] = size(PROBE_EDGE);
  const rgba = draw(pw, ph, (c) => c.drawImage(image, 0, 0, pw, ph)).ctx.getImageData(0, 0, pw, ph).data;
  const gray = new Uint8Array(pw * ph);
  for (let i = 0; i < gray.length; i++) gray[i] = 0.3 * rgba[i * 4]! + 0.59 * rgba[i * 4 + 1]! + 0.11 * rgba[i * 4 + 2]!;
  const tilt = (-textTilt(gray, pw, ph) * Math.PI) / 180;

  const [w, h] = size(MAX_EDGE);
  const [cos, sin] = [Math.abs(Math.cos(tilt)), Math.abs(Math.sin(tilt))];
  const { canvas } = draw(Math.round(w * cos + h * sin), Math.round(w * sin + h * cos), (c) => {
    c.translate((w * cos + h * sin) / 2, (w * sin + h * cos) / 2);
    c.rotate(tilt);
    c.drawImage(image, -w / 2, -h / 2, w, h);
  });
  return { bytes: canvas.toBuffer("image/jpeg", 92), mime: "image/jpeg" };
}
