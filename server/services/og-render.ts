import { readFileSync } from 'node:fs';
import path from 'node:path';
import satori from 'satori';
import { Resvg } from '@resvg/resvg-js';
import type { OgCard } from '../../client/src/lib/og-image.js';

/**
 * Draws a 1200x630 social preview card (WHA-111) in the style of client/public/og-image.jpg:
 * dark background, the green logo tile, a cyan label and the page's own title.
 * Pure rendering: the text arrives in the card, nothing here reads a database.
 */

const WIDTH = 1200;
const HEIGHT = 630;

let fonts: { name: string; data: Buffer; weight: 400 | 700; style: 'normal' }[] | null = null;

function loadFonts() {
  if (fonts) return fonts;
  const dir = path.join(process.cwd(), 'server', 'assets', 'fonts');
  fonts = [
    { name: 'Inter', data: readFileSync(path.join(dir, 'inter-latin-400-normal.woff')), weight: 400, style: 'normal' },
    { name: 'Inter', data: readFileSync(path.join(dir, 'inter-latin-700-normal.woff')), weight: 700, style: 'normal' },
  ];
  return fonts;
}

// Cuts at a word boundary so a long description never ends mid-word.
const clip = (text: string, max: number) => {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max / 2)).trimEnd().replace(/[.,;:]$/, '')}…`;
};

// satori takes plain element objects, so no JSX is needed.
const el = (type: string, style: Record<string, unknown>, children?: unknown) => ({ type, props: { style, children } });

export function cardTree(card: OgCard) {
  // Long guide titles get a smaller size so they stay within three lines.
  const titleSize = card.title.length > 60 ? 52 : card.title.length > 36 ? 62 : 84;
  return el(
    'div',
    { width: WIDTH, height: HEIGHT, boxSizing: 'border-box', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', padding: '56px 80px', backgroundColor: '#0a0a0a', backgroundImage: 'radial-gradient(circle at 0% 0%, #0b3b3d 0%, #0a0a0a 45%)', fontFamily: 'Inter', color: '#ffffff' },
    [
      el('div', { display: 'flex', alignItems: 'center' }, [
        el('div', { display: 'flex', alignItems: 'center', justifyContent: 'center', width: 76, height: 76, borderRadius: 18, backgroundColor: '#16a34a', fontSize: 38, fontWeight: 700 }, 'Wc'),
        el('div', { display: 'flex', flexDirection: 'column', marginLeft: 22 }, [
          el('div', { fontSize: 40, fontWeight: 700 }, 'WhatCyber'),
          el('div', { fontSize: 18, fontWeight: 700, letterSpacing: 5, color: '#22d3ee' }, 'THREATFEED'),
        ]),
      ]),
      el('div', { display: 'flex', flexDirection: 'column', width: 1040 }, [
        el('div', { fontSize: 26, fontWeight: 700, letterSpacing: 4, color: '#22d3ee', marginBottom: 18 }, card.kicker),
        el('div', { fontSize: titleSize, fontWeight: 700, lineHeight: 1.1 }, clip(card.title, 110)),
        el('div', { fontSize: 28, color: '#a1a1aa', marginTop: 22, lineHeight: 1.35 }, clip(card.subtitle, 110)),
      ]),
      el('div', { display: 'flex', fontSize: 26, fontWeight: 700, color: '#22d3ee' }, 'www.whatcyber.com'),
    ]
  );
}

export async function renderCardPng(card: OgCard): Promise<Buffer> {
  const svg = await satori(cardTree(card) as any, { width: WIDTH, height: HEIGHT, fonts: loadFonts() });
  return new Resvg(svg, { fitTo: { mode: 'width', value: WIDTH } }).render().asPng();
}
