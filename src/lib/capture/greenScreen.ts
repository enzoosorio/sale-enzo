import sharp from "sharp";

/** Remove green spill and soften the matte edge, keeping the source RGB otherwise. */
export async function greenScreen(jpeg: Buffer): Promise<ArrayBuffer> {
  const { data, info } = await sharp(jpeg).toColourspace("srgb").ensureAlpha().raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  const background = new Uint8Array(width * height);
  const queue = new Int32Array(background.length);
  let cursor = 0;
  let tail = 0;

  const excess = (pixel: number) => {
    const offset = pixel * 4;
    return data[offset + 1] - Math.max(data[offset], data[offset + 2]);
  };
  const add = (pixel: number) => {
    if (background[pixel] || excess(pixel) < 15) return;
    background[pixel] = 1;
    queue[tail++] = pixel;
  };

  for (let x = 0; x < width; x++) {
    add(x);
    add((height - 1) * width + x);
  }
  for (let y = 0; y < height; y++) {
    add(y * width);
    add(y * width + width - 1);
  }

  // Only key green connected to the frame. Interior green logos stay opaque.
  while (cursor < tail) {
    const pixel = queue[cursor++];
    const green = excess(pixel);
    const offset = pixel * 4;
    data[offset + 3] = Math.round(255 * Math.max(0, (48 - green) / 33));
    if (data[offset + 3] > 0) data[offset + 1] -= green;
    if (pixel % width > 0) add(pixel - 1);
    if (pixel % width < width - 1) add(pixel + 1);
    if (pixel >= width) add(pixel - width);
    if (pixel + width < background.length) add(pixel + width);
  }
  const png = await sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();
  return new Uint8Array(png).buffer;
}
