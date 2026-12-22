import type { ReactNode } from 'react';
import { Link } from 'wouter';
import { cn } from '@/lib/utils';

export interface RankedRow {
  key: string;
  name: string;
  /** Smaller text under the name. */
  detail?: string;
  href?: string;
  /** The figures, in the order of `columns`. The first one sets the bar length. */
  values: number[];
}

interface RankedTableProps {
  nameLabel: string;
  columns: { label: string; title?: string }[];
  rows: RankedRow[];
  empty: string;
  format?: (value: number) => string;
  footer?: ReactNode;
}

const number = (value: number) => value.toLocaleString('en-US');

/** A ranking with a bar behind the main figure. Every value is printed, so nothing needs a hover. */
export function RankedTable({ nameLabel, columns, rows, empty, format = number, footer }: RankedTableProps) {
  if (!rows.length) return <p className="py-8 text-center text-sm text-muted-foreground">{empty}</p>;
  const max = Math.max(...rows.map((row) => row.values[0]), 1);
  return (
    <>
      <table className="w-full text-sm">
        <thead className="text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="pb-2 text-left font-medium">{nameLabel}</th>
            {columns.map((column) => (
              <th key={column.label} scope="col" title={column.title} className="whitespace-nowrap pb-2 pl-3 text-right font-medium">{column.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={row.key} className="border-t border-border">
              <th scope="row" className="w-full max-w-0 py-2 text-left font-normal">
                <div className="flex min-w-0 items-baseline gap-2">
                  <span className="w-5 shrink-0 text-right text-xs tabular-nums text-muted-foreground">{i + 1}</span>
                  {row.href
                    ? <Link href={row.href} title={row.name} className="truncate font-medium text-foreground underline-offset-4 hover:text-accent-foreground hover:underline">{row.name}</Link>
                    : <span title={row.name} className="truncate font-medium text-foreground">{row.name}</span>}
                  {row.detail && <span className="truncate text-xs text-muted-foreground">{row.detail}</span>}
                </div>
                <div className="ml-7 mt-1.5 h-1.5 rounded-r bg-muted" aria-hidden="true">
                  <div className="h-full rounded-r" style={{ width: `${Math.max((row.values[0] / max) * 100, 0.5)}%`, background: 'var(--dash-bar)' }} />
                </div>
              </th>
              {row.values.map((value, c) => (
                <td key={c} className={cn('whitespace-nowrap py-2 pl-3 text-right tabular-nums', c === 0 ? 'font-medium text-foreground' : 'text-muted-foreground')}>
                  {c === 0 ? format(value) : number(value)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {footer && <div className="mt-3 border-t border-border pt-3">{footer}</div>}
    </>
  );
}
