import { createClient } from 'npm:@supabase/supabase-js@2.120.1';
import { createHandler } from '../_shared/handler.ts';
import type { AdminPhotoRecord, AdminQuery, PhotoRecord, PhotoStore, Reservation } from '../_shared/handler.ts';
import type { FrameId } from '../_shared/protocol.ts';

type DatabasePhoto = {
  id: string;
  frame: FrameId;
  created_at: string;
  expires_at: string;
  object_key: string;
  preview_key: string;
  state: PhotoRecord['state'];
};
type DatabaseAdminPhoto = DatabasePhoto & { request_id: string; student_id_ciphertext: string | null };

function record(row: DatabasePhoto): PhotoRecord {
  return {
    id: row.id, frame: row.frame, createdAt: row.created_at, expiresAt: row.expires_at,
    objectKey: row.object_key, previewKey: row.preview_key, state: row.state,
  };
}

function required(name: string) {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing server configuration: ${name}`);
  return value;
}

const supabaseUrl = required('SUPABASE_URL');
const platformSecrets = Deno.env.get('SUPABASE_SECRET_KEYS');
const serviceKey = (platformSecrets ? JSON.parse(platformSecrets).default : undefined) ?? required('SUPABASE_SERVICE_ROLE_KEY');
const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
const bucket = admin.storage.from('justism-photos');

const store: PhotoStore = {
  async reserve(input: Reservation) {
    const { data, error } = await admin.rpc('justism_reserve_student_photo', {
      p_request_id: input.requestId, p_fingerprint: input.fingerprint,
      p_frame: input.frame, p_student_lookup_key: input.studentLookupKey, p_expires_at: input.expiresAt,
      p_student_id_ciphertext: input.studentIdCiphertext,
    });
    if (error) throw error;
    return data.length ? record(data[0]) : null;
  },
  async put(key, file) {
    const { error } = await bucket.upload(key, file, { upsert: true, contentType: 'image/jpeg', cacheControl: '0' });
    if (error) throw error;
  },
  async commit(requestId, fingerprint) {
    const { data, error } = await admin.rpc('justism_commit_student_photo', {
      p_request_id: requestId, p_fingerprint: fingerprint,
    });
    if (error) throw error;
    return data.length ? record(data[0]) : null;
  },
  async lookup(lookupKey) {
    const { data, error } = await admin.rpc('justism_lookup_student_photos', { p_student_lookup_key: lookupKey });
    if (error) throw error;
    return data.map(record);
  },
  async get(id) {
    const { data, error } = await admin.from('justism_photos').select('id,frame,created_at,expires_at,object_key,preview_key,state')
      .eq('id', id).maybeSingle();
    if (error) throw error;
    return data ? record(data) : null;
  },
  async read(key) {
    // The Storage URL is used only from the server. The application URL itself
    // enforces signature expiry on every request, independent of Storage's CDN.
    const { data, error } = await bucket.createSignedUrl(key, 60);
    if (error || !data) return null;
    const file = await fetch(data.signedUrl, { cache: 'no-store' });
    return file.ok ? file.body : null;
  },
  async consumeLookup(clientKey) {
    const { data, error } = await admin.rpc('justism_consume_lookup', { p_client_key: clientKey });
    if (error) throw error;
    return data === true;
  },
  async consumeUpload(clientKey) {
    const { data, error } = await admin.rpc('justism_consume_upload', { p_client_key: clientKey });
    if (error) throw error;
    return data === true;
  },
  async consumeAdminLogin(clientKey) {
    const { data, error } = await admin.rpc('justism_consume_admin_login', { p_client_key: clientKey });
    if (error) throw error;
    return data === true;
  },
  async openAdminSession(clientKey, tokenKey, expiresAt) {
    const { error } = await admin.rpc('justism_open_admin_session', {
      p_client_key: clientKey, p_token_hash: tokenKey, p_expires_at: expiresAt,
    });
    if (error) throw error;
  },
  async adminSessionExpiry(tokenKey) {
    const { data, error } = await admin.from('justism_admin_sessions').select('expires_at')
      .eq('token_hash', tokenKey).gt('expires_at', new Date().toISOString()).maybeSingle();
    if (error) throw error;
    return data?.expires_at ?? null;
  },
  async revokeAdminSession(tokenKey) {
    const { error } = await admin.from('justism_admin_sessions').delete().eq('token_hash', tokenKey);
    if (error) throw error;
  },
  async adminPhotos(query: AdminQuery) {
    const [gallery, totals] = await Promise.all([
      admin.rpc('justism_admin_list_photos', {
        p_frame: query.frame, p_before_created_at: query.before?.createdAt ?? null,
        p_before_id: query.before?.id ?? null, p_limit: query.limit,
      }),
      admin.rpc('justism_admin_photo_counts'),
    ]);
    if (gallery.error) throw gallery.error;
    if (totals.error) throw totals.error;
    const photos: AdminPhotoRecord[] = (gallery.data as DatabaseAdminPhoto[]).map((row) => ({
      ...record(row), requestId: row.request_id, studentIdCiphertext: row.student_id_ciphertext,
    }));
    const counts = totals.data[0];
    return { photos, counts: { standard: Number(counts.standard), startup: Number(counts.startup) } };
  },
  async cleanup() {
    const { data, error } = await admin.rpc('justism_claim_cleanup');
    if (error) throw error;
    let deleted = 0;
    let failures = 0;
    for (const row of data as DatabasePhoto[]) {
      const { error: fileError } = await bucket.remove([row.object_key, row.preview_key]);
      if (fileError) { failures++; continue; }
      const { error: rowError } = await admin.from('justism_photos').delete().eq('id', row.id).eq('state', 'deleting');
      if (rowError) { failures++; continue; }
      deleted++;
    }
    if (failures) throw new Error('Some cleanup operations must be retried');
    return deleted;
  },
};

const publicBase = `${(Deno.env.get('JUSTISM_PUBLIC_SUPABASE_URL') ?? supabaseUrl).replace(/\/$/, '')}/functions/v1/justism`;

Deno.serve(createHandler({
  store,
  secret: required('JUSTISM_LOOKUP_SECRET'),
  expiresAt: required('JUSTISM_EXPIRES_AT'),
  publicBase,
  allowedOrigin: required('JUSTISM_ALLOWED_ORIGIN'),
  cleanupSecret: required('JUSTISM_CLEANUP_SECRET'),
  adminPasswordHash: Deno.env.get('JUSTISM_ADMIN_PASSWORD_HASH'),
  clientAddress(request) {
    // The hosted ingress adds a client address. Use a site-wide quota as well,
    // even if a deployment's forwarding chain cannot give a unique address.
    return (request.headers.get('cf-connecting-ip') ?? request.headers.get('x-forwarded-for')?.split(',').at(-1) ?? 'unknown').trim();
  },
}));
