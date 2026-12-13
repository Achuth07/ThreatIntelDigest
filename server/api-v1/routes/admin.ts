import type { Context, Hono } from 'hono';
import { getDb } from '../../db.js';
import { adminRevokeKey, adminUsage, setKeySuspended, setUserSuspended } from '../usage.js';
import { errorBody } from '../lib/responses.js';
import type { ApiEnv } from '../app.js';

// Admin controls for API usage (WHA-47), used by the admin dashboard with the admin's session
// token. Registered as plain routes so they are not part of the public OpenAPI spec. The access
// middleware has already checked the caller is the admin account; these also refuse API keys, so
// a leaked key cannot suspend other keys.

const KEY_ID = /^[A-Za-z0-9_-]{4,64}$/;

function requireAdminSession(c: Context<ApiEnv>) {
  return c.get('admin')?.via === 'session' ? null : c.json(errorBody(c, 'session_required', 'Use the admin dashboard while signed in. API keys cannot use admin controls.'), 403);
}

const notFound = (c: Context<ApiEnv>, what: string) => c.json(errorBody(c, 'not_found', what), 404);

export function registerAdminRoutes(v1: Hono<ApiEnv>) {
  v1.get('/admin/api-usage', async c => {
    const denied = requireAdminSession(c); if (denied) return denied;
    const days = Number(c.req.query('days') ?? 30);
    if (!Number.isInteger(days) || days < 1 || days > 400) return c.json(errorBody(c, 'validation_error', 'days must be a whole number from 1 to 400.'), 400);
    c.header('Cache-Control', 'no-store');
    return c.json(await adminUsage(getDb(), days));
  });

  // Suspend or lift a suspension: POST suspends, DELETE lifts it.
  v1.on(['POST', 'DELETE'], '/admin/keys/:keyId/suspension', async c => {
    const denied = requireAdminSession(c); if (denied) return denied;
    const keyId = c.req.param('keyId');
    if (!KEY_ID.test(keyId)) return notFound(c, 'No such key.');
    const suspend = c.req.method === 'POST';
    const changed = await setKeySuspended(getDb(), keyId, suspend);
    if (!changed) return notFound(c, suspend ? 'No active, unsuspended key with that id.' : 'No suspended key with that id.');
    console.log(`[api-v1] admin ${c.get('admin').userId} ${suspend ? 'suspended' : 'unsuspended'} key ${keyId}`);
    return c.body(null, 204);
  });

  v1.delete('/admin/keys/:keyId', async c => {
    const denied = requireAdminSession(c); if (denied) return denied;
    const keyId = c.req.param('keyId');
    if (!KEY_ID.test(keyId) || !(await adminRevokeKey(getDb(), keyId))) return notFound(c, 'No unrevoked key with that id.');
    console.log(`[api-v1] admin ${c.get('admin').userId} revoked key ${keyId}`);
    return c.body(null, 204);
  });

  v1.on(['POST', 'DELETE'], '/admin/users/:userId/api-suspension', async c => {
    const denied = requireAdminSession(c); if (denied) return denied;
    const userId = Number(c.req.param('userId'));
    if (!Number.isInteger(userId) || userId <= 0) return notFound(c, 'No such user.');
    const suspend = c.req.method === 'POST';
    if (suspend && userId === c.get('admin').userId) return c.json(errorBody(c, 'validation_error', 'You cannot suspend your own account.'), 400);
    let reason: string | null = null;
    if (suspend) {
      const body = await c.req.json().catch(() => ({}));
      reason = typeof body?.reason === 'string' ? body.reason.trim().slice(0, 200) || null : null;
    }
    const changed = await setUserSuspended(getDb(), userId, suspend, reason);
    if (!changed) return notFound(c, suspend ? 'No such user, or already suspended.' : 'That user is not suspended.');
    console.log(`[api-v1] admin ${c.get('admin').userId} ${suspend ? 'suspended' : 'unsuspended'} API access for user ${userId}`);
    return c.body(null, 204);
  });
}
