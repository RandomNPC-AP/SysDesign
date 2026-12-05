# Spec: M20 · Design Real-Time Ad-Click Aggregation

- **Slug / chapter id:** `mastery-20-ad-click-aggregation` → `src/chapters/mastery/20-ad-click-aggregation/` (`index.tsx`, `sim.ts`, `data.tsx`, `Simulator.tsx`).
- **Type:** Case Study → pressures `mastery-19-stream-processing`. It applies M19's exactly-once scope, idempotent upsert sinks, watermark and allowed-lateness mechanics without re-deriving them. `mastery-22-multitenant-analytics` later reuses the pipeline shape.
- **Synthesized sources:** Alex Xu *System Design Interview Vol 2* **Ch 6** Ad Click Event Aggregation (requirements, query API, raw vs aggregated data, the aggregation service as a DAG of map/aggregate/reduce nodes, hotspot handling, reconciliation, data recalculation, fault tolerance, Lambda vs Kappa) · DDIA 2nd Ed **Ch 11** Batch Processing (deterministic recompute from immutable input, outputs written to new files and swapped) and **Ch 12** Stream Processing (reprocessing data for application evolution) · Petrov *Database Internals* **Ch 1** (row- vs column-oriented stores, wide-column stores, for the serving-store choice).
- **3-Lens angle:**
  - **FAANG:** Billions of clicks a day feed billing and budget pacing. A viral ad concentrates its clicks on one partition. Stream totals must be reconciled with a batch recompute. Google's Photon joins clicks to queries at most once in real time and exactly once eventually, using a Paxos-backed registry of processed click ids *(verified, Photon summary)*. Mesa applies ads metrics in versioned batches every few minutes, and users never see a partially applied update *(verified, Mesa summary)*.
  - **Data/Infra:** Kappa-style replay after a bug fix. Reprocessing time is backlog divided by replay capacity, and that only works if the log still holds the input. Write the corrected output to a new table and switch readers to it atomically. Don't overwrite live rows. Kreps: start a second job from the start of retained data, write to a new table, cut over, then delete the old one *(verified, Kreps 2014)*.
  - **SaaS:** Product analytics on ClickHouse with insert-time aggregation (materialized views into `SummingMergeTree` / `AggregatingMergeTree`) covers 90% of needs. Retried inserts are deduplicated by block hash or `insert_deduplication_token` *(verified, ClickHouse docs)*. Cloudflare served ~6M HTTP requests/s of analytics this way on 36 nodes *(verified, Cloudflare 2018)*.
- **Overlap boundary (enforced):**
  - Exactly-once vs effectively-once, Kafka transactions, checkpoint/2PC sinks, watermark delay vs allowed lateness (and the exponential late-drop model), idle-partition watermark stalls, CDC slots and compacted topics belong to `mastery-19-stream-processing`. **Applied here, not re-taught:** the crash-replay duplicate count `λ·C/2` appears in one event line, and late data is a single "share later than allowed lateness" input, not M19's delay model.
  - Partitions, consumer groups and retention as a replay budget belong to `mastery-05-logs-and-queues`. Retention appears here only as **"can the replay still read the bug's start?"**
  - Single counter row per post (write-hot DB key, write-salting) belongs to `mastery-01-partitioning`. This chapter's hot key is in the **stream processor's keyed partitioning**, and the fix is **two-stage aggregation** (local pre-aggregate + global merge). Salting gets one line for contrast.
  - Cache hot keys are `mastery-03`. Rate limiting and click-flood throttling are `mastery-24`. Ledger, PSP idempotency and money reconciliation (ledger ↔ PSP ↔ bank) belong to `mastery-18`. Reconciliation here means **stream totals vs a batch recompute of the same raw clicks**, not a ledger match.
  - Columnar file formats, encodings and pruning belong to `mastery-21`. The serving-store choice here is about the **write model** (upsert vs increment vs rollup), **dedup** and **atomic swap**, not scan internals.
  - Readings must not be GitHub 2018, Cloudflare 2020 Byzantine, Dynamo, Discord trillions, AWS retries, or anything in the Continuity Ledger. Confluent EOS, Carbone ABS, Akidau Streaming 102, DBLog and Shopify CDC are M19's. Uber's ad-events post was reserved for this module and is used here.
- **Primitives used:** `ArchitectureCanvas` (controlled mode, 4 presets, Advanced drawer with four sub-groups, `renderPanel` with a Recharts per-partition load chart), `TradeoffMatrix` (with `category`), `DesignDocCritique`, `ExerciseCard` (`estimate` + `mcq` + 3× `defend`).
- **Honesty rule:** Every constant (per-partition capacity, price per click, invalid-traffic share, duplicate rates, archive throughput, row bytes) is **indicative**. Facts marked *(verified Dec 2026)* were read from the source in this session. *(unverified)* facts are from memory and must be checked before the matrix ships. The UI footnote says "indicative; verify against current docs". The simulator is a **closed-form steady-state model** plus **one incident** (a 30-minute viral spike, a node kill, a 10-minute fraud-service outage, or one bug-fix replay) with a stated duration. It is not a discrete-event simulation.

---

## 1. The Mental Model (Executive Brief)

### Core problem
An ad network logs every click: `click_id`, `ad_id`, `campaign_id`, user and device signals, event time. Three consumers need different things:

| Consumer | Needs | Tolerates |
|---|---|---|
| **Budget pacing** (stop serving an ad when its budget is spent) | Per-ad spend within seconds | Small over/under-count; a lag of minutes means overspend |
| **Advertiser dashboards** | Clicks per ad per minute, top-N ads, filters by country/device | Seconds of staleness; late corrections |
| **Billing / invoices** | Exactly the valid, de-duplicated clicks per ad per day | Hours of delay; **no** double counting, **no** silent loss |

One pipeline serves all three: clicks → Kafka → validate and de-duplicate → filter invalid traffic → tumbling one-minute windows per `ad_id` → serving store. Raw clicks are also archived for batch recompute. The hard parts aren't the window. They are **skew** (one viral ad), **duplicates** (client retries, bots), **reconciliation** (the stream must agree with a batch recompute), and **correction** (a bug shipped on Tuesday and was found on Friday).

### Why naive solutions fail at scale
1. **"Key the stream by `ad_id`; partitions spread the load."** Keying puts all of one ad's clicks on one partition. When one ad takes 30% of traffic, that partition runs above capacity while the others idle. Adding partitions doesn't help: the hot ad's share stays on one partition. With credit-based backpressure, the source tasks block on the hot channel, so **every** ad falls behind *(Flink backpressure behaviour, unverified detail)*. Alex Xu's answer is to give hot ads extra aggregation capacity. The general answer is **two-stage aggregation**: any node partially aggregates any ad, then a merge stage receives at most one partial per node per flush.
2. **"Increment a counter per (ad, minute) in a KV store."** Increments aren't idempotent. An ambiguous `UpdateItem ADD` failure retried by the SDK can count twice *(verified, AWS Database Blog)*. Bigtable doesn't retry `ReadModifyWriteRow`, and its docs steer you to aggregate cells *(verified, Bigtable docs)*. Every job restore re-adds the `λ·C/2` events since the checkpoint (M19), and a bug-fix replay re-adds the whole replay window. Upserting the window's total, keyed by `(ad_id, window_start)`, absorbs all three.
3. **"Dedup by `click_id` in keyed state with a short TTL; retries happen within seconds."** Client retries do. Bot replays, SDK re-sends after reconnect and cross-device dupes don't. Each duplicate that arrives after its id has expired from state is billed. Longer TTLs cost state: `λ · TTL · ~40 B`. Photon keeps processed click ids in a Paxos-replicated registry for **N days**, trading storage against lost revenue *(verified, Photon summary)*.
4. **"The stream is the source of truth."** It never sees the whole day at once: it drops data later than allowed lateness, misses duplicates outside its TTL and fails open during fraud-service outages. Invoices come from a **batch recompute over the immutable raw archive**, or from stream totals that have been **reconciled** against it. Alex Xu's design runs a batch reconciliation at the end of each day.
5. **"A bug? Reset offsets and rerun the job over the live table."** Three things break. (a) Increment sinks double everything replayed. (b) For the replay's duration, dashboards and billing exports read a mix of corrected and uncorrected minutes. (c) If the bug is older than the log's retention, the start of the damage can't be replayed. Kappa means: replay from the retained log (or a raw archive) into a **new** table, verify it, then switch readers atomically. Keep the old table so you can roll back *(verified, Kreps 2014)*.
6. **"Lambda: run a batch layer to fix whatever the stream gets wrong."** That's two implementations of the same logic, and they drift apart. Kreps called keeping them in sync "exactly as painful as it seems" *(verified, 2014)*. Run batch as **reconciliation and replay input**, not as a second serving path, unless the batch is the billing system of record.
7. **"Pick a KV store for serving; it's fast."** Point reads of `(ad, minute)` are fast. Advertiser dashboards ask "top 100 ads by clicks in the last hour, filtered by country", a scan-and-group over every active ad. Columnar OLAP stores (ClickHouse, Pinot, Druid, BigQuery) are built for that scan. KV stores need a precomputed row for every query shape (Petrov Ch 1: row vs column layout).

### The 3 trade-offs interviewers actually probe
1. **Keyed aggregation vs two-stage aggregation.** *Mid-level:* "partition by ad id, add partitions for hot ads". *Senior/Staff:* the hottest key's share sets a throughput ceiling of `c / (h + (1 − h)/N)` per job. Two-stage aggregation removes the ceiling: the hot ad reaches the merge stage at `N/F` partials per second. The costs are one flush interval of latency, a second shuffle, and merge functions that must be associative (sum, count, HLL for uniques). Detect hot ads, don't guess them.
2. **Upsert vs increment in the serving store.** *Mid-level:* "atomic counters are atomic, so they're safe". *Senior/Staff:* atomic isn't idempotent. Write `(ad_id, window_start) → total` as an upsert (or use the store's dedup token) so crash replays, SDK retries and bug-fix replays all converge. Use increments only behind an id-keyed dedup step, and never as the target of a replay.
3. **Replay in place vs replay into a new table + swap (vs batch recompute).** *Mid-level:* "rerun the job from the bug's start". *Senior/Staff:* first check the replay source. Is the bug's start still in Kafka retention or the archive? Replay time is `events ÷ replay capacity`. Readers must never see a half-corrected range, so replay into a new table and swap atomically (alias, view, `EXCHANGE`, versioned batch as in Mesa). Invoices already sent need credits, not silent changes. Reconciliation is what tells you the bug exists.

---

## 2. Interactive Simulator Spec: "Ad-Click Aggregation Lab"

One canvas, left to right: **ad servers / SDKs** send clicks to **Kafka**. The **validate & dedup** stage (keyed state on `click_id`) calls the **fraud scorer**. The **aggregator** runs keyed by `ad_id`, or in two-stage mode as **pre-aggregate** then **merge**. It writes one-minute totals to the **serving store**, which **dashboards & pacing** read. Kafka is also copied to the **raw archive**, which a **batch recompute** reads nightly for **reconciliation**. A **replay job** appears when a bug fix is being replayed.

The user picks the click rate, the hot ad's share, keyed vs two-stage aggregation, the serving-store write model and how a bug fix is replayed, then breaks things: kill the aggregator, the serving store or the batch job; cut the fraud scorer. Metrics show the hottest partition's utilisation, effective throughput and staleness, duplicates billed, stream-vs-batch drift, replay time and exposure, and dedup state.

Fixed model assumptions (stated in the canvas description): 100,000 active ads; one-minute tumbling event-time windows; watermark delay 10 s (M19 mechanics, fixed here); a viral spike lasts 30 min, after which the hot ad falls back to 1% of clicks at the same total rate; checkpoints every 120 s (Uber's setting); counts are expected values; dollars use a blended **$0.10 per click** (indicative).

### 2.1 Nodes

| id | label | kind | x | y | sublabel | failable |
|---|---|---|---|---|---|---|
| `ads` | Ad servers & SDKs | client | 5 | 40 | `{λ}/s clicks · {d}% dup` | no |
| `kafka` | Kafka (clicks) | queue | 20 | 40 | `retention {R}` | no |
| `dedup` | Validate & dedup | service | 36 | 40 | `click_id TTL {TTL} · {dedupGB} GB` | no |
| `fraud` | Fraud scorer | external | 36 | 12 | `invalid {i}% · {failMode}` | no |
| `agg` | Aggregator | service | 54 | 40 | keyed: `by ad_id · {N} partitions` / two-stage: `pre-agg {N} · flush {F}s` | yes |
| `merge` | Global merge | service | 68 | 40 | two-stage only: `{mergeRps}/s partials`; keyed: `idle (keyed mode)` | no |
| `serve` | Serving store | db | 82 | 40 | `OLAP upsert` / `KV increment` / `KV upsert` | yes |
| `dash` | Dashboards & pacing | external | 96 | 22 | `fresh {freshS}s` | no |
| `archive` | Raw archive (object store) | storage | 20 | 82 | `on` / rose `off` | no |
| `batch` | Batch recompute & reconcile | service | 54 | 82 | `{cadence}` | yes |
| `replay` | Replay job | service | 68 | 68 | `{replayMode} · {Rn} nodes` / `idle` | no |

`height = 440`. Groups: `{ id: 'speed', label: 'Streaming path', x: 14, y: 26, w: 76, h: 30 }`, `{ id: 'truth', label: 'Batch & correction', x: 14, y: 60, w: 64, h: 34 }`. `controls.nodeFailure = true`. `controls.partition = { label: 'Fraud scorer unreachable (10 min)', severs: ['e-dedup-fraud'] }`. `controls.qps = { min: 5000, max: 500000, initial: 20000, step: 5000, unit: 'clicks/s' }`.

### 2.2 Edges

| id | from → to | async | label |
|---|---|---|---|
| `e-ads-kafka` | ads → kafka | yes | `{λ}/s` |
| `e-kafka-dedup` | kafka → dedup | yes | `lag {backlog}` |
| `e-dedup-fraud` | dedup → fraud | no | `score` ; rose `fail open` / amber `holding` during the outage |
| `e-dedup-agg` | dedup → agg | yes | keyed: `hot partition {hotRps}/s` ; two-stage: `round-robin {λ/N}/s per node` |
| `e-agg-merge` | agg → merge | yes | two-stage: `{mergeRps}/s partials (hot ad {N/F}/s)` ; keyed: idle |
| `e-agg-serve` | agg → serve | no | keyed mode only: `{rows}/min rows` + `upsert` / rose `ADD` |
| `e-merge-serve` | merge → serve | no | two-stage only: same label |
| `e-serve-dash` | serve → dash | yes | `fresh {freshS}s` |
| `e-kafka-archive` | kafka → archive | yes | `raw clicks` / severed look (idle, rose label `not archived`) when archive off |
| `e-archive-batch` | archive → batch | yes | `nightly` / `hourly` |
| `e-batch-serve` | batch → serve | yes | `reconcile: {diffPct}%` |
| `e-kafka-replay` | kafka → replay | yes | replay from Kafka: `{eventsReplayed}`; idle otherwise |
| `e-archive-replay` | archive → replay | yes | replay from archive; idle otherwise |
| `e-replay-serve` | replay → serve | no | `→ new table, swap` / rose `→ live table` |

Node health: `agg` is `critical` when ρmax ≥ 1 (the hot partition is saturated), `degraded` when ρmax ≥ 0.8, and down when killed. `merge` is `degraded` when the merge-partition utilisation is ≥ 0.8. `serve` is `critical` when it receives increments during a crash replay or an in-place replay, and `degraded` during an in-place upsert replay (mixed reads). `dash` is `degraded` when freshness exceeds 60 s. `dedup` is `degraded` when leaked duplicates exceed 0.1%, or when state exceeds 10 GB. `archive` is `critical` when it's off and a replay needs it. `batch` is down when killed.

### 2.3 Controls (always visible: 5)

| # | Control | Type | Range / options | Default |
|---|---|---|---|---|
| 1 | Clicks/s λ | built-in `qps` slider | 5,000 – 500,000 | 20,000 |
| 2 | Hot ad share h (30-min viral spike) | Slider (%, discrete) | 0.1, 1, 5, 10, 30, 50 | 1 |
| 3 | Aggregation | Segmented | `Keyed by ad_id` · `Two-stage (pre-agg + merge)` | Keyed by ad_id |
| 4 | Serving-store write | Segmented | `OLAP upsert (ad, minute)` · `KV increment counters` · `KV upsert (ad, minute)` | OLAP upsert |
| 5 | Bug fix (5% over-count bug) | Segmented | `No bug` · `Kappa: new table + swap` · `Replay in place` · `Batch recompute (Lambda)` | No bug |

### 2.4 Advanced drawer (`<details>`, collapsed; four sub-groups)

**Aggregation capacity**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Partitions / aggregator nodes N | Slider (discrete) | 8, 16, 32, 64 | 16 | Hot-partition load, merge fan-in |
| Pre-agg flush interval F | Slider (s, discrete) | 1, 5, 30 | 5 | Merge rate, added latency |

**Dedup & invalid traffic**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Duplicate rate d | Slider (%) | 0.5, 2, 5 | 2 | Leaked duplicates |
| Duplicate delay mean M_d | Slider | 10 s, 2 min, 30 min | 10 s | Leaked duplicates |
| Dedup TTL | Slider | 1 min, 10 min, 1 h, 24 h | 10 min | Leak vs state |
| Invalid-traffic share i | Slider (%) | 2, 8, 15 | 8 | Fraud outage |
| Fraud-scorer outage behaviour | Segmented | `Fail open (bill now, refund later)` · `Hold clicks (delay billing)` | Fail open | Partition |

**Reconciliation**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Clicks later than allowed lateness L | Slider (%) | 0, 0.1, 1, 5 | 0.1 | Stream under-count |
| Reconciliation cadence | Segmented | `Daily` · `Hourly` | Daily | Standing exposure |

**Replay**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Bug age at fix A_b | Slider (h, discrete) | 6, 24, 72, 120 | 24 | Events to replay, $ wrong |
| Kafka retention R | Segmented | `24 h` · `3 d` · `7 d` | 3 d | Replay source |
| Raw archive replayable | Toggle | on / off | on | Replay source, batch input |
| Replay nodes R_n | Slider (discrete) | 8, 16, 64 | 16 | Replay time |

(In `Keyed` mode F shows `disabledText: 'n/a (keyed)'`. With `No bug`, A_b, R, R_n show `disabledText: 'n/a (no bug)'`.)

### 2.5 State rules and math (pure, deterministic, bounded)

`simulate = makeSimulate(params)` memoized on params. Every output passes through `finite()`. Durations above 24 h display as `>24 h`. Dollars above $1B display as `>$1B`. Counts round to integers (`<1` shown as `<1`).

**Constants (indicative)**
```
HOUR       = 3600 ; DAY = 86400
C_NODE     = 20000      // events/s one aggregator partition / pre-agg node can process (dedup lookup + window update)
ADS        = 100000     // active ads
BASE_H     = 0.01       // hot ad share outside the spike
SPIKE_S    = 1800       // viral spike duration
WD_S       = 10         // watermark delay (M19; fixed)
CKPT_S     = 120        // checkpoint interval (Uber 2021)
CPC        = 0.10       // $ per billed click, blended
DEDUP_B    = 40         // bytes per remembered click_id
ROW_B      = 100        // bytes per (ad, minute) aggregate row
BUG_ERR    = 0.05       // the bug over-counts 5%
OUTAGE_S   = 600        // fraud scorer partition
ARCHIVE_EPS = 1000000   // max events/s readable from the raw archive for replay
BATCH_EPS  = 2000000    // batch recompute throughput
BATCH_WAIT_S = 43200    // average wait for the next nightly batch
CAP_S      = 86400      // display ceiling
```

**Step 1: hot partition (keyed mode)**
```
share(h)  = h + (1 − h)/N                     // share of all clicks on the hottest partition
hotRps    = λ · share(h)
ρmax      = hotRps / C_NODE
capKeyed(h) = C_NODE / share(h)                // job throughput ceiling: sources block on the hot channel
eff       = min(λ, capKeyed(h))
lagGrow   = λ − eff                             // events/s added to Kafka lag during the spike
backlog   = lagGrow · SPIKE_S
behindS   = SPIKE_S · (1 − eff/λ)               // how far results trail real time at the end of the spike
spareAfter = capKeyed(BASE_H) − λ
catchUpS  = backlog == 0 ? 0 : spareAfter > 1 ? min(CAP_S, backlog / spareAfter) : CAP_S   // ">24 h (saturated)"
```

**Step 2: two-stage mode**
```
nodeRps   = λ / N ;  ρpre = nodeRps / C_NODE              // round-robin: every node sees the same load
xCold     = λ · (1 − h) · F / N                           // non-hot clicks per node per flush
Dpart     = 1 + ADS · (1 − e^(−xCold/ADS))                 // distinct ads per node per flush (hot ad = 1)
mergeRps  = N · Dpart / F                                  // partials/s into the merge stage
ρmerge    = (mergeRps / N + N/F) / C_NODE                  // worst merge partition = average + hot ad's N/F
reduction = 1 − mergeRps / λ                               // shown as "{x}% fewer records"
eff       = min(λ, N · C_NODE)                             // pre-agg ceiling (uniform)
lagGrow, backlog, behindS as in Step 1 with this eff ; catch-up spare = N·C_NODE − λ
addedLatS = F
```

**Step 3: freshness**
```
freshS = WD_S + (twoStage ? F : 0) + behindS               // at the end of the spike
label ">1 h (saturated)" when catchUpS == CAP_S
```

**Step 4: duplicates**
```
leak      = d · e^(−TTL / M_d)                             // share of clicks billed twice
leakPerH  = λ · leak · HOUR ; $ = × CPC
dedupGB   = λ · TTL · DEDUP_B / 1e9
crash (kill agg): replay since checkpoint = λ · CKPT_S/2
  KV increment → dupCrash = λ · CKPT_S/2 ($ = × CPC)
  upsert       → 0                                         // (M19: deterministic event-time windows)
```

**Step 5: fraud-scorer outage (partition)**
```
fail open: invalidBilled = λ · i · OUTAGE_S ($ = × CPC; refunded only at reconciliation)
hold:      held = λ · OUTAGE_S ; pacing/billing delayed OUTAGE_S ; catch-up = held / spare (spare from Step 1/2 at BASE_H)
```

**Step 6: stream vs batch reconciliation**
```
underPct  = L                                              // dropped by the stream as too late; batch has them
overPct   = leak (+ fail-open invalid share of the day if partitioned: i · OUTAGE_S / DAY)
netPerDay = λ · DAY · (overPct − underPct)                  // positive = stream over-bills
diff$Day  = |netPerDay| · CPC
cadenceH  = daily ? 24 : 1
standing$ = diff$Day / 24 · cadenceH                        // dollars billed wrong before the next correction
batch killed → "no reconciliation: ${diff$Day}/day accumulates uncorrected"
```

**Step 7: bug-fix replay (control 5 ≠ No bug)**
```
eventsBug = λ · A_b · HOUR
wrong$    = eventsBug · BUG_ERR · CPC                       // over-billed while the bug ran
replayCap = R_n · C_NODE
source:
  A_b ≤ R_h                          → Kafka ;   cap = replayCap ; replayed = eventsBug
  A_b > R_h and archive on           → archive ; cap = min(replayCap, ARCHIVE_EPS) ; replayed = eventsBug
  A_b > R_h and archive off          → partial ; cap = replayCap ; replayed = λ · R_h · HOUR
                                        uncorrectedH = A_b − R_h ; leftWrong$ = λ · uncorrectedH · HOUR · BUG_ERR · CPC
replayS   = replayed / cap
mode Kappa:      mixedS = 0 ; extraGB = rowsPerMin · A_b · 60 · ROW_B / 1e9 ; correctedAfter = replayS ; rollback = instant (old table kept)
mode in place:
  OLAP/KV upsert → mixedS = replayS (readers see corrected and uncorrected minutes side by side) ; final correct
  KV increment   → overcount = replayed (every replayed click added again) ; $ = × CPC ; bug not removed (increments can't subtract)
mode batch:      needs archive (off → "no batch input beyond retention", same partial rule)
                 correctedAfter = BATCH_WAIT_S + eventsBug / BATCH_EPS ; note "logic maintained twice"
rowsPerMin = ADS · (1 − e^(−λ·60/ADS))                      // distinct ads clicked per minute
```

**Bounds at slider extremes.** `N ≥ 8`, `F ≥ 1`, `M_d ≥ 10` → no division by zero. `λ = 500k, h = 50%, keyed` → share 0.53125, hotRps 265,625, ρmax 1,328%, eff 37,647/s, backlog 832 M, behind 1,664 s. Catch-up: capKeyed(1%) = 278,261 < 500k → `>24 h (saturated)`. `λ = 500k, two-stage, N = 16` → ρpre 156%, eff 320k/s, saturated: the event says "add pre-aggregation nodes". `TTL = 24 h, λ = 500k` → dedup state 1.73 TB (display `1,728 GB`, warn). `A_b = 120 h, λ = 500k, increment in place` → overcount 216 B clicks → `>$1B`. `e^(−TTL/M_d)` underflows to 0 at 24 h / 10 s: display `<1/h`.

### 2.6 Metrics row (`CanvasMetric[]`, ≤ 8)

| Label | Value | Tone |
|---|---|---|
| Hottest partition | keyed: `ρ {ρmax}% ({hotRps}/s)` ; two-stage: `pre-agg {ρpre}% · merge {ρmerge}%` | ok `< 0.8`, warn `< 1`, bad |
| Throughput | `{eff}/s of {λ}/s · backlog {backlog}` | ok eff = λ, bad otherwise |
| Freshness (end of spike) | `{freshS}s · catch-up {catchUpS}` | ok `< 30 s`, warn `< 300 s`, bad |
| Duplicates billed | `{leakPerH}/h ($) · crash {dupCrash}` | ok 0, warn `< 0.01%`, bad |
| Stream vs batch | `over {overPct}% · under {underPct}% · ${diff$Day}/day` | ok `< 0.01%`, warn `< 0.5%`, bad |
| Standing exposure | `${standing$} until next reconcile` / `uncorrected` | ok `< $1k`, warn `< $100k`, bad |
| Bug-fix replay | `{replayS} from {source} · mixed {mixedS} · overcount {overcount}` / `—` | ok kappa full, warn in-place upsert / batch, bad increment or partial |
| Dedup state | `{dedupGB} GB (TTL {TTL})` | neutral; warn > 10 GB |

Tooltips: `hottest share = h + (1 − h)/N`, `throughput ceiling = capacity / hottest share`, `merge partials = N × distinct ads per node per flush ÷ F`, `leaked dups = d × e^(−TTL/M_d)`, `dedup state = λ × TTL × 40 B`, `replay time = events ÷ (nodes × 20k/s)`, `standing $ = daily diff × cadence/24`.

### 2.7 `renderPanel`
**Per-partition load** (Recharts bar chart): N bars of events/s per partition, with a horizontal `C_NODE` reference line. In keyed mode the hot partition's bar is rose when over capacity and the rest are sky. In two-stage mode it shows two grouped series: pre-agg nodes (uniform) and merge partitions (uniform + the hot ad's tiny `N/F`). Under the chart sits a **replay strip** (JSX chips) for the selected bug-fix mode: `source {Kafka/archive/partial}`, `replay {replayS}`, `readers see mixed {mixedS}`, `extra storage {extraGB} GB`, `overcount {overcount}`, `left wrong ${leftWrong$}`. All values go through `finite()`. No bar animation under `prefers-reduced-motion`.

### 2.8 Events (each failure explains why)
Emit exactly the ones that apply:
- Hot partition: `Ad X takes {h}% of clicks. Keyed by ad_id, all of them land on one partition: {hotRps}/s against {C_NODE}/s capacity. Sources block on that channel, so the whole job processes only {eff}/s of {λ}/s. Every ad's results fall {behindS} behind by the end of the 30-min spike, and budget pacing sees spend late, so budgets overspend.`
- Partitions don't help: (keyed, ρmax ≥ 1) `Doubling partitions moves the hot partition from {hotRps}/s to {hotRps at 2N}/s: the hot ad's own {λ·h}/s never splits.`
- Catch-up: `After the spike {backlog} clicks are queued; at {spareAfter}/s spare capacity they clear in {catchUpS}.`
- Two-stage: `Clicks go round-robin to {N} pre-aggregators ({nodeRps}/s each, {ρpre}%). Each flushes one partial per ad every {F} s, so the merge stage receives {mergeRps}/s partials ({reduction}% fewer records) and the hot ad only {N/F}/s. Cost: +{F} s latency, and only associative aggregates (sum, count, HLL) can be pre-aggregated.`
- Two-stage saturated: `Pre-aggregators are uniformly over capacity ({ρpre}%). This is a total-capacity problem now, not skew: add nodes.`
- Duplicates leak: `{d}% of clicks are re-sent, with mean delay {M_d}. Ids are remembered for {TTL}, so {leak}% of clicks arrive after their id expired and are billed twice: {leakPerH}/h (${…}/h). A longer TTL costs {dedupGB at next TTL} GB of state.`
- Crash, increment: `The aggregator restored from a checkpoint {CKPT_S/2} s old on average and re-emitted those windows. KV increments added them again: {dupCrash} clicks double-counted (${…}). An upsert of (ad, minute) totals would have rewritten identical values.`
- Crash, upsert: `Replay after restore rewrote the same (ad, minute) totals: 0 duplicates (event-time windows are deterministic, M19).`
- Serving store down: `Dashboards and pacing can't read. Aggregates queue in Kafka; with KV increments, SDK retries on timeouts can apply an ADD twice when the first one actually landed.` (only the second sentence for increment mode)
- Fraud fail open: `The fraud scorer was unreachable for 10 min and clicks were billed unscored: ≈{invalidBilled} invalid clicks (${…}) on advertisers' bills until reconciliation refunds them.`
- Fraud hold: `Clicks were held for 10 min while the scorer was down: {held} queued and pacing blind for 10 min. They clear in {catch-up}. No invalid clicks were billed.`
- Reconciliation: `The stream drops {L}% as too late and lets {leak}% duplicates through. The nightly batch over the raw archive has neither, so stream and batch differ by ${diff$Day}/day. With {cadence} reconciliation, up to ${standing$} is billed wrong before correction. Invoices should come from reconciled totals.`
- Batch killed: `No batch recompute ran: the stream's {net}% drift is never corrected, and nothing will reveal the next bug.`
- Replay Kappa: `The fix replays {replayed} clicks from {source} into a new table at {cap}/s: {replayS}. Readers stay on the old table until it's verified, then switch atomically. Extra storage {extraGB} GB until the old table is dropped; rollback is instant.`
- Replay in place, upsert: `Replaying into the live table rewrites minutes one by one: for {replayS}, dashboards and billing exports read corrected and uncorrected minutes side by side. Final totals are right; anything exported mid-replay isn't.`
- Replay in place, increment: `Replaying into increment counters added every replayed click a second time: {overcount} clicks (${…}) on top of the original 5% bug, which increments can't remove.`
- Replay partial: `The bug started {A_b} h ago but Kafka keeps {R}. With no raw archive, only the last {R} can be replayed: {uncorrectedH} h stay wrong (${leftWrong$}). Archive raw clicks to object storage so replay never depends on log retention.`
- Batch recompute: `The fix lands with the next nightly batch: corrected after ≈{correctedAfter}. Until then, stream numbers stay wrong, and the same logic now lives in two codebases that must agree.`

### 2.9 Failure presets (buttons above the canvas; each sets canvas state + params, resets all else to defaults)

Default baseline *(computed with 2.5, indicative)*: λ 20,000 · h 1% · Keyed · OLAP upsert · No bug · N 16 · d 2% · M_d 10 s · TTL 10 min · L 0.1% · Daily → hottest partition 1,438/s (**7%**), throughput 20k/s, fresh 10 s; duplicates ≈ 0; dedup state **0.48 GB**; stream under-counts 0.1%: **1.73 M clicks/day ($172,800/day)**, standing exposure **$172,800**.

| Preset (name) | Real incident / trap | Settings | What the user sees *(computed, indicative)* |
|---|---|---|---|
| **Viral ad melts one partition** | Alex Xu Ch 6 hotspot; Uber 2021: a delayed aggregation job delays pacing and causes overspend | λ 100,000 · h 30% · Keyed · rest default | Hot partition **34,375/s (172%)**; job ceiling **58,182/s of 100k**; backlog **75.3 M** after 30 min; every ad **753 s behind**; catch-up **422 s**. N 32 → hot partition 32,188/s, still 161%. **Two-stage** → pre-agg 6,250/s (**31%**), merge ≈ 62,900 partials/s (**37% fewer**, ≈ 20% per merge partition), hot ad **3.2 partials/s**, fresh **15 s**. |
| **Replay in place doubled the counters** | Reset-offsets-and-rerun on increment counters (DynamoDB atomic counters not idempotent) | KV increment counters · Replay in place · A_b 24 h · rest default | 1.728 B clicks replayed from Kafka in **1 h 30 min**; **1.728 B clicks counted twice ($172.8 M)** on top of the uncorrected bug ($8.64 M). KV upsert → final correct but **1 h 30 min of mixed reads**. Kappa → 0 mixed, **+14.4 GB** until the old table is dropped, instant rollback. |
| **Bots outlive the dedup window** | Short `click_id` TTL sized for client retries (Photon keeps ids for N days) | d 3% · M_d 30 min · TTL 10 min · rest default | **2.15% of clicks billed twice: 1.55 M/h ($154,800/h)**; stream over-bills by 2.05% net (35.4 M clicks/day); daily reconciliation leaves **$3.54 M standing**. TTL 1 h → 0.41% (**$29,200/h**), state **2.88 GB**. TTL 24 h → ≈ 0, state **69.1 GB**. Hourly cadence → standing **$147,600**. |
| **Bug older than Kafka retention** | Kappa replay assumed the log holds the bug's start (Kreps: retention must cover the reprocessing window) | Kappa: new table + swap · A_b 120 h · R 3 d · archive off · rest default | Only the last 72 h can be replayed: 5.18 B clicks in **4 h 30 min**; **48 h stay wrong ($17.28 M)**. Archive on → all 8.64 B clicks from the archive in **7 h 30 min**; R_n 64 → **2 h 24 min** (archive-capped at 1 M/s). |

(Reachable without a preset: **kill `agg` with KV increment** → 1.2 M clicks double-counted per crash ($120,000); upsert → 0. **Fraud scorer partition, fail open** → ≈ 960,000 invalid clicks billed ($96,000) until reconciliation; **hold** → 12 M clicks held, pacing blind 10 min, cleared in ≈ 47 s. **Batch recompute** at defaults with the bug → corrected after ≈ 12 h 14 min. **Kill `batch`** → $172,800/day drift never corrected.)

Reset (built-in) calls `onReset` to restore defaults. Presets show a one-line caption under the buttons.

---

## 3. Cloud & Open-Source Deep Comparison (`<TradeoffMatrix />`)

`category` values: `OLAP serving`, `KV counters`, `Warehouse`. Providers: `aws`, `azure`, `gcp`, `oss`. Facts marked *(verified Dec 2026)* were read in this session. Everything else is *(unverified)*. No prices in cells.

This axis differs from earlier matrices. M19 matrixed stream processors (Flink, Dataflow, Kafka Streams…) on guarantee scope and CDC. M14 matrixed metrics stores on billing and cardinality. M18 matrixed ledgers. M21 will matrix columnar formats on scan and pruning. Here every row is a **serving store for windowed aggregates**, compared on **write model (upsert / increment / rollup), retry dedup, replay and atomic swap, hot-key behaviour and query fit**.

### 3.1 Criteria

| key | label | kind | unit | higherIsBetter | description |
|---|---|---|---|---|---|
| `writeModel` | Aggregation write model | text | | | Upsert, increment, insert-time rollup |
| `dedup` | Retry / duplicate handling | text | | | What makes a retried write safe |
| `replay` | Replay & atomic swap | text | | | How to publish a corrected range |
| `hotKey` | Hot-key behaviour | text | | | What a viral ad does to it |
| `queryFit` | Dashboard query fit | text | | | Top-N / group-by over all ads |
| `correctness` | Replay safety | rating | | true | 5 = idempotent writes + atomic swap |
| `ops` | Ease of running | rating | | true | 5 = nothing to run |

### 3.2 Options (values; `notes` in 3.3)

| id | name | provider | category | writeModel | dedup | replay | hotKey | queryFit | correctness | ops |
|---|---|---|---|---|---|---|---|---|---|---|
| `clickhouse` | ClickHouse (self-hosted / Cloud) | oss | OLAP serving | Insert raw; MV → `SummingMergeTree` / `AggregatingMergeTree` merges at background-merge time *(verified, Cloudflare 2018)* | Block-hash or `insert_deduplication_token` dedup within the replicated window *(verified)* | New table + `EXCHANGE TABLES` *(unverified)* | Inserts are batches; no per-key write path *(unverified)* | Excellent: columnar group-by *(verified, Cloudflare)* | 4 | 3 |
| `pinot` | Apache Pinot | oss | OLAP serving | Real-time ingest from Kafka; FULL/PARTIAL upsert by primary key *(verified)* | Upsert keyed `(ad, window)`; requires stream partitioned by PK *(verified)* | Offline segment replace / hybrid time boundary *(unverified)* | Upsert pins a partition to one server (`strictReplicaGroup`) *(verified)* | Excellent; star-tree not with upsert *(verified)* | 4 | 2 |
| `druid` | Apache Druid | oss | OLAP serving | Ingest-time rollup on by default *(verified)* | Kafka/Kinesis ingestion is best-effort rollup *(verified)*; no row upsert | Batch re-index: new segment versions overshadow old *(unverified)* | Rollup absorbs per-ad volume *(unverified)* | Excellent for time-bucketed group-by | 4 | 2 |
| `bigquery` | BigQuery (Storage Write API) | gcp | Warehouse | Append; aggregate with MERGE or scheduled queries *(unverified)* | Committed stream + offsets = exactly-once; default stream at-least-once *(verified)* | Write new table, swap view / `CREATE OR REPLACE` *(unverified)* | No hot-key path for appends *(unverified)* | Good; per-byte cost for dashboards *(unverified)* | 4 | 5 |
| `bigtable` | Bigtable counters | gcp | KV counters | `ReadModifyWriteRow` increment or aggregate cells (`AddToCell`) *(verified)* | RMW is not retried by clients; aggregates still add on replay *(verified; replay inference)* | New table + app switch *(unverified)* | One row per (ad, minute) is a hot row on a viral ad *(M01 ref)* | Point/range reads only | 2 | 4 |
| `dynamodb` | DynamoDB atomic counters | aws | KV counters | `UpdateItem ADD` *(verified)* | Not idempotent; 5xx retry can overcount *(verified, AWS blog)* | New table + app switch *(unverified)* | Per-partition write limits on a viral (ad, minute) item *(M01 ref)* | Point reads; no ad-hoc top-N | 2 | 5 |
| `adx` | Azure Data Explorer | azure | OLAP serving | Materialized views over ingested raw (materialized part + delta) *(verified)* | `arg_max`/`take_any` dedup views with lookback *(verified)* | Extents move/replace *(unverified)* | View performs poorly if most records change each cycle *(verified)* | Excellent: KQL group-by | 4 | 4 |
| `redshift` | Amazon Redshift streaming ingestion | aws | Warehouse | Kinesis/MSK → materialized view refresh *(unverified)* | At-least-once ingest; dedup in SQL *(unverified)* | New table + `ALTER TABLE … RENAME` / view swap *(unverified)* | No per-key write path *(unverified)* | Good for scheduled dashboards *(unverified)* | 3 | 4 |
| `mesa` | Google Mesa (reference) | gcp | Warehouse | Versioned update batches every few minutes; per-column aggregation functions *(verified, summary)* | Batch version committed via Paxos versions DB *(verified, summary)* | A batch is visible all at once or not at all *(verified)* | n/a (internal) | Billions of queries/day *(verified)* | 5 | 1 |

### 3.3 Notes (expandable per row; render all)

- **ClickHouse:** Cloudflare replaced Kafka → Go consumers → Postgres rollups → Citus with ClickHouse. A first attempt used eight `ReplicatedAggregatingMergeTree` views joined at query time, which produced 300-line queries. It moved to `SummingMergeTree` with map columns plus a custom `sumMap`, and kept a separate view for uniques. Index granularity was 32 on aggregated tables vs 16,384 on raw, ≈ 50% lower latency. 36 nodes at RF 3, ≈ 6 M requests/s average (8 M peak), ≈ 11 M rows/s across pipelines. Raw logs were too costly to keep for a year, so it serves aggregates *(verified, Cloudflare 2018)*. Insert dedup: each block gets a `block_id` hash, and `insert_deduplication_token` overrides it. Replicated tables keep hashes for the last `replicated_deduplication_window` blocks (plus a seconds bound). Non-replicated tables default to 0 (off). Dependent MVs dedup by default since 26.2 *(verified, ClickHouse docs)*. `SummingMergeTree` sums only at merge time, so queries must still `sum()`/`GROUP BY` *(unverified; from memory)*. An MV is an insert trigger and doesn't backfill existing data *(unverified; from memory)*.
- **Apache Pinot:** Upsert requires the input stream partitioned by primary key, `strictReplicaGroup` routing, and an on-heap primary-key → record-location map (size it, and bound it with `metadataTTL`). The source topic's partition count can't grow after table creation, and star-tree indexes aren't available on upsert tables *(verified, Pinot docs)*. Uber serves ad aggregates from active-active Pinot in two regions, deduplicated by upsert on a record UUID *(verified, Uber 2021)*.
- **Apache Druid:** Rollup is on by default. It merges rows with identical dimensions and truncated timestamps. Kafka and Kinesis ingestion are always best-effort rollup (no shuffle), so a time bucket can span segments with unmerged rows. Batch native/SQL ingestion can be perfect *(verified, Druid docs)*. Re-indexing a time range writes a higher segment version that overshadows the old one *(unverified; from memory)*. That works as an atomic swap per interval.
- **BigQuery:** Exactly-once writes need committed-type streams with client-supplied offsets. The default stream is at-least-once and recommended only when duplicates are acceptable *(verified, BigQuery docs)*. Dashboards over raw clicks are billed per byte scanned (M21).
- **Bigtable:** `ReadModifyWriteRow` increments are atomic but never retried by client libraries. Docs recommend aggregate cells (`AddToCell`/`MergeToCell`, e.g. Sum) *(verified, Bigtable docs)*. Both are still additive, so a replay adds again *(inference)*. Use them only behind id-level dedup.
- **DynamoDB:** An atomic counter is an `UpdateItem` increment. A 5xx leaves the outcome unknown, and retrying can overcount. AWS suggests optimistic locking, transactions with a client request token, or marker items for exactness *(verified, AWS Database Blog)*. Writing `(ad, minute) → total` with `PutItem` is the upsert alternative.
- **Azure Data Explorer:** Querying a materialized view combines the materialized part with the not-yet-processed delta. Views perform poorly if most records change each cycle. `arg_max`/`arg_min`/`take_any` views dedup with an optional lookback period *(verified, Microsoft docs)*. `.replace extents` swaps data atomically *(unverified; from memory)*.
- **Redshift streaming ingestion:** Materialized views refreshed from Kinesis or MSK *(unverified)*. Verify refresh latency and dedup behaviour before shipping.
- **Mesa:** Updates arrive in batches every few minutes, each batch gets a version from a Paxos-replicated versions database, and queries never see a partially incorporated update. Deltas compact into cumulative and base deltas. File checksums weren't enough to catch corruption in CPU/RAM, so it runs online and offline verification *(verified, Morning Paper summary)*. A reference row, not a product.

Footnote: `Indicative; verify against current vendor docs. "Verified Dec 2026" means read from vendor documentation or a cited reading on the build date; unmarked or (unverified) cells need a check. Ratings are relative within this table.`

---

## 4. AI-Systems Angle (concise; render in the Cloud & AI tab)

- **Per-tenant token metering is click aggregation.** Usage events keyed by tenant: one whale tenant (or one agent loop) is the viral ad. Pre-aggregate per gateway node every few seconds and merge, or the metering job's hottest partition caps the whole pipeline. Bill from reconciled totals, not the live counter.
- **CTR features and training labels come from this stream.** A ranking model trained on clicks counted by one pipeline and served features from another diverges when the two disagree (dedup TTL, late drops, fraud filter). Reconcile the feature store's counts against the batch recompute like billing does.
- **Re-embedding after a model or chunking bug is a Kappa replay.** Rebuild the vector index from the raw document archive into a **new** index and flip an alias atomically. Don't re-upsert into the live index while queries mix old and new embeddings. Retention matters: if the source log has expired, the archive is the only replay input.
- **Eval and feedback dashboards over LLM responses** are OLAP group-bys (score by model × prompt version × day). Insert-time rollups in ClickHouse/Druid work until you need to re-score history with a new judge prompt. Then you replay raw responses into a new table.
- **Bot traffic against LLM endpoints** inflates usage like click fraud. Score asynchronously, decide fail-open vs hold per tier, and refund at reconciliation.

---

## 5. Flawed Design Doc Exercise

### 5.1 The RFC (≈300 words; render with `DesignDocCritique`, `storageKey: 'mastery-20-ad-click-aggregation-rfc'`)

```ts
doc: {
  title: 'RFC-1047: Real-time ad-click counts for pacing and billing',
  author: 'Priya Natarajan, Ads Measurement',
  status: 'In review',
  date: '2026-12-05',
  reviewers: ['Streaming Platform', 'Ads Billing', 'Trust & Safety'],
  sections: [
    { heading: 'Context', blocks: [{ type: 'p', content: [
      'Click counts reach advertisers and the pacing service from an hourly Spark job, so budgets overspend during busy hours. ',
      'We want per-ad counts within a minute for pacing and dashboards, and the same numbers on invoices. ',
      'Average load is 25,000 clicks per second, and peaks during live sports events are about five times that.'
    ]}]},
    { heading: 'Pipeline', blocks: [{ type: 'p', content: [
      'Ad servers publish clicks to Kafka, and a Flink job validates them and scores them with the fraud service. ',
      { text: 'The topic and the aggregation operator are keyed by ad_id so that each ad is counted on exactly one partition, and we will add partitions as traffic grows. ', flawId: 'keyed-hot-ad' },
      'Counts use one-minute event-time windows with a short watermark.'
    ]}]},
    { heading: 'Deduplication', blocks: [{ type: 'p', content: [
      'Every click carries a click_id generated by the SDK. ',
      { text: 'The job remembers click ids for 60 seconds in keyed state, since SDK retries happen within a few seconds and a longer window would grow state. ', flawId: 'dedup-ttl-short' },
      'Invalid clicks flagged by the fraud service are dropped before aggregation.'
    ]}]},
    { heading: 'Serving', blocks: [{ type: 'p', content: [
      'Pacing reads per-ad totals with single-digit-millisecond latency, so we serve from DynamoDB. ',
      { text: 'When a window fires, the job increments the (ad_id, minute) item with an atomic ADD, relying on the SDK default retries and at-least-once checkpointing. ', flawId: 'increment-counters' },
      'Invoices are produced nightly by summing the day’s items.'
    ]}]},
    { heading: 'Corrections', blocks: [{ type: 'p', content: [
      'Bugs in the counting logic will happen. ',
      { text: 'To correct one, we deploy the fix, reset the job’s offsets to when the bug started and let it rewrite the live table; Kafka keeps 24 hours of clicks, which covers our deploy cadence. ', flawId: 'replay-in-place' },
      'Raw clicks older than 24 hours are not retained.'
    ]}]}
  ]
}
```
(Word count ≈ 300. Plain segments are kept similar in length to the flaw segments so no sentence stands out.)

### 5.2 Flaws and Staff-level review comments

| id | severity | category | location | Flaw |
|---|---|---|---|---|
| `keyed-hot-ad` | critical | Skew | Pipeline, sentence 2 | Keying the aggregation by `ad_id` puts a viral ad on one partition. Adding partitions can't split one key, and backpressure from that partition stalls every ad's counts and pacing |
| `increment-counters` | critical | Idempotency | Serving, sentence 2 | `ADD` increments with SDK retries and at-least-once replay: ambiguous retries and every checkpoint restore over-count, and invoices sum the inflated items |
| `dedup-ttl-short` | major | Dedup | Deduplication, sentence 2 | 60 s click-id TTL sized for SDK retries. Bot replays and reconnect re-sends arrive later and are billed, and no batch dedup catches them |
| `replay-in-place` | major | Correction / replay | Corrections, sentence 2 | Replay into the live table (mixed reads, and doubled counts given increments), with 24 h retention and no raw archive, so bugs found later than a day can't be corrected or even reconciled |

**Comments (Staff reviewer; `fix` is the collapsible "Suggested fix"):**

1. **`keyed-hot-ad`:** "Keying by `ad_id` means one ad's clicks are processed by one subtask. During a live event a single ad can take a third of traffic: at 125k clicks/s that's ~40k/s on one partition, and partitions can't split a key. Flink's backpressure then slows the shared sources, so every advertiser's counts fall behind, and pacing, the reason for this RFC, overspends exactly when traffic peaks." **Fix:** "Two-stage aggregation: distribute clicks round-robin (or by `click_id`) to pre-aggregators that emit one partial per ad every few seconds, then key the merge by `ad_id`. A hot ad becomes N partials per flush. Alert on per-subtask backpressure and the top-k ads' share of traffic."
2. **`increment-counters`:** "`ADD` is atomic, not idempotent. A timed-out `UpdateItem` that actually landed gets retried by the SDK and counts twice. A job restore re-fires up to a checkpoint's worth of windows, and each one adds again. Invoices sum these items, so every crash becomes an over-bill nobody can identify afterwards." **Fix:** "Write each window's total with `PutItem` keyed `(ad_id, window_start)` (an upsert) so retries and replays converge. Keep a monotonic version or a late-update sequence for corrections. If counters must be incremental, gate them with an id-level conditional write (a marker item or a transaction with a client request token), and still bill from a reconciled batch total."
3. **`dedup-ttl-short`:** "SDK retries are the easy duplicates. Click fraud, replayed beacons and devices re-sending queued events after reconnecting arrive minutes to hours later, after their id has left a 60-second window. Each one is billed. Photon keeps processed click ids for days for exactly this reason. The extra state is cheap next to refunds." **Fix:** "Size the TTL from the measured duplicate-delay distribution (e.g. 1–24 h; ≈ 40 B per id, so 25k/s × 1 h ≈ 3.6 GB), in RocksDB state. Keep a batch dedup over the full day as the billing source, and report the stream-vs-batch duplicate gap as a metric."
4. **`replay-in-place`:** "Rewriting the live table means pacing and dashboards read a mix of fixed and unfixed minutes for the whole replay. With `ADD` counters, the replay adds every click a second time. And bugs in counting logic are usually found by month-end disputes or reconciliation, not within 24 hours, so the input to replay will already be gone. Without raw clicks you can't even prove what the right number was." **Fix:** "Archive raw clicks to object storage (partitioned by hour, retained for the dispute window). Replay from Kafka or the archive into a **new** table with extra parallelism, verify it against a batch recompute, then switch readers atomically (alias or view swap) and keep the old table for rollback. Issue credits for invoices already sent rather than editing them silently."

(Flaw numbers are indicative. Recompute them in the review text if RFC inputs change.)

---

## 6. Interview Drills & Back-of-the-Envelope Calculator

### 6.1 Estimation exercise (`kind: 'estimate'`, id `mastery-20-ad-click-aggregation-sizing`, difficulty `core`)

**Prompt:** "An ad network records 3 billion clicks a day; peak is 5× the average. Size the aggregation tier, the dedup state and a bug-fix replay before choosing an architecture."

**Givens:** keyed aggregation over 32 partitions, each processing 25,000 clicks/s · during a peak live event one ad receives 20% of clicks · click-id dedup TTL 1 h at 40 B per id, sized for peak · a counting bug over-counted 3% for 2 days; replay over 64 nodes at 25,000 clicks/s each, at the average rate · $0.20 per click.

| Input id | Label | Unit | Answer | Tolerance | Hint |
|---|---|---|---|---|---|
| `peakRps` | Peak clicks per second | clicks/s | 173,600 | 1.2 | `3e9 ÷ 86,400 × 5`. |
| `hotUtil` | Hottest partition utilisation at peak | % | 156 | 1.2 | `peak × (0.2 + 0.8/32) ÷ 25,000`. |
| `dedupGB` | Dedup state at peak | GB | 25 | 1.3 | `173,600 × 3,600 × 40 B`. |
| `replayH` | Replay time for the 2-day bug | h | 1.04 | 1.3 | `6e9 clicks ÷ (64 × 25,000)/s ÷ 3,600`. |
| `bugDollars` | Over-billed by the bug | $ | 36,000,000 | 1.2 | `6e9 × 3% × $0.20`. |

**Solution (step-by-step check):**
1. Average `3e9 / 86,400 = 34,722/s`; peak `× 5 = 173,611/s`.
2. The hottest partition carries the hot ad plus its 1/32 share of the rest: `0.2 + 0.8/32 = 0.225` → `173,611 × 0.225 = 39,063/s` vs 25,000 → **156%**. The job's ceiling is `25,000 / 0.225 = 111,111/s`, so the pipeline falls behind at peak no matter how idle the other 31 partitions are. Two-stage over 32 nodes: `173,611 / 32 = 5,425/s` each (22%).
3. Dedup: `173,611 × 3,600 × 40 B = 25.0 GB` of keyed state (≈ 0.8 GB per partition). Cheap next to billing duplicates; a 24 h TTL would be 600 GB, which is where a Photon-style external id registry or a batch dedup takes over.
4. Replay: `3e9 × 2 = 6e9` clicks at `64 × 25,000 = 1.6 M/s` → `3,750 s ≈ 1.04 h`, provided Kafka retention (or the archive) still covers the bug's start two days ago.
5. Exposure: `6e9 × 3% × $0.20 = $36 M` billed wrongly. Invoices already sent need credits. The replay fixes the numbers, not the money.
6. Sanity (not graded): with a $0.20 click, the 25 GB of dedup state is worth it if it stops just 0.0004% of daily clicks being double-billed (about $2,400/day).

### 6.2 Defend exercises (`kind: 'defend'`; ids prefixed `mastery-20-ad-click-aggregation-`; `minWords` 80)

**D1: `viral-ad` (difficulty `staff`), "The Super Bowl ad."** Prompt: "One advertiser's ad will take 25–40% of all clicks for 30 minutes during the Super Bowl, at 5× normal traffic. Pacing must stop the campaign within 60 s of the budget running out. Your aggregation is keyed by `ad_id`. What do you change, and what does it cost?" Rubric:
- *Diagnose the ceiling:* "Throughput ≤ capacity / hottest share. Adding partitions doesn't split a key, and backpressure stalls every ad" / mid: "add partitions and autoscale" / red flag: "use a bigger machine for that partition" with no generalisation.
- *Two-stage aggregation:* "Round-robin pre-aggregation with flush F, merge keyed by `ad_id`. The hot ad sends N/F partials. Requires associative aggregates. Latency +F."
- *Detection, not guessing:* "Top-k share monitoring (count-min / heavy hitters) to route only hot ads through the extra stage. Salting is the M01 write-side analogue."
- *Pacing semantics:* "Pacing can use approximate early counts (pre-agg partials, or local per-server spend) with a safety margin. Billing uses reconciled totals."
- *Load test:* "Replay last year's peak at 5× through a staging job. Watch per-subtask backpressure."
Model answer: explain the ceiling formula, adopt two-stage (or hot-key-only split) with a measured flush, separate approximate pacing from exact billing, and verify with a load replay.

**D2: `bug-found-late` (difficulty `staff`), "The 5-day-old counting bug."** Prompt: "Finance finds that a deploy five days ago double-counted mobile clicks for some ad formats. Kafka retention is 3 days. Invoices for two of those days have been sent. Walk through the correction." Rubric:
- *Replay source first:* "Kafka covers 3 days; the first 2 need the raw archive (or there's no exact correction)" / mid: "reset offsets and rerun" / red flag: "patch the totals with a SQL UPDATE of −x%".
- *Replay mechanics:* "Fixed job with extra parallelism into a new table/version; time = events ÷ replay capacity; don't contend with the live job."
- *Publish atomically:* "Verify against a batch recompute, then alias/view swap (or a Mesa-style version); keep the old table for rollback."
- *Money:* "Credits and adjustments for sent invoices via the billing system (M18), with an audit trail. Don't silently restate."
- *Prevent:* "Raw archive retention = dispute window; reconciliation alert threshold that would have fired on day 1; canary the counting logic against batch."
Model answer: source → replay into new table → verify → swap → credit → archive + reconciliation alerting.

**D3: `saas-clickhouse` (difficulty `core`), "Do we need Flink?"** Prompt: "A 40-engineer SaaS company wants per-customer event counts (≈ 30k events/s peak) for dashboards and usage-based billing. An engineer proposes Kafka + Flink + Pinot. You think ClickHouse alone may do. Defend a choice." Rubric:
- *Insert-time aggregation:* "Raw table + MV into `SummingMergeTree`/`AggregatingMergeTree`; queries still `GROUP BY` because merges are eventual" / mid: "ClickHouse is fast" / red flag: "ClickHouse has no dedup, so we need Flink".
- *Retries and dedup:* "Insert dedup by block hash or `insert_deduplication_token` within the replicated window; event-id dedup with `ReplacingMergeTree` or at query time for billing."
- *Correction path:* "Raw events kept, so a rebuild is a new table + `INSERT SELECT` + swap: Kappa without a stream processor."
- *When to graduate:* "Sub-second pacing decisions, cross-event joins with state (attribution), or skew beyond one cluster's insert rate."
- *Cost and ops:* "One system vs three. ClickHouse Cloud vs self-hosting. People cost dominates."
Model answer: ClickHouse with raw + MV rollups + dedup tokens + raw retention, billing from a reconciled daily query, and explicit triggers for adding a stream processor.

### 6.3 Quick-check MCQ (`kind: 'mcq'`, id `mastery-20-ad-click-aggregation-truths`, difficulty `warmup`)
**Prompt:** "Which statements are true?" Options:
- Doubling the number of partitions halves the load on the partition holding a viral ad. (Wrong: the hot ad's own clicks still land on one partition; only its share of the cold traffic halves.)
- In two-stage aggregation, the merge stage receives roughly N partials per flush interval for a hot ad, regardless of its click rate. **(correct)** Explanation: each pre-aggregator emits at most one partial per ad per flush.
- DynamoDB `UpdateItem ADD` is safe to retry because it is atomic. (Wrong: atomic ≠ idempotent; an ambiguous failure retried can count twice.)
- Replaying a fixed job into a new table and switching readers atomically avoids readers seeing a half-corrected range. **(correct)** Explanation: readers stay on the old table until the new one is complete and verified.
- A Kappa replay can always correct any past bug as long as the stream job is deterministic. (Wrong: it can only replay what the log or the archive still holds.)
- Druid's Kafka ingestion guarantees perfect rollup within a time bucket. (Wrong: streaming ingestion is best-effort rollup; segments can hold unmerged rows.)

---

## 7. Verified Reading Room

URLs below were fetched or located in this session (Dec 2026). None is in the Continuity Ledger. The first five are the required readings; supplementary sources follow.

1. **Uber. "Real-Time Exactly-Once Ad Event Processing with Apache Flink, Kafka, and Pinot" (Jacob Tsafatinos, Yuriy Bondaruk, Yupeng Fu, James Kwon, 23 Sep 2021).** https://www.uber.com/blog/real-time-exactly-once-ad-event-processing/ *(loaded)*
   *Takeaway:* Three Flink jobs (aggregation in one-minute tumbling windows, attribution against a Docstore of cleaned events, and a union-and-load job that feeds both regions' active-active Pinot clusters and Hive) use Kafka transactions with 2-minute checkpoints. Every output carries a record UUID used as an idempotency key by the budget service, for dedup in Hive and as the Pinot upsert key. It worked because exactly-once inside Flink/Kafka was paired with idempotent keys at every sink. The admitted weak point: an aggregation-job outage delays pacing and causes overspend.
2. **Ananthanarayanan et al. (Google). "Photon: Fault-tolerant and Scalable Joining of Continuous Data Streams" (SIGMOD 2013).** https://research.google/pubs/photon-fault-tolerant-and-scalable-joining-of-continuous-data-streams/ *(located; details from the Morning Paper summary: https://blog.acolyer.org/2014/12/04/photon-fault-tolerant-and-scalable-joining-of-continuous-data-streams/, loaded)*
   *Takeaway:* Photon joins ad clicks to their queries across multiple datacenters with at-most-once output at all times and exactly-once eventually. It does this by registering each click id in a small, Paxos-replicated IdRegistry before emitting, keeping ids for N days as a storage-vs-revenue trade-off. It worked because the critical state was kept tiny and sharded, retries carried a unique token so a timed-out registration didn't lose the click, and throttling protected the registry during catch-up after outages.
3. **Kreps. "Questioning the Lambda Architecture" (O'Reilly Radar, 2 Jul 2014).** https://www.oreilly.com/radar/questioning-the-lambda-architecture/ *(loaded)*
   *Takeaway:* Running the same logic in a batch and a stream system and merging at query time is "exactly as painful as it seems". The alternative is to keep the input in a log with enough retention (e.g. 30 days), start a second job from the beginning of retained data into a new output table, switch the application when it catches up, then delete the old table. It works if retention covers the reprocessing window and the serving store can absorb ~2× output and high write rates during replay.
4. **Gupta et al. (Google). "Mesa: Geo-Replicated, Near Real-Time, Scalable Data Warehousing" (VLDB 2014).** https://research.google/pubs/mesa-geo-replicated-near-real-time-scalable-data-warehousing/ *(abstract loaded; mechanics from the Morning Paper summary: https://blog.acolyer.org/2015/01/19/mesa-geo-replicated-near-real-time-scalable-data-warehousing/, loaded)*
   *Takeaway:* Google's ads measurement warehouse ingests millions of row updates per second in batches applied every few minutes. Each batch gets a version from a Paxos-replicated versions database, and users never see a partially incorporated update. It worked because versioned, atomic batch application makes corrections and replication consistent by construction, and the team learned that file checksums alone miss corruption from bad CPUs/RAM, so continuous online and offline verification is part of correctness.
5. **Cloudflare. "HTTP Analytics for 6M requests per second using ClickHouse" (6 Mar 2018).** https://blog.cloudflare.com/http-analytics-for-6m-requests-per-second-using-clickhouse/ *(loaded)*
   *Takeaway:* Cloudflare replaced a Kafka → Go → Postgres rollups → Citus pipeline (single points of failure, cron rollups) with ClickHouse insert-time aggregation on 36 nodes at RF 3, at ≈ 6 M requests/s and ≈ 11 M rows/s. It worked after dropping a join-heavy multi-view design for `SummingMergeTree` with map columns and tuning index granularity. The limits it hit: no recovery throttling, awkward heterogeneous clusters, and uniques needing a separate `AggregatingMergeTree` view.

Supplementary (loaded unless noted): ClickHouse "Deduplicating inserts on retries": https://clickhouse.com/docs/guides/developer/deduplicating-inserts-on-retries · Apache Pinot "Stream ingestion with upsert": https://docs.pinot.apache.org/build-with-pinot/ingestion/upsert-dedup/upsert · Apache Druid "Data rollup": https://druid.apache.org/docs/latest/ingestion/rollup (search summary) · BigQuery "Introduction to the Storage Write API": https://docs.cloud.google.com/bigquery/docs/write-api (search summary) · Bigtable "Writes": https://docs.cloud.google.com/bigtable/docs/writes (search summary) · AWS Database Blog "Implement resource counters with Amazon DynamoDB": https://aws.amazon.com/blogs/database/implement-resource-counters-with-amazon-dynamodb (search summary) · Azure Data Explorer "Materialized views": https://learn.microsoft.com/azure/data-explorer/kusto/management/materialized-views/materialized-view-overview (search summary).

Considered and not cited as required readings: Twitter "Processing billions of events in real time at Twitter" (2021): https://blog.x.com/engineering/en_us/topics/infrastructure/2021/processing-billions-of-events-in-real-time-at-twitter- (301 from blog.twitter.com, then 403 to the fetcher; search summary only: Lambda → Kappa on Pub/Sub + Dataflow dedup + Bigtable) · Google "Ubiq" (VLDB 2016, not fetched; still free) · Akidau et al. "The Dataflow Model" and MillWheel (still free) · Twitter Summingbird (not fetched).

---

## 8. Builder notes and deliberate deviations

- Folder `src/chapters/mastery/20-ad-click-aggregation/`, registry entry `id: 'mastery-20-ad-click-aggregation'`, `book: 'mastery'`, `number: 20`, title `Design Real-Time Ad-Click Aggregation`. Tabs (storageKey `mastery-20-ad-click-aggregation-tabs`): Core & Simulator · Cloud & AI Map · Design Doc Critique · Interview Drills · Real-World Blogs.
- Core & Simulator tab: the consumer table from section 1 as a compact `<table>`, the three trade-offs as a short list, then Ad-Click Aggregation Lab. Under the canvas, one `<Prose>` paragraph on serving-store query shape (row/KV point reads vs columnar group-by over all ads, Petrov Ch 1) and one on Lambda vs Kappa, since neither is a simulator control.
- Copy the shape of `ddia/06-replication` (`Simulator.tsx` with presets + Advanced `<details>` with four sub-headings). The built-in qps slider is relabelled via `unit: 'clicks/s'`.
- Deliberate deviation 1: steady-state rates plus one incident; the viral spike is a fixed 30 min and the hot ad returns to 1% afterwards. No time series: the per-partition bar chart replaces a timeline.
- Deliberate deviation 2: keyed-mode throughput assumes source tasks block on the hot channel (job ceiling = `C_NODE / share`). Real credit-based backpressure and buffer sizes soften this somewhat; event text says "≈".
- Deliberate deviation 3: two-stage distinct-ads-per-flush uses a uniform occupancy estimate over the cold traffic; real Zipf traffic merges better. Indicative.
- Deliberate deviation 4: late data is one input L (share later than allowed lateness). M19 owns the delay model and watermark controls; the watermark is fixed at 10 s here.
- Deliberate deviation 5: duplicates use a single exponential delay; fraud is one invalid-traffic share with a 10-min outage. No fraud-model accuracy.
- Deliberate deviation 6: ClickHouse insert-time aggregation (the SaaS lens) is taught in the matrix, D3 and prose, not as a simulator mode (control budget).
- Matrix cells marked *(unverified)* must be verified or removed before shipping: all Redshift cells; ClickHouse `EXCHANGE TABLES`, merge-time summing and MV non-backfill; Pinot replay/segment replace; Druid segment overshadowing; BigQuery swap/MERGE and per-byte dashboards; Bigtable/DynamoDB swap rows; ADX `.replace extents`; Flink backpressure detail. Constants `C_NODE`, `CPC`, `ARCHIVE_EPS`, `BATCH_EPS`, `BATCH_WAIT_S`, `ROW_B`, `BUG_ERR`, invalid share and duplicate rates are indicative.
- All ids and storage keys prefixed `mastery-20-ad-click-aggregation-`.
