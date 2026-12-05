# Spec: M21 · Columnar Storage, OLAP & Lakehouse Formats

- **Slug / chapter id:** `mastery-21-columnar-olap` → `src/chapters/mastery/21-columnar-olap/` (`index.tsx`, `sim.ts`, `data.tsx`, `Simulator.tsx`).
- **Type:** Primitive → pressured by `mastery-22-multitenant-analytics`. M22 applies this chapter's pruning, file layout, compaction and copy-on-write vs merge-on-read mechanics to tenancy, quotas, cost attribution and GDPR deletes without re-deriving them.
- **Synthesized sources:** DDIA 2nd Ed **Ch 4** Storage and Retrieval (column-oriented storage, column compression and bitmap/run-length encoding, sort order in column storage, writing to column stores, materialized views and data cubes) and **Ch 11** Batch Processing (dataflow, shuffles, sort-merge vs broadcast hash joins, skew) · Ford, Richards, Sadalage, Dehghani *Software Architecture: The Hard Parts* **Ch 14** Managing Analytical Data (data warehouse, data lake, data mesh) · Petrov *Database Internals* **Ch 1** (column- vs row-oriented DBMS, wide-column stores).
- **3-Lens angle:**
  - **FAANG:** Dremel/BigQuery-style columnar scans over nested data. Dremel stores each nested field as its own column with repetition and definition levels, and aggregates over trillion-row tables in seconds by pushing queries down a serving tree *(verified, Dremel summary)*. The query shape decides what a scan costs: bytes read are columns × rows that survive pruning. Joins add a second cost, the shuffle, and its size decides whether a join finishes or spills.
  - **Data/Infra:** Lakehouse table formats (Iceberg, Delta, Hudi) add snapshot isolation, file-level statistics and row-level changes on immutable Parquet in object storage. The operational problems are small files from frequent commits, compaction, snapshot/orphan-file expiry, and copy-on-write vs merge-on-read for updates. Uber's pre-Hudi snapshot ingestion re-converted 100+ TB tables to absorb ~100 GB of new data a day, and some jobs took over 20 hours *(verified, Uber 2018)*.
  - **SaaS:** Analytics on a Postgres read replica works until a whale tenant's 90-day dashboard turns into a multi-terabyte sequential scan. Then a pay-per-byte warehouse makes **partitioning and clustering billing decisions**: Shopify's first unclustered query would have cost ≈ $949,000/month at 60 requests a minute, and clustering on the filter columns cut bytes billed ~150× (75 GB → 508 MB) *(verified, Shopify 2022)*.
- **Overlap boundary (enforced):**
  - LSM vs B-tree, WAL, compaction **of OLTP engines**, RUM amplification and write stalls belong to `mastery-13-storage-engines`. Compaction here means **rewriting small immutable Parquet files into large sorted ones** for scan efficiency. Write amplification appears only for copy-on-write updates, not leveled compaction. The row-store baseline is a single Postgres replica: sequential scan vs index pages only, no engine internals.
  - Insert-time aggregation (`SummingMergeTree`, Druid rollup, Pinot upsert), insert dedup tokens, Kappa replay and atomic table swap belong to `mastery-20-ad-click-aggregation`. ClickHouse appears in this matrix only on **sparse primary index and granule pruning**, not its write model.
  - Metrics-store pricing, cardinality and Gorilla compression belong to `mastery-14-metrics-tsdb`. Exactly-once, CDC slots and watermarks belong to `mastery-19-stream-processing`: the stream writer here is just a commit interval.
  - Data skew as **write-hot partition keys** (Zipf, salting) belongs to `mastery-01-partitioning`. Here skew appears once, as an oversized **shuffle partition** in a join.
  - Object-store request ceilings, 503 Slow Down and egress belong to `mastery-11-object-storage-cdn`. This chapter counts per-file GET latency and request cost only.
  - Tenancy models, per-tenant quotas and slot reservations, cost attribution, schema contracts and GDPR deletes belong to `mastery-22-multitenant-analytics`. Here a tenant is just a filter column with a selectivity.
  - Readings must not be GitHub 2018, Cloudflare 2020 Byzantine, Dynamo, Discord trillions, AWS retries, or anything in the Continuity Ledger (Mesa, Cloudflare ClickHouse 2018, Photon, Kreps Lambda, Uber ad events are M20's).
- **Primitives used:** `ArchitectureCanvas` (controlled mode, 4 presets, Advanced drawer with four sub-groups, `renderPanel` with a Recharts "where the bytes and seconds go" chart), `TradeoffMatrix` (with `category`), `DesignDocCritique`, `ExerciseCard` (`estimate` + `mcq` + 3× `defend`).
- **Honesty rule:** Every constant (row widths, bytes per value per encoding, worker count, scan throughput, per-file open latency, LIST and manifest costs, Postgres throughput, prices) is **indicative**. Facts marked *(verified Dec 2026)* were read from the source in this session. *(unverified)* facts are from memory and must be checked before the matrix ships. The UI footnote says "indicative; verify against current docs". The simulator is a **closed-form model of one query** over one table at a steady state. It is not a query engine and does not execute anything.

---

## 1. The Mental Model (Executive Brief)

### Core problem
A SaaS product records events in one table: `event_time`, `tenant_id`, `user_id`, `revenue` and ~36 other columns. Every dashboard tile runs a query like

```sql
SELECT SUM(revenue) FROM events
WHERE event_date BETWEEN :from AND :to AND tenant_id = :t;
```

The table grows by 200 M rows a day. The query touches 3 of 40 columns and, for a typical tenant, 0.01% of rows. Analytical storage is about **not reading the other 37 columns and the other 99.99% of rows**, and about doing that cheaply enough to run thousands of times an hour.

Three layers decide what gets read:

| Layer | Skips | Granularity | Mechanism |
|---|---|---|---|
| **Column layout** | Unused columns | Column chunk | Columnar files (Parquet/ORC, warehouse-native formats) |
| **Partitioning** | Whole directories / partitions | Partition (usually a day) | Directory or catalog value, chosen at write time |
| **Clustering / sort order** | Files and row groups inside a partition | File → row group → page | Min/max statistics in the table metadata or file footers |

And two costs sit outside the scan: **planning** (finding the files: directory LISTs or manifest reads, then per-file opens) and **shuffle** (moving rows between workers for joins and group-bys).

### Why naive solutions fail at scale
1. **"Postgres has an index on `(tenant_id, date)`; just add a replica for analytics."** For a small tenant that's ~1 random 8 KB page per matching row: 600,000 rows over 30 days is ~4.9 GB of random reads, ≈ 30 s. For a whale tenant the planner switches to a sequential scan of every row in the range: 400 B × 200 M × 90 days = 7.2 TB, about an hour per query. Row stores read whole rows. Columnar stores read 3 columns, each compressed with its neighbours (DDIA Ch 4; Petrov Ch 1).
2. **"Columnar means fast, so layout doesn't matter."** Columnar removes the 37 unused columns but still reads every row of the 3 used ones: 6 B rows × 7 B = 42 GB for a 30-day typical-tenant query. Pruning by `tenant_id` needs the data **sorted or clustered by `tenant_id`** so each file's or row group's min/max range excludes other tenants. With sort, the same query reads ≈ 340 MB.
3. **"Partition by everything we filter on: `date` and `tenant_id`."** Partitions multiply. 365 days × 10,000 tenants is 3.65 M partitions, and every streaming commit writes a file into each partition it touches. With 16 writers committing every minute, that's ~134 M files a day averaging ~120 bytes. Planning and per-file opens dominate. Iceberg's docs say small files add metadata and costly file opens *(verified, Iceberg maintenance docs)*. BigQuery suggests clustering instead of partitioning when partitions would hold < ~10 GB, and caps a table at 10,000 partitions *(verified, BigQuery docs)*.
4. **"Sort order is a writer setting; set it and forget it."** A writer sorts only the batch it holds. A 1-minute micro-batch file of 700 KB sorted by tenant still contains thousands of tenants, so its min/max covers nearly the whole key range and nothing is skipped. Sorting pays off only after **compaction rewrites a partition into large files sorted across the partition** (Iceberg `rewriteDataFiles` with a sort order, Delta `OPTIMIZE ZORDER BY`, BigQuery and Snowflake automatic clustering).
5. **"Bigger files are always better."** Fewer, larger files mean less planning and fewer opens. But a copy-on-write update rewrites **every file that holds a changed row**. With 1 GB files, 10 M refund adjustments a day spread over 30 days touch every file in every hourly batch: ≈ 11.5 TB rewritten a day to change 0.8 GB. Merge-on-read writes small delete files instead and makes readers merge them until compaction. Uber hit exactly this: copy-on-write rewrote whole Parquet files and write amplification grew with the update ratio, so Hudi added merge-on-read *(verified, Uber 2018)*.
6. **"Expire everything old to save storage."** Table formats keep old snapshots for readers in flight and for time travel. Iceberg's orphan-file cleanup defaults to files older than **3 days** and warns that a shorter interval can delete files from in-progress writes and corrupt the table *(verified, Iceberg docs)*. Delta's `VACUUM` keeps 7 days by default *(verified, Delta protocol overview)*.
7. **"Joins are the engine's problem."** A broadcast join copies the small side to every worker. A 20 GB "small" dimension needs ~60 GB of hash table per executor and fails. A shuffle join moves both sides over the network: shuffling a 1 TB dimension to join it with a 19 MB filtered fact side wastes almost the whole query. Filter and prune **before** the join, broadcast whichever side is small **after** filtering, and watch per-partition shuffle size for skew (DDIA Ch 11).

### The 3 trade-offs interviewers actually probe
1. **Partition key vs cluster/sort key.** *Mid-level:* "partition on the columns we filter by." *Senior/Staff:* partition only on a low-cardinality, always-filtered column (usually day) and keep partitions large (≥ ~1–10 GB). Put high-cardinality filters (tenant, user, ad) in the **sort/cluster key**, where min/max pruning works at file and row-group granularity without multiplying files. Partition evolution (Iceberg) lets you change granularity without rewriting history.
2. **File size and commit frequency vs freshness.** *Mid-level:* "stream every minute for freshness." *Senior/Staff:* every commit adds files and a snapshot. Freshness costs planning time and opens until compaction catches up, and compaction competes with writers for commits (optimistic concurrency). Pick the commit interval from the freshness SLA. Compact to 128 MB–1 GB sorted files on a schedule, and serve sub-minute freshness from a real-time OLAP store if needed (M20).
3. **Copy-on-write vs merge-on-read.** *Mid-level:* "the table format handles updates." *Senior/Staff:* CoW rewrites whole files on every batch that touches them. Reads stay fast, but write amplification is `file size × files touched ÷ bytes changed`, often 10³–10⁵×. MoR writes delete/delta files and charges readers until compaction. Choose per table from update rate, spread over files, and the read SLA. Batch updates; don't trickle them hourly into big files.

---

## 2. Interactive Simulator Spec: "Scan Cost Lab"

One canvas. **Dashboards / API** send the query to a **query coordinator**. The coordinator plans the query against the **catalog** (Hive metastore + directory LISTs, or Iceberg/Delta manifests) and hands splits to **scan workers**. Workers read **Parquet files** from the **object store**. On the write side, an **event stream** feeds a **writer** that commits every few minutes, and a **compaction job** rewrites small files. In row mode a **Postgres replica** answers instead. In join mode workers also read a **dimension table**.

The user picks the query rate, layout, partition key, sort key and target file size, then breaks things: switch to tenant partitions with 1-minute commits, turn compaction off, query a whale tenant, push hourly updates into big copy-on-write files, broadcast a large dimension. Metrics show bytes scanned, $/query and $/month, latency split into planning, file opens and scan, files opened, and write amplification.

Fixed model assumptions (stated in the canvas description): one table, 365 days retained, **200 M rows/day**, 40 columns, **10,000 tenants**; the query sums `revenue` for one tenant over D days; **100 scan workers** at 200 MB/s each; 16 parallel writers; Parquet row groups up to 128 MB; prices are a **$5 per TB scanned** on-demand engine with a 10 MB minimum per query, plus object-store GETs at $0.0004 per 1,000 (indicative). The Postgres replica costs $4/hour (indicative).

### 2.1 Nodes

| id | label | kind | x | y | sublabel | failable |
|---|---|---|---|---|---|---|
| `dash` | Dashboards / API | client | 6 | 40 | `{qph} queries/h · D {D} d · {tenantLabel}` | no |
| `coord` | Query coordinator | service | 24 | 40 | `plan {planS}` | no |
| `catalog` | Catalog | db | 24 | 12 | `Hive metastore + LIST` / `Iceberg/Delta manifests` · `{filesCand} files tracked` | yes |
| `workers` | Scan workers (100) | service | 44 | 40 | `{par} busy · {scanS}` | yes |
| `files` | Object store (Parquet) | storage | 66 | 40 | `{filesDay}/day · avg {fileSize}` | no |
| `dim` | Dimension table | storage | 44 | 12 | `{dim}` / `idle (no join)` | no |
| `pg` | Postgres replica | db | 24 | 80 | row mode: `{path} · {latS}` ; columnar: `idle` | yes |
| `stream` | Event stream | queue | 94 | 72 | `200 M rows/day` | no |
| `writer` | Writer (16 tasks) | service | 82 | 72 | `commit every {commitMin} min · {rawFilesDay} files/day` | no |
| `compact` | Compaction | service | 66 | 80 | `on · target {T}` / rose `off` | yes |

`height = 440`. Groups: `{ id: 'read', label: 'Read path', x: 2, y: 2, w: 74, h: 56 }`, `{ id: 'write', label: 'Write path', x: 58, y: 60, w: 40, h: 34 }`. `controls.nodeFailure = true`. No `controls.partition`. `controls.qps = { min: 1, max: 3600, initial: 60, step: 1, unit: 'queries/h' }`.

### 2.2 Edges

| id | from → to | async | label |
|---|---|---|---|
| `e-dash-coord` | dash → coord | no | `{qph}/h` |
| `e-coord-catalog` | coord → catalog | no | Hive: `{lists} LISTs` ; Iceberg/Delta: `{filesCand} manifest entries` |
| `e-coord-workers` | coord → workers | no | `{splits} splits` |
| `e-workers-files` | workers → files | no | `{filesOpened} opens · {bytes} read` |
| `e-workers-dim` | workers → dim | no | broadcast: `{dim} × 100 = {bcastNet}` ; shuffle: `shuffle {shuffleBytes}` ; idle when no join |
| `e-dash-pg` | dash → pg | no | row mode only: `{path}` ; idle in columnar |
| `e-stream-writer` | stream → writer | yes | `{rowsPerCommit} rows/commit` |
| `e-writer-files` | writer → files | yes | `{rawFilesDay} files/day · {rawFileSize}` |
| `e-compact-files` | compact → files | yes | `rewrite {compactGBday} GB/day` ; CoW updates add `+{cowTBday} TB/day` ; idle/severed look when off |

Node health: `coord` is `degraded` when planning > 2 s and `critical` when planning fails (entries > 50 M). `workers` is `degraded` when opens + scan > 10 s and `critical` when a join fails (OOM or shuffle disk). `files` is `degraded` when average file size < 16 MB and `critical` when < 1 MB. `compact` shows `critical` when CoW rewrite > 1 TB/day. `pg` is `critical` when replica load ≥ 1 (queries/h × latency ÷ 3600) and `degraded` when ≥ 0.5. `catalog` killed → every query fails ("no plan") and the writer can't commit. `workers` killed → queries fail. `compact` killed → compaction treated as **off**. `pg` killed in row mode → dashboards down.

### 2.3 Controls (always visible: 5)

| # | Control | Type | Range / options | Default |
|---|---|---|---|---|
| 1 | Queries/hour | built-in `qps` slider | 1 – 3,600 | 60 |
| 2 | Layout | Segmented | `Row (Postgres replica)` · `Columnar (Parquet)` | Columnar |
| 3 | Partition key | Segmented | `None` · `event_date` · `event_date + tenant_id` | `event_date` |
| 4 | Sort / cluster key | Segmented | `None (arrival order)` · `event_time` · `tenant_id` | None |
| 5 | Target file size T | Slider (discrete) | 8 MB, 128 MB, 512 MB, 1 GB | 128 MB |

In row mode, controls 4–5 show `disabledText: 'n/a (row store)'`, and `event_date + tenant_id` is treated as `event_date` (event says list-partitioning 10,000 tenants isn't practical in Postgres).

### 2.4 Advanced drawer (`<details>`, collapsed; four sub-groups)

**Query**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Days queried D | Slider (discrete) | 1, 7, 30, 90, 365 | 30 | Candidate rows/files |
| Tenant queried | Segmented | `Typical (0.01%)` · `Mid (1%)` · `Whale (20%)` | Typical | Selectivity s |
| Encoding | Segmented | `Plain + Snappy` · `Dictionary + RLE + Zstd` | Dictionary | Bytes/row, file counts |

**Ingest & table format**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Commit interval | Slider (discrete) | 1, 15, 60 min, daily batch | 15 min | Raw files/day |
| Compaction (hourly, sorts by the sort key) | Toggle | on / off | on | Files/day, sort effectiveness |
| Table format | Segmented | `Hive directories (LIST + footers)` · `Iceberg / Delta (manifest stats)` | Iceberg / Delta | Planning, files opened |

**Join** (joins the filtered events to a dimension on `customer_id`)

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Join strategy | Segmented | `No join` · `Broadcast dimension` · `Shuffle both sides` | No join | Join time, failure |
| Dimension size | Slider (discrete) | 10 MB, 1 GB, 20 GB, 1 TB | 1 GB | Broadcast memory, shuffle bytes |

**Updates** (late refunds rewrite `revenue` on random rows of the last 30 days, applied in 24 hourly batches)

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Row updates/day U | Slider (discrete) | 0, 100k, 10 M | 0 | Write amplification |
| Update mode | Segmented | `Copy-on-write` · `Merge-on-read` | Copy-on-write | Rewrite vs read merge |

(In row mode the Ingest, Join and Updates groups show `disabledText: 'n/a (row store)'`. Dimension size shows `n/a (no join)` with `No join`. Update mode shows `n/a` when U = 0.)

### 2.5 State rules and math (pure, deterministic, bounded)

`simulate = makeSimulate(params)` memoized on params. Every output passes through `finite()`. Latency displays `>1 h (saturated)` at ≥ 3,600 s. Dollars above $10 M/month display `>$10M`. File sizes below 1 KB display in bytes. Counts round to integers (`<1` shown as `<1`). A reference implementation of these rules produced every preset number below.

**Constants (indicative)**
```
DAYS_TABLE = 365 ; ROWS_DAY = 200e6 ; TENANTS = 10000
ROW_B      = 400                       // Postgres heap row, uncompressed
BROW       = { plain: 160, dict: 80 }  // compressed full row in Parquet (file sizes)
BQ         = { plain: 18,  dict: 7 }   // bytes/row for event_date + tenant_id + revenue
WRITERS = 16 ; RG_MAX = 128 MB
W = 100 ; SCAN_BPS = 200 MB/s per worker ; OPEN_MS = 20 ; BASE_MS = 300
LIST_MS = 50 per LIST (1,000 keys) ; LIST_PAR = 10
ENTRY_MS = 0.01 per manifest entry ; PLAN_BASE_MS = 100 ; DRIVER_MAX = 50e6 entries
PRICE_TB = 5 ($ per 1e12 B) ; MIN_BYTES = 10 MB ; GET_PER_1K = 0.0004 ; FOOTER_B = 8 KB
PG_SEQ_BPS = 2 GB/s ; PG_IOPS = 20000 ; PAGE_B = 8 KB ; PG_HOURLY = 4
NET_BPS = 1.25 GB/s per worker ; EXEC_MEM = 8 GB ; SHUF_P = 200 ; TASK_MEM = 4 GB ; KEY_B = 32
DEL_B = 50 ; HOURS_MONTH = 730 ; CAP_S = 3600
s = { typical: 0.0001, mid: 0.01, whale: 0.2 }
```

**Step 0: row layout (Postgres replica)**
```
days     = partition == None ? 365 : D
matched  = s · ROWS_DAY · D
seqBytes = ROWS_DAY · days · ROW_B
idxS     = matched / PG_IOPS              // one random page per matching row
seqS     = seqBytes / PG_SEQ_BPS
path     = idxS < seqS ? 'index' : 'seq scan' ; bytes = index ? matched · PAGE_B : seqBytes
latS     = min(idxS, seqS) + BASE_MS/1000
$/query  = min(latS, 86400)/3600 · PG_HOURLY ; $/month = $/query · qph · 730
load     = qph · latS / 3600              // replica-seconds of scan per second; ≥ 1 = saturated
```

**Step 1: files written (columnar)**
```
commitsDay = 1440 / commitMin ; rowsWriter = ROWS_DAY / commitsDay / WRITERS ; bytesDay = ROWS_DAY · BROW
if partition == date+tenant:
  active      = TENANTS · (1 − e^(−rowsWriter/TENANTS))          // tenants each writer touches per commit
  rawFilesDay = commitsDay · WRITERS · active
  tenantFilesDay = compaction ? max(1, ceil(s·bytesDay/T)) : commitsDay · WRITERS · (1 − e^(−s·rowsWriter))
  filesDay    = compaction ? TENANTS + bytesDay/T : rawFilesDay
else:
  rawFilesDay = commitsDay · WRITERS · max(1, ceil(rowsWriter·BROW / T))
  filesDay    = compaction ? max(1, ceil(bytesDay / T)) : rawFilesDay
fileSize = bytesDay / filesDay ; rgRows = min(ROWS_DAY/filesDay, RG_MAX / BROW)
```

**Step 2: candidates after partition pruning**
```
None:          daysCand = 365 ; filesCand = filesDay · 365 ; rowsCand = ROWS_DAY · 365 ; partsCand = 1
event_date:    daysCand = D   ; filesCand = filesDay · D   ; rowsCand = ROWS_DAY · D   ; partsCand = D
date+tenant:   daysCand = D   ; filesCand = tenantFilesDay · D ; rowsCand = s · ROWS_DAY · D ; partsCand = D
```

**Step 3: statistics pruning (sort key)**
```
default: filesPass = filesCand ; rowsRead = rowsCand
sort event_time and partition None:         // time ranges per file act like a date partition
  filesPass = filesDay · D + 1 ; rowsRead = ROWS_DAY · D + rgRows
sort tenant_id and partition ≠ date+tenant:
  compaction on  (sorted across each day):  filesPass = daysCand · min(filesDay, s·filesDay + 1)
                                             rowsRead  = daysCand · min(ROWS_DAY, s·ROWS_DAY + rgRows)
  compaction off (sorted within each raw file only):
     rf = ROWS_DAY / rawFilesDay ; rg = min(rf, RG_MAX/BROW)
     rowsRead = filesCand · min(rf, s·rf + rg)   // tiny files: rg = rf, nothing skipped
```

**Step 4: planning, opens, scan**
```
filesOpened = Hive ? filesCand : filesPass      // Hive must read every footer to see stats
bytes       = rowsRead · BQ + filesOpened · min(FOOTER_B, fileSize)
planMs      = Hive ? LIST_MS · (partsCand + filesCand/1000) / LIST_PAR
                   : PLAN_BASE_MS + filesCand · ENTRY_MS
planFail    = !Hive && filesCand > DRIVER_MAX     // "planning failed: coordinator out of memory"
splits      = max(filesOpened, rowsRead / rgRows) ; par = min(W, max(1, splits))
openS       = filesOpened · OPEN_MS/1000 / W
scanS       = bytes / (par · SCAN_BPS)
latS        = BASE_MS/1000 + planMs/1000 + openS + scanS + joinS + morS
scan$       = max(bytes, MIN_BYTES) / 1e12 · PRICE_TB ; get$ = filesOpened · GET_PER_1K / 1000
$/query     = scan$ + get$ ; $/month = $/query · qph · 730
```

**Step 5: join (if not No join)**
```
bytes += dim · BQ/BROW                           // the dimension's needed columns
broadcast: fail (OOM) if dim · 3 > EXEC_MEM ; joinS = dim · ceil(log2 W) / NET_BPS ; network = dim · W
shuffle:   shuffle = matched · KEY_B + dim ; perPart = shuffle / SHUF_P
           joinS = shuffle / (W · NET_BPS) · (perPart > TASK_MEM ? 3 : 1)   // spill
           fail ("shuffle spilled past local disk") if perPart > 10 · TASK_MEM
```

**Step 6: updates (U > 0)**
```
F30 = filesDay · 30 ; ub = U / 24
CoW: touched = F30 · (1 − e^(−ub/F30)) per batch ; rewrite/day = 24 · touched · fileSize
     WA = rewrite/day ÷ (U · BROW)
MoR: deletes/day = U · DEL_B ; window = min(D, compaction ? 1 : 30) days of deletes not yet folded
     deleteFilesInScope = 24 · WRITERS · window
     morS = deleteFilesInScope · OPEN_MS/1000 / W + U · window · 1 µs / W
```

**Bounds at slider extremes.** `T ≥ 8 MB`, `commitMin ≥ 1`, `W = 100` → no division by zero; `splits ≥ 1`. Worst case (3,600 q/h · date+tenant · 1-min commits · compaction off · Iceberg · D 365 · whale): 8.41 M files opened, 1,772 s, $3.88/query (GETs $3.36), **$10.2 M/month** → display `>$10M`. Row mode whale · None · D 365: 29.2 TB seq scan, 14,600 s → `>1 h (saturated)`, load 243 → `saturated`. `e^(−x)` with x ≥ 0 never overflows. Planning fails before entries exceed 50 M, and the event explains it instead of showing a number.

### 2.6 Metrics row (`CanvasMetric[]`, ≤ 8)

| Label | Value | Tone |
|---|---|---|
| Bytes scanned | `{bytes}` (`{rowsRead} rows × {BQ} B`) / row: `{bytes} ({path})` | ok `< 1 GB`, warn `< 100 GB`, bad |
| $ per query | `${costQ}` (`scan ${scan$} · GETs ${get$}`) | ok `< $0.01`, warn `< $0.50`, bad |
| $ per month | `${month}` at `{qph}/h` | ok `< $1k`, warn `< $50k`, bad |
| Latency | `{latS}` = `plan {planS} · opens {openS} · scan {scanS}` (+ `join`, `merge`) | ok `< 2 s`, warn `< 30 s`, bad |
| Files opened | `{filesOpened} of {filesCand}` | ok `< 1,000`, warn `< 100k`, bad |
| Avg file size | `{fileSize}` · `{filesDay}/day` | ok `≥ 64 MB`, warn `≥ 1 MB`, bad |
| Pruned | `{1 − rowsRead/rowsAll}% of rows skipped` | neutral |
| Update cost | CoW: `{rewrite} TB/day (WA {WA}×)` ; MoR: `{deletes} GB/day, +{morS} per query` ; `—` | ok `—`, warn MoR, bad CoW > 1 TB/day |

Row mode replaces "Files opened" with `Replica load {load}` (bad ≥ 1) and "Avg file size" with `Table size 29.2 TB (heap)`.

Tooltips: `bytes = rows surviving pruning × bytes per row of the queried columns`, `$ = max(bytes, 10 MB) × $5/TB + GETs`, `files/day = commits × writers × partitions touched`, `CoW rewrite = files touched × file size`, `replica load = queries/s × seconds per query`.

### 2.7 `renderPanel`
**Where the bytes and seconds go** (Recharts): two horizontal stacked bars. Bar 1, **latency**: planning · file opens · scan · join · merge-on-read (sky, amber for opens and planning when they exceed scan, rose for a failed stage). Bar 2, **bytes**: column data read vs footers/metadata vs dimension. Under the chart sits a **pruning funnel** (JSX chips): `rows in table 73 B` → `after partition {rowsCand}` → `after stats {rowsRead}` and `files {filesCand}` → `opened {filesOpened}`. All values go through `finite()`. No bar animation under `prefers-reduced-motion`.

### 2.8 Events (each failure explains why)
Emit exactly the ones that apply:
- Row seq scan: `Postgres switched to a sequential scan: the {tenantLabel} tenant matches {matched} rows, and one random page each ({idxS}) costs more than reading all {days} days of 400-byte rows ({seqBytes} at 2 GB/s = {seqS}). A row store reads every column of every row it touches.`
- Row index: `The (tenant_id, event_date) index finds {matched} rows, one random 8 KB page each: {bytes} of random reads, {latS}. Fine for small tenants; the whale's dashboard will be a sequential scan.`
- Replica saturated: `{qph} queries/h × {latS} each = {load} replica-seconds of scanning per second. Queries queue behind each other and replication lag grows on the replica.`
- No tenant pruning: `Columnar reads 3 of 40 columns, but nothing is sorted by tenant_id, so every row group's tenant range covers all tenants: {rowsRead} rows read for {matched} matching (0.01%).`
- Tenant sort works: `Compaction sorted each day by tenant_id. Min/max stats skip all but ~{filesPass/daysCand} file(s) and ~1 row group per day: {rowsRead} rows read, {pruned}% skipped.`
- Sort without compaction: `Writers sort each {rawFileSize} file by tenant_id, but each file still holds thousands of tenants, so its min/max range spans almost every tenant. Nothing is skipped until compaction sorts across the day.`
- Small files: `{commitsDay} commits/day × 16 writers × {active} tenants each = {rawFilesDay} files/day averaging {rawFileSize}. This query opens {filesOpened} files at 20 ms each over 100 workers: {openS} of opens for {bytes} of data. GETs alone cost ${get$}/query.`
- Hive partitions: (date+tenant, Hive) `The metastore now holds 10,000 tenants × 365 days = 3.65 M partitions; listing and partition-pruning metadata grows with every day.`
- Hive footers: (Hive, sort-based pruning) `Hive directories carry no file statistics, so every one of {filesCand} footers is opened to find out it can be skipped. Iceberg/Delta keep min/max in manifests and skip {filesCand − filesPass} files without opening them.`
- Planning failed: `The planner must evaluate {filesCand} manifest entries, more than the coordinator holds in memory. Compact and expire snapshots, or partition so queries track fewer files.`
- Bytes pricing: `At $5/TB, {bytes} per query × {qph}/h is ${month}/month. Clustering by the filter column, not a bigger budget, is the fix (Shopify cut a query from 75 GB to 508 MB).` (when $/month ≥ $50k)
- Big files + CoW: `{U} updates/day in hourly batches touch {touched} of {F30} files every batch. Copy-on-write rewrites each touched {fileSize} file: {rewrite}/day to change {U·80 B}, write amplification {WA}×.`
- MoR: `Merge-on-read wrote {deletes}/day of delete files instead. Queries open {deleteFilesInScope} delete files and merge them: +{morS}. Compaction folds them in daily.` (and with compaction off: `Without compaction, 30 days of deletes pile up and every query pays for them.`)
- Broadcast OOM: `Broadcasting a {dim} dimension needs ~{3·dim} of hash table on each of 100 executors (8 GB each). The join fails; shuffle it or filter the dimension first.`
- Broadcast ok: `The {dim} dimension is copied to 100 workers ({dim·100} over the network), {joinS}.`
- Shuffle: `Shuffling {shuffle} over 200 partitions ({perPart} each{, spilling to disk}). The filtered fact side is only {matched·32 B}: broadcasting it, or a runtime filter on customer_id, would avoid moving the whole dimension.`
- Shuffle failed: `{perPart} per shuffle partition exceeds local disk for spills. Raise partitions, pre-aggregate before the join, or salt the hot key.`
- Catalog down: `No catalog: queries can't be planned and the writer can't commit new snapshots. Data files are intact.`
- Compaction killed: `Compaction stopped: raw {rawFileSize} files accumulate at {rawFilesDay}/day, and the tenant sort no longer prunes.`
- Partition None: `No partition column: every query plans over all 365 days ({filesCand} files) unless the sort key prunes them.`

### 2.9 Failure presets (buttons above the canvas; each sets canvas state + params, resets all else to defaults)

Default baseline *(computed with 2.5, indicative)*: 60 q/h · Columnar · `event_date` · sort None · 128 MB · dictionary · D 30 · typical tenant · 15-min commits · compaction on · Iceberg/Delta → 125 files/day of 128 MB; query opens **3,750 files**, scans **42.0 GB**, **3.3 s**, **$0.21/query**, **$9,270/month**. Switch sort to `tenant_id` → **30 files, 340 MB, 0.50 s, $0.0017/query, $75/month**.

| Preset (name) | Real incident / trap | Settings | What the user sees *(computed, indicative)* |
|---|---|---|---|
| **Whale dashboard on the read replica** | SaaS lens: "analytics on a Postgres replica works until it doesn't" | Row · tenant Whale · D 90 · rest default | Index path would be 1.2 B random pages, so Postgres seq-scans **7.2 TB**: **≈ 1 h per query**, replica load **60** (saturated), ≈ **$175,200/month** of replica time. Typical tenant, 30 d: index path, 4.9 GB random reads, **30.3 s**. Columnar same whale query: **126 GB, 9.1 s, $0.63**; + sort `tenant_id`: **26.2 GB, 2.3 s, $0.13**. |
| **Tenant partitions + 1-minute commits** | Small-files problem (Uber HDFS NameNode pressure; Iceberg "costly file opens") | Columnar · `event_date + tenant_id` · commit 1 min · compaction off · Hive · rest default | Writers produce **133.7 M files/day averaging ~120 B**; metastore holds 3.65 M partitions. The typical tenant's 30 days = **401,100 files to open for 52 MB**: **82.7 s** (80 s of opens), **$0.16/query, almost all GETs**. Fix = `event_date` + sort `tenant_id` + compaction on: **30 files, 0.50 s**. `event_date` with 1-min commits and compaction off: **691,200 files of 694 KB, 148 s**, and sort `tenant_id` changes nothing. |
| **The $1M unclustered query** | Shopify 2022: 75 GB/query × 60 req/min ≈ $949k/month until clustered | qph 3,600 · rest default (sort None) | **42 GB/query, $0.21, $556,200/month**. Sort `tenant_id` → 340 MB, **$4,505/month (≈ 123× less)**. Partition None instead → 511 GB, **$6.77 M/month**. Plain + Snappy instead of dictionary → 108 GB, **$1.43 M/month**. |
| **Hourly MERGE into 1 GB copy-on-write files** | Uber pre-Hudi-MoR: CoW rewrites whole Parquet files; amplification grows with update ratio | U 10 M/day · Copy-on-write · T 1 GB · rest default | 480 files in the last 30 days; every hourly batch touches **all 480**: **11.52 TB rewritten/day** to change 0.8 GB (**WA 14,400×**). U 100k → still 11.52 TB/day. T 8 MB + U 100k → 0.77 TB/day but 60,000 files to open (**15.1 s**). Merge-on-read → **0.5 GB/day** of deletes, +0.18 s per query; MoR with compaction off → +5.3 s. |

(Reachable without a preset: **Broadcast a 20 GB dimension** → needs ~60 GB per executor: OOM, join fails. **Shuffle a 1 TB dimension** for the typical tenant → 1 TB shuffled, 5 GB per partition (spill), **27.3 s**, while the filtered fact side is 19 MB. **Partition None + sort `event_time`**: Iceberg/Delta skips by stats, 3.7 s; Hive opens all 45,630 footers, 11.8 s. **T 8 MB + sort `tenant_id`** → finer pruning ($6/month) but 0.7 s planning over 60,000 entries. **Kill `compact`** → baseline with sort `tenant_id` loses pruning and file count climbs to 1,536/day.)

Reset (built-in) calls `onReset` to restore defaults. Presets show a one-line caption under the buttons.

---

## 3. Cloud & Open-Source Deep Comparison (`<TradeoffMatrix />`)

`category` values: `Warehouse`, `Lake query engine`, `Table format`, `OLAP / embedded`. Providers: `aws`, `azure`, `gcp`, `oss` (Snowflake and Databricks are filed under `oss` as multi-cloud SaaS, with a note). Facts marked *(verified Dec 2026)* were read in this session. Everything else is *(unverified)*. Prices appear only in notes.

This axis differs from earlier matrices. M13 matrixed OLTP engines on amplification. M14 matrixed metrics stores on billing and cardinality. M20 matrixed aggregate serving stores on write model, dedup and atomic swap. Here every row is compared on **scan and pruning**: the pruning unit, how you control layout, what you pay for, how small files and maintenance bite, and how row-level changes work.

### 3.1 Criteria

| key | label | kind | unit | higherIsBetter | description |
|---|---|---|---|---|---|
| `pruneUnit` | Pruning unit | text | | | Smallest thing stats let you skip |
| `layout` | Layout control | text | | | Partitioning / clustering / sort |
| `billing` | Billing unit | text | | | What a scan costs |
| `maint` | Small files & maintenance | text | | | What you must run |
| `updates` | Row-level changes | text | | | CoW, MoR, deletion vectors |
| `pruning` | Pruning precision | rating | | true | 5 = fine-grained, automatic |
| `ops` | Ease of running | rating | | true | 5 = nothing to run |

### 3.2 Options (values; `notes` in 3.3)

| id | name | provider | category | pruneUnit | layout | billing | maint | updates | pruning | ops |
|---|---|---|---|---|---|---|---|---|---|---|
| `bigquery` | BigQuery | gcp | Warehouse | Partition, then clustered blocks *(verified)* | Partition by time-unit / ingestion / integer range; cluster on filter columns *(verified)* | On-demand bytes processed, 10 MB min per table and per query *(verified)*; or slots | Managed storage; ≤ 10,000 partitions/table *(verified)* | DML rewrites managed storage *(unverified)* | 5 | 5 |
| `athena` | Athena + Iceberg | aws | Lake query engine | Partition; Iceberg file stats; Parquet row groups *(unverified detail)* | Iceberg partition spec + sort order; Hive-style dirs *(unverified)* | $ per TB scanned, rounded to MB, 10 MB min *(verified)* + S3 GETs *(unverified)* | You run OPTIMIZE / VACUUM *(unverified)* | Iceberg MoR (position deletes) *(unverified)* | 4 | 4 |
| `redshift` | Amazon Redshift | aws | Warehouse | 1 MB block min/max zone maps *(verified)* | Compound or interleaved sort key (≤ 8 cols); `SORTKEY AUTO` recommended *(verified)* | Provisioned nodes or Serverless RPU-hours *(unverified)* | VACUUM to re-sort unsorted region *(unverified)* | Delete-mark + append; VACUUM reclaims *(unverified)* | 4 | 3 |
| `synapse` | Synapse serverless SQL / Fabric | azure | Lake query engine | Parquet column chunks; partition folders *(verified, general)* | `filepath()` folder elimination; Delta in Fabric *(unverified)* | Data processed incl. metadata reads + intermediate + result transfer, ≥ 10 MB/query *(verified)* | Files you manage; cost-control budgets per day/week/month *(verified)* | Delta (Fabric) *(unverified)* | 3 | 4 |
| `snowflake` | Snowflake | oss | Warehouse | Micro-partition (50–500 MB uncompressed) via column min/max *(verified)* | Natural ingest order; clustering keys + automatic clustering; clustering depth metric *(verified)* | Credits per warehouse-second + storage *(unverified)* | None; micro-partitions are automatic *(verified)* | DML via micro-partition metadata *(verified)*; rewrite of touched partitions *(unverified)* | 5 | 5 |
| `delta` | Delta Lake (Databricks / OSS) | oss | Table format | File via `add.stats` min/max/count *(verified)* | Partition columns; `OPTIMIZE ZORDER BY` / liquid clustering *(unverified)* | Engine compute only | OPTIMIZE; VACUUM (7-day default) *(verified)*; checkpoints *(verified)* | CoW or deletion vectors (soft delete without rewrite) *(verified)* | 4 | 3 |
| `iceberg` | Apache Iceberg | oss | Table format | Manifest-level partition summaries → file stats *(unverified detail)* | Hidden partitioning, partition evolution, sort order *(unverified)* | Engine compute only | Expire snapshots, delete orphans (3-day default), rewrite data files / manifests *(verified)* | CoW or MoR (position/equality deletes) *(unverified)* | 4 | 2 |
| `hudi` | Apache Hudi | oss | Table format | File groups + column-stats index *(unverified)* | Record key + partition path *(unverified)* | Engine compute only | Async compaction and clustering services *(unverified)* | CoW and MoR, record-level upserts, incremental pulls *(verified, Uber 2018)* | 3 | 2 |
| `clickhouse` | ClickHouse (MergeTree) | oss | OLAP / embedded | Granule of 8,192 rows via sparse primary index *(verified)* | `ORDER BY` key; prefix filters binary-search, others use generic exclusion *(verified)* | Servers you run or ClickHouse Cloud compute *(unverified)* | Background merges *(unverified)* | Mutations rewrite parts; lightweight deletes *(unverified)* | 4 | 3 |
| `duckdb` | DuckDB over Parquet | oss | OLAP / embedded | Parquet row group via footer stats *(unverified)* | Whatever the files have | Your laptop / one VM | None; single process | Reads files; writes new ones *(unverified)* | 3 | 5 |
| `postgres` | Postgres read replica (baseline) | oss | OLAP / embedded | Page via B-tree; BRIN block ranges *(unverified)* | Native range partitions; indexes | Replica instance-hours | VACUUM; replica lag under long scans *(unverified)* | In-place MVCC updates | 2 | 4 |

### 3.3 Notes (expandable per row; render all)

- **BigQuery:** On-demand queries are billed per byte processed: $6.25 per TiB with the first TiB free per month, rounded up to the nearest MB with a **10 MB minimum per table referenced and per query** *(verified, pricing page via search summary; check live)*. A filter on clustered columns lets BigQuery prune blocks *(verified)*. Partition types: time-unit column (hour/day/month/year), ingestion time (`_PARTITIONTIME`) and integer range; **10,000 partitions per table**; prefer clustering when partitions would hold less than ~10 GB or filters are high-cardinality *(verified, partitioned-tables docs)*. Set "maximum bytes billed" per query and custom quotas per user/project *(verified, search summary)*. The Shopify incident: 75 GB billed per query × 60/min ≈ $949k/month until the table was clustered on the two `WHERE` columns: 508 MB per query, ≈ $1,371/month *(verified, Shopify 2022)*. Dremel is the engine underneath *(verified, Dremel 2020)*.
- **Athena + Iceberg:** $5 per TB scanned, rounded up to the MB with a 10 MB minimum; failed queries free, cancelled queries billed for data scanned. AWS's own example: 3 TB of text = $15/query, gzip 3:1 = $5, Parquet + one of four columns = $1.25 *(verified, Athena pricing)*. S3 GET request charges are separate *(unverified; from memory)*, which is why 400k tiny files cost more in GETs than in scan. Iceberg tables on Athena support `OPTIMIZE … REWRITE DATA USING BIN_PACK` and `VACUUM` *(unverified; from memory)*.
- **Amazon Redshift:** Columnar 1 MB blocks with min/max per block; sorting five years by date lets a one-month predicate skip up to 98% of blocks *(verified, Redshift docs)*. Compound sort keys help prefix predicates; interleaved keys weight up to 8 columns equally but `VACUUM REINDEX` takes significantly longer. AWS recommends `SORTKEY AUTO` *(verified)*. Redshift Spectrum queries S3 at a per-TB price *(unverified)*.
- **Synapse serverless SQL / Fabric:** "Data processed" counts data read (including Parquet **metadata** reads), intermediate data moved between nodes, and **uncompressed** data returned. Microsoft's example: `SUM(population)` over 1 TB of Parquet with five equal columns processes 0.2 TB, but `SELECT *` processes **6 TB** (1 TB read + 5 TB uncompressed transfer). Rounded up to the MB with a 10 MB minimum per query. Daily/weekly/monthly budgets reject new queries once exceeded, but don't stop running ones *(verified, Microsoft docs)*. Microsoft now steers new warehouse work to Fabric *(verified, docs banner)*. $5/TB list price *(unverified)*.
- **Snowflake:** Micro-partitions hold 50–500 MB uncompressed each, with per-column value ranges; a filter touching 10% of a range ideally scans ~10% of micro-partitions. Predicates containing a subquery don't prune, even if the subquery returns a constant. Clustering depth is the average overlap depth of micro-partitions for given columns (lower is better, 0 for empty) and isn't an exact measure; query time is the real signal *(verified, Snowflake docs)*. Filed under `oss` as multi-cloud SaaS. Credit-based pricing *(unverified)*.
- **Delta Lake:** The table is a `_delta_log` of numbered JSON commit files, each "the unit of atomicity", plus Parquet checkpoints of the reconciled state. `add` actions carry per-file `stats` (count, min/max per column), which drive data skipping; `remove` actions stay as tombstones until they expire. Deletion vectors soft-delete rows without rewriting the file; readers must not return them. Unreferenced files are removed by `VACUUM` after a retention period (7 days default) *(verified, Delta PROTOCOL.md)*. The VLDB 2020 paper adds Z-ordering and automatic layout optimization *(located; PDF text not extractable at spec time)*. Planning in Delta reads the snapshot state for the whole table (checkpoint + newer commits), so small files cost metadata even when a query targets one partition *(unverified inference)*.
- **Apache Iceberg:** Every write creates a snapshot; expire snapshots regularly to drop unneeded files and keep metadata small. `deleteOrphanFiles` defaults to files **older than 3 days**; shorter intervals can delete in-progress writes and corrupt the table, and changed path strings can cause data loss. `rewriteDataFiles` compacts small files (docs example: 500 MB target, one partition date); `rewriteManifests` regroups manifests when write patterns don't match query filters. Small files mean more manifest metadata and costly file opens *(verified, Iceberg maintenance docs)*. Hidden partitioning and partition evolution change granularity without rewriting old data *(unverified; from memory)*. Commits use optimistic concurrency, so a long compaction can conflict with a streaming writer's commits *(unverified; from memory)*.
- **Apache Hudi:** Built at Uber to add upserts, deletes and incremental pulls to HDFS + Parquet. Raw-data latency fell from 24+ hours to under one hour (ingest every 10–15 min). Copy-on-write rewrites the whole base file on each update; merge-on-read writes deltas and merges asynchronously. Uber's Parquet files were ~128 MB with plans for > 1 GB *(verified, Uber 2018)*. Compaction and clustering run as table services *(unverified)*.
- **ClickHouse (MergeTree):** Rows are stored sorted by the primary key and split into **granules of 8,192 rows**; the sparse index holds one mark per granule and stays in memory. A filter on the first key column binary-searches marks (1 of 1,083 granules in the docs' example). A filter on a later key column uses generic exclusion search and selected 1,076 of 1,083 granules, nearly a full scan; it helps only when the preceding key column has low cardinality. Fixes: a secondary table, materialized view or projection with another key order; order key columns by ascending cardinality *(verified, ClickHouse docs)*.
- **DuckDB over Parquet:** The SaaS "first warehouse": one process querying Parquet on S3 or local disk, using row-group stats for pruning *(unverified; from memory)*. No concurrency story for many dashboard users.
- **Postgres read replica:** The baseline. Range partitions by day and a `(tenant_id, event_date)` index work for small tenants. Long analytical scans on a hot standby can conflict with replay and get cancelled, or delay vacuum with `hot_standby_feedback` *(unverified; from memory; M09 owns the MVCC-horizon mechanics)*.

Footnote: `Indicative; verify against current vendor docs. "Verified Dec 2026" means read from vendor documentation or a cited reading on the build date; unmarked or (unverified) cells need a check. Ratings are relative within this table.`

---

## 4. AI-Systems Angle (concise; render in the Cloud & AI tab)

- **Training data lakes are Parquet/Iceberg tables.** Dedup, filtering and mixture sampling over trillions of tokens are columnar scans. Data loaders that write one file per shard per step create the small-files problem; compact before training reads it, or loaders spend their time opening files.
- **Embeddings in columnar files.** A 1,536-dim float32 embedding is ~6 KB per row and doesn't compress like a dictionary column. Keep embeddings in their own column (or table) so metadata queries don't read them, and size row groups for the wide column, not the narrow ones.
- **Feature stores do point-in-time joins.** Training sets join labels to features "as of" each event time. Those are shuffle-heavy joins: filter by time range first, broadcast small entity tables, and watch for a single heavy entity (a whale user) making one shuffle partition the straggler.
- **Eval and trace logs.** LLM traces (prompt, response, scores, latency, model version) are wide rows queried by a few columns: model × prompt version × day. Partition by day and cluster by model/version; don't partition by experiment id, or every eval run creates thousands of tiny partitions.
- **Text-to-SQL agents on pay-per-byte warehouses.** An agent that writes `SELECT *` over an unpartitioned table spends real money per question. Set maximum bytes billed per query, expose only clustered views, and require partition filters.

---

## 5. Flawed Design Doc Exercise

### 5.1 The RFC (≈300 words; render with `DesignDocCritique`, `storageKey: 'mastery-21-columnar-olap-rfc'`)

```ts
doc: {
  title: 'RFC-2213: Customer usage analytics on the lakehouse',
  author: 'Marcus Oyelaran, Data Platform',
  status: 'In review',
  date: '2026-12-05',
  reviewers: ['Analytics Engineering', 'Finance Systems', 'SRE'],
  sections: [
    { heading: 'Context', blocks: [{ type: 'p', content: [
      'Usage dashboards query the Postgres read replica, and the largest customers now wait minutes for a 90-day view. ',
      'We will move usage events to an Iceberg table on S3 and serve dashboards and the public usage API through an on-demand query engine. ',
      'The table receives about 200 million events a day from roughly 10,000 customers.'
    ]}]},
    { heading: 'Table layout', blocks: [{ type: 'p', content: [
      'Events arrive through Kafka and a Flink job writes Parquet files with Zstandard compression. ',
      { text: 'The table is partitioned by event_date and customer_id so that every customer query reads only its own folders, and Flink commits every minute so dashboards stay fresh. ', flawId: 'tenant-partitions-small-files' },
      'Schema changes are additive and reviewed by Analytics Engineering.'
    ]}]},
    { heading: 'Query serving', blocks: [{ type: 'p', content: [
      'The public usage API runs one query per request and we expect about sixty requests a minute at launch. ',
      { text: 'The daily rollup table that backs the API is clustered by event_time, because most requests look at the last few days, and it is billed per byte scanned. ', flawId: 'cluster-wrong-key' },
      'Responses are cached for five minutes per customer and endpoint.'
    ]}]},
    { heading: 'Corrections', blocks: [{ type: 'p', content: [
      'Billing sends refund and proration adjustments up to thirty days after the event. ',
      { text: 'A job MERGEs the adjustments into the events table every hour in copy-on-write mode, with files compacted to 1 GB so that scans stay efficient. ', flawId: 'hourly-cow-big-files' },
      'Adjusted rows keep their original event_date.'
    ]}]},
    { heading: 'Maintenance', blocks: [{ type: 'p', content: [
      'Storage cost matters because the raw table grows by several terabytes a month. ',
      { text: 'A nightly job expires snapshots and deletes orphan files older than one hour, so we never pay for data nobody references. ', flawId: 'orphan-cleanup-too-aggressive' },
      'Table health is reported on the platform dashboard.'
    ]}]}
  ]
}
```
(Word count ≈ 300. Plain segments are kept similar in length to the flaw segments so no sentence stands out.)

### 5.2 Flaws and Staff-level review comments

| id | severity | category | location | Flaw |
|---|---|---|---|---|
| `tenant-partitions-small-files` | critical | Layout / small files | Table layout, sentence 2 | Partitioning by `customer_id` (10,000 values) with 1-minute commits: every commit writes a file per customer per writer. ~10⁸ tiny files a day; planning and file opens dominate every query |
| `cluster-wrong-key` | critical | Pruning / cost | Query serving, sentence 2 | Per-byte-billed API table clustered by `event_time` while every request filters by customer: no customer pruning, so each request scans the whole recent range for all customers |
| `hourly-cow-big-files` | major | Write amplification | Corrections, sentence 2 | Hourly copy-on-write MERGE of adjustments spread over 30 days into 1 GB files: each batch rewrites nearly every file in the window (terabytes/day to change < 1 GB) |
| `orphan-cleanup-too-aggressive` | major | Table maintenance / correctness | Maintenance, sentence 2 | Orphan-file deletion with a 1-hour threshold runs while Flink and MERGE jobs write: files from in-flight commits look orphaned and get deleted, corrupting the table; also kills time travel and long readers |

**Comments (Staff reviewer; `fix` is the collapsible "Suggested fix"):**

1. **`tenant-partitions-small-files`:** "Partition folders multiply. 365 days × 10,000 customers is 3.65 M partitions a year. Each 1-minute commit from each Flink writer writes a file into every customer folder it touched: at 200 M events/day and 16 writers that's on the order of 100 M files a day, most of them a few hundred bytes. A typical customer's 30-day query then opens ~400,000 files to read ~50 MB, and the planner tracks billions of manifest entries. 'Only its own folders' becomes 'only its own 400,000 objects'." **Fix:** "Partition by `event_date` only (day partitions of ~16 GB). Make `customer_id` the sort order, and run hourly compaction that rewrites each day into 256 MB–1 GB files sorted by customer, so min/max stats skip all but one or two files per day. Commit every 5–15 minutes. If the API needs fresher data than that, serve the last hour from a real-time store."
2. **`cluster-wrong-key`:** "Every API request filters on one customer, so clustering by `event_time` prunes days but not customers: each request reads every customer's rows for the range. At sixty requests a minute on per-byte pricing, that's the Shopify '$1 M query' pattern: their first query billed 75 GB per run until they clustered on the `WHERE` columns. The 5-minute cache doesn't help much, since requests are spread across 10,000 customers." **Fix:** "Partition the rollup by date and cluster by `customer_id` (then endpoint). Set maximum bytes billed on the API's service account and alert on bytes per request. For predictable cost, move the API to reserved capacity or a serving store keyed by customer (M20)."
3. **`hourly-cow-big-files`:** "Adjustments land on random rows across 30 days. With 1 GB files, the window holds ~500 files. At ~10 M adjustments a day, an hourly batch of ~400,000 touches essentially all of them (even 100k a day touches every file). Copy-on-write rewrites every touched file: ~0.5 TB per batch, ~12 TB a day, to change well under 1 GB. The writes also conflict with compaction and the streaming writer under optimistic concurrency." **Fix:** "Use merge-on-read (position deletes or deletion vectors) for the adjustments, and compact the affected days nightly. Or keep adjustments in a separate table and apply them at read time with a view. If CoW stays, batch daily and keep files in the adjustment window smaller."
4. **`orphan-cleanup-too-aggressive`:** "A file is 'orphaned' until the commit that references it lands. Flink writes files continuously and the hourly MERGE takes minutes, so anything they wrote in the last hour can be deleted before it's committed. Iceberg's default threshold is 3 days, and the docs warn that shorter intervals can delete in-progress writes and corrupt the table. Expiring snapshots aggressively also breaks time travel and long-running readers." **Fix:** "Keep orphan cleanup at ≥ 3 days. Expire snapshots by age that covers the longest reader plus a recovery window (e.g. 5–7 days), and keep a tagged snapshot for audits. Get storage savings from compaction and lifecycle rules on expired files, not from racing the writers."

(Flaw numbers are indicative. Recompute them in the review text if RFC inputs change.)

---

## 6. Interview Drills & Back-of-the-Envelope Calculator

### 6.1 Estimation exercise (`kind: 'estimate'`, id `mastery-21-columnar-olap-sizing`, difficulty `core`)

**Prompt:** "A product-analytics table receives 500 M events a day and keeps 90 days. Dashboards query one customer over 90 days. Size the scan, the bill and the file layout before choosing a partition and cluster key."

**Givens:** Parquet at 100 B per row compressed (all columns) · the dashboard query reads 3 columns totalling 10 B per row · on-demand price $5 per TB scanned · 20 dashboard queries per minute, 730 h/month · the queried customer is 0.05% of rows · clustered layout skips all but the customer's rows plus one 1 M-row row group per day · streaming ingest: 32 writers committing every 5 minutes into day partitions, no compaction.

| Input id | Label | Unit | Answer | Tolerance | Hint |
|---|---|---|---|---|---|
| `scanGB` | Bytes scanned per query, unclustered | GB | 450 | 1.2 | `500 M × 90 days × 10 B`. |
| `monthly` | Monthly bill, unclustered | $ | 1,971,000 | 1.3 | `0.45 TB × $5 × 20/min × 60 × 730`. |
| `clusteredGB` | Bytes scanned per query, clustered | GB | 1.125 | 1.3 | `(0.05% × 500 M + 1 M) × 90 × 10 B`. |
| `filesDay` | Files written per day | files | 9,216 | 1.1 | `(1,440 / 5) commits × 32 writers`. |
| `fileMB` | Average file size | MB | 5.4 | 1.3 | `500 M × 100 B ÷ 9,216`. |

**Solution (step-by-step check):**
1. Unclustered: day partitions prune to 90 days but every row of the 3 columns is read: `500e6 × 90 × 10 B = 450 GB` per query.
2. Bill: `0.45 TB × $5 = $2.25` per query; `20 × 60 × 730 = 876,000` queries/month → **≈ $1.97 M/month**.
3. Clustered by customer: `0.05% × 500 M = 250,000` matching rows/day plus one 1 M-row row group of slop → `1.25 M rows × 90 × 10 B = 1.125 GB` → **$0.0056/query, ≈ $4,900/month** (≈ 400× less).
4. Files: `288 commits × 32 writers = 9,216 files/day`, each `50 GB / 9,216 ≈ 5.4 MB`. 90 days = 829,000 files: at 20 ms per open over 100 workers, ≈ 166 s of opens per unpruned query. Compaction to 512 MB → 98 files/day.
5. Sanity (not graded): clustering helps only after compaction sorts across each day. 5 MB files sorted within themselves still hold most customers.

### 6.2 Defend exercises (`kind: 'defend'`; ids prefixed `mastery-21-columnar-olap-`; `minWords` 80)

**D1: `replica-to-warehouse` (difficulty `core`), "Leaving the read replica."** Prompt: "A 40-engineer B2B SaaS runs dashboards on a Postgres read replica. The events table is 3 TB and grows 10 GB/day. Small customers see 2 s dashboards; the top 20 customers see 60–300 s, and the replica lags during their queries. Propose the next step and say what would make you choose differently." Rubric:
- *Diagnose:* "Small tenants use the index path; whales flip to sequential scans of full 400-byte rows. Row layout, not hardware, is the limit" / mid: "add a bigger replica" / red flag: "add more indexes for each dashboard".
- *Options with costs:* "Columnar extension or ClickHouse/DuckDB on exported Parquet vs BigQuery/Snowflake vs Iceberg on S3 + Athena; ops vs per-byte cost vs freshness."
- *Layout:* "Day partitions, tenant as sort/cluster key, compaction; pre-aggregate the heaviest tiles."
- *Cost guardrails:* "Per-query byte caps, cost per tenant visible, cached tiles."
- *Freshness:* "CDC every few minutes is enough for dashboards; don't stream per-minute commits."
Model answer: explain why whales flip to seq scans, move events to a columnar store laid out by day + tenant sort, set byte caps, keep Postgres for OLTP; ClickHouse if sub-second interactive and you'll run servers, a warehouse if you won't.

**D2: `lakehouse-layout` (difficulty `staff`), "Design the 2 PB table."** Prompt: "You own a 2 PB Iceberg events table. Queries filter by time (all), by tenant (60%), by product (25%), and by user id (5%, support lookups). Writers stream from Kafka. Design partitioning, sort order, file sizes, compaction and maintenance, and explain what you'd monitor." Rubric:
- *Partition on time only:* "Day or hour, from bytes per partition; hidden partitioning; partition evolution if volume changes" / mid: "partition by tenant and product too" / red flag: "partition by user id".
- *Sort / cluster:* "Tenant then product as sort order, or Z-order/Hilbert on both; user lookups via a secondary index table or bloom filters, not layout."
- *Files & commits:* "Commit interval from freshness SLA; compaction to 256 MB–1 GB sorted files; handle compaction vs writer commit conflicts."
- *Maintenance:* "Snapshot expiry ≥ longest reader + recovery window; orphan cleanup ≥ 3 days; manifest rewrites when planning slows."
- *Monitor:* "Files per partition, avg file size, bytes scanned per query by tenant, planning time, % rows pruned."
Model answer: time partitioning + tenant/product clustering + compaction SLOs + safe maintenance + pruning metrics, with explicit trade-offs for the 5% user lookups.

**D3: `join-dies-in-prod` (difficulty `staff`), "The join that worked in staging."** Prompt: "A nightly Spark job joins 30 days of events (40 TB) to a `customers` table. In staging it ran in 20 minutes. In production `customers` grew to 25 GB, the job switched from broadcast to sort-merge, and now one task runs for 3 hours and the job sometimes fails with disk-full errors. Explain and fix." Rubric:
- *Why broadcast stopped:* "Broadcast threshold / executor memory: a 25 GB hash table on every executor isn't feasible" / mid: "increase executor memory".
- *Why one task:* "Join-key skew: one enterprise customer's events land in one shuffle partition; spill to disk until it runs out" / red flag: "add more executors" with no skew explanation.
- *Shrink the shuffle:* "Project only needed columns, filter and pre-aggregate events per customer per day before the join, prune by partition."
- *Fix skew:* "Adaptive skew-join splitting, salting the hot key, or broadcast the filtered customer subset."
- *Verify:* "Shuffle bytes and max/median task duration in the stage metrics as alerts."
Model answer: broadcast limit explained, skewed shuffle partition identified, pre-aggregate + project before joining, AQE skew handling or salting, and stage-level shuffle metrics.

### 6.3 Quick-check MCQ (`kind: 'mcq'`, id `mastery-21-columnar-olap-truths`, difficulty `warmup`)
**Prompt:** "Which statements are true?" Options:
- Converting a table to Parquet reduces bytes scanned for `SUM(revenue) WHERE tenant_id = X` to roughly the tenant's share of the table. (Wrong: it removes unused columns; skipping other tenants' rows needs sorting/clustering by `tenant_id`.)
- Sorting each 1-minute micro-batch file by `tenant_id` lets min/max statistics skip most files for a single-tenant query. (Wrong: each small file still holds many tenants, so its range spans almost all of them.)
- With copy-on-write, the bytes rewritten per update batch depend on how many files the updated rows are spread across and on the file size. **(correct)** Explanation: every touched file is rewritten whole.
- Deleting orphan files older than one hour is safe as long as no snapshot references them. (Wrong: files from in-progress writes aren't referenced yet; Iceberg defaults to 3 days and warns about corruption.)
- On a per-byte-billed engine, `SELECT *` can cost more than reading the compressed files, because some engines also count uncompressed data transferred. **(correct)** Explanation: Synapse serverless counts 1 TB read + 5 TB transferred = 6 TB for `SELECT *` over 1 TB of 5:1 Parquet.
- ClickHouse's sparse primary index prunes equally well on any column of the `ORDER BY` key. (Wrong: non-prefix columns use generic exclusion search, which skips little when earlier key columns have high cardinality.)

---

## 7. Verified Reading Room

URLs below were fetched or located in this session (Dec 2026). None is in the Continuity Ledger. The first five are the required readings; supplementary sources follow.

1. **Melnik, Gubarev, Long, Romer, Shivakumar, Tolton, Vassilakis (Google). "Dremel: Interactive Analysis of Web-Scale Datasets" (VLDB 2010; CACM 54, 2011).** https://research.google/pubs/dremel-interactive-analysis-of-web-scale-datasets/ *(abstract loaded; mechanics from the Morning Paper summary: https://blog.acolyer.org/2015/01/26/dremel-interactive-analysis-of-web-scale-datasets/, loaded)* · retrospective: "Dremel: A Decade of Interactive SQL Analysis at Web Scale" (PVLDB 2020): https://research.google/pubs/dremel-a-decade-of-interactive-sql-analysis-at-web-scale/ *(abstract loaded)*
   *Takeaway:* Dremel shreds nested records into one column per field path and stores repetition and definition levels so records can be reassembled, then aggregates over trillion-row tables in seconds by pushing queries down a multi-level serving tree. It worked because columnar storage cut the bytes read per query and the tree parallelised aggregation; the retrospective credits disaggregated storage and compute and in-situ analysis as the principles BigQuery was built on.
2. **Armbrust et al. (Databricks). "Delta Lake: High-Performance ACID Table Storage over Cloud Object Stores" (PVLDB 13(12), 2020).** https://www.vldb.org/pvldb/vol13/p3411-armbrust.pdf *(located; PDF text not extractable at spec time; title, authors and venue confirmed on vldb.org)* · mechanics from the Delta transaction log protocol: https://github.com/delta-io/delta/blob/master/PROTOCOL.md *(loaded via raw.githubusercontent.com)*
   *Takeaway:* Delta puts a write-ahead log of numbered JSON commits, with periodic Parquet checkpoints, in the object store itself, so readers get snapshot isolation and per-file min/max statistics without listing directories. It works because the table state is metadata rather than a directory tree. The costs are log/checkpoint maintenance, `VACUUM` retention (7 days default), and deletion vectors that readers must apply.
3. **Shiftehfar (Uber). "Uber's Big Data Platform: 100+ Petabytes with Minute Latency" (17 Oct 2018).** https://www.uber.com/blog/uber-big-data-platform/ *(loaded)*
   *Takeaway:* Snapshot-based ingestion re-converted 100+ TB tables to absorb ~100 GB/day of changes, with jobs over 20 hours and day-old data, and many small files pressured HDFS NameNodes. Hudi added upserts and incremental pulls on Parquet and cut raw-data latency from 24+ hours to under one hour. Copy-on-write rewrote whole files and its write amplification grew with the update ratio, which motivated merge-on-read.
4. **Zhou (Shopify). "Reducing BigQuery Costs: How We Fixed A $1 Million Query" (3 Nov 2022).** https://shopify.engineering/reducing-bigquery-costs *(loaded)*
   *Takeaway:* A query billed at ~75 GB per run, at ~60 requests a minute, projected to ≈ $949,000/month on on-demand pricing. Clustering the table on the two `WHERE` columns cut bytes billed to 508 MB (~150× less), ≈ $1,371/month. On per-byte pricing, layout is a billing decision, and the time to check bytes billed is before launch.
5. **Zeng, Hui, Shen, Pavlo, McKinney, Zhang. "An Empirical Evaluation of Columnar Storage Formats" (PVLDB 17(2), 2023).** https://arxiv.org/abs/2304.05028 *(abstract loaded; VLDB PDF https://www.vldb.org/pvldb/vol17/p148-zeng.pdf located)*
   *Takeaway:* Parquet and ORC were designed in the early 2010s for Hadoop; benchmarking them on modern hardware and real data distributions, the authors recommend dictionary encoding by default, favouring fast decoding over compression ratio for integers, making block compression optional, and adding finer-grained auxiliary structures. Format defaults are design choices worth re-checking, not physics.

Supplementary (loaded unless noted): Apache Iceberg "Maintenance": https://iceberg.apache.org/docs/latest/maintenance/ · Apache Parquet "Configurations": https://parquet.apache.org/docs/file-format/configurations/ · BigQuery "Introduction to partitioned tables": https://docs.cloud.google.com/bigquery/docs/partitioned-tables · BigQuery pricing: https://cloud.google.com/bigquery/pricing (search summary) · Amazon Athena pricing: https://aws.amazon.com/athena/pricing/ · Azure Synapse "Cost management for serverless SQL pool": https://learn.microsoft.com/en-us/azure/synapse-analytics/sql/data-processed · Snowflake "Micro-partitions & data clustering": https://docs.snowflake.com/en/user-guide/tables-clustering-micropartitions · Amazon Redshift "Sort keys": https://docs.aws.amazon.com/redshift/latest/dg/t_Sorting_data.html · ClickHouse "A practical introduction to primary indexes": https://clickhouse.com/docs/guides/best-practices/sparse-primary-indexes.

Considered and not cited as required readings: Abadi, Madden, Hachem "Column-Stores vs. Row-Stores: How Different Are They Really?" (SIGMOD 2008; PDF text not extractable, Morning Paper URL 404) · Dageville et al. "The Snowflake Elastic Data Warehouse" (SIGMOD 2016; located, not read) · Netflix Iceberg posts (not fetched) · Iceberg compaction practitioner blogs (search summaries only; anecdotal numbers).

---

## 8. Builder notes and deliberate deviations

- Folder `src/chapters/mastery/21-columnar-olap/`, registry entry `id: 'mastery-21-columnar-olap'`, `book: 'mastery'`, `number: 21`, title `Columnar Storage, OLAP & Lakehouse Formats`. Tabs (storageKey `mastery-21-columnar-olap-tabs`): Core & Simulator · Cloud & AI Map · Design Doc Critique · Interview Drills · Real-World Blogs.
- Core & Simulator tab: the three-layer table from section 1 as a compact `<table>`, the three trade-offs as a short list, then Scan Cost Lab. Under the canvas, one `<Prose>` paragraph on warehouse vs lake vs mesh (*Hard Parts* Ch 14: who owns analytical data products, and why mesh is an organisational choice, not a format) and one on Dremel's repetition/definition levels for nested data, since neither is a simulator control.
- Copy the shape of `ddia/06-replication` (`Simulator.tsx` with presets + Advanced `<details>` with four sub-headings). The built-in qps slider is relabelled via `unit: 'queries/h'`.
- Deliberate deviation 1: one query shape (`SUM` over one tenant and D days) at steady state. No query mix, no caching of results, no concurrency between queries except the replica-load figure.
- Deliberate deviation 2: tenants are uniform-sized within the chosen selectivity; the writer's tenants-per-commit uses a uniform occupancy estimate. Real Zipf traffic produces fewer, more uneven files. Indicative.
- Deliberate deviation 3: `Iceberg / Delta` is one option modelled on Iceberg manifest pruning by partition. Delta reads whole-table snapshot state; the matrix note says so.
- Deliberate deviation 4: compaction is "on/off" with an hourly cadence and perfect sorting; its compute cost and commit conflicts with writers are described in prose and the matrix, not modelled.
- Deliberate deviation 5: row-store mode models Postgres only as seq scan vs one random page per matching row. No buffer cache, no parallel query, no BRIN (M13 owns engine internals).
- Deliberate deviation 6: joins are modelled as a time and failure check only (broadcast memory, shuffle bytes, spill). Join-key skew appears in D3 and the shuffle-failed event, not as a slider (control budget).
- Deliberate deviation 7: one blended price ($5/TB + S3 GETs). The matrix notes carry each vendor's real billing unit.
- Matrix cells marked *(unverified)* must be verified or removed before shipping: Athena S3 GET charges and OPTIMIZE/VACUUM syntax; Redshift billing, VACUUM and delete behaviour, Spectrum price; Synapse $/TB, `filepath()` and Fabric Delta; Snowflake pricing and DML rewrite; Delta Z-order / liquid clustering and whole-table planning; Iceberg hidden partitioning, partition evolution, MoR deletes and commit conflicts; Hudi services and column-stats index; ClickHouse billing, merges, mutations; DuckDB stats; Postgres BRIN and hot-standby conflicts; BigQuery DML. Constants `BROW`, `BQ`, `W`, `SCAN_BPS`, `OPEN_MS`, `LIST_MS`, `ENTRY_MS`, `DRIVER_MAX`, `PG_*`, `NET_BPS`, `EXEC_MEM`, `TASK_MEM`, `DEL_B` are indicative.
- All ids and storage keys prefixed `mastery-21-columnar-olap-`.
