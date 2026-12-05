# Spec: M15 · Consensus, Leases & Fencing (Raft)

- **Slug / chapter id:** `mastery-15-consensus` → `src/chapters/mastery/15-consensus/` (`index.tsx`, `sim.ts`, `data.tsx`, `Simulator.tsx`).
- **Type:** Primitive → pressured by `mastery-16-job-scheduler` (launch-intent records, at-least-once launch, idempotent jobs, top-of-hour herd and catch-up policy are built there with Raft as a black box; here the protocol, leases and fencing are built and the scheduler is named only).
- **Synthesized sources:** DDIA 2nd Ed Ch 9 The Trouble with Distributed Systems (process pauses, unreliable clocks, "the truth is defined by the majority", fencing tokens) and Ch 10 Consistency and Consensus (linearizability, consensus, coordination services) · Petrov *Database Internals* Ch 10 Leader Election (bully, invitation, ring; split brain) and Ch 14 Consensus (Paxos, Multi-Paxos, Raft, ZAB, membership) · Vitillo *Understanding Distributed Systems* (2nd ed) Ch 9 Leader Election (leases, fencing) and Ch 10 Replication (Raft log replication, commit index) · Google SRE book Ch 23 Managing Critical State (distributed consensus for reliability, quorum placement, leases, throughput limits of consensus).
- **3-Lens angle:** FAANG = Chubby is a 5-replica Paxos cell giving coarse-grained locks with **sequencers** (lock name + mode + generation number) that downstream servers check, a 12 s default session lease with a 45 s grace period, and a lock-delay of up to one minute for clients that can't check sequencers *(verified, Chubby OSDI 2006)*; Spanner runs a Paxos group per split, so every cross-region write pays a quorum RTT *(unverified detail, from memory)*. Data/Infra = Kafka replaced ZooKeeper with a 3–5 node Raft controller quorum (KRaft) because a newly elected ZooKeeper-era controller had to reload all metadata before it could act, while Raft standbys already hold the log *(verified, KIP-500)*; Kafka 4.0 (March 2025) is KRaft-only *(verified)*. SaaS = Don't implement consensus. Use etcd, ZooKeeper, a cloud lease primitive, or a database row with a monotonically increasing **term column checked on every protected write**. Jepsen showed etcd 3.4.3 locks do not give mutual exclusion (≈18% of acknowledged updates lost with 2 s TTLs and pauses) even though etcd's key-value operations were strict serializable *(verified, Jepsen 2020)*; Redlock can't produce fencing tokens and depends on bounded pauses and clocks *(verified, Kleppmann 2016)*.
- **Overlap boundary (enforced):**
  - Naive vs quorum-based failover arbiters, unfenced *database* failover, acked writes lost on async failover and LWW on wall clocks are `ddia-05-replication` / `ddia-06-replication`. This chapter goes **inside the protocol**: terms, randomized election timeouts, vote persistence, log matching, commit index, lease-read vs ReadIndex safety, PreVote / CheckQuorum, and membership changes. Fencing here is **the consensus term (or etcd revision / Chubby sequencer) carried to and checked by the protected resource**, not "STONITH the old primary".
  - Phi-accrual / SWIM / Lifeguard failure detection and gossip membership are `mastery-02-distributed-kv-store`. Here failure detection is only Raft's heartbeat + randomized election timeout.
  - Clock mechanics (NTP step vs slew, leap smear, TrueTime commit wait, HLC) are `mastery-07-clocks-and-ids`. Here a clock appears only as **"the leader measures its lease on a clock that may run slow or stop"**; drift is a single slider, not re-derived.
  - The Redis `SET NX` lease lock as a booking guard is `mastery-10-reservation-system` (it deferred fencing to this chapter). Here Redlock is matrixed and named in a drill; no RFC flaw repeats "Redis lock as the only guard".
  - Launch intent, double-launch vs skipped runs, idempotent jobs, launch jitter and catch-up policy are `mastery-16-job-scheduler`. This chapter's side-effect writer is a generic "leader-only writer"; the RFC is a shard-assignment controller, not a scheduler.
  - 2PC over Paxos groups (Spanner) and coordinator failure are `mastery-17-distributed-transactions`. Spanner appears here only for leader leases and Paxos-per-split placement.
  - RFC flaws must not be any already in the Continuity Ledger (RYW, random-replica reads, unmonitored lag, failover without fencing, acked writes lost on failover, LWW on app clocks, LOCAL_QUORUM, LWW inventory counter, retry storm, quarterly repair vs `gc_grace`, mod-N, hot counter row, timestamp row key, async global index, fixed 2 s failure-detector timeout, 85%-full nodes, unthrottled bootstraps, Merkle depth, TTL cliff, delete race, load-bearing cache, read-hot key, shared FIFO fan-out, hydrated timelines, offset pagination, unfollow filtering, `acks`/minISR, auto-commit, poison retry, short retention, pseudo-priority, shared provider quota, per-enqueue UUID dedup, quiet-hours wave, random worker ids, clock rollback, id-as-causal-order, UUIDv4 clustered PK, hard-kill deploy, presence N², delivered-on-write, CPU-autoscaled gateways, ORM lost update, write skew, statement retry, long snapshot on primary, Redis lease lock, LIMIT 1 FOR UPDATE, cron hold expiry, retry without idempotency key, RS over 3 AZs, signed-URL cache key, `/*` purge, GeoDNS TTL, single PUT, whole-file spot tasks, non-idempotent segment keys, full ladder forever, timeout inversion, unbounded FIFO, shared thread pool, CPU paging, fixed windows, central Redis limiter, per-region full limit, billing from limiter counters, queue-on-LSM tombstones, stall triggers disabled, non-HOT index churn, `fsync = off`, hash by metric name, high-cardinality labels, averaged p99s, self-monitoring loop).
  - Readings must not be: GitHub 2018, Cloudflare 2020 Byzantine, Dynamo, Discord trillions, AWS retries, or any source in the Continuity Ledger. Kleppmann "How to do distributed locking" was reserved for M15 by `mastery-10` and is used here. Howard & Abraham's PreVote/CheckQuorum post is cited only as **supplementary** because its motivating incident is the excluded Cloudflare 2020 outage; the chapter cites it for the protocol mechanism, not the incident.
- **Primitives used:** `ArchitectureCanvas` (controlled mode, 4 presets, Advanced drawer with three sub-groups, `renderPanel` with a leadership timeline strip + one Recharts time chart), `TradeoffMatrix` (with `category`), `DesignDocCritique`, `ExerciseCard` (`estimate` + `mcq` + 3× `defend`).
- **Honesty rule:** Every constant (RTTs, fsync, leader capacity, side-effect queue, jitter) is **indicative**. Facts marked *(verified Dec 2026)* were read from the source in this session; *(unverified)* facts come from memory and must be checked before the matrix ships. The UI footnote says "indicative; verify against current docs". The simulator is a closed-form model of **one fault at t = 10 s** evaluated over a 60 s horizon (partition heals at t = 40 s); it is not a message-level Raft implementation.

---

## 1. The Mental Model (Executive Brief)

### Core problem
Several nodes must agree on **one ordered log** (and therefore one leader at a time per term) while any minority may crash, pause, or be cut off, and while nobody can tell a slow node from a dead one. Raft's answer, in five rules:

| Mechanism | Rule | What it buys |
|---|---|---|
| **Terms** | Monotonic epoch number; every message carries it; a node that sees a higher term steps down. At most one leader is **elected** per term (each node votes once per term, vote persisted before replying). | A deposed leader learns it's deposed the first time it talks to anyone newer. |
| **Randomized election timeout** | A follower that hears no heartbeat for a random time in `[ET, 2ET]` becomes a candidate. | Usually one candidate wins before others time out; split votes become rare. |
| **Log matching + election restriction** | A follower accepts an entry only if its previous entry (index, term) matches; a candidate wins only if its log is at least as up to date as a majority's. | A new leader always has every committed entry. |
| **Commit index** | An entry is committed once stored on a majority (and, for safety, the leader only counts replicas for entries of its *own* term). | Commit latency = the `(Q−1)`-th fastest follower ack + fsync. |
| **Membership change** | Change voters via joint consensus (`C_old,new` needs a majority of **both**) or one server at a time. | Old and new majorities always overlap, so two leaders can't be elected in one term. |

What Raft does **not** give you:
- **Linearizable reads for free.** A leader that has been deposed but doesn't know it will happily answer reads from its local state. You need a log read (slow), **ReadIndex** (confirm leadership with a heartbeat round, then read), or a **leader lease** (no round trip, but correctness now depends on clocks).
- **Exclusive side effects outside the log.** Raft guarantees one leader *per term*, but two nodes can each *believe* they are leader at the same instant (old term and new term). Anything the leader does outside the replicated state machine (writes to S3, a database, a payment API) must carry the term as a **fencing token** that the resource checks.

### Why naive solutions fail at scale
1. **"Leader election gives me mutual exclusion."** It gives at most one leader *per term*. A leader that pauses for 15 s (GC, VM freeze, page faults, SIGSTOP) wakes up, still believing it leads, and finishes the work it started. Kleppmann's example: client 1 pauses, its lease expires, client 2 writes with token 34, client 1 wakes and writes with token 33; only a storage-side check rejects it *(verified, Kleppmann 2016)*. Checking "am I still leader?" right before the write doesn't help, because the pause can fall between the check and the write *(verified)*.
2. **"Locks from etcd/ZooKeeper are safe because those systems are linearizable."** The KV store is; the *lock* is a lease that can expire while the holder is paused. Jepsen found etcd locks lost about 18% of acknowledged updates in a lock-guarded test with 2 s TTLs and pauses every 5 s, and violations even in healthy clusters with 1–3 s TTLs; the recommendation is to use the lock key's revision as a fencing token *(verified, Jepsen etcd 3.4.3)*.
3. **"Lease reads are just as safe as ReadIndex."** Only if the leader's lease (measured on *its* clock) always ends before any follower can win an election (measured on *their* clocks). A leader clock running slow, a VM freeze that stops the clock, or a lease configured longer than the minimum election timeout lets a deposed leader serve stale reads.
4. **"Lower the election timeout for faster failover."** etcd defaults to a 100 ms heartbeat and a 1,000 ms election timeout and says the timeout must be at least 10× the RTT between members; slow fsyncs can delay heartbeats and cause "temporary leader loss" *(verified, etcd tuning docs)*. Across regions, a short timeout produces spurious elections and split votes that cost more availability than they save.
5. **"More voters = more availability."** Four voters tolerate one failure, same as three, and need a bigger quorum. Two regions with two voters each lose quorum when either region goes. Every added voter also adds fan-out to the leader.
6. **"Change membership by editing the peer list and restarting."** If some nodes switch to the new configuration before others, a majority of the old set and a majority of the new set can be disjoint, and each can elect its own leader in the same term. Joint consensus or one-at-a-time changes exist to prevent exactly this *(Raft paper, verified abstract: "overlapping majorities")*.
7. **"A leader that can't reach a majority will notice."** Not by default. Without **CheckQuorum** an isolated leader keeps believing it leads until it hears a higher term, which may be the whole partition; without **PreVote** a node that was isolated keeps incrementing its term and forces a healthy leader to step down when it reconnects *(verified, Howard & Abraham 2020)*.

### The 3 trade-offs interviewers actually probe
1. **Read path: log read vs ReadIndex vs lease read vs follower read.** *Mid-level:* "reads go to the leader, so they're consistent". *Senior/Staff:* the leader may be deposed; ReadIndex costs one heartbeat round to a majority (an intra-region ms, a cross-region tens of ms) and stays correct with arbitrary clocks; lease reads cost nothing but need `lease × (1 + drift bound) < minimum election timeout` and a clock that keeps running across VM freezes; follower reads are serializable (stale) unless they also do ReadIndex against the leader.
2. **Quorum placement: 3 vs 5 voters, 1 vs 3 regions.** *Mid-level:* "5 nodes across regions for HA". *Senior/Staff:* commit latency is the `(Q−1)`-th fastest follower RTT + fsync, so a 2/2/1 layout commits at the nearest *other* region's RTT; tolerating a region loss needs ≥ 3 regions; a single-region cluster with 3 AZs is often the right answer when RPO 0 is only needed within a region; election timeouts must scale with the worst RTT.
3. **Coordination: build vs use, and lock vs fencing.** *Mid-level:* "use a distributed lock (Redis/etcd)". *Senior/Staff:* use a coordination service (etcd, ZooKeeper, a cloud lease primitive or a DB row) for **liveness and efficiency**, and make **safety** the job of the protected resource: it checks a monotonic token (term, etcd revision, Chubby sequencer, DB version) on every write. If the resource can't check tokens, make the side effect idempotent or design for duplicates.

---

## 2. Interactive Simulator Spec: "Raft Cluster Lab"

One canvas: **clients** send writes and reads to a 3- or 5-voter Raft cluster (`n1`–`n5`, `n1` is the leader at t = 0). The leader also performs **side effects** on a **protected resource** (a database/object store outside the log, e.g. "write shard assignment"). At t = 10 s one fault hits: node kills (canvas click-to-fail), a partition (canvas toggle), a leader pause / VM freeze (Advanced), or an in-flight membership change (Advanced). The user picks topology, read path, election timeout and storage fencing, and watches commit latency, election time, write unavailability, stale reads, zombie side effects, and the number of nodes that believe they're leader.

Fixed model assumptions (stated in the canvas description): one fault at `T_FAULT = 10 s`; partitions heal at `T_HEAL = 40 s`; killed nodes stay down; horizon `H = 60 s`; clients route to whichever node they last knew was leader and are redirected within one RTT once it steps down; elections are evaluated in expectation (no per-message randomness).

### 2.1 Nodes

| id | label | kind | x | y | sublabel | failable |
|---|---|---|---|---|---|---|
| `clients` | Clients | client | 6 | 50 | `{writes}/s w · {reads}/s r` | no |
| `n1` | n1 | db | 30 | 20 | `leader · term {t}` / `follower` / `deposed (thinks leader)` / `paused` | yes |
| `n2` | n2 | db | 30 | 80 | role · `{region}` | yes |
| `n3` | n3 | db | 58 | 15 | role · `{region}` | yes |
| `n4` | n4 | db | 58 | 85 | role or `not a voter` (3-voter topology) / `joining` (reconfig) | yes |
| `n5` | n5 | db | 72 | 50 | role or `not a voter` / `joining` | yes |
| `store` | Protected resource | storage | 93 | 50 | `fencing on · max term {t}` / `fencing off` | no |

`height = 400`. No `capacityQps`. Groups depend on topology: one-region topologies show `{ id: 'region', label: 'One region · 3 AZs', x: 18, y: 4, w: 64, h: 92 }`; the cross-region topology shows three groups `Region A (n1, n2)`, `Region B (n3, n4)`, `Region C (n5)`. Canvas `controls.partition = { label: 'Partition {n1,n2} | {n3,n4,n5}', severs: ['r13','r14','r15','r23','r24','r25'] }`. Clients and the protected resource stay reachable from both sides (the common real-world case: the cluster link fails, not the client or storage link).

### 2.2 Edges

| id | from → to | async | label |
|---|---|---|---|
| `c1`…`c5` | clients → nX | no | only the edge to the current (or believed) leader is active: `{writes}/s` |
| `r12`,`r13`,`r14`,`r15` | n1 → nX | yes | `AppendEntries · {rtt} ms` (from whichever node leads; edges are undirected in meaning) |
| `r23`,`r24`,`r25`,`r34`,`r35`,`r45` | nX → nY | yes | idle unless an endpoint leads |
| `s1`…`s5` | nX → store | no | `side effects {E}/s · term {t}`; rose `zombie {n} accepted` / amber `fenced {n} rejected` |

Edge state: severed if an endpoint is down or the edge is in `partition.severs` while partitioned. Node health: leader `healthy`; a **deposed node that still believes it leads** (paused-then-resumed, partitioned without CheckQuorum, or second leader from an unsafe reconfiguration) is `critical` (rose, not struck through); a paused node is `degraded` with note `paused {P} s`; a node with no quorum on its side is `degraded`; `store` is `critical` when zombie writes were accepted.

### 2.3 Controls (always visible: 5)

| # | Control | Type | Range / options | Default |
|---|---|---|---|---|
| 1 | Operations/s | built-in `qps` slider, unit `ops/s` | 100 – 50,000 | 5,000 |
| 2 | Topology | Segmented | `3 voters · 3 AZs` · `5 voters · 3 AZs` · `5 voters · 3 regions (2/2/1)` | 5 voters · 3 AZs |
| 3 | Read path | Segmented | `Log read` · `ReadIndex` · `Leader lease` · `Follower read` | ReadIndex |
| 4 | Election timeout ET | Slider, steps (ms) | 150, 300, 1,000, 3,000, 10,000 | 1,000 *(etcd default, verified)* |
| 5 | Storage fencing | Toggle | on / off | on |

Heartbeat interval is fixed at `HB = ET / 10` (etcd's 100 ms / 1,000 ms ratio, verified) and shown in the ET slider's format string.

### 2.4 Advanced drawer (`<details>`, collapsed; three sub-groups)

**Workload & storage**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Read share | Slider (%) | 0, 50, 80, 95 | 80 | Reads vs writes |
| fsync latency f | Slider (ms) | 0.1, 1, 5, 20 | 1 | Commit, vote persistence, jitter |
| Leader side effects E | Slider (/s) | 0, 10, 100, 1,000 | 100 | Zombie writes |

**Leader fault & clocks**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Leader fault at t = 10 s | Segmented | `None` · `GC pause` · `VM freeze (clock stops)` | None | Pause model |
| Pause duration P | Slider (s) | 0.5, 2, 5, 15, 30 | 15 | Pause model |
| Leader clock runs slow by s | Slider (%) | 0, 1, 10, 30, 50 | 0 | Lease safety |
| Lease duration (× ET) | Slider | 0.5, 0.9, 1.0, 1.5 | 0.9 *(indicative)* | Lease reads |

**Protocol options**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| PreVote + CheckQuorum | Toggle | on / off | on | Isolated leader step-down, term inflation |
| Membership change in flight | Segmented | `None` · `One server at a time` · `Joint consensus` · `Direct swap (edit peer list)` | None | Reconfiguration model |

Selecting any membership change forces topology to `3 voters · 3 AZs` with `n4`, `n5` shown as `joining` (event explains why), and the change is modelled as in flight when the fault hits. Controls that don't apply are disabled with `disabledText` (e.g. Lease duration shows `n/a (ReadIndex)` unless the read path is Leader lease; Pause duration shows `n/a` when fault = None).

### 2.5 State rules and math (pure, deterministic, bounded)

Closed form, no randomness. `simulate = makeSimulate(params)` memoized on params. Every output passes through `finite()`.

**Constants (indicative)**
```
RTT_LOCAL   = 1          // ms, between AZs in one region
RTT_AB = 60; RTT_AC = 80; RTT_BC = 70      // ms, cross-region (A = n1,n2; B = n3,n4; C = n5)
CPU_MS      = 0.2        // leader work per commit
READ_MS     = 0.1        // local read
CHECK_MS    = 1          // window between a lease check and the reply
SIDE_S      = 0.5        // side effects decided but not yet applied (in-flight queue), s
CAP_UNITS   = 120000     // leader capacity = CAP_UNITS / (V + 1) units/s
READ_COST   = { log: 1, readindex: 0.1, lease: 0.02, follower: 0 }   // leader units per read
T_FAULT = 10; T_HEAL = 40; H = 60          // s
WAIT_CAP_MS = 5000       // label ">5 s (saturated)"
SPLIT_CAP   = 0.95; SPURIOUS_CAP = 30      // per minute
OLD_SIDE_SHARE = 0.4     // clients routed to the {n1,n2} side
```

**Step 1: workload and quorum**
```
reads = qps * readShare; writes = qps - reads
V = topology == '3 voters' ? 3 : 5;  Q = floor(V/2) + 1
HB = ET / 10;  J = max(5, 10 * f)                     // ms; heartbeat jitter from fsync/GC tail
RTT(i, j) from the topology table (RTT_LOCAL inside a region)
```

**Step 2: steady-state commit and read latency (leader ℓ)**
```
acks(ℓ)    = sorted(RTT(ℓ, i) + f  for alive, reachable voters i ≠ ℓ)
commitMs(ℓ)= len(acks) ≥ Q−1 ? max(f, acks[Q−2]) + CPU_MS : null        // null = "no quorum"
riMs(ℓ)    = sorted(RTT(ℓ, i))[Q−2] + READ_MS                              // ReadIndex: heartbeat round, no fsync
readMs     = { log: commitMs, readindex: riMs, lease: READ_MS, follower: READ_MS }[readMode]
load       = writes + reads * READ_COST[readMode];  cap = CAP_UNITS / (V + 1)
rho        = min(load / cap, 0.999)
p99Commit  = load ≥ cap ? WAIT_CAP_MS : min(commitMs * (1 + 4.6 * rho / (1 − rho)), WAIT_CAP_MS)
followerStaleMs = commitMs                                                 // normal follower-read lag bound
```

**Step 3: elections**
```
// F = voters that can still form a majority on the side that elects (alive, reachable, not the old leader)
canElect   = F_side_size ≥ Q                    // counting the candidate
detect(F)  = ET * (1 + 1/(F + 1))               // E[min of F uniform timeouts on [ET, 2ET]]
vote       = max RTT among the electing side + f
pSplit(F)  = min(SPLIT_CAP, 1 − (1 − min(vote/ET, 1))^(F − 1))
election(F)= detect(F) + vote + pSplit/(1 − pSplit) * 1.5 * ET
ready      = election + commitMs(newLeader)     // new leader commits a no-op in its term
tNew       = ET + vote + commitMs(newLeader)    // EARLIEST time a new leader can commit (used for safety margins)
newLeader  = lowest-id voter on the electing side (deterministic)
```
Spurious elections in steady state (no fault):
```
m          = ET / (maxFollowerRTT(ℓ) + f + J)
spurious   = min(SPURIOUS_CAP, 60 * exp(−max(m − 1, 0)))          // per minute; label "<0.01/min" when tiny
flapLossS  = spurious * election(V − 1) / 1000                    // s of write unavailability per minute
```

**Step 4: fault outcomes** (exactly one branch per fault; kills and partition may combine, evaluated at `T_FAULT`)

| Fault | Leader outcome | Write unavailability | Stale reads | Zombie side effects (before fencing) |
|---|---|---|---|---|
| Kill a follower (≤ V − Q) | Leader stays | 0; commit may rise (next-fastest ack) | 0 | 0 |
| Kill ≥ Q voters total | No leader | `H − T_FAULT` (capped label `no quorum`) | 0 | 0 |
| Kill leader `n1` | New leader on rest | `ready` | 0 | 0 |
| Partition, leader on minority `{n1,n2}` (5 voters) | `n3` elected; `n1` deposed | `ready` | lease: `max(0, L/(1−s) − tNew) × reads` ; follower: `reads × 0.4 × (T_HEAL − T_FAULT)` (n2's side) ; others 0 | `E × max(0, stepDown + SIDE_S − tNew)` with `stepDown = CheckQuorum ? ET : (T_HEAL − T_FAULT)` (s) |
| Partition, 3 voters (`{n1,n2}` keeps quorum, `n3` isolated) | Leader stays | 0 during; on heal with PreVote off: `election(V−1)` (term inflation: `floor((T_HEAL − T_FAULT)/(1.5 ET))` terms) | follower: `reads/3 × (T_HEAL − T_FAULT)` from n3 | 0 |
| GC pause P (monotonic clock keeps running) | if `P > tNew`: new leader, `n1` deposed on resume | `min(P, ready)` | lease: `reads × (CHECK_MS + max(0, min(L − P, HB + maxRTT)))/1000` if `P > tNew` | `E × (SIDE_S + (HB + maxRTT)/1000)` if `P > tNew` |
| VM freeze P (clock stops) | as GC pause | `min(P, ready)` | lease: `reads × (CHECK_MS + min(max(L − HB/2, 0), HB + maxRTT))/1000` if `P > tNew` | as GC pause |
| Reconfig in flight + partition | see 2.5 step 5 | | | |

(`L = leaseFactor × ET`; `s ≤ 0.5`; all times in ms inside formulas, converted for display.) With fencing **on**: `zombieAccepted = 0`, `zombieRejected = zombie` (the new leader writes its term to the resource on election, so the resource has seen the higher term first). With fencing **off**: `zombieAccepted = zombie`. Stale reads are 0 for `Log read` and `ReadIndex` in every branch.

**Step 5: membership change in flight** (3 voters `{n1,n2,n3}` adding `n4`,`n5`; partition `{n1,n2} | {n3,n4,n5}`; model assumes the new configuration reached `n3`–`n5` but not `n1`,`n2` for the direct swap, and that `C_old,new` reached every node for joint consensus)
```
direct swap : n1 keeps old-config majority {n1,n2} (2 of 3); n3 wins new-config majority {n3,n4,n5} (3 of 5)
              leaders = 2; divergentWrites = writes * OLD_SIDE_SHARE * (T_HEAL − T_FAULT − ready_n3/1000)
              (one side's acknowledged writes are overwritten when the logs reconcile)
joint       : each side needs a majority of BOTH configs → neither side has one → leaders = 0
              unavailable = T_HEAL − T_FAULT; divergentWrites = 0
one-at-a-time (adding n4 first, Q = 3 of 4): {n1,n2} = 2, {n3,n4} = 2 → leaders = 0; same as joint
no partition: change completes; event "safe: majorities overlap"
```

**Bounds at slider extremes.** `ET = 150` with cross-region topology: `vote/ET ≥ 0.57` → `pSplit` hits `SPLIT_CAP` and `election` ≈ `detect + vote + 19 × 225 ms ≈ 4.5 s`; `spurious` capped at 30/min → `flapLossS` ≤ 60 (displayed `>100% (no stable leader)` when ≥ 60). `qps = 50,000` with `Log read` on 5 voters: `load = 50,000 ≥ cap 20,000` → p99 `>5 s (saturated)`. `s = 50%` → `L/(1−s) = 2L`. `P = 0.5 s < tNew` → no election (event: "pause shorter than the election timeout: no failover, just a 0.5 s stall"). Divisions by `1 − pSplit` ≥ 0.05, by `1 − s` ≥ 0.5, by `1 − rho` ≥ 0.001; `exp` arguments ≤ 0. All metric values through `finite()`; `null` commit renders `no quorum`.

### 2.6 Metrics row (`CanvasMetric[]`, ≤ 8)

| Label | Value | Tone |
|---|---|---|
| Commit latency | `{commitMs} ms · p99 {p99Commit} ms` or `no quorum` | ok `<20`, warn `<100`, bad `≥100` or no quorum |
| Failover | `election {election} s (detect {detect} + vote {vote} ms, split {pSplit}%)` | ok `<2 s`, warn `<5 s`, bad |
| Write unavailability | `{unavail} s` after the fault, or `{flapLossS} s/min flapping` | ok `<2`, warn `<10`, bad |
| Read path | `{readMs} ms · linearizable` / `· stale-capable` | ok linearizable, warn lease/follower |
| Stale reads | `{staleReads}` (`window {staleWindow} ms`) | ok 0, bad > 0 |
| Zombie side effects | `{accepted} accepted · {rejected} fenced` | ok 0 accepted, bad > 0 accepted |
| Leaders | `1` / `2 believe they lead` / `2 elected (divergent)` / `0 (no quorum)` | ok 1, warn "believe", bad divergent or 0 |
| Leader load | `{rho}% of {cap}/s` | ok `<70%`, warn `<100%`, bad saturated |

Tooltips state the formula in one line (e.g. `commit = (Q−1)-th fastest follower RTT + fsync`, `lease safe iff L/(1−s) < ET + vote + commit`, `detect = ET·(1 + 1/(F+1))`).

### 2.7 `renderPanel`
1. **Leadership strip** (plain JSX): one row per voter across 0–60 s, coloured segments for `leader` (emerald), `follower` (zinc), `candidate` (amber), `deposed but believes leader` (rose), `paused` (amber hatched), `down` (rose struck). A vertical line at `T_FAULT` and, when partitioned, at `T_HEAL`. Built from the branch outcome, so it's a pure function of params.
2. **Timeline chart** (Recharts, x = 0–60 s, 1 s buckets): series `committed writes/s` (0 during unavailability, `writes` otherwise; during flapping, scaled by `1 − flapLossS/60`), `stale reads/s` and `zombie writes accepted/s` (bars, rose), `fenced writes/s` (bars, amber). All values through `finite()`. No animation under `prefers-reduced-motion`.

### 2.8 Events (each failure explains why)
Emit exactly the ones that apply:
- Leader killed: `n1 died. Followers wait {detect} ms (randomized timeouts in [{ET}, {2ET}] ms; the first of {F} expires early), then {newLeader} wins after {vote} ms. Split-vote chance {pSplit}%. Writes resume after {ready} s.`
- No quorum: `{alive} of {V} voters can talk to each other; a majority is {Q}. No leader can be elected and nothing commits until a majority is back.`
- Partition, minority leader: `n1 and n2 can't reach a majority. {newLeader} is elected on the majority side in {election} s. n1 {CheckQuorum: "steps down after {ET} ms without majority acks" | "keeps believing it leads for the whole partition (CheckQuorum off)"}.`
- Lease stale: `n1's lease ({L} ms on a clock running {s}% slow = {L/(1−s)} ms real) outlives the earliest new-leader commit ({tNew} ms). For {staleWindow} ms it answers reads locally that miss writes committed by {newLeader}: {staleReads} stale reads.`
- Lease safe: `Lease margin {tNew − L/(1−s)} ms: n1's lease ends before any follower can win an election.`
- GC pause: `n1 paused {P} s, longer than the earliest election ({tNew} ms). {newLeader} took over. On resume n1 still thinks it leads until its next heartbeat reply ({HB + maxRTT} ms) shows term {t+1}: it flushes {E·SIDE_S} queued side effects and issues {E·(HB+RTT)} more.`
- VM freeze: `n1's clock stopped during the freeze, so its lease looks unexpired on resume: it serves lease reads for up to {window} ms before learning about term {t+1}.`
- Pause short: `Pause {P} s < election timeout: no failover, only a {P} s stall for clients of n1.`
- Fencing on: `The resource has seen term {t+1} from {newLeader}; it rejects {rejected} writes carrying term {t}.`
- Fencing off: `The resource can't tell n1's writes from {newLeader}'s: {accepted} writes from a deposed leader were applied, interleaved with the new leader's.`
- Spurious elections: `Election timeout {ET} ms is only {m}× the worst heartbeat path ({maxRTT} ms RTT + {f} ms fsync + {J} ms jitter); etcd recommends ≥ 10× RTT. ≈{spurious} spurious elections/min, each {election} s → {flapLossS} s/min without a leader.`
- Split votes: `Vote round ({vote} ms) is {vote/ET} of the timeout: {pSplit}% chance two candidates split the vote; each split costs another ~{1.5 ET} ms.`
- Cross-region commit: `Commit waits for {Q−1} follower acks; the {Q−1}-th fastest is {node} at {rtt} ms, so every write costs ≥ {commitMs} ms and one client can do at most {1000/commitMs} sequential writes/s.`
- Term inflation: `n3 was isolated for {30} s with PreVote off and incremented its term ~{k} times. On heal its higher term forces n1 to step down: one extra election ({election} s) with no failure.`
- Direct swap: `n1/n2 still use the old config ({n1,n2,n3}, majority 2); n3–n5 use the new one ({n1…n5}, majority 3). The two majorities don't overlap, so both sides elect a leader. ≈{divergentWrites} acknowledged writes on the losing side are overwritten when the partition heals.`
- Joint consensus / one at a time: `During the change a leader needs a majority of the old AND the new configuration. Neither side of the partition has both, so the cluster is unavailable for {30} s, but no acknowledged write is lost.`
- Saturated leader: `Leader handles {load} units/s against ~{cap}/s: every write and log read goes through one node. ReadIndex/lease reads or follower reads move load off the log.`
- Follower reads: `Follower reads are served locally: normally ≤ {commitMs} ms behind, but n2 on the minority side served {staleReads} reads up to {30} s stale during the partition.`

### 2.9 Failure presets (buttons above the canvas; each sets canvas state + params, resets all else to defaults)

| Preset (name) | Real incident / trap | Settings | What the user sees *(computed with 2.5, indicative)* |
|---|---|---|---|
| **GC-paused leader, no fencing** | Kleppmann 2016 token-33/34 example; Jepsen etcd lock-guarded set | 5 voters · 3 AZs · qps 5,000 · read 80% · Leader lease · ET 1,000 · fault `GC pause` · P 15 s · E 100/s · fencing **off** | `tNew ≈ 1,004 ms`, so a 15 s pause is a failover: n3 is ready at ≈ 1.21 s (detect 1,200 + vote 2 + split ≈ 9 ms). On resume n1 applies `100 × (0.5 + 0.101) ≈ 60` zombie writes, all **accepted**. Lease reads: clock kept running, lease expired, only ≈ 4 reads checked-then-paused are stale. Fencing on → 0 accepted, 60 rejected. P = 0.5 s → no failover. |
| **Slow clock + lease reads under partition** | DDIA Ch 9 lease/clock trap; why ReadIndex exists | 5 voters · 3 AZs · qps 5,000 · read 80% · Leader lease (0.9 × ET) · ET 1,000 · clock slow 30% · partition on · fencing on | n3 elected in ≈ 1.26 s. n1's 900 ms lease lasts `900 / 0.7 ≈ 1,286 ms` real vs `tNew ≈ 1,004 ms` → **≈ 282 ms stale window, ≈ 1,130 stale reads**. Clock slow 0% → margin +104 ms, 0 stale. ReadIndex → 0 stale, read 1.1 ms instead of 0.1. Zombie side effects ≈ 50 (CheckQuorum on), all fenced; CheckQuorum off → ≈ 2,950. |
| **Cross-region cluster tuned for fast failover** | etcd tuning guidance (≥ 10× RTT) ignored; "temporary leader loss" | 5 voters · 3 regions (2/2/1) · qps 5,000 · ReadIndex · ET 300 · fsync 5 ms | Commit ≈ 65 ms (2nd follower ack is region B at 60 + 5), ReadIndex ≈ 60 ms. `m = 300 / (80 + 5 + 50) ≈ 2.2` → **≈ 18 spurious elections/min**, each ≈ 1.28 s (split-vote chance ≈ 63%) → **≈ 38% of every minute without a leader**. ET 1,000 → ≈ 0.1/min, 0.3% loss; ET 3,000 → ~0, but a real leader loss takes ≈ 4.1 s. |
| **Peer list edited during a partition** | Raft membership-change safety (overlapping majorities) | 3 voters adding n4, n5 · `Direct swap` · partition on · qps 5,000 · read 80% | Two elected leaders (n1 on the old config, n3 on the new) for ≈ 28.7 s; **≈ 11,500 acknowledged writes** on the losing side are overwritten. Joint consensus or one-at-a-time → 0 leaders, 30 s unavailable (≈ 30,000 failed writes), nothing lost. |

(Two traps are reachable without a preset: **partitioned leader with CheckQuorum off and fencing off** (≈ 2,950 zombie writes over 30 s), and **3 voters with an isolated follower and PreVote off** (an extra election on heal with no failure).)

Reset (built-in) calls `onReset` to restore defaults. Presets display a one-line caption under the buttons.

---

## 3. Cloud & Open-Source Deep Comparison (`<TradeoffMatrix />`)

`category` values: `Coordination service`, `Lease / lock primitive`, `Conditional-write fencing`, `Consensus inside a product`. Providers: `aws`, `azure`, `gcp`, `oss`. Facts marked *(verified Dec 2026)* were read in this session; everything else is *(unverified)*. No prices in cells.

Different axis from earlier matrices: etcd and Spanner appear here only for **lease/lock semantics, what can serve as a fencing token, whether the resource enforces it, and how to get linearizable reads**, not membership/failure handling (M02), TrueTime (M07), isolation (M09) or booking guards (M10).

### 3.1 Criteria

| key | label | kind | unit | higherIsBetter | description |
|---|---|---|---|---|---|
| `mechanism` | Mechanism | text | | | Consensus algorithm or storage primitive underneath |
| `lease` | Lease / session | text | | | How liveness of a holder is tracked, default durations |
| `token` | Fencing token | text | | | Monotonic value a holder can pass to the resource |
| `enforced` | Resource enforces it? | text | | | Does the service itself reject a stale holder's writes? |
| `reads` | Linearizable reads | text | | | How to read without staleness |
| `safety` | Safety under pauses/clock faults | rating | | true | 5 = stale holder can't corrupt the protected resource |
| `ops` | Ease of running | rating | | true | 5 = nothing to run |

### 3.2 Options (values; `notes` in 3.3)

| id | name | provider | category | mechanism | lease | token | enforced | reads | safety | ops |
|---|---|---|---|---|---|---|---|---|---|---|
| `ddb-lock` | DynamoDB conditional writes + lock client | aws | Lease / lock primitive | Conditional `PutItem`/`UpdateItem` on a lock item *(unverified internals)* | Heartbeated lease item; client-side expiry *(unverified)* | Item version / record version number *(unverified)* | Only for writes guarded by a condition on that item | Strongly consistent read option *(unverified)* | 3 | 5 |
| `s3-cond` | S3 conditional writes (`If-Match` / `If-None-Match`) | aws | Conditional-write fencing | Compare-and-swap on object ETag *(unverified)* | None | ETag of the last write you saw | Yes, for that object *(unverified)* | Strong read-after-write *(unverified)* | 4 | 5 |
| `blob-lease` | Azure Blob lease | azure | Lease / lock primitive | Storage-service lease on a blob *(verified)* | 15–60 s or infinite; break period 0–60 s; up to 1 min before re-acquire after expiry *(verified)* | Lease ID (not monotonic; holder-specific) | Yes for that blob: writes without the active lease ID fail with 412 *(verified)* | n/a | 4 | 5 |
| `spanner` | Spanner | gcp | Consensus inside a product | Paxos group per split, leader leases *(unverified)* | Leader lease ~10 s *(unverified)* | Read-write transaction re-reading a term/owner row | Yes, if the protected state is in Spanner | Strong reads by default *(unverified)* | 5 | 5 |
| `gcs-gen` | Cloud Storage generation preconditions | gcp | Conditional-write fencing | `ifGenerationMatch` on writes *(unverified)* | None | Object generation number | Yes, for that object *(unverified)* | Strongly consistent *(unverified)* | 4 | 5 |
| `etcd` | etcd | oss | Coordination service | Raft; HB 100 ms, ET 1,000 ms, ET ≤ 50 s *(verified)* | Lease with TTL kept alive by the client | Lock key revision *(verified, Jepsen)* | No: the client must pass it on *(verified)* | Linearizable by default (ReadIndex); `serializable` reads may be stale *(verified)* | 3 | 3 |
| `zookeeper` | ZooKeeper | oss | Coordination service | ZAB atomic broadcast *(unverified details)* | Session timeout; ephemeral znodes deleted on expiry *(unverified)* | `zxid` / znode version of the lock node *(unverified)* | No | Reads are local; `sync()` before read for freshness *(unverified)* | 3 | 2 |
| `consul` | Consul sessions + KV | oss | Coordination service | Raft *(unverified)* | Session TTL; lock-delay (default 15 s) *(unverified)* | KV `ModifyIndex` / lock index *(unverified)* | No | `consistent` read mode *(unverified)* | 3 | 3 |
| `kraft` | Kafka KRaft controller quorum | oss | Consensus inside a product | Raft metadata log on 3–5 controllers *(verified, KIP-500)* | Broker heartbeats via metadata fetch *(verified)* | Controller epoch / broker epoch *(unverified names)* | Yes, inside Kafka (stale epochs rejected) *(unverified)* | n/a (metadata log) | 5 | 3 |
| `k8s-lease` | Kubernetes Lease (client-go leaderelection) | oss | Lease / lock primitive | `Lease` object in the API server, backed by etcd | LeaseDuration 15 s, RenewDeadline 10 s, RetryPeriod 2 s (core clients) *(verified)* | `resourceVersion` of the Lease *(unverified usage)* | No: "does not guarantee that only one client is acting as a leader (a.k.a. fencing)" *(verified)* | API server reads (quorum by default) *(unverified)* | 2 | 4 |
| `redlock` | Redis Redlock | oss | Lease / lock primitive | Majority of N independent Redis nodes, TTL keys *(verified)* | TTL; expiry on wall clock (`gettimeofday`) *(verified, Kleppmann)* | None: can't generate fencing tokens *(verified)* | No | n/a | 1 | 4 |
| `pg-term` | Postgres row with term column | oss | Conditional-write fencing | Single-node ACID (or managed HA) | App-level lease row, `expires_at` | Monotonic `term` / version column | Yes, if every protected write is `UPDATE … WHERE term = $mine` in the same DB | Primary reads | 4 | 4 |
| `chubby` | Chubby (reference design) | gcp | Coordination service | Paxos, 5 replicas per cell *(verified)* | Session lease 12 s default, KeepAlive, 45 s grace *(verified)* | Sequencer: lock name, mode, generation *(verified)* | Servers check sequencers; lock-delay ≤ 1 min for those that can't *(verified)* | Master serves reads under master lease *(verified)* | 4 | 1 |

(`chubby` is Google-internal and not a product; footnote says it is listed as the reference design that etcd, ZooKeeper and Consul descend from, with `ops = 1` meaning "not available to you".)

### 3.3 Notes (expandable per row; render all)

- **DynamoDB conditional writes + lock client:** AWS's leader-election article recommends well-tested clients like the DynamoDB lock client or ZooKeeper over custom implementations, heartbeating a lease in a single record *(verified, AWS 2019)*. The lock itself is advisory: a paused holder's writes to *other* systems aren't stopped. Put the protected state in DynamoDB and condition each write on the lock item's version to get storage-side fencing *(unverified API detail)*.
- **S3 conditional writes:** Compare-and-swap on ETag lets the resource reject a writer that read an older version *(unverified feature details and launch dates; check S3 docs)*. Good for "only the latest leader updates the manifest" patterns; doesn't help for multi-object updates.
- **Azure Blob lease:** The service rejects writes to a leased blob without the active lease ID (`412`), so a holder whose lease was broken or re-acquired by someone else is fenced for that blob *(verified)*. An expired lease can be renewed by the old holder if nobody modified or re-leased the blob, and a new holder may wait up to a minute after expiry *(verified)*. The lease ID isn't ordered, so it can't fence other resources.
- **Spanner:** Leader leases let the Paxos leader serve strong reads without a round trip, with TrueTime bounding clock uncertainty *(unverified durations)*. If the state you protect lives in Spanner, a read-write transaction that checks an owner/term row is a fencing check by construction.
- **Cloud Storage generation preconditions:** Each object version has a generation number; `ifGenerationMatch` makes a write conditional on it *(unverified)*. Common for checkpoint manifests in ML training.
- **etcd:** Raft with linearizable reads by default; `serializable` reads skip the leader and may be stale *(verified)*. Defaults: heartbeat 100 ms, election timeout 1,000 ms, ET ≥ 10× RTT, max 50 s for global clusters; slow fsync can cause missed heartbeats and leader loss *(verified)*. Jepsen 3.4.3: KV ops strict serializable; locks unsafe; a lease-validity bug (issue 11456) fixed; use the lock key revision as a fencing token and guard transactions on the lock key's version *(verified)*.
- **ZooKeeper:** ZAB orders writes through a leader; reads are served locally by any server and may lag, so `sync()` before a read if you need freshness *(unverified)*. Ephemeral sequential znodes give a lock recipe; the lock node's creation zxid or version can be passed as a token *(unverified)*. Session expiry is decided by the ensemble, but the client learns it late after a pause.
- **Consul:** Sessions tie locks to health checks; lock-delay blocks re-acquisition for a period after invalidation (default 15 s) as a Chubby-style mitigation *(unverified)*. Read modes `default`, `consistent`, `stale` trade freshness for load *(unverified names)*.
- **Kafka KRaft:** 3–5 controllers form a Raft quorum over the metadata log; the active controller handles broker requests and followers are hot standbys, so failover doesn't reload state from ZooKeeper; a 3-node quorum tolerates 1 failure, 5 tolerates 2 *(verified, KIP-500)*. Kafka 4.0 removed ZooKeeper mode; 3.9 is the bridge release *(verified, Apache Kafka 4.0 announcement)*.
- **Kubernetes Lease:** The client-go leader-election package is tolerant to arbitrary clock skew but not to clock skew *rate*, and explicitly does not provide fencing *(verified)*. Controllers that act outside the API server (cloud APIs, databases) need their own token or idempotent actions. Defaults 15 / 10 / 2 s are for core clients *(verified)*.
- **Redis Redlock:** Safety depends on bounded network delay, bounded pauses and bounded clock error; Redis expiry uses `gettimeofday`, so a clock jump on one node can let two clients hold the lock; Redlock can't generate fencing tokens *(verified, Kleppmann 2016)*. Fine for efficiency locks ("avoid doing the work twice"), not for correctness.
- **Postgres row with term column:** The simplest correct SaaS pattern: `UPDATE leader SET holder=$me, term=term+1, expires_at=now()+interval WHERE expires_at < now() RETURNING term`, then every protected write in the same database includes `WHERE … AND (SELECT term FROM leader) = $myTerm` or a check constraint against the current term. Correct because the check and the write commit atomically. Pick `expires_at` on the DB server's clock, not the client's.
- **Chubby:** 5 replicas per cell, 3 must be up; coarse-grained advisory locks; sequencers carry lock name, mode and generation and are checked by servers; lock-delay up to one minute protects servers that can't check sequencers; session lease 12 s with KeepAlives every 7 s and a 45 s grace period *(verified, OSDI 2006)*. Google chose a lock service over a Paxos library because it fits existing programs more easily *(verified)*.

Footnote: `Indicative; verify against current vendor docs. "Verified Dec 2026" means read from the vendor documentation or a cited reading on the build date; unmarked or (unverified) cells need a check. Ratings are relative within this table. Chubby is a Google-internal reference design, not a product.`

---

## 4. AI-Systems Angle (concise; render in the Cloud & AI tab)

- **Training checkpoints need fencing, not just leader election.** After a preemption or network blip, an elastic training job can have an old rank-0 and a new rank-0 both alive; the old one finishing a checkpoint upload can overwrite the newer manifest. Write checkpoint manifests with a generation/ETag precondition (GCS `ifGenerationMatch`, S3 conditional writes) or include the job's restart epoch in the path and only promote "latest" with a conditional write *(design guidance; product specifics unverified)*.
- **Inference control planes run on etcd.** Model-serving on Kubernetes stores routing, autoscaler and rollout state in etcd through the API server; an etcd cluster with slow disks loses its leader, and controllers built on Kubernetes Lease act on stale leadership because Lease doesn't fence. Keep etcd on fast local disks and make controllers' external actions idempotent.
- **Vector-database metadata.** Distributed vector stores keep segment/collection metadata in a consensus store (e.g. etcd for Milvus *(unverified)*); a deposed coordinator that keeps assigning segment compactions or index builds is the zombie-side-effect problem. Pass the coordinator term to workers and reject stale assignments.
- **Agent tool calls are side effects.** An "only one agent run per ticket" lock around an LLM agent that takes 30–120 s per run is a lease that will expire mid-run under retries and slow model calls. The external system (ticketing API, payment API) needs an idempotency key or version check; the lock only saves duplicate tokens.
- **KV-cache / session affinity maps.** Routers that pin a conversation to a GPU replica need a single owner per session for cache reuse, but a stale owner only costs a cache miss, so a lease without fencing is fine there: match the safety mechanism to the cost of being wrong.

---

## 5. Flawed Design Doc Exercise

### 5.1 The RFC (≈300 words; render with `DesignDocCritique`, `storageKey: 'mastery-15-consensus-rfc'`)

```ts
doc: {
  title: 'RFC-588: Raft-Backed Shard Assignment Controller',
  author: 'Priya Natarajan, Search Platform',
  status: 'In review',
  date: '2026-12-05',
  reviewers: ['Platform Reliability', 'Storage Infra', 'Search'],
  sections: [
    { heading: 'Context', blocks: [{ type: 'p', content: [
      'The search cluster assigns about 40,000 index shards to 900 nodes across us-east and us-west. ',
      'Today a single controller process does this, and every controller restart stalls rebalancing for several minutes. ',
      'We will replace it with a replicated controller built on an embedded Raft library, so a standby takes over automatically.'
    ]}]},
    { heading: 'Cluster layout', blocks: [{ type: 'p', content: [
      { text: 'We run four voters, two in each region, so that either region can keep assigning shards if the other one is lost. ', flawId: 'even-voters-two-regions' },
      'Election timeout is 1.5 seconds and heartbeats go out every 150 ms. ',
      'Snapshots are taken every 10,000 log entries.'
    ]}]},
    { heading: 'Serving assignments', blocks: [{ type: 'p', content: [
      'Search nodes poll the controller every two seconds for their current shard list. ',
      { text: 'To keep polling cheap, the leader answers from local state for two seconds after each successful heartbeat round, measured with the host wall clock, without going through the log. ', flawId: 'lease-longer-than-timeout' },
      'Followers redirect polls to the leader.'
    ]}]},
    { heading: 'Applying assignments', blocks: [{ type: 'p', content: [
      'Committed assignments must also be written to the Postgres `shard_owner` table that the query router reads. ',
      { text: 'Before each write the controller calls `isLeader()` and skips the write if it has lost leadership, which guarantees that only the current leader updates `shard_owner`. ', flawId: 'is-leader-check-then-act' },
      'Writes are batched every 500 ms.'
    ]}]},
    { heading: 'Rollout and operations', blocks: [{ type: 'p', content: [
      'We start with three voters in us-east and then extend to the final layout. ',
      { text: 'Adding the us-west voters, or replacing hardware later, is done by updating the peer list in the config map and doing a rolling restart. ', flawId: 'peer-list-membership-swap' },
      'Dashboards show leader identity and commit latency.'
    ]}]}
  ]
}
```
(Word count ≈ 300. Plain segments are kept similar in length to the flaw segments so no sentence stands out.)

### 5.2 Flaws and Staff-level review comments

| id | severity | category | location | Flaw |
|---|---|---|---|---|
| `even-voters-two-regions` | critical | Quorum placement | Cluster layout, sentence 1 | Four voters split 2/2 across two regions: quorum is 3, so losing either region stops the controller; four voters tolerate the same one failure as three |
| `lease-longer-than-timeout` | critical | Read linearizability | Serving assignments, sentence 2 | Lease reads with a 2 s lease longer than the 1.5 s election timeout, measured on the wall clock: a deposed leader serves stale assignments |
| `is-leader-check-then-act` | critical | Fencing | Applying assignments, sentence 2 | `isLeader()` checked before a batched write to an external table: a pause between the check and the write lets a deposed leader overwrite the new leader's assignments |
| `peer-list-membership-swap` | major | Membership change | Rollout and operations, sentence 2 | Membership changed by editing the peer list and rolling restart instead of Raft's joint-consensus / single-server change: disjoint majorities, two leaders |

**Comments (Staff reviewer; `fix` is the collapsible "Suggested fix"):**

1. **`even-voters-two-regions`:** "Four voters need three for a quorum. If us-east goes, us-west has two of four and can't elect a leader, and the same is true the other way, so this layout survives *neither* region loss; it only survives one node, which three voters already do with a smaller quorum and less fan-out. Splitting voters evenly across two sites can never survive a site loss: whichever site is left holds exactly half." **Fix:** "Use 5 voters in 3 locations (2 + 2 + 1, with the fifth as a tie-breaker in a third region or zone), or accept that the controller is regional: 3 voters in 3 AZs of one region plus a documented manual failover to a cold standby in the other region. Shard assignment is not on the query path, so a few minutes of 'no rebalancing' during a region loss is usually acceptable; write that down."
2. **`lease-longer-than-timeout`:** "A lease read is safe only if the leader's lease ends before any follower can win an election. Here the lease is 2 s and followers can elect a new leader after the 1.5 s minimum timeout plus a vote, so for roughly half a second after a partition two nodes answer polls and the old one returns assignments the new leader has already changed. Measuring the lease on the wall clock makes it worse: an NTP step or a VM pause can stretch it arbitrarily. A search node that gets a stale list may serve from a shard that has moved, or drop one it now owns." **Fix:** "Use ReadIndex for polls (one heartbeat round, ~1 ms in-region, batched across all polls arriving in that round), or keep leases but set `lease ≤ election timeout × (1 − max drift)` minus the vote time, measure it on a monotonic clock, and start it from when the heartbeat round was *sent*. Polls every 2 s from 900 nodes are 450 reads/s; ReadIndex handles that easily."
3. **`is-leader-check-then-act`:** "`isLeader()` reflects what this node believed at the moment of the call. A GC pause, a slow Postgres connection or the 500 ms batching window can fall between the check and the write, and by then another node may lead and have written newer assignments. The old leader's batch then overwrites them, and nothing in Postgres can tell the writes apart. Raft guarantees one leader per term, not one writer to an external database." **Fix:** "Make Postgres the judge: store the controller term in a row (`controller_term`), have each new leader bump it on election, and make every `shard_owner` write conditional: `UPDATE … WHERE (SELECT term FROM controller_term) = $myTerm` in the same transaction, or a per-row `term` column with `WHERE shard_owner.term ≤ $myTerm`. Alternatively, put `shard_owner` in the replicated state machine and let the router read it from the controller."
4. **`peer-list-membership-swap`:** "Editing the static peer list and rolling restarts means some nodes run with the old membership and some with the new one at the same time. A majority of the old set and a majority of the new set don't have to overlap (old {e1,e2,e3}: e1+e2; new {e1,e2,e3,w1,w2}: e3+w1+w2), so a partition during the rollout can elect two leaders in the same term, each committing assignments the other will later overwrite. It also risks a restarted node that lost its log rejoining as a voter." **Fix:** "Use the library's membership API (add learner/non-voter, wait until it catches up, then promote; one server at a time or joint consensus) so the change is itself a log entry. Never change voters through config files; script add-learner → catch-up → promote → remove-old, and alert if the voter count is even for more than the duration of a change."

(Flaw numbers are indicative; recompute them in the review text if RFC inputs change.)

---

## 6. Interview Drills & Back-of-the-Envelope Calculator

### 6.1 Estimation exercise (`kind: 'estimate'`, id `mastery-15-consensus-quorum-sizing`, difficulty `core`)

**Prompt:** "A 5-voter Raft cluster is placed 2 / 2 / 1 across regions A, B and C. The leader is in A. RTTs: inside a region 1 ms, A–B 60 ms, A–C 80 ms, B–C 70 ms. fsync takes 2 ms. Election timeouts are drawn uniformly from [ET, 2ET]. Ignore CPU time."

**Givens:** 5 voters · A = {n1 (leader), n2}, B = {n3, n4}, C = {n5} · RTT 1 / 60 / 80 / 70 ms · fsync 2 ms · ET ≥ 10 × the worst RTT (etcd guidance) · leader clock may run up to 1% slow.

| Input id | Label | Unit | Answer | Tolerance | Hint |
|---|---|---|---|---|---|
| `quorum` | Quorum size | voters | 3 | 1.2 | `floor(5/2) + 1`. |
| `commitMs` | Commit latency (leader in A) | ms | 62 | 1.2 | Leader needs 2 follower acks: n2 at 1 + 2 ms and the next fastest. |
| `seqWrites` | Max sequential writes/s for one client | writes/s | 16 | 1.25 | One commit at a time: `1000 / commit`. |
| `etMs` | Minimum election timeout ET | ms | 800 | 1.25 | 10 × the worst RTT a heartbeat crosses. |
| `detectMs` | Expected time until the first follower times out after the leader dies | ms | 960 | 1.25 | Four followers: `ET × (1 + 1/(4+1))`. |
| `leaseMs` | Longest safe leader lease | ms | 792 | 1.2 | `L / (1 − 0.01) ≤ ET`. |

**Solution (step-by-step check):**
1. Quorum: `floor(5/2) + 1 = 3`: the leader plus two followers.
2. Commit: acks arrive from n2 at `1 + 2 = 3 ms`, n3/n4 at `60 + 2 = 62 ms`, n5 at `82 ms`. The 2nd follower ack is at 62 ms, so commit ≈ **62 ms**. Moving n5 to region B wouldn't help; moving the leader to B gives acks at 3 and 62 (A) too. The cross-region RTT is the floor for any layout that survives a region loss.
3. Sequential writes: `1000 / 62 ≈ 16/s` per client (throughput comes from pipelining and batching many clients, not from one).
4. ET: the worst heartbeat path is A–C at 80 ms → `ET ≥ 800 ms`.
5. Detection: with four followers drawing from [800, 1,600] ms, the earliest fires on average at `800 × (1 + 1/5) = 960 ms`; add a vote round (~80 ms + fsync) and a commit (~62 ms) before writes resume.
6. Lease: a new leader can't commit before `ET` plus a vote, so `L / 0.99 ≤ 800` → `L ≤ 792 ms` (the vote and commit add margin; don't spend it on a longer lease).
7. Sanity (not graded): region A lost → 3 voters left (B + C) = quorum, cluster survives; with a 2/2 split across two regions it couldn't. ReadIndex costs a heartbeat round to the 2nd-fastest follower: ≈ 60 ms, which is why cross-region clusters are tempted by leases.

### 6.2 Defend exercises (`kind: 'defend'`; ids prefixed `mastery-15-consensus-`; `minWords` 80)

**D1: `lock-for-correctness` (difficulty `core`), "Is our distributed lock safe?"** Prompt: "A billing service uses Redlock across 5 Redis nodes with a 10 s TTL so that only one worker exports each customer's invoices to an external accounting API per night. Last month two workers exported the same customer. The team wants to switch to etcd locks. What do you recommend?" Rubric:
- *Root cause:* "A lock with a TTL is a lease; a worker paused (GC, slow API call, retries) past 10 s keeps going while a second worker gets the lock" / mid: "Redis was down" / red flag: "use a longer TTL".
- *Why etcd alone doesn't fix it:* "etcd's KV is linearizable, but its locks are leases too; Jepsen showed lost updates with pauses. Switching services changes the lock's liveness, not its safety".
- *Fencing:* "Pass a monotonic token (etcd revision, DB term) to the resource; if the accounting API can't check it, use its idempotency key or a per-customer export record with a unique constraint".
- *Efficiency vs correctness:* "Keep a lock to avoid duplicate work (Redis is fine for that); put correctness in the resource".
- *Operations:* "Alert on lock-hold time approaching TTL; measure pause and API latency tails".
Model answer: the failure is a lease expiring during a pause; any lock service has it; fix with a fencing token checked by the receiver, or idempotent exports keyed by `(customer, period)` with a unique constraint; keep Redis/etcd as an efficiency lock.

**D2: `lease-vs-readindex` (difficulty `staff`), "Stale reads from the leader."** Prompt: "Your Raft-replicated config store serves reads on the leader under a 9 s lease (election timeout 10 s). After a host live-migration, a client read a feature flag value that had been changed 3 s earlier through the new leader. Explain how, and decide the read path going forward for a store doing 50,000 reads/s and 200 writes/s in one region." Rubric:
- *Mechanism:* "The VM freeze stopped the leader's clock; on resume its lease looked valid, so it answered locally until it learned of the higher term" / mid: "replication lag" / red flag: "Raft reads are always linearizable".
- *Safety condition:* "`lease × (1 + drift) < minimum election timeout`, measured on a clock that keeps running; live migration and stop-the-world pauses break the 'clock keeps running' assumption".
- *Options with numbers:* "ReadIndex batches all reads arriving during one heartbeat round: 50k reads/s cost ~1 heartbeat round per batch, ~1 ms in-region; follower ReadIndex spreads load; follower serializable reads only where staleness is acceptable".
- *Decision:* "ReadIndex for flags that gate behaviour; lease reads only on hosts with guaranteed clocks (or not at all); stale reads explicitly opt-in".
- *Verification:* "Jepsen-style test with pauses and clock skew; metric for reads served under an expired-by-others lease".
Model answer: VM freeze + lease reads; switch to ReadIndex (cost ~1 ms batched) or shorten leases with a drift margin and block lease reads after a detected clock jump; offer explicit stale reads for dashboards.

**D3: `quorum-placement` (difficulty `staff`), "Place the control-plane quorum."** Prompt: "You run a control plane (etcd or KRaft) for a service in two cloud regions, us-east (primary) and us-west. Requirements: no acknowledged write lost on a region loss, recovery under 60 s, p99 write under 50 ms in us-east. Propose voter count and placement and defend it." Rubric:
- *Constraint conflict:* "RPO 0 across a region loss requires a quorum that spans regions, which puts a cross-region RTT (~60–70 ms) in every commit, conflicting with p99 < 50 ms" / mid: "5 nodes, 3 east 2 west" / red flag: "4 nodes, 2 per region".
- *Layouts:* "3 east + 2 west: commits stay in-region (quorum = 3 east), but losing us-east loses quorum (RPO 0 holds only if west catches up first; RTO is manual); 2/2/1 with a third site: survives a region loss, commits at cross-region RTT".
- *Numbers:* "Commit = 2nd follower ack; ET ≥ 10× worst RTT; detection ≈ ET·(1+1/(F+1)); compute both layouts".
- *Recommendation:* "Negotiate: either relax p99 (cross-region quorum) or relax RPO for the control plane (regional quorum + async copy), and say which data needs which".
- *Operational:* "Learners/non-voters for read scaling in the other region, membership changes via the API, tested region-evacuation runbook".
Model answer: the three requirements can't all hold; recommend 2/2/1 across three sites if RPO 0 is real (commit ≈ 60–70 ms, p99 relaxed), otherwise 3 voters in us-east AZs plus a learner/async copy in us-west with a manual, tested promotion.

### 6.3 Quick-check MCQ (`kind: 'mcq'`, id `mastery-15-consensus-raft-truths`, difficulty `warmup`)
**Prompt:** "Which statements about Raft and leases are true?" Options:
- A 4-voter cluster tolerates the same number of failures as a 3-voter cluster. **(correct)** Explanation: quorum is 3 of 4, so only one failure is tolerated, the same as 2 of 3.
- Because Raft elects at most one leader per term, at most one node ever believes it is the leader at any moment. (Wrong: a deposed leader from an older term can still believe it leads until it hears the higher term.)
- A ReadIndex read is linearizable even if every node's clock is wrong. **(correct)** Explanation: it confirms leadership with a heartbeat round to a majority before answering; no clock is involved.
- With etcd, holding a lock guarantees no other client acts on the protected resource. (Wrong: Jepsen showed etcd locks can't guarantee mutual exclusion; use the revision as a fencing token.)
- Lowering the election timeout always shortens write unavailability. (Wrong: below ~10× RTT it causes spurious elections and split votes that cost more than they save.)

---

## 7. Verified Reading Room

URLs below were fetched or located in this session (Dec 2026). None is in the Continuity Ledger. The first five are the required readings; supplementary sources follow.

1. **Ongaro, Ousterhout. "In Search of an Understandable Consensus Algorithm" (USENIX ATC 2014, Best Paper).** https://www.usenix.org/conference/atc14/technical-sessions/presentation/ongaro *(abstract page loaded; PDF not read this session)*
   *Takeaway:* Raft gets multi-Paxos results by splitting consensus into leader election, log replication and safety, and by reducing the states a system can be in (strong leader, randomized timeouts, log matching), which made it easier for engineers to implement correctly; that is why etcd, Consul and KRaft use it. Its membership change uses overlapping majorities, the property that rolling peer-list edits break.
2. **Kleppmann. "How to do distributed locking" (8 Feb 2016).** https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html *(loaded)*
   *Takeaway:* A lease-based lock can't stop a paused holder (GC pauses of minutes, page faults, 90 s network delays) from acting after expiry, so the protected storage must reject writes carrying an older fencing token (the 33-vs-34 example). Redlock fails twice: it can't produce fencing tokens and its safety depends on bounded delays, pauses and clock error; use a consensus system for correctness locks and fence every write.
3. **Kingsbury (Jepsen). "etcd 3.4.3" (30 Jan 2020).** https://jepsen.io/analyses/etcd-3.4.3 *(loaded)*
   *Takeaway:* etcd's key-value operations were strict serializable under pauses, crashes, clock skew, partitions and membership changes, but its locks were "fundamentally unsafe": with 2 s TTLs and pauses, about 18% of acknowledged lock-guarded updates were lost. The consensus core worked; the lease-based lock on top of it can't, so the recommendation is to use the lock key's revision as a fencing token checked by the resource.
4. **AWS Builders' Library. "Leader Election in Distributed Systems" (2019).** https://aws.amazon.com/builders-library/leader-election-in-distributed-systems/ *(301 → builder.aws.com; loaded)*
   *Takeaway:* Amazon's most common election mechanism is a heartbeated lease in one strongly consistent store (DynamoDB lock client, ZooKeeper), with per-shard leaders in EBS, DynamoDB, QLDB and Kinesis (KCL leases). It works because the systems assume there can briefly be zero or two leaders: they check remaining lease time before side effects, avoid wall-clock time, and don't rely on the election alone for correctness.
5. **Apache Kafka. "KIP-500: Replace ZooKeeper with a Self-Managed Metadata Quorum."** https://cwiki.apache.org/confluence/display/KAFKA/KIP-500%3A+Replace+ZooKeeper+with+a+Self-Managed+Metadata+Quorum *(loaded)*
   *Takeaway:* A ZooKeeper-era Kafka controller had to reload all metadata after being elected and could miss changes through one-shot watches, so failover time grew with partition count. Moving metadata into a Raft log on 3–5 controllers makes standbys hot (they already hold the log) and lets brokers fetch deltas, which is why controller failover stopped scaling with cluster size; Kafka 4.0 (18 Mar 2025, https://kafka.apache.org/blog/2025/03/18/apache-kafka-4.0.0-release-announcement/, located by search) removed ZooKeeper mode.

Supplementary (loaded): Burrows "The Chubby lock service for loosely-coupled distributed systems" (OSDI 2006): https://www.usenix.org/legacy/event/osdi06/tech/full_papers/burrows/burrows_html/ (sequencers, lock-delay ≤ 1 min, 12 s session lease, 45 s grace) · Howard, Abraham "Raft does not Guarantee Liveness in the face of Network Faults" (Decentralized Thoughts, 12 Dec 2020): https://decentralizedthoughts.github.io/2020-12-12-raft-liveness-full-omission/ (PreVote and CheckQuorum; its motivating incident is the excluded Cloudflare 2020 outage, so cite for the mechanism only) · etcd "Tuning" docs (v3.5): https://etcd.io/docs/v3.5/tuning/ · client-go `leaderelection` package docs: https://pkg.go.dev/k8s.io/client-go/tools/leaderelection · Azure "Lease Blob" REST API: https://learn.microsoft.com/en-us/rest/api/storageservices/lease-blob.

Considered and not cited as required readings: Chandra, Griesemer, Redstone "Paxos Made Live" (PODC 2007; not fetched, free for M16/M17) · Ongaro PhD thesis (single-server membership changes, not fetched) · antirez "Is Redlock safe?" reply (not fetched) · Google SRE Ch 23 web version (book source, not a reading).

---

## 8. Builder notes and deliberate deviations

- Folder `src/chapters/mastery/15-consensus/`, registry entry `id: 'mastery-15-consensus'`, `book: 'mastery'`, `number: 15`, title `Consensus, Leases & Fencing (Raft)`. Tabs (storageKey `mastery-15-consensus-tabs`): Core & Simulator · Cloud & AI Map · Design Doc Critique · Interview Drills · Real-World Blogs.
- Core & Simulator tab: the five-mechanism table from section 1 as a compact `<table>`, the "what Raft does not give you" pair, the three trade-offs as a short list, then Raft Cluster Lab. Keep the brief under one screen.
- Copy the shape of `ddia/06-replication` (`Simulator.tsx` with presets + Advanced `<details>` with three sub-headings). Node ids stay fixed across topologies; `n4`/`n5` render as `not a voter` in the 3-voter topology (clicking them fails them but the event says it has no effect on quorum).
- Deliberate deviation 1: elections are evaluated in expectation (`E[min]` of uniform timeouts, a closed-form split-vote probability with `1.5 ET` per extra round), not by sampling; there is no per-message simulation. The spurious-election curve `60·e^(−(m−1))` is an indicative shape chosen to be ≈ 0 at etcd's 10× guidance, not a derived rate.
- Deliberate deviation 2: the membership-change model fixes which nodes have adopted the new configuration (direct swap: new config on n3–n5 only; joint: `C_old,new` everywhere) instead of modelling log propagation of configuration entries. The single-server-change bug fixed after the Raft paper (a leader must commit an entry in its term before changing membership) is named in the D-exercises' model answers only, *(unverified detail; check Ongaro's thesis/raft-dev before quoting)*.
- Deliberate deviation 3: the partition is fixed as `{n1,n2} | {n3,n4,n5}` (canvas partitions are a static edge list). Partial (non-transitive) partitions, the liveness case behind PreVote/CheckQuorum, are explained in text and in the term-inflation event, not drawn.
- Deliberate deviation 4: the fencing model assumes the new leader writes its term to the resource on election; if it didn't, the resource would accept the zombie writes until the new leader's first write. One sentence in the fencing-on event says so.
- Deliberate deviation 5: matrix cells marked *(unverified)* must be verified or removed before shipping; DynamoDB lock-client internals, S3 conditional writes, Spanner leader lease length, GCS generation preconditions, ZooKeeper `sync()`/zxid usage, Consul lock-delay default and read modes, KRaft epoch names and the Kubernetes Lease `resourceVersion` usage are from memory. RTTs (1 / 60 / 70 / 80 ms), `CAP_UNITS`, `SIDE_S`, `J` and `CHECK_MS` are indicative and from memory.
- All ids and storage keys prefixed `mastery-15-consensus-`.
