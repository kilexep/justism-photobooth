import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { AdminCursor, AdminFilter, AdminGallery, AdminPhoto, AdminSession } from '../supabase/functions/_shared/protocol';
import { adminLogin, adminLogout, adminPhotos, ApiError, apiMessage } from './api';
import { frames } from './frames';
import { navigate, pageUrl } from './routes';
import { Brand, formatDate } from './ui';

const emptyGallery: AdminGallery = { photos: [], counts: { standard: 0, startup: 0 }, next: null };
const filters: { id: AdminFilter; title: string }[] = [
  { id: 'all', title: '전체' },
  ...frames.map((frame) => ({ id: frame.id, title: frame.title })),
];

function AdminLogin({ message, onLogin }: { message: string; onLogin: (session: AdminSession) => void }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(message);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (active.current || !password) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true); setError('');
    try {
      const session = await adminLogin(password, controller.signal);
      if (!controller.signal.aborted) { setPassword(''); onLogin(session); }
    } catch (problem) {
      if (!controller.signal.aborted) { setError(apiMessage(problem)); setPassword(''); }
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <main className="admin-login">
    <section className="admin-login-card">
      <h1>관리자 페이지</h1>
      <form className="identity-fields" onSubmit={submit}>
        <label htmlFor="admin-password">비밀번호
          <input id="admin-password" type="password" inputMode="numeric" autoComplete="current-password"
            placeholder="관리자 비밀번호" required maxLength={128} value={password} onChange={(event) => setPassword(event.target.value)} disabled={busy} />
        </label>
        {error && <p className="notice error" role="alert">{error}</p>}
        <button className="button primary" disabled={busy || !password}>{busy ? '확인 중…' : '관리자 로그인'} <span aria-hidden="true">→</span></button>
      </form>
    </section>
  </main>;
}

function PhotoCard({ photo }: { photo: AdminPhoto }) {
  const title = frames.find((frame) => frame.id === photo.frame)?.title;
  const student = photo.studentId ?? '확인 불가';
  return <article className="admin-photo-card">
    <a className="admin-photo-image" href={photo.previewUrl} target="_blank" rel="noopener noreferrer" aria-label={`학번 ${student} 사진 크게 보기`}>
      <img src={photo.previewUrl} loading="lazy" referrerPolicy="no-referrer" alt={`${title} 네 컷 사진`} />
    </a>
    <div className="admin-photo-details">
      <p className="admin-student-number"><span>학번</span><strong>{student}</strong></p>
      <p>{title}</p>
      <time dateTime={photo.createdAt}>{formatDate(photo.createdAt)}</time>
    </div>
  </article>;
}

function Gallery({ session, onExpired }: { session: AdminSession; onExpired: () => void }) {
  const [filter, setFilter] = useState<AdminFilter>('all');
  const [gallery, setGallery] = useState(emptyGallery);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);

  const load = useCallback(async (frame: AdminFilter, before: AdminCursor | null) => {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setBusy(true); setError('');
    if (!before) setGallery((current) => ({ ...current, photos: [], next: null }));
    try {
      const result = await adminPhotos(session.token, frame, before, controller.signal);
      if (!controller.signal.aborted) setGallery((current) => before ? { ...result, photos: [...current.photos, ...result.photos] } : result);
    } catch (problem) {
      if (controller.signal.aborted) return;
      if (problem instanceof ApiError && problem.code === 'admin_unauthorized') onExpired();
      else setError(apiMessage(problem));
    } finally {
      if (active.current === controller) {
        active.current = null;
        if (!controller.signal.aborted) setBusy(false);
      }
    }
  }, [session.token, onExpired]);

  useEffect(() => {
    void load(filter, null);
    return () => active.current?.abort();
  }, [filter, load]);

  // Renew the short-lived preview URLs while a gallery is left open.
  useEffect(() => {
    if (busy || !gallery.photos.length || Date.parse(session.expiresAt) - Date.now() < 15000) return;
    const earliest = Math.min(...gallery.photos.map((photo) => Date.parse(photo.urlExpiresAt)));
    const timer = setTimeout(() => { void load(filter, null); }, Math.max(1000, earliest - Date.now() - 5000));
    return () => clearTimeout(timer);
  }, [gallery.photos, busy, filter, session.expiresAt, load]);

  function selectFilter(value: AdminFilter) {
    if (value === filter) return;
    setGallery((current) => ({ ...current, photos: [], next: null }));
    setBusy(true);
    setFilter(value);
  }

  const total = gallery.counts.standard + gallery.counts.startup;
  const count = filter === 'all' ? total : gallery.counts[filter];
  return <main className="admin-gallery">
    <div className="admin-gallery-heading">
      <div><h1>저장된 사진</h1><p>전체 {total}장</p></div>
      <button type="button" className="button secondary" disabled={busy} onClick={() => void load(filter, null)}>새로고침</button>
    </div>
    <div className="admin-filters" role="group" aria-label="프레임별 사진">
      {filters.map((item) => <button key={item.id} type="button" className="admin-filter" aria-pressed={filter === item.id} onClick={() => selectFilter(item.id)}>
        {item.title} <span>{item.id === 'all' ? total : gallery.counts[item.id]}장</span>
      </button>)}
    </div>
    <div className="admin-gallery-status" aria-live="polite">{busy && !gallery.photos.length ? '사진을 불러오는 중…' : `${count}장 중 ${gallery.photos.length}장 표시`}</div>
    {error && <p className="notice error" role="alert">{error} <button type="button" className="text-button" onClick={() => void load(filter, null)}>다시 불러오기</button></p>}
    {!busy && !error && !gallery.photos.length && <p className="admin-empty">저장된 사진이 없습니다.</p>}
    <div className="admin-photo-grid">{gallery.photos.map((photo) => <PhotoCard key={photo.id} photo={photo} />)}</div>
    {gallery.next && <button className="button secondary admin-more" disabled={busy} onClick={() => void load(filter, gallery.next)}>{busy ? '불러오는 중…' : '사진 더 보기'}</button>}
  </main>;
}

export default function Admin() {
  const [session, setSession] = useState<AdminSession | null>(null);
  const [message, setMessage] = useState('');
  const current = useRef<AdminSession | null>(null);

  const endSession = useCallback((reason = '') => {
    const previous = current.current;
    current.current = null;
    setSession(null); setMessage(reason);
    if (previous) void adminLogout(previous.token).catch(() => {});
  }, []);
  const expired = useCallback(() => endSession('로그인 시간이 끝났습니다. 다시 로그인해 주세요.'), [endSession]);
  const login = (next: AdminSession) => { current.current = next; setSession(next); setMessage(''); };

  useEffect(() => {
    if (!session) return;
    const timer = setTimeout(expired, Math.max(0, Date.parse(session.expiresAt) - Date.now()));
    return () => clearTimeout(timer);
  }, [session, expired]);
  useEffect(() => () => {
    if (current.current) void adminLogout(current.current.token).catch(() => {});
    current.current = null;
  }, []);

  return <div className="booth-page admin-page">
    <header className="booth-header">
      <Brand booth />
      <div className="booth-header-actions">
        <a className="text-button" href={pageUrl('booth')} onClick={navigate}>촬영 화면</a>
        {session && <button type="button" className="text-button" onClick={() => endSession()}>로그아웃</button>}
      </div>
    </header>
    {session ? <Gallery session={session} onExpired={expired} /> : <AdminLogin message={message} onLogin={login} />}
  </div>;
}
