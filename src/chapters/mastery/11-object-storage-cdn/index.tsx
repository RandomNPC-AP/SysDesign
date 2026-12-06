import { useState } from 'react';
import { ChevronDown, ExternalLink, Globe, HardDrive, Layers, Server, ShieldCheck } from 'lucide-react';
import { DesignDocCritique, ExerciseCard, TradeoffMatrix } from '@/components/lab';
import { Prose, Section } from '@/components/ui/Section';
import { Tabs } from '@/components/ui/Tabs';
import { cn } from '@/lib/cn';
import { HintTerm, Simulator } from './Simulator';
import {
  READING_VERIFIED_ON,
  aiRows,
  alsoInBrief,
  criteria,
  doc,
  drills,
  estimate,
  flaws,
  hitRatioMath,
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
  type MechanicCategory,
  type Reading,
} from './data';

const CHAPTER_ID = 'mastery-11-object-storage-cdn';

const MECHANIC_CATEGORIES: readonly ('All' | MechanicCategory)[] = [
  'All',
  'Object Store',
  'CDN Tiering & Purges',
  'Edge Routing',
];

const REQUEST_STEPS = [
  {
    step: '01',
    icon: Globe,
    title: 'GET /assets/app.a9f3.js',
    detail: 'Anycast BGP steers a Tokyo browser to the nearest Edge PoP (~15 ms RTT). The content hash (a9f3) and normalized key contain no user params.',
  },
  {
    step: '02',
    icon: Server,
    title: 'Edge Miss → Origin Shield',
    detail: 'Tokyo PoP misses locally. Instead of hitting origin directly, it forwards one collapsed miss to the Regional Origin Shield near us-east.',
  },
  {
    step: '03',
    icon: Layers,
    title: 'Shield Merges Global Misses',
    detail: 'If Paris or London just fetched app.a9f3.js, the Shield answers immediately (0 origin calls). Otherwise, one single fetch goes upstream.',
  },
  {
    step: '04',
    icon: HardDrive,
    title: 'Object Store Read & Fill',
    detail: 'Metadata maps the key to k erasure-coded data chunks across AZs, streams the blob once, and Shield + Edge cache it immutably for 1 year.',
  },
] as const;

export default function ObjectStorageCdnChapter() {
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
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
            <p className="font-medium text-rose-300">The wall</p>
            <p className="mt-1 leading-relaxed text-zinc-300">
              Storing petabytes with 3× replication wastes two-thirds of your raw disk budget. Meanwhile, serving global
              assets from one origin adds 150 ms+ latency, heavy egress bills, and deploy-time purge storms that can melt
              origin.
            </p>
          </div>
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
            <p className="font-medium text-emerald-300">The fix</p>
            <p className="mt-1 leading-relaxed text-zinc-300">
              Pair an erasure-coded object store (low-overhead durability across AZs) with a tiered Edge + Origin Shield CDN
              that collapses global misses, fronted by Anycast or low-TTL GeoDNS for fast edge failover.
            </p>
          </div>
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
            <p className="font-medium text-amber-300">When not to use it</p>
            <p className="mt-1 leading-relaxed text-zinc-300">
              Tiny mutable records (use a database or app cache from M03) or private, uncacheable per-user API payloads where
              edge caching yields zero offload and only adds an extra network hop.
            </p>
          </div>
        </div>
      </Section>

      <Section
        title="Follow one request"
        lede="Trace a single cache miss for GET /assets/app.a9f3.js from a browser in Tokyo to an erasure-coded object store in us-east."
      >
        <ol className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {REQUEST_STEPS.map((s) => {
            const Icon = s.icon;
            return (
              <li key={s.step} className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[11px] tabular-nums text-sky-400">STEP {s.step}</span>
                  <Icon className="size-3.5 text-zinc-400 opacity-70" />
                </div>
                <p className="mt-1.5 font-medium text-zinc-100">{s.title}</p>
                <p className="mt-1 leading-relaxed text-zinc-400">{s.detail}</p>
              </li>
            );
          })}
        </ol>
      </Section>

      <Section title="The mental model">
        <Prose>
          <p>
            Serve a large, skewed catalog of immutable-ish blobs to users on three continents with low TTFB, without the origin
            seeing more than a small fraction of requests, and store those blobs so that losing a disk or a whole AZ neither
            loses data nor makes it unreadable. Two systems, one request path.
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
        <div className="rounded-md border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-xs leading-relaxed text-zinc-400">
          <p className="mb-1 font-medium text-zinc-300">Tiered hit-ratio math (reused by M12)</p>
          <ul className="list-disc space-y-1 pl-4">
            {hitRatioMath.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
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
          Scope: in-app stampedes and DB invalidation races belong to M03 (only the herd factor 1 + λ·L is reused here for CDN
          request collapsing); hot-partition math is M01; replication lag and quorums are B1/B2; video transcoding, ABR, and
          ISP-embedded appliances belong to M12; load shedding is M23; rate-limit products are M24.
        </p>
      </Section>

      <MechanicsSection />

      <Section title="Why naive solutions fail at scale">
        <details className="group rounded-lg border border-zinc-800 bg-zinc-900/40">
          <summary className="cursor-pointer px-3 py-2 text-xs text-zinc-300 select-none hover:text-zinc-100">
            Eight naive designs and why each fails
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
        <ul className="space-y-1.5 rounded-md border border-zinc-800 bg-zinc-900/40 px-3 py-2.5 text-xs leading-relaxed text-zinc-400">
          {alsoInBrief.map((a) => (
            <li key={a.term}>
              <span className="font-medium text-zinc-300">{a.term}: </span>
              {a.text}
            </li>
          ))}
        </ul>
      </Section>

      <Section
        title="Break it: Edge & Origin Lab"
        lede="Pick a preset, then change one control: edge cache size, the shield, routing, or the purge event; switch to Durability for erasure-coding placement."
      >
        <Simulator />
      </Section>
    </>
  );
}

function MechanicsSection() {
  const [filter, setFilter] = useState<'All' | MechanicCategory>('All');
  const [openIds, setOpenIds] = useState<string[]>([mechanics[0].id]);

  const visible = filter === 'All' ? mechanics : mechanics.filter((m) => m.category === filter);
  const allOpen = visible.length > 0 && visible.every((m) => openIds.includes(m.id));

  const toggle = (id: string) => {
    setOpenIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleAll = () => {
    if (allOpen) {
      setOpenIds((prev) => prev.filter((id) => !visible.some((v) => v.id === id)));
    } else {
      setOpenIds((prev) => Array.from(new Set([...prev, ...visible.map((v) => v.id)])));
    }
  };

  return (
    <Section
      title="How the mechanics work"
      lede="Filter by subsystem and expand any card for a plain-English definition, concrete numbers, and the failure mode at scale."
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          {MECHANIC_CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setFilter(cat)}
              aria-pressed={filter === cat}
              className={cn(
                'rounded-md border px-2.5 py-1 text-xs transition-colors',
                filter === cat
                  ? 'border-sky-500/60 bg-sky-500/15 text-sky-300'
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
          className="text-xs text-zinc-400 hover:text-zinc-200"
        >
          {allOpen ? 'Collapse visible' : 'Expand all'}
        </button>
      </div>

      <div className="space-y-2">
        {visible.map((item) => {
          const isOpen = openIds.includes(item.id);
          return (
            <div key={item.id} className="rounded-lg border border-zinc-800 bg-zinc-900/40">
              <button
                type="button"
                onClick={() => toggle(item.id)}
                aria-expanded={isOpen}
                className="flex w-full items-start justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-zinc-900/70"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded border border-zinc-700/80 bg-zinc-950/70 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                      {item.category}
                    </span>
                    <span className="text-sm font-medium text-zinc-100">{item.title}</span>
                  </div>
                  <p className="mt-1 text-xs text-zinc-400">{item.summary}</p>
                </div>
                <ChevronDown
                  className={cn(
                    'mt-1 size-3.5 shrink-0 text-zinc-400 transition-transform',
                    isOpen && 'rotate-180 text-sky-400',
                  )}
                />
              </button>
              {isOpen && (
                <div className="grid gap-2 border-t border-zinc-800 p-3 text-xs md:grid-cols-3">
                  <div className="rounded-md border border-zinc-800/80 bg-zinc-950/50 p-2.5">
                    <p className="font-medium text-sky-300">Plain-English definition</p>
                    <p className="mt-1 leading-relaxed text-zinc-300">{item.definition}</p>
                  </div>
                  <div className="rounded-md border border-zinc-800/80 bg-zinc-950/50 p-2.5">
                    <p className="font-medium text-emerald-300">How it works (concrete example)</p>
                    <p className="mt-1 leading-relaxed text-zinc-300">{item.howItWorks}</p>
                  </div>
                  <div className="rounded-md border border-zinc-800/80 bg-zinc-950/50 p-2.5">
                    <p className="font-medium text-amber-300">The catch at scale</p>
                    <p className="mt-1 leading-relaxed text-zinc-300">{item.catchAtScale}</p>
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
        title="CDN, edge and object-store building blocks"
        lede="Filter by provider or category (CDN / edge, Object store), expand rows for the quirks."
      >
        <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 px-3.5 py-2.5 text-xs">
          <p className="mb-1.5 flex items-center gap-1.5 font-medium text-zinc-200">
            <ShieldCheck className="size-3.5 text-emerald-400" /> Rule of thumb
          </p>
          <ul className="list-disc space-y-1 pl-4 leading-relaxed text-zinc-300">
            <li>
              <span className="font-medium text-zinc-100">Version assets instead of purging <code className="font-mono">/*</code>:</span>{' '}
              Ship content-hashed filenames with <code className="font-mono">max-age=31536000, immutable</code>; reserve
              tag-based soft purges for mutable HTML/API pages.
            </li>
            <li>
              <span className="font-medium text-zinc-100">
                Enable an{' '}
                <HintTerm hint="A central mid-tier CDN cache placed close to your origin that collapses duplicate misses from dozens of global Edge PoPs into a single origin fetch.">
                  origin shield
                </HintTerm>{' '}
                before scaling global PoPs:
              </span>{' '}
              More PoPs without a shield multiply long-tail origin fetches, tripping S3 prefix caps and inflating cross-cloud
              egress bills.
            </li>
            <li>
              <span className="font-medium text-zinc-100">
                Never put more than <code className="font-mono">m</code> fragments in one AZ:
              </span>{' '}
              With{' '}
              <HintTerm hint="Reed–Solomon RS(k,m) splits an object into k data chunks and m parity chunks so any k surviving fragments rebuild the file—cutting storage from 3× to (k+m)/k.">
                erasure coding
              </HintTerm>{' '}
              <code className="font-mono">RS(k,m)</code>, enforce <code className="font-mono">fragments/AZ ≤ m</code> (e.g.,{' '}
              <code className="font-mono">RS(6,3)</code> as <code className="font-mono">3/3/3</code> survives an AZ;{' '}
              <code className="font-mono">RS(10,4)</code> as <code className="font-mono">5/5/4</code> does not).
            </li>
          </ul>
        </div>
        <TradeoffMatrix criteria={criteria} options={options} footnote={matrixFootnote} />
      </Section>
      <Section title="AI-systems angle" lede="Where purge storms, small-file taxes and cache keys reappear in AI infrastructure.">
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
      title="Review RFC-611"
      lede={
        <>
          A media-delivery design headed for approval. Find the four sentences a Staff reviewer would block it on—watch for{' '}
          <HintTerm hint="Check fragments per failure domain ≤ m; spreading k+m chunks across 3 AZs does not survive an AZ outage if any AZ holds more than m chunks.">
            erasure coding
          </HintTerm>{' '}
          placement, cache keys, purge storms without an{' '}
          <HintTerm hint="A mid-tier cache near origin that collapses concurrent misses across all Edge PoPs so each object is fetched once instead of once per PoP.">
            origin shield
          </HintTerm>
          , and routing or{' '}
          <HintTerm hint="A PoP that stays reachable from users and announced in BGP/DNS, but cannot reach the shield or origin—so cache hits succeed while every miss returns 5xx.">
            gray failure
          </HintTerm>{' '}
          failover windows.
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
      <Section title="Back-of-the-envelope" lede="Answers validate as you type. Accepts 240, 12k, 3.6k, 31.1, 622k.">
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
