/**
 * Parsing for Content-Security-Policy violation reports (WHA-112). Browsers send them in two shapes:
 * - report-uri (Firefox, Safari): one object, `{ "csp-report": { "violated-directive": ..., ... } }`,
 *   content type application/csp-report.
 * - Reporting API (Chrome, Edge): an array of `{ type: "csp-violation", url, body: { effectiveDirective, ... } }`,
 *   content type application/reports+json.
 * Both are reduced to short, flat records so each violation is one readable log line. Nothing here
 * touches the database: reports are only logged.
 */

export interface CspViolation {
  directive: string;
  blocked: string;
  page: string;
  source?: string;
  disposition?: string;
}

/** Largest report body read; anything bigger is ignored. */
export const MAX_REPORT_BYTES = 16 * 1024;
/** Most violations logged from one request, so one client cannot flood the logs. */
export const MAX_VIOLATIONS_PER_REQUEST = 10;

const MAX_FIELD = 200;

// Reports caused by browser extensions or injected tooling say nothing about the site.
const NOISE = /^(chrome|moz|safari(-web)?|ms-browser)-extension:/;

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Keep the origin and path of a URL; drop query strings and fragments, which can carry personal data. */
export function trimUrl(value: unknown): string {
  const raw = str(value);
  if (!raw) return '';
  try {
    const url = new URL(raw);
    // Non-web schemes such as chrome-extension: have the origin "null", so rebuild from the parts.
    const origin = url.origin === 'null' ? `${url.protocol}//${url.host}` : url.origin;
    return `${origin}${url.pathname}`.slice(0, MAX_FIELD);
  } catch {
    // Keywords such as "inline", "eval" or "data" are not URLs.
    return raw.split(/[?#]/)[0].slice(0, MAX_FIELD);
  }
}

function fromLegacy(report: Record<string, unknown>): CspViolation {
  return {
    directive: str(report['effective-directive']) || str(report['violated-directive']).split(' ')[0],
    blocked: trimUrl(report['blocked-uri']),
    page: trimUrl(report['document-uri']),
    source: trimUrl(report['source-file']) || undefined,
    disposition: str(report.disposition) || undefined,
  };
}

function fromReportingApi(entry: Record<string, unknown>): CspViolation | null {
  if (entry.type !== 'csp-violation' || !entry.body || typeof entry.body !== 'object') return null;
  const body = entry.body as Record<string, unknown>;
  return {
    directive: str(body.effectiveDirective),
    blocked: trimUrl(body.blockedURL),
    page: trimUrl(body.documentURL) || trimUrl(entry.url),
    source: trimUrl(body.sourceFile) || undefined,
    disposition: str(body.disposition) || undefined,
  };
}

/** Turns a report body (already parsed JSON) into violations worth logging. Unknown shapes give []. */
export function parseCspReports(payload: unknown): CspViolation[] {
  let violations: (CspViolation | null)[] = [];
  if (Array.isArray(payload)) {
    violations = payload.filter((e) => e && typeof e === 'object').map((e) => fromReportingApi(e as Record<string, unknown>));
  } else if (payload && typeof payload === 'object' && 'csp-report' in payload) {
    const report = (payload as Record<string, unknown>)['csp-report'];
    if (report && typeof report === 'object') violations = [fromLegacy(report as Record<string, unknown>)];
  }
  return violations
    .filter((v): v is CspViolation => !!v && !!v.directive)
    .filter((v) => !NOISE.test(v.blocked) && !NOISE.test(v.source ?? ''))
    .map((v) => ({ ...v, directive: v.directive.slice(0, 60) }))
    .slice(0, MAX_VIOLATIONS_PER_REQUEST);
}
