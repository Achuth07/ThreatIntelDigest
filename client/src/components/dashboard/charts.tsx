import { scaleLinear } from 'd3-scale';
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { MonthCount, SeverityYear, YearCount } from '@shared/dashboard';

const TICK = { fill: 'var(--muted-foreground)', fontSize: 11 };
const compact = (n: number) => (n >= 1000 ? `${Number((n / 1000).toFixed(1))}K` : String(n));

export const SEVERITIES = [
  { key: 'critical', label: 'Critical', color: 'var(--dash-sev-critical)' },
  { key: 'high', label: 'High', color: 'var(--dash-sev-high)' },
  { key: 'medium', label: 'Medium', color: 'var(--dash-sev-medium)' },
  { key: 'low', label: 'Low', color: 'var(--dash-sev-low)' },
  { key: 'unscored', label: 'Not scored', color: 'var(--dash-sev-none)' },
] as const;

export const monthLabel = (month: string, long = false) =>
  new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-US', { month: long ? 'long' : 'short', year: long ? 'numeric' : '2-digit', timeZone: 'UTC' });

interface TipProps {
  active?: boolean;
  label?: string | number;
  payload?: { name?: string; value?: number; color?: string; dataKey?: string }[];
  title: (label: string | number) => string;
  unit?: string;
}

function ChartTip({ active, label, payload, title, unit }: TipProps) {
  if (!active || !payload?.length || label === undefined) return null;
  const total = payload.reduce((sum, p) => sum + (p.value ?? 0), 0);
  return (
    <div className="rounded-lg border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-lg">
      <p className="mb-1 text-muted-foreground">{title(label)}</p>
      <p className="font-semibold tabular-nums">{total.toLocaleString('en-US')} {unit}</p>
      {payload.length > 1 && (
        <ul className="mt-1.5 space-y-0.5">
          {SEVERITIES.map(({ key, label: name, color }) => (
            <li key={key} className="flex items-center gap-2">
              <span className="h-0.5 w-3 rounded" style={{ background: color }} aria-hidden="true" />
              <span className="font-medium tabular-nums">{(payload.find((p) => p.dataKey === key)?.value ?? 0).toLocaleString('en-US')}</span>
              <span className="text-muted-foreground">{name}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A y axis that ends on a round number: 0, 50K, 100K, 150K. */
function yAxis(max: number) {
  const scale = scaleLinear().domain([0, Math.max(max, 1)]).nice(4);
  return { domain: scale.domain() as [number, number], ticks: scale.ticks(4) };
}

const CURSOR = { fill: 'var(--muted-foreground)', opacity: 0.12 };

interface CountChartProps<T> {
  data: T[];
  xKey: keyof T & string;
  label: string;
  unit: string;
  height?: number;
  xFormat?: (value: any) => string;
  tipTitle: (value: any) => string;
  /** The last bar covers an unfinished period: drawn faded. */
  lastIsPartial?: boolean;
}

export function CountChart<T extends YearCount | MonthCount>({ data, xKey, label, unit, height = 280, xFormat, tipTitle, lastIsPartial = true }: CountChartProps<T>) {
  const axis = yAxis(Math.max(...data.map((d) => d.count)));
  return (
    <div role="img" aria-label={label} style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 4, left: 0, bottom: 0 }} barCategoryGap={2} accessibilityLayer>
          <CartesianGrid vertical={false} stroke="var(--border)" />
          <XAxis dataKey={xKey} tick={TICK} tickLine={false} axisLine={{ stroke: 'var(--border)' }} tickFormatter={xFormat} minTickGap={14} interval="preserveStartEnd" />
          <YAxis domain={axis.domain} ticks={axis.ticks} tick={TICK} tickLine={false} axisLine={false} tickFormatter={compact} width={40} />
          <Tooltip isAnimationActive={false} cursor={CURSOR} content={<ChartTip title={tipTitle} unit={unit} />} />
          <Bar dataKey="count" fill="var(--dash-bar)" maxBarSize={24} radius={[4, 4, 0, 0]} isAnimationActive={false}>
            {data.map((_, i) => <Cell key={i} fillOpacity={lastIsPartial && i === data.length - 1 ? 0.55 : 1} />)}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export function SeverityChart({ data, label, height = 240 }: { data: SeverityYear[]; label: string; height?: number }) {
  const axis = yAxis(Math.max(...data.map((d) => SEVERITIES.reduce((sum, s) => sum + d[s.key], 0))));
  return (
    <>
      <ul className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {SEVERITIES.map(({ key, label: name, color }) => (
          <li key={key} className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm" style={{ background: color }} aria-hidden="true" />
            {name}
          </li>
        ))}
      </ul>
      <div role="img" aria-label={label} style={{ height }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 8, right: 4, left: 0, bottom: 0 }} accessibilityLayer>
            <CartesianGrid vertical={false} stroke="var(--border)" />
            <XAxis dataKey="year" tick={TICK} tickLine={false} axisLine={{ stroke: 'var(--border)' }} />
            <YAxis domain={axis.domain} ticks={axis.ticks} tick={TICK} tickLine={false} axisLine={false} tickFormatter={compact} width={40} />
            <Tooltip isAnimationActive={false} cursor={CURSOR} content={<ChartTip title={(y) => String(y)} unit="CVEs" />} />
            {SEVERITIES.map(({ key, label: name, color }, i) => (
              <Bar
                key={key} dataKey={key} name={name} stackId="severity" fill={color} maxBarSize={24} isAnimationActive={false}
                stroke="var(--card)" strokeWidth={1} radius={i === SEVERITIES.length - 1 ? [4, 4, 0, 0] : 0}
              />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
    </>
  );
}
