# Spec: M12 · Design a Video Streaming Platform

- **Slug / chapter id:** `mastery-12-video-streaming` → `src/chapters/mastery/12-video-streaming/` (`index.tsx`, `sim.ts`, `data.tsx`, `Simulator.tsx`).
- **Type:** Case Study → pressures `mastery-11-object-storage-cdn` (reuses its tiered hit-ratio model: `H(n, α)` Zipf helper and the Che solver, imported from `../11-object-storage-cdn/sim.ts`, never re-derived here).
- **Synthesized sources:** Alex Xu SDI Vol 1 Ch 14 Design YouTube (upload flow, transcoding DAG, preprocessor / DAG scheduler / resource manager / task workers, pre-signed upload URLs, parallel GOP processing, cost-saving via popular-content-only CDN and on-demand encoding of the long tail) · DDIA 2nd Ed Ch 11 Batch Processing (workflows of jobs, materialised intermediate state, fault tolerance by re-running tasks, the requirement that task outputs be deterministic and committed atomically so retries are invisible) · Vitillo *Understanding Distributed Systems* (2nd ed) Ch 15 Content Delivery Networks (edge caching, origin offload; used through M11's model).
- **3-Lens angle:** FAANG = caches embedded inside ISP networks serve the popular head (pre-positioned in off-peak fill windows), the long tail goes to CDN/origin, and rendition count × catalog size drives storage and encode cost. Data/Infra = transcoding is a DAG of batch tasks on preemptible workers; the task size decides how much work a spot reclaim destroys, and outputs must be idempotent (deterministic keys, atomic manifest publish) so retries never corrupt what players fetch. SaaS = use Mux / Cloudflare Stream / MediaConvert; the design question is cost per minute delivered and when owning delivery starts to pay.
- **Overlap boundary (enforced):**
  - Tiered CDN hit ratio, shield merge, purge blast radius, GeoDNS vs anycast, EC vs replication, signed-URL cache keys are `mastery-11-object-storage-cdn`. Here the CDN edge + shield is **one node pair whose hit ratio is computed by M11's helper**; nothing about purge, routing or durability is re-taught. No CDN/purge/cache-key RFC flaw.
  - Queue backlog/lag semantics, commit protocols and consumer rebalances are `mastery-05-logs-and-queues`; the task queue here is a priority work queue measured in worker-minutes, not a log. Retry storms (`ddia-06`), backoff/jitter (AWS reading) and herd formulas (M03) are not re-taught; the retry lesson here is **work lost per preemption and idempotent outputs**, not retry amplification.
  - Replication, quorum, LWW and failover are B1/B2; no replication, retry-storm or LWW flaw.
  - Real-time connections are `mastery-08-chat-system`: player telemetry may be mentioned as a WebSocket/SSE use, nothing more. Live streaming (LL-HLS, ingest of RTMP/SRT) is mentioned in the brief only.
  - Stream processing exactly-once (M19), job schedulers with leases/fencing (M16, M15) are out of scope: the DAG scheduler here is a black box with priorities; lease/fencing correctness is one sentence pointing to M15/M16.
  - Readings exclude GitHub 2018, Cloudflare 2020 Byzantine, Dynamo, Discord trillions, AWS retries and every Continuity Ledger source.
- **Primitives used:** `ArchitectureCanvas` (controlled mode, 2 views, 4 presets, Advanced drawer with 4 sub-groups, `renderPanel` with one stacked bar and one Recharts chart per view), `TradeoffMatrix` (with `category`), `DesignDocCritique`, `ExerciseCard` (`estimate` + `mcq` + 3× `defend`).
- **Honesty rule:** Every constant (encode speeds, cost factors, ladder bitrates, prices, appliance costs, dip shapes) is **indicative**. Facts marked *(verified Dec 2026)* were read from the source in this session; *(unverified)* facts come from memory and must be checked before the matrix ships. The ingest model is a steady-state queueing approximation (Sakasegawa M/M/c plus Cobham two-class priority) with Poisson preemptions; the ABR model is a per-minute fluid buffer model over nine bandwidth quantiles, not a trace-driven player. The UI footnote says "indicative; verify against current docs".

---

## 1. The Mental Model (Executive Brief)

### Core problem
Accept uploads from millions of creators over flaky mobile links, turn each into a ladder of renditions players can switch between, make the video playable quickly, and deliver billions of minutes a day at a cost per minute the business can afford. Three systems, one product:

| Stage | Question | Senior answer |
|---|---|---|
| **Ingest (upload)** | How does a 3 GB file survive a phone moving between cell towers? | Resumable / multipart upload: a session (S3 multipart upload id, GCS resumable session URI valid up to one week *(verified Dec 2026)*), parts sized so the part count fits the provider limit (S3: 5 MiB–5 GiB parts, ≤ 10,000 parts, max object 48.8 TiB *(verified Dec 2026)*), the client asks for the persisted offset and resends only what is missing. Upload directly to object storage with a pre-signed URL; the API never proxies bytes. |
| **Processing (transcoding DAG)** | How long until it is playable, and what does a spot reclaim cost? | Split the source into GOP-aligned chunks, build a per-video DAG (split → encode chunk × rung → package → publish), run chunk tasks in parallel **while the upload is still arriving** (Facebook SVE: 2.3×–9.3× faster time-to-share than the monolithic pipeline *(verified Dec 2026)*). Tasks short enough to finish inside the preemption notice (EC2: 2 minutes *(verified Dec 2026)*; GCE Spot: 120 s if configured, otherwise best-effort ≤ 30 s *(verified Dec 2026)*). A high-priority lane for a fast-start rung so something is watchable even when the fleet is behind. |
| **Outputs & delivery** | What does the player fetch, and from where? | Write-once, content-addressed segment keys; the manifest (HLS playlist / DASH MPD) is published **atomically** once its segments exist, so a retried task can never mix two encodes. The player's ABR picks a rung per segment; the popular head sits in caches near users (ISP-embedded appliances or CDN edge, M11 math), the long tail is served from CDN/origin and may not even have its top rungs encoded. |

### Why naive solutions fail at scale
1. **"Upload with one PUT and retry on failure."** Time to a failure is roughly exponential: a 36-minute upload on a link that drops 10×/hour completes on a given attempt with probability `e^(−6) ≈ 0.25%`. Retrying the whole file never converges; resumable parts make each attempt ~7 seconds long and the expected time ≈ the raw transfer time.
2. **"Transcoding is retryable, so run it all on spot."** Retryable is not free. A task of length `T` under preemption rate `θ` takes `(e^(θT) − 1)/θ` in expectation when it restarts from zero: a 16-hour 2160p whole-file encode at 10% reclaims/hour takes ≈ 2.5× its work. Chunk the work so each task is shorter than the notice window, and the same fleet loses almost nothing.
3. **"Encode the full ladder for everything at upload."** Rendition count × catalog size is the storage and compute bill, and most uploads are long-tail videos that are watched a handful of times. Encode a fast-start rung and the mid ladder at upload; encode top rungs (1080p+ / 4K / extra codecs) when a video crosses a popularity threshold, or just-in-time.
4. **"Stream segments as they finish into a playlist."** Encoders are not bit-for-bit deterministic across retries or hosts; a retried chunk overwriting `seg_17.ts` while a player already cached `seg_16.ts` from the first attempt yields timestamp/GOP discontinuities, and an incrementally appended playlist can reference a segment that the retry is mid-way through rewriting. DDIA Ch 11's rule: task outputs are invisible until the task commits, and committing is atomic.
5. **"Pick the bitrate from the user's measured throughput."** Throughput estimates are noisy (TCP, HTTP and ABR interact); Netflix's buffer-based approach cut rebuffer rate 10–20% at the same video rate *(verified Dec 2026, Huang et al. 2014)*, and a year-long randomised trial found that sophisticated schemes struggle to beat a simple buffer-based controller in the wild *(verified Dec 2026, Puffer)*. Starting at the top rung makes startup slow and stalls on mobile.
6. **"One fixed ladder for every title."** A cartoon looks fine at 1080p and 1 Mbps; a confetti-filled sports shot does not. Per-title (and per-shot) ladders pick rungs on the quality-vs-bitrate convex hull; Mux reports an ML-predicted hull beat a static ladder on ~84% of a test set *(verified Dec 2026)*. (Taught in the brief and matrix; not simulated.)
7. **"Pull-through caching is enough for a big premiere."** It works for steady demand; for a scheduled release, pre-positioning the title in ISP caches during the off-peak fill window keeps fill traffic off peak transit and the first viewers off origin (Open Connect: Netflix-supplied appliances inside ISPs, ISP supplies power, space and connectivity *(verified Dec 2026)*; "nightly content fills" *(verified Dec 2026)*).

### The 3 trade-offs interviewers actually probe
1. **Task granularity vs overhead vs preemption.** *Mid-level:* "use a queue and workers; retry on failure". *Senior/Staff:* chunk length sets three costs at once: per-task scheduling/startup overhead (tiny chunks waste), work lost per reclaim (long tasks waste exponentially), and stitching complexity (GOP alignment, audio as a separate track). Pick chunks that finish inside the preemption notice; drain on notice; keep a small on-demand floor for the fast-start lane.
2. **Encode-everything-upfront vs lazy/just-in-time rungs.** *Mid-level:* "precompute every rendition so playback is fast". *Senior/Staff:* the head/tail split decides it: pre-encode the fast-start and mid rungs for all, top rungs and extra codecs (HEVC/AV1) only for videos that will be watched enough to amortise the encode (codec efficiency pays back in egress only on the head); storage tiering for cold renditions; re-derive renditions from the mezzanine instead of keeping everything forever.
3. **Own the delivery stack vs managed per-minute pricing.** *Mid-level:* "use a CDN". *Senior/Staff:* compute cost per 1,000 minutes delivered: managed list prices are ≈ $1 per 1,000 minutes (Cloudflare Stream; Mux 1080p after 100k free) *(verified Dec 2026)*; at multi-Tbps scale, committed CDN egress at fractions of a cent per GB is ~10× cheaper per minute, and ISP-embedded caches cut it further, but you then own encoding, packaging, DRM, player and on-call.

Also in the brief (short paragraphs, not simulated): **HLS vs DASH and CMAF** (one set of fMP4 segments, two manifests), **DRM and signed playback** (license server is a separate hot path; token per session, not per segment URL — cache keys are M11), **thumbnails/captions/content moderation as DAG branches** (they never block the fast-start rung), **live streaming** (same ladder and ABR; segments are produced in real time so the DAG is a pipeline per stream and latency is a segment-length budget), **player telemetry** (QoE beacons: startup time, rebuffer ratio, bitrate; may ride WebSocket/SSE, see M08 for connection scaling).

---

## 2. Interactive Simulator Spec: "Upload-to-Play Lab"

One canvas, two views (Segmented at the top of `extraControls`): **Ingest** (uploader → upload API → preprocessor/DAG builder → priority task queues → spot encode workers → packager/manifest → object store) and **Delivery** (viewers → playback steering → ISP-embedded caches / CDN edge → origin shield → object store). Canvas state (qps, failed nodes, partition) is shared. The built-in qps slider is **uploads per minute** and is used in the Ingest view; in the Delivery view it is shown disabled with `disabledText`-style label `n/a (delivery view)` if the canvas supports it, otherwise hidden by controls config (same approach as M11's Durability view). The ladder chosen in Ingest is the ladder the Delivery view's ABR switches across.

Fixed model assumptions (stated in the canvas description): uploads arrive as a Poisson stream; preemptions are Poisson per worker; a preempted task restarts from zero unless it is inside the notice window with drain on; all chunks of one rung cost the same; viewers watch titles from the head with the full ladder; bandwidth per viewer is lognormal with a fixed dip pattern; all prices indicative.

### 2.1 Nodes

| id | label | kind | x | y | sublabel | failable |
|---|---|---|---|---|---|---|
| `uploader` | Creators | client | 5 | 22 | `{U}/min · {D} min each` | no |
| `upload-api` | Upload API (sessions) | service | 19 | 22 | `single PUT` / `resumable {partMiB} MiB parts` | yes (sessions survive; in-flight PUTs lost) |
| `preproc` | Preprocessor / DAG builder | service | 33 | 22 | `{tasksPerUpload} tasks/upload` | no |
| `queue` | Task queues (hi / lo) | queue | 47 | 22 | `wait hi {Wq_hi} · lo {Wq_lo}` | no |
| `workers` | Spot encode workers | service | 61 | 22 | `{W} workers · {ρ}%` | yes (= spot pool reclaimed; on-demand floor remains) |
| `packager` | Packager + manifest | service | 75 | 22 | `atomic publish` / `in-place` | no |
| `store` | Object store (mezzanine + segments) | storage | 91 | 50 | `+{TB/day} TB/day` | yes |
| `viewers` | Viewers | client | 5 | 78 | `{V} concurrent · median {m} Mbps` | no |
| `steering` | Playback steering | lb | 19 | 78 | `ABR: {policy}` | no |
| `isp` | ISP-embedded caches | cache | 40 | 66 | `{ispShare}% of bytes` / `off` | yes (= traffic falls back to CDN) |
| `cdn` | CDN edge | cache | 40 | 90 | `hit {H_cdn}%` | no |
| `shield` | Origin shield | cache | 66 | 84 | `hit {H_s}%` | yes (= CDN misses go to the store) |

`height = 440`. No `capacityQps`. Groups: `{ id: 'ingest', label: 'Ingest & transcoding', x: 1, y: 6, w: 82, h: 32 }`, `{ id: 'delivery', label: 'Delivery (M11 tiers reused)', x: 1, y: 56, w: 75, h: 42 }`.

### 2.2 Edges

| id | from → to | async | label |
|---|---|---|---|
| `e-up` | uploader → upload-api | no | `{U×fileGB} GB/min` |
| `e-pre` | upload-api → preproc | no | `chunks as they land` / `after upload completes` |
| `e-enq` | preproc → queue | no | `{taskRate}/min tasks` |
| `e-work` | queue → workers | no | `{demand} worker-min/min` |
| `e-retry` | workers → queue | yes | `{restarts}/min restarts` |
| `e-pack` | workers → packager | no | `segments` |
| `e-pub` | packager → store | no | `manifest publish` |
| `e-view` | viewers → steering | no | `{V×avgMbps} Gbps` |
| `e-isp` | steering → isp | no | `{ispGbps} Gbps` |
| `e-cdn` | steering → cdn | no | `{cdnGbps} Gbps` |
| `e-fill` | isp → shield | yes | `off-peak fill` / `pull-through {fillGbps} Gbps` |
| `e-cs` | cdn → shield | no | `{cdnMissGbps} Gbps misses` |
| `e-so` | shield → store | no | `{originGbps} Gbps` |

Canvas `controls.partition = { label: 'Cut ISP caches from the fill path', severs: ['e-fill'] }`. In the Ingest view delivery edges are `idle` and vice versa (the store stays active in both).

Health: `workers` degraded `ρ > 0.8`, critical `ρ ≥ 1`; `queue` degraded when `Wq_lo > 10 min`, critical when saturated; `upload-api` degraded when expected upload time > 2× raw transfer time, critical when 3-attempt failure > 10%; `packager` critical when outputs are `in-place` and exposure > 0; `isp` degraded when partitioned in pull-through mode; `steering` critical when rebuffer ratio > 5%, degraded > 1%; `store` down when failed (everything fails).

### 2.3 Controls (always visible: ≤ 5 per view)

**Ingest view**

| # | Control | Type | Range / options | Default |
|---|---|---|---|---|
| 1 | Uploads per minute | built-in `qps` slider, unit `uploads/min` | 1 – 3,000 (steps 1, 2, 10, 30, 100, 300, 1,000, 1,500, 3,000) | 300 |
| 2 | Mean source length | Segmented (min) | 1 · 5 · 30 · 120 | 5 |
| 3 | Rendition ladder | Segmented | `4 rungs (≤ 720p)` · `5 rungs (≤ 1080p)` · `7 rungs (≤ 2160p)` | 5 rungs |
| 4 | Task granularity | Segmented | `Whole file per rung` · `Chunked` | Chunked |
| 5 | Spot reclaim rate | Slider (% of workers per hour) | 0, 1, 5, 10, 20 | 5 |

**Delivery view**

| # | Control | Type | Range / options | Default |
|---|---|---|---|---|
| 1 | Concurrent viewers | Slider | 100k, 500k, 2M, 5M, 20M | 2M |
| 2 | ABR policy | Segmented | `Fixed top rung` · `Throughput-based` · `Buffer-based` | Throughput-based |
| 3 | Median viewer bandwidth | Slider (Mbps) | 1, 3, 8, 25 | 8 |
| 4 | ISP-embedded caches | Segmented | `Off` · `On, off-peak prefill` · `On, pull-through` | Off |
| 5 | Popularity skew (Zipf α) | Slider | 0.6, 0.8, 0.9, 1.0, 1.2 | 0.9 |

Plus built-in click-to-fail and the partition toggle.

### 2.4 Advanced drawer (`<details>`, collapsed; four sub-groups)

**Upload** (Ingest view)

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Upload mode | Segmented | `Single PUT (restart on failure)` · `Resumable parts` | Resumable | upload time |
| Part size | Segmented (MiB) | 8 · 64 · 512 | 8 | parts count, S3 10,000-part check |
| Uplink bandwidth | Segmented (Mbps) | 2 · 10 · 50 | 10 | raw transfer time |
| Connection drops per hour | Slider | 0, 2, 10, 30 | 10 | upload restarts |

**Transcoding** (Ingest view)

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Encode workers W | Slider | 500, 2,000, 5,000, 10,000, 20,000 | 10,000 | capacity |
| Chunk length (s) | Segmented | 4 · 10 · 30 · 120 | 30 | task length; disabled `n/a (whole file)` |
| Drain on 2-min notice | Toggle | on / off | on | protected tail of each task |
| Fast-start rung first (priority lane) | Toggle | on / off | on | Cobham two-class wait |
| Top rungs (≥ 1080p) | Segmented | `Encode for every upload` · `Only for hot videos` | Every upload | compute, storage |
| Hot share | Segmented | 2% · 5% · 20% | 5% | lazy-rung weight; disabled when `Every upload` |
| Outputs | Segmented | `Write-once keys + atomic manifest` · `Overwrite in place + append to playlist` | Write-once | exposure metric |

**Delivery** (Delivery view)

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Catalog titles N | Segmented | 10k · 100k · 1M | 100k | Zipf head share |
| ISP cache capacity (% of catalog) | Slider | 1, 5, 20 | 5 | K_isp |
| Viewers behind embedded ISPs | Slider (%) | 30, 60, 90 | 60 | coverage |
| CDN edge capacity (% of catalog) | Slider | 0.5, 2, 10 | 2 | M11 Che helper |
| Player buffer target (s) | Segmented | 10 · 30 · 60 | 30 | dip absorption |
| Network dip | Segmented | `10 s to 40%` · `30 s to 20%` · `60 s to 10%` | `10 s to 40%` | dip length / depth |

**Cost** (both views)

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| CDN egress $/GB | Segmented | 0.002 · 0.005 · 0.02 · 0.05 | 0.005 | delivery $ |
| Worker pricing | Segmented | `Spot` · `On-demand` | Spot | compute $; `On-demand` forces reclaim rate 0 (Slider shows `disabledText: 'on-demand'`) |

### 2.5 State rules and math (pure, deterministic, bounded)

`simulate = makeSimulate(params)` memoized on params; no randomness. Every output passes through `finite()`. All `exp` arguments clamped to `[−50, 50]`; divisions use `max(·, 1e-9)`.

**Constants (indicative)**
```
LADDER (rung: bitrate Mbps, encode cost factor c relative to 1080p H.264):
  240p 0.4/0.10 · 360p 0.8/0.20 · 480p 1.4/0.35 · 720p 2.8/0.60 · 1080p 5.0/1.00 · 1440p 9.0/1.80 · 2160p 16.0/4.00
  4 rungs = 240–720p (Σb 5.4, Σc 1.25) · 5 rungs = 240–1080p (Σb 10.4, Σc 2.25) · 7 rungs = all (Σb 35.4, Σc 8.05)
FAST_RUNG       = 360p
SPEED           = 0.5      // source-minutes of 1080p per worker-minute → a rung costs 2c worker-min per source-min
TASK_OVERHEAD   = 2 s      // scheduling + container start + segment upload per task
NOTICE_MIN      = 2        // EC2 interruption notice (verified); used when drain is on
ON_DEMAND_FLOOR = 0.10     // share of W that is on-demand and survives a full spot reclaim
PACKAGE_MIN     = 0.2      // packaging + manifest publish after the last task
SRC_MBPS        = 12       // phone 1080p source bitrate
S3_MAX_PARTS    = 10000    // verified
WAIT_CAP_MIN    = 1440     // ">24 h (saturated)"
STORAGE_GB_MO   = 0.021    // object storage $/GB-month (unverified)
WORKER_MIN_SPOT = 0.0008   // $/worker-minute (≈ $0.05/h, indicative); on-demand ×3
SEG_S           = 4        // segment length for ABR / startup
Z               = [−1.645, −1.036, −0.674, −0.385, 0, 0.385, 0.674, 1.036, 1.645]   // 9 equal-weight bandwidth quantiles
SIGMA_BW        = 0.9
TTFB_MS         = { isp: 10, cdnHit: 30, shield: 120, origin: 300 }
TITLE_MIN       = 20       // mean catalog title length
ISP_SITES       = 1000
OCA_GBPS        = 40;  OCA_MONTH = 800     // per appliance, amortised (indicative, unverified)
MANAGED         = { cfStream: { deliver1k: 1.00, store1k: 5.00 }, mux: { deliverMin: 0.001, freeMin: 100000, storeMin: 0.003 } }  // verified Dec 2026 list prices
SEC_PER_MONTH   = 2,592,000;  AVG_TO_PEAK = 0.5
```

**Step 1: upload.**
```
fileGB   = D × 60 × SRC_MBPS / 8 / 1000
Traw     = D × SRC_MBPS / uplink                       // minutes
φ        = drops / 60                                  // per minute
single:    Tup = φ == 0 ? Traw : min((e^(φ·Traw) − 1)/φ, WAIT_CAP_MIN)
           fail3 = (1 − e^(−φ·Traw))^3                 // share of uploads abandoned after 3 attempts
resumable: parts = ceil(fileGB × 1000 / (partMiB × 1.048576)); tp = Traw / parts
           Tup = φ == 0 ? Traw : min(parts × (e^(φ·tp) − 1)/φ, WAIT_CAP_MIN); fail3 = 0
           partsOverLimit = parts > S3_MAX_PARTS      // event: raise part size
upload-api failed: single → every in-flight upload restarts (event); resumable → uploads pause and resume from the persisted offset
```

**Step 2: tasks per upload and expected task time.**
```
rungs     = ladder rungs; weight_r = (lazy && bitrate_r ≥ 5.0) ? hotShare : 1
θ         = workerPricing == 'onDemand' ? 0 : reclaim / 100 / 60        // per minute
o         = TASK_OVERHEAD / 60
whole:    n_r = 1,                     T_r = D × 2 c_r
chunked:  n_r = max(1, D × 60 / chunkS), T_r = (chunkS / 60) × 2 c_r
L_r       = drain ? max(0, T_r + o − NOTICE_MIN) : T_r + o              // exposed (unprotected) span
E_r       = θ == 0 ? T_r + o : (e^(θ·L_r) − 1)/θ + (T_r + o − L_r)        // expected worker-minutes incl. rework
restarts_r = θ == 0 ? 0 : e^(θ·L_r) − 1                                 // expected restarts per task
work      = Σ_r weight_r n_r T_r ; spent = Σ_r weight_r n_r E_r
waste     = 1 − work / spent        (split: overhead Σ n o, rework spent − work − overhead)
demand    = U × spent               // worker-min per minute
W_eff     = workers failed ? W × ON_DEMAND_FLOOR : W
ρ         = demand / W_eff
```

**Step 3: queueing (Sakasegawa + Cobham, bounded).**
```
meanE     = spent / Σ_r weight_r n_r
P         = min(ρ, 1)^(sqrt(2(W_eff + 1)) − 1)
W0        = P × meanE / W_eff
priority on:  demand_hi = U × n_fast × E_fast ; ρ_hi = demand_hi / W_eff
              Wq_hi = ρ_hi < 1 ? min(W0 / (1 − ρ_hi), WAIT_CAP_MIN) : WAIT_CAP_MIN
              Wq_lo = ρ < 1 ? min(W0 / ((1 − ρ_hi)(1 − ρ)), WAIT_CAP_MIN) : WAIT_CAP_MIN
priority off: Wq_hi = Wq_lo = ρ < 1 ? min(W0 / (1 − ρ), WAIT_CAP_MIN) : WAIT_CAP_MIN
backlogGrowth = ρ ≥ 1 ? (demand − W_eff) / W_eff : 0   // minutes of full-fleet work added per minute
```

**Step 4: time to playable.**
```
chunked (pipelined with upload; the last chunk lands at Tup):
  TTP_fast = Tup + Wq_hi + E_fast + PACKAGE_MIN
  TTP_all  = Tup + Wq_lo + max_r E_r + PACKAGE_MIN
whole file (starts after the upload completes):
  same formulas; E_r is the whole-file time, so max_r E_r dominates
lazy top rungs: TTP_all reports the non-lazy rungs; the hint says "top rungs encoded when the video turns hot"
cap every value at WAIT_CAP_MIN (label ">24 h (saturated)")
```

**Step 5: outputs (idempotency exposure).**
```
p_r       = θ == 0 ? 0 : 1 − e^(−θ·L_r)                  // probability a task is restarted at least once
pVideo    = 1 − Π_r (1 − p_r)^(weight_r n_r)              // video has ≥ 1 restarted task
inPlace:  exposed/day = U × 1440 × pVideo   // videos where a retry rewrote keys a player or the playlist may already reference
writeOnce: exposed = 0 (retries write new keys; the manifest flips once, atomically)
```
Label: "exposed", not "corrupted": the metric is the count of videos where a torn or mixed output is possible, which is the correct framing for an RFC review.

**Step 6: storage and compute cost (Ingest view).**
```
TBday    = U × AVG_TO_PEAK × 1440 × D × Σ_r weight_r b_r × 60 / 8 / 1e6
storage$ added per day = TBday × 1000 × STORAGE_GB_MO      // per month, for each day of uploads
compute$ = U × AVG_TO_PEAK × spent × 43,200 × WORKER_MIN_SPOT × (onDemand ? 3 : 1)
```

**Step 7: ABR and rebuffering (Delivery view).** For each quantile `q` (weight 1/9): `thr_q = m × e^(SIGMA_BW × Z_q)`, `thrDip_q = thr_q × dipDepth`, dip length `dipS` once per minute.
```
rung(x) = largest ladder bitrate ≤ x, or the lowest rung if none
fixed:      r = top rung ; rDip = r ; rStart = r
throughput: r = rung(0.8 × thr) ; rDip = r (estimate lags the dip) ; rStart = rung(0.8 × thr) after a 1st segment at the 2nd rung
buffer:     r = rung(0.9 × thr) ; rDip = rung(thrDip) ; rStart = lowest rung
steadyStall = 60 × max(0, r / thr − 1)                         // s per minute of content
dipStall    = max(0, dipS × (1 − thrDip / rDip) − B)
stall_q     = min(steadyStall + dipStall, 600)
rebuffer    = mean_q stall_q / (60 + stall_q)                  // ≤ 0.91
avgMbps     = mean_q ((60 − dipS) r + dipS × rDip) / 60
startup_q   = TTFB(tier) / 1000 + SEG_S × rStart / thr_q        // seconds; capped 30
startup p90 = 8th quantile of sorted startup_q (labelled "p90 (approx)")
```

**Step 8: head/tail serving (uses M11).**
```
H = M11 H(n, α) helper
K_isp     = N × ispPct / 100
prefill:  ispShare = coverage × H(K_isp)/H(N)                   // top-K pre-positioned (assumes perfect popularity forecast; caption says so)
pull:     ispShare = coverage × M11Che(per-site title rates, K_isp)   // LRU, per site = V × coverage / ISP_SITES viewers
off / isp failed: ispShare = 0
cdnShare  = 1 − ispShare ; H_cdn = M11Che(title rates of the remaining traffic, N × cdnPct / 100)
H_s       = shield failed ? 0 : M11Che(merged CDN miss stream, N × 0.5)
bytes Gbps: total = V × avgMbps / 1000 ; isp = total × ispShare ; cdn = total × cdnShare
            cdnMiss = cdn × (1 − H_cdn) ; origin = cdnMiss × (1 − H_s)
partition (fill path cut): prefill → no change now, event "tonight's fill fails: new titles miss tomorrow"; pull → ISP misses fall back to CDN via steering:
            ispShare_eff = coverage × prefillShare_hit_only (hits served, misses re-steered), + TTFB_MS.origin added to missed startups
TTFB tier per quantile for startup: weighted by ispShare / cdn hit / shield / origin
```

**Step 9: delivery cost.**
```
GBmonth  = total × AVG_TO_PEAK × SEC_PER_MONTH / 8           // Gbps → GB
cdn$     = GBmonth × cdnShare × egressPerGB
isp$     = ispShare > 0 ? ceil(total × ispShare / OCA_GBPS) × OCA_MONTH : 0
storage$ = N × TITLE_MIN × Σ_r b_r × 60 / 8 / 1000 × STORAGE_GB_MO
minutes  = V × AVG_TO_PEAK × SEC_PER_MONTH / 60
per1k    = (cdn$ + isp$ + storage$) / max(minutes / 1000, 1e-9)
managed: cfStream$ = minutes / 1000 × 1.00 + N × TITLE_MIN / 1000 × 5.00
         mux$      = max(0, minutes − 100000) × 0.001 + N × TITLE_MIN × 0.003
```

**Bounds at slider extremes.** 3,000 uploads/min, 120-min sources, 7 rungs, whole file, 20% reclaim, drain off: `θ·L` for 2160p = `0.2/60 × 960 ≈ 3.2` (within clamp), `ρ ≫ 1` → `P = 1`, waits `>24 h (saturated)`, backlog growth finite. Reclaim 0 → `θ = 0` branches avoid `0/0`. Single PUT at 2 Mbps, 120 min, 30 drops/h: `φ·Traw = 0.5 × 720 = 360` → clamped to 50 → `Tup` capped `>24 h`, `fail3 = 1`. Median 1 Mbps, fixed 16 Mbps: `steadyStall` capped 600 s → rebuffer ≤ 91%. N = 10k, ISP 20%: `H(K)/H(N) ≤ 1`. All workers failed: `W_eff = 0.1 W`. Store failed: every playback and publish fails; metrics read `n/a (store down)`.

### 2.6 Metrics row (≤ 8 per view)

**Ingest**

| Label | Value | Tone |
|---|---|---|
| Upload time | `{Tup} ({Tup/Traw}× raw) · {fail3}% abandon after 3 tries` | ok ≤ 1.2×, warn ≤ 2×, bad |
| Fleet utilisation | `{ρ}% of {W_eff} workers` / `saturated: +{backlogGrowth} min of work per min` | ok < 70%, warn < 100%, bad |
| Work wasted | `{waste}% (rework {r}% · overhead {o}%)` | ok < 5%, warn < 20%, bad |
| First playable ({FAST_RUNG}) | `{TTP_fast}` | ok < 2 min, warn < 30 min, bad |
| All rungs ready | `{TTP_all}` | ok < 30 min, warn < 6 h, bad |
| Output exposure | `0 (write-once)` / `{exposed}/day videos ({pVideo}%) with retried tasks writing in place` | ok 0, bad otherwise |
| Storage added | `{TBday} TB/day · +${storage$}/month per day` | neutral |
| Compute / month | `${compute$}` | neutral |

**Delivery**

| Label | Value | Tone |
|---|---|---|
| Rebuffer ratio | `{rebuffer}%` | ok < 0.5%, warn < 2%, bad |
| Avg bitrate | `{avgMbps} Mbps` | neutral |
| Startup p90 (approx) | `{startup} s` | ok < 2, warn < 5, bad |
| Served from ISP caches | `{ispShare}% · {ispGbps} Gbps` | neutral |
| Origin egress | `{origin} Gbps (CDN hit {H_cdn}%, shield {H_s}%)` | ok < 1% of total, warn < 5%, bad |
| Cost per 1,000 min | `${per1k}` | neutral |
| Managed equivalent | `Cloudflare Stream ${cfStream$} · Mux ${mux$} / month (list)` | neutral |
| Delivery / month | `${cdn$ + isp$} + storage ${storage$}` | neutral |

Tooltips give the one-line formula (e.g. `expected task time = (e^(θL) − 1)/θ + protected tail`, `rebuffer = stall / (play + stall)`).

### 2.7 `renderPanel`
1. **Ingest:** a 100% stacked bar of worker time: `emerald` useful encode, `amber` overhead, `rose` rework lost to reclaims, `zinc` idle (`1 − ρ`, 0 when saturated). Under it a Recharts line chart: x = chunk length (4, 10, 30, 120 s, then `whole`), series `all rungs ready (min)` and `work wasted (%)` (two y axes), evaluated with current params; vertical marker at the current setting. Shows the U-shape (overhead at 4 s, exponential rework for whole files).
2. **Delivery:** a 100% bar of bytes: `emerald` ISP caches, `sky` CDN hit, `amber` shield/origin; then a Recharts line chart: x = median bandwidth (1, 2, 3, 5, 8, 12, 25 Mbps, log), series rebuffer ratio for each ABR policy at the current ladder/buffer/dip. All values through `finite()`; no animation under `prefers-reduced-motion`.

### 2.8 Events (each failure explains why)
- Single PUT: `Each attempt must survive {Traw} min without a drop; at {drops}/h that happens with probability {e^(−φTraw)}. Expected time {Tup}; {fail3}% of uploads give up after 3 tries. Resumable parts make each attempt {tp×60} s long.`
- Resumable, too many parts: `{parts} parts of {partMiB} MiB exceeds S3's 10,000-part limit for this file; raise the part size.`
- Upload API down: `{single ? 'Every in-flight single PUT is lost and restarts from byte 0.' : 'Resumable sessions survive; clients query the persisted offset and resume when the API returns.'}`
- Whole file on spot: `The {topRung} task runs {T_top} worker-min; at {reclaim}%/h a reclaim hits it with probability {p_top} and it restarts from zero. Expected {E_top} worker-min ({E_top/T_top}×). Chunking into {chunkS} s tasks makes each one shorter than the 2-minute notice.`
- Drain off: `Without draining on the 2-minute notice, even short tasks lose their partial work on every reclaim.`
- Tiny chunks: `{chunkS} s chunks spend {overhead}% of worker time on scheduling and startup; longer chunks amortise it.`
- Fleet saturated, no priority: `Demand {demand} worker-min/min exceeds {W_eff} workers: the shared queue grows {backlogGrowth} min of work per minute and nothing becomes playable until the spike passes or the fleet scales.`
- Saturated with priority: `The fast-start lane needs only {ρ_hi}% of the fleet, so {FAST_RUNG} is playable in {TTP_fast} while higher rungs wait.`
- Workers failed: `The spot pool was reclaimed; {ON_DEMAND_FLOOR×100}% on-demand floor ({W_eff} workers) remains. {priority ? 'The fast-start lane keeps new uploads watchable.' : 'Every task now queues behind the backlog.'}`
- In-place outputs: `{pVideo}% of videos have at least one restarted task. Writing to fixed keys and appending to the playlist as segments finish lets a player fetch segments from two different encodes, or a playlist entry whose segment is being rewritten. Write each attempt to a new key and publish the manifest once, atomically.`
- Lazy top rungs: `Only {hotShare}% of uploads get ≥ 1080p rungs; storage added drops from {full} to {lazy} TB/day and compute by {x}%.`
- Fixed top rung: `Viewers below {top} Mbps stall: {share}% of sessions cannot sustain the top rung. Rebuffer ratio {rebuffer}%.`
- Throughput-based under dips: `During a {dipS} s dip to {depth}% of throughput, the throughput estimate lags and the player drains its {B} s buffer: {stall} s of stalls per minute in the lower quantiles. Buffer-based selection steps down as the buffer drains.`
- ISP prefill: `{ispShare}% of bytes come from caches inside ISPs, pre-positioned during the off-peak fill window; only the tail reaches the CDN.`
- Pull-through: `ISP caches fill on demand: steady hit ratio is LRU's ({ispShare}%), and new titles are fetched at peak.`
- Fill path cut: `{prefill ? 'Tonight\'s fill fails; today\'s viewing is unaffected, tomorrow\'s new titles will miss.' : 'Pull-through misses cannot fill, so steering sends those requests to the CDN (+latency).'}`
- Shield failed: `CDN misses go straight to the object store (see M11 for shield math): origin egress {origin} Gbps.`
- Cost comparison: `At {minutes} minutes/month you pay ${per1k} per 1,000 min; managed list price ≈ $1.00 per 1,000 min delivered.`

### 2.9 Failure presets (buttons above the canvas; each sets view + canvas state + params, resets all else to defaults)

Numbers below were computed by hand from steps 1–7 with the constants above; the builder recomputes and updates captions.

| Preset (name) | Real incident / trap | Settings | What the user sees (approx) |
|---|---|---|---|
| **Feature films, whole-file encodes on spot** | "Transcoding is retryable, so run it on spot" (RFC flaw `whole-file-spot-tasks`) | Ingest · 2 uploads/min · D 120 · 7 rungs · Whole file · reclaim 10%/h · drain on · uplink 50 Mbps · resumable | 2160p task 960 worker-min → expected ≈ 2,364 (2.5×); work wasted ≈ 47%; first playable (360p) ≈ 29 min upload + ≈ 50 min; all rungs ≈ 40 h. Chunked 30 s → waste ≈ 3% (overhead), all rungs ≈ 4 min after the last chunk lands; ρ drops from ≈ 0.72 to ≈ 0.40. |
| **Viral spike on one FIFO** | Upload burst (Super Bowl ad, breaking news) with no fast-start lane; SVE's priority queues | Ingest · 1,500 uploads/min · D 5 · 5 rungs · Chunked 30 s · W 10,000 · priority off | Demand ≈ 36,250 worker-min/min vs 10,000: saturated, +2.6 min of fleet work per minute; first playable `>24 h (saturated)`. Priority on → 360p lane ρ_hi ≈ 0.35, first playable ≈ upload + < 1 min while 1080p waits. |
| **Mobile single-PUT upload** | Phone uploads restarted from byte 0 (RFC flaw `single-put-upload`) | Ingest · D 30 (2.7 GB) · uplink 10 Mbps · 10 drops/h · Single PUT | Raw 36 min; expected `>24 h` (≈ 40 h); ≈ 99% abandon after 3 attempts. Resumable 8 MiB → 322 parts of ≈ 6.7 s, ≈ 36.4 min, 0% abandon. |
| **Top rung on mobile networks** | Player pinned to the highest rendition / ladder top for "quality" | Delivery · 7 rungs (top 16 Mbps) · median 3 Mbps · ABR Fixed top rung | Rebuffer ratio ≈ 72%; startup p90 > 20 s. Throughput-based → ≈ 0% at avg ≈ 2.7 Mbps; with dip `30 s to 20%` and buffer 10 s, throughput-based stalls in low quantiles while buffer-based stays ≈ 0. |

(Traps reachable without a preset: **in-place outputs** — Outputs `Overwrite in place` with any reclaim rate > 0; **full ladder for the long tail** — Top rungs `Encode for every upload` vs `Only for hot videos` with 7 rungs; **pull-through vs prefill** — ISP mode + partition toggle; **spot pool reclaimed** — fail `workers` with priority on/off.)

Reset calls `onReset` to restore defaults and the Ingest view. Each preset shows a one-line caption.

---

## 3. Cloud & Open-Source Deep Comparison (`<TradeoffMatrix />`)

Video pipeline axis (the ledger asked: "M12 should matrix video pipeline products"). `category` values: `Encoding service`, `Full video platform`, `Self-hosted`. Providers: `aws`, `azure`, `gcp`, `oss` (`oss` also used for Mux, Cloudflare Stream and Bitmovin as "outside the three clouds"; footnote says so). Media CDN appears only as a delivery note. CloudFront, Front Door, Cloud CDN, S3/Blob/GCS are **not** re-matrixed (M11).

### 3.1 Criteria

| key | label | kind | unit | higherIsBetter | description |
|---|---|---|---|---|---|
| `billing` | Billing unit | text | | | What you pay per |
| `ladder` | Ladder / per-title | text | | | Who designs the rendition ladder |
| `ingest` | Upload / ingest | text | | | How sources get in, and limits |
| `delivery` | Delivery | text | | | Included or bring-your-own CDN |
| `gotcha` | Gotcha | text | | | What surprises teams |
| `ops` | Ops burden (5 = least) | rating | | true | |

### 3.2 Options

| id | name | provider | category | billing | ladder | ingest | delivery | gotcha | ops |
|---|---|---|---|---|---|---|---|---|---|
| `mediaconvert` | AWS Elemental MediaConvert | aws | Encoding service | Normalized output minutes: Basic $0.0075 → $0.0038, Professional $0.0120 → $0.0036 per min by volume tier (US East Ohio); multipliers by resolution/codec, e.g. HD AVC 2×, 4K HEVC multi-pass 14× *(verified)* | You define outputs; automated ABR ladder option *(unverified)* | Jobs read from S3 | Bring your own (CloudFront, M11) | 10-second minimum per output and per-second billing *(verified)*: many tiny outputs cost more than they look | 4 |
| `transcoder-api` | Google Cloud Transcoder API | gcp | Encoding service | Per output minute by SD/HD/UHD tier *(unverified; pricing page did not load)* | Job templates / presets *(unverified)* | Jobs read from Cloud Storage | Bring your own (Cloud CDN / Media CDN) | Batch only; per-title tuning is yours *(unverified)* | 4 |
| `azure-ams` | Azure Media Services (retired) | azure | Full video platform | Retired 30 June 2024; accounts read-only, then deleted after ~90 days *(verified)* | n/a | n/a | n/a | Migration to partners (Bitmovin, MediaKind, Ravnur) or a static HLS/DASH-from-storage tool; Azure Media Player retired too *(verified)* | 1 |
| `mux` | Mux Video | oss | Full video platform | 1080p: input free (basic), $0.03125/min (plus, live); storage $0.003/min-month; delivery $0.001/min after 100k free min/month *(verified)* | Managed; ML-predicted per-title ladders (2018 write-up) *(verified)* | Direct uploads / URL ingest *(unverified detail)* | Included (multi-CDN) *(unverified detail)* | Priced per minute, not per GB: high-bitrate 4K costs more per minute *(verified: 2K/4K higher)* | 5 |
| `cf-stream` | Cloudflare Stream | oss | Full video platform | $5 per 1,000 min stored (prepaid), $1 per 1,000 min delivered; encoding and ingress free *(verified)* | Managed | 30 GB per file cap; storage counted by duration *(verified)* | Included; delivery rounded to 4 s segments *(verified)* | Out of prepaid storage → uploads and new live streams blocked *(verified)* | 5 |
| `bitmovin` | Bitmovin Encoding | oss | Encoding service | Per output minute (contract) *(unverified)* | Per-title encoding *(unverified detail)* | Any cloud bucket | Bring your own | Named Azure Media Services migration partner *(verified)* | 4 |
| `ffmpeg-k8s` | FFmpeg + Shaka Packager on spot (Kubernetes / Batch) | oss | Self-hosted | Your compute: spot with 2-min (EC2) or ≤ 30 s / 120 s (GCE) notice *(verified)* | Yours: per-title search costs hundreds of encodes per clip brute force (Mux: ~350) *(verified)* | Your resumable upload service on S3 multipart / GCS sessions *(verified limits)* | Your CDN (M11) | Chunk stitching, determinism, DRM packaging, retries and idempotent outputs are all yours | 2 |
| `media-cdn` | Media CDN (delivery note) | gcp | Full video platform | Per GB egress *(unverified)* | n/a | n/a | Large-object/video CDN on Google's edge *(unverified)* | Delivery only; pair with an encoder | 3 |

### 3.3 Notes (expandable; render all)
- **MediaConvert:** Normalized minutes = output minutes × multiplier (codec, resolution, frame rate, quality mode); SD < 720, HD 720–1080, 4K up to 2160; higher multipliers above 30/60 fps; reserved queues billed monthly with a 12-month commitment *(verified Dec 2026)*. A 7-rung ladder with HEVC 4K multi-pass can be > 30 normalized minutes per source minute: this is the managed version of "rendition count × catalog".
- **Transcoder API:** pricing page body was not returned to the fetcher; tiers and rates must be checked before shipping.
- **Azure:** No first-party encoding service after June 2024; existing assets remain in the customer's storage account; Azure Video Indexer is not retired *(verified Dec 2026)*. An Azure design is "Blob + Front Door + partner encoder".
- **Mux:** 100,000 delivery minutes and $20 credit free per month; first-tier rates are a ceiling, volume pricing lower; 720p cheaper, 2K/4K higher *(verified Dec 2026)*. Mux's per-title model trained on ~500 clips, ~140 days of brute-force processing; hull estimate for an hour of video in ~1 minute *(verified, 2018)*.
- **Cloudflare Stream:** storage billed by duration rounded up to the second; enterprise can exceed quota without interruption *(verified Dec 2026)*.
- **Self-hosted:** Choose chunk length against the preemption notice (simulator); GCS resumable chunks must be multiples of 256 KiB and sessions expire after a week (410 within a week, 404 after) *(verified Dec 2026)*; S3 recommends multipart above ~100 MB *(verified Dec 2026)*. Hardware acceleration changes the economics at YouTube scale (VCU: 20–33× efficiency, reading 4).

Footnote: `Indicative; verify against current vendor docs. "verified" = read from vendor docs on the spec date; (unverified) cells need a check before shipping. Mux, Cloudflare Stream and Bitmovin are listed under 'oss' as "outside AWS/Azure/GCP", not because they are open source.`

---

## 4. AI-Systems Angle (concise; Cloud & AI tab)

- **Video generation serving is a transcoding DAG with an expensive first node.** A generated clip goes through the same split → encode → package → publish DAG; GPU minutes dominate, so preemption-safe task sizing (checkpoint every N frames or per chunk) is the same `(e^(θL) − 1)/θ` trade-off with a higher cost per lost minute.
- **Batch video understanding (captioning, embeddings, moderation) is a DAG branch.** Frame sampling and embedding run as parallel chunk tasks off the mezzanine; they must not block the fast-start rung (priority lane) and must be idempotent (write embeddings by `(video_id, chunk, model_version)`).
- **Training data pipelines re-encode at scale.** Curating video datasets means decoding/resizing petabytes on spot fleets; whole-file tasks on long videos waste the same way; hardware decode/encode (VCU-style accelerators) changes the cost curve.
- **Adaptive bitrate ideas appear in LLM streaming.** Token streaming over flaky links uses the same playout-buffer reasoning (client buffers tokens, smooths display), and model "ladders" (small → large model routing by budget) mirror rendition ladders; Puffer's lesson that simple, buffer-based controllers beat clever predictors trained in emulation applies to learned routers too.
- **Per-title ladders are learned models.** Mux predicts the convex hull with a video model instead of brute-forcing ~350 encodes per clip: an ML inference step inside an infra pipeline, with its own fallback (static ladder) when the model is unsure.

---

## 5. Flawed Design Doc Exercise

### 5.1 The RFC (≈300 words; `DesignDocCritique`, `storageKey: 'mastery-12-video-streaming-rfc'`)

```ts
doc: {
  title: 'RFC-1207: Creator Video Pipeline v1',
  author: 'Daniel Okafor, Creator Platform',
  status: 'In review',
  date: '2026-12-03',
  reviewers: ['Media Infrastructure', 'Storage', 'Mobile Client'],
  sections: [
    { heading: 'Context', blocks: [{ type: 'p', content: [
      'Creators will upload videos from our mobile and web apps, up to two hours long. ',
      'We expect about 300 uploads a minute at launch, most under ten minutes. ',
      'Our goal is that a new video is watchable within a few minutes of upload.'
    ]}]},
    { heading: 'Upload', blocks: [{ type: 'p', content: [
      'The app requests a pre-signed URL from the Upload API and sends bytes straight to object storage. ',
      { text: 'The original file is sent in a single PUT; if the request fails, the app retries the whole upload up to three times. ', flawId: 'single-put-upload' },
      'When the upload completes, a storage event starts processing.'
    ]}]},
    { heading: 'Transcoding', blocks: [{ type: 'p', content: [
      'A DAG builder creates one encode task per rendition, plus thumbnail and caption tasks. ',
      { text: 'Each rendition task transcodes the whole source file, and every worker runs on spot instances because transcoding is safely retryable. ', flawId: 'whole-file-spot-tasks' },
      'Workers pull from a single queue and autoscale on queue depth.'
    ]}]},
    { heading: 'Outputs', blocks: [{ type: 'p', content: [
      'Workers package HLS segments of four seconds each, using CMAF for compatibility with DASH. ',
      { text: 'Segments are written to /{video}/{rendition}/seg_{n}.m4s and appended to the rendition playlist as soon as each one is written, so playback can start early. ', flawId: 'in-place-segment-outputs' },
      'The master playlist lists every rendition when the first segment of each exists.'
    ]}]},
    { heading: 'Renditions and storage', blocks: [{ type: 'p', content: [
      'Players use the device screen size to choose a starting rendition. ',
      { text: 'Every upload gets the full seven-rung ladder up to 2160p at upload time, and all renditions are kept in standard storage indefinitely. ', flawId: 'full-ladder-every-upload' },
      'The CDN in front of storage is configured as in RFC-611.'
    ]}]}
  ]
}
```
(≈300 words; plain segments kept close in length to flaw segments.)

### 5.2 Flaws and Staff-level review comments

| id | severity | category | location | Flaw |
|---|---|---|---|---|
| `single-put-upload` | major | Ingest / resumability | Upload, sentence 2 | Whole-file PUT from mobile with full restarts: success per attempt decays exponentially with file size; long uploads never finish |
| `whole-file-spot-tasks` | critical | Task granularity / preemption | Transcoding, sentence 2 | One task per rung over the whole file on spot: expected time `(e^(θT) − 1)/θ`; hour-long 4K tasks restart from zero, and nothing is playable until a whole rung finishes after the whole upload |
| `in-place-segment-outputs` | critical | Idempotent outputs / manifest consistency | Outputs, sentence 2 | Fixed segment keys + incremental playlist: retries rewrite keys players may already reference, mixing two non-identical encodes; playlist can point at a partially written segment |
| `full-ladder-every-upload` | major | Cost / head vs tail | Renditions, sentence 2 | 7 rungs for every upload, kept forever in standard storage: compute and storage scale with catalog × rungs while most uploads are rarely watched |

**Comments (Staff reviewer; `fix` is the collapsible "Suggested fix"):**

1. **`single-put-upload`:** "A 30-minute phone video at 12 Mbps is ~2.7 GB; on a 10 Mbps uplink that is a 36-minute request. If the connection drops ten times an hour, one attempt succeeds with probability about e^(−6), a quarter of a percent, and three full retries still fail 99% of the time. Each retry also re-sends gigabytes over the user's data plan. The two-hour limit in Context makes this the common case for long videos, not an edge case." **Fix:** "Use resumable sessions (S3 multipart with part size scaled so parts ≤ 10,000, or GCS resumable sessions): the client persists the upload id, asks for the committed offset after a drop and sends only the missing parts. Abort incomplete multipart uploads with a lifecycle rule. Start processing as parts land (chunk-aligned) instead of waiting for completion."
2. **`whole-file-spot-tasks`:** "'Retryable' hides the cost. A whole-file 2160p encode of a two-hour source is roughly 16 worker-hours; at a 10% hourly reclaim rate it is interrupted most of the time and restarts from zero, so its expected cost is about 2.5× the work, and the 4K rendition lands days later. It also serialises latency: the fast 360p rung cannot appear until a whole-file task finishes after the whole upload, which breaks the 'watchable in minutes' goal for any long video." **Fix:** "Split at GOP boundaries into chunks that finish inside the 2-minute notice; encode chunks in parallel and concatenate; drain on the interruption notice; keep a small on-demand floor and a high-priority lane for the fast-start rung so the queue backlog never blocks first playback. Track wasted worker-minutes as a pipeline SLO."
3. **`in-place-segment-outputs`:** "Two attempts of the same chunk are not byte-identical (encoder threading, timestamps, rate control), and a retried task writes the same `seg_n` key. A player that cached `seg_16` from attempt one and gets `seg_17` from attempt two can glitch or stall, CDN caches may hold either version, and appending to the playlist as segments are written means the playlist can reference a segment that is still being rewritten. This is DDIA's batch rule broken: outputs must be invisible until the task commits." **Fix:** "Write each attempt to a unique key (`/{video}/{rendition}/{attempt-or-hash}/seg_n`), validate the rung (segment count, durations, GOP alignment), then publish the rendition playlist and master playlist with one atomic pointer swap (write new manifest, then flip a versioned pointer). Retries become invisible; late zombie writes go to orphaned keys and are garbage-collected. Lease/fencing of duplicate executions is M15/M16."
4. **`full-ladder-every-upload`:** "At 300 uploads a minute averaging five minutes, a seven-rung ladder (~35 Mbps summed) adds about 290 TB a day at average load, and the 1440p and 2160p rungs are more than 70% of the encode cost. Most uploads will be watched a few times, mostly on phones, so the top rungs are rarely fetched; we pay to encode and store them forever." **Fix:** "Encode the fast-start and mid rungs (≤ 720p or 1080p) at upload; encode top rungs and extra codecs when a video crosses a view threshold (or just-in-time on first request for the tail); use per-title ladders for the head; move cold renditions to infrequent-access tiers or delete them and re-derive from the mezzanine. Report storage and encode cost per minute delivered, split by head and tail."

(Numbers indicative; recompute if RFC inputs change. ≈ 290 TB/day = 150 avg uploads/min × 1,440 × 5 min × (35.4 Mbps × 60 / 8 = 265.5 MB per source minute).)

---

## 6. Interview Drills & Back-of-the-Envelope Calculator

### 6.1 Estimation (`kind: 'estimate'`, id `mastery-12-video-streaming-platform-sizing`, difficulty `core`)

**Prompt:** "A creator video platform: peak 20,000 uploads/hour, average 12,000 uploads/hour, mean source length 5 minutes. Ladder: 240p–1080p, bitrates summing to 10.4 Mbps; encoding all rungs costs 4.5 worker-minutes per source minute. Viewing: on average 2 million concurrent viewers at 2.5 Mbps. Committed CDN egress is $0.005/GB. Use a 30-day month. Size the encode fleet, daily storage growth, egress, monthly delivery bill and cost per 1,000 minutes watched."

**Givens:** peak 20k uploads/h · avg 12k/h · 5 min/upload · Σ bitrate 10.4 Mbps · 4.5 worker-min per source-min · target 70% utilisation · 2M concurrent × 2.5 Mbps · $0.005/GB · 2,592,000 s/month · 1 GB = 10^9 bytes.

| Input id | Label | Unit | Answer | Tolerance | Hint |
|---|---|---|---|---|---|
| `workers` | Encode workers at peak (70% util) | workers | 10,714 | 1.25 | Source-min per minute × worker-min per source-min ÷ 0.7 |
| `tbDay` | Rendition storage added per day | TB | 112 | 1.25 | Source-min/day × (10.4 Mbps × 60 s ÷ 8) |
| `egressTbps` | Average egress | Tbps | 5 | 1.2 | Viewers × bitrate |
| `monthlyPB` | Delivered per month | PB | 1,620 | 1.25 | Tbps → bytes/s × seconds |
| `monthlyCost` | Delivery bill per month | $ | 8,100,000 | 1.3 | GB × $0.005 |
| `per1k` | Cost per 1,000 minutes watched | $ | 0.094 | 1.3 | One viewer-minute = 2.5 Mbps × 60 s |

**Solution (step-by-step):**
1. Peak source minutes: `20,000 × 5 = 100,000/h = 1,667/min`; busy workers `1,667 × 4.5 = 7,500`; at 70% → `≈ 10,714`.
2. Storage: `12,000 × 5 × 24 = 1,440,000` source-min/day; per minute of all rungs `10.4 × 60 / 8 = 78 MB`; `1.44M × 78 MB ≈ 112 TB/day` (mezzanine originals extra).
3. Egress: `2M × 2.5 Mbps = 5 Tbps`.
4. Month: `5e12 / 8 × 2,592,000 ≈ 1.62e18 B ≈ 1,620 PB`.
5. Bill: `1.62e9 GB × $0.005 ≈ $8.1M/month`.
6. Per 1,000 minutes: `1,000 × 2.5 Mbps × 60 / 8 = 18.75 GB × $0.005 ≈ $0.094`, about a tenth of the ≈ $1.00 list price per 1,000 minutes delivered at Cloudflare Stream or Mux *(verified)*. At this volume owning delivery wins on unit cost; at 1% of it, the managed price buys an entire team's worth of work.

### 6.2 Defend exercises (`kind: 'defend'`; ids prefixed `mastery-12-video-streaming-`; `minWords` 80)

**D1: `playable-in-a-minute` (difficulty `core`), "Make a two-hour upload watchable in under a minute after the last byte."** Prompt: "Today a long upload becomes watchable hours after it finishes uploading, and the encode fleet runs on spot. Redesign ingest and transcoding." Rubric:
- *Pipelining:* "Resumable upload; chunks are processed as they land (SVE-style), not after completion" / mid: "add more workers" / red flag: "make uploads faster".
- *Task size vs preemption:* "GOP-aligned chunks shorter than the 2-minute notice; expected cost `(e^(θL) − 1)/θ`; drain on notice; overhead floor for tiny chunks".
- *Priority:* "Fast-start rung in a high-priority lane with an on-demand floor; higher rungs and moderation branches can lag".
- *Idempotent outputs:* "Unique keys per attempt, atomic manifest publish; master playlist gains rungs as each is validated".
- *Measurement:* "Time-to-first-playable and wasted worker-minutes as SLOs; queue wait per lane".
Model answer: resumable multipart upload, chunk DAG starting on first part, 30 s GOP chunks, fast-start lane with on-demand floor, atomic per-rung publish, per-lane wait SLO.

**D2: `build-vs-buy-video` (difficulty `staff`), "Mux / Cloudflare Stream or build?"** Prompt: "A B2B learning platform serves 20 million minutes a month today, growing 5× a year. The team is 6 engineers. Recommend build vs buy and the trigger to revisit." Rubric:
- *Unit cost math:* "Managed ≈ $1 per 1,000 min delivered → ~$20k/month now; self-built delivery at committed egress is ~10× cheaper per minute but adds encode, packaging, DRM, player, on-call" / red flag: "build because it's cheaper per GB".
- *People cost:* "Even two engineers dominate $20k/month; revisit when managed spend exceeds a team's cost or a feature is missing".
- *Exit plan:* "Keep mezzanines in your own bucket; avoid proprietary player features; contractual volume pricing".
- *Hybrid:* "Managed encoding + own CDN, or own encoding (MediaConvert) + managed delivery, as intermediate steps".
- *Risk:* "Vendor retirement is real (Azure Media Services, June 2024)".
Model answer: buy now, keep originals and metadata portable, review at ~$150–250k/month managed spend or when unit economics per customer break; then move delivery first.

**D3: `rebuffer-after-ladder-change` (difficulty `staff`), "Rebuffering doubled after we added 4K."** Prompt: "After adding 1440p and 2160p rungs and raising the starting rendition by device screen size, mobile rebuffer ratio doubled and startup time rose. Diagnose and fix." Rubric:
- *ABR mechanics:* "Starting rung chosen by screen, not bandwidth; throughput estimates lag dips; buffer-based selection (Huang et al.) reduces rebuffers at the same rate" / mid: "lower the max bitrate".
- *Ladder design:* "Big jumps between rungs; per-title ladders; cap by device and network class".
- *Startup:* "Start low, ramp by buffer; first segment from cache (ISP/CDN hit) not origin".
- *Evidence:* "QoE telemetry by network type; randomised A/B (Puffer's lesson: emulation results don't transfer)".
- *Delivery:* "Head of catalog cached near users; new rungs reduce cache hit ratio (more bytes per title, M11)".
Model answer: start at a low rung and use buffer-based selection, cap top rungs by device/network class, per-title ladder for the head, A/B with rebuffer ratio and startup p90 as guardrails.

### 6.3 Quick-check MCQ (`kind: 'mcq'`, id `mastery-12-video-streaming-spot-tasks`, difficulty `warmup`)
**Prompt:** "Your 4K encodes run as whole-file tasks on spot instances and waste ~50% of worker time to reclaims. Which changes cut the waste?" Options:
- Split the source into GOP-aligned chunks short enough to finish within the interruption notice. **(correct)** Explanation: expected rework grows exponentially with the unprotected task length.
- Drain on the 2-minute interruption notice so tasks already near completion finish. **(correct)** Explanation: the last two minutes of each task become safe.
- Retry failed tasks immediately with more attempts. (Wrong: more attempts do not reduce work lost per attempt.)
- Increase the queue's visibility timeout. (Wrong: changes duplicate-delivery timing, not reclaim losses.)
- Move the 360p rung to a priority lane. (Wrong: improves time-to-first-playable, not the 4K rework.)

---

## 7. Verified Reading Room

URLs below were fetched in this session (Dec 2026). None is in the Continuity Ledger.

1. **Huang, Huang, Ananthanarayanan, Goyal, Lloyd et al. "SVE: Distributed Video Processing at Facebook Scale" (SOSP 2017).** Paper: https://www.cs.princeton.edu/~wlloyd/papers/sve-sosp17.pdf *(loads; PDF text not extractable at spec time)* · summary read: https://blog.acolyer.org/2017/11/27/sve-distributed-video-processing-at-facebook-scale/ *(loaded)*
   *Takeaway:* Facebook replaced a batch pipeline (store, then process, then store) with one that splits uploads into GOPs (on the client where possible), builds a per-video DAG (≈ 153 tasks for a Facebook video, ≈ 18 for Messenger) and processes chunks while the upload is still arriving, cutting time-to-share 2.3×–9.3×. It worked because latency came from batch sequencing, not encoding speed; retries (up to 2 local, then other workers) lifted task success from 99.788% to 99.995%, and high/low priority queues let workers shed low-priority work under overload.
2. **Huang, Johari, McKeown, Trunnell, Watson. "A Buffer-Based Approach to Rate Adaptation: Evidence from a Large Video Streaming Service" (SIGCOMM 2014; arXiv "Using the Buffer to Avoid Rebuffers").** https://arxiv.org/abs/1401.2209 *(loaded)*
   *Takeaway:* Netflix and Stanford showed that capacity estimates are unreliable because ABR, HTTP servers and TCP interact, and that choosing the rate from the playback buffer itself cuts rebuffers by 10–20% (abstract: 20% at the same video rate) across experiments with millions of users. Throughput estimation still helps at startup, when the buffer is empty: the design splits into a startup phase and a buffer-driven steady state.
3. **Yan, Ayers, Zhu, Fouladi, Hong, Zhang, Levis, Winstein. "Learning in situ: a randomized experiment in video streaming" (NSDI 2020, Puffer).** https://www.usenix.org/conference/nsdi20/presentation/yan *(loaded)*
   *Takeaway:* A year-long randomised, blinded trial streamed 38.6 years of video to 63,508 users and found that sophisticated and ML-based ABR schemes that win in emulation struggle to beat a simple buffer-based controller on the real Internet, because network and user behaviour are heavy-tailed. Their winning scheme (Fugu) kept a classical control policy and only learned the transmission-time predictor from live data: measure in production, not in a simulator.
4. **Ranganathan, Stodolsky, et al. (Google/YouTube). "Warehouse-Scale Video Acceleration: Co-design and Deployment in the Wild" (ASPLOS 2021).** https://research.google/pubs/warehouse-scale-video-acceleration-co-design-and-deployment-in-the-wild/ *(loaded)*
   *Takeaway:* YouTube built a video coding unit (VCU) accelerator designed to run inside warehouse-scale clusters under the existing distributed scheduler, and measured 20–33× better efficiency than its well-tuned software baseline in production. It worked because hardware and the distributed transcoding software were co-designed: the system adapts to shifting bottlenecks and failures, which is what makes multi-rung, multi-codec ladders affordable at that scale.
5. **Nihit Tandon (Netflix). "Netflix content distribution through Open Connect" (APNIC Blog, 20 June 2018).** https://blog.apnic.net/2018/06/20/netflix-content-distribution-through-open-connect/ *(loaded)*
   *Takeaway:* Open Connect serves 100% of Netflix video, close to 95% of it over direct connections with residential ISPs, using appliances either at internet exchanges or embedded inside ISPs (hardware free; ISP gives power, space, connectivity). A steering service picks appliances from health, routability and content availability reports (longest prefix, shortest AS path, MED, then geolocation), preferring embedded caches, while peering carries backup, fill and the long tail.

Supplementary (loaded): Mux "Per-title encoding at scale" (2018): https://www.mux.com/blog/per-title-encoding-scale · Netflix Open Connect partner page: https://openconnect.netflix.com/en/ · Cloudflare Stream pricing: https://developers.cloudflare.com/stream/pricing/ · Mux pricing: https://www.mux.com/pricing · AWS Elemental MediaConvert pricing: https://aws.amazon.com/mediaconvert/pricing/ · Amazon S3 multipart upload limits: https://docs.aws.amazon.com/AmazonS3/latest/userguide/qfacts.html · Cloud Storage resumable uploads: https://docs.cloud.google.com/storage/docs/resumable-uploads · EC2 Spot interruption notices: https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/spot-instance-termination-notices.html · Compute Engine Spot VMs: https://docs.cloud.google.com/compute/docs/instances/spot · Azure Media Services retirement guide: https://learn.microsoft.com/en-us/azure/media-services/latest/azure-media-services-retirement

Considered and not cited: Netflix "Per-Title Encode Optimization" (2015; https://netflixtechblog.com/per-title-encode-optimization-7e99442b62a2 and the medium.com mirror returned 403) · Netflix "Creating Your Own EC2 Spot Market" (2015; only third-party mirrors found) · Open Connect Overview PDF (https://openconnect.netflix.com/Open-Connect-Overview.pdf loads, text not extractable) · Google Cloud Transcoder API pricing (page body not returned).

---

## 8. Builder notes and deliberate deviations

- Folder `src/chapters/mastery/12-video-streaming/`, registry `id: 'mastery-12-video-streaming'`, `book: 'mastery'`, `number: 12`, title `Design a Video Streaming Platform`. Tabs (storageKey `mastery-12-video-streaming-tabs`): Core & Simulator · Cloud & AI Map · Design Doc Critique · Interview Drills · Real-World Blogs.
- Core & Simulator: the three-stage table, naive-solutions list collapsed to one line each, the three trade-offs, the short HLS/DASH/DRM/live/telemetry paragraph, then the lab. Keep the brief under one screen.
- **Reuse M11:** import `H(n, α)` and the Che solver from `src/chapters/mastery/11-object-storage-cdn/sim.ts`. If they are not exported yet, export them there (pure functions, no behaviour change) rather than copying. If M11 is not built when M12 is built, implement them in a shared `src/chapters/mastery/shared/cacheMath.ts` and have M11 import from it later.
- Copy the shape of `ddia/06-replication` / M11 (`Simulator.tsx` with presets + Advanced `<details>` with sub-headings). The view switch is the first `Segmented` in `extraControls`; each view shows only its own ≤ 5 controls.
- Controls that do not apply are disabled with `disabledText`: chunk length `n/a (whole file)`, part size `n/a (single PUT)`, hot share `n/a (every upload)`, reclaim rate `on-demand`.
- Deliberate deviation 1: preemption restarts a task from zero (no intra-task checkpoint); drain protects only the final `NOTICE_MIN` of a task. Real encoders can checkpoint; the event text says so.
- Deliberate deviation 2: the Delivery view assumes viewed titles have the full ladder (the head); lazy top rungs affect Ingest cost only.
- Deliberate deviation 3: per-title ladders, DRM, live streaming and codecs (HEVC/AV1) are taught in the brief, matrix and exercises, not simulated.
- Deliberate deviation 4: ISP prefill assumes a perfect popularity forecast (top-K); pull-through uses LRU via M11's Che. The caption says prefill is an upper bound.
- Deliberate deviation 5: queue waits use Sakasegawa and Cobham approximations; the hint says "approximation; exact M/M/c differs at small W".
- Deliberate deviation 6: matrix cells marked *(unverified)* (Transcoder API, Bitmovin, Media CDN, some Mux/MediaConvert details) must be verified or removed before shipping.
- All ids and storage keys prefixed `mastery-12-video-streaming-`.

---

## Build deviations (recorded at build time)

- **Model validation.** Presets reproduce the spec: whole-file 2160p task 960 → 2,364 worker-min (2.5×), work wasted 46.6%, ρ 0.72, first playable (360p) ≈ 79 min after the start of a 29-min upload, all rungs `>24 h (saturated)`; chunked 30 s: waste 2.9%, ρ 0.40, all rungs ≈ 4 min after the last chunk; viral spike demand 36,250 worker-min/min (ρ 3.63, +2.63 backlog/min), priority lane ρ_hi 0.35, first playable 6.5 min (6.1 min upload + < 1 min); single PUT 36-min raw → `>24 h`, 99.3% abandon, resumable 322 parts, 36.3 min; fixed top rung at 3 Mbps median: rebuffer 72.1%, startup p90 capped 30 s, throughput-based 0.0% at avg 2.71 Mbps.
- **Preset 4 caveat.** With a `30 s to 20%` dip and a 10 s buffer, throughput-based rebuffers 14.0% and buffer-based 2.0% (spec said "≈ 0"): the lowest quantile (0.68 Mbps median-equivalent) cannot sustain even the 0.4 Mbps rung through a dip to 20%.
- **Reuse of M11.** `makeBins`, `solveTau`, `clamp`, `finite`, `fmtMoney`, `fmtRate` are imported from `../11-object-storage-cdn/sim`; `solveTau` was exported there with no behaviour change. The prefill ISP share is computed from M11's geometric bins (fraction of each bin inside the top-K ranks) rather than the closed-form `H(K)/H(N)`; the two agree to bin resolution.
- **CDN tier.** The CDN edge is modelled as 30 equivalent PoPs (constant `CDN_POPS`, indicative) so the Che solver sees a per-PoP rate; title starts are `V / (20 min × 60)` per second. The spec did not fix these.
- **Fill path cut (pull-through).** The steady ISP hit ratio is unchanged; the cut adds the origin TTFB (300 ms) to the share of ISP-covered requests that would have filled. Prefill: no change now, event only.
- **Throughput-based start.** `rStart` is the second rung's bitrate (first segment at the 2nd rung); the spec text was ambiguous.
- **Task split.** Chunked tasks use `n = ceil(D·60/chunkS)` and `T = D·2c/n`, so total work is conserved when the source is not a multiple of the chunk length.
- **Linear qps slider.** Uploads/min is linear 1–3,000 (step 1) instead of the spec's stepped values. In the Delivery view the qps slider is hidden (controls config), not disabled.
- **Deviations 1–6 from spec §8** hold as written: restart-from-zero tasks; Delivery assumes the full ladder; per-title ladders, DRM, live and codecs are not simulated; ISP prefill is an upper bound; queue waits are Sakasegawa/Cobham approximations; matrix cells marked (unverified) (Transcoder API, Bitmovin, Media CDN, some Mux/MediaConvert details) are kept with their tags and still need verifying.