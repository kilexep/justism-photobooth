import { useCallback, useEffect, useRef, useState } from 'react';
import { currentRoute } from './routes';

type SafariDocument = Document & {
  webkitFullscreenEnabled?: boolean;
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => void | Promise<void>;
};
type SafariElement = HTMLElement & { webkitRequestFullscreen?: () => void | Promise<void> };
type FullscreenMode = 'off' | 'active' | 'paused';

function fullscreenElement() {
  return document.fullscreenElement ?? (document as SafariDocument).webkitFullscreenElement ?? null;
}

function editable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return !target.readOnly && !target.disabled;
  if (target.isContentEditable) return true;
  const label = target.closest('label');
  return !!label?.control && label.control !== target && editable(label.control);
}

function exitNativeFullscreen() {
  if (document.fullscreenElement) return document.exitFullscreen();
  return Promise.resolve((document as SafariDocument).webkitExitFullscreen?.());
}

export function useBoothFullscreen() {
  const [standalone] = useState(() => (navigator as Navigator & { standalone?: boolean }).standalone === true ||
    matchMedia('(display-mode: standalone)').matches || (matchMedia('(display-mode: fullscreen)').matches && !fullscreenElement()));
  const [mode, setMode] = useState<FullscreenMode>(() => fullscreenElement() ? 'active' : 'off');
  const desired = useRef(mode === 'active');
  const requesting = useRef(false);
  const cameraRequesting = useRef(false);
  const lastInput = useRef(-Infinity);
  const lastInterruption = useRef(-Infinity);
  const mounted = useRef(true);
  const supported = !standalone && !!(document.fullscreenEnabled || (document as SafariDocument).webkitFullscreenEnabled);
  const appleTouch = /iPad|iPhone|iPod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  const enter = useCallback((resume: boolean) => {
    if (!supported || requesting.current || fullscreenElement()) return;
    const root = document.documentElement as SafariElement;
    const focused = document.activeElement;
    if (editable(focused) && focused instanceof HTMLElement) focused.blur();
    desired.current = true;
    requesting.current = true;
    const failed = () => {
      if (!mounted.current || fullscreenElement()) return;
      desired.current = resume;
      setMode(resume ? 'paused' : 'off');
    };
    try {
      const result = document.fullscreenEnabled ? root.requestFullscreen() : root.webkitRequestFullscreen?.();
      void Promise.resolve(result).catch(failed).finally(() => { requesting.current = false; });
    } catch {
      requesting.current = false;
      failed();
    }
  }, [supported]);

  useEffect(() => {
    mounted.current = true;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    const input = (event: Event) => { if (editable(event.target)) lastInput.current = performance.now(); };
    const interrupted = () => { lastInterruption.current = performance.now(); };
    const visibility = () => { if (document.hidden) interrupted(); };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      desired.current = false;
      if (!fullscreenElement()) setMode('off');
    };
    const recoverableExit = () => {
      const now = performance.now();
      // WebKit can dismiss native fullscreen while focusing a text field or
      // presenting a camera prompt. Re-entry must wait for a user gesture.
      return editable(document.activeElement) || now - lastInput.current < 1500 ||
        cameraRequesting.current || document.hidden || now - lastInterruption.current < 1500;
    };
    const settleExit = () => {
      if (fullscreenElement()) return;
      if (desired.current && recoverableExit()) setMode('paused');
      else { desired.current = false; setMode('off'); }
    };
    const change = () => {
      clearTimeout(settleTimer);
      if (fullscreenElement()) { desired.current = true; setMode('active'); return; }
      if (!desired.current || recoverableExit()) settleExit();
      else settleTimer = setTimeout(settleExit, 100);
    };
    document.addEventListener('pointerdown', input, true);
    document.addEventListener('focusin', input, true);
    document.addEventListener('fullscreenchange', change);
    document.addEventListener('webkitfullscreenchange', change);
    document.addEventListener('visibilitychange', visibility);
    document.addEventListener('keydown', escape, true);
    window.addEventListener('orientationchange', interrupted);
    return () => {
      mounted.current = false;
      clearTimeout(settleTimer);
      document.removeEventListener('pointerdown', input, true);
      document.removeEventListener('focusin', input, true);
      document.removeEventListener('fullscreenchange', change);
      document.removeEventListener('webkitfullscreenchange', change);
      document.removeEventListener('visibilitychange', visibility);
      document.removeEventListener('keydown', escape, true);
      window.removeEventListener('orientationchange', interrupted);
      if (currentRoute() !== 'booth' && fullscreenElement() === document.documentElement) {
        void exitNativeFullscreen().catch(() => {});
      }
    };
  }, []);

  const toggle = useCallback(() => {
    if (fullscreenElement()) {
      desired.current = false;
      void exitNativeFullscreen().catch(() => { desired.current = true; });
    } else enter(desired.current);
  }, [enter]);

  const resume = useCallback(() => {
    if (desired.current && !fullscreenElement()) enter(true);
  }, [enter]);

  const markCameraRequest = useCallback((pending: boolean) => {
    if (pending || cameraRequesting.current) lastInterruption.current = performance.now();
    cameraRequesting.current = pending;
  }, []);

  return { supported, mode, toggle, resume, markCameraRequest, useKeypad: appleTouch && mode !== 'off' && !standalone };
}
