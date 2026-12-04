# Spec: M04 · Design a News Feed / Timeline

- **Slug / chapter id:** `mastery-04-news-feed` → `src/chapters/mastery/04-news-feed/` (`index.tsx`, `sim.ts`, `data.tsx`, `Simulator.tsx`).
- **Type:** Case study. It puts pressure on `mastery-03-caching` (the timeline cache is a derived view; hot keys; warm-up) and reuses `mastery-01-partitioning` (hot keys, partition keys) as given.
- **Synthesized sources:** Alex Xu SDI Vol 1 Ch 11 Design a News Feed System (feed publishing vs feed retrieval, fan-out on write vs read, hybrid for celebrities, IDs-only cache, cache tiers) · DDIA 2nd Ed Ch 2 (the social-network home-timeline case study: materialising timelines trades write amplification for read cost; celebrity followers handled separately) · Vitillo UDS Ch 23 Messaging (fan-out workers as queue consumers, backlogs, poison messages, consumer lag).
- **3-Lens angle:** FAANG = a 100M-follower account makes pure fan-out-on-write impossible; the hybrid with a celebrity threshold is the core design call, and the threshold is a tunable trade-off, not a constant. Data/Infra = the fan-out tier is a stream job; a celebrity post is a backlog spike, and feed freshness is a consumer-lag SLO with head-of-line blocking as the failure. SaaS = a B2B activity feed is fan-out-on-read in SQL (`WHERE actor_id IN (…) ORDER BY created_at DESC LIMIT 20` on a covering index) until proven otherwise; don't build Twitter.
- **Overlap boundary (enforced):**
  - Stampede, request coalescing, leases, TTL jitter, set-after-delete races and cache warm-up after a flush are `mastery-03-caching`. This chapter *uses* them in event text with a "(M03)" reference and never re-derives them. The "Cold region failover" preset shows the *cost model* of rebuilding timelines (merge fan-in × store capacity), not stampede mechanics.
  - Replica lag and read-your-writes are `ddia-05-replication`. "My own post isn't in my feed" is mentioned once as "(B1: read-your-writes)" and is not a flaw or a metric here.
  - Hot-key splitting, salting and partition-key choice are `mastery-01-partitioning`. The celebrity's author-timeline key appears only as an event pointing to M01/M03.
  - Queue internals (offsets, partitions, consumer groups, exactly-once) are reserved for `mastery-05-logs-and-queues`; the fan-out queue here is a black box with a capacity and a backlog.
  - RFC flaws must not be: retry storms, LWW, repair cadence, mod-N, hot counter rows, timestamp-leading keys, global indexes, fixed failure-detector timeouts, node density, concurrent bootstraps, Merkle depth, read-your-writes, or stampede / TTL / coalescing (M03).
- **Primitives used:** `ArchitectureCanvas` (controlled mode, presets, Advanced drawer, `renderPanel` with two Recharts line charts), `TradeoffMatrix` (with `category`), `DesignDocCritique`, `ExerciseCard` (`estimate` + 3× `defend`).
- **Honesty rule:** Every latency, throughput, memory and price constant is **indicative**. Cloud limits and prices were checked against vendor docs in Dec 2026 where noted, but change often. The UI footnote must say "indicative; verify against current docs". The follower model is a truncated Pareto with uniform per-account post rates; real celebrities post more often, which makes push worse than shown.

---

## 1. The Mental Model (Executive Brief)

### Core problem
A home timeline is a **join between the follow graph and the post log, sorted by time or score, read far more often than it changes**. Every design decides *when* that join runs:

| Strategy | When the join runs | Cost scales with | Breaks on |
|---|---|---|---|
| Fan-out on write (push) | At post time: write the post id into every follower's timeline | posts/s × followers per post | One account with 100M followers = 100M writes for one post; inactive users' timelines cost RAM for nothing |
| Fan-out on read (pull) | At read time: fetch recent posts from every followee and merge | reads/s × followees per reader | Read fan-in of hundreds of sources per request; p99 is the slowest of k calls; store load = reads × k |
| Hybrid | Push for normal accounts, pull for accounts above a follower threshold T, merge at read | Both, weighted by T | A bad T: too low turns everyone into pull; too high leaves the mega-account's burst on the write path |

Everything else is a consequence: **timeline cache sizing** (IDs only vs hydrated, active users only, entries kept), **freshness** (fan-out queue lag), **read tail latency** (fan-in, hydration, ranking), and **propagation of deletes, edits, unfollows and blocks** into millions of precomputed copies.

### Why naive solutions fail at scale
1. **"Precompute everyone's timeline."** Pure push turns one celebrity post into tens of millions of writes. At ~10k writes/s per worker, 40M active followers is ~70 s of the *entire* 64-worker fleet, and in a shared FIFO queue every other user's post waits behind it. Twitter (2012) reported a 31M-follower account's tweet taking up to 5 minutes to fan out.
2. **"Just query at read time."** Pull at 200k reads/s × 200 followees is 40M source reads/s, and each request's latency is the max of 200 parallel calls: `p99 ≈ μ·(ln k + 4.6)`. LinkedIn chose pull deliberately, but with a purpose-built partitioned timeline index, hedged requests and a 720-partition layout; a generic SQL store won't survive it at consumer scale.
3. **"Cache the whole post in the timeline."** Hydrated entries are ~16× larger than id pairs. 200M timelines × 800 entries × 1 KB × 3 replicas is ~500 TB of RAM, and every edit or delete must be fanned out again, so a deleted post stays visible for as long as fan-out lag.
4. **"Cache timelines for every registered user."** Most registered users are inactive. Caching only users active in the last N days cuts RAM by the inactive fraction; the price is a rebuild (pull-merge) when an inactive user returns.
5. **"The celebrity threshold is 1M followers."** The right T depends on follower skew, read rate and merge capacity. Too low and readers merge dozens of pulled sources (read p99 and store load climb); too high and the largest accounts are pushed again. It's a frontier, and it needs hysteresis so accounts don't flip modes.
6. **"Unfollow/block takes effect on new posts."** Precomputed timelines contain the past. Without a read-time filter, a blocked user's posts stay in your feed until they age out of the 800-entry window.

### The 3 trade-offs interviewers actually probe
1. **Write amplification vs read fan-in (where to put T).** *Mid-level:* "push for normal users, pull for celebrities." *Senior/Staff:* sizes both sides: fan-out writes/s = posts/s × mean followers × (1 − celebrity edge share) × active fraction; read fan-in = 1 + celebrity followees per reader; picks T on the frontier with numbers, adds hysteresis, and notes the reverse case (a user who *follows* 100k accounts, Bluesky's lossy timelines).
2. **Freshness vs isolation in the fan-out pipeline.** *Mid-level:* "add more workers." *Senior/Staff:* freshness is a consumer-lag SLO (Twitter targeted ≤ 5 s); a mega-post is a backlog spike of `B` writes that blocks a FIFO queue for `B / capacity` seconds; a separate lane or fair queue protects everyone else at the cost of a slower celebrity delivery; hybrid removes the spike altogether.
3. **Memory vs read work in the timeline cache.** *Mid-level:* "store the feed in Redis." *Senior/Staff:* IDs only (≈ 64 B/entry incl. structure overhead) + hydration multiget vs hydrated entries; entries kept K (800 is Twitter's number); active-only caching; cost per TB-month; and how deletes, edits and blocks are enforced at read time rather than by re-fan-out.

---

## 2. Interactive Simulator Spec: "Fan-out Lab"

One canvas with both paths: the **publish path** (authors → post service → fan-out queue → fan-out workers → timeline cache, reading follower lists from the social graph) and the **read path** (readers → feed service → timeline cache + post store + social graph → ranker). The user picks push / pull / hybrid, moves the celebrity threshold, scales the worker fleet and fires a post from the largest account, then watches **fan-out writes/s, fan-out lag, mega-post delivery time, timeline-cache memory, read fan-in, post-store utilisation, read p99 and deleted-post exposure**.

Fixed model assumptions (stated in the canvas description): followers per account follow a truncated Pareto; every account posts at the same average rate; timelines hold post ids ordered by time, then ranked at read; a feed page is 20 posts.

### 2.1 Nodes

| id | label | kind | x | y | sublabel | failable |
|---|---|---|---|---|---|---|
| `authors` | Authors | client | 5 | 15 | `{postRate} posts/s` | no |
| `post-svc` | Post service | service | 22 | 15 | `write post, enqueue` | no |
| `posts` | Post store | db | 60 | 12 | `posts + author timelines` | yes |
| `fanout-q` | Fan-out queue | queue | 22 | 50 | `FIFO` or `2 lanes` | no |
| `workers` | Fan-out workers | service | 42 | 50 | `{workers} × {perWorker}/s` | yes |
| `graph` | Social graph | db | 42 | 86 | `follower / followee lists` | yes |
| `timelines` | Timeline cache | cache | 64 | 50 | `{K} × {entry} · {memTB} TB` | yes |
| `feed` | Feed service | service | 82 | 72 | `merge · rank · hydrate` | no |
| `ranker` | Ranker | service | 64 | 88 | `{C} candidates` | yes |
| `readers` | Readers | client | 95 | 45 | `{R} reads/s` | no |

`height = 440`. No `capacityQps` on nodes; `simulate` sets health and utilisation. No groups. No partition control (the canvas `controls.partition` is omitted).

### 2.2 Edges

| id | from → to | async | label |
|---|---|---|---|
| `e-ap` | authors → post-svc | no | `{postRate}/s` |
| `e-pp` | post-svc → posts | no | — |
| `e-pq` | post-svc → fanout-q | yes | `{postsPushed}/s` (pull: idle) |
| `e-qw` | fanout-q → workers | yes | `lag {lagP99}` |
| `e-wg` | workers → graph | no | `follower lists` |
| `e-wt` | workers → timelines | no | `{W} writes/s` |
| `e-rf` | readers → feed | no | `{R}/s` |
| `e-ft` | feed → timelines | no | `1 fetch/read` (pull: idle) |
| `e-fp` | feed → posts | no | `{L} item reads/s` |
| `e-fg` | feed → graph | no | `followees` (push: idle) |
| `e-fr` | feed → ranker | no | `{C} cand.` |

Edge state: severed if either end is down; `idle` if the mode doesn't use it (pull: `e-pq`, `e-qw`, `e-wg`, `e-wt`, `e-ft`; push: `e-fg`); otherwise `active`.

### 2.3 Controls (always visible: 5)

| # | Control | Type | Range / options | Default |
|---|---|---|---|---|
| 1 | Post rate | built-in `qps` slider, unit `posts/s` | 500 – 50,000, step 500 | 5,000 |
| 2 | Fan-out mode | Segmented | `Push` · `Pull` · `Hybrid` | Hybrid |
| 3 | Celebrity threshold T | Slider, log steps | 1k, 10k, 100k, 1M, 10M, 100M followers | 1M. `disabled` unless Hybrid, `disabledText` `n/a (push)` / `n/a (pull)` |
| 4 | Fan-out workers | Slider, log steps | 4, 8, 16, 32, 64, 128, 256, 512 | 64 |
| 5 | Largest account posts now | Toggle | off / on | off |

Plus built-in click-to-fail on `posts`, `workers`, `graph`, `timelines`, `ranker`.

### 2.4 Advanced drawer (`<details>`, collapsed)

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Users U (MAU) | Slider, log steps | 10M, 50M, 100M, 250M, 500M, 1B, 2B | 500M | Memory, celebrity count, hot key |
| Active fraction a | Slider | 0.05 – 1.0, step 0.05 | 0.4 | Fan-out writes, memory |
| Cache active users only | Toggle | on / off | on | Fan-out writes, memory |
| Mean follows m | Slider | 20 – 1,000, step 10 | 200 | Fan-out, fan-in |
| Follower skew α | Slider | 1.05 – 2.5, step 0.05 | 1.2 | Celebrity edge share |
| Largest account F_max | Slider, log steps | 1M, 10M, 30M, 100M, 300M | 100M | Mega-post burst, truncation |
| Feed reads/s R | Slider, log steps | 10k, 50k, 100k, 200k, 500k, 1M | 200k | Read path |
| Timeline length K | Slider, log steps | 100, 200, 400, 800, 1600, 3200 | 800 | Memory |
| Timeline entry | Segmented | `IDs only` · `Hydrated` | IDs only | Memory, hydration, delete exposure |
| Separate lane for large fan-outs | Toggle | off / on | off | Head-of-line blocking |
| Writes/s per worker | Slider, log steps | 1k, 2k, 5k, 10k, 20k, 50k | 10k | Worker capacity |
| Post-store capacity S | Slider, log steps | 5M, 10M, 20M, 50M, 100M item reads/s | 20M | Store utilisation |
| Cold-read fraction c | Slider | 0 – 20 %, step 0.5 | 0.5 % | Rebuild load, p99 |
| Merge cap | Slider, log steps | 25, 50, 100, 200, 500, 1000 sources | 200 | Pull/hybrid fan-in, coverage |
| Ranking candidates C | Slider, log steps | 100, 250, 500, 1000, 2500, 5000 | 500 | Rank latency |

### 2.5 State rules and math (pure, deterministic, bounded)

Closed-form; no randomness. `simulate = makeSimulate(params)` memoized on params.

**Constants (indicative, shown in a footnote)**
```
PAGE            = 20         // posts per feed page (hydration multiget size)
FANOUT_PAGE     = 1000       // follower ids per fan-out job page
REPLICAS        = 3          // timeline cache copies (Twitter used 3)
ID_ENTRY_B      = 64         // 8 B post id + 8 B author id + ~48 B sorted-set overhead
HYDRATED_ENTRY_B= 1064       // ~1 KB post body + same overhead
RAM_USD_GB_MO   = 10         // node-based in-memory cache, $/GB-month, indicative
MU_CACHE_MS     = 0.5        // timeline fetch mean
MU_STORE_MS     = 2.0        // post-store item read mean at low load
P99_ADD         = 4.6        // ln(100)
RHO_CAP         = 0.98
RANK_US         = 20         // per candidate
RANK_PAR        = 4          // ranking threads per request
FEED_OVERHEAD_MS= 2
LAG_CEIL_S      = 3600       // ">1 h"
READ_CEIL_MS    = 5000       // ">5 s"
MEM_CEIL_TB     = 100_000    // ">100 PB"
```

**Finite helpers**
```
finite(x, fb) = Number.isFinite(x) ? x : fb
clamp(x, lo, hi)
fanInP99(k, μ) = k ≤ 0 ? 0 : μ · (ln(max(1, k)) + P99_ADD)    // p99 of max of k iid exponentials, large-k approximation
```

**1. Follower distribution (truncated Pareto, mean ≈ m)**
```
α1     = max(0.05, α − 1)
xm     = m · (α − 1) / α                    // Pareto scale so the untruncated mean is m; α ≥ 1.05 keeps it > 0
tailE(x) = (xm / x)^α1                      // share of follower edges held by accounts with ≥ x followers (untruncated)
s(T)   = T ≤ xm ? 1
       : T > F_max ? 0
       : clamp((tailE(T) − tailE(F_max)) / (1 − tailE(F_max)), 0, 1)     // celebrity edge share, truncated at F_max
celebAccounts = round(U · min(1, (xm / T)^α))                             // display only, "≈"
```
Defaults (α 1.2, m 200 → xm 33.3; T 1M; F_max 100M): `tailE(1M) = 0.127`, `tailE(100M) = 0.051`, `s = 0.081`; ≈ 2,100 celebrity accounts.

Mode effective share: `push: s = 0` · `pull: s = 1` · `hybrid: s = s(T)`.

**2. Fan-out writes and worker capacity**
```
cacheFrac = activeOnly ? a : 1
W         = postRate · m · (1 − s) · cacheFrac                  // timeline writes/s (0 in pull)
Wcap      = workersUp ? workers · perWorker : 0
ρf        = Wcap = 0 ? (W > 0 ? 1 : 0) : W / Wcap                 // never divide by 0
```
`Wcap = 0` (workers or graph down) is its own branch: lag `>1 h (workers down)`, backlog growth `W writes/s`, utilisation shown as `—`.

Defaults: `W = 5,000 × 200 × 0.919 × 0.4 ≈ 367,700/s`; `Wcap = 640,000`; `ρf = 0.57`.

**3. Fan-out lag (freshness)**
```
svc        = FANOUT_PAGE / perWorker                            // s per page (0.1 s at 10k/s)
baseLagP99 = ρf ≥ 1 ? LAG_CEIL_S : min(LAG_CEIL_S, P99_ADD · svc / (1 − ρf))      // 1.08 s at defaults
megaPushed = mode = push ∨ (mode = hybrid ∧ F_max < T)
B          = megaPushed ? F_max · cacheFrac : 0                 // burst writes from one mega-post
spare      = Wcap − W
if megaPost ∧ B > 0:
   FIFO (lane off):     normalLagP99 = max(baseLagP99, B / Wcap)              // everyone queues behind the burst
                        megaDelivered = B / Wcap                              // the burst gets all workers first
                        backlogClears = spare > 0 ? B / spare : LAG_CEIL_S
   Separate lane (on):  normalLagP99 = baseLagP99                             // normal lane has priority
                        megaDelivered = spare > 0 ? B / spare : LAG_CEIL_S    // celebrity only gets spare capacity
else if !megaPushed (pull, or hybrid with T ≤ F_max):
   normalLagP99 = baseLagP99;  megaDelivered = 0                              // label '0 s (merged at read)'
else (toggle off, account would be pushed):
   normalLagP99 = baseLagP99;  megaDelivered = same formula as above          // label suffix '(if it posted)'
all lags clamp to LAG_CEIL_S and display as `>1 h`; Wcap = 0 → every lag is `>1 h`.
```
Lady Gaga check: push, F_max 100M, a 0.4 → B = 40M, W = 400k, Wcap = 640k. FIFO: normal lag 62.5 s, mega delivered 62.5 s, backlog clears at 167 s. Lane: normal ≈ 1.2 s, mega 167 s.

**4. Read path: fan-in, store load, p99**
```
kSrc      = push ? 0 : pull ? min(m, mergeCap) : min(mergeCap, m · s)          // pulled sources per read
coverage  = pull ∧ m > mergeCap ? mergeCap / m : hybrid ∧ m·s > mergeCap ? (1 − s) + s · mergeCap / (m·s) : 1
cEff      = mode = pull ? 0 : (timelinesDown ? 1 : c)                          // reads that must rebuild a timeline
rebuildK  = min(m, mergeCap)
hydrate   = entry = IDs ? PAGE : 0
L         = R · (kSrc + hydrate) + R · cEff · rebuildK                          // post-store item reads/s
ρs        = L / S
μs        = MU_STORE_MS / (1 − min(ρs, RHO_CAP))
timelineMs= mode = pull ? 0 : fanInP99(1, MU_CACHE_MS)                          // 2.3 ms
warmMs    = max(timelineMs, fanInP99(kSrc, μs))                                 // timeline fetch ∥ celebrity pulls
coldMs    = fanInP99(rebuildK, μs)
gatherMs  = cEff ≥ 0.01 ? max(warmMs, coldMs) : warmMs                          // ≥1% cold reads own the p99
rankMs    = rankerUp ? C · RANK_US / 1000 / RANK_PAR : 0                        // ranker down: reverse-chron fallback
hydrateMs = fanInP99(hydrate, μs)
readP99   = min(READ_CEIL_MS, FEED_OVERHEAD_MS + gatherMs + rankMs + hydrateMs) // sum of stage p99s: conservative
label     = ρs ≥ RHO_CAP ? '>1 s (saturated)' : `${readP99} ms`
```
Defaults (hybrid): `kSrc = 16.1`, `L = 200k × 36.1 + 200k × 0.005 × 200 ≈ 7.4M`, `ρs = 0.37`, `μs = 3.2 ms`, warm ≈ 23.5 ms, hydrate ≈ 24.2 ms, rank 2.5 ms → **≈ 52 ms**. Push: ≈ 26 ms. Push + Hydrated: ≈ 7 ms. Pull with m 200: `L = 44M`, `ρs = 2.2` → `>1 s (saturated)`.

Dependency failures:
- `posts` down: pull/hybrid gather fails; IDs-only hydration fails → reads **unavailable** unless entry = Hydrated and mode = push (then the feed still renders from cache, event).
- `graph` down: fan-out stalls (treat as `Wcap = 0`); pull reads unavailable; hybrid serves cached timelines **without celebrity posts** (degraded, event).
- `timelines` down: fan-out writes fail (dropped); push/hybrid reads rebuild (`cEff = 1`).
- `ranker` down: reverse-chronological fallback (`rankMs = 0`), event about quality.
- `workers` down: `Wcap = 0`.

**5. Timeline-cache memory**
```
timelinesCached = mode = pull ? 0 : U · cacheFrac
entryB          = entry = IDs ? ID_ENTRY_B : HYDRATED_ENTRY_B
memTB           = min(MEM_CEIL_TB, timelinesCached · K · entryB · REPLICAS / 1e12)
memCostMo       = memTB · 1000 · RAM_USD_GB_MO
```
Defaults: `200M × 800 × 64 B × 3 = 30.7 TB` ≈ $307k/month. Hydrated: ≈ 511 TB ≈ $5.1M/month. Active-only off: × 2.5.

**6. Deleted-post exposure**
```
exposure = entry = Hydrated ∧ mode ≠ pull ? normalLagP99 (time to re-fan-out the delete/edit) : 0
label    = exposure = 0 ? '0 s (checked at hydration)' : `${exposure} s`
```

**7. Hot author key (event only)**
```
hotKeyQps = (megaPost ∨ hybrid) ∧ !megaPushed ? R · min(1, F_max / U) : 0      // reads of the mega-account's author timeline
```
Defaults: `200k × 0.2 = 40k/s` on one key → event pointing to M03 (L1 cache) and M01 (replicate/split the hot key).

**Finite-values guard:** every displayed number passes `finite(x, fallback)`; times clamp to `LAG_CEIL_S` (`>1 h`), latency to `READ_CEIL_MS` (`>5 s`), memory to `MEM_CEIL_TB` (`>100 PB`); `α1 ≥ 0.05`, `xm > 0`, `Wcap = 0` and `spare ≤ 0` are explicit branches; utilisations display clamped to [0, 999] %.

### 2.6 Metrics row (`CanvasMetric[]`)

| Label | Value | Tone rule | Hint |
|---|---|---|---|
| Fan-out writes | `368k/s · 57% of workers` | ok ρf < 0.7, warn < 1, bad | posts/s × mean followers × (1 − celebrity share) × cached fraction |
| Fan-out lag p99 | `1.1 s` · `62.5 s` · `>1 h` | ok ≤ 5 s, warn ≤ 60 s, bad | Freshness SLO = consumer lag. 5 s was Twitter's target |
| Largest-account post | `0 s (merged at read)` · `62.5 s` · `167 s` | ok ≤ 5 s, warn ≤ 300 s, bad | Time until every cached follower timeline has the post |
| Timeline cache | `30.7 TB · $307k/mo` | ok < 50 TB, warn < 200 TB, bad | timelines × K × entry bytes × 3 replicas |
| Read fan-in | `1 + 16 pulled` · `200 of 1,000 (20%)` | ok ≤ 20, warn ≤ 100, bad; bad if coverage < 1 | Sources merged per read; coverage when the merge cap truncates |
| Post store | `37%` · `220% (saturated)` | ok < 70%, warn < 98%, bad | Item reads/s ÷ capacity: celebrity pulls + hydration + rebuilds |
| Read p99 | `52 ms` · `>1 s (saturated)` · `unavailable` | ok < 100, warn < 300, bad | Sum of stage p99s: gather ∥, rank, hydrate (conservative) |
| Deleted-post exposure | `0 s (checked at hydration)` · `62.5 s` | ok 0, warn ≤ 5 s, bad | Hydrated entries keep deleted text until a delete is fanned out |

### 2.7 `renderPanel`

Two Recharts `LineChart`s side by side (stacked on narrow screens):

1. **Threshold frontier:** x = celebrity threshold T on a log axis (1k → F_max, 25 log-spaced points), computed with the same pure model in hybrid mode. Left y = fan-out writes/s (sky). Right y = read p99 (ms, clamped to 1,000, rose). `ReferenceLine` at the current T (amber, dashed). In push/pull mode the chart still renders, titled "if you switched to hybrid".
2. **Burst drain:** x = seconds after the largest account posts (0 → `H = clamp(1.2 × backlogClears, 60, 3600)`, 60 points). Sky line = normal-post lag with FIFO: `max(0, B − spare·t) / Wcap`. Emerald line = normal-post lag with a separate lane: `baseLagP99`. Amber dashed `ReferenceLine` at y = 5 s (freshness SLO). If `spare ≤ 0`, plot `min(LAG_CEIL_S, (B + (W − Wcap)·t) / max(1, Wcap))` and title it "never drains". If no burst exists (hybrid with T ≤ F_max, or pull), compute it as if the account were pushed and title it "if this account were pushed".

### 2.8 Events (each failure explains why)

- `Push: the largest account's post is {B} timeline writes. In one FIFO queue every later post waits {B/Wcap}s behind it; the backlog clears after {backlogClears}s.`
- `Separate lane: normal posts stay at {baseLag}s, but the celebrity post only gets spare capacity ({spare}/s) and takes {megaDelivered}s to reach everyone.`
- `Hybrid with T={T}: {celebAccounts} accounts above the threshold hold {s}% of follower edges. Their posts are merged at read time, so a mega-post adds no fan-out work.`
- `Fan-out needs {W} writes/s but {workers} workers sustain {Wcap}/s. The backlog grows by {W−Wcap} writes/s; feed freshness is lost until load drops or workers are added.`
- `Pull: every read merges {kSrc} sources. Post-store load is {L} item reads/s against {S} ({ρs}%), and each read waits for the slowest of {kSrc} calls.`
- `Merge cap {mergeCap} < {m} follows: the feed silently drops {1−coverage}% of followed accounts. Capping fan-in bounds latency by giving up completeness.`
- `Threshold T={T} is low: readers pull {kSrc} celebrity sources per read, pushing the post store to {ρs}% and read p99 to {readP99}. Raise T or cap celebrity follows per reader.`
- `Hydrated entries: {memTB} TB of RAM ({multiplier}× IDs only). An edit or delete must be fanned out again, so deleted text stays visible for {exposure}s.`
- `Caching all {U} users instead of the {a}% who are active costs {extraTB} TB for timelines nobody reads. Active-only caching rebuilds a returning user's timeline on demand.`
- `Cold reads are {c}% of traffic (≥1%), so read p99 is the rebuild path: a merge of {rebuildK} followees at {coldMs} ms.`
- `Timeline cache down: every read rebuilds by merging {rebuildK} followees ({L} item reads/s). This is the pull cost model at full read rate. Warm-up mechanics (coalescing, leases) are in M03.`
- `Fan-out writes to the timeline cache are failing; timelines will be missing posts from this window even after the cache recovers. Replay the queue from its retention point.`
- `Social graph down: fan-out has no follower lists and stalls; hybrid feeds render from cached timelines without celebrity posts.`
- `Post store down: IDs-only timelines cannot be hydrated, so reads fail. Hydrated push timelines still render, which is the one availability argument for hydration.`
- `Ranker down: falling back to reverse-chronological order. Reads get {rankMs} ms faster; relevance drops.`
- `Hot key: {hotKeyQps} reads/s hit the largest account's author timeline. Serve it from a per-host L1 cache (M03) or replicate the key (M01).`

### 2.9 Failure presets (buttons above the canvas)

Each preset sets canvas state + chapter params and resets everything else to defaults.

| Preset | Named after | Settings | What the user sees |
|---|---|---|---|
| **"Lady Gaga tweets (2012)"** | Twitter's 31M-follower fan-outs taking up to 5 minutes | Push, largest account posts on, F_max 100M, lane off, workers 64 | 40M-write burst; normal-post lag 62.5 s (bad), backlog clears at 167 s. Turn on the lane: normal lag back to ≈ 1.2 s, celebrity takes 167 s. Switch to Hybrid (T 1M): 0 s, and a 40k/s hot-key event appears instead. |
| **"Just query at read time"** | Interview trap: pure fan-out-on-read at consumer scale | Pull, m 200, R 200k, merge cap 200 | Post store 220% → read p99 `>1 s (saturated)`. Drop merge cap to 50: store 70%, p99 ≈ 110 ms, but coverage 25%. The fix is hybrid, not a smaller cap. |
| **"Cold region failover"** | Failing over to a region whose timeline cache is empty | Hybrid defaults, `timelines` failed | Every read rebuilds: `L ≈ 200k × (200 + 16 + 20) ≈ 47M` item reads/s → saturated, read p99 `>1 s`. Event points to M03 warm-up; the lesson is the size of the rebuild bill. |
| **"Hydrate everything"** | The RFC that caches full posts for every registered user | Push, entry Hydrated, cache active only off, largest account posts on, workers 256 (so the fleet keeps up with 1M writes/s at a = 1) | Memory ≈ 1,277 TB and ≈ $12.8M/month; deleted-post exposure ≈ 39 s (a delete queues behind the 100M-write burst: 100M / 2.56M/s). Switch to IDs only + active-only: 30.7 TB and 0 s exposure. |

Exploration tip (lede text, not a preset): in Hybrid, sweep T from 1k to 100M and watch the threshold frontier: writes fall as T drops, read p99 rises; the knee is where you should sit.

---

## 3. Cloud & Open-Source Deep Comparison (`<TradeoffMatrix />`)

Axis for this chapter: **building blocks of a feed**: the fan-out transport (how one post becomes N deliveries, how you see lag, how you isolate a celebrity's burst) and the timeline store (data shape, trimming and delete semantics, per-entry cost). Placement and per-partition limits (M01) and membership / time-to-capacity / item limits (M02) are not repeated.

Use `category` so the matrix filters into **Fan-out transport** and **Timeline store**.

### 3.1 Criteria

```ts
const criteria: TradeoffCriterion[] = [
  { key: 'role', label: 'Role in a feed' },
  { key: 'fanout', label: 'Fan-out / write primitive' },
  { key: 'lagSignal', label: 'Backlog / freshness signal', description: 'What you alert on for feed freshness' },
  { key: 'burstIsolation', label: 'Isolates a celebrity burst', kind: 'boolean', description: 'Built-in way to stop one producer delaying everyone' },
  { key: 'trimDelete', label: 'Trim & delete semantics' },
  { key: 'costQuirk', label: 'Cost / limit quirk' },
  { key: 'feedFit', label: 'Feed fit', kind: 'rating', description: '5 = natural fit for this role at consumer scale' },
  { key: 'opsBurden', label: 'Ops burden', kind: 'rating', higherIsBetter: false, description: '1 = fully managed' },
];
```

### 3.2 Options

| id | name | provider | category | role | fanout | lagSignal | burstIsolation | trimDelete | costQuirk | feedFit | opsBurden |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `sns-sqs` | SNS → SQS (fair queues) | aws | Fan-out transport | Post events → fan-out workers | SNS fans one message to subscribed queues; per-follower fan-out is still your workers' job | `ApproximateAgeOfOldestMessage` | true | n/a (queue) | Fair queues (Jul 2025): add `MessageGroupId` = author/tenant on a standard queue; quiet groups keep low dwell time | 4 | 1 |
| `ddb-timeline` | DynamoDB timeline table | aws | Timeline store | Durable timelines (pk user, sk time) | `BatchWriteItem` ≤ 25 items / 16 MB per call | n/a | false | TTL deletes are background and not immediate; filter expired items at read | Every fan-out write is billed: ≈ $0.625 per million WRU on-demand (1 KB) | 3 | 1 |
| `elasticache-valkey` | ElastiCache for Valkey (node-based / Serverless) | aws | Timeline store | Hot timeline cache (sorted sets / lists) | `ZADD` + `ZREMRANGEBYRANK` (or `LPUSH` + `LTRIM`) per write, pipelined | n/a | false | Trim on every write; delete = `ZREM` per timeline or read-time filter | Serverless bills GB-hours + ECPUs (100 MB minimum); for tens of TB of steady timelines node-based is usually far cheaper per GB | 5 | 2 |
| `event-hubs` | Event Hubs | azure | Fan-out transport | Post event stream → fan-out consumers | Partitioned log; consumers page through followers | Consumer lag = last enqueued sequence − checkpoint (you build the dashboard) | false | Time-based retention | Throughput/processing units per namespace; a celebrity's fan-out pages keyed by author land on one partition | 3 | 2 |
| `cosmos-changefeed` | Cosmos DB + change feed | azure | Timeline store | Post store whose change feed drives fan-out; also timeline container | Change feed processor / Functions trigger per write | Change feed estimator (lag per lease) | false | Latest-version mode emits no deletes: use a soft-delete flag + TTL, or all-versions-and-deletes mode (requires continuous backup) | Every fan-out write costs RUs; a 1 KB write ≈ 5+ RU depending on indexing | 3 | 1 |
| `azure-managed-redis` | Azure Managed Redis | azure | Timeline store | Hot timeline cache | Sorted sets / lists, same commands as Valkey | n/a | false | Same as Redis | Successor to Azure Cache for Redis (retirements 2027–2028); size by RAM per SKU | 5 | 2 |
| `pubsub` | Pub/Sub | gcp | Fan-out transport | Post events → fan-out subscribers | Topic → subscriptions; flow control per subscriber | `subscription/oldest_unacked_message_age` | false | Retention up to 7 days on subscriptions (indicative) | Ordering keys cap publish at 1 MBps per key, and a redelivery replays every later message for that key | 4 | 1 |
| `bigtable-timeline` | Bigtable timeline rows | gcp | Timeline store | Durable timelines: row = user, cells = post ids | Row mutations; batch `MutateRows` | n/a | false | GC policies (max versions / max age) apply asynchronously, so trimmed cells can still be returned: filter at read | Node-hours + storage; one user's row is one tablet (whale followee lists are M01) | 4 | 1 |
| `memorystore-valkey` | Memorystore for Valkey | gcp | Timeline store | Hot timeline cache | Sorted sets / lists | n/a | false | Same as Redis | Shard count fixed range; cluster mode chosen at creation | 5 | 2 |
| `kafka` | Apache Kafka | oss | Fan-out transport | Post log → fan-out consumer group (Twitter/LinkedIn style) | Consumers expand author → follower pages; re-publish pages keyed by follower shard | Consumer lag (`records-lag-max`, or Burrow) | false | Retention by time/size; compaction keeps latest per key | Keying fan-out pages by *author* serialises a celebrity's burst on one partition; key by follower shard | 4 | 4 |
| `redis-valkey` | Redis / Valkey (self-managed) | oss | Timeline store | Hot timeline cache | `ZADD`/`ZREMRANGEBYRANK`, Lua or pipeline per page of followers | n/a | false | Trim per write; sorted sets above 128 entries leave listpack encoding (~3× memory) | 800-entry timelines exceed `zset-max-listpack-entries 128`: either tune it, use lists, or pay the skiplist overhead | 5 | 3 |
| `scylla-cassandra` | ScyllaDB / Cassandra timeline tables | oss | Timeline store | Durable timelines (Bluesky uses ScyllaDB) | One partition per user, clustering by time desc | n/a | false | `DELETE`-based trimming creates tombstones; reads abort past `tombstone_failure_threshold` (Cassandra default 100,000). Prefer TTL + time-window compaction | Hardware + people; write-heavy fan-out suits LSM storage | 4 | 4 |

### 3.3 Notes (expandable per row; render all)

- **SNS → SQS:** SNS fans a post event out to queues (12.5M subscriptions per standard topic, indicative), but per-follower fan-out is still your worker's loop. SQS fair queues (July 2025) detect a message group with a disproportionate share of in-flight messages and favour quiet groups, so a celebrity's fan-out pages, tagged with the author as `MessageGroupId`, stop inflating dwell time for everyone else. They don't throttle or drop the noisy group, and on standard queues the group id doesn't impose ordering. SNS standard topics can pass group ids through.
- **DynamoDB timeline table:** Works as a durable timeline store (pk `user_id`, sk `ts#post_id`), but fan-out volume becomes the bill: at ~1M writes/s average, on-demand writes alone are ≈ $1.6M/month. TTL removes expired entries in the background, not on time, so reads must filter by `ts`. Use it for the durable copy of low-volume feeds or for author timelines, not as the push target at Twitter scale.
- **ElastiCache for Valkey:** The canonical timeline cache. Pipeline `ZADD` + `ZREMRANGEBYRANK` per page of followers. Serverless pricing (GB-hours + ECPUs, 100 MB minimum per cache) suits small or spiky caches; tens of TB of steady timelines are much cheaper on reserved nodes. Valkey 8 improved per-key memory efficiency; measure with `MEMORY USAGE` rather than trusting rules of thumb.
- **Event Hubs:** A partitioned log like Kafka. If fan-out pages are keyed by author, a celebrity's pages pile onto one partition and one consumer; key by follower shard instead. Consumer lag is not a single built-in number per consumer group; derive it from checkpoints vs each partition's last enqueued sequence number.
- **Cosmos DB + change feed:** The post container's change feed is a clean trigger for fan-out (no dual write from the post service). Gotcha for this chapter: latest-version mode doesn't emit deletes, so post deletes need a soft-delete flag (then TTL) to reach the fan-out path; all-versions-and-deletes mode exists but requires continuous backup. Every fan-out write costs RUs, which makes push expensive.
- **Azure Managed Redis:** Same data structures and trimming patterns as Valkey. Plan new builds on Managed Redis because Azure Cache for Redis tiers retire (Enterprise March 2027, Basic/Standard/Premium September 2028).
- **Pub/Sub:** Alert on `oldest_unacked_message_age` as the freshness SLO. Avoid ordering keys for fan-out: each key is capped at 1 MBps publish, push subscriptions allow one outstanding message per key, and redelivering one message redelivers every later message for that key. Per-follower ordering isn't needed because timelines sort by post id/time anyway.
- **Bigtable timeline rows:** Row = user, cell qualifier = reverse timestamp or post id, with a max-versions or max-age GC policy for trimming. GC is asynchronous, so trimmed or expired cells can still appear: always apply a read filter (limit cells per row, timestamp range). Row and tablet limits were covered in M01.
- **Apache Kafka:** The usual fan-out backbone (post log → consumers that expand follower lists in pages, Twitter's "4k destinations at a time"). Consumer lag is the freshness SLO. Queue internals are M05; the feed-specific trap is partition-key choice for fan-out pages.
- **Redis / Valkey (self-managed):** Sorted sets switch from compact listpack to skiplist+hash above 128 entries or 64-byte members by default, roughly tripling per-entry memory (third-party estimates: ≈ 29 B vs ≈ 136 B per element; measure). Twitter built custom list structures in its Redis fork for this reason. 800-entry timelines × hundreds of millions of users make encoding choice a seven-figure decision.
- **ScyllaDB / Cassandra:** One partition per user with clustering by time desc is a natural timeline. Trimming with `DELETE` creates tombstones that slow reads and eventually abort them; write timeline entries with a TTL and use time-window compaction so expiry drops whole SSTables. Bluesky's timelines live here and its lossy fan-out (see Reading Room) is about write fan-in to one user's partition.

Footnote: `Limits and prices checked Dec 2026 against vendor docs; indicative, verify against current docs. Ratings are the author's judgement.`

---

## 4. AI-Systems Angle (concise; render in the Cloud & AI tab)

- **Recommendation feeds are pull with a candidate budget.** "For You" style feeds generate candidates at read time from several sources (follow graph, embedding ANN retrieval over a vector index, trending), then rank a bounded set (on the order of a thousand candidates). The merge cap and ranking-candidate knobs in this simulator are exactly that budget: more candidates raise relevance and p99 together.
- **LLM rankers move cost to the read path.** Using transformer or LLM-based rankers (LinkedIn's 2026 feed update describes LLM-augmented generative recommenders) multiplies per-candidate cost by orders of magnitude, which pushes designs back toward precomputation: cache scored candidates per user, rank incrementally, or distil to a cheaper model for the online path.
- **Embedding refresh is fan-out on write.** When a user's or post's embedding changes, every precomputed artifact that depends on it (candidate caches, ANN index entries) must be updated: the same push-vs-pull decision, with re-indexing cost instead of timeline writes.
- **RAG retrieval fan-in has the same tail math.** Querying k shards of a vector index and merging top-k results is a pull merge: p99 ≈ `μ·(ln k + 4.6)`, so hedged requests (LinkedIn FollowFeed's broker sends duplicate requests to replicas) and shard-count limits matter just as much.
- **Agent activity feeds and notifications.** Multi-agent systems that publish events to many subscribers (agent → team dashboards) face the same celebrity problem when one orchestrator emits to thousands of watchers; read-time merge for high-fan-out publishers keeps the write path bounded.

---

## 5. Flawed Design Doc Exercise

### 5.1 The RFC (≈300 words; render with `DesignDocCritique`)

**Title:** RFC-142: Pulse, the home feed for Lumen · **Author:** Priya R. (Feed Platform) · **Status:** In review · **Date:** 2026-11-24 · **Reviewers:** Trust & Safety, SRE, Mobile

**Context**
Lumen has 180M registered creators and fans, with the largest creator at 60M followers. Today the home feed is a SQL query over followed accounts, and its p99 is above 2 s for heavy users. Pulse replaces it with precomputed timelines.

**Publishing**
When a post is created, the post service writes it to the posts database and emits an event. **[F1]** *Every new post is fanned out on write to all followers' timelines through a single shared queue, so the read path stays a single cache lookup for everyone.* Fan-out workers autoscale on CPU.

**Timeline storage**
Timelines live in a Redis cluster with three replicas per shard. **[F2]** *Each timeline stores the latest 800 fully rendered post objects, including text, media URLs and counts, for every registered user so the feed never touches the posts database.* Entries older than 800 are trimmed on write.

**Reading and pagination**
The feed service fetches the timeline, scores it with the engagement model and returns twenty items. **[F3]** *Clients page with `?page=N&size=20`, and each page request re-ranks the full timeline and returns items at offset N × 20.* Pull-to-refresh simply requests page 0 again.

**Safety**
Deleted posts are removed by a cleanup job. **[F4]** *Unfollows and blocks are applied by the fan-out service to new posts only; existing entries age out of the 800-item window naturally.* Muted words are filtered on the client.

**Rollout**
Dual-run old and new feeds for 5% of users and compare engagement, then ramp by region over three weeks. Rollback is a feature flag.

(Builder note: split the plain sentences into segments of similar length so the four flawed sentences don't stand out. Flaw segments are exactly the italic sentences above.)

### 5.2 Flaws and Staff-level review comments

| id | Location | Title | Severity | Category |
|---|---|---|---|---|
| F1 | Publishing, sentence 2 | Push for every account through one shared FIFO queue | critical | Fan-out strategy |
| F2 | Timeline storage, sentence 2 | Hydrated entries for every registered user | critical | Cache sizing |
| F3 | Reading and pagination, sentence 2 | Offset pagination over a re-ranked feed | major | Read path / API |
| F4 | Safety, sentence 2 | Unfollows and blocks don't touch existing entries | major | Trust & safety / propagation |

**F1 · Push for everyone through one queue (critical)**
*Comment:* A 60M-follower creator's post is 60M timeline writes. In a single shared queue every other creator's post waits behind that burst, so feed freshness for all users degrades to minutes whenever a top creator posts, which is exactly when engagement peaks. Autoscaling on CPU won't help: fan-out workers are I/O-bound on Redis writes, and new workers arrive after the burst has done its damage.
*Fix:* Hybrid fan-out: push for accounts below a follower threshold (chosen from the write-vs-read frontier, with hysteresis), pull-and-merge at read time for accounts above it. Isolate large fan-outs in their own lane or a fair queue keyed by author. Alert and scale on queue age (consumer lag), not CPU, and state a freshness SLO.

**F2 · Hydrated entries for every registered user (critical)**
*Comment:* 180M timelines × 800 × ~1 KB × 3 replicas is ≈ 430 TB of RAM, about 16× an id-only design, and most of it belongs to users who haven't opened the app in months. Hydrated copies also make every edit, like-count change and delete a re-fan-out to millions of timelines: a deleted post stays visible until that finishes, and counts are always stale. "Never touches the posts database" is bought with the largest line item in the budget.
*Fix:* Store `(post_id, author_id)` only (≈ 64 B per entry with structure overhead) and hydrate the 20 visible posts with a multiget from a post cache, which also enforces deletes and edits at read time. Cache timelines only for users active in the last N days; rebuild a returning user's timeline on demand by merging followees.

**F3 · Offset pagination over a re-ranked feed (major)**
*Comment:* Ranking runs again for every page while new posts arrive and scores change, so offset 40 of the second request is not offset 40 of the first: users see duplicates and silently miss posts. Re-scoring 800 items per page multiplies ranking cost by the number of pages scrolled, and deep offsets get slower.
*Fix:* Rank once per session and return an opaque cursor that encodes the ranked snapshot (or the last seen post id and score) with a short TTL. Use separate "new since cursor" requests for pull-to-refresh so new posts are prepended, not interleaved into pages already seen.

**F4 · Unfollows and blocks apply to new posts only (major)**
*Comment:* After a block, the blocked user's posts remain in the victim's feed until 800 newer posts push them out, which for a light user can be weeks. That's a Trust & Safety incident, not a freshness nit. The same pattern leaks posts from accounts a user unfollowed or that went private.
*Fix:* Enforce relationships at read time: filter candidates against the reader's block, mute and follow sets (cached, bloom-filtered) before ranking and hydration. Purge existing entries asynchronously as cleanup, not as the enforcement mechanism. Treat deletes the same way: a tombstone checked at hydration, with fan-out deletion only to reclaim space.

---

## 6. Interview Drills & Back-of-the-Envelope Calculator

### 6.1 Estimation exercise (`kind: 'estimate'`, id `mastery-04-news-feed-fanout-sizing`)

**Title:** Size the fan-out fleet and timeline cache for a hybrid feed.

**Givens**
- 400M monthly users; 50% were active in the last 30 days and get a cached timeline.
- Mean follows (= mean followers) 300.
- 8,000 posts/s average; peak is 3× average.
- Hybrid: accounts with ≥ 1M followers hold 15% of all follower edges and are pulled at read time.
- One fan-out worker sustains 8,000 timeline writes/s; run workers at ≤ 70% at peak.
- Timeline entry: 8 B post id + 8 B author id + 48 B structure overhead = 64 B. Hydrated entry: 1,000 B post + 64 B = 1,064 B. 800 entries per timeline, 3 replicas.
- The largest account has 120M followers.
- Decimal units (1 TB = 1e12 B).

**Inputs**

| id | Label | Unit | Answer | Tolerance | Hint |
|---|---|---|---|---|---|
| `peakWrites` | Peak fan-out writes/s (hybrid) | writes/s | 3060000 | 1.3 | 24k posts/s × 300 × 0.85 × 0.5 |
| `workers` | Fan-out workers at ≤ 70% utilisation | workers | 547 | 1.3 | peak writes / (8,000 × 0.7) |
| `ramIds` | Timeline cache RAM, IDs only | TB | 30.7 | 1.3 | 200M × 800 × 64 B × 3 |
| `ramHydrated` | Timeline cache RAM, hydrated | TB | 511 | 1.3 | Same with 1,064 B entries |
| `celebSeconds` | Seconds to push one post from the 120M account using only the 30% spare capacity | s | 46 | 1.5 | 60M active followers ÷ (547 × 8,000 × 0.3) |

**Step-by-step solution**
1. Peak posts: `8,000 × 3 = 24,000/s`. Pushed edges: `1 − 0.15 = 0.85`. Cached followers: `× 0.5`. Writes: `24,000 × 300 × 0.85 × 0.5 = 3,060,000/s`.
2. Workers: `3.06M / (8,000 × 0.7) = 546.4` → **547**.
3. Timelines cached: `400M × 0.5 = 200M`. RAM: `200M × 800 × 64 × 3 = 3.072e13 B ≈ 30.7 TB`.
4. Hydrated: `200M × 800 × 1,064 × 3 = 5.107e14 B ≈ 511 TB` (≈ 16.6× more).
5. Celebrity push: active followers `120M × 0.5 = 60M`. Spare at peak: `547 × 8,000 × 0.3 ≈ 1.31M/s`. Time: `60M / 1.31M ≈ 46 s`, and in a shared FIFO queue every other post waits behind it (`60M / 4.38M ≈ 14 s` even using the whole fleet).
6. Staff sanity check: (a) without the hybrid the 15% celebrity share adds `24k × 300 × 0.15 × 0.5 = 540k` writes/s and ~97 more workers, and those writes arrive in bursts rather than smoothly; (b) average fan-out is ≈ 1.02M writes/s, so a DynamoDB push target would cost ≈ `1.02M × 2.592e6 s / 1e6 × $0.625 ≈ $1.65M/month` in writes alone, which is why timelines live in RAM with a durable log to replay from; (c) 30.7 TB at ≈ $10/GB-month is ≈ $307k/month, versus ≈ $5.1M for hydrated; (d) at 24k posts/s a 5 s freshness SLO means the queue may never hold more than ≈ `5 × 4.38M ≈ 22M` writes, which a single pushed mega-post already exceeds.

### 6.2 Defend exercises (`kind: 'defend'`)

**D1 · `mastery-04-news-feed-celebrity-threshold` (staff)**
*Prompt:* "You chose hybrid fan-out. How do you pick the celebrity threshold, and what happens to an account that crosses it?"

| Criterion | Mid-level answer | Senior/Staff signal |
|---|---|---|
| Threshold choice | "1M followers, like Twitter." | Derived from the frontier: fan-out writes/s fall as T drops, read fan-in (1 + celebrity follows per reader) and post-store load rise. Picks the knee using follower skew and read rate, and caps celebrity follows merged per reader. |
| Transitions | — | Hysteresis (e.g. promote at T, demote at 0.5 T); on promotion stop pushing and let entries age out; on demotion backfill recent posts into followers' timelines lazily or rely on merge until the window fills. |
| Hot keys | — | A celebrity's author timeline becomes a hot read key (R × share of readers following); serve from per-host L1 / replicated cache (M03, M01). |
| Reverse case | — | Users who *follow* very many accounts stress the write side of one timeline partition; Bluesky probabilistically drops fan-out writes for them (lossy timelines) or pulls for them instead. |
| Alternatives to followers as the metric | — | Use expected *active* followers × post rate, not raw follower count; a 10M-follower dormant account is cheap. |

*Red flag:* "Pull for everyone above 10k followers" with no read-side cost estimate.

*Model answer:* I treat T as a knob on a frontier. Writes/s = posts/s × mean followers × (1 − celebrity edge share) × active fraction, and the read side is 1 + (celebrity follows per reader) parallel pulls plus hydration, whose p99 grows like ln k and whose store load is reads × k. I plot both against T using our follower distribution and choose the knee, usually where pulled sources per read stay in the low tens, and I cap celebrity merges per reader. The metric is active followers × post rate, not raw followers. Accounts move between modes with hysteresis; on promotion we stop pushing and their existing entries age out; on demotion the read merge covers them until pushed entries fill the window. Celebrity author timelines are hot keys, so they sit in a per-host L1 cache. I'd also check the reverse case: a user following 100k accounts makes their own timeline partition hot, which Bluesky handled by deliberately dropping a fraction of fan-out writes to that timeline.

**D2 · `mastery-04-news-feed-freshness-slo` (core)**
*Prompt:* "Feed freshness alarms fire every time a top creator posts. The fan-out workers are at 40% CPU. What's happening and what do you change?"

| Criterion | Mid-level answer | Senior/Staff signal |
|---|---|---|
| Diagnosis | "Add more workers / autoscale." | The burst of B writes sits ahead of everyone in a FIFO queue; workers are I/O-bound on cache writes so CPU is the wrong signal. Normal-post lag ≈ B / capacity while the burst drains. |
| Signal | — | Freshness SLO = queue age / consumer lag p99 (e.g. ≤ 5 s); scale and page on that. |
| Isolation | — | Separate lane or fair queue keyed by author (SQS fair queues, per-author priority), page large fan-outs into chunks, and accept that the celebrity's own delivery gets slower. |
| Structural fix | — | Hybrid: above the threshold, don't fan out at all; merge at read. |
| Data/Infra framing | — | It's a stream job: capacity planning in writes/s with headroom for the largest expected burst, replay from log retention after an outage, poison-message handling. |

**D3 · `mastery-04-news-feed-b2b-activity-feed` (core)**
*Prompt:* "Our B2B SaaS (2M users across 40k companies) wants an activity feed showing events from people and projects you follow. Design it."

| Criterion | Mid-level answer | Senior/Staff signal |
|---|---|---|
| Scope | "Kafka, Redis timelines and fan-out workers, like Twitter." | Estimates first: follows per user (tens), reads/s (low thousands), event rate; concludes pull in SQL is enough. |
| Query design | — | `events(actor_id, created_at DESC)` covering index, `WHERE actor_id = ANY($followed) ORDER BY created_at DESC LIMIT 20` with keyset pagination; tenant id in every key; read replica if needed. |
| Cost of push | — | Pushing means writing per follower and per-tenant storage growth for no latency win at this scale; precompute only for heavy readers if p99 demands it. |
| Permissions | — | Feed items must respect project ACLs at read time; precomputed timelines would leak access changes (same issue as blocks). |
| Exit criteria | — | Names the metrics that would trigger a move to push (p99 of the merge query, follows per user > ~500, read QPS) instead of building it now. |

*Red flag:* Building Twitter's architecture for a feed with 2M users.

---

## 7. Verified Reading Room

All URLs were verified by fetching them on 2026-12-02. None repeat earlier chapters' readings.

1. **Silberstein, Terrace, Cooper, Ramakrishnan, "Feeding Frenzy: Selectively Materializing Users' Event Feeds" (SIGMOD 2010, Yahoo! Research)**
   https://sns.cs.princeton.edu/assets/papers/2010-sigmod-silberstein.pdf (DOI 10.1145/1807167.1807257)
   *Takeaway:* Treats the feed as a view-materialisation problem and decides push vs pull per producer/consumer pair, comparing the producer's event rate with the consumer's query rate, with a tunable push threshold. That per-pair decision is the formal basis of the hybrid celebrity threshold: high-rate or high-fan-out producers are pulled at query time, the rest are materialised.

2. **Raffi Krikorian (Twitter), "Timelines at Scale" (QCon SF 2012, InfoQ)**
   https://www.infoq.com/presentations/Twitter-Timeline-Scalability/ (written summary: https://highscalability.com/the-architecture-twitter-uses-to-deal-with-150m-active-users/)
   *Takeaway:* Twitter fanned tweets into Redis home timelines (max 800 entries, 3 replicas, active users only) to serve ~300k timeline reads/s from memory, rebuilding inactive users' timelines on demand. It worked for the common case, but a 31M-follower account's tweet could take up to 5 minutes to fan out against a 5-second delivery target, which is why Twitter moved high-value accounts toward merging at read time.

3. **Jaz (Bluesky), "When Imperfect Systems are Good, Actually: Bluesky's Lossy Timelines" (Feb 2025)**
   https://jazco.dev/2025/02/19/imperfection/
   *Takeaway:* Bluesky fans out post references into per-user timeline partitions in ScyllaDB; users following hundreds of thousands of accounts turned their partitions into hot shards and made fan-out jobs take 5–10 minutes. Probabilistically dropping writes to those timelines (`loss_factor = min(2000 / follows, 1)`, follow counts cached in Redis) cut fan-out p99 by over 96% at a cost users following that many accounts can't notice.

4. **LinkedIn Engineering, "FollowFeed: LinkedIn's Feed Made Faster and Smarter" (Mar 2016)**
   https://www.linkedin.com/blog/engineering/feed/followfeed-linkedin-s-feed-made-faster-and-smarter (original URL https://engineering.linkedin.com/blog/2016/03/followfeed--linkedin-s-feed-made-faster-and-smarter redirects here)
   *Takeaway:* LinkedIn chose fan-out-on-read because push would have stored 62× more data and couldn't rank per query; a 720-partition timeline index with hedged requests to replicas made pull fast (feed p99 down 5×, half the servers). It worked because the pull path was purpose-built for fan-in and tail latency, which is the precondition the "just query at read time" preset violates.

5. **Meta Engineering, "Serving Facebook Multifeed: Efficiency, performance gains through redesign" (Mar 2015)**
   https://engineering.fb.com/2015/03/10/production-engineering/serving-facebook-multifeed-efficiency-performance-gains-through-redesign/
   *Takeaway:* News Feed's aggregators (CPU-heavy ranking) were co-located with leaves (memory-heavy indexes of recent actions), so a heavy request from a user with many friends could spike CPU and destabilise the leaf beside it. Disaggregating them into separately sized tiers (CPU:RAM 20:20 → 20:5) gave ~40% efficiency and ~10% lower latency, showing that read-time merge-and-rank needs its own scaling unit.

Supplementary (verified, optional links):
- AWS docs, "Amazon SQS fair queues" (2025): https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-fair-queues.html (noisy-neighbour isolation for celebrity fan-out pages).
- Google Cloud docs, "Order messages" (Pub/Sub): https://docs.cloud.google.com/pubsub/docs/ordering (1 MBps per ordering key; `oldest_unacked_message_age` for hot keys).

---

## 8. Builder notes and deliberate deviations

- Suggested tabs (`storageKey: 'mastery-04-news-feed'`): **Core & Simulator** · **Cloud & AI Map** · **Design Doc Critique** · **Interview Drills** · **Reading Room**.
- Critique `storageKey`: `mastery-04-news-feed-rfc142`.
- The follower model assumes every account posts at the same rate. Real celebrities post more, which raises push costs; state this in the canvas description.
- Read p99 sums stage p99s (gather, rank, hydrate). That overstates the true p99 and is deliberate: it's monotonic, bounded and easy to explain. The tooltip says "conservative".
- `fanInP99` uses the large-k approximation for the max of k exponentials; for k = 1 it gives `4.6 μ`, matching the single-call p99.
- The separate lane is modelled as strict priority for normal posts; real fair queues share capacity, which lands between the two chart lines.
- Pagination (F3) and blocks (F4) are not modelled in the simulator; they live in the RFC and drills. Deletes appear as the "Deleted-post exposure" metric.
- "My own post isn't in my feed" (read-your-writes, B1) is out of scope and only mentioned in one event if needed. Stampede/coalescing appear only as "(M03)" references.
- The matrix includes DynamoDB, Cosmos DB, Bigtable, Kafka and Redis again on a new axis (fan-out transport and timeline-store semantics), as allowed by the ROADMAP rule. ElastiCache, Azure Managed Redis and Memorystore were matrixed in M03 on the caching axis (invalidation, staleness, anti-stampede, cold start); here their rows cover only data shape, trimming, delete semantics and per-entry cost. Don't add M03's columns to these rows.
- The 1M-reads/s hot-key drill and cold-start upgrade drill belong to M03; this chapter's hot key appears only as an event.
