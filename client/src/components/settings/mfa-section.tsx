import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { QRCodeSVG } from 'qrcode.react';
import { Check, Copy, Download, Loader2, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { getAuthenticatedUser } from '@/lib/auth';
import { downloadFile } from '@/lib/report-export';
import { MfaCodeField, codeReady } from '@/components/mfa-code-field';

// Two-step sign-in in Settings (WHA-86). The secret and the recovery codes are held only in this
// component's state while the dialog is open: not in the React Query cache or local storage. The QR
// code is drawn in the browser, so the secret never goes to another service.

interface MfaStatus { hasPassword: boolean; google: boolean; enabled: boolean; recoveryCodesLeft: number }

async function callMfa<T>(action = '', body?: unknown): Promise<T> {
  const user = getAuthenticatedUser();
  const response = await fetch(`/api/account/mfa${action}`, {
    method: body ? 'POST' : 'GET',
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(user?.token ? { Authorization: `Bearer ${user.token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.message || `Request failed (${response.status})`);
  return data as T;
}

type Step = 'password' | 'scan' | 'codes' | 'disable' | 'replace';

const TITLES: Record<Step, [string, string]> = {
  password: ['Turn on two-step sign-in', 'Enter your password to start.'],
  scan: ['Add WhatCyber to your authenticator app', 'Scan this with an app such as Google Authenticator, 1Password or Authy, then enter the code it shows.'],
  codes: ['Save your recovery codes', 'Each code works once, if you lose your phone. This is the only time they are shown.'],
  disable: ['Turn off two-step sign-in', 'Your password alone will be enough to sign in. Enter a code to confirm.'],
  replace: ['Get new recovery codes', 'Your current recovery codes stop working. Enter a code to confirm.'],
};

export function MfaSection() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const user = getAuthenticatedUser();
  const queryKey = ['account-mfa', user?.id];
  // Always asked again: signing in elsewhere with a recovery code changes the count.
  const { data: status, isLoading, error: loadError, refetch } = useQuery({ queryKey, queryFn: () => callMfa<MfaStatus>(), enabled: !!user && !user.isGuest, staleTime: 0 });

  const [step, setStep] = useState<Step | null>(null);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [codes, setCodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  const open = (next: Step | null) => {
    setPassword(''); setCode(''); setError(''); setCopied(false);
    if (next !== 'scan') setSetup(null);
    if (next !== 'codes') setCodes([]);
    setStep(next);
  };

  const submit = async (typed = code) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (step === 'password') {
        const started = await callMfa<{ secret: string; uri: string }>('/setup', { password });
        open('scan');
        setSetup(started);
      } else if (step === 'scan' || step === 'replace') {
        const { recoveryCodes } = await callMfa<{ recoveryCodes: string[] }>(step === 'scan' ? '/enable' : '/recovery-codes', { code: typed });
        open('codes');
        setCodes(recoveryCodes);
        queryClient.invalidateQueries({ queryKey });
      } else if (step === 'disable') {
        queryClient.setQueryData(queryKey, await callMfa<MfaStatus>('/disable', { code: typed }));
        open(null);
        toast({ title: 'Two-step sign-in is off' });
      }
    } catch (e) {
      setCode('');
      setError(e instanceof Error ? e.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  };
  const onSubmit = (e: FormEvent) => { e.preventDefault(); submit(); };

  const copyCodes = async () => { await navigator.clipboard.writeText(codes.join('\n')); setCopied(true); };
  const ready = step === 'password' ? !!password : codeReady(code);

  return (
    <div>
      <h4 className="mb-3 flex items-center gap-2 text-sm font-medium text-slate-300">
        Two-step sign-in
        {status?.enabled && <Badge variant="outline" className="border-emerald-500/40 text-emerald-400">On</Badge>}
      </h4>
      {isLoading ? (
        <p className="flex items-center gap-2 text-sm text-slate-400"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>
      ) : loadError || !status ? (
        <p className="text-sm text-red-400">Could not load this setting. <button className="underline" onClick={() => refetch()}>Try again</button></p>
      ) : !status.hasPassword ? (
        <p className="text-sm text-slate-400">
          You sign in with Google, so Google's own second step protects this account. Turn on{' '}
          <a href="https://myaccount.google.com/signinoptions/two-step-verification" target="_blank" rel="noopener noreferrer" className="text-cyan-400 hover:underline">2-Step Verification in your Google account</a>.
        </p>
      ) : (
        <div className="space-y-3">
          <p className="text-sm text-slate-400">
            {status.enabled
              ? 'Signing in with your password also needs a code from your authenticator app. Creating an API key does too.'
              : 'Ask for a code from an authenticator app when you sign in with your password.'}
            {status.google && ' Signing in with Google does not ask for it: Google\'s own second step applies there.'}
          </p>
          {status.enabled && (
            <p className={`text-sm ${status.recoveryCodesLeft < 3 ? 'text-amber-400' : 'text-slate-400'}`}>
              {status.recoveryCodesLeft} recovery {status.recoveryCodesLeft === 1 ? 'code' : 'codes'} left.
              {status.recoveryCodesLeft < 3 && ' Get new ones before you run out.'}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {status.enabled ? (
              <>
                <Button variant="outline" className="border-slate-700 text-slate-200" onClick={() => open('replace')}>Get new recovery codes</Button>
                <Button variant="outline" className="border-red-500/50 text-red-400 hover:bg-red-500/10" onClick={() => open('disable')}>Turn off</Button>
              </>
            ) : (
              <Button variant="outline" className="border-cyan-500/50 text-cyan-400 hover:bg-cyan-500/10" onClick={() => open('password')}>
                <ShieldCheck className="mr-2 h-4 w-4" />
                Turn on
              </Button>
            )}
          </div>
        </div>
      )}

      {/* The recovery codes are shown once, so that step has no X and closes only with its button. */}
      <Dialog open={step !== null} onOpenChange={next => { if (!next && !busy && step !== 'codes') open(null); }}>
        <DialogContent className={`max-h-[90vh] overflow-y-auto border-slate-800 bg-slate-900 text-slate-100 sm:max-w-md ${step === 'codes' ? '[&>button]:hidden' : ''}`}>
          <DialogHeader>
            <DialogTitle>{step && TITLES[step][0]}</DialogTitle>
            <DialogDescription className="text-slate-400">{step && TITLES[step][1]}</DialogDescription>
          </DialogHeader>
          {step === 'codes' ? (
            <div className="space-y-4">
              <ul className="grid grid-cols-2 gap-2 rounded-lg border border-slate-800 bg-slate-950 p-4 font-mono text-sm text-slate-100">
                {codes.map(c => <li key={c}>{c}</li>)}
              </ul>
              <div className="flex gap-2">
                <Button variant="outline" size="sm" className="border-slate-700 text-slate-200" onClick={copyCodes}>
                  {copied ? <Check className="mr-1 h-4 w-4 text-green-400" /> : <Copy className="mr-1 h-4 w-4" />}{copied ? 'Copied' : 'Copy'}
                </Button>
                <Button variant="outline" size="sm" className="border-slate-700 text-slate-200" onClick={() => downloadFile('whatcyber-recovery-codes.txt', new Blob([`WhatCyber recovery codes for ${user?.email}\nEach code works once.\n\n${codes.join('\n')}\n`], { type: 'text/plain' }))}>
                  <Download className="mr-1 h-4 w-4" />Download
                </Button>
              </div>
              <DialogFooter><Button className="bg-cyan-500 font-semibold text-slate-950 hover:bg-cyan-600" onClick={() => open(null)}>I have saved them</Button></DialogFooter>
            </div>
          ) : (
            <form onSubmit={onSubmit} className="space-y-4">
              {step === 'password' && (
                <div className="space-y-2">
                  <Label htmlFor="mfa-password" className="text-slate-300">Password</Label>
                  <Input id="mfa-password" type="password" autoComplete="current-password" autoFocus value={password} onChange={e => setPassword(e.target.value)} disabled={busy} className="border-slate-800 bg-slate-950 text-slate-100" />
                </div>
              )}
              {step === 'scan' && setup && (
                <div className="space-y-3">
                  {/* Always dark on white: some apps cannot read an inverted code. */}
                  <div className="mx-auto w-fit rounded-lg p-3" style={{ background: '#fff' }}><QRCodeSVG value={setup.uri} size={176} title="QR code for your authenticator app" /></div>
                  <p className="text-xs text-slate-400">Cannot scan it? Enter this key in the app instead:</p>
                  <code className="block break-all rounded-md border border-slate-800 bg-slate-950 p-2 font-mono text-xs text-slate-100">{setup.secret.match(/.{1,4}/g)!.join(' ')}</code>
                </div>
              )}
              {step !== 'password' && step && (
                <MfaCodeField key={step} id="mfa-code" value={code} onChange={setCode} onComplete={submit} disabled={busy} autoFocus appOnly={step === 'scan'} />
              )}
              {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
              <DialogFooter className="gap-2">
                <Button type="button" variant="ghost" className="text-slate-300" disabled={busy} onClick={() => open(null)}>Cancel</Button>
                <Button type="submit" disabled={busy || !ready} className={step === 'disable' ? 'bg-red-600 text-white hover:bg-red-700' : 'bg-cyan-500 font-semibold text-slate-950 hover:bg-cyan-600'}>
                  {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  {step === 'disable' ? 'Turn off' : step === 'scan' ? 'Turn on' : step === 'replace' ? 'Get new codes' : 'Continue'}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
