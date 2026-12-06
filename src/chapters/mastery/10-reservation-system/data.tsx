import type { ReactNode } from 'react';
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
// §0 Why this exists, Follow one booking, and Mechanics guide

export interface WhyColumn {
  heading: string;
  tone: 'wall' | 'fix' | 'skip';
  body: string;
}

export const whyThisExists: WhyColumn[] = [
  {
    heading: 'The wall',
    tone: 'wall',
    body: 'When 100,000 buyers hit 5,000 seats at on-sale time, standard web patterns break together: best-available queries pile into a head-row lock convoy (~20 holds/s), Redis lease locks expire mid-stall and allow double sales, timed-out clients retry into ghost duplicate holds, and abandoned carts strand inventory until cron wakes up.',
  },
  {
    heading: 'The fix',
    tone: 'fix',
    body: 'Split the system into three layers: enforce one-buyer-per-unit inside the database (unique, conditional UPDATE, or EXCLUDE constraints), manage short TTL holds with lazy expiry (hold_expires_at < now()) plus API idempotency keys, and place an edge virtual waiting room in front sized to DB write capacity.',
  },
  {
    heading: 'When not to use it',
    tone: 'skip',
    body: 'Skip waiting rooms, single-writer queues, and external lock clusters for low-contention bookings like local fitness classes, appointments, or internal meeting rooms. A single Postgres unique constraint, conditional update, and SKIP LOCKED handle hundreds of bookings/s safely.',
  },
];

export interface BookingStep {
  step: string;
  title: string;
  detail: ReactNode;
}

export const bookingFlowSteps: BookingStep[] = [
  {
    step: '01',
    title: 'Reserve + idem key',
    detail: (
      <>
        <code className="font-mono text-zinc-200">user_42</code> sends{' '}
        <code className="font-mono text-zinc-200">POST /reserve</code> for{' '}
        <code className="font-mono text-zinc-200">seat_A12</code> with{' '}
        <code className="font-mono text-sky-300">idem_key=r88</code>. A 3 s timeout retry replays the same hold instead
        of grabbing a second seat.
      </>
    ),
  },
  {
    step: '02',
    title: 'Waiting-room gate',
    detail: (
      <>
        The edge waiting room verifies <code className="font-mono text-zinc-200">user_42</code>’s signed arrival token
        and admits them inside release rate{' '}
        <code className="font-mono text-zinc-200">W = u·C / attempts</code> so Postgres stays below saturation.
      </>
    ),
  },
  {
    step: '03',
    title: 'Atomic DB hold',
    detail: (
      <>
        One conditional{' '}
        <code className="font-mono text-emerald-300">
          UPDATE … WHERE id=&apos;seat_A12&apos; AND (status=&apos;open&apos; OR hold_expires_at &lt; now())
        </code>{' '}
        claims the hold and records <code className="font-mono text-zinc-200">(user_42, r88)</code>. Zero rows = taken.
      </>
    ),
  },
  {
    step: '04',
    title: 'Confirm or lazy expiry',
    detail: (
      <>
        Payment flips <code className="font-mono text-zinc-200">seat_A12</code> to{' '}
        <code className="font-mono text-emerald-300">BOOKED</code>. If{' '}
        <code className="font-mono text-zinc-200">user_42</code> abandons checkout after 10 min,{' '}
        <code className="font-mono text-zinc-200">hold_expires_at &lt; now()</code> lets the next buyer claim it
        immediately—no waiting for cron.
      </>
    ),
  },
];

export type MechanicCategory = 'DB guards' | 'Holds & retries' | 'Admission & channels';

export interface MechanicCard {
  id: string;
  title: string;
  category: MechanicCategory;
  summary: string;
  definition: ReactNode;
  howItWorks: ReactNode;
  catchAtScale: ReactNode;
}

export const mechanics: MechanicCard[] = [
  {
    id: 'db-guards',
    title: 'DB-enforced guards: unique, conditional UPDATE & EXCLUDE USING GIST',
    category: 'DB guards',
    summary: 'Make the database row or index reject the second buyer so no app bug or race can double-sell.',
    definition: (
      <>
        A database-enforced guard moves the &ldquo;only one buyer owns this unit&rdquo; rule into the storage engine
        itself via a unique index, a single conditional <code className="font-mono text-zinc-200">UPDATE</code>, or a
        PostgreSQL range exclusion constraint. Because the database serializes conflicting writes to the same key or
        range, it closes the check-then-insert phantom race (applied from M09) regardless of app retries or crashes.
      </>
    ),
    howItWorks: (
      <>
        Two buyers click <code className="font-mono text-zinc-200">seat_A12</code> in the same millisecond. With a
        conditional update—
        <code className="font-mono text-zinc-200">
          UPDATE seats SET status=&apos;held&apos;, hold_expires_at=now()+&apos;10m&apos; WHERE id=&apos;seat_A12&apos;
          AND (status=&apos;open&apos; OR hold_expires_at &lt; now()) RETURNING id
        </code>
        —Postgres locks the row, lets buyer 1 flip it (1 row returned), then re-evaluates the{' '}
        <code className="font-mono text-zinc-200">WHERE</code> for buyer 2 and returns 0 rows (&ldquo;taken&rdquo;).
        Confirmed orders also carry <code className="font-mono text-zinc-200">UNIQUE (event_id, seat_id)</code>. For
        specific hotel rooms or time slots,{' '}
        <code className="font-mono text-zinc-200">EXCLUDE USING GIST (room WITH =, during WITH &amp;&amp;)</code>{' '}
        rejects <code className="font-mono text-zinc-200">room_104</code> booked for{' '}
        <code className="font-mono text-zinc-200">[May 4, May 6)</code> when{' '}
        <code className="font-mono text-zinc-200">[May 2, May 5)</code> already exists.
      </>
    ),
    catchAtScale: (
      <>
        A single hot row (one front-row seat or one room-type counter) still serializes concurrent writers at{' '}
        <code className="font-mono text-zinc-200">1,000 / T</code> updates/s. Keep transactions short (no payment or HTTP
        calls inside the DB transaction), and note that MySQL lacks <code className="font-mono text-zinc-200">EXCLUDE</code>{' '}
        constraints so overlapping date ranges must be materialized as one row per room-night.
      </>
    ),
  },
  {
    id: 'skip-locked',
    title: 'Best-available: LIMIT 1 FOR UPDATE head-row convoy vs. SKIP LOCKED',
    category: 'DB guards',
    summary: 'Why naive best-available stalls at ~20 holds/s and how SKIP LOCKED lets buyers fan out across open rows.',
    definition: (
      <>
        A <strong>head-row convoy</strong> happens when every &ldquo;best-available&rdquo; buyer asks for the exact same
        top-ranked open row (<code className="font-mono text-zinc-200">ORDER BY rank LIMIT 1 FOR UPDATE</code>) and
        queues behind one lock. <code className="font-mono text-zinc-200">FOR UPDATE SKIP LOCKED</code> tells Postgres to
        skip any row already locked by an in-flight transaction and immediately lock the next open row instead.
      </>
    ),
    howItWorks: (
      <>
        Suppose 500 buyers click &ldquo;Best available&rdquo; for <code className="font-mono text-zinc-200">rank 1..5000</code>{' '}
        and each transaction takes <code className="font-mono text-zinc-200">T = 50 ms</code>. Without{' '}
        <code className="font-mono text-zinc-200">SKIP LOCKED</code>, all 500 grab{' '}
        <code className="font-mono text-zinc-200">rank=1</code>; 499 block, wake up after buyer 1 commits, re-check{' '}
        <code className="font-mono text-zinc-200">status=&apos;open&apos;</code>, get 0 rows, and stampede{' '}
        <code className="font-mono text-zinc-200">rank=2</code>—capping the whole venue at{' '}
        <code className="font-mono text-zinc-200">1,000 / 50 ms = 20 holds/s</code>. With{' '}
        <code className="font-mono text-zinc-200">SKIP LOCKED</code>, buyer 1 locks{' '}
        <code className="font-mono text-zinc-200">rank=1</code>, buyer 2 skips it and locks{' '}
        <code className="font-mono text-zinc-200">rank=2</code>, and buyer 3 locks{' '}
        <code className="font-mono text-zinc-200">rank=3</code> in parallel—limited only by DB capacity{' '}
        <code className="font-mono text-zinc-200">C</code>.
      </>
    ),
    catchAtScale: (
      <>
        <code className="font-mono text-zinc-200">SKIP LOCKED</code> relaxes strict global rank order (buyer 2 can get{' '}
        <code className="font-mono text-zinc-200">rank=2</code> if buyer 1 rolls back{' '}
        <code className="font-mono text-zinc-200">rank=1</code>) and does not eliminate MVCC scan overhead if thousands
        of expired or held rows accumulate at the front of the index without cleanup.
      </>
    ),
  },
  {
    id: 'redis-lease',
    title: 'Advisory Redis SET NX lease overruns vs. database truth',
    category: 'DB guards',
    summary: 'Time-based cache locks expire while a stalled worker still thinks it owns the seat.',
    definition: (
      <>
        A Redis <code className="font-mono text-zinc-200">SET seat:A12 hold_1 NX PX 5000</code> key is an{' '}
        <strong>advisory lease</strong>: Redis deletes the lock when the clock hits 5 seconds, not when the worker
        finishes. Because the database has no idea whether the worker&apos;s lease is still valid, Redis alone cannot
        guarantee mutual exclusion.
      </>
    ),
    howItWorks: (
      <>
        Worker A acquires <code className="font-mono text-zinc-200">seat:A12</code> with a 5 s lease, then pauses for
        8 s during a GC pause or slow payment call. At second 5, Redis expires the key; Worker B acquires{' '}
        <code className="font-mono text-zinc-200">seat:A12</code> and inserts a booking. At second 8, Worker A wakes up
        and inserts its own booking—producing a double sale unless Postgres enforces{' '}
        <code className="font-mono text-zinc-200">UNIQUE (event_id, seat_id)</code>. An asynchronous Redis primary
        failover can also drop a just-written lock before it reaches the replica.
      </>
    ),
    catchAtScale: (
      <>
        Making an external lock safe for correctness requires storage-side fencing tokens (covered in M15). In a
        single-region booking service, putting Redis in front of Postgres adds a network hop and a second failure domain
        (Redis down = bookings fail) without replacing the DB constraint. Use Redis at most to shed duplicate clicks
        early—never as the sole guard.
      </>
    ),
  },
  {
    id: 'hold-lifecycle',
    title: 'Hold lifecycle & dead holds: lazy expiry vs. cron vs. store TTL',
    category: 'Holds & retries',
    summary: 'Abandoned carts strand seats for TTL + expiry delay; lazy expiry sets expiry delay to zero.',
    definition: (
      <>
        A <strong>hold</strong> reserves a seat while a buyer enters card details; a <strong>dead hold</strong> is a hold
        whose buyer abandoned checkout. By Little&apos;s law, dead holds equal{' '}
        <code className="font-mono text-zinc-200">hold rate × (1 − c) × (TTL + expiry delay)</code>, where{' '}
        <code className="font-mono text-zinc-200">c</code> is checkout conversion. <strong>Lazy expiry</strong> treats
        any row with <code className="font-mono text-zinc-200">hold_expires_at &lt; now()</code> as open right inside
        the SQL query so expiry delay is 0.
      </>
    ),
    howItWorks: (
      <>
        With <code className="font-mono text-zinc-200">TTL = 10 min</code> and{' '}
        <code className="font-mono text-zinc-200">c = 60%</code> conversion, 40% of seats return after wave 1, 40% of
        those after wave 2, and so on—taking{' '}
        <code className="font-mono text-zinc-200">k = ln 100 / ln(1 / 0.4) ≈ 5</code> waves. Under lazy expiry, selling
        99% takes <code className="font-mono text-zinc-200">≈ 5 × 10 min = 50 min</code>. If availability instead means
        &ldquo;no row in holds&rdquo; and an hourly cron deletes expired rows (average +30 min delay), each wave takes
        40 min and sell-99% stretches to <code className="font-mono text-zinc-200">≈ 3.3 hours</code> while fans see
        false &ldquo;sold out&rdquo; screens. DynamoDB TTL is even slower: expired items are deleted &ldquo;typically
        within a few days&rdquo; and still appear in reads until removed.
      </>
    ),
    catchAtScale: (
      <>
        Lazy expiry makes seats claimable on the exact second they expire, but you still need a small-batch background
        reaper (<code className="font-mono text-zinc-200">LIMIT 1000 FOR UPDATE SKIP LOCKED</code>) to prune old hold
        rows so indexes stay compact—and seat-map reads must filter{' '}
        <code className="font-mono text-zinc-200">hold_expires_at &gt; now()</code>.
      </>
    ),
  },
  {
    id: 'idempotency-keys',
    title: 'API idempotency keys against client-timeout ghost holds',
    category: 'Holds & retries',
    summary: 'Stop 3-second client timeout retries from allocating duplicate holds nobody pays for.',
    definition: (
      <>
        An <strong>API idempotency key</strong> is a client-generated UUID tied to one user&apos;s booking intent (one
        button press), stored in the same database transaction as the hold. If the client retries after a network drop or
        timeout, the server recognizes the key and returns the original hold instead of reserving another seat. (PSP
        charge idempotency is covered separately in M18.)
      </>
    ),
    howItWorks: (
      <>
        At peak load, <code className="font-mono text-zinc-200">user_42</code> sends{' '}
        <code className="font-mono text-zinc-200">POST /reserve</code> with{' '}
        <code className="font-mono text-zinc-200">Idempotency-Key: r88</code>. Postgres commits{' '}
        <code className="font-mono text-zinc-200">seat_A12</code> at 3.4 s, right after the mobile app timed out at
        3.0 s. Without a key, the app&apos;s automatic retry claims a second seat (
        <code className="font-mono text-zinc-200">seat_A13</code>) that <code className="font-mono text-zinc-200">user_42</code>{' '}
        never pays for—a ghost hold that also bypasses per-buyer limits. With a unique index on{' '}
        <code className="font-mono text-zinc-200">(buyer_id, idem_key)</code> committed alongside the hold, the retry
        hits the existing key and returns <code className="font-mono text-zinc-200">seat_A12</code> cleanly.
      </>
    ),
    catchAtScale: (
      <>
        Jittered backoff spreads retries out, but it does not make a non-idempotent{' '}
        <code className="font-mono text-zinc-200">POST</code> safe. Return{' '}
        <code className="font-mono text-zinc-200">409 Conflict</code> if a retry arrives while the first request is still
        in flight or with different parameters, enforce per-buyer hold caps in the DB, and keep keys longer than the
        hold TTL (24–72 h) before reaping.
      </>
    ),
  },
  {
    id: 'waiting-room-math',
    title: 'Virtual waiting-room release math & queued-past-inventory cutoff',
    category: 'Admission & channels',
    summary: 'Size admission from DB write capacity—not web pods—and stop queueing fans once supply is exhausted.',
    definition: (
      <>
        A <strong>virtual waiting room</strong> is edge-level admission control that holds excess buyers in a FIFO queue
        and releases them into the reserve flow at a controlled rate{' '}
        <code className="font-mono text-zinc-200">W = u · C / attempts</code>, where{' '}
        <code className="font-mono text-zinc-200">C</code> is DB reserve capacity,{' '}
        <code className="font-mono text-zinc-200">u</code> is target utilization (e.g. 0.70), and{' '}
        <code className="font-mono text-zinc-200">attempts</code> is average tries per buyer after &ldquo;seat taken&rdquo;
        retries.
      </>
    ),
    howItWorks: (
      <>
        Suppose a stadium has <code className="font-mono text-zinc-200">70,000</code> seats (2.5 seats/order, 60%
        conversion), Postgres sustains <code className="font-mono text-zinc-200">C = 1,000 txn/s</code>, target{' '}
        <code className="font-mono text-zinc-200">u = 0.70</code>, and each buyer averages{' '}
        <code className="font-mono text-zinc-200">1.25</code> attempts. Release rate is{' '}
        <code className="font-mono text-zinc-200">W = 0.70 × 1,000 / 1.25 = 560 buyers/s</code>. Inventory can only
        absorb <code className="font-mono text-zinc-200">70,000 / 2.5 / 0.60 ≈ 46,667</code> holds total. If 2,000,000
        fans join at open, <code className="font-mono text-zinc-200">~1.95M</code> are queued past inventory; without an
        early cut-off, fan #1,000,000 waits 30 minutes to land on a page that sold out at second 50.
      </>
    ),
    catchAtScale: (
      <>
        Sizing <code className="font-mono text-zinc-200">W</code> from stateless web servers floods Postgres anyway.
        Validate signed admission tokens at the edge so backend brownouts do not break the queue, use first-arrival
        timestamps (not random lottery polling), filter bots before the queue, and warn or close positions beyond{' '}
        <code className="font-mono text-zinc-200">remaining ÷ seats_per_order ÷ conversion</code>.
      </>
    ),
  },
  {
    id: 'hotel-ota-sync',
    title: 'Hotel room-type counters, overbooking % & OTA sync lag vs. allotments',
    category: 'Admission & channels',
    summary: 'Lock multi-night counters in date order, model overbooking explicitly, and bound partner-channel oversell.',
    definition: (
      <>
        Hotels usually sell fungible <strong>room types per night</strong> rather than named seats, storing one counter
        row per <code className="font-mono text-zinc-200">(hotel_id, room_type_id, date)</code>. When inventory is
        syndicated to Online Travel Agencies (OTAs), each partner sells from a cached copy that lags by{' '}
        <code className="font-mono text-zinc-200">L</code> seconds—creating an oversell window of{' '}
        <code className="font-mono text-zinc-200">partner rate × sync lag − stop-sell buffer</code>.
      </>
    ),
    howItWorks: (
      <>
        A 3-night King room stay updates three rows (<code className="font-mono text-zinc-200">May 2, May 3, May 4</code>)
        in one transaction—always locking dates in ascending order so overlapping stays never deadlock—checking{' '}
        <code className="font-mono text-zinc-200">reserved + n &lt;= total × (1 + overbook%)</code> (for example, 10%
        overbooking to offset expected no-shows). If an OTA pulls availability every 5 minutes (
        <code className="font-mono text-zinc-200">L = 300 s</code>) and sells 0.02 rooms/s near sell-out, up to 6 rooms
        can oversell unless you push real-time updates, set a stop-sell buffer (close OTA sales when remaining ≤ 6), or
        fence off a fixed 10% allotment exclusively for that partner.
      </>
    ),
    catchAtScale: (
      <>
        Fixed allotments guarantee zero cross-channel oversell but strand unsold partner rooms from direct buyers until
        a cut-off deadline; stop-sell buffers trade lost marginal OTA sales against ~$400 guest walk costs. (Multi-region
        active-active LWW and escrow counters are covered in <code className="font-mono text-zinc-200">ddia-06-replication</code>.)
      </>
    ),
  },
];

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
    why: 'Two buyers both read "open" in the seats table and then each inserts a brand-new row into bookings. Because they write two different rows, neither a row lock nor Snapshot Isolation’s first-updater-wins conflict fires—this is the exact phantom / write-skew shape from M09. Only a database-enforced guard on the unit itself (a unique index on (event_id, seat_id), a conditional UPDATE on the seat row, a range exclusion constraint, or SERIALIZABLE) blocks the second buyer.',
  },
  {
    claim: '“Best-available = SELECT … ORDER BY rank LIMIT 1 FOR UPDATE.”',
    why: 'Every buyer’s query selects the exact same top-ranked open seat, creating a head-row convoy where hundreds of transactions queue behind one row lock. When buyer 1 commits, Postgres wakes each waiter, re-evaluates the WHERE clause on that locked row, sees it is now "held", and returns zero rows—forcing every loser to retry on the next row. Throughput collapses to 1,000 / T holds/s (e.g., 20/s at T = 50 ms) no matter how many thousands of seats are open. Adding FOR UPDATE SKIP LOCKED tells each transaction to skip locked rows and immediately grab the next free seat (verified Dec 2026: intended for queue-like tables, "not appropriate for general purposes").',
  },
  {
    claim: '“A Redis lock per seat makes it safe.”',
    why: 'A Redis lock (SET seat:K7 owner NX PX 5000) is a time-based lease released by the clock, not by the worker holding it. If worker A stalls past 5 seconds—due to a GC pause, a slow payment call inside the lock, or a container freeze—or if an async-replicated Redis primary fails over before the key replicates, worker B acquires the lock and both insert bookings. Without a DB constraint behind it, you double-sell the seat; with a DB constraint, Redis adds an extra network hop and a second failure domain for zero extra safety (storage-side fencing tokens are covered in M15).',
  },
  {
    claim: '“Holds expire via a cleanup job / store TTL.”',
    why: 'If a seat counts as unavailable whenever any hold row exists, abandoned carts stay trapped until the cleanup mechanism actually deletes them. An hourly cron sweeper adds ~30 minutes on average to a 10-minute hold; DynamoDB TTL deletes expired items "typically within a few days" and expired items keep appearing in reads until removed (verified Dec 2026, DynamoDB docs). Fans see "sold out" while thousands of seats sit in dead holds, then inventory reappears in erratic waves hours later. Checking hold_expires_at < now() directly in the query (lazy expiry) sets expiry delay to zero.',
  },
  {
    claim: '“Clients retry on timeout; the API is a POST.”',
    why: 'During an on-sale spike, a reserve transaction can commit in Postgres after the mobile client already gave up at its 3-second timeout. When the client retries a plain POST /reserve without an idempotency key, the server allocates a second hold for the same buyer—a ghost hold nobody sees or pays for. Overload immediately turns into stranded inventory and breaks per-buyer seat caps.',
  },
  {
    claim: '“Autoscale the app tier for the on-sale.”',
    why: 'Stateless API servers are not the bottleneck; the hot inventory rows and primary DB commit rate are. Autoscaling also reacts in minutes while an on-sale surge hits in seconds (SeatGeek: "autoscaling alone can’t absorb sudden spikes") (verified Dec 2026). Adding more app pods simply piles more concurrent contenders onto the same saturated database.',
  },
  {
    claim: '“Queue everyone fairly.”',
    why: 'Letting 2,000,000 fans sit in a FIFO queue for 28,000 possible orders forces ~1.95M people to wait 30+ minutes just to hit a "sold out" banner (Shopify’s first checkout throttle caused waits up to 40 minutes, often ending in sold-out carts) (verified Dec 2026). Inventory-aware admission calculates remaining supply ÷ seats per order ÷ conversion and warns or closes the queue early.',
  },
];

export const tradeoffs = [
  {
    title: 'Where correctness lives: DB constraint vs distributed lock vs single writer',
    mid: '“Use a distributed lock (Redis/ZooKeeper) on the seat.”',
    signal:
      'Treat the inventory row itself as the serialization point: enforce uniqueness in the database via UNIQUE (event_id, seat_id), an EXCLUDE range constraint, or a conditional UPDATE that checks affected row count—all crash-safe and idempotent. Reach for a single-writer queue per event (a Kafka partition or SQS FIFO message group) only when you need strictly ordered command processing or your store lacks constraints, accepting an async "pending" UX and a per-event throughput ceiling. A Redis lease lock is strictly an optional latency shortcut to shed duplicate clicks early—never the sole guard.',
  },
  {
    title: 'Hold TTL and expiry mechanics vs conversion and stranded inventory',
    mid: '“Hold for 10 minutes.”',
    signal:
      'Hold TTL balances giving real buyers enough time to finish 3-D Secure or wallet flows against keeping inventory moving. By Little’s law, abandoned carts strand dead holds = hold rate × (1 − conversion) × (TTL + expiry delay). Putting hold_expires_at < now() directly into availability queries (lazy expiry) drops expiry delay to zero so time to sell 99% of seats stays near k × TTL (where k = ln 100 / ln(1/(1 − c)) release waves—about 5 waves at 60% conversion). Pair this with DB-enforced per-buyer hold caps and shorter TTLs for suspicious sessions.',
  },
  {
    title: 'Admission control vs fairness vs honesty',
    mid: '“Add a queue page.”',
    signal:
      'Derive the waiting-room release rate directly from the inventory write path (W = target_util × C_db / attempts_per_buyer), never from stateless web capacity. Issue signed access tokens validated at the edge so the queue keeps working even if origin backends degrade (Cloudflare, SeatGeek). Preserve fairness using first-arrival timestamps or FIFO time buckets (Shopify’s P-controller threshold eliminated random lottery variance), filter bots before the queue via registration and account caps, and close or warn queue positions once remaining seats ÷ seats per order ÷ conversion can no longer reach them.',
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
        The strongest all-around single-region booking store. Enforce no-double-sale with{' '}
        <code>UNIQUE (event_id, seat_id)</code> on confirmed bookings, claim holds atomically with{' '}
        <code>
          UPDATE seats SET status=&apos;held&apos;, hold_id=:h, expires_at=now()+:ttl WHERE id=:s AND
          (status=&apos;open&apos; OR expires_at &lt; now()) RETURNING id
        </code>{' '}
        (giving instant lazy expiry when a cart lapses), and use{' '}
        <code>EXCLUDE USING GIST (room WITH =, during WITH &amp;&amp;)</code> with <code>btree_gist</code> to block
        overlapping hotel room-nights or time slots <em>(verified Dec 2026, PG docs)</em>. Use{' '}
        <code>FOR UPDATE SKIP LOCKED</code> (Postgres 9.5+) so best-available queries and hold-cleanup workers skip
        rows already locked by peers instead of piling into a head-row convoy <em>(verified, depesz / commit message)</em>.
        Enforce per-buyer hold caps via a partial unique index or a per-buyer counter row in the same transaction.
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
        A conditional <code>PutItem</code> or <code>UpdateItem</code> keyed by seat is a genuine DB-enforced guard: only
        one buyer can flip the item when the condition checks availability. The critical trap is relying on DynamoDB TTL
        to release abandoned carts: background deletion happens &ldquo;typically within a few days&rdquo;, expired items
        still show up in reads until removed (so queries must filter them out), and TTL deletions emit service-delete
        events on DynamoDB Streams <em>(verified Dec 2026)</em>. Instead, store an explicit <code>expires_at</code>{' '}
        timestamp and enforce lazy expiry right inside the write condition (
        <code>attribute_not_exists(hold) OR expires_at &lt; :now</code>). Throughput on a single hot seat item is capped
        by its partition limit (covered in M01; not re-matrixed here).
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
        Passing the item&apos;s ETag in an <code>If-Match</code> header provides optimistic concurrency per seat (if
        another buyer modified the item first, your write gets HTTP 412). Unique key policies only enforce uniqueness
        inside a single logical partition, so you must partition inventory by <code>event_id</code>—which also means
        one blockbuster event shares one logical partition&apos;s RU ceiling <em>(unverified)</em>. TTL cleanup runs in
        the background using spare RUs; expired items are reportedly hidden from queries even before physical deletion{' '}
        <em>(unverified; verify before relying on lazy semantics)</em>.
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
        Spanner&apos;s read-write transactions acquire locks on read rows and abort conflicting writers with{' '}
        <code>ABORTED</code>. Client libraries automatically re-run the entire transaction callback on abort, so any
        external side effect placed inside the callback (charging a card, sending an email, calling a webhook) will run
        multiple times—keep all side effects outside the transaction <em>(unverified mechanism names)</em>. Row-deletion
        (TTL) policies reclaim storage asynchronously and should be treated as garbage collection, not instant hold
        expiry <em>(unverified)</em>.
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
        Supports <code>FOR UPDATE SKIP LOCKED</code> and <code>NOWAIT</code> for lock-free best-available seat grabs{' '}
        <em>(unverified version: 8.0)</em>. Avoid the check-then-insert pattern under MySQL&apos;s default{' '}
        <code>REPEATABLE READ</code>: InnoDB takes next-key gap locks that frequently deadlock competing inserts (M09);
        a unique index on <code>(event_id, seat_id)</code> or a conditional seat-row <code>UPDATE</code> is cleaner and
        faster. Because MySQL lacks PostgreSQL&apos;s range <code>EXCLUDE</code> constraints, preventing overlapping
        hotel stays requires one materialized counter or reservation row per room-night.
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
        <code>SET key val NX PX ms</code> creates a time-limited advisory lease, not a durable lock. ElastiCache
        replicates asynchronously to standbys, so a primary failover can silently lose a just-acquired lock and let a
        second buyer in; MemoryDB&apos;s durable transaction log narrows the failover loss window but still cannot stop
        a stalled worker from waking up after its lease expired and writing to Postgres{' '}
        <em>(unverified durability detail)</em>. Use it at most to shed obvious duplicate clicks early; keep the DB
        constraint as the true guard.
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
        Acquiring the lock across a majority of N independent Redis primaries eliminates single-node failover loss, but
        safety still hinges on bounded process pauses and clock drift—if a worker freezes past the lease TTL, the
        storage layer still accepts its stale write unless protected by a monotonic fencing token. Full lease-safety and
        fencing mechanics belong to M15 (Kleppmann&apos;s analysis is reserved there).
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
        Routing all reserve commands for one event into a single SQS FIFO message group gives one ordered consumer
        eliminating row-lock contention, at the cost of a per-group throughput ceiling and an async &ldquo;we&apos;re
        confirming your seats&rdquo; UX; exact queue/group rate limits and the 5-minute deduplication window should be
        verified against current AWS docs <em>(all unverified)</em>. Because SQS guarantees at-least-once delivery on
        visibility timeout, the consumer must still write through a DB unique constraint or idempotency key so
        redelivered messages never double-book.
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
        Mapping each <code>event_id</code> to a Service Bus session ensures strict FIFO ordering with one active
        receiver processing reserve requests sequentially; scheduled messages can trigger hold cleanup. If the worker
        loses its session lock during a pause or crash, another worker receives the redelivered messages—so the DB write
        must still be idempotent and guarded <em>(unverified)</em>.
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
        Keying reserve commands by <code>event_id</code> funnels all writes for an event to one partition and one
        consumer, removing DB lock contention at the cost of a single-threaded ceiling and async UX. Any consumer-group
        rebalance pauses command processing for every event assigned to that partition (M05 mechanics, not re-taught),
        so blockbuster on-sales need dedicated partitions.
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
        A reference architecture you deploy and operate inside your own AWS account (typically API Gateway, Lambda,
        DynamoDB/ElastiCache, and CloudFront) that assigns FIFO queue positions and issues signed JWT admission tokens
        checked at the edge—not a turnkey managed SaaS product <em>(unverified composition)</em>.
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
        Azure does not ship a first-party virtual waiting room <em>(unverified)</em>, so teams typically pair Azure
        Front Door with Queue-it at the edge to validate signed admission tokens before requests hit origin. Note that
        Front Door WAF rate limits drop traffic instead of holding fans in a fair FIFO queue.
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
        Useful for filtering automated bot fleets and enforcing per-IP or per-client rate caps{' '}
        <em>(unverified features)</em>, but rate limiting is not a FIFO waiting room: throttled fans receive HTTP 429
        and hammer refresh, turning the on-sale into a race that the fastest scripts win.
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
        Caps concurrency via two dials—Total Active Users and New Users per Minute—grouping waiting fans into
        one-minute FIFO buckets served oldest-first. Edge slots are allocated across data centres using the traffic
        ratio from two minutes earlier and split evenly across Workers, synced via Durable Objects while each fan&apos;s
        queue state lives in an encrypted cookie <em>(verified Dec 2026, Cloudflare 2021)</em>. Because each edge worker
        decides locally without a synchronous global call, propagation delay causes only small, bounded local overshoot
        by design.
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
    text: 'Time-boxed accelerator reservations (such as cloud ML capacity blocks; unverified product names) behave exactly like hotel room-nights: per-cluster-per-hour counters or Postgres range exclusion constraints, short checkout holds with lazy expiry, and regional/partner syndication guarded by stop-sell buffers.',
  },
  {
    concept: 'Inference admission is a waiting room',
    text: 'An LLM serving fleet has a hard GPU KV-cache memory budget; admitting prompts faster than the batch scheduler can hold their KV blocks forces preemption and costly recompute. Size the release rate from KV-cache capacity (the real "inventory write path") with a FIFO or priority queue in front—not from HTTP server concurrency.',
  },
  {
    concept: 'KV-cache blocks are held seats',
    text: 'A request that stalls mid-generation (slow client streaming or a long external tool call) pins scarce KV blocks just like an abandoned ticket cart. Hold timeouts and lazy reclamation obey the exact same Little’s-law stranded-inventory formula: dead blocks = idle rate × (timeout + reclaim delay).',
  },
  {
    concept: 'Agents book on your behalf',
    text: 'Autonomous agent loops routinely retry tool calls (reserve_seat, book_room) after network timeouts or model re-plans. Without an idempotency key per booking intent, an agent creates ghost duplicate holds just like a mobile app—require a client-generated key on every tool call and replay the original hold.',
  },
  {
    concept: 'AI bots in on-sales',
    text: 'LLM-driven browser agents mimic human clicks well enough to bypass basic CAPTCHAs. Defending fair access depends more on pre-sale registration (Verified Fan), DB-enforced per-account hold caps, and shorter hold TTLs for suspicious sessions than on visual puzzles.',
  },
  {
    concept: 'Quota and credit pools',
    text: 'Per-tenant token quotas spent concurrently across multiple regions or API keys behave like OTA hotel channels: a lagging shared counter oversells by spend rate × sync lag. Bound exposure with fixed per-region allotments or a stop-sell buffer near zero.',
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
        A Redis <code>SET NX PX 5000</code> key is a time-based <strong>advisory lease</strong>: Redis deletes it after
        five seconds whether or not the worker finished. If worker A stalls past five seconds (a GC pause, a slow
        Postgres commit during the on-sale spike, or a container freeze), worker A still believes it owns the seat while
        worker B grabs the expired lock—and both insert rows into <code>bookings</code>. An asynchronous Redis primary
        failover can also drop a newly acquired key before it reaches the replica. With no unique constraint in
        Postgres, nothing stops the second row: two fans buy the exact same seat, and you only discover it when they
        scan tickets at the gate. &ldquo;Redis serializes access&rdquo; holds only when every worker finishes inside the
        lease and Redis never fails over.
      </>
    ),
    fix: (
      <>
        Enforce correctness inside Postgres: add <code>UNIQUE (event_id, seat_id)</code> on <code>bookings</code> and
        claim holds with one conditional{' '}
        <code>
          UPDATE seats SET status=&apos;held&apos;, hold_id=:h, expires_at=now()+&apos;10 min&apos; WHERE id=:s AND
          (status=&apos;open&apos; OR expires_at &lt; now())
        </code>
        , checking that exactly 1 row was updated. Drop the Redis lock altogether, or keep it strictly as a fast
        pre-filter to shed obvious duplicate clicks. If an external lock is ever needed, writes must pass a monotonic
        fencing token validated by the database (M15).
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
        Every concurrent best-available request picks the exact same lowest-rank open seat (e.g. <code>rank=1</code>),
        forming a <strong>head-row convoy</strong> behind a single row lock. When the first buyer commits and marks it
        held, Postgres wakes every queued transaction, re-evaluates the <code>WHERE status=&apos;open&apos;</code>{' '}
        predicate against that locked row, finds it no longer matches, and returns zero rows—forcing every waiter to
        retry and pile onto <code>rank=2</code>. With a 50 ms transaction, the entire arena sells at roughly{' '}
        <code>1,000 / 50 ms = 20 seats/s</code> regardless of how many seats remain, while blocked waiters exhaust DB
        connections needed by pick-your-seat buyers. At 40,000 buyers in the first minute, that creates a 33-minute
        spinner (<code>40,000 ÷ 20/s</code>).
      </>
    ),
    fix: (
      <>
        Switch to <code>… ORDER BY rank LIMIT :n FOR UPDATE SKIP LOCKED</code> so each transaction skips seats already
        locked by peers and immediately claims the next open rows; keep the transaction tight (only the select and hold
        update). For contiguous seat blocks, lock candidate blocks in rank order with <code>SKIP LOCKED</code>, and
        partition hot sections if needed.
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
        Treating a seat as unavailable whenever <em>any</em> row exists in <code>holds</code> turns every abandoned
        checkout into a long-lived <strong>dead hold</strong>. An abandoned 10-minute hold stays blocked until the top
        of the hour—adding 30 minutes on average, so each seat sits idle for ~40 minutes instead of 10. At 60% checkout
        conversion, ~40% of first-minute holds are abandoned: the site flashes &ldquo;sold out&rdquo; while thousands of
        seats are stranded, then seats reappear in hourly waves after disappointed fans have already left. The massive
        top-of-hour bulk <code>DELETE</code> also contends with live checkout writes.
      </>
    ),
    fix: (
      <>
        Use <strong>lazy expiry</strong>: encode expiry directly in the availability check and conditional update (
        <code>status=&apos;open&apos; OR expires_at &lt; now()</code>) so expired holds become claimable the instant
        their TTL lapses (zero expiry delay). Prune old rows later in small background batches (
        <code>DELETE … WHERE id IN (SELECT id … LIMIT 1000 FOR UPDATE SKIP LOCKED)</code>) and graph &ldquo;dead-hold
        seat-minutes&rdquo; on your on-sale dashboard.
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
        Under on-sale spike latency, some reserve transactions commit in Postgres at 3.5 s—just after the mobile app
        timed out at 3 s. Because each retry mints a fresh hold, the client accidentally locks a second and third seat
        the buyer never sees or pays for (<strong>ghost holds</strong>). Per-buyer eight-seat limits are checked per
        request rather than per intent, and every duplicate strands a seat for the full hold TTL right when supply is
        scarcest. Jittered backoff spreads traffic over time; it does not make a non-idempotent <code>POST</code> safe.
      </>
    ),
    fix: (
      <>
        Require a client-generated <code>Idempotency-Key</code> UUID per reserve intent, persist it with{' '}
        <code>UNIQUE (buyer_id, key)</code> inside the same Postgres transaction as the hold, and replay the original
        hold on retry (returning <code>409 Conflict</code> if the first request is still in flight or payload parameters
        changed). Enforce the eight-seat cap against active DB holds—never in the client—and reap keys after the hold
        TTL plus a safety margin.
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
        <strong>Release rate:</strong> <code>W = u × C ÷ attempts = 0.7 × 1,000 ÷ 1.25 = 560 buyers/s</code>. Sizing
        from stateless web servers (say 5,000/s) would push <code>5,000 × 1.25 = 6,250 txn/s</code> onto a 1,000 txn/s
        primary and saturate it immediately.
      </li>
      <li>
        <strong>First &ldquo;sold out&rdquo;:</strong> <code>560 buyers/s × 2.5 seats/order = 1,400 seats/s</code>;{' '}
        <code>70,000 ÷ 1,400 = 50 s</code>. Every seat is held (though 40% will be abandoned) in under one minute.
      </li>
      <li>
        <strong>Total holds needed:</strong> <code>70,000 ÷ 2.5 = 28,000</code> paid orders; since only 60% of holds
        convert, you need <code>28,000 ÷ 0.6 ≈ 46,667 holds</code>. About 28,000 seats (40%) expire and return 10 min
        after wave 1, then 40% of those after wave 2, taking <code>ln 100 / ln(1/0.4) ≈ 5</code> waves × 10 min ≈ 50 min
        to sell 99% under lazy expiry. With an hourly sweeper (+30 min avg delay), each wave stretches to ~40 min (≈ 3.3 h).
      </li>
      <li>
        <strong>Queued for nothing:</strong> <code>2,000,000 − 46,667 ≈ 1,953,333 ≈ 1.95M</code> fans can never obtain
        a ticket. Honest waiting rooms warn them early (Ticketmaster noted Eras Tour demand implied over 900 stadium
        shows) <em>(verified Dec 2026)</em>.
      </li>
      <li>
        <strong>Wait at position 1,000,000:</strong> <code>1,000,000 ÷ 560 buyers/s ≈ 1,786 s ≈ 30 min</code> spent
        watching a progress bar for an event that sold out at second 50. Close or warn the queue once{' '}
        <code>remaining seats ÷ 2.5 ÷ 0.6 &lt; position</code>.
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
        midLevel: '“Put a queue page in front of the website.”',
        signal:
          'Derive release rate from the inventory write path: W = target_util × C_inventory / attempts_per_buyer (not web-server capacity), dynamically steered by a feedback controller watching DB utilization, lock waits, or hold rate.',
        redFlag: '“Autoscale the API tier to handle the 3M spike.”',
      },
      {
        criterion: 'Fairness',
        midLevel: '“Random lottery polling on refresh” (which caused 40-minute wait variance in Shopify v1).',
        signal:
          'Sign a first-arrival timestamp or FIFO bucket token at entry (Cloudflare one-minute buckets; Shopify’s P-controller timestamp threshold). Randomize people who arrived before 10:00 in a pre-queue, then enforce strict FIFO after open.',
      },
      {
        criterion: 'Edge-validated tokens & failure isolation',
        signal:
          'Validate signed admission tokens at the CDN/edge without calling origin, run the waiting room on separate infrastructure from the ticketing stack (SeatGeek pattern), and define fail-open vs. fail-closed behavior ahead of time.',
      },
      {
        criterion: 'Bots and per-account limits',
        signal:
          'Filter bots before the queue via pre-sale registration (Verified Fan) and edge challenges, enforce per-account active hold caps inside the database, and shorten hold TTLs for suspicious sessions.',
      },
      {
        criterion: 'Honesty & early cut-off',
        signal:
          'Compute remaining inventory ÷ seats_per_order ÷ conversion; warn or close queue positions past that threshold instead of letting millions wait for nothing, and clearly communicate returned-hold waves.',
        redFlag: '“Keep everyone waiting in line until every last ticket is paid.”',
      },
    ],
    modelAnswer:
      'Size the waiting room release rate W = u × C_db / attempts directly from the inventory primary (with a dynamic feedback loop on DB load and reserve p99), run it on isolated edge infrastructure using signed FIFO tokens validated without origin calls (Cloudflare / SeatGeek pattern), randomize pre-open arrivals then serve FIFO, block bots ahead of the queue with pre-registration and DB-enforced account caps, and close/warn positions beyond remaining ÷ seats_per_order ÷ conversion (avoiding the Ticketmaster 2022 3.5B-request pile-up). Track holds/s, reserve p99, and % of admitted buyers who secure a hold.',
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
        midLevel: '“We need a lock around the booking code.”',
        signal:
          'Identify the root cause as a check-then-insert race (the phantom / write-skew shape from M09): two requests both saw remaining spots > 0 and inserted separate booking rows with no DB constraint or atomic counter check.',
        redFlag: '“Add a short sleep and retry on conflict.”',
      },
      {
        criterion: 'DB guard',
        signal:
          'Use Postgres as the source of truth: either per-spot rows with UNIQUE (class_id, spot_no), or an atomic counter UPDATE classes SET booked = booked + 1 WHERE id = :c AND booked < capacity RETURNING booked, plus UNIQUE (class_id, member_id) so one member cannot book the same class twice.',
      },
      {
        criterion: 'Why not Redis',
        signal:
          'Explain that a Redis SET NX PX lock is only an advisory lease: a worker GC pause past the lease or an async failover allows double booking unless the DB still enforces a constraint (and real external lock safety requires fencing tokens from M15). Redis also adds a second failure domain.',
      },
      {
        criterion: 'Contention',
        signal:
          'At a few hundred bookings/s, a single-statement conditional UPDATE holds the class row lock for ~1 ms—plenty of headroom without a distributed lock. Use FOR UPDATE SKIP LOCKED if assigning specific bike/mat spots, and model the waitlist as a simple queue table.',
      },
      {
        criterion: 'Idempotency',
        signal:
          'Require a client-generated idempotency key per booking attempt stored in the same transaction so flaky mobile retries at 7 a.m. return the existing booking instead of consuming a second spot.',
      },
    ],
    modelAnswer:
      'Ship Postgres alone—no Redis lock. Fix the check-then-insert race with either an atomic conditional counter (UPDATE classes SET booked = booked + 1 WHERE id = :c AND booked < capacity) or per-spot rows with UNIQUE (class_id, spot_no) plus UNIQUE (class_id, member_id), pair it with a transactional API idempotency key for mobile retries, and use FOR UPDATE SKIP LOCKED for specific spot assignment or waitlist promotion. A Redis lease still needs the DB constraint behind it to survive pauses and failovers, so use Redis at most as an optional per-user rate limiter.',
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
        midLevel: '“Poll the OTA API more frequently.”',
        signal:
          'Frame the bug clearly: each OTA sells from a lagging replica of room-night counts with no cross-company write coordination, so expected oversell near sell-out ≈ partner sales rate × sync lag (5 min).',
        redFlag: '“Run a distributed transaction (2PC) across all four OTAs.”',
      },
      {
        criterion: 'Levers',
        signal:
          'Combine four concrete levers: (1) switch from 5-minute pull to event-driven push (Availability, Rates & Inventory / ARI updates on every change); (2) add a stop-sell buffer closing OTA channels when remaining rooms ≤ k; (3) carve out fixed allotments for the highest-volume OTA with an automated release-back cut-off; and (4) tie explicit overbooking % to historical no-show rates vs. ~$400 walk cost (industry practice, unverified terminology).',
      },
      {
        criterion: 'Ownership',
        signal:
          'Keep one authoritative inventory owner—the hotel Property Management System (PMS)—applying Software Architecture: The Hard Parts Ch 9 single-writer ownership; OTAs either draw from fenced allotments or confirm holds through the PMS.',
      },
      {
        criterion: 'Reconciliation',
        signal:
          'Run near-real-time and nightly reconciliation comparing OTA booking feeds against the PMS so discrepancies are caught days before check-in rather than at the front desk; track oversells/night, walk cost, and unsold allotment waste.',
      },
      {
        criterion: 'Economics',
        signal:
          'Push back honestly on "zero oversells with zero lost revenue": stricter buffers and unused allotments leave rooms empty. Set the stop-sell threshold where the marginal cost of walking one guest (~$400 + reputation) equals the expected lost revenue of closing OTA sales one room earlier.',
      },
    ],
    modelAnswer:
      'Explain why "zero oversells and zero lost revenue" is a direct trade-off: with 5-minute pull lag, OTAs sell from stale counts (oversell ≈ partner rate × sync lag). Keep the PMS as the single authoritative owner, move from 5-minute polling to push-based ARI updates on inventory changes, enforce per-property stop-sell buffers sized from peak OTA sales rate × lag, grant fenced fixed allotments (with an evening release-back cut-off) to the highest-volume OTA, set an explicit overbooking budget calibrated to no-show forecasts vs. ~$400 walk cost, and run automated PMS-vs-OTA reconciliation with pre-arrival alerts.',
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
      explanation: 'Correct: Postgres enforces uniqueness on the index entry itself, so the second insert fails regardless of timing, retries, or app bugs.',
    },
    {
      id: 'redis',
      text: 'A Redis SET seat:{id} NX PX 5000 lock taken before inserting the booking.',
      explanation: 'Wrong: a Redis lock is an advisory lease—if the holder stalls past 5 s or an async replica promotes during failover, a second buyer acquires the lock and both insert bookings.',
    },
    {
      id: 'conditional',
      text: "UPDATE seats SET status = 'held' WHERE id = :s AND status = 'open', treating 0 affected rows as “taken”.",
      correct: true,
      explanation: 'Correct: Postgres locks the seat row for the first writer, then re-checks status = \'open\' for any concurrent writer—so only one transaction updates the row and sees 1 affected row.',
    },
    {
      id: 'rr-check',
      text: 'SELECT status at REPEATABLE READ, then INSERT INTO bookings if open (no constraint).',
      explanation: 'Wrong: both transactions see "open" in their snapshot and insert two separate rows into bookings, so Snapshot Isolation detects no write-write conflict (the M09 phantom / write-skew shape).',
    },
    {
      id: 'exclude',
      text: 'EXCLUDE USING GIST (room WITH =, during WITH &&) on room reservations.',
      correct: true,
      explanation: 'Correct: Postgres rejects any new reservation whose date range overlaps an existing reservation for the same room (verified, PG docs).',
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
