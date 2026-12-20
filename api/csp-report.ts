import type { VercelRequest, VercelResponse } from '@vercel/node';
import { MAX_REPORT_BYTES, parseCspReports } from '../server/services/csp-report.js';

/**
 * Receives Content-Security-Policy violation reports (WHA-112) and writes one log line per violation,
 * so problems from real visitors show in the Vercel runtime logs before the policy is enforced.
 * It only logs: no database, no storage. Always answers 204 so browsers do not retry.
 */

async function readBody(req: VercelRequest): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer);
    size += buf.length;
    if (size > MAX_REPORT_BYTES) return null;
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).send('Method not allowed');
    return;
  }
  try {
    const text = await readBody(req);
    if (text) {
      for (const v of parseCspReports(JSON.parse(text))) {
        console.warn(`csp-violation ${JSON.stringify(v)}`);
      }
    }
  } catch {
    // Malformed reports are dropped silently.
  }
  res.status(204).end();
}
