import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import sharp from 'sharp';
import { createHandler } from '../supabase/functions/_shared/handler.ts';
import { normalizeIdentity, PHOTO_HEIGHT, PHOTO_WIDTH, PREVIEW_HEIGHT, PREVIEW_WIDTH } from '../supabase/functions/_shared/protocol.ts';
import { MockPhotoStore } from '../server/mock-store.ts';

const start = Date.parse('2026-12-19T00:00:00Z');
const origin = 'https://justism.test';
const secret = 'local-test-secret-'.repeat(3);
const adminPassword = '2468';
const adminPasswordHash = createHmac('sha256', secret).update(`admin/password/v1:${adminPassword}`).digest('hex');
const image = async (width, height) => new Blob([await sharp({ create: { width, height, channels: 3, background: '#23567b' } }).jpeg({ quality: 90 }).toBuffer()], { type: 'image/jpeg' });
const [photo, preview] = await Promise.all([image(PHOTO_WIDTH, PHOTO_HEIGHT), image(PREVIEW_WIDTH, PREVIEW_HEIGHT)]);

function setup(Store = MockPhotoStore) {
  let current = start;
  const now = () => current;
  const store = new Store(now);
  const handler = createHandler({ store, secret, cleanupSecret: secret, adminPasswordHash, expiresAt: new Date(start + 86400000).toISOString(), publicBase: `${origin}/api`, now, allowedOrigin: origin, clientAddress: () => 'test-client' });
  return { store, handler, advance: (ms) => { current += ms; } };
}

function request(path, init = {}) {
  return new Request(`${origin}/api/${path}`, { ...init, headers: { Origin: origin, ...init.headers } });
}

function saveRequest(id, identity = { studentId: '00123' }, frame = 'standard') {
  const body = new FormData();
  for (const [key, value] of Object.entries(identity)) body.set(key, value);
  body.set('requestId', id); body.set('frame', frame); body.set('photo', photo, 'photo.jpg'); body.set('preview', preview, 'preview.jpg');
  return request('save', { method: 'POST', body });
}

async function lookup(handler, studentId = '00123') {
  const response = await handler(request('lookup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ studentId }) }));
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  return (await response.json()).photos;
}

function loginRequest(password = adminPassword) {
  return request('admin-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) });
}

function galleryRequest(token, filter = 'all', before = null) {
  const query = new URLSearchParams({ frame: filter });
  if (before) { query.set('beforeCreatedAt', before.createdAt); query.set('beforeId', before.id); }
  return request(`admin-photos?${query}`, { headers: token ? { 'x-justism-admin': token } : {} });
}

test('student number normalization preserves leading zeroes and requires digits', () => {
  assert.deepEqual(normalizeIdentity({ studentId: ' 00123 ' }), { studentId: '00123' });
  assert.deepEqual(normalizeIdentity({ studentId: '7' }), { studentId: '7' });
  assert.equal(normalizeIdentity({ studentId: 123 }), null);
  assert.equal(normalizeIdentity({ studentId: '12A' }), null);
  assert.equal(normalizeIdentity({ studentId: '' }), null);
});

test('account-free, concurrent, idempotent save and exact multi-photo lookup', async () => {
  const { store, handler } = setup();
  assert.equal((await handler(request('operator', { method: 'POST' }))).status, 404);
  assert.equal((await handler(request('session', { method: 'POST' }))).status, 404);
  const id = crypto.randomUUID();
  const [first, duplicate] = await Promise.all([handler(saveRequest(id)), handler(saveRequest(id))]);
  assert.equal(first.status, 200); assert.equal(duplicate.status, 200);
  assert.equal((await first.json()).id, (await duplicate.json()).id);
  assert.deepEqual(store.stats(), { records: 1, files: 2 });
  assert.equal((await handler(saveRequest(id, { studentId: '123' }))).status, 409);
  assert.equal((await handler(saveRequest(crypto.randomUUID(), { studentId: ' 00123 ' }))).status, 200);
  assert.equal((await handler(saveRequest(crypto.randomUUID(), { studentId: '00456' }))).status, 200);
  const found = await lookup(handler);
  assert.equal(found.length, 2); assert.notEqual(found[0].id, found[1].id);
  assert.equal((await lookup(handler, '123')).length, 0);
  assert.equal((await lookup(handler, '00124')).length, 0);
  assert.equal((await lookup(handler, '00456')).length, 1);
  assert.equal((await handler(new Request(`${origin}/api/file/${found[0].id}/photo`))).status, 404);
  const download = await handler(new Request(found[0].downloadUrl));
  assert.equal(download.status, 200);
  assert.match(download.headers.get('content-disposition'), /^attachment; filename="Justism-/);
  assert.match(download.headers.get('cache-control'), /no-store/);
  assert.equal((await download.blob()).size, photo.size);
  assert.equal(found[0].downloadUrl.includes('00123'), false);
});

test('failed upload stays invisible, then retry saves exactly one photo', async () => {
  class FailsOnce extends MockPhotoStore {
    failed = false;
    async put(key, file) {
      if (!this.failed && key.endsWith('preview.jpg')) { this.failed = true; throw new Error('simulated interruption'); }
      return super.put(key, file);
    }
  }
  const { store, handler } = setup(FailsOnce);
  const id = crypto.randomUUID();
  assert.equal((await handler(saveRequest(id))).status, 503);
  assert.equal((await lookup(handler)).length, 0);
  assert.deepEqual(store.stats(), { records: 1, files: 1 });
  assert.equal((await handler(saveRequest(id))).status, 200);
  assert.equal((await lookup(handler)).length, 1);
  assert.deepEqual(store.stats(), { records: 1, files: 2 });
});

test('unexpected raw uploads are rejected and stale partial files are deleted', async () => {
  class PartialFailure extends MockPhotoStore {
    async put(key, file) {
      if (key.endsWith('preview.jpg')) throw new Error('simulated interrupted upload');
      return super.put(key, file);
    }
  }
  const { handler, store, advance } = setup(PartialFailure);
  const extra = await saveRequest(crypto.randomUUID()).formData();
  extra.set('rawShot', preview, 'raw.jpg');
  const rejected = await handler(request('save', { method: 'POST', body: extra }));
  assert.equal(rejected.status, 400);
  assert.equal((await handler(saveRequest(crypto.randomUUID(), { studentId: '00123', name: 'obsolete' }))).status, 400);
  assert.deepEqual(store.stats(), { records: 0, files: 0 });
  assert.equal((await handler(saveRequest(crypto.randomUUID()))).status, 503);
  assert.equal((await lookup(handler)).length, 0);
  assert.deepEqual(store.stats(), { records: 1, files: 1 });
  advance(31 * 60000);
  const cleanup = await handler(request('cleanup', { method: 'POST', headers: { 'x-justism-cleanup': secret } }));
  assert.equal(cleanup.status, 200); assert.equal((await cleanup.json()).deleted, 1);
  assert.deepEqual(store.stats(), { records: 0, files: 0 });
});

test('expired or tampered signed URLs are rejected; cleanup removes records and objects', async () => {
  const { handler, store, advance } = setup();
  await handler(saveRequest(crypto.randomUUID()));
  const [result] = await lookup(handler);
  const tampered = new URL(result.downloadUrl); tampered.searchParams.set('signature', '0'.repeat(64));
  assert.equal((await handler(new Request(tampered))).status, 404);
  const swapped = result.previewUrl.replace('/preview?', '/photo?');
  assert.equal((await handler(new Request(swapped))).status, 404);
  advance(301000);
  assert.equal((await handler(new Request(result.downloadUrl))).status, 404);
  assert.equal((await lookup(handler)).length, 1);
  advance(86400000);
  assert.equal((await lookup(handler)).length, 0);
  assert.equal((await handler(request('cleanup', { method: 'POST' }))).status, 401);
  const cleanup = await handler(request('cleanup', { method: 'POST', headers: { 'x-justism-cleanup': secret } }));
  assert.equal(cleanup.status, 200); assert.equal((await cleanup.json()).deleted, 1);
  assert.deepEqual(store.stats(), { records: 0, files: 0 });
});

test('independent upload and lookup rate limits reset, foreign origins are rejected', async () => {
  const { handler, advance } = setup();
  for (let i = 0; i < 40; i++) assert.deepEqual(await lookup(handler), []);
  const blocked = await handler(request('lookup', { method: 'POST', body: '{}' }));
  assert.equal(blocked.status, 429);
  const emptyUpload = () => request('save', { method: 'POST', body: new FormData() });
  for (let i = 0; i < 15; i++) assert.equal((await handler(emptyUpload())).status, 400);
  assert.equal((await handler(emptyUpload())).status, 429);
  advance(60000);
  assert.deepEqual(await lookup(handler), []);
  assert.equal((await handler(emptyUpload())).status, 400);
  const foreign = await handler(new Request(`${origin}/api/lookup`, { method: 'POST', headers: { Origin: 'https://other.test' }, body: '{}' }));
  assert.equal(foreign.status, 403);
});

test('admin authentication protects student numbers and filters all saved photos by frame', async () => {
  const { handler, store, advance } = setup();
  assert.equal((await handler(galleryRequest())).status, 401);
  assert.equal((await handler(galleryRequest('f'.repeat(64)))).status, 401);
  assert.equal((await handler(loginRequest('0000'))).status, 401);
  const result = await handler(loginRequest());
  assert.equal(result.status, 200);
  assert.match(result.headers.get('cache-control'), /no-store/);
  const { token, expiresAt } = await result.json();
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.equal(Date.parse(expiresAt), start + 1800000);

  const saved = await handler(saveRequest(crypto.randomUUID().toUpperCase(), { studentId: '00123' }));
  assert.equal(saved.status, 200);
  assert.equal('studentId' in await saved.json(), false);
  assert.equal((await handler(saveRequest(crypto.randomUUID(), { studentId: '00456' }, 'startup'))).status, 200);
  assert.equal((await handler(saveRequest(crypto.randomUUID(), { studentId: '00123' }, 'standard'))).status, 200);
  const records = await store.adminPhotos({ frame: null, before: null, limit: 25 });
  assert.ok(records.photos.every((row) => /^[0-9a-f]{24}\.[0-9a-f]+$/.test(row.studentIdCiphertext) && !('studentId' in row)));
  assert.equal(new Set(records.photos.map((row) => row.studentIdCiphertext)).size, 3);
  assert.ok((await lookup(handler)).every((row) => !('studentId' in row) && !('studentIdCiphertext' in row)));

  const gallery = await handler(galleryRequest(token));
  assert.equal(gallery.status, 200);
  assert.match(gallery.headers.get('cache-control'), /no-store/);
  const all = await gallery.json();
  assert.deepEqual(all.counts, { standard: 2, startup: 1 });
  assert.deepEqual(all.photos.map((row) => row.studentId).sort(), ['00123', '00123', '00456']);
  assert.equal(all.next, null);
  assert.ok(all.photos.every((row) => !('studentIdCiphertext' in row) && !new URL(row.previewUrl).searchParams.has('studentId')));
  for (const frame of ['standard', 'startup']) {
    const filtered = await (await handler(galleryRequest(token, frame))).json();
    assert.equal(filtered.photos.length, all.counts[frame]);
    assert.ok(filtered.photos.every((row) => row.frame === frame));
    assert.deepEqual(filtered.counts, all.counts);
  }
  const previewResponse = await handler(new Request(all.photos[0].previewUrl));
  assert.equal(previewResponse.status, 200);
  assert.equal((await previewResponse.blob()).size, preview.size);
  assert.equal((await handler(galleryRequest(token, 'unknown'))).status, 400);

  const logout = await handler(request('admin-logout', { method: 'POST', headers: { 'x-justism-admin': token } }));
  assert.equal(logout.status, 200);
  assert.equal((await handler(galleryRequest(token))).status, 401);
  const nextSession = await (await handler(loginRequest())).json();
  advance(1800001);
  assert.equal((await handler(galleryRequest(nextSession.token))).status, 401);
});

test('admin gallery cursor returns every photo once and failed password attempts are limited', async () => {
  const { handler, advance } = setup();
  for (let i = 0; i < 25; i++) {
    if (i === 15) advance(60000);
    const saved = await handler(saveRequest(crypto.randomUUID(), { studentId: String(i).padStart(5, '0') }));
    assert.equal(saved.status, 200);
  }
  const { token } = await (await handler(loginRequest())).json();
  const first = await (await handler(galleryRequest(token))).json();
  assert.equal(first.photos.length, 24);
  assert.equal(first.counts.standard, 25);
  assert.ok(first.next);
  const second = await (await handler(galleryRequest(token, 'all', first.next))).json();
  assert.equal(second.photos.length, 1);
  assert.equal(second.next, null);
  assert.equal(new Set([...first.photos, ...second.photos].map((row) => row.id)).size, 25);

  for (let i = 0; i < 5; i++) assert.equal((await handler(loginRequest('0000'))).status, 401);
  assert.equal((await handler(loginRequest())).status, 429);
  advance(3600000);
  assert.equal((await handler(loginRequest())).status, 200);
});
