import { useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  ShieldCheck,
} from 'lucide-react';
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

export default function CachingChapter() {
  return (
    <Tabs
      storageKey="mastery-03-caching"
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

const WHY_CARDS = [
  {
    id: 'wall',
    title: 'The wall',
    tone: 'text-rose-300',
    icon: AlertTriangle,
    body: 'Databases hit read QPS and latency ceilings far earlier than stateless app fleets. Once you shrink DB replicas assuming a 98% hit ratio, the cache becomes load-bearing: a single node flush or synchronized expiry cliff turns a tiny miss trickle into a 10–50× DB meltdown.',
  },
  {
    id: 'fix',
    title: 'The fix',
    tone: 'text-emerald-300',
    icon: ShieldCheck,
    body: 'Serve hot reads from RAM in ~1 ms, collapse concurrent misses with single-flight or global leases, spread expirations with TTL jitter, and drive invalidations from the DB change stream with version checks so slow fills cannot overwrite newer writes.',
  },
  {
    id: 'skip',
    title: 'When not to use it',
    tone: 'text-amber-300',
    icon: Ban,
    body: 'Skip caching for unique, write-heavy, or scan-heavy keys where entries expire before a second read. Never trust cached values for strict financial invariants like checkout prices or inventory counts where a stale read corrupts money or state.',
  },
] as const;

const REQUEST_STEPS = [
  {
    step: '01',
    title: 'Miss after TTL expiry',
    body: (
      <>
        <code className="font-mono text-sky-300">GET item_42</code> arrives right after TTL expires. Cache returns a
        miss plus a short-lived lease token to the first caller.
      </>
    ),
  },
  {
    step: '02',
    title: 'Coalesce the herd',
    body: (
      <>
        <span className="font-mono tabular-nums">500</span> more callers ask for{' '}
        <code className="font-mono text-zinc-200">item_42</code> during the fetch. Single-flight holds them in-process
        (or a global lease has them back off and poll). Only <strong className="text-zinc-100">1</strong> caller
        proceeds.
      </>
    ),
  },
  {
    step: '03',
    title: 'Single DB fetch',
    body: (
      <>
        The lone winner runs one <code className="font-mono text-zinc-200">SELECT price, version</code> on Postgres,
        keeping DB load flat instead of firing <span className="font-mono tabular-nums">501</span> identical queries.
      </>
    ),
  },
  {
    step: '04',
    title: 'Versioned refill + jitter',
    body: (
      <>
        Cache writes the row with a jittered TTL (<span className="font-mono tabular-nums">300 s ± 15%</span>) only if
        the lease token is valid and <code className="font-mono text-zinc-200">version &gt; cached</code>. Waiting
        callers share the fresh row.
      </>
    ),
  },
] as const;

const PATTERNS = [
  {
    name: 'Cache-aside (lazy)',
    read: 'App reads cache, on miss reads DB and fills',
    write: 'App writes DB, then deletes (or sets) the key',
    buy: 'Only hot data cached; cache down ≠ writes down',
    pay: 'Set-after-delete race; every code path must invalidate',
  },
  {
    name: 'Read-through',
    read: 'Cache library/proxy loads from DB on miss',
    write: 'Usually paired with write-through or delete',
    buy: 'Single place for coalescing and negative caching',
    pay: 'Library owns DB access; harder to vary per query',
  },
  {
    name: 'Write-through',
    read: 'As read-through',
    write: 'Write goes through the cache to the DB synchronously',
    buy: 'Cache never older than the last write through it',
    pay: 'Write latency += cache; writes that bypass it (bulk jobs, other services) still stale',
  },
  {
    name: 'Write-behind (write-back)',
    read: 'As read-through',
    write: 'Cache acks, flushes to DB asynchronously',
    buy: 'Absorbs write bursts, coalesces counters',
    pay: 'Acked writes lost if the cache node dies before flush; DB is no longer the source of truth',
  },
  {
    name: 'Refresh-ahead / stale-while-revalidate',
    read: 'Serve the cached value past soft TTL while one request refreshes it',
    write: 'n/a',
    buy: 'Hot keys never block on a miss',
    pay: 'Serves bounded-stale data by design; needs a hard TTL backstop',
  },
];

type MechanicCategory = 'Patterns' | 'Stampedes' | 'Hot keys' | 'Consistency';

interface MechanicCard {
  id: string;
  title: string;
  category: MechanicCategory;
  teaser: string;
  definition: ReactNode;
  example: ReactNode;
  catchAtScale: ReactNode;
}

const MECHANIC_CATEGORIES: readonly ('All' | MechanicCategory)[] = [
  'All',
  'Patterns',
  'Stampedes',
  'Hot keys',
  'Consistency',
];

const MECHANICS: MechanicCard[] = [
  {
    id: 'access-patterns',
    title: 'Cache-aside vs. Read-through vs. Write-through vs. Write-behind vs. Refresh-ahead',
    category: 'Patterns',
    teaser: 'Who talks to the DB on reads and writes—and what breaks when a second service bypasses the cache.',
    definition: (
      <>
        These five patterns decide whether your app code or the cache layer owns DB fetches and writes. In{' '}
        <strong className="text-zinc-100">cache-aside</strong>, your service checks the cache, queries the DB on a miss,
        and writes back; in <strong className="text-zinc-100">read-through</strong> and{' '}
        <strong className="text-zinc-100">write-through</strong>, a cache proxy sits inline so the app only talks to the
        cache. <strong className="text-zinc-100">Write-behind</strong> acks writes in RAM and flushes batches to the DB
        later, while <strong className="text-zinc-100">refresh-ahead</strong> reloads hot entries right before expiry so
        callers never wait on a miss.
      </>
    ),
    example: (
      <>
        Updating <code className="font-mono text-zinc-200">price:item_42</code> to{' '}
        <span className="font-mono tabular-nums">$80</span>: cache-aside commits{' '}
        <span className="font-mono tabular-nums">$80</span> to Postgres then runs{' '}
        <code className="font-mono text-zinc-200">DEL price:item_42</code> (next reader fills). Write-through sends the
        write to a proxy (like DAX), which updates cache and DB together before returning. Write-behind buffers{' '}
        <span className="font-mono tabular-nums">500</span> view-counter increments in Redis and flushes one{' '}
        <code className="font-mono text-zinc-200">UPDATE</code> every second. Refresh-ahead sees{' '}
        <code className="font-mono text-zinc-200">item_42</code> has <span className="font-mono tabular-nums">10%</span>{' '}
        TTL left, returns <span className="font-mono tabular-nums">$80</span> immediately, and spawns 1 async reload.
      </>
    ),
    catchAtScale: (
      <>
        Cache-aside leaves every write path responsible for invalidation (and invites set-after-delete races).
        Write-through adds a cache hop to every write and still serves stale data if a bulk job or another service
        writes the DB directly. Write-behind turns a cache node crash into silent data loss for acknowledged writes.
      </>
    ),
  },
  {
    id: 'ttl-jitter',
    title: 'TTL + jitter (preventing synchronized expiry cliffs)',
    category: 'Stampedes',
    teaser: 'Why fixed TTLs turn nightly warm-ups and node restarts into scheduled DB outages.',
    definition: (
      <>
        A <strong className="text-zinc-100">TTL (Time-to-Live)</strong> caps how long a key stays cached before Redis
        evicts it. <strong className="text-zinc-100">TTL jitter</strong> adds a random offset (typically{' '}
        <span className="font-mono tabular-nums">±10–25%</span>) to every write’s expiry so keys populated at the same
        time do not expire in the same second.
      </>
    ),
    example: (
      <>
        A midnight job warms <span className="font-mono tabular-nums">2,000,000</span> product keys with a fixed{' '}
        <span className="font-mono tabular-nums">3,600 s</span> TTL. At{' '}
        <span className="font-mono tabular-nums">01:00:00</span>, all 2M expire together and active keys trigger an
        instant refill wall. Adding <span className="font-mono tabular-nums">±10%</span> jitter assigns each key a random
        TTL between <span className="font-mono tabular-nums">3,240 s</span> and{' '}
        <span className="font-mono tabular-nums">3,960 s</span>, spreading refills over{' '}
        <span className="font-mono tabular-nums">720 s</span> (~<span className="font-mono tabular-nums">2,780</span>{' '}
        keys/s max).
      </>
    ),
    catchAtScale: (
      <>
        Jitter spreads a <em>fleet</em> of keys across time, not a <em>single</em> hot key. When{' '}
        <code className="font-mono text-zinc-200">item_42</code> hits its jittered expiry at{' '}
        <span className="font-mono tabular-nums">01:04:17</span>, all{' '}
        <span className="font-mono tabular-nums">50k/s</span> readers still miss together unless you coalesce misses.
      </>
    ),
  },
  {
    id: 'stampede-feedback',
    title: 'Stampede / herd size (1 + λ·L) & latency feedback loop',
    category: 'Stampedes',
    teaser: 'How one expired hot key multiplies DB load and locks the database in a metastable collapse.',
    definition: (
      <>
        A <strong className="text-zinc-100">cache stampede (thundering herd / dogpile)</strong> happens when a hot key
        misses and every request arriving before the first refill finishes also misses and queries the DB. For arrival
        rate <span className="font-mono">λ</span> and DB fill time <span className="font-mono">L</span>, expected
        duplicate queries per miss equal <span className="font-mono tabular-nums">1 + λ·L</span>.
      </>
    ),
    example: (
      <>
        <code className="font-mono text-zinc-200">item_42</code> receives{' '}
        <span className="font-mono tabular-nums">λ = 50,000 req/s</span> and Postgres takes{' '}
        <span className="font-mono tabular-nums">L = 20 ms (0.02 s)</span>. One expiry fires{' '}
        <span className="font-mono tabular-nums">1 + 50,000 × 0.02 = 1,001</span> identical DB queries. If that burst
        pushes DB utilization near <span className="font-mono tabular-nums">95%</span> and stretches{' '}
        <span className="font-mono">L</span> to <span className="font-mono tabular-nums">200 ms</span>, the next expiry
        fires <span className="font-mono tabular-nums">10,001</span> duplicate queries.
      </>
    ),
    catchAtScale: (
      <>
        Because <span className="font-mono">L</span> sits inside <span className="font-mono">1 + λ·L</span>, stampedes
        create a <strong className="text-zinc-100">positive feedback loop</strong>. Even after the original trigger
        (like a rebooted shard) ends, stretched DB latency keeps every routine miss spawning huge herds—a metastable
        outage that does not self-heal without coalescing or load shedding.
      </>
    ),
  },
  {
    id: 'coalescing-modes',
    title: 'Per-host single-flight vs. Global leases vs. SWR vs. XFetch',
    category: 'Stampedes',
    teaser: 'Four ways to cap duplicate DB queries per miss—and where each one shifts the pressure.',
    definition: (
      <>
        <strong className="text-zinc-100">Per-host single-flight</strong> deduplicates in-flight misses inside one app
        process. <strong className="text-zinc-100">Global leases</strong> (Memcache-style) grant a single fill token
        across the whole fleet while other callers wait and re-read cache.{' '}
        <strong className="text-zinc-100">Stale-while-revalidate (SWR)</strong> serves the expired copy past a soft TTL
        while 1 caller refreshes in the background. <strong className="text-zinc-100">XFetch</strong> lets readers
        probabilistically recompute hot keys right before expiry without locks.
      </>
    ),
    example: (
      <>
        For a <span className="font-mono tabular-nums">50k req/s</span> key across{' '}
        <span className="font-mono tabular-nums">200</span> app hosts (<span className="font-mono tabular-nums">20 ms</span>{' '}
        DB query): unprotected sends <span className="font-mono tabular-nums">1,001</span> DB queries; per-host
        single-flight caps it at <span className="font-mono tabular-nums">≤200</span> (1 per host); a global lease caps
        it at <span className="font-mono tabular-nums">1</span>; SWR blocks{' '}
        <span className="font-mono tabular-nums">0</span> callers; XFetch triggers an early refresh with probability
        rising exponentially as remaining TTL shrinks toward <span className="font-mono">β·L</span>.
      </>
    ),
    catchAtScale: (
      <>
        Single-flight scales linearly with app fleet size <span className="font-mono">H</span> (500 hosts still send up
        to 500 queries). Aggressive lease-loser polling can move the herd from the DB onto Redis unless clients back off.
        SWR intentionally serves bounded-stale data. XFetch needs frequent reads inside the early window, so it cannot
        protect rarely read tail keys during a mass-expiry cliff.
      </>
    ),
  },
  {
    id: 'hot-keys',
    title: 'Read-hot key mitigation (per-host L1 cache & read-salting)',
    category: 'Hot keys',
    teaser: 'Adding Redis shards never splits a single celebrity key—you have to absorb or clone reads.',
    definition: (
      <>
        Because consistent hashing maps one key to one shard (and Redis executes commands on one main thread per shard),
        a single viral key can pin one shard at <span className="font-mono tabular-nums">100%</span> CPU while other
        shards sit idle. You solve read-hot keys with a <strong className="text-zinc-100">per-host L1 cache</strong>{' '}
        (in-process RAM on each app server) or <strong className="text-zinc-100">read-salting</strong> (storing{' '}
        <span className="font-mono">k</span> copies across shards and reading a random suffix).
      </>
    ),
    example: (
      <>
        <code className="font-mono text-zinc-200">deals:today</code> gets{' '}
        <span className="font-mono tabular-nums">1,000,000 reads/s</span> across{' '}
        <span className="font-mono tabular-nums">200</span> app hosts (far above one shard’s{' '}
        <span className="font-mono tabular-nums">~150k ops/s</span>). With a{' '}
        <span className="font-mono tabular-nums">2 s</span> L1 cache (Caffeine/local map), Redis sees at most{' '}
        <span className="font-mono tabular-nums">H / T1 = 200 / 2 = 100 req/s</span>. With read-salting (
        <span className="font-mono tabular-nums">k = 10</span>), writers store{' '}
        <code className="font-mono text-zinc-200">deals:today:0</code>…
        <code className="font-mono text-zinc-200">deals:today:9</code> and readers pick a random suffix, dropping each
        shard to <span className="font-mono tabular-nums">100k req/s</span>.
      </>
    ),
    catchAtScale: (
      <>
        L1 caches add up to <span className="font-mono">T1</span> seconds of staleness on every host regardless of
        backend invalidation (and need per-host single-flight so hosts don’t herd Redis on L1 expiry; server-assisted{' '}
        <code className="font-mono text-zinc-200">CLIENT TRACKING</code> must flush L1 on reconnect). Read-salting
        multiplies every write/invalidation by <span className="font-mono">k</span> copies and can briefly serve mixed
        versions across suffixes.
      </>
    ),
  },
  {
    id: 'invalidation-races',
    title: 'Set-after-delete & update-on-write reorder races',
    category: 'Consistency',
    teaser: 'Why “update DB then delete (or set) cache” silently pins yesterday’s value until TTL.',
    definition: (
      <>
        Because the database and cache do not share an atomic transaction, concurrent reads and writes can commit in one
        order on the DB and apply in the opposite order on the cache. Both{' '}
        <strong className="text-zinc-100">set-after-delete</strong> (reader races writer) and{' '}
        <strong className="text-zinc-100">update-on-write reorder</strong> (two writers race each other) leave a stale
        value pinned until TTL expires.
      </>
    ),
    example: (
      <>
        <strong className="text-zinc-200">Set-after-delete:</strong> Reader R misses on{' '}
        <code className="font-mono text-zinc-200">price:item_42</code>, reads{' '}
        <span className="font-mono tabular-nums">$100</span> from Postgres, then stalls{' '}
        <span className="font-mono tabular-nums">15 ms</span> (GC/network). Writer W commits{' '}
        <span className="font-mono tabular-nums">$80</span> and runs{' '}
        <code className="font-mono text-zinc-200">DEL price:item_42</code>. R wakes up and runs{' '}
        <code className="font-mono text-zinc-200">SET price:item_42 $100 EX 86400</code>—
        <span className="font-mono tabular-nums">$100</span> sticks for{' '}
        <span className="font-mono tabular-nums">24 h</span>.{' '}
        <strong className="text-zinc-200">Update-on-write:</strong> Writers W1 (
        <span className="font-mono tabular-nums">$100</span>) and W2 (
        <span className="font-mono tabular-nums">$80</span>) commit as <span className="font-mono">W1 → W2</span>, but
        W1’s <code className="font-mono text-zinc-200">SET</code> reaches Redis second and overwrites{' '}
        <span className="font-mono tabular-nums">$80</span>.
      </>
    ),
    catchAtScale: (
      <>
        Both races become <em>more</em> common right when traffic peaks, because higher DB latency and GC pauses widen
        the overlap window. Tricks like “delayed double-delete” only narrow the window—they never close it. You need
        either lease invalidation or monotonic version checks.
      </>
    ),
  },
  {
    id: 'cdc-versioned',
    title: 'CDC + versioned-set invalidation with TTL backstop',
    category: 'Consistency',
    teaser: 'Treat the cache as a derived view of the DB commit log and reject out-of-order fills.',
    definition: (
      <>
        <strong className="text-zinc-100">Change Data Capture (CDC)</strong> tails the database’s commit log
        (WAL/binlog) and invalidates cache keys asynchronously for <em>every</em> committed write—including bulk imports,
        migrations, and other services. Pairing CDC with <strong className="text-zinc-100">versioned SETs</strong> (or
        leases) ensures an old in-flight read cannot overwrite a newer version, while a short hard TTL stays on as a
        safety net.
      </>
    ),
    example: (
      <>
        Postgres commits <code className="font-mono text-zinc-200">(item_42, price=$80, ver=13)</code>. Debezium reads
        the WAL within <span className="font-mono tabular-nums">~300 ms</span> and stores a tombstone/version marker{' '}
        <code className="font-mono text-zinc-200">ver=13</code> (or deletes and invalidates open leases). A slow reader
        carrying <code className="font-mono text-zinc-200">(price=$100, ver=12)</code> runs a Redis Lua script:{' '}
        <code className="font-mono text-zinc-200">if ver &gt; cached_ver then SET</code>. Because{' '}
        <span className="font-mono tabular-nums">12 &lt; 13</span>, Redis rejects the stale fill.
      </>
    ),
    catchAtScale: (
      <>
        CDC adds sub-second invalidation lag (reads inside that lag see old data) and operational coupling: if the CDC
        connector pauses, invalidations stop and staleness degrades to your hard TTL—and on Postgres a stalled
        replication slot pins WAL files on primary disk until it fills up.
      </>
    ),
  },
  {
    id: 'negative-cold-start',
    title: 'Negative caching & load-bearing cache cold start',
    category: 'Stampedes',
    teaser: 'Missing IDs bypass caches completely, and empty shards turn high hit ratios into DB outages.',
    definition: (
      <>
        <strong className="text-zinc-100">Negative caching</strong> stores a short-TTL “not found” sentinel for absent
        IDs so repeated lookups for deleted or bogus keys don’t punch straight through to the DB. A{' '}
        <strong className="text-zinc-100">load-bearing cache</strong> is any cache whose hit ratio is baked into DB
        sizing—meaning losing a shard or restarting cold dumps unabsorbable miss traffic onto Postgres.
      </>
    ),
    example: (
      <>
        <strong className="text-zinc-200">Negative cache:</strong> A buggy mobile client polls deleted{' '}
        <code className="font-mono text-zinc-200">item_9999999</code> at{' '}
        <span className="font-mono tabular-nums">10k req/s</span>. Without caching{' '}
        <code className="font-mono text-zinc-200">NULL</code> for <span className="font-mono tabular-nums">30 s</span>,
        all <span className="font-mono tabular-nums">10k/s</span> hit Postgres.{' '}
        <strong className="text-zinc-200">Cold start:</strong> At <span className="font-mono tabular-nums">400k</span>{' '}
        reads/s and <span className="font-mono tabular-nums">97%</span> hit ratio, steady DB load is{' '}
        <span className="font-mono tabular-nums">12k/s</span>. Lose 1 of 6 shards and{' '}
        <span className="font-mono tabular-nums">64.7k/s</span> of hits flip to misses (
        <span className="font-mono tabular-nums">76.7k/s</span> total—a{' '}
        <span className="font-mono tabular-nums">6.4×</span> jump).
      </>
    ),
    catchAtScale: (
      <>
        Long negative-cache TTLs hide newly created items unless inserts also invalidate the sentinel (and random-ID
        scraping can pollute cache RAM unless negative entries stay tiny or behind a Bloom filter). For cold starts,
        warm replacement nodes from a warm peer (mcrouter <code className="font-mono text-zinc-200">WarmUpRoute</code>
        -style), promote warm replicas, coalesce misses, and keep an explicit load-shedding switch.
      </>
    ),
  },
];

const NAIVE = [
  {
    claim: '“TTL = 1 h on everything.”',
    why: 'If keys were loaded together (a nightly warm-up job, deploy, or replaced cache node), a fixed TTL guarantees they all expire in the exact same second. Without random jitter, an hour’s worth of refills slams the DB in ~1 s—hit-ratio dashboards look green right until one TTL after the warm-up.',
  },
  {
    claim: '“On a miss, just read the DB.”',
    why: 'For a key with arrival rate λ and DB fill time L, roughly 1 + λ·L requests miss while the first query is still running. A 50k req/s key with a 20 ms query fires ~1,001 identical queries at once; that burst slows the DB (raising L), which widens the herd further into a runaway feedback loop.',
  },
  {
    claim: '“On write, update the DB and delete the cache key.”',
    why: 'A reader that missed just before the write can read the old row from Postgres, stall briefly, and finish its SET after the writer’s DELETE. That overwrites the clean deletion with stale data until TTL—on a 24 h TTL, customers see yesterday’s price all day and no alert fires.',
  },
  {
    claim: '“On write, set the cache to the new value.”',
    why: 'Two concurrent writers can commit in order A → B in the DB yet reach Redis in reverse order B → A over the network, leaving value A pinned until TTL. Worse, if the SET runs before the DB transaction commits and the DB rolls back, the cache serves phantom data that never existed.',
  },
  {
    claim: '“Invalidate in the service’s write path.”',
    why: 'Bulk imports, admin SQL hotfixes, another microservice sharing the table, and a transient Redis timeout during DEL (Meta’s 2022 incident) all skip your app’s write handler. The DB’s commit log (CDC) is the only chokepoint every committed write must pass through.',
  },
  {
    claim: '“The cache cluster is HA, so the DB can be sized for misses only.”',
    why: 'A node restart without a warm replica, an accidental flush, a major-version upgrade, or a mod-N resize (M01) empties the cache. Once the DB cannot survive the cold-start miss rate, a brief cache hiccup turns into a full DB outage—and rolling back the cache flag becomes impossible.',
  },
  {
    claim: '“Hot key? Redis does 100k+ ops/s.”',
    why: 'Consistent hashing sends every read for one key to one shard’s single command thread. A 1M req/s celebrity key saturates that shard even in a 50-shard cluster; adding shards changes nothing. You must absorb reads in a per-host L1 cache or replicate the key under k salted suffixes.',
  },
  {
    claim: '“Cache misses for unknown ids are fine.”',
    why: 'Lookups for IDs that do not exist (deleted products, bot enumeration, or a buggy retry loop) can never populate a positive cache, so 100% of them pass straight through to the DB. Cache negative “not found” sentinels with a short TTL (and invalidate them on insert).',
  },
];

const TRADEOFFS = [
  {
    title: 'Freshness vs. origin load (TTL, SWR, L1)',
    body: 'Shorter TTLs and fewer cache layers keep reads closer to the DB commit, but push more refill queries onto the origin. Per-host L1 caches and stale-while-revalidate (SWR) protect the DB and cache tier by explicitly accepting a small, bounded staleness window.',
    signal:
      'States an explicit staleness budget per data class (price: seconds, avatar: hours), picks TTL from it, and adds jitter; uses soft TTL + hard TTL rather than one number.',
  },
  {
    title: 'Invalidation correctness vs. complexity',
    body: 'Each rung—TTL-only, delete-on-write, leases/versioned sets, and CDC-driven invalidation—closes a real stale-read race while adding operational state (tokens, Lua scripts, or a binlog consumer) that can itself lag or stall.',
    signal:
      'Names the set-after-delete race and closes it with leases or version-conditional sets; moves invalidation to CDC so bypass paths are covered; measures consistency (Meta’s Polaris, Uber’s Compare Cache) instead of assuming it; keeps TTL as the backstop.',
  },
  {
    title: 'Cache as optimisation vs. load-bearing dependency',
    body: 'A cache starts as a latency optimization, then quietly becomes a hard availability dependency as traffic outgrows the DB. If Postgres cannot survive a cold shard or 0% hit ratio, cache warm-up and shedding belong in your disaster plan.',
    signal:
      'Sizes the DB (or a shedding/admission policy) for the cold-start miss rate, coalesces misses (single-flight, leases), warms new nodes from a warm pool before taking traffic, and tests with caching disabled.',
  },
];

const LENSES = [
  {
    lens: 'FAANG',
    text: 'Memcache-style leases, a regional invalidation pipeline tailing the DB commit log, and per-host L1 caches to absorb a 1M QPS hot key.',
  },
  {
    lens: 'Data / Infra',
    text: 'A cache is a derived view; invalidate it from the DB’s change stream (CDC), not from application code paths that a bulk job can skip.',
  },
  {
    lens: 'SaaS',
    text: 'Cache-aside on Redis with TTL + jitter covers most needs, but know the set-after-delete race that serves a stale price for a whole TTL.',
  },
];

function MechanicsSection() {
  const [category, setCategory] = useState<'All' | MechanicCategory>('All');
  const [openIds, setOpenIds] = useState<string[]>(['access-patterns']);

  const visible = category === 'All' ? MECHANICS : MECHANICS.filter((m) => m.category === category);
  const allOpen = visible.length > 0 && visible.every((m) => openIds.includes(m.id));

  const toggle = (id: string) => {
    setOpenIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleAll = () => {
    const visibleIds = visible.map((m) => m.id);
    setOpenIds((prev) =>
      allOpen
        ? prev.filter((id) => !visibleIds.includes(id))
        : Array.from(new Set([...prev, ...visibleIds])),
    );
  };

  return (
    <Section
      title="How the mechanics work"
      lede="Filter by topic and expand any card for a plain-English definition, a concrete walkthrough, and what breaks at scale."
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter mechanics by category">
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
                    ? 'border-sky-500/50 bg-sky-500/15 text-sky-200'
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
          className="text-xs text-sky-300 hover:text-sky-200"
        >
          {allOpen ? 'Collapse all' : 'Expand all'}
        </button>
      </div>

      <div className="space-y-2">
        {visible.map((m) => {
          const isOpen = openIds.includes(m.id);
          return (
            <div key={m.id} className="rounded-lg border border-zinc-800 bg-zinc-900/40">
              <button
                type="button"
                onClick={() => toggle(m.id)}
                aria-expanded={isOpen}
                className="flex w-full items-start gap-2.5 px-3.5 py-2.5 text-left transition-colors hover:bg-zinc-800/30"
              >
                {isOpen ? (
                  <ChevronDown className="mt-0.5 size-3.5 shrink-0 text-sky-400" />
                ) : (
                  <ChevronRight className="mt-0.5 size-3.5 shrink-0 text-zinc-500" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-zinc-100">{m.title}</span>
                    <span className="rounded border border-zinc-800 bg-zinc-950/70 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                      {m.category}
                    </span>
                  </div>
                  {!isOpen && <p className="mt-0.5 text-xs text-zinc-500">{m.teaser}</p>}
                </div>
              </button>

              {isOpen && (
                <div className="grid gap-3 border-t border-zinc-800/80 px-3.5 py-3 text-xs md:grid-cols-3">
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
                    <p className="mt-1 leading-relaxed text-zinc-400">{m.catchAtScale}</p>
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

function CoreTab() {
  return (
    <>
      <Section title="Why this exists">
        <div className="grid gap-3 md:grid-cols-3">
          {WHY_CARDS.map((card) => {
            const Icon = card.icon;
            return (
              <div key={card.id} className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
                <p className={cn('flex items-center gap-1.5 text-sm font-medium', card.tone)}>
                  <Icon className="size-3.5 opacity-80" />
                  {card.title}
                </p>
                <p className="mt-1.5 leading-relaxed text-zinc-300">{card.body}</p>
              </div>
            );
          })}
        </div>
      </Section>

      <Section
        title="Follow one request"
        lede="Trace GET item_42 right after TTL expiry with coalescing, jitter, and versioned refill turned on."
      >
        <ol className="grid gap-2 md:grid-cols-4">
          {REQUEST_STEPS.map((s) => (
            <li key={s.step} className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
              <div className="flex items-center gap-2">
                <span className="font-mono text-[11px] font-medium text-sky-400 tabular-nums">{s.step}</span>
                <span className="font-medium text-zinc-100">{s.title}</span>
              </div>
              <p className="mt-1.5 leading-relaxed text-zinc-400">{s.body}</p>
            </li>
          ))}
        </ol>
      </Section>

      <Section title="The mental model">
        <Prose>
          <p>
            A cache is a <strong>second copy of the data with no transaction linking it to the first</strong>, placed in
            front of a database that is usually <strong>sized assuming the cache works</strong>. That sentence contains
            both failure families of this chapter:
          </p>
          <ol>
            <li>
              <strong>Correctness:</strong> the copy can diverge (TTL windows, invalidation races, missed invalidation
              paths, L1 copies). The question is never “is it consistent?” but “what is the bound on staleness, and who
              measures it?”
            </li>
            <li>
              <strong>Availability:</strong> once the hit ratio is part of the capacity plan, the cache is{' '}
              <strong>load-bearing</strong>. Losing a node, flushing it, or having many keys expire at once converts
              hits into DB queries faster than the DB can serve them, and DB latency then widens the window in which
              more requests miss on the same key (the dogpile).
            </li>
          </ol>
        </Prose>
        <div className="overflow-x-auto rounded-lg border border-zinc-800">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-800 text-zinc-500">
              <tr>
                <th className="px-3 py-2 font-medium">Pattern</th>
                <th className="px-3 py-2 font-medium">Read path</th>
                <th className="px-3 py-2 font-medium">Write path</th>
                <th className="px-3 py-2 font-medium">Buys you</th>
                <th className="px-3 py-2 font-medium">Costs you</th>
              </tr>
            </thead>
            <tbody>
              {PATTERNS.map((r) => (
                <tr key={r.name} className="border-b border-zinc-800/60 align-top last:border-0">
                  <td className="px-3 py-2 font-medium text-zinc-100">{r.name}</td>
                  <td className="px-3 py-2 text-zinc-300">{r.read}</td>
                  <td className="px-3 py-2 text-zinc-300">{r.write}</td>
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
          Scope: every stale read here comes from cache/DB races, TTLs, L1 copies or invalidation lag, never from a
          lagging replica (B1). CDN and edge tiers are M11; retry storms are B2; the mod-N resize and write-salting are
          M01; Kafka/CDC internals are M17/M19.
        </p>
      </Section>

      <MechanicsSection />

      <Section title="Why naive solutions fail at scale">
        <ol className="space-y-2">
          {NAIVE.map((n, i) => (
            <li key={n.claim} className="flex gap-3 rounded-md border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-sm">
              <span className="font-mono text-xs leading-5 text-zinc-600 tabular-nums">{i + 1}</span>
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
        title="Break it: Stampede Lab"
        lede="Start with a preset, then change one control and watch the timeline. Also try failing every cache node at default load: does the DB survive a 0% hit ratio? That is the “is your cache load-bearing?” question."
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
        title="Caches across clouds and open source"
        lede="Filter by provider or category, sort by ops burden, expand rows for the quirks."
      >
        <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3.5 text-xs">
          <p className="mb-2 flex items-center gap-1.5 font-medium text-zinc-100">
            <CheckCircle2 className="size-3.5 text-emerald-400" />
            Rule of thumb
          </p>
          <ul className="space-y-1.5 text-zinc-300">
            <li>
              <strong className="text-zinc-100">Default for most apps:</strong> Use cache-aside on managed Redis/Valkey
              with <span className="font-mono tabular-nums">±15–25%</span> TTL jitter and{' '}
              <HintTerm
                term="request coalescing"
                hint="Merging simultaneous cache misses for the same key into a single DB query (via per-host single-flight or a global lease) so a hot expiry never triggers a stampede."
              />{' '}
              on the miss path.
            </li>
            <li>
              <strong className="text-zinc-100">1M QPS read-hot keys:</strong> Adding cache shards never splits one
              key—absorb traffic in a per-host L1 cache (capped at{' '}
              <span className="font-mono tabular-nums">H/T1</span> cache ops/s) or replicate across{' '}
              <span className="font-mono">k</span> read-salted suffixes.
            </li>
            <li>
              <strong className="text-zinc-100">When staleness hurts correctness:</strong> Replace app-only deletes with
              a CDC change-stream invalidator plus versioned sets to close bypass paths and the{' '}
              <HintTerm
                term="set-after-delete race"
                hint="A slow reader misses before a write, reads the old DB row, and runs SET after the writer’s DELETE—pinning stale data until TTL expires."
              />
              , keeping TTL as the hard backstop.
            </li>
          </ul>
        </div>

        <TradeoffMatrix criteria={criteria} options={options} footnote={matrixFootnote} />
      </Section>

      <Section
        title="AI-systems angle"
        lede={
          <>
            Where this chapter’s mechanics—especially expiry cliffs and the{' '}
            <HintTerm
              term="load-bearing cache"
              hint="A cache whose hit ratio is assumed in downstream capacity sizing: if it flushes or goes cold at once, the backend (DB or GPU fleet) collapses under the refill surge."
            />{' '}
            trap—reappear in AI/LLM infrastructure.
          </>
        }
      >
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
      title="Review RFC-342"
      lede={
        <>
          A price cache that would cut DB spend by <span className="font-mono tabular-nums">$41k/month</span>. Find the
          four sentences a Staff reviewer would block it on—watch for a{' '}
          <HintTerm
            term="load-bearing cache"
            hint="Sizing the DB assuming a high hit ratio so that losing a cache shard or disabling the cache flag overwhelms the database."
          />
          , the{' '}
          <HintTerm
            term="set-after-delete race"
            hint="A concurrent miss reading the old row and writing it back after the writer’s DELETE, pinning stale data until TTL."
          />
          , and missing{' '}
          <HintTerm
            term="request coalescing"
            hint="Single-flight or leases that collapse concurrent misses on an expired key into one DB query."
          />
          .
        </>
      }
    >
      <DesignDocCritique doc={doc} flaws={flaws} storageKey="mastery-03-caching-rfc342" />
    </Section>
  );
}

// ---------------------------------------------------------------------------

function DrillsTab() {
  return (
    <>
      <Section title="Back-of-the-envelope" lede="Answers validate as you type. Accepts 12000, 12k, 76.7k, 1e3.">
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
        {index !== undefined && (
          <span className="font-mono text-xs leading-5 text-zinc-600 tabular-nums">{index}</span>
        )}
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
          {reading.note && <p className="font-mono text-[10px] break-all text-zinc-600">{reading.note}</p>}
          <p className="mt-2 text-xs leading-relaxed text-zinc-300">
            <span className="text-zinc-500">Takeaway: </span>
            {reading.takeaway}
          </p>
        </div>
      </div>
    </li>
  );
}
