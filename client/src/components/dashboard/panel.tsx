import { useId, useState, type ReactNode } from 'react';
import { BarChart3, Table2 } from 'lucide-react';
import { cn } from '@/lib/utils';

interface PanelProps {
  title: string;
  description?: ReactNode;
  /** Controls at the right of the heading. */
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}

export function Panel({ title, description, action, className, children }: PanelProps) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={cn('flex min-w-0 flex-col rounded-xl border border-border bg-card p-4 sm:p-5', className)}>
      <div className="mb-4 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 id={id} className="text-base font-semibold text-foreground">{title}</h3>
          {description && <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{description}</p>}
        </div>
        {action}
      </div>
      <div className="min-h-0 flex-1">{children}</div>
    </section>
  );
}

interface ChartPanelProps extends Omit<PanelProps, 'action'> {
  /** The same figures as a table, for reading exact values and for screen readers. */
  columns: string[];
  rows: (string | number)[][];
}

export function ChartPanel({ columns, rows, children, ...panel }: ChartPanelProps) {
  const [asTable, setAsTable] = useState(false);
  const Icon = asTable ? BarChart3 : Table2;
  return (
    <Panel
      {...panel}
      action={
        <button
          type="button"
          onClick={() => setAsTable((v) => !v)}
          aria-label={`${panel.title}: show as ${asTable ? 'chart' : 'table'}`}
          className="inline-flex min-h-[32px] shrink-0 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        >
          <Icon className="h-3.5 w-3.5" aria-hidden="true" />
          {asTable ? 'Chart' : 'Table'}
        </button>
      }
    >
      {asTable ? (
        <div className="max-h-[280px] overflow-auto" tabIndex={0} role="region" aria-label={`${panel.title}, table`}>
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-card text-xs text-muted-foreground">
              <tr>
                {columns.map((column, i) => (
                  <th key={column} scope="col" className={cn('py-1.5 font-medium', i === 0 ? 'text-left' : 'pl-3 text-right')}>{column}</th>
                ))}
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {rows.map((row) => (
                <tr key={row[0]} className="border-t border-border">
                  {row.map((value, i) =>
                    i === 0
                      ? <th key={i} scope="row" className="py-1.5 text-left font-normal text-foreground">{value}</th>
                      : <td key={i} className="py-1.5 pl-3 text-right text-foreground">{typeof value === 'number' ? value.toLocaleString('en-US') : value}</td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : children}
    </Panel>
  );
}

export function SectionHeading({ id, title, description }: { id: string; title: string; description: string }) {
  return (
    <div className="border-b border-border pb-3">
      <h2 id={id} className="text-lg font-semibold text-foreground">{title}</h2>
      <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>
    </div>
  );
}
