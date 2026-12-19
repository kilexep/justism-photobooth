import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { createHandler } from '../supabase/functions/_shared/handler.ts';
import { normalizeIdentity, PHOTO_HEIGHT, PHOTO_WIDTH, PREVIEW_HEIGHT, PREVIEW_WIDTH } from '../supabase/functions/_shared/protocol.ts';
import { MockPhotoStore } from '../server/mock-store.ts';

const start = Date.parse('2026-12-19T00:00:00Z');
const origin = 'https://justism.test';
const secret = 'local-test-secret-'.repeat(3);
const image = async (width, height) => new Blob([await sharp({ create: { width, height, channels: 3, background: '#23567b' } }).jpeg({ quality: 90 }).toBuffer()], { type: 'image/jpeg' });
const [photo, preview] = await Promise.all([image(PHOTO_WIDTH, PHOTO_HEIGHT), image(PREVIEW_WIDTH, PREVIEW_HEIGHT)]);

function setup(Store = MockPhotoStore) {
  let current = start;
  const now = () => current;
  const store = new Store(now);
  const handler = createHandler({ store, secret, cleanupSecret: secret, expiresAt: new Date(start + 86400000).toISOString(), publicBase: `${origin}/api`, now, allowedOrigin: origin, clientAddress: () => 'test-client' });
  return { store, handler, advance: (ms) => { current += ms; } };
}

function request(path, init = {}) {
  return new Request(`${origin}/api/${path}`, { ...init, headers: { Origin: origin, ...init.headers } });
}

function saveRequest(id, identity = { studentId: '00123' }) {
  const body = new FormData();
  for (const [key, value] of Object.entries(identity)) body.set(key, value);
  body.set('requestId', id); body.set('frame', 'standard'); body.set('photo', photo, 'photo.jpg'); body.set('preview', preview, 'preview.jpg');
  return request('save', { method: 'POST', body });
}

async function lookup(handler, studentId = '00123') {
  const response = await handler(request('lookup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ studentId }) }));
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  return (await response.json()).photos;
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
