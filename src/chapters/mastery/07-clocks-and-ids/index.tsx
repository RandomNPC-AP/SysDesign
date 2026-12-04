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
  mcq,
  notCited,
  options,
  readings,
  supplementaryReadings,
  type Reading,
} from './data';

const CHAPTER_ID = 'mastery-07-clocks-and-ids';

export default function ClocksAndIdsChapter() {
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

// ---------------------------------------------------------------------------

const NEEDS = [
  {
    need: 'Unique id, no coordination',
    naive: 'Timestamp + random worker id',
    breaks:
      'Clock steps back → same (ts, worker, seq) reissued; random 10-bit worker ids collide by the birthday bound',
    works: 'Snowflake with leased worker ids and a rollback policy; UUIDv7 (74 random bits)',
  },
  {
    need: 'Unique id, one source',
    naive: 'Central DB sequence',
    breaks: 'One round trip per id; cross-region RTT caps throughput and puts a SPOF on the write path',
    works: 'Block (hi/lo) allocation: one RTT per B ids, at the cost of gaps and cross-node order',
  },
  {
    need: 'Insert-friendly primary key',
    naive: 'UUIDv4',
    breaks:
      'Random keys hit random B-tree leaves: buffer misses, 50/50 page splits (~69% fill), every insert dirties a different page',
    works: 'Time-ordered keys (identity, Snowflake, UUIDv7) append to the right-most leaf',
  },
  {
    need: '“A happened before B”',
    naive: 'Compare wall-clock timestamps',
    breaks: 'Skew between nodes inverts causally related events within the skew window',
    works: 'Lamport / HLC (carry the clock in messages), or a per-entity sequence number',
  },
  {
    need: '“Committed before” for all readers (external consistency)',
    naive: 'Hope clocks are close',
    breaks: 'Unknown error bound',
    works: 'Bounded-uncertainty clocks (TrueTime, ClockBound, fbclock) + commit wait or read restart',
  },
];

const LENSES = [
  {
    lens: 'FAANG',
    text: 'Spanner’s TrueTime buys external consistency with commit wait (≈ the clock uncertainty, up to 7 ms); CockroachDB gets most of it from HLC + a max-offset guard and read restarts; Meta’s PTP rollout shrinks the uncertainty window to nanoseconds so commit-wait reads get ~100× faster.',
  },
  {
    lens: 'Data / Infra',
    text: 'Time-sortable ids make range scans and partition pruning cheap; the id timestamp is generation time on one node’s clock, not event time and not commit order.',
  },
  {
    lens: 'SaaS',
    text: 'UUIDv4 primary keys scatter B-tree inserts across the whole index; UUIDv7 or a bigint identity keeps inserts append-only; a central sequence is fine until it crosses a region.',
  },
];

const NAIVE = [
  {
    claim: '“Clocks only move forward.”',
    why: 'NTP steps the clock when the offset is large (chrony makestep, ntpd at 128 ms), leap seconds repeat a second, and restored VMs resume with stale time. Cloudflare’s DNS computed an RTT with a non-monotonic time.Now(), got a negative value on 1 Jan 2017, and rand.Int63n panicked on it.',
  },
  {
    claim: '“Snowflake is coordination-free.”',
    why: 'Only the timestamp and sequence are. The 10-bit worker id needs coordination: pick it at random and 30 pods collide with ~35% probability, 120 pods with >99.9%.',
  },
  {
    claim: '“Wait for the clock to catch up” is a safe rollback policy.',
    why: 'For a 2 s step it is. For a clock that ran an hour fast and was then corrected, it stalls that generator for an hour.',
  },
  {
    claim: '“Ids are sortable, so they give us event order.”',
    why: 'The id’s timestamp is one node’s clock at generation time. Across nodes, any two events closer than the skew can come out in the wrong order, and a block-allocated sequence inverts order for the whole block lifetime.',
  },
  {
    claim: '“UUIDs are just bigger integers.”',
    why: 'In a B-tree a random key turns every insert into a random page read once the index outgrows the buffer pool, leaves pages ~69% full, and (in Postgres) writes a full-page image to WAL for each page first touched after a checkpoint. A time-ordered key touches one hot page.',
  },
  {
    claim: '“Use the database sequence; it’s simple.”',
    why: 'Until checkout runs in three regions and every id is an 80 ms round trip to one primary that is now a single point of failure.',
  },
  {
    claim: '“HLC fixes clocks.”',
    why: 'HLC gives causality-respecting timestamps that stay close to physical time, but one node with a clock an hour fast drags every HLC an hour ahead; production systems pair HLC with a max-offset guard that ejects that node (CockroachDB self-terminates the node).',
  },
];

const TRADEOFFS = [
  {
    title: 'Coordination vs uniqueness vs size',
    mid: '“Use UUIDs” or “use Snowflake”.',
    signal:
      'Places each scheme on three axes: coordination (none / per-node lease / per-id round trip), size (8 vs 16 bytes, which matters in every secondary index), and what a clock fault does (duplicate, stall, error, or reorder). Picks Snowflake with leased worker ids when 64-bit keys matter, UUIDv7 when 16 bytes is fine and leasing is not wanted, a sequence with block allocation inside one region.',
  },
  {
    title: 'Ordering: physical vs logical vs per-entity',
    mid: '“Sort by timestamp.”',
    signal:
      'Separates causal order (Lamport/HLC carried in messages, vector clocks to detect concurrency at O(N) size) from real-time order across unrelated clients (needs bounded clock uncertainty: TrueTime commit wait, or CockroachDB’s uncertainty restarts), and notes that most business invariants only need per-entity order: a version number on the order row beats any global clock.',
  },
  {
    title: 'Index locality vs information leakage and hotspots',
    mid: '“UUIDv7 is better.”',
    signal:
      'Time-ordered keys give append-only B-tree inserts and cheap time-range scans; they leak creation time and volume (competitors can count your orders), and on range-partitioned stores they concentrate writes on the newest range (M01), so Spanner recommends UUIDv4 or bit-reversed sequences. Chooses per store: single-node B-tree → time-ordered; range-sharded store → hashed or bit-reversed; public id → separate opaque id.',
  },
];

function CoreTab() {
  return (
    <>
      <Section title="The mental model">
        <Prose>
          <p>
            A distributed system needs two things from time, and a wall clock gives neither reliably: <strong>unique
            names</strong> for things issued by many machines without asking each other, and <strong>order</strong>, so
            consumers apply events correctly and readers see a consistent snapshot. Every machine has two clocks. The{' '}
            <strong>time-of-day clock</strong> (<code>CLOCK_REALTIME</code>, <code>System.currentTimeMillis</code>, Go’s{' '}
            <code>time.Now()</code> wall reading) is synchronised by NTP/PTP and can jump backwards or forwards (NTP step,
            leap second, VM restore, manual fix). The <strong>monotonic clock</strong> never goes backwards but is
            meaningless across machines. Ids and orderings built on the first clock inherit its jumps; durations built on it
            can be negative.
          </p>
        </Prose>
        <div className="overflow-x-auto rounded-lg border border-zinc-800">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-800 text-zinc-500">
              <tr>
                <th className="px-3 py-2 font-medium">Need</th>
                <th className="px-3 py-2 font-medium">Naive tool</th>
                <th className="px-3 py-2 font-medium">Why it breaks</th>
                <th className="px-3 py-2 font-medium">What works</th>
              </tr>
            </thead>
            <tbody>
              {NEEDS.map((r) => (
                <tr key={r.need} className="border-b border-zinc-800/60 align-top last:border-0">
                  <td className="px-3 py-2 font-medium text-zinc-100">{r.need}</td>
                  <td className="px-3 py-2 text-zinc-300">{r.naive}</td>
                  <td className="px-3 py-2 text-zinc-400">{r.breaks}</td>
                  <td className="px-3 py-2 text-emerald-300/90">{r.works}</td>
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
          Scope: ordering here is the causal order of different events, ids and index locality. Last-write-wins on skewed
          clocks is B1 / DDIA ch 5–6; linearizability, consensus and lease fencing are M15; time-leading keys making “now”
          the hot partition is M01; event time, watermarks and late data are M19; per-channel ordering and sync cursors are
          M08.
        </p>
      </Section>

      <Section title="Why naive solutions fail at scale">
        <details className="group rounded-lg border border-zinc-800 bg-zinc-900/40">
          <summary className="cursor-pointer px-3 py-2 text-xs text-zinc-300 select-none hover:text-zinc-100">
            Seven naive designs and why each fails
          </summary>
          <ol className="space-y-2 border-t border-zinc-800 p-3">
            {NAIVE.map((n, i) => (
              <li key={n.claim} className="flex gap-3 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2 text-sm">
                <span className="font-mono text-xs leading-5 text-zinc-600">{i + 1}</span>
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
        title="Break it: ID Lab"
        lede="Pick a preset, then change the scheme and the rollback policy, fire a clock event, and watch duplicates, inverted pairs and index I/O. Try the UUIDv4 preset, then switch to UUIDv7."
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
        title="Clock services and id generators"
        lede="Filter by provider or category (Clock / Id source), sort by id size or ops ease, expand rows for the quirks."
      >
        <TradeoffMatrix criteria={criteria} options={options} footnote={matrixFootnote} />
      </Section>

      <Section title="AI-systems angle" lede="Where clocks, ids and ordering reappear in AI/LLM infrastructure.">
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
                  <td className="px-3 py-2 font-medium whitespace-nowrap text-zinc-100">{r.concept}</td>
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
      title="Review RFC-311"
      lede="Local Snowflake ids for orders and payment attempts, headed for approval. Find the four sentences a Staff reviewer would block it on."
    >
      <DesignDocCritique doc={doc} flaws={flaws} storageKey={`${CHAPTER_ID}-rfc`} />
    </Section>
  );
}

// ---------------------------------------------------------------------------

function DrillsTab() {
  return (
    <>
      <Section title="Quick check">
        <ExerciseCard exercise={mcq} />
      </Section>
      <Section title="Back-of-the-envelope" lede="Answers validate as you type. Accepts 2089, 1024, 35, 8000, 81.">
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
      <Section title="Verified reading room" lede={`URLs were loaded on ${READING_VERIFIED_ON}; caveats are noted per link.`}>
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
          {reading.note && <p className="mt-1 text-[11px] leading-relaxed text-amber-300/80">{reading.note}</p>}
        </div>
      </div>
    </li>
  );
}
