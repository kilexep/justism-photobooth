import { useCallback, useEffect, useRef } from 'react';
import { siteUrl } from './routes';

type Sound = 'countdown' | 'shutter' | 'button' | 'airhorn';
const sounds: Sound[] = ['countdown', 'shutter', 'button', 'airhorn'];
// Version static WAV URLs when their contents change to refresh browser caches.
const soundUrl = (sound: Sound | 'silence') => siteUrl(`sounds/${sound}.wav?v=3`);

type AudioSession = { type: string };
type WebAudioPlayer = { context: AudioContext; buffers: Partial<Record<Sound, AudioBuffer>> };

function reportAudioError(error: unknown) {
  if (!(error instanceof DOMException && error.name === 'AbortError')) console.warn('Capture audio playback:', error);
}

function resumeAudio(context: AudioContext) {
  try {
    if (context.state !== 'running' && context.state !== 'closed') void context.resume().catch(reportAudioError);
  } catch (error) { reportAudioError(error); }
}

export function useCaptureSounds() {
  const web = useRef<WebAudioPlayer | null>(null);
  const files = useRef<Partial<Record<Sound, Promise<ArrayBuffer | undefined>>>>({});
  const playing = useRef<AudioBufferSourceNode | null>(null);
  const media = useRef<HTMLAudioElement | null>(null);
  const mediaPrimed = useRef(false);
  const preferMedia = useRef(false);
  const savedSession = useRef<{ session: AudioSession; type: string } | null>(null);
  const cue = useRef(0);

  const configurePlayback = useCallback(() => {
    let declared = false;
    try {
      const session = (navigator as Navigator & { audioSession?: AudioSession }).audioSession;
      if (session) {
        savedSession.current ??= { session, type: session.type };
        // iPadOS treats ordinary Web Audio as ambient sound, which obeys
        // silent mode. The playback session uses the media audio route.
        session.type = 'playback';
        declared = session.type === 'playback';
      }
    } catch (error) { reportAudioError(error); }
    const appleTouch = /iPad|iPhone|iPod/i.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    preferMedia.current = appleTouch && !declared;
  }, []);

  const stop = useCallback(() => {
    cue.current++;
    const source = playing.current;
    if (source) {
      playing.current = null;
      source.onended = null;
      try { source.stop(); } catch (error) { reportAudioError(error); }
      try { source.disconnect(); } catch (error) { reportAudioError(error); }
    }
    try { media.current?.pause(); } catch (error) { reportAudioError(error); }
  }, []);

  // Both playback paths are unlocked directly in the Start/instant-shutter
  // click, before fullscreen can consume the user activation.
  const unlock = useCallback(() => {
    configurePlayback();
    try {
      const player = media.current ?? new Audio();
      media.current = player;
      if (!mediaPrimed.current) {
        player.preload = 'auto';
        player.src = soundUrl('silence');
        mediaPrimed.current = true;
        void player.play().catch((error) => {
          if (media.current === player && player.getAttribute('src') === soundUrl('silence')) mediaPrimed.current = false;
          reportAudioError(error);
        });
      }
    } catch (error) { mediaPrimed.current = false; reportAudioError(error); }

    try {
      const Context = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Context) return;
      const created = !web.current || web.current.context.state === 'closed';
      if (created) {
        const player: WebAudioPlayer = { context: new Context(), buffers: {} };
        web.current = player;
        // Decode with the context created by the actual user gesture.
        // OfflineAudioContext is not required to make the sounds available.
        for (const sound of sounds) {
          void files.current[sound]?.then(async (data) => {
            if (!data || web.current !== player) return;
            const buffer = await player.context.decodeAudioData(data.slice(0));
            if (web.current === player) player.buffers[sound] = buffer;
          }).catch(reportAudioError);
        }
      }
      const context = web.current!.context;
      if (created || context.state !== 'running') {
        resumeAudio(context);
        const primer = context.createBufferSource();
        primer.buffer = context.createBuffer(1, Math.ceil(context.sampleRate * .02), context.sampleRate);
        primer.connect(context.destination);
        primer.onended = () => primer.disconnect();
        primer.start();
      }
    } catch (error) { reportAudioError(error); }
  }, [configurePlayback]);

  const playWeb = useCallback((sound: Sound) => {
    const player = web.current;
    const buffer = player?.buffers[sound];
    if (!player || player.context.state !== 'running' || !buffer) return false;
    try {
      const source = player.context.createBufferSource();
      source.buffer = buffer;
      source.connect(player.context.destination);
      source.onended = () => {
        if (playing.current === source) playing.current = null;
        source.disconnect();
      };
      source.start();
      playing.current = source;
      return true;
    } catch (error) { reportAudioError(error); return false; }
  }, []);

  const play = useCallback((sound: Sound) => {
    if (document.hidden) return;
    stop();
    const currentCue = cue.current;
    if (web.current) resumeAudio(web.current.context);
    if (!preferMedia.current && playWeb(sound)) return;

    // Reuse the media element authorized by Start, including on older
    // iPads without AudioSession and if Web Audio is unavailable or suspended.
    const player = media.current;
    if (!player) { playWeb(sound); return; }
    const failed = (error: unknown) => {
      if (cue.current !== currentCue || document.hidden) return;
      mediaPrimed.current = false;
      if (!playWeb(sound)) reportAudioError(error);
    };
    try {
      const url = soundUrl(sound);
      if (player.getAttribute('src') !== url) player.src = url;
      else player.currentTime = 0;
      void player.play().then(() => {
        if (media.current === player) mediaPrimed.current = true;
      }).catch(failed);
    } catch (error) { failed(error); }
  }, [playWeb, stop]);

  useEffect(() => {
    const controller = new AbortController();
    for (const sound of sounds) {
      files.current[sound] = fetch(soundUrl(sound), { signal: controller.signal })
        .then((response) => {
          if (!response.ok) throw new Error(`Could not load ${sound} sound`);
          return response.arrayBuffer();
        })
        .catch((error) => { if (!controller.signal.aborted) reportAudioError(error); return undefined; });
    }
    const visibility = () => {
      if (document.hidden) stop();
      else if (web.current || media.current) {
        configurePlayback();
        if (web.current) resumeAudio(web.current.context);
      }
    };
    document.addEventListener('visibilitychange', visibility);
    return () => {
      controller.abort();
      document.removeEventListener('visibilitychange', visibility);
      stop();
      const player = web.current;
      web.current = null;
      if (player) void player.context.close().catch(reportAudioError);
      const element = media.current;
      media.current = null;
      mediaPrimed.current = false;
      if (element) { element.removeAttribute('src'); element.load(); }
      files.current = {};
      const saved = savedSession.current;
      savedSession.current = null;
      if (saved?.session.type === 'playback') {
        try { saved.session.type = saved.type; } catch (error) { reportAudioError(error); }
      }
    };
  }, [configurePlayback, stop]);

  return { unlock, play, stop };
}

export type CaptureSounds = ReturnType<typeof useCaptureSounds>;
