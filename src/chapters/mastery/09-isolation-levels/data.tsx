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
// §1 anomaly table

export const anomalies = [
  {
    name: 'Lost update',
    shape: 'Two txns read the same row, both write a value computed from the read; one write disappears',
    allowed: 'Postgres RC, Oracle RC, MySQL RR (default) (verified via Hermitage)',
    bug: 'ORM balance = balance - x; save()',
    fix: 'Atomic UPDATE … SET x = x - :d, SELECT … FOR UPDATE, or a version check',
  },
  {
    name: 'Read skew',
    shape: 'One txn reads two rows at different moments and sees a state that never existed',
    allowed: 'RC everywhere',
    bug: 'Backup or report sees money in neither account mid-transfer',
    fix: 'Snapshot isolation (one snapshot per txn)',
  },
  {
    name: 'Write skew',
    shape: 'Two txns read an overlapping set, then each writes a different row; the cross-row invariant breaks',
    allowed: 'RC and snapshot isolation (Postgres RR, Oracle SERIALIZABLE, MySQL RR) (verified via Hermitage)',
    bug: '"At least one doctor on call": both go off call',
    fix: 'SSI / 2PL serializable, FOR UPDATE on the rows read, or materialize the invariant in one row',
  },
  {
    name: 'Phantom',
    shape: "A txn's search result would change because another txn inserted a matching row",
    allowed: 'RC and SI; FOR UPDATE cannot lock rows that do not exist yet',
    bug: '"Max 10 projects per tenant" exceeded',
    fix: 'Materialize the conflict (counter row / constraint), range locks (InnoDB next-key), or serializable',
  },
];

export const mechanisms = [
  {
    title: 'Pessimistic (2PL, FOR UPDATE)',
    text: 'Hold locks until commit. Cost is waiting (lock-wait p99, convoys behind a hot row) and deadlocks (shared-lock upgrade: two readers both want to write).',
  },
  {
    title: 'Optimistic (SI first-updater-wins, SSI, version columns, OCC)',
    text: 'Let txns run, detect conflict at write or commit time, abort the loser. Cost is aborts and re-execution, which compound under contention.',
  },
];

export const naive = [
  {
    claim: '“It’s in a transaction, so it’s safe.”',
    why: 'Under Read Committed, BEGIN; SELECT balance; UPDATE balance = :new; COMMIT is exactly the lost-update race. The transaction gives atomicity, not isolation from the other transaction doing the same thing.',
  },
  {
    claim: '“Repeatable Read means the same thing everywhere.”',
    why: 'Postgres RR is snapshot isolation and aborts the second updater; MySQL InnoDB RR reads from a snapshot but its UPDATE reads the latest committed row, so a read-modify-write still loses an update (verified, Hermitage: P4 not prevented at InnoDB RR); Oracle has no RR and its SERIALIZABLE is snapshot isolation (verified, Hermitage). Jepsen found Postgres RR is SI, not the repeatable read most formalizations describe, and the docs did not say so (verified).',
  },
  {
    claim: '“Snapshot isolation is serializable.”',
    why: 'It prevents lost updates and read skew but not write skew: two txns read the same set, write different rows, and both commit. Version columns on the rows you write do not help, because the rows you read are the ones that changed.',
  },
  {
    claim: '“SELECT … FOR UPDATE fixes races.”',
    why: 'It locks rows that exist. A check-then-insert (“fewer than 10 projects?”) has nothing to lock; both txns see 9 and both insert. InnoDB’s next-key gap locks do block the insert under RR, at the price of gap-lock deadlocks (unverified detail; mechanism verified in MySQL docs).',
  },
  {
    claim: '“Just turn on SERIALIZABLE.”',
    why: 'Correct, and now every write transaction can fail with SQLSTATE 40001 and must be retried from the beginning (verified, Postgres docs). Under contention the abort probability approaches 1; with R retries each request costs up to R + 1 executions, and a single hot row commits about one txn per transaction window no matter how much you retry. SSI also aborts txns that would not actually have broken anything (it detects dangerous structures, not bad values), more so when predicate locks are coarsened to page or relation level (verified, Postgres docs).',
  },
  {
    claim: '“Long read-only transactions are free under MVCC.”',
    why: 'Readers don’t block writers, but every version newer than the oldest open snapshot must be kept. A 6 h report or an abandoned idle in transaction session stops vacuum/purge; hot rows accumulate long version chains, indexes bloat, and in Postgres the oldest XID age grows towards the wraparound protection that makes the database refuse writes (verified, Sentry 2015).',
  },
  {
    claim: '“Retry the statement that failed.”',
    why: 'A serialization failure invalidates everything the transaction read. Retrying only the last UPDATE re-applies a decision made on stale reads. Retry the whole transaction, and keep side effects (emails, HTTP calls) outside it.',
  },
];

export const tradeoffs = [
  {
    title: 'Weak isolation + targeted fixes vs serializable everywhere',
    mid: '“Use SERIALIZABLE” or “use a transaction”.',
    signal:
      'Lists the app’s invariants, classifies each transaction (single-row RMW → atomic update; multi-row invariant → FOR UPDATE on the read set or materialized conflict; complex predicates → SERIALIZABLE on those txns only), and keeps the default level for the rest. Knows the engine’s actual default and what it permits (Hermitage table), and that ACIDRain found most real e-commerce races were scope bugs (no transaction around the check and the write) rather than level bugs (verified: 17 of 22 scope-based).',
  },
  {
    title: 'Pessimistic (wait) vs optimistic (abort) under contention',
    mid: '“Optimistic is faster.”',
    signal:
      'Optimistic wins when conflicts are rare (p = 1 − e^(−λT/K) small); as λT/K grows, aborts amplify load by 1/(1 − p) and wasted work grows, while pessimistic locking turns contention into queueing with a bounded per-row ceiling 1/h and risks deadlocks. The real lever is T (keep transactions short; never hold one across a network call or an LLM call) and K (spread the hot row: split counters, atomic in-place updates).',
  },
  {
    title: 'Snapshot consistency vs MVCC garbage',
    mid: '“Run the report in a repeatable-read transaction for a consistent snapshot.”',
    signal:
      'Knows the snapshot pins the horizon on the primary, so runs long reads on a replica without hot_standby_feedback (accepting query cancellations), or exports a snapshot and streams it, or uses CDC to a warehouse; sets idle_in_transaction_session_timeout and statement timeouts; alerts on age(datfrozenxid), oldest backend_xmin and InnoDB history list length.',
  },
];

export const lenses = [
  {
    lens: 'FAANG',
    text: 'Serializable at scale (Spanner, CockroachDB, Postgres SSI) is correct by default and moves the cost to abort and retry rates; on a hot row the abort rate goes to 1 and committed throughput collapses to about one winner per transaction window, so the fix is data-model redesign, not a stronger level.',
  },
  {
    lens: 'Data / Infra',
    text: 'An MVCC snapshot is a promise to keep old versions; a 6 h report or a forgotten idle in transaction session pins the vacuum/purge horizon, version chains grow, reads slow down, and in Postgres XID age marches towards the wraparound write shutdown (Sentry 2015).',
  },
  {
    lens: 'SaaS',
    text: 'Postgres and Oracle default to Read Committed, MySQL to a Repeatable Read that still loses updates; an ORM load → mutate → save loses updates silently. Atomic UPDATE, FOR UPDATE, a version column, or SERIALIZABLE with a retry wrapper each fix it at a different cost.',
  },
];

// ===========================================================================
// §3 Matrix

export const criteria: TradeoffCriterion[] = [
  { key: 'defaultLevel', label: 'Default level', description: 'What a new session gets' },
  { key: 'strongest', label: 'Strongest level', description: 'Highest level offered (and what it really is)' },
  { key: 'mechanism', label: 'Mechanism', description: '2PL / SI / SSI / OCC / single-row atomic' },
  { key: 'lostUpdateDefault', label: 'Default blocks lost update', kind: 'boolean', description: 'Concurrent RMW on one row at the default level' },
  { key: 'writeSkewStrongest', label: 'Strongest blocks write skew', kind: 'boolean', description: 'Disjoint-write invariant at the strongest level' },
  { key: 'retry', label: 'Client retry burden', description: 'What the app must retry and on which error' },
  { key: 'longTxn', label: 'Long-transaction cost', description: 'What a long snapshot or open txn does' },
  { key: 'ops', label: 'Ease of getting it right', kind: 'rating', description: '5 = safe by default' },
];

export const options: TradeoffOption[] = [
  {
    id: 'aurora-pg',
    name: 'Aurora / RDS for PostgreSQL',
    provider: 'aws',
    category: 'Relational (managed)',
    values: {
      defaultLevel: 'Read committed (verified, PG docs)',
      strongest: 'Serializable (SSI)',
      mechanism: 'MVCC + row locks; SSI',
      lostUpdateDefault: false,
      writeSkewStrongest: true,
      retry: '40001 at RR/SERIALIZABLE: retry whole txn',
      longTxn: 'Pins vacuum horizon; XID wraparound',
      ops: 3,
    },
    notes: (
      <>
        Same isolation semantics as community Postgres: RC default; REPEATABLE READ is snapshot isolation (Jepsen 2020) and
        aborts the second updater with “could not serialize access due to concurrent update”; SERIALIZABLE is SSI and can
        also fail with “read/write dependencies among transactions” <em>(verified, PG docs)</em>. Read replicas with{' '}
        <code>hot_standby_feedback = on</code> hold back the writer’s vacuum horizon, so a long report on a replica bloats
        the primary <em>(unverified for Aurora’s storage layer; standard behaviour on RDS)</em>. Alert on{' '}
        <code>age(datfrozenxid)</code>, oldest <code>backend_xmin</code>, <code>idle in transaction</code> sessions and
        replication slots.
      </>
    ),
  },
  {
    id: 'aurora-mysql',
    name: 'Aurora / RDS for MySQL',
    provider: 'aws',
    category: 'Relational (managed)',
    values: {
      defaultLevel: 'Repeatable read (verified, MySQL docs)',
      strongest: 'Serializable (2PL-style shared locks)',
      mechanism: 'MVCC reads + next-key locks',
      lostUpdateDefault: false,
      writeSkewStrongest: true,
      retry: 'Deadlock (1213) and lock-wait timeout: retry',
      longTxn: 'Undo history list grows; purge lag',
      ops: 2,
    },
    notes: (
      <>
        InnoDB defaults to REPEATABLE READ; consistent reads use the snapshot from the first read, while{' '}
        <code>UPDATE</code>, <code>DELETE</code> and locking reads use “the most recent state” with next-key/gap locks{' '}
        <em>(verified, MySQL 8.4 docs)</em>. Lost update at the default level is not prevented{' '}
        <em>(verified, Hermitage)</em>. MySQL’s own docs warn that mixing the two in one transaction gives two inconsistent
        table states and that “typically … you want SERIALIZABLE” <em>(verified)</em>. Many teams switch to READ COMMITTED to
        cut gap-lock deadlocks; that keeps lost updates possible. Aurora replicas’ isolation options differ from the writer{' '}
        <em>(unverified)</em>.
      </>
    ),
  },
  {
    id: 'dynamodb-tx',
    name: 'DynamoDB transactions',
    provider: 'aws',
    category: 'NoSQL transactions',
    values: {
      defaultLevel: 'Single-item ops atomic; condition expressions',
      strongest: 'TransactWriteItems / TransactGetItems serializable (unverified)',
      mechanism: 'OCC; conflicting txns cancelled',
      lostUpdateDefault: true,
      writeSkewStrongest: true,
      retry: 'TransactionCanceledException on conflict: retry (unverified)',
      longTxn: 'No long txns; item-count limit per txn (unverified)',
      ops: 4,
    },
    notes: (
      <>
        No interactive transactions: the whole read set and write set go in one request, so T (read-to-write window)
        collapses to the request latency. Lost updates are avoided with <code>ConditionExpression</code> on a version
        attribute or with <code>UpdateExpression ADD/SET x = x + :d</code> (atomic). Conflicting transactions are cancelled
        rather than queued <em>(unverified details and limits)</em>. A hot item still caps at one partition’s write
        throughput (M01, not re-matrixed). “Default blocks lost update: yes” applies only with a condition expression.
      </>
    ),
  },
  {
    id: 'azure-sql',
    name: 'Azure SQL Database',
    provider: 'azure',
    category: 'Relational (managed)',
    values: {
      defaultLevel: 'Read committed snapshot (RCSI on) (unverified)',
      strongest: 'Serializable (range locks) + SNAPSHOT',
      mechanism: 'Locking 2PL or row versioning in tempdb',
      lostUpdateDefault: false,
      writeSkewStrongest: true,
      retry: 'Update conflict 3960 under SNAPSHOT; deadlock 1205 (unverified codes)',
      longTxn: 'Version store growth in tempdb (unverified)',
      ops: 3,
    },
    notes: (
      <>
        Defaults differ from boxed SQL Server: READ_COMMITTED_SNAPSHOT is on, so RC reads versions instead of taking shared
        locks <em>(unverified; boxed SQL Server defaults to locking RC per Hermitage)</em>. SNAPSHOT isolation prevents lost
        updates via update-conflict errors but allows write skew; SERIALIZABLE uses key-range locks and deadlocks under
        contention <em>(Hermitage verified for SQL Server)</em>. Matrix: strongest blocks write skew = yes for
        SERIALIZABLE, no for SNAPSHOT.
      </>
    ),
  },
  {
    id: 'azure-pg',
    name: 'Azure Database for PostgreSQL (flexible)',
    provider: 'azure',
    category: 'Relational (managed)',
    values: {
      defaultLevel: 'Read committed',
      strongest: 'Serializable (SSI)',
      mechanism: 'Same as Postgres',
      lostUpdateDefault: false,
      writeSkewStrongest: true,
      retry: '40001',
      longTxn: 'Same as Postgres; plus replica feedback',
      ops: 3,
    },
    notes: (
      <>
        Postgres semantics; server parameters (<code>idle_in_transaction_session_timeout</code>,{' '}
        <code>max_pred_locks_per_transaction</code>, autovacuum knobs) are editable <em>(unverified exact list)</em>. Same
        SSI tuning advice: declare read-only txns <code>READ ONLY</code>, avoid sequential scans in serializable txns, raise
        predicate-lock limits if promotion causes false aborts <em>(verified, PG docs)</em>.
      </>
    ),
  },
  {
    id: 'cosmos',
    name: 'Cosmos DB',
    provider: 'azure',
    category: 'NoSQL transactions',
    values: {
      defaultLevel: 'Single-item atomic; ETag optimistic concurrency',
      strongest: 'Transactional batch / stored procedure within one logical partition (unverified)',
      mechanism: 'OCC (ETag If-Match)',
      lostUpdateDefault: true,
      writeSkewStrongest: false,
      retry: 'HTTP 412 precondition failed: re-read and retry (unverified)',
      longTxn: 'n/a',
      ops: 3,
    },
    notes: (
      <>
        Concurrency control is optimistic per item via <code>_etag</code> and <code>If-Match</code>; without it, a
        read-modify-write from two clients loses an update exactly like RC. Multi-item atomicity only within one logical
        partition (transactional batch, stored procedures) <em>(unverified limits)</em>, so cross-partition invariants need
        materialization in one item or a different store. “Default blocks lost update: yes” only with ETag.
      </>
    ),
  },
  {
    id: 'spanner',
    name: 'Spanner',
    provider: 'gcp',
    category: 'Distributed SQL',
    values: {
      defaultLevel: 'Serializable (external consistency) (unverified wording)',
      strongest: 'Serializable',
      mechanism: 'Pessimistic locks (wound-wait) for read-write txns; lock-free snapshot reads (unverified)',
      lostUpdateDefault: true,
      writeSkewStrongest: true,
      retry: 'ABORTED: client libraries retry the whole function (unverified)',
      longTxn: 'Read-write txns held open block writers; stale reads are lock-free',
      ops: 4,
    },
    notes: (
      <>
        Read-write transactions are serializable with external consistency; reads in a read-write transaction take locks,
        and contention shows up as <code>ABORTED</code> that client libraries retry by re-running the whole transaction
        function, so side effects inside it run again <em>(unverified mechanism names)</em>. Read-only and stale reads are
        lock-free snapshots. Newer releases add a REPEATABLE READ option for lower abort rates <em>(unverified)</em>.
      </>
    ),
  },
  {
    id: 'alloydb',
    name: 'AlloyDB for PostgreSQL',
    provider: 'gcp',
    category: 'Relational (managed)',
    values: {
      defaultLevel: 'Read committed',
      strongest: 'Serializable (SSI)',
      mechanism: 'Postgres',
      lostUpdateDefault: false,
      writeSkewStrongest: true,
      retry: '40001',
      longTxn: 'Postgres vacuum horizon (unverified: same engine)',
      ops: 3,
    },
    notes: (
      <>
        Postgres-compatible isolation; columnar engine and analytics features tempt teams to run long analytical queries on
        the primary, which is the long-snapshot preset <em>(unverified framing)</em>.
      </>
    ),
  },
  {
    id: 'firestore',
    name: 'Firestore transactions',
    provider: 'gcp',
    category: 'NoSQL transactions',
    values: {
      defaultLevel: 'Single-document writes atomic',
      strongest: 'Serializable transactions (unverified)',
      mechanism: 'Server SDKs pessimistic locks; mobile/web optimistic (unverified)',
      lostUpdateDefault: true,
      writeSkewStrongest: true,
      retry: 'Contention errors; SDK retries up to N times (unverified)',
      longTxn: 'Transaction time limits (unverified)',
      ops: 4,
    },
    notes: (
      <>
        Server client libraries use pessimistic locking; mobile/web SDKs use optimistic retries; transactions have time and
        document limits <em>(all unverified)</em>. All reads must happen before writes inside a transaction. “Default blocks
        lost update: yes” inside a transaction.
      </>
    ),
  },
  {
    id: 'crdb',
    name: 'CockroachDB',
    provider: 'oss',
    category: 'Distributed SQL',
    values: {
      defaultLevel: 'Serializable (verified, Cockroach blog)',
      strongest: 'Serializable',
      mechanism: 'MVCC + SSI-style read refresh; Read committed with statement retry since 23.2/24.1 (verified)',
      lostUpdateDefault: true,
      writeSkewStrongest: true,
      retry: '40001 (RETRY_SERIALIZABLE, etc.); RC rarely (verified)',
      longTxn: 'Long txns more likely to need refresh/restart; MVCC GC TTL',
      ops: 4,
    },
    notes: (
      <>
        SERIALIZABLE is the default; READ COMMITTED became available in 23.2 behind{' '}
        <code>sql.txn.read_committed_isolation.enabled</code> and runs as RC by default from 24.1 <em>(verified)</em>. Under
        RC it does not use Postgres’s EvalPlanQual recheck; it rolls the statement back to a savepoint and retries it with a
        fresh snapshot when a newer committed version is found, avoiding the “missed rows” anomaly Postgres RC can show{' '}
        <em>(verified, Erickson 2024)</em>. Serializable workloads need client retry loops on <code>40001</code>.
      </>
    ),
  },
  {
    id: 'postgres',
    name: 'PostgreSQL (self-run)',
    provider: 'oss',
    category: 'Engine (self-run)',
    values: {
      defaultLevel: 'Read committed (verified)',
      strongest: 'Serializable (SSI, since 9.1) (verified)',
      mechanism: 'MVCC + row locks; SIREAD predicate locks',
      lostUpdateDefault: false,
      writeSkewStrongest: true,
      retry: '40001; deferrable read-only txns never abort (verified)',
      longTxn: 'Horizon pin, bloat, XID wraparound (verified, Sentry)',
      ops: 3,
    },
    notes: (
      <>
        First production SSI implementation (9.1); read-only <code>SERIALIZABLE READ ONLY DEFERRABLE</code> transactions
        wait for a safe snapshot and then never abort <em>(verified, PG docs; Ports &amp; Grittner)</em>. Jepsen 2020 found
        G2-item at SERIALIZABLE due to an SSI bug fixed in the August 2020 minor releases <em>(verified)</em>. XID
        wraparound protection makes the server refuse writes near the 2^31 limit <em>(verified, Sentry)</em>.
      </>
    ),
  },
  {
    id: 'mysql',
    name: 'MySQL InnoDB (self-run)',
    provider: 'oss',
    category: 'Engine (self-run)',
    values: {
      defaultLevel: 'Repeatable read (verified)',
      strongest: 'Serializable',
      mechanism: 'MVCC + next-key / gap locks',
      lostUpdateDefault: false,
      writeSkewStrongest: true,
      retry: 'Deadlocks common under gap locks; retry',
      longTxn: 'History list length; purge lag',
      ops: 2,
    },
    notes: (
      <>
        RR default (lost update not prevented, <em>verified, Hermitage</em>); SERIALIZABLE turns plain SELECTs into{' '}
        <code>FOR SHARE</code> when autocommit is off <em>(verified)</em>. Deadlock detection is immediate by default;{' '}
        <code>innodb_lock_wait_timeout</code> (50 s) applies otherwise <em>(unverified default)</em>. A long consistent read
        grows the undo history list and slows every read that walks it.
      </>
    ),
  },
  {
    id: 'oracle',
    name: 'Oracle Database',
    provider: 'oss',
    category: 'Engine (self-run)',
    values: {
      defaultLevel: 'Read committed (verified, Hermitage)',
      strongest: '“Serializable” = snapshot isolation (verified, Hermitage)',
      mechanism: 'MVCC (undo) + row locks',
      lostUpdateDefault: false,
      writeSkewStrongest: false,
      retry: 'ORA-08177 at SERIALIZABLE',
      longTxn: 'ORA-01555 snapshot too old (unverified framing)',
      ops: 2,
    },
    notes: (
      <>
        Default RC; SERIALIZABLE is snapshot isolation that prevents lost updates but not write skew{' '}
        <em>(verified, Hermitage)</em>. Long queries risk <code>ORA-01555</code> when undo is overwritten instead of
        blocking cleanup <em>(unverified framing)</em>: Oracle trades the bloat problem for failed long reads.
      </>
    ),
  },
];

export const matrixFootnote =
  'Indicative; verify against current vendor docs. “Verified Dec 2026” means read from the vendor documentation or a cited reading on the build date; unmarked or (unverified) cells need a check. Oracle is listed under “oss” as a self-run engine, not because it is open source. Aurora, Spanner, Cosmos DB, DynamoDB and CockroachDB appear only for isolation defaults, concurrency control and retry behaviour, not replication, partitioning, caching, fleet operations or clocks.';

// ===========================================================================
// §4 AI-systems angle

export interface AiRow {
  concept: string;
  text: string;
}

export const aiRows: AiRow[] = [
  {
    concept: 'Never hold a transaction across an LLM call',
    text: 'Agents and copilots that BEGIN; read state; call model (2–20 s); write; COMMIT multiply T by 100–1000×: lock waits saturate under FOR UPDATE, aborts approach 1 under SSI, and every open transaction pins the MVCC horizon. Read, release, call the model, then write with a version check or atomic update (preset: set T = 5,000 ms).',
  },
  {
    concept: 'Token budgets, GPU quotas and credits are hot counters',
    text: 'Per-tenant spend tracked with read-modify-write loses updates exactly like the counter workload, and concurrent agents are the “many parallel requests” ACIDRain exploited. Use UPDATE … SET remaining = remaining - :n WHERE remaining >= :n, or reserve-then-settle.',
  },
  {
    concept: 'Multi-agent tools mutating shared state',
    text: 'Two agents both “check the ticket is unassigned, then assign” is write skew / phantom territory; give tool calls a conditional write (version or unique constraint), not a check-then-act.',
  },
  {
    concept: 'Feature stores and eval-result tables',
    text: 'Online feature upserts from parallel pipelines need atomic or versioned writes; an eval dashboard reading several tables across a long-running job needs one snapshot (read skew otherwise), taken on a replica so it does not bloat the primary.',
  },
  {
    concept: 'Re-embedding a corpus inside one snapshot',
    text: 'A 12 h REPEATABLE READ scan to re-embed every document is the “forgotten idle-in-transaction” preset; page through by primary key with short transactions, or export a snapshot / use CDC.',
  },
  {
    concept: 'Vector metadata consistency',
    text: 'pgvector rows and their metadata in one Postgres transaction get ordinary isolation; a separate vector DB plus SQL metadata is a cross-store consistency problem (M17), not an isolation level.',
  },
];

// ===========================================================================
// §5 Flawed design doc

export const doc: DesignDoc = {
  title: 'RFC-342: Team Budgets and Expense Approvals',
  author: 'Priya Raman, Spend Management',
  status: 'In review',
  date: '2026-12-03',
  reviewers: ['Finance Eng', 'Data Platform', 'Database Reliability'],
  sections: [
    {
      heading: 'Context',
      blocks: [
        {
          type: 'p',
          content: [
            'Customers want each team to have a monthly budget that approved expenses draw down. ',
            'Today finance reconciles budgets in a spreadsheet at month end, and overspend is found weeks late. ',
            'This RFC adds live budgets and an approver policy to the existing Postgres 16 database.',
          ],
        },
      ],
    },
    {
      heading: 'Approving an expense',
      blocks: [
        {
          type: 'p',
          content: [
            'The approval endpoint loads the Budget entity through the ORM inside a transaction. ',
            {
              text: 'It subtracts the expense from budget.remaining in application code and saves the entity; Postgres transactions make the read and the save atomic. ',
              flawId: 'orm-lost-update',
            },
            'If remaining would go below zero, the endpoint rejects the expense with a clear message. ',
            'Approved expenses are inserted into the expenses table in the same transaction.',
          ],
        },
      ],
    },
    {
      heading: 'Approver policy',
      blocks: [
        {
          type: 'p',
          content: [
            'Every team must always keep at least one active approver. ',
            {
              text: "Removing an approver runs at REPEATABLE READ: it counts active approvers for the team and, if there are at least two, sets the caller's row to inactive; snapshot isolation rules out races. ",
              flawId: 'write-skew-approvers',
            },
            'Admins can restore an approver from the audit log.',
          ],
        },
      ],
    },
    {
      heading: 'Errors and retries',
      blocks: [
        {
          type: 'p',
          content: [
            'Budget changes made by the nightly sync job run at SERIALIZABLE. ',
            {
              text: 'When a statement fails with SQLSTATE 40001, the job catches it and re-executes that statement up to three times before moving on. ',
              flawId: 'statement-retry',
            },
            'Failures after three attempts are logged and paged to the owning team.',
          ],
        },
      ],
    },
    {
      heading: 'Reporting',
      blocks: [
        {
          type: 'p',
          content: [
            {
              text: 'Finance needs a consistent month-end export, so the export opens one REPEATABLE READ transaction on the primary and streams all expense and budget tables, which takes about six hours. ',
              flawId: 'long-snapshot-primary',
            },
            'The export writes Parquet files to object storage for the warehouse. ',
            'Rollout starts with ten internal teams behind a feature flag.',
          ],
        },
      ],
    },
  ],
};

export const flaws: DesignFlaw[] = [
  {
    id: 'orm-lost-update',
    title: 'ORM read-modify-write of the budget under default Read Committed',
    severity: 'critical',
    category: 'Lost update',
    comment: (
      <>
        Postgres defaults to Read Committed. A transaction makes the read and the save <em>atomic</em>, not{' '}
        <em>isolated</em>: two approvals for the same team both load <code>remaining = 1,000</code>, subtract 600 and 700 in
        app code, both pass the <code>≥ 0</code> check, and the second save writes 300 over the first’s 400. One expense is
        now unaccounted for and the team is 300 over budget, which is exactly the overspend this RFC exists to catch. At
        month end, when managers batch-approve, approvals for one team arrive within the same 50 ms: with 20 approvals/s on
        a team, <code>p = 1 − e^(−20·0.05)</code> ≈ 63% of approvals collide. ORMs make this the default bug; nothing
        errors.
      </>
    ),
    fix: (
      <>
        Do the check and the decrement in one statement:{' '}
        <code>UPDATE budgets SET remaining = remaining - :amt WHERE team_id = :t AND remaining &gt;= :amt RETURNING remaining</code>{' '}
        and reject on 0 rows. If the logic must stay in app code, <code>SELECT … FOR UPDATE</code> the budget row (short
        transaction, no network calls inside) or add a <code>version</code> column and{' '}
        <code>UPDATE … WHERE version = :v</code>. Add a reconciliation query (sum of expenses vs budget) as a detector.
      </>
    ),
  },
  {
    id: 'write-skew-approvers',
    title: '“At least one approver” checked under snapshot isolation',
    severity: 'critical',
    category: 'Write skew',
    comment: (
      <>
        Snapshot isolation prevents lost updates on the <em>same</em> row; here two approvers each deactivate{' '}
        <em>their own</em> row. Both transactions count 2 active approvers in their snapshots, both set themselves inactive,
        both commit: the team has zero approvers and expenses can no longer be approved (or, worse, a fallback auto-approves).
        This is write skew, which Postgres REPEATABLE READ allows by design (Hermitage marks G2-item not prevented). “Snapshot
        isolation rules out races” is the misconception.
      </>
    ),
    fix: (
      <>
        Either run this transaction at SERIALIZABLE with a whole-transaction retry (SSI aborts one of the pair), or lock the
        read set: <code>SELECT … FROM approvers WHERE team_id = :t AND active FOR UPDATE</code>, or materialize the
        invariant: keep <code>active_approvers</code> on the <code>teams</code> row and{' '}
        <code>UPDATE teams SET active_approvers = active_approvers - 1 WHERE id = :t AND active_approvers &gt; 1</code> in
        the same transaction. A version column on the approver row does not help: the conflict is on the rows read, not the
        row written.
      </>
    ),
  },
  {
    id: 'statement-retry',
    title: 'Retrying only the failed statement after 40001',
    severity: 'major',
    category: 'Retry scope',
    comment: (
      <>
        A <code>40001</code> under SERIALIZABLE means Postgres could not order this transaction with others{' '}
        <em>given everything it read</em>. Re-executing only the failing <code>UPDATE</code> keeps the earlier{' '}
        <code>SELECT</code>s, so the job applies a budget change computed from a snapshot that is now known to be
        inconsistent, and the retry may simply succeed and commit the anomaly SERIALIZABLE was meant to prevent. Postgres
        docs say to abort and retry the whole transaction from the beginning. Retrying a statement after a failed statement
        in the same transaction is also impossible in Postgres without a savepoint (the transaction is aborted), so this
        code path likely never worked and the “three attempts” are three errors.
      </>
    ),
    fix: (
      <>
        Wrap the whole transaction in a retry function: <code>ROLLBACK</code>, re-run from <code>BEGIN</code> including all
        reads, with jittered backoff and a cap; keep side effects (emails, webhooks) outside or after commit; make the job’s
        unit of work idempotent so a whole-transaction replay is safe. Emit <code>serialization_failures_total</code> per
        transaction type so a rising abort rate is visible before it becomes failures.
      </>
    ),
  },
  {
    id: 'long-snapshot-primary',
    title: 'A six-hour REPEATABLE READ export on the primary',
    severity: 'major',
    category: 'MVCC horizon',
    comment: (
      <>
        A six-hour REPEATABLE READ transaction on the primary holds the oldest snapshot for six hours. Vacuum cannot remove
        any version newer than it, and month-end is when <code>budgets</code> rows are updated most: at 400 updates/s that
        is ≈ 8.6M dead versions, spread over a few thousand hot budget rows, so each approval’s budget read walks long
        version chains and indexes bloat. It also blocks freezing; with other long-lived sessions this is how the Sentry
        2015 wraparound outage starts. And if the export connection dies at hour five, there is no resume.
      </>
    ),
    fix: (
      <>
        Run the export from a replica (with <code>hot_standby_feedback = off</code>, accepting cancellations, or a dedicated
        replica with <code>max_standby_streaming_delay</code> large), or take a logical snapshot once and page through by
        primary key in short transactions (<code>pg_export_snapshot</code> for parallel workers), or feed the warehouse from
        CDC. On the primary set <code>idle_in_transaction_session_timeout</code> and a statement timeout for the export
        role, and alert on oldest <code>backend_xmin</code> age and <code>age(datfrozenxid)</code>.
      </>
    ),
  },
];

// ===========================================================================
// §6 Drills

export const estimate: EstimationExercise = {
  id: 'mastery-09-isolation-levels-contention-sizing',
  kind: 'estimate',
  difficulty: 'core',
  title: 'Contention, lost updates, row ceilings and the pinned horizon',
  prompt:
    'An expense service on Postgres approves 400 expenses/s at month-end peak, spread uniformly over 200 hot budget rows. Each approval reads the budget row and writes it 40 ms later. Model overlap as p = 1 − e^(−λ·T/K). Separately, finance proposes moving everything to a single company-wide budget row, and running a 6 h REPEATABLE READ export on the primary during peak.',
  givens: [
    'λ = 400 txn/s · K = 200 rows · T = 40 ms.',
    'One dead row version and one XID per approval.',
    'XID wraparound protection at 2^31 ≈ 2.147B · current oldest XID age 200M.',
    'ln / e allowed.',
  ],
  inputs: [
    { id: 'overlap', label: 'Probability an approval overlaps another on the same row', unit: '%', answer: 7.7, tolerance: 1.3, hint: 'λ·T/K = 400 × 0.04 / 200 = 0.08; 1 − e^(−0.08).' },
    {
      id: 'lostPerDay',
      label: 'Lost updates per day under Read Committed with ORM read-modify-write, if peak lasted all day',
      unit: 'updates',
      answer: 2_660_000,
      tolerance: 1.5,
      hint: 'Lost updates/s ≈ λ × p. Multiply by 86,400.',
    },
    {
      id: 'singleRowMax',
      label: 'Max commits/s on a single budget row with FOR UPDATE held for the 40 ms window',
      unit: 'commits/s',
      answer: 25,
      tolerance: 1.2,
      hint: 'The row is locked for 40 ms per transaction; transactions on one row run one at a time.',
    },
    {
      id: 'deadVersions',
      label: 'Dead row versions accumulated during the 6 h export',
      unit: 'versions',
      answer: 8_640_000,
      tolerance: 1.3,
      hint: 'Vacuum can’t remove anything newer than the export’s snapshot. 400/s × 6 h.',
    },
    {
      id: 'daysToWrap',
      label: 'Days until wraparound protection if the horizon stayed pinned from age 200M',
      unit: 'days',
      answer: 56,
      tolerance: 1.3,
      hint: '(2.147B − 0.2B) ÷ 400/s, then ÷ 86,400.',
    },
  ],
  solution: (
    <ol className="list-decimal space-y-2 pl-4">
      <li>
        Overlap: <code>m = 400 × 0.040 / 200 = 0.08</code>; <code>p = 1 − e^(−0.08) = 0.0769 ≈ 7.7%</code>. Small but not
        rare: an optimistic scheme (version check or SERIALIZABLE) retries ≈ 8% of approvals, amplification{' '}
        <code>1/(1 − p) ≈ 1.08</code>. Fine.
      </li>
      <li>
        Lost updates: <code>400 × 0.0769 ≈ 30.8/s</code>; <code>× 86,400 ≈ 2.66M/day</code>. Real peaks are shorter; the
        point is that the number is not zero and nothing logs it.
      </li>
      <li>
        Single row: <code>1,000 ms ÷ 40 ms = 25 commits/s</code>. Offered 400/s → <code>ρ = 16</code>: the lock queue never
        drains; under SSI the abort rate → 1 and ≈ 25 commits/s survive. An atomic <code>UPDATE … SET remaining = remaining − :amt</code>{' '}
        holds the lock ≈ 1 ms → ≈ 1,000/s ceiling. The fix is the data model (per-team rows, or atomic update), not the
        isolation level.
      </li>
      <li>
        Dead versions: <code>400 × 21,600 = 8.64M</code>; per hot row <code>8.64M ÷ 200 = 43,200</code> versions to skip on
        reads of the hottest rows (HOT pruning can’t remove them while the snapshot is open).
      </li>
      <li>
        Wraparound: <code>(2,147,483,648 − 200,000,000) ÷ 400 ≈ 4.87M s ≈ 56 days</code>. A 6 h export alone is harmless
        for wraparound; a forgotten <code>idle in transaction</code> session or abandoned replication slot left for weeks is
        not, and at 5,000 writes/s the same budget is ≈ 4.5 days.
      </li>
    </ol>
  ),
};

export const drills: DefendExercise[] = [
  {
    id: 'mastery-09-isolation-levels-balance-drift',
    kind: 'defend',
    difficulty: 'core',
    title: 'Balances drift and nothing errors.',
    prompt:
      'A wallet service on Postgres (default settings, Rails/Django-style ORM) shows customer balances that don’t match the sum of their transactions, a few hundred per day, mostly during promotions. No errors are logged. Diagnose and fix, and say how you’d prove the fix.',
    minWords: 80,
    rubric: [
      {
        criterion: 'Diagnosis',
        midLevel: '“A bug in the balance calculation.”',
        signal: 'Read Committed + ORM read-modify-write = lost update; promotions raise concurrency per wallet (λ/K) so overlap probability rises.',
        redFlag: '“Add a cache lock in Redis.”',
      },
      {
        criterion: 'Fix options with costs',
        signal:
          'Atomic UPDATE … SET balance = balance + :d WHERE … AND balance + :d >= 0 (best for a single row); FOR UPDATE when logic must stay in app code; version column + retry; SERIALIZABLE + whole-txn retry when the invariant spans rows.',
      },
      {
        criterion: 'Ledger design',
        signal: 'Balance derived from an append-only ledger, or balance row updated atomically in the same transaction as the ledger insert, plus a reconciliation job.',
      },
      {
        criterion: 'Proof',
        signal: 'A concurrency test (N parallel requests on one wallet) that fails before and passes after; reconciliation metric drops to zero.',
      },
      {
        criterion: 'Engine awareness',
        signal: 'MySQL’s default RR would not save you either (Hermitage); Postgres RR would abort, not lose.',
      },
    ],
    modelAnswer:
      'Lost update at RC; replace wallet.balance -= x; save with a single conditional UPDATE … RETURNING; insert the ledger row in the same transaction; keep transactions short; add a nightly SUM(ledger) = balance check and a 50-way concurrent test in CI.',
  },
  {
    id: 'mastery-09-isolation-levels-serializable-everywhere',
    kind: 'defend',
    difficulty: 'staff',
    title: 'Should we just set SERIALIZABLE as the default?',
    prompt:
      'After a write-skew incident, a director proposes default_transaction_isolation = serializable for the whole Postgres-backed product (2k write txn/s, a few hot org rows, ORMs everywhere, some 30 s admin reports). Argue for or against, with numbers and a rollout plan.',
    minWords: 80,
    rubric: [
      {
        criterion: 'What it buys',
        signal: 'Eliminates lost update, write skew and phantoms for every txn without per-case reasoning; SSI readers don’t block writers.',
      },
      {
        criterion: 'What it costs',
        midLevel: '“It’s slower” without a mechanism.',
        signal:
          'Every write txn can fail with 40001 and needs a whole-txn retry wrapper (ORM support, idempotent side effects); abort rate ≈ 1 − e^(−λT/K) per hot key, collapse on hot rows; false positives from coarse predicate locks (seq scans, lock promotion); extra memory for SIREAD locks.',
        redFlag: '“It doesn’t matter, Postgres handles it.”',
      },
      {
        criterion: 'Targeted alternative',
        signal: 'Inventory invariants; use atomic updates/constraints for single-row ones; SERIALIZABLE only on the multi-row-invariant code paths, with retries; READ ONLY DEFERRABLE for reports.',
      },
      {
        criterion: 'Rollout',
        signal: 'Retry wrapper first, metrics on serialization failures per endpoint, canary one service, fix hot rows found (split counters), watch p99 and abort rate before widening.',
      },
      {
        criterion: 'Long txns',
        signal: '30 s reports at SERIALIZABLE widen conflict windows; move them to replicas or deferrable read-only.',
      },
    ],
    modelAnswer:
      'Against a blanket default, for a staged path: per-transaction SERIALIZABLE where invariants span rows, retry library with jittered whole-txn replay and idempotent side effects, abort-rate SLO per endpoint, redesign the hot org rows (atomic counters / split rows), reports on a replica.',
  },
  {
    id: 'mastery-09-isolation-levels-pinned-horizon',
    kind: 'defend',
    difficulty: 'staff',
    title: 'Writes slowed for a week, then the database stopped accepting them.',
    prompt:
      'A Postgres primary at 5k write txn/s: over six days, p99 for simple updates rose from 4 ms to 60 ms, table size doubled with no data growth, and on day seven writes failed with an XID wraparound warning. Walk through the investigation and the recovery, then the guardrails.',
    minWords: 80,
    rubric: [
      {
        criterion: 'Mechanism',
        midLevel: '“Need a bigger instance.”',
        signal:
          'An old snapshot (idle-in-transaction session, abandoned replication slot, prepared transaction, or replica with hot_standby_feedback) pinned the xmin horizon; vacuum removed nothing; version chains and bloat slowed hot-row reads; freezing couldn’t advance.',
        redFlag: '“Disable autovacuum to reduce load.”',
      },
      {
        criterion: 'Investigation',
        signal: 'pg_stat_activity oldest backend_xmin and state = idle in transaction, pg_replication_slots, pg_prepared_xacts, age(datfrozenxid) per database, autovacuum logs.',
      },
      {
        criterion: 'Recovery',
        signal:
          'Kill/drop the holder, run targeted vacuum (freeze) on the oldest tables, prioritise by age(relfrozenxid); know the single-user / failsafe path; accept that this can take hours (Sentry truncated a non-critical table).',
      },
      {
        criterion: 'Guardrails',
        signal:
          'idle_in_transaction_session_timeout, statement timeouts per role, alerts on xmin age and XID age well before 200M+, autovacuum tuned for the write rate, slot monitoring, long reads on replicas without feedback.',
      },
      {
        criterion: 'Numbers',
        signal: 'At 5k/s XID age grows ≈ 432M/day; ≈ 2.1B budget ≈ 5 days once the horizon is pinned.',
      },
    ],
    modelAnswer:
      'As above, with the Sentry 2015 incident as the precedent; root cause usually an application holding a transaction across a slow external call or a dropped consumer of a logical slot.',
  },
];

export const mcq: MultipleChoiceExercise = {
  id: 'mastery-09-isolation-levels-defaults',
  kind: 'mcq',
  difficulty: 'warmup',
  title: 'Defaults and decrements',
  prompt:
    'Two concurrent transactions each run SELECT balance then UPDATE … SET balance = :value_read - 10 on the same row, at each engine’s default level unless stated. Which statements are true?',
  options: [
    {
      id: 'pg-rc-lost',
      text: 'On PostgreSQL (Read Committed), one decrement can be lost.',
      correct: true,
      explanation: 'RC re-reads only within a statement; the app computed :value_read from a stale read.',
    },
    {
      id: 'mysql-rr',
      text: 'On MySQL InnoDB (Repeatable Read), the second transaction is aborted, so no update is lost.',
      explanation: 'Wrong: InnoDB’s UPDATE uses the latest committed row and does not abort; Hermitage marks lost update as not prevented at InnoDB RR.',
    },
    {
      id: 'pg-rr-abort',
      text: 'On PostgreSQL at REPEATABLE READ, the second updater fails with a serialization error and must retry the whole transaction.',
      correct: true,
      explanation: 'Snapshot isolation with first-updater-wins; SQLSTATE 40001.',
    },
    {
      id: 'oracle-ser',
      text: 'On Oracle at SERIALIZABLE, write skew (two txns writing different rows after reading the same set) is prevented.',
      explanation: 'Wrong: Oracle SERIALIZABLE is snapshot isolation; it prevents lost updates but allows write skew.',
    },
    {
      id: 'atomic-all',
      text: 'Rewriting the statement as UPDATE … SET balance = balance - 10 prevents the lost update at Read Committed on all three engines.',
      correct: true,
      explanation: 'The read and write happen in one statement under the row lock.',
    },
  ],
};

// ===========================================================================
// §7 Reading room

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
    title: 'A Critique of ANSI SQL Isolation Levels',
    source: 'Berenson, Bernstein, Gray, Melton, O’Neil, O’Neil · SIGMOD 1995 (MSR-TR-95-51)',
    url: 'https://www.microsoft.com/en-us/research/publication/a-critique-of-ansi-sql-isolation-levels/',
    extra: { label: 'arXiv copy (located by search)', url: 'https://arxiv.org/abs/cs/0701157' },
    takeaway:
      'The SQL standard defined isolation levels by three loosely worded phenomena that fail to describe real lock-based implementations and do not even forbid dirty writes; the paper re-defines them precisely and introduces snapshot isolation as a level that avoids the ANSI phenomena yet is not serializable. It is why “Repeatable Read” means different things in different engines today: vendors mapped their mechanisms onto ambiguous names.',
  },
  {
    title: 'Serializable Snapshot Isolation in PostgreSQL',
    source: 'Ports, Grittner · PVLDB 5(12), VLDB 2012',
    url: 'https://arxiv.org/abs/1208.4179',
    extra: { label: 'VLDB PDF', url: 'https://www.vldb.org/pvldb/vol5/p1850_danrkports_vldb2012.pdf' },
    takeaway:
      'Postgres 9.1 shipped the first production SSI: snapshot isolation plus tracking of read/write dependencies, aborting a transaction only when a dangerous structure appears, with bounded memory and a read-only optimisation (safe snapshots, deferrable transactions). It worked because readers still never block writers, so performance stays close to SI and far ahead of 2PL on read-heavy workloads; the price is aborts (including false positives) that applications must retry.',
    note: 'Abstract loaded; the VLDB PDF loaded but its text was not extractable.',
  },
  {
    title: 'PostgreSQL 12.3',
    source: 'Kingsbury · Jepsen, 12 June 2020',
    url: 'https://jepsen.io/analyses/postgresql-12.3',
    takeaway:
      'Elle found G2-item (write skew) under SERIALIZABLE in normal operation, caused by an SSI conflict-tracking bug present since at least 9.5 and fixed in the August 2020 minor releases, and showed that Postgres “REPEATABLE READ” is snapshot isolation, which allows G2-item. The lesson: isolation guarantees are implementation claims to be tested, and level names do not tell you which anomalies you are exposed to.',
  },
  {
    title: 'ACIDRain: Concurrency-Related Attacks on Database-Backed Web Applications',
    source: 'Warszawski, Bailis · SIGMOD 2017 (summary by Adrian Colyer, The Morning Paper, 7 Aug 2017)',
    url: 'https://blog.acolyer.org/2017/08/07/acidrain-concurrency-related-attacks-on-database-backed-web-applications/',
    extra: { label: 'Paper DOI (located by search, not fetched)', url: 'https://doi.org/10.1145/3035918.3064037' },
    takeaway:
      'Across 12 e-commerce platforms behind over 2M sites, the authors found 22 exploitable races (overspent gift cards, reused vouchers, corrupted inventory), 17 of them scope-based (checks and writes not in one transaction) and 5 level-based (weak default isolation); Flexcoin’s 2014 shutdown is the real-world precedent. It shows that isolation failures are security bugs reachable by anyone who can send concurrent requests, and that the fix is usually transaction scope and conditional writes, not only a stronger level.',
    note: 'Summary read, not the paper itself.',
  },
  {
    title: 'Transaction ID Wraparound in Postgres',
    source: 'Sentry, 23 July 2015',
    url: 'https://blog.sentry.io/transaction-id-wraparound-in-postgres/',
    takeaway:
      'Autovacuum tuned too gently on very large, write-heavy tables let XID age approach the ~2B limit, Postgres went into write-protection, and the hosted service lost writes for most of a US working day until the team truncated a non-critical table. MVCC’s cleanup is part of the write path’s capacity: tune vacuum to the write rate, monitor it verbosely, and keep relations small enough that a forced vacuum can finish.',
  },
];

export const supplementaryReadings: Reading[] = [
  {
    title: 'Hermitage: testing transaction isolation levels',
    source: 'Kleppmann',
    url: 'https://github.com/ept/hermitage',
    takeaway: 'Per-engine anomaly table used in the anomaly table and the matrix.',
  },
  {
    title: 'Why CockroachDB doesn’t use EvalPlanQual',
    source: 'Erickson · Cockroach Labs, 5 Apr 2024',
    url: 'https://www.cockroachlabs.com/blog/why-cockroachdb-doesnt-use-evalplanqual/',
    takeaway: 'Read Committed via statement-level savepoint retry instead of Postgres’s recheck.',
  },
  {
    title: 'PostgreSQL docs: Transaction Isolation',
    source: 'postgresql.org',
    url: 'https://www.postgresql.org/docs/current/transaction-iso.html',
    takeaway: '40001 handling, retry-the-whole-transaction rule, predicate lock promotion, deferrable read-only transactions.',
  },
  {
    title: 'MySQL 8.4: Transaction Isolation Levels',
    source: 'dev.mysql.com',
    url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-transaction-isolation-levels.html',
    takeaway: 'Consistent reads vs current-row writes, next-key locks, SERIALIZABLE turning SELECT into FOR SHARE.',
  },
];

export const notCited =
  'Considered and not cited: Cockroach Labs “ACID rain” blog (located, not read) · Cahill, Röhm, Fekete “Serializable Isolation for Snapshot Databases” (SIGMOD 2008; not fetched).';
