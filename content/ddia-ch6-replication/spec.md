# Spec: DDIA 2nd Ed, Ch 6, Replication (Single-Leader, Multi-Leader, Leaderless)

- **Slug:** `ddia-ch6-replication`
- **Proposed chapter id / folder:** `ddia-06-replication` → `src/chapters/ddia/06-replication/` (`index.tsx`, `canvas.ts`, `data.tsx`)
- **Overlap note:** The existing `ddia-05-replication` page already covers single-leader async lag, read-your-writes, monotonic reads, split brain and LWW on wall clocks. This chapter keeps single-leader only as the baseline and spends most of its depth on **multi-leader conflicts, leaderless quorums, tail latency of W-of-N, and geography**. The RFC flaws below are chosen so they don't repeat the 05 critique.
- **Primitives used:** `ArchitectureCanvas` (with extra controls, see §2.6), `TradeoffMatrix`, `DesignDocCritique`, `ExerciseCard` (`estimate` + 3× `defend`).
- **Honesty rule:** All latency, throughput and cost constants are **indicative**. Label them that way in the UI.

---

## 1. The Mental Model (Executive Brief)

### Core problem
Replication keeps a copy of the same data on several machines. Copying bytes is the easy part. The hard part is deciding **who is allowed to accept a write, when that write counts as durable, and what a reader is allowed to see** while copies disagree. Copies always disagree for some window, caused by network delay, apply queues, failed nodes or partitions. The three topologies are three answers to "who accepts writes":

| Topology | Who accepts writes | What you buy | What you pay |
|---|---|---|---|
| Single-leader | One node per partition | No write conflicts; simple ordering | Write latency for remote clients; failover window; lost tail of async writes |
| Multi-leader | One leader per region/device | Local write latency; region-independent write availability | Concurrent writes conflict, and every resolution strategy is either lossy or pushes merge logic into the app |
| Leaderless | Any W of N replicas | No failover at all; tunable latency and consistency per request | Quorums are not linearizable; repair is your job; tail latency is the W-th slowest replica |

The 2nd edition explicitly treats **offline-first clients and sync engines** (mobile apps, collaborative editors) as multi-leader replication where each device is a leader. That is why CRDTs and operational transforms sit in this chapter.

### Why naive solutions fail at scale
1. **"Just make it synchronous."** Synchronous replication to all followers makes availability the product of every replica's availability, and makes write p99 the max of N latencies. At N=3 with a 1% per-replica tail, about 3% of writes hit the tail. Cross-region sync adds a full RTT (70–150 ms) to every commit.
2. **"Async + automatic failover."** Failover promotes a follower that is missing the last `lag × write_rate` writes. Those writes are either lost or come back as conflicts when the old leader rejoins (GitHub 2018: 954 un-replicated writes on one cluster, 24h11m of degradation). Aggressive timeouts trigger false failovers during GC pauses or gray network failures (Cloudflare 2020).
3. **"Active-active with last-write-wins."** LWW is silent data loss by design. The conflict window equals replication lag, and lag balloons exactly when you need it least: during failover, partitions and hot-key bursts. Clock skew turns causally ordered writes into lost writes.
4. **"W + R > N, so we're strongly consistent."** This is false under sloppy quorums, concurrent writes, partially failed writes that are never rolled back, and reads that race with read repair. `LOCAL_QUORUM` only overlaps within one region.
5. **"Repair will catch up."** Read repair only fixes keys that get read. Without scheduled anti-entropy, cold keys drift, and tombstones older than the GC grace period resurrect deleted data.

### The 3 trade-offs interviewers actually probe
1. **Durability vs. write latency (and where the ack waits).** Sync vs. semi-sync vs. async; W in a quorum; which *failure domains* the acks span. Senior signal: "W=2 is meaningless if both acks can come from the same AZ. Ack placement matters more than ack count."
2. **Availability under partition vs. the guarantee you advertised.** Failover timeouts, fencing, sloppy quorums, multi-leader acceptance during partition. Senior signal: naming the *exact* guarantee lost (linearizability, read-your-writes, uniqueness invariants) and the blast radius in writes/second × seconds.
3. **Conflict semantics vs. application complexity.** LWW (lossy) vs. siblings/version vectors (app merges) vs. CRDTs (only for mergeable types) vs. *avoiding conflicts* via per-key home region. Senior signal: "Invariants like stock ≥ 0 or unique usernames can't be merged after the fact. They need a single owner or consensus."

---

## 2. Interactive Simulator Spec: "Topology Switchboard"

One canvas, five replicas across two regions. A **topology mode switch** re-labels the same nodes and swaps edges, so the user sees how the *same hardware and failures* behave under single-leader, multi-leader and leaderless replication.

### 2.1 Nodes (positions in % of canvas)

| id | label | kind | x | y | sublabel (mode-dependent) | failable |
|---|---|---|---|---|---|---|
| `cli-us` | US clients | client | 6 | 30 | `60% of traffic` | no |
| `cli-eu` | EU clients | client | 6 | 75 | `40% of traffic` | no |
| `co-us` | US coordinator | service | 26 | 30 | `api / coordinator` | yes |
| `co-eu` | EU coordinator | service | 26 | 75 | `api / coordinator` | yes |
| `r1` | r1 | db | 55 | 12 | SL: `LEADER us-east-1a` · ML: `LEADER (US) 1a` · LL: `replica 1a` | yes |
| `r2` | r2 | db | 72 | 28 | `us-east-1b` | yes |
| `r3` | r3 | db | 55 | 44 | `us-east-1c` | yes |
| `r4` | r4 | db | 55 | 70 | SL: `follower eu-west-1a` · ML: `LEADER (EU) 1a` · LL: `replica 1a` | yes |
| `r5` | r5 | db | 72 | 88 | `eu-west-1b` | yes |

Region boxes (decorative grouping labels, not nodes): "us-east-1" around r1–r3, "eu-west-1" around r4–r5. US holds 3 of 5 replicas, so **the US is the majority side of any region partition**. This asymmetry is deliberate.

### 2.2 Edges per mode

`cross-region` edges are the ones severed by the partition toggle.

| Mode | Edges |
|---|---|
| All modes | `cli-us→co-us`, `cli-eu→co-eu` |
| **Single-leader (SL)** | `co-us→r1` (writes), `co-eu→r1` (writes, **cross-region**), `co-us→r2` (reads), `co-eu→r4` (reads); replication async: `r1→r2`, `r1→r3`, `r1→r4` (**cross-region**), `r4→r5` (cascading) |
| **Multi-leader (ML)** | `co-us→r1`, `co-eu→r4` (writes+reads); intra-region async: `r1→r2`, `r1→r3`, `r4→r5`; inter-leader async: `r1→r4`, `r4→r1` (both **cross-region**, labelled with conflict rate) |
| **Leaderless (LL)** | `co-us→{r1,r2,r3}` local, `co-us→{r4,r5}` (**cross-region**); `co-eu→{r4,r5}` local, `co-eu→{r1,r2,r3}` (**cross-region**). Optional dashed `hint` edges appear when sloppy quorum stores hints. |

`partition.severs` = every edge marked cross-region in the active mode.

### 2.3 Controls

Built-in `ArchitectureCanvas` controls:
- **Total QPS** slider: 0–200,000, step 5,000, initial 60,000.
- **Node failure**: click any failable node.
- **Region partition** toggle: severs all cross-region edges.

Extra controls, rendered by the chapter above the canvas (see §2.6):

| Control | Type | Range / options | Default | Modes |
|---|---|---|---|---|
| Topology | segmented | SL / ML / LL | LL | all |
| Write fraction | slider | 5–80 % | 30 % | all |
| Cross-region RTT | slider | 20–250 ms | 75 ms | all |
| Hot-key share `h` | slider | 0–20 % of writes on one key | 1 % | ML, LL |
| Key space `K` | fixed | 1,000,000 keys | — | ML |
| Partition duration | slider | 5–600 s | 60 s | ML (heal math), SL |
| Failure-detection timeout `T_d` | slider | 1–60 s | 10 s | SL |
| Semi-sync follower (r2) | toggle | on/off | off | SL |
| Failover arbiter | segmented | Quorum (etcd/Raft, 3 voters US + 2 EU) / Naive per-region heartbeat | Quorum | SL |
| Conflict resolution | segmented | LWW / Siblings (version vectors) / CRDT counter | LWW | ML |
| Clock skew between regions `s` | slider | 0–500 ms | 20 ms | ML (LWW) |
| Sticky home region | toggle | on/off | on | ML |
| W | slider | 1–5 | 3 | LL |
| R | slider | 1–5 | 3 | LL |
| Quorum scope | segmented | Global (N=5) / Local (LOCAL_QUORUM per region) | Global | LL |
| Sloppy quorum + hinted handoff | toggle | on/off | off | LL |
| Slow replica (GC pause) | select | none / r1…r5 | none | LL |
| Anti-entropy repair | toggle | on/off | on | LL |

### 2.4 Constants (indicative, shown in a footnote)

```
LOCAL_RTT_MS        = 1.0     // coordinator → same-region replica, round trip
SERVICE_MS          = 1.0     // replica fsync + apply
TAIL_MEAN_MS        = 2.0     // exponential tail added per replica response
SLOW_TAIL_MEAN_MS   = 40.0    // tail mean for the "Slow replica"
APPLY_CAP_WPS       = 25_000  // writes/s a replica can apply before lag grows
ELECTION_MS         = 5_000   // time to elect + reconfigure after detection
DNS_CLIENT_STALE_S  = 60      // client-side cache of routing after failover
EU_SHARE            = 0.4     // fraction of traffic from EU
```

Derived each tick:
```
writes   = qps × writeFraction
reads    = qps − writes
writesUS = writes × 0.6 ; writesEU = writes × 0.4
LAG_CEILING_MS = 5000
lagApply(w) = w < APPLY_CAP_WPS ? min(LAG_CEILING_MS, 1/(APPLY_CAP_WPS − w) × 1000) : LAG_CEILING_MS   // ms, never ∞
saturated   = w ≥ APPLY_CAP_WPS or lagApply(w) ≥ LAG_CEILING_MS    // display ">5s (saturated)"
Δ (replication window) = RTT/2 + lagApply(writes)        // one-way propagation + apply queue
```

**Finite-values rule (refinement):** every value passed to a metric badge, edge label or Recharts series must be finite. Use `lagApply`'s ceiling instead of `∞`, guard divisions (zero writes, zero reachable replicas), and pass any non-finite result through a `finite()` guard that substitutes the ceiling or `0`, so `Infinity`/`NaN` can never render.

### 2.5 State rules, by mode

#### A. Single-leader
- **Write latency.** US: `p50 = LOCAL_RTT + SERVICE`. EU: `p50 = RTT + SERVICE`. If semi-sync is on, add the r2 ack: US `+ LOCAL_RTT`; EU unchanged order of magnitude.
- **Replication lag** to r4/r5: `Δ`; to r2/r3: `LOCAL_RTT/2 + lagApply`.
- **Leader r1 killed:**
  - `Write unavailability window = T_d + ELECTION_MS` (show as metric "Write outage ≈ X s", tone bad).
  - `Lost acknowledged writes = semiSync && r2 alive ? 0 : writes × Δ_local/1000` (US followers) and, if the elected leader is r4, `writes × Δ/1000`. Promotion order: r2 (if semi-sync) > lowest-lag live follower.
  - Event: "Old leader must be fenced (STONITH / epoch token) before it rejoins, or its un-replicated writes come back as conflicts."
- **`T_d` too low.** If `T_d < 2 s`, show a warning metric "False failover risk: high" with the rule `P(false failover / day) ≈ 1 − exp(−pauses_per_day × P(pause > T_d))`, using an indicative `pauses_per_day = 50` and `P(pause > t) = exp(−t / 0.8 s)`. Event: "A 2 s GC pause or gray network failure now triggers failover. Each failover itself loses `writes × Δ` writes."
- **Partition on:**
  - Quorum arbiter: US keeps r1 (3/5 votes). EU writes fail: EU write availability 0 %. EU reads continue from r4/r5 with staleness = partition duration (grows each second).
  - Naive arbiter: EU promotes r4 after `T_d`. Both r1 and r4 accept writes, which is **split brain**. `Divergent writes = writesEU × max(0, duration − T_d)`. Node r4 turns rose and gets the sublabel "2nd LEADER".

#### B. Multi-leader
- **Write latency.** Both regions local: `p50 = LOCAL_RTT + SERVICE`.
- **Conflict rate (per second).** For a key with write rates `λA` (from US) and `λB` (from EU), the concurrent-write rate within window `Δc` is:
  ```
  c(λA, λB, Δc) = λA·(1 − e^(−λB·Δc)) + λB·(1 − e^(−λA·Δc))
  ```
  Total = hot-key term + cold-key term:
  ```
  hot:  λA = writesUS·h,  λB = writesEU·h
  cold: per key λA = writesUS·(1−h)/K,  λB = writesEU·(1−h)/K, multiplied by K
  ```
  If **sticky home region is on**, the cold-key term is multiplied by 0.01 (indicative: only users who roam create cross-region writes to the same key). The hot-key term is never reduced: a hot SKU or a global counter is written from both regions regardless.
- **Conflict window `Δc`:**
  - LWW: `Δc = max(Δ, s)`. Clock skew means a causally later write can carry an earlier timestamp, so it loses even when it isn't concurrent.
  - Siblings / CRDT: `Δc = Δ`.
  - Partition on: `Δc = partition duration` (for the heal computation).
- **Outcome metrics by resolution:**
  - LWW: "Silently lost writes/s = conflict rate" (tone bad if > 0.1/s).
  - Siblings: "Siblings created/s = conflict rate". Event: "The app must merge. Deleted cart items can reappear (Dynamo §4.4)."
  - CRDT counter: "Lost writes/s = 0". Then show "Invariant violations/s". For a decrement-only stock counter at a hot key, the risk is overselling: `oversell/s ≈ conflict rate (hot term only)`. Event: "CRDTs converge, but they don't enforce invariants. Stock can go negative."
- **Sticky off.** Add the metric "Read-your-writes violations/s ≈ reads × roam_fraction(0.3) × (1 − e^(−1/Δ_s))". Simplify in the UI to `reads × 0.3 × min(1, Δ/1000)`.
- **Leader r1 or r4 killed.** The other region stays writable. Clients of the dead region fail over after `DNS_CLIENT_STALE_S`. During that window: "Writes from <region>: failing", and **sticky routing is broken for all moved users**, so the cold-key conflict multiplier jumps from 0.01 to 1 for their traffic. This is the lesson: conflicts are rare only while routing is stable.
- **Partition on.** Both leaders keep accepting writes. Metrics: "Divergent writes = writes × duration". "Conflicts at heal = c(·) with `Δc = duration`". With LWW, the conflicts-at-heal count is the number of writes lost.

#### C. Leaderless
- **Replica response time** from coordinator `c` to replica `i`:
  ```
  X_i = d(c,i) + SERVICE + Exp(mean = slow(i) ? SLOW_TAIL_MEAN_MS : TAIL_MEAN_MS)
  d(c,i) = same region ? LOCAL_RTT : RTT
  ```
- **Write latency** = the W-th order statistic of `{X_i : i alive and reachable}`. Read latency = the R-th order statistic. Compute p50/p99 by **seeded Monte Carlo** (4,000 samples, mulberry32 seed = 42) so `simulate` stays pure and deterministic. Show US and EU coordinator values separately.
  - Lesson the UI must surface: with Global scope and W=3, the US coordinator stays local (r1–r3), but the EU coordinator needs at least one US ack. EU write p50 ≈ RTT. With Local scope, both are local, but cross-region freshness becomes Δ.
- **Quorum scope.**
  - Global: `N = 5`, W and R as set.
  - Local: `N_local = 3 (US) | 2 (EU)`, `W_local = floor(N_local/2)+1`, `R_local = same`. W/R sliders disable and show "LOCAL_QUORUM". Overlap holds **within** a region only. Cross-region reads are stale with probability `P_stale_xregion = e^(−t/Δ)` at time t after the write; show t = 100 ms.
- **Overlap guarantee badge:**
  - `W + R > N` and sloppy off → "Quorums overlap" (emerald). The tooltip must still say "≠ linearizable: concurrent writes, partial-write leftovers and read-repair races remain."
  - `W + R ≤ N` → "Partial quorum" (amber) plus the staleness metric below.
  - Sloppy on **and** any home replica down/unreachable → "Overlap NOT guaranteed (sloppy)" (rose).
- **Staleness probability (PBS-style, Bailis et al. 2012).** Immediately after an acknowledged write, W replicas have it and `N−W` don't. Each of the `N−W` receives it by time t with probability `1 − e^(−t/Δ)`. With `p = e^(−t/Δ)`:
  ```
  P_stale(t) = Σ_{m=0}^{N−W} Binom(N−W, m; p) · C(m, R) / C(N, R)
  ```
  (C(m,R) = 0 when m < R.) Show `P_stale` at t = 0, 10 ms and 100 ms, plus a small Recharts line of `P_stale(t)` for t ∈ [0, 500 ms]. If `W + R > N` this evaluates to 0 by construction; with sloppy on and a home replica down, replace W by `W_home = W − hintsUsed` (hints don't serve reads).
- **Availability.** For each coordinator, `reachable = live replicas not across a severed edge`.
  - Writes succeed iff `reachable ≥ W` (or sloppy on and `reachable + spare fallbacks ≥ W`, where fallbacks are any live node in the coordinator's region).
  - Reads succeed iff `reachable ≥ R`.
  - Partition with Global scope: US sees 3, EU sees 2. W=3 means EU writes fail. W ≤ 2 means **both sides accept writes for the same keys**: rule `bothSidesWritable = W ≤ min(3, 2)` → event "Quorums can't prevent divergence when W ≤ minority size. Rule of thumb: W > N/2."
- **Node down + hinted handoff.**
  - `Hints accumulating/s = writes × (replicas of a key on the down node ÷ N)`. With N=5 and every key on all 5 nodes, the share is `1/5` per down node.
  - Metric: "Hint backlog after 10 min = hints/s × 600".
  - Event when anti-entropy is off: "Keys that are never read stay divergent. Tombstones older than gc_grace (Cassandra default 10 days) will resurrect deleted data after the node returns."
- **Slow replica.** The p99 rises sharply only when the slow node is among the first W responders most of the time. Event when W = number of reachable replicas: "W = all reachable replicas: every request waits for the slowest node (p99 ≈ slow tail). Lower W or hedge."
- **Hot key (h).** Coordinator load for the hot key is `writes·h` on the same N replicas. If `writes·h > APPLY_CAP_WPS / 5` (indicative per-key serialization limit), mark r1–r5 degraded with the note "hot partition". Event: "Replication spreads copies, not load. A hot key is hot on every replica (Discord's hot-channel problem)."

### 2.6 Metrics strip (max 5 visible per mode)

| Mode | Metrics |
|---|---|
| SL | Write availability US/EU · EU write p50 · Replication lag (EU) · Write outage on failover · Data at risk |
| ML | Write p50 (both) · Conflicts/s · Lost writes/s (or Siblings/s or Oversell/s) · Divergent writes (partition) · Conflicts at heal |
| LL | Write p50/p99 (US·EU) · Read p99 · Overlap badge · P_stale @10 ms · Write availability US/EU |

Tone thresholds: lost writes > 0 means bad. P_stale > 1 % means warn, > 10 % means bad. p99 > 100 ms means warn. Availability < 100 % means bad.

### 2.6a Failure presets and control layout (refinement)

**Presets.** Four one-click buttons above the simulator. Each sets topology, the canvas state (QPS, failed nodes, partition) and every relevant parameter, and resets everything else to defaults:

| Preset | Topology | Canvas state | Parameters | What the user should see |
|---|---|---|---|---|
| GitHub 2018 Naive Partition | SL | QPS 60k, partition on | arbiter = Naive, partition duration 43 s, `T_d` 10 s | r4 promoted as 2nd LEADER, divergent EU writes ≈ writesEU × 33 s, event cites GitHub 2018 |
| Flash-Sale LWW Oversell | ML | QPS 120k | resolution = LWW, hot-key `h` 10 %, clock skew 100 ms, sticky on | Hot-key conflicts dominate despite sticky routing; lost decrements = oversold units |
| Slow Replica at W=ALL | LL | QPS 60k | Global scope, W 5, R 1, slow replica r2 | Write p99 ≈ slow tail; "W = all reachable replicas" event |
| Sloppy Quorum Partition | LL | QPS 60k, partition on | Global scope, W 3, R 3, sloppy on | EU accepts writes via hints, overlap badge turns rose, both sides writable |

**Primary vs Advanced.** Visible by default (≤ 5): Topology, Total QPS, Region partition, plus the mode's key lever (SL: Failover arbiter; ML: Conflict resolution; LL: W and R). All other §2.3 controls for the active mode live in a collapsible **Advanced** drawer (closed by default).

### 2.7 Implementation note for the UI step (not code)
`ArchitectureCanvas.simulate` only receives `{qps, failedNodeIds, partitioned}`. Recommended approach: keep chapter-level state for the extra controls and build `simulate` with a module-level factory `makeSimulate(params)` memoized with `useMemo` on `params`. Pass `nodes`/`edges`/`partition.severs` per mode. If the primitive caches `simulate` by identity, extend it with an optional `extraControls?: ReactNode` slot, and update AGENTS.md if you do. Partition *duration* is a slider, not a timer, so the simulation stays steady-state and pure.

---

## 3. Cloud & Open-Source Deep Comparison (`<TradeoffMatrix />` data)

### Criteria

| key | label | kind | unit | higherIsBetter | description |
|---|---|---|---|---|---|
| `topology` | Write topology | text | | | SL / ML / LL / consensus |
| `xRegionRpo` | Cross-region RPO (typical) | number | s | false | Data you can lose on regional failover; 0 = synchronous |
| `failoverRto` | Failover time (typical) | number | s | false | Detection + promotion + client reconnect, indicative |
| `conflict` | Conflict handling | text | | | What happens on concurrent writes |
| `strongest` | Strongest read guarantee | text | | | |
| `consistency` | Consistency strength | rating | | true | 5 = externally consistent / linearizable everywhere |
| `opsBurden` | Ops burden | rating | | false | 5 = you run repair, failover, fencing yourself |

### Options (category = replication model)

| id | name | provider | category | topology | xRegionRpo | failoverRto | conflict | strongest | consistency | opsBurden | notes (expandable) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `aurora` | Aurora (PostgreSQL/MySQL) + Global Database | aws | Single-leader | SL compute over quorum storage (6 copies / 3 AZs, write 4/6, read 3/6) | 1 | 30 | n/a (single writer) | Linearizable on writer; replicas typically < 100 ms behind | 4 | 2 | Storage quorum tolerates AZ+1 loss for reads, AZ loss for writes. Global Database storage replication is typically < 1 s cross-region. Managed *switchover* is RPO 0; unplanned *failover* can lose the lag tail. Write forwarding from secondaries adds a cross-region RTT and has session-consistency knobs. Failover drops connections; RDS Proxy shortens client reconnect. |
| `rds-maz-cluster` | RDS Multi-AZ DB cluster | aws | Single-leader | SL + 2 readable standbys, semi-sync (1 of 2 acks) | null | 35 | n/a | Linearizable on writer | 4 | 2 | Semi-sync means one standby always has the commit, so it is RPO 0 within a region. Commit latency includes a cross-AZ ack. Compare the classic Multi-AZ *instance* (standby not readable, failover 60–120 s). |
| `ddb-gt-mrec` | DynamoDB Global Tables (MREC) | aws | Multi-leader | ML, every region writable | 2 | 0 | LWW per item (latest timestamp wins) | Strongly consistent reads within one region only | 2 | 1 | RPO equals replication delay, usually a few seconds and more during regional events. LWW silently drops concurrent cross-region updates. Conditional writes and transactions are only ACID within the region you call. Route all writes for an item to one home region if correctness matters. |
| `ddb-gt-mrsc` | DynamoDB Global Tables (MRSC) | aws | Consensus | Sync to ≥ 1 other region before ack | 0 | 0 | Prevented (strong) | Strongly consistent reads in any region | 5 | 1 | Exactly 3 regions (3 replicas, or 2 + witness), within one region set. No transaction APIs, no TTL, no LSIs; replicas can't be added after creation. Every write pays inter-region latency. Verify current limits; AWS has been relaxing them. |
| `azsql-bc` | Azure SQL DB Business Critical + failover groups | azure | Single-leader | SL; Always On AG with 4 replicas in-region (sync quorum), async geo-secondaries | 5 | 60 | n/a | Linearizable on primary; one free readable secondary | 4 | 2 | In-region commit waits for a quorum of sync secondaries. Geo-replication is async; Microsoft targets RPO ≤ 5 s (indicative). Microsoft-managed failover-group policy has a grace period (≥ 1 h), so automatic geo-failover is deliberately slow. Use customer-managed failover if you need minutes. |
| `cosmos-single` | Cosmos DB (single write region) | azure | Single-leader | SL across regions, 4 replicas per region | 300 | 60 | n/a | Strong (only if regions within ~5,000 mi), else Bounded staleness | 4 | 1 | Five consistency levels. Bounded staleness across regions needs K ≥ 100,000 writes or T ≥ 300 s, which effectively sets your RPO. Strong and bounded-staleness reads cost about 2× RU vs session/eventual (indicative; check pricing). Session is the default and gives read-your-writes per session token. |
| `cosmos-multi` | Cosmos DB (multi-region writes) | azure | Multi-leader | ML, all regions writable | 5 | 0 | LWW on `_ts` (default), or custom merge stored procedure, or conflict feed | Session / Consistent prefix (Strong not available) | 2 | 2 | Conflicts on insert/replace/delete are possible. With a custom policy, unresolved conflicts land in the conflicts feed, and someone has to drain it. LWW on a numeric path can use your own version field instead of `_ts`. |
| `spanner` | Cloud Spanner (multi-region) | gcp | Consensus | Paxos per split; leader region; TrueTime commit wait | 0 | 10 | Prevented (serializable / external consistency) | Externally consistent everywhere | 5 | 1 | Writes need a Paxos majority, which can span regions (tens of ms in multi-region configs). Commit wait ≈ TrueTime ε (low single-digit ms). Stale reads (bounded or exact staleness) are served by the nearest replica without contacting the leader. Put the leader region near your writers. |
| `cloudsql` | Cloud SQL HA + cross-region replicas | gcp | Single-leader | SL; sync regional disk to standby zone; async cross-region read replicas | 5 | 60 | n/a | Linearizable on primary | 3 | 3 | HA standby isn't readable, and failover takes about 60 s. Cross-region DR is a manual or scripted promotion of an async replica, so RPO equals lag. Enterprise Plus edition shortens planned-maintenance downtime, not unplanned failover. |
| `bigtable` | Bigtable multi-cluster replication | gcp | Multi-leader | ML; any cluster accepts writes, async between clusters | 10 | 0 | Per-cell timestamp; concurrent writes converge, effectively LWW | Read-your-writes only with single-cluster routing | 2 | 2 | Multi-cluster routing app profiles fail over automatically but break read-your-writes. CheckAndMutate / ReadModifyWrite require single-cluster routing. Replication delay is usually seconds and can be minutes after cluster outages. |
| `patroni` | PostgreSQL + Patroni (+ etcd) | oss | Single-leader | SL; streaming replication; optional `synchronous_mode` | 1 | 30 | n/a | Linearizable on leader | 4 | 4 | The DCS (etcd/Consul) is the arbiter, and its health decides failover (see Cloudflare 2020). `maximum_lag_on_failover` (default 1 MB) prevents promoting a far-behind replica. `synchronous_mode_strict` trades availability for RPO 0. Fence the old primary via the leader lock TTL plus watchdog. |
| `mysql-gr` | MySQL Group Replication / InnoDB Cluster | oss | Consensus | Paxos-based group; single-primary (recommended) or multi-primary | 0 | 10 | Multi-primary: certification, first committer wins, the other rolls back | Linearizable-ish with `group_replication_consistency=AFTER/BEFORE` | 4 | 3 | Max 9 members. Flow control throttles the primary when members lag, so write throughput is bounded by the slowest member. Multi-primary mode rejects conflicting transactions at commit, so apps see unexpected rollbacks under contention. |
| `cassandra` | Apache Cassandra / ScyllaDB | oss | Leaderless | LL; tunable CL (ONE, LOCAL_QUORUM, QUORUM, ALL); per-DC RF | 1 | 0 | Per-cell LWW by write timestamp; LWT (Paxos) for CAS | LWT/Paxos for single-partition CAS; quorums otherwise | 2 | 5 | No failover, but you own repair. Hints are kept only for `max_hint_window` (default 3 h). Repair must finish within `gc_grace_seconds` (default 10 days) or deleted data resurrects. `LOCAL_QUORUM` overlaps only within a DC. Client-supplied timestamps with skewed clocks drop writes. |
| `cockroach` | CockroachDB | oss | Consensus | Raft per range; leaseholder serves reads | 0 | 9 | Prevented (serializable) | Serializable; follower reads are stale (~4.8 s by default, indicative) | 5 | 3 | Multi-region tables (REGIONAL BY ROW, GLOBAL) choose between local writes and global reads. Survival goal ZONE vs REGION decides whether writes cross regions. Clock skew beyond `max-offset` (default 500 ms) makes nodes self-terminate. |
| `redis` | Redis / Valkey replication + Sentinel | oss | Single-leader | SL async; `WAIT` for best-effort sync | 1 | 15 | n/a | None durable (async) | 1 | 3 | Sentinel failover loses the async tail. `min-replicas-to-write` + `min-replicas-max-lag` bound the split-brain write window but don't remove it. `WAIT` doesn't make writes durable: a failed-over replica that lacked the write still wins. |

`null` renders as "—". Footnote: "All RPO/RTO figures are indicative typical values from vendor docs or experience. Verify against current documentation and your own failover drills."

---

## 4. Flawed Design Doc Exercise

### Doc metadata
- **title:** RFC-2291: Active-active carts and inventory holds (us-east-1 + eu-west-1)
- **author:** Priya N. (Commerce Platform)
- **status:** In review · **date:** 2026-11-18 · **reviewers:** Storage SRE, Checkout, Staff reviewer
- **storageKey:** `ddia-06-replication-rfc-2291`

### RFC text (≈ 310 words; `<flaw>` marks flaw segments; split the plain prose into similar-length segments)

**Context**
EU shoppers see 180 ms p99 on cart writes because every write crosses the Atlantic to our single Postgres primary in us-east-1. Checkout conversion in the EU trails the US by 2.1 points. We will move carts and inventory holds to a leaderless Cassandra cluster with a replica set in each region, so every region accepts writes locally.

**Design**
- Each region runs RF=3, six replicas total. <flaw id="quorum-claim">Reads and writes use LOCAL_QUORUM (W=2, R=2, N=3), so W+R>N and every read returns the latest write in either region.</flaw>
- To keep checkout available during node loss, we enable hinted handoff with the default three-hour hint window.
- <flaw id="lww-inventory">Inventory holds decrement an `available` counter column per SKU in the shopper's local region; concurrent updates resolve by last-write-wins on the app server timestamp, and conflicts will be rare because GeoDNS pins shoppers to their nearest region.</flaw>
- Cart items are stored as a map keyed by item id, so independent adds from two devices merge naturally.

**Client behaviour**
- <flaw id="retry-storm">On a write timeout, the cart SDK retries up to five times with a fixed 100 ms delay, and the API gateway independently applies the same policy, so transient replica slowness never surfaces to shoppers.</flaw>
- AddItem appends a line item with a server-generated UUID.

**Failover**
- If a region fails health checks for 30 s, GeoDNS (TTL 60 s) shifts its shoppers to the other region. Both regions are writable, so no promotion step is needed.

**Operations**
- <flaw id="repair-cadence">Removing a cart item writes a tombstone; to limit compaction and streaming load, we will run full anti-entropy repair once per quarter and rely on read repair in between.</flaw>
- We alert when LOCAL_QUORUM write p99 exceeds 25 ms.

**Rollout**
Dual-write from the Postgres service for two weeks, compare reads, then cut over region by region.

### Flaws and Staff-level review comments

**F1 `quorum-claim`: LOCAL_QUORUM overlap is per-region, not global** (critical, Consistency)
> *Comment:* W+R>N holds for N=3 **within one DC**. A shopper whose write lands in us-east and whose next read is served in eu-west (failover, a VPN, a mobile handoff, GeoDNS flapping) reads from a quorum that never overlapped the write. Even inside one region, enabling hinted handoff makes this a sloppy quorum when nodes are down, and quorum overlap doesn't give linearizability anyway: concurrent writes, and partial writes that "failed" but landed on one replica and later spread via read repair, both break it. The doc promises a guarantee the system can't give, and downstream teams will design against it.
> *Fix:* State the real guarantee: "read-your-writes within a region while the session is pinned". Either carry a session/causal token and route reads to the write region, or use `EACH_QUORUM` (or LWT) for the few operations that need it, and accept the cross-region RTT on those.

**F2 `lww-inventory`: LWW on a counter for an invariant, with a hot-key assumption** (critical, Conflict resolution)
> *Comment:* Inventory is a hot key by nature: during a drop or flash sale, the same SKU is decremented from both regions within the replication window (one-way delay ~40 ms plus apply lag), and in "rare conflict" terms that is guaranteed, not rare. Read-modify-write with LWW loses decrements, so you oversell. App-server clocks skewed by tens of ms extend the window further. GeoDNS pinning stops holding exactly during the failover described later in the doc, when every shopper of the failed region writes into the survivor while the unreplicated tail is still in flight. A CRDT counter wouldn't save you either: it converges, but `available ≥ 0` is an invariant, and invariants need a single owner or consensus.
> *Fix:* Give each SKU a home region (single-leader per key) and do conditional decrements via LWT/Paxos there, or escrow: pre-split stock into per-region allocations that are rebalanced asynchronously. Keep active-active for the cart, not for stock.

**F3 `retry-storm`: Non-idempotent retries, multiplied across layers, with no jitter** (major, Overload)
> *Comment:* In a leaderless store, a timeout isn't a failure. The write may have landed on one or two replicas, and there's no rollback. AddItem with a *server-generated* UUID makes every retry a new line item, so shoppers get duplicate items. The SDK and gateway each retry 5× (6 attempts each), which is up to 36× amplification on a slow replica. A fixed 100 ms delay synchronizes the herd, which is the textbook retry storm (AWS Builders' Library).
> *Fix:* Use a client-generated idempotency key (item id from the client) so the write is an upsert. Retry at one layer only, with capped exponential backoff, full jitter and a retry token bucket. Consider speculative retry / hedged reads instead of blind write retries.

**F4 `repair-cadence`: Quarterly repair vs. a 10-day tombstone GC grace** (major, Durability / correctness)
> *Comment:* Cassandra's `gc_grace_seconds` defaults to 10 days. If a replica missed a tombstone (it was down longer than the 3 h hint window, or the hint was dropped) and repair doesn't run within gc_grace, the other replicas purge the tombstone and the stale replica's old value comes back. Removed cart items reappear: the Dynamo shopping-cart anomaly, self-inflicted. Read repair only fixes keys that get read, and abandoned carts are rarely read.
> *Fix:* Run incremental repair continuously (Reaper or a managed equivalent) and complete a full cycle comfortably inside gc_grace. Alert on repair age. Rebuild (not hint-replay) any node down longer than max_hint_window.

*Decoys to keep plausible:* the map-keyed cart merge (reasonable for adds), the 30 s / TTL 60 s failover (slow, but a defensible choice), and the dual-write rollout (risky, but out of scope for this chapter).

---

## 5. Interview Drills & Back-of-the-Envelope Calculator

### 5.1 Estimation (`ExerciseCard kind: 'estimate'`, id `ddia-06-replication-estimate-geo-quorum`, difficulty `core`)

**Prompt:** You run the cart store from RFC-2291 as Cassandra with RF=3 in each of two regions and 12 nodes per region. Size the replication cost and the blast radius of one node outage.

**Givens (indicative):**
- Peak 120,000 writes/s globally: 60 % originate in US, 40 % in EU.
- 2 KB per write on the wire, including overhead.
- Each write is forwarded **once** per remote DC (the remote coordinator fans out locally).
- Inter-region transfer: $0.02/GB; 30-day month = 2,592,000 s.
- One EU node is down for 2 h (inside the 3 h hint window).
- Per-replica response tail: P(latency > 20 ms) = 1 % independently.

**Inputs and answers:**

`tolerance` is verified against `ExerciseCard` (refinement): it is a **multiplicative factor**. An input is correct when `answer / tolerance ≤ value ≤ answer × tolerance`, and "right ballpark" within `tolerance²`. The values below are factors (1.5 accepts 160–360 MB/s for `xregion`). The parser accepts `$` and `%` so `$12,442` and `2.97%` validate.

| id | label | unit | answer | tolerance | hint |
|---|---|---|---|---|---|
| `xregion` | Cross-region replication traffic, both directions combined | MB/s | 240 | 1.5 | (72k + 48k) writes/s × 2 KB. Each write crosses once. |
| `cost` | Monthly inter-region transfer cost | $ | 12,442 | 1.5 | 240 MB/s × 2,592,000 s = 622 TB |
| `perNode` | Replica writes/s per EU node (normal) | writes/s | 30,000 | 1.5 | Every write lands on 3 EU replicas: 120k × 3 / 12 |
| `hints` | Hints stored during the 2 h outage | GB | 432 | 1.5 | P(down node is a replica) = 3/12; 120k × 0.25 × 7,200 s × 2 KB |
| `pW3` | P(a W=3-of-3 write exceeds 20 ms) | % | 2.97 | 1.3 | 1 − 0.99³ |
| `pW2` | P(a W=2-of-3 write exceeds 20 ms) | % | 0.03 | 2 | Needs ≥ 2 of 3 slow: 3q²(1−q) + q³ |

**Step-by-step check (solution):**
1. US-originated writes = 72,000/s × 2 KB = 144 MB/s US→EU. EU-originated = 48,000/s × 2 KB = 96 MB/s EU→US. **Total 240 MB/s (≈ 1.9 Gbit/s).** A mid-level answer multiplies by remote RF (×3 = 720 MB/s). Knowing that the coordinator forwards one copy per remote DC is the senior signal.
2. 240 MB/s × 2,592,000 s = 622,080 GB/month × $0.02 = **≈ $12.4k/month**, before any repair/streaming traffic, which can double it during rebuilds.
3. Each region stores every write 3×: 360,000 replica writes/s ÷ 12 nodes = **30,000 writes/s per node**.
4. The down node is one of the 3 replicas for 3/12 = 25 % of keys. 120,000 × 0.25 × 7,200 s = 216 M hints × 2 KB = **432 GB** held on the 11 surviving nodes (~39 GB each). At an indicative 4 MB/s hint replay per sender, the drain takes ~9,800 s ≈ **2.7 h**, and the returning node takes ~44 MB/s of replay on top of 60 MB/s of live load. Reads at `LOCAL_ONE` that hit it are stale for hours. `LOCAL_QUORUM` hides this. Outages longer than 3 h need a rebuild/repair, not hints.
5. Tail: W=3 waits for the slowest of 3, so `1 − 0.99³ = 2.97 %` of writes exceed 20 ms, and **the quorum's p99 is worse than a single replica's p99**. W=2 needs 2 of 3 slow: `3(0.01)²(0.99) + 0.01³ ≈ 0.0298 %`. **The quorum's p99 is far better than a single replica's.** This is why "W=ALL for safety" is a tail-latency anti-pattern, and why hedged/speculative requests work.

### 5.2 Defend drills (`ExerciseCard kind: 'defend'`, difficulty `staff`)

#### Q1 `ddia-06-replication-defend-quorum-linearizable`: "You configured W + R > N. Are reads linearizable?"

| Criterion | Mid-level answer | Senior/Staff answer |
|---|---|---|
| Core claim | "Yes, read and write sets overlap, so you always see the latest write." | "No. Overlap is necessary, not sufficient." |
| Failure cases | None named | Names ≥ 3: sloppy quorum + hinted handoff; concurrent writes resolved by LWW (one is lost); a write that failed the quorum but landed on one replica (no rollback, it may later win); a read racing with an in-flight write, where reader A sees new and a later reader B sees old (no synchronous read repair / ABD write-back); clock-skewed LWW timestamps. |
| Remedy | — | Synchronous read repair before returning (ABD-style) gives linearizable reads/writes for registers but not CAS. CAS/uniqueness needs consensus (Cassandra LWT/Paxos, DynamoDB MRSC, Spanner). Pick per operation. |
| Red flag | "Use QUORUM everywhere and we're strongly consistent." | |

**Model answer (summary):** W+R>N guarantees a read quorum intersects the *write quorum of the last successful write*, but "latest" is undefined with concurrent writers, failed writes aren't undone, and sloppy quorums break intersection. Linearizability also needs a read that observes a value to ensure later reads can't see an older one (write-back before returning). For compare-and-set or uniqueness, use consensus.

#### Q2 `ddia-06-replication-defend-active-active-conflicts`: "We're going active-active across 3 regions for orders and inventory. How do you handle write conflicts?"

| Criterion | Mid-level answer | Senior/Staff answer |
|---|---|---|
| Strategy | "Last-write-wins with timestamps" or "use a CRDT". | **Avoid conflicts first:** per-entity home region (single-leader per key) with local reads elsewhere; active-active only for data that merges (carts, presence, likes). |
| Invariants | Not discussed | Separates mergeable state from invariants (stock ≥ 0, unique username, balance ≥ 0). Invariants need a single owner, consensus, or escrow (pre-allocated per-region quota). |
| Failover interaction | Not discussed | Ownership must move on regional failure with an epoch/fencing token. The unreplicated tail of the old home becomes conflicts on heal, so a reconciliation job and audit log are needed. Conflicts spike exactly when routing changes. |
| Observability | — | Measures conflict rate/s and siblings per key, and alerts on LWW-discarded writes (e.g., Cosmos conflict feed depth). |
| Red flag | "Conflicts are rare because users are geo-routed." | |

#### Q3 `ddia-06-replication-defend-failover-timeout`: "Your single-leader DB's leader dies. Walk me through failover. How do you pick the detection timeout?"

| Criterion | Mid-level answer | Senior/Staff answer |
|---|---|---|
| Timeout | "Heartbeat every 1 s, fail over after 3 misses." | Frames it as a trade-off: `unavailability = T_d + election` vs. false-failover rate from GC pauses and gray failures. Sets `T_d` above the observed p99.9 pause and network blip, and notes each false failover itself loses `lag × write rate` writes. |
| Arbiter | Single monitor | Majority-based arbiter spanning failure domains (etcd/Raft, or Orchestrator with Raft) placed so the minority side can't promote. Acknowledges the arbiter is itself a dependency (Cloudflare 2020: a partial switch failure made etcd read-only and triggered promotions). |
| Data safety | "Promote the most up-to-date replica." | Lag-aware promotion (`maximum_lag_on_failover`), semi-sync for RPO 0 in-region, and an explicit decision on cross-region: GitHub 2018 promoted a cross-country primary after a 43 s partition and spent 24 h reconciling un-replicated writes. Prefer a human-in-the-loop for cross-region promotion, or require the leader to be fully caught up. |
| Fencing & clients | — | STONITH / epoch-fenced writes so the old leader can't accept writes. Clients: DNS TTL and connection-pool drain, and a read-only degraded mode during the failover window. Run failover game days regularly. |
| Red flag | "Make the timeout as short as possible to minimise downtime." | |

---

## 6. AI-Systems Angle (concise)

| Concept from this chapter | Where it shows up in AI/LLM infra | Senior-level gotcha |
|---|---|---|
| Read-your-writes / sticky routing | **Prefix/KV-cache-aware inference routing** (vLLM prefix caching, disaggregated prefill/decode à la Mooncake, LMCache). A multi-turn conversation must return to the replica holding its KV cache, or it pays a full prefill. | Cache affinity is the ML version of session stickiness. On replica failure, the fallback is recomputation (latency spike), not data loss. Load-balance on cache hit rate × queue depth, not round-robin. |
| Leaderless replication + tunable consistency | **Vector databases:** Weaviate uses leaderless replication with ONE/QUORUM/ALL and read repair; Qdrant has `replication_factor` + `write_consistency_factor`. | Upserting embeddings at CL=ONE then querying at ONE yields "my just-indexed doc isn't retrievable" bugs in RAG. HNSW index rebuilds on a lagging replica can return different top-k results, so eval scores vary by replica. |
| Async follower staleness | **Online feature stores** (Redis/DynamoDB read replicas) feeding real-time models. | Replica lag becomes training/serving skew: the model sees features older than the label-time features it trained on. Monitor feature freshness per replica, not just DB lag. |
| Multi-leader counters / CRDTs | **Global token budgets and rate limits** for LLM APIs enforced per region. | Region-local G-counters converge, but they overshoot the budget by up to `rate × replication window × regions`. That's acceptable for soft quotas; for hard spend caps use escrow (per-region allocations). |
| Multi-leader sync engines | **Agent memory / chat history** synced across devices and regions. | Concurrent edits to the same conversation or memory need merge semantics (append-only logs or CRDT lists). LWW drops user messages. |
| Single-leader config replication | **Model registry / routing config / prompt versions** pushed to fleets. | A stale follower serving an old model or prompt version during a rollout gives mixed-version eval results. Version-stamp every response. |

---

## 7. Verified Reading Room

All URLs were fetched and verified on 2026-12-02.

1. **GitHub: "October 21 post-incident analysis" (2018)**
   https://github.blog/news-insights/company-news/oct21-post-incident-analysis/ (301-redirects to https://blog.github.com/news-insights/company-news/oct21-post-incident-analysis/)
   *Takeaway:* A 43-second loss of connectivity let Orchestrator's Raft quorum promote West Coast MySQL primaries, so the East Coast cluster held several seconds of un-replicated writes (954 on one busy cluster) while new writes landed cross-country. Automated cross-region failover in an async single-leader setup turned a sub-minute blip into 24h11m of degradation and manual reconciliation, which is why "lag-aware, fenced, often human-approved" cross-region promotion is the Staff default.

2. **Cloudflare: "A Byzantine failure in the real world" (2020)**
   https://blog.cloudflare.com/a-byzantine-failure-in-the-real-world/
   *Takeaway:* A partially failed switch dropped traffic between only some etcd nodes, so Raft kept re-electing, etcd went read-only, and the cluster manager promoted synchronous replicas. One promoted primary had no replicas left to absorb reads and needed rebuilds, which stretched a ~6-minute network fault into 6h33m of API/dashboard impact. Gray failures in the failover arbiter are a real failure mode, and post-failover read capacity must be planned, not assumed.

3. **DeCandia et al., "Dynamo: Amazon's Highly Available Key-value Store" (SOSP 2007)**
   https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf
   *Takeaway:* Dynamo chose always-writable carts over consistency, using consistent hashing, tunable N/R/W, sloppy quorums with hinted handoff, Merkle-tree anti-entropy and vector-clock siblings merged by the application. It worked because the business tolerated anomalies like deleted cart items resurfacing. It's the template for every leaderless store and the clearest example of pushing conflict resolution to the app.

4. **Discord: "How Discord Stores Trillions of Messages" (2023)**
   https://discord.com/blog/how-discord-stores-trillions-of-messages
   *Takeaway:* On Cassandra, hot channel partitions plus quorum reads meant one slow node raised latency cluster-wide, compounded by compaction backlog and GC pauses. Moving to ScyllaDB (177 → 72 nodes, historical-read p99 40–125 ms → 15 ms) and adding Rust data services with request coalescing and channel-consistent routing fixed it. Replication multiplies copies, not capacity, for a hot key, so hot keys must be absorbed *in front of* the quorum.

5. **AWS Builders' Library: "Timeouts, retries, and backoff with jitter" (Marc Brooker)**
   https://builder.aws.com/content/3EumjoZascWd1oZiEgL8ORlv3qE/timeouts-retries-and-backoff-with-jitter (legacy URL https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/ 301-redirects here)
   *Takeaway:* Retries at every layer multiply load (5 layers × 3 retries ≈ 243×), so AWS retries at one layer, caps retries with a local token bucket, adds jitter to break synchronization, and only retries idempotent operations (client tokens, as in EC2 RunInstances). In replicated stores, where a timed-out write may have partly succeeded, this is the difference between graceful degradation and a self-inflicted retry storm.

*Simulator math source (supplementary):* Bailis et al., "Probabilistically Bounded Staleness for Practical Partial Quorums," VLDB 2012, https://arxiv.org/pdf/1204.6082. This is the basis for the `P_stale(t)` formula in §2.5C.
