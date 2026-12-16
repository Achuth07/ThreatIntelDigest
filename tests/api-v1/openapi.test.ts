import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from '@hono/zod-openapi';
import { createV1 } from '../../server/api-v1/app.js';
import { buildSpec, OPERATION_IDS, PUBLIC_OPERATIONS, SUCCESS_EXAMPLES } from '../../server/api-v1/openapi.js';
import { ErrorSchema } from '../../server/api-v1/lib/responses.js';
import { call } from '../helpers/request.js';
import { ROUTES, strict } from '../helpers/contract.js';

// The published OpenAPI document (WHA-70). No test database: the spec route must not need one.

const spec = buildSpec(createV1());
const operations = Object.entries<any>(spec.paths).flatMap(([path, item]) =>
  Object.entries<any>(item).map(([method, op]) => ({ key: `${method.toUpperCase()} ${path}`, method, path, op })));

function resolve(node: any): any {
  if (!node?.$ref) return node;
  return node.$ref.replace(/^#\//, '').split('/').reduce((at: any, part: string) => at?.[part], spec);
}

describe('GET /v1/openapi.json', () => {
  it('is public, cached, and skips rate limiting and the database', async () => {
    const res = await call('/v1/openapi.json');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('cache-control')).toContain('s-maxage');
    expect(res.headers.get('ratelimit-limit')).toBeNull();
    const body = await res.json();
    expect(body.openapi).toBe('3.1.0');
    expect((await call('/api/v1/openapi.json')).status).toBe(200);
  });

  it('matches the committed openapi/v1.json (run npm run spec after changing a route)', async () => {
    const served = await (await call('/v1/openapi.json')).text();
    expect(served).toBe(readFileSync('openapi/v1.json', 'utf8'));
  });
});

describe('the OpenAPI document', () => {
  it('gives every operation a unique, listed operationId', () => {
    const ids = operations.map(o => o.op.operationId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(operations.map(o => o.key).sort()).toEqual(Object.keys(OPERATION_IDS).sort());
  });

  it('declares every tag the operations use, so docs tools group them all', () => {
    const declared = spec.tags.map((t: any) => t.name);
    for (const { key, op } of operations) for (const tag of op.tags ?? []) expect(declared, key).toContain(tag);
  });

  it('documents the middleware errors and rate-limit headers on every operation', () => {
    for (const { key, op } of operations) {
      for (const status of ['401', '429', '500', '503']) {
        if (status === '401' && PUBLIC_OPERATIONS.has(key)) { expect(op.responses[status], `${key} is public`).toBeUndefined(); continue; }
        expect(op.responses[status], `${key} ${status}`).toBeDefined();
      }
      for (const [status, response] of Object.entries<any>(op.responses)) {
        const headers = resolve(response).headers ?? {};
        for (const header of ['RateLimit-Limit', 'RateLimit-Remaining', 'RateLimit-Reset', 'X-Request-Id']) {
          expect(headers[header], `${key} ${status} ${header}`).toBeDefined();
        }
      }
      expect(resolve(op.responses['429']).headers['Retry-After'], key).toBeDefined();
    }
  });

  it('resolves every $ref', () => {
    const walk = (node: any, at: string) => {
      if (!node || typeof node !== 'object') return;
      if (typeof node.$ref === 'string') expect(resolve(node), `${at} -> ${node.$ref}`).toBeDefined();
      for (const [k, v] of Object.entries(node)) walk(v, `${at}/${k}`);
    };
    walk(spec, '#');
  });

  it('has an example for every JSON response', () => {
    for (const { key, op } of operations) {
      for (const [status, response] of Object.entries<any>(op.responses)) {
        const json = resolve(response).content?.['application/json'];
        if (json) expect(json.example, `${key} ${status}`).toBeDefined();
      }
    }
  });

  it('has success examples that match their route schemas exactly', () => {
    for (const [key, example] of Object.entries(SUCCESS_EXAMPLES)) {
      const [method, path] = key.split(' ');
      const route = ROUTES.find(r => r.method === method.toLowerCase() && r.path === path);
      expect(route, key).toBeDefined();
      const status = Object.keys(route!.responses).find(s => s.startsWith('2'))!;
      const schema = route!.responses[status].content!['application/json'].schema;
      const result = strict(schema).safeParse(example);
      expect(result.success, `${key}: ${result.success ? '' : JSON.stringify(result.error.issues.slice(0, 3))}`).toBe(true);
    }
  });

  it('has error examples in the shared error shape', () => {
    const errorSchema = strict(ErrorSchema) as z.ZodTypeAny;
    for (const { key, op } of operations) {
      for (const [status, response] of Object.entries<any>(op.responses)) {
        if (Number(status) < 400) continue;
        const example = resolve(response).content?.['application/json']?.example;
        expect(errorSchema.safeParse(example).success, `${key} ${status}`).toBe(true);
      }
    }
  });
});
