import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type { Context } from 'hono';
import { getDb } from '../../db.js';
import { API_TERMS_URL, API_TERMS_VERSION, KEY_ELIGIBILITY_MESSAGE, MAX_ACTIVE_KEYS, READ_SCOPES, KeyLimitError, acceptTerms, canCreateKeys, hasAcceptedTerms, createKey, listKeys, renameKey, revokeKey, type ApiKeySummary } from '../api-keys.js';
import { ErrorSchema, errorBody, validationDetails } from '../lib/responses.js';
import type { ApiEnv } from '../app.js';
import { orgAccess } from '../../organizations.js';
import { can } from '../../../shared/organizations.js';
import { MfaError, type CodeFailure, mfaEnabled, requireFreshCode } from '../../auth/mfa.js';

// Key management for the signed-in user (WHA-46). Used by Settings with the site's session token.
// An API key cannot call these routes, so a leaked key cannot mint more keys or revoke others.
// With organization_id, the keys are an organization's (WHA-87): its owners and admins manage them,
// and they share the organization's quota.

const KeySummary = z.object({
  id: z.string().uuid(),
  key_id: z.string().openapi({ description: 'Public part of the key, safe to show.' }),
  name: z.string(),
  scopes: z.array(z.enum(READ_SCOPES)),
  created_at: z.string().datetime(),
  last_used_at: z.string().datetime().nullable(),
  expires_at: z.string().datetime().nullable(),
  suspended_at: z.string().datetime().nullable().openapi({ description: 'Set while an administrator has suspended the key. A suspended key is refused until the suspension is lifted.' }),
  organization_id: z.string().uuid().nullable().openapi({ description: 'The organization that owns the key, or null for a personal key.' }),
}).openapi('ApiKey');

const serialize = (key: ApiKeySummary) => ({
  id: key.id,
  key_id: key.keyId,
  name: key.name,
  scopes: key.scopes,
  created_at: key.createdAt,
  last_used_at: key.lastUsedAt,
  expires_at: key.expiresAt,
  suspended_at: key.suspendedAt,
  organization_id: key.organizationId,
});

const CreateKeyBody = z.object({
  name: z.string().trim().min(1).max(60).openapi({ example: 'Splunk integration' }),
  scopes: z.array(z.enum(READ_SCOPES)).min(1).optional().openapi({ description: 'Defaults to every read scope.' }),
  expires_in_days: z.number().int().min(1).max(365).nullable().optional().openapi({ description: 'Leave out for a key that does not expire.' }),
  accept_terms: z.boolean().optional().openapi({ description: `true to accept the API terms (${API_TERMS_URL}). Needed until the current terms have been accepted; otherwise the request fails with terms_required.` }),
  mfa_code: z.string().max(20).optional().openapi({ description: 'A current code from your authenticator app, or a recovery code. Needed when two-step sign-in is on (mfa_code_required in the list response); otherwise the request fails with mfa_required.' }),
  organization_id: z.string().uuid().optional().openapi({ description: 'Create the key for this organization instead of yourself. Needs the owner or admin role there.' }),
});

const CreatedKey = z.object({
  key: z.string().openapi({ description: 'The full key. Shown only in this response; store it now.' }),
  api_key: KeySummary,
}).openapi('CreatedApiKey');

const json = <T extends z.ZodTypeAny>(schema: T, description: string) => ({ description, content: { 'application/json': { schema } } });
const errors = { 401: json(ErrorSchema, 'Not signed in'), 403: json(ErrorSchema, 'Needs a session token, not an API key') };

const listRoute = createRoute({
  method: 'get', path: '/account/keys', tags: ['Account'], summary: 'List your active API keys',
  request: { query: z.object({ organization_id: z.string().uuid().optional().openapi({ description: "List this organization's keys instead of your own." }) }) },
  responses: { 200: json(z.object({
    keys: z.array(KeySummary),
    max_active_keys: z.number(),
    can_create_keys: z.boolean().openapi({ description: 'false while the account cannot create keys; create_blocked_reason says why.' }),
    create_blocked_reason: z.string().nullable(),
    terms_accepted: z.boolean().openapi({ description: 'false until the current API terms are accepted; the next key created must send accept_terms: true.' }),
    terms_version: z.string().openapi({ description: 'Date of the current API terms.' }),
    terms_url: z.string().url(),
    mfa_code_required: z.boolean().openapi({ description: 'true when creating a key needs mfa_code, because two-step sign-in is on.' }),
  }), 'Your active keys'), ...errors },
});
const createKeyRoute = createRoute({
  method: 'post', path: '/account/keys', tags: ['Account'], summary: 'Create an API key',
  request: { body: { content: { 'application/json': { schema: CreateKeyBody } }, required: true } },
  responses: { 201: json(CreatedKey, 'The new key, shown once'), 400: json(ErrorSchema, 'Invalid request, or terms_required: the API terms have not been accepted'), 409: json(ErrorSchema, 'Too many active keys'), ...errors },
  // 403 verification_required: the account is not verified (WHA-44).
});
const renameRoute = createRoute({
  method: 'patch', path: '/account/keys/{id}', tags: ['Account'], summary: 'Rename an API key',
  request: {
    params: z.object({ id: z.string().uuid() }),
    body: { content: { 'application/json': { schema: z.object({ name: CreateKeyBody.shape.name }) } }, required: true },
  },
  responses: { 200: json(KeySummary, 'The renamed key'), 400: json(ErrorSchema, 'Invalid name'), 404: json(ErrorSchema, 'No such active key'), ...errors },
});

const revokeRoute = createRoute({
  method: 'delete', path: '/account/keys/{id}', tags: ['Account'], summary: 'Revoke an API key',
  request: { params: z.object({ id: z.string().uuid() }) },
  responses: { 204: { description: 'Revoked' }, 404: json(ErrorSchema, 'No such active key'), ...errors },
});

// 404 unless the signed-in user is an owner or admin of the organization (the same answer for one
// they are not in, so ids reveal nothing).
async function orgForKeys(c: Context<ApiEnv>, organizationId: string | undefined) {
  if (!organizationId) return null;
  const access = await orgAccess(getDb() as any, c.get('admin').userId, organizationId);
  if (access && can({ org: access.role, personal: access.personal }, 'org:manage_keys')) return null;
  return c.json(errorBody(c, 'not_found', 'No organization with that id whose keys you manage.'), 404);
}

function requireSession(c: Context<ApiEnv>) {
  const admin = c.get('admin');
  return admin?.via === 'session' ? null : c.json(errorBody(c, 'session_required', 'Manage keys from Settings while signed in. API keys cannot manage keys.'), 403);
}

export function registerAccountKeyRoutes(v1: OpenAPIHono<ApiEnv>) {
  v1.openapi(listRoute, async c => {
    const denied = requireSession(c); if (denied) return denied as any;
    c.header('Cache-Control', 'no-store');
    const userId = c.get('admin').userId;
    const organizationId = c.req.valid('query').organization_id;
    const refused = await orgForKeys(c, organizationId); if (refused) return refused as any;
    const [keys, eligible, accepted, needsCode] = await Promise.all([listKeys(getDb(), userId, organizationId), canCreateKeys(getDb(), userId), hasAcceptedTerms(getDb(), userId), mfaEnabled(getDb(), userId)]);
    return c.json({
      keys: keys.map(serialize),
      max_active_keys: MAX_ACTIVE_KEYS,
      can_create_keys: eligible,
      create_blocked_reason: eligible ? null : KEY_ELIGIBILITY_MESSAGE,
      terms_accepted: accepted,
      terms_version: API_TERMS_VERSION,
      terms_url: API_TERMS_URL,
      mfa_code_required: needsCode,
    }, 200);
  });

  v1.openapi(createKeyRoute, async c => {
    const denied = requireSession(c); if (denied) return denied as any;
    c.header('Cache-Control', 'no-store');
    const body = c.req.valid('json');
    const refused = await orgForKeys(c, body.organization_id); if (refused) return refused as any;
    if (!(await canCreateKeys(getDb(), c.get('admin').userId))) {
      return c.json(errorBody(c, 'verification_required', KEY_ELIGIBILITY_MESSAGE), 403);
    }
    // WHA-73: the terms are accepted once per version, with the first key created under them.
    const accepted = await hasAcceptedTerms(getDb(), c.get('admin').userId);
    if (!accepted && body.accept_terms !== true) {
      return c.json(errorBody(c, 'terms_required', `Accept the API terms (${API_TERMS_URL}) to create a key.`), 400);
    }
    // WHA-86: a stolen login token alone cannot mint a key. Checked last, since it uses the code up.
    try {
      await requireFreshCode(getDb(), c.get('admin').userId, body.mfa_code);
    } catch (error) {
      if (error instanceof MfaError) return c.json(errorBody(c, error.code as CodeFailure, error.message), error.status as 403) as any;
      throw error;
    }
    if (!accepted) await acceptTerms(getDb(), c.get('admin').userId);
    try {
      const { key, summary } = await createKey(getDb(), c.get('admin').userId, { name: body.name, scopes: body.scopes, expiresInDays: body.expires_in_days, organizationId: body.organization_id });
      console.log(`[api-v1] key ${summary.keyId} created by user ${c.get('admin').userId}${body.organization_id ? ` for organization ${body.organization_id}` : ''}`);
      return c.json({ key, api_key: serialize(summary) }, 201);
    } catch (error) {
      if (error instanceof KeyLimitError) return c.json(errorBody(c, 'key_limit', error.message), 409);
      throw error;
    }
  }, (result, c) => {
    if (!result.success) return c.json(errorBody(c, 'validation_error', 'The request body is not valid.', validationDetails(result.error.issues)), 400);
  });

  v1.openapi(renameRoute, async c => {
    const denied = requireSession(c); if (denied) return denied as any;
    c.header('Cache-Control', 'no-store');
    const renamed = await renameKey(getDb(), c.get('admin').userId, c.req.valid('param').id, c.req.valid('json').name);
    if (!renamed) return c.json(errorBody(c, 'not_found', 'No active key with that id.'), 404);
    return c.json(serialize(renamed), 200);
  }, (result, c) => {
    if (!result.success) {
      const badId = result.error.issues.some(issue => issue.path[0] === 'id');
      return badId
        ? c.json(errorBody(c, 'not_found', 'No active key with that id.'), 404)
        : c.json(errorBody(c, 'validation_error', 'The request body is not valid.', validationDetails(result.error.issues)), 400);
    }
  });

  v1.openapi(revokeRoute, async c => {
    const denied = requireSession(c); if (denied) return denied as any;
    const revoked = await revokeKey(getDb(), c.get('admin').userId, c.req.valid('param').id);
    if (!revoked) return c.json(errorBody(c, 'not_found', 'No active key with that id.'), 404);
    return c.body(null, 204);
  }, (result, c) => {
    if (!result.success) return c.json(errorBody(c, 'not_found', 'No active key with that id.'), 404);
  });
}
