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
// §3 Cloud & open-source comparison: clocks and id generation
// "(verified)" = read from the vendor's docs or cited reading in Dec 2026. "(unverified)" = from memory; check before relying on it.

export const criteria: TradeoffCriterion[] = [
  { key: 'what', label: 'Provides', description: 'Clock service, id generator or both' },
  { key: 'timeOrdered', label: 'Time-ordered', kind: 'boolean', description: 'Values sort roughly by creation time' },
  {
    key: 'bytes',
    label: 'Id size',
    kind: 'number',
    unit: 'bytes',
    higherIsBetter: false,
    description: 'Stored size of one id (— for clock rows)',
  },
  { key: 'coordination', label: 'Coordination', description: 'None / per-node / per-id round trip' },
  { key: 'bound', label: 'Error bound or ceiling', description: 'Clock uncertainty, or id throughput limit' },
  { key: 'clockFault', label: 'On a clock fault', description: 'What a step back or bad clock does' },
  { key: 'locality', label: 'B-tree locality', kind: 'rating', description: '5 = append-only inserts, 1 = random' },
  { key: 'ops', label: 'Ops ease', kind: 'rating', description: '5 = nothing to run' },
];

export const options: TradeoffOption[] = [
  {
    id: 'aws-timesync',
    name: 'Amazon Time Sync + ClockBound',
    provider: 'aws',
    category: 'Clock',
    values: {
      what: 'NTP/PTP + error-bounded API',
      timeOrdered: true,
      bytes: null,
      coordination: 'None',
      bound: 'Microsecond-accurate via PHC on supported Nitro instances (verified)',
      clockFault: 'ClockBound returns [earliest, latest]; app decides',
      locality: null,
      ops: 5,
    },
    notes: (
      <>
        Local endpoint <code>169.254.169.123</code> (IPv6 <code>fd00:ec2::123</code> on Nitro) <em>(verified)</em>.
        Microsecond accuracy comes from the PTP hardware clock (PHC) exposed through ENA (driver 2.10.0+) on Linux; the
        enhanced service requires a <code>precision-time</code> placement-group strategy on listed families (M7a/M7g/M7i,
        C7a/C7i, R7a/R7i, I8g and later) <em>(verified)</em>. <strong>Leap seconds differ by path:</strong> the public{' '}
        <code>time.aws.com</code> endpoint smears, the PHC “will add the leap second following UTC standards” (steps){' '}
        <em>(verified)</em>, so mixing the two in one fleet reproduces the “mixed smear” case in the simulator. Link-local
        services including NTP are limited to 1,024 packets/s per instance <em>(verified)</em>. ClockBound returns an
        interval, not a point, which is what a commit-wait or “is this timestamp in the past” check needs. Aurora DSQL uses
        this clock infrastructure (AWS Database Blog part 5; body not read when the spec was written).
      </>
    ),
  },
  {
    id: 'aurora-seq',
    name: 'Aurora / RDS PostgreSQL sequence',
    provider: 'aws',
    category: 'Id source',
    values: {
      what: 'bigint identity / nextval',
      timeOrdered: true,
      bytes: 8,
      coordination: 'Per-id round trip (or CACHE per session)',
      bound: 'One writer; RTT-bound across regions',
      clockFault: 'None (no clock)',
      locality: 5,
      ops: 5,
    },
    notes: (
      <>
        <code>nextval</code> is non-transactional: rolled-back inserts leave gaps, and <code>CACHE n</code> gives each
        session a private block, so ids from two sessions interleave out of commit order (the sequence-block inversion in
        the simulator). Ids are not commit order even with <code>CACHE 1</code>: a transaction that took id 100 can commit
        after id 101. Logical replication does not replicate sequence state{' '}
        <em>(unverified for current major versions)</em>: after a blue/green or logical cut-over, reset sequences or
        collide. Cross-region writers to one sequence pay the RTT per id.
      </>
    ),
  },
  {
    id: 'ddb-counter',
    name: 'DynamoDB atomic counter item',
    provider: 'aws',
    category: 'Id source',
    values: {
      what: 'UpdateItem ADD on one item',
      timeOrdered: true,
      bytes: 8,
      coordination: 'Per-id round trip to one item',
      bound: 'One item = one partition (see M01)',
      clockFault: 'None',
      locality: 3,
      ops: 4,
    },
    notes: (
      <>
        A single counter item is one partition key on one partition; its per-partition write limit (see M01, not
        re-matrixed) caps id throughput, and every id is a conditional write round trip. Use it to hand out{' '}
        <strong>blocks</strong> (ADD 1,000) for hi/lo allocation, never per id. DynamoDB itself hashes the partition key, so
        time-ordered ids as partition keys do not hot-spot; time-ordered <em>sort keys</em> within one partition key do.
      </>
    ),
  },
  {
    id: 'azure-time',
    name: 'Azure VM time sync (Hyper-V host / PTP device)',
    provider: 'azure',
    category: 'Clock',
    values: {
      what: 'Host time via VMICTimeSync / /dev/ptp_hyperv (unverified)',
      timeOrdered: true,
      bytes: null,
      coordination: 'None',
      bound: 'Not published as a bound (unverified)',
      clockFault: 'Host-driven steps possible after pause/migration (unverified)',
      locality: null,
      ops: 4,
    },
    notes: (
      <>
        Linux VMs get host time via Hyper-V (VMICTimeSync) and a PTP clock source; chrony is the recommended client{' '}
        <em>(unverified)</em>. Host maintenance and live migration can pause a VM; on resume the guest clock is corrected,
        which is a step from the application’s point of view. Treat VM pause as a clock event.
      </>
    ),
  },
  {
    id: 'azure-sql-seq',
    name: 'Azure SQL IDENTITY / SEQUENCE',
    provider: 'azure',
    category: 'Id source',
    values: {
      what: 'Identity column, sequence object, NEWSEQUENTIALID()',
      timeOrdered: true,
      bytes: 8,
      coordination: 'Per-id (cached)',
      bound: 'One primary',
      clockFault: 'None',
      locality: 5,
      ops: 5,
    },
    notes: (
      <>
        Identity values are cached; after a restart or failover the cache is lost and the next value jumps, typically by
        1,000 (<code>int</code>) or 10,000 (<code>bigint</code>) <em>(unverified)</em>. <code>IDENTITY_CACHE = OFF</code>{' '}
        removes the jump at a throughput cost. <code>NEWSEQUENTIALID()</code> is sequential only per machine and restarts
        lower after a reboot <em>(unverified)</em>; it is not a global ordering.
      </>
    ),
  },
  {
    id: 'cosmos-ids',
    name: 'Cosmos DB id + _ts',
    provider: 'azure',
    category: 'Id source',
    values: {
      what: 'Client-supplied id; _ts system timestamp',
      timeOrdered: false,
      bytes: 16,
      coordination: 'None (client generates)',
      bound: 'No server sequence',
      clockFault: '_ts is server time, seconds (unverified)',
      locality: 3,
      ops: 5,
    },
    notes: (
      <>
        No server-side auto-increment; the client supplies <code>id</code> (string, unique within a logical partition).{' '}
        <code>_ts</code> is the server’s last-modified time in epoch seconds <em>(unverified)</em>: too coarse to order
        events and changed on every update. Change-feed order is guaranteed only within a logical partition key, so
        ordering requirements become a partition-key choice.
      </>
    ),
  },
  {
    id: 'spanner-tt',
    name: 'Spanner TrueTime + commit timestamps',
    provider: 'gcp',
    category: 'Clock',
    values: {
      what: 'Commit timestamps with external consistency',
      timeOrdered: true,
      bytes: 8,
      coordination: 'Commit wait ≈ ε',
      bound: 'ε up to ~7 ms (verified, via CockroachDB post)',
      clockFault: 'Waits out uncertainty',
      locality: null,
      ops: 5,
    },
    notes: (
      <>
        TrueTime exposes <code>[earliest, latest]</code>; a read-write transaction picks a commit timestamp and{' '}
        <strong>waits until <code>earliest</code> passes it</strong> before releasing locks, so any later transaction
        anywhere gets a larger timestamp (external consistency). Google’s bound is quoted at 7 ms (CockroachDB post){' '}
        <em>(verified)</em>. <code>PENDING_COMMIT_TIMESTAMP()</code> writes the commit timestamp into a column{' '}
        <em>(unverified name)</em>, but using it as a leading key hot-spots the newest split (M01).
      </>
    ),
  },
  {
    id: 'spanner-keys',
    name: 'Spanner bit-reversed sequence / UUIDv4 keys',
    provider: 'gcp',
    category: 'Id source',
    values: {
      what: 'bit_reversed_positive sequence, GENERATE_UUID() (unverified names)',
      timeOrdered: false,
      bytes: 8,
      coordination: 'None (server-side)',
      bound: 'Distributed by design',
      clockFault: 'None',
      locality: 2,
      ops: 5,
    },
    notes: (
      <>
        Spanner is range-partitioned, so monotonically increasing keys hot-spot (M01). It recommends UUIDv4 or a
        bit-reversed positive sequence, deliberately giving up the locality this chapter praises; the right key depends on
        the storage engine <em>(unverified function names)</em>. Time-ordered primary keys on hash-free range stores: see
        M01.
      </>
    ),
  },
  {
    id: 'gcp-ntp',
    name: 'Google metadata-server NTP (leap smear)',
    provider: 'gcp',
    category: 'Clock',
    values: {
      what: 'NTP with 24 h linear leap smear (unverified)',
      timeOrdered: true,
      bytes: null,
      coordination: 'None',
      bound: 'ms-class (unverified)',
      clockFault: 'Smear: no step; mixing with non-smeared sources skews ≤ 0.5 s',
      locality: null,
      ops: 5,
    },
    notes: (
      <>
        Smears leap seconds over 24 h (≈11.6 ppm) <em>(unverified)</em>. Never mix smeared and non-smeared upstreams in one
        fleet: during the smear window the two groups disagree by up to 0.5 s.
      </>
    ),
  },
  {
    id: 'chrony-ptp',
    name: 'chrony / linuxptp (self-run)',
    provider: 'oss',
    category: 'Clock',
    values: {
      what: 'NTP or PTP daemon',
      timeOrdered: true,
      bytes: null,
      coordination: 'None',
      bound: 'NTP ms; PTP ns-class (Meta E2E ≈ 92 ns (verified))',
      clockFault: 'makestep can step; slew otherwise',
      locality: null,
      ops: 2,
    },
    notes: (
      <>
        chrony slews small offsets and steps only under <code>makestep</code> (commonly “step if &gt; 1 s in the first 3
        updates”) <em>(unverified default)</em>; disabling steps entirely means a large offset takes hours to slew. Meta’s
        PTP deployment reports end-to-end ≈ 92 ns, keeps Time Card-to-NIC offset within ±50 ns, and its{' '}
        <code>fbclock</code> API returns <code>earliest_ns</code>, <code>latest_ns</code> and a window of uncertainty
        rather than “now”; commit-wait reads were roughly 100× faster than with NTP <em>(all verified)</em>. Running it
        means GNSS antennas, Time Cards, holdover and monitoring.
      </>
    ),
  },
  {
    id: 'snowflake',
    name: 'Snowflake-style (Twitter layout, Sonyflake)',
    provider: 'oss',
    category: 'Id source',
    values: {
      what: '41 ms + 10 worker + 12 seq',
      timeOrdered: true,
      bytes: 8,
      coordination: 'Per-node worker id',
      bound: '4,096 ids/ms/node',
      clockFault: 'Duplicates or stall unless rollback policy',
      locality: 5,
      ops: 3,
    },
    notes: (
      <>
        1 sign + 41-bit ms (≈ 69.7 years from a custom epoch) + 10-bit worker + 12-bit sequence = 4,096 ids/ms/node. The
        worker id is the coordination you cannot skip: lease it (etcd/ZooKeeper/a DB row with TTL) and release it on
        shutdown; lease fencing is M15. Pick a rollback policy (wait with a cap, refuse, or logical). Sonyflake uses 10 ms
        units and 16-bit machine ids for a longer lifetime at lower per-node rate <em>(unverified)</em>. The Twitter
        announcement post was not reachable when the spec was written (HTTP 403) and is not cited.
      </>
    ),
  },
  {
    id: 'uuidv7',
    name: 'UUIDv7 / ULID (RFC 9562)',
    provider: 'oss',
    category: 'Id source',
    values: {
      what: '48-bit Unix ms + 74 random bits (verified)',
      timeOrdered: true,
      bytes: 16,
      coordination: 'None',
      bound: 'CPU-bound',
      clockFault: 'No duplicates; order breaks without monotonic counter',
      locality: 4,
      ops: 5,
    },
    notes: (
      <>
        RFC 9562 (May 2024) defines <code>unix_ts_ms</code> (48 bits) + <code>ver</code> + <code>rand_a</code> (12) +{' '}
        <code>var</code> + <code>rand_b</code> (62) <em>(verified)</em>. Monotonicity within a millisecond is optional: a
        dedicated counter, a randomly seeded counter, or sub-ms clock bits in <code>rand_a</code>, and “counter rollovers
        MUST be handled by the application” <em>(verified)</em>. The RFC “makes no requirement or guarantee about how close
        the clock value needs to be to the actual time” <em>(verified)</em>: a v7 id is a sort hint, not a timestamp you can
        trust. Leaks creation time. PostgreSQL 18 added a native <code>uuidv7()</code> <em>(unverified)</em>.
      </>
    ),
  },
  {
    id: 'uuidv4',
    name: 'UUIDv4',
    provider: 'oss',
    category: 'Id source',
    values: {
      what: '122 random bits',
      timeOrdered: false,
      bytes: 16,
      coordination: 'None',
      bound: 'CPU-bound',
      clockFault: 'Unaffected',
      locality: 1,
      ops: 5,
    },
    notes: (
      <>
        RFC 9562 itself calls out UUIDv4’s “poor database-index locality” <em>(verified)</em>. Right choice on
        range-sharded stores (Spanner, Bigtable-style) and for unguessable public ids; wrong choice as the clustered
        primary key of a large single-node B-tree (InnoDB, SQL Server clustered index, Postgres PK).
      </>
    ),
  },
  {
    id: 'mongo-oid',
    name: 'MongoDB ObjectId',
    provider: 'oss',
    category: 'Id source',
    values: {
      what: '4-byte seconds + 5-byte random + 3-byte counter (unverified)',
      timeOrdered: true,
      bytes: 12,
      coordination: 'None',
      bound: 'Counter per process',
      clockFault: 'Second-resolution order only',
      locality: 4,
      ops: 5,
    },
    notes: (
      <>
        Time-prefixed at second resolution with a per-process random and an incrementing counter{' '}
        <em>(unverified layout)</em>: unique without coordination, roughly time-ordered across processes only to the
        second.
      </>
    ),
  },
  {
    id: 'crdb-hlc',
    name: 'CockroachDB HLC + unique_rowid()',
    provider: 'oss',
    category: 'Both',
    values: {
      what: 'HLC timestamps; 64-bit time+node row ids (unverified layout)',
      timeOrdered: true,
      bytes: 8,
      coordination: 'None per id; clock offset checked',
      bound: 'Max offset (configurable); node self-terminates if exceeded (verified)',
      clockFault: 'Uncertainty restarts (≤ max offset)',
      locality: 4,
      ops: 3,
    },
    notes: (
      <>
        Transactions get HLC timestamps; a read that sees a value within <code>[ts, ts + max offset]</code> restarts at a
        higher timestamp, never more than once per node and never for longer than the uncertainty interval (a 2 ms read can
        become 4 ms) <em>(verified)</em>. Nodes compare offsets periodically and <strong>self-terminate</strong> if the
        configured maximum is exceeded <em>(verified)</em>. Default max offset value not confirmed when the spec was
        written <em>(unverified: commonly 500 ms)</em>. <code>unique_rowid()</code> is time + node id, which hot-spots
        ranges like any monotonic key (prefer UUID for PKs on CockroachDB) <em>(unverified guidance)</em>.
      </>
    ),
  },
];

export const matrixFootnote =
  'Indicative; verify against current vendor docs. “Verified Dec 2026” means read from the vendor’s documentation or the cited reading on the build date; unmarked or (unverified) cells need a check. No prices in cells. Spanner, Cosmos DB, DynamoDB, Aurora and CockroachDB appear here only for clock and id-generation behaviour.';

// ===========================================================================
// §4 AI-systems angle

export interface AiRow {
  concept: string;
  text: string;
}

export const aiRows: AiRow[] = [
  {
    concept: 'Request, trace and run ids',
    text: 'LLM gateways issue a request id per call that flows into billing, traces and eval logs. Time-sortable ids (UUIDv7) let the lakehouse prune partitions by id range and keep the request-log index append-only at 100k+ calls/s; UUIDv4 there reproduces the index-I/O preset. W3C trace ids are random by design; do not sort traces by them.',
  },
  {
    concept: 'Token metering and billing',
    text: 'Usage events are stamped on the inference node’s clock. Skew or a step back can land a request in the wrong billing hour or month; meter on a server-assigned, monotonic per-tenant sequence and treat wall time as a label. (Event-time windows and late data: M19.)',
  },
  {
    concept: 'Multi-agent and tool-call ordering',
    text: 'Agents exchanging messages across services need causal order (“tool result after tool call”), not wall-clock order. Carry a Lamport/HLC counter or a per-conversation sequence number in every message; idempotency keys for tool calls should be generated once by the caller (UUIDv7) and reused on retry.',
  },
  {
    concept: 'Training checkpoints and data loaders',
    text: 'The global step is a logical clock. Checkpoint names, LR schedules and resume logic keyed on wall time break after a node restore; keyed on step they do not.',
  },
  {
    concept: 'Cluster traces and collectives',
    text: 'Merging per-GPU traces to find the straggler in an all-reduce needs clocks aligned to well under the step time; ms-class NTP can make a fast rank look slow. This is one reason PTP-class sync (Meta’s rollout) is spreading into training clusters.',
  },
  {
    concept: 'Vector-store and KV-cache keys',
    text: 'Prefix-cache and embedding keys should be content hashes, not time-based ids: identical prompts must map to the same key on every node regardless of clock.',
  },
];

// ===========================================================================
// §5 Flawed design doc: RFC-311

export const doc: DesignDoc = {
  title: 'RFC-311: Local Snowflake IDs for Orders and Payment Attempts',
  author: 'Daniel Okafor, Checkout Platform',
  status: 'In review',
  date: '2026-11-24',
  reviewers: ['Payments', 'Data Platform', 'SRE'],
  sections: [
    {
      heading: 'Context',
      blocks: [
        {
          type: 'p',
          content: [
            'Orders use a Postgres bigserial today, and every region calls the primary in us-east-1 to allocate an id. ',
            'Cross-region allocation adds about 80 ms to checkout and makes that primary a single point of failure. ',
            'We will generate 64-bit Snowflake-style ids inside the checkout service instead.',
          ],
        },
      ],
    },
    {
      heading: 'Design',
      blocks: [
        {
          type: 'p',
          content: [
            'Each id is a 41-bit millisecond timestamp, a 10-bit worker id and a 12-bit sequence. ',
            {
              text: 'Pods pick a random worker id between 0 and 1023 at startup, so no coordination service is needed. ',
              flawId: 'random-worker-id',
            },
            'The timestamp comes from the pod clock, which chrony keeps within a few milliseconds of UTC. ',
            {
              text: 'If the clock reads earlier than the last issued timestamp, the generator logs a warning and keeps issuing ids. ',
              flawId: 'clock-rollback',
            },
            'The custom epoch is January 2024, which leaves room for about 69 years.',
          ],
        },
      ],
    },
    {
      heading: 'Downstream use',
      blocks: [
        {
          type: 'list',
          items: [
            [
              {
                text: 'The ledger consumer sorts each order’s events by id, so payment_captured is always applied after order_created even when they come from different services. ',
                flawId: 'id-as-causal-order',
              },
            ],
            [
              {
                text: 'Payment attempts keep their client-generated UUIDv4 as a CHAR(36) primary key in MySQL, which also serves as the idempotency key. ',
                flawId: 'uuidv4-clustered-pk',
              },
            ],
            ['Analytics will read the creation time from the id instead of storing a separate column. '],
          ],
        },
      ],
    },
    {
      heading: 'Capacity and rollout',
      blocks: [
        {
          type: 'p',
          content: [
            'We expect 15,000 orders per second at peak across 120 checkout pods in three regions. ',
            'The bigserial column stays for two weeks while we dual-write and compare the two ids. ',
            'Alerting covers generator errors and sequence exhaustion per pod, and rollout follows region by region.',
          ],
        },
      ],
    },
  ],
};

export const flaws: DesignFlaw[] = [
  {
    id: 'random-worker-id',
    title: 'Random 10-bit worker ids across 120 autoscaling pods',
    severity: 'critical',
    category: 'Uniqueness',
    comment: (
      <>
        With 120 pods choosing from 1,024 ids, P(at least two share one) = <code>1 − exp(−120·119/2048)</code> ≈ 99.9%, and
        every deploy or scale-up rolls the dice again. Two pods sharing a worker id at 125 ids/s each issue the same{' '}
        <code>(ms, seq=0)</code> in ≈1.4% of milliseconds: ~14 duplicate order ids per second, ~1.2M a day, each one either a
        failed insert at checkout or, worse, two customers’ orders merged by an upsert. “No coordination service needed” is
        the bug: Snowflake moves coordination from every id to every pod start, it does not remove it.
      </>
    ),
    fix: (
      <>
        Lease worker ids: a row per id in the existing Postgres (or etcd/ZooKeeper) claimed with a TTL and renewed; release
        on shutdown; refuse to issue ids without a live lease. Fencing a pod whose lease expired during a GC pause is the
        M15 problem: at minimum stop issuing ids once the lease is past its TTL by the local monotonic clock. Alarm on lease
        churn. If 64 bits are not required, UUIDv7 removes the worker id entirely.
      </>
    ),
  },
  {
    id: 'clock-rollback',
    title: 'A generator that logs a backwards clock and keeps issuing ids',
    severity: 'critical',
    category: 'Clock rollback',
    comment: (
      <>
        Clocks do go backwards: chrony steps on large offsets, leap seconds repeat a second on non-smeared sources, VM
        pause/restore resumes with stale time. When the pod clock reads 2 s earlier, this generator reissues every
        millisecond of those 2 s with the sequence starting at 0 again, colliding with ids it already handed out. Logging a
        warning changes nothing for the customer whose order id now belongs to someone else. Cloudflare’s 2017 leap-second
        outage came from exactly this assumption (“time differences are never negative”).
      </>
    ),
    fix: (
      <>
        Pick an explicit policy: keep <code>last_ms</code> and on <code>now &lt; last_ms</code> either wait (cap at e.g. 100
        ms, then fail over to another pod) or use <code>max(last_ms, now)</code> with the sequence carrying on (logical
        clock; ids briefly ahead of real time). Never trust. Configure chrony to slew after boot, use one leap-smearing
        upstream for the whole fleet, measure durations with the monotonic clock, and alert on <code>now &lt; last_ms</code>{' '}
        events.
      </>
    ),
  },
  {
    id: 'id-as-causal-order',
    title: 'Id order across pods is wall-clock order within the skew window, not causal order',
    severity: 'major',
    category: 'Ordering',
    comment: (
      <>
        The id timestamp is the <em>generating pod’s</em> clock at generation time. <code>order_created</code> from the
        order service and <code>payment_captured</code> from the payment service are minted on different pods; with a few
        ms of skew (chrony’s “few milliseconds” is a hope, not a bound) and a capture that follows within milliseconds, the
        capture can get the smaller id. The ledger then applies capture before create. Retries make it worse: a retried
        create gets a new, later id. This is not a last-write-wins question; it is causal order between different events.
      </>
    ),
    fix: (
      <>
        Order per entity, not globally: give each order a version or per-order sequence number assigned by the order’s owner
        (<code>UPDATE ... SET version = version + 1</code>), and have the ledger apply events in version order and buffer
        gaps. If cross-service causality is needed, propagate a Lamport/HLC timestamp in the event headers. Keep the
        Snowflake id for uniqueness and coarse time-range scans only.
      </>
    ),
  },
  {
    id: 'uuidv4-clustered-pk',
    title: 'UUIDv4 CHAR(36) as the InnoDB clustered primary key',
    severity: 'major',
    category: 'Index locality',
    comment: (
      <>
        In InnoDB the primary key <em>is</em> the table: rows are stored in PK order. A random UUIDv4 sends each insert to a
        random leaf page of the whole table, so once payment attempts outgrow the buffer pool (billions of rows within weeks
        at 15k/s peak), most inserts read a page from disk, pages split 50/50 and sit ~69% full, and every secondary index
        stores the 36-byte PK as its row pointer. Insert p99 and replica lag rise slowly until they don’t.
      </>
    ),
    fix: (
      <>
        Use the new Snowflake id (8-byte <code>BIGINT</code>) as the clustered PK and keep the client’s UUID as a{' '}
        <code>UNIQUE</code> idempotency key stored as <code>BINARY(16)</code>, not <code>CHAR(36)</code> (that unique index is
        still random, but narrower and separate from the row data). Alternatively have clients send UUIDv7. Load-test
        inserts at 3× the projected row count with a production-sized buffer pool.
      </>
    ),
  },
];

// ===========================================================================
// §6.1 Estimation

export const estimate: EstimationExercise = {
  id: 'mastery-07-clocks-and-ids-snowflake-sizing',
  kind: 'estimate',
  difficulty: 'core',
  title: 'Size a Snowflake id: overflow, headroom, collisions, duplicates, index',
  prompt:
    'You are designing a Snowflake-style 64-bit id: 1 sign bit, 41-bit millisecond timestamp from a custom epoch of 1 Jan 2020, 10-bit worker id, 12-bit sequence. Peak is 1.2M ids/s spread over 300 pods. Before launch, a 30-pod canary picks worker ids at random. Separately, the orders table’s primary key choice is UUIDv4 vs this 8-byte id, at 2B rows.',
  givens: [
    '41-bit ms timestamp · 10-bit worker · 12-bit sequence.',
    'Peak 1.2M ids/s over 300 pods · canary 30 pods with random worker ids.',
    'Index entry = key + 12 bytes overhead.',
    'Random-insert leaf fill 69%, append fill 90% · 2B rows.',
  ],
  inputs: [
    {
      id: 'overflow',
      label: 'Year the 41-bit timestamp overflows',
      unit: 'year',
      answer: 2089,
      tolerance: 1.001,
      hint: '2^41 ms ≈ 2.2 × 10^12 ms. Divide by ms per year (3.156 × 10^10).',
    },
    {
      id: 'headroom',
      label: 'Headroom of the 12-bit sequence at peak (per-pod capacity ÷ per-pod rate)',
      unit: '×',
      answer: 1024,
      tolerance: 1.2,
      hint: 'One pod can issue 4,096 ids per ms. 1.2M ÷ 300 = 4,000/s = 4 per ms.',
    },
    {
      id: 'collision',
      label: 'Probability that two of the 30 canary pods share a worker id',
      unit: '%',
      answer: 35,
      tolerance: 1.3,
      hint: 'Birthday bound: 1 − exp(−n(n−1) / (2 × 1024)).',
    },
    {
      id: 'dupes',
      label: 'Duplicate ids if one pod’s clock steps back 2 s and the generator trusts it (at peak rate)',
      unit: 'ids',
      answer: 8000,
      tolerance: 1.5,
      hint: 'The pod reissues each ms of the 2 s window; it issued ~4 ids per ms the first time.',
    },
    {
      id: 'indexgb',
      label: 'PK index size with UUIDv4 at 2B rows',
      unit: 'GB',
      answer: 81,
      tolerance: 1.3,
      hint: '(16 + 12) bytes × 2B ÷ 0.69.',
    },
  ],
  solution: (
    <ol className="list-decimal space-y-2 pl-4">
      <li>
        Overflow: <code>2^41 = 2,199,023,255,552 ms</code>; <code>÷ 31,557,600,000 ms/year = 69.7 years</code>;{' '}
        <code>2020 + 69.7 ≈ 2089</code>. Choosing a recent custom epoch is why Snowflake fits in 41 bits; using the Unix
        epoch would have overflowed in 2039.
      </li>
      <li>
        Headroom: <code>4,096 × 1,000 = 4.096M ids/s per pod</code>; per-pod rate <code>1.2M ÷ 300 = 4,000/s</code>;{' '}
        <code>≈ 1,024×</code>. Sequence bits are far from the bottleneck; you could trade 2–4 of them for worker bits if the
        fleet may exceed 1,024 pods.
      </li>
      <li>
        Collision: <code>30 × 29 / 2048 = 0.425</code>; <code>1 − e^(−0.425) = 0.346 ≈ 35%</code>. At 300 pods it is{' '}
        <code>1 − e^(−43.8) ≈ 100%</code>. Random worker ids are not an option at this size: lease them.
      </li>
      <li>
        Duplicates: per ms the pod had issued <code>k = 4</code> ids (seq 0–3); after the step it reissues seq 0–3 for each
        of the 2,000 ms: <code>4 × 2,000 = 8,000</code> duplicates. With a wait policy: 0 duplicates and a 2 s pause on one
        pod (≈ 8,000 delayed ids).
      </li>
      <li>
        Index: UUIDv4 <code>28 B × 2 × 10^9 ÷ 0.69 ≈ 81 GB</code>; 8-byte id <code>20 B × 2 × 10^9 ÷ 0.90 ≈ 44 GB</code>.
        Size is the small part: the random one also needs most of those 81 GB in the buffer pool to avoid a disk read per
        insert.
      </li>
    </ol>
  ),
};

// ===========================================================================
// §6.2 Defend drills

export const drills: DefendExercise[] = [
  {
    id: 'mastery-07-clocks-and-ids-uuid-pk-regression',
    kind: 'defend',
    difficulty: 'core',
    title: 'Inserts got 6× slower and nothing changed.',
    prompt:
      'A Postgres events table with a UUIDv4 primary key reached 1.5B rows. Insert p99 went from 3 ms to 18 ms over three months, WAL volume tripled, and replicas lag at peak. Traffic grew only 20%. Explain, quantify, and propose a fix and a migration.',
    minWords: 80,
    rubric: [
      {
        criterion: 'Mechanism',
        midLevel: '“The table is big, add an index.”',
        signal:
          'Random keys hit random leaves; once the index exceeds the buffer pool, inserts become disk reads; each insert dirties a different page, and the first touch after a checkpoint writes a full-page image to WAL.',
        redFlag: '“VACUUM more often.”',
      },
      {
        criterion: 'Quantify',
        signal:
          'Index size vs shared_buffers, pages dirtied per checkpoint (min(pages, qps × 300) vs sequential), FPW share of WAL from pg_stat_wal.',
      },
      {
        criterion: 'Fix',
        midLevel: '“Switch to UUIDv7” with no migration plan.',
        signal:
          'Time-ordered key (bigint identity or UUIDv7) for new rows; keep the UUID as a unique secondary if it is public; consider wal_compression and longer checkpoints as stop-gaps.',
      },
      {
        criterion: 'Migration',
        signal:
          'New column + backfill + dual-write, or new partitions keyed by v7 while old ones age out; foreign keys and clients that parse ids.',
      },
      {
        criterion: 'Trade-off',
        signal:
          'Names v7’s creation-time leak and, if the table moves to a range-sharded store, the right-most hot spot (M01).',
      },
    ],
    modelAnswer:
      'Index ≈ 1.5B × 28 B ÷ 0.69 ≈ 61 GB vs e.g. 16 GB shared_buffers → ~75% insert misses; WAL dominated by full-page images (one 8 KB image per insert-touched page per checkpoint). Fix: UUIDv7 default for new rows (still 16 bytes, so FK columns unchanged), monthly partitions so the hot set is the newest partition, keep v4 on old partitions; verify with pg_stat_wal and the pg_statio_user_indexes hit ratio.',
  },
  {
    id: 'mastery-07-clocks-and-ids-clock-went-backwards',
    kind: 'defend',
    difficulty: 'staff',
    title: 'Your Snowflake generator sees now < last.',
    prompt:
      'You own the id service for a payments company: 64-bit Snowflake ids, 200 pods, 5k ids/s per pod. Design what happens when a pod’s clock reads earlier than its last issued timestamp, including a 2 s step, a leap second, and a VM resumed 1 h behind. Also say how you keep that rare.',
    minWords: 80,
    rubric: [
      {
        criterion: 'Policy',
        midLevel: '“Wait until the clock catches up” for every case.',
        signal:
          'Never trust; small steps → wait with a cap (e.g. ≤ 100 ms) or logical max(last, now); large steps → refuse and drain the pod.',
        redFlag: '“Log and continue.”',
      },
      {
        criterion: 'Why not wait forever',
        signal:
          'A 1 h correction means 1 h of stall; a forward jump that was then corrected looks identical from the generator’s side.',
      },
      {
        criterion: 'Prevention',
        signal:
          'Slew not step after boot (makestep only at startup), one leap-smearing source fleet-wide (mixing causes 0.5 s disagreement), monotonic clock for durations and lease expiry, a health check that fails a pod with offset > threshold.',
      },
      {
        criterion: 'Persistence',
        signal: 'Persist a high-water mark (or reserve a few seconds ahead) so a restart with a slow clock cannot reissue.',
      },
      {
        criterion: 'Detection',
        signal:
          'Metrics: rollback events, max observed offset (ClockBound/chrony tracking), duplicate-key violations downstream as a canary.',
      },
    ],
    modelAnswer:
      'The generator keeps last_ms; if now ≥ last it proceeds normally; if last − now ≤ 100 ms it spin-waits; otherwise it switches to logical mode for ≤ 1 s, then marks itself unhealthy and stops issuing, and the load balancer retries on another pod. The worker id lease must outlive the pod’s last issued ms, and on start it persists a last_ms + 5 s reservation. chrony: slew-only after boot, Amazon Time Sync or a smeared source, alert on offset > 10 ms.',
  },
  {
    id: 'mastery-07-clocks-and-ids-ordering-across-services',
    kind: 'defend',
    difficulty: 'staff',
    title: 'Can we order events by timestamp?',
    prompt:
      'Order, payment and shipping services each publish events. The data team wants a single “order history” sorted by event timestamp, and the ledger wants to apply events in order. Someone proposes Spanner “because it has TrueTime”. What ordering do you actually need, and how do you get it?',
    minWords: 80,
    rubric: [
      {
        criterion: 'Separate the needs',
        midLevel: '“Use NTP and sort by timestamp.”',
        signal:
          'History display tolerates ms disorder; the ledger needs per-order causal order; neither needs global real-time order.',
      },
      {
        criterion: 'Mechanisms',
        signal:
          'Per-entity version numbers from the owning service; Lamport/HLC propagated through events for cross-service causality; vector clocks only to detect concurrency (O(N) size).',
      },
      {
        criterion: 'TrueTime',
        signal:
          'Explains commit wait (wait out ε so later commits anywhere get larger timestamps) and that it orders transactions in Spanner, not events produced by three other services’ clocks.',
        redFlag: '“TrueTime gives us global ordering of everything.”',
      },
      {
        criterion: 'Edge cases',
        signal:
          'Retries that mint new ids, out-of-order delivery buffered by version gaps, clock skew in the display (label as approximate).',
      },
    ],
    modelAnswer:
      'A per-order version assigned by the order service (single writer per order); payment and shipping events reference the version they observed (causal link); the ledger applies in version order and buffers gaps with a timeout alarm; HLC in headers for cross-entity debugging; the history UI sorts by HLC and shows “≈”. Spanner only if the services’ state moves into Spanner transactions.',
  },
];

// ===========================================================================
// §6.3 Quick-check MCQ

export const mcq: MultipleChoiceExercise = {
  id: 'mastery-07-clocks-and-ids-logical-clocks',
  kind: 'mcq',
  difficulty: 'warmup',
  title: 'Lamport, HLC and commit wait',
  prompt:
    'Events a and b have Lamport timestamps L(a) = 5 and L(b) = 9, and hybrid logical clock timestamps with the same relationship. Which statements are true?',
  options: [
    {
      id: 'clock-condition',
      text: 'If a happened-before b, then L(a) < L(b).',
      correct: true,
      explanation: 'The clock condition: every send/receive increments past what was seen.',
    },
    {
      id: 'proves',
      text: 'L(a) < L(b) proves a happened-before b.',
      explanation:
        'Wrong: a and b may be concurrent. Lamport order is a total order consistent with causality, not a detector of it. Vector clocks detect concurrency.',
    },
    {
      id: 'hlc-drift',
      text: 'An HLC timestamp stays within the maximum clock offset of the node’s physical time, unless a node with a bad clock is not ejected.',
      correct: true,
      explanation:
        'HLC takes the max of what it hears, so one fast node drags everyone; systems pair it with a max-offset guard.',
    },
    {
      id: 'commit-wait',
      text: 'Spanner’s commit wait makes Lamport timestamps unnecessary inside Spanner because it waits until the commit timestamp is certainly in the past everywhere.',
      correct: true,
      explanation:
        'Commit wait ≈ uncertainty ε gives external consistency for Spanner transactions; it does not order events outside Spanner.',
    },
  ],
};

// ===========================================================================
// §7 Verified reading room

export interface Reading {
  title: string;
  source: string;
  url: string;
  extra?: { label: string; url: string };
  takeaway: string;
  note?: string;
}

export const READING_VERIFIED_ON = '2026-12-02';

export const readings: Reading[] = [
  {
    title: 'Spanner: Google’s Globally-Distributed Database',
    source: 'Corbett et al. · OSDI 2012 (Jay Lepreau Best Paper)',
    url: 'https://www.usenix.org/conference/osdi12/technical-sessions/presentation/corbett',
    extra: { label: 'Paper PDF', url: 'https://www.usenix.org/system/files/conference/osdi12/osdi12-final-16.pdf' },
    takeaway:
      'Spanner made externally consistent global transactions practical by exposing clock uncertainty as an API (TrueTime’s [earliest, latest]) instead of pretending clocks agree, then waiting out that uncertainty at commit. It worked because Google invested in GPS and atomic-clock time masters to keep ε to a few ms; the commit-wait cost is proportional to ε, so clock engineering becomes database latency engineering.',
  },
  {
    title: 'How and why the leap second affected Cloudflare DNS',
    source: 'Cloudflare · 1 Jan 2017',
    url: 'https://blog.cloudflare.com/how-and-why-the-leap-second-affected-cloudflare-dns/',
    takeaway:
      'RRDNS computed upstream RTT as time.Now().Sub(start) on a non-monotonic clock; the leap second made it negative, smoothing kept it negative, and rand.Int63n panicked on it, failing ~0.2% of DNS queries and <1% of HTTP requests at peak for CNAME lookups across 102 data centers. Most affected machines were patched in 90 minutes and the fix was worldwide by 06:45 UTC: the lesson is that any code subtracting wall-clock times must handle negative results, and durations should use a monotonic clock.',
  },
  {
    title: 'Living without atomic clocks: Where CockroachDB and Spanner diverge',
    source: 'Kimball, Sharif · Cockroach Labs, 27 Jan 2022',
    url: 'https://www.cockroachlabs.com/blog/living-without-atomic-clocks/',
    takeaway:
      'Without TrueTime’s ~7 ms bound, CockroachDB assumes NTP offsets of 100–250 ms and, instead of making every write wait, makes reads that see a value inside [ts, ts + max offset] restart at a higher timestamp, at most once per node (a 2 ms read becomes 4 ms). It works because the max offset is enforced: nodes compare offsets and a node that exceeds the configured maximum self-terminates, trading availability of one node for correctness of the cluster.',
  },
  {
    title: 'How Precision Time Protocol is being deployed at Meta',
    source: 'Obleukhov, Byagowi · Meta Engineering, 21 Nov 2022',
    url: 'https://engineering.fb.com/2022/11/21/production-engineering/precision-time-protocol-at-meta/',
    takeaway:
      'Meta replaced millisecond-class NTP with PTP from GNSS-disciplined Time Cards, measuring ≈92 ns end-to-end and keeping Time Card-to-NIC offset within ±50 ns; the fbclock API returns earliest_ns / latest_ns (a window of uncertainty) rather than “now”. The payoff is the same lever as Spanner’s: a smaller uncertainty window made commit-wait reads roughly 100× faster than with NTP, showing that clock precision is a performance feature, not just hygiene.',
    note: 'Loaded when verified; the last third of the page was only summarised by the fetch tool.',
  },
  {
    title: 'RFC 9562: Universally Unique IDentifiers (UUIDs)',
    source: 'Davis, Peabody, Leach · IETF, May 2024 (obsoletes RFC 4122)',
    url: 'https://www.rfc-editor.org/rfc/rfc9562',
    takeaway:
      'The RFC standardises UUIDv7 (48-bit Unix-ms timestamp + random bits) explicitly because UUIDv4 has “poor database-index locality”, and recommends v7 over v1/v6 for new systems. It is honest about the limits that bite in production: within-millisecond monotonicity needs an optional counter whose rollover the application must handle, and the spec guarantees nothing about how close the embedded time is to real time.',
    note: 'Loaded when verified; the page was truncated by the fetch tool after ~40k characters and the remainder summarised.',
  },
];

export const supplementaryReadings: Reading[] = [
  {
    title: 'Precision clock and time synchronization on your EC2 instance',
    source: 'Amazon EC2 User Guide',
    url: 'https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/set-time.html',
    takeaway:
      'Covers the 169.254.169.123 endpoint, the PTP hardware clock (PHC) versus the smeared time.aws.com endpoint, and the placement-group requirement for the enhanced service.',
  },
];

export const notCited =
  'Considered and not cited (could not be read when the spec was written; re-check before linking): Instagram “Sharding & IDs at Instagram” (connection refused; Medium mirror 403) · Twitter “Announcing Snowflake” (403) · Kulkarni et al. HLC tech report (PDF text not extractable; the alternate copy returned 404) · AWS “It’s About Time: Microsecond-Accurate Clocks on Amazon EC2 Instances” and “Aurora DSQL Part 5: How the service uses clocks” (pages loaded but article bodies not returned). Snowflake facts in this chapter come from Alex Xu Ch 7, the RFC and the estimation maths.';
