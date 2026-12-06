import { useState, type ComponentType } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Database,
  ExternalLink,
  GitMerge,
  Layers,
  Send,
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
// CoreTab data

const WHY_CARDS = [
  {
    label: 'The wall',
    accent: 'text-rose-300',
    body: 'Merging posts from hundreds of followed accounts on every home-feed read multiplies database load and blows p99 to the slowest shard. Pushing every post fixes reads, until a 50M-follower celebrity posts and triggers a massive write storm.',
  },
  {
    label: 'The fix',
    accent: 'text-emerald-300',
    body: 'Hybrid fan-out splits accounts at a follower threshold: push normal users’ posts into active followers’ thin ID-only timeline caches, pull celebrities at read time, merge both lists, and hydrate only the 20 visible post bodies.',
  },
  {
    label: 'When not to use it',
    accent: 'text-sky-300',
    body: 'B2B activity feeds or small graphs (tens of follows per user, low thousands of reads/s). SQL fan-out-on-read with a covering index handles millions of users cleanly—without cache fleets, fan-out workers, or stale-block bugs.',
  },
];

interface PostStep {
  step: string;
  title: string;
  actor: string;
  detail: string;
  icon: ComponentType<{ className?: string }>;
}

const POST_STEPS: PostStep[] = [
  {
    step: '01',
    title: 'Publish & persist',
    actor: 'user_42 → Post store',
    detail:
      'Normal user user_42 (320 followers, below threshold T) publishes post_881. The Post service saves the full text and media once to the Post store and enqueues {post_id: 881, author_id: 42}.',
    icon: Send,
  },
  {
    step: '02',
    title: 'Resolve active followers',
    actor: 'Worker → Social graph',
    detail:
      'A fan-out worker pulls the job, fetches user_42’s 320 followers from the Social graph, and keeps only recently active accounts (~128 cached timelines) so dormant users waste zero RAM.',
    icon: Database,
  },
  {
    step: '03',
    title: 'Push thin IDs only',
    actor: 'Worker → Timeline cache',
    detail:
      'The worker pipelines ZADD + trim to insert only (post_881, user_42) (64 B — no post text) into each active follower’s timeline cache, trimming older IDs past 800 entries.',
    icon: Layers,
  },
  {
    step: '04',
    title: 'Merge & hydrate on read',
    actor: 'user_99 → Feed service',
    detail:
      'Follower user_99 opens their feed. Feed service reads cached IDs, pulls & merges followed celebrities (≥ T), filters blocks/unfollows, ranks candidates, and hydrates the top 20 post bodies.',
    icon: GitMerge,
  },
];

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

type MechanicCategory = 'Fan-out & Skew' | 'Pipeline & Tail' | 'Cache & Consistency';

interface MechanicCard {
  id: string;
  title: string;
  category: MechanicCategory;
  teaser: string;
  definition: string;
  walkthrough: string;
  catchAtScale: string;
}

const MECHANICS: MechanicCard[] = [
  {
    id: 'push-vs-pull',
    title: 'Fan-out-on-write (push) vs. Fan-out-on-read (pull)',
    category: 'Fan-out & Skew',
    teaser: 'Choose whether to pay the join cost once per post or once per feed refresh.',
    definition:
      'Fan-out-on-write (push) copies a new post’s ID into every follower’s prebuilt inbox when the author hits Publish. Fan-out-on-read (pull) writes the post once to the author’s outbox and stitches a reader’s feed together on demand when they open the app.',
    walkthrough:
      'Suppose user_42 has 300 followers and publishes post_881. Under push, workers do 300 cache inserts right away, so when follower user_99 opens the app, the read is 1 fast cache lookup. Under pull, publishing does 1 write, but when user_99 (following 200 accounts) refreshes their feed, the service queries 200 separate author timelines and merge-sorts them before returning the top 20.',
    catchAtScale:
      'Pure push blows up on high-follower accounts: one 50M-follower post triggers 50M cache writes. Pure pull blows up on read volume: 200k reads/s × 200 followees = 40M source reads/s, and each page load waits on the slowest of 200 lookups.',
  },
  {
    id: 'hybrid-threshold',
    title: 'Hybrid fan-out & celebrity threshold frontier (Pareto follower skew)',
    category: 'Fan-out & Skew',
    teaser: 'Push ordinary accounts, pull accounts above threshold T, and prevent mode flapping with hysteresis.',
    definition:
      'Hybrid fan-out splits authors at a follower threshold T: accounts below T are pushed on write, while mega-accounts above T are skipped by fan-out workers and merged at read time alongside the reader’s cached timeline.',
    walkthrough:
      'Social graphs follow a heavy-tailed Pareto curve (α ≈ 1.2): a tiny top slice of accounts above T = 1M followers holds ~15–20% of all follow relationships. Pulling those celebrities deletes every massive burst from the write queue, while a typical reader only pulls ~10–30 celebrity timelines to merge with their 1 cached inbox. Production feeds add hysteresis (for example, switch to pull at 1M active followers, switch back to push only below 500k) so accounts near the cutoff do not flap back and forth.',
    catchAtScale:
      'Threshold T is a moving frontier, not a universal constant. Set T too low (10k) and every read pulls 100+ sources, saturating the post store; set T too high (50M) and 10M-follower creators still flood the write queue. Also, pulling a celebrity’s author timeline on millions of reads creates a classic hot read key—handle that with per-host L1 caching (M03) or replicated keys (M01).',
  },
  {
    id: 'burst-hol-lanes',
    title: 'Mega-post burst & FIFO head-of-line blocking vs. separate lanes',
    category: 'Pipeline & Tail',
    teaser: 'Why one 40M-follower post stalls everyone else’s freshness for over a minute—and why CPU stays low.',
    definition:
      'Head-of-line blocking happens when one huge fan-out job enters a single first-in-first-out (FIFO) queue and forces thousands of tiny normal posts queued behind it to wait until the huge job finishes.',
    walkthrough:
      'With 64 fan-out workers sustaining 10k cache writes/s each (640k writes/s total), a 100M-follower celebrity (40% active = 40M writes) dumps 40M writes onto the queue. In one shared FIFO queue, user_42’s normal 300-follower post published one second later waits 40M ÷ 640k = 62.5 s—crushing a 5 s freshness SLO while worker CPU sits around 40% waiting on Redis network I/O. Moving large fan-outs into a separate priority lane (or an author-keyed fair queue) keeps normal posts near ~1–2 s while the celebrity burst drains using leftover capacity.',
    catchAtScale:
      'A separate lane protects normal users, not the celebrity’s own delivery time: if normal traffic uses 70% of the fleet, only the remaining 30% spare capacity drains the celebrity lane, stretching delivery to minutes. Hybrid fan-out solves the root cause by pulling celebrities instead of queuing them.',
  },
  {
    id: 'max-of-k-fanin',
    title: 'Read-time max-of-k fan-in p99 (μ·(ln k + 4.6)) & merge cap vs. coverage',
    category: 'Pipeline & Tail',
    teaser: 'Parallel fan-in is bounded by the single slowest call, and capping fan-in silently hides posts.',
    definition:
      'When a feed read fires k parallel queries to gather author timelines, the user waits for the slowest of all k responses—not the average. A merge cap puts a hard ceiling on k so p99 stays bounded.',
    walkthrough:
      'If each post-store lookup averages μ = 2 ms (exponentially distributed), the 99th percentile of the slowest of k parallel calls is roughly μ·(ln k + 4.6) (because −ln(0.01) ≈ 4.6). At k = 1 call, p99 is ~9 ms. At k = 200 followees, ln(200) ≈ 5.3, doubling p99 to ~20 ms when idle—and as post-store utilisation ρ climbs toward 98%, mean latency μ swells by 1/(1 − ρ), pushing p99 past 1 s. Dropping the merge cap to 50 cuts k by 4× and pulls latency back down.',
    catchAtScale:
      'Capping k rescues tail latency by sacrificing completeness: if a reader follows 200 accounts and your merge cap is 50, you silently drop 75% of followed accounts on that read (25% coverage). In hybrid mode, you still need a per-reader cap or sampling policy for power users who follow hundreds of celebrities.',
  },
  {
    id: 'thin-vs-hydrated-cache',
    title: 'Thin ID timeline caches vs. hydrated entries (active-only & cold-cache rebuild)',
    category: 'Cache & Consistency',
    teaser: 'Storing 64 B pointers instead of 1 KB post bodies cuts RAM ~16× and fixes delete lag.',
    definition:
      'A thin timeline cache stores only tiny references—(post_id, author_id)—and fetches full post text/media on read (hydration). A hydrated cache duplicates the entire rendered post object into every follower’s timeline.',
    walkthrough:
      'At 500M users, 40% active (200M cached timelines), K = 800 entries, and 3 replicas: thin entries at 64 B (8 B post_id + 8 B author_id + 48 B Redis/Valkey structure overhead) take 200M × 800 × 64 B × 3 ≈ 30.7 TB (~$307k/mo). Hydrated 1,064 B entries for all 500M users explode to ~1,277 TB (~$12.8M/mo). Caching only users active in the last 30 days slashes RAM by the dormant fraction; if a dormant user returns, the feed service performs a one-time cold rebuild via pull-merge.',
    catchAtScale:
      'If a timeline cache cluster flushes or fails over to a cold region, cold reads jump from 0.5% to 100%, slamming the post store with full pull traffic (reads/s × mean follows). Flattening that rebuild surge relies on request coalescing and cache leases (covered in M03; referenced, not re-derived here).',
  },
  {
    id: 'cursor-pagination-safety',
    title: 'Cursor pagination + delete/unfollow/block visibility propagation',
    category: 'Cache & Consistency',
    teaser: 'Why ?page=2 duplicates posts on a live feed, and why blocks cannot wait for async fan-out cleanup.',
    definition:
      'Cursor pagination anchors page 2 to a specific item or cached ranked snapshot rather than a moving row offset. Read-time visibility filtering checks deletes, unfollows, and blocks right before rendering instead of trusting stale timeline copies.',
    walkthrough:
      'With ?page=2&size=20, if 5 new posts arrive or engagement scores shift before page 2 is fetched, items slide down and the reader sees 5 duplicates while skipping others. Instead, rank candidates once per session, cache the ordered IDs briefly, and return an opaque cursor pointing to the last delivered post; pull-to-refresh calls a separate “new since top cursor” path. For safety, if user_99 blocks user_42 or user_42 deletes post_881, read-time filtering drops user_42 against a cached block/mute set before ranking, and hydration drops deleted post_881 via its tombstone (0 s exposure).',
    catchAtScale:
      'You still run async background cleanup to reclaim cache slots from deleted or unfollowed accounts over time, and session cursors need short TTLs so per-session snapshots do not bloat memory. Never rely on background fan-out cleanup as your safety enforcement boundary—for a light user, an unpurged post can linger in an 800-item cache for weeks.',
  },
];

const CATEGORIES: readonly ('All' | MechanicCategory)[] = [
  'All',
  'Fan-out & Skew',
  'Pipeline & Tail',
  'Cache & Consistency',
];

const NAIVE = [
  {
    claim: '“Precompute everyone’s timeline.”',
    why: 'Pure push turns a single celebrity post into tens of millions of cache writes. At ~10k writes/s per worker, 40M active followers monopolises an entire 64-worker fleet for ~62–70 s, and in one shared FIFO queue every normal user’s post sits stuck behind it. Twitter (2012) reported a 31M-follower tweet taking up to 5 minutes to fan out.',
  },
  {
    claim: '“Just query at read time.”',
    why: 'Pure pull multiplies every read by follow count: 200k reads/s × 200 followees is 40M source reads/s, and each request waits for the slowest of 200 parallel lookups (p99 ≈ μ·(ln k + 4.6)). LinkedIn made pull work only with a custom 720-partition timeline index and hedged requests to replicas—a standard SQL database falls over well before consumer scale.',
  },
  {
    claim: '“Cache the whole post in the timeline.”',
    why: 'Duplicating rendered post bodies into every follower’s inbox makes entries ~16× larger than ID pairs (1,064 B vs. 64 B). At 200M timelines × 800 entries × 1 KB × 3 replicas, RAM hits ~500 TB (~$5M+/mo), and every edit, like-count update, or delete has to be fanned out again—so deleted text stays visible for the full fan-out lag window.',
  },
  {
    claim: '“Cache timelines for every registered user.”',
    why: 'Most registered accounts rarely open the app. Precomputing timelines for dormant users burns memory on caches nobody reads. Keeping only users active in the last N days cuts RAM proportionally; the manageable trade-off is a one-time pull-merge rebuild when an inactive user returns.',
  },
  {
    claim: '“The celebrity threshold is 1M followers.”',
    why: 'There is no universal magic number. The right cutoff T depends on follower skew, read rate, and post-store merge capacity: too low forces readers to pull dozens of sources (spiking read p99 and DB load), while too high pushes mega-accounts back onto the write queue. Treat T as a tunable frontier with hysteresis so accounts near T do not flap modes.',
  },
  {
    claim: '“Unfollow/block takes effect on new posts.”',
    why: 'Precomputed timelines already hold past posts from that author. Skipping a read-time filter against the reader’s block, mute, and follow sets leaves a blocked user’s posts sitting in the victim’s feed until 800 newer posts push them out—which for a casual user can take weeks.',
  },
];

const TRADEOFFS = [
  {
    title: 'Write amplification vs read fan-in (where to put T)',
    mid: '“Push for normal users, pull for celebrities.”',
    signal:
      'Sizes both sides quantitatively: fan-out writes/s = posts/s × mean followers × (1 − celebrity edge share) × active fraction; read fan-in = 1 cached timeline + celebrity followees pulled per reader. Picks T at the knee of the frontier, adds hysteresis to stop flapping, and checks the reverse extreme—users who follow 100k accounts (Bluesky’s lossy timelines).',
  },
  {
    title: 'Freshness vs isolation in the fan-out pipeline',
    mid: '“Add more workers.”',
    signal:
      'Defines feed freshness as a consumer-lag SLO (Twitter targeted ≤ 5 s) and alerts on queue age, not worker CPU (workers are I/O-bound). Recognises that a mega-post of B writes head-of-line blocks a shared FIFO queue for B ÷ fleet capacity seconds; isolates large fan-outs in a separate lane or fair queue (trading slower celebrity delivery for steady normal lag), or eliminates the burst structurally with hybrid mode.',
  },
  {
    title: 'Memory vs read work in the timeline cache',
    mid: '“Store the feed in Redis.”',
    signal:
      'Compares thin IDs (≈ 64 B/entry including structure overhead) + a 20-post hydration multiget against hydrated 1 KB entries, sizes timeline length K (800 at Twitter) and active-only caching in TB-months, and explains why deletes, edits, and blocks must be enforced at read time via hydration tombstones and block-set filters rather than waiting for background fan-out purges.',
  },
];

const LENSES = [
  {
    lens: 'FAANG',
    text: 'A 100M-follower account makes pure fan-out-on-write impossible; hybrid fan-out with a tunable celebrity threshold is the core design call, backed by thin ID caches and L1 caching for hot celebrity author timelines.',
  },
  {
    lens: 'Data / Infra',
    text: 'The fan-out tier is a streaming pipeline; a celebrity post is a sudden backlog spike, feed freshness is a consumer-lag SLO, and shared-queue head-of-line blocking is the primary failure mode.',
  },
  {
    lens: 'SaaS',
    text: 'A B2B activity feed is fan-out-on-read in SQL (WHERE actor_id = ANY($followed) ORDER BY created_at DESC LIMIT 20 on a covering index) until proven otherwise; don’t build Twitter.',
  },
];

function MechanicsExplorer() {
  const [category, setCategory] = useState<'All' | MechanicCategory>('All');
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({ 'push-vs-pull': true });

  const visible = category === 'All' ? MECHANICS : MECHANICS.filter((m) => m.category === category);
  const allVisibleOpen = visible.every((m) => openIds[m.id]);

  const toggleOne = (id: string) => {
    setOpenIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const toggleAllVisible = () => {
    const nextState = !allVisibleOpen;
    setOpenIds((prev) => {
      const copy = { ...prev };
      for (const m of visible) copy[m.id] = nextState;
      return copy;
    });
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          {CATEGORIES.map((cat) => {
            const count = cat === 'All' ? MECHANICS.length : MECHANICS.filter((m) => m.category === cat).length;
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
                    ? 'border-sky-500/60 bg-sky-500/15 text-sky-200'
                    : 'border-zinc-800 bg-zinc-900/40 text-zinc-400 hover:border-zinc-600 hover:text-zinc-200',
                )}
              >
                {cat}{' '}
                <span className="ml-1 font-mono text-[10px] tabular-nums opacity-75">{count}</span>
              </button>
            );
          })}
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
        {visible.map((m) => {
          const open = !!openIds[m.id];
          return (
            <div key={m.id} className="rounded-lg border border-zinc-800 bg-zinc-900/40">
              <button
                type="button"
                onClick={() => toggleOne(m.id)}
                aria-expanded={open}
                className="flex w-full items-start gap-2.5 px-3 py-2.5 text-left transition-colors hover:bg-zinc-900/70"
              >
                {open ? (
                  <ChevronDown className="mt-0.5 size-3.5 shrink-0 text-sky-400" />
                ) : (
                  <ChevronRight className="mt-0.5 size-3.5 shrink-0 text-zinc-500" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-zinc-100">{m.title}</span>
                    <span className="rounded border border-zinc-800 bg-zinc-950/70 px-1.5 py-0.5 text-[10px] text-zinc-400">
                      {m.category}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-zinc-400">{m.teaser}</p>
                </div>
              </button>

              {open && (
                <div className="grid gap-3 border-t border-zinc-800/80 px-3.5 py-3 text-xs leading-relaxed md:grid-cols-3">
                  <div>
                    <p className="font-medium text-sky-300">Plain-English definition</p>
                    <p className="mt-1 text-zinc-300">{m.definition}</p>
                  </div>
                  <div>
                    <p className="font-medium text-emerald-300">How it works (concrete example)</p>
                    <p className="mt-1 text-zinc-300">{m.walkthrough}</p>
                  </div>
                  <div>
                    <p className="font-medium text-amber-300">The catch at scale</p>
                    <p className="mt-1 text-zinc-300">{m.catchAtScale}</p>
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
      <Section title="Why this exists" lede="The core tension behind social feeds—and when you should skip precomputation entirely.">
        <div className="grid gap-3 md:grid-cols-3">
          {WHY_CARDS.map((card) => (
            <div key={card.label} className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
              <p className={cn('text-sm font-medium', card.accent)}>{card.label}</p>
              <p className="mt-1.5 leading-relaxed text-zinc-300">{card.body}</p>
            </div>
          ))}
        </div>
      </Section>

      <Section
        title="Follow one post"
        lede="Trace post_881 from a normal user’s publish click to a follower’s screen under hybrid fan-out with thin ID caches."
      >
        <ol className="grid gap-2 md:grid-cols-4">
          {POST_STEPS.map((s) => {
            const Icon = s.icon;
            return (
              <li key={s.step} className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[11px] font-medium tabular-nums text-sky-400">STEP {s.step}</span>
                  <Icon className="size-3.5 text-zinc-400 opacity-70" />
                </div>
                <p className="mt-1.5 text-sm font-medium text-zinc-100">{s.title}</p>
                <p className="font-mono text-[10px] text-zinc-500">{s.actor}</p>
                <p className="mt-1.5 leading-relaxed text-zinc-300">{s.detail}</p>
              </li>
            );
          })}
        </ol>
      </Section>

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
          Scope: stampede, coalescing, leases and TTL jitter belong to M03 (<code>mastery-03-caching</code>); hot-key
          splitting and partition keys belong to M01 (<code>mastery-01-partitioning</code>); replica lag and
          read-your-writes belong to B1; queue internals (offsets, consumer groups, exactly-once) belong to M05. Here we
          reference those primitives and model the queue as a black box with a capacity and a backlog.
        </p>
      </Section>

      <Section
        title="How the mechanics work"
        lede="Filter by subsystem and expand any card for a plain-English definition, concrete walkthrough, and the catch at scale."
      >
        <MechanicsExplorer />
      </Section>

      <Section title="Why naive solutions fail at scale">
        <ol className="space-y-2">
          {NAIVE.map((n, i) => (
            <li key={n.claim} className="flex gap-3 rounded-md border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-sm">
              <span className="font-mono text-xs leading-5 tabular-nums text-zinc-600">{i + 1}</span>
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
        <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/5 p-3 text-xs">
          <p className="mb-1.5 flex items-center gap-1.5 font-medium text-emerald-300">
            <CheckCircle2 className="size-3.5 opacity-80" /> Rule of thumb
          </p>
          <ul className="space-y-1.5 text-zinc-300">
            <li>
              <strong className="text-zinc-100">SQL fan-out-on-read for B2B and small graphs:</strong> Under a few
              thousand feed reads/s and tens of follows per user, query Postgres/MySQL using a covering index on{' '}
              <code className="font-mono text-[11px] text-zinc-200">(actor_id, created_at DESC)</code> and{' '}
              <HintTerm
                term="cursor pagination"
                hint="Paging from an opaque token (last seen timestamp/ID or short-lived ranked snapshot) instead of ?page=N offsets so new posts never cause duplicates or skips."
              />{' '}
              — zero cache fleet to run and instant permission enforcement.
            </li>
            <li>
              <strong className="text-zinc-100">Hybrid push + pull with thin ID caches for consumer social feeds:</strong>{' '}
              Push <code className="font-mono text-[11px] text-zinc-200">(post_id, author_id)</code> pointers into
              active users’ Redis/Valkey timelines for normal authors, pull celebrities above threshold{' '}
              <span className="font-mono">T</span> at read time, and fetch full post bodies on demand via{' '}
              <HintTerm
                term="hydration"
                hint="Batch-fetching full post text, media URLs, and live engagement counts from a post cache/store for only the ~20 post IDs rendered on screen."
              />
              .
            </li>
            <li>
              <strong className="text-zinc-100">Isolate queue lanes so celebrity posts never stall normal freshness:</strong>{' '}
              Keep mega-fan-outs out of the shared FIFO queue (using SQS fair queues or a dedicated lane) so{' '}
              <HintTerm
                term="head-of-line blocking"
                hint="When one huge fan-out job sits at the front of a single FIFO queue and forces every normal post behind it to wait until the huge job finishes."
              />{' '}
              cannot blow your 5 s freshness SLO, and alert on queue age rather than worker CPU.
            </li>
          </ul>
        </div>
        <TradeoffMatrix criteria={criteria} options={options} footnote={matrixFootnote} />
      </Section>

      <Section
        title="AI-systems angle"
        lede={
          <>
            Where the push-vs-pull decision reappears in AI/LLM infrastructure—including candidate budgets and{' '}
            <HintTerm
              term="hedged requests"
              hint="Sending a duplicate backup read to a second replica if the first call is slow, then taking whichever response returns first to cut max-of-k tail latency."
            />{' '}
            for vector retrieval fan-in.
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

// ---------------------------------------------------------------------------

function CritiqueTab() {
  return (
    <Section
      title="Review RFC-142"
      lede={
        <>
          A precomputed-timeline proposal headed for approval. Find the four sentences a Staff reviewer would block it
          on—watch closely for{' '}
          <HintTerm
            term="head-of-line blocking"
            hint="One massive celebrity fan-out occupying a shared FIFO queue while every normal post waits behind it."
          />
          ,{' '}
          <HintTerm
            term="hydration"
            hint="Storing thin (post_id, author_id) pointers in timeline caches and batch-fetching full post bodies at read time rather than duplicating rendered posts everywhere."
          />
          , and{' '}
          <HintTerm
            term="cursor pagination"
            hint="Anchoring subsequent pages to a ranked snapshot or last-seen item token so live inserts and re-ranking do not create duplicates or skipped posts."
          />
          .
        </>
      }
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
        </div>
      </div>
    </li>
  );
}
