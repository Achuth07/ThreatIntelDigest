// k6 load test for the v1 API (WHA-74). Not run in CI.
//
//   k6 run -e BASE_URL=https://<preview>.vercel.app/api/v1 -e API_KEY=wc_live_... -e RATE=5 -e DURATION=5m scripts/load/v1-load.js
//
// RATE is requests per second. Run it against a preview deployment pointed at a Neon branch, not
// production: the API's limits (30 requests a minute per IP, 60 a minute and 1,000 a day per
// account) apply, so a run above 1 request a second needs a key whose limits are raised for the
// test. On Vercel Hobby, a run counts towards the monthly 1 million invocations and 4 CPU-hours;
// going over pauses every deployment, the website included.
import http from 'k6/http';
import { check } from 'k6';
import { Counter } from 'k6/metrics';

const BASE = __ENV.BASE_URL;
const KEY = __ENV.API_KEY;
if (!BASE || !KEY) throw new Error('Set BASE_URL and API_KEY');

const rateLimited = new Counter('rate_limited');

export const options = {
  scenarios: {
    steady: {
      executor: 'constant-arrival-rate',
      rate: Number(__ENV.RATE || 1),
      timeUnit: '1s',
      duration: __ENV.DURATION || '2m',
      preAllocatedVUs: 20,
      maxVUs: 100,
    },
  },
  thresholds: {
    'http_req_duration{expected_response:true}': ['p(95)<800'],
    http_req_failed: ['rate<0.01'],
  },
};

// Roughly what integrations call: single CVE lookups most, then lists and KEV.
const CVES = ['CVE-2021-44228', 'CVE-2024-3400', 'CVE-2023-4966', 'CVE-2025-29927', 'CVE-2023-23397', 'CVE-2024-21762'];
const REQUESTS = [
  [50, () => `/cves/${CVES[Math.floor(Math.random() * CVES.length)]}`],
  [20, () => '/cves?limit=50'],
  [15, () => '/kev?limit=50'],
  [10, () => '/vendors/microsoft/cves?limit=25'],
  [5, () => '/status'],
];
const TOTAL = REQUESTS.reduce((sum, [weight]) => sum + weight, 0);

function pick() {
  let r = Math.random() * TOTAL;
  for (const [weight, path] of REQUESTS) { if ((r -= weight) < 0) return path(); }
  return REQUESTS[0][1]();
}

export default function () {
  const res = http.get(`${BASE}${pick()}`, { headers: { 'X-API-Key': KEY }, responseCallback: http.expectedStatuses(200, 304) });
  if (res.status === 429) rateLimited.add(1);
  check(res, { 'status is 200': r => r.status === 200 });
}
