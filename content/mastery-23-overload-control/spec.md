# Spec: M23 · Observability & Overload Control

- **Slug / chapter id:** `mastery-23-overload-control` → `src/chapters/mastery/23-overload-control/` (`index.tsx`, `sim.ts`, `data.tsx`, `Simulator.tsx`).
- **Type:** Primitive → pressured by `mastery-24-api-gateway-rate-limiter` (M24 reuses this chapter's shedding, breaker and concurrency-limit mechanics as given and focuses on limiter algorithms and placement).
- **Synthesized sources:** Google SRE Ch 4 Service Level Objectives (SLIs, SLOs, error budgets) · Ch 6 Monitoring Distributed Systems (four golden signals; symptoms vs causes; pages must be actionable) · Ch 21 Handling Overload (per-request cost not QPS, criticality, client-side adaptive throttling, utilisation signals) · Ch 22 Addressing Cascading Failures (queue sizing, load shedding, deadlines and deadline propagation, "doing work for requests whose client has gone", slow startup, cold caches) · Nygard *Release It!* 2nd Ed Ch 4 Stability Antipatterns (blocked threads, cascading failures, unbounded result sets, integration points) and Ch 5 Stability Patterns (timeouts, circuit breaker, bulkheads, shed load, fail fast, governor) · Vitillo UDS Ch 27 Downstream Resiliency (timeouts, retries, breakers) · Ch 28 Upstream Resiliency (load shedding, load leveling, rate limiting, constant work) · Ch 31 Monitoring (metrics, SLOs, alerts, dashboards) · Ch 32 Observability (traces, logs, sampling). Chapter numbers are 1st/only editions (Vitillo 2nd ed); check section names against your copy.
- **3-Lens angle:** FAANG = metastable failures: the trigger (a slow dependency, a cache flush, a surge) ends but retries, stale queued work and cold caches keep the system down; the answer is shedding that keeps goodput flat, criticality-aware drops and client-side throttling. Data/Infra = pipelines cannot shed billing events, so they need bounded queues and backpressure all the way to the source; tail-based trace sampling keeps the traces that explain an incident. SaaS = one slow dependency exhausts the shared thread pool; timeouts shorter than the caller's, bulkheads per dependency, and SLO burn-rate pages instead of CPU thresholds.
- **Overlap boundary (enforced):**
  - Fixed-delay multi-layer retries, jitter and retry token buckets are B2's RFC flaw (`ddia-06-replication`) and the AWS Builders' Library retries/jitter article is a used reading. Here retries are a **given sustaining effect** inside the model (a "3 retries" vs "10% retry budget" switch); no RFC flaw is about retry delay or retry layering, and the budget mechanism is referenced in one line.
  - The reconnect storm and its 1-second metastable loop were shown and named in `mastery-08-chat-system` (connection admission, drain, resume tokens, Discord's semaphore). This chapter owns the theory (trigger vs sustaining effect, the two stable states, goodput vs throughput) and general request-level shedding; it does not re-teach gateways, drains or presence.
  - Cache stampede maths (`1 + λ·L`, single-flight, leases, XFetch) and cold-node warm-up are `mastery-03-caching`. Here a cold cache appears only as a **capacity loss that refills from successful requests** (the Slack 2-22-22 sustaining loop); no herd/coalescing content.
  - Queue backlogs in async pipelines (consumer lag, retention cliffs, "insurmountable backlogs" reading) are `mastery-05` / `mastery-06`. Here queues are in-process request queues in front of worker pools; pipeline backpressure is one lens line and one AI line (stream backpressure is `mastery-19`).
  - Building the metrics store (cardinality, compression, ingestion) is `mastery-14-metrics-tsdb`. Here observability is *practice*: RED/USE, golden signals, SLIs measured at the load balancer, multi-window burn-rate alerts, tail-based sampling.
  - Rate-limit algorithms (token bucket, sliding window), limiter placement, fail-open/closed and per-tenant quotas are `mastery-24`. Admission here is local: queue discipline, concurrency limits, breakers, criticality.
  - RFC flaws must not be any already in the Continuity Ledger (mod-N, hot counter row, timestamp row key, async global index, fixed failure-detector timeout, node density, bootstraps, Merkle depth, TTL cliff, delete race, load-bearing cache, read-hot key, shared FIFO fan-out, hydrated timelines, offset pagination, unfollow filtering, `acks`/`minISR`, auto-commit, poison retry, short retention, pseudo-priority, shared provider quota, per-enqueue UUID dedup, quiet-hours wave, random worker ids, trusted clock rollback, id-as-causal-order, UUIDv4 clustered PK, hard-kill deploy, presence broadcast, ack-on-socket-write, CPU autoscale + least-conn, RC lost update, write skew, statement retry, long RR export, Redis lease lock, head-row convoy, hourly hold sweeper, non-idempotent POST retry, EC over 3 AZs, signed-URL cache key, `/*` purge, GeoDNS TTL, single PUT, whole-file spot tasks, non-idempotent segments, full ladder forever, RYW, LWW, unfenced failover, retry storm). The four flaws below are timeout inversion without deadline propagation, an unbounded FIFO worker queue, CPU/error-threshold paging, and one shared pool for critical and non-critical dependencies.
  - Readings must not be: GitHub 2018, Cloudflare 2020 Byzantine, Dynamo, Discord trillions, AWS retries/jitter, or any source in the Continuity Ledger. Slack "Slack's Incident on 2-22-22" was reserved for M23 in the ledger and is used here.
- **Primitives used:** `ArchitectureCanvas` (controlled mode, presets, Advanced drawer, `renderPanel` with two Recharts charts and a RED/USE strip), `TradeoffMatrix` (with `category`), `DesignDocCritique`, `ExerciseCard` (`estimate` + `mcq` + 3× `defend`).
- **Honesty rule:** All capacities, latencies and constants are **indicative**. Facts marked *(verified Dec 2026)* were read from the source in this session; *(unverified)* facts come from memory and must be checked before the matrix ships. The UI footnote says "indicative; verify against current docs". The simulator is a 100 ms time-step fluid model of one service with a worker pool, a cache and one dependency; it is not a discrete-event simulation and its percentiles are approximations.

---

## 1. The Mental Model (Executive Brief)

### Core problem
Every service has a finite amount of **concurrency** (threads, connections, GPU slots, DB sessions) and every request **holds** some of it for its service time. Little's law ties them together: `in-flight = arrival rate × time held`. Overload happens in two ways, and the second is the one that takes companies down:

1. **More demand:** arrival rate rises past `capacity = concurrency ÷ hold time` (a surge, a retry wave, a lost zone).
2. **Longer holds:** demand is unchanged but each request holds its slot longer (a slow dependency, a cache flush that sends work to the database, GC). A 20× slower dependency is a 20× capacity cut, with CPU near idle.

Once demand exceeds capacity, a queue forms. Queued requests age; when they are older than the client's timeout the client leaves and **retries**, but the server still does the work for the abandoned copy. Throughput stays high while **goodput** (responses that arrive in time to be used) falls towards zero. If retries, stale queued work or a cache that only refills from successful requests keep offered load above capacity after the trigger ends, the system is in a **metastable failure**: a second stable state that only cutting load gets it out of.

Observability is how you see this before users report it: measure **symptoms at the edge** (RED: rate, errors, duration; SLI = good/valid at the load balancer), measure **resources** to explain them (USE: utilisation, saturation, errors per pool), page on **error-budget burn rate**, and keep the **traces** of slow and failed requests.

| Need | Naive design | Why it breaks at scale | What works |
|---|---|---|---|
| Survive a slow dependency | Default HTTP client timeout (30 s+), one shared thread pool | Every worker blocks on the slow call; capacity = `c ÷ (S + D)` collapses; healthy endpoints starve | Timeout below the caller's remaining deadline, bulkhead per dependency, breaker + fallback |
| Never reject a request | Unbounded FIFO queue in front of the pool | Queue time grows past the client timeout; the server spends all capacity on requests nobody is waiting for; retries refill the queue | Bounded queue, CoDel (drop when the queue has been standing) + adaptive LIFO, deadline propagation (drop expired before work) |
| Right concurrency limit | Fixed limit from last year's load test | Little's law: the right limit changes when latency changes; a limit sized for 30 ms admits a standing queue at 400 ms | Adaptive limit (gradient / Vegas / AIMD) from observed latency, with a floor; Uber Cinnamon, Envoy, Netflix concurrency-limits |
| Shed the right work | Drop randomly or by arrival order | Prefetch and health checks compete with checkout | Criticality on every request (critical / degraded / best-effort / bulk), shed lowest first, propagate criticality downstream |
| Know when to page | CPU > 80%, error rate > 1% for 1 min | CPU is idle while threads block on IO; 1-minute thresholds flap at low traffic and miss slow burns | SLI at the LB, multi-window multi-burn-rate alerts (14.4× over 1 h and 5 min, 6× over 6 h and 30 min, 1× over 3 d ticket) |
| Debug the incident | 1% head-sampled traces | The decision is made before the request is slow; 99% of the interesting traces are discarded | Tail-based sampling: keep all errors and slow traces plus a small random share, routed per trace id to one collector |

### Why naive solutions fail at scale
1. **"It's a capacity problem; autoscale."** A slow dependency cuts capacity with CPU near idle, so CPU-based autoscaling never fires, and adding pods adds more callers to the slow dependency. Netflix's services autoscale on CPU, and they shed low-priority traffic only once CPU reaches the target, so the autoscaler still gets its signal *(verified, InfoQ on Netflix 2024)*: shedding and scaling must cooperate, not compete.
2. **"Queues absorb bursts."** Short bursts, yes. A standing queue only adds latency: Facebook found "many of our worst incidents involved large numbers of requests sitting in queues awaiting processing" and moved to a CoDel variant plus adaptive LIFO *(verified via The Morning Paper summary of Maurer 2015)*.
3. **"When the trigger is gone, we recover."** Slack's 2-22-22 outage started when a Consul agent rollout flushed cache nodes at peak; a scatter query over every Vitess shard turned misses into superlinear DB load, queries timed out, and **timed-out queries could not refill the cache**. Pausing the rollout did not help; only throttling client boots (and raising the limit in small steps after the first raise overshot) did *(verified, Slack 2022)*. Huang et al. found 22 such failures across 11 organisations and at least 4 of 15 major AWS outages in a decade were metastable *(verified, OSDI 2022 abstract)*.
4. **"Fast failures are fine for the median."** Shedding 60% of traffic makes median latency look excellent because rejections are fast; keep rejected-request latency out of success-latency metrics *(verified, AWS Builders' Library)*.
5. **"A circuit breaker protects us."** A breaker counts failures; a dependency that is slow, not failing, produces no failures until a timeout turns slowness into errors. Breakers without timeouts never trip (Release It! pairs them for this reason).
6. **"Page on errors > 1% for a minute."** For a 99.9% SLO, a 1% error rate is a 10× burn: it pages on a 1-minute blip that used 0.02% of the month's budget, and stays silent on a 0.5% error rate that exhausts the budget in 6 days. Multi-window burn-rate rules fix both *(verified, SRE Workbook)*.

### The 3 trade-offs interviewers actually probe
1. **Queue vs reject (latency vs availability under overload).** *Mid-level:* "Put a queue in front so we never drop requests." *Senior/Staff:* a queue is only useful if its drain time is below the client's deadline; sizes it as `max queue ≈ capacity × (deadline − service time)`, drops requests that have been queued too long (CoDel) or whose deadline has passed (deadline propagation), serves newest first when a queue is standing (adaptive LIFO), and states the goal as **flat goodput beyond the knee**, not zero rejections.
2. **Static vs adaptive limits.** *Mid-level:* "Set max threads to 200 and a rate limit from the load test." *Senior/Staff:* the safe limit is `throughput × latency` and both move; adaptive concurrency (TCP-Vegas-like or gradient) lowers the limit when latency rises and protects the dependency, but it cannot tell "I am overloaded" from "my dependency is slow", so it needs a floor (Uber: CPU cores), reference-latency resets, and a breaker + fallback beside it. Knows Little's law by heart.
3. **What to alert on (symptoms vs causes).** *Mid-level:* "Alert on CPU, memory, error rate and p99 per service." *Senior/Staff:* pages only on user-visible symptoms measured where users meet the system (SLI = good/valid at the LB, including timeouts and fast rejects as bad), with multi-window burn-rate rules sized to budget consumption (2% in 1 h pages, 10% in 3 days tickets), a low-traffic guard, and USE dashboards per pool to explain *why*. Tail-samples traces so the slow 1% are always kept.

---

## 2. Interactive Simulator Spec: "Overload Lab"

One canvas: clients send requests through a load balancer to a **service** with a worker pool and an **admission** stage (queue discipline or concurrency limit). Each request does a little CPU work, looks up a **cache**, and on a miss calls a **dependency** (database or downstream API) whose latency rises with its load. The user picks a **trigger** (dependency slowdown, traffic surge, cache flush), an admission policy, a retry policy and a dependency timeout, then watches offered load, throughput and goodput over 240 s, whether the system recovers when the trigger ends, how much work is wasted on abandoned requests, and which alert would have fired.

Fixed model assumptions (stated in the canvas description): one service, one dependency, one cache; the trigger starts at `t = 30 s`; every request either hits the cache or makes one dependency call; dependency latency is exponential around a load-dependent mean; clients time out at `T_c` and may retry; retries are spread over the next second (jitter is assumed; delay tuning is B2's lesson); the cache is filled only by requests that complete in time (the request context is cancelled once its client leaves).

### 2.1 Nodes

| id | label | kind | x | y | sublabel | failable |
|---|---|---|---|---|---|---|
| `clients` | Clients | client | 6 | 50 | `{λ}/s · retries {retryMode}` | no |
| `lb` | Load balancer | lb | 20 | 50 | `SLI measured here` | no |
| `admit` | Admission | queue | 38 | 50 | `{admissionLabel} · L {L}` / `queue {Q}` | no |
| `svc` | Service workers | service | 56 | 50 | `{c} workers · {busy}% busy · CPU {cpu}%` | no |
| `cache` | Cache | cache | 76 | 24 | `hit {H}%` | no |
| `breaker` | Breaker | service | 76 | 76 | `closed` / `open {s}s` / `half-open` / `off` | no |
| `dep` | Dependency | db | 93 | 76 | `{D_eff} ms · ρ {ρ_d}` | no |

`height = 400`. Groups: `{ id: 'svc-box', label: 'One service (fleet-wide pool)', x: 30, y: 12, w: 54, h: 76 }`. No `capacityQps` (simulate sets health and utilisation). `controls.nodeFailure = false` and `controls.partition` omitted: triggers replace click-to-fail, because the lesson is slowness, not death.

### 2.2 Edges

| id | from → to | async | label |
|---|---|---|---|
| `e-cl` | clients → lb | no | `{offered}/s offered ({amp}× base)` |
| `e-la` | lb → admit | no | `{admitted}/s in · {rejected}/s shed` |
| `e-as` | admit → svc | no | `{throughput}/s served · {goodput}/s good` |
| `e-sc` | svc → cache | no | `{lookups}/s` |
| `e-sb` | svc → breaker | no | `{misses}/s misses` |
| `e-bd` | breaker → dep | no | `{calls}/s calls · {errPct}% timeouts` (severed text `open: fallback` while open) |
| `e-ret` | lb → clients | yes | `{retries}/s retries` (idle when 0) |

Edge state: `e-bd` severed while the breaker is open; `e-ret` idle when retries are 0; others active.

### 2.3 Controls (always visible: 5)

| # | Control | Type | Range / options | Default |
|---|---|---|---|---|
| 1 | Base load λ0 | built-in `qps` slider, unit `req/s` | 200 – 6,000, step 100 | 2,000 |
| 2 | Trigger (t = 30 s, 30 s long) | Segmented | `None` · `Dependency slowdown` · `Traffic surge ×2` · `Cache flush` | `Dependency slowdown` |
| 3 | Admission | SelectInput | `Unbounded FIFO queue` · `Fixed limit L (FIFO, reject over L)` · `CoDel + adaptive LIFO` · `Adaptive limit (gradient)` | `Unbounded FIFO queue` |
| 4 | Retries | Segmented | `None` · `3 retries` · `3 retries, 10% budget` | `3 retries` |
| 5 | Dependency timeout T_d | Segmented | `Off (30 s)` · `2 s` · `1 s` · `500 ms` · `250 ms` | `Off (30 s)` |

### 2.4 Advanced drawer (`<details>`, collapsed; three sub-groups)

**Service & dependency**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Workers c (fleet-wide) | Slider | 50, 100, 200, 400, 800 | 200 | Capacity |
| CPU time per request S0 (ms) | Slider | 5, 10, 20, 40 | 10 | Hold time, CPU% |
| Cache hit ratio H0 | Slider | 0, 0.5, 0.8, 0.9, 0.95 | 0.8 | Miss fraction |
| Dependency base latency D0 (ms) | Slider | 10, 25, 50, 100 | 50 | Hold time |
| Dependency capacity C_d (calls/s) | Slider, log steps | 250, 500, 1k, 2k, 5k | 1,000 | Load-dependent latency |
| Client timeout T_c (s) | Slider | 0.5, 1, 2, 5 | 1 | Goodput, retries |
| Trigger magnitude | Slider | slowdown `+500 / +1000 / +2000 / +5000 ms`; surge `×1.5 / ×2 / ×3`; flush `H → 0.5 / 0.2 / 0` (options depend on trigger) | +2000 ms · ×2 · 0.2 | Trigger |
| Trigger duration (s) | Slider | 10, 30, 60, 120 | 30 | Trigger |

**Admission & resilience**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Fixed limit L (in-flight incl. queue) | Slider | 100, 200, 500, 1000, 5000 | 1,000 | Fixed-limit mode |
| Adaptive algorithm | Segmented | `Gradient` · `AIMD` | Gradient | Adaptive mode |
| Adaptive floor Lmin | Slider | 4, 16, 32, 64 | 16 | Adaptive mode |
| Deadline propagation (drop expired before work) | Toggle | | off | All FIFO modes |
| Criticality-aware shedding | Toggle | | off | All shedding |
| Critical share κ | Slider | 0.2, 0.4, 0.6, 0.8 | 0.4 | Criticality |
| Circuit breaker (50% errors / 5 s → open 10 s, fallback on miss) | Toggle | | off | Dependency calls |
| Retry budget (% of first attempts) | Slider | 5, 10, 20, 50 | 10 | Budget mode |

**Observability**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| SLO target | Segmented | `99%` · `99.9%` · `99.99%` | 99.9% | Burn rate |
| Trace sampling | Segmented | `Head 1%` · `Tail (errors + slow + 1%)` | Head 1% | Traces kept |
| CPU cores (fleet) | Slider | 20, 40, 80 | 40 | CPU% |

### 2.5 State rules and math (pure, deterministic, bounded)

`simulate = makeSimulate(params)` memoized on params; the run is a function of params + canvas qps only (no click state). No randomness. Every output passes `finite()`.

**Constants (indicative)**
```
DT          = 0.1      // s per step
T_SIM       = 240      // s simulated → 2,400 steps
T_TRIG      = 30       // s trigger start
AGE_MAX     = 60       // s; queued longer → dropped as connection reset (bad, no retry)
Q_CAP       = 1e6      // requests; unbounded queue memory ceiling → event "would OOM"
AMP_MAX     = 20       // dependency latency multiplier ceiling (ρ_d ≥ 0.95)
TD_OFF      = 30       // s, "Off" timeout
Q_RETRY     = 0.75     // P(retry | failure) for "3 retries": ≤ 4 attempts expected when every attempt fails
RETRY_SPREAD= 10       // steps (1 s) over which retries are spread
K_FILL      = 20000    // keys to re-warm: cache refill constant
CODEL_N     = DT       // standing-queue interval (Facebook/CoDel use ~100 ms)
CODEL_M     = DT       // queue timeout once standing (5 ms in CoDel; the 100 ms step is the floor)
BUF         = 0.1      // gradient buffer: minRTT·(1 + BUF)
GRAD_MIN    = 0.5 ; GRAD_MAX = 2.0
L_MAX       = 4·c
BRK_WINDOW  = 5        // s
BRK_RATIO   = 0.5 ; BRK_MIN_CALLS = 20 ; BRK_OPEN = 10 // s ; BRK_PROBE = 0.1
RATE_MAX    = 1e7      // label ">10M/s (saturated)"
```

**Step 0: trigger functions** (`active(t) = T_TRIG ≤ t < T_TRIG + dur`)
```
λ(t)      = λ0 · (trigger == surge && active ? surgeFactor : 1)
Dspike(t) = trigger == slowdown && active ? slowdownMs/1000 : 0
H at t = T_TRIG: if trigger == flush, H := flushTo (once); otherwise H evolves by Step 9
```

**Step 1: dependency latency and hold time**
```
ρ_d      = EWMA of dependency calls/s ÷ C_d   (α = 0.3 per step; initialised to λ0·(1 − H0)/C_d)
amp      = 1 / (1 − min(ρ_d, 0.95))            // ≤ AMP_MAX
D_eff    = D0·amp + Dspike(t)                  // s, mean dependency latency
T_d_eff  = T_d (TD_OFF when Off)
P_err    = exp(−T_d_eff / D_eff)               // P(call exceeds timeout), exponential latency
E_call   = D_eff · (1 − P_err)                 // mean of min(Exp(D_eff), T_d)
m        = 1 − H                               // miss fraction
callShare= breaker == open ? 0 : breaker == halfOpen ? BRK_PROBE : 1
h        = S0 + m · callShare · E_call         // s, mean worker hold time; S0 ≤ h ≤ S0 + TD_OFF
```

**Step 2: capacity this step**
```
L_t       = admission == unbounded || codel ? ∞ : admission == fixed ? L_fixed : L_adaptive
slots     = min(c, L_t)
queueCap  = admission == unbounded || codel ? Q_CAP : max(L_t − c, 0)
n_t       = slots / h · DT                      // requests that can start (and finish) this step
```

**Step 3: arrivals and admission**
```
first_t   = λ(t)·DT ; retry_t = retryInbox[t] ; a = first_t + retry_t     // split κ critical / 1−κ
room      = max(0, queueCap + n_t − Q_total)
admitted  = min(a, room) ; rejected = a − admitted                       // fast 503, latency ≈ 0
criticality on: rejected is taken from non-critical first
admitted goes to cohort age 0 of the ring buffer (600 slots × {crit, non})
```

**Step 4: pre-work drops**
```
deadline propagation on (FIFO modes): cohorts with age ≥ T_c are removed before service → "expired" (bad, no work)
codel: standing = (queue was non-empty at the end of the previous step)   // non-empty for ≥ CODEL_N
```

**Step 5: serve up to n_t** (order: FIFO oldest→newest; codel & standing: newest→oldest; criticality on: critical pass first, then non-critical, each in that order)
For an amount `x` served from a cohort of age `a_k`:
```
lat      = a_k + DT/2 + h                            // client-perceived latency
dep calls= x · m · callShare                          // feed ρ_d (Step 8) and breaker window
errs     = x · m · callShare · P_err                  // dependency timeouts → 5xx, bad, retryable
fallback = x · m · (1 − callShare)                    // breaker open/probe-excluded: degraded 200
ok       = x − errs                                   // includes fallback
good     = lat ≤ T_c ? ok : 0
wasted   = lat > T_c ? ok : 0                         // work done for a client that already left
fills    = lat ≤ T_c ? x · m · callShare · (1 − P_err) : 0
retry sources now: errs (if lat ≤ T_c) ; wasted where a_k < T_c (client left while in service)
latency histogram (log buckets 10 ms … 60 s) += x at lat, for ok responses only (RED Duration excludes fast rejects)
```
After serving, codel & standing: every remaining cohort with age ≥ CODEL_M is dropped ("CoDel drop", bad, retryable).

**Step 6: age the queue**
```
shift every cohort by one slot
cohort reaching age T_c (still queued): client gives up → retry source (it stays queued as a zombie unless deadline propagation drops it next step)
cohort reaching AGE_MAX: dropped ("connection reset", bad, no retry)
Q_total > Q_CAP: excess dropped, event "would OOM" (once)
```

**Step 7: retries**
```
failures = rejected + codelDrops + expired(not yet counted) + errs + clientTimeouts
G        = retryMode == none ? 0 : Q_RETRY · failures
budget   : tokens += budgetPct · first_t (cap 10 s worth); G = min(G, tokens); tokens −= G
retryInbox[t+1 .. t+RETRY_SPREAD] += G / RETRY_SPREAD     // split by the failures' critical share
```
Retry amplification is bounded: every attempt fails at most once and is retried with probability ≤ 0.75, so offered ≤ 4·λ(t) + spread residue; clamp offered labels to `RATE_MAX`.

**Step 8: dependency load**
```
ρ_d ← 0.7·ρ_d + 0.3 · (depCalls_t / DT) / C_d      // calls that time out still load the dependency (no cancellation)
```

**Step 9: cache refill**
```
H ← min(H0, H + (H0 − H) · fills_t / K_FILL)        // time constant ≈ K_FILL ÷ good fills/s
```

**Step 10: every 1 s (10 steps): adaptive limit and breaker**
```
minRTT    = h_0 (hold time at t = 0, no queue)               // fixed reference; see deviation 3
sampleRTT = mean lat of ok completions in the last 1 s (= mean queue wait + h) ; no completions → keep previous
Gradient  : g = clamp(minRTT·(1 + BUF) / sampleRTT, GRAD_MIN, GRAD_MAX) ; L ← clamp(g·L + √L, Lmin, L_MAX)
AIMD      : sampleRTT > 2·minRTT or (codel/timeout drops > 0) ? L ← max(Lmin, 0.8·L) : L ← min(L_MAX, L + 5)
L initial = c
Breaker (if on), over the last BRK_WINDOW s of dependency calls:
  closed   → open     if calls ≥ BRK_MIN_CALLS and errs/calls ≥ BRK_RATIO
  open     → halfOpen after BRK_OPEN s
  halfOpen → closed   if probe errs/probe calls < BRK_RATIO over 1 s, else → open
```

**Step 11: outputs**
```
per-second series (240 points): offered, admitted, throughput (ok + errs completions), goodput (good), capacity μ = slots/h, queue Q, L, H, D_eff, breaker state
attempts   = Σ a ; bad = attempts − Σ good                 // LB-level SLI: every attempt counts, fast rejects and timeouts are bad
SLI_run    = Σ good / max(attempts, 1)
budgetFrac = 1 − SLO
burn_w     = (bad) / (attempts + λ0·(w − 240)) / budgetFrac   for windows w ∈ {300 s, 1800 s, 3600 s, 21600 s, 259200 s}
             (the rest of each window is assumed healthy at λ0; w = 300 includes 60 s of healthy pre-run)
alert      = burn_3600 ≥ 14.4 && burn_300 ≥ 14.4 ? "Page (fast burn: 2% of budget in 1 h)"
           : burn_21600 ≥ 6 && burn_1800 ≥ 6     ? "Page (5% in 6 h)"
           : burn_259200 ≥ 1                     ? "Ticket (10% in 3 d)"
           : "No alert"
budget30d  = bad / (λ0 · 2,592,000 · budgetFrac)            // share of the 30-day budget this run consumed, clamp ≤ 1000%
cpu(t)     = throughput(t) · S0 / cores                       // threads blocked on IO use no CPU
cpuAlert   = any 60 s window with mean cpu ≥ 0.8 (stands in for "80% for 5 minutes"; see deviation 5)
trigEnd    = T_TRIG + dur
recovered  = first t ≥ trigEnd with goodput ≥ 0.95·λ0 for 10 consecutive seconds → "+{t − trigEnd} s" ; else "not recovered"
metastable = !recovered && offered(T_SIM) / μ(T_SIM) > 1
wastedPct  = Σ wasted / max(Σ throughput, 1)
p50/p99    = from the ok-latency histogram (clamp ">60 s")
critSuccess= Σ good_crit / max(Σ first_crit attempts, 1)  (criticality on)
traces     : failing = bad attempts + ok with lat > T_c ; head 1% keeps 0.01·failing ; tail keeps failing + 0.01·(Σ good)
             collector buffer (tail) = peak spans/s × 30 s decision wait (OTel default) — label in spans
```

**Bounds at slider extremes.** `h ≥ S0 = 5 ms` so `n_t ≤ 800/0.005·0.1 = 16,000` per step; `h ≤ S0 + TD_OFF ≈ 30.04 s` so `μ ≥ 50/30.04 > 0`. `amp ≤ 20`. `D_eff ≤ 0.1·20 + 5 = 7 s`; `P_err = exp(−T_d/D_eff)` with `D_eff ≥ D0·1 ≥ 0.01 s` never divides by zero. `λ0 = 6,000, surge ×3`: first attempts 18k/s, offered ≤ ~72k/s (finite, below RATE_MAX). Queue ≤ Q_CAP, cohorts ≤ 600 slots. `L ∈ [Lmin, 4c]`. `sampleRTT ≥ S0 > 0`. All ratios use `max(denominator, 1e-9)`; `√L` with `L ≥ 4`. Loop size fixed at 2,400 steps × ≤ 600 cohorts × 2 classes (≈ 3M operations; memoize on params).

### 2.6 Metrics row (`CanvasMetric[]`, ≤ 8)

| Label | Value | Tone |
|---|---|---|
| Goodput (end of run) | `{goodput_end}/s of {λ0}/s · min {goodput_min}/s` | ok `≥ 95%`, warn `≥ 50%`, bad `< 50%` of λ0 |
| Offered / capacity | `{offered_peak}/s peak · ρ {ρ_end} at end · {amp}× from retries` | ok `ρ ≤ 0.8`, warn `≤ 1`, bad `> 1` |
| Recovery | `+{s} s after trigger` or `not recovered (metastable)` | ok `< 10 s`, warn `< 60 s`, bad otherwise |
| Wasted work | `{wastedPct}% of completions after the client left` | ok `< 1%`, warn `< 20%`, bad otherwise |
| Latency (ok responses) | `p50 {p50} · p99 {p99} · max queue {Qmax}` | ok `p99 ≤ T_c/2`, warn `≤ T_c`, bad `> T_c` |
| Error budget | `{alert} · 1 h burn {burn_3600}× · {budget30d}% of 30-day budget` | ok `No alert`, warn `Ticket`, bad `Page` |
| CPU alert (80%) vs SLO | `CPU peak {cpuPeak}% · {fires / silent}` | warn when CPU alert silent while SLO pages ("CPU blind to blocked threads") |
| Admission & dependency | `L {L_end} · shed {shedPct}% · crit ok {critSuccess}% · dep {D_eff} ms · breaker {state} · hit {H}%` | neutral |

Tooltips (`hint`) give the formula in one line (e.g. "Goodput = responses that completed within the client timeout; throughput counts every completion").

### 2.7 `renderPanel`
1. **Load over time** (line chart, x = 0–240 s, 240 points): offered (amber), throughput (sky), goodput (emerald), capacity μ (zinc dashed); a shaded band for the trigger window; a second y-axis (right, thin rose line) for queue length. Unbounded FIFO + retries shows goodput falling to ~0 while throughput stays near μ, and nothing changing after the band ends.
2. **The knee** (line chart, x = utilisation ρ 0–0.99): mean latency `h·(1 + Wq/h)` with Sakasegawa's M/M/c approximation `Wq ≈ h · ρ^(√(2(c+1)) − 1) / (c·(1 − ρ))` for the current `c` and for `c = 1` (to show pooling sharpens the knee), clamp latency at 60 s; a sky dot at the baseline ρ (`λ0·h_0/c`) and an amber dot at the trigger-time ρ (capped at 0.99 with label "> 1: no steady state").
3. **RED / USE strip** (two small mono tables, end-of-trigger values): RED for the service (Rate = offered/s, Errors = bad %, Duration = p99 ok) and USE for the worker pool (Utilisation = busy %, Saturation = queue length and queue wait, Errors = rejects + drops/s), plus one line: `Traces of failing requests kept: head 1% {n} · tail {m} · tail collector buffer {spans}`.

### 2.8 Events (each failure explains why)
Emit those that apply:
- Slow dependency, no timeout: `Dependency latency rose to {D_eff} ms. Each request now holds a worker for {h} ms, so {c} workers serve {μ}/s against {offered}/s offered. CPU is {cpu}%: the threads are blocked, not busy, so a CPU alert or CPU autoscaler sees nothing.`
- Standing FIFO queue: `The queue reached {Q} requests: a new arrival waits {Q/μ} s, longer than the {T_c} s client timeout. The service is completing requests whose clients have already left: {wastedPct}% of its work is wasted.`
- Retry amplification: `Clients retried {retries} failed attempts: offered load is {amp}× the base demand. Retries are now part of the load that keeps the queue standing.`
- Metastable: `The trigger ended at t = {trigEnd} s, but at t = 240 s offered load is still {ρ_end}× capacity and goodput is {goodput_end}/s. Two stable states exist; this is the bad one. Waiting does not help: cut load (shed, drop stale work, budget retries) or add capacity.`
- Cache sustaining effect: `Hit ratio fell to {H}%; {m}% of requests now call the dependency ({ρ_d}× its capacity, {D_eff} ms). The cache only refills from requests that finish in time ({fills}/s), so it is stuck: the Slack 2-22-22 loop.`
- Cache recovery: `Admission kept completions fresh: {fills}/s refills brought the hit ratio back to {H}% in {s} s.`
- Timeout set: `Dependency timeout {T_d}: {P_err}% of calls fail fast instead of holding a worker for {D_eff} ms. Errors replace slowness; the pool keeps serving cache hits.`
- Timeout ≥ client timeout: `The dependency timeout ({T_d}) is longer than the client timeout ({T_c}): every call that hits it holds a worker for a response nobody will read.`
- CoDel: `The queue has been standing, so CoDel dropped {drops}/s queued longer than {CODEL_M} and adaptive LIFO served the newest first: every served request is still wanted, and p99 stays at {p99}.`
- Fixed limit too high: `Fixed limit L = {L} allows {L − c} queued requests: {(L − c)/μ} s of queue at the current hold time, above the client timeout. A limit sized for {h_0} ms is wrong at {h} ms (Little's law).`
- Adaptive limit: `Latency rose to {sampleRTT} vs minRTT {minRTT}: the gradient cut the limit to {L} (floor {Lmin}). It protects the dependency, but it cannot tell a slow dependency from overload: pair it with a timeout and breaker.`
- Breaker never trips: `Breaker is on but saw {errPct}% errors: with no timeout, slow calls are not failures. Set a timeout so slowness becomes a countable error.`
- Breaker open: `Breaker opened after {errPct}% dependency timeouts in 5 s: cache misses get a fallback ({fallbackPct}% of responses degraded) and the dependency's load drops to probes.`
- Criticality: `Shedding took non-critical requests first: critical success {critSuccess}% vs non-critical {nonSuccess}%.`
- Retry budget: `The 10% retry budget capped retries at {G}/s: offered load stayed within {amp}× of demand.`
- Burn-rate page: `SLI at the load balancer was {SLI_run}% during the run. One-hour burn rate {burn_3600}× and 5-minute {burn_300}× are both above 14.4: this pages (2% of the 30-day budget in an hour).`
- Burn below threshold: `This incident used {budget30d}% of the 30-day budget: below the fast-burn page; it would show up as a ticket only if the 3-day burn exceeds 1×.`
- Would OOM: `The unbounded queue passed {Q_CAP} requests: in a real process this is an out-of-memory crash, which turns a brownout into an outage.`
- Tracing: `{failing} attempts failed or were slow. Head sampling at 1% kept about {n} of their traces; tail sampling would keep all {failing}, at the cost of buffering {spans} spans for 30 s in a collector tier that receives all spans of a trace.`

### 2.9 Failure presets (buttons above the canvas; each sets canvas state + params, resets all else)

| Preset (name) | Real incident / trap | Settings | What the user sees |
|---|---|---|---|
| **Blocked threads: slow dependency, no timeout** | *Release It!* Ch 4 blocked threads / SRE Ch 22 | λ0 2,000 · Dependency slowdown +2,000 ms for 30 s · Unbounded FIFO · 3 retries · T_d Off · breaker off | Hold time ≈ `10 + 0.2·2,080 ≈ 430 ms` → μ ≈ 470/s vs 2,000 offered; queue passes T_c within ~1 s, retries push offered towards ~4× demand; after the trigger the dependency sees `~7,500 × 0.2 = 1,500` calls/s (ρ_d clamps, D_eff ≈ 1 s) and FIFO serves only stale work: **not recovered**, wasted work ≈ 100%, CPU ~5% (CPU alert silent, SLO pages). Fix path: T_d 250 ms + CoDel + 10% budget → recovers within seconds of the trigger ending. |
| **Slack 2-22-22: cache flush at peak** | Slack, Feb 22 2022: Consul rollout flushed memcached at peak; timed-out queries could not refill the cache | λ0 2,000 · Cache flush H 0.8 → 0.2 · Unbounded FIFO · 3 retries · T_d 1 s · C_d 1,000 | 80% misses → 1,600 calls/s against 1,000 → D_eff ~1 s → μ settles near ~1,000/s (dependency-bound), queue stands, every completion is stale, fills ≈ 0, H stays at 20%: **not recovered**. Switch Admission to `Fixed limit L` with L = 100 (Slack's boot throttle) or `Adaptive limit`: fewer in-flight calls, ρ_d < 1, completions are fresh, H refills with τ ≈ K_FILL ÷ fills ≈ 25–40 s, then goodput returns. Raising L straight back to 1,000 re-overloads (Slack's overshoot). |
| **Retry storm after a 30 s surge** | Interview trap: "autoscaling will absorb it"; Huang et al. retry-amplified metastability | λ0 2,000 · Traffic surge ×2 for 30 s · Unbounded FIFO · 3 retries · T_d 500 ms | 4,000/s doubles dependency calls to 800/s (ρ_d 0.8 → amp 5, D_eff ≈ 250 ms), hold rises to ~60 ms, μ ≈ 3,300/s < 4,000: a queue forms, crosses T_c, retries arrive; after the surge offered stays near 4× base → **metastable**. With `CoDel + adaptive LIFO` and the 10% budget: goodput ≈ μ during the surge (excess shed fast), full recovery at the end of the band. Criticality on: critical success stays ≈ 100% while non-critical absorbs the shed. |
| **Breaker that never trips** | *Release It!* Ch 5: a breaker needs a timeout; Uber Cinnamon floor | λ0 2,000 · Dependency slowdown +2,000 ms · Adaptive limit (gradient) · 10% budget · T_d Off · breaker **on** | Breaker sees 0% errors and stays closed; the gradient drives L to the floor (16): throughput ≈ `16 / 0.43 ≈ 37/s`, the rest shed fast; no metastability (recovers soon after the band) but goodput ≈ 2% during the trigger. Set T_d 250 ms: P_err ≈ 89% → breaker opens within ~5 s, misses get fallback, h → S0, L climbs back, goodput ≈ λ0 with ~20% degraded responses. |

Reset (built-in) calls `onReset`. Presets show a one-line caption of the incident/trap under the buttons. (Indicative numbers above were computed by hand from the formulas; the builder must recompute them from `sim.ts` and update captions.)

---

## 3. Cloud & Open-Source Deep Comparison (`<TradeoffMatrix />`)

Axis: **overload protection and SLO/trace tooling** (what each product limits or measures, what signal it reacts to, whether its decision is per-instance or global, and its gotcha). Not re-matrixed: rate-limit and quota products (API Gateway throttling, APIM `rate-limit`, Cloud Armor; M24), queue/stream backlogs (M05/M06), metrics stores and cardinality pricing (M14). `category` values: `Admission & shedding`, `Breakers & timeouts`, `SLO alerting`, `Tracing & sampling`.

### 3.1 Criteria

| key | label | kind | unit | higherIsBetter | description |
|---|---|---|---|---|---|
| `mechanism` | Mechanism | text | | | What it does under load |
| `signal` | Reacts to | text | | | In-flight, latency, errors, CPU, SLI |
| `scope` | Decision scope | text | | | Per instance / per gateway node / global |
| `adaptive` | Adapts automatically | boolean | | | Limit or threshold moves with observed behaviour |
| `gotcha` | Gotcha | text | | | The operational trap |
| `ops` | Ops ease | rating | | true | 5 = nothing to run |

### 3.2 Options (values; `notes` in 3.3)

| id | name | provider | category | mechanism | signal | scope | adaptive | gotcha | ops |
|---|---|---|---|---|---|---|---|---|---|
| `cloudrun-conc` | Cloud Run max concurrency | gcp | Admission & shedding | Fixed max concurrent requests per instance; autoscaler adds instances | In-flight per instance, CPU | Per instance | false | Max 1,000; default 80 (console) or 80 × vCPU (gcloud/Terraform) *(verified)*; behaviour when every instance is full is not on that page *(unverified)* | 5 |
| `lambda-rc` | Lambda reserved concurrency | aws | Admission & shedding | Caps concurrent executions of a function; excess throttled (429) *(unverified)* | In-flight | Per function, account-wide | false | A cap protects the dependency but async invokes retry and queue for hours *(unverified)* | 5 |
| `envoy-adaptive` | Envoy adaptive concurrency filter | oss | Admission & shedding | Gradient controller: `gradient = (minRTT + B)/sampleRTT`, `limit = gradient·limit + √limit`; 503 over limit *(verified)* | Latency (sampled percentile) | Per Envoy instance | true | minRTT is re-measured by pinning concurrency to `min_concurrency` (default 3): expect 503s during the window; jitter it across hosts *(verified)* | 3 |
| `netflix-cl` | Netflix concurrency-limits (Java) | oss | Admission & shedding | Vegas / gradient / AIMD limiters as a servlet filter or gRPC interceptor; partitioned by priority | Latency, drops | Per instance | true | Netflix uses it for service-level prioritized shedding (critical / degraded / best-effort / bulk) *(verified via InfoQ)*; Uber found vanilla Vegas drifts upward without reference resets *(verified)* | 3 |
| `apim-breaker` | Azure API Management backend circuit breaker | azure | Breakers & timeouts | Trips on failure count or % in an interval for status-code ranges; returns 503 for the trip duration; can honour `Retry-After` *(verified)* | Errors (status codes) | Per gateway instance, not synchronized *(verified)* | false | One rule per backend; not in Consumption tier; Azure OpenAI 429s may carry `Retry-After` of up to a day *(verified)* | 4 |
| `envoy-cb` | Envoy circuit breaking + outlier detection | oss | Breakers & timeouts | Caps connections, pending requests, requests, retries per upstream cluster; ejects hosts on consecutive 5xx *(unverified defaults: 1,024 each, 3 retries)* | In-flight, errors | Per Envoy instance | false | "Circuit breaker" here is a concurrency cap, not Nygard's open/half-open breaker; defaults are far above what a small upstream can take *(unverified)* | 3 |
| `resilience4j` | Resilience4j | oss | Breakers & timeouts | CircuitBreaker (failure-rate and slow-call-rate thresholds), Bulkhead (semaphore / thread pool), TimeLimiter *(unverified names)* | Errors, slow calls | Per process | false | Slow-call threshold is the fix for "breaker that never trips"; a thread-pool bulkhead per dependency costs threads *(unverified)* | 3 |
| `ecs-sc` | ECS Service Connect / App Mesh-style proxies | aws | Breakers & timeouts | Managed Envoy sidecar with timeouts and outlier detection *(unverified)* | Errors, timeouts | Per task | false | App Mesh is being retired; check the current managed-mesh option before designing on it *(unverified)* | 4 |
| `cw-slo` | CloudWatch Application Signals SLOs | aws | SLO alerting | SLOs on latency/availability with burn-rate metrics per look-back window; alarms on burn rate *(verified via docs search; Nov 2024 launch)* | SLI | Per service | false | Burn rate = error rate in window ÷ (1 − goal); add a low-traffic guard and combine windows in a composite alarm *(secondary: AWS Ops blog)* | 4 |
| `gcp-slo` | Cloud Monitoring SLOs + burn-rate alerts | gcp | SLO alerting | Request- or window-based SLOs; alert policies on burn rate *(unverified function name `select_slo_burn_rate`)* | SLI | Per service | false | Needs a good/total SLI; define it at the LB to include timeouts and fast rejects *(unverified)* | 4 |
| `sloth` | Prometheus + Sloth / Pyrra | oss | SLO alerting | Generates multi-window multi-burn-rate recording and alert rules from an SLO spec *(unverified)* | SLI | Per SLO | false | Long windows (6 h, 3 d) are expensive queries without recording rules *(unverified)* | 3 |
| `xray` | AWS X-Ray | aws | Tracing & sampling | Head sampling in the SDK; default rule records the first request each second and 5% of the rest *(verified)* | Request properties | Per host (reservoir) + central rules | false | Head sampling decides before the request is slow; incident traces are mostly dropped *(verified default; consequence is inference)* | 4 |
| `appinsights` | Azure Monitor Application Insights | azure | Tracing & sampling | Adaptive (rate-targeted) head sampling in SDKs; ingestion sampling *(unverified)* | Telemetry volume | Per SDK instance | true | Adaptive sampling lowers the rate during incidents, exactly when volume spikes *(unverified)* | 4 |
| `otel-tail` | OpenTelemetry Collector tail sampling | oss | Tracing & sampling | Buffers spans per trace, decides after `decision_wait` (30 s default, 50,000 traces in memory) with policies such as latency, status_code, probabilistic *(verified)* | Whole trace | Per collector; all spans of a trace must reach the same collector *(verified)* | false | Needs a load-balancing exporter tier by trace id; memory grows with decision_wait × traffic; beta for traces *(verified)* | 2 |

### 3.3 Notes (expandable per row; render all)

- **Cloud Run max concurrency:** *(verified Dec 2026)* concurrency can be set up to **1,000** per instance; gcloud/Terraform default to **80 × vCPUs**, the console to **80**, applied only when a service is created. Concurrency is a *maximum*; Cloud Run may send fewer requests to a CPU-saturated instance and scale out instead. Concurrency 1 hurts scaling (many cold starts on a spike). Interview use: this is a fixed concurrency limit per instance, so a slow dependency with concurrency 80 makes each instance serve `80 / hold` req/s and pushes the autoscaler to add instances that also call the slow dependency.
- **Lambda reserved concurrency:** A per-function cap is the simplest bulkhead on AWS: it prevents one function from consuming the account's concurrency and protects a database from too many connections. Synchronous callers see throttling errors; asynchronous event sources retry *(unverified details)*. Treat throttles as shed load and count them as bad in the SLI.
- **Envoy adaptive concurrency:** *(verified Dec 2026)* gradient `= (minRTT + B) / sampleRTT` with `B = minRTT × buffer_pct`; `limit_new = gradient × limit_old + headroom`, headroom = √limit. minRTT is measured periodically by pinning concurrency to `min_concurrency` (3 by default) and also after 5 consecutive windows at the minimum limit; a jitter percentage delays the window so hosts don't measure together; expect 503s during the window and enable retries. Same blind spot as the simulator: a slow upstream raises sampleRTT and cuts the limit.
- **Netflix concurrency-limits:** Open-source Java library (Vegas, Gradient2, AIMD limiters). Netflix runs it as a servlet filter in the Play API, reading criticality from headers and dividing requests into four priority buckets (critical, degraded, best-effort, bulk); during an outage that caused a prefetch build-up, prefetch availability fell to ~20% while user-initiated availability stayed above 99.4% *(verified via InfoQ, Nov 2024)*. Uber's Cinnamon recommends it as a starting point and chose a Vegas-style tuner after testing AIMD and gradient *(verified, Uber 2023)*.
- **APIM backend circuit breaker:** *(verified Dec 2026)* rules trip on a number or percentage of failures within an interval for chosen status-code ranges; while tripped APIM returns **503** to clients for the trip duration, optionally honouring `Retry-After`. Gateway instances do **not** synchronize breaker state, so tripping is approximate; only one rule per backend; not supported in the Consumption tier. Load-balanced pools (≤ 30 backends) use lower-priority groups only when higher ones are tripped. It sits beside APIM's concurrency and rate-limit policies (rate limiting is M24).
- **Envoy circuit breaking + outlier detection:** Envoy's "circuit breakers" are per-cluster caps on connections, pending requests, active requests and concurrent retries *(unverified defaults of 1,024 and 3)*: a bulkhead, not a state machine. Outlier detection ejects individual hosts after consecutive 5xx or gateway failures *(unverified)*. Set `max_pending_requests` low enough that queue time stays below the caller's deadline.
- **Resilience4j:** Java library with a count- or time-based sliding-window breaker that can also open on a **slow-call rate**, which solves this chapter's "breaker that never trips" preset without a short timeout; semaphore and thread-pool bulkheads; TimeLimiter for futures *(unverified configuration names)*.
- **ECS Service Connect / managed mesh:** AWS's managed Envoy for ECS gives per-service timeouts and outlier detection without running a mesh control plane *(unverified feature set)*. App Mesh has an announced end of support *(unverified date)*: check before recommending.
- **CloudWatch Application Signals SLOs:** *(verified via AWS docs search, Dec 2026; procedure page not read in full)* Application Signals computes burn rates per configured look-back window, burn rate = error rate over the window ÷ (100% − attainment goal), and supports alarms on them; burn-rate support for performance goals launched November 2024. AWS's own guidance for Amazon Search adds a low-traffic guard and composite alarms *(secondary)*.
- **Cloud Monitoring SLOs:** Service-level objectives on request-based or windows-based SLIs; alerting policies can use burn-rate conditions over a look-back window *(unverified)*. Measure at the external HTTP(S) load balancer so fast rejects and timeouts count as bad.
- **Prometheus + Sloth / Pyrra:** OSS generators that turn an SLO definition into the SRE Workbook's multi-window, multi-burn-rate rules (1 h/5 m at 14.4×, 6 h/30 m at 6×, 3 d/6 h at 1×) plus recording rules *(unverified tool details; the windows are verified from the Workbook)*.
- **AWS X-Ray:** *(verified Dec 2026)* default sampling records the **first request each second and 5% of additional requests**; the decision travels in the `X-Amzn-Trace-Id` header (`Sampled=1`). X-Ray classifies 4xx as Error, 5xx as Fault and 429 as Throttle, which maps directly to RED's Errors. Being a head decision, it keeps ~5% of the incident's failing requests.
- **Application Insights:** SDK adaptive sampling targets a telemetry rate and lowers the sampling percentage when volume rises *(unverified)*: an incident (more requests, more errors) is sampled harder. Use fixed-rate sampling or exclude failures from sampling for incident forensics.
- **OpenTelemetry tail sampling:** *(verified Dec 2026)* `decision_wait` default **30 s**, `num_traces` default **50,000**; policies include `latency`, `status_code`, `probabilistic`, `rate_limiting`, `span_count`, `ottl_condition`, `composite`; **all spans of a trace must reach the same collector instance**, so deploy a front tier with the load-balancing exporter routing by trace id and a back tier running the processor. Memory grows with `num_traces` and `decision_wait`; stability is beta for traces.

Footnote: `Indicative; verify against current vendor docs. "Verified Dec 2026" means read from the vendor's documentation on the build date; (unverified) cells need a check before shipping.`

---

## 4. AI-Systems Angle (concise; render in the Cloud & AI tab)

- **The GPU's concurrency limit is KV-cache memory.** An inference server's batch slots (e.g. max concurrent sequences) are the worker pool; prompt length is the hold time. A traffic mix that shifts to long-context requests is the "slow dependency" preset: capacity falls with no change in QPS. Admit by **estimated tokens in flight**, not request count *(principle; no vendor figure)*.
- **Goodput is the LLM serving metric.** Serving research and practice measure the share of requests meeting both time-to-first-token and time-per-output-token SLOs; a queue that grows past the TTFT SLO turns every request into waste exactly like the FIFO preset. Bound the queue by TTFT budget and drop or downgrade (smaller model, shorter max tokens) instead of queueing *(unverified attribution; DistServe-style "goodput" framing)*.
- **Retries are expensive and agents amplify them.** Re-running a half-finished 2,000-token generation wastes all tokens produced so far; an agent loop that retries every tool call on 429 multiplies offered load by the loop depth. Use a retry budget per agent run, honour `Retry-After` (Azure OpenAI 429s can carry very long ones; APIM's breaker can honour them *(verified)*), and make generations resumable.
- **Criticality maps to product tiers.** Interactive chat is critical, background summarisation and evals are bulk, embeddings for indexing are best-effort: shed bulk first and keep a reserved slot share for interactive traffic, the same four-bucket scheme Netflix uses *(verified for Netflix; mapping is a recommendation)*.
- **Adaptive limits misread model latency.** Output length dominates latency, so a gradient limiter keyed on request latency cuts concurrency when users ask for longer answers. Normalise by tokens (latency per output token) before feeding a limiter.
- **SLOs and tail sampling for AI.** Page on TTFT and error-budget burn at the gateway, not on GPU utilisation (a GPU at 100% can be healthy). Tail-sample traces that are slow, failed, hit a safety filter or exceed a token-cost threshold; head sampling at 1% almost never keeps the 30-second agent run that went wrong.

---

## 5. Flawed Design Doc Exercise

### 5.1 The RFC (≈300 words; render with `DesignDocCritique`, `storageKey: 'mastery-23-overload-control-rfc'`)

```ts
doc: {
  title: 'RFC-731: Checkout API Resilience for Peak Season',
  author: 'Marcus Lindqvist, Commerce Platform',
  status: 'In review',
  date: '2026-11-28',
  reviewers: ['SRE', 'Payments', 'Tax Platform', 'Observability'],
  sections: [
    { heading: 'Context', blocks: [{ type: 'p', content: [
      'Checkout peaked at 3,000 requests per second last November and we expect 4,500 this year. ',
      'Two incidents last season started with a slow downstream service and ended with checkout unavailable for over twenty minutes. ',
      'This RFC sets the resilience and alerting standard for the checkout service before the code freeze.'
    ]}]},
    { heading: 'Request handling', blocks: [{ type: 'p', content: [
      'The edge load balancer times out client requests after 3 seconds and returns a 504. ',
      { text: 'Calls from checkout to tax, payments and recommendations use our standard HTTP client with its default 30-second timeout so that slow responses still complete. ', flawId: 'timeout-inversion' },
      { text: 'All three dependencies are called from one shared pool of 400 worker threads per region, which keeps utilisation high. ', flawId: 'shared-pool' },
      { text: 'When every worker is busy, new requests wait in an unbounded FIFO queue, so no customer request is ever rejected during a spike. ', flawId: 'unbounded-fifo' },
      'Client retries use a 10% retry budget with jittered backoff, and every request carries an idempotency key.'
    ]}]},
    { heading: 'Scaling', blocks: [{ type: 'p', content: [
      'Pods autoscale on CPU at 65% with a floor of 40 pods per region. ',
      'We will load-test at 6,000 requests per second, 1.3 times the forecast peak, two weeks before the freeze. ',
      'Recommendation results are cached for ten minutes, and a cache miss falls back to a static bestseller list.'
    ]}]},
    { heading: 'Observability', blocks: [{ type: 'p', content: [
      'Traces are tail-sampled: all errors and requests slower than one second are kept, plus 1% of the rest. ',
      { text: 'On-call is paged when pod CPU exceeds 80% for five minutes or when the service error rate exceeds 1% over any one-minute window. ', flawId: 'cpu-error-paging' },
      'Dashboards show request rate, errors and latency per endpoint, and pool utilisation and queue length per region.'
    ]}]}
  ]
}
```
(Word count ≈ 300. Plain segments are of similar length to the flaw segments. The plain "10% retry budget with jitter", "idempotency key", "tail-sampled traces", "load-test at 1.3×", "static fallback" and "RED + USE dashboards" sentences are deliberately **correct**; clicking them counts as a miss. The retry sentence is correct on purpose so no flaw repeats B2's retry storm.)

### 5.2 Flaws and Staff-level review comments

| id | severity | category | location | Flaw |
|---|---|---|---|---|
| `timeout-inversion` | critical | Timeouts & deadlines | Request handling, sentence 2 | Dependency timeout (30 s) ≫ caller deadline (3 s), no deadline propagation: workers block for responses nobody will read; slowness never becomes an error a breaker could see |
| `unbounded-fifo` | critical | Overload / metastability | Request handling, sentence 4 | Unbounded FIFO queue "never rejects": queue time exceeds 3 s, the service only completes abandoned requests, goodput → 0, retries keep it there after the trigger; memory grows until OOM |
| `shared-pool` | major | Bulkheads / criticality | Request handling, sentence 3 | One 400-thread pool for critical (payments, tax) and non-critical (recommendations) calls: a slow recommendations service takes checkout down; no criticality to shed |
| `cpu-error-paging` | major | Alerting | Observability, sentence 2 | Pages on CPU (blind to blocked threads) and a 1%/1-minute error threshold (noisy on blips, silent on slow burns); no SLI at the edge, no burn-rate windows |

**Comments (Staff reviewer; `fix` is the collapsible "Suggested fix"):**

1. **`timeout-inversion`:** "The load balancer gives up at 3 s, but a worker waiting on tax can wait 30 s. When tax slows to 2 s, each checkout request holds a thread for 2 s instead of ~100 ms: 400 threads serve ~200 req/s against 3,000 offered, and everything after the first 3 s of queueing is work for a client that has already received a 504. A 30-second timeout also means tax never *fails*, so no breaker or fallback can engage. This is exactly how last season's two incidents went from 'tax is slow' to 'checkout is down'." **Fix:** "Every outbound call gets a timeout derived from the remaining deadline (edge deadline 3 s → propagate `deadline` header; per-call timeout = min(remaining − margin, p99.9 of the dependency × ~2), e.g. 300–800 ms for tax). Check the deadline before starting work and before each call; abandon work whose deadline has passed. Pair with a breaker (failure and slow-call rate) and an explicit fallback per dependency (estimated tax for display, never for capture)."
2. **`unbounded-fifo`:** "Little's law: with 400 workers at 100 ms the pool serves 4,000/s; at 4,500/s forecast peak, or any capacity dip, the queue grows by hundreds per second and a FIFO queue serves the oldest requests first. Once queue time passes 3 s every completion is wasted, clients retry (even with a budget, users press the button again), and the queue never drains: a metastable failure that outlives its trigger, and an OOM if it lasts. 'Never reject' guarantees that during overload nobody succeeds." **Fix:** "Bound in-flight work: a concurrency limit (adaptive, e.g. Vegas/gradient with a floor) with a small queue whose drain time is below the deadline (`queue ≤ capacity × (deadline − service time)`), CoDel-style drops once a queue has been standing, adaptive LIFO so the freshest requests are served, and fast 503 + `Retry-After` for the rest. Success criterion in the load test: goodput stays flat at 2× the knee instead of collapsing."
3. **`shared-pool`:** "Recommendations is decorative; payments and tax are the purchase. In one shared pool, the least important dependency decides the capacity of the most important path: a 5 s recommendations brownout consumes all 400 threads and checkout fails even though payments is healthy. There is also no notion of request criticality, so when we must shed we will shed purchases and page views alike." **Fix:** "Bulkheads per dependency (separate pools or semaphores sized by Little's law for each: e.g. payments 150, tax 100, recommendations 30), recommendations behind a short timeout with the static fallback already in the RFC. Tag requests with criticality at the edge (checkout submit = critical, recommendations/prefetch = best-effort), propagate it, and shed lowest first (Netflix's four buckets)."
4. **`cpu-error-paging`:** "In both past incidents CPU went *down*: threads were blocked on IO. A CPU page would not have fired, and CPU autoscaling would not have scaled. The 1%-over-one-minute rule fires on a 60-second blip that used 0.02% of a 99.9% monthly budget, and never fires on a steady 0.5% error rate that burns the whole budget in 6 days. Errors measured at the service also miss requests the load balancer timed out." **Fix:** "Define the SLI at the edge (good = 2xx within 1 s / all valid requests, 504s and 503s are bad), SLO 99.9%, and page on multi-window burn rates: 14.4× over 1 h and 5 min, 6× over 6 h and 30 min; ticket on 1× over 3 days and 6 h; add a minimum-request guard for low traffic. Keep CPU, pool saturation and queue length on USE dashboards for diagnosis, not paging."

(Flaw numbers are indicative; recompute in the review text if RFC inputs change.)

---

## 6. Interview Drills & Back-of-the-Envelope Calculator

### 6.1 Estimation exercise (`kind: 'estimate'`, id `mastery-23-overload-control-checkout-overload`, difficulty `core`)

**Prompt:** "Checkout runs 400 worker threads. At peak it receives 3,000 req/s; each request uses 40 ms of CPU plus a tax call averaging 60 ms, holding the thread for both. One day tax slows to 2 s per call for 60 s; the tax client timeout is 5 s, and requests that cannot get a thread wait in an unbounded FIFO queue. The SLO is 99.9% of requests good over 30 days; average traffic is 1,000 req/s, peak hour 3,000 req/s."

**Givens:** 400 threads · 3,000 req/s · hold 40 ms + 60 ms · tax 2 s for 60 s · timeout 5 s · unbounded FIFO · SLO 99.9% / 30 days · average 1,000 req/s.

| Input id | Label | Unit | Answer | Tolerance | Hint |
|---|---|---|---|---|---|
| `util` | Pool utilisation at peak (healthy) | % | 75 | 1.15 | Little's law: busy threads = λ × hold = 3,000 × 0.1 s. |
| `slowCap` | Throughput while tax is slow | req/s | 196 | 1.2 | Hold = 40 ms + min(2 s, 5 s timeout). Capacity = threads ÷ hold. |
| `backlog` | Queue after the 60 s slowdown | requests | 168000 | 1.3 | (offered − capacity) × 60 s. |
| `budget` | 30-day error budget | requests | 2590000 | 1.3 | 1,000 req/s × 2,592,000 s × 0.1%. |
| `burn` | 1-hour burn rate if every request in those 60 s fails | × | 16.7 | 1.3 | Bad ÷ requests in the peak hour, divided by 0.1%. |

**Solution (step-by-step check):**
1. Utilisation: `3,000 × 0.100 = 300` busy threads of 400 = **75%**. Already past the comfortable knee for a pool this size once you add variance; at the 4,500/s forecast it would be 112%.
2. Slow capacity: hold = `0.04 + 2.0 = 2.04 s`; `400 ÷ 2.04 = ` **196 req/s**, a 20× capacity cut with CPU at `196 × 0.04 ÷ cores`: near idle.
3. Backlog: `(3,000 − 196) × 60 ≈ ` **168,000** requests. After tax recovers, spare capacity is `4,000 − 3,000 = 1,000/s`, so the queue takes ≥ 168 s to drain *if nothing else arrives*; every one of those queued requests is already older than any sane client timeout, so FIFO drains it as pure waste while new arrivals wait behind it and time out (and retry): this is why the incident outlives the 60 s trigger.
4. Budget: `1,000 × 2,592,000 × 0.001 = ` **2.59M** bad requests per 30 days.
5. Burn: bad in 60 s = `3,000 × 60 = 180,000`; peak-hour requests = `3,000 × 3,600 = 10.8M`; error ratio `1.67%`; burn = `1.67% ÷ 0.1% = ` **16.7×** > 14.4 → fast-burn page (and the 5-minute window is far above). The 168 s of stale-queue drain adds more bad requests: the real burn is higher. One such incident uses `180,000 ÷ 2.59M ≈ 7%` of the month's budget.

### 6.2 Defend exercises (`kind: 'defend'`; ids prefixed `mastery-23-overload-control-`; `minWords` 80)

**D1: `trigger-gone-still-down` (difficulty `staff`), "The trigger is gone and we're still down."** Prompt: "A config rollout restarted a quarter of the cache fleet at peak. The rollout was paused 4 minutes ago, cache nodes are healthy, but the database is at 100% CPU, the hit rate is 30% (normally 92%), API p99 is 10 s and error rate 60%. Walk through diagnosis and recovery, then what you change so it cannot happen again." Rubric:
- *Name it:* "Metastable failure: trigger (cache flush) is gone; sustaining effect is that timed-out queries can't refill the cache, plus retries" / mid: "wait for the cache to warm" / red flag: "restart the database" or "roll back the rollout" as the whole plan.
- *Cut load first:* "Throttle admission at the edge (boot/session endpoints first, protect already-active users), shed non-critical traffic, cap client retries, so the DB drops below saturation and queries complete".
- *Let the sustaining loop reverse:* "Completed queries refill the cache; watch hit ratio, then raise the throttle in small steps (Slack's first raise overshot)".
- *Fix the amplifier:* "The scatter query / per-miss fan-out; read replicas for immutable data; request coalescing on miss (M03) as a one-liner".
- *Prevent:* "Rollouts paced on hit-rate SLOs and off-peak; concurrency limits + CoDel so goodput stays flat; deadline propagation so stale work is dropped; game-day a cache flush at peak load".
Model answer: declare the incident metastable; enable an edge concurrency limit on boot at ~30% of normal and LIFO/CoDel at the API; disable optional features hitting the DB; confirm DB CPU < 70% and query success rising; watch hit rate recover over minutes; raise the limit 10% per few minutes while watching DB latency; afterwards: fix the scatter query, add per-endpoint adaptive limits with criticality, make the rollout tool watch cache hit rate, and add a burn-rate page that would have fired within 2 minutes.

**D2: `overload-protection-design` (difficulty `core`), "Design overload protection for a 60-service fleet."** Prompt: "Your company runs ~60 microservices on Kubernetes behind Envoy. Last quarter, two outages were cascades from one slow service. The platform team asks you to propose a default overload-protection standard every service gets. What is in it, and what do service owners still have to decide?" Rubric:
- *Timeouts & deadlines:* "Edge deadline propagated; per-call timeouts from remaining budget; check deadline before work" / mid: "set all timeouts to 5 s".
- *Admission:* "Adaptive concurrency limit per service (gradient/Vegas) with a floor, small bounded queue, fast 503 + Retry-After; CoDel/LIFO where queues exist".
- *Criticality:* "Request criticality header set at the edge, propagated, shed lowest first; reserve capacity for critical".
- *Isolation:* "Bulkheads per dependency (Envoy per-cluster caps), breakers on error *and* slow-call rate with fallbacks owned by the service".
- *Retries:* "Retry budgets in the mesh, retries only at one layer (reference B2)".
- *Verification:* "Load tests past the knee checking goodput stays flat; chaos test of a slow dependency; per-service SLO + burn-rate alerts".
- *Owners decide:* "Fallback semantics, criticality mapping, SLO targets".
Model answer: Envoy adaptive concurrency on inbound with min limit = cores; per-upstream max pending requests sized to `rate × (deadline − service time)`; deadline header from the edge; criticality header with four buckets; retry budget 10% in the mesh and no app-level retries; breaker templates in the client library with slow-call thresholds; SLO + burn-rate alerts generated from a per-service SLO file; quarterly game-day injecting latency into a random dependency.

**D3: `observability-for-saas` (difficulty `core`), "Replace our alerts."** Prompt: "A 40-engineer B2B SaaS has 300 alerts (CPU, memory, disk, per-service error rate > 1%, p99 > 500 ms) and on-call gets ~25 pages a week, most auto-resolving. Customers still report outages before the pager does. Redesign alerting and tracing with a small budget." Rubric:
- *Symptoms vs causes:* "Page only on customer-visible SLIs at the edge (availability, latency) per critical user journey; causes go to dashboards/tickets" / mid: "tune thresholds" / red flag: "add more alerts".
- *Burn rates:* "Multi-window multi-burn-rate (14.4× 1 h/5 m, 6× 6 h/30 m page; 1× 3 d ticket), low-traffic guard, error budget policy".
- *Diagnosis:* "RED per service, USE per resource pool (threads, connections, queues) on dashboards linked from the page".
- *Tracing:* "Tail sampling (errors + slow + small random share) via an OTel collector tier routed by trace id; head sampling misses the incident".
- *Cost:* "Sampling and cardinality budgets; measure page volume and MTTD before/after".
Model answer: 3–5 SLOs on critical journeys (login, dashboard load, API write), SLIs from LB logs; burn-rate pages only; everything else becomes tickets or dashboard panels; OTel SDKs with tail sampling at the collector (keep all errors and > 1 s, 1% of the rest); expected pages drop to a handful a month, and an outage like the last one pages within ~5 minutes.

### 6.3 Quick-check MCQ (`kind: 'mcq'`, id `mastery-23-overload-control-goodput`, difficulty `warmup`)
**Prompt:** "A service has a standing queue: arrivals exceed capacity and queue time is longer than the client timeout. Which changes raise **goodput** right now?" Options:
- Serve newest requests first once a queue is standing, and drop requests that have waited longer than a short limit (CoDel + adaptive LIFO). **(correct)** Explanation: served requests are ones clients are still waiting for; stale ones cost nothing.
- Drop requests whose propagated deadline has already passed before doing any work. **(correct)** Explanation: capacity stops going to abandoned requests.
- Increase the queue size so fewer requests are rejected. (Wrong: a longer queue only adds wait; every request waits past the timeout and goodput stays near zero.)
- Increase the dependency timeout so fewer calls fail. (Wrong: workers hold slots longer, capacity falls further, and the breaker sees no errors.)

---

## 7. Verified Reading Room

URLs below were fetched in this session (Dec 2026) and loaded, unless marked. None is in the Continuity Ledger (the AWS Builders' Library article here is "Using load shedding to avoid overload", not the retries/jitter article or "Avoiding insurmountable queue backlogs"). The first five are the required readings; supplementary follows.

1. **Laura Nolan (Slack), with Glen D. Sanford, Jamie Scheinblum, Chris Sullivan. "Slack's Incident on 2-22-22" (26 Apr 2022).** https://slack.engineering/slacks-incident-on-2-22-22/ *(loaded)*
   *Takeaway:* A 25% step of a Consul agent upgrade deregistered and flushed memcached nodes at peak; Group DM membership misses fell through to a scatter query over every shard of a user-sharded Vitess keyspace, so DB load grew superlinearly, queries timed out, and timed-out queries could not refill the cache: a metastable state that pausing the rollout did not end. Recovery came from throttling client boots to protect already-booted users (the first raise overshot, so the limit went up in small steps), then reading only missing entries from replicas; the follow-ups (re-sharding by channel, rollout changes, Mcrib control-loop guards) target the sustaining effect, not the trigger.
2. **Lexiang Huang, Matthew Magnusson, Abishek Bangalore Muralikrishna, Salman Estyak, Rebecca Isaacs, Abutalib Aghayev, Timothy Zhu, Aleksey Charapko. "Metastable Failures in the Wild" (OSDI 2022).** https://www.usenix.org/conference/osdi22/presentation/huang-lexiang *(abstract page loaded; PDF not read)*
   *Takeaway:* A study of 22 metastable failures from 11 organisations found them "universally observed", with at least 4 of 15 major AWS outages in a decade being metastable. It extends Bronson et al.'s model with two kinds of triggers and two kinds of amplification mechanisms and reproduces them in controlled experiments, which is the vocabulary this chapter uses: trigger, sustaining effect, two stable states, and "cut load to escape".
3. **Timothy Smyth, Jakob Holdgaard Thomsen, Vladimir Gavrilenko (Uber). "Cinnamon Auto-Tuner: Adaptive Concurrency in the Wild" (7 Dec 2023).** https://www.uber.com/blog/cinnamon-auto-tuner-adaptive-concurrency-in-the-wild/ *(loaded)*
   *Takeaway:* Uber's load shedder estimates a per-endpoint inflight limit with a TCP-Vegas-style comparison of observed vs reference latency, after vanilla Vegas let the limit drift upward during long overloads and grow without bound when idle. The fixes are what make adaptive limits safe: P90 latency over 2–30 s intervals with ≥ 250 requests (median filter + exponential smoothing), reference-latency resets driven by negative covariance between concurrency and throughput, an upper bound of 10× peak observed concurrency and a floor of the CPU core count; in a production incident with a slowed dependency it cut inflight and kept the downstream from failing.
4. **David Yanacek (AWS). "Using load shedding to avoid overload" (Amazon Builders' Library, 2019).** https://aws.amazon.com/builders-library/using-load-shedding-to-avoid-overload/ *(loaded; 301-redirects to https://builder.aws.com/content/3Eun1EEyX6p2e3VYNyRLSJzLuMV/using-load-shedding-to-avoid-overload)*
   *Takeaway:* Defines goodput (responses that are error-free and fast enough to be useful) and makes "keep goodput flat as offered load rises" the design goal, which explains why unbounded queues fail: if median latency reaches the client timeout, availability is ~50%. Its practical rules (prioritise LB health checks, shed crawlers before humans, bound queue time, drop work whose client has timed out, propagate deadlines, keep fast-rejection latency out of success metrics, load-test past the breaking point) map one-to-one onto this chapter's controls.
5. **Google SRE Workbook, Ch 5 "Alerting on SLOs".** https://sre.google/workbook/alerting-on-slos/ *(loaded)*
   *Takeaway:* Burn rate is how fast a service consumes its error budget relative to the SLO (1× exhausts it exactly at the window's end), and the recommended 99.9% configuration is to page at 14.4× over 1 h with a 5-minute confirmation (2% of budget) and 6× over 6 h with 30 minutes (5%), and ticket at 1× over 3 days with 6 h (10%). It works because thresholds are tied to budget consumed, so a one-minute blip doesn't page, a slow leak does, and the short window makes alerts reset quickly once the burn stops.

Supplementary (loaded unless noted):
- Adrian Colyer, The Morning Paper, "Fail at Scale & Controlling Queue Delay" (19 Nov 2015), summarising Ben Maurer (Facebook) "Fail at Scale" (ACM Queue 2015) and Nichols & Jacobson's CoDel: https://blog.acolyer.org/2015/11/19/fail-at-scale-controlling-queue-delay/ (the ACM Queue original https://queue.acm.org/detail.cfm?id=2839461 and CACM reprint returned 403 to the fetcher; Facebook's M/N values are not given in the summary, only CoDel's 5 ms / 100 ms defaults).
- InfoQ, "Netflix ... Service-Level Prioritized Load Shedding" (23 Nov 2024): https://www.infoq.com/news/2024/11/netflix-load-shedding/ (original Netflix tech blog post https://netflixtechblog.com/enhancing-netflix-reliability-with-service-level-prioritized-load-shedding-e735e6ce8f7d not fetched).
- Envoy adaptive concurrency filter docs: https://www.envoyproxy.io/docs/envoy/latest/configuration/http/http_filters/adaptive_concurrency_filter
- OpenTelemetry Collector tail sampling processor README: https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/processor/tailsamplingprocessor/README.md

Vendor docs read for the matrix (loaded): Cloud Run concurrency https://docs.cloud.google.com/run/docs/about-concurrency · Azure API Management backends (circuit breaker) https://learn.microsoft.com/en-us/azure/api-management/backends · AWS X-Ray concepts (sampling) https://docs.aws.amazon.com/xray/latest/devguide/xray-concepts.html · CloudWatch SLOs (search results only; page not read in full) https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/CloudWatch-ServiceLevelObjectives.html

Considered and not cited: Bronson et al. "Metastable Failures in Distributed Systems" (HotOS 2021; not fetched) · Netflix re:Invent 2021 NFX302 prioritized load shedding slides (not read) · Uber "Cinnamon: Using Century Old Tech to Build a Mean Load Shedder" and "PID Controller for Cinnamon" (linked from reading 3; not read; free for M24).

---

## 8. Builder notes and deliberate deviations

- Folder `src/chapters/mastery/23-overload-control/`, registry entry `id: 'mastery-23-overload-control'`, `book: 'mastery'`, `number: 23`, title `Observability & Overload Control`. Tabs (storageKey `mastery-23-overload-control-tabs`): Core & Simulator · Cloud & AI Map · Design Doc Critique · Interview Drills · Real-World Blogs.
- Core & Simulator tab: the "Need / naive / why it breaks / what works" table as a compact `<table>`, the three trade-offs as a short list, then Overload Lab. Keep the brief under one screen.
- Copy the shape of `ddia/06-replication` / M08 (`Simulator.tsx` with presets + Advanced `<details>` with three sub-headings). The built-in `qps` slider is relabelled `Base load` with unit `req/s`; node failure is disabled.
- The 2,400-step loop runs inside `simulate` with fixed-size `Float64Array` ring buffers (600 × 2); memoize the run on params + qps so metrics, edges and charts share one run. Downsample per-second series to 240 points.
- Controls that do not apply are disabled with `disabledText`: Fixed limit `n/a` unless fixed mode; Adaptive algorithm/floor `n/a` unless adaptive; Deadline propagation `CoDel drops` in CoDel mode; Retry budget `n/a` unless budget mode; Trigger magnitude/duration `n/a` when Trigger = None; Critical share `n/a` unless criticality on.
- Deliberate deviation 1: the model is a fluid, mean-value model with a 100 ms step, so CoDel's 5 ms queue timeout is floored at one step and percentiles come from a cohort histogram, not per-request samples. The canvas description says so.
- Deliberate deviation 2: retries use a fixed 0.75 retry probability and a 1 s spread instead of explicit attempt counters and backoff curves: retry *tuning* is B2's lesson; here retries are only the sustaining effect.
- Deliberate deviation 3: the gradient limiter uses a fixed minRTT (the healthy hold time) instead of Envoy's periodic re-measurement or Uber's covariance resets; the "Breaker that never trips" preset shows the consequence and the events text names the real-world fixes.
- Deliberate deviation 4: the cache refills only from good (in-time) completions, standing in for "the request context is cancelled once the client leaves". Without that assumption FIFO zombies would refill the cache and the Slack loop would not appear.
- Deliberate deviation 5: burn rates assume every part of each alert window outside the 240 s run was healthy at λ0, and the CPU alert is "any 60 s window ≥ 80%" rather than a true 5-minute sustained rule.
- Deliberate deviation 6: tracing is a metric line and the RED/USE strip, not a canvas mechanic; matrix rows marked *(unverified)* must be verified or removed before shipping. Reading 4's author surname is from memory (the page showed "David"); verify on the page when building.
- All ids and storage keys prefixed `mastery-23-overload-control-`.

---

## Build deviations (recorded at build time)

- **Model validation (scratchpad, 2,400-step run in ~5-40 ms).** Blocked threads (slow dependency, no timeout, unbounded FIFO, 3 retries): hold 421 ms, mu ~475/s, goodput 0 at end, not recovered, ~92% of completions wasted, 1 h burn ~195x (pages), CPU peak 12% so the CPU alert is silent. Fix (T_d 250 ms + CoDel + budget): recovers immediately, goodput 1,995/s, no page. Slack flush: not recovered, H stuck near 0.24; fixed L = 100 recovers in ~19 s and refills H in ~91 s. Retry storm: offered peaks ~5.2x and stays above capacity; CoDel + budget keeps goodput at 2,000/s. Breaker that never trips: with no timeout the breaker never opens (0% errors); T_d 250 ms makes it open at ~t = 33 s and goodput holds.
- **Numbers not reconciled to the spec text.** Preset blurbs quote spec figures such as "goodput ~2%" for preset 4; the build gives goodput recovering to 100% by the end of the run with the adaptive limit and 10% budget (the limit climbs back after the 30 s trigger). The blurb was reworded to describe the mechanism, not a percentage; the exact spec figures were not reproduced.
- **CoDel is step-quantised.** CoDel's 5 ms target is floored at one 100 ms step; "queue has been standing" is `queue > 0` at the end of the previous step. Percentiles come from a 48-bucket log histogram, so p50/p99 are approximate.
- **Retry spread and budget bucket.** Retries are spread evenly over the next 10 steps (1 s, jitter assumed); the retry-budget token bucket holds at most 100 first-attempt-steps of tokens (the spec did not give a bucket depth).
- **Burn rates** use windows padded with healthy traffic at the base rate (`bad / (attempts + lam0 * (W - 240)) / (1 - SLO)`); the 30-day budget share is capped at 1,000%.
- **CPU alert** is evaluated inside the trigger window (60 s or the whole window if shorter), not over the whole run, otherwise a short trigger can never reach a 60 s mean.
- **Adaptive limit samples** use hold time plus queue age, without the 50 ms half-step bias, so minRTT and sampleRTT are comparable.
- **Controls.** Dependency timeout and the other Advanced values are stepped sliders over the spec's value lists; controls that do not apply (fixed L, Lmin, kappa, budget, trigger duration with no trigger) are disabled with "n/a"; deadline propagation is replaced by a text note under CoDel because CoDel's drops already cover it.
- **Matrix and readings.** Cells and notes marked `(unverified)` (Lambda reserved concurrency, Envoy circuit-breaker defaults, Resilience4j names, ECS Service Connect / App Mesh, Cloud Monitoring SLO function name, Sloth/Pyrra, Application Insights adaptive sampling) were kept with their tags and still need checking. The AWS Builders' Library author surname is flagged as from memory.
- **Not checked in a browser.** Type-check and production build pass; layout, chart rendering and interaction have not been viewed.