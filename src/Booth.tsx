import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { normalizeIdentity, type EventStatus, type Identity } from '../supabase/functions/_shared/protocol';
import { ApiError, apiMessage, apiMode, checkOperator, connectOperator, disconnectOperator, savePhoto } from './api';
import CaptureSession from './CaptureSession';
import type { Composite } from './composite';
import { assetUrl, frames, type Frame } from './frames';
import { emptyIdentity, IdentityFields } from './IdentityFields';
import { Brand, DemoNotice, Retention, useEventStatus } from './ui';

function OperatorAccess({ onConnected, reauth = false }: { onConnected: () => void; reauth?: boolean }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mode = apiMode;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError('');
    try {
      await connectOperator(email, password);
      setEmail(''); setPassword(''); onConnected();
    } catch (problem) { setPassword(''); setError(apiMessage(problem)); }
    finally { setBusy(false); }
  }

  return <section className={`operator-access ${reauth ? 'inline-access' : 'booth-content'}`}>
    <div className="access-panel">
      <h1>{reauth ? '운영자 기기 다시 연결' : '운영자 촬영 화면'}</h1>
      <p>{mode === 'demo' ? '테스트 기기를 연결하고 촬영을 시작하세요.' : '사전에 등록된 운영자 계정으로 이 기기를 연결해 주세요.'}</p>
      <form onSubmit={submit} autoComplete="off">
        {mode === 'remote' && <div className="identity-fields">
          <label htmlFor="operator-email">운영자 이메일<input id="operator-email" type="email" autoComplete="username" value={email} onChange={(event) => setEmail(event.target.value)} required /></label>
          <label htmlFor="operator-password">운영자 비밀번호<input id="operator-password" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required /></label>
        </div>}
        {mode === 'unconfigured' && <p className="notice error" role="alert">사진 저장 서버가 아직 연결되지 않았습니다.</p>}
        {error && <p className="notice error" role="alert">{error}</p>}
        <button className="button primary" disabled={busy || mode === 'unconfigured'}>{busy ? '연결 중…' : mode === 'demo' ? '테스트 기기 연결' : '운영자 기기 연결'} <span aria-hidden="true">→</span></button>
      </form>
    </div>
  </section>;
}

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
    <p className="choose-tip">iPad를 가로로 두면 더 큰 미리보기로 촬영할 수 있어요.</p>
  </section>;
}

function Review({ frame, result, status, onRetake, onSaved }: {
  frame: Frame; result: Composite; status: EventStatus | null; onRetake: () => void; onSaved: () => void;
}) {
  const [previewUrl, setPreviewUrl] = useState('');
  const [identity, setIdentity] = useState<Identity>(emptyIdentity);
  const [locked, setLocked] = useState<Identity | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [reauth, setReauth] = useState(false);
  const [requestId] = useState(() => crypto.randomUUID());
  const active = useRef<AbortController | null>(null);

  useEffect(() => {
    const url = URL.createObjectURL(result.preview);
    setPreviewUrl(url);
    return () => { URL.revokeObjectURL(url); };
  }, [result]);

  useEffect(() => () => active.current?.abort(), []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (active.current || reauth) return;
    const normalized = locked ?? normalizeIdentity(identity);
    if (!normalized) { setError('학번은 숫자로 입력하고 이름을 확인해 주세요.'); return; }
    setIdentity(normalized); setLocked(normalized); setError(''); setSaving(true);
    const controller = new AbortController(); active.current = controller;
    try {
      await savePhoto(requestId, frame.id, normalized, result, controller.signal);
      if (!controller.signal.aborted) { setIdentity(emptyIdentity); setLocked(null); onSaved(); }
    } catch (problem) {
      if (!controller.signal.aborted) {
        setError(apiMessage(problem));
        if (problem instanceof ApiError && problem.code === 'unauthorized') setReauth(true);
      }
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  return <section className="review-page booth-content">
    <div className="review-film">{previewUrl && <img src={previewUrl} alt="촬영을 마친 Justism 네 컷 사진" data-testid="final-preview" />}</div>
    <div className="review-card">
      <p className="edition-name">{frame.title}</p><h1>촬영 완료!</h1><p>사진을 확인하고 대표 학생의 학번과 이름을 입력해 주세요.</p>
      <form onSubmit={submit} autoComplete="off">
        <IdentityFields identity={identity} onChange={setIdentity} readOnly={!!locked || saving} prefix="save" />
        {error && <p className="notice error" role="alert">{error}</p>}
        {locked && error && <p className="retry-hint">현재 사진과 등록 정보를 보관하고 있습니다. 같은 정보로 다시 저장할 수 있어요.</p>}
        <button className="button primary" disabled={saving || reauth}>{saving ? '사진 저장 중…' : locked ? '저장 다시 시도' : '사진 저장하기'} <span aria-hidden="true">→</span></button>
        {!locked && <button type="button" className="text-button retake-button" onClick={onRetake}>다시 촬영하기</button>}
      </form>
      {reauth && <OperatorAccess reauth onConnected={() => { setReauth(false); setError('기기 연결이 완료되었습니다. 사진 저장을 다시 시도해 주세요.'); }} />}
      <Retention status={status} />
      <p className="review-hint">저장 후 공용 사진 조회 링크에서 등록한 학번과 이름으로 받을 수 있습니다.</p>
    </div>
  </section>;
}

export default function Booth() {
  const [authorized, setAuthorized] = useState(false);
  const [checking, setChecking] = useState(apiMode !== 'unconfigured');
  const [frame, setFrame] = useState<Frame | null>(null);
  const [result, setResult] = useState<Composite | null>(null);
  const [done, setDone] = useState(false);
  const { status, statusError, retry } = useEventStatus();

  useEffect(() => {
    if (apiMode === 'unconfigured') return;
    const controller = new AbortController();
    void checkOperator(controller.signal).then(() => { if (!controller.signal.aborted) setAuthorized(true); })
      .catch(() => {}).finally(() => { if (!controller.signal.aborted) setChecking(false); });
    return () => controller.abort();
  }, []);

  const onFinished = useCallback((composite: Composite) => setResult(composite), []);
  const reset = useCallback(() => { setFrame(null); setResult(null); setDone(false); }, []);
  const onSaved = useCallback(() => { setResult(null); setFrame(null); setDone(true); }, []);

  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(reset, 4500);
    return () => clearTimeout(timer);
  }, [done, reset]);

  return <div className="booth-page">
    <header className="booth-header"><Brand booth />
      <div className="booth-header-actions">
        {authorized && !frame && !done && <button className="text-button" onClick={() => { reset(); setAuthorized(false); void disconnectOperator(); }}>기기 연결 종료</button>}
        {!frame && !done && <a className="text-button" href="#/">학생 조회 화면</a>}
        {document.fullscreenEnabled && authorized && <button className="fullscreen-button text-button" aria-label="전체 화면 전환" onClick={() => { if (document.fullscreenElement) void document.exitFullscreen().catch(() => {}); else void document.documentElement.requestFullscreen().catch(() => {}); }}>⛶</button>}
      </div>
    </header>
    <DemoNotice />
    {checking ? <div className="booth-content loading-panel" role="status">운영자 기기를 확인하는 중…</div> :
      !authorized ? <OperatorAccess onConnected={() => setAuthorized(true)} /> :
      done ? <section className="booth-content completion-panel" role="status"><div className="completion-icon" aria-hidden="true">✓</div><h1>사진 저장 완료!</h1><p>등록한 학번과 이름으로 언제든 사진을 찾아보세요.</p><button className="button primary" onClick={reset}>다음 팀 촬영 <span aria-hidden="true">→</span></button></section> :
      !frame ? <ChooseFrame onSelect={setFrame} status={status} statusError={statusError} onRetry={retry} /> :
      result ? <Review frame={frame} result={result} status={status} onRetake={() => setResult(null)} onSaved={onSaved} /> :
      <CaptureSession frame={frame} demo={apiMode === 'demo'} onCancel={reset} onFinished={onFinished} />}
  </div>;
}
