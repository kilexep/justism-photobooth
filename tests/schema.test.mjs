import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const migrationDir = new URL('../supabase/migrations/', import.meta.url);
const migrations = await Promise.all((await readdir(migrationDir)).filter((file) => file.endsWith('.sql')).sort()
  .map((file) => readFile(new URL(file, migrationDir), 'utf8')));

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
    await db.exec(migrations[0]);
    const requestId = crypto.randomUUID();
    const ownerId = crypto.randomUUID();
    const fingerprint = 'a'.repeat(64);
    const lookupKey = 'b'.repeat(64);
    const expires = new Date(Date.now() + 86400000).toISOString();

    // An operator-created photo must remain readable and safely retryable
    // as the database transitions to account-free capture.
    const legacyRequestId = crypto.randomUUID();
    await db.exec('set role service_role');
    const legacy = (await db.query('select * from public.justism_reserve_photo($1,$2,$3,$4,$5)', [legacyRequestId, ownerId, fingerprint, 'standard', expires])).rows[0];
    await db.query('select * from public.justism_commit_photo($1,$2,$3)', [legacyRequestId, fingerprint, lookupKey]);
    await db.exec('reset role');
    for (const migration of migrations.slice(1, -1)) await db.exec(migration);
    assert.equal((await db.query("select exists (select 1 from information_schema.columns where table_schema='public' and table_name='justism_photos' and column_name='owner_id') as exists")).rows[0].exists, false);
    assert.equal((await db.query("select to_regprocedure('public.justism_reserve_photo(uuid,uuid,text,text,timestamptz)') is null as removed")).rows[0].removed, true);

    await db.exec('set role service_role');
    assert.equal((await db.query('select * from public.justism_reserve_photo($1,$2,$3,$4)', [legacyRequestId, fingerprint, 'standard', expires])).rows[0].id, legacy.id);
    assert.equal((await db.query('select * from public.justism_lookup($1)', [lookupKey])).rows.length, 1);
    await db.exec('reset role');
    // A photo with the old combined lookup key must be handled explicitly
    // before the student-number-only migration can remove the old table.
    await assert.rejects(db.exec(migrations.at(-1)), /Legacy Justism photos/);
    assert.equal((await db.query('select count(*)::int as count from public.justism_recipients')).rows[0].count, 1);
    await db.query('delete from public.justism_photos where id=$1', [legacy.id]);
    await db.exec(migrations.at(-1));
    assert.equal((await db.query("select to_regclass('public.justism_recipients') is null as removed")).rows[0].removed, true);
    for (const fn of ['justism_reserve_photo(uuid,text,text,timestamptz)', 'justism_commit_photo(uuid,text,text)', 'justism_lookup(text)']) {
      assert.equal((await db.query('select to_regprocedure($1) is null as removed', [`public.${fn}`])).rows[0].removed, true);
    }

    await db.exec('set role service_role');
    const reserve = (id = requestId, fp = fingerprint, key = lookupKey) => db.query('select * from public.justism_reserve_student_photo($1,$2,$3,$4,$5)', [id, fp, 'standard', key, expires]);
    const first = (await reserve()).rows[0];
    assert.equal(first.state, 'pending');
    assert.equal(first.student_lookup_key, lookupKey);
    assert.equal((await reserve()).rows[0].id, first.id);
    assert.equal((await reserve(requestId, 'c'.repeat(64))).rows.length, 0);
    assert.equal((await reserve(requestId, fingerprint, 'd'.repeat(64))).rows.length, 0);
    assert.equal((await db.query('select * from public.justism_lookup_student_photos($1)', [lookupKey])).rows.length, 0);
    const ready = await db.query('select * from public.justism_commit_student_photo($1,$2)', [requestId, fingerprint]);
    assert.equal(ready.rows[0].state, 'ready');
    assert.equal((await db.query('select * from public.justism_commit_student_photo($1,$2)', [requestId, fingerprint])).rows[0].id, first.id);
    const secondId = crypto.randomUUID();
    await reserve(secondId);
    await db.query('select * from public.justism_commit_student_photo($1,$2)', [secondId, fingerprint]);
    assert.equal((await db.query('select * from public.justism_lookup_student_photos($1)', [lookupKey])).rows.length, 2);
    assert.equal((await db.query('select * from public.justism_lookup_student_photos($1)', ['d'.repeat(64)])).rows.length, 0);

    await db.exec("insert into storage.objects(bucket_id,name) values ('justism-photos','example'),('other','public-example')");
    await db.exec("insert into storage.buckets(id,name,public) values ('other','other',true)");
    for (const role of ['anon', 'authenticated']) {
      await db.exec(`set role ${role}`);
      await assert.rejects(db.query('select * from public.justism_photos'), /permission denied/i);
      await assert.rejects(db.query('select * from public.justism_lookup_student_photos($1)', [lookupKey]), /permission denied/i);
      await assert.rejects(reserve(), /permission denied/i);
      await assert.rejects(db.query('select public.justism_consume_upload($1)', ['e'.repeat(64)]), /permission denied/i);
      assert.deepEqual((await db.query('select id from storage.buckets')).rows, [{ id: 'other' }]);
      assert.deepEqual((await db.query('select bucket_id from storage.objects')).rows, [{ bucket_id: 'other' }]);
      await assert.rejects(db.exec("insert into storage.objects(bucket_id,name) values ('justism-photos','blocked')"), /row-level security/i);
      await db.exec('reset role');
    }
    await db.exec('set role service_role');
    for (let i = 0; i < 40; i++) assert.equal((await db.query('select public.justism_consume_lookup($1) as allowed', ['e'.repeat(64)])).rows[0].allowed, true);
    assert.equal((await db.query('select public.justism_consume_lookup($1) as allowed', ['e'.repeat(64)])).rows[0].allowed, false);
    assert.equal((await db.query('select public.justism_consume_lookup($1) as allowed', ['f'.repeat(64)])).rows[0].allowed, true);
    const consumeUpload = async (key) => (await db.query('select public.justism_consume_upload($1) as allowed', [key])).rows[0].allowed;
    for (let i = 0; i < 15; i++) assert.equal(await consumeUpload('e'.repeat(64)), true);
    assert.equal(await consumeUpload('e'.repeat(64)), false);
    for (let i = 15; i < 120; i++) assert.equal(await consumeUpload(i.toString(16).padStart(64, '0')), true);
    assert.equal(await consumeUpload('f'.repeat(64)), false);

    const orphanId = crypto.randomUUID(); await reserve(orphanId);
    await db.exec("update public.justism_photos set expires_at=now()-interval '1 hour',touched_at=now()-interval '1 hour' where state='ready'");
    await db.exec("update public.justism_photos set touched_at=now()-interval '31 minutes' where state='pending'");
    assert.equal((await db.query('select * from public.justism_lookup_student_photos($1)', [lookupKey])).rows.length, 0);
    const candidates = (await db.query('select * from public.justism_claim_cleanup()')).rows;
    assert.equal(candidates.length, 3);
    assert.ok(candidates.every((row) => row.state === 'deleting'));
    assert.equal((await db.query('select * from public.justism_claim_cleanup()')).rows.length, 0);
    await db.exec("delete from public.justism_photos where state='deleting'");
    assert.equal((await db.query('select * from public.justism_photos')).rows.length, 0);
  } finally { await db.close(); }
});
