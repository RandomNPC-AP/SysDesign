import { useId, type ReactNode } from 'react';
import { usePersistentState } from '@/lib/storage';
import { cn } from '@/lib/cn';

export interface TabDef {
  id: string;
  label: string;
  content: ReactNode;
}

/**
 * Chapter-level tabs. Every panel stays mounted (hidden when inactive) so simulator and exercise
 * state survive tab switches. The active tab persists at `sdlab:tab:<storageKey>`.
 */
export function Tabs({ tabs, storageKey }: { tabs: TabDef[]; storageKey: string }) {
  const [active, setActive] = usePersistentState<string>(`tab:${storageKey}`, tabs[0]?.id ?? '');
  const current = tabs.some((t) => t.id === active) ? active : tabs[0]?.id;
  const base = useId();

  return (
    <div>
      <div role="tablist" className="sticky top-0 z-10 -mx-8 mb-8 flex gap-1 border-b border-zinc-800 bg-zinc-950/95 px-8 backdrop-blur">
        {tabs.map((t) => {
          const selected = t.id === current;
          return (
            <button
              key={t.id}
              id={`${base}-tab-${t.id}`}
              role="tab"
              type="button"
              aria-selected={selected}
              aria-controls={`${base}-panel-${t.id}`}
              onClick={() => setActive(t.id)}
              className={cn(
                '-mb-px border-b-2 px-3 py-2.5 text-sm transition-colors',
                selected ? 'border-sky-400 text-zinc-50' : 'border-transparent text-zinc-500 hover:text-zinc-200',
              )}
            >
              {t.label}
            </button>
          );
        })}
      </div>
      {tabs.map((t) => (
        <div
          key={t.id}
          id={`${base}-panel-${t.id}`}
          role="tabpanel"
          aria-labelledby={`${base}-tab-${t.id}`}
          hidden={t.id !== current}
        >
          {t.content}
        </div>
      ))}
    </div>
  );
}
