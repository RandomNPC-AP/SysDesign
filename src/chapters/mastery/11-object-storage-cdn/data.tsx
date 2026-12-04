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
      'Metadata service (key → version → fragment locations) separate from the data plane. Redundancy is k+m erasure coding placed so no failure domain holds more than m fragments of a stripe; 3× replication only for small or very hot objects. Request rate scales per partitioned prefix, so key names are capacity planning.',
  },
  {
    layer: 'Tiered cache (CDN)',
    question: 'How many requests reach origin, and what happens on purge?',
    answer:
      'Edge PoPs miss independently; a shield merges those misses so each object is fetched once per TTL, not once per PoP. Cache keys are normalised (no signatures, no tracking params). Assets are versioned by content hash and never purged; mutable documents are purged by tag, softly (mark stale, revalidate).',
  },
  {
    layer: 'Routing (edge selection)',
    question: 'Which PoP does a user reach, and how fast do they move when it fails?',
    answer:
      'Anycast: BGP picks the PoP, failover is a route withdrawal (seconds), but ~20% of clients land on a suboptimal front-end (Bing CDN, verified Dec 2026). GeoDNS: per-resolver choice with health checks, but failover waits for resolver caches (TTL) and resolvers that over-hold. Many CDNs use anycast for DNS and either for HTTP.',
  },
];

export const hitRatioMath: string[] = [
  'Per cache, LRU under Zipf(α) has a characteristic time τ with Σ_i (1 − e^(−λ_i τ)) = cache size (Che approximation); object i hits with probability 1 − e^(−λ_i τ). A TTL caps it at λ_i T / (1 + λ_i T). When capacity binds, the hit ratio does not depend on the request rate: more PoPs do not lower the per-PoP hit ratio, but every PoP still pays its own compulsory misses.',
  'Edge misses add up across PoPs; the shield de-duplicates them. Without a shield, origin rate = Σ over PoPs of their misses. With one, origin sees only the shield’s misses over the merged miss stream: a long-tail object requested once an hour in each of 30 PoPs is one origin fetch instead of thirty.',
  'Offload is a product, not a sum: origin share = (1 − H_edge) × (1 − H_shield). 73% at the edge and 76% at the shield is ≈ 94% offload.',
];

export const lenses = [
  {
    lens: 'FAANG',
    text: 'Anycast plus a tiered cache (edge → shield → origin) turns millions of edge misses into one origin fetch per object. The dangerous events are a global purge and an edge PoP going dark; both are decided by what the tier above the edge absorbs and how fast routing moves users.',
  },
  {
    lens: 'Data / Infra',
    text: 'The object store is the lake’s foundation. Request limits are per partitioned prefix (S3: at least 3,500 writes / 11,000 reads per second, scaled gradually, 503 Slow Down meanwhile; verified Dec 2026), and the redundancy scheme (3× vs Reed–Solomon k+m) sets cost, repair traffic and whether an AZ loss is survivable.',
  },
  {
    lens: 'SaaS',
    text: 'S3 + CloudFront with signed URLs. Egress is usually the biggest line on the bill, and the two classic self-inflicted outages are a cache key that includes the signature and a /* purge on every deploy.',
  },
];

export const naive = [
  {
    claim: '“The CDN caches it.”',
    why: 'Only if the cache key matches. Signed URLs (?Expires=…&Signature=…), per-user tokens, utm_* parameters or Vary: Cookie make every request a unique key: hit ratio ≈ 0 and the CDN is an expensive proxy.',
  },
  {
    claim: '“Purge everything on deploy.”',
    why: 'A /* purge empties every edge and the shield at once. The origin sees the steady miss rate plus one fetch per (cache, object) pair within seconds, and without request collapsing each hot object brings 1 + λ·L concurrent fetches (M03’s herd formula at CDN scale). CloudFront even makes it cheap: a wildcard counts as one invalidation path, 1,000 paths/month free (verified Dec 2026).',
  },
  {
    claim: '“More PoPs = better hit ratio.”',
    why: 'More PoPs lower RTT, but each one misses on its own; without a shield, origin load from the long tail grows with PoP count (and with TTL-bound content the per-PoP request rate drops so the TTL bites harder).',
  },
  {
    claim: '“DNS failover takes TTL seconds.”',
    why: 'It takes health-check detection + resolver cache TTL, and some resolvers and clients hold answers longer. A 1-hour TTL on the CDN hostname means a dead PoP keeps receiving its region’s users for up to an hour (SRE book Ch 19: resolver indirection limits control).',
  },
  {
    claim: '“Anycast is always nearest.”',
    why: 'BGP optimises AS-path, not latency: ~20% of Bing clients reached a suboptimal front-end (verified Dec 2026). A route change also moves in-flight TCP connections to a PoP with no state for them (reset). A PoP that is up in BGP but broken behind (gray failure) keeps attracting traffic until it withdraws.',
  },
  {
    claim: '“Erasure coding is just cheaper replication.”',
    why: 'RS(10,4) costs 1.4× instead of 3×, but (a) rebuilding one lost fragment reads k fragments, so a 20 TB disk failure means ≈ 200 TB of repair reads, (b) a degraded read needs k fragments from other hosts, and (c) 14 fragments over 3 AZs puts 5 in two of them: losing one loses 5 > 4 fragments and the object is unreadable until the AZ returns.',
  },
  {
    claim: '“One bucket, one prefix.”',
    why: 'uploads/2026-12-03/… sends the whole write load to one new prefix every day; S3 scales partitioned prefixes gradually and returns 503 Slow Down while it does (verified Dec 2026). Prefix design is one line here; skew math is M01.',
  },
  {
    claim: '“Egress is cheap.”',
    why: 'Origin → CDN transfer is free or discounted only when both are on the same cloud (unverified per provider); another cloud or an on-prem origin pays internet egress on every miss, so the shield is a cost control as much as a load control.',
  },
];

export const tradeoffs = [
  {
    title: 'TTL + versioning vs purge',
    mid: '“Set a TTL and purge when content changes.”',
    signal:
      'Immutable assets get content-hashed names and Cache-Control: max-age=31536000, immutable, so deploys never purge. Mutable documents get short TTLs or tag-based soft purge (serve stale while revalidating; origin sees cheap conditional GETs, users see no misses). A global hard purge is an incident-level action with a blast radius you can compute: fetches in the first 60 s, origin peak vs capacity.',
  },
  {
    title: 'Shield (and where) vs latency and cost',
    mid: '“The CDN reduces origin load.”',
    signal:
      'A shield collapses the per-PoP long tail (origin share = edge miss × shield miss), costs an extra hop on misses and a per-request fee (CloudFront bills requests reaching Origin Shield as an incremental layer; same-Region requests bypass it; verified Dec 2026). Put it in the region with the lowest latency to origin; Cloudflare picks the upper tier by an hourly contest on 24 h median latency and falls back for anycast origins (verified Dec 2026).',
  },
  {
    title: 'EC geometry vs failure domains vs repair',
    mid: '“S3 has eleven nines.”',
    signal:
      'Choose k, m and placement together: fragments per AZ ≤ m to survive an AZ. Repair reads k× the lost bytes and needs reserved bandwidth. Hot data stays replicated (cheap degraded reads), warm data moves to wide EC (Facebook f4: effective replication factor 3.6 → 2.8 or 2.1 for 65+ PB; verified Dec 2026). Small objects are packed into larger extents before coding.',
  },
];

export const alsoInBrief = [
  {
    term: 'Multipart upload',
    text: 'Parallel parts; retry a part, not the object. Abort incomplete uploads with a lifecycle rule or they are billed forever (unverified billing detail).',
  },
  {
    term: 'Signed URLs vs signed cookies',
    text: 'Sign the path policy and keep the signature out of the cache key.',
  },
  {
    term: 'Listing',
    text: 'LIST is a metadata scan: paginate it; do not treat it as a database.',
  },
  {
    term: 'Consistency',
    text: 'S3 has been strongly read-after-write consistent for objects since Dec 2020 (unverified, from memory). The CDN in front is not: a cached old version lives until TTL or purge.',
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
        Regional edge caches are a mid-tier by default; Origin Shield adds one more layer in a chosen Region (choose the
        Region with lowest latency to the origin; 14 Regions offer it, with a mapping table for the rest), consolidates
        concurrent misses “with as few as one request going to your origin”, and routes to a secondary shield location on
        errors <em>(all verified Dec 2026, CloudFront docs)</em>. Charges: dynamic requests always incremental; cacheable
        requests charged only when they arrive from a regional edge cache in a different Region{' '}
        <em>(verified)</em>. Invalidation: 1,000 free paths/month per account; <code>/images/*</code> or <code>/*</code>{' '}
        counts as one path; tag invalidations count against the same allowance <em>(verified)</em>. Use versioned object
        names instead of invalidating.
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
        Standard/Premium is the current CDN; classic Azure CDN SKUs are being retired <em>(unverified dates)</em>. Purge by
        path and wildcard; propagation is not instant <em>(unverified)</em>. Query-string caching mode decides whether signed
        query strings explode the key.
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
        Invalidation limits: up to 500 requests per minute per project; each “takes effect in about 10 seconds”, but a few
        caches may lag and “correct itself automatically”; cache-tag invalidation via the <code>Cache-Tag</code> response
        header, up to 10 tags per request, 50 tags per object, 120 bytes per tag <em>(verified Dec 2026)</em>. Media CDN
        targets large-object/video delivery (M12).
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
        Smart Topology probes origin latency from each data centre (TCP handshake time), runs an hourly “competition” on
        24-hour median latency among large-enough data centres, keeps the runner-up as fallback, and falls back to generic
        topology if the origin appears to be behind anycast <em>(verified, Cloudflare 2021 post)</em>. Regional Tiered Cache
        adds a regional layer <em>(unverified detail)</em>.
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
        Powderhorn broadcasts purges between servers over UDP and recovers lost messages by gossip (Bimodal Multicast); a
        firewall partition raised p95 purge latency by two orders of magnitude yet purges completed within ~10 s{' '}
        <em>(verified, 2014)</em>. By 2025 it handled ~60k purges/s (from 2–3k/s in 2018), sends each purge to at least two
        healthy nodes per POP, and fixed surrogate-key batches that used to expand into single purges{' '}
        <em>(verified, 2025)</em>.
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
        Full control and full responsibility: request coalescing (Varnish’s waiting list), grace mode for
        stale-while-revalidate and stale-if-error, parent selection by consistent hash for a shield layer{' '}
        <em>(unverified feature names)</em>.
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
        Per partitioned prefix: “at least 3,500 PUT/COPY/POST/DELETE or 11,000 GET/HEAD requests per second”, scaling
        “gradually and not instantaneous”, 503 Slow Down while scaling; the slash is not special; hashing a character into
        the start of the key spreads load; small-object first-byte latency roughly 100–200 ms{' '}
        <em>(verified Dec 2026)</em>. S3 uses erasure coding (k data + m parity shards, readable with any k), spreads each
        customer’s objects over many drives, and manages “heat” across millions of drives{' '}
        <em>(verified, Warfield 2023)</em>. Multipart: incomplete uploads keep consuming storage until aborted (lifecycle
        rule) <em>(unverified)</em>.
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
        Redundancy is a per-account choice: LRS (one datacenter), ZRS (three zones), GRS/GZRS (secondary region,
        asynchronous) <em>(unverified)</em>. RA-GRS secondary reads can lag.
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
        Location type decides zones/regions; strong global consistency for object operations <em>(unverified)</em>; Google
        documents ramp-up guidance for request rates and warns against sequential names <em>(unverified)</em>.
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
        EC profiles set <code>k</code>, <code>m</code> and <code>crush-failure-domain</code> (Ceph) or erasure sets across
        drives/nodes (MinIO) <em>(unverified)</em>; misplacing fragments relative to AZs is exactly the RS(10,4)-over-3-AZs
        trap. Repair traffic competes with client traffic unless throttled.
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
        S3-compatible, no egress fees, billed per operation class and storage <em>(unverified)</em>; changes the shield
        economics because origin transfer is free to anywhere.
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
    text: 'Hundreds of GPU nodes starting at once each pull tens to hundreds of GB of safetensors from one bucket prefix: that is a purge-all refill against origin. Use a regional shield/cache (node-local or in-cluster P2P), parallel ranged GETs, hashed prefixes, and pre-warm before scale-out; the S3 per-prefix ceiling (verified) applies to the shard files.',
  },
  {
    concept: 'Training data: the small-file tax',
    text: 'Millions of 50 KB samples mean millions of GETs at ~100–200 ms first byte (verified, S3 docs); pack samples into large shards (tar/Parquet/WebDataset-style) so throughput is bandwidth-bound, not request-bound. The same packing is why object stores pack small objects into extents before erasure coding.',
  },
  {
    concept: 'Checkpoints are multipart uploads under a deadline',
    text: 'A 1 TB checkpoint written by many ranks is a multipart upload; incomplete uploads must be aborted, and EC write amplification (k+m)/k plus cross-AZ placement sets checkpoint cost.',
  },
  {
    concept: 'Vector index snapshots and object-storage-native databases',
    text: 'They serve queries from S3 with local NVMe/RAM caches: the edge-hit / shield-hit / origin waterfall is the same math, and cold-query p95 is the origin class.',
  },
  {
    concept: 'Response caching needs a cache key',
    text: 'Caching generated images or deterministic completions at the CDN works only with a normalised key (model, prompt hash, parameters), never with per-user tokens in the URL; signed URLs for generated artifacts must keep the signature out of the key.',
  },
  {
    concept: 'Inference routing reuses edge routing',
    text: 'Anycast or GeoDNS to the nearest GPU region, with failover windows (BGP seconds vs DNS TTL) and neighbour-capacity checks, because the neighbour region’s GPUs are a fixed pool.',
  },
  {
    concept: 'Egress dominates serving generated media',
    text: 'Image/video generation products pay per-GB delivery; origin-to-CDN transfer pricing (same cloud vs not) and shield hit ratio decide margin.',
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
        Fourteen fragments over three zones is 5/5/4. RS(10,4) can lose any four; a zone holding five takes the stripe below{' '}
        <code>k = 10</code> readable fragments. For two thirds of stripes, losing AZ a or AZ b makes the object unreadable
        until the zone returns, and permanent loss of that zone loses them. “Spread across zones” is not the same as
        “survives a zone”: the rule is fragments per failure domain ≤ <code>m</code>. The 1.4× overhead that makes this
        cheap is exactly what removes the zone tolerance.
      </>
    ),
    fix: (
      <>
        Choose geometry and placement together: RS(6,3) as 3/3/3 (1.5×) survives one AZ with zero spare; RS(12,6) as 6/6/6
        (1.5×) or RS(9,6)-style layouts give spare tolerance at higher overhead; or keep hot/small objects 3× replicated and
        put warm objects on wide EC with a cross-zone XOR (f4 used 2.1× across datacenters). Reserve repair bandwidth: one
        20 TB disk under RS(10,4) needs ≈ 200 TB of repair reads.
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
        A five-minute signed URL contains <code>Expires</code> and <code>Signature</code> query parameters, so every buyer
        and every refresh produces a new URL. Caching “on the full URL” gives a hit ratio near zero for downloads: the CDN
        proxies every byte from the object store in us-east, EU/APAC downloads stay slow, and origin egress is paid per
        request. It also fills edge caches with single-use entries that evict product images.
      </>
    ),
    fix: (
      <>
        Authorise at the edge, cache on the object: exclude the signature, expiry and token parameters from the cache key (or
        use signed cookies / a signed policy over a path prefix) and let the CDN validate the signature before serving the
        cached object. Keep downloads <code>private</code> to browsers (<code>Cache-Control: private</code> downstream) while
        the CDN caches them under a normalised key. Measure hit ratio per content class.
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
        Purging <code>/*</code> to refresh CSS and JS also evicts every product image and every cached download, twelve times a
        day. Each purge sends the next request for every popular object to origin at once, including image resizing for every
        hot thumbnail; the edges re-warm only after the busiest minutes of traffic have paid the latency. One invalidation
        path is cheap to submit, but the blast radius is the whole distribution.
      </>
    ),
    fix: (
      <>
        Ship assets with content-hashed file names and <code>Cache-Control: public, max-age=31536000, immutable</code>; HTML
        references the new names, so deploys need no purge. If something mutable must be invalidated, purge by tag or path,
        and prefer soft purge (serve stale while revalidating). Enable an origin shield and request collapsing so any purge
        refills once per object, not once per PoP.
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
        Health checks change what the GeoDNS provider answers from now on; they cannot recall answers already cached by
        resolvers. With a one-hour TTL, users of a failed edge keep connecting to it for up to an hour (half an hour on
        average), and some resolvers hold answers past the TTL. A region-wide edge failure becomes a regional outage measured
        in tens of minutes. The DNS query cost saved is small next to that.
      </>
    ),
    fix: (
      <>
        Use a 30–60 s TTL on the CDN hostname, or rely on the CDN’s anycast addressing so failover is a route withdrawal
        measured in seconds; keep health checks that test upstream reachability, not just PoP liveness (gray failure).
        Rehearse an edge-region drain and measure time-to-shift.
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
        signal: 'Content-hashed names, max-age=31536000, immutable, HTML points to new names; old names stay valid for in-flight pages.',
        redFlag: '“Lower all TTLs to 60 s.”',
      },
      {
        criterion: 'Mutable content strategy',
        signal: 'HTML short TTL or tag purge; soft purge / stale-while-revalidate at the CDN; conditional GETs make revalidation cheap.',
      },
      {
        criterion: 'Blast-radius math',
        signal: 'Purge-all refill = one fetch per (cache, object) pair without a shield; shield + request collapsing makes it one per object; compare peak vs origin capacity.',
      },
      { criterion: 'Cache key hygiene', signal: 'Strip tracking params, normalise Accept-Encoding, avoid Vary: Cookie.' },
      { criterion: 'Verification', signal: 'Hit ratio per content class, origin req/s and shield hit after each deploy as release metrics.' },
    ],
    modelAnswer:
      'Content-hashed assets with immutable caching, HTML on short TTL with soft tag purge, shield + collapsing on, release dashboard of origin req/s; purge-all reserved for incidents with a runbook.',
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
        signal: 'Anycast: route withdrawal + BGP convergence, seconds; GeoDNS: health-check detection + resolver TTL + resolvers that over-hold; mixed fleets see both.',
        redFlag: '“DNS failover is instant.”',
      },
      {
        criterion: 'Gray failure',
        signal: 'A PoP that is announced but cannot reach upstream keeps attracting traffic; health checks must test the data path and withdraw routes automatically.',
      },
      {
        criterion: 'Capacity',
        signal: 'Neighbour region must absorb the failed share; plan N+1 by region, pre-warm via shield/tiered cache so rerouted users do not also miss.',
      },
      {
        criterion: 'Latency trade-off',
        signal: 'Anycast’s ~20% suboptimal mapping vs GeoDNS resolver mis-mapping; ECS (EDNS Client Subnet) and measurement-driven mapping (ECS: unverified detail).',
      },
      { criterion: 'Rehearsal', signal: 'Regular region drains with measured time-to-shift and error budget.' },
    ],
    modelAnswer:
      'Anycast (or short-TTL DNS with anycast DNS servers), automated route withdrawal on data-path health, N+1 regional edge capacity, shield to keep rerouted traffic warm, quarterly drain drills.',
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
        signal: 'Fragments per AZ ≤ m; RS(6,3) 3/3/3 = 1.5× survives an AZ with zero spare; wider parity for spare; RS(10,4) over 3 AZs does not survive an AZ.',
        redFlag: '“RS(10,4) everywhere, it’s 1.4×.”',
      },
      {
        criterion: 'Repair cost',
        signal: 'Repair reads k× the lost bytes; disk rebuild time vs exposure window; throttle vs client p99; cross-AZ bytes.',
      },
      {
        criterion: 'Hot vs warm tiering',
        signal: 'Keep hot/small objects replicated (cheap reads, no decode), age into EC (Facebook Haystack → f4 3.6 → 2.1).',
      },
      { criterion: 'Small objects', signal: 'Pack into large extents/volumes before coding; per-object metadata cost.' },
      {
        criterion: 'Degraded reads and tail latency',
        signal: 'Reads during an AZ outage reconstruct from parity across AZs; size CPU and network for it.',
      },
    ],
    modelAnswer:
      'Replicated hot tier for the first N days and small objects; warm tier RS(6,3) 3/3/3 or a locally repairable code to cut repair reads; repair bandwidth budgeted; quantified savings (20 PB: 60 PB raw → ~30–36 PB raw) and the new AZ-outage behaviour.',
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
      explanation: 'The cached object is shared by key; authorisation is still checked per request.',
    },
    {
      id: 'signed-cookies',
      text: 'Use signed cookies (or a signed policy over a path prefix) instead of per-URL signatures.',
      correct: true,
      explanation: 'URLs become stable, so the cache key is the object path.',
    },
    {
      id: 'ttl-7d',
      text: 'Raise the edge TTL from 1 day to 7 days.',
      explanation: 'Wrong: every URL is still unique; TTL cannot help a key that is never requested twice.',
    },
    {
      id: 'shield',
      text: 'Add an origin shield.',
      explanation: 'Wrong: the shield would also see unique keys; it reduces origin load only for repeated keys.',
    },
    {
      id: 'purge',
      text: 'Purge the download path after each purchase.',
      explanation: 'Wrong: purging lowers hit ratio further and does nothing for key uniqueness.',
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
