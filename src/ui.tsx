import { useEffect, useState } from 'react';
import { apiMessage, apiMode, eventStatus } from './api';
import type { EventStatus } from '../supabase/functions/_shared/protocol';

export function useEventStatus() {
  const [status, setStatus] = useState<EventStatus | null>(null);
  const [statusError, setStatusError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setStatusError('');
    void eventStatus(controller.signal).then((value) => {
      if (!controller.signal.aborted) setStatus(value);
    }).catch((error) => { if (!controller.signal.aborted) setStatusError(apiMessage(error)); });
    return () => controller.abort();
  }, [attempt]);
  return { status, statusError, retry: () => setAttempt((value) => value + 1) };
}

export function formatDate(value: string) {
  return new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(new Date(value));
}

export function Brand({ booth = false }: { booth?: boolean }) {
  return <div className="brand"><span className="brand-name">Justism<span>.</span></span><span className="brand-subtitle">{booth ? 'PHOTO BOOTH' : '학교 축제 포토부스'}</span></div>;
}

export function DemoNotice() {
  return apiMode === 'demo' ? <div className="demo-banner"><span className="demo-light" /> 로컬 테스트 · 가상 학번과 이름으로 이용해 주세요.</div> : null;
}

export function Retention({ status }: { status: EventStatus | null }) {
  if (!status) return null;
  return <p className="retention">{status.demo ? '테스트 조회 기한' : '사진 조회 기한'} <strong>{formatDate(status.expiresAt)}</strong> (한국 시간)</p>;
}
