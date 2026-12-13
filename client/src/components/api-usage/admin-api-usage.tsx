import { useCallback, useEffect, useState } from 'react';
import { formatDistanceToNow } from 'date-fns';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useToast } from '@/hooks/use-toast';
import { getAuthenticatedUser } from '@/lib/auth';
import { UsageChart, type UsageDay } from './usage-chart';

// API usage and abuse controls for the admin dashboard (WHA-47). Reads /api/v1/admin/api-usage
// with the admin's session token. Revoking is permanent; suspensions can be lifted.

interface TopKey {
  key_id: string; name: string | null; user_id: number; email: string | null;
  requests: number; errors: number; rate_limited: number;
  status: 'active' | 'suspended' | 'revoked' | 'expired' | 'deleted';
  user_suspended: boolean; last_used_at: string | null;
}
interface AdminUsage {
  days: UsageDay[];
  totals: { requests: number; errors: number; rate_limited: number; error_rate: number; active_keys: number };
  top_keys: TopKey[];
  suspended_users: { user_id: number; email: string | null; reason: string | null; suspended_at: string }[];
}

type Pending =
  | { kind: 'revoke'; key: TopKey }
  | { kind: 'suspend-user'; key: TopKey };

async function adminCall(method: string, path: string, body?: unknown) {
  const user = getAuthenticatedUser();
  const response = await fetch(`/api/v1/admin${path}`, {
    method,
    headers: { ...(user?.token ? { Authorization: `Bearer ${user.token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  if (response.status === 204) return null;
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error?.message || `Request failed (${response.status})`);
  return data;
}

const STATUS_STYLE: Record<TopKey['status'], string> = {
  active: 'border-emerald-500/40 text-emerald-400',
  suspended: 'border-amber-500/40 text-amber-400',
  revoked: 'border-red-500/40 text-red-400',
  expired: 'border-slate-500/40 text-slate-400',
  deleted: 'border-slate-500/40 text-slate-400',
};

export function AdminApiUsage() {
  const { toast } = useToast();
  const [data, setData] = useState<AdminUsage | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await adminCall('GET', '/api-usage?days=30'));
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load API usage.');
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const act = async (id: string, method: string, path: string, done: string, body?: unknown) => {
    setBusy(id);
    try {
      await adminCall(method, path, body);
      toast({ title: done });
      await load();
    } catch (e) {
      toast({ title: 'That did not work', description: e instanceof Error ? e.message : undefined, variant: 'destructive' });
    } finally {
      setBusy(null);
      setPending(null);
    }
  };

  const totals = data?.totals;
  return (
    <Card className="mb-6" data-testid="admin-api-usage">
      <CardHeader>
        <CardTitle className="text-lg">API usage (last 30 days)</CardTitle>
      </CardHeader>
      <CardContent className="space-y-6">
        {error && <p className="text-sm text-red-400">{error}</p>}
        {!data && !error && <p className="text-sm text-slate-400">Loading API usage…</p>}
        {totals && (
          <>
            <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
              {[
                ['Requests', totals.requests.toLocaleString()],
                ['Error rate', `${(totals.error_rate * 100).toFixed(1)}%`],
                ['Rate limited', totals.rate_limited.toLocaleString()],
                ['Keys used', String(totals.active_keys)],
              ].map(([label, value]) => (
                <div key={label} className="rounded-lg border border-border p-4">
                  <div className="text-2xl font-bold">{value}</div>
                  <div className="text-sm text-slate-400">{label}</div>
                </div>
              ))}
            </div>
            <UsageChart days={data.days} />

            <div>
              <h3 className="mb-2 text-sm font-semibold">Top keys</h3>
              {data.top_keys.length === 0 ? (
                <p className="text-sm text-slate-400">No API keys were used in this period.</p>
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Key</TableHead>
                        <TableHead>Owner</TableHead>
                        <TableHead className="text-right">Requests</TableHead>
                        <TableHead className="text-right">Errors</TableHead>
                        <TableHead className="text-right">429s</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead className="text-right">Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {data.top_keys.map(key => {
                        const canChange = key.status === 'active' || key.status === 'suspended';
                        return (
                          <TableRow key={key.key_id}>
                            <TableCell>
                              <div className="font-medium">{key.name ?? 'Deleted key'}</div>
                              <div className="font-mono text-xs text-slate-400">{key.key_id}</div>
                              <div className="text-xs text-slate-500">{key.last_used_at ? `Used ${formatDistanceToNow(new Date(key.last_used_at), { addSuffix: true })}` : ''}</div>
                            </TableCell>
                            <TableCell className="text-sm">
                              {key.email ?? `User ${key.user_id}`}
                              {key.user_suspended && <Badge variant="outline" className="ml-2 border-amber-500/40 text-amber-400">User suspended</Badge>}
                            </TableCell>
                            <TableCell className="text-right tabular-nums">{key.requests.toLocaleString()}</TableCell>
                            <TableCell className="text-right tabular-nums">{key.errors.toLocaleString()}</TableCell>
                            <TableCell className="text-right tabular-nums">{key.rate_limited.toLocaleString()}</TableCell>
                            <TableCell><Badge variant="outline" className={STATUS_STYLE[key.status]}>{key.status}</Badge></TableCell>
                            <TableCell className="space-x-2 whitespace-nowrap text-right">
                              {canChange && (
                                <Button size="sm" variant="outline" disabled={busy === key.key_id}
                                  onClick={() => key.status === 'suspended'
                                    ? act(key.key_id, 'DELETE', `/keys/${key.key_id}/suspension`, 'Suspension lifted')
                                    : act(key.key_id, 'POST', `/keys/${key.key_id}/suspension`, 'Key suspended')}>
                                  {key.status === 'suspended' ? 'Unsuspend' : 'Suspend'}
                                </Button>
                              )}
                              {canChange && (
                                <Button size="sm" variant="outline" className="border-red-500/40 text-red-400 hover:bg-red-500/10" disabled={busy === key.key_id}
                                  onClick={() => setPending({ kind: 'revoke', key })}>
                                  Revoke
                                </Button>
                              )}
                              {!key.user_suspended && (
                                <Button size="sm" variant="ghost" disabled={busy === key.key_id} onClick={() => setPending({ kind: 'suspend-user', key })}>
                                  Suspend user
                                </Button>
                              )}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}
            </div>

            {data.suspended_users.length > 0 && (
              <div>
                <h3 className="mb-2 text-sm font-semibold">Suspended users</h3>
                <ul className="space-y-2">
                  {data.suspended_users.map(u => (
                    <li key={u.user_id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3 text-sm">
                      <span>
                        {u.email ?? `User ${u.user_id}`}
                        <span className="ml-2 text-slate-400">since {new Date(u.suspended_at).toLocaleDateString()}{u.reason ? `: ${u.reason}` : ''}</span>
                      </span>
                      <Button size="sm" variant="outline" disabled={busy === `user-${u.user_id}`}
                        onClick={() => act(`user-${u.user_id}`, 'DELETE', `/users/${u.user_id}/api-suspension`, 'User suspension lifted')}>
                        Lift suspension
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </CardContent>

      <AlertDialog open={pending !== null} onOpenChange={open => { if (!open) setPending(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{pending?.kind === 'revoke' ? 'Revoke this key?' : 'Suspend this user\'s API access?'}</AlertDialogTitle>
            <AlertDialogDescription>
              {pending?.kind === 'revoke'
                ? `"${pending.key.name ?? pending.key.key_id}" stops working at once, and this cannot be undone. The owner would need to create a new key.`
                : `Every key owned by ${pending?.key.email ?? `user ${pending?.key.user_id}`} stops working until you lift the suspension. Their keys are kept.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-red-600 text-white hover:bg-red-700"
              onClick={() => {
                if (!pending) return;
                if (pending.kind === 'revoke') act(pending.key.key_id, 'DELETE', `/keys/${pending.key.key_id}`, 'Key revoked');
                else act(pending.key.key_id, 'POST', `/users/${pending.key.user_id}/api-suspension`, 'User suspended', { reason: 'Suspended from the admin dashboard' });
              }}>
              {pending?.kind === 'revoke' ? 'Revoke key' : 'Suspend user'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
