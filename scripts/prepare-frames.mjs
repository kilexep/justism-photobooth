import { createHash } from 'node:crypto';
import { mkdir, open, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const designs = [
  { id: 'standard', title: 'Justism Standard', source: 'Justism_standard.png' },
  { id: 'startup', title: 'Startup Edition', source: 'Justism_startup_edition.png' },
];
const outputDir = new URL('../public/frames/', import.meta.url);
const bandHeight = 512; // An exact multiple of the JPEG MCU height.
const maxTileWidth = 3096;

function measureSlots(alpha, width, height) {
  const slots = [];
  let active = null;
  for (let y = 0; y < height; y++) {
    let left = width;
    let right = -1;
    for (let x = 0; x < width; x++) {
      if (alpha[y * width + x] < 128) {
        left = Math.min(left, x);
        right = x;
      }
    }
    if (right < left) {
      if (active) slots.push(active);
      active = null;
      continue;
    }
    if (!active) active = { x: left, y, width: right - left + 1, height: 1 };
    const edge = Math.max(active.x + active.width, right + 1);
    active.x = Math.min(active.x, left);
    active.width = edge - active.x;
    active.height = y - active.y + 1;
  }
  if (active) slots.push(active);
  if (slots.length !== 4) throw new Error(`Expected four slots, found ${slots.length}`);
  return slots;
}

function verifyBoundaries(alpha, width, height, slots) {
  // The final assets have no semitransparent pixels outside the measured slots.
  // Reject changed artwork rather than placing cameras under unexpected areas.
  for (let y = 0; y < height; y++) {
    const slot = slots.find((rect) => y >= rect.y && y < rect.y + rect.height);
    for (let x = 0; x < width; x++) {
      if (alpha[y * width + x] === 255) continue;
      if (!slot || x < slot.x || x >= slot.x + slot.width) {
        throw new Error(`Alpha outside a measured slot at ${x},${y}`);
      }
    }
  }
}

await mkdir(outputDir, { recursive: true });
const manifest = [];
for (const design of designs) {
  const source = new URL(`../frame/${design.source}`, import.meta.url);
  const original = await readFile(source);
  const metadata = await sharp(original).metadata();
  const { width, height } = metadata;
  if (!metadata.hasAlpha || width !== 6192 || height !== 18456) {
    throw new Error(`Inspect the new artwork before preparing ${design.source}`);
  }

  const alpha = await sharp(original).extractChannel('alpha').raw().toBuffer();
  const slots = measureSlots(alpha, width, height);
  verifyBoundaries(alpha, width, height, slots);

  const preview = `${design.id}.webp`;
  const pack = `${design.id}.bin`;
  const previewWidth = width / 6;
  const previewHeight = height / 6;
  await sharp(original)
    .resize(previewWidth, previewHeight)
    .webp({ lossless: true, effort: 4 })
    .toFile(fileURLToPath(new URL(preview, outputDir)));

  const rgba = await sharp(original).ensureAlpha().raw().toBuffer();
  let offset = 0;
  const bands = [];
  const packed = await open(new URL(pack, outputDir), 'w');
  try {
    for (let y = 0; y < height; y += bandHeight) {
      const rows = Math.min(bandHeight, height - y);
      const tiles = [];
      for (let x = 0; x < width; x += maxTileWidth) {
        const columns = Math.min(maxTileWidth, width - x);
        const pixels = Buffer.allocUnsafe(columns * rows * 4);
        for (let row = 0; row < rows; row++) {
          const start = ((y + row) * width + x) * 4;
          rgba.copy(pixels, row * columns * 4, start, start + columns * 4);
        }
        const image = await sharp(pixels, {
          raw: { width: columns, height: rows, channels: 4 },
        }).webp({ lossless: true, effort: 4 }).toBuffer();
        await packed.writeFile(image);
        tiles.push({ x, width: columns, offset, length: image.length });
        offset += image.length;
      }
      bands.push({ y, height: rows, tiles });
    }
  } finally {
    await packed.close();
  }

  manifest.push({
    ...design, width, height, slots, preview, previewWidth, previewHeight,
    pack, packBytes: offset, bands,
    sourceSha256: createHash('sha256').update(original).digest('hex'),
  });
  console.log(`${design.source} ${width}x${height}, ${bands.length} bands, ${(offset / 1e6).toFixed(1)} MB`);
}
await writeFile(new URL('../src/frame-manifest.json', import.meta.url), `${JSON.stringify(manifest, null, 2)}\n`);
