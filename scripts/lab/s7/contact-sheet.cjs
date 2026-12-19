const sharp = require("sharp");
const { access } = require("node:fs/promises");
const { join } = require("node:path");

const results = join(__dirname, "results");
const photos = ["SE-0056", "SE-0057", "IMG-1588", "IMG-1590"];
const columns = [
  ["original", "Recorte"],
  ["gemini-3.1-flash-lite-image", "Flash Lite Image · H"],
  ["gemini-nano-banana-2.1", "Nano Banana 2.1 · H"],
  ["flux-kontext", "FLUX Kontext Q4 · H"],
  ["qwen-edit-2511", "Qwen Edit 2511 Q2 · H"],
];
const width = 320;
const height = 344;
const caption = 27;
const swatch = "#808080";

async function main() {
  const tiles = await Promise.all(photos.flatMap((photo, row) => columns.map(async ([slug, name], col) => {
    const file = join(results, photo + "." + slug + ".webp");
    let thumb;
    try {
      await access(file);
      thumb = await sharp(file).resize(width, height - caption, { fit: "contain", background: swatch })
        .flatten({ background: swatch }).jpeg().toBuffer();
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      thumb = Buffer.from(`<svg width="${width}" height="${height - caption}"><rect width="100%" height="100%" fill="#d9d6ce"/><text x="12" y="32" font-family="Arial" font-size="14">Sin resultado</text></svg>`);
    }
    const label = Buffer.from(`<svg width="${width}" height="${caption}"><rect width="100%" height="100%" fill="#f4f1ea"/><text x="9" y="18" font-size="13" font-family="Arial" fill="#17212d">${photo} · ${name}</text></svg>`);
    return [
      { input: thumb, left: col * width, top: row * height },
      { input: label, left: col * width, top: (row + 1) * height - caption },
    ];
  })));
  await sharp({ create: { width: width * columns.length, height: height * photos.length, channels: 3, background: "#f4f1ea" } })
    .composite(tiles.flat()).jpeg({ quality: 94 }).toFile(join(results, "comparativa.jpg"));
}

void main().catch(error => { console.error(error); process.exitCode = 1; });
