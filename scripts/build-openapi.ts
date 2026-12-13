// Writes the committed copy of the v1 OpenAPI document (WHA-70): npm run spec
// tests/api-v1/openapi.test.ts fails when openapi/v1.json is out of date, and the api-spec
// workflow compares it with main to catch breaking changes.
import { writeFileSync } from 'node:fs';
import { createV1 } from '../server/api-v1/app.js';
import { specJson } from '../server/api-v1/openapi.js';

writeFileSync('openapi/v1.json', specJson(createV1()));
console.log('Wrote openapi/v1.json');
