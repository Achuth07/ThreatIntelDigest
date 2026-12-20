import { describe, expect, it } from 'vitest';
import { ROUTES } from '../helpers/contract.js';

// Every route in the OpenAPI spec needs a contract test. When you add a route, add its tests
// (using expectContract) and then add it here.
const TESTED = [
  'GET /ping',
  'GET /me',
  'GET /status',
  'GET /account/keys',
  'POST /account/keys',
  'DELETE /account/keys/{id}',
  'PATCH /account/keys/{id}',
  'GET /account/api-usage',
  'GET /cves',
  'GET /cves/{id}',
  'GET /kev',
  'GET /kev/{cve_id}',
  'GET /threat-actors',
  'GET /threat-actors/{id}',
  'GET /threat-actors/{id}/articles',
  'GET /threat-actors/{id}/techniques',
  'GET /threat-actors/{id}/cves',
  'GET /news',
  'GET /news/{id}',
  'GET /sources',
  'GET /changes',
  'GET /vendors',
  'GET /vendors/{name}',
  'GET /vendors/{name}/cves',
  'GET /vendors/{name}/products',
  'GET /vendors/{name}/products/{product}',
  'GET /vendors/{name}/products/{product}/cves',
  'GET /weaknesses',
  'GET /weaknesses/{cwe_id}',
  'GET /weaknesses/{cwe_id}/cves',
  'GET /stats/top-cwes',
  'GET /stats/industries',
  'GET /malware/families',
  'GET /malware/daily',
];

describe('route coverage', () => {
  it('has a contract test for every route', () => {
    const routes = ROUTES.map(r => `${r.method.toUpperCase()} ${r.path}`).sort();
    expect(routes).toEqual([...TESTED].sort());
  });
});
