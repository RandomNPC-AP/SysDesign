import type {
  DefendExercise,
  DesignDoc,
  DesignFlaw,
  EstimationExercise,
  MultipleChoiceExercise,
  TradeoffCriterion,
  TradeoffOption,
} from '@/components/lab';

// ===========================================================================
// §1 brief

export const layers = [
  {
    layer: 'Object store (origin)',
    question: 'What is durable, what is the request ceiling, what does a stored byte cost?',
    answer:
      'Keep the metadata plane (mapping key → version → fragment locations) separate from the data plane that streams raw bytes. Store warm blobs with k+m erasure coding placed so no single failure domain (like an AZ) holds more than m fragments of a stripe; reserve 3× replication for tiny or very hot objects. Because request ceilings scale per partitioned prefix (not per bucket), key naming is part of capacity planning.',
  },
  {
    layer: 'Tiered cache (CDN)',
    question: 'How many requests reach origin, and what happens on purge?',
    answer:
      'Edge PoPs cache independently and therefore miss independently. Placing an Origin Shield in front of origin merges those per-PoP misses so each object is fetched once per TTL rather than once per PoP. Normalize cache keys (strip auth signatures and tracking params). Version static assets by content hash so deploys never purge; invalidate mutable pages by cache tag using soft purge (serve stale while revalidating).',
  },
  {
    layer: 'Routing (edge selection)',
    question: 'Which PoP does a user reach, and how fast do they move when it fails?',
    answer:
      'Anycast advertises one IP from every PoP so BGP picks the route: failover is a route withdrawal in seconds, but ~20% of clients land on a suboptimal front-end because BGP counts network hops rather than latency (Bing CDN, verified Dec 2026). GeoDNS maps users via their recursive resolver using health checks, but failover waits for cached DNS TTLs plus resolvers that hold answers past expiry. Many CDNs pair anycast DNS with either anycast or GeoDNS HTTP.',
  },
];

export const hitRatioMath: string[] = [
  'Single-cache hit ratio (Che approximation): Under Zipf popularity skew (α), an LRU cache has a "characteristic time" τ—roughly how long an unrequested object survives before eviction—found by solving Σ_i (1 − e^(−λ_i τ)) = cache size. Object i hits with probability 1 − e^(−λ_i τ), capped by its TTL at λ_i T / (1 + λ_i T). When cache size is the bottleneck, per-PoP hit ratio stays flat regardless of traffic rate, but every PoP still pays its own first-time (compulsory) misses.',
  'Why an Origin Shield multiplies offload: Without a shield, every Edge PoP misses on its own, so origin receives the sum of all PoP misses. With a shield, all PoP misses merge into one shared cache: a long-tail file requested once an hour in 30 different PoPs triggers 1 origin fetch instead of 30.',
  'Offload multiplies, it does not add: Origin traffic share = (1 − H_edge) × (1 − H_shield). For example, 73% hit ratio at the edge (27% miss) followed by 76% hit ratio at the shield (24% of misses pass through) leaves 0.27 × 0.24 = 6.5% hitting origin—≈ 93.5% total offload.',
];

export const lenses = [
  {
    lens: 'FAANG',
    text: 'Anycast plus a tiered cache (edge → shield → origin) turns millions of independent edge misses into a single origin fetch per object. The two make-or-break events are a global purge storm and an edge PoP going dark; survival depends on what the shield absorbs and how fast routing shifts traffic away.',
  },
  {
    lens: 'Data / Infra',
    text: 'The object store is the foundation of the data lake. Throughput scales per partitioned key prefix (S3 provides at least 3,500 writes/s and 11,000 reads/s per partitioned prefix, scaling gradually with 503 Slow Down while splitting; verified Dec 2026), and the redundancy scheme (3× replication vs. Reed–Solomon k+m) dictates raw disk cost, repair traffic, and whether losing a full AZ keeps data readable.',
  },
  {
    lens: 'SaaS',
    text: 'S3 + CloudFront with signed URLs is the default stack. Internet egress is often the largest line on the bill, and the two classic self-inflicted outages are leaving URL signatures inside the CDN cache key (0% hit ratio) and running a /* wildcard purge on every deploy.',
  },
];

// ===========================================================================
// §1b How the mechanics work (plain-English expandable cards)

export type MechanicCategory = 'Object Store' | 'CDN Tiering & Purges' | 'Edge Routing';

export interface MechanicItem {
  id: string;
  category: MechanicCategory;
  title: string;
  summary: string;
  definition: string;
  howItWorks: string;
  catchAtScale: string;
}

export const mechanics: MechanicItem[] = [
  {
    id: 'metadata-vs-data-plane',
    category: 'Object Store',
    title: 'Object store metadata vs. data plane & S3 per-prefix limits',
    summary: 'Key lookups and raw byte streams scale separately; hot unhashed prefixes trigger 503 Slow Down.',
    definition:
      'An object store splits work into two layers: the metadata plane (a distributed index mapping bucket + key + version to chunk locations) and the data plane (storage nodes streaming the actual bytes). Request-rate ceilings apply per partitioned key prefix, not to the bucket as a whole.',
    howItWorks:
      'When you GET uploads/2026-12-06/item_42.jpg, the front end checks the metadata index to find which disks hold the chunks, then streams bytes from the data plane. Amazon S3 gives each partitioned prefix at least 3,500 writes/s or 11,000 reads/s. Prepending a 2-character hex hash (e.g., a4/2026-12-06/item_42.jpg) spreads requests across 256 prefixes—unlocking 2.8M+ GET/s without waiting on partition splits.',
    catchAtScale:
      'Landing a sudden traffic burst on one brand-new date prefix (like today’s UTC folder) hits the single-partition ceiling and returns 503 Slow Down while S3 gradually splits the key range behind the scenes. Storing millions of tiny 50 KB objects also turns throughput into a metadata/IOPS tax rather than a bandwidth workload.',
  },
  {
    id: 'erasure-coding-vs-replication',
    category: 'Object Store',
    title: 'Erasure coding RS(k,m) vs. 3× replication',
    summary: 'Cut raw storage from 3× to ~1.4–1.5×, but placement must obey fragments/AZ ≤ m and repairs read k× data.',
    definition:
      'Instead of storing 3 full copies (3× overhead), Reed–Solomon erasure coding RS(k,m) splits an object into k equal data chunks and computes m math-derived parity chunks. Any k of the total k + m fragments can reconstruct the full object, reducing raw disk footprint to (k + m) / k.',
    howItWorks:
      'For 10 PB of user media, 3× replication consumes 30 PB of raw disk. Switching to RS(6,3) cuts raw storage to 15 PB (1.5×) and places 3 fragments in each of 3 AZs (3/3/3). If AZ a fails completely, you lose 3 fragments (≤ m = 3) and the remaining 6 fragments across AZ b and AZ c still reconstruct every object.',
    catchAtScale:
      'Two traps catch teams off guard: (1) Striping RS(10,4) (14 fragments, 1.4×) across 3 AZs forces a 5/5/4 split—losing a 5-fragment AZ loses 5 > m = 4 fragments, making two-thirds of objects unreadable; (2) Rebuilding one dead 20 TB drive requires reading k × 20 TB = 200 TB across surviving hosts, and degraded reads must fetch k chunks cross-AZ and run parity math.',
  },
  {
    id: 'tiered-caching-origin-shield',
    category: 'CDN Tiering & Purges',
    title: 'Tiered caching & Origin Shield offload',
    summary: 'One central cache near origin collapses independent edge misses; offload multiplies as (1 − H_edge)(1 − H_shield).',
    definition:
      'An Origin Shield is a dedicated mid-tier CDN cache placed in the region closest to your origin. Rather than letting 30–100 global Edge PoPs each fetch the same missed file from origin, every edge routes its misses through the shield first.',
    howItWorks:
      'Suppose a catalog gets 100,000 req/s across 30 Edge PoPs with a 73% edge hit ratio (27,000 misses/s). Without a shield, all 27,000 req/s hit origin—and a long-tail file requested once per hour in every PoP causes 30 origin fetches. With a shield achieving 76% hit ratio on those merged misses, origin receives (1 − 0.73) × (1 − 0.76) = 6.5% of traffic (6,500 req/s), turning 30 fetches into 1.',
    catchAtScale:
      'Without a shield, adding more Edge PoPs lowers user latency but increases origin load because each new PoP maintains its own cold cache. A shield adds one extra network hop on a cache miss and a small per-request fee, so placing the shield far from origin hurts miss TTFB.',
  },
  {
    id: 'purge-blast-radius-immutable-urls',
    category: 'CDN Tiering & Purges',
    title: 'Purge blast radius & content-hashed immutable URLs',
    summary: 'Never purge static deploys with /*; version filenames by content hash and use tag-based soft purges for mutable pages.',
    definition:
      'Purging forces edge caches to drop or revalidate stored objects before their TTL expires. Purge blast radius is the sudden refill storm that hits your origin when thousands of cached objects become cold across every PoP simultaneously.',
    howItWorks:
      'For static JS/CSS/images, embed a build hash in the filename (/assets/app.a9f3.js) and serve Cache-Control: public, max-age=31536000, immutable. Deploys upload app.b4e1.js and update HTML—zero purges, and old pages keep working cleanly. For mutable documents (like a product price page), attach a Cache-Tag (e.g., sku-42) and run a soft purge: edges keep serving the stale copy to users while sending one cheap conditional GET (If-None-Match → 304) upstream.',
    catchAtScale:
      'Submitting a hard /* wildcard purge on deploy wipes every image and download across every PoP at once. Even though CloudFront bills /* as a single cheap path, without a shield and request collapsing every hot object sends 1 + λ·L concurrent fetches (M03’s herd formula) into origin—melting app servers or tripping S3 503 Slow Down for minutes.',
  },
  {
    id: 'cache-key-normalization',
    category: 'CDN Tiering & Purges',
    title: 'Cache-key normalization (signed URLs vs. signed cookies)',
    summary: 'Authorize per user at the edge, but strip signatures and tracking params from the cache key so bytes are shared.',
    definition:
      'A cache key is the normalized identifier a CDN hashes to look up cached responses (usually host + path + selected query params/headers). If user-specific tokens leak into that key, every user gets a private miss instead of sharing one cached object.',
    howItWorks:
      'A private paid download like /files/ebook.pdf?Expires=1733500&Signature=x9f2 looks unique for every buyer. You have two clean fixes: (1) Validate the signature at the edge, then strip Expires and Signature before computing the cache key (/files/ebook.pdf); or (2) Issue signed cookies authorizing the /files/* prefix so the URL stays identical across buyers while sending Cache-Control: private to browsers.',
    catchAtScale:
      'Leaving utm_source, session IDs, or Vary: Cookie in the cache key collapses hit ratio toward 0%. Worse than paying full origin egress, those single-use entries churn through edge RAM and evict your hot public catalog.',
  },
  {
    id: 'geodns-vs-anycast-gray-failure',
    category: 'Edge Routing',
    title: 'GeoDNS failover vs. Anycast BGP & gray-failure PoPs',
    summary: 'GeoDNS waits on resolver TTLs; Anycast shifts in seconds via BGP—but both fail silently on gray-failure PoPs without data-path checks.',
    definition:
      'GeoDNS returns different regional PoP IPs depending on where a user’s DNS resolver sits. Anycast advertises the exact same IP prefix from every PoP globally so internet BGP routers steer each packet to a topologically nearby PoP.',
    howItWorks:
      'If Edge EU goes completely offline, Anycast stops announcing EU’s BGP route and internet routers reconverge EU users onto NA in ~20 seconds (resetting in-flight TCP connections). Under GeoDNS, health checks take ~30 s to notice, then recursive DNS resolvers keep handing out the dead EU IP until their cached TTL expires—a 3,600 s TTL strands users for 30 minutes on average, and ~2% of resolvers ignore TTLs even longer.',
    catchAtScale:
      'Anycast optimizes BGP AS-path length rather than real-world latency, sending ~20% of clients to a suboptimal PoP. Even trickier is a gray failure: Edge EU stays up and announced in BGP/DNS (so traffic keeps arriving), but loses its link to the shield/origin. Cache hits succeed while every miss returns 5xx unless health checks verify upstream reachability and stale-if-error rescues expired cached copies.',
  },
];

export const naive = [
  {
    claim: '“The CDN caches it.”',
    why: 'A CDN only serves a cache hit when two requests hash to the exact same cache key. Leaving per-request signed URL params (?Expires=…&Signature=…), user tokens, marketing utm_* params, or Vary: Cookie in the key makes every request unique—dropping hit ratio to ~0% and turning your CDN into an expensive pass-through proxy.',
  },
  {
    claim: '“Purge everything on deploy.”',
    why: 'A hard /* purge wipes every edge PoP and the shield simultaneously, including unchanged product images and downloads. Within seconds, origin absorbs steady misses plus a refill fetch for every cached (PoP, object) pair; without request collapsing, each hot key triggers 1 + λ·L concurrent fetches (M03’s herd formula at CDN scale). CloudFront even makes this trap look free: a wildcard counts as 1 invalidation path out of 1,000 free/month (verified Dec 2026).',
  },
  {
    claim: '“More PoPs = better hit ratio.”',
    why: 'Adding PoPs puts caches physically closer to users (lower RTT), but each PoP manages its own separate cache and pays its own misses. Without an Origin Shield to merge those misses, long-tail origin load rises linearly with PoP count—and splitting traffic across more PoPs lowers per-PoP request rates so short TTLs expire objects before their next hit.',
  },
  {
    claim: '“DNS failover takes TTL seconds.”',
    why: 'Actual GeoDNS failover takes health-check detection time plus the remaining resolver cache TTL—and a stubborn fraction of corporate/ISP resolvers and clients ignore TTLs and hold old IPs even longer. A 1-hour TTL on a CDN hostname means a dead regional edge keeps attracting users for up to an hour (SRE book Ch 19: resolver indirection limits your control).',
  },
  {
    claim: '“Anycast is always nearest.”',
    why: 'Anycast relies on BGP routing, which minimizes autonomous-system (AS) hops rather than millisecond latency: roughly 20% of Bing CDN clients landed on a suboptimal front-end (verified Dec 2026). BGP route shifts also tear down in-flight TCP connections when packets suddenly land on a different PoP with no socket state. Worse, a PoP suffering a gray failure (reachable from users, cut off from origin) keeps pulling traffic until it explicitly withdraws its BGP route.',
  },
  {
    claim: '“Erasure coding is just cheaper replication.”',
    why: 'RS(10,4) shrinks raw storage from 3× down to 1.4×, but it introduces three operational costs: (a) rebuilding a single lost 20 TB drive requires reading k = 10 surviving chunks across the network (≈ 200 TB of repair reads instead of 20 TB), (b) degraded reads must pull k chunks from other hosts and run parity math, and (c) placing 14 fragments across 3 AZs creates a 5/5/4 split—losing a 5-fragment AZ breaks 5 > m = 4 and makes objects unreadable until the AZ returns.',
  },
  {
    claim: '“One bucket, one prefix.”',
    why: 'Writing every upload under a date path like uploads/2026-12-03/… funnels all traffic into one freshly created key prefix every midnight. S3 scales partitioned prefixes gradually rather than instantaneously and returns 503 Slow Down while splitting (verified Dec 2026). Spread writes with a leading hash; general hot-partition skew math lives in M01.',
  },
  {
    claim: '“Egress is cheap.”',
    why: 'Origin-to-CDN transfer is free or heavily discounted only when your object store and CDN live on the same cloud (unverified per provider). Serving an on-prem origin or crossing clouds incurs per-GB internet egress on every cache miss—making an Origin Shield a direct cost-control layer, not just a load reducer.',
  },
];

export const tradeoffs = [
  {
    title: 'TTL + versioning vs purge',
    mid: '“Set a TTL and purge when content changes.”',
    signal:
      'Give immutable static assets content-hashed filenames (app.a9f3.js) and Cache-Control: max-age=31536000, immutable so deploys never touch the purge API. For mutable pages, combine short TTLs with tag-based soft purge: edges keep serving stale copies to users while sending lightweight conditional GETs (304) to origin. Treat a global hard /* purge like an emergency incident tool whose blast radius (60 s refill fetches and peak QPS vs. origin cap) you calculate beforehand.',
  },
  {
    title: 'Shield (and where) vs latency and cost',
    mid: '“The CDN reduces origin load.”',
    signal:
      'An Origin Shield collapses independent per-PoP long-tail misses so origin share becomes (1 − H_edge) × (1 − H_shield), trading one extra network hop on misses and a small per-request fee (CloudFront bills Origin Shield requests incrementally while bypassing it for same-Region requests; verified Dec 2026). Place the shield in the region closest to origin; Cloudflare automates this with an hourly contest on 24 h median TCP handshake latency and falls back to generic topology for anycast origins (verified Dec 2026).',
  },
  {
    title: 'EC geometry vs failure domains vs repair',
    mid: '“S3 has eleven nines.”',
    signal:
      'Design k, m, and failure-domain placement together: keep fragments per AZ ≤ m so a full AZ outage leaves at least k readable chunks. Budget cluster repair bandwidth because rebuilding one failed disk reads k× its capacity. Keep hot or small objects 3× replicated (fast reads, no parity decode) and tier warm data into wide erasure coding (Facebook f4 cut effective replication from 3.6× to 2.8× or 2.1× across 65+ PB; verified Dec 2026), packing tiny files into large extents before coding.',
  },
];

export const alsoInBrief = [
  {
    term: 'Multipart upload',
    text: 'Splits large blobs into parallel chunks so a dropped network socket retries one 10 MB part instead of restarting a 5 GB upload. Always attach a bucket lifecycle rule to abort stale incomplete uploads or those orphan parts sit on your bill forever (unverified billing detail).',
  },
  {
    term: 'Signed URLs vs signed cookies',
    text: 'Both authorize private downloads at the edge; prefer signed cookies (or strip signature/expiry query params from the cache key after edge verification) so every authorized buyer hits the same cached object.',
  },
  {
    term: 'Listing',
    text: 'LIST scans the metadata index sequentially rather than running a relational query—always paginate it and keep rich filtering/search metadata in an actual database.',
  },
  {
    term: 'Consistency',
    text: 'Amazon S3 has provided strong read-after-write consistency for object puts/overwrites since Dec 2020 (unverified, from memory). However, the CDN sitting in front of S3 is still eventually consistent: cached older versions keep serving until TTL expiry or purge.',
  },
];

// ===========================================================================
// §3 Matrix

export const criteria: TradeoffCriterion[] = [
  { key: 'tier', label: 'Tiering / redundancy', description: 'Mid-tier/shield for CDNs; redundancy scheme for object stores' },
  { key: 'purge', label: 'Purge / consistency', description: 'How content is invalidated, how fast, how it is billed; or the store’s read-after-write model' },
  { key: 'routing', label: 'Routing / request ceiling', description: 'How users reach a PoP; or per-prefix/partition request limits' },
  { key: 'egress', label: 'Egress & pricing quirk', description: 'The line that surprises the bill' },
  { key: 'gotcha', label: 'Gotcha', description: 'The failure teams hit in production' },
  { key: 'ops', label: 'Safe by default', kind: 'rating', description: '5 = hard to get wrong' },
];

export const options: TradeoffOption[] = [
  {
    id: 'cloudfront',
    name: 'CloudFront + Origin Shield',
    provider: 'aws',
    category: 'CDN / edge',
    values: {
      tier: 'Edge → regional edge cache → optional Origin Shield in one Region; same-Region requests bypass the shield (verified)',
      purge: 'Invalidation paths: 1,000/month free across the account, wildcard or tag = one path (verified)',
      routing: 'DNS-based edge selection (unverified)',
      egress: 'Origin Shield billed per request as incremental layer; GET/HEAD with TTL < 3,600 s counted as dynamic (verified)',
      gotcha: 'Cheap /* invalidations invite purge-on-deploy',
      ops: 4,
    },
    notes: (
      <>
        CloudFront automatically places Regional Edge Caches between edges and origin; turning on Origin Shield adds one
        centralized layer in a single AWS Region (pick the Region with the lowest RTT to your origin; 14 Regions support it
        with a mapping table for the rest). It collapses concurrent misses “with as few as one request going to your origin”
        and fails over to a secondary shield on errors <em>(all verified Dec 2026, CloudFront docs)</em>. Billing quirk:
        dynamic requests always pay the incremental shield fee, whereas cacheable requests are only charged when routed from a
        regional edge cache in a different Region <em>(verified)</em>. Invalidation gives 1,000 free paths/month per account—and
        because wildcards like <code>/images/*</code> or <code>/*</code> (and tag invalidations) each count as one path{' '}
        <em>(verified)</em>, teams often abuse <code>/*</code> on deploy instead of using content-hashed filenames.
      </>
    ),
  },
  {
    id: 'front-door',
    name: 'Azure Front Door (Standard/Premium)',
    provider: 'azure',
    category: 'CDN / edge',
    values: {
      tier: 'Edge PoPs; no separate shield product (unverified)',
      purge: 'Purge by path/wildcard; propagation in minutes (unverified)',
      routing: 'Anycast to PoPs (unverified)',
      egress: 'Per-GB and per-request; origin egress from Azure billed separately (unverified)',
      gotcha: 'Caching behaviour tied to rules engine and query-string mode',
      ops: 3,
    },
    notes: (
      <>
        Standard/Premium is Azure’s current unified edge/CDN tier while classic Azure CDN SKUs retire{' '}
        <em>(unverified dates)</em>. Purging works by path or wildcard, but global propagation takes minutes rather than
        seconds <em>(unverified)</em>. Pay close attention to the rules engine’s query-string caching mode: leaving it on
        “Include all query strings” causes signed URLs or marketing parameters to shatter your cache hit ratio.
      </>
    ),
  },
  {
    id: 'cloud-cdn',
    name: 'Cloud CDN / Media CDN',
    provider: 'gcp',
    category: 'CDN / edge',
    values: {
      tier: 'Google edge + optional origin shielding in Media CDN (unverified)',
      purge: '500 invalidation requests/min/project, ~10 s to take effect; cache tags: ≤ 10 per request, ≤ 50 per object (verified)',
      routing: 'Single anycast IP via the global external Application Load Balancer (unverified)',
      egress: 'Cache fill and egress billed per GB by region (unverified)',
      gotcha: 'A few caches can lag the reported invalidation completion (verified)',
      ops: 4,
    },
    notes: (
      <>
        Invalidation allows up to 500 requests/min per project and typically “takes effect in about 10 seconds”, though a
        handful of edge caches may temporarily lag behind the reported completion status before self-correcting. Tag-based
        purging uses the <code>Cache-Tag</code> response header (up to 10 tags per purge request, 50 tags per object, 120 bytes
        per tag) <em>(verified Dec 2026)</em>. Media CDN is the companion product tuned for large-object and video workloads
        (covered in M12).
      </>
    ),
  },
  {
    id: 'cloudflare-cdn',
    name: 'Cloudflare (Tiered Cache, Smart Topology)',
    provider: 'oss',
    category: 'CDN / edge',
    values: {
      tier: 'Upper tier chosen per origin by hourly contest on 24 h median latency; second-best kept as fallback; generic topology for anycast origins (verified)',
      purge: 'Purge by URL, tag, prefix, everything (unverified plan limits)',
      routing: 'Anycast for every PoP (unverified detail)',
      egress: 'No per-GB egress on most plans (unverified)',
      gotcha: 'Smart Topology cannot measure an anycast origin',
      ops: 4,
    },
    notes: (
      <>
        Instead of making you manually pick a static shield region, Smart Topology measures TCP handshake latency from each
        Cloudflare data center to your origin, runs an hourly competition on 24-hour median RTT across large PoPs to crown the
        upper-tier cache, keeps the runner-up ready for failover, and falls back to generic topology if the origin itself uses
        anycast (making per-PoP probes meaningless) <em>(verified, Cloudflare 2021 post)</em>. Regional Tiered Cache adds an
        intermediate regional tier <em>(unverified detail)</em>.
      </>
    ),
  },
  {
    id: 'fastly',
    name: 'Fastly (Instant Purge, shielding)',
    provider: 'oss',
    category: 'CDN / edge',
    values: {
      tier: 'Customer-selected shield POP per origin (unverified)',
      purge: 'Purges broadcast to all POPs (Bimodal-Multicast-derived), ~60k purges/s; p95 stayed within ~10 s during a POP partition (verified)',
      routing: 'Anycast plus DNS (unverified)',
      egress: 'Per-GB and per-request (unverified)',
      gotcha: 'Surrogate-key batches used to expand into single purges (fixed later) (verified)',
      ops: 4,
    },
    notes: (
      <>
        Fastly’s Powderhorn purge system avoids a central bottleneck by broadcasting purges peer-to-peer over UDP and using
        gossip (Bimodal Multicast) to heal dropped packets—even during a firewall partition that raised p95 purge latency by
        100×, purges still completed across the fleet within ~10 s <em>(verified, 2014)</em>. By 2025 it scaled to ~60k
        purges/s (up from 2–3k/s in 2018), routes every purge to at least two healthy nodes per POP, and redesigned
        surrogate-key batching so tagged purges no longer fan out into individual URL purges <em>(verified, 2025)</em>.
      </>
    ),
  },
  {
    id: 'varnish-ats',
    name: 'Varnish / Apache Traffic Server (self-hosted)',
    provider: 'oss',
    category: 'CDN / edge',
    values: {
      tier: 'You build the hierarchy (parent caches, consistent-hash to shield)',
      purge: 'Bans/purges per node; you build fan-out',
      routing: 'Your GeoDNS or BGP',
      egress: 'Your transit bill',
      gotcha: 'Request collapsing and stale-if-error must be configured explicitly',
      ops: 2,
    },
    notes: (
      <>
        Maximum flexibility, zero guardrails out of the box: you must explicitly wire up request coalescing (Varnish’s
        waiting list to stop concurrent miss herds), grace mode (enabling stale-while-revalidate and stale-if-error), and
        consistent-hash parent selection to assemble your own shield tier <em>(unverified feature names)</em>.
      </>
    ),
  },
  {
    id: 's3',
    name: 'Amazon S3',
    provider: 'aws',
    category: 'Object store',
    values: {
      tier: 'Erasure coding across many drives, k of k+m shards to read (verified, Warfield 2023); ≥ 3 AZs for Standard (unverified)',
      purge: 'Strong read-after-write for objects since 2020 (unverified)',
      routing: '≥ 3,500 PUT/COPY/POST/DELETE and 11,000 GET/HEAD per s per partitioned prefix; 503 Slow Down while scaling (verified)',
      egress: 'Internet egress per GB; origin fetch to CloudFront free (unverified)',
      gotcha: 'New hot prefix gets 503s until S3 partitions it',
      ops: 4,
    },
    notes: (
      <>
        Each partitioned key prefix supports “at least 3,500 PUT/COPY/POST/DELETE or 11,000 GET/HEAD requests per second”,
        and S3 splits hot prefixes “gradually and not instantaneous”, returning <code>503 Slow Down</code> during ramp-up.
        Slashes are not special delimiters—hashing leading characters spreads load evenly. Expect ~100–200 ms first-byte
        latency on small objects <em>(verified Dec 2026)</em>. Internally, S3 erasure-codes blobs into k data + m parity
        shards (readable from any k) spread across huge drive fleets to smooth IOPS “heat” across millions of spinning disks{' '}
        <em>(verified, Warfield 2023)</em>. Always set a lifecycle rule to abort incomplete multipart uploads so orphan parts
        stop accruing storage charges <em>(unverified)</em>.
      </>
    ),
  },
  {
    id: 'azure-blob',
    name: 'Azure Blob Storage',
    provider: 'azure',
    category: 'Object store',
    values: {
      tier: 'LRS/ZRS/GRS/GZRS choose copies and zones (unverified)',
      purge: 'Strong consistency within the primary region (unverified)',
      routing: 'Per-account and per-blob throughput targets (unverified)',
      egress: 'Read-access to secondary (RA-GRS) is eventually consistent (unverified)',
      gotcha: 'LRS default keeps all copies in one datacenter (unverified)',
      ops: 3,
    },
    notes: (
      <>
        Durability scope is configured per storage account: LRS keeps all copies inside a single datacenter (vulnerable to an
        AZ/facility outage), ZRS spreads synchronously across three availability zones, and GRS/GZRS replicates asynchronously
        to a paired secondary region <em>(unverified)</em>. Reading from the secondary region via RA-GRS can lag behind recent
        primary writes.
      </>
    ),
  },
  {
    id: 'gcs',
    name: 'Cloud Storage',
    provider: 'gcp',
    category: 'Object store',
    values: {
      tier: 'Regional / dual-region / multi-region location types (unverified)',
      purge: 'Strongly consistent object reads and listings (unverified)',
      routing: 'Request rate ramps per key range; sequential names slow ramp-up (unverified)',
      egress: 'Turbo replication for dual-region RPO is an extra (unverified)',
      gotcha: 'Sequential object names concentrate load during ramp',
      ops: 4,
    },
    notes: (
      <>
        Bucket location type controls single-region vs. dual-region vs. multi-region placement; both object reads and metadata
        listings are strongly consistent <em>(unverified)</em>. Like S3, GCS auto-shards key ranges as traffic climbs, so
        monotonically increasing or timestamp-leading filenames bunch writes into one hot range and slow ramp-up{' '}
        <em>(unverified)</em>.
      </>
    ),
  },
  {
    id: 'ceph-minio',
    name: 'Ceph RGW / MinIO (self-hosted)',
    provider: 'oss',
    category: 'Object store',
    values: {
      tier: 'You choose k+m and failure domain (host/rack/AZ) per pool (unverified detail)',
      purge: 'Strong per object',
      routing: 'Your hardware; bucket index sharding (Ceph) is a classic limit (unverified)',
      egress: 'Your network; cross-AZ repair traffic is yours',
      gotcha: 'Fragments-per-failure-domain > m makes an AZ loss an outage',
      ops: 2,
    },
    notes: (
      <>
        You directly configure erasure-coding profiles—choosing <code>k</code>, <code>m</code>, and{' '}
        <code>crush-failure-domain</code> in Ceph or erasure sets across drives/nodes in MinIO <em>(unverified)</em>. If you
        stripe more than <code>m</code> fragments into one AZ (the exact RS(10,4)-over-3-AZs trap), a zone outage takes data
        offline. You must also throttle background disk repair so rebuild reads do not saturate live client reads.
      </>
    ),
  },
  {
    id: 'r2',
    name: 'Cloudflare R2',
    provider: 'oss',
    category: 'Object store',
    values: {
      tier: 'Managed; durability details not public (unverified)',
      purge: 'Strong (unverified)',
      routing: 'Per-bucket limits (unverified)',
      egress: 'Zero egress fees (unverified)',
      gotcha: 'Class A/B operation pricing replaces egress; check request-heavy workloads',
      ops: 4,
    },
    notes: (
      <>
        S3-compatible object storage with $0 internet egress fees, billed instead by stored GB and Class A (writes/lists) /
        Class B (reads) operation counts <em>(unverified)</em>. Removing origin-egress charges flips shield economics: you add
        a shield for latency and origin-QPS protection rather than to escape a $0.09/GB cloud transfer tax.
      </>
    ),
  },
];

export const matrixFootnote =
  'Indicative; verify against current vendor docs. “Verified Dec 2026” means read from vendor documentation or a cited reading on the build date; (unverified) cells need a check before shipping. Cloudflare, Fastly and R2 are listed under “oss” as “outside AWS/Azure/GCP”, not because they are open source.';

// ===========================================================================
// §4 AI angle

export interface AiRow {
  concept: string;
  text: string;
}

export const aiRows: AiRow[] = [
  {
    concept: 'Model weights are a CDN problem at autoscale',
    text: 'When hundreds of GPU pods boot simultaneously, each pulls tens to hundreds of GB of safetensors weights from the same bucket prefix—acting exactly like a global purge-all refill storm against origin. Mitigate it with a regional cache/shield (node-local NVMe or in-cluster P2P), parallel ranged GETs, hashed key prefixes, and pre-warming before traffic shifts; S3’s 11k GET/s per-prefix ceiling (verified) applies directly to weight shard files.',
  },
  {
    concept: 'Training data: the small-file tax',
    text: 'Reading millions of tiny 50 KB training samples directly from S3 forces millions of metadata lookups at ~100–200 ms first-byte latency (verified, S3 docs), starving GPUs on IOPS instead of network bandwidth. Pack samples into large sequential shards (tar, Parquet, or WebDataset)—the exact same reason object stores pack small blobs into large extents before erasure coding.',
  },
  {
    concept: 'Checkpoints are multipart uploads under a deadline',
    text: 'A 1 TB distributed training checkpoint flushed by hundreds of GPU ranks is a high-concurrency multipart upload. Always attach lifecycle rules to abort failed uploads, and remember that erasure-coding write amplification ((k + m)/k) plus cross-AZ placement directly determines how much network bandwidth and storage cost each checkpoint consumes.',
  },
  {
    concept: 'Vector index snapshots and object-storage-native databases',
    text: 'Modern lakehouses and object-backed vector stores keep authoritative data in S3 while caching hot blocks in local RAM/NVMe. Their performance follows the exact same tiered waterfall (local hit → shared shield hit → object-store fetch), meaning cold-query p95 latency is bounded by S3’s origin-fetch class.',
  },
  {
    concept: 'Response caching needs a cache key',
    text: 'Caching generated images, TTS audio, or deterministic LLM completions at the CDN only works when the cache key is normalized to (model, prompt hash, parameters). Never leave per-user auth tokens in the URL, and strip signatures from signed artifact URLs before cache lookup.',
  },
  {
    concept: 'Inference routing reuses edge routing',
    text: 'Steering global inference traffic to the nearest GPU region uses the same Anycast vs. GeoDNS trade-offs—BGP withdrawal takes seconds while DNS waits on resolver TTLs—plus strict N+1 neighbor capacity planning because GPU pools cannot autoscale instantaneously when a region goes dark.',
  },
  {
    concept: 'Egress dominates serving generated media',
    text: 'Products serving AI-generated images, audio, and video live or die on per-GB delivery margins. Whether your object store sits on the same cloud as the CDN ($0 origin transfer) or across clouds ($0.09/GB) plus your Origin Shield hit ratio directly determines unit economics.',
  },
];

// ===========================================================================
// §5 RFC

export const doc: DesignDoc = {
  title: 'RFC-611: Media Delivery v2 for Storefronts and Private Downloads',
  author: 'Priya Raman, Storefront Platform',
  status: 'In review',
  date: '2026-12-03',
  reviewers: ['Storage Infrastructure', 'Edge Platform', 'Security'],
  sections: [
    {
      heading: 'Context',
      blocks: [
        {
          type: 'p',
          content: [
            'Merchants upload product images and paid digital downloads, about 40 TB a month and growing. ',
            'Images are public; downloads are private and must only be served to buyers. ',
            'Today both are served from app servers in us-east, and EU and APAC page loads are slow.',
          ],
        },
      ],
    },
    {
      heading: 'Storage',
      blocks: [
        {
          type: 'p',
          content: [
            'We will move blobs to our self-hosted object store to cut storage cost by half. ',
            {
              text: 'Each object is erasure-coded as RS(10,4) and its 14 fragments are spread across our three availability zones, so we keep running through the loss of a full zone. ',
              flawId: 'ec-stripe-az-placement',
            },
            'Metadata stays in the existing Postgres cluster, keyed by merchant and object id.',
          ],
        },
      ],
    },
    {
      heading: 'Delivery',
      blocks: [
        {
          type: 'p',
          content: [
            'A CDN in front of the object store serves both images and downloads from edge locations near users. ',
            {
              text: 'Downloads use signed URLs valid for five minutes, and the CDN caches on the full URL so each signed link is cached independently. ',
              flawId: 'signed-url-cache-key',
            },
            'Images are resized at the origin on first request and cached at the edge for a day.',
          ],
        },
      ],
    },
    {
      heading: 'Releases',
      blocks: [
        {
          type: 'p',
          content: [
            'Storefront CSS and JavaScript ship from the same CDN with stable file names. ',
            {
              text: 'Every deploy finishes by invalidating /* so that no customer ever sees stale assets, which costs us a single invalidation path. ',
              flawId: 'purge-all-on-deploy',
            },
            'Deploys run about twelve times a day during business hours.',
          ],
        },
      ],
    },
    {
      heading: 'Availability',
      blocks: [
        {
          type: 'p',
          content: [
            'The CDN hostname resolves through our GeoDNS provider to the regional edge for each user. ',
            {
              text: 'To keep DNS query costs low we set a one-hour TTL on that record, and health checks remove an unhealthy edge from answers. ',
              flawId: 'geodns-long-ttl-failover',
            },
            'We will review hit ratio and origin load weekly after launch.',
          ],
        },
      ],
    },
  ],
};

export const flaws: DesignFlaw[] = [
  {
    id: 'ec-stripe-az-placement',
    title: 'RS(10,4) spread over three AZs does not survive an AZ',
    severity: 'critical',
    category: 'Durability / failure domains',
    comment: (
      <>
        Spreading 14 total fragments across 3 availability zones forces a <code>5 / 5 / 4</code> split. Reed–Solomon{' '}
        <code>RS(10,4)</code> needs any <code>k = 10</code> fragments to read an object, meaning it can lose at most{' '}
        <code>m = 4</code> fragments. When an AZ holding 5 fragments goes offline, only 9 survive—below <code>k = 10</code>.
        For two-thirds of all stripes, losing AZ a or AZ b makes objects completely unreadable until the zone returns, and a
        permanent zone loss destroys them. “Spread across zones” does not guarantee zone survival; the hard rule is{' '}
        <strong>fragments per failure domain ≤ m</strong>.
      </>
    ),
    fix: (
      <>
        Choose erasure-coding geometry and AZ placement together: <code>RS(6,3)</code> laid out as <code>3 / 3 / 3</code>{' '}
        (<code>1.5×</code> raw space) survives losing 1 full AZ with zero spare parity left; wider parity like{' '}
        <code>RS(12,6)</code> (<code>6 / 6 / 6</code>, <code>1.5×</code>) or <code>RS(9,6)</code> adds extra headroom against
        a concurrent disk failure. Alternatively, keep hot/small objects 3× replicated and move warm data to wide EC with
        cross-zone XOR (Facebook f4 reached <code>2.1×</code> across datacenters). Also budget repair bandwidth: rebuilding
        one dead 20 TB drive under <code>RS(10,4)</code> reads <code>k × 20 TB ≈ 200 TB</code> across surviving hosts.
      </>
    ),
  },
  {
    id: 'signed-url-cache-key',
    title: 'The cache key includes the signature and expiry',
    severity: 'major',
    category: 'Cache key',
    comment: (
      <>
        A 5-minute signed URL appends unique <code>Expires</code> and <code>Signature</code> query parameters for every buyer
        and every page refresh. Telling the CDN to cache “on the full URL” means no two buyers ever share a cache key: hit
        ratio drops to ~0%, every download streams directly from us-east (keeping EU and APAC slow and racking up origin
        egress), and single-use download files flood edge caches and evict hot product images.
      </>
    ),
    fix: (
      <>
        Separate authorization from caching: validate the signature at the CDN edge first, then strip <code>Expires</code>,{' '}
        <code>Signature</code>, and auth tokens from the cache key (or switch to signed cookies / a signed path policy over{' '}
        <code>/downloads/*</code> so URLs stay clean). Send <code>Cache-Control: private</code> to end-user browsers while
        letting the CDN share the normalized object across authorized buyers, and monitor hit ratio separately per content
        class.
      </>
    ),
  },
  {
    id: 'purge-all-on-deploy',
    title: '/* invalidation after every deploy',
    severity: 'major',
    category: 'Purge blast radius',
    comment: (
      <>
        Running a wildcard <code>/*</code> purge 12 times a day just to refresh CSS and JS wipes every cached product image
        and digital download across every global PoP at the same instant. All subsequent requests slam origin simultaneously—
        triggering expensive on-the-fly image resizing for every popular thumbnail and degrading storefront latency for
        minutes while edges re-warm. Submitting one wildcard path looks cheap on the CDN invoice, but its blast radius is the
        entire distribution.
      </>
    ),
    fix: (
      <>
        Give static CSS/JS content-hashed filenames (e.g., <code>app.a9f3.js</code>) with{' '}
        <code>Cache-Control: public, max-age=31536000, immutable</code> so HTML simply points to new hashes and deploys need
        zero purges (while in-flight pages keep fetching the old hash cleanly). For truly mutable documents, purge narrowly
        by <code>Cache-Tag</code> or exact path using soft purge (serve stale while revalidating), and enable an Origin Shield
        plus request collapsing so any purge refills origin once per object instead of once per PoP.
      </>
    ),
  },
  {
    id: 'geodns-long-ttl-failover',
    title: 'One-hour DNS TTL on the CDN hostname',
    severity: 'major',
    category: 'Edge routing',
    comment: (
      <>
        GeoDNS health checks only update answers for <em>new</em> DNS lookups; they cannot reach out and erase records
        already cached in ISP and corporate recursive resolvers. With a 3,600 s (1-hour) TTL, users routed to a dead regional
        edge stay stuck hitting it for 30 minutes on average (up to a full hour, plus longer for resolvers that ignore TTLs).
        Saving a tiny amount on DNS query fees turns a localized PoP outage into a half-hour regional incident.
      </>
    ),
    fix: (
      <>
        Lower the GeoDNS hostname TTL to 30–60 s—or better yet, use the CDN’s Anycast IP routing so an unhealthy edge
        withdraws its BGP route and shifts traffic in seconds. Make sure health checks probe end-to-end upstream reachability
        (not just PoP ping liveness) to catch gray failures, enable <code>stale-if-error</code>, and run scheduled edge-drain
        drills to verify real time-to-shift.
      </>
    ),
  },
];

// ===========================================================================
// §6 Drills

export const estimate: EstimationExercise = {
  id: 'mastery-11-object-storage-cdn-image-cdn-sizing',
  kind: 'estimate',
  difficulty: 'core',
  title: 'Size an image CDN',
  prompt:
    'An image CDN for a marketplace: peak 150,000 requests/s, average 60,000 requests/s, mean object 200 KB. Edge hit ratio is 92%; an origin shield catches 70% of edge misses. CDN delivery costs $0.02/GB. Use a 30-day month. Size the edge bandwidth, the origin request rate with and without the shield, and the monthly delivery bill.',
  givens: [
    'Peak 150k req/s · average 60k req/s · 200 KB/object.',
    'Edge hit 0.92 · shield hit 0.70 · $0.02/GB.',
    '30 days = 2,592,000 s · 1 GB = 10^6 KB.',
  ],
  inputs: [
    { id: 'edgeGbps', label: 'Peak edge egress', unit: 'Gbps', answer: 240, tolerance: 1.2, hint: 'req/s × 200 KB = bytes/s; ×8 for bits.' },
    { id: 'originNoShield', label: 'Peak origin requests/s without shield', unit: 'req/s', answer: 12_000, tolerance: 1.2, hint: 'Origin sees every edge miss.' },
    { id: 'originShield', label: 'Peak origin requests/s with shield', unit: 'req/s', answer: 3_600, tolerance: 1.2, hint: 'Origin share = (1 − edge hit) × (1 − shield hit).' },
    { id: 'monthlyPB', label: 'Delivered per month', unit: 'PB', answer: 31.1, tolerance: 1.2, hint: 'Average req/s × 200 KB × seconds per month.' },
    { id: 'monthlyCost', label: 'CDN delivery bill per month', unit: '$', answer: 622_000, tolerance: 1.25, hint: 'PB → GB × $0.02.' },
  ],
  solution: (
    <ol className="list-decimal space-y-2 pl-4">
      <li>
        Edge egress: <code>150,000 × 200 KB = 30,000,000 KB/s = 30 GB/s = 240 Gbps</code>.
      </li>
      <li>
        Without shield: <code>150,000 × (1 − 0.92) = 12,000 req/s</code> at origin (and <code>12,000 × 200 KB = 2.4 GB/s</code>{' '}
        of origin transfer).
      </li>
      <li>
        With shield: <code>12,000 × (1 − 0.70) = 3,600 req/s</code>. Offload goes from 92% to{' '}
        <code>1 − 0.08 × 0.30 = 97.6%</code>. If the origin is a single S3 prefix, 12,000 GET/s is above the 11,000 GET/s
        per-prefix figure <em>(verified)</em>; 3,600 is not.
      </li>
      <li>
        Monthly volume: <code>60,000 × 200 KB = 12 GB/s</code>; <code>12 × 2,592,000 = 31,104,000 GB ≈ 31.1 PB</code>.
      </li>
      <li>
        Bill: <code>31,104,000 GB × $0.02 ≈ $622,000/month</code>. Origin transfer without shield at a $0.09/GB cross-cloud
        rate would add <code>60,000 × 0.08 × 200 KB × 2,592,000 s × $0.09 ≈ $224,000</code>; the shield cuts it to ≈ $67,000.
      </li>
    </ol>
  ),
};

export const drills: DefendExercise[] = [
  {
    id: 'mastery-11-object-storage-cdn-deploy-without-purge',
    kind: 'defend',
    difficulty: 'core',
    title: 'Ship twelve deploys a day without melting origin.',
    prompt:
      'A storefront serves CSS/JS, product images and HTML through a CDN. Every deploy purges /* and origin CPU spikes for minutes afterwards. Redesign caching and invalidation so deploys are invisible to origin and customers never see mixed old/new assets.',
    minWords: 80,
    rubric: [
      {
        criterion: 'Versioned immutable assets',
        midLevel: '“Purge only CSS and JS.”',
        signal:
          'Publish static assets with content-hashed names (app.a9f3.js) and Cache-Control: max-age=31536000, immutable. New HTML references the new hashes while old filenames remain cached so users mid-page-load never get broken mixed versions.',
        redFlag: '“Lower all TTLs to 60 s.”',
      },
      {
        criterion: 'Mutable content strategy',
        signal:
          'Give HTML a short TTL or narrow Cache-Tag purge, and use soft purge / stale-while-revalidate at the CDN so users never block on origin while edges revalidate cheaply via conditional GETs (304 Not Modified).',
      },
      {
        criterion: 'Blast-radius math',
        signal:
          'Quantify the refill storm: without a shield, purge-all triggers one origin fetch per (PoP, object) pair; turning on Origin Shield + request collapsing reduces it to one fetch per object, which you compare directly against origin capacity.',
      },
      {
        criterion: 'Cache key hygiene',
        signal:
          'Normalize cache keys by stripping utm_* tracking params, normalizing Accept-Encoding, and avoiding Vary: Cookie so deploys and traffic spikes do not fragment edge RAM.',
      },
      {
        criterion: 'Verification',
        signal:
          'Track hit ratio by content class (static vs. images vs. HTML), origin req/s, and shield hit ratio on a deploy dashboard so regressions are caught immediately.',
      },
    ],
    modelAnswer:
      'Serve CSS/JS/images under content-hashed immutable filenames (max-age=31536000, immutable) so deploys upload new keys and never purge them—guaranteeing old HTML never loads mismatched new bundles. Put mutable HTML on a short TTL with tag-based soft purge (serving stale while doing cheap conditional 304 revalidations). Enable Origin Shield and request collapsing so any targeted purge refills origin once per object rather than once per PoP, normalize cache keys (strip tracking params, no Vary: Cookie), watch per-class hit ratio and origin req/s per deploy, and restrict /* hard purges to an incident runbook.',
  },
  {
    id: 'mastery-11-object-storage-cdn-edge-region-down',
    kind: 'defend',
    difficulty: 'staff',
    title: 'An edge region goes dark.',
    prompt:
      'Your CDN’s EU edge region fails during peak (35% of traffic). Some users recover in 20 seconds, some in 40 minutes, and the NA edge then runs hot. Explain why, and design routing and capacity so the next failure is a non-event.',
    minWords: 80,
    rubric: [
      {
        criterion: 'Routing mechanics',
        midLevel: '“Lower the TTL.”',
        signal:
          'Explain the two recovery speeds: Anycast shifts users in ~20 s via BGP route withdrawal (resetting active TCP sockets), whereas GeoDNS waits for health-check detection + cached resolver TTL + stubborn resolvers that hold IPs past TTL—mixed fleets exhibit both.',
        redFlag: '“DNS failover is instant.”',
      },
      {
        criterion: 'Gray failure',
        signal:
          'Call out the silent trap: a PoP that stays announced in BGP/DNS while losing its link to origin keeps attracting EU users and failing every cache miss. Health checks must verify upstream data-path reachability and automatically withdraw routes, backed by stale-if-error.',
      },
      {
        criterion: 'Capacity',
        signal:
          'Explain why NA ran hot: NA absorbed EU’s 35% traffic share on top of its own peak. Size regional edges for N+1 regional failure and keep an Origin Shield warm so rerouted EU users do not trigger a cold-cache miss storm on NA.',
      },
      {
        criterion: 'Latency trade-off',
        signal:
          'Contrast Anycast’s ~20% suboptimal routing (BGP optimizes AS hops, not ms) against GeoDNS resolver mis-mapping; mention EDNS Client Subnet (ECS) and measurement-driven routing as mitigations (ECS: unverified detail).',
      },
      {
        criterion: 'Rehearsal',
        signal:
          'Run quarterly regional edge-drain drills and track actual time-to-shift and error-budget impact rather than assuming failover works.',
      },
    ],
    modelAnswer:
      'Users recovering in ~20 s were routed via Anycast (BGP route withdrawal), while the 40-minute tail came from GeoDNS recursive resolvers caching a long TTL (plus resolvers that over-hold expired records). NA ran hot because it had to absorb EU’s 35% share on top of its own peak. Fix it by standardizing on Anycast (or 30–60 s TTL behind anycast DNS), wiring data-path health checks that automatically withdraw BGP routes on upstream gray failures, enabling stale-if-error, provisioning N+1 regional edge capacity with a warm Origin Shield so rerouted traffic stays cached, and running quarterly region-drain drills.',
  },
  {
    id: 'mastery-11-object-storage-cdn-ec-vs-replication',
    kind: 'defend',
    difficulty: 'staff',
    title: 'Erasure coding or replication for 20 PB of media?',
    prompt:
      'You run a self-hosted object store for 20 PB of user media in three AZs, currently 3× replicated. Finance wants the raw footprint halved. Propose a scheme and placement, and say what gets worse.',
    minWords: 80,
    rubric: [
      {
        criterion: 'Geometry vs failure domain',
        signal:
          'Apply the hard rule fragments per AZ ≤ m: RS(6,3) placed 3/3/3 (1.5×, 30 PB raw) survives losing 1 full AZ with zero spare parity; wider parity (e.g., RS(9,6)) buys extra headroom at higher overhead. Explicitly reject RS(10,4) over 3 AZs (5/5/4 fails when a 5-fragment AZ dies).',
        redFlag: '“RS(10,4) everywhere, it’s 1.4×.”',
      },
      {
        criterion: 'Repair cost',
        signal:
          'Highlight the hidden network tax: rebuilding one failed disk reads k× the lost bytes across surviving nodes (increasing the exposure window to a second failure), requires throttled repair bandwidth so client p99 stays healthy, and incurs heavy cross-AZ bytes on permanent zone loss.',
      },
      {
        criterion: 'Hot vs warm tiering',
        signal:
          'Tier by temperature rather than converting everything blindly: keep recently uploaded hot blobs and small objects 3× replicated (low latency, zero parity decode), and transition colder media to erasure coding (like Facebook Haystack → f4 dropping 3.6× to 2.1×).',
      },
      {
        criterion: 'Small objects',
        signal:
          'Pack small media files into large immutable extents/volumes before erasure coding to avoid tiny-fragment IOPS and per-object metadata bloat.',
      },
      {
        criterion: 'Degraded reads and tail latency',
        signal:
          'Explain what worsens during an AZ outage: reads hitting missing data chunks must pull k surviving fragments across AZs and run parity reconstruction—requiring budgeted CPU and cross-AZ network headroom.',
      },
    ],
    modelAnswer:
      'Split by object temperature instead of blindly applying RS(10,4) everywhere. Keep hot recent uploads and tiny objects 3× replicated so reads stay fast without parity decode, and pack warm media into large extents using RS(6,3) placed 3/3/3 across the 3 AZs (or a locally repairable code to cut rebuild traffic)—shrinking 20 PB logical from 60 PB raw down to ~30–36 PB raw while still obeying fragments/AZ ≤ m. Explicitly call out what gets worse: rebuilding a failed drive reads k× as much data (extending the vulnerable window unless repair bandwidth is reserved), losing an AZ leaves zero spare parity under RS(6,3), and degraded reads add cross-AZ latency and parity CPU.',
  },
];

export const mcq: MultipleChoiceExercise = {
  id: 'mastery-11-object-storage-cdn-cache-key',
  kind: 'mcq',
  difficulty: 'warmup',
  title: 'Cache key for private downloads',
  prompt:
    'Private downloads are served through a CDN with 5-minute signed URLs and the hit ratio is ~0%. Which changes raise the hit ratio without making the files public?',
  options: [
    {
      id: 'exclude-sig',
      text: 'Exclude the signature and expiry query parameters from the cache key and validate the signature at the edge.',
      correct: true,
      explanation:
        'Correct: edge nodes check each buyer’s signature before serving, then look up the file under the normalized path key so all authorized buyers share one cached copy.',
    },
    {
      id: 'signed-cookies',
      text: 'Use signed cookies (or a signed policy over a path prefix) instead of per-URL signatures.',
      correct: true,
      explanation:
        'Correct: moving auth into a signed cookie keeps the URL identical for every buyer, so the CDN caches cleanly on the object path without exposing the file publicly.',
    },
    {
      id: 'ttl-7d',
      text: 'Raise the edge TTL from 1 day to 7 days.',
      explanation:
        'Wrong: because every 5-minute signed URL generates a brand-new cache key, nobody ever requests the same key twice—a 7-day TTL just keeps single-use garbage in cache longer.',
    },
    {
      id: 'shield',
      text: 'Add an origin shield.',
      explanation:
        'Wrong: an Origin Shield only merges misses that share the same cache key. Unique per-user URLs miss at the shield just like they miss at the edge.',
    },
    {
      id: 'purge',
      text: 'Purge the download path after each purchase.',
      explanation:
        'Wrong: purging evicts cached objects, reducing hit ratio even further without fixing why every URL is a distinct cache key.',
    },
  ],
};

// ===========================================================================
// §7 Readings

export interface Reading {
  title: string;
  source: string;
  url: string;
  extra?: { label: string; url: string };
  takeaway: string;
  note?: string;
}

export const READING_VERIFIED_ON = '2026-12';

export const readings: Reading[] = [
  {
    title: 'Building and operating a pretty big storage system called S3',
    source: 'Andy Warfield · All Things Distributed, 27 July 2023 (FAST ’23 keynote)',
    url: 'https://www.allthingsdistributed.com/2023/07/building-and-operating-a-pretty-big-storage-system.html',
    takeaway:
      'S3 erasure-codes objects into k data plus m parity shards readable from any k, and spreads each customer’s objects across a very large set of drives so one bursty workload can be served by “over a million individual disks” while each customer occupies a tiny fraction of any one disk. It works because hard drives have stayed at roughly 120 IOPS while capacity grew, so the system is designed around “heat” management: aggregating millions of independent workloads smooths demand, and redundancy lets reads go to less-loaded disks.',
  },
  {
    title: 'f4: Facebook’s Warm BLOB Storage System',
    source: 'Muralidhar et al. · OSDI 2014',
    url: 'https://www.usenix.org/conference/osdi14/technical-sessions/presentation/muralidhar',
    takeaway:
      'Facebook split BLOB storage by temperature: hot BLOBs stay on replicated Haystack, warm BLOBs move to f4, which uses Reed–Solomon within a datacenter and XOR across datacenters to cut the effective replication factor from 3.6 to 2.8 or 2.1 for over 65 PB while still tolerating disk, host, rack and datacenter failures. It worked because warm data has far lower request rates, so the extra reconstruction cost of erasure coding lands on traffic that can afford it.',
  },
  {
    title: 'Building a Fast and Reliable Purging System',
    source: 'Bruce Spang · Fastly, 26 Feb 2014',
    url: 'https://www.fastly.com/blog/building-fast-and-reliable-purging-system',
    extra: {
      label: 'Over a decade later: the evolution of Instant Purge (McMullen, Benoist · 27 May 2025)',
      url: 'https://www.fastly.com/blog/over-a-decade-later-evolution-of-instant-purge',
    },
    takeaway:
      'Fastly rejected a central purge queue as a single point of failure and broadcast purges peer-to-peer over UDP with gossip-based recovery (Bimodal Multicast); during a firewall partition p95 purge latency rose two orders of magnitude but purges still landed within ~10 s. A decade later the system handles ~60k purges/s, sends each purge to at least two nodes per POP, and had to fix surrogate-key batches that expanded into individual purges: purge is a distributed-systems problem with its own capacity plan.',
  },
  {
    title: 'Analyzing the Performance of an Anycast CDN',
    source: 'Calder, Flavel, Katz-Bassett, Mahajan, Padhye · IMC 2015 (Microsoft / USC)',
    url: 'https://www.microsoft.com/en-us/research/publication/analyzing-the-performance-of-an-anycast-cdn/',
    extra: {
      label: 'PDF (Duke course mirror)',
      url: 'https://courses.cs.duke.edu/fall19/compsci514/papers/anycast-imc15.pdf',
    },
    takeaway:
      'Using millions of client measurements from Bing’s CDN, the authors find anycast works well for most clients despite no central control, but directs roughly 20% of clients to a suboptimal front-end, and a simple history-based prediction scheme improves them. It shows the real trade: anycast avoids a complex DNS global traffic manager and fails over by BGP, at the cost of latency-blind mapping for a minority of users.',
    note: 'The PDF loaded at spec time but its text was not extractable; the figures above come from the publication page.',
  },
  {
    title: 'Tiered Cache Smart Topology',
    source: 'Cloudflare · 18 Feb 2021',
    url: 'https://blog.cloudflare.com/tiered-cache-smart-topology/',
    takeaway:
      'Instead of a fixed shield, each origin gets an upper-tier data centre chosen by probing origin latency (TCP handshake time) and holding an hourly contest on 24-hour median latency among large data centres, with the runner-up kept for maintenance fallback. It works because concentrating misses in one well-placed upper tier maximises hit ratio and minimises miss latency, and it explicitly falls back when the origin is itself anycast and probes are meaningless.',
  },
];

export const supplementaryReadings: Reading[] = [
  {
    title: 'Best practices design patterns: optimizing Amazon S3 performance',
    source: 'AWS docs',
    url: 'https://docs.aws.amazon.com/AmazonS3/latest/userguide/optimizing-performance.html',
    takeaway: 'Per-prefix 3,500 / 11,000 requests per second and 503 Slow Down while a prefix scales.',
  },
  {
    title: 'Use Amazon CloudFront Origin Shield',
    source: 'AWS docs',
    url: 'https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/origin-shield.html',
    takeaway: 'Where Origin Shield sits, which requests it bills, and secondary-shield failover.',
  },
  {
    title: 'Pay for file invalidation',
    source: 'AWS docs (CloudFront)',
    url: 'https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/PayingForInvalidation.html',
    takeaway: '1,000 free invalidation paths per month; a wildcard counts as one path.',
  },
  {
    title: 'Cache invalidation overview',
    source: 'Google Cloud CDN docs',
    url: 'https://docs.cloud.google.com/cdn/docs/cache-invalidation-overview',
    takeaway: '500 invalidations per minute per project, ~10 s to take effect, cache tags.',
  },
];

export const notCited =
  'Considered and not cited: LinkedIn “TCP over IP Anycast – Pipe dream or Reality?” (2015; the URL returned 404) · Netflix Open Connect and ISP-embedded caches (reserved for M12, not fetched) · Facebook Haystack (OSDI 2010; f4 cited instead).';
