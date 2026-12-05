# Spec: M16 · Design a Distributed Job Scheduler

- **Slug / chapter id:** `mastery-16-job-scheduler` → `src/chapters/mastery/16-job-scheduler/` (`index.tsx`, `sim.ts`, `data.tsx`, `Simulator.tsx`).
- **Type:** Case Study → pressures `mastery-15-consensus`. Raft, leases, PreVote/CheckQuorum, lease-read safety and fencing-token mechanics are built there and are used here as a **black box** ("the scheduler group elects a leader in ≈ 1.2 s and gives it a term"). This chapter builds **launch semantics**: what "run this job at 14:00" means when the scheduler can crash mid-launch, pause, be cut off, or be down for hours.
- **Synthesized sources:** Google SRE book **Ch 24** Distributed Periodic Scheduling with Cron (skip vs double launch, Paxos-recorded launch intent, deterministic job names, the "?" hashed start time) · DDIA 2nd Ed **Ch 10** Consistency and Consensus (coordination services: leases, fencing, "use ZooKeeper/etcd, don't build it") · Vitillo *Understanding Distributed Systems* (2nd ed) **Ch 9** Leader Election (leases, "the leader may not know it's no longer the leader").
- **3-Lens angle:**
  - **FAANG:** Google's distributed cron synchronously tells a Paxos quorum about the **beginning and end** of every launch, prefers **skipping a launch over a double launch** ("fail closed"), and names jobs deterministically ahead of time so a new leader can look up which launches already happened; the `?` cron field lets the system hash a job's start time across a range to break the midnight herd *(verified, SRE Ch 24 web edition)*. Meta's FOQS stores deferred work (`deliver_after`) in sharded MySQL with per-item leases, at close to **one trillion items/day** *(verified, FOQS 2021)*.
  - **Data/Infra:** Airflow-style DAG schedulers make catch-up an explicit choice: `catchup=True` creates a run for every missed interval; Airflow 3 defaults `catchup_by_default=False` *(verified, Airflow docs)*. Temporal schedules default to `Skip` overlap and a **one-year catch-up window** *(verified, Temporal docs)*. Kubernetes CronJob creates a Job "approximately once" and, past 100 missed schedules, starts only the most recent *(verified, Kubernetes docs)*.
  - **SaaS:** Use a managed scheduler (EventBridge Scheduler, Cloud Scheduler, Functions timers) or a Postgres job table with `FOR UPDATE SKIP LOCKED`, and spend the effort on **idempotent jobs keyed by (job, scheduled time)**. Every managed option is at-least-once (EventBridge Scheduler, Cloud Scheduler "may run multiple times") *(verified)*. A Postgres queue degrades when any long transaction pins the MVCC horizon, and SKIP LOCKED does not fix that *(verified, Brandur 2015; PlanetScale 2026)*.
- **Overlap boundary (enforced):**
  - Raft internals, election timeout tuning, lease-read vs ReadIndex, PreVote/CheckQuorum, membership change and the `isLeader()` check-then-act flaw are `mastery-15-consensus`. Here leader election is one Segmented control with three *coordination contracts* (TTL lock, lease + fencing token, consensus + recorded launch intent); the simulator does not re-derive election math. Fencing appears only as "the run ledger rejects launch records carrying an old term".
  - Unfenced database failover, acked writes lost on failover, and retry storms (multi-layer non-idempotent retries) are `ddia-05` / `ddia-06`; no RFC flaw or preset here is a retry storm or a replication failover.
  - The Redis `SET NX` lease as a booking guard and the hourly cron that deletes expired holds are `mastery-10-reservation-system`. Here a cron is the **product**, and no flaw repeats "Redis lock as the only guard" or "cron sweeper strands inventory".
  - Queue internals (offsets, `max.poll.interval`, DLQ, visibility timeouts as consumer mechanics) are `mastery-05`; notification quiet-hours release waves are `mastery-06`. The top-of-hour herd here is the **scheduler's own launch alignment** and the catch-up burst after a scheduler outage, measured at the downstream database, not a deferred-send wave.
  - The pinned MVCC horizon as an isolation/vacuum problem (XID wraparound, dead versions) is `mastery-09`; LSM tombstones in a queue are `mastery-13`. Here a long transaction appears only through its **effect on job-claim latency** in a Postgres job table, cited from Brandur's queue post.
  - Overload control (adaptive concurrency, shedding, burn-rate alerts) is `mastery-23`; rate-limit algorithms are `mastery-24`. Jitter here is a **launch-time spread**, not a limiter.
  - RFC flaws must not be any already in the Continuity Ledger (see `ROADMAP.md`; notably: failover without fencing, retry storm, Redis lease lock as the only guard, cron hold expiry, retry without idempotency key, quiet-hours wave, unbounded FIFO, shared thread pool, long snapshot on primary, `isLeader()` check-then-act, peer-list membership swap, lease longer than election timeout, 2/2 voters).
  - Readings must not be GitHub 2018, Cloudflare 2020 Byzantine, Dynamo, Discord trillions, AWS retries, or any source in the Continuity Ledger (Kleppmann locking, Jepsen etcd, AWS leader election, Chubby, Raft paper are all M15's).
- **Primitives used:** `ArchitectureCanvas` (controlled mode, 4 presets, Advanced drawer with three sub-groups, `renderPanel` with a Recharts launch/backlog timeline), `TradeoffMatrix` (with `category`), `DesignDocCritique`, `ExerciseCard` (`estimate` + `mcq` + 3× `defend`).
- **Honesty rule:** Every constant (dispatch capacity, claim cost, job duration, downstream qps per job, failover times) is **indicative**. Facts marked *(verified Dec 2026)* were read from the source in this session; *(unverified)* facts are from memory and must be checked before the matrix ships. The UI footnote says "indicative; verify against current docs". The simulator is a closed-form fluid model of **one schedule boundary at t = 0** (14:00:00) with optional faults at that instant; it is not a discrete-event scheduler.

---

## 1. The Mental Model (Executive Brief)

### Core problem
A scheduler turns *schedules* ("every hour", "daily at 00:00 in Europe/Berlin", "once at 2027-01-01T09:00") into *launches*, and launches into *executions* on a worker fleet that hits downstream systems. Four questions decide the design:

| Question | Naive answer | What actually happens |
|---|---|---|
| **Who launches?** | "The leader; leader election handles it." | A leader can crash between "launched" and "recorded", or pause past its lock TTL and wake up still launching. Election gives at most one leader *per term*, not one launcher at an instant (M15). |
| **How many times does a run happen?** | "Exactly once." | Launch is **at-least-once** (or at-most-once if you choose to skip on doubt). Every managed scheduler documents duplicates. Exactly-once is an *effect* you build: idempotent jobs keyed by `(job_id, scheduled_time)`. |
| **When does it run?** | "At its scheduled second." | Humans write `0 * * * *`. Most jobs align on :00, and the scheduler, queue and downstream DB see a step function. Spreading launches (hash/jitter) trades on-time precision for a flat downstream load. |
| **What about runs missed during an outage?** | "Run them when we're back." | Running every missed occurrence turns a 24 h outage into 24× the herd, plus late reports for stale periods. Even "latest only" aligns jobs that were spread across the hour into one recovery instant. |

### Why naive solutions fail at scale
1. **"Record the launch after it succeeds."** If the leader dies after enqueueing but before writing `last_run_at`, the new leader launches again; if it writes the record first and dies before enqueueing, the run is lost. Google's answer: write **intent** to the consensus log *before* launching and **completion** after; give each launch a deterministic name (`job@scheduled_time`) so a new leader can *look up* whether the half-finished launch happened instead of guessing *(verified, SRE Ch 24)*. Google explicitly prefers skipping to double-launching where infrastructure allows *(verified)*.
2. **"A TTL lock means one scheduler."** A leader paused for 60 s (GC, VM freeze, swapped-out host) loses a 15 s lock; a standby takes over and launches the due jobs; the old leader resumes with its in-memory due list and launches them again. Fencing (a term checked by the run ledger) or a launch-intent log stops it; the lock alone can't (M15 explains why; here we count the duplicate runs).
3. **"Autoscale workers so every job starts on time."** At 14:00:00, 16,000 jobs start. If 20,000 workers can take them all, the database behind them receives 80,000 queries/s instead of 8,000 (preset 1). The bottleneck moves downstream, and every job runs 4× slower. A five-minute launch spread costs a little precision and keeps the DB at 41%.
4. **"Catch up everything after an outage."** Each missed occurrence is a full herd. With 2,000 workers, a 24 h outage of 20,000 hourly jobs becomes 496,000 runs at recovery and ≈ 2.2 h of every job being late, including the next two hours' healthy runs (preset 3). Kubernetes caps catch-up at the most recent run once more than 100 are missed *(verified)*. Temporal's default catch-up window is one year *(verified)*, so its default is effectively "run all".
5. **"Prevent overlap with a lock on the host."** Slack's cron box used `flock`, which couldn't stop overlapping runs of scripts that ran longer than their interval; moving to a fleet makes a host-local lock meaningless. Slack replaced it with a Vitess table of executions checked before each run *(verified, Slack 2023)*.
6. **"Postgres SKIP LOCKED is a free, correct queue."** It is correct, but dequeue cost grows with dead tuples that vacuum can't remove while *any* transaction older than them is open; Brandur measured lock times ~15× normal an hour into a long-lived transaction, and the queue ran away *(verified, 2015)*. PlanetScale reran it on Postgres 18 in 2026 and found SKIP LOCKED plus batching degraded almost identically *(verified)*.

### The 3 trade-offs interviewers actually probe
1. **Launch semantics: at-least-once + idempotent vs at-most-once ("fail closed").** *Mid-level:* "use a distributed lock so it runs exactly once". *Senior/Staff:* exactly-once launch is impossible across a crash between the side effect and its record; choose per job class: payments/billing/emails → at-least-once launch with an idempotency key `(job, scheduled_time)` enforced by the target (unique constraint, provider idempotency key); jobs whose duplicates are harmful and can't be made idempotent → fail closed (skip on uncertain launch) and alert. Record launch intent before launching and name launches deterministically so recovery is a lookup, not a guess.
2. **Precision vs downstream load: aligned launches vs hashed/jittered windows.** *Mid-level:* "add more workers for the top of the hour". *Senior/Staff:* size the launch spread from the downstream capacity: `concurrency ≈ (h·N / W) · D ≤ C_db / q` → `W ≥ h·N·D·q / C_db`. Give jobs a stable hash offset (same minute every hour, so runs stay evenly spaced) rather than random jitter per run; offer an explicit `exact` class for the few jobs that truly need :00 and budget them separately.
3. **Catch-up policy: run all vs latest only vs skip, and how fast to catch up.** *Mid-level:* "run the missed jobs". *Senior/Staff:* classify jobs by whether each period's run matters (billing per hour: run each, idempotently, *paced*), whether only freshness matters (cache refresh, sync: latest only), or whether late is useless (reminder at 09:00: skip with a deadline, like `startingDeadlineSeconds`). Cap catch-up concurrency separately from on-time work so recovery doesn't make healthy jobs late.

---

## 2. Interactive Simulator Spec: "Cron Fleet Lab"

One canvas: a **schedule store** feeds three **scheduler replicas** (`s1` leader, `s2`/`s3` standbys) coordinated through a **lock / coordination** node. The leader writes launch records to a **run ledger** and enqueues runs onto a **job queue**; a **worker pool** executes them against a shared **downstream DB** and an **external API** (side effects: invoices, emails, webhooks). The model evaluates **one schedule boundary at t = 0 (14:00:00)**: the aligned share of jobs is due then, catch-up launches from an outage that just ended land then, and any leader fault happens then. The user picks the coordination contract, launch spread, catch-up policy and idempotency, and watches launch peak, worker backlog and drain time, downstream DB utilisation, duplicate launches and side effects, and skipped runs.

Fixed model assumptions (stated in the canvas description): every job has the same interval `T`; a share `h` is aligned to the period boundary, the rest is spread uniformly over the period; an outage (if any) ends exactly at t = 0; faults hit at t = 0; jobs are homogeneous (duration `D`, `q` downstream queries/s while running); the fluid model has no randomness.

### 2.1 Nodes

| id | label | kind | x | y | sublabel | failable |
|---|---|---|---|---|---|---|
| `cfg` | Schedule store | db | 6 | 50 | `{N} jobs · every {T}` | no |
| `s1` | Scheduler A | service | 26 | 18 | `leader · term {t}` / `paused {P} s` / `deposed (still launching)` | yes |
| `s2` | Scheduler B | service | 26 | 50 | `standby` / `leader · term {t+1}` | yes |
| `s3` | Scheduler C | service | 26 | 82 | `standby` | yes |
| `lock` | Lock / coordination | storage | 46 | 50 | mode: `Redis TTL {TTL} s` / `etcd lease {TTL} s + term` / `Raft group (intent log)` | yes |
| `runs` | Run ledger | db | 50 | 14 | `fencing on · term {t}` / `no fencing` / `intent + completion` | no |
| `queue` | Job queue | queue | 64 | 50 | `broker` / `Postgres SKIP LOCKED · claim {claimMs} ms` | no |
| `workers` | Worker pool | service | 80 | 50 | `{running}/{S} running · {queued} queued`; `capacityQps = S` (utilisation = running / S) | no |
| `db` | Downstream DB | db | 95 | 30 | `{dbQps} qps of {C_db}`; `capacityQps = C_db` | no |
| `ext` | External API | external | 95 | 72 | `{sideEffects} side effects` | no |

`height = 400`. Groups: `{ id: 'sched', label: 'Scheduler group', x: 16, y: 4, w: 38, h: 92 }`, `{ id: 'exec', label: 'Execution', x: 58, y: 4, w: 40, h: 92 }`. Canvas `controls.partition = { label: 'Partition Scheduler A from the lock store (60 s)', severs: ['e-s1-lock'] }` (the leader keeps its links to the run ledger and queue: the dangerous real-world case). `controls.nodeFailure = true`. `controls.qps = { min: 1000, max: 200000, initial: 20000, step: 1000, unit: 'jobs' }` (the built-in slider is the **job count N**).

### 2.2 Edges

| id | from → to | async | label |
|---|---|---|---|
| `e-cfg-s1`, `e-cfg-s2`, `e-cfg-s3` | cfg → sX | no | active only into the current leader: `schedules` |
| `e-s1-lock`, `e-s2-lock`, `e-s3-lock` | sX → lock | no | `renew every {TTL/3} s` (leader) / `watch` (standby) |
| `e-s1-runs`, `e-s2-runs` | sX → runs | no | `{launches}/s` ; rose `dup {n}` / amber `fenced {n} rejected` |
| `e-s1-q`, `e-s2-q` | sX → queue | yes | `{a}/s peak` |
| `e-q-w` | queue → workers | yes | `{throughput}/s` |
| `e-w-db` | workers → db | no | `{dbQps} qps` |
| `e-w-ext` | workers → ext | no | `{sideEffects} dup side effects` when > 0 |

Node health: `s1` `degraded` while paused, `critical` when it resumes deposed and still launching (TTL mode), `down` when killed. `workers` degraded at ≥ 80% (built-in), `db` from `capacityQps` (`critical` above 100%). `runs` `critical` when duplicate launches were accepted. `lock` down → see 2.5 step 6.

### 2.3 Controls (always visible: 5)

| # | Control | Type | Range / options | Default |
|---|---|---|---|---|
| 1 | Scheduled jobs N | built-in `qps` slider (unit `jobs`) | 1,000 – 200,000 | 20,000 |
| 2 | Coordination | Segmented | `TTL lock (no fencing)` · `Lease + fenced run ledger` · `Consensus + launch intent` | Lease + fenced run ledger |
| 3 | Launch spread W | Slider, steps (s) | 0 (on the second), 60, 300, 900 | 300 |
| 4 | Catch-up after outage | Segmented | `Run every missed` · `Latest only` · `Skip missed` | Latest only |
| 5 | Idempotent side effects | Toggle | on / off | on |

### 2.4 Advanced drawer (`<details>`, collapsed; three sub-groups)

**Workload**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Aligned share h | Slider (%) | 10, 50, 80, 95 | 80 *(indicative)* | Burst size |
| Interval T | Segmented | `1 min` · `5 min` · `1 h` · `1 day` | 1 h | Steady rate, missed runs |
| Job duration D | Slider (s) | 5, 30, 120, 600 | 30 | Concurrency, drain |
| Downstream queries per running job q | Slider (/s) | 1, 5, 20 | 5 | DB load |

**Capacity & queue**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Worker slots S | Slider | 500, 2,000, 5,000, 20,000 | 2,000 | Concurrency, throughput |
| Downstream DB capacity C_db | Slider (qps) | 5,000, 20,000, 100,000 | 20,000 | DB utilisation, throughput |
| Queue backend | Segmented | `Broker (SQS/Kafka-like)` · `Postgres table + SKIP LOCKED` | Broker | Dispatch capacity |
| Oldest open transaction on the queue DB | Slider (min) | 0, 10, 60, 240 | 0 | Claim latency (Postgres only; `disabledText: 'n/a (broker)'`) |

**Faults & timing**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Lock / lease TTL | Slider (s) | 5, 15, 30, 60 | 15 | Takeover time, overlap |
| Leader pause at t = 0, P | Slider (s) | 0, 5, 20, 60, 300 | 0 | Zombie launches |
| Scheduler outage ending at t = 0, O | Slider | 0, 10 min, 1 h, 6 h, 24 h | 0 | Missed runs, catch-up |
| Launch RPC latency L | Slider (ms) | 50, 200, 1,000 | 200 | In-flight launches at a crash |

TTL is shown as `n/a (Raft election ≈ 1.2 s)` when Coordination = Consensus.

### 2.5 State rules and math (pure, deterministic, bounded)

`simulate = makeSimulate(params)` memoized on params. Every output passes through `finite()`.

**Constants (indicative)**
```
RD_BROKER     = 20000      // launches/s the scheduler + broker can enqueue
PG_POLLERS    = 20         // worker connections claiming from the Postgres table
CLAIM_BASE_MS = 2          // claim query on a clean table (PlanetScale baseline 1.3–3 ms)
DEAD_PER_X    = 7000       // +1× claim cost per 7,000 dead tuples (fit to Brandur / PlanetScale curves)
DEAD_CAP      = 10_000_000
ELECTION_S    = 1.2        // consensus mode failover, black box from M15 (ET 1 s)
PART_S        = 60         // partition duration
EPS           = 0.01       // jobs/s
CAP_S         = 86400      // label ">24 h (never catches up)"
SLOW_CAP      = 20         // max job slowdown factor shown
```

**Step 1: schedule shape**
```
bg      = (1 − h) · N / T                    // unaligned launches/s (steady background)
k       = O > 0 ? floor(O / T) : 0           // missed occurrences per job (outage ends at t = 0)
catchup = { all: N·k, latest: N·min(k, 1), skip: 0 }[policy]
skipped = { all: 0, latest: N·max(k − 1, 0), skip: N·k }[policy]
B       = h·N + catchup                       // launches due in the boundary burst
```
(Catch-up launches inherit the launch spread W: a scheduler that jitters on-time runs jitters catch-up runs the same way. The event says that with W = 0 the unaligned 1 − h of jobs become aligned at recovery.)

**Step 2: dispatch capacity**
```
if backend == broker: Rd = RD_BROKER; claimMs = null
else:
  dead    = min(DEAD_CAP, txnAgeMin > 0 ? (N / T) · txnAgeMin·60 + B : 0)
  claimMs = CLAIM_BASE_MS · (1 + dead / DEAD_PER_X)
  Rd      = PG_POLLERS · 1000 / claimMs       // ≥ 6.9/s at DEAD_CAP
```

**Step 3: burst, concurrency, downstream**
```
Weff     = max(W, 1)                          // W = 0 means "within the first second"
burstDur = max(Weff, B / Rd)                  // s; dispatch can stretch the burst
aB       = B / burstDur                       // burst launches/s
a        = aB + bg                            // peak launch rate
conc     = aB · min(D, burstDur) + bg · D     // concurrent jobs demanded (Little's law)
running  = min(S, conc);  queuedPeak = max(0, conc − S)
dbQps    = running · q;   rhoDb = dbQps / C_db
slow     = min(SLOW_CAP, max(1, rhoDb))       // processor-sharing slowdown of every job
thr      = min(Rd, S / D, C_db / (q · D))     // jobs/s the system can complete
```

**Step 4: drain (how late the burst finishes)**
```
net = thr − bg
if net ≤ EPS: drain = CAP_S (label ">24 h (never catches up)")
else:
  drain = max(burstDur, B / net)
  repeat up to 5 times:                       // later boundaries add h·N each period
    extra = h·N · floor(drain / T)
    drain = max(burstDur, (B + extra) / net)
  drain = min(drain, CAP_S)
lateRuns = drain > T ? h·N · floor(drain / T) : 0     // next periods' on-time runs that start late
steadyUtil = N · D / (T · S)                           // ≥ 1 → workers saturated even with no burst
```

**Step 5: leader faults at t = 0** (`dueIn(t0, t1)` = launches due in `[t0, t1]` = `aB · overlap([t0,t1],[0,burstDur]) + bg · (t1 − t0)`)
```
takeover = mode == consensus ? ELECTION_S : TTL + TTL/3     // lock expiry + standby poll
renew    = mode == consensus ? 0 : TTL/3

Kill s1 (canvas):
  inFlight = min(B, a · L/1000)                              // launch RPCs sent, not yet recorded
  ttl / fenced : dupLaunches = 0.5 · inFlight  (half had reached the queue; the new leader can't tell)
  consensus    : dupLaunches = 0               (intent recorded first; deterministic run key looked up)
  lateBy       = takeover                       (launches due in [0, takeover] start late, none missed)

Pause P (Advanced), no kill:
  if P ≤ takeover: no failover; every launch in [0, P] is late by ≤ P; dup 0
  else:
    attempts = dueIn(0, P + renew)                           // old leader's stale due list + launches until its next renew fails
    ttl       : dupLaunches = attempts;  fencedRejected = 0
    fenced    : dupLaunches = 0;         fencedRejected = attempts
    consensus : dupLaunches = 0;         fencedRejected = 0   (old leader can't append intent; it learns the new term)

Partition s1 | lock for PART_S (canvas toggle):
  ttl       : leader's launch loop never checks renewal results; standby acquires at takeover
              dupLaunches = dueIn(takeover, PART_S)
  fenced    : fencedRejected = dueIn(takeover, PART_S); dup 0
  consensus : s1 loses quorum contact and stops at ELECTION_S; dup 0

Kill lock (canvas):
  ttl / fenced : leader can't renew; it stops launching at TTL (fenced) or keeps launching unaware (ttl; safe only
                 because no standby can acquire either). No new leader until the lock returns.
  consensus    : the group has no quorum: no launches.
  Metric: "Launches halted after {TTL or 0} s"; burst metrics are computed as if O covered the remaining horizon
          is NOT modelled: the event says recovery then follows the catch-up policy.

dupSideEffects = idempotent ? 0 : dupLaunches
extraExecutions = dupLaunches                                 // load still happens even when idempotent
```

**Bounds at slider extremes.** `N = 200,000`, `T = 1 min`, `O = 24 h`, `Run every missed`: `k = 1,440`, `B = 288.16 M`; `drain = CAP_S` → label `>24 h (never catches up)`; counts display with `M` suffix. `W = 0` → `Weff = 1`, no division by zero. `D = 600`, `S = 500`, `T = 1 min`, `N = 200,000`: `steadyUtil = 4,000` → `net < 0` → saturated label, event "steady demand exceeds workers before any burst". Postgres at `DEAD_CAP` → `claimMs ≈ 2,859 ms`, `Rd ≈ 7/s`. `rhoDb` up to `20,000 · 20 / 5,000 = 80` → `slow` capped at 20 (label `≥20× slower`). All divisions have floors (`Weff ≥ 1`, `Rd ≥ 6.9`, `net > EPS`, `T ≥ 60`, `D ≥ 5`).

### 2.6 Metrics row (`CanvasMetric[]`, ≤ 8)

| Label | Value | Tone |
|---|---|---|
| Launch peak | `{a}/s for {burstDur} s` | ok `< Rd/2`, warn `< Rd`, bad dispatch-bound |
| Workers | `{running}/{S} · {queuedPeak} queued` | ok `< 80%`, warn `< 100%`, bad queued > 0 |
| Downstream DB | `{rhoDb}% · {dbQps} qps · jobs {slow}× slower` | ok `< 70%`, warn `< 100%`, bad ≥ 100% |
| Burst drains in | `{drain}` (`+{lateRuns} later runs late`) | ok `≤ W + D`, warn `≤ T/4`, bad `> T/4` or saturated |
| Duplicate launches | `{dupLaunches} · {dupSideEffects} duplicate side effects` | ok 0, warn dup > 0 but idempotent, bad side effects > 0 |
| Fenced / skipped | `{fencedRejected} rejected · {skipped} runs skipped` | ok both 0, warn skipped > 0 |
| Failover gap | `{takeover} s` (or `none`) | ok `< 5`, warn `< 30`, bad |
| Claim latency | `{claimMs} ms · {Rd}/s` (Postgres) / `broker · {Rd}/s` | ok `< 5 ms`, warn `< 30`, bad |

Tooltips: `conc = launch rate × min(D, burst) (Little's law)`, `W ≥ h·N·D·q / C_db keeps the DB under capacity`, `thr = min(dispatch, S/D, C_db/(q·D))`, `dup = launches due in [0, P + TTL/3] (TTL lock)`, `claim ≈ 2 ms × (1 + dead tuples / 7,000) (indicative)`.

### 2.7 `renderPanel`
**Timeline chart** (Recharts, x = 0 … `min(max(2·drain, 600), 14,400)` s, 120 buckets): series `launches/s` (arrivals), `started/s`, `queued` (right axis), `DB utilisation %` (line, rose above 100%). Built from a deterministic fluid recursion in 1 s steps: `arrivals(t) = aB·[t < burstDur] + bg + h·N·[t mod T == 0, t > 0]`, `started(t) = min(arrivals + queued, thr)`, `queued' = queued + arrivals − started`. The drain metric uses the closed form; the chart agrees within one bucket (stated in a caption). Under the chart, a **launch ledger strip** (plain JSX) shows counts as chips: `on-time`, `late`, `skipped`, `duplicate`, `fenced`. All values through `finite()`; no animation under `prefers-reduced-motion`.

### 2.8 Events (each failure explains why)
Emit exactly the ones that apply:
- Herd: `{h·N} jobs are due at 14:00:00 and launch within {Weff} s. With {S} worker slots, {running} run at once and send {dbQps} qps to a database sized for {C_db}: every job runs {slow}× slower. A {Wmin} s spread (W ≥ h·N·D·q / C_db) keeps the DB under capacity.`
- Workers moved the bottleneck: `More workers didn't help: throughput is capped by the database at C_db/(q·D) = {x} jobs/s, not by worker slots ({S/D}/s).`
- Backlog: `{queuedPeak} runs wait for a worker; the burst finishes after {drain}. Jobs at the back start ≈ {drain − D} s late.`
- Overrun: `The backlog outlives the period ({T}): the next {floor(drain/T)} boundaries' on-time runs ({lateRuns}) queue behind catch-up work.`
- Catch-up all: `The scheduler was down {O}: {k} missed occurrences per job × {N} jobs = {catchup} runs launched at recovery, on top of the normal {h·N}. Most produce reports for periods that are already over.`
- Catch-up latest: `Latest-only launches one run per job ({N}) and skips {skipped}. The {(1−h)·N} jobs normally spread across the hour are now aligned at recovery{W == 0 ? ' within one second' : ''}.`
- Catch-up skip: `{skipped} runs skipped. Jobs whose every period matters (billing, ledgers) need a backfill path, not silence.`
- K8s cap note (when `k > 100`): `Kubernetes CronJob would start only the most recent run here (more than 100 missed); Temporal's default catch-up window is 1 year, so it would run them all.`
- Leader killed: `Scheduler A died with {inFlight} launches in flight. {mode-specific}:` ttl/fenced `the launch record is written after the enqueue, so Scheduler B can't tell which reached the queue and relaunches them: ≈{dup} duplicates (fail-closed alternative: skip them, {dup} missed).` consensus `intent "job@14:00" was committed before each enqueue; B looks up the deterministic run key and launches only the missing ones: 0 duplicates, 0 missed.`
- Pause short: `Scheduler A paused {P} s, less than the takeover time ({takeover} s): no failover, {dueIn(0,P)} launches are {P} s late.`
- Zombie launches (ttl): `Scheduler A paused {P} s; its {TTL} s lock expired and B took over at {takeover} s. A resumed with its due list and launched {dup} runs B had already launched, until its next renewal ({renew} s later) failed.`
- Fenced: `A's {attempts} launch records carried term {t}; the run ledger had seen term {t+1} from B and rejected them. Fencing works here only because the run ledger is the launch: a job that A had already sent to an external API is not covered.`
- Partition (ttl): `A can't reach the lock store but still reaches the queue. Its renew thread logs errors; its launch loop doesn't check them. From {takeover} s both A and B launch: {dup} duplicates in {PART_S} s.`
- Idempotent: `{dup} duplicate runs executed (extra load) but the side effects are keyed by (job_id, scheduled_time): the external API accepted each once.` / not idempotent: `{dup} customers got a second invoice/email/webhook.`
- Postgres claim: `The oldest open transaction is {txnAge} min old, so ≈{dead} dead job rows can't be vacuumed. Each claim walks past them: {claimMs} ms instead of 2 ms, capping dispatch at {Rd} jobs/s. SKIP LOCKED doesn't help: the dead rows are invisible, not locked.`
- Saturated steady state: `Even without a burst, {N} jobs × {D} s every {T} need {steadyUtil}× the worker slots: the backlog never drains.`
- Lock down: `The lock store is down: no standby can become leader. {ttl: 'Scheduler A keeps launching without a valid lock (safe only by luck)' | fenced: 'Scheduler A stops at TTL' | consensus: 'the scheduler group has no quorum'}. When it returns, the catch-up policy decides what happens to the runs missed meanwhile.`

### 2.9 Failure presets (buttons above the canvas; each sets canvas state + params, resets all else to defaults)

Default baseline *(computed with 2.5, indicative)*: N 20,000 · h 80% · T 1 h · D 30 s · q 5 · S 2,000 · C_db 20,000 · W 300 s → burst 16,000 over 300 s, 53/s; 1,633 concurrent; DB 41%; drains in 300 s; 0 duplicates.

| Preset (name) | Real incident / trap | Settings | What the user sees *(computed, indicative)* |
|---|---|---|---|
| **Midnight herd, autoscaled workers** | SRE Ch 24 thundering herd at 00:00; "scale workers so every job starts on time" | W 0 · S 20,000 · rest default | 16,000 launches in 1 s; 16,033 running; DB **80,167 qps = 401%**, every job ≈ 4× slower; throughput DB-bound at 133 jobs/s; drains in ≈ 121 s with the DB saturated throughout. W 300 → 1,633 running, DB 41%. W 60 → DB 201%. `W ≥ 0.8·20,000·30·5/20,000 = 120 s` is the minimum spread. |
| **Paused leader on a TTL lock** | Process pause past lock TTL (the M15 mechanism, counted here as double-launched runs) | Coordination `TTL lock` · TTL 15 s · P 60 s · idempotent **off** · rest default | Takeover at 20 s; A resumes and launches everything due in [0, 65 s]: **≈ 3,540 duplicate launches and 3,540 duplicate side effects** (second invoices). Idempotent on → 3,540 extra executions, 0 duplicate side effects. `Lease + fenced` → 0 duplicates, 3,540 rejected. `Consensus` → 0. P = 5 s → no failover, launches 5 s late. |
| **24 h outage, run every missed occurrence** | Airflow `catchup=True` / Temporal default 1-year catch-up window after a scheduler outage | O 24 h · catch-up `Run every missed` · rest default | k = 24 → **496,000 runs at recovery**; 2,000 running, 47,633 queued; drains in **≈ 8,054 s (2.2 h)** and the next 2 boundaries' 32,000 on-time runs start late. `Latest only` → 36,000 runs, drains in ≈ 549 s, **460,000 skipped**. `Skip` → 300 s, 480,000 skipped. K8s note: CronJob would start only the latest. |
| **Postgres job table vs a 1-hour analytics transaction** | Brandur "Postgres Job Queues & Failure By MVCC" (2015) | N 200,000 · queue `Postgres` · oldest txn 60 min · S 20,000 · C_db 100,000 · rest default | ≈ 360,000 dead rows → claim **≈ 105 ms (52×)** → dispatch ≈ 191 jobs/s; burst stretched to ≈ 839 s; drains in **≈ 891 s (15 min) vs 300 s** with no long transaction. 240 min → claim ≈ 276 ms, dispatch ≈ 72/s (barely above the 55.6/s steady rate), drain ≈ 2,610 s (44 min). Broker → 300 s. |

(Reachable without a preset: **kill Scheduler A during the herd** (W 0): ≈ 3,200 launches in flight → ≈ 1,600 duplicates with TTL/fenced, 0 with launch intent; **partition A from the lock store** with a TTL lock: ≈ 2,180 duplicates in 60 s.)

Reset (built-in) calls `onReset` to restore defaults. Presets show a one-line caption under the buttons.

---

## 3. Cloud & Open-Source Deep Comparison (`<TradeoffMatrix />`)

`category` values: `Managed scheduler`, `Workflow orchestrator`, `Cluster / library scheduler`, `DB-backed job queue`. Providers: `aws`, `azure`, `gcp`, `oss`. Facts marked *(verified Dec 2026)* were read in this session; everything else is *(unverified)*. No prices in cells.

Different axis from earlier matrices: M15 matrixed lease/fencing primitives (etcd, ZooKeeper, Blob lease, DynamoDB lock client); M06 matrixed Cloud Tasks/Pub/Sub as delivery lanes. Here every row is a **scheduler**, compared on launch guarantee, overlap control, missed-run behaviour, herd spreading and retries.

### 3.1 Criteria

| key | label | kind | unit | higherIsBetter | description |
|---|---|---|---|---|---|
| `launch` | Launch guarantee | text | | | What the product promises per scheduled occurrence |
| `overlap` | Overlap control | text | | | What happens when the previous run is still running |
| `missed` | Missed runs / catch-up | text | | | Behaviour after downtime or a late trigger |
| `spread` | Herd spreading | text | | | Built-in jitter / flexible window |
| `retry` | Retries on failure | text | | | Built-in retry of a failed run |
| `safety` | Duplicate safety | rating | | true | 5 = product dedupes runs for you; 1 = duplicates are routine |
| `ops` | Ease of running | rating | | true | 5 = nothing to run |

### 3.2 Options (values; `notes` in 3.3)

| id | name | provider | category | launch | overlap | missed | spread | retry | safety | ops |
|---|---|---|---|---|---|---|---|---|---|---|
| `eb-sched` | EventBridge Scheduler | aws | Managed scheduler | At-least-once delivery to the target *(verified)* | None built in; target must guard | Not documented as catch-up; retries until max event age *(unverified)* | Flexible time window (e.g. 15 min) *(verified)* | Configurable retries + DLQ *(verified retries; DLQ unverified)* | 2 | 5 |
| `func-timer` | Azure Functions timer trigger | azure | Managed scheduler | One instance across scale-out via a storage lock *(verified)* | Won't trigger again while an invocation is outstanding *(verified)* | `IsPastDue` on a late/missed occurrence; `UseMonitor` persists occurrences *(verified)* | None | **No retry**: waits for the next occurrence *(verified)* | 3 | 5 |
| `cloud-sched` | Cloud Scheduler | gcp | Managed scheduler | At-least-once; may run more than once per occurrence *(verified)* | None built in | Not documented as catch-up *(unverified)* | None *(unverified)* | Exponential backoff per retry policy *(verified)* | 2 | 5 |
| `composer` | Cloud Composer / MWAA (managed Airflow) | gcp | Workflow orchestrator | One DAG run per interval, scheduler HA *(unverified)* | `max_active_runs` per DAG *(unverified)* | `catchup` per DAG; Airflow 3 default off *(verified, Airflow docs)* | None built in | Task-level retries *(unverified)* | 3 | 3 |
| `airflow` | Apache Airflow | oss | Workflow orchestrator | DAG run per data interval *(verified)* | `max_active_runs` *(unverified semantics)* | `catchup=True` runs every missed interval; backfill command *(verified)* | None | Task retries + retry delay *(unverified)* | 3 | 2 |
| `temporal` | Temporal Schedules | oss | Workflow orchestrator | Actions "should generally start within 1 second" *(verified)*; workflow-id dedup *(unverified)* | Skip (default), BufferOne, BufferAll, CancelOther, TerminateOther, AllowAll *(verified)* | Catch-up window default 1 year; backfill API *(verified)* | Jitter option *(verified)* | Workflow/activity retry policies *(unverified)* | 4 | 3 |
| `k8s-cron` | Kubernetes CronJob | oss | Cluster / library scheduler | "Approximately once": two or zero Jobs possible; Jobs should be idempotent *(verified)* | `concurrencyPolicy` Allow (default) / Forbid / Replace *(verified)* | `startingDeadlineSeconds`; > 100 missed → only most recent *(verified)* | None | Job `backoffLimit` *(unverified)* | 2 | 3 |
| `quartz` | Quartz (clustered JDBC store) | oss | Cluster / library scheduler | Row-locked trigger acquisition across nodes *(unverified)* | `@DisallowConcurrentExecution` *(unverified)* | Misfire instructions per trigger *(unverified)* | None | Manual *(unverified)* | 3 | 3 |
| `pg-queue` | Postgres job table (River, Solid Queue, Que, pg-boss) | oss | DB-backed job queue | Transactional enqueue with your data; claim via `FOR UPDATE SKIP LOCKED` *(unverified per library)* | Unique jobs / keys *(unverified per library)* | Periodic-job plugins; none by default *(unverified)* | None built in | Library retries with backoff *(unverified)* | 4 | 4 |
| `celery-beat` | Celery beat + broker | oss | Cluster / library scheduler | One beat process emits tasks; two beats double-schedule *(unverified)* | None built in | None: missed ticks while beat is down are lost *(unverified)* | None | Task `autoretry_for` *(unverified)* | 1 | 3 |
| `google-cron` | Google distributed cron (reference design) | gcp | Cluster / library scheduler | Paxos-recorded launch start and end; prefers skip over double launch *(verified, SRE Ch 24)* | Per-job | New leader looks up deterministically named launches *(verified)* | `?` field hashes the start time over a range *(verified)* | Delegated to the datacenter scheduler | 5 | 1 |

(`google-cron` is Google-internal: footnote says it is the reference design, `ops = 1` meaning "not available to you".)

### 3.3 Notes (expandable per row; render all)

- **EventBridge Scheduler:** Schedules millions of tasks against 270+ services and 6,000+ API operations; cron, rate and one-time schedules; at-least-once delivery, configurable retries, flexible time windows that "disperse your target invocations" *(verified Dec 2026)*. Max window length (believed 1–1,440 min), default retry count and max event age (believed 185 attempts / 24 h) *(unverified)*. Because delivery is at-least-once with retries, the target must dedupe on the schedule name + scheduled time.
- **Azure Functions timer trigger:** A storage (blob) lock keeps one timer instance across a scaled-out app, and two apps sharing a host ID and storage account silently share that lock, so only one of their timers runs *(verified)*. No retry after failure; `runOnStartup` fires on every scale-out and restart and "should rarely if ever be set to true" *(verified)*. `UseMonitor` defaults to true for schedules ≥ 1 min *(verified)*. Time zone via `WEBSITE_TIME_ZONE`, not supported on Linux Consumption/Flex *(verified)*.
- **Cloud Scheduler:** "it is possible for a job to run multiple times in association with a single instance of the schedule", so targets should be idempotent; retries with exponential backoff when the handler doesn't acknowledge *(verified)*. Quotas (jobs per project, minimum interval of 1 min) *(unverified)*.
- **Cloud Composer / MWAA:** Managed Airflow; inherits Airflow's catch-up and backfill semantics; scheduler HA and DB sizing are your capacity problem (a 6 h outage with catch-up on becomes a warehouse herd) *(unverified product details)*.
- **Apache Airflow:** With `catchup=True` the scheduler "will kick off a Dag Run for any scheduled run time that has not been run since the last run"; Airflow 3 sets `scheduler.catchup_by_default=False`; backfill re-runs a DAG over a date range with its own max-active-runs *(verified)*. Scheduler HA uses row locks in the metadata DB (`SKIP LOCKED`) *(unverified)*.
- **Temporal Schedules:** Overlap policy default `Skip`; catch-up window default one year ("Actions will be taken unless over one year late"); jitter adds a random offset up to a maximum, capped by the time to the next action; pause-on-failure; backfill runs past actions now *(verified)*. Starting a workflow with a fixed workflow id per scheduled time dedupes launches *(unverified detail)*.
- **Kubernetes CronJob:** Creates a Job "approximately once per execution time… two Jobs might be created, or no Job might be created… the Jobs that you define should be idempotent" *(verified)*. `concurrencyPolicy` defaults to `Allow`; `startingDeadlineSeconds` skips runs later than the deadline; more than 100 missed schedules → a `TooManyMissedTimes` warning and only the most recent runs; set `.spec.timeZone`, `CRON_TZ` in the schedule is rejected *(verified)*.
- **Quartz:** Clustered mode coordinates nodes through row locks in the job store; misfire instructions (`fire now`, `do nothing`, …) are Quartz's catch-up policy per trigger; Airbnb's Dynein post reports moving away from a general scheduler for a DynamoDB-based one *(Quartz details unverified; Dynein verified via InfoQ)*.
- **Postgres job table:** Enqueue in the same transaction as the business write (no outbox needed); claim with `FOR UPDATE SKIP LOCKED`. The weak point is MVCC: dead job rows pile up while any transaction older than them is open, and claim time rises with them (Brandur 2015: ~15× lock time, queue runaway; PlanetScale 2026: SKIP LOCKED + batching degrade the same way) *(verified)*. Keep long analytics off the queue database or cap them.
- **Celery beat:** A single scheduler process with no leader election; running two beats (e.g. one per replica) doubles every periodic task, and ticks missed while beat is down aren't caught up *(unverified, from memory)*.
- **Google distributed cron:** "We synchronously inform a quorum of replicas of the beginning and end of each scheduled launch"; state = local logs (acceptable to lose) + snapshots backed up to a distributed filesystem ("our most critical state"); `?` spreads start times by hashing the job config over a range; job names include the scheduled launch time to avoid double launches during slow failovers *(verified, SRE Ch 24)*.

Footnote: `Indicative; verify against current vendor docs. "Verified Dec 2026" means read from vendor documentation or a cited reading on the build date; unmarked or (unverified) cells need a check. Ratings are relative within this table. Google distributed cron is an internal reference design, not a product.`

---

## 4. AI-Systems Angle (concise; render in the Cloud & AI tab)

- **Nightly eval and embedding refresh jobs are a GPU herd.** Teams schedule eval suites, re-embedding and index rebuilds at 00:00 UTC; a shared GPU pool or a provider's per-minute token quota then sees every team at once. Spread with a stable hash offset per job and give exact-time jobs their own budget, exactly as in the herd preset (quota mechanics are M24, not re-derived).
- **Catch-up policy for model pipelines.** If the scheduler was down for a day, re-running 24 hourly feature-materialization jobs is usually right (each period's features matter, run idempotently and paced); re-running 24 hourly "retrain if drift" jobs is wrong (latest only). Write the policy per DAG, not per platform.
- **Batch inference and long jobs overlap their own schedule.** A batch-scoring job that usually takes 40 min but takes 90 min on a slow day overlaps the next hourly run; use a scheduler-level overlap policy (`Skip`/`BufferOne`, `concurrencyPolicy: Forbid`) or an execution table, not a host-local lock.
- **Scheduled agents are side-effecting jobs.** "Every morning, summarise and email each account owner" run by an LLM agent: the scheduler is at-least-once and the agent call is slow and retried, so key the outbound email/ticket by `(job, scheduled_time, recipient)`; a duplicate model call costs tokens, a duplicate email costs trust.
- **Training checkpoint and data-retention crons** (delete checkpoints older than N, compact logs) are the jobs where a double launch is harmless and a skipped launch slowly fills disks: choose at-least-once and alert on "last successful run older than 2× interval".

---

## 5. Flawed Design Doc Exercise

### 5.1 The RFC (≈300 words; render with `DesignDocCritique`, `storageKey: 'mastery-16-job-scheduler-rfc'`)

```ts
doc: {
  title: 'RFC-611: Tenant Job Scheduler (replacing the cron box)',
  author: 'Daniel Okafor, Billing Platform',
  status: 'In review',
  date: '2026-12-05',
  reviewers: ['Platform Reliability', 'Data Platform', 'Billing'],
  sections: [
    { heading: 'Context', blocks: [{ type: 'p', content: [
      'Today about 60 job types run from crontab on one VM, for roughly 30,000 tenants. ',
      'When that VM is down nothing runs, and nobody notices until invoices are missing. ',
      'We will run three scheduler replicas with leader election on an etcd lease and a pool of stateless workers.'
    ]}]},
    { heading: 'Launching runs', blocks: [{ type: 'p', content: [
      'Every ten seconds the leader selects due schedules from the `schedules` table. ',
      { text: 'For each one it publishes a run message with a fresh UUID to the queue and, once the publish is acknowledged, updates `last_run_at` for that schedule. ', flawId: 'launch-recorded-after-enqueue' },
      'Workers consume run messages and call the job handler with the tenant id.'
    ]}]},
    { heading: 'Capacity', blocks: [{ type: 'p', content: [
      'Most tenant jobs are hourly and almost all of them are written as `0 * * * *`. ',
      { text: 'Workers autoscale on queue depth with a ceiling of 5,000 so that every hourly job starts within 15 seconds of the hour, which is our timeliness goal. ', flawId: 'herd-autoscale-start-on-time' },
      'Jobs read and write the shared tenant Postgres cluster.'
    ]}]},
    { heading: 'Outages and recovery', blocks: [{ type: 'p', content: [
      'The scheduler must never lose a run, because some jobs produce billing records. ',
      { text: 'After any outage the leader launches every occurrence between `last_run_at` and now for each schedule, so all missed runs are executed as soon as we recover. ', flawId: 'catch-up-run-all' },
      'Recovery progress is shown on the operations dashboard.'
    ]}]},
    { heading: 'Migration', blocks: [{ type: 'p', content: [
      'Job scripts move to the worker image unchanged so teams do not need to rewrite anything. ',
      { text: 'Scripts that must not overlap with their previous run keep the `flock /var/lock/<job>` wrapper they use on the cron box today. ', flawId: 'host-local-flock-overlap' },
      'We will migrate ten job types per week.'
    ]}]}
  ]
}
```
(Word count ≈ 300. Plain segments are kept similar in length to the flaw segments so no sentence stands out.)

### 5.2 Flaws and Staff-level review comments

| id | severity | category | location | Flaw |
|---|---|---|---|---|
| `launch-recorded-after-enqueue` | critical | Launch semantics | Launching runs, sentence 2 | Launch recorded after the enqueue with a random per-message UUID: a leader that dies (or pauses and is replaced) between publish and `last_run_at` update causes a re-launch, and nothing downstream can recognise the duplicate |
| `herd-autoscale-start-on-time` | major | Thundering herd | Capacity, sentence 2 | Aligned `0 * * * *` jobs plus workers autoscaled to start all within 15 s: the herd moves to the shared tenant Postgres |
| `catch-up-run-all` | major | Catch-up policy | Outages and recovery, sentence 2 | Unbounded "run every missed occurrence" for every job type, unpaced: an outage becomes an N× herd, and non-billing jobs run for stale periods |
| `host-local-flock-overlap` | major | Overlap control | Migration, sentence 2 | `flock` on a local path only serialises runs on one host; on a worker fleet two runs of the same job overlap |

**Comments (Staff reviewer; `fix` is the collapsible "Suggested fix"):**

1. **`launch-recorded-after-enqueue`:** "Publish-then-record has a window where the run is in the queue but `last_run_at` still says it isn't. If the leader crashes there, or pauses past its etcd lease and a new leader takes over, the new leader selects the same schedule and publishes again. Because each publish gets a fresh UUID, the two messages look unrelated to workers and to the billing tables, so a tenant can be invoiced twice for the same hour. Reversing the order just converts duplicates into lost runs. The etcd lease doesn't help: it decides who should launch, not whether a launch already happened." **Fix:** "Make the launch identity deterministic: `run_id = hash(schedule_id, scheduled_time)`. Insert the run row (intent) with that key under a unique constraint and the leader's lease term *before* publishing, in one transaction with the `last_run_at` update; publish from that row (outbox-style) and mark it published. A new leader re-publishes unpublished rows; workers and billing writes dedupe on `run_id`. For jobs that must never repeat, choose fail-closed: on an uncertain launch, skip and page."
2. **`herd-autoscale-start-on-time`:** "With ~30,000 tenants and nearly all hourly jobs at :00, the 15-second goal means up to 5,000 jobs hitting the shared tenant Postgres within seconds of every hour. If each holds a few connections and runs a handful of queries per second, the database sees a 12× step every hour, its p99 rises for user traffic too, and jobs run longer, which keeps the workers busy into the next minute. Autoscaling workers makes the herd *more* synchronous, not less." **Fix:** "Drop the 15 s goal for most jobs. Assign each schedule a stable offset `hash(schedule_id) mod W` with W sized from DB capacity (`W ≥ aligned jobs × duration × queries/s ÷ spare qps`), keep an `exact` class with a small separate budget, cap worker concurrency per downstream (a semaphore per database), and alert on downstream utilisation at the boundary, not only on queue depth."
3. **`catch-up-run-all`:** "'Every occurrence between `last_run_at` and now' is right for some billing jobs and wrong for most others. After a 9-hour outage this launches 9 × 30,000 tenant runs at once, on top of the current hour's, so the recovery itself is the biggest herd of the year, and healthy jobs queue behind it for hours. Most of those runs (cache refreshes, digests, syncs) produce work for periods that are already over, and some (reminder emails) are actively harmful when late." **Fix:** "Make catch-up a per-job-type field: `all` (billing, ledgers: each period's run is required and idempotent), `latest` (syncs, refreshes), `skip` with a deadline (notifications). Run catch-up on a separate, rate-limited lane with its own concurrency cap below the downstream spare capacity, oldest period first, and surface a 'periods outstanding' metric. Never let catch-up starve on-time runs."
4. **`host-local-flock-overlap`:** "On the cron box, `flock /var/lock/<job>` worked because there was one host. On a worker pool, run N on worker A and run N+1 on worker B take two different locks on two different disks, so a script that runs longer than its interval overlaps itself, exactly the case the lock was there for. It also gives no visibility: nothing tells you a run was skipped or doubled." **Fix:** "Move overlap control into the scheduler: a per-job policy (`skip`, `buffer one`, `allow`) enforced against an executions table (`job_id`, `run_id`, `state`, `heartbeat_at`), checked before a run starts and updated by heartbeats, with a staleness timeout longer than the heartbeat loss detection. If a job must be mutually exclusive with *all* writers, carry the lease term/fencing token into the job's writes (M15)."

(Flaw numbers are indicative; recompute them in the review text if RFC inputs change.)

---

## 6. Interview Drills & Back-of-the-Envelope Calculator

### 6.1 Estimation exercise (`kind: 'estimate'`, id `mastery-16-job-scheduler-herd-sizing`, difficulty `core`)

**Prompt:** "A SaaS runs one hourly job per tenant for 50,000 tenants. 90% are scheduled at minute 0. Each job runs 40 s and issues 3 queries/s to a shared database that can spare 15,000 queries/s for jobs. Ignore the unaligned 10% unless asked."

**Givens:** N = 50,000 · h = 90% · D = 40 s · q = 3 queries/s · spare DB capacity 15,000 qps · outage of 3 h before recovery at :00.

| Input id | Label | Unit | Answer | Tolerance | Hint |
|---|---|---|---|---|---|
| `aligned` | Jobs due at :00 | jobs | 45,000 | 1.1 | `h × N`. |
| `dbAligned` | DB load if all aligned jobs start within 10 s | queries/s | 135,000 | 1.25 | 10 s < 40 s, so all 45,000 overlap: `45,000 × 3`. |
| `maxConc` | Max concurrent jobs the DB can sustain | jobs | 5,000 | 1.2 | `15,000 ÷ 3`. |
| `minWindow` | Minimum launch spread W | s | 360 | 1.25 | Concurrency ≈ `(45,000 / W) × 40 ≤ 5,000`. |
| `catchupRuns` | Runs launched at recovery with "run every missed" | runs | 195,000 | 1.15 | 3 missed hours × N, plus this hour's aligned jobs. |
| `drainMin` | Minutes to drain them at the DB limit (ignore new arrivals) | min | 26 | 1.3 | Throughput = 5,000 / 40 = 125 jobs/s. |

**Solution (step-by-step check):**
1. Aligned: `0.9 × 50,000 = 45,000`.
2. If they all start within 10 s, none has finished (D = 40 s), so `45,000 × 3 = 135,000 qps`: 9× the spare capacity.
3. Sustainable concurrency: `15,000 / 3 = 5,000` jobs.
4. Little's law: launch rate `45,000 / W` times duration 40 s ≤ 5,000 → `W ≥ 45,000 × 40 / 5,000 = 360 s` (6 min). Use a stable hash offset per tenant over at least 6 min (10 min for headroom).
5. Catch-up all: `3 × 50,000 + 45,000 = 195,000` runs.
6. Throughput at the DB limit: `5,000 / 40 = 125 jobs/s` → `195,000 / 125 = 1,560 s ≈ 26 min`. With the unaligned 10% still arriving (≈ 1.4/s), ≈ 26.3 min. Latest-only: `50,000 + 45,000 = 95,000` → ≈ 12.7 min, with 100,000 runs skipped.
7. Sanity (not graded): with workers autoscaled to 45,000 and no DB cap, the DB would see 135,000 qps and every job would run ~9× slower: the workers finish no sooner.

### 6.2 Defend exercises (`kind: 'defend'`; ids prefixed `mastery-16-job-scheduler-`; `minWords` 80)

**D1: `exactly-once-billing` (difficulty `core`), "Make the hourly billing job run exactly once."** Prompt: "Finance found 0.02% of tenants were billed twice for one hour last quarter, and 0.01% were never billed for one hour. The VP asks for exactly-once scheduling. What do you change?" Rubric:
- *Name the impossibility:* "Exactly-once *launch* can't be guaranteed across a crash between the side effect and its record; aim for exactly-once *effect*" / mid: "use a distributed lock" / red flag: "Kafka exactly-once solves it".
- *Deterministic run identity:* "`run_id = (job, tenant, period)`; intent row with a unique constraint written before launch; billing rows keyed by period".
- *Duplicates vs misses are both bugs:* "Double billing = duplicate launch without idempotent effect; missing = record-before-launch or skip-on-failover; reconcile with a periodic completeness check (every tenant × period has exactly one invoice)".
- *Fencing for zombies:* "Launch records carry the lease term; the run ledger rejects older terms".
- *Operations:* "Alert on runs in `launched` without completion; daily reconciliation report".
Model answer: switch to deterministic run keys and record intent before launch (Google's pattern), make invoices unique per `(tenant, period)`, and add a reconciliation job that finds missing and duplicate periods; the scheduler stays at-least-once.

**D2: `outage-recovery` (difficulty `staff`), "The scheduler was down for 9 hours."** Prompt: "A bad config push stopped your scheduler from 22:00 to 07:00. It runs 400 job types (billing, search index refresh, email digests, data exports to customers, cache warmers) for 30,000 tenants. It's back now. What runs, in what order, how fast, and what do you change so the next outage is boring?" Rubric:
- *Classify:* "Per type: run every period (billing, exports customers depend on), latest only (refresh, cache warm), skip with deadline (digests/reminders)" / mid: "run everything" / red flag: "skip everything to protect the DB".
- *Pace:* "Separate catch-up lane with a concurrency cap from downstream spare capacity; oldest-first; on-time jobs keep priority".
- *Numbers:* "Estimate catch-up runs and drain time from throughput = min(workers/D, spare qps/(q·D))".
- *Communication:* "Customer-visible exports flagged late; finance told which periods are pending".
- *Prevention:* "Catch-up policy as a required field; staged config rollout for the scheduler; alert on 'no launches in 2 min' (dead-man's switch)".
Model answer: billing and exports catch up per period on a capped lane; refreshes run latest-only; digests skip; drain estimate drives the cap; future: per-type policy field, canaried config, launch heartbeat alert.

**D3: `build-vs-buy` (difficulty `staff`), "Postgres, EventBridge Scheduler or Temporal?"** Prompt: "A 40-engineer SaaS on AWS needs 2 million per-tenant schedules (reminders, report deliveries, trial expirations), each firing one to 24 times a day, plus ~50 internal maintenance crons. Today it's a Rails app on RDS Postgres. Choose and defend." Rubric:
- *Scale fit:* "2M schedules × up to 24/day ≈ up to 48M launches/day ≈ 550/s average, with alignment peaks; check each option's quotas and pricing" / mid: "Temporal because it's modern" / red flag: "one crontab line per tenant".
- *Semantics:* "All options are at-least-once; idempotency keys per (schedule, time) regardless".
- *Postgres option:* "Next-fire-time indexed table + SKIP LOCKED is transactional with app data and cheap, but watch MVCC (long reports on the same DB), claim latency, and vacuum".
- *Managed option:* "EventBridge Scheduler for per-tenant schedules (flexible windows spread the herd), with SQS target and dedupe; nothing to run; per-invocation cost and quotas".
- *Decision + exit:* "Pick one with a reason tied to team size and failure modes; keep the schedule source of truth in the app DB so you can switch".
Model answer: keep schedule definitions in Postgres; for 2M tenant schedules either a Postgres next-fire table on a dedicated queue database (if cost and transactional enqueue matter) or EventBridge Scheduler → SQS (if the team doesn't want to own it); Temporal only if workflows need durable multi-step state; idempotent handlers in all cases.

### 6.3 Quick-check MCQ (`kind: 'mcq'`, id `mastery-16-job-scheduler-launch-truths`, difficulty `warmup`)
**Prompt:** "Which statements about distributed cron are true?" Options:
- Kubernetes CronJob can occasionally create two Jobs, or none, for one scheduled time. **(correct)** Explanation: the docs say creation is "approximately once" and Jobs should be idempotent.
- Recording `last_run_at` *before* enqueueing a run makes launches exactly-once. (Wrong: a crash after the record and before the enqueue loses the run; it trades duplicates for misses.)
- After an outage, "latest only" catch-up never causes a burst. (Wrong: one run per job launches at recovery, and jobs normally spread across the period become aligned.)
- With idempotent side effects, a duplicate launch still costs downstream load. **(correct)** Explanation: the job executes twice; only the effect is deduplicated.
- Adding workers always shortens the top-of-hour backlog. (Wrong: once the downstream database is the bottleneck, more concurrent jobs only make each one slower.)

---

## 7. Verified Reading Room

URLs below were fetched or located in this session (Dec 2026). None is in the Continuity Ledger. The first five are the required readings; supplementary sources follow.

1. **Slack. "Executing Cron Scripts Reliably At Scale" (Claire Adams, 28 Sep 2023).** https://slack.engineering/executing-cron-scripts-reliably-at-scale/ *(loaded)*
   *Takeaway:* Slack replaced a single cron VM (a single point of failure whose `flock` couldn't stop overlapping runs of scripts that outlived their interval) with a Go "Scheduled Job Conductor" on Kubernetes that uses leader election to pick one scheduling pod and hands execution to its existing Job Queue (≈ 9 billion jobs/day). It worked because scheduling and execution were separated and a Vitess executions table, checked before each run, made duplicates and overlap visible and preventable; they also avoid moving the leader at the top of a minute.
2. **Dropbox. "How we designed Dropbox ATF: an async task framework" (Arun Sai Krishnan, 11 Nov 2020).** https://dropbox.tech/infrastructure/asynchronous-task-scheduling-at-dropbox *(loaded)*
   *Takeaway:* ATF guarantees at-least-once execution and no concurrent execution of the same task: tasks are claimed, executors heartbeat and terminate themselves after three failed heartbeats, and the heartbeat timeout is longer than that window so a task isn't re-polled while it may still run. It reached ≈ 9,000 tasks/s with 95% starting within 5 s because per-callback queues and worker clusters isolated tenants, and it pushed idempotency onto callback owners explicitly.
3. **Meta. "FOQS: Scaling a distributed priority queue" (Nanavati, Joshi, 22 Feb 2021).** https://engineering.fb.com/2021/02/22/production-engineering/foqs-scaling-a-distributed-priority-queue/ *(loaded)*
   *Takeaway:* FOQS stores deferred work as MySQL rows with `deliver_after` and per-item leases (at-least-once redelivery on expiry, or at-most-once delete), handling close to one trillion items/day. Background scans for "ready", "lease expired" and "purge" forced MySQL to keep long version histories until they checkpointed a lower bound per scan, the same MVCC tax a Postgres job table pays.
4. **Airbnb. "Dynein: Building an Open-source Distributed Delayed Job Queueing System" (Andy Fang, Dec 2019), via InfoQ (Jan Stenberg, 31 Dec 2019).** https://www.infoq.com/news/2019/12/dynein-job-queue-airbnb/ *(loaded; Medium original https://medium.com/airbnb-engineering/dynein-building-a-distributed-delayed-job-queueing-system-93ab10f05f99 returned 403 to the fetcher)*
   *Takeaway:* Airbnb's Resque Scheduler was at-most-once, so jobs could be lost; Dynein moved to at-least-once with SQS service queues and an SQS inbound queue that buffers writes to a DynamoDB-backed scheduler. Conditional (optimistic) updates on DynamoDB prevent the scheduler from dispatching the same trigger twice, and the target was most jobs within 10 s of their time.
5. **Brandur Leach. "Postgres Job Queues & Failure By MVCC" (18 May 2015).** https://brandur.org/postgres-queues *(loaded; distinct from the M10 idempotency-keys post)*
   *Takeaway:* A long-lived transaction on the database (opened by another team) left 247,311 dead job rows unvacuumable; each lock attempt scanned past them, lock time rose ~15× within an hour and the queue ran away from ~50 jobs/s of churn. It failed because the queue shared a database with unrelated long transactions; the fixes are monitoring and killing old transactions, not sharing the queue database, and making claims cheaper.

Supplementary (loaded): Google SRE book Ch 24 "Distributed Periodic Scheduling with Cron" (web edition; book source): https://sre.google/sre-book/distributed-periodic-scheduling/ · PlanetScale "Keeping a Postgres queue healthy" (Simeon Griggs, 10 Apr 2026): https://www.planetscale.com/blog/keeping-a-postgres-queue-healthy (Postgres 18 rerun; SKIP LOCKED + batching degrade like the original) · Kubernetes "CronJob" docs: https://kubernetes.io/docs/concepts/workloads/controllers/cron-jobs/ · Temporal "Schedule" docs: https://docs.temporal.io/schedule · Apache Airflow "Dag Runs" docs: https://airflow.apache.org/docs/apache-airflow/stable/core-concepts/dag-run.html · EventBridge Scheduler "What is" + "Flexible time windows": https://docs.aws.amazon.com/scheduler/latest/UserGuide/what-is-scheduler.html · https://docs.aws.amazon.com/scheduler/latest/UserGuide/managing-schedule-flexible-time-windows.html · Cloud Scheduler overview: https://docs.cloud.google.com/scheduler/docs/overview · Azure Functions timer trigger: https://learn.microsoft.com/en-us/azure/azure-functions/functions-bindings-timer.

Considered and not cited as required readings: Netflix Maestro tech-blog posts (only README/secondary coverage seen) · Meta "Asynchronous computing at Meta" (2023, search summary only) · LinkedIn Helix Task Framework (not fetched) · Chandra et al. "Paxos Made Live" (still free for M17).

---

## 8. Builder notes and deliberate deviations

- Folder `src/chapters/mastery/16-job-scheduler/`, registry entry `id: 'mastery-16-job-scheduler'`, `book: 'mastery'`, `number: 16`, title `Design a Distributed Job Scheduler`. Tabs (storageKey `mastery-16-job-scheduler-tabs`): Core & Simulator · Cloud & AI Map · Design Doc Critique · Interview Drills · Real-World Blogs.
- Core & Simulator tab: the four-question table from section 1 as a compact `<table>`, the three trade-offs as a short list, then Cron Fleet Lab. Keep the brief under one screen.
- Copy the shape of `ddia/06-replication` (`Simulator.tsx` with presets + Advanced `<details>` with three sub-headings). The built-in qps slider is relabelled as job count via `unit: 'jobs'`.
- Deliberate deviation 1: one schedule boundary, homogeneous jobs, fluid (not discrete-event) model. Real schedules mix intervals; the event text says so. The drain fixed-point adds later boundaries' aligned jobs but treats unaligned arrivals as a constant subtraction.
- Deliberate deviation 2: the Postgres claim-cost curve `2 ms × (1 + dead/7,000)` is an indicative fit to Brandur's (~15× at ~100k dead) and PlanetScale's (2–3 ms → 10–34 ms at ~42k dead) observations, not a derived law; dead rows = steady completions over the transaction age plus the burst.
- Deliberate deviation 3: "half of in-flight launches had reached the queue" on a leader crash is a modelling constant. The fail-closed alternative (skip uncertain launches) is described in the event and D1, not a separate control, to stay within the 5-control budget.
- Deliberate deviation 4: overlap of a long job with its next run (RFC flaw 4) is not simulated; it is covered by the RFC, the MCQ's distractors and the AI-angle note. Lock-store failure is modelled qualitatively (launches halt) without a quantitative recovery.
- Deliberate deviation 5: consensus-mode failover is a fixed 1.2 s (M15's default ET 1 s plus a vote), used as a black box per the overlap boundary.
- Matrix cells marked *(unverified)* must be verified or removed before shipping: EventBridge Scheduler window max / retry defaults / DLQ, Cloud Scheduler quotas and catch-up, Composer/MWAA and Airflow `max_active_runs`/retry details, Temporal workflow-id dedupe, Kubernetes `backoffLimit`, all Quartz cells, Postgres-library features (River, Solid Queue, Que, pg-boss), and all Celery beat cells are from memory. Constants `RD_BROKER`, `PG_POLLERS`, `ELECTION_S`, the 80% aligned share and the worker/DB defaults are indicative.
- All ids and storage keys prefixed `mastery-16-job-scheduler-`.
