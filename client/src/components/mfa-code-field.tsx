import { useState } from 'react';
import { InputOTP, InputOTPGroup, InputOTPSlot } from '@/components/ui/input-otp';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

// Where a two-step sign-in code is typed (WHA-86): six boxes for the authenticator app, or a text
// field for a recovery code. onComplete runs when all six digits are in.

interface Props {
  id: string;
  value: string;
  onChange: (value: string) => void;
  onComplete?: (value: string) => void;
  disabled?: boolean;
  autoFocus?: boolean;
  /** Setup only takes a code from the app: there are no recovery codes yet. */
  appOnly?: boolean;
}

export const codeReady = (value: string) => /^\d{6}$/.test(value) || value.replace(/[\s-]/g, '').length === 10;

export function MfaCodeField({ id, value, onChange, onComplete, disabled, autoFocus, appOnly }: Props) {
  const [recovery, setRecovery] = useState(false);
  return (
    <div className="space-y-2">
      <Label htmlFor={id} className="text-slate-300">{recovery ? 'Recovery code' : 'Code from your authenticator app'}</Label>
      {recovery ? (
        <Input
          id={id}
          value={value}
          onChange={e => onChange(e.target.value)}
          placeholder="xxxxx-xxxxx"
          maxLength={13}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          disabled={disabled}
          autoFocus
          className="max-w-56 border-slate-800 bg-slate-950 font-mono text-slate-100"
        />
      ) : (
        // 'none': room for a password manager's badge would make a dialog scroll sideways.
        <InputOTP pushPasswordManagerStrategy="none" id={id} maxLength={6} pattern="^\d+$" inputMode="numeric" autoComplete="one-time-code" value={value} onChange={onChange} onComplete={onComplete} disabled={disabled} autoFocus={autoFocus}>
          <InputOTPGroup>
            {[0, 1, 2, 3, 4, 5].map(i => <InputOTPSlot key={i} index={i} className="border-slate-700 bg-slate-950 font-mono text-base text-slate-100" />)}
          </InputOTPGroup>
        </InputOTP>
      )}
      {!appOnly && (
        <button type="button" disabled={disabled} onClick={() => { onChange(''); setRecovery(!recovery); }} className="text-xs text-cyan-400 hover:underline">
          {recovery ? 'Use your authenticator app' : 'Use a recovery code'}
        </button>
      )}
    </div>
  );
}
