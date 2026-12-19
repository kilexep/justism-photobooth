import { Buffer } from 'buffer/';
import { encode } from 'jpeg-js';

// jpeg-js uses Buffer in its CommonJS encoder; the browser worker only needs
// the byte-array implementation from the buffer package.
Object.assign(globalThis, { Buffer });

self.onmessage = (event: MessageEvent<{ pixels: Uint8ClampedArray<ArrayBuffer>; width: number; height: number; quality: number }>) => {
  try {
    const { pixels, width, height, quality } = event.data;
    const result = encode({ data: pixels, width, height }, quality);
    const encoded = Uint8Array.from(result.data).buffer;
    self.postMessage({ encoded }, { transfer: [encoded] });
  } catch {
    self.postMessage({ error: 'JPEG 인코딩을 완료하지 못했습니다.' });
  }
};
