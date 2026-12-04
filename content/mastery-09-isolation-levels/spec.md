# Spec: M09 · Transactions & Isolation Levels

- **Slug / chapter id:** `mastery-09-isolation-levels` → `src/chapters/mastery/09-isolation-levels/` (`index.tsx`, `sim.ts`, `data.tsx`, `Simulator.tsx`).
- **Type:** Primitive → pressured by `mastery-10-reservation-system` (holds, `SKIP LOCKED`, unique constraints, Redis locks and double-booked seats are applied there; here they are named, not built).
- **Synthesized sources:** DDIA 2nd Ed Ch 8 Transactions (read committed, snapshot isolation, lost updates, write skew, phantoms, materializing conflicts, actual serial execution, 2PL, SSI) · Petrov *Database Internals* Ch 5 Transaction Processing and Recovery (concurrency control: optimistic vs pessimistic, MVCC, 2PL, deadlock detection, isolation levels) · Vitillo UDS Ch 12 Transactions (ACID, isolation, 2PL vs MVCC/OCC).
- **3-Lens angle:** FAANG = serializable at scale (Spanner, CockroachDB, Postgres SSI) is correct by default and moves the cost to **abort and retry rates**; on a hot row the abort rate goes to 1 and committed throughput collapses to about one winner per transaction window, so the fix is data-model redesign, not a stronger level. Data/Infra = an MVCC snapshot is a promise to keep old versions; a 6 h report or a forgotten `idle in transaction` session pins the vacuum/purge horizon, version chains on hot rows grow, reads slow down, and in Postgres XID age marches towards the wraparound write shutdown (Sentry 2015). SaaS = Postgres and Oracle default to Read Committed, MySQL to a Repeatable Read that still loses updates; an ORM `load → mutate → save` loses updates silently. An atomic `UPDATE … SET x = x + 1`, `SELECT … FOR UPDATE`, a version column, or SERIALIZABLE-with-a-retry-wrapper fixes it, each at a different cost.
- **Overlap boundary (enforced):**
  - Replication consistency (read-your-writes, monotonic reads, replica lag, quorums, LWW) is `ddia-05-replication` / `ddia-06-replication`. Every anomaly here happens on **one primary** with zero lag. Read replicas appear only as "a replica's long query can pin the primary's vacuum horizon (`hot_standby_feedback`)", not as staleness.
  - Distributed transactions (2PC, XA, sagas, outbox, Percolator) are `mastery-17-distributed-transactions`. Spanner/CockroachDB appear only for their **isolation level and abort/retry behaviour**, not their commit protocol. TrueTime is M07 and is not re-taught.
  - Seat/room double booking, holds with TTL, `SKIP LOCKED` queues, Redis locks, idempotency keys on the reserve API and waiting rooms are `mastery-10-reservation-system`. The phantom workload here is a **per-tenant plan quota** ("max 10 projects"), not inventory, and no RFC flaw is about booking.
  - Escrow / CRDT counters for multi-region inventory are B2. The hot-row fix here is single-database: atomic increment or splitting the counter row; escrow is referenced in one line.
  - Retry storms with fixed delay (B2) are not a flaw or headline. Retries appear only as **abort amplification** (attempts per commit) and as the *scope* of a retry (statement vs whole transaction).
  - Hot partitions across shards are M01. The "hot row" here is a single-node lock/version contention point.
  - LSM vs B-tree storage, WAL internals and compaction are `mastery-13-storage-engines`. MVCC appears only as version visibility, horizon and bloat.
  - RFC flaws must not be any already in the Continuity Ledger (RYW, LWW, unfenced failover, retry storm, LOCAL_QUORUM, mod-N, hot counter row across shards, timestamp row keys, global index, fixed failure detector timeout, node density, bootstraps, Merkle depth, TTL cliff, delete race, load-bearing cache, read-hot key, shared FIFO fan-out, hydrated timelines, offset pagination, unfollow filtering, `acks`/minISR, auto-commit, poison retry, short retention, pseudo-priority, shared provider quota, per-enqueue UUID dedup, quiet-hours wave, random worker ids, clock rollback, id-as-causal-order, UUIDv4 clustered PK, hard-kill deploy, presence N², delivered-on-write, CPU autoscaled gateways).
  - Readings must not be: GitHub 2018, Cloudflare 2020 Byzantine, Dynamo, Discord trillions, AWS retries, or any source in the Continuity Ledger.
- **Primitives used:** `ArchitectureCanvas` (controlled mode, presets, Advanced drawer, `renderPanel` with a two-transaction timeline and one Recharts chart), `TradeoffMatrix` (with `category`), `DesignDocCritique`, `ExerciseCard` (`estimate` + `mcq` + 3× `defend`).
- **Honesty rule:** Every constant (lock hold time, version-visit cost, capacity, row size) is **indicative**. Facts marked *(verified Dec 2026)* were read from the source in this session; *(unverified)* facts come from memory and must be checked before the matrix ships. The UI footnote says "indicative; verify against current docs". The simulator is a closed-form steady-state model with a Poisson conflict approximation; it is not a transaction-by-transaction scheduler.

---

## 1. The Mental Model (Executive Brief)

### Core problem
A transaction is a promise that a group of reads and writes behaves as if nothing else ran at the same time. Databases sell weaker promises by default because the full one (serializability) costs blocking or aborts. The engineer's job is to know **which anomaly the default allows, which of your transactions can hit it, and the cheapest fix for that transaction**.

| Anomaly | Shape | Allowed by default in | Typical bug | Cheapest correct fix |
|---|---|---|---|---|
| **Lost update** | Two txns read the same row, both write a value computed from the read; one write disappears | Postgres RC, Oracle RC, MySQL RR (default) *(verified via Hermitage)* | ORM `balance = balance - x; save()` | Atomic `UPDATE … SET x = x - :d` or `SELECT … FOR UPDATE` or a version check |
| **Read skew** | One txn reads two rows at different moments and sees a state that never existed | RC everywhere | Backup / report sees money in neither account mid-transfer | Snapshot isolation (one snapshot per txn) |
| **Write skew** | Two txns read an overlapping set, then each writes a *different* row; the invariant across rows breaks | RC and **snapshot isolation** (Postgres RR, Oracle SERIALIZABLE, MySQL RR) *(verified via Hermitage)* | "At least one doctor on call": both go off call | SSI / 2PL serializable, `FOR UPDATE` on the rows read, or materialize the invariant in one row |
| **Phantom** | A txn's search result would change because another txn inserted a matching row | RC and SI; `FOR UPDATE` cannot lock rows that do not exist yet | "Max 10 projects per tenant" exceeded | Materialize the conflict (counter row / constraint), range locks (InnoDB next-key), or serializable |

Two mechanisms implement the strong end:

- **Pessimistic (2PL, `FOR UPDATE`):** hold locks until commit. Cost is **waiting** (lock-wait p99, convoys behind a hot row) and **deadlocks** (shared-lock upgrade: two readers both want to write).
- **Optimistic (SI first-updater-wins, SSI, version columns, OCC in Spanner/CockroachDB/DynamoDB):** let txns run, detect conflict at write or commit time, abort the loser. Cost is **aborts and re-execution**, which compound under contention.

### Why naive solutions fail at scale
1. **"It's in a transaction, so it's safe."** Under Read Committed, `BEGIN; SELECT balance; UPDATE balance = :new; COMMIT` is exactly the lost-update race. The transaction gives atomicity, not isolation from the other transaction doing the same thing.
2. **"Repeatable Read means the same thing everywhere."** Postgres RR is snapshot isolation and aborts the second updater; MySQL InnoDB RR reads from a snapshot but its `UPDATE` reads the latest committed row, so a read-modify-write still loses an update *(verified, Hermitage: P4 not prevented at InnoDB RR)*; Oracle has no RR and its SERIALIZABLE is snapshot isolation *(verified, Hermitage)*. Jepsen found Postgres RR is SI, not the repeatable read most formalizations describe, and the docs did not say so *(verified)*.
3. **"Snapshot isolation is serializable."** It prevents lost updates and read skew but not write skew: two txns read the same set, write different rows, and both commit. Version columns on the rows you *write* do not help, because the rows you *read* are the ones that changed.
4. **"`SELECT … FOR UPDATE` fixes races."** It locks rows that exist. A check-then-insert ("fewer than 10 projects?") has nothing to lock; both txns see 9 and both insert. InnoDB's next-key gap locks do block the insert under RR, at the price of gap-lock deadlocks *(unverified detail; mechanism verified in MySQL docs)*.
5. **"Just turn on SERIALIZABLE."** Correct, and now every write transaction can fail with SQLSTATE `40001` and must be retried **from the beginning** *(verified, Postgres docs)*. Under contention the abort probability approaches 1; with `R` retries each user request costs up to `R + 1` executions, and a single hot row commits about one txn per transaction window no matter how much you retry. SSI also aborts txns that would not actually have broken anything (it detects dangerous *structures*, not bad *values*), more so when predicate locks are coarsened to page or relation level (sequential scans, `max_pred_locks_*` exhausted) *(verified, Postgres docs)*.
6. **"Long read-only transactions are free under MVCC."** Readers don't block writers, but every version newer than the oldest open snapshot must be kept. A 6 h report or an abandoned `idle in transaction` session stops vacuum/purge from removing dead versions; hot rows accumulate long version chains, indexes bloat, and in Postgres the oldest XID age grows towards the wraparound protection that makes the database refuse writes *(verified, Sentry 2015)*.
7. **"Retry the statement that failed."** A serialization failure invalidates everything the transaction read. Retrying only the last `UPDATE` re-applies a decision made on stale reads. Retry the whole transaction, and keep side effects (emails, HTTP calls) outside it.

### The 3 trade-offs interviewers actually probe
1. **Weak isolation + targeted fixes vs serializable everywhere.** *Mid-level:* "use SERIALIZABLE" or "use a transaction". *Senior/Staff:* lists the app's invariants, classifies each transaction (single-row RMW → atomic update; multi-row invariant → `FOR UPDATE` on the read set or materialized conflict; complex predicates → SERIALIZABLE on those txns only), and keeps the default level for the rest. Knows the engine's actual default and what it permits (Hermitage table), and that ACIDRain found most real e-commerce races were **scope** bugs (no transaction around the check and the write) rather than level bugs *(verified: 17 of 22 scope-based)*.
2. **Pessimistic (wait) vs optimistic (abort) under contention.** *Mid-level:* "optimistic is faster". *Senior/Staff:* optimistic wins when conflicts are rare (`p = 1 − e^(−λT/K)` small); as `λT/K` grows, aborts amplify load by `1/(1 − p)` and wasted work grows, while pessimistic locking turns contention into queueing with a bounded per-row ceiling `1/h` and risks deadlocks. The real lever is `T` (keep transactions short; never hold one across a network call or an LLM call) and `K` (spread the hot row: split counters, atomic in-place updates).
3. **Snapshot consistency vs MVCC garbage.** *Mid-level:* "run the report in a repeatable-read transaction for a consistent snapshot". *Senior/Staff:* knows the snapshot pins the horizon on the primary, so runs long reads on a replica without `hot_standby_feedback` (accepting query cancellations), or exports a snapshot and streams it, or uses CDC to a warehouse; sets `idle_in_transaction_session_timeout` / statement timeouts; alerts on `age(datfrozenxid)`, oldest `backend_xmin` and InnoDB history list length.

---

## 2. Interactive Simulator Spec: "Isolation Lab"

One canvas: clients call **app workers** that run a transaction template against a **database primary**. The primary has a **lock manager / conflict tracker**, a set of **K hot rows** the workload contends on, **autovacuum / purge**, and an optional long-running **analytics session** holding an old snapshot. The user picks a workload, an isolation level and an app-level guard, sets contention, and watches silent anomalies, aborts and retries, lock waits, committed throughput, version-chain growth and XID horizon age.

Fixed model assumptions (stated in the canvas description): one primary, no replication; every txn touches one of `K` hot rows (or shifts / tenants) uniformly at random; the read-to-write window is `T` ms; arrivals are Poisson; conflicts are approximated pairwise; each committed write txn creates one dead row version and consumes one XID; the default engine is Postgres.

### 2.1 Nodes

| id | label | kind | x | y | sublabel | failable |
|---|---|---|---|---|---|---|
| `clients` | Clients | client | 6 | 45 | `{qps} txn/s` | no |
| `app` | App workers | service | 24 | 45 | `{guard} · retries ≤ {R}` | no |
| `db` | Primary ({engine}) | db | 50 | 45 | `{levelLabel}` (engine name for the level, e.g. `REPEATABLE READ = SI`) | yes |
| `locks` | Lock manager / SSI tracker | service | 50 | 14 | `{waitP99} wait · {abortPct}% abort` | no |
| `rows` | Hot rows | storage | 80 | 45 | `K = {K} · chain {L} versions` | no |
| `vacuum` | Autovacuum / purge | service | 80 | 80 | `horizon {horizonAge}` | yes (= autovacuum disabled / purge stalled) |
| `report` | Analytics session | client | 24 | 82 | `snapshot open {H}` or `none` | yes (= kill the session; closes the snapshot) |

`height = 400`. No `capacityQps`; `simulate` sets health and utilisation. Group: `{ id: 'primary', label: 'Database primary', x: 40, y: 4, w: 54, h: 90 }`. Canvas `controls.partition` omitted.

### 2.2 Edges

| id | from → to | async | label |
|---|---|---|---|
| `e-ca` | clients → app | no | `{qps}/s` |
| `e-ad` | app → db | no | `{attempts}/s attempts` (`×{amp}` when amp > 1.05) |
| `e-dl` | db → locks | no | `{lockLabel}` (`row locks`, `SIREAD`, `next-key`, `none`) |
| `e-dr` | db → rows | no | `{committed}/s commits · {anomalies}/s anomalies` |
| `e-vr` | vacuum → rows | yes | `removing ≤ horizon` / `blocked by snapshot` |
| `e-rd` | report → db | no | `snapshot age {H}` (idle when no long txn) |

Edge state: severed if either end is down; `e-rd` idle when long txn = none; `e-vr` severed when `vacuum` is failed. Health: `rows` critical (rose, alive) when `anomalies > 0`; `locks` degraded when `abortRate > 0.2` or `rhoRow > 0.8`, critical when `abortRate > 0.8` or `rhoRow ≥ 1`; `db` degraded when `dbUtil > 0.8`, critical when `≥ 1`; `vacuum` degraded when horizon pinned, critical when wraparound ETA < 7 days.

### 2.3 Controls (always visible: 5)

| # | Control | Type | Range / options | Default |
|---|---|---|---|---|
| 1 | Offered load | built-in `qps` slider, unit `txn/s` | 10 – 20,000, log-ish steps (10, 50, 200, 500, 1k, 2k, 5k, 10k, 20k) | 500 |
| 2 | Workload | Segmented | `Counter (read-modify-write)` · `On-call roster (write skew)` · `Tenant quota (phantom insert)` | Counter |
| 3 | Isolation level | Segmented | `Read committed` · `Snapshot / RR` · `Serializable (2PL)` · `Serializable (SSI)` | Read committed |
| 4 | App guard | Segmented | `None` · `FOR UPDATE` · `Version check` · `Atomic / materialized` | None |
| 5 | Hot rows K | Slider, log steps | 1, 10, 100, 1,000, 10,000 | 1,000 |

Workload templates (shown as a code caption under the controls):
- **Counter:** `SELECT balance FROM budgets WHERE id = ?` → app computes → `UPDATE budgets SET balance = :new WHERE id = ?`. Invariant: no update is lost.
- **On-call roster:** `SELECT count(*) FROM oncall WHERE shift = ? AND on_call` → if ≥ 2 → `UPDATE oncall SET on_call = false WHERE shift = ? AND doctor = ?`. Invariant: ≥ 1 on call per shift. `K` = shifts.
- **Tenant quota:** `SELECT count(*) FROM projects WHERE tenant = ?` → if < limit → `INSERT INTO projects …`. Invariant: ≤ limit projects per tenant. `K` = tenants.

Guard meaning per workload: `FOR UPDATE` = lock the rows read (counter: the row; roster: all on-call rows of the shift; quota: the tenant's existing project rows). `Version check` = `UPDATE … WHERE id = ? AND version = :v`, retry on 0 rows (roster: on the doctor's own row; quota: nothing to version, so no effect). `Atomic / materialized` = counter: `UPDATE … SET balance = balance - :d WHERE balance >= :d`; roster: `UPDATE shifts SET on_call = on_call - 1 WHERE id = ? AND on_call > 1` on a materialized shift row; quota: `UPDATE tenants SET projects = projects + 1 WHERE id = ? AND projects < limit`.

Plus built-in click-to-fail on `db` (everything down), `vacuum` (autovacuum disabled: horizon can't advance even with no long txn) and `report` (kills the session: long txn → none).

### 2.4 Advanced drawer (`<details>`, collapsed; three sub-groups)

**Engine & transaction shape**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Engine | Segmented | `Postgres` · `MySQL InnoDB` · `Oracle` · `CockroachDB` | Postgres | Level semantics (2.5 step 1) |
| Read-to-write window T | Slider, log steps (ms) | 5, 20, 50, 200, 1,000, 5,000 (`held across an LLM / HTTP call`) | 50 | Conflict probability, lock hold |
| Max retries R | Slider | 0, 1, 3, 5, 10 | 5 | Amplification, user-visible failures |
| Share of requests at the invariant edge f | Slider (%) | 5, 10, 30, 60, 100 | 30 | Write-skew / phantom breach share |
| Index on predicate column | Toggle | on / off | on | SSI predicate-lock granularity (Postgres) |

**Capacity**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| DB capacity C (txn executions/s) | Slider | 1k, 5k, 10k, 30k | 10k | DB utilisation |
| Deadlock detection delay | Segmented | `Immediate (InnoDB)` · `1 s (Postgres deadlock_timeout)` | engine-derived; editable | 2PL / FOR UPDATE deadlock cost |

**MVCC horizon**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Long-running snapshot H | Segmented | `None` · `1 h report` · `6 h export` · `24 h` · `7 d (forgotten idle-in-transaction)` | None | Dead versions, chain length, XID age |
| Row size (bytes) | Slider | 100, 200, 500, 2,000 | 200 | Bloat GB |
| XID age at start (M) | Slider | 0, 100, 200, 1,000 | 200 (= default `autovacuum_freeze_max_age`) *(unverified default)* | Wraparound ETA (Postgres only) |

### 2.5 State rules and math (pure, deterministic, bounded)

Closed-form, no randomness. `simulate = makeSimulate(params)` memoized on params. Every output passes through `finite()`.

**Constants (indicative)**
```
STMT_MS          = 1          // row-lock hold for a single atomic statement
VISIT_US         = 0.5        // cost to skip one dead version on a hot-row read
BASE_READ_MS     = 0.2
WAIT_CAP_MS      = 5000       // label ">5 s (saturated)"
XID_LIMIT        = 2_147_483_648
XID_STOP_MARGIN  = 3_000_000  // Postgres refuses new XIDs near the limit (Sentry 2015 quotes ~1M; newer versions ~3M) (unverified)
RHO_CAP          = 0.999
AMP_CAP          = 11         // R ≤ 10 → at most 11 attempts per request
BLOAT_CAP_GB     = 1e6
```

**Step 1: engine mapping and coercion**

| Level \ engine | Postgres | MySQL InnoDB | Oracle | CockroachDB |
|---|---|---|---|---|
| Read committed | RC (EvalPlanQual recheck) | RC | RC (default) | RC (statement-level retry) *(verified, Cockroach blog)* |
| Snapshot / RR | `REPEATABLE READ` = SI, first-updater-wins (`40001`) | `REPEATABLE READ` (default): snapshot reads, **current-row writes** → lost update allowed | `SERIALIZABLE` = SI (`ORA-08177` on concurrent update) | coerce → Serializable (SSI), event *(unverified: newer versions add REPEATABLE READ)* |
| Serializable (2PL) | coerce → SSI, event "Postgres has no 2PL serializable" | `SERIALIZABLE` (plain SELECT → `FOR SHARE` when autocommit off) *(verified)* | coerce → Snapshot, event "Oracle SERIALIZABLE is snapshot isolation" | coerce → SSI |
| Serializable (SSI) | `SERIALIZABLE` (SSI) | coerce → 2PL, event | coerce → Snapshot, event | `SERIALIZABLE` (default) |

Coercion changes the displayed level (the Segmented control shows the coerced value) and emits one event. Defaults on engine change: Postgres RC, MySQL Snapshot/RR, Oracle RC, CockroachDB SSI. `snapshotLostUpdate = engine == mysql` (Snapshot/RR loses updates on MySQL only).

**Step 2: conflict probability (fixed point over retries)**
```
Kp    = (level == ssi && engine == postgres && !predicateIndex && workload != counter) ? 1 : K   // relation-level SIREAD lock
m(λ)  = λ * (T / 1000) / max(Kp, 1)          // expected concurrent txns on the same key within T
p(λ)  = 1 - exp(-min(m(λ), 50))              // P(a txn overlaps another on its key)
// abort-driven retries raise the effective arrival rate; 3 deterministic iterations:
λa = qps; repeat 3: r = abortProb(p(λa)); amp = min((1 - r^(R+1)) / max(1 - r, 1e-9), AMP_CAP) (r == 1 → R + 1); λa = qps * amp
pc = p(λa)
```

**Step 3: outcome table per (workload, effective level, guard)**

Each cell yields `anom` (silent anomalies per txn), `r` (abort/retry probability per attempt), `lock` (`none` | `row` with hold `h` | `range`), `dl` (deadlock probability per txn).

| Workload | Level / guard | anom | r | lock | dl |
|---|---|---|---|---|---|
| Counter | RC + None | `pc` | 0 | none | 0 |
| Counter | Snapshot + None | `snapshotLostUpdate ? pc : 0` | `snapshotLostUpdate ? 0 : pc` | none | 0 |
| Counter | 2PL + None | 0 | 0 | row, `h = T` | `pc / 2` (S→X upgrade) |
| Counter | SSI + None | 0 | `pc` | none | 0 |
| Counter | any + FOR UPDATE | 0 | 0 | row, `h = T` | 0 |
| Counter | any + Version check | 0 | `pc` | none | 0 |
| Counter | any + Atomic | 0 | 0 | row, `h = STMT_MS` | 0 |
| Roster | RC or Snapshot + None or Version check | `pc * f` | Version: 0 (own row never contended) | none | 0 |
| Roster | 2PL + None | 0 | 0 | row, `h = T` | `pc / 2` |
| Roster | SSI + None or Version check | 0 | `pc` (only `pc·f` were real breaches) | none | 0 |
| Roster | any + FOR UPDATE | 0 | Postgres/Oracle Snapshot: `pc` (second locker gets serialization error after the wait); else 0 | row, `h = T` | 0 |
| Roster | any + Atomic | 0 | 0 | row, `h = STMT_MS` | 0 |
| Quota | RC or Snapshot + None or Version check | `pc * f` | 0 | none | 0 |
| Quota | RC or Snapshot + FOR UPDATE, engine ≠ MySQL | `pc * f` (new rows are phantoms) | 0 | row, `h = T` (waits but no protection) | 0 |
| Quota | Snapshot/RR + FOR UPDATE, engine = MySQL | 0 (next-key gap lock blocks insert) | 0 | range, `h = T` | `pc / 2` (gap locks compatible, both inserts wait) |
| Quota | 2PL + None (MySQL) | 0 | 0 | range, `h = T` | `pc / 2` |
| Quota | SSI + None, Version, FOR UPDATE | 0 | `pc` | none (SSI) | 0 |
| Quota | any + Atomic | 0 | 0 | row, `h = STMT_MS` | 0 |

Deadlocks are aborts too: `rTotal = min(r + dl, 1)`; `abortProb(·)` in step 2 returns `rTotal` evaluated at that `p`.

**Step 4: throughput, waits, load**
```
// lock-based queueing per key
rhoRow   = lock == none ? 0 : qps * (h / 1000) / max(K, 1)
lockCeil = lock == none ? 1e12 : K * 1000 / h                       // commits/s ceiling from serialized key access (1e12 = "no lock ceiling", never Infinity)
if rhoRow < 1: waitMean = h * rhoRow / (1 - rhoRow); waitP99 = min(h + waitMean * ln(100), WAIT_CAP_MS)
else:          waitP99 = WAIT_CAP_MS (label ">5 s (saturated)")
dlDelay  = detection == immediate ? 0 : 1000                         // ms added per deadlock victim
// optimistic ceiling: at most one winner per key per window
optCeil  = r > 0 ? K * 1000 / max(T, 1) : 1e12
committedRaw = qps * (1 - rTotal^(R + 1))
committed    = min(committedRaw, lockCeil, optCeil, C)               // C caps everything
failedToUser = max(qps - committed, 0)                              // gave up after R retries, or saturated
attempts     = min(qps * amp, 1e9)
dbUtil       = attempts / C                                         // display ">100% (saturated)" above 1, clamp 10
wasted       = attempts > 0 ? (attempts - committed) / attempts : 0
anomalies_s  = committed * anom                                     // silent: they commit
```

**Step 5: MVCC horizon (long snapshot, vacuum)**
```
Hs        = { none: 0, 1h: 3600, 6h: 21600, 24h: 86400, 7d: 604800 }[H]  (report node failed → 0)
writes_s  = committed                                   // each commit: one dead version, one XID
pinned    = Hs > 0 || vacuumFailed
window_s  = Hs > 0 ? Hs : (vacuumFailed ? 86400 : 60)    // vacuum failed: show the 24 h accumulation; healthy: ~1 min backlog
deadVers  = writes_s * window_s
bloatGB   = min(deadVers * rowBytes / 1e9, BLOAT_CAP_GB)
chainL    = deadVers / max(K, 1)                        // versions per hot row
hotReadMs = min(BASE_READ_MS + chainL * VISIT_US / 1000, WAIT_CAP_MS)
// Postgres only: oldest XID age while the horizon is pinned
xidAge    = xidStart * 1e6 + writes_s * window_s
etaDays   = writes_s > 0 ? max(XID_LIMIT - XID_STOP_MARGIN - xidAge, 0) / writes_s / 86400 : 1e6
shutdown  = pinned && xidAge >= XID_LIMIT - XID_STOP_MARGIN
```
For MySQL, the same `deadVers` is labelled "undo history list length" and `etaDays` is not shown (no XID wraparound). For Oracle, label "undo retention: long query risks ORA-01555" *(unverified framing)*. For CockroachDB, label "MVCC garbage until GC TTL; long txns hit retries" *(unverified)*.

**Bounds at slider extremes.** `qps = 20k, K = 1, T = 5000`: `m` clamps at 50, `pc ≈ 1`, `amp = R + 1 ≤ 11`, `committed` bounded by `optCeil = 0.2/s` or `lockCeil = 0.2/s`; `rhoRow = 100k` → saturated label, no division by `1 − rho`. `K = 10,000, qps = 10`: `pc ≈ 5e-5`, all finite. `R = 0`: `amp = 1`. `writes_s = 0` (db down): `etaDays = 1e6` displayed `n/a`. All divisions guarded with `max(·, 1e-9)`; `exp` arguments ≤ 0.

### 2.6 Metrics row (`CanvasMetric[]`, ≤ 8)

| Label | Value | Tone |
|---|---|---|
| Silent anomalies | `{anomalies_s}/s · {perDay}/day` (`lost updates` / `invariant breaches` / `over-quota inserts`) | ok if 0, bad otherwise |
| Abort / retry rate | `{rTotal}%` per attempt (`incl. {dl}% deadlocks`) | ok `<5%`, warn `<30%`, bad `≥30%` |
| Committed | `{committed}/s of {qps}` · `{failedToUser}/s failed` | ok if failed 0, warn `<1%`, bad otherwise |
| Lock wait p99 | `{waitP99} ms` or `no locks` | ok `<20`, warn `<200`, bad `≥200` |
| DB load | `{attempts}/s · {dbUtil}%` (`×{amp}` amplification) | ok `<70%`, warn `<100%`, bad `≥100%` |
| Wasted work | `{wasted}%` of executions | ok `<5%`, warn `<30%`, bad |
| Hot-row versions | `{chainL} per row · {bloatGB} GB dead` · `read {hotReadMs} ms` | ok if not pinned, warn, bad if `hotReadMs > 10` |
| XID horizon (Postgres) | `ok` / `age {xidAge}M · shutdown in {etaDays} d` / `writes refused` | ok / warn `< 30 d` / bad `< 7 d` or shutdown |

Tooltips state the formula in one line (e.g. `p = 1 − e^(−λ·T/K)`).

### 2.7 `renderPanel`
1. **Two-transaction timeline** (plain JSX, not Recharts): two horizontal lanes T1 and T2 with 4 steps each for the current workload template, coloured by outcome for the current (engine, level, guard): `sky` read/write, `amber` wait (lock), `rose` the anomaly step or the abort (`40001`, `ORA-08177`, `deadlock detected`), `emerald` commit. Content comes from a static lookup keyed by the outcome cell in 2.5 step 3, so it is deterministic. Respect `prefers-reduced-motion` (no step animation when set).
2. **Anomalies and aborts vs load** (Recharts line chart): x = qps sweep (10, 20, 50, 100, 200, 500, 1k, 2k, 5k, 10k, 20k, log axis), series `anomalies/s`, `aborts/s` (`qps·rTotal`), `committed/s`, evaluated with the current params; vertical reference line at the current qps. All values through `finite()`; y-axis log with floor 0.01.

### 2.8 Events (each failure explains why)
Emit exactly the ones that apply:
- Counter lost updates (RC or MySQL RR): `{pc}% of read-modify-write transactions overlap another on the same row within {T} ms. Both read the same balance and the later write overwrites the earlier one: {anomalies_s} lost updates/s, no error anywhere. Use an atomic UPDATE, FOR UPDATE, or a version check.`
- MySQL RR specifically: `InnoDB REPEATABLE READ reads from a snapshot, but UPDATE uses the latest committed row and does not abort on a concurrent update. "Repeatable read" here still loses updates (Hermitage).`
- Postgres/Oracle Snapshot counter: `Snapshot isolation aborts the second updater of a row (first-updater-wins): {rTotal}% of attempts fail with a serialization error and must be retried from BEGIN. No updates are lost.`
- Roster/quota under RC or Snapshot: `Write skew: both transactions read the same {set} and each wrote a different row, so first-updater-wins never fires. {anomalies_s} invariant breaches/s ({f}% of overlapping requests were at the edge).`
- Version check on roster/quota: `The version check guards the row you write, but the conflict is on the rows you read. Breaches unchanged.`
- FOR UPDATE on quota (non-MySQL): `FOR UPDATE locked the tenant's existing projects, but the new project row did not exist yet: a phantom. Transactions now wait {waitP99} ms and still exceed the quota. Materialize the conflict on the tenant row or use SERIALIZABLE.`
- MySQL next-key locks: `InnoDB locked the index gap, so the competing INSERT blocks. Gap locks don't conflict with each other, so two txns each hold the gap and then both try to insert: {dl}% deadlock.`
- SSI aborts: `SSI detected read/write dependency cycles and aborted {rTotal}% of attempts. Only {pc·f}% would actually have broken the invariant: SSI aborts on dangerous structures, not on values.` With predicate index off: `No index on the predicate column: the scan took a relation-level SIREAD lock, so every concurrent writer to the table conflicts (effective K = 1).`
- 2PL deadlocks: `Serializable 2PL: both transactions took shared locks on read and then needed exclusive locks to write. {dl}% deadlock; the victim waits {dlDelay} ms for detection and retries.`
- Hot-row optimistic collapse (`r > 0.5`): `{K} hot row(s) and a {T} ms window allow about {optCeil} winners/s. Retries multiply load ×{amp} and {failedToUser}/s requests still fail after {R} retries. Stronger isolation can't fix this: shrink T or remove the hot row (atomic increment, split the counter).`
- Lock saturation (`rhoRow ≥ 1`): `Each row is locked for {h} ms per transaction and receives {qps/K}/s: the lock queue never drains. Ceiling {lockCeil} commits/s.`
- `T ≥ 1000`: `The transaction is held open for {T} ms (e.g. across an HTTP or LLM call). Contention and lock hold time scale with T; move the slow call outside the transaction.`
- Long snapshot: `A snapshot opened {H} ago is still open. Vacuum/purge cannot remove any version newer than it: {deadVers} dead versions ({bloatGB} GB); each hot row has ~{chainL} versions and hot reads take {hotReadMs} ms.`
- XID (Postgres, pinned): `The oldest XID cannot be frozen while the snapshot is open. At {writes_s} write txns/s the database reaches wraparound protection in {etaDays} days and then refuses writes (Sentry, July 2015).` Shutdown: `XID age reached the protection threshold: Postgres refuses new write transactions until a (single-user) vacuum completes.`
- Vacuum failed: `Autovacuum is disabled or cannot keep up: dead versions accumulate even without a long snapshot.`
- Engine coercion: `{engine} has no {level}; using {coerced}.` (Oracle SSI: `Oracle's SERIALIZABLE is snapshot isolation and allows write skew.`)
- DB saturated: `Retries pushed executions to {attempts}/s against a capacity of {C}/s.`

### 2.9 Failure presets (buttons above the canvas; each sets canvas state + params, resets all else to defaults)

| Preset (name) | Real incident / trap | Settings | What the user sees |
|---|---|---|---|
| **ORM read-modify-write on Read Committed** | SaaS default trap; ACIDRain-class gift-card / voucher overspend | Postgres · Counter · Read committed · None · qps 500 · K 100 · T 50 ms | `m = 0.25`, `pc ≈ 22%`, ≈ 110 lost updates/s (≈ 9.5M/day), zero errors. Atomic → 0 anomalies, wait p99 ≈ 1 ms. FOR UPDATE → 0, wait p99 ≈ 125 ms *(computed: h=50, ρ=0.25)*. Version check → 22% retries. Engine MySQL + Snapshot/RR → still ≈ 110/s. |
| **On-call doctors under snapshot isolation** | DDIA Ch 8 write-skew example; "we use REPEATABLE READ, so it's safe" | Postgres · Roster · Snapshot / RR · Version check · qps 20 · K 10 shifts · T 200 ms · f 30% | `m = 0.4`, `pc ≈ 33%`, ≈ 2 shifts/s left uncovered despite version checks. SSI → 0 breaches, 33% aborts (only 10% were real). FOR UPDATE → 0 breaches + serialization aborts after waits. Atomic (materialized shift row) → 0, no aborts. |
| **SERIALIZABLE on one hot row** | FAANG lens: "serializable everywhere" meets a global counter (abort storm) | Postgres · Counter · Serializable (SSI) · None · qps 800 · K 1 · T 20 ms · R 5 | `pc ≈ 1`, amplification ×6 (4,800 executions/s), ≈ 50 commits/s, ≈ 750/s requests fail after 5 retries, ≈ 99% wasted work. Atomic → 800 commits/s, wait p99 ≈ 19 ms. K 100 → aborts drop to ≈ 17% (after the retry fixed point). |
| **Forgotten idle-in-transaction** | Data/Infra lens; Sentry XID wraparound (July 2015) | Postgres · Counter · Read committed · Atomic · qps 5,000 · K 10,000 · Long snapshot 7 d · XID start 200M | ≈ 3.0B dead versions (≈ 605 GB at 200 B rows), ~302k versions per hot row, hot reads ≈ 150 ms, XID age passes the limit: `writes refused` (ETA from a fresh snapshot ≈ 4.5 days). Click the analytics session to kill it: horizon advances, metrics recover. |

(Two traps are reachable without a preset: **phantom quota** — Quota · Snapshot · FOR UPDATE on Postgres keeps breaching, MySQL turns it into deadlocks; **LLM call inside a transaction** — T 5,000 ms turns any of the above into saturation.)

Reset (built-in) calls `onReset` to restore defaults. Presets display a one-line caption under the buttons.

---

## 3. Cloud & Open-Source Deep Comparison (`<TradeoffMatrix />`)

`category` values: `Relational (managed)`, `Distributed SQL`, `NoSQL transactions`, `Engine (self-run)`. Providers: `aws`, `azure`, `gcp`, `oss`. Facts marked *(verified Dec 2026)* were read from vendor docs or the readings in this session; everything else is *(unverified)* and must be checked or removed before shipping. No prices in cells.

Different axis from earlier matrices: Aurora, Spanner, Cosmos DB, DynamoDB and CockroachDB appear here only for **isolation defaults, concurrency-control mechanism, what the default permits, and retry/long-transaction behaviour**, not replication, partitioning, caching, fleet operations or clocks.

### 3.1 Criteria

| key | label | kind | unit | higherIsBetter | description |
|---|---|---|---|---|---|
| `defaultLevel` | Default level | text | | | What a new session gets |
| `strongest` | Strongest level | text | | | Highest level offered (and what it really is) |
| `mechanism` | Mechanism | text | | | 2PL / SI / SSI / OCC / single-row atomic |
| `lostUpdateDefault` | Default blocks lost update | boolean | | | Concurrent RMW on one row at the default level |
| `writeSkewStrongest` | Strongest blocks write skew | boolean | | | Disjoint-write invariant at the strongest level |
| `retry` | Client retry burden | text | | | What the app must retry and on which error |
| `longTxn` | Long-transaction cost | text | | | What a long snapshot or open txn does |
| `ops` | Ease of getting it right | rating | | true | 5 = safe by default |

### 3.2 Options (values; `notes` in 3.3)

| id | name | provider | category | defaultLevel | strongest | mechanism | lostUpdateDefault | writeSkewStrongest | retry | longTxn | ops |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `aurora-pg` | Aurora / RDS for PostgreSQL | aws | Relational (managed) | Read committed *(verified, PG docs)* | Serializable (SSI) | MVCC + row locks; SSI | false | true | `40001` at RR/SERIALIZABLE: retry whole txn | Pins vacuum horizon; XID wraparound | 3 |
| `aurora-mysql` | Aurora / RDS for MySQL | aws | Relational (managed) | Repeatable read *(verified, MySQL docs)* | Serializable (2PL-style shared locks) | MVCC reads + next-key locks | false *(verified, Hermitage)* | true | Deadlock (`1213`) and lock-wait timeout: retry | Undo history list grows; purge lag | 2 |
| `dynamodb-tx` | DynamoDB transactions | aws | NoSQL transactions | Single-item ops atomic; condition expressions | `TransactWriteItems` / `TransactGetItems` serializable *(unverified)* | OCC; conflicting txns cancelled | true (with condition expression) | true (within one transaction's items) | `TransactionCanceledException` on conflict: retry *(unverified)* | No long txns; item-count limit per txn *(unverified)* | 4 |
| `azure-sql` | Azure SQL Database | azure | Relational (managed) | Read committed snapshot (RCSI on) *(unverified)* | Serializable (range locks) + SNAPSHOT | Locking 2PL or row versioning in tempdb | false | true (SERIALIZABLE); false (SNAPSHOT) *(verified, Hermitage for SQL Server)* | Update conflict `3960` under SNAPSHOT; deadlock `1205` *(unverified codes)* | Version store growth in tempdb *(unverified)* | 3 |
| `azure-pg` | Azure Database for PostgreSQL (flexible) | azure | Relational (managed) | Read committed | Serializable (SSI) | Same as Postgres | false | true | `40001` | Same as Postgres; plus replica feedback | 3 |
| `cosmos` | Cosmos DB | azure | NoSQL transactions | Single-item atomic; ETag optimistic concurrency | Transactional batch / stored procedure within one logical partition *(unverified)* | OCC (ETag `If-Match`) | true (only with ETag) | false (cross-partition) | HTTP 412 precondition failed: re-read and retry *(unverified)* | n/a | 3 |
| `spanner` | Spanner | gcp | Distributed SQL | Serializable (external consistency) *(unverified wording)* | Serializable | Pessimistic locks (wound-wait) for read-write txns; lock-free snapshot reads *(unverified)* | true | true | `ABORTED`: client libraries retry the whole function *(unverified)* | Read-write txns held open block writers; stale reads are lock-free | 4 |
| `alloydb` | AlloyDB for PostgreSQL | gcp | Relational (managed) | Read committed | Serializable (SSI) | Postgres | false | true | `40001` | Postgres vacuum horizon *(unverified: same engine)* | 3 |
| `firestore` | Firestore transactions | gcp | NoSQL transactions | Single-document writes atomic | Serializable transactions *(unverified)* | Server SDKs pessimistic locks; mobile/web optimistic *(unverified)* | true (inside a transaction) | true | Contention errors; SDK retries up to N times *(unverified)* | Transaction time limits *(unverified)* | 4 |
| `crdb` | CockroachDB | oss | Distributed SQL | Serializable *(verified, Cockroach blog)* | Serializable | MVCC + SSI-style read refresh; Read committed with statement retry since 23.2/24.1 *(verified)* | true | true | `40001` (`RETRY_SERIALIZABLE`, etc.); RC rarely *(verified)* | Long txns more likely to need refresh/restart; MVCC GC TTL | 4 |
| `postgres` | PostgreSQL (self-run) | oss | Engine (self-run) | Read committed *(verified)* | Serializable (SSI, since 9.1) *(verified)* | MVCC + row locks; SIREAD predicate locks | false | true | `40001`; deferrable read-only txns never abort *(verified)* | Horizon pin, bloat, XID wraparound *(verified, Sentry)* | 3 |
| `mysql` | MySQL InnoDB (self-run) | oss | Engine (self-run) | Repeatable read *(verified)* | Serializable | MVCC + next-key / gap locks | false *(verified, Hermitage)* | true | Deadlocks common under gap locks; retry | History list length; purge lag | 2 |
| `oracle` | Oracle Database | oss | Engine (self-run) | Read committed *(verified, Hermitage)* | "Serializable" = snapshot isolation *(verified, Hermitage)* | MVCC (undo) + row locks | false | false | `ORA-08177` at SERIALIZABLE | `ORA-01555 snapshot too old` *(unverified framing)* | 2 |

(`provider: 'oss'` is used for Oracle as a self-run engine; the matrix footnote says so.)

### 3.3 Notes (expandable per row; render all)

- **Aurora / RDS for PostgreSQL:** Same isolation semantics as community Postgres: RC default; REPEATABLE READ is snapshot isolation (Jepsen 2020) and aborts the second updater with "could not serialize access due to concurrent update"; SERIALIZABLE is SSI and can also fail with "read/write dependencies among transactions" *(verified, PG docs)*. Read replicas with `hot_standby_feedback = on` hold back the writer's vacuum horizon, so a long report on a replica bloats the primary *(unverified for Aurora's storage layer; standard behaviour on RDS)*. Alert on `age(datfrozenxid)`, oldest `backend_xmin`, `idle in transaction` sessions and replication slots.
- **Aurora / RDS for MySQL:** InnoDB defaults to REPEATABLE READ; consistent reads use the snapshot from the first read, while `UPDATE`, `DELETE` and locking reads use "the most recent state" with next-key/gap locks *(verified, MySQL 8.4 docs)*. MySQL's own docs warn that mixing the two in one transaction gives two inconsistent table states and that "typically … you want SERIALIZABLE" *(verified)*. Many teams switch to READ COMMITTED to cut gap-lock deadlocks; that keeps lost updates possible. Aurora replicas' isolation options differ from the writer *(unverified)*.
- **DynamoDB transactions:** No interactive transactions: the whole read set and write set go in one request, so `T` (read-to-write window) collapses to the request latency. Lost updates are avoided with `ConditionExpression` on a version attribute or with `UpdateExpression ADD/SET x = x + :d` (atomic). Conflicting transactions are cancelled rather than queued *(unverified details and limits)*. A hot item still caps at one partition's write throughput (M01, not re-matrixed).
- **Azure SQL Database:** Defaults differ from boxed SQL Server: READ_COMMITTED_SNAPSHOT is on, so RC reads versions instead of taking shared locks *(unverified; boxed SQL Server defaults to locking RC per Hermitage)*. SNAPSHOT isolation prevents lost updates via update-conflict errors but allows write skew; SERIALIZABLE uses key-range locks and deadlocks under contention *(Hermitage verified for SQL Server)*.
- **Azure Database for PostgreSQL (flexible):** Postgres semantics; server parameters (`idle_in_transaction_session_timeout`, `max_pred_locks_per_transaction`, autovacuum knobs) are editable *(unverified exact list)*. Same SSI tuning advice: declare read-only txns `READ ONLY`, avoid sequential scans in serializable txns, raise predicate-lock limits if promotion causes false aborts *(verified, PG docs)*.
- **Cosmos DB:** Concurrency control is optimistic per item via `_etag` and `If-Match`; without it, a read-modify-write from two clients loses an update exactly like RC. Multi-item atomicity only within one logical partition (transactional batch, stored procedures) *(unverified limits)*, so cross-partition invariants need materialization in one item or a different store.
- **Spanner:** Read-write transactions are serializable with external consistency; reads in a read-write transaction take locks, and contention shows up as `ABORTED` that client libraries retry by re-running the whole transaction function, so side effects inside it run again *(unverified mechanism names)*. Read-only and stale reads are lock-free snapshots. Newer releases add a REPEATABLE READ option for lower abort rates *(unverified)*.
- **AlloyDB for PostgreSQL:** Postgres-compatible isolation; columnar engine and analytics features tempt teams to run long analytical queries on the primary, which is the long-snapshot preset *(unverified framing)*.
- **Firestore transactions:** Server client libraries use pessimistic locking; mobile/web SDKs use optimistic retries; transactions have time and document limits *(all unverified)*. All reads must happen before writes inside a transaction.
- **CockroachDB:** SERIALIZABLE is the default; READ COMMITTED became available in 23.2 behind `sql.txn.read_committed_isolation.enabled` and runs as RC by default from 24.1 *(verified)*. Under RC it does not use Postgres's EvalPlanQual recheck; it rolls the statement back to a savepoint and retries it with a fresh snapshot when a newer committed version is found, avoiding the "missed rows" anomaly Postgres RC can show *(verified, Erickson 2024)*. Serializable workloads need client retry loops on `40001`.
- **PostgreSQL (self-run):** First production SSI implementation (9.1); read-only `SERIALIZABLE READ ONLY DEFERRABLE` transactions wait for a safe snapshot and then never abort *(verified, PG docs; Ports & Grittner)*. Jepsen 2020 found G2-item at SERIALIZABLE due to an SSI bug fixed in the August 2020 minor releases *(verified)*. XID wraparound protection makes the server refuse writes near the 2^31 limit *(verified, Sentry)*.
- **MySQL InnoDB (self-run):** RR default; SERIALIZABLE turns plain SELECTs into `FOR SHARE` when autocommit is off *(verified)*. Deadlock detection is immediate by default; `innodb_lock_wait_timeout` (50 s) applies otherwise *(unverified default)*. A long consistent read grows the undo history list and slows every read that walks it.
- **Oracle Database:** Default RC; SERIALIZABLE is snapshot isolation that prevents lost updates but not write skew *(verified, Hermitage)*. Long queries risk `ORA-01555` when undo is overwritten instead of blocking cleanup *(unverified framing)*: Oracle trades the bloat problem for failed long reads.

Footnote: `Indicative; verify against current vendor docs. "Verified Dec 2026" means read from the vendor documentation or a cited reading on the build date; unmarked or (unverified) cells need a check. Oracle is listed under 'oss' as a self-run engine, not because it is open source.`

---

## 4. AI-Systems Angle (concise; render in the Cloud & AI tab)

- **Never hold a transaction across an LLM call.** Agents and copilots that `BEGIN; read state; call model (2–20 s); write; COMMIT` multiply `T` by 100–1000×: lock waits saturate under FOR UPDATE, aborts approach 1 under SSI, and every open transaction pins the MVCC horizon. Read, release, call the model, then write with a version check or atomic update (preset: set T = 5,000 ms).
- **Token budgets, GPU quotas and credits are hot counters.** Per-tenant spend tracked with read-modify-write loses updates exactly like the counter workload, and concurrent agents are the "many parallel requests" ACIDRain exploited. Use `UPDATE … SET remaining = remaining - :n WHERE remaining >= :n` or reserve-then-settle.
- **Multi-agent tools mutating shared state.** Two agents both "check the ticket is unassigned, then assign" is write skew / phantom territory; give tool calls a conditional write (version or unique constraint), not a check-then-act.
- **Feature stores and eval-result tables.** Online feature upserts from parallel pipelines need atomic or versioned writes; an eval dashboard reading several tables across a long-running job needs one snapshot (read skew otherwise), taken on a replica so it does not bloat the primary.
- **Re-embedding a corpus inside one snapshot.** A 12 h `REPEATABLE READ` scan to re-embed every document is the "forgotten idle-in-transaction" preset; page through by primary key with short transactions, or export a snapshot / use CDC.
- **Vector metadata consistency.** pgvector rows and their metadata in one Postgres transaction get ordinary isolation; a separate vector DB plus SQL metadata is a cross-store consistency problem (M17), not an isolation level.

---

## 5. Flawed Design Doc Exercise

### 5.1 The RFC (≈300 words; render with `DesignDocCritique`, `storageKey: 'mastery-09-isolation-levels-rfc'`)

```ts
doc: {
  title: 'RFC-342: Team Budgets and Expense Approvals',
  author: 'Priya Raman, Spend Management',
  status: 'In review',
  date: '2026-12-03',
  reviewers: ['Finance Eng', 'Data Platform', 'Database Reliability'],
  sections: [
    { heading: 'Context', blocks: [{ type: 'p', content: [
      'Customers want each team to have a monthly budget that approved expenses draw down. ',
      'Today finance reconciles budgets in a spreadsheet at month end, and overspend is found weeks late. ',
      'This RFC adds live budgets and an approver policy to the existing Postgres 16 database.'
    ]}]},
    { heading: 'Approving an expense', blocks: [{ type: 'p', content: [
      'The approval endpoint loads the Budget entity through the ORM inside a transaction. ',
      { text: 'It subtracts the expense from budget.remaining in application code and saves the entity; Postgres transactions make the read and the save atomic. ', flawId: 'orm-lost-update' },
      'If remaining would go below zero, the endpoint rejects the expense with a clear message. ',
      'Approved expenses are inserted into the expenses table in the same transaction.'
    ]}]},
    { heading: 'Approver policy', blocks: [{ type: 'p', content: [
      'Every team must always keep at least one active approver. ',
      { text: 'Removing an approver runs at REPEATABLE READ: it counts active approvers for the team and, if there are at least two, sets the caller\'s row to inactive; snapshot isolation rules out races. ', flawId: 'write-skew-approvers' },
      'Admins can restore an approver from the audit log.'
    ]}]},
    { heading: 'Errors and retries', blocks: [{ type: 'p', content: [
      'Budget changes made by the nightly sync job run at SERIALIZABLE. ',
      { text: 'When a statement fails with SQLSTATE 40001, the job catches it and re-executes that statement up to three times before moving on. ', flawId: 'statement-retry' },
      'Failures after three attempts are logged and paged to the owning team.'
    ]}]},
    { heading: 'Reporting', blocks: [{ type: 'p', content: [
      { text: 'Finance needs a consistent month-end export, so the export opens one REPEATABLE READ transaction on the primary and streams all expense and budget tables, which takes about six hours. ', flawId: 'long-snapshot-primary' },
      'The export writes Parquet files to object storage for the warehouse. ',
      'Rollout starts with ten internal teams behind a feature flag.'
    ]}]}
  ]
}
```
(Word count ≈ 300. The builder keeps plain segments of similar length to the flaw segments so no sentence stands out.)

### 5.2 Flaws and Staff-level review comments

| id | severity | category | location | Flaw |
|---|---|---|---|---|
| `orm-lost-update` | critical | Lost update | Approving an expense, sentence 2 | ORM read-modify-write of `budget.remaining` under default Read Committed: concurrent approvals overwrite each other |
| `write-skew-approvers` | critical | Write skew | Approver policy, sentence 2 | "At least one approver" checked under snapshot isolation while each txn writes a different row: both removals commit |
| `statement-retry` | major | Retry scope | Errors and retries, sentence 2 | Retrying only the failed statement after `40001` re-applies a decision made on invalidated reads |
| `long-snapshot-primary` | major | MVCC horizon | Reporting, sentence 1 | A 6 h snapshot on the primary pins the vacuum horizon on the hottest rows (budgets) during month-end load |

**Comments (Staff reviewer; `fix` is the collapsible "Suggested fix"):**

1. **`orm-lost-update`:** "Postgres defaults to Read Committed. A transaction makes the read and the save *atomic*, not *isolated*: two approvals for the same team both load `remaining = 1,000`, subtract 600 and 700 in app code, both pass the `≥ 0` check, and the second save writes 300 over the first's 400. One expense is now unaccounted for and the team is 300 over budget, which is exactly the overspend this RFC exists to catch. At month end, when managers batch-approve, approvals for one team arrive within the same 50 ms: with 20 approvals/s on a team, `p = 1 − e^(−20·0.05)` ≈ 63% of approvals collide. ORMs make this the default bug; nothing errors." **Fix:** "Do the check and the decrement in one statement: `UPDATE budgets SET remaining = remaining - :amt WHERE team_id = :t AND remaining >= :amt RETURNING remaining` and reject on 0 rows. If the logic must stay in app code, `SELECT … FOR UPDATE` the budget row (short transaction, no network calls inside) or add a `version` column and `UPDATE … WHERE version = :v`. Add a reconciliation query (sum of expenses vs budget) as a detector."
2. **`write-skew-approvers`:** "Snapshot isolation prevents lost updates on the *same* row; here two approvers each deactivate *their own* row. Both transactions count 2 active approvers in their snapshots, both set themselves inactive, both commit: the team has zero approvers and expenses can no longer be approved (or, worse, a fallback auto-approves). This is write skew, which Postgres REPEATABLE READ allows by design (Hermitage marks G2-item not prevented). 'Snapshot isolation rules out races' is the misconception." **Fix:** "Either run this transaction at SERIALIZABLE with a whole-transaction retry (SSI aborts one of the pair), or lock the read set: `SELECT … FROM approvers WHERE team_id = :t AND active FOR UPDATE`, or materialize the invariant: keep `active_approvers` on the `teams` row and `UPDATE teams SET active_approvers = active_approvers - 1 WHERE id = :t AND active_approvers > 1` in the same transaction. A version column on the approver row does not help: the conflict is on the rows read, not the row written."
3. **`statement-retry`:** "A `40001` under SERIALIZABLE means Postgres could not order this transaction with others *given everything it read*. Re-executing only the failing `UPDATE` keeps the earlier `SELECT`s, so the job applies a budget change computed from a snapshot that is now known to be inconsistent, and the retry may simply succeed and commit the anomaly SERIALIZABLE was meant to prevent. Postgres docs say to abort and retry the whole transaction from the beginning. Retrying a statement after a failed statement in the same transaction is also impossible in Postgres without a savepoint (the transaction is aborted), so this code path likely never worked and the 'three attempts' are three errors." **Fix:** "Wrap the whole transaction in a retry function: `ROLLBACK`, re-run from `BEGIN` including all reads, with jittered backoff and a cap; keep side effects (emails, webhooks) outside or after commit; make the job's unit of work idempotent so a whole-transaction replay is safe. Emit `serialization_failures_total` per transaction type so a rising abort rate is visible before it becomes failures."
4. **`long-snapshot-primary`:** "A six-hour REPEATABLE READ transaction on the primary holds the oldest snapshot for six hours. Vacuum cannot remove any version newer than it, and month-end is when `budgets` rows are updated most: at 400 updates/s that is ≈ 8.6M dead versions, spread over a few thousand hot budget rows, so each approval's budget read walks long version chains and indexes bloat. It also blocks freezing; with other long-lived sessions this is how the Sentry 2015 wraparound outage starts. And if the export connection dies at hour five, there is no resume." **Fix:** "Run the export from a replica (with `hot_standby_feedback = off`, accepting cancellations, or a dedicated replica with `max_standby_streaming_delay` large), or take a logical snapshot once and page through by primary key in short transactions (`pg_export_snapshot` for parallel workers), or feed the warehouse from CDC. On the primary set `idle_in_transaction_session_timeout` and a statement timeout for the export role, and alert on oldest `backend_xmin` age and `age(datfrozenxid)`."

(Flaw numbers are indicative; recompute them in the review text if RFC inputs change.)

---

## 6. Interview Drills & Back-of-the-Envelope Calculator

### 6.1 Estimation exercise (`kind: 'estimate'`, id `mastery-09-isolation-levels-contention-sizing`, difficulty `core`)

**Prompt:** "An expense service on Postgres approves 400 expenses/s at month-end peak, spread uniformly over 200 hot budget rows. Each approval reads the budget row and writes it 40 ms later. Model overlap as `p = 1 − e^(−λ·T/K)`. Separately, finance proposes moving everything to a single company-wide budget row, and running a 6 h REPEATABLE READ export on the primary during peak."

**Givens:** λ = 400 txn/s · K = 200 rows · T = 40 ms · one dead row version and one XID per approval · XID wraparound protection at 2^31 ≈ 2.147B · current oldest XID age 200M · `ln` / `e` allowed.

| Input id | Label | Unit | Answer | Tolerance | Hint |
|---|---|---|---|---|---|
| `overlap` | Probability an approval overlaps another on the same row | % | 7.7 | 1.3 | `λ·T/K = 400 × 0.04 / 200 = 0.08`; `1 − e^(−0.08)`. |
| `lostPerDay` | Lost updates per day under Read Committed with ORM read-modify-write, if peak lasted all day | updates | 2.66M | 1.5 | Lost updates/s ≈ λ × p. Multiply by 86,400. |
| `singleRowMax` | Max commits/s on a single budget row with `FOR UPDATE` held for the 40 ms window | commits/s | 25 | 1.2 | The row is locked for 40 ms per transaction; transactions on one row run one at a time. |
| `deadVersions` | Dead row versions accumulated during the 6 h export | versions | 8.64M | 1.3 | Vacuum can't remove anything newer than the export's snapshot. 400/s × 6 h. |
| `daysToWrap` | Days until wraparound protection if the horizon stayed pinned from age 200M | days | 56 | 1.3 | `(2.147B − 0.2B) ÷ 400/s`, then ÷ 86,400. |

**Solution (step-by-step check):**
1. Overlap: `m = 400 × 0.040 / 200 = 0.08`; `p = 1 − e^(−0.08) = 0.0769 ≈ 7.7%`. Small but not rare: an optimistic scheme (version check or SERIALIZABLE) retries ≈ 8% of approvals, amplification `1/(1 − p) ≈ 1.08`. Fine.
2. Lost updates: `400 × 0.0769 ≈ 30.8/s`; `× 86,400 ≈ 2.66M/day`. Real peaks are shorter; the point is that the number is not zero and nothing logs it.
3. Single row: `1,000 ms ÷ 40 ms = 25 commits/s`. Offered 400/s → `ρ = 16`: the lock queue never drains; under SSI the abort rate → 1 and ≈ 25 commits/s survive. An atomic `UPDATE … SET remaining = remaining − :amt` holds the lock ≈ 1 ms → ≈ 1,000/s ceiling. The fix is the data model (per-team rows, or atomic update), not the isolation level.
4. Dead versions: `400 × 21,600 = 8.64M`; per hot row `8.64M ÷ 200 = 43,200` versions to skip on reads of the hottest rows (HOT pruning can't remove them while the snapshot is open).
5. Wraparound: `(2,147,483,648 − 200,000,000) ÷ 400 ≈ 4.87M s ≈ 56 days`. A 6 h export alone is harmless for wraparound; a forgotten `idle in transaction` session or abandoned replication slot left for weeks is not, and at 5,000 writes/s the same budget is ≈ 4.5 days.

### 6.2 Defend exercises (`kind: 'defend'`; ids prefixed `mastery-09-isolation-levels-`; `minWords` 80)

**D1: `balance-drift` (difficulty `core`), "Balances drift and nothing errors."** Prompt: "A wallet service on Postgres (default settings, Rails/Django-style ORM) shows customer balances that don't match the sum of their transactions, a few hundred per day, mostly during promotions. No errors are logged. Diagnose and fix, and say how you'd prove the fix." Rubric:
- *Diagnosis:* "Read Committed + ORM read-modify-write = lost update; promotions raise concurrency per wallet (λ/K) so overlap probability rises" / mid: "a bug in the balance calculation" / red flag: "add a cache lock in Redis".
- *Fix options with costs:* "Atomic `UPDATE … SET balance = balance + :d WHERE … AND balance + :d >= 0` (best for a single row); `FOR UPDATE` when logic must stay in app code; version column + retry; SERIALIZABLE + whole-txn retry when the invariant spans rows".
- *Ledger design:* "Balance derived from an append-only ledger, or balance row updated atomically in the same transaction as the ledger insert, plus a reconciliation job".
- *Proof:* "A concurrency test (N parallel requests on one wallet) that fails before and passes after; reconciliation metric drops to zero".
- *Engine awareness:* "MySQL's default RR would not save you either (Hermitage); Postgres RR would abort, not lose".
Model answer: lost update at RC; replace `wallet.balance -= x; save` with a single conditional `UPDATE … RETURNING`; insert the ledger row in the same transaction; keep transactions short; add a nightly `SUM(ledger) = balance` check and a 50-way concurrent test in CI.

**D2: `serializable-everywhere` (difficulty `staff`), "Should we just set SERIALIZABLE as the default?"** Prompt: "After a write-skew incident, a director proposes `default_transaction_isolation = serializable` for the whole Postgres-backed product (2k write txn/s, a few hot org rows, ORMs everywhere, some 30 s admin reports). Argue for or against, with numbers and a rollout plan." Rubric:
- *What it buys:* "Eliminates lost update, write skew, phantoms for every txn without per-case reasoning; SSI readers don't block writers".
- *What it costs:* "Every write txn can fail with `40001` and needs a whole-txn retry wrapper (ORM support, idempotent side effects); abort rate `≈ 1 − e^(−λT/K)` per hot key, collapse on hot rows; false positives from coarse predicate locks (seq scans, lock promotion); extra memory for SIREAD locks" / mid: "it's slower" without mechanism / red flag: "it doesn't matter, Postgres handles it".
- *Targeted alternative:* "Inventory invariants; use atomic updates/constraints for single-row ones; SERIALIZABLE only on the multi-row-invariant code paths, with retries; `READ ONLY DEFERRABLE` for reports".
- *Rollout:* "Retry wrapper first, metrics on serialization failures per endpoint, canary one service, fix hot rows found (split counters), watch p99 and abort rate before widening".
- *Long txns:* "30 s reports at SERIALIZABLE widen conflict windows; move them to replicas or deferrable read-only".
Model answer: against a blanket default, for a staged path: per-transaction SERIALIZABLE where invariants span rows, retry library with jittered whole-txn replay and idempotent side effects, abort-rate SLO per endpoint, redesign the hot org rows (atomic counters / split rows), reports on a replica.

**D3: `pinned-horizon` (difficulty `staff`), "Writes slowed for a week, then the database stopped accepting them."** Prompt: "A Postgres primary at 5k write txn/s: over six days, p99 for simple updates rose from 4 ms to 60 ms, table size doubled with no data growth, and on day seven writes failed with an XID wraparound warning. Walk through the investigation and the recovery, then the guardrails." Rubric:
- *Mechanism:* "An old snapshot (idle-in-transaction session, abandoned replication slot, prepared transaction, or replica with hot_standby_feedback) pinned the xmin horizon; vacuum removed nothing; version chains and bloat slowed hot-row reads; freezing couldn't advance" / mid: "need a bigger instance" / red flag: "disable autovacuum to reduce load".
- *Investigation:* "`pg_stat_activity` oldest `backend_xmin` and `state = idle in transaction`, `pg_replication_slots`, `pg_prepared_xacts`, `age(datfrozenxid)` per database, autovacuum logs".
- *Recovery:* "Kill/drop the holder, run targeted vacuum (freeze) on the oldest tables, prioritise by `age(relfrozenxid)`; know the single-user / failsafe path; accept that this can take hours (Sentry truncated a non-critical table)".
- *Guardrails:* "`idle_in_transaction_session_timeout`, statement timeouts per role, alerts on xmin age and XID age well before 200M+, autovacuum tuned for the write rate, slot monitoring, long reads on replicas without feedback".
- *Numbers:* "At 5k/s XID age grows ≈ 432M/day; ≈ 2.1B budget ≈ 5 days once the horizon is pinned".
Model answer: as above, with the Sentry 2015 incident as the precedent; root cause usually an application holding a transaction across a slow external call or a dropped consumer of a logical slot.

### 6.3 Quick-check MCQ (`kind: 'mcq'`, id `mastery-09-isolation-levels-defaults`, difficulty `warmup`)
**Prompt:** "Two concurrent transactions each run `SELECT balance` then `UPDATE … SET balance = :value_read - 10` on the same row, at each engine's **default** level unless stated. Which statements are true?" Options:
- On PostgreSQL (Read Committed), one decrement can be lost. **(correct)** Explanation: RC re-reads only within a statement; the app computed `:value_read` from a stale read.
- On MySQL InnoDB (Repeatable Read), the second transaction is aborted, so no update is lost. (Wrong: InnoDB's UPDATE uses the latest committed row and does not abort; Hermitage marks lost update as not prevented at InnoDB RR.)
- On PostgreSQL at REPEATABLE READ, the second updater fails with a serialization error and must retry the whole transaction. **(correct)** Explanation: snapshot isolation with first-updater-wins; SQLSTATE 40001.
- On Oracle at SERIALIZABLE, write skew (two txns writing different rows after reading the same set) is prevented. (Wrong: Oracle SERIALIZABLE is snapshot isolation; it prevents lost updates but allows write skew.)
- Rewriting the statement as `UPDATE … SET balance = balance - 10` prevents the lost update at Read Committed on all three engines. **(correct)** Explanation: the read and write happen in one statement under the row lock.

---

## 7. Verified Reading Room

URLs below were fetched or located in this session (Dec 2026). None is in the Continuity Ledger. The first five are the required readings; supplementary sources follow.

1. **Berenson, Bernstein, Gray, Melton, O'Neil, O'Neil. "A Critique of ANSI SQL Isolation Levels" (SIGMOD 1995; MSR-TR-95-51).** https://www.microsoft.com/en-us/research/publication/a-critique-of-ansi-sql-isolation-levels/ *(loaded; arXiv copy https://arxiv.org/abs/cs/0701157 located by search)*
   *Takeaway:* The SQL standard defined isolation levels by three loosely worded phenomena that fail to describe real lock-based implementations and do not even forbid dirty writes; the paper re-defines them precisely and introduces snapshot isolation as a level that avoids the ANSI phenomena yet is not serializable. It is why "Repeatable Read" means different things in different engines today: vendors mapped their mechanisms onto ambiguous names.
2. **Ports, Grittner. "Serializable Snapshot Isolation in PostgreSQL" (PVLDB 5(12), VLDB 2012).** https://arxiv.org/abs/1208.4179 *(abstract loaded; the VLDB PDF https://www.vldb.org/pvldb/vol5/p1850_danrkports_vldb2012.pdf loaded but its text was not extractable)*
   *Takeaway:* Postgres 9.1 shipped the first production SSI: snapshot isolation plus tracking of read/write dependencies, aborting a transaction only when a dangerous structure appears, with bounded memory and a read-only optimisation (safe snapshots, deferrable transactions). It worked because readers still never block writers, so performance stays close to SI and far ahead of 2PL on read-heavy workloads; the price is aborts (including false positives) that applications must retry.
3. **Kingsbury (Jepsen). "PostgreSQL 12.3" (12 June 2020).** https://jepsen.io/analyses/postgresql-12.3 *(loaded)*
   *Takeaway:* Elle found G2-item (write skew) under SERIALIZABLE in normal operation, caused by an SSI conflict-tracking bug present since at least 9.5 and fixed in the August 2020 minor releases, and showed that Postgres "REPEATABLE READ" is snapshot isolation, which allows G2-item. The lesson: isolation guarantees are implementation claims to be tested, and level names do not tell you which anomalies you are exposed to.
4. **Warszawski, Bailis. "ACIDRain: Concurrency-Related Attacks on Database-Backed Web Applications" (SIGMOD 2017).** Summary read: https://blog.acolyer.org/2017/08/07/acidrain-concurrency-related-attacks-on-database-backed-web-applications/ *(loaded)*; paper DOI https://doi.org/10.1145/3035918.3064037 *(located by search, not fetched)*
   *Takeaway:* Across 12 e-commerce platforms behind over 2M sites, the authors found 22 exploitable races (overspent gift cards, reused vouchers, corrupted inventory), 17 of them scope-based (checks and writes not in one transaction) and 5 level-based (weak default isolation); Flexcoin's 2014 shutdown is the real-world precedent. It shows that isolation failures are security bugs reachable by anyone who can send concurrent requests, and that the fix is usually transaction scope and conditional writes, not only a stronger level.
5. **Sentry. "Transaction ID Wraparound in Postgres" (23 July 2015).** https://blog.sentry.io/transaction-id-wraparound-in-postgres/ *(loaded)*
   *Takeaway:* Autovacuum tuned too gently on very large, write-heavy tables let XID age approach the ~2B limit, Postgres went into write-protection, and the hosted service lost writes for most of a US working day until the team truncated a non-critical table. MVCC's cleanup is part of the write path's capacity: tune vacuum to the write rate, monitor it verbosely, and keep relations small enough that a forced vacuum can finish.

Supplementary (loaded): Kleppmann "Hermitage: testing transaction isolation levels": https://github.com/ept/hermitage (per-engine anomaly table used in sections 1 and 3) · Erickson (Cockroach Labs) "Why CockroachDB doesn't use EvalPlanQual" (5 Apr 2024): https://www.cockroachlabs.com/blog/why-cockroachdb-doesnt-use-evalplanqual/ · PostgreSQL docs "Transaction Isolation": https://www.postgresql.org/docs/current/transaction-iso.html · MySQL 8.4 "Transaction Isolation Levels": https://dev.mysql.com/doc/refman/8.4/en/innodb-transaction-isolation-levels.html.

Considered and not cited: Cockroach Labs "ACID rain" blog (located, not read) · Cahill, Röhm, Fekete "Serializable Isolation for Snapshot Databases" (SIGMOD 2008; not fetched).

---

## 8. Builder notes and deliberate deviations

- Folder `src/chapters/mastery/09-isolation-levels/`, registry entry `id: 'mastery-09-isolation-levels'`, `book: 'mastery'`, `number: 9`, title `Transactions & Isolation Levels`. Tabs (storageKey `mastery-09-isolation-levels-tabs`): Core & Simulator · Cloud & AI Map · Design Doc Critique · Interview Drills · Real-World Blogs.
- Core & Simulator tab: the anomaly table from section 1 as a compact `<table>`, the three trade-offs as a short list, then Isolation Lab. Keep the brief under one screen.
- Copy the shape of `ddia/06-replication` (`Simulator.tsx` with presets + Advanced `<details>` with three sub-headings).
- Isolation level options are generic; the engine coerces invalid combinations (2.5 step 1) and the `db` sublabel shows the engine's real name for the level. Snapshot-only and SSI-only controls (predicate index) are disabled with `disabledText` when not applicable (`n/a (not SSI)`); XID metrics show `n/a` for non-Postgres engines with the engine-specific label.
- The two-transaction timeline is plain JSX (not Recharts) from a static lookup; it must never animate under `prefers-reduced-motion`.
- Deliberate deviation 1: actual serial execution (VoltDB/Redis-style single-threaded) is covered in the brief and D2 rubric only; it would be a sixth level and break the 5-control budget.
- Deliberate deviation 2: read skew is taught in the brief and RFC context but has no workload in the simulator (its harm is a wrong report, not a committed invariant breach); the long-snapshot controls cover the cost side of the fix.
- Deliberate deviation 3: the phantom workload is a tenant quota, not seats or rooms, to leave double-booking to M10.
- Deliberate deviation 4: matrix cells marked *(unverified)* must be verified or removed before shipping; DynamoDB, Cosmos DB, Spanner, Firestore and Azure SQL rows are mostly from memory.
- All ids and storage keys prefixed `mastery-09-isolation-levels-`.
### Build deviations (recorded at build time, 2026-12-03)

- **Committed floor (§2.5 step 4):** `qps · (1 − r^(R+1))` goes to ~0 when `r → 1`, contradicting the spec's own preset (≈ 50 commits/s, ≈ 750/s failed). Committed is floored at `min(qps, optCeil)` (one winner per key per window) when `rTotal > 0`.
- **Roster + SSI abort rate:** the fixed point over retries gives ≈ 55% aborts (amplification ×2) for the on-call preset, not the spec's 33% (the single-pass `pc`). The 33% is the first-iteration value; breaches still go to 0.
- **Roster + FOR UPDATE (Postgres snapshot):** same fixed-point effect: ≈ 55% aborts after waits, not 33%.
- **Lock wait p99 for FOR UPDATE preset:** ≈ 127 ms (spec ≈ 125 ms, rounded).
- **Offered-load slider:** the built-in `qps` slider is linear (10 – 20,000, step 10), not the spec's log-ish steps.
- **XID ETA:** when the horizon is already past the threshold, the metric shows `writes refused` plus the ETA from a fresh pin (`etaFreshDays`, 4.5 days in the idle-in-transaction preset), as the spec's preset text describes.
- **Level control:** shows the coerced level; the requested level is kept in state, so switching engines back restores it. Engine change resets level and deadlock detection to engine defaults.
- **Matrix cells:** *(unverified)* tags kept as written and not re-verified in this build (DynamoDB, Cosmos DB, Spanner, Firestore, Azure SQL, AlloyDB and others).
- **Readings 2 and 4:** the VLDB PDF text was not extractable and ACIDRain is cited via the Morning Paper summary, both as the spec states.
