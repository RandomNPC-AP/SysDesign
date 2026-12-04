# Spec: M11 · Object Storage, CDN & Edge Routing

- **Slug / chapter id:** `mastery-11-object-storage-cdn` → `src/chapters/mastery/11-object-storage-cdn/` (`index.tsx`, `sim.ts`, `data.tsx`, `Simulator.tsx`).
- **Type:** Primitive → pressured by `mastery-12-video-streaming` (which reuses this chapter's tiered hit-ratio model without re-deriving it).
- **Synthesized sources:** Vitillo *Understanding Distributed Systems* (2nd ed) Ch 15 Content Delivery Networks (overlay routing, edge caching, origin offload), Ch 17 File Storage (blob store architecture: metadata vs data, extents, replication), Ch 18 Network Load Balancing (DNS load balancing, anycast) · Alex Xu SDI Vol 2 Ch 9 S3-like Object Storage (metadata store vs data store, erasure coding vs replication, durability math, multipart upload, listing, versioning, small-object packing) · Google SRE book Ch 19 Load Balancing at the Frontend (DNS load balancing limits: resolver indirection, TTLs, anycast + stabilized anycast, VIPs).
- **3-Lens angle:** FAANG = anycast plus a tiered cache (edge → regional shield → origin) turns millions of edge misses into one origin fetch per object; the dangerous events are a global purge and an edge PoP going dark, and both are decided by *what the tier above the edge absorbs* and *how fast routing moves users*. Data/Infra = the object store is the lake's foundation: request limits are per partitioned prefix (S3: at least 3,500 writes / 11,000 reads per second, scaled gradually with `503 Slow Down` meanwhile *(verified Dec 2026)*), and the redundancy scheme (3× vs Reed–Solomon `k+m`) sets cost, repair traffic and whether an AZ loss is survivable. SaaS = S3 + CloudFront with signed URLs; egress is usually the biggest line on the bill, and the two classic self-inflicted outages are a cache key that includes the signature and a `/*` purge on every deploy.
- **Overlap boundary (enforced):**
  - In-app stampedes, single-flight/leases/SWR inside the app tier, set-after-delete races, CDC invalidation and the herd formula `1 + λ·L` are `mastery-03-caching`. Here the herd formula is **used** for one toggle (CDN request collapsing) and stale-while-revalidate appears only as the CDN's *soft purge*; nothing in the app tier is re-taught.
  - Hot-partition math (Zipf max/mean, split for heat, salting) is `mastery-01-partitioning`. S3 per-prefix limits are stated as a **request ceiling and a key-naming rule**, not a partitioning lesson; no hot-key RFC flaw.
  - Replica lag, quorums, failover arbiters are B1/B2. Object-store durability here is **erasure-coded fragment placement across AZs and repair bandwidth**, not leader/follower replication.
  - Zone-loss N+1 for a stateful gateway fleet is `mastery-08-chat-system`. Edge failover here is about **routing** (DNS TTL vs BGP withdrawal) and cache warmth; neighbour-capacity overflow is one line in the model, not a lesson.
  - Video-specific delivery (ABR ladders, manifests, head vs long tail per title, ISP-embedded appliances such as Netflix Open Connect) is reserved for M12. Load shedding / metastability are M23. Rate-limit products are M24.
  - RFC flaws must not repeat the Continuity Ledger (no TTL-expiry-cliff, delete-on-write, load-bearing-cache, hot-key, retry-storm or timestamp-key flaw). Readings exclude GitHub 2018, Cloudflare 2020 Byzantine, Dynamo, Discord trillions, AWS retries and every ledger source (Cloudflare "Sometimes I cache" and Quicksilver are already used; this chapter uses a different Cloudflare post).
- **Primitives used:** `ArchitectureCanvas` (controlled mode, 2 views, 4 presets, Advanced drawer with 4 sub-groups, `renderPanel` with one tier-waterfall bar and one Recharts chart), `TradeoffMatrix` (with `category`), `DesignDocCritique`, `ExerciseCard` (`estimate` + `mcq` + 3× `defend`).
- **Honesty rule:** Every constant (RTTs, prices, convergence times, mis-mapping shares) is **indicative**. Facts marked *(verified Dec 2026)* were read from the source in this session; *(unverified)* facts come from memory and must be checked before the matrix ships. The hit-ratio model is the Che approximation for LRU under independent Zipf requests, combined with a TTL bound; it is a steady-state closed form, not a trace-driven cache simulation. The UI footnote says "indicative; verify against current docs".

---

## 1. The Mental Model (Executive Brief)

### Core problem
Serve a large, skewed catalog of immutable-ish blobs (images, downloads, JS bundles, model files) to users on three continents with low TTFB, without the origin seeing more than a small fraction of requests, and store those blobs so that losing a disk or a whole AZ neither loses data nor makes it unreadable. Two systems, one request path:

| Layer | Question | Senior answer |
|---|---|---|
| **Object store (origin)** | What is durable, what is the request ceiling, what does it cost per byte stored? | Metadata service (key → object version → fragment locations) separate from the data plane (fragments on disks). Redundancy is `k+m` erasure coding spread so that **no failure domain holds more than `m` fragments of a stripe**; 3× replication only for small or very hot objects. Request rate scales per partitioned prefix, so key names are part of capacity planning. |
| **Tiered cache (CDN)** | How many requests reach origin, and what happens on purge? | Edge PoPs miss independently; a regional/origin **shield** merges those misses so each object is fetched once per TTL, not once per PoP. Cache keys are normalised (no signatures, no tracking params). Assets are **versioned by content hash** and never purged; mutable documents are purged by **tag**, softly (mark stale, revalidate). |
| **Routing (edge selection)** | Which PoP does a user reach, and how fast do they move when it fails? | Anycast: BGP picks the PoP, failover is a route withdrawal (seconds), but ~20% of clients land on a suboptimal front-end (Bing CDN measurement) *(verified Dec 2026)*. GeoDNS: per-resolver choice with health checks, but failover waits for resolver caches (TTL) and resolvers that ignore TTLs. Many CDNs use anycast for DNS and either for HTTP. |

Tiered hit-ratio math (used by the simulator and reused by M12):
- Per cache, LRU under Zipf(α) has a **characteristic time** `τ` such that `Σ_i (1 − e^(−λ_i τ)) = cache size` (Che approximation); object `i` hits with probability `1 − e^(−λ_i τ)`. A TTL caps it at `λ_i T / (1 + λ_i T)`. When capacity binds, the hit ratio is **independent of the request rate**: splitting traffic across more PoPs does not lower the per-PoP hit ratio, but every PoP still pays its own compulsory misses.
- **Edge misses add up across PoPs; the shield de-duplicates them.** Without a shield, origin rate = Σ over all PoPs of their misses. With one, origin sees only the shield's misses over the *merged* miss stream, so a long-tail object requested once per hour in each of 30 PoPs is one origin fetch instead of thirty.
- **Offload is a product, not a sum:** origin share = `(1 − H_edge) × (1 − H_shield)`; 73% at the edge and 76% at the shield is ≈ 94% offload.

### Why naive solutions fail at scale
1. **"The CDN caches it."** Only if the cache key matches. Signed URLs (`?Expires=…&Signature=…`), per-user tokens, `utm_*` parameters or `Vary: Cookie` make every request a unique key: hit ratio ≈ 0, and the CDN becomes an expensive proxy in front of the origin.
2. **"Purge everything on deploy."** A `/*` purge empties every edge and the shield at once. Every popular object's next request is a miss at every tier; the origin sees the steady miss rate **plus one fetch per (cache, object) pair** within seconds, and without request collapsing each hot object brings `1 + λ·L` concurrent fetches (M03's herd formula, here at CDN scale). CloudFront even makes it cheap: a wildcard path counts as one invalidation path, 1,000 paths/month free *(verified Dec 2026)*.
3. **"More PoPs = better hit ratio."** More PoPs lower RTT, but each one misses on its own; without a shield the origin load from the long tail grows with PoP count (and with TTL-bound content, per-PoP request rate drops so the TTL bites harder).
4. **"DNS failover takes TTL seconds."** It takes health-check detection + resolver cache TTL, and some resolvers and clients hold answers longer than the TTL. A 1-hour TTL on the CDN hostname means a dead PoP keeps receiving its region's users for up to an hour (SRE book Ch 19: DNS gives the provider little control because of resolver indirection).
5. **"Anycast is always nearest."** BGP optimises AS-path, not latency: ~20% of Bing clients reached a suboptimal front-end *(verified Dec 2026)*. A route change also moves in-flight TCP connections to a PoP that has no state for them (reset). A PoP that is "up" in BGP but broken behind (gray failure) keeps attracting traffic until it withdraws its routes.
6. **"Erasure coding is just cheaper replication."** RS(10,4) costs 1.4× instead of 3×, but (a) rebuilding one lost fragment reads `k` fragments, so a 20 TB disk failure means ≈ 200 TB of repair reads, (b) a degraded read needs `k` fragments from other hosts, and (c) a stripe of 14 fragments spread over 3 AZs puts 5 in two of them: losing one of those AZs loses 5 > 4 fragments, and the object is unreadable until the AZ returns.
7. **"One bucket, one prefix."** `uploads/2026-12-03/…` sends the whole write load to one new prefix every day; S3 scales partitioned prefixes gradually and returns `503 Slow Down` while it does *(verified Dec 2026)*. (Prefix design is one line here; skew math is M01.)
8. **"Egress is cheap."** Origin → CDN transfer is free or discounted only when both are on the same cloud *(unverified per provider)*; serving from a third-party CDN, another cloud or on-prem origin pays internet egress on every miss, so the shield is a cost control as much as a load control.

### The 3 trade-offs interviewers actually probe
1. **TTL + versioning vs purge.** *Mid-level:* "set a TTL and purge when content changes". *Senior/Staff:* immutable assets get content-hashed names and `Cache-Control: max-age=31536000, immutable`, so deploys never purge; mutable documents get short TTLs or tag-based soft purge (serve stale while revalidating; origin sees cheap conditional GETs, users see no misses); a global hard purge is an incident-level action with a blast radius you can compute (fetches in the first 60 s, origin peak vs capacity).
2. **Shield (and where) vs latency and cost.** *Mid-level:* "the CDN reduces origin load". *Senior/Staff:* a shield collapses the per-PoP long tail (origin share = edge miss × shield miss), costs an extra hop (≈ RTT edge → shield on misses) and a per-request fee *(CloudFront Origin Shield bills per request reaching it as an incremental layer; same-region requests bypass it, verified Dec 2026)*; put it in the region with the lowest latency to the origin; Cloudflare picks the upper tier by hourly re-evaluation of 24-hour median latency to the origin and falls back for anycast origins *(verified Dec 2026)*.
3. **Erasure-coding geometry vs failure domains vs repair.** *Mid-level:* "S3 has eleven nines". *Senior/Staff:* choose `k, m` and placement together: fragments per AZ ≤ `m` to survive an AZ; repair reads `k×` the lost bytes and needs reserved bandwidth; hot data stays replicated (cheap degraded reads), warm data moves to wide EC (Facebook f4: effective replication factor 3.6 → 2.8 or 2.1 for 65+ PB of warm BLOBs *(verified Dec 2026)*); small objects are packed into larger extents before coding.

Also in the brief (short paragraphs, not simulated): **multipart upload** (parallel parts, retry a part not the object, abort incomplete uploads with a lifecycle rule or they are billed forever *(unverified billing detail)*), **signed URLs vs signed cookies** (sign the path policy, keep the signature out of the cache key), **listing is a metadata scan** (paginate; don't treat `LIST` as a database), and **consistency** (S3 is strongly read-after-write consistent for objects since Dec 2020 *(unverified, from memory)*; the CDN in front is not: a cached old version lives until TTL or purge).

---

## 2. Interactive Simulator Spec: "Edge & Origin Lab"

One canvas, two views (Segmented at the top of `extraControls`): **Delivery** (users in three regions → edge PoP fleets → origin shield → origin) and **Durability** (the origin's object store: metadata front end plus fragments in three AZs). Canvas state (qps, failed nodes, partition) is shared; each view shows its own primary controls and metrics. Failing an AZ in the Delivery view also affects origin availability through the selected redundancy scheme.

Fixed model assumptions (stated in the canvas description): independent requests over a Zipf(α) catalog with the same popularity in every region; one edge "node" per region stands for `P` identical PoPs; one shield near the origin (us-east); hit ratios from the Che approximation plus a TTL bound; RTTs and prices indicative.

### 2.1 Nodes

| id | label | kind | x | y | sublabel | failable |
|---|---|---|---|---|---|---|
| `users-na` | Users NA | client | 5 | 18 | `45% · {qps×0.45}/s` | no |
| `users-eu` | Users EU | client | 5 | 50 | `35% · {qps×0.35}/s` | no |
| `users-ap` | Users AP | client | 5 | 82 | `20% · {qps×0.20}/s` | no |
| `route` | Routing | lb | 20 | 50 | `GeoDNS (TTL {dnsTtl}s)` / `Anycast` | no |
| `edge-na` | Edge NA | cache | 38 | 18 | `{P} PoPs · hit {H_na}%` | yes (= region's PoPs dark) |
| `edge-eu` | Edge EU | cache | 38 | 50 | `{P} PoPs · hit {H_eu}%` | yes |
| `edge-ap` | Edge AP | cache | 38 | 82 | `{P} PoPs · hit {H_ap}%` | yes |
| `shield` | Origin shield (us-east) | cache | 58 | 50 | `hit {H_s}%` / `off` | yes (= edges fall back to origin directly) |
| `origin` | Object store (metadata + front end) | service | 76 | 50 | `{originRps}/s · {rho_o}%` | yes |
| `az-a` | AZ a | storage | 93 | 18 | `{fragsA} frags/stripe` | yes |
| `az-b` | AZ b | storage | 93 | 50 | `{fragsB} frags/stripe` | yes |
| `az-c` | AZ c | storage | 93 | 82 | `{fragsC} frags/stripe` | yes |

`height = 420`. No `capacityQps`; `simulate` sets health and utilisation. Groups: `{ id: 'edge', label: 'Edge (3 regions × P PoPs)', x: 30, y: 4, w: 16, h: 92 }`, `{ id: 'store', label: 'Object store (one region, 3 AZs)', x: 68, y: 4, w: 31, h: 92 }`.

### 2.2 Edges

| id | from → to | async | label |
|---|---|---|---|
| `e-un` | users-na → route | no | `{qps×0.45}/s` |
| `e-ue` | users-eu → route | no | `{qps×0.35}/s` |
| `e-ua` | users-ap → route | no | `{qps×0.20}/s` |
| `e-rn` | route → edge-na | no | `{λ_na}/s` (+ `rerouted {x}/s` when another region is down) |
| `e-re` | route → edge-eu | no | `{λ_eu}/s` |
| `e-ra` | route → edge-ap | no | `{λ_ap}/s` |
| `e-ns` | edge-na → shield | no | `{miss_na}/s misses` (or → origin direct when shield off/down) |
| `e-es` | edge-eu → shield | no | `{miss_eu}/s misses` |
| `e-as` | edge-ap → shield | no | `{miss_ap}/s misses` |
| `e-so` | shield → origin | no | `{originRps}/s` (`{purge peak}/s at purge`) |
| `e-oa` | origin → az-a | no | `fragments` |
| `e-ob` | origin → az-b | no | `fragments` |
| `e-oc` | origin → az-c | no | `fragments` |

Shield off or down: `e-ns/e-es/e-as` labels read `→ origin {miss}/s` and `e-so` is idle (the builder may draw the three edges straight to `origin` via a second set of hidden edges `e-no/e-eo/e-ao`, shown only when the shield is bypassed). Canvas `controls.partition = { label: 'Cut Edge EU from upstream (gray failure)', severs: ['e-es', 'e-eo'] }`.

Health: edge degraded when its region's load > 80% of `EDGE_CAP`, critical when > 100%; `origin` degraded `ρ_o > 0.8`, critical `≥ 1` (steady or purge peak); `shield` degraded while a purge refill runs; `az-*` down when failed; `origin` down when the scheme cannot read with the failed AZs (unavailable share = 100%), critical when 0 < unavailable share < 100% or spare tolerance = 0.

### 2.3 Controls (always visible: ≤ 5 per view)

**Delivery view**

| # | Control | Type | Range / options | Default |
|---|---|---|---|---|
| 1 | Request rate | built-in `qps` slider, unit `req/s` | 1,000 – 1,000,000 (log steps 1k, 5k, 20k, 50k, 100k, 200k, 500k, 1M) | 100,000 |
| 2 | Edge cache size per PoP | Slider (% of catalog) | 0.5, 1, 5, 20, 100 | 5 |
| 3 | Origin shield | Toggle | on / off | on |
| 4 | Edge routing | Segmented | `GeoDNS` · `Anycast` | Anycast |
| 5 | Purge event | SelectInput | `None` · `One URL` · `Tag (1% of objects)` · `Purge all (/*)` | None |

**Durability view**

| # | Control | Type | Range / options | Default |
|---|---|---|---|---|
| 1 | Stored data (logical) | Slider (PB) | 1, 10, 50, 100 | 10 |
| 2 | Redundancy scheme | SelectInput | `3× replication (1 copy per AZ)` · `RS(6,3), 3 fragments per AZ` · `RS(10,4) striped over 3 AZs (5/5/4)` · `RS(10,4) in one AZ` | RS(6,3) |
| 3 | Disk size | Segmented (TB) | 8 · 20 · 30 | 20 |
| 4 | Repair bandwidth (cluster) | Slider (GB/s) | 1, 5, 10, 50 | 10 |

Plus built-in click-to-fail on every failable node and the partition toggle.

### 2.4 Advanced drawer (`<details>`, collapsed; four sub-groups)

**Catalog & cache**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Catalog size M (objects) | Segmented | 200k · 2M · 20M | 2M | bins, cache sizes |
| Zipf α | Slider | 0.7, 0.8, 0.9, 1.0, 1.1 | 1.0 | popularity |
| PoPs per region P | Segmented | 1 · 10 · 40 | 10 | per-PoP rate, misses |
| Edge TTL | Segmented | 5 min · 1 h · 24 h · 7 d | 24 h | TTL bound |
| Shield size (% of catalog) | Slider | 10, 50, 100 | 50 | shield Che; disabled `off` when shield off |
| Mean object size | Segmented (KB) | 20 · 200 · 2,000 | 200 | bytes, cost |
| Cache key | Segmented | `Normalised` · `Includes signature/query` | Normalised | key explosion |

**Purge & fill**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Purge type | Segmented | `Hard (delete)` · `Soft (mark stale, revalidate)` | Hard | purge weight, user misses |
| Request collapsing | Toggle | on / off | on | herd factor `1 + λ·L` |
| Serve stale on origin error | Toggle | on / off | off | partition and origin-overload errors |

**Origin**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Origin type | SelectInput | `S3, one prefix (11,000 GET/s)` · `S3, 8 hashed prefixes (88,000 GET/s)` · `App origin fleet (60,000 req/s)` | S3, 8 hashed prefixes | `ORIGIN_CAP` |
| Origin hosting | Segmented | `Same cloud as CDN ($0/GB to CDN)` · `Other cloud / on-prem ($0.09/GB)` | Same cloud | origin transfer cost |

**Routing**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| DNS TTL (s) | Slider | 30, 60, 300, 3,600 | 300 | GeoDNS failover; disabled `n/a (anycast)` |
| Edge capacity per region (req/s) | Slider | 60k, 120k, 250k | 120k | neighbour overload after failover |

Durability-only Advanced items live in the same drawer under **Origin**, shown only in the Durability view: `AZ failure type` Segmented `Temporary outage` · `Permanent loss` (default Temporary).

### 2.5 State rules and math (pure, deterministic, bounded)

`simulate = makeSimulate(params)` memoized on params; no randomness. Every output passes through `finite()`. All `exp` arguments are clamped to `[−50, 0]`; all divisions use `max(·, 1e-9)`.

**Constants (indicative)**
```
SHARE           = { na: 0.45, eu: 0.35, ap: 0.20 }
NEIGHBOUR       = { na: 'eu', eu: 'na', ap: 'na' }        // failover target region
B               = 160            // geometric rank bins
FETCH_L_S       = 0.15           // origin fetch latency (herd window)
RTT_CLIENT_EDGE = 15             // ms
EDGE_SERVE_MS   = 5
RTT_EDGE_SHIELD = { na: 15, eu: 80, ap: 150 }   // shield/origin in us-east
RTT_SHIELD_ORIG = 2
ORIGIN_MS       = 40             // origin service time at low load
REROUTE_MS      = { na: 80, eu: 80, ap: 150 }    // extra RTT when served by the neighbour
ANYCAST_SUBOPT  = 0.20  (verified: ~20% of clients, Calder et al. 2015); ANYCAST_PENALTY_MS = 25 (indicative)
GEODNS_MISMAP   = 0.10; GEODNS_PENALTY_MS = 60    (indicative: resolver far from user)
HC_DETECT_S     = 30             // GeoDNS health-check detection
BGP_CONV_S      = 20             // anycast withdrawal + convergence (indicative)
STALE_RESOLVER  = 0.02           // share of clients holding DNS answers past TTL, for up to STALE_HOLD_S
STALE_HOLD_S    = 3600
ORIGIN_CAP      = { s3One: 11000, s3Hashed: 88000, fleet: 60000 }   // S3 figures verified per prefix
REVALIDATE_W    = 0.2            // a conditional GET (304) costs 0.2 of a full GET at origin
CDN_PER_GB      = 0.02           // $/GB delivered (indicative committed-use blended)
ORIGIN_XFER_GB  = { same: 0, other: 0.09 }
ORIGIN_GET_1K   = 0.0004         // $ per 1k GETs (S3 Standard, unverified)
SHIELD_PER_10K  = 0.009          // $ per 10k requests reaching the shield (indicative)
AVG_TO_PEAK     = 0.5            // monthly cost uses 50% of the slider rate as the average
SEC_PER_MONTH   = 2,592,000
WAIT_CAP_MS     = 5000           // ">5 s (saturated)"
TIME_CAP_S      = 604800         // ">7 d"
RAW_TB_MONTH    = 4              // $ per raw TB-month, own hardware (indicative)
INTER_AZ_PER_GB = 0.02           // $ (0.01 each direction, unverified)
```

**Step 1: popularity bins.** Ranks `1..M` split into ≤ `B` geometric bins `[a, b]` (bin `j` ends at `round(M^(j/B))`, strictly increasing). `H(n, α) = Σ_{i ≤ min(n,1000)} i^(−α) + (n > 1000 ? (α == 1 ? ln(n/1000) : (n^(1−α) − 1000^(1−α))/(1−α)) : 0)`. Bin count `n_b = b − a + 1`, per-object probability `p_b = (H(b) − H(a−1)) / H(M) / n_b`. Bin 1 is rank 1 alone (the "one URL" purge target).

**Step 2: edge hit ratio per region.**
```
alive_r   = edge-r not failed
λ_r       = qps × SHARE_r + (rerouted share from a failed neighbour, step 6)
x_{b,r}   = (λ_r / P) × p_b                                    // per-object rate at one PoP
S_edge    = M × edgePct / 100
τ_r       = S_edge ≥ M ? 1e12 : solve Σ_b n_b (1 − e^(−x_{b,r} τ)) = S_edge   // bisection in log space, 80 iters, τ ∈ [1e-6, 1e9]
h_{b,r}   = min(1 − e^(−min(x τ_r, 50)), x·T / (1 + x·T))       // T = edge TTL in s
H_r       = Σ_b n_b x_{b,r} h_{b,r} / (λ_r / P)
cacheKey == 'signature' → h_{b,r} = 0 for every bin (each request is a unique key), H_r = 0
```

**Step 3: shield and origin.**
```
Λ_b     = Σ_r alive_r × P × x_{b,r} × (1 − h_{b,r})               // merged miss stream per object
edgeMiss = Σ_b n_b Λ_b
shieldOn = shield toggle && shield not failed
if shieldOn:
  τ_s  = solve Σ_b n_b (1 − e^(−Λ_b τ)) = M × shieldPct / 100   (same bisection; 1e12 if ≥ M)
  hs_b = cacheKey == 'signature' ? 0 : min(1 − e^(−min(Λ_b τ_s, 50)), Λ_b T / (1 + Λ_b T))
  originRps = Σ_b n_b Λ_b (1 − hs_b)
else originRps = edgeMiss
offload = 1 − originRps / max(qps, 1e-9)
```

**Step 4: origin load and availability.**
```
cap      = ORIGIN_CAP[originType]
avail    = durability step D (share of objects readable with the failed AZs); origin failed → 0
ρ_o      = originRps / cap
originLatMs = ρ_o < 1 ? min(ORIGIN_MS / (1 − ρ_o), WAIT_CAP_MS) : WAIT_CAP_MS
originErr   = (ρ_o > 1 ? 1 − 1/ρ_o : 0) + (1 − avail) × (ρ_o > 1 ? 1/ρ_o : 1)      // 503 Slow Down / unreadable
userErr     = originErr × (originRps / qps) × (staleOnError ? (1 − residentShare) : 1)
              // residentShare = Σ n_b Λ_b (1 − e^(−Λ_b τ_s or τ_r)) / Σ n_b Λ_b with TTL ignored: expired-but-resident copies can be served stale
```

**Step 5: purge (blast radius).**
```
f_b = purge == 'one' ? (b == 1 ? 1 : 0) : purge == 'tag' ? 0.01 : purge == 'all' ? 1 : 0
herd(rate) = collapsing ? 1 : 1 + rate × FETCH_L_S
w   = purgeType == 'soft' ? REVALIDATE_W : 1
// extra upstream fetches within t seconds of the purge, only for objects that were resident:
E(t) = shieldOn
     ? Σ_b n_b f_b hs_b (1 − e^(−Qb t)) herd(Qb)                      // Qb = qps × p_b, first request anywhere
     : Σ_r alive_r × P × Σ_b n_b f_b h_{b,r} (1 − e^(−x_{b,r} t)) herd(x_{b,r})
originPeak   = originRps + w × E(1)                                  // first second
fetches60    = E(60)
rate(t)      = originRps + w × dE/dt   (closed form: replace (1 − e^(−q t)) by q e^(−q t))
overloadS    = originPeak ≤ cap ? 0 : smallest t (bisection on [0, TIME_CAP_S]) with rate(t) ≤ cap
t90          = purgeType == 'soft' ? 0 : smallest t with Σ n_b x h (1 − e^(−x t)) ≥ 0.9 Σ n_b x h   (NA PoP; f-weighted)
userMissShare(0+) = purgeType == 'soft' ? 0 : Σ_b n_b x f_b h / Σ_b n_b x          // share of requests that miss right after purge
```

**Step 6: routing and edge failure.**
```
steady penalty: anycast → share ANYCAST_SUBOPT pays +ANYCAST_PENALTY_MS; GeoDNS → GEODNS_MISMAP pays +GEODNS_PENALTY_MS
failed region r (edge-r failed), its traffic λ_f = qps × SHARE_r:
  GeoDNS:  windowMean = HC_DETECT_S + dnsTtl / 2 ; windowMax = HC_DETECT_S + dnsTtl
           failedReq  = λ_f × windowMean + STALE_RESOLVER × λ_f × STALE_HOLD_S
  Anycast: windowMean = windowMax = BGP_CONV_S ; failedReq = 0.5 × λ_f × BGP_CONV_S     // in-flight + converging flows
  after the window: λ_f moves to NEIGHBOUR_r (if that edge is also failed, the next alive region; none alive → all requests fail)
  rerouted users pay +REROUTE_MS_r ; neighbour load L_n = λ_n + λ_f ; shed share = L_n > EDGE_CAP ? 1 − EDGE_CAP / L_n : 0
partition (edge-eu cut from upstream, gray failure): edge-eu serves hits only; EU misses fail
  euErr = (1 − H_eu) × (staleOnError ? (1 − residentShare_eu) : 1); anycast does not move EU users (routes still announced)
```

**Step 7: TTFB p95 per region.** Latency classes per region with weights:
```
edge hit:   w1 = H_r,                    lat1 = RTT_CLIENT_EDGE + EDGE_SERVE_MS
shield hit: w2 = (1 − H_r) × H_s,        lat2 = lat1 + RTT_EDGE_SHIELD_r
origin:     w3 = (1 − H_r) × (1 − H_s),  lat3 = lat2 + RTT_SHIELD_ORIG + originLatMs     (shield off: lat1 + RTT_EDGE_SHIELD_r + 2 + originLatMs)
```
Sort classes by latency, add the steady routing penalty and reroute penalty to every class for the affected share (split the class weight), and take the first latency where cumulative weight ≥ 0.95. Cap at `WAIT_CAP_MS`. Metric shows the worst region and lists all three in the hint.

**Step 8: cost per month.**
```
avg       = qps × AVG_TO_PEAK
GB(r)     = r × objKB / 1e6 × SEC_PER_MONTH                    // r in req/s
cdn$      = GB(avg) × CDN_PER_GB
origin$   = GB(avg × originRps / qps) × ORIGIN_XFER_GB[hosting] + avg × originRps / qps × SEC_PER_MONTH / 1000 × ORIGIN_GET_1K
shield$   = shieldOn ? avg × edgeMiss / qps × SEC_PER_MONTH / 10000 × SHIELD_PER_10K : 0
total$    = cdn$ + origin$ + shield$     (purge cost ignored; CloudFront purge billing is per path, see matrix)
```

**Durability (step D), used by both views.**
```
scheme  → (k, m, fragsPerAZ):
  rep3      : copies, k = 1, m = 2, [1, 1, 1]
  rs63      : k = 6,  m = 3, [3, 3, 3]
  rs104x3   : k = 10, m = 4, [5, 5, 4] with the 4-fragment AZ rotated per stripe (each AZ holds 5 in 2/3 of stripes)
  rs104x1   : k = 10, m = 4, [14, 0, 0]
overhead = (k + m) / k  (rep3: 3)
raw      = D × overhead
lostFrag = fragments on failed AZs for a stripe (rs104x3: 5 with prob 2/3, 4 with prob 1/3 per failed AZ, combine for two failed AZs)
avail    = share of stripes with lostFrag ≤ m                     // rs104x3, one AZ down → 1/3
spare    = m − lostFrag for available stripes (min shown)
degraded = rep3 ? 0 : (lostFrag > 0 ? 1 − C(m, lostFrag) / C(k+m, lostFrag) : 0)   // stripes where a data fragment is lost (roles random per stripe); C(m, x) = 0 when x > m
diskRepairTB   = rep3 ? diskTB : k × diskTB
diskRepairS    = diskRepairTB × 1000 / repairGBs
azRebuild (permanent only): reads = D (one decode per stripe reads k fragments = the stripe's logical data; rep3 copies D), writes = raw × fragsOnLostAZ / (k + m)
                             rebuildS = max(reads, writes) × 1e6 / repairGBs ; crossAZ$ = (reads + writes) × 1e6 × INTER_AZ_PER_GB
rs104x1 + az-a failed + permanent → data lost: avail = 0, "unrecoverable"
storage$ = raw × 1000 × RAW_TB_MONTH
```
`C(n, x)` is computed directly (n ≤ 14). Every output capped: times at `TIME_CAP_S` (label `>7 d`), money finite.

**Bounds at slider extremes.** `qps = 1M`, cache 0.5%, `M = 20M`, α 0.7, shield off: Che bisection stays in `[1e-6, 1e9]`, hit ratios in `[0, 1]`, `ρ_o` large → `originLatMs = WAIT_CAP_MS` and `>5 s (saturated)`. Cache size 100%: `τ = 1e12`, hit bounded by TTL term. `qps = 1,000`, TTL 5 min, P 40: per-PoP rates tiny, hit ratio → near 0, origin ≈ qps, all finite. Purge with `originPeak ≤ cap`: `overloadS = 0`. All regions failed: all requests fail, `TTFB = n/a (no edge)`. `rs104x1` with `az-a` permanent: `avail = 0`, rebuild `n/a (data lost)`.

### 2.6 Metrics row (`CanvasMetric[]`, ≤ 8 per view)

**Delivery**

| Label | Value | Tone |
|---|---|---|
| Edge hit ratio | `{H}% (NA {H_na} · EU {H_eu} · AP {H_ap})` | ok ≥ 85%, warn ≥ 50%, bad |
| Origin offload | `{offload}% · {originRps}/s reach origin` | ok ≥ 95%, warn ≥ 80%, bad |
| Origin load | `{ρ_o}% of {cap}/s` (`{originErr}% 503`) | ok < 70%, warn < 100%, bad |
| Purge blast radius | `none` / `peak {originPeak}/s ({peak/cap}%) · {fetches60} fetches in 60 s · over capacity {overloadS}s · edge 90% warm after {t90}` | ok when no overload, warn when peak > 70% cap, bad when overloadS > 0 |
| TTFB p95 | `{worst} ms ({region})` | ok < 100, warn < 300, bad |
| Edge failover | `none` / `{windowMean}s mean ({windowMax}s worst) · {failedReq} failed requests · +{REROUTE} ms after` | ok none, warn < 60 s, bad |
| User errors | `{userErr}%` (+ `EU gray failure {euErr}%`) | ok 0, warn < 1%, bad |
| Cost / month | `${total} (CDN ${cdn} · origin ${origin} · shield ${shield})` | neutral |

**Durability**

| Label | Value | Tone |
|---|---|---|
| Raw storage | `{raw} PB (×{overhead}) · ${storage}/month` | neutral |
| AZ loss outcome | `all AZs up` / `{avail}% readable` / `data lost` | ok 100%, warn 100% with spare 0, bad < 100% |
| Remaining tolerance | `{spare} more fragment(s)` / `0 (next failure loses access)` | ok ≥ 2, warn 1, bad 0 |
| Degraded reads | `{degraded}% of reads reconstruct from parity` | ok 0, warn otherwise |
| Disk repair | `{diskRepairTB} TB read · {diskRepairS}` | ok < 1 h, warn < 12 h, bad |
| AZ rebuild (permanent) | `n/a (temporary)` / `{rebuildS} · ${crossAZ} cross-AZ` | warn / bad > 7 d |

Tooltips state the formula in one line (e.g. `origin share = (1 − edge hit) × (1 − shield hit)`, `repair reads = k × disk size`).

### 2.7 `renderPanel`
1. **Tier waterfall** (plain JSX): one 100% bar of all requests split into `emerald` edge hits, `sky` shield hits, `amber` origin fetches, `rose` errors; under it the same bar for the first second after the current purge (if any). Mono labels. No animation under `prefers-reduced-motion`.
2. **Origin req/s vs edge cache size** (Recharts line chart): x = edge cache % (0.5, 1, 2, 5, 10, 20, 50, 100, log axis), series `origin req/s (shield on)`, `origin req/s (shield off)`, horizontal reference line at `cap`, vertical at current cache size, evaluated with the current params. In the Durability view the chart becomes **raw PB and repair hours by scheme** (grouped bars for the 4 schemes at the current `D`, disk size and repair bandwidth). All values through `finite()`; log y floor 1.

### 2.8 Events (each failure explains why)
- Shield off, long tail: `Each of {3P} PoPs misses on its own: {edgeMiss}/s edge misses all go to origin. A shield would merge them; with one, origin would see ≈ {originWithShield}/s.`
- Shield on: `The shield merges misses from {3P} PoPs: origin share = (1 − {H}) × (1 − {H_s}) = {originShare}%.`
- Cache key includes signature: `Every request carries a unique signature in the URL, so every request is a new cache key: hit ratio 0%, {qps}/s reach origin. Sign a path policy (signed cookies or a policy covering the path) and exclude query parameters from the cache key.`
- TTL-bound: `At {x}/s per object per PoP, a {T} TTL expires most long-tail objects before their next request; capacity is not the limit here. Longer TTL plus versioned names raises hit ratio without staleness.`
- Purge all, hard: `/* emptied every PoP and the shield. Origin peak {originPeak}/s in the first second ({peak/cap}% of capacity), {fetches60} fetches in 60 s{overloadS > 0 ? ', over capacity for ' + overloadS + ' s: S3 answers 503 Slow Down / the fleet sheds' : ''}. Version static assets by content hash so deploys never purge them.`
- No collapsing: `Request collapsing is off, so each hot object sends 1 + λ·L concurrent fetches upstream before the first fill returns (×{herdTop} for the top object).`
- Soft purge: `Soft purge marks objects stale: users keep getting cached copies while each tier revalidates once. Origin sees {E60} conditional GETs (mostly 304) at ~{REVALIDATE_W×100}% of a full fetch each.`
- Tag purge: `Purging one tag touched 1% of objects; origin peak {originPeak}/s versus {purgeAllPeak}/s for /*.`
- Origin saturated (steady): `{originRps}/s against {cap}/s: {originErr}% of origin fetches fail. {originType == 's3One' ? 'All keys share one prefix; S3 scales partitioned prefixes gradually and returns 503 Slow Down meanwhile. Spread keys across hashed prefixes.' : 'Add a shield, raise TTLs or add origin capacity.'}`
- Edge failed, GeoDNS: `Edge {r} is dark. Resolvers keep returning it until health checks fire ({HC_DETECT_S} s) and cached answers expire (TTL {dnsTtl} s, mean {windowMean} s, worst {windowMax} s); ~{STALE_RESOLVER×100}% of clients hold the answer longer. ≈ {failedReq} requests fail before users move to {neighbour} (+{REROUTE} ms).`
- Edge failed, anycast: `Edge {r} withdrew its routes; BGP moves {r} users to {neighbour} in ≈ {BGP_CONV_S} s. In-flight TCP connections reset. Users now pay +{REROUTE} ms.`
- Neighbour overload: `{neighbour} now serves {L_n}/s against {EDGE_CAP}/s: {shed}% of requests are shed. Edge capacity is planned for losing a region, not just for peak.`
- Gray failure (partition): `Edge EU is up and still announced, but cannot reach the shield or origin: hits succeed, every miss fails ({euErr}% of EU requests). {anycast ? 'Anycast keeps routing EU users to it because BGP routes are still announced.' : 'GeoDNS health checks against the PoP pass, so DNS keeps sending users.'} {staleOnError ? 'Serve-stale-on-error rescues expired-but-resident objects.' : 'Turn on serve-stale-on-error; check upstream reachability in health checks.'}`
- Steady anycast vs GeoDNS: `Anycast: ~20% of clients reach a non-nearest PoP (+{ANYCAST_PENALTY_MS} ms) because BGP picks AS paths, not latency.` / `GeoDNS: the answer is chosen for the resolver, not the user; ~{GEODNS_MISMAP×100}% are mapped far away.`
- Durability, AZ down, rs104x3: `This stripe layout puts 5 of 14 fragments in AZ a and AZ b. Losing either loses 5 > m = 4 fragments: {100 − avail}% of objects are unreadable until the AZ returns. Keep fragments per AZ ≤ m (e.g. RS(6,3) as 3/3/3, or RS(9,6)-style wider parity).`
- Durability, AZ down, rs63: `AZ lost 3 fragments per stripe = m: everything is readable, but {degraded}% of reads reconstruct from parity across AZs, and one more failure in another AZ makes data unreadable.`
- Durability, AZ down, rep3: `Two copies remain in other AZs; reads switch AZ. Tolerance left: 1 copy.`
- Durability, rs104x1: `All 14 fragments are in one AZ: an AZ outage makes everything unreadable{permanent ? ' and its permanent loss destroys the data' : ''}. One-zone storage classes make this trade explicitly.`
- Disk repair: `Rebuilding one {diskTB} TB disk reads k × {diskTB} = {diskRepairTB} TB at {repairGBs} GB/s: {diskRepairS} of reduced redundancy for the affected stripes. Replication reads only {diskTB} TB.`
- AZ permanent rebuild: `Re-creating the lost AZ's fragments reads {reads} PB and writes {writes} PB across AZs: {rebuildS} at {repairGBs} GB/s, ≈ ${crossAZ} in inter-AZ transfer.`

### 2.9 Failure presets (buttons above the canvas; each sets view + canvas state + params, resets all else to defaults)

Numbers below were computed with a prototype of steps 1–5 (M = 2M, α 1.0, P 10, edge 5%, shield 50%, TTL 24 h unless stated); the builder recomputes and updates captions.

| Preset (name) | Real incident / trap | Settings | What the user sees (approx) |
|---|---|---|---|
| **Purge everything on deploy** | Deploy pipeline runs `/*` invalidation; CloudFront bills a wildcard as one path *(verified)*, so nothing discourages it | Delivery · qps 200,000 · shield off · collapsing off · purge `Purge all` hard · origin `App origin fleet (60k)` | Steady: edge hit ≈ 73%, origin ≈ 53.6k/s (89%). Purge: first-second origin peak ≈ 131k/s (≈ 220%), ≈ 945k extra fetches in 60 s, over capacity for ≈ 70 s, edge 90% warm after ≈ 16 s. Shield + collapsing on → steady ≈ 12.9k/s (22%), peak ≈ 68k/s for ≈ 1 s; soft purge → peak ≈ 24k/s and no user-visible misses; tag purge → peak ≈ 13.5k/s. |
| **Long tail across 120 PoPs, no shield** | Origin offload falls as PoPs are added (SaaS trap; the reason tiered caching exists) | Delivery · qps 100,000 · α 0.8 · P 40 · edge 1% · TTL 1 h · shield off · origin hosting `Other cloud` | Edge hit ≈ 24%, origin ≈ 76k/s (87% of 88k), origin transfer ≈ $1.8M/month at $0.09/GB. Shield on → offload ≈ 81%, origin ≈ 18.8k/s, origin transfer ≈ $0.44M/month, plus ≈ $0.09M shield request fees. |
| **Edge PoP dark behind a 1-hour DNS TTL** | GeoDNS failover vs anycast; SRE Ch 19 resolver indirection | Delivery · qps 100,000 · GeoDNS · DNS TTL 3,600 · fail `edge-eu` | EU = 35k/s: mean window ≈ 1,830 s (worst ≈ 3,630 s), ≈ 64M failed requests plus a 2% stale-resolver tail for up to another hour. Switch to Anycast → ≈ 20 s, ≈ 0.35M failed requests; EU users then pay +80 ms from NA; NA load 80k/s of 120k. DNS TTL 60 → ≈ 60 s mean. |
| **RS(10,4) striped over three AZs** | EC geometry trap (RFC flaw `ec-stripe-az-placement`) | Durability · 10 PB · RS(10,4) 3-AZ · fail `az-a` (temporary) | Raw 14 PB (×1.4). AZ a down: ≈ 67% of objects unreadable (stripes with 5 fragments there), the rest readable with 0 spare. RS(6,3) 3/3/3 → 100% readable, ≈ 99% degraded reads, 0 spare, raw 15 PB. 3× → raw 30 PB, 1 spare, no degraded reads. Disk repair at 10 GB/s: 3× 20 TB ≈ 33 min; RS(6,3) 120 TB ≈ 3.3 h; RS(10,4) 200 TB ≈ 5.6 h. |

(Traps reachable without a preset: **signed URL in the cache key** — Cache key `Includes signature/query`; **gray failure** — partition toggle; **one hot S3 prefix** — origin type `S3, one prefix`.)

Reset (built-in) calls `onReset` to restore defaults and the Delivery view. Presets display a one-line caption under the buttons.

---

## 3. Cloud & Open-Source Deep Comparison (`<TradeoffMatrix />`)

CDN/edge and object-store axis (the ledger asked: "M11 should matrix CDN/edge products"). `category` values: `CDN / edge`, `Object store`. Providers: `aws`, `azure`, `gcp`, `oss` (`oss` also used for Cloudflare and Fastly as "outside the three clouds"; footnote says so). No prices in cells except where verified. Not re-matrixed: ElastiCache/Memorystore/Azure Redis caching behaviour (M03), anything about partition placement (M01).

### 3.1 Criteria

| key | label | kind | unit | higherIsBetter | description |
|---|---|---|---|---|---|
| `tier` | Tiering / redundancy | text | | | Mid-tier/shield for CDNs; redundancy scheme for object stores |
| `purge` | Purge / consistency | text | | | How content is invalidated, how fast, how it is billed; or the store's read-after-write model |
| `routing` | Routing / request ceiling | text | | | How users reach a PoP; or per-prefix/partition request limits |
| `egress` | Egress & pricing quirk | text | | | The line that surprises the bill |
| `gotcha` | Gotcha | text | | | The failure teams hit in production |
| `ops` | Safe by default | rating | | true | 5 = hard to get wrong |

### 3.2 Options (values; `notes` in 3.3)

| id | name | provider | category | tier | purge | routing | egress | gotcha | ops |
|---|---|---|---|---|---|---|---|---|---|
| `cloudfront` | CloudFront + Origin Shield | aws | CDN / edge | Edge → regional edge cache → optional Origin Shield in one Region; same-Region requests bypass the shield *(verified)* | Invalidation paths: 1,000/month free across the account, wildcard or tag = one path *(verified)* | DNS-based edge selection *(unverified)* | Origin Shield billed per request as incremental layer; GET/HEAD with TTL < 3,600 s counted as dynamic *(verified)* | Cheap `/*` invalidations invite purge-on-deploy | 4 |
| `front-door` | Azure Front Door (Standard/Premium) | azure | CDN / edge | Edge PoPs; no separate shield product *(unverified)* | Purge by path/wildcard; propagation in minutes *(unverified)* | Anycast to PoPs *(unverified)* | Per-GB and per-request; origin egress from Azure billed separately *(unverified)* | Caching behaviour tied to rules engine and query-string mode | 3 |
| `cloud-cdn` | Cloud CDN / Media CDN | gcp | CDN / edge | Google edge + optional origin shielding in Media CDN *(unverified)* | 500 invalidation requests/min/project, ~10 s to take effect; cache tags: ≤ 10 per request, ≤ 50 per object *(verified)* | Single anycast IP via the global external Application Load Balancer *(unverified)* | Cache fill and egress billed per GB by region *(unverified)* | A few caches can lag the reported invalidation completion *(verified)* | 4 |
| `cloudflare-cdn` | Cloudflare (Tiered Cache, Smart Topology) | oss | CDN / edge | Upper tier chosen per origin by hourly contest on 24 h median latency; second-best kept as fallback; generic topology for anycast origins *(verified)* | Purge by URL, tag, prefix, everything *(unverified plan limits)* | Anycast for every PoP *(unverified detail)* | No per-GB egress on most plans *(unverified)* | Smart Topology cannot measure an anycast origin | 4 |
| `fastly` | Fastly (Instant Purge, shielding) | oss | CDN / edge | Customer-selected shield POP per origin *(unverified)* | Purges broadcast to all POPs (Bimodal-Multicast-derived), ~60k purges/s; p95 stayed within ~10 s during a POP partition *(verified)* | Anycast plus DNS *(unverified)* | Per-GB and per-request *(unverified)* | Surrogate-key batches used to expand into single purges (fixed later) *(verified)* | 4 |
| `varnish-ats` | Varnish / Apache Traffic Server (self-hosted) | oss | CDN / edge | You build the hierarchy (parent caches, consistent-hash to shield) | Bans/purges per node; you build fan-out | Your GeoDNS or BGP | Your transit bill | Request collapsing and stale-if-error must be configured explicitly | 2 |
| `s3` | Amazon S3 | aws | Object store | Erasure coding across many drives, `k` of `k+m` shards to read *(verified, Warfield 2023)*; ≥ 3 AZs for Standard *(unverified)* | Strong read-after-write for objects since 2020 *(unverified)* | ≥ 3,500 PUT/COPY/POST/DELETE and 11,000 GET/HEAD per s per partitioned prefix; 503 Slow Down while scaling *(verified)* | Internet egress per GB; origin fetch to CloudFront free *(unverified)* | New hot prefix gets 503s until S3 partitions it | 4 |
| `azure-blob` | Azure Blob Storage | azure | Object store | LRS/ZRS/GRS/GZRS choose copies and zones *(unverified)* | Strong consistency within the primary region *(unverified)* | Per-account and per-blob throughput targets *(unverified)* | Read-access to secondary (RA-GRS) is eventually consistent *(unverified)* | LRS default keeps all copies in one datacenter *(unverified)* | 3 |
| `gcs` | Cloud Storage | gcp | Object store | Regional / dual-region / multi-region location types *(unverified)* | Strongly consistent object reads and listings *(unverified)* | Request rate ramps per key range; sequential names slow ramp-up *(unverified)* | Turbo replication for dual-region RPO is an extra *(unverified)* | Sequential object names concentrate load during ramp | 4 |
| `ceph-minio` | Ceph RGW / MinIO (self-hosted) | oss | Object store | You choose `k+m` and failure domain (host/rack/AZ) per pool *(unverified detail)* | Strong per object | Your hardware; bucket index sharding (Ceph) is a classic limit *(unverified)* | Your network; cross-AZ repair traffic is yours | Fragments-per-failure-domain > `m` makes an AZ loss an outage | 2 |
| `r2` | Cloudflare R2 | oss | Object store | Managed; durability details not public *(unverified)* | Strong *(unverified)* | Per-bucket limits *(unverified)* | Zero egress fees *(unverified)* | Class A/B operation pricing replaces egress; check request-heavy workloads | 4 |

### 3.3 Notes (expandable per row; render all)

- **CloudFront + Origin Shield:** Regional edge caches are a mid-tier by default; Origin Shield adds one more layer in a chosen Region (choose the Region with lowest latency to the origin; 14 Regions offer it, with a mapping table for the rest), consolidates concurrent misses "with as few as one request going to your origin", and routes to a secondary shield location on errors *(all verified Dec 2026, CloudFront docs)*. Charges: dynamic requests always incremental; cacheable requests charged only when they arrive from a regional edge cache in a different Region *(verified)*. Invalidation: 1,000 free paths/month per account; `/images/*` or `/*` counts as one path; tag invalidations count against the same allowance *(verified)*. Use versioned object names instead of invalidating.
- **Azure Front Door:** Standard/Premium is the current CDN; classic Azure CDN SKUs are being retired *(unverified dates)*. Purge by path and wildcard; propagation is not instant *(unverified)*. Query-string caching mode decides whether signed query strings explode the key.
- **Cloud CDN / Media CDN:** Invalidation limits: up to 500 requests per minute per project; each "takes effect in about 10 seconds", but a few caches may lag and "correct itself automatically"; cache-tag invalidation via the `Cache-Tag` response header, up to 10 tags per request, 50 tags per object, 120 bytes per tag *(verified Dec 2026)*. Media CDN targets large-object/video delivery (M12).
- **Cloudflare Tiered Cache:** Smart Topology probes origin latency from each data centre (TCP handshake time), runs an hourly "competition" on 24-hour median latency among large-enough data centres, keeps the runner-up as fallback, and falls back to generic topology if the origin appears to be behind anycast *(verified, Cloudflare 2021 post)*. Regional Tiered Cache adds a regional layer *(unverified detail)*.
- **Fastly:** Powderhorn broadcasts purges between servers over UDP and recovers lost messages by gossip (Bimodal Multicast); a firewall partition raised p95 purge latency by two orders of magnitude yet purges completed within ~10 s *(verified, 2014)*. By 2025 it handled ~60k purges/s (from 2–3k/s in 2018), sends each purge to at least two healthy nodes per POP, and fixed surrogate-key batches that used to expand into single purges *(verified, 2025)*.
- **Varnish / ATS:** Full control and full responsibility: request coalescing (Varnish's waiting list), grace mode for stale-while-revalidate and stale-if-error, parent selection by consistent hash for a shield layer *(unverified feature names)*.
- **S3:** Per partitioned prefix: "at least 3,500 PUT/COPY/POST/DELETE or 11,000 GET/HEAD requests per second", scaling "gradually and not instantaneous", 503 Slow Down while scaling; the slash is not special; hashing a character into the start of the key spreads load; small-object latency roughly 100–200 ms, first byte *(verified Dec 2026)*. S3 uses erasure coding (k data + m parity shards, readable with any k), spreads each customer's objects over many drives, and manages "heat" across millions of drives *(verified, Warfield 2023)*. Multipart: incomplete uploads keep consuming storage until aborted (lifecycle rule) *(unverified)*.
- **Azure Blob:** Redundancy is a per-account choice: LRS (one datacenter), ZRS (three zones), GRS/GZRS (secondary region, asynchronous) *(unverified)*. RA-GRS secondary reads can lag.
- **Cloud Storage:** Location type decides zones/regions; strong global consistency for object operations *(unverified)*; Google documents ramp-up guidance for request rates and warns against sequential names *(unverified)*.
- **Ceph RGW / MinIO:** EC profiles set `k`, `m` and `crush-failure-domain` (Ceph) or erasure sets across drives/nodes (MinIO) *(unverified)*; misplacing fragments relative to AZs is exactly the RS(10,4)-over-3-AZs trap. Repair traffic competes with client traffic unless throttled.
- **Cloudflare R2:** S3-compatible, no egress fees, billed per operation class and storage *(unverified)*; changes the shield economics because origin transfer is free to anywhere.

Footnote: `Indicative; verify against current vendor docs. "Verified Dec 2026" means read from vendor documentation or a cited reading on the build date; (unverified) cells need a check before shipping. Cloudflare, Fastly and R2 are listed under 'oss' as "outside AWS/Azure/GCP", not because they are open source.`

---

## 4. AI-Systems Angle (concise; render in the Cloud & AI tab)

- **Model weights are a CDN problem at autoscale.** Hundreds of GPU nodes starting at once each pull tens to hundreds of GB of safetensors from one bucket prefix: that is a purge-all refill against origin. Use a regional shield/cache (node-local or in-cluster P2P), parallel ranged GETs, hashed prefixes, and pre-warm before scale-out; the S3 per-prefix ceiling *(verified)* applies to the shard files.
- **Training data on object storage has a small-file tax.** Millions of 50 KB samples mean millions of GETs at ~100–200 ms first byte *(verified, S3 docs)*; pack samples into large shards (tar/Parquet/WebDataset-style) so throughput is bandwidth-bound, not request-bound. The same packing is why object stores pack small objects into extents before erasure coding.
- **Checkpoints are multipart uploads under a deadline.** A 1 TB checkpoint written by many ranks is a multipart upload; incomplete uploads must be aborted, and EC write amplification `(k+m)/k` plus cross-AZ placement sets checkpoint cost.
- **Vector index snapshots and object-storage-native databases** serve queries from S3 with local NVMe/RAM caches: the edge-hit / shield-hit / origin waterfall is the same math, and cold-query p95 is the origin class.
- **Response caching at the edge needs a cache key.** Caching generated images or deterministic completions at the CDN works only with a normalised key (model, prompt hash, parameters), never with per-user tokens in the URL; signed URLs for generated artifacts must keep the signature out of the key.
- **Inference routing reuses edge routing.** Anycast or GeoDNS to the nearest GPU region, with failover windows (BGP seconds vs DNS TTL) and neighbour-capacity checks, because the neighbour region's GPUs are a fixed pool.
- **Egress dominates serving generated media.** Image/video generation products pay per-GB delivery; origin-to-CDN transfer pricing (same cloud vs not) and shield hit ratio decide margin.

---

## 5. Flawed Design Doc Exercise

### 5.1 The RFC (≈300 words; render with `DesignDocCritique`, `storageKey: 'mastery-11-object-storage-cdn-rfc'`)

```ts
doc: {
  title: 'RFC-611: Media Delivery v2 for Storefronts and Private Downloads',
  author: 'Priya Raman, Storefront Platform',
  status: 'In review',
  date: '2026-12-03',
  reviewers: ['Storage Infrastructure', 'Edge Platform', 'Security'],
  sections: [
    { heading: 'Context', blocks: [{ type: 'p', content: [
      'Merchants upload product images and paid digital downloads, about 40 TB a month and growing. ',
      'Images are public; downloads are private and must only be served to buyers. ',
      'Today both are served from app servers in us-east, and EU and APAC page loads are slow.'
    ]}]},
    { heading: 'Storage', blocks: [{ type: 'p', content: [
      'We will move blobs to our self-hosted object store to cut storage cost by half. ',
      { text: 'Each object is erasure-coded as RS(10,4) and its 14 fragments are spread across our three availability zones, so we keep running through the loss of a full zone. ', flawId: 'ec-stripe-az-placement' },
      'Metadata stays in the existing Postgres cluster, keyed by merchant and object id.'
    ]}]},
    { heading: 'Delivery', blocks: [{ type: 'p', content: [
      'A CDN in front of the object store serves both images and downloads from edge locations near users. ',
      { text: 'Downloads use signed URLs valid for five minutes, and the CDN caches on the full URL so each signed link is cached independently. ', flawId: 'signed-url-cache-key' },
      'Images are resized at the origin on first request and cached at the edge for a day.'
    ]}]},
    { heading: 'Releases', blocks: [{ type: 'p', content: [
      'Storefront CSS and JavaScript ship from the same CDN with stable file names. ',
      { text: 'Every deploy finishes by invalidating /* so that no customer ever sees stale assets, which costs us a single invalidation path. ', flawId: 'purge-all-on-deploy' },
      'Deploys run about twelve times a day during business hours.'
    ]}]},
    { heading: 'Availability', blocks: [{ type: 'p', content: [
      'The CDN hostname resolves through our GeoDNS provider to the regional edge for each user. ',
      { text: 'To keep DNS query costs low we set a one-hour TTL on that record, and health checks remove an unhealthy edge from answers. ', flawId: 'geodns-long-ttl-failover' },
      'We will review hit ratio and origin load weekly after launch.'
    ]}]}
  ]
}
```
(Word count ≈ 300. Plain segments are kept close in length to flaw segments so no sentence stands out.)

### 5.2 Flaws and Staff-level review comments

| id | severity | category | location | Flaw |
|---|---|---|---|---|
| `ec-stripe-az-placement` | critical | Durability / failure domains | Storage, sentence 2 | RS(10,4) over 3 AZs puts 5 fragments in two AZs; losing one of them loses 5 > `m` = 4: objects unreadable |
| `signed-url-cache-key` | major | Cache key | Delivery, sentence 2 | Signature and expiry in the cache key: every signed link is a unique key, so downloads never hit and every request goes to origin |
| `purge-all-on-deploy` | major | Purge blast radius | Releases, sentence 2 | `/*` invalidation 12×/day empties images and downloads too; origin refill spike, re-resizing, slower pages after every deploy |
| `geodns-long-ttl-failover` | major | Edge routing | Availability, sentence 2 | 1-hour TTL makes edge failover take up to an hour (plus resolvers that hold longer); health checks can't shorten cached answers |

**Comments (Staff reviewer; `fix` is the collapsible "Suggested fix"):**

1. **`ec-stripe-az-placement`:** "Fourteen fragments over three zones is 5/5/4. RS(10,4) can lose any four; a zone holding five takes the stripe below `k = 10` readable fragments. For two thirds of stripes, losing AZ a or AZ b makes the object unreadable until the zone returns, and permanent loss of that zone loses them. 'Spread across zones' is not the same as 'survives a zone': the rule is fragments per failure domain ≤ `m`. The 1.4× overhead that makes this cheap is exactly what removes the zone tolerance." **Fix:** "Choose geometry and placement together: RS(6,3) as 3/3/3 (1.5×) survives one AZ with zero spare; RS(12,6) as 6/6/6 (1.5×) or RS(9,6)-style layouts give spare tolerance at higher overhead; or keep hot/small objects 3× replicated and put warm objects on wide EC with a cross-zone XOR (f4 used 2.1× across datacenters). Reserve repair bandwidth: one 20 TB disk under RS(10,4) needs ≈ 200 TB of repair reads."
2. **`signed-url-cache-key`:** "A five-minute signed URL contains `Expires` and `Signature` query parameters, so every buyer and every refresh produces a new URL. Caching 'on the full URL' gives a hit ratio near zero for downloads: the CDN proxies every byte from the object store in us-east, EU/APAC downloads stay slow, and origin egress is paid per request. It also fills edge caches with single-use entries that evict product images." **Fix:** "Authorise at the edge, cache on the object: exclude the signature, expiry and token parameters from the cache key (or use signed cookies / a signed policy over a path prefix) and let the CDN validate the signature before serving the cached object. Keep downloads `private` to browsers (`Cache-Control: private` downstream) while the CDN caches them under a normalised key. Measure hit ratio per content class."
3. **`purge-all-on-deploy`:** "Purging `/*` to refresh CSS and JS also evicts every product image and every cached download, twelve times a day. Each purge sends the next request for every popular object to origin at once, including image resizing for every hot thumbnail; the edges re-warm only after the busiest minutes of traffic have paid the latency. One invalidation path is cheap to submit, but the blast radius is the whole distribution." **Fix:** "Ship assets with content-hashed file names and `Cache-Control: public, max-age=31536000, immutable`; HTML references the new names, so deploys need no purge. If something mutable must be invalidated, purge by tag or path, and prefer soft purge (serve stale while revalidating). Enable an origin shield and request collapsing so any purge refills once per object, not once per PoP."
4. **`geodns-long-ttl-failover`:** "Health checks change what the GeoDNS provider answers from now on; they cannot recall answers already cached by resolvers. With a one-hour TTL, users of a failed edge keep connecting to it for up to an hour (half an hour on average), and some resolvers hold answers past the TTL. A region-wide edge failure becomes a regional outage measured in tens of minutes. The DNS query cost saved is small next to that." **Fix:** "Use a 30–60 s TTL on the CDN hostname, or rely on the CDN's anycast addressing so failover is a route withdrawal measured in seconds; keep health checks that test upstream reachability, not just PoP liveness (gray failure). Rehearse an edge-region drain and measure time-to-shift."

(Flaw numbers are indicative; recompute them in the review text if RFC inputs change.)

---

## 6. Interview Drills & Back-of-the-Envelope Calculator

### 6.1 Estimation exercise (`kind: 'estimate'`, id `mastery-11-object-storage-cdn-image-cdn-sizing`, difficulty `core`)

**Prompt:** "An image CDN for a marketplace: peak 150,000 requests/s, average 60,000 requests/s, mean object 200 KB. Edge hit ratio is 92%; an origin shield catches 70% of edge misses. CDN delivery costs $0.02/GB. Use a 30-day month. Size the edge bandwidth, the origin request rate with and without the shield, and the monthly delivery bill."

**Givens:** peak 150k req/s · average 60k req/s · 200 KB/object · edge hit 0.92 · shield hit 0.70 · $0.02/GB · 30 days = 2,592,000 s · 1 GB = 10^6 KB.

| Input id | Label | Unit | Answer | Tolerance | Hint |
|---|---|---|---|---|---|
| `edgeGbps` | Peak edge egress | Gbps | 240 | 1.2 | req/s × 200 KB = bytes/s; ×8 for bits. |
| `originNoShield` | Peak origin requests/s without shield | req/s | 12,000 | 1.2 | Origin sees every edge miss. |
| `originShield` | Peak origin requests/s with shield | req/s | 3,600 | 1.2 | Origin share = (1 − edge hit) × (1 − shield hit). |
| `monthlyPB` | Delivered per month | PB | 31.1 | 1.2 | Average req/s × 200 KB × seconds per month. |
| `monthlyCost` | CDN delivery bill per month | $ | 622,000 | 1.25 | PB → GB × $0.02. |

**Solution (step-by-step check):**
1. Edge egress: `150,000 × 200 KB = 30,000,000 KB/s = 30 GB/s = 240 Gbps`.
2. Without shield: `150,000 × (1 − 0.92) = 12,000 req/s` at origin (and `12,000 × 200 KB = 2.4 GB/s` of origin transfer).
3. With shield: `12,000 × (1 − 0.70) = 3,600 req/s`. Offload goes from 92% to `1 − 0.08 × 0.30 = 97.6%`. If the origin is a single S3 prefix, 12,000 GET/s is above the 11,000 GET/s per-prefix figure *(verified)*; 3,600 is not.
4. Monthly volume: `60,000 × 200 KB = 12 GB/s`; `12 × 2,592,000 = 31,104,000 GB ≈ 31.1 PB`.
5. Bill: `31,104,000 GB × $0.02 ≈ $622,000/month`. Origin transfer without shield at a $0.09/GB cross-cloud rate would add `60,000 × 0.08 × 200 KB × 2,592,000 s × $0.09 ≈ $224,000`; the shield cuts it to ≈ $67,000.

### 6.2 Defend exercises (`kind: 'defend'`; ids prefixed `mastery-11-object-storage-cdn-`; `minWords` 80)

**D1: `deploy-without-purge` (difficulty `core`), "Ship twelve deploys a day without melting origin."** Prompt: "A storefront serves CSS/JS, product images and HTML through a CDN. Every deploy purges `/*` and origin CPU spikes for minutes afterwards. Redesign caching and invalidation so deploys are invisible to origin and customers never see mixed old/new assets." Rubric:
- *Versioned immutable assets:* "Content-hashed names, `max-age=31536000, immutable`, HTML points to new names; old names stay valid for in-flight pages" / mid: "purge only CSS and JS" / red flag: "lower all TTLs to 60 s".
- *Mutable content strategy:* "HTML short TTL or tag purge; soft purge / stale-while-revalidate at the CDN; conditional GETs make revalidation cheap".
- *Blast-radius math:* "Purge-all refill = one fetch per (cache, object) pair without a shield; shield + request collapsing makes it one per object; compare peak vs origin capacity".
- *Cache key hygiene:* "Strip tracking params, normalise `Accept-Encoding`, avoid `Vary: Cookie`".
- *Verification:* "Hit ratio per content class, origin req/s and shield hit after each deploy as release metrics".
Model answer: content-hashed assets with immutable caching, HTML on short TTL with soft tag purge, shield + collapsing on, release dashboard of origin req/s; purge-all reserved for incidents with a runbook.

**D2: `edge-region-down` (difficulty `staff`), "An edge region goes dark."** Prompt: "Your CDN's EU edge region fails during peak (35% of traffic). Some users recover in 20 seconds, some in 40 minutes, and the NA edge then runs hot. Explain why, and design routing and capacity so the next failure is a non-event." Rubric:
- *Routing mechanics:* "Anycast: route withdrawal + BGP convergence, seconds; GeoDNS: health-check detection + resolver TTL + resolvers that over-hold; mixed fleets see both" / mid: "lower TTL" only / red flag: "DNS failover is instant".
- *Gray failure:* "A PoP that is announced but cannot reach upstream keeps attracting traffic; health checks must test the data path and withdraw routes automatically".
- *Capacity:* "Neighbour region must absorb the failed share; plan N+1 by region, pre-warm via shield/tiered cache so rerouted users don't also miss".
- *Latency trade-off:* "Anycast's ~20% suboptimal mapping vs GeoDNS resolver mis-mapping; ECS (EDNS Client Subnet) and measurement-driven mapping" *(ECS: unverified detail)*.
- *Rehearsal:* "Regular region drains with measured time-to-shift and error budget".
Model answer: anycast (or short-TTL DNS with anycast DNS servers), automated route withdrawal on data-path health, N+1 regional edge capacity, shield to keep rerouted traffic warm, quarterly drain drills.

**D3: `ec-vs-replication` (difficulty `staff`), "Erasure coding or replication for 20 PB of media?"** Prompt: "You run a self-hosted object store for 20 PB of user media in three AZs, currently 3× replicated. Finance wants the raw footprint halved. Propose a scheme and placement, and say what gets worse." Rubric:
- *Geometry vs failure domain:* "Fragments per AZ ≤ m; RS(6,3) 3/3/3 = 1.5× survives an AZ with zero spare; wider parity for spare; RS(10,4) over 3 AZs does not survive an AZ" / red flag: "RS(10,4) everywhere, it's 1.4×".
- *Repair cost:* "Repair reads k× the lost bytes; disk rebuild time vs exposure window; throttle vs client p99; cross-AZ bytes".
- *Hot vs warm tiering:* "Keep hot/small objects replicated (cheap reads, no decode), age into EC (Facebook Haystack → f4 3.6 → 2.1)".
- *Small objects:* "Pack into large extents/volumes before coding; per-object metadata cost".
- *Degraded reads and tail latency:* "Reads during an AZ outage reconstruct from parity across AZs; size CPU and network for it".
Model answer: replicated hot tier for first N days and small objects; warm tier RS(6,3) 3/3/3 or a locally repairable code to cut repair reads; repair bandwidth budgeted; quantified savings (20 PB: 60 PB raw → ~30–36 PB raw) and the new AZ-outage behaviour.

### 6.3 Quick-check MCQ (`kind: 'mcq'`, id `mastery-11-object-storage-cdn-cache-key`, difficulty `warmup`)
**Prompt:** "Private downloads are served through a CDN with 5-minute signed URLs and the hit ratio is ~0%. Which changes raise the hit ratio **without** making the files public?" Options:
- Exclude the signature and expiry query parameters from the cache key and validate the signature at the edge. **(correct)** Explanation: the cached object is shared by key; authorisation is still checked per request.
- Use signed cookies (or a signed policy over a path prefix) instead of per-URL signatures. **(correct)** Explanation: URLs become stable, so the cache key is the object path.
- Raise the edge TTL from 1 day to 7 days. (Wrong: every URL is still unique; TTL can't help a key that is never requested twice.)
- Add an origin shield. (Wrong: the shield would also see unique keys; it reduces origin load only for repeated keys.)
- Purge the download path after each purchase. (Wrong: purging lowers hit ratio further and does nothing for key uniqueness.)

---

## 7. Verified Reading Room

URLs below were fetched in this session (Dec 2026). None is in the Continuity Ledger. The first five are the required readings; supplementary sources follow.

1. **Andy Warfield (AWS). "Building and operating a pretty big storage system called S3" (All Things Distributed, 27 July 2023; FAST '23 keynote).** https://www.allthingsdistributed.com/2023/07/building-and-operating-a-pretty-big-storage-system.html *(loaded)*
   *Takeaway:* S3 erasure-codes objects into k data plus m parity shards readable from any k, and spreads each customer's objects across a very large set of drives so that one bursty workload can be served by "over a million individual disks" while each customer occupies a tiny fraction of any one disk. It works because hard drives have stayed at roughly 120 IOPS while capacity grew, so the system is designed around "heat" management: aggregating millions of independent workloads smooths demand, and redundancy lets reads go to less-loaded disks.
2. **Muralidhar et al. "f4: Facebook's Warm BLOB Storage System" (OSDI 2014).** https://www.usenix.org/conference/osdi14/technical-sessions/presentation/muralidhar *(loaded)*
   *Takeaway:* Facebook split BLOB storage by temperature: hot BLOBs stay on replicated Haystack, warm BLOBs move to f4, which uses Reed–Solomon within a datacenter and XOR across datacenters to cut the effective replication factor from 3.6 to 2.8 or 2.1 for over 65 PB while still tolerating disk, host, rack and datacenter failures. It worked because warm data has far lower request rates, so the extra reconstruction cost of erasure coding lands on traffic that can afford it.
3. **Bruce Spang (Fastly). "Building a Fast and Reliable Purging System" (26 Feb 2014)**, with the follow-up **McMullen and Benoist, "Over a decade later: the evolution of Instant Purge" (27 May 2025).** https://www.fastly.com/blog/building-fast-and-reliable-purging-system · https://www.fastly.com/blog/over-a-decade-later-evolution-of-instant-purge *(both loaded)*
   *Takeaway:* Fastly rejected a central purge queue as a single point of failure and broadcast purges peer-to-peer over UDP with gossip-based recovery (Bimodal Multicast); during a firewall partition p95 purge latency rose two orders of magnitude but purges still landed within ~10 s. A decade later the system handles ~60k purges/s, sends each purge to at least two nodes per POP, and had to fix surrogate-key batches that expanded into individual purges: purge is a distributed-systems problem with its own capacity plan.
4. **Calder, Flavel, Katz-Bassett, Mahajan, Padhye. "Analyzing the Performance of an Anycast CDN" (IMC 2015, Microsoft / USC).** https://www.microsoft.com/en-us/research/publication/analyzing-the-performance-of-an-anycast-cdn/ *(loaded; PDF https://courses.cs.duke.edu/fall19/compsci514/papers/anycast-imc15.pdf loads, text not extractable at spec time)*
   *Takeaway:* Using millions of client measurements from Bing's CDN, the authors find anycast works well for most clients despite no central control, but directs roughly 20% of clients to a suboptimal front-end, and a simple history-based prediction scheme improves them. It shows the real trade: anycast avoids a complex DNS global traffic manager and fails over by BGP, at the cost of latency-blind mapping for a minority of users.
5. **Cloudflare. "Tiered Cache Smart Topology" (18 Feb 2021).** https://blog.cloudflare.com/tiered-cache-smart-topology/ *(loaded)*
   *Takeaway:* Instead of a fixed shield, each origin gets an upper-tier data centre chosen by probing origin latency (TCP handshake time) and holding an hourly contest on 24-hour median latency among large data centres, with the runner-up kept for maintenance fallback. It works because concentrating misses in one well-placed upper tier maximises hit ratio and minimises miss latency, and it explicitly falls back when the origin is itself anycast and probes are meaningless.

Supplementary (loaded): Amazon S3 "Best practices design patterns: optimizing Amazon S3 performance" (per-prefix 3,500/11,000 req/s, 503 Slow Down): https://docs.aws.amazon.com/AmazonS3/latest/userguide/optimizing-performance.html · Amazon CloudFront "Use Amazon CloudFront Origin Shield": https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/origin-shield.html · Amazon CloudFront "Pay for file invalidation": https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/PayingForInvalidation.html · Google Cloud CDN "Cache invalidation overview": https://docs.cloud.google.com/cdn/docs/cache-invalidation-overview.

Considered and not cited: LinkedIn "TCP over IP Anycast – Pipe dream or Reality?" (2015; https://engineering.linkedin.com/network-performance/tcp-over-ip-anycast-pipe-dream-or-reality returned 404) · Netflix Open Connect and ISP-embedded caches (reserved for M12, not fetched) · Facebook Haystack (OSDI 2010; f4 cited instead).

---

## 8. Builder notes and deliberate deviations

- Folder `src/chapters/mastery/11-object-storage-cdn/`, registry entry `id: 'mastery-11-object-storage-cdn'`, `book: 'mastery'`, `number: 11`, title `Object Storage, CDN & Edge Routing`. Tabs (storageKey `mastery-11-object-storage-cdn-tabs`): Core & Simulator · Cloud & AI Map · Design Doc Critique · Interview Drills · Real-World Blogs.
- Core & Simulator tab: the three-layer table, the tiered hit-ratio bullets, the naive-solutions list collapsed to one line each, the three trade-offs, the short multipart/signed-URL/listing/consistency paragraph, then Edge & Origin Lab. Keep the brief under one screen.
- Copy the shape of `ddia/06-replication` (`Simulator.tsx` with presets + Advanced `<details>` with four sub-headings). The view switch (`Delivery` / `Durability`) is the first `Segmented` in `extraControls`; each view shows only its own ≤ 4 chapter controls plus the built-in qps slider (Delivery) or none (Durability: hide the qps slider via controls config if supported, otherwise show it disabled with `n/a (durability view)`).
- The Che solver runs twice per evaluation (edges share one τ per region; shield one τ) over ≤ 160 bins × 80 bisection steps; the cache-size sweep in `renderPanel` adds 8 evaluations. Memoize per params; well under a frame.
- Controls that do not apply are disabled with `disabledText`: shield size `off` when shield off, DNS TTL `n/a (anycast)`, purge type `n/a` when purge = None.
- Deliberate deviation 1: all regions share one popularity distribution; regional catalog differences (local-language content) are ignored, so rerouted traffic does not lower the neighbour's hit ratio in the model. The event text says so.
- Deliberate deviation 2: the shield's TTL is treated as independent of the edges' (edges re-fetching from a shield receive the remaining TTL in reality).
- Deliberate deviation 3: multipart upload, listing and signed cookies are taught in the brief, matrix, RFC and MCQ, not simulated.
- Deliberate deviation 4: durability is shown as availability, spare tolerance and repair exposure, not as an MTTDL "number of nines"; annual-durability math is mentioned in the brief only.
- Deliberate deviation 5: matrix cells marked *(unverified)* must be verified or removed before shipping; Azure Front Door, Azure Blob, Cloud Storage, Ceph/MinIO and R2 rows are mostly from memory.
- All ids and storage keys prefixed `mastery-11-object-storage-cdn-`.

---

## Build deviations (recorded at build time)

- **Model validation.** Presets reproduce the spec: purge-all steady edge hit 73.2%, origin 53.6k/s (89%), first-second peak 131k/s, over capacity 70 s, edge 90% warm after 16 s; shield+collapsing steady 12.9k/s; DNS TTL 3,600 window mean 1,830 s / worst 3,630 s with ≈ 66.6M failed requests; anycast 20 s; RS(10,4) over 3 AZs 33% readable (67% unreadable). Computed deltas: shield+collapsing purge peak 68k/s lasting about 1 s, soft purge peak 24k/s, tag purge peak 54.4k/s in the no-shield preset (steady 53.6k/s plus ~0.8k/s); the spec's "≈ 13.5k/s" was not reconciled, 120-PoP long tail with shield: offload 81.2%, origin 18.8k/s.
- **Deviation 1 (spec §8).** One popularity distribution for all regions; the event text says so.
- **Deviation 2 (spec §8).** Shield TTL treated as independent of the edges'.
- **Deviation 3 (spec §8).** Multipart upload, listing and signed cookies are taught in the brief, matrix, RFC and MCQ, not simulated.
- **Deviation 4 (spec §8).** Durability is shown as availability, spare tolerance and repair exposure, not MTTDL.
- **Deviation 5 (spec §8).** Matrix cells marked (unverified) are kept with their tags; they still need verification before the chapter is relied on.
- **Linear sliders.** The qps slider is linear (1k–1M, step 1k) instead of log steps; the control bar has no log option. Durability view keeps the built-in click-to-fail and partition toggle but no qps slider.
- **Gray failure.** The partition toggle severs only Edge EU's upstream (e-es, e-eo) in both views; in the Durability view it has no effect on the metrics.
- **Panel.** Charts use Recharts log axes with a floor of 1 for origin req/s, raw PB and repair hours; waterfall bars show steady state and the first second after a purge.