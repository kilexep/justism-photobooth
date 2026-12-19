import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { normalizeIdentity, photoFilename, type FoundPhoto, type Identity } from '../supabase/functions/_shared/protocol';
import { apiMessage, apiMode, downloadPhoto, findPhotos } from './api';
import { assetUrl, frames } from './frames';
import { emptyIdentity, IdentityFields } from './IdentityFields';
import { Brand, DemoNotice, formatDate, Retention, useEventStatus } from './ui';

export default function Student() {
  const [identity, setIdentity] = useState<Identity>(emptyIdentity);
  const [photos, setPhotos] = useState<FoundPhoto[]>([]);
  const [searched, setSearched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [downloading, setDownloading] = useState<string | null>(null);
  const { status, statusError, retry } = useEventStatus();
  const search = useRef<AbortController | null>(null);
  const download = useRef<AbortController | null>(null);
  const urls = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const results = useRef<HTMLElement>(null);

  function clearDownloadUrls() {
    for (const [url, timer] of urls.current) { clearTimeout(timer); URL.revokeObjectURL(url); }
    urls.current.clear();
  }

  useEffect(() => () => {
    search.current?.abort(); download.current?.abort(); clearDownloadUrls();
  }, []);

  useEffect(() => {
    if (!photos.length) return;
    const expiry = Math.min(...photos.map((photo) => Date.parse(photo.urlExpiresAt)));
    const timer = setTimeout(() => {
      setPhotos([]); setSearched(false); setError('조회 시간이 끝났어요. 학번과 이름으로 다시 찾아 주세요.');
    }, Math.max(0, expiry - Date.now()));
    return () => clearTimeout(timer);
  }, [photos]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const normalized = normalizeIdentity(identity);
    if (!normalized) { setError('학번은 숫자로 입력하고 이름을 확인해 주세요.'); return; }
    search.current?.abort(); download.current?.abort(); clearDownloadUrls();
    const controller = new AbortController(); search.current = controller;
    setIdentity(normalized); setBusy(true); setError(''); setPhotos([]); setSearched(false); setDownloading(null);
    try {
      const matches = await findPhotos(normalized, controller.signal);
      if (controller.signal.aborted) return;
      setPhotos(matches); setSearched(true);
      requestAnimationFrame(() => results.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    } catch (problem) {
      if (!controller.signal.aborted) setError(apiMessage(problem));
    } finally { if (!controller.signal.aborted) setBusy(false); }
  }

  async function save(photo: FoundPhoto) {
    if (downloading) return;
    const controller = new AbortController(); download.current = controller;
    setDownloading(photo.id); setError('');
    try {
      const blob = await downloadPhoto(photo, controller.signal);
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url; link.download = photoFilename(photo.id); link.rel = 'noopener';
      document.body.append(link); link.click(); link.remove();
      const timer = setTimeout(() => { URL.revokeObjectURL(url); urls.current.delete(url); }, 30000);
      urls.current.set(url, timer);
    } catch (problem) {
      if (!controller.signal.aborted) setError(apiMessage(problem));
    } finally { if (!controller.signal.aborted) setDownloading(null); }
  }

  function reset() {
    search.current?.abort(); download.current?.abort(); clearDownloadUrls();
    setIdentity(emptyIdentity); setPhotos([]); setSearched(false); setBusy(false); setError(''); setDownloading(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  return <div className="student-page">
    <header className="student-header"><Brand /></header>
    <DemoNotice />
    <main className="student-main">
      <section className={`student-hero ${searched ? 'has-results' : ''}`}>
        <div className="hero-copy">
          <div className="hero-top"><h1>그날의 네 컷,<br />여기서 만나요<span>.</span></h1><p>축제에서 찍은 사진을 학번과 이름으로 찾고 고화질로 저장하세요.</p></div>
          <form className="lookup-form" onSubmit={submit} autoComplete="off">
            <IdentityFields prefix="lookup" identity={identity} onChange={setIdentity} readOnly={busy} />
            <button className="button primary" disabled={busy || apiMode === 'unconfigured'}>{busy ? '사진 찾는 중…' : '내 사진 찾기'} <span aria-hidden="true">→</span></button>
            {statusError && <p className="notice error" role="alert">{statusError}{apiMode !== 'unconfigured' && <button type="button" className="text-button" onClick={retry}>다시 연결</button>}</p>}
            {error && (!searched || photos.length === 0) && <p className="notice error" role="alert">{error}</p>}
          </form>
          <Retention status={status} />
        </div>
        <div className="hero-film" aria-label="사용할 수 있는 두 가지 Justism 프레임">
          <div className="film-display">
            {frames.map((frame) => <figure key={frame.id} className={`hero-strip ${frame.id}`}><img src={assetUrl(frame.preview)} alt={`${frame.title} 네 컷 프레임`} /><figcaption>{frame.id === 'standard' ? 'STANDARD' : 'STARTUP EDITION'}</figcaption></figure>)}
          </div>
        </div>
      </section>
      {searched && <section className="results-section" ref={results} aria-label="조회한 사진">
        <div className="results-heading"><h2>{photos.length ? `내 사진 ${photos.length}장` : '사진을 찾지 못했어요.'}</h2><button className="text-button" type="button" onClick={reset}>다른 사진 찾기 ↗</button></div>
        {photos.length === 0 && <p className="empty-results" role="status">촬영할 때 등록한 학번과 이름을 확인해 주세요.</p>}
        <div className="result-grid">
          {photos.map((photo) => <article className="result-card" key={photo.id}>
            <div className="result-image"><img src={photo.previewUrl} alt={`${photo.frame === 'standard' ? 'Justism Standard' : 'Startup Edition'} 네 컷 사진`} loading="lazy" referrerPolicy="no-referrer" /></div>
            <div className="result-details"><h3>{photo.frame === 'standard' ? 'Justism Standard' : 'Startup Edition'}</h3><p>{formatDate(photo.createdAt)}</p><button className="button primary" disabled={downloading !== null} onClick={() => void save(photo)}>{downloading === photo.id ? '사진 내려받는 중…' : '고화질 사진 저장'} <span aria-hidden="true">↓</span></button></div>
          </article>)}
        </div>
        {error && photos.length > 0 && <p className="notice error" role="alert">{error}</p>}
      </section>}
      <footer className="student-footer"><p>등록한 학번과 이름이 일치하는 사진을 조회할 수 있습니다. 두 정보를 아는 사람도 사진을 받을 수 있으니 유의해 주세요.</p>{apiMode === 'demo' && <a href="#/booth">운영자 촬영 화면 →</a>}</footer>
    </main>
  </div>;
}
