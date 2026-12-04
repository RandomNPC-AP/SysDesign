# Spec: M07 · Clocks, Ordering & ID Generation

- **Slug / chapter id:** `mastery-07-clocks-and-ids` → `src/chapters/mastery/07-clocks-and-ids/` (`index.tsx`, `sim.ts`, `data.tsx`, `Simulator.tsx`).
- **Type:** Primitive → pressured by `mastery-08-chat-system` (per-channel sequence numbers, time-sortable message ids and offline-sync cursors are used there as given).
- **Synthesized sources:** DDIA 2nd Ed Ch 9 (unreliable clocks: time-of-day vs monotonic, NTP step and slew, leap seconds, clock confidence intervals, process pauses) and Ch 10 (ordering guarantees, Lamport timestamps, causality vs total order) · Alex Xu SDI Vol 1 Ch 7 Design a Unique ID Generator (multi-master auto-increment, UUID, ticket server, Snowflake bit layout) · Vitillo UDS Ch 8 Time (physical clocks, Lamport clocks, vector clocks).
- **3-Lens angle:** FAANG = Spanner's TrueTime buys external consistency with commit wait (≈ the clock uncertainty, up to 7 ms), CockroachDB gets most of it from HLC + a max-offset guard and read restarts, and Meta's PTP rollout shrinks the uncertainty window to nanoseconds so commit-wait reads get ~100× faster. Data/Infra = time-sortable ids make range scans and partition pruning cheap; the id timestamp is *generation* time on one node's clock, not event time and not commit order. SaaS = UUIDv4 primary keys scatter B-tree inserts across the whole index; UUIDv7 or a bigint identity keeps inserts append-only; a central sequence is fine until it crosses a region.
- **Overlap boundary (enforced):**
  - LWW on skewed wall clocks losing writes is `ddia-05-replication` / `ddia-06-replication`. Not a headline, not a flaw, not an exercise. The ordering content here is about *causal order of different events* (create then capture), ids and index locality, never "which concurrent write wins".
  - Linearizability, consensus, leases with fencing tokens are `mastery-15-consensus`. TrueTime/commit wait appears as a *clock-uncertainty* mechanism (what ε buys and costs), not as a consensus or linearizability proof. Worker-id leases are named as an option; their fencing is deferred to M15 in one line.
  - Time-leading keys making "now" the hot partition (Bigtable row key) is `mastery-01-partitioning`. Here it is one matrix note ("time-ordered PKs on hash-free range stores: see M01; Spanner uses bit-reversed sequences"), not a flaw. The B-tree locality lesson here is the *opposite* problem on a single node: random keys destroy cache locality.
  - Event time vs processing time, watermarks and late data are reserved for `mastery-19-stream-processing`: one line in the AI angle.
  - Per-channel ordering, delivery receipts and sync cursors are `mastery-08-chat-system`. Here: per-entity sequence numbers as a concept only.
  - RFC flaws must not be: retry storms (B2), mod-N, hot counter rows, timestamp row keys, global indexes (M01), fixed failure-detector timeouts, node density, bootstraps, Merkle depth (M02), TTL cliffs, delete races, load-bearing cache, read-hot key (M03), shared FIFO fan-out, hydrated timelines, offset pagination, unfollow filtering (M04), `acks`/`minISR`, auto-commit, poison retry, short retention (M05), read-your-writes, LWW, unfenced failover (B1).
  - Readings must not be: GitHub 2018, Cloudflare 2020 Byzantine, Dynamo, Discord trillions, AWS retries, or any source in the Continuity Ledger. (The Cloudflare 2017 leap-second post below is a different article.)
- **Primitives used:** `ArchitectureCanvas` (controlled mode, presets, Advanced drawer, `renderPanel` with two Recharts charts), `TradeoffMatrix` (with `category`), `DesignDocCritique`, `ExerciseCard` (`estimate` + `mcq` + 3× `defend`).
- **Honesty rule:** Every latency, throughput and I/O constant is **indicative**. Facts marked *(verified Dec 2026)* were read from the source in this session; *(unverified)* facts come from memory and must be checked before the matrix ships. The UI footnote says "indicative; verify against current docs". The simulator is a closed-form model of one steady state plus one clock event; it is not a time-stepped clock simulation.

---

## 1. The Mental Model (Executive Brief)

### Core problem
A distributed system needs two things from time, and a wall clock gives neither reliably:

1. **Unique names** for things (orders, messages, rows) issued by many machines without asking each other.
2. **Order**: which of two events came first, so that consumers apply them correctly and readers see a consistent snapshot.

Every machine has two clocks. The **time-of-day clock** (`CLOCK_REALTIME`, `System.currentTimeMillis`, Go `time.Now()` wall reading) is synchronised by NTP/PTP and can **jump backwards or forwards** (NTP step, leap second, VM restore, manual fix). The **monotonic clock** never goes backwards but is meaningless across machines. Ids and orderings built on the first clock inherit its jumps; durations built on it can be negative.

| Need | Naive tool | Why it breaks | What works |
|---|---|---|---|
| Unique id, no coordination | Timestamp + random worker id | Clock steps back → same (ts, worker, seq) reissued; random 10-bit worker ids collide by the birthday bound | Snowflake with leased worker ids and a rollback policy; UUIDv7 (74 random bits) |
| Unique id, one source | Central DB sequence | One round trip per id; cross-region RTT caps throughput and puts a SPOF on the write path | Block (hi/lo) allocation: one RTT per B ids, at the cost of gaps and cross-node order |
| Insert-friendly primary key | UUIDv4 | Random keys hit random B-tree leaves: buffer misses, 50/50 page splits (~69% fill), every insert dirties a different page | Time-ordered keys (identity, Snowflake, UUIDv7) append to the right-most leaf |
| "A happened before B" | Compare wall-clock timestamps | Skew between nodes inverts causally related events within the skew window | Lamport / HLC (carry the clock in messages), or a per-entity sequence number |
| "Committed before" for all readers (external consistency) | Hope clocks are close | Unknown error bound | Bounded-uncertainty clocks (TrueTime, ClockBound, fbclock) + commit wait or read restart |

### Why naive solutions fail at scale
1. **"Clocks only move forward."** NTP *steps* the clock when the offset is large (chrony `makestep`, `ntpd` at 128 ms), leap seconds repeat a second, and restored VMs resume with stale time. Cloudflare's DNS computed an RTT with a non-monotonic `time.Now()`, got a negative value on 1 Jan 2017, and `rand.Int63n` panicked on it.
2. **"Snowflake is coordination-free."** Only the timestamp and sequence are. The 10-bit worker id needs coordination: pick it at random and 30 pods collide with ~35% probability, 120 pods with >99.9%.
3. **"Wait for the clock to catch up" is a safe rollback policy.** For a 2 s step it is. For a clock that ran an hour fast and was then corrected, it stalls that generator for an hour.
4. **"Ids are sortable, so they give us event order."** The id's timestamp is *one node's* clock at generation time. Across nodes, any two events closer than the skew can come out in the wrong order, and a block-allocated sequence inverts order for the whole block lifetime.
5. **"UUIDs are just bigger integers."** In a B-tree a random key turns every insert into a random page read once the index outgrows the buffer pool, leaves pages ~69% full, and (in Postgres) writes a full-page image to WAL for each page first touched after a checkpoint. A time-ordered key touches one hot page.
6. **"Use the database sequence; it's simple."** Until checkout runs in three regions and every id is an 80 ms round trip to one primary that is now a single point of failure.
7. **"HLC fixes clocks."** HLC gives causality-respecting timestamps that stay close to physical time, but one node with a clock an hour fast drags every HLC an hour ahead; production systems pair HLC with a max-offset guard that ejects that node (CockroachDB self-terminates the node).

### The 3 trade-offs interviewers actually probe
1. **Coordination vs uniqueness vs size.** *Mid-level:* "Use UUIDs" or "use Snowflake". *Senior/Staff:* places each scheme on three axes: coordination (none / per-node lease / per-id round trip), size (8 vs 16 bytes, which matters in every secondary index), and what a clock fault does (duplicate, stall, error, or reorder). Picks Snowflake with leased worker ids when 64-bit keys matter, UUIDv7 when 16 bytes is fine and leasing is not wanted, a sequence with block allocation inside one region.
2. **Ordering: physical vs logical vs per-entity.** *Mid-level:* "sort by timestamp". *Senior/Staff:* separates *causal* order (Lamport/HLC carried in messages, vector clocks to detect concurrency at O(N) size) from *real-time* order across unrelated clients (needs bounded clock uncertainty: TrueTime commit wait, or CockroachDB's uncertainty restarts), and notes that most business invariants only need **per-entity** order: a version number on the order row beats any global clock.
3. **Index locality vs information leakage and hotspots.** *Mid-level:* "UUIDv7 is better". *Senior/Staff:* time-ordered keys give append-only B-tree inserts and cheap time-range scans; they leak creation time and volume (competitors can count your orders), and on range-partitioned stores they concentrate writes on the newest range (M01), so Spanner recommends UUIDv4 or bit-reversed sequences. Chooses per store: single-node B-tree → time-ordered; range-sharded store → hashed or bit-reversed; public id → separate opaque id.

---

## 2. Interactive Simulator Spec: "ID Lab"

One canvas: client traffic passes through a load balancer to **three id-generator nodes** (representing a fleet of N), each with its own clock fed by a time source; generated ids are inserted into a **B-tree primary-key index** on a database and published to an **event consumer** that orders events by id. A **central sequence** node is used only when the scheme is `DB sequence`. The user chooses a scheme, sets clock skew and fires a clock event (NTP step back, leap second, +1 h jump), then watches duplicate ids, causal inversions, stalls, index I/O and the sequence's throughput ceiling.

Fixed model assumptions (stated in the canvas description): offsets are deterministic (`gen-a` = 0, `gen-b` = +skew/2, `gen-c` = −skew/2; with N > 3 the same spread applies); traffic is spread evenly over N generators; one clock event at a time, applied to `gen-b` unless it says "all nodes"; inserts are single-row; Postgres-like B-tree with 8 KB pages; 5-minute checkpoint interval.

### 2.1 Nodes

| id | label | kind | x | y | sublabel | failable |
|---|---|---|---|---|---|---|
| `clients` | Clients | client | 6 | 50 | `{qps} ids/s` | no |
| `lb` | Load balancer | lb | 20 | 50 | `N = {N} generators` | no |
| `time` | Time source | external | 46 | 8 | `{timeSource}` (NTP pool / smeared / mixed) | no |
| `gen-a` | Generator A | service | 46 | 30 | `offset 0 ms · {r_node}/s` | yes |
| `gen-b` | Generator B | service | 46 | 50 | `offset +{skew/2} ms` + event tag (`stepped −2 s`, `+1 h`) | yes |
| `gen-c` | Generator C | service | 46 | 70 | `offset −{skew/2} ms` | yes |
| `seq` | Central sequence | db | 46 | 92 | `RTT {rtt} ms · block {B}` (sublabel `unused` unless scheme = sequence) | yes |
| `index` | PK B-tree index | db | 78 | 35 | `{indexGB} GB · fill {fill}%` | no |
| `consumer` | Event consumer | service | 78 | 70 | `orders by id` | no |

`height = 420`. No `capacityQps`; `simulate` sets health and utilisation. Group: `{ id: 'fleet', label: 'Generator fleet', x: 36, y: 20, w: 20, h: 60 }`. Canvas `controls.partition` omitted.

### 2.2 Edges

| id | from → to | async | label |
|---|---|---|---|
| `e-cl` | clients → lb | no | `{qps}/s` |
| `e-la` | lb → gen-a | no | `{r_node}/s` |
| `e-lb` | lb → gen-b | no | `{r_node}/s` |
| `e-lc` | lb → gen-c | no | `{r_node}/s` |
| `e-ta` / `e-tb` / `e-tc` | time → gen-a/b/c | yes | `NTP` · `step −2 s` on `e-tb` during the event · `smear` when smeared |
| `e-as` / `e-bs` / `e-cs` | gen-a/b/c → seq | no | `nextval · {rtt} ms` (idle unless scheme = sequence) |
| `e-ai` / `e-bi` / `e-ci` | gen-a/b/c → index | no | `insert` · `{dup} dup` on `e-bi` when duplicates |
| `e-ic` | index → consumer | yes | `ordered by id · {invPct}% inverted` |

Edge state: severed if either end is down; `idle` for `seq` edges unless scheme = sequence and for `time` edges when the clock event is none and source is not mixed; otherwise `active`.

### 2.3 Controls (always visible: 5)

| # | Control | Type | Range / options | Default |
|---|---|---|---|---|
| 1 | Id rate | built-in `qps` slider, unit `ids/s` | 100 – 2,000,000, log-ish steps (100, 1k, 5k, 20k, 100k, 500k, 2M) | 20,000 |
| 2 | Scheme | Segmented | `Snowflake` · `UUIDv4` · `UUIDv7` · `DB sequence` · `HLC` | Snowflake |
| 3 | Clock skew between nodes | Slider, log steps, unit `ms` | 0, 1, 10, 50, 250, 1,000, 60,000 | 10 |
| 4 | Clock event | Segmented | `None` · `Step back 2 s (B)` · `Leap second (all)` · `+1 h for 10 min (B)` | None |
| 5 | Rollback policy | Segmented | `Trust clock` · `Wait` · `Refuse` · `Logical (max(last, now))` | Wait |

Rollback policy applies to Snowflake and UUIDv7; disabled with `disabledText` `n/a (random)` for UUIDv4, `n/a (no clock)` for sequence, `built in (logical)` for HLC. Plus built-in click-to-fail on `gen-*` and `seq`.

### 2.4 Advanced drawer (`<details>`, collapsed; three sub-groups)

**Generators**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Generators N | Slider, log steps | 3, 10, 30, 120, 500, 1024 | 3 | Per-node rate, worker-id collisions |
| Worker-id assignment | Segmented | `Static config` · `Lease (etcd/ZK)` · `Random at start` · `Cloned image` | Lease | Duplicate ids |
| Worker-id bits | Slider | 5, 8, 10, 13 | 10 | Collision probability, max N |
| Sequence bits | Slider | 8, 10, 12, 16 | 12 | Per-node ceiling |
| UUIDv7 monotonic counter | Toggle | off / on | on | v7 order on step back |
| Elapsed time measured with | Segmented | `Monotonic` · `Wall clock` | Monotonic | Negative durations |

**Clocks & ordering**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Time source | Segmented | `NTP (steps)` · `Leap-smeared` · `Mixed fleet` | NTP | Leap behaviour |
| Mean causal follow-up gap G | Slider, log steps (ms) | 1, 5, 20, 100, 1,000 | 20 | Inversion probability |
| Propagate HLC in requests | Toggle | on / off | on | HLC causal order |
| HLC max-offset guard | Segmented | `None` · `250 ms` · `500 ms` | 500 ms | +1 h trap |

**Sequence & index**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Sequence RTT | Slider (ms) | 0.5, 2, 20, 80 | 0.5 | Ceiling, latency |
| Block size B (ids per nextval) | Slider, log steps | 1, 10, 100, 1,000, 10,000 | 1 | Ceiling, gaps, order |
| Connection pool to sequence | Slider | 8, 32, 128 | 32 | Ceiling |
| Rows in table | Slider, log steps | 1M, 10M, 100M, 1B, 2B, 10B | 100M | Index size |
| Buffer pool for this index (GB) | Slider | 1, 4, 8, 32, 128 | 8 | Miss rate |

### 2.5 State rules and math (pure, deterministic, bounded)

Closed-form, no randomness. `simulate = makeSimulate(params)` memoized on params. Every output goes through `finite()`.

**Constants (indicative)**
```
PAGE_B          = 8192
CHECKPOINT_S    = 300            // Postgres default checkpoint_timeout (5 min)
ENTRY_OVH_B     = 12             // index tuple header + item pointer, indicative
FILL_SEQ        = 0.90           // right-most splits leave ~90% (Postgres leaf fillfactor)
FILL_RAND       = 0.69           // random inserts converge to ~ln 2 fill
SEQ_MAX_NEXTVAL = 200_000        // nextval calls/s one sequence sustains, indicative
DB_SERVICE_MS   = 0.1            // server time per nextval
REQ_LATENCY_S   = 0.05           // typical in-flight request duration for negative-duration count
STEP_BACK_S     = 2;  LEAP_S = 1;  JUMP_S = 3600;  JUMP_RUN_S = 600
HLC_LOGICAL_MAX = 65_535         // 16-bit logical counter
DUP_MAX         = 1e12           // label ">1T (saturated)"
TIME_MAX_S      = 2_592_000      // 30 d
```

**Step 1: per-node rate and node offsets**
```
N_live  = max(N - failedGenerators, 0)          // failedGenerators = count of clicked gen-* nodes (scaled: each = N/3 nodes)
r_node  = N_live > 0 ? qps / N_live : 0          // ids/s per generator
k       = r_node / 1000                          // ids per ms per node
offsets = { a: 0, b: +skew/2, c: -skew/2 }       // ms
```
If `N_live == 0`: all ids fail, event "no generators".

**Step 2: capacity and latency per scheme**
```
seqCap  = 2^seqBits * 1000                       // ids/s per Snowflake node (12 bits: 4,096,000)
snowflake / hlc:  ceiling = N_live * (scheme == hlc ? (HLC_LOGICAL_MAX + 1) * 1000 : seqCap)
uuidv4 / uuidv7:  ceiling = "CPU-bound" (display "no coordination limit"); numeric 1e12 for maths
sequence:
  callsPerS = min(pool * 1000 / (rtt + DB_SERVICE_MS), SEQ_MAX_NEXTVAL)
  ceiling   = callsPerS * B
  p99_ms    = (1 / B) >= 0.01 ? rtt + DB_SERVICE_MS : 0.01    // refill once every B ids
  gapsOnCrash = N * B                            // ids burned if every generator dies with a full block
  seqDown   = seq node failed
  survive_s = seqDown ? (B > 1 ? min((B / 2) / max(r_node, 1e-9), TIME_MAX_S) : 0) : n/a
util    = min(qps / max(ceiling, 1e-9), 10)      // label ">1000%"
throttled = max(qps - ceiling, 0)                // ids/s rejected or delayed
```

**Step 3: worker-id duplicates (Snowflake and HLC-with-node-id)**
```
W = 2^workerBits
collProb = assignment == random ? 1 - exp(-N * (N - 1) / (2 * W))
         : assignment == cloned ? 1
         : assignment == static && N > W ? 1 : 0
// expected duplicate ids/s from ONE colliding pair: both nodes issue (ts, seq) in the same ms
pairDupPerMs = k >= 1 ? k : (1 - exp(-k))^2
dupWorker_s  = collProb * pairDupPerMs * 1000        // ids/s, shown per day too
```
`static && N > W` emits "N exceeds 2^workerBits: ids cannot be unique". UUIDv4/v7: worker id not used (random bits); UUIDv7 collision ≈ 0 (74 random bits; display `≈0`).

**Step 4: clock events** (affected = `gen-b` for step back and jump; all nodes for leap)
```
D = event == stepBack ? STEP_BACK_S : event == leap ? LEAP_S : event == jump ? JUMP_RUN_S : 0
affectedNodes = event == leap ? N_live : (event == none ? 0 : max(N_live / 3, 1))  // B stands for a third of the fleet
if timeSource == smeared and event == leap: D = 0 (no step); skewExtra = 0
if timeSource == mixed   and event == leap: D = 0 for smeared half, LEAP_S for the rest; skewExtra = 500 ms   // mid-smear disagreement

Snowflake:
  trust:   dupClock = affectedNodes * pairDupPerMs * 1000 * D          // reissued (ts, seq) pairs
           // jump: duplicates appear ONE HOUR LATER when real time reaches the ids issued while ahead
  wait:    stall_s  = event == jump ? JUMP_S : D;  idsDelayed = affectedNodes * r_node * stall_s
           // during the stall the LB keeps routing to the node: requests queue or time out
  refuse:  idsFailed = affectedNodes * r_node * (event == jump ? JUMP_S : D)
  logical: dupClock = 0; stall = 0; aheadBy_s = event == jump ? JUMP_S : D   // ids from B sort ahead of other nodes
UUIDv7:
  dup = 0 always (74 random bits)
  counter on:  monotonic within node; same policies as Snowflake for stall (wait) / logical
  counter off: idsOutOfOrder = affectedNodes * r_node * D   // ids sort before ids issued in the last D seconds
UUIDv4: unaffected (no clock)
Sequence: unaffected (no clock)
HLC:
  step back / leap: no dup, no stall; logical counter climbs while physical < l:
    cPeak = r_node * D                                           // ids issued at that node while its physical clock is behind l
    if cPeak > HLC_LOGICAL_MAX: overflow -> l advanced by 1 ms per 65,536 ids (ids run ahead of real time by cPeak/65536 ms), event
  jump +1 h:
    guard == none: every node's HLC is pulled 1 h ahead on first message (if propagate on); aheadBy_s = JUMP_S for ALL nodes
    guard set:     gen-b's messages exceed the guard; gen-b self-terminates (health down); capacity -1/3; aheadBy_s = 0
negDurations = durationClock == wall && event in {stepBack, leap} ? affectedNodes * r_node * REQ_LATENCY_S : 0
hugeDurations = durationClock == wall && event == jump ? affectedNodes * r_node * REQ_LATENCY_S : 0   // +3600 s: timeouts fire
```
All results clamp to `DUP_MAX` / `TIME_MAX_S`.

**Step 5: causal inversions (event consumer orders by id)**
A request on one node is followed, after gap `g ~ Exp(mean G)`, by a causally dependent request landing on a uniformly random node (1/3 same node). The pair is inverted when the second node's clock is behind the first by more than `g`.
```
s = skew + skewExtra
P(d) = 1 - exp(-d / G)
Snowflake / UUIDv7 (time-ordered):  pInv = (2 * P(s/2) + P(s)) / 9      // 3 of 9 ordered node pairs are "behind"; max 1/3
  + clock event with logical/trust ahead: add (2/9) * P(aheadBy_s*1000)  // the ahead node's ids beat others'
UUIDv4:     pInv = 0.5 (no time order; display "random")
Sequence:   B == 1 ? 0 : (2/3) * 0.5 * P(blockLife_ms), blockLife_ms = B / max(r_node, 1e-9) * 1000
HLC:        propagate ? 0 : same as Snowflake
pInv = clamp(pInv, 0, 0.5)
```
Display as `{pInv%} of causal pairs`, plus the window: `inversion window {s} ms` (Snowflake), `{blockLife} ms` (sequence).

**Step 6: index locality (B-tree primary key)**
```
keyB    = scheme in {uuidv4, uuidv7, hlc} ? 16 : 8
entryB  = keyB + ENTRY_OVH_B
fill    = scheme == uuidv4 ? FILL_RAND : FILL_SEQ
indexB  = rows * entryB / fill
pages   = indexB / PAGE_B
missRate = scheme == uuidv4 ? max(0, 1 - bufferGB * 2^30 / max(indexB, 1)) : 0      // time-ordered: only the right-most leaf is hot
readIOPS = qps * missRate
dirtied  = scheme == uuidv4 ? min(pages, qps * CHECKPOINT_S)
                            : qps * CHECKPOINT_S * entryB / (PAGE_B * fill)
writeMBs = dirtied * PAGE_B / CHECKPOINT_S / 1e6                // data-page writes
fpwMBs   = writeMBs                                             // full-page images in WAL: first touch after checkpoint
ioAmp    = writeMBs / max(qps * entryB / 1e6, 1e-9)             // bytes written per byte of key inserted
```
`sequence` with `B > 1`: still append-only per block, model as time-ordered. `HLC` as 16-byte time-ordered. Clamp `readIOPS` 1e8, `writeMBs` 1e6.

**Bounds at slider extremes.** `qps = 2M, N = 3`: `k = 667/ms` < 4,096, fine; `sequence, rtt 80, pool 8, B 1`: `callsPerS = 99.9`, `util` clamp 10 (`>1000%`). `N = 1024, workerBits = 5, static`: `N > W` path, collProb = 1, no NaN. `skew = 60,000, G = 1`: `P → 1`, `pInv = 1/3`. `rows = 10B, uuidv4, buffer 1 GB`: `missRate ≈ 0.997`. `N_live = 0`: `r_node = 0`, `k = 0`, all rates 0, health down. Every division guards with `max(·, 1e-9)`; `exp` arguments are ≤ 0, so no overflow.

### 2.6 Metrics row (`CanvasMetric[]`, ≤ 8)

| Label | Value | Tone |
|---|---|---|
| Duplicate ids | `{dupWorker_s}/s` + `{dupClock} in event` or `0` | ok if 0, bad otherwise |
| Causal pairs inverted | `{pInv}%` + `window {s} ms` | ok `0`, warn `<5%`, bad `≥5%` (UUIDv4: neutral `random`) |
| Throughput ceiling | `{ceiling}/s` + `{util}%` | ok `<70%`, warn `<100%`, bad `≥100%` |
| Id latency p99 | `{p99_ms} ms` (local schemes: `<0.01 ms`) | ok `<1`, warn `<20`, bad `≥20` |
| Stalled / failed ids | `{idsDelayed or idsFailed}` + `{stall_s} s` | ok 0, warn `<10 s`, bad otherwise |
| Index I/O | `{readIOPS} reads/s · {writeMBs + fpwMBs} MB/s` | ok / warn `>50 MB/s` / bad `>200 MB/s` |
| Index size | `{indexGB} GB · fill {fill%} · hit {1-missRate}%` | warn if missRate > 0.5 |
| Clock trust | `ahead {aheadBy}` / `neg. durations {negDurations}` / `ok` | bad when either non-zero |

Tooltips (`hint`) state the formula in one line.

### 2.7 `renderPanel`
1. **Id timestamp vs real time** (line chart, 12 s window, 120 points): y = timestamp embedded in the id minus real time (s) for A, B, C. Event fires at t = 4 s on B. `Trust`: B's line drops by 2 and climbs back (shaded "reissued range"). `Wait`: B's line flat-lines (gap = no ids). `Logical`: B stays at the last value and rejoins. For `+1 h` the y-axis switches to a log-ish label `+3600 s` with a broken-axis note rather than plotting 3600 (keeps the chart readable; finite values only).
2. **Index cost by scheme** (grouped bar chart): for the current `rows`, `qps` and buffer, bars of `writeMBs + fpwMBs` and `readIOPS / 1000` for each of the five schemes, current scheme highlighted (sky). This is the picture that makes UUIDv4 fail visibly.

### 2.8 Events (each failure explains why)
Emit exactly the ones that apply:
- Snowflake + trust + step back/leap: `B's clock went back {D} s and the generator trusted it: it reissued timestamps it had already used, and with the sequence restarting at 0 each ms, {dupClock} ids collide. Use a rollback policy: wait (short steps) or refuse.`
- Snowflake + wait + jump: `B ran 1 h fast for 10 min, then NTP corrected it. "Wait until the clock passes the last timestamp" now means waiting 1 h: B issues nothing and its requests queue. Wait is safe only when steps are small; cap it and fail over.`
- Snowflake + trust + jump: `B issued ids up to 1 h in the future. No collision now; in 1 h real time reaches those timestamps and {dupClock} ids collide, long after anyone remembers the incident.`
- refuse: `Generator refused {idsFailed} ids for {stall} s: correct and loud. Callers need retries to another generator.`
- logical: `B issues max(last, now): no duplicates and no stall, but its ids sort {aheadBy} ahead of A and C, so order across nodes is wrong until real time catches up.`
- worker collision: `{N} generators chose random {workerBits}-bit ids: P(two share one) = {collProb}. A sharing pair duplicates ~{dupWorker_s} ids/s whenever both issue in the same ms. Lease worker ids (etcd/ZooKeeper/DB row) and release them on shutdown.` Cloned: `Two nodes booted from one image with the same static worker id.`
- `pInv ≥ 1%`: `{pInv}% of causally related events on different nodes get ids in the wrong order: clocks differ by up to {s} ms and follow-ups arrive after ~{G} ms. Ids are unique, not causal. Carry a Lamport/HLC timestamp or a per-entity version.`
- HLC (propagate on): `HLC: each message carries max(local, received) clock, so a reply always sorts after what it answers. Physical skew no longer inverts causal pairs.`
- HLC + jump + no guard: `B's clock ran 1 h fast. HLC takes the max of what it hears, so every node's timestamps are now 1 h ahead and stay there until real time catches up. Add a max-offset guard.`
- HLC + jump + guard: `B's offset exceeded the {guard} max-offset guard; B shut itself down rather than poison the cluster's clocks (CockroachDB does this).`
- HLC logical overflow: `B's physical clock stood still for {D} s while {cPeak} ids were issued: the 16-bit logical counter overflowed and HLC had to run ahead of real time.`
- UUIDv7 counter off + step back: `UUIDv7 with random low bits: after the step, B's ids sort before ids it issued {D} s ago. Unique, but no longer monotonic per node. Use the RFC 9562 monotonic counter.`
- UUIDv4 with `missRate > 0.2`: `UUIDv4 keys land on random leaves. The {indexGB} GB index is {ratio}× the buffer pool, so {missRate}% of inserts read a page from disk, and each insert dirties a different page: {writeMBs} MB/s of page writes plus the same again as WAL full-page images. A time-ordered key writes {seqWriteMBs} MB/s.`
- sequence `util ≥ 1`: `Each nextval is a {rtt} ms round trip; {pool} connections cap the sequence at {ceiling}/s. Allocate blocks (B ids per call) or generate ids locally.`
- sequence `B > 1`: `Block allocation: one round trip per {B} ids, but up to {gapsOnCrash} ids are burned on a crash and ids from different generators interleave out of order for ~{blockLife} ms.`
- seq node failed: `B = 1`: `Central sequence down: every id request fails. It was a single point of failure on the write path.` `B > 1`: `Sequence down: generators survive ~{survive_s} s on their cached blocks.`
- `negDurations > 0`: `{negDurations} in-flight requests measured a negative duration because elapsed time used the wall clock. Cloudflare's DNS fed one into rand.Int63n and panicked on 1 Jan 2017. Use the monotonic clock for durations.`
- `hugeDurations > 0`: `{hugeDurations} in-flight requests measured +3600 s and hit their timeouts at once.`
- leap + smeared: `Leap second smeared over 24 h (≈11.6 ppm): no step, no duplicates. Smeared clocks are up to 0.5 s off true UTC mid-smear, which is fine only if every node smears the same way.`
- leap + mixed: `Half the fleet smears and half steps: for hours the halves disagree by up to 0.5 s, inflating every inversion window.`

### 2.9 Failure presets (buttons above the canvas; each sets canvas state + params, resets all else to defaults)

| Preset (name) | Real incident / trap | Settings | What the user sees |
|---|---|---|---|
| **Leap second, wall-clock durations** | Cloudflare DNS, 1 Jan 2017: negative `time.Now()` difference panicked `rand.Int63n` | qps 100,000 · Snowflake · Trust clock · Leap second (all) · Time source NTP · Elapsed = Wall clock · N 30 | Duplicate ids across all 30 nodes for 1 s (≈ 100k reissued), plus `5,000` negative durations. Switch to Leap-smeared or Monotonic + Wait: both go to 0. |
| **Random worker ids on autoscale** | Interview trap: "Snowflake needs no coordination" | qps 20,000 · Snowflake · N 120 · assignment Random at start · workerBits 10 | `P(collision) > 99.9%`, duplicates ~24/s from one sharing pair (k = 0.167/ms, `(1 − e^−k)² × 1000`), re-rolled on every deploy. Switch to Lease: 0. |
| **Clock 1 h fast, then corrected** | VM restored from snapshot / bad NTP source; "wait for the clock" trap | qps 20,000 · Snowflake · Wait · `+1 h for 10 min (B)` | B stalls for 3,600 s; a third of capacity queues. Switch to Logical: no stall, B's ids sort 1 h ahead. Switch scheme to HLC with guard None: every node is 1 h ahead; set guard 500 ms: B self-terminates instead. |
| **UUIDv4 primary key at 2B rows** | Common SaaS regression: random PKs outgrow RAM | qps 20,000 · UUIDv4 · rows 2B · buffer 8 GB | Index ≈ 81 GB, 90% insert misses (≈ 18,000 reads/s), ≈ 160 MB/s page writes + 160 MB/s WAL FPW. Switch to UUIDv7: ≈ 62 GB (16-byte key, 90% fill), ~0 misses, ≈ 0.6 MB/s page writes. Snowflake (8-byte): ≈ 44 GB. |

(A fifth trap, "cross-region sequence", is reachable without a preset: scheme DB sequence, RTT 80 ms, B 1, pool 32 → ceiling ≈ 400/s.)

Reset (built-in) calls `onReset` to restore defaults. Presets display a one-line caption of the incident under the buttons.

---

## 3. Cloud & Open-Source Deep Comparison (`<TradeoffMatrix />`)

`category` values: `Clock`, `Id source`. Providers: `aws`, `azure`, `gcp`, `oss`. Facts marked *(verified Dec 2026)* were read from vendor docs or the readings in this session; everything else is *(unverified)* and must be checked or removed before shipping. No prices in cells.

Different axis from earlier matrices: Spanner, Cosmos DB, DynamoDB, Aurora and CockroachDB appear here only for their **clock and id-generation** behaviour, not replication, partitioning, caching or fleet operations.

### 3.1 Criteria

| key | label | kind | unit | higherIsBetter | description |
|---|---|---|---|---|---|
| `what` | Provides | text | | | Clock service, id generator or both |
| `timeOrdered` | Time-ordered | boolean | | | Values sort roughly by creation time |
| `bytes` | Id size | number | bytes | false | Stored size of one id (`null` for clock rows) |
| `coordination` | Coordination | text | | | None / per-node / per-id round trip |
| `bound` | Error bound or ceiling | text | | | Clock uncertainty, or id throughput limit |
| `clockFault` | On a clock fault | text | | | What a step back or bad clock does |
| `locality` | B-tree locality | rating | | true | 5 = append-only inserts, 1 = random |
| `ops` | Ops ease | rating | | true | 5 = nothing to run |

### 3.2 Options (values; `notes` in 3.3)

| id | name | provider | category | what | timeOrdered | bytes | coordination | bound | clockFault | locality | ops |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `aws-timesync` | Amazon Time Sync + ClockBound | aws | Clock | NTP/PTP + error-bounded API | true | null | None | Microsecond-accurate via PHC on supported Nitro instances *(verified)* | ClockBound returns [earliest, latest]; app decides | null | 5 |
| `aurora-seq` | Aurora / RDS PostgreSQL sequence | aws | Id source | `bigint` identity / `nextval` | true | 8 | Per-id round trip (or CACHE per session) | One writer; RTT-bound across regions | None (no clock) | 5 | 5 |
| `ddb-counter` | DynamoDB atomic counter item | aws | Id source | `UpdateItem ADD` on one item | true | 8 | Per-id round trip to one item | One item = one partition (see M01) | None | 3 | 4 |
| `azure-time` | Azure VM time sync (Hyper-V host / PTP device) | azure | Clock | Host time via VMICTimeSync / `/dev/ptp_hyperv` *(unverified)* | true | null | None | Not published as a bound *(unverified)* | Host-driven steps possible after pause/migration *(unverified)* | null | 4 |
| `azure-sql-seq` | Azure SQL `IDENTITY` / `SEQUENCE` | azure | Id source | Identity column, sequence object, `NEWSEQUENTIALID()` | true | 8 | Per-id (cached) | One primary | None | 5 | 5 |
| `cosmos-ids` | Cosmos DB `id` + `_ts` | azure | Id source | Client-supplied `id`; `_ts` system timestamp | false | 16 | None (client generates) | No server sequence | `_ts` is server time, seconds *(unverified)* | 3 | 5 |
| `spanner-tt` | Spanner TrueTime + commit timestamps | gcp | Clock | Commit timestamps with external consistency | true | 8 | Commit wait ≈ ε | ε up to ~7 ms *(verified, via CockroachDB post)* | Waits out uncertainty | null | 5 |
| `spanner-keys` | Spanner bit-reversed sequence / UUIDv4 keys | gcp | Id source | `bit_reversed_positive` sequence, `GENERATE_UUID()` *(unverified names)* | false | 8 | None (server-side) | Distributed by design | None | 2 | 5 |
| `gcp-ntp` | Google metadata-server NTP (leap smear) | gcp | Clock | NTP with 24 h linear leap smear *(unverified)* | true | null | None | ms-class *(unverified)* | Smear: no step; mixing with non-smeared sources skews ≤ 0.5 s | null | 5 |
| `chrony-ptp` | chrony / linuxptp (self-run) | oss | Clock | NTP or PTP daemon | true | null | None | NTP ms; PTP ns-class (Meta E2E ≈ 92 ns *(verified)*) | `makestep` can step; slew otherwise | null | 2 |
| `snowflake` | Snowflake-style (Twitter layout, Sonyflake) | oss | Id source | 41 ms + 10 worker + 12 seq | true | 8 | Per-node worker id | 4,096 ids/ms/node | Duplicates or stall unless rollback policy | 5 | 3 |
| `uuidv7` | UUIDv7 / ULID (RFC 9562) | oss | Id source | 48-bit Unix ms + 74 random bits *(verified)* | true | 16 | None | CPU-bound | No duplicates; order breaks without monotonic counter | 4 | 5 |
| `uuidv4` | UUIDv4 | oss | Id source | 122 random bits | false | 16 | None | CPU-bound | Unaffected | 1 | 5 |
| `mongo-oid` | MongoDB ObjectId | oss | Id source | 4-byte seconds + 5-byte random + 3-byte counter *(unverified)* | true | 12 | None | Counter per process | Second-resolution order only | 4 | 5 |
| `crdb-hlc` | CockroachDB HLC + `unique_rowid()` | oss | Both | HLC timestamps; 64-bit time+node row ids *(unverified layout)* | true | 8 | None per id; clock offset checked | Max offset (configurable); node self-terminates if exceeded *(verified)* | Uncertainty restarts (≤ max offset) | 4 | 3 |

### 3.3 Notes (expandable per row; render all)

- **Amazon Time Sync + ClockBound:** Local endpoint `169.254.169.123` (IPv6 `fd00:ec2::123` on Nitro) *(verified)*. Microsecond accuracy comes from the PTP hardware clock (PHC) exposed through ENA (driver 2.10.0+) on Linux; the enhanced service requires a `precision-time` placement-group strategy on listed families (M7a/M7g/M7i, C7a/C7i, R7a/R7i, I8g and later) *(verified)*. **Leap seconds differ by path:** the public `time.aws.com` endpoint smears, the PHC "will add the leap second following UTC standards" (steps) *(verified)*, so mixing the two in one fleet reproduces the "mixed smear" preset. Link-local services including NTP are limited to 1,024 packets/s per instance *(verified)*. ClockBound returns an interval, not a point, which is what a commit-wait or "is this timestamp in the past" check needs. Aurora DSQL uses this clock infrastructure (AWS Database Blog part 5; body not read in this session).
- **Aurora / RDS PostgreSQL sequence:** `nextval` is non-transactional: rolled-back inserts leave gaps, and `CACHE n` gives each session a private block, so ids from two sessions interleave out of commit order (the sequence-block inversion in the simulator). Ids are not commit order even with `CACHE 1`: a transaction that took id 100 can commit after id 101. Logical replication does not replicate sequence state *(unverified for current major versions)*: after a blue/green or logical cut-over, reset sequences or collide. Cross-region writers to one sequence pay the RTT per id.
- **DynamoDB atomic counter item:** A single counter item is one partition key on one partition; its per-partition write limit (see M01, not re-matrixed) caps id throughput, and every id is a conditional write round trip. Use it to hand out **blocks** (ADD 1,000) for hi/lo allocation, never per id. DynamoDB itself hashes the partition key, so time-ordered ids as partition keys do not hot-spot; time-ordered *sort keys* within one partition key do.
- **Azure VM time sync:** Linux VMs get host time via Hyper-V (VMICTimeSync) and a PTP clock source; chrony is the recommended client *(unverified)*. Host maintenance and live migration can pause a VM; on resume the guest clock is corrected, which is a step from the application's point of view. Treat VM pause as a clock event.
- **Azure SQL `IDENTITY` / `SEQUENCE`:** Identity values are cached; after a restart or failover the cache is lost and the next value jumps, typically by 1,000 (`int`) or 10,000 (`bigint`) *(unverified)*. `IDENTITY_CACHE = OFF` removes the jump at a throughput cost. `NEWSEQUENTIALID()` is sequential only per machine and restarts lower after a reboot *(unverified)*; it is not a global ordering.
- **Cosmos DB `id` + `_ts`:** No server-side auto-increment; the client supplies `id` (string, unique within a logical partition). `_ts` is the server's last-modified time in epoch seconds *(unverified)*: too coarse to order events and changed on every update. Change-feed order is guaranteed only within a logical partition key, so ordering requirements become a partition-key choice.
- **Spanner TrueTime + commit timestamps:** TrueTime exposes `[earliest, latest]`; a read-write transaction picks a commit timestamp and **waits until `earliest` passes it** before releasing locks, so any later transaction anywhere gets a larger timestamp (external consistency). Google's bound is quoted at 7 ms (CockroachDB post) *(verified)*. `PENDING_COMMIT_TIMESTAMP()` writes the commit timestamp into a column *(unverified name)*, but using it as a leading key hot-spots the newest split (M01).
- **Spanner bit-reversed sequence / UUIDv4 keys:** Spanner is range-partitioned, so monotonically increasing keys hot-spot (M01). It recommends UUIDv4 or a bit-reversed positive sequence, deliberately giving up the locality this chapter praises; the right key depends on the storage engine *(unverified function names)*.
- **Google metadata-server NTP:** Smears leap seconds over 24 h (≈11.6 ppm) *(unverified)*. Never mix smeared and non-smeared upstreams in one fleet: during the smear window the two groups disagree by up to 0.5 s.
- **chrony / linuxptp:** chrony slews small offsets and steps only under `makestep` (commonly "step if > 1 s in the first 3 updates") *(unverified default)*; disabling steps entirely means a large offset takes hours to slew. Meta's PTP deployment reports end-to-end ≈ 92 ns, keeps Time Card-to-NIC offset within ±50 ns, and its `fbclock` API returns `earliest_ns`, `latest_ns` and a window of uncertainty rather than "now"; commit-wait reads were roughly 100× faster than with NTP *(all verified)*. Running it means GNSS antennas, Time Cards, holdover and monitoring.
- **Snowflake-style:** 1 sign + 41-bit ms (≈ 69.7 years from a custom epoch) + 10-bit worker + 12-bit sequence = 4,096 ids/ms/node. The worker id is the coordination you cannot skip: lease it (etcd/ZooKeeper/a DB row with TTL) and release it on shutdown; lease fencing is M15. Pick a rollback policy (wait with a cap, refuse, or logical). Sonyflake uses 10 ms units and 16-bit machine ids for a longer lifetime at lower per-node rate *(unverified)*. The Twitter announcement post was not reachable in this session (HTTP 403) and is not cited.
- **UUIDv7 / ULID:** RFC 9562 (May 2024) defines `unix_ts_ms` (48 bits) + `ver` + `rand_a` (12) + `var` + `rand_b` (62) *(verified)*. Monotonicity within a millisecond is optional: a dedicated counter, a randomly seeded counter, or sub-ms clock bits in `rand_a`, and "counter rollovers MUST be handled by the application" *(verified)*. The RFC "makes no requirement or guarantee about how close the clock value needs to be to the actual time" *(verified)*: a v7 id is a sort hint, not a timestamp you can trust. Leaks creation time. PostgreSQL 18 added a native `uuidv7()` *(unverified)*.
- **UUIDv4:** RFC 9562 itself calls out UUIDv4's "poor database-index locality" *(verified)*. Right choice on range-sharded stores (Spanner, Bigtable-style) and for unguessable public ids; wrong choice as the clustered primary key of a large single-node B-tree (InnoDB, SQL Server clustered index, Postgres PK).
- **MongoDB ObjectId:** Time-prefixed at second resolution with a per-process random and an incrementing counter *(unverified layout)*: unique without coordination, roughly time-ordered across processes only to the second.
- **CockroachDB HLC + `unique_rowid()`:** Transactions get HLC timestamps; a read that sees a value within `[ts, ts + max offset]` restarts at a higher timestamp, never more than once per node and never for longer than the uncertainty interval (a 2 ms read can become 4 ms) *(verified)*. Nodes compare offsets periodically and **self-terminate** if the configured maximum is exceeded *(verified)*. Default max offset value not confirmed in this session *(unverified: commonly 500 ms)*. `unique_rowid()` is time + node id, which hot-spots ranges like any monotonic key (prefer UUID for PKs on CockroachDB) *(unverified guidance)*.

Footnote: `Indicative; verify against current vendor docs. "Verified Dec 2026" means read from the vendor's documentation or the cited reading on the build date; unmarked or (unverified) cells need a check.`

---

## 4. AI-Systems Angle (concise; render in the Cloud & AI tab)

- **Request, trace and run ids:** LLM gateways issue a request id per call that flows into billing, traces and eval logs. Time-sortable ids (UUIDv7) let the lakehouse prune partitions by id range and keep the request-log index append-only at 100k+ calls/s; UUIDv4 there reproduces the index-I/O preset. W3C trace ids are random by design; do not sort traces by them.
- **Token metering and billing:** Usage events are stamped on the inference node's clock. Skew or a step back can land a request in the wrong billing hour or month; meter on a server-assigned, monotonic per-tenant sequence and treat wall time as a label. (Event-time windows and late data: M19.)
- **Multi-agent and tool-call ordering:** Agents exchanging messages across services need causal order ("tool result after tool call"), not wall-clock order. Carry a Lamport/HLC counter or a per-conversation sequence number in every message; idempotency keys for tool calls should be generated once by the caller (UUIDv7) and reused on retry.
- **Training checkpoints and data loaders:** The global step is a logical clock. Checkpoint names, LR schedules and resume logic keyed on wall time break after a node restore; keyed on step they do not.
- **Cluster traces and collectives:** Merging per-GPU traces to find the straggler in an all-reduce needs clocks aligned to well under the step time; ms-class NTP can make a fast rank look slow. This is one reason PTP-class sync (Meta's rollout) is spreading into training clusters.
- **Vector-store and KV-cache keys:** Prefix-cache and embedding keys should be content hashes, not time-based ids: identical prompts must map to the same key on every node regardless of clock.

---

## 5. Flawed Design Doc Exercise

### 5.1 The RFC (≈300 words; render with `DesignDocCritique`, `storageKey: 'mastery-07-clocks-and-ids-rfc'`)

```ts
doc: {
  title: 'RFC-311: Local Snowflake IDs for Orders and Payment Attempts',
  author: 'Daniel Okafor, Checkout Platform',
  status: 'In review',
  date: '2026-11-24',
  reviewers: ['Payments', 'Data Platform', 'SRE'],
  sections: [
    { heading: 'Context', blocks: [{ type: 'p', content: [
      'Orders use a Postgres bigserial today, and every region calls the primary in us-east-1 to allocate an id. ',
      'Cross-region allocation adds about 80 ms to checkout and makes that primary a single point of failure. ',
      'We will generate 64-bit Snowflake-style ids inside the checkout service instead.'
    ]}]},
    { heading: 'Design', blocks: [{ type: 'p', content: [
      'Each id is a 41-bit millisecond timestamp, a 10-bit worker id and a 12-bit sequence. ',
      { text: 'Pods pick a random worker id between 0 and 1023 at startup, so no coordination service is needed. ', flawId: 'random-worker-id' },
      'The timestamp comes from the pod clock, which chrony keeps within a few milliseconds of UTC. ',
      { text: 'If the clock reads earlier than the last issued timestamp, the generator logs a warning and keeps issuing ids. ', flawId: 'clock-rollback' },
      'The custom epoch is January 2024, which leaves room for about 69 years.'
    ]}]},
    { heading: 'Downstream use', blocks: [{ type: 'list', items: [
      [ { text: 'The ledger consumer sorts each order\'s events by id, so payment_captured is always applied after order_created even when they come from different services. ', flawId: 'id-as-causal-order' } ],
      [ { text: 'Payment attempts keep their client-generated UUIDv4 as a CHAR(36) primary key in MySQL, which also serves as the idempotency key. ', flawId: 'uuidv4-clustered-pk' } ],
      [ 'Analytics will read the creation time from the id instead of storing a separate column. ' ]
    ]}]},
    { heading: 'Capacity and rollout', blocks: [{ type: 'p', content: [
      'We expect 15,000 orders per second at peak across 120 checkout pods in three regions. ',
      'The bigserial column stays for two weeks while we dual-write and compare the two ids. ',
      'Alerting covers generator errors and sequence exhaustion per pod, and rollout follows region by region.'
    ]}]}
  ]
}
```
(Word count ≈ 300. The builder should keep plain segments of similar length to the flaw segments so no sentence stands out.)

### 5.2 Flaws and Staff-level review comments

| id | severity | category | location | Flaw |
|---|---|---|---|---|
| `random-worker-id` | critical | Uniqueness | Design, sentence 2 | Random 10-bit worker ids across 120 autoscaling pods: birthday collision is near-certain, so ids are not unique |
| `clock-rollback` | critical | Clock rollback | Design, sentence 4 | Trusting a clock that went backwards reissues (timestamp, worker, sequence) triples: duplicate ids |
| `id-as-causal-order` | major | Ordering | Downstream use, bullet 1 | Id order across pods is wall-clock order within the skew window, not causal order |
| `uuidv4-clustered-pk` | major | Index locality | Downstream use, bullet 2 | UUIDv4 `CHAR(36)` as InnoDB clustered primary key: random inserts into the table itself, 36+ bytes copied into every secondary index |

**Comments (Staff reviewer; `fix` is the collapsible "Suggested fix"):**

1. **`random-worker-id`:** "With 120 pods choosing from 1,024 ids, P(at least two share one) = `1 − exp(−120·119/2048)` ≈ 99.9%, and every deploy or scale-up rolls the dice again. Two pods sharing a worker id at 125 ids/s each issue the same `(ms, seq=0)` in ≈1.4% of milliseconds: ~14 duplicate order ids per second, ~1.2M a day, each one either a failed insert at checkout or, worse, two customers' orders merged by an upsert. 'No coordination service needed' is the bug: Snowflake moves coordination from every id to every pod start, it does not remove it." **Fix:** "Lease worker ids: a row per id in the existing Postgres (or etcd/ZooKeeper) claimed with a TTL and renewed; release on shutdown; refuse to issue ids without a live lease. Fencing a pod whose lease expired during a GC pause is the M15 problem: at minimum stop issuing ids once the lease is past its TTL by the local monotonic clock. Alarm on lease churn. If 64 bits are not required, UUIDv7 removes the worker id entirely."
2. **`clock-rollback`:** "Clocks do go backwards: chrony steps on large offsets, leap seconds repeat a second on non-smeared sources, VM pause/restore resumes with stale time. When the pod clock reads 2 s earlier, this generator reissues every millisecond of those 2 s with the sequence starting at 0 again, colliding with ids it already handed out. Logging a warning changes nothing for the customer whose order id now belongs to someone else. Cloudflare's 2017 leap-second outage came from exactly this assumption ('time differences are never negative')." **Fix:** "Pick an explicit policy: keep `last_ms` and on `now < last_ms` either wait (cap at e.g. 100 ms, then fail over to another pod) or use `max(last_ms, now)` with the sequence carrying on (logical clock; ids briefly ahead of real time). Never trust. Configure chrony to slew after boot, use one leap-smearing upstream for the whole fleet, measure durations with the monotonic clock, and alert on `now < last_ms` events."
3. **`id-as-causal-order`:** "The id timestamp is the *generating pod's* clock at generation time. `order_created` from the order service and `payment_captured` from the payment service are minted on different pods; with a few ms of skew (chrony's 'few milliseconds' is a hope, not a bound) and a capture that follows within milliseconds, the capture can get the smaller id. The ledger then applies capture before create. Retries make it worse: a retried create gets a new, later id. This is not a last-write-wins question; it is causal order between different events." **Fix:** "Order per entity, not globally: give each order a version or per-order sequence number assigned by the order's owner (`UPDATE ... SET version = version + 1`), and have the ledger apply events in version order and buffer gaps. If cross-service causality is needed, propagate a Lamport/HLC timestamp in the event headers. Keep the Snowflake id for uniqueness and coarse time-range scans only."
4. **`uuidv4-clustered-pk`:** "In InnoDB the primary key *is* the table: rows are stored in PK order. A random UUIDv4 sends each insert to a random leaf page of the whole table, so once payment attempts outgrow the buffer pool (billions of rows within weeks at 15k/s peak), most inserts read a page from disk, pages split 50/50 and sit ~69% full, and every secondary index stores the 36-byte PK as its row pointer. Insert p99 and replica lag rise slowly until they don't." **Fix:** "Use the new Snowflake id (8-byte `BIGINT`) as the clustered PK and keep the client's UUID as a `UNIQUE` idempotency key stored as `BINARY(16)`, not `CHAR(36)` (that unique index is still random, but narrower and separate from the row data). Alternatively have clients send UUIDv7. Load-test inserts at 3× the projected row count with a production-sized buffer pool."

(Flaw numbers are indicative; recompute them in the review text if RFC inputs change.)

---

## 6. Interview Drills & Back-of-the-Envelope Calculator

### 6.1 Estimation exercise (`kind: 'estimate'`, id `mastery-07-clocks-and-ids-snowflake-sizing`, difficulty `core`)

**Prompt:** "You are designing a Snowflake-style 64-bit id: 1 sign bit, 41-bit millisecond timestamp from a custom epoch of 1 Jan 2020, 10-bit worker id, 12-bit sequence. Peak is 1.2M ids/s spread over 300 pods. Before launch, a 30-pod canary picks worker ids at random. Separately, the orders table's primary key choice is UUIDv4 vs this 8-byte id, at 2B rows."

**Givens:** 41-bit ms timestamp · 10-bit worker · 12-bit sequence · peak 1.2M ids/s over 300 pods · canary 30 pods with random worker ids · index entry = key + 12 bytes overhead · random-insert leaf fill 69%, append fill 90% · 2B rows.

| Input id | Label | Unit | Answer | Tolerance | Hint |
|---|---|---|---|---|---|
| `overflow` | Year the 41-bit timestamp overflows | year | 2089 | 1.001 | 2^41 ms ≈ 2.2 × 10^12 ms. Divide by ms per year (3.156 × 10^10). |
| `headroom` | Headroom of the 12-bit sequence at peak (per-pod capacity ÷ per-pod rate) | × | 1024 | 1.2 | One pod can issue 4,096 ids per ms. 1.2M ÷ 300 = 4,000/s = 4 per ms. |
| `collision` | Probability that two of the 30 canary pods share a worker id | % | 35 | 1.3 | Birthday bound: 1 − exp(−n(n−1) / (2 × 1024)). |
| `dupes` | Duplicate ids if one pod's clock steps back 2 s and the generator trusts it (at peak rate) | ids | 8000 | 1.5 | The pod reissues each ms of the 2 s window; it issued ~4 ids per ms the first time. |
| `indexgb` | PK index size with UUIDv4 at 2B rows | GB | 81 | 1.3 | (16 + 12) bytes × 2B ÷ 0.69. |

**Solution (step-by-step check):**
1. Overflow: `2^41 = 2,199,023,255,552 ms`; `÷ 31,557,600,000 ms/year = 69.7 years`; `2020 + 69.7 ≈ 2089`. Choosing a recent custom epoch is why Snowflake fits in 41 bits; using the Unix epoch would have overflowed in 2039.
2. Headroom: `4,096 × 1,000 = 4.096M ids/s per pod`; per-pod rate `1.2M ÷ 300 = 4,000/s`; `≈ 1,024×`. Sequence bits are far from the bottleneck; you could trade 2–4 of them for worker bits if the fleet may exceed 1,024 pods.
3. Collision: `30 × 29 / 2048 = 0.425`; `1 − e^(−0.425) = 0.346 ≈ 35%`. At 300 pods it is `1 − e^(−43.8) ≈ 100%`. Random worker ids are not an option at this size: lease them.
4. Duplicates: per ms the pod had issued `k = 4` ids (seq 0–3); after the step it reissues seq 0–3 for each of the 2,000 ms: `4 × 2,000 = 8,000` duplicates. With a wait policy: 0 duplicates and a 2 s pause on one pod (≈ 8,000 delayed ids).
5. Index: UUIDv4 `28 B × 2 × 10^9 ÷ 0.69 ≈ 81 GB`; 8-byte id `20 B × 2 × 10^9 ÷ 0.90 ≈ 44 GB`. Size is the small part: the random one also needs most of those 81 GB in the buffer pool to avoid a disk read per insert.

### 6.2 Defend exercises (`kind: 'defend'`; ids prefixed `mastery-07-clocks-and-ids-`; `minWords` 80)

**D1: `uuid-pk-regression` (difficulty `core`), "Inserts got 6× slower and nothing changed."** Prompt: "A Postgres `events` table with a UUIDv4 primary key reached 1.5B rows. Insert p99 went from 3 ms to 18 ms over three months, WAL volume tripled, and replicas lag at peak. Traffic grew only 20%. Explain, quantify, and propose a fix and a migration." Rubric:
- *Mechanism:* "Random keys hit random leaves; once the index exceeds the buffer pool, inserts become disk reads; each insert dirties a different page, and the first touch after a checkpoint writes a full-page image to WAL" / mid: "the table is big, add an index" / red flag: "VACUUM more often".
- *Quantify:* "Index size vs shared_buffers, pages dirtied per checkpoint (`min(pages, qps × 300)` vs sequential), FPW share of WAL from `pg_stat_wal`".
- *Fix:* "Time-ordered key (bigint identity or UUIDv7) for new rows; keep the UUID as a unique secondary if it is public; consider `wal_compression`, longer checkpoints as stop-gaps" / mid: "switch to UUIDv7" with no migration plan.
- *Migration:* "New column + backfill + dual-write, or new partitions keyed by v7 while old ones age out; foreign keys and clients that parse ids".
- *Trade-off:* "Names v7's creation-time leak and, if the table moves to a range-sharded store, the right-most hot spot (M01)".
Model answer: index ≈ 1.5B × 28 B ÷ 0.69 ≈ 61 GB vs e.g. 16 GB shared_buffers → ~75% insert misses; WAL dominated by full-page images (one 8 KB image per insert-touched page per checkpoint); fix: UUIDv7 default for new rows (still 16 bytes, so FK columns unchanged), monthly partitions so the hot set is the newest partition, keep v4 on old partitions; verify with `pg_stat_wal` and `pg_statio_user_indexes` hit ratio.

**D2: `clock-went-backwards` (difficulty `staff`), "Your Snowflake generator sees now < last."** Prompt: "You own the id service for a payments company: 64-bit Snowflake ids, 200 pods, 5k ids/s per pod. Design what happens when a pod's clock reads earlier than its last issued timestamp, including a 2 s step, a leap second, and a VM resumed 1 h behind. Also say how you keep that rare." Rubric:
- *Policy:* "Never trust; small steps → wait with a cap (e.g. ≤ 100 ms) or logical `max(last, now)`; large steps → refuse and drain the pod" / mid: "wait until the clock catches up" for every case / red flag: "log and continue".
- *Why not wait forever:* "A 1 h correction means 1 h of stall; a forward jump that was then corrected looks identical from the generator's side".
- *Prevention:* "Slew not step after boot (`makestep` only at startup), one leap-smearing source fleet-wide (mixing causes 0.5 s disagreement), monotonic clock for durations and lease expiry, health check that fails a pod with offset > threshold".
- *Persistence:* "Persist a high-water mark (or reserve a few seconds ahead) so a restart with a slow clock cannot reissue".
- *Detection:* "Metrics: rollback events, max observed offset (ClockBound/chrony tracking), duplicate-key violations downstream as a canary".
Model answer: generator keeps `last_ms`; if `now ≥ last` normal; if `last − now ≤ 100 ms` spin-wait; else switch to logical mode for ≤ 1 s, then mark unhealthy and stop issuing; LB retries on another pod; worker id lease must outlive the pod's last issued ms; persist `last_ms + 5 s` reservation on start; chrony: slew-only after boot, Amazon Time Sync / smeared source, alert on offset > 10 ms.

**D3: `ordering-across-services` (difficulty `staff`), "Can we order events by timestamp?"** Prompt: "Order, payment and shipping services each publish events. The data team wants a single 'order history' sorted by event timestamp, and the ledger wants to apply events in order. Someone proposes Spanner 'because it has TrueTime'. What ordering do you actually need, and how do you get it?" Rubric:
- *Separate the needs:* "History display tolerates ms disorder; the ledger needs per-order causal order; neither needs global real-time order" / mid: "use NTP and sort by timestamp".
- *Mechanisms:* "Per-entity version numbers from the owning service; Lamport/HLC propagated through events for cross-service causality; vector clocks only to *detect* concurrency (O(N) size)".
- *TrueTime:* "Explains commit wait (wait out ε so later commits anywhere get larger timestamps) and that it orders *transactions in Spanner*, not events produced by three other services' clocks" / red flag: "TrueTime gives us global ordering of everything".
- *Edge cases:* "Retries that mint new ids, out-of-order delivery buffered by version gaps, clock skew in the display (label as approximate)".
Model answer: per-order `version` assigned by the order service (single writer per order), payment/shipping events reference the version they observed (causal link); ledger applies in version order and buffers gaps with a timeout alarm; HLC in headers for cross-entity debugging; history UI sorts by HLC and shows "≈"; Spanner only if the services' state moves into Spanner transactions.

### 6.3 Quick-check MCQ (`kind: 'mcq'`, id `mastery-07-clocks-and-ids-logical-clocks`, difficulty `warmup`)
**Prompt:** "Events a and b have Lamport timestamps L(a) = 5 and L(b) = 9, and hybrid logical clock timestamps with the same relationship. Which statements are true?" Options:
- If a happened-before b, then L(a) < L(b). **(correct)** Explanation: the clock condition; every send/receive increments past what was seen.
- L(a) < L(b) proves a happened-before b. (Wrong: a and b may be concurrent; Lamport order is a total order consistent with causality, not a detector of it. Vector clocks detect concurrency.)
- An HLC timestamp stays within the maximum clock offset of the node's physical time, unless a node with a bad clock is not ejected. **(correct)** Explanation: HLC takes the max of what it hears, so one fast node drags everyone; systems pair it with a max-offset guard.
- Spanner's commit wait makes Lamport timestamps unnecessary inside Spanner because it waits until the commit timestamp is certainly in the past everywhere. **(correct)** Explanation: commit wait ≈ uncertainty ε gives external consistency for Spanner transactions; it does not order events outside Spanner.

---

## 7. Verified Reading Room

URLs below were fetched in this session (Dec 2026) and loaded. None is in the Continuity Ledger. The first five are the required readings; supplementary sources follow.

1. **Corbett et al. "Spanner: Google's Globally-Distributed Database" (OSDI 2012, Jay Lepreau Best Paper).** https://www.usenix.org/conference/osdi12/technical-sessions/presentation/corbett *(loaded; links the PDF at https://www.usenix.org/system/files/conference/osdi12/osdi12-final-16.pdf)*
   *Takeaway:* Spanner made externally consistent global transactions practical by exposing clock **uncertainty** as an API (TrueTime's `[earliest, latest]`) instead of pretending clocks agree, then waiting out that uncertainty at commit. It worked because Google invested in GPS and atomic-clock time masters to keep ε to a few ms; the commit-wait cost is proportional to ε, so clock engineering becomes database latency engineering.
2. **Cloudflare. "How and why the leap second affected Cloudflare DNS" (1 Jan 2017).** https://blog.cloudflare.com/how-and-why-the-leap-second-affected-cloudflare-dns/ *(loaded)*
   *Takeaway:* RRDNS computed upstream RTT as `time.Now().Sub(start)` on a non-monotonic clock; the leap second made it negative, smoothing kept it negative, and `rand.Int63n` panicked on it, failing ~0.2% of DNS queries and <1% of HTTP requests at peak for CNAME lookups across 102 data centers. Most affected machines were patched in 90 minutes and the fix was worldwide by 06:45 UTC: the lesson is that any code subtracting wall-clock times must handle negative results, and durations should use a monotonic clock.
3. **Kimball, Sharif (Cockroach Labs). "Living without atomic clocks: Where CockroachDB and Spanner diverge" (27 Jan 2022).** https://www.cockroachlabs.com/blog/living-without-atomic-clocks/ *(loaded)*
   *Takeaway:* Without TrueTime's ~7 ms bound, CockroachDB assumes NTP offsets of 100–250 ms and, instead of making every write wait, makes reads that see a value inside `[ts, ts + max offset]` restart at a higher timestamp, at most once per node (a 2 ms read becomes 4 ms). It works because the max offset is enforced: nodes compare offsets and a node that exceeds the configured maximum self-terminates, trading availability of one node for correctness of the cluster.
4. **Obleukhov, Byagowi (Meta). "How Precision Time Protocol is being deployed at Meta" (21 Nov 2022).** https://engineering.fb.com/2022/11/21/production-engineering/precision-time-protocol-at-meta/ *(loaded; last third of the page only summarised by the fetch tool)*
   *Takeaway:* Meta replaced millisecond-class NTP with PTP from GNSS-disciplined Time Cards, measuring ≈92 ns end-to-end and keeping Time Card-to-NIC offset within ±50 ns; the `fbclock` API returns `earliest_ns` / `latest_ns` (a window of uncertainty) rather than "now". The payoff is the same lever as Spanner's: a smaller uncertainty window made commit-wait reads roughly 100× faster than with NTP, showing that clock precision is a performance feature, not just hygiene.
5. **Davis, Peabody, Leach. RFC 9562 "Universally Unique IDentifiers (UUIDs)" (IETF, May 2024; obsoletes RFC 4122).** https://www.rfc-editor.org/rfc/rfc9562 *(loaded; page truncated by the fetch tool after ~40k characters, remainder summarised)*
   *Takeaway:* The RFC standardises UUIDv7 (48-bit Unix-ms timestamp + random bits) explicitly because UUIDv4 has "poor database-index locality", and recommends v7 over v1/v6 for new systems. It is honest about the limits that bite in production: within-millisecond monotonicity needs an optional counter whose rollover the application must handle, and the spec guarantees nothing about how close the embedded time is to real time.

Supplementary (loaded): Amazon EC2 user guide "Precision clock and time synchronization on your EC2 instance": https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/set-time.html (endpoint `169.254.169.123`, PHC vs smeared `time.aws.com`, placement-group requirement).

Considered and not cited (could not be read in this session; do not link without re-checking): Instagram "Sharding & IDs at Instagram" (`instagram-engineering.com/sharding-ids-at-instagram-1cf5a71e5a5c` refused connection; Medium mirror 403) · Twitter "Announcing Snowflake" (`blog.x.com/engineering/en_us/a/2010/announcing-snowflake` 403) · Kulkarni et al. HLC tech report (`cse.buffalo.edu/tech-reports/2014-04.pdf` loaded as PDF but text not extractable; the `~demirbas/publications/hlc.pdf` copy returned 404) · AWS "It's About Time: Microsecond-Accurate Clocks on Amazon EC2 Instances" and "Aurora DSQL Part 5: How the service uses clocks" (pages loaded but article bodies not returned).

---

## 8. Builder notes and deliberate deviations

- Folder `src/chapters/mastery/07-clocks-and-ids/`, registry entry `id: 'mastery-07-clocks-and-ids'`, `book: 'mastery'`, `number: 7`, title `Clocks, Ordering & ID Generation`. Tabs (storageKey `mastery-07-clocks-and-ids-tabs`): Core & Simulator · Cloud & AI Map · Design Doc Critique · Interview Drills · Real-World Blogs.
- Core & Simulator tab: the "Need / naive / why it breaks / what works" table from section 1 as a compact `<table>`, the three trade-offs as a short list, then ID Lab. Keep the brief under one screen.
- Copy the shape of `ddia/06-replication` (`Simulator.tsx` with presets + Advanced `<details>` with three sub-headings).
- The Rollback policy control is disabled with `disabledText` for schemes where it does not apply (see 2.3); sequence-only controls (`RTT`, `B`, pool) are disabled with `n/a` unless scheme = DB sequence; HLC controls disabled unless scheme = HLC.
- Chart 1 must not plot 3,600 s on the same axis as ±2 s; use the broken-axis label described in 2.7.
- Deliberate deviation 1: TrueTime/commit wait is taught in the brief, matrix, MCQ and D3, not in the simulator, to stay within the 5-control budget; the simulator covers HLC + max-offset guard as the commodity equivalent.
- Deliberate deviation 2: vector clocks are covered in the brief, MCQ and D3 only (their cost is size O(N), which a 3-node canvas cannot show).
- Deliberate deviation 3: Instagram's and Twitter's original id posts could not be read, so neither is cited; Snowflake facts in the chapter come from Alex Xu Ch 7 and the RFC/estimation maths.
- Deliberate deviation 4: matrix cells marked *(unverified)* must be verified or removed before shipping.
- All ids and storage keys prefixed `mastery-07-clocks-and-ids-`.
### Build deviations (recorded at build time, 2026-12-02)

- **Reissued-id formula (§2.5 step 4, Snowflake + Trust clock):** the spec's `affectedNodes × pairDupPerMs × 1000 × D` is the worker-collision term and gives ~330 duplicates for the leap-second preset, contradicting that preset's own "≈ 100k reissued" and the estimate exercise (8,000). The build uses `affectedNodes × r_node × D` (every id issued in the rolled-back window collides with one already issued), which gives 100,000 and 8,000. For the +1 h jump the window is the 600 s the clock ran fast.
- **Chart 1, Trust clock:** B's line drops by D and stays there (the clock error persists until resynced) with the reissued range shaded, instead of "climbing back". Wait and Refuse leave a gap in the line; Logical freezes the timestamp until real time catches up; the +1 h case is clipped at ±3 s with a "broken axis" note.
- **Jump + Wait/Refuse in chart 1:** within the 12 s window B is simply ahead by +1 h (clipped); the stall happens when NTP corrects it 10 min later, which is shown by the Stalled / failed ids metric (3,600 s), not by the chart.
- **Mixed fleet + leap second:** only half the fleet steps, so `affectedNodes = N_live / 2` and `skewExtra = 500 ms`, as the spec's text implies but its formula leaves open.
- **UUIDv7 under Trust clock:** with the monotonic counter on, the node keeps issuing monotonic ids (no duplicates, stall or reorder); with it off, `idsOutOfOrder = affectedNodes × r_node × D`. Wait, Refuse and Logical behave as for Snowflake (never duplicates).
- **HLC worker-id collisions** use the same birthday formula as Snowflake (spec: "HLC-with-node-id"); with the default Lease assignment this is 0.
- **HLC + guard + jump:** B is marked down and the ceiling is scaled by `(N_live − affected) / N_live`.
- **Sequence down, B = 1:** the ceiling label reads `0/s (sequence down)` and the Stalled / failed ids metric reads `all ids fail`.
- **Index I/O tone** uses write + WAL MB/s only (spec); reads are shown but do not drive the tone.
- **Backoff/other disabled controls:** sequence RTT, block size and pool are disabled outside the DB sequence scheme; HLC propagation and guard are shown only for HLC.
- **Matrix:** cell tags kept as written. Every *(unverified)* cell is still tagged *(unverified)* on the page and was not re-verified in this build. The `crdb-hlc` row uses category `Both`, as the spec's option table does.
- **RFC number:** RFC-311 and its author match M06's RFC as the spec specifies.
- **Tabs `storageKey`:** `mastery-07-clocks-and-ids-tabs`.
