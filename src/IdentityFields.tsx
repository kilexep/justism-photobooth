import { useEffect, useState } from 'react';
import type { Identity } from '../supabase/functions/_shared/protocol';

export const emptyIdentity: Identity = { studentId: '', name: '' };

export function IdentityFields({ identity, onChange, readOnly, prefix, useKeypad = false, onKeypadOpen }: {
  identity: Identity; onChange: (value: Identity) => void; readOnly?: boolean; prefix: string; useKeypad?: boolean; onKeypadOpen?: () => void;
}) {
  const [keypadOpen, setKeypadOpen] = useState(false);
  const studentIdField = `${prefix}-studentId`;
  const keypadId = `${prefix}-keypad`;
  const setStudentId = (studentId: string) => onChange({ ...identity, studentId });
  const append = (digit: string) => setStudentId(identity.studentId + digit);
  const erase = () => setStudentId(identity.studentId.slice(0, -1));

  useEffect(() => { if (!useKeypad || readOnly) setKeypadOpen(false); }, [useKeypad, readOnly]);

  return <div className="identity-fields">
    {useKeypad ? <div className="student-id-field">
      <label htmlFor={studentIdField}>학번
        <button id={studentIdField} className="student-id-button" type="button" aria-label={identity.studentId ? `학번 ${identity.studentId}` : '학번 입력'} aria-expanded={keypadOpen && !readOnly} aria-controls={keypadId} disabled={readOnly}
          onClick={() => { if (!keypadOpen) onKeypadOpen?.(); setKeypadOpen((open) => !open); }} onKeyDown={(event) => {
            if (/^\d$/.test(event.key)) { event.preventDefault(); append(event.key); }
            if (event.key === 'Backspace') { event.preventDefault(); erase(); }
          }}>{identity.studentId || <span>학번 입력</span>}</button>
      </label>
      {keypadOpen && !readOnly && <div className="numeric-keypad" id={keypadId} role="group" aria-label="학번 숫자 키패드">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => <button key={digit} type="button" onClick={() => append(digit)}>{digit}</button>)}
        <button type="button" aria-label="한 자리 지우기" onClick={erase}>⌫</button>
        <button type="button" onClick={() => append('0')}>0</button>
        <button type="button" className="keypad-done" onClick={() => { setKeypadOpen(false); document.getElementById(studentIdField)?.focus({ preventScroll: true }); }}>완료</button>
      </div>}
    </div> : <label htmlFor={studentIdField}>학번
      <input id={studentIdField} name="studentId" type="text" inputMode="numeric" enterKeyHint="next" autoComplete="off" placeholder="학번 입력" value={identity.studentId} readOnly={readOnly} required onChange={(event) => setStudentId(event.target.value)} />
    </label>}
    <label htmlFor={`${prefix}-name`}>이름
      <input id={`${prefix}-name`} name="name" type="text" enterKeyHint="done" autoComplete="off" spellCheck={false} placeholder="이름 입력" value={identity.name} readOnly={readOnly} required onFocus={() => setKeypadOpen(false)} onChange={(event) => onChange({ ...identity, name: event.target.value })} />
    </label>
  </div>;
}
