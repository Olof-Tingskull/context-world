import { type Canvas, createCanvas, loadImage } from "@napi-rs/canvas";
import { expect, it } from "vitest";
import { textTilt, uprightImage } from "./image";

/** A receipt-like page: rows of short dark bars on paper, on a dark table, leaning `degrees`. */
function receipt(degrees: number) {
  const canvas = createCanvas(700, 900);
  const c = canvas.getContext("2d");
  c.fillStyle = "#554433";
  c.fillRect(0, 0, 700, 900);
  c.translate(350, 450);
  c.rotate((degrees * Math.PI) / 180);
  c.fillStyle = "#dddddd";
  c.fillRect(-230, -380, 460, 760);
  c.fillStyle = "#222222";
  for (let y = -340; y < 340; y += 18) for (const x of [-200, -170, -140, -100, 130, 160]) c.fillRect(x, y, 22, 7);
  return canvas;
}

function tiltOf(canvas: Canvas): number {
  const { width, height } = canvas;
  const { data } = canvas.getContext("2d").getImageData(0, 0, width, height);
  return textTilt(Uint8Array.from({ length: width * height }, (_, i) => data[i * 4]!), width, height);
}

it("finds how much the rows lean, and leaves straight and empty pictures alone", () => {
  for (const d of [-8, -2.5, 4, 10]) expect(Math.abs(tiltOf(receipt(d)) - d)).toBeLessThan(0.3);
  expect(Math.abs(tiltOf(receipt(0)))).toBeLessThan(0.3);
  expect(tiltOf(createCanvas(300, 300))).toBe(0);
});

it("straightens a photo and keeps it within the size models look at", async () => {
  const out = await uprightImage(receipt(6).toBuffer("image/png"));
  const image = await loadImage(Buffer.from(out.bytes));
  const canvas = createCanvas(image.width, image.height);
  canvas.getContext("2d").drawImage(image, 0, 0);
  expect(out.mime).toBe("image/jpeg");
  expect(Math.abs(tiltOf(canvas))).toBeLessThan(0.3);
  const big = await loadImage(Buffer.from((await uprightImage(createCanvas(5000, 2500).toBuffer("image/png"))).bytes));
  expect([big.width, big.height]).toEqual([2576, 1288]);
});
