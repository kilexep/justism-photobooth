export const PHOTO_WIDTH = 6192;
export const PHOTO_HEIGHT = 18456;
export const PREVIEW_WIDTH = 516;
export const PREVIEW_HEIGHT = 1538;
export const MAX_PHOTO_BYTES = 40 * 1024 * 1024;
export const MAX_PREVIEW_BYTES = 2 * 1024 * 1024;
export const MAX_IDENTITY_BYTES = 4096;
export const SIGNED_URL_SECONDS = 300;

export type FrameId = 'standard' | 'startup';
export type Identity = { studentId: string; name: string };
export type SavedPhoto = { id: string; createdAt: string; expiresAt: string; frame: FrameId };
export type FoundPhoto = SavedPhoto & { previewUrl: string; downloadUrl: string; urlExpiresAt: string };
export type EventStatus = { expiresAt: string; demo: boolean };

export const isFrameId = (value: unknown): value is FrameId => value === 'standard' || value === 'startup';
export const isUuid = (value: unknown): value is string => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

export function normalizeIdentity(value: unknown): Identity | null {
  if (!value || typeof value !== 'object' || !('studentId' in value) || !('name' in value)) return null;
  if (typeof value.studentId !== 'string' || typeof value.name !== 'string') return null;
  const studentId = value.studentId.normalize('NFC').trim();
  const name = value.name.normalize('NFC').trim();
  if (!/^\d+$/.test(studentId) || !name || /\p{Cc}/u.test(name)) return null;
  if (new TextEncoder().encode(JSON.stringify([studentId, name])).length > MAX_IDENTITY_BYTES) return null;
  return { studentId, name };
}

export function photoFilename(id: string) {
  return `Justism-${id}.jpg`;
}

export const identityMessage = (identity: Identity) => JSON.stringify([identity.studentId, identity.name]);
