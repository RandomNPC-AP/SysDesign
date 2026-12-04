# Spec: M05 · Logs, Queues & Kafka Fundamentals

- **Slug / chapter id:** `mastery-05-logs-and-queues` → `src/chapters/mastery/05-logs-and-queues/` (`index.tsx`, `sim.ts`, `data.tsx`, `Simulator.tsx`).
- **Type:** Primitive → pressured by `mastery-06-notification-system` (consumer groups, offsets, DLQs, priority lanes are reused there as given). Reuses `mastery-04-news-feed` (fan-out queue as a black box) by opening that box.
- **Synthesized sources:** DDIA 2nd Ed Ch 12 (message brokers vs log-based brokers, partitions and offsets, consumer lag, replay, retention as a bounded buffer) · Alex Xu SDI Vol 2 Ch 4 Distributed Message Queue (partitions, consumer groups, ISR, ack settings, delivery semantics) · Vitillo UDS Ch 23 Messaging (channels, poison messages, dead-letter queues, consumer lag) · Nygard Release It! 2nd Ed Ch 5 (Create Back Pressure, Decoupling Middleware).
- **3-Lens angle:** FAANG = partition counts, rebalance storms and ISR shrink are the incidents; Uber moved 1M to 12M msgs/s and hit partition-scaling and head-of-line blocking walls. Data/Infra = retention is the replay budget, consumer lag is the freshness SLO of every downstream table, and lag must be read as age and trend, not as a count. SaaS = SQS or Pub/Sub plus a DLQ is the default; Kafka's ops cost needs a replay, fan-out-to-many-groups or per-key-ordering requirement.
- **Overlap boundary (enforced):**
  - Leader/follower replication, failover, fencing and lost acknowledged writes are `ddia-05-replication`. This chapter shows only the *producer-visible* consequence (`acks`, ISR, `min.insync.replicas`, the loss window) and references B1 in one line. No failover-timeout or split-brain content.
  - "Adding partitions remaps `hash(key) % P` and breaks per-key ordering" is `mastery-01-partitioning`. One line in the executive brief plus one matrix note; not re-taught, not a flaw, not an exercise.
  - Hot-key skew is `mastery-01-partitioning`. The simulator's key-skew control only shows the *consumer-side* consequence (one consumer saturates while the group looks idle); no splitting or salting content.
  - Exactly-once semantics, Kafka transactions, idempotent-producer internals, log compaction, CDC and the outbox pattern are reserved for `mastery-17` / `mastery-19`. Here: at-most-once vs at-least-once via commit timing, and "make the consumer idempotent" as the only remedy discussed. `enable.idempotence` appears once in a matrix note.
  - Stampede, coalescing, TTL jitter (M03), fan-out lag and FIFO head-of-line blocking at the fan-out tier (M04) are used by reference only. Here head-of-line blocking is the *per-partition* poison-pill form.
  - RFC flaws must not be: retry storms with fixed delay (B2), mod-N, hot counter rows, timestamp keys, global indexes (M01), fixed failure-detector timeouts, node density, concurrent bootstraps (M02), TTL cliffs, delete races, load-bearing cache (M03), shared FIFO fan-out, hydrated timelines, offset pagination, unfollow filtering (M04), read-your-writes, LWW, unfenced failover (B1).
  - Readings must not be: GitHub 2018, Cloudflare 2020 Byzantine, Dynamo, Discord trillions, AWS retries, or any source in the Continuity Ledger. (The Cloudflare 2023 Kafka-consumer post used below is a different article.)
- **Primitives used:** `ArchitectureCanvas` (controlled mode, presets, Advanced drawer, `renderPanel` with two Recharts charts), `TradeoffMatrix` (with `category`), `DesignDocCritique`, `ExerciseCard` (`mcq` + `estimate` + 3× `defend`).
- **Honesty rule:** Every latency, throughput and recovery-time constant is **indicative**. Vendor limits marked *(verified Dec 2026)* were read from the vendor's docs in this session; limits marked *(unverified)* come from memory and must be checked before the matrix ships. The UI footnote must say "indicative; verify against current docs". The simulator is a closed-form steady-state model with a 600 s horizon; it is not a queueing simulation and ignores batching, compression, page cache and network effects.

---

## 1. The Mental Model (Executive Brief)

### Core problem
A **queue** and a **log** both decouple a producer from a consumer in time, but they make opposite promises:

| | Queue (SQS, RabbitMQ classic, Service Bus) | Log (Kafka, Kinesis, Event Hubs, Pulsar) |
|---|---|---|
| Unit of state | Per-message: in-flight, acked, deleted | Per-consumer-group **offset** into an append-only, retained sequence |
| After consumption | Message is gone | Message stays until retention expires; any group can re-read it |
| Ordering | None (standard) or per message-group (FIFO) | Total order **within a partition**, none across partitions |
| Parallelism limit | Number of consumers you run | **Number of partitions** (a partition has at most one consumer per group) |
| Failure handling per message | Visibility timeout, redelivery, `maxReceiveCount` → DLQ | None built in: the offset is a single high-water mark, so one bad message blocks everything behind it |
| Replay / new consumer | Not possible | Seek to offset or timestamp; bounded by retention |
| Backpressure | Queue depth grows; some brokers block publishers | Log absorbs everything until **retention deletes unread data** |

Everything interesting follows from three facts: **(1)** an offset is a single number, so commit timing decides at-most-once vs at-least-once; **(2)** parallelism is capped by partition count, and partition count is hard to change later; **(3)** the log is a bounded buffer, so consumer lag has a deadline.

### Why naive solutions fail at scale
1. **"Add consumers to catch up."** In a log, consumers beyond `P` sit idle, and with skewed keys one consumer owns the hot partition: the group looks 40% utilised while one consumer is at 300% and lag grows. Uber hit this with 1-second RPC handlers: serving 1,000 events/s needed a 1,000-partition topic.
2. **"Commit offsets automatically."** `enable.auto.commit` commits what `poll()` returned, not what you finished. Hand records to a thread pool and a crash loses everything that was in flight (silent at-most-once).
3. **"Retry until it works."** A message that can never succeed (bad schema, null field) blocks its partition forever, and a blocking retry loop that does not call `poll()` exceeds `max.poll.interval.ms`, evicts the consumer, and the poison message walks to the next consumer in the group. Cloudflare saw cascading restarts from a related stale-state bug.
4. **"`acks=all` means durable."** `acks=all` waits for the *in-sync* replicas. With `min.insync.replicas=1` (the default) and an ISR that has shrunk to the leader, it behaves like `acks=1`. Durability needs `acks=all` **and** `min.insync.replicas ≥ 2`, and you pay with write availability when the ISR shrinks.
5. **"Retention is a storage cost knob."** Retention is the replay budget and the lag deadline. If a consumer is down longer than retention, unread data is deleted and the consumer resets by `auto.offset.reset` to duplicates or to a silent gap (LinkedIn's offset-reset incidents).
6. **"Every rebalance is a short blip."** Eager rebalancing revokes *all* partitions from *all* consumers (stop-the-world). A crashed consumer costs `session.timeout.ms` of dead partitions before the rebalance even starts. A rolling deploy of C pods can trigger up to C rebalances.
7. **"Use Kafka because it's the standard."** For a 40-engineer SaaS with independent workers, SQS + DLQ has no partitions, no rebalances, no offsets, per-message retry and 0 brokers to patch. Kafka earns its cost only with replay, multi-group fan-out of the same stream, stream joins or strict per-key ordering at high volume.

(Reference only: changing partition count remaps `hash(key) % P` and breaks per-key ordering. See `mastery-01-partitioning`.)

### The 3 trade-offs interviewers actually probe
1. **Delivery semantics = commit timing.** *Mid-level:* "Kafka gives exactly-once." *Senior/Staff:* commit-before-process is at-most-once (loses up to a batch on crash), commit-after is at-least-once (duplicates up to a batch), so consumers must be idempotent (dedup key or conditional write); explains why offset commit and side effect cannot be atomic without a transaction (deferred to M19) and sizes the duplicate window from `max.poll.records`.
2. **Throughput and ordering vs failure isolation (partitions).** *Mid-level:* "more partitions, more throughput." *Senior/Staff:* partitions bound consumer parallelism and per-key order; too few caps scale and makes a poison pill stall `1/P` of the stream; too many raises per-broker partition count (recovery time, controller load, end-to-end latency, rebalance duration); cannot be reduced; picks `P` from `R × cost / target utilisation` plus 2–4× headroom, and knows that a queue or a consumer proxy removes the cap for per-message-latency-bound work (Uber).
3. **Durability vs availability (`acks`, ISR, `min.insync.replicas`) and retention vs cost.** *Mid-level:* "`acks=all`." *Senior/Staff:* walks the three-cell table (`acks=1`: loss window = follower lag; `acks=all, minISR=1`: same as `acks=1` once ISR=1; `acks=all, minISR=2`: zero loss but produce rejected with `NotEnoughReplicas` when ISR<2), states it as a CAP-style choice per topic, and prices retention as `bytes/s × RF × seconds` and as the maximum outage a consumer can survive.

---

## 2. Interactive Simulator Spec: "Log Lab"

One canvas: producers append to a **topic with P partitions** on a broker cluster (RF = 3); a **consumer group of C consumers** pulls, processes (`cost` ms per message, single-threaded per consumer) and commits offsets; failing messages go to a DLQ; processed results feed a downstream store whose freshness is the consumer lag. The user varies produce rate, partitions, consumers, per-message cost and key skew, then breaks things: kill a consumer (rebalance pause, duplicates), inject a poison message (partition stalls without a DLQ), shrink the ISR with `acks=1` (data-loss window) or push a slow batch past `max.poll.interval.ms` (eviction livelock). A **Log / Queue** switch in Advanced shows what changes when parallelism is no longer capped by partitions.

Fixed model assumptions (stated in the canvas description): steady state at a 600 s horizon starting from zero lag; one consumer thread per consumer processes one message at a time; partitions are assigned by count, not by load (as Kafka's assignors do); RF = 3; broker count B is a parameter; message keys are hashed to partitions.

### 2.1 Nodes

| id | label | kind | x | y | sublabel | failable |
|---|---|---|---|---|---|---|
| `producers` | Producers | client | 6 | 45 | `{R} msgs/s · acks={acks}` | no |
| `brokers` | Broker cluster | queue | 32 | 45 | `{B} brokers · ISR {isr}/3` | yes (click = leader of a partition set crashes) |
| `topic-log` | Partition logs | storage | 32 | 82 | `{P} partitions · {TB} TB` | no |
| `consumers` | Consumer group | service | 60 | 45 | `{C_live} consumers · {C_eff} active` | yes (click = one consumer crashes) |
| `dlq` | Dead-letter topic | queue | 60 | 85 | `{dlqCount} parked` | no |
| `downstream` | Downstream table | db | 90 | 45 | `freshness = lag age` | no |

`height = 400`. No `capacityQps` on nodes; `simulate` sets health and utilisation. No groups. Canvas `controls.partition` omitted (the ISR shrink is an Advanced control, not the generic partition toggle). In Queue mode the `brokers` sublabel reads `managed queue` and `topic-log` reads `no retention after ack`.

### 2.2 Edges

| id | from → to | async | label |
|---|---|---|---|
| `e-pb` | producers → brokers | no | `{R}/s · p99 {produceP99} ms` |
| `e-bl` | brokers → topic-log | no | `replicate ×3` |
| `e-bc` | brokers → consumers | no | `pull · lag {lagLabel}` |
| `e-cb` | consumers → brokers | yes | `commit {commitMode}` |
| `e-cd` | consumers → dlq | yes | `{dlqRate}/s` (idle if DLQ off or no poison) |
| `e-cs` | consumers → downstream | no | `{T}/s consumed` |

`e-bc` / `e-cb` are an opposite-direction pair (drawn side by side). Edge state: severed if either end is down; `idle` for `e-cd` when DLQ is off or there is no poison message; otherwise `active`. When `produceRejected` is true, `e-pb` is `severed` with label `NotEnoughReplicas`.

### 2.3 Controls (always visible: 5)

| # | Control | Type | Range / options | Default |
|---|---|---|---|---|
| 1 | Produce rate R | built-in `qps` slider, unit `msgs/s` | 100 – 100,000, step 100 | 5,000 |
| 2 | Partitions P | Slider, log steps | 1, 3, 6, 12, 24, 48, 96, 192, 1000 | 12 |
| 3 | Consumers C | Slider, log steps | 1, 2, 3, 6, 12, 24, 48, 96, 192, 1000 | 12 |
| 4 | Per-message cost | Slider, log steps, unit `ms` | 0.5, 1, 2, 5, 10, 50, 100, 500, 1000 | 5 |
| 5 | Key skew | Segmented | `Uniform` · `Zipf` · `One hot key` | Uniform |

Plus built-in click-to-fail on `brokers` and `consumers`. (Poison, acks, protocol and commit controls are in Advanced, driven by presets.)

### 2.4 Advanced drawer (`<details>`, collapsed; three sub-groups)

**Consumer group**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Model | Segmented | `Log (partitioned)` · `Queue (per-message)` | Log | Parallelism cap, skew, poison, replay |
| Rebalance protocol | Segmented | `Eager` · `Cooperative` | Eager | Rebalance pause |
| Offset commit | Segmented | `Before processing` · `After processing` · `Auto 5 s` | After processing | Duplicate / loss window |
| `session.timeout.ms` | Slider (s) | 10, 30, 45, 90 | 45 | Crash detection |
| `max.poll.records` | Slider, log steps | 10, 100, 500, 1000 | 500 | Batch time, dup window |
| `max.poll.interval.ms` | Slider (s) | 30, 60, 300, 600 | 300 | Eviction loop |
| Poison message | Toggle | off / on | off | Stall |
| Dead-letter topic | Toggle | off / on | off | Stall |
| Max in-place retries | Slider | 0, 3, 10, unlimited | unlimited | Stall, DLQ detour |

**Broker & durability**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| `acks` | Segmented | `0` · `1` · `all` | all | Loss window, latency |
| `min.insync.replicas` | Segmented | `1` · `2` · `3` | 1 | Reject vs accept |
| Replicas out of ISR | Slider | 0, 1, 2 | 0 | ISR size |
| Follower fetch lag | Slider (ms) | 5, 20, 100, 500 | 20 | Loss window |
| Brokers B | Slider, log steps | 3, 6, 12, 30, 60 | 6 | Partitions per broker, blast radius |

**Retention**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Retention | Slider (h) | 1, 6, 24, 72, 168, 720 | 168 | Cliff, storage, replay |
| Avg message size | Slider (KB) | 0.1, 1, 10, 100 | 1 | Storage |

### 2.5 State rules and math (pure, deterministic, bounded)

Closed-form, no randomness. `simulate = makeSimulate(params)` memoized on params. Every output goes through `finite()`.

**Constants (indicative)**
```
RF               = 3
HORIZON_S        = 600          // lag evaluated 10 min after start, from zero lag
Z_ZIPF           = 0.08         // hottest-key share, Zipf s=1 over ~100k keys (1/H_N ≈ 1/12.1)
Z_HOT            = 0.50         // "one hot key" share of all traffic
REBAL_BASE_S     = 3            // join + sync for a small group
REBAL_PER_MEMBER_S = 0.005      // × (C + P) added, clamp total ≤ 120 s
COORD_BATCH_QUEUE= 10           // SQS-style ReceiveMessage batch
LAG_TIMEOUT_S    = 30           // replica.lag.time.max.ms: when a lagging follower leaves the ISR
METADATA_S       = 5            // acks=0 producer notices a dead leader
BROKER_DETECT_S  = 9           // indicative leader-loss detection
ELECT_MS_PER_PART= 1            // leader election cost per leader partition
PART_SOFT_CAP    = 4000         // indicative soft cap, replicas per broker
LAG_MAX          = 1e9          // msgs; label ">1B (saturated)"
TIME_MAX_S       = 2_592_000    // 30 d; label ">30 d (saturated)"
UTIL_MAX         = 10           // 1000%; label ">1000%"
```

**Step 1: shares and assignment**
```
if model == log:
  C_live = max(C - (consumersFailed ? 1 : 0), 0)
  C_eff  = min(C_live, P)                       // idle consumers = C_live - C_eff
  h = P == 1 ? 1 : (skew == uniform ? 1/P : z + (1 - z)/P)    // hottest partition's share of R
  k = ceil(P / max(C_eff, 1))                   // partitions on the busiest consumer
  L_hot  = P == 1 ? R : R * (h + (k - 1) * (1 - h) / (P - 1))
  L_rest = C_eff > 1 ? max(R - L_hot, 0) / (C_eff - 1) : 0
else (queue):
  C_eff = C_live;  k = 1;  L_hot = L_rest = R / max(C_eff, 1)   // no partition cap, no skew
mu = 1000 / cost_ms                              // msgs/s one consumer can process
```
If `C_eff == 0` all consumers are down: `T = 0`, health `down`, event "no consumers: lag grows at R".

**Step 2: throughput, lag, age**
```
T_hot  = min(L_hot, mu);  T_rest = min(L_rest, mu)
T0     = T_hot + (C_eff - 1) * T_rest            // consumption before stalls/loops (0 if C_eff == 0)
batch_s = min(maxPollRecords, backlogBatch) * cost_ms / 1000   // assume backlog >= maxPollRecords when R - T0 > 0
loop   = model == log && (R - T0) > 0 && maxPollRecords * cost_ms / 1000 > maxPollInterval_s
// stalled poison (Step 3) lowers T0 further
T      = loop ? 0 : T0 - stalledShare
g      = max(R - T, 0)                           // group lag growth, msgs/s
lagMsgs = min(g * HORIZON_S, LAG_MAX)
// age growth per consumer: a = 1 - mu_eff / lambda_c  (oldest unread age / elapsed time), clamped [0, 1]
a_hot  = loop || stalled ? 1 : max(0, 1 - mu / max(L_hot, 1e-9))     // skip if L_hot == 0
a_rest = max(0, 1 - mu / max(L_rest, 1e-9));  a = max(a_hot, a_rest)  // a_hot only if hot consumer overloaded
ageH   = min(a * HORIZON_S, TIME_MAX_S)          // seconds the oldest unread message has waited at H
cliff_s = a > 0 ? min(retention_s / a, TIME_MAX_S) : Infinity-label "never"   // when unread data starts being deleted
utilHot = min(L_hot / mu, UTIL_MAX)
```
Displayed lag is the **age** first (`ageH` as `12 s`, `4.2 min`, `>30 d`), message count second. When `a == 0` show `0 s` and `cliff = never` (a string, never `Infinity`).

**Step 3: poison message (log model only)**
```
poison && !DLQ && retries == unlimited:
  the consumer owning the poison partition (taken as a typical "rest" consumer) blocks inside its retry loop:
  stalledShare = min(L_rest, mu); stalled partitions = k; a = 1 for that consumer
  walk_s = C_eff * maxPollInterval_s            // poison walks the group: each eviction hands it to the next consumer
  event: "evicted after max.poll.interval; poison moves to the next consumer; group fully stalled in ~walk"
poison && !DLQ && retries == r (finite): after r retries the consumer must still decide: with no DLQ it either skips (silent loss of 1 message) or crashes; model as skip + event "dropped 1 message silently".
poison && DLQ: detour = r * 1 s stall once (stalledShare = 0, lag blip = L_rest * r msgs), dlqRate = 1/s of poison, message parked.
  event: "per-key order broken: later messages for that key were processed before the DLQ'd one is replayed".
queue model: poison message is redelivered after the visibility timeout; no head-of-line blocking; after maxReceiveCount (fixed 5) it moves to the DLQ if on, else cycles forever at 1 msg per timeout (negligible load, event "poison cycling").
```

**Step 4: consumer crash and rebalance (only when `consumers` node is failed)**
```
d_rb = min(REBAL_BASE_S + REBAL_PER_MEMBER_S * (C + P), 120)
s_f  = 1 / max(C_before, 1)                      // failed consumer's share of traffic (C_before = C)
pause_failed = sessionTimeout_s + d_rb           // its partitions are dead until the rebalance completes
pause_others = eager ? d_rb : 0                  // eager revokes everything; cooperative moves only the failed consumer's partitions
backlogAdded = R * s_f * pause_failed + R * (1 - s_f) * pause_others
spare        = C_eff * mu - R
catchup_s    = spare > 0 ? min(backlogAdded / spare, TIME_MAX_S) : TIME_MAX_S    // label "never (no headroom)" when spare <= 0
dupOrLoss    = commit == auto ? min(maxPollRecords, L_rest * 5) : maxPollRecords   // queue model: 10
// before-processing: up to dupOrLoss messages LOST; after-processing / auto: up to dupOrLoss DUPLICATES
```
Cooperative still pays `sessionTimeout` for the dead consumer (heartbeat detection) and a second short rebalance; static membership (`group.instance.id`) is a note, not a control.

**Step 5: producer durability (`acks`, ISR, loss window)**
```
isr = max(RF - replicasOutOfIsr, 1)
rejected = acks == 'all' && isr < minIsr                   // NotEnoughReplicas: write availability lost, no data lost
accepted = !rejected
leaderCrash = brokers node failed                           // one broker's leaders die (1/B of traffic)
exposure = acks == '0' ? followerLag_s + METADATA_S
         : acks == '1' ? (isr >= 2 ? followerLag_s : LAG_TIMEOUT_S)
         : (isr >= 2 ? 0 : (minIsr == 1 ? LAG_TIMEOUT_S : 0))    // acks=all, ISR=1, minISR=1 degrades to acks=1
atRiskMsgs = leaderCrash && accepted ? min((R / B) * exposure, LAG_MAX) : 0
produceP99 = acks == '0' ? 2 : acks == '1' ? 6 : (isr >= 2 ? 18 : 8)          // ms, indicative; + follower lag for 'all'
unavailable_s = leaderCrash ? BROKER_DETECT_S + (P / B) * ELECT_MS_PER_PART / 1000 : 0    // partitions led by the dead broker
partsPerBroker = P * RF / B
```
Queue model: `acks` / ISR / `min.insync.replicas` controls are disabled with text `managed (multi-AZ)`; `atRiskMsgs = 0`.

**Step 6: retention, storage, replay**
```
retention_s = retentionH * 3600
storageTB   = R * msgKB * 1024 * RF * retention_s / 1e12      // clamp 1e6; queue model: R * msgKB*1024 * min(a * H, 14 d)/1e12 (only unacked data)
replay_s    = model == log ? (spare > 0 ? min(R * retention_s / spare, TIME_MAX_S) : TIME_MAX_S) : n/a   // re-reading the whole retained window with all spare capacity
```
Queue model: replay is `not possible (consumed = deleted)`.

**Bounds at slider extremes.** `R=100, C=1000, P=1`: `C_eff=1`, `L_rest=0` (guarded division), no NaN. `cost=1000 ms, R=100000, C=1`: `mu=1`, `a≈1`, `lag = 1e9` clamp, `cliff = retention`. `cost=0.5 ms, P=1000`: `partsPerBroker = 500` fine. `retention=720 h, R=100000, msgKB=100`: `storageTB` ≈ 1.6e6 → clamp 1e6, label `>1,000,000 TB`. All divisions guard denominators with `max(·, 1e-9)`; times use `TIME_MAX_S`.

### 2.6 Metrics row (`CanvasMetric[]`, ≤ 8)

| Label | Value | Tone |
|---|---|---|
| Consumed / produced | `{T} / {R} msgs/s` | ok if `g==0`, warn if `T ≥ 0.5R`, bad otherwise |
| Lag (oldest unread) | `{ageH}` + `({lagMsgs} msgs)` | ok `<10 s`, warn `<5 min`, bad otherwise |
| Retention cliff | `{cliff_s}` or `never` | bad if `< 24 h`, warn if `< 7 d`, ok otherwise |
| Busiest consumer | `{utilHot}%` + `{C_eff} of {C_live} active` | ok `<70%`, warn `<100%`, bad `≥100%` |
| Last rebalance | `{pause} s paused · {backlogAdded} msgs · catch-up {catchup}` or `none` | warn / bad when eager and `C ≥ 50` |
| Duplicates / loss window | `≤{dupOrLoss} dup` or `≤{dupOrLoss} lost` by commit mode | warn (dup), bad (loss) |
| At risk if leader dies | `{atRiskMsgs} msgs` or `0` / `writes rejected` | ok / bad |
| Replay full window | `{replay_s}` + `{storageTB} TB` | neutral; warn if `> retention/2` |

Tooltips (`hint`) state the formula in one line.

### 2.7 `renderPanel`
Two small Recharts line charts, 600 s on the x-axis, 60 points, generated from the closed forms:
1. **Lag age (s) over time** for the busiest consumer: `age(t) = a * t` capped at `retention_s`; a dashed `ReferenceLine` at retention (if within the 600 s window; otherwise a text note `cliff in {cliff_s}`). Cooperative vs eager is not charted.
2. **Consumers vs partitions:** a bar per consumer (up to 48 bars, `+N more` label) showing load vs `mu` (reference line at 100%), idle consumers drawn at 0 and labelled `idle: C > P`. This is the picture that makes "add consumers" fail visibly.

### 2.8 Events (each failure explains why)
Emit exactly the ones that apply:
- `C > P` (log): `{C - P} consumers idle: a partition has at most one consumer per group. Add partitions or switch to a per-message queue.`
- `utilHot ≥ 100%` and `C_eff` utilisation mean `< 70%`: `Hot partition: one consumer is at {utilHot}% while the group averages {meanUtil}%. Average utilisation hides the skew; alert on max per-partition lag.`
- `g > 0`: `Consumption {T}/s < production {R}/s: lag grows {g}/s. Unread data is deleted in {cliff}. Past that point a consumer resets by auto.offset.reset to duplicates or a gap.`
- `loop`: `Batch of {maxPollRecords} × {cost} ms = {batch_s} s exceeds max.poll.interval ({maxPollInterval_s} s): consumers are evicted before committing, the batch is redelivered, and throughput is 0. Lower max.poll.records or raise the interval.`
- poison stall: `Poison message on a partition: the consumer retries in place and never polls, so it is evicted after {maxPollInterval_s} s and the message moves to the next consumer. The group is fully stalled in ~{walk}. A dead-letter topic or a retry cap breaks the chain.`
- poison with DLQ: `Poison parked after {r} retries; the key's later messages overtook it (per-key order broken).`
- consumer crash: `Consumer crashed: its partitions are dead for {sessionTimeout} s (heartbeat detection) + {d_rb} s rebalance. {eagerNote}` where `eagerNote` is `Eager protocol revoked all {P} partitions for {d_rb} s` or `Cooperative: other consumers kept processing`.
- commit mode: `before`: `Committed before processing: up to {dupOrLoss} messages are lost on crash (at-most-once).` `after`/`auto`: `Up to {dupOrLoss} messages are redelivered on crash (at-least-once): the consumer must be idempotent.`
- `rejected`: `acks=all with ISR {isr} < min.insync.replicas {minIsr}: producers get NotEnoughReplicas. Writes stop; no data is lost. This is the durability-over-availability choice.`
- `atRiskMsgs > 0`: `{R/B} msgs/s were led by the dead broker. Acked but not replicated for {exposure} s: up to {atRiskMsgs} acknowledged messages vanish. (Leader election itself: see ddia-05-replication.)` Variant for `acks=all, minISR=1, ISR=1`: `acks=all degraded to acks=1 because the ISR shrank to the leader and min.insync.replicas=1 allowed it.`
- `partsPerBroker > PART_SOFT_CAP`: `{partsPerBroker} partition replicas per broker: recovery and controller work scale with partition count (indicative soft cap {PART_SOFT_CAP}).`
- `storageTB` large / `replay_s` large: `Replaying the retained window takes {replay} with all spare capacity; retention is also your outage budget.`
- Queue mode: `Queue: consumers scale past P, no skew, no head-of-line blocking; you gave up per-key ordering, replay and multi-group fan-out.`

### 2.9 Failure presets (buttons above the canvas; each sets canvas state + params, resets all else to defaults)

| Preset (name) | Real incident / trap | Settings | What the user sees |
|---|---|---|---|
| **1-second RPC handler** | Uber 2021: 1 s handlers need 1,000 partitions for 1,000 events/s | R 1,000 · P 12 · C 12 · cost 1000 ms · Uniform · Log | Capacity 12 msgs/s vs 1,000 produced; lag age → 0.99 × elapsed; retention cliff ≈ 7 d. Switch Model to Queue and set C 1000: stable. |
| **Poison pill walks the group** | Interview trap: "retry forever" + no DLQ | R 5,000 · P 12 · C 6 · cost 1 ms · Poison on · DLQ off · retries unlimited · interval 60 s | One consumer stalls (2 of 12 partitions), `a=1`, group fully stalled in `6 × 60 s`. Turn DLQ on: stall disappears, order-broken event appears. |
| **Max-poll eviction livelock** | Cloudflare 2023 / common Kafka outage: slow batch > `max.poll.interval.ms`, consumers kicked, batch redelivered | R 2,000 · P 12 · C 12 · cost 500 ms · `max.poll.records` 1000 · interval 300 s · Eager | Batch = 500 s > 300 s with backlog: T = 0, lag age = elapsed. Lower `max.poll.records` to 100: recovers. |
| **acks=1 + shrunken ISR + leader loss** | LinkedIn-style silent loss; "we set acks=all" trap | R 60,000 · B 6 · acks `all` · minISR 1 · out-of-ISR 2 · `brokers` failed | `acks=all` with ISR=1 and minISR=1: `atRisk = 10,000/s × 30 s = 300,000` acked messages. Set minISR 2: writes rejected, 0 lost. |

Reset (built-in) calls `onReset` to restore defaults. Presets display a one-line caption of the incident under the buttons.

---

## 3. Cloud & Open-Source Deep Comparison (`<TradeoffMatrix />`)

`category` values: `Queue`, `Log`. Providers: `aws`, `azure`, `gcp`, `oss`. Limits marked *(verified Dec 2026)* were read from vendor docs in this session. All others are *(unverified)* and must be confirmed (or deleted from the matrix) before shipping. Prices are deliberately omitted from cells (they change and depend on volume); notes carry structural cost gotchas only.

### 3.1 Criteria

| key | label | kind | unit | higherIsBetter | description |
|---|---|---|---|---|---|
| `model` | Model | text | | | Queue (per-message) or log (offset) |
| `ordering` | Ordering | text | | | Scope of order guarantee |
| `parallelism` | Parallelism cap | text | | | What limits concurrent consumers in one group |
| `retention` | Max retention | text | | | Longest time unread/replayable data is kept |
| `maxMsg` | Max message | text | | | Per-message size limit |
| `replay` | Replay | boolean | | | Can a group re-read already-consumed data |
| `dlq` | Native DLQ | boolean | | | Broker-managed dead-letter routing |
| `ops` | Ops ease | rating | | true | 5 = nothing to operate, 1 = you own brokers, rebalances and upgrades |
| `latency` | Typical p99 publish→deliver | number | ms | false | Indicative, same-region, small messages |

### 3.2 Options (values; `notes` in 3.3)

| id | name | provider | category | model | ordering | parallelism | retention | maxMsg | replay | dlq | ops | latency |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| `sqs-std` | SQS Standard | aws | Queue | Queue | Best effort | Consumers (unbounded) | 14 d *(unverified)* | 1 MiB *(unverified; was 256 KiB until 2025)* | false | true | 5 | 50 |
| `sqs-fifo` | SQS FIFO | aws | Queue | Queue | Per message-group ID | One in-flight consumer per group ID | 14 d *(unverified)* | 1 MiB *(unverified)* | false | true | 5 | 80 |
| `kinesis` | Kinesis Data Streams | aws | Log | Log (shards) | Per shard | Shards: 1 MB/s or 1,000 rec/s write, 2 MB/s read per shard *(verified)* | 24 h to 365 d *(verified)* | 10 MiB *(verified)* | true | false | 4 | 70 |
| `msk` | Amazon MSK (Provisioned / Express) | aws | Log | Log | Per partition | Partitions; Express: 1,000 to 20,000 recommended partitions per broker by size *(verified)* | Unlimited (tiered storage) *(unverified)* | 1 MiB default, configurable | true | false | 3 | 15 |
| `sb` | Azure Service Bus | azure | Queue | Queue | FIFO with sessions | Consumers; one per session | Until TTL (default very large) *(unverified)* | 256 KB std / 100 MB premium *(unverified)* | false | true | 5 | 40 |
| `eh` | Azure Event Hubs | azure | Log | Log | Per partition | Partitions: 32 Standard, 100 Premium, 1,024 Dedicated per hub *(verified)* | 7 d Std, 90 d Premium/Dedicated *(verified)* | 1 MB Std/Premium, 20 MB Dedicated *(verified)* | true | false | 4 | 30 |
| `pubsub` | Google Pub/Sub | gcp | Queue | Queue + replay | Per ordering key (1 MBps per key *(verified)*) | Subscribers (unbounded); ordering key serialises | 7 d subscription default, topic retention up to 31 d *(verified)* | 10 MB *(verified)* | true | true | 5 | 60 |
| `kafka` | Apache Kafka (self-managed) | oss | Log | Log | Per partition | Partitions | Unlimited (disk or tiered) | 1 MB default | true | false | 1 | 10 |
| `rabbit` | RabbitMQ (quorum queues / streams) | oss | Queue | Queue (streams = log) | Per queue | Consumers; stream partitions for super streams | Until consumed (queues); size/age (streams) | 128 MiB default max *(unverified)* | false | true | 2 | 5 |
| `pulsar` | Apache Pulsar | oss | Log | Log + queue subscriptions | Per partition / per key (Key_Shared) | Partitions for Failover/Exclusive; unbounded for Shared | Unlimited (BookKeeper + tiered) | 5 MB default *(unverified)* | true | true | 1 | 15 |
| `redpanda` | Redpanda | oss | Log | Log (Kafka API) | Per partition | Partitions | Unlimited (tiered) | 1 MB default | true | false | 2 | 8 |

Latency cells are indicative orders of magnitude for same-region, small messages and may be changed to `null` if the builder prefers not to show unverifiable numbers. Order is preserved: SQS ≈ tens of ms, Kafka-class ≈ single-digit to low tens of ms.

### 3.3 Notes (expandable per row; render all)

- **SQS Standard:** At-least-once with occasional duplicates. The **visibility timeout** (default 30 s) is the trap: if a handler runs longer, the message reappears and runs twice; set it above p99 handler time or extend it with heartbeats. Redrive policy `maxReceiveCount` moves poison messages to a DLQ (set the DLQ's retention *longer* than the source queue's, because the original enqueue timestamp is kept). Long polling (up to 20 s) cuts empty receives. No replay: consumed = deleted. Scales with consumers, so none of Kafka's partition cap or rebalances.
- **SQS FIFO:** Ordering is per **message-group ID**; a poison message blocks its group until it hits `maxReceiveCount`, which is head-of-line blocking at group granularity. One hot group ID caps throughput like a hot partition. Deduplication window is 5 minutes. Throughput limits depend on high-throughput mode *(unverified: check current quota table; the quotas page returned no table in this session)*.
- **Kinesis Data Streams:** Per-shard write 1 MB/s or 1,000 records/s; read 2 MB/s shared by all consumers of the shard unless enhanced fan-out (dedicated 2 MB/s per consumer, extra cost); `GetRecords` is limited to 5 calls/s per shard, so polling consumers must not be sub-200 ms *(all verified)*. Retention 24 h to 365 d *(verified)*, so unlike Kafka the retention extension costs money per GB-hour. Hot shard = throttling (`ProvisionedThroughputExceededException`), the same hot-key problem as M01.
- **Amazon MSK:** Kafka API, you still own partition counts, consumer lag and rebalances; AWS owns brokers and patching. Standard: 90 brokers per account and 30 (ZooKeeper) or 60 (KRaft) per cluster *(verified)*. Express brokers publish per-size partition guidance: `express.m7g.large` recommended 1,000 / max 1,500; `express.m7g.4xlarge` 6,000 / 8,000; `express.m7g.16xlarge` 20,000 / 32,000 *(verified)*. Cross-AZ replication traffic is not billed to you inside MSK but cross-AZ *consumer* reads are, unless you enable follower fetching (rack-aware) *(unverified: confirm billing)*.
- **Azure Service Bus:** Queue with built-in DLQ sub-queue, `MaxDeliveryCount` (default 10) and **lock duration** (default 1 min; the visibility-timeout equivalent). Sessions give per-session FIFO and exclusive consumer. Use for transactional business messaging, not for 100k msgs/s streams *(unverified limits)*.
- **Azure Event Hubs:** Kafka-protocol endpoint, but a subset: no broker-side features such as transactions/compaction on lower tiers *(unverified)*. Partitions per hub: Basic/Standard 32, Premium 100, Dedicated 1,024; retention 1 d Basic, 7 d Standard, 90 d Premium/Dedicated; Standard/Premium event size 1 MB, Dedicated 20 MB; consumer groups per hub: Basic 1, Standard 20, Premium 100, Dedicated 1,000 *(all verified, quotas page updated 2026-02-05)*. A Standard TU is 1 MB/s or 1,000 events/s ingress and 2 MB/s egress *(verified)*, so throughput is bought in TUs, not just partitions. Standard partition count is fixed at creation *(unverified: confirm per-tier)*.
- **Google Pub/Sub:** Per-message ack (queue semantics) *plus* seek-to-timestamp replay and topic retention up to 31 d *(verified)*; subscription retention defaults to 7 d. Ordering keys limit publisher throughput to **1 MBps per ordering key** *(verified)*: ordering is a hot-key cap again. Dead-letter topic with `max_delivery_attempts` (5 to 100, default 5 *(unverified)*); ack deadline extendable *(unverified max)*. Message size 10 MB *(verified)*. No partitions to size, which is the point: it trades Kafka's control for no rebalances.
- **Apache Kafka:** 4.0 defaults, verified: `acks=all`, `enable.idempotence=true`, `min.insync.replicas=1`, `session.timeout.ms=45000`, `max.poll.interval.ms=300000`, `max.poll.records=500`, `unclean.leader.election.enable=false`, `retention.ms` = 7 d, and the KIP-848 consumer rebalance protocol is GA in 4.0 but must be enabled with `group.protocol=consumer` (classic remains the default). Note `min.insync.replicas=1` default: `acks=all` alone is not durability. Changing partition count remaps keys (M01). Cooperative rebalancing (KIP-429) needs `CooperativeStickyAssignor`; `RangeAssignor` and `RoundRobinAssignor` are eager-only.
- **RabbitMQ:** Quorum queues (Raft) replace mirrored classic queues for HA; streams give a Kafka-like log on the same broker. Built-in **credit-based flow control** blocks fast publishers when queues back up, so back pressure reaches the producer (Release It!), unlike a Kafka log that absorbs until retention. Consumer **prefetch** is the throughput/fairness knob: a large prefetch lets one slow consumer hoard messages. Unbounded queue growth is the failure mode; set `max-length` or TTL and a dead-letter exchange.
- **Apache Pulsar:** Storage (BookKeeper) is separate from brokers, so adding brokers does not rebalance data; subscription types decide semantics: `Exclusive`/`Failover` behave like a Kafka partition consumer, `Shared` behaves like a queue (consumers can exceed partitions, no per-key order), `Key_Shared` gives per-key order with more consumers than partitions. Built-in retry letter topic and DLQ per subscription. Cost is operating two systems (brokers and bookies).
- **Redpanda:** Kafka-API-compatible, single binary (no JVM or ZooKeeper), thread-per-core; same partition, offset and consumer-group model, so every lesson here carries over. Licence is source-available (BSL) for the core, which matters for a build-vs-buy decision *(unverified: check current licence terms)*.

Footnote: `Indicative; verify against current vendor docs. "Verified Dec 2026" means read from the vendor's documentation on the build date; unmarked cells need a check.`

---

## 4. AI-Systems Angle (concise; render in the Cloud & AI tab)

- **Inference request queues:** An LLM gateway with a batch lane and a real-time lane is a priority-queue problem (see M06). Queue depth (not CPU) is the autoscaling signal, because a GPU worker at 100% is normal and a growing queue is the symptom. Lag *age* is time-in-queue, which adds directly to time-to-first-token.
- **Visibility timeouts vs long agent runs:** An agent task that runs 8 minutes on a queue with a 30 s visibility timeout is delivered to a second worker and executes its tool calls twice (double emails, double charges). The fix is heartbeat extension plus idempotency keys on every tool call, the same at-least-once rule as consumer offsets.
- **Embedding / indexing pipelines:** Documents flow log → chunk → embed → vector store. A poison document (huge PDF, bad encoding) stalls its partition unless there is a DLQ; **retention is the re-embedding budget**: changing the embedding model means replaying the source log through the new model, so a 24 h retention makes the model change impossible without a full re-crawl.
- **Training and eval data feeds:** A data-loader's checkpoint stores per-partition offsets; resume-after-crash is exactly consumer offset commit, and duplicates in a training epoch are the at-least-once duplicates here. Eval pipelines replay a fixed log slice against candidate models, which needs seekable, retained, ordered data.
- **Token streaming and traces:** Per-session ordering matters (tokens, tool events, trace spans), so session id is the partition key; a "whale" session is the hot-key case from M01, and slow downstream trace storage appears as lag on the observability topic.

---

## 5. Flawed Design Doc Exercise

### 5.1 The RFC (≈300 words; render with `DesignDocCritique`, `storageKey: 'mastery-05-logs-and-queues-rfc'`)

```ts
doc: {
  title: 'RFC-218: Order Event Pipeline for Search and Fraud',
  author: 'Priya Raman, Marketplace Platform',
  status: 'In review',
  date: '2026-11-10',
  reviewers: ['Search Platform', 'Fraud Engineering', 'SRE'],
  sections: [
    { heading: 'Context', blocks: [{ type: 'p', content: [
      'Order changes must reach the search indexer and the fraud scorer within seconds. ',
      'Both services poll the orders database today, which adds read load and delay. ',
      'We will publish every order change to a Kafka topic, orders.v1, and each service will consume it in its own consumer group.'
    ]}]},
    { heading: 'Design', blocks: [{ type: 'p', content: [
      'The topic has 48 partitions keyed by order id, with replication factor three. ',
      { text: 'Producers set acks=all and keep the broker default min.insync.replicas, so an acknowledged order is always durable. ', flawId: 'acks-minisr' },
      'Messages are Avro with a schema registry, and the average event is about 1 KB. ',
      'Peak is estimated at 20,000 events per second across both groups.'
    ]}]},
    { heading: 'Consumers', blocks: [{ type: 'list', items: [
      [ { text: 'Each consumer polls up to 500 records, hands them to a worker pool for enrichment and indexing, and relies on enable.auto.commit with the default five-second interval. ', flawId: 'async-autocommit' } ],
      [ { text: 'When fraud scoring rejects a record as invalid, the consumer retries the same record every second until it succeeds. ', flawId: 'poison-retry' } ],
      [ 'Search runs 24 consumers and fraud runs 12, each in a Kubernetes deployment with a CPU-based autoscaler. ' ]
    ]}]},
    { heading: 'Retention and rollout', blocks: [{ type: 'p', content: [
      { text: 'Retention is set to 24 hours to control storage cost, and the search team will rebuild the index from the topic whenever the mapping changes. ', flawId: 'retention-replay' },
      'We will alert when consumer lag exceeds 10,000 records or when broker CPU stays above 80 percent. ',
      'Rollout starts with search in December, then fraud in January, behind a feature flag.'
    ]}]}
  ]
}
```
(Word count ≈ 300. The builder should keep the plain segments of similar length to the flaw segments so that no sentence stands out.)

### 5.2 Flaws and Staff-level review comments

| id | severity | category | location | Flaw |
|---|---|---|---|---|
| `acks-minisr` | critical | Durability | Design, "Producers set acks=all and keep the broker default min.insync.replicas…" | `acks=all` with `min.insync.replicas=1` is `acks=1` once the ISR shrinks to the leader |
| `async-autocommit` | critical | Delivery semantics | Consumers, bullet 1 | Auto-commit plus asynchronous worker pool: offsets are committed for records not yet processed, so a crash silently loses up to a batch; the pool also breaks per-key order |
| `poison-retry` | major | Failure isolation | Consumers, bullet 2 | Infinite blocking retry with no DLQ: one bad order stalls a partition, exceeds `max.poll.interval.ms` and walks across the group |
| `retention-replay` | major | Retention | Retention and rollout, sentence 1 | 24 h retention contradicts the plan to rebuild the search index from the topic, and caps the longest tolerable consumer outage |

**Comments (Staff reviewer; `fix` is the collapsible "Suggested fix"):**

1. **`acks-minisr`:** "`acks=all` means *all in-sync replicas*, and the ISR is allowed to be just the leader. With the default `min.insync.replicas=1`, if two followers fall behind (a slow disk, an AZ blip) the ISR becomes `{leader}` and the producer is acked after one copy. A leader crash then loses every acknowledged order from the last up-to-30 s (`replica.lag.time.max.ms`): at 20k events/s over 6 brokers that is roughly 3,300 orders/s × 30 s ≈ 100k lost orders, with no error anywhere. 'Always durable' is false." **Fix:** "Set `min.insync.replicas=2` with RF=3 and `acks=all` (keep `enable.idempotence`); accept that writes are rejected with `NotEnoughReplicas` if two replicas are lost, and make producers buffer or fail loudly. Decide per topic: orders choose durability over availability; clickstream may not. Alert on under-min-ISR partitions."
2. **`async-autocommit`:** "Auto-commit fires inside `poll()` and commits the offsets of records *returned*, not records *finished*. Handing the batch to a worker pool means up to 500 records per consumer (plus whatever is queued in the pool) are marked consumed while still in memory; a pod OOM or deploy loses them silently, which is at-most-once for an order pipeline. The pool also reorders events for the same order id, so 'cancelled' can be indexed before 'created'." **Fix:** "Disable auto-commit; commit after the batch is durably processed, per partition, only up to the highest contiguous completed offset (Uber's out-of-order commit tracker is the pattern). Use a pool keyed by partition or order id to preserve per-key order. The consumer then becomes at-least-once, so make index writes idempotent (upsert by order id and version) and size the duplicate window as `max.poll.records`."
3. **`poison-retry`:** "One malformed record (a schema-valid order with a null currency) will retry forever. The partition stops, `1/48` of orders stop reaching fraud, and because the loop never calls `poll()` the consumer exceeds `max.poll.interval.ms` (5 min default), is evicted, a rebalance pauses everyone, and the poison moves to the next consumer. In `48/12 = 4` partitions per consumer, the whole group can be down in `12 × 5 min` = an hour, while CPU-based autoscaling sees idle pods and *scales down*." **Fix:** "Bound retries (3 with backoff, off the poll thread or using `pause()`), then route the record to a dead-letter topic with the error and original coordinates, commit, and move on. Alert on DLQ rate and on *per-partition* lag age, not just total lag; document the replay-from-DLQ procedure and that DLQ'd records lose per-key order."
4. **`retention-replay`:** "The doc has two incompatible plans. Retention of 24 h cannot rebuild an index: a rebuild needs the *full history* of every live order, and even replaying one day is not free: 1.7B events/day at 20k/s, with 6k/s of spare consumer capacity, replays in ~3.3 days, longer than the 24 h retention that is simultaneously deleting the data being replayed. Also, 24 h is the longest outage the consumers can survive; past that, unread data is deleted and the consumer resets by `auto.offset.reset`. Storage savings: 20 MB/s × 3 × 86,400 s ≈ 5 TB per day versus ~36 TB for 7 days, a rounding error against an incident." **Fix:** "Set retention to ≥ 7 days and alert at lag age = 25% of retention. For full rebuilds, snapshot the orders database (or use a compacted topic / CDC, reserved for M19) and replay only the tail from the topic; budget replay time as `window ÷ (capacity − live rate)` and test it."

(Flaw numbers are indicative; recompute them in the review text if RFC inputs change.)

---

## 6. Interview Drills & Back-of-the-Envelope Calculator

### 6.1 Estimation exercise (`kind: 'estimate'`, id `mastery-05-logs-and-queues-capacity-sizing`, difficulty `core`)

**Prompt:** "An event pipeline carries a peak of 60,000 msgs/s of 1.2 KB each into a Kafka topic with replication factor 3. One consumer group processes each message in 8 ms on a single thread; you size consumers for 60% utilisation at peak. Retention is 72 hours. Brokers: 30, leaders spread evenly."

**Givens:** peak 60,000 msgs/s · 1.2 KB/msg · RF 3 · 8 ms/msg per consumer thread · 60% target utilisation · retention 72 h · 30 brokers · follower lag normally 50 ms, 30 s when the ISR has shrunk to the leader.

| Input id | Label | Unit | Answer | Tolerance | Hint |
|---|---|---|---|---|---|
| `consumers` | Minimum consumers (and partitions) at 60% utilisation | consumers | 800 | 1.3 | One consumer does 1000/8 = 125 msgs/s. At 60%: 75 msgs/s. 60,000 ÷ 75. |
| `storage` | Cluster storage for the retention window (all replicas) | TB | 56 | 1.3 | 60,000 × 1.2 KB = 72 MB/s; × 3 = 216 MB/s; × 72 × 3600 s. |
| `replay` | Time to replay the last 24 h of retained data with the 800 provisioned consumers, while live traffic continues | hours | 36 | 1.5 | Capacity at 100% = 800 × 125 = 100,000/s; spare = 100,000 − 60,000 = 40,000/s. Backlog = 60,000 × 86,400 = 5.18B. |
| `atrisk` | Acked messages at risk if one leader dies with `acks=1` and the ISR already shrunk to the leader | msgs | 60,000 | 1.5 | One broker leads 1/30 of traffic = 2,000 msgs/s × 30 s. |

**Solution (step-by-step check):**
1. Consumers: `per-consumer rate = 1000/8 = 125 msgs/s`; target `0.6 × 125 = 75`; `60,000 ÷ 75 = 800`. Partitions must be ≥ 800; with headroom round to 1,024 (2.5× not needed unless growth is expected). Each consumer owns ~1 partition, so **a poison pill stalls 1/800 of traffic**, and a crash pauses 800 partitions under eager.
2. Storage: `72 MB/s × 3 = 216 MB/s`; `× 259,200 s = 55.99M MB ≈ 56 TB`; provision at ≤ 70% disk fill: 80 TB, i.e. ~2.7 TB per broker across 30 brokers.
3. Replay: `capacity = 800 × 125 = 100,000/s`, `spare = 40,000/s`, `backlog = 60,000 × 86,400 = 5.18B`, `time = 129,600 s = 36 h`. Insight: replaying 1 day takes 1.5 days, and the live stream keeps appending, so **replay speed is spare capacity, not total capacity**. Mitigate with a temporary second consumer group (separate group, 2× the consumers) rather than rewinding the live one.
4. At risk: `60,000 ÷ 30 = 2,000 msgs/s` led by the dead broker × `30 s` = `60,000` acknowledged messages. With `min.insync.replicas=2`: 0 at risk, but produce is rejected while the ISR is below 2.

### 6.2 Defend exercises (`kind: 'defend'`; ids prefixed `mastery-05-logs-and-queues-`; `minWords` 80)

**D1: `dup-and-loss` (difficulty `core`), "Orders processed twice, and one lost."** Prompt: "Your consumer reads `order.created`, writes to Postgres, then commits the offset. Last week a deploy produced 400 duplicate shipments; a month ago a crash produced one order that never shipped. The same consumer, the same topic. Explain both from the commit protocol, and what you change." Rubric (criterion: Staff signal / mid-level contrast / red flag):
- *Commit order:* "Write-then-commit is at-least-once: crash between the two redelivers up to `max.poll.records`" / mid: "Kafka has exactly-once" / red flag: "just commit more often".
- *Lost order:* "Lost order implies a commit-before-process path somewhere: auto-commit with async handoff, or a commit in a `finally`/rebalance listener after a failed write" / mid: "a broker bug".
- *Idempotence:* "Make the write idempotent: unique constraint on `(order_id, event_version)` and upsert; the side-effect (shipment) keyed by the same id; dedup at the sink since the commit and the DB write cannot be atomic" / mid: "a Redis SET of processed ids with TTL" (breaks when TTL < redelivery gap).
- *Boundary:* "Names Kafka transactions / outbox as the cross-system alternative and defers them, without claiming they remove duplicates at external side effects."
- *Observability:* "Metric for redeliveries (offset regressions) and DLQ rate."
Model answer: commit-after-write at-least-once, deploy without draining → rebalance → redelivery of the uncommitted batch; the lost order from an earlier path that committed before the write completed (auto-commit with a thread pool); fix: manual commit after contiguous completion, idempotent sink, graceful shutdown (`close()` commits and leaves the group; static membership for restarts), alert on duplicate-key conflicts.

**D2: `sqs-or-kafka` (difficulty `staff`), "SQS or Kafka for a 40-engineer SaaS?"** Prompt: "Your team (Postgres, ECS, no streaming experience) needs to run async jobs: send invoices, resize images, sync to CRM, ~300 msgs/s peak. A senior engineer proposes MSK 'so we can scale and replay'. Argue a position." Rubric:
- *Requirements first:* "Lists the properties that would force a log: replay, many independent consumers of the same stream, per-key ordering at volume, stream processing; finds none in the stated need" / mid: "Kafka scales better".
- *Ops cost:* "Counts partitions, rebalances, offset management, upgrades, lag alerting, schema management, on-call; 300 msgs/s is 1 broker's rounding error" / mid: "MSK is managed so it's easy".
- *Failure handling:* "SQS gives per-message retry, visibility timeout, `maxReceiveCount` DLQ; a Kafka consumer needs all of that built (retry topic, DLQ, blocking-retry pitfalls)".
- *Escape hatch:* "Define a trigger to revisit (second consumer needs the same events, need to replay, > N k msgs/s), and note the outbox/CDC publisher can add a log later (M19)".
- *Red flag:* "Resume-driven technology choice; FIFO queue for everything (per-group head-of-line blocking)".
Model answer: SQS standard + DLQ + idempotent handlers (job id), visibility timeout > p99 handler, alarm on `ApproximateAgeOfOldestMessage`; revisit when the analytics team needs the same events (then SNS fan-out to SQS queues first, a log only if replay is required).

**D3: `one-partition-lag` (difficulty `staff`), "3 a.m.: one partition at 4M lag, the other 47 at zero."** Prompt: "Pager: `orders-indexer` lag alarm. Group total lag is 4M, all of it on partition 31. CPU is low, the consumer owning 31 is up. Walk me through diagnosis, the safe fix, and how you prevent recurrence. What is the deadline?" Rubric:
- *Diagnose by shape:* "One partition, healthy consumer → head-of-line blocking (poison, slow external call, a stuck commit) or a hot key; differentiates by checking the consumer's current offset movement, thread dump, logs for the same exception, and per-key distribution of the lag" / mid: "restart the consumer".
- *Deadline:* "Computes the retention cliff: lag age vs retention, e.g. oldest unread = 5 h, retention 24 h, so ~19 h before data is deleted; decides urgency from it" / mid: no deadline.
- *Safe fix:* "Skipping the offset loses data: instead route the bad record to the DLQ (copy then seek past it), or hotfix the consumer; if hot key, temporarily add a dedicated consumer for partition 31 or move work off-thread; never reset to latest" / red flag: "reset the group offset".
- *Prevention:* "Per-partition lag-age alert (not total lag), DLQ with bounded retries, `max.poll.interval` coherent with batch time, a runbook for skip-with-DLQ, load-test with a poison record".
Model answer includes: check `committed` vs `log-end` and whether the committed offset moves; find the offending record via `kafka-console-consumer --partition 31 --offset <committed>`; copy it to the DLQ, `seek`/reset that group-partition to `committed+1`, record the loss-of-order for that key; extend retention on the topic temporarily if the cliff is near; follow-up change: bounded retry + DLQ.

### 6.3 Quick-check MCQ (`kind: 'mcq'`, id `mastery-05-logs-and-queues-acks-all`, difficulty `warmup`)
**Prompt:** "RF=3, `acks=all`, `min.insync.replicas=1`. Two followers fall out of the ISR and the leader then crashes. Which statements are true?" Options:
- Messages acknowledged while the ISR was `{leader}` can be lost. **(correct)** Explanation: with minISR=1, `acks=all` only waited for the leader.
- The producer received `NotEnoughReplicasException` during the shrink. (Wrong: that requires `min.insync.replicas ≥ 2`.)
- Setting `min.insync.replicas=2` would have made the ISR shrink impossible. (Wrong: it makes producers fail instead; the ISR still shrinks.) 
- With `min.insync.replicas=2` those writes would be rejected rather than silently at risk. **(correct)**

---

## 7. Verified Reading Room

URLs below were fetched in this session (Dec 2026) and loaded, unless marked. None is in the Continuity Ledger. The first four are the required readings; the fifth is supplementary.

1. **Kreps, Narkhede, Rao. "Kafka: a Distributed Messaging System for Log Processing" (NetDB 2011).** https://people.csail.mit.edu/matei/courses/2015/6.S897/readings/kafka.pdf *(URL returned HTTP 200 as a PDF; text could not be machine-extracted in this session. Alternative copy found by search: https://classpages.cselabs.umn.edu/Spring-2018/csci8980/Papers/PublishSubscribe/Kafka.pdf. The takeaway below is from the paper as generally known; re-read before relying on specifics.)*
   *Takeaway:* The design worked because it gave up per-message broker state: a partition is an append-only file, consumers pull and own their offset, and order exists only within a partition, which is what makes the broker cheap and consumers rewindable. It also fixed the two things the chapter's incidents grow from: parallelism equals partitions, and retention is time-bounded, so a slow consumer has a deadline.
2. **Chu, Teo, Zhang (Uber). "Enabling Seamless Kafka Async Queuing with Consumer Proxy" (Aug 31, 2021).** https://www.uber.com/en-US/blog/kafka-async-queuing-with-consumer-proxy/ *(loaded)*
   *Takeaway:* Uber grew Kafka pub-sub from 1M to 12M msgs/s and hit partition scalability (a 1 s RPC handler needs 1,000 partitions for 1,000 events/s) and head-of-line blocking (a poison pill can take 10 minutes and stalls its partition). The Consumer Proxy fixes it by pushing messages over gRPC, tracking per-message acks and committing only the contiguous acknowledged range, with a DLQ topic for negative acks; it still admits duplicates on group rebalance and blocks if a poison pill is never acknowledged, so the tracker's limits are the new failure mode.
3. **Medda (Cloudflare). "Intelligent, automatic restarts for unhealthy Kafka consumers" (Jan 2023).** https://blog.cloudflare.com/intelligent-automatic-restarts-for-unhealthy-kafka-consumers/ *(loaded)*
   *Takeaway:* A connectivity-only liveness check left consumers "healthy" but idle, so they replaced it with a check that a consumer's committed offset is advancing (or equals the latest offset). The check then caused cascading restarts: after a rebalance a replica kept a stale offset for a reassigned partition, reported unhealthy, restarted and triggered another rebalance. The fix was to clear per-partition state on rebalance, a reminder that health signals must be partition-ownership-aware.
4. **KIP-429: Kafka Consumer Incremental Rebalance Protocol (Apache Kafka 2.4.0).** https://cwiki.apache.org/confluence/display/KAFKA/KIP-429:+Kafka+Consumer+Incremental+Rebalance+Protocol *(loaded; last part of the page was only summarised by the fetch tool)*
   *Takeaway:* Under the eager protocol every member joins with all partitions revoked, so one membership change stops the whole group. KIP-429 revokes only the partitions that must move (using consecutive rebalances and a sticky assignor, with `CooperativeStickyAssignor` as the supported option), at the cost of requiring a sticky assignor and a two-step rolling upgrade; KIP-848 (GA in Kafka 4.0, opt-in) later moves the protocol broker-side.
5. **Koshy (LinkedIn). "Kafkaesque Days at LinkedIn, Part 1" (May 24, 2016).** https://www.linkedin.com/blog/engineering/archive/kafkaesque-days-at-linkedin-part-1 *(loaded; the old `engineering.linkedin.com/blog/2016/05/...` URL 301-redirects here)*
   *Takeaway:* A bug in offset-cache loading returned a month-old offset that was still in range because a low-volume topic's segment never rolled, so consumers silently re-consumed old data; a second incident combined slow log compaction, a 17-minute offset-cache load and a tombstone race, leaving consumers with no valid checkpoint. It shows `auto.offset.reset` is a data-loss-or-duplicates decision, that consumer lag trends matter more than spikes, and that offsets are data stored in a log that can itself break.

Source considered and rejected: Kreps, "The Log" at `engineering.linkedin.com/distributed-systems/log-what-every-software-engineer-should-know-about-real-time-datas-unifying` returned 404 in this session; do not link it.

---

## 8. Builder notes and deliberate deviations

- Folder `src/chapters/mastery/05-logs-and-queues/`, registry entry `id: 'mastery-05-logs-and-queues'`, `book: 'mastery'`, `number: 5`, title `Logs, Queues & Kafka Fundamentals`. Tabs (storageKey `mastery-05-logs-and-queues-tabs`): Core & Simulator · Cloud & AI Map · Design Doc Critique · Interview Drills · Real-World Blogs.
- Core & Simulator tab: the queue-vs-log table (1) as a compact `<table>` or `TradeoffMatrix`-free Prose, the three trade-offs as a short list, then the Log Lab. Keep the executive brief under one screen; no wall of text.
- Copy the shape of `ddia/06-replication` (`Simulator.tsx` with presets + Advanced `<details>`). Sub-group the Advanced drawer with three small headings.
- The `Model: Queue` switch disables Log-only controls (`P`, skew, `acks`, ISR, rebalance protocol, retention) with `Slider.disabledText` such as `n/a (queue)` or `managed`.
- Chart 2 (per-consumer bars) is the key teaching picture; render up to 48 bars and aggregate the rest as `+N`.
- Deliberate deviation 1: the simulator is steady-state closed-form, not event-driven; transient effects (rebalance cascades, batch arrivals) are modelled with the formulas in 2.5 and described in events.
- Deliberate deviation 2: matrix cells marked *(unverified)* in 3.2/3.3 must be verified or removed before shipping; the SQS quota page returned no table in the verification pass.
- All ids and storage keys prefixed `mastery-05-logs-and-queues-`.
### Build deviations (recorded at build time, 2026-12-03)

- **Default per-message cost is 1 ms, not 5 ms.** At R 5,000 with 12 consumers, 5 ms gives 2,400 msgs/s of capacity, so the default state was already lagging. 1 ms gives 42% busiest-consumer utilisation.
- **"1-second RPC handler" also sets `max.poll.records` 10.** At the default 500, a 500 × 1 s batch exceeds the 300 s interval and the eviction loop masks the partition cap the preset is about.
- **"Max-poll eviction livelock" uses R 100, P 48, C 48, cost 500 ms** (spec: R 2,000, P 12, C 12). At the spec's values capacity is 24 msgs/s against 2,000, so lowering `max.poll.records` could not recover anything. At 96 msgs/s of capacity vs 100 produced, throughput goes 0 → 96/s and lag age drops from 600 s to ~24 s. R's slider minimum is 100.
- **"acks=1 + shrunken ISR" preset also sets P 192, C 192** so the consumers keep up with 60,000 msgs/s and the only red metric is the loss window. The preset is titled "acks=all, ISR shrunk, leader lost" because it uses `acks=all`, as the spec's settings do.
- **Poison + DLQ + unlimited retries:** unlimited retries never reach a DLQ, so 3 retries are assumed and the event says so.
- **"At risk if leader dies" shows the potential exposure** (R / B × exposure window) even when no broker is crashed; the event fires only after the crash. This lets the metric show 300,000 and "writes rejected" while the user adjusts acks and ISR.
- **Queue model assumes a 14 d maximum unread retention** for the cliff and storage metrics, a 30 s visibility timeout, and no rebalance on consumer crash (other consumers keep pulling).
- **Crash event for a consumer that was already idle** is not special-cased (`s_f = 1 / C`).
- **Click-to-fail on Broker cluster / Consumer group** is built as specified. The canvas draws the whole node down and severs its edges even though only one broker or one consumer crashed; metrics and events model the single crash. The canvas description says so.
- **Extra events:** a broker-crash event when no data is at risk (unavailability only), and a queue-mode poison event.
- **Matrix cells re-verified Dec 2026:** SQS 1 MiB and 14 d; Service Bus Premium 100 MB is AMQP-only and defaults to 1 MB per entity; Pub/Sub DLQ attempts 5–100, default 5; RabbitMQ default max message is 16 MiB on 4.0+ (128 MiB before) and the maximum is 512 MiB; Pulsar 5 MB; Redpanda's community licence is now the "Redpanda Community Edition License" (older docs: BSL). The remaining cells marked *(unverified)* are rendered with "(unverified)" and were not checked.
- **Tabs `storageKey`** is `mastery-05-logs-and-queues-tabs` as the spec's builder notes say (other chapters use the bare chapter id). The Kreps NetDB paper and KIP-429 caveats are shown on their reading cards; "Kafkaesque Days" is the supplementary link.
