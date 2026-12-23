import { checkUrlShape, UnsafeUrlError } from './safe-fetch.js';

// Channel types and their rules (WHA-81): what a valid target looks like, how it is masked for
// display, and how a message is formatted for each service.

export const CHANNEL_TYPES = ['email', 'slack', 'teams', 'discord', 'webhook'] as const;
export type ChannelType = (typeof CHANNEL_TYPES)[number];

export const MAX_CHANNELS = 10;
export const MAX_CUSTOM_HEADERS = 5;

export interface EmailConfig { email: string }
export interface ServiceWebhookConfig { url: string }
export interface WebhookConfig { url: string; headers: Record<string, string>; signingSecret: string }
export type ChannelConfig = EmailConfig | ServiceWebhookConfig | WebhookConfig;

// What gets sent. The alert engine (WHA-82) builds these.
export interface NotificationMessage {
  event: string;            // webhook event type, e.g. notification.test
  title: string;
  text: string;             // a sentence or two of plain text
  url?: string;             // link back to WhatCyber
  fields?: Array<{ name: string; value: string }>;
  items?: MessageItem[];    // a list, such as the CVEs and stories in one alert
  data?: Record<string, unknown>;
}

export interface MessageItem { title: string; url: string; detail?: string }

export class ChannelValidationError extends Error {
  constructor(public field: string, message: string) { super(message); }
}

const EMAIL = /^[^\s@<>()[\]\\,;:"]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

// Service webhooks must point at the service itself. That rules out typos, and means a "Slack"
// channel cannot be used to post to an arbitrary server.
const SERVICE_RULES: Record<'slack' | 'teams' | 'discord', { hosts: RegExp; path: RegExp; example: string }> = {
  slack: {
    hosts: /^hooks\.slack(-gov)?\.com$/i,
    path: /^\/(services|triggers|workflows)\/[\w/-]+$/,
    example: 'https://hooks.slack.com/services/…',
  },
  discord: {
    hosts: /^((canary|ptb)\.)?discord(app)?\.com$/i,
    path: /^\/api\/(v\d+\/)?webhooks\/\d+\/[\w-]+\/?$/,
    example: 'https://discord.com/api/webhooks/…',
  },
  // Teams incoming webhooks are now Power Automate "Workflows" URLs; the old Office 365 connector
  // URLs (*.webhook.office.com) still work for some tenants.
  teams: {
    hosts: /(^|\.)(logic\.azure\.com|powerplatform\.com|webhook\.office\.com)$/i,
    path: /^\/[\w/.:%-]*$/,
    example: 'a Teams Workflows webhook URL (…logic.azure.com or …powerplatform.com)',
  },
};

// Header names that the sender sets, or that change how the request travels.
const RESERVED_HEADERS = /^(host|content-length|content-type|content-encoding|connection|transfer-encoding|te|trailer|upgrade|keep-alive|proxy-.*|user-agent|expect|cookie|whatcyber-.*)$/i;
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,64}$/;

export function normaliseEmail(value: unknown): string {
  const email = typeof value === 'string' ? value.trim() : '';
  if (!EMAIL.test(email) || email.length > 254) throw new ChannelValidationError('email', 'Enter a valid email address.');
  return email;
}

export function normaliseUrl(type: ChannelType, value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new ChannelValidationError('url', 'Enter the webhook URL.');
  if (value.length > 2048) throw new ChannelValidationError('url', 'That URL is too long.');
  let url: URL;
  try {
    url = checkUrlShape(value);
  } catch (error) {
    throw new ChannelValidationError('url', error instanceof UnsafeUrlError ? error.message : 'Enter a valid URL.');
  }
  if (type === 'slack' || type === 'teams' || type === 'discord') {
    const rule = SERVICE_RULES[type];
    if (!rule.hosts.test(url.hostname) || !rule.path.test(url.pathname) || url.port) {
      throw new ChannelValidationError('url', `That does not look like a ${label(type)} webhook URL. Expected ${rule.example}`);
    }
  }
  url.hash = '';
  return url.toString();
}

export function normaliseHeaders(value: unknown): Record<string, string> {
  if (value === undefined || value === null) return {};
  const entries: Array<[unknown, unknown]> = Array.isArray(value)
    ? value.map((h: any) => [h?.name, h?.value])
    : typeof value === 'object' ? Object.entries(value as object) : [];
  if (!Array.isArray(value) && typeof value !== 'object') throw new ChannelValidationError('headers', 'Headers must be a list of name and value pairs.');
  const headers: Record<string, string> = {};
  for (const [rawName, rawValue] of entries) {
    const name = typeof rawName === 'string' ? rawName.trim() : '';
    if (!name && (rawValue === '' || rawValue === undefined)) continue;
    if (!HEADER_NAME.test(name)) throw new ChannelValidationError('headers', `"${String(rawName).slice(0, 40)}" is not a valid header name.`);
    if (RESERVED_HEADERS.test(name)) throw new ChannelValidationError('headers', `The ${name} header is set by WhatCyber and cannot be overridden.`);
    if (typeof rawValue !== 'string' || !rawValue.length || rawValue.length > 1024 || /[\r\n\0]/.test(rawValue)) {
      throw new ChannelValidationError('headers', `Give ${name} a value of up to 1,024 characters on one line.`);
    }
    if (Object.keys(headers).some(existing => existing.toLowerCase() === name.toLowerCase())) {
      throw new ChannelValidationError('headers', `${name} is listed twice.`);
    }
    headers[name] = rawValue;
  }
  if (Object.keys(headers).length > MAX_CUSTOM_HEADERS) throw new ChannelValidationError('headers', `At most ${MAX_CUSTOM_HEADERS} custom headers.`);
  return headers;
}

export const label = (type: ChannelType) => ({ email: 'Email', slack: 'Slack', teams: 'Microsoft Teams', discord: 'Discord', webhook: 'Webhook' })[type];

// What Settings shows instead of the URL: the host and the last four characters, enough to tell
// two channels apart and nothing a reader could post with.
export function targetHint(type: ChannelType, config: ChannelConfig): string {
  if (type === 'email') return (config as EmailConfig).email;
  const url = new URL((config as ServiceWebhookConfig).url);
  const tail = `${url.pathname}${url.search}`.replace(/\/$/, '').slice(-4);
  return `${url.host}/…${tail}`;
}

// --- Formatting -----------------------------------------------------------------------------

const truncate = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);
const slackEscape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// Discord and Teams render Markdown; mentions are disabled separately for Discord.
const markdownEscape = (value: string) => value.replace(/([\\*_~`|>[\]()#])/g, '\\$1');

// Lists are cut by length as well as count, since every service rejects messages that are too long.
function fitLines(lines: string[], max: number): string {
  const kept: string[] = [];
  let length = 0;
  for (const line of lines) {
    if (length + line.length + 1 > max - 30) break;
    kept.push(line);
    length += line.length + 1;
  }
  if (kept.length < lines.length) kept.push(`…and ${lines.length - kept.length} more`);
  return kept.join('\n');
}
// Article links come from feeds: a bracket, pipe or space must not end the link early.
const linkUrl = (url: string) => url.replace(/[()<>|\s\\]/g, ch => encodeURIComponent(ch).replace('(', '%28').replace(')', '%29'));
const markdownItem = (i: MessageItem) => `- [${markdownEscape(truncate(i.title, 200))}](${linkUrl(i.url)})${i.detail ? ` ${markdownEscape(truncate(i.detail, 250))}` : ''}`;
const slackItem = (i: MessageItem) => `• <${linkUrl(i.url).replace(/&/g, '&amp;')}|${slackEscape(truncate(i.title, 200)).replace(/\|/g, '¦')}>${i.detail ? ` ${slackEscape(truncate(i.detail, 250))}` : ''}`;

export function slackPayload(message: NotificationMessage) {
  const blocks: any[] = [
    { type: 'header', text: { type: 'plain_text', text: truncate(message.title, 150), emoji: false } },
    { type: 'section', text: { type: 'mrkdwn', text: truncate(slackEscape(message.text), 3000) } },
  ];
  if (message.fields?.length) {
    blocks.push({ type: 'section', fields: message.fields.slice(0, 10).map(f => ({ type: 'mrkdwn', text: truncate(`*${slackEscape(f.name)}*\n${slackEscape(f.value)}`, 2000) })) });
  }
  // A section holds 3,000 characters, so a long list is spread over several.
  for (let i = 0; i < (message.items?.length ?? 0); i += 5) {
    blocks.push({ type: 'section', text: { type: 'mrkdwn', text: fitLines(message.items!.slice(i, i + 5).map(slackItem), 3000) } });
  }
  if (message.url) {
    blocks.push({ type: 'actions', elements: [{ type: 'button', text: { type: 'plain_text', text: 'Open in WhatCyber' }, url: message.url }] });
  }
  return { text: truncate(`${message.title}: ${message.text}`, 3000), blocks, unfurl_links: false, unfurl_media: false };
}

export function discordPayload(message: NotificationMessage) {
  return {
    username: 'WhatCyber',
    allowed_mentions: { parse: [] },
    embeds: [{
      title: truncate(message.title, 256),
      description: message.items?.length
        ? `${truncate(markdownEscape(message.text), 500)}\n\n${fitLines(message.items.map(markdownItem), 3500)}`
        : truncate(markdownEscape(message.text), 4096),
      ...(message.url ? { url: message.url } : {}),
      color: 0x06b6d4,
      fields: (message.fields ?? []).slice(0, 25).map(f => ({ name: truncate(f.name, 256), value: truncate(markdownEscape(f.value), 1024), inline: true })),
      footer: { text: 'WhatCyber' },
      timestamp: new Date().toISOString(),
    }],
  };
}

export function teamsPayload(message: NotificationMessage) {
  const body: any[] = [
    { type: 'TextBlock', text: truncate(message.title, 200), weight: 'Bolder', size: 'Medium', wrap: true },
    { type: 'TextBlock', text: truncate(markdownEscape(message.text), 2000), wrap: true },
  ];
  if (message.fields?.length) {
    body.push({ type: 'FactSet', facts: message.fields.slice(0, 10).map(f => ({ title: truncate(f.name, 100), value: truncate(markdownEscape(f.value), 500) })) });
  }
  // One block per item: Teams limits the whole card to about 28 KB.
  for (const line of fitLines((message.items ?? []).map(markdownItem), 12_000).split('\n').filter(Boolean)) {
    body.push({ type: 'TextBlock', text: line, wrap: true, spacing: 'Small' });
  }
  return {
    type: 'message',
    attachments: [{
      contentType: 'application/vnd.microsoft.card.adaptive',
      contentUrl: null,
      content: {
        $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
        type: 'AdaptiveCard',
        version: '1.4',
        body,
        ...(message.url ? { actions: [{ type: 'Action.OpenUrl', title: 'Open in WhatCyber', url: message.url }] } : {}),
      },
    }],
  };
}

// The generic webhook body. api_version changes only when the shape changes incompatibly.
export const WEBHOOK_API_VERSION = '2026-12-19';
export function webhookPayload(message: NotificationMessage, deliveryId: string, createdAt: Date) {
  return {
    id: deliveryId,
    type: message.event,
    api_version: WEBHOOK_API_VERSION,
    created_at: createdAt.toISOString(),
    data: {
      title: message.title,
      text: message.text,
      url: message.url ?? null,
      fields: message.fields ?? [],
      ...(message.data ?? {}),
    },
  };
}

export function testMessage(siteUrl: string, channelName: string): NotificationMessage {
  return {
    event: 'notification.test',
    title: 'WhatCyber test notification',
    text: `This is a test from WhatCyber for the channel "${channelName}". If you can read it, the channel works, and alerts for what you follow will arrive here.`,
    url: `${siteUrl}/settings`,
    fields: [{ name: 'Channel', value: channelName }],
    data: { test: true },
  };
}
