# Spec: M22 · Design a Multi-Tenant Analytics Pipeline

- **Slug / chapter id:** `mastery-22-multitenant-analytics` → `src/chapters/mastery/22-multitenant-analytics/` (`index.tsx`, `sim.ts`, `data.tsx`, `Simulator.tsx`).
- **Type:** Case Study → pressures `mastery-21-columnar-olap` (and `mastery-19-stream-processing`). It applies M21's pruning, clustering, file sizing and copy-on-write vs merge-on-read without re-deriving them, and treats M19's CDC and exactly-once ingest as a black box with a capacity.
- **Synthesized sources:** Ford, Richards, Sadalage, Dehghani *Software Architecture: The Hard Parts* **Ch 14** Managing Analytical Data (warehouse, lake, data mesh, data products and their contracts) · DDIA 2nd Ed **Ch 11** Batch Processing (backfills and reprocessing as batch jobs, output isolation) and **Ch 12** Stream Processing (CDC into derived stores, keeping derived data in sync, deletes in derived data) · Alex Xu SDI Vol 2 **Ch 6** Ad Click Event Aggregation (the ingest → aggregate → serve pipeline shape, used here as the skeleton only).
- **3-Lens angle:**
  - **FAANG:** An internal data platform shared by hundreds of teams. The design is **reservations, quotas and chargeback**: per-team slot reservations with idle-slot sharing, byte caps per query, and a bill computed from measured slot-seconds rather than from data stored. Canva built per-query Snowflake cost attribution because warehouses bill by time, so concurrent queries in the same hour can't be separated without a model *(verified, Canva 2024)*.
  - **Data/Infra:** CDC → lake → warehouse with schema evolution and deletes. Notion's Postgres-to-S3 lake ingests per-table Kafka topics into Hudi; ~90% of its upserts are updates, the incremental path lands most tables in minutes, and a full re-snapshot takes 10+ hours at about twice the cost *(verified, Notion 2024)*. Right-to-erasure deletes must reach every copy: raw topic, landing zone, lake tables, their old snapshots, the warehouse and backups.
  - **SaaS:** Customer-facing dashboards where one whale tenant sets everyone's p95. Datadog's earlier shared clusters let one tenant's burst slow others on the same shard; Husky separates ingest, compaction and query pools and isolates each tenant's data in its own table, never mixing tenants in one file *(verified, Datadog 2022/2023)*. Pricing tiers become isolation tiers.
- **Overlap boundary (enforced):**
  - Pruning math (bytes = rows surviving pruning × bytes/row), partition vs cluster key, small files from commit frequency, CoW write amplification and orphan/snapshot cleanup belong to `mastery-21-columnar-olap`. Here "tenant clustering" is a **given toggle** and CoW vs MoR appear only as **erasure** strategies. M21's four flaws (tenant partitions + 1-min commits, wrong cluster key, hourly CoW MERGE into 1 GB files, 1-hour orphan cleanup) are not reused.
  - Exactly-once, checkpoints, watermarks, replication slots and Debezium snapshot mechanics belong to `mastery-19-stream-processing`. The ingest pipeline here is a box with a capacity and a FIFO; a backfill is just a burst of events in front of the live stream.
  - Insert-time aggregation, dedup, Kappa replay and atomic table swap belong to `mastery-20-ad-click-aggregation`. A backfill here is about **who waits behind it**, not about how to swap outputs.
  - Per-request rate limiting at the API gateway, limiter placement and fail-open/closed belong to `mastery-24-api-gateway-rate-limiter`. Adaptive concurrency, shedding and metastability belong to `mastery-23-overload-control`. This chapter caps **compute share per tenant** inside an analytics engine (slot reservations, workload groups) and uses a fixed queueing approximation.
  - Hot partition keys and the whale tenant **on an OLTP shard** belong to `mastery-01-partitioning`. Here the whale is a share of scan work, pipeline capacity, erasure rewrites and the bill.
  - Metrics-store cardinality and per-series billing belong to `mastery-14-metrics-tsdb`.
  - Readings must not be GitHub 2018, Cloudflare 2020 Byzantine, Dynamo, Discord trillions, AWS retries, or anything in the Continuity Ledger (Notion's two sharding posts, Uber 2018 big-data platform, Shopify $1M query, Dremel, Delta Lake paper and Cloudflare's 2018 ClickHouse post are already used).
- **Primitives used:** `ArchitectureCanvas` (controlled mode, 4 presets, Advanced drawer with four sub-groups, `renderPanel` with a Recharts per-tier chart), `TradeoffMatrix` (with `category`), `DesignDocCritique`, `ExerciseCard` (`estimate` + `mcq` + 3× `defend`).
- **Honesty rule:** Every constant (events/day, tenant mix, slot throughput, pool size, $/slot-hour, pipeline cost, file size, erasure timings) is **indicative**. Facts marked *(verified Dec 2026)* were read from the cited source in this session. *(unverified)* facts are from memory and must be checked before the matrix ships. The UI footnote says "indicative; verify against current docs". The simulator is a **closed-form steady-state model** with an M/G/1 queueing approximation. It does not run queries.

---

## 1. The Mental Model (Executive Brief)

### Core problem
A B2B SaaS product shows every customer usage dashboards over its own events. 50 tenants send 200 M events a day through CDC and an event stream into a lakehouse table; dashboards and an export feature query it. One tenant (the whale) produces 40% of the events. Each tier was sold a promise: Enterprise gets 10-minute freshness and fast dashboards; Free gets "it works".

Running analytics for many tenants on shared infrastructure is a question of **blast radius per resource**:

| Resource | Whale effect if shared | Isolation lever | What isolation costs |
|---|---|---|---|
| **Query compute** | Its exports queue everyone's dashboards | Per-tier reservations, per-tenant / per-workload caps, silo pools | Idle slots, minimum reservation sizes |
| **Ingest pipeline** | Its backfill sits in front of everyone's live events | Backfill lane, per-tier pipelines | More pipelines, capacity held in reserve |
| **Storage layout** | Its deletes and rewrites touch shared files | Tenant clustering (M21), table per tenant | More tables and files to maintain |
| **The bill** | It consumes 60–90% of compute but pays by rows | Attribution on measured slot-seconds | Metering pipeline, explaining it to Finance |
| **Data access** | One missing `WHERE tenant_id` leaks data | Row-level security, authorized views, per-tenant tables | Policy management, testing |

The three tenancy models (AWS SaaS terminology) pick a point per resource: **pooled** (everything shared), **bridged** (shared storage and pipeline, compute split by tier), **siloed** (a stack per tenant). They are per-resource decisions, not one global switch *(AWS whitepaper, search summary)*.

### Why naive solutions fail at scale
1. **"One shared pool; it has plenty of headroom."** At 42% average utilisation the pool looks fine, but the whale's 729 GB exports take ~18 s of the whole pool each. In a FIFO pool a 0.3 s dashboard query waits behind them: Free-tier p95 goes from **0.32 s to 14.7 s** at one export a minute. Utilisation hides it, because waiting time grows with the **variance** of job sizes, not just the mean (Pollaczek–Khinchine).
2. **"Buy more slots."** Doubling the pool to 800 slots brings that p95 to **2.9 s** for **+$14,600/month**. A 25% per-tenant cap on the same 400 slots brings it to **0.31 s** for $0, and moves the waiting to the tenant causing it.
3. **"Give each tier its own reservation (bridged)."** Pro and Free recover, but the four other Enterprise tenants share a pool with the whale and see **33.5 s**. Bridging shrinks the blast radius to a tier; the whale still needs a cap or its own pool.
4. **"Silo everyone, then nobody is a noisy neighbour."** Every silo has a minimum size (BigQuery reservations start at 50 slots *(verified)*). 50 tenants × 50 slots is **2,500 slots** at **1.9%** utilisation: **$106,300/month vs $16,640** pooled, and a Free tenant costs **$2,125/month** to serve. Amplitude went per-customer Redshift clusters in 2015 for exactly this isolation *(verified, Amplitude 2015)*; it is a pricing decision as much as an architecture one.
5. **"Backfills are just more events."** Re-ingesting 3 days of the whale's history (240 M events) through a FIFO pipeline with 3× headroom puts **14.4 hours** of work in front of every tenant's live events. Every tier's freshness SLA is breached until it drains. Notion runs new-table bootstraps as a separate snapshot + Spark load + catch-up path for this reason *(verified, Notion 2024)*.
6. **"Bill by rows stored; compute follows data."** It doesn't. At default load the whale stores 40% of rows but uses **61%** of compute; with exports it uses **89%**. Rows-based attribution undercharges it by **$7,166/month** on a $16,640 bill (43% of the bill misattributed). Even split is worse (81%).
7. **"Deleted means deleted."** A merge-on-read delete hides rows immediately, but the bytes stay in data files until compaction rewrites them, and in old snapshots until they expire, and in the raw topic, landing zone and backups. Monthly compaction plus 90-day time travel means physical removal after **121 days**, against a one-month response window *(GDPR Art. 12(3); unverified, from memory)*. Copy-on-write meets it (8 days) but rewrites **1.4 TB/day for 100 requests**.
8. **"Schemas are additive, so evolution is free."** A producer renaming a column in a shared CDC pipeline breaks every tenant's ingest at once, or silently writes nulls. Contracts (producer-owned schemas checked in CI, versioned fields, deprecation windows) move the failure to the pull request *(Hard Parts Ch 14; GoCardless data contracts, search summary only)*.

### The 3 trade-offs interviewers actually probe
1. **Isolation granularity vs utilisation.** *Mid-level:* "silo the big customers." *Senior/Staff:* isolation is per resource. Pool storage and the pipeline, reserve compute per tier with idle-slot sharing, cap each tenant's share, and separate **workload classes** (interactive dashboards vs exports vs backfills) inside a tenant. Silo only where contracts, residency or the whale's size justify the cost floor.
2. **Freshness tiers vs pipeline cost.** *Mid-level:* "stream everything every minute." *Senior/Staff:* commit interval follows the tier's SLA (5 / 15 / 60 min); backfills and re-snapshots run in a capped lane or separate job so they never sit in front of live data; freshness is an SLO per tier with its own alert.
3. **Cost attribution and erasure as first-class features.** *Mid-level:* "split the bill by data volume" and "run DELETE". *Senior/Staff:* attribute compute from measured slot-seconds (job metadata with tenant and workload tags), show it back before charging it back, and design erasure end to end: tenant/user clustering so deletes touch few files, MoR plus compaction and snapshot expiry inside the deadline, upstream copies included, crypto-shredding where rewrites are too expensive.

---

## 2. Interactive Simulator Spec: "Tenant Isolation Lab"

One canvas. Four tenant groups (**Whale**, **Enterprise ×4**, **Pro ×15**, **Free ×30**) send dashboard and export queries through a **query gateway** (tenant and workload classification, caps) to **compute** (one shared pool, three tier reservations, or 50 silo pools, depending on the model). Compute reads the **lakehouse tables**. On the write side, **tenant Postgres** feeds **CDC → Kafka → ingest job → lakehouse**. A **maintenance** node applies erasure requests (compaction, snapshot expiry). A **metering** node turns job metadata into a per-tenant bill.

The user picks the tenancy model, the whale's share, its export rate and a per-tenant cap, then breaks things: an export storm, a backfill through the live pipeline, a silo per customer, deletes that never physically leave the lake. Metrics show dashboard p95 per tier, freshness vs SLA, $/month, attribution error and erasure time.

Fixed model assumptions (stated in the canvas description): 200 M events/day; 50 tenants (1 whale, 4 Enterprise, 15 Pro, 30 Free); 90-day retention; Parquet at 100 B/row, dashboards read 10 B/row, exports 100 B/row; **400 slots** at 100 MB/s each; dashboards query D days of one tenant with tenant clustering (M21); exports scan 90 days of the whale. Prices: $0.05 per slot-hour, $2,000/month for the shared pipeline or $300/month per silo pipeline, $20/TB-month storage (all indicative).

### 2.1 Nodes

| id | label | kind | x | y | sublabel | failable |
|---|---|---|---|---|---|---|
| `whale` | Whale tenant | client | 6 | 12 | `{w}% of events · {adhoc} exports/h` | no |
| `ent` | Enterprise ×4 | client | 6 | 34 | `p95 {p95E}` | no |
| `pro` | Pro ×15 | client | 6 | 56 | `p95 {p95P}` | no |
| `free` | Free ×30 | client | 6 | 78 | `p95 {p95F}` | no |
| `gw` | Query gateway | lb | 26 | 45 | `cap {cap}` / `no caps` | yes |
| `compute` | Compute | service | 46 | 45 | pooled: `shared · 400 slots · {util}%` ; bridged: `E 200 · P 120 · F 80 slots` ; siloed: `50 pools · {slots} slots · {util}%` | yes |
| `lake` | Lakehouse tables | storage | 68 | 45 | `1.8 TB · {clustered ? 'tenant-clustered' : 'unclustered'}` ; siloed: `50 tables` | no |
| `pg` | Tenant Postgres | db | 94 | 12 | `CDC source` | no |
| `kafka` | Kafka | queue | 94 | 40 | `{backfill > 0 ? '+' + B + ' backfill' : 'live 2,315 ev/s'}` | no |
| `ingest` | Ingest job | service | 82 | 64 | `cap 6,944 ev/s · {lane}` / siloed `50 jobs` | yes |
| `maint` | Maintenance | service | 68 | 84 | `{del} · compact {compact} d · snapshots {snap} d` / `no erasure load` | yes |
| `meter` | Metering | service | 46 | 84 | `attribution: {attr}` | no |

`height = 460`. Groups: `{ id: 'read', label: 'Query path', x: 2, y: 2, w: 74, h: 72 }`, `{ id: 'write', label: 'Ingest path', x: 76, y: 2, w: 22, h: 72 }`. `controls.nodeFailure = true`. No `controls.partition`. `controls.qps = { min: 10, max: 3000, initial: 300, step: 10, unit: 'dashboard queries/min' }`.

### 2.2 Edges

| id | from → to | async | label |
|---|---|---|---|
| `e-whale-gw` | whale → gw | no | `{qW}/s + {adhoc}/h exports` |
| `e-ent-gw` | ent → gw | no | `{qE}/s` |
| `e-pro-gw` | pro → gw | no | `{qP}/s` |
| `e-free-gw` | free → gw | no | `{qF}/s` |
| `e-gw-compute` | gw → compute | no | `{loadSlots} slot-s/s` |
| `e-compute-lake` | compute → lake | no | `{GBps} GB/s scanned` |
| `e-pg-kafka` | pg → kafka | yes | `CDC` |
| `e-kafka-ingest` | kafka → ingest | yes | `lag {lagMax}` |
| `e-ingest-lake` | ingest → lake | yes | `commit {ci}` (pooled) / `5 · 15 · 60 min` |
| `e-maint-lake` | maint → lake | yes | `{rewriteTBday} TB/day rewritten` / idle |
| `e-compute-meter` | compute → meter | yes | `job metadata` |

Node health: a tenant node is `degraded` when its tier p95 > 2 s and `critical` when > 10 s or saturated. `compute` is `degraded` at utilisation > 60% and `critical` when any lane is saturated. `ingest` is `degraded` when any tier's lag exceeds its SLA and `critical` when the Enterprise SLA is breached by > 10×. `maint` is `critical` when physical removal > 30 days, `degraded` when CoW rewrite > 1 TB/day. Killing `gw` → all queries fail ("no admission"). Killing `compute` → dashboards down. Killing `ingest` → freshness grows at 1 minute per minute (show the event; metrics show `stalled`). Killing `maint` → erasure removal = `never (maintenance down)`, rose.

### 2.3 Controls (always visible: 5)

| # | Control | Type | Range / options | Default |
|---|---|---|---|---|
| 1 | Dashboard queries/min | built-in `qps` slider | 10 – 3,000 | 300 |
| 2 | Tenancy model | Segmented | `Pooled` · `Bridged (tier reservations)` · `Siloed (pool per tenant)` | Pooled |
| 3 | Whale share of events w | Slider | 5% – 60%, step 5 | 40% |
| 4 | Whale exports/hour | Slider | 0 – 120, step 10 | 0 |
| 5 | Per-tenant compute cap | Segmented | `Off` · `50%` · `25%` · `10%` | Off |

In Siloed mode control 5 shows `disabledText: 'n/a (own pool)'`.

### 2.4 Advanced drawer (`<details>`, collapsed; four sub-groups)

**Query**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Dashboard window D | Segmented | 7 · 30 · 90 days | 7 | Dashboard bytes |
| Tenant clustering (M21) | Toggle | on / off | on | Bytes per query, erasure files (forced on in Bridged/Siloed: `disabledText: 'on (per-tenant layout)'`) |
| Shared slots C | Segmented | 200 · 400 · 800 | 400 | Pool capacity, bill (n/a in Siloed) |
| Idle-slot sharing | Toggle | on / off | on | Bridged only |

**Ingest**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Commit interval (Pooled) | Segmented | 1 · 5 · 15 min | 5 | Freshness (Bridged/Siloed use 5 / 15 / 60 by tier) |
| Whale backfill | Segmented | none · 1 · 3 · 7 · 30 days of history | none | Backfill events B |
| Backfill path | Segmented | `Shared FIFO` · `Backfill lane (30% cap)` | Shared FIFO | Freshness (n/a in Siloed) |

**Erasure**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Erasure requests/day R | Segmented | 0 · 10 · 100 · 1,000 | 0 | Files touched |
| Delete mode | Segmented | `Copy-on-write (daily batch)` · `Merge-on-read + compaction` · `Crypto-shred (per-user key)` | Merge-on-read | Rewrite TB, removal days |
| Compaction interval | Segmented | 1 · 7 · 30 days | 7 | MoR only |
| Snapshot retention | Segmented | 7 · 30 · 90 days | 7 | CoW and MoR |

**Cost**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Attribution method | Segmented | `Even split` · `By rows stored` · `Measured slot-seconds` | By rows stored | Attribution error (Siloed: `disabledText: 'exact (own bill)'`) |

### 2.5 State rules and math (pure, deterministic, bounded)

`simulate = makeSimulate(params)` memoized on params. Every output passes through `finite()`. Latencies ≥ 60 s or from a saturated lane display `>60 s (saturated)`. Lags ≥ 7 days display `>7 d`. Dollars round to the dollar. A reference implementation of these rules (Node, Dec 2026) produced every number in 2.9.

**Constants (indicative)**
```
E = 200e6 events/day ; RET = 90 d ; BROW = 100 B ; BQ = 10 B ; BROW_EXPORT = 100 B ; RG = 1e6 rows/day of clustering slop
SLOT_BPS = 100 MB/s ; BASE = 0.3 s ; SAT = 0.95 ; CAP_S = 60 s ; MIN_SLOTS = 50 ; SILO_TARGET = 0.6
SLOT_HR = $0.05 ; HOURS = 730 ; PIPE_SHARED = $2,000/mo ; PIPE_SILO = $300/mo ; STORE = $20/TB-mo
FILE = 512 MB ; U_DAYS = 20 (days a user has events) ; K_MAX = 50 (files a user touches per day) ; DEADLINE = 30 d
λin = E/86400 = 2,315 ev/s ; K = 3·λin = 6,944 ev/s ; LANE = 0.3
SLA (min) = { E: 10, P: 30, F: 120 } ; CI_TIER (min) = { E: 5, P: 15, F: 60 }
```

**Step 0: tenants**
```
event units: Enterprise 3, Pro 1, Free 0.25 → non-whale units = 4·3 + 15·1 + 30·0.25 = 34.5
share_whale = w ; share_t = (1 − w) · unit_t / 34.5
query weights: whale 6, Enterprise 4, Pro 1.5, Free 0.5 → total 59.5
λdash_t = qpm/60 · qw_t / 59.5
```

**Step 1: work per query (slot-seconds)**
```
rows_t   = clustered ? share_t·E + RG : E                 // M21's pruning, applied as given
dash_t   = rows_t · D · BQ / SLOT_BPS
export   = (clustered ? w·E + RG : E) · RET · BROW_EXPORT / SLOT_BPS   // whale only, λ = exports/3600
load_t   = Σ λ·work over the tenant's jobs                 // slot-seconds per second
```

**Step 2: a lane (M/G/1 approximation, one pool working on one query at a time)**
```
lane(capSlots, jobs): s_j = work_j / capSlots ; ρ = Σ λ_j·s_j
  if capSlots ≤ 0 or ρ ≥ 0.95 → saturated (p95 = CAP_S label)
  Wq   = Σ λ_j·s_j² / (2(1 − ρ))                           // Pollaczek–Khinchine mean wait
  p95_j = min(CAP_S, BASE + s_j + 3·Wq)                     // 3× mean ≈ exponential-tail p95, indicative
```

**Step 3: tenancy model**
```
Pooled:   cap off → one lane(C, all jobs)
          cap c   → whale lane(c·C, whale jobs) ; ρw = its ρ
                    others lane(C − c·C·min(1, ρw), other jobs)
Bridged:  tier lanes E = 0.5C, P = 0.3C, F = 0.2C (whale is Enterprise)
          nominal ρ_k = tier load / tier slots (≤ 1)
          idle sharing on: cap_k += 0.5 · Σ_{o≠k} slots_o · (1 − ρ_o)
          cap c applies inside the Enterprise lane exactly as in Pooled
Siloed:   slots_t = max(MIN_SLOTS, ceil(load_t / SILO_TARGET)) ; lane(slots_t, tenant jobs)
tier p95 = max p95 of the tier's non-whale dashboards ; whale p95 = its dashboard ; export p95 shown separately
utilisation = Σ load / total slots
```

**Step 4: freshness**
```
lag_k = CI_k + 1 min            (Pooled: CI = commit-interval control for every tier)
B = w · E · backfillDays
Shared FIFO (Pooled/Bridged):  drain = B / (K − λin) ; lag_k += drain for every tier ; backfill done = drain
Backfill lane:                 live lag unchanged (K − λin ≥ LANE·K) ; backfill done = B / (LANE·K)
Siloed:                        whale pipeline K_w = 3·w·λin ; drain = B / (K_w − w·λin) ; only the whale's lag grows
clamp lags at 7 d
```

**Step 5: cost and attribution**
```
storage = E·BROW·RET/1e12 · STORE                      // $36/month; shown to make the point that compute dominates
Pooled/Bridged: compute = C·SLOT_HR·HOURS ; pipe = PIPE_SHARED
                actual_t = compute · load_t/Σload + (pipe + storage) · share_t
Siloed:         compute = Σ slots_t·SLOT_HR·HOURS ; pipe = 50·PIPE_SILO
                actual_t = slots_t·SLOT_HR·HOURS + PIPE_SILO + storage·share_t
bill = compute + pipe + storage
attributed_t = even: bill/50 ; rows: bill·share_t ; measured: actual_t ; Siloed: actual_t
attribution error = ½ Σ |attributed_t − actual_t| / bill
```

**Step 6: erasure (R requests/day, distributed by event share)**
```
fpd = E·BROW / FILE = 39 files/day ; total files = fpd·RET = 3,516
unclustered: F = ceil(fpd)·RET ; k = U_DAYS·min(ceil(fpd), K_MAX) ; touched(R) = F·(1 − e^(−R·k/F))
clustered:   per tenant f_t = share_t·fpd ; F_t = max(1, f_t)·RET ; k_t = U_DAYS·min(max(1, ceil f_t), K_MAX)
             touched(R) = min(total files, Σ F_t·(1 − e^(−R·share_t·k_t/F_t)))
CoW:   rewrite/day = touched(R)·FILE ; removal = 1 + snapshotRetention days
MoR:   rewrite/day = touched(R·compaction)·FILE / compaction ; removal = 1 + compaction + snapshotRetention
Shred: rewrite = 0 ; removal = 1 day (key destroyed; ciphertext unreadable)
```

**Bounds at slider extremes.** `C ≥ 200`, `slots_t ≥ 50`, `K − λin > 0` and `K_w − w·λin > 0` (w ≥ 5%) → no division by zero. ρ ≥ 0.95 short-circuits before `1 − ρ` approaches 0. Worst case (3,000 q/min · 120 exports/h · w 60% · unclustered · D 90 · C 200): every lane saturated → `>60 s (saturated)` everywhere, bill $9,336. Siloed at the same settings + 30-day backfill: 13,810 slots, **$519,100/month**, whale lag `>7 d`. `e^(−x)` with x ≥ 0 never overflows.

### 2.6 Metrics row (`CanvasMetric[]`, 8)

| Label | Value | Tone |
|---|---|---|
| Enterprise p95 | `{p95E}` (4 non-whale tenants) | ok `< 2 s`, warn `< 10 s`, bad |
| Pro p95 | `{p95P}` | same |
| Free p95 | `{p95F}` | same |
| Whale p95 | `{p95W}` · export `{p95Export}` | same (neutral when it's the whale's own cap) |
| Freshness | `E {lagE} · P {lagP} · F {lagF}` vs `10 m · 30 m · 2 h` | ok all within SLA, warn any tier within 3×, bad |
| $ per month | `${bill}` · Free tenant `${perFree}` | ok `< $25k`, warn `< $75k`, bad |
| Attribution error | `{err}%` · whale billed `${whaleAttr}`, uses `${whaleActual}` | ok `< 5%`, warn `< 20%`, bad |
| Erasure | `{removalDays} d to physical removal · {rewriteTBday} TB/day` / `—` | ok `≤ 30 d` and `< 1 TB/day`, warn one breached, bad `> 30 d` |

Tooltips: `p95 ≈ service + 3 × mean FIFO wait (P-K)`, `freshness = commit interval + processing + backlog ahead of live events`, `attribution error = share of the bill assigned to the wrong tenant`, `removal = batch + compaction + snapshot retention (upstream copies not included)`.

### 2.7 `renderPanel`
**Who pays and who waits** (Recharts): grouped horizontal bars per tenant group (Whale, Enterprise, Pro, Free). Bar 1 **dashboard p95** (sky, amber > 2 s, rose saturated; log scale 0.1–60 s). Bar 2 **share of compute used vs share of bill attributed** (two bars side by side, emerald when within 5 points, amber otherwise). Under the chart, JSX chips: `pool utilisation {util}%` · `slots {slots}` · `backfill done in {bf}` · `files rewritten/day {touched}`. All values through `finite()`. No bar animation under `prefers-reduced-motion`.

### 2.8 Events (each failure explains why)
Emit exactly the ones that apply:
- Export storm (pooled, no cap): `Each whale export scans {exportGB} and holds the whole 400-slot pool for {exportS}. At {adhoc}/h the pool is only {util}% busy, but a 0.3 s dashboard query waits behind whatever export is running: Free p95 {p95F}. Waiting grows with the variance of job sizes, not just utilisation.`
- Cap works: `The whale may use {cap} of the pool. Other tenants keep {C − c·C·min(1,ρw)} slots and return to {p95F}. The whale's own lane runs at ρ {ρw}{ ≥ 0.95: and saturates: its dashboards now wait behind its own exports}. Separate its interactive and export workloads into different classes.`
- Bridged blast radius: `Tier reservations protect Pro and Free ({p95P}, {p95F}), but the four other Enterprise tenants share 200 slots with the whale: {p95E}. Bridging moves the noisy neighbour into its own tier; cap or silo the whale.`
- More slots instead: (C = 800 with exports) `Doubling to 800 slots halves each export's duration and cuts Free p95 to {p95F} for +$14,600/month. A cap does better at no cost.`
- Siloed cost floor: `50 pools × at least 50 slots = {slots} slots at {util}% utilisation. The bill is ${bill}/month ({bill/16640}× pooled); each Free tenant costs ${perFree}/month to serve. Silo the tenants whose contracts or size pay for it.`
- Siloed whale burst: `The whale's own pool is sized at 60% of its average load ({slots_whale} slots). One export takes {exportS} on it, so its dashboards still wait behind its exports: {p95W}.`
- Backfill in shared FIFO: `The whale's {backfillDays}-day backfill puts {B} events in front of live data. With {K − λin} ev/s of spare capacity, every tenant's dashboards are {drainH} h stale: Enterprise SLA 10 min breached for all four Enterprise customers who did nothing.`
- Backfill lane: `Backfill runs in a lane capped at 30% of pipeline capacity: live freshness stays at {lagE}; the whale's history lands in {bfH} h.`
- Siloed backfill: `Only the whale's pipeline is behind ({whaleLagH} h). Other tenants are unaffected.`
- Rows attribution: `Billing by rows stored charges the whale ${whaleAttr} ({w}%); it uses {whaleLoadShare}% of compute (${whaleActual}). {err}% of the bill lands on the wrong tenants, mostly Pro and Free.`
- Even split: `Even split charges each tenant ${bill/50}: Free tenants pay {×} what they use and the whale pays {whaleAttr/whaleActual}× its share.`
- Unclustered (pooled): `Without tenant clustering every dashboard reads all tenants' rows ({dashGB} per query) and the pool saturates. This is M21's lesson; the rest of this lab assumes clustering.`
- CoW erasure: `{R} erasure requests/day touch {touched} of {total} files (each user's rows sit in {k} files across {U_DAYS} days). Copy-on-write rewrites them daily: {rewriteTBday} TB/day. Rows are physically gone after {removalDays} days (batch + snapshot expiry).`
- MoR erasure: `Merge-on-read hides the rows immediately but the bytes stay in data files until compaction (every {compact} d) and in snapshots for {snap} d: physical removal after {removalDays} days{ > 30: , past a one-month response deadline}. Rewrite cost {rewriteTBday} TB/day.`
- Crypto-shred: `Destroying the user's key makes every copy unreadable in about a day without rewriting files, including old snapshots. It needs per-user encryption at write time and a key service on the read path; aggregates already computed stay.`
- Upstream copies: (whenever R > 0) `The lake isn't the only copy: the raw Kafka topic (7-day default retention), the landing zone, the warehouse and backups hold the same rows. Removal time above covers the lake only.`
- Gateway down / compute down / ingest down / maintenance down: one line each, saying what stops and that data is intact.

### 2.9 Failure presets (buttons above the canvas; each sets canvas state + params, resets all else to defaults)

Default baseline *(computed with 2.5, indicative)*: 300 q/min · Pooled · w 40% · no exports · no cap · D 7 · clustered · 400 slots → p95 **E 0.34 s · P 0.33 s · F 0.32 s · whale 0.46 s**, utilisation **11.7%**, freshness **6 min** for all tiers, **$16,640/month**, attribution by rows: whale billed **$6,654**, uses **$9,709** (61% of compute), error **20%**. Bridged default: E 0.36 s · P 0.31 s · F 0.31 s; freshness E 6 m · P 16 m · F 61 m (all within SLA).

| Preset (name) | Real incident / trap | Settings | What the user sees *(computed, indicative)* |
|---|---|---|---|
| **Quarter-end export from the whale** | Datadog: one tenant's burst slowed queries for others on the same shard; Amplitude moved to per-customer clusters | Pooled · exports 60/h · cap Off | Utilisation only **42%**, but every tier's p95 is **≈ 14.7 s** (from 0.32 s); whale export p95 **32.9 s**. Whale uses **89%** of compute, billed **$6,654** by rows vs **$13,820** used (error **43%**). Cap 25% → others **0.31 s**, whale lane saturates (`>60 s`). Bridged → Enterprise peers **33.5 s**, Pro/Free **0.32 / 0.31 s**. 800 slots → **2.9 s** for **$31,240/month**. 120 exports/h → everyone `>60 s (saturated)`. |
| **Whale backfill through the live pipeline** | Notion: new-table bootstraps take 10+ h and run as a separate snapshot + catch-up path | Pooled · backfill 3 d · Shared FIFO | 240 M events ahead of live data: freshness **870 min (14.5 h)** for every tier vs SLA 10 / 30 / 120 min. Backfill lane → live **6 min**, whale history done in **32 h**. Bridged (shared pipeline) → still **870–925 min**. Siloed → only the whale lags (**36 h**). 30-day backfill → `>7 d` (144 h to drain). |
| **A silo for every customer** | Amplitude 2015 per-customer Redshift; BigQuery 50-slot minimum per reservation | Siloed · rest default | **2,500 slots** at **1.9%** utilisation; **$106,300/month** (6.4× pooled); each Free tenant **$2,125/month**; 50 pipelines. p95 barely moves (Free 0.33 s vs 0.32 s pooled). Attribution exact. With exports 60/h the whale's own 203-slot pool gives it **53 s** dashboards: siloing doesn't fix a tenant's self-inflicted burst. |
| **Deleted in the app, still in the lake** | GDPR one-month response window *(unverified)*; Delta/Iceberg keep old files until VACUUM / snapshot expiry | R 100/day · Merge-on-read · compaction 30 d · snapshots 90 d | Rows hidden at once, physically removed after **121 days** (rose). Compaction 7 d + snapshots 7 d → **15 days**, **0.26 TB/day** rewritten. Copy-on-write daily → **8 days** but **1.38 TB/day** (2,688 files) for 100 requests; even **10 requests/day → 0.53 TB/day**. Unclustered + CoW → **1.84 TB/day** (all 3,600 files). Crypto-shred → **1 day, 0 TB**. |

(Reachable without a preset: **Even split** with exports → error **81%**, whale billed $333. **Measured** → error 0. **Whale share 20% + exports 60/h** → others still **3.1 s**: the export size, not the share, drives it. **D 30** → p95 ~0.9–1.5 s, utilisation 50%. **3,000 q/min** → saturated. **Clustering off** → saturated at default load. **Kill `maint`** → erasure `never`.)

Reset (built-in) calls `onReset` to restore defaults. Presets show a one-line caption under the buttons.

---

## 3. Cloud & Open-Source Deep Comparison (`<TradeoffMatrix />`)

`category` values: `Warehouse`, `Real-time OLAP`, `Lake engine`. Providers: `aws`, `azure`, `gcp`, `oss` (Snowflake and Databricks filed under `oss` as multi-cloud SaaS, with a note). Facts marked *(verified Dec 2026)* were read in this session. Everything else is *(unverified)*. Prices appear only in notes.

This axis differs from earlier matrices. M21 compared the same engines on **scan and pruning**; M20 on write model and dedup; M24 on request rate limits at the edge. Here every row is compared on **tenancy**: how compute is isolated, how per-tenant/per-workload limits work, how tenant data access is enforced, how cost is attributed, and how deletes become physical.

### 3.1 Criteria

| key | label | kind | unit | higherIsBetter | description |
|---|---|---|---|---|---|
| `isolation` | Compute isolation unit | text | | | What one tenant/team can be given |
| `limits` | Per-tenant / workload limits | text | | | Caps, queues, budgets |
| `access` | Tenant data access | text | | | Row-level security / per-tenant objects |
| `attribution` | Cost attribution | text | | | What the bill can be split by |
| `erasure` | Physical delete path | text | | | Time to bytes gone |
| `isolationRating` | Noisy-neighbour protection | rating | | true | 5 = hard isolation without silos |
| `costFloor` | Low cost floor per tenant | rating | | true | 5 = no per-tenant minimum |

### 3.2 Options (values; `notes` in 3.3)

| id | name | provider | category | isolation | limits | access | attribution | erasure | isolationRating | costFloor |
|---|---|---|---|---|---|---|---|---|---|---|
| `bigquery` | BigQuery | gcp | Warehouse | Reservation (min 50 slots) assigned to projects *(verified)* | Custom quotas, max bytes billed *(unverified)* | Row-level access policies, authorized views *(unverified)* | `INFORMATION_SCHEMA.JOBS` slot-ms per job, labels *(unverified)* | DML DELETE; time travel + fail-safe window *(unverified)* | 4 | 3 |
| `redshift` | Amazon Redshift | aws | Warehouse | WLM queues (≤ 8) / Serverless workgroups *(verified queues)* | Auto WLM priorities; QMR rules; manual queue ≤ 50 slots *(verified)* | RLS policies *(unverified)* | System tables per query; per-workgroup bill *(unverified)* | DELETE + VACUUM *(unverified)* | 3 | 3 |
| `athena` | Athena workgroups | aws | Lake engine | Workgroup; provisioned capacity *(unverified)* | Per-query and per-workgroup data-scanned limits *(unverified)* | Lake Formation row/cell filters *(unverified)* | Per-workgroup bytes scanned *(unverified)* | Iceberg DELETE + OPTIMIZE / VACUUM *(unverified)* | 3 | 5 |
| `adx` | Azure Data Explorer | azure | Real-time OLAP | Workload group (≤ 16 custom + 3 built-in) *(verified)* | Request limits + rate limits (concurrency, count, CPU-seconds) per group *(verified)* | Row-level security policy *(unverified)* | Per-group resource usage for billing *(verified)* | `.purge` command *(unverified)* | 4 | 4 |
| `snowflake` | Snowflake | oss | Warehouse | Virtual warehouse per tenant/team *(verified: paper, slides only)* | Resource monitors: notify / suspend / suspend immediately on credit quota *(verified)* | Row access policies, secure views *(unverified)* | Credits per warehouse; query tags *(verified: Canva)* | DELETE; Time Travel then Fail-safe *(unverified)* | 5 | 2 |
| `databricks` | Databricks SQL / Delta | oss | Lake engine | SQL warehouse per team *(unverified)* | Query queuing per warehouse *(unverified)* | Unity Catalog row filters *(unverified)* | Attributed-cost system table *(search summary)* | DELETE/MERGE → REORG PURGE (deletion vectors) → VACUUM (7-day default) *(verified)* | 4 | 3 |
| `clickhouse` | ClickHouse | oss | Real-time OLAP | Shared table → table/db per tenant → service per tenant; compute-compute separation *(verified)* | Quotas, settings profiles *(unverified)* | Row policies on a shared table *(verified)* | Per-service bill (Cloud) *(unverified)* | Lightweight deletes / mutations *(unverified)* | 3 | 5 |
| `pinot` | Apache Pinot | oss | Real-time OLAP | Tenant tags on broker/server pools *(unverified)* | Per-table query rate quotas at the broker *(search summary)* | App-enforced filters *(unverified)* | None built in | Upsert/delete via primary key on upsert tables *(unverified)* | 3 | 4 |
| `trino` | Trino / Presto | oss | Lake engine | Resource groups *(unverified)* | Hierarchical concurrency + memory limits per group *(unverified)* | Connector / Ranger policies *(unverified)* | Query events → your metering *(unverified)* | Depends on table format | 3 | 4 |
| `postgres` | Postgres + RLS (baseline) | oss | Warehouse | None in one instance; Citus distributes by tenant *(unverified)* | `statement_timeout`, connection pools *(unverified)* | RLS policies on `tenant_id` *(unverified)* | None | In-place DELETE + VACUUM | 1 | 5 |

### 3.3 Notes (expandable per row; render all)

- **BigQuery:** Capacity pricing allocates slots in pools called reservations, e.g. separate production and test pools so test jobs don't compete; minimum **50 slots per reservation**, maximum up to regional quota; baseline or autoscaled slots with a 1-minute minimum by default, removable with fluid scaling *(verified, reservations intro)*. Idle slots from one reservation can be used by others *(unverified; from memory; the intro page doesn't say)*. Per-job `total_slot_ms` in `INFORMATION_SCHEMA.JOBS` plus job labels is the usual attribution source *(unverified)*. Time travel (default 7 days, configurable down to 2) and a 7-day fail-safe keep deleted bytes *(unverified; from memory)*.
- **Amazon Redshift:** Auto WLM uses up to **eight queues** with priorities; when high-priority ETL runs it gets preference at admission and in resources, while low priority keeps progressing slowly. Manual WLM: recommended ≤ 15 total slots, max 50 per queue; it statically partitions resources and wastes them when only some workloads run. Concurrency scaling and query monitoring rules (e.g. `query_execution_time`) complement it; switching WLM mode needs a reboot *(verified, Redshift docs)*. RLS and per-workgroup Serverless billing *(unverified)*.
- **Athena workgroups:** Per-workgroup data-usage controls cancel queries that would scan past a limit, and per-workgroup metrics give a natural per-tenant bill *(unverified; from memory)*. Pairs with M21's per-byte pricing.
- **Azure Data Explorer:** Requests are classified into a workload group by a user-defined classification function; up to **16 custom groups** plus `internal`, `default` and `$materialized-views`. Policies per group: request limits (memory, result size, execution time, CPU), request rate limits (concurrent requests, count per period, CPU-seconds per period), queuing. Microsoft's own example: three customer teams on a shared cluster, billed by resource usage, each in its own workload group *(verified, Kusto docs)*. Streaming ingestion is out of scope of workload groups *(verified)*.
- **Snowflake:** Virtual warehouses are separate compute clusters over shared storage, so a tenant's warehouse doesn't slow another *(verified via SIGMOD 2016 slides summary; paper PDF not readable)*. Resource monitors track warehouse credits and can notify, suspend after running statements, or suspend immediately (cancelling statements); they cover warehouses only (budgets cover serverless), reset at 12:00 AM UTC, max 500 warehouses per monitor, and aren't instant, so set thresholds below quota *(verified, Snowflake docs)*. Billing is per warehouse-hour, so concurrent queries can't be costed without a model (Canva) *(verified)*. Time Travel up to 90 days plus 7-day Fail-safe *(unverified; from memory)*.
- **Databricks SQL / Delta:** Erasure on Delta: DELETE (MERGE against a control table for bulk), `REORG TABLE … APPLY (PURGE)` when deletion vectors only mark rows, then `VACUUM` (removes files older than 7 days by default); propagate bronze → silver → gold; streaming tables need `skipChangeCommits`; deleting in Delta doesn't remove upstream copies (Kafka, files, databases); auto TTL buffer can be up to 6 days + retention *(verified, Databricks docs)*. Attributed-cost system table splits warehouse cost by query *(search summary)*.
- **ClickHouse:** Docs recommend a shared table with `tenant_id` in the `ORDER BY` key as the default ("simplest to manage"), enforced with row policies; table per tenant doesn't scale to thousands; database per tenant gets hard to manage; service per tenant is the most isolated, usually for data residency; compute-compute separation gives tenants their own compute over shared storage *(verified, ClickHouse multitenancy guide)*. Quotas and settings profiles per tenant tier *(unverified)*.
- **Apache Pinot:** Brokers/servers tagged per tenant isolate compute; per-table query rate limits at the broker stop one tenant monopolising queries *(search summary, Pinot multi-tenant playbook)*.
- **Trino / Presto:** Resource groups cap concurrency, queued queries and memory per user/source hierarchy *(unverified; from memory)*. Usual choice for an internal platform on a lake.
- **Postgres + RLS:** RLS policies on `tenant_id` enforce access inside one database *(unverified)*, but there's no compute isolation: one tenant's scan uses the same CPUs and buffer cache (M21's replica baseline).

Footnote: `Indicative; verify against current vendor docs. "Verified Dec 2026" means read from vendor documentation or a cited reading on the build date; unmarked or (unverified) cells need a check. Ratings are relative within this table.`

---

## 4. AI-Systems Angle (concise; render in the Cloud & AI tab)

- **Per-tenant LLM usage analytics.** Token, latency and cost events per tenant and model are a multi-tenant analytics pipeline. One customer running a batch eval job is the whale; separate interactive dashboards from batch jobs and attribute GPU-seconds, not request counts.
- **Shared GPU inference is the same noisy-neighbour problem.** A tenant sending 100k-token prompts holds KV-cache memory and batch slots like the whale's export holds query slots. Per-tenant token budgets and separate batch vs interactive pools mirror per-tenant caps and workload classes.
- **Training-data erasure.** A deletion request must reach raw logs, the feature/embedding tables and any fine-tuning datasets. Crypto-shredding the raw records is cheap; models already trained on them are the hard part, so record dataset lineage per training run.
- **Vector indexes per tenant.** Namespace-per-tenant indexes (silo) vs one index with a tenant filter (pool) is the same trade-off: filtered search over a shared HNSW graph degrades for small tenants, while per-tenant indexes multiply memory floors.
- **Text-to-SQL for customers.** An agent writing SQL against a shared table must run under the tenant's row-level policy, not an app-injected `WHERE` it can rewrite (see flaw 3).

---

## 5. Flawed Design Doc Exercise

### 5.1 The RFC (≈300 words; render with `DesignDocCritique`, `storageKey: 'mastery-22-multitenant-analytics-rfc'`)

```ts
doc: {
  title: 'RFC-2241: Customer Insights v2 on the shared lakehouse',
  author: 'Priya Natarajan, Analytics Platform',
  status: 'In review',
  date: '2026-12-05',
  reviewers: ['Data Platform', 'Security', 'Privacy & Legal', 'Finance Systems'],
  sections: [
    { heading: 'Context', blocks: [{ type: 'p', content: [
      'Customer Insights shows each customer dashboards and exports over its own product events. ',
      'Today every customer has a dedicated Redshift cluster, which costs more than the product earns for Free and Pro plans. ',
      'Insights v2 moves all 1,800 customers onto one Iceberg table clustered by tenant_id and one query engine.'
    ]}]},
    { heading: 'Query serving', blocks: [{ type: 'p', content: [
      'Dashboards and the self-serve SQL editor send queries to one shared pool sized at twice our average load. ',
      { text: 'Scheduled exports run on the same pool in submission order, so large customers get their files as soon as capacity frees up. ', flawId: 'shared-pool-no-caps' },
      'Dashboard tiles are cached for five minutes per customer.'
    ]}]},
    { heading: 'Tenant access', blocks: [{ type: 'p', content: [
      'Each customer signs in through our SSO and gets a session scoped to its tenant. ',
      { text: 'The query service appends WHERE tenant_id equals the session tenant to every SQL editor query before sending it to the engine with the service account. ', flawId: 'app-injected-tenant-filter' },
      'Query logs are kept for audits.'
    ]}]},
    { heading: 'Ingestion', blocks: [{ type: 'p', content: [
      'Product databases stream changes through Debezium into one Kafka topic per table, and a Flink job commits to Iceberg every five minutes. ',
      { text: 'When a customer onboards or a mapping bug is fixed, we replay its history into the same topics so one code path handles everything. ', flawId: 'backfill-in-live-path' },
      'Schema changes are checked against registered contracts in CI.'
    ]}]},
    { heading: 'Deletion', blocks: [{ type: 'p', content: [
      'Privacy requests arrive through the support portal and are confirmed to the customer within a day. ',
      { text: 'Deletes are applied as merge-on-read delete files, compaction runs monthly, and snapshots are kept for ninety days so analysts can time-travel. ', flawId: 'erasure-not-physical' },
      'Raw events land in S3 before Flink reads them.'
    ]}]}
  ]
}
```
(Word count ≈ 300. Plain segments are kept similar in length to the flaw segments so no sentence stands out.)

### 5.2 Flaws and Staff-level review comments

| id | severity | category | location | Flaw |
|---|---|---|---|---|
| `shared-pool-no-caps` | critical | Noisy neighbour | Query serving, sentence 2 | Exports share a FIFO pool with interactive dashboards with no per-tenant or per-workload limit: one whale's exports set every customer's dashboard latency |
| `app-injected-tenant-filter` | critical | Tenant isolation / security | Tenant access, sentence 2 | Isolation in a free-form SQL editor depends on string-appending a `WHERE` clause and a service account that can read all tenants: `OR 1=1`, `UNION`, CTEs or subqueries escape it |
| `backfill-in-live-path` | major | Freshness isolation | Ingestion, sentence 2 | Replaying a tenant's history through the live topics puts hours of backlog in front of every tenant's live events, breaching all freshness SLAs |
| `erasure-not-physical` | major | Privacy / compliance | Deletion, sentence 2 | MoR deletes + monthly compaction + 90-day snapshots keep the bytes for ~4 months; the raw S3 landing zone and Kafka copies aren't mentioned; "confirmed within a day" is untrue |

**Comments (Staff reviewer; `fix` is the collapsible "Suggested fix"):**

1. **`shared-pool-no-caps`:** "'Twice our average load' is the wrong sizing for a pool shared by jobs whose sizes differ by 1,000×. A dashboard tile needs a fraction of a second; a large customer's 90-day export holds the whole pool for tens of seconds. In a FIFO pool, waiting time grows with the variance of job sizes, so at ~40% average utilisation every small customer's dashboards can take 10+ seconds whenever exports run. This is the problem the dedicated clusters were solving." **Fix:** "Separate workload classes: interactive dashboards and exports in different queues or reservations, exports with lower priority and a concurrency limit. Cap any one tenant's share of the interactive pool (e.g. 25%), with idle-slot sharing so caps don't waste capacity. Give the top few customers their own reservation if their contracts pay for it. Alert on per-tier p95, not pool utilisation."
2. **`app-injected-tenant-filter`:** "A SQL editor lets customers write arbitrary SQL. Appending a predicate doesn't constrain subqueries, CTEs, `UNION`s or `OR` precedence, and the engine runs it as a service account that can read every tenant. One parser bug is a cross-tenant data breach, which is the one failure a pooled model can't have." **Fix:** "Enforce isolation in the engine: row-level access policies keyed on a session attribute the user can't set, or authorized per-tenant views, executed under a per-tenant principal. Disallow functions that bypass policies, and add a cross-tenant canary test to CI. For regulated customers, a per-tenant table or project."
3. **`backfill-in-live-path`:** "Replaying a large customer's year of history through the same topics and Flink job puts that backlog in front of every other tenant's live events. With 3× headroom, a few days of a big tenant's data is half a day of staleness for everyone, and the 5-minute freshness promise is broken for customers who did nothing. It also re-triggers any downstream consumer of those topics." **Fix:** "Run backfills as a separate batch job or a separate topic and Flink job with a capped share of capacity (bootstrap from a snapshot, then catch up from the live stream, as Notion does). Make freshness an SLO per tier and pause backfills when it burns."
4. **`erasure-not-physical`:** "Merge-on-read hides the rows, but the bytes stay in the data files until compaction rewrites them (up to 30 days) and in snapshots for 90 days after that, so time travel can read 'deleted' data for about four months. The raw S3 landing zone and the Kafka topics are separate copies, and so are backups. Telling the customer it's done within a day is a statement Legal can't defend." **Fix:** "Track each request through every copy: raw zone, topics (retention), lake, warehouse, backups. Compact affected files within days and expire snapshots inside the deadline (or rewrite affected files with copy-on-write in a daily batch, clustered by tenant and user so few files are touched). Consider crypto-shredding per-user fields for raw copies. Confirm when bytes are gone, not when rows are hidden."

(Flaw numbers are indicative. Recompute them in the review text if RFC inputs change.)

---

## 6. Interview Drills & Back-of-the-Envelope Calculator

### 6.1 Estimation exercise (`kind: 'estimate'`, id `mastery-22-multitenant-analytics-sizing`, difficulty `core`)

**Prompt:** "A SaaS analytics product ingests 1 B events a day for 60 tenants and keeps 180 days. The largest tenant produces 30% of events. Size the noisy-neighbour risk, a backfill, the silo option and the erasure window before choosing a tenancy model."

**Givens:** 100 B per event in Parquet · the whale's export reads all columns for 180 days of its own data (tenant-clustered) · shared pool of 1,000 slots at 100 MB/s each · whale runs 40 exports an hour · ingest pipeline capacity is 3× the average event rate · the whale backfills 5 days of history through the shared pipeline · a silo per tenant needs at least 100 slots; slots cost $0.05/slot-hour, 730 h/month · erasure: merge-on-read, monthly compaction (30 d), 90-day snapshot retention, 1-day request batch.

| Input id | Label | Unit | Answer | Tolerance | Hint |
|---|---|---|---|---|---|
| `exportTB` | Bytes per whale export | TB | 5.4 | 1.2 | `0.3 × 1 B × 180 × 100 B`. |
| `util` | Pool utilisation from exports alone | % | 60 | 1.2 | `5.4 TB ÷ (1,000 × 100 MB/s) = 54 s` per export × 40/h ÷ 3,600 s. |
| `drainH` | Hours every tenant is stale during the backfill | h | 18 | 1.2 | `1.5 B events ÷ (3λ − λ)`, λ = 1 B / 86,400 s. |
| `siloMonthly` | Monthly compute for 60 silos at the minimum | $ | 219,000 | 1.2 | `60 × 100 × $0.05 × 730`; pooled 1,000 slots = $36,500. |
| `removalDays` | Days until a deleted row's bytes are gone | days | 121 | 1.1 | `1 + 30 + 90`. |

**Solution (step-by-step check):**
1. Export: `0.3 × 1e9 × 180 × 100 B = 5.4 TB`. On the whole pool: `5.4e12 ÷ 1e11 B/s = 54 s`.
2. Utilisation: `40 × 54 s = 2,160 s` per hour → **60%** from exports alone, before any dashboard. In a FIFO pool, dashboards wait behind 54 s jobs: cap the whale or move exports to their own class.
3. Backfill: `0.3 × 1e9 × 5 = 1.5 B` events. λ = 11,574 ev/s, spare = 2λ = 23,148 ev/s → `64,800 s ≈ 18 h` of staleness for every tenant.
4. Silos: `60 × 100 slots × $0.05 × 730 = $219,000/month` vs `$36,500` pooled (6×), and most silos idle.
5. Erasure: `1 + 30 + 90 = 121` days, four times a one-month window; snapshots dominate. Weekly compaction + 7-day snapshots → 15 days.

### 6.2 Defend exercises (`kind: 'defend'`; ids prefixed `mastery-22-multitenant-analytics-`; `minWords` 80)

**D1: `whale-wants-dedicated` (difficulty `core`), "The whale wants its own cluster."** Prompt: "Your largest customer (35% of events, 20% of revenue) says month-end dashboards take 30 s and asks for a dedicated cluster. Smaller customers also complain at month-end. You run one pooled ClickHouse cluster. What do you do, and how do you price it?" Rubric:
- *Diagnose first:* "Find who waits behind what: the whale's own exports/month-end reports vs everyone's dashboards; per-tenant and per-workload query time from system tables" / mid: "they're big, give them a cluster" / red flag: "scale the cluster up and hope".
- *Cheapest fix:* "Workload classes (interactive vs export), per-tenant concurrency caps/quotas, export queue with lower priority; pre-aggregate the month-end views."
- *Isolation options with cost:* "Compute-compute separation over shared storage (dedicated compute, same data) vs separate service; cost floor and ops per silo."
- *Pricing:* "Dedicated capacity is an Enterprise SKU priced from its slot/CPU floor; isolation tier = price tier."
- *Verify:* "Per-tier p95 SLOs and per-tenant usage dashboards before and after."
Model answer: separate workload classes and cap the whale first; offer dedicated compute on shared storage as a priced add-on; keep the pooled path for everyone else; measure per tier.

**D2: `erasure-end-to-end` (difficulty `staff`), "Right to erasure across the pipeline."** Prompt: "A user of one of your customers requests deletion. Their events are in Postgres, Kafka (7-day retention), an S3 raw zone (forever), an Iceberg lake (MoR, monthly compaction, 90-day snapshots), a Snowflake warehouse fed nightly, daily backups kept 35 days, and aggregated dashboards. Design the deletion process and say when you can tell the customer it's done." Rubric:
- *Inventory copies:* "Every copy, its retention and its delete mechanism; aggregates that no longer identify the user may stay (state the policy)" / mid: "run DELETE in the warehouse" / red flag: "lake files are immutable so we can't".
- *Physical removal:* "Batch requests, compact affected files, expire snapshots inside the deadline; cluster by tenant/user so few files are touched."
- *Raw and immutable copies:* "Crypto-shred per-user keys in the raw zone; let Kafka age out within its retention; backups age out or restore-and-redact."
- *Propagation:* "Delete upstream first, then propagate bronze → silver → gold; stop replays/backfills from re-adding the user (tombstone list checked at ingest)."
- *Proof:* "Per-request tracker with a completion time per copy; confirm when the last copy is gone."
Model answer: a request ledger, deletion propagated from source, CoW or MoR + compaction + snapshot expiry inside 30 days, crypto-shredding for raw/immutable copies, a suppression list on ingest, and completion reported per copy.

**D3: `platform-chargeback` (difficulty `staff`), "Quotas and chargeback for the internal data platform."** Prompt: "200 teams share a 20,000-slot warehouse. Month-end finance jobs miss deadlines because ML teams' experiments fill the pool, and Finance wants each team charged for its usage. Design reservations, limits and chargeback." Rubric:
- *Reservations:* "Baseline reservations for critical workloads (finance close), shared pool with idle-slot sharing, autoscale caps" / mid: "give every team a reservation" / red flag: "first come, first served with more slots".
- *Limits:* "Per-team concurrency and bytes-billed caps, separate classes for scheduled vs ad hoc, priority at admission."
- *Attribution:* "Measured slot-seconds per job via labels/query tags; idle and reserved-but-unused capacity allocated by a stated rule; storage separately."
- *Showback before chargeback:* "Publish per-team cost first, fix tagging gaps (unattributed %), then charge."
- *Governance:* "Budgets with alerts (resource monitors / budgets), owner per reservation, review of top queries."
Model answer: tiered reservations with idle sharing, per-team caps and workload classes, job-level metered attribution with an explicit rule for idle capacity, showback then chargeback, budgets and alerts.

### 6.3 Quick-check MCQ (`kind: 'mcq'`, id `mastery-22-multitenant-analytics-truths`, difficulty `warmup`)
**Prompt:** "Which statements are true?" Options:
- A shared query pool at 40% average utilisation can't have a noisy-neighbour problem. (Wrong: FIFO waiting grows with job-size variance; one tenant's large jobs make everyone wait.)
- Giving each pricing tier its own reservation protects other tiers, but not tenants in the whale's own tier. **(correct)** Explanation: bridging bounds the blast radius to the tier; a per-tenant cap or silo is still needed.
- Attributing compute cost by rows stored is accurate because queries scan data in proportion to its size. (Wrong: query rate and query shape, not stored rows, drive compute; the whale with exports used 89% of compute while storing 40%.)
- A merge-on-read delete removes the bytes from object storage immediately. (Wrong: rows are hidden; bytes stay until compaction, snapshot expiry and file cleanup.)
- Replaying one tenant's history through the shared ingest pipeline delays every tenant's live data unless it runs in a capped separate lane. **(correct)** Explanation: in a FIFO pipeline the backlog sits in front of live events.
- Appending `WHERE tenant_id = ?` to user-written SQL is equivalent to row-level security. (Wrong: subqueries, CTEs, UNIONs and OR precedence escape it, and the service account can read everything.)

---

## 7. Verified Reading Room

URLs below were fetched or located in this session (Dec 2026). None is in the Continuity Ledger. The first five are the required readings; supplementary sources follow.

1. **Tie, Louie, Chow, Im, Modi, Jiao (Notion). "Building and scaling Notion's data lake" (1 Jul 2024).** https://www.notion.com/blog/building-and-scaling-notions-data-lake *(loaded)*
   *Takeaway:* Notion moved CDC from 480 Postgres shards (Debezium per host → one Kafka topic per table) into Hudi on S3 because ~90% of its upserts were updates, which made Snowflake ingestion slow and expensive; Iceberg lacked update-heavy optimisation and Debezium support in 2022. It worked because incremental ingestion runs continuously (minutes for most tables, up to two hours for the block table) while full snapshots (10+ hours, ~2× cost) are reserved for bootstrapping, and it saved over $1 M in 2022.
2. **Artoul, Watt (Datadog). "Introducing Husky, Datadog's Third-Generation Event Store" (17 May 2022).** https://www.datadoghq.com/blog/engineering/introducing-husky/ *(loaded)* · follow-up: Intskirveli, Watt "Husky: Exactly-once ingestion and multi-tenancy at scale" (22 Feb 2023): https://www.datadoghq.com/blog/engineering/husky-deep-dive/ *(loaded)*
   *Takeaway:* In earlier generations one misbehaving node could hurt every tenant, and a bursting tenant slowed others on its shard. Husky separates writers, compactors and readers over object storage and FoundationDB metadata, isolates each tenant in its own table (never mixing tenants in a file), gives tenants time-bounded shard placements resized by an autosharder because tenant volume can jump 1–2 orders of magnitude, and caps or pools query compute per product or tenant. The cost: file count grows almost linearly with tenants per writer, and every file is paid for.
3. **Cloudflare. "Explaining Cloudflare's ABR Analytics" (29 Sep 2020).** https://blog.cloudflare.com/explaining-cloudflares-abr-analytics/ *(loaded)*
   *Takeaway:* Customer traffic spans nine orders of magnitude, so one dashboard query reads a few hundred rows for one customer and billions for another. Cloudflare writes the same data at several sample rates (100% down to 0.0001%, ~12% extra storage) and answers each query at the resolution its size needs, which keeps query time predictable per tenant and kept dashboards loading during a simulated server failure.
4. **Scriva (Canva). "Our journey to Snowflake monitoring mastery" (12 Nov 2024).** https://www.canva.dev/blog/engineering/our-journey-to-snowflake-monitoring-mastery/ *(loaded)*
   *Takeaway:* Warehouses bill by time, so concurrent queries in the same hour can't be separated without an attribution model. Canva built per-query cost attribution, tied queries to dbt models and teams through query tags (hitting the 2,000-character tag limit), and found that mapping cost to owners and dollars changed what stakeholders chose to run.
5. **Utwani, Shiu (Amplitude). "Optimizing Redshift Performance with Dynamic Schemas" (5 Jun 2015).** https://amplitude.com/blog/optimizing-redshift-performance-with-dynamic-schemas *(loaded)*
   *Takeaway:* Amplitude replaced a multi-tenant system with a Redshift cluster per customer so one customer's heavy queries and loads couldn't affect others, and replaced JSON property columns with per-event-type tables whose columns are added by an hourly schema job. Queries got 10–30× faster; the price is a cluster per customer, which is the silo cost floor this chapter measures.

Supplementary (loaded unless noted): Azure Data Explorer "Workload groups": https://learn.microsoft.com/en-us/kusto/management/workload-groups · Snowflake "Working with resource monitors": https://docs.snowflake.com/en/user-guide/resource-monitors · BigQuery "Introduction to reservations": https://docs.cloud.google.com/bigquery/docs/reservations-intro · Amazon Redshift "Workload management": https://docs.aws.amazon.com/redshift/latest/dg/cm-c-implementing-workload-management.html · ClickHouse "Multi tenancy" guide: https://clickhouse.com/docs/products/cloud/guides/best-practices/multitenancy · Databricks "Prepare your data for GDPR compliance" (Delta): https://docs.databricks.com/aws/en/security/privacy/gdpr-delta · AWS whitepaper "SaaS Tenant Isolation Strategies" (2020; silo/pool/bridge): https://docs.aws.amazon.com/whitepapers/latest/saas-tenant-isolation-strategies/the-bridge-model.html (search summary; the fetcher returned a different page).

Considered and not cited as required readings: Dageville et al. "The Snowflake Elastic Data Warehouse" (SIGMOD 2016; PDF located, text not extractable) · GoCardless "Implementing Data Contracts at GoCardless" (Medium 403; search summary only) · AWS Big Data Blog "How Zoom implemented … efficient GDPR deletes using Apache Hudi" (body not returned) · Dremio "Apache Iceberg and the right to be forgotten" (hypothetical numbers) · Apache Pinot multi-tenant playbook (search summary).

---

## 8. Builder notes and deliberate deviations

- Folder `src/chapters/mastery/22-multitenant-analytics/`, registry entry `id: 'mastery-22-multitenant-analytics'`, `book: 'mastery'`, `number: 22`, title `Design a Multi-Tenant Analytics Pipeline`. Tabs (storageKey `mastery-22-multitenant-analytics-tabs`): Core & Simulator · Cloud & AI Map · Design Doc Critique · Interview Drills · Real-World Blogs.
- Core & Simulator tab: the blast-radius table from section 1 as a compact `<table>`, the three trade-offs as a short list, then Tenant Isolation Lab. Under the canvas, one `<Prose>` paragraph on schema evolution and data contracts (Hard Parts Ch 14: data products owned by producers, contracts as the interface; Amplitude's hourly schema job as the opposite, consumer-side approach) and one on sampling/resolution tables (Cloudflare ABR) as a third isolation lever besides caps and silos, since neither is a simulator control.
- Copy the shape of `ddia/06-replication` (`Simulator.tsx` with presets + Advanced `<details>` with four sub-headings). The built-in qps slider is relabelled via `unit: 'dashboard queries/min'`.
- Deliberate deviation 1: compute is an M/G/1 FIFO approximation per lane with p95 ≈ service + 3 × mean wait. Real engines use fair scheduling and run many queries concurrently, which softens but doesn't remove the effect. Indicative.
- Deliberate deviation 2: tenants within a tier are identical; only the whale is special. The non-whale mix (units 3 / 1 / 0.25, query weights 4 / 1.5 / 0.5) is fixed.
- Deliberate deviation 3: idle-slot sharing in Bridged is a one-pass estimate (half of each other tier's idle slots); caps are hard and don't borrow.
- Deliberate deviation 4: siloed pools are sized at 60% of average load with a 50-slot floor; no autoscaling for bursts, which is why the whale's own silo still queues behind its exports.
- Deliberate deviation 5: the pipeline is a FIFO with 3× headroom; per-tier commit intervals change freshness only, not file counts (M21 owns small files).
- Deliberate deviation 6: erasure counts files touched with a uniform occupancy estimate, ignores neighbour sharing below one file per tenant-day, and covers the lake only; upstream copies appear as an event.
- Deliberate deviation 7: schema evolution and data contracts are taught in prose, the RFC context, and D2's suppression list, not as a simulator control (control budget).
- Matrix cells marked *(unverified)* must be verified or removed before shipping: BigQuery quotas, max bytes billed, row-level policies, JOBS slot-ms, idle-slot sharing, time travel/fail-safe; Redshift RLS and Serverless billing; all Athena cells; ADX RLS and `.purge`; Snowflake row access policies and Time Travel/Fail-safe; Databricks warehouse queuing and row filters; ClickHouse quotas, billing, deletes; Pinot tenant tags and upsert deletes; all Trino cells; Postgres cells. Constants `E`, tenant mix, `SLOT_BPS`, `BASE`, `C`, `SLOT_HR`, `PIPE_*`, `STORE`, `FILE`, `U_DAYS`, `K_MAX`, `K`, `LANE` and the SLAs are indicative.
- All ids and storage keys prefixed `mastery-22-multitenant-analytics-`.
