import { useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  ChevronDown,
  ExternalLink,
  Layers,
  ShieldCheck,
} from 'lucide-react';
import { DesignDocCritique, ExerciseCard, TradeoffMatrix } from '@/components/lab';
import { Prose, Section } from '@/components/ui/Section';
import { Tabs } from '@/components/ui/Tabs';
import { cn } from '@/lib/cn';
import { HintTerm, Simulator } from './Simulator';
import {
  MECHANIC_CATEGORIES,
  READING_VERIFIED_ON,
  aiRows,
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
  readings,
  requestWalkthrough,
  supplementaryReadings,
  tradeoffs,
  whyThisExists,
  type MechanicCategory,
  type Reading,
} from './data';

const CHAPTER_ID = 'mastery-23-overload-control';

export default function OverloadControlChapter() {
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

const WHY_TONE = {
  wall: { border: 'border-rose-500/30', label: 'text-rose-300' },
  fix: { border: 'border-emerald-500/30', label: 'text-emerald-300' },
  avoid: { border: 'border-amber-500/30', label: 'text-amber-300' },
} as const;

function CoreTab() {
  const [mechFilter, setMechFilter] = useState<'all' | MechanicCategory>('all');
  const visibleMechanics =
    mechFilter === 'all' ? mechanics : mechanics.filter((m) => m.category === mechFilter);

  return (
    <>
      <Section title="Why this exists">
        <div className="grid gap-2.5 md:grid-cols-3">
          {whyThisExists.map((card) => {
            const tone = WHY_TONE[card.tone];
            return (
              <div
                key={card.label}
                className={cn('rounded-lg border bg-zinc-900/40 p-3 text-xs', tone.border)}
              >
                <p className={cn('font-medium', tone.label)}>{card.label}</p>
                <p className="mt-1 leading-relaxed text-zinc-300">{card.text}</p>
              </div>
            );
          })}
        </div>
      </Section>

      <Section
        title="Follow one overloaded request"
        lede="Trace a critical POST /checkout call through admission, shedding, deadline propagation, and tail-sampled tracing during a slow dependency."
      >
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {requestWalkthrough.map((item, idx) => (
            <div
              key={item.step}
              className="relative rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] tabular-nums text-sky-300">
                  Step {item.step} · {item.time}
                </span>
                {idx < requestWalkthrough.length - 1 && (
                  <ArrowRight className="hidden size-3.5 text-zinc-600 opacity-70 lg:block" />
                )}
              </div>
              <p className="mt-1 text-[11px] text-zinc-500">{item.stage}</p>
              <p className="mt-0.5 font-medium text-zinc-100">{item.headline}</p>
              <p className="mt-1 leading-relaxed text-zinc-400">{item.detail}</p>
            </div>
          ))}
        </div>
      </Section>

      <Section title="The mental model">
        <Prose>
          {coreProblem.map((t) => (
            <p key={t}>{t}</p>
          ))}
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
          Scope: retry tuning and backoff are B2; per-key rate limiting and gateway placement are M24; stampede control on a cold
          cache is M03; queue backpressure in pipelines is M05.
        </p>
      </Section>

      <Section
        title="How the mechanics work"
        lede="Filter by topic and expand any card for a plain-English definition, concrete walkthrough with numbers, and what goes wrong at scale."
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 inline-flex items-center gap-1 text-[11px] text-zinc-500">
            <Layers className="size-3.5 opacity-70" /> Filter:
          </span>
          {(['all', ...MECHANIC_CATEGORIES] as const).map((cat) => {
            const active = mechFilter === cat;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => setMechFilter(cat)}
                aria-pressed={active}
                className={cn(
                  'rounded-md border px-2.5 py-1 text-xs transition-colors',
                  active
                    ? 'border-sky-500/60 bg-sky-500/10 text-sky-300'
                    : 'border-zinc-800 bg-zinc-900/40 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200',
                )}
              >
                {cat === 'all' ? `All (${mechanics.length})` : cat}
              </button>
            );
          })}
        </div>

        <div className="space-y-2">
          {visibleMechanics.map((m) => (
            <details
              key={m.id}
              className="group rounded-lg border border-zinc-800 bg-zinc-900/40"
            >
              <summary className="flex cursor-pointer list-none items-start justify-between gap-3 px-3 py-2.5 select-none hover:bg-zinc-900/70">
                <div className="min-w-0">
                  <span className="font-mono text-[10px] tracking-wide text-zinc-500 uppercase">
                    {m.category}
                  </span>
                  <p className="text-sm font-medium text-zinc-100">{m.title}</p>
                  <p className="mt-0.5 text-xs text-zinc-400">{m.summary}</p>
                </div>
                <ChevronDown className="mt-1 size-3.5 shrink-0 text-zinc-500 opacity-70 transition-transform group-open:rotate-180" />
              </summary>
              <div className="grid gap-2.5 border-t border-zinc-800 bg-zinc-950/50 p-3 text-xs md:grid-cols-3">
                <div className="rounded-md border border-zinc-800/80 bg-zinc-900/40 p-2.5">
                  <p className="font-medium text-sky-300">Plain-English definition</p>
                  <p className="mt-1 leading-relaxed text-zinc-300">{m.definition}</p>
                </div>
                <div className="rounded-md border border-zinc-800/80 bg-zinc-900/40 p-2.5">
                  <p className="font-medium text-emerald-300">How it works (concrete example)</p>
                  <p className="mt-1 leading-relaxed whitespace-pre-line text-zinc-300">{m.howItWorks}</p>
                </div>
                <div className="rounded-md border border-zinc-800/80 bg-zinc-900/40 p-2.5">
                  <p className="flex items-center gap-1 font-medium text-amber-300">
                    <AlertTriangle className="size-3.5 opacity-70" /> The catch at scale
                  </p>
                  <p className="mt-1 leading-relaxed text-zinc-300">{m.catchAtScale}</p>
                </div>
              </div>
            </details>
          ))}
        </div>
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
        title="Break it: Overload Lab"
        lede="Pick a preset, then change one control: admission mode, retries, or the dependency timeout, and watch goodput against offered load."
      >
        <Simulator />
      </Section>
    </>
  );
}

function CloudTab() {
  return (
    <>
      <Section
        title="Overload, breaker, SLO and tracing building blocks"
        lede="Filter by provider or category, expand rows for the quirks."
      >
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/15 px-3.5 py-2.5 text-xs">
          <p className="flex items-center gap-1.5 font-medium text-emerald-300">
            <ShieldCheck className="size-3.5 opacity-80" /> Rule of thumb
          </p>
          <ul className="mt-1.5 list-disc space-y-1 pl-4 leading-relaxed text-zinc-300">
            <li>
              <strong className="text-zinc-100">Propagate edge deadlines</strong> so every dependency timeout is strictly smaller than
              the caller’s remaining budget—never let a 30 s HTTP default trigger{' '}
              <HintTerm hint="When a downstream call waits longer than the upstream caller's deadline, burning worker threads on a response nobody will read.">
                timeout inversion
              </HintTerm>
              .
            </li>
            <li>
              <strong className="text-zinc-100">Shed low-criticality load fast</strong> (<span className="font-mono tabular-nums">503</span> +{' '}
              <span className="font-mono">Retry-After</span>) instead of queueing past client timeouts so P0{' '}
              <HintTerm hint="Error-free responses completed within the client's timeout T_c—unlike raw throughput, which counts wasted completions too.">
                goodput
              </HintTerm>{' '}
              stays flat and avoids{' '}
              <HintTerm hint="A self-sustaining outage where retries, stale queues, or unrefilled caches keep the system collapsed after the original trigger ends.">
                metastable failure
              </HintTerm>
              .
            </li>
            <li>
              <strong className="text-zinc-100">Page on multi-window LB-level SLO{' '}
              <HintTerm hint="Rate at which errors consume the monthly error budget: burn = error rate ÷ (1 − SLO). 14.4× over 1 h & 5 m burns 2% of the month in an hour.">
                burn rates
              </HintTerm></strong>—never raw CPU, which drops toward idle when threads block on slow I/O.
            </li>
          </ul>
        </div>
        <TradeoffMatrix criteria={criteria} options={options} footnote={matrixFootnote} />
      </Section>
      <Section
        title="AI-systems angle"
        lede={
          <>
            Where{' '}
            <HintTerm hint="In LLM serving, the fraction of requests meeting both TTFT (time to first token) and TPOT (time per output token) SLOs.">
              goodput
            </HintTerm>
            , retries and criticality reappear in LLM serving.
          </>
        }
      >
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
      title="Review RFC-731"
      lede={
        <>
          A checkout resilience design headed for approval. Find the four sentences a Staff reviewer would block it on before
          peak traffic exposes{' '}
          <HintTerm hint="Error-free responses completed within the client's deadline—the metric that actually reflects user survival under overload.">
            goodput
          </HintTerm>{' '}
          collapse or silent{' '}
          <HintTerm hint="Service Level Indicator: good requests ÷ valid requests measured at the edge load balancer (including timeouts and 503 rejects as bad).">
            SLI
          </HintTerm>{' '}
          degradation.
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
      <Section title="Back-of-the-envelope" lede="Answers validate as you type. Accepts 75, 196, 168k, 2.59M, 16.7.">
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
