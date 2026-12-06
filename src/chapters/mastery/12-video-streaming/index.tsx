import { useState } from 'react';
import { ArrowRight, ChevronDown, ExternalLink, Layers, ShieldCheck } from 'lucide-react';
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
  followSteps,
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

const CHAPTER_ID = 'mastery-12-video-streaming';

const MECHANIC_FILTERS: readonly ('All' | MechanicCategory)[] = ['All', 'Ingest', 'Transcoding', 'Delivery'];

export default function VideoStreamingChapter() {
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
  const [filter, setFilter] = useState<'All' | MechanicCategory>('All');
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({
    'resumable-upload': true,
    'gop-dag-spot': true,
  });

  const visibleMechanics = filter === 'All' ? mechanics : mechanics.filter((m) => m.category === filter);

  const toggleCard = (id: string) => {
    setOpenIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <>
      <Section title="Why this exists">
        <div className="grid gap-3 md:grid-cols-3">
          <div className="rounded-lg border border-rose-500/25 bg-zinc-900/40 p-3 text-xs">
            <p className="font-medium text-rose-300">The wall</p>
            <p className="mt-1 leading-relaxed text-zinc-300">
              Whole-file mobile uploads drop on cell handoffs and restart from byte 0. Whole-file transcoding jobs on spot VMs
              lose hours on every preemption, and encoding 7 renditions upfront for 0-view long-tail uploads burns storage and
              compute.
            </p>
          </div>
          <div className="rounded-lg border border-emerald-500/25 bg-zinc-900/40 p-3 text-xs">
            <p className="font-medium text-emerald-300">The fix</p>
            <p className="mt-1 leading-relaxed text-zinc-300">
              Upload in resumable multipart chunks, split video into GOP-aligned parallel DAG tasks with atomic manifest swaps,
              pick playback quality from the client’s buffer (ABR), and encode expensive 4K rungs lazily only after views cross
              a threshold.
            </p>
          </div>
          <div className="rounded-lg border border-amber-500/25 bg-zinc-900/40 p-3 text-xs">
            <p className="font-medium text-amber-300">When not to use it</p>
            <p className="mt-1 leading-relaxed text-zinc-300">
              Low-volume or small-team video apps (below ~150M–250M minutes/month) where Mux or Cloudflare Stream at ~$1 per
              1,000 minutes beats owning transcoding fleets, DRM, players, and committed CDN egress.
            </p>
          </div>
        </div>
      </Section>

      <Section
        title="Follow one video"
        lede="Trace a 2-hour, 10.8 GB mobile upload (vid_704) from the first chunk to smooth edge playback."
      >
        <div className="grid gap-2 md:grid-cols-4">
          {followSteps.map((step, i) => (
            <div key={step.step} className="relative rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] font-medium tabular-nums text-sky-300">
                  {step.step} · {step.stage}
                </span>
                {i < followSteps.length - 1 && (
                  <ArrowRight className="hidden size-3.5 text-zinc-600 opacity-70 md:block" aria-hidden="true" />
                )}
              </div>
              <p className="mt-1 font-medium text-zinc-100">{step.title}</p>
              <p className="mt-1 leading-relaxed text-zinc-400">{step.detail}</p>
              <p className="mt-2 font-mono text-[10px] tabular-nums text-zinc-500">{step.metric}</p>
            </div>
          ))}
        </div>
      </Section>

      <Section title="The mental model">
        <Prose>
          <p>
            Accept uploads from millions of creators over flaky mobile links, turn each into a ladder of renditions players can
            switch between, make the video playable quickly, and deliver billions of minutes a day at a cost per minute the
            business can afford. Three systems, one product.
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
        <div className="grid gap-2 md:grid-cols-3">
          {lenses.map((l) => (
            <div key={l.lens} className="rounded-md border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-xs">
              <p className="font-medium text-zinc-100">{l.lens}</p>
              <p className="mt-0.5 leading-relaxed text-zinc-400">{l.text}</p>
            </div>
          ))}
        </div>
        <p className="text-[11px] text-zinc-500">
          Scope: tiered CDN hit ratio (Che/H), purge, routing and durability are owned by M11 (reused here, not re-derived);
          queue lag semantics are M05; lease/fencing of duplicate task executions is M15/M16; exactly-once stream processing is
          M19; real-time connections are M08; live streaming is mentioned only.
        </p>
      </Section>

      <Section
        title="How the mechanics work"
        lede="Filter by pipeline stage and expand any card for the plain-English mechanism, concrete numbers, and scale catch."
      >
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter mechanics by stage">
            {MECHANIC_FILTERS.map((cat) => (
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
          <div className="flex gap-2 text-[11px]">
            <button
              type="button"
              onClick={() => setOpenIds(Object.fromEntries(mechanics.map((m) => [m.id, true])))}
              className="text-zinc-400 hover:text-sky-300"
            >
              Expand all
            </button>
            <span className="text-zinc-700">·</span>
            <button type="button" onClick={() => setOpenIds({})} className="text-zinc-400 hover:text-sky-300">
              Collapse all
            </button>
          </div>
        </div>

        <div className="space-y-2">
          {visibleMechanics.map((m) => {
            const open = Boolean(openIds[m.id]);
            return (
              <div key={m.id} className="rounded-lg border border-zinc-800 bg-zinc-900/40">
                <button
                  type="button"
                  onClick={() => toggleCard(m.id)}
                  aria-expanded={open}
                  className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left hover:bg-zinc-900/70"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-950 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                        <Layers className="size-3.5 opacity-70" />
                        {m.category}
                      </span>
                      <span className="text-xs font-medium text-zinc-100">{m.title}</span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-zinc-400">{m.tagline}</p>
                  </div>
                  <ChevronDown
                    className={cn('size-3.5 shrink-0 text-zinc-400 transition-transform', open && 'rotate-180')}
                    aria-hidden="true"
                  />
                </button>
                {open && (
                  <div className="grid gap-3 border-t border-zinc-800 px-3.5 py-3 text-xs md:grid-cols-3">
                    <div>
                      <p className="font-medium text-sky-300">Plain-English definition</p>
                      <p className="mt-1 leading-relaxed text-zinc-300">{m.definition}</p>
                    </div>
                    <div>
                      <p className="font-medium text-emerald-300">How it works (concrete example)</p>
                      <p className="mt-1 leading-relaxed text-zinc-300">{m.walkthrough}</p>
                    </div>
                    <div>
                      <p className="font-medium text-amber-300">The catch at scale</p>
                      <p className="mt-1 leading-relaxed text-zinc-300">{m.catch}</p>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </Section>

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
        <ul className="space-y-1.5 rounded-md border border-zinc-800 bg-zinc-900/40 px-3 py-2.5 text-xs leading-relaxed text-zinc-400">
          {alsoInBrief.map((a) => (
            <li key={a.term}>
              <span className="font-medium text-zinc-200">{a.term}: </span>
              {a.text}
            </li>
          ))}
        </ul>
      </Section>

      <Section
        title="Break it: Upload-to-Play Lab"
        lede="Pick a preset, then change one control: task granularity, spot reclaim rate, upload mode or the ABR policy; switch views for delivery."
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
        title="Video pipeline building blocks"
        lede="Filter by provider or category (Encoding service, Full video platform, Self-hosted), expand rows for the quirks."
      >
        <div className="mb-3 rounded-lg border border-emerald-500/25 bg-emerald-500/5 px-3.5 py-2.5 text-xs">
          <p className="mb-1.5 flex items-center gap-1.5 font-medium text-emerald-300">
            <ShieldCheck className="size-3.5 opacity-70" /> Rule of thumb
          </p>
          <ul className="space-y-1 leading-relaxed text-zinc-300">
            <li>
              <span className="font-medium text-zinc-100">Buy until volume pays for a team:</span> Use Mux or Cloudflare Stream
              (<span className="font-mono tabular-nums">~$1 / 1,000 min</span>) until monthly spend (roughly{' '}
              <span className="font-mono tabular-nums">$150k–$250k/month</span>) justifies dedicated media-infra engineers,
              committed CDN egress, and DRM ownership.
            </li>
            <li>
              <span className="font-medium text-zinc-100">Chunk for spot + publish atomically:</span> When self-hosting, split
              transcoding into{' '}
              <HintTerm hint="Group of Pictures: a self-contained sequence of video frames starting with an I-frame (keyframe), letting spot workers encode chunks independently in parallel.">
                GOP chunks
              </HintTerm>{' '}
              that finish inside the 2-minute reclaim notice, write to unique attempt keys, and swap an{' '}
              <HintTerm hint="Writing a new versioned HLS/DASH manifest after validating every segment, then flipping a pointer in one atomic step so players never see half-written or mixed-attempt encodes.">
                atomic manifest
              </HintTerm>
              .
            </li>
            <li>
              <span className="font-medium text-zinc-100">Encode top rungs lazily:</span> Pre-encode fast-start (
              <span className="font-mono tabular-nums">360p</span>) and mid rungs (
              <span className="font-mono tabular-nums">≤720p</span>) at upload; trigger{' '}
              <span className="font-mono tabular-nums">1080p</span>/<span className="font-mono tabular-nums">4K</span> and
              HEVC/AV1 only when views cross a threshold so zero-view long-tail uploads don’t blow up compute and storage.
            </li>
          </ul>
        </div>
        <TradeoffMatrix criteria={criteria} options={options} footnote={matrixFootnote} />
      </Section>
      <Section title="AI-systems angle" lede="Where chunked DAGs, preemption and ladders reappear in AI infrastructure.">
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
      title="Review RFC-1207"
      lede="A creator video pipeline headed for approval. Find the four sentences a Staff reviewer would block it on."
    >
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-lg border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-xs text-zinc-400">
        <span className="text-[11px] font-medium text-zinc-500">Key terms in this RFC:</span>
        <HintTerm hint="Group of Pictures: an independent slice of video frames beginning with a full keyframe (I-frame) so workers can encode chunks in parallel and stitch them cleanly.">
          GOP chunk
        </HintTerm>
        <HintTerm hint="Publishing a finished HLS/DASH playlist under a new version and flipping a pointer atomically so retried tasks can never mix segments from two different encodes.">
          atomic manifest
        </HintTerm>
        <HintTerm hint="Adaptive Bitrate logic that chooses the next segment quality from how many seconds of video remain in the player buffer rather than noisy throughput estimates.">
          buffer-based ABR
        </HintTerm>
        <HintTerm hint="The original high-bitrate master video file uploaded by the creator; kept in cheap archival storage so new rungs or codecs can be re-derived later.">
          mezzanine
        </HintTerm>
      </div>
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
      <Section title="Back-of-the-envelope" lede="Answers validate as you type. Accepts 10.7k, 112, 5, 1,620, 8.1M, 0.094.">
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
