import { useCallback, useEffect, useState } from 'react';
import { formatDistanceToNowStrict } from 'date-fns';
import { Loader2, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { getAuthenticatedUser } from '@/lib/auth';
import { UsageChart, type UsageDay } from '@/components/api-usage/usage-chart';

// API usage in Settings (WHA-72): where the account stands against each limit now, requests per
// day for 30 days, and requests per key. Reads GET /api/v1/account/api-usage (WHA-47).

interface Quota { name: string; limit: number; window_seconds: number; used: number; remaining: number; resets_at: string }
export interface KeyUsage { key_id: string; name: string | null; requests: number; errors: number; rate_limited: number }
export interface ApiUsage {
  days: UsageDay[];
  totals: { requests: number; errors: number; rate_limited: number };
  keys: KeyUsage[];
  routes: { route_group: string; requests: number }[];
  quota: Quota[];
}

export async function fetchApiUsage(days = 30): Promise<ApiUsage> {
  const user = getAuthenticatedUser();
  const response = await fetch(`/api/v1/account/api-usage?days=${days}`, {
    headers: user?.token ? { Authorization: `Bearer ${user.token}` } : {},
    cache: 'no-store',
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error?.message || `Request failed (${response.status})`);
  return data as ApiUsage;
}

const QUOTA_LABEL: Record<string, string> = { minute: 'This minute', day: 'Today (UTC)' };

export function QuotaMeters({ quota }: { quota: Quota[] }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {quota.map(q => {
        const share = q.limit ? q.used / q.limit : 0;
        return (
          <div key={q.name} className="rounded-lg border border-slate-800 bg-slate-950 p-3">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-xs font-medium text-slate-400">{QUOTA_LABEL[q.name] ?? q.name}</span>
              <span className="font-mono text-xs text-slate-300 tabular-nums">{q.used.toLocaleString()} / {q.limit.toLocaleString()}</span>
            </div>
            <Progress
              value={Math.min(100, share * 100)}
              aria-label={`${QUOTA_LABEL[q.name] ?? q.name}: ${q.used} of ${q.limit} requests used`}
              className={`mt-2 h-1.5 ${share >= 0.9 ? '[&>div]:bg-red-500' : share >= 0.7 ? '[&>div]:bg-amber-500' : '[&>div]:bg-cyan-500'}`}
            />
            <p className="mt-1.5 text-[11px] text-slate-500">Resets in {formatDistanceToNowStrict(new Date(q.resets_at))}</p>
          </div>
        );
      })}
    </div>
  );
}

export function ApiUsageSection({ usage, loading, error, onRefresh }: { usage: ApiUsage | null; loading: boolean; error: string; onRefresh: () => void }) {
  return (
    <section aria-labelledby="api-usage-heading" className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h4 id="api-usage-heading" className="text-sm font-medium text-slate-300">Usage</h4>
          <p className="mt-1 text-xs text-slate-500">Requests made with your keys, by UTC day. Kept for 13 months.</p>
        </div>
        <Button variant="ghost" size="sm" onClick={onRefresh} disabled={loading} className="text-slate-400 hover:text-slate-200" aria-label="Refresh usage">
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
        </Button>
      </div>

      {error ? (
        <div className="rounded-lg border border-red-500/30 bg-red-500/5 p-4 text-sm text-red-300">
          {error} <button className="ml-2 underline" onClick={onRefresh}>Try again</button>
        </div>
      ) : !usage ? (
        <div className="flex items-center gap-2 py-4 text-sm text-slate-400"><Loader2 className="h-4 w-4 animate-spin" /> Loading usage…</div>
      ) : (
        <>
          <QuotaMeters quota={usage.quota} />
          <div className="rounded-lg border border-slate-800 bg-slate-950 p-3">
            <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-xs font-medium text-slate-400">Last 30 days</span>
              <span className="text-xs text-slate-500 tabular-nums">
                {usage.totals.requests.toLocaleString()} requests
                {' · '}{usage.totals.errors.toLocaleString()} errors
                {' · '}{usage.totals.rate_limited.toLocaleString()} rate limited
              </span>
            </div>
            {usage.totals.requests === 0
              ? <p className="py-8 text-center text-sm text-slate-500">No requests with your keys yet.</p>
              : <UsageChart days={usage.days} className="h-48 w-full" />}
          </div>
          {usage.routes.length > 0 && (
            <div className="flex flex-wrap gap-2 text-xs text-slate-400">
              {usage.routes.map(r => (
                <span key={r.route_group} className="rounded border border-slate-800 px-2 py-0.5">
                  <span className="font-mono">/{r.route_group}</span> <span className="tabular-nums text-slate-300">{r.requests.toLocaleString()}</span>
                </span>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}
