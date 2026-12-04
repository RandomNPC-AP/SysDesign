import { Fragment, useMemo, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, Check, ChevronRight, Minus } from 'lucide-react';
import { cn } from '@/lib/cn';

// ---------------------------------------------------------------------------
// Public types

export type Provider = 'aws' | 'azure' | 'gcp' | 'oss';
export type CriterionKind = 'text' | 'number' | 'boolean' | 'rating';
export type CellValue = string | number | boolean | null;

export interface TradeoffCriterion {
  /** Key into `TradeoffOption.values`. */
  key: string;
  label: string;
  /** Controls rendering and sorting. Default 'text'. `rating` is an integer 1–5. */
  kind?: CriterionKind;
  /** Appended to numbers, e.g. "ms" or "$/GB". */
  unit?: string;
  /** For number / rating columns: which direction is "best". Default true. */
  higherIsBetter?: boolean;
  /** Shown as a tooltip on the column header. */
  description?: string;
}

export interface TradeoffOption {
  id: string;
  name: string;
  provider: Provider;
  /** Optional grouping, e.g. "Relational" vs "NewSQL". Enables a category filter. */
  category?: string;
  values: Record<string, CellValue>;
  /** Expandable detail row: gotchas, when to pick it. */
  notes?: ReactNode;
}

export interface TradeoffMatrixProps {
  title?: string;
  description?: ReactNode;
  criteria: TradeoffCriterion[];
  options: TradeoffOption[];
  /** Providers selected initially. Default: all four. */
  defaultProviders?: Provider[];
  /** Small print under the table, e.g. "figures are indicative". */
  footnote?: ReactNode;
}

// ---------------------------------------------------------------------------

export const PROVIDERS: Record<Provider, { label: string; className: string }> = {
  aws: { label: 'AWS', className: 'text-orange-300 border-orange-400/40 bg-orange-400/10' },
  azure: { label: 'Azure', className: 'text-sky-300 border-sky-400/40 bg-sky-400/10' },
  gcp: { label: 'GCP', className: 'text-emerald-300 border-emerald-400/40 bg-emerald-400/10' },
  oss: { label: 'Open Source', className: 'text-violet-300 border-violet-400/40 bg-violet-400/10' },
};

const ALL_PROVIDERS = Object.keys(PROVIDERS) as Provider[];

type SortState = { key: string; dir: 'asc' | 'desc' } | null;

export function TradeoffMatrix({
  title,
  description,
  criteria,
  options,
  defaultProviders = ALL_PROVIDERS,
  footnote,
}: TradeoffMatrixProps) {
  const [providers, setProviders] = useState<Provider[]>(defaultProviders);
  const [category, setCategory] = useState<string | null>(null);
  const [sort, setSort] = useState<SortState>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const categories = useMemo(
    () => [...new Set(options.map((o) => o.category).filter((c): c is string => Boolean(c)))],
    [options],
  );

  const rows = useMemo(() => {
    const filtered = options.filter(
      (o) => providers.includes(o.provider) && (category === null || o.category === category),
    );
    if (!sort) return filtered;
    const factor = sort.dir === 'asc' ? 1 : -1;
    return [...filtered].sort((a, b) => {
      const av = sort.key === '__name' ? a.name : a.values[sort.key];
      const bv = sort.key === '__name' ? b.name : b.values[sort.key];
      return compareCells(av, bv) * factor;
    });
  }, [options, providers, category, sort]);

  // Best value per numeric column, among visible rows.
  const best = useMemo(() => {
    const out: Record<string, number> = {};
    for (const c of criteria) {
      if (c.kind !== 'number' && c.kind !== 'rating') continue;
      const nums = rows.map((r) => r.values[c.key]).filter((v): v is number => typeof v === 'number');
      if (nums.length < 2) continue;
      out[c.key] = (c.higherIsBetter ?? true) ? Math.max(...nums) : Math.min(...nums);
    }
    return out;
  }, [criteria, rows]);

  const toggleProvider = (p: Provider) =>
    setProviders((prev) => (prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]));

  const cycleSort = (key: string) =>
    setSort((prev) => {
      if (!prev || prev.key !== key) return { key, dir: 'asc' };
      if (prev.dir === 'asc') return { key, dir: 'desc' };
      return null;
    });

  const hasNotes = options.some((o) => o.notes);

  return (
    <div className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900/40">
      {(title || description) && (
        <div className="border-b border-zinc-800 px-4 py-3">
          {title && <h3 className="text-sm font-semibold text-zinc-100">{title}</h3>}
          {description && <p className="mt-0.5 text-xs text-zinc-400">{description}</p>}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 border-b border-zinc-800 px-4 py-2 text-xs">
        {ALL_PROVIDERS.map((p) => {
          const on = providers.includes(p);
          return (
            <button
              key={p}
              type="button"
              onClick={() => toggleProvider(p)}
              aria-pressed={on}
              className={cn(
                'rounded border px-2 py-0.5 transition-colors',
                on ? PROVIDERS[p].className : 'border-zinc-800 text-zinc-600 hover:text-zinc-400',
              )}
            >
              {PROVIDERS[p].label}
            </button>
          );
        })}

        {categories.length > 1 && (
          <>
            <span className="mx-2 h-4 w-px bg-zinc-800" />
            {[null, ...categories].map((c) => (
              <button
                key={c ?? '__all'}
                type="button"
                onClick={() => setCategory(c)}
                aria-pressed={category === c}
                className={cn(
                  'rounded px-2 py-0.5 transition-colors',
                  category === c ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-500 hover:text-zinc-300',
                )}
              >
                {c ?? 'All'}
              </button>
            ))}
          </>
        )}

        <span className="ml-auto font-mono text-zinc-600">
          {rows.length}/{options.length}
        </span>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="text-zinc-500">
            <tr className="border-b border-zinc-800">
              {hasNotes && <th className="w-6" />}
              <SortHeader label="Option" sortKey="__name" sort={sort} onSort={cycleSort} />
              {criteria.map((c) => (
                <SortHeader
                  key={c.key}
                  label={c.label}
                  title={c.description}
                  sortKey={c.key}
                  sort={sort}
                  onSort={cycleSort}
                  numeric={c.kind === 'number' || c.kind === 'rating'}
                />
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const open = expanded[row.id];
              return (
                <Fragment key={row.id}>
                  <tr className="border-b border-zinc-800/60 hover:bg-zinc-800/20">
                    {hasNotes && (
                      <td className="pl-2">
                        {row.notes && (
                          <button
                            type="button"
                            onClick={() => setExpanded((s) => ({ ...s, [row.id]: !open }))}
                            aria-expanded={open}
                            aria-label={`Notes for ${row.name}`}
                            className="text-zinc-500 hover:text-zinc-200"
                          >
                            <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} />
                          </button>
                        )}
                      </td>
                    )}
                    <td className="px-3 py-2 whitespace-nowrap">
                      <span className="font-medium text-zinc-100">{row.name}</span>
                      <span
                        className={cn(
                          'ml-2 rounded border px-1 py-px text-[10px]',
                          PROVIDERS[row.provider].className,
                        )}
                      >
                        {PROVIDERS[row.provider].label}
                      </span>
                    </td>
                    {criteria.map((c) => {
                      const v = row.values[c.key] ?? null;
                      const isBest = typeof v === 'number' && best[c.key] === v;
                      return (
                        <td
                          key={c.key}
                          className={cn(
                            'px-3 py-2 align-top',
                            (c.kind === 'number' || c.kind === 'rating') && 'text-right',
                            isBest ? 'text-emerald-300' : 'text-zinc-300',
                          )}
                        >
                          <Cell value={v} criterion={c} />
                        </td>
                      );
                    })}
                  </tr>
                  {open && row.notes && (
                    <tr className="border-b border-zinc-800/60 bg-zinc-950/50">
                      <td />
                      <td colSpan={criteria.length + 1} className="px-3 py-2 text-zinc-400">
                        {row.notes}
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
            {rows.length === 0 && (
              <tr>
                <td colSpan={criteria.length + 2} className="px-3 py-6 text-center text-zinc-600">
                  No options match the current filters.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {footnote && <p className="border-t border-zinc-800 px-4 py-2 text-[11px] text-zinc-500">{footnote}</p>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Internals

function SortHeader({
  label,
  title,
  sortKey,
  sort,
  onSort,
  numeric,
}: {
  label: string;
  title?: string;
  sortKey: string;
  sort: SortState;
  onSort: (key: string) => void;
  numeric?: boolean;
}) {
  const active = sort?.key === sortKey;
  const Icon = !active ? ArrowUpDown : sort.dir === 'asc' ? ArrowUp : ArrowDown;
  return (
    <th className={cn('px-3 py-2 font-medium whitespace-nowrap', numeric && 'text-right')} title={title}>
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={cn('inline-flex items-center gap-1 hover:text-zinc-200', active && 'text-zinc-200')}
      >
        {label}
        <Icon className={cn('size-3', !active && 'opacity-40')} />
      </button>
    </th>
  );
}

function Cell({ value, criterion }: { value: CellValue; criterion: TradeoffCriterion }) {
  if (value === null) return <span className="text-zinc-600">—</span>;

  if (criterion.kind === 'boolean' || typeof value === 'boolean') {
    return value ? (
      <Check className="inline size-3.5 text-emerald-400" aria-label="yes" />
    ) : (
      <Minus className="inline size-3.5 text-zinc-600" aria-label="no" />
    );
  }

  if (criterion.kind === 'rating' && typeof value === 'number') {
    return (
      <span className="inline-flex gap-0.5" aria-label={`${value} of 5`}>
        {[1, 2, 3, 4, 5].map((i) => (
          <span key={i} className={cn('size-1.5 rounded-full', i <= value ? 'bg-current' : 'bg-zinc-700')} />
        ))}
      </span>
    );
  }

  if (typeof value === 'number') {
    return (
      <span className="font-mono tabular-nums">
        {value.toLocaleString()}
        {criterion.unit && <span className="ml-0.5 text-zinc-500">{criterion.unit}</span>}
      </span>
    );
  }

  return <>{value}</>;
}

function compareCells(a: CellValue | undefined, b: CellValue | undefined): number {
  // Missing values compare as lowest.
  if (a === b) return 0;
  if (a === null || a === undefined) return -1;
  if (b === null || b === undefined) return 1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
  return String(a).localeCompare(String(b));
}
