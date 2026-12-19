export const PHOTO_WIDTH = 6192;
export const PHOTO_HEIGHT = 18456;
export const PREVIEW_WIDTH = 516;
export const PREVIEW_HEIGHT = 1538;
export const MAX_PHOTO_BYTES = 40 * 1024 * 1024;
export const MAX_PREVIEW_BYTES = 2 * 1024 * 1024;
export const MAX_IDENTITY_BYTES = 4096;
export const SIGNED_URL_SECONDS = 300;

export type FrameId = 'standard' | 'startup';
export type Identity = { studentId: string };
export type SavedPhoto = { id: string; createdAt: string; expiresAt: string; frame: FrameId };
export type FoundPhoto = SavedPhoto & { previewUrl: string; downloadUrl: string; urlExpiresAt: string };
export type EventStatus = { expiresAt: string; demo: boolean };
export type AdminSession = { token: string; expiresAt: string };
export type AdminFilter = FrameId | 'all';
export type AdminCursor = { createdAt: string; id: string };
export type AdminCounts = Record<FrameId, number>;
export type AdminPhoto = FoundPhoto & { studentId: string | null };
export type AdminGallery = { photos: AdminPhoto[]; counts: AdminCounts; next: AdminCursor | null };

export const isFrameId = (value: unknown): value is FrameId => value === 'standard' || value === 'startup';
export const isUuid = (value: unknown): value is string => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

export function normalizeIdentity(value: unknown): Identity | null {
  if (!value || typeof value !== 'object' || !('studentId' in value) || typeof value.studentId !== 'string') return null;
  const studentId = value.studentId.normalize('NFC').trim();
  if (!/^\d+$/.test(studentId) || studentId.length > MAX_IDENTITY_BYTES) return null;
  return { studentId };
}

export function photoFilename(id: string) {
  return `Justism-${id}.jpg`;
}
