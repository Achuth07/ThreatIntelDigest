/**
 * Small SVG chart builders for the report pages (WHA-30). They return plain SVG strings so the server-rendered
 * page and the React page use one implementation. Specs follow the data-viz rules used on the site: thin bars
 * (24px at most) with a 4px rounded data end and a square baseline, solid hairline gridlines, labels only on the
 * bars that matter, text in ink colours (never the series colour), one series colour for a single series.
 *
 * Colours come from CSS variables with dark-theme fallbacks, so the markup works with or without the app's
 * stylesheet (the server-rendered copy has none) and follows the light/dark toggle in the app:
 *   --viz-bar (accent) --viz-bar-muted --viz-grid --viz-axis --viz-text --viz-muted
 * Keep this file free of React and browser APIs, the server uses it too.
 */

const esc = (value: unknown) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const BAR = 'var(--viz-bar, #3987e5)';
const BAR_MUTED = 'var(--viz-bar-muted, #1c5cab)';
const GRID = 'var(--viz-grid, #2c2c2a)';
const AXIS = 'var(--viz-axis, #383835)';
const TEXT = 'var(--viz-text, #c3c2b7)';
const MUTED = 'var(--viz-muted, #898781)';
const FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';
const MAX_THICKNESS = 24;
const RADIUS = 4;

/** A bar rounded at the top only: the baseline end stays square. */
function columnPath(x: number, y: number, w: number, h: number): string {
  const r = Math.min(RADIUS, h, w / 2);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

/** A bar rounded at the right end only. */
function rowPath(x: number, y: number, w: number, h: number): string {
  const r = Math.min(RADIUS, w, h / 2);
  return `M${x},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h - r}Q${x + w},${y + h} ${x + w - r},${y + h}H${x}Z`;
}

/** A maximum and tick step that give round numbers, with at most about five ticks. */
export function niceScale(max: number): { max: number; step: number } {
  if (max <= 0) return { max: 1, step: 1 };
  const rough = max / 4;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((m) => m * magnitude).find((s) => s >= rough) ?? 10 * magnitude;
  return { max: Math.ceil(max / step) * step, step };
}

export interface ChartDatum {
  label: string;
  value: number;
  /** The bar the chart is about; the others are drawn in the muted tone. */
  highlight?: boolean;
  /** Text for the hover tooltip; defaults to "label: value". */
  title?: string;
}

const fmt = (n: number) => n.toLocaleString('en-US');

/** Columns on a shared baseline: a count per month, or per bucket. */
export function columnChartSvg(opts: { id: string; title: string; description: string; data: ChartDatum[]; width?: number; height?: number }): string {
  const { data } = opts;
  const W = opts.width ?? 640;
  const H = opts.height ?? 260;
  const ml = 36;
  const mr = 8;
  const mt = 22;
  const mb = 30;
  const plotW = W - ml - mr;
  const plotH = H - mt - mb;
  const { max, step } = niceScale(Math.max(0, ...data.map((d) => d.value)));
  const y = (v: number) => mt + plotH * (1 - v / max);
  const band = plotW / Math.max(1, data.length);
  const thickness = Math.min(MAX_THICKNESS, band * 0.6);
  const anyHighlight = data.some((d) => d.highlight);
  const peak = Math.max(0, ...data.map((d) => d.value));

  let grid = '';
  for (let v = 0; v <= max; v += step) {
    grid += `<line x1="${ml}" x2="${W - mr}" y1="${y(v)}" y2="${y(v)}" stroke="${v === 0 ? AXIS : GRID}" stroke-width="1"/>`;
    grid += `<text x="${ml - 6}" y="${y(v) + 3.5}" text-anchor="end" font-size="11" fill="${MUTED}">${fmt(v)}</text>`;
  }

  let marks = '';
  data.forEach((d, i) => {
    const cx = ml + band * i + band / 2;
    const x = cx - thickness / 2;
    const h = plotH * (d.value / max);
    if (d.value > 0) {
      const fill = !anyHighlight || d.highlight ? BAR : BAR_MUTED;
      marks += `<path d="${columnPath(x, y(d.value), thickness, h)}" fill="${fill}"><title>${esc(d.title ?? `${d.label}: ${fmt(d.value)}`)}</title></path>`;
    }
    // Label only the bar the chart is about and the tallest one.
    if (d.highlight || (d.value === peak && d.value > 0)) {
      marks += `<text x="${cx}" y="${y(d.value) - 6}" text-anchor="middle" font-size="11" font-weight="600" fill="${TEXT}">${fmt(d.value)}</text>`;
    }
    marks += `<text x="${cx}" y="${H - 10}" text-anchor="middle" font-size="11" fill="${MUTED}">${esc(d.label)}</text>`;
  });

  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-labelledby="${esc(opts.id)}-t ${esc(opts.id)}-d" xmlns="http://www.w3.org/2000/svg" style="max-width:${W}px;height:auto;font-family:${FONT}"><title id="${esc(opts.id)}-t">${esc(opts.title)}</title><desc id="${esc(opts.id)}-d">${esc(opts.description)}</desc>${grid}${marks}</svg>`;
}

/** Horizontal bars with the value at the tip: a ranking. */
export function barChartSvg(opts: { id: string; title: string; description: string; data: { label: string; value: number; title?: string }[]; width?: number }): string {
  const { data } = opts;
  const W = opts.width ?? 640;
  const labelW = 160;
  const row = 30;
  const barH = 16;
  const mt = 4;
  const H = mt + row * data.length + 4;
  const maxValue = Math.max(1, ...data.map((d) => d.value));
  const plotW = W - labelW - 56;
  let out = `<line x1="${labelW}" x2="${labelW}" y1="${mt}" y2="${H - 4}" stroke="${AXIS}" stroke-width="1"/>`;
  data.forEach((d, i) => {
    const top = mt + row * i + (row - barH) / 2;
    const w = Math.max(2, (plotW * d.value) / maxValue);
    const label = d.label.length > 24 ? `${d.label.slice(0, 23)}…` : d.label;
    out += `<text x="${labelW - 8}" y="${top + barH / 2 + 4}" text-anchor="end" font-size="12" fill="${TEXT}">${esc(label)}</text>`;
    out += `<path d="${rowPath(labelW, top, w, barH)}" fill="${BAR}"><title>${esc(d.title ?? `${d.label}: ${fmt(d.value)}`)}</title></path>`;
    out += `<text x="${labelW + w + 6}" y="${top + barH / 2 + 4}" font-size="12" font-weight="600" fill="${TEXT}">${fmt(d.value)}</text>`;
  });
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-labelledby="${esc(opts.id)}-t ${esc(opts.id)}-d" xmlns="http://www.w3.org/2000/svg" style="max-width:${W}px;height:auto;font-family:${FONT}"><title id="${esc(opts.id)}-t">${esc(opts.title)}</title><desc id="${esc(opts.id)}-d">${esc(opts.description)}</desc>${out}</svg>`;
}
