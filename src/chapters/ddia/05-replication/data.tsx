import type {
  DesignDoc,
  DesignFlaw,
  Exercise,
  TradeoffCriterion,
  TradeoffOption,
} from '@/components/lab';

// ---------------------------------------------------------------------------
// Trade-off matrix: replicated databases across providers.
// Figures are indicative for study; check current provider docs before relying on them.

export const criteria: TradeoffCriterion[] = [
  { key: 'model', label: 'Replication model' },
  { key: 'replicaReads', label: 'Replica read consistency' },
  {
    key: 'failover',
    label: 'Typical failover',
    kind: 'number',
    unit: 's',
    higherIsBetter: false,
    description: 'Order of magnitude for automatic failover within a region.',
  },
  { key: 'multiWriter', label: 'Multi-region writes', kind: 'boolean' },
  {
    key: 'ops',
    label: 'Ops burden',
    kind: 'rating',
    higherIsBetter: false,
    description: '1 = fully managed, 5 = you run everything.',
  },
];

export const options: TradeoffOption[] = [
  {
    id: 'aurora',
    name: 'Aurora PostgreSQL',
    provider: 'aws',
    category: 'Single-leader',
    values: { model: 'Shared storage, 6-way quorum', replicaReads: 'Async, ~10–100 ms lag', failover: 30, multiWriter: false, ops: 1 },
    notes: 'Replicas share the storage volume, so lag is low and promotion needs no log replay. Cross-region via Global Database is still single-writer.',
  },
  {
    id: 'rds-pg',
    name: 'RDS PostgreSQL Multi-AZ',
    provider: 'aws',
    category: 'Single-leader',
    values: { model: 'Sync standby + async read replicas', replicaReads: 'Async (replicas)', failover: 60, multiWriter: false, ops: 2 },
    notes: 'The Multi-AZ standby is synchronous but not readable in the classic deployment; read replicas are a separate, asynchronous feature.',
  },
  {
    id: 'azure-sql',
    name: 'Azure SQL Database',
    provider: 'azure',
    category: 'Single-leader',
    values: { model: 'Sync in-region, async geo-replicas', replicaReads: 'Async (geo)', failover: 30, multiWriter: false, ops: 1 },
  },
  {
    id: 'cosmos',
    name: 'Cosmos DB',
    provider: 'azure',
    category: 'Multi-leader',
    values: { model: 'Multi-region, tunable consistency', replicaReads: '5 levels, strong → eventual', failover: null, multiWriter: true, ops: 1 },
    notes: 'With multi-region writes there is no single leader to fail over (hence no figure). Multi-region writes resolve conflicts with last-writer-wins by default, or a custom merge procedure. Strong consistency is unavailable with multi-region writes.',
  },
  {
    id: 'cloudsql',
    name: 'Cloud SQL for PostgreSQL',
    provider: 'gcp',
    category: 'Single-leader',
    values: { model: 'Regional HA + async read replicas', replicaReads: 'Async (replicas)', failover: 60, multiWriter: false, ops: 2 },
  },
  {
    id: 'spanner',
    name: 'Spanner',
    provider: 'gcp',
    category: 'Consensus',
    values: { model: 'Paxos per split, TrueTime', replicaReads: 'Strong or bounded-stale', failover: 10, multiWriter: true, ops: 1 },
    notes: 'Externally consistent writes from any region, paid for with commit latency that includes a cross-region quorum round trip.',
  },
  {
    id: 'patroni',
    name: 'PostgreSQL + Patroni',
    provider: 'oss',
    category: 'Single-leader',
    values: { model: 'Streaming replication, DCS-elected leader', replicaReads: 'Async or sync (configurable)', failover: 30, multiWriter: false, ops: 5 },
    notes: 'Full control and no lock-in; you own fencing, backups, upgrades and the on-call for all of it.',
  },
  {
    id: 'cockroach',
    name: 'CockroachDB',
    provider: 'oss',
    category: 'Consensus',
    values: { model: 'Raft per range', replicaReads: 'Serializable; follower reads are stale', failover: 10, multiWriter: true, ops: 4 },
  },
];

// ---------------------------------------------------------------------------
// Design doc critique

export const doc: DesignDoc = {
  title: 'Scale the comments service with read replicas and cross-region failover',
  author: 'Platform Data team',
  status: 'In review',
  date: '2026-11-18',
  reviewers: ['Storage SRE', 'Comments EM'],
  sections: [
    {
      heading: 'Context',
      blocks: [
        {
          type: 'p',
          content: [
            'The comments primary in us-east-1 runs at 85% CPU at peak, almost all of it reads. ',
            'We will add read replicas and route all reads to them, so the primary only handles writes. ',
          ],
        },
      ],
    },
    {
      heading: 'Proposal',
      blocks: [
        {
          type: 'list',
          items: [
            [
              'Add two async replicas in us-east-1 and one in eu-west-1. ',
              { flawId: 'ryw', text: 'After a user posts a comment, the page reloads and fetches the thread from a replica.' },
            ],
            [
              { flawId: 'monotonic', text: 'The read path picks a random healthy replica per request to spread load evenly.' },
            ],
            [
              'Replication is near-instant on our network, ',
              { flawId: 'lag', text: 'so we do not plan to monitor or alert on replication lag.' },
            ],
          ],
        },
      ],
    },
    {
      heading: 'Failover',
      blocks: [
        {
          type: 'p',
          content: [
            'A health checker in eu-west-1 pings the primary every 5 seconds. ',
            { flawId: 'splitbrain', text: 'If three pings fail, it promotes the eu-west-1 replica and updates DNS to point writes at it.' },
            ' The old primary will be cleaned up manually by the on-call engineer.',
          ],
        },
        {
          type: 'p',
          content: [
            'Because replicas are asynchronous, ',
            { flawId: 'dataloss', text: 'a small number of recent writes may be missing after failover, which is acceptable since they will be retried by clients.' },
          ],
        },
      ],
    },
    {
      heading: 'Conflict handling',
      blocks: [
        {
          type: 'p',
          content: [
            'During the brief window where both regions might accept writes, ',
            { flawId: 'lww', text: 'conflicts are resolved by keeping the row with the latest updated_at timestamp from the application server clock.' },
          ],
        },
        {
          type: 'code',
          flawId: 'lww',
          code: `UPDATE comments SET body = $1, updated_at = now()
WHERE id = $2 AND updated_at < now();`,
        },
      ],
    },
    {
      heading: 'Rollout',
      blocks: [
        {
          type: 'p',
          content: [
            'We will ship to 5% of traffic behind a flag, then ramp over one week. ',
            'Rollback is flipping the flag to route reads back to the primary.',
          ],
        },
      ],
    },
  ],
};

export const flaws: DesignFlaw[] = [
  {
    id: 'ryw',
    title: 'No read-your-writes guarantee',
    severity: 'major',
    category: 'Consistency',
    comment:
      'The poster reads back from a replica milliseconds after writing. Under any lag the comment they just posted is missing, and they will post it again. This is the textbook read-after-write anomaly.',
    fix: 'Route a user’s reads to the leader for a short window after they write (or until the replica’s LSN passes the write’s LSN), or render the new comment optimistically from the write response.',
  },
  {
    id: 'monotonic',
    title: 'Random replica per request breaks monotonic reads',
    severity: 'minor',
    category: 'Consistency',
    comment:
      'Two consecutive requests can hit replicas with different lag, so a comment appears and then disappears on refresh. Users read this as data loss.',
    fix: 'Pin each session to a replica (hash of user id), and fail over to another replica only when the pinned one is unhealthy.',
  },
  {
    id: 'lag',
    title: 'Unmonitored replication lag',
    severity: 'major',
    category: 'Operability',
    comment:
      '“Near-instant” holds until a long-running query, a vacuum, or a write burst; the cross-region replica will routinely be seconds behind. Lag is also the number that tells you how much data a failover will lose.',
    fix: 'Alert on replica lag (seconds and bytes) with an SLO, and remove a replica from the read pool when it exceeds the threshold.',
  },
  {
    id: 'splitbrain',
    title: 'Failover without fencing: split brain',
    severity: 'critical',
    category: 'Availability',
    comment:
      'A partition between regions looks exactly like a dead primary to a single remote checker. It promotes eu-west-1 while us-east-1 keeps accepting writes from clients with cached DNS. Two leaders, diverging data, and a manual clean-up that has to pick which writes to throw away.',
    fix: 'Use a consensus-backed leader lease (etcd / ZooKeeper, or the managed service’s failover) and fence the old leader (STONITH, revoke its storage or credentials) before the new one accepts writes. Never let one observer decide alone.',
  },
  {
    id: 'dataloss',
    title: 'Acknowledged writes silently lost on failover',
    severity: 'critical',
    category: 'Durability',
    comment:
      'Clients only retry writes that failed. These writes succeeded: the client got a 200 and moved on. Any write not yet replicated is gone, and if the old leader comes back its un-replicated writes conflict with new ones that reused the same ids.',
    fix: 'State an explicit RPO. If it must be ~0, use semi-synchronous replication to at least one in-region replica and fail over in-region first; treat cross-region failover as a DR event with known loss.',
  },
  {
    id: 'lww',
    title: 'Last-write-wins on unsynchronised wall clocks',
    severity: 'major',
    category: 'Correctness',
    comment:
      'Server clocks drift and jump (NTP steps, leap smearing). A node a few hundred ms ahead wins every conflict, and an edit can be silently discarded in favour of an older one. The SQL also compares against the local now(), which differs per region.',
    fix: 'Avoid multi-writer for this data entirely (the simpler fix), or use version vectors / per-row version counters with compare-and-set, and surface true conflicts.',
  },
];

// ---------------------------------------------------------------------------
// Exercises

export const exercises: Exercise[] = [
  {
    id: 'ddia-05-mcq-vanishing-comment',
    kind: 'mcq',
    difficulty: 'warmup',
    title: 'The vanishing comment',
    prompt:
      'A user sees their friend’s new comment, refreshes, and it’s gone; a second refresh shows it again. Reads go to randomly chosen async followers. Which guarantee is being violated?',
    options: [
      {
        id: 'a',
        text: 'Read-your-writes consistency',
        explanation: 'That concerns a user seeing their own writes. Here the comment was someone else’s.',
      },
      {
        id: 'b',
        text: 'Monotonic reads',
        correct: true,
        explanation: 'The second read hit a replica further behind than the first, so time appeared to go backwards.',
      },
      {
        id: 'c',
        text: 'Consistent prefix reads',
        explanation: 'That is about seeing causally related writes out of order (an answer before its question).',
      },
      { id: 'd', text: 'Linearizability', explanation: 'Violated too, but far stronger than needed to explain this; the precise answer is monotonic reads.' },
    ],
  },
  {
    id: 'ddia-05-mcq-sync-tradeoffs',
    kind: 'mcq',
    difficulty: 'core',
    title: 'Semi-synchronous replication',
    prompt:
      'You make one of three followers synchronous (the leader waits for it before acknowledging). Which statements are true?',
    options: [
      { id: 'a', text: 'An acknowledged write survives the loss of the leader.', correct: true, explanation: 'It is on at least two nodes.' },
      { id: 'b', text: 'Reads from any follower are now up to date.', explanation: 'Only the synchronous follower is; the other two are still async.' },
      {
        id: 'c',
        text: 'If the synchronous follower stalls, writes block until another follower is made synchronous.',
        correct: true,
        explanation: 'This is why systems promote an async follower to sync when the current one is slow.',
      },
      { id: 'd', text: 'Write latency now includes one leader→follower round trip.', correct: true, explanation: 'The ack waits for it.' },
    ],
  },
  {
    id: 'ddia-05-estimate-bandwidth',
    kind: 'estimate',
    difficulty: 'core',
    title: 'Replication bandwidth',
    prompt: 'Size the replication stream for the leader in this chapter’s canvas.',
    givens: [
      '20,000 writes/s at peak',
      'Average WAL record per write: 1 KB (including indexes)',
      '3 followers, each receiving the full stream',
      '1 KB = 1,000 bytes for estimation',
    ],
    inputs: [
      { id: 'egress', label: 'Leader replication egress', unit: 'MB/s', answer: 60, hint: 'writes/s × bytes/write × followers' },
      { id: 'daily', label: 'WAL generated per day (one copy)', unit: 'TB', answer: 1.728, tolerance: 1.5, hint: '86,400 s per day' },
      {
        id: 'catchup',
        label: 'Time for a follower down 1 hour to catch up at 100 MB/s spare replay capacity',
        unit: 'seconds',
        answer: 900,
        tolerance: 1.5,
        hint: 'Backlog is 1 h of one copy of the stream; it must also keep up with new writes',
      },
    ],
    solution: (
      <div className="space-y-1 font-mono">
        <p>egress = 20k × 1 KB × 3 = 60 MB/s (480 Mbit/s: already a real NIC consideration)</p>
        <p>daily = 20k × 1 KB × 86,400 = 1.728 TB/day</p>
        <p>backlog = 20 MB/s × 3,600 s = 72 GB. Replay at 100 MB/s while 20 MB/s still arrives → net 80 MB/s → 72,000 / 80 = 900 s.</p>
        <p className="font-sans text-zinc-400">
          Ignoring incoming writes gives 720 s, which is accepted but optimistic. The point: catch-up time scales with how
          long the follower was down, so after a long outage rebuilding from a snapshot can be faster.
        </p>
      </div>
    ),
  },
  {
    id: 'ddia-05-defend-ledger-failover',
    kind: 'defend',
    difficulty: 'staff',
    title: 'Failover for a payments ledger',
    prompt:
      'Your ledger runs on single-leader PostgreSQL in one region with two in-region followers and one cross-region follower. Finance requires zero loss of acknowledged transactions; product wants writes back within 60 s of a leader failure. Propose the replication and failover design and defend it.',
    minWords: 120,
    rubric: [
      {
        criterion: 'States RPO and RTO explicitly and maps them to mechanisms',
        signal: 'RPO=0 → synchronous (quorum) commit to ≥1 in-region replica; RTO 60 s → automated in-region failover. Cross-region is DR with a stated, non-zero RPO.',
        redFlag: 'Claims async replication gives zero data loss, or treats both regions as equivalent failover targets.',
      },
      {
        criterion: 'Prevents split brain',
        signal: 'Consensus-held leader lease, fencing of the old leader before the new one accepts writes, clients discover the leader via the coordinator rather than DNS TTLs.',
        redFlag: 'A health-check script that promotes on timeout.',
      },
      {
        criterion: 'Handles the sync replica stalling',
        signal: 'Quorum commit across two candidates (ANY 1 of 2) so one slow follower doesn’t block writes; alerts when the sync set shrinks to zero.',
      },
      {
        criterion: 'Addresses idempotency and client retries',
        signal: 'Idempotency keys on every transaction, so a client that times out during failover can retry safely without double-charging.',
        redFlag: 'Assumes a timeout means the write did not happen.',
      },
      {
        criterion: 'Names the cost',
        signal: 'Quantifies added commit latency (in-region RTT, ~1 ms), and the operational burden of testing failover regularly (game days).',
      },
    ],
    modelAnswer: (
      <div className="space-y-2">
        <p>
          Use quorum synchronous commit to the two in-region followers (<code>ANY 1</code>), so every acknowledged
          transaction is on two nodes and a single slow follower doesn’t stall writes. The cross-region follower stays
          async: it is for regional disaster, with an RPO of seconds that finance must sign off on separately.
        </p>
        <p>
          Leadership is a lease in a 3- or 5-node consensus store. On leader loss, the controller fences the old leader,
          promotes the in-region follower with the highest LSN (guaranteed to have every acked write), and publishes
          the new endpoint. Expected RTO is 15–30 s, within the 60 s budget.
        </p>
        <p>
          Every write carries an idempotency key with a unique constraint, so client retries across failover are safe.
          Cost: ~1 ms extra commit latency and quarterly failover drills.
        </p>
      </div>
    ),
  },
];
