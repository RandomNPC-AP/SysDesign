# Spec: M08 · Design a Chat System

- **Slug / chapter id:** `mastery-08-chat-system` → `src/chapters/mastery/08-chat-system/` (`index.tsx`, `sim.ts`, `data.tsx`, `Simulator.tsx`).
- **Type:** Case Study → pressures `mastery-07-clocks-and-ids` (Snowflake/UUIDv7 message ids, per-entity sequence numbers and "id order ≠ causal order" are **used as given**, not re-derived).
- **Synthesized sources:** Alex Xu SDI Vol 1 Ch 12 Design a Chat System (stateful chat servers, service discovery, KV message store, per-channel message ids, sync across devices via `cur_max_message_id`, presence heartbeats and fan-out) · Vitillo UDS Ch 18 Network Load Balancing (L4 vs L7, long-lived connections do not rebalance, connection draining, health checks) and Ch 4 Discovery (routing a user or channel to the server that owns it) · DDIA 2nd Ed Ch 10 (total order broadcast, per-partition ordering, sequence-number ordering vs causal order).
- **3-Lens angle:** FAANG = millions of WebSockets per gateway fleet; a deploy or zone loss that drops them turns into a reconnect storm against auth, bootstrap and presence, and the system can stay down after the trigger is gone. Data/Infra = the message store is an append-only, per-channel log range-read by `(channel_id, seq)` (a preview of LSM in M13); retention, search indexing and catch-up sync all hang off it. SaaS = a Slack-like B2B app should start on managed pub/sub (Azure Web PubSub, API Gateway WebSockets, AppSync, Ably/Pusher) and own only storage, ordering and permissions.
- **Overlap boundary (enforced):**
  - Id layouts, clock rollback, Lamport/HLC, UUIDv4 index locality: `mastery-07-clocks-and-ids`. Here a message has a Snowflake/UUIDv7 id for uniqueness **and** a per-channel `seq` for order and cursors; one line references M07, no re-derivation.
  - Generic stampede/herd math (`1 + λ·L`, coalescing, leases): `mastery-03-caching`. The reconnect storm here is a **connection-admission** problem (handshake, auth, bootstrap and presence cost per reconnect, metastable retry loop); the cache herd is referenced in one line.
  - Fan-out on write vs read, celebrity threshold, timeline cache: `mastery-04-news-feed`. A chat channel is a log read by every member; there is no per-recipient timeline in this design and fan-out is to *online connections* only.
  - Consumer lag, offsets, retention cliffs, DLQs: `mastery-05-logs-and-queues`. Offline catch-up via cursors is per-device sync, not consumer-group mechanics.
  - Push notifications to offline devices (APNs/FCM, quotas, quiet hours): `mastery-06-notification-system`. One line: "offline recipient → hand to M06's pipeline".
  - Retry-storm-with-fixed-delay as an RFC flaw (B2) and AWS retries/jitter as a reading: not reused. Jitter appears as a simulator control; the RFC flaw is about **drain + reconnect cost**, not retry delay.
  - Load shedding, adaptive concurrency, metastability theory: `mastery-23-overload-control`. Here metastability is shown, named and cited in one line; the admission semaphore is Discord's, not a general shedding lesson.
  - RFC flaws must not be any already in the Continuity Ledger (mod-N, hot counter row, timestamp row key, async global index, fixed failure-detector timeout, node density, bootstraps, Merkle depth, TTL cliff, delete race, load-bearing cache, read-hot key, shared FIFO fan-out, hydrated timelines, offset pagination, unfollow filtering, `acks`/`minISR`, auto-commit, poison retry, short retention, pseudo-priority, shared provider quota, per-enqueue UUID dedup, quiet-hours wave, random worker ids, trusted clock rollback, id-as-causal-order, UUIDv4 clustered PK, RYW, LWW, unfenced failover, retry storm).
  - Readings must not be: GitHub 2018, Cloudflare 2020 Byzantine, Dynamo, Discord trillions, AWS retries, or any source in the Continuity Ledger. Uber RAMEN was reserved for M08 in the ledger and is used here.
- **Primitives used:** `ArchitectureCanvas` (controlled mode, presets, Advanced drawer, `renderPanel` with two Recharts charts), `TradeoffMatrix` (with `category`), `DesignDocCritique`, `ExerciseCard` (`estimate` + `mcq` + 3× `defend`).
- **Honesty rule:** All capacities and constants are **indicative**. Facts marked *(verified Dec 2026)* were read from the source in this session; *(unverified)* facts come from memory and must be checked before the matrix ships. The UI footnote says "indicative; verify against current docs". The simulator is a 1-second time-step model of one reconnect event plus closed-form presence and rebalance maths; it is not a packet-level simulation.

---

## 1. The Mental Model (Executive Brief)

### Core problem
A chat system is **a stateful connection fleet in front of an ordered, per-channel log**. Every online user holds one long-lived connection (WebSocket, SSE or MQTT) on a gateway; every message is appended to its channel's log with a sequence number and pushed to the gateways holding that channel's online members; every offline device later pulls the log from its cursor. Three things are hard, and none of them is "store the messages":

1. **Connections are state.** A gateway holds 50–500k sockets, their subscriptions and often their session. Killing it (deploy, crash, zone loss) disconnects all of them at once, and every reconnect costs a TLS handshake, a token check, a bootstrap (channel list, unread counts, presence snapshot) and two presence events.
2. **Order and completeness are per channel and per device.** Members must see one order per channel, and each of a user's devices must get every message exactly once from its own cursor, even across reconnects, retries and gateway failures.
3. **Presence is an N² broadcast.** One status change in a channel of N online members is N deliveries; N members reconnecting is N² deliveries.

| Need | Naive design | Why it breaks at scale | What works |
|---|---|---|---|
| Survive a gateway deploy | Restart pods; clients reconnect immediately and re-boot | All sockets of a pod (or a 25% batch) arrive at auth and bootstrap in the same second; timeouts waste capacity, retries keep load above capacity (metastable) | Server-paced drain over a window, resume tokens so a reconnect is a cheap delta, client backoff with full jitter, admission semaphore, LB slow-start |
| Per-channel order | Sort by server timestamp or message id | Ids from different writers are not commit order (M07); two gateways stamp concurrently | One owner per channel (consistent hash / partition leader) assigns a gapless `seq`; clients dedupe by `client_msg_id` |
| Every device gets every message | Mark delivered when the gateway writes to a socket; delete from an inbox | A socket write is not a client receipt; the second device and the crashed gateway lose messages | Per-device cursor `last_seq` per channel, client ack of `seq`, server keeps the log; receipts are watermarks |
| Presence | Push every change to every member of every channel | O(N²) at reconnect; one `#all-company` channel dominates all traffic | Subscribe only to users on screen, debounce/grace period, presence off or lazy above a size threshold |
| Elastic fleet | Autoscale gateways on CPU behind a least-connections LB | Existing sockets never move to new nodes; least-conn sends the whole reconnect herd to the empty node | Scale on connections and handshake rate, randomized max connection lifetime, round-robin + per-node admission cap |

### Why naive solutions fail at scale
1. **"Clients just reconnect."** A reconnect is not one request. On Slack's stack it is a token fetch from the web app, a connection through Envoy to a gateway, a channel-list fetch and asynchronous subscriptions to channel servers *(verified, Slack 2023)*. Multiply by the 500k sockets in a 25% deploy batch and the bootstrap tier, not the gateway, is what falls over.
2. **"Reconnect storms end when the trigger ends."** Discord's guild-registry calls timed out, stayed queued and were retried until the VM ran out of memory, causing cascading outages; the fix was a semaphore that skips the call when too many are in flight *(verified, Discord 2017)*. Offered load from retries can stay above capacity indefinitely: a metastable failure (theory in M23).
3. **"The load balancer spreads connections."** It spreads *new* connections. A gateway added at 09:00 holds nothing until clients reconnect; long-lived sockets on the old nodes stay put for hours. Least-connections then sends every new socket, including the next reconnect herd, to the empty node.
4. **"Delivered means written to the socket."** The kernel accepted bytes; the phone may be in a tunnel. Uber's RAMEN acks by sequence number from the client and resends from the first unacked `seq` on reconnect *(verified, Uber 2020)*.
5. **"Presence is cheap metadata."** Discord's large guilds (30,000 concurrent users) made publishing one event take 900 ms–2.1 s and forced them to turn features off by hand *(verified, Discord 2017)*. Slack only shows presence for users visible on screen *(verified, Slack 2023)*.
6. **"One table, partition by channel."** Correct for reads, but unbounded for busy channels (bucket by time; Discord's trillions post covers it, see B2 reading) and every message also feeds search, retention and compliance export: the log is the source, everything else is derived.

### The 3 trade-offs interviewers actually probe
1. **Connection state on the gateway vs off it.** *Mid-level:* "Gateways are stateless behind a load balancer." *Senior/Staff:* a gateway is stateful by nature (socket, subscriptions); the choice is whether **session** state (subscriptions, last delivered `seq`) is recoverable elsewhere. A resume token + external session store makes a reconnect a delta fetch (cheap), at the cost of a store on the hot path; keeping it only in gateway memory makes every gateway loss a full re-bootstrap. Prices the reconnect in calls per client and sizes auth/bootstrap for a zone loss, not for steady state.
2. **Delivery semantics: push-and-forget vs cursor-based sync.** *Mid-level:* "Queue messages per user until delivered." *Senior/Staff:* the per-channel log is the single source; push is a latency optimisation; correctness comes from each device's cursor (`last_seq` per channel), at-least-once push with client dedup by `seq`, and gap detection (`seq` jumps trigger a fetch). Read receipts and unread counts are watermarks (`last_read_seq`), not per-message rows. Offline devices get an M06 push, then sync on open.
3. **Presence fidelity vs cost.** *Mid-level:* "Broadcast status to everyone in the channel via pub/sub." *Senior/Staff:* computes N² for the largest channel, then degrades by size: exact for 1:1 and small groups, subscribe-only-to-visible members for large ones, counts or nothing above a threshold; debounces flaps with a grace period so a reconnect inside it emits nothing; treats typing indicators as droppable ephemeral events never stored.

---

## 2. Interactive Simulator Spec: "Gateway Fleet Lab"

One canvas: clients connect through an L4 load balancer to a **gateway fleet** (drawn as three nodes: two groups of existing gateways and one group of fresh/replacement gateways). Each reconnect passes **auth/session**, then **bootstrap** (full) or **resume** (delta from the resume store). Gateways subscribe to **channel servers** (one owner per channel, assigns `seq`, persists to the **message log**) and publish status to **presence**. The user picks an event (deploy, zone loss, scale-out, or clicks a gateway to kill it), a reconnect policy, a presence mode and the size of the largest channel, then watches reconnect offered vs served load over time, time to reconnect everyone, wasted attempts, presence deliveries and the hottest gateway.

Fixed model assumptions (stated in the canvas description): one event at a time; reconnect admission is limited by the tightest of handshake capacity of the target gateways, auth capacity, and bootstrap capacity; overload wastes work on timed-out attempts; every user is a member of the largest channel up to its size; deploy uses surge (replacement pods start before old pods stop, so `G` gateways stay live during a wave).

### 2.1 Nodes

| id | label | kind | x | y | sublabel | failable |
|---|---|---|---|---|---|---|
| `clients` | Clients | client | 6 | 50 | `{C} online` | no |
| `lb` | L4 load balancer | lb | 18 | 50 | `{lbAlgo}` | no |
| `gw-a` | Gateways A | service | 36 | 22 | `{G/3} pods · {connsPerGw}/pod · {util}%` | yes (kills 1 pod) |
| `gw-b` | Gateways B | service | 36 | 50 | same | yes (kills 1 pod) |
| `gw-new` | Fresh gateways | service | 36 | 78 | `new/replacement · {connsNew}/pod` | yes |
| `auth` | Auth / session | service | 60 | 12 | `{A}/s token checks` | no |
| `boot` | Bootstrap API | service | 60 | 34 | `full boot · {Bcap}/s` | no |
| `resume` | Resume store | cache | 84 | 22 | `on` / `off (state in gateway)` | no |
| `presence` | Presence | service | 60 | 58 | `{presenceMode} · {deliv}/s` | no |
| `channel` | Channel servers | service | 60 | 82 | `owner per channel · assigns seq` | no |
| `log` | Message log | db | 84 | 82 | `(channel_id, seq)` | no |

`height = 440`. Groups: `{ id: 'fleet', label: 'Gateway fleet (G pods)', x: 28, y: 10, w: 16, h: 80 }`, `{ id: 'core', label: 'Connect path', x: 52, y: 4, w: 40, h: 40 }`. No `capacityQps`; `simulate` sets health and utilisation. Canvas `controls.partition` omitted.

### 2.2 Edges

| id | from → to | async | label |
|---|---|---|---|
| `e-cl` | clients → lb | no | `{offeredPeak}/s reconnects` (idle text `steady`) |
| `e-la` / `e-lb` / `e-ln` | lb → gw-a / gw-b / gw-new | no | `{share}% of new sockets` |
| `e-aa` / `e-ba` / `e-na` | gw-a / gw-b / gw-new → auth | no | `{handshakes}/s` |
| `e-ab` | auth → boot | no | `{fullBoots}/s full` |
| `e-ar` | auth → resume | no | `{resumes}/s resume` (severed text `off` when resume off) |
| `e-ap` / `e-bp` / `e-np` | gw-* → presence | yes | `{presenceIn}/s status` |
| `e-ca` / `e-cb` / `e-cn` | channel → gw-* | yes | `deliver by seq` |
| `e-cl2` | channel → log | no | `append` |

Edge state: severed if either end is down; `e-ar` idle when resume is off; connect-path edges `idle` when event = none and no gateway is failed; otherwise `active`. Under overload the label of `e-cl` gets `· ρ {rho}`.

### 2.3 Controls (always visible: 5)

| # | Control | Type | Range / options | Default |
|---|---|---|---|---|
| 1 | Online connections C | built-in `qps` slider, unit `conns` | 100k – 20M, log steps (100k, 500k, 1M, 2M, 3M, 5M, 10M, 20M) | 2,000,000 |
| 2 | Event | Segmented | `None` · `Deploy (hard kill)` · `Deploy (drain)` · `Zone loss` · `Scale out +50%` | None |
| 3 | Reconnect policy | Segmented | `Immediate` · `Fixed 2 s` · `Backoff + full jitter` | Backoff + full jitter |
| 4 | Presence fan-out | Segmented | `Broadcast to members` · `Visible only (≤ V)` · `Off above T members` | Visible only |
| 5 | Largest channel size N | Slider, log steps | 2, 10, 100, 1k, 10k, 50k, 100k | 1,000 |

Plus built-in click-to-fail on `gw-a`, `gw-b`, `gw-new`: each click kills **one pod** of that group (D = C/G clients disconnected at t = 0), combinable with event `None`.

### 2.4 Advanced drawer (`<details>`, collapsed; three sub-groups)

**Fleet & load balancer**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Gateways G | Slider | 10, 20, 40, 80, 160 | 40 | Per-pod load, D per pod |
| Max connections per pod Kmax | Slider | 25k, 50k, 100k, 250k, 500k | 100k | Overflow, util |
| TLS + token handshakes per pod H (/s) | Slider | 500, 1k, 2k, 5k, 10k | 2,000 | Handshake capacity |
| LB algorithm | Segmented | `Round robin` · `Least connections` | Round robin | Where reconnects land |
| Deploy batch b | Slider | 5%, 10%, 25%, 50% | 25% | Wave size |
| Drain window T_d (s) | Slider | 10, 30, 60, 120, 300 | 60 | Drain pacing |
| Max connection lifetime | Segmented | `None` · `30 min (randomized)` · `2 h (randomized)` | None | Rebalance after scale-out |

**Connect path**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Auth capacity A (/s) | Slider, log steps | 5k, 10k, 20k, 50k, 100k | 20,000 | Admission |
| Full bootstrap capacity Bcap (/s) | Slider, log steps | 2k, 5k, 10k, 30k, 100k | 10,000 | Admission |
| Session resume | Segmented | `Off (state in gateway)` · `On (external store)` | On | Cost per reconnect |
| Jitter window J (s) | Slider | 2, 5, 10, 30, 60 | 10 | First-attempt spread |

**Presence & messages**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Status changes per user per hour p | Slider | 1, 6, 20, 60 | 6 | Presence rate |
| Online fraction of a channel φ | Slider | 0.1, 0.3, 0.6, 1.0 | 0.3 | Recipients per change |
| Visible cap V | Slider | 20, 50, 200 | 50 | Visible-only mode |
| Size threshold T | Slider | 100, 1k, 10k | 1,000 | Off-above-T mode |
| Presence grace period (s) | Slider | 0, 10, 30, 60 | 30 | Storm presence events |
| Presence capacity Pcap (deliveries/s) | Slider, log steps | 500k, 2M, 10M, 50M | 2,000,000 | Presence util |
| Messages per user per minute m | Slider | 0.5, 2, 10 | 2 | Catch-up replay |

### 2.5 State rules and math (pure, deterministic, bounded)

`simulate = makeSimulate(params)` memoized on params. No randomness. Every output passes `finite()`.

**Constants (indicative)**
```
T_MAX        = 900     // s simulated; beyond: ">15 min (not recovered)"
KAPPA        = 0.5     // overload waste: useful fraction u = 1 / (1 + KAPPA·(ρ − 1))
U_MIN        = 0.05    // floor on u
RESUME_COST  = 0.05    // a resume is 5% of a full bootstrap
RESUME_MISS  = 0.05    // fraction of resumes that fall back to full boot (token expired / store miss)
FIXED_DELAY  = 2       // s, "Fixed 2 s" policy
BACKOFF_CAP  = 30      // s, jitter policy cap
SESSION_LIFE = 28800   // s (8 h): natural socket lifetime without a max lifetime
WAVE_GAP     = 90      // s between deploy waves (drain/settle + health)
RATE_MAX     = 1e12    // label ">1T/s (saturated)"
```

**Step 1: fleet state**
```
G_live      = G − killedPods − (event == zoneLoss ? round(G/3) : 0)        // ≥ 0
connsPerGw  = G_live > 0 ? C / G_live : C                                 // after reconnect settles
overflow    = max(C − G_live · Kmax, 0)                                   // clients that cannot connect at all
gwUtil      = min(connsPerGw / Kmax, 10)                                  // label ">1000%"
```
`G_live == 0`: everything down, event "no gateways".

**Step 2: who disconnects, and when (the arrival schedule `newAt[t]`, t = 0..T_MAX)**
```
D_kill   = killedPods · C / G                         // all at t = 0
zoneLoss : D = C / 3 at t = 0
deployHard: waves = ceil(1 / b); wave k (k = 0..waves−1) disconnects D_w = C·b at t = k·WAVE_GAP
deployDrain: each wave's D_w is closed by the server uniformly over T_d starting at t = k·WAVE_GAP
              (server sends "reconnect elsewhere"; clients reconnect immediately, no backoff)
scaleOut: no disconnects (see Step 6)
```
Only waves starting before `T_MAX` are simulated; the metric reports the first wave separately ("wave 1 of {waves}").

**Step 3: first-attempt timing by policy** (applies to hard kill, zone loss, killed pods; drain overrides it)
```
Immediate : attempt at t
Fixed 2 s : attempt at t + 2
Jitter    : attempt spread uniformly over [t, t + J]   // add D/J to each of the next J slots
```

**Step 4: admission capacity per second**
```
targets = LB == leastConn && event ∈ {deployHard, deployDrain}  ? max(1, round(b·G))      // fresh pods are emptiest
        : LB == leastConn && event == scaleOut                   ? round(0.5·G)
        : G_live
Hcap    = targets · H                                            // TLS + token handshakes/s
costPer = resume == on && !(event == zoneLoss && resumeStoreZonal)   // store assumed multi-zone
          ? (1 − RESUME_MISS) · RESUME_COST + RESUME_MISS          // ≈ 0.0975 full-boot equivalents
          : 1
bootCap = Bcap / costPer
A_eff   = min(Hcap, A, bootCap)                                  // reconnects/s; name the binding stage
```

**Step 5: 1-second time-step loop (the reconnect storm)**
```
pending[0..T_MAX+60] = first attempts from Step 3 (+ refused overflow clients, see below)
for t in 0..T_MAX:
  offered_t = pending[t]
  ρ_t       = offered_t / max(A_eff, 1e-9)
  u_t       = ρ_t <= 1 ? 1 : max(U_MIN, 1 / (1 + KAPPA·(ρ_t − 1)))
  served_t  = min(offered_t, A_eff) · u_t                  // timeouts burn capacity on attempts that then fail
  failed_t  = offered_t − served_t
  retry by policy:
    Immediate : pending[t+1] += failed_t                   // connect timeout ≈ 1 s
    Fixed 2 s : pending[t+2] += failed_t
    Jitter    : w = min(BACKOFF_CAP, 2^(attempt index of the cohort)) ; approximate with w_t = min(BACKOFF_CAP, 2·max(J,1)·(1 + t/30))
                add failed_t / w_t to each of pending[t+1 .. t+w_t]
  connected += served_t
overflow clients (Step 1) never succeed: they are added to pending every 1 s (Immediate), 2 s (Fixed) or 30 s (Jitter) for the whole run and are excluded from "connected" totals
```
Outputs:
```
D_total    = disconnects scheduled within T_MAX (excluding overflow)
T_rec      = first t with connected ≥ 0.999·D_total, else null → ">15 min (not recovered)"
peakOffered= max offered_t ; peakρ = max ρ_t
wasted     = Σ (offered_t − served_t)                     // failed attempts
metastable = T_rec == null && ρ_{T_MAX} > 1               // load still above capacity after the trigger
fullBoots_t= served_t · (resume ? RESUME_MISS : 1) ; resumes_t = served_t · (resume ? 1 − RESUME_MISS : 0)
replayMsgs = D_total · (m/60) · meanOutage                // meanOutage = Σ(t·served_t)/Σ served_t (+ wave offsets)
```
All accumulators clamp to `RATE_MAX`; the loop is at most 961 iterations with fixed array sizes.

**Step 6: scale-out and connection rebalance (closed form, event = Scale out +50%)**
```
G_new   = round(1.5·G);  target = C / G_new;  x0 = C / G   // per old pod
L       = maxLifetime == none ? SESSION_LIFE : 0.75 · maxLifetime  // randomized in [0.5, 1]·max, mean 0.75
RoundRobin : old pod load x(t) = target + (x0 − target)·exp(−t/L)
             T_bal (within 10% of target) = L · ln((x0 − target) / (0.1·target))   // ≥ 0; 0 if already within
LeastConn  : all new sockets go to new pods until they reach target
             T_bal = (C/3) / (C/L) = L/3 ; hot new-pod handshake rate = C/L / round(0.5·G)
oldUtil_1h = x(3600) / Kmax
```

**Step 7: presence (closed form)**
```
n_L   = min(N, C)                       // members of the largest channel (all online users are in it up to N)
M     = n_L · φ                         // online members who would receive a status change
f     = mode == broadcast ? M
      : mode == visible   ? min(M, V)
      : (N > T ? 0 : M)                 // off above T: member list shows counts / loads on view
p_s   = p / 3600
steady   = n_L · p_s · f  +  (C − n_L) · p_s · min(10, f_small = 10)   // other users: small groups, ~10 recipients
stormEvents = 2 · D_inChannel · (1 − fracWithinGrace) · f             // offline + online per reconnecting member
  D_inChannel     = D_total · (n_L / C)
  fracWithinGrace = connected by t = grace / D_total   (from Step 5; 0 if grace = 0)
stormRate   = stormEvents / max(T_rec ?? T_MAX, 1)
presenceUtil = min((steady + stormRate) / Pcap, 100)                 // label ">10000%"
nSquared    = n_L · M                                                // deliveries if the whole channel flaps once
```

**Bounds at slider extremes.** `C = 20M, G = 10, Kmax = 25k`: `G_live·Kmax = 250k`, `overflow = 19.75M`, util clamp `>1000%`, overflow retries bounded by `RATE_MAX`. `N = 100k, φ = 1, broadcast`: `nSquared = 1e10` (finite). `A_eff` with `targets = 1, H = 500`: 500/s, `ρ` up to `2e6/500 = 4,000` → `u = U_MIN`. `G_live = 0`: `connsPerGw = C` but health down, no loop. `grace = 0`: `fracWithinGrace = 0`. All divisions use `max(·, 1e-9)`; `exp` arguments ≤ 0; `ln` argument guarded `max(·, 1)`.

### 2.6 Metrics row (`CanvasMetric[]`, ≤ 8)

| Label | Value | Tone |
|---|---|---|
| Reconnect peak | `{peakOffered}/s · ρ {peakρ}` | ok `ρ ≤ 0.8`, warn `≤ 1`, bad `> 1` |
| Time to reconnect all | `{T_rec} s` or `>15 min (not recovered)` + `wave 1 of {waves}` | ok `< 60 s`, warn `< 300 s`, bad otherwise or metastable |
| Wasted attempts | `{wasted}` | ok 0, warn `< D_total`, bad `≥ D_total` |
| Admission bottleneck | `{A_eff}/s · {stage}` (`handshake on {targets} pods` / `auth` / `bootstrap`) | neutral |
| Presence deliveries | `{steady}/s steady · {stormRate}/s storm · {presenceUtil}%` | ok `< 70%`, warn `< 100%`, bad `≥ 100%` |
| Hottest gateway | `{connsPerGw} conns · {gwUtil}%` + `{overflow} refused` | ok `< 70%`, warn `< 100%`, bad `≥ 100%` or overflow > 0 |
| Catch-up replay | `{replayMsgs} msgs via cursors · {fullBoots} full boots` | neutral, warn if full boots > 50% of reconnects |
| Rebalance (scale-out only) | `{T_bal}` + `old pods {oldUtil_1h}% after 1 h` | ok `< 30 min`, warn `< 4 h`, bad otherwise |

Tooltips (`hint`) state the formula in one line.

### 2.7 `renderPanel`
1. **Reconnect attempts vs time** (area/line chart, x = 0–T_MAX s, downsampled to ≤ 300 points): `offered_t` (amber), `served_t` (emerald), a horizontal reference line at `A_eff` (sky, dashed). Hard kill + Immediate shows offered pinned far above A_eff with served collapsed near `U_MIN·A_eff`; Jitter shows a hump that drains; Drain shows offered under the line. Values are already clamped.
2. **Presence deliveries per status change by channel size** (bar chart, x = N in {10, 100, 1k, 10k, 100k}): bars for the three modes at the current `φ`, `V`, `T`; current N highlighted (sky). Log y-axis with finite floor 1. This is the N² picture.

### 2.8 Events (each failure explains why)
Emit the ones that apply:
- Hard kill + `ρ > 1`: `Wave 1 dropped {D_w} sockets at once. Admission is {A_eff}/s ({stage}), so the first second offered {peakOffered} reconnects (ρ = {peakρ}). Attempts that time out still cost work, so only {u}% of capacity did useful work.`
- Metastable: `After {T_MAX} s load is still {ρ_end}× capacity. The deploy step finished long ago; retries are now the load. This is a metastable failure: it needs load to be cut (admission semaphore, backoff with jitter), not more time. Discord saw queued, retried registry calls grow until the VM ran out of memory.`
- Least-conn + deploy: `Least-connections sends every reconnect to the {targets} fresh pods (they hold the fewest sockets): handshake capacity is {Hcap}/s instead of {G·H}/s. Use round robin with a per-pod admission cap, or slow-start.`
- Drain: `Draining closes {D_w} sockets over {T_d} s ({rate}/s, ρ {ρ}). Clients reconnect to other pods at a pace the connect path can absorb. Deploy time grows to {waves} × ({T_d} + settle) s.`
- Resume off: `Session state lived in gateway memory, so every reconnect is a full bootstrap (channel list, unreads, presence snapshot): bootstrap caps admission at {Bcap}/s. A resume token with an external session store makes {95}% of reconnects a delta fetch.`
- Resume on: `{resumes} of {served} reconnects resumed from their last seq: the client sent its cursor and received only missed messages ({replayMsgs} total).`
- Fixed delay: `Fixed 2 s delay: the whole cohort comes back together every 2 s. The spike moves; it does not spread.` (one line; retry-delay lesson is B2's)
- Zone loss + overflow: `Zone loss left {G_live} pods for {C} sockets: {connsPerGw} per pod > Kmax {Kmax}. {overflow} clients cannot connect at all and retry forever. Size each zone for N+1: survivors must hold the whole fleet.`
- Presence broadcast large N: `Channel of {N} with {φ·100}% online: every status change goes to {f} members, {nSquared} deliveries if they all flap once. {steady}/s steady presence is {x}× the message rate.`
- Presence storm: `{D_inChannel} members of the {N}-member channel went offline and online again: {stormEvents} presence deliveries during recovery. A {grace} s grace period would have suppressed {fracWithinGrace}% of them.`
- Visible-only: `Each client subscribes only to the ≤ {V} members on screen (Slack's model): a change reaches at most {V} viewers.`
- Off above T: `Above {T} members, presence is not pushed; the member list loads counts or statuses on view (Discord-style lazy member list).`
- Scale-out round robin: `New pods only get new sockets. With {L/3600} h average socket life, old pods are still at {oldUtil_1h}% after 1 h and need {T_bal} to rebalance. A randomized max connection lifetime (e.g. 30 min) forces a slow, spread-out reshuffle.`
- Scale-out least-conn: `Least-connections puts every new socket on the {0.5G} new pods: balanced in {T_bal}, but any reconnect herd in that window hits only them.`
- Gateway killed (click): `Pod in {group} died: {C/G} sockets reconnect to the other {G_live} pods ({rate}/s).`

### 2.9 Failure presets (buttons above the canvas; each sets canvas state + params, resets all else)

| Preset (name) | Real incident / trap | Settings | What the user sees |
|---|---|---|---|
| **Rolling deploy, no drain** | Interview trap "gateways are stateless"; Netflix Zuul Push forced migrations (talk, see Reading Room supplementary) | C 2M · G 40 · Deploy (hard kill) · b 25% · Immediate · resume Off · LB Least connections · A 20k · Bcap 10k · H 2k | Wave 1 drops 500k sockets onto 10 fresh pods: `A_eff = min(10·2k, 20k, 10k) = 10k/s` (bootstrap), first-second ρ = 50, u = 5%, served ≈ 500/s → not recovered in 15 min, metastable. Switch to Jitter: recovers in a few minutes with large waste. Switch to Deploy (drain) + resume On + round robin: `A_eff = 20k/s` (auth), offered 8.3k/s, ρ 0.42, 0 wasted, ~60 s per wave. |
| **#all-company presence storm** | Discord 2017: 30k-member guilds, 0.9–2.1 s to publish one event | C 2M · N 50k · Broadcast · φ 0.3 · grace 0 · Deploy (hard kill) · b 25% · Jitter · resume On | Steady presence = `50k · 0.00167 · 15k ≈ 1.25M/s` (63% of 2M). Storm: 12.5k members × 2 × 15k = 375M deliveries over recovery → presence ≫ 100%. Visible-only: f = 50, 300× less. Grace 30 s removes most storm events. |
| **Zone loss without N+1** | Capacity-planning trap: per-pod limit set for steady state | C 3M · G 40 · Kmax 100k · Zone loss · Immediate · resume Off | 27 pods left need 111k each > 100k: 300k clients refused permanently and retrying every second on top of 1M reconnecting; bootstrap-bound A_eff 10k/s; not recovered. With resume On + Jitter the 1M recover in ~50 s (auth-bound at 20k/s) but 300k still cannot connect until G grows. |
| **Autoscale that never rebalances** | Long-lived sockets + "add pods when CPU > 60%" | C 3.4M · G 40 · Kmax 100k · Scale out +50% · Round robin · max lifetime None | Old pods at 85% stay above 80% after 1 h; `T_bal = 8 h · ln(28.3k / 5.67k) ≈ 12.9 h`. Least-conn: balanced in ~2.7 h but every new socket lands on 20 pods. Max lifetime 30 min randomized: `L = 22.5 min`, T_bal ≈ 36 min. |

Reset (built-in) calls `onReset`. Presets display a one-line caption of the incident/trap under the buttons. (Indicative numbers above were computed from the formulas; the builder should recompute them from `sim.ts` and update captions.)

---

## 3. Cloud & Open-Source Deep Comparison (`<TradeoffMatrix />`)

Axis: **the real-time connection layer and channel fan-out** (holding sockets, routing a publish to subscribers, presence, resume/ordering guarantees, billing unit). Not re-matrixed: provider push quotas (M06), message-store partitioning (M01/M02), queue internals (M05). `category` values: `Managed connections`, `Self-hosted gateway`, `Client sync DB`.

### 3.1 Criteria

| key | label | kind | unit | higherIsBetter | description |
|---|---|---|---|---|---|
| `model` | Model | text | | | What you get: socket gateway, pub/sub hub, MQTT broker, sync DB |
| `maxLife` | Max connection life | text | | | Forced disconnect or request timeout on a socket |
| `connLimit` | Connection limit | text | | | Concurrent connections per unit / instance / database |
| `connectRate` | New-connection rate limit | text | | | What a reconnect storm hits first |
| `presence` | Presence built in | boolean | | | Server-side member/online tracking |
| `ordering` | Ordering / resume | text | | | Per-channel order and replay after reconnect |
| `billing` | Billing unit | text | | | What you pay per |
| `ops` | Ops ease | rating | | true | 5 = nothing to run |

### 3.2 Options (values; `notes` in 3.3)

| id | name | provider | category | model | maxLife | connLimit | connectRate | presence | ordering | billing | ops |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `apigw-ws` | API Gateway WebSocket APIs | aws | Managed connections | Socket gateway; your backend posts to `@connections/{id}` | 2 h, idle 10 min *(verified)* | No quota; ≈3.6M implied *(verified)* | 500 new/s per account per region (raisable) *(verified)* | false | None: you store connection ids and fan out | Connection-minutes + messages *(unverified pricing)* | 4 |
| `appsync-events` | AppSync Events | aws | Managed connections | Channel pub/sub over WebSocket, HTTP publish | *(unverified)* | *(unverified)* | *(unverified)* | false | None | Connection-minutes + operations *(unverified)* | 5 |
| `iot-core` | AWS IoT Core (MQTT) | aws | Managed connections | MQTT broker, topics, persistent sessions | Keep-alive up to 1,200 s *(unverified)* | Per-account quotas *(unverified)* | Connect requests/s per account *(unverified)* | false | Per-topic QoS 1 at-least-once; persistent session queue *(unverified)* | Connection-minutes + messages *(unverified)* | 4 |
| `web-pubsub` | Azure Web PubSub | azure | Managed connections | Hub/groups, WebSocket + Socket.IO mode | *(unverified)* | 1,000 per unit; 1–100 units (Premium beyond) *(verified)* | *(unverified)* | false | Reliable-subprotocol ack/sequence *(unverified)* | Units + **outbound** traffic in 2 KB message units *(verified)* | 5 |
| `signalr` | Azure SignalR Service | azure | Managed connections | ASP.NET SignalR hubs, groups | *(unverified)* | 1,000 per unit *(unverified)* | *(unverified)* | false | None built in | Units + messages (2 KB) *(unverified)* | 5 |
| `cloudrun-ws` | Cloud Run with WebSockets | gcp | Self-hosted gateway | Your gateway on serverless containers | Request timeout ≤ 60 min (default 5) *(verified)* | Up to 1,000 concurrent per container *(verified)* | Instance autoscaling *(unverified limits)* | false | Yours to build | Instance time: any open socket keeps CPU allocated *(verified)* | 3 |
| `gke-gateway` | GKE + Envoy/Gateway API | gcp | Self-hosted gateway | Your gateway pods behind an L4/L7 LB | Yours (set a randomized max lifetime) | Pod RAM / FDs | Yours (admission semaphore) | false | Yours | Nodes | 2 |
| `firebase-rtdb` | Firebase Realtime Database | gcp | Client sync DB | JSON tree with listeners; presence via `onDisconnect` | n/a | 200,000 simultaneous per database *(verified)* | *(unverified)* | true | Per-path ordered sync; offline cache | GB stored + GB downloaded *(unverified)* | 5 |
| `firestore` | Firestore listeners | gcp | Client sync DB | Document/query snapshots | n/a | Listener limits per DB *(unverified)* | *(unverified)* | false | Snapshot + delta resume tokens *(unverified)* | Reads per document delivered *(unverified)* | 5 |
| `centrifugo` | Centrifugo | oss | Self-hosted gateway | Real-time server; Redis/NATS broker | Yours | ~Node RAM | Built-in connect rate limits *(unverified)* | true | Channel history with offsets + recovery on reconnect *(unverified)* | Servers | 3 |
| `socketio-redis` | Socket.IO + Redis adapter | oss | Self-hosted gateway | Rooms; Redis pub/sub between nodes | Yours | ~Node RAM | None | false | None (at-most-once adapter); connection state recovery is opt-in, short window *(unverified)* | Servers | 3 |
| `phoenix` | Phoenix Channels + Presence | oss | Self-hosted gateway | BEAM processes; PubSub; CRDT presence | Yours | Millions per node class *(unverified)* | Yours | true | None built in; app-level `seq` | Servers | 3 |
| `emqx` | EMQX / VerneMQ (MQTT) | oss | Self-hosted gateway | Clustered MQTT broker | Keep-alive | Millions per cluster *(unverified)* | Connect rate limiter config *(unverified)* | false | QoS 1/2 per topic; persistent sessions | Servers / licence | 2 |

### 3.3 Notes (expandable per row; render all)

- **API Gateway WebSocket APIs:** Limits read in this session *(verified Dec 2026)*: **500 new connections per second per account per region** (raisable), connection duration **2 h** (not raisable), idle timeout **10 min**, frame **32 KB**, message payload **128 KB** (messages over 32 KB must be split into frames; oversize closes the socket with 1009); concurrency has no quota but is "up to 3,600,000" as derived from 500/s × 2 h. The account-level throttle of 10,000 RPS (burst 5,000) covers HTTP, REST, WebSocket and **callback (`@connections`) APIs** combined. Interview consequence: a 1M-socket reconnect storm at 500/s takes ≥ 33 min regardless of your backend; the 2 h cap means 1/7,200 of sockets reconnect every second in steady state (C = 3.6M → 500/s, i.e. the whole quota). Fan-out is yours: N members = N `postToConnection` calls through that shared 10k RPS.
- **AppSync Events:** Managed channel namespaces with WebSocket subscribe and HTTP publish; removes the "store connection ids in DynamoDB and loop" pattern. The quotas page did not render in this session: all limits *(unverified)*; check connection and publish quotas before recommending it for > 100k sockets.
- **AWS IoT Core (MQTT):** Built for device fleets; persistent sessions queue QoS 1 messages for offline clients, which is a ready-made offline buffer, but topic fan-out to 10k subscribers is billed per delivered message *(unverified)*. Good for mobile apps that already speak MQTT (Messenger used MQTT for deltas, see Reading Room).
- **Azure Web PubSub:** *(verified Dec 2026)* each unit supports up to **1,000 concurrent connections**; Standard allows 1, 2, 5, 10, 20, 50 or 100 units (100k connections), Premium goes beyond 100 units; plan for **≤ 80% unit utilisation**. Billing counts **outbound** traffic in **2 KB increments** (100 KB = 50 messages); inbound is free; a 4 KB broadcast to 10 connections counts as 22 messages, so **group fan-out multiplies cost** exactly like presence does in the simulator. Messages under 1 KB perform like 1 KB. Units are billed by unit-time (scaling for 6 h of a day costs 6/24 of the extra units). Premium replicas bill per region separately.
- **Azure SignalR Service:** Best when the backend is ASP.NET; serverless mode pairs with Functions. Same 1,000-connections-per-unit model and 2 KB message counting as Web PubSub *(unverified)*. Neither service stores history: ordering and catch-up are your log.
- **Cloud Run with WebSockets:** *(verified Dec 2026)* a socket is a request, so it is cut at the request timeout (**max 60 min, default 5 min**); clients **must** reconnect, which makes the timeout a built-in max connection lifetime (good for rebalance, bad if every client reconnects in lock-step after a deploy). Up to **1,000 concurrent connections per container**. Any instance with an open WebSocket counts as active and is billed with CPU allocated. Session affinity is best effort, so cross-instance fan-out needs Redis pub/sub or similar. GCP has no first-party managed WebSocket pub/sub; Firebase is the closest.
- **GKE + Envoy / Gateway API:** The Slack-shaped option: Envoy at the edge terminating TLS, stateful gateway pods, consistent-hash routing to channel owners. You own drain (`preStop` + server-sent "reconnect" with jitter), slow-start for new pods, randomized max lifetime, and an admission semaphore. L4 passthrough keeps one long TCP flow per client; an L7 LB adds per-message cost but can drain gracefully *(unverified per LB product)*.
- **Firebase Realtime Database:** *(verified Dec 2026)* **200,000 simultaneous connections** per database (Spark plan: 100), ~**1,000 writes/s** per database (soft), 64 MB/min written, single SDK write ≤ 16 MB. Presence via `.info/connected` + `onDisconnect` is built in, but every listener on a presence path is a fan-out; shard across databases above 200k. Fine for an MVP chat; a 50k-member channel listened to by all members is the N² preset with a bill.
- **Firestore listeners:** Clients resume with snapshot + delta and an offline cache, which gives cursor-style catch-up for free, but you pay a document read per delivered change per listener *(unverified)*: fan-out cost is per recipient.
- **Centrifugo:** Open-source real-time server; channel history with stream offsets and automatic recovery of missed messages on reconnect, presence and join/leave, Redis or NATS for multi-node *(unverified feature names)*. Closest OSS to "managed pub/sub you run yourself".
- **Socket.IO + Redis adapter:** Easiest start for Node teams. The Redis adapter is fire-and-forget pub/sub: a node that is down or reconnecting misses messages; connection-state recovery is opt-in and short-lived *(unverified)*. You still need the per-channel log and cursors.
- **Phoenix Channels + Presence:** BEAM's process-per-connection model is what Discord and WhatsApp-style systems are built on. Phoenix Presence replicates presence as a CRDT across nodes (no single presence server), but it is still a broadcast of joins/leaves to everyone in a topic: apply the size threshold *(unverified detail)*.
- **EMQX / VerneMQ:** MQTT brokers clustering millions of device sessions; QoS and persistent sessions solve offline buffering per client; chat ordering per channel still needs a `seq` in the payload. Gateway draining in MQTT is the broker's cluster-migration feature *(unverified)*.
- **Not in the matrix (SaaS notes):** Ably, Pusher Channels, PubNub, Stream Chat: per-connection/per-message pricing, built-in presence and history; the honest SaaS answer for < 1M concurrents. Their message limits and presence-member caps (e.g. presence channels limited to ~100 members on some plans *(unverified)*) are the same N² lesson priced in.

Footnote: `Indicative; verify against current vendor docs. "Verified Dec 2026" means read from the vendor's documentation on the build date; (unverified) cells need a check before shipping.`

---

## 4. AI-Systems Angle (concise; render in the Cloud & AI tab)

- **Token streaming is a long-lived connection.** Every LLM chat response is an SSE or WebSocket stream lasting 10–120 s (longer for agents). A gateway deploy that hard-kills pods cuts thousands of in-flight generations; drain windows must exceed the longest stream, and streams should be **resumable by event index** (the client reconnects with its last received token/event offset, exactly like RAMEN's `seq`) rather than regenerated (which burns GPU time).
- **Reconnect storms hit GPUs, not auth.** If a dropped stream is retried as a new completion, the reconnect herd becomes an inference herd. Make the request id an idempotency key (M07 UUIDv7, generated once client-side) and cache the in-flight result keyed by it.
- **KV-cache affinity is session stickiness.** Prefix-aware routing pins a conversation to the replica holding its KV cache. It has the same rebalance problem as gateway sockets: new replicas sit cold until conversations end, and a replica loss forces a full "re-bootstrap" (re-prefill of the whole history). Cap affinity (bounded load) and accept some re-prefill.
- **Multi-user AI channels need per-channel `seq`.** When several humans and agents post into one thread, the model's context must be built from one ordered log (per-channel sequence assigned by the channel owner), not from arrival order at different services; tool results reference the `seq` of the call they answer.
- **Presence-like ephemera:** "Agent is thinking/typing" and partial-token events are transient: never persist them, drop them under load, and never broadcast them to large channels (the N² rule applies to bots too).
- **The log feeds retrieval.** The message log is the source for embeddings and search over chat history; index asynchronously from the log (CDC is M19), respect retention/deletion (deleted messages must leave the vector index), and partition the index by workspace for tenant isolation.

---

## 5. Flawed Design Doc Exercise

### 5.1 The RFC (≈300 words; render with `DesignDocCritique`, `storageKey: 'mastery-08-chat-system-rfc'`)

```ts
doc: {
  title: 'RFC-412: Realtime Gateway v2 for Workspace Chat',
  author: 'Priya Raman, Messaging Platform',
  status: 'In review',
  date: '2026-11-30',
  reviewers: ['Edge', 'Identity', 'SRE', 'Mobile'],
  sections: [
    { heading: 'Context', blocks: [{ type: 'p', content: [
      'Chat runs on six Socket.IO nodes that share one Redis pub/sub instance, and we lose messages whenever a node restarts. ',
      'Enterprise customers now have channels with more than 40,000 members, and peak load has reached 3M concurrent connections. ',
      'This RFC replaces the nodes with a dedicated gateway fleet and a channel service.'
    ]}]},
    { heading: 'Delivery path', blocks: [{ type: 'p', content: [
      'Each channel is owned by one channel server, chosen by consistent hashing, which assigns the next per-channel sequence number and appends the message to the log. ',
      'Clients attach a client_msg_id so that a retried send is stored only once. ',
      'The channel server pushes the message to every gateway holding a member of that channel. ',
      { text: 'A message is marked delivered, and removed from the recipient\'s pending queue, as soon as a gateway writes it to any of the recipient\'s open sockets. ', flawId: 'ack-on-socket-write' },
      'Devices that were offline fetch messages with a sequence number above their stored cursor when they open the app.'
    ]}]},
    { heading: 'Presence', blocks: [{ type: 'p', content: [
      'Presence servers track which users hold a live socket and expire entries after missed heartbeats. ',
      { text: 'Every status change (online, away, typing) is published to all members of each channel the user belongs to, so member lists are always live. ', flawId: 'presence-broadcast' },
      'Typing events are never written to the log.'
    ]}]},
    { heading: 'Fleet and operations', blocks: [{ type: 'list', items: [
      [ 'Gateways run 75,000 connections per pod across 40 pods in three zones, behind an L4 load balancer. ' ],
      [ { text: 'The fleet autoscales on CPU at 60%, and the load balancer uses least-connections so that new pods fill up first. ', flawId: 'cpu-autoscale-leastconn' } ],
      [ { text: 'Deploys replace 25% of pods per step; pods exit on SIGTERM, and clients reconnect immediately and re-run the boot call that loads channels, unread counts and member presence. ', flawId: 'deploy-no-drain' } ],
      [ 'Messages are stored in a table partitioned by channel and month, with one-year retention for standard workspaces. ' ]
    ]}]}
  ]
}
```
(Word count ≈ 300. Plain segments are of similar length to the flaw segments so no sentence stands out. The plain "consistent hashing / per-channel seq / client_msg_id / cursor" sentences are deliberately **correct** design; reviewers who flag them should get the "not a flaw" miss.)

### 5.2 Flaws and Staff-level review comments

| id | severity | category | location | Flaw |
|---|---|---|---|---|
| `deploy-no-drain` | critical | Reconnect storm | Fleet and operations, bullet 3 | Hard-kill deploy of 25% of sockets per step + immediate reconnect + full re-bootstrap per reconnect: 750k bootstraps in seconds, metastable |
| `presence-broadcast` | critical | Presence fan-out | Presence, sentence 2 | Status and typing broadcast to every member of every channel: O(N²) in 40k-member channels, worst exactly during reconnect storms |
| `ack-on-socket-write` | major | Delivery semantics | Delivery path, sentence 4 | "Delivered" on socket write to *any* device: lost on gateway/network failure, and other devices of the user never get it from the pending queue |
| `cpu-autoscale-leastconn` | major | Connection balancing | Fleet and operations, bullet 2 | Scaling on CPU with long-lived sockets that never move; least-connections funnels every new socket (and the next reconnect herd) onto the empty pods |

**Comments (Staff reviewer; `fix` is the collapsible "Suggested fix"):**

1. **`deploy-no-drain`:** "One deploy step drops 25% of 3M sockets: 750,000 clients reconnect in the same second, and each reconnect is a token check, a handshake and a full boot (channels, unread counts, member presence). If bootstrap handles ~10k/s, the first second is 75× over capacity; attempts that time out still cost work, so goodput collapses, and with immediate reconnect the retries alone keep load above capacity after the deploy step is over. That is a metastable outage caused by a routine deploy, four times per release. The current problem ('we lose messages when a node restarts') becomes 'we lose the whole fleet when we deploy'." **Fix:** "Drain: on SIGTERM stop accepting, then send a server 'reconnect' frame to sockets spread over 60–120 s (`preStop` + `terminationGracePeriodSeconds` longer than the drain). Resume tokens: a reconnect carries `{session_id, last_seq per channel}` and gets a delta from an external session store, so a full boot happens only on token miss. Clients: exponential backoff with full jitter on *unplanned* disconnects, server-paced on planned ones. An admission semaphore on boot (Discord's pattern: skip/queue when in-flight > limit) and per-pod connection slow-start. Deploy 5% per step."
2. **`presence-broadcast`:** "In a 40,000-member channel with 30% online, one status change is 12,000 deliveries; typing is several changes per message. Steady state is already n²·p·φ (40k² × 6/h × 0.3 ≈ 800k deliveries/s from one channel), and when a deploy step reconnects 10,000 of its members, offline+online flaps generate 2 × 10k × 12k = 240M deliveries in the minutes the fleet is weakest. Discord's 30k-member guilds took 0.9–2.1 s to publish one event before they rebuilt fan-out." **Fix:** "Clients subscribe to presence only for users on screen (Slack's model, ≤ 50–200 per client); large channels show counts or lazy-load statuses; typing only for channels the user has open and never above a member threshold; a 30–60 s grace before publishing 'offline' so a reconnect inside it emits nothing; presence events are droppable under load."
3. **`ack-on-socket-write`:** "A successful `write()` means the kernel buffered bytes, not that the phone has them: a gateway crash, a mobile network drop or a half-open TCP connection loses the message after we have marked it delivered. 'Any of the recipient's sockets' also means the laptop ack removes it from the pending queue before the phone ever connects, so the phone shows a gap or nothing. The sender sees 'delivered' for a message nobody read." **Fix:** "Drop the per-user pending queue: the per-channel log is the truth, each **device** keeps `last_seq` per channel, the client acks `seq` (or a batch watermark) after persisting locally, and gateways resend from the first unacked `seq` on reconnect (RAMEN's model). Delivery and read receipts are per-device/per-user watermarks (`delivered_seq`, `last_read_seq`), not per-message rows. Clients dedupe by `seq`; a gap in `seq` triggers a fetch from the log. Offline devices get an M06 push and sync on open."
4. **`cpu-autoscale-leastconn`:** "Gateway CPU tracks message traffic, but the binding resources are sockets, memory (~20 KB per TLS connection in LinkedIn's measurements) and handshakes/s. A pod added at 60% CPU receives no existing sockets: long-lived connections stay on the hot pods for hours (8 h socket life → ~13 h to rebalance). Least-connections then sends every new socket to the fresh pods, so the next reconnect herd lands on a handful of cold pods whose handshake capacity is a fraction of the fleet's." **Fix:** "Scale on connections per pod and handshake rate with headroom for a zone loss (survivors hold N+1). Round robin (or power-of-two choices) with a per-pod admission cap and slow-start instead of least-connections. A randomized max connection lifetime (e.g. 30–60 min, jittered) so the fleet rebalances continuously, and planned reconnects are spread rather than synchronized."

(Flaw numbers are indicative; recompute in the review text if RFC inputs change.)

---

## 6. Interview Drills & Back-of-the-Envelope Calculator

### 6.1 Estimation exercise (`kind: 'estimate'`, id `mastery-08-chat-system-fleet-sizing`, difficulty `core`)

**Prompt:** "Size the real-time tier for a workplace chat product: 50M DAU, 10M peak concurrent connections. Gateways hold up to 100k sockets each and you run them at 70% of that. Clients heartbeat every 30 s. Each DAU sends 40 messages/day, peak is 3× average, and each message is delivered to 8 online recipients on average. Messages are ~300 bytes stored, RF 3. Auth handles 20k reconnects/s; when one gateway dies you want the reconnect offered load at most 50% of auth."

**Givens:** 10M peak sockets · 100k max per gateway at 70% target · heartbeat 30 s · 50M DAU × 40 msgs/day · peak 3× · 8 online recipients per message · 300 B per message · RF 3 · auth 20k/s · target ρ ≤ 0.5.

| Input id | Label | Unit | Answer | Tolerance | Hint |
|---|---|---|---|---|---|
| `gateways` | Gateways needed at peak | pods | 143 | 1.2 | 10M ÷ (100k × 0.7). |
| `heartbeats` | Heartbeats per second at peak | /s | 333000 | 1.3 | 10M sockets ÷ 30 s. |
| `deliveries` | Peak deliveries per second | /s | 556000 | 1.5 | 50M × 40 ÷ 86,400 = average sends/s; × 3 for peak; × 8 recipients. |
| `storage` | Message storage per day incl. RF | TB | 1.8 | 1.3 | 2B messages × 300 B × 3. |
| `jitter` | Minimum jitter window when one gateway dies | s | 7 | 1.5 | Sockets per gateway at 70% = 70k. They must arrive at ≤ 0.5 × 20k/s. |

**Solution (step-by-step check):**
1. Gateways: `10,000,000 ÷ 70,000 = 142.9 → 143`. Add zone headroom: with 3 zones, survivors must hold everything, so 143 × 1.5 ≈ 215 pods (or run at ~47% per pod). Interviewers want this second number.
2. Heartbeats: `10M ÷ 30 = 333k/s`: more than message traffic. Heartbeats terminate at the gateway (never forwarded); presence is derived from socket liveness, not from heartbeat writes to a database.
3. Deliveries: `50M × 40 = 2B/day`; `÷ 86,400 = 23.1k/s` average; `× 3 = 69.4k sends/s` peak; `× 8 = 556k deliveries/s`. Per gateway: `556k ÷ 143 ≈ 3.9k/s`, easy; the hard part is routing each message to the right gateways (channel → subscribed gateways map), not bandwidth.
4. Storage: `2B × 300 B = 600 GB/day`; `× 3 = 1.8 TB/day`, ~660 TB/year before compression: retention policy and tiering are part of the design, not an afterthought.
5. Jitter: one gateway = 70k sockets; offered rate must be ≤ `0.5 × 20k = 10k/s`; `70k ÷ 10k = 7 s` minimum window (use ~10–30 s with backoff). A whole zone (≈ 3.3M sockets) at the same rule needs `330 s`: zone loss is a capacity-planning event for auth and bootstrap, not just for gateways, and resume tokens cut bootstrap cost by ~10–20×.

### 6.2 Defend exercises (`kind: 'defend'`; ids prefixed `mastery-08-chat-system-`; `minWords` 80)

**D1: `deploy-without-users-noticing` (difficulty `core`), "Ship a gateway release at peak."** Prompt: "You run 150 gateway pods holding 10M WebSockets. Today every deploy causes a 5-minute spike of connection errors and a brief auth outage. Design the deploy and reconnect path so a release at peak is invisible to users." Rubric:
- *Diagnose:* "Each pod restart drops ~67k sockets; each reconnect = handshake + token + full bootstrap; synchronized retries keep load above capacity" / mid: "add more auth servers" / red flag: "deploy at night" as the whole answer.
- *Drain:* "Stop accepting, server-paced 'reconnect' frames over 60–120 s, grace period longer than the drain, small batches (2–5%)".
- *Make reconnect cheap:* "Resume token + external session store; client sends last `seq` per channel; delta catch-up; full boot only on miss".
- *Client policy and admission:* "Backoff with full jitter on unplanned disconnects; admission semaphore on bootstrap/auth; LB slow-start; round robin not least-conn".
- *Presence:* "Grace period so planned reconnects emit no offline/online flaps".
- *Verify:* "Metrics: reconnects/s vs admission capacity, resume hit ratio, p99 time-to-reconnected, presence deliveries; game-day a zone loss".
Model answer: 2% per step (3 pods, ~200k sockets) drained over 120 s → ~1.7k/s per step, well under auth; ≥ 95% resume hit rate makes bootstrap ~10× cheaper; jittered backoff 1–30 s for crashes; semaphore caps in-flight boots per bootstrap pod; presence grace 60 s; deploy of 150 pods takes ~50 steps × ~2.5 min ≈ 2 h: accept it, or blue/green the fleet with server-paced migration.

**D2: `ordering-and-multi-device` (difficulty `staff`), "No gaps, no duplicates, any number of devices."** Prompt: "A user has a phone, a laptop and a tablet. Group messages must appear in the same order on every device, never twice, and never missing after reconnects, gateway crashes or a device being offline for a week. Read receipts and unread badges must agree across devices. Design the ordering, delivery and sync model." Rubric:
- *Order source:* "One owner per channel (consistent hash / partition leader) assigns a gapless per-channel `seq` at append; message id (Snowflake/UUIDv7, M07) is for uniqueness only" / mid: "sort by timestamp" / red flag: "the client's timestamp".
- *Idempotent send:* "`client_msg_id` dedupe at the channel owner so retries don't create two `seq`s".
- *Per-device cursor:* "Each device stores `last_seq` per channel; push is best-effort at-least-once; dedupe by `seq`; a `seq` gap triggers a range fetch from the log".
- *Receipts:* "Delivered and read are watermarks (`delivered_seq`, `last_read_seq` per user/device per channel); unread = `latest_seq − last_read_seq`; read on one device clears badges on others via a sync event".
- *Long offline:* "Beyond log retention or too many channels: fall back to snapshot (latest N per channel + unread counts), like Messenger's snapshot + delta; push via M06 meanwhile".
- *Failure:* "Channel owner failover must not reuse `seq` (fenced leadership: M15); ordering across channels is not promised".
Model answer: channel servers own channels via a consistent-hash ring (Slack's CS); append `(channel_id, seq)` to the log with a uniqueness constraint on `(channel_id, client_msg_id)`; gateways push `{channel, seq, msg}`; clients ack watermarks every few seconds; on reconnect send `{channel: last_seq}` for active channels and fetch deltas; inactive channels lazily on open; receipts as watermarks broadcast to the user's own devices only; snapshot path for > 7 days offline.

**D3: `presence-at-100k` (difficulty `staff`), "Show who is online in a 100k-member channel."** Prompt: "Product wants green dots next to every member in channels of up to 100,000 members, plus 'N people are typing'. Estimate the cost of the naive design and propose what you would ship." Rubric:
- *Quantify:* "Naive cost ≈ n²·p·φ: 100k² × 6/h × 0.3 ≈ 5M deliveries/s from one channel; a reconnect of 10% of members = 2 × 10k × 30k = 600M" / mid: "use Redis pub/sub, it's fast".
- *Degrade by size:* "Exact for 1:1 and small groups; visible-only subscriptions (≤ 50–200 per client) for large; counts or lazy fetch above a threshold".
- *Debounce:* "Grace period before 'offline', coalesce status updates per second, drop under load".
- *Typing:* "Only for clients with the channel open, aggregated ('several people are typing'), never above a threshold, never persisted".
- *Source of truth:* "Presence from socket liveness on gateways, sharded by user (Slack's PS), not from heartbeat writes to a DB; tolerate staleness of tens of seconds".
Model answer: subscribe-on-view with a cap; presence servers sharded by user id; gateways batch presence diffs per client every 1–2 s; channels > 1k members show online count from an approximate counter; 60 s offline grace; typing limited to channels < 1k members with the channel open.

### 6.3 Quick-check MCQ (`kind: 'mcq'`, id `mastery-08-chat-system-receipts`, difficulty `warmup`)
**Prompt:** "Your chat client shows a message as 'delivered'. Which statements about a correct design are true?" Options:
- The recipient device acknowledged the message's `seq` (or a watermark ≥ it) after storing it locally. **(correct)** Explanation: only a client ack proves receipt; RAMEN resends from the first unacked `seq`.
- The gateway's socket write returned successfully, so the message can be removed from the server. (Wrong: kernel buffers and half-open connections lose it; the log must keep it.)
- Each of the user's devices tracks its own `last_seq` per channel, so the phone can be behind the laptop without losing messages. **(correct)** Explanation: per-device cursors make multi-device sync a range read from the log.
- Read receipts are best stored as one row per (message, reader) so group read counts are exact and cheap. (Wrong: that is O(messages × members) writes; a per-(user, channel) `last_read_seq` watermark gives the same answer for "read up to here" with one write per read event.)

---

## 7. Verified Reading Room

URLs below were fetched in this session (Dec 2026) and loaded. None is in the Continuity Ledger (Discord's 2017 Elixir post is a different article from the "trillions of messages" reading). The first five are the required readings; supplementary follows.

1. **Sameera Thangudu (Slack). "Real-time Messaging" (11 Apr 2023).** https://slack.engineering/real-time-messaging/ *(loaded, read in full)*
   *Takeaway:* Slack splits real-time into stateful in-memory Channel Servers (each owns channels via a consistent hash ring managed by CHARMs in Consul, ~16M channels per host at peak), stateful Gateway Servers that hold users' WebSocket subscriptions and are the only multi-region tier, and Presence Servers sharded by user that only serve presence for users visible on screen. It works because ownership is explicit: a failed channel server is replaced in under 20 s with only that slice of channels seeing delayed delivery, and a bad region is drained to the nearest good one rather than letting clients find their own way.
2. **Stanislav Vishnevskiy (Discord). "How Discord Scaled Elixir to 5,000,000 Concurrent Users" (6 Jul 2017).** https://discord.com/blog/how-discord-scaled-elixir-to-5-000-000-concurrent-users *(loaded, read in full)*
   *Takeaway:* Guild processes fanning out to up to 30,000 sessions took 0.9–2.1 s per event until Manifold batched sends per remote node; reconnect bursts made consistent-hash ring lookups (~30 s per session-server restart) a bottleneck until FastGlobal cut lookups to 0.3 µs. The failure worth memorising: ~5M sessions calling ten guild-registry processes timed out, stayed queued and were retried until VMs ran out of memory and outages cascaded; a semaphore that skips the call when too many are in flight fixed it, where a circuit breaker would have stopped all attempts.
3. **Thangavelu, Raja, Mahajan, Medisetty (Uber). "Uber's Real-Time Push Platform" (18 Dec 2020).** https://www.uber.com/blog/real-time-push-platform/ *(loaded)*
   *Takeaway:* RAMEN replaced polling (once 80% of API gateway requests) with SSE streams carrying per-connection sequence numbers: the client reconnects with the highest `seq` it saw and the server resends from the first undelivered one, with 4 s heartbeats, a 7 s dead-connection rule, periodic acks and per-message TTL and priority. Generation 1 (Node.js + Ringpop gossip) suffered inconsistent topology and message loss as the ring grew; generation 2 on Netty + Helix/ZooKeeper with Cassandra (and Redis as a "capacity cache" against thundering herds) reached 1.5M+ concurrent connections, 250k msgs/s and 99.99% server-side reliability, and batched 30 s acks then motivated a move to gRPC streams with immediate acks.
4. **Akhilesh Gupta, Cliff Snyder (LinkedIn). "Instant Messaging at LinkedIn: Scaling to Hundreds of Thousands of Persistent Connections on One Machine" (24 Oct 2016).** https://www.linkedin.com/blog/engineering/archive/instant-messaging-at-linkedin-scaling-to-hundreds-of-thousands- *(loaded; original engineering.linkedin.com URL 301-redirects here)*
   *Takeaway:* LinkedIn held 100k concurrent SSE connections per node with Play/Akka (one actor per connection), but only after hitting, in order, the `somaxconn` accept backlog (default 128), a per-connection `HashedWheelTimer` thread leak ("unable to create new native thread"), the 30k open-files limit, and JVM heap (~20 KB per TLS connection, heap raised 4 → 16 GB). The lesson for capacity planning: a gateway's connection ceiling is set by kernel and runtime limits and memory per socket, not CPU, which is why CPU-based autoscaling of gateways misleads.
5. **Jeremy Fein (Meta). "Building Mobile-First Infrastructure for Messenger" (9 Oct 2014).** https://engineering.fb.com/production-engineering/building-mobile-first-infrastructure-for-messenger/ *(loaded)*
   *Takeaway:* Messenger moved from "push a hint, then pull a huge JSON" to snapshot + delta over MQTT, backed by Iris, a totally ordered queue of updates with separate pointers for each consumer (the app and the storage tier) that advance only on success, so an offline phone or a slow disk never blocks real-time delivery. Recent updates come from memory, about a week from the queue's flash-backed MySQL store, and older history from the disk tier; the result was ~40% less non-media data and ~20% fewer users seeing send errors, i.e. cursor-based sync is both a correctness and a mobile-network efficiency win.

Supplementary (loaded): InfoQ, Susheel Aroskar (Netflix) "Scaling Push Messaging for Millions of Devices @Netflix" (QCon NY 2018, published 14 Aug 2018): https://www.infoq.com/presentations/neflix-push-messaging-scale (page loaded with summary, bio and slide/MP3 links only; no transcript was read. Zuul Push details such as randomized connection lifetimes and reconnect herds after forced migrations come from secondary summaries and are **not** quoted as verified in the chapter.)

Vendor docs read for the matrix (loaded): API Gateway WebSocket quotas https://docs.aws.amazon.com/apigateway/latest/developerguide/apigateway-execution-service-websocket-limits-table.html · Azure Web PubSub https://learn.microsoft.com/en-us/azure/azure-web-pubsub/ (billing model and performance pages) · Firebase RTDB limits https://firebase.google.com/docs/database/usage/limits · Cloud Run WebSockets https://docs.cloud.google.com/run/docs/triggering/websockets.

Considered and not cited: Slack "Slack's Incident on 2-22-22" (a cache-boot cascade and metastability: reserve for `mastery-23-overload-control`) · Uber "Next Gen Push Platform on gRPC" (2022) · LinkedIn "Real-Time Presence Platform" (2018) · AppSync Events quotas page (body did not render; all AppSync cells unverified).

---

## 8. Builder notes and deliberate deviations

- Folder `src/chapters/mastery/08-chat-system/`, registry entry `id: 'mastery-08-chat-system'`, `book: 'mastery'`, `number: 8`, title `Design a Chat System`. Tabs (storageKey `mastery-08-chat-system-tabs`): Core & Simulator · Cloud & AI Map · Design Doc Critique · Interview Drills · Real-World Blogs.
- Core & Simulator tab: the "Need / naive / why it breaks / what works" table from section 1 as a compact `<table>`, the three trade-offs as a short list, then Gateway Fleet Lab. Keep the brief under one screen.
- Copy the shape of `ddia/06-replication` / M07 (`Simulator.tsx` with presets + Advanced `<details>` with three sub-headings). The built-in `qps` slider is relabelled `Online connections` with unit `conns`.
- The time-step loop in 2.5 Step 5 runs inside `simulate` (≤ 961 iterations, fixed-size `Float64Array`s); memoize the result on params + canvas state so the chart and metrics share one run.
- Controls that do not apply are disabled with `disabledText`: Reconnect policy shows `server-paced` for `Deploy (drain)`; Drain window `n/a` unless drain; Deploy batch `n/a` unless deploy; Max connection lifetime only affects scale-out (show `n/a` otherwise).
- Deliberate deviation 1: message-store schema, bucketing and retention are taught in the brief, RFC (plain segment) and the estimate, not in the simulator, to stay within the control budget and avoid re-teaching Discord's bucketing (B2 reading) and wide-partition skew (M01).
- Deliberate deviation 2: per-channel ordering and multi-device cursors are in the brief, RFC flaw 3, D2 and the MCQ, not on the canvas (a correct `seq` design shows no visible failure in a load model).
- Deliberate deviation 3: metastability is shown (time-step loop, "not recovered" label) but its theory and shedding policies are deferred to M23 in one line.
- Deliberate deviation 4: Netflix Zuul Push is supplementary only; its specific mechanics are not cited as verified. Matrix cells marked *(unverified)* must be verified or removed before shipping.
- All ids and storage keys prefixed `mastery-08-chat-system-`.
### Build deviations (recorded at build time, 2026-12-02)

- **Connections slider:** the built-in `qps` slider is a linear 100k–20M slider in 100k steps (initial 2M); the spec's log steps (100k … 20M) are not available on the built-in control.
- **Presence storm total (§2.5 step 7):** `stormEvents` uses `D_inChannel = D_total × n_L / C` over the whole deploy, as the formula says. The preset text's "375M deliveries" is wave 1 only; with four waves the model gives ~1.5B deliveries and a storm rate near 4.9M/s (presence ≈ 300%).
- **Grace period:** the spec says a 30 s grace "removes most storm events", but `fracWithinGrace = connected by t = grace / D_total` is only ~23% in that preset because admission, not the grace, paces recovery. The chart and text report the computed value.
- **Zone-loss recovery with Resume On + Jitter:** ~126 s in the model, not ~50 s: the 300k refused clients keep offering ~10k attempts/s, which competes with the 1M reconnecting clients.
- **Drain retries:** for `Deploy (drain)` the first attempt is server-paced; failed attempts retry with jittered backoff. The Reconnect policy control shows `server-paced` instead of the segmented choice.
- **Hottest gateway** uses `C ÷ G_live` after the herd settles (spec); the Fresh gateways sublabel shows the per-pod load that least-connections would give them.
- **Least-connections scale-out:** `oldUtil_1h` = `x0 · exp(−3600 / L)` floored at the target (the spec gives only T_bal and the hot-pod rate for this branch).
- **Per-pod kill:** each clicked gateway group kills one pod (C ÷ G clients), as the spec says; the canvas draws the whole group down.
- **Reading 4 URL:** the LinkedIn URL in the spec ends in `…hundreds-of-thousands-` (truncated); it is rendered as written with a note that it may need a title search.
- **Matrix cells:** tags kept as written. Every *(unverified)* cell is still tagged on the page and was not re-verified in this build (AppSync, IoT Core, SignalR, Firestore, Centrifugo, Socket.IO, Phoenix, EMQX and others).
- **Tabs `storageKey`:** `mastery-08-chat-system-tabs`.
