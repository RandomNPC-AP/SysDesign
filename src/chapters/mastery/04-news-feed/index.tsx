import { ExternalLink } from 'lucide-react';
import { DesignDocCritique, ExerciseCard, TradeoffMatrix } from '@/components/lab';
import { Prose, Section } from '@/components/ui/Section';
import { Tabs } from '@/components/ui/Tabs';
import { Simulator } from './Simulator';
import {
  READING_VERIFIED_ON,
  aiRows,
  criteria,
  doc,
  drills,
  estimate,
  flaws,
  matrixFootnote,
  options,
  readings,
  supplementaryReadings,
  type Reading,
} from './data';

const CHAPTER_ID = 'mastery-04-news-feed';

export default function NewsFeedChapter() {
  return (
    <Tabs
      storageKey={CHAPTER_ID}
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

// ---------------------------------------------------------------------------

const STRATEGIES = [
  {
    name: 'Fan-out on write (push)',
    when: 'At post time: write the post id into every follower’s timeline',
    scales: 'posts/s × followers per post',
    breaks: 'One account with 100M followers = 100M writes for one post; inactive users’ timelines cost RAM for nothing',
  },
  {
    name: 'Fan-out on read (pull)',
    when: 'At read time: fetch recent posts from every followee and merge',
    scales: 'reads/s × followees per reader',
    breaks: 'Read fan-in of hundreds of sources per request; p99 is the slowest of k calls; store load = reads × k',
  },
  {
    name: 'Hybrid',
    when: 'Push for normal accounts, pull for accounts above a follower threshold T, merge at read',
    scales: 'Both, weighted by T',
    breaks: 'A bad T: too low turns everyone into pull; too high leaves the mega-account’s burst on the write path',
  },
];

const NAIVE = [
  {
    claim: '“Precompute everyone’s timeline.”',
    why: 'Pure push turns one celebrity post into tens of millions of writes. At ~10k writes/s per worker, 40M active followers is ~70 s of the entire 64-worker fleet, and in a shared FIFO queue every other user’s post waits behind it. Twitter (2012) reported a 31M-follower account’s tweet taking up to 5 minutes to fan out.',
  },
  {
    claim: '“Just query at read time.”',
    why: 'Pull at 200k reads/s × 200 followees is 40M source reads/s, and each request’s latency is the max of 200 parallel calls: p99 ≈ μ·(ln k + 4.6). LinkedIn chose pull deliberately, but with a purpose-built partitioned timeline index, hedged requests and a 720-partition layout; a generic SQL store won’t survive it at consumer scale.',
  },
  {
    claim: '“Cache the whole post in the timeline.”',
    why: 'Hydrated entries are ~16× larger than id pairs. 200M timelines × 800 entries × 1 KB × 3 replicas is ~500 TB of RAM, and every edit or delete must be fanned out again, so a deleted post stays visible for as long as fan-out lag.',
  },
  {
    claim: '“Cache timelines for every registered user.”',
    why: 'Most registered users are inactive. Caching only users active in the last N days cuts RAM by the inactive fraction; the price is a rebuild (pull-merge) when an inactive user returns.',
  },
  {
    claim: '“The celebrity threshold is 1M followers.”',
    why: 'The right T depends on follower skew, read rate and merge capacity. Too low and readers merge dozens of pulled sources (read p99 and store load climb); too high and the largest accounts are pushed again. It’s a frontier, and it needs hysteresis so accounts don’t flip modes.',
  },
  {
    claim: '“Unfollow/block takes effect on new posts.”',
    why: 'Precomputed timelines contain the past. Without a read-time filter, a blocked user’s posts stay in your feed until they age out of the 800-entry window.',
  },
];

const TRADEOFFS = [
  {
    title: 'Write amplification vs read fan-in (where to put T)',
    mid: '“Push for normal users, pull for celebrities.”',
    signal:
      'Sizes both sides: fan-out writes/s = posts/s × mean followers × (1 − celebrity edge share) × active fraction; read fan-in = 1 + celebrity followees per reader. Picks T on the frontier with numbers, adds hysteresis, and notes the reverse case (a user who follows 100k accounts, Bluesky’s lossy timelines).',
  },
  {
    title: 'Freshness vs isolation in the fan-out pipeline',
    mid: '“Add more workers.”',
    signal:
      'Freshness is a consumer-lag SLO (Twitter targeted ≤ 5 s); a mega-post is a backlog spike of B writes that blocks a FIFO queue for B / capacity seconds; a separate lane or fair queue protects everyone else at the cost of a slower celebrity delivery; hybrid removes the spike altogether.',
  },
  {
    title: 'Memory vs read work in the timeline cache',
    mid: '“Store the feed in Redis.”',
    signal:
      'IDs only (≈ 64 B/entry incl. structure overhead) + hydration multiget vs hydrated entries; entries kept K (800 is Twitter’s number); active-only caching; cost per TB-month; and how deletes, edits and blocks are enforced at read time rather than by re-fan-out.',
  },
];

const LENSES = [
  {
    lens: 'FAANG',
    text: 'A 100M-follower account makes pure fan-out-on-write impossible; the hybrid with a celebrity threshold is the core design call, and the threshold is a tunable trade-off, not a constant.',
  },
  {
    lens: 'Data / Infra',
    text: 'The fan-out tier is a stream job; a celebrity post is a backlog spike, and feed freshness is a consumer-lag SLO with head-of-line blocking as the failure.',
  },
  {
    lens: 'SaaS',
    text: 'A B2B activity feed is fan-out-on-read in SQL (WHERE actor_id IN (…) ORDER BY created_at DESC LIMIT 20 on a covering index) until proven otherwise; don’t build Twitter.',
  },
];

function CoreTab() {
  return (
    <>
      <Section title="The mental model">
        <Prose>
          <p>
            A home timeline is a <strong>join between the follow graph and the post log</strong>, sorted by time or score,
            read far more often than it changes. Every design decides <strong>when</strong> that join runs. Everything else
            follows: timeline cache sizing, freshness (fan-out queue lag), read tail latency (fan-in, hydration, ranking),
            and how deletes, edits, unfollows and blocks reach millions of precomputed copies.
          </p>
        </Prose>
        <div className="overflow-x-auto rounded-lg border border-zinc-800">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-800 text-zinc-500">
              <tr>
                <th className="px-3 py-2 font-medium">Strategy</th>
                <th className="px-3 py-2 font-medium">When the join runs</th>
                <th className="px-3 py-2 font-medium">Cost scales with</th>
                <th className="px-3 py-2 font-medium">Breaks on</th>
              </tr>
            </thead>
            <tbody>
              {STRATEGIES.map((r) => (
                <tr key={r.name} className="border-b border-zinc-800/60 align-top last:border-0">
                  <td className="px-3 py-2 font-medium text-zinc-100">{r.name}</td>
                  <td className="px-3 py-2 text-zinc-300">{r.when}</td>
                  <td className="px-3 py-2 font-mono text-zinc-300">{r.scales}</td>
                  <td className="px-3 py-2 text-zinc-300">{r.breaks}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="grid gap-2 md:grid-cols-3">
          {LENSES.map((l) => (
            <div key={l.lens} className="rounded-md border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-xs">
              <p className="font-medium text-zinc-100">{l.lens}</p>
              <p className="mt-0.5 leading-relaxed text-zinc-400">{l.text}</p>
            </div>
          ))}
        </div>
        <p className="text-[11px] text-zinc-500">
          Scope: stampede, coalescing, leases and TTL jitter are M03; replica lag and read-your-writes are B1; hot-key
          splitting and partition keys are M01; queue internals (offsets, consumer groups, exactly-once) are M05. Here
          the queue is a black box with a capacity and a backlog.
        </p>
      </Section>

      <Section title="Why naive solutions fail at scale">
        <ol className="space-y-2">
          {NAIVE.map((n, i) => (
            <li key={n.claim} className="flex gap-3 rounded-md border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-sm">
              <span className="font-mono text-xs leading-5 text-zinc-600">{i + 1}</span>
              <div>
                <p className="font-medium text-zinc-100">{n.claim}</p>
                <p className="mt-0.5 text-xs leading-relaxed text-zinc-400">{n.why}</p>
              </div>
            </li>
          ))}
        </ol>
      </Section>

      <Section title="The 3 trade-offs interviewers actually probe">
        <div className="grid gap-3 md:grid-cols-3">
          {TRADEOFFS.map((t) => (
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
        title="Break it: Fan-out Lab"
        lede="Start with a preset, then change one control. In Hybrid, sweep T from 1k to 100M and watch the threshold frontier: writes fall as T drops, read p99 rises; the knee is where you should sit."
      >
        <Simulator />
      </Section>
    </>
  );
}

// ---------------------------------------------------------------------------

function CloudTab() {
  return (
    <>
      <Section
        title="Building blocks of a feed across clouds and open source"
        lede="Filter by provider or category (fan-out transport, timeline store), sort by feed fit or ops burden, expand rows for the quirks."
      >
        <TradeoffMatrix criteria={criteria} options={options} footnote={matrixFootnote} />
      </Section>

      <Section title="AI-systems angle" lede="Where the push-vs-pull decision reappears in AI/LLM infrastructure.">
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

// ---------------------------------------------------------------------------

function CritiqueTab() {
  return (
    <Section
      title="Review RFC-142"
      lede="A precomputed-timeline proposal headed for approval. Find the four sentences a Staff reviewer would block it on."
    >
      <DesignDocCritique doc={doc} flaws={flaws} storageKey={`${CHAPTER_ID}-rfc142`} />
    </Section>
  );
}

// ---------------------------------------------------------------------------

function DrillsTab() {
  return (
    <>
      <Section title="Back-of-the-envelope" lede="Answers validate as you type. Accepts 3.06M, 547, 30.7, 511, 46.">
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

// ---------------------------------------------------------------------------

function BlogsTab() {
  return (
    <>
      <Section title="Verified reading room" lede={`All URLs were verified on ${READING_VERIFIED_ON}.`}>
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
      </Section>
    </>
  );
}

function ReadingCard({ reading, index }: { reading: Reading; index?: number }) {
  return (
    <li className="list-none rounded-lg border border-zinc-800 bg-zinc-900/40 p-4">
      <div className="flex items-start gap-3">
        {index !== undefined && <span className="font-mono text-xs leading-5 text-zinc-600">{index}</span>}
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
        </div>
      </div>
    </li>
  );
}
