import type { AdminQuery, PhotoRecord, PhotoStore, Reservation } from '../supabase/functions/_shared/handler.ts';

type Entry = PhotoRecord & { reservation: Reservation; touchedAt: number };

// Local demo data exists only in this Vite process. Separate browser profiles
// share it over HTTP, with no localStorage photo or student records.
export class MockPhotoStore implements PhotoStore {
  private entries = new Map<string, Entry>();
  private files = new Map<string, Blob>();
  private limits = new Map<string, number>();
  private adminAttempts = new Map<string, { hits: number; expiresAt: number }>();
  private adminSessions = new Map<string, string>();
  private now: () => number;

  constructor(now = Date.now) { this.now = now; }

  async reserve(input: Reservation) {
    if (Date.parse(input.expiresAt) <= this.now()) return null;
    const existing = this.entries.get(input.requestId);
    if (existing) {
      if (existing.reservation.fingerprint !== input.fingerprint || existing.reservation.studentLookupKey !== input.studentLookupKey ||
          existing.state === 'deleting' || Date.parse(existing.expiresAt) <= this.now()) return null;
      if (existing.state === 'pending') existing.touchedAt = this.now();
      return this.record(existing);
    }
    const id = crypto.randomUUID();
    const entry: Entry = {
      id, frame: input.frame, createdAt: new Date(this.now()).toISOString(), expiresAt: input.expiresAt,
      objectKey: `${id}/photo.jpg`, previewKey: `${id}/preview.jpg`, state: 'pending', touchedAt: this.now(), reservation: input,
    };
    this.entries.set(input.requestId, entry);
    return this.record(entry);
  }

  async put(key: string, file: Blob) { this.files.set(key, file); }

  async commit(requestId: string, fingerprint: string) {
    const entry = this.entries.get(requestId);
    if (!entry || entry.reservation.fingerprint !== fingerprint || entry.state === 'deleting' ||
        Date.parse(entry.expiresAt) <= this.now() || !this.files.has(entry.objectKey) || !this.files.has(entry.previewKey)) return null;
    if (entry.state === 'pending') {
      entry.state = 'ready';
      entry.touchedAt = this.now();
    }
    return this.record(entry);
  }

  async lookup(lookupKey: string) {
    return Array.from(this.entries.values())
      .filter((row) => row.reservation.studentLookupKey === lookupKey && row.state === 'ready' && Date.parse(row.expiresAt) > this.now())
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
      .map((row) => this.record(row));
  }

  async get(id: string) {
    const row = Array.from(this.entries.values()).find((entry) => entry.id === id);
    return row ? this.record(row) : null;
  }

  async read(key: string) { return this.files.get(key) ?? null; }

  async consumeLookup(clientKey: string) {
    return this.consumeRate(clientKey, 'global', 40, 600);
  }

  async consumeUpload(clientKey: string) {
    return this.consumeRate(`upload:${clientKey}`, 'upload:global', 15, 120);
  }

  private adminLoginBuckets(clientKey: string) {
    const hour = Math.floor(this.now() / 3600000);
    const day = Math.floor(this.now() / 86400000);
    return [
      { key: `hour:${hour}:${clientKey}`, max: 5, expiresAt: (hour + 1) * 3600000 },
      { key: `day:${day}:global`, max: 12, expiresAt: (day + 1) * 86400000 },
    ];
  }

  async consumeAdminLogin(clientKey: string) {
    for (const bucket of this.adminLoginBuckets(clientKey)) {
      const hits = this.adminAttempts.get(bucket.key)?.hits ?? 0;
      if (hits >= bucket.max) return false;
      this.adminAttempts.set(bucket.key, { hits: hits + 1, expiresAt: bucket.expiresAt });
    }
    return true;
  }

  async openAdminSession(clientKey: string, tokenKey: string, expiresAt: string) {
    this.adminSessions.set(tokenKey, expiresAt);
    for (const bucket of this.adminLoginBuckets(clientKey)) {
      const attempt = this.adminAttempts.get(bucket.key);
      if (attempt && attempt.hits > 1) attempt.hits--;
      else this.adminAttempts.delete(bucket.key);
    }
  }

  async adminSessionExpiry(tokenKey: string) {
    const expiry = this.adminSessions.get(tokenKey);
    return expiry && Date.parse(expiry) > this.now() ? expiry : null;
  }

  async revokeAdminSession(tokenKey: string) { this.adminSessions.delete(tokenKey); }

  async adminPhotos(query: AdminQuery) {
    const rows = Array.from(this.entries.values())
      .filter((row) => row.state === 'ready' && Date.parse(row.expiresAt) > this.now())
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    const counts = { standard: 0, startup: 0 };
    for (const row of rows) counts[row.frame]++;
    const before = query.before;
    const photos = rows.filter((row) => (!query.frame || row.frame === query.frame) &&
      (!before || row.createdAt < before.createdAt || (row.createdAt === before.createdAt && row.id < before.id)))
      .slice(0, query.limit)
      .map((row) => ({ ...this.record(row), requestId: row.reservation.requestId, studentIdCiphertext: row.reservation.studentIdCiphertext }));
    return { photos, counts };
  }

  private consumeRate(clientKey: string, globalKey: string, clientMax: number, globalMax: number) {
    const window = Math.floor(this.now() / 60000);
    const consume = (key: string, max: number) => {
      const id = `${window}:${key}`;
      const hits = this.limits.get(id) ?? 0;
      if (hits >= max) return false;
      this.limits.set(id, hits + 1);
      return true;
    };
    return consume(clientKey, clientMax) && consume(globalKey, globalMax);
  }

  async cleanup() {
    let deleted = 0;
    for (const [requestId, row] of this.entries) {
      const age = this.now() - row.touchedAt;
      if ((row.state === 'ready' && Date.parse(row.expiresAt) <= this.now() && age > 15 * 60000) ||
          (row.state === 'pending' && age > 30 * 60000) || row.state === 'deleting') {
        this.files.delete(row.objectKey);
        this.files.delete(row.previewKey);
        this.entries.delete(requestId);
        deleted++;
      }
    }
    for (const key of this.limits.keys()) {
      if (Number(key.split(':')[0]) < Math.floor(this.now() / 60000) - 60) this.limits.delete(key);
    }
    for (const [key, attempt] of this.adminAttempts) if (attempt.expiresAt <= this.now()) this.adminAttempts.delete(key);
    for (const [key, expiry] of this.adminSessions) if (Date.parse(expiry) <= this.now()) this.adminSessions.delete(key);
    return deleted;
  }

  stats() { return { records: this.entries.size, files: this.files.size }; }

  private record(entry: Entry): PhotoRecord {
    const { id, frame, createdAt, expiresAt, objectKey, previewKey, state } = entry;
    return { id, frame, createdAt, expiresAt, objectKey, previewKey, state };
  }
}
