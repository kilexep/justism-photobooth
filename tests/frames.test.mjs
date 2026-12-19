import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { encode } from 'jpeg-js';
import { JpegBandWriter, jpegQuality } from '../src/jpeg-strips.ts';

const frames = JSON.parse(await readFile(new URL('../src/frame-manifest.json', import.meta.url)));
const slots = [1023, 5280, 9537, 13794].map((y) => ({ x: 495, y, width: 5199, height: 4185 }));

for (const frame of frames) {
  test(`${frame.title}: native dimensions, lossless tiles and slot bounds`, async () => {
    assert.equal(frame.width, 6192);
    assert.equal(frame.height, 18456);
    assert.deepEqual(frame.slots, slots);
    const pack = await readFile(new URL(`../public/frames/${frame.pack}`, import.meta.url));
    assert.equal(pack.length, frame.packBytes);
    const preview = await sharp(fileURLToPath(new URL(`../public/frames/${frame.preview}`, import.meta.url))).metadata();
    assert.equal(preview.width, frame.previewWidth);
    assert.equal(preview.height, frame.previewHeight);
    assert.equal(preview.hasAlpha, true);

    const source = new URL(`../frame/${frame.source}`, import.meta.url);
    const sourceExists = await stat(source).then(() => true, () => false);
    let original;
    if (sourceExists) {
      const bytes = await readFile(source);
      assert.equal(createHash('sha256').update(bytes).digest('hex'), frame.sourceSha256);
      original = await sharp(bytes).ensureAlpha().raw().toBuffer();
    }

    const measured = slots.map(() => ({ x: frame.width, y: frame.height, right: 0, bottom: 0 }));
    let expectedY = 0;
    let expectedOffset = 0;
    let alphaMismatch = 0;
    let visibleColorMismatch = 0;
    let outside = 0;
    for (const band of frame.bands) {
      assert.equal(band.y, expectedY);
      expectedY += band.height;
      let expectedX = 0;
      for (const tile of band.tiles) {
        assert.equal(tile.x, expectedX);
        assert.equal(tile.offset, expectedOffset);
        expectedX += tile.width;
        expectedOffset += tile.length;
        const { data, info } = await sharp(pack.subarray(tile.offset, tile.offset + tile.length)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        assert.equal(info.width, tile.width);
        assert.equal(info.height, band.height);
        for (let row = 0; row < band.height; row++) {
          const y = band.y + row;
          const index = slots.findIndex((slot) => y >= slot.y && y < slot.y + slot.height);
          for (let col = 0; col < tile.width; col++) {
            const x = tile.x + col;
            const offset = (row * tile.width + col) * 4;
            const alpha = data[offset + 3];
            if (original) {
              const base = (y * frame.width + x) * 4;
              if (alpha !== original[base + 3]) alphaMismatch++;
              // Fully transparent RGB values do not contribute to composition.
              if (alpha && (data[offset] !== original[base] || data[offset + 1] !== original[base + 1] || data[offset + 2] !== original[base + 2])) visibleColorMismatch++;
            }
            if (alpha !== 255 && (index < 0 || x < slots[index].x || x >= slots[index].x + slots[index].width)) outside++;
            if (alpha < 128 && index >= 0) {
              const bounds = measured[index];
              bounds.x = Math.min(bounds.x, x); bounds.y = Math.min(bounds.y, y);
              bounds.right = Math.max(bounds.right, x + 1); bounds.bottom = Math.max(bounds.bottom, y + 1);
            }
          }
        }
      }
      assert.equal(expectedX, frame.width);
    }
    assert.equal(expectedY, frame.height);
    assert.equal(expectedOffset, pack.length);
    assert.equal(alphaMismatch, 0);
    assert.equal(visibleColorMismatch, 0);
    assert.equal(outside, 0);
    assert.deepEqual(measured.map(({ x, y, right, bottom }) => ({ x, y, width: right - x, height: bottom - y })), slots);
  });
}

test('JPEG restart intervals preserve image dimensions and scan pixels', async () => {
  const width = 6192;
  const bandHeight = 512;
  const height = 1152;
  const writer = new JpegBandWriter(width, height, bandHeight);
  const colors = [[0, 0, 0], [34, 206, 50], [30, 40, 210]];
  for (const [index, color] of colors.entries()) {
    const rows = Math.min(bandHeight, height - index * bandHeight);
    const pixels = new Uint8ClampedArray(width * rows * 4);
    for (let i = 0; i < pixels.length; i += 4) {
      pixels[i] = color[0]; pixels[i + 1] = color[1]; pixels[i + 2] = color[2]; pixels[i + 3] = 255;
    }
    const encoded = encode({ width, height: rows, data: pixels }, jpegQuality);
    // This all-black 6192x512 band ends on a byte boundary. The pinned encoder
    // must not append an unnecessary stuffed 0xff before a restart marker.
    if (index === 0) assert.notEqual(Buffer.from(encoded.data).subarray(-4, -2).toString('hex'), 'ff00');
    writer.add(Uint8Array.from(encoded.data).buffer);
  }
  const photo = Buffer.from(await writer.finish().arrayBuffer());
  const { data, info } = await sharp(photo).raw().toBuffer({ resolveWithObject: true });
  assert.equal(info.width, width); assert.equal(info.height, height);
  for (const y of [0, 511, 512, 1023, 1024, height - 1]) {
    const actual = data.subarray((y * width + 3000) * 3, (y * width + 3000) * 3 + 3);
    const expected = colors[Math.floor(y / bandHeight)];
    assert.ok(actual.every((channel, index) => Math.abs(channel - expected[index]) <= 3));
  }
});
