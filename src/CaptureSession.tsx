import { useEffect, useRef, useState } from 'react';
import { composePhoto, type Composite } from './composite';
import { captureFrame, drawSlot, loadFrameAssets, releaseShots, type Frame, type FrameAssets } from './frames';
import { useCamera } from './use-camera';

export const SHOT_SECONDS = 13;
const TRANSITION_MS = 650;
type Phase = 'prepare' | 'shooting' | 'transition' | 'compose' | 'compose-error';

function SlotPreview({ assets, index, shot }: { assets: FrameAssets; index: number; shot?: HTMLCanvasElement }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (context) drawSlot(context, assets, index, shot);
  }, [assets, index, shot]);
  return <canvas ref={canvas} width={180} height={145} aria-hidden="true" />;
}

export default function CaptureSession({ frame, demo, onCancel, onFinished }: {
  frame: Frame; demo: boolean; onCancel: () => void; onFinished: (result: Composite) => void;
}) {
  const [assets, setAssets] = useState<FrameAssets | null>(null);
  const [assetError, setAssetError] = useState('');
  const [assetAttempt, setAssetAttempt] = useState(0);
  const [phase, setPhase] = useState<Phase>('prepare');
  const [completed, setCompleted] = useState(0);
  const [remaining, setRemaining] = useState(SHOT_SECONDS);
  const [progress, setProgress] = useState(0);
  const [composeError, setComposeError] = useState('');
  const shots = useRef<HTMLCanvasElement[]>([]);
  const video = useRef<HTMLVideoElement>(null);
  const liveCanvas = useRef<HTMLCanvasElement>(null);
  const camera = useCamera(video);
  const { canCapture, currentImage, invalidate, interruption, stop } = camera;
  const index = phase === 'transition' ? Math.max(0, completed - 1) : Math.min(completed, 3);

  useEffect(() => {
    const controller = new AbortController();
    setAssetError('');
    void loadFrameAssets(frame, controller.signal).then((loaded) => {
      if (!controller.signal.aborted) setAssets(loaded);
    }).catch((error) => { if (!controller.signal.aborted) setAssetError(error.message); });
    return () => controller.abort();
  }, [frame, assetAttempt]);

  useEffect(() => () => releaseShots(shots.current), []);

  useEffect(() => {
    if (!assets) return;
    let id = 0;
    const draw = () => {
      const canvas = liveCanvas.current;
      const context = canvas?.getContext('2d', { alpha: false });
      if (context && (phase === 'prepare' || phase === 'shooting' || phase === 'transition')) {
        const source = phase === 'transition' ? shots.current[index] : canCapture() ? currentImage() ?? undefined : undefined;
        drawSlot(context, assets, index, source);
      }
      id = requestAnimationFrame(draw);
    };
    id = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(id);
  }, [assets, phase, index, canCapture, currentImage]);

  useEffect(() => {
    if (phase !== 'shooting') return;
    let deadline: number | null = null;
    let lastInterruption = interruption.current;
    let captured = false;
    const reset = () => { deadline = null; setRemaining(SHOT_SECONDS); };
    const tick = () => {
      if (captured) return;
      if (!canCapture() || lastInterruption !== interruption.current) {
        lastInterruption = interruption.current; reset(); return;
      }
      const now = performance.now();
      if (deadline === null) deadline = now + SHOT_SECONDS * 1000;
      const seconds = Math.max(0, Math.ceil((deadline - now) / 1000));
      setRemaining(seconds);
      if (now < deadline) return;
      // Re-check readiness at the very instant of capture. A muted, frozen, or
      // hidden camera never creates a blank shot or advances the film.
      const image = currentImage();
      if (!canCapture() || !image) { reset(); return; }
      try {
        const shot = captureFrame(image);
        captured = true;
        shots.current.push(shot);
        setCompleted(shots.current.length);
        setPhase('transition');
      } catch {
        invalidate(); reset();
      }
    };
    document.addEventListener('visibilitychange', reset);
    tick();
    const timer = setInterval(tick, 40);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', reset); };
  }, [phase, canCapture, currentImage, invalidate, interruption]);

  useEffect(() => {
    if (phase !== 'transition') return;
    const timer = setTimeout(() => {
      if (completed === 4) { stop(); setPhase('compose'); }
      else { setRemaining(SHOT_SECONDS); setPhase('shooting'); }
    }, TRANSITION_MS);
    return () => clearTimeout(timer);
  }, [phase, completed, stop]);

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

  return <section className="capture-page booth-content" aria-label="촬영 화면">
    <div className="capture-heading">
      <div><p className="edition-name">{frame.title}</p><h1>{composing ? '네 컷을 만드는 중' : shooting ? `${index + 1}번째 컷` : '촬영 준비'}</h1></div>
      <button type="button" className="text-button" onClick={onCancel}>{composing || shooting ? '촬영 취소' : '프레임 다시 선택'}</button>
    </div>
    <div className={`capture-grid ${composing ? 'is-composing' : ''}`}>
      <div className="camera-column">
        <div className="viewfinder" style={{ aspectRatio: `${frame.slots[0].width} / ${frame.slots[0].height}` }}>
          <video ref={video} muted autoPlay playsInline aria-hidden="true" />
          <canvas ref={liveCanvas} width={960} height={773} data-testid="live-preview" aria-label="프레임이 적용된 카메라 미리보기" />
          {!assets && !composing && <div className="viewfinder-message">{assetError ? '프레임을 불러올 수 없습니다.' : '프레임을 불러오는 중…'}</div>}
          {assets && !composing && !camera.ready && phase !== 'transition' && <div className="viewfinder-message">{paused ? '촬영 일시 정지' : '카메라 미리보기를 준비해 주세요.'}</div>}
          {phase === 'shooting' && !paused && remaining <= 3 && <div className="final-count" aria-hidden="true">{Math.max(1, remaining)}</div>}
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
          {phase === 'prepare' && <>
            {camera.state !== 'active' && <div className="button-row">
              <button className="button secondary" disabled={camera.state === 'requesting'} onClick={() => void camera.connect()}>{camera.state === 'error' ? '카메라 다시 연결' : camera.state === 'requesting' ? '권한 확인 중…' : '카메라 켜기'}</button>
              {demo && <button className="button secondary" disabled={camera.state === 'requesting'} onClick={() => void camera.connect(true)}>테스트 영상 사용</button>}
            </div>}
            {camera.state === 'active' && !camera.ready && <button className="button secondary" onClick={() => void camera.connect()}>카메라 다시 연결</button>}
            <button className="button primary" disabled={!camera.ready || !assets} onClick={() => setPhase('shooting')}>촬영 시작 <span aria-hidden="true">→</span></button>
            <p className="muted-text">한 컷당 13초 · 총 4컷</p>
          </>}
          {shooting && <>
            <div className="timer-line"><span>{paused ? '현재 컷부터 다시 시작합니다.' : phase === 'transition' ? '찰칵! 다음 컷을 준비합니다.' : '포즈를 취해 주세요!'}</span><strong role="timer" data-testid="countdown">{paused ? '13' : phase === 'transition' ? '✓' : remaining}<small>{phase !== 'transition' && '초'}</small></strong></div>
            {paused && <div className="button-row"><button className="button secondary" disabled={camera.state === 'requesting'} onClick={() => void camera.connect()}>카메라 다시 연결</button>{demo && <button className="button secondary" onClick={() => void camera.connect(true)}>테스트 영상 다시 연결</button>}</div>}
          </>}
        </div>}
      </div>
      <aside className="progress-panel" aria-label="네 컷 진행 상황">
        <div className="progress-heading"><span>촬영 진행</span><strong data-testid="shot-count">{completed} / 4</strong></div>
        <ol className="shot-list">
          {frame.slots.map((_, slotIndex) => <li key={slotIndex} className={`${slotIndex < completed ? 'shot-done' : ''} ${slotIndex === index && !composing && slotIndex >= completed ? 'shot-current' : ''}`}>
            <div className="shot-image">{assets && <SlotPreview assets={assets} index={slotIndex} shot={shots.current[slotIndex]} />}</div>
            <div className="shot-caption"><span>0{slotIndex + 1}</span><span>{slotIndex < completed ? '완료' : slotIndex === index && !composing ? '현재 컷' : '대기'}</span></div>
          </li>)}
        </ol>
      </aside>
    </div>
  </section>;
}
