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
  { key: 'lagSignal', label: 'Backlog / freshness signal', description: 'Metric you alert on to track feed freshness SLOs' },
  {
    key: 'burstIsolation',
    label: 'Isolates a celebrity burst',
    kind: 'boolean',
    description: 'Built-in mechanism to stop one high-fan-out producer delaying everyone else',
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
        SNS broadcasts a publish event to subscribed queues (12.5M subscriptions per standard topic, indicative), but
        expanding that event across each follower’s timeline is still your worker’s loop. SQS fair queues (July 2025)
        detect when one noisy group holds a disproportionate share of in-flight messages and automatically prioritize
        quiet groups—so tagging a celebrity’s fan-out pages with the author as <code>MessageGroupId</code> stops them
        from inflating wait time (dwell time) for normal users. Fair queues do not throttle or drop the noisy author, and
        on standard queues the group id does not enforce strict FIFO ordering. SNS standard topics pass group ids
        through cleanly.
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
        Works cleanly as a durable timeline table (partition key <code>user_id</code>, sort key <code>ts#post_id</code>),
        but write-amplification turns directly into cloud spend: at ~1M fan-out writes/s average, on-demand Write
        Request Units (WRUs) alone cost ≈ $1.6M/month. DynamoDB TTL removes expired rows asynchronously in the
        background (not at the exact second of expiry), so readers must still filter out old items by <code>ts</code>.
        Good for low-volume durable feeds or per-author outboxes, not as a Twitter-scale push target.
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
        The canonical hot timeline cache. For each batch of followers, workers pipeline <code>ZADD</code> (insert post
        ID scored by timestamp) plus <code>ZREMRANGEBYRANK</code> (drop entries beyond rank 800) so network round trips
        are amortized across hundreds of timelines. Serverless billing (GB-hours + Elastic Cache Processing Units, 100 MB
        minimum) fits small or spiky workloads; tens of TB of steady timelines are much cheaper on reserved node-based
        clusters. Valkey 8 improved per-key memory efficiency—verify real overhead with <code>MEMORY USAGE</code>{' '}
        instead of guessing. (Caching-axis behavior like stampedes and invalidation lives in M03; here we focus on data
        shape, trimming, and per-entry RAM.)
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
        A partitioned append-only log similar to Kafka. The feed-specific trap is the partition key: if you key fan-out
        page jobs by <code>author_id</code>, all 40,000 pages of a celebrity’s post serialize onto a single partition and
        a single consumer thread. Key fan-out pages by follower shard instead so every worker shares the burst. Consumer
        lag is not emitted as one out-of-the-box gauge per consumer group—compute it by subtracting each partition’s
        saved checkpoint from its last enqueued sequence number.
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
        Subscribing fan-out workers to the post container’s change feed avoids the classic dual-write bug (writing to the
        DB and separately hoping a queue publish succeeds). Feed-specific gotcha: Cosmos DB’s default latest-version
        change feed does not emit hard-delete events, so post deletes require writing a soft-delete flag (plus TTL to
        reclaim storage later) or enabling all-versions-and-deletes mode (which requires continuous backup). Because
        every timeline write bills Request Units (RUs), pushing into Cosmos DB gets expensive fast at consumer scale.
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
        Uses the exact same sorted-set (<code>ZADD</code>/<code>ZREMRANGEBYRANK</code>) and list trimming patterns as
        Valkey. Target Azure Managed Redis for all new feed builds because legacy Azure Cache for Redis tiers retire
        starting March 2027 (Enterprise) and September 2028 (Basic/Standard/Premium).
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
        Alert on <code>oldest_unacked_message_age</code> as your feed freshness SLO—it measures how old the oldest
        undelivered fan-out job is. Do not enable ordering keys for fan-out: each ordering key is capped at 1 MBps
        publish throughput, push subscriptions allow only one in-flight message per key, and retrying a single failed
        message forces Pub/Sub to redeliver every subsequent message for that key. Strict queue ordering is unnecessary
        here because timelines sort entries by timestamp or post ID anyway.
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
        Stores each user’s timeline as one wide row whose column qualifiers are reverse timestamps or post IDs, paired
        with a max-versions or max-age garbage-collection (GC) policy to cap length. Because Bigtable GC runs
        asynchronously during compaction, expired or over-limit cells can still come back on reads—always attach a
        read-time filter (cell limit and timestamp window). Tablet sizing and hot-row limits are covered in M01.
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
        Supports the same pipelined sorted-set and list trimming patterns as ElastiCache/self-managed Valkey. Because
        cluster mode is locked at creation time and shard counts sit within a fixed range, size your timeline fleet for
        headroom up front rather than planning an in-place switch later. Caching-axis mechanics live in M03.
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
        The standard high-throughput fan-out backbone: a post topic feeds workers that slice follower lists into pages
        (Twitter fanned out ~4k follower destinations per job) and push them to cache shards. Consumer lag directly
        measures feed freshness. Kafka internals (offsets, rebalancing, retention) belong to M05; the feed-specific
        mistake is keying fan-out jobs by <code>author_id</code> instead of follower shard, which pins a celebrity burst
        onto one partition.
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
        By default, Redis/Valkey stores small sorted sets in a tight byte array (<code>listpack</code>), then converts
        them into a pointer-heavy <code>skiplist + hash table</code> once they exceed 128 entries or 64-byte members—
        roughly tripling RAM per entry (third-party benchmarks cite ≈ 29 B vs ≈ 136 B per element; measure on your
        version). Twitter built custom memory-packed list structures in its Redis fork specifically to avoid this tax.
        Across hundreds of millions of 800-entry timelines, internal data-structure encoding is a seven-figure decision.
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
        One partition per user clustered by <code>created_at DESC</code> maps naturally onto a durable timeline, and
        LSM-tree storage absorbs heavy fan-out writes cheaply. Never trim old entries with explicit <code>DELETE</code>{' '}
        statements: deletes write tombstone markers that force reads to scan past dead rows until queries abort at{' '}
        <code>tombstone_failure_threshold</code>. Instead, write timeline entries with a TTL and Time-Window Compaction
        Strategy (TWCS) so expired time buckets drop whole SSTable files at once. Bluesky runs its timelines here and
        uses lossy fan-out (see Real-World Blogs) to protect single-user partitions when someone follows 100k+ accounts.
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
    text: '“For You” feeds assemble candidates at read time from several generators (follow graph, approximate nearest-neighbor [ANN] vector search over embeddings, trending posts), then rank a capped pool (roughly 500–2,000 candidates). The merge cap and ranking-candidate sliders in this simulator model that exact budget: wider candidate pools improve relevance while pushing p99 up.',
  },
  {
    concept: 'LLM rankers move cost to the read path',
    text: 'Scoring candidates with large transformers or LLM rankers (like LinkedIn’s 2026 LLM-augmented generative recommenders) multiplies per-candidate compute by orders of magnitude. That pushes architectures back toward precomputation: cache scored candidate pools per user offline, re-rank incrementally, or distill the heavy LLM into a small, fast student model for the live read path.',
  },
  {
    concept: 'Embedding refresh is fan-out on write',
    text: 'Whenever a user’s interest vector or a post’s embedding updates, every precomputed artifact derived from it (cached candidate lists, vector index entries) must be refreshed—the exact same push-vs-pull trade-off, paid in re-indexing compute instead of Redis timeline writes.',
  },
  {
    concept: 'RAG retrieval fan-in has the same tail math',
    text: 'Fanning a retrieval query across k vector-index shards and merging top-k chunks obeys the same max-of-k tail law: p99 ≈ μ·(ln k + 4.6). That is why hedged requests (sending a duplicate read to a backup replica if the first is slow, as LinkedIn FollowFeed’s broker does) and strict shard-count limits are essential for low-latency RAG.',
  },
  {
    concept: 'Agent activity feeds and notifications',
    text: 'Multi-agent platforms that broadcast status events from agents to team dashboards hit the same celebrity skew when one orchestrator emits to thousands of watchers; pulling high-fan-out publishers at read time keeps event-pipeline write load bounded.',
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
        A single post from the 60M-follower creator dumps 60M timeline writes into the queue at once. Because every
        author shares one FIFO queue, head-of-line blocking traps normal creators’ posts behind that burst—blowing feed
        freshness out to minutes right when platform traffic peaks. Autoscaling on CPU makes it worse: fan-out workers
        spend most of their time waiting on Redis network I/O (so CPU stays low while lag skyrockets), and new pods spin
        up long after the burst has already breached the freshness SLO.
      </>
    ),
    fix: (
      <>
        Switch to hybrid fan-out: push accounts below a follower threshold (picked from the write-vs-read frontier with
        hysteresis so accounts near the cutoff do not flap), and pull-merge accounts above it at read time. Route large
        remaining fan-outs into a dedicated lane or an author-keyed fair queue (like SQS fair queues). Alert and scale on
        queue age (consumer lag) against an explicit freshness SLO, not worker CPU.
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
        Storing full 1 KB rendered posts for every registered account means 180M timelines × 800 entries × ~1 KB × 3
        replicas ≈ 430 TB of RAM—roughly 16× more memory than an ID-only design, mostly spent on dormant users who have
        not opened the app in months. Worse, copying post text and engagement counts into millions of timelines turns
        every edit, like-count change, or delete into another massive fan-out: deleted text stays visible until that
        background fan-out catches up, and counts go stale immediately. “Never touches the posts database” ends up being
        the single biggest bill in the architecture.
      </>
    ),
    fix: (
      <>
        Store thin <code>(post_id, author_id)</code> pointers only (≈ 64 B/entry including structure overhead) and
        batch-hydrate just the 20 visible posts per page via a multiget from a post cache/store—which also enforces edits
        and delete tombstones immediately on read. Cache timelines only for users active in the last N days and rebuild a
        returning dormant user’s timeline once on demand.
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
        Re-ranking the entire timeline on every page turn while new posts arrive and engagement scores shift means row
        offset 40 on request #2 is a different item than row offset 40 on request #1: users see duplicate posts across
        pages and silently skip others. Re-scoring 800 items on every scroll also multiplies ranker compute by pages
        viewed, and deeper offsets waste progressively more work.
      </>
    ),
    fix: (
      <>
        Rank candidates once at session start, cache the ordered ID list briefly, and return an opaque cursor token
        (encoding the snapshot ID or last-seen post ID and score) with a short TTL. Handle pull-to-refresh with a
        separate “new since top cursor” call so fresh posts prepend cleanly instead of shifting pages already viewed.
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
        Precomputed timelines already contain past posts. If blocking someone only stops future fan-out writes, the
        blocked account’s existing posts stay visible in the victim’s feed until 800 newer posts push them out—which for
        a casual user can take weeks. That is a Trust &amp; Safety incident, not a minor freshness delay, and the exact
        same bug leaks posts after an unfollow or when an account switches to private.
      </>
    ),
    fix: (
      <>
        Enforce safety and graph rules at read time: filter candidate IDs against the reader’s cached block, mute, and
        follow sets (using compact sets or Bloom filters) before ranking and hydration. Run async background purges to
        reclaim cache slots, never as the enforcement boundary. Handle post deletes the same way: check delete
        tombstones at hydration (0 s exposure) and reclaim timeline slots asynchronously.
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
        Peak publish rate: <code>8,000 × 3 = 24,000 posts/s</code>. Share pushed (non-celebrity edges):{' '}
        <code>1 − 0.15 = 0.85</code>. Share of followers with cached timelines: <code>0.5</code>. Total peak fan-out
        writes: <code>24,000 × 300 × 0.85 × 0.5 = 3,060,000 writes/s</code>.
      </li>
      <li>
        Effective capacity per worker at 70% utilisation: <code>8,000 × 0.7 = 5,600 writes/s</code>. Workers needed:{' '}
        <code>3.06M / 5,600 = 546.4</code> → <strong>547</strong>.
      </li>
      <li>
        Active cached timelines: <code>400M × 0.5 = 200M</code>. Thin ID cache RAM across 3 replicas:{' '}
        <code>200M × 800 × 64 B × 3 = 3.072e13 B ≈ 30.7 TB</code>.
      </li>
      <li>
        Hydrated cache RAM: <code>200M × 800 × 1,064 B × 3 = 5.107e14 B ≈ 511 TB</code> (≈ 16.6× more RAM).
      </li>
      <li>
        Celebrity push burst: active followers <code>120M × 0.5 = 60M writes</code>. Fleet’s 30% spare capacity at peak:{' '}
        <code>547 × 8,000 × 0.3 ≈ 1.31M writes/s</code>. Drain time on a separate lane:{' '}
        <code>60M / 1.31M ≈ 46 s</code>. In a shared FIFO queue, even throwing the whole fleet at it stalls normal posts
        for <code>60M / 4.38M ≈ 14 s</code>.
      </li>
      <li>
        Staff sanity check: (a) without hybrid mode, the 15% celebrity edge share adds{' '}
        <code>24k × 300 × 0.15 × 0.5 = 540k writes/s</code> (~97 extra workers), and those writes arrive in violent
        spikes rather than smoothly; (b) average fan-out is ≈ 1.02M writes/s, so pushing directly to on-demand DynamoDB
        would cost ≈ <code>1.02M × 2.592e6 s / 1e6 × $0.625 ≈ $1.65M/month</code> in writes alone—which is why hot
        timelines live in RAM backed by a replayable log; (c) 30.7 TB at ≈ $10/GB-month is ≈ $307k/month vs. ≈ $5.1M for
        hydrated; (d) a 5 s freshness SLO at 4.38M/s fleet capacity allows at most ≈ <code>22M</code> queued writes,
        which one pushed mega-post immediately triples.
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
          'Derives T from the write-vs-read frontier: lowering T cuts fan-out writes/s while raising read fan-in (1 cached timeline + pulled celebrity sources) and post-store load. Picks the knee from actual follower skew and read QPS, and sets a per-reader merge cap.',
        redFlag: '“Pull for everyone above 10k followers” with no read-side cost estimate.',
      },
      {
        criterion: 'Transitions',
        midLevel: '—',
        signal:
          'Uses hysteresis (two cutoffs, e.g. promote to pull at T and demote back to push only at 0.5 T) so accounts hovering near T never flap modes. On promotion, stops pushing and lets old cached entries age out; on demotion, relies on read-time merge until new pushed entries fill the window.',
      },
      {
        criterion: 'Hot keys',
        midLevel: '—',
        signal:
          'Recognizes that pulling a celebrity’s author timeline on millions of feed reads creates a hot read key (R × share of readers following that celebrity); serves it from a per-host L1 cache (M03) or replicated keys (M01).',
      },
      {
        criterion: 'Reverse case',
        midLevel: '—',
        signal:
          'Checks the opposite extreme—users who follow 100k+ accounts concentrate write heat onto their own single timeline partition. Notes Bluesky’s lossy timelines (probabilistically dropping writes to extreme-follow timelines) or switching heavy-follow readers to pull.',
      },
      {
        criterion: 'Alternatives to followers as the metric',
        midLevel: '—',
        signal:
          'Thresholds on expected active followers × posting rate rather than raw follower count; a dormant 10M-follower account generates zero write bursts.',
      },
    ],
    modelAnswer:
      'I treat T as a tunable point on a trade-off frontier, not a fixed constant. Write load is posts/s × mean followers × (1 − celebrity edge share) × active fraction, while read cost is 1 cached timeline plus k parallel celebrity pulls plus hydration—where read p99 grows with ln k and store load scales as reads × k. I plot both curves against T using our real Pareto follower skew and choose the knee where pulled sources per read stay in the low tens, paired with a per-reader cap on celebrity merges. I score accounts by active followers × post rate rather than raw follower count so dormant mega-accounts do not clutter the pull list. When accounts cross T, hysteresis (for example, promote at T, demote at 0.5 T) stops mode flapping: on promotion we stop pushing and let old entries age out; on demotion the read merge covers recent posts until pushed entries fill the cache window. Because a pulled celebrity’s author timeline becomes a hot read key, I serve it from per-host L1 caches (M03) or replicated cache keys (M01). Finally, I check the reverse skew case—users following 100k accounts hammer one timeline partition on write, which you can cap via pull-only mode for that reader or Bluesky-style probabilistic write dropping.',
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
          'Identifies FIFO head-of-line blocking: a burst of B writes sits ahead of normal posts in one shared queue, delaying everyone by ≈ B ÷ fleet capacity. Explains why CPU stays at 40%: workers are I/O-bound waiting on pipelined cache writes, not compute-bound.',
      },
      {
        criterion: 'Signal',
        midLevel: '—',
        signal: 'Defines feed freshness as queue age / consumer lag p99 (e.g. ≤ 5 s) and scales/pages on lag instead of CPU.',
      },
      {
        criterion: 'Isolation',
        midLevel: '—',
        signal:
          'Breaks large fan-outs into paged chunks and moves them to a dedicated lane or author-keyed fair queue (e.g. SQS fair queues), explicitly trading slower celebrity delivery to protect normal-post freshness.',
      },
      {
        criterion: 'Structural fix',
        midLevel: '—',
        signal: 'Moves to hybrid fan-out: stop pushing accounts above threshold T and merge them at read time, eliminating the queue spike altogether.',
      },
      {
        criterion: 'Data/Infra framing',
        midLevel: '—',
        signal:
          'Treats fan-out as a streaming pipeline: plans capacity in writes/s with burst headroom, replays from durable log retention after cache outages, and routes malformed jobs to a dead-letter queue.',
      },
    ],
    modelAnswer:
      'Low worker CPU (40%) during a freshness outage means the workers are I/O-bound on Redis/Valkey network writes, not CPU-starved, and the queue is suffering from FIFO head-of-line blocking. One post from a top creator dumps tens of millions of writes at the front of the shared queue, so every normal post queued behind it waits roughly burst ÷ fleet capacity seconds. First, I switch alerting and autoscaling from CPU to queue age (consumer lag p99) against an explicit freshness SLO (such as ≤ 5 s). As an immediate mitigation, I page large fan-outs into chunks and isolate them onto a separate priority lane or an author-keyed fair queue, accepting slower celebrity delivery so normal users stay fresh. The structural fix is hybrid fan-out: above a follower threshold T we skip fan-out completely and merge those creators at read time, removing the burst at the source. Long term, I size the pipeline in writes/s with spare headroom for the largest pushed account and keep log retention long enough to replay missed writes after a cache incident.',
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
        signal: 'Sizes traffic first: tens of followed actors/projects per user, low thousands of reads/s, modest write rate; concludes SQL fan-out-on-read handles it cleanly.',
        redFlag: 'Building Twitter’s push-cache architecture for a 2M-user B2B app.',
      },
      {
        criterion: 'Query design',
        midLevel: '—',
        signal:
          'Uses a covering index on events(tenant_id, actor_id, created_at DESC), queries WHERE tenant_id = $t AND actor_id = ANY($followed) ORDER BY created_at DESC LIMIT 20 with keyset/cursor pagination (no shifting offsets), and offloads to a read replica if needed.',
      },
      {
        criterion: 'Cost of push',
        midLevel: '—',
        signal:
          'Shows that pushing adds per-follower write amplification and multi-tenant cache complexity for negligible latency gain at this scale; only precomputes for outlier heavy readers if p99 actually degrades.',
      },
      {
        criterion: 'Permissions',
        midLevel: '—',
        signal:
          'Enforces project access-control lists (ACLs) directly at read time; notes that precomputed timelines leak revoked project access just like stale blocks in consumer feeds.',
      },
      {
        criterion: 'Exit criteria',
        midLevel: '—',
        signal:
          'Defines concrete thresholds that would justify revisiting push later (merge query p99 breaching SLO, users following > ~500 entities, or read QPS outgrowing replicas) instead of over-building today.',
      },
    ],
    modelAnswer:
      'I start with the numbers: 2M B2B users across 40k tenants typically follow tens of coworkers and projects, producing a few thousand feed reads/s and a modest event write rate. Because fan-in is tiny, SQL fan-out-on-read is the right design: create a covering index on events(tenant_id, actor_id, created_at DESC), query WHERE tenant_id = $t AND actor_id = ANY($followed) ORDER BY created_at DESC LIMIT 20, use keyset (cursor) pagination instead of OFFSET, and serve from a read replica once read load grows. Crucially, querying at read time checks project permissions (ACLs) live—precomputing timelines into Redis would leak private project events the moment someone is removed from a team. Pushing would buy extra infrastructure, write amplification, and cache-invalidation bugs with no latency win at this scale. I would document clear exit criteria—such as merge query p99 crossing our latency budget, average follows exceeding ~500, or read QPS saturating replicas—before introducing precomputed timelines for heavy readers.',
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
