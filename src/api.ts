import type { SupabaseClient } from '@supabase/supabase-js';
import type { Composite } from './composite';
import { isFrameId, isUuid, type EventStatus, type FoundPhoto, type FrameId, type Identity, type SavedPhoto } from '../supabase/functions/_shared/protocol';

const projectUrl = import.meta.env.VITE_SUPABASE_URL?.trim() ?? '';
const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() ?? '';
const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
const localDemo = loopback && (import.meta.env.VITE_API_MODE === 'mock' || (import.meta.env.DEV && !projectUrl && !publishableKey));
export const apiMode = localDemo ? 'demo' : projectUrl && publishableKey ? 'remote' : 'unconfigured';
const endpoint = localDemo ? '/api/mock' : `${projectUrl.replace(/\/$/, '')}/functions/v1/justism`;
let authClient: Promise<SupabaseClient> | null = null;
function getAuthClient() {
  if (apiMode !== 'remote') return null;
  authClient ??= import('@supabase/supabase-js').then(({ createClient }) => createClient(projectUrl, publishableKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storage: window.sessionStorage },
  }));
  return authClient;
}
const demoSessionKey = 'justism-demo-operator';

export class ApiError extends Error {
  code: string;
  constructor(code: string) { super(code); this.code = code; }
}

export function apiMessage(error: unknown) {
  const code = error instanceof ApiError ? error.code : 'network';
  const messages: Record<string, string> = {
    unconfigured: '사진 저장 서버가 아직 연결되지 않았습니다.',
    network: '네트워크 연결을 확인하고 다시 시도해 주세요.',
    unavailable: '서버 응답을 받지 못했습니다. 잠시 후 다시 시도해 주세요.',
    rate_limited: '잠시 후 다시 시도해 주세요.',
    unauthorized: '운영자 기기를 다시 연결해 주세요.',
    bad_input: '입력 정보를 확인해 주세요.',
    bad_image: '사진 파일을 확인하지 못했습니다.',
    too_large: '사진 용량이 너무 큽니다. 운영자에게 알려 주세요.',
    expired: '사진 저장 및 조회 기간이 종료되었습니다.',
    conflict: '저장 요청을 확인할 수 없습니다. 운영자에게 알려 주세요.',
    not_found: '사진 링크가 만료되었습니다. 다시 조회해 주세요.',
  };
  return messages[code] ?? messages.unavailable;
}

async function fetchWithTimeout<T>(url: string, init: RequestInit, read: (response: Response) => Promise<T>, signal?: AbortSignal, timeout = 25000) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, timeout);
  try {
    const response = await fetch(url, {
      ...init, signal: controller.signal, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
    });
    return await read(response);
  } catch (error) {
    if (signal?.aborted || error instanceof ApiError) throw error;
    throw new ApiError('network');
  } finally {
    clearTimeout(timer); signal?.removeEventListener('abort', abort);
  }
}

async function json<T>(action: string, init: RequestInit = {}, signal?: AbortSignal, timeout?: number): Promise<T> {
  if (apiMode === 'unconfigured') throw new ApiError('unconfigured');
  const headers = new Headers(init.headers);
  if (apiMode === 'remote') headers.set('apikey', publishableKey);
  return fetchWithTimeout(`${endpoint}/${action}`, { ...init, headers }, async (response) => {
    let result;
    try { result = await response.json(); } catch { throw new ApiError(response.status === 401 ? 'unauthorized' : 'unavailable'); }
    if (!response.ok) throw new ApiError(result?.error ?? (response.status === 401 ? 'unauthorized' : 'unavailable'));
    return result as T;
  }, signal, timeout);
}

export async function eventStatus(signal?: AbortSignal) {
  const status = await json<EventStatus>('status', {}, signal);
  if (!Number.isFinite(Date.parse(status?.expiresAt)) || typeof status.demo !== 'boolean') throw new ApiError('unavailable');
  return status;
}

async function operatorToken() {
  const supabase = await getAuthClient();
  if (supabase) {
    const { data, error } = await supabase.auth.getSession();
    if (!error && data.session?.access_token) return data.session.access_token;
  } else if (localDemo) {
    const token = sessionStorage.getItem(demoSessionKey);
    if (token) return token;
  }
  throw new ApiError('unauthorized');
}

const authorization = (token: string) => ({ Authorization: `Bearer ${token}` });

export async function checkOperator(signal?: AbortSignal) {
  const token = await operatorToken();
  const result = await json<{ authorized: boolean }>('operator', { method: 'POST', headers: authorization(token) }, signal);
  if (result.authorized !== true) throw new ApiError('unauthorized');
}

export async function connectOperator(email?: string, password?: string) {
  const supabase = await getAuthClient();
  if (localDemo) {
    const { token } = await json<{ token: string }>('session', { method: 'POST' });
    sessionStorage.setItem(demoSessionKey, token);
  } else if (supabase && email && password) {
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw new ApiError('unauthorized');
  } else {
    throw new ApiError('unconfigured');
  }
  try { await checkOperator(); }
  catch (error) { await disconnectOperator(); throw error; }
}

export async function disconnectOperator() {
  const supabase = await getAuthClient();
  if (supabase) await supabase.auth.signOut({ scope: 'local' });
  if (localDemo) {
    const token = sessionStorage.getItem(demoSessionKey);
    sessionStorage.removeItem(demoSessionKey);
    if (token) {
      void fetch(`${endpoint}/session/end`, { method: 'POST', headers: authorization(token), cache: 'no-store' }).catch(() => {});
    }
  }
}

export async function savePhoto(requestId: string, frame: FrameId, identity: Identity, result: Composite, signal?: AbortSignal) {
  const token = await operatorToken();
  const form = new FormData();
  form.set('requestId', requestId);
  form.set('frame', frame);
  form.set('studentId', identity.studentId);
  form.set('name', identity.name);
  form.set('photo', result.photo, 'photo.jpg');
  form.set('preview', result.preview, 'preview.jpg');
  const saved = await json<SavedPhoto>('save', { method: 'POST', headers: authorization(token), body: form }, signal, 120000);
  if (!isUuid(saved?.id) || saved.frame !== frame || !Number.isFinite(Date.parse(saved.expiresAt))) throw new ApiError('unavailable');
  return saved;
}

export async function findPhotos(identity: Identity, signal?: AbortSignal) {
  const result = await json<{ photos: FoundPhoto[] }>('lookup', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(identity),
  }, signal);
  if (!Array.isArray(result.photos) || result.photos.some((photo) => !isUuid(photo.id) || !isFrameId(photo.frame))) throw new ApiError('unavailable');
  return result.photos;
}

export async function downloadPhoto(photo: FoundPhoto, signal: AbortSignal) {
  if (Date.now() >= Date.parse(photo.urlExpiresAt)) throw new ApiError('not_found');
  return fetchWithTimeout(photo.downloadUrl, {}, async (response) => {
    if (!response.ok) throw new ApiError(response.status === 404 ? 'not_found' : 'unavailable');
    const blob = await response.blob();
    if (blob.type !== 'image/jpeg' || blob.size === 0) throw new ApiError('unavailable');
    return blob;
  }, signal, 120000);
}
