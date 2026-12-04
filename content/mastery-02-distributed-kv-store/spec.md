# Spec: M02 · Design a Distributed Key-Value Store

- **Slug / chapter id:** `mastery-02-distributed-kv-store` → `src/chapters/mastery/02-distributed-kv-store/` (`index.tsx`, `sim.ts`, `data.tsx`, `Simulator.tsx`).
- **Type:** Case study. It puts pressure on `mastery-01-partitioning` (placement, vnodes, rebalancing) and on `ddia-06-replication` (W/R/N, hinted handoff, anti-entropy).
- **Synthesized sources:** Alex Xu SDI Vol 1 Ch 6 Design a Key-Value Store (gossip membership, failure detection, Merkle-tree anti-entropy, system architecture) · Petrov *Database Internals* Ch 9 Failure Detection (heartbeats, phi-accrual, gossip-based detection, "reversing failure detection") and Ch 12 Anti-Entropy and Dissemination (gossip, Merkle trees, bitmap version vectors) · DDIA 2nd Ed Ch 7 (rebalancing in practice: automatic vs manual, operations).
- **3-Lens angle:** FAANG = request routers, automatic partition movement and per-tenant fairness on shared storage nodes; the control plane matters more than the data structure. Data/Infra = bootstrapping a node streams terabytes; throttle it too low and joining takes days, too high and client p99 suffers. SaaS = the right answer is usually "use DynamoDB / Redis / Keyspaces"; the skill is justifying build vs buy with numbers.
- **Overlap boundary (enforced):**
  - W/R/N quorums, sloppy quorum, hinted handoff, PBS staleness, tombstones/`gc_grace`, LWW and siblings are taught in `ddia-06-replication`. Reference them in one line, never re-derive them. RF is fixed at 3 with QUORUM in this chapter.
  - Placement schemes, vnode lumpiness, % keys moved, hot keys, salting and routing-map staleness are taught in `mastery-01-partitioning`. This chapter uses vnodes as given and only asks *how the bytes physically move and how long it takes*.
  - Consensus internals (Raft terms, leases, fencing) are reserved for M15. Storage-engine compaction internals are reserved for M13; this chapter only uses "compaction needs free disk".
  - RFC flaws must not be retry storms, LWW, repair *cadence*, mod-N, hot counters, timestamp-leading keys or global indexes (all used already).
- **Primitives used:** `ArchitectureCanvas` (controlled mode, derived node list, presets, Advanced drawer, `renderPanel` with two Recharts line charts), `TradeoffMatrix`, `DesignDocCritique`, `ExerciseCard` (`estimate` + 3× `defend`).
- **Honesty rule:** Every latency, throughput and cost constant in the simulator is **indicative**. Cloud limits and prices were checked against vendor docs and blogs in Dec 2026 but change often. The UI footnote must say "indicative; verify against current docs".

---

## 1. The Mental Model (Executive Brief)

### Core problem
A distributed KV store is easy to draw: hash the key, store it on RF nodes, read a quorum. It is hard to **operate**, because nodes join, leave, pause and fail all the time. The real design is the **control plane**: who is in the cluster, who is alive, who owns which range, and how bytes move when that changes. Every one of those decisions trades **speed of reaction** against **cost of being wrong**:

| Mechanism | What it decides | Too aggressive | Too conservative |
|---|---|---|---|
| Failure detector (heartbeat timeout, phi threshold Φ) | "Is node X alive?" | GC pauses and network blips evict healthy nodes; flapping | Requests keep going to a dead node; slow failover |
| Membership change (add / remove / replace) | "Who owns range R?" | Every suspicion moves terabytes | A dead node's ranges stay at RF−1 for days |
| Gossip (fan-out f, interval I) | "How fast does everyone agree?" | Bandwidth grows with N × f; full-state digests get large | Different nodes route by different views for many rounds |
| Bootstrap / replace streaming (throttle) | "How fast do new bytes land?" | Donor nodes' client p99 explodes | Joining or replacing takes days; capacity arrives too late |
| Anti-entropy (Merkle tree depth) | "How precisely do we find divergence?" | Tree memory and build cost | One divergent key streams a whole coarse leaf (overstreaming) |

### Why naive solutions fail at scale
1. **"A node that misses 2 heartbeats is dead."** A fixed timeout ignores the link's actual jitter (cross-AZ vs same-rack) and a 10 s stop-the-world GC pause looks exactly like a crash. Phi-accrual outputs a *suspicion level* from the observed inter-arrival distribution instead, and the threshold becomes a tunable trade-off.
2. **"When we detect a failure, re-replicate immediately."** Detection is probabilistic; data movement is expensive and slow. Conflating *suspect* (route around it, hint writes: B2) with *remove* (re-own its ranges, stream its data) turns every false positive into a multi-TB streaming event. Dynamo-family systems keep permanent membership changes explicit and slow.
3. **"The observer is always healthy."** A paused or overloaded *observer* sees every peer as late. Without local-health awareness (Lifeguard; Cassandra's local-pause guard) one sick node can accuse the whole cluster.
4. **"We'll add nodes when we need capacity."** A new node must receive ≈ `total data / (N+1)` before it serves reads. At 2–16 TB per node and tens of MB/s per stream, that is hours to days, during which donors pay a streaming tax on their own p99. Bigtable, which moves no data on scale-out, still documents up to ~20 minutes under load before new nodes help.
5. **"Denser nodes are cheaper."** Fewer, fuller nodes cut the bill, and they lengthen the replace window (`data per node / rebuild rate`) during which some ranges sit at RF−1, and they leave no free disk for compaction and streaming.
6. **"Gossip is free."** Convergence takes ≈ `log_{1+f} N + ln N / f` rounds. Per-node bandwidth grows with `f × N × digest size`, so a 5,000-node ring with full-state digests spends real bandwidth just agreeing on membership.

### The 3 trade-offs interviewers actually probe
1. **Detection speed vs false-positive cost.** *Mid-level:* "heartbeat every second, timeout 5 s." *Senior/Staff:* phi-accrual per link, separate thresholds for *suspect* (cheap, routing only) and *evict* (expensive, operator or long timeout), local-health awareness for the observer, and "time to detect" = threshold time + gossip dissemination time.
2. **Time-to-capacity vs client p99 during movement.** *Mid-level:* "add nodes, the system rebalances." *Senior/Staff:* bytes to move ÷ (streams × per-stream throttle), donor-side streaming tax on p99, one-node-at-a-time joins, zero-copy streaming, and scaling *before* the peak because capacity arrives hours late.
3. **Build vs buy, with numbers.** *Mid-level:* "build it, we need control" or "DynamoDB, it's managed." *Senior/Staff:* per-month request + storage cost vs nodes × instance + cross-AZ replication traffic + on-call headcount; item-size limits (400 KB / 1 MB / 512 MB); what you must own forever (membership, bootstrap, repair, upgrades); and an abstraction layer (Netflix KV DAL) that keeps the backend swappable.

---

## 2. Interactive Simulator Spec: "Gossip Ring Lab"

One canvas: clients → token-aware coordinator → an 8-node ring spread across three AZs, with an optional ninth node joining in the centre. The user tunes the failure detector, the membership policy and the bootstrap throttle, then kills nodes, partitions an AZ or adds a node, and watches **detection time, false suspicions, re-replication traffic, time-to-join, replace window and client p99**.

Fixed model assumptions (stated in the canvas description): RF = 3, one replica per AZ, QUORUM reads and writes (each client op touches 2 replicas). Hints, read repair and quorum math are B2 and appear only as event text.

### 2.1 Nodes

The node list is **derived** from params (n9 exists only while `joining` is on).

| id | label | kind | x | y | sublabel | failable |
|---|---|---|---|---|---|---|
| `client` | Clients | client | 4 | 30 | `{qps} ops/s` | no |
| `coord` | Coordinator | lb | 14 | 50 | `token-aware · QUORUM` | no |
| `n1` | n1 | db | 60 | 10 | `AZ-a · {D} TB` | yes |
| `n2` | n2 | db | 81.2 | 21.7 | `AZ-a · {D} TB` | yes |
| `n3` | n3 | db | 90 | 50 | `AZ-a · {D} TB` | yes |
| `n4` | n4 | db | 81.2 | 78.3 | `AZ-b · {D} TB` | yes |
| `n5` | n5 | db | 60 | 90 | `AZ-b · {D} TB` | yes |
| `n6` | n6 | db | 38.8 | 78.3 | `AZ-b · {D} TB` | yes |
| `n7` | n7 | db | 30 | 50 | `AZ-c · {D} TB` | yes |
| `n8` | n8 | db | 38.8 | 21.7 | `AZ-c · {D} TB` | yes |
| `n9` | n9 (joining) | db | 60 | 50 | `AZ-c · ETA {joinTime}` | no |

Ring positions: `θ_i = −90° + (i−1)·45°`, `x = 60 + 30·cos θ`, `y = 50 + 40·sin θ`. No `capacityQps` on nodes; `simulate` sets every node's health and utilisation. No groups (AZ is in the sublabel, so the joining node in the centre doesn't sit inside a misleading box).

### 2.2 Edges

| id | from → to | async | label |
|---|---|---|---|
| `e-client` | client → coord | no | `{qps}/s` |
| `e-c-n{i}` (i = 1..8) | coord → n{i} | no | `{nodeOps_i}/s` formatted `12.3k` |
| `g-{i}` (i = 1..8) | n{i} → n{i mod 8 + 1} | yes | only `g-1` is labelled: `gossip f={f} · {I}s` |
| `s-{i}` (i = 1..8, only while joining) | n{i} → n9 | yes | `{perDonorMBs} MB/s` for donors, otherwise no edge |

Partition toggle `severs`: `e-c-n1`, `e-c-n2`, `e-c-n3`, `g-3` (n3→n4), `g-8` (n8→n1), `s-1`, `s-2`, `s-3`. Label: **"Partition AZ-a from the rest"**. The coordinator and clients are on the majority side.

Edge state: severed if either end is down or the edge is in `severs` while partitioned; `active` when it carries traffic or streaming; otherwise `idle`.

### 2.3 Controls (always visible: 5)

| # | Control | Type | Range / options | Default |
|---|---|---|---|---|
| 1 | Client ops/s | built-in `qps` slider | 10,000 – 600,000, step 10,000 | 150,000 |
| 2 | Phi threshold Φ | Slider | 1 – 16, step 0.5 | 8 (Cassandra `phi_convict_threshold` default) |
| 3 | On suspicion | Segmented | `Route around` · `Auto-evict & re-replicate` | Route around |
| 4 | Stream throttle per donor | Slider, log steps | 10, 25, 50, 100, 200, 400, 1000 MB/s | 25 (≈ Cassandra's 24 MiB/s default) |
| 5 | Add node n9 | Toggle | off / on | off |

Plus built-in click-to-fail on n1–n8 and the built-in partition toggle.

### 2.4 Advanced drawer (`<details>`, collapsed)

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Gossip cluster size N_g | Slider, log steps | 8, 16, 32, 64, 128, 256, 512, 1000, 2000, 5000 | 8 | Gossip and false-suspicion math. Label: "math only; canvas shows 8" |
| Gossip fan-out f | Slider | 1 – 8 | 1 | Gossip |
| Gossip / heartbeat interval I | Slider | 0.2 – 5 s, step 0.1 | 1.0 | Detection, gossip |
| Heartbeat jitter σ | Slider | 10 – 1,000 ms | 100 | False suspicions |
| Pause length L | Slider | 0 – 30 s, step 0.5 | 0 | False suspicions (GC / VM stall) |
| Pause rate λ | Slider | 0 – 30 per node-hour | 2 | False suspicions |
| Local health awareness | Toggle | off / on | off | Observer-side pauses (Lifeguard-style) |
| Tokens per node | Segmented | `1 token` · `16 vnodes` | 16 vnodes | Donor count, overlap set |
| Streaming path | Segmented | `Row-by-row` · `Zero-copy (whole SSTable)` | Row-by-row | Per-stream ceiling and donor cost |
| Data per node D | Slider | 0.25 – 20 TB | 2 TB | Join, replace, re-replication, Merkle |
| Node capacity C | Slider | 10,000 – 200,000 replica-ops/s | 50,000 | Utilisation, p99 |
| Node I/O budget B_io | Slider | 200 – 4,000 MB/s | 500 | Streaming tax |
| Annual node failure rate | Slider | 1 – 20 % | 5 % | Replace-window risk |
| Merkle tree depth d | Slider | 8 – 20 | 15 | Repair transfer |
| Divergent keys per range k | Slider, log steps | 0, 10, 100, 1k, 10k, 100k, 1M | 1,000 | Repair transfer |

### 2.5 State rules and math (pure, deterministic, bounded)

No randomness is needed: everything is closed-form. `simulate = makeSimulate(params)` memoized on params.

**Constants (indicative, shown in a footnote)**
```
RF              = 3
OPS_PER_REQ     = 2            // QUORUM touches 2 of 3 replicas
BASE_MS         = 0.5          // replica service time at low load
P99_FACTOR      = 4.6          // ≈ ln(100): M/M/1 sojourn p99 / mean
RHO_CAP         = 0.98         // utilisation clamp; latency ceiling = 0.5 / 0.02 × 4.6 = 115 ms
ROW_STREAM_CEIL = 50           // MB/s per stream, row-by-row path (CPU/GC bound)
PATH_COST       = { rowByRow: 2.5, zeroCopy: 1.0 }   // donor I/O+CPU cost per MB streamed
JOIN_INGEST_CAP = 1500         // MB/s a joining/replacement node can absorb
STATE_BYTES     = 100          // gossip digest bytes per endpoint (full-state digest)
ROW_BYTES       = 1_000        // average row, for the overstream ratio
TIME_CEIL_S     = 30 * 86_400  // time display ceiling (">30 d")
BYTES_CEIL_TB   = 10_000       // re-replication display ceiling (">10 PB/day")
RATE_CEIL       = 1_000_000    // suspicions/h display ceiling (">1M/h")
```

**Finite helpers**
```
finite(x, fb)      = Number.isFinite(x) ? x : fb
clamp(x, lo, hi)
Q(x)               = x ≤ −8 ? 1 : x ≥ 8 ? 0 : 0.5 · erfc(x / √2)
erfc(z), z ≥ 0     = (a1 t + a2 t² + a3 t³ + a4 t⁴ + a5 t⁵) · e^(−z²),  t = 1 / (1 + 0.3275911 z)
                     a1 = 0.254829592, a2 = −0.284496736, a3 = 1.421413741,
                     a4 = −1.453152027, a5 = 1.061405429      (Abramowitz & Stegun 7.1.26)
erfc(z), z < 0     = 2 − erfc(−z)
log1pSafe          = Math.log1p
```
Display probabilities < 1e-12 as `0`.

**Alive set and partition**
```
failed      = state.failedNodeIds ∩ {n1..n8}
alive       = {n1..n8} \ failed;     A = |alive|
majority    = partitioned ? alive \ {n1,n2,n3} : alive      // side with the coordinator
minority    = partitioned ? alive ∩ {n1,n2,n3} : ∅
serving     = majority                                     // nodes the coordinator can reach
```
If `A = 0`: every metric shows `—`, client p99 shows `unavailable`, event `All nodes down: no replica owns any range.` Short-circuit.

**1. Failure detection (Cassandra-style exponential phi)**

Cassandra models heartbeat inter-arrival as exponential with the observed mean, so `φ(t) = t / (μ · ln 10)`. The time since the last heartbeat at which φ reaches Φ:
```
μ         = I                                   // mean inter-arrival (s)
T_detect  = Φ · μ · ln 10                       // Φ = 8, I = 1 s → 18.4 s
```
Actual gaps are `Normal(μ, σ)` plus stalls of length L at rate λ. False suspicions per hour (cluster-wide, using N_g):
```
σs        = max(0.01, σ / 1000)
pGap      = Q((T_detect − μ) / σs)                              // one heartbeat arrives too late
jitterH   = N_g · (N_g − 1) · (3600 / μ) · pGap                 // every observer monitors every peer
stall     = (L + μ > T_detect) ? 1 : 0
targetH   = N_g · λ · stall                                     // a paused node is convicted by its peers
observerH = localHealth ? 0 : N_g · λ · stall · (N_g − 1)       // a paused observer convicts all peers on resume
falseH    = min(RATE_CEIL, jitterH + targetH + observerH)
```
Note for the hint: "Real Cassandra also skips convictions right after a long local pause; Lifeguard (HashiCorp memberlist) scales the observer's own timeouts by its local health. Both zero `observerH`."

**2. Gossip dissemination**
```
rounds    = ceil( ln(N_g) / ln(1 + f)  +  ln(N_g) / f )         // push-gossip estimate, indicative
convergeS = rounds · I
gossipKBs = f · N_g · STATE_BYTES / I / 1000                     // per node, full-state digests
timeToAllKnow = T_detect + convergeS                             // "time until every node has marked X down"
```
At N_g = 8, f = 1, I = 1: rounds = ceil(3 + 2.08) = 6 → 6 s. At N_g = 2000, f = 1: ceil(10.97 + 7.60) = 19 rounds; 200 KB/s per node.

**3. Consequence of a suspicion**
```
RouteAround:  reReplTBday = 0
              shunnedFrac = min(1, falseH · avgSuspicionS / 3600 / N_g),
                            avgSuspicionS = max(I, L)          // until the next heartbeat lands
AutoEvict:    every suspicion re-owns the target's ranges: stream D out, later stream D back when it rejoins
              reReplTBday = min(BYTES_CEIL_TB, falseH · 24 · 2 · D)
              clusterStreamTBday = N_g · B_io · 0.5 · 86_400 / 1e6     // half of every node's I/O budget
              saturated = reReplTBday > clusterStreamTBday
```
A shunned node's traffic goes to the other replicas; `shunnedFrac` lowers effective alive count in the load formula below: `A_eff = |serving| · (1 − shunnedFrac)`, floored at 1.

**4. Per-node load, streaming tax and p99**
```
nodeOps        = qps · OPS_PER_REQ / max(1, A_eff)           // for each serving node
donors         = joining ? (tokens = 1 ? min(RF, |serving|) : |serving|) : 0       // donors must be reachable from n9 (majority side)
perStreamCeil  = path = zeroCopy ? B_io : ROW_STREAM_CEIL
perStream      = min(throttle, perStreamCeil)
ingest         = donors = 0 ? 0 : min(donors · perStream, JOIN_INGEST_CAP)          // MB/s into n9
perDonor       = donors = 0 ? 0 : ingest / donors
taxFrac        = clamp(perDonor · PATH_COST[path] / B_io, 0, 0.9)                  // only on donor nodes
C_eff          = C · (1 − taxFrac)                                                  // ≥ 0.1 C
util_i         = nodeOps / C_eff_i
lat_i          = BASE_MS / (1 − min(util_i, RHO_CAP))
p99            = P99_FACTOR · max_i(lat_i)       // QUORUM waits for the 2nd-fastest of 3; with vnodes every request range touches donors, so the worst node dominates
p99Label       = max util ≥ RHO_CAP ? '>100 ms (saturated)' : `${p99.toFixed(1)} ms`
health_i       = failed ? 'down'
               : (partitioned ∧ i ∈ minority ∧ AutoEvict) ? 'critical'                 // alive, running its own ring
               : (partitioned ∧ i ∈ minority) ? 'degraded'                            // unreachable from the coordinator
               : util_i ≥ 1 ? 'critical' : util_i ≥ 0.8 ? 'degraded' : 'healthy'
note_i         = donor ? `streaming ${perDonor} MB/s` : undefined
n9 health      = 'degraded', note `receiving ${ingest} MB/s` (no client reads until joined)
```

**5. Time to join (n9)**
```
dataJoin   = (A · D) / (A + 1)                     // TB the new node ends up owning (all replicas, vnodes)
             // tokens = 1: dataJoin = D / 2 (it splits one neighbour's range), event about imbalance
joinS      = ingest = 0 ? TIME_CEIL_S : min(TIME_CEIL_S, dataJoin · 1e6 / ingest)
```
Defaults (A = 8, D = 2 TB, 8 donors × 25 MB/s = 200 MB/s): `dataJoin = 1.78 TB`, `joinS = 8,889 s ≈ 2.5 h`.

**6. Replace window (when ≥ 1 node is failed)**
```
replDonors  = tokens = 1 ? min(RF − 1, |serving|) : |serving|          // rebuild the dead node's data
replIngest  = min(replDonors · perStream, JOIN_INGEST_CAP)
windowS     = replIngest = 0 ? TIME_CEIL_S : min(TIME_CEIL_S, D · 1e6 / replIngest)
overlapSet  = tokens = 1 ? min(2 · (RF − 1), A − 1) : A − 1            // nodes whose failure would leave some range at 1 copy
pSecond     = 1 − exp(−overlapSet · (afr / 8760) · (windowS / 3600))
```
With vnodes the window is shorter (more donors) and the overlap set is larger (any second failure hurts some range): an honest trade-off surfaced in the event text.

Replacement streaming is assumed to start as soon as a node is failed. Its donors pay the same streaming tax as join donors: `perDonor = replIngest / replDonors`, and section 4's `taxFrac` uses it. If a join and a replacement run together, a donor's tax is the sum of both, still clamped to 0.9. With `tokens = 1`, the replacement donors are the failed node's ring neighbours (n{i−1}, n{i+1}).

**7. Partition with Auto-evict**
```
majorityReReplTB = |minority| · D                  // majority side re-creates AZ-a's ranges
minorityNeedsTB  = |majority| · D                  // minority side tries to re-create the other 5 nodes
minorityFreeTB   = |minority| · D · 1.0            // assumes disks 50% full: free space = data size
minorityOverflow = minorityNeedsTB > minorityFreeTB
```

**8. Merkle repair transfer (Advanced metric, one range of one node)**
```
Dr          = D / RF                                         // TB in the ranges this node is primary for
leaves      = 2^d
leafBytes   = Dr · 1e12 / leaves
mismatched  = leaves · (1 − exp(k · log1p(−1 / leaves)))     // expected leaves containing ≥1 divergent key
streamedTB  = min(Dr, mismatched · leafBytes / 1e12)
overstream  = k = 0 ? 1 : streamedTB · 1e12 / (k · ROW_BYTES)   // bytes moved per byte that actually differed
treeMB      = leaves · 32 / 1e6                              // per tree, 32-byte hashes
```
At D = 2 TB, d = 15, k = 1,000: leaf ≈ 20 MB, streamed ≈ 20 GB to fix ≈ 1 MB of divergent data (overstream ≈ 20,000×). At d = 10 and D = 16 TB: leaf ≈ 5.2 GB.

**Finite-values guard:** every displayed number passes `finite(x, fallback)`; times clamp to `TIME_CEIL_S` (`>30 d`); rates clamp to `RATE_CEIL` (`>1M/h`); bytes clamp to `BYTES_CEIL_TB` (`>10 PB/day`); percentages clamp to [0, 100]; divisions guard `max(1, …)` or short-circuit on 0 donors.

### 2.6 Metrics row (`CanvasMetric[]`)

| Label | Value | Tone rule | Hint |
|---|---|---|---|
| Detection time | `18.4 s + 6 s gossip` | ok ≤ 30 s total, warn ≤ 120 s, bad | Φ threshold time + rounds to spread the verdict |
| False suspicions | `0.0/h` · `128/h` · `>1M/h` | ok < 0.01, warn < 1, bad ≥ 1 | Healthy nodes convicted per hour (jitter + pauses) |
| Re-replication | `0 TB/day` · `512 TB/day (saturated)` | ok 0, warn < 1 TB, bad ≥ 1 TB | Auto-evict only: data streamed because of false suspicions |
| Gossip | `6 rounds · 0.8 KB/s` | ok ≤ 10 rounds, warn ≤ 20, bad | Per-node bandwidth with full-state digests |
| Time to join n9 | `2.5 h` · `>30 d` · `—` (not joining) | ok < 6 h, warn < 24 h, bad | dataJoin / (donors × per-stream throttle) |
| Replace window | `—` · `2.8 h · P(2nd) 0.02%` | ok < 6 h, warn < 24 h, bad | Time some ranges run at RF−1 after a node dies |
| Client p99 | `9.2 ms` · `>100 ms (saturated)` | ok < 10, warn < 25, bad ≥ 25 | Approximation: worst replica's M/M/1 p99 |
| Repair transfer | `20 GB for 1k keys (20,000×)` | ok overstream < 10×, warn < 1,000×, bad | Merkle leaf size × mismatched leaves |

### 2.7 `renderPanel`

Two small Recharts `LineChart`s side by side (stacked on narrow screens), both computed by sweeping one parameter through the same pure model:

1. **Detector frontier:** x = Φ (1 → 16, step 0.5). Left y = time-to-all-know (s), sky line. Right y (log scale, domain [0.01, 1e6]) = false suspicions/h, plotted as `max(0.01, falseH)`, rose line. `ReferenceLine` at the current Φ (amber, dashed).
2. **Throttle frontier:** x = stream throttle (10 → 1,000 MB/s, log scale, the 7 slider stops). Left y = time to join or replace (h, clamped to 720), sky. Right y = client p99 (ms, clamped to 115), rose. `ReferenceLine` at the current throttle. When neither joining nor replacing, compute as if n9 were joining and title it "if you added a node now".

### 2.8 Events (each failure explains why)

- `Φ={Φ} convicts after {T}s of silence. A {L}s pause plus the {I}s interval exceeds it, so every pause is a false suspicion.`
- `Each paused observer resumes, sees every peer as late and convicts {N_g−1} healthy nodes. Local health awareness (Lifeguard) or a local-pause guard suppresses this.`
- `Heartbeat jitter σ={σ}ms against a {T}s threshold: P(late heartbeat)={pGap}, i.e. {jitterH}/h false suspicions across {N_g} nodes.`
- `Auto-evict turned {falseH}/h false suspicions into {TB}/day of re-replication. Suspicion should only change routing; ownership changes should be explicit and slow.`
- `Re-replication demand ({TB}/day) exceeds what the cluster can stream ({cap}/day): the cluster will never finish rebalancing.`
- `n9 is joining: {dataJoin} TB from {donors} donors at {perStream} MB/s each. ETA {joinTime}. Donors spend {taxFrac}% of capacity streaming.`
- `Donor {node} is at {util}%: streaming tax ({taxFrac}%) on top of {nodeOps} ops/s pushed it past capacity. Lower the throttle or join off-peak.`
- `Row-by-row streaming caps each stream at {ROW_STREAM_CEIL} MB/s and costs 2.5× per MB on the donor. Zero-copy streams whole SSTables at disk/network speed.`
- `With 1 token per node, n9 takes half of one neighbour's range and only {RF} nodes can donate. vnodes spread both the data and the streaming.`
- `{node} is down. Rebuilding its {D} TB takes {window}; during that time some ranges have 2 of 3 copies and QUORUM has no slack. P(another overlapping node fails meanwhile) ≈ {pSecond}.`
- `vnodes: {replDonors} donors make the rebuild fast, but any of the other {overlapSet} nodes failing now leaves some range at 1 copy.`
- `AZ-a is partitioned: the coordinator still has 2 of 3 replicas for every range, so QUORUM succeeds; writes for AZ-a replicas become hints (B2).`
- `Partition + auto-evict: the majority evicts n1–n3 and starts re-creating {majorityTB} TB; the minority evicts the other 5 and tries to re-create {minorityTB} TB on 3 nodes. When the partition heals, two rings disagree about ownership.` (and `…which overflows their disks` when `minorityOverflow`)
- `Gossip at {N_g} nodes with fan-out {f}: {rounds} rounds ({convergeS}s) before every node agrees; {kb} KB/s per node in digests.`
- `Merkle depth {d} over {Dr} TB: each leaf covers {leaf}. {k} divergent keys hit {mismatched} leaves and stream {streamed} ({overstream}× the real difference).`

### 2.9 Failure presets (buttons above the canvas)

Each preset sets canvas state + chapter params and resets everything else to defaults.

| Preset | Named after | Settings | What the user sees |
|---|---|---|---|
| **"12-second GC pause"** | Stop-the-world JVM pauses convicting healthy Cassandra/Akka nodes; interview trap "why not a 5 s heartbeat timeout?" | Φ 5 (T = 11.5 s), pause L 12 s, λ 2/h, On suspicion = Auto-evict, local health off, N_g 8 | False suspicions 128/h (16 target + 112 observer), re-replication clamps to `>10 PB/day (saturated)`. Switch to Route around: 0 TB. Raise Φ to 8 (T = 18.4 s): 0/h. Turn on local health: observer term disappears. |
| **"Unthrottled bootstrap"** | "We need capacity now" during a peak; donor p99 collapse | qps 150k, Add node on, throttle 1,000 MB/s, path Zero-copy, D 2 TB | Ingest 1,500 MB/s, n9 joins in ≈ 20 min, donors pay 37.5% tax: util ≈ 120%, p99 `>100 ms (saturated)`. Drag throttle to 25: join ≈ 2.5 h, p99 back near 10 ms. The throttle frontier chart shows the knee. |
| **"Replace a 16 TB node"** | Dense-node replacement; interview trap "how long until you're back to RF=3?" | D 16 TB, tokens 1, throttle 25, Row-by-row, n3 failed | Replace window 16 TB / (2 donors × 25 MB/s) ≈ 3.7 d. Switch to 16 vnodes: 7 donors ≈ 25 h, overlap set grows from 4 to 7. Zero-copy at 200 MB/s: ≈ 3.2 h. |
| **"AZ split with auto-evict"** | Network partition between AZs meeting an eager membership policy | Partition on, On suspicion = Auto-evict, Φ 8, D 2 TB | n1–n3 `critical`; majority re-creates 6 TB, minority tries 10 TB on 3 nodes (overflow event). Switch to Route around: QUORUM still succeeds on the majority side and nothing streams. |

Exploration tip (lede text, not a preset): set N_g to 2,000 and fan-out 1, then raise fan-out to 4 and watch rounds fall while per-node gossip bandwidth rises.

---

## 3. Cloud & Open-Source Deep Comparison (`<TradeoffMatrix />`)

Axis for this chapter: **operating a KV fleet**: who handles membership and failure detection, how fast new capacity arrives, item-size ceilings, durability of an acknowledged write, and the pricing quirk that decides build vs buy. Replication RPO (B2) and placement / per-partition limits (M01) are not repeated.

### 3.1 Criteria

```ts
const criteria: TradeoffCriterion[] = [
  { key: 'membership', label: 'Membership & failure handling', description: 'Who detects failures and changes ownership' },
  { key: 'scaleOut', label: 'Scale-out mechanism' },
  { key: 'timeToCapacity', label: 'Time to new capacity', description: 'Indicative, from vendor docs' },
  { key: 'itemLimit', label: 'Max item / value' },
  { key: 'durableAck', label: 'Acked write survives node loss', kind: 'boolean' },
  { key: 'pricing', label: 'Pricing model / quirk' },
  { key: 'elasticity', label: 'Elasticity', kind: 'rating', description: '5 = add capacity in minutes, no data movement you manage' },
  { key: 'opsBurden', label: 'Ops burden', kind: 'rating', higherIsBetter: false, description: '1 = fully managed; 5 = you run membership, repair and upgrades' },
];
```

### 3.2 Options

| id | name | provider | category | membership | scaleOut | timeToCapacity | itemLimit | durableAck | pricing | elasticity | opsBurden |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `ddb` | DynamoDB (on-demand) | aws | Managed KV | Fully internal (per-partition replication groups) | Automatic partition splits; on-demand absorbs up to 2× previous peak instantly | Minutes; > 2× previous peak within 30 min can throttle (pre-warm with warm throughput) | 400 KB | true | Per request: ≈ $0.625 / M writes (1 KB), $0.125 / M strong reads (4 KB), us-east-1, after Nov 2024 cut | 5 | 1 |
| `keyspaces` | Amazon Keyspaces (for Apache Cassandra) | aws | Managed wide-column | Fully internal; no gossip, nodetool or repair exposed | Serverless, per-table capacity | Minutes | 1 MB row (metadata counts toward it) | true | Per request or provisioned; CQL-compatible but not every Cassandra feature | 5 | 1 |
| `memorydb` | MemoryDB / ElastiCache for Valkey | aws | In-memory KV | Managed primary/replica per shard, automatic failover | Online resharding (slot migration) | Minutes to hours (slot migration under load) | 512 MB value (Redis/Valkey string) | true | Node-hours. MemoryDB: multi-AZ transaction log, single-digit ms writes. ElastiCache durability (Jun 2026): sync mode loses no acked writes; async mode can lose up to 10 s | 3 | 2 |
| `cosmos` | Cosmos DB (NoSQL API) | azure | Managed KV / document | Fully internal | Automatic physical-partition splits | Minutes; raising RU/s past current partitions' max can take hours (split) | 2 MB item | true | RU/s (provisioned, autoscale, serverless); every op priced in RUs | 4 | 1 |
| `az-mi-cassandra` | Azure Managed Instance for Apache Cassandra | azure | Managed Cassandra | Real Cassandra gossip + phi; service runs Reaper repair weekly; can join a hybrid ring with on-prem nodes | You add nodes; Cassandra bootstrap streams | Hours per node (bootstrap streaming) | Cassandra limits (practical: keep partitions ≪ 100 MB) | true | VM SKU × node-hours; you still choose node count and density | 2 | 3 |
| `az-managed-redis` | Azure Managed Redis | azure | In-memory KV | Managed | Scale up / out by SKU | Minutes to hours | 512 MB value | false | Per-SKU hourly. Azure Cache for Redis retires: Enterprise tiers Mar 2027, Basic/Standard/Premium Sep 30 2028 | 3 | 2 |
| `bigtable` | Bigtable | gcp | Managed wide-column | Fully internal; nodes hold no data (Colossus), so a node is replaced without streaming | Add nodes or autoscale; tablets reassigned, not copied | Up to ~20 min under load before new nodes improve performance | Row: practical limit 100 MB (hard 256 MB) | true | Node-hours + storage; a burst shorter than the rebalance gets no benefit | 4 | 1 |
| `memorystore` | Memorystore for Valkey | gcp | In-memory KV | Managed | Change shard count (1–250 in cluster mode); cluster mode fixed at creation | Minutes; latency rises while keyspace rebalances | 512 MB value | false | Node-hours by shard size | 3 | 2 |
| `cassandra` | Apache Cassandra 4.x / 5.0 | oss | Dynamo-style wide-column | Gossip (1 s rounds) + phi-accrual (`phi_convict_threshold` 8; 10–12 suggested on cloud VMs); eviction is an operator action | `nodetool` bootstrap, one node at a time (consistent range movement); `num_tokens` 16 default since 4.0 | Hours to days per node: TB ÷ stream throttle (default ≈ 24 MiB/s per node) | 2 GB cell theoretical; keep partitions ≪ 100 MB | true | Hardware + people; cross-AZ replica traffic is billed | 2 | 5 |
| `scylla` | ScyllaDB (tablets) | oss | Dynamo-style wide-column | Raft-based topology changes instead of gossip-only | Tablets migrate per table; bootstrap and decommission can run in parallel | Vendor claim: doubling a 60-node cluster ≈ 6 h with tablets vs ≈ 120 h with vnodes | Same CQL limits as Cassandra | true | Open-source / enterprise / cloud; vendor benchmarks: verify | 4 | 4 |
| `fdb` | FoundationDB | oss | Ordered transactional KV | Coordinators + cluster controller recruit roles; data distributor moves shards automatically | Add storage processes; data distribution rebalances in the background | Hours (background shard moves) | 100 KB value, 10 KB key, 10 MB / 5 s per transaction | true | Hardware + people; strict-serializable transactions included | 3 | 4 |
| `etcd` | etcd | oss | Coordination KV (not a data store) | Raft; static or runtime-reconfigured members | Not designed to scale out writes; every member holds everything | n/a | 1.5 MiB request; 2 GB default backend quota, ≈ 8 GB suggested max | true | Hardware; it's the wrong tool for application data | 1 | 3 |

### 3.3 Notes (expandable per row; render all)

- **DynamoDB:** You don't operate membership, bootstrap or repair at all, which is the whole build-vs-buy argument. On-demand tables absorb up to double their previous peak; a launch-day spike beyond that within 30 minutes can throttle unless you pre-warm (warm throughput). The November 2024 cut halved on-demand request prices, making on-demand cheaper than provisioned for many spiky workloads; steady high-QPS workloads still favour provisioned + reserved capacity. 400 KB items push large values to S3 with a pointer.
- **Amazon Keyspaces:** CQL wire-compatible, so the Cassandra drivers work, but there is no gossip, no nodetool and no repair to run. The 1 MB row limit counts column and clustering metadata, TTLs and timestamps. Check feature gaps (e.g. some CQL features) before a lift-and-shift.
- **MemoryDB / ElastiCache for Valkey:** MemoryDB writes to a multi-AZ transaction log before acknowledging, so write latency is single-digit ms while reads stay sub-ms. ElastiCache added durability in June 2026 with a sync mode (no acked-write loss) and an async mode (microsecond writes, up to 10 s loss); durability is node-based only. Online resharding moves slots; a multi-MB "big key" stalls migration (M01).
- **Cosmos DB:** Item cap is 2 MB. Raising provisioned RU/s beyond what the current physical partitions can serve triggers splits that can take hours, which is the managed-service version of "capacity arrives late". Placement and RU-per-partition limits are in M01's matrix; not repeated here.
- **Azure Managed Instance for Apache Cassandra:** Real Apache Cassandra, so gossip, phi, bootstrap and streaming behave exactly as in the simulator. The service automates Reaper repair (weekly) and patching, and can extend an existing on-prem ring (hybrid) because it speaks gossip. You still own node sizing and density decisions.
- **Azure Managed Redis:** The successor to Azure Cache for Redis. New Enterprise-tier creation was blocked from April 2026 with retirement around March 31, 2027; Basic/Standard/Premium retire September 30, 2028. A build-vs-buy decision on Azure today should assume Managed Redis.
- **Bigtable:** Compute and storage are separated: nodes serve tablets stored in Colossus, so adding or replacing a node moves no bytes, only tablet assignments. Even so, Google documents up to ~20 minutes under load before added nodes help, and warns that a short burst may be over before the rebalance finishes. A single hot row still lands on one node (M01).
- **Memorystore for Valkey:** Cluster mode enabled supports 1–250 shards; cluster mode can't be changed after creation. Scaling in fails if the smaller shard count can't hold the data. Expect higher latency while the keyspace rebalances.
- **Apache Cassandra:** The reference implementation of this chapter. Gossip runs every second; the phi detector convicts at Φ = 8 by default (DataStax suggests 10–12 on EC2). `num_tokens` dropped from 256 to 16 in 4.0 with `allocate_tokens_for_local_replication_factor` for balance. Bootstraps are serialised by default (`cassandra.consistent.rangemovement`) because overlapping range movements can break consistency. 4.0 zero-copy streaming sends whole SSTables when they fall entirely inside the transferred range, making streaming disk/network-bound (≈ 5× faster in the project's benchmarks).
- **ScyllaDB:** Tablets replace static vnode ownership with small per-table units that migrate independently, so new nodes start serving after the first tablet arrives and bootstrap/decommission can overlap. Topology changes go through Raft rather than gossip alone. Speed figures are vendor benchmarks; treat them as directional.
- **FoundationDB:** Not Dynamo-style: a strict-serializable ordered KV with an automatic data distributor. Its hard limits (100 KB values, 10 MB and 5 s per transaction) shape the data model; large values are chunked by the layer above.
- **etcd:** Included as the anti-pattern. Every member stores the full keyspace and every write goes through Raft; the default backend quota is 2 GB (≈ 8 GB suggested maximum). Use it for membership and config of your KV store, never as the store.

Footnote: `Limits and prices checked Dec 2026 against vendor docs and blogs; indicative, verify against current docs. Ratings are the author's judgement.`

---

## 4. AI-Systems Angle (concise; render in the Cloud & AI tab)

- **Distributed KV-cache pools for LLM serving:** Disaggregated serving systems (e.g. Mooncake-style prefill/decode split, LMCache-style offload) keep transformer KV-cache blocks in a cluster-wide DRAM/SSD store keyed by prefix hash. That store has this chapter's problems exactly: membership of cache nodes, failure detection (a false "dead" verdict throws away gigabytes of reusable cache), and warm-up of a new node, which starts with a 0% hit rate.
- **Feature-store online stores:** The online tier of a feature store is a KV store (DynamoDB, Redis/Valkey, Bigtable, Cassandra) read on every inference request. Bootstrap streaming p99 tax shows up directly as model-serving tail latency; large embedding values collide with item limits (400 KB / 1 MB).
- **Training-cluster failure detection:** Collective-communication timeouts on a GPU job are a fixed-timeout failure detector. Too short and a transient NIC stall kills a multi-thousand-GPU job (an expensive false positive, like auto-evict); too long and a dead rank idles the whole job. Gray failures (slow GPU, flaky link) need Lifeguard-style health scoring rather than binary heartbeats.
- **Vector database node rebalancing:** Adding a query node to a sharded vector DB means streaming index segments (often GBs each) and rebuilding or loading the index before it serves: the same time-to-capacity vs donor-p99 trade-off, with index build time added.
- **Agent and session memory:** Conversation state and agent memory are KV workloads with spiky growth. Build vs buy usually lands on a managed KV plus object storage for large blobs; the per-item limit, not throughput, is often the first constraint.

---

## 5. Flawed Design Doc Exercise

### 5.1 The RFC (≈300 words; render with `DesignDocCritique`)

**Title:** RFC-088: Kestrel, an in-house key-value store for cart and session data · **Author:** Marcus O. (Storage Infrastructure) · **Status:** In review · **Date:** 2026-11-18 · **Reviewers:** SRE, Platform Architecture, Finance

**Context**
Cart and session data lives in a vendor KV service whose bill grew 4× this year. Kestrel is a Dynamo-style store built on RocksDB with RF = 3 across three AZs and QUORUM reads and writes. Clients use a token-aware library that routes each key to its replicas directly.

**Membership and failure detection**
Nodes discover each other through a gossip protocol seeded from a static list of three hosts. **[F1]** *Each node pings three random peers every second; a peer that misses two consecutive pings is declared dead by the observing node, which removes it from the ring and starts re-replicating its ranges immediately.* Removed nodes rejoin automatically once they respond again.

**Capacity plan**
Peak load is 400k ops/s with 1 KB values. **[F2]** *To minimise node count, each node stores 16 TB on local NVMe, and we add nodes when any disk reaches 85% full.* This gives us nine nodes on launch day.

**Scaling out**
Before Black Friday we expect to double capacity. **[F3]** *All new nodes will be added at the same time, and bootstrap streaming runs unthrottled so new capacity comes online as fast as possible.* Clients pick up the new ring from gossip within seconds.

**Anti-entropy**
Replicas exchange Merkle trees per token range to find and repair divergence. **[F4]** *We use a tree depth of 10 to keep repair memory small on 16 TB nodes.* Repairs are scheduled by the existing cron service.

**Rollout**
Shadow writes from the vendor service for one month, compare reads on 1% of traffic, then migrate by key prefix. Rollback is a client flag.

(Builder note: split the plain sentences into segments of similar length so the four flawed sentences don't stand out. Flaw segments are exactly the italic sentences above.)

### 5.2 Flaws and Staff-level review comments

| id | Location | Title | Severity | Category |
|---|---|---|---|---|
| F1 | Membership and failure detection, sentence 2 | Fixed 2-second timeout that evicts and re-replicates on one observer's verdict | critical | Failure detection |
| F2 | Capacity plan, sentence 2 | 16 TB nodes filled to 85% | critical | Capacity planning |
| F3 | Scaling out, sentence 1 | Concurrent, unthrottled bootstraps | major | Bootstrap / streaming |
| F4 | Anti-entropy, sentence 2 | Merkle depth 10 over 16 TB (overstreaming) | major | Anti-entropy |

**F1 · Fixed timeout + single-observer eviction (critical)**
*Comment:* Two missed 1 s pings is a 2 s fixed timeout, and a 3 s GC pause or a cross-AZ blip crosses it. Worse, the verdict comes from one observer and immediately changes ownership: every false positive streams a node's data to new owners and back again when it "rejoins automatically", so at 16 TB per node a single flapping node means tens of TB of churn. A paused *observer* will accuse every peer it pings. You've wired detection noise straight into data movement.
*Fix:* Use an adaptive detector (phi-accrual over observed inter-arrival, or SWIM with indirect probes, suspicion state and Lifeguard-style local health). Let suspicion only change routing (coordinators skip the node; writes become hints per B2). Make ownership changes explicit: operator-initiated or after a long, multi-observer confirmation (tens of minutes), and replace a dead node in place rather than re-sharding around it.

**F2 · 16 TB per node at 85% (critical)**
*Comment:* Density sets your recovery time. Rebuilding a 16 TB node at a realistic 100–200 MB/s aggregate takes roughly 1–2 days, and every range it held runs at 2 of 3 copies with zero QUORUM slack for that whole window. At 85% full there is no room for compaction (size-tiered compaction can temporarily need as much free space as the data it merges) or for receiving streamed data, so the trigger fires exactly when you can least afford to add a node. Nine nodes also means losing one is 11% of capacity.
*Fix:* Size by the replace window, not disk price: pick density so a node rebuilds within your RF−1 risk budget (e.g. ≤ 4 h → ~2–4 TB/node), target ≤ 50–60% disk fill, and trigger scale-out on projected days-to-threshold, including the bootstrap duration.

**F3 · Concurrent, unthrottled bootstraps (major)**
*Comment:* Joining several nodes at once makes their range movements overlap; Cassandra refuses this by default because a key can briefly have the wrong replica set and QUORUM reads can miss acknowledged writes. Unthrottled streaming also runs on the donors, which are your already-busy production nodes during a pre-peak ramp, so client p99 degrades exactly while you're trying to add headroom. "Clients pick up the ring within seconds" ignores that a joining node doesn't serve reads until its streams finish.
*Fix:* Join one node at a time (or use a system with tablet-level, Raft-coordinated movement), throttle per-donor streaming against a p99 SLO, start weeks before the peak, and track "capacity online" from stream completion, not from node launch.

**F4 · Merkle depth 10 over 16 TB (major)**
*Comment:* Depth 10 is 1,024 leaves. Over roughly 5 TB of primary ranges per node that's ≈ 5 GB per leaf, so one divergent 1 KB row causes a 5 GB stream, and a few thousand scattered mismatches stream nearly the whole range. Repair becomes the largest network consumer in the cluster and competes with bootstrap streaming. You saved megabytes of tree memory and pay terabytes of transfer.
*Fix:* Size leaves, not depth: choose depth so a leaf covers tens of MB or less (depth 15–20, or split repair into sub-ranges each with its own tree), use incremental repair so already-repaired SSTables are skipped, and monitor bytes streamed per repair as a first-class metric.

---

## 6. Interview Drills & Back-of-the-Envelope Calculator

### 6.1 Estimation exercise (`kind: 'estimate'`, id `mastery-02-distributed-kv-store-build-vs-buy`)

**Title:** Size a self-hosted KV fleet and price it against DynamoDB.

**Givens**
- 40 TB of logical data, RF = 3.
- Each node has 7.5 TB of NVMe; keep disks ≤ 50% full for compaction and streaming headroom.
- Peak 600,000 client ops/s; QUORUM means each op touches 2 replicas. One node sustains 60,000 replica-ops/s at target utilisation.
- A replacement node rebuilds at 400 MB/s aggregate.
- Average load 300,000 ops/s, 20% writes, 80% strongly consistent reads, items ≤ 1 KB. Month = 30 days.
- DynamoDB on-demand (indicative, us-east-1): $0.625 per million write units, $0.125 per million read units, storage $0.25/GB-month (billed once, replicas included).
- Self-hosted: $2,000 per node-month all-in (instance + EBS/backup), 2 engineers at $20,000/month each for on-call and operations. Cross-AZ traffic $0.02/GB (both directions); each write sends 2 cross-AZ replica copies.
- Decimal units (1 TB = 1,000 GB = 1e6 MB).

**Inputs**

| id | Label | Unit | Answer | Tolerance | Hint |
|---|---|---|---|---|---|
| `storageNodes` | Nodes needed for storage | nodes | 32 | 1.2 | 40 × 3 TB / (7.5 TB × 0.5) |
| `throughputNodes` | Nodes needed for peak throughput | nodes | 20 | 1.2 | 600k × 2 / 60k |
| `replaceHours` | Hours to rebuild one node at the chosen size | h | 2.6 | 1.5 | 120 TB / 32 nodes = 3.75 TB at 400 MB/s |
| `dynamoMonthly` | DynamoDB on-demand monthly cost | $ | 184960 | 1.5 | Write units + read units per month + storage |
| `selfMonthly` | Self-hosted monthly cost | $ | 110220 | 1.5 | Nodes + people + cross-AZ replication |

**Step-by-step solution**
1. Storage: `40 TB × 3 = 120 TB` replicated; usable per node `7.5 × 0.5 = 3.75 TB`; `120 / 3.75 = 32` nodes.
2. Throughput: `600,000 × 2 = 1.2M` replica-ops/s; `1.2M / 60,000 = 20` nodes. Storage sets the count: `max(32, 20) = 32`. (Say it: this is a storage-bound fleet, so denser nodes are tempting, and they lengthen step 3.)
3. Replace window: `120 TB / 32 = 3.75 TB` per node; `3,750,000 MB / 400 MB/s = 9,375 s ≈ 2.6 h` at RF−1.
4. DynamoDB: month = `2,592,000 s`. Writes: `60,000/s × 2.592e6 = 155,520 M` × $0.625 = **$97,200**. Reads: `240,000/s × 2.592e6 = 622,080 M` × $0.125 = **$77,760**. Storage: `40,000 GB × $0.25 = $10,000`. Total ≈ **$184,960/month**.
5. Self-hosted: nodes `32 × $2,000 = $64,000`; people `$40,000`; cross-AZ: `60,000 writes/s × 1 KB × 2 copies = 120 MB/s` → `120 × 2.592e6 / 1,000 = 311,040 GB × $0.02 ≈ $6,220`. Total ≈ **$110,220/month**.
6. Staff sanity check: self-hosting looks ≈ 40% cheaper, but (a) eventually consistent reads halve the DynamoDB read line, (b) provisioned capacity with reserved pricing for this steady load can cut the request lines substantially, (c) the people line is a floor, not an estimate, since an on-call rotation needs more than two engineers, and (d) you also inherit upgrades, repair, capacity lead time and incident risk. At this scale it's close to a wash; build only for a requirement the managed service can't meet (latency, item size, cost at 10× scale, data residency), and keep a KV abstraction layer so you can switch later.

### 6.2 Defend exercises (`kind: 'defend'`)

**D1 · `mastery-02-distributed-kv-store-failure-detector` (staff)**
*Prompt:* "Why not just mark a node dead after 5 seconds without a heartbeat? And what should the cluster do once it decides a node is dead?"

| Criterion | Mid-level answer | Senior/Staff signal |
|---|---|---|
| Detector design | "5 s is fine, maybe 10 s." | A fixed timeout can't fit both same-rack and cross-AZ links or GC pauses. Phi-accrual adapts to each link's observed inter-arrival; SWIM adds indirect probes and a suspicion state before declaring failure. |
| Observer health | — | A paused or overloaded observer sees everyone as late. Lifeguard-style local health (or a local-pause guard) scales the observer's own timeouts; >50× fewer false positives in HashiCorp's results. |
| Action on suspicion | "Re-replicate its data to other nodes." | Two tiers: suspicion changes routing only (hints, B2); ownership change is explicit, slow, and multi-observer. Replace a dead node in place rather than re-sharding. |
| Quantified trade-off | — | Detection time = threshold time + gossip dissemination (≈ `log_{1+f} N + ln N / f` rounds). Cost of a false positive (TB streamed, p99) vs cost of slow detection (requests to a dead node, mostly masked by QUORUM). |

*Red flag:* "Lower the timeout to 1 s so failover is faster."

*Model answer:* A fixed timeout treats a GC pause, a cross-AZ blip and a crash the same way. I'd use phi-accrual per peer (Cassandra's default threshold of 8 means roughly 18 s of silence at 1 s gossip) or SWIM with indirect probes and suspicion, plus local-health awareness so a sick observer can't accuse everyone. Detection only affects routing: coordinators skip the suspected node and hint its writes, and QUORUM masks one slow replica. Removing a node from ownership is a separate, deliberate operation, because each eviction streams terabytes and a false one doubles that when the node returns. I'd tune Φ by looking at both sides: time-to-detect including gossip rounds, and false convictions per day from observed pause distributions.

**D2 · `mastery-02-distributed-kv-store-scale-before-peak` (core)**
*Prompt:* Your 12-node Cassandra-style cluster is at 70% CPU with 3 TB per node. Black Friday is in 3 days and you need 50% more capacity. Walk through the plan.

| Criterion | Mid-level answer | Senior/Staff signal |
|---|---|---|
| Time math | "Add 6 nodes, it rebalances." | Each join moves ≈ `36 TB / 13 ≈ 2.8 TB`; at 8 donors × 25 MB/s ≈ 4 h, and joins are serialised: 6 nodes ≈ 24 h before any throttle increase. It fits in 3 days only if started now. |
| Donor impact | — | Streaming runs on donors already at 70% CPU; raising the throttle trades join time for p99. Join off-peak, watch p99 per donor, use zero-copy streaming where SSTables allow. |
| Alternatives | — | Vertical scale (bigger instances, replace-in-place), add a cache tier for read-heavy keys (M03), shed non-critical traffic; on managed services: pre-warm (DynamoDB warm throughput) or add Bigtable nodes a day early because rebalancing still takes ~20 min. |
| Risk | — | Concurrent bootstraps are refused for consistency; disk headroom on joiners and donors; capacity counts as online only after streams finish. |

**D3 · `mastery-02-distributed-kv-store-build-vs-buy` (staff)**
*Prompt:* The team proposes building a Dynamo-style KV store for a 2M ops/s session service with 1–20 KB values instead of using DynamoDB or Redis/Valkey. Defend your recommendation.

| Criterion | Mid-level answer | Senior/Staff signal |
|---|---|---|
| Cost with numbers | "Building is cheaper, no vendor margin." | Request + storage cost vs node-months, cross-AZ replication traffic and on-call headcount; on-demand vs provisioned + reserved; shows where the curves cross. |
| What you own forever | — | Membership, failure detection, bootstrap and replace runbooks, repair, upgrades, capacity lead time, incident response; Kestrel's RFC flaws are exactly these. |
| Fit | — | Session data is ephemeral and latency-sensitive: an in-memory KV with durability options (MemoryDB / ElastiCache durable mode / Managed Redis) may fit better than either; 400 KB / 1 MB item limits vs value sizes. |
| Keep the option | — | A KV abstraction layer (Netflix KV DAL: namespaces mapped to backing stores, chunking large values) lets you start managed and move backends without rewriting callers. |

*Red flag:* "We need full control" with no requirement attached.

---

## 7. Verified Reading Room

All URLs were verified by web search on 2026-12-02. None repeat earlier chapters' readings (Dynamo paper, Discord, GitHub 2018, Cloudflare 2020, AWS retries/jitter, PBS, DynamoDB ATC'22, Notion, Shard Manager, bounded loads, shuffle sharding).

1. **Hayashibara, Défago, Yared, Katayama, "The φ Accrual Failure Detector" (SRDS 2004; JAIST tech report IS-RR-2004-010)**
   https://dspace.jaist.ac.jp/dspace/handle/10119/4784
   *Takeaway:* Instead of a binary alive/dead verdict from a fixed timeout, the detector outputs a continuous suspicion level φ computed from the observed distribution of heartbeat arrivals, and each application picks its own threshold. That separation is why Cassandra and Akka can tune detection speed against false positives per deployment instead of hard-coding a timeout.

2. **Das, Gupta, Motivala, "SWIM: Scalable Weakly-consistent Infection-style Process Group Membership Protocol" (DSN 2002)**
   https://research.google/pubs/swim-scalable-weakly-consistent-infection-style-process-group-membership-protocol (PDF: https://courses.grainger.illinois.edu/cs425/fa2022/dsn02-SWIM.pdf)
   *Takeaway:* SWIM separates failure detection (randomised direct and indirect probes) from dissemination (membership updates piggybacked on probe traffic), so per-member load and expected detection time stay constant as the group grows. Its suspicion sub-protocol, which lets a suspected member refute before being declared failed, is the basis for HashiCorp memberlist (Consul, Nomad) and similar libraries.

3. **HashiCorp, "Making Gossip More Robust with Lifeguard" and Dadgar, Phillips, Currey, "Lifeguard: Local Health Awareness for More Accurate Failure Detection" (2017)**
   https://www.hashicorp.com/blog/making-gossip-more-robust-with-lifeguard (paper: https://arxiv.org/abs/1707.00788)
   *Takeaway:* In production SWIM, slow message processing on an overloaded or paused *observer* caused healthy members to be marked failed. Letting each node score its own local health and stretch its timeouts and suspicion windows accordingly cut false positives by more than 50× without slowing detection of real failures.

4. **Apache Cassandra blog, "Hardware-bound Zero Copy Streaming in Apache Cassandra 4.0" (2018)**
   https://cassandra.apache.org/_/blog/Hardware-bound-Zero-Copy-Streaming-in-Apache-Cassandra-4.html
   *Takeaway:* Bootstrap and repair streaming used to deserialise and re-serialise every partition, which made it CPU- and GC-bound on both ends. Streaming entire SSTables that fall inside the transferred range with zero-copy transfer makes streaming disk/network-bound (≈ 5× faster in the follow-up benchmark post), which directly shortens time-to-join and replace windows.

5. **Netflix Technology Blog, "Introducing Netflix's Key-Value Data Abstraction Layer" (2024)**
   https://netflixtechblog.com/introducing-netflixs-key-value-data-abstraction-layer-1ea8a0a11b30
   *Takeaway:* Netflix put a single KV API (a two-level map: hashed record id → sorted map of byte keys and values) in front of multiple backing stores such as Cassandra and EVCache, configured per namespace, with support for large values. This worked because hundreds of teams stopped coding against storage-engine specifics, so the platform team could change backends, add caching and enforce good practices without application rewrites: the build-vs-buy decision becomes reversible.

Supplementary (verified, optional links):
- Cloudflare, "Introducing Quicksilver: Configuration Distribution at Internet Scale" (2020): https://blog.cloudflare.com/introducing-quicksilver-configuration-distribution-at-internet-scale/ (replacing Kyoto Tycoon, which they had run with fsync disabled under heavy writes, with an LMDB-based replicated KV; a build decision driven by write durability and fan-out to thousands of machines).
- ScyllaDB, "Why ScyllaDB is moving to a new replication algorithm: Tablets" (2023): https://www.scylladb.com/2023/07/10/why-scylladb-is-moving-to-a-new-replication-algorithm-tablets (vendor post on why static vnode ownership makes scaling serial).
- Google Cloud, "Bigtable: scaling" docs: https://docs.cloud.google.com/bigtable/docs/scaling (the "up to 20 minutes under load" rebalance note).

---

## 8. Builder notes and deliberate deviations

- Suggested tabs (`storageKey: 'mastery-02-distributed-kv-store'`): **Core & Simulator** · **Cloud & AI Map** · **Design Doc Critique** · **Interview Drills** · **Reading Room**.
- Critique `storageKey`: `mastery-02-distributed-kv-store-rfc088`.
- The canvas shows 8 nodes, but gossip and false-suspicion math use the Advanced `N_g` so users can explore 5,000-node behaviour without drawing it. The Advanced label must say so.
- The phi detector uses Cassandra's exponential model (`T = Φ · μ · ln 10`) for the threshold, while simulated gaps are Normal(μ, σ) plus stalls. This is deliberate: it shows that jitter alone rarely trips a sane Φ, and pauses do. The original paper's Normal-distribution φ is mentioned in the reading, not modelled.
- Gossip rounds use the push-gossip estimate `log_{1+f} N + ln N / f`; mark it indicative. Push-pull and SWIM piggybacking converge faster.
- Merkle repair is a metric plus event only (no canvas element), to stay clear of B2's repair-cadence and `gc_grace` lesson. Repair *scheduling* is never discussed.
- Hinted handoff and QUORUM semantics appear only in event text with a "(B2)" reference.
- The matrix includes Cosmos DB and Bigtable again on a new axis (scale-out time, item limit), as allowed by the ROADMAP rule.

### Build deviations (recorded at build time, 2026-12-02)

- **Overlap set** uses `vnodes ? A : min(2·(RF−1), A)`, where A already excludes the dead node. The formula's `A − 1` would give 6, not the 7 the "Replace a 16 TB node" preset promises ("grows from 4 to 7").
- **`shunnedFrac` applies in both modes**, not only Route around: an evicted node also stops serving, and leaving it out would make Auto-evict look better on p99.
- **n9 is drawn at (62, 61)**, not the ring centre (60, 50): the coordinator→n3 edge runs along y = 50, so the centre would make it look like coordinator→n9.
- **Join donors with 1 token** are the first RF reachable ring nodes (n1, n2, n3 unpartitioned; n4, n5, n6 when AZ-a is cut off). Only those get stream edges; with vnodes all 8 get edges and non-donors are idle.
- **Minority-side (partitioned) nodes** carry no client load and show no utilisation; client ops spread over the majority side only. In the "AZ split" preset this pushes n4–n8 to 120% at the default 150k ops/s, which the model reports honestly with an extra event.
- **Extra events** beyond §2.8, each explaining a state the model can reach:
  - when a non-donor node is past capacity (survivors absorbing a lost AZ)
  - when two or more AZs have unreachable replicas (QUORUM fails for some keys, B2)
  - when the shunned fraction is ≥ 1%
  - when local health awareness is on, the §2.5.1 hint text
- **Event grouping:** donor-overload events for nodes with identical utilisation and tax are merged into one line.
- **Third defend drill id** is `mastery-02-distributed-kv-store-build-vs-buy-defend`: the spec reused `…-build-vs-buy`, the estimate's id, and both would share one `localStorage` key with incompatible shapes.
- **Tab label** is "Real-World Blogs" (the lab-wide tab name) instead of "Reading Room"; the section inside is still titled "Verified reading room".
