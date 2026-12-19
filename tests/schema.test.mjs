import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const migration = await readFile(new URL('../supabase/migrations/20261219104344_justism_photobooth.sql', import.meta.url), 'utf8');

test('PostgreSQL migration enforces private access, idempotency, exact lookup and cleanup', async () => {
  const db = new PGlite();
  try {
    // Match the Supabase roles and RLS surface; the real Storage and Auth
    // services are covered separately during hosted integration testing.
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role bypassrls;
      create schema storage;
      create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
      create table storage.objects(id uuid primary key default gen_random_uuid(), bucket_id text, name text);
      alter table storage.buckets enable row level security;
      alter table storage.objects enable row level security;
      grant usage on schema storage to anon, authenticated, service_role;
      grant select, insert, update, delete on storage.buckets, storage.objects to anon, authenticated, service_role;
      create policy existing_buckets on storage.buckets for all to anon, authenticated using (true) with check (true);
      create policy existing_objects on storage.objects for all to anon, authenticated using (true) with check (true);
    `);
    await db.exec(migration);
    const requestId = crypto.randomUUID();
    const ownerId = crypto.randomUUID();
    const fingerprint = 'a'.repeat(64);
    const lookupKey = 'b'.repeat(64);
    const expires = new Date(Date.now() + 86400000).toISOString();

    await db.exec('set role service_role');
    const reserve = (id = requestId, fp = fingerprint) => db.query('select * from public.justism_reserve_photo($1,$2,$3,$4,$5)', [id, ownerId, fp, 'standard', expires]);
    const first = (await reserve()).rows[0];
    assert.equal(first.state, 'pending');
    assert.equal((await reserve()).rows[0].id, first.id);
    assert.equal((await reserve(requestId, 'c'.repeat(64))).rows.length, 0);
    assert.equal((await db.query('select * from public.justism_lookup($1)', [lookupKey])).rows.length, 0);
    const ready = await db.query('select * from public.justism_commit_photo($1,$2,$3)', [requestId, fingerprint, lookupKey]);
    assert.equal(ready.rows[0].state, 'ready');
    assert.equal((await db.query('select * from public.justism_commit_photo($1,$2,$3)', [requestId, fingerprint, lookupKey])).rows[0].id, first.id);
    const secondId = crypto.randomUUID();
    await reserve(secondId);
    await db.query('select * from public.justism_commit_photo($1,$2,$3)', [secondId, fingerprint, lookupKey]);
    assert.equal((await db.query('select * from public.justism_lookup($1)', [lookupKey])).rows.length, 2);
    assert.equal((await db.query('select * from public.justism_lookup($1)', ['d'.repeat(64)])).rows.length, 0);

    await db.exec("insert into storage.objects(bucket_id,name) values ('justism-photos','example'),('other','public-example')");
    await db.exec("insert into storage.buckets(id,name,public) values ('other','other',true)");
    for (const role of ['anon', 'authenticated']) {
      await db.exec(`set role ${role}`);
      await assert.rejects(db.query('select * from public.justism_photos'), /permission denied/i);
      await assert.rejects(db.query('select * from public.justism_lookup($1)', [lookupKey]), /permission denied/i);
      assert.deepEqual((await db.query('select id from storage.buckets')).rows, [{ id: 'other' }]);
      assert.deepEqual((await db.query('select bucket_id from storage.objects')).rows, [{ bucket_id: 'other' }]);
      await assert.rejects(db.exec("insert into storage.objects(bucket_id,name) values ('justism-photos','blocked')"), /row-level security/i);
      await db.exec('reset role');
    }
    await db.exec('set role service_role');
    for (let i = 0; i < 40; i++) assert.equal((await db.query('select public.justism_consume_lookup($1) as allowed', ['e'.repeat(64)])).rows[0].allowed, true);
    assert.equal((await db.query('select public.justism_consume_lookup($1) as allowed', ['e'.repeat(64)])).rows[0].allowed, false);
    assert.equal((await db.query('select public.justism_consume_lookup($1) as allowed', ['f'.repeat(64)])).rows[0].allowed, true);

    const orphanId = crypto.randomUUID(); await reserve(orphanId);
    await db.exec("update public.justism_photos set expires_at=now()-interval '1 hour',touched_at=now()-interval '1 hour' where state='ready'");
    await db.exec("update public.justism_photos set touched_at=now()-interval '31 minutes' where state='pending'");
    assert.equal((await db.query('select * from public.justism_lookup($1)', [lookupKey])).rows.length, 0);
    const candidates = (await db.query('select * from public.justism_claim_cleanup()')).rows;
    assert.equal(candidates.length, 3);
    assert.ok(candidates.every((row) => row.state === 'deleting'));
    assert.equal((await db.query('select * from public.justism_claim_cleanup()')).rows.length, 0);
    await db.exec("delete from public.justism_photos where state='deleting'");
    assert.equal((await db.query('select * from public.justism_recipients')).rows.length, 0);
    assert.equal((await db.query('select * from public.justism_photos')).rows.length, 0);
  } finally { await db.close(); }
});
