import { MAX_PHOTO_BYTES, PREVIEW_HEIGHT, PREVIEW_WIDTH } from '../supabase/functions/_shared/protocol';
import { drawMirroredCover, loadImage, type FrameAssets } from './frames';
import { JpegBandWriter, jpegQuality } from './jpeg-strips';

export type Composite = { photo: Blob; preview: Blob };

function checkAbort(signal: AbortSignal) {
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
}

function canvasJpeg(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((blob) => {
    if (blob) resolve(blob);
    else reject(new Error('미리보기 사진을 생성하지 못했습니다.'));
  }, 'image/jpeg', 0.91));
}

async function decodeTile(blob: Blob, signal: AbortSignal) {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob);
      return { image: bitmap, release: () => bitmap.close() };
    } catch { checkAbort(signal); }
  }
  const url = URL.createObjectURL(blob);
  try {
    const image = await loadImage(url, signal);
    return { image, release: () => { image.src = ''; URL.revokeObjectURL(url); } };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

function encodeBand(worker: Worker, pixels: Uint8ClampedArray<ArrayBuffer>, width: number, height: number, quality: number, signal: AbortSignal) {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    checkAbort(signal);
    const clean = () => {
      worker.removeEventListener('message', message);
      worker.removeEventListener('error', failure);
      worker.removeEventListener('messageerror', failure);
      signal.removeEventListener('abort', abort);
    };
    const failure = () => { clean(); reject(new Error('고해상도 이미지 인코딩에 실패했습니다.')); };
    const abort = () => { clean(); reject(new DOMException('Aborted', 'AbortError')); };
    const message = (event: MessageEvent<{ encoded?: ArrayBuffer; error?: string }>) => {
      clean();
      if (event.data.encoded) resolve(event.data.encoded);
      else reject(new Error(event.data.error ?? '고해상도 이미지 인코딩에 실패했습니다.'));
    };
    worker.addEventListener('message', message);
    worker.addEventListener('error', failure);
    worker.addEventListener('messageerror', failure);
    signal.addEventListener('abort', abort, { once: true });
    worker.postMessage({ pixels, width, height, quality }, [pixels.buffer]);
  });
}

async function encodeNativePhoto(
  assets: FrameAssets, shots: HTMLCanvasElement[], worker: Worker, tileCanvas: HTMLCanvasElement,
  quality: number, signal: AbortSignal, progress: (value: number) => void,
) {
  const { frame, pack } = assets;
  const writer = new JpegBandWriter(frame.width, frame.height, frame.bands[0].height);
  let bytes = 0;
  for (const [index, band] of frame.bands.entries()) {
    checkAbort(signal);
    const pixels = new Uint8ClampedArray(frame.width * band.height * 4);
    for (const tile of band.tiles) {
      checkAbort(signal);
      if (tileCanvas.width !== tile.width) tileCanvas.width = tile.width;
      if (tileCanvas.height !== band.height) tileCanvas.height = band.height;
      const context = tileCanvas.getContext('2d', { alpha: false, willReadFrequently: true });
      if (!context) throw new Error('이미지 합성 공간을 만들지 못했습니다.');
      context.fillStyle = '#000';
      context.fillRect(0, 0, tile.width, band.height);
      context.save();
      context.translate(-tile.x, -band.y);
      for (const [shotIndex, slot] of frame.slots.entries()) {
        if (slot.y >= band.y + band.height || slot.y + slot.height <= band.y) continue;
        const shot = shots[shotIndex];
        drawMirroredCover(context, shot, shot.width, shot.height, slot);
      }
      context.restore();

      // Composite the lossless artwork over the camera pixels exactly once.
      const decoded = await decodeTile(pack.slice(tile.offset, tile.offset + tile.length, 'image/webp'), signal);
      try {
        checkAbort(signal);
        context.drawImage(decoded.image, 0, 0);
      } finally { decoded.release(); }
      const rgba = context.getImageData(0, 0, tile.width, band.height).data;
      for (let row = 0; row < band.height; row++) {
        const start = row * tile.width * 4;
        pixels.set(rgba.subarray(start, start + tile.width * 4), (row * frame.width + tile.x) * 4);
      }
    }
    const encoded = await encodeBand(worker, pixels, frame.width, band.height, quality, signal);
    bytes += encoded.byteLength;
    if (bytes > MAX_PHOTO_BYTES) return null;
    writer.add(encoded);
    progress((index + 1) / frame.bands.length);
  }
  checkAbort(signal);
  return writer.finish();
}

export async function composePhoto(assets: FrameAssets, shots: HTMLCanvasElement[], signal: AbortSignal, progress: (value: number) => void): Promise<Composite> {
  const { frame, preview } = assets;
  if (shots.length !== 4 || shots.some((shot) => !shot.width || !shot.height)) throw new Error('네 컷이 모두 필요합니다.');
  checkAbort(signal);
  const worker = new Worker(new URL('./jpeg.worker.ts', import.meta.url), { type: 'module' });
  const tileCanvas = document.createElement('canvas');
  const thumbnail = document.createElement('canvas');
  try {
    // Highly detailed or noisy inputs can exceed the Storage upload limit.
    // Keep the native dimensions and retry with a smaller JPEG when necessary.
    let photo: Blob | null = null;
    for (const quality of [jpegQuality, 85, 76, 65, 55]) {
      progress(0);
      photo = await encodeNativePhoto(assets, shots, worker, tileCanvas, quality, signal, progress);
      if (photo && photo.size <= MAX_PHOTO_BYTES) break;
    }
    if (!photo || photo.size > MAX_PHOTO_BYTES) throw new Error('사진 용량을 저장 가능한 크기로 줄이지 못했습니다.');

    // A lightweight composite for browsing on phones, using the same crops.
    thumbnail.width = PREVIEW_WIDTH;
    thumbnail.height = PREVIEW_HEIGHT;
    const context = thumbnail.getContext('2d', { alpha: false });
    if (!context) throw new Error('미리보기를 만들지 못했습니다.');
    const scale = PREVIEW_WIDTH / frame.width;
    frame.slots.forEach((slot, index) => {
      const shot = shots[index];
      drawMirroredCover(context, shot, shot.width, shot.height, {
        x: slot.x * scale, y: slot.y * scale, width: slot.width * scale, height: slot.height * scale,
      });
    });
    context.drawImage(preview, 0, 0, PREVIEW_WIDTH, PREVIEW_HEIGHT);
    return { photo, preview: await canvasJpeg(thumbnail) };
  } finally {
    worker.terminate();
    tileCanvas.width = 0; tileCanvas.height = 0;
    thumbnail.width = 0; thumbnail.height = 0;
  }
}
