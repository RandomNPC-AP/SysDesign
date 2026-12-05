# Spec: M14 · Design a Metrics / Time-Series Store

- **Slug / chapter id:** `mastery-14-metrics-tsdb` → `src/chapters/mastery/14-metrics-tsdb/` (`index.tsx`, `sim.ts`, `data.tsx`, `Simulator.tsx`).
- **Type:** Case Study → pressures `mastery-13-storage-engines` (its compaction / amplification / WAL / tombstone model is reused, not re-derived).
- **Synthesized sources:** Alex Xu *System Design Interview* Vol 2 Ch 5 Metrics Monitoring and Alerting System (data model, pull vs push, collection pipeline with a queue, time-series DB choice, downsampling, alerting and visualisation) · Petrov *Database Internals* Ch 7 Log-Structured Storage (immutable files, compaction, retention by dropping files) · Google SRE book Ch 6 Monitoring Distributed Systems (white-box vs black-box, "who monitors the monitor", averages hide tails).
- **3-Lens angle:** FAANG = billions of active series held **in memory** with Gorilla-style compression for recent data (Facebook: 2 B+ series, last 26 h in RAM, ~12× compression; Google Monarch: ~950 B series in ~750 TB of RAM in July 2019, 2.2 TB/s ingest, 36:1 collection-time aggregation) and downsampled long-term storage *(verified)*. Data/Infra = **label cardinality is the capacity unit**: one `customer_id` label on a 14-series histogram across 500 targets adds 14 M series and OOMs every ingester at once; short-lived pods keep costing memory for 1–3 h after they disappear *(verified, Cloudflare 2023)*. SaaS = Prometheus + remote write to a managed backend billed per sample (AMP, GMP, Azure Monitor) or a vendor billed per custom metric / series (CloudWatch: each unique dimension combination is a billed metric) *(verified)*: cardinality is also your bill.
- **Overlap boundary (enforced):**
  - LSM mechanics (write amplification formula, L0 stalls, Bloom filters, tombstone scans, fsync policy, checkpoints) are `mastery-13-storage-engines`. Here the TSDB's **time-partitioned immutable blocks** are contrasted with a general LSM in one paragraph (retention = drop whole blocks, no tombstones; compaction merges 2 h blocks and deduplicates replicas), and nothing from M13's model is re-derived.
  - Observability **practice** (RED/USE, SLO burn-rate alert design, multi-window alerts, tracing and sampling) is `mastery-23-overload-control`. Alerting here is about **rule evaluation capacity, freshness and the monitoring system's own dependencies**, not which alerts to write. The quantile-averaging flaw is about the data model (summaries vs histograms), not SLO policy.
  - Hot partitions and consistent hashing are `mastery-01-partitioning`; the ingester ring is used, not re-taught. The "shard by metric name" RFC flaw is a TSDB-specific series-placement mistake, distinct from M01's mod-N / counter-row / timestamp-key flaws.
  - Per-tenant series and ingestion limits appear as **capacity guards** on the write path. Rate-limit algorithms, counter placement and fail-open/closed are `mastery-24-api-gateway-rate-limiter`.
  - Kafka in the ingestion path (Alex Xu's queue between collectors and the DB) is named only; queue internals are `mastery-05-logs-and-queues`. Collection-time aggregation is used as a cardinality reducer; windowed stream aggregation (watermarks, late events, exactly-once) is `mastery-19` / `mastery-20`.
  - Query result caching is named, not modelled (`mastery-03-caching`). Video per-minute pricing is not reused (M12).
  - RFC flaws must not be any already in the Continuity Ledger (all of M01–M13, M23, M24 listed there), and in particular not "CPU paging" or "no burn-rate windows" (M23), "fixed windows" or "billing from limiter counters" (M24), or the M13 storage flaws.
  - Readings must not be: GitHub 2018, Cloudflare 2020 Byzantine, Dynamo, Discord trillions, AWS retries, or any source in the Continuity Ledger.
- **Primitives used:** `ArchitectureCanvas` (controlled mode, 4 presets, Advanced drawer with three sub-groups, `renderPanel` with a memory-composition bar + one Recharts cost chart), `TradeoffMatrix` (with `category`), `DesignDocCritique`, `ExerciseCard` (`estimate` + `mcq` + 3× `defend`).
- **Honesty rule:** Every constant (bytes per in-memory series, samples/s per ingester, scan rate, per-series query overhead, RAM $/GB) is **indicative**. Facts marked *(verified Dec 2026)* were read from the source in this session; *(unverified)* facts come from memory and must be checked before the matrix ships. The UI footnote says "indicative; verify against current docs". The simulator is a closed-form steady-state model; it does not simulate individual scrapes, chunks or blocks.

---

## 1. The Mental Model (Executive Brief)

### Core problem
A metrics store ingests a firehose of tiny writes (one 16-byte `(timestamp, float64)` sample per series per scrape interval), almost never updates or deletes individual points, and serves two very different readers: **alert rules** that re-read the last few minutes of thousands of series every 15–60 s, and **dashboards** that read days to a year of a few series. The unit that sizes the system is not requests or bytes but the **active series**: each unique combination of metric name and label values. Memory, index size, ingest CPU, query fan-out and (for most vendors) the bill all scale with it.

```
series = Σ over metrics of Π (distinct values of each label on that metric)
samples/s = live series ÷ scrape interval
```

The standard architecture (Prometheus TSDB, Cortex/Mimir, Thanos, M3, Monarch, Gorilla):

| Stage | What it does | What breaks |
|---|---|---|
| Collection (pull scrape or push agent) | Reads counters/gauges/histograms from targets every 10–60 s | Untrusted label values; push agents replay a backlog after an outage |
| Distributor | Validates, applies limits, hashes **the full label set** to pick RF ingesters (zone-aware) | Hashing by metric name → hot ingesters |
| Ingester **head block** | In-memory compressed chunks (≤120 samples, 2 h range) + inverted index + WAL; cuts 2 h blocks when it holds 3 h *(verified, Vernekar 2020)* | Memory = series × bytes/series; churned series linger 1–3 h; OOM replays the same WAL |
| Object storage blocks | Immutable 2 h blocks, compacted into larger ones; replicas deduplicated (3 B ingested → 1 B stored at Mimir) *(verified)* | Index size grows with churn; compaction backlog leaves many small blocks to query |
| Downsampler | 5 m and 1 h aggregates for long ranges | Aggregates are several values per point; percentiles can't be averaged |
| Querier / store gateway | Fan-out to ingesters (recent) and blocks (old), merge, sharded by time and series | Samples-per-query limit (50 M default in Prometheus and AMP) *(verified)* |
| Ruler + Alertmanager | Standing queries every interval (95% of Monarch's 6 M QPS were standing queries) *(verified)* | Evaluation longer than the interval → skipped evaluations; ruler depends on the store it watches |

Compression is what makes RAM-resident recent data affordable: Gorilla stores timestamps as **delta-of-delta** (≈96% of timestamps cost 1 bit) and values as **XOR with the previous value** (≈51% of values cost 1 bit, identical to the previous), averaging ~12× smaller than 16-byte raw points, i.e. ≈1.3 B/sample *(verified via Morning Paper summary; 1.3 B derived)*.

### Why naive solutions fail at scale
1. **"Store metrics in our general-purpose database / Cassandra."** Metrics are immutable and time-ordered. A general LSM pays compaction to merge random keys (Uber found Cassandra's compaction CPU/memory/disk I/O unjustified for immutable metrics) *(verified, Uber 2018)*. A TSDB partitions by time instead, so retention is "delete whole blocks", not tombstones (M13), and the recent window lives in RAM.
2. **"A label is free; add `user_id` / `customer_id` / raw path so we can slice by it."** Each distinct value multiplies every series of that metric, and histograms already carry 10–20 series per label set. Memory rises until every ingester crosses its limit at the same moment (series are spread evenly by hash), and the restart replays the WAL containing the same series: a **crash loop**. Cloudflare caps labels, lengths and per-scrape samples and patched Prometheus to skip *new* series past a global cap rather than fail scrapes *(verified)*.
3. **"Series that stopped reporting don't cost anything."** A series stays in the head for 1–3 h after its last sample *(verified)*. A fleet that redeploys pods hourly holds ~4× its live series in memory, and every block index and long-range query touches every pod that ever existed.
4. **"Downsampling makes long-term storage cheap."** Storage is already cheap (~1.3 B/sample in object storage); downsampling exists to make **long-range queries** cheap. A 5 m tier that keeps 5 aggregates per point stores 1/20 the points × 5 values, i.e. only ~4× less than 15 s raw *(model; aggregate count unverified for Thanos)*. Without it, a 1-year query over 1,000 series at 15 s reads 2.1 B samples, 42× the 50 M per-query limit.
5. **"Fleet p99 = average of each host's p99."** Quantiles don't average. Pre-computed summaries (client-side quantiles) can't be aggregated across hosts or re-aggregated after downsampling; histograms (bucket counters) can, at bucket resolution.
6. **"Alerting is just another query."** Alert rules run constantly over the freshest data. If they share the query path and the cluster they monitor, the moment the metrics system is overloaded is the moment alerting goes blind. Monarch keeps data in memory and avoids hard dependencies because Spanner, Colossus and Bigtable rely on Monarch for monitoring, so it can't depend on them on the alerting path *(verified, Monarch 2020)*; Google SRE Ch 6 asks who monitors the monitor.
7. **"Pull vs push is a religious choice."** Pull gives a free liveness signal (`up`) and lets the server control load; push suits short-lived jobs, NAT'd devices and agents that aggregate before sending. Monarch's collection aggregation (clients send deltas, leaves sum them into buckets with an admission window) cut tens of billions of disk-I/O series by 36:1 on average *(verified)*. The real decision is **where you aggregate and drop labels** before the store.

### The 3 trade-offs interviewers actually probe
1. **Cardinality vs insight.** *Mid-level:* "add labels for everything, the TSDB compresses it". *Senior/Staff:* sizes active series per metric, keeps unbounded identifiers (user, request, trace id) in logs/traces/exemplars, puts per-tenant and per-metric series limits on the write path that drop *new* series instead of failing whole scrapes, and gates label changes in CI on spare capacity (Cloudflare).
2. **Resolution vs retention vs query cost.** *Mid-level:* "keep raw forever, storage is cheap". *Senior/Staff:* raw for days to weeks, 5 m and 1 h tiers for months to years, recording rules / collection aggregation for the hot dashboards and alerts, query sharding by time and series, and histograms (not summaries) so aggregates stay correct after rollup.
3. **In-memory freshness and independence vs cost.** *Mid-level:* "one Prometheus with remote write to S3". *Senior/Staff:* recent data in RAM (Gorilla 26 h, Monarch in-memory) because alerting needs sub-second reads; RF 3 across zones with replicas deduplicated at compaction; regional/zone autonomy so a global outage doesn't blind local alerting; an external meta-monitor for the monitoring system; build vs buy priced per sample vs per series.

---

## 2. Interactive Simulator Spec: "Metrics Pipeline Lab"

One canvas: **targets** are scraped (or push via an agent) by a **collector**, a **distributor** hashes each series to RF ingesters across **three zones**, ingesters hold the **head block** in memory with a WAL and ship 2 h blocks to **object storage**, a **compactor** merges and downsamples, a **store gateway** and **querier** serve **dashboards**, and a **ruler** evaluates alert rules and sends to **Alertmanager**. The user picks fleet size, series per target, one high-cardinality label, scrape interval and ingester count, and watches active series, ingester memory (OOM cascade), ingest CPU, storage by tier, dashboard query latency / limit rejections, alert evaluation lag and the monthly bill under four pricing models.

Fixed model assumptions (in the canvas description): one tenant; series spread evenly across ingesters by hashing the full label set; zone-aware replication (each zone holds one replica of every series); the head holds up to 3 h of series; stored blocks are deduplicated to one copy; numbers are steady state.

### 2.1 Nodes

| id | label | kind | x | y | sublabel | failable |
|---|---|---|---|---|---|---|
| `targets` | Targets | client | 5 | 45 | `{T} targets · {live} series` | no |
| `collector` | Collector (scrape / agent) | service | 18 | 45 | `{mode} · every {interval}s` | no |
| `distributor` | Distributor | lb | 32 | 45 | `{limitLabel}` | no |
| `ing-a` | Ingesters zone a | db | 48 | 18 | `{n/3} × {memGB} GB · {memUtil}%` | yes (= zone lost) |
| `ing-b` | Ingesters zone b | db | 48 | 45 | same | yes |
| `ing-c` | Ingesters zone c | db | 48 | 72 | same | yes |
| `objstore` | Object storage (blocks) | storage | 68 | 82 | `{storageTB} TB · ${storage}/mo` | no |
| `compactor` | Compactor + downsampler | service | 82 | 82 | `{dsLabel}` | yes (= compaction stopped) |
| `querier` | Querier + store gateway | service | 70 | 45 | `{shards} shards` | no |
| `dashboards` | Dashboards | client | 92 | 45 | `{range} · {matched} series` | no |
| `ruler` | Ruler | service | 70 | 12 | `{rules} rules / {ruleInterval}s` | yes (= alerting stopped) |
| `alertmanager` | Alertmanager | external | 92 | 12 | `{metaLabel}` | no |

`height = 420`. Groups: `{ id: 'zones', label: 'Ingester ring (RF {RF}, zone-aware)', x: 40, y: 6, w: 17, h: 80 }`. No canvas `partition` control. No `capacityQps`.

### 2.2 Edges

| id | from → to | async | label |
|---|---|---|---|
| `e-tc` | targets → collector | no | `{samplesPerSec}/s samples` |
| `e-cd` | collector → distributor | no | `remote write {samplesPerSec}/s` |
| `e-da` / `e-db` / `e-dc` | distributor → ing-a/b/c | no | `{perZoneSamples}/s` (`rejected` when OOM or quorum lost) |
| `e-ao` / `e-bo` / `e-co` | ing-a/b/c → objstore | yes | `2 h blocks` |
| `e-oc` | objstore → compactor | yes | `{dedupLabel}` (`RF {RF} → 1 copy`) |
| `e-oq` | objstore → querier | no | `{tierLabel}` (`raw` / `5 m` / `1 h`) |
| `e-aq` | ing-b → querier | no | `recent {head}h` |
| `e-qd` | querier → dashboards | no | `{queryLatency}` or `rejected` |
| `e-br` | ing-a → ruler | no | `{evalSamplesPerSec}/s read` |
| `e-ra` | ruler → alertmanager | no | `{evalTime} / {ruleInterval}s` |

Health: each `ing-*` degraded at `memUtil ≥ 0.7` or `cpuUtil ≥ 0.8`, critical at `≥ 1` (OOM, crash loop shown as `down`); `distributor` critical when write quorum is lost or a series limit is rejecting; `querier` degraded when `queryLatency > 10 s`, critical when rejected or ≥ 120 s; `ruler` degraded when `evalTime > 0.5 × interval`, critical when `> interval`; `alertmanager` critical (`blind`) when ingesters are OOM or ruler failed **and** meta-monitoring is off; `compactor` degraded when failed (blocks pile up: event). `targets` / `dashboards` stay healthy.

### 2.3 Controls (always visible: 5)

| # | Control | Type | Range / options | Default |
|---|---|---|---|---|
| 1 | Targets | built-in `qps` slider, unit `targets` | 50 – 50,000 (step 50) | 2,000 |
| 2 | Series per target | Slider (steps) | 100, 300, 1,000, 3,000, 10,000 | 1,000 |
| 3 | High-cardinality label | Segmented | `none` · `status_code (5)` · `endpoint (200)` · `customer_id (2,000)` · `user_id (50,000)` | none |
| 4 | Scrape interval | Segmented | `10 s` · `15 s` · `30 s` · `60 s` | 15 s |
| 5 | Ingesters | Slider (steps) | 3, 6, 9, 15, 30, 60, 150 | 9 |

The label value count is "distinct values per target within the head window".

### 2.4 Advanced drawer (`<details>`, collapsed; three sub-groups)

**Ingest & memory**

| Control | Type | Range / options | Default |
|---|---|---|---|
| Series per target carrying the label `k` | Slider | 1, 14 (one histogram, 12 buckets + sum + count), 50 | 14 |
| Targets carrying the label `p` | Slider (%) | 10, 25, 50, 100 | 25 |
| Drop the label at the collector (relabel) | Toggle | | off |
| Series churn (restarts per target per day) `c` | Slider | 0, 1, 6, 24, 96 | 1 |
| Replication factor | Segmented | `1` · `3` | 3 |
| Memory per ingester | Segmented (GB) | 16, 32, 64, 128 | 32 |
| Per-tenant series limit | Segmented | `off` · `5 M` · `20 M` · `100 M` | off |
| Collection | Segmented | `Pull (scrape)` · `Push (agent)` | Pull |

**Storage & retention**

| Control | Type | Range / options | Default |
|---|---|---|---|
| Raw retention | Segmented (days) | 7, 15, 30, 90, 395 | 30 |
| Downsampling (5 m for 180 d, 1 h for 395 d) | Toggle | | on |

**Query & alerting**

| Control | Type | Range / options | Default |
|---|---|---|---|
| Dashboard query range | Segmented | `1 h` · `24 h` · `7 d` · `30 d` · `365 d` | 24 h |
| Series matched by the query | Slider | 100, 1 k, 10 k, 100 k, 1 M | 1 k |
| Query shards | Segmented | 1, 4, 16 | 1 |
| Alert rules | Slider | 100, 1,000, 3,000, 10,000 | 1,000 |
| Series read per rule | Slider | 10, 100, 1 k, 10 k, 50 k | 100 |
| Rule interval | Segmented | `15 s` · `30 s` · `60 s` | 30 s |
| Ruler shards | Segmented | 1, 4, 16 | 1 |
| External meta-monitoring | Toggle | | off |

### 2.5 State rules and math (pure, deterministic, bounded)

Closed form, no randomness. `simulate = makeSimulate(params)` memoized on params. Every output passes through `finite()`.

**Constants (indicative unless marked)**
```
B_SERIES      = 8000        // bytes per in-memory series replica (head chunks + labels + index); indicative
B_SAMPLE      = 1.3         // bytes per stored sample ≈ 16 B ÷ 12 (Gorilla, verified ratio)
HEAD_H        = 3           // head holds up to chunkRange × 3/2 = 3 h (verified)
BLOCK_IDX_B   = 200         // index bytes per series per day of blocks; indicative
AGG           = 5           // aggregates per downsampled point (count, sum, min, max, counter); unverified
ING_SAMPLES   = 250000      // samples/s one ingester absorbs at 100% CPU; indicative
SCAN_RATE     = 2e7         // samples/s decoded per query shard; indicative
SERIES_US     = 20          // per-series-per-query overhead (postings, chunk refs), µs; indicative
QUERY_BASE_MS = 50
MAX_SAMPLES   = 5e7         // Prometheus --query.max-samples default and AMP quota (verified)
QUERY_CAP_S   = 120         // display ">120 s (timed out)"
RULER_RATE    = 2e7         // samples/s one ruler shard evaluates; indicative
LOOKBACK_S    = 300         // rate()/window per rule
RAM_USD_GB_MO = 4           // indicative self-hosted RAM-equivalent cost, incl. CPU
OBJ_USD_GB_MO = 0.023       // indicative object storage
SEC_MONTH     = 2.592e6
SERIES_CAP    = 1e10; MEM_UTIL_CAP = 100
```

**Step 1: series**
```
v      = labelValues (none → 1)
extra  = (label == none || dropLabel) ? 0 : T * p * k * (v - 1)
live   = T * S + extra                                     // ≤ SERIES_CAP
head   = live * (1 + c * HEAD_H / 24)                      // churned series linger in the head
limit  = seriesLimit (off → ∞)
acc    = min(head, limit)
rejNew = head - acc                                        // new series dropped by the limit
liveAcc = live * acc / max(head, 1)                        // live share of accepted series
```

**Step 2: ingesters (zone-aware: each zone holds one replica set; failing a zone removes its ingesters but does not move series)**
```
memNeedGB = acc * RF * B_SERIES / 1e9
memUtil   = min(memNeedGB / (n * memGB), MEM_UTIL_CAP)     // same per ingester in every live zone
samplesPerSec = liveAcc / interval
cpuUtil   = min(samplesPerSec * RF / n / ING_SAMPLES, MEM_UTIL_CAP)
oom       = memUtil >= 1                                   // every ingester crosses together → cascade + WAL-replay crash loop
zonesUp   = 3 - failedZones
quorum    = RF == 3 ? zonesUp >= 2 : zonesUp == 3          // RF 1 with a zone down loses 1/3 of series (gaps)
writeOK   = !oom && quorum
```

**Step 3: storage (deduplicated to one copy)**
```
rawGB  = samplesPerSec * 86400 * rawDays * B_SAMPLE / 1e9
idxGB  = live * (1 + c) * BLOCK_IDX_B * rawDays / 1e9      // series seen per day × days
ds5GB  = ds ? live * 288 * 180 * AGG * B_SAMPLE / 1e9 : 0
ds1hGB = ds ? live * 24 * 395 * AGG * B_SAMPLE / 1e9 : 0
storeGB = rawGB + idxGB + ds5GB + ds1hGB
compactor failed → event: blocks stay 2 h / undeduplicated: rawGB × RF, query block count × 12/day
```

**Step 4: dashboard query**
```
Rs     = range in seconds; Rd = Rs / 86400
tier   = Rd <= 2 || !ds ? 'raw' : Rd <= 60 ? '5m' : '1h'
res    = { raw: interval, '5m': 300, '1h': 3600 }[tier]
avail  = tier == 'raw' ? min(Rs, rawDays * 86400) : Rs      // partial data when raw retention < range and ds off
samples = matched * avail / res
seriesTouched = min(matched * (1 + c * Rd), matched * 1000) // every churned incarnation is a separate series
rejected = samples / shards > MAX_SAMPLES || (oom && Rd <= 0.125)   // recent data lives only in ingesters
latencyS = min(QUERY_BASE_MS/1000 + samples / (SCAN_RATE * shards) + seriesTouched * SERIES_US / 1e6 / shards, QUERY_CAP_S)
```

**Step 5: alert evaluation**
```
evalSamples  = rules * seriesPerRule * (LOOKBACK_S / interval)   // per round
evalTimeS    = evalSamples / (RULER_RATE * rulerShards)
skipShare    = evalTimeS > ruleInterval ? 1 - ruleInterval / evalTimeS : 0   // missed iterations are skipped
alertDelayS  = max(ruleInterval, evalTimeS)                       // + the rule's `for:`
blind        = (oom || !quorum || rulerFailed) && !metaMonitoring
```

**Step 6: monthly cost (indicative; pricing verified Dec 2026 where marked)**
```
samplesMonth = samplesPerSec * SEC_MONTH
selfHosted   = n * memGB * RAM_USD_GB_MO * 1.5 + storeGB * OBJ_USD_GB_MO        // ×1.5 queriers/compactor/ruler; people excluded
AMP          = tiered(samplesMonth; first 2e9 @ $0.90/1e7 (verified); next 250e9 @ $0.35/1e7, rest @ $0.16/1e7 (unverified))
               + (rawGB + idxGB) * 0.03 (verified $0.03/GB-mo)
GMP          = tiered(samplesMonth; 50e9 @ $0.06/1e6, next 200e9 @ $0.048/1e6, next 250e9 @ $0.036/1e6, rest @ $0.024/1e6)  (verified via pricing page search result)
CloudWatch   = tiered(series = head (hourly-prorated churn counted); 10k @ $0.30, to 250k @ $0.10, rest @ $0.05) per month (verified; PutMetricData requests excluded)
```

**Bounds at extremes.** `T = 50,000, S = 10,000, user_id, p 100%, k 50` → `live ≈ 1.25e11` → clamped to `SERIES_CAP = 1e10` with label `>10 B (clamped)`; `memUtil` clamps at 100 (display `>10,000%`); costs finite. `interval` ≥ 10 s so no divide-by-zero. `matched × 1000` caps series touched. `latencyS` caps at 120 s. `head = 0` impossible (T ≥ 50); still guard `max(head, 1)`. All `tiered()` functions are piecewise-linear and finite. Zone failures: `n` stays the per-zone base; if all three zones fail, `memUtil` shows `n/a`.

### 2.6 Metrics row (`CanvasMetric[]`, ≤ 8)

| Label | Value | Tone |
|---|---|---|
| Active series | `{live} live · {head} in head` (`{rejNew} rejected by limit`) | ok `head/live < 1.5` & no rejects; warn; bad rejects or OOM |
| Ingester memory | `{memUtil}% of {n} × {memGB} GB` or `OOM: crash loop` | ok `<70%`, warn `<100%`, bad |
| Ingest | `{samplesPerSec}/s · {cpuUtil}% ingester CPU` | ok `<70%`, warn `<100%`, bad |
| Write path | `quorum {zonesUp}/3 zones` / `rejected` | ok / warn one zone down / bad |
| Storage | `{storeGB} GB (raw {rawGB} · 5 m {ds5GB} · 1 h {ds1hGB})` | neutral |
| Dashboard query | `{latency} · {samples} samples ({tier})` / `rejected: > 50 M samples` | ok `<1 s`, warn `<10 s`, bad |
| Alert evaluation | `{evalTime} per {ruleInterval}s round · {skipShare}% skipped` / `BLIND` | ok `<50%` of interval, warn, bad skipped or blind |
| Monthly bill | `self ${selfHosted} · AMP ${AMP} · GMP ${GMP} · CW ${CloudWatch}` | neutral (tooltip: "people cost excluded from self-hosted") |

Tooltips state the formula (e.g. `series = T·S + T·p·k·(v−1)`, `head = live·(1 + c·3/24)`, `samples = matched × range ÷ resolution`).

### 2.7 `renderPanel`
1. **Memory per ingester** (plain JSX stacked bar): segments `base series`, `label explosion` (`extra`), `churned (lingering)` (`head − live`), scaled to `memGB`, with a capacity line at 100% and a 70% target tick. Segments over capacity are rose. When a limit is on, a hatched "rejected" segment shows what was dropped.
2. **Monthly cost by option** (Recharts horizontal bar, log x-axis): self-hosted, AMP, GMP, CloudWatch; values through `finite()` with a $1 floor for the log scale. Caption: "indicative list prices; people cost excluded". No animation under `prefers-reduced-motion`.

### 2.8 Events (each failure explains why)
- Label explosion: `{label} adds {v} values to {k} series on {p}% of targets: +{extra} series ({extra/(T·S)}× the base). Each value creates a full set of histogram series.`
- OOM: `Ingesters need {memNeedGB} GB but have {n × memGB} GB. Series are spread evenly by hash, so every ingester crosses the limit together; on restart each replays a WAL that contains the same series and OOMs again (crash loop). Writes are rejected and the last {HEAD_H} h exist only in that WAL.`
- Limit rejecting: `The per-tenant limit ({limit}) accepts existing series but rejects {rejNew} new ones. Memory is safe, but new deploys and new targets are also rejected: the limit can't tell the bad label from a legitimate new series. Drop the label at the collector.`
- Drop label: `The collector drops {label} before remote write (metric_relabel_configs): {extra} series never reach the store. Put per-{label} detail in logs, traces or exemplars.`
- Churn: `Targets restart {c}×/day. Each restart creates new series (new pod label); old ones stay in the head up to 3 h, so memory holds {head} series for {live} live ones, and a {range} query touches {seriesTouched} series.`
- CPU: `Ingesters absorb {samplesPerSec × RF / n}/s each, over the ~{ING_SAMPLES}/s budget: appends queue and remote-write retries pile up in collectors.`
- Zone down (RF 3): `Zone {z} lost: writes still reach 2 of 3 replicas (quorum). Series don't move (zone-aware), so remaining ingesters' memory is unchanged; one more zone loss stops writes.` RF 1: `With RF 1, zone {z}'s third of series has gaps and its unflushed head data is in a WAL on a lost disk.`
- Quorum lost: `Only {zonesUp} zone(s) up: no write reaches 2 replicas, every remote write fails and agents buffer and retry.`
- Push backlog (push mode, after OOM or quorum loss): `Agents buffered samples during the outage and replay them on recovery: ingest briefly runs at several × normal, which can push recovering ingesters straight back over capacity. Pull mode has no backlog (the gap is lost) and `up` = 0 marks the dead targets.`
- Pull dead-target note (pull mode): `A target that stops responding shows up = 0 within one scrape ({interval} s). In push mode, silence looks the same as "nothing to report" until an absence rule fires.`
- Query rejected: `This query would read {samples} samples, over the 50 M per-query limit ({tier} data at {res} s for {range}). Enable downsampling, shorten the range, shard the query or pre-aggregate with a recording rule.`
- Query slow from churn: `{seriesTouched} series incarnations for {matched} live series: per-series overhead ({seriesTouched × 20 µs}) dominates the decode cost.`
- Partial range: `Raw retention is {rawDays} d and downsampling is off: the {range} panel only has the last {rawDays} d.`
- Downsampling storage: `Downsampled tiers store {AGG} aggregates per point: the 5 m tier is {ds5GB} GB, {rawGB/ds5GB}× the raw tier. Downsampling buys query speed, not much storage.`
- Compactor down: `Blocks stay at 2 h and replicas aren't deduplicated: object storage holds {RF}× the samples and a 30-day query opens {360 × RF} blocks.`
- Ruler behind: `Each round reads {evalSamples} samples and takes {evalTime} s, longer than the {ruleInterval} s interval: {skipShare}% of evaluations are skipped and alerts fire up to {alertDelay} s late. Shard the ruler, raise the interval for slow rules, or pre-aggregate with recording rules.`
- Blind: `The ruler reads from the ingesters it is supposed to watch. They are down, so no rule returns data and nothing pages. An external meta-monitor (a separate small Prometheus or a vendor heartbeat / dead-man's switch) would catch this.` With meta-monitoring on: `The external meta-monitor pages: "metrics platform down".`
- Bill: `At {live} series and {samplesMonth} samples/month: CloudWatch ≈ ${CloudWatch} (per metric), AMP ≈ ${AMP}, GMP ≈ ${GMP} (per sample), self-hosted ≈ ${selfHosted} + people.`

### 2.9 Failure presets (buttons above the canvas; each sets canvas state + params, resets all else to defaults)

| Preset | Real incident / trap | Settings | What the user sees *(computed with 2.5, indicative)* |
|---|---|---|---|
| **One `customer_id` label** | Cloudflare 2023: untrusted label values → OOM → lost observability | defaults + label `customer_id (2,000)`, k 14, p 25% | `extra = 2,000 × 0.25 × 14 × 1,999 ≈ 14.0 M`; live ≈ 16.0 M, head ≈ 18.0 M; memory ≈ 432 GB vs 288 GB → **150%: OOM crash loop, writes rejected, alerting blind**; ingest ≈ 1.07 M samples/s → 142% CPU. CloudWatch ≈ $814 k/month vs ≈ $115 k before. Limit 5 M → 13 M new series rejected, memory 42%. Drop label → back to 2 M series, 19%. |
| **Hourly pod churn** | Data/Infra lens: autoscaling + CI jobs with a `pod` label | targets 5,000 · series 500 · churn 24/day · range 7 d · matched 10 k | live = 2.5 M but head = 10 M → memory ≈ 240 GB / 288 = **83%** at only 167 k samples/s; 7 d query touches 1.69 M series → ≈ 35 s (+1 s decode on the 5 m tier). Churn 0 → head 2.5 M (21%), query ≈ 1.3 s. |
| **Year-long dashboard on raw data** | SaaS lens: "keep raw forever" + an annual SLO panel | downsampling off · raw retention 395 d · range 365 d · matched 1 k | samples = 1,000 × 365 × 5,760 ≈ 2.1 B → **rejected (> 50 M)**; even unlimited ≈ 105 s. Downsampling on → 1 h tier 8.76 M samples, ≈ 0.4 s decode + 7.3 s series overhead from churn 1/day (366 k incarnations); churn 0 → ≈ 0.5 s. |
| **Alert rules can't keep up** | FAANG lens: thousands of rules on raw series on one ruler (Monarch: 95% of queries are standing) | rules 3,000 · series per rule 10 k · rule interval 15 s | evalSamples = 3,000 × 10,000 × 20 = 600 M per round → **30 s per 15 s round, 50% skipped, alerts ≥ 30 s late**. Ruler shards 16 → 1.9 s. Then fail zones a and b with meta-monitoring off → **blind**; on → external page. (3,000 rules also exceeds AMP's 2,000-rules default quota: note.) |

Reset (built-in) calls `onReset`. Presets display a one-line caption under the buttons.

---

## 3. Cloud & Open-Source Deep Comparison (`<TradeoffMatrix />`)

`category` values: `Managed Prometheus-compatible`, `Vendor metrics (per-metric billing)`, `General time-series DB`, `Self-run Prometheus scale-out`. Providers: `aws`, `azure`, `gcp`, `oss`. No prices in cells except where verified; prices go in notes.

Different axis from earlier matrices: CloudWatch, Bigtable, Azure Monitor and Prometheus tooling appeared in M23 for SLO/burn-rate support and in M13 for engine family. Here the axis is **billing unit, cardinality guard, retention/downsampling, ingest model and scale ceiling**.

### 3.1 Criteria

| key | label | kind | unit | higherIsBetter | description |
|---|---|---|---|---|---|
| `billing` | Billing unit | text | | | What grows the bill |
| `cardGuard` | Cardinality guard | text | | | How it protects itself from series explosions |
| `retention` | Retention / downsampling | text | | | Default retention, tiers |
| `ingest` | Ingest model | text | | | Pull, push, remote write, agent |
| `ceiling` | Series ceiling | text | | | Documented active-series limit |
| `cardCost` | High-cardinality tolerance | rating | | true | 5 = adding series is cheap and safe |
| `ops` | Ease of running | rating | | true | 5 = nothing to run |

### 3.2 Options

| id | name | provider | category | billing | cardGuard | retention | ingest | ceiling | cardCost | ops |
|---|---|---|---|---|---|---|---|---|---|---|
| `amp` | Amazon Managed Service for Prometheus | aws | Managed Prometheus-compatible | Samples ingested + GB stored + query samples processed *(verified)* | Active-series quota auto-scales 2 M → 50 M; throttles if usage doubles or +10 M vs 30-min baseline *(verified)* | 150 days default *(unverified)*; no downsampling *(unverified)* | Remote write (agent / ADOT / managed collector) | 50 M default, 2 B max per workspace *(verified)* | 3 | 4 |
| `cloudwatch` | CloudWatch custom metrics | aws | Vendor metrics (per-metric billing) | Per metric (= unique name + dimension combination) per month, tiered $0.30 / $0.10 / $0.05 *(verified)* + PutMetricData requests | None: every combination is a billed metric | 15 months with automatic rollup (1 m → 5 m → 1 h) *(unverified)* | Push (PutMetricData, EMF logs) | Not the constraint; the bill is | 1 | 5 |
| `timestream` | Timestream (for InfluxDB / LiveAnalytics) | aws | General time-series DB | InfluxDB: instance hours + storage *(unverified)*; LiveAnalytics closed to new customers since 20 Jun 2025 *(verified)* | Instance memory (InfluxDB) | Configurable | Push (line protocol) | Instance size | 2 | 3 |
| `azmon-prom` | Azure Monitor managed service for Prometheus | azure | Managed Prometheus-compatible | Samples ingested + samples processed by queries *(verified units; prices not returned)* | Per-workspace limits *(unverified)* | 18 months included in ingestion price *(verified)* | Managed scrape agent / remote write | *(unverified)* | 3 | 4 |
| `adx` | Azure Data Explorer | azure | General time-series DB | Cluster compute + storage *(unverified)* | Columnar; cardinality is a query-cost issue, not a memory cliff *(unverified)* | Hot cache vs total retention policies *(unverified)* | Push / ingestion pipelines | Cluster size | 4 | 2 |
| `gmp` | Google Cloud Managed Service for Prometheus | gcp | Managed Prometheus-compatible | Samples ingested, tiered $0.06 → $0.024 per M *(verified)*; read API per series returned | Cost scales with samples; Monarch-backed *(unverified)* | 24 months *(unverified)* | Managed / self-deployed collection, PromQL | Monarch scale *(unverified)* | 4 | 5 |
| `cloud-mon` | Cloud Monitoring custom metrics | gcp | Vendor metrics (per-metric billing) | Per MiB ingested for non-Prometheus metrics *(unverified)* | Per-metric label and series limits *(unverified)* | 24 months *(unverified)* | Push (API / Ops Agent) | Quota-bound | 2 | 5 |
| `prom` | Prometheus (single server) | oss | Self-run Prometheus scale-out | Your RAM | `sample_limit` (fails whole scrape), label limits *(verified, Cloudflare)* | 15 days default *(unverified)* | Pull; agent mode for remote write | One node's RAM (Cloudflare: up to ~30 M series per instance) *(verified)* | 2 | 3 |
| `mimir` | Grafana Mimir / Cortex | oss | Self-run Prometheus scale-out | Your cluster | Per-tenant series/ingest limits; shuffle sharding *(unverified)* | Unlimited in object storage; no downsampling *(unverified)* | Remote write | 1 B active series tested (~1,500 replicas, ~7,000 cores, 30 TiB RAM) *(verified)* | 3 | 2 |
| `thanos` | Thanos | oss | Self-run Prometheus scale-out | Your cluster | Inherits Prometheus limits | Object storage + 5 m / 1 h downsampling *(unverified details)* | Sidecar on Prometheus or receive (remote write) | Many Prometheus shards | 3 | 2 |
| `victoria` | VictoriaMetrics | oss | Self-run Prometheus scale-out | Your cluster | `-maxSeries`-style limits, cardinality explorer *(unverified)* | Retention flag; downsampling in enterprise *(unverified)* | Pull (vmagent) and push (many protocols) | *(unverified)* | 4 | 3 |
| `m3` | M3 (M3DB) | oss | Self-run Prometheus scale-out | Your cluster | Ingest-time rollup / storage policies *(verified, Uber 2018)* | Per-metric policies, e.g. 10 s / 2 d, 1 m / 30 d, 1 h / 5 y *(verified)* | Remote write via coordinator | 6.6 B series at Uber (2018) *(verified)* | 4 | 1 |
| `influx` | InfluxDB 3 | oss | General time-series DB | Your cluster / cloud usage | Columnar (Parquet) engine relaxes series-cardinality limits of 1.x/2.x *(unverified)* | Configurable | Push (line protocol) | *(unverified)* | 4 | 3 |

### 3.3 Notes (expandable per row; render all)

- **AMP:** A series is "active" if it got a sample in the past 2 h, so churned series count toward the quota. Default 50 M active series, max 2 B; ingestion rate auto-set to 1/30 of the series limit up to 1,666,666 samples/s; 50 M samples and 12 M series per query per 24 h; 95-day max query range; 2,000 rules per workspace; minimum rule interval 30 s; out-of-order window 60 s default, 600 s max; samples older than 1 h refused; throttling is a token bucket and rejects whole batches *(all verified, AMP quotas page, Dec 2026)*. Pricing: $0.90 per 10 M samples for the first 2 B samples/month, $0.03/GB-month storage, $0.10 per billion query samples processed *(verified)*; higher volume tiers *(unverified)*.
- **CloudWatch:** "Each unique combination of dimensions" is a separate metric *(verified)*: a `customer_id` dimension with 2,000 values on 14 metrics on 500 hosts is 14 M billed metrics, ≈ $700 k/month at the $0.05 tier. Request charges for PutMetricData are extra; the pricing page shows two inconsistent request rates, so check the calculator *(verified inconsistency)*. Embedded Metric Format turns log lines into metrics: same per-metric billing.
- **Timestream:** LiveAnalytics stopped accepting new customers on 20 June 2025; AWS points to Timestream for InfluxDB *(verified)*. Treat it as legacy for new designs.
- **Azure Monitor managed Prometheus:** Billed per samples ingested and per samples processed by queries; ingestion includes 18 months of retention *(verified; prices not returned by the page)*. Query-processing billing means expensive dashboards cost money, not just latency.
- **Azure Data Explorer:** Columnar store (Kusto); good for high-cardinality event-style telemetry queried ad hoc, less natural for PromQL-style alert rules *(unverified)*. Cost is cluster-sized, so cardinality hurts query time rather than an OOM cliff.
- **GMP:** Tiers: $0.06/M samples to 50 B, $0.048 to 250 B, $0.036 to 500 B, $0.024 above; read API $0.50 per M series returned after the first 1 M; write calls free *(verified via pricing page in search)*. Lowering scrape frequency is the documented cost lever. Built on Monarch *(unverified)*.
- **Cloud Monitoring custom metrics:** Billed by ingested bytes for non-Prometheus metrics *(unverified)*; per-metric label limits make it a poor home for exploding labels.
- **Prometheus:** Upstream `sample_limit` fails the *whole* scrape when exceeded; Cloudflare patched it to skip only new series and added a TSDB-wide series cap *(verified)*. Memory per series varies; estimate with `go_memstats_alloc_bytes / prometheus_tsdb_head_series` *(verified)*. Head: chunks ≤120 samples, 2 h chunk range, full chunks mmapped since v2.19, block cut at 3 h *(verified, Vernekar)*. `--query.max-samples` default 50 M *(verified)*.
- **Mimir / Cortex:** RF 3 ingestion, 3 B ingested → 1 B stored after compaction dedup; split-and-merge compactor (150 compactor replicas for one 1 B-series tenant, all compactions within 12 h); query sharding cut heavy queries ~10× (37.7 s → 3.9 s); chunk-write jitter cut ingester p99 from 45 s to 3 s *(all verified, Grafana 2022)*.
- **Thanos:** Global view over many Prometheus servers via sidecars, or a receive path for remote write; compactor downsamples to 5 m after ~40 h and 1 h after ~10 d *(unverified)*.
- **VictoriaMetrics:** Single-binary or cluster; known for lower RAM per series *(unverified vendor claims; benchmark before citing numbers)*.
- **M3:** Uber moved off Graphite (manual resharding, no replication) and Cassandra (compaction cost unjustified for immutable metrics); M3DB with M3TSZ (Gorilla-derived) compression; 3 replicas per region via quorum writes, no cross-region replication, global queries fan out; downsampling at ingest via storage policies matched on labels *(verified, Uber 2018)*.
- **InfluxDB 3:** Moved to a columnar engine on object storage *(unverified)*; check current product split (Core / Enterprise / Cloud) before citing.

Footnote: `Indicative; verify against current vendor docs. "Verified Dec 2026" means read on the build date; unmarked or (unverified) cells need a check. Ratings are relative within this table. Datadog, New Relic and Grafana Cloud are per-series/per-metric SaaS vendors covered in the SaaS-lens note, not rows (no provider slot).`

SaaS-lens note (render under the matrix): Datadog includes 100 custom metrics per host on Pro and 200 on Enterprise, counted hourly and pooled across the account; overage is "billed based on usage" *(verified, pricing page)*. Like CloudWatch, a custom metric is a name + tag combination *(unverified definition)*.

---

## 4. AI-Systems Angle (concise; render in the Cloud & AI tab)

- **GPU fleet telemetry is a cardinality multiplier.** DCGM-style exporters emit dozens of metrics per GPU, × 8 GPUs per node, × MIG slices, × `model` and `tenant` labels on the inference server's own metrics. A 2,000-node GPU fleet can out-series a 20,000-node CPU fleet *(design estimate)*. Label by `model` and `pool`, not by request or prompt.
- **Token metrics tempt per-user labels.** "Tokens per user" and "cost per customer" are billing facts: compute them from request logs or a metering pipeline (M24), not as `user_id` labels on Prometheus counters.
- **Latency histograms for LLM serving.** Time-to-first-token and inter-token latency span 10 ms to 60 s; fixed buckets either blow up series (fine buckets × labels) or blur the tail. Native/exponential histograms *(AMP caps them at 200 buckets, verified)* keep one series per label set; never average per-replica p99s.
- **Eval and drift metrics are low-rate, long-retention series.** Hourly eval scores per model version want years of retention and no downsampling loss: store them as raw low-frequency series or in a warehouse, not in a 15 s-scrape tier with 5 m rollups.
- **Text-to-PromQL agents generate expensive queries.** An LLM that writes `sum by (pod) (rate(x[30d]))` against raw data hits the 50 M-sample limit or the query-processing bill (Azure, AMP). Give agents recording rules and downsampled tiers, and apply per-caller query limits.

---

## 5. Flawed Design Doc Exercise

### 5.1 The RFC (≈300 words; `DesignDocCritique`, `storageKey: 'mastery-14-metrics-tsdb-rfc'`)

```ts
doc: {
  title: 'RFC-522: Fleet Metrics Platform v2',
  author: 'Priya Natarajan, Observability Platform',
  status: 'In review',
  date: '2026-12-04',
  reviewers: ['Observability', 'SRE', 'Customer Success Engineering'],
  sections: [
    { heading: 'Context', blocks: [{ type: 'p', content: [
      'We run 40 independent Prometheus servers, one per team, and nobody can query across them. ',
      'This RFC replaces them with one horizontally scaled, Prometheus-compatible cluster in each region. ',
      'Agents on every host remote-write to a distributor tier, which forwards samples to a ring of ingesters.'
    ]}]},
    { heading: 'Write path', blocks: [{ type: 'p', content: [
      { text: 'The distributor hashes the metric name to choose three ingesters, so every query for a metric is served by one replica set and never needs a fan-out. ', flawId: 'shard-by-metric-name' },
      'Ingesters keep the last three hours in memory with a write-ahead log and upload two-hour blocks to object storage. ',
      'A compactor merges blocks and removes the duplicate replicas.'
    ]}]},
    { heading: 'New dimensions', blocks: [{ type: 'p', content: [
      'Account managers want latency per customer, which today needs a log search. ',
      { text: 'We add customer_id and the raw request path as labels on the http_request_duration_seconds histogram exported by every API pod. ', flawId: 'unbounded-histogram-labels' },
      'Other services keep their current labels.'
    ]}]},
    { heading: 'Dashboards and SLOs', blocks: [{ type: 'p', content: [
      'Raw samples are kept for 14 days, then five-minute rollups for two years. ',
      { text: 'Each service exports a client-side p99 summary, and the fleet p99 panel and the latency SLO alert use the average of the per-pod p99 values, which the rollups also store as averages. ', flawId: 'averaged-quantiles' },
      'Panels default to the last 24 hours.'
    ]}]},
    { heading: 'Alerting', blocks: [{ type: 'p', content: [
      'Alert rules move from the team servers into the cluster ruler. ',
      { text: 'The platform\'s own health alerts, such as ingester memory and dropped samples, are rules in the same ruler and route through the same Alertmanager, so there is one alerting path to maintain. ', flawId: 'self-monitoring-loop' },
      'Migration runs team by team over six weeks.'
    ]}]}
  ]
}
```
(Word count ≈ 300. Plain segments are kept at similar lengths so no flaw sentence stands out.)

### 5.2 Flaws and Staff-level review comments

| id | severity | category | location | Flaw |
|---|---|---|---|---|
| `shard-by-metric-name` | critical | Series placement | Write path, sentence 1 | Hash by metric name: the biggest metric (histogram buckets on every pod) lands on 3 ingesters; can't scale past the largest metric |
| `unbounded-histogram-labels` | critical | Cardinality | New dimensions, sentence 2 | `customer_id` × raw path on a histogram × every API pod: multiplicative series explosion, OOM cascade |
| `averaged-quantiles` | major | Data model | Dashboards and SLOs, sentence 2 | Averaging per-pod p99 summaries (and storing averages in rollups) is not a fleet p99; SLO alert computed on a meaningless number |
| `self-monitoring-loop` | major | Alerting dependencies | Alerting, sentence 2 | The platform alerts on itself through itself: when ingesters OOM, the alerts about it can't evaluate or route |

**Comments (Staff reviewer; `fix` is the collapsible "Suggested fix"):**

1. **`shard-by-metric-name`:** "Hashing by metric name puts *all* series of a metric on the same three ingesters. Our largest metric is `http_request_duration_seconds_bucket`: 14 series per label set on every API pod, probably 20–30% of all series. Those three ingesters hit memory and CPU limits while the rest of the ring idles, and adding ingesters doesn't help, because the hot metric can't be split. The fan-out it saves is cheap (queriers already merge across ingesters); the hot spot is not." **Fix:** "Hash the full label set (metric name + all labels) so series spread evenly, keep zone-aware RF 3, and rely on query sharding by series for big queries. If locality matters for a specific workload, shuffle-shard per tenant, not per metric."
2. **`unbounded-histogram-labels`:** "Series = buckets × label combinations × pods. With 14 series per histogram, 2,000 customers and, say, 5,000 distinct raw paths (IDs embedded in URLs make this unbounded), one API pod can emit 14 × 2,000 × 5,000 = 140 M series in theory; even the realised combinations over a 3-hour head window will be millions per pod. Series are hashed evenly, so every ingester runs out of memory at the same time, restarts, replays the WAL with the same series, and crash-loops: we lose all metrics, not just this one. Cloudflare's rule is never to take label values from untrusted input. Per-customer latency is a question for logs or traces." **Fix:** "Use a templated route label (`/orders/{id}`), not the raw path; keep `customer_id` out of metrics and answer per-customer latency from request logs or traces with exemplars; if a top-N customers view is needed, add a bounded `customer_tier` label or a recording rule over a sampled log stream. Enforce per-tenant and per-metric series limits that drop *new* series, label-count and length limits, and a CI check that estimates added series against spare capacity."
3. **`averaged-quantiles`:** "The mean of per-pod p99s isn't the fleet p99: a pod serving 1% of traffic with a 5 s p99 moves the average as much as a pod serving 40%, and a tail concentrated on a few pods disappears when averaged. Client-side summaries can't be aggregated across pods at all, and averaging them again into 5-minute rollups makes it worse. The SLO alert is evaluating an invented number." **Fix:** "Export histograms (bucket counters; native histograms where supported) and compute `histogram_quantile(0.99, sum by (le) (rate(...[5m])))` across the fleet; make rollups keep bucket counts (sum/count per bucket), not averages of quantiles; better still, define the SLO as the share of requests under a threshold (a ratio of bucket counters), which aggregates exactly. (Which SLO and burn-rate windows to alert on is M23.)"
4. **`self-monitoring-loop`:** "If ingesters OOM, the ruler can't read ingester-memory or dropped-samples metrics, and if the Alertmanager runs on the same cluster it can't send anything either. The outage that most needs a page is the one this design can't report, and every team's alerts go silent with it. Monarch avoids storage dependencies on its alerting path for exactly this reason; Google SRE asks who monitors the monitor." **Fix:** "Run a small, independent meta-monitoring Prometheus (other region or account) that scrapes the platform's own components and alerts through a separate notification path; add a dead-man's-switch heartbeat alert that pages when it stops arriving at an external service; keep a few critical service alerts on local agents during migration."

(Flaw numbers are indicative; recompute in the review text if RFC inputs change.)

---

## 6. Interview Drills & Back-of-the-Envelope Calculator

### 6.1 Estimation exercise (`kind: 'estimate'`, id `mastery-14-metrics-tsdb-sizing`, difficulty `core`)

**Prompt:** "Size a Prometheus-compatible metrics cluster for 4,000 hosts emitting 1,500 series each, scraped every 15 s, replicated 3× in ingesters at ~8 KB of RAM per series replica, on 64 GB ingesters you run at 50% memory. Stored samples cost ~1.3 bytes. Then price it on Google Managed Service for Prometheus and test one proposed label."

**Givens:** 4,000 hosts · 1,500 series/host · 15 s interval · RF 3 · 8 KB per series replica · 64 GB ingesters at 50% target · 1.3 B/sample · 30-day raw retention · 1 month = 2.592 M s · GMP: $0.06/M samples to 50 B, $0.048/M next 200 B, $0.036/M next 250 B, $0.024/M above · Proposed: add `customer_id` (2,000 values) to one 14-series histogram on 1,000 API hosts.

| Input id | Label | Unit | Answer | Tolerance | Hint |
|---|---|---|---|---|---|
| `series` | Active series | series | 6,000,000 | 1.2 | 4,000 × 1,500. |
| `samples` | Ingest rate | samples/s | 400,000 | 1.2 | Series ÷ 15 s. |
| `ram` | Ingester RAM needed | GB | 144 | 1.3 | 6 M × 3 × 8 KB. |
| `ingesters` | Ingesters at 50% of 64 GB | ingesters | 5 | 1.3 | 144 ÷ 32 = 4.5 → round up (6 to keep 3 zones even). |
| `raw` | Raw storage for 30 days | TB | 1.35 | 1.5 | 400k × 86,400 × 30 × 1.3 B (one copy after dedup). |
| `gmp` | GMP monthly bill | $ | 34,483 | 1.3 | Samples/month = 400k × 2.592 M ≈ 1,037 B; apply the tiers. |
| `after` | Active series after the label | series | 34,000,000 | 1.3 | Extra = 1,000 × 14 × (2,000 − 1). |

**Solution (step-by-step check):**
1. Series: `4,000 × 1,500 = 6 M`.
2. Samples: `6 M ÷ 15 = 400,000/s`.
3. RAM: `6 M × 3 × 8,000 B = 144 GB` (plus head churn: with hourly restarts multiply by ~4).
4. Ingesters: `144 ÷ (64 × 0.5) = 4.5` → 5; in practice 6 (2 per zone) so a zone loss doesn't strand a replica.
5. Raw storage: `400,000 × 86,400 × 30 × 1.3 ≈ 1.35 TB`: about $31/month in object storage. Storage is not the cost driver; RAM is.
6. GMP: `400k × 2.592 M = 1,036.8 B samples`. `50,000 M × $0.06 = $3,000`; `200,000 M × $0.048 = $9,600`; `250,000 M × $0.036 = $9,000`; `536,800 M × $0.024 = $12,883`; total ≈ **$34,483/month**. Doubling the scrape interval to 30 s halves samples and cuts the bill to ≈ $15–16 k (fewer samples fall into the cheap tiers).
7. Label: `1,000 × 14 × 1,999 ≈ 28 M` extra → ≈ 34 M series, 5.7×: RAM ≈ 816 GB → ~26 ingesters at 50%, GMP ≈ 5.7× samples, CloudWatch-style per-metric billing ≈ $1.7 M/month at the $0.05 tier. Answer per-customer latency from logs/traces instead.

### 6.2 Defend exercises (`kind: 'defend'`; ids prefixed `mastery-14-metrics-tsdb-`; `minWords` 80)

**D1: `billion-series` (difficulty `staff`), "Design the metrics backend for 1 billion active series."** Prompt: "Google-scale fleet: 1 B active series, 15 s resolution, alerts must evaluate within 30 s of a sample arriving, dashboards up to 13 months. Walk through ingestion, memory, storage, querying and alerting with numbers." Rubric:
- *Ingest math:* "1 B ÷ 15 s ≈ 67 M samples/s; × RF 3 ≈ 200 M appends/s; at ~8 KB per replica ≈ 24 TB RAM (Mimir's test: ~1,500 replicas, ~7,000 cores, 30 TiB RAM)" / mid: "use Kafka and Cassandra" / red flag: no memory estimate.
- *Placement:* "hash full label sets, zone-aware RF 3, dedup at compaction (3 B → 1 B), shuffle-shard tenants; regional autonomy (Monarch zones) so one region's failure doesn't blind others".
- *Compression and head:* "Gorilla delta-of-delta + XOR (~1.3 B/sample), 2 h chunks, WAL, mmapped full chunks; Monarch's collection aggregation (36:1) for the worst-cardinality metrics".
- *Query:* "split by time and shard by series, downsampled tiers for long ranges, per-query sample limits, results cache".
- *Alerting:* "standing queries / recording rules at ingest, sharded ruler, evaluation close to the data (zone-level pushdown), meta-monitoring outside the system".
Model answer: as above; names cardinality limits per tenant and per metric as a first-class part of the design and explains why recent data stays in RAM.

**D2: `cardinality-oom` (difficulty `core`), "Prometheus is OOM-crash-looping at 3 a.m."** Prompt: "After an evening deploy, your main Prometheus restarts every 10 minutes: it OOMs during WAL replay. Dashboards and alerts are down. Diagnose, mitigate now, and prevent it." Rubric:
- *Mechanism:* "A new high-cardinality label (or churn) raised head series; restart replays the WAL holding the same series, so it OOMs again" / mid: "give it more memory" only / red flag: "delete the data directory" without saying what is lost.
- *Diagnosis:* "`prometheus_tsdb_head_series` trend, TSDB status page top metrics/labels by series count, diff of the deploy's metrics, `scrape_series_added`".
- *Immediate:* "Bigger instance temporarily or move the WAL aside (losing up to ~3 h of data) to get alerts back; drop the label with `metric_relabel_configs`; set `sample_limit` / label limits on the offending job".
- *Prevent:* "Series limits that drop new series instead of failing scrapes, CI checks on added series (Cloudflare), label allowlists, alert on head-series growth rate from an external meta-monitor".
- *Communication:* "Declares the observability gap, uses external checks/logs meanwhile".
Model answer: as above, with the explicit trade-off of discarding the WAL vs extended outage.

**D3: `vendor-bill` (difficulty `core`), "Our metrics bill tripled; build or buy?"** Prompt: "A 60-engineer SaaS pays per custom metric (CloudWatch/Datadog style). The bill tripled in a quarter after teams added `tenant_id` dimensions. Leadership asks whether to self-host Prometheus/Mimir." Rubric:
- *Root cause:* "Per-metric billing counts each dimension combination; `tenant_id` multiplied metrics by the tenant count" / mid: "vendor raised prices" / red flag: "self-host because it's free".
- *Reduce first:* "Drop or bucket `tenant_id` (tiers, top-N), move per-tenant detail to logs/analytics, aggregate in the agent, delete unused metrics (usage analysis)".
- *Pricing model:* "Per-sample managed Prometheus (AMP/GMP) charges for samples, not combinations, so cost scales with series × frequency; compute both for the current series count".
- *Build vs buy:* "Self-hosted RAM + storage is cheap; on-call, upgrades and capacity planning for a stateful cluster are ~1–2 engineers; break-even needs numbers".
- *Guardrails:* "Budgets/alerts on series count, CI checks, per-team cost attribution".
Model answer: cut cardinality first (usually 50–80% of the bill), then compare per-metric vendor vs per-sample managed Prometheus with the real series count; self-host only with a platform team.

### 6.3 Quick-check MCQ (`kind: 'mcq'`, id `mastery-14-metrics-tsdb-truths`, difficulty `warmup`)
**Prompt:** "Which statements about metrics storage are true?"
- Averaging each pod's p99 gives the fleet p99 if every pod reports. (Wrong: quantiles don't average; aggregate histogram buckets, then compute the quantile.)
- In Gorilla's XOR encoding, a value identical to the previous one is stored in a single bit. **(correct)** Explanation: about half of Facebook's values compressed to one bit.
- A series whose pod was deleted stops using ingester memory at its next scrape. (Wrong: it stays in the head for 1–3 h until the block is cut and head GC runs.)
- Adding a label with 2,000 values to a 14-series histogram on 1,000 hosts adds about 28 million series. **(correct)** Explanation: `1,000 × 14 × 1,999`.
- Downsampling to 5-minute aggregates cuts storage roughly 20× compared with 15 s raw data. (Wrong: each downsampled point keeps several aggregates (count, sum, min, max…), so savings are closer to 4×; the win is query cost.)

---

## 7. Verified Reading Room

URLs below were fetched in this session (Dec 2026); the five primary readings were re-fetched and their quoted figures re-confirmed on 5 Dec 2026. None is in the Continuity Ledger.

1. **Pelkonen et al. (Facebook). "Gorilla: A Fast, Scalable, In-Memory Time Series Database" (PVLDB 8(12), 2015).** https://www.vldb.org/pvldb/vol8/p1816-teller.pdf *(located by search; not read)* · summary read: https://blog.acolyer.org/2016/05/03/gorilla-a-fast-scalable-in-memory-time-series-database/ *(loaded)*
   *Takeaway:* Facebook kept the last 26 hours of 2 B+ series in RAM as a write-through cache in front of HBase, using delta-of-delta timestamps (96% in one bit) and XOR-encoded values (51% in one bit) for ~12× compression, which made reads >70× faster. It worked because monitoring queries overwhelmingly hit recent data and tolerate losing a few points, so durability could be relaxed in exchange for memory-speed reads.
2. **Adams et al. (Google). "Monarch: Google's Planet-Scale In-Memory Time Series Database" (PVLDB 13(12), 2020).** https://www.vldb.org/pvldb/vol13/p3181-adams.pdf *(loaded; text extracted)* · abstract: https://research.google/pubs/monarch-googles-planet-scale-in-memory-time-series-database/ *(loaded)*
   *Takeaway:* Monarch stores data in memory and keeps Spanner, Bigtable and Colossus off its alerting path because those systems depend on Monarch for monitoring; zones work through outages of global components. Collection-time aggregation (delta buckets with an admission window) averaged 36 inputs per stored series, and 95% of its 6 M+ QPS were standing queries, showing that a monitoring system is designed around alert evaluation and cardinality reduction, not ad-hoc queries.
3. **Cloudflare. "How Cloudflare runs Prometheus at scale" (3 Mar 2023).** https://blog.cloudflare.com/how-cloudflare-runs-prometheus-at-scale/ *(loaded)*
   *Takeaway:* 916 Prometheus servers hold ~4.9 B series (up to ~30 M per instance); a single metric with untrusted label values can OOM a server and take observability down with it. Cloudflare's fix was layered limits (labels, lengths, per-scrape samples), patches that skip new series instead of failing whole scrapes, and CI checks that require spare capacity before series-adding changes merge.
4. **Pracucci (Grafana Labs). "How we scaled our new Prometheus TSDB Grafana Mimir to 1 billion active series" (2022).** https://grafana.com/blog/2022/04/08/how-we-scaled-our-new-prometheus-tsdb-grafana-mimir-to-1-billion-active-series/ *(loaded)*
   *Takeaway:* One billion series needed ~1,500 replicas, ~7,000 cores and 30 TiB RAM, with 3 B replicated series deduplicated to 1 B at compaction by a split-and-merge compactor. The wins came from removing synchronised work (jittered chunk writes cut ingester p99 from 45 s to 3 s), cheaper ring gossip (−90% CPU) and query sharding (~10× faster heavy queries).
5. **Skillington (Uber). "M3: Uber's Open Source, Large-scale Metrics Platform for Prometheus" (7 Aug 2018).** https://www.uber.com/blog/m3/ *(loaded)*
   *Takeaway:* Uber left Graphite (manual resharding, no replication) and Cassandra (compaction cost unjustified for immutable metrics) for M3DB with Gorilla-derived compression, 3 replicas per region and no cross-region replication. Per-metric storage policies downsample at ingest (e.g. 10 s for 2 days, 1 m for 30 days, 1 h for 5 years), which is cheaper than downsampling via later compaction at 6.6 B series.

Supplementary (loaded): Vernekar "Prometheus TSDB (Part 1): The Head Block" (2020): https://ganeshvernekar.com/blog/prometheus-tsdb-the-head-block/ · AMP service quotas: https://docs.aws.amazon.com/prometheus/latest/userguide/AMP_quotas.html · AMP pricing: https://aws.amazon.com/prometheus/pricing/ · CloudWatch pricing: https://aws.amazon.com/cloudwatch/pricing/ · Timestream for LiveAnalytics availability change: https://docs.aws.amazon.com/timestream/latest/developerguide/AmazonTimestreamForLiveAnalytics-availability-change.html · Google Cloud Observability pricing: https://cloud.google.com/products/observability/pricing (tiers via search result) · Azure Monitor pricing: https://azure.microsoft.com/en-us/pricing/details/monitor/ (units only; prices blank to the fetcher) · Datadog pricing: https://www.datadoghq.com/pricing/.

Considered and not cited: Reinartz "Writing a Time Series Database from Scratch" (fabxc.org, DNS failure at fetch) · Google SRE book Ch 6 (source book, not a reading) · Prometheus `--query.max-samples` default (confirmed via search of Debian-packaged docs) · Netflix Atlas, Datadog Husky, Bigtable OSDI 2006 (not fetched).

---

## 8. Builder notes and deliberate deviations

- Folder `src/chapters/mastery/14-metrics-tsdb/`, registry `id: 'mastery-14-metrics-tsdb'`, `book: 'mastery'`, `number: 14`, title `Design a Metrics / Time-Series Store`. Tabs (storageKey `mastery-14-metrics-tsdb-tabs`): Core & Simulator · Cloud & AI Map · Design Doc Critique · Interview Drills · Real-World Blogs.
- Core & Simulator tab: the pipeline table and the series formula from section 1, the seven "why naive fails" points as a compact list, the three trade-offs, then Metrics Pipeline Lab. Keep the brief under one screen; put the Gorilla encoding detail in a collapsible.
- Copy the shape of `ddia/06-replication` (`Simulator.tsx` with presets + Advanced `<details>` with three sub-headings). The built-in `qps` slider is reused as **Targets** (`unit: 'targets'`); its value is not a request rate.
- Controls that don't apply are disabled with `disabledText` (e.g. label `k`/`p` show `n/a (no label)` when label is `none`).
- Deliberate deviation 1: bytes per in-memory series (8 KB), ingester sample throughput, scan rate, per-series query overhead and ruler throughput are single indicative constants; real values depend on label sizes, chunk encoding and version. Monarch's ~790 B/series (750 TB ÷ 950 B) and Mimir's ~10 KB/replica (30 TiB ÷ 3 B incl. all components) bracket it; both are derived from verified totals.
- Deliberate deviation 2: churn is modelled as a head multiplier `1 + c·3/24` (worst case of the verified 1–3 h linger) and as extra series incarnations in long queries; block index growth uses an indicative 200 B per series-day.
- Deliberate deviation 3: OOM is all-or-nothing across the ring (even hashing). Real rings have some skew, so the first ingesters fail slightly earlier; the event text says so.
- Deliberate deviation 4: push vs pull changes only events (dead-target detection, backlog replay), not the math.
- Deliberate deviation 5: AMP volume tiers beyond 2 B samples, Azure prices, Cloud Monitoring per-MiB pricing, Thanos downsampling thresholds and aggregate count, default retentions (Prometheus 15 d, AMP 150 d, CloudWatch 15 months, GMP 24 months), GMP-on-Monarch, VictoriaMetrics and InfluxDB 3 claims are from memory and must be verified or removed before shipping.
- All ids and storage keys prefixed `mastery-14-metrics-tsdb-`.
