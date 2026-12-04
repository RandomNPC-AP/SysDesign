# Spec: M24 · Design a Global API Gateway & Rate Limiter

- **Slug / chapter id:** `mastery-24-api-gateway-rate-limiter` → `src/chapters/mastery/24-api-gateway-rate-limiter/` (`index.tsx`, `sim.ts`, `data.tsx`, `Simulator.tsx`).
- **Type:** Case Study → pressures `mastery-23-overload-control`. M23's shedding, breakers, adaptive concurrency, deadlines and burn-rate alerting are **given** here: when the limiter fails open and the backend saturates, the chapter says "M23's shedding takes over" and stops.
- **Synthesized sources:** Alex Xu SDI Vol 1 Ch 4 Design a Rate Limiter (token bucket, leaking bucket, fixed window, sliding log, sliding-window counter; Redis INCR/EXPIRE; race conditions and synchronization across limiter nodes; `X-Ratelimit-*` headers and 429) · Vitillo UDS Ch 28 Upstream Resiliency (rate limiting as a protection against a client, not the server; sliding-window approximation with two counters in a shared store; batching local counts to cut store load; limiter must not become a dependency that fails the request) · Ch 22 Control Planes and Data Planes (data plane must keep working with stale config when the control plane is down: static stability; control-plane changes are the riskiest deploys) · Google SRE Ch 19 Load Balancing at the Frontend (DNS and anycast/VIP: which region a client lands in is not under the limiter's control) · Ch 20 Load Balancing in the Datacenter (subsetting, lame-duck state, per-backend fairness: a gateway fleet sees a client's traffic unevenly). Chapter numbers are 1st/only editions (Vitillo 2nd ed); check section names against your copy.
- **3-Lens angle:** FAANG = a global rate-limit service at millions of RPS cannot make a remote call per request; gateways decide locally and a control loop aggregates counts every 100 ms–1 s (Databricks, Uber), so **overshoot is a stated SLO** (e.g. "≤ 5% over plan, enforced within 3 s"), not a bug. Data/Infra = usage metering for billing comes from durable gateway access logs and must reconcile with what the limiter allowed (fail-open admits and regional double allowance are billable traffic the limiter never counted). SaaS = per-plan limits in one Redis with fail-open; the algorithm hardly matters, the **noisy tenant** does: its hot key saturates the limiter shard it shares with everyone else, and requests of very different cost count as "1".
- **Overlap boundary (enforced):**
  - `ddia-06-replication`'s AI angle already said that region-local counters overshoot and that escrow (pre-allocated shares) fixes it. Here that is **one line of reference**; the new material is *how much* each placement overshoots under skew, partitions and spikes, and the cost (latency, store load, false rejections) of fixing it.
  - Load shedding, CoDel/LIFO, adaptive concurrency, breakers, deadlines, goodput and burn-rate alerts are `mastery-23-overload-control`. The backend here has a capacity and a utilisation number only; no queueing model, no shedding policy. The limiter protects *against a client*; M23 protects *the server*.
  - Fixed-delay multi-layer retries and retry storms are B2's RFC flaw; the AWS retries/jitter article is a used reading. Retries do not appear as a mechanic; 429 + `Retry-After` is one line.
  - Hot keys and shard skew in general are `mastery-01-partitioning` (shuffle-sharding reading used there). Here the hot key is specifically **the limiter's own counter key**, and the fixes are limiter-specific (cache the over-limit decision, local batching). Don't re-teach salting.
  - Redis lease/lock semantics are `mastery-10` / `mastery-15`. Atomic read-modify-write of counters (Lua, INCR) is one line.
  - Waiting rooms and on-sale admission are `mastery-10`. Push-provider quotas are `mastery-06`. Idempotency keys are used (M06, M10) and not re-derived.
  - Cloud matrices: not re-matrixed are WebSocket gateways (`mastery-08`), queue/booking primitives (`mastery-10`), CDN/edge caching (`mastery-11`), and admission/breaker/SLO products (`mastery-23`). This chapter matrixes **rate-limit and quota products** on a counting-scope / accuracy / failure-mode axis.
  - RFC flaws must not repeat any in the Continuity Ledger (mod-N, hot counter row, timestamp row key, async global index, fixed failure-detector timeout, node density, bootstraps, Merkle depth, TTL cliff, delete race, load-bearing cache, read-hot key, shared FIFO fan-out, hydrated timelines, offset pagination, unfollow filtering, `acks`/`minISR`, auto-commit, poison retry, short retention, pseudo-priority, shared provider quota, per-enqueue UUID dedup, quiet-hours wave, random worker ids, trusted clock rollback, id-as-causal-order, UUIDv4 clustered PK, hard-kill deploy, presence broadcast, ack-on-socket-write, CPU autoscale + least-conn, RC lost update, write skew, statement retry, long RR export, Redis lease lock, head-row convoy, hourly hold sweeper, non-idempotent POST retry, EC over 3 AZs, signed-URL cache key, `/*` purge, GeoDNS TTL, single PUT, whole-file spot tasks, non-idempotent segments, full ladder forever, timeout inversion, unbounded FIFO, shared thread pool, CPU/error paging, RYW, LWW, unfenced failover, retry storm). The four flaws below are: wall-clock-aligned fixed windows, a full plan limit per region, a fail-closed synchronous check against one cross-region Redis, and billing from limiter counters.
  - Readings must not be: GitHub 2018 post-incident, Cloudflare 2020 Byzantine, Dynamo, Discord trillions, AWS retries/jitter, or any source in the Continuity Ledger. The GitHub (2021) and Cloudflare (2017) posts used here are different articles from the excluded ones.
- **Primitives used:** `ArchitectureCanvas` (controlled mode, presets, Advanced drawer with three sub-groups, `renderPanel` with one Recharts chart + an algorithm scoreboard table), `TradeoffMatrix` (with `category`), `DesignDocCritique`, `ExerciseCard` (`estimate` + `mcq` + 3× `defend`).
- **Honesty rule:** Capacities, RTTs and constants are **indicative**. Facts marked *(verified Dec 2026)* were read from the source in this session; *(unverified)* facts come from memory and must be checked before the matrix ships. The UI footnote says "indicative; verify against current docs". The simulator is a 100 ms time-step fluid model of one hot tenant plus aggregate background tenants; it is not a discrete-event simulation.

---

## 1. The Mental Model (Executive Brief)

### Core problem
A rate limiter answers one question per request: **has this key used its allowance in the recent window?** On one machine that is a counter in memory. A global API gateway has hundreds of gateway processes in several regions, and a client's requests land wherever DNS, anycast and connection balancing put them (SRE Ch 19–20). Every design then trades four quantities against each other:

1. **Accuracy:** how far admitted traffic can exceed the plan (overshoot) or fall short of it (false rejections).
2. **Added latency:** whether each request waits for a remote counter, possibly in another region.
3. **Limiter load:** every request, *including the ones that will be rejected*, becomes store operations on the key's shard; the abusive tenant you are limiting is also your limiter's hottest key.
4. **Failure behaviour:** when the counter store, a region link or the config service fails, the limiter must **fail open** (admit unchecked, overshoot) or **fail closed** (reject, turning a limiter outage into an API outage).

The algorithm (fixed window, sliding log, sliding-window counter, token bucket/GCRA) decides the *shape* of what is admitted within one counter. The **placement** (one central store, a store per region, local decisions with async aggregation) decides how many counters exist, and that dominates every number above.

| Need | Naive design | Why it breaks at scale | What works |
|---|---|---|---|
| Enforce "1,000/min" | Fixed 60 s window on wall-clock minutes | 2× the limit in 2 s across a boundary; every tenant's window resets at :00 together | Sliding-window counter (two counters, weighted; Cloudflare measured ~0.003% wrong decisions) or token bucket / GCRA (one timestamp) |
| One global limit across regions | Central Redis checked synchronously by every gateway | Cross-region RTT on every request (≈ 75–160 ms indicative); one region's failure or a partition fails the limiter for all | Regional counters with allocated shares (escrow, B2), or local decisions + async aggregation with a stated overshoot SLO |
| Survive the limiter failing | `catch → 429` ("never exceed a plan") | A Redis blip becomes a full API outage for every tenant | Fail open by default with a **local backstop** limit; fail closed only for abuse/cost limits (OTP sends, signups, LLM spend) |
| Survive the abusive tenant | Check the store on every request | 50k req/s of rejected traffic is 50–150k ops/s on one shard; innocent tenants on that shard time out | Cache the "over limit until T" decision at the gateway (Cloudflare), local batching (Databricks), token bucket over sliding log (1 op, O(1) memory) |
| Change a plan limit | Admin UI writes config, pushed to all gateways at once | A typo is a global outage in seconds; a gateway that can't fetch config rejects everything | Validated config, staged regional rollout with automatic rollback, last-known-good on the data plane (static stability) |
| Bill for usage | Read the limiter's Redis counters at month end | Counters expire with their windows, miss fail-open admits, double up across regions | Durable gateway access logs → metering pipeline; reconcile with limiter decisions as a check, not as the source |

### Why naive solutions fail at scale
1. **"Pick the right algorithm and you're done."** The textbook comparison (Alex Xu Ch 4) is about one counter. Azure API Management's own docs say rate limits in a multi-region deployment are counted **separately per regional gateway**, while quotas are global *(verified Dec 2026)*; Cloud Armor enforces thresholds **independently in each region** and recommends rate limiting "for abuse mitigation… not strict quotas or licensing" *(verified Dec 2026)*; Cloudflare's rate limiting rules keep counters **per data center** *(verified Dec 2026)*. A sliding log per region still admits up to N× the plan.
2. **"A central Redis is simple and exact."** Databricks started with Envoy → a ratelimit service → one Redis, with fixed windows; tail latency was unacceptable (two extra hops, P99 network latency of 10–20 ms on one cloud), throughput stopped scaling and Redis was a single point of failure *(verified, Databricks 2025)*. Uber removed Redis-backed limiters from the request path and saw P99.5 fall from several hundred ms to tens of ms on key endpoints *(verified, Uber 2026)*.
3. **"Local limits are just L ÷ servers."** Only if traffic is spread evenly. The AWS Builders' Library notes connection balancing and DNS caching break that assumption *(verified)*. With a 60/30/10 regional split and an even L ÷ 3 per region, a tenant exactly at its limit is falsely rejected in its busiest region while its quieter regions waste allowance.
4. **"Async sync is approximate, so it's wrong."** It is approximate by design and the error is bounded by the sync interval: Uber's control loop recomputes a drop ratio `(actual − limit)/actual` every second and enforcement lags traffic by 2–3 s; Databricks reports counts every 100 ms and targets overshoot within a tolerance (5% in their example) *(both verified)*. A Staff answer states that bound as the SLO.
5. **"Fail closed is the safe choice."** Stripe's first rule: rate-limiting code must not break the API; catch exceptions everywhere so a bug or Redis outage lets requests through *(verified, Stripe 2017)*. Fail-closed is right only for limits whose overshoot costs more than an outage (fraud, SMS spend).
6. **"The limiter is cheap."** GitHub moved from Memcached to sharded, replicated Redis and hit two subtle bugs: a reset header that wobbled by a second because it mixed two clock reads, and clients rejected while headers said 5,000 remaining because the check read a stale replica while the increment hit a primary that had already expired the window *(verified, GitHub 2021)*.

### The 3 trade-offs interviewers actually probe
1. **Accuracy vs latency vs availability (placement).** *Mid-level:* "Put a Redis cluster in front with INCR and EXPIRE; it's atomic, so it's exact." *Senior/Staff:* places the counter by the cost of being wrong. Central = exact but a cross-region RTT and a global dependency per request; regional = fast and partition-tolerant but N× overshoot unless shares are allocated (escrow) and rebalanced; local + async aggregation = zero added latency and bounded overshoot `≈ (spike − limit) × enforcement lag`. States an overshoot SLO and sizes the sync interval from it.
2. **Fail-open vs fail-closed, per limit.** *Mid-level:* picks one globally. *Senior/Staff:* classifies limits: **protective** (backend capacity, fairness) fail open with a conservative local backstop because the backend has M23's shedding behind it; **contractual/abuse/cost** (OTP SMS, signups, password attempts, paid LLM tokens) fail closed or to a small local budget. Adds a limiter timeout far below the request deadline and treats limiter latency as part of the gateway's SLO.
3. **Count requests vs count cost (the noisy tenant).** *Mid-level:* "Give each plan N requests per minute." *Senior/Staff:* the noisy tenant hurts through cost (a 1 MB scan vs a 1 KB read; a 100k-token prompt vs a 100-token one), concurrency, and the limiter's own hot key, not through request count. Uses cost-weighted limits (Cloudflare complexity-based rules; APIM `llm-token-limit`), per-tenant concurrency limits beside rate limits (Stripe's concurrent-request limiter), caches over-limit decisions, and meters from logs.

---

## 2. Interactive Simulator Spec: "Global Limiter Lab"

Clients of one **hot tenant** (plan limit `L` req/s over a window `W`) plus aggregate **background tenants** send requests to gateways in three regions (us-east, eu-west, ap-northeast). Each gateway asks the **limiter** whether to admit; admitted requests go to a shared **backend**; a **control plane** pushes plan config to gateways; access logs flow to **metering**. The user chooses the algorithm, the placement of the counters, the traffic pattern and the failure mode, then fails the store, a region or the control plane, partitions eu/ap from us-east, or pushes a config change, and watches overshoot, false rejections, added latency, the limiter hot-shard load and blast radius.

Fixed model assumptions (stated in the canvas description): 10 gateways per region; within a region traffic is spread evenly over gateways; the hot tenant's key lives on one store shard; background tenants use 50% of their own limits and never exceed them; clicked failures and the partition take effect at **t = 40 s**; config changes happen at **t = 60 s**; run length 120 s.

### 2.1 Nodes

| id | label | kind | x | y | sublabel | failable |
|---|---|---|---|---|---|---|
| `clients` | Clients | client | 5 | 50 | `hot {λ}/s · others {B_bg}/s` | no |
| `gw-us` | Gateways us-east | lb | 27 | 20 | `+{lat_us} ms limiter · {adm_us}/s in` | yes |
| `gw-eu` | Gateways eu-west | lb | 27 | 50 | `+{lat_eu} ms limiter · {adm_eu}/s in` | yes |
| `gw-ap` | Gateways ap-northeast | lb | 27 | 80 | `+{lat_ap} ms limiter · {adm_ap}/s in` | yes |
| `store` | Limiter store | cache | 55 | 20 | central: `us-east · shard ρ {ρ}`; regional: `3 regional stores · ρ {ρ}`; local+sync: `aggregator · every {S} s` | yes |
| `cp` | Control plane | service | 55 | 72 | `config v{n} · {rollout}` | yes |
| `backend` | Backends | service | 82 | 50 | `{util}% of {C_b}/s` | no |
| `meter` | Usage metering | queue | 82 | 82 | `{logged}/s logged · {uncounted}/s unchecked` | no |

`height = 420`. Groups (decorative): `{ id: 'r-us', label: 'us-east', x: 16, y: 6, w: 52, h: 28 }`, `{ id: 'r-eu', label: 'eu-west', x: 16, y: 38, w: 22, h: 24 }`, `{ id: 'r-ap', label: 'ap-northeast', x: 16, y: 66, w: 22, h: 28 }`. No `capacityQps` (simulate sets health). Node health from simulate: `store` degraded at ρ ≥ 0.8, critical at ρ > 1; `backend` degraded at util ≥ 0.8, critical > 1 ("M23 shedding takes over"); a gateway region is `critical` while it is fail-closed rejecting innocent traffic or running a bad config.

### 2.2 Edges

| id | from → to | async | label |
|---|---|---|---|
| `e-c-us` / `e-c-eu` / `e-c-ap` | clients → gw-* | no | `{attempts_r}/s` |
| `e-us-s` / `e-eu-s` / `e-ap-s` | gw-* → store | no | central: `check +{RTT_r} ms`; regional: `local store`; local+sync: `report every {S} s` (async-looking label) |
| `e-us-b` / `e-eu-b` / `e-ap-b` | gw-* → backend | no | `{adm_r}/s admitted · {rej_r}/s 429` |
| `e-cp-us` / `e-cp-eu` / `e-cp-ap` | cp → gw-* | yes | `config v{n_r}` (amber while a change is propagating) |
| `e-b-m` | backend → meter | yes | `access logs` |

`controls.partition = { label: 'Partition eu & ap from us-east (t = 40 s)', severs: ['e-eu-s', 'e-ap-s', 'e-cp-eu', 'e-cp-ap'] }`. In Regional placement `e-eu-s`/`e-ap-s` stand for links to their *own* regional store and are not severed by the partition (simulate overrides); the partition then only freezes share rebalancing and config.

### 2.3 Controls (always visible: 5)

| # | Control | Type | Range / options | Default |
|---|---|---|---|---|
| 1 | Hot tenant offered load λ | built-in `qps` slider, unit `req/s` | 500 – 50,000, step 500 | 2,000 |
| 2 | Algorithm | SelectInput | `Fixed window` · `Sliding log` · `Sliding-window counter` · `Token bucket (GCRA)` | `Fixed window` |
| 3 | Placement | Segmented | `Central store (us-east)` · `Regional stores` · `Local + async sync` | `Central store (us-east)` |
| 4 | Traffic pattern | Segmented | `Steady` · `Boundary bursts` · `Spike ×10 (t = 30 s, 5 s)` | `Steady` |
| 5 | On limiter failure | Segmented | `Fail open` · `Fail closed` | `Fail open` |

Algorithm is disabled with `disabledText: 'drop ratio'` in `Local + async sync` (that mode uses Uber's drop-ratio control loop; see Step 6).

### 2.4 Advanced drawer (`<details>`, collapsed; three sub-groups)

**Limits & algorithm**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Plan limit L (req/s) | Slider | 200, 500, 1,000, 2,000, 5,000 | 1,000 | All |
| Window W (s) | Slider | 1, 10, 60 | 1 | Fixed, log, counter, worst-window metric |
| Token bucket burst (s of L) | Slider | 0.1, 1, 5, 10 | 1 | Token bucket |
| Regional allocation | Segmented | `Full L per region` · `L ÷ 3 static` · `Proportional (rebalance 10 s)` | `Full L per region` | Regional placement |
| Sync interval S (s) | Slider | 0.1, 1, 3 | 1 | Local + async sync |
| Local backstop (2 × fair share per gateway) | Toggle | | off | Local + async sync |
| Cache "over limit until window end" at gateway | Toggle | | off | Central, Regional |

**Fleet & store**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Region split (us/eu/ap) | Segmented | `60/30/10` · `34/33/33` · `90/5/5` | 60/30/10 | Arrivals |
| Other tenants B_bg (req/s) | Slider | 10k, 50k, 100k | 50k | Store and backend load |
| Backend capacity C_b (req/s) | Slider | 50k, 65k, 100k, 150k | 65k | Backend util |
| Store shards | Slider | 1, 4, 8, 16 | 8 | Background ops on the hot shard |
| Shard capacity (ops/s) | Slider | 50k, 100k, 200k | 100k | Hot-shard ρ |
| Limiter timeout (ms) | Slider | 20, 50, 100, 250, 1,000 | 250 | Cross-region checks |

**Control plane**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Config change at t = 60 s | Segmented | `None` · `Raise L ×2` · `Bad push (L × 0.01, all plans)` | `None` | Config timeline |
| Rollout | Segmented | `All regions at once` · `Staged + auto-rollback` | `All regions at once` | Config timeline |
| Gateway config cache | Segmented | `Keep last known good` · `Expire after 30 s` | `Keep last known good` | Control plane down |

Disabled states (`disabledText`): Burst `n/a` unless token bucket; Regional allocation `n/a` unless Regional; Sync interval and Local backstop `n/a` unless Local + async sync; Cache over-limit `n/a` in Local + async sync; Rollout `n/a` when Config change = None.

### 2.5 State rules and math (pure, deterministic, bounded)

`simulate = makeSimulate(params)` memoized on params; the run is a function of params + canvas state (qps, failed nodes, partition). No randomness. Every output passes `finite()`.

**Constants (indicative)**
```
DT        = 0.1     // s per step
T_SIM     = 120     // s → 1,200 steps
T_F       = 40      // s: clicked failures and partition take effect
T_CFG     = 60      // s: config change
PROP      = 2       // s: control plane → gateway propagation
G_R       = 10      // gateways per region (G = 30)
RTT       = { us: 1, eu: 75, ap: 160 }   // ms, gateway → us-east store (indicative; region-local = 1)
S0        = 0.5     // ms store service time
K_OPS     = { fixed: 1, log: 3, counter: 2, token: 2 }   // store ops per check (INCR / ZADD+ZREMRANGE+ZCARD / GET+INCR / Lua EVAL)
U_BG      = 0.5     // background tenants run at 50% of their own limits
STALE_TTL = 10      // s: local+sync keeps the last drop ratio this long without updates
CFG_TTL   = 30      // s: "Expire after 30 s" mode
REBAL     = 10      // s: proportional regional rebalance period
RB_THRESH = 0.2     // staged rollout: roll back if > 20% of the first region's traffic is rejected
RB_BAKE   = 10      // s: bake time before the next region / rollback decision
RHO_MAX   = 0.95    // latency clamp
RATE_MAX  = 1e7     // label ">10M/s (saturated)"
```

**Step 0: arrivals** (per step, per region r ∈ {us, eu, ap})
```
λ(t)    = Steady: λ0
          Spike: λ0 × (30 ≤ t < 35 ? 10 : 1)
          Boundary bursts: every 2W s the tenant sends λ0·2W requests, half in the step just before a window
                           boundary and half in the step just after it (mean rate λ0)
alive_r = gateway r not failed, or t < T_F
s_r(t)  = nominal split, renormalised over alive regions (a failed region's clients move to the others)
a_r     = λ(t)·DT·s_r(t)                  // hot-tenant attempts
b_r     = B_bg·DT·s_r(t)                  // background attempts
```

**Step 1: config timeline**
```
L_int(t) = L × (change == raise && t ≥ T_CFG ? 2 : 1)                  // intended limit (the ideal uses this)
cfgMult  = change == bad ? 0.01 : change == raise ? 2 : 1
arrival time of the change at region r:
  all-at-once: T_CFG + PROP for every region
  staged:      us at T_CFG + PROP; eu at +RB_BAKE + PROP; ap at +2·RB_BAKE + PROP,
               unless rollback: if the us rejection share of (a_us + b_us) over [T_CFG+PROP, T_CFG+PROP+RB_BAKE) > RB_THRESH,
               the change is reverted at us at T_CFG + PROP + RB_BAKE + PROP and never reaches eu/ap
cp down (failed node) or region partitioned (eu/ap) from T_F: changes after T_F do not arrive there
L_eff_r(t) = L × (change arrived at r and not reverted ? cfgMult : 1)
bgAdmitFrac_r(t) = min(1, (L_eff_r/L) / U_BG)                           // bad push: 0.01/0.5 = 2%
configMissing_r(t) = cacheMode == expire && cp down && t ≥ T_F + CFG_TTL  // treated as a limiter failure for all tenants
```

**Step 2: store reachability and latency** (Central / Regional)
```
storeUp      = store not failed or t < T_F
reach_r      = Central: storeUp && !(partition && r ∈ {eu, ap} && t ≥ T_F) ; Regional: storeUp
sent_r       = hot checks that reach the store this step:
               cacheOverLimit && scope over limit last step ? min(a_r, G_R) : a_r      // one probe per gateway per step
hot shard load (ops/s):
  Central : ρ = (Σ_r sent_r·K/DT + (B_bg/shards)·K) / shardCap
  Regional: ρ_r = (sent_r·K/DT + (B_bg·s_r/shards)·K) / shardCap          // each region's own store
served   f  = ρ ≤ 1 ? 1 : 1/ρ                                            // the rest time out
lat_store   = S0 / (1 − min(ρ, RHO_MAX))                                 // ≤ 10 ms
lat_r       = Central: RTT_r + lat_store ; Regional: 1 + lat_store ; Local+sync: 0
timedOutFrac_r = !reach_r || configMissing_r ? 1 : lat_r > timeout ? 1 : 1 − f
background checks on the hot shard (1/shards of b_r) see timedOutFrac_r; other background checks see only reach/timeout/config
```

**Step 3: scope limits** (who owns which counter)
```
Central : one scope, limit L_eff (us config; regions on stale config use their own L_eff_r for their share)
Regional: scope per region with limit
            Full L:       L_eff_r
            L ÷ 3:        L_eff_r / 3
            Proportional: L_eff_r × share_r, share_r = region's share of hot attempts over the last REBAL s,
                          floored at 1%, recomputed every REBAL s; frozen while partitioned or store down
```

**Step 4: algorithm per scope** (`x` = answered attempts = `sent_r·(1 − timedOutFrac_r)` plus the cached-rejected remainder, which is rejected without a check; limit `Ls` req/s)
```
Fixed window  : k = floor(t/W); new k → c = 0 ; adm = min(x, max(0, Ls·W − c)) ; c += adm
Sliding log   : ring of the last W/DT steps' admits (≤ 600) ; used = Σ ring ; adm = min(x, max(0, Ls·W − used))
Sliding ctr   : elapsed = t − k·W ; est = prev·(1 − elapsed/W) + cur ; adm = min(x, max(0, Ls·W − est)) ; cur += adm
Token bucket  : tok = min(Bcap, tok + Ls·DT), Bcap = Ls·burst (initially full) ; adm = min(x, tok) ; tok −= adm
                (GCRA is the same admission rule stored as one theoretical arrival time)
rej = x − adm
```

**Step 5: failure handling** (timed-out or config-missing checks)
```
unchecked_r = a_r'·timedOutFrac_r     (a_r' = attempts that needed a check)
Fail open  : admitted without counting (limiter state unchanged) → uncounted += unchecked_r
Fail closed: rejected → for background tenants these are innocent rejections
```

**Step 6: Local + async sync** (replaces Steps 2–5; Uber-style drop ratio, Databricks-style batching)
```
every S seconds (if the aggregator is reachable from region r):
  λ̂ = Σ over reporting regions of hot attempts in the last S s ÷ S
  p  = λ̂ > 0 ? max(0, 1 − L_eff / λ̂) : 0         // drop_ratio = (actual − limit)/actual
  pushed to reporting regions; takes effect at the next step
region not reachable (store failed, or partitioned eu/ap): keeps its last p for STALE_TTL s,
  then p = 0 (Fail open) or p = 1 (Fail closed)
adm_r = a_r·(1 − p_r) ; local backstop on: adm_r = min(adm_r, 2·L_eff·DT·G_R/G)   // 2 × fair share per gateway
store ops: G·(1/S) report messages/s (one per gateway per interval, all keys batched)
```

**Step 7: ideal reference**
```
ideal_t = global sliding log over all hot attempts with limit L_int(t), window W, zero latency, no failures
compare per aligned bucket of length max(W, 1 s):
  overshoot  += max(0, A_k − I_k) ; falseRej += max(0, I_k − A_k)
worstWindow = max over t of (Σ admitted in (t − W, t]) ÷ (L_int·W)          // catches boundary bursts aligned buckets hide
```

**Step 8: backend and metering**
```
bgAdm   = Σ_r b_r·bgAdmitFrac_r − innocent fail-closed rejections
load    = (Σ adm_hot + bgAdm)/DT ; util = load / C_b                       // > 1: "M23 shedding takes over" (not modelled)
logged  = Σ adm_hot + bgAdm (metering source)
uncounted = fail-open admits (never seen by the limiter)
overPlan  = Σ max(0, A_k − I_k)      // billable beyond plan
blastRadius = Σ_r seconds region r ran with a bad config or config-missing
```

**Bounds at slider extremes.** Max per-step arrivals: boundary bursts at λ0 = 50k, W = 60 → `50,000·120/2 = 3M` per step (finite, below RATE_MAX after ÷ DT ×… label clamps at `>10M/s`). `ρ` finite because `shardCap ≥ 50k > 0`; `f = 1/ρ` only when `ρ > 1`; `lat_store ≤ S0/0.05 = 10 ms`. `λ̂ > 0` guard on the drop ratio. `L_eff ≥ 200 × 0.01 = 2 req/s`; `Ls·W ≥ 0.67`; proportional shares floored at 1%. Ring buffers fixed at 600 slots (W/DT ≤ 600). Division guards `max(den, 1e-9)`; percentages clamp to `[0, 9,999%]`, displayed `>9,999%`. One run ≈ 1,200 steps × 3 regions; the scoreboard (2.7) runs four algorithms → still well under 50k operations; memoize on params + canvas state.

### 2.6 Metrics row (`CanvasMetric[]`, 8)

| Label | Value | Tone |
|---|---|---|
| Hot tenant admitted | `{adm_avg}/s vs plan {L}/s · ideal {ideal_avg}/s` | neutral |
| Overshoot | `{overPct}% over plan · worst {W} s window {worst}× limit` | ok `≤ 5%` and worst ≤ 1.2×, warn `≤ 25%`, bad otherwise |
| False rejections | `{falsePct}% of allowed hot requests · innocent tenants {innocent}/s rejected` | ok `< 1%` and innocent 0, warn `< 10%`, bad otherwise |
| Limiter latency added | `us {lat_us} · eu {lat_eu} · ap {lat_ap} ms` (`timeout` when over) | ok `≤ 5 ms` worst, warn `≤ 50 ms`, bad otherwise |
| Limiter hot shard | `ρ {ρ} · {keyOps}/s ops on 1 key · {timedOut}% checks timed out` | ok `ρ < 0.8`, warn `≤ 1`, bad `> 1` |
| Backend | `{util}% of {C_b}/s` | ok `< 80%`, warn `≤ 100%`, bad `> 100%` |
| Metering | `{uncounted} requests admitted unchecked · {overPlan} over plan` | ok 0, warn otherwise |
| Config | `v{n} · blast radius {blast} region-s · {rolledBack ? 'rolled back at us' : ''}` | ok 0, bad > 0 |

Hints: "Overshoot = admitted above an ideal global sliding log, per aligned window"; "False rejection = rejected although the ideal limiter would have admitted"; "Worst window = most admitted in any W-second span ÷ L·W".

### 2.7 `renderPanel`
1. **Hot tenant over time** (line chart, x = 0–120 s, per-second points): offered (amber), admitted (sky), ideal (emerald dashed), limit `L_int` (zinc dashed), fail-open unchecked admits (rose area). Vertical markers at t = 30 (spike), 40 (failures) and 60 (config).
2. **Algorithm scoreboard** (small mono table): for the current placement and traffic, rerun the model with each of the four algorithms and show: worst-window ×, overshoot %, false-rejection %, store ops per check, state per key (`fixed: 1 counter`, `log: up to L·W timestamps`, `counter: 2 counters`, `token: 1 timestamp / 2 numbers`). In Local + async sync show one row "drop ratio (S = {S} s)".

### 2.8 Events (each failure explains why)
- Boundary burst: `Fixed window admitted {n} requests in {0.2} s across the boundary at t = {t} s: {worst}× the limit in one {W} s span, because each window starts at zero. A sliding-window counter weighs the previous window and admits {n2}.`
- Wall-clock reset: `Every tenant's fixed window resets on the same boundary: load arrives in a wave every {W} s.` (fixed + W ≥ 10)
- Cross-region latency: `Every ap-northeast request waits {lat_ap} ms for the us-east limiter before it is routed: the limiter costs more than most backends.`
- Timeout: `{region} checks take {lat} ms, over the {timeout} ms limiter timeout: every check there fails, and fail-{mode} decides.`
- Hot shard: `The hot tenant's {attempts}/s attempts cost {keyOps} store ops/s on one shard ({ρ}× its capacity): {timedOut}% of checks time out. Rejected requests still cost a check; the abuser you are limiting is the limiter's hottest key.`
- Innocent tenants: `{bgShard}/s of other tenants' checks share that shard; fail-closed rejected {innocent}/s of their traffic.`
- Fail-open overshoot: `Fail-open admitted {unchecked}/s unchecked: the tenant got {x}× its plan, and the limiter never counted it, so metering and the limiter now disagree by {uncounted} requests.`
- Backend: `Backend at {util}% of capacity. The limiter protects against one client; protecting the server is M23's job (shedding, adaptive limits).`
- Regional full L: `Each region enforced the full {L}/s: the tenant got {adm}/s across three regions ({x}× plan).`
- Regional static split: `us-east carries {s_us}% of the tenant's traffic but only a third of its limit: {fr}/s falsely rejected there while ap-northeast left {unused}/s unused.`
- Proportional: `Shares rebalanced to {sh_us}/{sh_eu}/{sh_ap}% every 10 s (escrow, as in ddia-06): admitted {adm}/s with no cross-region call.`
- Region failure: `ap-northeast failed at t = 40 s; its clients moved to the other regions. Static shares stranded {stranded}/s of allowance until the next rebalance.`
- Partition (central): `eu and ap lost the us-east store at t = 40 s: {40}% of all traffic now runs without a limiter (fail-open: {over}% over plan) or is rejected (fail-closed: {innocent}/s innocent tenants down).`
- Local sync lag: `The spike began at t = 30 s; the drop ratio reached gateways {lag} s later. {extra} requests were admitted above plan during the lag: overshoot ≈ (spike − limit) × lag.`
- Backstop: `The local backstop capped each gateway at twice its fair share, cutting the lag overshoot to {extra2}.`
- Stale: `{regions} have not heard from the aggregator for {STALE_TTL} s: they stopped dropping (fail-open). Their share is no longer enforced.`
- Config bad push (global): `A plan limit of {L·0.01}/s reached every gateway at t = 62 s: {rejPct}% of all traffic is rejected in every region. One bad config, three regions, {blast} region-seconds.`
- Config staged: `The bad limit reached us-east first; {rejPct}% rejections there exceeded the 20% rollback threshold, so it was reverted at t = {t} s and never reached eu or ap.`
- Control plane down, last known good: `The control plane is down; gateways keep serving with config v{n} (static stability). Only config changes are blocked.`
- Control plane down, expiring: `Gateway config expired at t = 70 s with the control plane down: every request is now a limiter failure ({mode}). A dead control plane took the data plane down.`

### 2.9 Failure presets (buttons above the canvas; each sets canvas state + params, resets all else)

| Preset (name) | Real incident / trap | Settings | What the user sees |
|---|---|---|---|
| **Fixed window at the boundary** | Interview trap; Figma's analysis of fixed windows (up to 2× the rate) | λ 1,000 · Boundary bursts · Fixed window · Central · W 1 s · fail open | The tenant averages exactly its limit, yet admits 1,000 just before and 1,000 just after each boundary: **worst window 2.0×**, overshoot per aligned window 0%. Scoreboard: sliding log 1.0×, sliding-window counter ~1.0× (est = previous count at elapsed 0), token bucket (burst 1 s) 1.1×. Also visible: ap pays ~161 ms per request for the central store. |
| **Abusive tenant melts the limiter shard** | Cloudflare/Stripe abuse traffic; GitHub's single-limiter dependency | λ 50,000 · Steady · Sliding log · Central · fail open · shards 8 · shard 100k | Hot shard: `50,000 × 3 + 6,250 × 3 ≈ 169k ops/s` → **ρ ≈ 1.7, ~41% of checks time out**; fail-open admits ~20.6k/s unchecked (≈ 21× plan); backend `50k + 21.6k ≈ 110%` of 65k. Switch to fail closed: the tenant is held, but ~2.6k/s of **other tenants on the same shard** are rejected. Fix: Cache over-limit decision → ρ ≈ 0.2, admitted 1,000/s; token bucket alone still leaves ρ ≈ 1.1. |
| **Partition: eu & ap lose the us-east limiter** | Central limiter as a cross-region dependency (Databricks' SPOF; Vitillo Ch 28) | λ 2,000 · Steady · Token bucket · Central · **Fail closed** · partition on | Before t = 40: admitted 1,000/s, eu +76 ms, ap +161 ms. After: eu and ap checks fail → **~20,000/s of innocent traffic rejected** (40% of all background) plus 800/s of the tenant: the limiter took two regions down. Fail open instead: 1,800/s admitted (80% over plan after t = 40). Regional + Proportional: 1,000/s, 1 ms, partition only freezes shares. Local + async sync: no latency, no innocent rejects; eu/ap fail open after 10 s stale (≈ 1,800/s). |
| **Bad limit pushed to every gateway at once** | Control-plane change as the riskiest deploy (Vitillo Ch 22) | λ 2,000 · Token bucket · Regional + Proportional · Config change `Bad push` · Rollout `All regions at once` | At t = 62 s every region enforces 1% of every plan: background admitted falls to 2% (~49,000/s innocent rejections) for 58 s; **blast radius ≈ 174 region-seconds**. Switch to `Staged + auto-rollback`: us-east rejects ~98% of its traffic, crosses the 20% threshold, reverts at t = 74 s; eu and ap never see it (≈ 12 region-seconds). Then click the control plane: `Keep last known good` changes nothing; `Expire after 30 s` turns every request into a limiter failure at t = 70 s. |

Reset (built-in) calls `onReset`. Presets show a one-line caption under the buttons. (Indicative numbers were computed by hand from the formulas; the builder must recompute them from `sim.ts` and update captions.)

---

## 3. Cloud & Open-Source Deep Comparison (`<TradeoffMatrix />`)

Axis: **rate-limit and quota enforcement**: algorithm, what a counter is scoped to (node, region, global), how accurate the vendor says it is, what happens when the limiter cannot decide, and the gotcha. Not re-matrixed: WebSocket gateways (M08), waiting rooms (M10), CDN caching (M11), admission/breaker/SLO tooling (M23: Envoy adaptive concurrency, APIM backend circuit breaker, Cloud Run concurrency). `category` values: `Managed gateway`, `Edge / WAF`, `Self-hosted`. Cloudflare is tagged `oss` (the matrix has no non-hyperscaler SaaS provider; the note says so).

### 3.1 Criteria

| key | label | kind | unit | higherIsBetter | description |
|---|---|---|---|---|---|
| `algorithm` | Algorithm | text | | | Token bucket, sliding window, fixed window, counter |
| `scope` | Counter scope | text | | | Per node / per region or PoP / global |
| `accuracy` | Accuracy (vendor's words) | text | | | Best effort, approximate, exact when synchronous |
| `failure` | When the limiter can't decide | text | | | Fail open / closed / configurable |
| `costAware` | Cost-weighted limits | boolean | | | Can count something other than 1 per request |
| `gotcha` | Gotcha | text | | | The operational trap |
| `ops` | Ops ease | rating | | true | 5 = nothing to run |

### 3.2 Options (values; `notes` in 3.3)

| id | name | provider | category | algorithm | scope | accuracy | failure | costAware | gotcha | ops |
|---|---|---|---|---|---|---|---|---|---|---|
| `apigw` | API Gateway throttling + usage plans | aws | Managed gateway | Token bucket (rate + burst) *(verified)* | Account per Region; stage/method; per API key via usage plans *(verified)* | "Best-effort… targets rather than guaranteed request ceilings" *(verified)* | Managed (n/a) | false | Account default 10,000 RPS / 5,000 burst shared by all APIs in a Region (2,500/1,250 in newer Regions) *(verified)*; usage-plan quotas are not a billing meter | 5 |
| `aws-waf` | AWS WAF rate-based rules | aws | Edge / WAF | Rolling count over an evaluation window *(unverified)* | Per web ACL, aggregated by key (IP, header, etc.) *(unverified)* | Approximate; detection lags by tens of seconds *(unverified)* | Managed | false | Built for abuse blocking, not plan quotas; minimum limits and windows are coarse *(unverified)* | 5 |
| `apim` | Azure API Management `rate-limit-by-key` / `quota-by-key` | azure | Managed gateway | Classic tiers: sliding window; v2 tiers: token bucket *(verified)* | Rate limits per regional gateway; quotas global per instance *(verified)* | "Never completely accurate" *(verified)* | Managed | true (`llm-token-limit`) *(verified)* | Multi-region: each region enforces the full rate limit; v2 counters sharing a key must use identical settings; by-key policies not in Consumption tier *(verified)* | 4 |
| `afd-waf` | Azure Front Door WAF rate limiting | azure | Edge / WAF | Fixed window (1 or 5 min) *(unverified)* | Per Front Door edge location / server *(unverified)* | Approximate; per-location counting *(unverified)* | Managed | false | A client spread over many edges can exceed the threshold several times over *(unverified)* | 5 |
| `cloud-armor` | Cloud Armor rate limiting (throttle / rate-based ban) | gcp | Edge / WAF | Threshold count per interval (10 s – 3,600 s) *(verified)* | Independently per region with backends *(verified)* | Approximate; "not… strict quotas or licensing" *(verified)* | Managed | false | Multi-region service can admit ~threshold per region; ban thresholds ≤ 10,000; deny codes 403/404/429/502 *(verified)* | 5 |
| `apigee` | Apigee SpikeArrest + Quota | gcp | Managed gateway | SpikeArrest: smoothing or effective count; Quota: counter *(verified)* | SpikeArrest per message processor (not coordinated); Quota synchronized *(verified)* | Quota exact only when synchronous; SpikeArrest counts in a non-replicated cache *(verified)* | Managed | true (LLMTokenQuota) *(verified)* | SpikeArrest is a smoother, not a quota; async Quota can slightly exceed the limit *(verified)* | 4 |
| `envoy` | Envoy local + global rate limit (Lyft `ratelimit`, RLQS) | oss | Self-hosted | Local token bucket + external gRPC service (Redis-backed reference) *(verified)* | Local per Envoy; global per RLS store; RLQS assigns quota buckets *(verified)* | Global exact-ish per check; local approximate *(verified design)* | `failure_mode_deny` false → allow and count `failure_mode_allowed` *(verified behaviour; default inferred)* | false | Recommended two-stage: local absorbs bursts, global refines *(verified)*; RLQS has no OSS server *(verified)* | 2 |
| `kong` | Kong Gateway rate limiting | oss | Self-hosted | Fixed windows (Advanced: sliding or fixed) *(verified)* | `local` per node · `cluster` in Kong DB · `redis` shared *(verified)* | `cluster`/`redis` accurate only with `sync_rate = 0` *(verified)* | Configurable fault tolerance *(unverified default)* | false | `local` drifts as nodes are added; `cluster` costs a DB read+write per request and is unsupported in hybrid/Konnect *(verified)* | 3 |
| `cloudflare` | Cloudflare rate limiting rules | oss | Edge / WAF | Counter per characteristic set over a period *(verified)* | Per data center (co-located DCs share) *(verified)* | No global counter; per-DC *(verified)* | Managed | true (complexity-based, Enterprise) *(verified)* | A client spread across DCs is counted separately; Workers subrequests may count twice *(verified)* | 5 |
| `redis-diy` | DIY Redis (Lua token bucket / GCRA, sliding-window counter) | oss | Self-hosted | Any; GCRA stores one timestamp *(verified via Let's Encrypt)* | Wherever you put it | Exact only with atomic scripts on the primary *(verified via GitHub)* | Yours to choose (Stripe: open) *(verified)* | true | Replica reads + primary expiry give wrong answers; hot keys; Redis becomes a request-path dependency *(verified via GitHub, Databricks)* | 2 |

### 3.3 Notes (expandable per row; render all)

- **API Gateway:** *(verified Dec 2026)* Token bucket over "rate and burst… against all APIs in your account, per Region"; throttles and quotas are **best-effort targets**. Evaluation order: per-client/per-method limits in a usage plan → per-method stage limits → account per Region → AWS Regional throttling. Account default **10,000 RPS with a 5,000-request bucket** (2,500 / 1,250 in Regions such as Milan, Jakarta, UAE, Zurich); the burst is set by AWS, not requestable. Interview use: a usage plan is a protective throttle; don't sell it as an exact contractual quota or a billing meter. Clients get `429 Too Many Requests`.
- **AWS WAF rate-based rules:** *(unverified)* Rolling count per aggregation key (source IP, forwarded IP, header, query, or custom keys) over a configurable evaluation window, with blocking lagging the breach by tens of seconds. Use for abuse at the edge in front of API Gateway/CloudFront/ALB, not for per-plan quotas.
- **Azure API Management:** *(verified Dec 2026)* Classic tiers use a **sliding window**, v2 tiers a **token bucket** whose initial size equals the call limit (`calls="6" renewal-period="60"` → burst 6, refill 0.1/s). "Because of the distributed nature of throttling architecture, rate limiting is never completely accurate." In multi-region deployments **each regional gateway has a separate counter** (and workspace gateways too), while `quota`/`quota-by-key` use **one global counter** per instance; quotas may briefly over-admit after compute restarts. `rate-limit-by-key`/`quota-by-key` are not in the Consumption tier. `llm-token-limit` limits tokens per minute for model backends. Gateway capacity throttling (service-level 429) is separate.
- **Azure Front Door WAF:** *(unverified)* Custom rate-limit rules with 1- or 5-minute fixed windows, counted per edge location, so a distributed client can exceed the threshold. Pair with APIM limits behind it for per-plan enforcement.
- **Cloud Armor:** *(verified Dec 2026)* Two actions: **throttle** (limit to the threshold for the interval) and **rate-based ban** (exceed action for the interval plus `ban_duration_sec`, optional `ban_threshold_count`). Keys: ALL, IP, XFF_IP, USER_IP, HTTP_HEADER, HTTP_COOKIE, HTTP_PATH, SNI, REGION_CODE, ASN, TLS JA3/JA4; up to three combined; values truncated to 128 bytes. Throttle threshold 1–1,000,000; ban threshold 1–10,000; intervals 10, 30, 60, 120 … 3,600 s. **Thresholds apply independently in each region**; limits are approximate; Google recommends it for abuse mitigation and availability, not strict quotas or licensing.
- **Apigee:** *(verified Dec 2026)* Quota: per app/developer over long periods, counts stored in Cassandra, synchronized across message processors; only **synchronous** Quota is accurate across regions; async sync can slightly exceed. SpikeArrest: short-period smoothing or "effective count", **not coordinated** across message processors, counts in a non-replicated best-effort Redis cache (lost on restart). Put SpikeArrest first in PreFlow, Quota after authentication. Both return 429.
- **Envoy:** *(verified Dec 2026)* Local rate limiting is a token bucket in each Envoy that "can absorb very large bursts" that would overwhelm a global service; global rate limiting calls an external gRPC service (the Go reference implementation is Redis-backed); the docs recommend using both. The HTTP filter's `failure_mode_deny = true` returns 500 on a rate-limit-service error; otherwise the request is allowed and counted as `failure_mode_allowed` (so the effective default is fail-open; the explicit default value is inferred, not stated on the page). Over-limit returns 429 and `x-envoy-ratelimited`; `Retry-After` is opt-in. RLQS (quota-based) assigns buckets to Envoys from periodic reports; there is no OSS server.
- **Kong:** *(verified Dec 2026)* `policy: local` (in-memory per node; least accurate, drifts as nodes are added unless a consistent-hashing LB is in front), `cluster` (Kong data store; a read and write per request; not in hybrid mode/Konnect), `redis` (shared; accurate). `cluster` and `redis` are accurate only with `sync_rate = 0` (synchronous); `0.1` = 10 syncs/s. Rate Limiting Advanced adds multiple limits with sliding or fixed windows and Redis Cluster/Sentinel. Fault-tolerance default *(unverified)*.
- **Cloudflare rate limiting rules:** *(verified Dec 2026)* "Each data center maintains its own counters"; only co-located data centers share. A counter per unique combination of characteristics; complexity-based rules (Enterprise) add a score from an origin response header (1–1,000,000) instead of 1. Contrast with Cloudflare's 2017 design (reading 2): per-PoP memcache counters, a sliding-window approximation, and a mitigation flag cached at the edge.
- **DIY Redis:** The common SaaS choice. Use a Lua script (or GCRA's single timestamp) so read-modify-write is atomic; read and write the **primary** for the decision (GitHub's stale-replica bug); keep reset times in the app's clock domain; fail open with a local backstop (Stripe); cache over-limit decisions to protect the shard. Let's Encrypt moved rate limits from MariaDB row counts to Redis + GCRA and cut MariaDB operations by 80% *(verified)*.

Footnote: `Indicative; verify against current vendor docs. "Verified Dec 2026" means read from the vendor's documentation on the spec date; (unverified) cells need a check before shipping.`

---

## 4. AI-Systems Angle (concise; render in the Cloud & AI tab)

- **Tokens, not requests.** LLM APIs are limited in requests per minute *and* tokens per minute; a 100k-token prompt costs a thousand times a short one. Count cost: APIM's `llm-token-limit` (tokens per minute, token bucket in v2 tiers) and Apigee's LLMTokenQuota exist for this *(verified)*; Cloudflare's complexity-based rules take the cost from a response header *(verified)*.
- **Cost is unknown until the response ends.** Output tokens are known only after generation. Admit on an estimate (prompt tokens + `max_tokens`), then debit the actual and let the balance go negative: the Databricks token bucket "remembers overage" by going negative for exactly this reason *(verified)*. Refund unused reservation on completion.
- **Fail-closed for spend, fail-open for capacity.** A per-tenant monthly LLM budget is a cost limit: if the limiter is down, fall back to a small local budget rather than unlimited spend. A per-GPU-pool concurrency limit is protective: fail open to M23's admission control.
- **Global quotas across inference regions.** Model capacity is usually provisioned per region (provisioned throughput units, reserved GPUs). Allocate a tenant's global TPM as regional shares and rebalance (the Proportional mode), instead of letting every region enforce the full quota (the APIM/Cloud Armor default behaviour above).
- **Agents multiply keys.** One user's agent run fans out into many tool and model calls. Limit at the run or user level as well as per call, and return `Retry-After` so the agent framework backs off instead of looping.
- **Metering for billing.** Token usage for invoices comes from the gateway/inference logs (prompt + completion tokens per request), reconciled daily against limiter decisions; never from the limiter's expiring counters (this chapter's billing flaw).

---

## 5. Flawed Design Doc Exercise

### 5.1 The RFC (≈300 words; render with `DesignDocCritique`, `storageKey: 'mastery-24-api-gateway-rate-limiter-rfc'`)

```ts
doc: {
  title: 'RFC-812: Plan-Based Rate Limiting for Public API v3',
  author: 'Priya Natarajan, API Platform',
  status: 'In review',
  date: '2026-11-30',
  reviewers: ['SRE', 'Billing', 'Security', 'Developer Experience'],
  sections: [
    { heading: 'Context', blocks: [{ type: 'p', content: [
      'Public API v3 launches in us-east, eu-west and ap-northeast in January with three plans: Free, Team and Enterprise. ',
      'Each plan has a per-minute request limit, and Enterprise contracts promise that limit as a committed capacity. ',
      'Last quarter one integration partner sent forty times its normal traffic for an hour and slowed the API for every customer.'
    ]}]},
    { heading: 'Enforcement', blocks: [{ type: 'p', content: [
      'Gateways authenticate the API key at the edge using signing keys cached for ten minutes. ',
      { text: 'Each key is counted in fixed 60-second windows that start on the wall-clock minute, which keeps counters easy to reason about. ', flawId: 'aligned-fixed-window' },
      { text: 'Every gateway checks and increments the counter synchronously in our Redis cluster in us-east, and if Redis errors or times out after two seconds we return 429 so no customer can exceed their plan. ', flawId: 'fail-closed-central' },
      'Rejected requests receive 429 with Retry-After and the remaining allowance in RateLimit headers.'
    ]}]},
    { heading: 'Regions', blocks: [{ type: 'p', content: [
      'Each region runs its own gateway fleet behind latency-based DNS. ',
      { text: 'To keep regions independent, each region enforces the full plan limit with its own regional counter, so a regional outage never affects limits elsewhere. ', flawId: 'regional-full-limit' },
      'Plan changes ship through the config service with a staged regional rollout, and gateways keep the last known good config.'
    ]}]},
    { heading: 'Billing', blocks: [{ type: 'p', content: [
      'Team and Enterprise customers are billed for requests above their included monthly volume. ',
      { text: 'At the end of each month, the billing job sums the per-minute counters of every key in the rate limiter Redis to produce usage. ', flawId: 'billing-from-counters' },
      'Customers can see their current usage on the dashboard, refreshed every five minutes.'
    ]}]}
  ]
}
```
(Word count ≈ 300. Plain sentences are deliberately **correct** and of similar length: edge auth with cached keys, 429 + Retry-After + RateLimit headers, staged config rollout with last known good, latency-based DNS, dashboard refresh. Clicking them counts as a miss.)

### 5.2 Flaws and Staff-level review comments

| id | severity | category | location | Flaw |
|---|---|---|---|---|
| `fail-closed-central` | critical | Placement & failure mode | Enforcement, sentence 3 | Synchronous check per request against one us-east Redis, 2 s timeout, fail closed: cross-region latency on every request, a global dependency, and a Redis blip or partition becomes a three-region API outage; the abusive partner's key is also the shard's hot key |
| `regional-full-limit` | major | Accuracy | Regions, sentence 2 | Three counters each allowing the full plan: a client spread across regions gets up to 3× its limit; the "committed capacity" is triple-provisioned or unenforced |
| `aligned-fixed-window` | major | Algorithm | Enforcement, sentence 2 | Fixed windows on the wall-clock minute: 2× the limit in seconds across each boundary, and every key resets at :00, so load arrives as a fleet-wide wave every minute |
| `billing-from-counters` | major | Metering | Billing, sentence 2 | Usage computed from limiter counters: they expire (TTL'd windows), miss requests admitted while the limiter failed, count per region, and include nothing durable to audit an invoice dispute |

**Comments (Staff reviewer; `fix` is the collapsible "Suggested fix"):**

1. **`fail-closed-central`:** "Every request in ap-northeast now waits roughly 160 ms (indicative) for a round trip to us-east before we even route it, and eu-west roughly 75 ms. Worse, Redis in us-east becomes a dependency of every API call in every region: a failover, a network partition or the partner's 40× burst landing on one shard (their key *is* the hot key, and rejected requests still cost a check) returns 429 to all customers. We'd convert a limiter problem into a full outage, which is exactly the incident this RFC is meant to prevent. A 2-second timeout also means a slow Redis adds up to 2 s to every request before failing." **Fix:** "Decide locally: each gateway enforces from in-memory state and reports counts to a regional aggregator every 100 ms–1 s; the aggregator computes per-key drop ratios or shares (Uber, Databricks). State the overshoot SLO (e.g. ≤ 5% over plan, enforced within 3 s). Limiter timeout ≤ 10–20 ms; fail **open** with a local backstop (2× fair share per gateway) for protective limits; fail closed only for abuse/cost limits (signup, OTP). Cache 'over limit until T' at the gateway so an abusive key stops hitting the store."
2. **`regional-full-limit`:** "Latency-based DNS doesn't pin a client to one region: a partner with workers in two continents, or a mobile SDK, spreads across all three. Each regional counter allows the full limit, so the effective limit is up to 3× the plan, and the partner from the Context section gets three allowances. For Enterprise, 'committed capacity' now means we must provision 3× or we can't honour it." **Fix:** "Allocate the plan limit as regional shares (escrow, as in B2) proportional to each key's recent traffic, rebalanced every 10–60 s, with a floor per region; on partition, freeze shares (bounded under-admission) rather than giving each region the full limit. Alternatively one global aggregator with async counts and a stated overshoot bound."
3. **`aligned-fixed-window`:** "A key limited to 1,000/min can send 1,000 at 12:00:59 and 1,000 at 12:01:00: 2,000 in two seconds, which is exactly the burst pattern that hurt us last quarter. And because every key's window starts on the same wall-clock second, any client that is throttled retries at :00, so the whole fleet sees a synchronized wave each minute." **Fix:** "Use a token bucket / GCRA (one timestamp per key; Let's Encrypt, API Gateway, APIM v2) with burst sized explicitly, or a sliding-window counter (two counters weighted by overlap; Cloudflare measured ~0.003% wrong decisions over 400M requests). If windows remain, offset each key's window by a hash of the key."
4. **`billing-from-counters`:** "Limiter counters are designed to be forgotten: per-minute keys expire, Redis can evict or fail over and lose recent increments, requests admitted while the limiter failed open never touched a counter, and per-region counters double-count nothing but also aggregate nothing. When a customer disputes an invoice we have no request-level record. The limiter answers 'may this request proceed', billing must answer 'what exactly did we serve'." **Fix:** "Meter from durable gateway access logs (key, plan, status, bytes/cost, region, request id) into a metering pipeline with idempotent aggregation by request id; produce daily usage per key, reconcile it against limiter decisions as a data-quality check (gap = fail-open admits + log loss), and bill from the metering store. Dashboard usage reads the same pipeline."

(Latency numbers are indicative; recompute in the review text if the RFC's regions change.)

---

## 6. Interview Drills & Back-of-the-Envelope Calculator

### 6.1 Estimation exercise (`kind: 'estimate'`, id `mastery-24-api-gateway-rate-limiter-limiter-sizing`, difficulty `core`)

**Prompt:** "A public API peaks at 2,000,000 req/s across three regions, served by 600 gateway processes. You are comparing a central Redis limiter (sliding-window counter: 2 store ops per check) with local decisions plus async reporting every 100 ms. One Redis shard handles about 100,000 ops/s (indicative); plan for 50% headroom. The largest tenant sends 8% of all traffic. A 1,000 req/s Enterprise tenant suddenly sends 10,000 req/s; with async reporting, enforcement reaches gateways 2 s later."

**Givens:** 2M req/s · 600 gateways · 2 ops/check · 100k ops/s per shard at 50% target · largest tenant 8% · reports every 100 ms · spike 10× on a 1,000 req/s plan · 2 s enforcement lag.

| Input id | Label | Unit | Answer | Tolerance | Hint |
|---|---|---|---|---|---|
| `ops` | Central store load | ops/s | 4000000 | 1.2 | Every request is a check, including the ones that get rejected. |
| `shards` | Shards at 50% utilisation | shards | 80 | 1.3 | Ops ÷ (100k × 0.5). |
| `hotKey` | Ops/s on the largest tenant's key | ops/s | 320000 | 1.3 | One key lives on one shard: 2M × 8% × 2. |
| `reports` | Report messages/s with async batching | msgs/s | 6000 | 1.3 | Gateways × reports per second; each message carries all keys. |
| `overshoot` | Requests admitted above plan during the lag | requests | 18000 | 1.3 | (offered − limit) × lag. |

**Solution (step-by-step check):**
1. Central load: `2,000,000 × 2 = ` **4M ops/s**.
2. Shards: `4,000,000 ÷ 50,000 = ` **80** shards, and that assumes keys spread evenly.
3. Hot key: `2,000,000 × 0.08 × 2 = ` **320,000 ops/s** on one shard: 3.2× a shard's capacity. Adding shards doesn't help; one key can't be split without changing the algorithm. Options: cache the over-limit decision at the gateway (once a key is over, only probes reach the store), give the whale a local or per-region allocation, or move to local + async.
4. Async reports: `600 × 10 = ` **6,000 msgs/s** fleet-wide, independent of request rate (Databricks groups descriptors by owner so each server gets at most one request per client per cycle).
5. Lag overshoot: `(10,000 − 1,000) × 2 = ` **18,000** requests above plan, i.e. 18 seconds' worth of the plan admitted in 2 s. A per-gateway local backstop at 2× fair share (`2 × 1,000 ÷ 600 ≈ 3.3/s` per gateway, about 2,000/s fleet-wide) cuts it to `(2,000 − 1,000) × 2 = 2,000`. That number (or a percentage of plan) is the overshoot SLO you state in the interview.

### 6.2 Defend exercises (`kind: 'defend'`; ids prefixed `mastery-24-api-gateway-rate-limiter-`; `minWords` 80)

**D1: `global-limiter-design` (difficulty `staff`), "Design a global rate limiter for 5M req/s in three regions."** Prompt: "Your company's API gateway serves 5M req/s from three regions. Product wants per-customer limits (per second and per day) that hold globally, enforcement added latency under 1 ms at p99, and no outage if the limiter fails. Design it and state what you give up." Rubric:
- *Placement:* "Local decisions in each gateway; counts reported to a regional/global aggregator every 100 ms–1 s; drop ratio or token grants pushed back (Uber GRL, Databricks)" / mid: "Redis cluster with Lua" / red flag: "a synchronous call to a global database per request".
- *Overshoot as SLO:* "Bound = (spike − limit) × enforcement lag; per-gateway backstop; states e.g. ≤ 5% over plan within 3 s".
- *Per-second vs per-day:* "Per-second limits local/approximate; per-day quotas from aggregated counts or metering, can be eventually consistent with a small grace".
- *Hot keys:* "Whale keys get pre-allocated regional shares; over-limit decisions cached; aggregator sharded by key with batching".
- *Failure:* "Aggregator down → keep last decision for a TTL, then fail open with backstop; region partition → frozen shares".
- *Config:* "Limits from a control plane with validation, staged rollout, last known good (static stability)".
Model answer: Envoy-style local token bucket per gateway as a backstop; per-key counts aggregated every 250 ms in each region and every 1 s globally; aggregator returns per-key drop ratios (`(actual − limit)/actual`) or share grants; overshoot SLO ≤ 5% steady-state, ≤ 2 s to enforce a 10× spike; whales get regional shares rebalanced every 30 s; config versioned, validated and rolled out region by region; aggregator outage → hold last ratio 10 s then fail open with backstop; usage for daily quotas and billing from access logs.

**D2: `saas-redis-limiter-outage` (difficulty `core`), "Redis went down and so did our API."** Prompt: "A 30-engineer SaaS enforces per-plan limits with a Lua token bucket in one ElastiCache Redis. Last night Redis failed over; for 90 s every API call returned 429, and the week before one customer's script at 30k req/s made the API slow for everyone even though it was being rate limited. What do you change?" Rubric:
- *Fail-open with backstop:* "Catch limiter errors and admit (Stripe); per-instance local limit as backstop; limiter timeout ~10 ms" / mid: "add a Redis replica" / red flag: "keep failing closed for fairness".
- *Classify limits:* "Protective limits fail open; abuse/cost limits (signup, password, SMS) fail closed or to a strict local budget".
- *Noisy tenant:* "Rejected requests still cost Redis ops on one shard: cache over-limit until reset; concurrency limit per tenant (Stripe's concurrent-request limiter); cost-weighted limits for expensive endpoints".
- *Isolation:* "Shed at the edge (WAF / Cloud Armor rule by key) before the app; M23 load shedding behind the limiter for the server's own protection".
- *Verify:* "Game-day a Redis failover; dashboards for limiter latency, timeout rate and fail-open admits".
Model answer: wrap the limiter call with a 10 ms timeout and fail open, with an in-process token bucket at 2× each instance's fair share; mark signup/OTP endpoints fail-closed; cache "over limit until T" per key in process memory so an abuser's rejected requests skip Redis; add a per-tenant concurrent-request limit for expensive endpoints and weight them by cost; alert on fail-open admits; test with a failover drill.

**D3: `metering-reconciliation` (difficulty `core`), "Finance says usage and limits disagree."** Prompt: "You bill API overage monthly. Finance found that for 4% of customers the invoice usage differs from the rate limiter's counts by more than 2%, and two Enterprise customers say they were throttled below their committed limit. Explain where both discrepancies come from and design metering you can defend in an audit." Rubric:
- *Sources of drift:* "Fail-open admits uncounted; regional counters (full limit per region → over-admits, static shares → false rejections); counter expiry/eviction; replica lag (GitHub)" / mid: "Redis lost data".
- *Source of truth:* "Durable access logs → metering pipeline, idempotent by request id; limiter is not a meter".
- *Reconciliation:* "Daily compare of admitted-per-key vs limiter decisions; alert on gap; publish the overshoot SLO in the contract".
- *Committed capacity:* "Throttled below limit = false rejection: static L ÷ N shares under skew, or a bad config push; fix with proportional shares and staged config".
- *Customer view:* "RateLimit headers and the usage dashboard read from the same pipeline".
Model answer: billing usage comes from gateway access logs streamed to a metering store, deduplicated by request id and aggregated per key per hour; the limiter's decisions are logged with the request so each 429 can be explained (which counter, which limit, which config version); a daily job reports the gap per key and the false-rejection rate per plan; Enterprise limits are enforced with proportional regional shares plus a 5% grace so committed capacity is never under-delivered.

### 6.3 Quick-check MCQ (`kind: 'mcq'`, id `mastery-24-api-gateway-rate-limiter-window-scope`, difficulty `warmup`)
**Prompt:** "A plan allows 1,000 requests per minute. It is enforced with fixed 60-second windows on the wall-clock minute, and each of three regions keeps its own counter with the full limit. Which statements are true?" Options:
- A client whose traffic lands in all three regions can get about 3,000 requests in one calendar minute. **(correct)** Explanation: three independent counters, each allowing 1,000.
- A client in a single region can get about 2,000 requests within two seconds. **(correct)** Explanation: 1,000 at :59 and 1,000 at :00; each window starts at zero.
- Switching every region to a sliding-window counter removes the 3× cross-region overshoot. (Wrong: the algorithm shapes admission within one counter; three counters still allow three limits.)
- A token bucket with a burst of 1,000 in each region caps the client at 1,000 per minute globally. (Wrong: each region's bucket refills and bursts independently; up to ~3× steady plus 3× burst.)

---

## 7. Verified Reading Room

URLs below were fetched in this session (Dec 2026) and loaded, unless marked. None is in the Continuity Ledger; GitHub's 2021 limiter post and Cloudflare's 2017 counting post are different articles from the excluded GitHub 2018 incident and Cloudflare 2020 Byzantine failure.

1. **Paul Tarjan (Stripe). "Scaling your API with rate limiters" (30 Mar 2017).** https://stripe.com/blog/rate-limiters *(loaded)*
   *Takeaway:* Stripe runs four limiters: a per-user request-rate token bucket in Redis, a concurrent-requests limiter (e.g. 20 in flight), a fleet-usage shedder that reserves capacity for critical methods (e.g. 20%), and a worker-utilisation shedder as last resort. It works because each limiter targets a different failure (bursty users, slow expensive endpoints, fleet overload) and because the code fails open, is dark-launched and has kill switches, so the limiter itself can never take the API down.
2. **Cloudflare. "How we built rate limiting capable of scaling to millions of domains" (7 Jun 2017).** https://blog.cloudflare.com/counting-things-a-lot-of-different-things/ *(loaded; author not shown on the fetched page)*
   *Takeaway:* The sliding-window approximation `rate = prev × (W − elapsed)/W + current` needs two counters and one INCR per request; over 400M requests from 270k sources only ~0.003% of decisions were wrong and none were false positives. It scales because counting is per PoP (anycast keeps a client on one PoP), increments are asynchronous, and once a source is over the limit a mitigation flag with a known end time is cached locally, so abusive traffic stops touching the counters.
3. **Robert Mosolgo (GitHub). "How we scaled the GitHub API with a sharded, replicated rate limiter in Redis" (5 Apr 2021).** https://github.blog/engineering/infrastructure/how-we-scaled-github-api-sharded-replicated-rate-limiter-redis/ *(301 → blog.github.com, loaded)*
   *Takeaway:* GitHub replaced per-datacenter Memcached (inconsistent routing, evictions resetting windows early) with client-sharded Redis, Lua scripts for atomic read-and-update, replicas for reads, and TTL expiry, rolled out behind a feature flag. Its two production bugs are the lesson: a reset header that wobbled by a second because it mixed two clock reads, and rejections while headers showed 5,000 remaining because the check read a stale replica while the increment hit a primary that had expired the window.
4. **David Hoa, Jiaying Wang, Suyog Soti, Victoria Peng, Gaurav Nanda (Databricks). "High Performance Ratelimiting at Databricks" (11 Sep 2025).** https://www.databricks.com/blog/high-performance-ratelimiting-databricks *(loaded)*
   *Takeaway:* The original Envoy → ratelimit service → single Redis with fixed windows added two network hops (P99 10–20 ms on one cloud), stopped scaling and was a SPOF. Moving counters in memory behind an autosharding router (Dicer), letting clients allow by default and report counts in batches (e.g. every 100 ms, at most one request per server per cycle), and switching to a token bucket that can go negative gave up to 10× better tail latency, with overshoot managed to a stated tolerance (5% in their example) via server-returned rejection rates and a client-side local limiter.
5. **Chien-Chih Liao, Rahul Gutal, Smit Sheth (Uber). "Uber's Rate Limiting System" (12 Feb 2026).** https://www.uber.com/en-GB/blog/ubers-rate-limiting-system/ *(loaded)*
   *Takeaway:* Uber's Global Rate Limiter lives in the service mesh: clients enforce locally and report counts, zone aggregators and regional controllers compute global usage every second and push back a drop ratio `(actual − limit)/actual`, and clients fail open if the control plane is unavailable. It now handles ~80M req/s across 1,100+ services; removing Redis from the request path cut P99.5 from several hundred ms to tens of ms on key endpoints, at the cost of 2–3 s enforcement lag, which Uber accepts as negligible for nearly all workloads.

Supplementary (loaded unless noted):
- AWS Builders' Library, "Fairness in multi-tenant systems" (2020): https://aws.amazon.com/builders-library/fairness-in-multi-tenant-systems/ (301 → builder.aws.com): quotas per account, chained token buckets, the three fleet-coordination options (divide by servers, consistent-hash to a tracker, async sharing), heavy-hitter detection; 429 vs 503.
- Nikrad Mahdi (Figma), "An alternative approach to rate limiting" (12 Apr 2017): https://www.figma.com/blog/an-alternative-approach-to-rate-limiting/ (fixed window allows up to 2× across a boundary; sliding log memory ~20 MB vs per-minute counters ~2.4 MB for 10k users at 500/day; token-bucket race without Lua).
- Samantha Frank (Let's Encrypt), "Scaling Our Rate Limits to Prepare for a Billion Active Certificates" (30 Jan 2025): https://letsencrypt.org/2025/01/30/scaling-rate-limits/ (MariaDB row counts → Redis + GCRA storing one theoretical arrival time; MariaDB operations −80%).
- Envoy "Global rate limiting" overview: https://www.envoyproxy.io/docs/envoy/latest/intro/arch_overview/other_features/global_rate_limiting · HTTP rate limit filter: https://www.envoyproxy.io/docs/envoy/latest/configuration/http/http_filters/rate_limit_filter

Vendor docs read for the matrix (loaded): API Gateway throttling https://docs.aws.amazon.com/apigateway/latest/developerguide/api-gateway-request-throttling.html · API Gateway quotas https://docs.aws.amazon.com/apigateway/latest/developerguide/limits.html · APIM advanced request throttling https://learn.microsoft.com/en-us/azure/api-management/api-management-sample-flexible-throttling · Cloud Armor rate limiting https://docs.cloud.google.com/armor/docs/rate-limiting-overview · Apigee Quota vs SpikeArrest https://docs.cloud.google.com/apigee/docs/api-platform/develop/comparing-quota-spike-arrest-and-concurrent-rate-limit-policies · Kong rate limiting https://developer.konghq.com/plugins/rate-limiting/ · Cloudflare rate limiting request rate https://developers.cloudflare.com/waf/rate-limiting-rules/request-rate/

Considered and not cited: Bronson et al. "Metastable Failures in Distributed Systems" (HotOS 2021), Netflix NFX302 slides, Uber "Cinnamon" load-shedder posts (all left free in the ledger by M23; they are about shedding, not rate limiting) · Uber "From static rate limiting to intelligent load management" (seen in search results, not read) · YouTube Doorman (not fetched).

---

## 8. Builder notes and deliberate deviations

- Folder `src/chapters/mastery/24-api-gateway-rate-limiter/`, registry entry `id: 'mastery-24-api-gateway-rate-limiter'`, `book: 'mastery'`, `number: 24`, title `Design a Global API Gateway & Rate Limiter`. Tabs (storageKey `mastery-24-api-gateway-rate-limiter-tabs`): Core & Simulator · Cloud & AI Map · Design Doc Critique · Interview Drills · Real-World Blogs.
- Core & Simulator tab: the "Need / naive / why it breaks / what works" table as a compact `<table>`, the three trade-offs as a short list, then Global Limiter Lab. Keep the brief under one screen.
- Copy the M23 / `ddia/06-replication` shape (`Simulator.tsx` with presets + Advanced `<details>` with three sub-headings). Built-in `qps` relabelled `Hot tenant offered` with unit `req/s`; node failure enabled for gateways, store and control plane only (`clients`, `backend`, `meter` have `failable: false`).
- Deliberate deviation 1: one hot tenant is simulated exactly; background tenants are an aggregate at 50% of their limits, used only for store load, backend load and innocent rejections.
- Deliberate deviation 2: Local + async sync uses a single fleet-wide drop ratio per sync interval (Uber's formula) rather than Databricks' per-descriptor token grants; the scoreboard shows one "drop ratio" row in that mode.
- Deliberate deviation 3: overshoot and false rejections are measured against an ideal global sliding log per aligned window of `max(W, 1 s)`, so a token bucket's legitimate burst appears as overshoot in its first window and boundary bursts appear only in the worst-window metric. Hints say so.
- Deliberate deviation 4: failures and the partition are step changes at t = 40 s for the rest of the run (no recovery), so before/after is visible in one chart.
- Deliberate deviation 5: Regional placement draws the three regional stores as one `store` node; failing it fails all three. The partition does not cut regional stores, only rebalancing and config.
- Deliberate deviation 6: RTTs (us-east ↔ eu-west 75 ms, ↔ ap-northeast 160 ms) and the 100k ops/s shard capacity are indicative and labelled so; store ops per check are rough costs, not Redis benchmarks.
- Matrix rows marked *(unverified)* (AWS WAF, Front Door WAF, Kong fault tolerance) must be verified or removed before shipping. The Envoy `failure_mode_deny` default is inferred from the `failure_mode_allowed` stat description; verify.
- All ids and storage keys prefixed `mastery-24-api-gateway-rate-limiter-`.

---

## Build deviations (recorded at build time)

- **Model validation (scratchpad, 1,200-step run in ~5-25 ms).** Boundary preset: fixed worst window 2.00x, sliding log 1.00x, sliding-window counter 1.00x, token bucket (burst 1 s) 1.10x; ap pays 160.5 ms, eu 75.5 ms. Abusive tenant (50k, sliding log, central, fail open): hot-shard rho 1.69, 41% of checks time out, ~20.4k/s admitted unchecked, backend 110%; fail closed holds the tenant but rejects ~2.5k/s of other tenants; token bucket alone leaves rho 1.13. Partition (token bucket, central, fail closed): 20,000/s of innocent traffic rejected after t = 40 s; fail open admits ~1,800/s (80% over plan); Regional + Proportional 1.5 ms and no innocent rejects. Bad push at once: 174 region-seconds, ~49,000/s rejected; staged + auto-rollback reverts at t = 74 s with 12 region-seconds. Expire-after-30-s with the control plane down: 150 region-seconds (config missing from t = 70 s).
- **Boundary preset overshoot is not 0%.** The spec says aligned-window overshoot is 0% for this preset, but with Step 7's ideal (a global sliding log over the same attempts) the ideal admits only L per window and nothing of the second half of each burst, so the fixed window reads 100% overshoot (admits 1,000/s vs ideal 500/s) as well as the 2.0x worst window. The worst-window and scoreboard figures match the spec; the 0% was not reproduced.
- **Cache over-limit decision.** Implemented as "over limit until the end of the current window W" (sticky flag per scope, probes of min(attempts, 10) per gateway-step while cached), for every algorithm. With it on, the abusive-tenant preset shows hot-shard rho ~0.35 (spec ~0.2) and ~2k/s still admitted unchecked, because the first step of each new window sends a full check round before the flag is set again. Token bucket + cache gives rho ~0.23, ~1,560/s admitted on average.
- **Hot-shard rho, ops and timeout share** are reported over the last 20 s window [80 s, 100 s) (per-second mean of the per-step rho), not the run peak.
- **Central limit with stale regions.** The central scope uses the traffic-weighted mean of each region's current L_eff, so a region still on the old config passes its own limit with its checks; the spec only said "regions on stale config use their own L_eff_r".
- **Local + async sync** takes the aggregator-reachable regions' attempts for lambda-hat, so a partitioned eu/ap are invisible to the aggregator. Stale regions go to p = 0 (fail open) or p = 1 (fail closed, hot tenant only; other tenants are not rejected). The backstop is the spec's per-region 2 * L_eff * DT * G_R / G per step, which also caps boundary bursts to a small share of L. Spike lag is the time until the drop ratio exceeds 0.5 after t = 30 s.
- **Rollback threshold** is computed over hot rejections plus background rejections at us-east in [62 s, 72 s), including background cuts caused by the bad limit.
- **Innocent-tenant rate** shown is the peak per-second rate of background rejections (bad config, fail-closed timeouts and expired config all count).
- **Scoreboard** reruns the model with each algorithm on the same canvas state (4 runs, memoized per run). "Sliding-window counter admits N" in the boundary event is that run's best adjacent-step pair.
- **Controls.** Dropdown for algorithm is replaced by a "drop ratio" text in Local + async sync (SelectInput has no disabled mode); other not-applicable controls are disabled with "n/a" or shown as text; stepped sliders use the spec's value lists. The built-in qps slider is 500-50,000, step 500.
- **Matrix and readings.** Cells marked (unverified) (AWS WAF, Azure Front Door WAF, Kong fault-tolerance default) and the inferred Envoy `failure_mode_deny` default were kept with their tags and still need verifying. All five required readings and the supplementary list render.
- **Not checked in a browser.** Type-check and production build pass; layout, chart rendering and interaction have not been viewed.