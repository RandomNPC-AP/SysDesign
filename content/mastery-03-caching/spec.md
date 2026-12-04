# Spec: M03 · Caching Patterns, Invalidation & Stampedes

- **Slug / chapter id:** `mastery-03-caching` → `src/chapters/mastery/03-caching/` (`index.tsx`, `sim.ts`, `data.tsx`, `Simulator.tsx`).
- **Synthesized sources:** Vitillo UDS Ch 20 Caching (policies, local vs external cache, cold start, the cache as a load-bearing dependency) and Ch 14 HTTP Caching (only `stale-while-revalidate` / `max-age` semantics as a vocabulary for in-app caches) · Nygard *Release It!* 2nd Ed Ch 4 (Dogpile, Self-Denial Attacks) · Alex Xu SDI Vol 1 Ch 1 (cache tier considerations: expiry, consistency, SPOF, eviction) · DDIA 2nd Ed Ch 12 (a cache is derived data; keep it fresh from the change stream).
- **3-Lens angle:** FAANG = Memcache-style leases, a regional invalidation pipeline tailing the DB commit log, and per-host L1 caches to absorb a 1M QPS hot key. Data/Infra = a cache is a derived view; invalidate it from the DB's change stream (CDC), not from application code paths that a bulk job can skip. SaaS = cache-aside on Redis with TTL + jitter covers most needs, but know the set-after-delete race that serves a stale price for a whole TTL.
- **Overlap boundary (enforced):**
  - Replica lag, read-your-writes and monotonic reads are `ddia-05-replication`. Every stale read in this chapter comes from **cache/DB races, TTLs, L1 copies or invalidation lag**, never from a lagging replica. Redis replica reads get one line in the matrix.
  - CDN / edge / origin-shield tiers and purge blast radius are reserved for `mastery-11-object-storage-cdn`. HTTP caching appears only as vocabulary (`stale-while-revalidate`).
  - `mastery-01-partitioning` already taught: mod-N cache resize ≈ `1 − 1/N'` keys moved, bounded-load consistent hashing for cache tiers, write-salting a write-hot key. Here we teach the **cold-cache stampede that follows** and **read-hot keys** (L1, replicated hot keys), and reference M01 in one line.
  - Retries, jitter-on-retry and retry storms are `ddia-06-replication` (flaw + AWS reading). The simulator counts timeouts as errors and **does not model client retries**; say so in the canvas description. Metastability in general is M23; here we show only the herd-latency feedback loop.
  - Kafka/CDC internals (exactly-once, compaction, outbox) are M19/M17. CDC appears here as an invalidation transport with a lag number.
- **Primitives used:** `ArchitectureCanvas` (controlled mode, presets, Advanced drawer, `renderPanel` time-series chart), `TradeoffMatrix`, `DesignDocCritique`, `ExerciseCard` (`estimate` + 3× `defend`).
- **Honesty rule:** Every latency, capacity and throughput constant is **indicative**. Cloud facts were checked against vendor docs and search results on 2026-12-02; the UI footnote must say "verify against current docs".

---

## 1. The Mental Model (Executive Brief)

### Core problem
A cache is a **second copy of the data with no transaction linking it to the first**, placed in front of a database that is usually **sized assuming the cache works**. That sentence contains both failure families of this chapter:

1. **Correctness:** the copy can diverge (TTL windows, invalidation races, missed invalidation paths, L1 copies). The question is never "is it consistent?" but "what is the bound on staleness, and who measures it?"
2. **Availability:** once the hit ratio is part of the capacity plan, the cache is **load-bearing**. Losing a node, flushing it, or having many keys expire at once converts hits into DB queries faster than the DB can serve them, and DB latency then widens the window in which more requests miss on the same key (the dogpile).

| Pattern | Read path | Write path | Buys you | Costs you |
|---|---|---|---|---|
| Cache-aside (lazy) | App reads cache, on miss reads DB and fills | App writes DB, then deletes (or sets) the key | Only hot data cached; cache down ≠ writes down | Set-after-delete race; every code path must invalidate |
| Read-through | Cache library/proxy loads from DB on miss | Usually paired with write-through or delete | Single place for coalescing and negative caching | Library owns DB access; harder to vary per query |
| Write-through | As read-through | Write goes through the cache to the DB synchronously | Cache never older than the last write *through it* | Write latency += cache; writes that bypass it (bulk jobs, other services) still stale |
| Write-behind (write-back) | As read-through | Cache acks, flushes to DB asynchronously | Absorbs write bursts, coalesces counters | Acked writes lost if the cache node dies before flush; DB is no longer the source of truth |
| Refresh-ahead / stale-while-revalidate | Serve the cached value past soft TTL while one request refreshes it | n/a | Hot keys never block on a miss | Serves bounded-stale data by design; needs a hard TTL backstop |

### Why naive solutions fail at scale
1. **"TTL = 1 h on everything."** If keys were filled together (cache warm-up job, deploy, a node replaced), they expire together. Without jitter the refill demand lands in ~1 s instead of being spread over the TTL. Hit ratio graphs look perfect until exactly one TTL after the event.
2. **"On a miss, just read the DB."** For a key with arrival rate λ and fill time L, about `λ·L` requests miss *during* the fill. A 50k req/s key with a 20 ms query sends ~1,000 identical queries. Under load L grows, which grows the herd: a positive feedback loop.
3. **"On write, update the DB and delete the cache key."** A reader that missed *before* the write can read the old row, and finish its `SET` *after* the writer's `DELETE`. The old value now lives until TTL. With a 24 h TTL that is a day-long stale price, and nothing alerts.
4. **"On write, set the cache to the new value."** Two concurrent writers can commit in order A, B to the DB and reach the cache in order B, A. Same permanent-until-TTL staleness, and it also caches values from aborted or rolled-back transactions if the set isn't strictly after commit.
5. **"Invalidate in the service's write path."** The bulk import, the admin SQL console, the other service sharing the table, and a transient cache error in the delete (Meta's 2022 example) all skip it. The DB's change stream is the only path every write goes through.
6. **"The cache cluster is HA, so the DB can be sized for misses only."** A node restart, a flush, an engine upgrade or a mod-N resize (M01) makes the cache cold. If the DB can't take the cold-start miss rate, a cache blip becomes a DB outage (Nygard's dogpile; Vitillo's "the cache becomes a dependency you can't remove").
7. **"Hot key? Redis does 100k+ ops/s."** All reads of one key go to one shard's single command thread. A 1M req/s key needs a per-host L1 or the key replicated under k suffixes. Adding shards does nothing (same lesson as M01, read side).
8. **"Cache misses for unknown ids are fine."** Lookups for ids that don't exist (deleted items, enumeration, a buggy client) always miss and always hit the DB unless you cache the negative result with a short TTL.

### The 3 trade-offs interviewers actually probe
1. **Freshness vs. origin load (TTL, SWR, L1).** Shorter TTL and fewer copies = fresher data and more DB load; L1 caches and SWR cut load by serving bounded-stale data. *Senior signal:* states an explicit staleness budget per data class (price: seconds, avatar: hours), picks TTL from it, and adds jitter; uses soft TTL + hard TTL rather than one number.
2. **Invalidation correctness vs. complexity.** TTL-only → delete-on-write → leases / versioned sets → CDC-driven invalidation. Each step closes a race and adds a moving part. *Senior signal:* names the set-after-delete race and closes it with leases or version-conditional sets; moves invalidation to CDC so bypass paths are covered; **measures** consistency (Meta's Polaris, Uber's Compare Cache) instead of assuming it; keeps TTL as the backstop.
3. **Cache as optimisation vs. load-bearing dependency.** If the DB can't survive a 0% hit ratio, the cache is part of the availability design. *Senior signal:* sizes the DB (or a shedding/admission policy) for the cold-start miss rate, coalesces misses (single-flight, leases), warms new nodes from a warm pool before taking traffic, and tests with caching disabled.

---

## 2. Interactive Simulator Spec: "Stampede Lab"

One canvas: clients → app fleet (with optional per-host L1) → sharded cache (4 nodes by default) → primary DB, with a writer and a CDC invalidation pipeline. The user sets load, TTL, jitter, stampede protection and invalidation strategy, then **fails cache nodes** (built-in click-to-fail = node restarted cold) or fires a **mass-expiry event**, and watches DB demand, errors, recovery time and stale reads over a 120 s timeline.

Canvas description must say: "Failed cache node = restarted empty; its keys re-route to survivors cold. Timeouts are counted as errors; clients do not retry (retry storms are taught in Replication II)."

### 2.1 Nodes

| id | label | kind | x | y | sublabel | failable |
|---|---|---|---|---|---|---|
| `client` | Clients | client | 6 | 50 | `{readQps} reads/s` | no |
| `app` | App fleet | service | 26 | 50 | `{H} hosts · {protection}` (+ ` · L1 {T1}s` when L1 on) | no |
| `writer` | Writer | service | 26 | 88 | `{writeQps} writes/s` | no |
| `c1`..`cN` | `cache-{i}` | cache | 56 | `12 + (i−1)·(76/(N−1))` | `{util %} · {load}/s` | yes |
| `db` | Primary DB | db | 86 | 50 | `{dbLoad}/s of {C_db}` | no |
| `cdc` | CDC invalidator | queue | 56 | 92 | `lag {d} ms` (or `paused`) | no |

`N` = cache node count (Advanced, 2–8, default 4). Each cache node has `capacityQps = C_cache`; `simulate` overrides health. `cdc` is shown dimmed (`idle` edges) unless invalidation = CDC.

Groups: `cache-tier` box around the cache nodes (x 46–66, y 4–86).

### 2.2 Edges

| id | from → to | label | Notes |
|---|---|---|---|
| `e-client` | client → app | `{readQps}/s` | |
| `e-c{i}` | app → c{i} | `{cacheLoad_i}/s` | severed when node failed |
| `e-db` | app → db | `{dbReads}/s miss` | the miss/refill path; `active` and amber when ρ ≥ 0.8, rose label when ρ ≥ 1 |
| `e-write` | writer → db | `{writeQps}/s` | |
| `e-inval` | writer → c1 (async) | `DEL` / `SET` | shown when invalidation ∈ {Delete on write, Update on write, Delete + lease} |
| `e-cdc-in` | db → cdc (async) | `binlog` | shown when invalidation = CDC |
| `e-cdc-out` | cdc → c1 (async) | `DEL v{n}` | shown when invalidation = CDC |

### 2.3 Controls (always visible: 5)

| # | Control | Type | Range / options | Default |
|---|---|---|---|---|
| 1 | Read QPS | built-in `qps` slider | 10,000 – 2,000,000, step 10,000 | 100,000 |
| 2 | TTL | Slider (log steps) | 5 s, 15 s, 30 s, 60 s, 300 s, 900 s, 3,600 s, 86,400 s | 300 s |
| 3 | TTL jitter | Slider | 0 – 50 % (of TTL, uniform ±j/2) | 10 % |
| 4 | Stampede protection | Segmented | `None` · `Per-host single-flight` · `Lease (global)` · `Lease + SWR` | None |
| 5 | Invalidation | SelectInput | `TTL only` · `Update on write` · `Delete on write` · `Delete + lease` · `CDC + versioned set` | Delete on write |

Plus built-in click-to-fail on `c1..cN` (`nodeFailure: true`). No built-in partition toggle.

### 2.4 Advanced drawer (`<details>`, collapsed)

| Control | Type | Range / options | Default | Applies to |
|---|---|---|---|---|
| Key skew (Zipf s) | Slider | 0.00 – 1.50, step 0.05 | 0.90 | all |
| Cache holds top % of keys | Slider | 1 – 100 % | 50 % | hit ratio (memory) |
| Mass-expiry event at t = 10 s | Toggle | on / off | off | timeline |
| DB capacity C_db | Slider | 2,000 – 200,000 queries/s | 20,000 | all |
| DB query time L0 | Slider | 1 – 200 ms | 20 ms | fill window |
| Write QPS W | Slider | 0 – 20,000 | 1,000 | staleness, DB load |
| App hosts H | Slider | 2 – 500 | 50 | single-flight, L1 |
| Per-host L1 cache | Toggle + TTL slider T1 0.1 – 10 s | off, 1 s | read-hot keys, staleness |
| Cache nodes N | Slider | 2 – 8 | 4 | topology |
| Cache node capacity C_cache | Slider | 25,000 – 500,000 ops/s | 150,000 | hot key |
| Probabilistic early refresh (XFetch β) | Toggle + slider β 0.5 – 4 | off, 1.0 | stampede |
| SWR stale window S | Slider | 1 – 600 s | 60 s | Lease + SWR only |
| Cache write/delete failure rate | Slider | 0 – 1 % | 0.1 % | staleness (all app-path modes) |
| Update reorder window δ | Slider | 0 – 50 ms | 5 ms | Update on write |
| CDC lag d | Slider (log) | 50 ms – 60 s, plus `Paused` | 300 ms | CDC |

### 2.5 State rules and math (pure, deterministic, bounded)

All randomness uses `mulberry32(seed)`; same params → same output. No `Math.random`.

**Constants (indicative; show in a footnote)**
```
K          = 1_000_000   // logical keys
B          = 40          // log-spaced popularity buckets over ranks 1..K
TOP        = 64          // top keys tracked individually for hot-key & staleness math
HIT_MS     = 1           // cache hit latency
RHO_CAP    = 0.98        // DB utilisation clamp for the latency curve
L_CEIL_MS  = 2_000       // client timeout; DB latency display ceiling
DUP_CAP    = 10_000      // max duplicate fills counted per miss event
T_END      = 120         // timeline seconds; event at t = 10
LEASE_POLL_MS = 10       // lease losers re-read the cache every 10 ms
```

**Zipf popularity** (identical helper to M01; reuse `zipfH(s)` from `mastery/01-partitioning/sim.ts` by moving it to a shared `src/chapters/mastery/zipf.ts`):
```
p_r = r^(−s) / H(s)
bucket b covers ranks [lo_b, hi_b], lo_0 = 1, hi_b = max(lo_b, floor(K^((b+1)/B)))
mass_b = Σ_{r=lo..min(hi,1000)} p_r + tailIntegral(max(lo,1001) − 0.5, hi + 0.5) / H(s)
n_b    = hi_b − lo_b + 1;   λ_b = readQps · mass_b / n_b     // per-key read rate
cached_b = fraction of bucket ranks ≤ cacheFit · K            // memory: keys outside never hit
```
Writes follow the same Zipf: per-key write rate `w_r = W · p_r`.

**Effective per-key read rate at the cache tier** (L1 absorbs reads first):
```
L1 off: λc = λ
L1 on:  λh = λ / H;   λc = H · λh / (1 + λh · T1)    // ≤ min(λ, H / T1)
```

**Steady presence and hit ratio** (per-second refill recurrence, closed form):
```
a_b   = 1 − exp(−λc_b · 1s)                 // P(key touched in a 1 s step)
w*_b  = cached_b · a_b / (a_b + 1/T)         // fraction of bucket keys present
Lease + SWR: client-visible presence uses (T + S) instead of T
hitRatio = Σ_b mass_b · w*_b                 // request-weighted; L1 hits counted as hits
```
(Explain in a hint: hot keys are ~always present; tail keys with λ·T ≪ 1 are mostly absent.)

**Duplicate fills per miss event `dup(λ, L)`** (λ = per-key rate at cache tier, L = current fill time in seconds):
```
x = 1 + λ·L                                   // requests that arrive before the fill lands
None:                 dup = min(DUP_CAP, x)
Per-host single-flight: dup = max(1, min(x, H · (1 − exp(−x / H))))   // distinct hosts among x arrivals
Lease (global):       dup = 1;  leaseWaitReads = (x − 1) · min(50, L·1000 / LEASE_POLL_MS)  // extra cache reads
Lease + SWR:          dup = 1;  blocking misses only for keys absent > T + S
XFetch on (any mode): pEarly = 1 − exp(−λ · L · β);  dup = pEarly · 1 + (1 − pEarly) · dup
                      // a request in the last L·β·(−ln U) before expiry refreshes early: only hot keys benefit
```

**DB latency (fixed point, per timeline step)**
```
ρ_t = dbDemand_t / C_db
L_t = min(L_CEIL_MS, L0 / (1 − min(ρ_t, RHO_CAP))) / 1000     // seconds
```
Within one step, iterate `dbDemand ↔ L` at most 8 times with damping `L ← 0.5·L + 0.5·L_new`; stop when |ΔL| < 1 ms. Bounded because `dup ≤ DUP_CAP` and `L ≤ L_CEIL_MS`.

**Timeline (t = 0 … 120, 1 s steps).** State: `w_b(t)` present fraction. `w_b(0) = w*_b` with all nodes alive.

At **t = 10** (event):
- **Failed cache nodes** (f of N failed by the user): `w_b ← w_b · (1 − f/N)` (consistent hashing re-routes the failed nodes' keys to survivors, cold). If f = N: cache-down mode, `w_b = 0` for the rest of the run, hit ratio 0, every read goes to the DB.
- **Mass-expiry toggle:** all present keys were filled together one TTL ago. Their expiries are spread uniformly over `J = max(1, jitter · T)` seconds starting at t = 10: during `t ∈ [10, 10 + J)`, each step removes `w_b(10) / J` from every bucket (all at once when J = 1).

Every step:
```
expiries_b   = w_b / T                                   (normal TTL churn; skipped for keys in the mass window)
fills_b      = n_b · (1 − w_b) · a_b                     // absent keys touched this second
dbReads_t    = Σ_b fills_b · dup_b(L_t)  +  Σ_b n_b·(1 − cached_b)·λc_b    // + never-cached tail
dbDemand_t   = min(readQps + W, dbReads_t + W)           // can't exceed total requests
served_t     = min(dbDemand_t, C_db);   s_t = served_t / max(1, dbDemand_t)
errors_t     = dbDemand_t − served_t                     // timed out; NOT retried
w_b(t+1)     = clamp01(w_b − expiries_b + (1 − w_b) · a_b · s_t)
hit_t        = Σ_b mass_b · w_b(t)
clientMiss_t = readQps · (1 − hit_t)  (None / single-flight: all dup arrivals are misses)
```
Writes delete/update keys too, but for timeline load they're folded into `W` (writes are ≪ reads); their correctness effect is in the staleness model below.

**Timeline metrics**
```
peakDbDemand   = max_t dbDemand_t           // display cap 50 × C_db → "≥50× capacity"
peakUtil       = peakDbDemand / C_db
errorsTotal    = Σ_t errors_t               // requests timed out over the run
recoveryS      = first t ≥ 10 where hit_t ≥ 0.95 · hit_9 and ρ_t < 1, minus 10;
                 ">110 s (not recovered)" if none
metastable     = (protection = None) && ρ at L0 < 1 && converged ρ ≥ 1 for ≥ 5 consecutive steps
```

**Cache node load and hot key**
```
alive = nodes not failed;  owner(rank r) = alive[ floor(mulberry32(r)() · |alive|) ]
nodeLoad_i = Σ_{r ≤ TOP, owner=i} readQps·p_r → λc_r  +  (Σ tail λc) / |alive|  +  leaseWaitReads share
util_i = nodeLoad_i / C_cache;  health: down if failed, critical ≥ 1, degraded ≥ 0.8, else healthy
cacheTimeouts = Σ max(0, nodeLoad_i − C_cache)   // added to errors (reads to a saturated shard)
```
L1 on: `λc_r ≤ H / T1`, so the hottest key at 186k/s with H = 50, T1 = 1 s costs the cache tier ≈ 50/s.

**Staleness model (steady state; separate from the timeline).** For each of the TOP keys plus one aggregate tail bucket (mean per-key rates), compute the expected stale duration per write `D_k`, then the stale fraction of that key's reads `f_k = min(1, w_k · D_k)`:
```
fillRate_k = min(λ_k, w_k + λc_k / (1 + λc_k·T))          // fills per second
inflight_k = min(1, fillRate_k · L)                        // P(a fill is in flight when a write lands)
pf         = cache write/delete failure rate
age_k      = min(T / 2, 1 / max(w_k, 1e-9))                // stale until TTL or the next write's invalidation

TTL only:            D_k = age_k                            // every write leaves the old value
Update on write:     D_k = (1 − exp(−w_k · δ)) · age_k + pf · age_k
Delete on write:     D_k = 0.5 · inflight_k · age_k + pf · age_k     // set-after-delete race
Delete + lease:      D_k = pf · age_k                       // delete invalidates the reader's lease → its SET is rejected
CDC + versioned set: D_k = min(d, T)  (Paused → T/2)        // bounded by lag; versioned SET closes reorder
L1 on (any mode):    D_k += T1 / 2                          // every host copy lives up to T1 after invalidation

staleReads = min(readQps, Σ_k λ_k · f_k)
maxStaleAge = mode-dependent: TTL only / races → T ; Delete + lease → T (only on failed deletes; label "rare");
              CDC → d (or T when paused) ; plus T1 when L1 on
staleWritesPct = Σ_k w_k · [k ends stale] / W              // shown in hint
```
Note: `L` here is the converged steady-state fill time, so DB overload **raises** the set-after-delete race rate (wider in-flight window). Event explains this coupling.

**Client p99 read latency**
```
missLat = HIT_MS + L·1000 (None / single-flight);  leaseLat = HIT_MS + L·1000 (waiters block on the fill)
SWR: hot keys never block → missLat applies only to keys absent > T + S
p99 = (blockingMissFraction ≥ 0.01) ? missLat : (hottest cache util ≥ 0.8 ? HIT_MS / (1 − min(util, 0.98)) : HIT_MS)
display ">2 s (timeout)" when ≥ L_CEIL_MS
```

**Finite-values guard:** every number passes `finite(x, fallback)`; percentages clamp to [0, 100]; `T`, `J`, `C_db`, `C_cache`, `H` are ≥ 1 by slider bounds and are also floored with `max(1, ·)` in code; Recharts series use the capped values only.

### 2.6 Metrics row (`CanvasMetric[]`)

| Label | Value | Tone rule | Hint |
|---|---|---|---|
| Hit ratio (steady) | `91.4%` | ok ≥ 90, warn ≥ 70, bad < 70 | Request-weighted; keys outside cache memory never hit |
| DB load (steady) | `9.6k/s · 48%` | ok < 0.7, warn < 1, bad ≥ 1 | Misses × duplicate fills + writes |
| Peak DB demand | `41k/s · 205%` / `≥50× capacity` | same on peak util | Max over the 120 s timeline |
| Errors (timeouts) | `312k` / `0` | ok 0, warn < 0.1% of reads, bad ≥ 0.1% | Not retried |
| Recovery | `23 s` / `>110 s (not recovered)` | ok < 10, warn < 60, bad otherwise | Back to 95% of pre-event hit ratio with DB < 100% |
| Herd on hottest key | `1,001×` → `1×` | ok ≤ 2, warn ≤ 50, bad > 50 | Duplicate DB fills per miss of key #1 |
| Hottest cache node | `c2 · 115%` | ok < 0.8, warn < 1, bad ≥ 1 | Single-key reads land on one shard |
| Stale reads | `1.2k/s · max age 1 h` | ok < 0.01% reads and age ≤ 1 s, warn age ≤ 60 s, bad otherwise | Reads of a value older than the latest committed write |

`renderPanel`: Recharts `LineChart` over t = 0…120: DB demand (sky), DB served (emerald), errors/s (rose area), with `ReferenceLine` at C_db (rose, dashed) and a vertical marker at t = 10; second Y axis: hit ratio % (zinc line). Under it a mono line: `p99 {x} ms · fill time {L} ms · L1 {on/off}`.

### 2.7 Events (each failure explains why)

- `Mass expiry: {n} keys filled together expire within {J} s. Refill demand {x}/s vs DB {C_db}/s. Add TTL jitter to spread it over the TTL.`
- `cache-{i} restarted cold: {pct}% of hits became misses ({x}/s). The DB was sized for {steady}/s.`
- `Herd on key #1: {λ}/s × {L} ms fill = {dup} identical DB queries per miss. Single-flight caps it at hosts ({H}); a lease caps it at 1.`
- `Feedback loop: DB latency rose from {L0} to {L} ms, which widened every fill window and raised duplicates to {dup}×. The trigger is over but load is still above capacity.` (when `metastable`)
- `Per-host single-flight still sends up to {H} fills per key: one per app host.`
- `XFetch refreshed key #1 early with probability {p}%, but tail keys are rarely read in the early window, so mass expiry still hits the DB.`
- `Key #1 = {λ}/s on cache-{i} ({u}%). More shards won't help; one key lives on one shard. Turn on L1: cache tier sees ≤ {H/T1}/s for it.`
- `L1 adds up to {T1} s of staleness on every write, on every host, regardless of invalidation mode.`
- `Set-after-delete race: a reader read the old row before the write and SET it after the DELETE. Stale until TTL ({T}). Races rise with fill time ({L} ms).`
- `Update on write: two writers within {δ} ms can reach the cache out of order. The cache keeps the older value until TTL.`
- `{pf}% of invalidations fail silently; each leaves a stale value for up to {T}. Only a change-stream invalidator retries from the log.`
- `CDC paused: invalidations stop; TTL ({T}) is now the only staleness bound.`
- `All cache nodes down: hit ratio 0%. DB demand {x}/s = {k}× capacity. Is your cache load-bearing?`

### 2.8 Failure presets (buttons above the canvas)

Each preset sets canvas state + chapter params and resets everything else to defaults. Outcomes below are directional; the builder records actual numbers in §8.

| Preset | Named after | Settings | What the user sees |
|---|---|---|---|
| **"Midnight TTL cliff"** | Nightly cache-warm job / deploy-time priming; trap "just set TTL = 1 h" | qps 200k, s 0.9, cacheFit 50%, TTL 3,600 s, jitter 0, protection None, mass-expiry on, C_db 20k | At t = 10 every key expires in the same second: DB demand ≫ capacity, timeouts, hit ratio collapses then climbs back. Jitter 20% spreads expiry over 720 s and the spike disappears; protection alone does not (each key still needs one fill). |
| **"Cache node reboot (dogpile)"** | Nygard's Dogpile; Facebook's cold-cluster warm-up problem | qps 100k, defaults, C_db 12k, L0 30 ms, fail `c2` | Steady DB ≈ 75%; losing 1 of 4 nodes pushes demand past 100%, fill time climbs, herd duplicates rise, and the metastable event fires. `Lease (global)` caps the herd at 1× and recovery completes; `Per-host single-flight` helps less (≤ H). |
| **"Celebrity key on one shard"** | The 1M QPS hot key; trap "add more Redis shards" | qps 500k, s 1.1, N 4, C_cache 150k, L1 off | Key #1 ≈ 62k/s plus its share of tail lands on one node (≈115%, critical, timeouts). Raising N to 8 leaves that node over capacity. L1 on (H 50, T1 1 s) drops key #1's cache-tier load to ≈ 50/s; the staleness metric gains `+0.5 s` (the price of L1). |
| **"Stale price after write"** | Memcache paper's stale-set problem; trap "delete on write is safe" | qps 100k, s 1.0, TTL 3,600 s, W 5,000, L0 50 ms, Delete on write, C_db 20k | Stale reads in the thousands/s and max stale age 1 h, concentrated on hot, frequently written keys. `Delete + lease` drops it to the failed-delete floor; `CDC + versioned set` bounds max age at 300 ms; pausing CDC shows TTL as the backstop. |

Exploration tip (lede text, not a preset): fail all cache nodes at default load to see whether the DB survives a 0% hit ratio. That's the "is your cache load-bearing?" question.

---

## 3. Cloud & Open-Source Deep Comparison (`<TradeoffMatrix />`)

Axis for this chapter: **cache role, invalidation and consistency bound, stampede and hot-key handling, and cold-start behaviour**. Partition placement of Redis/Valkey Cluster was matrixed in M01 and isn't repeated.

### 3.1 Criteria

```ts
const criteria: TradeoffCriterion[] = [
  { key: 'role', label: 'Role', description: 'Where it sits: external cache, DB-integrated cache, in-process L1, or durable store' },
  { key: 'invalidation', label: 'Invalidation model', description: 'How writes reach cached copies' },
  { key: 'staleBound', label: 'Staleness bound', description: 'What limits how old a read can be' },
  { key: 'antiStampede', label: 'Built-in anti-stampede', kind: 'boolean', description: 'Coalescing, leases or stale-while-revalidate without app code' },
  { key: 'hotKey', label: 'Read-hot key handling' },
  { key: 'coldStart', label: 'Node loss / cold start', description: 'What happens to hit ratio when a node is replaced' },
  { key: 'opsBurden', label: 'Ops burden', kind: 'rating', higherIsBetter: false, description: '1 = fully managed; 5 = you run it' },
];
```

### 3.2 Options

| id | name | provider | category | role | invalidation | staleBound | antiStampede | hotKey | coldStart | opsBurden |
|---|---|---|---|---|---|---|---|---|---|---|
| `elasticache` | ElastiCache for Valkey / Redis OSS (node-based) | aws | External cache | External cache-aside / write-through store | App-driven DEL/SET; or CDC via DynamoDB Streams / DMS + consumer | TTL, plus whatever your invalidation path guarantees | false | One shard per key; add up to 5 read replicas per shard (replica reads are async) | Replica promotion keeps data on primary failure; a node *replacement* without replica is empty | 2 |
| `elasticache-sl` | ElastiCache Serverless (Valkey) | aws | External cache | External cache, auto-scaled | As above | As above | false | Scales throughput automatically, but one key is still one slot | No nodes to replace; scale-out isn't instantaneous, so set minimum ECPU/s ahead of known spikes | 1 |
| `dax` | DynamoDB Accelerator (DAX) | aws | DB-integrated cache | Read-through / write-through in front of DynamoDB | Writes through DAX update the **item cache**; **query cache is not updated by writes** | Item cache TTL (default 5 min) for writes that bypass DAX; query cache = TTL only | false | Every node caches every item (replicated, not sharded) | Node replacement starts cold; reads fall through to the table's RCU | 1 |
| `memorydb` | MemoryDB (Valkey / Redis OSS) | aws | Durable store | Primary database with a Multi-AZ transaction log (not a cache) | n/a: it is the source of truth | None: no second copy to go stale | false | As ElastiCache | Durable: restart doesn't lose data | 1 |
| `amr` | Azure Managed Redis | azure | External cache | External cache-aside / store (Redis Enterprise-based) | App-driven; or Cosmos DB change feed / Event Grid consumer | TTL + your invalidation path | false | One shard per key; clustering policy decides whether the client sees shards | Replication within the cache; a non-HA instance restarts empty | 2 |
| `acr` | Azure Cache for Redis (retiring) | azure | External cache | External cache | App-driven | TTL + invalidation path | false | One shard per key | Basic tier has no replica: any restart is a cold start | 2 |
| `cosmos-ic` | Azure Cosmos DB integrated cache | azure | DB-integrated cache | Item + query cache inside the dedicated gateway | Writes through the gateway populate it; no explicit invalidation API | `MaxIntegratedCacheStaleness` per request (default 5 min); session/eventual reads only | false | Each gateway node has its own cache; requests route randomly, so N nodes = N cold copies | Gateway node resize/restart = cold; misses cost RUs | 1 |
| `memorystore` | Memorystore for Valkey / Redis Cluster | gcp | External cache | External cache-aside | App-driven; CDC via Datastream / Pub/Sub consumer | TTL + invalidation path | false | One shard per key; replicas per shard for read scaling | Replicas promote on failure; replacing a shard without replicas starts cold | 2 |
| `memorystore-mc` | Memorystore for Memcached | gcp | External cache | Pure look-aside cache | App-driven | TTL + invalidation path | false | One node per key; no replicas | No replication or persistence: every node loss is a cold slice | 2 |
| `redis-oss` | Redis / Valkey (self-hosted) + client-side caching | oss | External cache + L1 | External cache; RESP3 `CLIENT TRACKING` gives server-assisted L1 invalidation | App-driven; tracking pushes invalidations to client L1s | TTL; L1 bounded by invalidation delivery (lost on disconnect: flush L1 on reconnect) | false | L1 via client-side caching; or replicate the key under k suffixes | You own persistence (RDB/AOF) and warm-up | 4 |
| `memcached` | Memcached + mcrouter | oss | External cache | Look-aside cache fleet with a routing proxy | App-driven; at Meta, a commit-log tailer (mcsqueal) broadcasts deletes | TTL + invalidation path | true | mcrouter replicated pools for hot key sets | mcrouter `WarmUpRoute` fills a cold pool from a warm one; failover routes to a spare ("gutter") pool | 4 |
| `caffeine` | Caffeine (JVM in-process) | oss | In-process L1 | Per-host L1 (W-TinyLFU eviction) | Local only: needs pub/sub or short TTL across hosts | `expireAfterWrite` / `refreshAfterWrite` per host | true | Absorbs hot keys entirely (H hosts × 1 fetch per refresh) | Every deploy/restart empties that host's L1 | 3 |
| `debezium` | Debezium (CDC) → cache invalidator | oss | Invalidation pipeline | Tails the DB log and emits row changes; a consumer deletes/versions cache keys | Every committed write, including bulk jobs and other services | CDC lag (ms normally; unbounded when the connector stalls: keep TTL as backstop) | false | n/a | n/a (connector restart replays from its stored offset) | 4 |

### 3.3 Notes (expandable per row; render all)

- **ElastiCache (node-based):** Hot keys are a per-shard ceiling regardless of cluster size. Read replicas scale a read-hot key but add replication-lag staleness (B1's topic, one line here). Valkey node-based pricing is lower than Redis OSS (AWS quotes ~20%; verify). Data tiering node types (r6gd) spill cold values to SSD: hit latency becomes bimodal. Engine upgrades and node-type changes are rolling, but a single-node shard has nothing to fail over to.
- **ElastiCache Serverless:** Billed in GB-hours plus ECPUs (1 ECPU per KB transferred for simple reads/writes). Valkey serverless is priced 33% lower than other engines with a 100 MB minimum stored (vs 1 GB). Big values are an ECPU multiplier: a 100 KB value costs ~100 ECPUs per read, so caching whole rendered pages is expensive. Configure minimum limits before a known event; auto-scaling reacts to load rather than anticipating it.
- **DAX:** The trap: the **query cache** (results of `Query`/`Scan`) is keyed by request and **not** updated when items change, so a write through DAX is visible to `GetItem` but stale in `Query` results until TTL. Strongly consistent reads bypass DAX entirely. Writes that don't go through DAX (other services, Lambda on Streams) are only bounded by TTL. A DAX outage sends full read load to the table's provisioned RCU (the load-bearing-cache problem).
- **MemoryDB:** Listed to make the distinction explicit: a durable Redis-compatible *database* has no cache-coherence problem because there is no second copy. Writes are slower (multi-AZ log commit, single-digit ms) than ElastiCache. Use it when Redis data structures are the system of record, not as a cache.
- **Azure Managed Redis:** The replacement for Azure Cache for Redis. Clustering policy matters: with the OSS policy the client is cluster-aware and talks to shards directly; with the Enterprise policy a proxy hides the shards (simpler clients, extra hop). Active geo-replication exists but is a replication topic (B2), not a cache-invalidation one.
- **Azure Cache for Redis:** Retiring: Basic/Standard/Premium retire Sept 30, 2028 (instances disabled from Oct 1, 2028); creation blocked for new customers from Apr 1, 2026 and existing customers from Oct 1, 2026. Enterprise/Enterprise Flash retire Mar 31, 2027. Design new systems on Azure Managed Redis.
- **Cosmos DB integrated cache:** Requires gateway mode through a dedicated gateway; direct-mode clients skip it. Reads must be session or eventual; stronger levels bypass it. `MaxIntegratedCacheStaleness = 0` bypasses the cache per request (use it for the price-check path). Gateway nodes cache independently and requests are routed randomly, so the effective hit ratio drops as you add gateway nodes: the opposite of what people expect.
- **Memorystore for Valkey / Redis Cluster:** Same hot-key and invalidation story as ElastiCache. Use Datastream (or app outbox → Pub/Sub) for CDC invalidation from Cloud SQL / AlloyDB. Check current shard/replica limits and the price of cross-zone replica traffic.
- **Memorystore for Memcached:** No replication or persistence, so node maintenance or failure is a cold slice of the keyspace. Pair it with request coalescing and a DB sized for one node's worth of misses. 1 MB default item size limit (memcached default).
- **Redis / Valkey self-hosted:** No native lease primitive. Build one with `SET key:lock token NX PX <ms>` for the filler and a version-conditional set (Lua or `WATCH`/`MULTI`) to reject old values. Client-side caching (`CLIENT TRACKING`, RESP3) pushes invalidation messages to clients holding the key, but invalidations are lost if the connection drops; clients must flush their L1 on reconnect. Big values block the single command thread.
- **Memcached + mcrouter:** Memcached's meta protocol (1.6+) has anti-dogpile flags: a miss can "win" the right to recache, other clients see the stale item with a flag while the winner refreshes. mcrouter adds replicated pools for hot key sets, `WarmUpRoute` for cold clusters and failover routes, which is how Meta's design in the reading room maps to OSS. Slab calcification can starve a size class after the value-size mix changes.
- **Caffeine:** `LoadingCache` coalesces concurrent loads of the same key per JVM (single-flight). `refreshAfterWrite` serves the old value while reloading asynchronously (SWR). With H hosts, every write is visible on all hosts only after the L1 TTL or a broadcast invalidation; use it for read-hot, staleness-tolerant data. Equivalent primitives: Go `golang.org/x/sync/singleflight`, Guava `LoadingCache`.
- **Debezium:** Reads the binlog/WAL, so it sees bulk imports, migrations and writes from other services that app-level invalidation misses. Delivery is at-least-once: invalidations must be idempotent (DEL is) and, if you SET from CDC, versioned. A paused connector or a replication slot that falls behind turns staleness from milliseconds into "until TTL", and on Postgres a stuck slot also retains WAL on the primary. Uber's CacheFront (reading room) is this pattern at 40M+ reads/s.

Footnote: `Limits and dates checked Dec 2026 against vendor docs; they change. Ratings are the author's judgement.`

---

## 4. AI-Systems Angle (concise; render in the Cloud & AI tab)

- **Prefix / KV-cache reuse in inference:** Serving engines reuse attention KV blocks for shared prompt prefixes (e.g. automatic prefix caching in vLLM), and hosted APIs offer prompt caching with a TTL measured in minutes. Deploying a new system prompt is a **mass invalidation**: every replica's prefix cache goes cold at once and time-to-first-token spikes, a stampede measured in GPU-seconds instead of DB queries. Roll prompt changes gradually, as you would add TTL jitter.
- **Semantic caches for LLM responses:** Caching answers keyed by embedding similarity trades a similarity threshold for hit ratio; a threshold that's too loose serves a *wrong* answer, not just a stale one. The cache key must include model version, prompt-template version and retrieval-corpus version, or a model upgrade keeps serving old-model answers until TTL.
- **Embedding caches and model upgrades:** Changing the embedding model invalidates every cached vector. Version the key (`emb:v3:{doc}`) and backfill the new version before switching reads, which is the warm-up-before-traffic rule from the cold-start section.
- **RAG freshness:** A retrieval index is a derived view of source documents. Driving re-embedding from the source system's change stream (CDC) instead of nightly crawls is this chapter's CDC-invalidation pattern, and the "deleted document still retrieved" bug is the missed-invalidation bug.
- **Tool and feature caches in agents / feature stores:** Online feature stores are caches over offline tables; agent tool-call results (search, pricing APIs) get cached with negative caching for "not found". A shared hot tool call (e.g. a market-data quote during an event) is the celebrity key: use single-flight per host.

---

## 5. Flawed Design Doc Exercise

### 5.1 The RFC (≈300 words; render with `DesignDocCritique`)

**Title:** RFC-342: Price & Availability Cache for Product Pages · **Author:** Daniel K. (Commerce Platform) · **Status:** In review · **Reviewers:** SRE, Catalog, Checkout

**Context**
Product detail pages call the catalog Postgres cluster for price and stock on every view. Peak is 180k page views/s during sales and the database is at 85% CPU. This RFC adds a Redis cache in front of price and availability reads.

**Read path**
The page service reads `price:{sku}` from Redis; on a miss it queries Postgres and writes the result back. **[F1]** *To avoid cold starts, a warm-up job loads all 4 million active SKUs into Redis at 00:00 UTC each night with a fixed TTL of 24 hours.* Redis runs as a 6-shard cluster with one replica per shard.

**Write path**
Merchants update prices through the pricing API. **[F2]** *After committing the new price to Postgres, the pricing API deletes `price:{sku}` so the next reader repopulates it with the current value; the 24-hour TTL is only a safety net.* Stock changes from the warehouse feed follow the same path.

**Capacity**
**[F3]** *With an expected 98% hit ratio, we will move catalog Postgres from 8 read replicas down to 2, saving about $41k per month.* Redis memory is sized at 2× the full SKU set.

**Flash sales**
**[F4]** *During flash sales the homepage reads the current deal list from a single key, `deals:today`, which the merchandising tool overwrites every 30 seconds.* The homepage is rendered on every visit, so this key is read on roughly 60% of all page views.

**Rollout**
Shadow reads for one week comparing Redis to Postgres, then enable per region behind a feature flag. Rollback disables the flag and reads go back to Postgres.

(Builder note: split the plain sentences into segments of similar length so the four flawed sentences don't stand out. Flaw segments are exactly the italic sentences above.)

### 5.2 Flaws and Staff-level review comments

| id | Location | Title | Severity | Category |
|---|---|---|---|---|
| F1 | Read path, sentence 2 | Synchronized warm-up with a fixed TTL (expiry cliff) | major | Stampede |
| F2 | Write path, sentence 1 | Set-after-delete race with a 24 h TTL, and an app-only invalidation path | critical | Consistency |
| F3 | Capacity, sentence 1 | DB downsized on the hit ratio: the cache becomes load-bearing | critical | Availability |
| F4 | Flash sales, sentence 1 | One read-hot key on one shard | major | Hot keys |

**F1 · Synchronized warm-up with a fixed TTL (major)**
*Comment:* Loading 4M keys at 00:00 with exactly 24 h TTL means they all expire at 00:00 the next day, at the same moment the job is running again. Every SKU that's read before the job reaches it misses together, and there's no coalescing on the miss path, so popular SKUs send one DB query per concurrent request. The warm-up also loads millions of SKUs nobody views, which evicts nothing today but sets the expiry cliff.
*Fix:* Random jitter on every TTL (e.g. 24 h ± 20%), per-key single-flight or a lease on the miss path, and soft-TTL refresh (stale-while-revalidate) for the hot set. Warm only the top-N SKUs by recent views, rate-limited against DB headroom, and only when a node is new.

**F2 · Set-after-delete race and an app-only invalidation path (critical)**
*Comment:* A reader that misses just before the price update can read the old price from Postgres, then write it to Redis *after* the pricing API's delete. The old price then lives for up to 24 hours, and "safety net" means nothing alerts. It gets more likely under load, because slow queries widen the window. The delete is also the only invalidation: the warehouse bulk feed, admin SQL fixes and a delete that fails on a transient Redis error all leave stale prices. Checkout reading a cached price is a money bug.
*Fix:* Close the race with a lease (the delete invalidates in-flight fill tokens, as in Memcache) or a version-conditional set (only store if `version > cached version`). Drive invalidation from Postgres logical decoding/CDC (Debezium) so every committed write invalidates, keep a short hard TTL (minutes) as the backstop, never price checkout from cache, and measure consistency continuously by sampling cache vs DB (Meta's Polaris, Uber's Compare Cache), which also replaces the one-off shadow-read week.

**F3 · Database downsized on the hit ratio (critical)**
*Comment:* At 180k views/s a 98% hit ratio is ~3.6k DB reads/s, which 2 replicas handle. Lose one of 6 Redis shards and ~1/6 of reads (~30k/s) miss at once; flush or upgrade the cluster and it's all 180k/s. The rollback plan ("reads go back to Postgres") becomes impossible, because Postgres can no longer take the full load. The cache is now a hard dependency with no capacity plan.
*Fix:* Size the DB (or an explicit shedding/admission policy) for the worst credible cold-start: at least one shard's worth of misses with coalescing on, and state what degrades if the whole cache is lost. Warm replacement nodes before they take traffic, keep a replica per shard (already planned) and test with the cache disabled in a game day before removing replicas. Save the $41k after you've measured the cold-start load, not before.

**F4 · One read-hot key on one shard (major)**
*Comment:* 60% of 180k views/s is ~108k reads/s for `deals:today`, all on one Redis shard's single command thread, alongside that shard's share of other keys. The shard saturates during exactly the sale you're optimizing for, and the replica doesn't help unless clients read from it. More shards don't change where one key lives.
*Fix:* Cache the deal list in each page-service host's memory with a 1–5 s TTL (the list only changes every 30 s), so Redis sees ~one read per host per TTL. Or store k copies (`deals:today:{0..k-1}`) and read a random one. Detect hot keys continuously (Redis `--hotkeys` / LFU sampling or client-side counters) instead of discovering them in the sale.

---

## 6. Interview Drills & Back-of-the-Envelope Calculator

### 6.1 Estimation exercise (`kind: 'estimate'`, id `mastery-03-caching-cold-start`)

**Title:** Size the database for a cold cache, and the herd on one key.

**Givens**
- 400,000 reads/s at peak; steady hit ratio 97%.
- The cache has 6 shards with keys spread evenly; one shard is replaced and starts empty.
- One DB read replica serves 8,000 queries/s; run replicas at ≤ 70% utilisation.
- The hottest key gets 50,000 reads/s; its DB query takes 20 ms. The app fleet has 200 hosts.
- A warm-up job filled 2,000,000 keys at once with TTL 600 s and jitter ±10% (uniform over 0.9T–1.1T).

**Inputs**

| id | Label | Unit | Answer | Tolerance | Hint |
|---|---|---|---|---|---|
| `steadyDb` | Steady DB reads | queries/s | 12,000 | 1.2 | 400k × 3% |
| `coldDemand` | DB reads right after one shard goes cold | queries/s | 76,700 | 1.25 | Steady + 400k × 97% / 6 |
| `replicasCold` | Replicas needed to survive the cold shard (≤ 70%) | replicas | 14 | 1.2 | 76.7k / (8k × 0.7) |
| `herdNone` | Duplicate DB queries per miss of the hot key, no coalescing | queries | 1,000 | 1.3 | λ × L = 50,000 × 0.02 (+1) |
| `herdPerHost` | ... with per-host single-flight | queries | 199 | 1.3 | Distinct hosts among ~1,000 arrivals: 200 × (1 − e^(−5)) |
| `jitterRate` | Refill rate when the warmed keys expire, with jitter | keys/s | 16,700 | 1.3 | 2M keys over a 0.2 × 600 = 120 s window |

**Step-by-step solution**
1. Steady: `400,000 × 0.03 = 12,000` DB reads/s → `12,000 / 5,600 = 2.1` → 3 replicas look sufficient.
2. Cold shard: lost hits = `400,000 × 0.97 / 6 = 64,667`/s. DB demand = `12,000 + 64,667 ≈ 76,700`/s, a **6.4×** step.
3. Replicas for the cold case: `76,700 / (8,000 × 0.7) = 13.7` → **14**. That's the honest cost of a load-bearing cache. Alternatives a Staff answer names: warm the replacement from a warm peer before it takes traffic (mcrouter `WarmUpRoute`-style), coalesce misses, or shed low-priority reads while hit ratio recovers, so you can run fewer than 14.
4. Herd: `x = 1 + 50,000 × 0.020 = 1,001` concurrent misses ≈ **1,000** DB queries for one key per expiry. Per-host single-flight: `200 × (1 − e^(−1001/200)) = 200 × 0.9933 ≈` **199**. A lease (global single-flight): **1**. And these numbers grow as the DB slows, because L is in the formula.
5. Mass expiry: window = `1.1T − 0.9T = 0.2 × 600 = 120` s; `2,000,000 / 120 ≈` **16,700** keys/s (only keys that are actually read re-fill, so this is an upper bound). With zero jitter the same refills land within roughly one second: ~2M/s, 100× worse.
6. Staff sanity check: compare 16.7k/s with the 5.6k/s usable per replica. Even jittered, a full warm-up cliff needs 3 replicas' worth of headroom, which is the argument for warming only the hot set and making TTL jitter wider than ±10%.

### 6.2 Defend exercises (`kind: 'defend'`)

**D1 · `mastery-03-caching-consistency` (staff)**
*Prompt:* "We cache product prices in Redis with cache-aside. On update we write Postgres and then delete the key. A customer was shown yesterday's price. How did that happen, and how do you make it not happen?"

| Criterion | Mid-level answer | Senior/Staff signal |
|---|---|---|
| Diagnosis | "Replication lag" or "TTL too long". | Names the set-after-delete race (reader reads old row before commit, sets after the delete) plus non-app write paths and failed deletes; explains why it persists until TTL. |
| Closing the race | "Delete twice" / "delay the delete". | Leases (delete invalidates the fill token) or version-conditional sets; understands delayed double-delete only narrows the window. |
| Coverage of writes | Invalidate in every service. | CDC from the WAL/binlog drives invalidation so bulk jobs and other services are covered; idempotent, at-least-once; TTL kept as a hard backstop. |
| Measuring it | — | Continuous sampled cache-vs-DB comparison with an SLO on staleness (Polaris, Compare Cache); checkout re-reads the source of truth. |

*Red flag:* "Use write-through and it's always consistent" (writes that bypass the cache, and the reorder race, remain).

*Model answer:* The delete isn't atomic with the fill. A request that missed a moment before the update read the old price, and its `SET` landed after our `DELETE`, so the old price stays until TTL. I'd close that race with a lease: the miss gets a token, our delete invalidates it, and the stale `SET` is rejected. Then I'd move invalidation off the app path onto Postgres logical decoding, so the warehouse feed and manual fixes invalidate too, keep a 5-minute hard TTL as the backstop, and run a sampler that compares cache to DB and pages if more than one in a million reads is stale for over a minute. Checkout never trusts the cached price.

**D2 · `mastery-03-caching-cold-start` (core)**
*Prompt:* "Your Redis cluster needs a major-version upgrade that will restart every node. The database can only take about 3× its normal miss traffic. Walk me through the plan."

| Criterion | Mid-level answer | Senior/Staff signal |
|---|---|---|
| Recognise the risk | "Rolling restart, it's HA." | Quantifies cold-start demand per node restarted (hits/N), compares it with DB headroom, and notes it compounds if nodes restart faster than they warm. |
| Protection on the miss path | Add retries. | Coalescing (single-flight / leases) and serve-stale on the hot set before the upgrade; no retries without a budget (B2 lesson, referenced). |
| Warm-up | Warm everything with a script. | Replica-first upgrades (promote a warm replica), or a warm-up route that reads from the old cluster on miss; rate-limit warm-up against DB headroom; one node at a time with a hit-ratio gate before the next. |
| Fallback | — | Explicit shedding / degraded mode (non-critical widgets off) if hit ratio drops below a threshold; game-day test with the cache disabled. |

**D3 · `mastery-03-caching-hot-key` (core)**
*Prompt:* "One key in Redis gets 1M reads/s during a live event. What do you do?" (The write side of hot keys was M01; this is the read side.)

| Criterion | Mid-level answer | Senior/Staff signal |
|---|---|---|
| Diagnosis | "Add shards / bigger nodes." | One key = one shard's command thread; shard count is irrelevant; replica reads help only up to the replica count, with lag. |
| Primary fix | — | Per-host L1 with a short TTL (cache tier sees ≈ H/T1 req/s) or server-assisted client-side caching; state the added staleness (≤ T1). |
| Alternative | — | Replicate the key under k suffixes and read a random one (read-salting; the mirror image of M01's write-salting); invalidation now must delete k copies. |
| Detection | — | Continuous hot-key detection (client-side top-k, Redis LFU sampling) with automatic promotion to L1; refresh the L1 with single-flight so 500 hosts don't herd the cache on expiry. |

---

## 7. Verified Reading Room

All URLs were verified on 2026-12-02 (fetched with HTTP 200, or located by web search where the file is a PDF). None repeat earlier chapters' readings.

1. **Nishtala et al., "Scaling Memcache at Facebook" (USENIX NSDI 2013)**
   https://www.usenix.org/conference/nsdi13/technical-sessions/presentation/nishtala
   *Takeaway:* Facebook treated memcache as a demand-filled look-aside cache and solved its two hard problems in the protocol rather than in each app: **leases** both reject the stale `SET` that loses a race with a delete and rate-limit who may refill a hot key (the thundering herd), while deletes are broadcast from the MySQL commit log rather than from application code. It worked because invalidation followed the source of truth and cold clusters were warmed from warm ones, with a small "gutter" pool absorbing failed servers' traffic instead of rehashing it onto healthy ones. (Exact lease and gutter numbers: see §3 of the paper; not repeated here because they weren't re-checked against the PDF text.)

2. **Lu Pan, "Cache made consistent" (Meta Engineering, 2022)**
   https://engineering.fb.com/2022/06/08/core-infra/cache-made-consistent/
   *Takeaway:* Meta improved TAO cache consistency from six nines to ten nines (measured at the five-minute timescale) by first **measuring** it: Polaris acts as a client, checks client-observable invariants on every invalidation, and re-checks over 1/5/10-minute windows to avoid false positives. The bug it surfaced is this chapter's in miniature: a fill raced a version update, then an invalidation hit a transient error and the error handler's version-conditional drop did nothing, leaving stale metadata cached indefinitely.

3. **"Caching challenges and strategies" (Amazon Builders' Library)**
   https://aws.amazon.com/builders-library/caching-challenges-and-strategies/ (now redirects to https://builder.aws.com/content/3K9TeXp6strMiJ4vhakpRD7BQWO/caching-challenges-and-strategies)
   *Takeaway:* Amazon's warning is that a service becomes "addicted to its cache": once it is, a cold or unavailable cache fleet sends a traffic surge downstream, and falling back to the dependency during an outage causes exactly the atypical spike you can't absorb. Their remedies are request coalescing, negative caching with its own TTL, soft and hard TTLs to serve stale data during brownouts, load shedding, and testing with caching disabled.

4. **Narayanareddy, Pozniansky, Kutsia, "How Uber Serves Over 40 Million Reads Per Second from Online Storage Using an Integrated Cache" (Uber Engineering, 2024)**
   https://www.uber.com/blog/how-uber-serves-over-40-million-reads-per-second-using-an-integrated-cache/
   *Takeaway:* CacheFront put cache-aside inside Docstore's query layer and drove invalidation from the database's own change stream (Flux tailing the MySQL binlog), so the cache converged within seconds of a write instead of waiting for the 5-minute default TTL, and no application path could forget to invalidate. It worked because they measured consistency in production with a shadow "Compare Cache" mode (reporting 99.99% consistent), warmed the remote region by replicating keys rather than values, and cut P99.9 latency by over 67% at roughly 3K Redis cores instead of ~60K DB cores.

5. **Vattani, Chierichetti, Lowenstein, "Optimal Probabilistic Cache Stampede Prevention" (PVLDB 8(8), VLDB 2015)**
   https://www.vldb.org/pvldb/vol8/p886-vattani.pdf (DOI 10.14778/2757807.2757813)
   *Takeaway:* Instead of locks, each reader independently decides to recompute early with a probability that rises as expiry approaches, scaled by how long the recompute takes (the XFetch rule, with β = 1 as the usual default per secondary implementations). It works without coordination for hot keys because some request almost certainly lands in the early-refresh window; it can't help keys that are rarely read, which is why the simulator shows XFetch failing against a mass-expiry cliff.

Supplementary (optional link next to the XFetch toggle): Cloudflare, "Sometimes I cache: implementing lock-free probabilistic caching": https://blog.cloudflare.com/sometimes-i-cache/ (distinct from the Cloudflare 2020 Byzantine-failure reading already used).

---

## 8. Builder notes and deliberate deviations

- Suggested tabs (`storageKey: 'mastery-03-caching'`): **Core & Simulator** · **Cloud & AI Map** · **Design Doc Critique** · **Interview Drills** · **Real-World Blogs** (matches the M01 build).
- Critique `storageKey`: `mastery-03-caching-rfc342`.
- Move the Zipf helper from `mastery/01-partitioning/sim.ts` to `src/chapters/mastery/zipf.ts` and import it in both chapters; don't duplicate it.
- The canvas's built-in partition toggle is not used.
- Client retries are deliberately not modelled (B2 owns retry storms); timeouts count as errors. The metastable event shows only the herd ↔ latency loop.
- The staleness model is steady-state and analytical; the timeline models load only. Don't try to make stale reads a time series.
- Preset outcomes in §2.8 are directional. After building, record actual numbers here (as M01 did) and adjust preset settings if a preset fails to show its failure.
- The Memcache paper's specific numbers (lease token interval, herd reduction, gutter size) were not re-verified from the PDF text in this pass; if the UI quotes them, check §3 of the paper first.

### Actual preset numbers (build, 2026-12-02)

| Preset | Result |
|---|---|
| Midnight TTL cliff | Steady DB 94%, peak 201k/s (1005%), 2.58M timeouts, recovery 73 s, metastable event fires. Jitter 20%: peak 97%, 0 errors, recovery 0 s. Lease: peak 471%. XFetch: peak 540%. Lease + SWR: one-second refresh burst (1005%) but only 17k client errors and recovery in 1 s. |
| Cache node reboot (dogpile) | **C_db changed 12k → 15k** so steady DB is ≈76% (at 12k it was 96%, with nothing left to show). Fail c2: peak 287%, herd 407× → 4,938× at peak, metastable event, recovery 14 s. Single-flight: peak 230%, herd 50×, recovery 13 s. Lease: peak 146%, herd 1×, recovery 9 s, but see "lease polling" below. |
| Celebrity key on one shard | Key #1 = 61.9k/s; its node is at **152%** (spec estimated ≈115%; the gap is the tail share plus other top keys on that node). N = 8: still 109%. L1 on (H 50, T1 1 s): key #1 costs the cache tier 50/s, hottest node 29%, max stale age gains T1. |
| Stale price after write | Delete on write: 16.0k stale reads/s, max age 1 h. Delete + lease: 95/s (failed-delete floor), labelled "rare". CDC + versioned set: max age 300 ms. CDC paused: max age 1 h. |

### Deviations made while building

- **Presence recurrence** uses `(cached_b − w_b)` instead of `(1 − w_b)` for fills, so it agrees with the closed-form `w*_b = cached_b·a/(a + 1/T)`. With `(1 − w_b)`, keys outside cache memory would refill.
- **Hit ratio with L1** counts L1 hits as hits: `hit_b = l1Share + (1 − l1Share)·w_b`, where `l1Share = 1 − λc/λ`.
- **Cache-node ownership:** each top key hashes to a home node among all N. Only keys whose home failed re-route to a survivor, as consistent hashing would. The literal `alive[floor(u·|alive|)]` would reshuffle every key on any failure.
- **Lease + SWR timeline:** state presence uses the hard TTL `T + S`. Background refreshes (`n·w·a/(1 + aT)` per bucket) add to DB demand but not to client errors. During a mass expiry, keys read within S refresh in the background instead of expiring.
- **Errors** = unserved DB demand × the blocking share, plus reads over cache-node capacity. Cache-node load is recomputed every step, because lease polling grows with fill time.
- **Metastable** also requires that not all cache nodes are down: losing the whole cache is a trigger that never ends. When duplicates stay at ~1× (XFetch or leases), the event text blames the refill backlog instead of the herd.
- **Lease polling, a real finding:** with `leaseWaitReads = (x − 1)·min(50, L/10 ms)`, a slow DB makes lease losers poll the cache hard: 1.06M/s in the dogpile preset and 6.2M/s in the cliff preset. That saturates cache nodes, so the lease variants show **more** total timeouts than None (dogpile: 817k vs 100k), while still capping the DB herd at 1× and recovering faster. An event explains this. A poll-backoff knob would be a natural follow-up.
- **CDC stale-read count:** CDC shows more stale reads/s than Delete on write (33k vs 16k in the stale-price preset), because every write is stale for the lag `d` on hot, write-heavy keys. Its max age is bounded at `d`, and the event explains the trade-off.
- **Layout:** cache nodes sit at `y = 10 + (i−1)·70/(N−1)` (not `12 + …·76/(N−1)`), and the CDC invalidator is at (56, 93), so cache-N doesn't overlap the CDC node. The group box follows the nodes.
- **Exercise id collision:** §6.1 and D2 both used `mastery-03-caching-cold-start`, which would share one localStorage slot. D2 is now `mastery-03-caching-cold-start-plan`.
- **Shared helpers:** `zipfH`, `zipfTop`, `zipfRangeMass`, `zipfTailIntegral` and `mulberry32` live in `src/chapters/mastery/zipf.ts`. M01 imports them, and its outputs are unchanged.
