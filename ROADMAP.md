# System Design Lab: Phased Mastery Roadmap

24 modules in two tiers. Each **Primitive** module is followed by a **Case Study** module that puts it under pressure.
Every module becomes one chapter: run its `/new-chapter-spec` command, review `spec.md`, then build the UI.

- **Tier 1: High-ROI Interview Core** (M01–M12). A 4-week sprint at 3 modules a week.
- **Tier 2: Staff & Workplace Deep-Dives** (M13–M24). Storage, consensus, streaming, OLAP and overload, at L5/L6 and internal-RFC depth.

---

## Master Sequence

| Status | # | Module | Type | Pairs with | Chapter id / spec slug |
|---|---|---|---|---|---|
| [x] Built | B1 | Replication (single-leader basics) | Primitive | – | `ddia-05-replication` |
| [x] Built | B2 | Replication: Single-, Multi-Leader, Leaderless | Primitive | – | `ddia-06-replication` |
| [x] Built | M00 | Roadmap Briefer (how this track is structured) | Guide | – | `mastery-00-roadmap` |
| **Tier 1** | | | | | |
| [x] Built | M01 | Sharding, Rebalancing & Hot Partitions | Primitive | M02 | `mastery-01-partitioning` |
| [x] Built | M02 | Design a Distributed Key-Value Store | Case Study | M01 + B2 | `mastery-02-distributed-kv-store` |
| [x] Built | M03 | Caching Patterns, Invalidation & Stampedes | Primitive | M04 | `mastery-03-caching` |
| [x] Built | M04 | Design a News Feed / Timeline | Case Study | M03 | `mastery-04-news-feed` |
| [x] Built | M05 | Logs, Queues & Kafka Fundamentals | Primitive | M06 | `mastery-05-logs-and-queues` |
| [x] Built | M06 | Design a Notification System | Case Study | M05 | `mastery-06-notification-system` |
| [x] Built | M07 | Clocks, Ordering & ID Generation | Primitive | M08 | `mastery-07-clocks-and-ids` |
| [x] Built | M08 | Design a Chat System | Case Study | M07 | `mastery-08-chat-system` |
| [x] Built | M09 | Transactions & Isolation Levels | Primitive | M10 | `mastery-09-isolation-levels` |
| [x] Built | M10 | Design a Ticketing / Reservation System | Case Study | M09 | `mastery-10-reservation-system` |
| [x] Built | M11 | Object Storage, CDN & Edge Routing | Primitive | M12 | `mastery-11-object-storage-cdn` |
| [x] Built | M12 | Design a Video Streaming Platform | Case Study | M11 | `mastery-12-video-streaming` |
| [x] Built | M23 | Observability & Overload Control | Primitive | M24 | `mastery-23-overload-control` |
| [x] Built | M24 | Design a Global API Gateway & Rate Limiter | Case Study | M23 | `mastery-24-api-gateway-rate-limiter` |
| **Tier 2** | | | | | |
| [ ] | M13 | Storage Engines: LSM vs B-Tree, WAL, Compaction | Primitive | M14 | `mastery-13-storage-engines` |
| [ ] | M14 | Design a Metrics / Time-Series Store | Case Study | M13 | `mastery-14-metrics-tsdb` |
| [ ] | M15 | Consensus, Leases & Fencing (Raft) | Primitive | M16 | `mastery-15-consensus` |
| [ ] | M16 | Design a Distributed Job Scheduler | Case Study | M15 | `mastery-16-job-scheduler` |
| [ ] | M17 | Distributed Transactions: 2PC, Sagas, Outbox | Primitive | M18 | `mastery-17-distributed-transactions` |
| [ ] | M18 | Design a Payment System & Ledger | Case Study | M17 | `mastery-18-payments-ledger` |
| [ ] | M19 | Stream Processing: Exactly-Once, CDC, Compaction | Primitive | M20 | `mastery-19-stream-processing` |
| [ ] | M20 | Design Real-Time Ad-Click Aggregation | Case Study | M19 | `mastery-20-ad-click-aggregation` |
| [ ] | M21 | Columnar Storage, OLAP & Lakehouse Formats | Primitive | M22 | `mastery-21-columnar-olap` |
| [ ] | M22 | Design a Multi-Tenant Analytics Pipeline | Case Study | M21 + M19 | `mastery-22-multitenant-analytics` |


**Suggested Tier 1 pacing:** Week 1: M01–M03 · Week 2: M04–M06 · Week 3: M07–M09 · Week 4: M10–M12.

---

## Repo Conventions for This Track

- **New book group `mastery`.** These modules draw on several books, so they don't belong under `ddia` or `alex-xu`.
  When building M01, add `{ id: 'mastery', label: 'Mastery', title: 'Phased Mastery Track' }` to `books` in
  `src/chapters/registry.ts` and extend `BookId` in `src/chapters/types.ts`. Folders: `src/chapters/mastery/NN-<slug>/`.
- **Spec slug = chapter id.** The existing spec slug (`ddia-ch6-replication`) differs from its chapter id
  (`ddia-06-replication`). For new modules, keep them identical: `content/mastery-01-partitioning/spec.md` → chapter
  `mastery-01-partitioning`. Exercise ids and `storageKey`s are prefixed with that id.
- **Source citations.** DDIA chapter numbers follow the 2nd edition (Ch 4 Storage & Retrieval, Ch 6 Replication,
  Ch 7 Sharding, Ch 8 Transactions, Ch 9 Trouble with Distributed Systems, Ch 10 Consistency & Consensus, Ch 11 Batch,
  Ch 12 Stream Processing). Check section names against your copy. Other books use 1st/only edition chapter numbers
  (Vitillo: 2nd ed).

---

## Continuity Ledger (what's already used: don't repeat)

### Covered by built chapters

| Chapter | Mechanics already taught | RFC flaws already used | Exercises / drills already used |
|---|---|---|---|
| `ddia-05-replication` | Async single-leader lag, read-your-writes, monotonic reads, split brain, lost acknowledged writes on failover, LWW on wall clocks, sync vs semi-sync | No RYW after post · random replica breaks monotonic reads · unmonitored lag · failover without fencing · acked writes lost on failover · LWW on app-server clocks | Vanishing-comment MCQ · semi-sync MCQ · replication bandwidth estimate · payments-ledger failover defend |
| `mastery-01-partitioning` | mod-N vs range vs consistent hash (vnodes) vs fixed logical partitions, % keys moved on resize, Zipf skew and max/mean load, single-key floor of split-for-heat, write-salting and its read amplification, time-ordered keys / "line of heat", whale tenant + hierarchical keys, local vs global secondary index fan-out, bounded-load consistent hashing (cache tier), routing-map staleness, migration throttle vs p99 | **mod-N placement on physical hosts (16→24 moves ~67%)** · **single counter row per post (write-hot key; "spreads across shards" fallacy)** · **timestamp-leading Bigtable row key (now-partition)** · **async global index on skewed low-cardinality `creator_id` used for payouts without completeness check** | Orders-store sizing estimate (storage vs throughput shards, whale split, mod-N TB moved, fixed-partition fill minutes) · celebrity key "add shards?" · local vs global index for merchant query · when to shard a 2 TB SaaS Postgres |
| `ddia-06-replication` | Multi-leader conflicts, LWW/siblings/CRDTs, CRDTs vs invariants, escrow, leaderless W/R/N, PBS staleness, sloppy quorum + hinted handoff, anti-entropy and tombstone `gc_grace` resurrection, W-of-N tail latency, hot key is hot on every replica, quorum-based failover arbiter, failover timeout trade-off | LOCAL_QUORUM ≠ global overlap · LWW counter for inventory (oversell) · **non-idempotent multi-layer retries with fixed delay (retry storm)** · quarterly repair vs 10-day `gc_grace` | Geo-quorum estimate (cross-region MB/s, hints GB, W-of-3 tail) · "W+R>N linearizable?" · active-active conflicts · failover timeout |
| `mastery-02-distributed-kv-store` | Phi-accrual threshold (exponential model, `T = Φ·μ·ln10`) vs false suspicions from jitter and GC pauses, observer-side pauses and local health (Lifeguard), suspect-vs-evict separation, push-gossip convergence rounds and digest bandwidth, bootstrap time = data ÷ (donors × throttle), donor streaming tax on p99, row-by-row vs zero-copy streaming, replace window at RF−1 and vnode overlap set, AZ partition + auto-evict split rings, Merkle leaf size and overstreaming, build-vs-buy cost model | **fixed 2 s timeout with single-observer eviction and immediate re-replication** · **16 TB nodes filled to 85% (replace window, no compaction headroom)** · **concurrent, unthrottled bootstraps** · **Merkle depth 10 over 16 TB (GB-sized leaves, overstreaming)** | Build-vs-buy estimate (storage vs throughput nodes, replace hours, DynamoDB on-demand $/month, self-hosted incl. cross-AZ + people) · fixed timeout vs phi + action on suspicion · scale 50% before Black Friday · build-vs-buy session store |
| `mastery-03-caching` | Cache-aside / read-through / write-through / write-behind / refresh-ahead, TTL presence & hit-ratio math, TTL jitter and mass-expiry cliff, herd size `1 + λ·L` and its latency feedback loop, per-host single-flight vs global leases vs SWR vs XFetch, cold node / load-bearing cache, read-hot key via per-host L1 (cache tier ≤ H/T1) and read-salting, set-after-delete race, update-on-write reorder race, failed-invalidation staleness, CDC + versioned-set invalidation with TTL backstop, negative caching | **synchronized nightly warm-up with fixed 24 h TTL (expiry cliff, no coalescing)** · **delete-on-write cache-aside with 24 h TTL: set-after-delete race + app-only invalidation path** · **DB replicas cut on assumed 98% hit ratio (load-bearing cache, cold start)** · **single read-hot key `deals:today` on one Redis shard** | Cold-shard DB sizing + hot-key herd + jitter refill estimate · stale-price-after-delete defend · Redis major-upgrade cold-start defend · 1M reads/s hot key defend (read side) |
| `mastery-05-logs-and-queues` | Queue vs log semantics, partition = parallelism cap (idle consumers when C > P), consumer-side key skew (one consumer saturated while group looks idle), oldest-unread age `a = 1 − μ/λ` and the retention cliff (retention = lag deadline = replay budget), commit timing (before = at-most-once, after = at-least-once, auto), duplicate/loss window = `max.poll.records`, eager vs cooperative rebalance pause (`session.timeout + rebalance`), `max.poll.interval` eviction livelock, poison pill + DLQ + order-broken trade-off, `acks` / ISR / `min.insync.replicas` loss window and reject-vs-lose choice, partitions-per-broker soft cap, retention storage and replay time = backlog ÷ spare capacity, queue (SQS/Pub/Sub) vs log decision | **`acks=all` with default `min.insync.replicas=1` assumed durable (degrades to acks=1 when ISR shrinks)** · **`enable.auto.commit` with async worker-pool handoff (silent at-most-once + reordering)** · **infinite blocking retry on invalid record, no DLQ (poison walks the group via `max.poll.interval`)** · **24 h retention with a plan to rebuild a search index from the topic (replay budget vs retention)** | Pipeline sizing estimate (consumers/partitions at 60% util, storage TB across RF, 24 h replay time from spare capacity, acked msgs at risk with acks=1) · `acks`/minISR MCQ · duplicate shipments + one lost order (commit protocol) · SQS vs MSK for a 40-engineer SaaS · one partition at 4M lag at 3 a.m. (diagnose, retention deadline, skip-with-DLQ) |
| `mastery-06-notification-system` | Transactional vs promotional classes (deadline, loss/dup tolerance), shared-FIFO OTP wait `B_peak/G` with `B_peak = (E + λo − G)·t_e`, lanes isolate queues but not the provider quota (acceptance `p = Q/(A_m + A_o)`, OTP fail `(1−p)^n`), per-provider token bucket with transactional reserve vs separate provider projects, retry policy vs shared quota (immediate / backoff / Retry-After, attempts per delivery `1/p`), broadcast duration `N/(Q − reserve)` and staleness TTL drop, duplicate sources (upstream re-trigger vs per-enqueue UUID, crash-after-mark, irreducible crash-after-accept floor, retry chain outliving visibility timeout → concurrent copies), derived idempotency key, funnel count-time dedup by `(notification_id, event_type)`, quiet-hours release wave | **priority field sorted within a received batch on one SQS queue (pseudo-priority)** · **one Firebase project for all classes sized on average rate (shared provider quota, no reservation)** · **dedup on a UUID minted per enqueue (misses producer retries / campaign re-triggers)** · **quiet-hours deferral to exactly 08:00 local with no spread or staleness TTL** | Broadcast sizing estimate (required rate vs FCM quota, duration with OTP reserve, Little's-law in-flight, shared-FIFO OTP wait, post-send duplicate floor) · lanes-not-enough defend · exactly-once notifications defend · buy-not-build notification service for B2B SaaS · funnel webhook-count MCQ |
| `mastery-07-clocks-and-ids` | Time-of-day vs monotonic clocks, NTP step vs slew, leap second step vs smear (and mixed-fleet disagreement), negative durations from wall-clock subtraction, Snowflake layout (41/10/12, epoch lifetime, 4,096 ids/ms/node), worker-id birthday collisions and leasing, clock-rollback policies (trust / wait / refuse / logical) and the +1 h "wait" stall, UUIDv4 vs UUIDv7 (RFC 9562 monotonic counter) vs DB sequence vs HLC, central-sequence RTT ceiling and hi/lo block allocation (gaps, cross-node inversion = block lifetime), causal-inversion probability vs skew and follow-up gap, Lamport/vector/HLC, HLC drag by a fast node + max-offset guard (self-terminate), TrueTime commit wait vs CockroachDB uncertainty restarts, B-tree locality (random-insert misses, ~69% fill, dirtied pages per checkpoint + WAL full-page images), per-entity version numbers | **random 10-bit worker ids across 120 autoscaling pods (birthday collision)** · **Snowflake generator logs and continues when the clock goes backwards (duplicate ids)** · **ledger orders cross-service events by Snowflake id (id order ≠ causal order)** · **client UUIDv4 `CHAR(36)` as InnoDB clustered PK** | Snowflake sizing estimate (41-bit overflow year, sequence headroom, 30-pod random worker-id collision %, dupes from a 2 s step back, UUIDv4 vs bigint index GB) · Lamport/HLC/commit-wait MCQ · UUIDv4 PK insert regression defend · clock-went-backwards policy defend · ordering events across services / "Spanner because TrueTime" defend |
| `mastery-08-chat-system` | Gateway fleet as connection state, reconnect cost per client (handshake + token + full bootstrap vs resume-token delta), admission capacity `min(targets·H, auth, Bcap/costPer)`, 1 s time-step reconnect storm with overload waste `u = 1/(1+κ(ρ−1))` and metastable "not recovered", hard-kill vs server-paced drain, immediate / fixed / full-jitter reconnect, least-connections funnelling herds onto fresh pods, zone loss N+1 overflow, scale-out rebalance time with/without randomized max connection lifetime, presence N² (`n²·p·φ`) by mode (broadcast / visible-only / off above T) + grace-period storm suppression, per-channel `seq` from one channel owner, `client_msg_id` dedup, per-device cursors, receipts as watermarks, snapshot + delta for long-offline devices (ids/ordering from M07 used, not re-derived) | **hard-kill deploy of 25% of pods + immediate reconnect + full re-bootstrap per reconnect (no drain, no resume)** · **presence/typing broadcast to all members of every channel (O(N²) in 40k-member channels)** · **"delivered" and removed from pending queue on socket write to any of the user's devices** · **gateways autoscaled on CPU behind least-connections (sockets never rebalance; herd lands on fresh pods)** | Real-time tier sizing estimate (gateways at 70%, heartbeats/s, peak deliveries/s, TB/day at RF 3, min jitter window for one gateway loss) · deploy at peak without users noticing defend · ordering + multi-device no gaps/dupes defend · presence in a 100k-member channel defend · delivered/read-receipt MCQ |
| `mastery-09-isolation-levels` | Anomaly table (lost update, read skew, write skew, phantom) vs per-engine defaults (Hermitage: Postgres RR = SI, MySQL RR loses updates, Oracle SERIALIZABLE = SI), overlap probability `p = 1 − e^(−λT/K)`, outcome per (workload, level, guard): RC / SI first-updater-wins / 2PL S→X upgrade deadlocks / SSI aborts incl. false positives and relation-level SIREAD without index, FOR UPDATE can't lock phantoms vs InnoDB next-key gap-lock deadlocks, version check guards the written row not the read set, atomic/materialized conflicts, retry amplification `(1 − r^(R+1))/(1 − r)` and the one-winner-per-window hot-row ceiling, lock-wait queueing `h·ρ/(1−ρ)`, whole-txn vs statement retry, CockroachDB RC statement retry vs Postgres EvalPlanQual, MVCC horizon pin → dead versions, hot-row version chains, XID wraparound ETA, transactions held across LLM calls | **ORM read-modify-write of `budget.remaining` at default Read Committed (lost update)** · **"≥ 1 approver" checked under REPEATABLE READ while each txn deactivates its own row (write skew)** · **retrying only the failed statement after SQLSTATE 40001** · **6 h REPEATABLE READ month-end export on the primary (pinned vacuum horizon)** | Contention sizing estimate (overlap %, lost updates/day, single-row FOR UPDATE ceiling, dead versions in 6 h, days to XID wraparound) · balance-drift defend · SERIALIZABLE-as-default defend · pinned-horizon / wraparound recovery defend · engine-defaults lost-update MCQ |
| `mastery-10-reservation-system` | Three layers (DB-enforced guard / hold lifecycle / admission), check-then-insert as phantom shape vs unique / conditional `UPDATE … WHERE status='open'` / `EXCLUDE USING GIST` range constraint, hotel room-type-per-night counters + overbooking % + multi-night lock ordering, best-available `LIMIT 1 FOR UPDATE` head-row convoy (`1000/T` ceiling) vs `SKIP LOCKED`, Poisson win share `s = (1 − e^(−m))/m` per contended seat, Redis lease overrun on holder stall / failover (advisory lock; fencing deferred to M15), single-writer queue per event (ceiling + async "pending" lag), client-timeout ghosts → duplicate holds without idempotency key, dead holds `= hold rate × (1 − c) × (TTL + expiry delay)`, lazy expiry vs sweeper vs store TTL (DynamoDB "within a few days"), sell-99% time `≈ k·(TTL + delay)` with `k = ln100/ln(1/(1−c))`, waiting-room release `W = u·C/attempts`, queued-past-inventory cut-off, partner-channel oversell `= rate × sync lag − stop-sell buffer` vs fixed allotment | **Redis `SET NX` 5 s lease lock as the only double-sale guard (no unique constraint on `(event_id, seat_id)`)** · **best-available `ORDER BY rank LIMIT 1 FOR UPDATE` (every buyer queues on the head row)** · **availability = "no hold row" with an hourly cron deleting expired holds (stranded seats, false sold-out)** · **POST /reserve retried on 3 s timeout without an idempotency key (duplicate holds, per-buyer limit bypassed)** | On-sale sizing estimate (release rate from DB capacity, seconds to fully held, holds needed with abandonment, queued-for-nothing, wait at position 1M) · waiting-room design defend · Redis lock vs Postgres for class bookings defend · hotel OTA oversell / stop-sell / allotment defend · "which guards alone prevent double sale" MCQ |
| `mastery-11-object-storage-cdn` | Object store metadata vs data plane, Che approximation for LRU under Zipf (`Σ(1 − e^(−λτ)) = size`, hit ratio rate-independent when capacity-bound) with TTL bound `λT/(1+λT)`, tiered offload `(1 − H_edge)(1 − H_shield)`, per-PoP independent misses vs shield-merged miss stream, purge blast radius (fetches per (cache, object) pair, first-second origin peak, over-capacity seconds, CDN request collapsing `1 + λ·L` reused from M03, hard vs soft purge, tag vs `/*`), content-hashed immutable assets, cache-key normalisation (signed URLs, signed cookies), GeoDNS failover window (detection + TTL + over-holding resolvers) vs anycast BGP withdrawal, anycast ~20% suboptimal mapping, gray-failure PoP (announced but cut from upstream, stale-if-error), neighbour-region capacity after failover, S3 per-partitioned-prefix ceilings + 503 Slow Down, egress/origin-transfer cost model, RS(k,m) overhead vs fragments-per-AZ ≤ m, degraded-read share `1 − C(m,x)/C(k+m,x)`, disk repair reads `k × disk`, AZ rebuild reads/writes and cross-AZ cost, hot replicated vs warm EC tiering | **RS(10,4) striped over 3 AZs (5/5/4) claimed to survive an AZ loss** · **CDN caches on the full signed URL (signature/expiry in the cache key)** · **`/*` invalidation at the end of every deploy (12×/day, stable asset names)** · **GeoDNS CDN hostname with a 1-hour TTL relied on for edge failover** | Image-CDN sizing estimate (peak Gbps, origin req/s with/without shield, PB/month, $/month) · deploy-without-purge defend · edge-region-down (GeoDNS vs anycast, gray failure, N+1) defend · EC vs replication for 20 PB defend · signed-URL cache-key MCQ |
| `mastery-12-video-streaming` | Single-PUT vs resumable upload (`(e^(φT) − 1)/φ`, 3-attempt abandon, part count vs S3 10,000-part limit, GCS 1-week sessions), transcoding DAG task granularity (whole file vs GOP chunks), expected task time under Poisson spot reclaims `(e^(θL) − 1)/θ` with 2-min notice drain, per-task overhead U-shape, Sakasegawa M/M/c wait + Cobham two-class fast-start lane, on-demand floor after a spot reclaim, pipelining processing with upload (SVE), idempotent outputs (write-once keys + atomic manifest) and exposure `1 − Π(1 − p)^n`, lazy top rungs for the long tail, rendition storage/compute cost, ABR fixed vs throughput vs buffer-based over 9 lognormal bandwidth quantiles with dips (rebuffer ratio, startup p90), ISP-embedded prefill vs pull-through vs CDN (M11 Che/H reused), cost per 1,000 minutes vs managed list price | **single PUT from mobile with whole-file retries (no resumable session)** · **one whole-file task per rendition, all on spot ("retryable")** · **fixed segment keys appended to the playlist as written (non-idempotent outputs, no atomic manifest)** · **full 7-rung ladder for every upload kept forever in standard storage** | Platform sizing estimate (encode workers at 70%, TB/day of renditions, Tbps egress, PB/month, $/month, $ per 1,000 min vs managed) · playable-in-a-minute for 2 h uploads defend · Mux/Cloudflare Stream build-vs-buy defend · rebuffer doubled after adding 4K defend · whole-file spot waste MCQ |

### Specced, not yet built

| Chapter | Mechanics taught | RFC flaws used | Exercises / drills used |
|---|---|---|---|
| `mastery-04-news-feed` | Push vs pull vs hybrid fan-out, celebrity edge share from a truncated Pareto, threshold frontier (writes/s vs read fan-in), fan-out lag as consumer-lag SLO, mega-post burst and FIFO head-of-line blocking vs separate lane, read p99 as max-of-k fan-in (`μ·(ln k + 4.6)`), merge cap vs coverage, timeline-cache sizing (IDs vs hydrated, K entries, active-only, replicas), rebuild cost after cold cache, deleted-post exposure, celebrity author-timeline hot key (refs M01/M03) | **push for every account through one shared FIFO queue (workers autoscale on CPU)** · **hydrated 800-entry timelines for every registered user** · **offset pagination over a feed re-ranked per page** · **unfollows/blocks applied to new posts only** | Hybrid sizing estimate (peak fan-out writes, workers at 70%, RAM IDs vs hydrated, celebrity push seconds) · choosing the celebrity threshold + hysteresis · freshness alarms when a top creator posts · B2B activity feed in SQL |



| `mastery-23-overload-control` | Little's law (in-flight = λ × hold), demand overload vs longer-hold overload (slow dependency = capacity cut with idle CPU), hold time `S0 + m·D·(1 − e^(−T_d/D))` with load-dependent dependency latency `D0/(1 − ρ_d)`, goodput vs throughput, standing FIFO queue → work for abandoned clients, metastable failure (trigger vs sustaining effect: retries, stale queue, cache refilled only by in-time completions), unbounded FIFO vs fixed limit L (Little's-law mis-sizing) vs CoDel + adaptive LIFO vs adaptive limits (Envoy gradient `(minRTT+B)/sampleRTT`, `+√L`; AIMD; Vegas floor/resets), deadline propagation, criticality-aware shedding (4 buckets), breaker needs a timeout (slow ≠ failed), M/M/c knee (Sakasegawa), RED vs USE, LB-level SLI, multi-window multi-burn-rate alerts (14.4× 1 h/5 m, 6× 6 h/30 m, 1× 3 d), CPU alerts blind to blocked threads, head vs tail trace sampling (OTel decision_wait, trace-id routing) | **dependency timeout 30 s ≫ 3 s edge deadline, no deadline propagation (timeout inversion)** · **unbounded FIFO worker queue "never rejects" (stale work, metastable, OOM)** · **one shared 400-thread pool for payments/tax/recommendations (no bulkhead, no criticality)** · **paging on CPU > 80% and 1%-errors-per-minute (no edge SLI, no burn-rate windows)** | Checkout overload estimate (pool utilisation, slow-dependency capacity, 60 s backlog, 30-day budget, 1 h burn rate) · trigger-gone-still-down (metastable recovery) defend · fleet-wide overload-protection standard defend · replace 300 alerts with SLO burn rates + tail sampling defend · goodput under a standing queue MCQ |

| `mastery-24-api-gateway-rate-limiter` | Fixed window vs sliding log vs sliding-window counter (`prev·(W − elapsed)/W + cur`) vs token bucket/GCRA within one counter (boundary 2×, worst-window metric), placement as the dominant factor (central store: cross-region RTT per request + global dependency; regional counters: full L per region = N× overshoot, L ÷ N static = false rejections under skew, proportional shares rebalanced = escrow ref'd from B2, frozen on partition; local + async sync: Uber drop ratio `(actual − limit)/actual`, overshoot ≈ (spike − limit) × enforcement lag, per-gateway backstop), limiter hot key (rejected requests still cost store ops; ops/check by algorithm; cache over-limit decision), limiter timeout → fail-open (unchecked, uncounted admits) vs fail-closed (innocent tenants on the shard / partitioned regions rejected), fail mode per limit class (protective vs abuse/cost), control-plane config push blast radius (all-at-once vs staged + auto-rollback), last-known-good vs expiring config (static stability), metering from access logs vs limiter counters, cost-weighted / token limits | **wall-clock-aligned fixed 60 s windows (2× at boundary, fleet-wide :00 wave)** · **synchronous check against one us-east Redis with 2 s timeout, fail closed (cross-region latency, global dependency, outage amplifier)** · **each region enforces the full plan limit with its own counter (up to 3× overshoot)** · **billing usage summed from the limiter's Redis counters (expiring, misses fail-open admits, no audit trail)** | Limiter sizing estimate (central ops/s, shards at 50%, whale hot-key ops, async report msgs/s, lag overshoot) · global limiter at 5M req/s defend · SaaS Redis-limiter outage + noisy tenant defend · metering reconciliation / committed capacity defend · fixed-window + per-region scope MCQ |

### Reading-room sources already used (pick new ones)

GitHub Oct 21 2018 post-incident · Cloudflare "A Byzantine failure in the real world" (2020) · Dynamo (SOSP 2007) ·
Discord "How Discord Stores Trillions of Messages" · AWS Builders' Library "Timeouts, retries, and backoff with jitter" ·
Bailis et al. PBS (VLDB 2012).

`mastery-01-partitioning`:
- DynamoDB USENIX ATC 2022: https://www.usenix.org/conference/atc22/presentation/elhemali
- Notion "Herding elephants: sharding Postgres": https://www.notion.com/blog/sharding-postgres-at-notion (and "The Great Re-shard": https://www.notion.com/blog/the-great-re-shard)
- Meta "Scaling services with Shard Manager": https://engineering.fb.com/2020/08/24/production-engineering/scaling-services-with-shard-manager/
- Google Research "Consistent Hashing with Bounded Loads": https://research.google/blog/consistent-hashing-with-bounded-loads/
- AWS Builders' Library "Workload isolation using shuffle-sharding": https://aws.amazon.com/builders-library/workload-isolation-using-shuffle-sharding/
- (supplementary) AWS Database Blog "Scaling DynamoDB … split for heat (Part 3)": https://aws.amazon.com/blogs/database/part-3-scaling-dynamodb-how-partitions-hot-keys-and-split-for-heat-impact-performance

`mastery-03-caching`:
- Nishtala et al. "Scaling Memcache at Facebook" (NSDI 2013): https://www.usenix.org/conference/nsdi13/technical-sessions/presentation/nishtala
- Meta "Cache made consistent" (2022): https://engineering.fb.com/2022/06/08/core-infra/cache-made-consistent/
- AWS Builders' Library "Caching challenges and strategies": https://aws.amazon.com/builders-library/caching-challenges-and-strategies/ (redirects to builder.aws.com)
- Uber "How Uber Serves Over 40 Million Reads Per Second … Integrated Cache" (CacheFront, 2024): https://www.uber.com/blog/how-uber-serves-over-40-million-reads-per-second-using-an-integrated-cache/
- Vattani et al. "Optimal Probabilistic Cache Stampede Prevention" (VLDB 2015): https://www.vldb.org/pvldb/vol8/p886-vattani.pdf
- (supplementary) Cloudflare "Sometimes I cache": https://blog.cloudflare.com/sometimes-i-cache/

`mastery-04-news-feed`:
- Silberstein et al. "Feeding Frenzy: Selectively Materializing Users' Event Feeds" (SIGMOD 2010): https://sns.cs.princeton.edu/assets/papers/2010-sigmod-silberstein.pdf
- Krikorian (Twitter) "Timelines at Scale" (QCon SF 2012): https://www.infoq.com/presentations/Twitter-Timeline-Scalability/ (summary: https://highscalability.com/the-architecture-twitter-uses-to-deal-with-150m-active-users/)
- Bluesky "When Imperfect Systems are Good, Actually: Bluesky's Lossy Timelines" (2025): https://jazco.dev/2025/02/19/imperfection/
- LinkedIn "FollowFeed: LinkedIn's Feed Made Faster and Smarter" (2016): https://www.linkedin.com/blog/engineering/feed/followfeed-linkedin-s-feed-made-faster-and-smarter
- Meta "Serving Facebook Multifeed: Efficiency, performance gains through redesign" (2015): https://engineering.fb.com/2015/03/10/production-engineering/serving-facebook-multifeed-efficiency-performance-gains-through-redesign/
- (supplementary) AWS "Amazon SQS fair queues" docs: https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-fair-queues.html · Google Cloud Pub/Sub "Order messages": https://docs.cloud.google.com/pubsub/docs/ordering

`mastery-05-logs-and-queues`:
- Kreps, Narkhede, Rao "Kafka: a Distributed Messaging System for Log Processing" (NetDB 2011): https://people.csail.mit.edu/matei/courses/2015/6.S897/readings/kafka.pdf (URL loads; PDF text not extractable at spec time, re-read before quoting)
- Uber "Enabling Seamless Kafka Async Queuing with Consumer Proxy" (2021): https://www.uber.com/en-US/blog/kafka-async-queuing-with-consumer-proxy/
- Cloudflare "Intelligent, automatic restarts for unhealthy Kafka consumers" (2023): https://blog.cloudflare.com/intelligent-automatic-restarts-for-unhealthy-kafka-consumers/
- KIP-429 Kafka Consumer Incremental Rebalance Protocol: https://cwiki.apache.org/confluence/display/KAFKA/KIP-429:+Kafka+Consumer+Incremental+Rebalance+Protocol
- LinkedIn "Kafkaesque Days at LinkedIn, Part 1" (2016): https://www.linkedin.com/blog/engineering/archive/kafkaesque-days-at-linkedin-part-1
- (rejected, 404) Kreps "The Log" at engineering.linkedin.com/distributed-systems/log-what-every-software-engineer-should-know-about-real-time-datas-unifying

`mastery-07-clocks-and-ids`:
- Corbett et al. "Spanner: Google's Globally-Distributed Database" (OSDI 2012): https://www.usenix.org/conference/osdi12/technical-sessions/presentation/corbett
- Cloudflare "How and why the leap second affected Cloudflare DNS" (2017): https://blog.cloudflare.com/how-and-why-the-leap-second-affected-cloudflare-dns/
- Cockroach Labs "Living without atomic clocks: Where CockroachDB and Spanner diverge" (2022): https://www.cockroachlabs.com/blog/living-without-atomic-clocks/
- Meta "How Precision Time Protocol is being deployed at Meta" (2022): https://engineering.fb.com/2022/11/21/production-engineering/precision-time-protocol-at-meta/
- RFC 9562 "Universally Unique IDentifiers (UUIDs)" (2024): https://www.rfc-editor.org/rfc/rfc9562
- (supplementary) Amazon EC2 "Precision clock and time synchronization": https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/set-time.html
- (not readable at spec time, not cited) Instagram "Sharding & IDs at Instagram" (connection refused / Medium 403) · Twitter "Announcing Snowflake" (403) · Kulkarni HLC tech report (PDF text not extractable) · AWS "It's About Time" microsecond clocks and Aurora DSQL Part 5 clocks posts (bodies not returned)

`mastery-06-notification-system`:
- AWS Builders' Library "Avoiding insurmountable queue backlogs" (2019): https://aws.amazon.com/builders-library/avoiding-insurmountable-queue-backlogs/ (redirects to builder.aws.com)
- LinkedIn "Air Traffic Controller: Member-First Notifications at LinkedIn" (2018): https://www.linkedin.com/blog/engineering/messaging-notifications/air-traffic-controller-member-first-notifications-at-linkedin
- Duolingo "How We Created a High-Scale Notification System at Duolingo" (QCon London 2024): https://www.infoq.com/presentations/duolingo-high-scale-notification/ (and blog: https://blog.duolingo.com/super-bowl-commercial-2024/)
- InfoQ on Netflix RENO (2022): https://www.infoq.com/news/2022/03/netflix-reno (original https://netflixtechblog.com/rapid-event-notification-system-at-netflix-6deb1d2b57d1 returned 403 to the fetcher)
- Stripe "Designing robust and predictable APIs with idempotency" (2017): https://stripe.com/blog/idempotency
- (reserved for M08, not used) Uber RAMEN real-time push platform; Netflix Zuul Push (both now used by `mastery-08-chat-system`)

`mastery-08-chat-system`:
- Slack "Real-time Messaging" (2023): https://slack.engineering/real-time-messaging/
- Discord "How Discord Scaled Elixir to 5,000,000 Concurrent Users" (2017): https://discord.com/blog/how-discord-scaled-elixir-to-5-000-000-concurrent-users
- Uber "Uber's Real-Time Push Platform" (RAMEN, 2020): https://www.uber.com/blog/real-time-push-platform/
- LinkedIn "Instant Messaging at LinkedIn: Scaling to Hundreds of Thousands of Persistent Connections on One Machine" (2016): https://www.linkedin.com/blog/engineering/archive/instant-messaging-at-linkedin-scaling-to-hundreds-of-thousands-
- Meta "Building Mobile-First Infrastructure for Messenger" (Iris, 2014): https://engineering.fb.com/production-engineering/building-mobile-first-infrastructure-for-messenger/
- (supplementary) InfoQ, Netflix "Scaling Push Messaging for Millions of Devices @Netflix" (Zuul Push, QCon NY 2018): https://www.infoq.com/presentations/neflix-push-messaging-scale
- (considered, reserved for M23) Slack "Slack's Incident on 2-22-22": https://slack.engineering/slacks-incident-on-2-22-22/

`mastery-02-distributed-kv-store`:
- Hayashibara et al. "The φ Accrual Failure Detector" (SRDS 2004): https://dspace.jaist.ac.jp/dspace/handle/10119/4784
- Das, Gupta, Motivala "SWIM" (DSN 2002): https://research.google/pubs/swim-scalable-weakly-consistent-infection-style-process-group-membership-protocol
- HashiCorp "Making Gossip More Robust with Lifeguard": https://www.hashicorp.com/blog/making-gossip-more-robust-with-lifeguard (paper: https://arxiv.org/abs/1707.00788)
- Apache Cassandra "Hardware-bound Zero Copy Streaming in Apache Cassandra 4.0": https://cassandra.apache.org/_/blog/Hardware-bound-Zero-Copy-Streaming-in-Apache-Cassandra-4.html
- Netflix "Introducing Netflix's Key-Value Data Abstraction Layer": https://netflixtechblog.com/introducing-netflixs-key-value-data-abstraction-layer-1ea8a0a11b30
- (supplementary) Cloudflare "Introducing Quicksilver" (2020): https://blog.cloudflare.com/introducing-quicksilver-configuration-distribution-at-internet-scale/ · ScyllaDB "Why ScyllaDB is moving to … Tablets": https://www.scylladb.com/2023/07/10/why-scylladb-is-moving-to-a-new-replication-algorithm-tablets · Bigtable scaling docs: https://docs.cloud.google.com/bigtable/docs/scaling

`mastery-09-isolation-levels`:
- Berenson et al. "A Critique of ANSI SQL Isolation Levels" (SIGMOD 1995): https://www.microsoft.com/en-us/research/publication/a-critique-of-ansi-sql-isolation-levels/ (arXiv: https://arxiv.org/abs/cs/0701157)
- Ports, Grittner "Serializable Snapshot Isolation in PostgreSQL" (VLDB 2012): https://arxiv.org/abs/1208.4179 (VLDB PDF https://www.vldb.org/pvldb/vol5/p1850_danrkports_vldb2012.pdf loads; text not extractable at spec time)
- Jepsen "PostgreSQL 12.3" (2020): https://jepsen.io/analyses/postgresql-12.3
- Warszawski, Bailis "ACIDRain" (SIGMOD 2017), via The Morning Paper: https://blog.acolyer.org/2017/08/07/acidrain-concurrency-related-attacks-on-database-backed-web-applications/ (DOI https://doi.org/10.1145/3035918.3064037, not fetched)
- Sentry "Transaction ID Wraparound in Postgres" (2015): https://blog.sentry.io/transaction-id-wraparound-in-postgres/
- (supplementary) Kleppmann Hermitage: https://github.com/ept/hermitage · Cockroach Labs "Why CockroachDB doesn't use EvalPlanQual" (2024): https://www.cockroachlabs.com/blog/why-cockroachdb-doesnt-use-evalplanqual/ · PostgreSQL "Transaction Isolation" docs · MySQL 8.4 "Transaction Isolation Levels" docs
- (considered, not read; free for M10/M17) Cockroach Labs "ACID rain" blog · Cahill et al. SSI (SIGMOD 2008)

`mastery-10-reservation-system`:
- Cloudflare "Building Waiting Room on Cloudflare Workers and Durable Objects" (2021): https://blog.cloudflare.com/building-waiting-room-on-workers-and-durable-objects/
- SeatGeek "How SeatGeek Successfully Handles High Demand Ticket On-Sales" (QCon Plus 2022, InfoQ): https://www.infoq.com/presentations/ticketing-system-virtual-waiting-room/
- Shopify "Surviving Flashes of High-Write Traffic Using Scriptable Load Balancers" Part I + II (2017): https://shopify.engineering/surviving-flashes-of-high-write-traffic-using-scriptable-load-balancers-part-i · https://shopify.engineering/surviving-flashes-of-high-write-traffic-using-scriptable-load-balancers-part-ii
- Ticketmaster "Taylor Swift | The Eras Tour Onsale Explained" (2022): https://business.ticketmaster.com/press-release/taylor-swift-the-eras-tour-onsale-explained/
- Brandur "Implementing Stripe-like Idempotency Keys in Postgres" (2017): https://brandur.org/idempotency-keys
- (supplementary) depesz "Waiting for 9.5 – Implement SKIP LOCKED": https://www.depesz.com/2014/10/10/waiting-for-9-5-implement-skip-locked-for-row-level-locks/ · PostgreSQL "Range Types: Constraints on Ranges": https://www.postgresql.org/docs/current/rangetypes.html · DynamoDB "Using time to live (TTL)": https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/TTL.html
- (considered, not cited) AWS Architecture Blog "Build a Virtual Waiting Room … at SeatGeek" (body not returned to the fetcher) · Kleppmann "How to do distributed locking" (2016; reserved for M15, not fetched) · Cockroach Labs "ACID rain" blog (still free for M17)

`mastery-11-object-storage-cdn`:
- Warfield (AWS) "Building and operating a pretty big storage system called S3" (2023): https://www.allthingsdistributed.com/2023/07/building-and-operating-a-pretty-big-storage-system.html
- Muralidhar et al. "f4: Facebook's Warm BLOB Storage System" (OSDI 2014): https://www.usenix.org/conference/osdi14/technical-sessions/presentation/muralidhar
- Fastly "Building a Fast and Reliable Purging System" (2014): https://www.fastly.com/blog/building-fast-and-reliable-purging-system (and "Over a decade later: the evolution of Instant Purge" (2025): https://www.fastly.com/blog/over-a-decade-later-evolution-of-instant-purge)
- Calder et al. "Analyzing the Performance of an Anycast CDN" (IMC 2015): https://www.microsoft.com/en-us/research/publication/analyzing-the-performance-of-an-anycast-cdn/ (PDF loads, text not extractable at spec time)
- Cloudflare "Tiered Cache Smart Topology" (2021): https://blog.cloudflare.com/tiered-cache-smart-topology/
- (supplementary) S3 "Optimizing Amazon S3 performance": https://docs.aws.amazon.com/AmazonS3/latest/userguide/optimizing-performance.html · CloudFront Origin Shield: https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/origin-shield.html · CloudFront "Pay for file invalidation": https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/PayingForInvalidation.html · Cloud CDN "Cache invalidation overview": https://docs.cloud.google.com/cdn/docs/cache-invalidation-overview
- (considered, not cited) LinkedIn "TCP over IP Anycast – Pipe dream or Reality?" (404) · Netflix Open Connect (reserved for M12, not fetched) · Facebook Haystack (OSDI 2010; still free)

`mastery-12-video-streaming`:
- Huang et al. "SVE: Distributed Video Processing at Facebook Scale" (SOSP 2017): https://www.cs.princeton.edu/~wlloyd/papers/sve-sosp17.pdf (PDF text not extractable at spec time) · summary: https://blog.acolyer.org/2017/11/27/sve-distributed-video-processing-at-facebook-scale/
- Huang, Johari, McKeown, Trunnell, Watson "A Buffer-Based Approach to Rate Adaptation" (SIGCOMM 2014): https://arxiv.org/abs/1401.2209
- Yan et al. "Learning in situ: a randomized experiment in video streaming" (Puffer, NSDI 2020): https://www.usenix.org/conference/nsdi20/presentation/yan
- Ranganathan et al. "Warehouse-Scale Video Acceleration: Co-design and Deployment in the Wild" (ASPLOS 2021): https://research.google/pubs/warehouse-scale-video-acceleration-co-design-and-deployment-in-the-wild/
- Tandon (Netflix) "Netflix content distribution through Open Connect" (APNIC Blog 2018): https://blog.apnic.net/2018/06/20/netflix-content-distribution-through-open-connect/
- (supplementary) Mux "Per-title encoding at scale" (2018): https://www.mux.com/blog/per-title-encoding-scale · Open Connect partner page: https://openconnect.netflix.com/en/ · Cloudflare Stream pricing · Mux pricing · MediaConvert pricing · S3 multipart limits (qfacts) · GCS resumable uploads · EC2 Spot interruption notices · GCE Spot VMs · Azure Media Services retirement guide
- (considered, not cited) Netflix "Per-Title Encode Optimization" (techblog 403) · Netflix "Creating Your Own EC2 Spot Market" (only mirrors found) · Open Connect Overview PDF (text not extractable) · GCP Transcoder API pricing (body not returned)

`mastery-23-overload-control`:
- Slack "Slack's Incident on 2-22-22" (2022): https://slack.engineering/slacks-incident-on-2-22-22/
- Huang et al. "Metastable Failures in the Wild" (OSDI 2022): https://www.usenix.org/conference/osdi22/presentation/huang-lexiang (abstract page loaded; PDF not read)
- Uber "Cinnamon Auto-Tuner: Adaptive Concurrency in the Wild" (2023): https://www.uber.com/blog/cinnamon-auto-tuner-adaptive-concurrency-in-the-wild/
- AWS Builders' Library "Using load shedding to avoid overload" (2019): https://aws.amazon.com/builders-library/using-load-shedding-to-avoid-overload/ (redirects to builder.aws.com)
- Google SRE Workbook "Alerting on SLOs": https://sre.google/workbook/alerting-on-slos/
- (supplementary) The Morning Paper "Fail at Scale & Controlling Queue Delay" (Maurer ACM Queue 2015 + CoDel): https://blog.acolyer.org/2015/11/19/fail-at-scale-controlling-queue-delay/ (ACM Queue original 403) · InfoQ on Netflix service-level prioritized load shedding (2024): https://www.infoq.com/news/2024/11/netflix-load-shedding/ · Envoy adaptive concurrency filter docs · OTel Collector tail sampling processor README · Cloud Run concurrency · Azure APIM backends (circuit breaker) · AWS X-Ray concepts (sampling)
- (considered, not cited; left unused by M24 too) Bronson et al. "Metastable Failures in Distributed Systems" (HotOS 2021, not fetched) · Netflix re:Invent 2021 NFX302 slides · Uber "Cinnamon: Using Century Old Tech to Build a Mean Load Shedder" and "PID Controller for Cinnamon" · Netflix techblog prioritized load shedding originals (not fetched)

`mastery-24-api-gateway-rate-limiter`:
- Stripe "Scaling your API with rate limiters" (2017): https://stripe.com/blog/rate-limiters
- Cloudflare "How we built rate limiting capable of scaling to millions of domains" (2017): https://blog.cloudflare.com/counting-things-a-lot-of-different-things/
- GitHub "How we scaled the GitHub API with a sharded, replicated rate limiter in Redis" (2021): https://github.blog/engineering/infrastructure/how-we-scaled-github-api-sharded-replicated-rate-limiter-redis/ (301 → blog.github.com)
- Databricks "High Performance Ratelimiting at Databricks" (2025): https://www.databricks.com/blog/high-performance-ratelimiting-databricks
- Uber "Uber's Rate Limiting System" (2026): https://www.uber.com/en-GB/blog/ubers-rate-limiting-system/
- (supplementary) AWS Builders' Library "Fairness in multi-tenant systems": https://aws.amazon.com/builders-library/fairness-in-multi-tenant-systems/ (redirects to builder.aws.com) · Figma "An alternative approach to rate limiting" (2017): https://www.figma.com/blog/an-alternative-approach-to-rate-limiting/ · Let's Encrypt "Scaling Our Rate Limits…" (2025): https://letsencrypt.org/2025/01/30/scaling-rate-limits/ · Envoy global rate limiting overview + HTTP rate limit filter docs · API Gateway throttling + quotas · APIM advanced request throttling · Cloud Armor rate limiting · Apigee Quota vs SpikeArrest · Kong rate limiting · Cloudflare rate limiting request rate
- (considered, not cited) Uber "From static rate limiting to intelligent load management" (search result only) · YouTube Doorman (not fetched)

### Cloud services already matrixed in depth

Aurora, RDS Multi-AZ cluster, DynamoDB Global Tables (MREC/MRSC), Azure SQL BC, Cosmos DB (single/multi-write), Spanner,
Cloud SQL, Bigtable replication, Patroni, MySQL Group Replication, Cassandra/Scylla, CockroachDB, Redis Sentinel.
New matrices may include these, but only on a **different axis** (e.g. Spanner's 2PC cost, not its replication RPO).

Partitioning axis (`mastery-01-partitioning`): DynamoDB, Aurora Limitless, Kinesis, Cosmos DB, Azure PostgreSQL elastic
clusters (Citus), Azure SQL elastic database tools, Spanner, Bigtable, Firestore, Vitess, CockroachDB, MongoDB,
Elasticsearch/OpenSearch, Kafka, Redis/Valkey Cluster. Don't re-matrix their placement, split or per-partition limits.

Caching axis (`mastery-03-caching`): ElastiCache (node-based + Serverless), DAX, MemoryDB, Azure Managed Redis, Azure Cache
for Redis (retirement dates), Cosmos DB integrated cache, Memorystore for Valkey/Redis Cluster and for Memcached,
self-hosted Redis/Valkey client-side caching, Memcached + mcrouter, Caffeine, Debezium as invalidator. Don't re-matrix
their invalidation, staleness bound, anti-stampede or cold-start behaviour (M11 should matrix CDN/edge products instead).

KV-fleet operations axis (`mastery-02-distributed-kv-store`): DynamoDB on-demand, Amazon Keyspaces, MemoryDB / ElastiCache for
Valkey (durability modes), Cosmos DB, Azure Managed Instance for Apache Cassandra, Azure Managed Redis, Bigtable, Memorystore
for Valkey, Apache Cassandra, ScyllaDB (tablets), FoundationDB, etcd. Don't re-matrix their membership/failure handling,
time-to-capacity, item limits or request pricing.

Feed building-blocks axis (`mastery-04-news-feed`): SNS → SQS fair queues, DynamoDB timeline table, ElastiCache for Valkey,
Event Hubs, Cosmos DB change feed, Azure Managed Redis, Pub/Sub, Bigtable timeline rows, Memorystore for Valkey, Kafka,
Redis/Valkey sorted sets, ScyllaDB/Cassandra timeline tables. Don't re-matrix their fan-out primitive, backlog/lag signal,
burst isolation or trim/delete semantics (M05 should matrix queue internals: offsets, retention, delivery guarantees).

Clock & id-generation axis (`mastery-07-clocks-and-ids`): Amazon Time Sync + ClockBound, Aurora/RDS PostgreSQL sequences, DynamoDB
atomic counter, Azure VM time sync, Azure SQL IDENTITY/SEQUENCE, Cosmos DB `id`/`_ts`, Spanner TrueTime + commit timestamps,
Spanner bit-reversed sequences / UUID keys, Google metadata-server NTP (leap smear), chrony/linuxptp, Snowflake-style, UUIDv7/ULID,
UUIDv4, MongoDB ObjectId, CockroachDB HLC + `unique_rowid()`. Don't re-matrix their clock bound, leap handling, id layout,
coordination or clock-fault behaviour (M08 should use them, not re-matrix; M15 owns leases/fencing).

Delivery-provider axis (`mastery-06-notification-system`): SNS (mobile push + SMS), SES, Azure Notification Hubs, Azure
Communication Services, FCM, Cloud Tasks + Pub/Sub lanes, Novu, Gorush, self-hosted MTA (Postfix); APNs and Twilio as notes.
Don't re-matrix their send quotas, priority/isolation, collapse/dedup or delivery-feedback behaviour (M24 should matrix
gateways and rate-limit products instead).

Real-time connection axis (`mastery-08-chat-system`): API Gateway WebSocket APIs, AppSync Events, AWS IoT Core (MQTT), Azure Web
PubSub, Azure SignalR Service, Cloud Run WebSockets, GKE + Envoy, Firebase Realtime Database, Firestore listeners, Centrifugo,
Socket.IO + Redis adapter, Phoenix Channels/Presence, EMQX/VerneMQ; Ably/Pusher/PubNub as notes. Don't re-matrix their connection
lifetime/limits, new-connection rate, presence, resume/ordering or per-message billing (M24 matrixes API gateways on a rate-limit
axis; M12 may use WebSocket/SSE only for player telemetry).

Isolation & concurrency-control axis (`mastery-09-isolation-levels`): Aurora/RDS PostgreSQL, Aurora/RDS MySQL, DynamoDB transactions,
Azure SQL Database, Azure Database for PostgreSQL, Cosmos DB (ETag), Spanner, AlloyDB, Firestore transactions, CockroachDB, PostgreSQL,
MySQL InnoDB, Oracle. Don't re-matrix their default/strongest level, mechanism, lost-update/write-skew behaviour, retry error or
long-transaction cost (M10 should matrix booking building blocks; M17 owns 2PC/saga products).

Booking building-blocks axis (`mastery-10-reservation-system`): Aurora/RDS PostgreSQL (unique, conditional update, EXCLUDE, SKIP LOCKED),
DynamoDB conditional writes + TTL, Cosmos DB (ETag, unique keys, TTL), Spanner, MySQL 8 InnoDB, ElastiCache/MemoryDB for Valkey lock,
Redis/Valkey Redlock, SQS FIFO (message group per event), Azure Service Bus sessions, Kafka partition per event, Virtual Waiting Room on AWS,
Azure Front Door + Queue-it, Cloud Armor + reCAPTCHA Enterprise, Cloudflare Waiting Room. Don't re-matrix their double-sale guard, hold
expiry, hot-item behaviour or booking gotcha (M15 owns lock/lease safety and fencing; M24 matrixes rate-limit products; M18 owns PSP idempotency).

CDN/edge & object-store axis (`mastery-11-object-storage-cdn`): CloudFront + Origin Shield, Azure Front Door, Cloud CDN / Media CDN, Cloudflare
Tiered Cache (Smart Topology), Fastly (Instant Purge, shielding), Varnish/ATS, S3, Azure Blob, Cloud Storage, Ceph RGW/MinIO, Cloudflare R2. Don't
re-matrix their tiering/redundancy, purge/consistency, routing/request ceiling or egress quirk (M12 should matrix video pipeline products:
MediaConvert, Transcoder API, Mux, Cloudflare Stream, Media CDN as a delivery note only).

Video pipeline axis (`mastery-12-video-streaming`): MediaConvert, Transcoder API, Azure Media Services (retired June 2024), Mux, Cloudflare Stream,
Bitmovin, FFmpeg + Shaka Packager on spot, Media CDN (delivery note). Don't re-matrix their billing unit, ladder/per-title, ingest limits or
delivery bundling (M16 should matrix job schedulers, not encoders; M14/M20 must not reuse per-minute media pricing).

Overload & SLO/trace tooling axis (`mastery-23-overload-control`): Cloud Run max concurrency, Lambda reserved concurrency, Envoy adaptive concurrency,
Netflix concurrency-limits, Azure APIM backend circuit breaker, Envoy circuit breaking + outlier detection, Resilience4j, ECS Service Connect,
CloudWatch Application Signals SLOs, Cloud Monitoring SLOs, Prometheus + Sloth/Pyrra, AWS X-Ray, Application Insights sampling, OTel Collector tail
sampling. Don't re-matrix their admission signal, breaker scope, burn-rate support or sampling mode (M24 matrixes rate-limit/quota products: API
Gateway throttling, APIM rate-limit, Cloud Armor; M14 owns metrics-store pricing/cardinality).

Rate-limit & quota axis (`mastery-24-api-gateway-rate-limiter`): API Gateway throttling + usage plans, AWS WAF rate-based rules, APIM
`rate-limit-by-key`/`quota-by-key` (+ `llm-token-limit`), Azure Front Door WAF rate limiting, Cloud Armor throttle/rate-based ban, Apigee
SpikeArrest + Quota, Envoy local + global rate limit (Lyft ratelimit, RLQS), Kong rate limiting, Cloudflare rate limiting rules, DIY Redis
(Lua / GCRA). Don't re-matrix their algorithm, counter scope, vendor accuracy, failure mode or cost-weighting.

---

## Blind-Spot Coverage Map

| Mandatory area | Primary modules | Also exercised in |
|---|---|---|
| Storage internals (LSM/B-tree, WAL, compaction, columnar) | M13, M21 | M02, M14, M22 |
| Distributed txns, isolation, consensus (Raft/Paxos, 2PC, Sagas, fencing) | M09, M15, M17 | M10, M16, M18 |
| Event streaming & Kafka (log compaction, EOS, CDC, backpressure, outbox) | M05, M19 | M06, M17, M20, M22 |
| Caching & edge/CDN (invalidation, thundering herd, hot keys, edge routing) | M03, M11 | M04, M08, M12 |
| Observability & overload (RED/USE, tracing, shedding, breakers, adaptive concurrency, retry storms) | M23 | M06, M14, M24 |

---

# Tier 1: High-ROI Interview Core

## M01 · Sharding, Rebalancing & Hot Partitions

- **ID / slug:** `mastery-01-partitioning`
- **Type:** Primitive → pressured by **M02**
- **Synthesized sources:** DDIA 2nd Ed **Ch 7** (key-range vs hash sharding, rebalancing strategies, secondary indexes local vs global, request routing) · Alex Xu SDI Vol 1 **Ch 5** (Consistent Hashing, virtual nodes) · Vitillo UDS **Ch 16** (Partitioning) · Petrov *Database Internals* **Ch 13** (partitioning & consistent hashing sections)
- **3-Lens angle:**
  - **FAANG:** A single celebrity key at 1M QPS pins one shard. Teach key salting/splitting and adaptive capacity, not "add more shards".
  - **Data/Infra:** Time-range partitioning makes "now" the permanent hot partition; global secondary indexes update asynchronously and lag.
  - **SaaS:** Shard by `tenant_id` and the one whale tenant outgrows its shard. A bigger Postgres box often beats sharding below a few TB.
- **Simulator concept:** A key ring where you choose mod-N / range / consistent hashing, set vnodes and Zipf skew, then add or remove a node and watch % of keys moved, max/mean shard load and hot-shard saturation.
- **Overlap boundary:** Copies per partition, quorums, hinted handoff and "a hot key is hot on every replica" are done (B2). Teach how *load* spreads across partitions and how to split hot keys, not how copies are kept.
- **Ready-to-run command:**
```
/new-chapter-spec mastery-01-partitioning Sharding, rebalancing and hot partitions: mod-N vs key-range vs hash partitioning, consistent hashing with virtual nodes, rebalancing strategies (fixed partition count, dynamic split/merge, proportional to nodes), local vs global secondary indexes, request routing, hot-key salting and splitting, tenant-based sharding and the whale-tenant problem. Sources: DDIA 2nd Ed Ch 7 Sharding; Alex Xu SDI Vol 1 Ch 5 Consistent Hashing; Vitillo Understanding Distributed Systems Ch 16 Partitioning; Petrov Database Internals Ch 13 (partitioning and consistent hashing). Overlap boundary: do not re-teach replication, quorums, hinted handoff or the hot-key-on-every-replica lesson already in ddia-05-replication and ddia-06-replication; do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries/jitter as readings.
```

## M02 · Design a Distributed Key-Value Store

- **ID / slug:** `mastery-02-distributed-kv-store`
- **Type:** Case Study → pressures **M01** (and B2)
- **Synthesized sources:** Alex Xu SDI Vol 1 **Ch 6** (Design a Key-Value Store) · Petrov **Ch 9** (Failure Detection: phi-accrual), **Ch 12** (Anti-Entropy & Dissemination: gossip, Merkle trees) · DDIA 2nd Ed **Ch 7** (rebalancing in practice)
- **3-Lens angle:**
  - **FAANG:** DynamoDB-scale request routers, automatic partition splits, and per-tenant fairness on shared storage nodes.
  - **Data/Infra:** Bootstrapping a new node streams terabytes; throttle it too low and joining takes days, too high and client p99 suffers.
  - **SaaS:** The right answer is usually "use DynamoDB/Redis". The skill is justifying build vs buy with numbers.
- **Simulator concept:** An 8-node gossiping ring: add a node and tune the bootstrap stream throttle (time-to-join vs client p99), tune gossip fan-out/interval (convergence rounds ≈ log_f N) and the phi threshold (detection time vs false-suspicion rate).
- **Overlap boundary:** W/R/N, sloppy quorums, PBS, tombstones/`gc_grace`, LWW conflicts are done (B2) and are treated as given. Focus on membership, failure detection, bootstrap/streaming, Merkle-repair bandwidth and per-node capacity planning.
- **Ready-to-run command:**
```
/new-chapter-spec mastery-02-distributed-kv-store Case study: design a Dynamo-style distributed key-value store, focused on cluster membership and gossip convergence, phi-accrual failure detection, node bootstrap and data streaming impact on p99, Merkle-tree anti-entropy bandwidth, request routing, per-node capacity planning, and build-vs-buy vs DynamoDB/Redis. Sources: Alex Xu SDI Vol 1 Ch 6 Design a Key-Value Store; Petrov Database Internals Ch 9 Failure Detection and Ch 12 Anti-Entropy and Dissemination; DDIA 2nd Ed Ch 7 rebalancing. Pairs with mastery-01-partitioning. Overlap boundary: treat W/R/N quorums, sloppy quorum, hinted handoff, PBS staleness, tombstone gc_grace and LWW conflicts as already taught in ddia-06-replication (reference, don't re-derive); RFC flaws must not be retry storms, LWW or repair cadence; do not reuse Dynamo paper, Discord trillions, GitHub 2018, Cloudflare 2020 or AWS retries as readings.
```

## M03 · Caching Patterns, Invalidation & Stampedes

- **ID / slug:** `mastery-03-caching`
- **Type:** Primitive → pressured by **M04**
- **Synthesized sources:** Vitillo UDS **Ch 20** (Caching) and **Ch 14** (HTTP Caching) · *Release It!* 2nd Ed **Ch 4** (Dogpile, Self-Denial Attacks) · Alex Xu SDI Vol 1 **Ch 1** (cache tier considerations) · DDIA 2nd Ed **Ch 12** (caches as derived data kept fresh by CDC)
- **3-Lens angle:**
  - **FAANG:** Memcache-style leases, regional invalidation pipelines and per-host L1 caches to absorb a 1M QPS hot key.
  - **Data/Infra:** A cache is a derived view. Invalidate it from the DB's change stream rather than from app code paths that can be skipped.
  - **SaaS:** Cache-aside on Redis with TTL + jitter covers most needs. Know the set-after-delete race that serves stale prices.
- **Simulator concept:** Client → app → cache → DB with skew, TTL and hit-ratio controls; trigger mass expiry or a cache-node flush and watch DB QPS spike, then toggle request coalescing, leases / stale-while-revalidate and TTL jitter to flatten it, plus a stale-read counter for the invalidate-vs-fill race.
- **Overlap boundary:** Replica staleness and read-your-writes are done (B1). Here staleness comes from the cache-vs-DB race and TTLs, not replication. CDN/edge tiers are reserved for M11.
- **Ready-to-run command:**
```
/new-chapter-spec mastery-03-caching Caching patterns and invalidation: cache-aside vs read-through vs write-through vs write-behind, TTL and jitter, invalidation races (set-after-delete, concurrent fill), thundering herd / cache stampede, request coalescing, leases and stale-while-revalidate, hot keys and local L1 caches, cache warm-up after flush, CDC-driven invalidation. Sources: Vitillo Understanding Distributed Systems Ch 20 Caching and Ch 14 HTTP Caching; Nygard Release It! 2nd Ed Ch 4 (Dogpile, Self-Denial Attacks); Alex Xu SDI Vol 1 Ch 1 cache tier; DDIA 2nd Ed Ch 12 derived data. Overlap boundary: replica lag and read-your-writes are covered in ddia-05-replication, so staleness here must come from cache/DB races and TTLs; CDN and edge tiers are reserved for mastery-11-object-storage-cdn; do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.
```

## M04 · Design a News Feed / Timeline

- **ID / slug:** `mastery-04-news-feed`
- **Type:** Case Study → pressures **M03**
- **Synthesized sources:** Alex Xu SDI Vol 1 **Ch 11** (Design a News Feed System) · DDIA 2nd Ed **Ch 2** (social-network home-timeline case study: fan-out cost) · Vitillo UDS **Ch 23** (Messaging, for fan-out workers)
- **3-Lens angle:**
  - **FAANG:** A 100M-follower account makes fan-out-on-write impossible; hybrid fan-out with a celebrity threshold is the core design call.
  - **Data/Infra:** Fan-out workers are a stream job. A celebrity post is a backlog spike, and feed freshness is the consumer-lag SLO.
  - **SaaS:** A B2B activity feed with fan-out-on-read in SQL works up to millions of users. Don't build Twitter.
- **Simulator concept:** Set post rate, a Pareto follower distribution and the celebrity threshold; watch fan-out writes/s, timeline-cache memory, feed read p99 and fan-out queue lag when a celebrity posts.
- **Overlap boundary:** Stampede/coalescing mechanics are M03 and are used, not re-derived. Focus on the fan-out cost model, timeline-cache sizing and ranking/merge at read time.
- **Ready-to-run command:**
```
/new-chapter-spec mastery-04-news-feed Case study: design a news feed / home timeline: fan-out on write vs fan-out on read vs hybrid with a celebrity threshold, timeline cache sizing (IDs only vs hydrated), feed read-time merge and ranking, fan-out worker backlog when a high-follower account posts, deletes/edits propagation, pagination cursors. Sources: Alex Xu SDI Vol 1 Ch 11 Design a News Feed System; DDIA 2nd Ed Ch 2 social-network timeline case study; Vitillo Understanding Distributed Systems Ch 23 Messaging. Pairs with mastery-03-caching: reuse its stampede and coalescing mechanics without re-deriving them. Overlap boundary: no replication-lag or read-your-writes flaws (ddia-05-replication), no retry-storm flaw (ddia-06-replication); do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.
```

## M05 · Logs, Queues & Kafka Fundamentals

- **ID / slug:** `mastery-05-logs-and-queues`
- **Type:** Primitive → pressured by **M06**
- **Synthesized sources:** DDIA 2nd Ed **Ch 12** (message brokers vs log-based brokers, partitions, offsets, consumer lag) · Alex Xu SDI Vol 2 **Ch 4** (Distributed Message Queue) · Vitillo UDS **Ch 23** (Messaging) · *Release It!* **Ch 5** (Create Back Pressure, Decoupling Middleware)
- **3-Lens angle:**
  - **FAANG:** Trillions of messages/day: partition-count limits, consumer-group rebalance storms and ISR shrink under broker loss.
  - **Data/Infra:** Retention is your replay budget, and consumer lag is the freshness SLO for every downstream table.
  - **SaaS:** SQS/Pub/Sub plus a DLQ is usually enough. Kafka's ops cost needs a replay or ordering requirement to justify it.
- **Simulator concept:** Producers → topic with P partitions → consumer group with C consumers; vary produce rate, per-message cost and key skew, then kill a consumer (rebalance pause), inject a poison message (partition stalls without a DLQ) or drop ISR with `acks=1` (data-loss window).
- **Overlap boundary:** Per-partition leader/follower replication is B1 and is referenced only. Exactly-once, transactions, log compaction and CDC are reserved for M19. "Adding partitions remaps `murmur2(key) % P` and breaks per-key ordering" (the mod-N problem in Kafka) is already covered as a matrix note in M01: reference it in one line, don't re-teach it.
- **Ready-to-run command:**
```
/new-chapter-spec mastery-05-logs-and-queues Logs and queues fundamentals with Kafka as the reference: queue vs log semantics, partitions and per-key ordering, consumer groups and rebalancing (eager vs cooperative), offset commit timing and at-most-once vs at-least-once, acks / ISR / min.insync.replicas, retention as replay budget, consumer lag, backpressure, poison pills and DLQs, SQS/Pub/Sub vs Kafka. Sources: DDIA 2nd Ed Ch 12 Stream Processing (message brokers and log-based brokers); Alex Xu SDI Vol 2 Ch 4 Distributed Message Queue; Vitillo Understanding Distributed Systems Ch 23 Messaging; Nygard Release It! 2nd Ed Ch 5 (Back Pressure, Decoupling Middleware). Overlap boundary: leader/follower failover mechanics are in ddia-05-replication (reference only); exactly-once semantics, Kafka transactions, log compaction, CDC and outbox are reserved for mastery-17 and mastery-19; "adding partitions remaps hash(key) % P and breaks per-key ordering" is already covered in mastery-01-partitioning (reference in one line, don't re-teach); do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.
```

## M06 · Design a Notification System

- **ID / slug:** `mastery-06-notification-system`
- **Type:** Case Study → pressures **M05**
- **Synthesized sources:** Alex Xu SDI Vol 1 **Ch 10** (Design a Notification System) · *Release It!* **Ch 4** (Integration Points, Unbalanced Capacities) · Vitillo UDS **Ch 27** (Downstream Resiliency, for third-party providers)
- **3-Lens angle:**
  - **FAANG:** A billion-push broadcast must not delay 2FA codes. Priority lanes and per-provider quotas are the design.
  - **Data/Infra:** Delivery, open and bounce events form an analytics funnel; at-least-once delivery means dedup at both send and count time.
  - **SaaS:** Use SNS/Twilio/SendGrid. Your design is preferences, idempotency keys and not emailing the same user 5×.
- **Simulator concept:** A marketing blast and OTP traffic share one queue to APNs/FCM; provider throttling (HTTP 429) builds backlog and OTP p99 explodes from head-of-line blocking, until you toggle priority lanes, per-provider rate limits and a dedup window.
- **Overlap boundary:** Consumer groups, offsets and DLQs are M05 and are used. Non-idempotent multi-layer retries with fixed delay were the B2 RFC flaw. Here the flaws are priority isolation, provider quotas and dedup across at-least-once hops.
- **Ready-to-run command:**
```
/new-chapter-spec mastery-06-notification-system Case study: design a multi-channel notification system (push, SMS, email): priority lanes (OTP vs marketing), head-of-line blocking, third-party provider quotas and 429 handling, dedup keys across at-least-once hops, user preferences and quiet hours, template rendering, delivery tracking and analytics funnel, broadcast fan-out. Sources: Alex Xu SDI Vol 1 Ch 10 Design a Notification System; Nygard Release It! 2nd Ed Ch 4 (Integration Points, Unbalanced Capacities); Vitillo Understanding Distributed Systems Ch 27 Downstream Resiliency. Pairs with mastery-05-logs-and-queues: reuse its consumer-group/DLQ model. Overlap boundary: the "non-idempotent retries at multiple layers with fixed delay" flaw is already used in ddia-06-replication, so pick different RFC flaws; do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.
```

## M07 · Clocks, Ordering & ID Generation

- **ID / slug:** `mastery-07-clocks-and-ids`
- **Type:** Primitive → pressured by **M08**
- **Synthesized sources:** DDIA 2nd Ed **Ch 9** (unreliable clocks, monotonic vs time-of-day) and **Ch 10** (ordering, Lamport timestamps) · Alex Xu SDI Vol 1 **Ch 7** (Unique ID Generator) · Vitillo UDS **Ch 8** (Time)
- **3-Lens angle:**
  - **FAANG:** Spanner's TrueTime trades commit wait for external consistency; HLCs give causal order without atomic clocks.
  - **Data/Infra:** Event time vs processing time; time-sortable IDs make range scans and partition pruning cheap.
  - **SaaS:** UUIDv4 primary keys fragment B-tree indexes; UUIDv7 or bigserial keeps inserts append-only.
- **Simulator concept:** Three ID-generator nodes with a clock-skew slider and an "NTP steps back 2 s" event; compare Snowflake, UUIDv4, UUIDv7, DB sequence and HLC for duplicate IDs, ordering violations, index page splits and the throughput ceiling of a central sequence.
- **Overlap boundary:** "LWW on skewed wall clocks loses writes" is done (B1, B2). Focus on ID generation, clock rollback, causal ordering (Lamport/vector/HLC) and index locality.
- **Ready-to-run command:**
```
/new-chapter-spec mastery-07-clocks-and-ids Clocks, ordering and unique ID generation: time-of-day vs monotonic clocks, NTP skew and step-backs, Lamport clocks, vector clocks, hybrid logical clocks, TrueTime and commit wait, Snowflake IDs and clock rollback, UUIDv4 vs UUIDv7 vs ULID vs DB sequences, index locality and B-tree page splits from random keys, per-entity sequence numbers. Sources: DDIA 2nd Ed Ch 9 (unreliable clocks) and Ch 10 (ordering guarantees, Lamport timestamps); Alex Xu SDI Vol 1 Ch 7 Design a Unique ID Generator; Vitillo Understanding Distributed Systems Ch 8 Time. Overlap boundary: last-write-wins on skewed wall clocks is already taught in ddia-05-replication and ddia-06-replication, so do not use it as an RFC flaw or headline; linearizability and consensus are reserved for mastery-15-consensus; do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.
```

## M08 · Design a Chat System

- **ID / slug:** `mastery-08-chat-system`
- **Type:** Case Study → pressures **M07**
- **Synthesized sources:** Alex Xu SDI Vol 1 **Ch 12** (Design a Chat System) · Vitillo UDS **Ch 18** (Network Load Balancing, long-lived connections) and **Ch 4** (Discovery) · DDIA 2nd Ed **Ch 10** (ordering)
- **3-Lens angle:**
  - **FAANG:** Millions of WebSocket connections per gateway fleet. A deploy that drops them causes a reconnect storm against auth and presence.
  - **Data/Infra:** The message store is append-heavy and range-read by channel (a preview of LSM in M13); retention and search indexing hang off it.
  - **SaaS:** A Slack-like B2B app should start on managed pub/sub (Ably/Pusher/AppSync) and own only storage and permissions.
- **Simulator concept:** A gateway fleet holding N connections; kill or redeploy a gateway and watch the reconnect storm hit auth/presence, then toggle jittered reconnect, connection draining and presence-fan-out limits against a group-size slider.
- **Overlap boundary:** ID and ordering math is M07 and is used. Generic stampede math is M03. Focus on long-lived connections, per-channel ordering, offline sync cursors and presence cost.
- **Ready-to-run command:**
```
/new-chapter-spec mastery-08-chat-system Case study: design a 1:1 and group chat system: WebSocket gateway fleet and connection routing, reconnect storms on deploy or gateway failure, connection draining, per-channel ordering with sequence numbers, delivery and read receipts, offline sync with cursors, presence fan-out cost by group size, message store schema and retention, managed pub/sub vs self-hosted. Sources: Alex Xu SDI Vol 1 Ch 12 Design a Chat System; Vitillo Understanding Distributed Systems Ch 18 Network Load Balancing and Ch 4 Discovery; DDIA 2nd Ed Ch 10 ordering. Pairs with mastery-07-clocks-and-ids: reuse its ID/ordering schemes without re-deriving them. Overlap boundary: generic cache-stampede math is in mastery-03-caching; Discord's Cassandra-to-Scylla story is already a reading in ddia-06-replication, so pick other sources; do not reuse GitHub 2018, Cloudflare 2020, Dynamo or AWS retries.
```

## M09 · Transactions & Isolation Levels

- **ID / slug:** `mastery-09-isolation-levels`
- **Type:** Primitive → pressured by **M10**
- **Synthesized sources:** DDIA 2nd Ed **Ch 8** (Transactions: weak isolation, lost updates, write skew, phantoms, serializability, SSI) · Petrov **Ch 5** (Transaction Processing & Recovery: concurrency control, MVCC, 2PL) · Vitillo UDS **Ch 12** (Transactions)
- **3-Lens angle:**
  - **FAANG:** Serializable at global scale (Spanner/CockroachDB) moves the problem to abort rates and retry loops under contention.
  - **Data/Infra:** Long analytical transactions pin MVCC snapshots, so dead tuples pile up, vacuum falls behind and OLTP slows.
  - **SaaS:** Postgres defaults to Read Committed; an ORM read-modify-write loses updates. `SELECT … FOR UPDATE` or SERIALIZABLE-with-retry fixes it.
- **Simulator concept:** Two-transaction timelines over an on-call roster and seat table; pick the isolation level and contention, and count lost updates, write skew and phantoms against abort/retry rate and throughput for 2PL vs SSI.
- **Overlap boundary:** Replication consistency models (RYW, monotonic reads, quorums) are B1/B2. Distributed transactions are M17. This is single-database concurrency control only.
- **Ready-to-run command:**
```
/new-chapter-spec mastery-09-isolation-levels Transactions and isolation levels in a single database: read committed, snapshot isolation / repeatable read, serializable (2PL vs SSI), lost updates, read skew, write skew, phantoms, materializing conflicts, SELECT FOR UPDATE, optimistic version checks, abort and retry under contention, MVCC snapshot bloat and vacuum, real defaults per engine (Postgres, MySQL InnoDB, Oracle, SQL Server, Spanner, CockroachDB). Sources: DDIA 2nd Ed Ch 8 Transactions; Petrov Database Internals Ch 5 Transaction Processing and Recovery (concurrency control, MVCC); Vitillo Understanding Distributed Systems Ch 12 Transactions. Overlap boundary: replication consistency (read-your-writes, monotonic reads, quorums) is in ddia-05/ddia-06; distributed transactions (2PC, sagas, outbox) are reserved for mastery-17; do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.
```

## M10 · Design a Ticketing / Reservation System

- **ID / slug:** `mastery-10-reservation-system`
- **Type:** Case Study → pressures **M09**
- **Synthesized sources:** Alex Xu SDI Vol 2 **Ch 7** (Hotel Reservation System) · DDIA 2nd Ed **Ch 8** (write skew, materializing conflicts) · *Software Architecture: The Hard Parts* **Ch 9** (Data Ownership)
- **3-Lens angle:**
  - **FAANG:** A stadium on-sale is billions of requests for ~70k seats. A virtual waiting room is admission control, not a UI nicety.
  - **Data/Infra:** Inventory syndicated to partner channels (OTAs) is eventually consistent; reconciliation and overbooking policy are business decisions.
  - **SaaS:** A unique constraint plus `FOR UPDATE SKIP LOCKED` beats a Redis distributed lock for a booking app.
- **Simulator concept:** An on-sale for N seats with an arrival spike; switch between optimistic version check, `SELECT FOR UPDATE`, Redis lock with TTL, a single-writer queue and a waiting room, and watch double bookings, abort rate, lock-wait p99 and seats stranded in expired holds.
- **Overlap boundary:** Multi-region LWW oversell and escrow are done (B2). Keep this single-region and focus on in-database concurrency, hold expiry, API idempotency keys and admission control.
- **Ready-to-run command:**
```
/new-chapter-spec mastery-10-reservation-system Case study: design a ticketing / hotel reservation system that never double-books: inventory holds with TTL, optimistic vs pessimistic concurrency, unique constraints, SKIP LOCKED queues, Redis-lock pitfalls, idempotency keys on the reserve API, virtual waiting room for on-sale spikes, overbooking policy, partner-channel inventory sync and reconciliation. Sources: Alex Xu SDI Vol 2 Ch 7 Hotel Reservation System; DDIA 2nd Ed Ch 8 (write skew, materializing conflicts); Ford et al. Software Architecture: The Hard Parts Ch 9 Data Ownership. Pairs with mastery-09-isolation-levels: apply its anomalies, don't re-derive them. Overlap boundary: multi-region LWW inventory oversell, CRDT counters and escrow are already in ddia-06-replication, so stay single-region; no retry-storm flaw; do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.
```

## M11 · Object Storage, CDN & Edge Routing

- **ID / slug:** `mastery-11-object-storage-cdn`
- **Type:** Primitive → pressured by **M12**
- **Synthesized sources:** Vitillo UDS **Ch 15** (Content Delivery Networks), **Ch 17** (File Storage), **Ch 18** (Network Load Balancing: DNS, anycast) · Alex Xu SDI Vol 2 **Ch 9** (S3-like Object Storage) · Google SRE **Ch 19** (Load Balancing at the Frontend)
- **3-Lens angle:**
  - **FAANG:** Anycast plus an origin shield gives 95%+ offload; a global purge or an edge PoP failure decides whether origin survives.
  - **Data/Infra:** Object stores are the lake's foundation: per-prefix request limits, small-file overhead and erasure coding vs replication cost.
  - **SaaS:** S3 + CloudFront with signed URLs; egress is often the biggest line on the bill.
- **Simulator concept:** Users in three regions → edge PoPs → regional shield → origin; tune catalog Zipf, edge cache size and TTL, then toggle origin shield, fire a global purge or fail an edge (GeoDNS TTL vs anycast reroute) and watch origin egress, hit ratio, TTFB p95 and $/month.
- **Overlap boundary:** In-app stampede and invalidation races are M03. Focus on tiered hit-ratio math, purge blast radius, edge routing and storage durability (EC vs replication).
- **Ready-to-run command:**
```
/new-chapter-spec mastery-11-object-storage-cdn Object storage, CDN and edge routing: object store design (metadata vs data plane, erasure coding vs replication, multipart upload, per-prefix request limits), CDN tiers (edge, regional shield, origin), cache keys and hit-ratio math, purge and invalidation blast radius, GeoDNS vs anycast routing and failover, signed URLs, egress cost modelling. Sources: Vitillo Understanding Distributed Systems Ch 15 CDNs, Ch 17 File Storage, Ch 18 Network Load Balancing; Alex Xu SDI Vol 2 Ch 9 S3-like Object Storage; Google SRE book Ch 19 Load Balancing at the Frontend. Overlap boundary: application-level cache stampedes and invalidation races are in mastery-03-caching, so focus on tiered CDN behaviour, routing and durability; do not reuse GitHub 2018, Cloudflare 2020 Byzantine failure, Dynamo, Discord trillions or AWS retries as readings.
```

## M12 · Design a Video Streaming Platform

- **ID / slug:** `mastery-12-video-streaming`
- **Type:** Case Study → pressures **M11**
- **Synthesized sources:** Alex Xu SDI Vol 1 **Ch 14** (Design YouTube) · DDIA 2nd Ed **Ch 11** (Batch Processing: workflow DAGs, idempotent outputs) · Vitillo UDS **Ch 15** (CDNs)
- **3-Lens angle:**
  - **FAANG:** ISP-embedded caches serve the popular head; the long tail goes to origin. Rendition count × catalog size drives storage cost.
  - **Data/Infra:** Transcoding is a DAG of batch tasks on preemptible workers; outputs must be idempotent so retries don't corrupt manifests.
  - **SaaS:** Use Mux / Cloudflare Stream / MediaConvert. The design question is cost per minute delivered.
- **Simulator concept:** Upload → transcode workers → storage → CDN; tune uploads/min, renditions, workers and spot-interruption rate on the ingest side, and popularity skew on the view side, then watch transcode queue time, rebuffer ratio and monthly egress cost.
- **Overlap boundary:** CDN tier math is M11 and is reused. Focus on resumable upload, the transcoding DAG, adaptive bitrate and the head/tail split.
- **Ready-to-run command:**
```
/new-chapter-spec mastery-12-video-streaming Case study: design a video upload and streaming platform: resumable/multipart upload, transcoding DAG on preemptible workers with idempotent outputs, rendition ladder and adaptive bitrate (HLS/DASH), manifest consistency, popular-head vs long-tail delivery (CDN vs origin), storage and egress cost per minute, managed-service alternatives. Sources: Alex Xu SDI Vol 1 Ch 14 Design YouTube; DDIA 2nd Ed Ch 11 Batch Processing (workflows, idempotent outputs); Vitillo Understanding Distributed Systems Ch 15 CDNs. Pairs with mastery-11-object-storage-cdn: reuse its tiered hit-ratio model without re-deriving it. Overlap boundary: no replication, retry-storm or LWW flaws; do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.
```

---

# Tier 2: Staff & Workplace Deep-Dives

## M13 · Storage Engines: LSM vs B-Tree, WAL, Compaction

- **ID / slug:** `mastery-13-storage-engines`
- **Type:** Primitive → pressured by **M14**
- **Synthesized sources:** DDIA 2nd Ed **Ch 4** (Storage and Retrieval: SSTables, LSM-trees, B-trees, comparison) · Petrov **Ch 2 & 4** (B-Tree basics, implementing B-Trees), **Ch 5** (WAL, buffer management, recovery), **Ch 7** (Log-Structured Storage: compaction, amplification, Bloom filters)
- **3-Lens angle:**
  - **FAANG:** RocksDB-backed MySQL (MyRocks) cut storage roughly in half vs InnoDB at Meta; the cost is compaction CPU and read amplification.
  - **Data/Infra:** Compaction debt causes L0 write stalls; tombstone-heavy range scans and leveled-vs-tiered choice set your SSD wear.
  - **SaaS:** Postgres is B-tree + heap + WAL. Checkpoint spikes, `full_page_writes` and autovacuum lag are your actual "storage engine" problems.
- **Simulator concept:** Drive a write-heavy workload into LSM or B-tree; tune write rate, read/write mix, value size, compaction strategy and compaction I/O budget, and watch L0 file count hit the write-stall threshold alongside read, write and space amplification.
- **Overlap boundary:** Tombstone `gc_grace` resurrection is B2. Here tombstones matter for scan cost and compaction, not repair. No replication.
- **Ready-to-run command:**
```
/new-chapter-spec mastery-13-storage-engines Storage engine internals: LSM-trees vs B-trees, memtable/SSTable lifecycle, leveled vs size-tiered vs universal compaction, read/write/space amplification, Bloom filters, write stalls from compaction debt, tombstone scan cost, WAL and fsync/group commit, checkpoints and torn-page protection, B-tree page splits and fill factor, MVCC heap bloat and vacuum. Sources: DDIA 2nd Ed Ch 4 Storage and Retrieval; Petrov Database Internals Ch 2 and Ch 4 (B-Trees), Ch 5 (WAL, buffer management, recovery), Ch 7 Log-Structured Storage. Overlap boundary: tombstone gc_grace resurrection and anti-entropy are in ddia-06-replication, so tombstones here are about read cost and compaction only; no replication content; do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.
```

## M14 · Design a Metrics / Time-Series Store

- **ID / slug:** `mastery-14-metrics-tsdb`
- **Type:** Case Study → pressures **M13**
- **Synthesized sources:** Alex Xu SDI Vol 2 **Ch 5** (Metrics Monitoring and Alerting System) · Petrov **Ch 7** (log-structured storage) · Google SRE **Ch 6** (Monitoring Distributed Systems)
- **3-Lens angle:**
  - **FAANG:** Billions of active series: in-memory compressed recent blocks (Gorilla-style), with downsampled long-term storage.
  - **Data/Infra:** Label cardinality is the capacity unit. One `user_id` label can OOM the ingesters.
  - **SaaS:** Prometheus + remote write, or a vendor billed per custom metric. Cardinality is also your bill.
- **Simulator concept:** Hosts × metrics × label-cardinality sliders feed ingesters; add a high-cardinality label and watch active series and memory blow past the limit, then tune downsampling/retention against storage cost and query latency.
- **Overlap boundary:** LSM mechanics are M13 and are reused. Observability *practice* (RED/USE, SLO burn alerts, tracing) is M23. This module is about building the storage system.
- **Ready-to-run command:**
```
/new-chapter-spec mastery-14-metrics-tsdb Case study: design a metrics monitoring and time-series storage system: push vs pull collection, ingestion path and sharding by series, label cardinality as the capacity unit, delta-of-delta and XOR compression, in-memory head block and LSM-style persistence, downsampling and retention tiers, query fan-out, alert evaluation at scale, vendor cost per series. Sources: Alex Xu SDI Vol 2 Ch 5 Metrics Monitoring and Alerting System; Petrov Database Internals Ch 7 Log-Structured Storage; Google SRE book Ch 6 Monitoring Distributed Systems. Pairs with mastery-13-storage-engines: reuse its compaction/amplification model. Overlap boundary: RED/USE methodology, SLO burn-rate alerting and tracing are reserved for mastery-23-overload-control; do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.
```

## M15 · Consensus, Leases & Fencing (Raft)

- **ID / slug:** `mastery-15-consensus`
- **Type:** Primitive → pressured by **M16**
- **Synthesized sources:** DDIA 2nd Ed **Ch 9** (process pauses, fencing tokens) and **Ch 10** (linearizability, consensus, coordination services) · Petrov **Ch 10** (Leader Election), **Ch 14** (Consensus: Paxos, Raft, ZAB) · Vitillo UDS **Ch 9–10** (Leader Election, Raft replication) · Google SRE **Ch 23** (Managing Critical State)
- **3-Lens angle:**
  - **FAANG:** A Paxos group per data split (Spanner) and Chubby-style lock services; cross-region quorums cost one RTT per commit.
  - **Data/Infra:** Kafka moved from ZooKeeper to KRaft; controller election time bounds partition-leadership recovery.
  - **SaaS:** Don't implement consensus. Use etcd or a DB row lock with a fencing token, and know why Redlock alone isn't safe.
- **Simulator concept:** A 5-node Raft cluster: kill the leader, partition it, pause it past its lease or drift its clock; toggle lease reads vs ReadIndex and storage-side fencing, and count election time, write unavailability, stale reads and zombie-leader writes.
- **Overlap boundary:** Naive vs quorum failover arbiters, split brain from missing fencing and Cloudflare 2020 are B1/B2. Go inside the protocol: terms, log matching, commit index, lease-read safety and membership changes.
- **Ready-to-run command:**
```
/new-chapter-spec mastery-15-consensus Consensus, linearizability, leases and fencing: Raft leader election, terms, log replication and commit index, election timeout tuning, lease-based reads vs ReadIndex, clock drift and process pauses breaking leases, fencing tokens enforced at the storage layer, membership changes (joint consensus), 3 vs 5 voters and cross-region quorums, Paxos/ZAB comparison, coordination services (etcd, ZooKeeper, Chubby), Redlock pitfalls. Sources: DDIA 2nd Ed Ch 9 (process pauses, fencing tokens) and Ch 10 Consistency and Consensus; Petrov Database Internals Ch 10 Leader Election and Ch 14 Consensus; Vitillo Understanding Distributed Systems Ch 9 Leader Election and Ch 10 Replication; Google SRE book Ch 23 Managing Critical State. Overlap boundary: split brain from naive failover and quorum-based failover arbiters are already in ddia-05/ddia-06, so go inside the protocol instead; do not reuse Cloudflare 2020, GitHub 2018, Dynamo, Discord trillions or AWS retries as readings.
```

## M16 · Design a Distributed Job Scheduler

- **ID / slug:** `mastery-16-job-scheduler`
- **Type:** Case Study → pressures **M15**
- **Synthesized sources:** Google SRE **Ch 24** (Distributed Periodic Scheduling with Cron) · DDIA 2nd Ed **Ch 10** (coordination services) · Vitillo UDS **Ch 9** (Leader Election)
- **3-Lens angle:**
  - **FAANG:** Paxos-backed cron that records launch intent before launching, so a failover never double-launches or skips.
  - **Data/Infra:** Airflow-style DAG schedulers: backfills and catch-up runs after an outage stampede the warehouse.
  - **SaaS:** Postgres `SKIP LOCKED` job tables or a cloud scheduler; idempotent jobs matter more than exactly-once launch.
- **Simulator concept:** N scheduler replicas + workers + a downstream DB; use a TTL lock without fencing, pause the holder past the TTL and watch double execution, then toggle fencing, launch jitter and catch-up policy (run all / latest only / skip) against duplicate runs, missed runs and downstream peak QPS.
- **Overlap boundary:** Raft internals are M15 and are used as a black box. Focus on launch semantics, idempotent jobs, the top-of-hour herd and catch-up policy.
- **Ready-to-run command:**
```
/new-chapter-spec mastery-16-job-scheduler Case study: design a distributed job scheduler / distributed cron: leader-elected scheduler, recording launch intent before launch, at-least-once launch plus idempotent jobs, lock TTLs vs process pauses and fencing, top-of-the-hour thundering herd and launch jitter, catch-up/backfill policy after outages, sharded schedules, DAG dependencies (Airflow-style), Postgres SKIP LOCKED and cloud scheduler alternatives. Sources: Google SRE book Ch 24 Distributed Periodic Scheduling with Cron; DDIA 2nd Ed Ch 10 coordination services; Vitillo Understanding Distributed Systems Ch 9 Leader Election. Pairs with mastery-15-consensus: use Raft as a black box, don't re-derive it. Overlap boundary: no replication failover or retry-storm flaws (ddia-05/ddia-06); do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.
```

## M17 · Distributed Transactions: 2PC, Sagas, Outbox

- **ID / slug:** `mastery-17-distributed-transactions`
- **Type:** Primitive → pressured by **M18**
- **Synthesized sources:** DDIA 2nd Ed **Ch 8** (distributed transactions, 2PC, XA) · Petrov **Ch 13** (2PC, 3PC, Calvin, Spanner, Percolator) · Vitillo UDS **Ch 12–13** (Transactions; Asynchronous Transactions: outbox, sagas, isolation) · *Software Architecture: The Hard Parts* **Ch 11** (Managing Distributed Workflows) and **Ch 12** (Transactional Sagas)
- **3-Lens angle:**
  - **FAANG:** Spanner runs 2PC over Paxos groups, so coordinator failure doesn't block. Know the latency cost per participant.
  - **Data/Infra:** The outbox table read by CDC (Debezium) into Kafka is the standard way to publish events without dual writes.
  - **SaaS:** "Commit to Postgres, then publish to the queue" is the dual-write bug. Put the outbox in the same database.
- **Simulator concept:** Order → Payment → Inventory → Shipping in 2PC, orchestrated-saga or choreographed-saga mode; kill the coordinator mid-prepare (held locks, in-doubt participants), fail step 3 (compensations), or crash between commit and publish with outbox off (lost/phantom events).
- **Overlap boundary:** Single-database isolation anomalies are M09 and are used. Kafka exactly-once and CDC internals are M19. This is cross-service atomicity and workflow.
- **Ready-to-run command:**
```
/new-chapter-spec mastery-17-distributed-transactions Distributed transactions and workflows: two-phase commit and in-doubt participants, blocking on coordinator failure, presumed abort, XA pitfalls, 2PC over consensus groups (Spanner, Percolator), sagas with compensations, orchestration vs choreography, semantic locks and saga isolation anomalies, the dual-write problem, transactional outbox and inbox, idempotent consumers. Sources: DDIA 2nd Ed Ch 8 (distributed transactions, 2PC); Petrov Database Internals Ch 13 Distributed Transactions; Vitillo Understanding Distributed Systems Ch 12 Transactions and Ch 13 Asynchronous Transactions; Ford et al. Software Architecture: The Hard Parts Ch 11 Managing Distributed Workflows and Ch 12 Transactional Sagas. Overlap boundary: single-database isolation anomalies are in mastery-09-isolation-levels (reuse, don't re-teach); Kafka exactly-once semantics and CDC internals are reserved for mastery-19-stream-processing; do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.
```

## M18 · Design a Payment System & Ledger

- **ID / slug:** `mastery-18-payments-ledger`
- **Type:** Case Study → pressures **M17**
- **Synthesized sources:** Alex Xu SDI Vol 2 **Ch 11** (Payment System) and **Ch 12** (Digital Wallet) · *Software Architecture: The Hard Parts* **Ch 12** (Transactional Sagas) · DDIA 2nd Ed **Ch 12** (event sourcing; end-to-end idempotence)
- **3-Lens angle:**
  - **FAANG:** Idempotency keys at every hop and an append-only double-entry ledger; reconciliation is the source of truth, not the happy path.
  - **Data/Infra:** The ledger is an event log; daily reconciliation against PSP settlement files is a batch correctness job with alerts.
  - **SaaS:** Integrate Stripe; your real risks are webhook duplicates/out-of-order delivery and charging before your DB commit.
- **Simulator concept:** Client → payment service → PSP; inject a PSP timeout (unknown outcome), duplicate or out-of-order webhooks and a crash after charge but before DB write, then toggle idempotency keys, outbox and reconciliation frequency against double charges, ledger imbalance and unreconciled $.
- **Overlap boundary:** The B1 ledger drill was about replication RPO on failover; don't repeat it. Outbox and saga mechanics are M17 and are applied here.
- **Ready-to-run command:**
```
/new-chapter-spec mastery-18-payments-ledger Case study: design a payment system with a double-entry ledger and digital wallet: idempotency keys end to end, PSP timeouts with unknown outcome, webhook duplicates and reordering, charge-then-crash windows, double-entry ledger invariants, wallet balance transfers between shards, event-sourced ledger, reconciliation against PSP settlement files, refunds and chargebacks as compensations. Sources: Alex Xu SDI Vol 2 Ch 11 Payment System and Ch 12 Digital Wallet; Ford et al. Software Architecture: The Hard Parts Ch 12 Transactional Sagas; DDIA 2nd Ed Ch 12 (event sourcing, end-to-end idempotence). Pairs with mastery-17-distributed-transactions: apply its outbox/saga mechanics without re-teaching them. Overlap boundary: the payments-ledger failover drill (replication RPO) is already in ddia-05-replication; no retry-storm flaw; do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.
```

## M19 · Stream Processing: Exactly-Once, CDC, Log Compaction

- **ID / slug:** `mastery-19-stream-processing`
- **Type:** Primitive → pressured by **M20**
- **Synthesized sources:** DDIA 2nd Ed **Ch 12** (CDC, event sourcing, log compaction, stream joins, fault tolerance: checkpointing, idempotence) · Alex Xu SDI Vol 2 **Ch 6** (exactly-once, watermark and windowing sections) · Vitillo UDS **Ch 23** (Messaging) · *Release It!* **Ch 5** (Create Back Pressure)
- **3-Lens angle:**
  - **FAANG:** Exactly-once billing streams via idempotent producers, Kafka transactions and transactional sinks, and the throughput they cost.
  - **Data/Infra:** A stalled CDC consumer pins the Postgres replication slot, WAL fills the disk and takes down the primary.
  - **SaaS:** At-least-once plus idempotent upserts keyed by event id is usually enough. Exactly-once is a cost, not a default.
- **Simulator concept:** Source DB → CDC → Kafka → windowed aggregation job → sink; crash the job between output and checkpoint, retry a producer, inject late events or stall the consumer, and toggle EOS, idempotent/transactional sink, allowed lateness and watermark delay against duplicates, drops, end-to-end latency and retained WAL GB.
- **Overlap boundary:** Partitions, consumer groups, offsets and DLQs are M05. Outbox as a pattern is M17. This module covers the semantics and failure modes of the streaming pipeline itself.
- **Ready-to-run command:**
```
/new-chapter-spec mastery-19-stream-processing Stream processing semantics: exactly-once vs effectively-once, Kafka idempotent producer and transactions, read_committed consumers, Flink-style checkpoints and two-phase-commit sinks, idempotent sinks, event time vs processing time, watermarks, windows and late data, CDC (Debezium snapshot plus streaming, replication slot WAL retention), log-compacted topics as tables, stream-table joins, backpressure propagation. Sources: DDIA 2nd Ed Ch 12 Stream Processing (CDC, event sourcing, log compaction, fault tolerance); Alex Xu SDI Vol 2 Ch 6 (exactly-once, watermarks, windowing); Vitillo Understanding Distributed Systems Ch 23 Messaging; Nygard Release It! 2nd Ed Ch 5 Back Pressure. Overlap boundary: partitions, consumer groups, offset commits and DLQs are in mastery-05-logs-and-queues; the outbox pattern is in mastery-17-distributed-transactions; do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.
```

## M20 · Design Real-Time Ad-Click Aggregation

- **ID / slug:** `mastery-20-ad-click-aggregation`
- **Type:** Case Study → pressures **M19**
- **Synthesized sources:** Alex Xu SDI Vol 2 **Ch 6** (Ad Click Event Aggregation) · DDIA 2nd Ed **Ch 11–12** (batch vs stream, reprocessing) · Petrov **Ch 1** (row vs column, for the serving store)
- **3-Lens angle:**
  - **FAANG:** Billions of clicks/day feed billing. A hot ad on one partition, and reconciliation of stream totals with batch totals.
  - **Data/Infra:** Kappa-style replay after a bug fix: reprocessing throughput and how you atomically swap the corrected output.
  - **SaaS:** Product analytics on ClickHouse with insert-time aggregation is the 90% solution.
- **Simulator concept:** Skewed, partly late click streams into aggregator nodes; a viral ad saturates one partition until you toggle two-stage aggregation (local pre-agg + global merge); then run a replay after a bug fix and watch reprocessing time and overwrite behaviour.
- **Overlap boundary:** EOS, watermarks and CDC mechanics are M19 and are applied. Focus on skewed aggregation, dedup, batch/stream reconciliation and replay.
- **Ready-to-run command:**
```
/new-chapter-spec mastery-20-ad-click-aggregation Case study: design real-time ad-click event aggregation for billing and dashboards: click dedup and fraud filtering, tumbling windows per ad, hot-ad skew and two-stage (local pre-aggregate plus global merge) aggregation, late events, reconciliation of streaming totals with a batch recompute, kappa-style replay after a bug fix and atomic output swap, serving store choice (OLAP vs KV), ClickHouse insert-time aggregation for smaller scale. Sources: Alex Xu SDI Vol 2 Ch 6 Ad Click Event Aggregation; DDIA 2nd Ed Ch 11 Batch Processing and Ch 12 Stream Processing (reprocessing); Petrov Database Internals Ch 1 (row vs column stores). Pairs with mastery-19-stream-processing: apply its exactly-once and watermark mechanics without re-deriving them. Overlap boundary: do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.
```

## M21 · Columnar Storage, OLAP & Lakehouse Formats

- **ID / slug:** `mastery-21-columnar-olap`
- **Type:** Primitive → pressured by **M22**
- **Synthesized sources:** DDIA 2nd Ed **Ch 4** (column-oriented storage, compression, sort order, materialized views/data cubes) and **Ch 11** (batch dataflow, shuffles, joins) · *Software Architecture: The Hard Parts* **Ch 14** (Managing Analytical Data: warehouse, lake, mesh) · Petrov **Ch 1** (column- vs row-oriented DBMS)
- **3-Lens angle:**
  - **FAANG:** Dremel/BigQuery-style columnar scans over nested data; shuffle size decides whether a join finishes.
  - **Data/Infra:** Iceberg/Delta snapshot isolation, the small-files problem, compaction and partition evolution.
  - **SaaS:** Analytics on a Postgres replica works until it doesn't; then pay-per-byte-scanned warehouses make partitioning a billing decision.
- **Simulator concept:** Run `SUM(revenue) WHERE date AND tenant` over one table; switch row vs columnar, partition key, cluster/sort key, file size and encoding, and watch bytes scanned, $/query, latency and planning overhead from small files.
- **Overlap boundary:** LSM/B-tree OLTP internals are M13. Focus on scan-oriented formats, encodings, pruning and table formats.
- **Ready-to-run command:**
```
/new-chapter-spec mastery-21-columnar-olap Columnar storage, OLAP and lakehouse formats: row vs column layout, Parquet/ORC row groups and pages, dictionary/RLE/bit-packing encodings, predicate pushdown and min/max statistics, partitioning vs clustering/sort keys, the small-files problem and compaction, Iceberg/Delta/Hudi table formats (snapshot isolation, merge-on-read vs copy-on-write, partition evolution), shuffles and join strategies, warehouse vs lake vs data mesh, bytes-scanned pricing. Sources: DDIA 2nd Ed Ch 4 (column-oriented storage) and Ch 11 Batch Processing; Ford et al. Software Architecture: The Hard Parts Ch 14 Managing Analytical Data; Petrov Database Internals Ch 1 (column vs row). Overlap boundary: OLTP storage engine internals (LSM, B-tree, WAL) are in mastery-13-storage-engines; do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.
```

## M22 · Design a Multi-Tenant Analytics Pipeline

- **ID / slug:** `mastery-22-multitenant-analytics`
- **Type:** Case Study → pressures **M21** (and M19)
- **Synthesized sources:** *Software Architecture: The Hard Parts* **Ch 14** (Managing Analytical Data) · DDIA 2nd Ed **Ch 11–12** (batch and stream pipelines) · Alex Xu SDI Vol 2 **Ch 6** (aggregation pipeline shape)
- **3-Lens angle:**
  - **FAANG:** An internal data platform with per-team quotas, slot reservations and chargeback.
  - **Data/Infra:** CDC → lake → warehouse with schema evolution; GDPR deletes force rewrites of immutable Parquet files.
  - **SaaS:** Customer-facing dashboards where one whale tenant sets everyone's p95. Pricing tiers become isolation tiers.
- **Simulator concept:** 50 tenants with one whale producing 40% of events; switch pooled, bridged (shared infra, tenant partitions) and siloed models, set query-slot limits, and watch per-tier dashboard p95, freshness lag and cost per tenant, then trigger a GDPR delete and see TB rewritten.
- **Overlap boundary:** Format internals are M21 and EOS/CDC are M19; both are applied. Focus on tenancy model, noisy neighbours, cost attribution, schema evolution and deletion.
- **Ready-to-run command:**
```
/new-chapter-spec mastery-22-multitenant-analytics Case study: design a multi-tenant SaaS analytics pipeline: pooled vs bridged vs siloed tenancy, noisy-neighbour isolation (query slots, quotas, workload management), whale-tenant skew, freshness SLA tiers, per-tenant cost attribution, CDC to lake to warehouse, schema evolution and contracts, GDPR/right-to-be-forgotten deletes in immutable Parquet/Iceberg tables, backfills. Sources: Ford et al. Software Architecture: The Hard Parts Ch 14 Managing Analytical Data; DDIA 2nd Ed Ch 11 Batch Processing and Ch 12 Stream Processing; Alex Xu SDI Vol 2 Ch 6 (aggregation pipeline). Pairs with mastery-21-columnar-olap and mastery-19-stream-processing: apply their mechanics without re-deriving them. Overlap boundary: do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.
```

## M23 · Observability & Overload Control

- **ID / slug:** `mastery-23-overload-control`
- **Type:** Primitive → pressured by **M24**
- **Synthesized sources:** Google SRE **Ch 4** (SLOs), **Ch 6** (Monitoring: golden signals), **Ch 21** (Handling Overload), **Ch 22** (Addressing Cascading Failures) · *Release It!* 2nd Ed **Ch 4** (Stability Antipatterns) and **Ch 5** (Stability Patterns: timeouts, circuit breaker, bulkheads, shed load, governor) · Vitillo UDS **Ch 27–28** (Downstream / Upstream Resiliency) and **Ch 31–32** (Monitoring, Observability)
- **3-Lens angle:**
  - **FAANG:** Metastable failures: the trigger is gone but retries and cold caches keep the system down. Client-side throttling and criticality-based shedding.
  - **Data/Infra:** Pipelines can't shed billing events, so they need backpressure and bounded queues; tail-based trace sampling keeps the interesting traces.
  - **SaaS:** One slow dependency exhausts the thread pool. Timeouts + bulkheads + SLO burn-rate alerts instead of noisy CPU thresholds.
- **Simulator concept:** Client → LB → service (queueing model) → dependency; spike the dependency's latency for 30 s and tune timeout, retry budget, concurrency limit (fixed vs adaptive/AIMD), shedding policy (none/FIFO/LIFO/priority) and circuit breaker, then watch goodput vs throughput, p99, error-budget burn rate and whether the system recovers once the trigger ends.
- **Overlap boundary:** Fixed-delay multi-layer retries, jitter and retry token buckets are B2's RFC flaw and reading. Treat them as known. The new material is queueing knees, metastability, adaptive concurrency, shedding priority, RED/USE and burn-rate alerting.
- **Ready-to-run command:**
```
/new-chapter-spec mastery-23-overload-control Observability and overload control: RED and USE methods, golden signals, SLOs and multi-window burn-rate alerts, distributed tracing and tail-based sampling, queueing theory and the utilization/latency knee, load shedding (FIFO vs LIFO vs priority/criticality, CoDel), adaptive concurrency limits (AIMD, gradient), circuit breakers, bulkheads, client-side throttling, metastable failures and sustaining effects, backpressure vs shedding. Sources: Google SRE book Ch 4 SLOs, Ch 6 Monitoring, Ch 21 Handling Overload, Ch 22 Addressing Cascading Failures; Nygard Release It! 2nd Ed Ch 4 Stability Antipatterns and Ch 5 Stability Patterns; Vitillo Understanding Distributed Systems Ch 27 Downstream Resiliency, Ch 28 Upstream Resiliency, Ch 31 Monitoring, Ch 32 Observability. Overlap boundary: fixed-delay multi-layer retries, jitter and retry token buckets are already the retry-storm flaw in ddia-06-replication, and AWS Builders' Library retries/jitter is already a reading, so go beyond them; do not reuse GitHub 2018, Cloudflare 2020, Dynamo or Discord trillions as readings.
```

## M24 · Design a Global API Gateway & Rate Limiter

- **ID / slug:** `mastery-24-api-gateway-rate-limiter`
- **Type:** Case Study → pressures **M23**
- **Synthesized sources:** Alex Xu SDI Vol 1 **Ch 4** (Design a Rate Limiter) · Vitillo UDS **Ch 28** (Upstream Resiliency: rate limiting) and **Ch 22** (Control Planes and Data Planes) · Google SRE **Ch 19–20** (Load Balancing at the Frontend / in the Datacenter)
- **3-Lens angle:**
  - **FAANG:** A global rate-limit service at millions of RPS: local token buckets with async sync, and limit overshoot as a stated SLO.
  - **Data/Infra:** Usage metering for billing comes from gateway logs and must reconcile with what the limiter allowed.
  - **SaaS:** Per-plan limits in Redis with fail-open; the noisy tenant is the real problem, not the algorithm.
- **Simulator concept:** Three regions of gateways → limiter store → backends; compare fixed window, sliding log, sliding-window counter and token bucket in centralized-Redis vs local-plus-sync mode, then fail Redis or a region and watch overshoot %, false rejections, added latency and limiter hot-key QPS.
- **Overlap boundary:** Region-local counters overshooting and escrow were mentioned in B2's AI angle; reference them only. Shedding, breakers and adaptive concurrency are M23. Focus on limiter algorithms, placement, fail-open/closed and control-plane config propagation.
- **Ready-to-run command:**
```
/new-chapter-spec mastery-24-api-gateway-rate-limiter Case study: design a global API gateway with distributed rate limiting: fixed window vs sliding log vs sliding-window counter vs token/leaky bucket, centralized Redis vs local buckets with async sync, limiter hot keys, fail-open vs fail-closed, per-tenant and per-plan quotas, multi-region quota allocation, control plane vs data plane config propagation, authN/Z and routing at the edge, usage metering for billing. Sources: Alex Xu SDI Vol 1 Ch 4 Design a Rate Limiter; Vitillo Understanding Distributed Systems Ch 28 Upstream Resiliency and Ch 22 Control Planes and Data Planes; Google SRE book Ch 19 Load Balancing at the Frontend and Ch 20 Load Balancing in the Datacenter. Pairs with mastery-23-overload-control: reuse its shedding/breaker mechanics without re-deriving them. Overlap boundary: region-local counter overshoot and escrow are mentioned in ddia-06-replication's AI angle (reference only); retry-storm flaw is already used; do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.
```

---

## Maintenance

- After each spec is written, add its new readings to **Reading-room sources already used** and its four RFC flaws to the
  Continuity Ledger, so later modules can't repeat them.
- Tick the Master Sequence checkbox when the chapter is built and registered in `src/chapters/registry.ts`.
