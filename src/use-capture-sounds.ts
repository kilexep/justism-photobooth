import { useCallback, useEffect, useRef } from 'react';

type Sound = 'countdown' | 'shutter';
const sounds: Sound[] = ['countdown', 'shutter'];

export function useCaptureSounds() {
  const audio = useRef<AudioContext | null>(null);
  const buffers = useRef<Partial<Record<Sound, AudioBuffer>>>({});
  const playing = useRef<AudioBufferSourceNode | null>(null);

  const stop = useCallback(() => {
    const source = playing.current;
    if (!source) return;
    playing.current = null;
    source.onended = null;
    source.stop();
    source.disconnect();
  }, []);

  // Call from a button click before requesting fullscreen, to satisfy
  // Safari's user-activation requirement for audible playback.
  const unlock = useCallback(() => {
    try {
      const context = audio.current ?? new AudioContext();
      audio.current = context;
      if (context.state !== 'running') void context.resume().catch(() => {});
    } catch { /* Camera operation remains available without audio. */ }
  }, []);

  const play = useCallback((sound: Sound) => {
    const context = audio.current;
    const buffer = buffers.current[sound];
    if (!context || context.state !== 'running' || !buffer || document.hidden) return;
    try {
      stop();
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      source.onended = () => {
        if (playing.current === source) playing.current = null;
        source.disconnect();
      };
      source.start();
      playing.current = source;
    } catch { /* Sound must never interrupt a shot. */ }
  }, [stop]);

  useEffect(() => {
    const controller = new AbortController();
    // Decode while the operator chooses a frame, without starting audible
    // playback or relying on the camera's permission prompt.
    try {
      const decoder = new OfflineAudioContext(1, 44100, 44100);
      for (const sound of sounds) {
        void fetch(`${import.meta.env.BASE_URL}sounds/${sound}.wav`, { signal: controller.signal })
          .then((response) => {
            if (!response.ok) throw new Error('Sound unavailable');
            return response.arrayBuffer();
          })
          .then((data) => decoder.decodeAudioData(data))
          .then((buffer) => { if (!controller.signal.aborted) buffers.current[sound] = buffer; })
          .catch(() => {});
      }
    } catch { /* Audio is optional when unavailable in the browser. */ }

    const visibility = () => {
      if (document.hidden) stop();
      else if (audio.current) unlock();
    };
    document.addEventListener('visibilitychange', visibility);
    return () => {
      controller.abort();
      document.removeEventListener('visibilitychange', visibility);
      stop();
      if (audio.current) void audio.current.close().catch(() => {});
      audio.current = null;
      buffers.current = {};
    };
  }, [stop, unlock]);

  return { unlock, play, stop };
}

export type CaptureSounds = ReturnType<typeof useCaptureSounds>;
