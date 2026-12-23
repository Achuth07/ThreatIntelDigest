import type { Context, Hono } from 'hono';
import { sql } from 'drizzle-orm';
import { getDb } from '../../db.js';
import { errorBody } from '../lib/responses.js';
import { hit, rateLimitHeaders, type Limit } from '../rate-limit.js';
import type { ApiEnv } from '../app.js';
import { ProjectError, resolveProject } from '../../projects.js';
import type { Project } from '../../../shared/projects.js';
import { CHANNEL_TYPES, ChannelValidationError, MAX_CHANNELS, testMessage, type ChannelType } from '../../notifications/channels.js';
import { encryptionConfigured, verifyUnsubscribeToken } from '../../notifications/crypto.js';
import { checkAlertSettings } from '../../../shared/alerts.js';
import { getAlertSettings, saveAlertSettings } from '../../notifications/alert-settings.js';
import {
  ChannelLimitError, ChannelStateError, confirmByToken, createChannel, deleteChannel, deliver, getChannel, listChannels, listDeliveries,
  resendConfirmation, rotateSigningSecret, serializeChannel, unsubscribeChannel, updateChannel,
} from '../../notifications/service.js';

// Notification channels in Settings (WHA-81). Plain routes, so they stay out of the public OpenAPI
// spec until WHA-92 exposes them through the API. Like key management they need the site session,
// and while the v1 API is admin-only, so are these. The confirm and unsubscribe links in emails
// are public (app.ts lets them past the auth check) and are limited per IP like everything else.

// Email costs money and has a daily cap at Resend, and a test send makes our server call a URL
// someone typed, so both are limited per user.
const TEST_LIMITS: Limit[] = [{ name: 'notify-test-hour', max: 10, windowSeconds: 3600 }];
const CONFIRM_LIMITS: Limit[] = [
  { name: 'notify-confirm-hour', max: 3, windowSeconds: 3600 },
  { name: 'notify-confirm-day', max: 10, windowSeconds: 86_400 },
];
const CREATE_LIMITS: Limit[] = [{ name: 'notify-create-day', max: 30, windowSeconds: 86_400 }];

// Where links in emails point. api.whatcyber.com serves only the API, so links go to the site.
export function siteUrl(c: Context): string {
  const configured = process.env.PUBLIC_SITE_URL?.replace(/\/$/, '');
  if (configured) return configured;
  const url = new URL(c.req.url);
  if (url.hostname === 'api.whatcyber.com' || url.hostname === 'whatcyber.com') return 'https://www.whatcyber.com';
  return url.origin;
}

function requireSession(c: Context<ApiEnv>) {
  if (c.get('admin')?.via !== 'session') {
    return c.json(errorBody(c, 'session_required', 'Manage alert channels in Settings while signed in. API keys cannot change them.'), 403);
  }
  if (!encryptionConfigured()) {
    console.error('[notifications] NOTIFICATION_ENCRYPTION_KEY is missing or invalid');
    return c.json(errorBody(c, 'unavailable', 'Alert channels are not available right now.'), 503);
  }
  return null;
}

async function limited(c: Context<ApiEnv>, limits: Limit[], message: string) {
  const results = await hit(getDb(), `user:${c.get('admin').userId}`, limits);
  if (!results.some(r => r.exceeded)) return null;
  for (const [key, value] of Object.entries(rateLimitHeaders(results))) c.header(key, value);
  return c.json(errorBody(c, 'rate_limited', message), 429);
}

async function projectFor(c: Context<ApiEnv>, projectId: unknown): Promise<Project | Response> {
  try {
    return await resolveProject(getDb() as any, c.get('admin').userId, projectId);
  } catch (error) {
    if (!(error instanceof ProjectError)) throw error;
    return error.status === 404
      ? c.json(errorBody(c, 'not_found', error.message), 404)
      : invalid(c, 'project', error.message);
  }
}

const invalid = (c: Context<ApiEnv>, field: string, message: string) =>
  c.json(errorBody(c, 'validation_error', message, { fields: [{ field, message }] }), 400);
const notFound = (c: Context<ApiEnv>) => c.json(errorBody(c, 'not_found', 'No such channel.'), 404);

async function body(c: Context<ApiEnv>): Promise<Record<string, unknown>> {
  const parsed = await c.req.json().catch(() => null);
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
}

export function registerAccountChannelRoutes(v1: Hono<ApiEnv>) {
  v1.get('/account/channels', async c => {
    const denied = requireSession(c); if (denied) return denied;
    c.header('Cache-Control', 'no-store');
    // ?project=<id> lists one project's channels (WHA-83); without it, all of the user's.
    let projectId: string | undefined;
    if (c.req.query('project')) {
      const project = await projectFor(c, c.req.query('project'));
      if (project instanceof Response) return project;
      projectId = project.id;
    }
    const rows = await listChannels(getDb(), c.get('admin').userId, projectId);
    return c.json({ channels: rows.map(serializeChannel), max_channels: MAX_CHANNELS, types: CHANNEL_TYPES });
  });

  // Which CVE changes in followed technology are worth an alert (WHA-82).
  v1.get('/account/alert-settings', async c => {
    const denied = requireSession(c); if (denied) return denied;
    c.header('Cache-Control', 'no-store');
    return c.json({ settings: await getAlertSettings(getDb(), c.get('admin').userId) });
  });

  v1.put('/account/alert-settings', async c => {
    const denied = requireSession(c); if (denied) return denied;
    const checked = checkAlertSettings(await body(c));
    if (!checked.ok) return invalid(c, checked.field, checked.message);
    await saveAlertSettings(getDb(), c.get('admin').userId, checked.settings);
    return c.json({ settings: checked.settings });
  });

  v1.get('/account/channels/deliveries', async c => {
    const denied = requireSession(c); if (denied) return denied;
    const limit = Number(c.req.query('limit') ?? 25);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) return invalid(c, 'limit', 'limit must be a whole number from 1 to 100.');
    c.header('Cache-Control', 'no-store');
    return c.json({ deliveries: await listDeliveries(getDb(), c.get('admin').userId, limit) });
  });

  v1.post('/account/channels', async c => {
    const denied = requireSession(c); if (denied) return denied;
    const input = await body(c);
    const type = input.type as ChannelType;
    if (!CHANNEL_TYPES.includes(type)) return invalid(c, 'type', `type must be one of ${CHANNEL_TYPES.join(', ')}.`);
    const name = input.name;
    if (typeof name !== 'string') return invalid(c, 'name', 'Give the channel a name.');
    const tooMany = await limited(c, type === 'email' ? [...CREATE_LIMITS, ...CONFIRM_LIMITS] : CREATE_LIMITS, 'Too many channels added recently. Try again later.');
    if (tooMany) return tooMany;

    const db = getDb();
    const admin = c.get('admin');
    const { rows } = await db.execute(sql`SELECT email, google_id IS NOT NULL AS google FROM users WHERE id = ${admin.userId}`);
    if (!rows[0]) return c.json(errorBody(c, 'forbidden', 'Account not found.'), 403);
    // The project the channel sends alerts for (WHA-83); the default project when none is given.
    const project = await projectFor(c, input.project);
    if (project instanceof Response) return project;
    try {
      const created = await createChannel(db, { id: admin.userId, email: String(rows[0].email ?? ""), google: rows[0].google === true },
        { projectId: project.id, type, name, url: input.url, email: input.email, headers: input.headers }, siteUrl(c));
      console.log(`[notifications] user ${admin.userId} added ${type} channel ${created.row.id}`);
      return c.json({
        channel: serializeChannel(created.row),
        ...(created.signingSecret ? { signing_secret: created.signingSecret } : {}),
        ...(created.confirmationSent !== undefined ? { confirmation_sent: created.confirmationSent } : {}),
        ...(created.confirmationError ? { confirmation_error: created.confirmationError } : {}),
      }, 201);
    } catch (error) {
      if (error instanceof ChannelValidationError) return invalid(c, error.field, error.message);
      if (error instanceof ChannelLimitError) return c.json(errorBody(c, 'channel_limit', error.message), 409);
      throw error;
    }
  });

  v1.patch('/account/channels/:id', async c => {
    const denied = requireSession(c); if (denied) return denied;
    const db = getDb();
    const row = await getChannel(db, c.get('admin').userId, c.req.param('id'));
    if (!row) return notFound(c);
    const input = await body(c);
    if (input.name !== undefined && typeof input.name !== 'string') return invalid(c, 'name', 'name must be text.');
    if (input.enabled !== undefined && typeof input.enabled !== 'boolean') return invalid(c, 'enabled', 'enabled must be true or false.');
    try {
      const updated = await updateChannel(db, row, { name: input.name as string | undefined, enabled: input.enabled as boolean | undefined });
      return c.json({ channel: serializeChannel(updated) });
    } catch (error) {
      if (error instanceof ChannelValidationError) return invalid(c, error.field, error.message);
      if (error instanceof ChannelStateError) return c.json(errorBody(c, 'verification_required', error.message), 409);
      throw error;
    }
  });

  v1.delete('/account/channels/:id', async c => {
    const denied = requireSession(c); if (denied) return denied;
    if (!(await deleteChannel(getDb(), c.get('admin').userId, c.req.param('id')))) return notFound(c);
    return c.body(null, 204);
  });

  // Sends a test message now and reports the result. Works on a turned-off channel too, so it can
  // be checked before it is turned back on; an unconfirmed email address gets nothing.
  v1.post('/account/channels/:id/test', async c => {
    const denied = requireSession(c); if (denied) return denied;
    const db = getDb();
    const row = await getChannel(db, c.get('admin').userId, c.req.param('id'));
    if (!row) return notFound(c);
    if (row.confirmed_at === null) return c.json(errorBody(c, 'verification_required', 'Confirm the email address first: use the link in the confirmation email.'), 409);
    const tooMany = await limited(c, TEST_LIMITS, 'Too many test sends. Try again in an hour.');
    if (tooMany) return tooMany;
    const site = siteUrl(c);
    const delivery = await deliver(db, row, testMessage(site, row.name), 'test', site);
    const refreshed = await getChannel(db, row.user_id, row.id);
    return c.json({ delivery, channel: serializeChannel(refreshed ?? row) });
  });

  v1.post('/account/channels/:id/confirmation', async c => {
    const denied = requireSession(c); if (denied) return denied;
    const db = getDb();
    const row = await getChannel(db, c.get('admin').userId, c.req.param('id'));
    if (!row) return notFound(c);
    if (row.type !== 'email' || row.confirmed_at !== null) return c.json(errorBody(c, 'validation_error', 'This channel does not need confirming.'), 409);
    const tooMany = await limited(c, CONFIRM_LIMITS, 'Too many confirmation emails. Try again later.');
    if (tooMany) return tooMany;
    const sent = await resendConfirmation(db, row, siteUrl(c));
    if (!sent.ok) return c.json(errorBody(c, 'unavailable', `The confirmation email could not be sent: ${sent.error}`), 502);
    return c.json({ channel: serializeChannel((await getChannel(db, row.user_id, row.id))!), confirmation_sent: true });
  });

  v1.post('/account/channels/:id/signing-secret', async c => {
    const denied = requireSession(c); if (denied) return denied;
    const db = getDb();
    const row = await getChannel(db, c.get('admin').userId, c.req.param('id'));
    if (!row) return notFound(c);
    if (row.type !== 'webhook') return c.json(errorBody(c, 'validation_error', 'Only webhook channels have a signing secret.'), 409);
    const signingSecret = await rotateSigningSecret(db, row);
    console.log(`[notifications] user ${row.user_id} rotated the signing secret of channel ${row.id}`);
    return c.json({ signing_secret: signingSecret });
  });
}

// --- Public links in emails ---------------------------------------------------------------

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

function page(c: Context, status: 200 | 400 | 404, title: string, message: string, form?: { button: string }) {
  c.header('Cache-Control', 'no-store');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'");
  const action = form ? `<form method="post"><button type="submit">${escapeHtml(form.button)}</button></form>` : '';
  return c.html(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)} · WhatCyber</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0f1419;color:#e2e8f0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif}
main{max-width:440px;padding:32px;border:1px solid #1e293b;border-radius:12px;background:#0a0f1f}h1{font-size:20px;margin:0 0 12px}p{line-height:1.5;color:#cbd5e1}
button{margin-top:8px;background:#06b6d4;color:#0a0f1f;border:0;border-radius:6px;padding:10px 18px;font-weight:600;font-size:15px;cursor:pointer}a{color:#22d3ee}</style></head>
<body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>${action}<p><a href="/settings">Go to WhatCyber settings</a></p></main></body></html>`, status);
}

export function registerNotificationLinkRoutes(v1: Hono<ApiEnv>) {
  // GET shows a button and POST acts, so mail scanners that open links do not confirm addresses.
  v1.get('/notifications/confirm', c => {
    if (!c.req.query('token')) return page(c, 400, 'Link incomplete', 'This confirmation link is missing its token. Copy the whole link from the email.');
    return page(c, 200, 'Confirm your alert email', 'Confirm that you want WhatCyber alerts sent to this address.', { button: 'Confirm address' });
  });
  v1.post('/notifications/confirm', async c => {
    const name = await confirmByToken(getDb(), c.req.query('token') ?? '');
    if (!name) return page(c, 404, 'Link expired', 'This confirmation link has expired or was already used. Send a new one from Settings.');
    return page(c, 200, 'Address confirmed', `Alerts for the channel "${name}" will now be sent to this address.`);
  });

  v1.get('/notifications/unsubscribe', c => {
    if (!verifyUnsubscribeToken(c.req.query('token') ?? '')) return page(c, 400, 'Link not valid', 'This unsubscribe link is not valid. Turn the channel off in Settings instead.');
    return page(c, 200, 'Unsubscribe', 'Stop sending WhatCyber alerts from this channel to this address?', { button: 'Unsubscribe' });
  });
  // Also the RFC 8058 one-click target: mail providers POST "List-Unsubscribe=One-Click" here.
  v1.post('/notifications/unsubscribe', async c => {
    const channelId = verifyUnsubscribeToken(c.req.query('token') ?? '');
    if (!channelId) return page(c, 400, 'Link not valid', 'This unsubscribe link is not valid. Turn the channel off in Settings instead.');
    const name = await unsubscribeChannel(getDb(), channelId);
    console.log(`[notifications] channel ${channelId} unsubscribed by email link`);
    return page(c, 200, 'Unsubscribed', name ? `The channel "${name}" is turned off. Turn it back on in Settings at any time.` : 'This channel no longer exists, so nothing more will be sent.');
  });
}
