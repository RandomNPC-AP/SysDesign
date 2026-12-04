# Spec: M01 · Sharding, Rebalancing & Hot Partitions

- **Slug / chapter id:** `mastery-01-partitioning` → `src/chapters/mastery/01-partitioning/` (`index.tsx`, `sim.ts`, `data.tsx`, `Simulator.tsx`). First module of the new `mastery` book group (see ROADMAP "Repo Conventions").
- **Synthesized sources:** DDIA 2nd Ed Ch 7 Sharding (key-range vs hash, rebalancing strategies, local vs global secondary indexes, request routing) · Alex Xu SDI Vol 1 Ch 5 Consistent Hashing (ring, virtual nodes) · Vitillo UDS Ch 16 Partitioning · Petrov *Database Internals* Ch 13 (partitioning, consistent hashing sections).
- **3-Lens angle:** FAANG = a celebrity key at 1M QPS pins one shard (salting/splitting and adaptive capacity, not "add shards"). Data/Infra = time-range keys make "now" the permanent hot partition, and global secondary indexes are their own (hot, async) partitioned table. SaaS = shard by `tenant_id` and the whale tenant outgrows its shard; a bigger Postgres box often beats sharding below a few TB.
- **Overlap boundary (enforced):** This chapter is about how **load and data spread across partitions**, never about how copies are kept. Replica counts, quorums, hinted handoff, failover, read-your-writes and "a hot key is hot on every replica" are taught in `ddia-05-replication` / `ddia-06-replication`; reference them in one line at most. Cache stampede math is reserved for M03 (we only *name* the cold-cache consequence of a mod-N resize). Membership/gossip/bootstrap internals are reserved for M02.
- **Primitives used:** `ArchitectureCanvas` (controlled mode, presets, Advanced drawer, `renderPanel` bar chart), `TradeoffMatrix`, `DesignDocCritique`, `ExerciseCard` (`estimate` + 3× `defend`).
- **Honesty rule:** Every latency, capacity and throughput constant in the simulator is **indicative**. Cloud limits below were checked against vendor docs in Dec 2026 but change often; the UI footnote must say "verify against current docs".

---

## 1. The Mental Model (Executive Brief)

### Core problem
Partitioning answers two questions for every request: **which partition owns this key** (the placement function) and **which machine currently hosts that partition** (the routing map). Get the first wrong and load is skewed forever. Get the second wrong and every capacity change turns into a mass data migration. A partitioned system is only as fast as its **hottest partition**, not its average one, and the smallest thing you can move or split is **one key**.

| Scheme | Placement | Buys you | Costs you |
|---|---|---|---|
| `hash(key) mod N` | Arithmetic over node count | Trivial routing, uniform for uniform keys | Changing N remaps ≈ `1 − 1/N'` of keys |
| Key-range | Sorted boundaries | Efficient range scans, natural split/merge | Sequential keys (time, auto-increment) make the last range permanently hot |
| Consistent hashing (+ vnodes) | Tokens on a ring | Adding a node moves ≈ `1/N'` of keys | Range scans scatter; few tokens = lumpy ownership; one node dying dumps its arcs on neighbours |
| Fixed logical partitions (P ≫ N) | `hash(key) mod P`, directory maps partition → node | Moves whole partitions, never re-hashes; P chosen once | P is hard to change later; partition size grows with data |
| Directory / entity-based (tenant, workspace) | Lookup table | Co-locates a tenant's data; transactions stay single-shard | The whale tenant; the directory itself becomes a critical dependency |

### Why naive solutions fail at scale
1. **"Hash mod N, we'll add nodes later."** 16 → 24 hosts keeps only keys where `h mod 16 = h mod 24` (1/3 of them). In a cache tier that is a 67% cold-miss wave (stampede mechanics: M03). In a database it's a full rewrite while serving traffic.
2. **"More shards fix hot spots."** Adding shards lowers the *mean* load. The hottest key's load does not change. DynamoDB's own design caps a single partition (≈1,000 WCU / 3,000 RCU), and split-for-heat can isolate one item but never divide it.
3. **"Range partition by time, it's great for scans."** Every write targets the newest range. Auto-split moves the boundary, and the next second of writes lands on the new last range again (DynamoDB calls it a "line of heat" and declines to split it).
4. **"Shard by tenant, done."** Tenant sizes follow a power law. One tenant at 30% of traffic can't fit any single shard, and splitting it breaks the "single-shard transaction per tenant" property you sharded for.
5. **"Add a global secondary index for the other access pattern."** A global index is a second partitioned table keyed by the indexed attribute. Low-cardinality attributes (`creator_id`, `status`, `country`) make it the hot spot, it's updated asynchronously, and in DynamoDB a throttled GSI back-pressures writes to the base table.
6. **"Consistent hashing is balanced."** With one token per node, max/mean ownership is ~`ln N`-ish lumpy, and a failed node's entire arc goes to one successor, doubling its load.

### The 3 trade-offs interviewers actually probe
1. **Scan locality vs. load uniformity.** Range keys give cheap ordered scans and hot tails; hashed keys give uniform load and N-way scatter-gather for every range query. *Senior signal:* composite keys (`hash(entity) + time`) that are uniform across entities but sorted within one, and naming the query that pays the fan-out.
2. **Rebalance blast radius vs. operational simplicity.** mod-N vs fixed logical partitions vs dynamic split/merge; how many bytes move, how many nodes participate, how long the stale routing map misroutes. *Senior signal:* "Pick logical partitions ≫ nodes up front (Notion: 480 logical over 32 physical), throttle migration bandwidth against p99, and treat the routing map as versioned config."
3. **Hot-key mitigation vs. read/write amplification.** Salting divides writes by k and multiplies the reads of that key by k; split-for-heat stops at one key; tenant sub-partitioning breaks tenant-local transactions. *Senior signal:* detect hot keys continuously (sampled top-k), apply mitigation per key rather than globally, and pick write-salting for write-hot keys and caching/replicas (M03/B2) for read-hot keys.

---

## 2. Interactive Simulator Spec: "Shard Ring Lab"

One canvas: client → request router → up to 12 storage shards, with a partition-map store feeding the router. The user picks a placement scheme, skew and node count, then adds/removes/kills nodes and watches **keys moved, max/mean load, hottest-shard saturation and throttling**.

Failure semantics (stated in the canvas description): a failed shard is **removed from the ownership map** (cache-tier semantics, or ownership after failover). Replicas are out of scope; we show primary-ownership load only.

### 2.1 Nodes

Nodes are derived from `nodeCount` (N, 2–12). Shard slots `s1…sN` are laid out in two columns.

| id | label | kind | x | y | sublabel | failable |
|---|---|---|---|---|---|---|
| `client` | Clients | client | 6 | 50 | `{qps} ops/s` | no |
| `router` | Request router | lb | 28 | 50 | scheme name (e.g. `consistent hash · 128 vnodes`) | no |
| `pmap` | Partition map | storage | 28 | 12 | `epoch {e}` (increments on each N change) | no |
| `s{i}`, i=1..6 | `s{i}` | db | 62 | `8 + (i−1)·16.8` | `{ownership %} · {load}/s` | yes |
| `s{i}`, i=7..12 | `s{i}` | db | 86 | `8 + (i−7)·16.8` | same | yes |

Each shard has `capacityQps = C` (Advanced, default 25,000 ops/s), but `simulate` overrides health (see 2.5).

Groups: none required. Optional decorative group "storage tier" around x 52–96.

### 2.2 Edges

| id | from → to | label |
|---|---|---|
| `e-client` | client → router | `{qps}/s` |
| `e-pmap` | pmap → router (async) | `map v{epoch}` (+ `stale {T_prop}s` while a rebalance is in flight) |
| `e-s{i}` | router → s{i} | `{load_i}/s` formatted `12.3k` |

Edge state: `severed` when the shard is failed, `active` when `load_i > 0`, otherwise `idle`.

### 2.3 Controls (always visible: 5)

| # | Control | Type | Range / options | Default |
|---|---|---|---|---|
| 1 | Total ops/s | built-in `qps` slider | 10,000 – 2,000,000, step 10,000 | 100,000 |
| 2 | Placement scheme | Segmented | `mod-N` · `Range` · `Consistent hash` · `Fixed partitions` | Consistent hash |
| 3 | Nodes N | Slider + `−1` / `+1` buttons | 2 – 12 | 8 |
| 4 | Key skew (Zipf s) | Slider | 0.00 – 1.50, step 0.05 | 0.80 |
| 5 | Hot-key mitigation | Segmented | `None` · `Split hot partition` · `Salt hot keys` | None |

Plus built-in click-to-fail on shards (`nodeFailure: true`). No built-in partition toggle.

### 2.4 Advanced drawer (`<details>`, collapsed)

| Control | Type | Range / options | Default | Applies to |
|---|---|---|---|---|
| Virtual nodes per node V | Slider (log steps) | 1, 2, 4, 8, 16, 32, 64, 128, 256 | 128 | Consistent hash |
| Logical partitions P | Select | 64 / 256 / 1024 | 256 | Fixed partitions |
| Key pattern | Segmented | `Random ids` · `Time-ordered` | Random ids | Range (hash schemes hash the key, so the pattern is irrelevant: show `n/a (hashed)`) |
| Partition key | Segmented | `Entity id` · `tenant_id` | Entity id | all |
| Whale tenant share | Slider | 1 – 60 % | 30 % | tenant_id |
| Write fraction | Slider | 0 – 100 % | 30 % | all |
| Salt factor k | Slider | 2 – 32 | 8 | Salt |
| Tenant-wide query share | Slider | 0 – 50 % | 10 % | Salt + tenant_id |
| Shard capacity C | Slider | 5,000 – 100,000 ops/s | 25,000 | all |
| Dataset size D | Slider | 100 GB – 50 TB | 4 TB | rebalance |
| Migration throttle | Slider | 25 – 1,000 MB/s per stream | 200 | rebalance |
| Routing-map propagation | Slider | 0 – 60 s | 5 s | rebalance |
| Secondary index | Segmented | `Local (per shard)` · `Global (by attribute)` | Local | index metrics |
| Bounded-load routing (c) | Toggle + slider | off / c ∈ 1.10 – 2.00 | off, 1.25 | Consistent hash only; label it **"stateless / cache tier only"** |

### 2.5 State rules and math (pure, deterministic, bounded)

All randomness uses `mulberry32(seed)`; same params → same output.

**Constants (indicative, shown in a footnote)**
```
K            = 1_000_000   // logical keys (or tenants when partition key = tenant_id)
T            = 64          // top keys tracked individually; the rest is "tail mass"
BASE_MS      = 2           // shard service time at low load
RHO_CAP      = 0.98        // utilisation clamp for the latency curve
LAT_CEIL_MS  = BASE_MS / (1 − RHO_CAP) = 100
SAMPLE       = 20_000      // key positions sampled for "% keys moved"
TIME_CEIL_S  = 7 * 86_400  // rebalance-time display ceiling
HOT_TAU      = 0.25        // a key is "hot" if its load > HOT_TAU × C
```

**Zipf popularity** (s ∈ [0, 1.5], so no singularity issues):
```
H(s) = Σ_{r=1..1000} r^(−s) + tail(s)
tail(s) = |1 − s| < 1e-6 ? ln(b / a) : (b^(1−s) − a^(1−s)) / (1 − s),   a = 1000.5, b = K + 0.5
p_r  = r^(−s) / H(s)                     // r = 1..T
tailMass = max(0, 1 − Σ_{r≤T} p_r)
```
At s = 0 this is uniform (p_1 = 1e-6). Indicative: s = 1.0 → p_1 ≈ 6.9%; s = 1.1 → 12.4%; s = 1.2 → 18.9%.

**tenant_id mode:** p_1 = whaleShare; ranks 2..T follow Zipf(s) rescaled to `(1 − whaleShare)`; tailMass likewise. K = 10,000 tenants.

**Key positions:** `u_r = mulberry32(r)()` ∈ [0,1) for hashed schemes. For Range + Random ids, same `u_r` (random ids are already uniform). For Range + Time-ordered, rank 1 is the newest key: `u_r = 1 − r / K`, and **all writes** (not just top-key writes) map to the last range (new keys are appended at the end of the keyspace).

**Owner function `owner(u)` per scheme** (alive = shards not failed; if `alive = 0` short-circuit to the "no capacity" state below):
- **mod-N:** `alive[ floor(u · 2^32) mod |alive| ]`. Ownership share = `1/|alive|` each.
- **Range:** N equal ranges `[i/N, (i+1)/N)`. A failed shard's range merges into its right neighbour (or left neighbour for the last range). Ownership = range width.
- **Consistent hash:** tokens `t(n,v) = mulberry32(n·1000 + v)()` for each alive node n, v < V. `owner(u)` = node of the first token ≥ u (wrap to first). Ownership share = sum of the arcs ending at that node's tokens.
- **Fixed partitions:** `partition(u) = floor(u · P)`. The partition → node assignment for N is built **incrementally** from N=1 up: each new node steals partitions one at a time from the currently most-loaded node (lowest index breaks ties) until every node holds ⌊P/N⌋ or ⌈P/N⌉. This is deterministic and minimal-movement. A failed node's partitions are dealt round-robin to alive nodes in partition order.

**Per-shard load:**
```
reads  = qps × (1 − wf);   writes = qps × wf
load_i = Σ_{r≤T, owner(u_r)=i} qps·p_r  +  qps·tailMass·ownership_i
// Range + Time-ordered: replace the write part with  writes → last alive range (100%)
```

**Mitigation rules**
- **None:** as above.
- **Split hot partition** (models split-for-heat / load-based splitting): for every shard with `util > 0.8`, keep only its single hottest key and water-fill everything else it owned onto the least-loaded alive shards (lowest load first, never pushing a receiver above 0.8 C if avoidable). Floor: a shard can never drop below its hottest single key's load. **Range + Time-ordered exception:** the split is applied, then the write stream follows the newest key onto the new last range, so the hottest shard's write load is unchanged. Event: `Split moved the boundary, but new keys still append to the last range ("line of heat"); splitting cannot fix a monotonic key.`
- **Salt hot keys:** every top key with `qps·p_r > HOT_TAU · C` gets k sub-keys at positions `mulberry32(r·7919 + j)()`, j < k. Writes for that key: `writes·p_r / k` to each sub-key's owner. Reads:
  - Entity-id mode (e.g. a counter): every read gathers all k sub-keys, so **each** sub-key owner receives `reads·p_r`. Read amplification for that key = k.
  - tenant_id mode: point reads carry the full key (`tenant, sub-id`) and hit one sub-key (`reads·p_r / k` each); only `tenantWideShare` of reads fan out to all k.
  - Total issued ops can exceed qps; report `readAmplification = issuedOps / qps` (≥ 1).
- **Bounded-load routing** (Advanced, consistent hash only): `cap = c · Σload / |alive|`. Visit top keys in rank order; place each on the first node clockwise from its owner whose `load + keyLoad ≤ cap`; if none fits (a single key larger than cap), place on the owner and flag it. Then add tail mass by ownership and, in one pass of at most `2·|alive|` steps around the ring, spill any node's excess over `cap` to its successor. Event: `Bounded loads assumes any node can serve any key (stateless or cache tier). A database can't do this without moving the data.`

**Per-shard health and latency**
```
util_i     = load_i / C                                 // C ≥ 5,000, never 0
served_i   = min(load_i, C)
throttled  = Σ max(0, load_i − C) / max(1, Σ load_i)    // fraction 0..1
lat_i      = BASE_MS / (1 − min(util_i, RHO_CAP))       // ≤ 100 ms
health_i   = failed ? 'down' : util_i ≥ 1 ? 'critical' : util_i ≥ 0.8 ? 'degraded' : 'healthy'
note_i     = util_i ≥ 1 ? `throttling ${pct(1 − C/load_i)}` : undefined
```
**Client p99:** sort alive shards by `lat_i` descending, accumulate traffic share `load_i / Σload`; p99 is the `lat_i` where the cumulative share first reaches 1%. If that shard is saturated, display `>100 ms (saturated)`.

**Imbalance:** `maxLoad / max(1e-9, Σload / |alive|)`; display `1.00×` when Σload = 0.

**Rebalance metrics** (computed on every N change; `prevN` is stored in chapter state, initialised to N):
```
movedFrac = (# of SAMPLE positions u_j = mulberry32(900_000 + j)() whose owner differs
             between the prevN map and the N map) / SAMPLE
// When N = prevN show the hypothetical "+1 node would move X%".
movedGB   = movedFrac × D
streams   = mod-N: min(prevN, N)
            Range (split hottest range, new node takes the upper half): 1
            Consistent hash: add → 1 (new node's ingest bound); remove → min(prevN−1, V)
            Fixed partitions: add → 1; remove → prevN − 1
rebalanceS = min(TIME_CEIL_S, movedGB × 1000 / (throttleMBs × streams))   // ">7 d" when capped
nodesTouched = count of shards that send or receive ≥ 1 sampled key
migrationTax = min(0.5, throttleMBs / 2000)   // capacity fraction consumed on touched shards
utilDuringRebalance_i = load_i / (C × (1 − migrationTax))   // shown as "Hottest util during rebalance"
redirects = min(qps, qps × movedFrac)   // req/s hitting a stale map, for T_prop seconds
```
Reference closed forms (shown as hints): mod-N add `≈ 1 − 1/N'`; consistent hash add `≈ 1/N'`; fixed partitions add `= moved partitions / P ≈ 1/N'`.

**Range-scan / index fan-out**
```
rangeScanFanout = Range: ≈ 1 shard (scan stays within one range unless it crosses a boundary)
                  hashed schemes: |alive| shards
localIndexFanout = |alive|;  P(query sees ≥ one shard's p99) = 1 − 0.99^|alive|
globalIndex: fanout 1; index-write amplification = +1 partitioned write per indexed update;
             hottest index partition load = writes × (top attribute value share), where the
             top attribute share = whaleShare in tenant mode, else p_1
```
(The tail-of-max-of-N idea is related to B2's W-of-N tail; reference it, don't re-derive it.)

**No-capacity state:** if every shard is failed: all metrics show `—`, throttled shows `100% (no shards alive)`, events: `All shards down: no owner for any key.`

**Finite-values guard:** every number passes `finite(x, fallback)`; percentages clamp to [0, 100]; displayed loads clamp to `10 × C` with suffix `(>10× capacity)`.

### 2.6 Metrics row (`CanvasMetric[]`)

| Label | Value | Tone rule | Hint |
|---|---|---|---|
| Max / mean load | `2.41×` | ok < 1.25, warn < 2, bad ≥ 2 | Hottest shard vs average alive shard |
| Hottest shard | `s3 · 126%` | ok < 0.8, warn < 1, bad ≥ 1 | Utilisation of the busiest shard |
| Throttled | `7.4%` | ok 0, warn < 1%, bad ≥ 1% | Requests over shard capacity |
| Client p99 | `14 ms` / `>100 ms (saturated)` | ok < 10, warn < 50, bad ≥ 50 | Approximation: latency of the shard at the 99th traffic percentile |
| Keys moved (last change) | `88.9% · 3.6 TB · 37 min` | ok < 20%, warn < 50%, bad ≥ 50% | Sampled; time = bytes / (throttle × streams) |
| Read amplification | `1.00×` / `2.7×` | ok < 1.2, warn < 2, bad ≥ 2 | Issued ops / client ops (salting fan-out) |
| Range-scan fan-out | `1` / `8 shards` | ok 1, warn otherwise | Shards a time-range scan must touch |

`renderPanel`: Recharts `BarChart` of `load_i` per alive shard, a `ReferenceLine` at C (rose, dashed) and at 0.8 C (amber); bar fill by health (emerald / amber / rose). Under it, a one-line ownership strip: for consistent hashing, a horizontal 0–1 bar coloured by owner per arc (so V=1 lumpiness is visible); for other schemes, ownership % per shard as mono text.

### 2.7 Events (each failure explains why)

- `mod-N: changing N from {a} to {b} remapped {x}% of keys. Only keys with h mod {a} = h mod {b} stayed.`
- `{shard} is at {u}%: key #{r} alone is {load}/s, more than one shard's capacity. More shards will not help; split the key's writes or serve its reads from cache/replicas.`
- `Split hot partition isolated key #{r} on {shard}, but a single key cannot be split further (floor = {load}/s).`
- `Time-ordered keys: all {writes}/s writes target the newest range ({shard}).`
- `Salting key #{r} by {k}: writes per sub-key {w}/s, but every read now touches {k} shards (read amplification {a}×).`
- `Whale tenant = {share}% of traffic = {load}/s on {shard}. Single-tenant transactions are now impossible to keep on one shard if you split it.`
- `Consistent hash with V={V}: ownership ranges from {min}% to {max}%. Raise vnodes to smooth it.`
- `{shard} failed with V=1: its whole arc moved to {successor}, whose load rose {x}× (cascade risk).` (emit when V ≤ 2 and the successor's util crosses 1)
- `Routing map is {T}s stale: ~{redirects}/s requests will hit the old owner and need a redirect (MOVED/ASK-style).`
- `Global index on a low-cardinality attribute: hottest index partition = {load}/s writes.`

### 2.8 Failure presets (buttons above the canvas)

Each preset sets canvas state + chapter params and resets everything else to defaults. `prevN` is set where noted so the "keys moved" metric fires immediately.

| Preset | Named after | Settings | What the user sees |
|---|---|---|---|
| **"Resize the mod-N cache"** | The classic memcached/`hash % N` resize; interview trap "how do you add a cache node?" | scheme mod-N, prevN 8 → N 9, qps 100k, s 0.8 | Keys moved ≈ 88.9% (3.6 of 4 TB), all 9 shards touched. Switch to Consistent hash: ≈ 11%, 2 shards touched. Event names the M03 cold-cache consequence. |
| **"Celebrity like-counter"** | The "Justin Bieber problem" / "just add shards" trap | Consistent hash V 128, N 12, s 1.2, wf 80%, qps 160k | Key #1 ≈ 30k/s on one shard (≥121% with its tail share) while mean ≈ 53%. `Split hot partition` leaves it at ≈121% (single-key floor). `Salt hot keys` k=8 drops it under 100% with read amplification shown. Moving N anywhere in 2–12 never brings that shard under 100%. |
| **"The 'now' partition"** | HBase/Bigtable monotonic row keys; DynamoDB "line of heat" | Range, Time-ordered, N 8, s 0.9, wf 50%, qps 120k | Last range takes 60k writes/s (≈240%+). Split does not help (event). Switching scheme to Consistent hash fixes the load and the range-scan fan-out jumps from 1 to 8: the trade-off made visible. |
| **"Whale workspace"** | Tenant-sharded SaaS (Notion-style `workspace_id` keys) | Partition key tenant_id, whale 30%, Fixed partitions P 256, N 8, qps 120k | Whale's shard ≥ 36k/s (≥144%). Salt (= hierarchical key `tenant, sub-id`) fixes point traffic; raising tenant-wide query share shows the fan-out cost coming back. |

Exploration tip (lede text, not a preset): set Consistent hash with V = 1 and kill one shard to watch the whole arc land on one successor.

---

## 3. Cloud & Open-Source Deep Comparison (`<TradeoffMatrix />`)

Axis for this chapter: **placement, splitting, per-partition ceilings and hot-key behaviour**. Replication RPO/RTO of the same products is already matrixed in B2 and is not repeated.

### 3.1 Criteria

```ts
const criteria: TradeoffCriterion[] = [
  { key: 'scheme', label: 'Placement', description: 'How a key maps to a partition' },
  { key: 'autoSplit', label: 'Auto split', kind: 'boolean', description: 'Splits hot or large partitions without operator action' },
  { key: 'ceiling', label: 'Per-partition ceiling', description: 'The limit one hot key or partition hits first' },
  { key: 'keyFloor', label: 'Smallest movable unit', description: 'Below this, load cannot be spread by the system' },
  { key: 'secondaryIndex', label: 'Secondary index model' },
  { key: 'reshard', label: 'Online resharding', kind: 'rating', description: '5 = transparent; 1 = rebuild/migrate' },
  { key: 'opsBurden', label: 'Ops burden', kind: 'rating', higherIsBetter: false, description: '1 = fully managed; 5 = you run it' },
];
```

### 3.2 Options

| id | name | provider | category | scheme | autoSplit | ceiling | keyFloor | secondaryIndex | reshard | opsBurden |
|---|---|---|---|---|---|---|---|---|---|---|
| `ddb` | DynamoDB | aws | KV / document | Hash of partition key; sort key orders within | true | ≈3,000 RCU / 1,000 WCU per partition (also ≈10 GB) | One item (split-for-heat isolates, never divides) | GSI (async, own partitions, own WCU) · LSI (local, 10 GB item-collection cap) | 5 | 1 |
| `aurora-limitless` | Aurora PostgreSQL Limitless Database | aws | Sharded SQL | Hash of shard key; sharded / reference / collocated tables | false | One shard's compute (ACU) | One shard-key value | Indexes are per shard; cross-shard queries go through routers | 3 | 2 |
| `kinesis` | Kinesis Data Streams | aws | Stream | MD5 of partition key into shard hash ranges | false | 1 MB/s or 1,000 records/s in, 2 MB/s out per shard | One partition key | n/a | 3 | 1 |
| `cosmos` | Cosmos DB (NoSQL) | azure | KV / document | Hash of partition key (up to 3-level hierarchical) | true | 10,000 RU/s per physical partition; 20 GB per logical partition | One logical partition (unless hierarchical key) | Automatic per-partition index; cross-partition queries fan out | 2 | 1 |
| `az-elastic` | Azure Database for PostgreSQL elastic clusters (Citus) | azure | Sharded SQL | Hash of distribution column; co-located tables | false | One worker node | One distribution-column value | Local per shard; queries without the distribution column fan out | 4 | 2 |
| `az-sql-edt` | Azure SQL Database elastic database tools | azure | Sharded SQL | Shard map (range or list) managed client-side | false | One database's DTU/vCore | One shardlet key | Local per database | 2 | 4 |
| `spanner` | Cloud Spanner | gcp | Distributed SQL | Key-range splits, interleaving co-locates children | true | One split's serving node; monotonic keys hit the last split | One row (key) | Global indexes (their own splits; can hotspot) | 5 | 1 |
| `bigtable` | Bigtable | gcp | Wide-column | Lexicographic row-key ranges (tablets) | true | One tablet's node; sequential row keys = one hot tablet | One row (256 MB hard row limit) | None native: build extra tables / views | 5 | 1 |
| `firestore` | Firestore | gcp | Document | Range-partitioned docs and indexes | true | 500 writes/s to a collection with sequential indexed values; "500/50/5" ramp rule | One document (≈1 sustained write/s guidance) | Every indexed field is a global index | 5 | 1 |
| `vitess` | Vitess | oss | Sharded SQL | Keyspace ID via vindex (hash, lookup, custom) → shard ranges (`-80`, `80-`) | false | One MySQL shard | One keyspace ID | Lookup vindex = global index table kept in sync on write | 4 | 4 |
| `crdb` | CockroachDB | oss | Distributed SQL | Key ranges (512 MiB default), load-based splitting | true | One range's leaseholder | One key; sequential keys need hash-sharded indexes | Global (indexes are separate ranges; writes become distributed txns) | 5 | 3 |
| `mongodb` | MongoDB sharded cluster | oss | Document | Ranged or hashed shard key; chunks (128 MB default) + balancer | true | One shard's primary | One shard-key value ("jumbo chunk" can't split) | Local per shard unless the query has the shard key (scatter-gather) | 3 | 3 |
| `elastic` | Elasticsearch / OpenSearch | oss | Search | `hash(_routing) % primaries` | false | One shard (guidance ≈10–50 GB) | One routing value | Documents are the index; query fans out to all shards | 2 | 3 |
| `kafka` | Apache Kafka | oss | Stream | `murmur2(key) % partitions` | false | One partition's leader and consumer | One key | n/a | 1 | 4 |
| `redis-cluster` | Redis / Valkey Cluster (and ElastiCache, Memorystore) | oss | Cache / KV | CRC16(key) mod 16,384 slots → nodes; `{hash tags}` co-locate | false | One node's single-threaded CPU | One key (big keys block slot migration) | n/a | 4 | 3 |

### 3.3 Notes (expandable per row; render all)

- **DynamoDB:** Provisioned throughput was originally divided evenly across partitions, so a skewed table throttled at a fraction of its provisioned total; burst, adaptive capacity, split-for-heat and global admission control fixed most of it (ATC'22). Split-for-heat declines to split a monotonically increasing sort key ("line of heat"). LSIs block item-collection splitting. A throttled GSI back-pressures writes to the base table, and every base write that changes an indexed attribute is billed again on the GSI.
- **Aurora Limitless:** Postgres-compatible sharding with a router tier; choose sharded vs reference vs collocated tables per access pattern. A shard key that isn't in a query turns it into a router-level fan-out. Newer service: verify current limits and region availability.
- **Kinesis:** On-demand mode adds shards, but one hot partition key is still capped at a single shard's 1 MB/s / 1,000 rec/s. Resharding (split/merge) creates parent/child shards; consumers must drain parents first to keep per-key order.
- **Cosmos DB:** Partition key is immutable; changing it means copying the container. Provisioned RU/s is spread evenly across physical partitions, so the hot logical partition gets `total / physicalPartitions` (max 10,000 RU/s). Hierarchical keys (e.g. `/tenantId/userId/id`) let one tenant exceed 20 GB but can't be added to an existing container.
- **Azure elastic clusters:** Successor to Azure Cosmos DB for PostgreSQL (new deployments blocked; retirement March 31, 2029). Citus default 32 shards per distributed table (`citus.shard_count`); the shard rebalancer moves shards, never re-hashes. Pick the distribution column so joins are co-located; a cross-tenant join pays a network shuffle.
- **Azure SQL elastic database tools:** Shard map manager + data-dependent routing in the client library; split/merge is a separate tool you operate. The shard map is a dependency in every request path: cache it and version it.
- **Spanner:** Auto-splits by size and load, but a monotonically increasing primary key (timestamp, sequence) always writes the last split; use UUIDv4, bit-reversed sequences or a hash prefix. Interleaved tables co-locate parent and children (cheap joins) and make a whale parent a whale split. Use Key Visualizer to find hot ranges.
- **Bigtable:** Row-key design *is* the partitioning design. Reverse domain + field promotion, never leading timestamps. Tablets rebalance automatically but can't help a single hot row.
- **Firestore:** Sequential document IDs or indexed timestamp fields create hotspots; ramp new collections with "500/50/5" (start at 500 ops/s, +50% every 5 minutes). Exempt monotonic fields from indexing when you don't query them.
- **Vitess:** Resharding is VReplication (copy + catch-up + `SwitchTraffic`), online but measured in hours to days for large shards. Lookup vindexes are a global secondary index you pay for on every write. Shard ranges are keyspace-ID ranges, so you can split `-80` into `-40,40-80` without touching other shards.
- **CockroachDB:** Ranges split at 512 MiB or by load (`kv.range_split.by_load`). Sequential primary keys concentrate writes on one range; hash-sharded indexes spread them at the cost of range-scan fan-out across buckets.
- **MongoDB:** A low-cardinality or monotonic shard key produces jumbo chunks or a hot last chunk. `reshardCollection` (5.0+) is online but needs spare storage and I/O roughly proportional to the collection. Queries without the shard key scatter to every shard.
- **Elasticsearch/OpenSearch:** Primary shard count is fixed at index creation; `_split` needs a read-only index and a multiplier of the original count. Custom `_routing` (e.g. by tenant) is a whale-tenant hotspot waiting to happen. Too many small shards waste heap; plan with index rollover instead.
- **Kafka:** Partitions can only be increased, and increasing them remaps `hash(key) % P`, breaking per-key ordering across the change: the mod-N problem in a streaming system. Over-provision P at topic creation.
- **Redis/Valkey Cluster:** 16,384 fixed slots is the "fixed logical partitions" pattern. Hash tags (`{user42}:cart`) enable multi-key ops but can concentrate a slot. Slot migration redirects clients with MOVED/ASK; a multi-MB "big key" stalls migration and the single-threaded node.

Footnote: `Limits checked Dec 2026 against vendor docs; they change. Ratings are the author's judgement.`

---

## 4. AI-Systems Angle (concise; render in the Cloud & AI tab)

- **Vector index sharding:** Sharding by document id (random) makes every ANN query fan out to all shards and merge top-k (scatter-gather tail). Sharding by IVF cluster/centroid keeps queries to `nprobe` shards but inherits skew: popular centroids become hot partitions. Multi-tenant vector stores (namespaces per tenant) have the whale-tenant problem exactly.
- **Inference routing with KV-cache affinity:** Prefix-aware routers hash the prompt prefix (system prompt, conversation id) to a replica so the KV cache is reused. This is consistent hashing, and a shared system prompt is a celebrity key. Production routers balance cache-hit rate against load with a bound, which is the bounded-loads idea from the reading room.
- **Mixture-of-Experts expert parallelism:** Experts are partitions and the gating network is the placement function. Token-routing skew is a hot partition; the "capacity factor" is the per-partition ceiling (overflow tokens get dropped or rerouted), and the auxiliary load-balancing loss is a learned form of salting.
- **Embedding tables in recommenders:** Row-wise vs table-wise sharding of billion-row embedding tables (e.g. TorchRec) is the hash-vs-entity choice; power-law ID popularity creates hot rows that are replicated or cached rather than split.
- **Per-tenant LLM gateways:** Quota and usage counters keyed by tenant are hot keys for the largest customers; sharded counters with periodic rollup are the standard fix (and set up the rate-limiter discussion in M24).

---

## 5. Flawed Design Doc Exercise

### 5.1 The RFC (≈300 words; render with `DesignDocCritique`)

**Title:** RFC-217: Creator Reactions Service · **Author:** Priya N. (Feed Platform) · **Status:** In review · **Reviewers:** Data Platform, SRE, Payments

**Context**
Reactions (like, fire, clap) currently live in the monolith's Postgres and the table is 3.1 TB. We expect 4× growth after the creator program launches in Q2. This RFC moves reactions to a dedicated sharded service.

**Data model and sharding**
`reactions(post_id, user_id, type, created_at)` with primary key `(post_id, user_id)`. **[F1]** *Rows are placed on `shard = crc32(post_id) % 16` across 16 Postgres hosts; when we need more capacity we will grow the fleet to 24 hosts and re-run the backfill job.* Each host is sized for 1.5 TB and 20k writes/s. Keeping all reactions for a post on one host makes "has this user reacted?" a single-shard lookup.

**Counters**
**[F2]** *Each post has one `reaction_counts` row on the post's shard, incremented in the same transaction as the reaction insert; viral posts are not a concern because load spreads evenly across all 16 shards.* Counts are read by the feed on every impression.

**Analytics**
**[F3]** *Raw reaction events are also written to a Bigtable table with row key `yyyyMMddHH#post_id#user_id`, so hourly trend jobs can scan one contiguous key range per hour.* Data older than 90 days is deleted by a TTL policy.

**Creator dashboard and payouts**
**[F4]** *A global secondary index keyed by `creator_id` is maintained asynchronously from each shard's change stream; the creator dashboard and the monthly payout job both read totals from this index.* Payouts run at 00:00 UTC on the 1st of each month.

**Rollout**
Dual-write from the monolith for two weeks, compare counts nightly, then cut reads over per region. Rollback is a feature flag.

(Builder note: split the plain sentences into segments of similar length so the four flawed sentences don't stand out. Flaw segments are exactly the italic sentences above.)

### 5.2 Flaws and Staff-level review comments

| id | Location | Title | Severity | Category |
|---|---|---|---|---|
| F1 | Data model and sharding, sentence 2 | mod-N placement on physical hosts | critical | Rebalancing |
| F2 | Counters, sentence 1 | Single counter row per post (write-hot key) | critical | Hot keys |
| F3 | Analytics, sentence 1 | Timestamp-leading row key | major | Key design |
| F4 | Creator dashboard and payouts, sentence 1 | Global index on a skewed, low-cardinality attribute used for money | major | Secondary indexes |

**F1 · mod-N placement on physical hosts (critical)**
*Comment:* `crc32(post_id) % 16` ties placement to the host count. Going 16 → 24 keeps only keys where `h mod 16 = h mod 24`, which is one third of them, so ~67% of 12+ TB moves at once while serving traffic, and "re-run the backfill" means every host is both sending and receiving. It also means you can never add a single host: every resize is a full reshuffle.
*Fix:* Hash into a fixed number of logical shards chosen once (e.g. 4,096, or 480 like Notion for divisibility), and keep a versioned `logical → physical` map in config. Growth then moves whole logical shards (≈1/N' of data), throttled per stream, and routers pick up the new map epoch.

**F2 · Single counter row per post (critical)**
*Comment:* Spreading posts across shards balances *posts*, not *reactions*. A creator post with 50k reactions/s puts 50k row-lock-serialized updates/s on one row on one host. Postgres will queue on that row's lock long before the host's 20k writes/s budget, and the insert transaction holds the lock, so reaction inserts for that post stall too. No amount of resharding moves a single row.
*Fix:* Write-salt the counter into k sub-rows (`post_id, bucket`) chosen by `hash(user_id) % k` and sum on read (k chosen per post once it crosses a hot threshold detected by sampled top-k), or append reactions and roll counts up asynchronously. Serve the read side of counts from cache (M03), since salting multiplies reads by k.

**F3 · Timestamp-leading row key (major)**
*Comment:* Bigtable sorts rows lexicographically. A key starting with `yyyyMMddHH` sends every write in the current hour to the tablet holding the newest range. Tablet splitting chases the hot spot but can't spread it, so ingest is capped at one node, and the "contiguous scan per hour" you optimised for is the exact cause.
*Fix:* Lead with a well-distributed field (`post_id#yyyyMMddHH`, or a small hash-bucket prefix `bucket(0..63)#yyyyMMddHH#...`). Hourly jobs then scan 64 ranges in parallel: a cost you pay in the batch job, not in the ingest path.

**F4 · Global index on a skewed attribute used for money (major)**
*Comment:* A global index is another partitioned table keyed by `creator_id`. Creators follow a power law, so the top creator's index partition takes every reaction to every one of their posts: the hot partition you avoided in the base table comes back here. In managed stores (DynamoDB GSIs) a throttled index also back-pressures base-table writes. On top of that the index is asynchronous, and payouts read it at 00:00 UTC with no completeness check, so the last minutes of the month (exactly when the index lags most under load) are under-paid.
*Fix:* Build creator totals as a separate aggregate keyed by `(creator_id, bucket)` with salting for top creators, and compute payouts from a closed period whose input watermark is confirmed past the cutoff (CDC position ≥ the month-end LSN on every shard), reconciled against base-table counts. The dashboard can stay approximate; money can't.

---

## 6. Interview Drills & Back-of-the-Envelope Calculator

### 6.1 Estimation exercise (`kind: 'estimate'`, id `mastery-01-partitioning-sizing`)

**Title:** Size a sharded orders store and its first resize.

**Givens**
- Dataset today 6 TB, growing 3 TB/year. Plan for 2 years (12 TB).
- Keep each shard ≤ 1 TB (backup/restore and rebalance time).
- Peak writes 150,000/s. One shard sustains 12,000 writes/s; run shards at ≤ 60% utilisation.
- Partition key is `merchant_id`. The largest merchant produces 9% of writes.
- Migration ingest into a new node: 200 MB/s. Use decimal units (1 TB = 1,000 GB).

**Inputs**

| id | Label | Unit | Answer | Tolerance | Hint |
|---|---|---|---|---|---|
| `storageShards` | Shards needed for storage (2-year plan) | shards | 12 | 1.2 | 12 TB / 1 TB per shard |
| `throughputShards` | Shards needed for peak writes | shards | 21 | 1.2 | 150k / (12k × 0.6) = 20.8, round up |
| `whaleSplit` | Sub-partitions the largest merchant needs | × | 2 | 1.3 | 9% × 150k = 13.5k/s vs 7.2k/s usable per shard |
| `modNMovedTB` | Data moved going 21 → 22 shards with `hash % N` | TB | 11.5 | 1.3 | Kept fraction ≈ 1/22 |
| `fixedMinutes` | Minutes to fill the 22nd node with fixed logical partitions | min | 45 | 1.5 | Moved ≈ 12 TB / 22 at 200 MB/s |

**Step-by-step solution**
1. Storage: `12 TB / 1 TB = 12` shards.
2. Throughput: usable per shard `12,000 × 0.6 = 7,200`/s; `150,000 / 7,200 = 20.8` → **21** shards. Throughput, not storage, sets the count: `max(12, 21) = 21`.
3. Whale: `0.09 × 150,000 = 13,500`/s; `13,500 / 7,200 = 1.875` → **2** sub-partitions (key `merchant_id, hash(order_id) % 2`). Say what breaks: per-merchant transactions now span two shards, and "all orders for merchant X" is a 2-way gather.
4. mod-N resize: kept ≈ `1/22`, moved ≈ `21/22 = 95.5%` of 12 TB ≈ **11.5 TB**, touching all 22 nodes.
5. Fixed logical partitions (e.g. 1,024 → ~46 per node): moved ≈ `1/22 × 12 TB = 0.545 TB = 545 GB`; `545 / 0.2 GB/s = 2,727 s ≈` **45 min**, bounded by the one receiving node. Say what you'd trade: raise the throttle and the touched shards' p99 rises (migration tax).
6. Staff sanity check: 1,024 logical partitions ÷ 21 nodes leaves headroom to ~100 nodes before partitions get too coarse, and each logical partition is ≈12 GB at the 2-year mark, which is small enough to move in about a minute.

### 6.2 Defend exercises (`kind: 'defend'`)

**D1 · `mastery-01-partitioning-celebrity` (staff)**
*Prompt:* A celebrity's post gets 1M reads/s and 60k likes/s. Your interviewer asks, "We're already sharded by post_id across 64 shards. Do we add more shards?"

| Criterion | Mid-level answer | Senior/Staff signal |
|---|---|---|
| Diagnosis | "Yes, add shards / use consistent hashing." | One key's load is independent of shard count; the shard holding it is the ceiling (DynamoDB: ≈1,000 WCU per partition, split-for-heat can't divide an item). |
| Write path | Bigger instance for that shard. | Salted counter: k sub-keys by `hash(user_id) % k`, k chosen per key from sampled top-k detection, async rollup; idempotent per (post, user) so salting doesn't double-count. |
| Read path | Salt reads too. | Salting multiplies reads by k; serve counts from cache / replicas (M03, B2), accept staleness of ~seconds for a like count. |
| Detection & ops | — | Continuous hot-key detection (sampled top-k / count-min sketch on the router), per-key mitigation, and alerts on max/mean shard load, not average. |

*Red flag:* "Consistent hashing solves hot keys."

*Model answer:* No. Adding shards lowers the average, and the post's single key still lands on one shard. I split the problem in two. Writes: likes go to k = 64 salted sub-counters on different shards, deduplicated by (post, user) and rolled up every second; k is assigned only to keys our router's sampled top-k flags as hot. Reads: 1M reads/s of a number that can be a second stale belong in a cache tier with request coalescing, not the shard. I'd alert on max/mean shard load, because average utilisation will look fine during the incident.

**D2 · `mastery-01-partitioning-secondary-index` (core)**
*Prompt:* Orders are sharded by `customer_id`. Product wants "all orders for merchant M, newest first" at p99 < 100 ms. Local or global secondary index?

| Criterion | Mid-level answer | Senior/Staff signal |
|---|---|---|
| Local index cost | "Local is slow." | Local = scatter-gather to all N shards; p99 becomes the max over N shards (P(at least one slow shard) = 1 − 0.99^N ≈ 47% at N=64). |
| Global index cost | "Global is fast." | Global = an extra partitioned write per order, asynchronous (stale reads), and keyed by `merchant_id`: the largest merchant is a hot index partition; in DynamoDB a throttled GSI throttles base writes. |
| Alternative | — | A CDC-fed materialized view keyed by `(merchant_id, bucket, time)` with salting for top merchants; or co-locate if merchant is the dominant access pattern. |
| Decision rule | — | Ties the choice to query ratio and merchant skew: global/view when the query is hot and selective; local when rare or when N is small. |

**D3 · `mastery-01-partitioning-when-to-shard` (core)**
*Prompt:* You're at a B2B SaaS with a 2 TB Postgres primary at 60% CPU. The team proposes sharding by `tenant_id` next quarter. Defend your recommendation.

| Criterion | Mid-level answer | Senior/Staff signal |
|---|---|---|
| Whether to shard | "Yes, shard by tenant_id now." | Cheaper levers first: bigger instance, read replicas for read load, declarative partitioning of the largest tables, archiving cold data. Shard on measured triggers: write throughput ceiling, VACUUM / transaction-ID wraparound risk, restore time vs RTO, per-table size (Notion's caps: 500 GB/table, 10 TB/db). |
| How to shard | Pick tenant_id. | Logical shards ≫ physical (Notion: 480 over 32) so later resharding moves shards, never re-hashes; tenant directory for placing whales on dedicated shards. |
| What you lose | — | Cross-tenant queries, global unique constraints and foreign keys, cross-shard transactions; analytics moves to a warehouse via CDC. |
| Build vs buy | — | Citus/elastic clusters or Vitess vs app-level routing, with the cost of owning resharding tooling. |

---

## 7. Verified Reading Room

All URLs were verified by web search on 2026-12-02. None repeat earlier chapters' readings.

1. **Elhemali et al., "Amazon DynamoDB: A Scalable, Predictably Performant, and Fully Managed NoSQL Database Service" (USENIX ATC 2022)**
   https://www.usenix.org/conference/atc22/presentation/elhemali
   *Takeaway:* Dividing provisioned throughput evenly across partitions failed under real, non-uniform access: tables throttled at a fraction of what customers paid for. DynamoDB fixed this in stages (bursting, adaptive capacity, split-for-heat, then global admission control that decoupled admission from partition placement), which is why partition-level ceilings, not table-level ones, are the number to design around.

2. **Garrett Fidalgo, "Herding elephants: Lessons learned from sharding Postgres at Notion" (Notion Engineering)**
   https://www.notion.com/blog/sharding-postgres-at-notion
   *Takeaway:* Notion sharded when VACUUM stalls and transaction-ID wraparound risk made the monolith unsafe, partitioning by workspace ID so a workspace's blocks stay on one shard. They chose 480 logical shards over 32 physical databases up front, so the later re-shard (https://www.notion.com/blog/the-great-re-shard) moved shards with logical replication instead of re-hashing data.

3. **Meta Engineering, "Scaling services with Shard Manager" (2020)**
   https://engineering.fb.com/2020/08/24/production-engineering/scaling-services-with-shard-manager/
   *Takeaway:* Meta separated "which key belongs to which application-defined shard" from "which server hosts that shard", and built one platform for placement, load balancing, failover and shard scaling across hundreds of services. This worked because moving a shard became a generic, safe operation instead of something each team scripted for itself.

4. **Google Research, "Consistent Hashing with Bounded Loads" (2017)**
   https://research.google/blog/consistent-hashing-with-bounded-loads/
   *Takeaway:* Plain consistent hashing gives no per-server capacity guarantee, so skewed keys overload individual servers. Capping each server at `c × average` load and forwarding overflow clockwise keeps most of the cache affinity while bounding the maximum, and Vimeo shipped it in HAProxy for its video cache tier; it only works where any node can serve any key (stateless or cache tiers).

5. **Colm MacCarthaigh, "Workload isolation using shuffle-sharding" (Amazon Builders' Library)**
   https://aws.amazon.com/builders-library/workload-isolation-using-shuffle-sharding/
   *Takeaway:* Plain sharding contains a bad or huge tenant to its shard but takes everyone else on that shard down with it. Giving each customer a near-unique combination of workers (from Route 53's practice) makes the chance of two customers sharing an entire shard combinatorially small, which is the blast-radius answer to the whale-tenant problem.

Supplementary (verified, optional link in the hot-key section): AWS Database Blog, "Scaling DynamoDB: How partitions, hot keys, and split for heat impact performance (Part 3)": https://aws.amazon.com/blogs/database/part-3-scaling-dynamodb-how-partitions-hot-keys-and-split-for-heat-impact-performance

---

## 8. Builder notes and deliberate deviations

- Suggested tabs (`storageKey: 'mastery-01-partitioning'`): **Core & Simulator** · **Cloud & AI Map** · **Design Doc Critique** · **Interview Drills** · **Reading Room**.
- Critique `storageKey`: `mastery-01-partitioning-rfc217`.
- The canvas's built-in partition toggle is not used; this chapter has no network-partition lesson (B2 owns it).
- Range + Time-ordered intentionally ignores Zipf for *writes* (all appends go to the newest range); reads still follow Zipf with rank 1 = newest key.
- Index fan-out is a metric only; the scatter-gather tail formula is stated, and B2's W-of-N tail is linked rather than re-derived.

### Deviations made while building (2026-12-02)

- **Tabs:** the last tab is labelled **Real-World Blogs** (build instruction), not "Reading Room".
- **Salted reads are gathered per shard, not per sub-key.** A read that gathers a salted key sends one multi-get to each distinct shard holding ≥ 1 sub-key. That shard receives `count × (writes·p_r/k + pointReads/k) + fanReads`, where fanReads = `reads·p_r` in entity mode and `reads·p_r·tenantWideShare` in tenant mode. Read amplification for the key is therefore the number of distinct shards (≤ k), not exactly k. With a literal per-sub-key rule, shards holding two sub-keys counted the same read twice.
- **"Celebrity like-counter" preset outcome:** with the rules as built, `Salt hot keys` at k = 8 brings the hottest shard from 142% to ≈132%, not under 100%. Keys #1–#3 all cross `HOT_TAU · C`, so all three are salted and their gathered reads land on the same shards. Raising write fraction to 95% with k ≥ 16 gets under 100%. The preset now teaches F2's own fix: salting handles the write side, and the read side belongs in a cache (M03). The preset blurb says this.
- **"Resize the mod-N cache" → Consistent hash:** keys moved ≈ 10.6% as specced, but with V = 128 the new node takes arcs from **all** existing nodes, so 9 shards are touched, not 2. Two touched shards only happens with V = 1. The simulator shows the real count.
- **Range rebalance:** Range rebalancing uses split/merge semantics: each added node takes the upper half of the hottest range, and a removed node's range merges into a neighbour. Keys moved = `d / (2·prevN)` on add and `d / prevN` on remove. The steady-state load model still uses N equal ranges.
- **Multi-node jumps:** when N jumps by d > 1 (slider), streams on add = d for consistent hash and fixed partitions (one ingest stream per new node).
- **V ≤ 2 failure event** fires whenever a shard has failed, naming the successor and its load multiplier. It appends "(cascade risk)" only when the successor crosses 100%, as specced.
- **Salting with time-ordered keys:** the append stream is not a key, so salting leaves it alone. An event explains that the fix is a bucketed key prefix, which amounts to leaving range placement.
- **Supplementary reading takeaway** is kept generic because its contents weren't re-read during the build.
