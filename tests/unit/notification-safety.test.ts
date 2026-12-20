import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { assertSafeUrl, checkUrlShape, createSafeTransport, isBlockedAddress, UnsafeUrlError } from '../../server/notifications/safe-fetch.js';
import { ChannelValidationError, discordPayload, normaliseHeaders, normaliseUrl, slackPayload, targetHint, teamsPayload, webhookPayload } from '../../server/notifications/channels.js';
import { decryptConfig, encryptConfig, signWebhook, unsubscribeToken, verifyUnsubscribeToken } from '../../server/notifications/crypto.js';

// WHA-81: webhook URLs must never reach private networks, and channel secrets must stay sealed.

const resolveTo = (...addresses: string[]) => async () => addresses.map(address => ({ address, family: address.includes(':') ? 6 : 4 }));

describe('isBlockedAddress', () => {
  it.each([
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0',
    '224.0.0.1', '255.255.255.255', '198.18.0.1', '::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', 'ff02::1',
    '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:a9fe:a9fe', '64:ff9b::a00:1', '2002:a00:1::1', '2001:db8::1', '2001:0:4136::1',
    'not-an-ip',
  ])('blocks %s', address => expect(isBlockedAddress(address)).toBe(true));

  it.each(['93.184.216.34', '8.8.8.8', '172.32.0.1', '100.128.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8', '2a00:1450:4009:81f::200e'])(
    'allows public %s', address => expect(isBlockedAddress(address)).toBe(false));
});

describe('URL checks', () => {
  it.each([
    ['http://example.com/hook', /HTTPS/],
    ['https://user:pass@example.com/hook', /credentials/],
    ['https://example.com:22/hook', /port/],
    ['https://127.0.0.1/hook', /private/],
    ['https://[::1]/hook', /private/],
    ['https://localhost/hook', /public host/],
    ['https://metadata.internal/hook', /public host/],
    ['not a url', /full URL/],
  ])('rejects %s', (url, message) => {
    expect(() => checkUrlShape(url)).toThrow(message);
  });

  it('rejects a name that resolves to a private address, even alongside a public one', async () => {
    await expect(assertSafeUrl('https://hooks.example.com/x', resolveTo('93.184.216.34', '10.0.0.5'))).rejects.toThrow(/private/);
    await expect(assertSafeUrl('https://hooks.example.com/x', resolveTo('93.184.216.34'))).resolves.toBeInstanceOf(URL);
  });

  it('never connects when the address is private', async () => {
    const transport = createSafeTransport(resolveTo('169.254.169.254'));
    const result = await transport.post('https://hooks.example.com/x', '{}', {});
    expect(result).toMatchObject({ ok: false, status: null });
    expect(result.error).toMatch(/private/);
  });

  it('accepts only the real service hosts for Slack, Discord and Teams', () => {
    expect(normaliseUrl('slack', 'https://hooks.slack.com/services/T000/B000/XXXX')).toContain('hooks.slack.com');
    expect(normaliseUrl('discord', 'https://discord.com/api/webhooks/123/abc-DEF')).toContain('discord.com');
    expect(normaliseUrl('teams', 'https://prod-01.westus.logic.azure.com:443/workflows/abc/triggers/manual/paths/invoke?sig=x')).toContain('logic.azure.com');
    expect(normaliseUrl('teams', 'https://default123.ab.environment.api.powerplatform.com/powerautomate/automations/direct/workflows/x/triggers/manual/paths/invoke?sig=y')).toContain('powerplatform.com');
    expect(() => normaliseUrl('slack', 'https://evil.example.com/services/T000')).toThrow(ChannelValidationError);
    expect(() => normaliseUrl('slack', 'https://hooks.slack.com.evil.com/services/T000')).toThrow(ChannelValidationError);
    expect(() => normaliseUrl('discord', 'https://discord.com/channels/1/2')).toThrow(ChannelValidationError);
    expect(() => normaliseUrl('teams', 'https://logic.azure.com.evil.net/x')).toThrow(ChannelValidationError);
  });

  it('masks URLs to the host and the last four characters', () => {
    const hint = targetHint('slack', { url: 'https://hooks.slack.com/services/T000/B000/SECRETtokenWXYZ' });
    expect(hint).toBe('hooks.slack.com/…WXYZ');
    expect(hint).not.toContain('SECRET');
  });
});

describe('custom headers', () => {
  it('accepts a list or an object', () => {
    expect(normaliseHeaders([{ name: 'Authorization', value: 'Bearer abc' }])).toEqual({ Authorization: 'Bearer abc' });
    expect(normaliseHeaders({ 'X-Token': 'abc' })).toEqual({ 'X-Token': 'abc' });
  });
  it.each([
    [{ Host: 'internal' }, /set by WhatCyber/],
    [{ 'WhatCyber-Signature': 'x' }, /set by WhatCyber/],
    [{ 'X-Bad': 'a\r\nInjected: 1' }, /one line/],
    [{ 'bad name': 'x' }, /not a valid header name/],
    [Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`X-H${i}`, 'v'])), /At most 5/],
  ])('rejects %j', (headers, message) => expect(() => normaliseHeaders(headers)).toThrow(message));
});

describe('encryption and signing', () => {
  it('round-trips config and binds it to the channel', () => {
    const id = '0f0e0d0c-0b0a-4000-8000-000000000001';
    const sealed = encryptConfig(id, { url: 'https://hooks.slack.com/services/secret' });
    expect(sealed).not.toContain('hooks.slack.com');
    expect(decryptConfig(id, sealed)).toEqual({ url: 'https://hooks.slack.com/services/secret' });
    expect(() => decryptConfig('0f0e0d0c-0b0a-4000-8000-000000000002', sealed)).toThrow();
  });

  it('signs the timestamp together with the body', () => {
    const signature = signWebhook('whsec_test', '{"a":1}', 1_700_000_000);
    const expected = createHmac('sha256', 'whsec_test').update('1700000000.{"a":1}').digest('hex');
    expect(signature).toBe(`t=1700000000,v1=${expected}`);
  });

  it('verifies unsubscribe tokens and rejects tampered ones', () => {
    const id = '0f0e0d0c-0b0a-4000-8000-000000000001';
    const token = unsubscribeToken(id);
    expect(verifyUnsubscribeToken(token)).toBe(id);
    expect(verifyUnsubscribeToken(token.replace(id, '0f0e0d0c-0b0a-4000-8000-000000000002'))).toBeNull();
    expect(verifyUnsubscribeToken('garbage')).toBeNull();
  });
});

describe('payloads', () => {
  const message = { event: 'notification.test', title: 'Title <b>', text: 'Text with @everyone and <!channel>', url: 'https://www.whatcyber.com/settings', fields: [{ name: 'A', value: 'B' }] };
  it('escapes Slack control sequences', () => {
    expect(JSON.stringify(slackPayload(message))).toContain('&lt;!channel&gt;');
  });
  it('turns off Discord mentions', () => {
    expect(discordPayload(message).allowed_mentions).toEqual({ parse: [] });
  });
  it('builds an Adaptive Card for Teams', () => {
    expect(teamsPayload(message).attachments[0].content.type).toBe('AdaptiveCard');
  });
  it('versions the webhook body', () => {
    const body = webhookPayload(message, 'id-1', new Date('2026-12-19T00:00:00Z'));
    expect(body).toMatchObject({ id: 'id-1', type: 'notification.test', api_version: expect.any(String), data: { title: 'Title <b>' } });
  });
});

it('UnsafeUrlError is exported for callers', () => expect(new UnsafeUrlError('x')).toBeInstanceOf(Error));
