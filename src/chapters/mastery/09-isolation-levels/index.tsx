import { useState } from 'react';
import { ChevronDown, ChevronRight, ExternalLink, ShieldCheck } from 'lucide-react';
import { DesignDocCritique, ExerciseCard, TradeoffMatrix } from '@/components/lab';
import { Prose, Section } from '@/components/ui/Section';
import { Tabs } from '@/components/ui/Tabs';
import { cn } from '@/lib/cn';
import { HintTerm, Simulator } from './Simulator';
import {
  MECHANIC_CATEGORIES,
  READING_VERIFIED_ON,
  aiRows,
  anomalies,
  criteria,
  doc,
  drills,
  estimate,
  flaws,
  lenses,
  matrixFootnote,
  mcq,
  mechanicsCards,
  mechanisms,
  naive,
  notCited,
  options,
  readings,
  supplementaryReadings,
  tradeoffs,
  type MechanicCategory,
  type Reading,
} from './data';

const CHAPTER_ID = 'mastery-09-isolation-levels';

const TXN_STEPS = [
  {
    step: '01',
    title: 'Concurrent debits arrive',
    detail: 'TX_A ($600) and TX_B ($700) both target budget_7 (remaining = 1,000) inside the same 50 ms window.',
    accent: 'text-sky-300',
  },
  {
    step: '02',
    title: 'Snapshot & row lock',
    detail: 'TX_A opens MVCC snapshot txid=105, reads 1,000, and acquires the exclusive row lock on budget_7 to write 400.',
    accent: 'text-sky-300',
  },
  {
    step: '03',
    title: 'Block or abort (40001)',
    detail: 'TX_B blocks behind the row lock (FOR UPDATE / 2PL), or aborts with SQLSTATE 40001 under SI / SSI once budget_7 changes.',
    accent: 'text-amber-300',
  },
  {
    step: '04',
    title: 'Commit & whole-txn retry',
    detail: 'TX_A commits 400 atomically. TX_B rolls back, restarts from BEGIN on 400, sees 400 < 700, and rejects the overspend.',
    accent: 'text-emerald-300',
  },
] as const;

export default function IsolationLevelsChapter() {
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
        <div className="grid gap-2 md:grid-cols-3">
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
            <p className="font-medium text-rose-300">The wall</p>
            <p className="mt-1 leading-relaxed text-zinc-300">
              Concurrent read-modify-writes silently lose updates or break multi-row invariants under weak defaults
              (Postgres Read Committed, MySQL Repeatable Read), while serializing everything globally collapses hot-row
              throughput into abort storms and long transactions pin MVCC vacuum until bloat or XID wraparound halts
              writes.
            </p>
          </div>
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
            <p className="font-medium text-emerald-300">The fix</p>
            <p className="mt-1 leading-relaxed text-zinc-300">
              Combine MVCC snapshots with the cheapest concurrency control that guards each invariant: single-row atomic{' '}
              <code className="font-mono text-zinc-200">UPDATE</code>, targeted{' '}
              <code className="font-mono text-zinc-200">FOR UPDATE</code> row locks, optimistic version checks, or
              scoped <code className="font-mono text-zinc-200">SERIALIZABLE</code> wrapped in whole-transaction retries.
            </p>
          </div>
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
            <p className="font-medium text-amber-300">When not to use it</p>
            <p className="mt-1 leading-relaxed text-zinc-300">
              Skip <code className="font-mono text-zinc-200">SERIALIZABLE</code> globally when a single-row atomic{' '}
              <code className="font-mono text-zinc-200">UPDATE … WHERE</code> or targeted{' '}
              <code className="font-mono text-zinc-200">FOR UPDATE</code> already protects the invariant cheaply without
              wiring whole-transaction retry loops across every code path.
            </p>
          </div>
        </div>
      </Section>

      <Section
        title="Follow one transaction"
        lede="Trace two concurrent debits hitting budget_7 from initial MVCC snapshot to commit and whole-transaction retry."
      >
        <ol className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {TXN_STEPS.map((s) => (
            <li key={s.step} className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
              <div className="flex items-baseline gap-2">
                <span className={cn('font-mono text-[11px] font-medium tabular-nums', s.accent)}>{s.step}</span>
                <p className="font-medium text-zinc-100">{s.title}</p>
              </div>
              <p className="mt-1 leading-relaxed text-zinc-400">{s.detail}</p>
            </li>
          ))}
        </ol>
      </Section>

      <Section title="The mental model">
        <Prose>
          <p>
            A transaction is a promise that a group of reads and writes behaves as if nothing else ran at the same time.
            Databases sell weaker promises by default because the full one (serializability) costs blocking or aborts. The
            job is to know <strong>which anomaly the default allows, which of your transactions can hit it, and the
            cheapest fix for that transaction</strong>. Every anomaly here happens on one primary with zero replication lag.
          </p>
        </Prose>
        <div className="overflow-x-auto rounded-lg border border-zinc-800">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-800 text-zinc-500">
              <tr>
                <th className="px-3 py-2 font-medium">Anomaly</th>
                <th className="px-3 py-2 font-medium">Shape</th>
                <th className="px-3 py-2 font-medium">Allowed by default in</th>
                <th className="px-3 py-2 font-medium">Typical bug</th>
                <th className="px-3 py-2 font-medium">Cheapest correct fix</th>
              </tr>
            </thead>
            <tbody>
              {anomalies.map((a) => (
                <tr key={a.name} className="border-b border-zinc-800/60 align-top last:border-0">
                  <td className="px-3 py-2 font-medium text-zinc-100">{a.name}</td>
                  <td className="px-3 py-2 text-zinc-300">{a.shape}</td>
                  <td className="px-3 py-2 text-rose-300/90">{a.allowed}</td>
                  <td className="px-3 py-2 text-zinc-400">{a.bug}</td>
                  <td className="px-3 py-2 text-emerald-300/90">{a.fix}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="grid gap-2 md:grid-cols-2">
          {mechanisms.map((m) => (
            <div key={m.title} className="rounded-md border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-xs">
              <p className="font-medium text-zinc-100">{m.title}</p>
              <p className="mt-0.5 leading-relaxed text-zinc-400">{m.text}</p>
            </div>
          ))}
        </div>
        <div className="grid gap-2 md:grid-cols-3">
          {lenses.map((l) => (
            <div key={l.lens} className="rounded-md border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-xs">
              <p className="font-medium text-zinc-100">{l.lens}</p>
              <p className="mt-0.5 leading-relaxed text-zinc-400">{l.text}</p>
            </div>
          ))}
        </div>
        <p className="text-[11px] text-zinc-500">
          Scope: replica lag and read-your-writes are ddia-05/06; 2PC and sagas are M17; booking, holds and SKIP LOCKED are
          M10; LSM/B-tree and WAL are M13. Actual serial execution (VoltDB/Redis-style) is covered in the drills only. Read
          skew is explained here but not simulated: its harm is a wrong report, not a committed invariant breach.
        </p>
      </Section>

      <MechanicsSection />

      <Section title="Why naive solutions fail at scale">
        <details className="group rounded-lg border border-zinc-800 bg-zinc-900/40">
          <summary className="cursor-pointer px-3 py-2 text-xs text-zinc-300 select-none hover:text-zinc-100">
            Seven naive beliefs and why each fails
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
        title="Break it: Isolation Lab"
        lede="Pick a preset, then change one control: the isolation level, the app guard, the engine, or the hot-row count."
      >
        <Simulator />
      </Section>
    </>
  );
}

function MechanicsSection() {
  const [filter, setFilter] = useState<'All' | MechanicCategory>('All');
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({ 'read-committed': true });

  const visible = filter === 'All' ? mechanicsCards : mechanicsCards.filter((c) => c.category === filter);
  const allOpen = visible.length > 0 && visible.every((c) => openIds[c.id]);

  const toggleCard = (id: string) => {
    setOpenIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const toggleAll = () => {
    const next = !allOpen;
    setOpenIds((prev) => {
      const updated = { ...prev };
      for (const c of visible) updated[c.id] = next;
      return updated;
    });
  };

  return (
    <Section
      title="How the mechanics work"
      lede="Filter by topic and expand any card for the plain-English model, a concrete row-level walkthrough, and the catch at scale."
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          {(['All', ...MECHANIC_CATEGORIES] as const).map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setFilter(cat)}
              aria-pressed={filter === cat}
              className={cn(
                'rounded-md border px-2.5 py-1 text-xs transition-colors',
                filter === cat
                  ? 'border-sky-500/60 bg-sky-500/15 text-sky-200'
                  : 'border-zinc-800 bg-zinc-900/40 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200',
              )}
            >
              {cat}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={toggleAll}
          className="text-[11px] text-zinc-400 hover:text-sky-300"
        >
          {allOpen ? 'Collapse visible' : 'Expand visible'}
        </button>
      </div>

      <div className="space-y-2">
        {visible.map((card) => {
          const isOpen = !!openIds[card.id];
          return (
            <div key={card.id} className="rounded-lg border border-zinc-800 bg-zinc-900/40">
              <button
                type="button"
                onClick={() => toggleCard(card.id)}
                aria-expanded={isOpen}
                className="flex w-full items-start justify-between gap-3 px-3 py-2.5 text-left transition-colors hover:bg-zinc-800/30"
              >
                <div className="flex items-start gap-2">
                  {isOpen ? (
                    <ChevronDown className="mt-0.5 size-3.5 shrink-0 text-sky-400" />
                  ) : (
                    <ChevronRight className="mt-0.5 size-3.5 shrink-0 text-zinc-500" />
                  )}
                  <div>
                    <p className="text-xs font-medium text-zinc-100">{card.title}</p>
                    <p className="mt-0.5 text-[11px] leading-snug text-zinc-400">{card.subtitle}</p>
                  </div>
                </div>
                <span className="shrink-0 rounded border border-zinc-800 bg-zinc-950/60 px-1.5 py-0.5 text-[10px] text-zinc-400">
                  {card.category}
                </span>
              </button>
              {isOpen && (
                <div className="grid gap-2.5 border-t border-zinc-800 bg-zinc-950/40 p-3 text-xs md:grid-cols-3">
                  <div className="rounded-md border border-zinc-800/80 bg-zinc-900/40 p-2.5">
                    <p className="text-[11px] font-medium text-sky-300">Plain-English definition</p>
                    <p className="mt-1 leading-relaxed text-zinc-300">{card.definition}</p>
                  </div>
                  <div className="rounded-md border border-zinc-800/80 bg-zinc-900/40 p-2.5">
                    <p className="text-[11px] font-medium text-emerald-300">How it works (concrete example)</p>
                    <p className="mt-1 leading-relaxed text-zinc-300">{card.example}</p>
                  </div>
                  <div className="rounded-md border border-zinc-800/80 bg-zinc-900/40 p-2.5">
                    <p className="text-[11px] font-medium text-amber-300">The catch at scale</p>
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
        title="Isolation across engines"
        lede="Filter by provider or category, sort by ease of getting it right, expand rows for the quirks."
      >
        <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
          <p className="mb-1.5 flex items-center gap-1.5 font-medium text-zinc-100">
            <ShieldCheck className="size-3.5 text-emerald-400" /> Rule of thumb: pick the cheapest safe guard
          </p>
          <ul className="space-y-1.5 leading-relaxed text-zinc-300">
            <li>
              <strong className="text-zinc-100">Single-row lost updates:</strong> Use an atomic{' '}
              <code className="font-mono text-zinc-200">UPDATE … SET x = x - :d WHERE x &gt;= :d</code> or targeted{' '}
              <code className="font-mono text-zinc-200">SELECT … FOR UPDATE</code> — never rely on Read Committed or
              MySQL’s default <code className="font-mono text-zinc-200">REPEATABLE READ</code> for ORM read-modify-writes.
            </li>
            <li>
              <strong className="text-zinc-100">
                Multi-row invariants &amp;{' '}
                <HintTerm hint="Two transactions read the same overlapping rows, verify a multi-row rule, and update different rows so single-row conflict checks never fire.">
                  write skew
                </HintTerm>
                :
              </strong>{' '}
              Enable <code className="font-mono text-zinc-200">SERIALIZABLE</code> with a whole-transaction retry loop
              on <code className="font-mono text-zinc-200">40001</code>, or materialize the conflict onto a single parent
              row so{' '}
              <HintTerm hint="Under Snapshot Isolation, when two concurrent transactions modify the same row, the first committer wins and the second aborts with a serialization error.">
                first-updater-wins
              </HintTerm>{' '}
              or a row lock serializes callers.
            </li>
            <li>
              <strong className="text-zinc-100">Long reads &amp; external calls:</strong> Never hold a database
              transaction open across external HTTP/LLM calls or multi-hour exports — long snapshots pin MVCC cleanup,
              bloat hot rows, and drive Postgres toward{' '}
              <HintTerm hint="Postgres uses 32-bit transaction IDs (~2.14B usable). If a pinned snapshot stops VACUUM FREEZE from advancing the oldest XID, Postgres refuses all new writes to avoid wraparound corruption.">
                XID wraparound
              </HintTerm>
              . Route reports to a replica (<code className="font-mono text-zinc-200">hot_standby_feedback = off</code>)
              or CDC warehouse.
            </li>
          </ul>
        </div>
        <TradeoffMatrix criteria={criteria} options={options} footnote={matrixFootnote} />
      </Section>
      <Section title="AI-systems angle" lede="Where long transactions, hot counters and check-then-act reappear in AI infrastructure.">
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
      title="Review RFC-342"
      lede="A budgets and approvals design headed for approval. Find the four sentences a Staff reviewer would block it on."
    >
      <p className="text-[11px] leading-relaxed text-zinc-400">
        Key terms for this review:{' '}
        <HintTerm hint="Under Snapshot Isolation (Postgres REPEATABLE READ), if two concurrent transactions update the same row, the first committer wins and the second aborts with SQLSTATE 40001.">
          first-updater-wins
        </HintTerm>
        {' · '}
        <HintTerm hint="Two concurrent transactions read an overlapping set of rows, check a cross-row invariant, and each updates a different row — slipping past Snapshot Isolation.">
          write skew
        </HintTerm>
        {' · '}
        <HintTerm hint="When an old snapshot pins Postgres VACUUM FREEZE, 32-bit transaction ID age climbs toward ~2.14B until the database halts all writes to prevent wraparound data loss.">
          XID wraparound
        </HintTerm>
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
      <Section title="Back-of-the-envelope" lede="Answers validate as you type. Accepts 7.7, 2.66M, 25, 8.64M, 56.">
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
              <ExternalLink className="size-3.5 opacity-70" />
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
