import { useCallback, useEffect, useRef, useState } from 'react';
import { composePhoto, type Composite } from './composite';
import { captureFrame, drawCameraPreview, drawSlot, loadFrameAssets, releaseShots, type Frame, type FrameAssets } from './frames';
import type { CameraController } from './use-camera';
import type { CaptureSounds } from './use-capture-sounds';

export const SHOT_SECONDS = 10;
const FINAL_COUNT_SECONDS = 5;
const TRANSITION_MS = 650;
type Phase = 'prepare' | 'shooting' | 'transition' | 'compose' | 'compose-error';

function SlotPreview({ assets, index, shot }: { assets: FrameAssets; index: number; shot?: HTMLCanvasElement }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (context) drawSlot(context, assets, index, shot);
  }, [assets, index, shot]);
  return <canvas ref={canvas} width={540} height={435} aria-hidden="true" />;
}

export default function CaptureSession({ frame, camera, sounds, demo, resumeFullscreen, onCancel, onFinished }: {
  frame: Frame; camera: CameraController; sounds: CaptureSounds; demo: boolean; resumeFullscreen: () => void; onCancel: () => void; onFinished: (result: Composite) => void;
}) {
  const [assets, setAssets] = useState<FrameAssets | null>(null);
  const [assetError, setAssetError] = useState('');
  const [assetAttempt, setAssetAttempt] = useState(0);
  const [phase, setPhase] = useState<Phase>('prepare');
  const [completed, setCompleted] = useState(0);
  const [remaining, setRemaining] = useState(SHOT_SECONDS);
  const [progress, setProgress] = useState(0);
  const [composeError, setComposeError] = useState('');
  const [cameraStalled, setCameraStalled] = useState(false);
  const shots = useRef<HTMLCanvasElement[]>([]);
  const liveCanvas = useRef<HTMLCanvasElement>(null);
  const { canCapture, currentImage, invalidate, interruption, connect } = camera;
  const { unlock, play, stop } = sounds;
  const index = phase === 'transition' ? Math.max(0, completed - 1) : Math.min(completed, 3);
  const ratio = frame.slots[0].width / frame.slots[0].height;

  useEffect(() => {
    setCameraStalled(false);
    if (camera.state !== 'active' || camera.ready) return;
    const timer = setTimeout(() => setCameraStalled(true), 5000);
    return () => clearTimeout(timer);
  }, [camera.state, camera.ready]);

  useEffect(() => {
    const controller = new AbortController();
    setAssetError('');
    void loadFrameAssets(frame, controller.signal).then((loaded) => {
      if (!controller.signal.aborted) setAssets(loaded);
    }).catch((error) => { if (!controller.signal.aborted) setAssetError(error.message); });
    return () => controller.abort();
  }, [frame, assetAttempt]);

  useEffect(() => () => { stop(); releaseShots(shots.current); }, [stop]);

  useEffect(() => {
    if (phase !== 'prepare' && phase !== 'shooting' && phase !== 'transition') return;
    let id = 0;
    const draw = () => {
      const canvas = liveCanvas.current;
      const context = canvas?.getContext('2d', { alpha: false });
      if (context) {
        const source = phase === 'transition' ? shots.current[index] : canCapture() ? currentImage() ?? undefined : undefined;
        if (phase === 'prepare') drawCameraPreview(context, ratio, source);
        else if (assets) drawSlot(context, assets, index, source);
      }
      id = requestAnimationFrame(draw);
    };
    id = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(id);
  }, [assets, phase, index, ratio, canCapture, currentImage]);

  const takeShot = useCallback(() => {
    if (phase !== 'shooting' || !assets || completed >= 4 || shots.current.length !== completed || !canCapture()) return false;
    const image = currentImage();
    if (!image || !canCapture()) return false;
    // Both countdown and manual shutter share the synchronous shot-count
    // guard, so a tap at zero cannot capture the same slot twice.
    try {
      shots.current.push(captureFrame(image));
      play('shutter');
      setCompleted(shots.current.length);
      setPhase('transition');
      return true;
    } catch {
      invalidate();
      return false;
    }
  }, [phase, assets, completed, canCapture, currentImage, invalidate, play]);

  useEffect(() => {
    if (phase !== 'shooting') return;
    let deadline: number | null = null;
    let lastCue: number | null = null;
    let lastInterruption = interruption.current;
    const reset = () => {
      if (deadline !== null) stop();
      deadline = null;
      lastCue = null;
      setRemaining(SHOT_SECONDS);
    };
    const tick = () => {
      if (shots.current.length !== completed) return;
      if (!canCapture() || lastInterruption !== interruption.current) {
        lastInterruption = interruption.current; reset(); return;
      }
      const now = performance.now();
      if (deadline === null) deadline = now + SHOT_SECONDS * 1000;
      const seconds = Math.max(0, Math.ceil((deadline - now) / 1000));
      setRemaining(seconds);
      if (seconds >= 1 && seconds <= FINAL_COUNT_SECONDS && seconds !== lastCue) {
        lastCue = seconds;
        play('countdown');
      }
      if (now < deadline) return;
      if (!takeShot()) reset();
    };
    document.addEventListener('visibilitychange', reset);
    tick();
    const timer = setInterval(tick, 40);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', reset); };
  }, [phase, completed, canCapture, interruption, takeShot, play, stop]);

  useEffect(() => {
    if (phase !== 'transition') return;
    const timer = setTimeout(() => {
      if (completed === 4) setPhase('compose');
      else { setRemaining(SHOT_SECONDS); setPhase('shooting'); }
    }, TRANSITION_MS);
    return () => clearTimeout(timer);
  }, [phase, completed]);

  useEffect(() => {
    if (phase !== 'compose' || !assets) return;
    const controller = new AbortController();
    setProgress(0); setComposeError('');
    void composePhoto(assets, shots.current, controller.signal, (value) => {
      if (!controller.signal.aborted) setProgress(value);
    }).then((result) => {
      if (!controller.signal.aborted) { releaseShots(shots.current); onFinished(result); }
    }).catch((error) => {
      if (!controller.signal.aborted) { setComposeError(error.message); setPhase('compose-error'); }
    });
    return () => controller.abort();
  }, [phase, assets, onFinished]);

  const shooting = phase === 'shooting' || phase === 'transition';
  const composing = phase === 'compose' || phase === 'compose-error';
  const paused = phase === 'shooting' && !camera.ready;
  const canShoot = camera.ready && !!assets;
  const reconnect = camera.state === 'error' || (camera.state === 'active' && !camera.ready && (paused || cameraStalled));

  return <section className="capture-page booth-content" aria-label="촬영 화면">
    <div className="capture-heading">
      <div><p className="edition-name">{frame.title}</p><h1>{composing ? '네 컷을 만드는 중' : shooting ? `${index + 1}번째 컷` : '촬영 준비'}</h1></div>
      <button type="button" className="text-button" onClick={onCancel}>{composing || shooting ? '촬영 취소' : '프레임 다시 선택'}</button>
    </div>
    <div className={`capture-grid ${composing ? 'is-composing' : ''}`}>
      <div className="camera-column">
        <div className="viewfinder" style={{ aspectRatio: `${frame.slots[0].width} / ${frame.slots[0].height}` }}>
          <canvas ref={liveCanvas} width={960} height={773} data-testid="live-preview" aria-label={phase === 'prepare' ? '카메라 미리보기' : '프레임이 적용된 카메라 미리보기'} />
          {!assets && !composing && <div className="viewfinder-message">{assetError ? '프레임을 불러올 수 없습니다.' : '프레임을 불러오는 중…'}</div>}
          {paused && <div className="viewfinder-message">촬영 일시 정지</div>}
          {phase === 'shooting' && !paused && remaining >= 1 && remaining <= FINAL_COUNT_SECONDS && <div className="final-count" aria-hidden="true">{remaining}</div>}
          {phase === 'transition' && <div className="shutter-flash" data-testid="shutter" aria-label="촬영 완료" />}
          {composing && <div className="compose-overlay" role="status">
            <span className="compose-percent">{Math.round(progress * 100)}<small>%</small></span>
            <progress value={progress} max={1} aria-label="사진 합성 진행률" />
            <p>{phase === 'compose-error' ? '사진 합성을 완료하지 못했습니다.' : '고화질 사진을 합성하고 있어요.'}</p>
            {composeError && <p className="error-text">{composeError}</p>}
            {phase === 'compose-error' && <button className="button primary" onClick={() => setPhase('compose')}>합성 다시 시도</button>}
          </div>}
          {!composing && <span className="viewfinder-label">{camera.ready ? <><i /> LIVE</> : 'CAMERA'}</span>}
        </div>
        {!composing && <div className="capture-controls">
          {assetError && <div className="notice error" role="alert">{assetError}<button className="text-button" onClick={() => setAssetAttempt((value) => value + 1)}>프레임 다시 불러오기</button></div>}
          {camera.error && <p className="notice error" role="alert">{camera.error}</p>}
          {reconnect && <div className="button-row">
            <button className="button secondary" type="button" onClick={() => void connect()}>카메라 다시 연결</button>
            {demo && <button className="button secondary" type="button" onClick={() => void connect(true)}>테스트 영상 사용</button>}
          </div>}
          {phase === 'prepare' && <button className="button primary" type="button" disabled={!canShoot} onClick={() => { unlock(); play('button'); resumeFullscreen(); setPhase('shooting'); }}>촬영 시작 <span aria-hidden="true">→</span></button>}
          {shooting && <div className="timer-line"><span>{paused ? '현재 컷부터 다시 시작합니다.' : phase === 'transition' ? '찰칵! 다음 컷을 준비합니다.' : '포즈를 취해 주세요!'}</span><strong role="timer" data-testid="countdown">{paused ? SHOT_SECONDS : phase === 'transition' ? '✓' : remaining}<small>{phase !== 'transition' && '초'}</small></strong></div>}
          {shooting && <button className="button secondary immediate-shutter" type="button" disabled={!canShoot || phase !== 'shooting'} onClick={() => { unlock(); if (takeShot()) resumeFullscreen(); }}>즉시 촬영</button>}
        </div>}
      </div>
      <aside className="progress-panel" aria-label="네 컷 진행 상황">
        <div className="progress-heading"><span>촬영 진행</span><strong data-testid="shot-count">{completed} / 4</strong></div>
        <ol className="shot-list">
          {frame.slots.map((_, slotIndex) => <li key={slotIndex} className={`${slotIndex < completed ? 'shot-done' : ''} ${slotIndex === index && phase === 'shooting' ? 'shot-current' : ''}`}>
            <div className="shot-image">{assets && <SlotPreview assets={assets} index={slotIndex} shot={shots.current[slotIndex]} />}</div>
            <div className="shot-caption"><span>0{slotIndex + 1}</span><span>{slotIndex < completed ? '완료' : slotIndex === index && phase === 'shooting' ? '현재 컷' : '대기'}</span></div>
          </li>)}
        </ol>
      </aside>
    </div>
  </section>;
}
