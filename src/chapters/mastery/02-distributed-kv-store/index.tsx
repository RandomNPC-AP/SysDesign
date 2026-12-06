import { useState } from 'react';
import { ChevronDown, ChevronRight, ExternalLink } from 'lucide-react';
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
  options,
  readings,
  supplementaryReadings,
  type Reading,
} from './data';

const CHAPTER_ID = 'mastery-02-distributed-kv-store';

export default function DistributedKvStoreChapter() {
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
// CoreTab data

const WHY_CARDS = [
  {
    label: 'The wall',
    tone: 'text-rose-300',
    text: 'Drawing a distributed key-value ring is simple; operating one at terabyte scale breaks static clusters. Hosts pause for garbage collection, drop off the network, and fill disks. Naive heartbeats mistake slow nodes for dead ones, and adding capacity requires streaming terabytes off already-busy production servers.',
  },
  {
    label: 'The fix',
    tone: 'text-emerald-300',
    text: 'Dynamo-style stores use a decentralized control plane: gossip spreads cluster membership in logarithmic rounds, phi-accrual scores failure likelihood from real heartbeat jitter, throttled streaming adds nodes without crushing client p99, and Merkle trees pinpoint out-of-sync keys for background repair.',
  },
  {
    label: 'When not to use it',
    tone: 'text-amber-300',
    text: 'Skip building or self-hosting a KV ring if managed DynamoDB, Keyspaces, Bigtable, or Valkey/Redis fits your item size, latency, and monthly budget—or if a single scaled-up Postgres handles your workload below a few terabytes without on-call storage engineers.',
  },
] as const;

const JOIN_STEPS = [
  {
    step: '01',
    title: 'Gossip announces join',
    detail:
      'n9 boots, contacts a seed host, and broadcasts JOINING with its claimed tokens. In ~4–6 gossip rounds (log₁₊f N + ln N / f), all 8 peers agree n9 exists—without routing reads to it yet.',
  },
  {
    step: '02',
    title: 'Peers compute token handoff',
    detail:
      'Existing nodes calculate which key ranges shift to n9 (≈ 1/9 of the ring with 16 vnodes, or half of one neighbor with 1 token) and become streaming donors for those ranges.',
  },
  {
    step: '03',
    title: 'Throttled stream copies bytes',
    detail:
      'Donors copy ~1.78 TB of SSTables to n9 capped at 25–50 MB/s per donor (zero-copy when whole files fit). Throttling protects live client p99 while join writes are dual-routed.',
  },
  {
    step: '04',
    title: 'Merkle diff & cutover',
    detail:
      'Anti-entropy hashes confirm range parity, n9 gossips NORMAL, token-aware coordinators start sending reads and writes to n9, and donors clean up the old ranges they no longer own.',
  },
] as const;

type MechanicCategory = 'All' | 'Membership & Detection' | 'Streaming & Repair' | 'Routing & Cost';

interface MechanicCard {
  id: string;
  category: Exclude<MechanicCategory, 'All'>;
  title: string;
  tagline: string;
  definition: string;
  example: string;
  catchAtScale: string;
}

const MECHANIC_CATEGORIES: readonly MechanicCategory[] = [
  'All',
  'Membership & Detection',
  'Streaming & Repair',
  'Routing & Cost',
];

const MECHANIC_CARDS: readonly MechanicCard[] = [
  {
    id: 'gossip',
    category: 'Membership & Detection',
    title: 'Gossip & SWIM membership convergence',
    tagline: 'How every node agrees on who is in the cluster without a central coordinator',
    definition:
      'Every interval I (typically 1 s), each node picks f random peers and exchanges a compact membership digest (node IDs, heartbeat generations, and states like NORMAL or JOINING). Because newly informed nodes also spread the update, news spreads like an epidemic in roughly log₁₊f N + ln N / f rounds—no single master bottleneck.',
    example:
      'In a 1,000-node ring with fan-out f = 1 and a 1 s interval, a join takes ~17 rounds (17 s) to reach everyone and costs ~100 KB/s per node (1,000 entries × 100 B). Raising f to 4 cuts convergence to ~7 s, but quadruples per-node digest traffic to ~400 KB/s. SWIM cuts overhead further by piggybacking small membership diffs onto health probes.',
    catchAtScale:
      'Gossip is eventually consistent, not instant, and full-state digests grow linearly with cluster size N × f. At thousands of nodes, full digests eat real network bandwidth, and during the convergence window different coordinators temporarily route keys using stale ring maps.',
  },
  {
    id: 'phi-accrual',
    category: 'Membership & Detection',
    title: 'Phi-accrual failure detection & local health (Lifeguard)',
    tagline: 'Replacing brittle binary timeouts with a continuous suspicion score',
    definition:
      'Instead of declaring a host dead after a fixed timeout (e.g. 2 missed pings), a phi-accrual detector records recent heartbeat inter-arrival times for each peer and outputs a continuous suspicion score Φ = −log₁₀ P(late). Higher Φ means it is exponentially less likely the peer is merely slow. Crucially, crossing Φ only marks the peer suspected (route around it), never auto-evicts its data.',
    example:
      'Cassandra models inter-arrival exponentially: conviction silence T = Φ × I × ln 10. At I = 1 s, Φ = 8 waits ~18.4 s of silence; Φ = 5 waits only ~11.5 s, so a 12 s stop-the-world JVM GC pause guarantees a false conviction. Worse, without Lifeguard-style local-health awareness, a host that wakes from its own 12 s stall sees all 7 peers as "12 s late" and accuses the entire ring.',
    catchAtScale:
      'Wiring suspicion directly into automatic eviction turns transient network jitter or GC pauses into continuous multi-terabyte re-replication storms—and during an AZ split, both sides evict each other into two conflicting rings. Always keep routing-around cheap and ownership eviction explicit.',
  },
  {
    id: 'bootstrap-streaming',
    category: 'Streaming & Repair',
    title: 'Node bootstrap, replace streaming & donor p99 tax',
    tagline: 'Why adding capacity takes hours—and hurts client latency while it runs',
    definition:
      'In shared-nothing KV stores, a newly joining or replacement host starts with an empty disk and cannot serve reads until peer "donors" stream its assigned token ranges over the network. Rebuild time is bytes to move ÷ min(donors × per-stream throttle, joiner ingest cap). Every MB/s a donor streams consumes disk and CPU I/O budget that would otherwise serve live client ops.',
    example:
      'Adding n9 to an 8-node ring holding 2 TB/node copies (8/9) × 2 TB ≈ 1.78 TB. With 16 vnodes (8 donors) throttled to 25 MB/s each (200 MB/s total), joining takes ~2.5 h with modest donor load. Crank zero-copy streaming to 1,000 MB/s and n9 joins in ~20 min—but donors burn their I/O budget and client p99 spikes past 100 ms. Row-by-row streaming caps at ~50 MB/s and costs ~2.5× donor I/O for deserializing every row, whereas zero-copy ships intact SSTables at 1×.',
    catchAtScale:
      'Vnodes enlist every peer as a donor (fast rebuild), but widen the RF−1 overlap set: while replacing a dead node, ANY other peer dying drops some shared range to 1 of 3 copies and breaks QUORUM. Also, concurrent bootstraps can shift overlapping ranges simultaneously and violate consistency, so joins are usually serialized one node at a time.',
  },
  {
    id: 'merkle-repair',
    category: 'Streaming & Repair',
    title: 'Merkle-tree anti-entropy & leaf granularity',
    tagline: 'Finding a handful of out-of-sync keys across terabytes without shipping the whole disk',
    definition:
      'Replicas drift when nodes are down longer than hint windows (covered in B2). To detect divergence without comparing every row over the wire, each replica hashes its keys into a binary hash tree (Merkle tree) per token range. Peers compare root hashes first, walk down only the mismatched subtrees, and stream the keys covered by differing leaves.',
    example:
      'Suppose one replica owns 667 GB of a primary range (2 TB/node ÷ RF 3). At tree depth d = 10 (2¹⁰ = 1,024 leaves), every leaf covers ~651 MB. If 100 scattered 1 KB keys diverge (100 KB of real difference), ~95 leaves mismatch and repair streams ~62 GB—over 600,000× the actual diff. Raising depth to d = 15 (32,768 leaves, ~1 MB RAM per tree) shrinks each leaf to ~20 MB and cuts transfer by ~30×.',
    catchAtScale:
      'Saving a few megabytes of RAM with a shallow tree depth silently turns routine anti-entropy repair into the cluster’s biggest network consumer, competing with bootstrap traffic and client reads. Production clusters size sub-range trees by target leaf size (tens of MB) and use incremental repair to skip already-synced SSTables.',
  },
  {
    id: 'request-routing',
    category: 'Routing & Cost',
    title: 'Token-aware routing & gossip map staleness',
    tagline: 'How clients skip extra hops—and survive temporary disagreement on who is alive',
    definition:
      'Every key hashes to a position on the token ring (placement mechanics covered in M01). A token-aware client driver caches the ring map learned via gossip and sends each request straight to a replica acting as coordinator, saving a network hop. If the coordinator suspects one replica via phi-accrual, it skips that peer and completes QUORUM on the remaining two while buffering hints (B2).',
    example:
      'A client writes cart:user_42 (tokens map to n4, n5, n6 across AZ-a/b/c). The driver connects directly to n4. If n5 suffers a 10 s GC stall and crosses Φ, n4 routes the QUORUM read/write to n4 and n6 (2 of 3 succeed), masking the stall from the user without moving a single byte of ownership.',
    catchAtScale:
      'Because gossip converges over several seconds, a newly joined node’s token map does not arrive at all coordinators simultaneously. During transitions, coordinators must honor the old and new range owners for writes (and never serve reads from a joining node until its bootstrap streams complete) or clients will read missing data.',
  },
  {
    id: 'capacity-build-buy',
    category: 'Routing & Cost',
    title: 'Per-node capacity sizing & build-vs-buy math',
    tagline: 'Why replace window—not SSD sticker price—caps how much data goes on one host',
    definition:
      'Self-hosted KV fleet sizing is the max of two ceilings: storage nodes (logical TB × RF ÷ usable TB per node at ≤50–60% disk fill) and throughput nodes (peak ops/s × replicas touched per op ÷ safe node capacity). Once sized, compare the all-in bill—instances, cross-AZ replication transfer, and real on-call headcount—against managed KV pricing.',
    example:
      'For 40 TB logical data at RF = 3 (120 TB replicated) on 7.5 TB NVMe hosts kept ≤50% full (3.75 TB usable for compaction and streaming headroom), you need 32 nodes—even if peak traffic only needs 20. At 400 MB/s rebuild, each host recovers in ~2.6 h. Packing 16 TB/node at 85% cuts server count, but stretches rebuilds to 1–2 days and starves compaction. Comparing ~$185k/mo DynamoDB on-demand vs ~$110k/mo self-hosted (including $40k+ engineer floor and $6k cross-AZ traffic) shows why managed + reserved capacity often wins.',
    catchAtScale:
      'Teams underestimate the permanent operational tax: upgrades, repair, capacity lead time (adding nodes days before peaks), and pager rotation. Putting a thin KV Data Abstraction Layer (like Netflix KV DAL) in front of a managed store keeps the migration exit door open without paying the self-hosting tax on day one.',
  },
];

const MECHANISMS = [
  {
    name: 'Failure detector (heartbeat timeout, phi threshold Φ)',
    decides: '“Is node X alive?”',
    aggressive: 'GC pauses and network blips evict healthy nodes; flapping',
    conservative: 'Requests keep going to a dead node; slow failover',
  },
  {
    name: 'Membership change (add / remove / replace)',
    decides: '“Who owns range R?”',
    aggressive: 'Every suspicion moves terabytes',
    conservative: 'A dead node’s ranges stay at RF−1 for days',
  },
  {
    name: 'Gossip (fan-out f, interval I)',
    decides: '“How fast does everyone agree?”',
    aggressive: 'Bandwidth grows with N × f; full-state digests get large',
    conservative: 'Different nodes route by different views for many rounds',
  },
  {
    name: 'Bootstrap / replace streaming (throttle)',
    decides: '“How fast do new bytes land?”',
    aggressive: 'Donor nodes’ client p99 explodes',
    conservative: 'Joining or replacing takes days; capacity arrives too late',
  },
  {
    name: 'Anti-entropy (Merkle tree depth)',
    decides: '“How precisely do we find divergence?”',
    aggressive: 'Tree memory and build cost',
    conservative: 'One divergent key streams a whole coarse leaf (overstreaming)',
  },
];

const NAIVE = [
  {
    claim: '“A node that misses 2 heartbeats is dead.”',
    why: 'A fixed 2-second timeout treats a routine cross-AZ network spike or a 10 s stop-the-world GC pause identically to a hardware crash. Phi-accrual tracks each peer’s actual inter-arrival distribution and outputs a continuous suspicion score Φ instead, turning detection sensitivity into a tunable trade-off rather than a hard-coded guess.',
  },
  {
    claim: '“When we detect a failure, re-replicate immediately.”',
    why: 'Failure detection is probabilistic, while moving terabytes is slow and expensive. If a brief suspicion immediately triggers ownership handoff (instead of simply routing around the node and buffering hints per B2), every false alarm kicks off a multi-TB copy—and doubles the churn when the host wakes up and rejoins. Dynamo-style clusters keep routing changes automatic and ownership evictions explicit and slow.',
  },
  {
    claim: '“The observer is always healthy.”',
    why: 'If the observing node itself stalls on GC or saturates its CPU, every incoming heartbeat looks late when it wakes up. Without local-health awareness (Lifeguard’s self-health multiplier or Cassandra’s local-pause guard), a single sick observer can simultaneously accuse the entire healthy ring.',
  },
  {
    claim: '“We’ll add nodes when we need capacity.”',
    why: 'Unlike stateless app servers, a new KV node cannot serve reads until it streams roughly total data ÷ (N + 1) from existing donors. At 2–16 TB per host and tens of MB/s per stream, capacity arrives hours or days later—and donors pay a streaming I/O tax that hurts client p99 right when you are already overloaded. Even Bigtable, which separates compute from Colossus storage and copies zero bytes on scale-out, documents up to ~20 minutes under load before new nodes help.',
  },
  {
    claim: '“Denser nodes are cheaper.”',
    why: 'Packing 16 TB onto fewer hosts shrinks your monthly VM bill, but your replace window (data per node ÷ rebuild rate) stretches into days where affected ranges sit at RF−1 with zero QUORUM slack. Running disks past 50–60% full also leaves no scratch space for compaction merges or incoming bootstrap streams.',
  },
  {
    claim: '“Gossip is free.”',
    why: 'Push-gossip needs ≈ log₁₊f N + ln N / f rounds to converge, and per-node bandwidth scales with f × N × digest size. On an 8-node cluster that is background noise, but on a 5,000-node ring sending full-state digests it consumes megabytes per second on every host just to agree on cluster membership.',
  },
];

const TRADEOFFS = [
  {
    title: 'Detection speed vs false-positive cost',
    mid: '“Heartbeat every second, timeout 5 s.”',
    signal:
      'Use phi-accrual tuned per link (or SWIM with indirect probes), split cheap suspicion (route around + hint) from expensive eviction (operator action or long multi-observer wait), add local-health awareness so a paused observer can’t accuse peers, and budget total detection time as Φ silence + gossip convergence rounds.',
  },
  {
    title: 'Time-to-capacity vs client p99 during movement',
    mid: '“Add nodes, the system rebalances.”',
    signal:
      'Compute join/replace time directly as bytes ÷ (donors × per-stream throttle), account for donor streaming tax eating into client ops capacity, serialize joins one host at a time for range consistency, use zero-copy SSTable streaming where available, and start scaling days before traffic peaks.',
  },
  {
    title: 'Build vs buy, with numbers',
    mid: '“Build it, we need control” or “DynamoDB, it’s managed.”',
    signal:
      'Model monthly request + storage spend against self-hosted VM count, cross-AZ replication bandwidth, and a realistic on-call rotation; check hard item-size ceilings (400 KB / 1 MB / 512 MB); price the permanent ops burden (membership, bootstrap, repair, upgrades); and put a thin abstraction layer (Netflix KV DAL) in front so the backend stays swappable.',
  },
];

const LENSES = [
  {
    lens: 'FAANG',
    text: 'Request routers, automatic partition movement and per-tenant fairness on shared storage nodes; the control plane matters more than the data structure.',
  },
  {
    lens: 'Data / Infra',
    text: 'Bootstrapping a node streams terabytes; throttle it too low and joining takes days, too high and client p99 suffers.',
  },
  {
    lens: 'SaaS',
    text: 'The right answer is usually “use DynamoDB / Redis / Keyspaces”; the skill is justifying build vs buy with numbers.',
  },
];

function MechanicsGuide() {
  const [category, setCategory] = useState<MechanicCategory>('All');
  const [openIds, setOpenIds] = useState<string[]>(['gossip', 'phi-accrual']);

  const visible = category === 'All' ? MECHANIC_CARDS : MECHANIC_CARDS.filter((c) => c.category === category);
  const allOpen = visible.length > 0 && visible.every((c) => openIds.includes(c.id));

  const toggle = (id: string) => {
    setOpenIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleAll = () => {
    if (allOpen) {
      setOpenIds((prev) => prev.filter((id) => !visible.some((c) => c.id === id)));
    } else {
      setOpenIds((prev) => Array.from(new Set([...prev, ...visible.map((c) => c.id)])));
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          {MECHANIC_CATEGORIES.map((cat) => {
            const active = category === cat;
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
                    : 'border-zinc-800 bg-zinc-900/40 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200',
                )}
              >
                {cat}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          onClick={toggleAll}
          className="text-xs text-zinc-400 underline decoration-zinc-700 underline-offset-4 hover:text-zinc-200"
        >
          {allOpen ? 'Collapse all' : 'Expand all'}
        </button>
      </div>

      <div className="space-y-2">
        {visible.map((card) => {
          const isOpen = openIds.includes(card.id);
          return (
            <div key={card.id} className="rounded-lg border border-zinc-800 bg-zinc-900/40">
              <button
                type="button"
                onClick={() => toggle(card.id)}
                aria-expanded={isOpen}
                className="flex w-full items-start justify-between gap-3 px-3.5 py-2.5 text-left"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-zinc-100">{card.title}</span>
                    <span className="rounded border border-zinc-800 bg-zinc-950/70 px-1.5 py-0.5 text-[10px] text-zinc-400">
                      {card.category}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-zinc-400">{card.tagline}</p>
                </div>
                <span className="mt-0.5 shrink-0 text-zinc-500">
                  {isOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                </span>
              </button>

              {isOpen && (
                <div className="grid gap-3 border-t border-zinc-800/80 px-3.5 py-3 text-xs md:grid-cols-3">
                  <div>
                    <p className="font-medium text-sky-300">Plain-English definition</p>
                    <p className="mt-1 leading-relaxed text-zinc-300">{card.definition}</p>
                  </div>
                  <div>
                    <p className="font-medium text-emerald-300">How it works (concrete example)</p>
                    <p className="mt-1 leading-relaxed text-zinc-300">{card.example}</p>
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
    </div>
  );
}

function CoreTab() {
  return (
    <>
      <Section
        title="Why this exists"
        lede="Operating a distributed KV fleet is a control-plane problem, not a hash-table problem."
      >
        <div className="grid gap-2 md:grid-cols-3">
          {WHY_CARDS.map((card) => (
            <div key={card.label} className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
              <p className={cn('font-medium', card.tone)}>{card.label}</p>
              <p className="mt-1 leading-relaxed text-zinc-300">{card.text}</p>
            </div>
          ))}
        </div>
      </Section>

      <Section
        title="Follow one event: node n9 joining an 8-node ring"
        lede="Trace what actually happens from the moment a new KV node boots until it serves live reads."
      >
        <ol className="grid gap-2 md:grid-cols-4">
          {JOIN_STEPS.map((s) => (
            <li key={s.step} className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
              <div className="flex items-center gap-1.5">
                <span className="font-mono text-[11px] font-medium text-sky-400 tabular-nums">{s.step}</span>
                <span className="font-medium text-zinc-100">{s.title}</span>
              </div>
              <p className="mt-1.5 leading-relaxed text-zinc-400">{s.detail}</p>
            </li>
          ))}
        </ol>
      </Section>

      <Section title="The mental model">
        <Prose>
          <p>
            A distributed KV store is easy to draw: hash the key, store it on RF nodes, read a quorum. It is hard to{' '}
            <strong>operate</strong>, because nodes join, leave, pause and fail all the time. The real design is the{' '}
            <strong>control plane</strong>: who is in the cluster, who is alive, who owns which range, and how bytes move
            when that changes. Every one of those decisions trades <strong>speed of reaction</strong> against{' '}
            <strong>cost of being wrong</strong>.
          </p>
        </Prose>
        <div className="overflow-x-auto rounded-lg border border-zinc-800">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-800 text-zinc-500">
              <tr>
                <th className="px-3 py-2 font-medium">Mechanism</th>
                <th className="px-3 py-2 font-medium">What it decides</th>
                <th className="px-3 py-2 font-medium">Too aggressive</th>
                <th className="px-3 py-2 font-medium">Too conservative</th>
              </tr>
            </thead>
            <tbody>
              {MECHANISMS.map((r) => (
                <tr key={r.name} className="border-b border-zinc-800/60 align-top last:border-0">
                  <td className="px-3 py-2 font-medium text-zinc-100">{r.name}</td>
                  <td className="px-3 py-2 text-zinc-300">{r.decides}</td>
                  <td className="px-3 py-2 text-zinc-300">{r.aggressive}</td>
                  <td className="px-3 py-2 text-zinc-300">{r.conservative}</td>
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
          Scope: membership, failure detection, gossip, and how bytes physically move. W/R/N quorums, hinted handoff,
          sloppy quorums, tombstones and LWW are in B2; placement schemes, vnode balance and hot keys are in M01;
          consensus internals are M15 and compaction internals M13.
        </p>
      </Section>

      <Section
        title="How the mechanics work"
        lede="Filter by subsystem and expand each card for a plain-English definition, a concrete numerical walkthrough, and what breaks at scale."
      >
        <MechanicsGuide />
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
        title="Break it: Gossip Ring Lab"
        lede="Start with the 60-second missions or a preset, then tune one knob at a time and watch false suspicions, time to join, and client p99."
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
        title="Operating a KV fleet across clouds and open source"
        lede="Filter by provider or category, sort by elasticity or ops burden, expand rows for the quirks."
      >
        <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
          <p className="font-medium text-zinc-100">Rule of thumb: choosing a KV architecture</p>
          <ul className="mt-1.5 list-disc space-y-1.5 pl-4 leading-relaxed text-zinc-300">
            <li>
              <strong className="text-zinc-100">Default to managed KV (DynamoDB, Keyspaces, Bigtable, or Valkey/Redis):</strong>{' '}
              Unless steady scale or hard item/latency limits force your hand, let the cloud vendor own{' '}
              <HintTerm
                term="gossip convergence"
                hint="Epidemic peer-to-peer spread of membership updates; takes ~log_{1+f} N + ln N / f rounds and grows in digest bandwidth with N."
              />
              ,{' '}
              <HintTerm
                term="bootstrap streaming"
                hint="Copying terabytes of token ranges from production donor hosts onto a newly joining or replacement node before it can serve reads."
              />
              , and repair—and hide it behind a thin KV abstraction layer so you can migrate later.
            </li>
            <li>
              <strong className="text-zinc-100">Self-host Dynamo-style wide-column (Cassandra / ScyllaDB) at sustained high scale:</strong>{' '}
              Justified when steady millions of ops/s make per-request cloud pricing prohibitive, when you need hybrid on-prem
              rings, and when you have a dedicated storage rotation to manage{' '}
              <HintTerm
                term="phi-accrual"
                hint="Adaptive failure detector that outputs a continuous suspicion score Φ from observed heartbeat arrivals instead of a rigid fixed timeout."
              />{' '}
              tuning, ≤50–60% disk headroom, and{' '}
              <HintTerm
                term="anti-entropy"
                hint="Background replica comparison (typically using Merkle hash trees) that finds and repairs silent drift after outages outlast hint windows."
              />{' '}
              repairs.
            </li>
            <li>
              <strong className="text-zinc-100">Use Raft-backed / transactional KV (FoundationDB, Spanner) when strict consistency beats AP availability:</strong>{' '}
              Pick consensus-backed KV when you need strict-serializable cross-key transactions; keep{' '}
              <span className="font-mono">etcd</span> strictly for small cluster metadata (≤2–8 GB), never application data.
            </li>
          </ul>
        </div>
        <TradeoffMatrix criteria={criteria} options={options} footnote={matrixFootnote} />
      </Section>

      <Section title="AI-systems angle" lede="Where this chapter’s control-plane problems reappear in AI/LLM infrastructure.">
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
      title="Review RFC-088"
      lede={
        <>
          An in-house KV store proposal headed for approval. Click the four sentences a Staff reviewer would block it on
          — watch for traps around{' '}
          <HintTerm
            term="phi-accrual"
            hint="Adaptive suspicion score based on observed heartbeat jitter; prevents a single missed ping or GC stall from evicting a healthy host."
          />{' '}
          failure detection,{' '}
          <HintTerm
            term="token ring"
            hint="Hash space partitioned into token ranges owned by cluster nodes; moving ranges requires streaming terabytes from live donors."
          />{' '}
          capacity &amp; streaming, and{' '}
          <HintTerm
            term="Merkle tree"
            hint="Binary hash tree per token range used by anti-entropy repair; shallow depths create huge leaves and massive overstreaming."
          />{' '}
          <HintTerm
            term="anti-entropy"
            hint="Background replica comparison and repair that reconciles silent key drift across replicas."
          />
          .
        </>
      }
    >
      <DesignDocCritique doc={doc} flaws={flaws} storageKey={`${CHAPTER_ID}-rfc088`} />
    </Section>
  );
}

// ---------------------------------------------------------------------------

function DrillsTab() {
  return (
    <>
      <Section title="Back-of-the-envelope" lede="Answers validate as you type. Accepts 32, 2.6, 185k, $110,220.">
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
