import type {
  DefendExercise,
  DesignDoc,
  DesignFlaw,
  EstimationExercise,
  TradeoffCriterion,
  TradeoffOption,
} from '@/components/lab';

// ===========================================================================
// §3 Cloud & open-source comparison: building blocks of a feed

export const criteria: TradeoffCriterion[] = [
  { key: 'role', label: 'Role in a feed' },
  { key: 'fanout', label: 'Fan-out / write primitive' },
  { key: 'lagSignal', label: 'Backlog / freshness signal', description: 'What you alert on for feed freshness' },
  {
    key: 'burstIsolation',
    label: 'Isolates a celebrity burst',
    kind: 'boolean',
    description: 'Built-in way to stop one producer delaying everyone',
  },
  { key: 'trimDelete', label: 'Trim & delete semantics' },
  { key: 'costQuirk', label: 'Cost / limit quirk' },
  { key: 'feedFit', label: 'Feed fit', kind: 'rating', description: '5 = natural fit for this role at consumer scale' },
  { key: 'opsBurden', label: 'Ops burden', kind: 'rating', higherIsBetter: false, description: '1 = fully managed' },
];

export const options: TradeoffOption[] = [
  {
    id: 'sns-sqs',
    name: 'SNS → SQS (fair queues)',
    provider: 'aws',
    category: 'Fan-out transport',
    values: {
      role: 'Post events → fan-out workers',
      fanout: 'SNS fans one message to subscribed queues; per-follower fan-out is still your workers’ job',
      lagSignal: 'ApproximateAgeOfOldestMessage',
      burstIsolation: true,
      trimDelete: 'n/a (queue)',
      costQuirk:
        'Fair queues (Jul 2025): add MessageGroupId = author/tenant on a standard queue; quiet groups keep low dwell time',
      feedFit: 4,
      opsBurden: 1,
    },
    notes: (
      <>
        SNS fans a post event out to queues (12.5M subscriptions per standard topic, indicative), but per-follower fan-out
        is still your worker’s loop. SQS fair queues (July 2025) detect a message group with a disproportionate share of
        in-flight messages and favour quiet groups, so a celebrity’s fan-out pages, tagged with the author as{' '}
        <code>MessageGroupId</code>, stop inflating dwell time for everyone else. They don’t throttle or drop the noisy
        group, and on standard queues the group id doesn’t impose ordering. SNS standard topics can pass group ids
        through.
      </>
    ),
  },
  {
    id: 'ddb-timeline',
    name: 'DynamoDB timeline table',
    provider: 'aws',
    category: 'Timeline store',
    values: {
      role: 'Durable timelines (pk user, sk time)',
      fanout: 'BatchWriteItem ≤ 25 items / 16 MB per call',
      lagSignal: 'n/a',
      burstIsolation: false,
      trimDelete: 'TTL deletes are background and not immediate; filter expired items at read',
      costQuirk: 'Every fan-out write is billed: ≈ $0.625 per million WRU on-demand (1 KB)',
      feedFit: 3,
      opsBurden: 1,
    },
    notes: (
      <>
        Works as a durable timeline store (pk <code>user_id</code>, sk <code>ts#post_id</code>), but fan-out volume becomes
        the bill: at ~1M writes/s average, on-demand writes alone are ≈ $1.6M/month. TTL removes expired entries in the
        background, not on time, so reads must filter by <code>ts</code>. Use it for the durable copy of low-volume feeds
        or for author timelines, not as the push target at Twitter scale.
      </>
    ),
  },
  {
    id: 'elasticache-valkey',
    name: 'ElastiCache for Valkey (node-based / Serverless)',
    provider: 'aws',
    category: 'Timeline store',
    values: {
      role: 'Hot timeline cache (sorted sets / lists)',
      fanout: 'ZADD + ZREMRANGEBYRANK (or LPUSH + LTRIM) per write, pipelined',
      lagSignal: 'n/a',
      burstIsolation: false,
      trimDelete: 'Trim on every write; delete = ZREM per timeline or read-time filter',
      costQuirk:
        'Serverless bills GB-hours + ECPUs (100 MB minimum); for tens of TB of steady timelines node-based is usually far cheaper per GB',
      feedFit: 5,
      opsBurden: 2,
    },
    notes: (
      <>
        The canonical timeline cache. Pipeline <code>ZADD</code> + <code>ZREMRANGEBYRANK</code> per page of followers.
        Serverless pricing (GB-hours + ECPUs, 100 MB minimum per cache) suits small or spiky caches; tens of TB of steady
        timelines are much cheaper on reserved nodes. Valkey 8 improved per-key memory efficiency; measure with{' '}
        <code>MEMORY USAGE</code> rather than trusting rules of thumb. (Caching-axis comparison of this service is in M03;
        here only data shape, trimming and per-entry cost.)
      </>
    ),
  },
  {
    id: 'event-hubs',
    name: 'Event Hubs',
    provider: 'azure',
    category: 'Fan-out transport',
    values: {
      role: 'Post event stream → fan-out consumers',
      fanout: 'Partitioned log; consumers page through followers',
      lagSignal: 'Consumer lag = last enqueued sequence − checkpoint (you build the dashboard)',
      burstIsolation: false,
      trimDelete: 'Time-based retention',
      costQuirk:
        'Throughput/processing units per namespace; a celebrity’s fan-out pages keyed by author land on one partition',
      feedFit: 3,
      opsBurden: 2,
    },
    notes: (
      <>
        A partitioned log like Kafka. If fan-out pages are keyed by author, a celebrity’s pages pile onto one partition and
        one consumer; key by follower shard instead. Consumer lag is not a single built-in number per consumer group;
        derive it from checkpoints vs each partition’s last enqueued sequence number.
      </>
    ),
  },
  {
    id: 'cosmos-changefeed',
    name: 'Cosmos DB + change feed',
    provider: 'azure',
    category: 'Timeline store',
    values: {
      role: 'Post store whose change feed drives fan-out; also timeline container',
      fanout: 'Change feed processor / Functions trigger per write',
      lagSignal: 'Change feed estimator (lag per lease)',
      burstIsolation: false,
      trimDelete:
        'Latest-version mode emits no deletes: use a soft-delete flag + TTL, or all-versions-and-deletes mode (requires continuous backup)',
      costQuirk: 'Every fan-out write costs RUs; a 1 KB write ≈ 5+ RU depending on indexing',
      feedFit: 3,
      opsBurden: 1,
    },
    notes: (
      <>
        The post container’s change feed is a clean trigger for fan-out (no dual write from the post service). Gotcha for
        this chapter: latest-version mode doesn’t emit deletes, so post deletes need a soft-delete flag (then TTL) to reach
        the fan-out path; all-versions-and-deletes mode exists but requires continuous backup. Every fan-out write costs
        RUs, which makes push expensive.
      </>
    ),
  },
  {
    id: 'azure-managed-redis',
    name: 'Azure Managed Redis',
    provider: 'azure',
    category: 'Timeline store',
    values: {
      role: 'Hot timeline cache',
      fanout: 'Sorted sets / lists, same commands as Valkey',
      lagSignal: 'n/a',
      burstIsolation: false,
      trimDelete: 'Same as Redis',
      costQuirk: 'Successor to Azure Cache for Redis (retirements 2027–2028); size by RAM per SKU',
      feedFit: 5,
      opsBurden: 2,
    },
    notes: (
      <>
        Same data structures and trimming patterns as Valkey. Plan new builds on Managed Redis because Azure Cache for
        Redis tiers retire (Enterprise March 2027, Basic/Standard/Premium September 2028).
      </>
    ),
  },
  {
    id: 'pubsub',
    name: 'Pub/Sub',
    provider: 'gcp',
    category: 'Fan-out transport',
    values: {
      role: 'Post events → fan-out subscribers',
      fanout: 'Topic → subscriptions; flow control per subscriber',
      lagSignal: 'subscription/oldest_unacked_message_age',
      burstIsolation: false,
      trimDelete: 'Retention up to 7 days on subscriptions (indicative)',
      costQuirk: 'Ordering keys cap publish at 1 MBps per key, and a redelivery replays every later message for that key',
      feedFit: 4,
      opsBurden: 1,
    },
    notes: (
      <>
        Alert on <code>oldest_unacked_message_age</code> as the freshness SLO. Avoid ordering keys for fan-out: each key is
        capped at 1 MBps publish, push subscriptions allow one outstanding message per key, and redelivering one message
        redelivers every later message for that key. Per-follower ordering isn’t needed because timelines sort by post
        id/time anyway.
      </>
    ),
  },
  {
    id: 'bigtable-timeline',
    name: 'Bigtable timeline rows',
    provider: 'gcp',
    category: 'Timeline store',
    values: {
      role: 'Durable timelines: row = user, cells = post ids',
      fanout: 'Row mutations; batch MutateRows',
      lagSignal: 'n/a',
      burstIsolation: false,
      trimDelete:
        'GC policies (max versions / max age) apply asynchronously, so trimmed cells can still be returned: filter at read',
      costQuirk: 'Node-hours + storage; one user’s row is one tablet (whale followee lists are M01)',
      feedFit: 4,
      opsBurden: 1,
    },
    notes: (
      <>
        Row = user, cell qualifier = reverse timestamp or post id, with a max-versions or max-age GC policy for trimming.
        GC is asynchronous, so trimmed or expired cells can still appear: always apply a read filter (limit cells per row,
        timestamp range). Row and tablet limits were covered in M01.
      </>
    ),
  },
  {
    id: 'memorystore-valkey',
    name: 'Memorystore for Valkey',
    provider: 'gcp',
    category: 'Timeline store',
    values: {
      role: 'Hot timeline cache',
      fanout: 'Sorted sets / lists',
      lagSignal: 'n/a',
      burstIsolation: false,
      trimDelete: 'Same as Redis',
      costQuirk: 'Shard count fixed range; cluster mode chosen at creation',
      feedFit: 5,
      opsBurden: 2,
    },
    notes: (
      <>
        Same sorted-set and list patterns as Valkey elsewhere. The shard count sits in a fixed range and cluster mode is
        chosen at creation, so size the timeline fleet for growth up front. Caching-axis behaviour is in M03.
      </>
    ),
  },
  {
    id: 'kafka',
    name: 'Apache Kafka',
    provider: 'oss',
    category: 'Fan-out transport',
    values: {
      role: 'Post log → fan-out consumer group (Twitter/LinkedIn style)',
      fanout: 'Consumers expand author → follower pages; re-publish pages keyed by follower shard',
      lagSignal: 'Consumer lag (records-lag-max, or Burrow)',
      burstIsolation: false,
      trimDelete: 'Retention by time/size; compaction keeps latest per key',
      costQuirk: 'Keying fan-out pages by author serialises a celebrity’s burst on one partition; key by follower shard',
      feedFit: 4,
      opsBurden: 4,
    },
    notes: (
      <>
        The usual fan-out backbone (post log → consumers that expand follower lists in pages, Twitter’s “4k destinations at
        a time”). Consumer lag is the freshness SLO. Queue internals are M05; the feed-specific trap is partition-key
        choice for fan-out pages.
      </>
    ),
  },
  {
    id: 'redis-valkey',
    name: 'Redis / Valkey (self-managed)',
    provider: 'oss',
    category: 'Timeline store',
    values: {
      role: 'Hot timeline cache',
      fanout: 'ZADD/ZREMRANGEBYRANK, Lua or pipeline per page of followers',
      lagSignal: 'n/a',
      burstIsolation: false,
      trimDelete: 'Trim per write; sorted sets above 128 entries leave listpack encoding (~3× memory)',
      costQuirk:
        '800-entry timelines exceed zset-max-listpack-entries 128: either tune it, use lists, or pay the skiplist overhead',
      feedFit: 5,
      opsBurden: 3,
    },
    notes: (
      <>
        Sorted sets switch from compact listpack to skiplist+hash above 128 entries or 64-byte members by default,
        roughly tripling per-entry memory (third-party estimates: ≈ 29 B vs ≈ 136 B per element; measure). Twitter built
        custom list structures in its Redis fork for this reason. 800-entry timelines × hundreds of millions of users make
        encoding choice a seven-figure decision.
      </>
    ),
  },
  {
    id: 'scylla-cassandra',
    name: 'ScyllaDB / Cassandra timeline tables',
    provider: 'oss',
    category: 'Timeline store',
    values: {
      role: 'Durable timelines (Bluesky uses ScyllaDB)',
      fanout: 'One partition per user, clustering by time desc',
      lagSignal: 'n/a',
      burstIsolation: false,
      trimDelete:
        'DELETE-based trimming creates tombstones; reads abort past tombstone_failure_threshold (Cassandra default 100,000). Prefer TTL + time-window compaction',
      costQuirk: 'Hardware + people; write-heavy fan-out suits LSM storage',
      feedFit: 4,
      opsBurden: 4,
    },
    notes: (
      <>
        One partition per user with clustering by time desc is a natural timeline. Trimming with <code>DELETE</code>{' '}
        creates tombstones that slow reads and eventually abort them; write timeline entries with a TTL and use time-window
        compaction so expiry drops whole SSTables. Bluesky’s timelines live here and its lossy fan-out (see Real-World
        Blogs) is about write fan-in to one user’s partition.
      </>
    ),
  },
];

export const matrixFootnote =
  'Limits and prices checked Dec 2026 against vendor docs; indicative, verify against current docs. Ratings are the author’s judgement.';

// ===========================================================================
// §4 AI-systems angle

export interface AiRow {
  concept: string;
  text: string;
}

export const aiRows: AiRow[] = [
  {
    concept: 'Recommendation feeds are pull with a candidate budget',
    text: '“For You” style feeds generate candidates at read time from several sources (follow graph, embedding ANN retrieval over a vector index, trending), then rank a bounded set (on the order of a thousand candidates). The merge cap and ranking-candidate knobs in this simulator are exactly that budget: more candidates raise relevance and p99 together.',
  },
  {
    concept: 'LLM rankers move cost to the read path',
    text: 'Using transformer or LLM-based rankers (LinkedIn’s 2026 feed update describes LLM-augmented generative recommenders) multiplies per-candidate cost by orders of magnitude, which pushes designs back toward precomputation: cache scored candidates per user, rank incrementally, or distil to a cheaper model for the online path.',
  },
  {
    concept: 'Embedding refresh is fan-out on write',
    text: 'When a user’s or post’s embedding changes, every precomputed artifact that depends on it (candidate caches, ANN index entries) must be updated: the same push-vs-pull decision, with re-indexing cost instead of timeline writes.',
  },
  {
    concept: 'RAG retrieval fan-in has the same tail math',
    text: 'Querying k shards of a vector index and merging top-k results is a pull merge: p99 ≈ μ·(ln k + 4.6), so hedged requests (LinkedIn FollowFeed’s broker sends duplicate requests to replicas) and shard-count limits matter just as much.',
  },
  {
    concept: 'Agent activity feeds and notifications',
    text: 'Multi-agent systems that publish events to many subscribers (agent → team dashboards) face the same celebrity problem when one orchestrator emits to thousands of watchers; read-time merge for high-fan-out publishers keeps the write path bounded.',
  },
];

// ===========================================================================
// §5 Flawed design doc: RFC-142 Pulse

export const doc: DesignDoc = {
  title: 'RFC-142: Pulse, the home feed for Lumen',
  author: 'Priya R. (Feed Platform)',
  status: 'In review',
  date: '2026-11-24',
  reviewers: ['Trust & Safety', 'SRE', 'Mobile'],
  sections: [
    {
      heading: 'Context',
      blocks: [
        {
          type: 'p',
          content: [
            'Lumen has 180M registered creators and fans, ',
            'with the largest creator at 60M followers. ',
            'Today the home feed is a SQL query over followed accounts, ',
            'and its p99 is above 2 s for heavy users. ',
            'Pulse replaces it ',
            'with precomputed timelines.',
          ],
        },
      ],
    },
    {
      heading: 'Publishing',
      blocks: [
        {
          type: 'p',
          content: [
            'When a post is created, the post service writes it to the posts database ',
            'and emits an event. ',
            {
              flawId: 'F1',
              text: 'Every new post is fanned out on write to all followers’ timelines through a single shared queue, so the read path stays a single cache lookup for everyone. ',
            },
            'Fan-out workers ',
            'autoscale on CPU.',
          ],
        },
      ],
    },
    {
      heading: 'Timeline storage',
      blocks: [
        {
          type: 'p',
          content: [
            'Timelines live in a Redis cluster ',
            'with three replicas per shard. ',
            {
              flawId: 'F2',
              text: 'Each timeline stores the latest 800 fully rendered post objects, including text, media URLs and counts, for every registered user so the feed never touches the posts database. ',
            },
            'Entries older than 800 ',
            'are trimmed on write.',
          ],
        },
      ],
    },
    {
      heading: 'Reading and pagination',
      blocks: [
        {
          type: 'p',
          content: [
            'The feed service fetches the timeline, ',
            'scores it with the engagement model ',
            'and returns twenty items. ',
            {
              flawId: 'F3',
              text: 'Clients page with ?page=N&size=20, and each page request re-ranks the full timeline and returns items at offset N × 20. ',
            },
            'Pull-to-refresh simply ',
            'requests page 0 again.',
          ],
        },
      ],
    },
    {
      heading: 'Safety',
      blocks: [
        {
          type: 'p',
          content: [
            'Deleted posts are removed ',
            'by a cleanup job. ',
            {
              flawId: 'F4',
              text: 'Unfollows and blocks are applied by the fan-out service to new posts only; existing entries age out of the 800-item window naturally. ',
            },
            'Muted words ',
            'are filtered on the client.',
          ],
        },
      ],
    },
    {
      heading: 'Rollout',
      blocks: [
        {
          type: 'p',
          content: [
            'Dual-run old and new feeds for 5% of users ',
            'and compare engagement, ',
            'then ramp by region over three weeks. ',
            'Rollback is a feature flag.',
          ],
        },
      ],
    },
  ],
};

export const flaws: DesignFlaw[] = [
  {
    id: 'F1',
    title: 'Push for every account through one shared FIFO queue',
    severity: 'critical',
    category: 'Fan-out strategy',
    comment: (
      <>
        A 60M-follower creator’s post is 60M timeline writes. In a single shared queue every other creator’s post waits
        behind that burst, so feed freshness for all users degrades to minutes whenever a top creator posts, which is
        exactly when engagement peaks. Autoscaling on CPU won’t help: fan-out workers are I/O-bound on Redis writes, and new
        workers arrive after the burst has done its damage.
      </>
    ),
    fix: (
      <>
        Hybrid fan-out: push for accounts below a follower threshold (chosen from the write-vs-read frontier, with
        hysteresis), pull-and-merge at read time for accounts above it. Isolate large fan-outs in their own lane or a fair
        queue keyed by author. Alert and scale on queue age (consumer lag), not CPU, and state a freshness SLO.
      </>
    ),
  },
  {
    id: 'F2',
    title: 'Hydrated entries for every registered user',
    severity: 'critical',
    category: 'Cache sizing',
    comment: (
      <>
        180M timelines × 800 × ~1 KB × 3 replicas is ≈ 430 TB of RAM, about 16× an id-only design, and most of it belongs
        to users who haven’t opened the app in months. Hydrated copies also make every edit, like-count change and delete a
        re-fan-out to millions of timelines: a deleted post stays visible until that finishes, and counts are always stale.
        “Never touches the posts database” is bought with the largest line item in the budget.
      </>
    ),
    fix: (
      <>
        Store <code>(post_id, author_id)</code> only (≈ 64 B per entry with structure overhead) and hydrate the 20 visible
        posts with a multiget from a post cache, which also enforces deletes and edits at read time. Cache timelines only
        for users active in the last N days; rebuild a returning user’s timeline on demand by merging followees.
      </>
    ),
  },
  {
    id: 'F3',
    title: 'Offset pagination over a re-ranked feed',
    severity: 'major',
    category: 'Read path / API',
    comment: (
      <>
        Ranking runs again for every page while new posts arrive and scores change, so offset 40 of the second request is
        not offset 40 of the first: users see duplicates and silently miss posts. Re-scoring 800 items per page multiplies
        ranking cost by the number of pages scrolled, and deep offsets get slower.
      </>
    ),
    fix: (
      <>
        Rank once per session and return an opaque cursor that encodes the ranked snapshot (or the last seen post id and
        score) with a short TTL. Use separate “new since cursor” requests for pull-to-refresh so new posts are prepended,
        not interleaved into pages already seen.
      </>
    ),
  },
  {
    id: 'F4',
    title: 'Unfollows and blocks don’t touch existing entries',
    severity: 'major',
    category: 'Trust & safety / propagation',
    comment: (
      <>
        After a block, the blocked user’s posts remain in the victim’s feed until 800 newer posts push them out, which for a
        light user can be weeks. That’s a Trust &amp; Safety incident, not a freshness nit. The same pattern leaks posts
        from accounts a user unfollowed or that went private.
      </>
    ),
    fix: (
      <>
        Enforce relationships at read time: filter candidates against the reader’s block, mute and follow sets (cached,
        bloom-filtered) before ranking and hydration. Purge existing entries asynchronously as cleanup, not as the
        enforcement mechanism. Treat deletes the same way: a tombstone checked at hydration, with fan-out deletion only to
        reclaim space.
      </>
    ),
  },
];

// ===========================================================================
// §6.1 Estimation

export const estimate: EstimationExercise = {
  id: 'mastery-04-news-feed-fanout-sizing',
  kind: 'estimate',
  difficulty: 'core',
  title: 'Size the fan-out fleet and timeline cache for a hybrid feed',
  prompt: 'Size the fan-out fleet at peak, the timeline cache in both entry formats, and the time to push one mega-post.',
  givens: [
    '400M monthly users; 50% were active in the last 30 days and get a cached timeline.',
    'Mean follows (= mean followers) 300.',
    '8,000 posts/s average; peak is 3× average.',
    'Hybrid: accounts with ≥ 1M followers hold 15% of all follower edges and are pulled at read time.',
    'One fan-out worker sustains 8,000 timeline writes/s; run workers at ≤ 70% at peak.',
    'Timeline entry: 8 B post id + 8 B author id + 48 B structure overhead = 64 B. Hydrated entry: 1,000 B post + 64 B = 1,064 B. 800 entries per timeline, 3 replicas.',
    'The largest account has 120M followers.',
    'Decimal units (1 TB = 1e12 B).',
  ],
  inputs: [
    {
      id: 'peakWrites',
      label: 'Peak fan-out writes/s (hybrid)',
      unit: 'writes/s',
      answer: 3_060_000,
      tolerance: 1.3,
      hint: '24k posts/s × 300 × 0.85 × 0.5',
    },
    {
      id: 'workers',
      label: 'Fan-out workers at ≤ 70% utilisation',
      unit: 'workers',
      answer: 547,
      tolerance: 1.3,
      hint: 'peak writes / (8,000 × 0.7)',
    },
    {
      id: 'ramIds',
      label: 'Timeline cache RAM, IDs only',
      unit: 'TB',
      answer: 30.7,
      tolerance: 1.3,
      hint: '200M × 800 × 64 B × 3',
    },
    {
      id: 'ramHydrated',
      label: 'Timeline cache RAM, hydrated',
      unit: 'TB',
      answer: 511,
      tolerance: 1.3,
      hint: 'Same with 1,064 B entries',
    },
    {
      id: 'celebSeconds',
      label: 'Seconds to push one post from the 120M account using only the 30% spare capacity',
      unit: 's',
      answer: 46,
      tolerance: 1.5,
      hint: '60M active followers ÷ (547 × 8,000 × 0.3)',
    },
  ],
  solution: (
    <ol className="list-decimal space-y-2 pl-4">
      <li>
        Peak posts: <code>8,000 × 3 = 24,000/s</code>. Pushed edges: <code>1 − 0.15 = 0.85</code>. Cached followers:{' '}
        <code>× 0.5</code>. Writes: <code>24,000 × 300 × 0.85 × 0.5 = 3,060,000/s</code>.
      </li>
      <li>
        Workers: <code>3.06M / (8,000 × 0.7) = 546.4</code> → <strong>547</strong>.
      </li>
      <li>
        Timelines cached: <code>400M × 0.5 = 200M</code>. RAM: <code>200M × 800 × 64 × 3 = 3.072e13 B ≈ 30.7 TB</code>.
      </li>
      <li>
        Hydrated: <code>200M × 800 × 1,064 × 3 = 5.107e14 B ≈ 511 TB</code> (≈ 16.6× more).
      </li>
      <li>
        Celebrity push: active followers <code>120M × 0.5 = 60M</code>. Spare at peak:{' '}
        <code>547 × 8,000 × 0.3 ≈ 1.31M/s</code>. Time: <code>60M / 1.31M ≈ 46 s</code>, and in a shared FIFO queue every
        other post waits behind it (<code>60M / 4.38M ≈ 14 s</code> even using the whole fleet).
      </li>
      <li>
        Staff sanity check: (a) without the hybrid the 15% celebrity share adds <code>24k × 300 × 0.15 × 0.5 = 540k</code>{' '}
        writes/s and ~97 more workers, and those writes arrive in bursts rather than smoothly; (b) average fan-out is ≈
        1.02M writes/s, so a DynamoDB push target would cost ≈ <code>1.02M × 2.592e6 s / 1e6 × $0.625 ≈ $1.65M/month</code>{' '}
        in writes alone, which is why timelines live in RAM with a durable log to replay from; (c) 30.7 TB at ≈
        $10/GB-month is ≈ $307k/month, versus ≈ $5.1M for hydrated; (d) at 24k posts/s a 5 s freshness SLO means the queue
        may never hold more than ≈ <code>5 × 4.38M ≈ 22M</code> writes, which a single pushed mega-post already exceeds.
      </li>
    </ol>
  ),
};

// ===========================================================================
// §6.2 Defend drills

export const drills: DefendExercise[] = [
  {
    id: 'mastery-04-news-feed-celebrity-threshold',
    kind: 'defend',
    difficulty: 'staff',
    title: 'Pick the celebrity threshold',
    prompt: '“You chose hybrid fan-out. How do you pick the celebrity threshold, and what happens to an account that crosses it?”',
    rubric: [
      {
        criterion: 'Threshold choice',
        midLevel: '“1M followers, like Twitter.”',
        signal:
          'Derived from the frontier: fan-out writes/s fall as T drops, read fan-in (1 + celebrity follows per reader) and post-store load rise. Picks the knee using follower skew and read rate, and caps celebrity follows merged per reader.',
        redFlag: '“Pull for everyone above 10k followers” with no read-side cost estimate.',
      },
      {
        criterion: 'Transitions',
        midLevel: '—',
        signal:
          'Hysteresis (e.g. promote at T, demote at 0.5 T); on promotion stop pushing and let entries age out; on demotion backfill recent posts into followers’ timelines lazily or rely on merge until the window fills.',
      },
      {
        criterion: 'Hot keys',
        midLevel: '—',
        signal:
          'A celebrity’s author timeline becomes a hot read key (R × share of readers following); serve from per-host L1 / replicated cache (M03, M01).',
      },
      {
        criterion: 'Reverse case',
        midLevel: '—',
        signal:
          'Users who follow very many accounts stress the write side of one timeline partition; Bluesky probabilistically drops fan-out writes for them (lossy timelines) or pulls for them instead.',
      },
      {
        criterion: 'Alternatives to followers as the metric',
        midLevel: '—',
        signal:
          'Use expected active followers × post rate, not raw follower count; a 10M-follower dormant account is cheap.',
      },
    ],
    modelAnswer:
      'I treat T as a knob on a frontier. Writes/s = posts/s × mean followers × (1 − celebrity edge share) × active fraction, and the read side is 1 + (celebrity follows per reader) parallel pulls plus hydration, whose p99 grows like ln k and whose store load is reads × k. I plot both against T using our follower distribution and choose the knee, usually where pulled sources per read stay in the low tens, and I cap celebrity merges per reader. The metric is active followers × post rate, not raw followers. Accounts move between modes with hysteresis; on promotion we stop pushing and their existing entries age out; on demotion the read merge covers them until pushed entries fill the window. Celebrity author timelines are hot keys, so they sit in a per-host L1 cache. I’d also check the reverse case: a user following 100k accounts makes their own timeline partition hot, which Bluesky handled by deliberately dropping a fraction of fan-out writes to that timeline.',
  },
  {
    id: 'mastery-04-news-feed-freshness-slo',
    kind: 'defend',
    difficulty: 'core',
    title: 'Freshness alarms fire whenever a top creator posts',
    prompt: '“Feed freshness alarms fire every time a top creator posts. The fan-out workers are at 40% CPU. What’s happening and what do you change?”',
    rubric: [
      {
        criterion: 'Diagnosis',
        midLevel: '“Add more workers / autoscale.”',
        signal:
          'The burst of B writes sits ahead of everyone in a FIFO queue; workers are I/O-bound on cache writes so CPU is the wrong signal. Normal-post lag ≈ B / capacity while the burst drains.',
      },
      {
        criterion: 'Signal',
        midLevel: '—',
        signal: 'Freshness SLO = queue age / consumer lag p99 (e.g. ≤ 5 s); scale and page on that.',
      },
      {
        criterion: 'Isolation',
        midLevel: '—',
        signal:
          'Separate lane or fair queue keyed by author (SQS fair queues, per-author priority), page large fan-outs into chunks, and accept that the celebrity’s own delivery gets slower.',
      },
      {
        criterion: 'Structural fix',
        midLevel: '—',
        signal: 'Hybrid: above the threshold, don’t fan out at all; merge at read.',
      },
      {
        criterion: 'Data/Infra framing',
        midLevel: '—',
        signal:
          'It’s a stream job: capacity planning in writes/s with headroom for the largest expected burst, replay from log retention after an outage, poison-message handling.',
      },
    ],
    modelAnswer:
      'CPU at 40% while freshness alarms fire says the bottleneck isn’t CPU: fan-out workers are I/O-bound on cache writes, and the symptom is a head-of-line block. A top creator’s post is tens of millions of writes ahead of everyone else in one FIFO queue, so normal posts wait roughly burst ÷ fleet capacity. I’d alert and scale on queue age (consumer lag) against a stated SLO, not CPU. Short term, split large fan-outs into pages on their own lane or a fair queue keyed by author, accepting a slower celebrity delivery. The structural fix is hybrid: above a follower threshold we stop fanning out and merge those authors at read time, which removes the burst entirely. Capacity planning is then writes/s with headroom for the largest remaining burst, plus replay from log retention after an outage.',
  },
  {
    id: 'mastery-04-news-feed-b2b-activity-feed',
    kind: 'defend',
    difficulty: 'core',
    title: 'Activity feed for a B2B SaaS',
    prompt: '“Our B2B SaaS (2M users across 40k companies) wants an activity feed showing events from people and projects you follow. Design it.”',
    rubric: [
      {
        criterion: 'Scope',
        midLevel: '“Kafka, Redis timelines and fan-out workers, like Twitter.”',
        signal: 'Estimates first: follows per user (tens), reads/s (low thousands), event rate; concludes pull in SQL is enough.',
        redFlag: 'Building Twitter’s architecture for a feed with 2M users.',
      },
      {
        criterion: 'Query design',
        midLevel: '—',
        signal:
          'events(actor_id, created_at DESC) covering index, WHERE actor_id = ANY($followed) ORDER BY created_at DESC LIMIT 20 with keyset pagination; tenant id in every key; read replica if needed.',
      },
      {
        criterion: 'Cost of push',
        midLevel: '—',
        signal:
          'Pushing means writing per follower and per-tenant storage growth for no latency win at this scale; precompute only for heavy readers if p99 demands it.',
      },
      {
        criterion: 'Permissions',
        midLevel: '—',
        signal:
          'Feed items must respect project ACLs at read time; precomputed timelines would leak access changes (same issue as blocks).',
      },
      {
        criterion: 'Exit criteria',
        midLevel: '—',
        signal:
          'Names the metrics that would trigger a move to push (p99 of the merge query, follows per user > ~500, read QPS) instead of building it now.',
      },
    ],
    modelAnswer:
      'I’d size it first: 2M users following tens of actors each, a few thousand feed reads per second, and a modest event rate. That is a small fan-in, so I’d build fan-out on read in SQL: a covering index on events(actor_id, created_at DESC) and a query of the form WHERE actor_id = ANY(followed) ORDER BY created_at DESC LIMIT 20, with keyset pagination and the tenant id in every key, on a read replica if needed. Permissions are enforced at read time against the project ACLs, which a precomputed timeline would get wrong the moment access changes. Pushing would add per-follower writes and storage for no latency win at this scale. I’d write down the exit criteria that would make me revisit: p99 of the merge query, follows per user above ~500, or read QPS growth, and only then precompute for heavy readers.',
  },
];

// ===========================================================================
// §7 Verified reading room

export interface Reading {
  title: string;
  source: string;
  url: string;
  extra?: { label: string; url: string };
  takeaway: string;
}

export const READING_VERIFIED_ON = '2026-12-02';

export const readings: Reading[] = [
  {
    title: 'Feeding Frenzy: Selectively Materializing Users’ Event Feeds',
    source: 'Silberstein, Terrace, Cooper, Ramakrishnan · SIGMOD 2010, Yahoo! Research (DOI 10.1145/1807167.1807257)',
    url: 'https://sns.cs.princeton.edu/assets/papers/2010-sigmod-silberstein.pdf',
    takeaway:
      'Treats the feed as a view-materialisation problem and decides push vs pull per producer/consumer pair, comparing the producer’s event rate with the consumer’s query rate, with a tunable push threshold. That per-pair decision is the formal basis of the hybrid celebrity threshold: high-rate or high-fan-out producers are pulled at query time, the rest are materialised.',
  },
  {
    title: 'Timelines at Scale',
    source: 'Raffi Krikorian (Twitter) · QCon SF 2012, InfoQ',
    url: 'https://www.infoq.com/presentations/Twitter-Timeline-Scalability/',
    extra: {
      label: 'Written summary (HighScalability)',
      url: 'https://highscalability.com/the-architecture-twitter-uses-to-deal-with-150m-active-users/',
    },
    takeaway:
      'Twitter fanned tweets into Redis home timelines (max 800 entries, 3 replicas, active users only) to serve ~300k timeline reads/s from memory, rebuilding inactive users’ timelines on demand. It worked for the common case, but a 31M-follower account’s tweet could take up to 5 minutes to fan out against a 5-second delivery target, which is why Twitter moved high-value accounts toward merging at read time (a stated plan in the talk, not a shipped fix).',
  },
  {
    title: 'When Imperfect Systems are Good, Actually: Bluesky’s Lossy Timelines',
    source: 'Jaz (Bluesky) · Feb 2025',
    url: 'https://jazco.dev/2025/02/19/imperfection/',
    takeaway:
      'Bluesky fans out post references into per-user timeline partitions in ScyllaDB; users following hundreds of thousands of accounts turned their partitions into hot shards and made fan-out jobs take 5–10 minutes. Probabilistically dropping writes to those timelines (loss_factor = min(2000 / follows, 1), follow counts cached in Redis) cut fan-out p99 by over 96% at a cost users following that many accounts can’t notice.',
  },
  {
    title: 'FollowFeed: LinkedIn’s Feed Made Faster and Smarter',
    source: 'LinkedIn Engineering · Mar 2016',
    url: 'https://www.linkedin.com/blog/engineering/feed/followfeed-linkedin-s-feed-made-faster-and-smarter',
    extra: {
      label: 'Original URL (redirects)',
      url: 'https://engineering.linkedin.com/blog/2016/03/followfeed--linkedin-s-feed-made-faster-and-smarter',
    },
    takeaway:
      'LinkedIn chose fan-out-on-read because push would have stored 62× more data and couldn’t rank per query; a 720-partition timeline index with hedged requests to replicas made pull fast (feed p99 down 5×, half the servers). It worked because the pull path was purpose-built for fan-in and tail latency, which is the precondition the “Just query at read time” preset violates.',
  },
  {
    title: 'Serving Facebook Multifeed: Efficiency, performance gains through redesign',
    source: 'Meta Engineering · Mar 2015',
    url: 'https://engineering.fb.com/2015/03/10/production-engineering/serving-facebook-multifeed-efficiency-performance-gains-through-redesign/',
    takeaway:
      'News Feed’s aggregators (CPU-heavy ranking) were co-located with leaves (memory-heavy indexes of recent actions), so a heavy request from a user with many friends could spike CPU and destabilise the leaf beside it. Disaggregating them into separately sized tiers (CPU:RAM 20:20 → 20:5) gave ~40% efficiency and ~10% lower latency, showing that read-time merge-and-rank needs its own scaling unit.',
  },
];

export const supplementaryReadings: Reading[] = [
  {
    title: 'Amazon SQS fair queues',
    source: 'AWS docs, 2025',
    url: 'https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-fair-queues.html',
    takeaway: 'Noisy-neighbour isolation for celebrity fan-out pages.',
  },
  {
    title: 'Order messages (Pub/Sub)',
    source: 'Google Cloud docs',
    url: 'https://docs.cloud.google.com/pubsub/docs/ordering',
    takeaway: '1 MBps per ordering key; oldest_unacked_message_age for hot keys.',
  },
];
