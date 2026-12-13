import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts';
import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent, type ChartConfig } from '@/components/ui/chart';

// Daily API requests, stacked by outcome (WHA-47, WHA-72). Used in Settings and the admin dashboard.

export interface UsageDay { date: string; requests: number; errors: number; rate_limited: number }

const config = {
  ok: { label: 'Succeeded', color: 'hsl(168 76% 42%)' },
  errors: { label: 'Errors', color: 'hsl(0 72% 56%)' },
  rate_limited: { label: 'Rate limited', color: 'hsl(38 92% 50%)' },
} satisfies ChartConfig;

const shortDate = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });

export function UsageChart({ days, className = 'h-56 w-full' }: { days: UsageDay[]; className?: string }) {
  const data = days.map(d => ({ date: d.date, ok: d.requests - d.errors - d.rate_limited, errors: d.errors, rate_limited: d.rate_limited }));
  return (
    <ChartContainer config={config} className={className} aria-label="Requests per day">
      <BarChart data={data} margin={{ left: 0, right: 8, top: 8 }}>
        <CartesianGrid vertical={false} strokeOpacity={0.15} />
        <XAxis dataKey="date" tickLine={false} axisLine={false} tickFormatter={shortDate} minTickGap={24} fontSize={11} />
        <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={40} fontSize={11} />
        <ChartTooltip content={<ChartTooltipContent labelFormatter={(value) => shortDate(String(value))} />} />
        <ChartLegend content={<ChartLegendContent />} />
        <Bar dataKey="ok" stackId="a" fill="var(--color-ok)" />
        <Bar dataKey="errors" stackId="a" fill="var(--color-errors)" />
        <Bar dataKey="rate_limited" stackId="a" fill="var(--color-rate_limited)" radius={[3, 3, 0, 0]} />
      </BarChart>
    </ChartContainer>
  );
}
