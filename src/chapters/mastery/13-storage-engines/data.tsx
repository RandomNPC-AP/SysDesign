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

export const coreProblem: string[] = [
  'Every storage engine trades three costs against each other: read amplification (I/Os or entries touched per logical read), write amplification (bytes written to the device per byte the application wrote) and space amplification (bytes on disk per byte of live data). You can minimise two at the expense of the third (the RUM conjecture, Petrov Ch 7). B-trees and LSM-trees pick different corners.',
  'Durability is the same on both: a commit is durable when its WAL record is fsynced. Every engine lets you trade that: fsync per commit, group commit (one fsync for many commits), async commit (lose the last few hundred ms on a crash), or no fsync (lose data and risk corruption).',
];

export interface CompareRow {
  aspect: string;
  btree: string;
  lsm: string;
}
export const compare: CompareRow[] = [
  {
    aspect: 'Write path',
    btree: 'WAL append, then modify the page in place in the buffer pool; the dirty page is flushed later (checkpoint).',
    lsm: 'WAL append, insert into the memtable; flush an immutable sorted file (SSTable); merge files in the background (compaction).',
  },
  {
    aspect: 'Write amplification',
    btree: 'Page size ÷ row size per dirtied page (8–16 KB for a 200 B row), × 2 with doublewrite / full-page images, × (1 + indexes touched).',
    lsm: '≈ 2 + L·(T+1)/2 leveled, ≈ 2 + L tiered (L = levels, T = size ratio). Indicative model.',
  },
  {
    aspect: 'Read path',
    btree: 'Root to leaf, usually 1 I/O for a cold leaf; one place to look.',
    lsm: 'Memtable, then every L0 file, then one file per level; Bloom filters skip most files.',
  },
  {
    aspect: 'Space',
    btree: 'Fragmentation, fixed page sizes, fill factor below 100%, dead tuples until vacuum.',
    lsm: 'Obsolete versions and tombstones until compacted; ~1.1× leveled, up to 2× tiered during a full compaction (verified: RocksDB wiki).',
  },
  {
    aspect: 'When background work falls behind',
    btree: 'Checkpoint cannot finish: backends evict dirty pages themselves, WAL grows, p99 spikes.',
    lsm: 'Compaction debt grows L0 file count: a write stall (slowdown, then stop), and read amplification climbs.',
  },
];

export const lenses = [
  {
    lens: 'FAANG',
    text: 'Meta moved its user database from compressed InnoDB to MyRocks and used about 50% less storage: an LSM has no fixed-size compressed pages and writes far less. The price is compaction CPU, slower range reads and a smaller feature set (no gap locks, no online DDL at the time) (verified, Meta 2016).',
  },
  {
    lens: 'Data / Infra',
    text: 'An LSM’s write is cheap now and expensive later. When compaction falls behind ingest, L0 files pile up, read amplification climbs and the engine stalls writes; CockroachDB throttles admission at read amplification 20 because overload once pushed it to 1,000 (verified). Tombstone-heavy scans and the leveled-vs-tiered choice set SSD wear.',
  },
  {
    lens: 'SaaS',
    text: 'Postgres is a heap plus B-tree indexes plus WAL. An update that changes an indexed column rewrites every index (Uber 2016), the first change to a page after each checkpoint writes the whole page to WAL (full_page_writes), and commit latency is an fsync. Checkpoint spikes, HOT-defeating indexes and fsync policy are your actual storage-engine problems.',
  },
];

export const naive = [
  {
    claim: '“LSMs are write-optimised, so they are free to write to.”',
    why: 'The foreground write is a memtable insert; the real cost (each byte rewritten ~T/2 times per level) is deferred to compaction. If compaction I/O is throttled below ingest × (WA − 2), debt accumulates linearly and the engine eventually stops accepting writes. The sustainable write rate is set by the compaction budget, not by how fast the memtable accepts inserts.',
  },
  {
    claim: '“Raise the L0 stop trigger and stalls go away.”',
    why: 'Stalls are backpressure. Removing them converts a visible pause into an unbounded L0: every point read checks every overlapping L0 file, every scan merges them, and the backlog to recover is larger. CockroachDB saw read amplification of 1,000 in overload before adding admission control (verified, Cockroach Labs 2022).',
  },
  {
    claim: '“Deletes free space and make reads faster.”',
    why: 'A delete in an LSM adds a tombstone. Until compaction pushes it to the bottom level and drops it, every scan over that range reads and discards it. A range with one live row and millions of tombstones can take seconds to read (Discord’s 20 s channel load) (verified).',
  },
  {
    claim: '“B-trees update in place, so an update writes one row.”',
    why: 'It dirties at least one 8–16 KB page, and the first change after each checkpoint also writes the whole page to WAL (full_page_writes is on by default) (verified, PG docs). In Postgres an update that changes an indexed column, or finds no room on its page, is not HOT: it writes a new tuple and a new entry in every index (Uber’s “four physical writes to change one birth year”) (verified).',
  },
  {
    claim: '“More frequent checkpoints make recovery faster at no cost.”',
    why: 'Recovery replays WAL since the last checkpoint, so shorter intervals do shorten it, but each checkpoint restarts full-page-image logging, so WAL volume and I/O go up (verified, PG docs). Too small a max_wal_size forces checkpoints far more often than checkpoint_timeout.',
  },
  {
    claim: '“fsync is a disk write; disks are fast.”',
    why: 'On network block storage an fsync is a round trip of hundreds of µs to milliseconds (unverified, indicative). A writer that fsyncs each commit under a lock caps at 1000 / fsync_ms commits/s regardless of CPU. Group commit removes that ceiling; async commit and no-fsync trade it for data loss.',
  },
  {
    claim: '“Bloom filters fix LSM reads.”',
    why: 'They make point lookups that miss a file nearly free (10 bits/key gives ~1% false positives) (verified, RocksDB tuning guide). They do nothing for range scans, which must merge every sorted run that overlaps the range.',
  },
];

export const tradeoffs = [
  {
    title: 'LSM vs B-tree for this workload',
    mid: '“LSM for writes, B-tree for reads.”',
    signal:
      'Quantifies all three amplifications for the actual mix (update vs insert, key locality, value size, point vs range reads, delete rate). Notes that a B-tree with a hot working set amortises page writes across many updates while a uniformly random update workload pays a page per row, that LSMs compress better (MyRocks ~50% smaller than compressed InnoDB) and wear flash less, and that LSMs need a compaction budget and stall monitoring as part of capacity planning.',
  },
  {
    title: 'Leveled vs tiered (size-tiered / universal) compaction',
    mid: '“Leveled is the default.”',
    signal:
      'Leveled = low read and space amplification, high write amplification (often above 10; verified, RocksDB wiki). Tiered = low write amplification, more sorted runs to read, and up to 2× space during a large compaction. Picks tiered for write-heavy, append-mostly, rarely-read data (logs, time series with TTL) and leveled for read-heavy or update-heavy keyspaces; knows time-window compaction exists for TTL data.',
  },
  {
    title: 'Durability vs commit latency (fsync policy and checkpoints)',
    mid: '“Turn off fsync for speed” or “always fsync.”',
    signal:
      'Group commit first (throughput without loss). Async commit only where losing the last ~second of acknowledged writes is acceptable and documented. Never fsync = off on data you can’t rebuild (an OS crash gives torn or corrupt pages, not just lost commits). Sizes checkpoint_timeout and max_wal_size against both WAL volume (full-page images) and the recovery-time objective.',
  },
];

// ===========================================================================
// §3 matrix

export const criteria: TradeoffCriterion[] = [
  { key: 'family', label: 'Engine family', description: 'B-tree, LSM, log-structured storage service' },
  { key: 'background', label: 'Background work', description: 'Compaction, checkpoint, vacuum, page cleaning' },
  { key: 'writeAmp', label: 'Write efficiency', kind: 'rating', description: '5 = lowest write amplification for random updates' },
  { key: 'readAmp', label: 'Read efficiency', kind: 'rating', description: '5 = fewest I/Os per point read / scan' },
  { key: 'spaceAmp', label: 'Space efficiency', kind: 'rating', description: '5 = smallest footprint per live byte' },
  { key: 'behind', label: 'When background falls behind', description: 'Stall, throttle, bloat, p99 spikes' },
  { key: 'knobs', label: 'What you can tune', description: 'Exposed storage knobs' },
  { key: 'ops', label: 'Ease of running', kind: 'rating', description: '5 = nothing to tune' },
];

const MDB = 'Managed database (storage layer)';
const EMB = 'Embedded engine';
const WIDE = 'Wide-column / KV server';
const REL = 'Relational engine (self-run)';

export const options: TradeoffOption[] = [
  {
    id: 'aurora',
    name: 'Aurora (MySQL / PostgreSQL)',
    provider: 'aws',
    category: MDB,
    values: {
      family: 'B-tree compute; log-structured storage service (unverified)',
      background: 'Storage nodes apply redo; no checkpoint writes from compute (unverified)',
      writeAmp: 4,
      readAmp: 3,
      spaceAmp: 3,
      behind: 'Storage I/O billed/throttled; compute buffer pool misses',
      knobs: 'Instance size; I/O-Optimized vs Standard (unverified)',
      ops: 5,
    },
    notes: (
      <>
        Compute instances ship redo records to a distributed storage layer that materialises pages, so the compute node does not
        write dirty pages or full-page images; checkpoint spikes largely disappear from the client’s view{' '}
        <em>(unverified, from Aurora papers; not read this session)</em>. You still pay for I/O on the Standard configuration and
        for buffer-pool misses <em>(unverified)</em>. Engine-level traps that remain: non-HOT updates still write every index
        (Postgres-compatible), and long commit latency is a cross-AZ quorum write rather than a local fsync.
      </>
    ),
  },
  {
    id: 'dynamodb',
    name: 'DynamoDB',
    provider: 'aws',
    category: MDB,
    values: {
      family: 'B-tree per partition + replicated log (unverified)',
      background: 'Hidden',
      writeAmp: 3,
      readAmp: 4,
      spaceAmp: 3,
      behind: 'Hidden behind partition throughput limits (M01)',
      knobs: 'None',
      ops: 5,
    },
    notes: (
      <>
        No storage knobs. The ATC 2022 paper (M01 reading) describes per-partition replicas with a write-ahead log and B-tree{' '}
        <em>(unverified detail, recall)</em>. The engine choice is invisible; what leaks through is item size (WCU per 1 KB) and
        partition throughput, not compaction.
      </>
    ),
  },
  {
    id: 'rds-pg',
    name: 'RDS / Azure / Cloud SQL for PostgreSQL',
    provider: 'aws',
    category: REL,
    values: {
      family: 'Heap + B-tree indexes + WAL (verified, PG docs)',
      background: 'Checkpointer, bgwriter, autovacuum',
      writeAmp: 2,
      readAmp: 4,
      spaceAmp: 3,
      behind: 'Checkpoint spikes, WAL growth, bloat',
      knobs: 'checkpoint_timeout, max_wal_size, fillfactor, autovacuum (verified names)',
      ops: 3,
    },
    notes: (
      <>
        Same engine as the SaaS lens; this row covers RDS, Azure Database for PostgreSQL and Cloud SQL. Defaults{' '}
        <code>checkpoint_timeout = 5 min</code>, <code>max_wal_size = 1 GB</code>, <code>checkpoint_completion_target = 0.9</code>,{' '}
        <code>full_page_writes = on</code> <em>(verified, PG docs)</em>; managed services often raise <code>max_wal_size</code>{' '}
        <em>(unverified per provider)</em>. “Checkpoints are occurring too frequently” in the log means WAL-forced checkpoints{' '}
        <em>(verified, checkpoint_warning)</em>. Lower <code>fillfactor</code> on update-heavy tables and avoid indexing
        frequently updated columns to keep updates HOT.
      </>
    ),
  },
  {
    id: 'cosmos',
    name: 'Cosmos DB',
    provider: 'azure',
    category: MDB,
    values: {
      family: 'Latch-free Bw-tree on log-structured store (unverified)',
      background: 'Hidden',
      writeAmp: 4,
      readAmp: 4,
      spaceAmp: 3,
      behind: 'RU throttling (429)',
      knobs: 'Indexing policy (exclude paths) (unverified)',
      ops: 5,
    },
    notes: (
      <>
        The storage engine is not tunable; write cost appears as request units, and every indexed path raises the RU charge of a
        write <em>(unverified)</em>. Excluding unneeded paths from the indexing policy is the equivalent of dropping secondary
        indexes on a B-tree.
      </>
    ),
  },
  {
    id: 'hyperscale',
    name: 'Azure SQL Hyperscale',
    provider: 'azure',
    category: MDB,
    values: {
      family: 'B-tree compute + log service + page servers (unverified)',
      background: 'Page servers replay log (unverified)',
      writeAmp: 3,
      readAmp: 3,
      spaceAmp: 3,
      behind: 'Log rate governance (unverified)',
      knobs: 'Service tier',
      ops: 4,
    },
    notes: (
      <>
        Separates a log service from page servers that apply the log, similar in spirit to Aurora <em>(unverified)</em>. Log
        generation rate is governed per tier, so bulk loads hit a log-rate cap rather than a checkpoint spike{' '}
        <em>(unverified)</em>.
      </>
    ),
  },
  {
    id: 'bigtable',
    name: 'Bigtable',
    provider: 'gcp',
    category: WIDE,
    values: {
      family: 'LSM (memtable + SSTables on Colossus) (unverified)',
      background: 'Minor/major compactions (unverified)',
      writeAmp: 4,
      readAmp: 3,
      spaceAmp: 4,
      behind: 'Latency during heavy compaction; deletes cost until compaction (unverified)',
      knobs: 'GC policy per column family',
      ops: 4,
    },
    notes: (
      <>
        An LSM on a distributed file system: writes go to a memtable and commit log, minor compactions flush, major compactions
        rewrite and finally drop deleted data <em>(unverified wording; Bigtable OSDI 2006, not read)</em>. Deletes and expired
        cells keep costing reads until a compaction runs. Garbage-collection policies (max versions, max age) are applied at
        compaction <em>(unverified)</em>.
      </>
    ),
  },
  {
    id: 'spanner',
    name: 'Spanner',
    provider: 'gcp',
    category: MDB,
    values: {
      family: 'Log-structured (Ressi) on Colossus (unverified)',
      background: 'Hidden compaction',
      writeAmp: 4,
      readAmp: 3,
      spaceAmp: 4,
      behind: 'Hidden; hot-split behaviour (M01)',
      knobs: 'None',
      ops: 5,
    },
    notes: (
      <>
        Stores data in a log-structured format on Colossus with background compaction hidden from users <em>(unverified)</em>.
        Large deletes and many versions are a read-cost issue for a while, similar to tombstones <em>(unverified)</em>.
      </>
    ),
  },
  {
    id: 'alloydb',
    name: 'AlloyDB for PostgreSQL',
    provider: 'gcp',
    category: MDB,
    values: {
      family: 'PG compute + log-processing storage (unverified)',
      background: 'Storage layer materialises pages from WAL (unverified)',
      writeAmp: 3,
      readAmp: 4,
      spaceAmp: 3,
      behind: 'Hidden checkpoint load (unverified)',
      knobs: 'PG knobs (subset)',
      ops: 4,
    },
    notes: (
      <>
        Postgres compute with a storage layer that processes WAL into pages, reducing checkpoint and full-page-image load on the
        primary <em>(unverified)</em>. HOT and index advice is unchanged.
      </>
    ),
  },
  {
    id: 'rocksdb',
    name: 'RocksDB',
    provider: 'oss',
    category: EMB,
    values: {
      family: 'LSM (leveled default; universal, FIFO) (verified, wiki)',
      background: 'Flush + compaction threads',
      writeAmp: 4,
      readAmp: 3,
      spaceAmp: 4,
      behind: 'L0 / pending-bytes write stalls (verified, wiki)',
      knobs: 'Hundreds: triggers, rate limiter, bloom bits, dynamic_level_bytes (default since 8.4) (verified)',
      ops: 2,
    },
    notes: (
      <>
        Leveled compaction with <code>level_compaction_dynamic_level_bytes</code> (default since 8.4) keeps ~90% of data in the
        last level and bounds space amplification; write amplification is “often larger than 10” <em>(verified, wiki)</em>. Writes
        slow down at <code>level0_slowdown_writes_trigger</code>, stop at <code>level0_stop_writes_trigger</code>, and do the same
        at the soft/hard pending-compaction-bytes limits and when immutable memtables reach{' '}
        <code>max_write_buffer_number</code>; a stall in one column family stalls the whole DB <em>(verified, wiki)</em>. Default
        bloom 10 bits/key ≈ 1% FPR <em>(verified, tuning guide)</em>. Universal compaction can temporarily double space{' '}
        <em>(verified)</em>. Default trigger values (4 / 20 / 36) and pending limits (64 / 256 GB) are <em>(unverified)</em>.
      </>
    ),
  },
  {
    id: 'pebble',
    name: 'Pebble (CockroachDB)',
    provider: 'oss',
    category: EMB,
    values: {
      family: 'LSM, RocksDB-compatible format (unverified)',
      background: 'Compaction; L0 sublevels (verified, search: L0 sublevels as AC signal)',
      writeAmp: 4,
      readAmp: 3,
      spaceAmp: 4,
      behind: 'Admission control throttles writes at read amp 20 (verified, 2022)',
      knobs: 'Via CockroachDB settings',
      ops: 3,
    },
    notes: (
      <>
        CockroachDB’s admission control uses LSM health (L0 files and sublevels, flush throughput) as its storage overload signal
        and limits write admission so read amplification stays under 20 by default; in a TPC-C test throughput held at ~1,050
        txn/s instead of falling from 1,200 to 400 <em>(verified, Cockroach Labs 2022; 2024 post via search summary)</em>.
      </>
    ),
  },
  {
    id: 'innodb',
    name: 'MySQL InnoDB',
    provider: 'oss',
    category: REL,
    values: {
      family: 'Clustered B+tree, redo log, doublewrite (verified: doublewrite named by Meta 2016)',
      background: 'Page cleaners, purge',
      writeAmp: 2,
      readAmp: 4,
      spaceAmp: 2,
      behind: 'Checkpoint age / sync flush stalls (unverified)',
      knobs: 'innodb_log_file_size / redo capacity, innodb_io_capacity, innodb_flush_log_at_trx_commit (unverified)',
      ops: 3,
    },
    notes: (
      <>
        Uses a doublewrite buffer for torn-page protection (Postgres uses full-page images instead){' '}
        <em>(doublewrite named in Meta 2016, verified; mechanism details unverified)</em>. Fixed page size makes compression
        wasteful: a 16 KB page compressed to 5 KB still occupies 8 KB <em>(verified, Meta 2016)</em>. Secondary indexes point to
        the primary key, so only indexes on changed columns are updated <em>(verified, Uber 2016)</em>.
      </>
    ),
  },
  {
    id: 'myrocks',
    name: 'MyRocks',
    provider: 'oss',
    category: REL,
    values: {
      family: 'RocksDB under MySQL (verified)',
      background: 'Compaction',
      writeAmp: 5,
      readAmp: 3,
      spaceAmp: 5,
      behind: 'Write stalls; range reads slower than InnoDB (PVLDB 2020 abstract, not read)',
      knobs: 'RocksDB options',
      ops: 2,
    },
    notes: (
      <>
        ~50% less storage than compressed InnoDB on Meta’s UDB, 2× smaller than compressed and 3.5× smaller than uncompressed
        InnoDB on LinkBench, “orders of magnitude” fewer bytes written; lacked gap locks, online DDL, foreign keys and FULLTEXT at
        launch <em>(verified, Meta 2016)</em>. Range queries slower than InnoDB <em>(PVLDB 2020, located, not read)</em>.
      </>
    ),
  },
  {
    id: 'cassandra',
    name: 'Cassandra / ScyllaDB',
    provider: 'oss',
    category: WIDE,
    values: {
      family: 'LSM (STCS, LCS, TWCS; UCS in Cassandra 5, ICS in Scylla) (unverified)',
      background: 'Compaction per table',
      writeAmp: 4,
      readAmp: 3,
      spaceAmp: 3,
      behind: 'Pending compactions, tombstone warnings/failures on reads (unverified thresholds)',
      knobs: 'Compaction strategy per table, throughput cap',
      ops: 2,
    },
    notes: (
      <>
        Compaction strategy is per table: size-tiered (write-heavy), leveled (read-heavy, ~10× write amp), time-window (TTL’d
        time series) <em>(unverified details)</em>. Reads that scan many tombstones log warnings and eventually fail at a
        threshold <em>(unverified defaults)</em>. This chapter treats tombstones as read cost only; <code>gc_grace</code> repair
        semantics are B2.
      </>
    ),
  },
  {
    id: 'wiredtiger',
    name: 'WiredTiger (MongoDB)',
    provider: 'oss',
    category: EMB,
    values: {
      family: 'B-tree with MVCC, copy-on-write checkpoints (unverified)',
      background: 'Checkpoint every 60 s, eviction (unverified)',
      writeAmp: 3,
      readAmp: 4,
      spaceAmp: 4,
      behind: 'Eviction stalls application threads (unverified)',
      knobs: 'Cache size, compression',
      ops: 3,
    },
    notes: (
      <>
        B-tree with in-memory updates, periodic checkpoints and a journal; cache pressure triggers eviction in application
        threads, which is its version of a write stall <em>(unverified)</em>.
      </>
    ),
  },
  {
    id: 'lmdb',
    name: 'LMDB / bbolt',
    provider: 'oss',
    category: EMB,
    values: {
      family: 'Copy-on-write B+tree, no WAL (unverified)',
      background: 'None (free-page reuse)',
      writeAmp: 2,
      readAmp: 5,
      spaceAmp: 2,
      behind: 'Single writer; long readers block page reuse (unverified)',
      knobs: 'Map size',
      ops: 4,
    },
    notes: (
      <>
        Copy-on-write B+tree with no WAL: commits write new pages up to the root and flip a meta page <em>(unverified)</em>.
        Single writer; a long read transaction prevents reuse of freed pages, so the file grows <em>(unverified)</em>. Good for
        read-heavy embedded config/state, poor for heavy random writes.
      </>
    ),
  },
];

export const matrixFootnote =
  'Indicative; verify against current vendor docs. “Verified Dec 2026” means read from the vendor documentation or a cited reading on the build date; unmarked or (unverified) cells need a check. Ratings are relative within this table. The Postgres row covers RDS, Azure Database for PostgreSQL and Cloud SQL.';

// ===========================================================================
// §4 AI angle

export interface AiRow {
  concept: string;
  text: string;
}
export const aiRows: AiRow[] = [
  {
    concept: 'Vector databases are LSM-shaped',
    text: 'Milvus, LanceDB and similar systems append immutable segments/fragments and merge them in the background; deletes are bitmaps or tombstones until compaction (unverified per product). Until compaction runs, queries search more segments (read amplification) and filter deleted vectors after the ANN search, so a bulk delete can hurt both latency and recall@k. Schedule compaction after bulk deletes like you would for an LSM.',
  },
  {
    concept: 'Re-embedding a corpus is a full rewrite',
    text: 'Switching embedding models rewrites every vector: on an LSM store that is ingest × WA of device writes (and space × 2 while old and new coexist); on pgvector each row update is non-HOT if the vector column is indexed, so the HNSW/IVF index and heap both churn and vacuum must clean up. Write to a new table/collection and swap, rather than updating in place.',
  },
  {
    concept: 'Streaming state backends',
    text: 'Flink and Kafka Streams keep operator state in RocksDB (unverified for current defaults); feature pipelines with high-cardinality keys hit compaction debt and write stalls that show up as checkpoint timeouts and consumer lag, not as database errors.',
  },
  {
    concept: 'KV-cache and embedding offload to SSD',
    text: 'Tiered LLM serving systems that spill KV-cache blocks to local NVMe are write-heavy, short-lived data: tiered/FIFO-style layouts and DWPD budgeting matter more than read amplification (design guidance; product specifics unverified).',
  },
  {
    concept: 'Eval and trace logs',
    text: 'Append-only, rarely read, TTL’d: the tiered/time-window compaction case. Leveled compaction on them burns SSD life for reads nobody makes.',
  },
  {
    concept: 'Agent memory stores',
    text: 'Many small updates to the same records (scratchpads, summaries) on Postgres: keep frequently updated fields out of indexes and use a lower fill factor so updates stay HOT.',
  },
];

// ===========================================================================
// §5 RFC

export const doc: DesignDoc = {
  title: 'RFC-417: Durable Webhook Delivery Log',
  author: 'Marco Lindqvist, Integrations Platform',
  status: 'In review',
  date: '2026-12-04',
  reviewers: ['Storage Infra', 'Database Reliability', 'Integrations'],
  sections: [
    {
      heading: 'Context',
      blocks: [
        {
          type: 'p',
          content: [
            'Customers register webhook endpoints, and we deliver about 30,000 events per second at peak. ',
            'Today pending deliveries live in a Postgres table, and the dispatcher cannot keep up during bursts. ',
            'This RFC moves the pending log to an embedded RocksDB store on each dispatcher node and keeps delivery metadata in Postgres.',
          ],
        },
      ],
    },
    {
      heading: 'Pending log layout',
      blocks: [
        {
          type: 'p',
          content: [
            'Keys are the endpoint id followed by a sequence number, so one endpoint’s events are contiguous. ',
            {
              text: 'Each dispatch cycle scans an endpoint from its first key and deletes every event once the receiver acknowledges it, so the next scan starts from a short, clean prefix. ',
              flawId: 'queue-on-lsm-tombstones',
            },
            'Values hold the payload and the attempt count, compressed with LZ4.',
          ],
        },
      ],
    },
    {
      heading: 'Compaction settings',
      blocks: [
        {
          type: 'p',
          content: [
            'We use leveled compaction with default level sizing and ten-bit Bloom filters. ',
            {
              text: 'Load tests showed write stalls under bursts, so we raise the L0 slowdown and stop triggers to 1,000 files so ingest is never throttled; compaction catches up overnight. ',
              flawId: 'stall-triggers-disabled',
            },
            'Compaction threads are capped at four per node.',
          ],
        },
      ],
    },
    {
      heading: 'Delivery metadata',
      blocks: [
        {
          type: 'p',
          content: [
            'The Postgres deliveries table keeps one row per event with status, attempts and timestamps. ',
            {
              text: 'To support the dashboard we index status, endpoint_id, next_attempt_at and updated_at, and every attempt updates status, attempts, next_attempt_at and updated_at on the row. ',
              flawId: 'non-hot-index-churn',
            },
            'Rows older than 30 days are deleted by a nightly job.',
          ],
        },
      ],
    },
    {
      heading: 'Durability',
      blocks: [
        {
          type: 'p',
          content: [
            {
              text: 'For the peak season we set fsync = off on the metadata database; the write-ahead log still lets Postgres recover after a crash, and delivery status can be rebuilt from receiver acknowledgements. ',
              flawId: 'fsync-off',
            },
            'RocksDB writes keep the default WAL settings. ',
            'Rollout starts with the ten largest endpoints behind a flag.',
          ],
        },
      ],
    },
  ],
};

export const flaws: DesignFlaw[] = [
  {
    id: 'queue-on-lsm-tombstones',
    title: 'Queue on an LSM: scanning from the head of a tombstone prefix',
    severity: 'critical',
    category: 'Tombstone scan cost',
    comment: (
      <>
        Deleting acknowledged events doesn’t remove them in RocksDB; it writes a tombstone. The “short, clean prefix” is actually
        every event delivered since the last compaction reached that range, and the dispatcher scans from the first key each
        cycle, so it reads all of those tombstones to find the first live event. A busy endpoint delivering 2,000 events/s
        accumulates millions of tombstones in its prefix within an hour, and scan time grows with them, which is exactly
        Discord’s 20-second channel load (one live message behind millions of deletes). It also gets worse as the receiver gets{' '}
        <em>faster</em>, because more deletes pile up ahead of the cursor.
      </>
    ),
    fix: (
      <>
        Keep a per-endpoint cursor (last acknowledged sequence) and seek to it instead of scanning from the start; delete
        acknowledged spans with <code>DeleteRange</code> (one range tombstone per span) or let a TTL/compaction filter drop them;
        enable deletion-triggered compaction for tombstone-dense files. Alert on tombstones scanned per read. Or use a log
        (Kafka/M05) with offsets for a queue, not a KV store with deletes.
      </>
    ),
  },
  {
    id: 'stall-triggers-disabled',
    title: 'L0 triggers raised to 1,000 so ingest is never throttled',
    severity: 'critical',
    category: 'Compaction debt',
    comment: (
      <>
        Write stalls are RocksDB telling you compaction can’t keep up. Raising the triggers to 1,000 doesn’t add compaction
        capacity; it lets L0 grow to hundreds of overlapping files, and every point lookup and scan must check each one (Bloom
        filters help lookups, not scans). With four compaction threads already behind during bursts, “catches up overnight”
        assumes the backlog is smaller than one night’s spare compaction budget, which nothing here measures; meanwhile read
        amplification makes the dispatcher slower, so the backlog grows. CockroachDB saw read amplification reach 1,000 before
        adding admission control and now throttles writes at 20.
      </>
    ),
    fix: (
      <>
        Size compaction for peak: compaction write rate ≥ ingest × (WA − 2); raise the compaction rate limit/threads, consider
        universal compaction for this append-and-delete workload, and keep the default stall triggers. Push backpressure upstream
        (the dispatcher accepts fewer events when stalls begin) and alert on L0 file count, pending compaction bytes and stall
        duration rather than hiding them.
      </>
    ),
  },
  {
    id: 'non-hot-index-churn',
    title: 'Four indexes on columns updated on every attempt',
    severity: 'major',
    category: 'B-tree write amplification',
    comment: (
      <>
        Each delivery attempt changes three indexed columns, so Postgres can’t do a HOT update: it writes a new heap tuple and a
        new entry in all four indexes, and leaves four dead index entries for vacuum. At 30,000 events/s with ~1.5 attempts each,
        that is ≈ 45,000 non-HOT updates/s and ≈ 180,000 index inserts/s, plus a full-page image for the first change to each page
        after every checkpoint. This is Uber’s 2016 write-amplification problem on a table designed to be updated. The dashboard
        query that motivated the <code>updated_at</code> and <code>status</code> indexes probably runs a few times a minute.
      </>
    ),
    fix: (
      <>
        Index only what the dispatcher needs (<code>endpoint_id, next_attempt_at</code> as one partial index{' '}
        <code>WHERE status = &apos;pending&apos;</code>), drop the <code>updated_at</code>/<code>status</code> indexes and serve
        the dashboard from an aggregate or a replica/warehouse; set <code>fillfactor</code> 80–90 on the table so updates stay
        HOT; partition by day and drop partitions instead of a nightly DELETE; size <code>max_wal_size</code> so checkpoints are
        timeout-driven.
      </>
    ),
  },
  {
    id: 'fsync-off',
    title: 'fsync = off on the metadata database',
    severity: 'critical',
    category: 'Durability',
    comment: (
      <>
        <code>fsync = off</code> doesn’t just make commits less durable; it means Postgres never forces WAL or data pages to
        disk, so after an OS crash or power loss the WAL itself may be missing or out of order relative to data pages, and
        recovery can’t repair that. The Postgres docs warn that this can cause unrecoverable data corruption{' '}
        <em>(unverified quote; check runtime-config-wal)</em>, which is a different outcome from losing the last few
        transactions. “Rebuild from receiver acknowledgements” assumes the rest of the database (endpoints, secrets, attempts) is
        intact, which a corrupted cluster won’t be.
      </>
    ),
    fix: (
      <>
        Keep <code>fsync = on</code>. If commit latency is the problem, rely on group commit (more concurrent commits per flush,
        optionally <code>commit_delay</code>) or set <code>synchronous_commit = off</code> for the delivery-status transactions
        only: that can lose the last few hundred ms of acknowledged updates on a crash but never corrupts the database. Measure
        fsync latency on the volume before choosing; move to faster storage if needed.
      </>
    ),
  },
];

// ===========================================================================
// §6 exercises

export const estimate: EstimationExercise = {
  id: 'mastery-13-storage-engines-lsm-sizing',
  kind: 'estimate',
  difficulty: 'core',
  title: 'LSM sizing: levels, write amplification and drive wear',
  prompt:
    'An event store on a RocksDB-style LSM ingests 10,000 writes/s of 500-byte entries (key + value) into a 2 TB dataset on 3.84 TB NVMe drives rated 1 drive write per day. Leveled compaction, size ratio T = 10, L1 = 256 MB, 10 Bloom bits per key. Use L = ceil(log_T(D / L1)) + 1, WA ≈ 2 + L·(T + 1)/2, FPR ≈ 0.6185^bits.',
  givens: [
    '10,000 writes/s · 500 B per entry · D = 2 TB (2,000,000 MB).',
    'T = 10 · L1 = 256 MB · bloom 10 bits/key.',
    'Drive 3.84 TB, rated 1 DWPD.',
  ],
  inputs: [
    { id: 'ingest', label: 'Logical ingest', unit: 'MB/s', answer: 5, tolerance: 1.2, hint: '10,000 × 500 B.' },
    { id: 'levels', label: 'Number of levels', unit: 'levels', answer: 5, tolerance: 1.25, hint: '2,000,000 / 256 ≈ 7,800; log10 ≈ 3.9 → 4, plus 1.' },
    { id: 'wa', label: 'Write amplification', unit: '×', answer: 29.5, tolerance: 1.3, hint: '2 + 5 × 11/2.' },
    { id: 'deviceWrites', label: 'Device write bandwidth', unit: 'MB/s', answer: 147.5, tolerance: 1.3, hint: 'Ingest × WA.' },
    { id: 'dwpd', label: 'Drive writes per day', unit: 'DWPD', answer: 3.3, tolerance: 1.3, hint: '147.5 MB/s × 86,400 s ÷ 3,840,000 MB.' },
    { id: 'fpr', label: 'Bloom false-positive rate', unit: '%', answer: 0.82, tolerance: 1.3, hint: '0.6185^10.' },
  ],
  solution: (
    <ol className="list-decimal space-y-2 pl-4">
      <li>
        Ingest: <code>10,000 × 500 B =</code> <strong>5 MB/s</strong>.
      </li>
      <li>
        Levels: <code>2,000,000 MB ÷ 256 MB ≈ 7,812</code>; <code>log10(7,812) ≈ 3.89</code> → <code>ceil = 4</code>;{' '}
        <strong>L = 5</strong> (L1 256 MB … L5 2.56 TB).
      </li>
      <li>
        WA: each byte is written to the WAL (1), flushed to L0 (1), and rewritten about <code>(T + 1)/2 = 5.5</code> times per
        level on average: <code>2 + 5 × 5.5 =</code> <strong>29.5</strong>.
      </li>
      <li>
        Device writes: <code>5 × 29.5 =</code> <strong>147.5 MB/s</strong>, plus compaction reads of similar size.
      </li>
      <li>
        Wear: <code>147.5 × 86,400 ≈ 12.7 TB/day ÷ 3.84 TB ≈</code> <strong>3.3 DWPD</strong>, over three times the drive rating:
        the drive wears out in about a third of its warranted life. Options: tiered compaction (<code>WA ≈ 2 + 5 = 7</code> → 35
        MB/s, 0.8 DWPD, at the cost of more runs per read and 2× transient space), larger T, separating large values from keys
        (key-value separation), or write-intensive drives.
      </li>
      <li>
        Bloom: <code>0.6185^10 ≈ 0.0082 =</code> <strong>0.82%</strong>. With 4 L0 files + 5 levels, a point lookup reads ≈{' '}
        <code>1 + 8 × 0.0082 ≈ 1.07</code> blocks. Without filters it would read up to 9.
      </li>
      <li>
        Sanity contrast (not graded): a B-tree doing uniformly random 500 B updates on a cold working set dirties one 8 KB page
        per update, and with full-page images writes it twice: <code>≈ 2 × 8,192 / 500 ≈ 33×</code>. LSM write amplification is
        not automatically lower; LSMs win on sequential I/O, compression and space, and B-trees win when updates cluster on hot
        pages.
      </li>
    </ol>
  ),
};

const CH = 'mastery-13-storage-engines';

export const drills: DefendExercise[] = [
  {
    id: `${CH}-engine-choice`,
    kind: 'defend',
    difficulty: 'core',
    title: 'LSM or B-tree for this store?',
    prompt:
      'You’re designing storage for a device-telemetry service: 80,000 writes/s of 300-byte readings keyed by (device, timestamp), reads are “last 24 h for one device” about 500/s, data kept 90 days then deleted. The team defaults to Postgres. Argue for an engine and compaction strategy, with numbers.',
    minWords: 80,
    rubric: [
      {
        criterion: 'Workload shape',
        signal: 'Append-mostly, time-ordered within a device, range reads per device, bulk TTL deletes.',
        midLevel: '“Lots of writes → NoSQL.”',
        redFlag: '“Doesn’t matter, just add indexes.”',
      },
      {
        criterion: 'Amplification estimate',
        signal:
          'Ingest ≈ 24 MB/s; leveled WA ~25–30 → ~700 MB/s device writes; tiered or time-window compaction ~5–8×; Postgres B-tree on (device, ts) with many devices dirties a page per few rows.',
      },
      {
        criterion: 'Deletes',
        signal: 'TTL by dropping whole files/partitions (time-window compaction, Postgres partitions dropped daily) instead of row deletes and tombstones.',
      },
      {
        criterion: 'Reads',
        signal: 'Range scans per device: few runs per scan matter more than Bloom filters; cache recent data.',
      },
      {
        criterion: 'Operational',
        signal: 'Compaction budget and stall alerts as capacity metrics; SSD DWPD check; managed alternative (Bigtable/Keyspaces/Timestream) vs self-run.',
      },
    ],
    modelAnswer: (
      <p>
        LSM with time-window/tiered compaction keyed by (device, ts), or Postgres with daily partitions and BRIN/composite index
        if a team must stay on Postgres. Numbers for WA and DWPD: 24 MB/s ingest × 29.5 leveled ≈ 700 MB/s vs ≈ 170 MB/s tiered.
        TTL by dropping files/partitions. Alert on L0 files and pending compaction bytes.
      </p>
    ),
  },
  {
    id: `${CH}-checkpoint-sawtooth`,
    kind: 'defend',
    difficulty: 'core',
    title: 'p99 write latency spikes every few minutes on Postgres.',
    prompt:
      'A Postgres 16 primary on network SSD shows commit p99 rising from 3 ms to 80 ms in a sawtooth, worst just after each spike starts, and WAL volume is 4× the logical change rate. Diagnose and fix.',
    minWords: 80,
    rubric: [
      {
        criterion: 'Mechanism',
        signal: 'Checkpoints: the first change to each page after a checkpoint writes a full-page image (WAL burst right after each checkpoint), and checkpoint writes compete for device bandwidth.',
        midLevel: '“Autovacuum” without evidence.',
        redFlag: '“Turn off full_page_writes.”',
      },
      {
        criterion: 'Evidence',
        signal: 'pg_stat_checkpointer / pg_stat_bgwriter requested vs timed checkpoints, “checkpoints are occurring too frequently” log lines, WAL bytes per minute, device utilisation.',
      },
      {
        criterion: 'Fix',
        signal: 'Raise max_wal_size so checkpoints are timeout-driven, lengthen checkpoint_timeout within RTO, keep checkpoint_completion_target 0.9, make updates HOT (fillfactor, fewer indexes on hot columns), faster or provisioned storage.',
      },
      {
        criterion: 'Trade-off',
        signal: 'Longer intervals mean longer crash recovery: estimate replay time = WAL per interval ÷ replay rate and compare with RTO.',
      },
      {
        criterion: 'Torn pages',
        signal: 'Explains why FPW exists and when it can be safely off (storage with atomic 8 KB writes / copy-on-write filesystems), and that most cloud volumes don’t guarantee it.',
      },
    ],
    modelAnswer: (
      <p>
        WAL-forced checkpoints from a too-small <code>max_wal_size</code> plus FPI bursts. Raise <code>max_wal_size</code> to
        cover a full <code>checkpoint_timeout</code> of WAL, set the timeout to 15 min after checking recovery time, reduce index
        churn, and confirm with checkpoint stats and the WAL rate.
      </p>
    ),
  },
  {
    id: `${CH}-write-stall-3am`,
    kind: 'defend',
    difficulty: 'staff',
    title: 'RocksDB-backed service stalls writes at 3 a.m.',
    prompt:
      'A stateful service on RocksDB (leveled, defaults) starts logging “Stalling writes because of too many L0 files” during a nightly bulk import; p99 goes from 2 ms to 4 s and upstream queues back up. A teammate proposes raising the L0 triggers. Walk through diagnosis, the immediate mitigation, and the long-term fix.',
    minWords: 80,
    rubric: [
      {
        criterion: 'Mechanism',
        signal: 'Ingest × (WA − 2) exceeds compaction throughput; L0 accumulates; the stall is backpressure.',
        midLevel: '“Disk is slow.”',
        redFlag: '“Raise the triggers and move on.”',
      },
      {
        criterion: 'Diagnosis',
        signal: 'Compaction stats (pending bytes, L0 files, compaction MB/s vs rate limiter), write rate vs history, device utilisation, CPU for compression.',
      },
      {
        criterion: 'Immediate',
        signal: 'Throttle the bulk import (rate limit at the producer), temporarily raise compaction threads/rate limit if the device has headroom, or ingest via external SST files (bulk-load path that skips memtable and L0).',
      },
      {
        criterion: 'Long term',
        signal: 'Size the compaction budget for peak, choose compaction style per column family (universal for bulk/append), separate the bulk workload, alert on pending compaction bytes before stalls, admission control upstream.',
      },
      {
        criterion: 'Why not raise triggers',
        signal: 'Converts stalls into read amplification and a larger debt; reads slow, recovery is longer (Cockroach read amp 1,000).',
      },
    ],
    modelAnswer: (
      <p>
        Compaction can’t keep up with the import, and the stall is the engine protecting reads. At 50 MB/s import and WA 25,
        compaction needs ~1.15 GB/s; either the import goes through SST ingestion or it is rate-limited to what the budget
        sustains. Keep the default triggers, alert on pending compaction bytes, and push backpressure to the producer.
      </p>
    ),
  },
];

export const mcq: MultipleChoiceExercise = {
  id: `${CH}-amplification`,
  kind: 'mcq',
  difficulty: 'warmup',
  title: 'Storage-engine amplification',
  prompt: 'Which statements about storage-engine amplification are true?',
  options: [
    {
      id: 'leveled-vs-tiered',
      text: 'Leveled compaction usually has lower space amplification but higher write amplification than size-tiered compaction.',
      correct: true,
      explanation: 'Leveled keeps one sorted run per level (~1.1× space) but rewrites data ~T/2 times per level.',
    },
    {
      id: 'bloom-scan',
      text: 'Bloom filters reduce the I/O cost of range scans in an LSM.',
      explanation: 'Wrong: they answer “is this key possibly in this file?” for point lookups; a range scan must merge every overlapping run.',
    },
    {
      id: 'delete-cheaper',
      text: 'Deleting rows in an LSM immediately makes scans over that range cheaper.',
      explanation: 'Wrong: a delete writes a tombstone that scans must read and skip until compaction removes it.',
    },
    {
      id: 'non-hot',
      text: 'In Postgres, an update that changes an indexed column writes a new entry in every index on the table, not just the changed one.',
      correct: true,
      explanation: 'A non-HOT update creates a new tuple at a new location, and every index must point to it (Uber 2016).',
    },
    {
      id: 'ckpt-fpi',
      text: 'With full_page_writes = on, shortening the checkpoint interval can increase WAL volume.',
      correct: true,
      explanation: 'Each checkpoint restarts full-page images for the first change to every page (PG docs).',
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
    title: 'The Log-Structured Merge-Tree (LSM-Tree)',
    source: 'O’Neil, Cheng, Gawlick, O’Neil · Acta Informatica, 1996',
    url: 'https://www.cs.umb.edu/~poneil/lsmtree.pdf',
    extra: { label: 'Summary read: The Morning Paper', url: 'https://blog.acolyer.org/2014/11/26/the-log-structured-merge-tree-lsm-tree/' },
    takeaway:
      'The LSM-tree batches index changes in a memory component and migrates them to larger disk components with a rolling merge, writing multi-page blocks sequentially instead of paying a random seek per insert as a B-tree does. It worked because it turns the cost of a high insert rate from disk-arm time into sequential bandwidth, with component sizes in a geometric progression; every modern LSM (Bigtable, Cassandra, RocksDB) inherits that ratio and its compaction cost.',
    note: 'The PDF loaded at spec time but its text was not extractable; the summary link was read.',
  },
  {
    title: 'MyRocks: A space- and write-optimized MySQL database',
    source: 'Meta Engineering · 31 Aug 2016',
    url: 'https://engineering.fb.com/2016/08/31/core-infra/myrocks-a-space-and-write-optimized-mysql-database/',
    takeaway:
      'On Meta’s user database, MyRocks used about 50% less storage than compressed InnoDB and wrote orders of magnitude less, because an LSM has no fixed-size compressed pages (a 16 KB page compressed to 5 KB still uses 8 KB in InnoDB), smaller per-row metadata, and mostly sequential writes without doublewrite. The trade was compaction work, slower range reads and missing features (gap locks, online DDL), which Meta accepted for one huge tier while keeping InnoDB elsewhere.',
  },
  {
    title: 'Why Uber Engineering Switched from Postgres to MySQL',
    source: 'Evan Klitzke (Uber) · 26 Jul 2016',
    url: 'https://www.uber.com/blog/postgres-to-mysql-migration/',
    takeaway:
      'Postgres indexes point at physical tuple locations, so an update that creates a new tuple must write every index even if their columns didn’t change, and every one of those writes also goes to WAL; a few-byte logical update became several page writes and a WAL stream Uber’s links couldn’t carry. It shows that a B-tree engine’s write amplification is set by the index design and the update path, not by the B-tree alone (InnoDB’s primary-key-pointing secondaries avoid it).',
  },
  {
    title: 'Here’s how CockroachDB keeps your database from collapsing under load',
    source: 'Bhola (Cockroach Labs) · 6 Jun 2022',
    url: 'https://www.cockroachlabs.com/blog/admission-control-in-cockroachdb/',
    takeaway:
      'When ingest outpaces compaction, read amplification in the Pebble LSM rises (to 1,000 in past overloads) and nodes slow until they fail liveness; admission control throttles writes with byte tokens computed from L0 flush and compaction rates so read amplification stays under 20. In TPC-C, throughput held at ~1,050 txn/s instead of falling from 1,200 to 400 within ten minutes: compaction debt has to be paid by limiting writes somewhere, and doing it deliberately beats letting the LSM invert.',
  },
  {
    title: 'How Discord Stores Billions of Messages',
    source: 'Stanislav Vishnevskiy (Discord) · 13 Jan 2017',
    url: 'https://discord.com/blog/how-discord-stores-billions-of-messages',
    takeaway:
      'A channel whose only remaining message sat behind millions of deleted ones took about 20 seconds to load, because Cassandra had to read every tombstone, causing 10-second GC pauses. Discord fixed it with application-side tracking of empty buckets and a shorter tombstone lifetime: in an LSM, deletes are writes that every subsequent scan pays for until compaction removes them.',
    note: 'Distinct from the excluded 2023 “trillions” post; cited here for tombstone scan cost only, not repair or replication.',
  },
];

export const supplementaryReadings: Reading[] = [
  { title: 'RocksDB wiki: Write Stalls', source: 'RocksDB wiki', url: 'https://github.com/facebook/rocksdb/wiki/Write-Stalls', takeaway: 'Slowdown and stop conditions for L0 files, pending compaction bytes and memtables; a stall in one column family stalls the whole DB.' },
  { title: 'RocksDB wiki: Leveled Compaction', source: 'RocksDB wiki', url: 'https://github.com/facebook/rocksdb/wiki/Leveled-Compaction', takeaway: 'Level sizing, dynamic level bytes and why write amplification is often larger than 10.' },
  { title: 'RocksDB wiki: Tuning Guide', source: 'RocksDB wiki', url: 'https://github.com/facebook/rocksdb/wiki/RocksDB-Tuning-Guide', takeaway: 'Bloom filter sizing (10 bits/key ≈ 1% false positives) and compaction parameters.' },
  { title: 'PostgreSQL docs: WAL Configuration', source: 'PostgreSQL documentation', url: 'https://www.postgresql.org/docs/current/wal-configuration.html', takeaway: 'Checkpoints, full-page writes, max_wal_size and the recovery-time trade-off.' },
];

export const vendorDocs: { label: string; url: string }[] = [];

export const notCited =
  'Considered and not cited as required readings: Matsunobu, Dong, Lee, “MyRocks: LSM-Tree Database Storage Engine Serving Facebook’s Social Graph” (PVLDB 13(12), 2020), https://www.vldb.org/pvldb/vol13/p3217-matsunobu.pdf (located by search, not read) · Dong et al., “Optimizing Space Amplification in RocksDB” (CIDR 2017), https://www.cidrdb.org/cidr2017/papers/p82-dong-cidr17.pdf (PDF loaded, text not extractable) · Cockroach Labs, “Admission Control in CockroachDB: How It Protects Against Unexpected Overload” (2024), https://www.cockroachlabs.com/blog/admission-control-unexpected-overload/ (search summary only) · Bigtable (OSDI 2006), WiscKey (FAST 2016), Monkey (SIGMOD 2017), Aurora (SIGMOD 2017) papers (not fetched; free for M14/M21).';
