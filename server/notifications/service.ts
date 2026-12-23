import { randomUUID } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import {
  ChannelValidationError, MAX_CHANNELS, discordPayload, normaliseEmail, normaliseHeaders, normaliseUrl, slackPayload, targetHint,
  teamsPayload, webhookPayload, type ChannelConfig, type ChannelType, type EmailConfig, type NotificationMessage, type WebhookConfig,
} from './channels.js';
import { decryptConfig, encryptConfig, hashToken, newConfirmToken, newSigningSecret, signWebhook, unsubscribeToken } from './crypto.js';
import { channelDisabledEmail, confirmationEmail, notificationEmail, resendSender, type EmailSender } from './email.js';
import { createSafeTransport, resolvePublicAddress, UnsafeUrlError, type PostResult, type Resolver, type Transport } from './safe-fetch.js';
import { ensureDefaultProject } from '../projects.js';

// Notification channels (WHA-81): storing them, confirming email addresses, and delivering
// messages with retries. The alert engine (alerts.ts, WHA-82) writes its messages with
// queueAlert(), and processDueRetries() sends them.

interface Executor { execute(query: SQL): Promise<{ rows: any[] }> }

export const USER_AGENT = 'WhatCyber-Webhooks/1.0 (+https://www.whatcyber.com/docs)';
// Waits before each retry of an alert: 1 min, 5 min, 30 min, 2 h, 8 h. Six attempts in all.
export const RETRY_DELAYS_SECONDS = [60, 300, 1800, 7200, 28_800];
export const MAX_ATTEMPTS = RETRY_DELAYS_SECONDS.length + 1;
// Alerts in a row that failed after every retry before the channel is turned off.
export const DISABLE_AFTER_FAILURES = 3;
export const CONFIRM_TTL_HOURS = 24;
export const DELIVERY_RETENTION_DAYS = 30;

// Swapped out by tests, so nothing leaves the machine.
let transport: Transport = createSafeTransport();
let sendEmail: EmailSender = resendSender;
let resolver: Resolver | undefined;
export function setNotificationIoForTests(io: { transport?: Transport; email?: EmailSender; resolver?: Resolver } | null) {
  transport = io?.transport ?? createSafeTransport(io?.resolver);
  sendEmail = io?.email ?? resendSender;
  resolver = io?.resolver;
}

/** The email sender in use, so other features (WHA-87 invitations) send the same way and tests catch them. */
export const currentEmailSender = (): EmailSender => sendEmail;

export interface ChannelRow {
  id: string;
  user_id: number;
  /** The project whose alerts the channel receives (WHA-83). */
  project_id: string;
  type: ChannelType;
  name: string;
  config_encrypted: string;
  target_hint: string;
  header_names: string[];
  enabled: boolean;
  confirmed_at: Date | string | null;
  confirm_expires_at: Date | string | null;
  last_status: 'ok' | 'failed' | null;
  last_status_at: Date | string | null;
  last_error: string | null;
  consecutive_failures: number;
  disabled_reason: string | null;
  is_account_email: boolean;
  created_at: Date | string;
}

const iso = (value: Date | string | null) => (value ? new Date(value).toISOString() : null);

// The only shape that leaves the server. No URL, header value, address hash or secret.
export function serializeChannel(row: ChannelRow) {
  return {
    id: row.id,
    project_id: row.project_id,
    type: row.type,
    name: row.name,
    target: row.target_hint,
    header_names: row.header_names ?? [],
    enabled: row.enabled,
    confirmed: row.confirmed_at !== null,
    confirmation_expires_at: row.confirmed_at ? null : iso(row.confirm_expires_at),
    last_status: row.last_status,
    last_status_at: iso(row.last_status_at),
    last_error: row.last_error,
    consecutive_failures: row.consecutive_failures,
    disabled_reason: row.disabled_reason,
    created_at: iso(row.created_at)!,
  };
}
export type ChannelSummary = ReturnType<typeof serializeChannel>;

export function serializeDelivery(row: any) {
  return {
    id: row.id,
    channel_id: row.channel_id,
    channel_name: row.channel_name ?? null,
    channel_type: row.channel_type ?? null,
    kind: row.kind,
    title: row.title,
    status: row.status,
    attempts: row.attempts,
    response_status: row.response_status,
    error: row.error,
    next_attempt_at: iso(row.next_attempt_at),
    created_at: iso(row.created_at)!,
    completed_at: iso(row.completed_at),
  };
}

export class ChannelLimitError extends Error {}

const CHANNEL_COLUMNS = sql`id, user_id, project_id, type, name, config_encrypted, target_hint, header_names, enabled, confirmed_at, confirm_expires_at,
  last_status, last_status_at, last_error, consecutive_failures, disabled_reason, is_account_email, created_at`;

/** The user's channels, or only those of one project. */
export async function listChannels(db: Executor, userId: number, projectId?: string): Promise<ChannelRow[]> {
  const { rows } = await db.execute(sql`
    SELECT ${CHANNEL_COLUMNS} FROM notification_channels
    WHERE user_id = ${userId} ${projectId ? sql`AND project_id = ${projectId}::uuid` : sql``}
    ORDER BY created_at`);
  return rows;
}

export async function getChannel(db: Executor, userId: number, id: string): Promise<ChannelRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const { rows } = await db.execute(sql`SELECT ${CHANNEL_COLUMNS} FROM notification_channels WHERE id = ${id}::uuid AND user_id = ${userId}`);
  return rows[0] ?? null;
}

/** projectId: one of the user's projects, already checked by the caller (server/projects.ts). */
export interface NewChannelInput { projectId: string; type: ChannelType; name: string; url?: unknown; email?: unknown; headers?: unknown }
export interface Account { id: number; email: string; google: boolean }

// Creates a channel. Webhook channels return their signing secret once; email channels to an
// address other than the account's own (Google-verified) one wait for confirmation.
export async function createChannel(db: Executor, account: Account, input: NewChannelInput, siteUrl: string): Promise<{ row: ChannelRow; signingSecret?: string; confirmationSent?: boolean; confirmationError?: string }> {
  const name = input.name.trim();
  if (!name || name.length > 60) throw new ChannelValidationError('name', 'Give the channel a name of up to 60 characters.');

  let config: ChannelConfig;
  let signingSecret: string | undefined;
  let confirmed = true;
  if (input.type === 'email') {
    const email = normaliseEmail(input.email);
    config = { email };
    confirmed = account.google && email.toLowerCase() === account.email.trim().toLowerCase();
  } else {
    const url = normaliseUrl(input.type, input.url);
    try {
      await resolvePublicAddress(new URL(url), resolver);
    } catch (error) {
      throw new ChannelValidationError('url', error instanceof UnsafeUrlError ? error.message : 'Could not check that URL.');
    }
    if (input.type === 'webhook') {
      signingSecret = newSigningSecret();
      config = { url, headers: normaliseHeaders(input.headers), signingSecret };
    } else {
      config = { url };
    }
  }

  const { rows: count } = await db.execute(sql`SELECT count(*)::int AS n FROM notification_channels WHERE user_id = ${account.id}`);
  if (count[0].n >= MAX_CHANNELS) throw new ChannelLimitError(`You can have at most ${MAX_CHANNELS} channels. Delete one first.`);

  const id = randomUUID();
  const confirm = confirmed ? null : newConfirmToken();
  const headerNames = input.type === 'webhook' ? Object.keys((config as WebhookConfig).headers) : [];
  const { rows } = await db.execute(sql`
    INSERT INTO notification_channels (id, user_id, project_id, type, name, config_encrypted, target_hint, header_names, enabled,
      confirmed_at, confirm_token_hash, confirm_expires_at)
    VALUES (${id}::uuid, ${account.id}, ${input.projectId}::uuid, ${input.type}, ${name}, ${encryptConfig(id, config)}, ${targetHint(input.type, config)},
      ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(headerNames)}::jsonb)),
      ${confirmed}, ${confirmed ? sql`now()` : sql`NULL`}, ${confirm?.hash ?? null},
      ${confirm ? sql`now() + make_interval(hours => ${CONFIRM_TTL_HOURS})` : sql`NULL`})
    RETURNING ${CHANNEL_COLUMNS}
  `);
  const row: ChannelRow = { ...rows[0], header_names: headerNames };
  if (!confirm) return { row, signingSecret };
  const sent = await sendEmail(confirmationEmail((config as EmailConfig).email, confirmUrl(siteUrl, confirm.token), name));
  return { row, confirmationSent: sent.ok, ...(sent.ok ? {} : { confirmationError: sent.error }) };
}

const confirmUrl = (siteUrl: string, token: string) => `${siteUrl}/api/v1/notifications/confirm?token=${encodeURIComponent(token)}`;
export const unsubscribeUrl = (siteUrl: string, channelId: string) => `${siteUrl}/api/v1/notifications/unsubscribe?token=${encodeURIComponent(unsubscribeToken(channelId))}`;

export async function resendConfirmation(db: Executor, row: ChannelRow, siteUrl: string): Promise<PostResult> {
  const confirm = newConfirmToken();
  await db.execute(sql`
    UPDATE notification_channels SET confirm_token_hash = ${confirm.hash}, confirm_expires_at = now() + make_interval(hours => ${CONFIRM_TTL_HOURS}), updated_at = now()
    WHERE id = ${row.id}::uuid AND confirmed_at IS NULL
  `);
  const { email } = decryptConfig<EmailConfig>(row.id, row.config_encrypted);
  return sendEmail(confirmationEmail(email, confirmUrl(siteUrl, confirm.token), row.name));
}

// Uses a confirmation link. Returns the channel name, or null for an unknown or expired token.
export async function confirmByToken(db: Executor, token: string): Promise<string | null> {
  if (!token || token.length > 100) return null;
  const { rows } = await db.execute(sql`
    UPDATE notification_channels
    SET confirmed_at = now(), enabled = true, confirm_token_hash = NULL, confirm_expires_at = NULL, updated_at = now()
    WHERE confirm_token_hash = ${hashToken(token)} AND confirm_expires_at > now()
    RETURNING name, user_id, is_account_email
  `);
  if (rows[0]) await mirrorToPreference(db, rows[0], true);
  return rows[0]?.name ?? null;
}

// The "Watchlist Alerts" switch and the account email channel are two views of one setting, so a
// change to the channel is written back to the switch (WHA-82).
async function mirrorToPreference(db: Executor, row: { user_id: number; is_account_email: boolean }, on: boolean) {
  if (row.is_account_email) await db.execute(sql`UPDATE user_preferences SET email_watchlist_alerts = ${on} WHERE user_id = ${row.user_id}`);
}

// Applies the "Watchlist Alerts" switch: a channel for the account's own address, created the first
// time it is turned on. An address Google has not verified gets a confirmation link first.
export async function syncAccountEmail(db: Executor, userId: number, on: boolean, siteUrl: string): Promise<void> {
  const channels = await listChannels(db, userId);
  let channel = channels.find(c => c.is_account_email);
  if (!on) {
    if (channel?.enabled) await db.execute(sql`UPDATE notification_channels SET enabled = false, updated_at = now() WHERE id = ${channel.id}::uuid`);
    return;
  }
  let created = false;
  if (!channel) {
    const { rows } = await db.execute(sql`SELECT email, google_id IS NOT NULL AS google FROM users WHERE id = ${userId}`);
    if (!rows[0]) return;
    const email = String(rows[0].email);
    // Someone who already added this address by hand should not get every alert twice.
    channel = channels.find(c => c.type === 'email' && c.target_hint.toLowerCase() === email.trim().toLowerCase());
    if (!channel) {
      // The switch's channel gets the alerts of the user's default project (WHA-83).
      const project = await ensureDefaultProject(db, userId);
      channel = (await createChannel(db, { id: userId, email, google: rows[0].google === true }, { projectId: project.id, type: 'email', name: 'Account email', email }, siteUrl)).row;
      created = true;
    }
    await db.execute(sql`UPDATE notification_channels SET is_account_email = true WHERE id = ${channel.id}::uuid`);
  }
  const expired = channel.confirmed_at === null && channel.confirm_expires_at !== null && new Date(channel.confirm_expires_at!) < new Date();
  if (!created && expired) await resendConfirmation(db, channel, siteUrl);
  if (channel.confirmed_at !== null && !channel.enabled) await updateChannel(db, channel, { enabled: true });
}

// One-click unsubscribe: turns the channel off. Returns its name, or null if it no longer exists.
export async function unsubscribeChannel(db: Executor, channelId: string): Promise<string | null> {
  const { rows } = await db.execute(sql`
    UPDATE notification_channels
    SET enabled = false, disabled_reason = CASE WHEN enabled THEN 'Unsubscribed from an email.' ELSE disabled_reason END, updated_at = now()
    WHERE id = ${channelId}::uuid RETURNING name, user_id, is_account_email
  `);
  if (rows[0]) await mirrorToPreference(db, rows[0], false);
  return rows[0]?.name ?? null;
}

export class ChannelStateError extends Error {}

export async function updateChannel(db: Executor, row: ChannelRow, input: { name?: string; enabled?: boolean }): Promise<ChannelRow> {
  if (input.name !== undefined && (!input.name.trim() || input.name.trim().length > 60)) {
    throw new ChannelValidationError('name', 'Give the channel a name of up to 60 characters.');
  }
  if (input.enabled === true && row.confirmed_at === null) {
    throw new ChannelStateError('Confirm the email address first: use the link in the confirmation email.');
  }
  // Turning a channel back on clears the failure count, so it gets a fresh start.
  const { rows } = await db.execute(sql`
    UPDATE notification_channels SET
      name = ${input.name?.trim() ?? row.name},
      enabled = ${input.enabled ?? row.enabled},
      consecutive_failures = CASE WHEN ${input.enabled === true} THEN 0 ELSE consecutive_failures END,
      disabled_reason = CASE WHEN ${input.enabled === true} THEN NULL ELSE disabled_reason END,
      updated_at = now()
    WHERE id = ${row.id}::uuid
    RETURNING ${CHANNEL_COLUMNS}
  `);
  if (input.enabled !== undefined) await mirrorToPreference(db, row, input.enabled);
  return rows[0];
}

export async function deleteChannel(db: Executor, userId: number, id: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return false;
  const { rows } = await db.execute(sql`DELETE FROM notification_channels WHERE id = ${id}::uuid AND user_id = ${userId} RETURNING user_id, is_account_email`);
  if (rows[0]) await mirrorToPreference(db, rows[0], false);
  return rows.length === 1;
}

// A new signing secret for a webhook channel. The old one stops working at once.
export async function rotateSigningSecret(db: Executor, row: ChannelRow): Promise<string> {
  const config = decryptConfig<WebhookConfig>(row.id, row.config_encrypted);
  const signingSecret = newSigningSecret();
  await db.execute(sql`
    UPDATE notification_channels SET config_encrypted = ${encryptConfig(row.id, { ...config, signingSecret })}, updated_at = now()
    WHERE id = ${row.id}::uuid
  `);
  return signingSecret;
}

export async function listDeliveries(db: Executor, userId: number, limit: number) {
  const { rows } = await db.execute(sql`
    SELECT d.*, c.name AS channel_name, c.type AS channel_type
    FROM notification_deliveries d JOIN notification_channels c ON c.id = d.channel_id
    WHERE d.user_id = ${userId}
    ORDER BY d.created_at DESC LIMIT ${limit}
  `);
  return rows.map(serializeDelivery);
}

// --- Sending ------------------------------------------------------------------------------

async function attempt(row: ChannelRow, message: NotificationMessage, deliveryId: string, createdAt: Date, siteUrl: string): Promise<PostResult> {
  let config: ChannelConfig;
  try {
    config = decryptConfig<ChannelConfig>(row.id, row.config_encrypted);
  } catch {
    return { ok: false, status: null, error: 'The channel settings could not be read. Delete the channel and add it again.', retryable: false };
  }
  const json = { 'Content-Type': 'application/json', 'User-Agent': USER_AGENT };
  switch (row.type) {
    case 'email':
      return sendEmail(notificationEmail((config as EmailConfig).email, message, unsubscribeUrl(siteUrl, row.id), row.name));
    case 'slack':
      return transport.post((config as { url: string }).url, JSON.stringify(slackPayload(message)), json);
    case 'discord':
      return transport.post((config as { url: string }).url, JSON.stringify(discordPayload(message)), json);
    case 'teams':
      return transport.post((config as { url: string }).url, JSON.stringify(teamsPayload(message)), json);
    case 'webhook': {
      const webhook = config as WebhookConfig;
      const body = JSON.stringify(webhookPayload(message, deliveryId, createdAt));
      return transport.post(webhook.url, body, {
        ...webhook.headers,
        ...json,
        'WhatCyber-Event': message.event,
        'WhatCyber-Delivery': deliveryId,
        'WhatCyber-Signature': signWebhook(webhook.signingSecret, body, Math.floor(Date.now() / 1000)),
      });
    }
  }
}

const shortError = (error: string | undefined) => (error ?? 'Unknown error').slice(0, 300);

async function finish(db: Executor, row: ChannelRow, deliveryId: string, kind: 'test' | 'alert', attempts: number, message: NotificationMessage, result: PostResult, siteUrl: string) {
  if (result.ok) {
    await db.execute(sql`
      UPDATE notification_deliveries SET status = 'delivered', attempts = ${attempts}, response_status = ${result.status}, error = NULL,
        message = NULL, next_attempt_at = NULL, completed_at = now() WHERE id = ${deliveryId}::uuid`);
    await db.execute(sql`
      UPDATE notification_channels SET last_status = 'ok', last_status_at = now(), last_error = NULL,
        consecutive_failures = ${kind === 'alert' ? 0 : row.consecutive_failures} WHERE id = ${row.id}::uuid`);
    return;
  }
  const error = shortError(result.error);
  if (kind === 'alert' && result.retryable && attempts < MAX_ATTEMPTS) {
    await db.execute(sql`
      UPDATE notification_deliveries SET status = 'retrying', attempts = ${attempts}, response_status = ${result.status}, error = ${error},
        message = ${JSON.stringify(message)}::jsonb, next_attempt_at = now() + make_interval(secs => ${RETRY_DELAYS_SECONDS[attempts - 1]})
      WHERE id = ${deliveryId}::uuid`);
    await db.execute(sql`UPDATE notification_channels SET last_status = 'failed', last_status_at = now(), last_error = ${error} WHERE id = ${row.id}::uuid`);
    return;
  }
  await db.execute(sql`
    UPDATE notification_deliveries SET status = 'failed', attempts = ${attempts}, response_status = ${result.status}, error = ${error},
      message = NULL, next_attempt_at = NULL, completed_at = now() WHERE id = ${deliveryId}::uuid`);
  // Test sends report back to the person straight away, so they do not count toward turning a channel off.
  const { rows } = await db.execute(sql`
    UPDATE notification_channels SET last_status = 'failed', last_status_at = now(), last_error = ${error},
      consecutive_failures = consecutive_failures + ${kind === 'alert' ? 1 : 0}
    WHERE id = ${row.id}::uuid RETURNING consecutive_failures, enabled`);
  if (kind === 'alert' && rows[0]?.enabled && rows[0].consecutive_failures >= DISABLE_AFTER_FAILURES) {
    await disableForFailures(db, row, error, siteUrl);
  }
}

async function disableForFailures(db: Executor, row: ChannelRow, error: string, siteUrl: string) {
  const reason = `Turned off after ${DISABLE_AFTER_FAILURES} alerts in a row failed. Last error: ${error}`;
  const { rows } = await db.execute(sql`
    UPDATE notification_channels SET enabled = false, disabled_reason = ${reason}, updated_at = now()
    WHERE id = ${row.id}::uuid AND enabled RETURNING (SELECT email FROM users WHERE id = notification_channels.user_id) AS owner_email`);
  if (rows[0]) await mirrorToPreference(db, row, false);
  const owner = rows[0]?.owner_email;
  if (!owner) return;
  const sent = await sendEmail(channelDisabledEmail(owner, row.name, error, `${siteUrl}/settings`));
  if (!sent.ok) console.error(`[notifications] could not tell user ${row.user_id} that channel ${row.id} was turned off: ${sent.error}`);
}

// Sends one message to one channel and records it. Test sends get one attempt; alerts are retried
// with backoff when the failure looks temporary (timeouts, 429, 5xx).
export async function deliver(db: Executor, row: ChannelRow, message: NotificationMessage, kind: 'test' | 'alert', siteUrl: string) {
  const deliveryId = randomUUID();
  const { rows } = await db.execute(sql`
    INSERT INTO notification_deliveries (id, channel_id, user_id, kind, title, status)
    VALUES (${deliveryId}::uuid, ${row.id}::uuid, ${row.user_id}, ${kind}, ${message.title.slice(0, 200)}, 'pending')
    RETURNING created_at`);
  const result = await attempt(row, message, deliveryId, new Date(rows[0].created_at), siteUrl);
  await finish(db, row, deliveryId, kind, 1, message, result, siteUrl);
  const { rows: saved } = await db.execute(sql`SELECT * FROM notification_deliveries WHERE id = ${deliveryId}::uuid`);
  return serializeDelivery({ ...saved[0], channel_name: row.name, channel_type: row.type });
}

// Stores an alert for processDueRetries() to send. The engine calls this inside the transaction that
// moves its watermark, so a message is either queued exactly once or not at all.
export async function queueAlert(db: Executor, channel: { id: string; user_id: number }, deliveryId: string, message: NotificationMessage) {
  await db.execute(sql`
    INSERT INTO notification_deliveries (id, channel_id, user_id, kind, title, status, message, next_attempt_at)
    VALUES (${deliveryId}::uuid, ${channel.id}::uuid, ${channel.user_id}, 'alert', ${message.title.slice(0, 200)}, 'retrying', ${JSON.stringify(message)}::jsonb, now())`);
}

// Sends queued alerts, and retries failed ones that are due. Claims rows with SKIP LOCKED, so two runs never send the same one.
export async function processDueRetries(db: Executor, siteUrl: string, limit = 25): Promise<{ attempted: number; delivered: number }> {
  const { rows } = await db.execute(sql`
    UPDATE notification_deliveries SET status = 'pending', next_attempt_at = now()
    WHERE id IN (
      SELECT id FROM notification_deliveries WHERE status = 'retrying' AND next_attempt_at <= now()
      ORDER BY next_attempt_at LIMIT ${limit} FOR UPDATE SKIP LOCKED)
    RETURNING id, channel_id, attempts, message, created_at`);
  let delivered = 0;
  let lastEmailAt = 0;
  for (const delivery of rows) {
    const { rows: channels } = await db.execute(sql`SELECT ${CHANNEL_COLUMNS} FROM notification_channels WHERE id = ${delivery.channel_id}::uuid`);
    const channel: ChannelRow | undefined = channels[0];
    const message: NotificationMessage = typeof delivery.message === 'string' ? JSON.parse(delivery.message) : delivery.message;
    if (!channel?.enabled || !message) {
      await db.execute(sql`
        UPDATE notification_deliveries SET status = 'failed', error = 'The channel was turned off before this could be retried.',
          message = NULL, next_attempt_at = NULL, completed_at = now() WHERE id = ${delivery.id}::uuid`);
      continue;
    }
    // Resend allows two requests a second.
    if (channel.type === 'email') {
      await new Promise(done => setTimeout(done, Math.max(0, lastEmailAt + 550 - Date.now())));
      lastEmailAt = Date.now();
    }
    const result = await attempt(channel, message, delivery.id, new Date(delivery.created_at), siteUrl);
    await finish(db, channel, delivery.id, 'alert', delivery.attempts + 1, message, result, siteUrl);
    if (result.ok) delivered++;
  }
  return { attempted: rows.length, delivered };
}

// A run killed between claiming a message and recording the result leaves it 'pending'. It may have
// been sent, so it is marked failed rather than sent again. Alerts keep next_attempt_at while claimed.
export async function failInterrupted(db: Executor): Promise<number> {
  const { rows } = await db.execute(sql`
    UPDATE notification_deliveries SET status = 'failed', error = 'Interrupted while sending, so it may or may not have arrived.',
      message = NULL, next_attempt_at = NULL, completed_at = now()
    WHERE status = 'pending' AND coalesce(next_attempt_at, created_at) < now() - interval '1 hour' RETURNING id`);
  return rows.length;
}

export async function pruneOldDeliveries(db: Executor): Promise<number> {
  const { rows } = await db.execute(sql`
    DELETE FROM notification_deliveries WHERE created_at < now() - make_interval(days => ${DELIVERY_RETENTION_DAYS}) AND status IN ('delivered', 'failed')
    RETURNING id`);
  return rows.length;
}
