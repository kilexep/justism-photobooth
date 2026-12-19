import {
  isFrameId, isUuid, MAX_IDENTITY_BYTES, MAX_PHOTO_BYTES, MAX_PREVIEW_BYTES,
  normalizeIdentity, photoFilename, PHOTO_HEIGHT, PHOTO_WIDTH, PREVIEW_HEIGHT, PREVIEW_WIDTH,
  SIGNED_URL_SECONDS,
} from './protocol.ts';
import type { AdminCounts, AdminCursor, AdminGallery, AdminPhoto, AdminSession, FoundPhoto, FrameId, SavedPhoto } from './protocol.ts';

type State = 'pending' | 'ready' | 'deleting';
export type PhotoRecord = SavedPhoto & { objectKey: string; previewKey: string; state: State };
export type Reservation = { requestId: string; fingerprint: string; frame: FrameId; studentLookupKey: string; studentIdCiphertext: string; expiresAt: string };
export type AdminPhotoRecord = PhotoRecord & { requestId: string; studentIdCiphertext: string | null };
export type AdminQuery = { frame: FrameId | null; before: AdminCursor | null; limit: number };
export interface PhotoStore {
  reserve(reservation: Reservation): Promise<PhotoRecord | null>;
  put(key: string, file: Blob): Promise<void>;
  commit(requestId: string, fingerprint: string): Promise<PhotoRecord | null>;
  lookup(lookupKey: string): Promise<PhotoRecord[]>;
  get(id: string): Promise<PhotoRecord | null>;
  read(key: string): Promise<Blob | ReadableStream<Uint8Array> | null>;
  consumeUpload(clientKey: string): Promise<boolean>;
  consumeLookup(clientKey: string): Promise<boolean>;
  consumeAdminLogin(clientKey: string): Promise<boolean>;
  openAdminSession(clientKey: string, tokenKey: string, expiresAt: string): Promise<void>;
  adminSessionExpiry(tokenKey: string): Promise<string | null>;
  revokeAdminSession(tokenKey: string): Promise<void>;
  adminPhotos(query: AdminQuery): Promise<{ photos: AdminPhotoRecord[]; counts: AdminCounts }>;
  cleanup(): Promise<number>;
}

export type HandlerOptions = {
  store: PhotoStore;
  secret: string;
  expiresAt: string;
  publicBase: string;
  allowedOrigin?: string;
  cleanupSecret: string;
  adminPasswordHash?: string;
  clientAddress: (request: Request) => string;
  now?: () => number;
  demo?: boolean;
};

const encoder = new TextEncoder();
const ADMIN_SESSION_SECONDS = 1800;
const ADMIN_PAGE_SIZE = 24;
const noCache = {
  'Cache-Control': 'private, no-store, max-age=0',
  Pragma: 'no-cache',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};
const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), (value) => value.toString(16).padStart(2, '0')).join('');
const unhex = (value: string) => Uint8Array.from(value.match(/../g)!, (pair) => Number.parseInt(pair, 16));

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
    return crypto.subtle.verify('HMAC', await key, unhex(signature), encoder.encode(message));
  };
  const lookupKey = (identity: NonNullable<ReturnType<typeof normalizeIdentity>>) => sign(`lookup/student-id/v1:${identity.studentId}`);
  const rateKey = (request: Request) => sign(`rate/v1:${options.clientAddress(request)}`);
  const adminTokenKey = (token: string) => sign(`admin/session/v1:${token}`);
  // Derive a separate encryption key from the server's stable lookup secret.
  // Random IVs and request-bound authenticated data protect stored IDs.
  const studentCipherKey = crypto.subtle.importKey('raw', encoder.encode(secret), 'HKDF', false, ['deriveKey'])
    .then((material) => crypto.subtle.deriveKey({
      name: 'HKDF', hash: 'SHA-256', salt: encoder.encode('Justism student ID v1'),
      info: encoder.encode('AES-GCM student ID encryption'),
    }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']));

  async function encryptStudentId(studentId: string, requestId: string) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encrypted = await crypto.subtle.encrypt({
      name: 'AES-GCM', iv, additionalData: encoder.encode(requestId.toLowerCase()),
    }, await studentCipherKey, encoder.encode(studentId));
    return `${hex(iv.buffer)}.${hex(encrypted)}`;
  }

  async function decryptStudentId(photo: AdminPhotoRecord) {
    if (!photo.studentIdCiphertext || photo.studentIdCiphertext.length % 2 !== 1 ||
        !/^[0-9a-f]{24}\.[0-9a-f]{34,8224}$/.test(photo.studentIdCiphertext)) return null;
    const [iv, encrypted] = photo.studentIdCiphertext.split('.');
    try {
      const plain = await crypto.subtle.decrypt({
        name: 'AES-GCM', iv: unhex(iv), additionalData: encoder.encode(photo.requestId.toLowerCase()),
      }, await studentCipherKey, unhex(encrypted));
      return normalizeIdentity({ studentId: new TextDecoder().decode(plain) })?.studentId ?? null;
    } catch { return null; }
  }

  function respond(data: unknown, status = 200, origin?: string | null) {
    const headers = cors(origin);
    headers.set('Content-Type', 'application/json; charset=utf-8');
    return new Response(JSON.stringify(data), { status, headers });
  }

  function cors(origin?: string | null) {
    const headers = new Headers(noCache);
    if (allowedOrigin && origin === allowedOrigin) headers.set('Access-Control-Allow-Origin', allowedOrigin);
    headers.set('Vary', 'Origin');
    headers.set('Access-Control-Allow-Headers', 'authorization, apikey, content-type, x-client-info, x-justism-admin');
    headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    return headers;
  }

  async function save(request: Request) {
    if (now() >= expiry) throw new HttpError(410, 'expired');
    const contentType = request.headers.get('content-type') ?? '';
    if (!contentType.startsWith('multipart/form-data;')) throw new HttpError(400, 'bad_input');
    if (!await store.consumeUpload(await rateKey(request))) throw new HttpError(429, 'rate_limited');

    let form: FormData;
    try {
      const bytes = await readBody(request, MAX_PHOTO_BYTES + MAX_PREVIEW_BYTES + 32768);
      form = await new Response(bytes, { headers: { 'Content-Type': contentType } }).formData();
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(400, 'bad_input');
    }
    const expectedFields = ['studentId', 'requestId', 'frame', 'photo', 'preview'];
    if (Array.from(form.keys()).length !== expectedFields.length || expectedFields.some((field) => form.getAll(field).length !== 1)) {
      throw new HttpError(400, 'bad_input');
    }
    const identity = normalizeIdentity({ studentId: form.get('studentId') });
    const requestId = form.get('requestId');
    const frame = form.get('frame');
    if (!identity || !isUuid(requestId) || !isFrameId(frame)) throw new HttpError(400, 'bad_input');
    const photo = await validateJpeg(form.get('photo'), PHOTO_WIDTH, PHOTO_HEIGHT, MAX_PHOTO_BYTES);
    const preview = await validateJpeg(form.get('preview'), PREVIEW_WIDTH, PREVIEW_HEIGHT, MAX_PREVIEW_BYTES);
    const hashedIdentity = await lookupKey(identity);
    const fingerprint = await sign(`save/v2:${JSON.stringify([frame, hashedIdentity, await digest(photo), await digest(preview)])}`);
    const studentIdCiphertext = await encryptStudentId(identity.studentId, requestId);
    const reservation = await store.reserve({ requestId, fingerprint, frame, studentLookupKey: hashedIdentity, studentIdCiphertext, expiresAt });
    if (!reservation) throw new HttpError(409, 'conflict');
    if (reservation.state === 'ready') return publicPhoto(reservation);

    // Concurrent retries have the same fingerprint and immutable bytes. They
    // can safely write the same private paths. Pending records are cleaned by
    // the scheduled job after a grace period longer than a function invocation.
    await store.put(reservation.objectKey, photo);
    await store.put(reservation.previewKey, preview);
    const committed = await store.commit(requestId, fingerprint);
    if (!committed) throw new HttpError(409, 'conflict');
    return publicPhoto(committed);
  }

  async function signedUrl(id: string, kind: 'photo' | 'preview', validUntil: number) {
    const signature = await sign(`file/v1:${id}:${kind}:${validUntil}`);
    return `${options.publicBase}/file/${id}/${kind}?expires=${validUntil}&signature=${signature}`;
  }

  async function foundPhoto(photo: PhotoRecord, accessExpiry = expiry): Promise<FoundPhoto | null> {
    const until = Math.floor(Math.min(now() + SIGNED_URL_SECONDS * 1000, Date.parse(photo.expiresAt), expiry, accessExpiry) / 1000);
    if (photo.state !== 'ready' || until * 1000 <= now()) return null;
    return {
      ...publicPhoto(photo),
      previewUrl: await signedUrl(photo.id, 'preview', until),
      downloadUrl: await signedUrl(photo.id, 'photo', until),
      urlExpiresAt: new Date(until * 1000).toISOString(),
    };
  }

  async function lookup(request: Request): Promise<FoundPhoto[]> {
    if (!await store.consumeLookup(await rateKey(request))) throw new HttpError(429, 'rate_limited');
    const identity = await readIdentity(request);
    if (!identity || now() >= expiry) return [];
    const matches = await store.lookup(await lookupKey(identity));
    const valid: FoundPhoto[] = [];
    for (const photo of matches) {
      const found = await foundPhoto(photo);
      if (found) valid.push(found);
    }
    return valid;
  }

  async function adminLogin(request: Request): Promise<AdminSession> {
    const passwordHash = options.adminPasswordHash;
    if (!passwordHash || !/^[0-9a-f]{64}$/.test(passwordHash)) throw new HttpError(503, 'unavailable');
    const clientKey = await rateKey(request);
    if (!await store.consumeAdminLogin(clientKey)) throw new HttpError(429, 'admin_rate_limited');
    let password: unknown;
    try { password = JSON.parse(new TextDecoder().decode(await readBody(request, 1024)))?.password; }
    catch { throw new HttpError(401, 'bad_password'); }
    if (typeof password !== 'string' || password.length > 128 ||
        !await verify(`admin/password/v1:${password}`, passwordHash)) throw new HttpError(401, 'bad_password');
    const token = hex(crypto.getRandomValues(new Uint8Array(32)).buffer);
    const sessionExpiry = new Date(now() + ADMIN_SESSION_SECONDS * 1000).toISOString();
    await store.openAdminSession(clientKey, await adminTokenKey(token), sessionExpiry);
    return { token, expiresAt: sessionExpiry };
  }

  async function requireAdmin(request: Request) {
    const token = request.headers.get('x-justism-admin') ?? '';
    if (!/^[0-9a-f]{64}$/.test(token)) throw new HttpError(401, 'admin_unauthorized');
    const tokenKey = await adminTokenKey(token);
    const sessionExpiry = Date.parse(await store.adminSessionExpiry(tokenKey) ?? '');
    if (!Number.isFinite(sessionExpiry) || sessionExpiry <= now()) throw new HttpError(401, 'admin_unauthorized');
    return { tokenKey, sessionExpiry };
  }

  async function adminGallery(request: Request, url: URL): Promise<AdminGallery> {
    const { sessionExpiry } = await requireAdmin(request);
    const frame = url.searchParams.get('frame') ?? 'all';
    if (frame !== 'all' && !isFrameId(frame)) throw new HttpError(400, 'bad_input');
    const createdAt = url.searchParams.get('beforeCreatedAt');
    const id = url.searchParams.get('beforeId');
    let before: AdminCursor | null = null;
    if (createdAt !== null || id !== null) {
      if (!createdAt || !Number.isFinite(Date.parse(createdAt)) || !isUuid(id)) throw new HttpError(400, 'bad_input');
      before = { createdAt, id };
    }
    if (now() >= expiry) return { photos: [], counts: { standard: 0, startup: 0 }, next: null };
    const result = await store.adminPhotos({ frame: frame === 'all' ? null : frame, before, limit: ADMIN_PAGE_SIZE + 1 });
    const page = result.photos.slice(0, ADMIN_PAGE_SIZE);
    const photos: AdminPhoto[] = [];
    for (const photo of page) {
      const found = await foundPhoto(photo, sessionExpiry);
      if (found) photos.push({ ...found, studentId: await decryptStudentId(photo) });
    }
    const last = page.at(-1);
    const next = result.photos.length > ADMIN_PAGE_SIZE && last ? { createdAt: last.createdAt, id: last.id } : null;
    return { photos, counts: result.counts, next };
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
      if (request.method === 'POST' && action === 'save') return respond(await save(request), 200, origin);
      if (request.method === 'POST' && action === 'lookup') return respond({ photos: await lookup(request) }, 200, origin);
      if (request.method === 'POST' && action === 'admin-login') return respond(await adminLogin(request), 200, origin);
      if (request.method === 'GET' && action === 'admin-photos') return respond(await adminGallery(request, url), 200, origin);
      if (request.method === 'POST' && action === 'admin-logout') {
        const { tokenKey } = await requireAdmin(request);
        await store.revokeAdminSession(tokenKey);
        return respond({ ok: true }, 200, origin);
      }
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
