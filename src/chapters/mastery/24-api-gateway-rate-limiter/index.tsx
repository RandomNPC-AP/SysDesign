import { useState } from 'react';
import { ArrowRight, ChevronDown, ChevronRight, Compass, ExternalLink } from 'lucide-react';
import { DesignDocCritique, ExerciseCard, TradeoffMatrix } from '@/components/lab';
import { Prose, Section } from '@/components/ui/Section';
import { Tabs } from '@/components/ui/Tabs';
import { cn } from '@/lib/cn';
import { HintTerm, Simulator } from './Simulator';
import {
  MECHANIC_CATEGORIES,
  READING_VERIFIED_ON,
  aiRows,
  coreClose,
  coreProblem,
  criteria,
  doc,
  drills,
  estimate,
  flaws,
  lenses,
  matrixFootnote,
  mcq,
  mechanics,
  naive,
  needTable,
  notCited,
  options,
  quantities,
  readings,
  requestTrace,
  supplementaryReadings,
  tradeoffs,
  vendorDocs,
  whyThisExists,
  type MechanicCategory,
  type Reading,
} from './data';

const CHAPTER_ID = 'mastery-24-api-gateway-rate-limiter';

export default function GatewayRateLimiterChapter() {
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
      <Section title="Why this exists" lede="The three-sentence brief before diving into algorithms and multi-region placement.">
        <div className="grid gap-2.5 md:grid-cols-3">
          {whyThisExists.map((card) => (
            <div key={card.label} className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
              <p
                className={cn(
                  'font-medium',
                  card.tone === 'bad' && 'text-rose-300',
                  card.tone === 'ok' && 'text-emerald-300',
                  card.tone === 'neutral' && 'text-zinc-200',
                )}
              >
                {card.label}
              </p>
              <p className="mt-1 leading-relaxed text-zinc-300">{card.text}</p>
            </div>
          ))}
        </div>
      </Section>

      <Section
        title="Follow one request"
        lede="Trace POST /v1/chat from tenant_42 through an edge gateway using local enforcement and async quota sync."
      >
        <ol className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {requestTrace.map((step, i) => (
            <li key={step.step} className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] tabular-nums text-sky-400">{step.step}</span>
                <span className="font-mono text-[10px] tabular-nums text-zinc-500">{step.latency}</span>
              </div>
              <p className="mt-1 flex items-center gap-1 font-medium text-zinc-100">
                {step.title}
                {i < requestTrace.length - 1 && <ArrowRight className="size-3.5 shrink-0 text-zinc-600 opacity-70" />}
              </p>
              <p className="mt-1 leading-relaxed text-zinc-400">{step.detail}</p>
            </li>
          ))}
        </ol>
      </Section>

      <Section title="The mental model">
        <Prose>
          {coreProblem.map((t) => (
            <p key={t}>{t}</p>
          ))}
          <ol className="list-decimal space-y-1 pl-5">
            {quantities.map((q) => (
              <li key={q.name}>
                <span className="font-medium text-zinc-100">{q.name}: </span>
                {q.text}
              </li>
            ))}
          </ol>
          <p>{coreClose}</p>
        </Prose>
        <div className="overflow-x-auto rounded-lg border border-zinc-800">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-800 text-zinc-500">
              <tr>
                <th className="px-3 py-2 font-medium">Need</th>
                <th className="px-3 py-2 font-medium">Naive</th>
                <th className="px-3 py-2 font-medium">Where it breaks</th>
                <th className="px-3 py-2 font-medium">What works</th>
              </tr>
            </thead>
            <tbody>
              {needTable.map((n) => (
                <tr key={n.need} className="border-b border-zinc-800/60 align-top last:border-0">
                  <td className="px-3 py-2 font-medium text-zinc-100">{n.need}</td>
                  <td className="px-3 py-2 text-zinc-400">{n.naive}</td>
                  <td className="px-3 py-2 text-rose-300/90">{n.breaks}</td>
                  <td className="px-3 py-2 text-emerald-300/90">{n.works}</td>
                </tr>
              ))}
            </tbody>
          </table>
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
          Scope: load shedding, circuit breakers, adaptive concurrency and burn-rate alerts belong to M23 (treated as given here: the
          backend simply has a capacity ceiling); regional overshoot and escrow were introduced in ddia-06 (referenced only); hot-key
          salting is M01; waiting rooms are M10; cold-cache stampedes are M03.
        </p>
      </Section>

      <Section
        title="How the mechanics work"
        lede="Filter by topic and expand any card for a plain-English definition, a concrete numerical walkthrough, and the catch at scale."
      >
        <MechanicsExplorer />
      </Section>

      <Section title="Why naive solutions fail at scale">
        <details className="group rounded-lg border border-zinc-800 bg-zinc-900/40">
          <summary className="cursor-pointer px-3 py-2 text-xs text-zinc-300 select-none hover:text-zinc-100">
            Six naive beliefs and why each fails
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
        title="Break it: Global Limiter Lab"
        lede="Pick a preset, then change one control: placement, algorithm, failure mode or a config push, and read overshoot against false rejections."
      >
        <Simulator />
      </Section>
    </>
  );
}

function MechanicsExplorer() {
  const [filter, setFilter] = useState<'all' | MechanicCategory>('all');
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({ 'fixed-window': true });

  const visible = filter === 'all' ? mechanics : mechanics.filter((m) => m.category === filter);
  const allOpen = visible.length > 0 && visible.every((m) => openIds[m.id]);

  const toggle = (id: string) => setOpenIds((prev) => ({ ...prev, [id]: !prev[id] }));
  const toggleAll = () => {
    const next = !allOpen;
    setOpenIds((prev) => {
      const copy = { ...prev };
      for (const m of visible) copy[m.id] = next;
      return copy;
    });
  };

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {MECHANIC_CATEGORIES.map((cat) => {
            const count = cat.id === 'all' ? mechanics.length : mechanics.filter((m) => m.category === cat.id).length;
            const active = filter === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => setFilter(cat.id)}
                className={cn(
                  'rounded-md border px-2.5 py-1 text-xs transition-colors',
                  active
                    ? 'border-sky-500/60 bg-sky-500/10 text-sky-300'
                    : 'border-zinc-800 bg-zinc-900/40 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200',
                )}
              >
                {cat.label} <span className="ml-1 font-mono text-[10px] tabular-nums opacity-70">{count}</span>
              </button>
            );
          })}
        </div>
        <button
          type="button"
          onClick={toggleAll}
          className="text-xs text-zinc-400 hover:text-zinc-200"
        >
          {allOpen ? 'Collapse visible' : 'Expand visible'}
        </button>
      </div>

      <div className="space-y-2">
        {visible.map((m) => {
          const isOpen = Boolean(openIds[m.id]);
          return (
            <div key={m.id} className="rounded-lg border border-zinc-800 bg-zinc-900/40">
              <button
                type="button"
                onClick={() => toggle(m.id)}
                aria-expanded={isOpen}
                className="flex w-full items-start justify-between gap-3 px-3 py-2.5 text-left hover:bg-zinc-900/60"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-zinc-100">{m.title}</span>
                    <span className="rounded border border-zinc-800 bg-zinc-950/60 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-zinc-400">
                      {m.tag}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-zinc-400">{m.summary}</p>
                </div>
                {isOpen ? (
                  <ChevronDown className="mt-0.5 size-3.5 shrink-0 text-zinc-500" />
                ) : (
                  <ChevronRight className="mt-0.5 size-3.5 shrink-0 text-zinc-500" />
                )}
              </button>

              {isOpen && (
                <div className="grid gap-3 border-t border-zinc-800 bg-zinc-950/40 p-3 text-xs md:grid-cols-3">
                  <div>
                    <p className="font-medium text-zinc-200">Plain-English definition</p>
                    <p className="mt-1 leading-relaxed text-zinc-300">{m.definition}</p>
                  </div>
                  <div>
                    <p className="font-medium text-sky-300">How it works (concrete example)</p>
                    <p className="mt-1 leading-relaxed text-zinc-300">{m.walkthrough}</p>
                  </div>
                  <div>
                    <p className="font-medium text-amber-300">The catch at scale</p>
                    <p className="mt-1 leading-relaxed text-zinc-300">{m.catchAtScale}</p>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function CloudTab() {
  return (
    <>
      <Section
        title="Rate-limit and quota building blocks"
        lede="Filter by provider or category, then expand rows for the operational quirks."
      >
        <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
          <p className="mb-1.5 flex items-center gap-1.5 font-medium text-zinc-100">
            <Compass className="size-3.5 text-sky-400" /> Rule of thumb
          </p>
          <ul className="space-y-1.5 leading-relaxed text-zinc-300">
            <li>
              <span className="font-medium text-zinc-100">Algorithm: </span>
              Default to a token bucket /{' '}
              <HintTerm hint="Generic Cell Rate Algorithm: a leaky/token-bucket equivalent that stores only one timestamp (Theoretical Arrival Time) per key in O(1) memory.">
                GCRA
              </HintTerm>{' '}
              or a sliding-window counter—never wall-clock-aligned fixed windows, which allow 2× boundary bursts and fleet-wide :00
              retry waves.
            </li>
            <li>
              <span className="font-medium text-zinc-100">Placement: </span>
              Use one regional Redis Lua limiter for single-region SaaS; for global multi-region APIs, enforce locally at edge gateways
              with async quota sync (or rebalanced regional shares) and state{' '}
              <HintTerm hint="The delay (typically 1–3 s) between a sudden traffic spike starting and gateways receiving the updated global drop ratio from the aggregator.">
                enforcement lag
              </HintTerm>{' '}
              overshoot as an explicit SLO instead of paying cross-region RTT.
            </li>
            <li>
              <span className="font-medium text-zinc-100">Failure &amp; billing: </span>
              Fail open with a local per-gateway backstop on protective limits (fail closed only on abuse/spend limits), preserve
              last-known-good limits for{' '}
              <HintTerm hint="Data-plane gateways continue enforcing their last valid cached config if the control plane goes down, so a control-plane outage never breaks live traffic.">
                static stability
              </HintTerm>
              , and always bill from durable gateway access logs—never from expiring Redis counters.
            </li>
          </ul>
        </div>
        <TradeoffMatrix criteria={criteria} options={options} footnote={matrixFootnote} />
      </Section>
      <Section title="AI-systems angle" lede="Where token cost, regional quotas and metering reappear in LLM gateways.">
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
      title="Review RFC-812"
      lede={
        <>
          A plan-based rate-limiting design headed for approval. Find the four sentences a Staff reviewer would block it on—watch for
          window alignment, cross-region latency vs.{' '}
          <HintTerm hint="The delay between a traffic spike starting and edge gateways receiving an updated global drop ratio or share from an async aggregator.">
            enforcement lag
          </HintTerm>
          , regional scope, and billing truth (notice this RFC already gets{' '}
          <HintTerm hint="Keeping the last known good config on gateways so a control-plane outage does not interrupt the data plane.">
            static stability
          </HintTerm>{' '}
          right).
        </>
      }
    >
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
      <Section title="Back-of-the-envelope" lede="Answers validate as you type. Accepts 4M, 80, 320k, 6k, 18k.">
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
      <Section title="Verified reading room" lede={`URLs were fetched in ${READING_VERIFIED_ON}; caveats are noted per link.`}>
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
        <div className="text-[11px] leading-relaxed text-zinc-500">
          <p className="mb-1">Vendor docs read for the matrix:</p>
          <ul className="space-y-0.5">
            {vendorDocs.map((v) => (
              <li key={v.url}>
                <a href={v.url} target="_blank" rel="noreferrer" className="text-sky-300 hover:text-sky-200">
                  {v.label}
                </a>
                <span className="ml-2 font-mono text-[10px] break-all text-zinc-600">{v.url}</span>
              </li>
            ))}
          </ul>
        </div>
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
