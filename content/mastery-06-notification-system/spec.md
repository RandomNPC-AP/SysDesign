# Spec: M06 · Design a Notification System

- **Slug / chapter id:** `mastery-06-notification-system` → `src/chapters/mastery/06-notification-system/` (`index.tsx`, `sim.ts`, `data.tsx`, `Simulator.tsx`).
- **Type:** Case Study → pressures `mastery-05-logs-and-queues` (consumer groups, offsets, visibility timeouts, DLQs and at-least-once are used as given).
- **Synthesized sources:** Alex Xu SDI Vol 1 Ch 10 Design a Notification System (APNs/FCM/SMS/email providers, notification log, retry, dedup, templates, settings, rate limiting, events tracking) · Nygard Release It! 2nd Ed Ch 4 (Integration Points, Unbalanced Capacities) · Vitillo UDS Ch 27 Downstream Resiliency (timeouts, retries, circuit breakers against third parties).
- **3-Lens angle:** FAANG = a broadcast to tens of millions must not delay 2FA codes; priority lanes are necessary but **not sufficient**, because both lanes spend one provider quota. Data/Infra = sent/delivered/opened/bounced events form a funnel built from at-least-once webhooks; dedup at send time and at count time are two different problems. SaaS = buy SNS/Twilio/SendGrid; your design is preferences, frequency caps, deliverability (Gmail's 0.3% spam threshold) and idempotency keys derived from content, not from the enqueue.
- **Overlap boundary (enforced):**
  - Consumer groups, offsets, commit timing, `max.poll.interval` eviction, poison pills and DLQs are `mastery-05-logs-and-queues`. Here the queue is a managed per-message queue (SQS-style); the visibility timeout appears only as "retry chain outlives the lease". No partition math, no `acks`/ISR.
  - "Non-idempotent multi-layer retries with fixed delay" (retry storm) is the `ddia-06-replication` RFC flaw. Retry *policy* appears in the simulator (immediate vs backoff vs `Retry-After`) only as its effect on a **shared provider quota**; no retry-storm RFC flaw.
  - Shared FIFO fan-out queue with CPU autoscaling and the celebrity mega-post head-of-line blocking are `mastery-04-news-feed`. Here head-of-line blocking is between **traffic classes with different deadlines** (OTP vs campaign), and the RFC flaw is a *pseudo-priority* field, not a shared FIFO.
  - Shuffle-sharding and AWS retries/jitter are readings already used. The AWS Builders' Library article used here ("Avoiding insurmountable queue backlogs") is a different article.
  - Load shedding, circuit breakers, adaptive concurrency and metastable failure as a theory are `mastery-23-overload-control`; reference only. Exactly-once, outbox and CDC are `mastery-17` / `mastery-19`; "derive the key from the business event" is the only dedup remedy taught.
  - Long-lived device connections, reconnect storms and presence are `mastery-08-chat-system`; Uber RAMEN and Netflix Zuul Push are deliberately not readings here.
  - RFC flaws must not repeat any in the Continuity Ledger (B1, B2, M01–M05).
- **Primitives used:** `ArchitectureCanvas` (controlled mode, presets, Advanced drawer, `renderPanel` with two Recharts charts), `TradeoffMatrix` (with `category`), `DesignDocCritique`, `ExerciseCard` (`estimate` + 3× `defend` + `mcq`).
- **Honesty rule:** Every latency and rate constant is **indicative**. Vendor figures marked *(verified Dec 2026)* were read from vendor docs in this session; *(unverified)* figures come from memory and must be checked or removed before shipping. The simulator is closed-form over one blast window; it is not an event-driven queueing simulation. The provider is modelled as a hard accepted-messages/s quota that answers 429 above it; real providers also throttle per device, per connection and per token, and may escalate penalties.

---

## 1. The Mental Model (Executive Brief)

### Core problem
A notification system turns **business events** ("password reset requested", "campaign X at 18:00") into **messages on third-party channels** (APNs, FCM, SMS aggregators, email relays) that you do not control, that each have their own quota, latency and failure semantics, and whose delivery you only learn about later through at-least-once callbacks.

| Concern | Transactional (OTP, security alert, receipt) | Promotional (campaign, digest, re-engagement) |
|---|---|---|
| Deadline | Seconds; useless after TTL (an OTP expires in 60–300 s) | Minutes to hours; stale after the moment passes |
| Volume shape | Steady, small, unpredictable per user | Huge bursts at a scheduled instant (broadcast, 08:00 local) |
| Loss tolerance | Near zero; fall back to another channel | Drop rather than send late |
| Duplicate tolerance | Two OTPs confuse users and burn SMS cost | Two promos cause unsubscribes and spam complaints |
| Preferences | Mostly mandatory (cannot opt out of security) | Opt-in, quiet hours, frequency caps, one-click unsubscribe |

Three facts drive every design decision: **(1)** the bottleneck is the provider quota, not your workers, so isolation must exist *at the quota*, not just in your queues; **(2)** every hop is at-least-once (producer retry, queue redelivery, provider retry, webhook redelivery), so dedup needs a key derived from the business event and placed at the right hop; **(3)** send rate is bounded, so a broadcast has a duration, and anything time-sensitive in it (an 08:00 "good morning", a live-event alert) is stale for the users at the end of the line.

### Why naive solutions fail at scale
1. **"One queue, one worker pool."** A 4M-user blast enqueued in 5 seconds sits in front of every OTP. At 10k accepted/s the OTP at the back waits ~400 s, past its 60 s TTL. Users retry login, producing more OTPs into the same queue.
2. **"Add a priority field."** A priority attribute on messages in one queue does nothing: workers receive the oldest batch, and sorting a batch of 10 cannot jump a 4M backlog. Priority needs separate queues (lanes) or a broker with real priority.
3. **"Separate lanes, done."** Both lanes call the same FCM project / APNs certificate / Twilio account. The marketing lane saturates the provider quota, the provider returns 429 to whoever calls next, and OTPs fail *without any queue backlog*. The fix is a per-provider token bucket with a reserved share for transactional traffic, or separate credentials/projects (Netflix RENO segments queues **and** processing clusters by priority).
4. **"Retry on 429."** Immediate retries spend worker time and turn a 40% reject rate into 2.5 attempts per delivered message; with immediate retries and 5 attempts, a 75% reject rate fails 24% of OTPs. Retries on a shared quota steal from the lane you care about.
5. **"Dedup with the message ID."** If the ID is a UUID minted at enqueue, a producer retry or a marketer pressing "send" twice creates a new ID, and dedup never matches. The key must be derived from the business event: `hash(user_id, event_id or campaign_id, channel, template_version)`.
6. **"Mark as sent after the provider returns 200."** A crash between provider accept and the dedup-mark write duplicates the send on redelivery, whatever dedup you have; you cannot commit atomically with APNs. And if the retry chain (backoff + `Retry-After`) is longer than the queue's visibility timeout, a second copy starts *while the first is still running*; both pass the dedup check (AWS calls this the fork-bomb). Heartbeats that extend the lease are the fix.
7. **"Delivered means seen."** APNs/FCM "accepted" means queued at the provider; APNs keeps only the latest notification per device while it is offline *(unverified)*; FCM collapsible messages are throttled to a burst of 20 per device with 1 refill every 3 minutes *(verified Dec 2026)*. The funnel's "delivered" count is a provider claim, deduplicated from at-least-once webhooks.
8. **"Quiet hours: send at 08:00."** Deferring everything to 08:00 local creates a scheduled blast per time zone, and the last users in the line receive a "good morning" at 08:42. Spread the release and attach a staleness TTL (Netflix RENO drops events older than a configured threshold).

### The 3 trade-offs interviewers actually probe
1. **Isolation: where does priority actually live?** *Mid-level:* "a high-priority queue for OTP." *Senior/Staff:* priority must exist at every shared resource on the path: queue, worker pool, **provider quota** (token bucket with transactional reservation, or separate provider projects/sender IDs), and the provider's own priority (APNs `apns-priority` 10 vs 5 *(unverified)*). Sizes the reservation from peak OTP rate, not average, and names a fallback channel (SMS after N seconds without delivery receipt) with its cost and duplicate risk.
2. **Throughput vs freshness for broadcasts.** *Mid-level:* "scale workers." *Senior/Staff:* the provider quota bounds broadcast duration (`N ÷ (Q − reserve)`), so computes it, then chooses: raise quota ahead of time (FCM allows +25% via console under conditions; larger needs a request), stagger by segment/time zone, collapse/replace per device, and drop past a staleness TTL. Knows Duolingo needed ~80× its normal per-second limit for 4M pushes in 5 s and redesigned the pipeline (batching 500 iOS / 250 Android per call) to get it.
3. **Dedup vs loss across at-least-once hops.** *Mid-level:* "Kafka/SQS exactly-once." *Senior/Staff:* lists the hops (producer → API → queue → worker → provider → device; provider → webhook → funnel), derives an idempotency key from the event, chooses mark-after-send (rare duplicates, no loss) for promos and an atomic claim with lease for OTPs, states the irreducible duplicate floor (crash after provider accept), sizes the dedup window from the longest redelivery gap, and dedups the funnel separately by `(notification_id, event_type)`.

---

## 2. Interactive Simulator Spec: "Notification Lab"

One canvas: an **auth service** emits OTPs at a steady rate while a **campaign scheduler** fires a broadcast of N users. Both go through the notification API (preferences, quiet hours, idempotency key) into either one shared FIFO queue or two lanes, then to send workers that call one push provider (APNs/FCM) with an accepted-messages/s quota Q. The user breaks it with a blast size, a provider quota, a topology switch and a dedup mode, and watches OTP p99, OTPs expired, blast duration, 429 rate and duplicate sends.

Fixed model assumptions (state in the canvas description): one provider; one blast that is enqueued at rate E starting at t = 0; OTP arrivals are steady at λo; marketing senders always have work during the blast (retries are re-queued with delay, freeing the sender); the provider accepts at most Q messages/s and rejects the rest with 429 uniformly at random across callers; send latency s is constant; backoff delays use their upper bound (no jitter averaging), so latencies are conservative.

### 2.1 Nodes

| id | label | kind | x | y | sublabel | failable |
|---|---|---|---|---|---|---|
| `otp-svc` | Auth service (OTP) | client | 6 | 25 | `{λo} OTP/s · TTL {ttlOtp} s` | no |
| `campaign` | Campaign scheduler | client | 6 | 72 | `{N} users · enqueued at {E}/s` | no |
| `notify-api` | Notification API | service | 26 | 48 | `prefs · quiet hours · key: {dedupMode}` | no |
| `dedup` | Dedup store | cache | 26 | 88 | `window {W_d} · mark after send` | no |
| `q-otp` | OTP lane | queue | 47 | 25 | `{otpBacklog} queued` · shared mode: `merged into shared FIFO` | no |
| `q-mkt` | Campaign lane | queue | 47 | 72 | `{mktBacklogPeak} peak` · shared mode label: `Shared FIFO` | no |
| `senders` | Send workers | service | 67 | 48 | `{M} in flight · {S}/s attempts` | no |
| `limiter` | Provider token bucket | service | 67 | 88 | `reserve {R}% for OTP` · `off` unless topology = reservation | no |
| `provider` | APNs / FCM | external | 90 | 35 | `quota {Q}/s · 429 {rej}%` | yes (click = provider outage) |
| `funnel` | Delivery events | storage | 90 | 78 | `sent / delivered / opened` | no |

`height = 420`. No `capacityQps`; `simulate` sets health and utilisation. Groups: none. `controls.partition` omitted. `controls.nodeFailure = true` (only `provider` is failable).

### 2.2 Edges

| id | from → to | async | label |
|---|---|---|---|
| `e-oa` | otp-svc → notify-api | no | `{λo}/s` |
| `e-ca` | campaign → notify-api | no | `{E}/s for {t_e} s` (idle when N = 0) |
| `e-ad` | notify-api → dedup | no | `check key` |
| `e-aqo` | notify-api → q-otp | yes | `OTP` (idle in shared mode) |
| `e-aqm` | notify-api → q-mkt | yes | `campaign` / shared mode: `everything` |
| `e-qos` | q-otp → senders | no | `wait {otpWait}` |
| `e-qms` | q-mkt → senders | no | `{G_m}/s` |
| `e-sl` | senders → limiter | no | `tokens` (idle unless reservation) |
| `e-sp` | senders → provider | no | `{A}/s attempts · {acc}/s accepted` |
| `e-pf` | provider → funnel | yes | `webhooks (at-least-once)` |

Edge state: `severed` when `provider` is down for `e-sp` and `e-pf`; `idle` as noted; otherwise `active`.

### 2.3 Controls (always visible: 5)

| # | Control | Type | Range / options | Default |
|---|---|---|---|---|
| 1 | OTP rate λo | built-in `qps` slider, unit `OTP/s` | 50 – 5,000, step 50 | 500 |
| 2 | Blast audience N | Slider, log steps | 0, 100k, 1M, 4M, 20M, 100M | 1M |
| 3 | Provider quota Q | Slider, log steps, unit `msgs/s` | 1,000, 2,500, 10,000, 12,500, 50,000, 200,000 | 10,000 (FCM default 600k/min) |
| 4 | Topology | Segmented | `Shared FIFO` · `Priority lanes` · `Lanes + quota reservation` | `Lanes + quota reservation` |
| 5 | Dedup key | Segmented | `Off` · `Per-enqueue UUID` · `Derived from event` | `Derived from event` |

Plus built-in click-to-fail on `provider`.

### 2.4 Advanced drawer (`<details>`, collapsed; three sub-groups)

**Senders & quota**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Blast enqueue rate E | Slider, log steps | 10k, 100k, 800k, 2M msgs/s | 100k | Backlog peak |
| Marketing sender concurrency M | Slider, log steps | 50, 200, 800, 2,000, 8,000 in flight | 800 | Attempt rate S |
| Send latency s | Slider (ms) | 20, 50, 80, 200 | 50 | S, latency |
| OTP reserve R | Slider (% of Q) | 5, 10, 20, 40 | 20 | Reservation mode |

**Retries & at-least-once**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Retry on 429 | Segmented | `Immediate` · `Exp backoff` · `Honor Retry-After` | Exp backoff | Latency, expiry, lease overrun |
| Max attempts n | Slider | 3, 5, 8, 15 | 5 | Fail rate |
| Backoff base b | Slider (ms) | 100, 500, 1,000 | 500 | Latency |
| Visibility timeout V | Slider (s) | 10, 30, 60, 300 | 300 | Concurrent copies |
| Heartbeat extends lease | Toggle | on / off | on | Concurrent copies |
| Upstream duplicate rate u | Slider (%) | 0, 0.5, 2, 10 | 0.5 | Duplicates (double-click, producer retry) |
| Upstream duplicate gap g_u | Slider | 5 s, 60 s, 15 min, 2 h | 60 s | Dedup window coverage |
| Dedup window W_d | Slider | 1 min, 10 min, 1 h, 24 h | 1 h | Coverage |
| Worker crash rate c | Slider (%) | 0, 0.1, 1 | 0.1 | Duplicate floor |

**Freshness**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| OTP TTL | Slider (s) | 30, 60, 300 | 60 | Expired OTPs |
| Campaign staleness TTL | Slider | off, 15 min, 1 h, 6 h | off | Dropped stale |

### 2.5 State rules and math (pure, deterministic, bounded)

Closed-form plus one fixed 12-step iteration. `simulate = makeSimulate(params)` memoized on params. Every output goes through `finite()`.

**Constants (indicative)**
```
RA_S          = 30          // Retry-After wait; FCM rejects "until the next minute", mean ~30 s
BACKOFF_CAP_S = 30
TIME_MAX_S    = 604_800     // 7 d; label ">7 d (saturated)"
COUNT_MAX     = 1e10        // label ">10B"
EPS           = 1e-9
ITER          = 12          // fixed-point iterations for p (converges well within 12 for these ranges)
```

**Step 0: helpers**
```
S        = M * 1000 / s_ms                                  // marketing attempt capacity, msgs/s
Qe       = provider failed ? 0 : Q
d(i)     = policy == immediate ? 0
         : policy == backoff   ? min(b_ms/1000 * 2^(i-1), BACKOFF_CAP_S)
         :                       RA_S                       // i = 1..n-1, delay before attempt i+1
proc(k)  = k * s_ms/1000 + sum_{i=1}^{k-1} d(i)              // time from receive to the k-th attempt's response
fits(T)  = max k in [0, n] with proc(k) <= T                // attempts that complete within T (0 if s > T)
k99(p)   = p >= 1 ? 1 : p <= 0 ? Infinity-label : ceil(ln(0.01) / ln(1 - p))   // attempts for 99% success
fail(p)  = p >= 1 ? 0 : (1 - p)^n                           // exhausts n attempts -> DLQ
t_e      = N > 0 ? N / E : 0                                 // enqueue duration of the blast
```
`k99` is never returned as Infinity: when `p <= 0` or `k99 > n`, OTP p99 displays `failed (>{n} attempts)` and latency uses `proc(n)` for charts.

**Step 1: acceptance probability and goodput per topology**
```
shared:
  A     = N > 0 ? S : λo                     // during the blast the shared pool is always busy
  p     = A > 0 ? min(1, Qe / A) : 1
  G     = min(S, Qe)                          // accepted msgs/s for the whole queue
  p_o   = p ; p_m = p
lanes (no reservation):
  A_m   = N > 0 ? S : 0
  p     = 1; repeat ITER: A_o = λo * (1 - (1-p)^n) / max(p, EPS); p = min(1, Qe / max(A_m + A_o, EPS))
  p_o   = p ; p_m = p
  otpAcc= λo * (1 - fail(p));  G_m = min(p * A_m, max(Qe - otpAcc, 0))
reservation:
  otpAcc= min(λo, Qe);  p_o = λo > 0 ? otpAcc / λo : 1     // limiter grants OTP first; no 429s
  G_m   = N > 0 ? min(S, Qe * (1 - R/100), max(Qe - otpAcc, 0)) : 0
  p_m   = 1  ;  A = otpAcc + G_m
rejRate  = 1 - (accepted / max(attempts, EPS))              // shown as 429 %
amplif   = 1 / max(p_m, 1e-3)                               // attempts per delivered message, label ">1000x" at clamp
```

**Step 2: blast duration and campaign staleness**
```
shared:       T_blast = N > 0 ? (G - λo > 0 ? max(t_e, N / (G - λo)) : TIME_MAX_S) : 0
lanes / res:  T_blast = N > 0 ? (G_m > 0 ? max(t_e, N / G_m) : TIME_MAX_S) : 0
T_blast = min(T_blast, TIME_MAX_S)          // label ">7 d (never finishes)" at the clamp
staleDrop = ttlMkt != off && T_blast > ttlMkt ? 1 - ttlMkt / T_blast : 0     // fraction of N dropped as stale
```

**Step 3: OTP latency and expiry**
```
shared:
  B_peak = N > 0 ? max(0, (E + λo - G) * t_e) : 0           // msgs ahead of an OTP at the end of enqueue
  W_pk   = G > 0 ? min(B_peak / G, TIME_MAX_S) : TIME_MAX_S
  qExp   = W_pk > ttlOtp ? 1 - ttlOtp / W_pk : 0            // share of blast window where queue wait > TTL (triangular wait profile)
lanes / res:
  B_peak_otp = 0 ; W_pk = 0 ; qExp = 0                      // dedicated OTP lane, dedicated OTP senders
retry part (all):
  rExp   = p_o >= 1 ? 0 : (1 - p_o)^fits(ttlOtp)          // retry-chain expiry, independent of queue wait (fits = 0 -> 1)
  otpExp = 1 - (1 - qExp) * (1 - rExp)                      // OTPs expired or failed during the blast window
  otpP99 = W_pk + proc(min(k99(p_o), n))                    // displayed "failed" if k99 > n
  otpExpCount = min(λo * max(T_blast, 60) * otpExp, COUNT_MAX)
```
With `N = 0` the window is 60 s, so the OTP metrics still show the effect of quota alone.

**Step 4: duplicates (send-time dedup)**

The dedup store is written **after** a successful send (how most teams build it). Four duplicate sources, per message:
```
dupUp   = u * (dedupMode == derived && g_u <= W_d ? 0 : 1)          // upstream re-trigger: new UUID never matches
dupAck  = (c/2) * (dedupMode == off || V > W_d ? 1 : 0)             // crash after mark, before queue delete: same message id
dupFloor= c/2                                                       // crash after provider accept, before mark: unavoidable
leaseRun= !heartbeat && proc(n) > V                                 // retry chain can outlive the visibility timeout
dupVis  = leaseRun ? (1 - p_m)^max(fits(V), 1) : 0                  // messages still retrying at V get a concurrent copy; both pass the check
forkMax = leaseRun ? min(floor(proc(n) / V), 10) : 0                // max concurrent copies of the slowest messages (display only)
dupRate = min(dupUp + dupAck + dupFloor + dupVis, 1)                // per-message probability of >= 1 extra send
dupCount= min(N * dupRate, COUNT_MAX)                                // per blast
```
For OTPs use `p_o` in `dupVis`. Display `dupFloor` separately as "irreducible floor (crash after provider accept)".

**Step 5: provider outage (`provider` failed)**
`Qe = 0`: `p = 0`, `G = G_m = 0`, `T_blast = TIME_MAX_S`, `otpExp = 1`, every lane accumulates; events explain the fallback (SMS channel for OTP, second provider) and that campaign traffic should be paused, not retried.

**Bounds at slider extremes.** `N = 100M, Q = 1,000, shared`: `G - λo` can be ≤ 0 (λo up to 5,000) → `T_blast = TIME_MAX_S` label, `W_pk` clamp. `λo = 5,000, Q = 1,000, reservation`: `p_o = 0.2`, `G_m = 0` (`Qe - otpAcc = 0`) → blast "never finishes", event says OTP alone exceeds quota. `M = 8,000, s = 20 ms`: `S = 400k`, `p = 0.0025` in lanes → `k99 = 1,840 > n` → "failed", `amplif = 400` fine. `policy = immediate, V = 10`: `proc(n) ≤ 15 × 0.2 = 3 s < V` → `leaseRun = false`. All divisions use `max(·, EPS)`; `ln(1 - p)` is evaluated only for `0 < p < 1`.

### 2.6 Metrics row (`CanvasMetric[]`, ≤ 8)

| Label | Value | Tone |
|---|---|---|
| OTP p99 | `{otpP99}` or `failed (>{n} attempts)` | ok `< 5 s`, warn `< TTL`, bad `≥ TTL` or failed |
| OTPs expired / failed | `{otpExp}%` · `{otpExpCount}` during blast | ok `< 0.1%`, warn `< 1%`, bad otherwise |
| Blast duration | `{T_blast}` · `last user at +{T_blast}` | ok `< 10 min`, warn `< 1 h`, bad otherwise |
| Provider 429 rate | `{rejRate}%` · `{amplif}× attempts per delivery` | ok `< 1%`, warn `< 20%`, bad otherwise |
| Queue ahead of OTP | `{B_peak} msgs · {W_pk}` (shared) or `0 (own lane)` | ok 0, bad `W_pk ≥ TTL` |
| Duplicate sends / blast | `{dupCount}` (`{dupRate}%`) · floor `{dupFloor}%` | ok `≤ floor`, warn `< 1%`, bad otherwise |
| Dropped as stale | `{staleDrop × N}` or `off` | neutral; warn when > 0 (it is a choice) |
| Provider goodput | `{accepted}/s of {Q}/s` | ok; bad when provider down |

Each `hint` states the formula in one line (e.g. `B_peak / G: messages ahead ÷ accepted rate`).

### 2.7 `renderPanel`
Two small Recharts charts:
1. **OTP latency vs time in the blast window** (60 points over `max(T_blast, 60)` s): shared mode uses the triangular wait profile (`0 → W_pk` at `t_e`, back to `0` at `T_blast`) plus `proc(k99)`; lanes modes are flat at `otpP99`. Dashed `ReferenceLine` at OTP TTL. Clamp y at `2 × ttlOtp` with a `>` label when exceeded.
2. **Provider quota split** (stacked bar, one bar per topology, computed for the current params so the user can compare without switching): OTP accepted, campaign accepted, 429-rejected attempts (rose), unused quota. This is the picture that shows "lanes without reservation" still feeding 429s to OTP.

### 2.8 Events (each failure explains why)
Emit exactly the ones that apply:
- shared and `W_pk > 0`: `Shared FIFO: an OTP enqueued at t = {t_e}s waits behind {B_peak} campaign messages; at {G}/s accepted that is {W_pk}. Priority must be a separate lane, not a field on the message.`
- `qExp > 0`: `{otpExp}% of OTPs arriving during the blast expire before delivery (TTL {ttlOtp} s). Users retry login and add more OTPs to the same queue.`
- lanes and `p_o < 1`: `Lanes isolate the queues but not the quota: campaign senders attempt {A_m}/s against {Q}/s, so {rejRate}% of all calls, OTPs included, get 429. Reserve quota for OTP with a token bucket or use a separate provider project.`
- `policy == immediate` and `p < 1`: `Immediate retries: {amplif}× attempts per delivered message, and {n} attempts are spent in {proc(n)} s, so {fail}% of OTPs exhaust retries.`
- reservation and `λo > Qe × R/100`: `OTP rate exceeds the reserve ({R}% of Q); OTP still goes first but the campaign slows to {G_m}/s.`
- reservation and `G_m == 0` with `N > 0`: `OTP traffic uses the whole quota: the blast never finishes. Raise the quota before the event or move OTP to SMS.`
- `T_blast > 600`: `Broadcast takes {T_blast} at {G_m}/s: the quota, not the workers, sets the duration. Stagger by segment or time zone, collapse per device, or request quota ahead of time.`
- `staleDrop > 0`: `{staleDrop}% of the audience would receive this after {ttlMkt}; dropped instead (staleness filter).`
- `dedupMode == uuid` and `u > 0`: `Per-enqueue UUID: a re-triggered campaign gets new IDs, so {u}% of users get it twice. Derive the key from (user, campaign, channel).`
- `dedupMode == derived` and `g_u > W_d`: `Dedup window {W_d} is shorter than the re-trigger gap {g_u}: the key has expired when the duplicate arrives.`
- `leaseRun`: `Retry chain ({proc(n)} s) outlives the visibility timeout ({V} s): {dupVis}% of messages get a concurrent copy (up to {forkMax}) that passes the dedup check because the first has not marked yet. Extend the lease with heartbeats.`
- `c > 0`: `Floor: {dupFloor}% duplicates from crashes after the provider accepted but before the dedup mark. No key can fix this: the provider and your store cannot commit atomically.`
- provider down: `Provider unavailable: every lane accumulates. Fail OTP over to SMS or a second provider; pause campaigns rather than retrying them.`

### 2.9 Failure presets (buttons above the canvas; each sets canvas state + params, resets all else to defaults)

| Preset (name) | Real incident / trap | Settings | What the user sees |
|---|---|---|---|
| **Super Bowl blast, one queue** | Duolingo 2024: 4M pushes in ~5 s, ~80× their normal per-second limit | N 4M · E 800k · Q 10k · Shared FIFO · λo 500 · M 800 · s 50 ms | `B_peak ≈ 3.95M`, `W_pk ≈ 395 s`, 85% of OTPs in the 421 s window expire (~179k). Switch to Priority lanes: queue wait 0 but `p ≈ 0.59` (41% 429s); 1.1% of OTPs exhaust 5 attempts, so OTP p99 reads `failed`. Switch to reservation: OTP 0.05 s, blast 500 s. |
| **Lanes, shared quota** | Interview trap: "we added a priority queue, why are OTPs still failing?" | Priority lanes · Immediate retry · n 5 · Q 10k · M 2,000 · s 50 ms · N 4M | `S = 40k`, `p ≈ 0.24`: ~76% of calls 429, ~4× amplification, ~25% of OTPs exhaust 5 immediate attempts in 0.25 s. Reservation fixes it without touching the queue. |
| **Retry chain outlives the lease** | AWS "fork-bomb": consumer slower than visibility timeout | Priority lanes · Honor Retry-After · n 8 · V 30 s · heartbeat off · dedup Per-enqueue UUID · N 4M · M 800 | `p_m ≈ 0.59`, `proc(8) ≈ 210 s > 30 s`, `fits(30) = 1`: ~41% of messages get a concurrent copy (up to 7), ~1.6M duplicate pushes. Heartbeat on: back to the floor. |
| **08:00 quiet-hours release** | "Hold until 08:00 local" without spreading or TTL | N 20M · E 2M · Q 10k · reservation (R 20%) · staleness off | `G_m = 8k/s`, blast 2,500 s: the last user gets the 08:00 digest at 08:42. Set staleness 15 min: 64% dropped. The lesson is to spread the release over the quiet-hours exit window and to size Q, not to add workers. |

Reset (built-in) calls `onReset` to restore defaults. Presets show a one-line caption of the incident under the buttons.

---

## 3. Cloud & Open-Source Deep Comparison (`<TradeoffMatrix />`)

Axis: **delivery providers and their quotas, priority, dedup/collapse and feedback**. This is new: queue internals (M05) and fan-out primitives (M04) are not re-matrixed; SQS and Pub/Sub appear only in notes as the lane substrate. `category` values: `Push`, `SMS`, `Email`, `Orchestration`. Prices are omitted from cells; notes carry structural cost gotchas.

### 3.1 Criteria

| key | label | kind | unit | higherIsBetter | description |
|---|---|---|---|---|---|
| `channel` | Channel | text | | | Push / SMS / email / multi |
| `rateLimit` | Rate limit | text | | | The quota that bounds a broadcast |
| `priority` | Priority / isolation | text | | | What the service gives you to protect urgent traffic |
| `dedup` | Dedup / collapse | text | | | Provider-side duplicate suppression or replace-by-key |
| `feedback` | Delivery feedback | text | | | How you learn delivered / bounced / invalid token |
| `broadcast` | Native broadcast | boolean | | | Topic/segment send without your own fan-out |
| `ops` | Ops ease | rating | | true | 5 = nothing to run; 1 = you run the MTA / gateway |

### 3.2 Options

| id | name | provider | category | channel | rateLimit | priority | dedup | feedback | broadcast | ops |
|---|---|---|---|---|---|---|---|---|---|---|
| `sns-push` | Amazon SNS (mobile push + SMS) | aws | Push | Push, SMS | Publish: 30,000 msg/s us-east-1, 9,000 us-west-2/eu-west-1, down to 300 in smaller regions; SMS 20 msg/s transactional and 20 promotional *(verified Dec 2026)* | None built in; separate topics/apps per class | FIFO topics dedup 5 min, but mobile push endpoints are standard *(unverified)* | Delivery-status logging to CloudWatch; endpoint disabled on invalid token *(unverified)* | true | 5 |
| `ses` | Amazon SES | aws | Email | Email | Sandbox 200 / 24 h and 1/s; production rate per account, per recipient *(verified Dec 2026)* | Separate configuration sets / dedicated IPs | None | Bounce/complaint/delivery events via SNS/EventBridge; account review on high bounce/complaint *(thresholds unverified)* | false | 4 |
| `anh` | Azure Notification Hubs | azure | Push | Push (APNs/FCM/WNS) | Included pushes: Free 1M, Basic 10M, Standard 10M per month; active devices 500 / 200k / 10M *(verified Dec 2026; Standard pushes cell garbled on the page, confirm)* | Tags / separate hubs | None | Per-message telemetry (Standard) *(unverified)* | true | 5 |
| `acs` | Azure Communication Services | azure | SMS | SMS, Email | Email custom domain 30/min and 100/h per subscription by default; toll-free SMS 200/min, short code 6,000/min per number *(verified Dec 2026)* | Separate numbers / sender IDs | None | Event Grid delivery reports | false | 4 |
| `fcm` | Firebase Cloud Messaging | gcp | Push | Push (Android, iOS via APNs, web) | 600k msgs/min per project default (429 `QUOTA_EXCEEDED` until next minute); 240/min and 5,000/h per Android device *(verified Dec 2026)* | Message priority high/normal *(unverified)*; separate projects | Collapse key: burst 20 per device, 1 refill per 3 min *(verified Dec 2026)* | Send response only; delivery data via BigQuery export *(unverified)* | true | 5 |
| `cloud-tasks` | Cloud Tasks + Pub/Sub (lanes) | gcp | Orchestration | Your own senders | Queue `maxDispatchesPerSecond` / `maxConcurrentDispatches` *(unverified max)* | One queue per class with its own dispatch rate | Task name dedup *(unverified window)* | Your code | false | 4 |
| `novu` | Novu (self-hosted) | oss | Orchestration | Multi (push, SMS, email, in-app) | Your providers' limits | Workflows, digest, per-channel steps *(unverified)* | Transaction id per trigger *(unverified)* | Activity feed from provider webhooks | true | 2 |
| `gorush` | Gorush (push gateway) | oss | Push | Push (APNs/FCM) | Your APNs/FCM quotas; worker/queue count configurable *(unverified)* | None (run one instance per class) | None | Logs / Prometheus metrics | false | 2 |
| `postfix` | Self-hosted MTA (Postfix + own IPs) | oss | Email | Email | IP reputation; Gmail requires spam rate < 0.3% and one-click unsubscribe above 5,000/day *(verified Dec 2026)* | Separate IP pools per class | None | Bounce parsing yourself (VERP) | false | 1 |

### 3.3 Notes (expandable per row; render all)

- **Amazon SNS:** Publish quotas are per account per region and vary 100× by region (30,000 msg/s in us-east-1 vs 300 in "all other" regions) *(verified)*, so a multi-region design that "fails over" a broadcast to a small region hits a wall. SMS is 20 msg/s transactional and 20 promotional by default, with a 1.00 USD default monthly spend limit *(verified)*: the first SMS fallback storm stops at the spend limit, silently. Message size 256 KiB default, configurable up to 1 MiB *(verified)*. FIFO topics: 300 msg/s per message group, 3,000 msg/s or 20 MB/s per topic *(verified)*. AWS Pinpoint's engagement features are being retired in favour of AWS End User Messaging *(unverified: check dates)*.
- **Amazon SES:** Quotas count recipients, not messages; 50 recipients per message; 10 MB (v1) or 40 MB (v2/SMTP) per message *(verified)*. Sandbox until you request production. Bounce and complaint rates drive account review and pause *(thresholds unverified; check the monitoring page)*. Maintain your own suppression list as well as the account-level one, because a hard bounce re-sent from a retry is a reputation hit.
- **Azure Notification Hubs:** Tier sets included pushes and active devices (Free 500, Basic 200k, Standard 10M devices) *(verified)*; scheduled push, bulk import and multi-tenancy are Standard only *(verified)*. Hubs per namespace 100 *(verified)*. A hub forwards to APNs/FCM, so their per-device and per-project throttles still apply underneath; the hub does not lift them.
- **Azure Communication Services:** Default email limits are tiny (30 per minute / 100 per hour per subscription on custom domains, 5 / 10 on Azure-managed domains) *(verified, page updated 2026-09-23)*; high volume (1–2M/h) needs a request and a failure rate under 1% *(verified)*. SMS: toll-free 200/min, short code 6,000/min per number, alphanumeric sender 600/min per resource; 429s are queued, not dropped *(verified)*. Budget the quota request into the launch plan.
- **Firebase Cloud Messaging:** 600k messages/min per project (messages, not requests; quota minutes are not clock-aligned); increases of up to 25% via console only if you sustain ≥ 80% for 5 consecutive minutes with < 5% client errors *(verified)*. Per Android device: 240/min and 5,000/h; collapsible messages: burst 20 per device, refill 1 per 3 minutes, excess delayed not dropped *(verified)*. Topics: ≤ 2,000 topics per app instance, 3,000 subscribe QPS per project, ≤ 1,000 concurrent fan-outs per project, and topic fan-out quota is not adjustable *(verified)*. A per-project quota is why separate projects (OTP vs marketing) is a real isolation lever. TTL maximum 28 days *(unverified)*.
- **Cloud Tasks + Pub/Sub:** GCP has no first-party SMS/email sender, so the GCP design is lanes (Cloud Tasks queues with per-queue dispatch rate as a built-in per-provider limiter) + FCM + a third-party SMS/email vendor. The per-queue rate limit is the reservation mechanism in managed form. Task-name dedup holds names for a period after deletion *(unverified)*.
- **Novu:** Open-source notification orchestration (workflows, preferences, digest, in-app inbox) over your providers. You still own the providers' quotas and the reservation; the product gives preferences and digests, not isolation. Licence and self-host feature split should be checked before choosing *(unverified)*.
- **Gorush:** A small Go push gateway in front of APNs/FCM with configurable workers and queue size. Run separate instances (and separate credentials) per class if you want isolation; it does no dedup.
- **Self-hosted MTA:** Every message is a deliverability decision. Gmail: above 5,000 messages/day to Gmail you need SPF, DKIM and DMARC, one-click unsubscribe (`List-Unsubscribe-Post`) on marketing mail, and a spam rate below 0.3% (target < 0.1%); quota errors return SMTP 4.7.28 and want a ≥ 10 min pause *(verified)*. Warm new IPs; split transactional and marketing IPs so a campaign complaint spike does not block password resets.
- **APNs (no row: not a cloud service, but under every push row):** HTTP/2 provider API, `apns-priority` 10 (immediate) vs 5 (power-considerate), `apns-collapse-id`, `apns-expiration`, 4 KB payload, and only the last notification stored per device while offline *(all unverified: the Apple docs page did not render in this session)*.
- **Twilio (no row):** Per-number-type MPS (long code / 10DLC / toll-free / short code) and a send-queue time limit *(unverified: Twilio's rate-limit page 404'd in this session)*. The lesson holds: SMS throughput is bought per sender number, so OTP-over-SMS capacity is a number-provisioning decision.

Footnote: `Indicative; verify against current vendor docs. "Verified Dec 2026" means read from the vendor's documentation on the build date; unmarked or (unverified) cells need a check.`

---

## 4. AI-Systems Angle (concise; render in the Cloud & AI tab)

- **LLM provider rate limits are the provider quota here.** An LLM gateway calling one provider account has RPM/TPM limits that return 429; a batch evaluation job and a user-facing chat share them exactly like a campaign and OTPs share FCM. Separate queues are not enough: reserve quota per class with a token bucket keyed by provider account, or split accounts/projects.
- **Batch lane vs interactive lane.** Providers' asynchronous batch APIs (lower price, hours-scale completion) are the marketing lane; keep interactive traffic off the batch path and never let a backfill drain the interactive budget.
- **Agents that send notifications.** An agent tool call `send_email(to, body)` retried after a timeout sends twice. Derive the idempotency key from the agent step (`run_id, step_id, tool`), not from a UUID generated per call, and mark after the provider accepts, accepting the same irreducible floor.
- **Personalised content generation.** LLM-rendered notification copy adds a slow, failure-prone render step before send; render ahead of the blast (cache by segment and template version) so the provider quota, not the model, bounds the broadcast, and give rendered content the same staleness TTL as the send.
- **Send/hold decisions are models.** LinkedIn's ATC decides per member whether to send now, batch into a digest, or switch channel; in AI products that decision layer (ranking, frequency caps, fatigue models) is where notification volume is actually controlled, and its eval is unsubscribe and complaint rate, not CTR alone.

---

## 5. Flawed Design Doc Exercise

### 5.1 The RFC (≈300 words; render with `DesignDocCritique`, `storageKey: 'mastery-06-notification-system-rfc'`)

```ts
doc: {
  title: 'RFC-311: Unified Notification Service for Security Alerts and Campaigns',
  author: 'Daniel Okafor, Growth Platform',
  status: 'In review',
  date: '2026-11-24',
  reviewers: ['Identity', 'Lifecycle Marketing', 'SRE'],
  sections: [
    { heading: 'Context', blocks: [{ type: 'p', content: [
      'Login codes, security alerts and marketing campaigns are sent by three separate services today. ',
      'Each has its own templates, provider credentials and opt-out handling, and users receive inconsistent messages. ',
      'This RFC merges them into one Notification Service with one API and one delivery pipeline.'
    ]}]},
    { heading: 'Pipeline', blocks: [{ type: 'p', content: [
      'Callers POST a notification with a user id, template id and channel to the Notification API. ',
      'The API resolves preferences and renders the template, then enqueues a send job on a single SQS queue. ',
      { text: 'Each job carries a priority field, and workers sort every received batch so that login codes are sent before campaign messages. ', flawId: 'pseudo-priority' },
      'Workers scale on queue depth between 20 and 400 tasks.'
    ]}]},
    { heading: 'Providers', blocks: [{ type: 'list', items: [
      [ { text: 'Push goes through our existing Firebase project for all message types; its default quota of 600,000 messages per minute is twenty times our average send rate, so no throttling is needed. ', flawId: 'shared-quota' } ],
      [ 'SMS uses Twilio and email uses SES, each behind a small client with a five-second timeout. ' ],
      [ 'Invalid push tokens returned by the provider are deleted from the device table. ' ]
    ]}]},
    { heading: 'Duplicates and preferences', blocks: [{ type: 'p', content: [
      { text: 'The API assigns each notification a new UUID, and workers skip any job whose UUID is already recorded in Redis for 24 hours. ', flawId: 'uuid-dedup' },
      'Users can opt out per category, and security alerts ignore opt-outs. ',
      { text: 'Campaign messages that fall in a user\'s quiet hours are re-enqueued with a delay so they are delivered at 08:00 local time. ', flawId: 'quiet-hours-wave' },
      'Delivery and open webhooks are written to the analytics warehouse for the campaign funnel.'
    ]}]}
  ]
}
```
(Word count ≈ 300. Keep plain segments of similar length to the flaw segments so that no sentence stands out.)

### 5.2 Flaws and Staff-level review comments

| id | severity | category | location | Flaw |
|---|---|---|---|---|
| `pseudo-priority` | critical | Priority isolation | Pipeline, sentence 3 | A priority field sorted within a received batch (≤ 10 messages) cannot jump a backlog; OTPs wait behind every queued campaign message |
| `shared-quota` | critical | Provider quota | Providers, bullet 1 | One Firebase project for all classes, sized on *average* rate: a campaign blast saturates the project quota and login codes get 429s even with separate queues |
| `uuid-dedup` | major | Idempotency | Duplicates, sentence 1 | Dedup key minted per enqueue: producer retries and campaign re-triggers get fresh UUIDs, so the 24 h window never matches the duplicates that matter |
| `quiet-hours-wave` | major | Scheduling / freshness | Duplicates, sentence 3 | Deferring to exactly 08:00 local creates a synchronized per-time-zone blast with no staleness TTL; the "morning" message reaches the tail of the line late, and the wave competes with morning logins |

**Comments (Staff reviewer; `fix` is the collapsible "Suggested fix"):**

1. **`pseudo-priority`:** "SQS hands each worker the oldest messages it can find, up to 10 per receive. Sorting those 10 by priority changes the order of 10 messages; it does not move a login code past the 2 million campaign messages enqueued before it. At 10k sends/s a 2M-user campaign puts every login code ~200 s behind, past a 60 s code TTL, and users who retry login create more codes behind the same backlog. Scaling on queue depth makes it worse: depth is huge, workers max out, and they all hit the provider quota." **Fix:** "Separate queues per class (transactional, campaign; optionally bulk/digest), each with its own worker pool so campaign workers cannot starve OTP workers. Alarm on *age of oldest message* per lane against that lane's deadline (OTP: 10 s; campaign: 30 min), not on depth."
2. **`shared-quota`:** "The quota is per Firebase project and counts messages, and the comparison uses the *average*. A 4M-user campaign at our sender concurrency attempts ~16k/s against a 10k/s quota; ~40% of calls get 429 `QUOTA_EXCEEDED` until the next minute, and the provider does not know a login code from a coupon. Separate queues will not help, because they share this quota. The '20× average' headroom is what lets campaigns be sent fast, which is exactly what consumes it." **Fix:** "Put a per-provider token bucket in front of every send with a reserved share for transactional traffic (OTP first; campaign capped at Q − reserve), or move OTP to its own Firebase project so the quota is physically separate. Request quota increases ahead of large campaigns (console increases are capped at +25%), honour 429 with backoff in the campaign lane only, and fail OTP over to SMS when push is throttled."
3. **`uuid-dedup`:** "The UUID is created inside the API, so the dedup only catches SQS redelivery of the *same job*. The duplicates users see come from upstream: the identity service retries a POST after a timeout, or a marketer clicks 'send' twice an hour apart; each creates a new UUID and the 24 h window is useless. Also, the Redis record is written after the provider call (it has to be, or a crash loses the message), so a crash between send and write still duplicates: say that floor out loud." **Fix:** "Accept a caller-supplied `Idempotency-Key` and derive one when absent: `hash(user_id, event_id or campaign_id, channel, template_version)`. Store the API response by key (Stripe-style) so retries return the original result. Size the window from the longest legitimate re-trigger gap; for OTPs use an atomic claim with a lease longer than the retry chain. Dedup the funnel separately by `(notification_id, event_type)`, because provider webhooks are also at-least-once."
4. **`quiet-hours-wave`:** "Every campaign held overnight in a time zone is released at 08:00:00 local, so a 20M-user zone becomes a 20M-message blast at one instant. With 8k/s of campaign quota after the OTP reserve, the last user receives the 08:00 message around 08:42, while the same minute is peak morning login, so the wave competes with OTPs for the provider. There is also no expiry: a 'flash sale ends at 09:00' delayed past 09:00 is still sent." **Fix:** "Schedule the release across the user's preferred window (e.g. 08:00–10:00, hashed by user id) at a rate the reserved quota supports; give every campaign a staleness TTL and drop, not send, past it; apply a per-user frequency cap and collapse superseded messages (`collapse_key` / `apns-collapse-id`)."

(Flaw numbers are indicative; recompute them in the review text if RFC inputs change.)

---

## 6. Interview Drills & Back-of-the-Envelope Calculator

### 6.1 Estimation exercise (`kind: 'estimate'`, id `mastery-06-notification-system-broadcast-sizing`, difficulty `core`)

**Prompt:** "Product wants a push broadcast to 50M users to finish within 10 minutes of a live event. Push goes through one FCM project (default quota 600k messages/min). Login OTPs peak at 2,000/s and must keep p99 under 5 s, so you reserve 2,500/s of the quota for them. A send call takes 80 ms. Before your fix, the broadcast was enqueued at 500k/s into the same FIFO queue as OTPs. Worker crashes redeliver 0.2% of jobs after the send already happened."

**Givens:** 50M audience · 10 min target · quota 600k/min = 10,000/s · OTP reserve 2,500/s · 80 ms per send · enqueue 500k/s into a shared FIFO (old design) · 0.2% post-send redelivery.

| Input id | Label | Unit | Answer | Tolerance | Hint |
|---|---|---|---|---|---|
| `required` | Send rate needed to finish in 10 min | msgs/s | 83,333 | 1.2 | 50M ÷ 600 s. Compare with the quota. |
| `duration` | Actual broadcast duration with the OTP reserve | minutes | 111 | 1.3 | Campaign gets 10,000 − 2,500 = 7,500/s. |
| `inflight` | Concurrent in-flight sends to sustain the campaign rate | in-flight | 600 | 1.3 | Little's law: rate × latency = 7,500 × 0.08 s. |
| `otpwait` | Old design: OTP wait at the end of enqueue | seconds | 4,920 | 1.5 | Enqueue takes 50M ÷ 500k = 100 s. Backlog grows at 500k + 2k − 10k per second. Divide the peak by 10k/s. |
| `dups` | Duplicate pushes per broadcast from post-send redelivery | pushes | 100,000 | 1.3 | 0.2% × 50M. Dedup cannot catch these if the mark is written after the send. |

**Solution (step-by-step check):**
1. Required rate `50,000,000 ÷ 600 = 83,333/s`, i.e. **8.3× the default quota**. Console increases are at most +25% (to 12,500/s), so "10 minutes" needs a quota request weeks ahead or is not feasible; say so in the interview.
2. Duration: `50M ÷ 7,500 = 6,667 s ≈ 111 min`. With a +25% increase (12,500/s, campaign 10,000/s): 83 min. Options: segment the audience (the live-event fans first), collapse per device, accept a 2 h tail, or drop past a staleness TTL.
3. Concurrency: `7,500 × 0.08 = 600` in-flight calls (HTTP/2 multiplexing makes this a handful of connections). Workers are not the bottleneck; more workers only produce more 429s.
4. Old design: `t_e = 100 s`; backlog `(500,000 + 2,000 − 10,000) × 100 = 49.2M`; wait `49.2M ÷ 10,000 = 4,920 s ≈ 82 min`. Every OTP issued in the window expires.
5. Duplicates: `0.002 × 50M = 100,000` users get it twice: the irreducible floor of mark-after-send. Lower it with fewer crashes (graceful drain on deploy) and per-device collapse keys, not with a longer dedup window.

### 6.2 Defend exercises (`kind: 'defend'`; ids prefixed `mastery-06-notification-system-`; `minWords` 80)

**D1: `lanes-not-enough` (difficulty `core`), "We added a priority queue. OTPs still fail during campaigns."** Prompt: "After last quarter's incident, you split OTPs and campaigns into separate SQS queues with separate workers. During yesterday's campaign, the OTP queue was empty but 30% of login codes were never delivered. Explain and fix." Rubric (criterion: Staff signal / mid-level contrast / red flag):
- *Find the shared resource:* "Both lanes call the same FCM project / APNs key; the campaign saturates the provider quota; 429s land on OTP calls in proportion to their share of attempts" / mid: "add more OTP workers" / red flag: "raise OTP retry count".
- *Quantify:* "Acceptance `p = Q ÷ (campaign attempts + OTP attempts)`; with immediate retries the OTP failure is `(1 − p)^n`; with backoff the p99 latency exceeds the TTL".
- *Fix at the quota:* "Token bucket per provider with OTP reserved and campaign capped at Q − reserve, or a separate provider project/credential for transactional; campaign lane honours `Retry-After`".
- *Fallback and priority hints:* "SMS fallback after N s without delivery receipt, with dedup so the user does not get two codes; APNs priority 10 for OTP".
- *Observability:* "Per-lane 429 rate and OTP end-to-end latency SLO (request → provider accept), alarmed separately from campaign metrics".
Model answer: shared provider quota; reserve via limiter or split projects; campaign retries back off and honour `Retry-After`; OTP SLO alert on accept latency; fallback channel with a derived key `(user, otp_request_id)` so push and SMS do not both deliver the same code twice.

**D2: `exactly-once-notifications` (difficulty `staff`), "Can you guarantee a user gets each notification exactly once?"** Prompt: "The PM wants 'never twice, never zero' for payment receipts across push and email. Walk the path and say what you can and cannot guarantee." Rubric:
- *Name the hops:* "Producer → API → queue → worker → provider → device, and provider → webhook → analytics; each is at-least-once or at-most-once by configuration" / mid: "use SQS FIFO exactly-once" / red flag: "Kafka exactly-once covers it".
- *Key derivation:* "Idempotency key from the business event (`receipt_id, channel`), accepted from callers and stored with the response" / mid: "UUID per message".
- *Placement and floor:* "Mark-after-send: no loss, duplicate floor = crash after provider accept; claim-with-lease: no concurrent copies but needs lease > retry chain; no atomic commit with APNs/SES, so 'exactly once' is impossible end to end; collapse keys reduce what the user sees".
- *Count-time dedup:* "Funnel counts dedup by `(notification_id, event_type)`; delivered ≠ displayed".
- *Product framing:* "Offer 'effectively once' with a measured duplicate rate and an in-app receipts list as the source of truth".
Model answer: derived key; mark-after-send for receipts (prefer duplicate to loss); lease + heartbeat; reconciliation job comparing receipts table with send log to re-send gaps (zero) and measure duplicates (twice); funnel dedup.

**D3: `buy-not-build` (difficulty `staff`), "40-engineer B2B SaaS: build a notification service?"** Prompt: "Your app sends ~200k emails/day (password resets, invoices, weekly digests) and some push. A tech lead proposes a Kafka-based in-house notification platform. Argue a position." Rubric:
- *Requirements first:* "Volume is ~2.3/s average; the hard problems are preferences, digests, unsubscribe, deliverability and idempotency, not throughput" / mid: "Kafka scales".
- *Buy the transport:* "SES/SendGrid/Postmark + SNS/FCM, or an orchestration product (Knock, Courier, Novu), behind a thin internal API" / red flag: "self-hosted MTA".
- *Own what matters:* "Preference model, frequency caps, derived idempotency keys, suppression lists, template versioning, audit of security messages".
- *Deliverability:* "Gmail bulk-sender rules (> 5,000/day: SPF+DKIM+DMARC, one-click unsubscribe, spam < 0.3%); split transactional and marketing streams/IPs so a digest complaint spike cannot block password resets".
- *Revisit trigger:* "Multi-channel routing logic or per-user ML send-time optimisation (ATC-style) becomes core product".
Model answer: thin service on Postgres + SQS (two queues), SES with separate configuration sets for transactional and marketing, a vendor for push/SMS, derived keys, suppression and preference tables; revisit at multi-channel orchestration needs.

### 6.3 Quick-check MCQ (`kind: 'mcq'`, id `mastery-06-notification-system-funnel-count`, difficulty `warmup`)
**Prompt:** "Your campaign funnel counts `delivered` by inserting every provider delivery webhook into the warehouse. Which statements are true?" Options:
- Webhook retries can inflate `delivered` above `sent`. **(correct)** Explanation: provider callbacks are at-least-once; count by distinct `(notification_id, event_type)`.
- Send-time dedup in the worker also fixes the funnel count. (Wrong: send dedup prevents a second send; it cannot stop the provider redelivering a callback for the one send.)
- A push "delivered" event means the user saw the notification. (Wrong: it means the provider accepted or the device received it; collapsed or coalesced messages may never display.)
- Duplicate sends that slipped past dedup should be counted once in `sent` but once per send in cost reports. **(correct)** Explanation: the funnel measures users reached; cost and quota measure attempts.

---

## 7. Verified Reading Room

URLs below were fetched in this session (Dec 2026) unless marked. None is in the Continuity Ledger.

1. **Yanacek (AWS). "Avoiding insurmountable queue backlogs" (Amazon Builders' Library, Dec 5, 2019).** https://aws.amazon.com/builders-library/avoiding-insurmountable-queue-backlogs/ *(301 → https://builder.aws.com/content/3EuRcgkTP1MI0c7zM8W6HL3WIqA/avoiding-insurmountable-queue-backlogs; loaded)*
   *Takeaway:* Asynchronous systems hide outages as backlog, and recovering an equal-length outage needs roughly double capacity, so Amazon isolates per-customer queues (shuffle-sharded), sidelines excess and old traffic to spillover queues to approximate priority and LIFO, rate-limits per workload, and drops messages that are no longer useful. It also names the visibility-timeout fork-bomb (a slow consumer causes parallel redelivery) and fixes it with heartbeats, which is the "retry chain outlives the lease" preset.
2. **Shi, Fuad (LinkedIn). "Air Traffic Controller: Member-First Notifications at LinkedIn" (Mar 1, 2018).** https://www.linkedin.com/blog/engineering/messaging-notifications/air-traffic-controller-member-first-notifications-at-linkedin *(old URL https://engineering.linkedin.com/blog/2018/03/air-traffic-controller--member-first-notifications-at-linkedin 301-redirects here; loaded)*
   *Takeaway:* One gateway for almost all notifications (over a billion requests/day) decides per member whether to send now, batch into a digest or switch channel, using Samza tasks partitioned by member ID with local RocksDB state; member-to-member messages use high-priority Kafka topics while a 100M-request daily batch is spread over hours. Because Samza checkpoints lag, restarts reprocess requests and ATC drops any it has already processed, which is send-time dedup by a member-scoped key rather than a per-enqueue ID; parallel async calls cut member-to-member push P90 from ~12 s to ~1.5 s.
3. **Pellegrino, Zhou (Duolingo). "How We Created a High-Scale Notification System at Duolingo" (QCon London 2024, InfoQ).** https://www.infoq.com/presentations/duolingo-high-scale-notification/ *(loaded; first ~40k characters read verbatim)* · companion post: https://blog.duolingo.com/super-bowl-commercial-2024/ *(loaded, Feb 12, 2024)*
   *Takeaway:* The Super Bowl push needed ~800k notifications/s (4M in 5 s) when their previous largest send, 500k users in 60 s, had caused crashes; they redesigned around tiered SQS dispatch, batching 500 iOS / 250 Android users per APNs/FCM batch call, a dedicated ECS cluster so scaling was not queued behind other services, and SQS FIFO's 5-minute dedup window so repeated "send" presses produced one downstream message. The result was 95% of eligible learners in 3.9 s and 99% in 5.7 s, after three rehearsal rounds starting at 1M users.
4. **Zhang (InfoQ) on Netflix RENO. "Netflix's RENO Keeps Experience Consistent across Devices" (Mar 15, 2022).** https://www.infoq.com/news/2022/03/netflix-reno *(loaded)* · original: https://netflixtechblog.com/rapid-event-notification-system-at-netflix-6deb1d2b57d1 *(returned HTTP 403 to the fetcher in this session; confirmed to exist via search and InfoQ's link; read it in a browser before quoting)*
   *Takeaway:* RENO routes events into priority-specific SQS queues **and** priority-specific compute clusters, so a failing low-priority segment cannot affect its siblings, and fans out per device/platform type so one failing platform does not block others. It drops events older than a configured staleness threshold and combines best-effort push with periodic pull, accepting that push is lossy and making the pull path the correctness backstop.
5. **Leach (Stripe). "Designing robust and predictable APIs with idempotency" (Feb 22, 2017).** https://stripe.com/blog/idempotency *(loaded)*
   *Takeaway:* Mutating requests carry a client-generated `Idempotency-Key`; the server stores the result so a retry after a lost response returns the cached outcome instead of charging twice, and failures mid-operation are resolved through ACID transactions. Applied here: the key belongs to the caller's business event (and must survive the caller's retries), which is why a UUID minted inside the notification API cannot dedup upstream retries.

Sources considered and rejected: Uber "Uber's Real-Time Push Platform" (RAMEN) and Netflix Zuul Push are about long-lived device connections, reserved for `mastery-08-chat-system`. Apple's APNs documentation and Twilio's rate-limit page did not render / returned 404 to the fetcher; their figures are marked *(unverified)* in the matrix.

---

## 8. Builder notes and deliberate deviations

- Folder `src/chapters/mastery/06-notification-system/`, registry entry `id: 'mastery-06-notification-system'`, `book: 'mastery'`, `number: 6`, title `Design a Notification System`. Tabs (storageKey `mastery-06-notification-system-tabs`): Core & Simulator · Cloud & AI Map · Design Doc Critique · Interview Drills · Real-World Blogs.
- Core & Simulator tab: the transactional-vs-promotional table, the three trade-offs as a short list, then the Notification Lab. Keep the brief under one screen; the eight "why naive fails" points can be a collapsed `<details>`.
- Copy the shape of `ddia/06-replication` (`Simulator.tsx` with presets + Advanced `<details>` in three sub-groups).
- Topology `Shared FIFO` disables `OTP reserve` (`disabledText: 'n/a (shared)'`); `Priority lanes` disables it with `'no limiter'`. Dedup key `Off` disables the window slider.
- `q-otp` stays on the canvas in shared mode with sublabel `merged into shared FIFO` and its edges idle (nodes cannot be hidden).
- Chart 2 (quota split per topology) is the key teaching picture; compute all three topologies for the current params inside `simulate` (pure; three calls of the same function).
- Deliberate deviation 1: one provider and one blast; SMS and email are discussed in the brief, matrix and drills, not simulated (keeps controls ≤ 5).
- Deliberate deviation 2: provider 429s are modelled as uniform random rejection above Q, without provider-side penalty escalation; real APNs/FCM behaviour differs (per-device and per-token throttles).
- Deliberate deviation 3: matrix cells marked *(unverified)* must be verified or removed before shipping (APNs and Twilio pages failed in the verification pass).
- All ids and storage keys prefixed `mastery-06-notification-system-`.
### Build deviations (recorded at build time, 2026-12-02)

- **Matrix cell tags:** cells keep the spec's *(verified Dec 2026)* / *(unverified)* markers as written. No cell was re-verified or removed in this build, so deviation 3 above is still open: the *(unverified)* cells (APNs, Twilio, SNS dedup and feedback, SES thresholds, FCM priority and BigQuery export, Cloud Tasks limits, Novu, Gorush and others) remain tagged on the page.
- **Shared mode metrics:** the spec's `G` (total accepted) is used for the blast duration `N / (G − λo)`. The "campaign accepted" bar in the quota chart and the `e-qms` edge label use `max(G − λo, 0)`.
- **Lanes `attempts`:** the 429 rate is `1 − accepted / attempts` with `attempts = A_m + OTP attempts`, where OTP attempts are the fixed-point `λo × (1 − (1 − p)^n) / p`.
- **Provider down:** `Qe = 0` flows through the same formulas; no separate branch. OTP p99 reads `failed` and the blast reads `>7 d (never finishes)`.
- **Chart 1 in lanes modes** is flat at `proc(k99)`, or `proc(n)` when the OTP p99 is `failed`, as the spec says; the y-axis is clamped at 2 × OTP TTL and the panel says so.
- **Backoff base slider** is disabled (with `no delay` / `Retry-After 30 s`) when the retry policy is not exponential backoff; the spec only disables the reserve and dedup-window sliders. The spec's Retry-After example in the preset table (`proc(8) ≈ 210 s`) matches `7 × 30 s + 8 × 50 ms`.
- **Preset 1 "what the user sees":** with the spec's own settings the shared-mode `p` is 0.625, so the 429 rate is 38%, not the 41% quoted for the Priority-lanes switch (p ≈ 0.59). Both appear in the simulator.
- **Extra links:** the Duolingo companion post, the Netflix original (HTTP 403 to the fetcher) and the AWS redirect target are rendered as secondary links with notes. APNs and Twilio notes (no matrix row) render as two cards under the matrix.
- **Tabs `storageKey`:** `mastery-06-notification-system-tabs` as the builder notes say.
