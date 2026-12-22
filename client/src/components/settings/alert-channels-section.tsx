import { useCallback, useEffect, useState } from 'react';
import { formatDistanceToNow } from 'date-fns';
import { AlertTriangle, Check, Copy, Hash, Loader2, Mail, MessageSquare, Plus, RefreshCw, Send, Trash2, Webhook, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useToast } from '@/hooks/use-toast';
import { getAuthenticatedUser } from '@/lib/auth';
import { useCurrentProject, withProject } from '@/lib/projects';

// Alert channels in Settings (WHA-81), backed by /api/v1/account/channels. Admin-only while the
// v1 API is. The alert engine (WHA-82) sends to every channel that is on. Webhook URLs and header values
// are never sent back by the server; a webhook's signing secret is shown once, like an API key.

type ChannelType = 'email' | 'slack' | 'teams' | 'discord' | 'webhook';

interface Channel {
  id: string;
  type: ChannelType;
  name: string;
  target: string;
  header_names: string[];
  enabled: boolean;
  confirmed: boolean;
  confirmation_expires_at: string | null;
  last_status: 'ok' | 'failed' | null;
  last_status_at: string | null;
  last_error: string | null;
  disabled_reason: string | null;
  created_at: string;
}

interface Delivery {
  id: string;
  channel_name: string | null;
  kind: 'test' | 'alert';
  title: string;
  status: 'pending' | 'delivered' | 'retrying' | 'failed';
  attempts: number;
  response_status: number | null;
  error: string | null;
  created_at: string;
}

const TYPES: Array<{ id: ChannelType; label: string; icon: typeof Mail; placeholder: string; help: string }> = [
  { id: 'email', label: 'Email', icon: Mail, placeholder: 'soc@example.com', help: 'Addresses other than your Google sign-in address get a confirmation link first.' },
  { id: 'slack', label: 'Slack', icon: Hash, placeholder: 'https://hooks.slack.com/services/…', help: 'Create an incoming webhook for the Slack channel, then paste its URL.' },
  { id: 'teams', label: 'Microsoft Teams', icon: MessageSquare, placeholder: 'https://…logic.azure.com/workflows/…', help: 'In Teams, add the "Post to a channel when a webhook request is received" workflow and paste its URL.' },
  { id: 'discord', label: 'Discord', icon: MessageSquare, placeholder: 'https://discord.com/api/webhooks/…', help: 'Channel settings > Integrations > Webhooks > New Webhook > Copy Webhook URL.' },
  { id: 'webhook', label: 'Webhook', icon: Webhook, placeholder: 'https://example.com/whatcyber-hook', help: 'A signed JSON POST to your HTTPS endpoint. Private and internal addresses are refused.' },
];
const typeInfo = (type: ChannelType) => TYPES.find(t => t.id === type)!;

async function callChannels<T>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path = '', body?: unknown): Promise<T | null> {
  const user = getAuthenticatedUser();
  const response = await fetch(`/api/v1/account/channels${path}`, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(user?.token ? { Authorization: `Bearer ${user.token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  if (response.status === 204) return null;
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error?.message || `Request failed (${response.status})`);
  return data as T;
}

export function AlertChannelsSection({ isAdmin }: { isAdmin: boolean }) {
  const { toast } = useToast();
  // Channels belong to the selected project (WHA-83), and receive that project's alerts.
  const { id: projectId, project } = useCurrentProject();
  const [channels, setChannels] = useState<Channel[]>([]);
  const [maxChannels, setMaxChannels] = useState(10);
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const [addOpen, setAddOpen] = useState(false);
  const [type, setType] = useState<ChannelType>('slack');
  const [name, setName] = useState('');
  const [target, setTarget] = useState('');
  const [headers, setHeaders] = useState<Array<{ name: string; value: string }>>([]);
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState('');

  const [secret, setSecret] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Channel | null>(null);

  const loadDeliveries = useCallback(async () => {
    try {
      const data = await callChannels<{ deliveries: Delivery[] }>('GET', '/deliveries?limit=20');
      setDeliveries(data?.deliveries ?? []);
    } catch { /* the channel list shows the error */ }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const data = await callChannels<{ channels: Channel[]; max_channels: number }>('GET', withProject('', projectId));
      setChannels(data?.channels ?? []);
      setMaxChannels(data?.max_channels ?? 10);
      await loadDeliveries();
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Could not load your channels.');
    } finally {
      setLoading(false);
    }
  }, [loadDeliveries, projectId]);

  useEffect(() => { if (isAdmin && projectId) load(); }, [isAdmin, projectId, load]);

  const replace = (channel: Channel) => setChannels(current => current.map(c => (c.id === channel.id ? channel : c)));

  const openAdd = () => {
    setType('slack'); setName(''); setTarget(''); setHeaders([]); setAddError(''); setAddOpen(true);
  };

  const add = async () => {
    setAdding(true);
    setAddError('');
    try {
      const body: Record<string, unknown> = { type, name: name.trim(), project: projectId };
      if (type === 'email') body.email = target.trim();
      else body.url = target.trim();
      if (type === 'webhook') body.headers = headers.filter(h => h.name.trim() || h.value);
      const data = await callChannels<{ channel: Channel; signing_secret?: string; confirmation_sent?: boolean; confirmation_error?: string }>('POST', '', body);
      setChannels(current => [...current, data!.channel]);
      setAddOpen(false);
      if (data!.signing_secret) { setCopied(false); setSecret(data!.signing_secret); }
      if (data!.confirmation_sent) toast({ title: 'Check your inbox', description: `We sent a confirmation link to ${data!.channel.target}.` });
      if (data!.confirmation_error) toast({ title: 'Confirmation email not sent', description: data!.confirmation_error, variant: 'destructive' });
    } catch (error) {
      setAddError(error instanceof Error ? error.message : 'Could not add the channel.');
    } finally {
      setAdding(false);
    }
  };

  const sendTest = async (channel: Channel) => {
    setBusy(channel.id);
    try {
      const data = await callChannels<{ delivery: Delivery; channel: Channel }>('POST', `/${channel.id}/test`);
      replace(data!.channel);
      loadDeliveries();
      if (data!.delivery.status === 'delivered') toast({ title: 'Test sent', description: `Check "${channel.name}" for the message.` });
      else toast({ title: 'Test failed', description: data!.delivery.error ?? undefined, variant: 'destructive' });
    } catch (error) {
      toast({ title: 'Could not send a test', description: error instanceof Error ? error.message : undefined, variant: 'destructive' });
    } finally {
      setBusy(null);
    }
  };

  const toggle = async (channel: Channel, enabled: boolean) => {
    setBusy(channel.id);
    try {
      const data = await callChannels<{ channel: Channel }>('PATCH', `/${channel.id}`, { enabled });
      replace(data!.channel);
    } catch (error) {
      toast({ title: 'Could not change the channel', description: error instanceof Error ? error.message : undefined, variant: 'destructive' });
    } finally {
      setBusy(null);
    }
  };

  const resendConfirmation = async (channel: Channel) => {
    setBusy(channel.id);
    try {
      const data = await callChannels<{ channel: Channel }>('POST', `/${channel.id}/confirmation`);
      replace(data!.channel);
      toast({ title: 'Confirmation sent', description: `We sent a new link to ${channel.target}.` });
    } catch (error) {
      toast({ title: 'Could not send the confirmation', description: error instanceof Error ? error.message : undefined, variant: 'destructive' });
    } finally {
      setBusy(null);
    }
  };

  const rotateSecret = async (channel: Channel) => {
    setBusy(channel.id);
    try {
      const data = await callChannels<{ signing_secret: string }>('POST', `/${channel.id}/signing-secret`);
      setCopied(false);
      setSecret(data!.signing_secret);
    } catch (error) {
      toast({ title: 'Could not rotate the secret', description: error instanceof Error ? error.message : undefined, variant: 'destructive' });
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (!deleteTarget) return;
    setBusy(deleteTarget.id);
    try {
      await callChannels('DELETE', `/${deleteTarget.id}`);
      setChannels(current => current.filter(c => c.id !== deleteTarget.id));
      loadDeliveries();
      setDeleteTarget(null);
    } catch (error) {
      toast({ title: 'Could not delete the channel', description: error instanceof Error ? error.message : undefined, variant: 'destructive' });
    } finally {
      setBusy(null);
    }
  };

  if (!isAdmin) {
    return (
      <div className="rounded-lg border border-dashed border-slate-800 bg-slate-950 p-4">
        <p className="text-sm text-slate-300">Alerts to email, Slack, Teams, Discord and webhooks are in private testing.</p>
        <p className="mt-1 text-xs text-slate-500">You will be able to add channels here when alerts open.</p>
      </div>
    );
  }

  const info = typeInfo(type);
  const canAdd = name.trim() && target.trim();

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h4 className="text-sm font-medium text-slate-300">Alert channels</h4>
          <p className="mt-1 text-xs text-slate-500">
            Where alerts for what {project && !project.isDefault ? <>the <span className="text-slate-300">{project.name}</span> project follows</> : 'you follow'} are sent.
            {' '}Up to {maxChannels} channels across your projects.
          </p>
        </div>
        <Button variant="outline" className="border-cyan-500/50 text-cyan-400 hover:bg-cyan-500/10" onClick={openAdd} disabled={loading || !projectId}>
          <Plus className="mr-2 h-4 w-4" />
          Add channel
        </Button>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 py-6 text-sm text-slate-400"><Loader2 className="h-4 w-4 animate-spin" /> Loading channels…</div>
      ) : loadError ? (
        <div className="rounded-lg border border-red-500/30 bg-red-500/5 p-4 text-sm text-red-300">
          {loadError} <button className="ml-2 underline" onClick={load}>Try again</button>
        </div>
      ) : channels.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-800 bg-slate-950 p-6 text-center">
          <Send className="mx-auto mb-2 h-6 w-6 text-slate-600" />
          <p className="text-sm text-slate-400">No channels yet. Add one, then send a test to check it works.</p>
        </div>
      ) : (
        <ul className="divide-y divide-slate-800 rounded-lg border border-slate-800 bg-slate-950">
          {channels.map(channel => {
            const Icon = typeInfo(channel.type).icon;
            const working = busy === channel.id;
            return (
              <li key={channel.id} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Icon className="h-4 w-4 text-slate-400" aria-hidden />
                    <span className="font-medium text-slate-200">{channel.name}</span>
                    <span className="text-xs text-slate-500">{typeInfo(channel.type).label}</span>
                    {!channel.confirmed && <Badge variant="outline" className="border-amber-500/40 text-amber-400">Waiting for confirmation</Badge>}
                    {channel.last_status === 'ok' && <Badge variant="outline" className="border-green-500/40 text-green-400">Working</Badge>}
                    {channel.last_status === 'failed' && <Badge variant="outline" className="border-red-500/40 text-red-400">Last send failed</Badge>}
                  </div>
                  <p className="break-all font-mono text-xs text-slate-500">{channel.target}</p>
                  {channel.header_names.length > 0 && (
                    <p className="text-xs text-slate-500">Custom headers: {channel.header_names.join(', ')} (values hidden)</p>
                  )}
                  {channel.disabled_reason && <p className="text-xs text-amber-400">{channel.disabled_reason}</p>}
                  {channel.last_status === 'failed' && channel.last_error && !channel.disabled_reason && (
                    <p className="text-xs text-red-400">{channel.last_error}</p>
                  )}
                  {channel.last_status_at && (
                    <p className="text-xs text-slate-500">Last send {formatDistanceToNow(new Date(channel.last_status_at), { addSuffix: true })}</p>
                  )}
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <label className="flex items-center gap-2 text-xs text-slate-400" title={channel.confirmed ? undefined : 'Confirm the address first'}>
                    <Switch checked={channel.enabled} disabled={working || !channel.confirmed} onCheckedChange={checked => toggle(channel, checked)} aria-label={`Turn ${channel.name} ${channel.enabled ? 'off' : 'on'}`} />
                    {channel.enabled ? 'On' : 'Off'}
                  </label>
                  {channel.confirmed ? (
                    <Button variant="outline" size="sm" className="border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800" disabled={working} onClick={() => sendTest(channel)}>
                      {working ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4" />}
                      Send test
                    </Button>
                  ) : (
                    <Button variant="outline" size="sm" className="border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800" disabled={working} onClick={() => resendConfirmation(channel)}>
                      <Mail className="mr-2 h-4 w-4" />
                      Resend link
                    </Button>
                  )}
                  {channel.type === 'webhook' && (
                    <Button variant="outline" size="sm" className="border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800" disabled={working} onClick={() => rotateSecret(channel)} title="Create a new signing secret. The old one stops working at once.">
                      <RefreshCw className="mr-2 h-4 w-4" />
                      New secret
                    </Button>
                  )}
                  <Button variant="outline" size="sm" className="border-red-500/50 text-red-400 hover:bg-red-500/10 hover:text-red-300" disabled={working} onClick={() => setDeleteTarget(channel)} aria-label={`Delete ${channel.name}`}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {!loading && deliveries.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-medium text-slate-300">Recent deliveries</h4>
            <button className="text-xs text-cyan-400 hover:underline" onClick={loadDeliveries}>Refresh</button>
          </div>
          <div className="overflow-x-auto rounded-lg border border-slate-800">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-950 text-slate-500">
                <tr><th className="px-3 py-2 font-medium">When</th><th className="px-3 py-2 font-medium">Channel</th><th className="px-3 py-2 font-medium">Message</th><th className="px-3 py-2 font-medium">Result</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {deliveries.map(d => (
                  <tr key={d.id} className="text-slate-300">
                    <td className="whitespace-nowrap px-3 py-2 text-slate-500">{formatDistanceToNow(new Date(d.created_at), { addSuffix: true })}</td>
                    <td className="px-3 py-2">{d.channel_name}</td>
                    <td className="px-3 py-2">{d.kind === 'test' ? 'Test' : d.title}</td>
                    <td className="px-3 py-2">
                      {d.status === 'delivered' && <span className="inline-flex items-center gap-1 text-green-400"><Check className="h-3 w-3" /> Delivered</span>}
                      {d.status === 'retrying' && <span className="text-amber-400">Retrying (attempt {d.attempts})</span>}
                      {d.status === 'pending' && <span className="text-slate-400">Sending</span>}
                      {d.status === 'failed' && <span className="inline-flex items-center gap-1 text-red-400" title={d.error ?? undefined}><X className="h-3 w-3" /> {d.error ?? 'Failed'}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Add */}
      <Dialog open={addOpen} onOpenChange={open => !adding && setAddOpen(open)}>
        <DialogContent className="border-slate-800 bg-slate-900 text-slate-100 sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Add an alert channel</DialogTitle>
            <DialogDescription className="text-slate-400">Send a test after adding it, to check messages arrive.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <fieldset>
              <legend className="mb-2 text-sm text-slate-300">Type</legend>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {TYPES.map(t => (
                  <button
                    key={t.id}
                    type="button"
                    aria-pressed={type === t.id}
                    onClick={() => { setType(t.id); setTarget(''); setAddError(''); }}
                    className={`flex items-center gap-2 rounded-md border px-3 py-2 text-sm ${type === t.id ? 'border-cyan-500 bg-cyan-500/10 text-cyan-300' : 'border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-700'}`}
                  >
                    <t.icon className="h-4 w-4" aria-hidden />
                    {t.label}
                  </button>
                ))}
              </div>
            </fieldset>
            <div className="space-y-2">
              <Label htmlFor="channel-name" className="text-slate-300">Name</Label>
              <Input id="channel-name" value={name} maxLength={60} onChange={e => setName(e.target.value)} placeholder="e.g. SOC on-call" className="border-slate-800 bg-slate-950 text-slate-100" />
            </div>
            <div className="space-y-2">
              <Label htmlFor="channel-target" className="text-slate-300">{type === 'email' ? 'Email address' : 'Webhook URL'}</Label>
              <Input
                id="channel-target"
                type={type === 'email' ? 'email' : 'url'}
                value={target}
                onChange={e => setTarget(e.target.value)}
                placeholder={info.placeholder}
                autoComplete="off"
                spellCheck={false}
                className="border-slate-800 bg-slate-950 font-mono text-xs text-slate-100"
              />
              <p className="text-xs text-slate-500">{info.help}</p>
            </div>
            {type === 'webhook' && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-sm text-slate-300">Custom headers <span className="text-xs text-slate-500">(optional, stored encrypted)</span></span>
                  <Button type="button" variant="ghost" size="sm" className="text-cyan-400" disabled={headers.length >= 5} onClick={() => setHeaders(h => [...h, { name: '', value: '' }])}>
                    <Plus className="mr-1 h-3 w-3" /> Header
                  </Button>
                </div>
                {headers.map((header, i) => (
                  <div key={i} className="flex gap-2">
                    <Input aria-label="Header name" value={header.name} placeholder="Authorization" onChange={e => setHeaders(h => h.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} className="border-slate-800 bg-slate-950 font-mono text-xs text-slate-100" />
                    <Input aria-label="Header value" type="password" value={header.value} placeholder="value" autoComplete="off" onChange={e => setHeaders(h => h.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} className="border-slate-800 bg-slate-950 font-mono text-xs text-slate-100" />
                    <Button type="button" variant="ghost" size="sm" aria-label="Remove header" onClick={() => setHeaders(h => h.filter((_, j) => j !== i))}><X className="h-4 w-4" /></Button>
                  </div>
                ))}
              </div>
            )}
            {addError && <p role="alert" className="text-sm text-red-400">{addError}</p>}
          </div>
          <DialogFooter className="gap-2">
            <Button variant="ghost" onClick={() => setAddOpen(false)} disabled={adding} className="text-slate-300">Cancel</Button>
            <Button onClick={add} disabled={adding || !canAdd} className="bg-cyan-500 font-semibold text-slate-950 hover:bg-cyan-600">
              {adding && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Add channel
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Signing secret, shown once */}
      <Dialog open={secret !== null} onOpenChange={open => { if (!open) setSecret(null); }}>
        <DialogContent className="border-slate-800 bg-slate-900 text-slate-100 sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Copy the signing secret</DialogTitle>
            <DialogDescription className="text-slate-400">Use it to check that requests really come from WhatCyber. This is the only time it is shown.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 break-all rounded-md border border-slate-800 bg-slate-950 p-3 font-mono text-xs text-slate-100">{secret}</code>
              <Button variant="outline" size="sm" onClick={async () => { if (secret) { await navigator.clipboard.writeText(secret); setCopied(true); } }} className="shrink-0 border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800">
                {copied ? <Check className="mr-1 h-4 w-4 text-green-400" /> : <Copy className="mr-1 h-4 w-4" />}
                {copied ? 'Copied' : 'Copy'}
              </Button>
            </div>
            <div className="flex items-start gap-2 rounded-lg border border-slate-800 bg-slate-950 p-3 text-xs text-slate-400">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-yellow-400" />
              <span>
                Each request has a <code className="text-slate-300">WhatCyber-Signature: t=…,v1=…</code> header. Compute HMAC-SHA256 of
                {' '}<code className="text-slate-300">{'{t}.{raw body}'}</code> with this secret, compare it with v1, and reject timestamps older than five minutes.
              </span>
            </div>
          </div>
          <DialogFooter>
            <Button onClick={() => setSecret(null)} className="bg-cyan-500 font-semibold text-slate-950 hover:bg-cyan-600">I have saved it</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete */}
      <AlertDialog open={deleteTarget !== null} onOpenChange={open => { if (!open && !busy) setDeleteTarget(null); }}>
        <AlertDialogContent className="border-slate-800 bg-slate-900 text-slate-100">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete "{deleteTarget?.name}"?</AlertDialogTitle>
            <AlertDialogDescription className="text-slate-400">Alerts stop going to this channel, and its delivery history is deleted.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy !== null} className="border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800">Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={e => { e.preventDefault(); remove(); }} disabled={busy !== null} className="bg-red-600 text-white hover:bg-red-700">
              Delete channel
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
