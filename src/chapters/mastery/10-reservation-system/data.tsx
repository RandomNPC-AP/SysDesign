import type {
  DefendExercise,
  DesignDoc,
  DesignFlaw,
  EstimationExercise,
  MultipleChoiceExercise,
  TradeoffCriterion,
  TradeoffOption,
} from '@/components/lab';

// ===========================================================================
// §1 brief

export const layers = [
  {
    layer: 'Correctness',
    question: 'What makes a double sale impossible?',
    answer:
      'A constraint the database enforces on the row that represents the unit: unique (event_id, seat_id), a conditional UPDATE … WHERE status = \'open\' with a row-count check, or EXCLUDE USING GIST (room WITH =, during WITH &&) for date ranges (verified Dec 2026, Postgres docs). Locks and caches in front are optimisations.',
  },
  {
    layer: 'Hold lifecycle',
    question: 'Who owns a unit between “selected” and “paid”, and when does it come back?',
    answer:
      'A hold is a row with expires_at; availability is computed as status = \'open\' OR expires_at < now() (lazy expiry), so an abandoned hold returns at TTL exactly, not when a sweeper runs. Hold count per buyer is capped; the reserve API is idempotent.',
  },
  {
    layer: 'Admission',
    question: 'How many buyers reach the write path per second?',
    answer:
      'A waiting room releasing W = target_util × C_db / attempts_per_buyer buyers/s, FIFO by arrival token, validated at the edge without a backend call, and closed when remaining inventory ÷ seats-per-order ÷ conversion < queue position.',
  },
];

export const hotelVsSeat =
  'Hotels sell room types per night, so inventory is a counter row (hotel_id, room_type_id, date) → total, reserved, and a 3-night booking updates 3 rows in one transaction (lock them in date order to avoid deadlocks). Overbooking is an explicit policy: reserved + n ≤ total × (1 + overbook%) (Alex Xu uses 10%; from memory). Specific-room or time-slot booking uses a range exclusion constraint instead of counters.';

export const lenses = [
  {
    lens: 'FAANG',
    text: 'A stadium on-sale is billions of requests for ~50–70k seats; the waiting room is admission control sized to the inventory write path, not a UI nicety, and it should tell people when inventory is gone instead of queueing them for nothing (Ticketmaster Eras Tour, 3.5B system requests, 4× previous peak).',
  },
  {
    lens: 'Data / Infra',
    text: 'Inventory syndicated to partner channels is a replicated counter with sync lag: oversell of the last rooms is a function of partner sales rate × sync lag − stop-sell buffer; overbooking and walk policy plus nightly reconciliation are business decisions.',
  },
  {
    lens: 'SaaS',
    text: 'One Postgres with a unique constraint (or EXCLUDE for date ranges), a conditional UPDATE … WHERE status = \'open\', and FOR UPDATE SKIP LOCKED for best-available beats a Redis distributed lock; the lock is at most a latency optimisation, never the source of truth.',
  },
];

export const naive = [
  {
    claim: '“Check availability, then insert the booking.”',
    why: 'Two buyers read “open”, both insert a booking row. Each writes a different row, so neither row lock nor snapshot isolation’s first-updater-wins fires: it is the phantom/write-skew shape from M09. Only a constraint on the unit (unique index, conditional update of the seat row, exclusion constraint) or SERIALIZABLE stops it.',
  },
  {
    claim: '“Best-available = SELECT … ORDER BY rank LIMIT 1 FOR UPDATE.”',
    why: 'Every buyer selects the same head row. Waiters queue behind it; when it commits, Postgres re-checks the WHERE on the locked row, finds it held, and the waiter gets zero rows and retries. Throughput collapses to 1000 / T holds/s however many seats exist. FOR UPDATE SKIP LOCKED makes each buyer take a different row (verified Dec 2026: skips rows locked by others; “not appropriate for general purposes”, intended for queue-like tables).',
  },
  {
    claim: '“A Redis lock per seat makes it safe.”',
    why: 'A lease lock (SET seat:K7 owner NX PX 5000) is released by time, not by the holder. If the holder stalls past the lease (GC, slow payment call inside the lock, container freeze) or the Redis primary fails over before the key replicates, a second buyer acquires the lock and both write. Without a DB constraint behind it, that is a double sale. With one, the lock adds a network hop and a second failure domain for no correctness gain (fencing tokens are M15).',
  },
  {
    claim: '“Holds expire via a cleanup job / store TTL.”',
    why: 'A seat counted as unavailable while any hold row exists is stranded until the sweeper runs. An hourly sweeper adds ~30 min average to a 10 min hold; DynamoDB TTL deletes expired items “typically within a few days” and expired items still appear in reads until deleted (verified Dec 2026, DynamoDB docs). The on-sale shows “sold out” while thousands of seats sit in dead holds, then they reappear in waves.',
  },
  {
    claim: '“Clients retry on timeout; the API is a POST.”',
    why: 'Under load, a reserve that commits after the client’s 3 s timeout is retried and creates a second hold for the same buyer. Without an idempotency key, overload converts directly into stranded inventory and breaches per-buyer limits.',
  },
  {
    claim: '“Autoscale the app tier for the on-sale.”',
    why: 'The bottleneck is the inventory rows, not stateless compute. Autoscaling reacts in minutes; the spike is seconds (SeatGeek: “autoscaling alone can’t absorb sudden spikes”) (verified Dec 2026). More app pods just add more contenders for the same rows.',
  },
  {
    claim: '“Queue everyone fairly.”',
    why: 'A fair queue of 2M people for 28k orders makes 1.95M people wait 30+ minutes to be told “sold out” (Shopify’s first throttle: waits up to 40 min, often to find items sold out) (verified Dec 2026). Inventory-aware admission ends the queue early.',
  },
];

export const tradeoffs = [
  {
    title: 'Where correctness lives: DB constraint vs distributed lock vs single writer',
    mid: '“Use a distributed lock (Redis/ZooKeeper) on the seat.”',
    signal:
      'The unit’s row is the serialisation point; a unique/exclusion constraint or conditional update is the guard, idempotent and crash-safe; a single-writer queue per event (Kafka partition / SQS FIFO message group) is the alternative when the write path must be totally ordered or the store has no constraints, at the cost of an async “pending” UX and a per-event throughput ceiling; a Redis lock is only a latency shortcut and must never be the only guard.',
  },
  {
    title: 'Hold TTL and expiry mechanics vs conversion and stranded inventory',
    mid: '“Hold for 10 minutes.”',
    signal:
      'TTL is a trade between payment completion (3-D Secure, wallets) and inventory velocity; abandoned holds = hold rate × (1 − conversion) are stranded for TTL + expiry delay (Little’s law); lazy expiry in the availability predicate makes delay 0; time to sell 99% ≈ k × (TTL + delay) with k = ln 100 / ln(1/(1 − c)) release waves; cap holds per buyer and shorten TTL for bot-like behaviour.',
  },
  {
    title: 'Admission control vs fairness vs honesty',
    mid: '“Add a queue page.”',
    signal:
      'Release rate is derived from the inventory write path (W = u·C/a), not from web capacity; tokens are signed and checked at the edge so the queue survives backend failure (Cloudflare, SeatGeek); FIFO by first-arrival timestamp (Shopify’s PID-controlled threshold fixed lottery-style variance); bots are filtered before the queue (Verified Fan, per-account caps); the queue is closed or positions are told “unlikely” once remaining inventory can’t reach them.',
  },
];

// ===========================================================================
// §3 Matrix

export const criteria: TradeoffCriterion[] = [
  { key: 'guard', label: 'Double-sale guard', description: 'What makes the second sale fail' },
  { key: 'dbEnforced', label: 'Enforced by the store', kind: 'boolean', description: 'Survives client bugs, pauses and retries' },
  { key: 'holdExpiry', label: 'Hold expiry', description: 'How a hold returns to the pool, and how late' },
  { key: 'hotItem', label: 'Hot item behaviour', description: 'What happens when thousands want the same unit' },
  { key: 'gotcha', label: 'Booking gotcha', description: 'The failure teams hit in production' },
  { key: 'ops', label: 'Safe by default', kind: 'rating', description: '5 = hard to get wrong' },
];

export const options: TradeoffOption[] = [
  {
    id: 'aurora-pg-booking',
    name: 'Aurora / RDS PostgreSQL',
    provider: 'aws',
    category: 'Inventory store',
    values: {
      guard: "Unique index; conditional UPDATE … WHERE status='open'; EXCLUDE USING GIST for ranges (verified, PG docs)",
      dbEnforced: true,
      holdExpiry: 'Lazy: expires_at in the availability predicate',
      hotItem: 'Row lock queue; SKIP LOCKED for best-available (verified)',
      gotcha: 'LIMIT 1 FOR UPDATE head-row convoy',
      ops: 5,
    },
    notes: (
      <>
        The strongest booking store for single-region: <code>UNIQUE (event_id, seat_id)</code> on bookings, conditional{' '}
        <code>UPDATE seats SET status='held', hold_id=:h, expires_at=now()+:ttl WHERE id=:s AND (status='open' OR expires_at &lt; now()) RETURNING id</code>{' '}
        as the hold (lazy expiry built in), <code>EXCLUDE USING GIST (room WITH =, during WITH &amp;&amp;)</code> with{' '}
        <code>btree_gist</code> for room-nights or time slots <em>(verified Dec 2026, PG docs)</em>.{' '}
        <code>FOR UPDATE SKIP LOCKED</code> (9.5+) for best-available and for hold-expiry workers{' '}
        <em>(verified, depesz / commit message)</em>. Holds per buyer: partial unique index or a counter row per buyer.
      </>
    ),
  },
  {
    id: 'dynamodb-booking',
    name: 'DynamoDB conditional writes + TTL',
    provider: 'aws',
    category: 'Inventory store',
    values: {
      guard: 'ConditionExpression attribute_not_exists(pk) / status = :open (unverified syntax detail)',
      dbEnforced: true,
      holdExpiry: 'TTL deletes “typically within a few days”; expired items still readable (verified)',
      hotItem: 'Item on one partition; throttles before it queues (unverified)',
      gotcha: 'Using TTL as hold expiry strands seats',
      ops: 4,
    },
    notes: (
      <>
        A conditional <code>PutItem</code>/<code>UpdateItem</code> per seat is a correct guard. Do not rely on TTL to
        release holds: deletion happens “typically within a few days”, expired items still appear in reads and must be
        filtered with a filter expression, and TTL deletes appear in Streams as service deletions{' '}
        <em>(verified Dec 2026)</em>. Store <code>expires_at</code> and include it in the condition (
        <code>attribute_not_exists(hold) OR expires_at &lt; :now</code>). A single hot item is bounded by its partition
        (M01; not re-matrixed).
      </>
    ),
  },
  {
    id: 'cosmos-booking',
    name: 'Cosmos DB (ETag, unique keys, TTL)',
    provider: 'azure',
    category: 'Inventory store',
    values: {
      guard: 'If-Match ETag; unique key policy per logical partition (unverified)',
      dbEnforced: true,
      holdExpiry: 'TTL in background with spare RUs; expired items not returned (unverified)',
      hotItem: 'Single logical partition RU cap for one event (unverified)',
      gotcha: 'Unique keys are scoped to a logical partition',
      ops: 3,
    },
    notes: (
      <>
        ETag <code>If-Match</code> gives optimistic concurrency per item; unique key policies are enforced within a logical
        partition only, so partition inventory by event <em>(unverified)</em>. TTL deletion runs in the background on
        leftover RUs; expired items are reportedly not returned by queries even before deletion{' '}
        <em>(unverified; verify before claiming lazy semantics)</em>.
      </>
    ),
  },
  {
    id: 'spanner-booking',
    name: 'Spanner',
    provider: 'gcp',
    category: 'Inventory store',
    values: {
      guard: 'Unique index or insert-on-PK in a read-write txn (unverified)',
      dbEnforced: true,
      holdExpiry: 'App-level expires_at; TTL policies delete later (unverified)',
      hotItem: 'Lock contention → ABORTED and retry (unverified)',
      gotcha: 'Retried txn function re-runs side effects',
      ops: 4,
    },
    notes: (
      <>
        Read-write transactions lock what they read; contention appears as <code>ABORTED</code> and client libraries re-run
        the transaction function, so payment calls and emails must be outside it <em>(unverified mechanism names)</em>.
        Row-deletion (TTL) policies are a cleanup tool, not a hold expiry <em>(unverified)</em>.
      </>
    ),
  },
  {
    id: 'mysql-booking',
    name: 'MySQL 8 InnoDB',
    provider: 'oss',
    category: 'Inventory store',
    values: {
      guard: 'Unique index; conditional UPDATE; SKIP LOCKED / NOWAIT since 8.0 (unverified version)',
      dbEnforced: true,
      holdExpiry: 'Lazy predicate or event scheduler',
      hotItem: 'Gap/next-key locks under RR can deadlock inserts (M09)',
      gotcha: 'No range exclusion constraint for date overlaps',
      ops: 4,
    },
    notes: (
      <>
        Has <code>SKIP LOCKED</code> and <code>NOWAIT</code> <em>(unverified version: 8.0)</em>. Check-then-insert under the
        default REPEATABLE READ takes next-key locks that block competing inserts but deadlock (M09); a unique index is
        simpler. No exclusion constraints: date-range overlap needs per-night rows or a materialized per-room-night table.
      </>
    ),
  },
  {
    id: 'elasticache-lock',
    name: 'ElastiCache / MemoryDB for Valkey lock',
    provider: 'aws',
    category: 'Lock / lease',
    values: {
      guard: 'SET key val NX PX ms (unverified)',
      dbEnforced: false,
      holdExpiry: 'Lease expiry (by time, not by holder)',
      hotItem: 'Fast fail on contended key',
      gotcha: 'Async replication: lock lost on failover; lease overrun on pauses',
      ops: 2,
    },
    notes: (
      <>
        <code>SET NX PX</code> gives a lease. ElastiCache replicates asynchronously, so a failover can lose a just-acquired
        lock; MemoryDB’s durable log narrows that but does not fix holder pauses <em>(unverified durability detail)</em>.
        Use only to shed duplicate clicks early; the DB constraint stays the guard.
      </>
    ),
  },
  {
    id: 'redlock',
    name: 'Redis / Valkey Redlock',
    provider: 'oss',
    category: 'Lock / lease',
    values: {
      guard: 'Majority of N independent nodes (unverified)',
      dbEnforced: false,
      holdExpiry: 'Lease',
      hotItem: 'Fast fail',
      gotcha: 'Still timing-dependent without fencing (M15)',
      ops: 1,
    },
    notes: (
      <>
        Majority-of-N acquisition reduces single-node loss but its safety still depends on bounded pauses and clock drift;
        the debate and fencing tokens are M15 (Kleppmann’s analysis is reserved there).
      </>
    ),
  },
  {
    id: 'sqs-fifo-writer',
    name: 'SQS FIFO (message group = event)',
    provider: 'aws',
    category: 'Single-writer queue',
    values: {
      guard: 'Ordered per message group; one consumer applies commands (unverified)',
      dbEnforced: false,
      holdExpiry: 'Consumer schedules expiry',
      hotItem: 'Per-group throughput ceiling; queue lag instead of locks (unverified limits)',
      gotcha: 'Dedup window is 5 min; consumer still needs a DB guard (unverified)',
      ops: 3,
    },
    notes: (
      <>
        One message group per event gives ordered, single-consumer application of reserve commands; throughput limits per
        queue and per group, and the 5-minute deduplication window, need checking <em>(all unverified)</em>. UX becomes
        async (“we’re confirming your seats”). The consumer still writes with a DB guard so a redelivered message is
        harmless.
      </>
    ),
  },
  {
    id: 'servicebus-sessions',
    name: 'Azure Service Bus sessions',
    provider: 'azure',
    category: 'Single-writer queue',
    values: {
      guard: 'Session-locked FIFO per session id (unverified)',
      dbEnforced: false,
      holdExpiry: 'Consumer schedules expiry (scheduled messages) (unverified)',
      hotItem: 'One active receiver per session',
      gotcha: 'Session lock lost → redelivery; handler must be idempotent',
      ops: 3,
    },
    notes: (
      <>
        Sessions give FIFO with one active receiver per session id (event); session lock expiry causes redelivery, so
        handlers must be idempotent <em>(unverified)</em>.
      </>
    ),
  },
  {
    id: 'kafka-writer',
    name: 'Kafka partition per event, single consumer',
    provider: 'oss',
    category: 'Single-writer queue',
    values: {
      guard: 'Per-partition order; one consumer per partition',
      dbEnforced: false,
      holdExpiry: 'Consumer-side timers',
      hotItem: 'Ceiling = one consumer’s apply rate',
      gotcha: 'Rebalance pauses the event’s writer (M05)',
      ops: 2,
    },
    notes: (
      <>
        Single consumer per partition gives a single writer; a consumer-group rebalance pauses every event on that
        partition (M05 mechanics, not re-taught). Hot events need a dedicated partition.
      </>
    ),
  },
  {
    id: 'aws-vwr',
    name: 'Virtual Waiting Room on AWS (solution)',
    provider: 'aws',
    category: 'Admission control',
    values: {
      guard: 'n/a (admission)',
      dbEnforced: false,
      holdExpiry: 'Token expiry (unverified)',
      hotItem: 'Release rate set by operator/API (unverified)',
      gotcha: 'A deployable solution, not a managed service (unverified)',
      ops: 3,
    },
    notes: (
      <>
        An AWS Solutions implementation (API Gateway, Lambda, DynamoDB/ElastiCache, CloudFront) that issues queue positions
        and signed tokens; you operate it <em>(unverified composition)</em>.
      </>
    ),
  },
  {
    id: 'frontdoor-queueit',
    name: 'Azure Front Door + Queue-it',
    provider: 'azure',
    category: 'Admission control',
    values: {
      guard: 'n/a',
      dbEnforced: false,
      holdExpiry: 'Queue token',
      hotItem: 'Third-party queue at the edge',
      gotcha: 'No native Azure waiting room (unverified)',
      ops: 3,
    },
    notes: (
      <>
        Azure has no first-party waiting room <em>(unverified)</em>; Queue-it integrates at the edge with signed tokens.
        Front Door WAF rate limits are not a queue.
      </>
    ),
  },
  {
    id: 'armor-recaptcha',
    name: 'Cloud Armor rate rules + reCAPTCHA Enterprise',
    provider: 'gcp',
    category: 'Admission control',
    values: {
      guard: 'n/a',
      dbEnforced: false,
      holdExpiry: 'n/a',
      hotItem: 'Rejects or throttles; no FIFO queue (unverified)',
      gotcha: 'Rate limiting is not a fair queue: retries race',
      ops: 2,
    },
    notes: (
      <>
        Good bot filtering and per-client rate limits <em>(unverified features)</em>, but no FIFO queue: rejected users
        retry and the fastest clients (bots) win.
      </>
    ),
  },
  {
    id: 'cf-waiting-room',
    name: 'Cloudflare Waiting Room',
    provider: 'oss',
    category: 'Admission control',
    values: {
      guard: 'n/a',
      dbEnforced: false,
      holdExpiry: 'Session duration in an encrypted cookie (verified)',
      hotItem: 'Total active users + new users/min; per-DC slot shares (verified)',
      gotcha: 'Small local overshoot by design during propagation (verified)',
      ops: 4,
    },
    notes: (
      <>
        Admission by Total Active Users and New Users per Minute; users grouped into one-minute buckets served oldest-first;
        slots split across data centres by traffic ratio from two minutes earlier, then evenly across workers, synced
        through Durable Objects; state in an encrypted cookie <em>(verified Dec 2026, Cloudflare 2021)</em>. Overshoot is
        local and small by design.
      </>
    ),
  },
];

export const matrixFootnote =
  'Indicative; verify against current vendor docs. “Verified Dec 2026” means read from the vendor documentation or a cited reading on the build date; unmarked or (unverified) cells need a check. Cloudflare and Redlock are listed under “oss” as “outside AWS/Azure/GCP”, not because they are open source products. Aurora, DynamoDB, Cosmos DB, Spanner, ElastiCache and Kafka appear only for what stops a double sale, how holds expire and hot-item behaviour, not isolation defaults (M09), partitioning (M01), caching (M03) or queue internals (M05).';

// ===========================================================================
// §4 AI angle

export interface AiRow {
  concept: string;
  text: string;
}

export const aiRows: AiRow[] = [
  {
    concept: 'GPU capacity is reservation inventory',
    text: 'Time-boxed accelerator reservations (e.g. capacity blocks for ML on the major clouds, unverified product names) are room-nights: per-cluster-per-hour counters or range exclusion constraints, holds with TTL during checkout, and partner/region syndication with stop-sell buffers.',
  },
  {
    concept: 'Inference admission is a waiting room',
    text: 'An LLM serving fleet has a hard KV-cache budget; admitting requests faster than the batch scheduler can hold their KV blocks causes preemption and recompute. Release rate should be derived from KV-cache capacity (the “inventory write path”), with a FIFO or priority queue in front, not from HTTP concurrency.',
  },
  {
    concept: 'KV-cache blocks are held seats',
    text: 'A request that stalls (slow client streaming, tool call) keeps its blocks; hold TTLs and lazy reclamation for idle sessions are the same stranded-inventory math (dead blocks = idle rate × (timeout + reclaim delay)).',
  },
  {
    concept: 'Agents book on your behalf',
    text: 'Agentic tool calls (reserve_seat, book_room) are retried by the agent loop on timeouts and model re-plans; without an idempotency key per intent, an agent creates duplicate holds exactly like a mobile client. Give the tool a client-generated key and return the original hold.',
  },
  {
    concept: 'AI bots in on-sales',
    text: 'LLM-driven browsing agents look like humans to naive bot checks; per-account hold caps, verified-fan registration and hold TTL shortening for suspicious sessions matter more than CAPTCHAs.',
  },
  {
    concept: 'Quota and credit pools',
    text: 'Per-tenant token quotas sold across “channels” (API keys, regions) behave like partner inventory: a lagging shared counter oversells by rate × sync lag; use allotments per region or a stop-sell buffer.',
  },
];

// ===========================================================================
// §5 RFC

export const doc: DesignDoc = {
  title: 'RFC-518: Reserved Seating for Arena On-Sales',
  author: 'Daniel Okafor, Ticketing Platform',
  status: 'In review',
  date: '2026-12-03',
  reviewers: ['Payments', 'Database Reliability', 'Edge Platform'],
  sections: [
    {
      heading: 'Context',
      blocks: [
        {
          type: 'p',
          content: [
            'Today every arena show is general admission, so tickets are a single counter per event. ',
            'Promoters want reserved seating with a seat map and a best-available button for the spring tour. ',
            'Peak on-sales have historically drawn about 40,000 buyers in the first minute.',
          ],
        },
      ],
    },
    {
      heading: 'Data model',
      blocks: [
        {
          type: 'p',
          content: [
            'A seats table holds one row per seat with event_id, section, row, number and a rank for best-available. ',
            'Confirmed purchases go into a bookings table keyed by booking_id, with event_id and seat_id columns. ',
            'Both tables live in the existing Postgres 16 cluster used by orders.',
          ],
        },
      ],
    },
    {
      heading: 'Reserving seats',
      blocks: [
        {
          type: 'p',
          content: [
            {
              text: 'Before touching Postgres, the API takes a Redis lock on seat:{id} with a five-second expiry; because Redis serializes access to each seat, bookings does not need a uniqueness constraint on (event_id, seat_id). ',
              flawId: 'redis-lock-only-guard',
            },
            {
              text: "Best-available runs SELECT … WHERE status = 'open' ORDER BY rank LIMIT 1 FOR UPDATE and marks that seat held in the same transaction. ",
              flawId: 'best-available-head-row',
            },
            'The seat map refreshes every five seconds from a read replica.',
          ],
        },
      ],
    },
    {
      heading: 'Holds and checkout',
      blocks: [
        {
          type: 'p',
          content: [
            'A reserve call writes a row to holds with a ten-minute expires_at and returns the hold to the client. ',
            {
              text: 'A seat is shown as available only when it has no row in holds; an hourly cron deletes expired holds so their seats return to sale. ',
              flawId: 'hold-cleanup-cron',
            },
            'Checkout converts the hold into a booking after the payment provider confirms.',
          ],
        },
      ],
    },
    {
      heading: 'Client behaviour',
      blocks: [
        {
          type: 'p',
          content: [
            {
              text: 'The mobile app retries POST /reserve after a three-second timeout with jittered backoff, and each call creates a new hold for the buyer. ',
              flawId: 'reserve-not-idempotent',
            },
            'Buyers may hold up to eight seats at a time. ',
            'We will load test with production-sized seat maps before the first show.',
          ],
        },
      ],
    },
  ],
};

export const flaws: DesignFlaw[] = [
  {
    id: 'redis-lock-only-guard',
    title: 'A Redis lease lock is the only double-sale guard',
    severity: 'critical',
    category: 'Correctness / lease lock',
    comment: (
      <>
        The Redis key is a lease: it is released by the clock, not by the holder. Any holder that stalls past five seconds (a
        GC pause, a slow Postgres commit at peak, a container freeze) loses the lock while it still believes it owns the
        seat; the next buyer acquires it and both insert into <code>bookings</code>. A Redis primary failover can also drop
        a just-written key because replication is asynchronous. With no unique constraint, nothing in the database stops the
        second row: two people get the same seat, and you find out at the gate. “Redis serializes access” is true only while
        every holder finishes inside the lease.
      </>
    ),
    fix: (
      <>
        Make the database the guard: <code>UNIQUE (event_id, seat_id)</code> on bookings and a conditional hold{' '}
        <code>UPDATE seats SET status='held', hold_id=:h, expires_at=now()+'10 min' WHERE id=:s AND (status='open' OR expires_at &lt; now())</code>{' '}
        checked for one affected row. Drop the Redis lock, or keep it only to reject duplicate clicks early. If an external
        lock is ever required, the write must carry a fencing token the store checks (M15).
      </>
    ),
  },
  {
    id: 'best-available-head-row',
    title: 'ORDER BY rank LIMIT 1 FOR UPDATE: every buyer queues on one row',
    severity: 'major',
    category: 'Contention',
    comment: (
      <>
        Every best-available request selects the same lowest-rank open seat, so all of them wait on one row lock. When the
        holder commits, each waiter re-evaluates the <code>WHERE</code> against the locked row, finds it held, and returns
        zero rows; the app retries and queues again on the next head. With a 50 ms transaction the whole event sells at
        about 20 seats/s however many seats exist, and the waiters pin connections the pick-your-seat flow needs. At 40,000
        buyers in the first minute that is a 33-minute spinner (<code>40,000 ÷ 20/s</code>).
      </>
    ),
    fix: (
      <>
        <code>… ORDER BY rank LIMIT :n FOR UPDATE SKIP LOCKED</code> so each transaction takes the next unlocked seats; keep
        the transaction to the single statement plus the hold update. For adjacent-seat blocks, lock candidate blocks with{' '}
        <code>SKIP LOCKED</code> in rank order. Pre-partition the seat map by section if one section is still hot.
      </>
    ),
  },
  {
    id: 'hold-cleanup-cron',
    title: 'Availability = “no hold row”; an hourly cron frees expired holds',
    severity: 'major',
    category: 'Hold lifecycle',
    comment: (
      <>
        A seat is unavailable while <em>any</em> hold row exists, so an abandoned ten-minute hold blocks the seat for ten
        minutes plus up to an hour (≈ 40 minutes on average). At a 60% checkout conversion, ≈ 40% of first-minute holds are
        abandoned: the event shows sold out while thousands of seats sit in dead holds, then they reappear in hourly waves
        and buyers who left the queue never see them. The cron’s large delete at the top of the hour also competes with
        checkout writes.
      </>
    ),
    fix: (
      <>
        Put expiry in the availability predicate (<code>status='open' OR expires_at &lt; now()</code>) and in the
        conditional hold update so an expired hold is reclaimable the instant it expires (lazy expiry). Delete expired rows
        later in small batches (<code>DELETE … WHERE id IN (SELECT id … LIMIT 1000 FOR UPDATE SKIP LOCKED)</code>). Emit
        “dead hold seat-minutes” as an on-sale metric.
      </>
    ),
  },
  {
    id: 'reserve-not-idempotent',
    title: 'Timeout retries create a new hold each time',
    severity: 'major',
    category: 'API idempotency',
    comment: (
      <>
        Under on-sale load some reserves commit after the app’s three-second timeout. The retry creates a second hold, then
        a third: the buyer holds seats they will never pay for, the eight-seat limit is counted per request rather than per
        intent, and each duplicate strands a seat for the hold TTL. Overload is converted directly into lost inventory, at
        exactly the moment inventory is scarcest. Jittered backoff spreads the retries; it doesn’t make them safe.
      </>
    ),
    fix: (
      <>
        Require an <code>Idempotency-Key</code> per reserve intent (client-generated UUID), store it with a unique index{' '}
        <code>(buyer_id, key)</code> in the same transaction as the hold, and return the original hold on retry (409 if
        still in progress or if parameters differ). Enforce the per-buyer limit on active holds in the database, not in the
        client. Expire keys after the hold TTL plus a margin.
      </>
    ),
  },
];

// ===========================================================================
// §6 Drills

export const estimate: EstimationExercise = {
  id: 'mastery-10-reservation-system-onsale-sizing',
  kind: 'estimate',
  difficulty: 'core',
  title: 'Size the waiting room for a stadium on-sale',
  prompt:
    'A stadium on-sale: 70,000 seats, 2,000,000 people in the waiting room at open. Orders average 2.5 seats. The inventory database sustains 1,000 reserve transactions/s and you want it at 70% utilisation. Each admitted buyer makes 1.25 reserve attempts on average (seat-taken retries). Holds last 10 minutes; 60% of holds are paid, the rest are abandoned and return to sale at expiry.',
  givens: [
    'N = 70,000 · queue Q = 2,000,000 · 2.5 seats/order.',
    'C = 1,000 txn/s · target u = 0.7 · 1.25 attempts/buyer.',
    'TTL 10 min · conversion 60% · one hold per admitted buyer.',
  ],
  inputs: [
    { id: 'releaseRate', label: 'Waiting-room release rate', unit: 'buyers/s', answer: 560, tolerance: 1.2, hint: 'W = u × C ÷ attempts per buyer.' },
    { id: 'fullyHeld', label: 'Seconds until every seat is held (first “sold out”)', unit: 's', answer: 50, tolerance: 1.3, hint: 'Seats held per second = W × seats per order.' },
    {
      id: 'holdsNeeded',
      label: 'Holds needed to sell every seat, counting abandoned holds that return',
      unit: 'holds',
      answer: 46_667,
      tolerance: 1.3,
      hint: 'Orders = N ÷ 2.5. Each hold converts with probability 0.6.',
    },
    { id: 'queuedForNothing', label: 'People in the queue who can never get an order', unit: 'people', answer: 1_950_000, tolerance: 1.2, hint: 'Q minus the holds the inventory can absorb.' },
    { id: 'waitAtMillion', label: 'Wait for the person at queue position 1,000,000 with no early cut-off', unit: 'min', answer: 30, tolerance: 1.3, hint: 'Position ÷ W, in minutes.' },
  ],
  solution: (
    <ol className="list-decimal space-y-2 pl-4">
      <li>
        Release rate: <code>0.7 × 1,000 ÷ 1.25 = 560 buyers/s</code>. Sizing from web capacity instead (say 5,000/s) would
        put <code>5,000 × 1.25 = 6,250</code> txn/s on a 1,000/s database.
      </li>
      <li>
        Fully held: <code>560 × 2.5 = 1,400 seats/s</code>; <code>70,000 ÷ 1,400 = 50 s</code>. The visible “sold out”
        happens in under a minute.
      </li>
      <li>
        Holds needed: <code>70,000 ÷ 2.5 = 28,000 orders</code>; <code>28,000 ÷ 0.6 ≈ 46,667 holds</code>. About 28,000
        seats (40%) come back 10 minutes after the first wave, then 40% of those, and so on:{' '}
        <code>ln 100 / ln(1/0.4) ≈ 5</code> waves × 10 min ≈ 50 min to sell 99%. With an hourly sweeper each wave takes ≈ 40
        min on average: ≈ 3.3 h.
      </li>
      <li>
        Queued for nothing: <code>2,000,000 − 46,667 ≈ 1,953,333 ≈ 1.95M</code>. The honest design tells them early
        (Ticketmaster’s own statement: demand implied over 900 stadium shows) <em>(verified Dec 2026)</em>.
      </li>
      <li>
        Position 1,000,000: <code>1,000,000 ÷ 560 ≈ 1,786 s ≈ 30 min</code> to reach a page that has been sold out since
        second 50. Close the queue when <code>remaining seats ÷ 2.5 ÷ 0.6 &lt; position</code>.
      </li>
    </ol>
  ),
};

export const drills: DefendExercise[] = [
  {
    id: 'mastery-10-reservation-system-waiting-room',
    kind: 'defend',
    difficulty: 'staff',
    title: 'Design admission control for a stadium on-sale.',
    prompt:
      'Marketing expects 3M people at 10:00 for 60,000 seats across two shows; last year the site fell over and fans saw carts vanish. Design the waiting room: what sets the release rate, how fairness and bots are handled, what happens when the queue or the backend fails, and when you stop queueing people.',
    minWords: 80,
    rubric: [
      {
        criterion: 'Release rate from the bottleneck',
        midLevel: '“A queue page in front.”',
        signal: 'W = u·C_inventory / attempts per buyer, adjusted by a controller on DB utilisation or hold rate; not web-tier capacity.',
        redFlag: '“Autoscale the API.”',
      },
      {
        criterion: 'Fairness',
        midLevel: '“Random lottery polling” (Shopify v1 variance).',
        signal: 'Arrival token/timestamp signed at first visit; FIFO buckets (Cloudflare one-minute buckets, Shopify timestamp threshold); randomised pre-queue for people who arrive before open, then FIFO.',
      },
      {
        criterion: 'Edge-validated tokens',
        signal: 'Access token checked at the edge without a backend call, queue state decoupled from the product stack (SeatGeek: separate infra), fail-open vs fail-closed decision made in advance.',
      },
      {
        criterion: 'Bots and limits',
        signal: 'Registration/verified fans, per-account hold caps enforced in the DB, short TTL for suspicious sessions; bots are filtered before the queue, not by the queue.',
      },
      {
        criterion: 'Honesty',
        signal: 'Inventory-aware cut-off: stop admitting or tell positions beyond remaining/seatsPerOrder/conversion they are unlikely; expose returned-hold waves.',
        redFlag: '“Keep everyone queued until sold out.”',
      },
    ],
    modelAnswer:
      'As above; cite Ticketmaster 2022 (bots and code-less fans drove 3.5B requests) and SeatGeek/Cloudflare designs; target a measurable SLO (holds/s, reserve p99, % of admitted buyers who get a hold).',
  },
  {
    id: 'mastery-10-reservation-system-redis-vs-postgres',
    kind: 'defend',
    difficulty: 'core',
    title: 'Redis lock or Postgres?',
    prompt:
      'A fitness-studio SaaS (2,000 studios, classes of 20 spots, a few hundred bookings/s at the 7 a.m. release) double-booked spots twice last month. An engineer proposes a Redis distributed lock per class. Argue for the design you would ship.',
    minWords: 80,
    rubric: [
      {
        criterion: 'Diagnosis',
        midLevel: '“Need a lock.”',
        signal: 'Check-then-insert race (phantom shape, M09), likely no unique constraint or capacity check in one statement.',
        redFlag: '“Add a sleep/retry.”',
      },
      {
        criterion: 'DB guard',
        signal: 'Per-spot rows with UNIQUE (class_id, spot_no), or capacity counter UPDATE classes SET booked = booked + 1 WHERE id = :c AND booked < capacity, plus UNIQUE (class_id, member_id).',
      },
      { criterion: 'Why not Redis', signal: 'Lease expiry and failover make it advisory; a second failure domain; still need the constraint; fencing would be required (M15).' },
      { criterion: 'Contention', signal: 'A class is a hot row at 7 a.m.: atomic single-statement update holds the lock ~1 ms; SKIP LOCKED if assigning specific spots; waitlist via a queue table.' },
      { criterion: 'Idempotency', signal: 'Booking API keyed by client idempotency key; return the existing booking on retry.' },
    ],
    modelAnswer:
      'Postgres with a conditional counter update or unique spot rows, idempotency key, SKIP LOCKED waitlist promotion; Redis only as an optional rate limiter.',
  },
  {
    id: 'mastery-10-reservation-system-partner-inventory',
    kind: 'defend',
    difficulty: 'staff',
    title: 'Selling hotel rooms on four OTAs.',
    prompt:
      'A 300-property hotel group sells through its own site and four OTAs that pull availability every 5 minutes. On peak nights it oversells 1–3 rooms per property and walks guests at ~$400 each. Leadership wants zero oversells without losing OTA revenue. Propose a policy and architecture.',
    minWords: 80,
    rubric: [
      {
        criterion: 'Model',
        midLevel: '“Call the OTA API faster.”',
        signal: 'Each channel sells from a lagging copy; expected oversell ≈ channel sales rate × sync lag near sell-out; it’s a replicated counter with no write coordination.',
        redFlag: '“Distributed transaction with every OTA.”',
      },
      {
        criterion: 'Levers',
        signal: 'Push (ARI updates on every change) instead of pull; stop-sell buffer (close channels when remaining ≤ k); allotments per channel with release-back cut-off; overbooking % chosen by expected no-show rate vs walk cost (industry practice, unverified terminology).',
      },
      { criterion: 'Ownership', signal: 'Inventory has one owner (the property system); channels hold allotments or request holds through it (Hard Parts Ch 9 single-writer ownership).' },
      { criterion: 'Reconciliation', signal: 'Nightly and near-real-time reconciliation of channel reservations vs PMS; detect and resolve before arrival; metrics: oversells/night, walk cost, unsold allotment.' },
      { criterion: 'Economics', signal: 'Zero oversell costs revenue (buffers, unsold allotments); choose the buffer where marginal walk cost = marginal lost sale.' },
    ],
    modelAnswer:
      'Push-based updates, per-property stop-sell buffer sized from channel sales rate × lag, allotments for the high-volume OTA, explicit overbooking budget tied to no-show forecasts, reconciliation job with alerts.',
  },
];

export const mcq: MultipleChoiceExercise = {
  id: 'mastery-10-reservation-system-guards',
  kind: 'mcq',
  difficulty: 'warmup',
  title: 'What stops a double sale',
  prompt: 'Single-region Postgres. Which of these, on their own, guarantee that a seat or room-night is never sold twice?',
  options: [
    {
      id: 'unique',
      text: 'A unique index on bookings (event_id, seat_id).',
      correct: true,
      explanation: 'The second insert fails regardless of timing, retries or client bugs.',
    },
    {
      id: 'redis',
      text: 'A Redis SET seat:{id} NX PX 5000 lock taken before inserting the booking.',
      explanation: 'Wrong: the lease can expire while the holder is paused, and an async-replicated failover can lose the key.',
    },
    {
      id: 'conditional',
      text: "UPDATE seats SET status = 'held' WHERE id = :s AND status = 'open', treating 0 affected rows as “taken”.",
      correct: true,
      explanation: 'The row lock plus the re-checked predicate lets exactly one transaction flip the row.',
    },
    {
      id: 'rr-check',
      text: 'SELECT status at REPEATABLE READ, then INSERT INTO bookings if open (no constraint).',
      explanation: 'Wrong: both transactions insert different rows; snapshot isolation has no write-write conflict to detect.',
    },
    {
      id: 'exclude',
      text: 'EXCLUDE USING GIST (room WITH =, during WITH &&) on room reservations.',
      correct: true,
      explanation: 'Overlapping ranges for the same room are rejected by the constraint (verified, PG docs).',
    },
  ],
};

// ===========================================================================
// §7 Readings

export interface Reading {
  title: string;
  source: string;
  url: string;
  extra?: { label: string; url: string };
  takeaway: string;
  note?: string;
}

export const READING_VERIFIED_ON = '2026-12';

export const readings: Reading[] = [
  {
    title: 'Building Waiting Room on Cloudflare Workers and Durable Objects',
    source: 'George Thomas · Cloudflare, 16 June 2021',
    url: 'https://blog.cloudflare.com/building-waiting-room-on-workers-and-durable-objects/',
    takeaway:
      'Admission is decided locally: slots (Total Active Users minus active) are split across data centres by the traffic ratio from two minutes earlier and then evenly across workers, with per-DC and global Durable Objects aggregating state and an encrypted cookie carrying each user’s bucket and acceptance time. It works because historical ratios don’t change and each worker decides without a remote call, so propagation delay can only overshoot a local limit slightly rather than the global one.',
  },
  {
    title: 'How SeatGeek Successfully Handles High Demand Ticket On-Sales',
    source: 'Parra, Pellegrino · QCon Plus, recorded Dec 2022 (InfoQ)',
    url: 'https://www.infoq.com/presentations/ticketing-system-virtual-waiting-room/',
    takeaway:
      'SeatGeek’s waiting room is a separate stack (Fastly edge, API Gateway + Lambda, DynamoDB with streams, sharded 10× for throughput) with per-“protected zone” leaky buckets that exchange visitor tokens for access tokens at an exit rate, validated at the edge without backend calls. It worked because autoscaling cannot absorb on-sale spikes, so FIFO admission at a controlled rate and isolation from the product infrastructure keep the inventory path alive.',
  },
  {
    title: 'Surviving Flashes of High-Write Traffic Using Scriptable Load Balancers, Part I',
    source: 'Emil Stolarsky · Shopify Engineering, 3 Feb 2017',
    url: 'https://shopify.engineering/surviving-flashes-of-high-write-traffic-using-scriptable-load-balancers-part-i',
    extra: {
      label: 'Part II (5 Feb 2017)',
      url: 'https://shopify.engineering/surviving-flashes-of-high-write-traffic-using-scriptable-load-balancers-part-ii',
    },
    takeaway:
      'A leaky-bucket checkout throttle in Nginx/OpenResty Lua protected write-heavy checkout during flash sales, but random polling made the queue a lottery and some buyers waited up to 40 minutes to find items sold out. Part II fixed fairness with a signed first-attempt timestamp and a P-controller-driven admission threshold computed independently per load balancer, deliberately avoiding a shared datastore that would become a failure point under load.',
  },
  {
    title: 'Taylor Swift | The Eras Tour Onsale Explained',
    source: 'Ticketmaster, 19 Nov 2022',
    url: 'https://business.ticketmaster.com/press-release/taylor-swift-the-eras-tour-onsale-explained/',
    takeaway:
      '3.5M pre-registered, ~1.5M invited with codes, yet bots and code-less fans drove 3.5 billion system requests (4× the previous peak); ~15% of interactions hit issues including passcode validation errors that made fans lose carted tickets, and the general sale was cancelled. It shows that admission control has to start with filtering and honest inventory limits: demand implied over 900 stadium shows, so most of the queue could never be served.',
  },
  {
    title: 'Implementing Stripe-like Idempotency Keys in Postgres',
    source: 'Brandur Leach, 27 Oct 2017',
    url: 'https://brandur.org/idempotency-keys',
    takeaway:
      'An idempotency_keys table with a unique index on (user_id, idempotency_key), a locked_at column and named recovery points makes each request’s local work a sequence of atomic phases, returning 409 for concurrent or mismatched retries and resuming from the last recovery point. It works because the key, the lock and the business rows commit in the same Postgres transaction, so a retried reserve can never create a second hold; keys are reaped after ~24–72 h.',
  },
];

export const supplementaryReadings: Reading[] = [
  {
    title: 'Waiting for 9.5 – Implement SKIP LOCKED for row-level locks',
    source: 'depesz, Oct 2014 (commit by Álvaro Herrera, author Thomas Munro)',
    url: 'https://www.depesz.com/2014/10/10/waiting-for-9-5-implement-skip-locked-for-row-level-locks/',
    takeaway: 'Origin and semantics of SKIP LOCKED.',
  },
  {
    title: 'PostgreSQL docs: Range Types, constraints on ranges',
    source: 'postgresql.org',
    url: 'https://www.postgresql.org/docs/current/rangetypes.html',
    takeaway: 'EXCLUDE USING GIST and btree_gist for non-overlapping reservations.',
  },
  {
    title: 'Amazon DynamoDB: Using time to live (TTL)',
    source: 'AWS docs',
    url: 'https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/TTL.html',
    takeaway: 'Deletion “typically within a few days”; expired items remain readable until deleted.',
  },
];

export const notCited =
  'Considered and not cited: AWS Architecture Blog “Build a Virtual Waiting Room with Amazon DynamoDB and AWS Lambda at SeatGeek” (body not returned to the fetcher) · Kleppmann “How to do distributed locking” (2016; reserved for M15, not fetched) · Cockroach Labs “ACID rain” blog (still free for M17).';
