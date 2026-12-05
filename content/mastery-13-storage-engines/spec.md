# Spec: M13 · Storage Engines: LSM vs B-Tree, WAL, Compaction

- **Slug / chapter id:** `mastery-13-storage-engines` → `src/chapters/mastery/13-storage-engines/` (`index.tsx`, `sim.ts`, `data.tsx`, `Simulator.tsx`).
- **Type:** Primitive → pressured by `mastery-14-metrics-tsdb` (time-series head block, Gorilla compression, downsampling and cardinality are built there on top of this chapter's compaction/amplification model; here they are named, not built).
- **Synthesized sources:** DDIA 2nd Ed Ch 4 Storage and Retrieval (hash indexes, SSTables, LSM-trees, Bloom filters, B-trees, WAL, B-tree vs LSM comparison) · Petrov *Database Internals* Ch 2 B-Tree Basics and Ch 4 Implementing B-Trees (page layout, splits, fill, rebalancing), Ch 5 Transaction Processing and Recovery (WAL, buffer management, checkpoints, steal/force), Ch 7 Log-Structured Storage (memtable, SSTables, leveled vs size-tiered compaction, RUM conjecture, read/write/space amplification, tombstones, Bloom filters).
- **3-Lens angle:** FAANG = Meta moved its user database (UDB) from compressed InnoDB to MyRocks and used about 50% less storage, because an LSM has no fixed-size compressed pages and writes far less; the price is compaction CPU, slower range reads, and a smaller feature set (no gap locks, no online DDL at the time) *(verified, Meta 2016)*. Data/Infra = an LSM's write is cheap now and expensive later: when compaction falls behind ingest, L0 files pile up, read amplification climbs and the engine stalls writes (RocksDB slowdown/stop triggers; CockroachDB throttles admission at read amplification 20 because overload once pushed it to 1,000) *(verified)*; tombstone-heavy scans and the leveled-vs-tiered choice set SSD wear. SaaS = Postgres is a heap + B-tree indexes + WAL: an update that changes an indexed column rewrites every index (Uber 2016), the first change to a page after each checkpoint writes the whole page to WAL (`full_page_writes`), and commit latency is an fsync. Checkpoint spikes, HOT-defeating indexes and fsync policy are your actual "storage engine" problems.
- **Overlap boundary (enforced):**
  - Tombstone `gc_grace` resurrection, anti-entropy and repair are `ddia-06-replication`. Tombstones here cost **scan time and compaction work** only. The Discord 2017 reading is cited for its tombstone *scan* cost, not for its repair or replication.
  - No replication content: no replica lag, no physical vs logical replication streams (Uber's "replication amplification" is named in one line of the reading takeaway, not modelled), no quorum writes.
  - Random-key (UUIDv4) insert locality, ~69% B-tree fill after random inserts and "dirtied pages per checkpoint + full-page images for random inserts" are `mastery-07-clocks-and-ids`. Here the B-tree workload is **updates to existing rows** with secondary indexes, HOT updates, fill factor for updates, and the checkpoint-interval vs recovery-time trade-off. Do not re-derive the insert case.
  - MVCC isolation semantics, vacuum horizon pinning and XID wraparound are `mastery-09-isolation-levels`. Vacuum appears here only as "non-HOT updates create dead index entries that vacuum must clean", not as horizon or wraparound.
  - Columnar layout, Parquet/ORC, zone maps and lakehouse compaction are `mastery-21-columnar-olap`. Time-series encodings (delta-of-delta, XOR) are M14.
  - Write stalls are treated as a **storage-engine** backpressure mechanism. Fleet-level admission control, adaptive concurrency and load shedding are M23; CockroachDB's admission control is cited for its LSM health signal only.
  - Disk-full from compaction headroom on dense nodes is already a `mastery-02` flaw; space amplification is a metric here, not an RFC flaw.
  - RFC flaws must not be any already in the Continuity Ledger (RYW, LWW, unfenced failover, retry storm, LOCAL_QUORUM, mod-N, hot counter row, timestamp row keys, async global index, fixed failure-detector timeout, 85%-full nodes, unthrottled bootstraps, Merkle depth, TTL cliff, delete race, load-bearing cache, read-hot key, shared FIFO fan-out, hydrated timelines, offset pagination, unfollow filtering, `acks`/minISR, auto-commit, poison retry, short retention, pseudo-priority, shared provider quota, per-enqueue UUID dedup, quiet-hours wave, random worker ids, clock rollback, id-as-causal-order, UUIDv4 clustered PK, hard-kill deploy, presence N², delivered-on-write, CPU-autoscaled gateways, ORM lost update, write skew, statement retry, long snapshot on primary, Redis lease lock, LIMIT 1 FOR UPDATE, cron hold expiry, retry without idempotency key, RS over 3 AZs, signed-URL cache key, `/*` purge, GeoDNS TTL, single PUT, whole-file spot tasks, non-idempotent segment keys, full ladder forever, timeout inversion, unbounded FIFO, shared thread pool, CPU paging, fixed windows, central Redis limiter, per-region full limit, billing from limiter counters).
  - Readings must not be: GitHub 2018, Cloudflare 2020 Byzantine, Dynamo, Discord *trillions* (2023), AWS retries, or any source in the Continuity Ledger. Discord's separate 2017 "billions" post is used and is not in the ledger.
- **Primitives used:** `ArchitectureCanvas` (controlled mode, 4 presets, Advanced drawer with three sub-groups, `renderPanel` with an amplification triad bar + one Recharts time chart), `TradeoffMatrix` (with `category`), `DesignDocCritique`, `ExerciseCard` (`estimate` + `mcq` + 3× `defend`).
- **Honesty rule:** Every constant (fsync latency, device bandwidth, memtable size, trigger defaults, replay rate, visit cost) is **indicative**. Facts marked *(verified Dec 2026)* were read from the source in this session; *(unverified)* facts come from memory and must be checked before the matrix ships. The UI footnote says "indicative; verify against current docs". The simulator is a closed-form steady-state + linear-debt model evaluated at a fixed horizon; it is not a page-by-page or file-by-file engine simulation.

---

## 1. The Mental Model (Executive Brief)

### Core problem
Every storage engine trades three costs against each other: **read amplification** (I/Os or entries touched per logical read), **write amplification** (bytes written to the device per byte the application wrote) and **space amplification** (bytes on disk per byte of live data). You can minimise two at the expense of the third (the RUM conjecture, Petrov Ch 7). The two dominant designs pick different corners:

| | B-tree (InnoDB, Postgres heap + B-tree indexes, WiredTiger) | LSM-tree (RocksDB, Pebble, Cassandra, Bigtable) |
|---|---|---|
| Write path | WAL append + modify page **in place** in the buffer pool; dirty page flushed later (checkpoint) | WAL append + insert into memtable; flush **immutable** sorted file (SSTable); merge files in the background (compaction) |
| Write amplification | Page size ÷ row size per dirtied page (8–16 KB for a 200 B row), × 2 with doublewrite / full-page images, × (1 + indexes touched) | `≈ 2 + L·(T+1)/2` leveled, `≈ 2 + L` tiered (L = levels, T = size ratio) *(indicative model)* |
| Read path | Root→leaf, usually 1 I/O for a cold leaf; one place to look | Memtable, then every L0 file, then one file per level; Bloom filters skip most files |
| Space | Fragmentation, fixed page sizes, fill factor < 100%, dead tuples until vacuum | Obsolete versions and tombstones until compacted; ~1.1× leveled, up to 2× tiered during a full compaction *(verified: RocksDB wiki)* |
| Failure mode when background work falls behind | Checkpoint can't finish → backends evict dirty pages themselves, WAL grows, p99 spikes | Compaction debt → L0 file count → **write stall** (slowdown, then stop) and read amplification climbs |

Durability is the same on both: the commit is durable when its WAL record is **fsynced**. Every engine lets you trade that: fsync per commit, group commit (one fsync for many commits), async commit (lose the last few hundred ms on crash), or no fsync (lose and corrupt).

### Why naive solutions fail at scale
1. **"LSMs are write-optimised, so they are free to write to."** The foreground write is a memtable insert; the real cost (each byte rewritten ~T/2 times per level) is deferred to compaction. If compaction I/O is throttled below `ingest × (WA − 2)`, debt accumulates linearly and the engine eventually **stops accepting writes**. The sustainable write rate is set by the compaction budget, not by how fast the memtable accepts inserts.
2. **"Raise the L0 stop trigger and stalls go away."** Stalls are backpressure. Removing them converts a visible pause into an unbounded L0: every point read checks every overlapping L0 file, every scan merges them, and the backlog to recover is larger. CockroachDB saw read amplification of 1,000 in overload before adding admission control *(verified, Cockroach Labs 2022)*.
3. **"Deletes free space and make reads faster."** A delete in an LSM *adds* a tombstone. Until compaction pushes it to the bottom level and drops it, every scan over that range reads and discards it. A range with one live row and millions of tombstones can take seconds to read (Discord's 20 s channel load) *(verified)*.
4. **"B-trees update in place, so an update writes one row."** It dirties at least one 8–16 KB page, and the first change after each checkpoint also writes the whole page to WAL (`full_page_writes` on by default) *(verified, PG docs)*. In Postgres an update that changes an indexed column, or finds no room on its page, is not HOT: it writes a new tuple **and a new entry in every index** (Uber's "four physical writes to change one birth year") *(verified)*.
5. **"More frequent checkpoints make recovery faster at no cost."** Recovery replays WAL since the last checkpoint, so shorter intervals do shorten it, but each checkpoint restarts full-page-image logging, so WAL volume and I/O go up *(verified, PG docs)*. Too small a `max_wal_size` forces checkpoints far more often than `checkpoint_timeout`.
6. **"fsync is a disk write; disks are fast."** On network block storage an fsync is a round trip measured in hundreds of µs to milliseconds *(unverified, indicative)*. A writer that fsyncs each commit under a lock caps at `1000 / fsync_ms` commits/s regardless of CPU. Group commit removes that ceiling; async commit and no-fsync trade it for data loss.
7. **"Bloom filters fix LSM reads."** They make **point lookups** that miss a file nearly free (10 bits/key → ~1% false positives) *(verified, RocksDB tuning guide)*. They do nothing for range scans, which must merge every sorted run that overlaps the range.

### The 3 trade-offs interviewers actually probe
1. **LSM vs B-tree for this workload.** *Mid-level:* "LSM for writes, B-tree for reads". *Senior/Staff:* quantifies all three amplifications for the actual mix (update vs insert, key locality, value size, point vs range reads, delete rate), notes that a B-tree with a hot working set amortises page writes across many updates while a uniformly random update workload pays a page per row, that LSMs compress better (no fixed pages; MyRocks ~50% smaller than compressed InnoDB) and wear flash less, and that LSMs need a compaction budget and stall monitoring as part of capacity planning.
2. **Leveled vs tiered (size-tiered / universal) compaction.** *Mid-level:* "leveled is the default". *Senior/Staff:* leveled = low read and space amplification, high write amplification (often > 10 *(verified, RocksDB wiki)*); tiered = low write amplification, more sorted runs to read, and up to 2× space during a large compaction. Picks tiered for write-heavy, append-mostly, rarely-read data (logs, time series with TTL) and leveled for read-heavy or update-heavy keyspaces; knows that time-window compaction exists for TTL data.
3. **Durability vs commit latency (fsync policy and checkpoints).** *Mid-level:* "turn off fsync for speed" or "always fsync". *Senior/Staff:* group commit first (throughput without loss); async commit only where losing the last ~second of acknowledged writes is acceptable and documented; never `fsync = off` on data you can't rebuild (OS crash → torn/corrupt pages, not just lost commits); sizes `checkpoint_timeout` and `max_wal_size` against both WAL volume (full-page images) and recovery-time objective.

---

## 2. Interactive Simulator Spec: "Storage Engine Lab"

One canvas: clients send reads and writes to an **engine** that appends to a **WAL** and inserts into an in-memory **memtable / buffer pool**. In LSM mode, the memtable flushes to **L0**, and **compaction workers** merge files down into **L1…Ln**. In B-tree mode, the same nodes are relabelled: memtable → **buffer pool**, L0 → **checkpointer**, L1…Ln → **heap + indexes**, compaction workers → **autovacuum / page cleaner**. Everything lands on one **SSD**. The user picks the engine, load, read share, background I/O budget and commit durability, and watches the amplification triad, compaction debt (L0 file count over time), write stalls, commit latency, crash-loss window and SSD wear.

Fixed model assumptions (stated in the canvas description): one node, no replication; keys are uniformly distributed over a hot set; LSM levels are sized by a fixed ratio T from a 256 MB L1 base; compaction debt grows linearly when demand exceeds budget; B-tree updates are uniform over the hot set's pages; the model reports the state after a fixed **15-minute horizon** at the current load (the chart shows 0–20 min).

### 2.1 Nodes

| id | label (LSM / B-tree) | kind | x | y | sublabel | failable |
|---|---|---|---|---|---|---|
| `clients` | Clients | client | 6 | 45 | `{writes}/s w · {reads}/s r` | no |
| `engine` | Engine (`RocksDB-style` / `Postgres-style`) | service | 24 | 45 | `{engineLabel} · {compactionLabel}` | no |
| `wal` | WAL | storage | 24 | 82 | `{commitMode} · fsync {f} ms` | no |
| `mem` | Memtable / Buffer pool | cache | 46 | 18 | LSM `{memMB} MB × {n}` / B-tree `{dirtyPct}% dirty` | no |
| `l0` | L0 (overlapping SSTs) / Checkpointer | storage / service | 46 | 72 | LSM `{l0Files} files` / B-tree `every {Ceff} s` | no |
| `levels` | L1…L{L} / Heap + {k} indexes | db | 70 | 45 | LSM `{L} levels · ×{T}` / B-tree `{pages}M pages · fill {ff}%` | no |
| `bg` | Compaction workers / Autovacuum + page cleaner | service | 70 | 14 | `{need} of {budget} MB/s` | yes (= compaction paused / background writer stalled) |
| `ssd` | SSD ({device}) | storage | 92 | 45 | `{devUtil}% · {dwpd} DWPD` | yes (= device lost: everything down) |

`height = 400`. No `capacityQps`. Group: `{ id: 'node', label: 'One storage node', x: 16, y: 4, w: 82, h: 90 }`. Canvas `controls.partition` omitted.

### 2.2 Edges

| id | from → to | async | label |
|---|---|---|---|
| `e-ce` | clients → engine | no | `{admitted}/s admitted` (`throttled` / `stopped` when stalled) |
| `e-ew` | engine → wal | no | `{walMBps} MB/s` (`+ FPI` in B-tree mode when full-page writes on) |
| `e-em` | engine → mem | no | `{ingestMBps} MB/s` |
| `e-ml` | mem → l0 | yes | LSM `flush {flushPerMin}/min` / B-tree `{ckptMBps} MB/s checkpoint` |
| `e-bl` | bg → levels | yes | LSM `compaction {compMBps} MB/s ({debt})` / B-tree `vacuum {deadPerSec}/s dead index entries` |
| `e-lv` | l0 → levels | yes | LSM `L0→L1` / B-tree `dirty pages` |
| `e-ws` | wal → ssd | no | `{walMBps} MB/s` |
| `e-vs` | levels → ssd | no | `{devWriteMBps} MB/s w · {readIops} IOPS r` |

Edge state: severed if either end is down; `e-ce` is `idle` with label `stopped` when L0 ≥ stop trigger. Health: `l0` degraded at L0 ≥ slowdown, critical at ≥ stop (LSM) or when the checkpoint cannot finish within its interval (B-tree); `bg` degraded when `need > budget`, critical when `need > 2 × budget`; `ssd` degraded at `devUtil > 0.8`, critical at `≥ 1` or `DWPD > 3 × rated`; `wal` critical when commit mode is `no fsync`; `levels` critical when `scanMs > 1000`.

### 2.3 Controls (always visible: 5)

| # | Control | Type | Range / options | Default |
|---|---|---|---|---|
| 1 | Operations/s | built-in `qps` slider, unit `ops/s` | 100 – 200,000 | 20,000 |
| 2 | Engine | Segmented | `LSM · leveled` · `LSM · tiered` · `B-tree (Postgres heap)` | LSM · leveled |
| 3 | Read share | Slider (%) | 0, 10, 20, 50, 80, 95, 100 | 20 |
| 4 | Background I/O budget | Slider, steps (MB/s) | 25, 50, 100, 150, 300, 600, 1,000 | 300 |
| 5 | Commit durability | Segmented | `fsync per commit` · `Group commit` · `Async (200 ms)` · `No fsync` | Group commit |

`Background I/O budget` is the compaction rate limit in LSM modes and the checkpoint/background-writer budget in B-tree mode (label switches). It is also clamped to the device bandwidth.

### 2.4 Advanced drawer (`<details>`, collapsed; three sub-groups)

**Data & workload**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Value / row size (bytes) | Slider | 50, 100, 200, 400, 1,000, 4,000 | 400 | Entry size, page WA |
| Dataset size D | Slider (GB) | 50, 200, 500, 2,000, 8,000 | 500 | Levels, pages |
| Read type | Segmented | `Point lookups` · `Range scans` | Point lookups | Read amplification |
| Scan length (live rows) | Slider | 10, 50, 100, 1,000 | 100 | Range scans |
| Deleted share in scanned ranges τ | Slider (%) | 0, 50, 90, 99, 99.9, 99.99, 99.999 | 0 | Tombstone scan cost (LSM) |
| Delete style | Segmented | `Point tombstones` · `Range tombstone` | Point tombstones | Tombstone scan cost |
| Hot set (share of data receiving writes) | Slider (%) | 1, 10, 50, 100 | 10 | B-tree dirty pages |

**LSM engine**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Size ratio T | Slider | 4, 8, 10, 16 | 10 | Levels, WA, runs |
| Bloom bits/key | Slider | 0 (off), 5, 10, 16 | 10 | FPR |
| Memtable size (MB) | Slider | 16, 64, 256 | 64 | Flush rate, L0 growth |
| L0 slowdown / stop triggers | Segmented | `20 / 36` · `40 / 72` · `1000 / 1000 (disabled)` | `20 / 36` *(unverified defaults)* | Stall thresholds |
| Block cache (% of data) | Slider (%) | 1, 5, 10, 30 | 5 | Read I/O |

**B-tree, WAL & device**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Secondary indexes k | Slider | 0, 1, 3, 8, 12 | 3 | Index writes |
| Updates change an indexed column | Toggle | on / off | off | HOT eligibility |
| Fill factor (%) | Slider | 70, 90, 100 | 100 | HOT eligibility, page count |
| `checkpoint_timeout` | Segmented | `1 min` · `5 min` · `15 min` · `30 min` | 5 min *(verified PG default)* | Checkpoint interval |
| `max_wal_size` | Segmented (GB) | 1, 4, 16, 64, 256 | 16 *(PG default is 1 GB, verified; managed services often raise it, unverified)* | WAL-forced checkpoints |
| `full_page_writes` | Toggle | on / off | on *(verified default)* | FPI WAL volume |
| Device | Segmented | `Local NVMe` · `Provisioned network SSD` · `Baseline network SSD` | Local NVMe | Bandwidth, IOPS, fsync |

Device constants *(all indicative, unverified)*:

| Device | Bandwidth MB/s | Read IOPS | fsync ms |
|---|---|---|---|
| Local NVMe | 2,000 | 400,000 | 0.05 |
| Provisioned network SSD | 1,000 | 64,000 | 0.5 |
| Baseline network SSD | 125 | 3,000 | 1.0 |

### 2.5 State rules and math (pure, deterministic, bounded)

Closed form, no randomness. `simulate = makeSimulate(params)` memoized on params. Every output passes through `finite()`.

**Constants (indicative)**
```
KEY_B          = 24          // key + per-entry metadata, bytes
L1_BASE_MB     = 256
L0_COMPACT_TRG = 4           // files before L0→L1 compaction starts (unverified default)
PAGE_B         = 8192        // Postgres page
IDX_ENTRY_B    = 32          // index tuple
HEAP_OVH_B     = 50          // WAL record overhead per heap change
IDX_WAL_B      = 64          // WAL bytes per index insert
VISIT_US       = 2           // CPU per scanned entry (incl. tombstones), µs
SEEK_MS        = 0.1         // per sorted run merged in a scan, ms (NVMe; × 5 network)
REPLAY_MBPS    = 200         // WAL replay rate on recovery
CORES          = 16
HORIZON_S      = 900
WAIT_CAP_MS    = 5000        // label ">5 s (saturated)"
DRIVE_TB       = 3.84        // rated 1 DWPD (unverified typical)
ASYNC_WINDOW_S = 0.6         // 3 × wal_writer_delay 200 ms (unverified)
NOFSYNC_WINDOW_S = 30        // OS dirty-page expiry (unverified)
RUNS_CAP       = 1000; ENTRIES_CAP = 1e7; WA_CAP = 5000
```

**Step 1: workload**
```
writes = qps * (1 - readShare); reads = qps * readShare
e      = valueB + KEY_B                                // bytes per entry
ingest = writes * e / 1e6                              // MB/s logical
DMB    = D_GB * 1000
budget = min(budgetMBps, deviceBW)
```

**Step 2a: LSM shape and amplification**
```
L       = clamp(ceil(log(max(DMB / L1_BASE_MB, 1)) / log(T)) + 1, 1, 10)
WA      = leveled ? 2 + L * (T + 1) / 2 : 2 + L                 // WAL + flush + compaction
space   = leveled ? 1 + 1 / T : 2.0                              // tiered shown as "up to 2× during full compaction"
need    = ingest * (WA - 2)                                      // compaction write MB/s
cover   = need > 0 ? min(1, budget / need) : 1   (bg failed → cover = 0)
flushPerS  = ingest / memMB
l0Growth   = flushPerS * (1 - cover)                             // files/s
l0At(t)    = min(L0_COMPACT_TRG + l0Growth * t, stopTrig)        // chart series; metrics at HORIZON_S
tSlow      = l0Growth > 0 ? (slowTrig - L0_COMPACT_TRG) / l0Growth : 1e9   // label "never" when 1e9
tStop      = l0Growth > 0 ? (stopTrig - L0_COMPACT_TRG) / l0Growth : 1e9
sustainable = WA > 2 ? writes * cover : writes                   // writes/s the budget can keep up with
state      = l0 >= stopTrig ? 'stopped' : l0 >= slowTrig ? 'slowdown' : 'ok'
admitted   = state == 'ok' ? writes : sustainable                // stop = bursts of 0 averaging to sustainable
runs       = leveled ? l0 + L : l0 + L * T / 2                   // sorted runs a read may touch, ≤ RUNS_CAP
FPR        = bloomBits == 0 ? 1 : 0.6185 ^ bloomBits             // 10 bits ≈ 0.82%
pointIO    = (1 + (runs - 1) * FPR) * (1 - cachePct)             // device reads per lookup
```
With "1000 / 1000 (disabled)" triggers: `state` stays `ok`, but `l0At(t)` is capped at 1,000 and `runs`, `pointIO` and scan cost grow with it (event: "stalls disabled: debt is now read amplification").

**Step 2b: B-tree (Postgres heap) shape and amplification**
```
rows      = DMB * 1e6 / valueB
Ph        = hotPct * DMB * 1e6 / (PAGE_B * ff)                   // hot heap pages
Pi        = hotPct * rows * IDX_ENTRY_B / PAGE_B                 // hot pages per index
hot       = !indexedColChanged && ff < 100                       // HOT possible (ff 100 → no room on page → non-HOT, event)
heapTouch = hot ? 1 : 2                                          // non-HOT: old page (xmax) + new page
idxTouch  = hot ? 0 : k
dirty(C)  = Ph * (1 - exp(-heapTouch * writes * C / Ph)) + idxTouch * Pi * (1 - exp(-writes * C / Pi))
ckptMBps(C) = dirty(C) * PAGE_B / 1e6 / C
fpiMBps(C)  = fullPageWrites ? ckptMBps(C) : 0                   // first touch per page per checkpoint
recMBps     = writes * (valueB + HEAP_OVH_B + idxTouch * IDX_WAL_B) / 1e6
walMBps(C)  = recMBps + fpiMBps(C)
// effective checkpoint interval: timeout or WAL-forced, 3 fixed-point iterations
C = timeoutS; repeat 3: C = clamp(min(timeoutS, maxWalGB * 1000 / max(walMBps(C), 1e-6)), 1, timeoutS)
WA        = ingest > 0 ? min((ckptMBps(C) + walMBps(C)) / ingest, WA_CAP) : 0
need      = ckptMBps(C)                                          // background writer must flush this
ckptBehind = need > budget                                       // backends evict dirty pages; p99 rises (event)
recoveryS = walMBps(C) * C / REPLAY_MBPS
deadIdx   = idxTouch * writes                                    // dead index entries/s for vacuum
pointIO   = (1 - cachePct)                                       // one leaf, inner pages cached
space     = (1 / ff) * (hot ? 1.0 : 1.2)                         // indicative bloat factor for non-HOT churn
```

**Step 3: range scans and tombstones (LSM; B-tree uses τ only as dead tuples skipped, × 0.1)**
```
tau'      = deleteStyle == 'range' ? 0 : tau
visited   = min(scanLen / max(1 - tau', 1e-6), ENTRIES_CAP) + (deleteStyle == 'range' ? runs : 0)
scanMsRaw = visited * VISIT_US / 1000 + runs * SEEK_MS * devFactor      // ≤ 2e4 by ENTRIES_CAP and RUNS_CAP
scanMs    = min(scanMsRaw, WAIT_CAP_MS)                                  // displayed; ">5 s" label when capped
scanCores = readType == 'scan' ? reads * scanMsRaw / 1000 : 0            // uncapped (finite) for CPU demand
cpuSat    = scanCores > CORES
```

**Step 4: device, commit latency, loss window, wear**
```
devWrite  = LSM: ingest (WAL) + ingest (flush) + min(need, budget) * 2   // compaction reads ≈ writes
            B-tree: walMBps(C) + ckptMBps(C)
readIops  = readType == 'point' ? reads * pointIO : reads * runs * (1 - cachePct)
devUtil   = devWrite / deviceBW + readIops / deviceIOPS                  // display ">100% (saturated)", clamp 10
fsyncCeil = commitMode == 'per-commit' ? 1000 / fsyncMs : 1e9            // commits/s, single serialized log
commitCeilHit = writes > fsyncCeil
baseLat   = { per-commit: fsyncMs, group: 2 * fsyncMs, async: 0.05, nofsync: 0.02 }[mode]
rho       = min(devUtil, 0.999)
p99Write  = state == 'stopped' || commitCeilHit ? WAIT_CAP_MS
          : min(baseLat * (1 + 4.6 * rho / (1 - rho)) + (state == 'slowdown' ? 1 : 0) * 50, WAIT_CAP_MS)
lossWindow = { per-commit: 0, group: 0, async: ASYNC_WINDOW_S * writes, nofsync: NOFSYNC_WINDOW_S * writes }
corruptRisk = commitMode == 'nofsync'                                     // torn pages / unreplayable state on OS crash
dwpd      = devWrite * 86400 / (DRIVE_TB * 1e6)
```

**Bounds at slider extremes.** `qps = 200k, readShare 0, valueB 4000`: `ingest ≈ 805 MB/s`, `need` up to ~24 GB/s, `cover ≥ 0.001`, `l0Growth` finite, `l0At` capped at stop trigger (or 1,000); `WA_CAP` bounds B-tree WA. `readShare 100%`: `writes = 0` → `ingest = 0`, `WA` shows `n/a`, `need = 0`, `cover = 1`, `tSlow = 1e9` → `never`. `tau = 99.999%` with `scanLen 1000` → `visited` clamps at 1e7, `scanMs` at 5 s. `bloomBits 0` → `FPR = 1`. Device failed → everything down, metrics `n/a`. All divisions guarded with `max(·, 1e-6)`; `exp` arguments ≤ 0; `log` arguments ≥ 1.

### 2.6 Metrics row (`CanvasMetric[]`, ≤ 8)

| Label | Value | Tone |
|---|---|---|
| Write amplification | `×{WA}` (`{devWrite} MB/s device for {ingest} MB/s logical`) | ok `<15`, warn `<50`, bad `≥50` |
| Read amplification | point: `{pointIO} I/O per lookup · {runs} runs`; scan: `{visited} entries · {scanMs} ms` | ok `runs <10 & scanMs <50`, warn, bad `scanMs ≥1000` or `cpuSat` |
| Space amplification | `×{space}` (`{D × space} GB on disk`) | ok `<1.3`, warn `<2`, bad `≥2` |
| Compaction debt / checkpoint | LSM: `L0 {l0} files · slowdown in {tSlow} · stop in {tStop}`; B-tree: `every {C} s ({forcedBy}) · recovery {recoveryS} s` | ok / warn slowdown or WAL-forced / bad stopped or `ckptBehind` |
| Admitted writes | `{admitted}/s of {writes}` (`sustainable {sustainable}/s`) | ok equal, warn throttled, bad stopped |
| Commit p99 | `{p99Write} ms` or `>5 s (stalled)` / `fsync-bound at {fsyncCeil}/s` | ok `<5`, warn `<50`, bad |
| Crash loss window | `0 commits` / `≈ {lossWindow} acked commits` / `+ corruption risk` | ok 0, warn async, bad no-fsync |
| SSD | `{devUtil}% util · {dwpd} DWPD` | ok `<70%` & `≤1 DWPD`, warn, bad `≥100%` or `>3 DWPD` |

Tooltips state the formula in one line (e.g. `WA ≈ 2 + L·(T+1)/2`, `FPR ≈ 0.6185^bits`, `C = min(timeout, max_wal_size ÷ WAL rate)`).

### 2.7 `renderPanel`
1. **Amplification triad** (plain JSX): three horizontal bars (read, write, space) on log scales with the current engine's values, and faint markers for the other two engines evaluated with the same params, so switching engine shows the RUM trade-off at a glance. Colour by tone.
2. **Debt over time** (Recharts line chart): x = 0–1,200 s. LSM: series `L0 files` (`l0At(t)`), horizontal reference lines at slowdown and stop triggers (amber, rose), and `admitted writes/s` on a second axis (drops to `sustainable` after `tSlow`). B-tree: series `WAL since checkpoint (GB)` as a sawtooth with period `C` (pure function of `t mod C`) and a reference line at `max_wal_size`. All values through `finite()`. No animation under `prefers-reduced-motion`.

### 2.8 Events (each failure explains why)
Emit exactly the ones that apply:
- Compaction debt: `Compaction needs {need} MB/s ({ingest} MB/s ingest × (WA {WA} − 2)) but the budget is {budget} MB/s. L0 grows by {l0Growth×60} files/min: slowdown after {tSlow}, stop after {tStop}. The budget sustains only {sustainable} writes/s.`
- Stopped: `L0 reached {stopTrig} files: the engine stops accepting writes until compaction catches up. Writes now arrive in bursts between stalls; p99 is unbounded.`
- Triggers disabled: `Stalls are disabled, so debt turns into read amplification: {runs} sorted runs per read, {pointIO} I/O per lookup. Recovering needs {debtGB} GB of compaction.`
- Tiered: `Tiered compaction writes each byte ~{L} times instead of ~{L·(T+1)/2}, but reads may check {runs} runs and a full compaction can briefly need 2× space.`
- Bloom off: `No Bloom filters: every lookup reads a block from each of {runs} runs.`
- Tombstones: `This scan reads {visited} entries to return {scanLen} live rows ({tau}% deleted). Tombstones stay until compaction drops them at the bottom level; meanwhile every read pays for them ({scanMs} ms per scan, {scanCores} cores).` Range tombstone: `A range tombstone covers the deleted span with one entry per run: {visited} entries.`
- Non-HOT (B-tree): `Updates {reason: "change an indexed column" | "have no free space on the page (fill factor 100%)"}, so each one writes a new heap tuple and a new entry in all {k} indexes. Dirty pages per checkpoint: {dirty}; vacuum must clean {deadIdx} dead index entries/s.`
- FPI: `full_page_writes: the first change to each page after a checkpoint logs the whole 8 KB page. {fpiMBps} MB/s of WAL is page images, {recMBps} MB/s is row changes.`
- WAL-forced checkpoints: `WAL reaches max_wal_size ({maxWal} GB) after {C} s, before checkpoint_timeout ({timeout}): checkpoints run every {C} s, restarting full-page images each time.`
- Checkpoint behind: `The checkpoint must write {need} MB/s but the background budget is {budget} MB/s: it can't finish within its interval, backends evict dirty pages themselves and write latency rises.`
- Recovery: `A crash now replays ~{walGB} GB of WAL: about {recoveryS} s before the database accepts connections.`
- fsync ceiling: `Each commit waits for its own fsync ({fsyncMs} ms) on one log: at most {fsyncCeil} commits/s. Offered {writes}/s → queue grows without bound. Group commit shares one fsync across all commits waiting.`
- Async: `Async commit acknowledges before the WAL is flushed: a crash loses up to ~{lossWindow} acknowledged commits, but the database stays consistent.`
- No fsync: `Without fsync the OS decides when data reaches the disk. An OS crash or power loss can lose ~{lossWindow} commits and leave torn or out-of-order pages that WAL replay cannot fix.`
- Device saturated: `Device at {devUtil}%: background writes ({devWrite} MB/s) and reads ({readIops} IOPS) exceed {device}.`
- Wear: `{devWrite} MB/s of writes is {dwpd} drive writes per day on a {DRIVE_TB} TB SSD rated ~1 DWPD.`
- Scan CPU saturated: `Scans need {scanCores} cores; the node has {CORES}.`

### 2.9 Failure presets (buttons above the canvas; each sets canvas state + params, resets all else to defaults)

| Preset (name) | Real incident / trap | Settings | What the user sees *(computed with 2.5, indicative)* |
|---|---|---|---|
| **Compaction debt → write stall** | Data/Infra lens; RocksDB write stalls, CockroachDB "inverted LSM" before admission control | LSM · leveled · qps 25,000 · read 20% · budget 150 MB/s · value 400 B · D 500 GB · T 10 · Local NVMe | `ingest = 20k × 424 B ≈ 8.5 MB/s`; `L = 5`, `WA = 29.5`; `need ≈ 233 MB/s` vs 150 → `cover ≈ 0.64`; L0 grows ≈ 2.8 files/min: slowdown at ≈ 5.6 min, **stop at ≈ 11.3 min**; sustainable ≈ 12.9k writes/s. Tiered → `WA = 7`, need ≈ 42 MB/s, no stall, but 29 runs and 2× space. Budget 300 → no stall. Triggers disabled → no stall, L0 ≈ 47 files at 15 min and climbing. |
| **Tombstone graveyard** | Discord 2017: a channel with one live message behind millions of deleted ones took ~20 s to load | LSM · leveled · qps 50 · read 100% · Range scans · scan 50 · τ 99.999% | `visited = 50 / 1e-5 = 5M` entries, `scanMs ≈ 10 s` (capped label `>5 s`), scans need ≈ 500 cores of 16 → CPU saturated. τ 99% → 5,000 entries, ≈ 11 ms. Range tombstone → ≈ 59 entries (50 live + 9 runs). |
| **Index-heavy updates on Postgres** | SaaS lens; Uber 2016 write amplification (every index rewritten on non-HOT updates) | B-tree · qps 5,000 · read 0% · value 200 B · D 1,000 GB · hot set 10% · k 8 · indexed column changed · ff 100 · timeout 5 min · max_wal_size 256 GB · FPW on · Provisioned network SSD · budget 1,000 | Logical 1 MB/s → checkpoint ≈ 300 MB/s + FPI ≈ 300 MB/s + records ≈ 4 MB/s: **WA ≈ 540×**, device ≈ 61% busy, ≈ 14 DWPD. Turn off "indexed column changed" and set ff 90 → HOT: ≈ 79 MB/s, WA ≈ 70. Then timeout 30 min → ≈ 61 MB/s, recovery ≈ 280 s (vs ≈ 60 s). max_wal_size 16 GB (non-HOT) → WAL-forced checkpoints every ≈ 40 s, WA ≈ 700. |
| **fsync per commit on network disk** | SaaS lens; a home-grown append log that fsyncs each write under a mutex | B-tree · qps 4,000 · read 0% · commit `fsync per commit` · Baseline network SSD · value 200 B · D 50 GB · hot set 1% · ff 90 · indexed column off (HOT, so checkpoint traffic stays ≈ 5 MB/s and the fsync ceiling is the only bottleneck) | `fsyncCeil = 1,000 commits/s` < 4,000 offered → commit p99 `>5 s (saturated)`. Group commit → p99 ≈ 2 ms + queueing. Async → ≈ 0.05 ms, loses ≈ 2,400 acked commits on crash. No fsync → loses ≈ 120,000 + corruption risk. |

(Two traps are reachable without a preset: **bloom filters off** on a point-lookup workload with 20 L0 files multiplies read I/O by ~25; **`max_wal_size` 1 GB** on any busy B-tree turns checkpoints into a continuous storm.)

Reset (built-in) calls `onReset` to restore defaults. Presets display a one-line caption under the buttons.

---

## 3. Cloud & Open-Source Deep Comparison (`<TradeoffMatrix />`)

`category` values: `Managed database (storage layer)`, `Embedded engine`, `Wide-column / KV server`, `Relational engine (self-run)`. Providers: `aws`, `azure`, `gcp`, `oss`. Facts marked *(verified Dec 2026)* were read in this session; everything else is *(unverified)*. No prices in cells.

Different axis from earlier matrices: Aurora, DynamoDB, Cosmos DB, Spanner, Bigtable, Cassandra/Scylla, CockroachDB appear here only for **engine family, what background work exists, how it fails when it falls behind, and what you can tune**, not replication, partitioning, caching, fleet ops, clocks or isolation.

### 3.1 Criteria

| key | label | kind | unit | higherIsBetter | description |
|---|---|---|---|---|---|
| `family` | Engine family | text | | | B-tree, LSM, log-structured storage service |
| `background` | Background work | text | | | Compaction, checkpoint, vacuum, page cleaning |
| `writeAmp` | Write efficiency | rating | | true | 5 = lowest write amplification for random updates |
| `readAmp` | Read efficiency | rating | | true | 5 = fewest I/Os per point read / scan |
| `spaceAmp` | Space efficiency | rating | | true | 5 = smallest footprint per live byte |
| `behind` | When background falls behind | text | | | Stall, throttle, bloat, p99 spikes |
| `knobs` | What you can tune | text | | | Exposed storage knobs |
| `ops` | Ease of running | rating | | true | 5 = nothing to tune |

### 3.2 Options (values; `notes` in 3.3)

| id | name | provider | category | family | background | writeAmp | readAmp | spaceAmp | behind | knobs | ops |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `aurora` | Aurora (MySQL / PostgreSQL) | aws | Managed database (storage layer) | B-tree compute; log-structured storage service *(unverified)* | Storage nodes apply redo; no checkpoint writes from compute *(unverified)* | 4 | 3 | 3 | Storage I/O billed/throttled; compute buffer pool misses | Instance size; I/O-Optimized vs Standard *(unverified)* | 5 |
| `dynamodb` | DynamoDB | aws | Managed database (storage layer) | B-tree per partition + replicated log *(unverified)* | Hidden | 3 | 4 | 3 | Hidden behind partition throughput limits (M01) | None | 5 |
| `rds-pg` | RDS / Azure / Cloud SQL for PostgreSQL | aws | Relational engine (self-run) | Heap + B-tree indexes + WAL *(verified, PG docs)* | Checkpointer, bgwriter, autovacuum | 2 | 4 | 3 | Checkpoint spikes, WAL growth, bloat | `checkpoint_timeout`, `max_wal_size`, fillfactor, autovacuum *(verified names)* | 3 |
| `cosmos` | Cosmos DB | azure | Managed database (storage layer) | Latch-free Bw-tree on log-structured store *(unverified)* | Hidden | 4 | 4 | 3 | RU throttling (429) | Indexing policy (exclude paths) *(unverified)* | 5 |
| `hyperscale` | Azure SQL Hyperscale | azure | Managed database (storage layer) | B-tree compute + log service + page servers *(unverified)* | Page servers replay log *(unverified)* | 3 | 3 | 3 | Log rate governance *(unverified)* | Service tier | 4 |
| `bigtable` | Bigtable | gcp | Wide-column / KV server | LSM (memtable + SSTables on Colossus) *(unverified)* | Minor/major compactions *(unverified)* | 4 | 3 | 4 | Latency during heavy compaction; deletes cost until compaction *(unverified)* | GC policy per column family | 4 |
| `spanner` | Spanner | gcp | Managed database (storage layer) | Log-structured (Ressi) on Colossus *(unverified)* | Hidden compaction | 4 | 3 | 4 | Hidden; hot-split behaviour (M01) | None | 5 |
| `alloydb` | AlloyDB for PostgreSQL | gcp | Managed database (storage layer) | PG compute + log-processing storage *(unverified)* | Storage layer materialises pages from WAL *(unverified)* | 3 | 4 | 3 | Hidden checkpoint load *(unverified)* | PG knobs (subset) | 4 |
| `rocksdb` | RocksDB | oss | Embedded engine | LSM (leveled default; universal, FIFO) *(verified, wiki)* | Flush + compaction threads | 4 | 3 | 4 (leveled) | L0 / pending-bytes **write stalls** *(verified, wiki)* | Hundreds: triggers, rate limiter, bloom bits, `dynamic_level_bytes` (default since 8.4) *(verified)* | 2 |
| `pebble` | Pebble (CockroachDB) | oss | Embedded engine | LSM, RocksDB-compatible format *(unverified)* | Compaction; L0 sublevels *(verified, search: L0 sublevels as AC signal)* | 4 | 3 | 4 | Admission control throttles writes at read amp 20 *(verified, 2022)* | Via CockroachDB settings | 3 |
| `innodb` | MySQL InnoDB | oss | Relational engine (self-run) | Clustered B+tree, redo log, doublewrite *(verified: doublewrite named by Meta 2016)* | Page cleaners, purge | 2 | 4 | 2 | Checkpoint age / sync flush stalls *(unverified)* | `innodb_log_file_size` / redo capacity, `innodb_io_capacity`, `innodb_flush_log_at_trx_commit` *(unverified)* | 3 |
| `myrocks` | MyRocks | oss | Relational engine (self-run) | RocksDB under MySQL *(verified)* | Compaction | 5 | 3 | 5 | Write stalls; range reads slower than InnoDB *(PVLDB 2020 abstract, not read)* | RocksDB options | 2 |
| `cassandra` | Cassandra / ScyllaDB | oss | Wide-column / KV server | LSM (STCS, LCS, TWCS; UCS in Cassandra 5, ICS in Scylla) *(unverified)* | Compaction per table | 4 | 3 | 3 | Pending compactions, tombstone warnings/failures on reads *(unverified thresholds)* | Compaction strategy per table, throughput cap | 2 |
| `wiredtiger` | WiredTiger (MongoDB) | oss | Embedded engine | B-tree with MVCC, copy-on-write checkpoints *(unverified)* | Checkpoint every 60 s, eviction *(unverified)* | 3 | 4 | 4 (compression) | Eviction stalls application threads *(unverified)* | Cache size, compression | 3 |
| `lmdb` | LMDB / bbolt | oss | Embedded engine | Copy-on-write B+tree, no WAL *(unverified)* | None (free-page reuse) | 2 | 5 | 2 | Single writer; long readers block page reuse *(unverified)* | Map size | 4 |

(`rds-pg` is listed under `aws` but its note covers Azure Database for PostgreSQL and Cloud SQL too; footnote says so.)

### 3.3 Notes (expandable per row; render all)

- **Aurora:** Compute instances ship redo records to a distributed storage layer that materialises pages, so the compute node does not write dirty pages or full-page images; checkpoint spikes largely disappear from the client's view *(unverified, from Aurora papers; not read this session)*. You still pay for I/O on the Standard configuration and for buffer-pool misses *(unverified)*. Engine-level traps that remain: non-HOT updates still write every index (Postgres-compatible), and long commit latency is a cross-AZ quorum write rather than a local fsync.
- **DynamoDB:** No storage knobs. The ATC 2022 paper (M01 reading) describes per-partition replicas with a write-ahead log and B-tree *(unverified detail, recall)*. The engine choice is invisible; what leaks through is item size (WCU per 1 KB) and partition throughput, not compaction.
- **RDS / Azure / Cloud SQL for PostgreSQL:** Same engine as the SaaS lens. Defaults `checkpoint_timeout = 5 min`, `max_wal_size = 1 GB`, `checkpoint_completion_target = 0.9`, `full_page_writes = on` *(verified, PG docs)*; managed services often raise `max_wal_size` *(unverified per provider)*. "checkpoints are occurring too frequently" in the log means WAL-forced checkpoints *(verified, `checkpoint_warning`)*. Lower `fillfactor` on update-heavy tables and avoid indexing frequently updated columns to keep updates HOT.
- **Cosmos DB:** The storage engine is not tunable; write cost appears as request units, and every indexed path raises the RU charge of a write *(unverified)*. Excluding unneeded paths from the indexing policy is the equivalent of dropping secondary indexes on a B-tree.
- **Azure SQL Hyperscale:** Separates a log service from page servers that apply the log, similar in spirit to Aurora *(unverified)*. Log generation rate is governed per tier, so bulk loads hit a log-rate cap rather than a checkpoint spike *(unverified)*.
- **Bigtable:** An LSM on a distributed file system: writes go to a memtable and commit log, minor compactions flush, major compactions rewrite and finally drop deleted data *(unverified wording; Bigtable OSDI 2006, not read)*. Deletes and expired cells keep costing reads until a compaction runs. Garbage-collection policies (max versions, max age) are applied at compaction *(unverified)*.
- **Spanner:** Stores data in a log-structured format on Colossus with background compaction hidden from users *(unverified)*. Large deletes and many versions are a read-cost issue for a while, similar to tombstones *(unverified)*.
- **AlloyDB:** Postgres compute with a storage layer that processes WAL into pages, reducing checkpoint and full-page-image load on the primary *(unverified)*. HOT and index advice is unchanged.
- **RocksDB:** Leveled compaction with `level_compaction_dynamic_level_bytes` (default since 8.4) keeps ~90% of data in the last level and bounds space amplification; write amplification is "often larger than 10" *(verified, wiki)*. Writes slow down at `level0_slowdown_writes_trigger`, stop at `level0_stop_writes_trigger`, and do the same at the soft/hard pending-compaction-bytes limits and when immutable memtables reach `max_write_buffer_number`; a stall in one column family stalls the whole DB *(verified, wiki)*. Default bloom 10 bits/key ≈ 1% FPR *(verified, tuning guide)*. Universal compaction can temporarily double space *(verified)*. Default trigger values (4 / 20 / 36) and pending limits (64 / 256 GB) are *(unverified)*.
- **Pebble (CockroachDB):** CockroachDB's admission control uses LSM health (L0 files and sublevels, flush throughput) as its storage overload signal and limits write admission so read amplification stays under 20 by default; in a TPC-C test throughput held at ~1,050 txn/s instead of falling from 1,200 to 400 *(verified, Cockroach Labs 2022; 2024 post via search summary)*.
- **MySQL InnoDB:** Uses a doublewrite buffer for torn-page protection (Postgres uses full-page images instead) *(doublewrite named in Meta 2016, verified; mechanism details unverified)*. Fixed page size makes compression wasteful: a 16 KB page compressed to 5 KB still occupies 8 KB *(verified, Meta 2016)*. Secondary indexes point to the primary key, so only indexes on changed columns are updated *(verified, Uber 2016)*.
- **MyRocks:** ~50% less storage than compressed InnoDB on Meta's UDB, 2× smaller than compressed and 3.5× smaller than uncompressed InnoDB on LinkBench, "orders of magnitude" fewer bytes written; lacked gap locks, online DDL, foreign keys and FULLTEXT at launch *(verified, Meta 2016)*. Range queries slower than InnoDB *(PVLDB 2020, located, not read)*.
- **Cassandra / ScyllaDB:** Compaction strategy is per table: size-tiered (write-heavy), leveled (read-heavy, ~10× write amp), time-window (TTL'd time series) *(unverified details)*. Reads that scan many tombstones log warnings and eventually fail at a threshold *(unverified defaults)*. This chapter treats tombstones as read cost only; `gc_grace` repair semantics are B2.
- **WiredTiger:** B-tree with in-memory updates, periodic checkpoints and a journal; cache pressure triggers eviction in application threads, which is its version of a write stall *(unverified)*.
- **LMDB / bbolt:** Copy-on-write B+tree with no WAL: commits write new pages up to the root and flip a meta page *(unverified)*. Single writer; a long read transaction prevents reuse of freed pages, so the file grows *(unverified)*. Good for read-heavy embedded config/state, poor for heavy random writes.

Footnote: `Indicative; verify against current vendor docs. "Verified Dec 2026" means read from the vendor documentation or a cited reading on the build date; unmarked or (unverified) cells need a check. Ratings are relative within this table. The Postgres row covers RDS, Azure Database for PostgreSQL and Cloud SQL.`

---

## 4. AI-Systems Angle (concise; render in the Cloud & AI tab)

- **Vector databases are LSM-shaped.** Milvus, LanceDB and similar systems append immutable segments/fragments and merge them in the background; deletes are bitmaps or tombstones until compaction *(unverified per product)*. Until compaction runs, queries search more segments (read amplification) and filter deleted vectors after the ANN search, so a bulk delete can hurt both latency and recall@k. Schedule compaction after bulk deletes like you would for an LSM.
- **Re-embedding a corpus is a full rewrite.** Switching embedding models rewrites every vector: on an LSM store that is ingest × WA of device writes (and space × 2 while old and new coexist); on pgvector each row update is non-HOT if the vector column is indexed, so the HNSW/IVF index and heap both churn and vacuum must clean up. Write to a new table/collection and swap, rather than updating in place.
- **Streaming state backends.** Flink and Kafka Streams keep operator state in RocksDB *(unverified for current defaults)*; feature pipelines with high-cardinality keys hit compaction debt and write stalls that show up as checkpoint timeouts and consumer lag, not as database errors.
- **KV-cache and embedding offload to SSD.** Tiered LLM serving systems that spill KV-cache blocks to local NVMe are write-heavy, short-lived data: tiered/FIFO-style layouts and DWPD budgeting matter more than read amplification *(design guidance; product specifics unverified)*.
- **Eval and trace logs.** Append-only, rarely read, TTL'd: the tiered/time-window compaction case. Leveled compaction on them burns SSD life for reads nobody makes.
- **Agent memory stores.** Many small updates to the same records (scratchpads, summaries) on Postgres: keep frequently updated fields out of indexes and use a lower fill factor so updates stay HOT.

---

## 5. Flawed Design Doc Exercise

### 5.1 The RFC (≈300 words; render with `DesignDocCritique`, `storageKey: 'mastery-13-storage-engines-rfc'`)

```ts
doc: {
  title: 'RFC-417: Durable Webhook Delivery Log',
  author: 'Marco Lindqvist, Integrations Platform',
  status: 'In review',
  date: '2026-12-04',
  reviewers: ['Storage Infra', 'Database Reliability', 'Integrations'],
  sections: [
    { heading: 'Context', blocks: [{ type: 'p', content: [
      'Customers register webhook endpoints, and we deliver about 30,000 events per second at peak. ',
      'Today pending deliveries live in a Postgres table, and the dispatcher cannot keep up during bursts. ',
      'This RFC moves the pending log to an embedded RocksDB store on each dispatcher node and keeps delivery metadata in Postgres.'
    ]}]},
    { heading: 'Pending log layout', blocks: [{ type: 'p', content: [
      'Keys are the endpoint id followed by a sequence number, so one endpoint\'s events are contiguous. ',
      { text: 'Each dispatch cycle scans an endpoint from its first key and deletes every event once the receiver acknowledges it, so the next scan starts from a short, clean prefix. ', flawId: 'queue-on-lsm-tombstones' },
      'Values hold the payload and the attempt count, compressed with LZ4.'
    ]}]},
    { heading: 'Compaction settings', blocks: [{ type: 'p', content: [
      'We use leveled compaction with default level sizing and ten-bit Bloom filters. ',
      { text: 'Load tests showed write stalls under bursts, so we raise the L0 slowdown and stop triggers to 1,000 files so ingest is never throttled; compaction catches up overnight. ', flawId: 'stall-triggers-disabled' },
      'Compaction threads are capped at four per node.'
    ]}]},
    { heading: 'Delivery metadata', blocks: [{ type: 'p', content: [
      'The Postgres deliveries table keeps one row per event with status, attempts and timestamps. ',
      { text: 'To support the dashboard we index status, endpoint_id, next_attempt_at and updated_at, and every attempt updates status, attempts, next_attempt_at and updated_at on the row. ', flawId: 'non-hot-index-churn' },
      'Rows older than 30 days are deleted by a nightly job.'
    ]}]},
    { heading: 'Durability', blocks: [{ type: 'p', content: [
      { text: 'For the peak season we set fsync = off on the metadata database; the write-ahead log still lets Postgres recover after a crash, and delivery status can be rebuilt from receiver acknowledgements. ', flawId: 'fsync-off' },
      'RocksDB writes keep the default WAL settings. ',
      'Rollout starts with the ten largest endpoints behind a flag.'
    ]}]}
  ]
}
```
(Word count ≈ 300. The builder keeps plain segments of similar length to the flaw segments so no sentence stands out.)

### 5.2 Flaws and Staff-level review comments

| id | severity | category | location | Flaw |
|---|---|---|---|---|
| `queue-on-lsm-tombstones` | critical | Tombstone scan cost | Pending log layout, sentence 2 | Queue-on-LSM: scan from the head of a range whose prefix is all tombstones; every cycle re-reads every delete since the last compaction |
| `stall-triggers-disabled` | critical | Compaction debt | Compaction settings, sentence 2 | L0 triggers raised to 1,000 to "never throttle": debt becomes unbounded read amplification and a backlog that can't clear |
| `non-hot-index-churn` | major | B-tree write amplification | Delivery metadata, sentence 2 | Four indexes on columns updated on every attempt: no HOT updates, every attempt writes a heap tuple + 4 index entries + page images |
| `fsync-off` | critical | Durability | Durability, sentence 1 | `fsync = off` with the belief that WAL still protects the database |

**Comments (Staff reviewer; `fix` is the collapsible "Suggested fix"):**

1. **`queue-on-lsm-tombstones`:** "Deleting acknowledged events doesn't remove them in RocksDB; it writes a tombstone. The 'short, clean prefix' is actually every event delivered since the last compaction reached that range, and the dispatcher scans from the first key each cycle, so it reads all of those tombstones to find the first live event. A busy endpoint delivering 2,000 events/s accumulates millions of tombstones in its prefix within an hour, and scan time grows with them, which is exactly Discord's 20-second channel load (one live message behind millions of deletes). It also gets worse as the receiver gets *faster*, because more deletes pile up ahead of the cursor." **Fix:** "Keep a per-endpoint cursor (last acknowledged sequence) and seek to it instead of scanning from the start; delete acknowledged spans with `DeleteRange` (one range tombstone per span) or let a TTL/compaction filter drop them; enable deletion-triggered compaction for tombstone-dense files. Alert on tombstones scanned per read. Or use a log (Kafka/M05) with offsets for a queue, not a KV store with deletes."
2. **`stall-triggers-disabled`:** "Write stalls are RocksDB telling you compaction can't keep up. Raising the triggers to 1,000 doesn't add compaction capacity; it lets L0 grow to hundreds of overlapping files, and every point lookup and scan must check each one (Bloom filters help lookups, not scans). With four compaction threads already behind during bursts, 'catches up overnight' assumes the backlog is smaller than one night's spare compaction budget, which nothing here measures; meanwhile read amplification makes the dispatcher slower, so the backlog grows. CockroachDB saw read amplification reach 1,000 before adding admission control and now throttles writes at 20." **Fix:** "Size compaction for peak: compaction write rate ≥ ingest × (WA − 2); raise the compaction rate limit/threads, consider universal compaction for this append-and-delete workload, and keep the default stall triggers. Push backpressure upstream (the dispatcher accepts fewer events when stalls begin) and alert on L0 file count, pending compaction bytes and stall duration rather than hiding them."
3. **`non-hot-index-churn`:** "Each delivery attempt changes three indexed columns, so Postgres can't do a HOT update: it writes a new heap tuple and a new entry in all four indexes, and leaves four dead index entries for vacuum. At 30,000 events/s with ~1.5 attempts each, that is ≈ 45,000 non-HOT updates/s and ≈ 180,000 index inserts/s, plus a full-page image for the first change to each page after every checkpoint. This is Uber's 2016 write-amplification problem on a table designed to be updated. The dashboard query that motivated the `updated_at` and `status` indexes probably runs a few times a minute." **Fix:** "Index only what the dispatcher needs (`endpoint_id, next_attempt_at` as one partial index `WHERE status = 'pending'`), drop `updated_at`/`status` indexes and serve the dashboard from an aggregate or a replica/warehouse; set `fillfactor` 80–90 on the table so updates stay HOT; partition by day and drop partitions instead of a nightly DELETE; size `max_wal_size` so checkpoints are timeout-driven."
4. **`fsync-off`:** "`fsync = off` doesn't just make commits less durable; it means Postgres never forces WAL or data pages to disk, so after an OS crash or power loss the WAL itself may be missing or out of order relative to data pages, and recovery can't repair that. The Postgres docs warn that this can cause unrecoverable data corruption *(unverified quote; check runtime-config-wal)*, which is a different outcome from losing the last few transactions. 'Rebuild from receiver acknowledgements' assumes the rest of the database (endpoints, secrets, attempts) is intact, which a corrupted cluster won't be." **Fix:** "Keep `fsync = on`. If commit latency is the problem, rely on group commit (more concurrent commits per flush, optionally `commit_delay`) or set `synchronous_commit = off` for the delivery-status transactions only: that can lose the last few hundred ms of acknowledged updates on a crash but never corrupts the database. Measure fsync latency on the volume before choosing; move to faster storage if needed."

(Flaw numbers are indicative; recompute them in the review text if RFC inputs change.)

---

## 6. Interview Drills & Back-of-the-Envelope Calculator

### 6.1 Estimation exercise (`kind: 'estimate'`, id `mastery-13-storage-engines-lsm-sizing`, difficulty `core`)

**Prompt:** "An event store on a RocksDB-style LSM ingests 10,000 writes/s of 500-byte entries (key + value) into a 2 TB dataset on 3.84 TB NVMe drives rated 1 drive write per day. Leveled compaction, size ratio T = 10, L1 = 256 MB, 10 Bloom bits per key. Use `L = ceil(log_T(D / L1)) + 1`, `WA ≈ 2 + L·(T + 1)/2`, `FPR ≈ 0.6185^bits`."

**Givens:** 10,000 writes/s · 500 B per entry · D = 2 TB (2,000,000 MB) · T = 10 · L1 = 256 MB · bloom 10 bits/key · drive 3.84 TB, 1 DWPD.

| Input id | Label | Unit | Answer | Tolerance | Hint |
|---|---|---|---|---|---|
| `ingest` | Logical ingest | MB/s | 5 | 1.2 | 10,000 × 500 B. |
| `levels` | Number of levels below L0 | levels | 5 | 1.25 | `2,000,000 / 256 ≈ 7,800`; `log10 ≈ 3.9` → 4, plus 1. |
| `wa` | Write amplification | × | 29.5 | 1.3 | `2 + 5 × 11/2`. |
| `deviceWrites` | Device write bandwidth | MB/s | 147.5 | 1.3 | Ingest × WA. |
| `dwpd` | Drive writes per day | DWPD | 3.3 | 1.3 | `147.5 MB/s × 86,400 s ÷ 3,840,000 MB`. |
| `fpr` | Bloom false-positive rate | % | 0.82 | 1.3 | `0.6185^10`. |

**Solution (step-by-step check):**
1. Ingest: `10,000 × 500 B = 5 MB/s`.
2. Levels: `2,000,000 MB ÷ 256 MB ≈ 7,812`; `log10(7,812) ≈ 3.89` → `ceil = 4`; `L = 5` (L1 256 MB … L5 2.56 TB).
3. WA: each byte is written to WAL (1), flushed to L0 (1), and rewritten about `(T + 1)/2 = 5.5` times per level on average: `2 + 5 × 5.5 = 29.5`.
4. Device writes: `5 × 29.5 = 147.5 MB/s`, plus compaction reads of similar size.
5. Wear: `147.5 × 86,400 ≈ 12.7 TB/day ÷ 3.84 TB ≈ 3.3 DWPD`, over three times the drive rating: the drive wears out in about a third of its warranted life. Options: tiered compaction (`WA ≈ 2 + 5 = 7` → 35 MB/s, 0.8 DWPD, at the cost of more runs per read and 2× transient space), larger T, separating large values from keys (key-value separation), or write-intensive drives.
6. Bloom: `0.6185^10 ≈ 0.0082 = 0.82%`. With 4 L0 files + 5 levels, a point lookup reads ≈ `1 + 8 × 0.0082 ≈ 1.07` blocks. Without filters it would read up to 9.
7. Sanity contrast (not graded): a B-tree doing uniformly random 500 B updates on a cold working set dirties one 8 KB page per update, and with full-page images writes it twice: `≈ 2 × 8,192 / 500 ≈ 33×`. LSM write amplification is not automatically lower; LSMs win on sequential I/O, compression and space, and B-trees win when updates cluster on hot pages.

### 6.2 Defend exercises (`kind: 'defend'`; ids prefixed `mastery-13-storage-engines-`; `minWords` 80)

**D1: `engine-choice` (difficulty `core`), "LSM or B-tree for this store?"** Prompt: "You're designing storage for a device-telemetry service: 80,000 writes/s of 300-byte readings keyed by (device, timestamp), reads are 'last 24 h for one device' about 500/s, data kept 90 days then deleted. The team defaults to Postgres. Argue for an engine and compaction strategy, with numbers." Rubric:
- *Workload shape:* "Append-mostly, time-ordered within a device, range reads per device, bulk TTL deletes" / mid: "lots of writes → NoSQL" / red flag: "doesn't matter, just add indexes".
- *Amplification estimate:* "Ingest ≈ 24 MB/s; leveled WA ~25–30 → ~700 MB/s device writes; tiered or time-window compaction ~5–8×; Postgres B-tree on (device, ts) with many devices dirties a page per few rows".
- *Deletes:* "TTL by dropping whole files/partitions (time-window compaction, Postgres partitions dropped daily) instead of row deletes and tombstones".
- *Reads:* "Range scans per device: few runs per scan matter more than Bloom filters; cache recent data".
- *Operational:* "Compaction budget and stall alerts as capacity metrics; SSD DWPD check; managed alternative (Bigtable/Keyspaces/Timestream) vs self-run".
Model answer: LSM with time-window/tiered compaction keyed by (device, ts), or Postgres with daily partitions and BRIN/composite index if a team must stay on Postgres; numbers for WA and DWPD; TTL by dropping files/partitions; alert on L0 files and pending compaction bytes.

**D2: `checkpoint-sawtooth` (difficulty `core`), "p99 write latency spikes every few minutes on Postgres."** Prompt: "A Postgres 16 primary on network SSD shows commit p99 rising from 3 ms to 80 ms in a sawtooth, worst just after each spike starts, and WAL volume is 4× the logical change rate. Diagnose and fix." Rubric:
- *Mechanism:* "Checkpoints: the first change to each page after a checkpoint writes a full-page image (WAL burst right after each checkpoint), and checkpoint writes compete for device bandwidth" / mid: "autovacuum" without evidence / red flag: "turn off full_page_writes".
- *Evidence:* "`pg_stat_checkpointer` / `pg_stat_bgwriter` requested vs timed checkpoints, 'checkpoints are occurring too frequently' log lines, WAL bytes per minute, device utilisation".
- *Fix:* "Raise `max_wal_size` so checkpoints are timeout-driven, lengthen `checkpoint_timeout` within RTO, keep `checkpoint_completion_target` 0.9, make updates HOT (fillfactor, fewer indexes on hot columns), faster or provisioned storage".
- *Trade-off:* "Longer intervals mean longer crash recovery: estimate replay time = WAL per interval ÷ replay rate and compare with RTO".
- *Torn pages:* "Explains why FPW exists and when it can be safely off (storage with atomic 8 KB writes / copy-on-write filesystems), and that most cloud volumes don't guarantee it".
Model answer: WAL-forced checkpoints from a too-small `max_wal_size` plus FPI bursts; raise `max_wal_size` to cover a full `checkpoint_timeout` of WAL, set timeout 15 min after checking recovery time, reduce index churn, confirm with checkpoint stats and WAL rate.

**D3: `write-stall-3am` (difficulty `staff`), "RocksDB-backed service stalls writes at 3 a.m."** Prompt: "A stateful service on RocksDB (leveled, defaults) starts logging 'Stalling writes because of too many L0 files' during a nightly bulk import; p99 goes from 2 ms to 4 s and upstream queues back up. A teammate proposes raising the L0 triggers. Walk through diagnosis, the immediate mitigation, and the long-term fix." Rubric:
- *Mechanism:* "Ingest × (WA − 2) exceeds compaction throughput; L0 accumulates; stall is backpressure" / mid: "disk is slow" / red flag: "raise the triggers and move on".
- *Diagnosis:* "Compaction stats (pending bytes, L0 files, compaction MB/s vs rate limiter), write rate vs history, device utilisation, CPU for compression".
- *Immediate:* "Throttle the bulk import (rate limit at the producer), temporarily raise compaction threads/rate limit if device has headroom, or ingest via external SST files (bulk-load path that skips memtable and L0)".
- *Long term:* "Size compaction budget for peak, choose compaction style per column family (universal for bulk/append), separate the bulk workload, alert on pending compaction bytes before stalls, admission control upstream".
- *Why not raise triggers:* "Converts stalls into read amplification and a larger debt; reads slow, recovery longer (Cockroach read amp 1,000)".
Model answer: as above; numbers: at 50 MB/s import and WA 25, compaction needs ~1.15 GB/s; either the import goes through SST ingestion or it is rate-limited to what the budget sustains.

### 6.3 Quick-check MCQ (`kind: 'mcq'`, id `mastery-13-storage-engines-amplification`, difficulty `warmup`)
**Prompt:** "Which statements about storage-engine amplification are true?" Options:
- Leveled compaction usually has lower space amplification but higher write amplification than size-tiered compaction. **(correct)** Explanation: leveled keeps one sorted run per level (~1.1× space) but rewrites data ~T/2 times per level.
- Bloom filters reduce the I/O cost of range scans in an LSM. (Wrong: they answer "is this key possibly in this file?" for point lookups; a range scan must merge every overlapping run.)
- Deleting rows in an LSM immediately makes scans over that range cheaper. (Wrong: a delete writes a tombstone that scans must read and skip until compaction removes it.)
- In Postgres, an update that changes an indexed column writes a new entry in every index on the table, not just the changed one. **(correct)** Explanation: a non-HOT update creates a new tuple at a new location, and every index must point to it (Uber 2016).
- With `full_page_writes = on`, shortening the checkpoint interval can increase WAL volume. **(correct)** Explanation: each checkpoint restarts full-page images for the first change to every page (PG docs).

---

## 7. Verified Reading Room

URLs below were fetched or located in this session (Dec 2026). None is in the Continuity Ledger. The first five are the required readings; supplementary sources follow.

1. **O'Neil, Cheng, Gawlick, O'Neil. "The Log-Structured Merge-Tree (LSM-Tree)" (Acta Informatica, 1996).** https://www.cs.umb.edu/~poneil/lsmtree.pdf *(PDF loaded; text not extractable at spec time)* · summary read: https://blog.acolyer.org/2014/11/26/the-log-structured-merge-tree-lsm-tree/ *(loaded)*
   *Takeaway:* The LSM-tree batches index changes in a memory component and migrates them to larger disk components with a rolling merge, writing multi-page blocks sequentially instead of paying a random seek per insert as a B-tree does. It worked because it turns the cost of a high insert rate from disk-arm time into sequential bandwidth, with component sizes in a geometric progression; every modern LSM (Bigtable, Cassandra, RocksDB) inherits that ratio and its compaction cost.
2. **Meta Engineering. "MyRocks: A space- and write-optimized MySQL database" (31 Aug 2016).** https://engineering.fb.com/2016/08/31/core-infra/myrocks-a-space-and-write-optimized-mysql-database/ *(loaded)*
   *Takeaway:* On Meta's user database, MyRocks used about 50% less storage than compressed InnoDB and wrote orders of magnitude less, because an LSM has no fixed-size compressed pages (a 16 KB page compressed to 5 KB still uses 8 KB in InnoDB), smaller per-row metadata, and mostly sequential writes without doublewrite. The trade was compaction work, slower range reads and missing features (gap locks, online DDL), which Meta accepted for one huge tier while keeping InnoDB elsewhere.
3. **Klitzke (Uber). "Why Uber Engineering Switched from Postgres to MySQL" (26 Jul 2016).** https://www.uber.com/blog/postgres-to-mysql-migration/ *(loaded)*
   *Takeaway:* Postgres indexes point at physical tuple locations, so an update that creates a new tuple must write every index even if their columns didn't change, and every one of those writes also goes to WAL; a few-byte logical update became several page writes and a WAL stream Uber's links couldn't carry. It shows that a B-tree engine's write amplification is set by the index design and the update path, not by the B-tree alone (InnoDB's primary-key-pointing secondaries avoid it).
4. **Bhola (Cockroach Labs). "Here's how CockroachDB keeps your database from collapsing under load" (6 Jun 2022).** https://www.cockroachlabs.com/blog/admission-control-in-cockroachdb/ *(loaded)*
   *Takeaway:* When ingest outpaces compaction, read amplification in the Pebble LSM rises (to 1,000 in past overloads) and nodes slow until they fail liveness; admission control throttles writes with byte tokens computed from L0 flush and compaction rates so read amplification stays under 20. In TPC-C, throughput held at ~1,050 txn/s instead of falling from 1,200 to 400 within ten minutes: compaction debt has to be paid by limiting writes somewhere, and doing it deliberately beats letting the LSM invert.
5. **Vishnevskiy (Discord). "How Discord Stores Billions of Messages" (13 Jan 2017).** https://discord.com/blog/how-discord-stores-billions-of-messages *(loaded; distinct from the excluded 2023 "trillions" post)*
   *Takeaway:* A channel whose only remaining message sat behind millions of deleted ones took about 20 seconds to load, because Cassandra had to read every tombstone, causing 10-second GC pauses. Discord fixed it with application-side tracking of empty buckets and a shorter tombstone lifetime: in an LSM, deletes are writes that every subsequent scan pays for until compaction removes them.

Supplementary (loaded): RocksDB wiki "Write Stalls": https://github.com/facebook/rocksdb/wiki/Write-Stalls · RocksDB wiki "Leveled Compaction": https://github.com/facebook/rocksdb/wiki/Leveled-Compaction · RocksDB "Tuning Guide": https://github.com/facebook/rocksdb/wiki/RocksDB-Tuning-Guide · PostgreSQL docs "WAL Configuration": https://www.postgresql.org/docs/current/wal-configuration.html.

Considered and not cited as required readings: Matsunobu, Dong, Lee "MyRocks: LSM-Tree Database Storage Engine Serving Facebook's Social Graph" (PVLDB 13(12), 2020): https://www.vldb.org/pvldb/vol13/p3217-matsunobu.pdf (located by search, not read) · Dong et al. "Optimizing Space Amplification in RocksDB" (CIDR 2017): https://www.cidrdb.org/cidr2017/papers/p82-dong-cidr17.pdf (PDF loaded, text not extractable) · Cockroach Labs "Admission Control in CockroachDB: How It Protects Against Unexpected Overload" (2024): https://www.cockroachlabs.com/blog/admission-control-unexpected-overload/ (search summary only) · Bigtable (OSDI 2006), WiscKey (FAST 2016), Monkey (SIGMOD 2017), Aurora (SIGMOD 2017) papers (not fetched; free for M14/M21).

---

## 8. Builder notes and deliberate deviations

- Folder `src/chapters/mastery/13-storage-engines/`, registry entry `id: 'mastery-13-storage-engines'`, `book: 'mastery'`, `number: 13`, title `Storage Engines: LSM vs B-Tree, WAL, Compaction`. Tabs (storageKey `mastery-13-storage-engines-tabs`): Core & Simulator · Cloud & AI Map · Design Doc Critique · Interview Drills · Real-World Blogs.
- Core & Simulator tab: the B-tree vs LSM table from section 1 as a compact `<table>`, the three trade-offs as a short list, then Storage Engine Lab. Keep the brief under one screen.
- Copy the shape of `ddia/06-replication` (`Simulator.tsx` with presets + Advanced `<details>` with three sub-headings). Node labels switch with the engine; ids stay fixed so presets and edges don't change.
- Controls that don't apply to the current engine are disabled with `disabledText` (`n/a (B-tree)`, `n/a (LSM)`), not hidden, so the layout doesn't jump.
- Deliberate deviation 1: the LSM write-amplification formula is the textbook average (`(T+1)/2` per level), not a per-level simulation; space amplification for tiered is shown as the 2× transient peak, not a steady-state value.
- Deliberate deviation 2: compaction debt is modelled as linear L0 growth at the uncovered share of flushes; real engines also stall on pending compaction bytes and memtable count. Both are named in the matrix note and events but not modelled separately.
- Deliberate deviation 3: the B-tree workload is updates only (no inserts) so it doesn't re-teach M07's random-insert case; page splits and fill factor appear through HOT eligibility only.
- Deliberate deviation 4: `fsync per commit` assumes one serialized log writer; Postgres itself group-commits concurrent transactions, so the preset is framed as a home-grown append log. The B-tree engine node label shows `custom log` in that preset.
- Deliberate deviation 5: matrix cells marked *(unverified)* must be verified or removed before shipping; Aurora, DynamoDB, Cosmos DB, Hyperscale, Bigtable, Spanner, AlloyDB, WiredTiger and LMDB internals and all RocksDB numeric defaults (4/20/36, 64/256 GB, 64 MB memtable) are from memory. Device constants (bandwidth, IOPS, fsync ms) and `ASYNC_WINDOW_S` / `NOFSYNC_WINDOW_S` are indicative and from memory.
- All ids and storage keys prefixed `mastery-13-storage-engines-`.

## 9. Build deviations (recorded at build time)

- All preset numbers were recomputed from the built `sim.ts`. Changed in the spec: tombstone preset τ 99% scan ≈ 11 ms (was 10 ms) and range tombstone ≈ 59 entries (was ≈ 55); index preset WA ≈ 540× (was ≈ 600×), HOT + ff 90 WA ≈ 70 (was 79, which was the MB/s figure), `max_wal_size` 16 GB WA ≈ 700 (was ≈ 790). Compaction-debt, fsync and the HOT/30-minute device figures matched.
- **DWPD counts bytes written only.** The spec formula `dwpd = devWrite × 86400 / …` used `devWrite`, which for an LSM includes compaction reads (`× 2`); that disagrees with the estimate exercise (147.5 MB/s → 3.3 DWPD). The build uses a separate `wearMBps` (write bytes only) for DWPD and keeps `devWrite` for device utilisation.
- The block-cache slider is shown under "LSM engine" but also applies to B-tree point reads (`pointIO = 1 − cache`), as the spec's formula implies; its label says "Block cache / buffer pool".
- B-tree `commit p99` also adds the 50 ms slowdown penalty when `ckptBehind` (the spec's events say write latency rises but the p99 formula only penalised LSM slowdown).
- The B-tree "read amplification" bar in the triad uses `pointIO` for point reads and the number of sorted runs for scans; the triad ticks re-run the model per engine with the same parameters.
- The compaction-debt chart plots admitted writes with `sustainable` after `tSlow`; with triggers disabled it stays at the offered rate.
- Matrix cells marked `(unverified)` keep their tag in the UI; none were verified at build time.