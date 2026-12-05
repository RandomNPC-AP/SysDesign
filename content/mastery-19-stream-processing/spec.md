# Spec: M19 · Stream Processing: Exactly-Once, CDC, Log Compaction

- **Slug / chapter id:** `mastery-19-stream-processing` → `src/chapters/mastery/19-stream-processing/` (`index.tsx`, `sim.ts`, `data.tsx`, `Simulator.tsx`).
- **Type:** Primitive → pressured by `mastery-20-ad-click-aggregation` (which applies this chapter's exactly-once, watermark and CDC mechanics to skewed click aggregation, batch/stream reconciliation and replay without re-deriving them). Also applied by `mastery-22-multitenant-analytics`.
- **Synthesized sources:** DDIA 2nd Ed **Ch 12** Stream Processing (change data capture, initial snapshot + log, log compaction, event sourcing, stream-table joins and time-dependence of joins, reasoning about time: event vs processing time, stragglers, windows; fault tolerance: microbatching and checkpointing, atomic commit revisited, idempotence, rebuilding state) · Alex Xu *System Design Interview Vol 2* **Ch 6** Ad Click Event Aggregation (the exactly-once, watermark, windowing and "data recalculation" sections only; the case-study shape is M20's) · Vitillo *Understanding Distributed Systems* (2nd ed) **Ch 23** Messaging (exactly-once processing = at-least-once + idempotence, failures, backlogs) · Nygard *Release It!* 2nd Ed **Ch 5** Stability Patterns: Create Back Pressure (bounded queues, back pressure only inside a system boundary, blocking producers vs dropping).
- **3-Lens angle:**
  - **FAANG:** Exactly-once billing streams via idempotent producers, Kafka transactions and transactional sinks, and the throughput they cost. Confluent measured ~3% transactional-producer overhead vs at-least-once for 100 ms transactions, and 15–30% Kafka Streams throughput loss at a 100 ms commit interval, ~0 at 30 s *(verified, Confluent 2017)*. The cost you actually feel is latency: output is visible to `read_committed` readers only after the checkpoint commits *(verified, Flink Kafka connector docs)*.
  - **Data/Infra:** A stalled CDC consumer pins the Postgres replication slot; `max_slot_wal_keep_size` defaults to `-1` (unlimited) *(verified, PostgreSQL docs)*, so WAL fills the disk and takes down the primary. A slot on a quiet database on a busy instance pins WAL even when the connector is healthy; heartbeats via `pg_logical_emit_message()` fix it *(verified, Morling 2025)*. Debezium's lock-taking, log-blocking initial snapshot is why DBLog-style chunked snapshots exist *(verified, Shopify 2021; Netflix DBLog 2020)*.
  - **SaaS:** At-least-once plus idempotent upserts keyed by `(customer, window)` or event id is usually enough. Exactly-once is a cost (latency, transaction timeouts, operational edges), not a default. Dataflow itself now offers an at-least-once streaming mode because exactly-once dedup costs money *(verified, Dataflow docs)*.
- **Overlap boundary (enforced):**
  - Partitions, consumer groups, offset commit timing (at-most/at-least-once from commit order), rebalances, poison pills/DLQs, `acks`/ISR/`min.insync.replicas`, retention as replay budget are `mastery-05-logs-and-queues`. **Used, not re-taught:** "Kafka consumer lag" here is one number; the retention cliff is referenced in one line.
  - The transactional outbox, dual writes, inbox dedup and sagas are `mastery-17-distributed-transactions`. Debezium appears here for **CDC internals** (replication slots, WAL retention, snapshots, heartbeats), not as an outbox relay. SeatGeek's WAL note (an M17 reading) is not re-cited.
  - Tombstone `gc_grace` resurrection in Cassandra is `ddia-06`. Kafka compaction tombstones (`delete.retention.ms`) are taught here as the **log-as-table** contract; the resurrection analogy is one sentence.
  - Retry storms (`ddia-06`), overload shedding/metastability (`mastery-23`), PSP idempotency and ledgers (`mastery-18`) are not RFC flaws or presets here. Billing is the running example; ledger double-entry is not.
  - Hot-key skew in aggregation, two-stage aggregation, stream-vs-batch reconciliation and kappa replay with atomic output swap are **reserved for M20** (mentioned in one line each, not modelled).
  - Readings must not be GitHub 2018, Cloudflare 2020 Byzantine, Dynamo, Discord trillions, AWS retries, or anything in the Continuity Ledger (Kafka NetDB 2011, KIP-429, KIP-500, Debezium outbox 2019, SeatGeek outbox, Kleppmann OLEP, Uber consumer proxy, Cloudflare Kafka restarts, LinkedIn Kafkaesque are taken). Uber's "Real-Time Exactly-Once Ad Event Processing with Flink, Kafka and Pinot" is **reserved for M20**, not used here.
- **Primitives used:** `ArchitectureCanvas` (controlled mode, 4 presets, Advanced drawer with four sub-groups, `renderPanel` with a Recharts lateness chart), `TradeoffMatrix` (with `category`), `DesignDocCritique`, `ExerciseCard` (`estimate` + `mcq` + 3× `defend`).
- **Honesty rule:** Every constant (checkpoint duration, per-commit cost, snapshot rate, price per event, state bytes) is **indicative**. Facts marked *(verified Dec 2026)* were read from the source in this session; *(unverified)* facts are from memory and must be checked before the matrix ships. The UI footnote says "indicative; verify against current docs". The simulator is a **closed-form steady-state model** (rates per second/hour) plus **one incident at t = 0** (a killed node or the partition) with a stated duration. It is not a discrete-event simulation.

---

## 1. The Mental Model (Executive Brief)

### Core problem
A usage-billing pipeline: API gateways emit `usage` events (customer id, event id, event time, units) to Kafka; the `customers` table (plan, price, deleted flag) is captured from Postgres by CDC into a compacted topic; a stateful stream job joins each usage event to its customer and sums units per `(customer, 1-minute event-time window)`; results go to a billing sink. Every stage can fail, retry and replay. The questions that matter: **is each event counted exactly once in the right window, how late can a result be, and what does each failure cost upstream?**

| Guarantee | How it is actually built | What it costs |
|---|---|---|
| **At-least-once** | Replay from the last checkpoint/offset after a crash; outputs emitted since then are emitted again | Duplicates downstream (≈ λ × C/2 events per crash with an append sink) |
| **Effectively-once (idempotent sink)** | At-least-once + deterministic output written by key (`UPSERT … (customer, window_start)`) or dedup by event id | Output must be deterministic; input duplicates (producer retries) still need event-id dedup; dedup state |
| **Exactly-once (transactional)** | Kafka idempotent producer + transactions + `read_committed` readers; Flink checkpoints + two-phase-commit sink | Output visible only after a checkpoint commits; transaction timeouts can lose a committed checkpoint's output; covers Kafka-to-Kafka only, not side effects |

### Why naive solutions fail at scale
1. **"Turn on exactly-once and duplicates are gone."** Kafka's guarantee covers reading from Kafka, updating state materialized in Kafka and writing back to Kafka; RPCs to remote stores and other side effects are not covered *(verified, Confluent 2017)*. A window operator that calls an invoicing API, or a sink that appends rows to a warehouse, re-does that work on every replay.
2. **"The idempotent sink makes the job idempotent."** An upsert keyed by `(customer, window)` absorbs **replays of the job**, because the same input produces the same row. It does nothing for **duplicate inputs** (a producer retried a send whose ack timed out: Kinesis stores both with different sequence numbers *(verified, Kinesis docs)*), and it silently writes different values if the output isn't deterministic (processing-time windows, a join against the current table version).
3. **"Use processing time, it's simpler and never late."** Results then depend on when the job ran, not when usage happened. Phones that buffer offline land in the wrong hour, and any replay or backfill reassigns every event to "now". Event time needs a watermark: too slow delays every result, too fast drops data; a heuristic watermark can't give both low latency and correctness *(verified, Akidau 2016)*.
4. **"CDC is just reading the log; it can't hurt the database."** A logical replication slot retains WAL until its consumer confirms it. A connector stalled for hours (or a slot on an idle database while another database on the instance is busy) keeps WAL growing until `pg_wal` fills the disk and the primary stops *(mechanism verified, Postgres docs + Morling 2025; disk-full behaviour unverified)*. Capping it with `max_slot_wal_keep_size` saves the primary by sacrificing the slot: the consumer re-snapshots.
5. **"Snapshot, then stream."** A naive initial snapshot takes table locks and blocks binlog/WAL streaming until it finishes; Shopify found the largest tables took too long to snapshot at all *(verified, 2021)*. Netflix's DBLog interleaves chunked selects with log events using watermarks, without locks and without pausing the log *(verified, abstract)*.
6. **"A compacted topic is a table, forever."** It is the latest value per key **plus** recent history: the active segment is never compacted, and delete tombstones are kept only `delete.retention.ms` (default 24 h) *(verified, Kafka design docs)*. A consumer that rebuilds from the topic after being away longer misses deletes.
7. **"Backpressure is always good."** Inside one job it is: the slow sink slows the source instead of buffering unboundedly (*Release It!* Ch 5). Across a boundary it travels to whoever can't push back. With Kafka between CDC and the job, a slow sink becomes consumer lag (bounded by retention, M05). If the job reads the replication slot directly, the same slow sink becomes **retained WAL on the production primary**.

### The 3 trade-offs interviewers actually probe
1. **Exactly-once vs effectively-once.** *Mid-level:* "enable EOS" or "exactly-once is impossible". *Senior/Staff:* exactly-once is a property of **state + output given replay**, achieved either by atomic commit of output with the input position (Kafka transactions, Flink 2PC sinks, at a latency cost of up to one checkpoint interval and a transaction-timeout hazard) or by deterministic idempotent writes keyed by something stable. Producer-side duplicates need idempotent producers or event-id dedup either way. Side effects outside the transactional boundary need their own idempotency keys.
2. **Watermark delay vs allowed lateness vs completeness.** *Mid-level:* "set the watermark to 5 minutes". *Senior/Staff:* the watermark sets **when the first result appears**; allowed lateness sets **how long state is kept to correct it** (state grows with it); anything later is dropped or must go to a side output and a batch correction. Pick per consumer: dashboards want early results with updates; invoices want final results after a stated cutoff. Idle partitions stall the watermark: configure source idleness.
3. **CDC with a slot vs the primary's safety.** *Mid-level:* "Debezium reads the WAL, it's async". *Senior/Staff:* the slot is a promise to keep WAL; decide what breaks when the consumer stalls: the primary (unlimited retention) or the pipeline (cap + re-snapshot). Alert on retained WAL and slot inactivity, add heartbeats for quiet databases, prefer chunked/incremental snapshots, and keep Kafka between CDC and slow consumers so backpressure stops at the log.

---

## 2. Interactive Simulator Spec: "Billing Stream Lab"

One canvas, left to right: **API gateways** produce `usage` events to **Kafka**; **Postgres** (customers DB) streams changes through its **replication slot** to the **CDC connector**, which writes a compacted `customers` topic (or, in direct mode, the job reads the slot itself); the **stream job** (event-time windows, stream-table join, checkpoints to an **object-store checkpoint** bucket) writes to the **billing sink**, read by **invoicing / dashboards**.

The user picks the delivery guarantee, checkpoint interval, watermark delay and allowed lateness, then breaks things: crash the job (and keep it down), stall the CDC connector, cut the sink. Metrics show duplicates and dropped events in events and dollars, result latency, throughput and lag, retained WAL vs free disk, window state, and exactly-once hazards.

Fixed model assumptions (stated in the canvas description): 50,000 active customers; tumbling event-time windows per customer; 99% of events arrive within ~1 s, a configurable share of "slow clients" (offline phones, buffered SDKs) arrive with an exponentially distributed delay; a crash happens at a uniformly random point between checkpoints; counts are expected values; an incident starts at t = 0 and lasts its stated duration.

### 2.1 Nodes

| id | label | kind | x | y | sublabel | failable |
|---|---|---|---|---|---|---|
| `gw` | API gateways | client | 6 | 22 | `{λ}/s usage events` | no |
| `pg` | Customers DB (Postgres) | db | 6 | 72 | `WAL {g} MB/s · free {F} GB` | no |
| `slot` | Replication slot | storage | 24 | 72 | `retained {walGB} GB` | no |
| `cdc` | CDC connector (Debezium) | service | 42 | 72 | `lag {cdcLag}` / `bypassed (direct)` | yes |
| `kafka` | Kafka | queue | 42 | 30 | `usage + customers (compacted)` | no |
| `job` | Stream job | service | 64 | 45 | `W {W}s · wm {Wd}s · lateness {A}` | yes |
| `ckpt` | Checkpoints | storage | 64 | 85 | `every {C}s · {stateMB} MB` | no |
| `sink` | Billing sink | db | 84 | 45 | `append` / `upsert (customer, window)` / `txn topic (read_committed)` | no |
| `inv` | Invoicing & dashboards | external | 96 | 80 | `reads final after {Wd + A}` | no |

`height = 420`. Groups: `{ id: 'src', label: 'Sources', x: 1, y: 10, w: 50, h: 80 }`, `{ id: 'proc', label: 'Processing', x: 55, y: 25, w: 20, h: 70 }`. `controls.nodeFailure = true`. `controls.partition = { label: 'Sink unreachable (10 min)', severs: ['e-job-sink'] }`. `controls.qps = { min: 1000, max: 200000, initial: 20000, step: 1000, unit: 'events/s' }`.

### 2.2 Edges

| id | from → to | async | label |
|---|---|---|---|
| `e-gw-kafka` | gw → kafka | yes | `{λ}/s` ; rose `+{dupProd}/s duplicates` when idempotent producer off |
| `e-pg-slot` | pg → slot | no | `WAL {g} MB/s` |
| `e-slot-cdc` | slot → cdc | yes | `confirmed` / rose `pinned` when stalled, idle-DB without heartbeats, or backpressured (direct) |
| `e-cdc-kafka` | cdc → kafka | yes | `customers changes` (Kafka path) / idle (direct path) |
| `e-slot-job` | slot → job | yes | direct path only: `CDC source` |
| `e-kafka-job` | kafka → job | yes | `lag {lagEvents}` |
| `e-job-ckpt` | job → ckpt | yes | `{stateMB} MB / {C}s` |
| `e-job-sink` | job → sink | no | `{K/W} rows/s` ; mode label `append` / `upsert` / `2PC commit per checkpoint` |
| `e-sink-inv` | sink → inv | yes | `visible after {firstS}s` |

Node health: `job` down when killed, `degraded` when ρ ≥ 0.8, `critical` when ρ ≥ 1 (backpressured); `slot` `degraded` when retained > 50% of F, `critical` when the disk will fill during the incident or the slot is invalidated; `pg` `down` when the disk fills ("primary stops accepting writes"), `degraded` when retained > 50% of F; `cdc` down when killed; `kafka` `degraded` while lag > 0 after an incident; `sink` `critical` when duplicates are written or (EOS) a transaction expired; `inv` `degraded` when the watermark is stalled or dropped/h > 0.

### 2.3 Controls (always visible: 5)

| # | Control | Type | Range / options | Default |
|---|---|---|---|---|
| 1 | Usage events/s λ | built-in `qps` slider | 1,000 – 200,000 | 20,000 |
| 2 | Delivery guarantee | Segmented | `At-least-once (append)` · `Idempotent sink (upsert)` · `Exactly-once (txn + 2PC sink)` | Idempotent sink |
| 3 | Checkpoint interval C | Slider (s, discrete) | 1, 10, 60, 300 | 10 |
| 4 | Watermark delay Wd (bounded out-of-orderness) | Slider (s, discrete) | 0, 5, 30, 120, 600 | 5 |
| 5 | Allowed lateness A | Slider (discrete) | 0, 1 min, 10 min, 1 h | 10 min |

### 2.4 Advanced drawer (`<details>`, collapsed; four sub-groups)

**Delivery & recovery**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Idempotent producer | Toggle | on / off | on | Producer duplicates |
| Producer send timeouts r_p | Slider (%) | 0.1, 1, 5 | 1 | Producer duplicates (when off) |
| Dedup by event id in job | Toggle | on / off | off | Producer duplicates, dedup state |
| Job down for D (when killed) | Slider | 30 s, 10 min, 1 h, 4 h | 30 s | Backlog, catch-up, txn expiry |
| Kafka transaction timeout T_tx | Segmented | `15 min` · `1 h` | 15 min | EOS expiry, LSO stall |

**Event time**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Window time | Segmented | `Event time` · `Processing time` | Event time | Late/drop vs misassigned |
| Window size W | Slider (s) | 10, 60, 300 | 60 | Lateness, state |
| Slow-client share p | Slider (%) | 0, 1, 5, 20 | 1 | Late / dropped |
| Slow-client mean delay M | Slider | 30 s, 5 min, 1 h | 5 min | Late / dropped |
| One idle source partition | Toggle | on / off | off | Watermark stall |
| Source idleness timeout (60 s) | Toggle | on / off | on | Watermark stall |

**CDC & WAL**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| CDC path | Segmented | `Debezium → Kafka` · `Job reads slot directly` | Debezium → Kafka | Where backpressure lands |
| WAL generation g | Slider (MB/s) | 1, 5, 20, 50 | 5 | Retained WAL |
| Free disk for `pg_wal` F | Slider (GB) | 50, 200, 500, 1000 | 200 | Time to full |
| `max_slot_wal_keep_size` | Segmented | `unlimited (-1)` · `20 GB` · `100 GB` | unlimited | Invalidation vs disk full |
| CDC stall S (when `cdc` killed) | Slider | 10 min, 1 h, 6 h, 24 h | 1 h | Retained WAL |
| Monitored database | Segmented | `Busy` · `Idle (busy DB on same instance)` | Busy | Pinned slot |
| Heartbeats (`pg_logical_emit_message`) | Toggle | on / off | on | Pinned slot |

**Capacity**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Job capacity P_cap | Slider (events/s) | 50k, 100k, 200k | 100k | ρ, lag, catch-up |

(In non-EOS modes T_tx shows `disabledText: 'n/a (no transactions)'`. In processing-time mode Wd and A show `disabledText: 'n/a (processing time)'`.)

### 2.5 State rules and math (pure, deterministic, bounded)

`simulate = makeSimulate(params)` memoized on params. Every output passes through `finite()`. Durations above 24 h display as `>24 h`. Counts round to integers (`<1` shown as `<1`).

**Constants (indicative)**
```
HOUR        = 3600
KEYS        = 50000      // active customers
D0_S        = 1          // normal-client delivery delay (s)
AMBIG       = 0.5        // share of timed-out producer sends that actually landed
PRICE       = 0.001      // $ per billed usage event
STATE_B     = 64         // bytes per (customer, window) accumulator
DEDUP_B     = 40         // bytes per remembered event id
DEDUP_TTL_S = 3600
G_COMMIT_S  = 2          // gap between pre-commit (barrier) and commit (checkpoint complete)
TXN_COST_S  = 0.02       // per-commit cost → EOS overhead = min(0.3, TXN_COST_S / C); calibrated to Confluent 2017
IDLE_S      = 60         // source idleness timeout
SINK_DOWN_S = 600        // partition duration
DB_GB       = 500        // source DB size for re-snapshot
SNAP_MBPS   = 50         // snapshot read rate
CAP_S       = 86400      // display ceiling
```

**Step 1: throughput and backpressure**
```
ov      = mode == eos ? min(0.3, TXN_COST_S / C) : 0
capEff  = P_cap · (1 − ov)
ρ       = λ / capEff
lagGrow = max(0, λ − capEff)                     // events/s into Kafka lag (Kafka path)
spare   = capEff − λ
catchUp(backlog) = spare > 1 ? min(CAP_S, backlog / spare) : CAP_S   // label ">24 h (saturated)"
```

**Step 2: job crash (kill `job`; down for D)**
```
replayed   = λ · C/2                              // expected events since the last checkpoint
dupPerCrash:
  alo  : λ · C/2                                  // windows fired after the checkpoint are re-emitted and appended
  idem : 0 (event time) ; processing time → driftRows ≈ λ · C/2 events re-bucketed, rows overwritten with different totals
  eos  : 0
dupDollars = dupPerCrash · PRICE
backlog    = λ · D ;  catchUpS = catchUp(backlog)
eos only:
  expired  = D > T_tx
  atRisk   = λ · C                                // output of the last pre-committed checkpoint
  lostExp  = expired ? λ · min(C, G_COMMIT_S) : 0  // lost if the crash fell between pre-commit and commit
  lsoBlockS = min(D, T_tx)                         // open txn of the dead producer blocks read_committed readers until fenced or aborted
```

**Step 3: producer duplicates (gateways → Kafka)**
```
dupLog     = idempotentProducer ? 0 : λ · r_p · AMBIG      // per second, written twice to the log
dupCounted = dedupInJob ? 0 : dupLog                        // EOS mode does NOT remove these: they are distinct input records
dupProdPerH = dupCounted · HOUR ; $ = × PRICE
dedupGB    = dedupInJob ? λ · DEDUP_TTL_S · DEDUP_B / 1e9 : 0
```

**Step 4: event time, lateness, drops**
```
q          = (M / W) · (1 − e^(−W/M))                       // ∈ (0, 1]; position-in-window averaged
lateSlow   = e^(−Wd/M) · q
dropSlow   = e^(−(Wd + A)/M) · q
lateFast   = clamp((D0_S − Wd) / W, 0, 1)
dropFast   = clamp((D0_S − Wd − A) / W, 0, 1)
lateShare  = (1 − p)·lateFast + p·lateSlow
dropShare  = (1 − p)·dropFast + p·dropSlow
dropPerH   = λ · dropShare · HOUR ; $ = × PRICE
correctionsPerH = λ · (lateShare − dropShare) · HOUR          // late firings that update an emitted result
processing time: lateShare = dropShare = 0
                 misassigned = (1 − p)·min(1, D0_S/W) + p·q    // share of events counted in a different window than they happened in
```

**Step 5: result latency and state**
```
firstS  = Wd + (mode == eos ? C/2 + G_COMMIT_S : 0)          // after window end, average
finalS  = Wd + A
idle partition on: idleness on → firstS += IDLE_S ; off → firstS = null (label ">1 h (watermark stalled)")
ρ ≥ 1   → firstS label ">1 h (backpressured)"
openWins = stalled ? 3600 / W (after 1 h) : ceil((W + Wd + A) / W)
stateMB  = KEYS · openWins · STATE_B / 1e6
```

**Step 6: CDC, slot and WAL**
```
gGBs      = g / 1024                                 // GB/s
cap       = keepSize == unlimited ? ∞ : keepSize
pinRate   = cdc killed                         → gGBs (for S seconds)
            monitored idle && heartbeats off   → gGBs (continuous, connector "healthy")
            direct path && ρ > 1               → gGBs · min(1, 1 − capEff/λ)
            otherwise                          → 0
pinDur    = cdc killed ? S : 3600                    // continuous cases are shown "after 1 h"
retained  = pinRate · pinDur
tFullS    = pinRate > 0 ? F / pinRate : null
tInvS     = pinRate > 0 && cap < ∞ ? cap / pinRate : null
outcome:
  cap < F and retained ≥ cap → 'invalidated' at tInvS; WAL freed; re-snapshot snapS = DB_GB·1024/SNAP_MBPS; changes in the gap reach consumers only as snapshot state (intermediate updates and deletes not streamed)
  retained ≥ F (cap ≥ F or unlimited) → 'disk full' at tFullS; writesRefusedS = pinDur − tFullS (continuous cases: "in {tFullS}")
  else → 'retained {retained} GB of {F} GB'
cdcLag    = cdc killed ? S : 1 s                      // customers topic staleness → stream-table join uses old plan/price
```

**Step 7: sink unreachable (partition, SINK_DOWN_S)**
```
Kafka path: lag = λ · SINK_DOWN_S ; catchUpS = catchUp(lag)
direct path: slot retained += gGBs · SINK_DOWN_S (CDC source blocked by the same backpressure)
eos: no checkpoint can complete while the sink blocks → no commits → read_committed output stale SINK_DOWN_S;
     note: checkpoints that exceed the checkpoint timeout fail the job (default timeout unverified)
```

**Bounds at slider extremes.** `W ≥ 10`, `M ≥ 30`, `C ≥ 1` → no division by zero; `q ∈ (0, 1]`. `λ = 200,000` with `P_cap = 50k` → ρ = 4, `lagGrow = 150,000/s`, catch-up label `>24 h (saturated)`. `g = 50, F = 50` → `tFullS = 1,024 s`. `D = 4 h`, `λ = 200k` → backlog 2.88 B (display `2.88B`). `A = 1 h, Wd = 600, W = 10` → `openWins = ceil(4210/10) = 421` → 1.35 GB state. `Wd = 0, A = 0` → `lateFast = dropFast = 0.1` at W = 10 (fast events cross the window end). EOS at `C = 1` → `ov = 2%`.

### 2.6 Metrics row (`CanvasMetric[]`, ≤ 8)

| Label | Value | Tone |
|---|---|---|
| Duplicates billed | `{dupPerCrash} per crash ($)` · `{dupProdPerH}/h producer ($)` | ok both 0, warn `< 1,000`, bad otherwise |
| Late events | `{dropPerH}/h dropped ($) · {correctionsPerH}/h corrected` / `{misassigned}% misassigned` | ok drop `< 0.01%`, warn `< 0.1%`, bad |
| Result latency | `first {firstS}s · final {finalS}s` | ok `< 30 s`, warn `< 300 s`, bad stalled/backpressured |
| Throughput | `ρ {ρ}% · EOS overhead {ov}%` | ok `< 0.8`, warn `< 1`, bad |
| Backlog | `{lag} events · catch-up {catchUpS}` | ok 0, warn catch-up `< 10 min`, bad |
| Retained WAL | `{retained} GB of {F} GB · {outcome}` | ok 0, warn `< 50%`, bad invalidated / full |
| Job state | `{stateMB} MB windows (+ {dedupGB} GB dedup)` | neutral; warn > 1 GB |
| EOS hazards | `txn expired: {lostExp} lost (≤ {atRisk} at risk) · LSO blocked {lsoBlockS}` / `none` / `n/a` | ok none, bad expired |

Tooltips: `dup per crash = λ × C/2 (append sink)`, `dropped = λ × p × e^(−(Wd+A)/M) × q`, `q = (M/W)(1 − e^(−W/M))`, `EOS overhead = 0.02 s / C (indicative)`, `retained = WAL rate × pinned time`, `full in = free disk ÷ WAL rate`, `state = customers × open windows × 64 B`.

### 2.7 `renderPanel`
**Lateness vs latency** (Recharts line chart): x = watermark delay `Wd` over `{0, 5, 30, 120, 600}` s (log-ish categorical axis), series `dropped % (A = current)` and `dropped % (A = 0)` on the left axis (log scale, floor 0.001%), and `first-result latency (s)` on the right axis. The current Wd is a vertical `sky` reference line. Under the chart, a **guarantee strip** (JSX chips) for the current mode: `replay → {dup or 0}`, `producer retry → {dupProd or 0}`, `late → {corrections}/h updates`, `too late → {dropped}/h`, `visible after {firstS}s`. All values through `finite()`; no animation under `prefers-reduced-motion`.

### 2.8 Events (each failure explains why)
Emit exactly the ones that apply:
- Crash, at-least-once: `The job died {C/2} s (on average) after its last checkpoint. It restores state from the checkpoint and replays {replayed} events; windows that fired in that span are emitted again and appended: {dupPerCrash} events billed twice (${dupDollars}). State is correct; the sink isn't.`
- Crash, idempotent sink: `The replay recomputes the same (customer, window) rows and upserts them over themselves: 0 duplicates. This only works because windows are in event time and the output is deterministic.`
- Crash, idempotent sink + processing time: `Processing-time windows are not deterministic: replayed events land in the window of the replay, so ≈{driftRows} events move between rows and the upsert overwrites earlier totals with different ones.`
- Crash, EOS: `Output since the last checkpoint was in an open Kafka transaction; it aborts and is rewritten after restore. 0 duplicates. The cost: readers see results only after the next checkpoint commits ({firstS} s).`
- EOS expiry: `The job was down {D}, longer than the {T_tx} transaction timeout. Kafka aborted the pre-committed transaction of the last checkpoint; if the crash fell between pre-commit and commit, its output (up to {atRisk} events) is gone: ≈{lostExp} expected. Set the transaction timeout above max checkpoint duration + max restart time, and raise the broker's maximum to allow it.`
- LSO stall: `While the dead producer's transaction stays open, read_committed consumers of those partitions can't read past it: invoicing sees nothing new for {lsoBlockS}.`
- Backlog: `{backlog} events accumulated while the job was down; at {spare}/s spare capacity it catches up in {catchUpS}.`
- Producer duplicates: `Gateways retry sends whose ack timed out ({r_p}%); about half had landed, so {dupLog}/s events are in Kafka twice with different offsets. Exactly-once processing doesn't help: they are distinct input records. Enable the idempotent producer, or dedup by event id in the job ({dedupGB} GB of state for a 1 h TTL).`
- Dropped late: `{p}% of events come from slow clients (mean delay {M}). With a {Wd} s watermark and {A} allowed lateness, {dropShare}% arrive after their window's state is gone: {dropPerH}/h dropped (${…}/h unbilled). Raising lateness keeps state longer ({stateMB} MB); route the rest to a side output and correct in batch.`
- Corrections: `{correctionsPerH}/h late events update results already emitted. An upsert sink absorbs them; an append sink would need retractions.`
- Processing time: `Windows use the job's clock. Nothing is ever late, and {misassigned}% of events are billed in a window they didn't happen in. A replay or backfill puts every event in "now".`
- Watermark stalled: `One source partition has no events, so its watermark never advances and the job's watermark (the minimum) is stuck: no window fires and state grows ({stateMB} MB after 1 h). Configure source idleness so idle partitions are ignored.`
- CDC stall, disk full: `The CDC connector stopped confirming the slot. Postgres keeps every WAL segment from the slot's restart point: {g} MB/s fills {F} GB in {tFullS}. With max_slot_wal_keep_size unlimited (the default), the primary runs out of disk and stops accepting writes for {writesRefusedS}.`
- CDC stall, invalidated: `max_slot_wal_keep_size = {cap} GB: at {tInvS} Postgres invalidated the slot and freed the WAL. The primary is safe; CDC must create a new slot and re-snapshot {DB_GB} GB (≈{snapS}). Changes in the gap arrive only as final state: intermediate updates and deletes are not streamed.`
- Idle database: `The connector is healthy, but the database it watches has no writes while another database on the instance writes {g} MB/s. Slots are per database and WAL is per instance, so the slot never advances: full in {tFullS}. Heartbeats via pg_logical_emit_message move it forward.`
- Join staleness: `The customers topic is {cdcLag} behind; the stream-table join prices usage with the plan as of the last change it saw.`
- Backpressure, Kafka path: `Demand {λ}/s exceeds the job's {capEff}/s. Backpressure stops at Kafka: lag grows {lagGrow}/s and is bounded by topic retention (M05). The database doesn't notice.`
- Backpressure, direct path: `The job reads the replication slot itself, so backpressure reaches Postgres: the slot falls behind and retains WAL at {pinRate} GB/s, full in {tFullS}. Put Kafka between CDC and slow consumers.`
- Sink unreachable: `The sink was unreachable for 10 min; the job blocks and backpressure builds {lag} events of lag ({catchUpS} to catch up).{eos ? ' No checkpoint completed, so nothing was committed: read_committed readers saw no new results for 10 min.' : ''}`

### 2.9 Failure presets (buttons above the canvas; each sets canvas state + params, resets all else to defaults)

Default baseline *(computed with 2.5, indicative)*: λ 20,000 · Idempotent sink · C 10 s · Wd 5 s · A 10 min · W 60 s · p 1% · M 5 min → 0 duplicates; **≈ 86,900 dropped/h ($87/h)** (0.12%), ≈ 555,000 corrections/h; first result 5 s, final 605 s; ρ 20%; state 38.4 MB (12 open windows); retained WAL 0.

| Preset (name) | Real incident / trap | Settings | What the user sees *(computed, indicative)* |
|---|---|---|---|
| **Replay after crash double-bills** | "Exactly-once" assumed from checkpointing alone; append sink (Confluent 2017: EOS covers Kafka-to-Kafka only) | λ 50,000 · At-least-once · C 60 s · kill `job` · D 30 s · rest default | **1.5 M events billed twice per crash ($1,500)**; backlog 1.5 M, catch-up 30 s. `Idempotent sink` → 0. `Exactly-once` → 0, but first result 5 → **37 s**; overhead 0.03%. Processing time + idempotent → ≈1.5 M events re-bucketed. |
| **Stalled Debezium fills the primary** | Replication slot WAL retention (Postgres `max_slot_wal_keep_size` default −1; Morling 2025) | kill `cdc` · S 6 h · g 20 MB/s · F 200 GB · keep size unlimited · rest default | Retained would reach **421.9 GB**; disk full at **2 h 51 min**; **writes refused ≈ 3 h 9 min**; customers topic 6 h stale. Keep size `100 GB` → slot invalidated at **1 h 25 min**, primary safe, **re-snapshot ≈ 2 h 51 min** of 500 GB. Variant (no preset): `Idle` DB + heartbeats off, connector healthy → full in 2 h 51 min anyway. |
| **Offline phones vs a 5 s watermark** | Heuristic watermark too fast for buffered mobile clients (Akidau 2016) | p 5% · M 1 h · Wd 5 s · A 0 · rest default | **4.95% of events dropped: ≈ 3.57 M/h ($3,565/h)**. Wd 600 s → still 4.20% dropped, first result 600 s. A 1 h → **1.82%** (1.31 M/h), state 38 → **198 MB**. Processing time → 0 dropped but **6.5% misassigned**. Lesson: hour-late data needs a side output + batch correction (M20). |
| **Exactly-once, then down for an hour** | Kafka transaction timeout vs restart time (Flink Kafka connector docs) | Exactly-once · C 300 s · T_tx 15 min · kill `job` · D 1 h · rest default | First result **157 s** after window end. Crash: **transaction expired**, ≤ **6 M events at risk**, ≈ 40,000 expected lost; **read_committed readers blocked 15 min**; backlog 72 M, catch-up ≈ 15 min. T_tx 1 h → no expiry, LSO blocked 1 h. C 10 s → first result 12 s, at risk 200k. |

(Reachable without a preset: **λ 200k, P_cap 100k, direct CDC path** → ρ 200%, WAL pinned at 2.5 MB/s, full in ≈ 22.8 h; Kafka path → lag grows 100k/s, database untouched. **Idempotent producer off** at defaults → 100 dup/s = 360,000/h ($360/h) in every mode; dedup on → 0 with 2.88 GB of dedup state. **Idle partition + idleness off** → no results, 192 MB state after 1 h. **Sink unreachable** at defaults → 12 M lag, 150 s catch-up.)

Reset (built-in) calls `onReset` to restore defaults. Presets show a one-line caption under the buttons.

---

## 3. Cloud & Open-Source Deep Comparison (`<TradeoffMatrix />`)

`category` values: `Stream processor`, `Log / broker`, `CDC`. Providers: `aws`, `azure`, `gcp`, `oss`. Facts marked *(verified Dec 2026)* were read in this session; everything else is *(unverified)*. No prices in cells.

Different axis from earlier matrices: M05 covered queue/log internals (offsets, retention, delivery from commit order); M17 matrixed Debezium outbox and DynamoDB Streams **as outbox relays**; M14 matrixed metrics stores. Here every row is compared on **what "exactly-once" covers, event-time support, recovery/visibility cost, and the CDC/WAL gotcha**.

### 3.1 Criteria

| key | label | kind | unit | higherIsBetter | description |
|---|---|---|---|---|---|
| `guarantee` | Processing guarantee | text | | | Default and strongest mode |
| `scope` | What exactly-once covers | text | | | Boundary of the guarantee |
| `eventTime` | Event time & late data | text | | | Watermarks, allowed lateness, late output |
| `cost` | Cost of the strong mode | text | | | Latency, throughput, money |
| `gotcha` | Operational gotcha | text | | | The thing that bites in production |
| `correctness` | Correctness tools | rating | | true | 5 = transactions + event time + late handling |
| `ops` | Ease of running | rating | | true | 5 = nothing to run |

### 3.2 Options (values; `notes` in 3.3)

| id | name | provider | category | guarantee | scope | eventTime | cost | gotcha | correctness | ops |
|---|---|---|---|---|---|---|---|---|---|---|
| `flink` | Apache Flink | oss | Stream processor | Exactly-once state via checkpoints (ABS) *(verified)*; end-to-end with 2PC sinks *(verified)* | State + transactional sinks (Kafka, files) *(verified)* | Watermarks, allowed lateness, side outputs, idleness *(unverified API detail)* | Output visible after checkpoint *(verified)* | Kafka txn timeout must exceed checkpoint + restart, else data loss *(verified)* | 5 | 2 |
| `msf` | Amazon Managed Service for Apache Flink | aws | Stream processor | Flink semantics, managed checkpoints/snapshots *(unverified)* | As Flink | As Flink | As Flink + per-KPU billing *(unverified)* | Same Kafka txn timeout rule on MSK *(unverified)* | 5 | 4 |
| `dataflow` | Google Cloud Dataflow | gcp | Stream processor | Exactly-once default; at-least-once mode opt-in *(verified)* | Outputs deduplicated; side effects in user code may repeat *(verified)* | Beam watermarks, triggers, allowed lateness *(Akidau 2016, verified concepts)* | Exactly-once dedup costs money and latency; at-least-once "significantly" cheaper *(verified)* | Switching mode needs a replacement job *(verified)* | 5 | 4 |
| `asa` | Azure Stream Analytics | azure | Stream processor | Exactly-once to some outputs (Event Hubs output GA) *(verified, search summary)* | Per-output support *(unverified list)* | Late arrival and out-of-order policies (drop/adjust) *(unverified)* | Streaming units *(unverified)* | Late-arrival policy "adjust" rewrites event time *(unverified)* | 3 | 5 |
| `kstreams` | Kafka Streams | oss | Stream processor | `exactly_once_v2` *(verified, Azure Event Hubs docs)* | Kafka in → state in Kafka → Kafka out only *(verified, Confluent)* | Windows with grace period *(unverified)* | 15–30% at 100 ms commit, ~0 at 30 s *(verified, Confluent 2017)* | Side effects (RPCs) not covered *(verified)* | 4 | 3 |
| `spark` | Spark Structured Streaming | oss | Stream processor | Exactly-once with replayable sources + idempotent sinks *(unverified)* | Checkpointed offsets + sink idempotence *(unverified)* | Watermark drops old state *(unverified)* | Micro-batch latency *(unverified)* | Changing the query can invalidate the checkpoint *(unverified)* | 4 | 3 |
| `kafka-eos` | Apache Kafka / Amazon MSK (transactions) | oss | Log / broker | Idempotent producer + transactions + `read_committed` *(verified)* | Atomic writes to many partitions + offsets *(verified)* | n/a | ~3% producer overhead at 100 ms txns *(verified)* | Open txn blocks `read_committed` readers (LSO) *(unverified)* | 4 | 3 |
| `eh-kafka` | Azure Event Hubs (Kafka API) | azure | Log / broker | Kafka transactions on Premium/Dedicated *(verified; preview status unclear)* | As Kafka *(verified)* | n/a | Tier requirement *(verified)* | Preview label in docs: verify GA before relying on it *(verified)* | 3 | 5 |
| `kinesis` | Kinesis Data Streams | aws | Log / broker | At-least-once; producer retries create duplicates *(verified)* | None: dedup by a key in the record *(verified)* | n/a | — | Duplicates have different sequence numbers *(verified)* | 2 | 5 |
| `pubsub` | Pub/Sub exactly-once delivery | gcp | Log / broker | Exactly-once **delivery** on pull subscriptions *(verified)* | Same-region subscribers only; not push/export; not side effects *(verified)* | n/a | Quotas per region *(verified)* | Expired ack ids fail the ack *(verified)* | 3 | 5 |
| `compacted` | Kafka compacted topic (log as table) | oss | Log / broker | Latest value per key + recent history *(verified)* | Tombstones kept `delete.retention.ms` (24 h default) *(verified)* | n/a | Active segment never compacted *(verified)* | Consumers away > tombstone window miss deletes *(verified)* | 3 | 3 |
| `debezium` | Debezium (Postgres / MySQL) | oss | CDC | Log-based CDC, at-least-once *(verified, Shopify)* | Row changes incl. deletes *(verified)* | Source timestamps only | Snapshot locks / blocks streaming (older versions) *(verified, Shopify 2021)* | Slot pins WAL; heartbeats for quiet DBs *(verified, Morling)* | 4 | 2 |
| `datastream` | Google Datastream | gcp | CDC | Managed CDC into BigQuery/GCS *(unverified)* | Row changes *(unverified)* | — | *(unverified)* | Still a Postgres slot on the source *(unverified)* | 3 | 4 |
| `dms` | AWS DMS (CDC) | aws | CDC | Full load + ongoing replication *(unverified)* | Row changes *(unverified)* | — | Replication instance sizing *(unverified)* | Slot WAL retention on RDS Postgres when the task stops *(unverified)* | 3 | 4 |

### 3.3 Notes (expandable per row; render all)

- **Apache Flink:** Asynchronous Barrier Snapshotting snapshots only operator state for acyclic dataflows (no in-flight records) and was implemented in Flink with little impact on execution *(verified, Carbone et al. 2015)*. `TwoPhaseCommitSinkFunction` pre-commits at the checkpoint barrier and commits after the checkpoint completes; a pre-committed transaction is committed on restore, so commit must be idempotent, and output visibility waits for the checkpoint *(verified, Flink 2018)*. The Kafka sink needs a unique `transactionalIdPrefix` per application and a transaction timeout above max checkpoint duration + max restart time, or "data loss may happen when Kafka expires an uncommitted transaction" *(verified, Flink Kafka connector docs)*. Default checkpoint timeout 10 min and default Kafka sink transaction timeout 1 h vs broker `transaction.max.timeout.ms` 15 min *(unverified; from memory)*.
- **Managed Service for Apache Flink:** Flink with managed checkpoints and snapshots; billed per KPU *(unverified)*. Same EOS rules apply when the sink is MSK.
- **Dataflow:** Exactly-once is the default; at-least-once is enabled with the `streaming_mode_at_least_once` service option, which enables Streaming Engine with resource-based billing; changing mode needs a replacement job; Google recommends exactly-once for aggregations (count, sum, mean) and at-least-once when duplicates are tolerable; exactly-once still costs dedup, and side effects in custom transforms may still repeat *(verified)*. With the BigQuery sink, match `STORAGE_API_AT_LEAST_ONCE` to at-least-once mode *(verified, localized docs)*.
- **Azure Stream Analytics:** Exactly-once output to Event Hubs is GA per an Azure update *(verified, search summary)*; which other outputs are exactly-once, and the late-arrival / out-of-order tolerance policies, need checking *(unverified)*.
- **Kafka Streams:** `processing.guarantee = exactly_once_v2` (clients ≥ 2.5) *(verified, Event Hubs docs)*. Confluent measured 15–30% throughput loss at a 100 ms commit interval and no overhead at 30 s for ≥ 1 KB messages *(verified, 2017)*: the commit interval is the knob, and it is also the output latency for `read_committed` readers.
- **Spark Structured Streaming:** End-to-end exactly-once relies on replayable sources, checkpointed offsets and idempotent sinks; watermarks bound state *(unverified)*.
- **Kafka / MSK transactions:** The idempotent producer attaches sequence numbers so the broker discards retried duplicates, and the sequence is replicated so a new leader dedupes too; transactions atomically write to many partitions and commit consumer offsets; `read_committed` returns only committed transactional records *(verified, Confluent 2017; Kafka design docs)*. Idempotence on by default since Kafka 3.0; the last stable offset (LSO) holds `read_committed` readers behind the oldest open transaction *(unverified; from memory)*.
- **Event Hubs (Kafka API):** Kafka transactions on Premium and Dedicated tiers; docs still carry a public-preview note *(verified via search; check GA status)*.
- **Kinesis Data Streams:** Producer retries after a timed-out `PutRecord` can store two records with identical data and different sequence numbers; consumer retries cause more duplicates; put a unique id in the record and dedup *(verified)*.
- **Pub/Sub exactly-once delivery:** Pull subscriptions only (incl. StreamingPull); subscribers must be in the same region; push and export subscriptions excluded; acks with expired ack ids fail; delivery is not the same as exactly-once side effects *(verified)*.
- **Kafka compacted topics:** Null-payload records are deletes; consumers that reach the head within `delete.retention.ms` (24 h default) see them; the active segment is never compacted; `min.compaction.lag.ms` and `max.compaction.lag.ms` bound when records become eligible; `min.cleanable.dirty.ratio` gates cleaning *(verified, Kafka design docs)*. Shopify stores per-table CDC topics compacted, so storage tracks dataset size, not history *(verified, 2021)*.
- **Debezium:** Shopify ran ~150 connectors on 12 Kubernetes pods across 100+ MySQL shards, ~65k records/s average at BFCM 2020 (100k peaks), p99 insert-to-Kafka under 10 s, 400 TB+ of CDC data; initial snapshots took table read locks and blocked binlog events *(verified, 2021)*. Postgres: per-database slots vs per-instance WAL, heartbeats via `heartbeat.action.query` with `pg_logical_emit_message()`, failover slots in PG 17, `idle_replication_slot_timeout` in PG 18, deleting a connector does not drop its slot *(verified, Morling 2025)*. Incremental (chunked, DBLog-style) snapshots exist in newer Debezium *(unverified version detail)*.
- **Datastream / DMS:** Managed CDC services still create logical replication slots on a Postgres source, so a paused stream retains WAL *(unverified)*.

Footnote: `Indicative; verify against current vendor docs. "Verified Dec 2026" means read from vendor documentation or a cited reading on the build date; unmarked or (unverified) cells need a check. Ratings are relative within this table.`

---

## 4. AI-Systems Angle (concise; render in the Cloud & AI tab)

- **Streaming features need event-time joins.** An online feature ("purchases in the last 10 min") computed in processing time and logged for training leaks future data and skews training vs serving. Compute features in event time with a watermark and join training labels as-of event time; late events update the online value but not already-logged training rows.
- **CDC into vector and search indexes must carry deletes.** Debezium → compacted topic → embedding job → vector index: a delete is a tombstone that lives only `delete.retention.ms`. A re-embedding job rebuilding from the topic after 3 days resurrects deleted (possibly GDPR-erased) documents. Rebuild from a snapshot plus the stream, or keep deletes in a separate non-compacted topic.
- **Token-usage aggregation is this chapter's billing pipeline.** Per-tenant tokens per minute for invoices: at-least-once + upsert keyed by `(tenant, minute)` + idempotent producer at the gateway is usually enough. Rate limiting is M24 and not repeated.
- **Late feedback is late data.** Thumbs-up/down and conversion labels arrive minutes to days after the response. Windowed online-eval metrics need allowed lateness or a batch recompute; dropping late labels biases metrics toward fast responders.
- **Inference logging must not backpressure serving.** Logging every prompt/response through a stream job with a slow sink: keep Kafka (or a bounded, droppable buffer) between serving and the job so backpressure stops at the log, never at the GPU request path.

---

## 5. Flawed Design Doc Exercise

### 5.1 The RFC (≈300 words; render with `DesignDocCritique`, `storageKey: 'mastery-19-stream-processing-rfc'`)

```ts
doc: {
  title: 'RFC-913: Real-time usage billing',
  author: 'Tomás Ferreira, Billing Platform',
  status: 'In review',
  date: '2026-12-05',
  reviewers: ['Data Platform', 'Database Reliability', 'Finance Engineering'],
  sections: [
    { heading: 'Context', blocks: [{ type: 'p', content: [
      'Usage is billed from a nightly batch over gateway logs, so customers see charges a day late. ',
      'We want per-minute usage totals within a minute and invoices that finance can trust. ',
      'Peak load is about 60,000 usage events per second, and the mobile SDK buffers events while a device is offline for up to a day.'
    ]}]},
    { heading: 'Ingestion', blocks: [{ type: 'p', content: [
      'Gateways publish usage events to Kafka keyed by customer id. ',
      { text: 'Plan and price changes come from the `billing_config` database through Debezium with a logical replication slot; the connector restarts automatically, so we have not added alerting, and it shares its Postgres instance with the high-write `events` database. ', flawId: 'slot-unbounded-wal' },
      'The customers topic is compacted so the job can rebuild its table quickly.'
    ]}]},
    { heading: 'Aggregation', blocks: [{ type: 'p', content: [
      'A Flink job joins each usage event to the customer table and sums units per customer in one-minute event-time windows. ',
      { text: 'Watermarks allow two seconds of out-of-orderness with no allowed lateness, and events that arrive after their window has closed are discarded to keep state small. ', flawId: 'watermark-drops-offline' },
      'Window state is checkpointed to object storage.'
    ]}]},
    { heading: 'Exactly-once', blocks: [{ type: 'p', content: [
      'We enable Flink exactly-once checkpointing and Kafka transactions end to end. ',
      { text: 'When a window fires, the operator calls the invoicing API to post the line item for that customer and minute, so invoices update in real time. ', flawId: 'eos-side-effect' },
      'Dashboards read the transactional output topic with read_committed.'
    ]}]},
    { heading: 'Operations', blocks: [{ type: 'p', content: [
      'Throughput matters more than freshness for invoices. ',
      { text: 'To minimise transaction overhead we checkpoint every ten minutes and keep the default Kafka transaction timeouts. ', flawId: 'txn-timeout-vs-checkpoint' },
      'Restarts are handled by the Kubernetes operator.'
    ]}]}
  ]
}
```
(Word count ≈ 300. Plain segments are kept similar in length to the flaw segments so no sentence stands out.)

### 5.2 Flaws and Staff-level review comments

| id | severity | category | location | Flaw |
|---|---|---|---|---|
| `slot-unbounded-wal` | critical | CDC / WAL | Ingestion, sentence 2 | Unmonitored slot, default unlimited WAL retention, on a quiet database sharing an instance with a busy one and no heartbeats: the slot pins WAL until the primary's disk fills |
| `eos-side-effect` | critical | Exactly-once scope | Exactly-once, sentence 2 | Calling the invoicing API from inside the window operator: Kafka/Flink exactly-once doesn't cover external side effects, so every replay re-posts line items |
| `watermark-drops-offline` | major | Event time | Aggregation, sentence 2 | 2 s watermark, zero lateness and silent discard while the SDK buffers up to a day: offline usage is never billed and nobody can see how much |
| `txn-timeout-vs-checkpoint` | major | Transactions | Operations, sentence 2 | 10-min checkpoints with default transaction timeouts: results visible only every ~10 min, and a restart longer than the remaining timeout lets Kafka abort a pre-committed checkpoint (data loss) |

**Comments (Staff reviewer; `fix` is the collapsible "Suggested fix"):**

1. **`slot-unbounded-wal`:** "The replication slot promises to keep WAL until Debezium confirms it. 'Restarts automatically' covers crashes, not a connector stuck in a restart loop on a bad record or a schema change, and nobody gets paged. Worse, `billing_config` barely changes while `events` on the same instance writes all day: slots are per database and WAL is per instance, so even a healthy connector never advances its slot without heartbeats. Postgres's default `max_slot_wal_keep_size` is unlimited, so this ends with `pg_wal` filling the disk and the primary refusing writes for both databases." **Fix:** "Set `heartbeat.interval.ms` and a `heartbeat.action.query` using `pg_logical_emit_message()`. Set `max_slot_wal_keep_size` to a size the disk can absorb and accept that exceeding it invalidates the slot and forces a re-snapshot (use incremental snapshots). Alert on retained WAL per slot, slot inactivity over ~30 min and disk usage. Drop slots when connectors are deleted."
2. **`eos-side-effect`:** "Exactly-once in Flink and Kafka means the job's state and its Kafka output reflect each input once after a replay. The HTTP call to invoicing is outside that boundary: when the job restores from a checkpoint it re-fires every window since then and posts those line items again. With minute windows and 60k events/s, one crash re-posts minutes of billing." **Fix:** "Write line items to the transactional output topic (or an upsert table keyed by `(customer, window_start)`) and have invoicing consume it with `read_committed`, posting with an idempotency key of `customer:window_start`. If the API must be called from the job, make the call idempotent with that key; then the job only needs at-least-once."
3. **`watermark-drops-offline`:** "The SDK buffers up to a day, so a measurable share of usage arrives minutes to hours late. A 2 s watermark with zero lateness closes every window almost immediately, and 'discarded' means unbilled revenue with no metric. Raising the watermark to a day would delay every result by a day, so the watermark alone can't fix it." **Fix:** "Keep a short watermark for dashboards, add allowed lateness sized to the delay distribution you measure (e.g. 1 h) with upserts for late firings, and send anything later to a side output that a daily batch job adds to the invoice before it closes. Emit a late/dropped-events metric per window."
4. **`txn-timeout-vs-checkpoint`:** "With Kafka transactions, output becomes visible to `read_committed` readers only when a checkpoint commits, so dashboards update every ~10 minutes, not 'within a minute'. And Kafka aborts transactions that stay open longer than the transaction timeout: if a restart plus recovery outlasts it, the pre-committed checkpoint's output is lost, which the Flink docs call out as data loss. Until the restarted producer fences the old one, its open transaction also blocks `read_committed` readers." **Fix:** "Checkpoint every 10–60 s; overhead per commit is small at that interval. Set the sink's transaction timeout above max checkpoint duration plus max restart time and raise the broker's `transaction.max.timeout.ms` to allow it. Alert on checkpoint duration and failed checkpoints."

(Flaw numbers are indicative; recompute them in the review text if RFC inputs change.)

---

## 6. Interview Drills & Back-of-the-Envelope Calculator

### 6.1 Estimation exercise (`kind: 'estimate'`, id `mastery-19-stream-processing-billing-sizing`, difficulty `core`)

**Prompt:** "A usage-billing stream runs at 30,000 events/s on average and 80,000/s at peak. Size the failure costs before choosing semantics."

**Givens:** checkpoint interval 60 s, at-least-once append sink, crash at peak at a random point between checkpoints · $0.0005 per billed event · CDC: WAL 12 MB/s, 300 GB free for `pg_wal`, slot retention unlimited · 1-minute windows; 2% of events from slow clients with exponential delay, mean 10 min; watermark delay 30 s; allowed lateness 5 min · event-id dedup state 40 B per id for 1 h at peak.

| Input id | Label | Unit | Answer | Tolerance | Hint |
|---|---|---|---|---|---|
| `dupCrash` | Events billed twice per crash | events | 2,400,000 | 1.3 | Expected replay span is half the checkpoint interval: `80,000 × 30`. |
| `dupDollars` | Double-billed dollars per crash | $ | 1,200 | 1.3 | `2.4 M × $0.0005`. |
| `walHours` | Hours until a stalled connector fills the disk | h | 7.1 | 1.2 | `300 × 1024 MB ÷ 12 MB/s ÷ 3600`. |
| `dropDay` | Events dropped per day as too late (average rate) | events | 28,500,000 | 1.5 | `q = (M/W)(1 − e^(−W/M))`; dropped share = `2% × e^(−(Wd + A)/M) × q`. |
| `dedupGB` | Event-id dedup state at peak | GB | 11.5 | 1.3 | `80,000 × 3,600 × 40 B`. |

**Solution (step-by-step check):**
1. Replay: a crash lands on average `C/2 = 30 s` after the last checkpoint; windows fired in that span are re-emitted: `80,000 × 30 = 2.4 M` events double-billed per crash.
2. Dollars: `2.4 M × $0.0005 = $1,200` per crash, before support costs. An upsert sink keyed by `(customer, window)` makes it 0.
3. WAL: `300 × 1024 = 307,200 MB ÷ 12 MB/s = 25,600 s ≈ 7.1 h`. An overnight stall takes down the primary. A `max_slot_wal_keep_size` of ~150 GB moves the failure to the pipeline at ≈ 3.6 h.
4. Lateness: `W/M = 60/600 = 0.1`, `q = 10 × (1 − e^(−0.1)) = 0.952`; `(Wd + A)/M = 330/600 = 0.55`, `e^(−0.55) = 0.577`; dropped share `= 0.02 × 0.577 × 0.952 = 1.10%`. Per day at average: `30,000 × 86,400 × 1.10% ≈ 28.5 M` events (≈ $14,200/day). Allowed lateness of 1 h → `e^(−3630/600) ≈ 0.0024` → ≈ 0.005%.
5. Dedup: `80,000 × 3,600 × 40 B = 11.5 GB` of keyed state, checkpointed every 60 s. That is the price of absorbing producer duplicates in the job instead of enabling the idempotent producer.
6. Sanity (not graded): exactly-once with 60 s checkpoints adds ≈ 30 s average visibility latency and negligible throughput overhead; the larger risks here are the slot and late data, not the delivery mode.

### 6.2 Defend exercises (`kind: 'defend'`; ids prefixed `mastery-19-stream-processing-`; `minWords` 80)

**D1: `exactly-once-billing` (difficulty `staff`), "Product wants exactly-once billing, end to end."** Prompt: "Usage flows gateways → Kafka → Flink → invoicing service (Postgres) → Stripe. The PM asks for 'exactly-once billing' and an engineer proposes turning on Kafka transactions everywhere. What do you actually guarantee, where, and how?" Rubric:
- *Name the boundary:* "Kafka/Flink EOS covers Kafka-in → state → Kafka-out; the invoicing DB write and the Stripe call are outside it" / mid: "turn on EOS" / red flag: "exactly-once delivery is impossible, so accept duplicates".
- *Per-hop mechanism:* "Idempotent producer at gateways (or event-id dedup); deterministic event-time windows; upsert sink keyed `(customer, window_start)` or transactional topic + `read_committed`; Stripe idempotency key per invoice line (M18)".
- *Cost:* "EOS latency ≈ checkpoint interval; transaction timeout vs restart time; dedup state size".
- *Verification:* "End-to-end count reconciliation (stream totals vs gateway logs) as the real guarantee (M20 owns the batch side)".
- *Choose:* "At-least-once + idempotent writes everywhere usually beats transactions; use transactions where the sink is Kafka".
Model answer: define "effectively-once per hop", list the mechanism at each hop, justify transactions only for Kafka-to-Kafka stages, and add reconciliation as the check.

**D2: `cdc-took-down-primary` (difficulty `core`), "Debezium took down the primary at 3 a.m."** Prompt: "The orders Postgres primary ran out of disk and stopped accepting writes. `pg_wal` was 480 GB. The Debezium connector had been failing on a schema change since 9 p.m. Diagnose, recover tonight, and prevent it." Rubric:
- *Mechanism:* "Inactive slot pins WAL from its restart LSN; default `max_slot_wal_keep_size = -1`" / mid: "WAL archiving failed" / red flag: "delete files from pg_wal".
- *Recover:* "Free disk safely: drop or advance the slot (accept re-snapshot) or add disk; restart writes; then re-create the slot and snapshot incrementally".
- *Prevent:* "Cap retention per slot, alerts on retained WAL / inactive slot / disk %, heartbeats for quiet DBs, drop slots with deleted connectors".
- *Design:* "Schema-change handling and a DLQ in the connector; keep Kafka between CDC and consumers".
- *Data impact:* "Changes during the gap arrive only as snapshot state: deletes and intermediate updates missing for consumers that need them".
Model answer: explain the slot, recover by sacrificing the slot (not WAL files), re-snapshot, then cap + alert + heartbeat, and state the data loss for downstream consumers.

**D3: `slow-sink-backpressure` (difficulty `staff`), "Month-end: the warehouse sink slows to 20% speed."** Prompt: "At month-end the warehouse sink accepts writes at a fifth of normal speed for 6 hours. The job reads usage from Kafka and customers directly from the Postgres slot via a CDC source. Walk through where the pressure goes and what you change." Rubric:
- *Trace backpressure:* "Sink → job operators → sources: usage becomes Kafka lag; the CDC source stops reading the slot → WAL retained on the primary" / mid: "add more Flink task managers" / red flag: "use an unbounded buffer in the job".
- *Bound it:* "Retention budget for Kafka lag (M05); WAL budget for the slot; checkpoint timeouts under backpressure (unaligned checkpoints as an option)".
- *Re-architect:* "Debezium → Kafka so backpressure stops at the log; decouple the warehouse with its own consumer/batch loader".
- *Capacity:* "Catch-up time = backlog ÷ spare capacity; size for month-end".
- *Don't shed billing:* "Billing events can't be dropped: queue and catch up; shed dashboards instead (M23 for shedding)".
Model answer: trace backpressure to the slot, put Kafka between CDC and the job, budget lag and catch-up, and decouple the slow sink.

### 6.3 Quick-check MCQ (`kind: 'mcq'`, id `mastery-19-stream-processing-stream-truths`, difficulty `warmup`)
**Prompt:** "Which statements are true?" Options:
- With Kafka transactions and Flink exactly-once enabled, a REST call made from a window operator happens exactly once per window. (Wrong: side effects outside Kafka are replayed after a restore.)
- An upsert sink keyed by `(customer, window_start)` makes crash replays harmless as long as window assignment is deterministic (event time). **(correct)** Explanation: the replay rewrites identical rows; processing-time windows break it.
- Raising allowed lateness delays the first (on-time) result of every window. (Wrong: the watermark sets the first result; lateness keeps state longer for corrections.)
- A compacted Kafka topic keeps delete tombstones forever, so a rebuild from offset 0 always sees deletes. (Wrong: tombstones are kept `delete.retention.ms`, 24 h by default.)
- By default Postgres lets an inactive logical replication slot retain unlimited WAL. **(correct)** Explanation: `max_slot_wal_keep_size` defaults to −1.
- Output of Flink's exactly-once Kafka sink becomes visible to `read_committed` consumers only when a checkpoint completes. **(correct)** Explanation: records are committed with the checkpoint, so visibility tracks the checkpoint interval.

---

## 7. Verified Reading Room

URLs below were fetched or located in this session (Dec 2026). None is in the Continuity Ledger. The first five are the required readings; supplementary sources follow.

1. **Confluent. "Exactly-Once Semantics Are Possible: Here's How Kafka Does It" (Neha Narkhede, Guozhang Wang et al., 30 Jun 2017; updated 2025).** https://www.confluent.io/blog/exactly-once-semantics-are-possible-heres-how-apache-kafka-does-it/ *(loaded)*
   *Takeaway:* Kafka got to exactly-once by layering three things: an idempotent producer (sequence numbers persisted in the replicated log, so retries and leader changes don't duplicate), transactions that atomically write to many partitions and commit consumer offsets, and `read_committed` consumers that skip aborted data. It worked because the guarantee is scoped to Kafka-in, state-in-Kafka, Kafka-out, which keeps the cost low (~3% producer overhead for 100 ms transactions, 15–30% for Kafka Streams at a 100 ms commit interval, ~0 at 30 s); RPCs and other side effects are explicitly outside it.
2. **Carbone, Fóra, Ewen, Haridi, Tzoumas. "Lightweight Asynchronous Snapshots for Distributed Dataflows" (arXiv 1506.08603, Jun 2015).** https://arxiv.org/abs/1506.08603 *(abstract loaded; PDF not read)*
   *Takeaway:* Asynchronous Barrier Snapshotting takes consistent snapshots without stopping the stream and, for acyclic dataflows, stores only operator state rather than in-flight records, which keeps snapshots small enough to take frequently. It became Flink's checkpointing and is why "restore state from the last checkpoint and replay the source from its recorded offsets" is cheap enough to be the default recovery path, and why everything emitted since the checkpoint is what gets duplicated or must be transactional.
3. **Akidau (Google). "Streaming 102: The world beyond batch" (O'Reilly Radar, 20 Jan 2016).** https://www.oreilly.com/radar/the-world-beyond-batch-streaming-102/ *(loaded)*
   *Takeaway:* Watermarks are estimates of event-time completeness: perfect ones are rarely possible, and heuristic ones are either too slow (delayed results) or too fast (late data), so watermarks alone can't give both low latency and correctness. The Dataflow/Beam answer is triggers (early, on-time, late firings), an allowed-lateness horizon that bounds how long window state is kept before late data is dropped, and accumulation modes (discarding, accumulating, retracting) that decide how downstream consumers combine corrections.
4. **Andreakis, Papapanagiotou (Netflix). "DBLog: A Watermark Based Change-Data-Capture Framework" (arXiv 2010.12597, Oct 2020).** https://arxiv.org/abs/2010.12597 *(abstract loaded; PDF not read)*
   *Takeaway:* DBLog captures a table's full state by interleaving chunked selects with transaction-log events, using watermarks in the log to reconcile them, so full-state capture can pause and resume, the log keeps flowing during the dump, and no table locks are taken. It worked because it removed the "snapshot first, then stream" phase that blocks CDC and locks tables, which is the failure Shopify later hit with Debezium's initial snapshots.
5. **Shopify. "Capturing Every Change From Shopify's Sharded Monolith" (John Martin, Adam Bellemare, 12 Mar 2021).** https://shopify.engineering/capturing-every-change-shopify-sharded-monolith *(loaded)*
   *Takeaway:* Query-based CDC (Longboat) missed hard deletes, intermediate states and rows whose `updated_at` didn't change, and could only poll hourly; log-based Debezium on 100+ MySQL shards (~150 connectors, ~65k records/s at BFCM, p99 under 10 s to Kafka) into compacted per-table topics fixed freshness and completeness. What still hurt: initial snapshots that took read locks and blocked binlog streaming, tight schema coupling to the monolith's data model, and oversized records that had to go to GCS behind a pointer.

Supplementary (loaded unless noted): Nowojski, Winters "An Overview of End-to-End Exactly-Once Processing in Apache Flink (with Apache Kafka, too!)" (28 Feb 2018): https://flink.apache.org/2018/02/28/an-overview-of-end-to-end-exactly-once-processing-in-apache-flink-with-apache-kafka-too/ · Morling "Mastering Postgres Replication Slots: Preventing WAL Bloat and Other Production Issues" (8 Jul 2025): https://morling.dev/blog/mastering-postgres-replication-slots · Flink Kafka connector docs (EXACTLY_ONCE caveats): https://nightlies.apache.org/flink/flink-docs-stable/docs/connectors/datastream/kafka/ · Kafka design docs (log compaction, transactions): https://kafka.apache.org/41/design/design/ · PostgreSQL "Replication" config (`max_slot_wal_keep_size`, `idle_replication_slot_timeout`): https://www.postgresql.org/docs/current/runtime-config-replication.html · Dataflow "Set the pipeline streaming mode": https://docs.cloud.google.com/dataflow/docs/guides/streaming-modes (search summary) · Pub/Sub "Exactly-once delivery": https://docs.cloud.google.com/pubsub/docs/exactly-once-delivery (search summary) · Kinesis "Handle duplicate records": https://docs.aws.amazon.com/streams/latest/dev/kinesis-record-processor-duplicates.html (search summary) · Event Hubs "Transactions in Apache Kafka for Azure Event Hubs": https://learn.microsoft.com/azure/event-hubs/apache-kafka-transactions (search summary).

Considered and not cited as required readings: Akidau et al. "The Dataflow Model" (VLDB 2015) and MillWheel (VLDB 2013) (not fetched; still free) · KIP-98 Exactly Once Delivery and Transactional Messaging (not fetched; still free) · Carbone et al. "State Management in Apache Flink" (VLDB 2017, not fetched) · Uber "Real-Time Exactly-Once Ad Event Processing with Apache Flink, Kafka, and Pinot" (reserved for M20) · AWS Database Blog "Resolving PostgreSQL replication lag with heartbeat tables" (search result only).

---

## 8. Builder notes and deliberate deviations

- Folder `src/chapters/mastery/19-stream-processing/`, registry entry `id: 'mastery-19-stream-processing'`, `book: 'mastery'`, `number: 19`, title `Stream Processing: Exactly-Once, CDC, Compaction`. Tabs (storageKey `mastery-19-stream-processing-tabs`): Core & Simulator · Cloud & AI Map · Design Doc Critique · Interview Drills · Real-World Blogs.
- Core & Simulator tab: the three-guarantee table from section 1 as a compact `<table>`, the three trade-offs as a short list, then Billing Stream Lab. Under the canvas, one `<Prose>` paragraph on log compaction (latest value per key, active segment, tombstone window) and stream-table joins (non-temporal join = price as of processing time; temporal join by event time fixes replays), since neither is a simulator control.
- Copy the shape of `ddia/06-replication` (`Simulator.tsx` with presets + Advanced `<details>` with four sub-headings). The built-in qps slider is relabelled via `unit: 'events/s'`.
- Deliberate deviation 1: steady-state expected rates plus one incident at t = 0; no time series. The lateness chart replaces a timeline.
- Deliberate deviation 2: lateness uses a two-class delay model (fast ≈ 1 s, slow exponential) and an average over the event's position in its window; real delay distributions are heavier-tailed. Event text says "≈".
- Deliberate deviation 3: EOS overhead is `0.02 s / C` capped at 30%, calibrated to Confluent's published figures; transaction-expiry loss is `λ·min(C, 2 s)` expected with `λ·C` "at risk". Both are indicative.
- Deliberate deviation 4: compaction, tombstones and stream-table joins are taught in prose, MCQ and the AI angle, not as controls (control budget). Hot keys, two-stage aggregation, batch reconciliation and replay are left to M20.
- Deliberate deviation 5: Kafka consumer lag is a single number; retention-cliff behaviour is referenced to M05, not modelled.
- Matrix cells marked *(unverified)* must be verified or removed before shipping: all Managed Service for Apache Flink, Azure Stream Analytics (beyond Event Hubs output), Spark, Datastream and DMS cells; Kafka idempotence default (3.0), LSO blocking `read_committed` readers, broker `transaction.max.timeout.ms` 15 min and Flink's 1 h sink default; Flink default checkpoint timeout; Debezium incremental-snapshot versions; Postgres disk-full behaviour. Constants `TXN_COST_S`, `G_COMMIT_S`, `SNAP_MBPS`, `DB_GB`, `PRICE`, `STATE_B`, `DEDUP_B` and all default rates are indicative.
- All ids and storage keys prefixed `mastery-19-stream-processing-`.
