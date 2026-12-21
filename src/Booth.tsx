import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { normalizeIdentity, type EventStatus, type Identity } from '../supabase/functions/_shared/protocol';
import { apiMessage, apiMode, savePhoto } from './api';
import CaptureSession from './CaptureSession';
import Celebration from './Celebration';
import type { Composite } from './composite';
import { assetUrl, frames, type Frame } from './frames';
import { emptyIdentity, IdentityFields } from './IdentityFields';
import { navigate, pageUrl, siteUrl } from './routes';
import { Brand, DemoNotice, Retention, useEventStatus } from './ui';
import { useBoothFullscreen } from './use-booth-fullscreen';
import { useCamera } from './use-camera';
import { useCaptureSounds, type CaptureSounds } from './use-capture-sounds';

function ChooseFrame({ onSelect, status, statusError, onRetry }: {
  onSelect: (frame: Frame) => void; status: EventStatus | null; statusError: string; onRetry: () => void;
}) {
  const expired = status && Date.now() >= Date.parse(status.expiresAt);
  return <section className="choose-page booth-content">
    <div className="choose-heading"><h1>프레임을 선택하세요<span>.</span></h1><p>원하는 네 컷을 고르고 촬영을 시작해요.</p></div>
    {statusError && <p className="notice error" role="alert">{statusError} <button className="text-button" onClick={onRetry}>서버 다시 연결</button></p>}
    {!status && !statusError && <p className="muted-text" role="status">저장 서버를 확인하는 중…</p>}
    {expired && <p className="notice error" role="alert">행사 사진 저장 기간이 종료되었습니다.</p>}
    <div className="frame-options">
      {frames.map((frame) => <button className={`frame-option ${frame.id}`} disabled={!status || !!expired} key={frame.id} onClick={() => onSelect(frame)}>
        <span className="frame-option-name">{frame.title}</span>
        <span className="option-art"><img src={assetUrl(frame.preview)} alt={`${frame.title} 전체 프레임`} /></span>
        <span className="frame-select">이 프레임으로 촬영 <span aria-hidden="true">→</span></span>
      </button>)}
    </div>
  </section>;
}

function Review({ frame, result, status, sounds, useKeypad, resumeFullscreen, onRetake, onSaved }: {
  frame: Frame; result: Composite; status: EventStatus | null; sounds: CaptureSounds; useKeypad: boolean; resumeFullscreen: () => void; onRetake: () => void; onSaved: () => void;
}) {
  const [previewUrl, setPreviewUrl] = useState('');
  const [identity, setIdentity] = useState<Identity>(emptyIdentity);
  const [locked, setLocked] = useState<Identity | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [requestId] = useState(() => crypto.randomUUID());
  const active = useRef<AbortController | null>(null);
  const { unlock, play } = sounds;

  useEffect(() => { play('airhorn'); }, [play]);

  useEffect(() => {
    const url = URL.createObjectURL(result.preview);
    setPreviewUrl(url);
    return () => { URL.revokeObjectURL(url); };
  }, [result]);

  useEffect(() => () => active.current?.abort(), []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (active.current) return;
    const normalized = locked ?? normalizeIdentity(identity);
    if (!normalized) { setError('학번은 숫자로 입력해 주세요.'); return; }
    unlock();
    play('button');
    resumeFullscreen();
    setIdentity(normalized); setLocked(normalized); setError(''); setSaving(true);
    const controller = new AbortController(); active.current = controller;
    try {
      await savePhoto(requestId, frame.id, normalized, result, controller.signal);
      if (!controller.signal.aborted) { setIdentity(emptyIdentity); setLocked(null); onSaved(); }
    } catch (problem) {
      if (!controller.signal.aborted) setError(apiMessage(problem));
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  return <section className="review-page booth-content">
    <Celebration />
    <div className="review-film">{previewUrl && <img src={previewUrl} alt="촬영을 마친 Justism 네 컷 사진" data-testid="final-preview" />}</div>
    <div className="review-card">
      <p className="edition-name">{frame.title}</p><h1>촬영 완료!</h1><p>사진을 확인하고 대표 학생의 학번을 입력해 주세요.</p>
      <form onSubmit={submit} autoComplete="off">
        <IdentityFields identity={identity} onChange={setIdentity} readOnly={!!locked || saving} prefix="save" useKeypad={useKeypad} onKeypadOpen={resumeFullscreen} />
        {error && <p className="notice error" role="alert">{error}</p>}
        {locked && error && <p className="retry-hint">현재 사진과 등록 정보를 보관하고 있습니다. 같은 정보로 다시 저장할 수 있어요.</p>}
        <button className="button primary" disabled={saving}>{saving ? '사진 저장 중…' : locked ? '저장 다시 시도' : '사진 저장하기'} <span aria-hidden="true">→</span></button>
        {!locked && <button type="button" className="text-button retake-button" onClick={onRetake}>다시 촬영하기</button>}
      </form>
      <Retention status={status} />
      <p className="review-hint">저장 후 공용 사진 조회 링크에서 등록한 학번으로 받을 수 있습니다.</p>
    </div>
  </section>;
}

export default function Booth() {
  const [frame, setFrame] = useState<Frame | null>(null);
  const [result, setResult] = useState<Composite | null>(null);
  const [done, setDone] = useState(false);
  const { status, statusError, retry } = useEventStatus();
  const fullscreen = useBoothFullscreen();
  const cameraVideo = useRef<HTMLVideoElement>(null);
  const camera = useCamera(cameraVideo, fullscreen.markCameraRequest);
  const sounds = useCaptureSounds();

  useEffect(() => {
    const existing = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    const manifest = existing ?? document.createElement('link');
    manifest.rel = 'manifest';
    manifest.href = siteUrl('booth.webmanifest?v=2');
    if (!existing) document.head.append(manifest);
    return () => manifest.remove();
  }, []);

  const onFinished = useCallback((composite: Composite) => setResult(composite), []);
  const reset = useCallback(() => { setFrame(null); setResult(null); setDone(false); }, []);
  const onSaved = useCallback(() => { setResult(null); setFrame(null); setDone(true); }, []);
  const selectFrame = (selected: Frame) => {
    sounds.unlock();
    sounds.play('button');
    if (camera.state === 'idle') void camera.connect();
    else void camera.resume();
    setFrame(selected);
  };

  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(reset, 4500);
    return () => clearTimeout(timer);
  }, [done, reset]);

  return <div className="booth-page">
    <video className="booth-camera-source" ref={cameraVideo} muted playsInline aria-hidden="true" />
    <header className="booth-header"><Brand booth />
      <div className="booth-header-actions">
        {!frame && !done && <a className="text-button" href={pageUrl('admin')} onClick={navigate}>관리자</a>}
        {fullscreen.supported && <button className="fullscreen-button text-button" aria-label={fullscreen.mode === 'active' ? '전체 화면 종료' : fullscreen.mode === 'paused' ? '전체 화면으로 복귀' : '전체 화면 전환'} aria-pressed={fullscreen.mode === 'active'} onClick={fullscreen.toggle}>⛶</button>}
      </div>
    </header>
    <DemoNotice />
    {done ? <section className="booth-content completion-panel" role="status"><div className="completion-icon" aria-hidden="true">✓</div><h1>사진 저장 완료!</h1><p>등록한 학번으로 언제든 사진을 찾아보세요.</p><button className="button primary" onClick={() => { fullscreen.resume(); reset(); }}>다음 팀 촬영 <span aria-hidden="true">→</span></button></section> :
      !frame ? <ChooseFrame onSelect={selectFrame} status={status} statusError={statusError} onRetry={retry} /> :
      result ? <Review frame={frame} result={result} status={status} sounds={sounds} useKeypad={fullscreen.useKeypad} resumeFullscreen={fullscreen.resume} onRetake={() => { sounds.stop(); void camera.resume(); setResult(null); }} onSaved={onSaved} /> :
      <CaptureSession frame={frame} camera={camera} sounds={sounds} demo={apiMode === 'demo'} resumeFullscreen={fullscreen.resume} onCancel={() => { fullscreen.resume(); reset(); }} onFinished={onFinished} />}
  </div>;
}
