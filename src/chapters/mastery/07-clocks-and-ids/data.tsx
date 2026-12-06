import type {
  DefendExercise,
  DesignDoc,
  DesignFlaw,
  EstimationExercise,
  MultipleChoiceExercise,
  TradeoffCriterion,
  TradeoffOption,
} from '@/components/lab';
import { HintTerm } from './Simulator';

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
        Every EC2 instance can reach the local link-local endpoint <code>169.254.169.123</code> (IPv6{' '}
        <code>fd00:ec2::123</code> on Nitro) with no internet hop <em>(verified)</em>. Microsecond accuracy comes from a
        dedicated PTP hardware clock (PHC) exposed directly through the Elastic Network Adapter (ENA driver 2.10.0+) on
        Linux; the enhanced service requires a <code>precision-time</code> placement-group strategy on listed families
        (M7a/M7g/M7i, C7a/C7i, R7a/R7i, I8g and later) <em>(verified)</em>.{' '}
        <strong>Leap seconds differ by path:</strong> the public <code>time.aws.com</code> endpoint uses a{' '}
        <HintTerm hint="Gradually slows the system clock over 12–24 hours (~11.6 ppm) to absorb a leap second without repeating a timestamp.">
          leap smear
        </HintTerm>
        , whereas the PHC “will add the leap second following UTC standards” (steps backward 1 s) <em>(verified)</em>—so
        mixing the two in one fleet creates up to a 500 ms split (the “mixed fleet” case in the simulator). Link-local
        services including NTP are rate-limited to 1,024 packets/s per instance <em>(verified)</em>. Instead of pretending
        to know the exact instant, ClockBound returns an uncertainty interval <code>[earliest, latest]</code>, which is
        exactly what a commit-wait or “is this timestamp strictly in the past?” check needs. Aurora DSQL builds on this
        clock infrastructure (AWS Database Blog part 5; body not read when the spec was written).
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
        <code>nextval</code> runs outside transaction rollback so concurrent writers never block each other: if an insert
        rolls back, its ID is simply skipped, leaving gaps. Setting <code>CACHE n</code> hands each DB session a private
        block of <code>n</code> IDs (hi/lo batching), which cuts round trips but lets two active sessions emit IDs out of
        commit order (the sequence-block inversion in the simulator). Even with <code>CACHE 1</code>, ID order is{' '}
        <em>not</em> commit order—transaction A can claim ID 100 and commit 5 ms after transaction B commits ID 101.
        Logical replication also does not replicate sequence state <em>(unverified for current major versions)</em>: after
        a blue/green or logical cut-over, you must manually bump sequences above <code>MAX(id)</code> or new inserts will
        collide with existing keys. Cross-region writers hitting one central sequence pay a full WAN round trip per ID.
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
        Storing a global counter in one DynamoDB item pins every increment onto a single partition key and therefore a
        single physical partition—so DynamoDB’s per-partition write limit (see M01, not re-matrixed) hard-caps ID
        throughput, and every mint pays a network round trip. If you must use DynamoDB for sequences, hand out{' '}
        <strong>blocks</strong> (<code>ADD 1,000</code> per call) for hi/lo local allocation rather than calling it per
        ID. Note that DynamoDB hashes its partition key, so time-ordered IDs used as partition keys spread evenly across
        shards; time-ordered <em>sort keys</em> all under the same partition key still hot-spot that partition.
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
        Linux VMs read host time from Hyper-V (VMICTimeSync) and a virtual PTP clock source; <code>chrony</code> is the
        recommended daemon to steer the guest clock smoothly <em>(unverified)</em>. The hidden hazard in cloud VMs is host
        maintenance and live migration: the hypervisor freezes the guest VM for seconds (or restores a snapshot), and when
        it resumes, the guest clock jumps to catch up with the host. From your app’s viewpoint, that sudden jump is a
        clock step—so treat VM pause/resume just like an NTP step event.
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
        To avoid flushing the sequence counter to disk on every insert, SQL Server caches identity values in memory; after
        an unexpected restart or failover, unused cached values are discarded and the next ID jumps—typically by 1,000 for{' '}
        <code>int</code> or 10,000 for <code>bigint</code> <em>(unverified)</em>. Turning{' '}
        <code>IDENTITY_CACHE = OFF</code> eliminates those jumps by logging every increment, at the cost of lower insert
        throughput. <code>NEWSEQUENTIALID()</code> generates B-tree-friendly UUIDs only on a single machine and can reset
        to a lower starting value after a Windows reboot <em>(unverified)</em>—never treat it as a global time order.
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
        Cosmos DB has no auto-increment counter; clients supply the string <code>id</code> (which only has to be unique
        within its logical partition). The built-in <code>_ts</code> field is the server’s last-modified time in whole
        epoch seconds <em>(unverified)</em>—far too coarse to order rapid events, and overwritten every time a document is
        updated. Because Cosmos DB guarantees change-feed order only inside a single logical partition key, any
        per-entity ordering requirement turns directly into a partition-key design choice.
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
        Backed by GPS receivers and atomic clocks in every datacenter, TrueTime returns an uncertainty interval{' '}
        <code>[earliest, latest]</code> instead of a single timestamp. A read-write transaction picks commit timestamp{' '}
        <code>s = latest</code> and performs a{' '}
        <HintTerm hint="Spanner holds transaction locks until TrueTime.earliest exceeds the chosen commit timestamp s, guaranteeing s is strictly in the past on every machine globally.">
          commit wait
        </HintTerm>
        —pausing until <code>earliest &gt; s</code> before releasing locks—so any transaction starting afterward anywhere on
        Earth is guaranteed a strictly larger timestamp (external consistency). Google’s uncertainty bound <code>ε</code>{' '}
        is quoted up to 7 ms (CockroachDB post) <em>(verified)</em>. <code>PENDING_COMMIT_TIMESTAMP()</code> stamps that
        exact commit time into a column <em>(unverified name)</em>, but never make it the leading primary-key column or all
        writes hammer the newest range split (M01).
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
        Because Spanner splits tables into contiguous key-range shards, monotonically increasing keys concentrate every
        write onto the single rightmost split (M01). Spanner therefore recommends UUIDv4 or a bit-reversed positive
        sequence (reversing the binary bits of <code>1, 2, 3…</code> scatters consecutive numbers evenly across the entire
        64-bit keyspace)—deliberately trading away single-node B-tree locality for horizontal write spread. The right key
        always depends on the storage engine <em>(unverified function names)</em>.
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
        Instead of repeating <code>23:59:59</code> on a leap second, Google’s NTP servers run every clock ~11.6 parts per
        million slower across a 24-hour window (noon to noon) so the extra second disappears smoothly with zero backward
        step <em>(unverified)</em>. The critical rule is fleet uniformity: never mix smeared and standard UTC upstreams, or
        the two halves of your fleet drift up to 0.5 s apart right in the middle of the smear window.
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
        <code>chrony</code> normally corrects small clock drift by slewing (gently speeding up or slowing down the clock)
        and only jumps abruptly when <code>makestep</code> permits it (commonly “step if offset &gt; 1 s during the first 3
        updates at boot”) <em>(unverified default)</em>; turning off stepping altogether means a huge offset after a VM
        restore takes hours to slew away. At hardware scale, Meta’s Precision Time Protocol (PTP) rollout achieves ~92 ns
        end-to-end accuracy, holds Time Card-to-NIC offset within ±50 ns, and exposes <code>fbclock</code> returning{' '}
        <code>earliest_ns</code>, <code>latest_ns</code>, and an uncertainty window instead of “now”—cutting commit-wait
        read latency roughly 100× compared with NTP <em>(all verified)</em>. Self-operating PTP requires rooftop GNSS
        antennas, PCIe Time Cards, oscillator holdover during GPS outages, and dedicated clock monitoring.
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
        Packs 1 sign bit + 41-bit ms offset (≈ 69.7 years from a custom epoch) + 10-bit worker ID (1,024 slots) + 12-bit
        per-ms sequence = 4,096 IDs/ms/node into a single 8-byte <code>BIGINT</code>. The worker ID is the hidden
        coordination step you cannot skip: lease it from etcd, ZooKeeper, or a DB row with a TTL, renew on a monotonic
        timer, and release on shutdown (fencing zombie lease holders belongs to M15). Always implement an explicit rollback
        policy—wait with a strict cap (e.g. ≤ 100 ms), refuse and fail over, or hold <code>max(last, now)</code>.
        Sonyflake uses 10 ms ticks and 16-bit machine IDs to buy a 174-year lifetime and 65k nodes at a lower per-node
        burst rate <em>(unverified)</em>. The Twitter announcement post was not reachable when the spec was written (HTTP
        403) and is not cited.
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
        Standardised by RFC 9562 (May 2024) as <code>unix_ts_ms</code> (48 bits) + <code>ver</code> (4) +{' '}
        <code>rand_a</code> (12) + <code>var</code> (2) + <code>rand_b</code> (62) <em>(verified)</em>—giving append-friendly
        B-tree locality with zero worker-ID leasing. Strict ordering within the same millisecond is optional: libraries
        either pack a monotonic counter (fixed or randomly seeded) or sub-ms clock bits into <code>rand_a</code>, and the
        RFC warns that “counter rollovers MUST be handled by the application” <em>(verified)</em>. Crucially, the RFC
        “makes no requirement or guarantee about how close the clock value needs to be to the actual time”{' '}
        <em>(verified)</em>: treat a v7 ID as a storage sort hint, never as an authoritative event timestamp. Because the
        prefix encodes Unix time, it leaks creation timestamps publicly. PostgreSQL 18 added a native <code>uuidv7()</code>{' '}
        <em>(unverified)</em>.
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
        Pure randomness (122 bits of entropy) means zero clock dependency and unguessable public identifiers—and RFC 9562
        itself calls out UUIDv4’s “poor database-index locality” <em>(verified)</em>. It is the right primary key on
        range-sharded distributed stores (Spanner, Bigtable-style) where sequential keys would hot-spot one split, and the
        wrong primary key on a large single-node B-tree (InnoDB clustered table, SQL Server clustered index, or Postgres
        PK) where random inserts thrash the buffer pool.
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
        Packs a 4-byte Unix-second prefix, a 5-byte per-process random value, and a 3-byte incrementing counter into 12
        bytes <em>(unverified layout)</em>. That keeps inserts roughly append-only with zero central coordination, but
        cross-process ordering only holds to the nearest whole second—events inside the same second sort arbitrarily by
        their random process bytes.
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
        Every transaction receives an HLC timestamp. Without atomic clocks, a read that encounters a value written inside
        its uncertainty window <code>[ts, ts + max offset]</code> cannot tell if that write happened before or after the
        read began, so it restarts at a higher timestamp—at most once per node and never for longer than the uncertainty
        interval (for instance, a 2 ms read becomes 4 ms) <em>(verified)</em>. To keep that bound honest, nodes compare
        clocks periodically and <strong>self-terminate</strong> if their offset exceeds the configured max{' '}
        <em>(verified)</em>, preventing one fast node from dragging the whole cluster forward. Default max offset was not
        confirmed when the spec was written <em>(unverified: commonly 500 ms)</em>. Separately,{' '}
        <code>unique_rowid()</code> packs time + node ID, which hot-spots range splits like any monotonic key—so
        CockroachDB recommends random UUIDs for distributed PKs <em>(unverified guidance)</em>.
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
    text: 'LLM gateways mint a request ID per inference call that flows into billing, distributed traces, and eval tables. Time-sortable IDs (UUIDv7) let lakehouse queries skip old partitions by ID range and keep operational request-log B-trees append-only at 100k+ calls/s; using UUIDv4 reproduces the exact buffer-pool thrash in the simulator. W3C trace IDs are intentionally random—never sort trace events by trace ID.',
  },
  {
    concept: 'Token metering and billing',
    text: 'Usage records are often stamped on the inference worker’s local wall clock. Clock skew or an NTP step back can drop a request into the wrong billing hour or invoice month; meter using a server-assigned, monotonic per-tenant sequence and treat wall time as a display label. (Event-time windows and late data are covered in M19.)',
  },
  {
    concept: 'Multi-agent and tool-call ordering',
    text: 'Agents exchanging messages across microservices need causal order (“tool result comes after tool call”), not best-effort wall-clock order. Propagate a Lamport/HLC counter or a per-conversation sequence number in every message header, and have the caller mint one UUIDv7 idempotency key per tool call so retries do not re-execute side effects.',
  },
  {
    concept: 'Training checkpoints and data loaders',
    text: 'The training global step counter is a logical clock: every worker agrees on step 42,000 even when host clocks disagree. Checkpoint filenames, learning-rate schedules, and resume logic keyed on wall time break after a node restore or NTP jump; keyed on global step they stay deterministic.',
  },
  {
    concept: 'Cluster traces and collectives',
    text: 'Merging GPU profiler traces across hundreds of hosts to pinpoint which rank stalled an all-reduce requires clocks aligned well below step latency (microseconds, not milliseconds). Millisecond-class NTP makes a fast GPU look like the straggler—a major reason hardware PTP (like Meta’s rollout) is spreading into AI training clusters.',
  },
  {
    concept: 'Vector-store and KV-cache keys',
    text: 'Prefix-cache entries and document-embedding keys should be deterministic content hashes (e.g., SHA-256 of normalized prompt tokens), never time-based IDs: identical prompts must map to the exact same cache key on every worker regardless of local clock state.',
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
        Because of the{' '}
        <HintTerm hint="With n nodes picking randomly from W slots, pairs grow as n(n−1)/2, so collision probability hits 1 − exp(−n(n−1) / 2W) far sooner than intuition suggests.">
          birthday collision
        </HintTerm>{' '}
        bound, 120 pods picking from 1,024 slots have <code>P(at least two share an ID) = 1 − exp(−120·119/2048) ≈ 99.9%</code>
        —and every deploy or autoscale rolls the dice again. Once two pods share the same worker ID at 125 IDs/s each, both
        mint <code>(ms, seq=0)</code> in ≈1.4% of milliseconds: roughly 14 duplicate order IDs every second (~1.2M/day).
        Each duplicate either crashes a checkout insert with a PK violation or, far worse, silently overwrites another
        customer’s order via an upsert. “No coordination service needed” is the exact misconception: Snowflake shifts
        coordination from every ID to every pod boot—it does not eliminate it.
      </>
    ),
    fix: (
      <>
        Lease worker IDs from a shared store: keep 1,024 rows in the existing Postgres (or keys in etcd/ZooKeeper), claim
        one with a TTL at startup, renew it on a monotonic timer, release it on clean shutdown, and refuse to mint IDs if
        the lease lapses. Hard storage-side fencing for a pod frozen in GC belongs to M15—at minimum, stop minting locally
        as soon as the monotonic clock passes the lease TTL, and alert on lease churn. If you do not strictly need 64-bit
        integers, RFC 9562 UUIDv7 removes worker-ID leasing altogether.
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
        Wall clocks move backward in production: <code>chrony</code> steps on large offsets, non-smeared NTP repeats a
        second during a leap second, and paused/migrated VMs wake up with stale time. If a pod’s clock steps back 2 s, a
        generator that merely logs a warning walks straight back through those 2,000 milliseconds with its sequence
        restarting at <code>seq = 0</code>—reissuing identical IDs it already handed out two seconds ago. Warning logs do
        not prevent duplicate order IDs. Cloudflare’s 2017 leap-second DNS outage happened for the same root reason
        (assuming wall-clock differences are never negative).
      </>
    ),
    fix: (
      <>
        Enforce an explicit rollback policy around a stored <code>last_ms</code>: when <code>now &lt; last_ms</code>,
        either spin-wait up to a tight cap (e.g. ≤ 100 ms) and then refuse/drain the pod so the load balancer retries
        elsewhere, or switch to logical mode <code>max(last_ms, now)</code> so the sequence keeps advancing (trading brief
        forward drift for zero dupes and zero stall). Never blindly trust the stepped clock. Configure <code>chrony</code>{' '}
        to slew-only after boot, standardize the entire fleet on one leap-smearing source, measure timeouts with the
        monotonic clock, and page on repeated <code>now &lt; last_ms</code> events.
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
        A Snowflake ID only records the <em>minting pod’s</em> local wall clock when the ID was created. Here,{' '}
        <code>order_created</code> is minted on an Order pod while <code>payment_captured</code> is minted milliseconds
        later on a Payment pod. Because NTP (“within a few milliseconds”) is an informal target rather than a hard bound,
        any skew larger than the gap between create and capture gives <code>payment_captured</code> a smaller ID than{' '}
        <code>order_created</code>—causing the ledger to apply the capture before the order exists. Retries compound this
        when a retried create mints a fresh, later ID. (Notice this is cross-event causal ordering, distinct from
        last-write-wins replication conflicts in B1/B2.)
      </>
    ),
    fix: (
      <>
        Use per-entity ordering instead of global ID sorting: have the owning service increment a monotonic{' '}
        <code>version</code> column on the order row (<code>UPDATE orders SET version = version + 1</code>), attach that
        version to every event, and make the ledger apply events in version order while buffering gaps. When true
        cross-service causality is required without a single owner, propagate a Lamport or HLC timestamp in RPC/event
        headers. Reserve Snowflake IDs for uniqueness and coarse time-range queries only.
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
        In MySQL InnoDB, the primary key B-tree <em>is</em> the table: full row payloads live directly inside the PK leaf
        pages in PK order. Inserting a random UUIDv4 sends every new payment attempt to a random page across the entire
        table. Once the table outgrows the InnoDB buffer pool (billions of rows within weeks at 15k/s peak), nearly every
        insert requires a random disk read first, splits leaf pages 50/50 (leaving pages ~69% full), and bloats every
        secondary index because InnoDB appends the full 36-byte <code>CHAR(36)</code> PK onto every secondary index entry
        as its row pointer. Insert p99 and replica lag degrade quietly at first, then hit a cliff once RAM fills.
      </>
    ),
    fix: (
      <>
        Make the 8-byte time-ordered Snowflake <code>BIGINT</code> the InnoDB clustered primary key so inserts append
        cleanly to the rightmost page and secondary indexes stay narrow. Keep the client’s UUIDv4 idempotency token in a
        separate <code>UNIQUE</code> column stored compactly as <code>BINARY(16)</code> instead of <code>CHAR(36)</code>{' '}
        (that secondary lookup is still random, but far smaller and decoupled from full row storage)—or have clients send
        UUIDv7. Always load-test inserts at 3× projected row count against a production-sized buffer pool.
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
      hint: '2^41 ms ≈ 2.2 × 10^12 ms. Divide by ms per year (3.156 × 10^10), then add to 2020.',
    },
    {
      id: 'headroom',
      label: 'Headroom of the 12-bit sequence at peak (per-pod capacity ÷ per-pod rate)',
      unit: '×',
      answer: 1024,
      tolerance: 1.2,
      hint: 'One pod can mint 2^12 = 4,096 ids/ms (4.096M/s). Divide by per-pod rate: 1.2M ÷ 300 = 4,000/s (4/ms).',
    },
    {
      id: 'collision',
      label: 'Probability that two of the 30 canary pods share a worker id',
      unit: '%',
      answer: 35,
      tolerance: 1.3,
      hint: 'Birthday bound with n = 30 and W = 1,024 slots: 1 − exp(−n(n−1) / (2 × 1024)), expressed as %.',
    },
    {
      id: 'dupes',
      label: 'Duplicate ids if one pod’s clock steps back 2 s and the generator trusts it (at peak rate)',
      unit: 'ids',
      answer: 8000,
      tolerance: 1.5,
      hint: 'The pod minted ~4 ids/ms (seq 0–3) originally; stepping back 2,000 ms reissues every one of those slots.',
    },
    {
      id: 'indexgb',
      label: 'PK index size with UUIDv4 at 2B rows',
      unit: 'GB',
      answer: 81,
      tolerance: 1.3,
      hint: 'Each UUIDv4 entry is (16 + 12) = 28 bytes. Multiply by 2B rows and divide by 0.69 leaf fill.',
    },
  ],
  solution: (
    <ol className="list-decimal space-y-2 pl-4">
      <li>
        <strong>Timestamp overflow:</strong> <code>2^41 = 2,199,023,255,552 ms</code> ÷{' '}
        <code>31,557,600,000 ms/year = 69.7 years</code> → <code>2020 + 69.7 ≈ 2089</code>. Picking a recent custom epoch
        is why 41 bits suffices; starting from the 1970 Unix epoch would overflow in 2039.
      </li>
      <li>
        <strong>Sequence headroom:</strong> 12 bits allows <code>4,096 IDs/ms = 4.096M IDs/s</code> per pod. At peak, each
        of the 300 pods only handles <code>1.2M ÷ 300 = 4,000 IDs/s</code> (<code>4/ms</code>), leaving{' '}
        <code>4,096 ÷ 4 = 1,024×</code> headroom. Because sequence bits are rarely the limit, you can safely trade 2–3
        sequence bits for extra worker bits if the fleet will grow past 1,024 pods.
      </li>
      <li>
        <strong>Canary worker-ID collision:</strong> With <code>n = 30</code> pods across <code>W = 1,024</code> slots, the
        birthday exponent is <code>30 × 29 / (2 × 1,024) = 0.425</code>, so{' '}
        <code>1 − e^(−0.425) = 0.346 ≈ 35%</code>. At the full 300 pods it hits <code>1 − e^(−43.8) ≈ 100%</code>. Random
        worker IDs fail even in small canaries—always lease them.
      </li>
      <li>
        <strong>Rollback duplicates:</strong> Each millisecond the pod minted <code>k = 4</code> IDs (<code>seq 0–3</code>
        ). Stepping back 2 s (<code>2,000 ms</code>) and trusting the clock causes it to reissue <code>seq 0–3</code> for
        every one of those milliseconds: <code>4 × 2,000 = 8,000</code> duplicate IDs. A Wait policy produces 0 duplicates
        while pausing that one pod for 2 s (~8,000 delayed requests).
      </li>
      <li>
        <strong>B-tree PK index size:</strong> UUIDv4 is 16 B + 12 B overhead = 28 B at 69% fill →{' '}
        <code>28 B × 2 × 10^9 ÷ 0.69 ≈ 81 GB</code>. An 8-byte Snowflake key is 20 B at 90% fill →{' '}
        <code>20 B × 2 × 10^9 ÷ 0.90 ≈ 44 GB</code>. Raw disk size is only half the story: UUIDv4 also needs most of that
        81 GB pinned in RAM to avoid a random disk read on every insert.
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
          'Explains the B-tree cliff: random UUIDv4 keys land on random leaf pages across the whole index. Once index size passes shared_buffers, inserts stall on random disk reads, dirty a different 8 KB page on every write, and trigger Postgres full-page images (FPW) in WAL on the first write to each page after a checkpoint—exploding WAL volume and replica lag.',
        redFlag: '“VACUUM more often.”',
      },
      {
        criterion: 'Quantify',
        signal:
          'Compares PK index size (~61 GB) against shared_buffers RAM, estimates dirtied pages per 5-min checkpoint (min(total pages, qps × 300) vs append-only), and checks FPW share in pg_stat_wal and hit ratio in pg_statio_user_indexes.',
      },
      {
        criterion: 'Fix',
        midLevel: '“Switch to UUIDv7” with no migration plan.',
        signal:
          'Switches new rows to a time-ordered key (UUIDv7 or bigint identity) so writes stay on the hot rightmost leaf; keeps UUIDv4 as a secondary UNIQUE index only if externally referenced; cites wal_compression and longer checkpoint_timeout as immediate WAL stop-gaps.',
      },
      {
        criterion: 'Migration',
        signal:
          'Gives a zero-downtime path: time-partitioned table where new monthly partitions default to UUIDv7 while legacy partitions stay UUIDv4 and age out, or dual-write + backfill a new PK column while auditing foreign keys and API clients that parse UUID formats.',
      },
      {
        criterion: 'Trade-off',
        signal:
          'Calls out that UUIDv7 leaks creation timestamps publicly and—if the workload later migrates to a range-sharded store like Spanner—would create a rightmost write hot spot (M01).',
      },
    ],
    modelAnswer:
      'At 1.5B rows, the UUIDv4 PK index is ~1.5B × (16 + 12 B) ÷ 0.69 ≈ 61 GB. Once that outgrows RAM (say 16 GB shared_buffers), ~75% of inserts miss cache and read a random leaf page from disk. Worse, each insert dirties a different 8 KB page, and Postgres writes an 8 KB full-page image (FPW) to WAL the first time any page is touched after a checkpoint—tripling WAL volume and saturating replica replay. Short-term relief: enable wal_compression and stretch checkpoint intervals. Permanent fix: default new rows to RFC 9562 UUIDv7 (still 16 bytes, so foreign keys and schemas stay compatible) and partition by month so only the newest partition stays hot while old UUIDv4 partitions age out. Verify via pg_stat_wal (wal_fpi) and pg_statio_user_indexes.',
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
          'Never trusts a stepped-back clock. Splits by magnitude: tiny steps (≤ 100 ms) spin-wait or run logical max(last, now); multi-second or 1 h steps refuse requests, fail health checks, and let the load balancer retry on healthy pods.',
        redFlag: '“Log a warning and continue.”',
      },
      {
        criterion: 'Why not wait forever',
        signal:
          'Points out that a 1 h correction (or a clock that ran 1 h fast before NTP fixed it) stalls that pod for a full hour under uncapped Wait, queueing every caller until timeouts cascade.',
      },
      {
        criterion: 'Prevention',
        signal:
          'Configures chrony to slew-only after boot (makestep only at startup), standardizes on one leap-smearing source fleet-wide (mixing smears splits clocks by 0.5 s), uses a monotonic clock for durations and lease TTL checks, and fails pod readiness when clock offset exceeds threshold.',
      },
      {
        criterion: 'Persistence',
        signal:
          'Persists a timestamp high-water mark (or reserves a few seconds ahead on disk/lease store) so a pod that crashes and restarts with a slow clock cannot reissue IDs from before the reboot.',
      },
      {
        criterion: 'Detection',
        signal:
          'Tracks rollback counter metrics, max observed clock offset (via ClockBound or chrony tracking), and treats any downstream duplicate-key error as a high-severity canary alert.',
      },
    ],
    modelAnswer:
      'Each pod tracks last_ms in memory. When now >= last_ms it mints normally. If last_ms − now ≤ 100 ms (minor jitter), it spin-waits briefly until the clock catches up. For larger steps (2 s NTP step, non-smeared leap second, or a VM resumed 1 h behind), it either runs logical mode max(last_ms, now) for ≤ 1 s or immediately refuses requests and fails readiness so the load balancer retries on the other 199 pods—never stalling an hour in uncapped Wait. On startup or lease claim, the pod reserves last_ms + 5 s as a persisted high-water mark so restarts cannot overlap old IDs. To make rollbacks rare: configure chrony to slew-only after boot, use one uniform leap-smearing time source fleet-wide, track lease expiry and timeouts on the monotonic clock, and alert whenever offset exceeds 10 ms.',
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
          'Splits the two consumers: the human-facing history feed tolerates millisecond disorder, whereas the financial ledger requires strict per-order causal order—and neither requires global real-time total ordering across unrelated orders.',
      },
      {
        criterion: 'Mechanisms',
        signal:
          'Uses a per-order monotonic version number owned by the Order service (or Lamport/HLC timestamps propagated in event headers for cross-service causality); notes vector clocks are only needed to detect true concurrency and grow O(N) with node count.',
      },
      {
        criterion: 'TrueTime',
        signal:
          'Explains TrueTime’s commit wait (holding locks until earliest > commit_ts so later commits anywhere get larger timestamps) and clarifies that it only orders transactions inside Spanner—not independent events stamped by three external services’ local clocks.',
        redFlag: '“TrueTime gives us global ordering of everything.”',
      },
      {
        criterion: 'Edge cases',
        signal:
          'Accounts for retries minting fresh IDs/timestamps, out-of-order queue delivery (buffer by missing version number with a gap-timeout alarm), and labeling wall-clock display times as approximate.',
      },
    ],
    modelAnswer:
      'Separate the two requirements instead of paying for global real-time order. The ledger needs strict per-order causal order, which you get cheaply from a monotonic per-order version incremented by the Order service (single writer per order); Payment and Shipping events carry the version they acted upon so the ledger applies events in version order and buffers short gaps with an alert if a version never arrives. Propagate an HLC timestamp in event headers for cross-service debugging and sorting the approximate “order history” timeline (clearly treating wall time as approximate). Spanner’s TrueTime commit wait guarantees external consistency only for transactions committed inside Spanner—it cannot fix wall-clock skew across three independent microservices unless their state moves into Spanner transactions.',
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
      explanation:
        'True: this is the Lamport clock condition—every send attaches L and every receive jumps to max(local, received) + 1, so cause always gets a smaller number than effect.',
    },
    {
      id: 'proves',
      text: 'L(a) < L(b) proves a happened-before b.',
      explanation:
        'False: the implication only goes one way. Events a and b might be completely independent (concurrent) on two hosts that never communicated. You need vector clocks to prove concurrency.',
    },
    {
      id: 'hlc-drift',
      text: 'An HLC timestamp stays within the maximum clock offset of the node’s physical time, unless a node with a bad clock is not ejected.',
      correct: true,
      explanation:
        'True: because HLC takes max(local, received), one rogue node running an hour fast drags every communicating peer an hour ahead unless a max-offset guard ejects it.',
    },
    {
      id: 'commit-wait',
      text: 'Spanner’s commit wait makes Lamport timestamps unnecessary inside Spanner because it waits until the commit timestamp is certainly in the past everywhere.',
      correct: true,
      explanation:
        'True: waiting out TrueTime’s uncertainty bound ε guarantees external consistency across all Spanner transactions, though it does not order external events minted outside Spanner.',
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
