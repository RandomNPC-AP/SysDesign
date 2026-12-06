import { useState } from 'react';
import { ArrowRight, CheckCircle2, ChevronDown, ExternalLink, ShieldCheck } from 'lucide-react';
import { DesignDocCritique, ExerciseCard, TradeoffMatrix } from '@/components/lab';
import { Prose, Section } from '@/components/ui/Section';
import { Tabs } from '@/components/ui/Tabs';
import { cn } from '@/lib/cn';
import { HintTerm, Simulator } from './Simulator';
import {
  READING_VERIFIED_ON,
  aiRows,
  bookingFlowSteps,
  criteria,
  doc,
  drills,
  estimate,
  flaws,
  hotelVsSeat,
  layers,
  lenses,
  matrixFootnote,
  mcq,
  mechanics,
  naive,
  notCited,
  options,
  readings,
  supplementaryReadings,
  tradeoffs,
  whyThisExists,
  type MechanicCategory,
  type Reading,
} from './data';

const CHAPTER_ID = 'mastery-10-reservation-system';

const MECHANIC_FILTERS: readonly ('All' | MechanicCategory)[] = [
  'All',
  'DB guards',
  'Holds & retries',
  'Admission & channels',
];

export default function ReservationSystemChapter() {
  return (
    <Tabs
      storageKey={`${CHAPTER_ID}-tabs`}
      tabs={[
        { id: 'core', label: 'Core & Simulator', content: <CoreTab /> },
        { id: 'cloud', label: 'Cloud & AI Map', content: <CloudTab /> },
        { id: 'critique', label: 'Design Doc Critique', content: <CritiqueTab /> },
        { id: 'drills', label: 'Interview Drills', content: <DrillsTab /> },
        { id: 'blogs', label: 'Real-World Blogs', content: <BlogsTab /> },
      ]}
    />
  );
}

function CoreTab() {
  return (
    <>
      <Section title="Why this exists">
        <div className="grid gap-3 md:grid-cols-3">
          {whyThisExists.map((col) => (
            <div key={col.heading} className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
              <p
                className={cn(
                  'text-sm font-medium',
                  col.tone === 'wall'
                    ? 'text-rose-300'
                    : col.tone === 'fix'
                      ? 'text-emerald-300'
                      : 'text-zinc-200',
                )}
              >
                {col.heading}
              </p>
              <p className="mt-1.5 leading-relaxed text-zinc-300">{col.body}</p>
            </div>
          ))}
        </div>
      </Section>

      <Section
        title="Follow one booking"
        lede="Trace user_42 claiming seat_A12 with idem_key=r88 from edge admission through atomic DB hold and lazy expiry."
      >
        <ol className="grid gap-2 md:grid-cols-4">
          {bookingFlowSteps.map((s, idx) => (
            <li
              key={s.step}
              className="relative rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] tabular-nums text-sky-400">{s.step}</span>
                {idx < bookingFlowSteps.length - 1 && (
                  <ArrowRight className="hidden size-3.5 text-zinc-600 opacity-70 md:block" />
                )}
              </div>
              <p className="mt-1 font-medium text-zinc-100">{s.title}</p>
              <p className="mt-1 leading-relaxed text-zinc-400">{s.detail}</p>
            </li>
          ))}
        </ol>
      </Section>

      <Section title="The mental model">
        <Prose>
          <p>
            A reservation system sells a <strong>finite, individually identified inventory</strong> to far more people than it
            has units, under a burst. It must never sell one unit twice, must not strand units in holds nobody will pay for,
            and must keep the inventory write path alive while demand is 100–1,000× supply.
          </p>
        </Prose>
        <div className="overflow-x-auto rounded-lg border border-zinc-800">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-800 text-zinc-500">
              <tr>
                <th className="px-3 py-2 font-medium">Layer</th>
                <th className="px-3 py-2 font-medium">Question</th>
                <th className="px-3 py-2 font-medium">Senior answer</th>
              </tr>
            </thead>
            <tbody>
              {layers.map((l) => (
                <tr key={l.layer} className="border-b border-zinc-800/60 align-top last:border-0">
                  <td className="px-3 py-2 font-medium text-zinc-100">{l.layer}</td>
                  <td className="px-3 py-2 text-zinc-300">{l.question}</td>
                  <td className="px-3 py-2 text-emerald-300/90">{l.answer}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="rounded-md border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-xs leading-relaxed text-zinc-400">
          <span className="text-zinc-300">Hotel vs seat inventory: </span>
          {hotelVsSeat}
        </p>
        <div className="grid gap-2 md:grid-cols-3">
          {lenses.map((l) => (
            <div key={l.lens} className="rounded-md border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-xs">
              <p className="font-medium text-zinc-100">{l.lens}</p>
              <p className="mt-0.5 leading-relaxed text-zinc-400">{l.text}</p>
            </div>
          ))}
        </div>
        <p className="text-[11px] text-zinc-500">
          Scope: isolation anomalies are M09 (applied here, not re-derived); multi-region LWW and CRDT/escrow are ddia-06;
          fencing and lease safety are M15; payment idempotency is M17/M18; shedding and limiters are M23/M24. Single region,
          one primary; the only multi-copy inventory is the partner-channel sync.
        </p>
      </Section>

      <MechanicsSection />

      <Section title="Why naive solutions fail at scale">
        <details className="group rounded-lg border border-zinc-800 bg-zinc-900/40">
          <summary className="cursor-pointer px-3 py-2 text-xs text-zinc-300 select-none hover:text-zinc-100">
            Seven naive designs and why each fails
          </summary>
          <ol className="space-y-2 border-t border-zinc-800 p-3">
            {naive.map((n, i) => (
              <li key={n.claim} className="flex gap-3 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2 text-sm">
                <span className="font-mono text-xs leading-5 tabular-nums text-zinc-600">{i + 1}</span>
                <div>
                  <p className="font-medium text-zinc-100">{n.claim}</p>
                  <p className="mt-0.5 text-xs leading-relaxed text-zinc-400">{n.why}</p>
                </div>
              </li>
            ))}
          </ol>
        </details>
      </Section>

      <Section title="The 3 trade-offs interviewers actually probe">
        <div className="grid gap-3 md:grid-cols-3">
          {tradeoffs.map((t) => (
            <div key={t.title} className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
              <p className="text-sm font-medium text-zinc-100">{t.title}</p>
              <p className="mt-1 leading-relaxed text-zinc-400">
                <span className="text-zinc-500">Mid-level: </span>
                {t.mid}
              </p>
              <p className="mt-2 leading-relaxed text-zinc-300">
                <span className="text-violet-300">Senior/Staff signal: </span>
                {t.signal}
              </p>
            </div>
          ))}
        </div>
      </Section>

      <Section
        title="Break it: On-Sale Lab"
        lede="Pick a preset, then change one control: the concurrency strategy, seat selection, the waiting room, or the hold expiry."
      >
        <Simulator />
      </Section>
    </>
  );
}

function MechanicsSection() {
  const [filter, setFilter] = useState<'All' | MechanicCategory>('All');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({ 'db-guards': true });

  const visible = filter === 'All' ? mechanics : mechanics.filter((m) => m.category === filter);
  const allOpen = visible.length > 0 && visible.every((m) => expanded[m.id]);

  const toggleOne = (id: string) => {
    setExpanded((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const toggleAll = () => {
    setExpanded((prev) => {
      const next = { ...prev };
      for (const item of visible) next[item.id] = !allOpen;
      return next;
    });
  };

  return (
    <Section
      title="How the mechanics work"
      lede="Filter by layer and expand each card for the plain-English definition, a concrete walkthrough, and what breaks at scale."
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter mechanics by layer">
          {MECHANIC_FILTERS.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setFilter(cat)}
              aria-pressed={filter === cat}
              className={cn(
                'rounded-md border px-2.5 py-1 text-xs transition-colors',
                filter === cat
                  ? 'border-sky-500/60 bg-sky-500/10 text-sky-300'
                  : 'border-zinc-800 bg-zinc-900/40 text-zinc-400 hover:border-zinc-600 hover:text-zinc-200',
              )}
            >
              {cat}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={toggleAll}
          className="text-xs text-zinc-400 transition-colors hover:text-zinc-100"
        >
          {allOpen ? 'Collapse all' : 'Expand all'}
        </button>
      </div>

      <div className="space-y-2">
        {visible.map((card) => {
          const isOpen = !!expanded[card.id];
          return (
            <div key={card.id} className="rounded-lg border border-zinc-800 bg-zinc-900/40">
              <button
                type="button"
                onClick={() => toggleOne(card.id)}
                aria-expanded={isOpen}
                className="flex w-full items-start justify-between gap-3 px-3 py-2.5 text-left transition-colors hover:bg-zinc-900/60"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-zinc-100">{card.title}</span>
                    <span className="rounded border border-zinc-800 bg-zinc-950/60 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                      {card.category}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-zinc-400">{card.summary}</p>
                </div>
                <ChevronDown
                  className={cn(
                    'mt-0.5 size-3.5 shrink-0 text-zinc-400 opacity-70 transition-transform',
                    isOpen && 'rotate-180',
                  )}
                />
              </button>

              {isOpen && (
                <div className="grid gap-3 border-t border-zinc-800 bg-zinc-950/40 p-3 text-xs md:grid-cols-3">
                  <div>
                    <p className="font-medium text-sky-300">Plain-English definition</p>
                    <p className="mt-1 leading-relaxed text-zinc-300">{card.definition}</p>
                  </div>
                  <div>
                    <p className="font-medium text-emerald-300">How it works (concrete example)</p>
                    <p className="mt-1 leading-relaxed text-zinc-300">{card.howItWorks}</p>
                  </div>
                  <div>
                    <p className="font-medium text-amber-300">The catch at scale</p>
                    <p className="mt-1 leading-relaxed text-zinc-300">{card.catchAtScale}</p>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </Section>
  );
}

function CloudTab() {
  return (
    <>
      <Section
        title="Booking building blocks"
        lede="Filter by provider or category (Inventory store / Lock / Single-writer queue / Admission control), expand rows for the quirks."
      >
        <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
          <p className="mb-1.5 flex items-center gap-1.5 font-medium text-zinc-100">
            <ShieldCheck className="size-3.5 text-emerald-400" /> Rule of thumb
          </p>
          <ul className="space-y-1.5 leading-relaxed text-zinc-300">
            <li className="flex items-start gap-2">
              <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-emerald-400 opacity-70" />
              <span>
                <strong className="text-zinc-100">Always enforce no-double-sale in the database:</strong> use{' '}
                <code className="font-mono text-zinc-200">UNIQUE (event_id, seat_id)</code>, a conditional{' '}
                <code className="font-mono text-zinc-200">UPDATE … WHERE status=&apos;open&apos;</code>, or Postgres{' '}
                <code className="font-mono text-zinc-200">EXCLUDE USING GIST</code>—never trust a Redis{' '}
                <code className="font-mono text-zinc-200">SET NX</code>{' '}
                <HintTerm
                  as="span"
                  hint="A time-based lease lock in Redis that expires by clock time even if the worker holding it stalled; cannot prevent double sales without a DB guard or M15 fencing token."
                  className="text-zinc-100"
                >
                  advisory lock
                </HintTerm>{' '}
                alone.
              </span>
            </li>
            <li className="flex items-start gap-2">
              <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-emerald-400 opacity-70" />
              <span>
                <strong className="text-zinc-100">Expire holds lazily in the query:</strong> check{' '}
                <code className="font-mono text-zinc-200">hold_expires_at &lt; now()</code> directly (
                <HintTerm
                  as="span"
                  hint="Computing availability inline using status = 'open' OR hold_expires_at < now() so abandoned carts return at TTL exactly (0 expiry delay), while a background job deletes old rows later."
                  className="text-zinc-100"
                >
                  lazy expiry
                </HintTerm>
                ) instead of waiting on a cron sweeper or DynamoDB&apos;s multi-day TTL, which strand{' '}
                <HintTerm
                  as="span"
                  hint="Seats locked by abandoned carts or duplicate timeout retries: dead holds = hold rate × (1 − conversion) × (TTL + expiry delay)."
                  className="text-zinc-100"
                >
                  dead holds
                </HintTerm>
                .
              </span>
            </li>
            <li className="flex items-start gap-2">
              <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-emerald-400 opacity-70" />
              <span>
                <strong className="text-zinc-100">Put a virtual waiting room in front of stadium-scale spikes:</strong>{' '}
                size release rate <code className="font-mono text-zinc-200">W = u·C / attempts</code> from inventory DB
                capacity (not stateless web pods), validate tokens at the edge, and warn buyers queued past remaining
                inventory.
              </span>
            </li>
          </ul>
        </div>
        <TradeoffMatrix criteria={criteria} options={options} footnote={matrixFootnote} />
      </Section>
      <Section title="AI-systems angle" lede="Where holds, waiting rooms and idempotent reserves reappear in AI infrastructure.">
        <div className="overflow-x-auto rounded-lg border border-zinc-800">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-800 text-zinc-500">
              <tr>
                <th className="px-3 py-2 font-medium">Concept</th>
                <th className="px-3 py-2 font-medium">Where it shows up</th>
              </tr>
            </thead>
            <tbody>
              {aiRows.map((r) => (
                <tr key={r.concept} className="border-b border-zinc-800/60 align-top last:border-0">
                  <td className="px-3 py-2 font-medium text-zinc-100">{r.concept}</td>
                  <td className="px-3 py-2 leading-relaxed text-zinc-300">{r.text}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
    </>
  );
}

function CritiqueTab() {
  return (
    <Section
      title="Review RFC-518"
      lede="A reserved-seating design headed for approval. Find the four sentences a Staff reviewer would block it on."
    >
      <p className="rounded-md border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-xs leading-relaxed text-zinc-400">
        Watch for four recurring booking failure modes:{' '}
        <HintTerm
          as="span"
          hint="A time-limited Redis SET NX key released by the clock rather than the holder; GC pauses or async failover allow two workers to write concurrently."
          className="text-zinc-200"
        >
          advisory lock
        </HintTerm>{' '}
        misuse, a best-available{' '}
        <HintTerm
          as="span"
          hint="Every buyer's ORDER BY rank LIMIT 1 FOR UPDATE query queues behind the same top row, collapsing throughput to ~1,000 / T holds/s."
          className="text-zinc-200"
        >
          head-row convoy
        </HintTerm>
        , cron-stranded{' '}
        <HintTerm
          as="span"
          hint="Abandoned carts kept off the market until a periodic sweeper deletes them (hold rate × (1 − c) × (TTL + expiry delay))."
          className="text-zinc-200"
        >
          dead holds
        </HintTerm>
        , and timeout-triggered{' '}
        <HintTerm
          as="span"
          hint="Duplicate holds created when a client retries a slow POST /reserve without an idempotency key after the first call already committed."
          className="text-zinc-200"
        >
          ghost holds
        </HintTerm>
        .
      </p>
      <DesignDocCritique doc={doc} flaws={flaws} storageKey={`${CHAPTER_ID}-rfc`} />
    </Section>
  );
}

function DrillsTab() {
  return (
    <>
      <Section title="Quick check">
        <ExerciseCard exercise={mcq} />
      </Section>
      <Section title="Back-of-the-envelope" lede="Answers validate as you type. Accepts 560, 50, 46.7k, 1.95M, 30.">
        <ExerciseCard exercise={estimate} />
      </Section>
      <Section title="Defend your answer" lede="Write your answer first, then score yourself against the rubric.">
        {drills.map((d) => (
          <ExerciseCard key={d.id} exercise={d} />
        ))}
      </Section>
    </>
  );
}

function BlogsTab() {
  return (
    <>
      <Section title="Verified reading room" lede={`URLs were fetched or located in ${READING_VERIFIED_ON}; caveats are noted per link.`}>
        <ol className="space-y-3">
          {readings.map((r, i) => (
            <ReadingCard key={r.url} reading={r} index={i + 1} />
          ))}
        </ol>
      </Section>
      <Section title="Supplementary">
        <ul className="space-y-3">
          {supplementaryReadings.map((r) => (
            <ReadingCard key={r.url} reading={r} />
          ))}
        </ul>
        <p className="text-[11px] leading-relaxed text-zinc-500">{notCited}</p>
      </Section>
    </>
  );
}

function ReadingCard({ reading, index }: { reading: Reading; index?: number }) {
  return (
    <li className="list-none rounded-lg border border-zinc-800 bg-zinc-900/40 p-4">
      <div className="flex items-start gap-3">
        {index !== undefined && <span className="font-mono text-xs leading-5 tabular-nums text-zinc-600">{index}</span>}
        <div className="min-w-0 flex-1">
          <a
            href={reading.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-sky-300 hover:text-sky-200"
          >
            {reading.title}
            <ExternalLink className="size-3.5 opacity-70" />
          </a>
          <p className="text-[11px] text-zinc-500">{reading.source}</p>
          <p className="mt-0.5 font-mono text-[10px] break-all text-zinc-600">{reading.url}</p>
          {reading.extra && (
            <a
              href={reading.extra.url}
              target="_blank"
              rel="noreferrer"
              className="mt-0.5 inline-flex items-center gap-1 text-[11px] text-sky-300 hover:text-sky-200"
            >
              {reading.extra.label}
              <ExternalLink className="size-3 opacity-70" />
            </a>
          )}
          <p className="mt-2 text-xs leading-relaxed text-zinc-300">
            <span className="text-zinc-500">Takeaway: </span>
            {reading.takeaway}
          </p>
          {reading.note && <p className="mt-1 text-[11px] leading-relaxed text-amber-300/80">{reading.note}</p>}
        </div>
      </div>
    </li>
  );
}
