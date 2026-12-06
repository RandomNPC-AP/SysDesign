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
// §0 How the mechanics work (plain-English expandable cards)

export type MechanicCategory = 'Isolation levels' | 'Anomalies & guards' | 'Retries & MVCC';

export interface MechanicCard {
  id: string;
  category: MechanicCategory;
  title: string;
  subtitle: string;
  definition: ReactNode;
  example: ReactNode;
  catchAtScale: ReactNode;
}

export const MECHANIC_CATEGORIES: readonly MechanicCategory[] = [
  'Isolation levels',
  'Anomalies & guards',
  'Retries & MVCC',
] as const;

export const mechanicsCards: MechanicCard[] = [
  {
    id: 'read-committed',
    category: 'Isolation levels',
    title: 'Read Committed (RC)',
    subtitle: 'Default in PostgreSQL and Oracle — stops dirty reads/writes, but not lost updates or read skew',
    definition: (
      <>
        Read Committed makes two narrow guarantees: you never read uncommitted data from another transaction (
        <strong>no dirty reads</strong>), and you never overwrite an uncommitted write because row write locks are held
        until commit (<strong>no dirty writes</strong>). Crucially, every <code>SELECT</code> statement takes a fresh
        point-in-time snapshot of whatever has committed right up to that statement, not the start of the transaction.
      </>
    ),
    example: (
      <>
        <strong>Lost update:</strong> <code>TX_A</code> and <code>TX_B</code> both run{' '}
        <code>SELECT remaining FROM budgets WHERE id = 7</code> and both see <code>1,000</code>. <code>TX_A</code>{' '}
        subtracts <code>600</code> and writes <code>400</code>; <code>TX_B</code> subtracts <code>700</code> and writes{' '}
        <code>300</code> over it. Both commit with zero errors, leaving <code>300</code> instead of rejecting the
        overspend. <strong>Read skew:</strong> a report reads <code>acct_1</code> (<code>$500</code>) before a transfer
        commits, then reads <code>acct_2</code> (<code>$0</code>) after the transfer debited <code>acct_2</code> and
        credited <code>acct_1</code> — the report sees <code>$500</code> missing altogether.
      </>
    ),
    catchAtScale: (
      <>
        Because RC is the default in Postgres and Oracle, any ORM pattern that loads an entity, mutates a field in
        application memory, and saves it back silently drops updates whenever concurrent requests touch the same row
        within the read-to-write window <code>T</code>.
      </>
    ),
  },
  {
    id: 'snapshot-isolation-quirks',
    category: 'Isolation levels',
    title: 'Snapshot Isolation / Repeatable Read & engine quirks',
    subtitle: 'One frozen snapshot per transaction — but “Repeatable Read” means different things per database',
    definition: (
      <>
        Snapshot Isolation (SI) takes a single MVCC snapshot when a transaction runs its first query and serves every
        subsequent read from that same frozen point in time, eliminating read skew. When two concurrent transactions try
        to update the same row, true SI enforces <strong>first-updater-wins</strong>: the first committer succeeds and
        the second aborts with a serialization error.
      </>
    ),
    example: (
      <>
        Watch the exact same balance update across three engines (verified via Kleppmann’s Hermitage suite):
        <br />• <strong>Postgres REPEATABLE READ (= true SI):</strong> <code>TX_A</code> and <code>TX_B</code> both
        read <code>budget_7 = 1,000</code>; <code>TX_A</code> commits <code>400</code>; <code>TX_B</code>’s{' '}
        <code>UPDATE</code> aborts with <code>SQLSTATE 40001</code> so nothing is lost.
        <br />• <strong>MySQL InnoDB REPEATABLE READ:</strong> plain <code>SELECT</code> reads from the frozen
        snapshot, but <code>UPDATE</code> silently reads the <em>latest committed row</em> and overwrites it without
        aborting — lost updates still happen at MySQL’s default!
        <br />• <strong>Oracle SERIALIZABLE (= SI):</strong> prevents lost updates via <code>ORA-08177</code>, yet is
        not truly serializable and still allows multi-row write skew.
      </>
    ),
    catchAtScale: (
      <>
        Teams assume the SQL label <code>REPEATABLE READ</code> or <code>SERIALIZABLE</code> guarantees the same
        anomalies across engines. Migrating from Postgres to MySQL (or trusting Oracle’s level name) silently reopens
        lost updates or write skew unless you test the engine’s real semantics.
      </>
    ),
  },
  {
    id: 'lost-updates-guards',
    category: 'Anomalies & guards',
    title: 'Lost updates: Atomic UPDATE vs. FOR UPDATE vs. Version CAS',
    subtitle: 'Three ways to protect a single row — and how each behaves when traffic concentrates on one key',
    definition: (
      <>
        A lost update happens when two transactions read the same row, compute a new value in app code, and write it
        back so the later write clobbers the earlier one. You can fix single-row lost updates without raising the global
        isolation level by choosing one of three explicit SQL guards.
      </>
    ),
    example: (
      <>
        Debiting <code>budget_7</code> (<code>remaining = 1,000</code>):
        <br />• <strong>Atomic UPDATE:</strong>{' '}
        <code>UPDATE budgets SET remaining = remaining - 600 WHERE id = 7 AND remaining &gt;= 600</code>. The database
        reads, checks, and writes under one ~1 ms row lock — ceiling ≈ <code>1,000 commits/s</code> per hot row.
        <br />• <strong>Pessimistic row lock (SELECT … FOR UPDATE):</strong> locks <code>budget_7</code> before app
        code runs. Concurrent callers queue for the whole read-to-write window <code>T</code> (at <code>T = 50 ms</code>
        , ceiling drops to <code>20 commits/s</code> on that row).
        <br />• <strong>Optimistic version check (CAS):</strong> read <code>version = 5</code>, then run{' '}
        <code>UPDATE budgets SET remaining = 400, version = 6 WHERE id = 7 AND version = 5</code>. The loser gets{' '}
        <code>0 rows updated</code> and retries from scratch without holding a lock during app logic.
      </>
    ),
    catchAtScale: (
      <>
        <code>FOR UPDATE</code> turns a hot row into a lock convoy whose p99 wait explodes as utilization approaches
        100%, while optimistic version checks turn hot-row contention into retry storms — and a version check only
        protects the row you <em>write</em>, never other rows you merely <em>read</em>.
      </>
    ),
  },
  {
    id: 'write-skew-phantoms',
    category: 'Anomalies & guards',
    title: 'Write skew & phantoms (and materializing conflicts)',
    subtitle: 'When two transactions check the same condition, modify different rows, and break a multi-row rule',
    definition: (
      <>
        <strong>Write skew</strong> happens when two transactions read an overlapping set of rows, verify an invariant,
        and then write to <em>different</em> rows — so first-updater-wins never fires. A <strong>phantom</strong> is the
        insert/delete version: a transaction queries a search condition, sees room under a limit, and another
        transaction inserts a brand-new row that would have changed that query’s result.
      </>
    ),
    example: (
      <>
        <strong>Write skew (on-call doctors):</strong> <code>shift_12</code> has Alice and Bob on call (
        <code>count = 2</code>). Under Snapshot Isolation, <code>TX_A</code> and <code>TX_B</code> both count{' '}
        <code>2</code>, then <code>TX_A</code> sets Alice off-call and <code>TX_B</code> sets Bob off-call. Both commit
        and <code>0</code> doctors remain on call.
        <br />
        <strong>Phantom (tenant quota):</strong> <code>SELECT count(*) FROM projects WHERE tenant_id = 9 FOR UPDATE</code>{' '}
        sees <code>9</code> existing rows, but <code>FOR UPDATE</code> <em>cannot lock rows that do not exist yet</em> —
        two callers both insert project #10 and break the 10-project cap.
        <br />
        <strong>Fixes:</strong> InnoDB’s <strong>next-key gap locks</strong> block inserts into the index gap (at the
        cost of gap-lock deadlocks when two txns hold the same gap and both try to insert). The portable SQL pattern is{' '}
        <strong>materializing the conflict</strong>: lock or atomically increment a concrete parent row (
        <code>tenants(id=9).project_count</code>) so every concurrent check contends on one existing row.
      </>
    ),
    catchAtScale: (
      <>
        Adding a <code>version</code> column to the doctor or project row does nothing for write skew because each
        transaction writes a different row. And in InnoDB, gap locks across wide index ranges cause surprise deadlocks
        even between transactions inserting completely distinct keys.
      </>
    ),
  },
  {
    id: 'serializable-2pl-ssi',
    category: 'Isolation levels',
    title: 'Serializable: 2PL vs. SSI',
    subtitle: 'Guaranteed equivalent to running transactions one-by-one — via blocking locks (2PL) or dependency tracking (SSI)',
    definition: (
      <>
        Serializability guarantees that concurrent transactions produce the same final state as if they had executed
        serially one after another. Databases implement it in two very different ways: pessimistic{' '}
        <strong>Two-Phase Locking (2PL)</strong>, where readers block writers and writers block readers, or optimistic{' '}
        <strong>Serializable Snapshot Isolation (SSI)</strong>, where readers never block writers and conflicts abort at
        commit.
      </>
    ),
    example: (
      <>
        <strong>2PL (e.g. MySQL SERIALIZABLE):</strong> every plain <code>SELECT</code> takes a shared (<code>S</code>)
        lock; writes require an exclusive (<code>X</code>) lock held until commit. When <code>TX_A</code> and{' '}
        <code>TX_B</code> both read <code>budget_7</code> (both hold <code>S</code>) and then try to update it (both
        request <code>X</code>), neither can proceed — an <strong>S→X upgrade deadlock</strong> until the deadlock
        detector kills one (immediately in InnoDB; after <code>1 s</code> default <code>deadlock_timeout</code> in
        Postgres).
        <br />
        <strong>SSI (Postgres SERIALIZABLE):</strong> transactions read from lock-free MVCC snapshots while Postgres
        tracks lightweight <strong>SIREAD predicate locks</strong> to spot read-write dependency cycles (
        <code>TX_A</code> read what <code>TX_B</code> modified and vice versa). When a dangerous cycle appears, Postgres
        aborts one transaction with <code>SQLSTATE 40001</code>.
      </>
    ),
    catchAtScale: (
      <>
        SSI’s catch is <strong>false positives</strong>: it aborts on dangerous dependency <em>structures</em> even when
        the actual values would not have broken the rule (e.g., 5 doctors on call, 2 go off-call). Worse, if a query
        lacks an index on the <code>WHERE</code> column (sequential scan) or exceeds{' '}
        <code>max_pred_locks_per_transaction</code>, SIREAD locks coarsen to page or table level (effective{' '}
        <code>K = 1</code>), aborting unrelated writers across the whole table.
      </>
    ),
  },
  {
    id: 'retries-amp-rechecks',
    category: 'Retries & MVCC',
    title: 'Whole-txn retries, amplification & RC statement rechecks',
    subtitle: 'Why you must retry from BEGIN, how aborts multiply DB load, and EvalPlanQual vs. CockroachDB',
    definition: (
      <>
        When Snapshot Isolation or SSI aborts a transaction (<code>SQLSTATE 40001</code> in Postgres/CockroachDB,{' '}
        <code>ORA-08177</code> in Oracle, deadlock <code>1213</code> in MySQL), the database is telling you that the
        earlier reads in that transaction are stale. You must <code>ROLLBACK</code> and replay the{' '}
        <strong>entire transaction from BEGIN</strong> — never just the failed statement — with jittered backoff and no
        external side effects (emails, webhooks, payment calls) inside the transaction block.
      </>
    ),
    example: (
      <>
        <strong>Retry amplification:</strong> if <code>r = 80%</code> of attempts abort on a hot row and clients retry
        up to <code>R = 5</code> times, each caller submits{' '}
        <code>(1 − 0.8⁶) / (1 − 0.8) ≈ 3.7</code> DB executions — nearly 4× the load — while that single hot row still
        commits at most <code>1,000 / T</code> winners per second.
        <br />
        <strong>Read Committed rechecks (EvalPlanQual vs. CRDB):</strong> when a concurrent commit modifies a row
        mid-statement under RC, Postgres uses <strong>EvalPlanQual (EPQ)</strong> to re-fetch and re-evaluate just that
        locked tuple (which can miss newly-qualifying rows in complex updates/joins). CockroachDB avoids EPQ by rolling
        the individual statement back to an internal savepoint and retrying it cleanly on a fresh snapshot.
      </>
    ),
    catchAtScale: (
      <>
        Turning on <code>SERIALIZABLE</code> without a battle-tested whole-transaction retry wrapper turns transient
        contention into user-facing 500s; retrying without jittered backoff or a hot-row redesign melts database CPU
        while goodput stays pinned at one winner per window <code>T</code>.
      </>
    ),
  },
  {
    id: 'mvcc-horizon-xid',
    category: 'Retries & MVCC',
    title: 'MVCC horizon pinning, dead tuples & XID wraparound',
    subtitle: 'Readers do not block writers — they block garbage collection, until bloat or XID exhaustion halts writes',
    definition: (
      <>
        Under Multi-Version Concurrency Control (MVCC), an <code>UPDATE</code> or <code>DELETE</code> does not erase the
        old row immediately; it writes a new version tagged with transaction IDs (<code>xmin</code>/<code>xmax</code>)
        so older open snapshots can still see the previous state. Background cleanup (Postgres <code>autovacuum</code>,
        InnoDB purge) can only reclaim dead versions older than the <strong>oldest active snapshot</strong> anywhere on
        the primary (including replicas with <code>hot_standby_feedback = on</code>).
      </>
    ),
    example: (
      <>
        Open a 6-hour <code>REPEATABLE READ</code> month-end export (or leave a bug-ridden session{' '}
        <code>idle in transaction</code>, or hold a txn open across a 5-second LLM API call) while the primary runs{' '}
        <code>400 writes/s</code> across <code>200</code> hot rows. Vacuum is pinned for all 6 hours:
        <br />• <code>400 × 21,600 s = 8.64M</code> dead row versions pile up (<code>~43,200</code> dead versions per
        hot row). Every OLTP read must walk dead tuple chains, stretching simple reads from sub-millisecond to tens of
        milliseconds.
        <br />• In Postgres, transaction IDs (XIDs) are 32-bit counters (<code>~2.147B</code> usable before wraparound).
        If a pinned horizon stops <code>VACUUM FREEZE</code> from advancing <code>age(datfrozenxid)</code>, Postgres
        hits its 3M-XID safety margin and <strong>refuses all new writes</strong> to prevent silent data corruption
        (Sentry’s July 2015 outage).
      </>
    ),
    catchAtScale: (
      <>
        Long analytical reads, abandoned logical replication slots, and slow external RPC/LLM calls inside transactions
        all silently pin the MVCC horizon. Set <code>idle_in_transaction_session_timeout</code>, move exports to
        replicas without feedback (or CDC), and alert on oldest <code>backend_xmin</code> age and{' '}
        <code>age(datfrozenxid)</code> long before wraparound.
      </>
    ),
  },
];

// ===========================================================================
// §1 anomaly table

export const anomalies = [
  {
    name: 'Lost update',
    shape: 'Two txns read the same row, compute a new value in app code, and both write back; the second write silently overwrites the first',
    allowed: 'Postgres RC, Oracle RC, MySQL RR (default) (verified via Hermitage)',
    bug: 'ORM balance = balance - x; save() drops one debit with zero errors',
    fix: 'Atomic UPDATE … SET x = x - :d, SELECT … FOR UPDATE, or an optimistic version check',
  },
  {
    name: 'Read skew',
    shape: 'One txn reads two related rows at different moments (under separate per-statement snapshots) and sees a split-second state that never existed',
    allowed: 'RC everywhere',
    bug: 'Backup or financial report sees $500 missing from both accounts mid-transfer',
    fix: 'Snapshot isolation (one frozen MVCC snapshot for the whole txn)',
  },
  {
    name: 'Write skew',
    shape: 'Two txns read an overlapping set of rows, check a multi-row rule, then each updates a different row so single-row conflict checks never fire',
    allowed: 'RC and snapshot isolation (Postgres RR, Oracle SERIALIZABLE, MySQL RR) (verified via Hermitage)',
    bug: '“At least one doctor on call”: both see 2 on call and both take themselves off',
    fix: 'SSI / 2PL serializable, FOR UPDATE on the rows read, or materialize the invariant in one parent row',
  },
  {
    name: 'Phantom',
    shape: 'A txn checks a search query (e.g. count < 10) and acts on it, while a concurrent txn inserts a new matching row that didn’t exist to be locked',
    allowed: 'RC and SI; FOR UPDATE cannot lock rows that do not exist yet',
    bug: '“Max 10 projects per tenant” exceeded when two creates both count 9',
    fix: 'Materialize the conflict (parent counter row / unique constraint), range locks (InnoDB next-key), or serializable',
  },
];

export const mechanisms = [
  {
    title: 'Pessimistic (2PL, SELECT … FOR UPDATE)',
    text: 'Acquire row or range locks before modifying data and hold them until commit so conflicting transactions wait their turn. The price is blocking latency (lock-wait p99 spikes and convoys behind a hot row) plus deadlocks (especially S→X shared-lock upgrades when two readers both try to write the same row).',
  },
  {
    title: 'Optimistic (SI first-updater-wins, SSI, version columns, OCC)',
    text: 'Let concurrent transactions run without blocking reads, detect conflicting writes or read-write cycles at write/commit time, and abort the loser. Fast when contention is rare; under hot-row contention, aborts and whole-transaction retries compound into CPU-burning retry storms.',
  },
];

export const naive = [
  {
    claim: '“It’s in a transaction, so it’s safe.”',
    why: 'Under Read Committed (the default in Postgres and Oracle), BEGIN; SELECT balance; UPDATE balance = :new; COMMIT is the textbook lost-update race. A transaction guarantees all-or-nothing atomicity on crash, not isolation from another transaction reading the exact same starting value in parallel.',
  },
  {
    claim: '“Repeatable Read means the same thing everywhere.”',
    why: 'SQL level names hide radically different engine mechanics. Postgres RR is true snapshot isolation and aborts the second updater; MySQL InnoDB RR serves plain SELECTs from a snapshot but runs UPDATE against the latest committed row without aborting, so an ORM read-modify-write still loses updates (verified, Hermitage: P4 lost update not prevented at InnoDB RR); Oracle has no RR level and its “SERIALIZABLE” is actually snapshot isolation (verified, Hermitage). Jepsen also noted that Postgres RR is SI rather than the textbook locking definition, and docs historically blurred the distinction (verified).',
  },
  {
    claim: '“Snapshot isolation is serializable.”',
    why: 'Snapshot isolation stops lost updates on a single row and prevents read skew, but it allows write skew: two transactions read the same overlapping set (e.g., two active approvers), update two different rows, and both commit because first-updater-wins only checks same-row write-write collisions. Adding a version column on the row you write does not help either, because the conflict is on the other rows you read.',
  },
  {
    claim: '“SELECT … FOR UPDATE fixes races.”',
    why: 'FOR UPDATE can only lock rows that already exist in the table. In a check-then-insert phantom race (“fewer than 10 projects for tenant 9?”), there is no 10th row yet to lock, so both transactions count 9 and both insert. InnoDB’s next-key gap locks do block the competing insert under RR by locking the index range gap, but two transactions can hold the same gap lock simultaneously and deadlock when both try to insert (mechanism verified in MySQL docs).',
  },
  {
    claim: '“Just turn on SERIALIZABLE.”',
    why: 'It eliminates lost updates, write skew, and phantoms, but now every write transaction can abort with SQLSTATE 40001 and must be retried from BEGIN (verified, Postgres docs). On a hot row, abort probability approaches 1: with R retries each request costs up to R + 1 DB executions, yet the row still commits at most ~1 winner per transaction window T. Postgres SSI also produces false-positive aborts because it flags dangerous read/write dependency structures rather than checking values — and missing indexes or exceeded predicate-lock limits coarsen SIREAD locks to page or full-table level (verified, Postgres docs).',
  },
  {
    claim: '“Long read-only transactions are free under MVCC.”',
    why: 'Readers never block writers directly, but MVCC must preserve every row version modified after the oldest open snapshot began. A 6-hour month-end report or a forgotten idle-in-transaction session pins the cleanup horizon so Postgres autovacuum (or InnoDB purge) cannot reclaim dead tuples: hot rows grow long version chains that slow OLTP reads, indexes bloat, and in Postgres XID age climbs toward the ~2.1B wraparound protection threshold that halts all writes (verified, Sentry 2015).',
  },
  {
    claim: '“Retry the statement that failed.”',
    why: 'A serialization error (40001) means the transaction’s earlier reads are no longer consistent with committed state. Re-running only the final UPDATE applies an application decision calculated from stale data, quietly committing the exact bug SERIALIZABLE was meant to prevent (and Postgres rejects further statements in an aborted transaction anyway without a savepoint). Always ROLLBACK, retry the entire transaction from BEGIN, and keep external side effects (emails, webhooks, HTTP calls) outside the transaction.',
  },
];

export const tradeoffs = [
  {
    title: 'Weak isolation + targeted fixes vs. serializable everywhere',
    mid: '“Use SERIALIZABLE everywhere” or “just wrap it in a transaction”.',
    signal:
      'Inventories each business invariant and applies the cheapest safe guard per path: single-row RMW → atomic UPDATE … WHERE; multi-row check over existing rows → FOR UPDATE on the read set or a materialized conflict row; complex multi-row predicates → SERIALIZABLE only on those transactions with whole-txn retries, keeping the default level everywhere else. Knows each engine’s real default (Hermitage) and that ACIDRain found most real e-commerce exploits were scope bugs (missing transactions around check + write) rather than level bugs (verified: 17 of 22 scope-based).',
  },
  {
    title: 'Pessimistic (wait) vs. optimistic (abort) under contention',
    mid: '“Optimistic is always faster because it doesn’t lock.”',
    signal:
      'Optimistic concurrency wins when overlap p = 1 − e^(−λT/K) is small; as λT/K grows, aborts multiply DB load by 1/(1 − p) and waste CPU on rolled-back work, while pessimistic locking converts contention into bounded queueing (per-row ceiling 1/h) at the cost of tail wait latency and deadlocks. The real engineering levers are shrinking T (keep transactions short; never hold one across a network or LLM call) and growing K (eliminate single hot rows via atomic increments or sharded counters).',
  },
  {
    title: 'Snapshot consistency vs. MVCC garbage',
    mid: '“Run the 6-hour report in a REPEATABLE READ transaction so the numbers match.”',
    signal:
      'Recognizes that a long snapshot on the primary pins the vacuum/purge horizon for the entire database. Routes long exports to a read replica with hot_standby_feedback = off (accepting occasional query cancellations instead of bloating the primary), exports a snapshot for parallel short-txn paging, or feeds a warehouse via CDC. Enforces idle_in_transaction_session_timeout and statement timeouts, and alerts on age(datfrozenxid), oldest backend_xmin, and InnoDB undo history list length.',
  },
];

export const lenses = [
  {
    lens: 'FAANG',
    text: 'Serializable at scale (Spanner, CockroachDB, Postgres SSI) makes invariants safe by default and shifts the bottleneck to abort and retry rates; on a single hot row, aborts approach 100% and committed throughput collapses to ~1 winner per window T, so the real fix is data-model redesign, not a stronger isolation level.',
  },
  {
    lens: 'Data / Infra',
    text: 'Every open MVCC snapshot is a contract forcing the database to keep old row versions; a 6 h export or forgotten idle-in-transaction session pins the vacuum/purge horizon, version chains lengthen, OLTP reads degrade, and in Postgres XID age marches toward the wraparound write shutdown (Sentry 2015).',
  },
  {
    lens: 'SaaS',
    text: 'Postgres and Oracle default to Read Committed, and MySQL defaults to a Repeatable Read that still loses updates; an ORM load → mutate → save silently drops debits. Atomic UPDATE, FOR UPDATE, a version column, or targeted SERIALIZABLE with a whole-txn retry wrapper each solve it with a distinct latency/abort profile.',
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
        Identical isolation semantics to community Postgres: Read Committed by default; <code>REPEATABLE READ</code> is
        true snapshot isolation (Jepsen 2020) and enforces first-updater-wins by aborting the second concurrent updater
        with “could not serialize access due to concurrent update”; <code>SERIALIZABLE</code> adds SSI predicate
        tracking and can also abort on “read/write dependencies among transactions” <em>(verified, PG docs)</em>. Watch
        out for read replicas with <code>hot_standby_feedback = on</code> — they tell the primary not to vacuum rows the
        replica is still reading, so a long analytical query on a replica can still pin vacuum and bloat the primary{' '}
        <em>(unverified for Aurora’s storage layer; standard behaviour on RDS)</em>. Alert on{' '}
        <code>age(datfrozenxid)</code> (how close the oldest unfrozen XID is to wraparound), oldest{' '}
        <code>backend_xmin</code> (oldest open snapshot), <code>idle in transaction</code> sessions, and stalled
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
        InnoDB defaults to <code>REPEATABLE READ</code>, which is a hybrid: plain consistent <code>SELECT</code>s read
        from the transaction’s initial MVCC snapshot, whereas <code>UPDATE</code>, <code>DELETE</code>, and locking
        reads bypass the snapshot to read “the most recent committed state” while taking next-key/gap locks{' '}
        <em>(verified, MySQL 8.4 docs)</em>. Because the <code>UPDATE</code> does not abort when the row changed since
        your earlier <code>SELECT</code>, lost updates are still possible at the default level{' '}
        <em>(verified, Hermitage)</em>. MySQL’s own docs warn that mixing snapshot reads and locking writes in one
        transaction exposes two inconsistent table views and that “typically … you want SERIALIZABLE”{' '}
        <em>(verified)</em>. Many teams drop to <code>READ COMMITTED</code> to eliminate gap-lock deadlocks; that
        reduces lock contention but keeps ORM lost updates possible. Aurora replicas’ isolation options differ from the
        writer <em>(unverified)</em>.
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
        No multi-round-trip interactive transactions: your entire read/condition set and write set travel in a single API
        call, collapsing the conflict window <code>T</code> down to request execution latency. Single-item lost updates
        are prevented with a <code>ConditionExpression</code> checking a version attribute (optimistic CAS) or an atomic{' '}
        <code>UpdateExpression</code> (<code>ADD</code> / <code>SET x = x + :d</code>). Conflicting multi-item
        transactions are cancelled immediately with <code>TransactionCanceledException</code> rather than queued{' '}
        <em>(unverified details and limits)</em>. A single hot item still caps at one partition’s write ceiling (M01,
        not re-matrixed). Note that “Default blocks lost update: yes” holds only when you pass a condition expression or
        atomic update.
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
        Defaults differ from on-prem SQL Server: <code>READ_COMMITTED_SNAPSHOT</code> (RCSI) is enabled by default, so
        Read Committed reads MVCC row versions stored in <code>tempdb</code> instead of taking blocking shared locks{' '}
        <em>(unverified; boxed SQL Server defaults to locking RC per Hermitage)</em>. <code>SNAPSHOT</code> isolation
        blocks lost updates by throwing update-conflict error <code>3960</code> on same-row collisions, but still allows
        write skew; <code>SERIALIZABLE</code> enforces true serializability with key-range locks, trading write skew for
        lock waits and <code>1205</code> deadlocks under contention <em>(Hermitage verified for SQL Server)</em>. In the
        matrix, “Strongest blocks write skew = yes” applies to <code>SERIALIZABLE</code> (not <code>SNAPSHOT</code>).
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
        Standard PostgreSQL isolation semantics; server parameters such as{' '}
        <code>idle_in_transaction_session_timeout</code> (auto-killing forgotten open transactions),{' '}
        <code>max_pred_locks_per_transaction</code> (SSI predicate-lock memory budget), and autovacuum thresholds are
        configurable <em>(unverified exact list)</em>. Follow the same SSI tuning playbook: mark read-only transactions{' '}
        <code>READ ONLY</code>, ensure indexes cover <code>WHERE</code> predicates so sequential scans don’t escalate to
        table-wide SIREAD locks, and raise predicate-lock limits if lock promotion drives false-positive aborts{' '}
        <em>(verified, PG docs)</em>.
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
        Concurrency control is optimistic per item using the server-maintained <code>_etag</code> version token sent in
        an <code>If-Match</code> header; if another writer modified the item, Cosmos returns <code>HTTP 412</code> so
        the client re-reads and retries. Without <code>If-Match</code>, two concurrent read-modify-writes silently lose
        updates just like Read Committed. Multi-item atomic batches and stored procedures are scoped strictly to a
        single logical partition <em>(unverified limits)</em>, so invariants spanning partitions must be materialized into
        one item or moved to a transactional relational/distributed SQL store. “Default blocks lost update: yes”
        requires sending the ETag.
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
        Read-write transactions default to serializable with external consistency. Reads inside a read-write transaction
        take pessimistic locks using <strong>wound-wait</strong> deadlock prevention (an older transaction aborts, or
        “wounds”, a younger conflicting transaction instead of waiting for a cycle). Contention surfaces as{' '}
        <code>ABORTED</code>, and Spanner client libraries automatically re-execute the entire transaction callback from
        the start — meaning any non-idempotent side effect placed inside the callback will fire multiple times{' '}
        <em>(unverified mechanism names)</em>. Always use read-only or bounded-staleness reads for analytics so they run
        as lock-free MVCC snapshots. Newer releases add a <code>REPEATABLE READ</code> option to reduce abort rates{' '}
        <em>(unverified)</em>.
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
        PostgreSQL-compatible isolation semantics. Because AlloyDB bundles an inline columnar engine for HTAP analytics,
        teams are often tempted to run long analytical reports directly on the primary — which reproduces the
        pinned-MVCC-horizon preset and holds back vacuum across OLTP tables <em>(unverified framing)</em>. Route long
        reads to read pool instances instead.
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
        Server SDKs acquire pessimistic locks on read documents to guarantee serializability, while mobile/web SDKs run
        optimistically and retry on conflict because flaky clients cannot safely hold server locks; transactions enforce
        hard wall-clock and document-count caps <em>(all unverified)</em>. Every read inside a Firestore transaction
        must execute before any write, and client callbacks must stay idempotent because SDKs automatically replay the
        whole function on contention. “Default blocks lost update: yes” applies inside a transaction.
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
        <code>SERIALIZABLE</code> is the default; <code>READ COMMITTED</code> launched in 23.2 behind{' '}
        <code>sql.txn.read_committed_isolation.enabled</code> and runs as RC by default when requested from 24.1{' '}
        <em>(verified)</em>. Under RC, CockroachDB intentionally avoids Postgres’s <code>EvalPlanQual</code> tuple
        recheck (which only re-evaluates the single locked row and can miss newly-matching rows): instead, when a
        statement hits a newer committed version, CockroachDB rolls that statement back to an internal savepoint and
        re-runs it on a fresh snapshot <em>(verified, Erickson 2024)</em>. Serializable workloads still require a
        whole-transaction client retry loop on <code>SQLSTATE 40001</code>.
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
        First production SSI engine (since 9.1): <code>SERIALIZABLE READ ONLY DEFERRABLE</code> transactions wait briefly
        for a guaranteed-safe snapshot and then finish with zero risk of <code>40001</code> aborts{' '}
        <em>(verified, PG docs; Ports &amp; Grittner)</em>. Jepsen 2020 caught <code>G2-item</code> (write skew) under{' '}
        <code>SERIALIZABLE</code> caused by an SSI conflict-tracking bug present since 9.5 and patched in the August
        2020 minor releases <em>(verified)</em>. If a pinned horizon or slow autovacuum lets XID age approach the{' '}
        <code>2^31</code> wraparound limit, Postgres refuses all new writes until vacuum freezes old tuples{' '}
        <em>(verified, Sentry)</em>.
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
        Defaults to <code>REPEATABLE READ</code> (where plain reads use a snapshot, updates use current state, and lost
        updates are <em>not</em> prevented — <em>verified, Hermitage</em>). Raising to <code>SERIALIZABLE</code>{' '}
        silently converts every plain <code>SELECT</code> into a locking <code>SELECT … FOR SHARE</code> when autocommit
        is off <em>(verified)</em>, turning read-write overlap into 2PL blocking and S→X deadlocks. Deadlock detection
        runs immediately by default; otherwise waits time out at <code>innodb_lock_wait_timeout</code> (50 s){' '}
        <em>(unverified default)</em>. A long consistent read pins InnoDB’s purge thread, growing the undo history list
        and slowing every concurrent reader that traverses old undo records.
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
        Defaults to Read Committed; Oracle’s <code>SERIALIZABLE</code> level is actually Snapshot Isolation — it blocks
        lost updates via first-updater-wins (<code>ORA-08177</code>) but still allows multi-row write skew{' '}
        <em>(verified, Hermitage)</em>. Rather than letting a long-running query pin undo cleanup forever and bloat OLTP
        tables like Postgres, Oracle overwrites old undo segments once undo retention fills and aborts the long reader
        with <code>ORA-01555: snapshot too old</code> <em>(unverified framing)</em> — trading table bloat for failed long
        reports.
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
    text: 'Agent workflows that run BEGIN → read state → call an LLM (2–20 s) → write → COMMIT stretch the read-to-write window T by 100–1000×. Under FOR UPDATE, lock queues saturate immediately; under SSI, abort rates approach 100%; and every stalled transaction pins the MVCC vacuum horizon. Always read and close the transaction first, call the model outside any DB transaction, then commit the result with an optimistic version check or atomic UPDATE (try setting T = 5,000 ms in the simulator).',
  },
  {
    concept: 'Token budgets, GPU quotas and credits are hot counters',
    text: 'Tracking per-tenant token spend with an ORM read-modify-write loses updates exactly like the counter workload — and parallel agent tool calls create the exact “burst of concurrent requests” pattern ACIDRain exploited on e-commerce sites. Use a single atomic statement (UPDATE … SET remaining = remaining - :n WHERE remaining >= :n) or a reserve-then-settle pattern.',
  },
  {
    concept: 'Multi-agent tools mutating shared state',
    text: 'Two parallel agents running “check if support ticket is unassigned, then assign it to myself” is a classic write-skew / phantom race. Enforce exclusivity in the database via a conditional UPDATE (WHERE assignee IS NULL), optimistic version column, or unique constraint rather than a check-then-act tool call.',
  },
  {
    concept: 'Feature stores and eval-result tables',
    text: 'Parallel feature-ingestion pipelines upserting into the same entity row need atomic or versioned writes so slower workers don’t overwrite fresher features. Meanwhile, an evaluation dashboard querying multiple tables across a long run needs a single snapshot (to avoid read skew across metrics), executed on a read replica so it doesn’t pin vacuum on the primary.',
  },
  {
    concept: 'Re-embedding a corpus inside one snapshot',
    text: 'Opening a single 12-hour REPEATABLE READ transaction to scan and re-embed millions of documents reproduces the “forgotten idle-in-transaction” preset, piling up dead tuples on active OLTP tables. Instead, paginate by primary key in short transactions, export a snapshot for parallel short readers, or stream changes via CDC.',
  },
  {
    concept: 'Vector metadata consistency',
    text: 'Updating pgvector embeddings and their relational metadata inside one Postgres transaction inherits standard single-database isolation guarantees. Keeping embeddings in a separate vector database alongside SQL metadata is a cross-store dual-write problem (covered in M17), not an isolation-level toggle.',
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
        Postgres defaults to Read Committed. Wrapping an ORM load-and-save in a transaction makes the commit{' '}
        <em>atomic</em> (all-or-nothing on crash), not <em>isolated</em> from a parallel request: two approvals for the
        same team both load <code>remaining = 1,000</code>, subtract <code>600</code> and <code>700</code> in app code,
        both pass the <code>≥ 0</code> check, and the second save writes <code>300</code> over the first’s{' '}
        <code>400</code>. One expense disappears from the running balance and the team overspends by <code>300</code> —
        the exact bug this RFC is supposed to eliminate. At month end, when managers batch-approve, approvals for one
        team easily land within the same 50 ms: at 20 approvals/s on a team,{' '}
        <code>p = 1 − e^(−20·0.05) ≈ 63%</code> collide, and nothing logs an error.
      </>
    ),
    fix: (
      <>
        Move the check and decrement into one atomic SQL statement:{' '}
        <code>
          UPDATE budgets SET remaining = remaining - :amt WHERE team_id = :t AND remaining &gt;= :amt RETURNING remaining
        </code>{' '}
        and reject the expense if 0 rows are returned. If complex app logic must sit between read and write, lock the
        row with <code>SELECT … FOR UPDATE</code> (keeping the transaction short with zero external RPCs inside) or add
        an optimistic <code>version</code> column and <code>UPDATE … WHERE version = :v</code> with a retry loop. Pair
        this with a scheduled reconciliation check comparing <code>SUM(expenses)</code> against{' '}
        <code>budget.remaining</code>.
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
        Snapshot isolation (Postgres <code>REPEATABLE READ</code>) prevents lost updates only when two transactions
        update the <em>exact same row</em> (first-updater-wins). Here, two approvers concurrently deactivate{' '}
        <em>two different rows</em> (their own): both transactions count <code>2</code> active approvers in their frozen
        snapshots, both flip their own row to <code>inactive</code>, and both commit cleanly. The team ends up with zero
        active approvers, locking out future approvals (or triggering an unsafe auto-approve fallback). This is classic
        multi-row <strong>write skew</strong>, which Postgres <code>REPEATABLE READ</code> allows by design (Kleppmann’s
        Hermitage tests mark <code>G2-item</code> — anti-dependency cycles across two rows — as not prevented).
      </>
    ),
    fix: (
      <>
        Pick one of three sound fixes: (1) run this endpoint at <code>SERIALIZABLE</code> with a whole-transaction retry
        loop on <code>40001</code> so SSI detects the read-write cycle and aborts one caller; (2) lock the entire read
        set with <code>SELECT … FROM approvers WHERE team_id = :t AND active FOR UPDATE</code> so the second caller
        blocks and re-checks; or (3) <strong>materialize the conflict</strong> onto the parent <code>teams</code> row by
        maintaining an <code>active_approvers</code> count and running{' '}
        <code>UPDATE teams SET active_approvers = active_approvers - 1 WHERE id = :t AND active_approvers &gt; 1</code>{' '}
        in the same transaction. A version column on each approver row won’t help because each txn modifies a different
        row.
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
        A <code>SQLSTATE 40001</code> serialization error under <code>SERIALIZABLE</code> means Postgres could not place
        this transaction in any valid serial order <em>given everything it already read</em>. Re-executing only the
        failing <code>UPDATE</code> keeps the stale values loaded by earlier <code>SELECT</code>s, so the job writes a
        decision computed from an invalidated snapshot — quietly committing the exact anomaly <code>SERIALIZABLE</code>{' '}
        exists to stop. Worse, in Postgres an unhandled error puts the current transaction into an aborted state where
        every subsequent statement fails immediately unless rolled back to a savepoint, so “re-execute the statement
        three times” just logs three errors in a row.
      </>
    ),
    fix: (
      <>
        Wrap the entire unit of work in a whole-transaction retry helper: catch <code>40001</code>, issue{' '}
        <code>ROLLBACK</code>, wait with jittered exponential backoff, and restart from <code>BEGIN</code> so every{' '}
        <code>SELECT</code> runs against a fresh snapshot. Keep external side effects (emails, webhooks, HTTP calls)
        outside the transaction or trigger them only after commit, and emit a <code>serialization_failures_total</code>{' '}
        metric per endpoint so rising contention is visible before retries exhaust.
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
        Holding a <code>REPEATABLE READ</code> transaction open on the primary for six hours pins Postgres’s global
        snapshot horizon (<code>backend_xmin</code>) for the entire export. Autovacuum cannot remove any row version
        created after the export started — right at month end, when <code>budgets</code> is updated most heavily. At 400
        updates/s that traps ≈ <code>8.6M</code> dead tuples across a few thousand hot budget rows, forcing OLTP reads
        to walk bloated version chains and bloating indexes. It also prevents <code>VACUUM FREEZE</code> from advancing
        transaction-ID age — combined with other long sessions, that is the exact path to Sentry’s 2015 XID-wraparound
        write outage. And if the connection drops at hour five, the export has to restart from scratch.
      </>
    ),
    fix: (
      <>
        Move the export off the primary: run it on a read replica with <code>hot_standby_feedback = off</code> (so the
        replica never pins vacuum on the primary, accepting occasional query cancellations or tuning a dedicated
        reporting replica with a generous <code>max_standby_streaming_delay</code>), stream changes continuously to the
        warehouse via CDC, or use <code>pg_export_snapshot</code> with parallel workers paging by primary key in shorter
        batches. On the primary, enforce <code>idle_in_transaction_session_timeout</code> and a role-level statement
        timeout, and alert on oldest <code>backend_xmin</code> age and <code>age(datfrozenxid)</code>.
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
        Overlap: mean concurrent arrivals on the same row during <code>T</code> is{' '}
        <code>m = 400 × 0.040 / 200 = 0.08</code>; overlap probability{' '}
        <code>p = 1 − e^(−0.08) = 0.0769 ≈ 7.7%</code>. Small enough that optimistic guards (version check or
        SERIALIZABLE) only retry ≈ 8% of approvals (amplification <code>1/(1 − p) ≈ 1.08×</code>) — totally fine.
      </li>
      <li>
        Lost updates: <code>400 × 0.0769 ≈ 30.8/s</code>; multiplied by <code>86,400 s/day ≈ 2.66M/day</code>. Real
        month-end peaks last hours, not 24 h, but the takeaway is clear: even a “modest” 7.7% overlap silently drops
        tens of updates every second with zero error logs.
      </li>
      <li>
        Single row: locking one row for <code>40 ms</code> caps serial execution at{' '}
        <code>1,000 ms ÷ 40 ms = 25 commits/s</code>. Offering <code>400/s</code> gives utilization{' '}
        <code>ρ = 16</code>: lock queues never drain, and under SSI aborts approach 100% while still only ~25
        commits/s win. Switching to an atomic <code>UPDATE … SET remaining = remaining − :amt</code> shrinks the row
        lock to ≈ <code>1 ms</code> (≈ <code>1,000/s</code> ceiling). The fix is data-model design (per-team rows or
        atomic statements), not toggling isolation levels.
      </li>
      <li>
        Dead versions: <code>400 writes/s × 21,600 s = 8.64M</code> dead tuples pinned behind the export’s snapshot;
        spread across <code>200</code> hot rows that is <code>43,200</code> dead versions per row to skip on reads
        (Postgres Heap-Only Tuple / HOT page-level pruning cannot reclaim them while the snapshot stays open).
      </li>
      <li>
        Wraparound: <code>(2,147,483,648 − 200,000,000) ÷ 400 ≈ 4.87M s ≈ 56 days</code>. A single 6 h export won’t
        trigger wraparound by itself, but a forgotten <code>idle in transaction</code> session or abandoned logical
        replication slot left for weeks will — and at <code>5,000 writes/s</code> that same 1.95B XID budget runs out in
        just ≈ <code>4.5 days</code>.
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
        midLevel: '“A bug in the balance calculation or rounding logic.”',
        signal:
          'Postgres default Read Committed + ORM load → mutate in app → save is a classic lost-update race; promotions spike concurrency per wallet (λ/K), pushing overlap probability p = 1 − e^(−λT/K) up while committing zero errors.',
        redFlag: '“Add a cache lock in Redis.”',
      },
      {
        criterion: 'Fix options with costs',
        signal:
          'Single-statement atomic UPDATE … SET balance = balance + :d WHERE id = :id AND balance + :d >= 0 (lowest latency, ~1 ms row lock); SELECT … FOR UPDATE if complex app logic must sit between read and write (adds lock-wait queueing over T); optimistic version column + retry (lock-free, degrades on hot wallets); SERIALIZABLE + whole-txn retry only when invariants span multiple rows.',
      },
      {
        criterion: 'Ledger design',
        signal:
          'Treat an append-only ledger as source of truth — update the balance row atomically inside the same database transaction as the ledger entry insert (or derive balances from the ledger), and run a scheduled reconciliation check.',
      },
      {
        criterion: 'Proof',
        signal:
          'Write a deterministic concurrency test firing N parallel debits against one wallet that reproduces drift before the fix and holds exact balance after; track reconciliation discrepancy count dropping to zero in production.',
      },
      {
        criterion: 'Engine awareness',
        signal:
          'Notes that switching to MySQL’s default REPEATABLE READ would NOT prevent this lost update either (Hermitage: InnoDB UPDATE reads latest state without aborting), whereas Postgres REPEATABLE READ (= SI) would abort the loser with 40001 instead of silently losing the update.',
      },
    ],
    modelAnswer:
      'This is a silent lost update under Postgres’s default Read Committed: two promo requests load the same balance via the ORM, compute new values in memory, and the second save overwrites the first with no error. Replace wallet.balance -= x; wallet.save() with a single conditional atomic UPDATE wallets SET balance = balance - :amt WHERE id = :id AND balance >= :amt RETURNING balance, insert the append-only ledger row in the same short transaction, add a 50-way parallel debit test in CI to prove zero drift, and run a daily SUM(ledger) = balance reconciliation alarm.',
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
        signal:
          'Globally eliminates lost updates, write skew, and phantoms without needing per-endpoint concurrency reasoning; under Postgres SSI, readers still never block writers.',
      },
      {
        criterion: 'What it costs',
        midLevel: '“It’s slower” without explaining the mechanism.',
        signal:
          'Every write path can now fail with SQLSTATE 40001 and requires a whole-transaction retry wrapper (incompatible with naive ORM calls and external side effects inside transactions); hot org rows hit abort rates p = 1 − e^(−λT/K) → 1, collapsing throughput to ~1 winner per window T while retries amplify DB CPU; missing indexes or lock promotion cause table-wide SIREAD false-positive aborts and extra predicate-lock memory.',
        redFlag: '“It doesn’t matter, Postgres handles serializable retries transparently.”',
      },
      {
        criterion: 'Targeted alternative',
        signal:
          'Audit invariants and use the cheapest safe guard per path: atomic UPDATEs and DB constraints for single-row counters/uniqueness; targeted SERIALIZABLE + retry wrapper only on multi-row invariant endpoints; READ ONLY DEFERRABLE for serializable reports.',
      },
      {
        criterion: 'Rollout',
        signal:
          'Ship a standardized whole-txn retry library with jittered backoff first, instrument serialization_failures_total per endpoint, canary on the single service that had write skew, redesign hot org rows (atomic increments or sharded counters), and verify abort rate + p99 before broadening scope.',
      },
      {
        criterion: 'Long txns',
        signal:
          '30 s admin reports running at SERIALIZABLE widen SSI conflict tracking windows and trigger false aborts; offload them to a read replica or mark them SERIALIZABLE READ ONLY DEFERRABLE.',
      },
    ],
    modelAnswer:
      'Push back against flipping the global default overnight and propose a staged, targeted rollout. Global SERIALIZABLE forces every ORM write path in the product to handle SQLSTATE 40001 with whole-transaction retries and zero in-txn side effects; on hot org rows, aborts approach 100% and throughput collapses to ~1,000/T commits/s while retries burn DB CPU, and 30 s admin reports widen SSI conflict windows. Instead: keep Read Committed as default, protect single-row counters with atomic UPDATEs, enable SERIALIZABLE + a jittered whole-txn retry wrapper specifically on multi-row invariant endpoints (starting with the write-skew service), move 30 s reports to a replica (or READ ONLY DEFERRABLE), and monitor serialization_failures_total per endpoint.',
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
        midLevel: '“We ran out of IOPS and need a bigger database instance.”',
        signal:
          'An old MVCC snapshot (a forgotten idle-in-transaction session, abandoned logical replication slot, orphan prepared transaction, or replica with hot_standby_feedback = on) pinned the xmin horizon. Autovacuum could not reclaim dead tuples (causing table bloat and 15× slower reads walking version chains) nor freeze old XIDs, marching toward the 2^31 wraparound safety stop.',
        redFlag: '“Disable autovacuum to reduce I/O load.”',
      },
      {
        criterion: 'Investigation',
        signal:
          'Check pg_stat_activity for oldest backend_xmin and state = idle in transaction, inspect pg_replication_slots (xmin / catalog_xmin) and pg_prepared_xacts, check age(datfrozenxid) per database and age(relfrozenxid) per table, and inspect autovacuum logs.',
      },
      {
        criterion: 'Recovery',
        signal:
          'Terminate the pinning session or drop the abandoned slot/prepared txn first so the horizon can advance; run targeted VACUUM FREEZE prioritizing tables with the highest age(relfrozenxid); know that once writes are refused you may need single-user mode (or Postgres autovacuum failsafe) and accept hours of recovery time (in Sentry’s 2015 outage, truncating a non-critical hot table was the fastest escape).',
      },
      {
        criterion: 'Guardrails',
        signal:
          'Set idle_in_transaction_session_timeout and per-role statement timeouts, alert on oldest backend_xmin age and age(datfrozenxid) well before 200M+, monitor inactive replication slots (and set max_slot_wal_keep_size), tune autovacuum cost limits to match write rate, and run long reports on replicas with hot_standby_feedback = off.',
      },
      {
        criterion: 'Numbers',
        signal:
          'At 5,000 write txns/s, Postgres consumes ≈ 432M XIDs/day (5,000 × 86,400), exhausting the ~2.14B wraparound budget in ~5 days once freezing is pinned.',
      },
    ],
    modelAnswer:
      'At 5k write txns/s, Postgres burns ~432M XIDs/day — exhausting the ~2.14B wraparound budget in ~5 days once a pinned snapshot stops VACUUM FREEZE (the exact pattern behind Sentry’s 2015 outage). Investigate by querying pg_stat_activity (oldest backend_xmin, idle in transaction), pg_replication_slots, pg_prepared_xacts, and age(relfrozenxid). Recover by terminating the blocking session/slot, then running targeted VACUUM FREEZE on the oldest tables (using single-user mode if writes are already refused, or truncating disposable high-churn tables if uptime is critical). Prevent recurrence with idle_in_transaction_session_timeout, replica reporting without hot_standby_feedback, tuned autovacuum capacity, and early alerts on xmin/XID age.',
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
      explanation:
        'True: under Read Committed, each statement gets a fresh snapshot, but the app already computed :value_read - 10 from the earlier stale SELECT, so the second UPDATE silently overwrites the first.',
    },
    {
      id: 'mysql-rr',
      text: 'On MySQL InnoDB (Repeatable Read), the second transaction is aborted, so no update is lost.',
      explanation:
        'False: InnoDB’s plain SELECT uses a snapshot, but its UPDATE reads the latest committed row and overwrites it without aborting (Hermitage confirms lost updates are not prevented at InnoDB RR).',
    },
    {
      id: 'pg-rr-abort',
      text: 'On PostgreSQL at REPEATABLE READ, the second updater fails with a serialization error and must retry the whole transaction.',
      correct: true,
      explanation:
        'True: Postgres REPEATABLE READ is true Snapshot Isolation with first-updater-wins — the second concurrent updater aborts with SQLSTATE 40001 and must rollback and retry from BEGIN.',
    },
    {
      id: 'oracle-ser',
      text: 'On Oracle at SERIALIZABLE, write skew (two txns writing different rows after reading the same set) is prevented.',
      explanation:
        'False: Oracle’s “SERIALIZABLE” is actually Snapshot Isolation (Hermitage). It prevents single-row lost updates (ORA-08177) but still allows multi-row write skew.',
    },
    {
      id: 'atomic-all',
      text: 'Rewriting the statement as UPDATE … SET balance = balance - 10 prevents the lost update at Read Committed on all three engines.',
      correct: true,
      explanation:
        'True: computing balance - 10 inside a single UPDATE performs the read and write atomically under the database’s exclusive row lock, eliminating the stale app-code window.',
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
