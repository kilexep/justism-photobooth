import type { Identity } from '../supabase/functions/_shared/protocol';

export const emptyIdentity: Identity = { studentId: '', name: '' };

export function IdentityFields({ identity, onChange, readOnly, prefix }: {
  identity: Identity; onChange: (value: Identity) => void; readOnly?: boolean; prefix: string;
}) {
  return <div className="identity-fields">
    <label htmlFor={`${prefix}-studentId`}>학번
      <input id={`${prefix}-studentId`} name="studentId" type="text" inputMode="numeric" autoComplete="off" placeholder="학번 입력" value={identity.studentId} readOnly={readOnly} required onChange={(event) => onChange({ ...identity, studentId: event.target.value })} />
    </label>
    <label htmlFor={`${prefix}-name`}>이름
      <input id={`${prefix}-name`} name="name" type="text" autoComplete="off" spellCheck={false} placeholder="이름 입력" value={identity.name} readOnly={readOnly} required onChange={(event) => onChange({ ...identity, name: event.target.value })} />
    </label>
  </div>;
}
