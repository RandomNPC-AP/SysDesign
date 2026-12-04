import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Check, ChevronRight, Copy, Play } from 'lucide-react';
import {
  baselineModules,
  blindSpots,
  lensLegend,
  masteryModules,
  matchesBlindSpot,
  sourceCanon,
  type BlindSpotId,
  type RoadmapModule,
} from '@/data/roadmap';
import { useRoadmapStatus, type RoadmapStatus } from '@/lib/roadmapStatus';
import { cn } from '@/lib/cn';

type Filter = BlindSpotId | 'all';

export function HomePage() {
  const status = useRoadmapStatus();
  const [filter, setFilter] = useState<Filter>('all');

  return (
    <div className="mx-auto max-w-5xl space-y-10 px-8 py-10">
      <Header status={status} />
      <StudyLoop />
      <section>
        <FilterBar value={filter} onChange={setFilter} />
        <div className="mt-6 space-y-8">
          <ModuleGroup
            title="Baseline"
            caption="Built before the track. Every module treats these as already known."
            modules={baselineModules}
            paired={false}
            filter={filter}
            status={status}
          />
          <ModuleGroup
            title="Tier 1 · Interview Core"
            caption="M01–M12: the highest-leverage primitives and canonical interview designs."
            modules={masteryModules.filter((m) => m.tier === 1)}
            paired
            filter={filter}
            status={status}
          />
          <ModuleGroup
            title="Tier 2 · Staff Deep-Dives"
            caption="M13–M24: storage, consensus, streaming, OLAP and overload, at L5/L6 and internal-RFC depth."
            modules={masteryModules.filter((m) => m.tier === 2)}
            paired
            filter={filter}
            status={status}
          />
        </div>
      </section>
      <CheatSheet />
      <Footer />
    </div>
  );
}

// ---------------------------------------------------------------------------
// 1. Header & progress strip

function Header({ status }: { status: RoadmapStatus }) {
  const next = status.nextUp;
  return (
    <header>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-2xl">
          <h1 className="text-2xl font-semibold text-zinc-50">System Design Lab · Mission Control</h1>
          <p className="mt-2 text-sm leading-relaxed text-zinc-400">
            Topics are synthesized across several books, not read one book at a time. Each{' '}
            <span className="text-zinc-200">Primitive</span> is followed by a{' '}
            <span className="text-zinc-200">Case Study</span> that puts it under pressure, in two tiers: the interview
            core first, then Staff-level deep-dives.
          </p>
        </div>
        {next ? (
          <Link
            to={`/chapter/${next.module.slug}`}
            className="flex items-center gap-2 rounded-md border border-sky-500/50 bg-sky-500/15 px-4 py-2 text-sm text-sky-100 hover:bg-sky-500/25"
          >
            <Play className="size-3.5" />
            <span>
              <span className="block text-[11px] text-sky-300/80">
                {next.reason === 'continue' ? 'Continue · Next up' : 'All built chapters done · Review latest'}
              </span>
              <span className="font-mono text-xs text-sky-300">{next.module.code}</span> {next.module.title}
            </span>
          </Link>
        ) : (
          <p className="text-xs text-zinc-500">No chapters built yet.</p>
        )}
      </div>

      <div className="mt-6 grid gap-3 md:grid-cols-2">
        <TierProgress label="Tier 1 · Interview Core" modules={masteryModules.filter((m) => m.tier === 1)} status={status} />
        <TierProgress label="Tier 2 · Staff Deep-Dives" modules={masteryModules.filter((m) => m.tier === 2)} status={status} />
      </div>
    </header>
  );
}

function TierProgress({ label, modules, status }: { label: string; modules: RoadmapModule[]; status: RoadmapStatus }) {
  const total = modules.length;
  const built = modules.filter(status.isBuilt).length;
  const done = modules.filter(status.isCompleted).length;
  const pct = (n: number) => (total ? (n / total) * 100 : 0);
  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3">
      <div className="flex items-baseline justify-between text-xs">
        <span className="font-medium text-zinc-100">{label}</span>
        <span className="font-mono text-zinc-400 tabular-nums">
          <span className="text-zinc-300">{built}</span> built · <span className="text-emerald-300">{done}</span>{' '}
          completed / {total}
        </span>
      </div>
      <div
        className="relative mt-2 h-1.5 overflow-hidden rounded bg-zinc-800"
        role="img"
        aria-label={`${label}: ${built} of ${total} built, ${done} completed`}
      >
        <div className="absolute inset-y-0 left-0 bg-zinc-500" style={{ width: `${pct(built)}%` }} />
        <div className="absolute inset-y-0 left-0 bg-emerald-500" style={{ width: `${pct(done)}%` }} />
      </div>
      <div className="mt-1.5 flex gap-3 text-[11px] text-zinc-500">
        <span className="flex items-center gap-1">
          <span className="size-2 rounded-sm bg-zinc-500" /> Built
        </span>
        <span className="flex items-center gap-1">
          <span className="size-2 rounded-sm bg-emerald-500" /> Completed
        </span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 2. Study loop & lens legend

const LOOP = ['Break the Simulator (Presets)', 'Scan Cloud & AI Map', 'Hunt 4 RFC Flaws', 'Run 1 Drill'];

function StudyLoop() {
  return (
    <section className="grid gap-4 lg:grid-cols-[1fr_auto]">
      <div>
        <h2 className="text-sm font-semibold text-zinc-100">25-minute study loop</h2>
        <ol className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
          {LOOP.map((step, i) => (
            <li key={step} className="flex items-center gap-1.5">
              <span className="rounded-md border border-zinc-800 bg-zinc-900/40 px-2.5 py-1.5 text-zinc-300">
                <span className="mr-1.5 font-mono text-zinc-500">{i + 1}.</span>
                {step}
              </span>
              {i < LOOP.length - 1 && <ArrowRight className="size-3.5 text-zinc-600" />}
            </li>
          ))}
        </ol>
      </div>
      <div>
        <h2 className="text-sm font-semibold text-zinc-100">Three lenses</h2>
        <ul className="mt-2 flex flex-wrap gap-1.5 text-xs">
          {lensLegend.map((l) => (
            <li key={l.key} className="rounded-full border border-zinc-700 px-2.5 py-1">
              <span className="text-zinc-100">{l.label}</span>
              <span className="text-zinc-500"> · {l.blurb}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// 3. Blind-spot filter

function FilterBar({ value, onChange }: { value: Filter; onChange: (f: Filter) => void }) {
  const pills: { id: Filter; label: string; title?: string }[] = [
    { id: 'all', label: 'All' },
    ...blindSpots.map((b) => ({ id: b.id, label: b.label, title: b.scope })),
  ];
  return (
    <div>
      <h2 className="text-lg font-semibold text-zinc-100">Roadmap</h2>
      <p className="mt-1 text-sm text-zinc-400">
        Filter by blind spot to highlight the modules that own or exercise it.
      </p>
      <div className="mt-3 flex flex-wrap gap-1.5" role="radiogroup" aria-label="Blind-spot filter">
        {pills.map((p) => {
          const active = p.id === value;
          return (
            <button
              key={p.id}
              type="button"
              role="radio"
              aria-checked={active}
              title={p.title}
              onClick={() => onChange(p.id)}
              className={cn(
                'rounded-full border px-3 py-1 text-xs transition-colors',
                active
                  ? 'border-sky-500/60 bg-sky-500/15 text-sky-200'
                  : 'border-zinc-700 text-zinc-400 hover:border-zinc-500 hover:text-zinc-200',
              )}
            >
              {p.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 4. Paired roadmap

function ModuleGroup({
  title,
  caption,
  modules,
  paired,
  filter,
  status,
}: {
  title: string;
  caption: string;
  modules: RoadmapModule[];
  paired: boolean;
  filter: Filter;
  status: RoadmapStatus;
}) {
  const matches = (m: RoadmapModule) => filter === 'all' || matchesBlindSpot(m, filter);
  const card = (m: RoadmapModule) => (
    <ModuleCard key={m.slug} m={m} status={status} dim={!matches(m)} highlight={filter !== 'all' && matches(m)} />
  );

  const rows: RoadmapModule[][] = [];
  if (paired) for (let i = 0; i < modules.length; i += 2) rows.push(modules.slice(i, i + 2));

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-baseline gap-x-3">
        <h3 className="text-sm font-semibold text-zinc-100">{title}</h3>
        <p className="text-xs text-zinc-500">{caption}</p>
      </div>
      {paired ? (
        <div className="space-y-2">
          {rows.map(([p, c]) => (
            <div key={p.slug} className="grid gap-2 md:grid-cols-[1fr_auto_1fr] md:items-start">
              {card(p)}
              <ArrowRight className="hidden size-3.5 self-center text-zinc-600 md:block" aria-hidden />
              {c ? card(c) : <div />}
            </div>
          ))}
        </div>
      ) : (
        <div className="grid gap-2 md:grid-cols-2">{modules.map(card)}</div>
      )}
    </div>
  );
}

function ModuleCard({
  m,
  status,
  dim,
  highlight,
}: {
  m: RoadmapModule;
  status: RoadmapStatus;
  dim: boolean;
  highlight: boolean;
}) {
  const built = status.isBuilt(m);
  const completed = status.isCompleted(m);
  const [open, setOpen] = useState(false);
  const areaLabels = blindSpots.filter((b) => matchesBlindSpot(m, b.id));

  return (
    <article
      className={cn(
        'rounded-lg border p-3 transition-opacity',
        built ? 'bg-zinc-900/40' : 'bg-zinc-900/15',
        highlight ? 'border-sky-500/50' : 'border-zinc-800',
        dim && 'opacity-35',
      )}
    >
      <div className="flex items-center gap-2 text-[11px]">
        <span className="font-mono text-zinc-500 tabular-nums">{m.code}</span>
        <span className="text-zinc-500">{m.type}</span>
        {m.pairsWith.length > 0 && <span className="font-mono text-zinc-600">↔ {m.pairsWith.join(' + ')}</span>}
        <span className="ml-auto flex items-center gap-1.5">
          {completed && (
            <span className="flex items-center gap-0.5 text-emerald-300">
              <Check className="size-3.5" strokeWidth={3} /> Completed
            </span>
          )}
          <span
            className={cn(
              'rounded border px-1.5 py-px text-[10px]',
              built ? 'border-emerald-500/40 text-emerald-300' : 'border-zinc-700 text-zinc-500',
            )}
          >
            {built ? 'Built' : 'Planned'}
          </span>
        </span>
      </div>

      {built ? (
        <Link to={`/chapter/${m.slug}`} className="mt-1 block text-sm font-medium text-zinc-100 hover:text-sky-300">
          {m.title}
        </Link>
      ) : (
        <p className="mt-1 text-sm font-medium text-zinc-400">{m.title}</p>
      )}

      {areaLabels.length > 0 && (
        <p className="mt-1 flex flex-wrap gap-1">
          {areaLabels.map((b) => (
            <span key={b.id} className="rounded bg-zinc-800/70 px-1.5 py-px text-[10px] text-zinc-400">
              {b.label}
              {m.primaryAreas.includes(b.id) ? ' · owns' : ''}
            </span>
          ))}
        </p>
      )}

      <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px]">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          className="flex items-center gap-0.5 text-zinc-400 hover:text-zinc-200"
        >
          <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} />
          3-lens angle
        </button>
        {!built && m.command && <CopyCommand slug={m.slug} command={m.command} />}
      </div>

      {open && (
        <dl className="mt-2 space-y-1.5 border-t border-zinc-800 pt-2 text-xs leading-relaxed">
          {lensLegend.map((l) => (
            <div key={l.key}>
              <dt className="inline text-zinc-500">{l.label}: </dt>
              <dd className="inline text-zinc-300">{m.lenses[l.key]}</dd>
            </div>
          ))}
        </dl>
      )}
    </article>
  );
}

function CopyCommand({ slug, command }: { slug: string; command: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
    } catch {
      // Fallback for browsers that block the async clipboard API.
      const ta = document.createElement('textarea');
      ta.value = command;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setCopied(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <button
      type="button"
      onClick={copy}
      title={command}
      className={cn(
        'flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono transition-colors',
        copied
          ? 'border-emerald-500/50 text-emerald-300'
          : 'border-zinc-700 text-zinc-400 hover:border-sky-500/50 hover:text-sky-300',
      )}
    >
      {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5 opacity-70" />}
      {copied ? 'Copied' : `Copy /new-chapter-spec ${slug}`}
    </button>
  );
}

// ---------------------------------------------------------------------------
// 5. Cheat sheet

const ANCHORS: [string, string][] = [
  ['Main-memory reference', '~100 ns'],
  ['NVMe SSD random read', '~0.1 ms'],
  ['Same-AZ round trip', '~0.5–1 ms'],
  ['Cross-AZ round trip (same region)', '~1–2 ms'],
  ['Cross-region round trip', '~70–150 ms'],
  ['Single Redis/Valkey shard', '~100k simple ops/s'],
  ['Single-node Postgres OLTP', '~5k–20k TPS'],
  ['Single Kafka partition', '~10–50 MB/s'],
  ['1 Gbit/s link', '≈ 125 MB/s'],
  ['Seconds per day / per 30-day month', '86,400 (~10⁵) / 2.59M'],
];

const CHECKLIST = [
  'What breaks under a network partition?',
  'Where is the hot key / whale tenant?',
  'What is the retry & idempotency story?',
  'What breaks at 10× load or 10× cardinality?',
  'What are the actual RPO/RTO and invariants?',
];

function CheatSheet() {
  return (
    <details className="group rounded-lg border border-zinc-800 bg-zinc-900/40">
      <summary className="flex cursor-pointer items-center gap-1.5 px-4 py-3 text-sm font-semibold text-zinc-100 select-none hover:bg-zinc-900">
        <ChevronRight className="size-3.5 transition-transform group-open:rotate-90" />
        Pre-interview cheat sheet
      </summary>
      <div className="grid gap-4 border-t border-zinc-800 p-4 md:grid-cols-2">
        <div>
          <h3 className="text-xs font-semibold text-zinc-100">Latency & throughput anchors</h3>
          <p className="mt-0.5 text-[11px] text-amber-300/80">
            Indicative ballparks only: real numbers depend on hardware, payload and configuration.
          </p>
          <table className="mt-2 w-full text-xs">
            <tbody>
              {ANCHORS.map(([k, v]) => (
                <tr key={k} className="border-b border-zinc-800/60 last:border-0">
                  <td className="py-1 pr-3 text-zinc-400">{k}</td>
                  <td className="py-1 text-right font-mono text-zinc-100 tabular-nums">{v}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div>
          <h3 className="text-xs font-semibold text-zinc-100">5-point RFC review checklist</h3>
          <ol className="mt-2 space-y-1.5 text-xs">
            {CHECKLIST.map((q, i) => (
              <li key={q} className="flex gap-2">
                <span className="font-mono text-zinc-500">{i + 1}</span>
                <span className="text-zinc-300">{q}</span>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </details>
  );
}

// ---------------------------------------------------------------------------
// 6. Source canon footer

function Footer() {
  return (
    <footer className="border-t border-zinc-800 pt-4">
      <p className="text-[11px] text-zinc-500">Synthesized from</p>
      <ul className="mt-1.5 flex flex-wrap gap-1.5">
        {sourceCanon.map((s) => (
          <li key={s} className="rounded border border-zinc-800 px-2 py-0.5 text-[11px] text-zinc-400">
            {s}
          </li>
        ))}
      </ul>
      <p className="mt-3 text-[11px] text-zinc-500">
        Honesty rule: every simulator constant, latency and cost figure in this lab is indicative. Verify against
        current vendor docs and your own measurements before relying on it.
      </p>
    </footer>
  );
}
