import { useState } from 'react';
import { Link, NavLink } from 'react-router-dom';
import { Check, ChevronRight, FlaskConical, Map as MapIcon, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { books, chaptersForBook } from '@/chapters/registry';
import { usePersistentState } from '@/lib/storage';
import { useProgress } from '@/lib/progress';
import { cn } from '@/lib/cn';

export function Sidebar() {
  const { isComplete, toggle } = useProgress();
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [hidden, setHidden] = usePersistentState('sidebar:hidden', false);

  if (hidden) {
    return (
      <aside className="flex w-10 shrink-0 flex-col items-center gap-1 border-r border-zinc-800 bg-zinc-950 py-2">
        <button
          type="button"
          onClick={() => setHidden(false)}
          aria-label="Expand sidebar"
          title="Expand sidebar"
          className="grid size-7 place-items-center rounded text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
        >
          <PanelLeftOpen className="size-4" />
        </button>
        <Link
          to="/"
          aria-label="Roadmap / Overview"
          title="Roadmap / Overview"
          className="grid size-7 place-items-center rounded text-sky-400 hover:bg-zinc-900"
        >
          <FlaskConical className="size-4" />
        </Link>
      </aside>
    );
  }

  return (
    <aside className="flex w-64 shrink-0 flex-col border-r border-zinc-800 bg-zinc-950">
      <div className="flex items-center border-b border-zinc-800">
        <Link
          to="/"
          className="flex min-w-0 flex-1 items-center gap-2 px-4 py-3 text-sm font-semibold text-zinc-100 hover:bg-zinc-900"
        >
          <FlaskConical className="size-4 shrink-0 text-sky-400" />
          <span className="truncate">System Design Lab</span>
        </Link>
        <button
          type="button"
          onClick={() => setHidden(true)}
          aria-label="Collapse sidebar"
          title="Collapse sidebar"
          className="mr-2 grid size-7 shrink-0 place-items-center rounded text-zinc-500 hover:bg-zinc-900 hover:text-zinc-200"
        >
          <PanelLeftClose className="size-4" />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-2 py-3">
        <NavLink
          to="/"
          end
          className={({ isActive }) =>
            cn(
              'mb-3 flex items-center gap-2 rounded px-2 py-1.5 text-sm',
              isActive ? 'bg-zinc-800/80 text-zinc-50' : 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200',
            )
          }
        >
          <MapIcon className="size-3.5 opacity-70" />
          Roadmap / Overview
        </NavLink>
        {books.map((book) => {
          const list = chaptersForBook(book.id);
          const done = list.filter((c) => isComplete(c.id)).length;
          const open = !collapsed[book.id];

          return (
            <section key={book.id} className="mb-3">
              <button
                type="button"
                onClick={() => setCollapsed((s) => ({ ...s, [book.id]: open }))}
                className="flex w-full items-center gap-1 rounded px-2 py-1 text-left text-[11px] font-semibold tracking-wider text-zinc-500 uppercase hover:text-zinc-300"
                aria-expanded={open}
              >
                <ChevronRight className={cn('size-3 transition-transform', open && 'rotate-90')} />
                <span className="flex-1">{book.label}</span>
                <span className="font-mono tabular-nums">
                  {done}/{list.length}
                </span>
              </button>

              {open && (
                <ul className="mt-1 space-y-px">
                  {list.length === 0 && (
                    <li className="px-7 py-1 text-xs text-zinc-600">No chapters yet</li>
                  )}
                  {list.map((ch) => {
                    const complete = isComplete(ch.id);
                    return (
                      <li key={ch.id} className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => toggle(ch.id)}
                          aria-label={complete ? `Mark ${ch.title} incomplete` : `Mark ${ch.title} complete`}
                          aria-pressed={complete}
                          className={cn(
                            'ml-2 grid size-4 shrink-0 place-items-center rounded-sm border transition-colors',
                            complete
                              ? 'border-emerald-500 bg-emerald-500/20 text-emerald-400'
                              : 'border-zinc-700 text-transparent hover:border-zinc-500',
                          )}
                        >
                          <Check className="size-3" strokeWidth={3} />
                        </button>
                        <NavLink
                          to={`/chapter/${ch.id}`}
                          className={({ isActive }) =>
                            cn(
                              'flex min-w-0 flex-1 gap-2 rounded px-2 py-1 text-sm',
                              isActive
                                ? 'bg-zinc-800/80 text-zinc-50'
                                : 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200',
                            )
                          }
                        >
                          <span className="w-5 shrink-0 text-right font-mono text-xs leading-5 text-zinc-600">
                            {ch.number}
                          </span>
                          <span className="truncate">{ch.title}</span>
                        </NavLink>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          );
        })}
      </nav>

      <div className="border-t border-zinc-800 px-4 py-2 text-[11px] text-zinc-600">
        Progress is saved in this browser.
      </div>
    </aside>
  );
}
