import manifest from './frame-manifest.json';
import type { FrameId } from '../supabase/functions/_shared/protocol';
import { siteUrl } from './routes';

export type Rect = { x: number; y: number; width: number; height: number };
export type Frame = (typeof manifest)[number] & { id: FrameId };
export type FrameAssets = { frame: Frame; preview: HTMLImageElement; pack: Blob };

export const frames = manifest as Frame[];
export const assetUrl = (name: string) => siteUrl(`frames/${name}`);

export function loadImage(url: string, signal: AbortSignal): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new DOMException('Aborted', 'AbortError')); return; }
    const image = new Image();
    const clean = () => {
      image.onload = null;
      image.onerror = null;
      signal.removeEventListener('abort', abort);
    };
    const abort = () => { clean(); image.src = ''; reject(new DOMException('Aborted', 'AbortError')); };
    image.onload = () => { clean(); resolve(image); };
    image.onerror = () => { clean(); reject(new Error('프레임 이미지를 불러오지 못했습니다.')); };
    signal.addEventListener('abort', abort, { once: true });
    image.src = url;
  });
}

export async function loadFrameAssets(frame: Frame, signal: AbortSignal): Promise<FrameAssets> {
  const [preview, response] = await Promise.all([
    loadImage(assetUrl(frame.preview), signal),
    fetch(assetUrl(frame.pack), { signal }),
  ]);
  if (!response.ok) throw new Error('고해상도 프레임을 불러오지 못했습니다.');
  const pack = await response.blob();
  if (pack.size !== frame.packBytes || preview.naturalWidth !== frame.previewWidth || preview.naturalHeight !== frame.previewHeight) {
    throw new Error('프레임 파일을 확인한 뒤 다시 시도해 주세요.');
  }
  return { frame, preview, pack };
}

export function coverCrop(sourceWidth: number, sourceHeight: number, ratio: number): Rect {
  const width = Math.min(sourceWidth, sourceHeight * ratio);
  const height = Math.min(sourceHeight, sourceWidth / ratio);
  return { x: (sourceWidth - width) / 2, y: (sourceHeight - height) / 2, width, height };
}

// Only the camera image is mirrored. Frame artwork is always drawn in its
// original orientation, both in the viewfinder and at native resolution.
export function drawMirroredCover(
  context: CanvasRenderingContext2D, source: CanvasImageSource, sourceWidth: number, sourceHeight: number,
  dest: Rect, ratio = dest.width / dest.height,
) {
  const crop = coverCrop(sourceWidth, sourceHeight, ratio);
  context.save();
  context.translate(dest.x + dest.width, dest.y);
  context.scale(-1, 1);
  context.drawImage(source, crop.x, crop.y, crop.width, crop.height, 0, 0, dest.width, dest.height);
  context.restore();
}

export function drawCameraPreview(
  context: CanvasRenderingContext2D, ratio: number,
  source?: HTMLVideoElement | HTMLCanvasElement,
) {
  const { width, height } = context.canvas;
  context.fillStyle = '#41413d';
  context.fillRect(0, 0, width, height);
  if (source) {
    const sw = source instanceof HTMLVideoElement ? source.videoWidth : source.width;
    const sh = source instanceof HTMLVideoElement ? source.videoHeight : source.height;
    if (sw && sh) drawMirroredCover(context, source, sw, sh, { x: 0, y: 0, width, height }, ratio);
  }
}

export function drawSlot(
  context: CanvasRenderingContext2D, assets: FrameAssets, index: number,
  source?: HTMLVideoElement | HTMLCanvasElement,
) {
  const { frame, preview } = assets;
  const slot = frame.slots[index];
  const { width, height } = context.canvas;
  drawCameraPreview(context, slot.width / slot.height, source);
  const scale = frame.previewWidth / frame.width;
  context.drawImage(preview, slot.x * scale, slot.y * scale, slot.width * scale, slot.height * scale, 0, 0, width, height);
}

export function captureFrame(source: HTMLVideoElement | HTMLCanvasElement): HTMLCanvasElement {
  const video = source instanceof HTMLVideoElement;
  const width = video ? source.videoWidth : source.width;
  const height = video ? source.videoHeight : source.height;
  if (!width || !height || (video && source.readyState < HTMLMediaElement.HAVE_CURRENT_DATA)) {
    throw new Error('카메라 영상이 준비되지 않았습니다.');
  }
  // Keep only the camera's pixels in memory, bounded to practical iPad usage.
  const scale = Math.min(1, 2560 / width, 1920 / height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error('카메라 사진을 캡처하지 못했습니다.');
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export function releaseShots(shots: HTMLCanvasElement[]) {
  for (const shot of shots) { shot.width = 0; shot.height = 0; }
  shots.length = 0;
}
