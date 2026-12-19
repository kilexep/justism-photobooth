import {
  identityMessage, isFrameId, isUuid, MAX_IDENTITY_BYTES, MAX_PHOTO_BYTES, MAX_PREVIEW_BYTES,
  normalizeIdentity, photoFilename, PHOTO_HEIGHT, PHOTO_WIDTH, PREVIEW_HEIGHT, PREVIEW_WIDTH,
  SIGNED_URL_SECONDS,
} from './protocol.ts';
import type { FoundPhoto, FrameId, SavedPhoto } from './protocol.ts';

type State = 'pending' | 'ready' | 'deleting';
export type PhotoRecord = SavedPhoto & { objectKey: string; previewKey: string; state: State };
export type Reservation = { requestId: string; ownerId: string; fingerprint: string; frame: FrameId; expiresAt: string };
export interface PhotoStore {
  reserve(reservation: Reservation): Promise<PhotoRecord | null>;
  put(key: string, file: Blob): Promise<void>;
  commit(requestId: string, fingerprint: string, lookupKey: string): Promise<PhotoRecord | null>;
  lookup(lookupKey: string): Promise<PhotoRecord[]>;
  get(id: string): Promise<PhotoRecord | null>;
  read(key: string): Promise<Blob | ReadableStream<Uint8Array> | null>;
  consumeLookup(clientKey: string): Promise<boolean>;
  cleanup(): Promise<number>;
}

export type HandlerOptions = {
  store: PhotoStore;
  secret: string;
  expiresAt: string;
  publicBase: string;
  allowedOrigin?: string;
  cleanupSecret: string;
  authenticate: (token: string) => Promise<string | null>;
  clientAddress: (request: Request) => string;
  now?: () => number;
  demo?: boolean;
};

const encoder = new TextEncoder();
const noCache = {
  'Cache-Control': 'private, no-store, max-age=0',
  Pragma: 'no-cache',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};
const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), (value) => value.toString(16).padStart(2, '0')).join('');

class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

async function digest(file: Blob) {
  return hex(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()));
}

async function readBody(request: Request, limit: number) {
  const length = Number(request.headers.get('content-length') ?? 0);
  if (length > limit) throw new HttpError(413, 'too_large');
  if (!request.body) throw new HttpError(400, 'bad_input');
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) {
        await reader.cancel();
        throw new HttpError(413, 'too_large');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

async function readIdentity(request: Request) {
  try {
    return normalizeIdentity(JSON.parse(new TextDecoder().decode(await readBody(request, MAX_IDENTITY_BYTES + 512))));
  } catch (error) {
    if (error instanceof HttpError && error.status === 413) throw error;
    return null;
  }
}

// Inspect the JPEG frame header without decoding the large photo on the server.
async function validateJpeg(value: FormDataEntryValue | null, width: number, height: number, maxBytes: number) {
  if (!(value instanceof Blob) || value.type !== 'image/jpeg' || value.size < 4 || value.size > maxBytes) {
    throw new HttpError(400, 'bad_image');
  }
  const head = new Uint8Array(await value.slice(0, 65536).arrayBuffer());
  const end = new Uint8Array(await value.slice(-2).arrayBuffer());
  if (head[0] !== 255 || head[1] !== 216 || end[0] !== 255 || end[1] !== 217) throw new HttpError(400, 'bad_image');
  let offset = 2;
  while (offset + 9 < head.length && head[offset] === 255) {
    const marker = head[offset + 1];
    const length = (head[offset + 2] << 8) | head[offset + 3];
    if (marker === 192 || marker === 194) {
      const actualHeight = (head[offset + 5] << 8) | head[offset + 6];
      const actualWidth = (head[offset + 7] << 8) | head[offset + 8];
      if (actualWidth === width && actualHeight === height) return value;
      break;
    }
    if (length < 2 || marker === 218) break;
    offset += 2 + length;
  }
  throw new HttpError(400, 'bad_image');
}

function publicPhoto(photo: PhotoRecord): SavedPhoto {
  const { id, frame, createdAt, expiresAt } = photo;
  return { id, frame, createdAt, expiresAt };
}

export function createHandler(options: HandlerOptions) {
  const { store, secret, expiresAt, allowedOrigin } = options;
  const now = options.now ?? Date.now;
  const expiry = Date.parse(expiresAt);
  if (!Number.isFinite(expiry) || !/(?:Z|[+-]\d{2}:\d{2})$/.test(expiresAt) || secret.length < 32 || options.cleanupSecret.length < 32) {
    throw new Error('Invalid Justism server configuration');
  }
  const key = crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
  const sign = async (message: string) => hex(await crypto.subtle.sign('HMAC', await key, encoder.encode(message)));
  const verify = async (message: string, signature: string) => {
    if (!/^[0-9a-f]{64}$/.test(signature)) return false;
    const bytes = Uint8Array.from(signature.match(/../g)!, (pair) => Number.parseInt(pair, 16));
    return crypto.subtle.verify('HMAC', await key, bytes, encoder.encode(message));
  };
  const lookupKey = (identity: NonNullable<ReturnType<typeof normalizeIdentity>>) => sign(`lookup/v1:${identityMessage(identity)}`);

  function respond(data: unknown, status = 200, origin?: string | null) {
    const headers = cors(origin);
    headers.set('Content-Type', 'application/json; charset=utf-8');
    return new Response(JSON.stringify(data), { status, headers });
  }

  function cors(origin?: string | null) {
    const headers = new Headers(noCache);
    if (allowedOrigin && origin === allowedOrigin) headers.set('Access-Control-Allow-Origin', allowedOrigin);
    headers.set('Vary', 'Origin');
    headers.set('Access-Control-Allow-Headers', 'authorization, apikey, content-type, x-client-info');
    headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    return headers;
  }

  async function owner(request: Request) {
    const token = request.headers.get('authorization')?.match(/^Bearer (.+)$/i)?.[1];
    if (!token) throw new HttpError(401, 'unauthorized');
    const id = await options.authenticate(token);
    if (!id) throw new HttpError(401, 'unauthorized');
    return id;
  }

  async function save(request: Request) {
    const ownerId = await owner(request);
    if (now() >= expiry) throw new HttpError(410, 'expired');
    const contentType = request.headers.get('content-type') ?? '';
    if (!contentType.startsWith('multipart/form-data;')) throw new HttpError(400, 'bad_input');

    let form: FormData;
    try {
      const bytes = await readBody(request, MAX_PHOTO_BYTES + MAX_PREVIEW_BYTES + 32768);
      form = await new Response(bytes, { headers: { 'Content-Type': contentType } }).formData();
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(400, 'bad_input');
    }
    const expectedFields = ['studentId', 'name', 'requestId', 'frame', 'photo', 'preview'];
    if (Array.from(form.keys()).length !== expectedFields.length || expectedFields.some((field) => form.getAll(field).length !== 1)) {
      throw new HttpError(400, 'bad_input');
    }
    const identity = normalizeIdentity({ studentId: form.get('studentId'), name: form.get('name') });
    const requestId = form.get('requestId');
    const frame = form.get('frame');
    if (!identity || !isUuid(requestId) || !isFrameId(frame)) throw new HttpError(400, 'bad_input');
    const photo = await validateJpeg(form.get('photo'), PHOTO_WIDTH, PHOTO_HEIGHT, MAX_PHOTO_BYTES);
    const preview = await validateJpeg(form.get('preview'), PREVIEW_WIDTH, PREVIEW_HEIGHT, MAX_PREVIEW_BYTES);
    const hashedIdentity = await lookupKey(identity);
    const fingerprint = await sign(`save/v1:${JSON.stringify([frame, hashedIdentity, await digest(photo), await digest(preview)])}`);
    const reservation = await store.reserve({ requestId, ownerId, fingerprint, frame, expiresAt });
    if (!reservation) throw new HttpError(409, 'conflict');
    if (reservation.state === 'ready') return publicPhoto(reservation);

    // Concurrent retries have the same fingerprint and immutable bytes. They
    // can safely write the same private paths. Pending records are cleaned by
    // the scheduled job after a grace period longer than a function invocation.
    await store.put(reservation.objectKey, photo);
    await store.put(reservation.previewKey, preview);
    const committed = await store.commit(requestId, fingerprint, hashedIdentity);
    if (!committed) throw new HttpError(409, 'conflict');
    return publicPhoto(committed);
  }

  async function signedUrl(id: string, kind: 'photo' | 'preview', validUntil: number) {
    const signature = await sign(`file/v1:${id}:${kind}:${validUntil}`);
    return `${options.publicBase}/file/${id}/${kind}?expires=${validUntil}&signature=${signature}`;
  }

  async function lookup(request: Request): Promise<FoundPhoto[]> {
    const clientKey = await sign(`rate/v1:${options.clientAddress(request)}`);
    if (!await store.consumeLookup(clientKey)) throw new HttpError(429, 'rate_limited');
    const identity = await readIdentity(request);
    if (!identity || now() >= expiry) return [];
    const matches = await store.lookup(await lookupKey(identity));
    const valid: FoundPhoto[] = [];
    for (const photo of matches) {
      const until = Math.floor(Math.min(now() + SIGNED_URL_SECONDS * 1000, Date.parse(photo.expiresAt), expiry) / 1000);
      if (photo.state !== 'ready' || until * 1000 <= now()) continue;
      valid.push({
        ...publicPhoto(photo),
        previewUrl: await signedUrl(photo.id, 'preview', until),
        downloadUrl: await signedUrl(photo.id, 'photo', until),
        urlExpiresAt: new Date(until * 1000).toISOString(),
      });
    }
    return valid;
  }

  async function file(url: URL, id: string, kind: string, origin: string | null) {
    const validUntil = Number(url.searchParams.get('expires'));
    const signature = url.searchParams.get('signature') ?? '';
    if (!isUuid(id) || (kind !== 'photo' && kind !== 'preview') || !Number.isSafeInteger(validUntil) ||
        validUntil * 1000 <= now() || now() >= expiry ||
        !await verify(`file/v1:${id}:${kind}:${validUntil}`, signature)) {
      throw new HttpError(404, 'not_found');
    }
    const record = await store.get(id);
    if (!record || record.state !== 'ready' || Date.parse(record.expiresAt) <= now()) throw new HttpError(404, 'not_found');
    const body = await store.read(kind === 'photo' ? record.objectKey : record.previewKey);
    if (!body) throw new HttpError(404, 'not_found');
    const headers = cors(origin);
    headers.set('Content-Type', 'image/jpeg');
    headers.set('Content-Disposition', kind === 'photo' ? `attachment; filename="${photoFilename(id)}"` : 'inline');
    return new Response(body, { headers });
  }

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const origin = request.headers.get('origin');
    const path = url.pathname.split('/').filter(Boolean);
    const action = path.at(-1);
    try {
      if (allowedOrigin && origin && origin !== allowedOrigin) throw new HttpError(403, 'forbidden');
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(origin) });
      if (request.method === 'GET' && action === 'status') return respond({ expiresAt, demo: options.demo ?? false }, 200, origin);
      if (request.method === 'GET' && path.at(-3) === 'file') return await file(url, path.at(-2)!, action!, origin);
      if (request.method === 'POST' && action === 'operator') {
        await owner(request);
        return respond({ authorized: true }, 200, origin);
      }
      if (request.method === 'POST' && action === 'save') return respond(await save(request), 200, origin);
      if (request.method === 'POST' && action === 'lookup') return respond({ photos: await lookup(request) }, 200, origin);
      if (request.method === 'POST' && action === 'cleanup') {
        const provided = request.headers.get('x-justism-cleanup') ?? '';
        const allowed = provided && await verify(`cleanup/v1:${provided}`, await sign(`cleanup/v1:${options.cleanupSecret}`));
        if (!allowed) throw new HttpError(401, 'unauthorized');
        return respond({ deleted: await store.cleanup() }, 200, origin);
      }
      throw new HttpError(404, 'not_found');
    } catch (error) {
      if (error instanceof HttpError) return respond({ error: error.code }, error.status, origin);
      // Avoid logging request bodies, identity values, signed URLs, and SDK errors.
      return respond({ error: 'unavailable' }, 503, origin);
    }
  };
}
