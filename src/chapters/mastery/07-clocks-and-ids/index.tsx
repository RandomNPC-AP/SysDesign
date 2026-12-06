import { useState } from 'react';
import { ArrowRight, ChevronDown, Compass, ExternalLink } from 'lucide-react';
import { DesignDocCritique, ExerciseCard, TradeoffMatrix } from '@/components/lab';
import { Prose, Section } from '@/components/ui/Section';
import { Tabs } from '@/components/ui/Tabs';
import { cn } from '@/lib/cn';
import { HintTerm, Simulator } from './Simulator';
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
// CoreTab data

const WHY_CARDS = [
  {
    label: 'The wall',
    tone: 'text-rose-300',
    body: 'NTP steps clocks backward, leap seconds split mixed fleets, central DB sequences hit a cross-region RTT ceiling and single point of failure, and random UUIDv4 keys scatter inserts across every B-tree leaf—shredding RAM caches and tripling WAL I/O.',
  },
  {
    label: 'The fix',
    tone: 'text-emerald-300',
    body: 'Measure durations on monotonic clocks, use logical or hybrid clocks (Lamport/HLC) or bounded uncertainty (TrueTime) for causal order, and mint k-sortable distributed IDs (UUIDv7 or leased Snowflake) that append cleanly to the right edge of B-tree pages.',
  },
  {
    label: 'When not to use it',
    tone: 'text-amber-300',
    body: 'Single-database apps in one region. Standard BIGSERIAL / IDENTITY or RFC 9562 UUIDv7 already gives unique, append-friendly IDs with zero custom infrastructure, worker leases, or clock-rollback code.',
  },
];

const FOLLOW_STEPS = [
  {
    step: '01',
    title: 'Claim leased worker 7',
    detail: 'At boot, the checkout pod leases worker_id = 7 (of 0–1023) with a TTL from etcd or Postgres, renewed on a monotonic timer so no peer shares 7.',
  },
  {
    step: '02',
    title: 'Read guarded timestamp',
    detail: 'On order create, the pod reads now_ms = 1733400000120, verifies now_ms >= last_ms (rollback policy), and resets seq = 0 for the new millisecond.',
  },
  {
    step: '03',
    title: 'Pack 64 bits in RAM',
    detail: 'Bit-shifts [0 | 41-bit ms | 10-bit worker 7 | 12-bit seq 0] into an 8-byte BIGINT in <0.01 ms—zero network round trips per ID.',
  },
  {
    step: '04',
    title: 'Append to B-tree right edge',
    detail: 'Postgres/InnoDB inserts the time-ordered 64-bit PK into the hot rightmost leaf page (~90% fill, ~100% cache hit, minimal WAL full-page images).',
  },
];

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

type MechanicCategory = 'All' | 'Clocks' | 'IDs' | 'Ordering' | 'Storage';

interface MechanicCard {
  id: string;
  category: Exclude<MechanicCategory, 'All'>;
  title: string;
  summary: string;
  definition: string;
  example: string;
  catchAtScale: string;
}

const MECHANICS: MechanicCard[] = [
  {
    id: 'wall-vs-monotonic',
    category: 'Clocks',
    title: 'Time-of-day vs. Monotonic clocks (NTP step vs. slew; leap-second step vs. smear)',
    summary: 'Wall clocks jump to stay synced with UTC; monotonic clocks only tick forward.',
    definition:
      'Every host exposes two clocks. The time-of-day clock (CLOCK_REALTIME, System.currentTimeMillis) tracks UTC and can jump backward or forward when NTP corrects drift, a leap second fires, or a VM resumes. The monotonic clock (CLOCK_MONOTONIC, System.nanoTime) ticks strictly forward from an arbitrary boot instant, making it safe for durations and timeouts but meaningless to compare across machines.',
    example:
      'NTP fixes small drift by slewing (nudging tick speed by ~500 ppm) and large drift by stepping (jumping immediately). During a leap second, standard NTP repeats 23:59:59 (a 1 s backward step), whereas leap-smearing servers slow down by ~11.6 ppm across 24 hours. Measuring a 40 ms RPC across a 1 s NTP step back with wall time yields −960 ms; on a monotonic clock it reads +40 ms.',
    catchAtScale:
      'Mixing smeared and standard-UTC time sources inside one fleet splits nodes by up to 500 ms for hours during a leap smear. Meanwhile, subtracting wall-clock timestamps for retries or RTT math triggers instant timeout storms or crashes (Cloudflare’s Jan 2017 DNS outage).',
  },
  {
    id: 'snowflake-layout',
    category: 'IDs',
    title: 'Snowflake bit layout (41 / 10 / 12)',
    summary: '64-bit locally minted integers combining millisecond time, node ID, and per-ms counter.',
    definition:
      'Snowflake packs three fields into a signed 64-bit integer so application pods can generate compact, roughly time-sorted IDs in memory without a database round trip per ID.',
    example:
      'Layout: 1 sign bit (always 0 so IDs stay positive) + 41-bit ms offset from a custom epoch (2^41 ms ≈ 69.7 years, e.g., 2020 → 2089) + 10-bit worker_id (0–1,023) + 12-bit sequence (0–4,095). At ms = 1,000, worker 7 mints seq = 0, 1, 2—up to 4,096 unique 8-byte BIGINTs per millisecond (4.096M/s per pod) in <0.01 ms.',
    catchAtScale:
      'Using the 1970 Unix epoch instead of a custom epoch overflows 41 bits in 2039. Embedding creation time and sequence counts inside public IDs also leaks order volume to competitors and creates a rightmost write hotspot if used directly on range-sharded stores (M01).',
  },
  {
    id: 'worker-leases',
    category: 'IDs',
    title: 'Worker-ID birthday collisions & leasing',
    summary: 'Snowflake removes per-ID coordination, not per-pod startup coordination.',
    definition:
      'Every active generator must hold a distinct 10-bit worker ID; if two pods ever share one, they collide whenever both mint an ID during the same millisecond.',
    example:
      'By the birthday bound 1 − exp(−n(n−1) / 2W) with W = 1,024 slots, picking random worker IDs across 30 canary pods collides with ~35% probability, and 120 autoscaling pods collide with >99.9% probability (~14 duplicate IDs/s at 125 IDs/s per pod). Instead, pods lease an unused worker ID row/key with a TTL in Postgres or etcd at boot, renew it on a monotonic timer, and release it on shutdown.',
    catchAtScale:
      'Booting two nodes from a cloned VM snapshot with a static worker ID guarantees silent collisions. If a pod freezes in a long GC pause past its lease TTL, it must stop issuing immediately via its monotonic clock (hard storage-side lease fencing is M15).',
  },
  {
    id: 'rollback-policies',
    category: 'Clocks',
    title: 'Clock-rollback policies (trust / wait / refuse / logical & the +1 h stall)',
    summary: 'Explicit behavior when now_ms < last_ms decides between duplicates, stalls, or drift.',
    definition:
      'Whenever a generator reads a wall-clock millisecond earlier than the last ID it minted, it must follow a deterministic policy rather than logging a warning and hoping.',
    example:
      'Suppose Pod B’s clock steps back 2 s. Trust keeps minting from now_ms and reissues seq = 0 across all 2,000 ms (immediate duplicates). Wait sleeps 2 s until real time passes last_ms (requests queue). Refuse returns an error so the load balancer retries on Pod A. Logical holds max(last_ms, now_ms) and keeps incrementing seq (no duplicates, no stall, but B’s IDs sort 2 s ahead of A and C).',
    catchAtScale:
      'Uncapped Wait turns a rogue clock into an outage: if a VM ran +1 h fast for 10 minutes and NTP corrects it, waiting for real time to catch up freezes that pod for a full 3,600 seconds. Production services cap Wait (e.g., ≤100 ms), then switch to Refuse and drain the pod.',
  },
  {
    id: 'uuid-vs-seq',
    category: 'IDs',
    title: 'UUIDv4 vs. UUIDv7 (RFC 9562) vs. DB sequences & hi/lo block allocation',
    summary: 'Trading 8 vs. 16 bytes, zero coordination, B-tree locality, and network round trips.',
    definition:
      'Every ID scheme picks a corner of size, coordination, and locality: 128-bit UUIDs need zero coordination, while 64-bit DB sequences need central coordination that can be amortized in batches.',
    example:
      'UUIDv4 packs 122 random bits (great for opaque tokens and range shards, terrible for B-tree RAM). UUIDv7 (RFC 9562) puts a 48-bit Unix-ms timestamp in front of 74 random/counter bits (append-friendly with zero worker leases). A central DB sequence pays 1 RTT per ID (80 ms cross-region caps 32 connections at ~400 IDs/s); hi/lo block allocation (CACHE 1000) fetches 1,000 IDs per RTT, boosting throughput 1,000×.',
    catchAtScale:
      'Hi/lo blocks burn up to N × B IDs on restarts and invert cross-node order for the entire block lifetime (seconds to minutes while pods drain different blocks). UUIDv7 doubles key width from 8 B to 16 B (bloating every secondary index) and RFC 9562 gives no accuracy guarantee on the embedded clock.',
  },
  {
    id: 'logical-and-hlc',
    category: 'Ordering',
    title: 'Lamport, Vector & Hybrid Logical Clocks (HLC drag & max-offset guard)',
    summary: 'Causal order comes from passing counters in messages, not comparing raw wall clocks.',
    definition:
      'Logical clocks track happened-before causality across services without relying on synchronized hardware. HLC blends a physical millisecond with a logical counter so timestamps stay human-readable while still respecting causality.',
    example:
      'With a Lamport clock, sending attaches L and receiving sets L = max(local, received) + 1—guaranteeing a → b ⇒ L(a) < L(b), though concurrent events cannot be distinguished without an O(N) vector clock. With HLC, if Order Pod A (clock 1000 ms) calls Payment Pod B (clock 980 ms) with HLC (1000, 0), Pod B bumps its HLC to (1000, 1) so payment_captured always sorts after order_created.',
    catchAtScale:
      'Because HLC always takes max(local, received), one pod whose clock jumps +1 h ahead drags every communicating peer +1 h into the future until real time catches up. Systems like CockroachDB pair HLC with a max-offset guard (e.g., 500 ms): any node drifting past the bound self-terminates.',
  },
  {
    id: 'truetime-vs-crdb',
    category: 'Ordering',
    title: 'TrueTime commit wait vs. CockroachDB uncertainty restarts',
    summary: 'Pay clock uncertainty up front on writes (Spanner) or lazily on contending reads (CockroachDB).',
    definition:
      'External consistency (“if transaction B starts after A commits, B sees A”) requires dealing with clock uncertainty ε explicitly instead of assuming nodes agree on “now”.',
    example:
      'Google Spanner’s TrueTime (GPS + atomic clocks) returns [earliest, latest] with ε ≤ 7 ms. A writer picks commit timestamp s = latest and waits until earliest > s (commit wait) before releasing locks, ensuring s is strictly in the past everywhere. CockroachDB runs on commodity NTP (~100–500 ms max offset), skips the write wait, and restarts a read at a higher timestamp if it encounters a write inside [read_ts, read_ts + max_offset] (at most once per node).',
    catchAtScale:
      'Commit wait turns clock error directly into write latency (Meta’s nanosecond PTP cut commit-wait reads ~100× vs NTP). Read restarts avoid blocking writes, but add round trips under hot read-after-write contention—and neither mechanism orders events emitted outside the database by independent microservices.',
  },
  {
    id: 'btree-locality',
    category: 'Storage',
    title: 'B-tree index locality (~69% fill, page splits & WAL full-page images)',
    summary: 'Why random UUIDv4 primary keys hit a sudden I/O cliff once an index outgrows RAM.',
    definition:
      'A B-tree stores keys in sorted 8 KB leaf pages. Sequential keys pack tightly onto one hot rightmost page, while random keys spray inserts uniformly across every page in the index.',
    example:
      'At 2B rows, an 8-byte Snowflake PK index takes 2B × (8 + 12 B) ÷ 0.90 ≈ 44 GB and keeps inserts on a few MB of rightmost RAM pages. A 16-byte UUIDv4 PK splits pages 50/50 (~69% fill), swelling to ~81 GB; on an 8 GB buffer pool, ~90% of inserts trigger a random disk read before writing and dirty a distinct 8 KB page every time.',
    catchAtScale:
      'In Postgres, the first modification to any page after a checkpoint logs an entire 8 KB full-page image (FPW) to WAL to protect against torn pages. Random UUIDv4 inserts touch thousands of distinct pages per 5-minute checkpoint—doubling write MB/s, tripling WAL volume, and driving replica lag even when traffic barely grows.',
  },
];

const CATEGORIES: MechanicCategory[] = ['All', 'Clocks', 'IDs', 'Ordering', 'Storage'];

const NAIVE = [
  {
    claim: '“Clocks only move forward.”',
    why: 'Wall clocks jump backward routinely: chrony steps on large offsets (makestep), ntpd steps above 128 ms, non-smeared leap seconds repeat 23:59:59, and restored or live-migrated VMs resume with stale host time. Cloudflare’s RRDNS subtracted two non-monotonic time.Now() readings on 1 Jan 2017, got a negative RTT, and panicked inside rand.Int63n.',
  },
  {
    claim: '“Snowflake is coordination-free.”',
    why: 'Only the timestamp and per-millisecond sequence need no coordination. Every active pod still requires a globally unique 10-bit worker ID: pick it randomly and the birthday bound gives a ~35% collision chance at just 30 pods and >99.9% at 120 pods, silently minting duplicate IDs whenever two colliding pods write in the same millisecond.',
  },
  {
    claim: '“Wait for the clock to catch up” is a safe rollback policy.',
    why: 'Spin-waiting works for a 20 ms jitter or a 2 s NTP step, because callers barely notice. If a misconfigured host ran an hour fast and NTP snaps it back, an uncapped wait freezes that generator for 3,600 seconds while caller queues pile up—always cap wait (e.g. ≤100 ms) and fail over to healthy pods.',
  },
  {
    claim: '“Ids are sortable, so they give us event order.”',
    why: 'A Snowflake or UUIDv7 timestamp only records the generating pod’s wall clock at mint time—not when a transaction committed and not causal order across services. Whenever two dependent events land on different pods closer together than their clock skew, the follow-up gets a smaller ID; hi/lo sequence blocks invert cross-node order for the entire lifetime of a cached block.',
  },
  {
    claim: '“UUIDs are just bigger integers.”',
    why: 'Storage engines care about sort order, not just byte width. Once a random UUIDv4 B-tree index outgrows RAM, nearly every insert reads a cold leaf page from disk, 50/50 splits leave pages ~69% full, and Postgres writes an 8 KB full-page image to WAL for every distinct page dirtied after a checkpoint—whereas time-ordered keys append to one hot rightmost page.',
  },
  {
    claim: '“Use the database sequence; it’s simple.”',
    why: 'A single-region BIGSERIAL is great until checkout spans three regions. Every uncached nextval then pays an 80 ms WAN round trip to one primary database—capping throughput by connection pool ÷ RTT and turning that primary into a global single point of failure on every write.',
  },
  {
    claim: '“HLC fixes clocks.”',
    why: 'Hybrid Logical Clocks guarantee causal ordering while tracking physical time closely, but because every node advances to max(local, received), a single pod whose clock jumps +1 h ahead poisons every peer it talks to. Production deployments must pair HLC with a max-offset guard that self-terminates out-of-bounds nodes (as CockroachDB does).',
  },
];

const TRADEOFFS = [
  {
    title: 'Coordination vs uniqueness vs size',
    mid: '“Use UUIDs” or “use Snowflake”.',
    signal:
      'Maps each scheme along three axes: coordination scope (none for UUIDv7 vs. per-pod startup lease for Snowflake vs. per-block/per-ID RTT for DB sequences), key size (8 B vs. 16 B, which multiplies across every secondary index), and clock-fault behavior (duplicates, stalls, retries, or forward drift). Picks leased Snowflake when compact 64-bit keys matter, UUIDv7 when 16 bytes is fine and leasing is unwanted, and hi/lo DB sequences inside a single region.',
  },
  {
    title: 'Ordering: physical vs logical vs per-entity',
    mid: '“Sort by timestamp.”',
    signal:
      'Separates three distinct guarantees: causal order across services (Lamport/HLC carried in RPC headers; vector clocks only if you must detect true concurrency at O(N) metadata cost), external real-time order across unrelated clients (requires bounded uncertainty via TrueTime commit wait or CockroachDB uncertainty restarts), and per-entity state transitions—where a monotonic version column on the owning row beats any global clock.',
  },
  {
    title: 'Index locality vs information leakage and hotspots',
    mid: '“UUIDv7 is better.”',
    signal:
      'Matches key order to the storage engine and visibility boundary. Time-ordered keys keep single-node B-trees append-only and enable cheap time-range scans, but they expose creation time and business volume if shown to users and create a rightmost write hot spot on range-sharded stores (M01), which is why Spanner recommends UUIDv4 or bit-reversed sequences. Rule: single-node B-tree → time-ordered; range-sharded store → random/bit-reversed; external URLs → separate opaque public ID.',
  },
];

const RULE_OF_THUMB = [
  {
    lead: 'Default to UUIDv7 over UUIDv4 for B-tree primary keys:',
    detail:
      'On Postgres, MySQL InnoDB, and SQL Server, RFC 9562 UUIDv7 keeps inserts append-only (~90% page fill, hot rightmost leaf) with zero coordination; keep UUIDv4 for range-sharded stores (Spanner/Bigtable) or unguessable public tokens.',
  },
  {
    lead: 'Pick Snowflake with leased worker IDs when 64-bit compactness matters:',
    detail:
      'An 8-byte BIGINT halves primary-key and secondary-index footprint compared to 16-byte UUIDs—just lease worker IDs from etcd/Postgres (never pick randomly) and cap your clock-rollback handler.',
  },
  {
    lead: 'Never equate wall-clock or Snowflake ID order with cross-service causal order:',
    detail:
      'An ID’s timestamp only reflects one node’s local clock at mint time; use per-entity sequence/version numbers or propagated HLC headers whenever downstream consumers rely on cause-before-effect.',
  },
];

// ---------------------------------------------------------------------------
// CoreTab

function CoreTab() {
  const [category, setCategory] = useState<MechanicCategory>('All');
  const [openIds, setOpenIds] = useState<string[]>(['wall-vs-monotonic']);

  const visibleMechanics = category === 'All' ? MECHANICS : MECHANICS.filter((m) => m.category === category);
  const allVisibleOpen = visibleMechanics.length > 0 && visibleMechanics.every((m) => openIds.includes(m.id));

  const toggleMechanic = (id: string) => {
    setOpenIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleAllVisible = () => {
    const ids = visibleMechanics.map((m) => m.id);
    if (allVisibleOpen) {
      setOpenIds((prev) => prev.filter((id) => !ids.includes(id)));
    } else {
      setOpenIds((prev) => Array.from(new Set([...prev, ...ids])));
    }
  };

  return (
    <>
      <Section title="Why this exists">
        <div className="grid gap-3 md:grid-cols-3">
          {WHY_CARDS.map((c) => (
            <div key={c.label} className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
              <p className={cn('font-medium', c.tone)}>{c.label}</p>
              <p className="mt-1 leading-relaxed text-zinc-300">{c.body}</p>
            </div>
          ))}
        </div>
      </Section>

      <Section
        title="Follow one ID"
        lede="Step-by-step path of a single 64-bit Snowflake order ID minted on leased worker 7 and inserted into a B-tree."
      >
        <ol className="grid gap-2 md:grid-cols-4">
          {FOLLOW_STEPS.map((s, idx) => (
            <li
              key={s.step}
              className="relative flex flex-col justify-between rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[11px] font-medium tabular-nums text-sky-400">STEP {s.step}</span>
                  {idx < FOLLOW_STEPS.length - 1 && (
                    <ArrowRight className="hidden size-3.5 text-zinc-500 opacity-70 md:inline-block" />
                  )}
                </div>
                <p className="mt-1 font-medium text-zinc-100">{s.title}</p>
                <p className="mt-1 leading-relaxed text-zinc-400">{s.detail}</p>
              </div>
            </li>
          ))}
        </ol>
      </Section>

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

      <Section
        title="How the mechanics work"
        lede="Filter by topic and expand any card for a plain-English definition, a concrete walkthrough, and what breaks at scale."
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter mechanics by category">
            {CATEGORIES.map((cat) => {
              const active = category === cat;
              const count = cat === 'All' ? MECHANICS.length : MECHANICS.filter((m) => m.category === cat).length;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategory(cat)}
                  aria-pressed={active}
                  className={cn(
                    'rounded-md border px-2.5 py-1 text-xs transition-colors',
                    active
                      ? 'border-sky-500/60 bg-sky-500/10 text-sky-300'
                      : 'border-zinc-800 bg-zinc-900/40 text-zinc-400 hover:border-zinc-600 hover:text-zinc-200',
                  )}
                >
                  {cat} <span className="font-mono text-[10px] tabular-nums opacity-70">{count}</span>
                </button>
              );
            })}
          </div>
          <button
            type="button"
            onClick={toggleAllVisible}
            className="text-xs text-zinc-400 transition-colors hover:text-sky-300"
          >
            {allVisibleOpen ? 'Collapse all' : 'Expand all'}
          </button>
        </div>

        <div className="space-y-2">
          {visibleMechanics.map((m) => {
            const isOpen = openIds.includes(m.id);
            return (
              <div key={m.id} className="rounded-lg border border-zinc-800 bg-zinc-900/40">
                <button
                  type="button"
                  onClick={() => toggleMechanic(m.id)}
                  aria-expanded={isOpen}
                  className="flex w-full items-start justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-zinc-900/70"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded border border-zinc-700 bg-zinc-950/70 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                        {m.category}
                      </span>
                      <span className="text-xs font-medium text-zinc-100">{m.title}</span>
                    </div>
                    <p className="mt-1 text-[11px] leading-snug text-zinc-400">{m.summary}</p>
                  </div>
                  <ChevronDown
                    className={cn(
                      'mt-0.5 size-3.5 shrink-0 text-zinc-400 opacity-70 transition-transform',
                      isOpen && 'rotate-180 text-sky-400 opacity-100',
                    )}
                  />
                </button>
                {isOpen && (
                  <div className="grid gap-3 border-t border-zinc-800 bg-zinc-950/40 px-3.5 py-3 text-xs md:grid-cols-3">
                    <div>
                      <p className="font-medium text-sky-300">Plain-English definition</p>
                      <p className="mt-1 leading-relaxed text-zinc-300">{m.definition}</p>
                    </div>
                    <div>
                      <p className="font-medium text-emerald-300">How it works (concrete example)</p>
                      <p className="mt-1 leading-relaxed text-zinc-300">{m.example}</p>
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
      </Section>

      <Section title="Why naive solutions fail at scale">
        <details className="group rounded-lg border border-zinc-800 bg-zinc-900/40">
          <summary className="cursor-pointer px-3 py-2 text-xs text-zinc-300 select-none hover:text-zinc-100">
            Seven naive designs and why each fails
          </summary>
          <ol className="space-y-2 border-t border-zinc-800 p-3">
            {NAIVE.map((n, i) => (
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
// CloudTab

function CloudTab() {
  return (
    <>
      <Section
        title="Clock services and id generators"
        lede={
          <>
            Filter by provider or category (Clock / Id source), sort by id size or ops ease, and expand rows for quirks
            such as{' '}
            <HintTerm hint="Slowing clocks by ~11.6 ppm across 24 h to absorb a leap second with no backward step; mixing smeared and standard-UTC sources splits a fleet by up to 0.5 s.">
              leap smear
            </HintTerm>{' '}
            and{' '}
            <HintTerm hint="Holding transaction locks until TrueTime.earliest passes the commit timestamp s so every later transaction globally sees a strictly larger timestamp.">
              commit wait
            </HintTerm>
            .
          </>
        }
      >
        <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3.5 text-xs">
          <p className="mb-2 flex items-center gap-1.5 font-medium text-zinc-100">
            <Compass className="size-3.5 text-sky-400 opacity-80" /> Rule of thumb
          </p>
          <ul className="space-y-1.5 text-zinc-300">
            {RULE_OF_THUMB.map((r) => (
              <li key={r.lead} className="flex gap-2 leading-relaxed">
                <span className="font-mono text-sky-400">·</span>
                <span>
                  <strong className="font-medium text-zinc-100">{r.lead}</strong> {r.detail}
                </span>
              </li>
            ))}
          </ul>
        </div>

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
// CritiqueTab

function CritiqueTab() {
  return (
    <Section
      title="Review RFC-311"
      lede={
        <>
          Local Snowflake ids for orders and payment attempts, headed for approval. Watch for{' '}
          <HintTerm hint="With n nodes picking randomly from W slots, collision odds scale as 1 − exp(−n(n−1) / 2W), hitting >99.9% at 120 pods over 1,024 slots.">
            birthday collisions
          </HintTerm>
          , rollback handling, cross-service ordering, and{' '}
          <HintTerm hint="In InnoDB, rows live physically inside the primary-key B-tree leaves and every secondary index appends the full PK bytes as its row pointer.">
            clustered PK
          </HintTerm>{' '}
          locality—find the four sentences a Staff reviewer would block it on.
        </>
      }
    >
      <DesignDocCritique doc={doc} flaws={flaws} storageKey={`${CHAPTER_ID}-rfc`} />
    </Section>
  );
}

// ---------------------------------------------------------------------------
// DrillsTab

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
// BlogsTab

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
