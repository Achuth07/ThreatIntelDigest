import { Resend } from 'resend';
import type { NotificationMessage } from './channels.js';
import type { PostResult } from './safe-fetch.js';

// Email for notification channels (WHA-81), sent with Resend from the address the weekly digest
// already uses. Every notification email carries a one-click unsubscribe (RFC 8058) that turns
// off only that channel.
//
// Resend limits to keep in mind: the free plan allows 100 emails a day and 3,000 a month, and the
// API allows 2 requests a second per team. Test sends and confirmation emails are rate limited per
// user (server/api-v1/routes/account-channels.ts); the alert engine (WHA-82) must batch per user
// rather than send one email per CVE.

const FROM = 'WhatCyber <contact@whatcyber.com>';

export interface OutgoingEmail {
  to: string;
  subject: string;
  html: string;
  text: string;
  headers?: Record<string, string>;
}

export type EmailSender = (email: OutgoingEmail) => Promise<PostResult>;

let client: Resend | null = null;

export const resendSender: EmailSender = async email => {
  if (!process.env.RESEND_API_KEY) return { ok: false, status: null, error: 'Email is not configured on the server.', retryable: false };
  client ??= new Resend(process.env.RESEND_API_KEY);
  try {
    const { error } = await client.emails.send({ from: FROM, to: [email.to], subject: email.subject, html: email.html, text: email.text, headers: email.headers });
    if (!error) return { ok: true, status: 200, retryable: false };
    const status = (error as any).statusCode ?? null;
    return { ok: false, status, error: `Email provider: ${error.message}`, retryable: status === null || status === 429 || status >= 500 };
  } catch (error) {
    return { ok: false, status: null, error: `Email provider unreachable: ${error instanceof Error ? error.message : 'unknown error'}`, retryable: true };
  }
};

const escape = (value: string) => value.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

function layout(title: string, bodyHtml: string, footerHtml: string): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title></head>
<body style="margin:0;padding:24px;background:#0f1419;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;color:#e2e8f0">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#0a0f1f;border:1px solid #1e293b;border-radius:10px">
<tr><td style="padding:20px 24px;border-bottom:1px solid #1e293b;font-weight:700;color:#22d3ee">WhatCyber</td></tr>
<tr><td style="padding:24px">${bodyHtml}</td></tr>
<tr><td style="padding:16px 24px;border-top:1px solid #1e293b;font-size:12px;color:#64748b">${footerHtml}</td></tr>
</table></td></tr></table></body></html>`;
}

const button = (href: string, text: string) =>
  `<a href="${escape(href)}" style="display:inline-block;background:#06b6d4;color:#0a0f1f;font-weight:600;text-decoration:none;padding:10px 18px;border-radius:6px">${escape(text)}</a>`;

export function notificationEmail(to: string, message: NotificationMessage, unsubscribeUrl: string, channelName: string): OutgoingEmail {
  const fields = message.fields?.length
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:16px 0;font-size:14px">${message.fields.map(f => `<tr><td style="padding:2px 12px 2px 0;color:#94a3b8">${escape(f.name)}</td><td style="padding:2px 0">${escape(f.value)}</td></tr>`).join('')}</table>`
    : '';
  const items = message.items?.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:16px 0;font-size:14px;line-height:1.45">${message.items.map(i => `<tr><td style="padding:10px 0;border-top:1px solid #1e293b"><a href="${escape(i.url)}" style="color:#22d3ee;text-decoration:none;font-weight:600">${escape(i.title)}</a>${i.detail ? `<br><span style="color:#94a3b8">${escape(i.detail)}</span>` : ''}</td></tr>`).join('')}</table>`
    : '';
  const html = layout(message.title,
    `<h1 style="margin:0 0 12px;font-size:20px;color:#f1f5f9">${escape(message.title)}</h1>
<p style="margin:0;font-size:15px;line-height:1.5">${escape(message.text)}</p>${fields}${items}
${message.url ? `<p style="margin:20px 0 0">${button(message.url, 'Open in WhatCyber')}</p>` : ''}`,
    `You get this because the email channel "${escape(channelName)}" is turned on in your WhatCyber settings. <a href="${escape(unsubscribeUrl)}" style="color:#94a3b8">Unsubscribe from this channel</a>.`);
  const text = [message.title, '', message.text, ...(message.fields ?? []).map(f => `${f.name}: ${f.value}`), ...(message.items ?? []).map(i => `\n- ${i.title}${i.detail ? `\n  ${i.detail}` : ''}\n  ${i.url}`),
    ...(message.url ? ['', message.url] : []),
    '', `Unsubscribe from this channel: ${unsubscribeUrl}`].join('\n');
  return {
    to,
    subject: message.title,
    html,
    text,
    headers: { 'List-Unsubscribe': `<${unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
  };
}

export function confirmationEmail(to: string, confirmUrl: string, channelName: string): OutgoingEmail {
  const html = layout('Confirm your alert email',
    `<h1 style="margin:0 0 12px;font-size:20px;color:#f1f5f9">Confirm this address for WhatCyber alerts</h1>
<p style="margin:0 0 20px;font-size:15px;line-height:1.5">Someone added this address as the alert channel "${escape(channelName)}" on WhatCyber. Confirm it to start receiving alerts here. The link works for 24 hours.</p>
${button(confirmUrl, 'Confirm address')}`,
    'If you did not ask for this, ignore this email: nothing will be sent to this address unless it is confirmed.');
  const text = `Someone added this address as the alert channel "${channelName}" on WhatCyber.\n\nConfirm it to start receiving alerts (the link works for 24 hours):\n${confirmUrl}\n\nIf you did not ask for this, ignore this email.`;
  return { to, subject: 'Confirm your WhatCyber alert email', html, text };
}

export function channelDisabledEmail(to: string, channelName: string, reason: string, settingsUrl: string): OutgoingEmail {
  const html = layout('Alert channel turned off',
    `<h1 style="margin:0 0 12px;font-size:20px;color:#f1f5f9">We turned off "${escape(channelName)}"</h1>
<p style="margin:0 0 12px;font-size:15px;line-height:1.5">Alerts to this channel kept failing, so WhatCyber has stopped sending to it.</p>
<p style="margin:0 0 20px;font-size:14px;color:#94a3b8">Last error: ${escape(reason)}</p>
${button(settingsUrl, 'Check the channel')}`,
    'Fix the channel, send a test, then turn it back on in Settings.');
  const text = `WhatCyber turned off the alert channel "${channelName}" because deliveries kept failing.\n\nLast error: ${reason}\n\nFix it and turn it back on: ${settingsUrl}`;
  return { to, subject: `WhatCyber alert channel "${channelName}" was turned off`, html, text };
}

/** An invitation to join an organization (WHA-87). The link is the only way in, and it expires. */
export function invitationEmail(to: string, organization: string, invitedBy: string | null, role: string, acceptUrl: string, days: number): OutgoingEmail {
  const who = invitedBy ? `${invitedBy} has invited you` : 'You have been invited';
  const html = layout(`Join ${organization} on WhatCyber`,
    `<h1 style="margin:0 0 12px;font-size:20px;color:#f1f5f9">Join ${escape(organization)} on WhatCyber</h1>
<p style="margin:0 0 20px;font-size:15px;line-height:1.5">${escape(who)} to join the organization "${escape(organization)}" as ${escape(role)}. Sign in with this email address to accept. The link works for ${days} days.</p>
${button(acceptUrl, 'Accept invitation')}`,
    'If you were not expecting this, ignore this email: nothing changes unless you accept.');
  const text = `${who} to join the organization "${organization}" on WhatCyber as ${role}.\n\nSign in with this email address and accept (the link works for ${days} days):\n${acceptUrl}\n\nIf you were not expecting this, ignore this email.`;
  return { to, subject: `Join ${organization} on WhatCyber`, html, text };
}
