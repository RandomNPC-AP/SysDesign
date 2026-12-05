# Spec: M17 · Distributed Transactions: 2PC, Sagas, Outbox

- **Slug / chapter id:** `mastery-17-distributed-transactions` → `src/chapters/mastery/17-distributed-transactions/` (`index.tsx`, `sim.ts`, `data.tsx`, `Simulator.tsx`).
- **Type:** Primitive → pressured by `mastery-18-payments-ledger` (which applies this chapter's outbox, saga and idempotency mechanics to a PSP and a double-entry ledger without re-teaching them).
- **Synthesized sources:** DDIA 2nd Ed **Ch 8** Transactions (distributed transactions, atomic commit, 2PC, coordinator failure and in-doubt transactions, XA, "exactly-once message processing" via atomic commit) · Petrov *Database Internals* **Ch 13** Distributed Transactions (2PC, cohort/coordinator failures, 3PC, Calvin, Spanner's 2PC over Paxos groups, Percolator) · Vitillo *Understanding Distributed Systems* (2nd ed) **Ch 12** Transactions (2PC) and **Ch 13** Asynchronous Transactions (outbox, sagas, isolation) · Ford, Richards, Sadalage, Dehghani *Software Architecture: The Hard Parts* **Ch 11** Managing Distributed Workflows (orchestration vs choreography) and **Ch 12** Transactional Sagas (saga patterns, state management, compensations).
- **3-Lens angle:**
  - **FAANG:** 2PC is fine when the coordinator itself is replicated: Spanner and CockroachDB run 2PC over consensus groups, so a dead coordinator is replaced by an election, not an operator. The bill is latency per participant: CockroachDB's Parallel Commits cut cross-range commits from two sequential consensus rounds to one, roughly halving commit latency *(verified, Cockroach Labs 2019)*. Percolator layered snapshot-isolation transactions with a primary-lock commit point over Bigtable to index the web incrementally *(verified, OSDI 2010 abstract)*.
  - **Data/Infra:** The outbox table read by CDC (Debezium) into Kafka is the standard way to publish events without dual writes: insert the event row in the same local transaction, let the connector tail the WAL, and key messages by aggregate id for per-aggregate order *(verified, Debezium 2019)*. SeatGeek skipped the table entirely with `pg_logical_emit_message()` and learned that a stalled connector retains WAL *(verified, SeatGeek 2025)*.
  - **SaaS:** "Commit to Postgres, then publish to the queue" is the dual-write bug. Put the outbox in the same database, make consumers idempotent with an inbox table, and order saga steps so the hard-to-undo step (the charge) is the pivot, not the first thing that happens.
- **Overlap boundary (enforced):**
  - Single-database isolation anomalies (lost update, write skew, phantoms, SSI aborts, lock-wait queueing `h·ρ/(1−ρ)`, hot-row ceiling `1000/T`, pinned MVCC horizon, XID wraparound) are `mastery-09-isolation-levels`. They are **used** here: the hot-SKU lock-wait formula and the "prepared transactions pin vacuum" note reference M09 without re-deriving them.
  - Kafka exactly-once semantics (idempotent producer, transactions, `read_committed`), Flink checkpoints and 2PC sinks, CDC snapshotting and replication-slot internals are `mastery-19-stream-processing`. Here CDC is a black box with one parameter (relay lag) and one failure (relay redelivers after a crash). SeatGeek's WAL-retention gotcha is quoted, not modelled.
  - Raft, elections, leases and fencing are `mastery-15-consensus`; "2PC over consensus" uses a fixed 1.2 s coordinator failover as a black box. Launch-intent-before-launch is `mastery-16-job-scheduler`'s flaw; this chapter's outbox is about **business events after a business commit**, not scheduler launches.
  - Idempotency keys on a client → API retry (Stripe 2017, Brandur 2017) are `mastery-06` / `mastery-10` readings, and "retry without an idempotency key" is M10's RFC flaw. Here idempotency appears as **consumer-side inbox dedup and idempotent compensations**, and no flaw repeats "client retry without key". PSP idempotency, webhooks and ledgers are M18.
  - Retry storms (`ddia-06`), unbounded queues (`mastery-23`), consumer offset/commit semantics and DLQs (`mastery-05`) are not RFC flaws or presets here.
  - Readings must not be GitHub 2018, Cloudflare 2020 Byzantine, Dynamo, Discord trillions, AWS retries, or anything in the Continuity Ledger (Spanner OSDI 2012, Stripe idempotency, Brandur idempotency keys, Jepsen, Cockroach EvalPlanQual / "Living without atomic clocks" are taken).
- **Primitives used:** `ArchitectureCanvas` (controlled mode, 4 presets, Advanced drawer with three sub-groups, `renderPanel` with a Recharts protocol-comparison chart and an outcome strip), `TradeoffMatrix` (with `category`), `DesignDocCritique`, `ExerciseCard` (`estimate` + `mcq` + 3× `defend`).
- **Honesty rule:** Every constant (RTTs, service and fsync times, failure rates, relay capacity, failover times) is **indicative**. Facts marked *(verified Dec 2026)* were read from the source in this session; *(unverified)* facts are from memory and must be checked before the matrix ships. The UI footnote says "indicative; verify against current docs". The simulator is a **closed-form steady-state model** (counts per hour) plus **one incident at t = 0** (a killed node or the partition) with a stated duration; it is not a discrete-event simulation.

---

## 1. The Mental Model (Executive Brief)

### Core problem
A checkout touches four services that each own their data: **Order**, **Payment**, **Inventory**, **Shipping**. The business wants one outcome: either the customer is charged, stock is reserved, a shipment exists and every downstream system (email, search, analytics, warehouse) hears about it, or none of that happens. No single database transaction covers four databases plus a message broker. Three families of answers:

| Family | What it gives | What it costs |
|---|---|---|
| **Atomic commit (2PC / XA)** | All-or-nothing across participants; isolation (locks held until the outcome) | Every participant must be up; locks held across network round trips; a participant that voted "yes" cannot decide alone, so a dead coordinator leaves it **in doubt, holding locks** until recovery. External APIs (a PSP, an email provider) can't participate at all. |
| **Saga (orchestrated or choreographed)** | A sequence of **local** transactions, each with a compensating action; always available, short local locks | No isolation: intermediate states are visible (paid but not yet reserved). Compensations are business logic, can fail, and must be idempotent. Somebody must own "this saga is stuck". |
| **Outbox (+ inbox)** | The event is written in the **same local transaction** as the state change, then relayed; consumers dedupe | At-least-once delivery, so duplicates are normal; lag from the relay; another moving part (CDC connector or poller) to run. |

### Why naive solutions fail at scale
1. **"Commit, then publish."** If the process dies, the broker times out or a deploy kills the pod between the commit and the publish, the order exists and nobody downstream hears about it. Reversing it ("publish, then commit") publishes events for orders that then fail to commit (phantom events). Kafka doesn't take part in XA, so you can't wrap both in one transaction *(verified, Debezium 2019)*. The fix is to stop doing two writes: write the event to an outbox table in the same transaction and relay it.
2. **"Use XA so it's atomic."** XA works until the transaction manager dies after participants have prepared. A prepared participant holds its row locks and cannot commit or abort on its own; in Postgres a forgotten prepared transaction also blocks `VACUUM` and "in extreme cases could cause the database to shut down to prevent transaction ID wraparound" *(verified, PostgreSQL `PREPARE TRANSACTION` docs)*, which is why Postgres advises keeping `max_prepared_transactions = 0` unless an external transaction manager tracks them *(verified)*. With a TM log on ephemeral disk, recovery has no log to recover from.
3. **"2PC is only one extra round trip."** It is one round trip *per commit*, after every participant's work, and the locks are held for all of it. Across regions, a hot row's lock hold time stretches from ~11 ms (local transaction) to ~73 ms (2PC at 20 ms RTT), cutting that row's throughput ceiling from ~91 to ~14 commits/s (M09's hot-row ceiling, reused). CockroachDB's Parallel Commits exists because two sequential consensus rounds per commit made latency grow at twice the inter-node RTT *(verified)*.
4. **"Sagas are just 2PC without locks."** They are a different consistency model. Between "payment captured" and "inventory failed" the order is visible as paid; a confirmation email may already be out. Compensations are new forward transactions (a refund is not an undo: it costs a PSP fee and shows on the card statement). Ordering steps so the irreversible one comes **last among the compensable steps** (the pivot) removes most compensations.
5. **"Choreography is simpler: services just react to events."** It is simpler to start. When an event is lost or a handler throws, the saga stops and no component knows it was supposed to continue; with dual writes in each hop, every lost event is a stuck order (paid, never shipped) that only a customer complaint reveals.
6. **"Exactly-once delivery solves duplicates."** The relay can publish and crash before marking the row sent; the broker can redeliver; consumers must dedupe on the event id in the same transaction as their side effect (inbox) *(verified, Debezium 2019)*. Broker-level exactly-once is M19 and does not cover side effects outside the broker.

### The 3 trade-offs interviewers actually probe
1. **Atomic commit vs saga.** *Mid-level:* "use 2PC for consistency" or "use sagas, 2PC doesn't scale". *Senior/Staff:* 2PC is the right tool **inside one system that owns the coordinator log durably and replicates it** (Spanner, CockroachDB, a single sharded database), where in-doubt resolution is automatic and latency is budgeted per participant. Across services you don't control, or any external API, use a saga and accept the loss of isolation explicitly: name the anomalies, add semantic locks, put the pivot step in the right place.
2. **Orchestration vs choreography.** *Mid-level:* "choreography is more decoupled". *Senior/Staff:* orchestration gives one durable place (a saga log or a workflow engine) that knows each saga's state, owns timeouts and compensations, and can answer "which orders are stuck?"; choreography distributes that knowledge across event handlers, so failure detection needs extra machinery (a saga timeout service, end-to-end reconciliation). Choreography fits short, stable, few-step flows; orchestration fits flows with compensations and SLAs.
3. **Dual write vs outbox (and how the outbox is relayed).** *Mid-level:* "publish after commit and retry on failure". *Senior/Staff:* any two independent writes have a crash window; write the event in the same local transaction and relay it (CDC on the WAL for low lag and no polling load, or a poller for simplicity), accept at-least-once delivery and dedupe in consumers with an inbox keyed by event id. Know the operational cost: the relay is now on the critical path of every downstream system, and a stalled CDC connector retains WAL on the primary *(verified, SeatGeek 2025)*.

---

## 2. Interactive Simulator Spec: "Checkout Atomicity Lab"

One canvas: **checkout clients** call the **order service**, which acts as the XA coordinator (2PC), the saga orchestrator, or just the first step of a choreographed saga. It writes to the **order DB** (with an **outbox** table when enabled) and talks to **Payment**, **Inventory** and **Shipping**. Events reach a **broker** either directly from the order service (dual write) or through an **outbox relay** (CDC / poller); **downstream consumers** (email, search, analytics, warehouse) read them, with or without an **inbox** for dedup. In choreography mode the services talk only through the broker.

The user picks the protocol, the publish path, the inventory failure rate and whether consumers and compensations are idempotent, then breaks things: kill the coordinator, kill a participant or the broker, partition Inventory. Metrics show checkout latency, failed checkouts, lost/phantom events, duplicates, compensations and refunds, stuck sagas, in-doubt transactions, and the hot SKU's lock hold.

Fixed model assumptions (stated in the canvas description): four steps in a fixed order (Order is local to the order service); every remote step costs one RTT `r` plus service time `s` plus one fsync `f`; failure rates are independent per checkout; counts are expected values **per hour at steady state**; an incident (killed node, partition) starts at t = 0 and lasts its stated duration.

### 2.1 Nodes

| id | label | kind | x | y | sublabel | failable |
|---|---|---|---|---|---|---|
| `client` | Checkout clients | client | 5 | 45 | `{λ}/s` | no |
| `coord` | Order service | service | 23 | 45 | `XA coordinator (single TM)` / `2PC over consensus` / `Saga orchestrator` / `Emits OrderCreated` | yes |
| `odb` | Order DB | db | 23 | 85 | `orders + outbox` / `orders` (+ `saga log` in orchestrated mode) | no |
| `pay` | Payment | service | 55 | 12 | `step {k_pay} · {refunds}/h refunds` | yes |
| `inv` | Inventory | service | 55 | 36 | `step {k_inv} · hot SKU {h}%` | yes |
| `ship` | Shipping | service | 55 | 60 | `step 4 (after pivot)` | yes |
| `relay` | Outbox relay | service | 40 | 85 | `CDC · lag {Lr} ms` / `off (dual write)` | no |
| `bus` | Broker | queue | 62 | 85 | `{eventsPerS}/s` | yes |
| `cons` | Downstream consumers | service | 88 | 70 | `email · search · warehouse` + `inbox on/off` | no |

`height = 420`. Groups: `{ id: 'svc', label: 'Participants', x: 44, y: 2, w: 24, h: 70 }`, `{ id: 'events', label: 'Event path', x: 32, y: 74, w: 66, h: 24 }`. `controls.nodeFailure = true`. `controls.partition = { label: 'Partition Inventory (60 s)', severs: ['e-coord-inv', 'e-bus-inv'] }`. `controls.qps = { min: 10, max: 5000, initial: 200, step: 10, unit: 'checkouts/s' }`.

### 2.2 Edges

| id | from → to | async | label |
|---|---|---|---|
| `e-client-coord` | client → coord | no | `{λ}/s · {respMs} ms` |
| `e-coord-odb` | coord → odb | no | `local txn + outbox row` / `local txn` / `XA branch` |
| `e-coord-pay`, `e-coord-inv`, `e-coord-ship` | coord → participant | no | 2PC: `exec · prepare · commit`; orchestrated: `step k`; choreographed: idle |
| `e-odb-relay` | odb → relay | yes | `WAL tail · {Lr} ms` (outbox only; idle otherwise) |
| `e-relay-bus` | relay → bus | yes | `{eventsPerS}/s · dup {dupDelivered}/h` |
| `e-coord-bus` | coord → bus | yes | dual write only: `publish after commit` / `publish before commit`; rose `lost {lost}/h` or `phantom {phantom}/h` |
| `e-bus-pay`, `e-bus-inv`, `e-bus-ship` | bus → participant | yes | choreographed only: `OrderCreated` / `PaymentCaptured` / `StockReserved` |
| `e-bus-cons` | bus → cons | yes | `{eventsPerS}/s` ; rose `{dupApplied}/h applied twice` |

Node health: `coord` down when killed; `pay`/`inv`/`ship` down when killed; `inv` `critical` when the hot SKU is saturated (`ρ ≥ 1`) or when it holds in-doubt locks (2PC incident); `pay` `degraded` when refunds/h > 0; `bus` down when killed; `cons` `critical` when duplicates are applied or events are lost, `degraded` while catching up a backlog; `odb` `critical` in 2PC incidents ("prepared txns pin vacuum").

### 2.3 Controls (always visible: 5)

| # | Control | Type | Range / options | Default |
|---|---|---|---|---|
| 1 | Checkouts/s λ | built-in `qps` slider | 10 – 5,000 | 200 |
| 2 | Protocol | Segmented | `2PC (XA)` · `Orchestrated saga` · `Choreographed saga` | Orchestrated saga |
| 3 | Event publish | Segmented | `Commit → publish` · `Publish → commit` · `Outbox + relay` | Outbox + relay |
| 4 | Inventory step failure p3 | Slider (%) | 0, 0.5, 2, 10, 100 | 2 |
| 5 | Idempotent consumers & compensations (inbox) | Toggle | on / off | on |

### 2.4 Advanced drawer (`<details>`, collapsed; three sub-groups)

**Atomic commit (2PC)**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Coordinator | Segmented | `Single TM (log on one host)` · `Replicated (2PC over consensus)` | Single TM | Decision cost, failover |
| Coordinator down for R | Slider | 10 s, 60 s, 10 min, 1 h | 60 s | Incident when `coord` is killed |
| Participant RTT r | Slider (ms) | 1, 2, 20, 70 | 2 | All latencies, lock hold |
| Step service time s | Slider (ms) | 5, 10, 50 | 10 | All latencies, lock hold |
| Hot SKU share h | Slider (%) | 0, 1, 2, 5, 20 | 0 | Lock hold, ρ, in-doubt on hot row |

(In saga modes the Coordinator control shows `disabledText: 'n/a (saga log)'`.)

**Saga**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Step order | Segmented | `Charge → Reserve → Ship` · `Reserve → Charge → Ship` | Charge → Reserve → Ship | Refunds, compensations per failure |
| Semantic lock (PENDING until complete) | Toggle | on / off | on | Exposed intermediate states |
| Compensation failure rate pc | Slider (%) | 0, 1, 5, 20 | 1 | Stuck sagas, double refunds |
| Compensation retries Rc | Slider | 0, 3, 10 | 3 | Stuck sagas, double refunds |

**Events & relay**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Crash/failed publish between the two writes e | Slider (%) | 0.01, 0.1, 1 | 0.1 | Lost events (Commit → publish) |
| Local commit failure after publish cf | Slider (%) | 0.1, 0.5, 2 | 0.5 | Phantom events (Publish → commit) |
| Relay lag Lr | Slider (ms) | 50 (CDC), 500 (1 s poll), 5,000 | 500 | Event lag, choreography latency |
| Relay redelivery d | Slider (%) | 0.01, 0.1, 1 | 0.1 | Duplicate deliveries |
| Broker down for Tb | Slider | 60 s, 300 s, 1 h | 300 s | Incident when `bus` is killed |

### 2.5 State rules and math (pure, deterministic, bounded)

`simulate = makeSimulate(params)` memoized on params. Every output passes through `finite()`. Counts are expected values; display rounds to integers (`<1` shown as `<1`).

**Constants (indicative)**
```
N          = 4          // steps: Order (local), then three remote steps
F_MS       = 1          // fsync per local commit / prepare record
REPL_MS    = 2          // extra cost of a consensus-replicated decision record (zone-replicated)
ELECTION_S = 1.2        // replicated coordinator failover (black box from M15)
ORCH_RESUME_S = 10      // saga orchestrator instance lost: another instance resumes its sagas (lease expiry, black box from M16)
BROKER_MS  = 5          // synchronous publish in the request path (dual write)
RELAY_CAP  = 10000      // events/s the relay can publish when catching up
PART_S     = 60         // partition duration
AMBIG      = 0.5        // share of failed/timed-out calls that actually took effect
HOUR       = 3600
RHO_CAP    = 0.99       // lock-wait formula clamp; ρ ≥ 1 is labelled "saturated"
```

**Step 0: step positions**
```
k_inv = order == 'charge-first' ? 3 : 2          // Order=1 always; Ship=4 always
k_pay = order == 'charge-first' ? 2 : 3
p_k   = per-step failure: p_inv = p3; p_pay = 0; p_ship = 0;  a killed participant sets its p_k = 1 (see Step 6)
```

**Step 1: latency**
```
f_dec    = coordinator == replicated ? F_MS + REPL_MS : F_MS
exec     = s + (N − 1)·(r + s)                                // Order local, three remote steps in sequence
2PC:      resp = complete = exec + (r + F_MS) + f_dec            // prepare round (participants force a record) + decision record
orch:     resp     = s + F_MS + F_MS + (dual ? BROKER_MS : 0)    // order row + saga-log row; client gets "order pending"
          complete = s + F_MS + (N − 1)·(r + s + F_MS) + N·F_MS  // each step a local txn + saga-log write per step
choreo:   hop      = publish == outbox ? Lr : BROKER_MS
          resp     = s + F_MS + (dual ? BROKER_MS : 0)
          complete = N·(s + F_MS) + (N − 1)·hop
```
Defaults: 2PC 50 ms; orchestrated 12 / 54 ms; choreographed 1,544 ms (outbox, Lr 500) or 59 ms (dual write).

**Step 2: hot SKU lock (reuses M09's hot-row ceiling and lock-wait formula; not re-derived)**
```
2PC:   H = s + (N − k_inv)·(r + s) + (r + F_MS) + f_dec + r/2 + F_MS    // own work → rest of exec → prepare → decision → commit msg → apply
saga:  H = s + F_MS                                                     // local transaction only
ceiling = 1000 / H                       // commits/s on the hot row
ρ       = h·λ / ceiling
lockWait = ρ < 1 ? H·min(ρ, RHO_CAP)/(1 − min(ρ, RHO_CAP)) : null      // null → label ">{H·99} ms (saturated)"
hotFailedPerH = max(0, h·λ − ceiling)·HOUR                              // checkouts on the hot SKU that time out
```
Default (2PC, r 2, k_inv 3): H = 28 ms, ceiling ≈ 36/s. Saga: H = 11 ms, ceiling ≈ 91/s.

**Step 3: event publish (per hour)**
```
npub = protocol == choreo ? 3 : 1                     // choreo: OrderCreated, PaymentCaptured, StockReserved; else OrderPlaced
Commit → publish:  lostPerH    = λ·HOUR·e·npub;  phantomPerH = 0; dupDelivered = 0
Publish → commit:  phantomPerH = λ·HOUR·cf;      lostPerH = 0;    dupDelivered = 0
                   failedPublishFirst = λ·HOUR·e   (publish failed → checkout refused; broker on the critical path)
Outbox + relay:    lostPerH = 0; phantomPerH = 0;  dupDelivered = λ·HOUR·d·npub;  eventLagMs = Lr
dupApplied = idempotent ? 0 : dupDelivered
choreo double charges (idempotent off, outbox) = λ·HOUR·d      // duplicate OrderCreated → Payment charges twice
choreo stuck from lost events (Commit → publish) = λ·HOUR·(1 − (1 − e)^3)   // a lost hop event stops the saga
```
(Choreography + `Publish → commit`: phantom hop events drive the next service for an order that never committed; counted as phantom and as "orphan steps" = `λ·HOUR·cf`.)

**Step 4: saga failures and compensations (per hour; saga modes only)**
```
failedSagas = λ·HOUR·(1 − Π(1 − p_k))                 // with defaults = λ·HOUR·p3
m           = k_inv − 1                               // completed steps to compensate when inventory fails
refundsPerH = order == 'charge-first' ? failedSagas_inv : 0      // payment already captured
stuckPerH   = failedSagas·(1 − (1 − pc^(Rc + 1))^m)   // a compensation that never succeeds
dblRefunds  = (!idempotent && Rc > 0) ? refundsPerH·pc·AMBIG : 0 // retried a refund that had actually gone through
exposedPerH = semanticLock ? 0 : failedSagas           // "confirmed/paid" visible, then cancelled
stuckVisibility = protocol == orch ? 'in saga log (alertable)' : 'undetected (no owner)'
2PC: failedSagas → "aborted atomically": refunds 0, stuck 0, exposed 0; aborted checkouts = λ·HOUR·p3
```
Defaults (orchestrated): 14,400 failed sagas/h, 14,400 refunds/h, stuck `<1`, exposed 0.

**Step 5: coordinator / orchestrator killed at t = 0**
```
2PC, single TM:
  failedIncident = λ·R                                 // nobody can start or finish a distributed txn
  W_d   = r + F_MS + f_dec                              // ms a participant spends prepared, waiting for the outcome
  D     = λ·W_d/1000                                    // in-doubt txns (voted yes; cannot decide alone)
  A     = λ·(exec + r)/1000                             // not yet prepared: participants time out and abort (presumed abort)
  lockHeld = R
  pHot  = h > 0 ? 1 − (1 − h)^D : 0                     // chance an in-doubt txn holds the hot SKU row
  hotBlocked = pHot·h·λ·R
2PC, replicated: same with R replaced by ELECTION_S (the new leader of the coordinator group reads the decision log)
Orchestrated saga: inFlight = λ·complete/1000 sagas pause ORCH_RESUME_S, then resume from the saga log; failed 0
                   (participants hold no locks while waiting)
Choreographed saga: the order service only runs step 1: new checkouts fail for R (λ·R); sagas already past step 1 continue
```

**Step 6: participant killed (for the rest of the hour; counts per hour)**
```
2PC: any participant down → every checkout aborts: failedPerH = λ·HOUR ("availability = product of participants")
Saga, step k down:
  k ≤ k_inv (before or at the step that can fail) → p_k = 1 → failedSagas = λ·HOUR, compensations for steps < k
  ship (step 4, after the pivot) → retried forward: pendingShipPerH = λ·HOUR orders "awaiting shipment", failed 0
```

**Step 7: broker killed for Tb**
```
Commit → publish: lostIncident = λ·Tb·npub (orch/2PC downstream consumers never hear; choreo: λ·Tb sagas stuck at step 1)
Publish → commit: failedIncident = λ·Tb                    // checkout refuses when it can't publish
Outbox + relay:   backlog = λ·Tb·npub; drainS = backlog / (RELAY_CAP − λ·npub)   // RELAY_CAP − λ·npub ≥ −5,000 → guard below
                  maxEventLagS = Tb + drainS + Lr/1000; lost 0
```
Guard: if `RELAY_CAP − λ·npub ≤ 1`, `drainS = CAP` label `>24 h (relay saturated)`; with `λ ≤ 5,000` this only happens in choreography above 3,333/s, and the event says the relay needs partitioning.

**Step 8: partition Inventory for PART_S (canvas toggle)**
```
2PC: failedIncident = λ·PART_S (Inventory unreachable → abort); D_inv = λ·W_d/1000 prepared at the cut stay in doubt for PART_S
orch: delayed = λ·PART_S sagas wait at the inventory step, resume after heal; ambiguous = λ·(r + s)/1000 calls applied but unacked
      → dupReservations = idempotent ? 0 : ambiguous   (retried after heal without dedup; shown as an ≈ count)
choreo: inventory consumer lag = PART_S; backlog λ·PART_S drained at RELAY_CAP after heal; nothing lost
```

**Bounds at slider extremes.** `λ = 5,000`, `r = 70`, 2PC, `h = 20%`: `H = 10 + 80 + 71 + 1 + 35 + 1 = 198 ms` (k_inv 3), ceiling ≈ 5.05/s, `ρ ≈ 198` → saturated label, `hotFailedPerH = (1,000 − 5.05)·3,600 ≈ 3.58 M`. `pc = 0` → `stuckPerH = 0` (no `0^0` case: exponent ≥ 1). `h = 0` → `pHot = 0`, `ρ = 0`, `lockWait = 0`. `R = 1 h`, `λ = 5,000` → `failedIncident = 18 M` (display `18.0M`). `p3 = 100%` → `failedSagas = λ·HOUR`. All divisions have floors (`H ≥ 6`, `RELAY_CAP − λ·npub` guarded, `1 − ρ` clamped).

### 2.6 Metrics row (`CanvasMetric[]`, ≤ 8)

| Label | Value | Tone |
|---|---|---|
| Checkout latency | `{resp} ms response · {complete} ms complete` | ok `complete < 100`, warn `< 500`, bad `≥ 500` |
| Failed checkouts | `{failedPerH}/h` or `{failedIncident} during {R/Tb/60 s}` | ok 0, warn `< 1%` of λ·HOUR, bad |
| Lost / phantom events | `{lost}/h lost · {phantom}/h phantom` (+ `{lostIncident} in outage`) | ok both 0, bad otherwise |
| Duplicates | `{dupDelivered}/h delivered · {dupApplied}/h applied` | ok applied 0, warn delivered > 0 & applied 0, bad applied > 0 |
| Compensations | `{failedSagas}/h · {refunds}/h refunds · {dblRefunds} double` | ok refunds 0, warn refunds > 0, bad double > 0 |
| Stuck / exposed | `{stuck}/h stuck ({visibility}) · {exposed}/h exposed` | ok both 0 (< 1), warn stuck visible, bad undetected or exposed > 0 |
| In doubt | `{D} txns · locks held {R}` / `none` | ok none, warn held ≤ 2 s, bad > 2 s |
| Hot SKU | `hold {H} ms · ρ {ρ}% · wait {lockWait} ms` / `n/a (h = 0)` | ok `ρ < 0.7`, warn `< 1`, bad saturated |

Tooltips: `2PC = exec + prepare round + decision record`, `hold = own work + remaining steps + prepare + decision + commit msg (2PC)`, `ceiling = 1000/hold (M09)`, `lost = λ × e × publishes per checkout`, `stuck = failed sagas × (1 − (1 − pc^(Rc+1))^m)`, `D = λ × (r + 2 fsyncs)`, `drain = backlog ÷ (relay capacity − λ)`.

### 2.7 `renderPanel`
**Protocol comparison** (Recharts grouped bar chart, three groups = `2PC`, `Orchestrated`, `Choreographed`): `simulate` is evaluated for each protocol with the current params (pure; memoized). Series: `complete latency (ms)` (left axis, log scale with floor 1), `anomalies/h` (right axis, log scale floor 1) = lost + phantom + stuck + dupApplied + dblRefunds + exposed + hotFailed. The current protocol's bars are `sky`; others `zinc`. Under the chart, an **outcome strip** (plain JSX chips) for the current mode: `completed`, `aborted atomically`, `compensated`, `refunded`, `stuck`, `lost event`, `phantom event`, `duplicate applied`, `in doubt` with per-hour counts. All values through `finite()`; no animation under `prefers-reduced-motion`.

### 2.8 Events (each failure explains why)
Emit exactly the ones that apply:
- Dual write, lost: `Commit → publish: the order commits, then the service publishes OrderPlaced. In {e}% of checkouts the process dies or the publish fails in between, so {lost}/h orders exist that email, search and the warehouse never hear about. Retrying the publish doesn't cover a crash: the retry state died with the process.`
- Dual write, phantom: `Publish → commit: {phantom}/h events describe orders whose transaction then failed (deadlock, constraint, timeout). Consumers act on orders that don't exist. The broker is now on the checkout's critical path: {failedPublishFirst}/h checkouts refused when it can't publish.`
- Outbox: `The OrderPlaced row commits in the same transaction as the order, and the relay reads it from the WAL {Lr} ms later. Nothing is lost; {dupDelivered}/h events are delivered twice when the relay publishes and restarts before recording its position.`
- Duplicates applied: `Consumers are not idempotent: {dupApplied}/h duplicates are applied ({examples: second confirmation email / inventory decremented twice / customer charged twice}). Record processed event ids in an inbox table in the same transaction as the side effect.`
- Choreo lost: `Choreography on dual writes: each of 3 hops can lose its event, so {stuck}/h sagas stop mid-way (paid, never reserved or shipped). No component owns the saga, so nothing times out: these are found by customers.`
- Choreo double charge: `A duplicate OrderCreated reached Payment and it isn't idempotent: {x}/h customers charged twice.`
- Saga failure: `Inventory failed for {failedSagas}/h checkouts after {m} steps had committed; the orchestrator runs {m} compensations each.`
- Refunds (charge-first): `Payment is captured before stock is checked, so every inventory failure is a refund: {refunds}/h, each a PSP fee and a charge-then-refund on the customer's statement. Reserve stock first and make the charge the pivot: refunds drop to 0.`
- Stuck: `{stuck}/h compensations fail {Rc + 1} times in a row and stop. {orch: 'They sit in the saga log as COMPENSATING; alert on age.' | choreo: 'Nothing records that a compensation was owed.'}`
- Double refund: `A refund timed out but had succeeded; the retry refunded again: {dblRefunds}/h. Compensations need the same idempotency as forward steps (refund keyed by saga id + step).`
- Exposed: `No semantic lock: for {failedSagas}/h checkouts the order showed as confirmed (and the email went out) before inventory failed and the saga compensated. Keep the order PENDING until the saga completes; readers treat PENDING as not final.`
- 2PC abort: `2PC aborts the failed checkouts atomically: no refunds, nothing visible, at the cost of holding locks across {N − 1} remote steps ({H} ms on the inventory row).`
- 2PC latency: `Each commit waits for {N − 1} sequential remote steps, a prepare round to every participant and a forced decision record: {complete} ms at {r} ms RTT. Locks are held for all of it.`
- Hot SKU: `{h}% of checkouts hit one SKU row. Each holds its lock {H} ms, so the row can commit {ceiling}/s; demand is {hλ}/s ({ρ}%). {saturated ? '{hotFailed}/h time out.' : 'Average lock wait {lockWait} ms.'} Under a saga the hold is {H_saga} ms.`
- Coordinator killed (single TM): `The XA transaction manager died with {D} transactions prepared. Their participants voted yes and must wait: they hold row locks for {R} until it recovers its log. {A} transactions that hadn't prepared were aborted by participant timeouts (presumed abort). No new checkout can commit: {failedIncident} fail. {h > 0 ? 'Chance an in-doubt txn holds the hot SKU: {pHot}%; ≈{hotBlocked} hot-SKU checkouts block behind it.' : ''} Prepared transactions also pin the vacuum horizon on each participant (M09).`
- Coordinator killed (replicated): `The coordinator group elects a new leader in {ELECTION_S} s, reads the decision log and finishes the {D} in-doubt transactions. {failedIncident} checkouts fail during the election; locks are held {ELECTION_S} s, not {R}.`
- Heuristic note (single TM, R ≥ 10 min): `Operators under pressure resolve in-doubt branches by hand (COMMIT PREPARED / ROLLBACK PREPARED, XA COMMIT). Guessing differently on two participants is a heuristic mixed outcome: half a transaction.`
- Orchestrator killed: `An orchestrator instance died; {inFlight} sagas pause {ORCH_RESUME_S} s until another instance takes them over from the saga log. Participants hold no locks while they wait.`
- Participant down (2PC): `{name} is down: 2PC needs every participant, so every checkout aborts ({λ}/s).`
- Participant down (saga, shipping): `Shipping is after the pivot: the orchestrator retries it forward. {λ}/s orders queue as "awaiting shipment"; none fail.`
- Broker down: `{Commit → publish: '{lostIncident} events lost during the {Tb} outage.' | Publish → commit: '{failedIncident} checkouts refused during the outage.' | Outbox: '{backlog} events wait in the outbox; the relay drains them in {drainS} s after the broker returns. Max event lag {maxEventLagS} s; nothing lost.'}`
- Partition: `{2PC: 'Inventory is unreachable: {failedIncident} checkouts abort; {D_inv} prepared branches on Inventory stay in doubt for 60 s.' | orch: '{delayed} sagas wait at the inventory step and resume after the partition; {ambiguous} calls had applied before the cut{idempotent ? ' and dedupe on retry.' : ': retried without dedup, stock reserved twice.'}' | choreo: 'Inventory falls 60 s behind; events wait in the broker.'}`

### 2.9 Failure presets (buttons above the canvas; each sets canvas state + params, resets all else to defaults)

Default baseline *(computed with 2.5, indicative)*: λ 200 · Orchestrated · Outbox · p3 2% · idempotent on → response 12 ms, complete 54 ms; 0 lost, 0 phantom; 720/h duplicate deliveries, 0 applied; 14,400 failed sagas/h → 14,400 refunds/h (charge-first order); stuck < 1/h; exposed 0.

| Preset (name) | Real incident / trap | Settings | What the user sees *(computed, indicative)* |
|---|---|---|---|
| **Commit, then publish to Kafka** | The dual-write problem (Debezium 2019; SeatGeek 2025 "direct publish" rejected) | Publish `Commit → publish` · kill `bus` · Tb 300 s · rest default | **60,000 OrderPlaced events lost** during the 5-min broker outage, plus 720/h in steady state; consumers `critical`. `Publish → commit` → 60,000 checkouts refused and 3,600/h phantom events. `Outbox` → 60,000 events wait, drain in ≈ 6 s after recovery, max lag ≈ 307 s, **0 lost**. |
| **XA coordinator dies mid-commit** | 2PC blocking on coordinator failure (DDIA Ch 8 "in-doubt"; Postgres `PREPARE TRANSACTION` caution) | Protocol `2PC` · Coordinator `Single TM` · kill `coord` · R 10 min · r 20 ms · h 2% · λ 500 · rest default | Commit latency **122 ms**; hot-SKU hold 73 ms (ρ 73%, wait ≈ 197 ms). Crash: **11 in-doubt transactions hold locks for 10 min**, 60 aborted by presumed abort, **300,000 checkouts fail**; P(hot row held) ≈ 20%. `Replicated` → 124 ms, 12 in doubt for 1.2 s, 600 fail. `Orchestrated saga` → complete 108 ms, hold 11 ms (ρ 11%), ≈ 54 sagas pause 10 s, 0 fail. |
| **Charge first, then check stock** | Interview trap: wrong pivot + saga without isolation + non-idempotent compensations | λ 200 · Orchestrated · p3 10% · semantic lock **off** · idempotent **off** · pc 5% · Rc 3 · rest default | **72,000 failed sagas/h → 72,000 refunds/h**, **1,800 double refunds/h**, **72,000 "confirmed then cancelled"/h**, stuck ≈ 1/h. Rc 0 → double refunds 0 but **7,020 stuck/h**. Step order `Reserve → Charge` → refunds 0, stuck < 1. Idempotent on → double refunds 0. Semantic lock on → exposed 0. |
| **Paid but never shipped** | Choreography over dual writes; nobody owns the saga | λ 200 · Choreographed · Commit → publish · e 1% · idempotent **off** · rest default | **≈ 21,385 sagas/h stuck, undetected**; complete 59 ms. `Outbox` → 0 stuck, complete 1,544 ms, but **2,160 duplicates/h applied incl. 720 double charges/h**. Idempotent on → 0. `Orchestrated` + Commit → publish → 0 stuck (RPC + saga log), 7,200 downstream events lost/h. |

(Reachable without a preset: **kill Shipping** under 2PC → every checkout aborts; under a saga → 720,000 orders/h "awaiting shipment", 0 failed. **Partition Inventory** under 2PC at defaults → 12,000 aborted checkouts and 1 in-doubt branch for 60 s; under the orchestrated saga → 12,000 sagas delayed.)

Reset (built-in) calls `onReset` to restore defaults. Presets show a one-line caption under the buttons.

---

## 3. Cloud & Open-Source Deep Comparison (`<TradeoffMatrix />`)

`category` values: `Atomic commit (single system)`, `Atomic commit (cross-resource)`, `Saga orchestrator`, `Outbox / relay`. Providers: `aws`, `azure`, `gcp`, `oss`. Facts marked *(verified Dec 2026)* were read in this session; everything else is *(unverified)*. No prices in cells.

Different axis from earlier matrices: M09 matrixed DynamoDB transactions, Spanner, Cosmos ETag and Postgres on **isolation level / anomaly behaviour**; M15 matrixed lease/fencing primitives; M16 matrixed schedulers. Here every row is compared on **atomic scope, what blocks when a component fails, size limits, and who owns compensation/relay**. Kafka transactions appear only as a note (M19).

### 3.1 Criteria

| key | label | kind | unit | higherIsBetter | description |
|---|---|---|---|---|---|
| `scope` | Atomic scope | text | | | What one commit (or one workflow) can span |
| `mechanism` | Mechanism | text | | | 2PC, 2PC over consensus, local txn + log, durable orchestrator |
| `blocking` | On coordinator failure | text | | | What participants do while the coordinator is gone |
| `limits` | Limits | text | | | Item/size/time limits per unit |
| `gotcha` | Operational gotcha | text | | | The thing that bites in production |
| `atomicity` | Atomicity strength | rating | | true | 5 = all-or-nothing with isolation; 1 = eventual, you write compensations |
| `ops` | Ease of running | rating | | true | 5 = nothing to run |

### 3.2 Options (values; `notes` in 3.3)

| id | name | provider | category | scope | mechanism | blocking | limits | gotcha | atomicity | ops |
|---|---|---|---|---|---|---|---|---|---|---|
| `ddb-tx` | DynamoDB `TransactWriteItems` | aws | Atomic commit (single system) | Up to 100 items across tables, same account + Region *(verified)* | Service-side prepare + commit (2 writes per item) *(verified)* | Managed; conflicts cancel (`TransactionCanceledException`) *(verified)* | 100 actions, 4 MB; client token 10 min *(verified)* | Not atomic across global-table Regions; Streams records of one txn may appear at different times *(verified)* | 4 | 5 |
| `cosmos-batch` | Cosmos DB transactional batch | azure | Atomic commit (single system) | One logical partition key in one container *(verified)* | Single-partition ACID, snapshot isolation *(verified)* | Managed | 100 ops, 2 MB, 5 s *(verified)* | Nothing across partition keys: model the aggregate around one key *(verified)* | 4 | 5 |
| `spanner` | Spanner read-write txn | gcp | Atomic commit (single system) | Any rows in a database, across splits/regions | 2PC over Paxos groups; coordinator is a replicated leader *(Petrov Ch 13; verified via M07's OSDI reading, not re-cited)* | New Paxos leader finishes it; no operator | 80,000 mutations per commit *(verified, quotas page via search)* | Latency grows with participant splits and cross-region quorums *(unverified figures)* | 5 | 5 |
| `crdb` | CockroachDB (Parallel Commits) | oss | Atomic commit (single system) | Any ranges in a cluster | 2PC over Raft ranges; STAGING record + implicit commit *(verified)* | Recovery by any conflicting txn checking the STAGING writes *(verified)* | Large txns discouraged *(unverified specifics)* | Retry errors under contention (M09); commit ≈ 1 consensus round *(verified)* | 5 | 3 |
| `pg-xa` | Postgres `PREPARE TRANSACTION` (XA branch) | oss | Atomic commit (cross-resource) | One branch; an external TM spans resources | Participant in 2PC *(verified)* | Prepared txn holds locks, blocks VACUUM until resolved *(verified)* | `max_prepared_transactions` (keep 0 without a TM) *(verified)* | Forgotten prepared txns → wraparound risk *(verified)* | 4 | 1 |
| `mysql-xa` | MySQL XA (+ app-server TM, e.g. Atomikos / Narayana) | oss | Atomic commit (cross-resource) | Branches across MySQL/other XA resources | 2PC via `XA PREPARE/COMMIT` *(unverified details)* | In-doubt until TM recovers; `XA RECOVER` lists them *(unverified)* | TM log must be durable storage *(unverified)* | TM log on ephemeral disk = unrecoverable in-doubt branches | 4 | 1 |
| `asb-tx` | Azure Service Bus transactions | azure | Atomic commit (cross-resource) | Receive + sends within one namespace via "send via" *(verified)* | Broker-local transaction *(verified)* | Managed | Not on Basic tier *(verified)*; ~100 messages per txn *(community report, unverified)* | Can't include your database: still need an outbox *(unverified, secondary source)* | 3 | 4 |
| `sfn` | AWS Step Functions (Standard) | aws | Saga orchestrator | A workflow of service calls | Durable state machine; compensations as `Catch` branches *(verified: AWS saga pattern guidance)* | Execution state persisted by the service *(unverified)* | Max duration 1 year; payload limits *(unverified)* | You still write idempotent compensations; debugging grows with steps *(verified, prescriptive guidance)* | 2 | 4 |
| `durable` | Azure Durable Functions / Logic Apps | azure | Saga orchestrator | Orchestrator function over activities | Event-sourced orchestration replay *(unverified)* | Replays from history *(unverified)* | Orchestrator code must be deterministic *(unverified)* | Non-deterministic orchestrator code breaks replay *(unverified)* | 2 | 4 |
| `gcp-wf` | Google Cloud Workflows | gcp | Saga orchestrator | YAML/JSON workflow of HTTP calls | Managed durable execution with `try/retry/except` *(unverified)* | Managed *(unverified)* | Step/payload/duration limits *(unverified)* | Compensation is your `except` branch *(unverified)* | 2 | 4 |
| `temporal` | Temporal / Cadence | oss | Saga orchestrator | Workflow code over activities | Durable event history; worker restarts resume *(verified for Cadence: Uber 2019 "record of each action")* | Another worker replays history *(unverified detail)* | History size limits *(unverified)* | Activities must be idempotent; compensations are code you write *(unverified)* | 2 | 2 |
| `debezium` | Debezium outbox (Kafka Connect) | oss | Outbox / relay | Any DB with log-based CDC | WAL tail → topic by aggregate type; key = aggregate id *(verified)* | Connector restarts; at-least-once *(verified)* | Throughput per connector *(unverified)* | Stalled connector retains WAL on the primary; heartbeats needed *(verified, SeatGeek)* | 3 | 2 |
| `pg-emit` | Postgres `pg_logical_emit_message()` (tableless outbox) | oss | Outbox / relay | One Postgres primary | Message written to WAL in the txn, read by logical decoding *(verified, SeatGeek)* | Same as CDC | Logical decoding required | No table to inspect or replay from; WAL retention as above | 3 | 2 |
| `ddb-streams` | DynamoDB Streams / Cosmos change feed as relay | aws | Outbox / relay | One table / container | Item-level change log *(verified: per-transaction stream records not atomic)* | Managed | Stream retention 24 h *(unverified)* | Consumer lag beyond retention = lost events *(unverified)* | 3 | 4 |

### 3.3 Notes (expandable per row; render all)

- **DynamoDB `TransactWriteItems`:** Up to 100 actions on distinct items in one or more tables in the same account and Region, aggregate ≤ 4 MB; each item costs two underlying writes (prepare + commit), consumed even when the transaction is cancelled; the client token makes the call idempotent for 10 minutes after it finishes *(verified Dec 2026)*. Global tables: ACID only in the Region of the write, and other Regions can observe partial transactions while replicating; Streams and GSIs receive a transaction's changes gradually and interleaved *(verified)*. So a "DynamoDB transaction + Streams as outbox" consumer must not assume transaction atomicity in the stream.
- **Cosmos DB transactional batch:** All operations share one logical partition key; limits 100 operations, 2 MB, 5 s execution; on failure the failing op returns its status and the rest return 424 *(verified)*. Cross-partition atomicity doesn't exist, so the aggregate (order + its outbox docs) must live under one partition key; the change feed then acts as the relay *(change-feed details unverified)*.
- **Spanner:** 2PC whose coordinator and participants are Paxos groups, so coordinator failure is handled by leader election (Petrov Ch 13; M07 covered TrueTime and commit wait, not repeated). 80,000 mutations per commit including indexes *(verified via the quotas page search snippet; re-read before shipping)*. Cross-region commit latency is a function of the leader regions and quorum placement *(unverified figures; don't quote ms)*.
- **CockroachDB:** Parallel Commits writes a STAGING transaction record listing in-flight writes concurrently with the writes; the transaction is implicitly committed once every listed write achieves consensus, so commit needs one consensus round instead of two; a conflicting transaction that finds a STAGING record runs recovery to decide *(verified, 2019)*. In TPC-C New Order, latency had grown at twice the RTT before, and at the RTT after *(verified)*.
- **Postgres prepared transactions:** "not intended for use in applications"; leaving them prepared interferes with VACUUM and in extreme cases forces a wraparound shutdown; they keep their locks; keep `max_prepared_transactions = 0` unless an external TM tracks them *(verified)*. `pg_prepared_xacts` lists them *(unverified)*.
- **MySQL XA + application TM:** The TM (Atomikos, Narayana, a JTA container) keeps the decision log; if it is on a pod's ephemeral disk, a rescheduled pod forgets in-doubt branches and someone resolves them with `XA RECOVER` / `XA COMMIT`/`ROLLBACK` by hand *(unverified details; mechanism from DDIA Ch 8)*.
- **Azure Service Bus transactions:** "Send via" completes the received message and sends to a destination atomically through a transfer entity; Basic tier has no transactions; the .NET client has a cross-entity transaction option *(verified)*. A 100-message cap per transaction is a community report and a 2-minute timeout appears in an older docs copy *(unverified)*. It is not a database transaction: an outbox is still needed for "DB row + message".
- **AWS Step Functions:** AWS's prescriptive guidance implements the saga with Step Functions, Lambda and DynamoDB, running compensating steps when a step fails, and warns the pattern is hard to debug and grows in complexity with each service *(verified)*. Standard workflows run up to a year with exactly-once step semantics; Express are at-least-once and short *(unverified)*.
- **Azure Durable Functions:** Orchestrators are replayed from an event-sourced history, so orchestrator code must be deterministic; compensation is a `try/catch` that calls compensating activities *(unverified)*.
- **Google Cloud Workflows:** Managed workflow of HTTP/connector calls with retry and `except` blocks; compensation is written in the `except` path *(unverified)*.
- **Temporal / Cadence:** Uber open-sourced Cadence in 2017; it supplies persistence, queues and timers, records each action, and lets workers be killed and restarted without breaking workflows *(verified, Uber 2019)*. Temporal (a Cadence fork) adds saga helpers in SDKs; activities run at-least-once, so compensations and forward steps need idempotency keys *(unverified)*.
- **Debezium outbox:** Outbox columns `id`, `aggregatetype`, `aggregateid`, `type`, `payload`; insert + delete in the same transaction keeps the table empty while the WAL keeps the event; the router sends to a topic per aggregate type, keyed by aggregate id so one aggregate's events stay ordered; event id in a header; consumers record processed ids in the same transaction (inbox) *(verified, 2019)*.
- **`pg_logical_emit_message()`:** SeatGeek writes outbox messages straight into the WAL inside the business transaction, avoiding outbox-table contention and cleanup; WAL with unconsumed messages stays on disk while Debezium is down (and depends on total DB activity), so they added heartbeats and a liveness probe that restarts failed connectors *(verified, 2025)*.
- **DynamoDB Streams / Cosmos change feed:** A per-item change log you can use as the relay for an "outbox item" written in the same `TransactWriteItems`; stream records of one transaction aren't atomic or ordered relative to others *(verified for DynamoDB)*; 24 h retention means a consumer that falls a day behind loses events *(unverified)*.
- **Kafka transactions (note only):** Atomic writes across Kafka partitions and offsets; they don't include your database. That is M19.

Footnote: `Indicative; verify against current vendor docs. "Verified Dec 2026" means read from vendor documentation or a cited reading on the build date; unmarked or (unverified) cells need a check. Ratings are relative within this table.`

---

## 4. AI-Systems Angle (concise; render in the Cloud & AI tab)

- **RAG ingestion is a dual write.** "Insert the document in Postgres, then upsert its embedding into the vector DB and the keyword index" loses or orphans vectors on every crash in between. Use an outbox row per document version and let one relay update both indexes idempotently, keyed by `(doc_id, version)`; deletes go through the same path so a deleted document can't survive in the vector index.
- **Agent tool calls are a saga.** An agent that books a flight, then a hotel, then charges a card is running a saga with no orchestrator unless you give it one. Put the plan in a durable workflow (Temporal / Step Functions), make each tool call idempotent with a key per step, define the compensation (cancel booking) before the call, and treat the charge as the pivot. LLM retries make duplicate tool calls routine.
- **Don't hold a transaction across a model call.** A 2PC branch (or any lock) held across a multi-second inference call multiplies lock hold time by 100×; the hot-row ceiling collapses (M09 covered the single-DB version). Commit, call the model, then continue in a new step.
- **Fine-tune and eval pipelines are orchestrated sagas.** Dataset snapshot → training job → eval → registry promotion: a failed eval must compensate (unpromote, release reserved GPUs), and each stage writes its result and the "next stage" event atomically (outbox), or the pipeline stalls with a trained model nobody evaluates.
- **Usage metering for LLM APIs.** Charging tokens to a customer balance and emitting the usage event must be one local transaction (outbox), not "update balance, then publish"; reconciliation against provider bills is M18's job.

---

## 5. Flawed Design Doc Exercise

### 5.1 The RFC (≈300 words; render with `DesignDocCritique`, `storageKey: 'mastery-17-distributed-transactions-rfc'`)

```ts
doc: {
  title: 'RFC-742: Checkout v2 (splitting the monolith checkout)',
  author: 'Priya Raman, Commerce Platform',
  status: 'In review',
  date: '2026-12-05',
  reviewers: ['Payments', 'Fulfilment', 'Data Platform'],
  sections: [
    { heading: 'Context', blocks: [{ type: 'p', content: [
      'Checkout is one Rails transaction across orders, payments, stock and shipments in a single Postgres database. ',
      'We are moving payments, inventory and shipping into their own services, each with its own database. ',
      'Peak load is about 400 checkouts per second during sales, and conversion is the metric that matters.'
    ]}]},
    { heading: 'Checkout flow', blocks: [{ type: 'p', content: [
      'The order service orchestrates the flow and stores each step in a `checkout_sagas` table. ',
      { text: 'Step one captures the payment through the PSP, step two reserves stock, and step three creates the shipment; if a later step fails we refund the capture. ', flawId: 'charge-before-reserve' },
      'Each step has a timeout of two seconds and is retried with backoff.'
    ]}]},
    { heading: 'Order status', blocks: [{ type: 'p', content: [
      'Customers see the order in their account immediately after they click buy. ',
      { text: 'As soon as the payment step succeeds the order status becomes CONFIRMED and the confirmation email is sent, so customers get feedback quickly. ', flawId: 'confirmed-before-saga-completes' },
      'If the saga later compensates, the status changes to CANCELLED.'
    ]}]},
    { heading: 'Inventory and shipping', blocks: [{ type: 'p', content: [
      'Inventory and shipping are owned by the warehouse team and must never disagree about allocated stock. ',
      { text: 'They will update both databases with XA transactions, using the order service as the transaction manager with its transaction log on the pod\'s local disk. ', flawId: 'xa-tm-log-ephemeral' },
      'This keeps the warehouse data strongly consistent.'
    ]}]},
    { heading: 'Events', blocks: [{ type: 'p', content: [
      'Search, analytics and the email service need to know about new orders. ',
      { text: 'After the order transaction commits, the order service publishes OrderPlaced to Kafka; if the publish fails we log the error and page the on-call. ', flawId: 'commit-then-publish' },
      'Consumers read from the orders topic with their own consumer groups.'
    ]}]}
  ]
}
```
(Word count ≈ 300. Plain segments are kept similar in length to the flaw segments so no sentence stands out.)

### 5.2 Flaws and Staff-level review comments

| id | severity | category | location | Flaw |
|---|---|---|---|---|
| `commit-then-publish` | critical | Dual write | Events, sentence 2 | Commit-then-publish dual write: a crash or failed publish after commit loses OrderPlaced; logging and paging can't recover an event whose sender died |
| `xa-tm-log-ephemeral` | critical | Atomic commit | Inventory and shipping, sentence 2 | XA with the order service as TM and its decision log on a pod's ephemeral disk: a rescheduled pod leaves prepared branches in doubt forever, holding locks |
| `charge-before-reserve` | major | Saga design (pivot) | Checkout flow, sentence 2 | Capture first, then reserve: every out-of-stock or inventory error becomes a refund; the irreversible step is first instead of being the pivot |
| `confirmed-before-saga-completes` | major | Saga isolation | Order status, sentence 2 | No semantic lock: the order is CONFIRMED and emailed while later steps can still fail and compensate (exposed intermediate state) |

**Comments (Staff reviewer; `fix` is the collapsible "Suggested fix"):**

1. **`commit-then-publish`:** "This is two writes to two systems with no atomicity between them. When the pod is killed in a deploy, OOMs, or Kafka has a leader election right after the commit, the order exists and OrderPlaced is never sent: search can't find it, no email, the warehouse never hears. Paging doesn't help, because the process that knew which event was missing is gone, and a burst of Kafka errors during a broker roll means thousands of orders to reconstruct by hand. Publishing first doesn't fix it either: then you emit events for orders whose transaction fails." **Fix:** "Insert the OrderPlaced event into an `outbox` table in the same transaction as the order and relay it with Debezium (or a poller): the event exists if and only if the order does. Key messages by `order_id` for per-order ordering, send the event id as a header, and make every consumer dedupe on it in an inbox table in the same transaction as its side effect. Alert on relay lag and, for CDC, on replication-slot WAL retention."
2. **`xa-tm-log-ephemeral`:** "XA is only as safe as the transaction manager's log. Once Inventory and Shipping have prepared, neither may commit or abort on its own; they wait for the TM's decision while holding row locks on the stock they touched. If the order-service pod is rescheduled, its local log is gone, so nothing will ever tell them the outcome: those rows stay locked and the prepared transactions pin vacuum until someone resolves them by hand and guesses the outcome. Under sale traffic the hottest SKUs are exactly the rows most likely to be in an in-doubt transaction." **Fix:** "Don't run XA across services. Make the warehouse invariant local: either Inventory owns allocations and Shipping consumes `StockAllocated` from Inventory's outbox, or both tables live in one database with one local transaction. If cross-database atomicity is truly required, use a database that replicates its coordinator (Spanner, CockroachDB) rather than an application TM. If XA must stay, the TM log goes on replicated durable storage, with monitoring for prepared transactions older than a minute."
3. **`charge-before-reserve`:** "Capturing first makes the hardest step to undo happen first. During a sale a few percent of checkouts hit out-of-stock, and each one becomes a refund: a PSP fee, a charge-and-refund line on the customer's statement, and a support ticket. If the refund fails or times out, the retry path needs its own idempotency or you refund twice. With two-second timeouts and retries on the capture, a timed-out capture that actually succeeded is also possible." **Fix:** "Order the saga by compensability: create order (PENDING) → reserve stock (compensable: release) → authorize and capture payment (the pivot) → create shipment (retried forward until it succeeds, never compensated). Use authorize-then-capture-at-pivot if the PSP supports it. Give every forward and compensating call an idempotency key of `saga_id + step`."
4. **`confirmed-before-saga-completes`:** "A saga has no isolation, and this design exposes its intermediate state to the customer. If stock or shipping fails after payment, the customer has already been told 'confirmed' and then receives a cancellation. Other readers do the same: analytics counts the order as revenue and support sees a confirmed order that will vanish. That is a dirty read across services." **Fix:** "Apply a semantic lock: the order stays PENDING (shown as 'processing') until the saga reaches its final state, and only the completion step sets CONFIRMED and emits OrderConfirmed, which triggers the email. Readers that need a final answer treat PENDING as not final. Move the step most likely to fail before the pivot so the PENDING window is short."

(Flaw numbers are indicative; recompute them in the review text if RFC inputs change.)

---

## 6. Interview Drills & Back-of-the-Envelope Calculator

### 6.1 Estimation exercise (`kind: 'estimate'`, id `mastery-17-distributed-transactions-checkout-sizing`, difficulty `core`)

**Prompt:** "A checkout spans Order (local), Payment, Inventory and Shipping. Each remote step costs one RTT plus 10 ms of work; every forced log write is 1 ms. Peak is 300 checkouts/s; the daily average is 100/s. 4% of peak checkouts buy one flash-sale SKU. Compare 2PC across regions (RTT 60 ms) with a saga."

**Givens:** 4 steps, Order local · r = 60 ms (2PC across regions) · s = 10 ms · fsync 1 ms · inventory is step 3 · peak 300/s, average 100/s · hot SKU 4% of peak · commit → publish failure 0.05% · inventory failure 3% with charge-first ordering.

| Input id | Label | Unit | Answer | Tolerance | Hint |
|---|---|---|---|---|---|
| `lat2pc` | 2PC commit latency | ms | 282 | 1.2 | `s + 3·(r + s) + (r + 1) + 1`. |
| `hot2pc` | Max commits/s on the hot SKU row under 2PC | /s | 5.8 | 1.3 | Lock hold = own work + remaining step + prepare + decision + commit message + apply: `10 + 70 + 61 + 1 + 30 + 1`. |
| `hotSaga` | Max commits/s on the hot SKU row under a saga | /s | 91 | 1.2 | Local transaction: `10 + 1` ms. |
| `inDoubt` | In-doubt transactions if the coordinator dies at peak | txns | 19 | 1.5 | `λ × (r + 2 ms) / 1000`. |
| `lostDay` | Events lost per day with commit → publish | events | 4,320 | 1.2 | Average rate × 86,400 × 0.05%. |
| `refundsDay` | Refunds per day from inventory failures (charge-first) | refunds | 259,200 | 1.2 | Average rate × 86,400 × 3%. |

**Solution (step-by-step check):**
1. 2PC latency: `exec = s + 3·(r + s) = 10 + 3 × 70 = 220`; prepare round `60 + 1 = 61`; decision record `1` → **282 ms**, before any queueing.
2. Hot-SKU hold under 2PC (inventory is step 3 of 4): `10 + 1·70 + 61 + 1 + 30 + 1 = 173 ms` → `1000/173 ≈ 5.8 commits/s`. Demand is `0.04 × 300 = 12/s`: the row is **saturated** under 2PC before anything fails.
3. Saga: each step is a local transaction, `10 + 1 = 11 ms` → **≈ 91/s**, 7.6× headroom over 12/s.
4. In-doubt window `r + 2 fsyncs = 62 ms` → `300 × 0.062 ≈ 18.6 ≈ 19` transactions prepared and waiting, each holding locks until the coordinator recovers.
5. Lost events: `100 × 86,400 = 8.64 M` checkouts/day × 0.05% = **4,320/day**: orders the warehouse never hears about.
6. Refunds: `8.64 M × 3% = 259,200/day`. Reordering to reserve → charge removes them; the 3% become cheap "released reservation" compensations.
7. Sanity (not graded): the 2PC design is latency-bound (282 ms) and hot-row-bound (5.8/s) at once. A saga with reserve-first ordering, an outbox and idempotent consumers holds each lock ~11 ms, loses no events, and absorbs relay duplicates in the inbox.

### 6.2 Defend exercises (`kind: 'defend'`; ids prefixed `mastery-17-distributed-transactions-`; `minWords` 80)

**D1: `xa-across-services` (difficulty `staff`), "The architect wants XA across Orders, Payments and Inventory."** Prompt: "Orders is Postgres, Inventory is MySQL, Payments calls Stripe. An architect proposes a JTA transaction manager with XA across all three 'so we never have inconsistent data'. Respond." Rubric:
- *External APIs can't prepare:* "Stripe has no prepare/commit; the charge happens outside any XA scope, so the 'atomic' transaction isn't" / mid: "XA is slow" / red flag: "agree, XA guarantees consistency".
- *Blocking:* "Prepared participants hold locks until the TM recovers; TM log durability and HA become your problem; heuristic outcomes when operators intervene".
- *Latency and hot rows:* "Locks held across all remote steps; hot-row ceiling drops (numbers)".
- *Alternative:* "Saga with semantic lock, pivot = charge, outbox for events, idempotent steps keyed by saga id; reconciliation for the PSP (M18)".
- *When 2PC is right:* "Inside one database that replicates its coordinator (Spanner/CockroachDB) or one DB instance".
Model answer: reject XA across services; Stripe can't participate; propose an orchestrated saga with PENDING orders, reserve → capture → ship, outbox + inbox, and use real distributed transactions only within a single database system that handles coordinator failure itself.

**D2: `dual-write-incident` (difficulty `core`), "Orders missing from search, emails for orders that don't exist."** Prompt: "Support reports ~0.1% of orders never appear in search or get a confirmation email, and a handful of customers received emails for orders that aren't in the database. The order service writes to Postgres and publishes to Kafka. Diagnose and fix, including the orders already affected." Rubric:
- *Name both directions:* "Commit-then-publish loses events on crash; publish-then-commit (or retries outside the txn) emits phantom events; the code likely does both in different paths" / mid: "Kafka dropped messages" / red flag: "increase Kafka acks".
- *Fix:* "Transactional outbox in the same DB; CDC/poller relay; key by order id".
- *Consumers:* "Idempotent consumers with inbox table; at-least-once is now normal".
- *Backfill:* "Reconcile orders vs search index/email log for the incident window and re-emit from the DB".
- *Operate:* "Alert on relay lag and WAL retention; heartbeats for CDC".
Model answer: outbox + relay + inbox, a one-off reconciliation to re-emit missing events and suppress phantoms, and relay-lag monitoring.

**D3: `saga-isolation` (difficulty `staff`), "Sagas have no isolation: what do you do about it?"** Prompt: "After moving checkout to an orchestrated saga, finance sees revenue for orders later cancelled, two concurrent sagas both reserved the last unit, and a refund compensation ran twice. Explain each anomaly and the countermeasures." Rubric:
- *Exposed state / dirty read:* "Semantic lock: PENDING until completion; only completion emits Confirmed" / mid: "add a distributed lock" / red flag: "use SERIALIZABLE in each service".
- *Lost update on stock:* "Commutative updates (`stock = stock − 1 WHERE stock ≥ 1`) or reservation rows, not read-then-write across steps (M09/M10 mechanics referenced)".
- *Double compensation:* "Compensations idempotent, keyed by saga id + step; retries with the same key".
- *Ordering:* "Pivot placement so the likely-to-fail steps run before the charge".
- *Detection:* "Saga log with state, age alerts on COMPENSATING/STUCK; reconciliation".
Model answer: semantic lock, commutative/conditional updates, idempotent compensations, pivot ordering, and saga-log monitoring; explicitly accept and document the remaining anomalies.

### 6.3 Quick-check MCQ (`kind: 'mcq'`, id `mastery-17-distributed-transactions-atomicity-truths`, difficulty `warmup`)
**Prompt:** "Which statements are true?" Options:
- A participant that has voted "yes" in 2PC can abort on its own if the coordinator is slow. (Wrong: after voting yes it must wait for the decision; only participants that haven't prepared can abort unilaterally.)
- A transactional outbox removes the need for idempotent consumers. (Wrong: the relay delivers at least once; duplicates still happen.)
- Spanner and CockroachDB avoid 2PC's blocking problem by replicating the coordinator's state with consensus. **(correct)** Explanation: a failed coordinator is replaced by a new leader that knows the decision.
- In a saga, a refund that compensates a captured payment is a new forward transaction, not an undo. **(correct)** Explanation: the charge happened and was visible; compensation adds another effect.
- Choreographed sagas make it easy to list which orders are stuck. (Wrong: no single component holds saga state; you need a timeout/tracking service or reconciliation.)

---

## 7. Verified Reading Room

URLs below were fetched or located in this session (Dec 2026). None is in the Continuity Ledger. The first five are the required readings; supplementary sources follow.

1. **Cockroach Labs. "Parallel Commits: An atomic commit protocol for globally distributed transactions" (Nathan VanBenschoten, 7 Nov 2019).** https://www.cockroachlabs.com/blog/parallel-commits/ *(loaded)*
   *Takeaway:* Before Parallel Commits, a CockroachDB commit needed two sequential consensus rounds (write intents, then the COMMITTED record); the new STAGING record lists in-flight writes, and the transaction is implicitly committed once all of them reach consensus, so commit waits for one round and cross-range commit latency roughly halves. It works because the commit decision is a distributed condition any conflicting transaction can verify and recover from, so no coordinator has to survive for others to make progress; in TPC-C New Order, latency went from growing at 2× the RTT to 1× the RTT.
2. **Peng, Dabek (Google). "Large-scale Incremental Processing Using Distributed Transactions and Notifications" (Percolator, OSDI 2010).** https://research.google/pubs/large-scale-incremental-processing-using-distributed-transactions-and-notifications/ *(abstract page loaded; full paper PDF https://www.usenix.org/legacy/events/osdi10/tech/full_papers/Peng.pdf located, not read)*
   *Takeaway:* Percolator added snapshot-isolation transactions and observers on top of Bigtable so Google could update its web index incrementally instead of in MapReduce batches, processing the same documents per day while cutting the average age of documents in search results by 50%. It worked because the transaction protocol needed no separate coordinator service (state lives in Bigtable rows with a primary lock as the commit point), trading per-transaction latency for throughput a batch-oriented workload could afford.
3. **Debezium. "Reliable Microservices Data Exchange With the Outbox Pattern" (Gunnar Morling, 19 Feb 2019).** https://debezium.io/blog/2019/02/19/reliable-microservices-data-exchange-with-the-outbox-pattern/ *(loaded)*
   *Takeaway:* Because Kafka can't join an XA transaction with the service database, the service writes the event to an outbox table in its own transaction (and deletes it immediately), and Debezium streams the INSERTs from the WAL to a topic per aggregate type, keyed by aggregate id so each aggregate's events stay ordered. It works because there is only one write to make atomic; the cost is at-least-once delivery, handled by consumers storing processed event ids in the same transaction as their business change.
4. **SeatGeek. "The Transactional Outbox Pattern: Transforming Real-Time Data Distribution at SeatGeek" (Sab Natarajan, Bosco Han, 7 Feb 2025).** https://chairnerd.seatgeek.com/transactional-outbox-pattern *(loaded)*
   *Takeaway:* SeatGeek rejected polling, direct publish (dual writes) and raw CDC, and implemented the outbox with `pg_logical_emit_message()` so events go straight into the WAL inside the business transaction, relayed by Debezium on Kafka Connect with a custom SMT and schema validation. It worked operationally only after they handled the failure modes: a stalled connector makes Postgres retain WAL, so they added heartbeats to advance the slot and a liveness probe that restarts failed connectors.
5. **Garcia-Molina, Salem. "Sagas" (Princeton TR-070-87, Jan 1987; SIGMOD 1987).** https://www.cs.princeton.edu/research/techreps/598 *(record and abstract loaded; SIGMOD DOI 10.1145/38713.38742 not fetched)*
   *Takeaway:* Long-lived transactions hold locks for long periods and delay short ones; a saga splits one into a sequence of transactions that can interleave with others, with the guarantee that either all complete or compensating transactions undo the partial execution. It works because it gives up isolation for availability and concurrency, which is why every modern saga still needs explicit countermeasures (semantic locks, pivot ordering) for the anomalies it admits.

Supplementary (loaded unless noted): Kleppmann, Beresford, Svingen "Online Event Processing: Achieving consistency where distributed transactions have failed" (CACM May 2019 / ACM Queue 2019), author page: https://martin.kleppmann.com/2019/05/01/olep-cacm.html (abstract only; PDF text not extractable; ACM Queue page 403) · Zapier "Lessons from using the outbox pattern at scale": https://zapier.com/blog/lessons-from-using-outbox-pattern-at-scale (local SQLite outbox per pod, ~15,000 events/s peak, later replaced by an S3 + SQS fallback; author and date not shown) · Uber "Conducting Better Business with Uber's Open Source Orchestration Tool, Cadence" (12 Nov 2019): https://www.uber.com/blog/open-source-orchestration-tool-cadence-overview · Helland "Life Beyond Distributed Transactions" via The Morning Paper: https://blog.acolyer.org/2014/11/20/life-beyond-distributed-transactions/ (ACM Queue https://queue.acm.org/detail.cfm?id=3025012 returned 403) · PostgreSQL `PREPARE TRANSACTION`: https://www.postgresql.org/docs/current/sql-prepare-transaction.html · DynamoDB "Transactions: how it works": https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/transaction-apis.html · Cosmos DB "Transactional batch": https://learn.microsoft.com/en-us/azure/cosmos-db/transactional-batch · Azure Service Bus "Transaction processing": https://learn.microsoft.com/azure/service-bus-messaging/service-bus-transactions (search summary) · AWS Prescriptive Guidance "Implement the serverless saga pattern by using AWS Step Functions": https://docs.aws.amazon.com/prescriptive-guidance/latest/patterns/implement-the-serverless-saga-pattern-by-using-aws-step-functions (search summary) · Spanner quotas: https://docs.cloud.google.com/spanner/quotas (search summary).

Considered and not cited as required readings: Cockroach Labs "ACID rain" blog (not fetched; still free) · Chandra et al. "Paxos Made Live" (not about transactions; still free) · Thomson et al. "Calvin" (SIGMOD 2012, not fetched) · Netflix Conductor techblog (not fetched) · Airbnb "Avoiding Double Payments" (reserved for M18).

---

## 8. Builder notes and deliberate deviations

- Folder `src/chapters/mastery/17-distributed-transactions/`, registry entry `id: 'mastery-17-distributed-transactions'`, `book: 'mastery'`, `number: 17`, title `Distributed Transactions: 2PC, Sagas, Outbox`. Tabs (storageKey `mastery-17-distributed-transactions-tabs`): Core & Simulator · Cloud & AI Map · Design Doc Critique · Interview Drills · Real-World Blogs.
- Core & Simulator tab: the three-family table from section 1 as a compact `<table>`, the three trade-offs as a short list, then Checkout Atomicity Lab. Keep the brief under one screen.
- Copy the shape of `ddia/06-replication` (`Simulator.tsx` with presets + Advanced `<details>` with three sub-headings). The built-in qps slider is relabelled via `unit: 'checkouts/s'`.
- Deliberate deviation 1: steady-state expected counts per hour plus a single incident at t = 0; no time series. The protocol-comparison chart replaces a timeline.
- Deliberate deviation 2: the model treats failure rates as independent and first-order (e.g. double refunds = refunds × pc × 0.5, ignoring second retries). Event text says "≈".
- Deliberate deviation 3: the in-doubt count and hot-row hold use one participant position (inventory) and a fixed 4-step flow; 3PC and Calvin are mentioned in the brief's sources only, not simulated (3PC doesn't survive partitions; Calvin needs deterministic transactions: one sentence each in the Prose under the canvas).
- Deliberate deviation 4: the replicated coordinator's 1.2 s failover and the orchestrator's 10 s resume are black boxes from M15/M16. CDC internals (slots, snapshots) are one lag parameter, per the M19 boundary.
- Deliberate deviation 5: in Commit → publish mode duplicates are modelled as 0 (a crash loses rather than repeats); real publishers that retry also duplicate. Stated in the Outbox event.
- Matrix cells marked *(unverified)* must be verified or removed before shipping: Spanner latency figures, CockroachDB large-txn limits, all MySQL XA/TM cells, Service Bus 100-message cap and timeout, all Step Functions limits, all Durable Functions, Cloud Workflows and Temporal details, DynamoDB Streams 24 h retention, Cosmos change-feed details, `pg_prepared_xacts`. Constants `REPL_MS`, `ELECTION_S`, `ORCH_RESUME_S`, `BROKER_MS`, `RELAY_CAP`, `AMBIG` and all default failure rates are indicative.
- All ids and storage keys prefixed `mastery-17-distributed-transactions-`.
