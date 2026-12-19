import type { VercelRequest, VercelResponse } from '@vercel/node';
import { ogCardForPath } from '../client/src/lib/og-image.js';
import { renderCardPng } from '../server/services/og-render.js';

/**
 * Social preview cards for guides and reports (WHA-111): /og/<page path>.png, for example
 * /og/guides/<slug>.png or /og/reports/kev/2026-11.png. vercel.json rewrites those URLs here with
 * the page path in ?p=. The card text comes from the path alone, so this never reads the database.
 * Unknown paths get a 404 rather than a generic card, so a typo cannot fill the CDN with images.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  const raw = new URL(req.url!, `https://${req.headers.host}`).searchParams.get('p') ?? '';
  const match = /^(.+)\.png$/.exec(raw);
  const pagePath = match ? `/${match[1].replace(/^\/+/, '')}` : null;
  const card = pagePath ? ogCardForPath(pagePath) : null;
  if (!card) {
    res.status(404).setHeader('Cache-Control', 'public, max-age=300').send('Not found');
    return;
  }
  try {
    const png = await renderCardPng(card);
    res.setHeader('Content-Type', 'image/png');
    // A card only changes when its page's title does; a day in browsers and a week on the CDN is plenty.
    res.setHeader('Cache-Control', 'public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400');
    res.status(200).send(png);
  } catch (error) {
    console.error('og image failed', error);
    res.status(500).setHeader('Cache-Control', 'no-store').send('Could not draw the image');
  }
}
