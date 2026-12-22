import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/hooks/use-toast';
import { getAuthenticatedUser } from '@/lib/auth';
import { ALERT_CHANGE_TYPES, type AlertChangeType, type AlertSettings } from '@shared/alerts';

// Settings > Notifications (WHA-82): which CVE changes in followed vendors and products are worth
// an alert. News, actor and KEV follows are not filtered.

async function request(method: 'GET' | 'PUT', body?: AlertSettings): Promise<AlertSettings> {
  const token = getAuthenticatedUser()?.token;
  const response = await fetch('/api/v1/account/alert-settings', {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error?.message || `Request failed (${response.status})`);
  return data.settings;
}

/** Text box to number: empty means no minimum; NaN is caught before saving. */
const toNumber = (text: string) => (text.trim() === '' ? null : Number(text));

export function AlertFiltersSection() {
  const { toast } = useToast();
  const [cvss, setCvss] = useState('');
  const [epss, setEpss] = useState('');
  const [kevOnly, setKevOnly] = useState(false);
  const [types, setTypes] = useState<AlertChangeType[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'saving' | 'failed'>('loading');
  const [error, setError] = useState('');

  const show = (settings: AlertSettings) => {
    setCvss(settings.minCvss === null ? '' : String(settings.minCvss));
    setEpss(settings.minEpss === null ? '' : String(Number((settings.minEpss * 100).toFixed(3))));
    setKevOnly(settings.kevOnly);
    setTypes(settings.changeTypes);
  };

  const load = () => {
    setState('loading');
    request('GET').then(settings => { show(settings); setState('ready'); }).catch(() => setState('failed'));
  };
  useEffect(load, []);

  const save = async () => {
    const minCvss = toNumber(cvss);
    const epssPercent = toNumber(epss);
    if (minCvss !== null && !(minCvss >= 0 && minCvss <= 10)) return setError('Minimum CVSS must be from 0 to 10.');
    if (epssPercent !== null && !(epssPercent >= 0 && epssPercent <= 100)) return setError('Minimum EPSS must be from 0 to 100%.');
    if (!types.length) return setError('Choose at least one kind of change.');
    setError('');
    setState('saving');
    try {
      show(await request('PUT', { minCvss, minEpss: epssPercent === null ? null : epssPercent / 100, kevOnly, changeTypes: types }));
      toast({ title: 'Alert filters saved' });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the filters.');
    }
    setState('ready');
  };

  const toggle = (type: AlertChangeType) => setTypes(current => (current.includes(type) ? current.filter(t => t !== type) : [...current, type]));

  return (
    <div className="space-y-5">
      <div>
        <h3 className="text-base font-semibold text-slate-100">Alert filters</h3>
        <p className="mt-1 text-sm text-slate-400">
          For CVEs in vendors and products you follow. A CVE added to CISA KEV ignores the score minimums, because it is being exploited.
        </p>
      </div>

      {state === 'loading' && <Loader2 className="h-5 w-5 animate-spin text-slate-500" aria-label="Loading" />}
      {state === 'failed' && (
        <p className="text-sm text-slate-400">Could not load your filters. <button type="button" onClick={load} className="text-cyan-400 underline">Try again</button></p>
      )}
      {(state === 'ready' || state === 'saving') && (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="alert-min-cvss" className="text-slate-300">Minimum CVSS</Label>
              <Input id="alert-min-cvss" inputMode="decimal" placeholder="Any" value={cvss} onChange={e => setCvss(e.target.value)} className="border-slate-700 bg-slate-950 text-slate-100" />
              <p className="text-xs text-slate-500">With a minimum, a CVE without a score alerts once it is scored.</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="alert-min-epss" className="text-slate-300">Minimum EPSS (%)</Label>
              <Input id="alert-min-epss" inputMode="decimal" placeholder="Any" value={epss} onChange={e => setEpss(e.target.value)} className="border-slate-700 bg-slate-950 text-slate-100" />
              <p className="text-xs text-slate-500">Chance of exploitation in the next 30 days.</p>
            </div>
          </div>

          <div className="flex items-center justify-between gap-4">
            <Label htmlFor="alert-kev-only" className="text-slate-300">Only CVEs in CISA KEV</Label>
            <Switch id="alert-kev-only" checked={kevOnly} onCheckedChange={setKevOnly} />
          </div>

          <fieldset>
            <legend className="mb-2 text-sm font-medium text-slate-300">Alert me about</legend>
            <div className="flex flex-wrap gap-2">
              {(Object.entries(ALERT_CHANGE_TYPES) as [AlertChangeType, string][]).map(([type, label]) => (
                <button
                  key={type}
                  type="button"
                  aria-pressed={types.includes(type)}
                  onClick={() => toggle(type)}
                  className={`rounded-full border px-3 py-1 text-sm transition-colors ${types.includes(type)
                    ? 'border-cyan-500/60 bg-cyan-500/15 text-cyan-300'
                    : 'border-slate-700 text-slate-400 hover:border-slate-500 hover:text-slate-200'}`}
                >
                  {label}
                </button>
              ))}
            </div>
          </fieldset>

          {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
          <Button onClick={save} disabled={state === 'saving'} className="bg-cyan-600 text-white hover:bg-cyan-500">
            {state === 'saving' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save filters
          </Button>
        </>
      )}
    </div>
  );
}
