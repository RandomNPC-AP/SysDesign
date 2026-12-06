import { useState, type ReactNode } from 'react';
import { ArrowRight, ChevronDown, ExternalLink } from 'lucide-react';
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
  supplementaryReading,
  type Reading,
} from './data';

export default function PartitioningChapter() {
  return (
    <Tabs
      storageKey="mastery-01-partitioning"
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

const REQUEST_STEPS = [
  {
    step: '1',
    title: 'Client writes user_42',
    detail: 'App sends PUT user_42 to the request router.',
  },
  {
    step: '2',
    title: 'Router hashes → bucket 17',
    detail: 'hash("user_42") % 1024 = 17 (stable forever).',
  },
  {
    step: '3',
    title: 'Partition map → Shard 3',
    detail: 'Cached map looks up bucket 17 → s3.',
  },
  {
    step: '4',
    title: 'Shard 3 persists to disk',
    detail: 'Only s3 takes the write; other shards do zero work.',
  },
];

const SCHEMES = [
  {
    name: 'hash(key) mod N',
    placement: 'Arithmetic over node count',
    buy: 'Trivial routing, uniform spread for uniform keys',
    pay: 'Changing N remaps ≈ 1 − 1/N′ of keys (e.g. ~89% when going 8 → 9)',
  },
  {
    name: 'Key-range',
    placement: 'Sorted boundaries',
    buy: 'Efficient range scans, natural split/merge',
    pay: 'Sequential keys (time, auto-increment) make the last range permanently hot',
  },
  {
    name: 'Consistent hashing (+ vnodes)',
    placement: 'Tokens on a ring',
    buy: 'Adding a node moves ≈ 1/N′ of keys (~11% on 8 → 9)',
    pay: 'Range scans scatter; few tokens = lumpy ownership; one node dying dumps its arcs on neighbours',
  },
  {
    name: 'Fixed logical partitions (P ≫ N)',
    placement: 'hash(key) mod P, directory maps partition → node',
    buy: 'Moves whole partitions, never re-hashes; P chosen once',
    pay: 'P is hard to change later; each partition grows as data grows',
  },
  {
    name: 'Directory / entity-based (tenant, workspace)',
    placement: 'Lookup table',
    buy: 'Co-locates a tenant’s data; transactions stay single-shard',
    pay: 'The whale tenant; the directory itself becomes a critical dependency',
  },
];

const NAIVE = [
  {
    claim: '“Hash mod N, we’ll add nodes later.”',
    why: 'Because the node count N is baked right into the routing formula, changing N scrambles almost every key’s destination. Going 16 → 24 hosts keeps only keys where h mod 16 = h mod 24 (remainders 0–15 out of every 48, i.e. 1/3 of keys), forcing two-thirds of the dataset to move at once. In a cache tier that causes a 67% cold-miss wave slamming the database (stampede mechanics: M03); in a database it’s a massive live rewrite while serving production traffic.',
  },
  {
    claim: '“More shards fix hot spots.”',
    why: 'Adding shards only lowers the average load across the cluster — it never changes the load on a single hot key, because one key still lives on one shard. For example, DynamoDB caps a single partition at ≈1,000 WCU (Write Capacity Units) / 3,000 RCU (Read Capacity Units); its automatic split-for-heat feature can move quiet neighbor keys away to isolate one item, but it can never divide a single item across two partitions.',
  },
  {
    claim: '“Range partition by time, it’s great for scans.”',
    why: 'Because every new timestamp is larger than every previous one, 100% of live writes land on the newest (rightmost) partition. Even if the database auto-splits that hot partition in half, the next second’s timestamps are still larger than the new boundary, so all traffic immediately piles onto the brand-new rightmost partition again (DynamoDB calls this a “line of heat” and declines to split it).',
  },
  {
    claim: '“Shard by tenant, done.”',
    why: 'B2B customer sizes follow a power law: most tenants are tiny, while one enterprise “whale” can easily generate 30% of all traffic. Once that whale outgrows a single database box, splitting the tenant across two shards breaks the exact reason you sharded by tenant_id in the first place — keeping every join and transaction for a customer inside one shard.',
  },
  {
    claim: '“Add a global secondary index for the other access pattern.”',
    why: 'A global secondary index (GSI) is not free metadata — it is a second, separately partitioned table keyed by the indexed column and updated asynchronously. If that column has low cardinality or heavy skew (like status, country, or a celebrity creator_id), the GSI becomes its own hot partition, reads can be stale, and in stores like DynamoDB a throttled GSI back-pressures (slows down or rejects) writes to the main table too.',
  },
  {
    claim: '“Consistent hashing is balanced.”',
    why: 'Only if you add virtual nodes (vnodes). With just one random token per physical server on the ring, random gaps make ownership lumpy (roughly ln N times uneven — the unluckiest node easily owns 2–3× more keyspace than average), and if a server crashes, 100% of its traffic dumps onto its single clockwise neighbor, suddenly doubling that neighbor’s load.',
  },
];

const TRADEOFFS = [
  {
    title: 'Scan locality vs. load uniformity',
    body: 'Range keys keep adjacent items together on disk so ordered scans (“last hour of events”) touch one shard, but sequential writes pile onto the newest tail. Hashed keys spread traffic evenly, but any range query has to ask every shard and merge the answers (N-way scatter-gather).',
    signal:
      'Use composite keys (hash(entity) + time) so load is uniform across entities while staying sorted within one entity — and explicitly name which secondary query pays the scatter-gather fan-out.',
  },
  {
    title: 'Rebalance blast radius vs. operational simplicity',
    body: 'Every resizing strategy trades off how many terabytes move, how many live shards get pulled into copying data (consuming CPU/IO from user traffic), and how long routers hold a stale shard map that misroutes requests to the old owner.',
    signal:
      '“Pick fixed logical partitions ≫ physical nodes up front (Notion: 480 logical over 32 physical), throttle migration bandwidth against live p99 latency, and treat the routing map as versioned config.”',
  },
  {
    title: 'Hot-key mitigation vs. read/write amplification',
    body: 'Splitting a hot partition stops working once one key alone exceeds a shard. Write-salting appends a suffix (0..k−1) to divide hot writes across k shards, but forces readers to fetch and combine all k sub-keys. Sub-partitioning a whale tenant breaks tenant-local transactions.',
    signal:
      'Detect hot keys continuously on the router (sampled top-k), apply mitigation only to flagged hot keys rather than globally, and use write-salting for write-hot keys vs. caching/replicas (M03/B2) for read-hot keys.',
  },
];

const LENSES = [
  {
    lens: 'FAANG',
    text: 'A celebrity key at 1M QPS pins one shard regardless of cluster size. The fix is per-key salting/splitting, caching, and adaptive capacity — not “add more shards”.',
  },
  {
    lens: 'Data / Infra',
    text: 'Time-range keys make “now” the permanent hot partition, and global secondary indexes are their own separately partitioned (potentially hot, async) table.',
  },
  {
    lens: 'SaaS',
    text: 'Shard by tenant_id and the whale tenant outgrows its shard; vertical scaling (a bigger Postgres box) plus read replicas often beats sharding below a few TB.',
  },
];

// ---------------------------------------------------------------------------
// Plain-English mechanics unpacker

type MechanicGroup = 'placement' | 'concepts';

interface MechanicItem {
  id: string;
  group: MechanicGroup;
  title: string;
  badge: string;
  definition: string;
  walkthrough: ReactNode;
  catchText: string;
}

const MECHANICS: MechanicItem[] = [
  {
    id: 'mod-n',
    group: 'placement',
    title: 'hash(key) mod N',
    badge: 'Placement scheme',
    definition:
      'Run the key through a fast hash function to get a big integer, then take the remainder divided by the number of servers N to pick which shard owns it.',
    walkthrough: (
      <>
        Suppose you have <code className="font-mono text-zinc-200">N = 4</code> shards (
        <code className="font-mono text-zinc-200">s1..s4</code>, indexed 0–3) and key{' '}
        <code className="font-mono text-zinc-200">user_42</code> hashes to{' '}
        <code className="font-mono text-zinc-200">17</code>. Since{' '}
        <code className="font-mono text-zinc-200">17 % 4 = 1</code>, the request routes to{' '}
        <code className="font-mono text-zinc-200">s2</code>. Now add one server (
        <code className="font-mono text-zinc-200">N = 5</code>):{' '}
        <code className="font-mono text-zinc-200">17 % 5 = 2</code>, so{' '}
        <code className="font-mono text-zinc-200">user_42</code> suddenly belongs to{' '}
        <code className="font-mono text-zinc-200">s3</code>. Across 1M keys going{' '}
        <code className="font-mono text-zinc-200">4 → 5</code>, ~80% of keys change owners (and{' '}
        <code className="font-mono text-zinc-200">8 → 9</code> moves ~89%).
      </>
    ),
    catchText:
      'Every time you add or remove even one server, almost the entire dataset remaps — causing a massive cache-miss storm in a cache tier or an all-nodes data migration in a database.',
  },
  {
    id: 'key-range',
    group: 'placement',
    title: 'Key-range partitioning',
    badge: 'Placement scheme',
    definition:
      'Keep keys sorted in order (alphabetically or numerically) and divide the sorted keyspace into contiguous chunks, assigning each range to a shard.',
    walkthrough: (
      <>
        Split keys alphabetically across 4 shards: <code className="font-mono text-zinc-200">s1</code> owns{' '}
        <code className="font-mono text-zinc-200">A–F</code>, <code className="font-mono text-zinc-200">s2</code> owns{' '}
        <code className="font-mono text-zinc-200">G–M</code>, <code className="font-mono text-zinc-200">s3</code> owns{' '}
        <code className="font-mono text-zinc-200">N–S</code>, and <code className="font-mono text-zinc-200">s4</code>{' '}
        owns <code className="font-mono text-zinc-200">T–Z</code>. A query for{' '}
        <code className="font-mono text-zinc-200">orders_2026</code> jumps straight to{' '}
        <code className="font-mono text-zinc-200">s3</code>, and scanning everything from{' '}
        <code className="font-mono text-zinc-200">N</code> to <code className="font-mono text-zinc-200">P</code> reads
        only <code className="font-mono text-zinc-200">s3</code> sequentially. When{' '}
        <code className="font-mono text-zinc-200">s3</code> fills up, the database splits it into{' '}
        <code className="font-mono text-zinc-200">N–P</code> and <code className="font-mono text-zinc-200">Q–S</code>{' '}
        and hands one half to a new node.
      </>
    ),
    catchText:
      'Monotonic keys (like timestamps 2026-12-05T14:01, 14:02 or auto-increment IDs) always sort highest, so 100% of live writes hammer the single rightmost shard (“line of heat”), and auto-splitting can’t spread them.',
  },
  {
    id: 'consistent-hashing',
    group: 'placement',
    title: 'Consistent hashing (+ virtual nodes)',
    badge: 'Placement scheme',
    definition:
      'Arrange the hash space as a circle (ring) and place both servers and keys onto it; each key belongs to the first server you hit walking clockwise. Virtual nodes (vnodes) give each physical server many random spots on the ring to keep slice sizes even.',
    walkthrough: (
      <>
        Picture a clock face from <code className="font-mono text-zinc-200">0</code> to{' '}
        <code className="font-mono text-zinc-200">359</code> with <code className="font-mono text-zinc-200">s1</code>{' '}
        at <code className="font-mono text-zinc-200">90</code>, <code className="font-mono text-zinc-200">s2</code> at{' '}
        <code className="font-mono text-zinc-200">180</code>, <code className="font-mono text-zinc-200">s3</code> at{' '}
        <code className="font-mono text-zinc-200">270</code>, and <code className="font-mono text-zinc-200">s4</code>{' '}
        at <code className="font-mono text-zinc-200">360</code>. Key{' '}
        <code className="font-mono text-zinc-200">user_42</code> hashes to{' '}
        <code className="font-mono text-zinc-200">140</code>, so walking clockwise lands on{' '}
        <code className="font-mono text-zinc-200">s2</code> (<code className="font-mono text-zinc-200">180</code>). Add{' '}
        <code className="font-mono text-zinc-200">s5</code> at <code className="font-mono text-zinc-200">150</code>:
        only keys in <code className="font-mono text-zinc-200">90–150</code> move from{' '}
        <code className="font-mono text-zinc-200">s2</code> to <code className="font-mono text-zinc-200">s5</code> (~1/N′
        of keys instead of almost all of them). Giving each server{' '}
        <code className="font-mono text-zinc-200">V = 128</code> random tokens smooths out uneven gaps and spreads a
        crashed server’s load across many survivors.
      </>
    ),
    catchText:
      'Hashing destroys sort order (so range queries fan out to every shard). And with low vnodes (e.g. V = 1), random gaps leave ownership lumpy and killing one server dumps its entire arc onto one neighbor.',
  },
  {
    id: 'fixed-partitions',
    group: 'placement',
    title: 'Fixed logical partitions (P ≫ N)',
    badge: 'Placement scheme',
    definition:
      'Decouple hashing from physical hardware by creating a large fixed number of logical buckets P up front (much bigger than your server count N), then keeping a small lookup table that maps each bucket to a physical server.',
    walkthrough: (
      <>
        Pick <code className="font-mono text-zinc-200">P = 1,024</code> buckets up front (Redis Cluster uses{' '}
        <code className="font-mono text-zinc-200">16,384</code> slots; Notion used{' '}
        <code className="font-mono text-zinc-200">480</code>) across{' '}
        <code className="font-mono text-zinc-200">N = 4</code> servers (256 buckets each). Routing{' '}
        <code className="font-mono text-zinc-200">user_42</code> takes two steps: (1){' '}
        <code className="font-mono text-zinc-200">hash("user_42") % 1024 = 319</code> (bucket #319 forever), and (2)
        look up bucket #319 in the partition map → <code className="font-mono text-zinc-200">s2</code>. When you add{' '}
        <code className="font-mono text-zinc-200">s5</code>, you never re-hash keys — you just copy ~51 whole buckets
        from each existing node to <code className="font-mono text-zinc-200">s5</code> and bump the map epoch.
      </>
    ),
    catchText:
      'You choose P once and changing it later is painful. Pick P too small and individual partitions swell to multi-TB monsters that take hours to migrate; pick P too large and per-partition overhead (memory, heartbeats, open files) hurts performance.',
  },
  {
    id: 'directory-sharding',
    group: 'placement',
    title: 'Directory / entity-based sharding (tenant_id)',
    badge: 'Placement scheme',
    definition:
      'Store an explicit lookup table mapping a high-level entity (like a customer’s tenant_id or workspace_id) to a specific shard so all of that entity’s tables live together.',
    walkthrough: (
      <>
        A routing directory records <code className="font-mono text-zinc-200">tenant_acme → s1</code>,{' '}
        <code className="font-mono text-zinc-200">tenant_globex → s2</code>, and{' '}
        <code className="font-mono text-zinc-200">tenant_tiny → s2</code>. Every row for{' '}
        <code className="font-mono text-zinc-200">tenant_acme</code> — users, projects, invoices — lands on{' '}
        <code className="font-mono text-zinc-200">s1</code>, so SQL joins and ACID transactions stay local on one
        database without distributed two-phase commit.
      </>
    ),
    catchText:
      'Tenant sizes follow a power law. When one “whale” tenant hits 30% of cluster traffic, it outgrows a single server — and splitting it across two shards breaks single-shard transactions. Meanwhile, the directory itself becomes a tier-0 dependency on every request.',
  },
  {
    id: 'zipf-skew',
    group: 'concepts',
    title: 'Key skew (Zipf distribution) & hot keys',
    badge: 'Traffic mechanics',
    definition:
      'Real traffic is almost never uniform — popularity follows a Zipf (power-law) curve where a tiny handful of keys get a massive share of requests. The exponent Zipf s controls how steep that cliff is.',
    walkthrough: (
      <>
        Under Zipf, key rank <code className="font-mono text-zinc-200">r</code> gets traffic proportional to{' '}
        <code className="font-mono text-zinc-200">1 / r^s</code>. At <code className="font-mono text-zinc-200">s = 0.00</code>,
        all 1M keys get identical traffic. At <code className="font-mono text-zinc-200">s = 0.80</code> (typical web
        workload), the top few dozen keys pull a heavy share. At{' '}
        <code className="font-mono text-zinc-200">s = 1.20</code> (celebrity spike) and 160k ops/s, the #1 key alone
        can demand &gt;30k ops/s — blowing past a 25k ops/s shard ceiling even if the other 11 shards sit mostly idle.
      </>
    ),
    catchText:
      'A partitioned system is only as fast as its hottest shard, not its average one. Adding more shards lowers the mean load, but never reduces the load of one celebrity key.',
  },
  {
    id: 'split-vs-salt',
    group: 'concepts',
    title: 'Hot-key mitigations: Split-for-heat vs. Write salting',
    badge: 'Mitigation',
    definition:
      'Two ways to cool an overloaded shard: Split-for-heat moves quieter neighbor keys off the hot shard, while Write salting deliberately duplicates a single hot key into k sub-keys across multiple shards.',
    walkthrough: (
      <>
        Suppose <code className="font-mono text-zinc-200">s3</code> is at 35k ops/s because{' '}
        <code className="font-mono text-zinc-200">post_991</code> gets 30k ops/s and 10,000 quiet posts share the other
        5k. <strong>Split-for-heat</strong> moves the quiet posts away, dropping{' '}
        <code className="font-mono text-zinc-200">s3</code> to 30k — still over a 25k ceiling because one key can’t be
        split further. <strong>Write salting</strong> (with <code className="font-mono text-zinc-200">k = 8</code>)
        appends a random or hashed suffix (<code className="font-mono text-zinc-200">post_991#0</code> …{' '}
        <code className="font-mono text-zinc-200">post_991#7</code>), spreading writes across shards down to{' '}
        <code className="font-mono text-zinc-200">30k / 8 = 3.75k/s</code> per sub-key.
      </>
    ),
    catchText:
      'Salting trades write relief for read amplification: to read the total count for post_991, the caller now has to fetch all k sub-keys and sum them. That’s why you only salt flagged hot keys and serve their reads from cache or async rollups.',
  },
  {
    id: 'secondary-indexes',
    group: 'concepts',
    title: 'Local vs. Global secondary indexes',
    badge: 'Querying',
    definition:
      'When you need to query by a column other than the shard key (e.g. find orders by merchant_id when sharded by customer_id), you choose between keeping a local index on every shard or maintaining a separate global index table.',
    walkthrough: (
      <>
        <strong>Local index:</strong> each of <code className="font-mono text-zinc-200">N = 64</code> shards indexes
        only its own rows. Writes touch 1 shard (fast), but querying{' '}
        <code className="font-mono text-zinc-200">merchant_7</code> fans out to all 64 shards (scatter-gather). Even if
        every shard is fast 99% of the time, the odds that at least one shard hits its slow p99 tail is{' '}
        <code className="font-mono text-zinc-200">1 − 0.99^64 ≈ 47%</code>. <strong>Global index:</strong> a separate
        partitioned table keyed by <code className="font-mono text-zinc-200">merchant_id</code> lets reads hit just 1
        index partition, updated asynchronously on every write.
      </>
    ),
    catchText:
      'A global index is just another partitioned table. A huge merchant (or low-cardinality column like status) creates a hot partition in the index, reads can lag behind writes, and in DynamoDB a throttled GSI can back-pressure writes to the base table.',
  },
  {
    id: 'rebalance-stale-map',
    group: 'concepts',
    title: 'Rebalancing, migration tax & stale routing maps',
    badge: 'Operations',
    definition:
      'Moving data after adding or removing shards isn’t free: streaming gigabytes consumes CPU/IO from live traffic (migration tax), and routers take seconds to learn the new shard map (causing temporary redirects).',
    walkthrough: (
      <>
        Add <code className="font-mono text-zinc-200">s9</code> to an 8-shard cluster holding 4 TB under consistent
        hashing: roughly <code className="font-mono text-zinc-200">1/9 ≈ 444 GB</code> must copy over the network. At a
        200 MB/s throttle, that takes ~37 minutes. During those 37 minutes, participating shards lose ~10% of their
        capacity to background disk/network copying. Meanwhile, if routers refresh their cached partition map every{' '}
        <code className="font-mono text-zinc-200">5 s</code>, ~11% of live traffic briefly hits the old owner and
        triggers a redirect (like Redis <code className="font-mono text-zinc-200">MOVED/ASK</code>).
      </>
    ),
    catchText:
      'Set the migration throttle too high and the copy pushes live p99 latency into saturation; set it too low and the cluster runs unbalanced or degraded for hours or days.',
  },
  {
    id: 'bounded-loads',
    group: 'concepts',
    title: 'Consistent hashing with bounded loads',
    badge: 'Cache / stateless',
    definition:
      'An extension to consistent hashing that caps every server at c × average cluster load (e.g. c = 1.25) and forwards overflow requests clockwise to the next non-full node on the ring.',
    walkthrough: (
      <>
        Suppose average load across 8 cache servers is <code className="font-mono text-zinc-200">10k/s</code> and you
        set <code className="font-mono text-zinc-200">c = 1.25</code> (cap ={' '}
        <code className="font-mono text-zinc-200">12.5k/s</code>). When a hot video segment or shared LLM system prompt
        pushes <code className="font-mono text-zinc-200">s2</code> to 12.5k/s, the router skips{' '}
        <code className="font-mono text-zinc-200">s2</code> and sends extra requests clockwise to{' '}
        <code className="font-mono text-zinc-200">s3</code>, preserving most cache affinity while preventing overload.
      </>
    ),
    catchText:
      'Only works for caches or stateless inference tiers where any server can compute or fetch any key on a miss. A stateful database can’t arbitrarily reroute writes to s3 without migrating the row first, or replicas diverge.',
  },
];

function MechanicsUnpacker() {
  const [filter, setFilter] = useState<'placement' | 'concepts' | 'all'>('placement');
  const [openIds, setOpenIds] = useState<string[]>(['mod-n', 'zipf-skew']);

  const visible = filter === 'all' ? MECHANICS : MECHANICS.filter((m) => m.group === filter);
  const allVisibleOpen = visible.every((m) => openIds.includes(m.id));

  const toggle = (id: string) => {
    setOpenIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleAllVisible = () => {
    const visibleIds = visible.map((m) => m.id);
    if (allVisibleOpen) {
      setOpenIds((prev) => prev.filter((id) => !visibleIds.includes(id)));
    } else {
      setOpenIds((prev) => [...new Set([...prev, ...visibleIds])]);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Mechanics categories">
          {(
            [
              { id: 'placement', label: 'Placement schemes (5)' },
              { id: 'concepts', label: 'Skew, hot keys & indexes (5)' },
              { id: 'all', label: 'All (10)' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={filter === tab.id}
              onClick={() => setFilter(tab.id)}
              className={cn(
                'rounded-md border px-2.5 py-1 text-xs transition-colors',
                filter === tab.id
                  ? 'border-sky-500/60 bg-sky-500/10 text-sky-300'
                  : 'border-zinc-800 bg-zinc-900/40 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200',
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={toggleAllVisible}
          className="text-xs text-zinc-400 underline decoration-zinc-700 underline-offset-2 hover:text-zinc-200"
        >
          {allVisibleOpen ? 'Collapse all' : 'Expand all'}
        </button>
      </div>

      <div className="space-y-2">
        {visible.map((item) => {
          const open = openIds.includes(item.id);
          return (
            <div key={item.id} className="rounded-lg border border-zinc-800 bg-zinc-900/40">
              <button
                type="button"
                aria-expanded={open}
                onClick={() => toggle(item.id)}
                className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium text-zinc-100">{item.title}</span>
                  <span className="rounded border border-zinc-800 bg-zinc-950/60 px-1.5 py-0.5 text-[10px] text-zinc-400">
                    {item.badge}
                  </span>
                </div>
                <ChevronDown
                  className={cn(
                    'size-3.5 shrink-0 text-zinc-500 transition-transform',
                    open && 'rotate-180 text-zinc-300',
                  )}
                />
              </button>

              {open && (
                <div className="space-y-2.5 border-t border-zinc-800/80 px-3.5 py-3 text-xs leading-relaxed">
                  <div>
                    <p className="text-[11px] font-medium text-zinc-400">Plain-English definition</p>
                    <p className="mt-0.5 text-zinc-300">{item.definition}</p>
                  </div>
                  <div className="rounded-md border border-zinc-800/80 bg-zinc-950/50 px-3 py-2">
                    <p className="text-[11px] font-medium text-sky-300">How it works (concrete example)</p>
                    <p className="mt-0.5 text-zinc-300">{item.walkthrough}</p>
                  </div>
                  <div className="rounded-md border border-amber-500/20 bg-amber-500/5 px-3 py-2">
                    <p className="text-[11px] font-medium text-amber-300">The catch at scale</p>
                    <p className="mt-0.5 text-zinc-300">{item.catchText}</p>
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

// ---------------------------------------------------------------------------

function CoreTab() {
  return (
    <>
      <Section title="Why this exists">
        <div className="grid gap-2 rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs md:grid-cols-3 md:gap-4">
          <div>
            <p className="font-medium text-rose-300">The wall</p>
            <p className="mt-1 leading-relaxed text-zinc-300">
              One database server eventually hits a disk, RAM, or write ceiling (roughly{' '}
              <span className="font-mono text-zinc-200">10k–25k</span> writes/s). Read replicas scale reads, but every
              replica still replays 100% of writes, leaving the single primary as a hard bottleneck.
            </p>
          </div>
          <div className="border-t border-zinc-800/80 pt-2 md:border-t-0 md:border-l md:pt-0 md:pl-4">
            <p className="font-medium text-emerald-300">The fix</p>
            <p className="mt-1 leading-relaxed text-zinc-300">
              <strong className="text-zinc-100">Partitioning (sharding)</strong> splits data across independent servers
              so each owns a slice of keys and writes. <strong className="text-zinc-100">Rebalancing</strong> safely
              moves partitions onto new servers as traffic grows without taking the database offline.
            </p>
          </div>
          <div className="border-t border-zinc-800/80 pt-2 md:border-t-0 md:border-l md:pt-0 md:pl-4">
            <p className="font-medium text-amber-300">When not to use it</p>
            <p className="mt-1 leading-relaxed text-zinc-300">
              Skip sharding below a few TB or <span className="font-mono text-zinc-200">~20k</span> writes/s. Vertical
              scaling (a bigger box), read replicas, indexing, and archiving cold data cost far less than giving up
              single-node joins, foreign keys, and simple ACID transactions.
            </p>
          </div>
        </div>

        <div className="rounded-lg border border-zinc-800 bg-zinc-950/50 p-3">
          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-xs font-medium text-zinc-200">Follow one request</p>
            <span className="font-mono text-[11px] text-zinc-500">
              End-to-end write path · fixed partitions (P = 1,024)
            </span>
          </div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {REQUEST_STEPS.map((s, idx) => (
              <div
                key={s.step}
                className="flex flex-col justify-between rounded-md border border-zinc-800 bg-zinc-900/40 px-2.5 py-2 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-zinc-100">
                    <span className="mr-1.5 font-mono text-sky-400">{s.step}.</span>
                    {s.title}
                  </span>
                  {idx < REQUEST_STEPS.length - 1 && (
                    <ArrowRight className="hidden size-3.5 shrink-0 text-zinc-500 opacity-70 lg:block" />
                  )}
                </div>
                <p className="mt-1 font-mono text-[11px] leading-snug text-zinc-400">{s.detail}</p>
              </div>
            ))}
          </div>
        </div>
      </Section>

      <Section title="The mental model">
        <Prose>
          <p>
            Partitioning (also called sharding) answers two questions for every request:{' '}
            <strong>which partition owns this key</strong> (the placement function) and{' '}
            <strong>which machine currently hosts that partition</strong> (the routing map). Get the first wrong and
            load is skewed forever. Get the second wrong and every capacity change turns into a mass data migration. A
            partitioned system is only as fast as its <strong>hottest partition</strong>, not its average one, and the
            smallest thing you can move or split is <strong>one key</strong>.
          </p>
        </Prose>
        <div className="overflow-x-auto rounded-lg border border-zinc-800">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-800 text-zinc-500">
              <tr>
                <th className="px-3 py-2 font-medium">Scheme</th>
                <th className="px-3 py-2 font-medium">Placement</th>
                <th className="px-3 py-2 font-medium">Buys you</th>
                <th className="px-3 py-2 font-medium">Costs you</th>
              </tr>
            </thead>
            <tbody>
              {SCHEMES.map((r) => (
                <tr key={r.name} className="border-b border-zinc-800/60 align-top last:border-0">
                  <td className="px-3 py-2 font-medium text-zinc-100">{r.name}</td>
                  <td className="px-3 py-2 text-zinc-300">{r.placement}</td>
                  <td className="px-3 py-2 text-emerald-300/90">{r.buy}</td>
                  <td className="px-3 py-2 text-zinc-300">{r.pay}</td>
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
          Scope: how load and data spread across partitions. How copies are kept (replica counts, quorums, failover, “a
          hot key is hot on every replica”) is in B1/B2; cache stampedes are M03; membership and gossip are M02.
        </p>
      </Section>

      <Section
        title="How the mechanics work"
        lede="Expand any placement scheme or core concept below for a plain-English walkthrough with tiny concrete key examples before reading the failure modes and running the lab."
      >
        <MechanicsUnpacker />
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
              <p className="mt-1 leading-relaxed text-zinc-400">{t.body}</p>
              <p className="mt-2 leading-relaxed text-zinc-300">
                <span className="text-violet-300">Senior signal: </span>
                {t.signal}
              </p>
            </div>
          ))}
        </div>
      </Section>

      <Section
        title="Break it: Shard Ring Lab"
        lede="Start with a guided mission or preset, then change one control and watch max/mean load and keys moved. Try Consistent hash with V = 1 in Advanced and kill a shard to watch its whole arc land on one successor."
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
        title="Partitioning across clouds and open source"
        lede="Filter by provider or category, sort by resharding or ops burden, expand rows for the quirks."
      >
        <div className="rounded-md border border-zinc-800 bg-zinc-900/40 px-3 py-2.5 text-xs">
          <p className="mb-1.5 font-medium text-zinc-200">Rule of thumb</p>
          <ul className="space-y-1 text-zinc-400">
            <li>
              <strong className="text-zinc-200">Need ordered range scans?</strong> →{' '}
              <span className="text-sky-300">Key-range</span> (Spanner, Bigtable, CockroachDB), but avoid raw leading
              timestamps to prevent{' '}
              <HintTerm
                label="hot-spotting"
                hint="All writes piling onto a single shard or split because sequential or skewed keys land in the same bucket."
              />
              .
            </li>
            <li>
              <strong className="text-zinc-200">Need even write spread &amp; safe resizing?</strong> →{' '}
              <span className="text-sky-300">Hash + Fixed partitions</span> (Redis Cluster, Citus, Notion’s pattern),
              accepting{' '}
              <HintTerm
                label="scatter-gather"
                hint="A query that fans out to every shard and merges partial answers, multiplying network work and tail latency."
              />{' '}
              for range queries.
            </li>
            <li>
              <strong className="text-zinc-200">Under a few TB and &lt;20k writes/s?</strong> →{' '}
              <span className="text-emerald-300">Don’t shard yet</span> — vertical scaling and read replicas avoid
              cross-shard joins and{' '}
              <HintTerm
                label="p99 tail latency"
                hint="Response time of the slowest 1% of requests. Fanning out to N shards makes hitting at least one slow shard far more likely."
              />{' '}
              amplification.
            </li>
          </ul>
        </div>
        <TradeoffMatrix criteria={criteria} options={options} footnote={matrixFootnote} />
      </Section>

      <Section title="AI-systems angle" lede="Where this chapter’s concepts reappear in AI/LLM infrastructure.">
        <div className="overflow-x-auto rounded-lg border border-zinc-800">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-800 text-zinc-500">
              <tr>
                <th className="px-3 py-2 font-medium">Concept</th>
                <th className="px-3 py-2 font-medium">Where it shows up</th>
                <th className="px-3 py-2 font-medium">Senior-level gotcha</th>
              </tr>
            </thead>
            <tbody>
              {aiRows.map((r) => (
                <tr key={r.concept} className="border-b border-zinc-800/60 align-top last:border-0">
                  <td className="px-3 py-2 font-medium text-zinc-100">{r.concept}</td>
                  <td className="px-3 py-2 leading-relaxed text-zinc-300">{r.where}</td>
                  <td className="px-3 py-2 leading-relaxed text-zinc-400">{r.gotcha}</td>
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
      title="Review RFC-217"
      lede={
        <>
          A sharding proposal headed for approval. Find the four sentences a Staff reviewer would block it on — watch
          for{' '}
          <HintTerm
            label="hot-spotting"
            hint="Writes or row locks concentrating on one key or the newest time-range split instead of spreading across shards."
          />
          ,{' '}
          <HintTerm
            label="rebalance blast radius"
            hint="How much data must move at once when adding shards (e.g. mod-N remapping most keys during live traffic)."
          />
          , and{' '}
          <HintTerm
            label="async index lag"
            hint="Delay between a base-table commit and a global secondary index updating — risky for billing or payouts."
          />
          .
        </>
      }
    >
      <DesignDocCritique doc={doc} flaws={flaws} storageKey="mastery-01-partitioning-rfc217" />
    </Section>
  );
}

// ---------------------------------------------------------------------------

function DrillsTab() {
  return (
    <>
      <Section title="Back-of-the-envelope" lede="Answers validate as you type. Accepts 12, 1.2e1, 11.5, 45.">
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
        <ul>
          <ReadingCard reading={supplementaryReading} />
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
