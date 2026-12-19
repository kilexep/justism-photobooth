// Baseline JPEG scans can be joined at MCU-aligned restart intervals. Each
// independently encoded band starts with zero DC predictors, as required after
// a restart marker. This avoids allocating a 114-megapixel canvas or RGBA array.
export const jpegQuality = 93;

type Bytes = Uint8Array<ArrayBuffer>;

function read16(data: Uint8Array, offset: number) {
  return (data[offset] << 8) | data[offset + 1];
}

function write16(data: Bytes, offset: number, value: number) {
  data[offset] = value >> 8;
  data[offset + 1] = value & 255;
}

function sameBytes(first: Uint8Array, second: Uint8Array) {
  return first.length === second.length && first.every((value, index) => value === second[index]);
}

function parseBand(data: Bytes, finalHeight: number) {
  if (data[0] !== 0xff || data[1] !== 0xd8 || read16(data, data.length - 2) !== 0xffd9) {
    throw new Error('Invalid JPEG band');
  }
  let width = 0;
  let height = 0;
  let heightOffset = 0;
  let mcuWidth = 0;
  let mcuHeight = 0;
  let offset = 2;
  while (offset + 4 <= data.length) {
    const marker = read16(data, offset);
    const length = read16(data, offset + 2);
    const end = offset + 2 + length;
    if (data[offset] !== 0xff || length < 2 || end > data.length - 2) {
      throw new Error('Invalid JPEG header');
    }
    if (marker === 0xffc0) {
      heightOffset = offset + 5;
      height = read16(data, heightOffset);
      width = read16(data, offset + 7);
      const components = data[offset + 9];
      if (components !== 3 || length !== 8 + components * 3) throw new Error('Unsupported JPEG color layout');
      for (let i = 0; i < components; i++) {
        const sample = data[offset + 11 + i * 3];
        mcuWidth = Math.max(mcuWidth, (sample >> 4) * 8);
        mcuHeight = Math.max(mcuHeight, (sample & 15) * 8);
      }
    } else if (marker === 0xffdd || marker === 0xffc2) {
      throw new Error('JPEG band must use a single baseline scan without restart markers');
    } else if (marker === 0xffda) {
      if (!width || !height || !mcuWidth || !mcuHeight) throw new Error('Missing baseline JPEG dimensions');
      // The scan must include only entropy bytes and byte-stuffed 0xff values.
      for (let i = end; i < data.length - 2; i++) {
        if (data[i] === 0xff && data[++i] !== 0) throw new Error('Unexpected JPEG marker inside band');
      }
      const header = data.slice(0, end);
      write16(header, heightOffset, finalHeight);
      return { header, scanOffset: offset, scan: data.subarray(end, data.length - 2), width, height, mcuWidth, mcuHeight };
    }
    offset = end;
  }
  throw new Error('Missing JPEG scan');
}

export class JpegBandWriter {
  private header: Bytes | undefined;
  private parts: Bytes[] = [];
  private rows = 0;
  private bands = 0;
  private width: number;
  private height: number;
  private bandHeight: number;

  constructor(width: number, height: number, bandHeight: number) {
    if (width < 1 || height < 1 || width > 65535 || height > 65535 || bandHeight < 1) {
      throw new Error('Invalid JPEG output dimensions');
    }
    this.width = width;
    this.height = height;
    this.bandHeight = bandHeight;
  }

  add(encoded: ArrayBuffer) {
    if (this.rows >= this.height) throw new Error('Too many JPEG bands');
    const band = parseBand(new Uint8Array(encoded), this.height);
    if (band.width !== this.width || band.height !== Math.min(this.bandHeight, this.height - this.rows)) {
      throw new Error('Unexpected JPEG band dimensions');
    }
    const restartInterval = Math.ceil(this.width / band.mcuWidth) * (this.bandHeight / band.mcuHeight);
    if (!Number.isInteger(this.bandHeight / band.mcuHeight) || restartInterval > 65535) {
      throw new Error('JPEG band is not aligned to a restart interval');
    }
    if (!this.header) {
      this.header = band.header;
      const dri = new Uint8Array([0xff, 0xdd, 0, 4, 0, 0]);
      write16(dri, 4, restartInterval);
      this.parts.push(band.header.subarray(0, band.scanOffset), dri, band.header.subarray(band.scanOffset));
    } else {
      if (!sameBytes(this.header, band.header)) throw new Error('JPEG band encoding tables changed');
      this.parts.push(new Uint8Array([0xff, 0xd0 + ((this.bands - 1) % 8)]));
    }
    this.parts.push(band.scan);
    this.rows += band.height;
    this.bands++;
  }

  finish() {
    if (this.rows !== this.height) throw new Error('JPEG output is incomplete');
    this.parts.push(new Uint8Array([0xff, 0xd9]));
    return new Blob(this.parts, { type: 'image/jpeg' });
  }
}
