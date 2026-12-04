import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Eye, FileText, Lightbulb, MessageSquareWarning, RotateCcw } from 'lucide-react';
import { usePersistentState } from '@/lib/storage';
import { cn } from '@/lib/cn';

// ---------------------------------------------------------------------------
// Public types

export type FlawSeverity = 'critical' | 'major' | 'minor';

/** A run of doc text. Plain strings are clickable "decoys"; objects mark a flaw. */
export type DocSegment = string | { text: string; flawId: string };

export type DocBlock =
  | { type: 'p'; content: DocSegment[] }
  | { type: 'list'; items: DocSegment[][] }
  | { type: 'code'; code: string; flawId?: string };

export interface DocSection {
  heading: string;
  blocks: DocBlock[];
}

export interface DesignDoc {
  title: string;
  author: string;
  status?: string;
  date?: string;
  reviewers?: string[];
  sections: DocSection[];
}

export interface DesignFlaw {
  /** Referenced by `DocSegment.flawId` / code block `flawId`. */
  id: string;
  title: string;
  severity: FlawSeverity;
  /** e.g. "Consistency", "Durability", "Cost". */
  category?: string;
  /** The senior / staff reviewer's comment. */
  comment: ReactNode;
  /** What the doc should have proposed instead. */
  fix?: ReactNode;
  /** Display name for the review comment. Default "Staff reviewer". */
  reviewer?: string;
}

export interface DesignDocCritiqueProps {
  doc: DesignDoc;
  flaws: DesignFlaw[];
  /** localStorage key suffix for found/revealed state. Default: doc.title. */
  storageKey?: string;
}

// ---------------------------------------------------------------------------

const SEVERITY: Record<FlawSeverity, { label: string; badge: string; mark: string }> = {
  critical: {
    label: 'Critical',
    badge: 'border-rose-500/50 bg-rose-500/10 text-rose-300',
    mark: 'bg-rose-500/20 decoration-rose-400',
  },
  major: {
    label: 'Major',
    badge: 'border-amber-500/50 bg-amber-500/10 text-amber-300',
    mark: 'bg-amber-500/20 decoration-amber-400',
  },
  minor: {
    label: 'Minor',
    badge: 'border-sky-500/50 bg-sky-500/10 text-sky-300',
    mark: 'bg-sky-500/15 decoration-sky-400',
  },
};

const SEVERITY_ORDER: FlawSeverity[] = ['critical', 'major', 'minor'];

interface CritiqueState {
  found: string[];
  revealed: boolean;
}

export function DesignDocCritique({ doc, flaws, storageKey }: DesignDocCritiqueProps) {
  const [state, setState] = usePersistentState<CritiqueState>(`critique:${storageKey ?? doc.title}`, {
    found: [],
    revealed: false,
  });
  const [selected, setSelected] = useState<string | null>(null);
  const [hints, setHints] = useState(false);
  const [misses, setMisses] = useState(0);
  const [flash, setFlash] = useState<string | null>(null);

  const flawById = new Map(flaws.map((f) => [f.id, f]));
  const isVisible = (id: string) => state.revealed || state.found.includes(id);

  const clickFlaw = (id: string) => {
    if (!state.found.includes(id)) setState((s) => ({ ...s, found: [...s.found, id] }));
    setSelected(id);
  };

  const clickDecoy = (key: string) => {
    setMisses((m) => m + 1);
    setFlash(key);
  };

  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 450);
    return () => clearTimeout(t);
  }, [flash]);

  const reset = () => {
    setState({ found: [], revealed: false });
    setSelected(null);
    setMisses(0);
  };

  const unfound = flaws.filter((f) => !state.found.includes(f.id));
  const unfoundSummary = SEVERITY_ORDER.map((sev) => {
    const n = unfound.filter((f) => f.severity === sev).length;
    return n ? `${n} ${SEVERITY[sev].label.toLowerCase()}` : null;
  })
    .filter(Boolean)
    .join(', ');

  const renderSegments = (segments: DocSegment[], keyPrefix: string) =>
    segments.map((seg, i) => {
      const key = `${keyPrefix}-${i}`;
      if (typeof seg === 'string') {
        return (
          <span
            key={key}
            onClick={() => clickDecoy(key)}
            className={cn(
              'cursor-pointer rounded-sm transition-colors hover:bg-zinc-700/40',
              flash === key && 'bg-zinc-600/50',
            )}
          >
            {seg}
          </span>
        );
      }
      const flaw = flawById.get(seg.flawId);
      const visible = isVisible(seg.flawId);
      return (
        <span
          key={key}
          onClick={() => clickFlaw(seg.flawId)}
          className={cn(
            'cursor-pointer rounded-sm transition-colors',
            visible && flaw
              ? cn(SEVERITY[flaw.severity].mark, 'underline decoration-2 underline-offset-2')
              : 'hover:bg-zinc-700/40',
            hints && !visible && 'underline decoration-zinc-500 decoration-dotted underline-offset-4',
            selected === seg.flawId && 'ring-1 ring-zinc-300',
          )}
        >
          {seg.text}
        </span>
      );
    });

  return (
    <div className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900/40">
      <div className="flex flex-wrap items-center gap-3 border-b border-zinc-800 px-4 py-2 text-xs">
        <span className="flex items-center gap-1.5 text-zinc-300">
          <MessageSquareWarning className="size-3.5 text-amber-400" />
          Review this design. Click the sentences you'd flag.
        </span>
        <span className="ml-auto font-mono text-zinc-400 tabular-nums">
          {state.found.length}/{flaws.length} found · {misses} misses
        </span>
        <ToolbarButton active={hints} onClick={() => setHints((h) => !h)} icon={Lightbulb} label="Hints" />
        <ToolbarButton
          active={state.revealed}
          onClick={() => setState((s) => ({ ...s, revealed: !s.revealed }))}
          icon={Eye}
          label="Reveal all"
        />
        <ToolbarButton onClick={reset} icon={RotateCcw} label="Reset" />
      </div>

      <div className="grid md:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
        {/* Left: the document */}
        <div className="max-h-[42rem] overflow-y-auto border-zinc-800 px-6 py-5 md:border-r">
          <div className="mb-5 border-b border-zinc-800 pb-4">
            <p className="flex items-center gap-1.5 font-mono text-[11px] text-zinc-500">
              <FileText className="size-3" /> RFC {doc.status && <>· {doc.status}</>}
            </p>
            <h3 className="mt-1 text-base font-semibold text-zinc-100">{doc.title}</h3>
            <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 text-[11px] text-zinc-500">
              <dt>Author</dt>
              <dd className="text-zinc-400">{doc.author}</dd>
              {doc.date && (
                <>
                  <dt>Date</dt>
                  <dd className="text-zinc-400">{doc.date}</dd>
                </>
              )}
              {doc.reviewers && (
                <>
                  <dt>Reviewers</dt>
                  <dd className="text-zinc-400">{doc.reviewers.join(', ')}</dd>
                </>
              )}
            </dl>
          </div>

          <div className="space-y-5 text-sm leading-relaxed text-zinc-300">
            {doc.sections.map((section, si) => (
              <section key={si}>
                <h4 className="mb-2 text-sm font-semibold text-zinc-100">
                  {si + 1}. {section.heading}
                </h4>
                <div className="space-y-2">
                  {section.blocks.map((block, bi) => {
                    const k = `${si}-${bi}`;
                    if (block.type === 'p') return <p key={k}>{renderSegments(block.content, k)}</p>;
                    if (block.type === 'list')
                      return (
                        <ul key={k} className="list-disc space-y-1 pl-5 marker:text-zinc-600">
                          {block.items.map((item, ii) => (
                            <li key={ii}>{renderSegments(item, `${k}-${ii}`)}</li>
                          ))}
                        </ul>
                      );
                    const flaw = block.flawId ? flawById.get(block.flawId) : undefined;
                    const visible = block.flawId ? isVisible(block.flawId) : false;
                    return (
                      <pre
                        key={k}
                        onClick={() => (block.flawId ? clickFlaw(block.flawId) : clickDecoy(k))}
                        className={cn(
                          'cursor-pointer overflow-x-auto rounded border bg-zinc-950 p-3 font-mono text-xs text-zinc-300 transition-colors',
                          visible && flaw ? SEVERITY[flaw.severity].badge : 'border-zinc-800 hover:border-zinc-600',
                          hints && block.flawId && !visible && 'border-dashed border-zinc-500',
                          flash === k && 'border-zinc-500',
                        )}
                      >
                        {block.code}
                      </pre>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        </div>

        {/* Right: review comments */}
        <div className="max-h-[42rem] overflow-y-auto border-t border-zinc-800 bg-zinc-950/40 p-4 md:border-t-0">
          <h4 className="mb-3 text-xs font-semibold tracking-wider text-zinc-500 uppercase">Review comments</h4>
          <ul className="space-y-3">
            {flaws
              .filter((f) => isVisible(f.id))
              .map((f) => (
                <FlawComment
                  key={f.id}
                  flaw={f}
                  found={state.found.includes(f.id)}
                  selected={selected === f.id}
                  onSelect={() => setSelected(f.id)}
                />
              ))}
          </ul>
          {!state.revealed && unfound.length > 0 && (
            <p className="mt-3 rounded border border-dashed border-zinc-800 px-3 py-2 text-xs text-zinc-500">
              {unfound.length} still hidden ({unfoundSummary}).
            </p>
          )}
          {state.found.length === flaws.length && flaws.length > 0 && (
            <p className="mt-3 text-xs text-emerald-400">All flaws found.</p>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Internals

function FlawComment({
  flaw,
  found,
  selected,
  onSelect,
}: {
  flaw: DesignFlaw;
  found: boolean;
  selected: boolean;
  onSelect: () => void;
}) {
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [selected]);

  return (
    <li
      ref={ref}
      onClick={onSelect}
      className={cn(
        'cursor-pointer rounded-md border bg-zinc-900 p-3 text-xs transition-colors',
        selected ? 'border-zinc-400' : 'border-zinc-800 hover:border-zinc-700',
      )}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={cn('rounded border px-1 py-px text-[10px]', SEVERITY[flaw.severity].badge)}>
          {SEVERITY[flaw.severity].label}
        </span>
        {flaw.category && <span className="text-[10px] text-zinc-500">{flaw.category}</span>}
        {!found && <span className="ml-auto text-[10px] text-rose-400">missed</span>}
      </div>
      <p className="mt-1.5 font-medium text-zinc-100">{flaw.title}</p>
      <p className="mt-1 text-[11px] text-zinc-500">{flaw.reviewer ?? 'Staff reviewer'}:</p>
      <div className="mt-0.5 leading-relaxed text-zinc-300">{flaw.comment}</div>
      {flaw.fix && (
        <details className="mt-2 text-zinc-400">
          <summary className="cursor-pointer text-zinc-500 hover:text-zinc-300">Suggested fix</summary>
          <div className="mt-1 leading-relaxed">{flaw.fix}</div>
        </details>
      )}
    </li>
  );
}

function ToolbarButton({
  active,
  onClick,
  icon: Icon,
  label,
}: {
  active?: boolean;
  onClick: () => void;
  icon: typeof Eye;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'flex items-center gap-1 rounded border px-2 py-0.5 transition-colors',
        active ? 'border-zinc-500 bg-zinc-800 text-zinc-100' : 'border-zinc-700 text-zinc-400 hover:text-zinc-200',
      )}
    >
      <Icon className="size-3.5" /> {label}
    </button>
  );
}
