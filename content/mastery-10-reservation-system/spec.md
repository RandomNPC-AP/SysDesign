# Spec: M10 · Design a Ticketing / Reservation System

- **Slug / chapter id:** `mastery-10-reservation-system` → `src/chapters/mastery/10-reservation-system/` (`index.tsx`, `sim.ts`, `data.tsx`, `Simulator.tsx`).
- **Type:** Case Study → pressures `mastery-09-isolation-levels` (lost update, write skew, phantoms, `FOR UPDATE`, version checks, SSI aborts and the Poisson overlap model `p = 1 − e^(−λT/K)` are **applied** here, not re-derived).
- **Synthesized sources:** Alex Xu SDI Vol 2 Ch 7 Hotel Reservation System (room-type inventory per date, reservation API with idempotency key, optimistic vs pessimistic locking vs DB constraints, overbooking %, scaling by hotel id) · DDIA 2nd Ed Ch 8 (write skew in meeting-room booking, materializing conflicts, check-then-insert phantoms) · Ford, Richards, Sadalage, Dehghani *Software Architecture: The Hard Parts* Ch 9 Data Ownership (single-writer ownership of inventory, joint ownership across services and channels).
- **3-Lens angle:** FAANG = a stadium on-sale is billions of requests for ~50–70k seats; the waiting room is **admission control sized to the inventory write path**, not a UI nicety, and it should tell people when inventory is gone instead of queueing them for nothing (Ticketmaster Eras Tour, 3.5B system requests, 4× previous peak). Data/Infra = inventory syndicated to partner channels (OTAs, resellers) is a replicated counter with sync lag: oversell of the last rooms is a function of `partner sales rate × sync lag − stop-sell buffer`, and overbooking / walk policy plus nightly reconciliation are business decisions. SaaS = one Postgres with a unique constraint (or `EXCLUDE` for date ranges), a conditional `UPDATE … WHERE status = 'open'`, and `FOR UPDATE SKIP LOCKED` for best-available beats a Redis distributed lock; the lock is at most a latency optimisation, never the source of truth.
- **Overlap boundary (enforced):**
  - Multi-region LWW inventory oversell, CRDT/PN counters and escrow are `ddia-06-replication`. Everything here is **single-region, one primary**; the only multi-copy inventory is the partner-channel sync, modelled as a lagging counter, not as replication.
  - Isolation anomalies and their per-engine behaviour are M09. This chapter names the anomaly ("check-then-insert = phantom/write skew", "best-available `LIMIT 1 FOR UPDATE` = hot head row") and spends its depth on the **booking-specific** fix: constraints, conditional writes, `SKIP LOCKED`, hold lifecycle.
  - Fencing tokens, lease safety proofs and Redlock analysis are `mastery-15-consensus`; TTL locks that double-launch jobs are `mastery-16-job-scheduler`. Here the Redis lock appears only as "a lock with a lease is advisory; the database constraint is the guard", in one simulator strategy and one RFC flaw. Fencing is referenced in one line.
  - Payment idempotency across a PSP, webhooks, outbox and the ledger are `mastery-17` / `mastery-18`. Here idempotency keys cover only the **reserve/hold API** (duplicate holds from client timeouts). Payment is a black box with a conversion rate.
  - Shedding, adaptive concurrency, breakers and metastability are `mastery-23-overload-control`; limiter algorithms are `mastery-24`. The waiting room here is a **FIFO admission queue with a fixed release rate** tied to the inventory write path, and the inventory-aware "stop the queue" decision.
  - No retry-storm flaw (B2), no hot counter row across shards (M01), no cache-race flaw (M03), no ORM lost-update or write-skew-under-RR flaw (M09). Client retries appear only as the source of **duplicate holds** when the reserve API has no idempotency key.
  - RFC flaws must not be any already in the Continuity Ledger. Readings must not be GitHub 2018, Cloudflare 2020 Byzantine, Dynamo, Discord trillions, AWS retries, or any source in the Continuity Ledger (Stripe's 2017 idempotency post is in the ledger; this chapter uses Brandur's Postgres implementation instead).
- **Primitives used:** `ArchitectureCanvas` (controlled mode, 4 presets, Advanced drawer with 4 sub-groups, `renderPanel` with a seat-state strip and one Recharts chart), `TradeoffMatrix` (with `category`), `DesignDocCritique`, `ExerciseCard` (`estimate` + `mcq` + 3× `defend`).
- **Honesty rule:** Every constant (DB service time, stall share, writer throughput, partner share) is **indicative**. Facts marked *(verified Dec 2026)* were read from the source in this session; *(unverified)* facts come from memory and must be checked before the matrix ships. The UI footnote says "indicative; verify against current docs". The simulator is a closed-form steady-state model of the on-sale peak (Poisson overlap, Little's law); it is not a seat-by-seat event simulation.

---

## 1. The Mental Model (Executive Brief)

### Core problem
A reservation system sells a **finite, individually identified inventory** (seat 114-K-7, room type "King" on 2026-12-24) to far more people than it has units, under a burst. It must never sell one unit twice, must not strand units in holds nobody will pay for, and must keep the inventory write path alive while demand is 100–1,000× supply. The design has three layers, and interviews probe all three:

| Layer | Question | Senior answer |
|---|---|---|
| **Correctness** | What makes a double sale impossible? | A constraint the **database** enforces on the row that represents the unit: unique `(event_id, seat_id)`, conditional `UPDATE … WHERE status = 'open'` with row-count check, or `EXCLUDE USING GIST (room WITH =, during WITH &&)` for date ranges *(verified Dec 2026, Postgres docs)*. Locks and caches in front are optimisations. |
| **Hold lifecycle** | Who owns a unit between "selected" and "paid", and when does it come back? | A hold is a row with `expires_at`; availability is computed as `status = 'open' OR expires_at < now()` (lazy expiry), so an abandoned hold returns at TTL exactly, not when a sweeper runs. Hold count per buyer is capped; the reserve API is idempotent. |
| **Admission** | How many buyers reach the write path per second? | A waiting room releasing `W = target_util × C_db / attempts_per_buyer` buyers/s, FIFO by arrival token, validated at the edge without a backend call, and **closed when remaining inventory ÷ seats-per-order ÷ conversion < queue position**. |

Hotel vs seat inventory (Alex Xu Ch 7): hotels sell **room types per night**, so inventory is a counter row `(hotel_id, room_type_id, date) → total, reserved`, and a 3-night booking updates 3 rows in one transaction (lock them in date order to avoid deadlocks). Overbooking is an explicit policy: `reserved + n ≤ total × (1 + overbook%)` *(Alex Xu uses 10%; from memory)*. Specific-room or time-slot booking uses a range exclusion constraint instead of counters.

### Why naive solutions fail at scale
1. **"Check availability, then insert the booking."** Two buyers read "open", both insert a booking row. Each writes a *different* row, so neither row lock nor snapshot isolation's first-updater-wins fires: it is the phantom/write-skew shape from M09. Only a constraint on the unit (unique index, conditional update of the seat row, exclusion constraint) or SERIALIZABLE stops it.
2. **"Best-available = `SELECT … WHERE status = 'open' ORDER BY rank LIMIT 1 FOR UPDATE`."** Every buyer selects the **same** head row. Waiters queue behind it; when it commits, Postgres re-checks the `WHERE` on the locked row, finds it held, and the waiter gets zero rows and retries. Throughput collapses to `1000 / T` holds/s however many seats exist. `FOR UPDATE SKIP LOCKED` makes each buyer take a different row *(verified Dec 2026: skips rows locked by others; "not appropriate for general purposes", intended for queue-like tables)*.
3. **"A Redis lock per seat makes it safe."** A lease lock (`SET seat:K7 owner NX PX 5000`) is released by time, not by the holder. If the holder stalls past the lease (GC, slow payment call inside the lock, container freeze) or the Redis primary fails over before the key replicates, a second buyer acquires the lock and both write. Without a DB constraint behind it, that is a double sale. With one, the lock adds a network hop and a second failure domain for no correctness gain (fencing tokens are M15).
4. **"Holds expire via a cleanup job / store TTL."** A seat counted as unavailable while any hold row exists is stranded until the sweeper runs. An hourly sweeper adds ~30 min average to a 10 min hold; DynamoDB TTL deletes expired items "typically within a few days" and expired items still appear in reads until deleted *(verified Dec 2026, DynamoDB docs)*. The on-sale shows "sold out" while thousands of seats sit in dead holds, then they reappear in waves.
5. **"Clients retry on timeout; the API is a POST."** Under load, a reserve that commits after the client's 3 s timeout is retried and creates a **second hold** for the same buyer. Without an idempotency key, overload converts directly into stranded inventory and breaches per-buyer limits.
6. **"Autoscale the app tier for the on-sale."** The bottleneck is the inventory rows, not stateless compute. Autoscaling reacts in minutes; the spike is seconds (SeatGeek: "autoscaling alone can't absorb sudden spikes") *(verified Dec 2026)*. More app pods just add more contenders for the same rows.
7. **"Queue everyone fairly."** A fair queue of 2M people for 28k orders makes 1.95M people wait 30+ minutes to be told "sold out" (Shopify's first throttle: waits up to 40 min, often to find items sold out) *(verified Dec 2026)*. Inventory-aware admission ends the queue early.

### The 3 trade-offs interviewers actually probe
1. **Where correctness lives: DB constraint vs distributed lock vs single writer.** *Mid-level:* "use a distributed lock (Redis/ZooKeeper) on the seat". *Senior/Staff:* the unit's row is the serialisation point; a unique/exclusion constraint or conditional update is the guard, idempotent and crash-safe; a single-writer queue per event (Kafka partition / SQS FIFO message group) is the alternative when the write path must be totally ordered or the store has no constraints, at the cost of an async "pending" UX and a per-event throughput ceiling; a Redis lock is only a latency shortcut and must never be the only guard.
2. **Hold TTL and expiry mechanics vs conversion and stranded inventory.** *Mid-level:* "hold for 10 minutes". *Senior/Staff:* TTL is a trade between payment completion (3-D Secure, wallets) and inventory velocity; abandoned holds `= hold rate × (1 − conversion)` are stranded for `TTL + expiry delay` (Little's law); lazy expiry in the availability predicate makes delay 0; time to sell 99% ≈ `k × (TTL + delay)` with `k = ln 100 / ln(1/(1 − c))` release waves; cap holds per buyer and shorten TTL for bot-like behaviour.
3. **Admission control vs fairness vs honesty.** *Mid-level:* "add a queue page". *Senior/Staff:* release rate is derived from the inventory write path (`W = u·C/a`), not from web capacity; tokens are signed and checked at the edge so the queue survives backend failure (Cloudflare, SeatGeek); FIFO by first-arrival timestamp (Shopify's PID-controlled threshold fixed lottery-style variance); bots are filtered before the queue (Verified Fan, per-account caps); the queue is closed or positions are told "unlikely" once remaining inventory can't reach them.

---

## 2. Interactive Simulator Spec: "On-Sale Lab"

One canvas: **fans and bots** hit an **edge waiting room** (optional), admitted buyers call the **reserve API**, which uses a chosen **concurrency strategy** against the **inventory DB primary** (seats/holds/bookings), optionally via a **Redis lock** or a **single-writer queue**. A **hold expirer** returns abandoned holds; a **payment** step converts holds to bookings; an optional **partner channel** sells from a lagging copy. The user picks the strategy, seat-selection mode, waiting room and hold TTL, and watches double bookings, conflict and timeout rates, DB load, lock wait, duplicate holds, seats in dead holds and time to sell out.

Fixed model assumptions (stated in the canvas description): one region, one inventory primary; one seat per hold; Poisson arrivals at the on-sale peak; contention is approximated with M09's overlap model per contended key; a "seat taken" result makes the buyer retry another seat up to `R = 3` times; every timed-out request is retried once by the client.

### 2.1 Nodes

| id | label | kind | x | y | sublabel | failable |
|---|---|---|---|---|---|---|
| `fans` | Fans + bots | client | 5 | 45 | `{qps}/s at open` | no |
| `room` | Waiting room (edge) | lb | 21 | 45 | `release {W}/s` or `off (pass-through)` | yes (= waiting room down: fails open, all traffic passes) |
| `api` | Reserve API | service | 39 | 45 | `{strategyLabel} · {selection}` | no |
| `lock` | Redis lock | cache | 39 | 14 | `lease {lease} ms` (idle unless strategy = Redis lock) | yes (= lock store down: reserves fail) |
| `writer` | Single-writer queue | queue | 39 | 80 | `≤ {WRITER_CAP}/s per event` (idle unless strategy = Single writer) | no |
| `db` | Inventory DB (primary) | db | 62 | 45 | `{N} seats · {dbUtil}%` | yes |
| `expirer` | Hold expiry | service | 84 | 80 | `lazy` / `sweep every {X} min` / `store TTL (days)` | yes (= sweeper stopped; lazy mode unaffected) |
| `psp` | Payment | external | 84 | 45 | `{c}% of holds pay` | no |
| `partner` | Partner channel (OTA) | external | 84 | 14 | `sync {L} s` / `allotment {A}%` / hidden when none | no |

`height = 400`. No `capacityQps`; `simulate` sets health and utilisation. Group: `{ id: 'region', label: 'Single region', x: 30, y: 4, w: 66, h: 90 }`. Canvas `controls.partition` omitted.

### 2.2 Edges

| id | from → to | async | label |
|---|---|---|---|
| `e-fr` | fans → room | no | `{qps}/s` |
| `e-ra` | room → api | no | `{lambdaIn}/s admitted` (`{queueWait} wait`) |
| `e-al` | api → lock | no | `{lockOps}/s SET NX` |
| `e-aw` | api → writer | yes | `{attempts}/s commands` |
| `e-ad` | api → db | no | `{attempts}/s attempts` (`×{amp}`) |
| `e-wd` | writer → db | no | `{writerRate}/s` |
| `e-dp` | db → psp | no | `{holdRate}/s holds` |
| `e-ed` | expirer → db | yes | `{deadRate}/s dead holds · back after {res}` |
| `e-pd` | partner → db | yes | `sync every {L} s` / `allotment` |

Edge state: severed when either end is down; `e-al` idle unless strategy = Redis lock; `e-aw`, `e-wd` idle unless strategy = Single writer (then `e-ad` idle); `e-pd` and the `partner` node hidden (idle, dimmed) when partner mode = none. Health: `db` degraded `dbUtil > 0.8`, critical `≥ 1`; `api` critical when double bookings > 0 (rose, alive); `room` degraded when queue wait > 1 h; `expirer` degraded when dead-hold delay > TTL; `partner` critical when oversold > 0.

### 2.3 Controls (always visible: 5)

| # | Control | Type | Range / options | Default |
|---|---|---|---|---|
| 1 | Arrival rate at open | built-in `qps` slider, unit `buyers/s` | 100 – 200,000, log steps (100, 500, 2k, 5k, 20k, 50k, 100k, 200k) | 5,000 |
| 2 | Concurrency strategy | SelectInput | `Check then insert` · `Version check` · `SELECT FOR UPDATE` · `FOR UPDATE SKIP LOCKED` · `Redis lock (lease)` · `Single-writer queue` | Version check |
| 3 | Seat selection | Segmented | `Pick your seat` · `Best available` | Pick your seat |
| 4 | Waiting room | Toggle | on / off | off |
| 5 | Hold TTL | Slider (min) | 2, 5, 10, 15, 30 | 10 |

Strategy templates (code caption under the controls):
- **Check then insert:** `SELECT status FROM seats WHERE id = :s` → if open → `INSERT INTO bookings (event_id, seat_id, …)`.
- **Version check:** `UPDATE seats SET status = 'held', hold_id = :h, version = version + 1 WHERE id = :s AND version = :v` → 0 rows = taken.
- **SELECT FOR UPDATE:** pick: `SELECT … WHERE id = :s FOR UPDATE`; best: `SELECT … WHERE event_id = :e AND status = 'open' ORDER BY rank LIMIT 1 FOR UPDATE` → `UPDATE … SET status = 'held'`.
- **SKIP LOCKED:** best: `… ORDER BY rank LIMIT 1 FOR UPDATE SKIP LOCKED`; pick: behaves like `NOWAIT` on the chosen seat (instant "taken").
- **Redis lock:** `SET seat:{id} {hold_id} NX PX {lease}` → DB write → `DEL` (compare-and-delete).
- **Single-writer queue:** enqueue `{event_id, buyer, seat|best}` to one ordered partition per event; one consumer applies commands sequentially and replies asynchronously.

Plus built-in click-to-fail on `room` (fails open), `lock` (all Redis-lock reserves fail), `db` (everything down) and `expirer` (sweeper stops; lazy expiry unaffected).

### 2.4 Advanced drawer (`<details>`, collapsed; four sub-groups)

**Inventory & demand**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Seats N | Slider | 5,000 · 20,000 · 50,000 · 70,000 | 50,000 | K, sell-out |
| Hot-seat share (pick mode) | Slider (%) | 1, 5, 20, 100 (share of seats that attract nearly all picks) | 5 | `K_pick = N × hot` |
| Conversion c | Slider (%) | 20, 40, 60, 80, 95 | 60 | Paid vs abandoned holds |

**Database & locks**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| DB capacity C (reserve txns/s) | Slider | 1k, 2k, 5k, 10k, 20k | 5,000 | DB utilisation |
| Read-to-write window T (ms) | Slider | 5, 20, 50, 200, 1,000 | 50 | Overlap, lock hold |
| Unique constraint on `(event_id, seat_id)` | Toggle | on / off | on | Backstop for check-then-insert and Redis lock |
| Redis lease (ms) | Slider | 1,000, 5,000, 30,000 | 5,000 | Lock expiry; disabled `n/a (not Redis)` otherwise |
| Holder stall (ms) | Slider | 0, 500, 2,000, 8,000, 30,000 (`slow payment call inside the lock`) | 0 | Lease overrun |

**API & holds**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Idempotency key on reserve | Toggle | on / off | on | Duplicate holds |
| Hold expiry | Segmented | `Lazy (expires_at in query)` · `Sweeper` · `Store TTL (days)` | Lazy | Dead-hold delay |
| Sweep interval (min) | Slider | 1, 5, 15, 60 | 15 | Sweeper delay; disabled unless Sweeper |

**Waiting room & channels**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Release rate W (buyers/s) | Slider | 100, 500, 1,000, 2,000, 5,000, 20,000 | 2,000 | Admission; disabled `off` when waiting room off |
| Partner channel | Segmented | `None` · `Shared pool (synced)` · `Fixed allotment` | None | Oversell |
| Sync lag L (s) | Slider | 5, 60, 300, 900 | 60 | Shared-pool oversell |
| Stop-sell buffer (seats) | Slider | 0, 10, 50, 200 | 0 | Shared-pool oversell |

### 2.5 State rules and math (pure, deterministic, bounded)

Closed-form, no randomness. `simulate = makeSimulate(params)` memoized on params. Every output passes through `finite()`.

**Constants (indicative)**
```
BASE_DB_MS        = 5          // reserve txn latency at low load
CLIENT_TIMEOUT_MS = 3000       // client gives up and retries once
R                 = 3          // "seat taken" → buyer/auto-pick retries
STALL_SHARE       = 0.01       // share of lock holders that stall for `stall` ms
WRITER_CAP        = 500        // single-writer commands/s per event (~2 ms each)
REDIS_MS          = 1          // extra hop for the lock
BURST_S           = 600        // arrival burst at open (waiting-room queue)
SALE_S            = 3600       // on-sale window for residence clamps
STORE_TTL_DELAY_S = 172800     // "typically within a few days" → 48 h indicative
PARTNER_SHARE     = 0.10       // partner sales as a share of direct paid holds
WAIT_CAP_MS       = 5000       // ">5 s (saturated)"
TIME_CAP_S        = 172800     // ">48 h"
AMP_CAP           = 8
```

**Step 1: admission**
```
λ      = qps
λin    = (waitingRoom && !roomFailed) ? min(λ, W) : λ          // room failed → fails open
queued = waitingRoom && λ > W ? (λ − W) * BURST_S : 0
queueWait_s   = W > 0 ? min(queued / W, TIME_CAP_S) : 0          // wait for the last arrival of the burst
buyersNeeded  = N / max(c, 0.01)                                 // holds needed to sell everything (1 seat/hold)
queuedForNothing = waitingRoom ? max(λ * BURST_S − buyersNeeded, 0) : 0
```

**Step 2: contended keys and overlap (Poisson, from M09)**
```
K = selection == 'pick'
      ? max(N * hot, 1)
      : (strategy in {skiplocked, writer} ? N : 1)     // best-available without SKIP LOCKED: everyone hits the head row
m(λa) = λa * (T / 1000) / K
s(λa) = m > 1e-9 ? (1 − exp(−min(m, 50))) / m : 1      // share of attempts that win their key-window
loss  = 1 − s                                           // "seat taken" / abort / zero rows
// SKIP LOCKED best-available and single writer best-available: loss = 0
// fixed point (3 deterministic iterations), timeouts from step 4 included from iteration 2:
amp   = min((1 − loss^(R+1)) / max(1 − loss, 1e-9), AMP_CAP)   (loss == 1 → R + 1)
λa    = λin * amp * (1 + pTimeout)
```

**Step 3: outcome per strategy (per attempt)**

| Strategy | dbl (double-sale prob.) | lateFail (fails after user saw "held") | lock | notes |
|---|---|---|---|---|
| Check then insert | unique ? 0 : `loss` | 0 (unique → `loss` becomes "taken" errors) | none | both rows insert; phantom shape |
| Version check | 0 | 0 | none | losers get 0 rows, retry |
| SELECT FOR UPDATE | 0 | 0 | row, `h = T` | losers wait, then see "held" (EvalPlanQual) |
| SKIP LOCKED | 0 | 0 | best: none (no waits); pick: none (NOWAIT) | best: `loss = 0` |
| Redis lock | unique ? 0 : `pStall` | unique ? `pStall` : 0 | none (lock store) | `pStall = stall > lease ? STALL_SHARE × (1 − e^(−λa·(stall − lease)/1000/K)) : 0`; +`REDIS_MS` |
| Single-writer queue | 0 | 0 | none | ceiling `WRITER_CAP`; async reply; best: `loss = 0` |

**Step 4: load, waits, timeouts**
```
attempts = min(λa, 1e9)
dbIn     = strategy == writer ? min(attempts, WRITER_CAP) : attempts
rho      = dbIn / C
served   = rho > 1 ? 1 / rho : 1
dbLatMs  = rho < 1 ? min(BASE_DB_MS / (1 − rho), WAIT_CAP_MS) : WAIT_CAP_MS     // ">5 s (saturated)"
// row locks (FOR UPDATE only)
rhoRow   = lock == row ? λa * (T / 1000) / K : 0
lockCeil = lock == row ? K * 1000 / T : 1e12
waitMean = rhoRow < 1 ? T * rhoRow / (1 − rhoRow) : WAIT_CAP_MS
waitP99  = rhoRow < 1 ? min(T + waitMean * ln(100), WAIT_CAP_MS) : WAIT_CAP_MS
// single writer
rhoW     = strategy == writer ? attempts / WRITER_CAP : 0
writerLagS = rhoW > 1 ? min((attempts − WRITER_CAP) * BURST_S / WRITER_CAP, TIME_CAP_S) : 0
latMean  = dbLatMs + (lock == row ? waitMean : 0) + (strategy == redis ? REDIS_MS : 0)
pTail    = rho >= 1 || rhoRow >= 1 ? 0.5 : min(exp(−CLIENT_TIMEOUT_MS / max(latMean, 1e-3)), 1)
pTimeout = min(max(1 − served, rhoRow >= 1 ? 1 − min(lockCeil / max(λa, 1e-9), 1) : 0) + pTail * (1 − (1 − served)), 1)
// writer strategy: async reply, no client timeout (pTimeout = 0); the UX cost is writerLagS
```

**Step 5: holds, doubles, duplicates, dead holds**
```
winners   = λin * (1 − loss^(R+1)) * served
holdRate  = min(winners, lockCeil, strategy == writer ? WRITER_CAP : 1e12)
ghost     = holdRate * pTail                         // committed after the client gave up
dupHolds  = idempotency ? 0 : ghost                  // retry creates a second hold
dblRate   = holdRate * dbl                           // double bookings/s
lateRate  = holdRate * lateFail                      // "seat lost at payment"
paidRate  = holdRate * c
deadRate  = holdRate * (1 − c) + dupHolds            // holds nobody will pay for
delayS    = expiry == lazy ? 0 : expiry == sweeper ? sweepMin * 60 / 2 : STORE_TTL_DELAY_S
          (expirer node failed && expiry != lazy → delayS = SALE_S)
resS      = TTL_min * 60 + delayS
tFull     = min(N / max(holdRate + dupHolds, 1e-9), TIME_CAP_S)        // first "sold out"
deadAtFull = min(deadRate * min(resS, tFull), N)
waves     = ln(100) / ln(1 / max(1 − c, 0.01))       // release waves to sell 99%
t99       = min(tFull + waves * resS, TIME_CAP_S)
doubleTotal = min(dblRate * tFull, N)
```

**Step 6: partner channel**
```
partnerRate = PARTNER_SHARE * paidRate
oversold    = mode == shared ? min(max(partnerRate * L − buffer, 0), N) : 0
fenced      = mode == allotment ? 0.10 * N : 0       // shown as "{fenced} seats held back for partner (released at cut-off)"
```

**Bounds at slider extremes.** `qps = 200k`, waiting room off, best-available + FOR UPDATE, `T = 1000`: `m` clamps at 50 in `exp`, `s = (1 − e^-50)/m` finite and > 0, `amp ≤ 8`, `rhoRow` huge → saturated labels, `lockCeil = 1/s`, `tFull` capped at 48 h. `c = 95%`: `waves = ln100/ln20 ≈ 1.5`. `c = 20%` with `1 − c = 0.8`: `waves ≈ 20.6`. `W = 100`, `qps = 100`: `queued = 0`. `db` down: `holdRate = 0` → `tFull = TIME_CAP_S` displayed `n/a (DB down)`. All divisions guarded with `max(·, 1e-9)`; `exp` arguments ≤ 0.

### 2.6 Metrics row (`CanvasMetric[]`, ≤ 8)

| Label | Value | Tone |
|---|---|---|
| Double bookings | `{dblRate}/s · {doubleTotal} by sell-out` (+ `· {oversold} oversold via partner` when > 0) | ok if 0, bad otherwise |
| Reserve outcomes | `{holdRate}/s held · {loss}% seat-taken · {lateRate}/s lost at payment` | ok `loss < 5%`, warn `< 50%`, bad |
| DB load | `{attempts}/s · {rho}%` (`×{amp}`) | ok `< 70%`, warn `< 100%`, bad |
| Lock wait p99 / queue lag | `{waitP99} ms` / `{writerLagS} s pending` / `no locks` | ok `< 100 ms`, warn `< 1 s`, bad |
| Client timeouts | `{pTimeout}% · {dupHolds}/s duplicate holds` | ok 0, warn `< 1%`, bad |
| Dead holds at sell-out | `{deadAtFull} seats ({pct}%) · back after {resS}` | ok if `delayS = 0` and pct < 20%, warn, bad if delay > TTL |
| Time to sell | `first sold-out {tFull} · 99% sold {t99}` | ok `t99 < 1 h`, warn `< 6 h`, bad |
| Waiting room | `off` / `wait {queueWait} · {queuedForNothing} queued past inventory` | ok / warn > 15 min / bad > 1 h or queued-for-nothing > 10× N |

Tooltips state the formula in one line (e.g. `dead holds = hold rate × (1 − c) × (TTL + expiry delay)`).

### 2.7 `renderPanel`
1. **Seat-state strip** (plain JSX): one horizontal 100% bar for inventory at the first sell-out moment, segments `emerald` paid/in-checkout (`holdRate × c × min(TTL, tFull)` capped), `amber` dead holds (`deadAtFull`), `rose` double-sold (`doubleTotal`) and oversold, `zinc` still open. Labels in mono. No animation under `prefers-reduced-motion`.
2. **Holds/s and double bookings/s vs arrival rate** (Recharts line chart): x = qps sweep (100, 500, 2k, 5k, 20k, 50k, 100k, 200k, log axis), series `holds/s`, `doubles/s`, `duplicate holds/s`, `DB util %` (right axis, capped at 1,000%), evaluated with the current params; reference line at the current qps and, when the waiting room is on, at `W`. All values through `finite()`; log y floor 0.01.

### 2.8 Events (each failure explains why)
Emit exactly the ones that apply:
- Check-then-insert, unique off: `{loss}% of reserve attempts overlap another on the same seat within {T} ms. Both read "open" and each inserted its own booking row, so no row lock or snapshot conflict fires (the phantom shape from M09): {dblRate} double bookings/s. Add a unique constraint on (event_id, seat_id) or write the seat row conditionally.`
- Check-then-insert, unique on: `The unique constraint rejects the second booking: {loss}% of attempts fail with a unique violation and become "seat taken". Correct, but every loser did a full transaction first.`
- Best-available without SKIP LOCKED: `Every buyer selects the same "next best" seat (ORDER BY rank LIMIT 1), so all {λin}/s contend on one row. {strategy == forupdate ? 'They queue behind its lock; the winner commits, the rest re-check and find it held.' : 'All but one lose and retry.'} Ceiling ≈ {1000/T} holds/s for {N} seats. Use FOR UPDATE SKIP LOCKED.`
- SKIP LOCKED best-available: `Each transaction skipped rows locked by others and took the next open seat: no waits, no conflicts, {holdRate} holds/s limited only by DB capacity.`
- Pick mode hot seats: `{hot×100}% of seats attract nearly all picks (K = {K}); at {λa}/s each hot seat sees {m} attempts per {T} ms window: {loss}% get "seat taken".`
- Redis lease overrun: `{STALL_SHARE×100}% of lock holders stalled {stall} ms, longer than the {lease} ms lease. The key expired and a second buyer acquired the same seat's lock. {unique ? 'The unique constraint caught it: {lateRate}/s buyers lose the seat at payment.' : '{dblRate} double bookings/s: the lock was the only guard.'} A lease lock is advisory without a fencing check at the database (M15).`
- Redis store failed: `Lock store down: every reserve that requires the lock fails, although the database is healthy. The lock added a failure domain without adding correctness.`
- Single writer: `One ordered consumer applies {WRITER_CAP} commands/s for this event. {rhoW > 1 ? 'Offered {attempts}/s: backlog grows and buyers wait {writerLagS} s for a "pending" reservation to resolve.' : 'No conflicts or locks; replies are asynchronous.'}`
- FOR UPDATE lock saturation (`rhoRow ≥ 1`): `Each contended seat row is locked {T} ms per attempt and receives {λa·T/1000/K} attempts per window: the lock queue never drains. Ceiling {lockCeil} holds/s.`
- DB saturated: `{attempts}/s reserve attempts (×{amp} from seat-taken retries and timeouts) against {C}/s capacity: {1 − served}% are never served and time out. Autoscaling the API adds contenders, not capacity.`
- Duplicate holds: `{pTail}% of reserves commit after the client's 3 s timeout. The client retries without an idempotency key and creates a second hold: {dupHolds}/s holds nobody will pay for.` With key on: `Timed-out retries return the original hold (idempotency key), so overload creates no duplicate holds.`
- Dead holds: `{deadRate}/s holds will never be paid ({(1 − c)×100}% abandonment{dupHolds > 0 ? ' plus duplicates' : ''}). They return after {resS}. At first sell-out {deadAtFull} seats ({pct}%) are in dead holds while fans see "sold out".`
- Sweeper / store TTL: `Expired holds stay counted as unavailable until the {sweeper|TTL process} deletes them: +{delayS} per hold. Put expires_at in the availability predicate (lazy expiry) and delete later.` Store TTL: `DynamoDB TTL deletes expired items "typically within a few days"; expired items still appear in reads until then.`
- Waiting room on: `Admitting {W}/s keeps the DB at {rho}%. The burst queues {queued} people; the last waits {queueWait}. {queuedForNothing > 0 ? '{queuedForNothing} people are queued beyond what the inventory can serve; tell them, or close the queue.' : ''}`
- Waiting room sized above DB (`W·amp > C`): `The waiting room releases {W}/s, but with ×{amp} attempts per buyer the DB needs {W·amp}/s against {C}/s. Size W from the inventory write path, not web capacity.`
- Waiting room failed: `Waiting room down: it fails open, so the full {λ}/s reaches the reserve API.`
- Partner shared pool: `The partner sells from a copy that is {L} s stale. At {partnerRate}/s partner sales, the last {L} s before sell-out oversell {oversold} seats{buffer > 0 ? ' after a {buffer}-seat stop-sell buffer' : ''}. Raise the buffer, shorten the sync, or switch to a fixed allotment.`
- Partner allotment: `A fixed allotment of {fenced} seats cannot oversell, but those seats are unavailable to direct buyers until the partner releases them at cut-off.`

### 2.9 Failure presets (buttons above the canvas; each sets canvas state + params, resets all else to defaults)

| Preset (name) | Real incident / trap | Settings | What the user sees (approx; builder recomputes and updates captions) |
|---|---|---|---|
| **Eras Tour on-sale without admission control** | Ticketmaster, 15 Nov 2022: 3.5B system requests, 4× previous peak, ~15% of interactions with issues *(verified Dec 2026)* | qps 100,000 · SELECT FOR UPDATE · Pick your seat · Waiting room off · TTL 10 · N 50,000 · hot 5% · C 5,000 · idempotency off | `K = 2,500`; fixed point `amp ≈ 3`, ≈ 300k attempts/s, DB ≈ 6,000% (saturated), lock wait `>5 s`, ≈ 98% client timeouts, ≈ 400 duplicate holds/s, ≈ 800 holds/s; first sold-out ≈ 40 s with ≈ 60% of inventory in dead holds. Waiting room on (W 2,000) → DB ≈ 41%, 0 timeouts, ≈ 2,000 holds/s; queue wait for the last of the burst ≈ 8 h with ≈ 60M queued past inventory: the next lesson is closing the queue. |
| **Best-available behind one row lock** | SaaS trap: `ORDER BY rank LIMIT 1 FOR UPDATE` | qps 50,000 · SELECT FOR UPDATE · Best available · Waiting room on · W 2,000 · T 50 | `K = 1`, `rhoRow` ≫ 1, ceiling 20 holds/s, ≈ 4 attempts per buyer, DB saturated by waiters; 50,000 seats take ≈ 42 min to first sell-out. Switch to SKIP LOCKED → ≈ 2,000 holds/s, no lock waits, sold out in ≈ 25 s. |
| **Redis lock held across the payment call** | Lease-lock trap (DDIA Ch 9 process pauses; fencing is M15) | qps 50,000 · Redis lock · Pick your seat · Waiting room on · W 2,000 · lease 5,000 · stall 8,000 · unique off | ≈ 0.9% of holds are double-sold (≈ 18/s, ≈ 450 seats by sell-out). Unique on → 0 doubles, ≈ 18/s buyers lose the seat at payment. Strategy → Version check: same correctness, no lock store. |
| **Hourly hold sweeper** | Hold lifecycle trap (RFC flaw `hold-cleanup-cron`) | qps 20,000 · SKIP LOCKED · Best available · Waiting room on · W 2,000 · TTL 10 · c 40% · expiry Sweeper · sweep 60 | ≈ 1,200 dead holds/s, returned after ≈ 40 min instead of 10; first sold-out ≈ 25 s with ≈ 60% of seats in dead holds; 99% sold after ≈ 6 h vs ≈ 1.5 h with lazy expiry. Store TTL → `>48 h`. |

(Two traps reachable without a preset: **check-then-insert without a unique constraint** — Strategy Check then insert, unique off, any contention; **partner oversell** — Partner Shared pool, L 300 s, buffer 0.)

Reset (built-in) calls `onReset` to restore defaults. Presets display a one-line caption under the buttons.

---

## 3. Cloud & Open-Source Deep Comparison (`<TradeoffMatrix />`)

Booking building-blocks axis (as the ledger asked: "M10 should matrix booking building blocks"). `category` values: `Inventory store`, `Lock / lease`, `Single-writer queue`, `Admission control`. Providers: `aws`, `azure`, `gcp`, `oss`. Facts marked *(verified Dec 2026)* were read in this session; everything else is *(unverified)*. No prices in cells.

Different axis from earlier matrices: Aurora, DynamoDB, Cosmos DB, Spanner, ElastiCache and Kafka appear only for **what stops a double sale, how holds expire, behaviour on a hot item and the booking-specific gotcha**; not isolation defaults (M09), partitioning (M01), caching (M03), fleet ops (M02) or queue internals (M05).

### 3.1 Criteria

| key | label | kind | unit | higherIsBetter | description |
|---|---|---|---|---|---|
| `guard` | Double-sale guard | text | | | What makes the second sale fail |
| `dbEnforced` | Enforced by the store | boolean | | | Survives client bugs, pauses and retries |
| `holdExpiry` | Hold expiry | text | | | How a hold returns to the pool, and how late |
| `hotItem` | Hot item behaviour | text | | | What happens when thousands want the same unit |
| `gotcha` | Booking gotcha | text | | | The failure teams hit in production |
| `ops` | Safe by default | rating | | true | 5 = hard to get wrong |

### 3.2 Options (values; `notes` in 3.3)

| id | name | provider | category | guard | dbEnforced | holdExpiry | hotItem | gotcha | ops |
|---|---|---|---|---|---|---|---|---|---|
| `aurora-pg-booking` | Aurora / RDS PostgreSQL | aws | Inventory store | Unique index; conditional `UPDATE … WHERE status='open'`; `EXCLUDE USING GIST` for ranges *(verified, PG docs)* | true | Lazy: `expires_at` in the availability predicate | Row lock queue; `SKIP LOCKED` for best-available *(verified)* | `LIMIT 1 FOR UPDATE` head-row convoy | 5 |
| `dynamodb-booking` | DynamoDB conditional writes + TTL | aws | Inventory store | `ConditionExpression attribute_not_exists(pk)` / `status = :open` *(unverified syntax detail)* | true | TTL deletes "typically within a few days"; expired items still readable *(verified)* | Item on one partition; throttles before it queues *(unverified)* | Using TTL as hold expiry strands seats | 4 |
| `cosmos-booking` | Cosmos DB (ETag, unique keys, TTL) | azure | Inventory store | `If-Match` ETag; unique key policy per logical partition *(unverified)* | true | TTL in background with spare RUs; expired items not returned *(unverified)* | Single logical partition RU cap for one event *(unverified)* | Unique keys are scoped to a logical partition | 3 |
| `spanner-booking` | Spanner | gcp | Inventory store | Unique index or insert-on-PK in a read-write txn *(unverified)* | true | App-level `expires_at`; TTL policies delete later *(unverified)* | Lock contention → `ABORTED` and retry *(unverified)* | Retried txn function re-runs side effects | 4 |
| `mysql-booking` | MySQL 8 InnoDB | oss | Inventory store | Unique index; conditional `UPDATE`; `SKIP LOCKED` / `NOWAIT` since 8.0 *(unverified version)* | true | Lazy predicate or event scheduler | Gap/next-key locks under RR can deadlock inserts (M09) | No range exclusion constraint for date overlaps | 4 |
| `elasticache-lock` | ElastiCache / MemoryDB for Valkey lock | aws | Lock / lease | `SET key val NX PX ms` *(unverified)* | false | Lease expiry (by time, not by holder) | Fast fail on contended key | Async replication: lock lost on failover; lease overrun on pauses | 2 |
| `redlock` | Redis / Valkey Redlock | oss | Lock / lease | Majority of N independent nodes *(unverified)* | false | Lease | Fast fail | Still timing-dependent without fencing (M15) | 1 |
| `sqs-fifo-writer` | SQS FIFO (message group = event) | aws | Single-writer queue | Ordered per message group; one consumer applies commands *(unverified)* | false (consumer logic) | Consumer schedules expiry | Per-group throughput ceiling; queue lag instead of locks *(unverified limits)* | Dedup window is 5 min; consumer still needs a DB guard *(unverified)* | 3 |
| `servicebus-sessions` | Azure Service Bus sessions | azure | Single-writer queue | Session-locked FIFO per session id *(unverified)* | false | Consumer schedules expiry (scheduled messages) *(unverified)* | One active receiver per session | Session lock lost → redelivery; handler must be idempotent | 3 |
| `kafka-writer` | Kafka partition per event, single consumer | oss | Single-writer queue | Per-partition order; one consumer per partition | false | Consumer-side timers | Ceiling = one consumer's apply rate | Rebalance pauses the event's writer (M05) | 2 |
| `aws-vwr` | Virtual Waiting Room on AWS (solution) | aws | Admission control | n/a (admission) | false | Token expiry *(unverified)* | Release rate set by operator/API *(unverified)* | A deployable solution, not a managed service *(unverified)* | 3 |
| `frontdoor-queueit` | Azure Front Door + Queue-it | azure | Admission control | n/a | false | Queue token | Third-party queue at the edge | No native Azure waiting room *(unverified)* | 3 |
| `armor-recaptcha` | Cloud Armor rate rules + reCAPTCHA Enterprise | gcp | Admission control | n/a | false | n/a | Rejects or throttles; no FIFO queue *(unverified)* | Rate limiting is not a fair queue: retries race | 2 |
| `cf-waiting-room` | Cloudflare Waiting Room | oss | Admission control | n/a | false | Session duration in an encrypted cookie *(verified)* | Total active users + new users/min; per-DC slot shares *(verified)* | Small local overshoot by design during propagation *(verified)* | 4 |

(`provider: 'oss'` is used for Cloudflare Waiting Room and Redlock as "outside the three clouds"; footnote says so.)

### 3.3 Notes (expandable per row; render all)

- **Aurora / RDS PostgreSQL:** The strongest booking store for single-region: `UNIQUE (event_id, seat_id)` on bookings, conditional `UPDATE seats SET status='held', hold_id=:h, expires_at=now()+:ttl WHERE id=:s AND (status='open' OR expires_at < now()) RETURNING id` as the hold (lazy expiry built in), `EXCLUDE USING GIST (room WITH =, during WITH &&)` with `btree_gist` for room-nights or time slots *(verified Dec 2026, PG docs)*. `FOR UPDATE SKIP LOCKED` (9.5+) for best-available and for hold-expiry workers *(verified, depesz / commit message)*. Holds per buyer: partial unique index or a counter row per buyer.
- **DynamoDB conditional writes + TTL:** A conditional `PutItem`/`UpdateItem` per seat is a correct guard. Do not rely on TTL to release holds: deletion happens "typically within a few days", expired items still appear in reads and must be filtered with a filter expression, and TTL deletes appear in Streams as service deletions *(verified Dec 2026)*. Store `expires_at` and include it in the condition (`attribute_not_exists(hold) OR expires_at < :now`). A single hot item is bounded by its partition (M01; not re-matrixed).
- **Cosmos DB:** ETag `If-Match` gives optimistic concurrency per item; unique key policies are enforced within a logical partition only, so partition inventory by event *(unverified)*. TTL deletion runs in the background on leftover RUs; expired items are reportedly not returned by queries even before deletion *(unverified; verify before claiming lazy semantics)*.
- **Spanner:** Read-write transactions lock what they read; contention appears as `ABORTED` and client libraries re-run the transaction function, so payment calls and emails must be outside it *(unverified mechanism names)*. Row-deletion (TTL) policies are a cleanup tool, not a hold expiry *(unverified)*.
- **MySQL 8 InnoDB:** Has `SKIP LOCKED` and `NOWAIT` *(unverified version: 8.0)*. Check-then-insert under the default REPEATABLE READ takes next-key locks that block competing inserts but deadlock (M09); a unique index is simpler. No exclusion constraints: date-range overlap needs per-night rows or a materialized per-room-night table.
- **ElastiCache / MemoryDB for Valkey lock:** `SET NX PX` gives a lease. ElastiCache replicates asynchronously, so a failover can lose a just-acquired lock; MemoryDB's durable log narrows that but does not fix holder pauses *(unverified durability detail)*. Use only to shed duplicate clicks early; the DB constraint stays the guard.
- **Redis / Valkey Redlock:** Majority-of-N acquisition reduces single-node loss but its safety still depends on bounded pauses and clock drift; the debate and fencing tokens are M15 (Kleppmann's analysis is reserved there).
- **SQS FIFO (message group = event):** One message group per event gives ordered, single-consumer application of reserve commands; throughput limits per queue and per group, and the 5-minute deduplication window, need checking *(all unverified)*. UX becomes async ("we're confirming your seats"). The consumer still writes with a DB guard so a redelivered message is harmless.
- **Azure Service Bus sessions:** Sessions give FIFO with one active receiver per session id (event); session lock expiry causes redelivery, so handlers must be idempotent *(unverified)*.
- **Kafka partition per event:** Single consumer per partition gives a single writer; a consumer-group rebalance pauses every event on that partition (M05 mechanics, not re-taught). Hot events need a dedicated partition.
- **Virtual Waiting Room on AWS:** An AWS Solutions implementation (API Gateway, Lambda, DynamoDB/ElastiCache, CloudFront) that issues queue positions and signed tokens; you operate it *(unverified composition)*.
- **Azure Front Door + Queue-it:** Azure has no first-party waiting room *(unverified)*; Queue-it integrates at the edge with signed tokens. Front Door WAF rate limits are not a queue.
- **Cloud Armor rate rules + reCAPTCHA Enterprise:** Good bot filtering and per-client rate limits *(unverified features)*, but no FIFO queue: rejected users retry and the fastest clients (bots) win.
- **Cloudflare Waiting Room:** Admission by Total Active Users and New Users per Minute; users grouped into one-minute buckets served oldest-first; slots split across data centres by traffic ratio from two minutes earlier, then evenly across workers, synced through Durable Objects; state in an encrypted cookie *(verified Dec 2026, Cloudflare 2021)*. Overshoot is local and small by design.

Footnote: `Indicative; verify against current vendor docs. "Verified Dec 2026" means read from the vendor documentation or a cited reading on the build date; unmarked or (unverified) cells need a check. Cloudflare and Redlock are listed under 'oss' as "outside AWS/Azure/GCP", not because they are open source products.`

---

## 4. AI-Systems Angle (concise; render in the Cloud & AI tab)

- **GPU capacity is reservation inventory.** Time-boxed accelerator reservations (e.g. capacity blocks for ML on the major clouds *(unverified product names)*) are room-nights: per-cluster-per-hour counters or range exclusion constraints, holds with TTL during checkout, and partner/region syndication with stop-sell buffers.
- **Inference admission is a waiting room.** An LLM serving fleet has a hard KV-cache budget; admitting requests faster than the batch scheduler can hold their KV blocks causes preemption and recompute. Release rate should be derived from KV-cache capacity (the "inventory write path"), with a FIFO or priority queue in front, not from HTTP concurrency.
- **KV-cache blocks are held seats.** A request that stalls (slow client streaming, tool call) keeps its blocks; hold TTLs and lazy reclamation for idle sessions are the same stranded-inventory math (`dead blocks = idle rate × (timeout + reclaim delay)`).
- **Agents book on your behalf.** Agentic tool calls (`reserve_seat`, `book_room`) are retried by the agent loop on timeouts and model re-plans; without an idempotency key per intent, an agent creates duplicate holds exactly like a mobile client. Give the tool a client-generated key and return the original hold.
- **AI bots in on-sales.** LLM-driven browsing agents look like humans to naive bot checks; per-account hold caps, verified-fan registration and hold TTL shortening for suspicious sessions matter more than CAPTCHAs.
- **Quota and credit pools.** Per-tenant token quotas sold across "channels" (API keys, regions) behave like partner inventory: a lagging shared counter oversells by `rate × sync lag`; use allotments per region or a stop-sell buffer.

---

## 5. Flawed Design Doc Exercise

### 5.1 The RFC (≈300 words; render with `DesignDocCritique`, `storageKey: 'mastery-10-reservation-system-rfc'`)

```ts
doc: {
  title: 'RFC-518: Reserved Seating for Arena On-Sales',
  author: 'Daniel Okafor, Ticketing Platform',
  status: 'In review',
  date: '2026-12-03',
  reviewers: ['Payments', 'Database Reliability', 'Edge Platform'],
  sections: [
    { heading: 'Context', blocks: [{ type: 'p', content: [
      'Today every arena show is general admission, so tickets are a single counter per event. ',
      'Promoters want reserved seating with a seat map and a best-available button for the spring tour. ',
      'Peak on-sales have historically drawn about 40,000 buyers in the first minute.'
    ]}]},
    { heading: 'Data model', blocks: [{ type: 'p', content: [
      'A seats table holds one row per seat with event_id, section, row, number and a rank for best-available. ',
      'Confirmed purchases go into a bookings table keyed by booking_id, with event_id and seat_id columns. ',
      'Both tables live in the existing Postgres 16 cluster used by orders.'
    ]}]},
    { heading: 'Reserving seats', blocks: [{ type: 'p', content: [
      { text: 'Before touching Postgres, the API takes a Redis lock on seat:{id} with a five-second expiry; because Redis serializes access to each seat, bookings does not need a uniqueness constraint on (event_id, seat_id). ', flawId: 'redis-lock-only-guard' },
      { text: 'Best-available runs SELECT … WHERE status = \'open\' ORDER BY rank LIMIT 1 FOR UPDATE and marks that seat held in the same transaction. ', flawId: 'best-available-head-row' },
      'The seat map refreshes every five seconds from a read replica.'
    ]}]},
    { heading: 'Holds and checkout', blocks: [{ type: 'p', content: [
      'A reserve call writes a row to holds with a ten-minute expires_at and returns the hold to the client. ',
      { text: 'A seat is shown as available only when it has no row in holds; an hourly cron deletes expired holds so their seats return to sale. ', flawId: 'hold-cleanup-cron' },
      'Checkout converts the hold into a booking after the payment provider confirms.'
    ]}]},
    { heading: 'Client behaviour', blocks: [{ type: 'p', content: [
      { text: 'The mobile app retries POST /reserve after a three-second timeout with jittered backoff, and each call creates a new hold for the buyer. ', flawId: 'reserve-not-idempotent' },
      'Buyers may hold up to eight seats at a time. ',
      'We will load test with production-sized seat maps before the first show.'
    ]}]}
  ]
}
```
(Word count ≈ 300. Plain segments are kept close in length to flaw segments so no sentence stands out.)

### 5.2 Flaws and Staff-level review comments

| id | severity | category | location | Flaw |
|---|---|---|---|---|
| `redis-lock-only-guard` | critical | Correctness / lease lock | Reserving seats, sentence 1 | A Redis lease lock is the only double-sale guard; no unique constraint on `(event_id, seat_id)` |
| `best-available-head-row` | major | Contention | Reserving seats, sentence 2 | `ORDER BY rank LIMIT 1 FOR UPDATE` makes every best-available buyer queue on the same row |
| `hold-cleanup-cron` | major | Hold lifecycle | Holds and checkout, sentence 2 | Availability = "no hold row"; expired holds return only when an hourly cron deletes them |
| `reserve-not-idempotent` | major | API idempotency | Client behaviour, sentence 1 | Timeout retries without an idempotency key create duplicate holds and bypass the per-buyer limit |

**Comments (Staff reviewer; `fix` is the collapsible "Suggested fix"):**

1. **`redis-lock-only-guard`:** "The Redis key is a lease: it is released by the clock, not by the holder. Any holder that stalls past five seconds (a GC pause, a slow Postgres commit at peak, a container freeze) loses the lock while it still believes it owns the seat; the next buyer acquires it and both insert into `bookings`. A Redis primary failover can also drop a just-written key because replication is asynchronous. With no unique constraint, nothing in the database stops the second row: two people get the same seat, and you find out at the gate. 'Redis serializes access' is true only while every holder finishes inside the lease." **Fix:** "Make the database the guard: `UNIQUE (event_id, seat_id)` on bookings and a conditional hold `UPDATE seats SET status='held', hold_id=:h, expires_at=now()+'10 min' WHERE id=:s AND (status='open' OR expires_at < now())` checked for one affected row. Drop the Redis lock, or keep it only to reject duplicate clicks early. If an external lock is ever required, the write must carry a fencing token the store checks (M15)."
2. **`best-available-head-row`:** "Every best-available request selects the same lowest-rank open seat, so all of them wait on one row lock. When the holder commits, each waiter re-evaluates the `WHERE` against the locked row, finds it held, and returns zero rows; the app retries and queues again on the next head. With a 50 ms transaction the whole event sells at about 20 seats/s however many seats exist, and the waiters pin connections the pick-your-seat flow needs. At 40,000 buyers in the first minute that is a 33-minute spinner (`40,000 ÷ 20/s`)." **Fix:** "`… ORDER BY rank LIMIT :n FOR UPDATE SKIP LOCKED` so each transaction takes the next unlocked seats; keep the transaction to the single statement plus the hold update. For adjacent-seat blocks, lock candidate blocks with `SKIP LOCKED` in rank order. Pre-partition the seat map by section if one section is still hot."
3. **`hold-cleanup-cron`:** "A seat is unavailable while *any* hold row exists, so an abandoned ten-minute hold blocks the seat for ten minutes plus up to an hour (≈ 40 minutes on average). At a 60% checkout conversion, ≈ 40% of first-minute holds are abandoned: the event shows sold out while thousands of seats sit in dead holds, then they reappear in hourly waves and buyers who left the queue never see them. The cron's large delete at the top of the hour also competes with checkout writes." **Fix:** "Put expiry in the availability predicate (`status='open' OR expires_at < now()`) and in the conditional hold update so an expired hold is reclaimable the instant it expires (lazy expiry). Delete expired rows later in small batches (`DELETE … WHERE id IN (SELECT id … LIMIT 1000 FOR UPDATE SKIP LOCKED)`). Emit 'dead hold seat-minutes' as an on-sale metric."
4. **`reserve-not-idempotent`:** "Under on-sale load some reserves commit after the app's three-second timeout. The retry creates a second hold, then a third: the buyer holds seats they will never pay for, the eight-seat limit is counted per request rather than per intent, and each duplicate strands a seat for the hold TTL. Overload is converted directly into lost inventory, at exactly the moment inventory is scarcest. Jittered backoff spreads the retries; it doesn't make them safe." **Fix:** "Require an `Idempotency-Key` per reserve intent (client-generated UUID), store it with a unique index `(buyer_id, key)` in the same transaction as the hold, and return the original hold on retry (409 if still in progress or if parameters differ). Enforce the per-buyer limit on active holds in the database, not in the client. Expire keys after the hold TTL plus a margin."

(Flaw numbers are indicative; recompute them in the review text if RFC inputs change.)

---

## 6. Interview Drills & Back-of-the-Envelope Calculator

### 6.1 Estimation exercise (`kind: 'estimate'`, id `mastery-10-reservation-system-onsale-sizing`, difficulty `core`)

**Prompt:** "A stadium on-sale: 70,000 seats, 2,000,000 people in the waiting room at open. Orders average 2.5 seats. The inventory database sustains 1,000 reserve transactions/s and you want it at 70% utilisation. Each admitted buyer makes 1.25 reserve attempts on average (seat-taken retries). Holds last 10 minutes; 60% of holds are paid, the rest are abandoned and return to sale at expiry."

**Givens:** `N = 70,000` · queue `Q = 2,000,000` · 2.5 seats/order · `C = 1,000` txn/s · target `u = 0.7` · 1.25 attempts/buyer · TTL 10 min · conversion 60% · one hold per admitted buyer.

| Input id | Label | Unit | Answer | Tolerance | Hint |
|---|---|---|---|---|---|
| `releaseRate` | Waiting-room release rate | buyers/s | 560 | 1.2 | `W = u × C ÷ attempts per buyer`. |
| `fullyHeld` | Seconds until every seat is held (first "sold out") | s | 50 | 1.3 | Seats held per second = W × seats per order. |
| `holdsNeeded` | Holds needed to sell every seat, counting abandoned holds that return | holds | 46,667 | 1.3 | Orders = N ÷ 2.5. Each hold converts with probability 0.6. |
| `queuedForNothing` | People in the queue who can never get an order | people | 1.95M | 1.2 | Q minus the holds the inventory can absorb. |
| `waitAtMillion` | Wait for the person at queue position 1,000,000 with no early cut-off | min | 30 | 1.3 | Position ÷ W, in minutes. |

**Solution (step-by-step check):**
1. Release rate: `0.7 × 1,000 ÷ 1.25 = 560 buyers/s`. Sizing from web capacity instead (say 5,000/s) would put `5,000 × 1.25 = 6,250` txn/s on a 1,000/s database.
2. Fully held: `560 × 2.5 = 1,400 seats/s`; `70,000 ÷ 1,400 = 50 s`. The visible "sold out" happens in under a minute.
3. Holds needed: `70,000 ÷ 2.5 = 28,000 orders`; `28,000 ÷ 0.6 ≈ 46,667 holds`. About 28,000 seats (40%) come back 10 minutes after the first wave, then 40% of those, and so on: ≈ `ln 100 / ln(1/0.4) ≈ 5` waves × 10 min ≈ 50 min to sell 99%. With an hourly sweeper each wave takes ≈ 40 min on average: ≈ 3.3 h.
4. Queued for nothing: `2,000,000 − 46,667 ≈ 1,953,333 ≈ 1.95M`. The honest design tells them early (Ticketmaster's own statement: demand implied over 900 stadium shows) *(verified Dec 2026)*.
5. Position 1,000,000: `1,000,000 ÷ 560 ≈ 1,786 s ≈ 30 min` to reach a page that has been sold out since second 50. Close the queue when `remaining seats ÷ 2.5 ÷ 0.6 < position`.

### 6.2 Defend exercises (`kind: 'defend'`; ids prefixed `mastery-10-reservation-system-`; `minWords` 80)

**D1: `waiting-room` (difficulty `staff`), "Design admission control for a stadium on-sale."** Prompt: "Marketing expects 3M people at 10:00 for 60,000 seats across two shows; last year the site fell over and fans saw carts vanish. Design the waiting room: what sets the release rate, how fairness and bots are handled, what happens when the queue or the backend fails, and when you stop queueing people." Rubric:
- *Release rate from the bottleneck:* "`W = u·C_inventory / attempts per buyer`, adjusted by a controller on DB utilisation or hold rate; not web-tier capacity" / mid: "a queue page in front" / red flag: "autoscale the API".
- *Fairness:* "Arrival token/timestamp signed at first visit; FIFO buckets (Cloudflare one-minute buckets, Shopify timestamp threshold); randomised pre-queue for people who arrive before open, then FIFO" / mid: "random lottery polling" (Shopify v1 variance).
- *Edge-validated tokens:* "Access token checked at the edge without a backend call, queue state decoupled from the product stack (SeatGeek: separate infra), fail-open vs fail-closed decision made in advance".
- *Bots and limits:* "Registration/verified fans, per-account hold caps enforced in the DB, short TTL for suspicious sessions; bots are filtered before the queue, not by the queue".
- *Honesty:* "Inventory-aware cut-off: stop admitting or tell positions beyond `remaining/seatsPerOrder/conversion` they are unlikely; expose returned-hold waves" / red flag: "keep everyone queued until sold out".
Model answer: as above; cite Ticketmaster 2022 (bots and code-less fans drove 3.5B requests) and SeatGeek/Cloudflare designs; target a measurable SLO (holds/s, reserve p99, % of admitted buyers who get a hold).

**D2: `redis-vs-postgres` (difficulty `core`), "Redis lock or Postgres?"** Prompt: "A fitness-studio SaaS (2,000 studios, classes of 20 spots, a few hundred bookings/s at the 7 a.m. release) double-booked spots twice last month. An engineer proposes a Redis distributed lock per class. Argue for the design you would ship." Rubric:
- *Diagnosis:* "Check-then-insert race (phantom shape, M09), likely no unique constraint or capacity check in one statement" / mid: "need a lock" / red flag: "add a sleep/retry".
- *DB guard:* "Per-spot rows with `UNIQUE (class_id, spot_no)`, or capacity counter `UPDATE classes SET booked = booked + 1 WHERE id = :c AND booked < capacity`, plus `UNIQUE (class_id, member_id)`".
- *Why not Redis:* "Lease expiry and failover make it advisory; a second failure domain; still need the constraint; fencing would be required (M15)".
- *Contention:* "A class is a hot row at 7 a.m.: atomic single-statement update holds the lock ~1 ms; `SKIP LOCKED` if assigning specific spots; waitlist via a queue table".
- *Idempotency:* "Booking API keyed by client idempotency key; return the existing booking on retry".
Model answer: Postgres with a conditional counter update or unique spot rows, idempotency key, `SKIP LOCKED` waitlist promotion; Redis only as an optional rate limiter.

**D3: `partner-inventory` (difficulty `staff`), "Selling hotel rooms on four OTAs."** Prompt: "A 300-property hotel group sells through its own site and four OTAs that pull availability every 5 minutes. On peak nights it oversells 1–3 rooms per property and walks guests at ~$400 each. Leadership wants zero oversells without losing OTA revenue. Propose a policy and architecture." Rubric:
- *Model:* "Each channel sells from a lagging copy; expected oversell ≈ channel sales rate × sync lag near sell-out; it's a replicated counter with no write coordination" / mid: "call the OTA API faster" / red flag: "distributed transaction with every OTA".
- *Levers:* "Push (ARI updates on every change) instead of pull; stop-sell buffer (close channels when remaining ≤ k); allotments per channel with release-back cut-off; overbooking % chosen by expected no-show rate vs walk cost" *(industry practice, unverified terminology)*.
- *Ownership:* "Inventory has one owner (the property system); channels hold allotments or request holds through it (Hard Parts Ch 9 single-writer ownership)".
- *Reconciliation:* "Nightly and near-real-time reconciliation of channel reservations vs PMS; detect and resolve before arrival; metrics: oversells/night, walk cost, unsold allotment".
- *Economics:* "Zero oversell costs revenue (buffers, unsold allotments); choose the buffer where marginal walk cost = marginal lost sale".
Model answer: push-based updates, per-property stop-sell buffer sized from channel sales rate × lag, allotments for the high-volume OTA, explicit overbooking budget tied to no-show forecasts, reconciliation job with alerts.

### 6.3 Quick-check MCQ (`kind: 'mcq'`, id `mastery-10-reservation-system-guards`, difficulty `warmup`)
**Prompt:** "Single-region Postgres. Which of these, **on their own**, guarantee that a seat or room-night is never sold twice?" Options:
- A unique index on `bookings (event_id, seat_id)`. **(correct)** Explanation: the second insert fails regardless of timing, retries or client bugs.
- A Redis `SET seat:{id} NX PX 5000` lock taken before inserting the booking. (Wrong: the lease can expire while the holder is paused, and an async-replicated failover can lose the key.)
- `UPDATE seats SET status = 'held' WHERE id = :s AND status = 'open'`, treating 0 affected rows as "taken". **(correct)** Explanation: the row lock plus the re-checked predicate lets exactly one transaction flip the row.
- `SELECT status` at REPEATABLE READ, then `INSERT INTO bookings` if open (no constraint). (Wrong: both transactions insert different rows; snapshot isolation has no write-write conflict to detect.)
- `EXCLUDE USING GIST (room WITH =, during WITH &&)` on room reservations. **(correct)** Explanation: overlapping ranges for the same room are rejected by the constraint *(verified, PG docs)*.

---

## 7. Verified Reading Room

URLs below were fetched in this session (Dec 2026). None is in the Continuity Ledger. The first five are the required readings; supplementary sources follow.

1. **Cloudflare. "Building Waiting Room on Cloudflare Workers and Durable Objects" (George Thomas, 16 June 2021).** https://blog.cloudflare.com/building-waiting-room-on-workers-and-durable-objects/ *(loaded)*
   *Takeaway:* Admission is decided locally: slots (Total Active Users minus active) are split across data centres by the traffic ratio from two minutes earlier and then evenly across workers, with per-DC and global Durable Objects aggregating state and an encrypted cookie carrying each user's bucket and acceptance time. It works because historical ratios don't change and each worker decides without a remote call, so propagation delay can only overshoot a local limit slightly rather than the global one.
2. **SeatGeek (Parra, Pellegrino). "How SeatGeek Successfully Handles High Demand Ticket On-Sales" (QCon Plus, recorded Dec 2022, InfoQ).** https://www.infoq.com/presentations/ticketing-system-virtual-waiting-room/ *(loaded)*
   *Takeaway:* SeatGeek's waiting room is a separate stack (Fastly edge, API Gateway + Lambda, DynamoDB with streams, sharded 10× for throughput) with per-"protected zone" leaky buckets that exchange visitor tokens for access tokens at an exit rate, validated at the edge without backend calls. It worked because autoscaling cannot absorb on-sale spikes, so FIFO admission at a controlled rate and isolation from the product infrastructure keep the inventory path alive.
3. **Shopify (Emil Stolarsky). "Surviving Flashes of High-Write Traffic Using Scriptable Load Balancers", Part I (3 Feb 2017) and Part II (5 Feb 2017).** https://shopify.engineering/surviving-flashes-of-high-write-traffic-using-scriptable-load-balancers-part-i · https://shopify.engineering/surviving-flashes-of-high-write-traffic-using-scriptable-load-balancers-part-ii *(both loaded)*
   *Takeaway:* A leaky-bucket checkout throttle in Nginx/OpenResty Lua protected write-heavy checkout during flash sales, but random polling made the queue a lottery and some buyers waited up to 40 minutes to find items sold out. Part II fixed fairness with a signed first-attempt timestamp and a P-controller-driven admission threshold computed independently per load balancer, deliberately avoiding a shared datastore that would become a failure point under load.
4. **Ticketmaster. "Taylor Swift | The Eras Tour Onsale Explained" (19 Nov 2022).** https://business.ticketmaster.com/press-release/taylor-swift-the-eras-tour-onsale-explained/ *(loaded)*
   *Takeaway:* 3.5M pre-registered, ~1.5M invited with codes, yet bots and code-less fans drove 3.5 billion system requests (4× the previous peak); ~15% of interactions hit issues including passcode validation errors that made fans lose carted tickets, and the general sale was cancelled. It shows that admission control has to start with filtering and honest inventory limits: demand implied over 900 stadium shows, so most of the queue could never be served.
5. **Brandur Leach. "Implementing Stripe-like Idempotency Keys in Postgres" (27 Oct 2017).** https://brandur.org/idempotency-keys *(loaded)*
   *Takeaway:* An `idempotency_keys` table with a unique index on `(user_id, idempotency_key)`, a `locked_at` column and named recovery points makes each request's local work a sequence of atomic phases, returning 409 for concurrent or mismatched retries and resuming from the last recovery point. It works because the key, the lock and the business rows commit in the same Postgres transaction, so a retried reserve can never create a second hold; keys are reaped after ~24–72 h.

Supplementary (loaded): depesz "Waiting for 9.5 – Implement SKIP LOCKED for row-level locks" (Oct 2014; commit by Álvaro Herrera, author Thomas Munro): https://www.depesz.com/2014/10/10/waiting-for-9-5-implement-skip-locked-for-row-level-locks/ · PostgreSQL docs "Range Types: Constraints on Ranges" (`EXCLUDE USING GIST`, `btree_gist`): https://www.postgresql.org/docs/current/rangetypes.html · Amazon DynamoDB "Using time to live (TTL)": https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/TTL.html.

Considered and not cited: AWS Architecture Blog "Build a Virtual Waiting Room with Amazon DynamoDB and AWS Lambda at SeatGeek" (https://aws.amazon.com/blogs/architecture/build-a-virtual-waiting-room-with-amazon-dynamodb-and-aws-lambda-at-seatgeek/; body not returned to the fetcher) · Kleppmann "How to do distributed locking" (2016; reserved for M15, not fetched) · Cockroach Labs "ACID rain" blog (still free for M17).

---

## 8. Builder notes and deliberate deviations

- Folder `src/chapters/mastery/10-reservation-system/`, registry entry `id: 'mastery-10-reservation-system'`, `book: 'mastery'`, `number: 10`, title `Design a Ticketing / Reservation System`. Tabs (storageKey `mastery-10-reservation-system-tabs`): Core & Simulator · Cloud & AI Map · Design Doc Critique · Interview Drills · Real-World Blogs.
- Core & Simulator tab: the three-layer table and the hotel-vs-seat paragraph from section 1, the naive-solutions list collapsed to one line each, the three trade-offs, then On-Sale Lab. Keep the brief under one screen.
- Copy the shape of `ddia/06-replication` (`Simulator.tsx` with presets + Advanced `<details>` with four sub-headings). Strategy uses `SelectInput` (6 options do not fit a Segmented).
- Controls that do not apply are disabled with `disabledText`: Redis lease/stall `n/a (not Redis)`, sweep interval `n/a (lazy)`, release rate `off`, sync lag/buffer `n/a` when partner = None.
- The seat-state strip is plain JSX; no animation under `prefers-reduced-motion`.
- Deliberate deviation 1: one seat per hold in the simulator (orders of 2.5 seats appear only in the estimate) to keep Little's-law outputs readable.
- Deliberate deviation 2: bots are not a simulator control; they appear in the lenses, D1 rubric and AI angle. Their effect is equivalent to a higher arrival rate and lower conversion, both already controllable.
- Deliberate deviation 3: hotel room-type counters and multi-night lock ordering are taught in the brief, MCQ and D3, not simulated; the simulator models seat inventory. The `EXCLUDE` constraint is in the matrix notes and MCQ.
- Deliberate deviation 4: matrix cells marked *(unverified)* must be verified or removed before shipping; Cosmos DB, Spanner, SQS FIFO, Service Bus, Virtual Waiting Room on AWS, Front Door/Queue-it and Cloud Armor rows are mostly from memory.
- All ids and storage keys prefixed `mastery-10-reservation-system-`.

### Build deviations (recorded at build time, 2026-12-03)

- **Eras preset numbers:** following §2.5 literally (timeouts feed back into the arrival rate on every fixed-point iteration), the preset gives amp ≈ 3.6, ≈ 700k attempts/s, ≈ 185 holds/s, first sold-out ≈ 3 min with ≈ 60% of seats in dead holds; the spec's ≈ 800 holds/s and ≈ 40 s were rough. The waiting-room-on and closing-the-queue figures match (DB ≈ 41%, last wait ≈ 8 h, ≈ 60M queued past inventory). Captions describe the behaviour, not the rough numbers.
- **Check-then-insert, unique off:** losers also “succeed” (that is the double sale), so they do not retry (`lossRetry = 0`); the spec's amp formula would otherwise inflate load for a path with no failures.
- **Arrival slider:** the built-in `qps` slider is linear (100 – 200,000, step 100), not log steps.
- **Preset confirmations:** best-available head row (ceiling 20 holds/s, first sold-out ≈ 42 min; SKIP LOCKED ≈ 25 s), Redis stall (≈ 18 doubles/s, ≈ 457 by sell-out; unique on → 0 doubles, ≈ 18/s lost at payment) and hourly sweeper (≈ 6 h to 99% vs ≈ 1.5 h lazy; store TTL `>48 h`) match the spec.
- **Matrix cells:** *(unverified)* tags kept as written and not re-verified in this build (Cosmos DB, Spanner, SQS FIFO, Service Bus, Virtual Waiting Room on AWS, Front Door/Queue-it, Cloud Armor and others).
- **Reading 3:** Shopify Part I is the primary link; Part II is attached as the second link on the same card.
