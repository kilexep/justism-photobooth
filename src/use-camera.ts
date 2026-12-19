import { useCallback, useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';

type Source = { stream: MediaStream; release?: () => void } | { canvas: HTMLCanvasElement; updatedAt: () => number; release: () => void };
type CameraState = 'idle' | 'requesting' | 'active' | 'error';

function testSource(): Source {
  const canvas = document.createElement('canvas');
  canvas.width = 960;
  canvas.height = 720;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('이 브라우저에서는 테스트 영상을 사용할 수 없습니다.');
  let loop = 0;
  let updated = 0;
  const draw = () => {
    context.fillStyle = '#22b9b0'; context.fillRect(0, 0, 480, 720);
    context.fillStyle = '#ec7148'; context.fillRect(480, 0, 480, 720);
    context.fillStyle = '#112f34'; context.fillRect(65, 65, 350, 80);
    context.fillStyle = '#582c22'; context.fillRect(545, 65, 350, 80);
    context.fillStyle = '#fff'; context.font = 'bold 38px sans-serif';
    context.fillText('TEST LEFT', 95, 120); context.fillText('TEST RIGHT', 570, 120);
    context.fillStyle = '#f5dfab';
    const y = 280 + Math.sin(performance.now() / 650) * 28;
    context.fillRect(174, y, 120, 120);
    for (let i = 0; i < 4; i++) context.fillRect(174 + i * 30, y - 55 - i * 8, 23, 60 + i * 8);
    context.fillStyle = '#542a20'; context.beginPath(); context.arc(725, 365, 69, 0, 2 * Math.PI); context.fill();
    updated = performance.now();
    loop = requestAnimationFrame(draw);
  };
  draw();
  const release = () => { cancelAnimationFrame(loop); canvas.width = 0; canvas.height = 0; };
  // Some desktop test engines have canvas drawing but no captureStream API.
  // Feed the same synthetic pixels directly in local demo mode in that case.
  if (typeof canvas.captureStream === 'function') {
    try { return { stream: canvas.captureStream(30), release }; } catch { /* use the canvas directly */ }
  }
  return { canvas, updatedAt: () => updated, release };
}

async function cameraSource(): Promise<Source> {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('카메라를 사용하려면 HTTPS 또는 로컬 주소에서 접속해 주세요.');
  }
  return { stream: await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: 'user' }, width: { ideal: 1920, max: 2560 }, height: { ideal: 1080, max: 1920 } },
  }) };
}

function cameraError(error: unknown) {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError') return '카메라 권한이 꺼져 있습니다. Safari 또는 브라우저 설정에서 카메라를 허용한 후 다시 연결해 주세요.';
    if (error.name === 'NotFoundError') return '사용할 수 있는 카메라를 찾지 못했습니다. 카메라를 확인하고 다시 연결해 주세요.';
    if (error.name === 'NotReadableError') return '다른 앱에서 카메라를 사용 중일 수 있습니다. 카메라를 확인하고 다시 연결해 주세요.';
  }
  return error instanceof Error ? error.message : '카메라를 연결하지 못했습니다. 다시 시도해 주세요.';
}

export function useCamera(videoRef: RefObject<HTMLVideoElement | null>) {
  const [state, setState] = useState<CameraState>('idle');
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const source = useRef<Source | null>(null);
  const generation = useRef(0);
  const lastFrame = useRef(-Infinity);
  const interruption = useRef(0);
  const mounted = useRef(true);

  const canCapture = useCallback(() => {
    const video = videoRef.current;
    const current = source.current;
    if (!current || document.visibilityState !== 'visible') return false;
    if ('canvas' in current) return current.canvas.width > 0 && performance.now() - current.updatedAt() < 1500;
    const track = current.stream.getVideoTracks()[0];
    return !!video && !!track && track.readyState === 'live' && !track.muted && track.enabled &&
      !video.paused && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth > 0 && video.videoHeight > 0 &&
      performance.now() - lastFrame.current < 1500;
  }, [videoRef]);

  const currentImage = useCallback(() => {
    const current = source.current;
    return current && 'canvas' in current ? current.canvas : videoRef.current;
  }, [videoRef]);

  const invalidate = useCallback(() => {
    lastFrame.current = -Infinity;
    interruption.current++;
    if (mounted.current) setReady(false);
  }, []);

  const release = useCallback(() => {
    const current = source.current;
    source.current = null;
    if (current) {
      if ('stream' in current) {
        for (const track of current.stream.getTracks()) {
          track.onended = null; track.onmute = null; track.onunmute = null;
          track.stop();
        }
      }
      current.release?.();
    }
    const video = videoRef.current;
    if (video) { video.pause(); video.srcObject = null; }
    invalidate();
  }, [videoRef, invalidate]);

  const stop = useCallback(() => {
    generation.current++;
    release();
    if (mounted.current) { setState('idle'); setError(''); }
  }, [release]);

  const connect = useCallback(async (demo = false) => {
    const id = ++generation.current;
    release();
    setState('requesting'); setError('');
    try {
      const next = demo ? testSource() : await cameraSource();
      if (!mounted.current || generation.current !== id || !videoRef.current) {
        if ('stream' in next) next.stream.getTracks().forEach((track) => track.stop());
        next.release?.(); return;
      }
      source.current = next;
      if ('canvas' in next) { setState('active'); return; }
      const track = next.stream.getVideoTracks()[0];
      track.onmute = invalidate;
      track.onunmute = invalidate;
      track.onended = () => { invalidate(); setState('error'); setError('카메라 연결이 중단되었습니다. 다시 연결해 주세요.'); };
      const video = videoRef.current;
      video.muted = true;
      video.playsInline = true;
      video.srcObject = next.stream;
      // play() can remain pending when a connected camera provides no frames.
      // Expose the retry control while waiting for real video readiness.
      setState('active');
      await video.play();
    } catch (problem) {
      if (mounted.current && generation.current === id) {
        release(); setState('error'); setError(cameraError(problem));
      }
    }
  }, [videoRef, invalidate, release]);

  useEffect(() => {
    mounted.current = true;
    const video = videoRef.current;
    if (!video) return;
    let callbackId = 0;
    let animationId = 0;
    let previousTime = -1;
    if (typeof video.requestVideoFrameCallback === 'function') {
      const frame = () => {
        if (document.visibilityState === 'visible' && !video.paused) lastFrame.current = performance.now();
        callbackId = video.requestVideoFrameCallback(frame);
      };
      callbackId = video.requestVideoFrameCallback(frame);
    } else {
      const frame = () => {
        if (video.currentTime !== previousTime && document.visibilityState === 'visible' && !video.paused) {
          lastFrame.current = performance.now(); previousTime = video.currentTime;
        }
        animationId = requestAnimationFrame(frame);
      };
      animationId = requestAnimationFrame(frame);
    }
    const visibility = () => {
      invalidate();
      const current = source.current;
      if (document.visibilityState === 'visible' && current && 'stream' in current && current.stream.active) {
        void video.play().catch(() => {
          setState('error'); setError('카메라 영상을 다시 연결해 주세요.');
        });
      }
    };
    const events = ['pause', 'waiting', 'stalled', 'emptied'];
    events.forEach((event) => video.addEventListener(event, invalidate));
    document.addEventListener('visibilitychange', visibility);
    const watch = setInterval(() => setReady(canCapture()), 100);
    return () => {
      mounted.current = false;
      generation.current++;
      if (callbackId) video.cancelVideoFrameCallback(callbackId);
      cancelAnimationFrame(animationId);
      clearInterval(watch);
      events.forEach((event) => video.removeEventListener(event, invalidate));
      document.removeEventListener('visibilitychange', visibility);
      release();
    };
  }, [videoRef, invalidate, canCapture, release]);

  return { state, ready, error, connect, stop, canCapture, currentImage, invalidate, interruption };
}
